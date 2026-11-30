import { safeEqual } from "./serverAuth.js";

export function isAutomationRequest(request) {
  const header = request.headers.get("authorization") || "";
  return [process.env.BOOKING_SYNC_SECRET, process.env.CRON_SECRET]
    .filter((secret) => typeof secret === "string" && secret.length > 0)
    .some((secret) => safeEqual(header, `Bearer ${secret}`));
}
