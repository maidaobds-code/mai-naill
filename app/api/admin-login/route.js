import { adminCookie, createAdminSession, safeEqual } from "../../../lib/serverAuth";
import { clientIp, rateLimited, tooManyRequests } from "../../../lib/rateLimit";

export async function POST(request) {
  const { email = "", password = "" } = await request.json().catch(() => ({}));
  const adminUser = process.env.ADMIN_USER || "";
  const adminPass = process.env.ADMIN_PASS || "";

  if (!adminUser || !adminPass) {
    return Response.json({ ok: false, message: "Chưa cấu hình ADMIN_USER và ADMIN_PASS trên Vercel." }, { status: 503 });
  }
  if (rateLimited(`admin:${clientIp(request)}`)) return tooManyRequests();

  const userMatches = safeEqual(String(email).trim().toLowerCase(), adminUser.trim().toLowerCase());
  const passMatches = safeEqual(String(password), adminPass);
  if (!userMatches || !passMatches) {
    return Response.json({ ok: false, message: "Sai tài khoản hoặc mật khẩu admin." }, { status: 401 });
  }

  let sessionToken;
  try { sessionToken = createAdminSession(); }
  catch { return Response.json({ ok: false, message: "Cần cấu hình ADMIN_SESSION_SECRET (ít nhất 16 ký tự) trên server." }, { status: 503 }); }
  const response = Response.json({
    ok: true,
    account: {
      id: "owner",
      role: "admin",
      name: "Chủ quán",
      email: adminUser,
      phone: "",
      address: "",
      staffName: "",
    },
  });
  response.headers.set("Set-Cookie", adminCookie(sessionToken));
  return response;
}
