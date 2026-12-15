// API key check and W3C trace context for the MCP and A2A endpoints.
//
// Decision: a static API key is enough for v0 because every tool and skill is
// read-only. No OAuth until there are user-scoped writes.
// Decision: read an incoming traceparent, or start a new trace, and echo it back.
// No tracing backend is wired here; this keeps the hook so callers can join traces.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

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

// Decision: fixed-window limits kept in memory. Agent calls and shoppers share this
// process's embedding, ranking and LLM capacity, so a burst from one caller must
// not starve everyone else or run up the Groq bill. In-memory is enough for the
// single Railway instance v0 runs on; move it to shared storage if Sift scales out.
const RATE_WINDOW_MS = 60_000;
const MAX_TRACKED_KEYS = 10_000;

type Window = { start: number; count: number };

const OVERFLOW_KEY = '__overflow__';

const live = (w: Window | undefined, now: number): w is Window =>
  !!w && now - w.start < RATE_WINDOW_MS;

// Counts one request against `key` and returns its window.
function hit(windows: Map<string, Window>, key: string, now: number): Window {
  let w = windows.get(key);
  if (!w) {
    // While an overflow window is live, every new caller joins it. This stops a
    // caller already throttled in overflow from getting a fresh personal window
    // once cleanup frees space, and it skips the cleanup scan below on each refusal.
    const overflow = windows.get(OVERFLOW_KEY);
    if (live(overflow, now)) {
      key = OVERFLOW_KEY;
    } else if (windows.size >= 1000) {
      // Drop expired windows so made-up keys (spoofed IPs, junk headers) can't grow the map.
      for (const [k, v] of windows) if (!live(v, now)) windows.delete(k);
      // Still full of live keys: new callers share one overflow bucket. Existing
      // counters stay intact, so a throttled caller can't reset itself by flooding.
      if (windows.size >= MAX_TRACKED_KEYS) key = OVERFLOW_KEY;
    }
    w = windows.get(key);
  }
  if (!live(w, now)) {
    w = { start: now, count: 0 };
    windows.set(key, w);
  }
  w.count += 1;
  return w;
}

function retryAfterSeconds(w: Window, now: number): string {
  return String(Math.max(1, Math.ceil((w.start + RATE_WINDOW_MS - now) / 1000)));
}

// Reads a positive integer limit from env. 0.5 or junk must not become 0 (block everyone).
function envLimit(name: string, fallback: number): number {
  const n = Math.floor(Number(process.env[name] ?? fallback));
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export function agentRateLimit(): number {
  return envLimit('SIFT_AGENT_RATE_LIMIT', 60);
}

const agentWindows = new Map<string, Window>();

// Returns a 429 when this caller has used up its requests for the current minute.
export function checkRateLimit(req: Request, now = Date.now()): Response | null {
  const key = req.headers.get(API_KEY_HEADER) || 'anonymous';
  const limit = agentRateLimit();
  const w = hit(agentWindows, key, now);
  if (w.count <= limit) return null;
  return Response.json(
    { error: `Rate limit exceeded: ${limit} requests per minute per API key.` },
    { status: 429, headers: { 'retry-after': retryAfterSeconds(w, now) } }
  );
}

// -- Web Q&A: the public route behind the product page's Ask box --

// Decision: the client IP is the first X-Forwarded-For entry. Railway says its
// edge replaces any X-Forwarded-For the caller sends, so that entry should be the
// address Railway saw. Only a value that parses as an IP is used. Anything else falls
// into one shared "unknown" bucket, so junk headers can't mint fresh buckets.
// If that edge behavior ever changes, the global cap below still bounds spend.
export function clientIp(req: Request): string {
  const first = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  if (isIP(first)) return first;
  const real = req.headers.get('x-real-ip')?.trim() ?? '';
  if (isIP(real)) return real;
  return 'unknown';
}

export function webRateLimit(): number {
  return envLimit('SIFT_WEB_RATE_LIMIT', 10);
}

export function webGlobalRateLimit(): number {
  return envLimit('SIFT_WEB_GLOBAL_RATE_LIMIT', 120);
}

const webIpWindows = new Map<string, Window>();
const webGlobalWindow = new Map<string, Window>();

// Two limits on the web Q&A route, checked at different points.
// checkWebIpLimit runs first, before the body is read, so a flood from one client
// is refused cheaply. checkWebGlobalLimit runs only once the question is valid, so
// the shared allowance is spent on real answers, not on junk requests. The global
// cap is the backstop: even a caller who rotates IPs can't push web Groq calls past
// it. A request refused per IP never reaches the global count, so one noisy client
// can't use up everyone else's share.
export function checkWebIpLimit(req: Request, now = Date.now()): Response | null {
  const perIp = hit(webIpWindows, clientIp(req), now);
  if (perIp.count <= webRateLimit()) return null;
  return Response.json(
    { error: "You're asking questions faster than Sift can answer. Please wait a minute and try again." },
    { status: 429, headers: { 'retry-after': retryAfterSeconds(perIp, now) } }
  );
}

export function checkWebGlobalLimit(now = Date.now()): Response | null {
  const global = hit(webGlobalWindow, 'all', now);
  if (global.count <= webGlobalRateLimit()) return null;
  return Response.json(
    { error: 'Sift is getting a lot of questions right now. Please try again in a minute.' },
    { status: 429, headers: { 'retry-after': retryAfterSeconds(global, now) } }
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
