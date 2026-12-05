// Menu and price of external bookings, so the POS can prefill checkout.
// Pure functions (no browser), shared by the HOT and Nailie workers.

function toYen(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(String(value).replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function firstYen(text) {
  const match = String(text || "").match(/[¥￥]\s*([\d,]+)|([\d,]{3,})\s*円/);
  return match ? toYen(match[1] || match[2]) : null;
}

// Labels shown in the SALON BOARD reservation popup / detail page.
const MENU_LABELS = /^(メニュー|予約メニュー|クーポン|クーポン名|利用クーポン|施術メニュー|コース)\s*[:：]?\s*/;
const PRICE_LABELS = /(予約時合計金額|合計金額|お支払い予定金額|お支払予定金額|お会計予定金額|施術金額|予約金額|料金|金額|合計)/;
const OTHER_LABELS = /^(お客様名|氏名|顧客|予約日時|来店日時|日時|スタッフ|担当|指名|設備|ポイント|利用ポイント|ギフト券|要望|ご要望|メモ|備考|電話|TEL|予約番号|予約経路|ステータス|来店回数|性別|施術時間|所要時間|メールアドレス)/;

// Reads menu names and the total from the text of a HOT reservation view.
// Lines look like "メニュー  ワンカラー ¥6,000" or a label line followed by
// value lines. Returns { items: [{name, price}], price } (price may be null).
export function parseHotReservationText(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const items = [];
  let price = null;
  let inMenu = false;
  for (const line of lines) {
    if (MENU_LABELS.test(line)) {
      inMenu = true;
      const rest = line.replace(MENU_LABELS, "").trim();
      if (rest) addItem(rest);
      continue;
    }
    if (PRICE_LABELS.test(line) && !MENU_LABELS.test(line)) {
      inMenu = false;
      const value = firstYen(line);
      // Prefer the reservation total over other amounts (points, coupons).
      if (value !== null && (price === null || /合計|お支払|お会計|予約時/.test(line))) price = value;
      continue;
    }
    if (OTHER_LABELS.test(line)) { inMenu = false; continue; }
    if (inMenu) addItem(line);
  }
  function addItem(raw) {
    const value = firstYen(raw);
    const name = raw.replace(/[¥￥]\s*[\d,]+|[\d,]{3,}\s*円|\(税込\)|（税込）|税込/g, "").replace(/^[・\-－●■◆]\s*/, "").trim();
    if (!name || /^(なし|-|―)$/.test(name) || name.length > 80) return;
    items.push({ name, price: value });
  }
  const unique = items.filter((item, index) => items.findIndex((other) => other.name === item.name) === index);
  if (price === null && unique.length && unique.every((item) => item.price)) price = unique.reduce((sum, item) => sum + item.price, 0);
  return { items: unique, price };
}

// Nailie API booking record -> menu items and total. Field names vary by
// API version, so several known spellings are tried.
export function nailieBookingDetails(record = {}) {
  const orders = Array.isArray(record.orders) ? record.orders : [];
  const items = orders.map((order) => ({
    name: String(order.serviceName || order.service?.name || order.menuName || order.name || "").trim(),
    price: toYen(order.price ?? order.servicePrice ?? order.totalPrice ?? order.amount ?? order.fee ?? order.service?.price),
  })).filter((item) => item.name);
  const total = toYen(record.totalPrice ?? record.totalAmount ?? record.price ?? record.amount ?? record.totalFee ?? record.payment?.amount);
  const sum = items.length && items.every((item) => item.price) ? items.reduce((value, item) => value + item.price, 0) : null;
  return { items, price: total ?? sum };
}

// Booking fields to send: only what is known, so a scan without details
// never wipes menu/price that were stored earlier.
export function detailFields(details) {
  const fields = {};
  if (details?.items?.length) {
    fields.items = details.items.map((item) => ({ name: item.name, price: item.price ?? null }));
    fields.service = details.items.map((item) => item.name).join(", ");
  }
  if (details?.price) fields.price = details.price;
  return fields;
}
