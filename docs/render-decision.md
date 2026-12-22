# Renderer Decision (S2)

Status: Accepted for production canvas implementation (2026-12-22). Trace: G2 Smooth pan @2,000, M2 Canvas, Engineering.

## Decision

Use **imperative Konva behind the renderer adapter** for the board canvas. Keep React for the app shell, toolbar and panels, but do not render the 2,000-object scene through React-Konva. `react-konva` stays a spike-only dev dependency and is not imported by `apps/web`.

## Decision rule (recorded before measuring)

Keep React-Konva only if:

1. cold ready < 2,000 ms;
2. pan p95 frame interval <= 33.4 ms and pan mean draw work <= 16.7 ms; **and**
3. React-Konva is within 25% of imperative Konva (ratio <= 1.25) on cold mount, pan mean draw work and JS heap used.

Otherwise choose imperative Konva behind the adapter.

## Measured environment

- Date: 2026-12-22.
- Machine: 12th Gen Intel(R) Core(TM) i7-12700H, 20 logical CPUs, 16,849,293,312 bytes RAM, Windows 11 (win32 10.0.26300), x64.
- Browser: HeadlessChrome 159.0.8154.108, Playwright 1.66.1, viewport 1280x800, deviceScaleFactor 1, DPR 1.
- Node: v26.15.0. Both pages were production-built with Vite 7.3.8, served locally with `Cache-Control: no-store`, and loaded in a fresh browser context per run.
- Fixture: deterministic 2,000 mixed objects (50 frames, 850 stickies, 300 rects, 250 ellipses, 250 text, 300 connectors), expanded to 2,900 Konva primitives (frame/sticky labels are separate `Text` nodes). Same shared `buildScene` descriptor tree for both renderers: one `Stage`, one `Layer`, one `Group`.
- Pan: 180 animation frames moving the stage through a deterministic `(-8, -4)` per-frame offset; draw work measured around `stage.position(...)` + `stage.draw()`; frame intervals from `requestAnimationFrame` timestamps. No viewport culling, text deferral or layer caching in this baseline.
- Each mode ran 3 times; table values are means across runs with `(min–max)`; memory collected via CDP `HeapProfiler.collectGarbage` + `Performance.getMetrics` once ready.

## Results

| Metric | React-Konva | Imperative Konva | React / Konva |
|---|---:|---:|---:|
| Cold navigation -> ready (ms) | 291.367 (273.9–325.7) | 254.267 (250.1–258.6) | — |
| Fixture creation (ms) | 4.133 (4.0–4.2) | 4.033 (3.9–4.1) | — |
| Cold mount + 2 rAF (ms) | 186.867 (173.2–212.7) | 190.667 (186.7–193.4) | **0.98** |
| Pan mean draw work (ms) | 30.551 (30.229–30.997) | 32.029 (30.858–33.196) | **0.954** |
| Pan p95 draw work (ms) | 37.9 (37.3–38.2) | 37.867 (37.4–38.1) | — |
| Pan max draw work (ms) | 44.8 (43.5–47.2) | 109.133 (71.9–174.4) | — |
| Pan mean frame interval (ms) | 34.933 (34.607–35.396) | 35.966 (34.842–37.013) | — |
| Pan p95 frame interval (ms) | 41.7 (41.7–41.7) | 41.733 (41.7–41.8) | — |
| Pan max frame interval (ms) | 50.033 (50.0–50.1) | 116.467 (83.2–183.0) | — |
| Dropped frames > 16.7 ms | 179 (179–179) | 179 (179–179) | — |
| Dropped frames > 33.4 ms | 61.333 (56–67) | 69.333 (60–75) | — |
| Frames/sec estimate | 28.63 (28.25–28.9) | 27.823 (27.02–28.7) | — |
| JS heap used (bytes) | 6,526,598.667 (6,526,568–6,526,620) | 4,338,908 (4,338,052–4,339,336) | **1.504** |
| JS heap total (bytes) | 7,238,997.333 (7,151,616–7,413,760) | 5,316,608 (5,054,464–5,578,752) | — |
| DOM Nodes | 31 (31–31) | 29 (29–29) | — |

Decision checks:

| Check | Result |
|---|---|
| Cold ready < 2 s | Pass (291.367 ms mean) |
| Pan p95 frame interval <= 33.4 ms | Fail (41.7 ms mean) |
| Pan mean draw work <= 16.7 ms | Fail (30.551 ms mean) |
| Within 25% on cold mount, pan work, heap | Fail (heap ratio 1.504; mount 0.98 and pan work 0.954 are within) |

**Recommended renderer: imperative-konva.**

Both renderers miss the 60 fps baseline in this unoptimized headless test; React-Konva's additional failure is the 50% higher JS heap and the within-25% rule. The optional pan and mount checks are effectively tied (0.954x and 0.98x, varying around 1.0 across runs due to noise), while the heap ratio is stable around 1.50; cold ready also favors imperative Konva. This is sufficient to drop React's fiber cost and extra heap from the hot 2,000-object path. The production adapter still needs viewport culling, text deferral, layer caching and a deployed re-benchmark in T2.1/T5.1.

## Snapshot size (data-model sizing input)

Measured in Node with the S1 Yjs version (`yjs@13.6.33`) by writing the same 2,000 objects into `Y.Map("objects")` with nested `Y.Map` styles and encoding full state:

| Size | Bytes |
|---|---:|
| Raw Yjs state update | 811,780 (~0.81 MB) |
| gzip snapshot blob | 143,206 (~0.14 MB) |
| gzip / raw ratio | 0.176 |
| SHA-256 of raw state | `977c669c98c9895cf20eb7c98e2e265157128341e464f989deec9a648af12c22` |

The spike fixes the Yjs client ID to a 32-bit value (`0xffffffff`) so repeated measurements are byte-identical; its five-byte varint width matches typical random 32-bit client IDs.

This excludes PostgreSQL row overhead, update logs and historical versions. It supports the current managed DB assumption (multiple compressed 2,000-object snapshots fit comfortably; update-log/snapshot retention is still the space driver) and should be re-measured with the production snapshot encoder in T2.7/T5.1.

## Limitations

- Local renderer-only numbers, not deployed cold-load compliance. No network, Yjs, IndexedDB, eval hooks or DOM mirror are included.
- Headless Chrome software rendering on one Windows laptop; absolute frame times are noisy and not comparable to a GPU-backed desktop browser.
- One layer/group, no viewport culling, no deferred text rendering and no cached layers; both modes serve as the baseline that T2.1/T5.1 optimizes.
- No CI performance gate in S2; benchmark noise makes thresholds unreliable there. T5.1 owns the reproducible benchmark and thresholds.

## Reproduction

`pnpm test:spike-s2` runs the fixture + snapshot tests and the benchmark (`tests/spikes/s2/run-benchmark.mjs`). It builds both spike pages with Vite, serves them locally, drives local Chrome/Chromium through Playwright and prints the JSON report. `CHROME_PATH` can override the browser executable when needed.
