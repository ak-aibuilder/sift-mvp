// MCP server for Sift (review agent v0): three read-only tools.
//
// Decision: one factory serves both transports. stdio (scripts/mcp-stdio.ts) is
// for adding Sift to Claude Desktop locally; streamable HTTP (app/mcp/route.ts)
// is for remote clients. Built on @modelcontextprotocol/server v2, which speaks
// MCP spec 2026-07-28 and falls back to 2025-era clients automatically.

import { McpServer } from '@modelcontextprotocol/server';
import { tools, CONTRACT_VERSION, AGENT_NAME } from './contracts';
import { starBreakdown, reviewEvidence, summary, AgentError } from './agent-core';

type Json = Record<string, unknown>;

function ok(data: Json) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function fail(e: unknown) {
  const msg = e instanceof AgentError ? e.message : `Internal error: ${(e as Error)?.message ?? e}`;
  return { content: [{ type: 'text' as const, text: msg }], isError: true };
}

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function createSiftMcpServer(): McpServer {
  const server = new McpServer(
    { name: AGENT_NAME, version: CONTRACT_VERSION },
    { capabilities: { tools: {} } }
  );

  server.registerTool(
    'get_star_breakdown',
    {
      title: tools.get_star_breakdown.title,
      description: tools.get_star_breakdown.description,
      inputSchema: tools.get_star_breakdown.input,
      outputSchema: tools.get_star_breakdown.output,
      annotations: { ...readOnly, idempotentHint: true },
    },
    async ({ asin }) => {
      try {
        return ok(starBreakdown(asin));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    'review_evidence',
    {
      title: tools.review_evidence.title,
      description: tools.review_evidence.description,
      inputSchema: tools.review_evidence.input,
      outputSchema: tools.review_evidence.output,
      annotations: { ...readOnly, idempotentHint: true },
    },
    async ({ asin, aspect, k }) => {
      try {
        return ok(await reviewEvidence(asin, aspect, k));
      } catch (e) {
        return fail(e);
      }
    }
  );

  server.registerTool(
    'get_summary',
    {
      title: tools.get_summary.title,
      description: tools.get_summary.description,
      inputSchema: tools.get_summary.input,
      outputSchema: tools.get_summary.output,
      annotations: { ...readOnly, idempotentHint: true },
    },
    async ({ asin }) => {
      try {
        return ok(summary(asin));
      } catch (e) {
        return fail(e);
      }
    }
  );

  return server;
}
