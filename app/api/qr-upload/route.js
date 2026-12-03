import { isManagementRequest } from "../../../lib/serverAuth";
import { readImage } from "../../../lib/imageUpload";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

export async function POST(request) {
  if (!isManagementRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return Response.json({ ok: false, message: "Supabase server configuration is missing" }, { status: 503 });

  const form = await request.formData().catch(() => null);
  const image = await readImage(form?.get("file"), 5 * 1024 * 1024);
  if (image.error) return Response.json({ ok: false, message: image.error }, { status: 400 });

  const path = `public/qr/${Date.now()}-${crypto.randomUUID()}.${image.extension}`;
  const response = await fetch(`${SUPABASE_URL}/storage/v1/object/mai-beauty-assets/${path}`, {
    method: "POST",
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": image.type, "x-upsert": "false", "cache-control": "max-age=31536000" },
    body: image.buffer,
  });
  if (!response.ok) return Response.json({ ok: false, message: "Không thể tải ảnh QR lên." }, { status: 502 });
  return Response.json({ ok: true, url: `${SUPABASE_URL}/storage/v1/object/public/mai-beauty-assets/${path}` });
}
