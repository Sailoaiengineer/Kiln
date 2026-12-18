// Pure helpers for the load test: percentiles, latency summaries and the stamp parsers the scenarios use.
// Every payload carries its send time (performance.now(), ms) so receivers can compute send-to-receipt latency.

const MARKER = /<(\d+):(\d+):(\d+\.\d+)>/g; // typing keystroke inserted into Y.Text: <editor:seq:sentAtMs>
const SCENE_NAME = /^load (\d+)\.(\d+) @(\d+\.\d+)$/; // scene drag written to an object's name: load <dragger>.<seq> @<sentAtMs>

// Nearest-rank percentile of an ascending array, p in 0..100. Null when empty.
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

// Summary of latency samples in ms. Sorts a copy; all fields null when there are no samples.
export function summarize(samples) {
  const sorted = Float64Array.from(samples).sort();
  return {
    n: sorted.length,
    p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : null,
  };
}

// All keystroke markers in a text fragment: [{ k, n, t }].
export function parseMarkers(text) {
  return [...text.matchAll(MARKER)].map((m) => ({ k: Number(m[1]), n: Number(m[2]), t: Number(m[3]) }));
}

// The drag stamp of a scene object name, or null for any other name.
export function parseSceneName(name) {
  const m = typeof name === 'string' ? SCENE_NAME.exec(name) : null;
  return m ? { k: Number(m[1]), n: Number(m[2]), t: Number(m[3]) } : null;
}
