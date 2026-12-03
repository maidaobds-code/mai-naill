"use client";

import { supabaseReady, uploadDataUrl } from "./supabaseBrowser.js";

// Phone photos are often 3–8 MB. Every time a page shows one it is
// downloaded from Supabase again, so shrink images in the browser before
// they are uploaded: longest side <= maxSize, re-encoded as WebP.

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Không đọc được ảnh"));
    image.src = src;
  });
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const [meta, base64] = dataUrl.split(",");
  const mime = meta.match(/data:(.*?);base64/)?.[1] || "application/octet-stream";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

export async function shrinkImageDataUrl(dataUrl, { maxSize = 1200, quality = 0.82 } = {}) {
  if (typeof document === "undefined" || !/^data:image\/(png|jpe?g|webp);base64,/i.test(String(dataUrl || ""))) return dataUrl;
  try {
    const image = await loadImage(dataUrl);
    const scale = Math.min(1, maxSize / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    let output = canvas.toDataURL("image/webp", quality);
    // Very old Safari cannot encode WebP; JPEG is only safe for JPEG sources
    // (a PNG with transparency would get a black background).
    if (!output.startsWith("data:image/webp")) output = /^data:image\/jpe?g/i.test(dataUrl) ? canvas.toDataURL("image/jpeg", quality) : dataUrl;
    return output.length < dataUrl.length ? output : dataUrl;
  } catch {
    return dataUrl;
  }
}

export async function shrinkImageFile(file, options) {
  if (!file || !/^image\/(png|jpe?g|webp)$/i.test(file.type)) return file;
  const original = await readAsDataUrl(file);
  const shrunk = await shrinkImageDataUrl(original, options);
  if (shrunk === original) return file;
  const blob = dataUrlToBlob(shrunk);
  const extension = blob.type === "image/webp" ? "webp" : "jpg";
  return new File([blob], `${String(file.name || "image").replace(/\.[^.]+$/, "")}.${extension}`, { type: blob.type });
}

// Turns an image picked in the browser (a data: URL) into a Storage URL.
// Before, without a Google/Supabase session the base64 image was saved inside
// the catalog/staff JSON itself, making every read of that list huge.
export async function uploadImageDataUrl(dataUrl, kind, fileName = "image") {
  if (!String(dataUrl || "").startsWith("data:")) return dataUrl;
  const shrunk = await shrinkImageDataUrl(dataUrl);
  try {
    if (supabaseReady()) return await uploadDataUrl(shrunk, kind, fileName);
    const body = new FormData();
    const blob = dataUrlToBlob(shrunk);
    body.append("file", new File([blob], fileName, { type: blob.type }));
    body.append("kind", String(kind || "image").replace(/[^a-z0-9-]/gi, "-").slice(0, 40));
    const response = await fetch("/api/image-upload", { method: "POST", credentials: "include", body });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.url) throw new Error(result.message || "Upload failed");
    return result.url;
  } catch {
    // Saving must still work if the upload is refused; at least keep the
    // smaller version.
    return shrunk;
  }
}
