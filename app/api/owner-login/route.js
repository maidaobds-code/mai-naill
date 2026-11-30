import { createOwnerSession, ownerCookie } from "../../../lib/serverAuth";
import { checkAccountPassword, readAccounts, stripPasswordHash, supabaseConfigured } from "../../../lib/serverAccounts";
import { clientIp, rateLimited, tooManyRequests } from "../../../lib/rateLimit";

export async function POST(request) {
  const { email = "", password = "" } = await request.json().catch(() => ({}));
  if (!supabaseConfigured()) return Response.json({ ok: false, message: "Server chưa cấu hình Supabase." }, { status: 503 });
  const normalizedEmail = String(email).trim().toLowerCase();
  if (rateLimited(`login:${clientIp(request)}`, { limit: 20 }) || rateLimited(`login-email:${normalizedEmail}`)) return tooManyRequests();
  let accounts;
  try { accounts = await readAccounts(); }
  catch { return Response.json({ ok: false, message: "Không thể tải tài khoản chủ quán." }, { status: 503 }); }
  const account = accounts.find((item) => item.role === "owner" && item.email?.trim().toLowerCase() === normalizedEmail);
  if (!account || !(await checkAccountPassword(accounts, account, String(password)))) {
    return Response.json({ ok: false, message: "Sai email hoặc mật khẩu chủ quán." }, { status: 401 });
  }
  let token;
  try { token = createOwnerSession(account.id); }
  catch { return Response.json({ ok: false, message: "Cần cấu hình ADMIN_SESSION_SECRET (ít nhất 16 ký tự) trên server." }, { status: 503 }); }
  const result = Response.json({ ok: true, account: stripPasswordHash(account) });
  result.headers.set("Set-Cookie", ownerCookie(token));
  return result;
}
