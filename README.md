# Sift

**Sift turns 30–60 customer reviews per product into a structured summary you can
trust, and answers your specific questions grounded only in what real reviewers
wrote.** Instead of scrolling reviews, you see the aspects people actually discuss
(with real quotes), an honest star breakdown, and a Q&A box that cites its sources.

**Live demo:** https://sift-mvp-production.up.railway.app

![Sift home: product grid](docs/screenshots/home.png)

> ⚠️ **Research preview.** Sift started as a week-1 build that deliberately surfaced
> where a small model (Llama 3.1 8B) succeeds and fails. Groq retired that model in
> Dec 2026, so Sift now runs on gpt-oss-120b. The shipped summaries and the eval
> results below were re-run on gpt-oss-120b on 2026-12-15. See
> [What works / what doesn't](#what-works--what-doesnt).

## What it does

- **Structured summaries** (pre-generated): overall sentiment, a star-rating
  breakdown, ranked aspects with a representative quote each, and a prose summary.
- **Grounded Q&A** (real-time RAG): ask anything; the answer comes only from the
  product's reviews, with the specific reviews cited and a relevance score.
- **9 curated products** across Beauty, Fashion, and Health & Personal Care
  (365 real Amazon reviews).
- **Agent interfaces:** other AI clients can call Sift over MCP (three read-only
  tools) and A2A (one question-answering skill). See
  [Agent interfaces](#agent-interfaces-mcp-and-a2a).

## Tech stack

Next.js 16 (App Router) · SQLite (better-sqlite3) · gpt-oss-120b via Groq
(OpenAI-compatible; Llama 3.1 8B until Dec 2026, when Groq retired it) · local
embeddings via `@huggingface/transformers` (all-MiniLM-L6-v2) · MCP
(`@modelcontextprotocol/server`) and A2A (`@a2a-js/sdk`) for agent access.
Everything lives in one SQLite file; no external database.

## Architecture

**Core idea:** summaries and review embeddings are **pre-baked at build time** into a
single SQLite file that ships inside the container. Browsing is therefore pure
database reads (fast, free). Only the **Q&A** path (from the web app or from an
agent over A2A) makes a live LLM call. The MCP tools never call the model.

> The diagrams below render natively on GitHub. Static PNG fallbacks:
> [HLD](docs/screenshots/architecture-hld.png) ·
> [build pipeline](docs/screenshots/architecture-lld-build.png) ·
> [Q&A sequence](docs/screenshots/architecture-lld-qa-sequence.png).

### High-level design (HLD)

```mermaid
flowchart TB
    subgraph client["Shopper's Browser"]
        UI["Home grid · Product detail · Q&A box"]
    end
    AGENT["AI clients<br/>(MCP or A2A, with API key)"]
    subgraph app["Next.js 16 App · Railway container"]
        SC["Server Components<br/>(home, product detail)"]
        AR["API Routes<br/>/api/products · /summary · /ask<br/>(/ask: per-IP + global rate limit)"]
        AG["Agent routes<br/>/mcp · /a2a · agent card<br/>(key check + rate limit)"]
    end
    subgraph data["SQLite · data/sift.db (baked into image)"]
        TBL["products · reviews<br/>summaries · review_embeddings"]
    end
    GROQ["Groq · gpt-oss-120b<br/>OpenAI-compatible (generation)"]
    MINI["all-MiniLM-L6-v2<br/>local embeddings (in container)"]
    BUILD["Build scripts (offline, pre-baked):<br/>curate → seed → summaries → embeddings"]

    UI -->|browse| SC
    UI -->|ask a question| AR
    SC -->|read| TBL
    AR -->|read| TBL
    AR -->|embed query| MINI
    AR -->|grounded answer| GROQ
    AGENT -->|tools / questions| AG
    AG -->|read| TBL
    AG -->|embed query| MINI
    AG -->|A2A answers only| GROQ
    BUILD ==>|pre-bakes| TBL
    BUILD -.->|uses once| GROQ
    BUILD -.->|uses once| MINI
```

### Low-level design (LLD)

**1. Build pipeline: how `sift.db` is produced** (run once, offline):

```mermaid
flowchart LR
    CUR["curate_reviews.py<br/>Amazon Reviews 2023 (HF mirror)"] --> RJ["data/reviews.json<br/>9 products / 365 reviews"]
    RJ --> SEED["npm run seed"]
    SEED --> PR["products + reviews tables"]
    PR --> GS["npm run generate:summaries"]
    GS -->|Groq LLM| SUM["summaries<br/>(star_breakdown OVERRIDDEN<br/>with real counts from DB)"]
    PR --> GE["npm run generate:embeddings"]
    GE -->|MiniLM, local| EMB["review_embeddings<br/>384-d vectors"]
    SUM --> DBF[("sift.db<br/>shipped in Docker image")]
    EMB --> DBF
```

**2. Runtime: the RAG Q&A request** (`POST /api/products/[id]/ask`):

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser AskBox
    participant R as ask route
    participant E as Embeddings MiniLM
    participant DB as SQLite
    participant P as Prompts
    participant L as Groq LLM

    U->>R: POST question
    R->>E: embedText(question) → 384-d vector
    R->>DB: getEmbeddingsForProduct(id)
    R->>R: cosineSimilarity → rank → top 5
    R->>DB: getReviewsByProduct(id) for top-5 texts
    R->>P: buildQaPrompt(question, reviews)
    R->>L: chat(messages, jsonMode)
    L-->>R: answer + cited_reviews + token usage
    R->>R: validate the JSON shape
    R->>R: assemble sources + usage, log token_usage line
    R-->>U: answer, sources, reviews_searched/cited, usage
    U->>U: render answer + cited sources + token counters
```

**Browse path** (no LLM): `GET /` → `getAllProducts()` and
`GET /products/[id]` → `getProductById()` + `getSummary()`, both rendered by Server
Components reading SQLite directly.

**Agent path:** `/a2a` runs the same Q&A code as the web route (`lib/agent-core.ts`),
billed to `AGENT_LLM_API_KEY` when set. `/mcp` serves the three read-only tools from
the same module, with no model call.

## Run it locally

**Prerequisites:** Node 20.12+ and a Groq API key (free at
[console.groq.com](https://console.groq.com/keys)).

```bash
# 1. Install
npm install

# 2. Configure: copy the example and add your key
cp .env.example .env.local
#   then edit .env.local: set LLM_API_KEY=gsk_...

# 3. Build the database (seed reviews → summaries → embeddings)
npm run seed                 # loads data/reviews.json into SQLite
npm run generate:summaries   # pre-bakes summaries (needs LLM_API_KEY)
npm run generate:embeddings  # embeds every review (downloads ~25MB model once)

# 4. Run
npm run dev                  # http://localhost:3000
```

> The repo already ships `data/sift.db` with summaries + embeddings baked in, so you
> can skip step 3 and go straight to `npm run dev` to try it. Re-run step 3 only if
> you change the data or prompts. The shipped summaries were generated with
> gpt-oss-120b at reasoning effort `low`.

Locally, `SIFT_API_KEY` can stay empty: the agent routes are open when
`NODE_ENV` isn't `production` (`npm run dev`). `npm run start` runs in production
mode, so it needs `SIFT_API_KEY` and `PUBLIC_BASE_URL` like a real deploy.

**Validate everything** (data integrity + all 5 evals across categories):

```bash
npm run validate             # 27 checks; see docs/eval-results.md
```

## Use a different LLM provider

The client is coded against the standard `/v1/chat/completions` API. Swap providers by
changing env vars only, with no code changes:

```bash
# Groq (default)
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_...
LLM_MODEL=openai/gpt-oss-120b
LLM_REASONING_EFFORT=low     # gpt-oss only; reasoning tokens count against max_tokens
AGENT_LLM_API_KEY=           # optional key for A2A traffic, from its own Groq project

# e.g. Together, OpenAI, or local Ollama (http://localhost:11434/v1)
```

Reasoning settings (`reasoning_effort`, extra token headroom, hidden reasoning) are
only sent for gpt-oss models. Another reasoning model that thinks by default needs a
change in `lib/llm.ts`, or its thinking can use up the answer's token budget.

Embeddings always run locally (`@huggingface/transformers`), so they need no API key.

## Agent interfaces (MCP and A2A)

Sift also runs as an agent other AI clients can call. The contract follows one
rule: **if the caller needs Sift to reason, it sends an A2A message; if it only
needs data, it calls an MCP tool.** Running a full agent loop to fetch a star
count wastes tokens and time.

| Surface | Where | What it serves |
| --- | --- | --- |
| MCP, streamable HTTP | `POST /mcp` | `get_star_breakdown`, `review_evidence`, `get_summary` |
| MCP, stdio | `npm run mcp:stdio` | The same three tools, for Claude Desktop |
| A2A agent card | `GET /.well-known/agent-card.json` | One skill, `answer_question` |
| A2A JSON-RPC | `POST /a2a` | `SendMessage` for `answer_question` |

All three MCP tools are read-only, and two of them make no model call at all:

- `get_star_breakdown` counts reviews per star in SQLite. Language models invent
  plausible star distributions (see [the explainer](docs/star-breakdown-explainer.md)),
  so this number never comes from a model.
- `review_evidence` ranks reviews for an aspect ("fit", "noise") with local
  embeddings. Retrieval only, no generation.
- `get_summary` returns the pre-generated summary, with the star breakdown
  recomputed from the database and a `quote_verbatim` flag on every quote. Today
  40 of 42 quotes appear word for word in a stored review. Of the 2 that don't, one
  had a clause cut by the model and one only differs by an HTML line break (`<br />`)
  in the stored review. The flag says so instead of hiding it.

Versions: MCP spec 2026-07-28 (`@modelcontextprotocol/server` v2, which also
serves 2025-era clients) and A2A 1.0 (`SendMessage`, `A2A-Version: 1.0`).

### Add Sift to Claude Desktop

Clone the repo, run `npm install`, then add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sift": {
      "command": "npm",
      "args": ["run", "--silent", "--prefix", "/path/to/sift-mvp", "mcp:stdio"]
    }
  }
}
```

Then ask Claude: "Use Sift to get the star breakdown for B09B9VR2RK."

### Call it over HTTP

```bash
# Agent card (public)
curl -s https://<host>/.well-known/agent-card.json

# A2A: ask a question
curl -s https://<host>/a2a \
  -H 'content-type: application/json' -H 'A2A-Version: 1.0' -H "x-api-key: $SIFT_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"m1","role":"ROLE_USER","parts":[{"data":{"asin":"B09B9VR2RK","question":"Is it loud?"}}]}}}'
```

Every response carries a W3C `traceparent` header. Send one in and the trace ID is
kept, so a multi-agent caller can follow one request across hops.

### Security and limits

- **API key.** `/mcp` and `/a2a` require an `x-api-key` header matching
  `SIFT_API_KEY`. In production, a missing `SIFT_API_KEY` makes both return 503
  rather than serving anyone.
- **Agent card origin.** In production the card only advertises `PUBLIC_BASE_URL`
  (must be https) and returns 503 without it. It never builds a URL from request
  headers, which could be spoofed and then cached.
- **Rate limit.** `SIFT_AGENT_RATE_LIMIT` requests per minute per API key (default
  60) across `/mcp` and `/a2a`, then 429 with `Retry-After`. The counter is in
  memory, which is right for one instance; it would need shared storage to scale out.
- **Web Q&A limits.** The Ask box's route (`/api/products/[id]/ask`) has no key,
  so it gets two limits instead. Each client IP gets `SIFT_WEB_RATE_LIMIT`
  questions per minute (default 10). All callers together get
  `SIFT_WEB_GLOBAL_RATE_LIMIT` per minute (default 120). Past either one, the route
  returns 429 with `Retry-After` and a message the Ask box shows as is. The IP is the
  first `X-Forwarded-For` entry, which Railway's edge sets. If that isn't a valid
  IP, `X-Real-IP` is used instead. If neither is valid, the request falls into one
  shared bucket. The global cap bounds how many web
  questions reach the model: even someone rotating IPs can't push past it. It
  counts valid questions, not Groq HTTP requests. The OpenAI client retries a
  failed call up to twice, so one question can make up to three requests. Both
  limits use fixed 60-second windows, not a rolling minute, so up to twice the
  limit can pass in the seconds around a window boundary. The global cap is not
  a cap on all Groq spend, either. A2A calls have their own
  limiter and share `LLM_API_KEY` unless `AGENT_LLM_API_KEY` is set, and the
  counters live in memory, so they reset when the service restarts. Questions are
  also capped at 500 characters.
- **Separate model key.** A2A questions use `AGENT_LLM_API_KEY` when set. Create
  it in its own Groq project and give that project a lower custom request limit,
  so agent traffic can't take all of the request quota. Groq enforces token limits
  per organization, though, so a heavy agent burst can still slow web Q&A. Full
  isolation needs a key from a separate Groq organization.
- **Bad input.** Malformed JSON-RPC bodies and messages get JSON-RPC errors
  (`-32700`, `-32600`, `-32602`), not a 500. The model's JSON is validated before
  it's returned.
- **No question text in logs.** See [Token observability](#deploy-railway).

### What v0 does not do

Declared on purpose, so nobody has to guess:

- **No writes.** Every tool and skill is read-only, so auth is a static API key
  (`SIFT_API_KEY`). No OAuth until there are user-scoped writes.
- **No streaming or long-running tasks.** The card says `streaming: false`.
  `SendMessage` returns a Message, not a Task.
- **No grounding scores yet.** `grounding_score` is `null` on every piece of
  evidence until a grounding check is wired in. A null beats a made-up number.
- **No `hedging_level` yet.** Also `null`, for the same reason.
- **No signed agent card.** Possible later.

### The contract is tested

`lib/contracts.ts` defines every schema once. The MCP tool definitions and the
agent card are generated from it, and `npm run contract:check` (run in CI)
compares what the server actually advertises with `contracts/snapshot.json`.
Any change to a tool or the card fails the build until `CONTRACT_VERSION` is
bumped and the snapshot is regenerated with `npm run contract:update`.
On pull requests, CI also compares the snapshot with the base branch's, so editing
a schema and its snapshot together still fails unless `CONTRACT_VERSION` moved.

## Deploy (Railway)

A `Dockerfile` is included. It ships `data/sift.db` (with baked summaries +
embeddings) and pre-caches the embedding model into the image.

1. Create a Railway service from this repo (it auto-detects the Dockerfile).
2. **Set these Variables in the Railway service.** Railway injects `PORT` itself.

   | Variable | Value | Without it |
   | --- | --- | --- |
   | `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Defaults to Groq |
   | `LLM_API_KEY` | your Groq key (`gsk_...`) | Q&A returns an error |
   | `LLM_MODEL` | `openai/gpt-oss-120b` | Defaults to gpt-oss-120b |
   | `LLM_REASONING_EFFORT` | `low` (or `medium`) | Defaults to `low` |
   | `SIFT_API_KEY` | a long random string you give agent callers | `/mcp` and `/a2a` return 503 |
   | `PUBLIC_BASE_URL` | the service's https URL | Agent card returns 503 |
   | `AGENT_LLM_API_KEY` | a key from a separate Groq project (recommended; token limits stay shared org-wide) | A2A shares `LLM_API_KEY` |
   | `SIFT_AGENT_RATE_LIMIT` | requests per minute per key | Defaults to 60 |
   | `SIFT_WEB_RATE_LIMIT` | web Q&A questions per minute per client IP | Defaults to 10 |
   | `SIFT_WEB_GLOBAL_RATE_LIMIT` | web Q&A questions per minute, all callers combined | Defaults to 120 |

   If you deployed before Dec 2026, check `LLM_MODEL`: an old value of
   `llama-3.1-8b-instant` points at a model Groq has retired, and Q&A will fail.
3. Deploy. Verify the product list, a summary, and a Q&A all work on the public URL,
   then check `/.well-known/agent-card.json` shows your https URL.

The two agent settings are checked separately. A failing agent card does not stop
`/mcp` or `/a2a` for callers who have the key. To cut off all agent access, unset
`SIFT_API_KEY` and confirm both routes return 503. To revoke one key, rotate it and
confirm the old key gets 401 (the new key keeps working).

**Token observability.** Each Q&A shows its token usage in the UI (per-answer + a
running session total) and logs a structured line to stdout that Railway captures:
`[token_usage] {"op":"qa","product_id":"…","caller":"web","question_chars":42,…}`. Search
`token_usage` in the Railway service logs to audit or troubleshoot high-usage
operations. The line records the caller (`web` or `agent`) and the question's length,
never the question text.

## What works / what doesn't

**Works well:**
These results are from gpt-oss-120b at reasoning effort `low` (2026-12-15). The
June 2026 Llama 3.1 8B results are kept in docs/eval-results.md for comparison.

- Quotes are real (Eval 1): every quote comes from a real review. 7 of 9 products
  pass the strict verbatim check; one quote drops a clause with "...", and one is a
  checker false positive on an HTML line break.
- Aspect extraction (Eval 2): the dominant aspect lands in the top 2.
- Star math (Eval 3): exact, because we **compute it from the database** rather than
  trust the model (see below).
- Grounded Q&A (Eval 5): the model hedges on thin evidence and won't invent facts
  (e.g. "is it vegan?" on a product no reviewer discusses → "no clear indication").
- RAG retrieval (Eval 4): strong (4/5–5/5 relevant) **wherever the asked-about
  aspect exists** in the reviews.

**Known limitations (the honest part):**
- **Models can't be trusted with star distributions.** Llama 3.1 8B produced star
  breakdowns that summed correctly but had the wrong per-star counts on all 9
  products, always biased optimistic. Sift still overrides whatever the model says
  with the real counts from the DB, whichever model is configured.
  → [docs/star-breakdown-explainer.md](docs/star-breakdown-explainer.md)
- **Llama over-counted on borderline-thin topics.** Asked "is it gentle on
  sensitive teeth?" with only one explicit review, Llama 3.1 8B said "multiple
  reviewers." Asked the same question three times, gpt-oss-120b said "one
  reviewer" every time.
  → [docs/rag-overcounting-explainer.md](docs/rag-overcounting-explainer.md)
- **Retrieval can miss the other side.** For "is it worth the price?" on Dentitox,
  the top 5 retrieved reviews were all positive, so the answer leaves out the 1-star
  "save your money" reviews. The answer is grounded but one-sided.
- **Eval 4 fails for absent content.** "Does this cause side effects?" can't return
  relevant sources because the curated supplements have almost no adverse-event
  reviews. It's a data gap, not a retrieval bug.
- **The catalog is gadgets, not apparel/cosmetics.** "Fashion" is glasses & shoe
  heels, "Beauty" is a flosser/IPL/eyelashes, so questions like "is the scent
  strong?" legitimately return "no reviews mention this."
- **SQLite concurrency** is demo-scale (WAL mode). Heavy concurrent Q&A could see
  contention.

**Eval scorecard (gpt-oss-120b):** `npm run validate` gives 24 pass, 2 fail, 1 warn.
By hand, 4 of 5 evals pass, scored the same way as the Llama run: Eval 1 is scoped
to the health products, where the only flag is a `<br />` checker false positive
(one fashion quote is also elided, outside that scope). The Eval 5 failure is a
keyword-check miss on a correct hedge. Eval 4 fails on the documented data gap.

**Reasoning effort:** on 19 comparable question pairs (a 20th medium call hit a
rate limit), every citation was a real review at both levels and neither invented
a review or a quote. Low made one wrong claim: on Irish Moss side effects it said
no other reviews mentioned side effects, while medium cited a third one from the
same retrieved set. Medium was more complete on two questions and low on one. Medium used about 2.3x the completion tokens, so Sift stays on
`low`.
Run it yourself with `npx tsx scripts/compare-effort.ts out.json low,medium`. Full results
in [docs/eval-results.md](docs/eval-results.md); model behaviors in
[docs/model-behavior-log.md](docs/model-behavior-log.md); per-phase build notes in
[docs/build-log.md](docs/build-log.md).

## Project layout

```
app/            Next.js routes (home, product detail, /api/*, /mcp, /a2a, agent card)
lib/            db, llm client, embeddings, prompts, display helpers,
                agent-core (shared Q&A and tool logic), contracts (schemas),
                mcp-server, agent-card, http-guard (key, rate limit, trace)
scripts/        seed, generate-summaries, generate-embeddings, validate, warm,
                mcp-stdio, contract (snapshot check), load-env
contracts/      snapshot.json: the advertised MCP and A2A contract, checked in CI
.github/        CI: typecheck + contract check
data/           reviews.json + sift.db (shipped with baked summaries+embeddings)
docs/           build log, eval results, model-behavior log, explainers,
                token-cost-analysis (dev capex + Groq/OpenAI/Anthropic inference costs)
curate_reviews.py   dataset curation (Amazon Reviews 2023, HF mirror)
```

## License

MIT, see [LICENSE](LICENSE). © 2026 Aditya Kalidindi.
