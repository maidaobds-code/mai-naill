// Older versions of the app saved product/service images and staff avatars
// as base64 data: URLs *inside* the app_kv JSON documents when the browser
// had no Supabase (Google) session. Every read of those lists then downloaded
// all the images again. This moves such images to Storage once, server-side,
// and replaces them with normal URLs — no one has to re-save anything.

import { createHash } from "node:crypto";
import { detectImageType } from "./imageUpload.js";

export const INLINE_IMAGE_KEYS = new Set([
  "nail-japan-products",
  "nail-japan-services",
  "nail-japan-booking-options",
  "nail-japan-staff",
  "nail-japan-settings",
  "nail-japan-accounts-v1",
]);

const BUCKET = "mai-beauty-assets";
const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i;
const MIN_LENGTH = 512;
const MAX_BYTES = 8 * 1024 * 1024;

export function hasInlineImage(value) {
  return value !== null && value !== undefined && JSON.stringify(value).includes('"data:image/');
}

async function uploadInlineImage(dataUrl, folder, { supabaseUrl, serviceKey }) {
  const buffer = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  if (!buffer.length || buffer.length > MAX_BYTES) return null;
  // Only real PNG/JPEG/WebP bytes are stored, with the type taken from the
  // bytes themselves (same rule as normal uploads).
  const type = detectImageType(buffer);
  if (!type) return null;
  const extension = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  // Named by content hash: repeated or concurrent migrations reuse one file.
  const name = createHash("sha256").update(buffer).digest("hex").slice(0, 40);
  const path = `public/inline/${folder}/${name}.${extension}`;
  const response = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    cache: "no-store",
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": type, "x-upsert": "true", "cache-control": "max-age=31536000" },
    body: buffer,
  });
  if (!response.ok) return null;
  return `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`;
}

// Returns a copy of value with every inline image replaced by its Storage
// URL. Images that cannot be uploaded are left untouched.
export async function replaceInlineImages(value, folder, config) {
  const uploads = new Map();
  let changed = 0;
  let failed = 0;
  async function walk(node) {
    if (typeof node === "string") {
      if (node.length < MIN_LENGTH || !DATA_IMAGE.test(node)) return node;
      if (!uploads.has(node)) uploads.set(node, uploadInlineImage(node, folder, config).catch(() => null));
      const url = await uploads.get(node);
      if (url) { changed += 1; return url; }
      failed += 1;
      return node;
    }
    if (Array.isArray(node)) {
      const out = [];
      for (const item of node) out.push(await walk(item));
      return out;
    }
    if (node && typeof node === "object") {
      const out = {};
      for (const [key, item] of Object.entries(node)) out[key] = await walk(item);
      return out;
    }
    return node;
  }
  return { value: await walk(value), changed, failed };
}
