# Frontend Design System

Two design systems exist, one per app. Both are token-first: components consume CSS custom
properties, never raw hex values.

---

## 1. ERP workspace — "Midnight Ledger"

Source of truth: `frontend/src/styles/tokens.css` (consumed by `frontend/src/styles.css`).

**Identity.** Deep ink navigation, warm paper workspace, one electric accent reserved for action.
The goal is a calm, precise, trustworthy business surface rather than a generic admin template.

**Colour (semantic tokens)**

| Group | Tokens |
|---|---|
| Ink (text / dark ground) | `--ink-950` … `--ink-200` |
| Surface (paper) | `--canvas`, `--canvas-deep`, `--surface`, `--surface-2`, `--surface-3`, `--surface-inverse` |
| Lines | `--line`, `--line-strong`, `--line-faint` |
| Brand / accent | `--brand`, `--accent`, `--accent-strong`, `--accent-ink`, `--accent-soft`, `--accent-soft-2`, `--accent-glow`, `--gold`, `--gold-soft` |
| Semantic | `--ok/-bg/-line`, `--warn/-bg/-line`, `--err/-bg/-line`, `--info/-bg/-line`, `--neutral-bg`, `--neutral-ink` |

Rules: semantic state colour comes from these tokens only. Status text is paired with a
`StatusBadge` tone (`ok`, `warn`, `err`, `info`, `neutral`) so colour is never the only signal.

**Typography.** `--font-sans` (Inter → Segoe UI Variable → system → Be Vietnam Pro, full Vietnamese
diacritics), `--font-display`, `--font-mono` for SKUs, codes, and technical data.
Scale: `--fs-display`, `--fs-h1`…`--fs-2xs`, `--fs-num-xl`, `--fs-num`; line heights `--lh-tight`,
`--lh-snug`, `--lh-body`; tracking `--tracking-tight`, `--tracking-wide`.

**Layout.** Spacing ramp `--s-1` (4px) … `--s-9` (56px); radius `--r-xs` (6px) … `--r-xl` (22px),
`--r-pill`; elevation `--shadow-1..3`, `--shadow-pop`, `--shadow-inset`; layout `--sidebar-w` 264px,
`--sidebar-w-collapsed` 76px, `--topbar-h` 64px, `--content-max` 1680px, `--input-h`, `--btn-h`;
z-index ladder `--z-base` → `--z-toast`.

**Motion.** `--ease`, `--ease-out`, `--dur-1` (120ms) … `--dur-4` (420ms). Animations are
restrained; `@media (prefers-reduced-motion: reduce)` is honoured globally in `styles.css`.

**Responsive breakpoints** (in `styles.css`): 1280px, 1120px, 1024px, 860px, 640px.

**Component inventory** (`components/ui.jsx`): `PageHeader`, `SectionCard`, `StatusBadge`,
`Skeleton`, `LoadingState`, `EmptyState`, `ErrorState`, `Alert`, `FormField`, `DataTable`
(search, sort, column visibility, sticky head, optional paging), `Pager`, `ConfirmDialog`,
`Drawer`, `Tabs`, `KpiHero`, `KpiCard`, `Sparkline`, `BarList`, `Timeline`, `useMutation`.
Shell: `AppSidebar`, `CommandBar`, `CommandPalette`.

**Accessibility contract**
- `:focus-visible` outline (`2px solid var(--accent)`, 2px offset) on all interactive elements.
- `skip-link` to `#main` in both the authenticated and unauthenticated shells.
- Dialogs: `role="dialog"`, `aria-modal`, `aria-labelledby`, focus moved in, focus trapped,
  focus restored on close, `Escape` closes (disabled while busy).
- Tabs: roving `tabindex`, ←/→/Home/End, `aria-selected`, `aria-controls`.
- Tables: `scope="col"`, `aria-sort` on the active sort column, live row-count announcement.
- Toasts: `aria-live="polite"`; error toasts persist until dismissed.

---

## 2. Storefront

Source of truth: `storefront/src/styles/tokens.css`, with `ui.css`, `art.css`, `landing.css`,
`fonts.css` layered on top; typography is Be Vietnam Pro (subset woff2, Vietnamese coverage included).

Kit (`storefront/src/components/ui/`): `Button`, `Badge`, `Card`, `Field`, `Modal`, `PriceTag`,
`QuantityInput`, `Skeleton`, `States`, `Stepper`, `Toast`, `Countdown`, `Icon`.

---

## 3. Consistency rules

1. Never hard-code a colour, radius, shadow, or spacing value in a component; use a token.
2. One component per concept, shared by every tab. Do not fork `DataTable` per module.
3. Every data view must define four states: loading, empty, error, populated.
4. Every mutation goes through `useMutation` + a confirm dialog, and reports the real
   backend outcome (success toast only after the API resolves).
5. Formatting of money, dates, and quantities uses shared helpers.
