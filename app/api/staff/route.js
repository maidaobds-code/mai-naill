import { isAdminRequest, isOwnerRequest, isStaffRequest } from "../../../lib/serverAuth.js";
import { legacySampleStaff } from "../../../lib/salonData.js";
import { readKv, writeKv } from "../../../lib/kvStore.js";

const KV = "nail-japan-staff";
const ACCOUNTS_KV = "nail-japan-accounts-v1";
const STAFF_COLORS = ["#7c3aed", "#ec4899", "#0ea5e9", "#10b981", "#f97316", "#06b6d4", "#e879f9", "#84cc16"];

function authorized(request) { return isAdminRequest(request) || isOwnerRequest(request) || isStaffRequest(request); }
function isLegacySample(value) { return Array.isArray(value) && value.length > 0 && value.every((member) => legacySampleStaff.some((sample) => String(member?.id) === String(sample.id) && member?.name === sample.name && member?.role === sample.role && member?.color === sample.color && member?.external?.hotpepper === sample.external.hotpepper && member?.external?.nailie === sample.external.nailie && member?.external?.minimo === sample.external.minimo)); }
function staffFromAccounts(accounts) {
  return (Array.isArray(accounts) ? accounts : []).filter((account) => ["owner", "manager", "staff"].includes(account?.role) && account?.name && !(account.id === "owner" && account.email === "owner@salon.local" && !account.passwordHash)).map((account, index) => ({
    id: String(account.id || `account-${index + 1}`).replace(/^staff-/, ""),
    name: account.staffName || account.name,
    displayName: account.staffName || account.name,
    role: account.role,
    email: account.email || "",
    phone: account.phone || "",
    status: "Working",
    color: STAFF_COLORS[index % STAFF_COLORS.length],
    external: {},
    bookingVisible: true,
    designationFee: 1100,
    bookingDescription: "",
    avatarUrl: account.avatarUrl || "",
    avatarFileName: "",
  }));
}

function accountMatchesStaff(account, staff) {
  const accountStaffId = String(account?.id || "").replace(/^staff-/, "");
  const accountEmail = String(account?.email || "").trim().toLowerCase();
  const accountName = String(account?.staffName || account?.name || "").trim().toLowerCase();
  return staff.some((member) => String(member?.id || "") === accountStaffId
    || (accountEmail && String(member?.email || "").trim().toLowerCase() === accountEmail)
    || (accountName && [member?.name, member?.displayName].some((value) => String(value || "").trim().toLowerCase() === accountName)));
}

export async function GET(request) {
  const isPublicBookingRequest = new URL(request.url).searchParams.get("public") === "1";
  if (!authorized(request) && !isPublicBookingRequest) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    const stored = await readKv(KV);
    let value = Array.isArray(stored) ? stored : null;
    if (isLegacySample(value)) {
      value = [];
      await writeKv(KV, value);
    }
    if (Array.isArray(value) && value.length === 0) {
      const accountRows = [{ value: await readKv(ACCOUNTS_KV) }];
      const restored = staffFromAccounts(accountRows?.[0]?.value);
      if (restored.length) {
        value = restored;
        await writeKv(KV, value);
      }
    }
    const accountRows = [{ value: await readKv(ACCOUNTS_KV) }];
    const cashierAccounts = (Array.isArray(accountRows?.[0]?.value) ? accountRows[0].value : []).filter((account) => account?.role === "cashier");
    const staffValue = Array.isArray(value) ? value.filter((member) => member?.role !== "cashier" && !cashierAccounts.some((account) =>
      String(account.id || "") === `staff-${member.id}` || (account.email && String(account.email).toLowerCase() === String(member.email || "").toLowerCase()))) : value;
    const safeValue = isPublicBookingRequest && !authorized(request) && Array.isArray(staffValue) ? staffValue.filter((member) => member.bookingVisible !== false).map(({ email, phone, accountPassword, ...member }) => member) : staffValue;
    return Response.json({ ok: true, value: safeValue }, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ ok: false, value: [], message: "Không thể đọc danh sách nhân viên." }, { status: 500 }); }
}

export async function POST(request) {
  if (!isAdminRequest(request) && !isOwnerRequest(request)) return Response.json({ ok: false, message: "Chỉ chủ quán được cập nhật danh sách nhân viên." }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.value)) return Response.json({ ok: false, message: "Invalid staff list" }, { status: 400 });
  const value = body.value.filter((member) => member?.role !== "cashier").map(({ accountPassword, ...member }) => member);
  try {
    await writeKv(KV, value);
    const accountRows = [{ value: await readKv(ACCOUNTS_KV) }];
    const accounts = Array.isArray(accountRows?.[0]?.value) ? accountRows[0].value : [];
    const removedAccounts = accounts.filter((account) => ["staff", "manager"].includes(account?.role) && !accountMatchesStaff(account, value));
    const nextAccounts = accounts.filter((account) => !removedAccounts.includes(account));
    if (removedAccounts.length) {
      await writeKv(ACCOUNTS_KV, nextAccounts);
    }
    return Response.json({ ok: true, value, removedAccountIds: removedAccounts.map((account) => account.id) });
  } catch { return Response.json({ ok: false, message: "Không thể lưu danh sách nhân viên." }, { status: 500 }); }
}
