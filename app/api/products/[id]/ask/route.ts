import { NextResponse } from 'next/server';
import { answerQuestion, AgentError } from '@/lib/agent-core';
import { checkWebGlobalLimit, checkWebIpLimit } from '@/lib/http-guard';
import { MAX_QUESTION_CHARS } from '@/lib/display';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// POST /api/products/[id]/ask  { question: string }
// The retrieval and generation logic lives in lib/agent-core.ts, shared with the
// MCP server and the A2A endpoint.

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  // Per-IP limit before parsing anything, so refused requests cost almost nothing.
  const ipLimited = checkWebIpLimit(req);
  if (ipLimited) return ipLimited;

  const { id } = await params;

  let question = '';
  try {
    question = (await req.json())?.question ?? '';
  } catch {
    /* invalid body handled below */
  }
  if (typeof question !== 'string' || question.trim().length === 0) {
    return NextResponse.json({ error: 'A non-empty "question" is required.' }, { status: 400 });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return NextResponse.json(
      { error: `Questions can be up to ${MAX_QUESTION_CHARS} characters.` },
      { status: 400 }
    );
  }

  // Global cap only once the question is valid, so junk requests can't spend it.
  const globalLimited = checkWebGlobalLimit();
  if (globalLimited) return globalLimited;

  try {
    const r = await answerQuestion(id, question);
    return NextResponse.json({
      answer: r.answer,
      sources: r.sources,
      reviews_searched: r.reviews_searched,
      reviews_cited: r.reviews_cited,
      usage: r.usage,
    });
  } catch (e) {
    if (e instanceof AgentError) {
      const status = e.code === 'upstream' ? 502 : e.code === 'bad_input' ? 400 : 404;
      const error = e.code === 'not_found' ? 'Product not found' : e.message;
      return NextResponse.json({ error }, { status });
    }
    throw e;
  }
}
