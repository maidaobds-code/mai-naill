import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const worker = fs.readFileSync("automation/nailie-worker.mjs", "utf8");
const slice = (from, to) => worker.slice(worker.indexOf(from), worker.indexOf(to));

// Nailie's Auth0 login host must be accepted; look-alike hosts must not be.
const hostContext = vm.createContext({ process: { env: {} } });
vm.runInContext(slice("const extraLoginHosts", "async function alertAdmin("), hostContext);
for (const host of ["salon.nailie.jp", "nailie.jp", "nailie-salonboard.jp.auth0.com"]) assert.equal(vm.runInContext(`isNailieLoginHost(${JSON.stringify(host)})`, hostContext), true, host);
for (const host of ["evil.auth0.com", "nailie.jp.evil.com", "nailie-salonboard.jp.auth0.com.evil.com", ""]) assert.equal(vm.runInContext(`isNailieLoginHost(${JSON.stringify(host)})`, hostContext), false, host);

// Alerts are retried until the e-mail provider confirms delivery.
let now = 1_000_000;
let calls = 0;
let response = { ok: false, status: 502, json: async () => ({ ok: false, result: { ok: false } }) };
const context = vm.createContext({ Date: { now: () => now }, AbortSignal, fetch: async () => { calls++; return response; }, log: () => {}, mainaillUrl: "https://example.test", syncSecret: "test" });
vm.runInContext(`let loginAlertSent = false; let lastAlertAttemptAt = 0; ${slice("async function alertAdmin(", "function resetLoginAlertState(")}`, context);
await vm.runInContext('alertAdmin("expired")', context);
assert.equal(vm.runInContext("loginAlertSent", context), false);
await vm.runInContext('alertAdmin("expired")', context);
assert.equal(calls, 1, "failed alerts must be rate limited");
now += 60_000;
response = { ok: true, status: 200, json: async () => ({ ok: true, result: { ok: true } }) };
await vm.runInContext('alertAdmin("expired")', context);
assert.equal(vm.runInContext("loginAlertSent", context), true);
await vm.runInContext('alertAdmin("expired")', context);
assert.equal(calls, 2, "accepted alerts must not be duplicated");

// A skipped auto-login (no credentials / unknown form) must still alert after the grace period.
let alerts = [];
let attempt = { loggedIn: false, reason: "chưa lưu ID/mật khẩu Nailie trong Bot Manager" };
const flow = vm.createContext({ Date: { now: () => now }, Math, log: () => {}, maxAutoLoginAttempts: 2, loginAlertAfterMs: 300_000, tryAutoLogin: async () => attempt, alertAdmin: async (reason) => alerts.push(reason) });
vm.runInContext(`let autoLoginAttempts = 0; let loginRequiredSince = 0; ${slice("async function handleLoginRequired(", "let logLines")}`, flow);
assert.equal(await vm.runInContext("handleLoginRequired({})", flow), false);
assert.equal(alerts.length, 0, "no alert before the grace period");
now += 300_000;
await vm.runInContext("handleLoginRequired({})", flow);
assert.equal(alerts.length, 1, "alert after 5 minutes even when auto-login never ran");
assert.match(alerts[0], /Bot Manager/);

assert.doesNotMatch(worker, /return page\.locator\([^)]*\)\.count\(\)\.then\([^;]*\|\|/, "isLoginPage must not OR a Promise");
console.log("nailie login alert check passed");
