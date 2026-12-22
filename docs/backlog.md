# Mirro — Phased Backlog, Spikes and Traceability

Owner of this file: integrator. Each task = one agent, one worktree, one PR. IDs are referenced in handoff reports.

## 1. Traceability matrix
| Req | Points | Docs | Primary tasks | Proof |
|---|---|---|---|---|
| M1 Auth/permissions | 10 | security, api-contract | T1.3, T1.4, T3.4 | permission matrix tests, eval harness |
| M2 Canvas | 15 | ui-spec, crdt-design | T2.1–T2.4 | canvas E2E |
| M3 Realtime/presence | 20 | crdt-design, ADR-0001 | T1.2, T2.5, T2.6 | 6-browser harness |
| M4 Persistence/history | 12 + 8 | ADR-0005, data-model | T2.7, T3.1, T3.2, T5.1 | crash, restore, 2,000-object benchmark |
| M5 Comments | 5 | api-contract | T3.3 | comment E2E |
| M6 AI | 20 | ai-spec, ADR-0003/4 | T4.1–T4.5 | AI E2E + undo |
| G1 Export/templates | — | ui-spec | T5.2 | export tests |
| G2 Smooth pan @2,000 | — | ui-spec | S2, T5.1 | frame-time report |
| Engineering | 10 | testing-strategy | T0.x, T5.3 | CI, README, deploy |
| Bonus | +30 | ai-spec §9 | T5.4 | live demo |

## 2. Phase 0 — Contracts, ADRs, spikes (integrator + 2–3 agents, timeboxed)
- **T0.1** Monorepo scaffold: pnpm workspace, TS config, lint, CI skeleton, single-Yjs override, `.env.example`.
- **T0.2** `packages/contracts` + `packages/board-schema`: zod schemas for REST, objects, commands, AI proposals; validation, defaults, repair function; unit tests. (Integrator-owned.)
- **T0.3** Migrations 001: all tables in `data-model.md`, including the `mirro_ai` least-privilege DB role.
- **T0.4** CI build-integrity job: build web with the eval flag off and on; assert hook markers absent/present (`testing-strategy.md` §14).
- **S1 Hocuspocus spike.** Prove or disprove, each with a runnable test: (a) read-only connection mode drops writes; (b) a per-update hook gives raw update bytes for the log; (c) a server-side direct transaction broadcasts to clients; (d) throwing in `beforeHandleMessage` blocks the update before apply, closes with our code and drops queued messages; (d2) the provider exposes outgoing sync messages so the client can count them; (e) server -> client stateless `saved` works; (f) per-board persist queue + `boards` row-lock sequence allocation yields gap-free commit order with two processes. Output: `docs/realtime-protocol.md` + amendments to ADR-0001 (including the custom-server fallback if (d) fails).
- **S2 Render spike.** 2,000 mixed objects in React-Konva vs imperative Konva: cold render time, pan frame time, memory. Output: renderer decision + numbers.
- **S3 AI undo spike.** Local apply of a fake proposal in a tracked transaction; Ctrl+Z restores everything in one step; two browsers converge. Also test the server-fallback + revert path.
- **S4 Offline spike.** y-indexeddb + reconnect; demoted-role reconnect; local reset flow.
- **S5 Deploy spike.** Hello-world on Vercel (+ rewrite, CSP) and Fly (WSS, no sleep), Neon connection, `PROCESS_ROLE` split optional. Run `docs/deployment-verification.md` V1–V10. Output: live URLs, `docs/deployment-report.md`, and a deploy runbook.
Exit criterion: all five spikes report; ADRs amended; contracts frozen at v1.

## 3. Phase 1 — Vertical slice (README milestone)
- **T1.1** Backend skeleton: Fastify, config, logging, health, migrations runner.
- **T1.2** Realtime module: doc load/persist (snapshot + tail), write-behind log, read-only connections, validation and normalization, restart recovery.
- **T1.3** Auth: register/login/logout/me, opaque tokens, role resolution with cache + invalidation.
- **T1.4** Eval hooks + gateway: session, GET/POST/PATCH/DELETE through gateway with commit-then-publish (D1, ADR-0001 O2).
- **T1.5** Web skeleton: auth screens, board route with token intake, minimal canvas (create/move sticky), crdt-client, DOM mirror + `window.__mirro`.
- **T1.6** `tests/eval-harness` v1 (REST + 2 browsers) and first deployment with `EVAL_MODE=true`.
- **T1.7** `services/backend/src/realtime/validation`: Stages 0–3 of ADR-0001 §2 (shadow doc, rejection, normalization), `board-schema.safeRead`, F1–F6 tests, fuzz suite. Depends on S1, T0.2.
- **T1.8** Persist queue with dedupe, gateway replica staging, save ack; fault-injection tests (commit failure, unknown outcome, re-send). Depends on S1.
- **T1.9** Minimum recovery: recovery copy, fresh doc, banner with Download (ADR-0001 §6 steps 2–4).
Exit: two browsers sync a sticky; REST GET sees it; REST POST appears live; backend restart recovers; viewer WebSocket write ignored; harness green on the deployment.

## 4. Phase 2 — Canvas and realtime (parallel)
- **T2.1** Tools: select/move/resize, sticky/rect/ellipse/text, inline text editing.
- **T2.2** Connectors with anchors and dangling rule; frames with parenting.
- **T2.3** Pan/zoom, culling, z-order, copy/paste, keyboard shortcuts.
- **T2.4** Per-user undo/redo (UndoManager) incl. remote-edit tests.
- **T2.5** Presence: cursors, names, selection outlines, throttling, cleanup.
- **T2.6** Concurrency hardening: 6-browser harness, reconnect backoff, role-change disconnects.
- **T2.7** Compaction (database-sourced), snapshot/tail load path, load-time metrics.
- **T2.8** Snapshot/version compression, verify-before-prune and retention per `data-model.md` §10; storage metrics; tests.

## 5. Phase 3 — Offline, history, comments, sharing
- **T3.1** Offline: IndexedDB, save-status UI, demoted-user reset flow, offline tests.
- **T3.2** Versions: auto checkpoints, manual versions, preview, restore with backup, UI.
- **T3.3** Comments + mentions + notifications (REST, polling, optional SSE, UI).
- **T3.4** Workspaces, members, role management, share links (guest accept), dashboard UI.
- **T3.5** Journal and Reapply (ADR-0001 §6 steps 1 and 5); cut first if time is short.

## 6. Phase 4 — AI facilitator
- **T4.1** Job infrastructure: queue table, runner, progress, cancel, rate limits, provider interface + OpenRouter implementation, fake provider.
- **T4.2** Cluster feature (proposal, layout, tests).
- **T4.3** Diagram feature (proposal, dagre/elk layout, tests).
- **T4.4** Summary feature (proposal, landing frame, tests).
- **T4.5** Client apply + claim/applied/revert + AI panel + E2E undo tests, including the apply marker and the race cases in `ai-spec.md` §8.
- **T4.6** AI worker isolation per ADR-0003: `PROCESS_ROLE`, `mirro_ai` DB role, import-restriction lint rule, thread pool with timeout and memory caps, DB-permission and hang tests.

## 7. Phase 5 — Performance, polish, bonus, delivery
- **T5.1** 2,000-object benchmark and optimization; frame-time report.
- **T5.2** Export (SVG/PNG/PDF) and templates (retro, user journey).
- **T5.3** Docs: README, architecture diagram, deploy runbook, eval report, known limitations; CI green; seed scripts.
- **T5.4** One bonus, cheapest first: AI critique (reuses AI + comments) or voice-to-sticky (client speech recognition). Two-instance Redis only if time remains (ADR-0006).
- **T5.5** Final bug bash against the deployment with the eval harness and a manual six-browser session.

## 8. Cut list (do not build unless everything above is done)
Secret rotation, per-service DB roles, gRPC/internal HTTP gateway, selected-object restore, tombstone purge, Y.Text for object text, elbow connector routing, Redis outage tests, point-in-time backups.

## 9. Risk register
| Risk | Mitigation |
|---|---|
| Hocuspocus hooks do not match ADR-0001 | S1 first; fall back to a thin custom Yjs WebSocket server |
| React-Konva too slow at 2,000 | S2; renderer adapter allows swap |
| Grader cannot inspect canvas | DOM mirror + `window.__mirro`; confirm with organizers if possible |
| Browser entry URL differs from assumption | Support `?token=` and `#token=`; document in README |
| LLM output quality/latency | Test default model early; fallback models; strict schemas |
| Host sleeps / cold DB | no-sleep config, health ping, test via harness before submission |
| Agents diverge on contracts | Contracts frozen after Phase 0; additive PRs only |
