// One receipt layout shared by every way of printing (browser preview, Star
// mPOP over USB / webPRNT / PassPRNT), so the paper always matches what the
// preview shows. Pure data: no DOM, safe to use on the server and in tests.
// Printed receipts are always Japanese, regardless of the app language.

export function receiptYen(value) {
  return `¥${Math.round(Number(value || 0)).toLocaleString("ja-JP")}`;
}

function lineTotal(line) {
  const gross = Number(line.quantity || 1) * Number(line.unitPrice || 0);
  const discount = line.discountType === "percent" ? Math.round(gross * Number(line.discountValue || 0) / 100) : Number(line.discountValue || 0);
  return Math.max(0, gross - discount);
}

function num(value, fallback) {
  const parsed = Number(value);
  return value !== undefined && value !== null && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
}

// Fills in whatever the sale record does not carry (drafts, older records).
export function receiptTotals(sale = {}, store = {}) {
  const lines = sale.lines || [];
  const subtotal = num(sale.subtotal, lines.reduce((sum, line) => sum + lineTotal(line), 0));
  const discount = num(sale.orderDiscount, sale.orderDiscountType === "percent" ? Math.round(subtotal * Number(sale.orderDiscountValue || 0) / 100) : Number(sale.orderDiscountValue || 0));
  const taxRate = num(sale.taxSnapshot?.rate, num(store.taxRate, 10));
  const taxMode = sale.taxSnapshot?.mode || store.taxMode || "exclusive";
  const taxable = Math.max(0, subtotal - discount);
  const tax = num(sale.tax, taxMode === "inclusive" ? Math.round(taxable - taxable / (1 + taxRate / 100)) : Math.round(taxable * taxRate / 100));
  const total = num(sale.total, taxMode === "inclusive" ? taxable : taxable + tax);
  const payments = (sale.payments || []).filter((payment) => payment.confirmed !== false);
  const paid = num(sale.paid, payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
  const cashReceived = num(sale.cashReceived, payments.filter((payment) => payment.method === "cash").reduce((sum, payment) => sum + Number(payment.received || payment.amount || 0), 0));
  const remaining = Math.max(0, num(sale.remaining, total - paid));
  const change = num(sale.change, Math.max(0, cashReceived - total));
  // Discount comes off first; tax is then charged on what is left (taxable).
  return { lines, subtotal, discount, taxable, taxRate, taxMode, tax, total, taxBase: Math.max(0, total - tax), paid, cashReceived, remaining, change };
}

// Receipts are Japanese only: Japanese menu name when known, and Japanese
// payment names for the built-in methods (custom ones keep their own label).
const PAYMENT_JA = { cash: "現金", card: "クレジットカード", credit: "クレジットカード", paypay: "PayPay", transfer: "銀行振込", bank: "銀行振込", qr: "QR決済", other: "その他" };
export function itemName(line = {}) {
  return String(line.nameJa || line.snapshot?.nameJa || line.name || "").trim();
}
export function paymentText(sale = {}) {
  const payments = (sale.payments || []).filter((payment) => payment.confirmed !== false && Number(payment.amount || 0) > 0);
  if (payments.length) return [...new Set(payments.map((payment) => PAYMENT_JA[payment.method] || payment.label || payment.method))].join(" + ");
  const text = String(sale.paymentMethodText || "");
  return text.replace(/Tiền mặt/gi, "現金").replace(/Thẻ( tín dụng)?/gi, "クレジットカード").replace(/Chuyển khoản/gi, "銀行振込").replace(/Khác/gi, "その他");
}

export function discountText(sale = {}) {
  return sale.orderDiscountType === "percent" && Number(sale.orderDiscountValue || 0) > 0 ? `割引 (${sale.orderDiscountValue}%)` : "割引";
}

// Under the item list: discount, then the subtotal after discount, then the
// tax at the rate set in Settings (e.g. "消費税 10%"), so the maths reads top
// to bottom: items − 割引 = 小計, 小計 × rate = 消費税, 小計 + 消費税 = 合計.
// With tax-inclusive prices the tax is already inside 小計 (内消費税).
export function taxRows(sale, t) {
  const rows = [];
  if (t.discount > 0) rows.push([discountText(sale), `- ${receiptYen(t.discount)}`]);
  rows.push(["小計", receiptYen(t.taxable)]);
  rows.push([`${t.taxMode === "inclusive" ? "内消費税" : "消費税"} ${t.taxRate}%`, receiptYen(t.tax)]);
  return rows;
}

export function taxNumberText(store = {}) {
  const value = String(store.invoiceNumber || "").trim();
  return value ? `登録番号 ${value}` : "";
}

export function phoneText(store = {}) {
  const value = String(store.phone || "").trim();
  return value ? `TEL ${value}` : "";
}

function dateText(sale, withTime) {
  const date = new Date(sale.issuedAt || Date.now());
  return withTime ? date.toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString("ja-JP");
}

// Rows: logo | text {text, align, size, bold} | pair {left, right, size, bold} | rule | gap
export function receiptRows(sale = {}, store = {}, documentType = "receipt", { logo = false } = {}) {
  const t = receiptTotals(sale, store);
  const rows = [];
  const text = (value, extra = {}) => { if (String(value || "").trim()) rows.push({ type: "text", text: String(value), align: "center", size: "s", ...extra }); };
  const pair = (left, right, extra = {}) => rows.push({ type: "pair", left: String(left || ""), right: String(right || ""), size: "m", ...extra });
  const number = sale.receiptNumber || sale.orderNumber || "POS";

  if (logo) rows.push({ type: "logo" });
  text(store.salonName || "Mai Beauty Salon", { size: "l", bold: true });
  text(store.address);
  text(phoneText(store));
  text(taxNumberText(store));
  rows.push({ type: "gap" });

  if (documentType === "ryoshusho") {
    text("領収書", { size: "xl", bold: true });
    rows.push({ type: "gap" });
    pair(sale.customer || "", "様", { size: "l", underline: true });
    rows.push({ type: "gap" });
    pair(dateText(sale, false), `No. ${number}`, { size: "s" });
    rows.push({ type: "rule", strong: true });
    pair("金額", receiptYen(t.total), { size: "xl", bold: true });
    rows.push({ type: "rule", strong: true });
    pair("但し書き", "ネイルサービス代として", { size: "s" });
    text("上記正に領収いたしました", { size: "s", align: "left" });
    rows.push({ type: "rule" });
    for (const [label, value] of taxRows(sale, t)) pair(label, value, { size: "s" });
    pair("お支払い方法", paymentText(sale) || "現金", { size: "s" });
    return rows;
  }

  pair(dateText(sale, true), `#${number}`, { size: "s" });
  rows.push({ type: "rule" });
  for (const line of t.lines) { const quantity = Number(line.quantity || 1); pair(itemName(line), `${quantity > 1 ? `×${quantity}  ` : ""}${receiptYen(lineTotal(line))}`); }
  rows.push({ type: "rule" });
  for (const [label, value] of taxRows(sale, t)) pair(label, value);
  pair("合計", receiptYen(t.total), { size: "l", bold: true });
  if (t.cashReceived > 0) pair("お預かり", receiptYen(t.cashReceived));
  if (paymentText(sale)) pair(paymentText(sale), receiptYen(t.paid));
  if (t.remaining > 0) pair("残額", receiptYen(t.remaining));
  pair("お釣り", receiptYen(t.change));
  rows.push({ type: "gap" });
  text("ありがとうございました", { size: "s" });
  return rows;
}
