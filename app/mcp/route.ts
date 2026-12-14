// MCP over streamable HTTP at /mcp (stateless, MCP spec 2026-07-28 with
// automatic fallback for 2025-era clients). Same server factory as stdio.
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createSiftMcpServer } from '@/lib/mcp-server';
import { guardAgentRequest, traceparentFor, withTrace } from '@/lib/http-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createMcpHandler(() => createSiftMcpServer());

async function serve(req: Request): Promise<Response> {
  const trace = traceparentFor(req);
  const denied = guardAgentRequest(req);
  if (denied) return withTrace(denied, trace);
  return withTrace(await handler.fetch(req), trace);
}

export { serve as GET, serve as POST, serve as DELETE };
