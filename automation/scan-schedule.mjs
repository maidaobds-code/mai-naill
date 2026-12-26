// Adaptive scan schedule shared by the SALON BOARD and Nailie workers.
//
// A change in the external schedule switches to fast mode: the next
// `fastScans` scans run every `fastIntervalMs`. If none of them sees a change,
// the gap grows through `backoffIntervalsMs` and stays at the last value.
// Any change seen at any time returns to fast mode.
//
// Defaults: 2 min x 5 scans, then 3, 5, 10 min (kept at 10 min).
// Override with SCAN_FAST_INTERVAL_MS, SCAN_FAST_COUNT and
// SCAN_BACKOFF_INTERVALS_MS (comma-separated milliseconds, e.g. "180000,300000,600000").

export const ADAPTIVE_SCAN_DEFAULTS = Object.freeze({
  fastIntervalMs: 2 * 60_000,
  fastScans: 5,
  backoffIntervalsMs: Object.freeze([3 * 60_000, 5 * 60_000, 10 * 60_000]),
});

// Never scan an external site more often than once a minute, whatever the config says.
const MIN_INTERVAL_MS = 60_000;

export function adaptiveScanConfigFromEnv(env = process.env) {
  const fastIntervalMs = Number(env.SCAN_FAST_INTERVAL_MS);
  const fastScans = Number(env.SCAN_FAST_COUNT);
  const backoff = String(env.SCAN_BACKOFF_INTERVALS_MS || "").split(",").map((value) => Number(value.trim())).filter((value) => Number.isFinite(value) && value > 0);
  return normalizeConfig({
    fastIntervalMs: Number.isFinite(fastIntervalMs) && fastIntervalMs > 0 ? fastIntervalMs : undefined,
    fastScans: Number.isFinite(fastScans) && fastScans >= 0 ? fastScans : undefined,
    backoffIntervalsMs: backoff.length ? backoff : undefined,
  });
}

function normalizeConfig(config = {}) {
  const fastIntervalMs = Math.max(MIN_INTERVAL_MS, Number(config.fastIntervalMs ?? ADAPTIVE_SCAN_DEFAULTS.fastIntervalMs));
  const fastScans = Math.max(0, Math.floor(Number(config.fastScans ?? ADAPTIVE_SCAN_DEFAULTS.fastScans)));
  const steps = Array.isArray(config.backoffIntervalsMs) && config.backoffIntervalsMs.length ? config.backoffIntervalsMs : ADAPTIVE_SCAN_DEFAULTS.backoffIntervalsMs;
  return { fastIntervalMs, fastScans, backoffIntervalsMs: steps.map((value) => Math.max(MIN_INTERVAL_MS, Number(value))) };
}

/**
 * Decides when the next scan of the external site is due.
 * Call `record(changed)` after every successful scan; failed scans are not
 * recorded, so the same scan stays due and the failure backoff decides the retry.
 * Starts in fast mode so a restarted worker settles in quickly.
 */
export function createAdaptiveScanSchedule({ config, now = Date.now() } = {}) {
  const { fastIntervalMs, fastScans, backoffIntervalsMs } = normalizeConfig(config);
  let fastRemaining = fastScans;
  let backoffStep = -1;
  let nextScanAt = now;
  let intervalMs = fastScans > 0 ? fastIntervalMs : backoffIntervalsMs[0];

  function state() {
    return { intervalMs, mode: fastRemaining > 0 ? "fast" : "backoff", fastRemaining, backoffStep, nextScanAt };
  }

  return {
    get config() { return { fastIntervalMs, fastScans, backoffIntervalsMs: [...backoffIntervalsMs] }; },
    isDue(at = Date.now()) { return at >= nextScanAt; },
    msUntilDue(at = Date.now()) { return Math.max(0, nextScanAt - at); },
    state,
    record(changed, at = Date.now()) {
      if (changed) {
        fastRemaining = fastScans;
        backoffStep = -1;
      } else if (fastRemaining > 0) {
        fastRemaining -= 1;
      }
      if (fastRemaining > 0) {
        intervalMs = fastIntervalMs;
      } else {
        backoffStep = Math.min(backoffStep + 1, backoffIntervalsMs.length - 1);
        intervalMs = backoffIntervalsMs[backoffStep];
      }
      nextScanAt = at + intervalMs;
      return { changed: Boolean(changed), ...state() };
    },
  };
}

export function describeScanState({ changed, intervalMs, mode, fastRemaining }) {
  const minutes = Math.round(intervalMs / 6_000) / 10;
  return `changed=${Boolean(changed)} next=${minutes}min mode=${mode}${mode === "fast" ? ` fastRemaining=${fastRemaining}` : ""}`;
}
