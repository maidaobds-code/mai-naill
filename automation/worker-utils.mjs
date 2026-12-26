export function dateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export async function waitBeforeOperation(log = () => {}) {
  const delay = 1000 + Math.floor(Math.random() * 1001);
  log("waiting before operation", `${delay}ms`);
  await new Promise((resolve) => setTimeout(resolve, delay));
}

export async function currentLoginCredentials(platform, fallback = {}) {
  const base = String(process.env.MAINAILL_URL || "").replace(/\/$/, "");
  const secret = process.env.BOOKING_SYNC_SECRET;
  if (!base || !secret) return fallback;
  try {
    const response = await fetch(`${base}/api/automation-config`, { headers: { authorization: `Bearer ${secret}` }, cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return fallback;
    const result = await response.json();
    const saved = result.credentials?.[platform];
    return saved?.username && saved?.password ? saved : fallback;
  } catch { return fallback; }
}

export function cancelledAfterCompleteSweep(scannedDates) {
  const active = new Set();
  const removed = new Set();
  for (const observation of scannedDates.values()) {
    for (const id of observation.activeIds || []) active.add(String(id));
    for (const id of observation.removedIds || []) removed.add(String(id));
  }
  return [...removed].filter((id) => !active.has(id));
}

export function japanDateKey(at = Date.now(), offsetDays = 0) {
  return new Date(at + 9 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

// One date per poll keeps navigation spaced out. The next seven dates are
// staggered through each ten-minute window; later dates are spread over a day.
// `firstOffset: 1` leaves today out, for callers that scan today every cycle.
// When polls are sparse, the most overdue date goes first so that no date is
// starved by dates that become due more often.
export function createTieredScanPlanner({ now = Date.now(), horizonDays = 31, firstOffset = 0 } = {}) {
  const intervals = Array.from({ length: horizonDays }, (_, offset) => offset === 0 ? 3 * 60_000 : offset <= 7 ? 10 * 60_000 : 24 * 60 * 60_000);
  const distantDays = Math.max(1, horizonDays - 8);
  const due = intervals.map((_, offset) => offset < firstOffset ? Infinity : now + (offset === 0 ? 0 : offset <= 7 ? (offset - 1) * 10 * 60_000 / 7 : (offset - 8) * 24 * 60 * 60_000 / distantDays));
  return {
    next(at = Date.now()) {
      let offset = -1;
      for (let index = 0; index < due.length; index += 1) {
        if (due[index] <= at && (offset < 0 || due[index] < due[offset])) offset = index;
      }
      if (offset < 0) return null;
      return { date: japanDateKey(at, offset), offset };
    },
    complete(plan, at = Date.now()) {
      due[plan.offset] = at + intervals[plan.offset];
    },
  };
}

// Interleave nearby dates with one distant date every interval; never catch up
// missed intervals in a burst after sleep or a long-running sync task.
export function createScheduleScanPlanner({ nearDays = 31, horizonDays = 93, distantIntervalMs = 600_000, now = Date.now() } = {}) {
  nearDays = Math.max(1, Math.floor(Number(nearDays) || 31));
  horizonDays = Math.max(nearDays, Math.floor(Number(horizonDays) || 93));
  distantIntervalMs = Math.max(60_000, Number(distantIntervalMs) || 600_000);
  let nearOffset = 0;
  let distantOffset = nearDays;
  let lastDistantAt = now;
  return {
    next(at = Date.now()) {
      const distant = horizonDays > nearDays && at - lastDistantAt >= distantIntervalMs;
      const offset = distant ? distantOffset : nearOffset;
      const date = new Date(at + 9 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
      return { date, offset, kind: distant ? "distant" : "near" };
    },
    complete(plan, at = Date.now()) {
      if (plan.kind === "distant") {
        distantOffset = plan.offset + 1 < horizonDays ? plan.offset + 1 : nearDays;
        lastDistantAt = at;
      } else {
        nearOffset = (plan.offset + 1) % nearDays;
      }
    },
  };
}
