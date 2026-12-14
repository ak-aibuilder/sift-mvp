// MCP over stdio, for Claude Desktop and other local clients.
// Run: npm run mcp:stdio   (see README for the Claude Desktop config block)
//
// stdout carries the protocol, so nothing else may print there. Logs go to stderr.

import { loadLocalEnv } from './load-env';

// Load .env.local if present; a missing file means defaults apply.
loadLocalEnv();
console.log = (...args: unknown[]) => console.error(...args);

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createSiftMcpServer } from '../lib/mcp-server';

serveStdio(() => createSiftMcpServer());
