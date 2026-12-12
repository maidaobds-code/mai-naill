// Daily rest window for the bots: they stop at a random minute between
// 23:00 and 24:00 and start again at a random minute between 07:00 and 08:00
// (local time of the Windows PC). Pure functions so they can be tested.

function randomMinute(random = Math.random) {
  return Math.min(59, Math.floor(random() * 60));
}

// A "night" is keyed by the evening it starts on. Before noon we are still in
// the night that started yesterday evening.
function nightKey(now) {
  const base = new Date(now);
  if (base.getHours() < 12) base.setDate(base.getDate() - 1);
  base.setHours(0, 0, 0, 0);
  return { key: `${base.getFullYear()}-${base.getMonth() + 1}-${base.getDate()}`, base };
}

function planNight(now = new Date(), previous = null, random = Math.random) {
  const { key, base } = nightKey(now);
  if (previous?.key === key) return previous;
  const stopAt = new Date(base);
  stopAt.setHours(23, randomMinute(random), 0, 0);
  const wakeAt = new Date(base);
  wakeAt.setDate(wakeAt.getDate() + 1);
  wakeAt.setHours(7, randomMinute(random), 0, 0);
  return { key, stopAt, wakeAt };
}

function inRestWindow(plan, now = new Date()) {
  return now >= plan.stopAt && now < plan.wakeAt;
}

function clockLabel(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

module.exports = { planNight, inRestWindow, clockLabel };
