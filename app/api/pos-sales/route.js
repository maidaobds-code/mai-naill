import { isManagementRequest, isSalonMemberRequest } from "../../../lib/serverAuth";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const OWNER = String(process.env.CATALOG_OWNER_ID || "00000000-0000-0000-0000-000000000001").trim().replace(/^['"]|['"]$/g, "");
const KV = "nail-japan-pos-sales";

async function rest(path, options = {}) {
  if (!URL || !KEY) throw new Error("Supabase server configuration is missing");
  const response = await fetch(`${URL}/rest/v1/${path}`, { ...options, cache: "no-store", headers: { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error("Supabase request failed");
  return data;
}

async function readSales() {
  const rows = await rest(`app_kv?owner_id=eq.${encodeURIComponent(OWNER)}&key=eq.${KV}&select=value&limit=1`);
  return Array.isArray(rows?.[0]?.value) ? rows[0].value : [];
}

export async function GET(request) {
  if (!isSalonMemberRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  try {
    return Response.json({ ok: true, value: await readSales() }, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ ok: false, value: [], message: "Không thể đọc dữ liệu thanh toán." }, { status: 500 }); }
}

export async function POST(request) {
  if (!isSalonMemberRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.value) || body.value.some((sale) => !sale || typeof sale !== "object" || Array.isArray(sale))) return Response.json({ ok: false, message: "Invalid sales" }, { status: 400 });
  try {
    let value = body.value;
    if (!isManagementRequest(request)) {
      // Staff and cashiers may add or update sales but never remove records
      // from the ledger; only the owner can replace it wholesale.
      const incoming = new Map(body.value.filter((sale) => sale.id !== undefined && sale.id !== null).map((sale) => [String(sale.id), sale]));
      const stored = await readSales();
      const storedIds = new Set(stored.map((sale) => String(sale?.id)));
      value = [...stored.map((sale) => incoming.get(String(sale?.id)) || sale), ...[...incoming.values()].filter((sale) => !storedIds.has(String(sale.id)))];
    }
    await rest("app_kv?on_conflict=owner_id,key", { method: "POST", headers: { prefer: "resolution=merge-duplicates" }, body: JSON.stringify([{ owner_id: OWNER, key: KV, value, updated_at: new Date().toISOString() }]) });
    return Response.json({ ok: true, value });
  } catch { return Response.json({ ok: false, message: "Không thể lưu dữ liệu thanh toán." }, { status: 500 }); }
}
