import { readKv } from "../../../lib/kvStore.js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const SETTINGS_KEY = "nail-japan-settings";
const BUCKET = "mai-beauty-assets";

function safeQrPath(path) {
  return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)+$/.test(path) && !path.split("/").some((part) => part === ".." || part === ".") ? path : "";
}

function objectPath(url) {
  if (!url || typeof url !== "string") return "";
  const markers = [`/storage/v1/object/public/${BUCKET}/`, `/storage/v1/object/sign/${BUCKET}/`, `/storage/v1/object/${BUCKET}/`];
  for (const marker of markers) {
    const index = url.indexOf(marker);
    if (index >= 0) return decodeURIComponent(url.slice(index + marker.length).split("?")[0]);
  }
  return "";
}

export async function GET() {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return new Response("Supabase server configuration is missing", { status: 503 });
  // Only the salon's own settings row: any Supabase user can create a row with
  // this key under their own owner_id, which previously let them swap the
  // payment QR code shown to customers.
  let settings;
  try { settings = await readKv(SETTINGS_KEY); } catch { return new Response("Cannot load QR settings", { status: 502 }); }
  let path = safeQrPath(objectPath(settings?.qrImageUrl));
  if (!path) {
    const listResponse = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
      method: "POST",
      cache: "no-store",
      headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ prefix: "public/qr", limit: 1, offset: 0, sortBy: { column: "created_at", order: "desc" } }),
    });
    if (listResponse.ok) {
      const files = await listResponse.json();
      if (files?.[0]?.name) path = `public/qr/${files[0].name}`;
    }
  }
  if (!path) return new Response("QR image is not configured", { status: 404 });
  const imageResponse = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    cache: "no-store",
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}` },
  });
  if (!imageResponse.ok) return new Response("QR image cannot be loaded", { status: imageResponse.status });
  return new Response(await imageResponse.arrayBuffer(), {
    // Served from Vercel's edge for 5 minutes instead of downloading the image
    // from Supabase on every shop/booking page view. A new QR shows within ~5 min.
    headers: { "Content-Type": imageResponse.headers.get("content-type") || "image/png", "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=60" },
  });
}
