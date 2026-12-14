// A2A 1.0 agent card, generated from lib/contracts.ts.
//
// Decision: the card claims only what v0 serves: one skill over JSON-RPC,
// no streaming, no push notifications, API-key auth, unsigned. The card is
// round-tripped through the official @a2a-js/sdk codec so its JSON shape is
// the one the spec defines, not a hand-guess.

import { AgentCard } from '@a2a-js/sdk';
import { z } from 'zod';
import { answerQuestionSkill, CONTRACT_VERSION, AGENT_NAME } from './contracts';
import { API_KEY_HEADER } from './http-guard';

export const A2A_PROTOCOL_VERSION = '1.0';

export function buildAgentCard(baseUrl: string): Record<string, unknown> {
  const card = {
    name: AGENT_NAME,
    description:
      'Sift review agent (ACE ReviewAgent v0). Answers shopper questions from customer reviews with cited evidence. Read-only. MCP tools at /mcp.',
    supportedInterfaces: [
      { url: `${baseUrl}/a2a`, protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION },
    ],
    provider: { organization: 'AK (ak-aibuilder)', url: 'https://github.com/ak-aibuilder/sift-mvp' },
    version: CONTRACT_VERSION,
    documentationUrl: 'https://github.com/ak-aibuilder/sift-mvp#agent-interfaces-mcp-and-a2a',
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      apiKey: {
        apiKeySecurityScheme: {
          description: 'Static API key for read-only access.',
          location: 'header',
          name: API_KEY_HEADER,
        },
      },
    },
    securityRequirements: [{ schemes: { apiKey: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: [
      {
        id: answerQuestionSkill.id,
        name: answerQuestionSkill.name,
        description:
          answerQuestionSkill.description +
          ' Input schema: ' +
          JSON.stringify(z.toJSONSchema(answerQuestionSkill.input)),
        tags: ['reviews', 'grounded-qa', 'commerce'],
        examples: answerQuestionSkill.examples,
        inputModes: ['text/plain', 'application/json'],
        outputModes: ['text/plain', 'application/json'],
      },
    ],
  };
  // Validate the shape with the official codec, then emit spec JSON.
  return AgentCard.toJSON(AgentCard.fromJSON(card)) as Record<string, unknown>;
}

// Decision: in production the card's endpoint comes only from PUBLIC_BASE_URL
// (an https origin). Deriving it from Host / X-Forwarded-* headers would let a
// spoofed header, cached publicly, point clients and their API key elsewhere.
// Outside production the request's own host is used so local dev just works.
// Returns null when production has no usable PUBLIC_BASE_URL.
export function publicBaseUrl(req: Request): { url: string; configured: boolean } | null {
  const configured = process.env.PUBLIC_BASE_URL?.trim();
  if (configured) {
    let u: URL;
    try {
      u = new URL(configured);
    } catch {
      return null;
    }
    if (process.env.NODE_ENV === 'production' && u.protocol !== 'https:') return null;
    return { url: u.origin, configured: true };
  }
  if (process.env.NODE_ENV === 'production') return null;
  const u = new URL(req.url);
  const proto = req.headers.get('x-forwarded-proto') ?? u.protocol.replace(':', '');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? u.host;
  return { url: `${proto}://${host}`, configured: false };
}
