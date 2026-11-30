// Best-effort in-memory limiter. On serverless each instance has its own
// memory, so this slows brute force down rather than guaranteeing a hard cap.
const buckets = new Map();

export function clientIp(request) {
  return String(request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "unknown").split(",")[0].trim();
}

export function rateLimited(key, { limit = 10, windowMs = 15 * 60 * 1000 } = {}) {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [name, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(name);
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

export function tooManyRequests() {
  return Response.json({ ok: false, message: "Thử quá nhiều lần. Vui lòng đợi 15 phút rồi thử lại." }, { status: 429 });
}
