"use client";
// Draws the shared receipt layout (receiptLayout.js) onto a canvas at the
// printer's real resolution (mPOP: 384 dots = 48 mm). Printing that picture
// makes the paper look exactly like the preview — logo, Japanese text and
// right-aligned prices included — instead of plain printer text, where
// full-width Japanese characters break the column alignment.

import { receiptRows } from "./receiptLayout.js";

// Latin font first: it has every Vietnamese accent (Japanese fonts lack
// letters like "ắ"); Japanese characters fall through to the Japanese fonts.
const FONT = '"Helvetica Neue", Arial, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "YuGothic", "Meiryo", "Noto Sans JP", sans-serif';
// Thermal paper loses thin strokes: every line is bold, headings heavier.
const SIZES = { s: 22, m: 25, l: 31, xl: 40 };
const PAD = 6;

function loadImage(url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (!url) { resolve(null); return; }
    const image = new Image();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    image.crossOrigin = "anonymous";
    image.onload = () => { clearTimeout(timer); resolve(image); };
    image.onerror = () => { clearTimeout(timer); resolve(null); };
    image.src = url;
  });
}

function wrap(ctx, text, maxWidth) {
  const out = [];
  let current = "";
  // Grapheme clusters, so Vietnamese accents stay on their letter.
  const chars = typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(String(text).normalize("NFC"))].map((part) => part.segment) : [...String(text).normalize("NFC")];
  for (const char of chars) {
    const next = current + char;
    if (current && ctx.measureText(next).width > maxWidth) {
      const space = current.lastIndexOf(" ");
      if (space > 0 && char !== " ") { out.push(current.slice(0, space)); current = current.slice(space + 1) + char; }
      else { out.push(current); current = char === " " ? "" : char; }
    } else current = next;
  }
  if (current || !out.length) out.push(current);
  return out;
}

// Floyd–Steinberg dithering so photos/gradients in the logo stay recognizable
// on a black-and-white thermal printer.
function dither(ctx, x, y, width, height) {
  if (width <= 0 || height <= 0) return;
  const image = ctx.getImageData(x, y, width, height);
  const data = image.data;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < gray.length; i += 1) {
    const alpha = data[i * 4 + 3] / 255;
    gray[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) * alpha + 255 * (1 - alpha);
  }
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      const value = gray[i] < 128 ? 0 : 255;
      const error = gray[i] - value;
      gray[i] = value;
      if (col + 1 < width) gray[i + 1] += error * 7 / 16;
      if (row + 1 < height) {
        if (col > 0) gray[i + width - 1] += error * 3 / 16;
        gray[i + width] += error * 5 / 16;
        if (col + 1 < width) gray[i + width + 1] += error / 16;
      }
    }
  }
  for (let i = 0; i < gray.length; i += 1) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = gray[i]; data[i * 4 + 3] = 255; }
  ctx.putImageData(image, x, y);
}

function threshold(ctx, width, height) {
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    const gray = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) * alpha + 255 * (1 - alpha);
    data[i] = data[i + 1] = data[i + 2] = gray < 185 ? 0 : 255;
    data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

function draw(rows, logo, width) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = 6000;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.textBaseline = "top";
  const inner = width - PAD * 2;
  let y = PAD;
  const font = (row) => `${row.bold ? "900" : "700"} ${SIZES[row.size] || SIZES.m}px ${FONT}`;
  // A thin outline on top of the fill thickens strokes a little more.
  const ink = (value, x, y) => { ctx.fillText(value, x, y); ctx.lineWidth = 0.7; ctx.strokeText(value, x, y); };

  for (const row of rows) {
    const size = SIZES[row.size] || SIZES.m;
    const lineHeight = Math.round(size * 1.32);
    if (row.type === "logo") {
      if (!logo) continue;
      const scale = Math.min(200 / logo.naturalWidth, 150 / logo.naturalHeight, 1.5);
      const w = Math.max(1, Math.round(logo.naturalWidth * scale));
      const h = Math.max(1, Math.round(logo.naturalHeight * scale));
      const x = Math.round((width - w) / 2);
      ctx.drawImage(logo, x, y, w, h);
      dither(ctx, x, y, w, h);
      ctx.fillStyle = "#000";
      y += h + 10;
    } else if (row.type === "gap") {
      y += 10;
    } else if (row.type === "rule") {
      const thickness = row.strong ? 3 : 2;
      y += 6;
      ctx.fillRect(PAD, y, inner, thickness);
      y += thickness + 8;
    } else if (row.type === "text") {
      ctx.font = font(row);
      ctx.textAlign = row.align === "left" ? "left" : "center";
      const x = row.align === "left" ? PAD : width / 2;
      for (const part of wrap(ctx, row.text, inner)) { ink(part, x, y); y += lineHeight; }
      y += 2;
    } else if (row.type === "pair") {
      ctx.font = font(row);
      const rightWidth = ctx.measureText(row.right).width;
      const parts = wrap(ctx, row.left, Math.max(inner * 0.4, inner - rightWidth - 12));
      ctx.textAlign = "left";
      parts.forEach((part, index) => ink(part, PAD, y + index * lineHeight));
      ctx.textAlign = "right";
      ink(row.right, width - PAD, y);
      y += parts.length * lineHeight;
      if (row.underline) { ctx.fillRect(PAD, y + 1, inner, 2); y += 6; }
      y += 3;
    }
  }
  y += PAD + 16;
  const out = document.createElement("canvas");
  out.width = width;
  out.height = Math.ceil(y);
  const outCtx = out.getContext("2d", { willReadFrequently: true });
  outCtx.drawImage(canvas, 0, 0);
  threshold(outCtx, out.width, out.height);
  return out;
}

// Returns a black-and-white canvas of the receipt. A logo that cannot be
// loaded (offline, blocked) is skipped rather than failing the print.
export async function renderReceiptCanvas(sale, store, { documentType = "receipt", logoUrl = "", width = 384 } = {}) {
  if (typeof document === "undefined") throw new Error("Canvas is not available");
  if (document.fonts?.ready) await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  const logo = await loadImage(logoUrl);
  try {
    return draw(receiptRows(sale, store, documentType, { logo: Boolean(logo) }), logo, width);
  } catch (error) {
    // A logo served without CORS taints the canvas; print without it.
    if (!logo) throw error;
    return draw(receiptRows(sale, store, documentType, { logo: false }), null, width);
  }
}
