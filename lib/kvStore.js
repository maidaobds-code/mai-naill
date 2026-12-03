// Server-side access to the app_kv table with an egress-saving cache.
//
// Each app_kv row holds a whole JSON document (all bookings, all orders...).
// Downloading it on every poll is what drives Supabase egress. Instead this
// module keeps the last copy in memory (Vercel reuses warm instances) and,
// before reusing it, asks Supabase only for the row's updated_at — a few
// bytes. The full document is downloaded again only when updated_at changed,
// when the row has no usable updated_at, or when the copy is older than
// TRUST_MS. Every writer must therefore set updated_at (writeKv does).

import { INLINE_IMAGE_KEYS, hasInlineImage, replaceInlineImages } from "./inlineImageMigration.js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
export const KV_OWNER_ID = String(process.env.CATALOG_OWNER_ID || "00000000-0000-0000-0000-000000000001").trim().replace(/^['"]|['"]$/g, "");

const TRUST_MS = 5 * 60_000;
const cache = new Map();

async function rest(path, options = {}) {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error("Supabase server configuration is missing");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    cache: "no-store",
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json", ...(options.headers || {}) },
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new Error(text || `Supabase request failed (${response.status})`);
  return data;
}

function stampOf(value) {
  const time = Date.parse(String(value || ""));
  return Number.isFinite(time) ? time : null;
}

function copy(value) {
  return value === undefined || value === null ? null : structuredClone(value);
}

function keyFilter(keys) {
  return keys.length === 1 ? `key=eq.${encodeURIComponent(keys[0])}` : `key=in.(${keys.map(encodeURIComponent).join(",")})`;
}

function rowsFor(data) {
  return Array.isArray(data) ? data : [];
}

function rowFor(rows, key) {
  return rows.find((item) => item?.key === key) || (rows.length === 1 && rows[0] && !("key" in rows[0]) ? rows[0] : undefined);
}

// Moves base64 images out of the document (see inlineImageMigration.js).
// The rewrite only applies if nobody saved the row in the meantime
// (conditional on the updated_at we read), so it can never overwrite a
// concurrent edit; in that case the next read simply tries again.
const migrationPausedUntil = new Map();
async function migrateInlineImages(key, row) {
  if ((migrationPausedUntil.get(key) || 0) > Date.now()) return null;
  try {
    const folder = key.replace(/^nail-japan-/, "").replace(/[^a-z0-9-]/gi, "-");
    const { value, changed, failed } = await replaceInlineImages(row.value, folder, { supabaseUrl: SUPABASE_URL, serviceKey: SERVICE_ROLE_KEY });
    if (failed) migrationPausedUntil.set(key, Date.now() + 30 * 60_000);
    if (!changed) return null;
    const updatedAt = new Date().toISOString();
    const guard = row.updated_at ? `updated_at=eq.${encodeURIComponent(row.updated_at)}` : "updated_at=is.null";
    const updated = rowsFor(await rest(`app_kv?owner_id=eq.${encodeURIComponent(KV_OWNER_ID)}&key=eq.${encodeURIComponent(key)}&${guard}&select=key`, {
      method: "PATCH",
      headers: { prefer: "return=representation" },
      body: JSON.stringify({ value, updated_at: updatedAt }),
    }));
    if (!updated.length) return null;
    console.info(`[kvStore] moved ${changed} inline image(s) of ${key} to Storage`);
    return { ...row, value, updated_at: updatedAt };
  } catch (error) {
    migrationPausedUntil.set(key, Date.now() + 30 * 60_000);
    console.warn(`[kvStore] inline image migration for ${key} failed: ${error?.message || error}`);
    return null;
  }
}

// Returns a Map of key -> value (null when the row does not exist). Values are
// fresh copies, so callers may modify them freely.
export async function readKvMany(keys) {
  const now = Date.now();
  const wanted = [...new Set(keys)];
  const trusted = wanted.filter((key) => {
    const entry = cache.get(key);
    return entry && entry.stamp !== null && now - entry.fetchedAt < TRUST_MS;
  });
  const reload = wanted.filter((key) => !trusted.includes(key));
  if (trusted.length) {
    const rows = rowsFor(await rest(`app_kv?owner_id=eq.${encodeURIComponent(KV_OWNER_ID)}&${keyFilter(trusted)}&select=key,updated_at`));
    for (const key of trusted) {
      const row = rowFor(rows, key);
      if (!row || stampOf(row.updated_at) !== cache.get(key).stamp) reload.push(key);
    }
  }
  if (reload.length) {
    const rows = rowsFor(await rest(`app_kv?owner_id=eq.${encodeURIComponent(KV_OWNER_ID)}&${keyFilter(reload)}&select=key,value,updated_at`));
    for (const key of reload) {
      let row = rowFor(rows, key);
      if (row && INLINE_IMAGE_KEYS.has(key) && hasInlineImage(row.value)) row = (await migrateInlineImages(key, row)) || row;
      cache.set(key, { stamp: stampOf(row?.updated_at), value: row ? row.value ?? null : null, fetchedAt: now });
    }
  }
  return new Map(wanted.map((key) => [key, copy(cache.get(key)?.value)]));
}

export async function readKv(key) {
  return (await readKvMany([key])).get(key);
}

// Upserts several rows without asking Supabase to send them back
// (return=minimal), then remembers what was written.
export async function writeKvMany(entries) {
  const updatedAt = new Date().toISOString();
  const list = Object.entries(entries);
  await rest("app_kv?on_conflict=owner_id,key", {
    method: "POST",
    headers: { prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(list.map(([key, value]) => ({ owner_id: KV_OWNER_ID, key, value, updated_at: updatedAt }))),
  });
  const now = Date.now();
  for (const [key, value] of list) cache.set(key, { stamp: stampOf(updatedAt), value: copy(value), fetchedAt: now });
  return entries;
}

export async function writeKv(key, value) {
  await writeKvMany({ [key]: value });
  return value;
}

export function forgetKv(key) {
  if (key) cache.delete(key); else cache.clear();
}
