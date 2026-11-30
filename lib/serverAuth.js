import { createHash, createHmac, timingSafeEqual, randomBytes, scryptSync } from "node:crypto";

const COOKIE_NAME = "nail_admin_session";
const STAFF_COOKIE_NAME = "nail_staff_session";
const OWNER_COOKIE_NAME = "nail_owner_session";
// Keep owner, staff, and admin signed in across overnight computer restarts.
// Explicit logout still clears the cookie, and rotating ADMIN_SESSION_SECRET invalidates signatures.
const MAX_AGE = 60 * 60 * 24 * 30;
const LEGACY_PASSWORD_SALT = "mai-beauty-salon-demo-v1";
const SCRYPT_PREFIX = "scrypt$";

let warnedShortSecret = false;
function secret() {
  const value = process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASS || "";
  // A short secret lets anyone holding one cookie brute-force the signing key
  // offline. Warn loudly instead of locking every user out of an existing deployment.
  if (value && value.length < 32 && !warnedShortSecret) {
    warnedShortSecret = true;
    console.warn("[security] ADMIN_SESSION_SECRET should be a random value of at least 32 characters.");
  }
  return value;
}

// The role is bound into every signature so a staff token can never be
// replayed under the owner or admin cookie name.
function sign(value, role) {
  return createHmac("sha256", secret()).update(`${role}|${value}`).digest("base64url");
}

export function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function sessionValue(accountId) {
  return `${Date.now() + MAX_AGE * 1000}.${String(accountId).replace(/[^a-zA-Z0-9_-]/g, "-")}.${randomBytes(24).toString("base64url")}`;
}

export function createAdminSession() {
  if (!secret()) throw new Error("ADMIN_SESSION_SECRET is not configured");
  const value = `${Date.now() + MAX_AGE * 1000}.${randomBytes(24).toString("base64url")}`;
  return `${value}.${sign(value, "admin")}`;
}

export function createStaffSession(accountId) {
  if (!secret()) throw new Error("ADMIN_SESSION_SECRET is not configured");
  const value = sessionValue(accountId);
  return `${value}.${sign(value, "staff")}`;
}

export function createOwnerSession(accountId) {
  if (!secret()) throw new Error("ADMIN_SESSION_SECRET is not configured");
  const value = sessionValue(accountId);
  return `${value}.${sign(value, "owner")}`;
}

function cookieValue(request, name) {
  const cookie = request.headers.get("cookie") || "";
  return cookie.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${name}=`))?.slice(name.length + 1) || "";
}

function verifySigned(token, partCount, role) {
  if (!secret()) return false;
  const parts = String(token || "").split(".");
  if (parts.length !== partCount || !(Number(parts[0]) > Date.now())) return false;
  return safeEqual(sign(parts.slice(0, -1).join("."), role), parts[partCount - 1]);
}

export function isAdminRequest(request) {
  const configured = Boolean(process.env.ADMIN_USER && process.env.ADMIN_PASS && secret());
  if (!configured) return false;
  return verifySigned(cookieValue(request, COOKIE_NAME), 3, "admin");
}

export function isOwnerRequest(request) {
  return verifySigned(cookieValue(request, OWNER_COOKIE_NAME), 4, "owner");
}

export function isStaffRequest(request) {
  return verifySigned(cookieValue(request, STAFF_COOKIE_NAME), 4, "staff");
}

/** Owner or ADMIN_USER session. */
export function isManagementRequest(request) {
  return isAdminRequest(request) || isOwnerRequest(request);
}

/** Any signed-in salon member (admin, owner, manager, staff, cashier). */
export function isSalonMemberRequest(request) {
  return isAdminRequest(request) || isOwnerRequest(request) || isStaffRequest(request);
}

export function staffSessionAccountId(request) {
  if (!isStaffRequest(request)) return "";
  const token = cookieValue(request, STAFF_COOKIE_NAME);
  return token.split(".")[1] || "";
}

export function ownerSessionAccountId(request) {
  if (!isOwnerRequest(request)) return "";
  const token = cookieValue(request, OWNER_COOKIE_NAME);
  return token.split(".")[1] || "";
}

export function adminCookie(token) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;
}

export function staffCookie(token) {
  return `${STAFF_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;
}

export function ownerCookie(token) {
  return `${OWNER_COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${MAX_AGE}`;
}

export function clearAuthCookies() {
  return [COOKIE_NAME, STAFF_COOKIE_NAME, OWNER_COOKIE_NAME].map((name) => `${name}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}

// ---- Password hashing ----------------------------------------------------
// The browser still produces the legacy SHA-256 digest when the owner sets a
// staff password. The server never stores that digest directly: it wraps it in
// salted scrypt so a leaked accounts record cannot be reversed with a lookup
// table. Old records are upgraded transparently on the next successful login.

export function legacyPasswordDigest(password) {
  return createHash("sha256").update(`${LEGACY_PASSWORD_SALT}:${password}`).digest("hex");
}

export function isWrappedPasswordHash(value) {
  return String(value || "").startsWith(SCRYPT_PREFIX);
}

export function wrapPasswordHash(value) {
  const digest = String(value || "");
  if (!digest || isWrappedPasswordHash(digest)) return digest;
  const salt = randomBytes(16).toString("base64url");
  const key = scryptSync(digest, salt, 32).toString("base64url");
  return `${SCRYPT_PREFIX}${salt}$${key}`;
}

export function hashPasswordForStorage(password) {
  return wrapPasswordHash(legacyPasswordDigest(password));
}

export function verifyPassword(password, stored) {
  const value = String(stored || "");
  if (!value || !password) return false;
  const digest = legacyPasswordDigest(password);
  if (isWrappedPasswordHash(value)) {
    const [, salt, key] = value.split("$");
    if (!salt || !key) return false;
    return safeEqual(scryptSync(digest, salt, 32).toString("base64url"), key);
  }
  return safeEqual(value, digest);
}

export { COOKIE_NAME };
