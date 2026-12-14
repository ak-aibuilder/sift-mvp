// Shared ReviewAgent logic behind the web routes, the MCP tools and the A2A skill.
//
// Decision: one implementation, three surfaces. The /api routes, the MCP server
// and the A2A endpoint all call these functions, so the agent can't give a
// different answer depending on which door the caller used.

import {
  getAllProducts,
  getProductById,
  getReviewsByProduct,
  getEmbeddingsForProduct,
  getStarBreakdown,
  getSummary,
  type Product,
  type Review,
} from './db';
import { embedText, cosineSimilarity } from './embeddings';
import { z } from 'zod';
import { buildQaPrompt, type QaResult, type ProductSummary } from './prompts';
import { chat } from './llm';

export class AgentError extends Error {
  constructor(
    public code: 'not_found' | 'bad_input' | 'not_ready' | 'upstream',
    message: string
  ) {
    super(message);
  }
}

// Sift stores ids as "<category>-<ASIN>". The ACE contracts key everything by
// ASIN, so accept either form.
export function resolveProduct(asinOrId: string): Product {
  const key = asinOrId.trim();
  const direct = getProductById(key);
  if (direct) return direct;
  const match = getAllProducts().find((p) => p.id.endsWith(`-${key}`));
  if (!match) throw new AgentError('not_found', `No product with ASIN or id "${key}".`);
  return match;
}

export function asinOf(p: Product): string {
  return p.id.split('-').pop() ?? p.id;
}

// -- get_star_breakdown: a database fact, never a model judgment --

export function starBreakdown(asinOrId: string) {
  const p = resolveProduct(asinOrId);
  const counts = getStarBreakdown(p.id);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { asin: asinOf(p), counts, total_reviews: total };
}

// -- review_evidence: embedding retrieval only, no generation --

export interface RankedReview {
  review: Review;
  score: number;
}

export async function retrieve(productId: string, query: string, k: number): Promise<{
  ranked: RankedReview[];
  searched: number;
}> {
  const embeddings = getEmbeddingsForProduct(productId);
  if (embeddings.length === 0) {
    throw new AgentError('not_ready', 'No embeddings for this product. Run: npm run generate:embeddings');
  }
  const qVec = await embedText(query);
  const byId = new Map<string, Review>(getReviewsByProduct(productId).map((r) => [r.id, r]));
  const ranked = embeddings
    .map((e) => ({ review_id: e.review_id, score: cosineSimilarity(qVec, e.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((r) => ({ review: byId.get(r.review_id), score: r.score }))
    .filter((r): r is RankedReview => Boolean(r.review));
  return { ranked, searched: embeddings.length };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function toEvidence(r: Review) {
  // grounding_score stays null until Jev grounding is wired in (ACE ADR-003).
  // A null with a documented reason beats a made-up number.
  return { source: 'review' as const, ref: r.id, quote: r.body, grounding_score: null };
}

export async function reviewEvidence(asinOrId: string, aspect: string, k = 5) {
  if (!aspect.trim()) throw new AgentError('bad_input', 'aspect must be a non-empty string.');
  const p = resolveProduct(asinOrId);
  const { ranked, searched } = await retrieve(p.id, aspect, Math.min(Math.max(k, 1), 10));
  return {
    asin: asinOf(p),
    aspect,
    reviews_searched: searched,
    results: ranked.map((r) => ({
      evidence: toEvidence(r.review),
      rating: r.review.rating,
      relevance_score: round2(r.score),
    })),
  };
}

// -- get_summary: pre-baked summary, with counts re-computed from the database --

export function summary(asinOrId: string) {
  const p = resolveProduct(asinOrId);
  const row = getSummary(p.id);
  if (!row) throw new AgentError('not_ready', 'Summary not generated yet. Run: npm run generate:summaries');
  const s = JSON.parse(row.summary_json) as ProductSummary;
  // A quote counts as verbatim only if it appears word for word in a stored review.
  // Case, whitespace and curly quotes are normalized so formatting alone never
  // fails a match. Titles count too: some quotes are review titles.
  const norm = (t: string) =>
    t
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
  const texts = getReviewsByProduct(p.id).flatMap((r) => [norm(r.body), norm(r.title ?? '')]);
  const isVerbatim = (q: string) => {
    const needle = norm(q).replace(/^"|"$/g, '').trim();
    return needle.length > 0 && texts.some((t) => t.includes(needle));
  };
  return {
    asin: asinOf(p),
    overall_sentiment: s.overall_sentiment,
    star_breakdown: getStarBreakdown(p.id), // database fact, overrides the model's guess
    aspects: (s.aspects ?? []).map((a) => ({
      name: a.name,
      sentiment: a.sentiment,
      mention_count: a.mention_count,
      quote: a.representative_quote,
      quote_verbatim: isVerbatim(a.representative_quote),
    })),
    prose_summary: s.prose_summary,
    model_used: row.model_used,
    generated_at: row.generated_at,
  };
}

// -- answer_question: retrieval plus one grounded generation call --

const QA_TOP_K = 5;

// The model's JSON is untrusted: check it matches QaResult before it reaches a contract.
const qaResultSchema = z.object({
  answer: z.string(),
  cited_reviews: z.array(z.unknown()).optional().default([]),
});

function safeParse(raw: string): QaResult {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a !== -1 && b !== -1) s = s.slice(a, b + 1);
  const checked = qaResultSchema.safeParse(JSON.parse(s));
  if (!checked.success) throw new Error('model response did not match {answer: string, cited_reviews: number[]}');
  return checked.data as QaResult;
}

// Who is asking: the web app (shoppers) or an agent over A2A. Agent calls can use
// their own LLM key (AGENT_LLM_API_KEY) so they never spend the web app's quota.
export type Caller = 'web' | 'agent';

export async function answerQuestion(asinOrId: string, question: string, caller: Caller = 'web') {
  if (!question.trim()) throw new AgentError('bad_input', 'A non-empty question is required.');
  const p = resolveProduct(asinOrId);
  const { ranked, searched } = await retrieve(p.id, question, QA_TOP_K);
  const { system, user } = buildQaPrompt(
    question,
    p,
    ranked.map((r) => ({ rating: r.review.rating, title: r.review.title, body: r.review.body }))
  );

  let parsed: QaResult;
  let res;
  try {
    res = await chat(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { temperature: 0.1, jsonMode: true, maxTokens: 700, keyScope: caller }
    );
    parsed = safeParse(res.content);
  } catch (e) {
    throw new AgentError('upstream', `Answer generation failed: ${(e as Error).message ?? e}`);
  }

  const cited = Array.isArray(parsed.cited_reviews)
    ? [...new Set(parsed.cited_reviews.filter((n) => Number.isInteger(n) && n >= 1 && n <= ranked.length))]
    : [];

  console.log(
    `[token_usage] ${JSON.stringify({
      op: 'qa',
      product_id: p.id,
      model: res.model,
      prompt_tokens: res.prompt_tokens,
      completion_tokens: res.completion_tokens,
      sources: ranked.length,
      caller,
      // Decision: never log question text. Callers (shoppers and agents) can put
      // personal context in a question, and Railway keeps stdout. Length is enough
      // to spot runaway prompts.
      question_chars: question.length,
    })}`
  );

  return {
    asin: asinOf(p),
    answer: parsed.answer ?? '',
    cited_reviews: cited.map((n) => toEvidence(ranked[n - 1].review)),
    // Not computed yet; the ACE ReviewAgent derives it from evidence counts.
    hedging_level: null,
    sources: ranked.map((r) => ({
      review_id: r.review.id,
      excerpt: r.review.body.length > 240 ? r.review.body.slice(0, 240) + '…' : r.review.body,
      rating: r.review.rating,
      relevance_score: round2(r.score),
    })),
    reviews_searched: searched,
    reviews_cited: cited.length,
    model_used: res.model,
    usage: {
      prompt_tokens: res.prompt_tokens,
      completion_tokens: res.completion_tokens,
      total_tokens: (res.prompt_tokens ?? 0) + (res.completion_tokens ?? 0),
    },
  };
}
