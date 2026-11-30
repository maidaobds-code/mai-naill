import { isManagementRequest } from "../../../lib/serverAuth.js";
import { readAccounts, stripPasswordHash, writeAccounts } from "../../../lib/serverAccounts.js";

const ROLES = ["owner", "manager", "staff", "cashier", "customer"];

// Password hashes never leave the server; clients get `hasPassword` instead.
function publicValue(accounts) {
  return accounts.map(stripPasswordHash);
}

export async function GET(request) {
  if (!isManagementRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    return Response.json({ ok: true, value: publicValue(await readAccounts()) }, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ ok: false, message: "Không thể đọc tài khoản.", value: [] }, { status: 500 }); }
}

export async function POST(request) {
  if (!isManagementRequest(request)) return Response.json({ ok: false, message: "Phiên chủ quán không hợp lệ. Hãy đăng nhập lại bằng ADMIN_USER." }, { status: 401 });
  const body = await request.json().catch(() => null);
  const account = body?.account;
  const fullValue = Array.isArray(body?.value) ? body.value : null;
  if (!fullValue && (!account?.id || typeof account?.email !== "string" || !account.email || !["owner", "manager", "staff", "cashier"].includes(account.role))) return Response.json({ ok: false, message: "Dữ liệu tài khoản không hợp lệ" }, { status: 400 });
  try {
    const current = await readAccounts();
    const existing = account ? current.find((item) => item?.id === account.id) : null;
    if (account && !account.passwordHash) {
      if (!existing?.passwordHash) return Response.json({ ok: false, message: "Dữ liệu tài khoản không hợp lệ" }, { status: 400 });
      account.passwordHash = existing.passwordHash;
    }
    let value;
    if (fullValue) {
      const byId = new Map(current.map((item) => [item.id, item]));
      for (const raw of fullValue) {
        if (!raw?.id || !raw?.email || typeof raw.email !== "string") continue;
        const { hasPassword, ...item } = raw;
        if (item.role && !ROLES.includes(item.role)) continue;
        const previous = byId.get(item.id);
        byId.set(item.id, { ...previous, ...item, passwordHash: item.passwordHash || previous?.passwordHash || "", email: item.email.trim().toLowerCase() });
      }
      value = [...byId.values()];
    } else {
      const { hasPassword, ...cleanAccount } = account;
      const email = account.email.trim().toLowerCase();
      value = [...current.filter((item) => item?.id !== account.id && item?.email?.trim().toLowerCase() !== email), { ...cleanAccount, email }];
    }
    const saved = await writeAccounts(value);
    return Response.json({ ok: true, value: publicValue(saved) });
  } catch { return Response.json({ ok: false, message: "Không thể lưu tài khoản." }, { status: 500 }); }
}

export async function DELETE(request) {
  if (!isManagementRequest(request)) return Response.json({ ok: false, message: "Phiên chủ quán không hợp lệ." }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const accountId = String(body.accountId || "");
  if (!accountId) return Response.json({ ok: false, message: "Thiếu mã tài khoản." }, { status: 400 });
  try {
    const current = await readAccounts();
    const target = current.find((account) => String(account.id) === accountId);
    if (!target) return Response.json({ ok: true, value: publicValue(current), deletedId: accountId });
    if (target.role === "owner" && current.filter((account) => account.role === "owner").length <= 1) return Response.json({ ok: false, message: "Không thể xóa chủ quán cuối cùng." }, { status: 409 });
    const value = current.filter((account) => String(account.id) !== accountId);
    const saved = await writeAccounts(value);
    return Response.json({ ok: true, value: publicValue(saved), deletedId: accountId });
  } catch { return Response.json({ ok: false, message: "Không thể xóa tài khoản khỏi Supabase." }, { status: 500 }); }
}
