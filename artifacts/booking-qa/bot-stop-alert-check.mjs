// Bot stops (crash, manual stop, closing Bot Manager, unclean shutdown) must
// email the admin through /api/bot-alert with kind "stopped".
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const main = fs.readFileSync("electron/main.cjs", "utf8");
const pick = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));
const helpers = pick("function workerLabel(", "function scriptPath(");

let now = 10 * 60 * 60_000;
const sent = [];
const files = new Map();
const context = vm.createContext({
  Date: Object.assign(function (...args) { return new globalThis.Date(...args); }, { now: () => now }),
  JSON, AbortSignal, String, Array,
  fetch: async (url, options) => { sent.push({ url, body: JSON.parse(options.body), auth: options.headers.authorization }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  readConfig: () => ({ mainaillUrl: "https://mainaill.test", bookingSyncSecret: "secret" }),
  safeMainaillUrl: (value) => value,
  ensureDataFolders: () => {}, rotateFile: () => {}, dataRoot: () => "/data",
  path: { join: (...parts) => parts.join("/") },
  fs: {
    appendFileSync: () => {},
    writeFileSync: (file, value) => files.set(file, value),
    readFileSync: (file) => { if (!files.has(file)) throw new Error("ENOENT"); return files.get(file); },
    rmSync: (file) => files.delete(file),
  },
  workers: new Map(), lastStopAlertAt: new Map(), STOP_ALERT_INTERVAL_MS: 30 * 60_000,
  WORKER_NAMES: new Set(["nailie", "salonboard"]),
});
vm.runInContext(helpers, context);

await vm.runInContext('sendStopAlert(["salonboard"], "crash")', context);
assert.equal(sent.length, 1);
assert.equal(sent[0].url, "https://mainaill.test/api/bot-alert");
assert.equal(sent[0].body.kind, "stopped");
assert.match(sent[0].body.bot, /SALON BOARD/);
await vm.runInContext('sendStopAlert(["salonboard"], "crash again")', context);
assert.equal(sent.length, 1, "crash loop must not send an email every restart");
await vm.runInContext('sendStopAlert(["salonboard"], "manual", { force: true })', context);
assert.equal(sent.length, 2, "manual stop / quit always emails");
now += 30 * 60_000;
await vm.runInContext('sendStopAlert(["salonboard"], "crash later")', context);
assert.equal(sent.length, 3, "a later crash emails again");

// Marker left behind by an unclean shutdown is reported once at next launch.
vm.runInContext('workers.set("salonboard", {}); workers.set("nailie", {}); writeAliveMarker();', context);
assert.ok(files.has("/data/bot-running.json"));
vm.runInContext("reportUncleanShutdown()", context);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(sent.length, 4);
assert.match(sent[3].body.reason, /tắt đột ngột/);
assert.match(sent[3].body.bot, /SALON BOARD.*Nailie/);
assert.equal(files.has("/data/bot-running.json"), false, "marker is cleared after reporting");
vm.runInContext("reportUncleanShutdown()", context);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(sent.length, 4, "clean start without marker sends nothing");

// Wiring: crash, manual stop, quit and startup all use the alert.
assert.match(main, /exited with code[\s\S]*?sendStopAlert\(\[name\]/, "crash exit emails");
assert.match(main, /workers:stop[\s\S]*?sendStopAlert\(\[name\]/, "manual stop emails");
assert.match(main, /before-quit[\s\S]*?preventDefault\(\)[\s\S]*?sendStopAlert\(running/, "closing Bot Manager emails before quitting");
assert.match(main, /reportUncleanShutdown\(\);/, "startup reports unclean shutdown");

// Route uses a "stopped" subject for kind=stopped.
const route = fs.readFileSync("app/api/bot-alert/route.js", "utf8").replace(/^import .*;\r?\n/gm, "").replace(/export async function/g, "async function");
let mail;
const api = vm.createContext({ Response, adminAlertEmails: () => ["admin@example.test"], isAutomationRequest: () => true, escapeHtml: (text) => text, sendEmail: async (value) => { mail = value; return { ok: true }; } });
vm.runInContext(route, api);
api.request = { json: async () => ({ kind: "stopped", bot: "Nailie", reason: "crash" }) };
assert.equal((await vm.runInContext("POST(request)", api)).status, 200);
assert.match(mail.subject, /đã bị tắt/);
api.request = { json: async () => ({ bot: "Nailie", reason: "login" }) };
await vm.runInContext("POST(request)", api);
assert.match(mail.subject, /không vào được trang/, "login alerts keep their subject");
console.log("PASS bot stop alerts: crash (rate limited), manual stop, quit, unclean shutdown, route subject");
