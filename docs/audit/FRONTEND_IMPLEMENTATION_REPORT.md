# Frontend Implementation Report

**Branch:** `main` · **Base commit:** `3f3f738` · **Date:** 2026-12-11
Nothing in this report was committed or pushed; all work is in the working tree.

## Scope of this pass

The frontend already carried a substantial enterprise design system from earlier work, so this
pass focused on **correctness of the shared layer** (shell, primitives, accessibility, tests)
rather than restyling pages that were already consistent.

## Files changed

| File | Change |
|---|---|
| `frontend/src/App.jsx` | Persisted sidebar collapse preference (`localStorage`, guarded); replaced the dead `app:reload` event with a real `reloadKey` that remounts the active tab through `ErrorBoundary`. |
| `frontend/src/components/ui.jsx` | `Tabs`: WAI-ARIA tabs pattern (roving tabindex, ←/→/Home/End, `aria-controls`). `Drawer`: focus in, focus trap, focus restore, Escape. `DataTable`: optional `pageSize` with built-in `Pager`, page reset on search/sort change. `ConfirmDialog`: ref writes moved out of render into effects. |
| `frontend/src/tabs/OpsTab.jsx` | Removed `slice(0, 20)` truncation that hid real shipments/POs; uses `pageSize={10}` instead. |
| `frontend/src/components/ui.test.jsx` | **New.** 6 tests covering paging, paging reset, no-pager case, roving tabindex, arrow/Home/End keys, Drawer focus + Escape. |
| `docs/audit/*` | Audit, design system, implementation, QA and known-issues documentation. |

Pre-existing uncommitted work in `App.jsx`, `shell.jsx`, `ui.jsx`, `styles.css`, `OpsTab.jsx`,
`CommandPalette.jsx`, `useSearch.js` was preserved and built upon, not reverted.

## Verification

| Check | Result |
|---|---|
| `npm run build` | **PASS** — per-tab lazy chunks; main chunk 187.73 kB JS (61.43 kB gzip), 50.59 kB CSS (10.53 kB gzip) |
| `npx vitest run` | **PASS** — 7 files, 48 tests |
| `npx eslint src` | Baseline parity — 7 pre-existing problems, none introduced |

Bundle: the single 139.73 kB-gzip bundle became a 61.43 kB-gzip shell plus 12 on-demand tab
chunks (largest `FinanceTab`, 4.00 kB gzip), a ~56% cut to the initial payload.
| `npm run build` (storefront) | **PASS** |

## Second pass (same session)

| File | Change |
|---|---|
| `frontend/src/App.jsx` | Session boot moved out of a setState-in-effect pattern (`.then` + `alive` guard, `setTab` updater). |
| `frontend/src/hooks/useApi.js` | `reload` made stable via a `loader` ref; `deps` now only drive the reload effect. |
| `frontend/src/tabs/SalesTab.jsx` | First product line derived at render instead of set in an effect. |
| `frontend/src/tabs/OpsTab.jsx` | `stock` memoised. |

## What was deliberately not done

- No page-level visual redesign: the existing token-driven system is already consistent, and
  restyling without browser verification would be unverifiable churn.
- No new dependencies (no chart library, no table library, no a11y library) — the repository
  rule is no arbitrary dependency additions.
- No fabricated modules for capabilities the backend does not expose.
- No commit or push (explicit authorization not given).

## Backend dependencies surfaced

None were invented. The reload action now works entirely client-side; notification data still
comes from the real `/api/approvals` endpoint.
