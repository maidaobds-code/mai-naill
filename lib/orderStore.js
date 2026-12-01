"use client";

import { useEffect, useState } from "react";
import { escapeHtml } from "./webText";
import { fetchSharedJson, forgetSharedJson, startVisiblePolling } from "./polling";

const ORDER_KEY = "nail-japan-store-orders";
const ORDER_DELETED_KEY = "nail-japan-store-deleted-orders";
const ORDER_EVENT = "nail-japan-store-orders-updated";
const ORDER_TOKENS_KEY = "nail-japan-order-tokens";

// Customers prove ownership of their orders with a random token that only this
// browser knows. Signed-in staff are recognised by their session cookie instead.
function randomToken() {
  const bytes = new Uint8Array(32);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getOrderTokens() {
  if (typeof window === "undefined") return [];
  try { const parsed = JSON.parse(window.localStorage.getItem(ORDER_TOKENS_KEY) || "[]"); return Array.isArray(parsed) ? parsed.filter((value) => typeof value === "string") : []; } catch { return []; }
}

function rememberOrderToken(token) {
  const tokens = [...new Set([...getOrderTokens(), token])].slice(-100);
  window.localStorage.setItem(ORDER_TOKENS_KEY, JSON.stringify(tokens));
}

function tokenHeaders() {
  const tokens = getOrderTokens();
  return tokens.length ? { "x-order-tokens": tokens.join(",") } : {};
}

export function getStoreOrders() {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(ORDER_KEY);
  if (!raw) return [];
  try { const parsed = JSON.parse(raw); const deletedIds = new Set(getDeletedOrderIds()); return Array.isArray(parsed) ? parsed.filter((order) => !deletedIds.has(order?.id)) : []; } catch { return []; }
}

function getDeletedOrderIds() {
  if (typeof window === "undefined") return [];
  try { const parsed = JSON.parse(window.localStorage.getItem(ORDER_DELETED_KEY) || "[]"); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}

export async function saveStoreOrders(orders) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(ORDER_KEY, JSON.stringify(orders));
  window.dispatchEvent(new CustomEvent(ORDER_EVENT, { detail: orders }));
  forgetSharedJson("/api/orders");
  const response = await fetch("/api/orders", {
    method: "POST",
    keepalive: true,
    headers: { "content-type": "application/json", ...tokenHeaders() },
    body: JSON.stringify({ orders, deletedIds: getDeletedOrderIds() }),
  });
  if (!response.ok) throw new Error("Cannot sync shared orders");
}

async function getSharedOrders() {
  // The sidebar badge and the orders page both use this hook; share one request.
  const result = await fetchSharedJson("/api/orders", { maxAgeMs: 2_000, headers: tokenHeaders() });
  if (!Array.isArray(result.value)) throw new Error(result.message || "Cannot load shared orders");
  return result.value;
}

function mergeOrders(remote, local) {
  const deletedIds = new Set(getDeletedOrderIds());
  const merged = new Map((Array.isArray(remote) ? remote : []).filter((order) => !deletedIds.has(order?.id)).map((order) => [order.id, order]));
  (Array.isArray(local) ? local : []).filter((order) => !deletedIds.has(order?.id)).forEach((order) => merged.set(order.id, order));
  return Array.from(merged.values()).sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
}

function emailRecord(subject, body) {
  return { id: `email-${Date.now()}`, subject, body, at: new Date().toISOString(), channel: "gmail" };
}

function emailLayout(title, message, details = "") {
  const siteUrl = typeof window !== "undefined" ? window.location.origin : "";
  const action = siteUrl ? `<p style="margin:24px 0;text-align:center"><a href="${escapeHtml(siteUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#9333ea;color:#fff;text-decoration:none;font-weight:700">Mở trang Mai Beauty Salon</a></p>` : "";
  return `<p style="white-space:pre-line;margin:0">${escapeHtml(message)}</p>${details ? `<div style="margin-top:20px;padding:16px;border-radius:14px;background:#fff7fb;border:1px solid #f0dce8">${details}</div>` : ""}${action}`;
}

export function sendOrderEmail(order, kind) {
  const recipient = String(order?.email || "").trim().toLowerCase();
  if (!recipient || !recipient.includes("@")) return;
  const language = order.language || "vi";
  const copy = {
    vi: { confirmed: { subject: `Mai Beauty Salon · Đơn ${order.orderNumber} đã được xác nhận`, message: `Xin chào ${order.customer || "Quý khách"},\n\nĐơn hàng của quý khách đã được salon xác nhận và đang được xử lý.` }, shipped: { subject: `Mai Beauty Salon · Đơn ${order.orderNumber} đã được gửi`, message: `Xin chào ${order.customer || "Quý khách"},\n\nĐơn hàng của quý khách đã được bàn giao cho đơn vị vận chuyển.` }, payment: { subject: `Mai Beauty Salon · Đang kiểm tra thanh toán đơn ${order.orderNumber}`, message: `Xin chào ${order.customer || "Quý khách"},\n\nSalon đã nhận được thông tin thanh toán và đang tiến hành kiểm tra.` }, updated: { subject: `Mai Beauty Salon · Đơn ${order.orderNumber} đã được cập nhật`, message: `Xin chào ${order.customer || "Quý khách"},\n\nThông tin đơn hàng của quý khách vừa được cập nhật. Vui lòng mở trang Mai Beauty Salon để xem chi tiết mới nhất.` } },
    ja: { confirmed: { subject: `Mai Beauty Salon・注文 ${order.orderNumber} 確認完了`, message: `${order.customer || "お客様"}、\n\nご注文を確認し、対応を開始しました。` }, shipped: { subject: `Mai Beauty Salon・注文 ${order.orderNumber} 発送のお知らせ`, message: `お客様、\n\nご注文の商品を配送業者へ引き渡しました。` }, payment: { subject: `Mai Beauty Salon・注文 ${order.orderNumber} お支払い確認中`, message: `お客様、\n\nお支払い情報を受け取り、確認しております。` }, updated: { subject: `Mai Beauty Salon・注文 ${order.orderNumber} 更新のお知らせ`, message: `お客様、\n\nご注文情報が更新されました。Mai Beauty Salonのページで最新情報をご確認ください。` } },
    en: { confirmed: { subject: `Mai Beauty Salon · Order ${order.orderNumber} confirmed`, message: `Hello ${order.customer || "there"},\n\nYour order has been confirmed and is now being processed.` }, shipped: { subject: `Mai Beauty Salon · Order ${order.orderNumber} shipped`, message: `Hello ${order.customer || "there"},\n\nYour order has been handed over to the delivery service.` }, payment: { subject: `Mai Beauty Salon · Payment review for order ${order.orderNumber}`, message: `Hello ${order.customer || "there"},\n\nWe received your payment information and are reviewing it now.` }, updated: { subject: `Mai Beauty Salon · Order ${order.orderNumber} updated`, message: `Hello ${order.customer || "there"},\n\nYour order information was updated. Please open Mai Beauty Salon to view the latest details.` } },
  }[language] || { subject: "Order update", title: "Order update" };
  const item = copy[kind];
  if (!item) return;
  const details = `<strong>Mã đơn:</strong> ${escapeHtml(order.orderNumber)}<br/><strong>Trạng thái:</strong> ${escapeHtml(order.status)}`;
  return fetch("/api/notifications", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: recipient, subject: item.subject, html: emailLayout(item.subject, item.message, details) }) }).then(async (response) => {
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) console.error("Order notification failed:", result.reason || result.message || response.status);
  }).catch((error) => console.error("Order notification failed:", error));
}

export function sendCustomerMessageEmail(order, message) {
  const recipient = String(order?.email || "").trim().toLowerCase();
  const content = String(message || "").trim();
  if (!recipient || !recipient.includes("@")) return Promise.reject(new Error("Khách hàng chưa có Gmail hợp lệ."));
  if (!content) return Promise.reject(new Error("Vui lòng nhập nội dung tin nhắn."));
  const language = order.language || "vi";
  const labels = {
    vi: { subject: `Mai Beauty Salon · Tin nhắn về đơn ${order.orderNumber}`, title: "Tin nhắn từ Mai Beauty Salon", greeting: `Xin chào ${order.customer || "Quý khách"}`, order: "Mã đơn" },
    ja: { subject: `Mai Beauty Salon・注文 ${order.orderNumber} メッセージ`, title: "Mai Beauty Salonからのメッセージ", greeting: `${order.customer || "お客様"}、`, order: "注文番号" },
    en: { subject: `Mai Beauty Salon · Message about order ${order.orderNumber}`, title: "Message from Mai Beauty Salon", greeting: `Hello ${order.customer || "there"}`, order: "Order" },
  }[language] || { subject: "Message from Mai Beauty Salon", title: "Message from Mai Beauty Salon" };
  const messageBody = `${labels.greeting},\n\n${content}`;
  const details = `<strong>${labels.order}:</strong> ${escapeHtml(order.orderNumber)}<br/><div style="margin-top:12px;white-space:pre-line">${escapeHtml(content)}</div>`;
  return fetch("/api/notifications", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: recipient, subject: labels.subject, text: messageBody, html: emailLayout(labels.title, messageBody, details) }) }).then(async (response) => {
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw new Error(result.reason || result.message || `Email failed (${response.status})`);
    return result;
  });
}

export function useStoreOrders() {
  const [orders, setOrdersState] = useState([]);
  const [syncStatus, setSyncStatus] = useState("local");

  useEffect(() => {
    let mounted = true;
    async function load() {
      const local = getStoreOrders();
      setOrdersState(local);
      try {
        const remote = await getSharedOrders();
        if (mounted && Array.isArray(remote)) {
          // The shared server is authoritative. Mixing each device's
          // localStorage here caused desktop and mobile to show different
          // order lists and could re-upload stale orders from one device.
          const next = remote;
          setOrdersState(next);
          window.localStorage.setItem(ORDER_KEY, JSON.stringify(next));
          setSyncStatus("shared");
        }
      } catch { if (mounted) setSyncStatus("local"); }
    }
    load();
    function sync(event) { setOrdersState(event.detail || getStoreOrders()); }
    function syncStorage(event) { if (event.key === ORDER_KEY) setOrdersState(getStoreOrders()); }
    window.addEventListener(ORDER_EVENT, sync);
    window.addEventListener("storage", syncStorage);
    const stopPolling = startVisiblePolling(() => getSharedOrders().then((remote) => {
      if (!mounted || !Array.isArray(remote)) return;
      setOrdersState(remote);
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(remote));
      setSyncStatus("shared");
    }), 20_000);
    return () => { mounted = false; stopPolling(); window.removeEventListener(ORDER_EVENT, sync); window.removeEventListener("storage", syncStorage); };
  }, []);

  function setOrders(updater) {
    setOrdersState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      saveStoreOrders(next).catch(() => setSyncStatus("local"));
      return next;
    });
  }

  function addOrder(order) {
    const accessToken = randomToken();
    rememberOrderToken(accessToken);
    const record = { id: `order-${Date.now()}`, orderNumber: `WEB-${Date.now().toString().slice(-6)}`, status: order.fulfillmentType === "shipping" ? "Waiting payment" : "Pickup reserved", paymentStatus: order.fulfillmentType === "shipping" ? "Waiting payment" : "Pay at store", createdAt: new Date().toISOString(), chat: [], emailLog: [emailRecord("Đã nhận đơn hàng", "Cửa hàng đã nhận được đơn hàng của bạn và sẽ xử lý sớm.")], transferBillUrl: "", unread: true, confirmedByStaff: false, shippedAt: "", ...order, accessToken };
    setOrders((current) => [record, ...current]);
    return record;
  }

  function updateOrder(id, patch) { setOrders((current) => current.map((order) => order.id === id ? { ...order, ...patch } : order)); }
  function cancelOrder(id) { updateOrder(id, { status: "Cancelled" }); }
  async function removeOrder(id) {
    const deletedIds = [...new Set([...getDeletedOrderIds(), id])];
    window.localStorage.setItem(ORDER_DELETED_KEY, JSON.stringify(deletedIds));
    try {
      const response = await fetch(`/api/orders?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok || !Array.isArray(result.value)) throw new Error(result.message || "Không thể xóa đơn trên server");
      const next = result.value;
      setOrdersState(next);
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(ORDER_EVENT, { detail: next }));
      setSyncStatus("shared");
    } catch (error) {
      setSyncStatus("local");
      throw error;
    }
  }
  function confirmOrder(id, staffName = "Staff") { setOrders((current) => current.map((order) => { if (order.id !== id) return order; const next = { ...order, confirmedByStaff: true, confirmedBy: staffName, status: order.status === "Waiting payment" ? "Confirmed" : order.status, emailLog: [...(order.emailLog || []), emailRecord("Đơn hàng đã được xác nhận", `Nhân viên ${staffName} đã xác nhận đơn ${order.orderNumber}.`)] }; sendOrderEmail(next, "confirmed"); return next; })); }
  function markShipped(id) { setOrders((current) => current.map((order) => { if (order.id !== id) return order; const next = { ...order, status: "Shipping", shippedAt: new Date().toISOString(), emailLog: [...(order.emailLog || []), emailRecord("Đơn hàng đã được gửi", `Đơn ${order.orderNumber} đã được gửi cho đơn vị vận chuyển. Bạn có thể tiếp tục theo dõi trạng thái đơn hàng.`)] }; sendOrderEmail(next, "shipped"); return next; })); }
  function addChatMessage(id, message, from = "customer") { if (!message.trim()) return; setOrders((current) => current.map((order) => order.id === id ? { ...order, unread: from === "customer" ? true : order.unread, chat: [...(order.chat || []), { id: `msg-${Date.now()}`, from, text: message.trim(), at: new Date().toISOString() }] } : order)); }

  return { orders, addOrder, updateOrder, cancelOrder, removeOrder, confirmOrder, markShipped, addChatMessage, syncStatus };
}
