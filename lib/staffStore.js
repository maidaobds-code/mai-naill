"use client";

import { useEffect, useRef, useState } from "react";
import { uploadImageDataUrl } from "./imageClient.js";
import { legacySampleStaff, staff as seedStaff } from "./salonData.js";
import { fetchSharedJson, forgetSharedJson, startVisiblePolling } from "./polling.js";

const STAFF_KEY = "nail-japan-staff";
const STAFF_EVENT = "nail-japan-staff-updated";

export function normalizeExternalAccounts(external = {}) {
  return ["hotpepper", "nailie", "minimo"].reduce((result, platform) => {
    const value = external?.[platform];
    const values = Array.isArray(value) ? value : String(value || "").split(/[,\n]/);
    result[platform] = [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
    return result;
  }, {});
}

function normalizeStaff(list) {
  return (Array.isArray(list) ? list : []).filter((member) => member?.role !== "cashier").map((member) => ({
    ...member,
    external: normalizeExternalAccounts(member.external),
    displayName: member.displayName || member.name,
    designationFee: Number(member.designationFee ?? 1100),
    bookingDescription: member.bookingDescription || "",
    bookingVisible: member.bookingVisible !== false,
    avatarUrl: member.avatarUrl || "",
    avatarFileName: member.avatarFileName || "",
  }));
}

export function isSeedStaffList(list) {
  const normalized = normalizeStaff(list);
  return normalized.length > 0 && normalized.every((member) => legacySampleStaff.some((sample) => String(member.id) === String(sample.id) && member.name === sample.name && member.role === sample.role && member.color === sample.color && member.external?.hotpepper?.[0] === sample.external.hotpepper && member.external?.nailie?.[0] === sample.external.nailie && member.external?.minimo?.[0] === sample.external.minimo));
}

export function getStoredStaff() {
  if (typeof window === "undefined") return seedStaff;
  const raw = window.localStorage.getItem(STAFF_KEY);
  if (!raw) return normalizeStaff(seedStaff);
  try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? normalizeStaff(parsed) : normalizeStaff(seedStaff); } catch { return normalizeStaff(seedStaff); }
}

export async function saveStoredStaff(staff) {
  // Avatars go to Storage even without a Google session (they used to be
  // stored as base64 inside the staff list, which every page downloads).
  const uploaded = await Promise.all(normalizeStaff(staff).map(async (member) => member.avatarUrl?.startsWith("data:") ? { ...member, avatarUrl: await uploadImageDataUrl(member.avatarUrl, "staff", member.avatarFileName || `${member.id}.webp`) } : member));
  window.localStorage.setItem(STAFF_KEY, JSON.stringify(uploaded));
  window.dispatchEvent(new CustomEvent(STAFF_EVENT, { detail: uploaded }));
  forgetSharedJson("/api/staff");
  const response = await fetch("/api/staff", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: uploaded }) });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.message || (response.status === 401 ? "Phiên đăng nhập server không hợp lệ." : "Không thể đồng bộ danh sách nhân viên."));
  }
  return uploaded;
}

export function useStaffStore() {
  const [staff, setStaffState] = useState(() => normalizeStaff(seedStaff));
  const [syncStatus, setSyncStatus] = useState("local");
  const [syncError, setSyncError] = useState("");
  const staffRef = useRef(staff);
  const syncStatusRef = useRef(syncStatus);

  useEffect(() => { staffRef.current = staff; }, [staff]);
  useEffect(() => { syncStatusRef.current = syncStatus; }, [syncStatus]);

  useEffect(() => {
    let mounted = true;
    async function load() {
      const local = getStoredStaff();
      setStaffState(local);
      fetch("/api/staff?public=1", { cache: "no-store" }).then((response) => response.ok ? response.json() : null).then((result) => {
        if (!mounted) return;
        const serverIsMissingOrSeed = result?.value === null || isSeedStaffList(result?.value);
        if (serverIsMissingOrSeed && !isSeedStaffList(local)) {
          saveStoredStaff(local).then((uploaded) => { if (mounted) { setStaffState(uploaded); setSyncStatus("server"); setSyncError(""); } }).catch((error) => { setSyncStatus("local"); setSyncError(error.message || "Không thể đồng bộ nhân viên lên server."); });
          return;
        }
        if (!Array.isArray(result?.value)) return;
        const normalized = normalizeStaff(result.value);
        setStaffState(normalized);
        window.localStorage.setItem(STAFF_KEY, JSON.stringify(normalized));
        setSyncStatus("server");
      }).catch(() => {});
    }
    load();
    function sync(event) { setStaffState(normalizeStaff(event.detail || getStoredStaff())); }
    window.addEventListener(STAFF_EVENT, sync);
    // Staff lists rarely change; 60s (was 10s), only while the tab is visible.
    const stopPolling = startVisiblePolling(() => {
      if (syncStatusRef.current === "local") {
        return saveStoredStaff(staffRef.current).then((saved) => {
          if (!mounted) return;
          setStaffState(saved);
          setSyncStatus("server");
          setSyncError("");
        }).catch((error) => {
          if (!mounted) return;
          setSyncStatus("local");
          setSyncError(error.message || "Không thể đồng bộ nhân viên lên server.");
        });
      }
      return fetchSharedJson("/api/staff?public=1", { maxAgeMs: 5_000 }).then((result) => {
        if (mounted && Array.isArray(result?.value)) { const normalized = normalizeStaff(result.value); setStaffState(normalized); window.localStorage.setItem(STAFF_KEY, JSON.stringify(normalized)); setSyncStatus("server"); }
      }).catch(() => {});
    }, 60_000);
    return () => { mounted = false; stopPolling(); window.removeEventListener(STAFF_EVENT, sync); };
  }, []);

  function setStaff(updater) {
    setStaffState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      saveStoredStaff(next).then((saved) => { setStaffState(saved); setSyncStatus("server"); setSyncError(""); }).catch((error) => { setSyncStatus("local"); setSyncError(error.message || "Không thể đồng bộ nhân viên lên server."); });
      return next;
    });
  }

  async function saveStaff(nextStaff) {
    const next = typeof nextStaff === "function" ? nextStaff(staffRef.current) : nextStaff;
    const saved = await saveStoredStaff(next);
    setStaffState(saved);
    staffRef.current = saved;
    setSyncStatus("server");
    setSyncError("");
    return saved;
  }

  return { staff, setStaff, saveStaff, syncStatus, syncError };
}
