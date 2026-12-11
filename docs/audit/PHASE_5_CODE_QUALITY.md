# Phase 5 - Code Quality

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec03` (`main`)
- **Status:** Substantially done - linting added and source cleaned; frontend lint remains OPEN

## 1. Structure and size

- Layering is clean: `routes/` (HTTP) -> `modules/<domain>/service.js` (business rules) -> `common/` (db, auth, scope, errors, audit).
- No oversized files: largest route 359 lines, largest frontend component 391 lines.
- One shared `norm()` helper in `common/db.js`; no duplicated money/date helpers across modules.
- Time handling is centralized in `common/time.js` (Asia/Ho_Chi_Minh).

## 2. Linting (CODE-1) - added

- **Finding:** the repository had **no linter at all**, so unused code and dead branches accumulated unnoticed.
- **Fix:** ESLint 9 flat config in `backend/eslint.config.js` and `agent_svc/eslint.config.js`, with `lint` scripts and a CI step (`npx eslint src`) in the backend job.
- **Rules kept as errors:** `no-unused-vars`, `no-undef`, `no-dupe-keys`, `no-unreachable`.
- **Rules relaxed with justification (documented in the config):** `no-useless-escape` (redundant escapes inside character classes are harmless and aid readability), `no-empty` for diagnostic scripts only, `no-unused-vars` in tests (destructuring a subset of a db helper is normal).

## 3. Cleanup from lint findings

- **Backend source: 43 findings -> 0.** Removed unused imports across routes and modules, one genuinely dead local (`riskInNote` in `approvals.js`, where line 304 already passes `allNotes` to `needsLegal`), an unused `tzParts`, `pad2` and `leads`.
- **Unused dependency removed:** `uuid` was never required (`csv-parse` is used via a lazy require in `finance.js`, so it stays).
- **`var r` redeclared in both branches of `sales/service.js`:** rewritten as a single `let r` declaration. Behaviour unchanged (it was hoisted out of the block before).
- **Agent service:** removed a dead `c` in `createTicket` (the transaction path is decided by `conn.lock`, not `c`), a dead `lower`, and the unused `findCustomerByContact`.
- **One real bug avoided:** while removing imports I cut `fs`/`path` from `approvals.js` even though line 9 reads the approval matrix with them. The linter's `no-undef` caught it immediately and both were restored.

## 4. Tests

- Backend: **237/237 pass**, Agent: **41/41**, Frontend: **34/34**.
- New evals added in this programme: `eval-retrieval.js` (retrieval quality) alongside the existing `eval-public-chat.js` (leak safety).

## 5. What remains OPEN

1. **Frontend lint findings (5 errors, 2 warnings)** - ESLint with the React hooks plugin is now configured in `frontend/eslint.config.js` (`storefront/` still has none). The findings are real React issues and were left unfixed because they change ERP component behaviour: `setState` inside effects (`App.jsx:130`, `SalesTab.jsx:53`), refs read during render (`ui.jsx:202-203`), and a non-literal `useCallback` dependency list (`useApi.js:72`, a deliberate API where callers pass `deps`). Frontend lint is not yet wired into CI until these are resolved. Frontend tests remain 34/34.
2. TypeScript migration is not proposed: the codebase is plain JS and a migration would be a rewrite, not a fix.
3. Test coverage is broad by count but is not measured (no coverage report wired in).
4. Backend test files still report ~35 unused-variable findings, mostly destructuring in setup; left as-is because editing 35 test files adds regression risk for no behavioural gain.
