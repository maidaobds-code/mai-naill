import { managementEmails, productCatalog, sendEmail } from "../../../lib/serverEmail.js";
import { escapeHtml } from "../../../lib/webText.js";
import { isSalonMemberRequest, safeEqual } from "../../../lib/serverAuth.js";
import { cleanText, isStrongToken, requestTokens } from "../../../lib/publicAccess.js";
import { readKvMany, writeKvMany } from "../../../lib/kvStore.js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ORDERS_KEY = "nail-japan-store-orders";
const DELETED_ORDERS_KEY = "nail-japan-store-deleted-orders";
const TOKEN_HEADER = "x-order-tokens";
const TRANSFER_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/mai-beauty-assets/public/transfers/`;
const LOCKED_STATUSES = ["Shipping", "Delivered", "Completed", "Cancelled"];

async function readState() {
  const rows = await readKvMany([ORDERS_KEY, DELETED_ORDERS_KEY]);
  const orders = rows.get(ORDERS_KEY);
  const deleted = rows.get(DELETED_ORDERS_KEY);
  return { orders: Array.isArray(orders) ? orders : [], deletedIds: new Set((Array.isArray(deleted) ? deleted : []).map(String)) };
}

async function writeState(orders, deletedIds) {
  await writeKvMany({ [ORDERS_KEY]: orders, [DELETED_ORDERS_KEY]: [...deletedIds] });
}

function ownsOrder(order, tokens) {
  return Boolean(order?.accessToken && [...tokens].some((token) => safeEqual(token, order.accessToken)));
}

function customerView(orders, tokens) {
  return orders.filter((order) => ownsOrder(order, tokens));
}

async function notifyManagementForOrder(order) {
  const recipients = await managementEmails();
  if (!recipients.length) return { ok: false, skipped: true, reason: "No owner or manager email is configured" };
  const subject = `Mai Beauty Salon · Đơn hàng mới ${order.orderNumber || order.id}`;
  const text = `Có đơn hàng mới.\nMã đơn: ${order.orderNumber || order.id}\nKhách hàng: ${order.customer || "-"}\nSản phẩm: ${order.productName || "-"}\nSố lượng: ${order.quantity || 1}\nTổng tiền: JPY ${Number(order.total || 0).toLocaleString("ja-JP")}\nThanh toán: ${order.paymentMethod || order.paymentStatus || "-"}`;
  const html = `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#332936"><h2>Đơn hàng mới từ website</h2><p><strong>Mã đơn:</strong> ${escapeHtml(order.orderNumber || order.id)}</p><p><strong>Khách hàng:</strong> ${escapeHtml(order.customer)}</p><p><strong>Gmail:</strong> ${escapeHtml(order.email)}</p><p><strong>Sản phẩm:</strong> ${escapeHtml(order.productName)} × ${Number(order.quantity || 1)}</p><p><strong>Tổng tiền:</strong> JPY ${Number(order.total || 0).toLocaleString("ja-JP")}</p><p><strong>Thanh toán:</strong> ${escapeHtml(order.paymentMethod || order.paymentStatus)}</p><p><strong>Nhận hàng:</strong> ${escapeHtml(order.fulfillmentType)}</p>${order.address ? `<p><strong>Địa chỉ:</strong> ${escapeHtml(order.address)}</p>` : ""}<p><strong>Ghi chú:</strong> ${escapeHtml(order.note)}</p></div>`;
  return sendEmail({ to: recipients, subject, text, html });
}

// Built on the server so customers can no longer make the salon send
// arbitrary content to arbitrary addresses.
async function notifyCustomerForOrder(order) {
  if (!order.email) return { ok: false, skipped: true };
  const subject = `Đơn hàng ${order.orderNumber} - Mai Beauty Salon`;
  const html = `<p>Khách hàng: ${escapeHtml(order.customer)}</p><p>Sản phẩm: ${escapeHtml(order.productName)}</p><p>Tổng tiền: JPY ${escapeHtml(Number(order.total || 0).toLocaleString("ja-JP"))}</p>`;
  return sendEmail({ to: order.email, subject, html });
}

function validTransferUrl(value) {
  return typeof value === "string" && value.startsWith(TRANSFER_PREFIX) && !value.includes("..") ? value : "";
}

function newCustomerOrder(raw, products) {
  if (!raw?.id || !/^order-[A-Za-z0-9_-]{1,60}$/.test(String(raw.id)) || !isStrongToken(raw.accessToken)) return null;
  const product = products.find((item) => String(item?.id) === String(raw.productId));
  if (!product) return null;
  const quantity = Math.min(20, Math.max(1, Math.floor(Number(raw.quantity) || 1)));
  const unitPrice = Number(product.salePrice || product.basePrice || 0);
  const shipping = raw.fulfillmentType === "shipping";
  const email = cleanText(raw.email, 200).toLowerCase();
  return {
    id: String(raw.id),
    accessToken: raw.accessToken,
    orderNumber: /^WEB-\d{1,12}$/.test(String(raw.orderNumber || "")) ? raw.orderNumber : `WEB-${Date.now().toString().slice(-6)}`,
    status: shipping ? "Waiting payment" : "Pickup reserved",
    paymentStatus: shipping ? "Waiting payment" : "Pay at store",
    createdAt: new Date().toISOString(),
    chat: [],
    emailLog: [{ id: `email-${Date.now()}`, subject: "Đã nhận đơn hàng", body: "Cửa hàng đã nhận được đơn hàng của bạn và sẽ xử lý sớm.", at: new Date().toISOString(), channel: "gmail" }],
    transferBillUrl: validTransferUrl(raw.transferBillUrl),
    transferBillName: cleanText(raw.transferBillName, 200),
    unread: true,
    confirmedByStaff: false,
    shippedAt: "",
    productId: product.id,
    productName: product.name || cleanText(raw.productName, 200),
    quantity,
    total: unitPrice * quantity,
    stockAtOrder: product.stock,
    customer: cleanText(raw.customer, 120),
    phone: cleanText(raw.phone, 40),
    email: email.includes("@") ? email : "",
    language: cleanText(raw.language, 8),
    customerAccountId: cleanText(raw.customerAccountId, 120),
    fulfillmentType: shipping ? "shipping" : cleanText(raw.fulfillmentType, 20) || "pickup",
    paymentMethod: cleanText(raw.paymentMethod, 40),
    address: cleanText(raw.address, 500),
    postalCode: cleanText(raw.postalCode, 20),
    note: cleanText(raw.note, 1000),
  };
}

// Customers may only attach a transfer receipt, mark payment as being checked,
// cancel an unshipped order and append their own chat messages.
function customerPatch(current, incoming) {
  const next = { ...current };
  const transferBillUrl = validTransferUrl(incoming.transferBillUrl);
  if (transferBillUrl && transferBillUrl !== current.transferBillUrl) {
    next.transferBillUrl = transferBillUrl;
    next.transferBillName = cleanText(incoming.transferBillName, 200);
  }
  if (incoming.paymentStatus === "Payment checking" && current.paymentStatus !== "Paid") next.paymentStatus = "Payment checking";
  if (incoming.status === "Cancelled" && !LOCKED_STATUSES.includes(current.status)) next.status = "Cancelled";
  const currentChat = Array.isArray(current.chat) ? current.chat : [];
  const incomingChat = Array.isArray(incoming.chat) ? incoming.chat : [];
  const knownIds = new Set(currentChat.map((message) => String(message?.id)));
  const added = incomingChat.filter((message) => message?.id && !knownIds.has(String(message.id)) && cleanText(message.text, 2000)).slice(0, 5)
    .map((message) => ({ id: cleanText(String(message.id), 60), from: "customer", text: cleanText(message.text, 2000), at: new Date().toISOString() }));
  if (added.length) {
    next.chat = [...currentChat, ...added];
    next.unread = true;
  }
  return next;
}

export async function GET(request) {
  try {
    const { orders, deletedIds } = await readState();
    const live = orders.filter((order) => !deletedIds.has(String(order?.id || "")));
    const value = isSalonMemberRequest(request) ? live : customerView(live, requestTokens(request, TOKEN_HEADER));
    return Response.json({ ok: true, value }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch {
    return Response.json({ ok: false, message: "Không thể đọc đơn hàng.", value: [] }, { status: 500 });
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  if (!Array.isArray(body.orders)) return Response.json({ ok: false, message: "Invalid orders" }, { status: 400 });
  const staff = isSalonMemberRequest(request);
  try {
    const { orders: storedOrders, deletedIds: serverDeletedIds } = await readState();
    const currentIds = new Set(storedOrders.map((order) => order?.id).filter(Boolean));

    if (!staff) {
      if (body.orders.length > 200) return Response.json({ ok: false, message: "Invalid orders" }, { status: 400 });
      const tokens = requestTokens(request, TOKEN_HEADER);
      const products = await productCatalog();
      const byId = new Map(storedOrders.map((order) => [order.id, order]));
      const created = [];
      for (const raw of body.orders) {
        if (!raw?.id || serverDeletedIds.has(String(raw.id))) continue;
        const existing = byId.get(raw.id);
        if (existing) {
          if (isStrongToken(raw.accessToken) && ownsOrder(existing, new Set([raw.accessToken]))) byId.set(existing.id, customerPatch(existing, raw));
          continue;
        }
        if (created.length >= 3) continue;
        const order = newCustomerOrder(raw, products);
        if (!order) continue;
        byId.set(order.id, order);
        created.push(order);
        tokens.add(order.accessToken);
      }
      const merged = [...byId.values()].sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
      await writeState(merged, serverDeletedIds);
      await Promise.all(created.flatMap((order) => [notifyManagementForOrder(order), notifyCustomerForOrder(order)].map((task) => task.catch(() => null))));
      return Response.json({ ok: true, value: customerView(merged, tokens) });
    }

    (Array.isArray(body.deletedIds) ? body.deletedIds : []).forEach((id) => serverDeletedIds.add(String(id)));
    const incomingIds = new Set(body.orders.map((order) => order?.id).filter(Boolean));
    const mergedOrders = [
      ...body.orders.filter((order) => order?.id && !serverDeletedIds.has(String(order.id))).map((order) => {
        // Never let a client drop the customer's access token.
        const previous = storedOrders.find((item) => item.id === order.id);
        return previous?.accessToken && !order.accessToken ? { ...order, accessToken: previous.accessToken } : order;
      }),
      ...storedOrders.filter((order) => order?.id && !incomingIds.has(order.id) && !serverDeletedIds.has(String(order.id))),
    ].sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
    await writeState(mergedOrders, serverDeletedIds);
    // A stale browser can POST an old local list after another device deleted
    // an order. Deleted IDs are authoritative tombstones: never re-notify or
    // recreate those orders from stale payloads.
    const newOrders = body.orders.filter((order) => order?.id && !currentIds.has(order.id) && !serverDeletedIds.has(String(order.id)));
    const notifications = await Promise.all(newOrders.map((order) => notifyManagementForOrder(order).catch((error) => ({ ok: false, reason: error.message }))));
    return Response.json({ ok: true, value: mergedOrders, managementNotifications: notifications });
  } catch {
    return Response.json({ ok: false, message: "Không thể lưu đơn hàng." }, { status: 500 });
  }
}

export async function DELETE(request) {
  if (!isSalonMemberRequest(request)) return Response.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id")?.trim();
  if (!id) return Response.json({ ok: false, message: "Order id is required" }, { status: 400 });
  try {
    const { orders, deletedIds } = await readState();
    deletedIds.add(id);
    const nextOrders = orders.filter((order) => String(order?.id || "") !== id);
    await writeState(nextOrders, deletedIds);
    return Response.json({ ok: true, value: nextOrders });
  } catch {
    return Response.json({ ok: false, message: "Không thể xóa đơn hàng." }, { status: 500 });
  }
}
