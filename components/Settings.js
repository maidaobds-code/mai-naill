"use client";

import LocalizedContentEditor from "./LocalizedContentEditor";
import { normalizeThankYouSettings, THANK_YOU_SUBJECT, THANK_YOU_BODY, THANK_YOU_DEFAULTS } from "../lib/thankYouEmail";
import { translateWithMemory } from "../lib/translationMemory";
import { preserveManualTranslations } from "../lib/manualTranslations";
import { useEffect, useState } from "react";
import { tx } from "../lib/i18nClean";
import { supabaseReady } from "../lib/supabaseBrowser";
import { shrinkImageFile } from "../lib/imageClient";
import StaffManagement from "./StaffManagement";
import BotTasks from "./BotTasks";
import PrinterManager from "./PrinterManager";
import { getCurrentAccount } from "../lib/accountStore";
import { normalizeExternalAccounts, useStaffStore } from "../lib/staffStore";

export const defaultSettings = {
  salonName: "Mai Beauty Salon",
  branch: "Tokyo",
  address: "1-2-3 Shibuya, Tokyo",
  logoUrl: "",
  phone: "03-0000-0000",
  email: "hello@maibeautysalon.jp",
  openTime: "09:00",
  closeTime: "23:00",
  closedPeriods: [],
  staffClosedPeriods: [],
  autoConfirm: true,
  emailReminder: true,
  thankYouEmailEnabled: false,
  thankYouDelayHours: 24,
  thankYouSubject: THANK_YOU_SUBJECT,
  thankYouBody: THANK_YOU_BODY,
  lineReminder: false,
  depositRequired: false,
  taxRate: 10,
  taxMode: "exclusive",
  invoiceNumber: "",
  cancellationHours: 24,
  bookingNotice:
    "Vui lòng đến sớm khoảng 5 phút. Nếu cần đổi hoặc hủy lịch, hãy liên hệ salon để được hỗ trợ.",
  payAtStoreEnabled: true,
  bankTransferEnabled: true,
  cardEnabled: false,
  codEnabled: true,
  qrEnabled: false,
  qrImageUrl: "",
  salonboardLoginId: "",
  nailieLoginId: "",
  bankName: "MUFG Bank",
  bankAccount: "1234567",
  bankHolder: "MAI BEAUTY SALON",
  paymentNote: "Vui lòng ghi số đơn hàng khi chuyển khoản.",
  paymentMethods: [
    { id: "cash", label: "現金" },
    { id: "card", label: "クレジットカード" },
    { id: "paypay", label: "PayPay" },
    { id: "transfer", label: "銀行振込" },
    { id: "other", label: "その他" },
  ],
};

export function getAppSettings() {
  if (typeof window === "undefined") return defaultSettings;
  const raw = window.localStorage.getItem("nail-japan-settings");
  if (!raw) return defaultSettings;
  try {
    return normalizeThankYouSettings({ ...defaultSettings, ...JSON.parse(raw) });
  } catch {
    return defaultSettings;
  }
}

export default function Settings({ language = "vi", initialPanel }) {
  const [settings, setSettings] = useState(defaultSettings);
  const [saved, setSaved] = useState(false);
  const [qrUploadError, setQrUploadError] = useState("");
  const [noticeTranslating, setNoticeTranslating] = useState(false);
  const [thankYouTranslating, setThankYouTranslating] = useState(false);
  const [thankYouTranslationError, setThankYouTranslationError] = useState("");
  const [currentAccount] = useState(getCurrentAccount);
  const { staff, saveStaff } = useStaffStore();
  const [linkedStaffId, setLinkedStaffId] = useState("");
  const [linkedAccounts, setLinkedAccounts] = useState({ hotpepper: [""], nailie: [""], minimo: [""] });
  const isStaff = ["staff", "manager", "cashier"].includes(currentAccount?.role);
  const [activePanel, setActivePanel] = useState(
    currentAccount?.role === "cashier" ? "printer" : isStaff ? "password" : initialPanel || "salon",
  );
  const [passwordForm, setPasswordForm] = useState({
    current: "",
    next: "",
    confirm: "",
  });
  const [passwordMessage, setPasswordMessage] = useState("");
  const [botPasswords, setBotPasswords] = useState({ salonboard: "", nailie: "" });
  const [botCredentialStatus, setBotCredentialStatus] = useState({ salonboard: false, nailie: false });
  const [botCredentialMessage, setBotCredentialMessage] = useState("");
  const tr = (key) => tx(language, "settingsPage", key);
  const tc = (key) => tx(language, "common", key);

  useEffect(() => {
    if (!linkedStaffId && staff[0]) setLinkedStaffId(String(staff[0].id));
  }, [staff, linkedStaffId]);

  useEffect(() => {
    const member = staff.find((item) => String(item.id) === String(linkedStaffId));
    if (!member) return;
    const external = normalizeExternalAccounts(member.external);
    setLinkedAccounts(Object.fromEntries(Object.entries(external).map(([platform, values]) => [platform, values.length ? values : [""]])));
  }, [staff, linkedStaffId]);

  function updateLinkedAccount(platform, index, value) {
    setLinkedAccounts((current) => ({ ...current, [platform]: current[platform].map((item, itemIndex) => itemIndex === index ? value : item) }));
  }

  async function saveLinkedAccounts() {
    const member = staff.find((item) => String(item.id) === String(linkedStaffId));
    if (!member) return;
    setQrUploadError("");
    try {
      const external = normalizeExternalAccounts(linkedAccounts);
      const nextStaff = staff.map((item) => String(item.id) === String(member.id) ? { ...item, external } : item);
      await saveStaff(nextStaff);
      window.localStorage.setItem("nail-japan-settings", JSON.stringify(settings));
      await saveServerSettings(settings);
      setSaved(true);
    } catch (error) {
      setSaved(false);
      setQrUploadError(error.message || "Không thể lưu cấu hình đồng bộ.");
    }
  }

  const linkedMappings = staff.flatMap((member) => {
    const external = normalizeExternalAccounts(member.external);
    return [
      external.hotpepper?.[0] ? { staffId: member.id, staffName: member.name, platform: "hotpepper", platformLabel: "SALON BOARD", externalStaff: external.hotpepper[0], salonAccount: settings.salonboardLoginId || "Chưa cấu hình" } : null,
      external.nailie?.[0] ? { staffId: member.id, staffName: member.name, platform: "nailie", platformLabel: "Nailie", externalStaff: external.nailie[0], salonAccount: settings.nailieLoginId || "Chưa cấu hình" } : null,
    ].filter(Boolean);
  });

  function editLinkedMapping(staffId) {
    setLinkedStaffId(String(staffId));
    setSaved(false);
  }

  async function removeLinkedMapping(staffId, platform, staffName) {
    if (!window.confirm(`Xóa liên kết ${platform === "hotpepper" ? "SALON BOARD" : "Nailie"} của ${staffName}?`)) return;
    setQrUploadError("");
    try {
      const nextStaff = staff.map((member) => {
        if (String(member.id) !== String(staffId)) return member;
        const external = normalizeExternalAccounts(member.external);
        return { ...member, external: { ...external, [platform]: [] } };
      });
      await saveStaff(nextStaff);
      if (String(linkedStaffId) === String(staffId)) setLinkedAccounts((current) => ({ ...current, [platform]: [""] }));
      setSaved(true);
    } catch (error) {
      setSaved(false);
      setQrUploadError(error.message || "Không thể xóa mapping nhân viên.");
    }
  }
  const printerCopy =
    {
      zh: {
        panel: "收据打印机",
        panelDesc: "连接 Star mPOP 并选择打印方式。",
        title: "打印机连接",
        desc: "此设置用于收银和付款记录页面。",
        support: "支持通过 USB、Star webPRNT 或系统打印机使用 mPOP。",
      },
      ko: {
        panel: "영수증 프린터",
        panelDesc: "Star mPOP을 연결하고 인쇄 방법을 선택합니다.",
        title: "프린터 연결",
        desc: "이 설정은 결제 및 결제 내역 화면에서 함께 사용됩니다.",
        support:
          "USB, Star webPRNT 또는 시스템 프린터를 통한 mPOP을 지원합니다.",
      },
      vi: {
        panel: "Máy in hóa đơn",
        panelDesc: "Kết nối Star mPOP và chọn phương thức in.",
        title: "Kết nối máy in",
        desc: "Cấu hình tại đây được dùng chung cho trang Tính tiền và Lịch sử thanh toán.",
        support:
          "iPhone/iPad: mPOP Bluetooth qua Star webPRNT Browser (POP10/POP10CBI). USB qua webPRNT Browser chỉ hỗ trợ Android; máy tính có thể dùng Chrome/Edge với USB.",
      },
      ja: {
        panel: "レシートプリンター",
        panelDesc: "Star mPOPと印刷方法を設定します。",
        title: "プリンター接続",
        desc: "この設定は会計画面と支払い履歴で共通して使用されます。",
        support:
          "iPhone/iPadではPOP10/POP10CBIをBluetoothでStar webPRNT Browserに接続します。webPRNT BrowserのUSB接続はAndroidのみ対応します。",
      },
      en: {
        panel: "Receipt printer",
        panelDesc: "Connect Star mPOP and select a print method.",
        title: "Printer connection",
        desc: "This configuration is shared by Checkout and Payment history.",
        support:
          "On iPhone/iPad, POP10/POP10CBI use Bluetooth with Star webPRNT Browser. USB in webPRNT Browser is supported on Android only.",
      },
    }[language] || {};
  const allPanels = [
    ["salon", tr("salonPanel"), tr("salonPanelDesc")],
    ["business", tr("businessPanel"), tr("businessPanelDesc")],
    ["automation", tr("automationPanel"), tr("automationPanelDesc")],
    ["payment", tr("paymentPanel"), tr("paymentPanelDesc")],
    ["bot-tasks", "Tác vụ bot", "Theo dõi lịch đồng bộ, lịch sử và lỗi bot."],
    ["printer", printerCopy.panel, printerCopy.panelDesc],
    ["apps", tr("appsPanel"), tr("appsPanelDesc")],
    ["staff", tr("staffPanel"), tr("staffPanelDesc")],
  ];
  const panels = currentAccount?.role === "cashier" ? [["printer", printerCopy.panel, printerCopy.panelDesc], ["password", "Đổi mật khẩu", "Cập nhật mật khẩu đăng nhập của bạn."]] : isStaff
    ? [
        ["password", "Đổi mật khẩu", "Cập nhật mật khẩu đăng nhập của bạn."],
        ["printer", printerCopy.panel, printerCopy.panelDesc],
      ]
    : allPanels;

  useEffect(() => {
    let mounted = true;
    async function load() {
      setSettings(getAppSettings());
      try {
        const response = await fetch("/api/settings", { cache: "no-store" });
        const result = await response.json();
        const remote = result.value;
        if (mounted && remote) {
          const next = normalizeThankYouSettings({ ...defaultSettings, ...remote });
          setSettings(next);
          window.localStorage.setItem(
            "nail-japan-settings",
            JSON.stringify(next),
          );
        }
      } catch {}
    }
    load();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (isStaff) return;
    fetch("/api/bot-credentials", { cache: "no-store" }).then((response) => response.json()).then((result) => {
      if (result.ok) setBotCredentialStatus({ salonboard: Boolean(result.value?.salonboard?.hasPassword), nailie: Boolean(result.value?.nailie?.hasPassword) });
    }).catch(() => {});
  }, [isStaff]);

  async function saveBotLogin(platform) {
    setBotCredentialMessage("");
    const username = String(settings[platform === "salonboard" ? "salonboardLoginId" : "nailieLoginId"] || "").trim();
    if (!username) { setBotCredentialMessage("Hãy nhập tên đăng nhập trước khi lưu."); return; }
    try {
      const response = await fetch("/api/bot-credentials", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform, username, password: botPasswords[platform] }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.message || "Không thể lưu tài khoản bot.");
      await saveServerSettings(settings);
      setBotCredentialStatus({ salonboard: Boolean(result.value?.salonboard?.hasPassword), nailie: Boolean(result.value?.nailie?.hasPassword) });
      setBotPasswords((current) => ({ ...current, [platform]: "" }));
      setBotCredentialMessage("Đã lưu. Bot sẽ lấy mật khẩu mới khi cần đăng nhập.");
    } catch (error) { setBotCredentialMessage(error.message || "Không thể lưu tài khoản bot."); }
  }

  async function saveServerSettings(value) {
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      if (response.status === 401 || response.status === 403)
        throw new Error("Phiên đăng nhập server không hợp lệ. Hãy đăng xuất rồi đăng nhập lại bằng tài khoản admin/chủ quán đã cấu hình trên Vercel.");
      throw new Error(result.message || "Không thể lưu cài đặt lên Supabase.");
    }
    return result.value || value;
  }

  function update(field, value) {
    setSaved(false);
    setSettings((current) => ({ ...current, [field]: value }));
    if (field === "logoUrl")
      window.dispatchEvent(new CustomEvent("nail-japan-settings-updated"));
  }

  async function translateBookingNotice() {
    const text = String(settings.bookingNotice || "").trim();
    if (!text) return;
    setNoticeTranslating(true);
    try {
      const response = await fetch("/api/translate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, targets: ["VI", "JA", "EN", "ZH", "KO"] }) });
      const result = await response.json().catch(() => ({}));
      if (!result.ok) throw new Error(result.message || "Không thể dịch nội dung lưu ý.");
      const next = { ...settings, bookingNoticeVi: result.translations.VI || text, bookingNoticeJa: result.translations.JA || text, bookingNoticeEn: result.translations.EN || text, bookingNoticeZh: result.translations.ZH || text, bookingNoticeKo: result.translations.KO || text, bookingNoticeTranslationSource: text };
      setSettings(next);
      window.localStorage.setItem("nail-japan-settings", JSON.stringify({ ...next, logoUrl: persisted.logoUrl }));
      await saveServerSettings(next);
      setSaved(true);
    } catch (error) { setQrUploadError(error.message || "Không thể dịch nội dung lưu ý."); }
    finally { setNoticeTranslating(false); }
  }

  async function uploadLogo(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setQrUploadError("");
    try {
      const body = new FormData();
      // The logo is shown in the sidebar and as favicon; 512px is plenty.
      body.append("file", await shrinkImageFile(file, { maxSize: 512, quality: 0.9 }));
      body.append("kind", "logo");
      const response = await fetch("/api/image-upload", { method: "POST", body });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.message || "Không thể tải logo lên Supabase.");
      const next = { ...settings, logoUrl: result.url };
      const persisted = await saveServerSettings(next);
      if (persisted.logoUrl !== result.url) throw new Error("Server chưa xác nhận logo mới đã được lưu.");
      setSettings({ ...next, logoUrl: persisted.logoUrl });
      window.localStorage.setItem("nail-japan-settings", JSON.stringify(next));
      window.dispatchEvent(new CustomEvent("nail-japan-settings-updated"));
      setSaved(true);
    } catch (error) {
      setQrUploadError(error.message || "Không thể tải logo lên Supabase.");
    }
  }

  async function uploadQr(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setQrUploadError("");
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const body = new FormData();
        body.append("file", file);
        const response = await fetch("/api/qr-upload", {
          method: "POST",
          body,
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.url)
          throw new Error(
            result.message || "Không thể tải ảnh QR lên Supabase.",
          );
        const nextSettings = { ...settings, qrImageUrl: result.url };
        setSettings(nextSettings);
        window.localStorage.setItem(
          "nail-japan-settings",
          JSON.stringify(nextSettings),
        );
        await saveServerSettings(nextSettings);
        setSaved(true);
      } catch (error) {
        setQrUploadError(error.message || "Không thể tải ảnh QR lên Supabase.");
      }
    };
    reader.readAsDataURL(file);
  }

  function updatePaymentMethod(id, field, value) {
    setSaved(false);
    setSettings((current) => ({
      ...current,
      paymentMethods: (
        current.paymentMethods || defaultSettings.paymentMethods
      ).map((method) =>
        method.id === id ? { ...method, [field]: value } : method,
      ),
    }));
  }

  function addPaymentMethod() {
    setSaved(false);
    setSettings((current) => ({
      ...current,
      paymentMethods: [
        ...(current.paymentMethods || defaultSettings.paymentMethods),
        { id: `custom-${Date.now()}`, label: tr("newPaymentMethod") },
      ],
    }));
  }

  function removePaymentMethod(id) {
    setSaved(false);
    setSettings((current) => ({
      ...current,
      paymentMethods: (
        current.paymentMethods || defaultSettings.paymentMethods
      ).filter((method) => method.id !== id),
    }));
  }

  async function translateThankYou(value) {
    const next = normalizeThankYouSettings(value);
    const fields = [{ name: "thankYouSubject", kind: "subject", source: THANK_YOU_SUBJECT }, { name: "thankYouBody", kind: "body", source: THANK_YOU_BODY }];
    for (const { name, kind, source } of fields) {
      const original = next[name];
      if (original === source) {
        for (const suffix of ["Vi", "Ja", "En", "Zh", "Ko"]) {
          const key = `${name}${suffix}`;
          if (!next.manualTranslations?.[key]) next[key] = THANK_YOU_DEFAULTS[suffix][kind];
        }
      } else {
        const masked = original.replace(/\{(customer|service|date|time|salon)\}/g, (_, key) => `[[${key.toUpperCase()}]]`);
        const translated = await translateWithMemory(masked);
        for (const [code, suffix] of [["VI", "Vi"], ["JA", "Ja"], ["EN", "En"], ["ZH", "Zh"], ["KO", "Ko"]]) {
          const key = `${name}${suffix}`;
          if (next.manualTranslations?.[key]) continue;
          const text = String(translated[code] || "").replace(/\[\[\s*(CUSTOMER|SERVICE|DATE|TIME|SALON)\s*\]\]/gi, (_, token) => `{${token.toLowerCase()}}`);
          const placeholders = [...original.matchAll(/\{(customer|service|date|time|salon)\}/g)].map((item) => item[0]);
          if (!text || placeholders.some((token) => !text.includes(token)) || (code !== "VI" && text === original)) throw new Error(`Bản dịch ${suffix} chưa hợp lệ trong ${name}. Hãy thử lại hoặc sửa bản dịch thủ công.`);
          next[key] = text;
        }
      }
      next[`${name}TranslationSource`] = original;
    }
    return next;
  }

  async function saveSettings(event) {
    event.preventDefault();
    setQrUploadError("");
    try {
      const next = settings.thankYouEmailEnabled && (settings.thankYouSubjectTranslationSource !== settings.thankYouSubject || settings.thankYouBodyTranslationSource !== settings.thankYouBody) ? await translateThankYou(settings) : normalizeThankYouSettings(settings);
      setSettings(next);
      await saveServerSettings(next);
      window.localStorage.setItem("nail-japan-settings", JSON.stringify(next));
      window.dispatchEvent(new CustomEvent("nail-japan-settings-updated"));
      setSaved(true);
    } catch (error) {
      setSaved(false);
      setQrUploadError(error.message || "Không thể lưu cài đặt lên Supabase.");
    }
  }

  async function changeOwnPassword(event) {
    event.preventDefault();
    setPasswordMessage("");
    if (
      passwordForm.next.length < 8 ||
      passwordForm.next !== passwordForm.confirm
    ) {
      setPasswordMessage(
        "Mật khẩu mới phải đủ 8 ký tự và nhập lại trùng nhau.",
      );
      return;
    }
    const response = await fetch("/api/account-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: passwordForm.current,
        newPassword: passwordForm.next,
      }),
    });
    const result = await response.json().catch(() => ({}));
    setPasswordMessage(
      result.ok
        ? "Đã đổi mật khẩu thành công."
        : result.message || "Không thể đổi mật khẩu.",
    );
    if (result.ok) setPasswordForm({ current: "", next: "", confirm: "" });
  }

  return (
    <>
      <div className="pageHead">
        <div>
          <p className="eyebrow">SETTINGS</p>
          <h1>{tr("title")}</h1>
          <p>{tr("taskDesc")}</p>
        </div>
        {!isStaff && (
          <button className="primary" form="settingsForm">
            {tr("save")}
          </button>
        )}
      </div>
      <div className="settingsTaskGrid">
        {panels.map(([id, title, desc]) => (
          <button
            key={id}
            className={
              activePanel === id ? "settingsTask active" : "settingsTask"
            }
            onClick={() => { setActivePanel(id); window.sessionStorage.removeItem("nail-japan-settings-panel"); }}
          >
            <strong>{title}</strong>
            <span>{desc}</span>
          </button>
        ))}
      </div>
      {activePanel === "bot-tasks" && !isStaff && <BotTasks />}
      <form
        hidden={activePanel === "bot-tasks"}
        id="settingsForm"
        className="settingsGrid settingsGridWide"
        onSubmit={saveSettings}
      >
        {activePanel === "salon" && (
          <section className="card settingsPanel">
            <h2>{tr("salonInfo")}</h2>
            <label>
              {tr("salonName")}
              <input
                value={settings.salonName}
                onChange={(event) => update("salonName", event.target.value)}
              />
            </label>
            <label>
              {tr("branch")}
              <input
                value={settings.branch}
                onChange={(event) => update("branch", event.target.value)}
              />
            </label>
            <label>
              {tc("address")}
              <input
                value={settings.address}
                onChange={(event) => update("address", event.target.value)}
              />
            </label>
            <label>
              {tc("phone")}
              <input
                value={settings.phone}
                onChange={(event) => update("phone", event.target.value)}
              />
            </label>
            <label>
              {tr("invoiceNumber")}
              <input
                value={settings.invoiceNumber || ""}
                onChange={(event) =>
                  update("invoiceNumber", event.target.value)
                }
                placeholder="T1234567890123"
              />
              <small className="mutedText">{tr("invoiceNumberHint")}</small>
            </label>
            <label>
              {tc("email")}
              <input
                type="email"
                value={settings.email}
                onChange={(event) => update("email", event.target.value)}
              />
            </label>
            <LocalizedContentEditor value={settings} onChange={value=>{setSettings(value);setSaved(false);}} field="bookingNotice" label="Quy định / lưu ý khi đến salon" />
            <LocalizedContentEditor value={settings} onChange={value=>{setSettings(value);setSaved(false);}} field="about" label="Giới thiệu salon" />
            <label>
              {tr("logo")}
              <input type="file" accept="image/*" onChange={uploadLogo} />
            </label>
            {settings.logoUrl && (
              <img
                className="settingsLogoPreview"
                src={settings.logoUrl}
                alt="Salon logo"
              />
            )}
            {qrUploadError && <p className="errorNote">{qrUploadError}</p>}
          </section>
        )}
        {activePanel === "business" && (
          <section className="card settingsPanel">
            <h2>{tr("businessHours")}</h2>
            <label>
              {tr("open")}
              <input
                type="time"
                value={settings.openTime}
                onChange={(event) => update("openTime", event.target.value)}
              />
            </label>
            <label>
              {tr("close")}
              <input
                type="time"
                value={settings.closeTime}
                onChange={(event) => update("closeTime", event.target.value)}
              />
            </label>
            <label>
              Khung giờ đóng lịch (mỗi dòng: YYYY-MM-DD HH:MM-HH:MM)
              <textarea rows="4" value={(settings.closedPeriods || []).join("\n")} onChange={(event) => update("closedPeriods", event.target.value.split("\n").map((v) => v.trim()).filter(Boolean))} placeholder="2026-10-31 13:00-15:00" />
            </label>
            <label>
              Đóng lịch riêng nhân viên (mỗi dòng: staffId YYYY-MM-DD HH:MM-HH:MM)
              <textarea rows="4" value={(settings.staffClosedPeriods || []).join("\n")} onChange={(event) => update("staffClosedPeriods", event.target.value.split("\n").map((v) => v.trim()).filter(Boolean))} placeholder="staff-1 2026-10-31 13:00-15:00" />
            </label>
            <label>
              {tr("tax")}
              <input
                type="number"
                value={settings.taxRate}
                onChange={(event) =>
                  update("taxRate", Number(event.target.value))
                }
              />
            </label>
            <label>
              {tr("taxMode")}
              <select
                value={settings.taxMode}
                onChange={(event) => update("taxMode", event.target.value)}
              >
                <option value="exclusive">{tr("taxExclusive")}</option>
                <option value="inclusive">{tr("taxInclusive")}</option>
              </select>
            </label>
            <label>
              {tr("cancelLimit")}
              <input
                type="number"
                value={settings.cancellationHours}
                onChange={(event) =>
                  update("cancellationHours", Number(event.target.value))
                }
              />
            </label>
          </section>
        )}
        {activePanel === "automation" && (
          <section className="card settingsPanel">
            <h2>{tr("automation")}</h2>
            <label className="toggleLine">
              <input
                type="checkbox"
                checked={settings.autoConfirm}
                onChange={(event) =>
                  update("autoConfirm", event.target.checked)
                }
              />{" "}
              {tr("autoConfirm")}
            </label>
            <label className="toggleLine">
              <input
                type="checkbox"
                checked={settings.emailReminder}
                onChange={(event) =>
                  update("emailReminder", event.target.checked)
                }
              />{" "}
              {tr("emailReminder")}
            </label>
            <label className="toggleLine">
              <input
                type="checkbox"
                checked={settings.lineReminder}
                onChange={(event) =>
                  update("lineReminder", event.target.checked)
                }
              />{" "}
              {tr("lineReminder")}
            </label>
            <label className="toggleLine">
              <input
                type="checkbox"
                checked={settings.depositRequired}
                onChange={(event) =>
                  update("depositRequired", event.target.checked)
                }
              />{" "}
              {tr("deposit")}
            </label>
            <div className="staffScheduleDay">
              <h3>Email cảm ơn sau khi thanh toán</h3>
              <label className="toggleLine"><input type="checkbox" checked={Boolean(settings.thankYouEmailEnabled)} onChange={(event) => update("thankYouEmailEnabled", event.target.checked)} /> Tự động gửi email cảm ơn</label>
              <label>Gửi sau khi khách thanh toán và kết thúc lịch (giờ)<input type="number" min="1" max="720" value={settings.thankYouDelayHours || 24} onChange={(event) => update("thankYouDelayHours", Math.min(720, Math.max(1, Number(event.target.value) || 1)))} /></label>
              <p className="mutedText">Chỉ gửi cho lịch đã kết thúc và có hóa đơn POS thanh toán đủ, gắn với đúng lịch hẹn. Cron kiểm tra mỗi ngày. Các biến có thể dùng: {"{customer}"}, {"{service}"}, {"{date}"}, {"{time}"}, {"{salon}"}. Lịch đã hủy sẽ không nhận email. Nội dung gốc được tự động dịch khi lưu; có thể sửa riêng từng ngôn ngữ.</p>
              <button type="button" className="ghost" disabled={thankYouTranslating} onClick={async () => { setThankYouTranslating(true); setThankYouTranslationError(""); try { const next = await translateThankYou(settings); setSettings(next); setSaved(false); } catch (error) { setThankYouTranslationError(error.message); } finally { setThankYouTranslating(false); } }}>{thankYouTranslating ? "Đang dịch…" : "Tự động dịch 5 ngôn ngữ"}</button>
              {thankYouTranslationError && <p role="alert">{thankYouTranslationError}</p>}
              <LocalizedContentEditor value={settings} onChange={(value) => { setSettings(value); setSaved(false); }} field="thankYouSubject" label="Tiêu đề email cảm ơn" multiline={false} />
              <LocalizedContentEditor value={settings} onChange={(value) => { setSettings(value); setSaved(false); }} field="thankYouBody" label="Nội dung email cảm ơn" />
            </div>
            {saved && <p className="successNote">{tr("saved")}</p>}
          </section>
        )}
        {activePanel === "payment" && (
          <section className="card settingsPanel paymentSettingsPanel">
            <h2>{tr("paymentSettings")}</h2>
            <p className="mutedText">{tr("paymentDesc")}</p>
            <div className="settingsPaymentMethods">
              {(settings.paymentMethods || defaultSettings.paymentMethods).map(
                (method) => (
                  <div className="settingsPaymentMethod" key={method.id}>
                    <input
                      value={method.label}
                      onChange={(event) =>
                        updatePaymentMethod(
                          method.id,
                          "label",
                          event.target.value,
                        )
                      }
                    />
                    <button
                      type="button"
                      className="ghost dangerButton"
                      onClick={() => removePaymentMethod(method.id)}
                    >
                      {tc("delete")}
                    </button>
                  </div>
                ),
              )}
              <button
                type="button"
                className="ghost"
                onClick={addPaymentMethod}
              >
                {tr("addPaymentMethod")}
              </button>
            </div>
            <label className="toggleLine">
              <input
                type="checkbox"
                checked={settings.qrEnabled}
                onChange={(event) => update("qrEnabled", event.target.checked)}
              />{" "}
              {language === "ja"
                ? "QRコード決済"
                : language === "en"
                  ? "QR code payment"
                  : "Thanh toán bằng mã QR"}
            </label>
            <label>
              {language === "ja"
                ? "QRコード画像"
                : language === "en"
                  ? "QR code image"
                  : "Ảnh mã QR"}
              <input type="file" accept="image/*" onChange={uploadQr} />
            </label>
            {qrUploadError && <p className="errorNote">{qrUploadError}</p>}
            {settings.qrImageUrl && (
              <img
                className="settingsQrPreview"
                src={settings.qrImageUrl}
                alt="QR code"
              />
            )}
            <label>
              {tr("bankName")}
              <input
                value={settings.bankName}
                onChange={(event) => update("bankName", event.target.value)}
              />
            </label>
            <label>
              {tr("bankAccount")}
              <input
                value={settings.bankAccount}
                onChange={(event) => update("bankAccount", event.target.value)}
              />
            </label>
            <label>
              {tr("holder")}
              <input
                value={settings.bankHolder}
                onChange={(event) => update("bankHolder", event.target.value)}
              />
            </label>
            <label>
              {tr("paymentNote")}
              <input
                value={settings.paymentNote}
                onChange={(event) => update("paymentNote", event.target.value)}
              />
            </label>
          </section>
        )}
        {activePanel === "printer" && (
          <section className="card settingsPanel printerSettingsPanel">
            <div>
              <p className="eyebrow">STAR mPOP</p>
              <h2>{printerCopy.title}</h2>
              <p className="mutedText">{printerCopy.desc}</p>
            </div>
            <div className="printerSettingsAction">
              <PrinterManager language={language} showLogoUpload={currentAccount?.role !== "cashier"} />
            </div>
            <p className="printerSupportNote">{printerCopy.support}</p>
          </section>
        )}
        {activePanel === "password" && isStaff && (
          <section className="card settingsPanel">
            <h2>Đổi mật khẩu đăng nhập</h2>
            <p className="mutedText">Tài khoản: {currentAccount.email}</p>
            <div className="formGrid">
              <label>
                Mật khẩu hiện tại
                <input
                  type="password"
                  value={passwordForm.current}
                  onChange={(event) =>
                    setPasswordForm({
                      ...passwordForm,
                      current: event.target.value,
                    })
                  }
                  required
                />
              </label>
              <label>
                Mật khẩu mới
                <input
                  type="password"
                  minLength={6}
                  value={passwordForm.next}
                  onChange={(event) =>
                    setPasswordForm({
                      ...passwordForm,
                      next: event.target.value,
                    })
                  }
                  required
                />
              </label>
              <label>
                Nhập lại mật khẩu mới
                <input
                  type="password"
                  minLength={6}
                  value={passwordForm.confirm}
                  onChange={(event) =>
                    setPasswordForm({
                      ...passwordForm,
                      confirm: event.target.value,
                    })
                  }
                  required
                />
              </label>
              <button
                className="primary"
                type="button"
                onClick={changeOwnPassword}
              >
                Đổi mật khẩu
              </button>
              {passwordMessage && (
                <p className="successNote">{passwordMessage}</p>
              )}
            </div>
          </section>
        )}
        {activePanel === "apps" && (
          <section className="card settingsPanel paymentSettingsPanel appSyncPanel">
            <div className="appSyncHero">
              <div><p className="eyebrow">BOOKING SYNC</p><h2>Đồng bộ lịch đặt</h2><p>Mainaill là lịch chuẩn. Booking từ bất kỳ nền tảng nào được đối chiếu theo ngày, giờ và nhân viên trước khi đồng bộ.</p></div>
              <span className="appSyncLive"><i /> Mainaill đang hoạt động</span>
            </div>

            <div className="appSyncFlow" aria-label="Luồng đồng bộ lịch">
              <article className="appSyncSource"><span className="appLogo mainaillLogo">M</span><div><strong>Mainaill</strong><small>Lịch chuẩn trung tâm</small></div><b>Nguồn chính</b></article>
              <div className="syncConnector" aria-hidden="true"><span>↔</span></div>
              <article><span className="appLogo hotpepperLogo">SB</span><div><strong>SALON BOARD</strong><small>HOT PEPPER Beauty</small></div><b className={(settings.salonboardLoginId || linkedAccounts.hotpepper?.some(Boolean)) ? "ready" : "setup"}>{(settings.salonboardLoginId || linkedAccounts.hotpepper?.some(Boolean)) ? "Đã cấu hình" : "Cần thiết lập"}</b></article>
              <div className="syncConnector" aria-hidden="true"><span>↔</span></div>
              <article><span className="appLogo nailieLogo">N</span><div><strong>Nailie</strong><small>Salon Manager</small></div><b className={(settings.nailieLoginId || linkedAccounts.nailie?.some(Boolean)) ? "ready" : "setup"}>{(settings.nailieLoginId || linkedAccounts.nailie?.some(Boolean)) ? "Đã cấu hình" : "Cần thiết lập"}</b></article>
            </div>

            <div className="appMappingHeader"><div><h3>Mapping nhân viên</h3><p>Chọn nhân viên Mainaill rồi gán đúng tên hoặc ID hiển thị trên từng nền tảng.</p></div><label>Nhân viên<select value={linkedStaffId} onChange={(event) => setLinkedStaffId(event.target.value)}>{staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label></div>

            <div className="appMappingWorkspace"><div className="appConnectorGrid">
              <article className="connectorSetupCard hotpepperCard">
                <header><span className="appLogo hotpepperLogo">SB</span><div><h3>SALON BOARD</h3><p>Một tài khoản salon, mapping riêng từng nhân viên.</p></div></header>
                <label>Tài khoản salon<input value={settings.salonboardLoginId || ""} onChange={(event) => update("salonboardLoginId", event.target.value)} placeholder="Tên đăng nhập hoặc account ID" /></label>
                <label>Mật khẩu HOT / SALON BOARD<input type="password" autoComplete="new-password" value={botPasswords.salonboard} onChange={(event) => setBotPasswords((current) => ({ ...current, salonboard: event.target.value }))} placeholder={botCredentialStatus.salonboard ? "Đã lưu · để trống nếu giữ mật khẩu" : "Nhập mật khẩu"} /></label>
                <button type="button" className="ghost" onClick={() => saveBotLogin("salonboard")}>Lưu đăng nhập HOT</button>
                <label>Tên hoặc mã của nhân viên trên SALON BOARD<div className="externalAccountRow"><input value={linkedAccounts.hotpepper?.[0] || ""} onChange={(event) => updateLinkedAccount("hotpepper", 0, event.target.value)} placeholder="Ví dụ: Mai Mai" /><button type="button" className="iconClearButton" aria-label="Xóa mapping SALON BOARD" onClick={() => updateLinkedAccount("hotpepper", 0, "")} disabled={!linkedAccounts.hotpepper?.[0]}>×</button></div></label>
              </article>

              <article className="connectorSetupCard nailieCard">
                <header><span className="appLogo nailieLogo">N</span><div><h3>Nailie</h3><p>Một tài khoản salon, mapping riêng từng nhân viên.</p></div></header>
                <label>Tài khoản salon<input value={settings.nailieLoginId || ""} onChange={(event) => update("nailieLoginId", event.target.value)} placeholder="Tên đăng nhập hoặc account ID" /></label>
                <label>Mật khẩu Nailie<input type="password" autoComplete="new-password" value={botPasswords.nailie} onChange={(event) => setBotPasswords((current) => ({ ...current, nailie: event.target.value }))} placeholder={botCredentialStatus.nailie ? "Đã lưu · để trống nếu giữ mật khẩu" : "Nhập mật khẩu"} /></label>
                <button type="button" className="ghost" onClick={() => saveBotLogin("nailie")}>Lưu đăng nhập Nailie</button>
                <label>Tên hoặc mã của nhân viên trên Nailie<div className="externalAccountRow"><input value={linkedAccounts.nailie?.[0] || ""} onChange={(event) => updateLinkedAccount("nailie", 0, event.target.value)} placeholder="Ví dụ: マイマイ hoặc mã nhân viên" /><button type="button" className="iconClearButton" aria-label="Xóa mapping Nailie" onClick={() => updateLinkedAccount("nailie", 0, "")} disabled={!linkedAccounts.nailie?.[0]}>×</button></div></label>
              </article>
            </div><aside className="linkedStaffDirectory"><header><div><h3>Nhân viên đã liên kết</h3><p>{linkedMappings.length} liên kết trên {staff.length} nhân viên</p></div><span>{linkedMappings.length}</span></header><div className="linkedStaffList">{linkedMappings.length ? linkedMappings.map((item) => <article key={`${item.staffId}-${item.platform}`}><div className={`linkedPlatformIcon ${item.platform}`}>{item.platform === "hotpepper" ? "SB" : "N"}</div><div className="linkedStaffInfo"><strong>{item.staffName}</strong><span>{item.platformLabel}</span><small>Tài khoản salon: {item.salonAccount}</small><small>Nhân viên ngoài: {item.externalStaff}</small></div><div className="linkedStaffActions"><button type="button" onClick={() => editLinkedMapping(item.staffId)}>Sửa</button><button type="button" className="danger" onClick={() => removeLinkedMapping(item.staffId, item.platform, item.staffName)}>Xóa</button></div></article>) : <div className="emptyLinkedStaff"><span>↗</span><strong>Chưa có nhân viên liên kết</strong><p>Chọn nhân viên và lưu mapping ở bên trái.</p></div>}</div></aside></div>

            {botCredentialMessage && <p role="status" className="successNote">{botCredentialMessage}</p>}
            <div className="appSyncNotice"><span>✓</span><p><strong>Đối chiếu an toàn</strong> Nếu hai nền tảng nhận lịch trùng nhân viên, Mainaill giữ nguyên cả hai và gửi Gmail để chủ quán phân công lại.</p></div>
            <div className="appSyncActions"><div>{saved && <p className="successNote">Đã lưu cấu hình đồng bộ.</p>}{qrUploadError && <p className="errorNote">{qrUploadError}</p>}</div><button className="primary" type="button" onClick={saveLinkedAccounts}>Lưu cấu hình đồng bộ</button></div>
          </section>
        )}
      </form>
      {activePanel === "staff" && (
        <section className="settingsStaffSection">
          <StaffManagement
            label={tr("staffPanel")}
            language={language}
            embedded
          />
        </section>
      )}
    </>
  );
}
