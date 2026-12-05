import { escapeHtml } from "./webText.js";
import { receiptRows } from "./receiptLayout.js";
export function printerCapabilities({userAgent="",maxTouchPoints=0,usb=false,secure=true}={}) {
 const ios=/iPad|iPhone|iPod/i.test(userAgent)||(/Macintosh/i.test(userAgent)&&maxTouchPoints>1);
 const android=/Android/i.test(userAgent);
 return {ios,android,mobile:ios||android,usb:secure&&usb&&!ios&&!android&&/Chrome|Chromium|Edg/i.test(userAgent)};
}
// Text fallback, used only when the receipt picture cannot be drawn. Same
// rows as the preview and the picture (receiptLayout.js).
export function passPrntReceiptHtml(sale={},store={},documentType="receipt") {
 const text=value=>escapeHtml(String(value??""));
 const sizes={s:15,m:17,l:21,xl:27};
 const body=receiptRows(sale,store,documentType).map(row=>{
  const style=`font-size:${sizes[row.size]||17}px;${row.bold?"font-weight:bold;":""}`;
  if(row.type==="rule")return `<hr style="border:0;border-top:${row.strong?3:2}px solid #000;margin:8px 0">`;
  if(row.type==="gap")return `<div style="height:8px"></div>`;
  if(row.type==="text")return `<p style="${style}text-align:${row.align==="left"?"left":"center"}">${text(row.text)}</p>`;
  if(row.type==="pair")return `<table style="${style}${row.underline?"border-bottom:2px solid #000;":""}"><tr><td>${text(row.left)}</td><td class="money">${text(row.right)}</td></tr></table>`;
  return "";
 }).join("");
 return `<!doctype html><html><head><meta charset="utf-8"><style>body{width:372px;margin:0;padding:6px;font-family:sans-serif;color:#000}p{margin:2px 0;white-space:pre-wrap;word-break:break-word}table{width:100%;border-collapse:collapse;margin:2px 0}td{padding:1px 0;vertical-align:top}.money{text-align:right;white-space:nowrap;padding-left:8px}</style></head><body>${body}</body></html>`;
}
export function passPrntImageHtml(dataUrl) {
 if(!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(dataUrl)))throw Error("Invalid receipt image");
 return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}img{display:block;width:100%}</style></head><body><img src="${dataUrl}"></body></html>`;
}
export function passPrntUrl(html, returnUrl, openDrawer=false) {
 const back=new URL(returnUrl);if(!['https:','http:'].includes(back.protocol))throw Error("Địa chỉ quay lại không hợp lệ");
 // Do not copy login/assignment tokens into another app's callback URL.
 const callback=back.origin+back.pathname;
 const encode=value=>encodeURIComponent(value).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
 const query={back:callback,html,size:'384',drawer:openDrawer?'after':'off',popup:'disable'};
 const url='starpassprnt://v1/print/nopreview?'+Object.entries(query).map(([key,value])=>`${key}=${encode(String(value))}`).join('&');
 if(url.length>250000)throw Error("Hóa đơn quá dài để chuyển sang ứng dụng in. Hãy dùng máy tính hoặc in hệ thống.");
 return url;
}
export function printCallback(url) {
 const params=new URL(url).searchParams;const code=params.get('passprnt_code');if(code===null)return null;
 return {ok:code==='0',code,message:code==='0'?'Star PassPRNT báo in thành công.':`Star PassPRNT báo lỗi ${code}. Kiểm tra máy in đã bật, giấy và kết nối trong ứng dụng Star.`};
}
