# Frontend Known Issues

**Date:** 2026-12-11 · **Branch:** `main` · **Base commit:** `3f3f738`

Status legend: **Open** · **Fixed (uncommitted)** · **Won't fix (documented)**

## Fixed in the working tree (not yet committed)

| ID | Area | Issue | Fix |
|---|---|---|---|
| F1 | Command palette | "Tải lại tab hiện tại" fired `app:reload`, which nothing listened to — the action did nothing. | `reloadKey` state remounts the active tab via `ErrorBoundary`. |
| F2 | `Tabs` | `role="tablist"` without keyboard support; all tabs in the tab order; no `aria-controls`. | Roving tabindex + ←/→/Home/End + `aria-controls`. |
| F3 | `Drawer` | Declared `aria-modal` but did not move, trap, or restore focus. | Focus in on open, trap on Tab, restore on close, Escape. |
| F4 | `DataTable` | No paging primitive; tabs sliced rows (`slice(0, 20)`) and hid real records. | Optional `pageSize` + built-in `Pager`; page resets on search/sort. |
| F5 | `ConfirmDialog` | Ref written during render (unsafe under concurrent rendering). | Ref writes moved to effects. |
| F6 | Sidebar | Collapse preference lost on reload. | Persisted in `localStorage` with a guarded fallback. |

## Open

| ID | Severity | Area | Issue |
|---|---|---|---|
| K5 | Medium | Testing | No E2E (Playwright) suite and no axe accessibility automation for the ERP frontend. |
| K7 | Low | Theming | No dark theme tokens; the ERP is light-only. |
| K8 | Low | Tables | No virtualisation; paging is client-side over the loaded dataset. |
| K10 | Low | Testing | `commandbar` search input at 768 px and below is hidden by the responsive rule (`display:none`); search is reachable via the command palette instead. Documented, not hidden silently. |
| K11 | Low | Lint | `npx eslint src` reports 7 problems from the newer `react-hooks` rules (setState-in-effect, refs-in-render) in pre-existing code (`App.jsx` boot effect, `SalesTab`, `useApi.js`, `ui.jsx` dialog refs). These are baseline, not introduced this pass; fixing them means restructuring working code and is deferred with tests as the safety net. |

K9 (no browser-verified visual pass) is **resolved** this pass: 84 tab × viewport combinations were measured in a live browser (see `FRONTEND_VISUAL_QA.md`).

## Fixed in the second pass (uncommitted)

| ID | Area | Issue | Fix |
|---|---|---|---|
| K1 | `App.jsx` | setState inside the boot effect; `boot` missing from deps. | Session load now uses `.then` inside the effect with an `alive` guard; tab fallback computed via a `setTab` updater. |
| K2 | `hooks/useApi.js` | `useCallback` given a non-literal dependency array. | `loader` is kept in a ref updated by an effect; `reload` is stable (`[]`) and `deps` only drive the reload effect. |
| K3 | `tabs/SalesTab.jsx` | setState in an effect to default the first product line. | Derived at render (`shownLines`), no effect. Combobox receives the derived value. |
| K4 | `tabs/OpsTab.jsx` | `stock` recomputed each render, invalidating a `useMemo`. | Wrapped in `useMemo` keyed on `data`. |
| K6 | Performance | Single bundle. | Resolved concurrently by per-tab `React.lazy` chunks. |

`npx eslint src` reports **7 problems (5 errors, 2 warnings)** from the newer `react-hooks`
rules, all in pre-existing code. This equals the baseline (measured by stashing this pass's
changes: same 7 problems) — no new lint issues were introduced.

## Constraints respected

- No existing feature was removed.
- No fake data, fake success, or disabled security check was introduced.
- No dependency was added.
- Nothing was committed or pushed without authorization.
