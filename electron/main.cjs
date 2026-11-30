const { app, BrowserWindow, ipcMain, shell, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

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
};

let mainWindow;
const workers = new Map();
const startingWorkers = new Set();
const restartTimers = new Map();
const intentionallyStopped = new Set();
let quitting = false;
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

function sendWorkerState() {
  mainWindow?.webContents.send("workers:state", Object.fromEntries(["nailie", "salonboard"].map((name) => [name, { running: Boolean(workers.get(name)), pid: workers.get(name)?.pid || null }])));
}

async function startWorker(name) {
  if (workers.has(name) || startingWorkers.has(name)) return;
  intentionallyStopped.delete(name);
  startingWorkers.add(name);
  try {
  await fetchAutomationConfig();
  const config = readConfig();
  const launcherLog = path.join(dataRoot(), "logs", `${name}-launcher.log`);
  const appendLauncherLog = (value) => {
    ensureDataFolders();
    rotateFile(launcherLog);
    fs.appendFileSync(launcherLog,`${new Date().toISOString()} ${String(value || "").trim()}\n`, "utf8");
  };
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
  child.stderr?.on("data", (value) => appendLauncherLog(value));
  child.once("exit", (code, signal) => {
    if (workers.get(name) === child) workers.delete(name);
    if (code === 3) {
      // Exit code 3 = the worker recycled a hung Chrome on purpose.
      appendLauncherLog("Worker recycled its Chrome; restarting with a fresh browser");
    } else if (code && code !== 0) {
      appendLauncherLog(`Worker exited with code ${code}${signal ? ` signal ${signal}` : ""}`);
      mainWindow?.webContents.send("mapping:error", `${name === "salonboard" ? "SALON BOARD / HOT PEPPER" : "Nailie"} dừng với mã lỗi ${code}. Hãy mở thư mục log để xem ${name}-launcher.log.`);
    }
    scheduleRestart();
    sendWorkerState();
  });
  child.once("error", (error) => {
    if (workers.get(name) === child) workers.delete(name);
    appendLauncherLog(error?.stack || error?.message || error);
    mainWindow?.webContents.send("mapping:error", `Không thể mở ${name}: ${error.message}`);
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
  sendWorkerState();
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
ipcMain.handle("workers:get", () => Object.fromEntries(["nailie", "salonboard"].map((name) => [name, { running: Boolean(workers.get(name)), pid: workers.get(name)?.pid || null }])));
ipcMain.handle("workers:start", async (_event, name) => { await startWorker(assertWorkerName(name)); return true; });
ipcMain.handle("workers:stop", (_event, name) => { stopWorker(assertWorkerName(name)); return true; });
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
  if (config.autoStartBot) {
    startWorker("salonboard").catch((error) => mainWindow?.webContents.send("mapping:error", error.message));
    startWorker("nailie").catch((error) => mainWindow?.webContents.send("mapping:error", error.message));
  }
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("before-quit", () => { quitting = true; for (const name of [...workers.keys()]) stopWorker(name); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

