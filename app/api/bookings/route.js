import { appointmentConfirmationEmail } from "../../../lib/appointmentEmail.js";
import { autoAssignBooking } from "../../../lib/autoAssignment.js";
import { salonCapacityState } from "../../../lib/salonCapacity.js";
import { createBookingAssignmentToken, createBookingCancellationToken, createBookingChangeToken } from "../../../lib/bookingAssignmentToken.js";
import { overallSyncStatus, providerSyncState, syncTaskId } from "../../../lib/bookingSync.js";
import { managementEmails, sendEmail } from "../../../lib/serverEmail.js";
import { isSalonMemberRequest, safeEqual } from "../../../lib/serverAuth.js";
import { cleanText, isStrongToken, requestTokens } from "../../../lib/publicAccess.js";
import { salonSettings, serviceCatalog, staffCatalog } from "../../../lib/serverEmail.js";
import { nailieCapacityTask } from "../../../lib/salonCapacity.js";
import { escapeHtml, publicOrigin } from "../../../lib/webText.js";
import { sameDailyCustomer } from "../../../lib/bookingDailyLimit.js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const OWNER_ID = String(process.env.CATALOG_OWNER_ID || "00000000-0000-0000-0000-000000000001").trim().replace(/^['\"]|['\"]$/g, "");
const BOOKINGS_KEY = "nail-japan-bookings";
const TOKEN_HEADER = "x-booking-tokens";
const PUBLIC_FIELDS = ["id", "date", "day", "start", "end", "staff", "staffId", "status", "assignmentStatus", "deletedAt", "source"];
const CUSTOMER_FIELDS = ["id", "day", "date", "language", "customerAccountId", "start", "end", "customer", "phone", "email", "marketingConsent", "service", "staff", "staffId", "staffDisplayName", "designationFee", "requestedStaff", "requestedStaffId", "origin", "price", "commissionRule", "accessToken"];

function cronRequest(request) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`));
}

function ownsBooking(booking, tokens) {
  return Boolean(booking?.accessToken && [...tokens].some((token) => safeEqual(token, booking.accessToken)));
}

// Anonymous visitors only need busy slots to render availability. Customer
// details are returned only for bookings whose access token the browser holds.
function publicBookings(list, tokens) {
  return list.map((booking) => {
    if (ownsBooking(booking, tokens)) {
      const { pendingSyncActions, providerSync, ...own } = booking;
      return own;
    }
    return Object.fromEntries(PUBLIC_FIELDS.filter((key) => key in booking).map((key) => [key, booking[key]]));
  });
}

function validTime(value) { return typeof value === "string" && /^\d{2}:\d{2}$/.test(value); }
function validDate(value) { return typeof value === "string" && /^\d{4}[-/]\d{2}[-/]\d{2}$/.test(value); }

function customerBooking(raw, staff) {
  if (!raw?.id || !/^[A-Za-z0-9_-]{1,80}$/.test(String(raw.id)) || !isStrongToken(raw.accessToken) || !validDate(raw.date) || !validTime(raw.start) || !validTime(raw.end) || minutes(raw.start) >= minutes(raw.end)) return null;
  const clean = Object.fromEntries(CUSTOMER_FIELDS.filter((key) => key in raw).map((key) => [key, typeof raw[key] === "string" ? cleanText(raw[key], key === "service" ? 500 : 200) : raw[key]]));
  const member = raw.staffId ? staff.find((item) => String(item.id) === String(raw.staffId)) : null;
  if (raw.staffId && !member) return null;
  return {
    ...clean,
    id: String(raw.id),
    price: Math.max(0, Number(raw.price) || 0),
    designationFee: Math.max(0, Number(raw.designationFee) || 0),
    marketingConsent: Boolean(raw.marketingConsent),
    staff: member ? member.name : "Chưa phân công",
    staffId: member ? member.id : "",
    staffEmail: member?.email || "",
    source: "direct",
    status: "CONFIRMED",
    draft: false,
    assignmentStatus: member ? "ASSIGNED" : "PENDING_ASSIGNMENT",
    approvalStatus: "PENDING_OWNER_CONFIRMATION",
  };
}

async function supabaseRest(path, options = {}) {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error("Supabase server configuration is missing");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...options, cache: "no-store", headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json", ...(options.headers || {}) } });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(JSON.stringify(data));
  return data;
}

function isPendingAssignment(booking) {
  return booking?.assignmentStatus === "PENDING_ASSIGNMENT" || (!booking?.staffId && ["", "Chưa phân công", "指名なし", "No preference"].includes(String(booking?.staff || "")));
}

function minutes(value) { const [hour, minute] = String(value || "").split(":").map(Number); return hour * 60 + minute; }
function overlaps(left, right) { return left.date && left.date === right.date && minutes(left.start) < minutes(right.end) && minutes(left.end) > minutes(right.start); }
function sameSlot(left, right) {
  const leftStaff = String(left?.staffId || left?.staff || "").trim().toLowerCase();
  const rightStaff = String(right?.staffId || right?.staff || "").trim().toLowerCase();
  return Boolean(left?.date && leftStaff && left.date === right?.date && left.start === right?.start && left.end === right?.end && leftStaff === rightStaff);
}

function normalizedCustomer(value) {
  return String(value || "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

// A booking created from another source can arrive with a new ID even though
// it is the same customer's appointment already stored for another staff
// member. Treat that as an idempotent duplicate so it cannot trigger another
// assignment email or another external sync task.
function sameCustomerTime(left, right) {
  const customer = normalizedCustomer(left?.customer);
  return Boolean(customer && customer === normalizedCustomer(right?.customer)
    && left?.date && left.date === right?.date
    && left.start === right.start && left.end === right.end);
}

function normalizeId(booking) {
  return booking?.id === undefined || booking?.id === null ? booking : { ...booking, id: String(booking.id) };
}

function mainaillSyncMetadata(booking, previous) {
  const source = String(booking?.source || "direct").toLowerCase();
  if (source === "nailie" && previous?.assignmentStatus === "PENDING_ASSIGNMENT" && (booking.staffId || booking.staff)) {
    const providerSync = providerSyncState(previous);
    providerSync.hotpepper = { ...providerSync.hotpepper, status: "pending", error: "" };
    providerSync.nailie = { ...providerSync.nailie, status: "pending", error: "" };
    return { ...booking, source, assignmentStatus: "ASSIGNED", approvalStatus: "OWNER_CONFIRMED", assignedAt: new Date().toISOString(), providerSync, syncStatus: overallSyncStatus(providerSync), updatedAt: new Date().toISOString() };
  }
  if (!["direct", "nailie"].includes(source)) return booking;
  const changed = !previous || ["date", "start", "end", "staffId", "staff", "status"].some((field) => String(previous?.[field] || "") !== String(booking?.[field] || ""));
  if (!changed) return booking;
  const providerSync = providerSyncState(previous || booking);
  for (const provider of ["hotpepper", "nailie"]) providerSync[provider] = { ...providerSync[provider], status: "pending", error: "" };
  return { ...booking, source, providerSync, syncStatus: overallSyncStatus(providerSync), updatedAt: new Date().toISOString() };
}

function compactBookings(list) {
  const byId = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    const booking = normalizeId(raw);
    if (!booking?.id) continue;
    const previous = byId.get(booking.id);
    // A tombstone is immutable and must win over every live duplicate. This
    // also repairs old rows where numeric and string IDs were stored together.
    if (!previous || booking.deletedAt || !previous.deletedAt) byId.set(booking.id, previous?.deletedAt && !booking.deletedAt ? previous : booking);
  }
  const byFingerprint = new Map();
  for (const booking of byId.values()) {
    const source = String(booking.source || "direct").toLowerCase();
    const external = String(booking.externalBookingId || "").trim();
    const staff = String(booking.staffId || booking.staff || "").trim().toLowerCase();
    const fingerprint = external
      ? `${source}|external|${external}`
      : `${source}|slot|${booking.date || ""}|${booking.start || ""}|${booking.end || ""}|${staff}|${String(booking.customer || "").trim().toLowerCase()}|${String(booking.service || "").trim().toLowerCase()}`;
    const previous = byFingerprint.get(fingerprint);
    if (!previous || booking.deletedAt || !previous.deletedAt) byFingerprint.set(fingerprint, previous?.deletedAt && !booking.deletedAt ? previous : booking);
  }
  return [...byFingerprint.values()];
}

async function notifyManagementForAssignment(request, booking) {
  const recipients = await managementEmails();
  if (!recipients.length) return { ok: false, skipped: true, reason: "No owner or manager email is configured" };
  const token = createBookingAssignmentToken(booking.id);
  const assignUrl = `${publicOrigin(request)}/assign-booking?token=${encodeURIComponent(token)}`;
  const pending = isPendingAssignment(booking);
  const heading = pending ? "Lịch hẹn mới chưa chọn nhân viên" : "Lịch hẹn mới cần kiểm tra nhân viên";
  const action = pending ? "Chọn nhân viên" : "Chọn / đổi nhân viên";
  const subject = `Mai Beauty Salon · ${pending ? "Cần chọn nhân viên" : "Kiểm tra nhân viên"} · ${booking.customer || "Khách hàng"}`;
  const text = `${heading}.\nKhách: ${booking.customer}\nNgày: ${booking.date}\nGiờ: ${booking.start} - ${booking.end}\nDịch vụ: ${booking.service}\nNhân viên hiện tại: ${booking.staff || "Chưa phân công"}\n${action}: ${assignUrl}`;
  const html = `<div style="margin:0;background:#fff7fb;padding:28px 14px;font-family:Arial,sans-serif;color:#332936"><div style="max-width:600px;margin:auto;background:#fff;border:1px solid #f0dce8;border-radius:20px;overflow:hidden"><div style="padding:20px 26px;background:#f6d8ec;font-weight:700">MAI BEAUTY SALON</div><div style="padding:28px"><h1 style="font-size:22px">${heading}</h1><p><strong>Khách:</strong> ${escapeHtml(booking.customer)}</p><p><strong>Ngày:</strong> ${escapeHtml(booking.date)}</p><p><strong>Giờ:</strong> ${escapeHtml(booking.start)} - ${escapeHtml(booking.end)}</p><p><strong>Dịch vụ:</strong> ${escapeHtml(booking.service)}</p><p><strong>Nhân viên hiện tại:</strong> ${escapeHtml(booking.staff || "Chưa phân công")}</p><p style="margin:26px 0"><a href="${escapeHtml(assignUrl)}" style="display:inline-block;padding:13px 22px;border-radius:999px;background:#a93670;color:#fff;text-decoration:none;font-weight:700">${action}</a></p><small>Liên kết có hiệu lực trong 48 giờ.</small></div></div></div>`;
  return sendEmail({ to: recipients, subject, text, html });
}

export async function GET(request) {
  try {
    const rows = await supabaseRest(`app_kv?owner_id=eq.${OWNER_ID}&key=eq.${BOOKINGS_KEY}&select=value&limit=1`);
    const rawValue = Array.isArray(rows?.[0]?.value) ? rows[0].value : [];
    const value = compactBookings(rawValue);
    if (value.length !== rawValue.length) {
      await supabaseRest("app_kv?on_conflict=owner_id,key", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify([{ owner_id: OWNER_ID, key: BOOKINGS_KEY, value, updated_at: new Date().toISOString() }]) });
    }
    const visible = isSalonMemberRequest(request) || cronRequest(request) ? value : publicBookings(value, requestTokens(request, TOKEN_HEADER));
    return Response.json({ ok: true, value: visible }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch { return Response.json({ ok: false, value: [], message: "Không thể đọc lịch hẹn." }, { status: 500 }); }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  if (Array.isArray(body.emailMarkers)) {
    if (!cronRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
    try {
      const rows = await supabaseRest(`app_kv?owner_id=eq.${OWNER_ID}&key=eq.${BOOKINGS_KEY}&select=value&limit=1`);
      const markers = new Map(body.emailMarkers.filter((item) => item?.id).map((item) => [String(item.id), item]));
      const value = compactBookings(rows?.[0]?.value).map((booking) => {
        const marker = markers.get(String(booking.id));
        if (!marker) return booking;
        return { ...booking, ...(marker.reminderSentAt && !booking.reminderSentAt ? { reminderSentAt: marker.reminderSentAt } : {}), ...(marker.thankYouSentAt && !booking.thankYouSentAt ? { thankYouSentAt: marker.thankYouSentAt } : {}) };
      });
      await supabaseRest("app_kv?on_conflict=owner_id,key", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify([{ owner_id: OWNER_ID, key: BOOKINGS_KEY, value, updated_at: new Date().toISOString() }]) });
      return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    } catch { return Response.json({ ok: false, message: "Không lưu được trạng thái email." }, { status: 500 }); }
  }
  if (!Array.isArray(body.bookings)) return Response.json({ ok: false, message: "Invalid bookings" }, { status: 400 });
  const member = isSalonMemberRequest(request);
  try {
    const currentRows = await supabaseRest(`app_kv?owner_id=eq.${OWNER_ID}&key=eq.${BOOKINGS_KEY}&select=value&limit=1`);
    const current = compactBookings(currentRows?.[0]?.value);
    const [staff, settings, services] = await Promise.all([staffCatalog(), salonSettings(), serviceCatalog()]);
    let submittedRaw;
    if (member) {
      // Never let a stale staff client drop a customer's access token.
      submittedRaw = compactBookings(body.bookings).map((item) => {
        const previous = current.find((saved) => saved.id === item.id);
        return previous?.accessToken && !item.accessToken ? { ...item, accessToken: previous.accessToken } : item;
      });
    } else {
      // Anonymous customers may only create new online bookings. They cannot
      // edit, delete, restore or re-route existing bookings.
      if (body.bookings.length > 3) return Response.json({ ok: false, message: "Invalid bookings" }, { status: 400 });
      submittedRaw = [];
      for (const raw of body.bookings) {
        if (current.some((saved) => String(saved.id) === String(raw?.id))) return Response.json({ ok: false, message: "Không có quyền sửa lịch hẹn này." }, { status: 403 });
        const booking = customerBooking(raw, staff);
        if (!booking) return Response.json({ ok: false, message: "Dữ liệu lịch hẹn không hợp lệ." }, { status: 400 });
        submittedRaw.push(booking);
      }
    }
    const requestTokenSet = requestTokens(request, TOKEN_HEADER);
    for (const item of submittedRaw) if (!member && item.accessToken) requestTokenSet.add(item.accessToken);
    // Customer bookings are limited by account, email or phone for the whole
    // day. Cancelled and deleted rows still count, so cancellation cannot be
    // used to immediately place a second online reservation.
    if (!member) {
      const newDirect = submittedRaw.filter((item) => !current.some((saved) => saved.id === item.id) && String(item.source || "direct").toLowerCase() === "direct" && !item.deletedAt);
      const seen = [...current];
      for (const item of newDirect) {
        if (seen.some((saved) => sameDailyCustomer(saved, item))) {
          return Response.json({ ok: false, message: "Mỗi tài khoản, số điện thoại hoặc email chỉ được đặt một lịch trong ngày, kể cả khi lịch trước đã hủy. Vui lòng liên hệ chủ quán để thay đổi lịch." }, { status: 409 });
        }
        seen.push(item);
      }
    }
    const assignmentPool = [...current.filter(item=>!submittedRaw.some(value=>value.id===item.id)), ...submittedRaw];
    const rawSubmitted = submittedRaw.map(booking=>{
      const previous=current.find(item=>item.id===booking.id);
      const next=(!previous && isPendingAssignment(booking)) ? autoAssignBooking(booking,assignmentPool,staff,settings,services) : booking;
      const position=assignmentPool.findIndex(item=>item.id===next.id); if(position>=0)assignmentPool[position]=next;else assignmentPool.push(next); return !previous && next.assignmentStatus === "ASSIGNED" ? {...next,approvalStatus:"AUTO_ASSIGNED"} : next;
    });
    const submitted = rawSubmitted.map((booking) => {
      const previous = current.find((item) => item.id === booking.id);
      const withBookedAt = !previous && String(booking.source || "direct").toLowerCase() === "direct" ? { ...booking, bookedAt: new Date().toISOString() } : booking;
      return mainaillSyncMetadata(withBookedAt, previous);
    });
    const currentIds = new Set(current.map((item) => item.id));
    const incomingIds = new Set(submitted.map((item) => item.id));
    const protectedBookings = submitted.map((item) => {
      const previous = current.find((value) => value.id === item.id);
      return previous?.deletedAt && !item?.restoreDeleted ? previous : item;
    });
    const duplicateIds = new Set();
    for (const item of protectedBookings) {
      if (item.deletedAt || currentIds.has(item.id)) continue;
      const duplicate = current.find((existing) => !existing.deletedAt
        && !["cancelled", "completed"].includes(String(existing.status).toLowerCase())
        && sameCustomerTime(existing, item));
      if (duplicate) duplicateIds.add(item.id);
    }
    const deduplicatedProtectedBookings = protectedBookings.filter((item) => !duplicateIds.has(item.id));
    const submittedTombstones = deduplicatedProtectedBookings.filter((item) => item.deletedAt);
    const currentAfterRelatedDeletes = current.map((item) => {
      const matchingDeletion = submittedTombstones.find((deleted) => deleted.id === item.id || sameSlot(deleted, item));
      return matchingDeletion && !item.deletedAt ? { ...item, deletedAt: matchingDeletion.deletedAt } : item;
    });
    const incoming = deduplicatedProtectedBookings.filter((item) => item && !item.deletedAt && !["cancelled", "completed"].includes(String(item.status).toLowerCase()));
    const allForConflict = [...currentAfterRelatedDeletes.filter((item) => !item.deletedAt && !incomingIds.has(item.id)), ...incoming];
    for (const booking of incoming) {
      const previous = current.find(item=>item.id===booking.id);
      if((booking.staffId||booking.staff) && (!previous || !sameSlot(previous,booking))) {
        const available=salonCapacityState(booking,allForConflict.filter(item=>item.id!==booking.id),staff,settings,services);
        if(!available.availableStaff.some(member=>String(member.id)===String(booking.staffId)||member.name===booking.staff)) return Response.json({ok:false,message:"Nhân viên đang nghỉ, bận hoặc không phục vụ dịch vụ này."},{status:409});
      }
      const conflict = allForConflict.find((item) => item.id !== booking.id && item.date === booking.date && item.staff && booking.staff && item.staff === booking.staff && overlaps(item, booking));
      if (conflict) return Response.json({ ok: false, message: `Khung giờ ${booking.start}-${booking.end} của ${booking.staff} đã có lịch khác.` }, { status: 409 });
    }
    const merged = compactBookings([...deduplicatedProtectedBookings, ...currentAfterRelatedDeletes.filter((item) => item.id && !incomingIds.has(item.id))]);
    const syncTasks = deduplicatedProtectedBookings.filter((booking) => !booking.deletedAt).flatMap((booking) => {
      const previous = current.find((item) => item.id === booking.id);
      const source = String(booking.source || "direct").toLowerCase();
      const newlyAssignedNailie = source === "nailie" && previous?.assignmentStatus === "PENDING_ASSIGNMENT" && booking.assignmentStatus === "ASSIGNED";
      const slotChanged = !previous || !sameSlot(previous, booking) || previous.status !== booking.status;
      if (!["direct", "nailie", "hotpepper"].includes(source) || booking.assignmentStatus === "PENDING_ASSIGNMENT" || !slotChanged) return [];
      const changedSlot = previous && !sameSlot(previous, booking);
      const previousMatch = changedSlot ? { date: previous.date, start: previous.start, end: previous.end, staffId: previous.staffId || "", staff: previous.staff || "" } : null;
      const tasks = [{ target: "hotpepper", action: newlyAssignedNailie ? "block" : previous ? "update" : "block", bookingId: booking.id, destination: { date: booking.date, start: booking.start, end: booking.end, staffId: booking.staffId, staff: booking.staff }, ...(previousMatch ? { previousMatch } : {}) }];
      if (previousMatch) tasks.push(nailieCapacityTask(previousMatch, merged, staff, settings, booking.id, services));
      tasks.push(nailieCapacityTask(booking, merged, staff, settings, booking.id, services));
      return tasks;
    });
    const settleUntil = new Date(Date.now() + 60_000).toISOString();
    const identifiedSyncTasks = syncTasks.map((task) => ({ ...task, taskId: syncTaskId(task), ...(task.target === "nailie" ? { notBefore: settleUntil } : {}) }));
    const tasksByBooking = new Map(identifiedSyncTasks.map((task) => [String(task.bookingId), []]));
    for (const task of identifiedSyncTasks) tasksByBooking.get(String(task.bookingId))?.push(task);
    const mergedWithTasks = merged.map((booking) => {
      if(!tasksByBooking.has(String(booking.id)))return booking;
      const previous=current.find(item=>item.id===booking.id);
      const incomingTasks = tasksByBooking.get(String(booking.id));
      const pending = previous?.pendingSyncActions || [];
      const isNailieCapacity = (task) => task.target === "nailie" && ["capacity_block", "capacity_unblock"].includes(task.action);
      const nativeMove = String(booking.source || "").toLowerCase() === "hotpepper"
        ? incomingTasks.find((task) => task.target === "hotpepper" && task.action === "update" && task.previousMatch)
        : null;
      if (nativeMove) {
        // The schedule on HOT has not changed while earlier moves are queued.
        // Collapse successive drags into one move from the first HOT position.
        const original = pending.find((task) => task.target === "hotpepper" && task.action === "update" && task.previousMatch)?.previousMatch || nativeMove.previousMatch;
        const unchangedOnHot = sameSlot(original, booking);
      const moveSlots = [original, nativeMove.destination, booking, ...pending.map((task) => task.destination || task.match)].filter(Boolean);
      const sameTime = (left, right) => String(left?.date || "") === String(right?.date || "")
        && String(left?.start || "") === String(right?.start || "")
        && String(left?.end || "") === String(right?.end || "");
      const isMoveCapacityTask = (task) => task.target === "nailie"
        && ["capacity_block", "capacity_unblock"].includes(task.action)
        && moveSlots.some((slot) => sameTime(task.match, slot));
      const otherTasks = [...pending, ...incomingTasks].filter((task) => {
        if (task.target === "hotpepper" && task.action === "update") return false;
        if (isNailieCapacity(task) && pending.includes(task)) return false;
        // A drag followed by an immediate undo cancels its paired capacity
        // updates too; no external provider should receive either half.
        if (unchangedOnHot && isMoveCapacityTask(task)) return false;
        return true;
      });
        const finalMove = unchangedOnHot ? [] : [{ ...nativeMove, previousMatch: original, taskId: syncTaskId({ ...nativeMove, previousMatch: original }) }];
        const providerSync = providerSyncState(booking);
        if (unchangedOnHot) providerSync.hotpepper = { ...providerSync.hotpepper, status: "synced", error: "" };
        return { ...booking, providerSync, syncStatus: overallSyncStatus(providerSync), pendingSyncActions: [...new Map([...otherTasks, ...finalMove].map((task) => [task.taskId || syncTaskId(task), task])).values()] };
      }
      // Recalculate capacity from the final slot after the quiet period.
      // Earlier capacity commands for the same booking are superseded by this edit.
      const actions=[...pending.filter((task) => !isNailieCapacity(task)),...incomingTasks];
      return {...booking,pendingSyncActions:[...new Map(actions.map(task=>[task.taskId||syncTaskId(task),task])).values()]};
    });
    const rows = await supabaseRest("app_kv?on_conflict=owner_id,key", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify([{ owner_id: OWNER_ID, key: BOOKINGS_KEY, value: mergedWithTasks, updated_at: new Date().toISOString() }]) });
    const newOnlineBookings = deduplicatedProtectedBookings.filter((booking) => booking.id && !booking.deletedAt && !currentIds.has(booking.id) && String(booking.source || "").toLowerCase() === "direct");
    const notifications = await Promise.all(newOnlineBookings.filter(isPendingAssignment).map((booking) => notifyManagementForAssignment(request, booking).catch((error) => ({ ok: false, reason: error.message }))));
    const customerNotifications=await Promise.all(newOnlineBookings.filter(booking=>booking.assignmentStatus === "ASSIGNED" && booking.email).map(async booking=>{
      try {
        const origin=publicOrigin(request);const token=createBookingChangeToken(booking.id);const cancel=createBookingCancellationToken(booking.id);
        const confirmation=appointmentConfirmationEmail({booking,settings,language:booking.language||"en",bookingUrl:`${origin}/booking?appointment=${encodeURIComponent(booking.id)}`,changeUrl:`${origin}/assign-booking?token=${encodeURIComponent(token)}`,cancelUrl:`${origin}/cancel-booking?token=${encodeURIComponent(cancel)}`});
        return await sendEmail({to:booking.email,...confirmation});
      }catch(error){return {ok:false,reason:error.message};}
    }));
    const savedValue = rows?.[0]?.value || mergedWithTasks;
    if (!member) {
      const okOnly = (list) => list.map((item) => ({ ok: Boolean(item?.ok) }));
      return Response.json({ ok: true, value: publicBookings(compactBookings(savedValue), requestTokenSet), assignmentNotifications: okOnly(notifications), customerNotifications: okOnly(customerNotifications) });
    }
    return Response.json({ ok: true, value: savedValue, assignmentNotifications: notifications, customerNotifications, syncTasks: identifiedSyncTasks });
  } catch { return Response.json({ ok: false, message: "Không thể lưu lịch hẹn." }, { status: 500 }); }
}

export async function DELETE(request) {
  if (!isSalonMemberRequest(request)) return Response.json({ ok: false, message: "Phiên đăng nhập không có quyền xóa lịch." }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const id = String(body.id || "");
  if (!id) return Response.json({ ok: false, message: "Thiếu mã lịch hẹn." }, { status: 400 });
  try {
    const currentRows = await supabaseRest(`app_kv?owner_id=eq.${OWNER_ID}&key=eq.${BOOKINGS_KEY}&select=value&limit=1`);
    const current = compactBookings(currentRows?.[0]?.value);
    const target = current.find((item) => item.id === id);
    if (!target) return Response.json({ ok: false, message: "Lịch hẹn không còn tồn tại trên server." }, { status: 404 });
    const deletedAt = target.deletedAt || new Date().toISOString();
    const match = { date: target.date, start: target.start, end: target.end, staffId: target.staffId || "", staff: target.staff || "" };
    const source = String(target.source || "direct").toLowerCase();
    const syncProviders = source === "hotpepper" ? [] : ["hotpepper"];
    let next = current.map((item) => {
      if (item.id !== id && !sameSlot(item, target)) return item;
      return { ...item, status: "CANCELLED", assignmentStatus: "CANCELLED", cancelledAt: item.cancelledAt || deletedAt, deletedAt: item.deletedAt || deletedAt, deletedByOwner: true };
    });
    const [staff, settings, services] = await Promise.all([staffCatalog(), salonSettings(), serviceCatalog()]);
    const syncTasks = [
      ...syncProviders.map((provider) => ({ target: provider, action: "cancel", bookingId: target.id, externalBookingId: target.providerSync?.[provider]?.externalBookingId || "", match })),
      nailieCapacityTask(match, next, staff, settings, target.id, services),
    ].map((task) => ({ ...task, taskId: syncTaskId(task) }));
    next = next.map((item) => {
      if (item.id !== id && !sameSlot(item, target)) return item;
      const providerSync = providerSyncState(item);
      for (const provider of new Set(syncTasks.map((task) => task.target))) providerSync[provider] = { ...providerSync[provider], status: "pending", error: "" };
      return { ...item, status: "CANCELLED", assignmentStatus: "CANCELLED", cancelledAt: item.cancelledAt || deletedAt, deletedAt: item.deletedAt || deletedAt, deletedByOwner: true, providerSync, syncStatus: overallSyncStatus(providerSync), pendingSyncActions: syncTasks };
    });
    const rows = await supabaseRest("app_kv?on_conflict=owner_id,key", {
      method: "POST",
      headers: { prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([{ owner_id: OWNER_ID, key: BOOKINGS_KEY, value: next, updated_at: new Date().toISOString() }]),
    });
    const saved = compactBookings(rows?.[0]?.value || next);
    const deleted = saved.find((item) => item.id === id);
    if (!deleted?.deletedAt) throw new Error("Supabase did not persist the booking tombstone");
    return Response.json({ ok: true, value: saved, deletedId: id, deletedAt: deleted.deletedAt, syncTasks }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    return Response.json({ ok: false, message: error.message || "Không thể xóa lịch hẹn trên Supabase." }, { status: 500 });
  }
}
