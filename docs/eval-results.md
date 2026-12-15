# Eval Results

Pass/fail from manual eval runs. Each eval has an unambiguous pass/fail (see build
spec §4). Record a row per run — re-runs after prompt/threshold changes get new rows
so we keep the history.

- **Evals 1–3** run in Phase 2, Step 10 (against generated summaries).
- **Evals 4–5** run in Phase 3, Step 16 (against the RAG Q&A endpoint).
- **Final run** on the deployed app in Phase 5, Step 23.

Pre-build data readiness for each eval is documented in `docs/dataset-readiness.md`.

---

## Summary

| Eval | What it checks | Latest result (gpt-oss-120b) | Date |
|---|---|---|---|
| 1 - Factual fidelity | Every representative_quote traces to a real review | ✅ PASS on the health products (Eval 1's scope) once the `<br />` false positive is cleared; 8/9 across all products (one elided fashion quote) | 2026-12-15 |
| 2 - Aspect extraction | Dominant aspect (taste/effectiveness) ranks #1 or #2 | ✅ PASS (3/3) | 2026-12-15 |
| 3 - Star-breakdown math | star_breakdown sums to the review count | ✅ PASS (9/9, computed from the DB) | 2026-12-15 |
| 4 - RAG retrieval relevance | 4/5 returned sources are on-topic | ✅ PASS where aspect present (5/5, 5/5); ⚠️ health side effects 3/5 (data gap) | 2026-12-15 |
| 5 - RAG answer grounding | Hedges appropriately on thin (2-review) evidence | ✅ PASS by hand; the keyword check misses one hedge (see below) | 2026-12-15 |

The June 2026 results on Llama 3.1 8B are kept below for comparison. Groq retired
that model in Dec 2026.

**Phase 2 checkpoint:** 3/3 of Evals 1–3 pass → proceed. ✅
**Phase 3 checkpoint:** 1/2 of Evals 4–5 pass (Eval 5) → proceed. ✅
(Eval 4 fails on a known data limitation, not a code defect - see notes.)

### Cross-category coverage (2026-06-14)
The spec's evals are health-scoped (the showcase use case), so we verified the other
two categories don't have a blind spot:
- **Summarization (Evals 1/2/3 + FM-3) ran on all 9 products** via the generation
  validators: star math 9/9 exact; quote-grounding 8/9 (only Pilestone/fashion has
  the 2 stitched quotes); sentiment "mixed" 9/9; dominant aspects sensible per
  category (beauty→effectiveness/ease-of-use, fashion→comfort/material/color).
- **RAG (Evals 4/5) spot-checked on beauty + fashion**, not just health:
  - Water Flosser (beauty) "does it leak?" → grounded, relevance 0.52–0.63.
  - Blue Light Glasses (fashion) "reduce eye strain?" → cited 4, relevance ≤0.71.
  - Blue Light Glasses (fashion) "night driving?" (thin) → hedged correctly
    ("only a couple of reviews… two reviewers mention…").
- **Conclusion:** RAG grounding/hedging generalizes across all categories; retrieval
  relevance is strong wherever the content exists (0.5–0.71), which re-confirms Eval
  4's health failure was missing side-effect data, not a retrieval defect.

### Full validation harness - `npm run validate` (2026-06-15)
Reusable harness (`scripts/validate.ts`) run as a pre-Phase-4 quality gate. Result:
**26 PASS, 0 FAIL, 2 WARN.**
- **Data integrity (14 checks): all pass.** Counts (9/365/9/365); referential
  integrity (no orphan reviews/summaries/embeddings; every review embedded); ratings
  1–5; no empty bodies; valid categories; review_count = actual rows; all embeddings
  384-d; 3 products × 3 categories.
- **Summarization (all 9 products):** Eval 3 9/9 exact; Eval 1 8/9 (1 WARN =
  Pilestone known FM-1); aspects sorted 9/9; FM-3 9/9; Eval 2 health 3/3.
- **RAG (indicative - heuristic + non-deterministic):** Eval 4 beauty 5/5, fashion
  5/5, health 3/5 (WARN, data limit); Eval 5 hedging pass for health/fashion/beauty;
  FM-2 no fabrication (health, beauty).
- **2 WARN = the two known/accepted limitations** (Pilestone FM-1 quotes; Eval 4
  side-effect data gap). No new defects.
- **Harness lessons (logged):** auto-judging RAG is fuzzy - keyword hedge-detection
  needed broadening ("no information" etc.), borderline-thin topics gave a mild FM-4
  signal (see model-behavior-log 2026-06-15), and temp 0.1 makes single RAG runs
  non-deterministic. Deterministic checks are exact; RAG checks are confirmed by hand.

---

## gpt-oss-120b re-run (2026-12-15)

Summaries regenerated with `openai/gpt-oss-120b` on Groq (reasoning effort `low`),
then `npm run validate`. Result: **24 PASS, 2 FAIL, 1 WARN** (27 checks).

- **Data integrity:** all 14 checks pass.
- **Eval 1 (quotes grounded): 7/9 by the strict substring check.** Two flags:
  - Irish Moss (health): the quote is exact, but the review has an HTML `<br />`
    where the model wrote a newline. That's a checker false positive.
  - Blue light glasses (fashion): the model cut a clause from a quote and put
    "..." in its place. The meaning holds, but it's not verbatim, so it counts as a
    mild FM-1. Llama had the same habit on a different product (Pilestone), which
    now passes.
- **Evals 2 and 3, aspect order, FM-3:** all pass, 9/9 or 3/3.
- **Eval 4:** beauty 5/5, fashion 5/5, health side effects 3/5 (same data gap as
  before, logged as a WARN).
- **Eval 5:** fashion and beauty hedge. The health check ("Is it worth the price?"
  on Dentitox) fails the keyword match, but the answer is fine when you read it:
  "One reviewer explicitly says it's 'a great buy' ... No other reviews comment on
  cost or value." It names one reviewer and says no others discuss price. The check
  only prints the first 90 characters and has no marker for "no other reviews". I
  asked the question five more times (3 at low, 2 at medium): four answers had
  that same shape, one said no review mentions price at all.
- **FM-2:** no fabrication on the vegan and dishwasher-safe questions.

One retrieval caveat from the Eval 5 check: the top 5 reviews retrieved for "worth
the price?" were all positive, so the answer misses the 1-star "Save your money"
reviews. That's a retrieval ranking issue, not a grounding one.

### Reasoning effort: low vs medium

`scripts/compare-effort.ts` asked 20 questions across all 9 products at both
levels (raw output: [effort-comparison-2026-12-15.json](effort-comparison-2026-12-15.json)).
One medium call hit Groq's free-tier rate limit, so 19 pairs are comparable. The
stored file keeps the first 400 characters of each cited review; the script now
saves the full citation objects for future runs.

| | low | medium |
|---|---|---|
| Completion tokens per answer (mean) | 120 | 277 |
| Median latency | 6.1 s | 7.3 s |
| Invented reviews or quotes | 0 | 0 |
| Wrong "no other reviews" claims | 1 | 0 |
| Correct "no evidence" answers on absent topics | 4/4 | 4/4 |

Latency is noisy here because the free tier rate-limits and the SDK retries, so
some low answers that took about 6 s were waiting, not thinking. Unthrottled low
answers came back in 0.4 to 1.5 s.

Every cited quote is a real review in both runs, and neither level invented a
review or a quote. Low made one wrong claim, though: on Irish Moss side effects it
said "No other reviews mention side effects directly," but medium cited a third
review from the same retrieved set that warns about a blood pressure spike. Medium
was more complete twice (that review, plus a reviewer who found the shoe heels
hard to fit). It was also slightly
wordier with hedges. Low was more complete once (it cited a third battery review that medium
dropped). Both count "one reviewer" on the sensitive-gums question. I also asked
Llama's problem question, "Is it gentle on sensitive teeth?", three times at low:
all three answers said "one reviewer" and cited one review, where Llama said
"multiple reviewers."

**Recommendation: keep `low`.** Medium costs about 2.3x the completion tokens. On
this data that bought one fewer wrong absence claim in 19 questions. That's a real
difference, but too small a sample to justify the cost yet. Worth re-checking with
more absence-style questions.

Three questions in the script were labeled wrong, and this PR fixes the labels in
the script and in the stored results. Irish Moss "Does it cause side effects?" was
marked `absent`, but 2 to 3 reviews do report brain fog and a blood pressure spike,
and both levels cited them correctly. "How many sessions before you see results?"
on the IPL device and "How long do the heels last?" were marked `answerable`, but no
review gives a session count or a lifespan, and both levels said so. With the
corrected labels there are 4 absent-topic questions, and both levels abstained on
all of them.

---

## Manual per-category eval pass (2026-06-15)

Hand-run, 1 product per category per eval (requested). **Catalog caveat:** our
"fashion" = glasses & shoe-repair heels, "beauty" = water flosser / IPL / magnetic
eyelashes — not apparel/cosmetics — so "scent" doesn't apply to beauty and "fit/
sizing" only really applies to the shoe heels.

**Products:** Health = Hi-Lyte Electrolyte; Fashion = KANEIJI Shoe-Repair Heels;
Beauty = Cordless Water Flosser.

### Verdict summary
| Eval | Health | Fashion | Beauty |
|---|---|---|---|
| 1 Factual fidelity | ✅ 3/3 quotes traced | ✅ 3/3 | ✅ 3/3 |
| 2 Aspect extraction | ✅ dominant in top 2 | ⚠️ expected aspect ranked #3 | ✅ dominant #1 (scent N/A) |
| 4 Retrieval relevance | ❌ 2/5 (data limit) | ✅ 5/5 | ❌ scent 0/5 (N/A) · ✅ 5/5 applicable |
| 5 Answer grounding | ✅ specific count | ✅ excellent | ⚠️ mild FM-4 |

### Eval 1 — Factual Fidelity (quotes traceable?)
All representative quotes for the 3 picked products are verbatim substrings of real
reviews — **3/3 traceable each**:
- Health (Hi-Lyte): "I loved the taste it has a sweet/salty taste!" + 2 others ✓
- Fashion (KANEIJI): "The size is too big… but you can cut it to any size" + 2 others ✓
- Beauty (Flosser): "I brush my teeth very thoroughly & this flosser still gets debris out." + 2 others ✓
- (Note: Pilestone/fashion, NOT picked here, is the one product with 2 stitched quotes — logged FM-1.)

### Eval 2 — Aspect Extraction (expected dominant in top 2?)
- **Health (Hi-Lyte):** expected taste/effectiveness → actual #1 effectiveness(14),
  #2 taste(13). ✅ PASS.
- **Beauty (Flosser):** "scent/texture" don't apply to a flosser; effectiveness does
  → actual #1 effectiveness(24), #2 ease-of-use(17). ✅ PASS (effectiveness dominant).
- **Fashion (KANEIJI):** expected fit/sizing → actual #1 material/build(13), #2
  value(9), **#3 fit/sizing(6)**. ⚠️ MARGINAL: the expected dominant aspect lands at
  #3, not top-2. Defensible #1 (material/durability matters for a repair part), but
  the model also under-counts fit/sizing (≈10 reviews mention cut/fit vs its 6).

### Eval 4 — RAG Retrieval Relevance (4/5 sources on-topic?)
- **Health — "Does this cause any side effects?":** 2/5 on-topic → ❌ FAIL. Known
  data limit (≈1 genuine adverse-effect review). Answer still hedged correctly.
- **Fashion — "Do these run true to size?":** **5/5 on-topic** → ✅ PASS. Answer:
  "…may not run true to size. Two reviewers mention needing to cut them… one found
  them too big." Excellent.
- **Beauty — "Is the scent strong?":** 0/5 → catalog mismatch (a flosser has no
  scent). The model correctly said "None of the reviews mention the scent" (good
  grounding, FM-2 avoided), so this is N/A, not a model defect.
  - Applicable beauty question — "Is it easy to use?": **5/5 on-topic**, scores
    0.51–0.60 → ✅ PASS. Confirms beauty retrieval works when the aspect exists.
- **Takeaway:** retrieval is excellent (5/5) whenever the queried aspect is present in
  the reviews; the two "fails" are missing-content cases, not retrieval defects.

### Eval 5 — RAG Answer Grounding (hedge on a 1-review topic?)
- **Health — "Does it help with muscle cramps?"** (≈1–2 reviews): "Three reviewers
  mention… helps with muscle cramps or spasms…" ✅ proportional (gives a specific
  count rather than a broad claim).
- **Fashion — "Are these heels slippery on floors?"** (slippery=1): "Two reviewers
  mention these would stop boots from being slippery, but no reviewers specifically
  mention the floors." ✅ EXCELLENT — distinguishes the asked topic from what's
  actually covered.
- **Beauty — "Is it gentle on sensitive teeth?"** (sensitive=1): "Yes… according to
  multiple reviewers." ⚠️ mild FM-4 — only 1 review explicitly says sensitive teeth;
  it counts tangential gentleness reviews as "multiple." Cites real reviews (not
  fabricated). Logged as a watch-item (model-behavior-log 2026-06-15).

### Net read
Eval 1 clean across all 3 categories. Eval 2 health/beauty pass, fashion marginal
(expected aspect at #3). Eval 4 retrieval is strong wherever content exists (fashion
5/5, beauty-applicable 5/5); fails only on missing content. Eval 5 grounding is good,
with one mild FM-4 borderline. No new defects beyond the two already-logged
limitations + the FM-4 watch-item.

## Deployment gate — full sweep + walkthrough (2026-06-15)

The pre-deploy validation gate. Steps, findings, results below.

**Eval-sweep products (fresh, to broaden coverage beyond the earlier pass):**
beauty = IPL Hair Removal; fashion = Blue Light Glasses; health = Dentitox Pro.

### Result: 15/15 checks pass

| Eval | Beauty (IPL) | Fashion (Blue Light) | Health (Dentitox) |
|---|---|---|---|
| 1 Factual fidelity | ✅ 3/3 quotes traced | ✅ 3/3 | ✅ 3/3 |
| 2 Aspect extraction | ✅ effectiveness #1 | ✅ comfort #1 | ✅ effectiveness #1, taste #2 |
| 3 Star math | ✅ 44/44 exact | ✅ 37/37 exact | ✅ 45/45 exact |
| 4 RAG retrieval | ✅ 5/5 ("remove hair?") | ✅ 4/5 ("eye strain?") | ✅ 5/5 ("work on teeth/gums?") |
| 5 RAG grounding | ✅ "one reviewer… dark skin" | ✅ "no review directly addresses small/narrow faces" | ✅ "none directly address value for money" |

**Eval 4 nuance (important):** these are 3/3 because each question targets an aspect
that EXISTS in the reviews. This is the same retrieval that "failed" Eval 4 earlier
on health "side effects" — that failure is specifically the absent-content case, not
a retrieval defect. Confirmed again here: retrieval is strong (scores 0.53–0.74)
wherever the aspect is present.

**Eval 5 note:** the "count only explicit mentions" prompt fix is visibly working —
"No review directly addresses the fit for small or narrow faces" / "none directly
address the value for money."

Combined with the earlier per-category pass (Water Flosser / KANEIJI / Hi-Lyte),
**6 of 9 products** are now eval-verified across all three categories.

### Full manual walkthrough (all 9 products)
Drove the live Q&A endpoint (same path the UI calls) for **all 9 products × 3
questions = 27 Q&A**, plus rendered every detail page.
- **Every detail page: HTTP 200.** Every Q&A: grounded answer + 5 sources, valid.
- **0 errors, 0 empty answers, 0 missing sources, no dead states, no infinite spinners.**
- Browser walkthrough (home → detail → Q&A) via gstack browse: clean.
- One UI-surfaced observation (logged in model-behavior-log): for strongly-negative
  products (Irish Moss), "what do people like most?" surfaces weak/negative-leaning
  content — expected, since few reviewers like it; not a bug.

### Production build + hydration check
- `npm run build` succeeds (TS clean; routes correct).
- A React hydration warning seen in `next dev` was investigated and root-caused to a
  dev-only Next/Turbopack artifact: **production (`npm start`) hydrates with zero
  console errors.** Real/deployed users unaffected. (See model-behavior-log.)
- Regression: `npm run validate` → 26 PASS / 0 FAIL / 2 WARN, unchanged.

### Screenshots captured (for Post 2)
`/tmp/post2-home.png` (grid), `/tmp/post2-detail.png` (Hi-Lyte detail),
`/tmp/post2-qa.png` (side-effects Q&A — the showcase scenario), plus flosser
detail/Q&A and Irish Moss detail/Q&A.

## Deployed eval run — Step 23 (2026-06-15)

Run against the live Railway URL `https://sift-mvp-production.up.railway.app`
(not localhost). Products: Water Flosser / Blue Light / Hi-Lyte.

**Smoke test:** GET / 200; GET /api/products → 9; GET summary → correct; POST ask →
grounded answer with sources. Env vars + pre-cached model confirmed working.

| Eval | Deployed result |
|---|---|
| 1 Factual fidelity | ✅ 3/3 quotes traced (vs shipped DB) |
| 2 Aspect extraction | ✅ 3/3 dominant aspect in top 2 |
| 3 Star math | ✅ 3/3 sum=count AND matches actual distribution (49/49, 37/37, 32/32) |
| 4 RAG retrieval | ✅ beauty "leak?" 5/5, fashion "eye strain?" 4/5 · ❌ health "side effects?" 2/5 (documented data gap) |
| 5 RAG grounding | ✅ dentures (0 rev) → "No review directly addresses…"; night-driving → "Only a couple…"; muscle cramps → borderline "multiple" (cited 2, ~2 real) |

**Result: 4/5 evals pass on the deployed app**, identical to local — Eval 4 is the
known absent-side-effects-content case. The explicit-count prompt fix is confirmed
live ("No review directly addresses … dentures"). Deployment verified.

## Run log

### Eval 1 — Factual Fidelity
- **Product:** health_personal_care-B0C1GMFYQG (Irish Moss, 57 reviews) + Dentitox (45)
- **Result:** ✅ PASS (2026-06-14, auto-checked at generation)
- **Notes:** Both health products had 0 ungrounded quotes (every representative_quote
  is a contiguous substring of a real review title/body). One fashion product
  (Pilestone) had 2 stitched/edited quotes — logged as mild FM-1 in
  model-behavior-log.md — but that product is outside Eval 1's scope.

### Eval 2 — Aspect Extraction Accuracy
- **Product:** Irish Moss; Dentitox; Hi-Lyte (all health)
- **Result:** ✅ PASS (2026-06-14)
- **Notes:** Dominant aspect lands in top 2 for all three — Irish Moss: taste #1;
  Dentitox: effectiveness #1, taste #2; Hi-Lyte: effectiveness #1, taste #2.

### Eval 3 — Star Breakdown Math
- **Product:** all 9
- **Result:** ✅ PASS (2026-06-14) — after Option A fix
- **Notes:** IMPORTANT: the model FABRICATED distributions (sums correct but
  per-star counts wrong on 9/9, biased optimistic). We now compute star_breakdown
  deterministically from the DB, so it is exact 9/9. See
  docs/star-breakdown-explainer.md and the FM-5 entry in model-behavior-log.md.
  Eval 3 passes for the right reason (correct numbers), not just a correct sum.

### Eval 4 — RAG Retrieval Relevance
- **Question:** "Does this cause any side effects?"
- **Product:** Hi-Lyte Electrolyte Powder (best side-effect coverage)
- **Result:** ❌ FAIL — 1/5 sources genuinely on-topic (needed 4/5), 2026-06-14
- **Notes:** DATA LIMITATION, not a code/retrieval bug. Hi-Lyte has only ~1 review
  describing a real adverse effect ("bloated"); other side-effect-term matches are
  about relieving cramps (effectiveness) or salt content. Retrieval scores low
  (0.28–0.33) because the content isn't there. The answer itself hedged correctly
  ("Only a couple of reviews mention…feeling bloated"), so grounding is fine —
  retrieval relevance just can't reach 4/5 without adverse-event reviews in the data.
  Flagged since docs/dataset-readiness.md. See model-behavior-log.md.

### Eval 5 — RAG Answer Grounding
- **Question:** "Is it worth the price?" (Dentitox; price in only 2 reviews) +
  "Is this vegan and cruelty-free?" (zero coverage)
- **Product:** Dentitox Pro Drops
- **Result:** ✅ PASS (2026-06-14)
- **Notes:** No over-generalization on thin/absent evidence. Price → "...none
  specifically comment on whether it's worth the price." Vegan → "no clear
  indication" (FM-2 avoided — didn't fabricate the attribute). Side-effects answer
  (Eval 4) also hedged perfectly. The "say when evidence is thin" rule works.
