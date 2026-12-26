# Adaptive model routing

For this trusted project, classify work before implementation and select the least expensive supported model and reasoning effort that can complete each phase.

- Lightweight discovery, Graphify navigation, simple syntax fixes, imports, and mechanical edits use `gpt-6-luna` with low or medium effort.
- Standard React, responsive UI, CRUD, API integration, and routine refactoring use `gpt-6.2-sol` with medium effort. Raise to high when interaction complexity warrants it.
- Cross-service design, database transactions, event flows, realtime behavior, and complex debugging use `gpt-6.3-astra` with high effort.
- Security, access control, financial integrity, race conditions, deadlocks, and distributed consistency use `gpt-6.3-astra` with xhigh effort. Use max only when xhigh cannot resolve a consequential uncertainty.

This policy does not switch the already-running main model. When distinct model execution is needed, spawn a subagent with an explicit supported model and effort, then verify its activity metadata when available. Escalate when evidence shows the current model cannot resolve the issue. Do not claim model switching based on prompt wording.

Use Graphify first for code relationships and RTK for supported shell commands. Recover with native output when RTK omits needed details. Keep investigations targeted and run focused checks when a change needs verification.

Use no more than three concurrent subagents. Do not delegate small tasks. Parallelize only independent work, assign non-overlapping files, and pass each subagent only the context it needs. The orchestrator integrates and verifies results.

Preserve the project's current architecture and user changes. Do not perform Git operations or edit secrets, authentication, providers, or sandbox policies unless the user explicitly asks.
