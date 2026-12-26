import assert from "node:assert/strict";
import fs from "node:fs";
import { ADAPTIVE_SCAN_DEFAULTS, adaptiveScanConfigFromEnv, createAdaptiveScanSchedule, describeScanState } from "../../automation/scan-schedule.mjs";
import { createTieredScanPlanner } from "../../automation/worker-utils.mjs";

const MIN = 60_000;
const start = Date.parse("2026-12-14T09:00:00+09:00");

// Defaults: 2 min x 5, then 3, 5, 10 min, staying at 10.
assert.deepEqual({ ...ADAPTIVE_SCAN_DEFAULTS, backoffIntervalsMs: [...ADAPTIVE_SCAN_DEFAULTS.backoffIntervalsMs] }, { fastIntervalMs: 2 * MIN, fastScans: 5, backoffIntervalsMs: [3 * MIN, 5 * MIN, 10 * MIN] });

function intervalsAfter(changes, schedule = createAdaptiveScanSchedule({ now: start })) {
  let at = start;
  const result = [];
  for (const changed of changes) {
    assert.ok(schedule.isDue(at), "a scan must be due when the previous interval has elapsed");
    const state = schedule.record(changed, at);
    result.push(state.intervalMs / MIN);
    assert.equal(schedule.isDue(at + state.intervalMs - 1), false, "no scan before the interval ends");
    at += state.intervalMs;
  }
  return result;
}

// A change starts 5 scans 2 minutes apart; quiet scans then back off to 10 min.
assert.deepEqual(intervalsAfter([true, false, false, false, false, false, false, false, false, false]), [2, 2, 2, 2, 2, 3, 5, 10, 10, 10]);

// A change at any time (fast mode or backoff) restarts the 2 min x 5 cycle.
assert.deepEqual(intervalsAfter([true, false, false, false, false, false, false, false, false, true, false, false, false, false, false, false]), [2, 2, 2, 2, 2, 3, 5, 10, 10, 2, 2, 2, 2, 2, 3, 5]);
assert.deepEqual(intervalsAfter([true, false, false, true, false, false, false, false, false]), [2, 2, 2, 2, 2, 2, 2, 2, 3]);
assert.deepEqual(intervalsAfter([false, false, false, false, false, false, true, false]), [2, 2, 2, 2, 3, 5, 2, 2]);

// A fresh worker is due immediately and starts in fast mode.
const fresh = createAdaptiveScanSchedule({ now: start });
assert.equal(fresh.isDue(start), true);
assert.equal(fresh.state().mode, "fast");
assert.deepEqual(intervalsAfter([false, false, false, false, false, false, false, false, false, false]), [2, 2, 2, 2, 3, 5, 10, 10, 10, 10]);

// A failed scan is not recorded, so it stays due for the retry.
const failed = createAdaptiveScanSchedule({ now: start });
failed.record(false, start);
assert.equal(failed.isDue(start + 2 * MIN), true);
assert.equal(failed.isDue(start + 10 * MIN), true);

// The intervals can be configured, and never go below one minute.
const custom = createAdaptiveScanSchedule({ now: start, config: adaptiveScanConfigFromEnv({ SCAN_FAST_INTERVAL_MS: "120000", SCAN_FAST_COUNT: "2", SCAN_BACKOFF_INTERVALS_MS: "240000, 900000" }) });
assert.deepEqual(intervalsAfter([true, false, false, false, false], custom), [2, 2, 4, 15, 15]);
assert.equal(createAdaptiveScanSchedule({ config: { fastIntervalMs: 1_000, backoffIntervalsMs: [5] } }).config.fastIntervalMs, MIN);
assert.deepEqual(adaptiveScanConfigFromEnv({}), { fastIntervalMs: 2 * MIN, fastScans: 5, backoffIntervalsMs: [3 * MIN, 5 * MIN, 10 * MIN] });
assert.deepEqual(adaptiveScanConfigFromEnv({ SCAN_FAST_INTERVAL_MS: "abc", SCAN_BACKOFF_INTERVALS_MS: "x,," }), adaptiveScanConfigFromEnv({}));

assert.equal(describeScanState({ changed: true, intervalMs: 3 * MIN, mode: "fast", fastRemaining: 5 }), "changed=true next=3min mode=fast fastRemaining=5");
assert.equal(describeScanState({ changed: false, intervalMs: 30 * MIN, mode: "backoff", fastRemaining: 0 }), "changed=false next=30min mode=backoff");

// With sparse 30-minute scans, the rotating planner (today excluded) still
// reaches every date: the most overdue date goes first, none is starved.
const planner = createTieredScanPlanner({ now: start, firstOffset: 1 });
const seen = new Set();
for (let step = 0; step < 4 * 48; step += 1) {
  const at = start + step * 30 * MIN;
  const plan = planner.next(at);
  if (!plan) continue;
  assert.notEqual(plan.offset, 0, "today is scanned separately on every cycle");
  seen.add(plan.offset);
  planner.complete(plan, at);
}
assert.equal(seen.size, 30, "every later date in the month must be scanned within four days of 30-minute scans");

// Both workers use the adaptive schedule, log the interval and keep checking Mainaill tasks every poll.
for (const file of ["automation/salonboard-worker.mjs", "automation/nailie-worker.mjs"]) {
  const source = fs.readFileSync(file, "utf8");
  assert.match(source, /createAdaptiveScanSchedule\(\{ config: adaptiveScanConfigFromEnv\(\) \}\)/, file);
  assert.match(source, /scan interval", `\$\{describeScanState\(scanSchedule\.record\(changed\)\)\}/, file);
  assert.match(source, /if \(!scanSchedule\.isDue\(\)\)/, file);
  assert.match(source, /createTieredScanPlanner\(\{ firstOffset: 1 \}\)/, file);
  assert.ok(source.indexOf("processPriorityTasks(page)") < source.indexOf("if (!scanSchedule.isDue())"), `${file}: Mainaill tasks must be handled before the scan gate`);
  assert.match(source, /previousFingerprint !== undefined && previousFingerprint !== fingerprint/, `${file}: first read is a baseline, later differences are changes`);
}

console.log("PASS change -> 2 min x 5 scans, then 3/5/10 min, any change restarts the fast cycle");
console.log("PASS failed scans stay due, intervals configurable, every date still reached at 30 min");
