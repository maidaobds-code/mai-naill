// A slow PC (e.g. Windows maintenance) must delay the bots, not stop them.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import vm from "node:vm";
import { CHROME_START_TIMEOUT_MS, waitForCdp } from "../../automation/chrome-health.mjs";

const nailie = fs.readFileSync("automation/nailie-worker.mjs", "utf8");
const salonboard = fs.readFileSync("automation/salonboard-worker.mjs", "utf8");
const main = fs.readFileSync("electron/main.cjs", "utf8");
const pick = (source, from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `source section not found: ${from}`);
  return source.slice(start, end);
};

// 1. Nailie: the response wait fails while page.goto is still pending.
const unhandled = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
const later = (ms, error) => new Promise((resolve, reject) => setTimeout(() => (error ? reject(error) : resolve()), ms));
let responseTimeout = 0;
let gotoTimeout = 0;
const scan = vm.createContext({ log: () => {}, observedFingerprints: new Map() });
vm.runInContext(pick(nailie, "async function scanExternalBookings(", "async function applyExactSlotTask("), scan);
const pageWith = (gotoError) => ({
  waitForResponse: (_match, options) => { responseTimeout = options.timeout; return later(10, new Error("response timeout")); },
  goto: (_url, options) => { gotoTimeout = options.timeout; return later(50, gotoError); },
});
await assert.rejects(scan.scanExternalBookings(pageWith(), "2026-12-26"), /response timeout/, "the scan loop still sees the timeout");
await assert.rejects(scan.scanExternalBookings(pageWith(new Error("goto timeout")), "2026-12-26"), /goto timeout/);
await later(50);
assert.deepEqual(unhandled, [], "a slow page must not raise an unhandled rejection");
assert.ok(responseTimeout > gotoTimeout, "the response wait outlasts the navigation");

// 2. Chrome that opens its debug port late is accepted; one that never does is not.
const server = http.createServer((_request, response) => response.end("{}"));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
await new Promise((resolve) => server.close(resolve));
assert.equal(await waitForCdp(port, { timeoutMs: 200, intervalMs: 20 }), false);
setTimeout(() => server.listen(port, "127.0.0.1"), 300);
assert.equal(await waitForCdp(port, { timeoutMs: 10_000, intervalMs: 20 }), true);
server.closeAllConnections();
await new Promise((resolve) => server.close(resolve));
assert.ok(CHROME_START_TIMEOUT_MS >= 90_000 && CHROME_START_TIMEOUT_MS < 120_000, "longer than before, but shorter than the 2-minute morning check");

// 3. Both workers use it, and a fatal error really ends the process.
for (const source of [nailie, salonboard]) {
  assert.match(source, /if \(await waitForCdp\(debugPort\)\) return child;/);
  assert.match(source, /connectOverCDP\([^\n]*timeout: CHROME_START_TIMEOUT_MS/);
  assert.match(source, /fatal worker error"[\s\S]{0,400}recycleAndExit\(\{[^}]*code: 1 \}\)/);
}

// 4. Morning restart opens the two bots one after the other.
const events = [];
const workers = new Map();
const wake = vm.createContext({
  workers, workerStartedAt: new Map(), quitting: false, mainWindow: null, Date,
  WORKER_STAGGER_MS: 20_000, WAKE_ATTEMPTS: 3, WAKE_RETRY_MS: 180_000, WAKE_CHECK_MS: 120_000,
  restPlan: { key: "night" }, restState: { resting: true, resume: ["salonboard", "nailie"] },
  sendWorkerState: () => {}, schedulerLog: (text) => events.push(text), sendBotAlert: async () => {},
  startWorker: async (name) => { events.push(name); workers.set(name, {}); },
  setTimeout: (callback, ms) => { events.push(ms); setImmediate(callback); },
});
await vm.runInContext(`${pick(main, "async function wakeFromRest(", "function checkRestSchedule(")}; wakeFromRest()`, wake);
assert.deepEqual(events.slice(0, 4), ["salonboard", 20_000, "nailie", 120_000]);
assert.match(events[4], /Morning restart OK on attempt 1/);

// 5. App launch: Nailie waits too, and is not started after Stop or quit.
const launch = pick(main, "if (config.autoStartBot) if (!launchedDuringRest)", 'app.on("activate"');
for (const [stopped, expected] of [[false, ["salonboard", "nailie"]], [true, ["salonboard"]]]) {
  const started = [];
  let delayed;
  vm.runInNewContext(launch, {
    config: { autoStartBot: true }, launchedDuringRest: false, quitting: false, restState: { resting: false }, WORKER_STAGGER_MS: 20_000,
    intentionallyStopped: new Set(stopped ? ["nailie"] : []), startWorker: async (name) => { started.push(name); },
    setTimeout: (callback, ms) => { assert.equal(ms, 20_000); delayed = callback; },
  });
  assert.deepEqual(started, ["salonboard"]);
  delayed();
  assert.deepEqual(started, expected);
}
console.log("PASS slow PC: Nailie timeout is retried, slow Chrome start is awaited, fatal errors exit, bots start one after the other");
