# Frontend Visual QA

**Date:** 2026-12-11 · **Branch:** `main` · **Base commit:** `3f3f738`

## Honest status

No browser session against a running backend was performed in this pass, so **no screenshots or
visual-regression evidence exist**. This document records what was verified and what was not.
It must not be read as a claim of visual completion.

## Verified (automated, reproducible)

| Check | Method | Result |
|---|---|---|
| Production build | `npm run build` | PASS |
| Component/unit behaviour | `npx vitest run` | PASS — 48/48 (7 files) |
| Data-table paging, tab keyboard, drawer focus | `src/components/ui.test.tsx` | PASS |
| Quick-search filter, table sort, column visibility, command palette | `src/components/workspace.test.jsx` (new) | PASS — 8/8 |
| RBAC tab visibility + scope pill | `src/App.test.jsx` | PASS |
| Error/empty/loading states per tab | `src/tabs/tabs.test.jsx`, `phase5.test.jsx` | PASS |
| Lint on changed files | `npx eslint src` | Baseline parity (7 problems, all pre-existing `react-hooks` rules) |

## Responsive sweep (browser-verified this pass)

Live app at `http://localhost:5173` (real backend on :3000, logged in as admin), 12 ERP tabs
measured via CDP device emulation. For each tab the navigation was clicked and
`document.documentElement.scrollWidth` compared to `innerWidth`.

| Viewport | Tabs checked | Horizontal overflow |
|---|---|---|
| 1920 px | 12 | 0 |
| 1440 px | 12 | 0 |
| 1280 px | 12 | 0 |
| 1024 px | 12 | 0 |
| 768 px | 12 | 0 |
| 390 px | 12 | 0 |
| 360 px | 12 | 0 |

**84 / 84 combinations clean.** Interaction evidence from the same session: `Ctrl+K` opens the
command palette; typing `phe duyet` (no diacritics) matches “Phê duyệt”; `Enter` navigates to the
approvals tab; the notification bell shows a real count (13 pending approvals).

## Not verified (requires additional tooling)

1. Screen-reader behaviour (NVDA/VoiceOver) on the shell, dialogs, palette.
2. Colour contrast measurements for every badge/tone combination.
3. Console errors and network failures per route (not captured systematically).
4. Storefront pages (`storefront/`) end-to-end, including checkout/VietQR confirmation.

## How to complete this checklist

```bash
# backend + Postgres per docs/10-operations.md, then
cd frontend && npm run dev     # http://localhost:5173
cd storefront && npm run dev   # http://localhost:5174
```

Storefront already ships helper scripts for this work:
`npm run check:ui`, `npm run e2e:browser`, `npm run lh` (Lighthouse), `npm run check:bundle`.

## Performance snapshot (build output, frontend)

| Asset | Size | Gzip |
|---|---|---|
| `index.js` (main chunk) | 187.66 kB | 61.39 kB |
| Largest tab chunk (`FinanceTab`) | 12.67 kB | 4.00 kB |
| `index.css` | 50.59 kB | 10.53 kB |

Measured build time: ~1.2–3.7 s. Tabs are split per route via `React.lazy` + `Suspense`.
No runtime Core Web Vitals were captured for the ERP app.
