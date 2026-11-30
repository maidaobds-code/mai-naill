// Uploads land in a public bucket, so only real raster images are accepted.
// The stored content-type comes from the file's magic bytes, never from the
// client, which prevents serving HTML/SVG with script from the bucket.

export async function readImage(file, maxSize = 8 * 1024 * 1024) {
  if (!file || typeof file.arrayBuffer !== "function") return { error: "Vui lòng chọn ảnh." };
  if (file.size > maxSize) return { error: `Ảnh phải nhỏ hơn ${Math.round(maxSize / 1024 / 1024)} MB.` };
  const buffer = Buffer.from(await file.arrayBuffer());
  const type = detectImageType(buffer);
  if (!type) return { error: "Chỉ hỗ trợ ảnh JPG, PNG hoặc WebP." };
  return { buffer, type, extension: type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg" };
}

export function detectImageType(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return "";
}
