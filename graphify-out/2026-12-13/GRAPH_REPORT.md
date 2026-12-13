# Graph Report - Du_An_2026  (2026-12-13)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 3306 nodes · 8008 edges · 190 communities (167 shown, 23 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 466 edges (avg confidence: 0.84)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `2a82d4b8`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- backend/src/server.js
- dialect-regression.test.js
- ai.js
- scope.js
- ref_node_assert
- DataTable
- common/auth.js
- AppError
- legacy-root-app/src/server.js
- puppeteer-core
- get
- verify.js
- orders.js
- ref_fs
- finance/service.js
- runSkill
- frontend/src/App.jsx
- createDeptGraph
- storefront/src/App.jsx
- agent_svc/src/db.js
- RoleDashboard.jsx
- Icon
- common/db.js
- ref_react
- db-privilege.test.js
- phase5.test.jsx
- Icon
- ref_os
- provision-service.js
- brain/cskh.js
- migrate.js
- all
- notifications-stream.test.js
- catalog.js
- ref_child_process
- public.js
- ui.jsx
- usePageMeta
- Home.jsx
- Checkout.jsx
- orchestrator.js
- api
- fix-pg-fk-order.cjs
- frontend/package.json
- routes/chat.js
- legacy-root-app/package.json
- gen-audit-matrices.cjs
- run
- Button
- ref_path
- storefront/package.json
- backend/package.json
- notify.js
- button-smoke-21.mjs
- createOrder
- Lookup.jsx
- agent_svc/docs/contract/manifest.json
- backend/docs/contract/manifest.json
- common/logger.js
- docs/contract/manifest.json
- agent_svc/package.json
- diagnose.js
- approvals.js
- eslint
- l8-revenue-single-source.test.js
- subset-fonts.py
- initScheduler
- css-audit.cjs
- security.js
- exp-sweep.cjs
- backend/scripts/run-tests.cjs
- backend/src/config.js
- limiters.js
- worker.js
- backend
- scripts
- s3s4-chat-auth.test.js
- build-variant.cjs
- css-lab.cjs
- css-lab2.cjs
- css-lab3.cjs
- css-lab4.cjs
- hero-lab.cjs
- shell-lab.cjs
- healthcheck
- PG_DB
- analyze-bundle.cjs
- agent_svc/eslint.config.js
- src/logger.js
- bisect-font.cjs
- exp-clean.cjs
- exp-fd.cjs
- gen-art.cjs
- layout-scale.cjs
- pct-lab.cjs
- rule-bisect.cjs
- shell-bisect.cjs
- gate3-deploy.test.js
- routes/auth.js
- migrate
- env
- check-bundle.cjs
- agent_svc/scripts/run-tests.cjs
- avail01.test.js
- bisect-html.cjs
- bisect-layout.cjs
- dom-css-split.cjs
- scripts
- gen-rbac-matrix.cjs
- harden-permissions.cjs
- s1-agent-keys.test.js
- serve-gzip.cjs
- ab-html.cjs
- exp-floor.cjs
- exp-font.cjs
- exp-font2.cjs
- exp-shell.cjs
- font-stack-lab.cjs
- lh-ab.cjs
- serve-bisect.cjs
- serve-dir.cjs
- phase4.test.js
- split-module-permissions.cjs
- lookup.js
- services
- agent
- ci.yml
- jobs
- audit-pg-fk.cjs
- lh-median.cjs
- eval-retrieval.js
- route-preload-lab.cjs
- rbac-escalation.test.js
- reconcile.test.js
- healthcheck
- frontend
- backup
- test/setup.js
- steps
- postgres
- ab-lab.cjs
- approval-scope-order.test.js
- phase5.test.js
- scripts
- FakeEventSource
- seed-dates.cjs
- lighthouse.cjs
- ab-lab2.cjs
- ab-robust.cjs
- art-lab.cjs
- css-lab5.cjs
- tbt-median.cjs
- sync-table-ownership.cjs
- l5-lookup-remain.test.js
- postgres
- FakeEventSource
- ui-check.cjs
- scripts
- a11y-check.cjs
- phase-ab.cjs
- recalc-lab.cjs
- shell-ab.cjs
- task-attr.cjs
- variant-lab.cjs
- sync-approval-matrix.cjs
- verification.js
- ref_crypto
- ab-build.cjs
- arch-ab.cjs
- bisect-css2.cjs
- bisect-tbt.cjs
- cv-cls-lab.cjs
- cv-lab.cjs
- floor-check.cjs
- font-swap-lab.cjs
- react-mount-lab.cjs
- trace-tbt.cjs
- restore-drill.sh
- steps
- steps
- bench.cjs
- motion.jsx
- bisect-css.cjs
- cdp-metrics.cjs
- font-fit.cjs
- lcp-elements.cjs
- lcp-size.cjs
- backup.sh
- backup-loop.sh

## God Nodes (most connected - your core abstractions)
1. `get()` - 125 edges
2. `AppError` - 116 edges
3. `run()` - 95 edges
4. `puppeteer-core` - 73 edges
5. `writeAudit()` - 67 edges
6. `Icon()` - 60 edges
7. `api()` - 57 edges
8. `tx()` - 50 edges
9. `Icon()` - 50 edges
10. `insertedId()` - 46 edges

## Surprising Connections (you probably didn't know these)
- `dotenv@^16.4.5` --declares--> `dotenv`  [EXTRACTED]
  agent_svc/package.json → backend/package.json
- `dotenv@^16.4.5` --declares--> `dotenv`  [EXTRACTED]
  archive/legacy-root-app/package.json → backend/package.json
- `eslint@^9.39.5` --declares--> `eslint`  [EXTRACTED]
  agent_svc/package.json → backend/package.json
- `@eslint/js@^9.39.5` --declares--> `@eslint/js`  [EXTRACTED]
  agent_svc/package.json → backend/package.json
- `globals@^17.15.0` --declares--> `globals`  [EXTRACTED]
  agent_svc/package.json → backend/package.json

## Import Cycles
- 2-file cycle: `backend/src/modules/finance/service.js -> backend/src/modules/sales/service.js -> backend/src/modules/finance/service.js`
- 2-file cycle: `backend/src/modules/sales/service.js -> backend/src/modules/supply/service.js -> backend/src/modules/sales/service.js`
- 2-file cycle: `backend/src/modules/governance/approvals.js -> backend/src/modules/sales/service.js -> backend/src/modules/governance/approvals.js`
- 3-file cycle: `backend/src/modules/finance/service.js -> backend/src/modules/sales/service.js -> backend/src/modules/supply/service.js -> backend/src/modules/finance/service.js`

## Communities (190 total, 23 thin omitted)

### Community 0 - "backend/src/server.js"
Cohesion: 0.03
Nodes (75): router, router, router, router, router, router, router, router (+67 more)

### Community 1 - "dialect-regression.test.js"
Cohesion: 0.05
Nodes (58): query(), createPO(), receivePO(), assert, bcrypt, fs, S, test (+50 more)

### Community 2 - "ai.js"
Cohesion: 0.06
Nodes (58): qmarksToPg(), tx(), withForUpdate(), canAccessDept(), FAIL_THRESHOLD, health(), interruptAgentTasks(), reconcile() (+50 more)

### Community 3 - "scope.js"
Cohesion: 0.10
Nodes (49): actorId(), authenticate(), requirePerm(), CODES, errorHandler(), fail(), mapDbError(), ok() (+41 more)

### Community 4 - "ref_node_assert"
Cohesion: 0.05
Nodes (45): userPermissions(), assert, test, assert, row, test, assert, test (+37 more)

### Community 5 - "DataTable"
Cohesion: 0.17
Nodes (43): fmtVND(), LegalTab, ConfirmDialog(), DataTable(), ErrorState(), FormField(), LoadingState(), PageHeader() (+35 more)

### Community 6 - "common/auth.js"
Cohesion: 0.06
Nodes (52): ACCOUNT_STATUS_OK, adminResetPassword(), assertAccountUsable(), AUTH_CACHE_TTL_MS, _authCache, authCacheGet(), authCacheInvalidate(), authCacheSet() (+44 more)

### Community 7 - "AppError"
Cohesion: 0.11
Nodes (43): origQuery, { Pool }, writeAudit(), assertPasswordRotated(), setUserRole(), AppError, employeeIdByCode(), markDebtCancelled() (+35 more)

### Community 8 - "legacy-root-app/src/server.js"
Cohesion: 0.05
Nodes (34): departments, overview(), Database, fs, getDb(), path, chatReply(), fallback() (+26 more)

### Community 9 - "puppeteer-core"
Cohesion: 0.04
Nodes (27): puppeteer, ROUTES, puppeteer, ROUTES, puppeteer, CPU, puppeteer, CPU (+19 more)

### Community 10 - "get"
Cohesion: 0.07
Nodes (44): logout(), revokeSession(), get(), run(), canRun(), ensureAgents(), logRejected(), aUser() (+36 more)

### Community 11 - "verify.js"
Cohesion: 0.05
Nodes (40): approval, byMod(), ciFile, ciJobs, ciSrc, enums, files, fin (+32 more)

### Community 12 - "orders.js"
Cohesion: 0.09
Nodes (37): checksum(), crypto, isValidBusinessCode(), newBusinessCode(), newLookupCode(), randChars(), insertedId(), resolveResourceDept() (+29 more)

### Community 13 - "ref_fs"
Cohesion: 0.05
Nodes (30): fs, path, t, fs, puppeteer, fs, path, puppeteer (+22 more)

### Community 14 - "finance/service.js"
Cohesion: 0.09
Nodes (35): BASE_PRODUCTS, main(), businessDayVN(), norm(), todayVN(), businessDayVN(), seedDateValues(), seedDailyEvents() (+27 more)

### Community 15 - "runSkill"
Cohesion: 0.07
Nodes (24): AGENTS, BY_KEY, get(), action(), finding(), HUMAN_ONLY, KNOWN_TOOLS, metric() (+16 more)

### Community 16 - "frontend/src/App.jsx"
Cohesion: 0.06
Nodes (33): AiControlTower, App(), boot(), dismissToast(), isTyping(), logout(), onExpired(), onKey() (+25 more)

### Community 17 - "createDeptGraph"
Cohesion: 0.07
Nodes (30): C, createDeptGraph(), dispose(), loop(), onPointerMove(), onVis(), start(), stop() (+22 more)

### Community 18 - "storefront/src/App.jsx"
Cohesion: 0.08
Nodes (35): react-router-dom, AiAgent, App(), Cart, Catalog, ChatWidget, Checkout, Confirm (+27 more)

### Community 19 - "agent_svc/src/db.js"
Cohesion: 0.10
Nodes (35): writeAudit(), createTicketFor(), addRating(), createTicket(), csat(), fs, listSLA(), loadSlaHours() (+27 more)

### Community 20 - "RoleDashboard.jsx"
Cohesion: 0.10
Nodes (36): DeptConstellation(), hasWebGL(), prefersReduced(), BarList(), EmptyState(), KpiHero(), Sparkline(), Timeline() (+28 more)

### Community 21 - "Icon"
Cohesion: 0.13
Nodes (31): AiCoreVisual(), pickQuality(), prefersReduced(), CtaBand(), Eyebrow(), FeatureCard(), FlowStep(), ProblemRow() (+23 more)

### Community 22 - "common/db.js"
Cohesion: 0.08
Nodes (32): asNumericId(), findByIdOrCode(), isExpired(), NO_ID_TABLES, normalizeIdParam(), normalizeParamsForSql(), nowPlusMinutesISO(), NUMERIC_ID_COLUMNS (+24 more)

### Community 23 - "ref_react"
Cohesion: 0.13
Nodes (24): ART, ProductCard(), Badge(), TONES, PriceTag(), QuantityInput(), Skeleton(), SkeletonCard() (+16 more)

### Community 24 - "db-privilege.test.js"
Cohesion: 0.07
Nodes (21): assert, compose, fs, path, rolesSql, ROOT, test, assert (+13 more)

### Community 25 - "phase5.test.jsx"
Cohesion: 0.13
Nodes (17): healthRoute(), ME_STAFF, N1, N2, Drawer(), columns, Host(), rows (+9 more)

### Community 26 - "Icon"
Cohesion: 0.11
Nodes (24): NotificationsTab, Icon(), NAV_ICON, PATHS, CATEGORY_ICON, categoryIcon(), NotificationBell(), NotificationRow() (+16 more)

### Community 27 - "ref_os"
Cohesion: 0.06
Nodes (22): DIST, fs, ORIG, path, ROOT, run(), { spawn }, run() (+14 more)

### Community 28 - "provision-service.js"
Cohesion: 0.11
Nodes (27): fs, path, buildReport(), fileNameFor(), filterAccounts(), LINE, row(), safe() (+19 more)

### Community 29 - "brain/cskh.js"
Cohesion: 0.15
Nodes (28): buildDebtContext(), chatReply(), detectComplaint(), detectDebt(), detectLegal(), detectLegalStrong(), detectPersonalDebt(), detectPolicy() (+20 more)

### Community 30 - "migrate.js"
Cohesion: 0.12
Nodes (22): { AsyncLocalStorage }, buildPoolConfig(), closePool(), createPool(), describeConfig(), getPool(), hasConfig(), ping() (+14 more)

### Community 31 - "all"
Cohesion: 0.10
Nodes (15): bcrypt, crypto, fs, path, fs, LINE, path, walk() (+7 more)

### Community 32 - "notifications-stream.test.js"
Cohesion: 0.10
Nodes (25): isSessionStillValid(), closeAll(), closeUser(), connectionCount(), createSubscriber(), publish(), removeSubscriber(), rooms (+17 more)

### Community 33 - "catalog.js"
Cohesion: 0.11
Nodes (23): filterEmployeeRow(), loadRoles(), nowVN(), addMinutes(), isExpired(), nowMinutesVN(), toDate(), vnParts() (+15 more)

### Community 34 - "ref_child_process"
Cohesion: 0.07
Nodes (20): { execFileSync }, fs, MAIN, orig, path, ROOT, STRATEGIES, fs (+12 more)

### Community 35 - "public.js"
Cohesion: 0.14
Nodes (24): cases, guardReply(), isSalaryAsk(), extractContact(), extractOrderCode(), fs, guardPublic(), loadPublicChunks() (+16 more)

### Community 36 - "ui.jsx"
Cohesion: 0.11
Nodes (16): CommandPalette(), PaletteBody(), renderTable(), Alert(), CountUp(), LABEL_VI, Skeleton(), sortValue() (+8 more)

### Community 37 - "usePageMeta"
Cohesion: 0.11
Nodes (11): setMeta(), usePageMeta(), container, preloadRouteChunk(), Catalog(), CATEGORIES, SORTS, DemoFb() (+3 more)

### Community 38 - "Home.jsx"
Cohesion: 0.15
Nodes (23): Countdown(), diffTo(), flush(), getObserver(), pending, useReveal(), Home(), Reveal() (+15 more)

### Community 39 - "Checkout.jsx"
Cohesion: 0.19
Nodes (24): Field(), Input(), Select(), Textarea(), Stepper(), Checkout(), next(), submit() (+16 more)

### Community 40 - "orchestrator.js"
Cohesion: 0.11
Nodes (24): agentStatus(), claimEvents(), createPlan(), crypto, delegatePlan(), EVENT_LEASE_MINUTES, EVENT_TO_ISSUE, finishEvent() (+16 more)

### Community 41 - "api"
Cohesion: 0.18
Nodes (20): api(), apiUpload(), cookieSameSite(), readCsrf(), timeLeft(), tryRefresh(), uuid(), writeCsrf() (+12 more)

### Community 42 - "fix-pg-fk-order.cjs"
Cohesion: 0.08
Nodes (23): added, afterSet, beforeSet, blocks, byTable, cyclic, deps, fs (+15 more)

### Community 43 - "frontend/package.json"
Cohesion: 0.10
Nodes (23): dependencies, react@^18.3.1, react-dom@^18.3.1, three@^0.169.0, description, devDependencies, jsdom@^25.0.1, @playwright/test@^1.66.0 (+15 more)

### Community 44 - "routes/chat.js"
Cohesion: 0.13
Nodes (20): clientKey(), anyKeyEq(), cfg, checkInternalKey(), checkPublicKey(), crypto, _dflt, FORBIDDEN (+12 more)

### Community 45 - "legacy-root-app/package.json"
Cohesion: 0.11
Nodes (23): dependencies, better-sqlite3@^11.0.0, cors@^2.8.5, csv-parse@^5.5.3, express@^4.19.2, node-cron@^3.0.3, openai@^4.47.1, description (+15 more)

### Community 46 - "gen-audit-matrices.cjs"
Cohesion: 0.09
Nodes (21): ALL_ROLES, csvCell(), DEPT_ONLY, FE_DIR, feCalls, feFiles, fs, MOUNT (+13 more)

### Community 47 - "run"
Cohesion: 0.16
Nodes (24): steps, steps, runs-on, steps, frontend, pg-integration, storefront, storefront-e2e (+16 more)

### Community 48 - "Button"
Cohesion: 0.18
Nodes (13): ErrorBoundary, Button(), SIZES, VARIANTS, EmptyState(), ErrorState(), OfflineBanner(), StateHeading() (+5 more)

### Community 49 - "ref_path"
Cohesion: 0.13
Nodes (17): app, APP_VERSION, express, helmet, internalLimiter, rateLimit, brief(), fs (+9 more)

### Community 50 - "storefront/package.json"
Cohesion: 0.11
Nodes (22): @vitejs/plugin-react@^4.3.1, @vitejs/plugin-react, @fontsource/be-vietnam-pro, lighthouse, dependencies, react@^18.3.1, react-router-dom@^6.22.0, three@^0.169.0 (+14 more)

### Community 51 - "backend/package.json"
Cohesion: 0.12
Nodes (21): multer@^1.4.5-lts.1, dependencies, bcryptjs@^2.4.3, cookie-parser@^1.4.7, cors@^2.8.5, express@^4.19.2, helmet@^7.1.0, jsonwebtoken@^9.0.2 (+13 more)

### Community 52 - "notify.js"
Cohesion: 0.18
Nodes (20): CATEGORIES, cleanText(), dbAll(), filterByPreferences(), fs, loadRoles(), notify(), onApprovalDecided() (+12 more)

### Community 53 - "button-smoke-21.mjs"
Cohesion: 0.09
Nodes (16): acc, bell, drawer, erpMenuBtn, errors, firstItem, menuBtn, panel (+8 more)

### Community 54 - "createOrder"
Cohesion: 0.10
Nodes (18): createOrder(), bigOrder(), admin(), assert, bigOrder(), cust(), fs, path (+10 more)

### Community 55 - "Lookup.jsx"
Cohesion: 0.23
Nodes (15): VietQrBox(), Confirm(), checkPaid(), SuccessTick(), Lookup(), STATUS_VN, STEPS, lookupByToken() (+7 more)

### Community 56 - "agent_svc/docs/contract/manifest.json"
Cohesion: 0.10
Nodes (19): conventions, cham_cong, co_duyet, dso, retention, sla_hours, timezone, win_rate (+11 more)

### Community 57 - "backend/docs/contract/manifest.json"
Cohesion: 0.10
Nodes (19): conventions, cham_cong, co_duyet, dso, retention, sla_hours, timezone, win_rate (+11 more)

### Community 58 - "common/logger.js"
Cohesion: 0.15
Nodes (19): logger, als, append(), { AsyncLocalStorage }, currentRequestId(), ensureDir(), error(), fs (+11 more)

### Community 59 - "docs/contract/manifest.json"
Cohesion: 0.10
Nodes (19): conventions, cham_cong, co_duyet, dso, retention, sla_hours, timezone, win_rate (+11 more)

### Community 60 - "agent_svc/package.json"
Cohesion: 0.13
Nodes (18): dependencies, dotenv@^16.4.5, express@^4.19.2, express-rate-limit@^7.2.0, helmet@^7.1.0, pg@^8.12.0, description, express (+10 more)

### Community 61 - "diagnose.js"
Cohesion: 0.22
Nodes (17): sinceVN(), arAging(), campaignRoi(), collectSignals(), diagnose(), diagnoseCash(), diagnoseItIncident(), diagnoseRevenue() (+9 more)

### Community 62 - "approvals.js"
Cohesion: 0.24
Nodes (17): onApprovalCreated(), assignApprovalScope(), canDecide(), contractExtraLegalApplies(), extraLevelsFor(), fs, levelForAmount(), levelForContract() (+9 more)

### Community 63 - "eslint"
Cohesion: 0.14
Nodes (17): devDependencies, eslint@^9.39.5, @eslint/js@^9.39.5, globals@^17.15.0, supertest@^7.3.1, devDependencies, eslint@^9.39.5, @eslint/js@^9.39.5 (+9 more)

### Community 64 - "l8-revenue-single-source.test.js"
Cohesion: 0.15
Nodes (12): businessDayVN(), nowVN(), sinceVN(), todayVN(), tzParts(), getOverview(), safe(), assert (+4 more)

### Community 65 - "subset-fonts.py"
Cohesion: 0.16
Nodes (4): build(), read_font(), main(), read_chars()

### Community 66 - "initScheduler"
Cohesion: 0.17
Nodes (12): info(), cleanupRefreshTokens(), cron, { execFile }, initScheduler(), path, withLeader(), assert (+4 more)

### Community 67 - "css-audit.cjs"
Cohesion: 0.13
Nodes (14): codeText, dead, deadBytes, DIST, fs, html, live, m (+6 more)

### Community 68 - "security.js"
Cohesion: 0.20
Nodes (13): parseBearerLocal(), apiLimiter, changePasswordLimiter, chatLimiter, clientIp(), crypto, CSRF_EXEMPT_PATHS, CSRF_SAFE_METHODS (+5 more)

### Community 69 - "exp-sweep.cjs"
Cohesion: 0.15
Nodes (7): DIST, { execFileSync }, fs, ORIG, path, ROOT, variants

### Community 70 - "backend/scripts/run-tests.cjs"
Cohesion: 0.15
Nodes (12): args, collectTestFiles(), walk(), files, fs, path, pre, res (+4 more)

### Community 71 - "backend/src/config.js"
Cohesion: 0.19
Nodes (10): jwtSecret(), anyKeyEq(), cfg, checkInternalKey(), checkPublicKey(), crypto, _dflt, FORBIDDEN (+2 more)

### Community 72 - "limiters.js"
Cohesion: 0.19
Nodes (11): clientSignature(), ensurePublicFingerprint(), publicKey(), publicLimiter, ensureFp(), makeKey(), publicChatLimiter, publicLimiter (+3 more)

### Community 73 - "worker.js"
Cohesion: 0.29
Nodes (12): claimTask(), executorFor(), hasOpenFallback(), LEASE_MINUTES, MAX_ATTEMPTS, noteFailure(), os, parseInstructions() (+4 more)

### Community 74 - "backend"
Cohesion: 0.15
Nodes (13): condition, build, cap_drop, depends_on, environment, ports, read_only, restart (+5 more)

### Community 75 - "scripts"
Cohesion: 0.15
Nodes (13): scripts, bench, build, check:bundle, check:ui, dev, e2e:browser, e2e:idempotency (+5 more)

### Community 76 - "s3s4-chat-auth.test.js"
Cohesion: 0.17
Nodes (8): assert, test, assert, fs, path, test, assert, test

### Community 77 - "build-variant.cjs"
Cohesion: 0.17
Nodes (10): DIST, fs, html, http, idxPath, MIME, OUT, path (+2 more)

### Community 78 - "css-lab.cjs"
Cohesion: 0.17
Nodes (8): cases, DIST, fs, path, puppeteer, raw, shellM, styleM

### Community 79 - "css-lab2.cjs"
Cohesion: 0.17
Nodes (8): cases, DIST, fs, path, puppeteer, raw, shellM, styleM

### Community 80 - "css-lab3.cjs"
Cohesion: 0.17
Nodes (8): cases, DIST, fs, path, puppeteer, raw, shellM, styleM

### Community 81 - "css-lab4.cjs"
Cohesion: 0.18
Nodes (9): card(), cases, DIST, fs, mk(), path, puppeteer, raw (+1 more)

### Community 82 - "hero-lab.cjs"
Cohesion: 0.17
Nodes (9): ART, BODY, fs, HERO_CSS, path, puppeteer, raw, ROOT (+1 more)

### Community 83 - "shell-lab.cjs"
Cohesion: 0.17
Nodes (8): cut, DIST, fs, path, puppeteer, raw, shellM, styleM

### Community 84 - "healthcheck"
Cohesion: 0.17
Nodes (11): interval, retries, start_period, test, timeout, environment, healthcheck, image (+3 more)

### Community 85 - "PG_DB"
Cohesion: 0.35
Nodes (12): env, PG_DB, PG_HOST, PG_PASSWORD, PG_USER, security-regression, env, env (+4 more)

### Community 86 - "analyze-bundle.cjs"
Cohesion: 0.17
Nodes (11): assets, DIST, entryJs, fontDir, fs, html, inline, path (+3 more)

### Community 87 - "agent_svc/eslint.config.js"
Cohesion: 0.22
Nodes (6): globals, js, globals, js, eslint-plugin-react-hooks@^7.1.1, eslint-plugin-react-hooks

### Community 88 - "src/logger.js"
Cohesion: 0.31
Nodes (10): logPub(), append(), ensureDir(), error(), fs, info(), line(), LOG_DIR (+2 more)

### Community 89 - "bisect-font.cjs"
Cohesion: 0.20
Nodes (10): DIST, fs, http, measure(), MIME, PATCHES, path, puppeteer (+2 more)

### Community 90 - "exp-clean.cjs"
Cohesion: 0.18
Nodes (6): DIST, fs, ORIG, path, ROOT, { spawn }

### Community 91 - "exp-fd.cjs"
Cohesion: 0.18
Nodes (7): DIST, { execFileSync }, fs, ORIG, path, ROOT, variants

### Community 92 - "gen-art.cjs"
Cohesion: 0.18
Nodes (8): dest, fs, HERO, heroUri, L, out, path, S

### Community 93 - "layout-scale.cjs"
Cohesion: 0.20
Nodes (8): card(), DIST, fs, mk(), path, puppeteer, raw, styleM

### Community 94 - "pct-lab.cjs"
Cohesion: 0.18
Nodes (7): BODY, fs, path, puppeteer, raw, ROOT, VARIANTS

### Community 95 - "rule-bisect.cjs"
Cohesion: 0.18
Nodes (7): BODY, fs, path, puppeteer, raw, ROOT, RULES

### Community 96 - "shell-bisect.cjs"
Cohesion: 0.18
Nodes (7): BODY, fs, path, puppeteer, raw, ROOT, VARIANTS

### Community 97 - "gate3-deploy.test.js"
Cohesion: 0.20
Nodes (9): applySecurity(), cors, helmet, resolveTrustProxy(), assert, fs, path, ROOT (+1 more)

### Community 98 - "routes/auth.js"
Cohesion: 0.27
Nodes (10): loginLimiter, loginUserLimiter, newCsrfToken(), authBody(), cookieOptions(), csrfCookieOptions(), express, isBearerMode() (+2 more)

### Community 99 - "migrate"
Cohesion: 0.18
Nodes (11): depends_on, postgres, build, cap_drop, command, depends_on, environment, restart (+3 more)

### Community 100 - "env"
Cohesion: 0.18
Nodes (11): AGENT_INTERNAL_KEY, AGENT_PUBLIC_KEY, API_TARGET, CHROME_PATH, DISABLE_CRON, JWT_SECRET, NODE_ENV, PORT (+3 more)

### Community 101 - "check-bundle.cjs"
Cohesion: 0.22
Nodes (9): DIST, fs, gzipSize(), main(), MAX_JS_KB, MAX_TOTAL_KB, path, readHtml() (+1 more)

### Community 102 - "agent_svc/scripts/run-tests.cjs"
Cohesion: 0.20
Nodes (8): args, files, fs, path, res, ROOT, { spawnSync }, TESTS_DIR

### Community 103 - "avail01.test.js"
Cohesion: 0.22
Nodes (7): assert, fs, getApp(), http, path, test, withServer()

### Community 104 - "bisect-html.cjs"
Cohesion: 0.22
Nodes (8): DIST, fs, http, measure(), PATCHES, path, puppeteer, startServer()

### Community 105 - "bisect-layout.cjs"
Cohesion: 0.20
Nodes (8): bodyM, DIST, fs, path, puppeteer, raw, styleM, variants

### Community 106 - "dom-css-split.cjs"
Cohesion: 0.20
Nodes (7): BODY, CASES, fs, path, puppeteer, raw, ROOT

### Community 107 - "scripts"
Cohesion: 0.20
Nodes (10): scripts, lint, migrate, seed:demo, seed:storefront, start, test, test:pg (+2 more)

### Community 108 - "gen-rbac-matrix.cjs"
Cohesion: 0.20
Nodes (8): fs, out, path, ROLE_LIST, roles, ROOT, rows, TABS

### Community 109 - "harden-permissions.cjs"
Cohesion: 0.20
Nodes (9): APPLY, doc, FILE, fs, MGMT, NEW_PERMS, path, REPLACED (+1 more)

### Community 110 - "s1-agent-keys.test.js"
Cohesion: 0.20
Nodes (8): AGENT_CFG, assert, BACKEND_CFG, { execFileSync }, fs, JWT_OK, path, test

### Community 111 - "serve-gzip.cjs"
Cohesion: 0.20
Nodes (7): fs, http, MIME, path, PORT, ROOT, zlib

### Community 112 - "ab-html.cjs"
Cohesion: 0.22
Nodes (6): fs, path, puppeteer, RAW, ROUNDS, VARIANTS

### Community 113 - "exp-floor.cjs"
Cohesion: 0.22
Nodes (7): DIST, fs, ORIG, path, ROOT, run(), { spawn }

### Community 114 - "exp-font.cjs"
Cohesion: 0.22
Nodes (7): DIST, fs, ORIG, path, ROOT, run(), { spawn }

### Community 115 - "exp-font2.cjs"
Cohesion: 0.22
Nodes (7): DIST, fs, ORIG, path, ROOT, { spawn }, variants

### Community 116 - "exp-shell.cjs"
Cohesion: 0.22
Nodes (8): DIST, { execFileSync }, fs, ORIG, path, puppeteer, ROOT, SHELL_ONLY

### Community 117 - "font-stack-lab.cjs"
Cohesion: 0.22
Nodes (6): fs, path, puppeteer, raw, ROOT, VARIANTS

### Community 118 - "lh-ab.cjs"
Cohesion: 0.22
Nodes (6): fs, os, path, ROOT, RUNS, { spawn }

### Community 119 - "serve-bisect.cjs"
Cohesion: 0.22
Nodes (6): fs, path, puppeteer, raw, ROOT, VARIANTS

### Community 120 - "serve-dir.cjs"
Cohesion: 0.22
Nodes (7): fs, http, MIME, path, PORT, ROOT, zlib

### Community 121 - "phase4.test.js"
Cohesion: 0.25
Nodes (7): assert, bcrypt, ensureStock(), request, S, test, tokenOf()

### Community 122 - "split-module-permissions.cjs"
Cohesion: 0.22
Nodes (8): APPLY, doc, FILE, fs, MGMT, NEW_PERMS, path, ROOT

### Community 123 - "lookup.js"
Cohesion: 0.22
Nodes (4): publicLookupLimiter, crypto, express, router

### Community 124 - "services"
Cohesion: 0.22
Nodes (8): services, storefront, build, ports, restart, volumes, bizops-backups, bizops-pgdata

### Community 125 - "agent"
Cohesion: 0.22
Nodes (9): build, cap_drop, environment, expose, read_only, restart, security_opt, tmpfs (+1 more)

### Community 126 - "ci.yml"
Cohesion: 0.25
Nodes (6): name, on, puppeteer, results, sleep(), waitFor()

### Community 127 - "jobs"
Cohesion: 0.22
Nodes (9): runs-on, runs-on, jobs, contract-sync, docker-smoke, race-concurrency, runs-on, services (+1 more)

### Community 128 - "audit-pg-fk.cjs"
Cohesion: 0.22
Nodes (8): fs, lines, order, path, seenTables, src, stmts, violations

### Community 129 - "lh-median.cjs"
Cohesion: 0.22
Nodes (7): fs, path, ROOT, ROUTES, runLighthouse(), RUNS, { spawn }

### Community 130 - "eval-retrieval.js"
Cohesion: 0.25
Nodes (4): ALT, cases, K, misses

### Community 131 - "route-preload-lab.cjs"
Cohesion: 0.29
Nodes (7): DIST, fs, path, puppeteer, ROUNDS, routeChunk(), run()

### Community 132 - "rbac-escalation.test.js"
Cohesion: 0.29
Nodes (6): assert, bcrypt, mkUser(), request, S, test

### Community 133 - "reconcile.test.js"
Cohesion: 0.29
Nodes (7): assert, fs, path, request, SPECS, test, tokenKetToan()

### Community 134 - "healthcheck"
Cohesion: 0.54
Nodes (8): healthcheck, healthcheck, interval, retries, start_period, test, timeout, healthcheck

### Community 135 - "frontend"
Cohesion: 0.25
Nodes (8): condition, backend, build, depends_on, ports, restart, frontend, depends_on

### Community 136 - "backup"
Cohesion: 0.25
Nodes (8): build, depends_on, environment, restart, volumes, context, dockerfile, backup

### Community 138 - "steps"
Cohesion: 0.25
Nodes (8): strategy, runs-on, services, steps, strategy, backend-postgres, node, matrix

### Community 139 - "postgres"
Cohesion: 0.25
Nodes (8): POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, env, image, options, ports, postgres

### Community 140 - "ab-lab.cjs"
Cohesion: 0.33
Nodes (6): NAMES, PATCHES, patchHtml(), puppeteer, ROUNDS, runOne()

### Community 141 - "approval-scope-order.test.js"
Cohesion: 0.33
Nodes (6): assert, fs, login(), request, S, test

### Community 142 - "phase5.test.js"
Cohesion: 0.33
Nodes (6): assert, bcrypt, loginAs(), mkUser(), request, test

### Community 143 - "scripts"
Cohesion: 0.29
Nodes (7): scripts, build, dev, preview, test, test:e2e, test:watch

### Community 145 - "seed-dates.cjs"
Cohesion: 0.29
Nodes (5): file, fs, path, sql, toks

### Community 146 - "lighthouse.cjs"
Cohesion: 0.29
Nodes (6): CATEGORIES, fs, path, ROUTES, runLighthouse(), { spawn }

### Community 147 - "ab-lab2.cjs"
Cohesion: 0.33
Nodes (4): NAMES, PATCHES, puppeteer, ROUNDS

### Community 148 - "ab-robust.cjs"
Cohesion: 0.33
Nodes (3): puppeteer, ROUNDS, VARIANTS

### Community 149 - "art-lab.cjs"
Cohesion: 0.33
Nodes (3): PATCH, puppeteer, ROUNDS

### Community 150 - "css-lab5.cjs"
Cohesion: 0.33
Nodes (3): CSS_PATCH, puppeteer, ROUNDS

### Community 151 - "tbt-median.cjs"
Cohesion: 0.33
Nodes (3): puppeteer, ROUTES, RUNS

### Community 152 - "sync-table-ownership.cjs"
Cohesion: 0.33
Nodes (5): FILES, fs, path, RESOURCE_DEPT, ROOT

### Community 153 - "l5-lookup-remain.test.js"
Cohesion: 0.40
Nodes (5): assert, lookup(), request, S, test

### Community 154 - "postgres"
Cohesion: 0.33
Nodes (6): environment, image, ports, restart, volumes, postgres

### Community 157 - "ui-check.cjs"
Cohesion: 0.33
Nodes (5): fs, path, puppeteer, ROUTES, WIDTHS

### Community 158 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, eval, lint, start, test

### Community 159 - "a11y-check.cjs"
Cohesion: 0.40
Nodes (4): AXE, path, puppeteer, ROUTES

### Community 160 - "phase-ab.cjs"
Cohesion: 0.50
Nodes (4): puppeteer, ROUNDS, run(), variant()

### Community 161 - "recalc-lab.cjs"
Cohesion: 0.50
Nodes (4): puppeteer, ROUNDS, run(), variant()

### Community 162 - "shell-ab.cjs"
Cohesion: 0.40
Nodes (3): puppeteer, ROUNDS, V

### Community 163 - "task-attr.cjs"
Cohesion: 0.40
Nodes (3): INTEREST, puppeteer, RUNS

### Community 165 - "sync-approval-matrix.cjs"
Cohesion: 0.40
Nodes (4): FILES, fs, path, ROOT

### Community 166 - "verification.js"
Cohesion: 0.90
Nodes (4): buildVerification(), hasRealEvidence(), parseJson(), verifyByTool()

### Community 177 - "trace-tbt.cjs"
Cohesion: 0.50
Nodes (3): fs, path, puppeteer

### Community 178 - "restore-drill.sh"
Cohesion: 0.67
Nodes (3): die_unsafe(), PGPASSWORD, restore-drill.sh script

### Community 179 - "steps"
Cohesion: 0.50
Nodes (4): runs-on, services, steps, agent

### Community 180 - "steps"
Cohesion: 0.50
Nodes (4): storefront-browser-e2e, runs-on, services, steps

### Community 182 - "motion.jsx"
Cohesion: 0.83
Nodes (3): CountUp(), prefersReduced(), useParallax()

## Knowledge Gaps
- **4 isolated node(s):** `ADR-0013`, `ADR-0017`, `PGPASSWORD`, `PGPASSWORD`
  These have ≤1 connection - possible missing edges. (Counts symbols only; 1625 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **23 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `puppeteer-core` connect `puppeteer-core` to `route-preload-lab.cjs`, `ab-lab.cjs`, `ref_fs`, `ab-lab2.cjs`, `ab-robust.cjs`, `art-lab.cjs`, `css-lab5.cjs`, `tbt-median.cjs`, `ui-check.cjs`, `a11y-check.cjs`, `phase-ab.cjs`, `recalc-lab.cjs`, `shell-ab.cjs`, `task-attr.cjs`, `variant-lab.cjs`, `ab-build.cjs`, `arch-ab.cjs`, `bisect-css2.cjs`, `bisect-tbt.cjs`, `cv-cls-lab.cjs`, `cv-lab.cjs`, `floor-check.cjs`, `font-swap-lab.cjs`, `react-mount-lab.cjs`, `trace-tbt.cjs`, `storefront/package.json`, `bench.cjs`, `bisect-css.cjs`, `cdp-metrics.cjs`, `font-fit.cjs`, `lcp-elements.cjs`, `lcp-size.cjs`, `css-lab.cjs`, `css-lab2.cjs`, `css-lab3.cjs`, `css-lab4.cjs`, `hero-lab.cjs`, `shell-lab.cjs`, `bisect-font.cjs`, `layout-scale.cjs`, `pct-lab.cjs`, `rule-bisect.cjs`, `shell-bisect.cjs`, `bisect-html.cjs`, `bisect-layout.cjs`, `dom-css-split.cjs`, `ab-html.cjs`, `exp-shell.cjs`, `font-stack-lab.cjs`, `serve-bisect.cjs`, `ci.yml`?**
  _High betweenness centrality (0.273) - this node is a cross-community bridge._
- **What connects `ADR-0013`, `ADR-0017`, `PGPASSWORD` to the rest of the system?**
  _4 weakly-connected nodes found - possible missing edges._
- **Should `backend/src/server.js` be split into smaller, more focused modules?**
  _Cohesion score 0.02971285892634207 - nodes in this community are weakly interconnected._
- **Why does `react-router-dom` connect `storefront/src/App.jsx` to `usePageMeta`, `Home.jsx`, `Checkout.jsx`, `Button`, `storefront/package.json`, `Icon`, `Lookup.jsx`, `ref_react`?**
  _High betweenness centrality (0.158) - this node is a cross-community bridge._
- **Should `dialect-regression.test.js` be split into smaller, more focused modules?**
  _Cohesion score 0.04701962236208811 - nodes in this community are weakly interconnected._
- **Why does `bcryptjs` connect `common/auth.js` to `backend/src/server.js`, `dialect-regression.test.js`, `notifications-stream.test.js`, `rbac-escalation.test.js`, `get`, `approval-scope-order.test.js`, `phase5.test.js`, `backend/package.json`, `phase4.test.js`, `provision-service.js`, `migrate.js`, `all`?**
  _High betweenness centrality (0.063) - this node is a cross-community bridge._
- **Should `ai.js` be split into smaller, more focused modules?**
  _Cohesion score 0.056314699792960665 - nodes in this community are weakly interconnected._