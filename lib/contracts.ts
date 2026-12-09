// The agent's public contract: MCP tool schemas and the A2A skill.
//
// Decision: schemas are written once here (zod) and everything else is generated
// from them: the MCP tool definitions, the agent card and the committed snapshot
// in contracts/snapshot.json. CI fails when the generated contract drifts from
// the snapshot, so a contract change has to be deliberate (bump CONTRACT_VERSION,
// run `npm run contract:update`, commit both).
//
// Mirrors the ReviewAgent section of ace-spec/specs/contracts.md.

import { z } from 'zod';

export const CONTRACT_VERSION = '0.1.0';
export const AGENT_NAME = 'sift-review-agent';

const asin = z
  .string()
  .min(1)
  .describe('Amazon ASIN (e.g. "B08B81KHK3"). Sift\'s own "<category>-<ASIN>" ids also work.');

const evidence = z.object({
  source: z.literal('review'),
  ref: z.string().describe('review_id'),
  quote: z.string().nullable().describe('Verbatim review text'),
  grounding_score: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .describe('Jev grounding score. Always null in v0: not wired in yet.'),
});

const starCounts = z.object({
  '1': z.number().int(),
  '2': z.number().int(),
  '3': z.number().int(),
  '4': z.number().int(),
  '5': z.number().int(),
});

export const tools = {
  get_star_breakdown: {
    title: 'Star breakdown',
    description:
      'Exact count of reviews per star rating for one product, computed from the database. No model involved.',
    input: z.object({ asin }),
    output: z.object({ asin: z.string(), counts: starCounts, total_reviews: z.number().int() }),
  },
  review_evidence: {
    title: 'Review evidence',
    description:
      'Top reviews for one product ranked by relevance to an aspect (for example "fit" or "battery life"). Embedding search only, no generation.',
    input: z.object({
      asin,
      aspect: z.string().min(1).describe('What the caller wants evidence about'),
      k: z.number().int().min(1).max(10).default(5).describe('Number of reviews, max 10'),
    }),
    output: z.object({
      asin: z.string(),
      aspect: z.string(),
      reviews_searched: z.number().int(),
      results: z.array(
        z.object({ evidence, rating: z.number().int(), relevance_score: z.number() })
      ),
    }),
  },
  get_summary: {
    title: 'Review summary',
    description:
      'Pre-generated review summary for one product: sentiment, star breakdown (recomputed from the database), aspects with quotes. quote_verbatim says whether each quote appears word for word in a stored review.',
    input: z.object({ asin }),
    output: z.object({
      asin: z.string(),
      overall_sentiment: z.string(),
      star_breakdown: starCounts,
      aspects: z.array(
        z.object({
          name: z.string(),
          sentiment: z.string(),
          mention_count: z.number().int(),
          quote: z.string(),
          quote_verbatim: z.boolean(),
        })
      ),
      prose_summary: z.string(),
      model_used: z.string(),
      generated_at: z.string(),
    }),
  },
} as const;

export type ToolName = keyof typeof tools;

// A2A skill. Input arrives as a data part {asin, question}, or as a text part
// (the question) with message.metadata.asin.
export const answerQuestionSkill = {
  id: 'answer_question',
  name: 'Answer a question from reviews',
  description:
    'Answers a shopper question about one product using only its customer reviews. Returns the answer plus the cited reviews as evidence. Reviewer counts come from retrieved reviews, never from the model.',
  input: z.object({ asin, question: z.string().min(1) }),
  output: z.object({
    asin: z.string(),
    answer: z.string(),
    cited_reviews: z.array(evidence),
    hedging_level: z.null().describe('Not computed in v0'),
    reviews_searched: z.number().int(),
  }),
  examples: [
    'Does the IPL hair remover hurt on sensitive skin?',
    '{"asin": "B09B9VR2RK", "question": "Is the water flosser loud?"}',
  ],
};
