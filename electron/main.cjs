const { app, BrowserWindow, ipcMain, shell, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { planNight, inRestWindow, clockLabel } = require("./nightly-schedule.cjs");

const DEFAULT_CONFIG = {
  mainaillUrl: "https://mainaill.com",
  bookingSyncSecret: "",
  salonboardUsername: "",
  salonboardPasswordEncrypted: "",
  nailieUsername: "",
  nailiePasswordEncrypted: "",
  pollMinSeconds: 45,
  pollMaxSeconds: 90,
  nailieDryRun: true,
  salonboardDryRun: true,
  nailieStaffMapping: {},
  salonboardStaffRules: {},
  autoStartBot: true,
  startWorkersOnLaunch: true,
  startWithWindows: true,
  nightlyRest: true,
};

let mainWindow;
const workers = new Map();
const startingWorkers = new Set();
const restartTimers = new Map();
const workerStartedAt = new Map();
const intentionallyStopped = new Set();
let quitting = false;
let quitAlertHandled = false;
const lastStopAlertAt = new Map();
const STOP_ALERT_INTERVAL_MS = 30 * 60_000;
const ALIVE_MARKER_INTERVAL_MS = 5 * 60_000;
// Opening both Chromes at once makes each start slower; space them out.
const WORKER_STAGGER_MS = 20_000;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
app.on("second-instance", () => {
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show();
  mainWindow?.focus();
});

function dataRoot() {
  return path.join(app.getPath("userData"), "runtime");
}

function configPath() {
  return path.join(dataRoot(), "config.json");
}

function ensureDataFolders() {
  for (const folder of [dataRoot(), path.join(dataRoot(), "logs"), path.join(dataRoot(), "profiles", "nailie"), path.join(dataRoot(), "profiles", "salonboard"), path.join(dataRoot(), "profiles", "salonboard-v2")]) fs.mkdirSync(folder, { recursive: true });
}

const WORKER_NAMES = new Set(["nailie", "salonboard"]);

function assertWorkerName(name) {
  if (!WORKER_NAMES.has(name)) throw new Error("Worker không hợp lệ.");
  return name;
}

// The sync secret can download every bot credential from /api/automation-config,
// so it is stored encrypted with the OS keychain like the platform passwords,
// and only ever sent over HTTPS.
function safeMainaillUrl(value) {
  try {
    const url = new URL(String(value || ""));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (local && url.protocol === "http:") ? url.toString().replace(/\/$/, "") : "";
  } catch { return ""; }
}

function decryptSecret(stored) {
  try { return stored.bookingSyncSecretEncrypted ? safeStorage.decryptString(Buffer.from(stored.bookingSyncSecretEncrypted, "base64")) : String(stored.bookingSyncSecret || ""); }
  catch { return ""; }
}

function readConfig() {
  ensureDataFolders();
  try {
    const stored = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    const autoStartBot = Object.hasOwn(stored, "autoStartBot") ? Boolean(stored.autoStartBot) : true;
    const { bookingSyncSecretEncrypted, ...rest } = stored;
    const config = { ...DEFAULT_CONFIG, ...rest, bookingSyncSecret: decryptSecret(stored), autoStartBot, startWorkersOnLaunch: autoStartBot, startWithWindows: autoStartBot };
    if (stored.bookingSyncSecret && !bookingSyncSecretEncrypted && safeStorage.isEncryptionAvailable()) {
      try { saveConfig(config); } catch {}
    }
    return config;
  }
  catch { return { ...DEFAULT_CONFIG }; }
}

function applyStartupSettings(config) {
  app.setLoginItemSettings({ openAtLogin: Boolean(config.autoStartBot), path: process.execPath });
}

function saveConfig(value) {
  ensureDataFolders();
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(configPath(), "utf8")); } catch {}
  const requested = { ...(value || {}) };
  if (typeof requested.salonboardPassword === "string" && requested.salonboardPassword.length) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows chưa sẵn sàng mã hóa mật khẩu.");
    requested.salonboardPasswordEncrypted = safeStorage.encryptString(requested.salonboardPassword).toString("base64");
  }
  if (typeof requested.nailiePassword === "string" && requested.nailiePassword.length) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows chưa sẵn sàng mã hóa mật khẩu.");
    requested.nailiePasswordEncrypted = safeStorage.encryptString(requested.nailiePassword).toString("base64");
  }
  delete requested.salonboardPassword;
  delete requested.nailiePassword;
  if (requested.clearSalonboardPassword) requested.salonboardPasswordEncrypted = "";
  if (requested.clearNailiePassword) requested.nailiePasswordEncrypted = "";
  delete requested.clearSalonboardPassword;
  delete requested.clearNailiePassword;
  if (typeof requested.bookingSyncSecret === "string") {
    if (requested.bookingSyncSecret.length) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows chưa sẵn sàng mã hóa secret.");
      requested.bookingSyncSecretEncrypted = safeStorage.encryptString(requested.bookingSyncSecret).toString("base64");
    } else {
      requested.bookingSyncSecretEncrypted = "";
    }
  }
  const secret = typeof requested.bookingSyncSecret === "string" ? requested.bookingSyncSecret : decryptSecret(existing);
  delete requested.bookingSyncSecret;
  const autoStartBot = Object.hasOwn(requested, "autoStartBot") ? Boolean(requested.autoStartBot) : Object.hasOwn(existing, "autoStartBot") ? Boolean(existing.autoStartBot) : true;
  const stored = { ...DEFAULT_CONFIG, ...existing, ...requested, autoStartBot, startWorkersOnLaunch: autoStartBot, startWithWindows: autoStartBot };
  delete stored.bookingSyncSecret;
  fs.writeFileSync(configPath(), JSON.stringify(stored, null, 2), "utf8");
  applyStartupSettings(stored);
  const { bookingSyncSecretEncrypted, ...config } = stored;
  return { ...config, bookingSyncSecret: secret };
}

async function fetchAutomationConfig() {
  const config = readConfig();
  const base = safeMainaillUrl(config.mainaillUrl);
  if (!base) throw new Error("Địa chỉ Mainaill phải dùng https://");
  if (!config.bookingSyncSecret) throw new Error("Thiếu địa chỉ Mainaill hoặc Booking sync secret");
  const response = await fetch(`${base}/api/automation-config`, { headers: { authorization: `Bearer ${config.bookingSyncSecret}` }, cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || `Mainaill trả về HTTP ${response.status}`);
  const next = saveConfig({ ...config, nailieStaffMapping: result.workerMapping?.nailie || {}, salonboardStaffRules: result.workerMapping?.salonboard || {}, mappingSnapshot: { fetchedAt: result.fetchedAt, salonAccounts: result.salonAccounts || {}, mappings: result.mappings || [] } });
  return { config: next, snapshot: next.mappingSnapshot };
}

function profileDirFor(name) {
  return path.join(dataRoot(), "profiles", assertWorkerName(name) === "nailie" ? "nailie" : "salonboard-v2");
}

// Closes only the bot's own Chrome (matched by its profile folder), never the
// user's normal Chrome windows.
function killBotChrome(name) {
  if (process.platform !== "win32") return;
  const script = [
    "$target = $env:BOT_PROFILE_DIR.TrimEnd('\\').ToLowerInvariant()",
    "$pattern = '--user-data-dir=' + [regex]::Escape($target) + '\\\\?(\\s|$)'",
    "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -and ($_.CommandLine.ToLowerInvariant().Replace('\"','') -match $pattern) })",
    "foreach ($p in $procs) { if ($p.CommandLine -notmatch '--type=') { & taskkill.exe /PID $p.ProcessId /T /F | Out-Null } }",
    "foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }",
  ].join("; ");
  try { spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, BOT_PROFILE_DIR: profileDirFor(name) }, windowsHide: true, timeout: 30_000 }); } catch {}
}

function rotateFile(file, maxBytes = 2 * 1024 * 1024) {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
  } catch {}
}

function workerLabel(name) {
  return name === "salonboard" ? "SALON BOARD / HOT PEPPER" : name === "nailie" ? "Nailie" : String(name);
}

function launcherLog(name, value) {
  try {
    ensureDataFolders();
    const file = path.join(dataRoot(), "logs", `${name}-launcher.log`);
    rotateFile(file);
    fs.appendFileSync(file, `${new Date().toISOString()} ${String(value || "").trim()}\n`, "utf8");
  } catch {}
}

// Emails the admin (BOT_ALERT_EMAIL on Mainaill) that a bot stopped. A crash
// loop restarts every 30 s, so one email per worker per 30 minutes unless forced.
async function sendStopAlert(names, reason, { force = false } = {}) {
  const now = Date.now();
  const due = names.filter((name) => force || now - (lastStopAlertAt.get(name) || 0) >= STOP_ALERT_INTERVAL_MS);
  if (!due.length) return false;
  for (const name of due) lastStopAlertAt.set(name, now);
  const logName = due[0];
  const config = readConfig();
  const base = safeMainaillUrl(config.mainaillUrl);
  if (!base || !config.bookingSyncSecret) { launcherLog(logName, "stop alert skipped: Mainaill URL or sync secret missing"); return false; }
  try {
    const response = await fetch(`${base}/api/bot-alert`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.bookingSyncSecret}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "stopped", bot: due.map(workerLabel).join(" + "), reason }),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json().catch(() => ({}));
    const ok = response.ok && result.ok === true;
    launcherLog(logName, ok ? `stop alert accepted by email provider: ${reason}` : `stop alert failed: ${result.reason || result.message || `HTTP ${response.status}`}`);
    return ok;
  } catch (error) {
    launcherLog(logName, `stop alert failed: ${error?.message || error}`);
    return false;
  }
}

// A marker file exists while bots run. If it is still there at the next launch,
// the previous run ended without a clean shutdown (power loss, PC shutdown,
// Task Manager), which could not email at the time; it is reported then.
function aliveMarkerPath() {
  return path.join(dataRoot(), "bot-running.json");
}

function writeAliveMarker() {
  try {
    if (!workers.size) return;
    fs.writeFileSync(aliveMarkerPath(), JSON.stringify({ workers: [...workers.keys()], lastAliveAt: new Date().toISOString() }), "utf8");
  } catch {}
}

function clearAliveMarker() {
  try { fs.rmSync(aliveMarkerPath(), { force: true }); } catch {}
}

function reportUncleanShutdown() {
  let marker;
  try { marker = JSON.parse(fs.readFileSync(aliveMarkerPath(), "utf8")); } catch { return; }
  clearAliveMarker();
  const names = (Array.isArray(marker?.workers) ? marker.workers : []).filter((name) => WORKER_NAMES.has(name));
  const lastAlive = marker?.lastAliveAt ? new Date(marker.lastAliveAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "không rõ";
  sendStopAlert(names.length ? names : ["salonboard", "nailie"], `Bot đã bị tắt đột ngột (mất điện, tắt máy hoặc bị đóng trong Task Manager). Lần cuối còn chạy: khoảng ${lastAlive} (giờ Nhật). Bot Manager vừa được mở lại.`, { force: true }).catch(() => {});
}

function scriptPath(name) {
  return path.join(app.getAppPath(), "automation", `${assertWorkerName(name)}-worker.mjs`);
}

function randomPollMs(config) {
  const min = Math.max(30, Number(config.pollMinSeconds) || 45);
  const max = Math.max(min, Number(config.pollMaxSeconds) || 90);
  return Math.round((min + Math.random() * (max - min)) * 1000);
}

function workerEnvironment(name, config) {
  const bundledBrowsers = app.isPackaged ? path.join(process.resourcesPath, "playwright-browsers") : path.join(app.getAppPath(), "vendor", "playwright-browsers");
  const common = { ...process.env, ELECTRON_RUN_AS_NODE: "1", PLAYWRIGHT_BROWSERS_PATH: bundledBrowsers, MAINAILL_URL: safeMainaillUrl(config.mainaillUrl), BOOKING_SYNC_SECRET: config.bookingSyncSecret };
  if (name === "nailie") return {
    ...common,
    NAILIE_PROFILE_DIR: path.join(dataRoot(), "profiles", "nailie"),
    NAILIE_USERNAME: config.nailieUsername || process.env.NAILIE_USERNAME || "",
    NAILIE_PASSWORD: config.nailiePasswordEncrypted ? safeStorage.decryptString(Buffer.from(config.nailiePasswordEncrypted, "base64")) : process.env.NAILIE_PASSWORD || "",
    NAILIE_LOG: path.join(dataRoot(), "logs", "nailie-worker.log"),
    NAILIE_STATE_FILE: path.join(dataRoot(), "nailie-managed-slots.json"),
    NAILIE_OBSERVATION_FILE: path.join(dataRoot(), "nailie-observed-bookings.json"),
    NAILIE_DRY_RUN: String(config.nailieDryRun !== false),
    NAILIE_POLL_MS: String(randomPollMs(config)),
    NAILIE_STAFF_MAPPING: JSON.stringify(config.nailieStaffMapping || {}),
  };
  return {
    ...common,
    SALONBOARD_USERNAME: config.salonboardUsername || process.env.SALONBOARD_USERNAME || "",
    SALONBOARD_PASSWORD: config.salonboardPasswordEncrypted ? safeStorage.decryptString(Buffer.from(config.salonboardPasswordEncrypted, "base64")) : process.env.SALONBOARD_PASSWORD || "",
    SALONBOARD_PROFILE_DIR: path.join(dataRoot(), "profiles", "salonboard-v2"),
    SALONBOARD_LOG: path.join(dataRoot(), "logs", "salonboard-worker.log"),
    SALONBOARD_OBSERVATION_FILE: path.join(dataRoot(), "salonboard-observed-bookings.json"),
    SALONBOARD_DRY_RUN: String(config.salonboardDryRun !== false),
    SALONBOARD_POLL_MS: String(randomPollMs(config)),
    SALONBOARD_STAFF_RULES: JSON.stringify(config.salonboardStaffRules || {}),
  };
}

function workerState() {
  return {
    ...Object.fromEntries(["nailie", "salonboard"].map((name) => [name, { running: Boolean(workers.get(name)), pid: workers.get(name)?.pid || null }])),
    rest: { resting: restState.resting, stopAt: restPlan ? clockLabel(restPlan.stopAt) : "", wakeAt: restPlan ? clockLabel(restPlan.wakeAt) : "" },
  };
}

function sendWorkerState() {
  mainWindow?.webContents.send("workers:state", workerState());
}

async function startWorker(name) {
  if (workers.has(name) || startingWorkers.has(name)) return;
  intentionallyStopped.delete(name);
  startingWorkers.add(name);
  try {
  await fetchAutomationConfig();
  // Stopped (e.g. nightly rest began) while the config was downloading.
  if (intentionallyStopped.has(name) || quitting) return;
  const config = readConfig();
  const appendLauncherLog = (value) => launcherLog(name, value);
  const scheduleRestart = () => {
    if (quitting || intentionallyStopped.has(name) || restartTimers.has(name)) return;
    appendLauncherLog("Worker will restart in 30 seconds after an unexpected exit");
    restartTimers.set(name, setTimeout(() => {
      restartTimers.delete(name);
      startWorker(name).catch((error) => { appendLauncherLog(error?.message || error); scheduleRestart(); });
    }, 30_000));
  };
  const child = spawn(process.execPath, [scriptPath(name)], { env: workerEnvironment(name, config), stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  workers.set(name, child);
  writeAliveMarker();
  workerStartedAt.set(name, Date.now());
  child.stderr?.on("data", (value) => appendLauncherLog(value));
  child.once("exit", (code, signal) => {
    if (workers.get(name) === child) workers.delete(name);
    if (code === 3) {
      // Exit code 3 = the worker recycled a hung Chrome on purpose.
      appendLauncherLog("Worker recycled its Chrome; restarting with a fresh browser");
    } else if (code && code !== 0) {
      appendLauncherLog(`Worker exited with code ${code}${signal ? ` signal ${signal}` : ""}`);
      mainWindow?.webContents.send("mapping:error", `${workerLabel(name)} dừng với mã lỗi ${code}. Hãy mở thư mục log để xem ${name}-launcher.log.`);
      if (!quitting && !intentionallyStopped.has(name)) sendStopAlert([name], `Bot bị lỗi và tự tắt (mã lỗi ${code}${signal ? `, ${signal}` : ""}). Bot Manager sẽ tự chạy lại sau 30 giây; nếu lỗi lặp lại hãy xem ${name}-launcher.log.`).catch(() => {});
    } else if (signal && !quitting && !intentionallyStopped.has(name)) {
      appendLauncherLog(`Worker killed by signal ${signal}`);
      sendStopAlert([name], `Bot bị tắt từ bên ngoài (${signal}). Bot Manager sẽ tự chạy lại sau 30 giây.`).catch(() => {});
    }
    scheduleRestart();
    sendWorkerState();
  });
  child.once("error", (error) => {
    if (workers.get(name) === child) workers.delete(name);
    appendLauncherLog(error?.stack || error?.message || error);
    mainWindow?.webContents.send("mapping:error", `Không thể mở ${name}: ${error.message}`);
    if (!quitting && !intentionallyStopped.has(name)) sendStopAlert([name], `Không mở được bot: ${error.message}`).catch(() => {});
    scheduleRestart();
    sendWorkerState();
  });
  sendWorkerState();
  } finally {
    startingWorkers.delete(name);
  }
}

function stopWorker(name) {
  intentionallyStopped.add(name);
  if (restartTimers.has(name)) clearTimeout(restartTimers.get(name));
  restartTimers.delete(name);
  const child = workers.get(name);
  if (child) {
    child.kill();
    workers.delete(name);
  }
  // Stopping the bot also closes its Chrome so nothing keeps running hidden.
  killBotChrome(name);
  if (workers.size) writeAliveMarker(); else clearAliveMarker();
  sendWorkerState();
}

// ---- Nightly rest -------------------------------------------------------
// Bots stop between 23:00-24:00 and start again between 07:00-08:00. Only a
// restart that still fails after several attempts sends a Gmail alert.
let restPlan = null;
const restState = { resting: false, resume: [], alertSentFor: "" };
const WAKE_ATTEMPTS = 3;
const WAKE_RETRY_MS = 3 * 60_000;
const WAKE_CHECK_MS = 2 * 60_000;

function schedulerLog(value) {
  try {
    ensureDataFolders();
    const file = path.join(dataRoot(), "logs", "scheduler.log");
    rotateFile(file);
    fs.appendFileSync(file, `${new Date().toISOString()} ${String(value || "").trim()}\n`, "utf8");
  } catch {}
}

async function sendBotAlert(reason) {
  const config = readConfig();
  const base = safeMainaillUrl(config.mainaillUrl);
  if (!base || !config.bookingSyncSecret) { schedulerLog(`Alert not sent (missing Mainaill URL/secret): ${reason}`); return false; }
  try {
    const response = await fetch(`${base}/api/bot-alert`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.bookingSyncSecret}`, "content-type": "application/json" },
      body: JSON.stringify({ bot: "Mainaill Bot Manager", kind: "restart_failed", reason }),
      signal: AbortSignal.timeout(20_000),
    });
    schedulerLog(`Restart-failure alert sent: HTTP ${response.status}`);
    return response.ok;
  } catch (error) {
    schedulerLog(`Restart-failure alert failed: ${error?.message || error}`);
    return false;
  }
}

function enterRest(names) {
  restState.resting = true;
  restState.resume = names;
  for (const name of [...workers.keys()]) stopWorker(name);
  for (const name of [...startingWorkers]) intentionallyStopped.add(name);
  schedulerLog(`Nightly rest started; will restart ${names.join(", ") || "nothing"} at ${clockLabel(restPlan.wakeAt)}`);
  sendWorkerState();
}

async function wakeFromRest() {
  const names = restState.resume;
  const nightKey = restPlan?.key || "";
  restState.resting = false;
  restState.resume = [];
  sendWorkerState();
  if (!names.length) { schedulerLog("Nightly rest ended; no bot to restart"); return; }
  let failures = [];
  for (let attempt = 1; attempt <= WAKE_ATTEMPTS; attempt += 1) {
    if (quitting || restState.resting) return;
    failures = [];
    let startedOne = false;
    for (const name of names) {
      if (workers.has(name)) continue;
      if (startedOne) await new Promise((resolve) => setTimeout(resolve, WORKER_STAGGER_MS));
      if (quitting || restState.resting) return;
      startedOne = true;
      try { await startWorker(name); }
      catch (error) { failures.push(`${name}: ${error?.message || error}`); }
    }
    // Give the workers time to open Chrome; a worker that crashes is gone by then.
    await new Promise((resolve) => setTimeout(resolve, WAKE_CHECK_MS));
    if (quitting || restState.resting) return;
    // A worker that keeps crashing is restarted every 30 s; count it as down.
    const down = names.filter((name) => !workers.has(name) || Date.now() - (workerStartedAt.get(name) || 0) < 60_000);
    if (!down.length) { schedulerLog(`Morning restart OK on attempt ${attempt}: ${names.join(", ")}`); return; }
    if (!failures.length) failures = down.map((name) => `${name}: worker không chạy sau khi khởi động`);
    schedulerLog(`Morning restart attempt ${attempt}/${WAKE_ATTEMPTS} failed: ${failures.join(" | ")}`);
    if (attempt < WAKE_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, WAKE_RETRY_MS));
  }
  mainWindow?.webContents.send("mapping:error", `Không thể tự khởi động lại bot sau giờ nghỉ đêm: ${failures.join(" | ")}`);
  if (restState.alertSentFor !== nightKey) {
    restState.alertSentFor = nightKey;
    await sendBotAlert(`Bot không tự khởi động lại được sau giờ nghỉ đêm (đã thử ${WAKE_ATTEMPTS} lần). ${failures.join(" | ")}`);
  }
}

function checkRestSchedule() {
  if (quitting) return;
  const now = new Date();
  restPlan = planNight(now, restPlan);
  const config = readConfig();
  if (config.nightlyRest === false) {
    if (restState.resting) wakeFromRest().catch((error) => schedulerLog(error?.stack || error));
    return;
  }
  const shouldRest = inRestWindow(restPlan, now);
  if (shouldRest && !restState.resting) {
    const running = [...new Set([...workers.keys(), ...startingWorkers])];
    enterRest(config.autoStartBot ? ["salonboard", "nailie"] : running);
  } else if (!shouldRest && restState.resting) {
    wakeFromRest().catch((error) => schedulerLog(error?.stack || error));
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 860,
    minHeight: 640,
    title: "Mainaill Bot Manager",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // The setup page is local; never let it navigate or open new windows.
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.loadFile(path.join(__dirname, "setup.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

function publicConfig(config) {
  const { salonboardPasswordEncrypted, salonboardPassword, nailiePasswordEncrypted, nailiePassword, ...visible } = config;
  return { ...visible, hasSalonboardPassword: Boolean(salonboardPasswordEncrypted), hasNailiePassword: Boolean(nailiePasswordEncrypted) };
}
ipcMain.handle("config:get", () => publicConfig(readConfig()));
ipcMain.handle("app:version", () => app.getVersion());
ipcMain.handle("config:save", (_event, value) => publicConfig(saveConfig(value)));
ipcMain.handle("mapping:refresh", async () => { const result = await fetchAutomationConfig(); return { ...result, config: publicConfig(result.config) }; });
ipcMain.handle("workers:get", () => workerState());
ipcMain.handle("workers:start", async (_event, name) => { await startWorker(assertWorkerName(name)); return true; });
ipcMain.handle("workers:stop", (_event, name) => {
  const wasRunning = workers.has(assertWorkerName(name));
  stopWorker(name);
  if (wasRunning) sendStopAlert([name], "Bot đã được dừng thủ công trong Bot Manager; bot ngừng đồng bộ cho đến khi bấm Chạy lại.", { force: true }).catch(() => {});
  return true;
});
ipcMain.handle("mainaill:open", () => {
  const url = safeMainaillUrl(readConfig().mainaillUrl);
  if (!url) throw new Error("Địa chỉ Mainaill phải dùng https://");
  return shell.openExternal(url);
});
ipcMain.handle("logs:open", () => shell.openPath(path.join(dataRoot(), "logs")));

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  ensureDataFolders();
  createWindow();
  const config = readConfig();
  applyStartupSettings(config);
  reportUncleanShutdown();
  setInterval(writeAliveMarker, ALIVE_MARKER_INTERVAL_MS).unref?.();
  restPlan = planNight(new Date());
  const launchedDuringRest = config.nightlyRest !== false && inRestWindow(restPlan, new Date());
  if (launchedDuringRest) {
    // Windows started the app at night: wait for the morning restart.
    restState.resting = true;
    restState.resume = config.autoStartBot ? ["salonboard", "nailie"] : [];
    schedulerLog(`App launched during nightly rest; bots start at ${clockLabel(restPlan.wakeAt)}`);
  }
  setInterval(checkRestSchedule, 30_000);
  // During the nightly rest the morning restart starts the bots instead.
  if (config.autoStartBot) if (!launchedDuringRest) {
    startWorker("salonboard").catch((error) => mainWindow?.webContents.send("mapping:error", error.message));
    setTimeout(() => {
      // Skip if the user pressed Stop, quit, or the nightly rest began meanwhile.
      if (quitting || restState.resting || intentionallyStopped.has("nailie")) return;
      startWorker("nailie").catch((error) => mainWindow?.webContents.send("mapping:error", error.message));
    }, WORKER_STAGGER_MS);
  }
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("before-quit", (event) => {
  quitting = true;
  const running = [...workers.keys()];
  if (!quitAlertHandled && running.length) {
    // Hold the quit (at most 10 s) so the "bot stopped" email can go out first.
    quitAlertHandled = true;
    event.preventDefault();
    const alert = sendStopAlert(running, "Bot Manager đã bị đóng; bot ngừng đồng bộ cho đến khi mở lại.", { force: true }).catch(() => false);
    Promise.race([alert, new Promise((resolve) => setTimeout(resolve, 10_000))]).finally(() => {
      for (const name of [...workers.keys()]) stopWorker(name);
      clearAliveMarker();
      app.quit();
    });
    return;
  }
  for (const name of [...workers.keys()]) stopWorker(name);
  clearAliveMarker();
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

