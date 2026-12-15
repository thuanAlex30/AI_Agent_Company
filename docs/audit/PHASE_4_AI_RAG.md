# Phase 4 - AI Agent & RAG Quality

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec03` (`main`)
- **Status:** Partial - retrieval improved and now measured; LLM-facing limits remain OPEN

## 1. What the AI layer actually is (audited, no invention)

Two distinct systems:

| System | Mechanism | Notes |
|---|---|---|
| Internal agent (`agent_svc/src/agent.js` + 12 skills) | Deterministic SQL-driven skills over 12 departments, plus a daily brief | Rule-based; no free-form tool execution by a model |
| Public storefront chat (`src/brain/public.js`, `cskh.js`) | Intent routing by regex + a retrieval step over `knowledge_public/*.md` (16 chunks) + a leak guard | Retrieval is lexical (word overlap), not embeddings |

`OPENROUTER_API_KEY`/`OPENROUTER_MODEL` configure the model provider (OpenRouter, Gemma 4). The public chat path audited here produces replies from the knowledge corpus and templates, and only calls the model when `PUBLIC_LLM=1`; the model output is always passed through the leak guard. The documentation must not claim more than this.

## 2. Agent scope and authorization

- Department scoping is enforced in the backend per role, fail-closed; the agent service authenticates with internal/public keys and does not grant itself permissions.
- Skills read through scoped connections; no skill mutates data outside its scope.
- Sensitive fields (cost, salary, stock quantities, revenue) are never exposed to the public chat; `guardPublic` masks them even if they appear in text.

## 3. RAG quality (AI-1) - measured and improved

- **Root cause:** `ragPublic` scored chunks by raw count of overlapping words with no weighting, so common words ("đơn", "giá", "của") dominated distinctive ones ("VAT", "teabreak", "combo"), and ties were broken by file order. There was no retrieval test at all - only a leak test.
- **Fix:** IDF weighting (`log(1 + N/df)`), title tokens counted as a strong signal, an exact-phrase bonus, and a Vietnamese stopword list applied after accent stripping (needed because `norm()` maps "tôi" and "tới" to the same token `toi`).
- **New eval:** `agent_svc/scripts/eval-retrieval.js` - 22 labelled question/chunk pairs reporting recall@K and recall@1.

| Metric | Before | After |
|---|---|---|
| recall@3 | 19/22 = 86.4% | **22/22 = 100%** |
| recall@1 | 12/22 = 54.5% | **17/22 = 77.3%** |

- **No regression:** leak eval 50/50 with 0 leaks; agent suite 41/41.
- One apparent miss was a duplicate-knowledge artefact (shipping text exists in both `van-chuyen.md` and `policy-ship.md`), handled by accepting either source rather than by tuning the ranker.

## 4. Grounding and citation

- Replies append `(Nguồn: public/<file>#<title>, ...)` when chunks are used.
- `sources` is returned in the response payload for the policy, info, complaint and lookup intents.
- Policy answers only quote the first lines of the top chunk, capped at 300 chars.
- **OPEN:** there is no automated check that every factual claim in a reply is entailed by a retrieved chunk. The eval checks that the right chunk was retrieved, not that the sentence is faithful.

## 5. Safety and guardrails

- **Prompt injection:** regex block plus a CSKH ticket; covered by 15+ adversarial eval cases.
- **Leak masking:** stock/revenue/cost/salary masked, with the S5 refinement that only numbers in the sensitive context are masked, not every number in the sentence.
- **Debt privacy (SEC-01):** chat refuses to quote debt amounts and redirects to the 2-factor lookup page.
- **Human in the loop:** the agent never approves payments or posts journals on its own; approval stays with a human in the ERP.

## 6. Cost and latency

- `messages` rows record approximate tokens and latency per reply.
- **OPEN:** there is no hard cost budget or rate limit specific to the chat endpoint beyond the global API limiter. Recommended: a per-session message cap and a token budget alert.

## 7. Remaining OPEN items

1. Faithfulness/groundedness scoring (claim-by-claim entailment against retrieved chunks).
2. Embedding-based retrieval if the corpus grows well beyond 16 chunks; lexical retrieval is appropriate at this size but will not scale indefinitely.
3. Chat-specific cost budget and rate limit.
4. Distributed tracing across backend -> agent (see Phase 3).
