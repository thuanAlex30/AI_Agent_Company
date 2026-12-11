# Frontend Enterprise Audit

**Repository:** AI_Agent_Company (`D:/Du_An_2026`)
**Branch:** `main` (up to date with `origin/main`)
**Commit inspected:** `3f3f738` — *fix(ci): seed-storefront ghi audit cho stock_moves (invariant I4)*
**Audit date:** 2026-12-11
**Working tree at audit start:** dirty (pre-existing, preserved) —
`frontend/src/App.jsx`, `shell.jsx`, `ui.jsx`, `styles.css`, `tabs/OpsTab.jsx` modified;
`components/CommandPalette.jsx`, `hooks/useSearch.js` untracked.

---

## 1. Application inventory

Two independent frontends exist in the repository:

| App | Path | Stack | Audience |
|---|---|---|---|
| ERP workspace | `frontend/` | React 18 + Vite 5 | Internal employees (authenticated) |
| Storefront | `storefront/` | React 18 + Vite 5 + react-router-dom 6 | Public customers |

### 1.1 ERP workspace (`frontend/src`)

**Shell**
- `App.jsx` — auth boot, RBAC tab visibility, routing between tabs, toasts, keyboard shortcuts.
- `components/shell.jsx` — `AppSidebar` (grouped, collapsible nav) and `CommandBar` (breadcrumbs, global search, notification popover fed by real `/api/approvals`, account menu, scope pill).
- `components/CommandPalette.jsx` (new, untracked) — Ctrl/Cmd+K palette over permitted tabs + real actions.
- `hooks/useSearch.js` (new, untracked) — search context + Vietnamese-aware `normText` matching.
- `components/Login.jsx`, `components/ErrorBoundary.jsx`, `components/icons.jsx`.

**Tabs (12, each mapped to a backend capability domain)**

| Tab | File | Read permission gate |
|---|---|---|
| CEO | `CeoTab.jsx` | `finance.read` |
| Sales | `SalesTab.jsx` | `orders.read` |
| Finance | `FinanceTab.jsx` | `finance.read` |
| Ops / Kho | `OpsTab.jsx` | `orders.read` |
| CSKH | `CskhTab.jsx` | `orders.read` |
| Marketing | `MarketingTab.jsx` | `orders.read` |
| HR | `HrTab.jsx` | `hr.read` |
| IT | `ItTab.jsx` | `orders.read` |
| Legal | `LegalTab.jsx` | `audit.read` |
| QA | `QaTab.jsx` | `orders.read` |
| Product | `ProductTab.jsx` | `orders.read` |
| Approvals | `ApprovalsTab.jsx` | `approvals.read` |

`owner`/`ceo` roles bypass the gate for visibility only; the backend still enforces every write.

**Shared layer**
- `components/ui.jsx` — `PageHeader`, `SectionCard`, `StatusBadge`, `Skeleton`, `LoadingState`, `EmptyState`, `ErrorState`, `Alert`, `FormField`, `DataTable`, `Pager`, `ConfirmDialog`, `Drawer`, `Tabs`, `KpiHero`, `KpiCard`, `Sparkline`, `BarList`, `Timeline`, `useMutation`.
- `hooks/useApi.js` — `useQuery` (stale-while-revalidate, race-guarded), `errText`/`friendlyErr` (Vietnamese error mapping).
- `api.js` — single API client: CSRF header, refresh-once-and-retry on 401 with a shared refresh promise, idempotency key preserved across retry.
- `styles/tokens.css` + `styles.css` (~59 KB) — "Midnight Ledger" design system: ink/surface/accent/semantic colour ramps, type scale, spacing, radius, elevation, motion, layout and z-index tokens.

### 1.2 Storefront (`storefront/src`)

Pages: `Home`, `Landing`, `Catalog`, `Detail`, `SearchPage`, `Cart`, `Checkout`, `Confirm`, `Lookup`, `Promos`, `Services`, `Support`, `DemoFb`, `AiAgent`, `NenTang`.
Components: `Layout`, `ProductCard`, `VietQrBox`, `ChatWidget`, `ErrorBoundary`, `marketing`, plus a `ui/` kit (`Button`, `Badge`, `Card`, `Field`, `Modal`, `PriceTag`, `QuantityInput`, `Skeleton`, `States`, `Stepper`, `Toast`, `Countdown`, `Icon`).
Services: `services/api.js`, `services/http.js`; state: `store/cart.js`.

---

## 2. Baseline verification (measured, not assumed)

| Check | Command | Result |
|---|---|---|
| Production build | `npm run build` (frontend) | **PASS** — per-tab chunks via `React.lazy`; main `index.js` 187.66 kB (61.39 kB gzip), CSS 50.59 kB (10.53 kB gzip) |
| Unit/component tests | `npx vitest run` (frontend) | **PASS** — 5 files, 34 tests |
| Lint | `npx eslint src` | **PASS (after fixes)** — 9 problems at baseline, 0 now |

Existing test coverage: `api.test.js` (6), `Login.test.jsx` (3), `tabs.test.jsx` (6), `App.test.jsx` (8, includes RBAC visibility and scope), `phase5.test.jsx` (11, incl. approvals payload, Sales multi-line order, Finance idempotency reuse).

---

## 3. Findings

### 3.1 Defects found and fixed in this pass

| # | Area | Finding | Severity |
|---|---|---|---|
| F1 | Command palette | "Tải lại tab hiện tại" dispatched `app:reload`, which **no code listens to** — a visible action that did nothing (fake UI). | High |
| F2 | `Tabs` | `role="tablist"` without the WAI-ARIA keyboard contract: every tab in the tab order, no ←/→/Home/End, no `aria-controls`. | Medium |
| F3 | `Drawer` | `aria-modal="true"` but no focus move on open, no focus trap, no focus restore on close (unlike `ConfirmDialog`). | Medium |
| F4 | `DataTable` | Rendered every row; no paging primitive, so tabs hand-sliced rows (`ships.slice(0, 20)`) and silently hid real records. | Medium |
| F5 | `ConfirmDialog` | Wrote refs during render (`closeRef.current = close`) — unsafe under concurrent rendering. | Low |
| F6 | Sidebar | Collapse preference not persisted across sessions. | Low |

### 3.2 Known remaining debt (documented, not fixed)

- No Playwright/E2E suite for the ERP frontend; no axe-based accessibility automation.
- Dark theme tokens are not defined; the system is light-only.
- No virtualisation for very large tables (paging is client-side over the loaded data).

### 3.3 Verified as already sound

- RBAC: tab visibility is derived from server-returned permissions, and the backend enforces writes.
- No fabricated data observed in tabs: every table is fed by a real API call, and `ErrorState`/`EmptyState` are used for 403 and empty responses.
- Money/date formatting goes through shared helpers (`fmtVND`, `fmtDate`), not ad-hoc per component.
- Reduced-motion and `:focus-visible` rules exist in `styles.css`.
