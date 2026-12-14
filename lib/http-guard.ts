// API key check and W3C trace context for the MCP and A2A endpoints.
//
// Decision: a static API key is enough for v0 because every tool and skill is
// read-only. No OAuth until there are user-scoped writes (ACE ADR-006).
// Decision: read an incoming traceparent, or start a new trace, and echo it back.
// Langfuse is not wired here; this only keeps the hook the ACE platform needs.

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
