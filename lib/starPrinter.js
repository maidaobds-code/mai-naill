"use client";
import { printerCapabilities, passPrntReceiptHtml, passPrntImageHtml, passPrntUrl } from "./mobilePrinter.js";
import { renderReceiptCanvas } from "./receiptImage.js";
import { receiptRows } from "./receiptLayout.js";

const PRINTER_KEY = "nail-japan-printer-settings";

// Shop details printed on receipts. A sale's own snapshot wins (name/address
// at the time of sale); fields it lacks — e.g. the tax number on sales made
// before that field existed — come from the current settings.
export function receiptStore(store = {}) {
  let current = {};
  if (typeof window !== "undefined") {
    try { current = JSON.parse(window.localStorage.getItem("nail-japan-settings")) || {}; } catch { current = {}; }
  }
  const merged = { ...current };
  for (const [key, value] of Object.entries(store || {})) if (value !== undefined && value !== null && value !== "") merged[key] = value;
  return merged;
}

// The receipt logo is only the image uploaded in the printer settings
// ("Ảnh logo riêng trên hóa đơn"); without it no logo is printed.
export function receiptLogoUrl() {
  return getPrinterSettings().printerLogoUrl || "";
}

// Adds the Japanese menu name to lines saved before POS kept it, looked up in
// the cached service/product catalog by id (or by any of its names).
export function receiptSale(sale = {}) {
  if (typeof window === "undefined" || !(sale.lines || []).some((line) => !line.nameJa)) return sale;
  const read = (key) => { try { const value = JSON.parse(window.localStorage.getItem(key)); return Array.isArray(value) ? value : []; } catch { return []; } };
  const catalog = [...read("nail-japan-services"), ...read("nail-japan-products")].filter((item) => item?.nameJa);
  const find = (line) => catalog.find((item) => line.sourceId && String(item.id) === String(line.sourceId))
    || catalog.find((item) => [item.name, item.nameVi, item.nameJa, item.nameEn].includes(line.name));
  return { ...sale, lines: sale.lines.map((line) => line.nameJa ? line : { ...line, nameJa: find(line)?.nameJa || "" }) };
}

// iPad/iPhone default to Star PassPRNT (the system print dialog cannot reach
// the mPOP there) until someone picks a method in the printer dialog.
function withDeviceDefault(value) {
  const settings = value && typeof value === "object" ? value : { mode: "system", identifier: "", model: "" };
  if (settings.modeChosen || (settings.mode && settings.mode !== "system")) return settings;
  if (typeof navigator === "undefined" || !printerCapabilities({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints }).ios) return settings;
  return { ...settings, mode: "passprnt", identifier: "", model: settings.model || "mPOP POP10" };
}

export function getPrinterSettings() {
  if (typeof window === "undefined") return { mode: "system", identifier: "", model: "" };
  try { return withDeviceDefault(JSON.parse(localStorage.getItem(PRINTER_KEY))); }
  catch { return withDeviceDefault(null); }
}

export function savePrinterSettings(value) {
  localStorage.setItem(PRINTER_KEY, JSON.stringify(value));
  window.dispatchEvent(new CustomEvent("nail-japan-printer-updated", { detail: value }));
}

export async function loadPrinterSettings() {
  const local = getPrinterSettings();
  try { const response = await fetch("/api/printer-settings", { cache: "no-store" }); const result = await response.json().catch(() => ({})); if (response.ok && result.ok) { const {mode,identifier,model,...shared}=result.value||{}; const next = { ...local, ...shared }; savePrinterSettings(next); return next; } } catch {}
  return local;
}

export async function syncPrinterSettings(value) {
  savePrinterSettings(value);
  const response = await fetch("/api/printer-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({printerLogoUrl:value.printerLogoUrl||""}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || "Không thể lưu cài đặt máy in lên Supabase.");
  const next={...value,printerLogoUrl:result.value?.printerLogoUrl??value.printerLogoUrl};
  savePrinterSettings(next);
  return next;
}

export function currentPrinterCapabilities() {
 if(typeof navigator==="undefined")return printerCapabilities();
 return printerCapabilities({userAgent:navigator.userAgent,maxTouchPoints:navigator.maxTouchPoints,usb:Boolean(navigator.usb),secure:typeof window!=="undefined"&&window.isSecureContext});
}
export function supportsStarUsb(){return currentPrinterCapabilities().usb;}
export function isStarWebPrntBrowser() {
  return typeof navigator !== "undefined" && /StarWebPRNTBrowser\//i.test(navigator.userAgent);
}

let webPrntScripts;
function loadWebPrntScripts() {
  if (typeof window === "undefined") return Promise.reject(new Error("Trình duyệt không hỗ trợ in."));
  if (window.StarWebPrintBuilder && window.StarWebPrintTrader) return Promise.resolve();
  if (!webPrntScripts) webPrntScripts = ["StarWebPrintBuilder", "StarWebPrintTrader"].reduce((previous, name) => previous.then(() => new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `/vendor/star-webprnt/${name}.js`;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Không tải được Star webPRNT SDK: ${name}.`));
    document.head.appendChild(script);
  })), Promise.resolve()).catch((error) => { webPrntScripts = null; throw error; });
  return webPrntScripts;
}

export async function printWebPrntReceipt(sale, store, { openDrawer = false, documentType = "receipt" } = {}) {
  if (!isStarWebPrntBrowser()) throw new Error("Hãy mở website trong ứng dụng Star webPRNT Browser để in qua Bluetooth.");
  await loadWebPrntScripts();
  const shop = receiptStore(store);
  const builder = new window.StarWebPrintBuilder();
  let request = builder.createInitializationElement();
  try {
    const canvas = await renderReceiptCanvas(sale, shop, { documentType, logoUrl: receiptLogoUrl() });
    request += builder.createBitImageElement({ context: canvas.getContext("2d"), x: 0, y: 0, width: canvas.width, height: canvas.height });
  } catch {
    // Fallback when no picture can be drawn: the same rows as printer text.
    for (const row of receiptRows(sale, shop, documentType)) {
      if (row.type === "text") request += builder.createAlignmentElement({ position: row.align === "left" ? "left" : "center" }) + builder.createTextElement({ codepage: "utf8", data: `${row.text}\n`, emphasis: Boolean(row.bold) });
      else if (row.type === "pair") request += builder.createAlignmentElement({ position: "left" }) + builder.createTextElement({ codepage: "utf8", data: textLine(row.left, row.right), emphasis: Boolean(row.bold) });
      else if (row.type === "rule") request += builder.createTextElement({ codepage: "utf8", data: "--------------------------------\n" });
      else if (row.type === "gap") request += builder.createFeedElement({ line: 1 });
    }
  }
  request += builder.createFeedElement({ line: 1 });
  if (openDrawer) request += builder.createPeripheralElement({ channel: 1, on: 200, off: 200 });
  request += builder.createCutPaperElement({ type: "partial", feed: true });
  return new Promise((resolve, reject) => {
    const trader = new window.StarWebPrintTrader({ url: "http://localhost:8001/StarWebPRNT/SendMessage", timeout: 30000 });
    trader.onReceive = (response) => {
      if (String(response.traderSuccess).toLowerCase() !== "true" || trader.isOffLine({ traderStatus: response.traderStatus }) || trader.isPaperEnd({ traderStatus: response.traderStatus })) reject(new Error(`Star mPOP chưa in được: ${response.traderCode || "offline / hết giấy"}.`));
      else resolve({ printed: true });
    };
    trader.onError = (response) => reject(new Error(`Không kết nối được Star mPOP (${response.status || "connection"}).`));
    trader.onTimeout = () => reject(new Error("Star mPOP không phản hồi trong 30 giây."));
    try { trader.sendMessage({ request }); } catch (error) { reject(error); }
  });
}

export async function discoverStarUsb() {
  if (!supportsStarUsb()) throw new Error("WebUSB is not supported in this browser.");
  const { StarDeviceDiscoveryManager, InterfaceType } = await import("star-io10-web/src/index.js");
  const manager = new StarDeviceDiscoveryManager(InterfaceType.Usb);
  let result = null;
  manager.onPrinterFound = async (printer) => {
    const information = await printer.getInformation();
    result = { mode: "star-usb", identifier: printer.connectionSettings.identifier || "", model: String(information.model || "mPOP") };
    await printer.dispose();
  };
  await manager.discover();
  if (!result) throw new Error("No Star printer was selected.");
  savePrinterSettings(result);
  return result;
}

// Full-width (Japanese) characters take two columns on a 32-column printer.
function textLine(left, right, width = 32) {
  const columns = (value) => [...String(value)].reduce((sum, char) => sum + (/[　-鿿＀-￯]/.test(char) ? 2 : 1), 0);
  return `${left}${" ".repeat(Math.max(1, width - columns(left) - columns(right)))}${right}\n`;
}

async function receiptCommands(sale, store, openDrawer, documentType) {
  const { StarXpandCommand } = await import("star-io10-web/src/index.js");
  const shop = receiptStore(store);
  const canvas = await renderReceiptCanvas(sale, shop, { documentType, logoUrl: receiptLogoUrl() });
  const printer = new StarXpandCommand.PrinterBuilder()
    .styleAlignment(StarXpandCommand.Printer.Alignment.Center)
    .actionPrintImage(new StarXpandCommand.Printer.ImageParameter(canvas.toDataURL("image/png"), canvas.width))
    .actionFeedLine(1)
    .actionCut(StarXpandCommand.Printer.CutType.Partial);
  let document = new StarXpandCommand.DocumentBuilder().settingPrintableArea(48).addPrinter(printer);
  if (openDrawer) document = document.addDrawer(new StarXpandCommand.DrawerBuilder().actionOpen(new StarXpandCommand.Drawer.OpenParameter().setChannel(StarXpandCommand.Drawer.Channel.No1)));
  return new StarXpandCommand.StarXpandCommandBuilder().addDocument(document).getCommands();
}

export async function printStarReceipt(sale, store, { openDrawer = false, documentType = "receipt" } = {}) {
  sale = receiptSale(sale);
  const saved = getPrinterSettings();
  if (saved.mode === "webprnt") return printWebPrntReceipt(sale, store, { openDrawer, documentType });
  if(saved.mode === "passprnt") {
    const shop = receiptStore(store);
    let url = "";
    // Preferred: the same picture as the other printers. Fallback: HTML text.
    try {
      const canvas = await renderReceiptCanvas(sale, shop, { documentType, logoUrl: receiptLogoUrl() });
      url = passPrntUrl(passPrntImageHtml(canvas.toDataURL("image/png")), window.location.href, openDrawer);
    } catch {
      url = passPrntUrl(passPrntReceiptHtml(sale, shop, documentType), window.location.href, openDrawer);
    }
    window.sessionStorage.setItem("nail-japan-print-return-page",window.sessionStorage.getItem("nail-japan-active-page")||"POS / Checkout");
    window.location.assign(url);
    return {handedOff:true};
  }
  if (saved.mode !== "star-usb" || !saved.identifier) throw new Error("Star USB printer is not connected.");
  const { StarPrinterFactory, StarConnectionSettings, InterfaceType } = await import("star-io10-web/src/index.js");
  const connection = new StarConnectionSettings();
  connection.interfaceType = InterfaceType.Usb;
  connection.identifier = saved.identifier;
  const factory = new StarPrinterFactory();
  const printer = factory.createStarPrinter(connection);
  try {
    await printer.open();
    await printer.print(await receiptCommands(sale, store, openDrawer, documentType));
  } finally {
    try { await printer.close(); } catch {}
    await printer.dispose();
    factory.dispose();
  }
}

export function openWebPrnt() {
  const target = encodeURIComponent(window.location.href);
  window.location.href = `webprnt://starmicronics.com/open?url=${target}`;
}
