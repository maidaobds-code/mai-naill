import { isAdminRequest, isOwnerRequest } from "../../../lib/serverAuth";
import { readKv, writeKv } from "../../../lib/kvStore.js";

const SETTINGS_KEY = "nail-japan-settings";

export async function GET(request) {
  const publicBooking = new URL(request.url).searchParams.get("public") === "1";
  if (!isAdminRequest(request) && !isOwnerRequest(request) && !publicBooking) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    const value = (await readKv(SETTINGS_KEY)) || null;
    const safeValue = publicBooking && value ? Object.fromEntries(["salonName","branch","address","logoUrl","phone","openTime","closeTime","bookingNotice","bookingNoticeVi","bookingNoticeJa","bookingNoticeEn","bookingNoticeZh","bookingNoticeKo","about","aboutVi","aboutJa","aboutEn","aboutZh","aboutKo","closedPeriods","staffClosedPeriods","cancellationHours","qrEnabled","qrImageUrl"].filter((key) => key in value).map((key) => [key, value[key]])) : value;
    return Response.json({ ok: true, value: safeValue }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return Response.json({ ok: false, message: error.message, value: null }, { status: 500 });
  }
}

export async function POST(request) {
  if (!isAdminRequest(request) && !isOwnerRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || Array.isArray(body) || typeof body !== "object") return Response.json({ ok: false, message: "Invalid settings" }, { status: 400 });
  try {
    await writeKv(SETTINGS_KEY, body);
    return Response.json({ ok: true, value: body });
  } catch (error) {
    return Response.json({ ok: false, message: error.message }, { status: 500 });
  }
}

