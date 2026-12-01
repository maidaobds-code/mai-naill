import { isAdminRequest, isOwnerRequest, isStaffRequest } from "../../../lib/serverAuth";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const CATALOG_OWNER_ID = String(process.env.CATALOG_OWNER_ID || "00000000-0000-0000-0000-000000000001").trim().replace(/^['\"]|['\"]$/g, "");

const keys = {
  products: "nail-japan-products",
  services: "nail-japan-services",
  "nail-japan-products": "nail-japan-products",
  "nail-japan-services": "nail-japan-services",
  "nail-japan-booking-options": "nail-japan-booking-options",
};

function catalogKey(value) {
  return keys[String(value || "").trim()] || "";
}

async function supabaseRest(path, options = {}, service = false) {
  const token = service ? SERVICE_ROLE_KEY : ANON_KEY;
  if (!SUPABASE_URL || !ANON_KEY || !token) throw new Error("Supabase catalog env is missing");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: token,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(JSON.stringify(data));
  return data;
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const key = catalogKey(searchParams.get("key"));
  if (!key) return Response.json({ ok: false, message: "Invalid catalog key", value: [] }, { status: 400 });

  try {
    const rows = await supabaseRest(`app_kv?owner_id=eq.${CATALOG_OWNER_ID}&key=eq.${encodeURIComponent(key)}&select=value,updated_at&limit=1`, {}, Boolean(SERVICE_ROLE_KEY));
    // The catalog is the same for everyone, so let Vercel's edge answer repeat
    // reads for a few seconds instead of running this function each time.
    return Response.json({ ok: true, value: Array.isArray(rows?.[0]?.value) ? rows[0].value : null }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=10, stale-while-revalidate=50" } });
  } catch (error) {
    return Response.json({ ok: false, message: error.message, value: [] }, { status: 200 });
  }
}

export async function POST(request) {
  if (!isAdminRequest(request) && !isOwnerRequest(request) && !isStaffRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  if (!SERVICE_ROLE_KEY) return Response.json({ ok: false, message: "Missing SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY" }, { status: 503 });

  const body = await request.json().catch(() => ({}));
  const key = catalogKey(body.key);
  const value = Array.isArray(body.value) ? body.value : null;
  if (!key || !value) return Response.json({ ok: false, message: "Invalid catalog payload" }, { status: 400 });

  try {
    const rows = await supabaseRest("app_kv?on_conflict=owner_id,key", {
      method: "POST",
      headers: { prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([{ owner_id: CATALOG_OWNER_ID, key, value, updated_at: new Date().toISOString() }]),
    }, true);
    return Response.json({ ok: true, value: rows?.[0]?.value || value });
  } catch (error) {
    return Response.json({ ok: false, message: error.message }, { status: 500 });
  }
}

