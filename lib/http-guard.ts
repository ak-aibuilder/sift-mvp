// API key check and W3C trace context for the MCP and A2A endpoints.
//
// Decision: a static API key is enough for v0 because every tool and skill is
// read-only. No OAuth until there are user-scoped writes.
// Decision: read an incoming traceparent, or start a new trace, and echo it back.
// No tracing backend is wired here; this keeps the hook so callers can join traces.

import { randomBytes, timingSafeEqual } from 'node:crypto';

export const API_KEY_HEADER = 'x-api-key';

// Decision: an unset key is only allowed outside production. `next start` and the
// Dockerfile both run with NODE_ENV=production, so a deploy that forgets
// SIFT_API_KEY fails closed (503) instead of exposing SendMessage and its LLM spend.
export function checkApiKey(req: Request): Response | null {
  const expected = process.env.SIFT_API_KEY;
  if (!expected) {
    if (process.env.NODE_ENV !== 'production') return null; // open for local dev only
    console.error('SIFT_API_KEY is not set; refusing agent requests in production.');
    return Response.json(
      { error: 'Service misconfigured: SIFT_API_KEY is not set.' },
      { status: 503 }
    );
  }
  const got = req.headers.get(API_KEY_HEADER) ?? '';
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length === b.length && timingSafeEqual(a, b)) return null;
  return Response.json({ error: `Missing or invalid ${API_KEY_HEADER} header.` }, { status: 401 });
}

// Decision: a fixed-window limit per API key, kept in memory. Agent calls share
// this process's embedding, ranking and LLM capacity with shoppers, so a burst
// from one integration must not starve the web app. In-memory is enough for the
// single Railway instance v0 runs on; move it to shared storage if Sift scales out.
const RATE_WINDOW_MS = 60_000;
const windows = new Map<string, { start: number; count: number }>();

export function agentRateLimit(): number {
  const n = Math.floor(Number(process.env.SIFT_AGENT_RATE_LIMIT ?? 60));
  return Number.isFinite(n) && n >= 1 ? n : 60; // 0.5 or junk must not become 0 (block everyone)
}

// Returns a 429 when this caller has used up its requests for the current minute.
export function checkRateLimit(req: Request, now = Date.now()): Response | null {
  const key = req.headers.get(API_KEY_HEADER) || 'anonymous';
  const limit = agentRateLimit();
  let w = windows.get(key);
  if (!w || now - w.start >= RATE_WINDOW_MS) {
    // Drop expired windows so unknown header values (possible in open dev mode) can't grow the map.
    if (windows.size > 1000) {
      for (const [k, v] of windows) if (now - v.start >= RATE_WINDOW_MS) windows.delete(k);
    }
    w = { start: now, count: 0 };
    windows.set(key, w);
  }
  w.count += 1;
  if (w.count <= limit) return null;
  const retryAfter = Math.max(1, Math.ceil((w.start + RATE_WINDOW_MS - now) / 1000));
  return Response.json(
    { error: `Rate limit exceeded: ${limit} requests per minute per API key.` },
    { status: 429, headers: { 'retry-after': String(retryAfter) } }
  );
}

// API key first, then the per-key rate limit. Both agent routes call this.
export function guardAgentRequest(req: Request): Response | null {
  return checkApiKey(req) ?? checkRateLimit(req);
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

// Returns the traceparent for this hop: same trace id, new span id.
export function traceparentFor(req: Request): string {
  const incoming = req.headers.get('traceparent')?.trim().toLowerCase() ?? '';
  const m = incoming.match(TRACEPARENT);
  const traceId = m && !/^0+$/.test(m[1]) ? m[1] : randomBytes(16).toString('hex');
  const flags = m ? m[3] : '01';
  return `00-${traceId}-${randomBytes(8).toString('hex')}-${flags}`;
}

export function withTrace(res: Response, traceparent: string): Response {
  const headers = new Headers(res.headers);
  headers.set('traceparent', traceparent);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
