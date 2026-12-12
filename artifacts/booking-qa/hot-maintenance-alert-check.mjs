// A SALON BOARD page without a login form (maintenance notice) must still email
// the admin after the stuck threshold and keep reloading the login page.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const worker = fs.readFileSync("automation/salonboard-worker.mjs", "utf8");
const pick = (from, to) => worker.slice(worker.indexOf(from), worker.indexOf(to, worker.indexOf(from)));
const helpers = pick("async function isMaintenancePage(", "async function requireManualVerification(");
const stuck = pick("async function waitOnStuckPage(", "function isLoginPage(");

let now = 0;
let bodyText = "";
let passwordFields = 0;
const alerts = [];
const gotos = [];
const page = {
  goto: async (url) => { gotos.push(url); },
  locator: (selector) => ({
    count: async () => (selector.includes("STAFF_") ? 0 : selector.includes("password") ? passwordFields : 0),
    innerText: async () => bodyText,
  }),
};
const context = vm.createContext({
  Date: { now: () => now }, page, log: () => {},
  alertAdmin: async (reason) => { alerts.push(reason); },
  hotAction: (action) => action(), sleep: async () => {},
  loginUrl: "https://salonboard.test/login/", pollMs: 60_000,
  stuckAlertMs: 15 * 60_000, loginReloadMs: 5 * 60_000,
});
vm.runInContext(`let loginRequiredSince = null; let autoLoginAttempts = 0; let lastLoginReloadAt = 0; ${helpers} ${stuck}`, context);

bodyText = "ただいまシステムメンテナンス中です。\nご迷惑をおかけします。";
assert.equal(await vm.runInContext("isMaintenancePage(page)", context), true, "maintenance notice must be recognized");
for (let minute = 0; minute < 14; minute += 1) {
  now = minute * 60_000;
  await vm.runInContext("waitOnStuckPage(page, true)", context);
}
assert.equal(alerts.length, 0, "no alert before the stuck threshold");
assert.equal(gotos.length, 2, "login page must be reloaded periodically while stuck");
now = 15 * 60_000;
await vm.runInContext("waitOnStuckPage(page, true)", context);
assert.equal(alerts.length, 1, "maintenance page must email the admin after 15 minutes");
assert.match(alerts[0], /bảo trì/);

bodyText = "ログイン ID パスワード";
passwordFields = 1;
assert.equal(await vm.runInContext("isMaintenancePage(page)", context), false, "ordinary login page is not maintenance");
// Real SALON BOARD login page: news list mentions maintenance but the form is there.
bodyText = "ログイン パスワード お知らせ 【訂正】HOT PEPPER Beautyおよび SALON BOARD 臨時システムメンテナンスのお知らせ 2026/11/16 SALON BOARD システムメンテナンスのお知らせ";
assert.equal(await vm.runInContext("isMaintenancePage(page)", context), false, "login page news about maintenance must not block auto-login");
passwordFields = 0;
bodyText = "SALON BOARD 臨時システムメンテナンスのお知らせ 過去のお知らせはこちら";
assert.equal(await vm.runInContext("isMaintenancePage(page)", context), false, "a news headline alone is not a maintenance page");
console.log("PASS maintenance/stuck page emails admin after threshold and reloads login page");
