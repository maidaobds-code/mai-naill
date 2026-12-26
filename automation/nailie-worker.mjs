/**
 * Nailie browser worker.
 *
 * The worker uses a visible, persistent Playwright profile. It is deliberately
 * conservative: DRY_RUN defaults to true and no CAPTCHA or anti-bot control is
 * bypassed. Nailie's markup can change, so write selectors are configurable.
 */
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import { awaitTaskCompletion } from "./task-guard.mjs";
import { detailFields, nailieBookingDetails } from "./booking-details.mjs";
import { isExpiredCapacityTask } from "../lib/syncTaskExpiry.js";
import { cancelledAfterCompleteSweep, createTieredScanPlanner, currentLoginCredentials, dateKey, japanDateKey, waitBeforeOperation as waitWithOperationDelay } from "./worker-utils.mjs";
import { adaptiveScanConfigFromEnv, createAdaptiveScanSchedule, describeScanState } from "./scan-schedule.mjs";
import { CHROME_START_TIMEOUT_MS, cdpAlive, clearProfileCaches, createFailureBackoff, killProfileChrome, lightweightChromeFlags, nightlyRecycleDue, recycleAndExit, rotateLog, startStallWatchdog, waitForCdp } from "./chrome-health.mjs";

const url = process.env.NAILIE_SCHEDULE_URL || `https://salon.nailie.jp/mysalon/staff-schedule?page=1&date=${dateKey()}&showBooking=true`;
const profileDir = process.env.NAILIE_PROFILE_DIR || path.resolve(".nailie-profile");
const pollMs = Math.max(30_000, Number(process.env.NAILIE_POLL_MS || 60_000));
const dryRun = String(process.env.NAILIE_DRY_RUN ?? "true").toLowerCase() !== "false";
const logFile = process.env.NAILIE_LOG || path.resolve("logs", "nailie-worker.log");
const stateFile = process.env.NAILIE_STATE_FILE || path.resolve("runtime", "nailie-managed-slots.json");
const observationFile = process.env.NAILIE_OBSERVATION_FILE || path.resolve("runtime", "nailie-observed-bookings.json");
const debugPort = Number(process.env.NAILIE_DEBUG_PORT || 9230);
const mainaillUrl = String(process.env.MAINAILL_URL || "https://mainaill.com").replace(/\/$/, "");
const syncSecret = process.env.BOOKING_SYNC_SECRET || "";
const loginUsername = String(process.env.NAILIE_USERNAME || process.env.NAILIE_LOGIN_ID || "").trim();
const loginPassword = String(process.env.NAILIE_PASSWORD || "");
const maxAutoLoginAttempts = Math.max(1, Number(process.env.NAILIE_MAX_AUTO_LOGIN_ATTEMPTS || 2));
const taskTimeoutMs = Math.max(30_000, Number(process.env.NAILIE_TASK_TIMEOUT_MS || 90_000));
const observedFingerprints = new Map();
let loginAlertSent = false;
let lastAlertAttemptAt = 0;
let autoLoginAttempts = 0;
let loginRequiredSince = 0;
// Alert even when auto-login keeps being skipped (no credentials, unknown form).
const loginAlertAfterMs = Math.max(60_000, Number(process.env.NAILIE_LOGIN_ALERT_AFTER_MS || 5 * 60_000));

// Nailie moved its salon login to Auth0 (nailie-salonboard.jp.auth0.com) in
// December 2026. Only these hosts may ever receive the Nailie password.
const extraLoginHosts = String(process.env.NAILIE_LOGIN_HOSTS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
function isNailieLoginHost(host) {
  host = String(host || "").toLowerCase();
  return host === "nailie.jp" || host.endsWith(".nailie.jp") || host === "nailie-salonboard.jp.auth0.com" || extraLoginHosts.includes(host);
}

async function alertAdmin(reason) {
  // Retry until the API confirms the e-mail was accepted, at most once a minute.
  if (loginAlertSent || (lastAlertAttemptAt && Date.now() - lastAlertAttemptAt < 60_000)) return;
  lastAlertAttemptAt = Date.now();
  try {
    const response = await fetch(`${mainaillUrl}/api/bot-alert`, { method: "POST", headers: { authorization: `Bearer ${syncSecret}`, "content-type": "application/json" }, body: JSON.stringify({ bot: "Nailie", reason }), signal: AbortSignal.timeout(20_000) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok !== true || result.result?.ok !== true) throw new Error(result.reason || result.message || result.result?.reason || `Alert HTTP ${response.status}`);
    loginAlertSent = true;
    log("admin alert accepted by email provider");
  } catch (error) {
    log("admin alert failed; will retry", error.message);
  }
}

function resetLoginAlertState() {
  loginAlertSent = false;
  lastAlertAttemptAt = 0;
  autoLoginAttempts = 0;
  loginRequiredSince = 0;
}

async function isLoginPage(page) {
  let host = "";
  try { host = new URL(page.url()).hostname.toLowerCase(); } catch {}
  if (host.endsWith(".auth0.com")) return true;
  if (/login|sign-in|signin/i.test(page.url()) && !/staff-schedule|mysalon/i.test(page.url())) return true;
  return page.locator('input[type="password"]:visible').count().then((count) => count > 0).catch(() => false);
}

// Returns { loggedIn, reason }; reason explains why auto-login could not run.
async function tryAutoLogin(page) {
  if (autoLoginAttempts >= maxAutoLoginAttempts) return { loggedIn: false, reason: `đã thử tự đăng nhập ${autoLoginAttempts} lần không thành công` };
  // Only ever type the Nailie password into a Nailie login page.
  let host = "";
  try { host = new URL(page.url()).hostname.toLowerCase(); } catch {}
  if (!isNailieLoginHost(host)) { log(`Nailie auto-login skipped on unexpected host ${host || "(none)"}`); return { loggedIn: false, reason: `trang đăng nhập lạ (${host || "không rõ"})` }; }
  const password = page.locator('input[type="password"]:visible, input[name*="password" i]:visible').first();
  if (!await password.count()) { log("Nailie auto-login: password field not found"); return { loggedIn: false, reason: "không tìm thấy ô mật khẩu" }; }
  const user = page.locator('input[type="email"]:visible, input[autocomplete="username"]:visible, input[name*="email" i]:visible, input[name*="login" i]:visible, input[name*="username" i]:visible, input[type="text"]:visible').first();
  if (!await user.count()) { log("Nailie auto-login: username field not found"); return { loggedIn: false, reason: "không tìm thấy ô email" }; }
  const currentUser = String(await user.inputValue().catch(() => "")).trim();
  const currentPassword = String(await password.inputValue().catch(() => ""));
  const credentials = await currentLoginCredentials("nailie", { username: loginUsername, password: loginPassword });
  if (credentials.username && credentials.password) {
    await waitBeforeOperation();
    await user.fill(credentials.username);
    await waitBeforeOperation();
    await password.fill(credentials.password);
  } else if (!currentUser || !currentPassword) {
    log("Nailie auto-login skipped: configure NAILIE_USERNAME and NAILIE_PASSWORD or fill the visible form");
    return { loggedIn: false, reason: "chưa lưu ID/mật khẩu Nailie trong Bot Manager" };
  }
  const submit = page.locator('button.auth0-lock-submit, button[type="submit"], input[type="submit"], button:has-text("ログイン"), button:has-text("Login"), button:has-text("Sign in")').first();
  if (!await submit.count()) { log("Nailie auto-login: submit button not found"); return { loggedIn: false, reason: "không tìm thấy nút ログイン" }; }
  autoLoginAttempts += 1;
  await waitBeforeOperation();
  await submit.click();
  // Auth0 redirects back to salon.nailie.jp after a successful login.
  await page.waitForURL((target) => /(^|\.)nailie\.jp$/i.test(target.hostname), { timeout: 30_000 }).catch(() => {});
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const loggedIn = !await isLoginPage(page);
  log(loggedIn ? "Nailie auto-login succeeded" : "Nailie auto-login needs visible verification");
  if (loggedIn) resetLoginAlertState();
  return { loggedIn, reason: loggedIn ? "" : "sai ID/mật khẩu hoặc Nailie yêu cầu xác minh" };
}

// Called every time the worker finds itself on the login page.
async function handleLoginRequired(page) {
  if (!loginRequiredSince) loginRequiredSince = Date.now();
  const { loggedIn, reason } = await tryAutoLogin(page);
  if (loggedIn) return true;
  log("LOGIN_REQUIRED: sign in to Nailie in the visible browser", reason);
  const waitedMs = Date.now() - loginRequiredSince;
  if (autoLoginAttempts >= maxAutoLoginAttempts || waitedMs >= loginAlertAfterMs) {
    await alertAdmin(`Nailie bị đăng xuất ${Math.round(waitedMs / 60_000)} phút, bot không tự đăng nhập được: ${reason}. Hãy mở Chrome của bot và đăng nhập lại Nailie.`);
  }
  return false;
}

let logLines = 0;
function log(message, details = "") {
  const line = `${new Date().toISOString()} ${message}${details ? ` ${details}` : ""}`;
  console.log(line);
  if (logLines++ % 200 === 0) rotateLog(logFile);
  fs.mkdir(path.dirname(logFile), { recursive: true })
    .then(() => fs.appendFile(logFile, `${line}\n`))
    .catch(() => {});
}

// Beats before every page operation; if nothing happens for 15 minutes the
// browser is considered hung and is recycled.
const watchdog = startStallWatchdog({ onStall: (ms) => recycleAndExit({ profileDir, log, reason: `worker stalled for ${Math.round(ms / 60_000)} min` }) });

async function waitBeforeOperation() {
  watchdog.beat();
  await waitWithOperationDelay(log);
}

async function sleep(ms) {
  // Long idle waits are expected; keep the watchdog quiet while sleeping.
  const until = Date.now() + ms;
  while (Date.now() < until) {
    watchdog.beat();
    await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, until - Date.now())));
  }
  watchdog.beat();
}

// The scan tab only reads booking data, so skip images, fonts and media.
async function makeLightweight(page) {
  await page.route("**/*", (route) => (["image", "font", "media"].includes(route.request().resourceType()) ? route.abort() : route.continue())).catch(() => {});
}

function parseJsonEnv(name, fallback) {
  try {
    const value = JSON.parse(process.env[name] || JSON.stringify(fallback));
    return value && typeof value === "object" ? value : fallback;
  } catch {
    throw new Error(`${name} must be valid JSON`);
  }
}

// Example: {"Mai":["nailie-staff-id"],"Yuki":["another-id"]}
function staffMapping() {
  const value = parseJsonEnv("NAILIE_STAFF_MAPPING", {});
  return Object.fromEntries(Object.entries(value).map(([name, ids]) => [
    name,
    (Array.isArray(ids) ? ids : [ids]).map(String).map((id) => id.trim()).filter(Boolean),
  ]));
}

function selectors() {
  return parseJsonEnv("NAILIE_SELECTORS", {
    staffRow: '[data-staff-id], [class*="staff"]',
    booking: '[class*="booking"], [class*="reservation"]',
    slot: '[data-time], [class*="slot"]',
  });
}

async function readSchedule(page) {
  const config = selectors();
  return page.locator(config.staffRow).evaluateAll((rows, cfg) => rows.map((row) => ({
    text: (row.textContent || "").replace(/\s+/g, " ").trim(),
    staffId: row.getAttribute("data-staff-id") || "",
    slots: [...row.querySelectorAll(cfg.slot)].map((slot) => ({
      text: (slot.textContent || "").replace(/\s+/g, " ").trim(),
      time: slot.getAttribute("data-time") || "",
      state: slot.getAttribute("data-state") || slot.className || "",
    })),
    bookings: [...row.querySelectorAll(cfg.booking)].map((booking) => (booking.textContent || "").replace(/\s+/g, " ").trim()),
  })), config);
}

function desiredActions(schedule, mapping) {
  const actions = [];
  for (const [staffName, externalIds] of Object.entries(mapping)) {
    const row = schedule.find((item) => externalIds.some((id) => item.staffId === id || item.text.includes(id)) || item.text.includes(staffName));
    if (!row) {
      actions.push({ staffName, type: "manual_required", reason: "staff row not found" });
      continue;
    }
    // This is intentionally a plan only. The business rule can be expanded
    // once Nailie's exact slot states and duration semantics are confirmed.
    const occupied = row.slots.filter((slot) => slot.text || /booking|reserved|disabled/i.test(slot.state));
    actions.push({ staffName, externalIds, occupiedSlots: occupied.map((slot) => slot.time || slot.text), type: "close_occupied_open_remaining" });
  }
  return actions;
}

async function applyActions(page, actions) {
  for (const action of actions) {
    await waitBeforeOperation();
    if (action.type === "manual_required") {
      log("MANUAL_REQUIRED", `${action.staffName} ${action.reason}`);
      continue;
    }
    if (dryRun) {
      log("DRY_RUN planned Nailie schedule update", JSON.stringify(action));
      continue;
    }
    throw new Error("Nailie write actions are disabled until live slot selectors and save confirmation are configured");
  }
}

function compactName(value) {
  return String(value || "").replace(/\s+/g, "").toLowerCase();
}

function minutes(value) {
  const [hour, minute] = String(value || "").split(":").map(Number);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : -1;
}

async function fetchSyncTasks() {
  if (!syncSecret) throw new Error("BOOKING_SYNC_SECRET is required");
  const response = await fetch(`${mainaillUrl}/api/booking-sync?provider=nailie`, {
    headers: { authorization: `Bearer ${syncSecret}` },
    cache: "no-store",
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || `Mainaill HTTP ${response.status}`);
  return Array.isArray(result.tasks) ? result.tasks : [];
}

async function acknowledgeTask(task, status, error = "") {
  const response = await fetch(`${mainaillUrl}/api/booking-sync`, {
    method: "POST",
    headers: { authorization: `Bearer ${syncSecret}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "ack", provider: "nailie", bookingId: task.booking.id, taskId: task.taskId || "", status, error }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || `Mainaill ack HTTP ${response.status}`);
}

async function processPriorityTasks(page) {
  const tasks = await fetchSyncTasks();
  for (const task of tasks.slice(0, 2)) {
    try {
      if (isExpiredCapacityTask(task, task.booking)) {
        log("Nailie capacity task skipped; slot has already ended", JSON.stringify({ taskId: task.taskId, date: task.match?.date || task.booking?.date, end: task.match?.end || task.booking?.end }));
        if (!dryRun) await acknowledgeTask(task, "synced");
        continue;
      }
      await awaitTaskCompletion(applyExactSlotTask(page, task), { taskId: task.taskId || task.booking?.id || "unknown", slowAfterMs: taskTimeoutMs, onSlow: (message) => log("Nailie sync task is slow; waiting for completion", message) });
      if (!dryRun) await acknowledgeTask(task, "synced");
    } catch (error) {
      log("Nailie sync task failed", `${task?.booking?.id || "unknown"} ${error.message}`);
      if (!dryRun) await acknowledgeTask(task, "error", error.message).catch(() => {});
    }
  }
  return tasks.length;
}

async function ingestExternalBooking(event) {
  const response = await fetch(`${mainaillUrl}/api/booking-sync`, {
    method: "POST",
    headers: { authorization: `Bearer ${syncSecret}`, "content-type": "application/json" },
    body: JSON.stringify(event),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || `Mainaill ingest HTTP ${response.status}`);
  return result;
}

async function managedSlotState() {
  try {
    const value = JSON.parse(await fs.readFile(stateFile, "utf8"));
    if (Array.isArray(value)) return Object.fromEntries(value.map((key) => [key, ["capacity"]]));
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}

async function saveManagedSlotState(state) {
  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  await fs.writeFile(stateFile, JSON.stringify(Object.fromEntries(Object.entries(state).sort(([left], [right]) => left.localeCompare(right))), null, 2), "utf8");
}

async function applyCapacityTask(page, task) {
  const booking = task.booking || task.match || {};
  const start = Math.floor(minutes(booking.start) / 30) * 30;
  const end = Math.ceil(minutes(booking.end) / 30) * 30;
  if (!booking.date || start < 0 || end <= start) throw new Error("Invalid Nailie capacity task");
  const state = await managedSlotState();
  const owner = String(task.lockOwner || "capacity");
  // Never open a slot merely because capacity is available. Only slots that
  // this worker recorded as bot-owned locks may be reopened. This protects
  // manual Nailie closures, which have no reliable marker distinguishable from
  // a bot closure in the rendered grid.
  if (task.action === "capacity_unblock") {
    const ownedSlots = Object.entries(state).filter(([key, owners]) => {
      const [date, , slot] = String(key).split("|");
      return date === String(booking.date) && Number(slot) >= start && Number(slot) < end && Array.isArray(owners) && owners.includes(owner);
    });
    if (!ownedSlots.length) {
      log("Nailie capacity unblock skipped; slot is not bot-owned", JSON.stringify({ date: booking.date, start: booking.start, end: booking.end, owner }));
      return;
    }
  }
  await page.goto(`https://salon.nailie.jp/mysalon/staff-schedule?page=1&date=${booking.date}&showBooking=true`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForSelector("tr.ant-table-row[data-row-key]", { timeout: 20_000 });
  const rows = page.locator("tr.ant-table-row[data-row-key]");
  let changed = 0;
  for (let rowIndex = 0; rowIndex < await rows.count(); rowIndex += 1) {
    const row = rows.nth(rowIndex);
    const rowKey = String(await row.getAttribute("data-row-key") || `row-${rowIndex}`);
    const cells = row.locator("td");
    for (let slot = start; slot < end; slot += 30) {
      const cellIndex = 1 + slot / 30;
      const icon = cells.nth(cellIndex).locator("img");
      const before = String(await icon.getAttribute("alt").catch(() => "") || "").toLowerCase();
      const key = `${booking.date}|${rowKey}|${slot}`;
      if (task.action === "capacity_block") {
        const owners = new Set(Array.isArray(state[key]) ? state[key] : []);
        if (before === "x" && !owners.size) continue;
        if (!dryRun && before === "o") {
          await waitBeforeOperation();
          await cells.nth(cellIndex).click();
          await page.waitForFunction(({ rowKey, index }) => String(document.querySelector(`tr[data-row-key="${rowKey}"]`)?.querySelectorAll("td")?.[index]?.querySelector("img")?.getAttribute("alt") || "").toLowerCase() === "x", { rowKey, index: cellIndex }, { timeout: 15_000 });
        }
        if (!dryRun && ["o", "x"].includes(before)) { owners.add(owner); state[key] = [...owners]; }
        changed += 1;
      } else if (task.action === "capacity_unblock" && Array.isArray(state[key]) && state[key].includes(owner)) {
        const remainingOwners = state[key].filter((value) => value !== owner);
        if (!dryRun && before === "x" && remainingOwners.length === 0) {
          await waitBeforeOperation();
          await cells.nth(cellIndex).click();
          await page.waitForFunction(({ rowKey, index }) => String(document.querySelector(`tr[data-row-key="${rowKey}"]`)?.querySelectorAll("td")?.[index]?.querySelector("img")?.getAttribute("alt") || "").toLowerCase() === "o", { rowKey, index: cellIndex }, { timeout: 15_000 });
        }
        if (!dryRun) { if (remainingOwners.length) state[key] = remainingOwners; else delete state[key]; }
        changed += 1;
      }
    }
  }
  if (!dryRun) await saveManagedSlotState(state);
  log(`Nailie salon capacity ${task.action === "capacity_block" ? "blocked" : "opened"}`, JSON.stringify({ date: booking.date, start: booking.start, end: booking.end, changed, dryRun }));
}

function internalStaffName(externalId, externalName) {
  const mapping = staffMapping();
  const match = Object.entries(mapping).find(([, values]) => values.some((value) => compactName(value) === compactName(externalId) || compactName(value) === compactName(externalName)));
  return match?.[0] || externalName;
}

function tokyoParts(value) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

let loggedNailieFields = false;
async function scanExternalBookings(page, date) {
  // The wait starts before the navigation, so it must outlast it (45 s + 20 s).
  const responsePromise = page.waitForResponse((response) => response.url().includes("/api/v1/bookings?page=1&limit=10000"), { timeout: 65_000 });
  // If page.goto fails first, nobody awaits this promise and its rejection
  // would kill the worker. The await below still reports the error to run().
  responsePromise.catch(() => {});
  await page.goto(`https://salon.nailie.jp/mysalon/staff-schedule?page=1&date=${date}&showBooking=true`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  const response = await responsePromise;
  const payload = await response.json();
  const records = Array.isArray(payload?.data?.data) ? payload.data.data : [];
  const fingerprint = JSON.stringify(records.map((record) => ({ id: record.id, status: record.status, start: record.startTime, end: record.endTime, updated: record.updatedAt, orders: record.orders?.map((item) => [item?.staff?.id, item?.serviceName]), details: nailieBookingDetails(record) })).sort((a, b) => String(a.id).localeCompare(String(b.id))));
  const previousFingerprint = observedFingerprints.get(date);
  // The first read of a date after start-up is a baseline, not a change.
  const changed = previousFingerprint !== undefined && previousFingerprint !== fingerprint;
  if (previousFingerprint === fingerprint) {
    log("Nailie schedule unchanged; skipping sync", date);
    try {
      const observations = JSON.parse(await fs.readFile(observationFile, "utf8")) || {};
      return { activeIds: observations[date] || [], removedIds: [], changed: false };
    } catch {
      // Reconcile again if the persisted observation was lost.
    }
  }
  let observations = {};
  try { observations = JSON.parse(await fs.readFile(observationFile, "utf8")) || {}; } catch {}
  const activeIds = [];
  let imported = 0;
  for (const record of records) {
    if (Number(record.status) !== 4) continue;
    const order = Array.isArray(record.orders) ? record.orders.find((item) => item?.staff) : null;
    const externalName = String(order?.staff?.name || "").trim();
    const externalId = String(order?.staff?.id || "").trim();
    if (!record.id || !record.startTime || !record.endTime) continue;
    const start = tokyoParts(record.startTime);
    const end = tokyoParts(record.endTime);
    const services = [...new Set((record.orders || []).map((item) => String(item.serviceName || item.service?.name || "").trim()).filter(Boolean))];
    const details = nailieBookingDetails(record);
    if (!loggedNailieFields) { loggedNailieFields = true; log("Nailie booking fields", JSON.stringify({ booking: Object.keys(record), order: Object.keys(record.orders?.[0] || {}), priceFound: Boolean(details.price) })); }
    const customer = String(record.customer?.name || record.customer?.displayName || record.customer?.username || "Nailie customer").trim();
    await ingestExternalBooking({
      provider: "nailie",
      externalBookingId: String(record.id),
      account: externalName,
      action: "upsert",
      booking: { date: start.date, start: start.time, end: end.time, externalStaff: externalName, externalStaffId: externalId, customer, service: services.join(", ") || "Nailie booking", durationMinutes: Number(record.totalDuration) || Math.max(0, (new Date(record.endTime) - new Date(record.startTime)) / 60_000), status: "CONFIRMED", ...detailFields(details) },
    });
    activeIds.push(String(record.id));
    imported += 1;
  }
  const previousIds = Array.isArray(observations[date]) ? observations[date] : null;
  const removedIds = previousIds ? previousIds.filter((id) => !activeIds.includes(id)) : [];
  log("Nailie external bookings scanned", JSON.stringify({ date, found: records.length, imported }));
  return { activeIds, removedIds, fingerprint, changed: changed || removedIds.length > 0 };
}

async function applyExactSlotTask(page, task) {
  if (["capacity_block", "capacity_unblock"].includes(task.action)) return applyCapacityTask(page, task);
  if (!["block", "update", "cancel", "unblock"].includes(task.action)) throw new Error(`Unsupported Nailie action: ${task.action}`);
  const booking = task.booking || {};
  if (task.action === "update" && task.previousMatch) {
    await applyExactSlotTask(page, { ...task, action: "unblock", previousMatch: null, booking: { ...booking, ...task.previousMatch } });
    return applyExactSlotTask(page, { ...task, action: "block", previousMatch: null });
  }
  const mapping = staffMapping();
  const mapped = mapping[booking.staff] || Object.entries(mapping).find(([name]) => compactName(name) === compactName(booking.staff))?.[1] || [];
  const externalName = String(mapped[0] || booking.staff || "");
  const start = minutes(booking.start);
  const end = minutes(booking.end);
  if (!booking.date || !externalName || start < 0 || end <= start || start % 30 || end % 30) throw new Error("Nailie task must use exact 30-minute boundaries");

  await page.goto(`https://salon.nailie.jp/mysalon/staff-schedule?page=1&date=${booking.date}&showBooking=true`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForSelector("tr.ant-table-row[data-row-key]", { timeout: 20_000 });
  const rows = page.locator("tr.ant-table-row[data-row-key]");
  let rowIndex = -1;
  for (let index = 0; index < await rows.count(); index += 1) {
    const staffText = await rows.nth(index).locator("td").first().innerText();
    if (compactName(staffText) === compactName(externalName)) { rowIndex = index; break; }
  }
  if (rowIndex < 0) throw new Error(`Nailie staff not found: ${externalName}`);
  const row = rows.nth(rowIndex);
  const cells = row.locator("td");
  const prepared = [];
  for (let slot = start; slot < end; slot += 30) {
    const cellIndex = 1 + (slot / 30);
    const cell = cells.nth(cellIndex);
    const icon = cell.locator("img");
    const before = String(await icon.getAttribute("alt") || "").toLowerCase();
    if (!before) throw new Error(`Nailie slot icon missing at ${Math.floor(slot / 60)}:${String(slot % 60).padStart(2, "0")}`);
    prepared.push({ slot, before });
    const expected = ["cancel", "unblock"].includes(task.action) ? "o" : "x";
    if (before === expected) continue;
    if (!["o", "x"].includes(before)) throw new Error(`Unexpected Nailie slot state: ${before}`);
    if (!dryRun) {
      await waitBeforeOperation();
      await cell.click();
      await page.waitForFunction(({ rowKey, index, expected }) => {
        const target = document.querySelector(`tr[data-row-key="${rowKey}"]`)?.querySelectorAll("td")?.[index]?.querySelector("img");
        return String(target?.getAttribute("alt") || "").toLowerCase() === expected;
      }, { rowKey: await row.getAttribute("data-row-key"), index: cellIndex, expected }, { timeout: 15_000 });
    }
  }
  const verb = ["cancel", "unblock"].includes(task.action) ? "opened" : "blocked";
  log(dryRun ? `DRY_RUN exact Nailie slots ${verb}` : `Nailie exact slots ${verb}`, JSON.stringify({ bookingId: booking.id, staff: externalName, date: booking.date, start: booking.start, end: booking.end, prepared }));
}

async function launchChrome() {
  if (await cdpAlive(debugPort, 3000)) {
    log("Nailie Chrome already running; reusing browser profile");
    return null;
  }
  // A Chrome that still holds the profile but no longer answers on the debug
  // port is hung. Kill it so the profile is unlocked, then start fresh.
  if (killProfileChrome(profileDir, log)) await new Promise((resolve) => setTimeout(resolve, 2000));
  clearProfileCaches(profileDir, log);
  const bundledRoot = process.env.PLAYWRIGHT_BROWSERS_PATH || "";
  const candidates = [
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
    bundledRoot && path.join(bundledRoot, "chromium-1248", "chrome-win64", "chrome.exe"),
  ].filter(Boolean);
  const executable = candidates.find((item) => fsSync.existsSync(item));
  if (!executable) throw new Error("Không tìm thấy Chrome cho Nailie");
  log("Nailie launching Chrome", executable);
  const child = spawn(executable, [
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    ...lightweightChromeFlags(),
    url,
  ], { detached: false, windowsHide: false, stdio: "ignore" });
  if (await waitForCdp(debugPort)) return child;
  killProfileChrome(profileDir, log);
  throw new Error(`Nailie Chrome không mở được remote debugging port ${debugPort}`);
}

async function navigateWithRetry(page) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      if (!await isLoginPage(page)) return true;
      if (await handleLoginRequired(page)) return true;
      lastError = null;
    } catch (error) { lastError = error; log("Nailie navigation failed", `${attempt}/2 ${error.message}`); }
    await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
  }
  if (lastError) await alertAdmin(`Không mở được Nailie sau 2 lần thử: ${lastError.message}`);
  return false;
}

async function run() {
  await launchChrome();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: CHROME_START_TIMEOUT_MS });
  const context = browser.contexts()[0];
  if (!context) throw new Error("Nailie Chrome CDP không có browser context");
  let page = context.pages().find((item) => !item.isClosed() && item.url().includes("salon.nailie.jp")) || await context.newPage();
  await navigateWithRetry(page);
  let scanPage = await context.newPage();
  await makeLightweight(scanPage);
  await navigateWithRetry(scanPage);
  // Today is read on every scan; one other date rotates (week every 10 min at
  // most, month distributed). The adaptive schedule decides when scans run;
  // Mainaill sync tasks are still checked every pollMs.
  const scanPlanner = createTieredScanPlanner({ firstOffset: 1 });
  const scanSchedule = createAdaptiveScanSchedule({ config: adaptiveScanConfigFromEnv() });
  const { fastIntervalMs, fastScans, backoffIntervalsMs } = scanSchedule.config;
  log("Nailie worker started", `dryRun=${dryRun} pollMs=${pollMs} adaptiveScan=${fastIntervalMs / 60_000}min x${fastScans} then ${backoffIntervalsMs.map((ms) => `${ms / 60_000}min`).join("/")} today+1date/scan`);
  const backoff = createFailureBackoff();
  const startedAt = Date.now();

  for (;;) {
    watchdog.beat();
    if (nightlyRecycleDue(startedAt)) return recycleAndExit({ profileDir, log, reason: "nightly memory refresh", code: 0 });
    if (!await cdpAlive(debugPort, 10_000)) return recycleAndExit({ profileDir, log, reason: "debug port not responding" });
    if (backoff.shouldRecycle()) return recycleAndExit({ profileDir, log, reason: `${backoff.failures} consecutive errors` });
    try {
      if (page.isClosed()) {
        page = await context.newPage();
        if (!await navigateWithRetry(page)) throw new Error("Nailie browser tab could not be restored");
        log("Nailie browser tab restored");
      }
      if (scanPage.isClosed()) {
        scanPage = await context.newPage();
        await makeLightweight(scanPage);
        if (!await navigateWithRetry(scanPage)) throw new Error("Nailie scan tab could not be restored");
        log("Nailie scan tab restored");
      }
      if (await isLoginPage(scanPage)) {
        if (!await handleLoginRequired(scanPage)) {
          await sleep(Math.min(pollMs, 60_000));
          continue;
        }
      }
      resetLoginAlertState();
      if (await isLoginPage(page) && !await navigateWithRetry(page)) throw new Error("Nailie task tab is not signed in");
      const handledTasks = await processPriorityTasks(page);
      if (handledTasks) log("Nailie scan resumed after priority tasks", String(handledTasks));
      if (!scanSchedule.isDue()) {
        backoff.success();
        await sleep(Math.max(1_000, Math.min(pollMs, scanSchedule.msUntilDue())));
        continue;
      }
      const scanPlan = scanPlanner.next();
      const scanDates = [japanDateKey(), ...(scanPlan ? [scanPlan.date] : [])];
      const scannedDates = new Map();
      let changed = false;
      let removed = false;
      for (const date of scanDates) {
        await waitBeforeOperation();
        const observation = await scanExternalBookings(scanPage, date);
        scannedDates.set(date, observation);
        changed ||= observation.changed;
        removed ||= observation.removedIds.length > 0;
      }
      // A reservation missing from one date may have moved to another. Only
      // this exceptional case triggers a full, spaced verification sweep.
      if (removed) {
        log("Nailie booking disappeared; verifying destination before cancellation", scanDates.join(","));
        const today = Date.now();
        for (let offset = 0; offset < 31; offset += 1) {
          const date = dateKey(new Date(today + offset * 86_400_000));
          if (scannedDates.has(date)) continue;
          const interrupted = await processPriorityTasks(page);
          if (interrupted) log("Nailie verification scan paused for priority tasks", date);
          await waitBeforeOperation();
          scannedDates.set(date, await scanExternalBookings(scanPage, date));
        }
      }
      for (const externalBookingId of cancelledAfterCompleteSweep(scannedDates)) await ingestExternalBooking({ provider: "nailie", externalBookingId, action: "cancel" });
      let observations = {};
      try { observations = JSON.parse(await fs.readFile(observationFile, "utf8")) || {}; } catch {}
      for (const [date, result] of scannedDates) observations[date] = result.activeIds;
      await fs.mkdir(path.dirname(observationFile), { recursive: true });
      await fs.writeFile(observationFile, JSON.stringify(observations, null, 2), "utf8");
      for (const [date, result] of scannedDates) {
        if (result.fingerprint) observedFingerprints.set(date, result.fingerprint);
      }
      if (scanPlan) scanPlanner.complete(scanPlan);
      log("Nailie scan interval", `${describeScanState(scanSchedule.record(changed))} dates=${scanDates.join(",")}`);
      backoff.success();
    } catch (error) {
      const failures = backoff.failure();
      log("worker error", `${error?.stack || error?.message || String(error)} (lỗi liên tiếp ${failures}, chờ ${Math.round(backoff.delay(pollMs) / 1000)}s)`);
    }
    await sleep(backoff.failures ? backoff.delay(pollMs) : Math.max(1_000, Math.min(pollMs, scanSchedule.msUntilDue())));
  }
}

run().catch((error) => {
  log("fatal worker error", error?.stack || error?.message || String(error));
  // The Chrome child keeps this process alive, so setting exitCode alone could
  // leave a dead worker that the Bot Manager never restarts.
  recycleAndExit({ profileDir, log, reason: "fatal worker error", code: 1 });
});
