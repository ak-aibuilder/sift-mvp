// OpenAI-compatible LLM client, configured entirely via env vars.
//
// Decision: Coded against the standard /v1/chat/completions API. Swap providers
// (Groq, Together, Ollama, OpenAI, ...) by changing LLM_BASE_URL / LLM_API_KEY /
// LLM_MODEL only. No per-provider adapter layer.

import OpenAI from 'openai';

const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
// Decision (Dec 2026): default to gpt-oss-120b. Groq retired the Llama 3.1 8B
// model this app shipped with, and gpt-oss-120b is a cheap, fast open model on
// Groq that handles summaries and grounded Q&A.
const DEFAULT_MODEL = 'openai/gpt-oss-120b';

// gpt-oss is a reasoning model: its hidden reasoning tokens count against
// max_tokens. Keep effort low for summaries and grounded Q&A, and leave room
// for the reasoning on top of the answer budget.
const REASONING_HEADROOM = 1024;
function isReasoningModel(model: string): boolean {
  return /gpt-oss/i.test(model);
}

// Read env LAZILY (at call time, not module-load): ESM hoists imports, so a
// script's top-level process.loadEnvFile() runs AFTER this module is evaluated.
// Reading here ensures the key is seen once env is loaded.
export function getModel(): string {
  return process.env.LLM_MODEL || DEFAULT_MODEL;
}

// Decision: agent traffic (A2A) can run on its own provider key, AGENT_LLM_API_KEY,
// so an integration burst hits that key's rate limits and spend, not the web
// app's. Unset, agents share LLM_API_KEY (fine for local dev).
export type KeyScope = 'web' | 'agent';

const _clients = new Map<string, OpenAI>();

export function getLlm(scope: KeyScope = 'web'): OpenAI {
  const apiKey =
    (scope === 'agent' && process.env.AGENT_LLM_API_KEY) || process.env.LLM_API_KEY || '';
  const baseURL = process.env.LLM_BASE_URL || DEFAULT_BASE_URL;
  if (!apiKey) {
    throw new Error(
      'LLM_API_KEY is not set. Copy .env.example to .env.local and add your key.'
    );
  }
  const cacheKey = `${baseURL}\n${apiKey}`;
  let client = _clients.get(cacheKey);
  if (!client) {
    client = new OpenAI({ baseURL, apiKey });
    _clients.set(cacheKey, client);
  }
  return client;
}

export type ChatMessage = OpenAI.Chat.ChatCompletionMessageParam;

export interface ChatResult {
  content: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  model: string;
}

export interface ChatOptions {
  // Decision: default low temperature — summaries and grounded Q&A want
  // determinism, not creativity.
  temperature?: number;
  // Request JSON output (Groq/OpenAI honor response_format json_object).
  jsonMode?: boolean;
  model?: string;
  maxTokens?: number;
  // Which provider key to bill: 'agent' uses AGENT_LLM_API_KEY when set.
  keyScope?: KeyScope;
}

export async function chat(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<ChatResult> {
  const model = opts.model || getModel();
  const reasoning = isReasoningModel(model);
  const isGroq = (process.env.LLM_BASE_URL || DEFAULT_BASE_URL).includes('groq.com');
  const params = {
    model,
    messages,
    temperature: opts.temperature ?? 0.2,
    ...(opts.maxTokens
      ? { max_tokens: opts.maxTokens + (reasoning ? REASONING_HEADROOM : 0) }
      : {}),
    ...(opts.jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
    ...(reasoning ? { reasoning_effort: process.env.LLM_REASONING_EFFORT || 'low' } : {}),
    // Groq-only flag: keep the reasoning text out of message.content.
    ...(reasoning && isGroq ? { include_reasoning: false } : {}),
  };
  const res = await getLlm(opts.keyScope).chat.completions.create(
    params as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming
  );

  const choice = res.choices[0];
  return {
    content: choice?.message?.content ?? '',
    prompt_tokens: res.usage?.prompt_tokens ?? null,
    completion_tokens: res.usage?.completion_tokens ?? null,
    model: res.model || opts.model || getModel(),
  };
}
