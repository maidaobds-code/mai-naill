import { readImage } from "../../../lib/imageUpload";
import { clientIp, rateLimited, tooManyRequests } from "../../../lib/rateLimit";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const BUCKET = "mai-beauty-assets";

// Public by design (customers attach bank-transfer receipts), so it is rate
// limited and only accepts verified raster images.
export async function POST(request) {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return Response.json({ ok: false, message: "Supabase server configuration is missing" }, { status: 503 });
  if (rateLimited(`transfer:${clientIp(request)}`, { limit: 20, windowMs: 60 * 60 * 1000 })) return tooManyRequests();
  const form = await request.formData().catch(() => null);
  const image = await readImage(form?.get("file"));
  if (image.error) return Response.json({ ok: false, message: image.error }, { status: 400 });
  const path = `public/transfers/${Date.now()}-${crypto.randomUUID()}.${image.extension}`;
  const uploadResponse = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": image.type, "x-upsert": "false", "cache-control": "max-age=31536000" },
    body: image.buffer,
  });
  if (!uploadResponse.ok) return Response.json({ ok: false, message: "Không thể tải ảnh lên." }, { status: 502 });
  return Response.json({ ok: true, url: `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}` });
}
