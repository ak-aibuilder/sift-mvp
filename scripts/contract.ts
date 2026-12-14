// Contract snapshot check (ACE ADR-001: a contract drift fails the build).
//
// Dumps what this agent actually advertises (the MCP tools/list response, served
// in-process over the real HTTP handler, plus the A2A agent card) and compares it
// with contracts/snapshot.json.
//
//   npm run contract:check    fails on any drift
//   npm run contract:update   rewrites the snapshot; refuses unless CONTRACT_VERSION moved
//
// With CONTRACT_BASE_REF set (CI does this on pull requests), check also compares
// the snapshot with the one on that git ref. A PR that edits a schema and its
// snapshot together still matches locally, so this is the step that catches a
// changed contract shipped under a version consumers already use.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createMcpHandler,
  PROTOCOL_VERSION_META_KEY,
  CLIENT_INFO_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
} from '@modelcontextprotocol/server';
import { createSiftMcpServer } from '../lib/mcp-server';
import { buildAgentCard } from '../lib/agent-card';
import { z } from 'zod';
import { CONTRACT_VERSION, answerQuestionSkill } from '../lib/contracts';

const SNAPSHOT = path.join(__dirname, '..', 'contracts', 'snapshot.json');
const MCP_VERSION = '2026-07-28';

async function listTools(): Promise<unknown> {
  const handler = createMcpHandler(() => createSiftMcpServer());
  const res = await handler.fetch(
    new Request('http://contract.local/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': MCP_VERSION,
        'mcp-method': 'tools/list',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: MCP_VERSION,
            [CLIENT_INFO_META_KEY]: { name: 'contract-check', version: CONTRACT_VERSION },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    })
  );
  const body = await res.json();
  if (!body.result?.tools) throw new Error(`tools/list failed: ${JSON.stringify(body)}`);
  return body.result.tools;
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])])
    );
  }
  return v;
}

// The snapshot as committed on `ref`, or null if that ref has none yet.
function snapshotAt(ref: string): string | null {
  try {
    return execFileSync('git', ['show', `${ref}:contracts/snapshot.json`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

// Fails if the advertised contract differs from the base ref's but the version did not move.
function checkAgainstBase(ref: string, current: Record<string, unknown>) {
  const baseText = snapshotAt(ref);
  if (baseText === null) {
    return console.error(`No contracts/snapshot.json on ${ref}; skipping the version check against it.`);
  }
  const base = JSON.parse(baseText) as Record<string, unknown>;
  const withoutVersion = (o: Record<string, unknown>) =>
    JSON.stringify(stable({ ...o, contract_version: undefined }));
  if (withoutVersion(base) === withoutVersion(current)) {
    return console.error(`Contract content unchanged from ${ref}.`);
  }
  if (base.contract_version === current.contract_version) {
    console.error(
      `Contract changed since ${ref} but CONTRACT_VERSION is still ${current.contract_version}. ` +
        'Bump it in lib/contracts.ts, then run npm run contract:update.'
    );
    process.exit(1);
  }
  console.error(`Contract changed since ${ref}: ${base.contract_version} -> ${current.contract_version}.`);
}

async function main() {
  const current = stable({
    contract_version: CONTRACT_VERSION,
    mcp_protocol_version: MCP_VERSION,
    mcp_tools: await listTools(),
    agent_card: buildAgentCard('https://sift.example'),
    // The card only carries the skill's input schema, so snapshot the output schema too.
    a2a_skill_output: { [answerQuestionSkill.id]: z.toJSONSchema(answerQuestionSkill.output) },
  });
  const text = JSON.stringify(current, null, 2) + '\n';
  const mode = process.argv[2] ?? 'check';
  const existing = fs.existsSync(SNAPSHOT) ? fs.readFileSync(SNAPSHOT, 'utf8') : null;
  const oldVersion = existing ? JSON.parse(existing).contract_version : null;

  if (mode === 'update') {
    if (existing === text) return console.error('Snapshot already up to date.');
    if (existing && oldVersion === CONTRACT_VERSION) {
      console.error(`Contract changed but CONTRACT_VERSION is still ${CONTRACT_VERSION}. Bump it in lib/contracts.ts first.`);
      process.exit(1);
    }
    fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
    fs.writeFileSync(SNAPSHOT, text);
    return console.error(`Snapshot written for contract ${CONTRACT_VERSION}.`);
  }

  if (existing !== text) {
    console.error(
      oldVersion === CONTRACT_VERSION
        ? `Contract drift: the advertised tools or agent card changed but CONTRACT_VERSION is still ${CONTRACT_VERSION}. Bump it, then run npm run contract:update.`
        : 'Contract drift: CONTRACT_VERSION moved but the snapshot was not updated. Run npm run contract:update and commit it.'
    );
    process.exit(1);
  }
  console.error(`Contract ${CONTRACT_VERSION} matches the snapshot.`);

  const baseRef = process.env.CONTRACT_BASE_REF;
  if (baseRef) checkAgainstBase(baseRef, current as Record<string, unknown>);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
