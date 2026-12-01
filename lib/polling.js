"use client";

// Every poll is a Vercel function invocation. Polls only run while the tab is
// visible, get a little jitter so many tabs don't hit the server together, and
// refresh once when the user comes back to a tab that has gone stale.
export function startVisiblePolling(task, intervalMs, { runNow = false } = {}) {
  if (typeof window === "undefined") return () => {};
  let timer = null;
  let lastRun = 0;
  let running = false;
  let stopped = false;

  async function run() {
    if (stopped || running || document.visibilityState === "hidden") return;
    running = true;
    lastRun = Date.now();
    try { await task(); } catch {} finally { running = false; }
  }

  function schedule() {
    window.clearTimeout(timer);
    if (stopped) return;
    const jitter = Math.round(intervalMs * 0.2 * Math.random());
    timer = window.setTimeout(async () => { await run(); schedule(); }, intervalMs + jitter);
  }

  function resume() {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - lastRun < Math.min(intervalMs, 15_000)) return;
    run();
    schedule();
  }

  document.addEventListener("visibilitychange", resume);
  window.addEventListener("focus", resume);
  if (runNow) run();
  schedule();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("focus", resume);
  };
}

export const PUBLIC_SETTINGS_URL = "/api/settings?public=1";

// Several components on one page read the same endpoint (e.g. public
// settings). Share one request and reuse the answer for a short time.
const shared = new Map();
export function fetchSharedJson(url, { maxAgeMs = 5_000, headers } = {}) {
  const key = `${url}|${headers ? JSON.stringify(headers) : ""}`;
  const hit = shared.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.promise;
  const promise = fetch(url, { cache: "no-store", credentials: "include", headers }).then(async (response) => {
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { shared.delete(key); const error = new Error(result.message || `HTTP ${response.status}`); error.status = response.status; throw error; }
    return result;
  }, (error) => { shared.delete(key); throw error; });
  shared.set(key, { at: Date.now(), promise });
  return promise;
}

export function forgetSharedJson(prefix) {
  for (const key of shared.keys()) if (key.startsWith(prefix)) shared.delete(key);
}
