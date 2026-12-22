export const PAN_FRAMES = 180;

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

export function summarizeSamples(samples) {
  if (samples.length === 0) {
    return { count: 0, mean: 0, p50: 0, p95: 0, max: 0, min: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return {
    count: samples.length,
    mean: round(mean),
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    max: round(sorted[sorted.length - 1]),
    min: round(sorted[0]),
  };
}

/**
 * Runs a deterministic 180-frame pan and measures both rAF frame intervals and
 * the synchronous draw work (stage.position + stage.draw).
 */
export function runPan(getStage, { frames = PAN_FRAMES } = {}) {
  if (!Number.isInteger(frames) || frames <= 0) {
    return Promise.reject(new Error("frames must be a positive integer"));
  }

  return new Promise((resolve, reject) => {
    let stage;
    try {
      stage = getStage();
      if (!stage) throw new Error("stage is not available");
    } catch (error) {
      reject(error);
      return;
    }

    const initial = { x: stage.x(), y: stage.y() };
    const drawDurations = [];
    const frameIntervals = [];
    let previousTimestamp = null;
    let frame = 0;

    function step(timestamp) {
      try {
        if (previousTimestamp !== null) {
          frameIntervals.push(timestamp - previousTimestamp);
        }
        previousTimestamp = timestamp;

        const drawStart = performance.now();
        stage.position({
          x: initial.x - frame * 8,
          y: initial.y - frame * 4,
        });
        stage.draw();
        drawDurations.push(performance.now() - drawStart);

        frame += 1;
        if (frame < frames) {
          requestAnimationFrame(step);
          return;
        }

        stage.position(initial);
        stage.draw();

        const drawMs = summarizeSamples(drawDurations);
        const frameIntervalMs = summarizeSamples(frameIntervals);
        const totalIntervalMs = frameIntervals.reduce((sum, value) => sum + value, 0);
        const fps = totalIntervalMs > 0 ? (frameIntervals.length * 1000) / totalIntervalMs : 0;

        resolve({
          frames,
          drawMs,
          frameIntervalMs,
          droppedFrames: {
            over16_7: frameIntervals.filter((value) => value > 16.7).length,
            over33_4: frameIntervals.filter((value) => value > 33.4).length,
          },
          fps: round(fps, 2),
        });
      } catch (error) {
        reject(error);
      }
    }

    requestAnimationFrame((firstTimestamp) => {
      previousTimestamp = firstTimestamp;
      requestAnimationFrame(step);
    });
  });
}
