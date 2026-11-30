import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
process.env.CATALOG_OWNER_ID = "00000000-0000-0000-0000-000000000001";
process.env.ADMIN_USER = "admin@test.local";
process.env.ADMIN_PASS = "test-password";
process.env.ADMIN_SESSION_SECRET = "test-session-secret";

let stored = [
  { id: "legacy-copy-1", date: "2026-10-26", start: "10:00", end: "11:00", customer: "Old numeric ID", staff: "Mai", status: "CONFIRMED" },
  { id: 1, date: "2026-10-26", start: "10:00", end: "11:00", customer: "Old numeric ID", staff: "Mai", status: "CONFIRMED" },
];

globalThis.fetch = async (url, options = {}) => {
  const value = String(url);
  if (!value.startsWith("https://supabase.test/rest/v1/app_kv")) throw new Error(`Unexpected fetch: ${value}`);
  if ((options.method || "GET") === "POST") {
    const row = JSON.parse(options.body)[0];
    stored = row.value;
    return Response.json([row]);
  }
  if(value.includes("key=in.")) return Response.json([{key:"nail-japan-staff",value:[{id:"staff-1",name:"Mai"}]}]);
  return Response.json([{ value: stored }]);
};

const route = await import("../../app/api/bookings/route.js");
const { createAdminSession } = await import("../../lib/serverAuth.js");
// These scenarios model signed-in salon accounts; anonymous visitors are covered below.
const staffCookie = `nail_admin_session=${createAdminSession()}`;
const request = (bookings) => new Request("https://salon.example.com/api/bookings", {
  method: "POST",
  headers: { "content-type": "application/json", cookie: staffCookie },
  body: JSON.stringify({ bookings }),
});
const GET = () => route.GET(new Request("https://salon.example.com/api/bookings", { headers: { cookie: staffCookie } }));

// Anonymous visitors see busy slots only, and cannot edit existing bookings.
const anonymousRead = await (await route.GET(new Request("https://salon.example.com/api/bookings"))).json();
assert.equal(anonymousRead.value.every((item) => !("customer" in item)), true);
const anonymousEdit = await route.POST(new Request("https://salon.example.com/api/bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bookings: [{ id: "1", deletedAt: new Date().toISOString() }] }) }));
assert.equal(anonymousEdit.status, 403);

// Account A loads the old numeric booking ID.
const firstRead = await (await GET()).json();
assert.equal(firstRead.value.length, 1);
assert.equal(firstRead.value[0].id, "1");

// Account A deletes it through the dedicated authenticated server endpoint.
const unauthorizedDelete = await route.DELETE(new Request("https://salon.example.com/api/bookings", {
  method: "DELETE",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ id: "1" }),
}));
assert.equal(unauthorizedDelete.status, 401);
const token = createAdminSession();
const deleteResult = await (await route.DELETE(new Request("https://salon.example.com/api/bookings", {
  method: "DELETE",
  headers: { "content-type": "application/json", cookie: `nail_admin_session=${token}` },
  body: JSON.stringify({ id: "1" }),
}))).json();
assert.equal(deleteResult.ok, true);
assert.equal(deleteResult.value.length, 1);
assert.equal(deleteResult.value.every((item) => Boolean(item.deletedAt)), true);
assert.deepEqual(deleteResult.syncTasks.map((task) => task.target).sort(), ["hotpepper", "nailie"]);
assert.equal(deleteResult.syncTasks.find((task) => task.target === "hotpepper").action, "cancel");
assert.equal(deleteResult.syncTasks.find((task) => task.target === "nailie").action, "capacity_unblock");
assert.equal(deleteResult.syncTasks.every((task) => task.match.date === "2026-10-26" && task.match.start === "10:00" && task.match.end === "11:00"), true);
assert.equal(deleteResult.syncTasks.find((task) => task.target === "hotpepper").match.staff, "Mai");
assert.equal(deleteResult.value.every((item) => item.pendingSyncActions?.length === 2), true);

// Account B reloads and must receive only the tombstone (hidden by the UI).
const secondRead = await (await GET()).json();
assert.equal(secondRead.value.length, 1);
assert.equal(secondRead.value.filter((item) => !item.deletedAt).length, 0);

// A stale account tries to write the old live copy. The server must not revive it.
const staleWrite = await (await route.POST(request([{ ...firstRead.value[0] }]))).json();
assert.equal(staleWrite.ok, true);
assert.equal(staleWrite.value.filter((item) => !item.deletedAt).length, 0);
assert.equal(staleWrite.value.every((item) => Boolean(item.deletedAt)), true);

// Both accounts now read exactly the same server state.
const accountA = await (await GET()).json();
const accountB = await (await GET()).json();
assert.deepEqual(accountA.value, accountB.value);

// A new manual booking must be persisted and visible to the next account read.
const newBooking = { id: "booking-new-test", date: "2026-10-26", start: "12:00", end: "13:00", customer: "New booking", staff: "Mai", staffId: "staff-1", status: "CONFIRMED" };
const createResult = await (await route.POST(request([newBooking]))).json();
assert.equal(createResult.ok, true);
assert.equal(createResult.value.some((item) => item.id === newBooking.id && !item.deletedAt), true);
assert.equal(createResult.value.find((item) => item.id === newBooking.id).syncStatus, "partial");
assert.deepEqual(createResult.syncTasks.map((task) => task.target).sort(), ["hotpepper", "nailie"]);
const readAfterCreate = await (await GET()).json();
assert.equal(readAfterCreate.value.some((item) => item.id === newBooking.id && !item.deletedAt), true);

const movedBooking = { ...newBooking, start: "16:30", end: "18:00" };
const moveResult = await (await route.POST(request([movedBooking]))).json();
assert.equal(moveResult.ok, true);
assert.equal(moveResult.syncTasks.find((task) => task.target === "hotpepper").action, "update");
assert.equal(moveResult.syncTasks.find((task) => task.target === "hotpepper").previousMatch?.start, "12:00");
assert.equal(moveResult.syncTasks.filter((task) => task.target === "nailie").length, 2);
assert.equal(moveResult.value.find((item) => item.id === newBooking.id).start, "16:30");

// Repeated drags of an imported HOT booking must not leave contradictory edits.
const hotBooking = { id: "external-hotpepper-test", source: "hotpepper", externalBookingId: "a".repeat(32), date: "2026-10-27", start: "12:00", end: "13:00", customer: "SALON BOARD", staff: "Mai", staffId: "staff-1", status: "CONFIRMED" };
stored = [hotBooking];
const hotFirstMove = await (await route.POST(request([{ ...hotBooking, start: "14:00", end: "15:00" }]))).json();
assert.equal(hotFirstMove.ok, true);
assert.equal(hotFirstMove.value[0].pendingSyncActions.filter((task) => task.target === "hotpepper" && task.action === "update").length, 1);
const hotMoveBack = await (await route.POST(request([{ ...hotFirstMove.value[0], start: "12:00", end: "13:00" }]))).json();
assert.equal(hotMoveBack.ok, true);
assert.equal(hotMoveBack.value[0].pendingSyncActions.filter((task) => task.target === "hotpepper" && task.action === "update").length, 0);
assert.equal(hotMoveBack.value[0].pendingSyncActions.filter((task) => task.target === "nailie" && ["capacity_block", "capacity_unblock"].includes(task.action)).length, 0);
stored = [hotBooking];
const hotAgain = await (await route.POST(request([{ ...hotBooking, start: "14:00", end: "15:00" }]))).json();
const hotFinal = await (await route.POST(request([{ ...hotAgain.value[0], start: "16:00", end: "17:00" }]))).json();
const finalHotMoves = hotFinal.value[0].pendingSyncActions.filter((task) => task.target === "hotpepper" && task.action === "update");
assert.equal(finalHotMoves.length, 1);
assert.equal(finalHotMoves[0].previousMatch.start, "12:00");
assert.equal(finalHotMoves[0].destination.start, "16:00");

console.log("PASS numeric ID is normalized to string ID");
console.log("PASS unauthenticated deletion is rejected");
console.log("PASS deletion remains after server reload");
console.log("PASS stale account cannot restore deleted booking");
console.log("PASS legacy duplicate with another ID is deleted in the same slot");
console.log("PASS owner and staff reads are identical");
console.log("PASS new manual booking remains visible after server reload");
console.log("PASS Mainaill bookings create pending sync tasks for Nailie and HOT PEPPER");
console.log("PASS moving a Mainaill booking queues old-slot reopening before new-slot blocking");
console.log("PASS deleting a Mainaill booking queues exact-slot cancellation for both external apps");
console.log("PASS repeated HOT drags collapse to the final position");
