# S2 — Render Spike Plan

- **Task:** S2 (`docs/backlog.md` §2); trace: G2 Smooth pan @2,000 objects, M2 Canvas, Engineering.
- **Status:** Done (2026-12-22).
- **Owner:** integrator.
- **Sources of truth:** `docs/ui-spec.md` §3/§5, `docs/testing-strategy.md` §11, `docs/crdt-design.md` §2, `docs/backlog.md` S2, `docs/architecture.md`.
- **Dependencies:** `react@19.3.1`, `react-dom@19.3.1`, `react-konva@19.3.2`, `konva@10.14.0`, `vite@7.3.8`, `playwright@1.66.1` (local Chrome/Chromium; no browser download in the spike script).

## Goal

Measure a deterministic 2,000-object mixed board in two renderer implementations — React-Konva and imperative Konva — and decide whether the production renderer adapter keeps React-Konva or switches to imperative Konva. Record cold render time, pan frame timing and memory numbers in `docs/render-decision.md`.

## Benchmark contract (seams agreed before implementation)

- `tests/spikes/s2/fixture.mjs` exports `createBoardFixture(count = 2000)`: deterministic, valid `BoardObject`-shaped mixed objects (all six types; default counts frame 50, sticky 850, rect 300, ellipse 250, text 250, connector 300), unique IDs matching `^[A-Za-z0-9_-]{8,64}$`, finite in-range coordinates/sizes, styles within board-schema bounds, connectors with signed `w/h`. Tested by `tests/spikes/s2/fixture.test.mjs`.
- `tests/spikes/s2/run-benchmark.mjs` builds the two benchmark pages with Vite, serves the static output locally, drives headless Chrome/Chromium through `playwright-core` (bundled in `playwright`), and prints a JSON report. Both pages expose `window.__spike.ready` and `window.__spike.runPan()`; these exist only in the spike, never in `apps/web`.
- Page implementations: `tests/spikes/s2/src/react-app.jsx` (React-Konva `Stage`/`Layer`/`Group` tree) and `tests/spikes/s2/src/konva-app.js` (same node tree built imperatively with Konva). Both use one layer, the same shapes/text/styles and an imperative stage move + `stage.draw()` per pan frame, so the comparison isolates React-Konva's component/fiber cost versus imperative scene construction. No viewport culling in the baseline comparison; culling/optimizations are follow-up work in T2.1/T5.1.
- Measurements per run (fresh page/context, 3 runs per mode, page load cold with `Cache-Control: no-store`):
  - **Cold render:** `navToReadyMs` (navigation start to two animation frames after mount, includes bundle load/parse + fixture + renderer), `fixtureMs`, `mountMs` (renderer construction/mount + two frames), `objectCount`.
  - **Pan:** 180 animation frames moving the stage through a deterministic offset path; mean/p95/max rAF frame interval, mean/p95/max draw work (`stage.position + stage.draw`), dropped-frame counts (>16.7 ms, >33.4 ms), fps estimate.
  - **Memory:** CDP `Performance.getMetrics` after `HeapProfiler.collectGarbage` once ready: `JSHeapUsedSize`, `JSHeapTotalSize`, `Nodes`.
- **Decision rule (recorded before measuring):** keep React-Konva only if it meets the UI budget with headroom (cold ready < 2 s; pan p95 frame interval <= 33.4 ms and mean draw work <= 16.7 ms) **and** is within 25% of imperative Konva on cold mount, pan mean work and JS heap. Otherwise choose imperative Konva behind the renderer adapter while keeping React for UI panels; record the decision and numbers in `docs/render-decision.md`.

## Non-goals

- No production canvas/tools/selection/connectors/frames/undo implementation (T2.1–T2.4).
- No viewport culling or text-deferral implementation in S2; S2 only sizes the baseline and recommends the renderer.
- No backend/Yjs/WebSocket/deployed cold-load benchmark (T1.6/T5.1, `testing-strategy.md` §11). Numbers here are local renderer-only numbers and must not be reported as deployed cold load.
- No CI performance gate (benchmark noise; T5.1 owns thresholds).

## Test matrix

| Item | File | Claim |
|---|---|---|
| Fixture | `tests/spikes/s2/fixture.test.mjs` | Deterministic 2,000 mixed valid objects covering all six types with expected counts and board-schema bounds. |
| Benchmark | `tests/spikes/s2/run-benchmark.mjs` via `pnpm test:spike-s2` | Both pages build, load in Chrome, render 2,000 objects, complete the 180-frame pan and emit cold/pan/memory metrics. |

## Outcome

- **Result:** Imperative Konva behind the renderer adapter is selected; numbers and the pre-recorded decision rule outcome are in `docs/render-decision.md`. React-Konva passes cold load (291.367 ms mean) and is within 25% on cold mount (0.98x) and pan mean draw work (0.954x), but uses 1.504x the JS heap and both renderers miss the unoptimized 60 fps pan budget (React-Konva: mean draw 30.551 ms, p95 frame interval 41.7 ms; imperative: mean draw 32.029 ms, p95 frame interval 41.733 ms). Both need culling/text deferral/layer optimizations in T2.1/T5.1; the decision removes React fiber overhead and ~33% JS heap from the hot scene path.
- **Snapshot sizing input:** 2,000-object Yjs state is 811,780 bytes raw / 143,206 bytes gzip (ratio 0.176) in Node with `yjs@13.6.33` and a fixed full-width client ID; recorded in `docs/render-decision.md` for the managed DB sizing.
- **Tests:** `pnpm test:spike-s2` runs `fixture.test.mjs` (3 tests), `snapshot-size.test.mjs` (2 tests), then `run-benchmark.mjs` (both pages, 3 cold runs per mode, 180-frame pan, memory via CDP). Runner validates 2,000 objects, 180 pan samples, finite positive timings and no page errors.
- **Review:** Five-axis review approved. Fixes during review: fixture RNG was initially passed as a function instead of sampled (caught by the fixture bounds test); browser launch failure now still closes the static server; server returns 204 for `/favicon.ico` instead of logging a console error; ESLint scoped JSX/browser globals to the s2 spike; snapshot measurement fixes the Yjs client ID to a full-width 32-bit value so bytes/hash are repeatable; README docs describe both renderers failing the baseline pan budget rather than implying imperative Konva meets it.
- **Mutation checks:** Changing fixture count/default IDs fails `fixture.test.mjs`; reducing expected pan frames or pan sample count fails the runner's validation. Synthetic snapshot hashes/sizes are deterministic across runs.
- **Known limitations / follow-up:** Headless software rendering on one laptop; local renderer-only numbers, no Yjs/network/IndexedDB/eval hooks/DOM mirror, no culling/text deferral; no CI perf gate (T5.1 owns deployed benchmark and thresholds). `react-konva` remains spike-only and must not be imported by `apps/web`.
