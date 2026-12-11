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
| Component/unit behaviour | `npx vitest run` | PASS — 40/40 |
| Data-table paging, tab keyboard, drawer focus | `src/components/ui.test.jsx` (new) | PASS — 6/6 |
| RBAC tab visibility + scope pill | `src/App.test.jsx` | PASS |
| Error/empty/loading states per tab | `src/tabs/tabs.test.jsx`, `phase5.test.jsx` | PASS |
| Lint on changed primitive file | `npx eslint src/components/ui.jsx` | PASS |

## Not verified (requires a running app)

1. Visual appearance at 1920 / 1440 / 1280 / 1024 / 768 / 390 / 360 px.
2. Real-data rendering of each of the 12 ERP tabs against a live backend.
3. Storefront pages (`storefront/`) end-to-end, including checkout/VietQR confirmation.
4. Screen-reader behaviour (NVDA/VoiceOver) on the shell, dialogs, palette.
5. Colour contrast measurements for every badge/tone combination.
6. Console errors and network failures per route.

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
