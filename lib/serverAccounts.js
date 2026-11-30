import { isWrappedPasswordHash, verifyPassword, wrapPasswordHash } from "./serverAuth.js";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
export const OWNER_ID = String(process.env.CATALOG_OWNER_ID || "00000000-0000-0000-0000-000000000001").trim().replace(/^['"]|['"]$/g, "");
const KV = "nail-japan-accounts-v1";

export function supabaseConfigured() {
  return Boolean(URL && KEY);
}

async function rest(path, options = {}) {
  if (!URL || !KEY) throw new Error("Supabase server configuration is missing");
  const response = await fetch(`${URL}/rest/v1/${path}`, { ...options, cache: "no-store", headers: { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error("Supabase request failed");
  return data;
}

/** Accounts are always read from the salon's own row, never from a row another Supabase user could create. */
export async function readAccounts() {
  const rows = await rest(`app_kv?owner_id=eq.${encodeURIComponent(OWNER_ID)}&key=eq.${KV}&select=value&limit=1`);
  return Array.isArray(rows?.[0]?.value) ? rows[0].value : [];
}

export async function writeAccounts(value) {
  const safe = value.map((account) => (account?.passwordHash ? { ...account, passwordHash: wrapPasswordHash(account.passwordHash) } : account));
  await rest("app_kv?on_conflict=owner_id,key", { method: "POST", headers: { prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify([{ owner_id: OWNER_ID, key: KV, value: safe, updated_at: new Date().toISOString() }]) });
  return safe;
}

export function stripPasswordHash(account) {
  if (!account) return account;
  const { passwordHash, ...safe } = account;
  return { ...safe, hasPassword: Boolean(passwordHash) };
}

/** Verifies a password and upgrades a legacy SHA-256 record to scrypt. */
export async function checkAccountPassword(accounts, account, password) {
  if (!account?.passwordHash || !verifyPassword(password, account.passwordHash)) return false;
  if (!isWrappedPasswordHash(account.passwordHash)) {
    await writeAccounts(accounts).catch(() => {});
  }
  return true;
}
