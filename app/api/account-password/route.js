import { hashPasswordForStorage, ownerSessionAccountId, staffSessionAccountId } from "../../../lib/serverAuth";
import { checkAccountPassword, readAccounts, supabaseConfigured, writeAccounts } from "../../../lib/serverAccounts";
import { clientIp, rateLimited, tooManyRequests } from "../../../lib/rateLimit";

export async function POST(request) {
  const accountId = staffSessionAccountId(request) || ownerSessionAccountId(request);
  if (!accountId) return Response.json({ ok: false, message: "Phiên đăng nhập nhân viên đã hết hạn." }, { status: 401 });
  if (rateLimited(`password:${accountId}:${clientIp(request)}`)) return tooManyRequests();
  const { currentPassword = "", newPassword = "" } = await request.json().catch(() => ({}));
  if (String(newPassword).length < 8) return Response.json({ ok: false, message: "Mật khẩu mới phải có ít nhất 8 ký tự." }, { status: 400 });
  if (!supabaseConfigured()) return Response.json({ ok: false, message: "Server chưa cấu hình Supabase." }, { status: 503 });
  let accounts;
  try { accounts = await readAccounts(); }
  catch { return Response.json({ ok: false, message: "Không thể đọc tài khoản." }, { status: 503 }); }
  const account = accounts.find((item) => String(item.id).replace(/[^a-zA-Z0-9_-]/g, "-") === accountId && ["owner", "manager", "staff", "cashier"].includes(item.role));
  if (!account || !(await checkAccountPassword(accounts, account, String(currentPassword)))) return Response.json({ ok: false, message: "Mật khẩu hiện tại không đúng." }, { status: 403 });
  const newHash = hashPasswordForStorage(String(newPassword));
  const next = accounts.map((item) => item.id === account.id ? { ...item, passwordHash: newHash } : item);
  try { await writeAccounts(next); }
  catch { return Response.json({ ok: false, message: "Không thể lưu mật khẩu lên server." }, { status: 503 }); }
  return Response.json({ ok: true });
}
