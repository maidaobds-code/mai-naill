import { clearAuthCookies } from "../../../lib/serverAuth";

export async function POST() {
  const response = Response.json({ ok: true });
  for (const cookie of clearAuthCookies()) response.headers.append("Set-Cookie", cookie);
  return response;
}
