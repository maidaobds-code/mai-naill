/**
 * Keeps the bot's Chrome healthy on a PC that runs 24/7.
 *
 * - Detects a hung Chrome (debug port dead or worker loop stalled) and kills
 *   ONLY the bot's own Chrome, identified by its --user-data-dir, so the next
 *   start gets a fresh browser instead of looping on a locked profile.
 * - Recycles Chrome once a night to release memory that builds up over days.
 * - Backs off on repeated errors instead of hammering the site.
 * - Rotates log files and clears browser caches (cookies/login are kept).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

// Flags that make a long-running, visible automation Chrome lighter and stop
// Windows/Chrome from throttling it when the window is behind other windows
// (a throttled tab is a common cause of waitForSelector timeouts).
export function lightweightChromeFlags() {
  return [
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-component-update",
    "--disable-sync",
    "--disable-default-apps",
    "--no-pings",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=Translate,MediaRouter,OptimizationHints,CalculateNativeWinOcclusion,AutofillServerCommunication",
    `--disk-cache-size=${50 * 1024 * 1024}`,
    "--renderer-process-limit=4",
  ];
}

export async function cdpAlive(port, timeoutMs = 5000) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok;
  } catch {
    return false;
  }
}

// A cold start on a busy PC (Windows maintenance, both bots starting) can take
// far longer than the usual few seconds.
export const CHROME_START_TIMEOUT_MS = 90_000;

/** Waits until Chrome answers on its debug port; false once `timeoutMs` has passed. */
export async function waitForCdp(port, { timeoutMs = CHROME_START_TIMEOUT_MS, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdpAlive(port, 2000)) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

/** Kills every chrome.exe started with this exact profile directory. */
export function killProfileChrome(profileDir, log = () => {}) {
  const target = path.resolve(profileDir);
  try {
    if (process.platform === "win32") {
      // The profile path is passed through an environment variable, never
      // interpolated into the command, so it cannot inject PowerShell.
      const script = [
        "$target = $env:BOT_PROFILE_DIR.TrimEnd('\\').ToLowerInvariant()",
        "$pattern = '--user-data-dir=' + [regex]::Escape($target) + '\\\\?(\\s|$)'",
        "$procs = @(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -and ($_.CommandLine.ToLowerInvariant().Replace('\"','') -match $pattern) })",
        "foreach ($p in $procs) { if ($p.CommandLine -notmatch '--type=') { & taskkill.exe /PID $p.ProcessId /T /F | Out-Null } }",
        "foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }",
        "($procs | Measure-Object).Count",
      ].join("; ");
      const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { env: { ...process.env, BOT_PROFILE_DIR: target }, encoding: "utf8", windowsHide: true, timeout: 30_000 });
      const killed = Number(String(result.stdout || "").trim().split(/\s+/).pop()) || 0;
      if (killed) log("Bot Chrome killed", `${killed} processes for ${path.basename(target)}`);
      return killed;
    }
    const result = spawnSync("pkill", ["-9", "-f", `--user-data-dir=${target}`], { timeout: 15_000 });
    return result.status === 0 ? 1 : 0;
  } catch (error) {
    log("Bot Chrome kill failed", error?.message || String(error));
    return 0;
  }
}

const CACHE_DIRS = [
  ["Default", "Cache"],
  ["Default", "Code Cache"],
  ["Default", "GPUCache"],
  ["Default", "DawnGraphiteCache"],
  ["Default", "DawnWebGPUCache"],
  ["Default", "Service Worker", "CacheStorage"],
  ["Default", "Service Worker", "ScriptCache"],
  ["GrShaderCache"],
  ["GraphiteDawnCache"],
  ["ShaderCache"],
  ["component_crx_cache"],
];

/** Removes disposable caches. Cookies, local storage and logins are untouched. Call only while Chrome is closed. */
export function clearProfileCaches(profileDir, log = () => {}) {
  let freed = 0;
  for (const parts of CACHE_DIRS) {
    const dir = path.join(profileDir, ...parts);
    try {
      if (!fs.existsSync(dir)) continue;
      freed += folderSize(dir);
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {}
  }
  if (freed > 10 * 1024 * 1024) log("Bot Chrome cache cleared", `${Math.round(freed / 1024 / 1024)} MB`);
  return freed;
}

function folderSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    try { total += entry.isDirectory() ? folderSize(full) : fs.statSync(full).size; } catch {}
  }
  return total;
}

/** Keeps at most `keep` old copies of a log file of `maxBytes` each. */
export function rotateLog(file, maxBytes = 5 * 1024 * 1024, keep = 3) {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < maxBytes) return;
    for (let index = keep; index >= 1; index -= 1) {
      const from = index === 1 ? file : `${file}.${index - 1}`;
      const to = `${file}.${index}`;
      if (!fs.existsSync(from)) continue;
      if (index === keep && fs.existsSync(to)) fs.rmSync(to, { force: true });
      fs.renameSync(from, to);
    }
  } catch {}
}

/**
 * Consecutive-failure tracker. Wait 1, 2, 4, 8 then 10 minutes between
 * attempts; after `recycleAfter` failures in a row the browser is recycled.
 */
export function createFailureBackoff({ recycleAfter = 4, maxDelayMs = 10 * 60_000 } = {}) {
  let failures = 0;
  return {
    success() { failures = 0; },
    failure() { failures += 1; return failures; },
    get failures() { return failures; },
    delay(pollMs) {
      if (!failures) return pollMs;
      return Math.min(maxDelayMs, Math.max(pollMs, 60_000 * 2 ** (failures - 1)));
    },
    shouldRecycle() { return failures >= recycleAfter; },
  };
}

/**
 * Calls `onStall` when `beat()` has not been called for `limitMs`. The worker
 * beats before every page operation, so a stall means Chrome/CDP is hung.
 */
export function startStallWatchdog({ limitMs = 15 * 60_000, onStall }) {
  let last = Date.now();
  let fired = false;
  const timer = setInterval(() => {
    if (!fired && Date.now() - last > limitMs) {
      fired = true;
      onStall(Date.now() - last);
    }
  }, 30_000);
  timer.unref?.();
  return { beat() { last = Date.now(); } };
}

/** True once per night (default 03:00–03:59 local time) after the worker has run at least 6 hours. */
export function nightlyRecycleDue(startedAt, { hour = Number(process.env.BOT_RECYCLE_HOUR ?? 3), minUptimeMs = 6 * 3_600_000, now = new Date() } = {}) {
  if (process.env.BOT_NIGHTLY_RECYCLE === "false" || !(hour >= 0 && hour <= 23)) return false;
  return now.getHours() === hour && now.getTime() - startedAt >= minUptimeMs;
}

/** Kills the bot's Chrome and exits; the Bot Manager restarts the worker with a fresh browser. */
export function recycleAndExit({ profileDir, log, reason, code = 3 }) {
  log("Bot Chrome recycle", reason);
  killProfileChrome(profileDir, log);
  setTimeout(() => process.exit(code), 1500);
}
