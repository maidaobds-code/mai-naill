import { isManagementRequest, isSalonMemberRequest } from "../../../lib/serverAuth";

import { readKv, writeKv } from "../../../lib/kvStore.js";

const KV = "nail-japan-pos-sales";

async function readSales() {
  const value = await readKv(KV);
  return Array.isArray(value) ? value : [];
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
    await writeKv(KV, value);
    return Response.json({ ok: true, value });
  } catch { return Response.json({ ok: false, message: "Không thể lưu dữ liệu thanh toán." }, { status: 500 }); }
}
