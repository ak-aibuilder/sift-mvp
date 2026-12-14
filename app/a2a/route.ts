// A2A 1.0 JSON-RPC endpoint. v0 serves one method, SendMessage, for one skill,
// answer_question, and replies with a Message (no task lifecycle, no streaming).
// Anything else gets a JSON-RPC error rather than a half-working answer.
import { randomUUID } from 'node:crypto';
import { SendMessageRequest, SendMessageResponse } from '@a2a-js/sdk';
import { answerQuestion, AgentError } from '@/lib/agent-core';
import { answerQuestionSkill } from '@/lib/contracts';
import { A2A_PROTOCOL_VERSION } from '@/lib/agent-card';
import { guardAgentRequest, traceparentFor, withTrace } from '@/lib/http-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Id = string | number | null;

const rpcError = (id: Id, code: number, message: string, status = 200) =>
  Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status });

// Pull {asin, question} from a data part, or from a text part plus metadata.asin.
function readInput(msg: { parts: { content?: { $case: string; value: unknown } }[]; metadata?: Record<string, unknown> }) {
  for (const p of msg.parts) {
    if (p.content?.$case === 'data') {
      const parsed = answerQuestionSkill.input.safeParse(p.content.value);
      if (parsed.success) return parsed.data;
    }
  }
  const text = msg.parts
    .filter((p) => p.content?.$case === 'text')
    .map((p) => String(p.content!.value))
    .join('\n')
    .trim();
  const asin = typeof msg.metadata?.asin === 'string' ? msg.metadata.asin : '';
  return answerQuestionSkill.input.safeParse({ asin, question: text }).data ?? null;
}

export async function POST(req: Request): Promise<Response> {
  const trace = traceparentFor(req);
  const denied = guardAgentRequest(req);
  if (denied) return withTrace(denied, trace);

  const version = req.headers.get('a2a-version');
  if (version && version !== A2A_PROTOCOL_VERSION) {
    return withTrace(rpcError(null, -32600, `A2A-Version ${version} not supported. This agent speaks ${A2A_PROTOCOL_VERSION}.`), trace);
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return withTrace(rpcError(null, -32700, 'Parse error'), trace);
  }
  // Valid JSON is not necessarily an object: null, arrays and scalars are -32600.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return withTrace(rpcError(null, -32600, 'Invalid JSON-RPC request'), trace);
  }
  const body = raw as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  const id: Id =
    typeof body.id === 'string' || typeof body.id === 'number' ? body.id : null;
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return withTrace(rpcError(id, -32600, 'Invalid JSON-RPC request'), trace);
  }
  if (body.method !== 'SendMessage') {
    return withTrace(rpcError(id, -32601, `Method ${body.method} not supported. v0 serves SendMessage only.`), trace);
  }

  if (body.params != null && (typeof body.params !== 'object' || Array.isArray(body.params))) {
    return withTrace(rpcError(id, -32602, 'params must be an object'), trace);
  }
  // The SDK decoder throws on malformed shapes (e.g. a null part), so treat that as bad params.
  let request: SendMessageRequest;
  try {
    request = SendMessageRequest.fromJSON(body.params ?? {});
  } catch {
    return withTrace(rpcError(id, -32602, 'params.message is not a valid A2A Message'), trace);
  }
  const msg = request.message;
  if (!msg) return withTrace(rpcError(id, -32602, 'params.message is required'), trace);
  const input = readInput(msg);
  if (!input) {
    return withTrace(
      rpcError(id, -32602, 'Send {asin, question} as a data part, or the question as text with metadata.asin.'),
      trace
    );
  }

  try {
    const r = await answerQuestion(input.asin, input.question, 'agent');
    const result = {
      asin: r.asin,
      answer: r.answer,
      cited_reviews: r.cited_reviews,
      hedging_level: r.hedging_level,
      reviews_searched: r.reviews_searched,
    };
    const response = SendMessageResponse.toJSON({
      payload: {
        $case: 'message',
        value: {
          messageId: randomUUID(),
          contextId: msg.contextId || randomUUID(),
          taskId: '',
          role: 2, // ROLE_AGENT
          parts: [
            { content: { $case: 'text', value: r.answer }, metadata: undefined, filename: '', mediaType: 'text/plain' },
            { content: { $case: 'data', value: result }, metadata: undefined, filename: '', mediaType: 'application/json' },
          ],
          metadata: { trace },
          extensions: [],
          referenceTaskIds: [],
        },
      },
    });
    return withTrace(Response.json({ jsonrpc: '2.0', id, result: response }), trace);
  } catch (e) {
    if (e instanceof AgentError) {
      const code = e.code === 'upstream' ? -32603 : -32602;
      return withTrace(rpcError(id, code, e.message), trace);
    }
    return withTrace(rpcError(id, -32603, 'Internal error'), trace);
  }
}
