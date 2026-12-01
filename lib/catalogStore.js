"use client";

import { useEffect, useState } from "react";
import { getProductSummary } from "./ecommerce/data";
import { supabaseReady, uploadDataUrl } from "./supabaseBrowser";
import { bookingOptions, withReferenceServices } from "./bookingMenu";
import { fetchSharedJson, forgetSharedJson, startVisiblePolling } from "./polling";

const PRODUCT_KEY = "nail-japan-products";
const SERVICE_KEY = "nail-japan-services";
const OPTION_KEY = "nail-japan-booking-options";
const PRODUCT_EVENT = "nail-japan-products-updated";
const SERVICE_EVENT = "nail-japan-services-updated";

export const emptyService = { id: "", category: "hand", name: "", price: 0, duration: 60, owner: "Admin", staff: [], description: "", imageUrl: "", imageFileName: "", visible: true };
export const emptyProduct = { id: "", name: "", description: "", basePrice: 0, stock: 0, lowStockThreshold: 3, mediaUrl: "", mediaFileName: "", status: "ACTIVE" };

export function seedServices() {
  return [
    { id: "svc-one", name: "Gel One Color", price: 6500, duration: 75, owner: "Admin", staff: ["Mai", "Yuki"], description: "Màu gel cơ bản", imageUrl: "" },
    { id: "svc-art", name: "Magnet + Art", price: 9800, duration: 90, owner: "Admin", staff: ["Yuki", "Hana"], description: "Mẫu nail art", imageUrl: "" },
    { id: "svc-french", name: "French Design", price: 8800, duration: 90, owner: "Admin", staff: ["Hana", "Mai"], description: "French design mềm mại", imageUrl: "" },
  ];
}

function seedProducts() {
  return getProductSummary().map((product) => ({ ...product, mediaUrl: product.mediaUrl || "", mediaFileName: "", description: product.description || product.shortDescription, stock: product.stock ?? product.quantityAvailable ?? 0, lowStockThreshold: product.lowStockThreshold ?? 3 }));
}

function readList(key, fallback) {
  if (typeof window === "undefined") return fallback();
  const raw = window.localStorage.getItem(key);
  if (!raw) return fallback();
  try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? parsed : fallback(); } catch { return fallback(); }
}

function sameList(left, right) {
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

// The catalog GET is cached at Vercel's edge for a few seconds, so right after
// this tab saves, the edge may still hold the previous list. Ignore server
// reads for a short while after a local save instead of flashing old data.
const EDGE_CACHE_GRACE_MS = 30_000;
const lastSavedAt = new Map();

async function getServerCatalog(key) {
  const result = await fetchSharedJson(`/api/catalog?key=${encodeURIComponent(key)}`, { maxAgeMs: 5_000 });
  if (!result.ok) throw new Error(result.message || "Unable to load catalog");
  return Array.isArray(result.value) ? result.value : null;
}

async function saveServerCatalog(key, value) {
  const response = await fetch("/api/catalog", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, value }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.message || "Unable to sync catalog");
  return Array.isArray(result.value) ? result.value : value;
}

async function uploadListImages(key, list) {
  if (!supabaseReady()) return list;
  return Promise.all(list.map(async (item) => {
    const next = { ...item };
    if (next.mediaUrl?.startsWith("data:")) next.mediaUrl = await uploadDataUrl(next.mediaUrl, key, next.mediaFileName || `${next.id}.png`);
    if (next.imageUrl?.startsWith("data:")) next.imageUrl = await uploadDataUrl(next.imageUrl, key, next.imageFileName || `${next.id}.png`);
    return next;
  }));
}

async function saveList(key, eventName, value) {
  window.localStorage.setItem(key, JSON.stringify(value));
  window.dispatchEvent(new CustomEvent(eventName, { detail: value }));
  try {
    const synced = supabaseReady() ? await uploadListImages(key, value) : value;
    window.localStorage.setItem(key, JSON.stringify(synced));
    window.dispatchEvent(new CustomEvent(eventName, { detail: synced }));
    const serverSynced = await saveServerCatalog(key, synced);
    lastSavedAt.set(key, Date.now());
    forgetSharedJson(`/api/catalog?key=${encodeURIComponent(key)}`);
    window.localStorage.setItem(key, JSON.stringify(serverSynced));
    window.dispatchEvent(new CustomEvent(eventName, { detail: serverSynced }));
    return serverSynced;
  } catch {
    return value;
  }
}

function useCatalogList(key, eventName, fallback) {
  const [items, setItemsState] = useState(fallback);
  const [syncStatus, setSyncStatus] = useState("local");

  useEffect(() => {
    let mounted = true;
    async function load(useLocalFirst = true) {
      const local = readList(key, fallback);
      if (useLocalFirst) setItemsState(local);
      if (Date.now() - (lastSavedAt.get(key) || 0) < EDGE_CACHE_GRACE_MS) return;
      try {
        const server = await getServerCatalog(key);
        if (mounted && Array.isArray(server)) {
          setItemsState(server);
          window.localStorage.setItem(key, JSON.stringify(server));
          setSyncStatus("server");
          return;
        }
      } catch {}
    }
    load();
    function sync(event) { setItemsState(event.detail || readList(key, fallback)); }
    function syncStorage(event) { if (event.key === key) setItemsState(readList(key, fallback)); }
    // The catalog rarely changes; 60s (was 10s) is plenty.
    const stopPolling = startVisiblePolling(() => load(false), 60_000);
    window.addEventListener(eventName, sync);
    window.addEventListener("storage", syncStorage);
    return () => { mounted = false; stopPolling(); window.removeEventListener(eventName, sync); window.removeEventListener("storage", syncStorage); };
  }, [key, eventName, fallback]);

  function setItems(updater) {
    setItemsState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      saveList(key, eventName, next).then(setItemsState).catch(() => setSyncStatus("local"));
      return next;
    });
  }

  return [items, setItems, syncStatus];
}

export function useProductCatalog() { return useCatalogList(PRODUCT_KEY, PRODUCT_EVENT, seedProducts); }
export function useServiceCatalog() {
  const [storedServices, setStoredServices, syncStatus] = useCatalogList(SERVICE_KEY, SERVICE_EVENT, seedServices);
  const services = withReferenceServices(storedServices);

  function setServices(updater) {
    setStoredServices((current) => {
      const editable = withReferenceServices(current);
      return typeof updater === "function" ? updater(editable) : updater;
    });
  }

  return [services, setServices, syncStatus];
}

export function useBookingOptionCatalog() {
  return useCatalogList(OPTION_KEY, "nail-japan-booking-options-updated", () => bookingOptions);
}
