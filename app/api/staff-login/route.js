import { createOwnerSession, createStaffSession, ownerCookie, staffCookie } from "../../../lib/serverAuth";
import { checkAccountPassword, readAccounts, stripPasswordHash, supabaseConfigured } from "../../../lib/serverAccounts";
import { clientIp, rateLimited, tooManyRequests } from "../../../lib/rateLimit";

// Accounts are only read from the salon's CATALOG_OWNER_ID row. The previous
// "single-salon fallback" read whichever accounts row came first, which let any
// Google-signed-in visitor plant their own owner account and get an owner session.
export async function POST(request) {
  const { email = "", password = "" } = await request.json().catch(() => ({}));
  if (!supabaseConfigured()) return Response.json({ ok: false, message: "Server chưa cấu hình Supabase." }, { status: 503 });
  if (!email || !password) return Response.json({ ok: false, message: "Vui lòng nhập email và mật khẩu." }, { status: 400 });
  const normalizedEmail = String(email).trim().toLowerCase();
  if (rateLimited(`login:${clientIp(request)}`, { limit: 20 }) || rateLimited(`login-email:${normalizedEmail}`)) return tooManyRequests();
  let accounts;
  try { accounts = await readAccounts(); }
  catch { return Response.json({ ok: false, message: "Không thể đọc tài khoản từ Supabase." }, { status: 503 }); }
  const account = accounts.find((item) => ["owner", "manager", "staff", "cashier"].includes(item.role) && item.email?.trim().toLowerCase() === normalizedEmail);
  if (!account || !(await checkAccountPassword(accounts, account, String(password)))) {
    return Response.json({ ok: false, message: "Sai email hoặc mật khẩu." }, { status: 401 });
  }
  let cookie;
  try { cookie = account.role === "owner" ? ownerCookie(createOwnerSession(account.id)) : staffCookie(createStaffSession(account.id)); }
  catch { return Response.json({ ok: false, message: "Cần cấu hình ADMIN_SESSION_SECRET (ít nhất 16 ký tự) trên server." }, { status: 503 }); }
  const result = Response.json({ ok: true, account: stripPasswordHash(account) });
  result.headers.set("Set-Cookie", cookie);
  return result;
}
