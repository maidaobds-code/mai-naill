import assert from "node:assert/strict";
import { detailFields, nailieBookingDetails, parseHotReservationText } from "../../automation/booking-details.mjs";

// SALON BOARD popup: label lines followed by values, total with tax note.
const popup = parseHotReservationText(`予約詳細
お客様名
山田 花子 様
予約日時
2026/12/05 14:00～15:30
スタッフ
Mai
メニュー
【定額】ワンカラージェル ¥6,000
ストーン追加 ¥1,100
予約時合計金額
¥7,100（税込）
ご要望
なし`);
assert.deepEqual(popup.items, [{ name: "【定額】ワンカラージェル", price: 6000 }, { name: "ストーン追加", price: 1100 }]);
assert.equal(popup.price, 7100);

// Same-line labels; coupon instead of menu; points must not win over the total.
const inline = parseHotReservationText("クーポン：【新規】ハンドジェル 3,980円\n利用ポイント 500円\n合計金額 3,480円");
assert.deepEqual(inline.items, [{ name: "【新規】ハンドジェル", price: 3980 }]);
assert.equal(inline.price, 3480);

// Nothing recognisable -> nothing sent (stored values are kept).
assert.deepEqual(parseHotReservationText("山田 花子 様\n14:00-15:30"), { items: [], price: null });
assert.deepEqual(detailFields({ items: [], price: null }), {});

// Nailie API record: per-order prices, total from the booking when present.
const nailie = nailieBookingDetails({ totalPrice: 8800, orders: [{ serviceName: "パラジェル", price: "6,600" }, { service: { name: "オフ", price: 2200 } }] });
assert.deepEqual(nailie, { items: [{ name: "パラジェル", price: 6600 }, { name: "オフ", price: 2200 }], price: 8800 });
assert.deepEqual(nailieBookingDetails({ orders: [{ serviceName: "ケア" }] }), { items: [{ name: "ケア", price: null }], price: null });
assert.deepEqual(detailFields(nailie), { items: nailie.items, service: "パラジェル, オフ", price: 8800 });
console.log("PASS HOT/Nailie menu and price parsing");
