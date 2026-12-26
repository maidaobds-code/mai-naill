"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { staffIsOffAllDay } from "../lib/staffSchedule";
import { tx } from "../lib/i18nClean";
import { platforms, staff as seedStaff } from "../lib/salonData";
import { escapeHtml } from "../lib/webText";
import { useStaffStore } from "../lib/staffStore";
import { useAccountStore } from "../lib/accountStore";
import { useBookingStore } from "../lib/bookingStore";
import { japanToday } from "../lib/bookingMenu";
import { fetchSharedJson, forgetSharedJson, PUBLIC_SETTINGS_URL, startVisiblePolling } from "../lib/polling";
import { getAppSettings } from "./Settings";

const slots = [
  "09:00", "09:30", "10:00", "10:30", "11:00", "11:30",
  "12:00", "12:30", "13:00", "13:30", "14:00", "14:30",
  "15:00", "15:30", "16:00", "16:30", "17:00", "17:30",
  "18:00", "18:30", "19:00", "19:30", "20:00", "20:30", "21:00", "21:30", "22:00", "22:30", "23:00"
];
const intervalSlots = slots.slice(0, -1);
const timelineStart = 9 * 60;
const timelineEnd = 23 * 60;
const EMPTY_STAFF = { id: "", name: "", role: "", color: "#cbd5e1", status: "" };

const copy = {
  zh: { desc: "时间横向显示，员工按行排列，预约块按时长展示。", previous: "上一页", today: "今天", next: "下一页", day: "日", week: "周", month: "月", checkout: "收银", newBooking: "+ 新预约", selectedDay: "已选日期", dayBookings: "当天预约", weekTotal: "本周预约", monthTotal: "本月预约", dayView: "日视图", staff: "员工", appointment: "预约", noBooking: "暂无预约", more: "+{count} 个预约", newLabel: "新预约", editLabel: "编辑预约", date: "日期", customer: "客户", phone: "电话号码", platform: "平台", start: "开始", end: "结束", deleteBooking: "删除预约", save: "保存更改", conflict: "该员工此时间段已有其他预约，请选择其他时间。" },
  ko: { desc: "시간은 가로로, 직원은 세로 행으로 표시됩니다. 예약 블록은 소요 시간에 맞춰 표시됩니다.", previous: "이전", today: "오늘", next: "다음", day: "일", week: "주", month: "월", checkout: "결제", newBooking: "+ 새 예약", selectedDay: "선택한 날짜", dayBookings: "오늘의 예약", weekTotal: "주간 예약", monthTotal: "월간 예약", dayView: "일 보기", staff: "직원", appointment: "예약", noBooking: "예약 없음", more: "+{count}개 예약", newLabel: "새 예약", editLabel: "예약 수정", customer: "고객", phone: "전화번호", platform: "플랫폼", start: "시작", end: "종료", deleteBooking: "예약 삭제", save: "변경 저장", conflict: "이 직원에게 겹치는 예약이 있습니다. 다른 시간을 선택하세요." },
  vi: { desc: "Thời gian nằm ngang. Nhân viên là từng hàng dọc. Khối lịch kéo dài theo thời lượng hẹn.", previous: "Trước", today: "Hôm nay", next: "Sau", day: "Ngày", week: "Tuần", month: "Tháng", checkout: "Tính tiền", newBooking: "+ Lịch mới", selectedDay: "Ngày đã chọn", dayBookings: "Lịch trong ngày", weekTotal: "Tổng tuần", monthTotal: "Tổng tháng", dayView: "Xem theo ngày", staff: "Nhân viên", appointment: "lịch hẹn", noBooking: "Chưa có lịch", more: "+{count} lịch khác", newLabel: "LỊCH HẸN MỚI", editLabel: "CHỈNH SỬA LỊCH HẸN", date: "Ngày", customer: "Khách hàng", phone: "Số điện thoại", platform: "Nền tảng", start: "Bắt đầu", end: "Kết thúc", deleteBooking: "Xóa lịch hẹn", save: "Lưu thay đổi", conflict: "Khoảng thời gian này đã có lịch hẹn của khách khác với nhân viên này. Vui lòng chọn thời gian khác." },
  ja: { desc: "時間は横軸、スタッフは縦の行です。予約ブロックは所要時間に合わせて表示されます。", previous: "前へ", today: "今日", next: "次へ", day: "日", week: "週", month: "月", checkout: "会計", newBooking: "+ 新規予約", selectedDay: "選択日", dayBookings: "当日の予約", weekTotal: "週合計", monthTotal: "月合計", dayView: "日表示", staff: "スタッフ", appointment: "予約", noBooking: "予約なし", more: "+{count}件", newLabel: "新規予約", editLabel: "予約編集", date: "日付", customer: "顧客", phone: "電話番号", platform: "プラットフォーム", start: "開始", end: "終了", deleteBooking: "予約削除", save: "保存して同期", conflict: "この時間帯には、このスタッフの別の予約があります。別の時間を選択してください。" },
  en: { desc: "Time runs horizontally. Staff are vertical rows. Booking blocks stretch by appointment duration.", previous: "Previous", today: "Today", next: "Next", day: "Day", week: "Week", month: "Month", checkout: "Checkout", newBooking: "+ New booking", selectedDay: "Selected day", dayBookings: "Day bookings", weekTotal: "Week total", monthTotal: "Month total", dayView: "Day view", staff: "Staff", appointment: "bookings", noBooking: "No bookings", more: "+{count} more", newLabel: "NEW BOOKING", editLabel: "EDIT BOOKING", date: "Date", customer: "Customer", phone: "Phone", platform: "Platform", start: "Start", end: "End", deleteBooking: "Delete booking", save: "Save and sync", conflict: "This time overlaps another appointment for the selected staff member. Please choose another time." },
};

// Customer contact and what they booked, shown at the top of the booking popup.
function BookingSummary({ booking, dateText }) {
  const items = Array.isArray(booking.items) ? booking.items.filter((item) => item?.name) : [];
  const service = items.length ? "" : String(booking.service || "").trim();
  const note = String(booking.note || booking.notes || booking.memo || booking.request || "").trim();
  const price = Number(booking.price || 0);
  const yenText = (value) => `¥${Math.round(Number(value) || 0).toLocaleString("ja-JP")}`;
  return (
    <div className="selectedRange">
      <strong>{booking.start} - {booking.end}</strong>
      <span>{dateText} · {platformFor(booking.source).name}</span>
      {booking.email && <small className="bookingSummaryEmail">✉ <a href={`mailto:${booking.email}`}>{booking.email}</a></small>}
      {(items.length > 0 || service) && (
        <div className="bookingSummaryMenu">
          {items.length ? items.map((item, index) => <p key={`${item.name}-${index}`}><span>{item.name}</span>{item.price ? <b>{yenText(item.price)}</b> : null}</p>) : <p><span>{service}</span></p>}
        </div>
      )}
      {price > 0 && <small className="bookingSummaryTotal">Tổng: <b>{yenText(price)}</b></small>}
      {note && <small className="bookingSummaryNote">Ghi chú: {note}</small>}
    </div>
  );
}

function platformFor(id) {
  return platforms.find((platform) => platform.id === id) || platforms[0];
}

function staffFor(name, staffList = seedStaff) {
  return staffList.find((member) => member.name === name) || staffList[0] || EMPTY_STAFF;
}

function bookingDay(booking) {
  return booking.day || 6;
}

function addDays(date, amount) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

function addMonths(date, amount) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(1);
  value.setUTCMonth(value.getUTCMonth() + amount);
  return value.toISOString().slice(0, 10);
}

function dateLabel(date) {
  return String(date || "").replaceAll("-", "/");
}

function sameBookingDate(booking, date) {
  if (booking.date) return booking.date === date;
  return bookingDay(booking) === Number(date.slice(-2));
}

function calendarStaffName(value) {
  return String(value || "").split(/\r?\n/).map((line) => line.trim()).find(Boolean) || "";
}

function comparableStaffName(value) {
  return calendarStaffName(value).replace(/\s+/g, "").toLowerCase();
}

function mondayFor(date) {
  const value = new Date(`${date}T12:00:00Z`);
  const offset = (value.getUTCDay() + 6) % 7;
  return addDays(date, -offset);
}

function monthDates(date) {
  const [year, month] = date.split("-").map(Number);
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: count }, (_, index) => `${year}-${String(month).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`);
}

function toMinutes(time) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function japanClock() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, seconds: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) };
}

function bookingStyle(booking, rangeStart = timelineStart, rangeEnd = timelineEnd) {
  const start = Math.max(rangeStart, toMinutes(booking.start));
  const end = Math.min(rangeEnd, toMinutes(booking.end));
  const total = rangeEnd - rangeStart;
  return {
    left: `${((start - rangeStart) / total) * 100}%`,
    width: `${Math.max(5, ((end - start) / total) * 100)}%`,
  };
}

function overlapLayout(bookings) {
  const ordered = [...bookings].sort((a, b) => toMinutes(a.start) - toMinutes(b.start) || toMinutes(a.end) - toMinutes(b.end));
  const laneEnds = [];
  const layout = new Map();
  ordered.forEach((booking) => {
    const start = toMinutes(booking.start);
    const end = toMinutes(booking.end);
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(end); } else laneEnds[lane] = end;
    layout.set(booking.id, { lane, lanes: 1 });
  });
  layout.forEach((value, id) => {
    const booking = bookings.find((item) => item.id === id);
    const overlaps = bookings.filter((item) => toMinutes(item.start) < toMinutes(booking.end) && toMinutes(item.end) > toMinutes(booking.start));
    value.lanes = Math.max(1, ...overlaps.map((item) => (layout.get(item.id)?.lane ?? 0) + 1));
  });
  return layout;
}

function blankBooking(date, hour, member = EMPTY_STAFF) {
  const day = Number(String(date).slice(-2));
  return {
    id: `draft-${day}-${hour}-${member.id}`,
    day,
    date,
    start: hour,
    end: slots[slots.indexOf(hour) + 2] || "23:00",
    customer: "",
    phone: "",
    service: "Gel One Color",
    staff: member.name,
    staffId: member.id,
    staffEmail: member.email || "",
    staffRole: member.role || "",
    staffPhone: member.phone || "",
    source: "direct",
    draft: true,
  };
}

export default function CalendarResourceTimeline({ label = "Calendar", language = "vi", onCheckout }) {
  const c = copy[language] || copy.vi;
  const tc = (key) => tx(language, "common", key);
  const [view, setView] = useState("day");
  const [selectedDate, setSelectedDate] = useState(japanToday);
  const selectedDay = Number(selectedDate.slice(-2));
  const [selected, setSelected] = useState(() => blankBooking(japanToday(), "10:00", EMPTY_STAFF));
  const [modalOpen, setModalOpen] = useState(false);
  const moveRef = useRef(null);
  const [dragPreview, setDragPreview] = useState(null);
  const [movingId, setMovingId] = useState(null);
  const [moveStatus, setMoveStatus] = useState("");
  const [dragStart, setDragStart] = useState(null);
  const [paintRange, setPaintRange] = useState(null);
  const [bookingError, setBookingError] = useState("");
  const [, setClockTick] = useState(0);
  const [settings, setSettings] = useState(getAppSettings);
  const { bookings, saveBookingRecord, removeBooking } = useBookingStore();
  const { staff: staffMembers } = useStaffStore();
  const { accounts, currentAccount } = useAccountStore();
  const staff = staffMembers;
  const startMinutes = toMinutes(settings.openTime || "09:00");
  const endMinutes = toMinutes(settings.closeTime || "23:00");
  const visibleSlots = slots.filter((slot) => toMinutes(slot) >= startMinutes && toMinutes(slot) <= endMinutes);
  const visibleIntervalSlots = visibleSlots.slice(0, -1);
  function closedRangesFor(member) {
    const ranges = [];
    for (const raw of settings.closedPeriods || []) {
      const match = String(raw).match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})-(\d{2}:\d{2})$/);
      if (match && match[1] === selectedDate) ranges.push({ start: match[2], end: match[3], label: "Đóng cả quán", scope: "salon" });
    }
    for (const raw of settings.staffClosedPeriods || []) {
      const match = String(raw).match(/^(.+?)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})-(\d{2}:\d{2})$/);
      if (match && [String(member.id), String(member.name).trim().toLowerCase()].includes(String(match[1]).trim().toLowerCase()) && match[2] === selectedDate) ranges.push({ start: match[3], end: match[4], label: "Đóng nhân viên", scope: "staff" });
    }
    return ranges.map((range) => ({ ...range, left: `${Math.max(0, (toMinutes(range.start) - startMinutes) / Math.max(1, endMinutes - startMinutes) * 100)}%`, width: `${Math.max(0, Math.min(100, (toMinutes(range.end) - toMinutes(range.start)) / Math.max(1, endMinutes - startMinutes) * 100))}%` }));
  }
  function staffIsClosedForRange(member, start, end) {
    return (settings.staffClosedPeriods || []).some((raw) => {
      const match = String(raw).match(/^(.+?)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})-(\d{2}:\d{2})$/);
      return match && [String(member?.id), String(member?.name).trim().toLowerCase()].includes(String(match[1]).trim().toLowerCase()) && match[2] === selectedDate && toMinutes(start) < toMinutes(match[4]) && toMinutes(end) > toMinutes(match[3]);
    });
  }
  const selectedStaffId = staff.find((member) => member.name === selected.staff || String(member.id) === String(selected.staffId))?.id || selected.staffId || selected.staff;
  const periodKey = `${selectedDate} ${selected.start}-${selected.end}`;
  const staffPeriodKey = `${selectedStaffId} ${periodKey}`;
  const isStaffClosed = (settings.staffClosedPeriods || []).includes(staffPeriodKey);
  const isSalonClosed = (settings.closedPeriods || []).includes(periodKey);
  const selectedStaffClosedPeriods = (settings.staffClosedPeriods || []).filter((raw) => {
    const match = String(raw).match(/^(.+?)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})-(\d{2}:\d{2})$/);
    const selectedMember = staff.find((member) => String(member.id) === String(selectedStaffId) || member.name === selected.staff);
    return match && [String(selectedStaffId), String(selectedMember?.name || selected.staff).trim().toLowerCase()].includes(String(match[1]).trim().toLowerCase()) && match[2] === selectedDate && toMinutes(selected.start) < toMinutes(match[4]) && toMinutes(selected.end) > toMinutes(match[3]);
  });
  const selectedStaffIsClosed = selectedStaffClosedPeriods.length > 0;
  const pressRef = useRef(null);
  const paintRef = useRef(null);
  const touchTapRef = useRef({ key: "", at: 0 });
  const bookingTapRef = useRef({ id: null, at: 0 });
  const activeTouchPointers = useRef(new Set());
  const touchGestureRef = useRef(null);
  const timelineShellRef = useRef(null);
  const twoFingerPanRef = useRef(null);
  const suppressTouchActionRef = useRef(false);
  useEffect(() => {
    const shell = timelineShellRef.current;
    if (!shell) return;
    const center = (touches) => ({ x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 });
    const start = (event) => {
      if (event.touches.length < 2) return;
      twoFingerPanRef.current = center(event.touches);
      suppressTouchActionRef.current = true;
      paintRef.current = null;
      moveRef.current = null;
      clearTimeout(pressRef.current);
      setPaintRange(null);
      setMovingId(null);
      setDragPreview(null);
    };
    const move = (event) => {
      if (event.touches.length < 2) return;
      event.preventDefault();
      const next = center(event.touches);
      const last = twoFingerPanRef.current || next;
      shell.scrollLeft -= next.x - last.x;
      if (shell.scrollHeight > shell.clientHeight) shell.scrollTop -= next.y - last.y;
      else window.scrollBy(0, last.y - next.y);
      twoFingerPanRef.current = next;
    };
    const end = (event) => { if (event.touches.length < 2) twoFingerPanRef.current = null; };
    shell.addEventListener("touchstart", start, { passive: true });
    shell.addEventListener("touchmove", move, { passive: false });
    shell.addEventListener("touchend", end);
    shell.addEventListener("touchcancel", end);
    return () => {
      shell.removeEventListener("touchstart", start);
      shell.removeEventListener("touchmove", move);
      shell.removeEventListener("touchend", end);
      shell.removeEventListener("touchcancel", end);
    };
  }, [view]);
  const selectedDayBookings = bookings.filter((booking) => sameBookingDate(booking, selectedDate));
  const pendingDayBookings = selectedDayBookings.filter((booking) => booking.assignmentStatus === "PENDING_ASSIGNMENT");
  const mappedStaffKeys = new Set(staff.flatMap((member) => [String(member.id || ""), comparableStaffName(member.name)]).filter(Boolean));
  // `unmapped`, not `external`: every saved staff member has an `external`
  // object with their HOT/Nailie account names.
  const externalStaff = [...new Map(selectedDayBookings.filter((booking) => booking.staff && !mappedStaffKeys.has(String(booking.staffId || "")) && !mappedStaffKeys.has(comparableStaffName(booking.staff))).map((booking) => {
    const name = calendarStaffName(booking.staff);
    return [comparableStaffName(name), { id: `external-${comparableStaffName(name)}`, name, color: "#f59e0b", status: "HOT · chưa mapping", unmapped: true }];
  })).values()];
  const offStaffBookings=selectedDayBookings.filter(booking=>staff.some(member=>staffIsOffAllDay(member,selectedDate,settings)&&(String(booking.staffId)===String(member.id)||booking.staff===member.name)));
  // Keep every configured employee visible. Closed/holiday periods are rendered
  // as grey blocks in the lane so a full-day closure cannot be mistaken for a
  // missing employee or silently cause re-assignment.
  const calendarStaff = [...staff, ...externalStaff];
  const weekStart = mondayFor(selectedDate);
  const weekDates = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const visibleMonthDates = monthDates(selectedDate);
  const weekTotal = bookings.filter((booking) => weekDates.some((date) => sameBookingDate(booking, date))).length;
  const monthTotal = bookings.filter((booking) => visibleMonthDates.some((date) => sameBookingDate(booking, date))).length;
  const currentClock = japanClock();
  const startSeconds = startMinutes * 60;
  const endSeconds = endMinutes * 60;
  // Keep the live indicator at the actual minute. Each 30-minute cell is
  // therefore divided conceptually into 30 one-minute positions: 15:26 stays
  // inside 15:00–15:30, while 15:31 moves into 15:30–16:00.
  const currentTimelineSeconds = Math.floor(currentClock.seconds / 60) * 60;
  const currentTimelineMinutes = currentTimelineSeconds / 60;
  const showCurrentTime = selectedDate === currentClock.date && currentClock.seconds >= startSeconds && currentClock.seconds <= endSeconds;
  const timelineFirstMinutes = visibleIntervalSlots.length ? toMinutes(visibleIntervalSlots[0]) : startMinutes;
  const currentTimeSlotIndex = Math.max(0, (currentTimelineMinutes - timelineFirstMinutes) / 30);
  const currentTimeLeft = `calc(${currentTimeSlotIndex} * var(--timeline-slot-width))`;

  useEffect(() => {
    const loadSettings = () => fetchSharedJson(PUBLIC_SETTINGS_URL, { maxAgeMs: 10_000 }).then((result) => result.value && setSettings((current) => ({ ...current, ...result.value }))).catch(() => {});
    loadSettings();
    // Closed periods change rarely and this tab applies its own edits at once; 60s (was 10s).
    return startVisiblePolling(loadSettings, 60_000);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!staff.length || !selected?.draft) return;
    const current = staff.find((member) => member.name === selected.staff) || staff[0];
    if (current && current.name !== selected.staff) setSelected((value) => ({ ...value, staff: current.name }));
  }, [staff, selected?.draft, selected?.staff]);

  function openDay(date) {
    setSelectedDate(date);
    setView("day");
    setSelected(blankBooking(date, "10:00", staff[0] || seedStaff[0]));
  }

  function navigatePeriod(amount) {
    setSelectedDate((current) => view === "month" ? addMonths(current, amount) : addDays(current, amount * (view === "week" ? 7 : 1)));
  }

  function openNewBookingForDate(date) {
    if (!staff.length) return;
    setSelectedDate(date);
    setSelected(blankBooking(date, "10:00", staff[0]));
    setModalOpen(true);
  }

  function beginSelect(hour, member) {
    setDragStart({ hour, member, startedAt: Date.now() });
  }

  function openSelection(hour, member) {
    if (!dragStart || dragStart.member.id !== member.id) {
      setSelected(blankBooking(selectedDate, hour, member));
      setModalOpen(true);
      setDragStart(null);
      return;
    }
    const startIndex = visibleSlots.indexOf(dragStart.hour);
    const endIndex = visibleSlots.indexOf(hour);
    const firstIndex = Math.min(startIndex, endIndex);
    const lastIndex = Math.max(startIndex, endIndex);
    setSelected({ ...blankBooking(selectedDate, visibleSlots[firstIndex], member), end: visibleSlots[Math.min(lastIndex + 1, visibleSlots.length - 1)] });
    setModalOpen(true);
    setDragStart(null);
  }

  function finishSelect(hour, member) {
    if (!dragStart) return;
    if (Date.now() - dragStart.startedAt < 850) {
      setDragStart(null);
      return;
    }
    openSelection(hour, member);
  }

  function beginPaint(event, hour, member) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.pointerType === "touch") {
      if (suppressTouchActionRef.current) return;
      if (activeTouchPointers.current.size > 1) return;
      const key = `${member.id}:${hour}`;
      const now = Date.now();
      if (touchTapRef.current.key === key && now - touchTapRef.current.at < 420) {
        touchTapRef.current = { key: "", at: 0 };
        setSelected(blankBooking(selectedDate, hour, member));
        setModalOpen(true);
        return;
      }
      touchTapRef.current = { key, at: now };
      touchGestureRef.current = { x: event.clientX, y: event.clientY };
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    paintRef.current = { pointerId: event.pointerId, member, startHour: hour, endHour: hour, pointerType: event.pointerType, moved: false };
    setPaintRange({ memberId: member.id, startHour: hour, endHour: hour });
  }

  function movePaint(event) {
    const painting = paintRef.current;
    if (!painting || painting.pointerId !== event.pointerId) return;
    if (painting.pointerType === "touch" && activeTouchPointers.current.size > 1) return;
    event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(".slotHit");
    const hour = target?.dataset?.hour;
    const memberId = target?.dataset?.member;
    if (painting.pointerType === "touch" && touchGestureRef.current && Math.hypot(event.clientX - touchGestureRef.current.x, event.clientY - touchGestureRef.current.y) > 12) painting.moved = true;
    if (!hour || memberId !== painting.member.id || hour === painting.endHour) return;
    painting.endHour = hour;
    painting.moved = true;
    setPaintRange({ memberId, startHour: painting.startHour, endHour: hour });
  }

  function finishPaint(event) {
    const painting = paintRef.current;
    if (!painting || painting.pointerId !== event.pointerId) return;
    event.preventDefault();
    if (painting.pointerType === "touch" && (!painting.moved || activeTouchPointers.current.size > 1 || suppressTouchActionRef.current)) { paintRef.current = null; setPaintRange(null); return; }
    const startIndex = visibleIntervalSlots.indexOf(painting.startHour);
    const endIndex = visibleIntervalSlots.indexOf(painting.endHour);
    const firstIndex = Math.min(startIndex, endIndex);
    const lastIndex = Math.max(startIndex, endIndex);
    setSelected({ ...blankBooking(selectedDate, visibleSlots[firstIndex], painting.member), end: visibleSlots[Math.min(lastIndex + 1, visibleSlots.length - 1)] });
    paintRef.current = null;
    setPaintRange(null);
    setModalOpen(true);
  }

  function isPainted(hour, memberId) {
    if (!paintRange || paintRange.memberId !== memberId) return false;
    const slotIndex = visibleIntervalSlots.indexOf(hour);
    const startIndex = visibleIntervalSlots.indexOf(paintRange.startHour);
    const endIndex = visibleIntervalSlots.indexOf(paintRange.endHour);
    return slotIndex >= Math.min(startIndex, endIndex) && slotIndex <= Math.max(startIndex, endIndex);
  }

  useEffect(()=>()=>{ clearTimeout(pressRef.current); moveRef.current=null; },[]);
  // Show the drag result (including errors such as a taken slot), then hide it.
  useEffect(()=>{ if(!moveStatus||movingId)return; const timer=setTimeout(()=>setMoveStatus(""),6000); return ()=>clearTimeout(timer); },[moveStatus,movingId]);
  function beginBookingMove(event, booking) {
    if (event.pointerType === "touch" && suppressTouchActionRef.current) return;
    if(event.button !== undefined && event.button !== 0) return;
    event.stopPropagation();
    clearTimeout(pressRef.current);
    const pointerId=event.pointerId;
    const box=event.currentTarget.getBoundingClientRect();
    moveRef.current={booking,pointerId,x:event.clientX,y:event.clientY,grabX:event.clientX-box.left,grabY:event.clientY-box.top,width:box.width,height:box.height,grabMinutes:(event.clientX-box.left)/Math.max(1,box.width)*(toMinutes(booking.end)-toMinutes(booking.start)),active:false,target:null,element:event.currentTarget};
    event.currentTarget.setPointerCapture?.(pointerId);
    pressRef.current=setTimeout(()=>{if(moveRef.current?.pointerId===pointerId){moveRef.current.active=true;setMovingId(booking.id);setDragPreview({booking,left:box.left,top:box.top,width:box.width,height:box.height});setMoveStatus("Kéo lịch sang nhân viên hoặc khung giờ mới rồi thả để lưu và đồng bộ.");}},650);
  }
  function moveBookingPointer(event) {
    const move=moveRef.current;if(!move||move.pointerId!==event.pointerId)return;
    if(!move.active){if(Math.hypot(event.clientX-move.x,event.clientY-move.y)>10){clearTimeout(pressRef.current);moveRef.current=null;}return;}
    event.preventDefault();
    const scroll=move.element.closest(".resourceTimelineShell");
    if(scroll){const edge=scroll.getBoundingClientRect();if(event.clientX>edge.right-28)scroll.scrollLeft+=20;else if(event.clientX<edge.left+28)scroll.scrollLeft-=20;}
    const targets=document.elementsFromPoint(event.clientX,event.clientY);
    const cell=targets.find(element=>element.matches?.('.slotHit[data-hour][data-member]'));
    const lane=targets.find(element=>element.matches?.('.resourceLane[data-member]'));
    if(lane){const box=lane.getBoundingClientRect();const minutes=Math.round(((event.clientX-box.left)/box.width*(endMinutes-startMinutes)-move.grabMinutes)/30)*30+startMinutes;move.target={staffId:lane.dataset.member,start:`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`};}
    else if(cell)move.target={staffId:cell.dataset.member,start:cell.dataset.hour};
    else move.target=null;
    const duration=toMinutes(move.booking.end)-toMinutes(move.booking.start);
    const targetStart=move.target?.start;const targetEnd=targetStart?toMinutes(targetStart)+duration:null;
    setDragPreview({booking:move.booking,left:event.clientX-move.grabX,top:event.clientY-move.grabY,width:move.width,height:move.height,target:move.target,end:targetEnd===null?null:`${String(Math.floor(targetEnd/60)).padStart(2,"0")}:${String(targetEnd%60).padStart(2,"0")}`});
  }
  async function finishBookingMove(event) {
    const move=moveRef.current;clearTimeout(pressRef.current);moveRef.current=null;setMovingId(null);setDragPreview(null);
    if(!move||move.pointerId!==event.pointerId||event.pointerType === "touch" && suppressTouchActionRef.current)return;
    if(!move.active){
      // Two quick taps/clicks on the same booking open its details at once
      // (touch screens never send dblclick; a long press is for moving).
      const now=Date.now();const last=bookingTapRef.current;
      if(last.id===move.booking.id&&now-last.at<450){bookingTapRef.current={id:null,at:0};setSelected(move.booking);setModalOpen(true);}
      else bookingTapRef.current={id:move.booking.id,at:now};
      return;
    }
    if(!move.target){setMoveStatus("Chưa chọn được ô đích; lịch giữ nguyên.");return;}
    const member=staff.find(item=>String(item.id)===String(move.target.staffId));
    if(!member){setMoveStatus("Chọn một nhân viên đã được cấu hình.");return;}
    const duration=toMinutes(move.booking.end)-toMinutes(move.booking.start);const start=toMinutes(move.target.start);const end=start+duration;
    if(start<startMinutes||end>endMinutes){setMoveStatus("Lịch vượt giờ mở cửa; lịch giữ nguyên.");return;}
    const next={...move.booking,date:selectedDate,staffId:member.id,staff:member.name,staffEmail:member.email||'',assignmentStatus:'ASSIGNED',start:move.target.start,end:`${String(Math.floor(end/60)).padStart(2,'0')}:${String(end%60).padStart(2,'0')}`};
    try{await saveBookingRecord(next);setMoveStatus("Đã chuyển lịch. Bot đang chờ đồng bộ khung cũ và khung mới trên HOT.");}catch(error){setMoveStatus(error.message);}
  }
  function cancelHold(){clearTimeout(pressRef.current);moveRef.current=null;setMovingId(null);setDragPreview(null);}
  function handleTimelinePointerDownCapture(event) {
    if (event.pointerType !== "touch") return;
    if (activeTouchPointers.current.size === 0) suppressTouchActionRef.current = false;
    activeTouchPointers.current.add(event.pointerId);
    if (activeTouchPointers.current.size >= 2) {
      suppressTouchActionRef.current = true;
      touchTapRef.current = { key: "", at: 0 };
      touchGestureRef.current = null;
      clearTimeout(pressRef.current);
      paintRef.current = null;
      moveRef.current = null;
      setPaintRange(null);
      setMovingId(null);
      setDragPreview(null);
    }
  }
  function handleTimelinePointerUpCapture(event) {
    if (event.pointerType === "touch") activeTouchPointers.current.delete(event.pointerId);
    if (event.pointerType === "touch" && activeTouchPointers.current.size === 0) touchGestureRef.current = null;
  }

  async function notifyAssignedStaff(booking, previousBooking) {
    const actorEmail = String(currentAccount?.email || "").trim().toLowerCase();
    const accountFor = (member, bookingRecord) => accounts.find((account) => account.email === member?.email || account.name === member?.name || account.staffName === member?.name || account.id === `staff-${member?.id}`) || accounts.find((account) => account.email === bookingRecord?.staffEmail);
    const assigned = staff.find((member) => member.name === booking.staff);
    const previousAssigned = previousBooking && staff.find((member) => member.name === previousBooking.staff);
    const assignedAccount = accountFor(assigned, booking);
    const previousAccount = accountFor(previousAssigned, previousBooking);
    const managerAccounts = accounts.filter((account) => ["owner", "manager"].includes(account.role) && account.email);
    const recipientPairs = [[assigned, assignedAccount, booking.staffEmail], [previousAssigned, previousAccount, previousBooking?.staffEmail], ...managerAccounts.map((account) => [null, account, account.email])];
    const recipients = [...new Map(recipientPairs.filter(([member, account, storedEmail]) => member?.email || account?.email || storedEmail).map(([member, account, storedEmail]) => {
      const email = String(member?.email || account?.email || storedEmail || "").trim().toLowerCase();
      return [email, { ...(member || {}), ...(account || {}), email, name: member?.name || account?.name || booking.staff }];
    })).values()].filter((recipient) => !actorEmail || recipient.email !== actorEmail);
    if (!recipients.length) return;
    const isNew = !previousBooking;
    const relevantFields = ["day", "start", "end", "customer", "phone", "service", "source", "status", "staff", "note"];
    const changed = isNew || relevantFields.some((field) => String(previousBooking?.[field] ?? "") !== String(booking?.[field] ?? ""));
    if (!changed) return;
    const siteUrl = typeof window !== "undefined" ? window.location.origin : "";
    const title = isNew ? "Lịch hẹn mới được phân công" : "Lịch hẹn đã được cập nhật";
    const button = siteUrl ? `<p style="text-align:center;margin:24px 0"><a href="${escapeHtml(siteUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#9333ea;color:#fff;text-decoration:none;font-weight:700">Mở trang quản lý lịch</a></p>` : "";
    const responses = await Promise.all(recipients.map((member) => fetch("/api/notifications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        to: member.email,
        subject: `Mai Beauty Salon · ${title} · ${booking.customer || "Khách hàng"}`,
        text: `${title}\nKhách hàng: ${booking.customer}\nNgày: ${booking.date || selectedDate}\nGiờ: ${booking.start} - ${booking.end}\nDịch vụ: ${booking.service || "-"}`,
        html: `<div style="margin:0;background:#fff7fb;padding:32px 16px;font-family:Arial,sans-serif;color:#332936"><div style="max-width:600px;margin:auto;background:#fff;border:1px solid #f0dce8;border-radius:20px;overflow:hidden"><div style="padding:22px 28px;background:linear-gradient(135deg,#f6d8ec,#eadcff);font-size:12px;letter-spacing:2px;color:#7c3f62">MAI BEAUTY SALON</div><div style="padding:28px"><h1 style="margin:0 0 16px;font-size:24px">${escapeHtml(title)}</h1><p style="font-size:15px;line-height:1.7">Xin chào ${escapeHtml(member.name)},<br/>${isNew ? "Bạn được phân công một lịch hẹn mới." : "Lịch hẹn liên quan đến bạn vừa được cập nhật."}</p><div style="margin:20px 0;padding:16px;border-radius:14px;background:#fff7fb;border:1px solid #f0dce8"><strong>Khách hàng:</strong> ${escapeHtml(booking.customer)}<br/><strong>Ngày:</strong> ${escapeHtml(booking.date || selectedDate)}<br/><strong>Giờ:</strong> ${escapeHtml(booking.start)} – ${escapeHtml(booking.end)}<br/><strong>Dịch vụ:</strong> ${escapeHtml(booking.service || "-")}</div>${button}<p style="margin:24px 0 0;color:#7b6b78;font-size:13px">Trân trọng,<br/><strong>Mai Beauty Salon</strong></p></div></div></div>`,
      }),
    }).catch(() => null)));
    if (responses.some((response) => !response?.ok)) throw new Error("Không thể gửi email cho nhân viên");
  }

  async function saveBooking() {
    const previousBooking = selected.draft ? null : bookings.find((booking) => booking.id === selected.id) || selected;
    const assigned = staff.find((member) => member.name === selected.staff) || staff.find((member) => String(member.id) === String(selected.staffId)) || staff[0];
    if (!assigned) {
      setBookingError("Chưa có nhân viên thật trên Supabase. Hãy tạo tài khoản nhân viên trước khi thêm lịch.");
      return;
    }
    const bookingToSave = {
      ...selected,
      staff: assigned.name,
      staffId: assigned.id,
      staffEmail: assigned.email || accounts.find((account) => account.name === assigned.name || account.staffName === assigned.name)?.email || "",
      staffRole: assigned.role || "",
      staffPhone: assigned.phone || "",
      assignmentStatus: selected.assignmentStatus === "PENDING_ASSIGNMENT" ? "ASSIGNED" : selected.assignmentStatus,
      approvalStatus: selected.assignmentStatus === "PENDING_ASSIGNMENT" ? "OWNER_CONFIRMED" : selected.approvalStatus,
      language: selected.language || "vi",
      id: selected.draft ? `booking-${Date.now()}` : selected.id,
      day: selectedDay,
      date: selectedDate,
      customer: selected.customer || "New customer",
      phone: selected.phone || "090-0000-0000",
      draft: false,
    };
    const startMinutes = toMinutes(bookingToSave.start);
    const endMinutes = toMinutes(bookingToSave.end);
    if (endMinutes <= startMinutes) {
      setBookingError(c.conflict);
      return;
    }
    const conflict = bookings.find((booking) => booking.id !== selected.id && sameBookingDate(booking, selectedDate) && (booking.staff === bookingToSave.staff || String(booking.staffId || "") === String(bookingToSave.staffId)) && startMinutes < toMinutes(booking.end) && endMinutes > toMinutes(booking.start));
    if (conflict) {
      setBookingError(c.conflict);
      return;
    }
    setBookingError("");
    try {
      const saved = await saveBookingRecord(bookingToSave);
      setSelected(saved);
      setModalOpen(false);

    } catch (error) {
      setBookingError(error.message || "Không thể lưu lịch hẹn lên Supabase.");
    }
  }

  function isPastScheduleRange(date, start, end) {
    const today = japanToday();
    if (date < today) return true;
    if (date > today) return false;
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
    const nowMinutes = Number(parts.find((part) => part.type === "hour")?.value || 0) * 60 + Number(parts.find((part) => part.type === "minute")?.value || 0);
    return toMinutes(end || start) <= nowMinutes;
  }

  async function closeSchedule(scope) {
    if (isPastScheduleRange(selectedDate, selected.start, selected.end)) {
      setBookingError("Khung giờ đã qua, không thể tạo tác vụ đóng lịch.");
      return;
    }
    const period = `${selectedDate} ${selected.start}-${selected.end}`;
    const selectedMember = staff.find((member) => member.name === selected.staff || String(member.id) === String(selected.staffId));
    const staffKey = selectedMember?.id || selected.staffId || selected.staff;
    const next = { ...settings };
    if (scope === "salon") next.closedPeriods = Array.from(new Set([...(settings.closedPeriods || []), period]));
    else next.staffClosedPeriods = Array.from(new Set([...(settings.staffClosedPeriods || []), `${staffKey} ${period}`]));
    setSettings(next);
    window.localStorage.setItem("nail-japan-settings", JSON.stringify(next));
    try {
      forgetSharedJson(PUBLIC_SETTINGS_URL);
      const settingsResponse = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
      const settingsResult = await settingsResponse.json().catch(() => ({}));
      if (!settingsResponse.ok || !settingsResult.ok) throw new Error(settingsResult.message || "Không thể lưu trạng thái đóng lịch.");
      const savedPeriods = scope === "salon" ? settingsResult.value?.closedPeriods : settingsResult.value?.staffClosedPeriods;
      const expectedPeriod = scope === "salon" ? period : `${staffKey} ${period}`;
      if (!Array.isArray(savedPeriods) || !savedPeriods.includes(expectedPeriod)) throw new Error("Server chưa xác nhận trạng thái đóng lịch.");
      const syncResponse = await fetch("/api/manual-sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "close", scope, date: selectedDate, start: selected.start, end: selected.end, staffId: staffKey, staff: selected.staff || selectedMember?.name || "" }) });
      const syncResult = await syncResponse.json().catch(() => ({}));
      if (!syncResponse.ok || !syncResult.ok) throw new Error(syncResult.message || "Bot không thể nhận tác vụ đóng lịch.");
      setBookingError("");
    } catch (error) {
      setBookingError(error.message || "Không thể đóng lịch và gửi tác vụ cho bot.");
      return;
    }
    setModalOpen(false);
  }

  async function reopenSchedule(scope, keepModalOpen = false) {
    if (isPastScheduleRange(selectedDate, selected.start, selected.end)) {
      setBookingError("Khung giờ đã qua, không thể tạo tác vụ mở lịch.");
      return;
    }
    const next = { ...settings, closedPeriods: [...(settings.closedPeriods || [])], staffClosedPeriods: [...(settings.staffClosedPeriods || [])] };
    if (scope === "salon") next.closedPeriods = next.closedPeriods.filter((value) => value !== periodKey);
    else next.staffClosedPeriods = next.staffClosedPeriods.filter((value) => selectedStaffClosedPeriods.length ? !selectedStaffClosedPeriods.includes(value) : value !== staffPeriodKey);
    setSettings(next);
    window.localStorage.setItem("nail-japan-settings", JSON.stringify(next));
    try {
      forgetSharedJson(PUBLIC_SETTINGS_URL);
      const settingsResponse = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(next) });
      if (!settingsResponse.ok) throw new Error("Không thể lưu trạng thái mở lịch.");
      const syncResponse = await fetch("/api/manual-sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation: "open", scope, date: selectedDate, start: selected.start, end: selected.end, staffId: selected.staffId || staff.find((member) => member.name === selected.staff)?.id || "", staff: selected.staff || "" }) });
      const syncResult = await syncResponse.json().catch(() => ({}));
      if (!syncResponse.ok || !syncResult.ok) throw new Error(syncResult.message || "Bot không thể nhận tác vụ mở lịch.");
      setBookingError("");
    } catch (error) {
      setBookingError(error.message || "Không thể mở lịch và gửi tác vụ cho bot.");
      return;
    }
    if (!keepModalOpen) setModalOpen(false);
  }

  async function deleteBooking() {
    if (selected.draft || !selected.id) return;
    setBookingError("");
    try {
      await removeBooking(selected.id);
      setSelected(blankBooking(selectedDate, "10:00", staff[0] || seedStaff[0]));
      setModalOpen(false);
    } catch (error) {
      setBookingError(error.message || "Không thể xóa lịch hẹn trên Supabase.");
    }
  }

  function checkoutSelected() {
    const bookingToCheckout = selected?.draft ? null : selected;
    if (!bookingToCheckout) return;
    window.localStorage.setItem("nail-japan-checkout-appointment", String(bookingToCheckout.id));
    setModalOpen(false);
    if (onCheckout) onCheckout(String(bookingToCheckout.id));
  }

  return (
    <>
      <div className="pageHead">
        <div>
          <p className="eyebrow">BOOKING CALENDAR</p>
          <h1>{label}</h1>
        </div>
        <div className="toolbar">
          <button className="ghost" onClick={() => navigatePeriod(-1)}>← <span>{c.previous}</span></button>
          <button className="ghost" onClick={() => setSelectedDate(japanToday())}>{c.today}</button>
          <button className="ghost" onClick={() => navigatePeriod(1)}><span>{c.next}</span> →</button>
          <button className={view === "day" ? "ghost activeSoft" : "ghost"} onClick={() => setView("day")}>{c.day}</button>
          <button className={view === "week" ? "ghost activeSoft" : "ghost"} onClick={() => setView("week")}>{c.week}</button>
          <button className={view === "month" ? "ghost activeSoft" : "ghost"} onClick={() => setView("month")}>{c.month}</button>
          <button className="primary" disabled={!staff.length} title={!staff.length ? "Hãy tạo nhân viên thật trước" : ""} onClick={() => { setSelected(blankBooking(selectedDate, "10:00", staff[0])); setModalOpen(true); }}>{c.newBooking}</button>
        </div>
      </div>

      {moveStatus && createPortal(<p className="bookingMoveToast" role="status">{moveStatus}</p>, document.body)}
      {dragPreview && createPortal(<div className="bookingDragGhost" style={{left:dragPreview.left,top:dragPreview.top,width:dragPreview.width,minHeight:dragPreview.height}}><strong>{dragPreview.target?.start||dragPreview.booking.start}–{dragPreview.end||dragPreview.booking.end}</strong><span>{dragPreview.booking.customer}</span><small>{staff.find(member=>String(member.id)===String(dragPreview.target?.staffId))?.name||"Kéo đến ô lịch mới"}</small></div>,document.body)}
      {offStaffBookings.length>0 && <div className="bookingMoveHint"><strong>Lịch hẹn của nhân viên đang nghỉ — cần sắp xếp lại:</strong>{offStaffBookings.map(booking=><button className="ghost" key={booking.id} onClick={()=>{setSelected(booking);setModalOpen(true);}}>{booking.staff} · {booking.start}–{booking.end} · {booking.customer}</button>)}</div>}
      <div className="calendarSummary">
        <div className="card summaryPill"><span>{c.selectedDay}</span><strong>{dateLabel(selectedDate)}</strong></div>
        <div className="card summaryPill"><span>{c.dayBookings}</span><strong>{selectedDayBookings.length}</strong></div>
        <div className="card summaryPill"><span>{c.weekTotal}</span><strong>{weekTotal}</strong></div>
        <div className="card summaryPill"><span>{c.monthTotal}</span><strong>{monthTotal}</strong></div>
      </div>

      {view === "day" && (
        <section className="card resourceTimelineShell" ref={timelineShellRef}>
          <div className="calendarHeader">
              <strong>{dateLabel(selectedDate)} · {c.dayView}</strong>
          </div>
          {pendingDayBookings.length > 0 && <div className="syncNotice warning"><strong>Lịch Nailie chờ phân công ({pendingDayBookings.length})</strong>{pendingDayBookings.map((booking) => <button type="button" className="ghost" key={booking.id} onClick={() => { setSelected(booking); setModalOpen(true); }}><span>{booking.start}–{booking.end} · {booking.requestedNailieAccount || "Nailie"} · {booking.service || "Nailie booking"}</span><small>Chờ chủ salon chọn nhân viên</small></button>)}</div>}
          <div className="resourceTimeline" onPointerDownCapture={handleTimelinePointerDownCapture} onPointerUpCapture={handleTimelinePointerUpCapture} onPointerCancelCapture={handleTimelinePointerUpCapture} style={{ gridTemplateColumns: `var(--timeline-staff-width) calc(${Math.max(1, visibleIntervalSlots.length)} * var(--timeline-slot-width))` }}>
            {showCurrentTime && <div className="currentTimeRail"><div className="currentTimeIndicator" style={{ left: currentTimeLeft }} aria-label={`Giờ hiện tại ${String(Math.floor(currentTimelineSeconds / 3600)).padStart(2, "0")}:${String(Math.floor(currentTimelineSeconds / 60) % 60).padStart(2, "0")}`}><span>{String(Math.floor(currentTimelineSeconds / 3600)).padStart(2, "0")}:{String(Math.floor(currentTimelineSeconds / 60) % 60).padStart(2, "0")}</span></div></div>}
            <div className="resourceHeader">{c.staff}</div>
            <div className="timeAxis" style={{ gridTemplateColumns: `repeat(${visibleIntervalSlots.length}, var(--timeline-slot-width))` }}>{visibleIntervalSlots.map((hour) => <span key={hour}>{hour}</span>)}</div>
            {calendarStaff.map((member) => {
              const memberBookings = selectedDayBookings.filter((booking) => member.unmapped ? comparableStaffName(booking.staff) === comparableStaffName(member.name) : comparableStaffName(booking.staff) === comparableStaffName(member.name) || String(booking.staffId || "") === String(member.id));
              const bookingLayout = overlapLayout(memberBookings);
              const bookingLaneCount = Math.max(1, ...[...bookingLayout.values()].map((item) => item.lanes));
              const memberClosedRanges = closedRangesFor(member);
              return (
                <div className="resourceRow" key={member.id}>
                  <div className="resourceStaff">
                    {member.avatarUrl ? <img className="avatar small resourceStaffAvatar" src={member.avatarUrl} alt={`Ảnh đại diện ${member.name}`} /> : <div className="avatar small" style={{ background: member.color }}>{member.name[0]}</div>}
                    <div><strong>{member.name}</strong><span>{member.status}</span></div>
                  </div>
                  <div className="resourceLane" data-member={member.id} style={{ backgroundSize: "var(--timeline-slot-width) 100%", height: bookingLaneCount > 1 ? `${Math.max(76, 10 + bookingLaneCount * 28 + 26)}px` : undefined }}>
                    {!member.unmapped && memberClosedRanges.map((range) => <button type="button" className="closedScheduleBlock" key={`${member.id}-${range.scope}-${range.start}-${range.end}`} style={{ left: range.left, width: range.width }} title={`${range.label}: ${range.start} - ${range.end}`} onClick={() => { setSelected({ ...blankBooking(selectedDate, range.start, member), start: range.start, end: range.end, closedScope: range.scope }); setModalOpen(true); }} aria-label={`${range.label} ${range.start}-${range.end}. Nhấn để bỏ khóa.`} />)}
                    {dragPreview?.target?.staffId===String(member.id) && dragPreview.end && <div className="bookingDropPreview" style={{left:`${(toMinutes(dragPreview.target.start)-startMinutes)/(endMinutes-startMinutes)*100}%`,width:`${(toMinutes(dragPreview.booking.end)-toMinutes(dragPreview.booking.start))/(endMinutes-startMinutes)*100}%`}}>{dragPreview.target.start}–{dragPreview.end}</div>}
                    <div className="slotHitGrid" style={{ gridTemplateColumns: `repeat(${visibleIntervalSlots.length}, var(--timeline-slot-width))` }}>
                      {visibleIntervalSlots.map((hour) => (
                        <button
                          className={`${isPainted(hour, member.id) ? "slotHit painting" : "slotHit"}${memberClosedRanges.some((range) => toMinutes(hour) < toMinutes(range.end) && toMinutes(hour) + 30 > toMinutes(range.start)) ? " closedSlotHit" : ""}`}
                          key={`${member.id}-${hour}`}
                          data-hour={hour}
                          data-member={member.id}
                          disabled={member.unmapped}
                          style={{ "--paint-color": member.color }}
                          onPointerDown={(event) => beginPaint(event, hour, member)}
                          onPointerMove={movePaint}
                          onPointerUp={finishPaint}
                          onPointerCancel={() => { paintRef.current = null; setPaintRange(null); }}
                          onDoubleClick={() => { setSelected(blankBooking(selectedDate, hour, member)); setModalOpen(true); }}
                        />
                      ))}
                    </div>
                    {memberBookings.map((booking) => {
                      const platform = platformFor(booking.source);
                      return (
                        <button
                          className={`timelineBooking${selected.id === booking.id ? " selectedBar" : ""}${movingId === booking.id ? " movingBooking" : ""}`}
                          key={booking.id}
                          style={{ ...bookingStyle(booking, startMinutes, endMinutes), ...(bookingLayout.get(booking.id)?.lanes > 1 ? { top: `${10 + bookingLayout.get(booking.id).lane * 28}px`, height: "26px" } : {}), borderColor: member.color, background: `${member.color}2b` }}
                          onPointerDown={event=>beginBookingMove(event, booking)}
                          onPointerMove={moveBookingPointer}
                          onPointerUp={finishBookingMove}
                          onPointerCancel={cancelHold}
                          onContextMenu={event=>event.preventDefault()}
                          onDoubleClick={() => { setSelected(booking); setModalOpen(true); }}
                        >
                          <strong>{booking.start} - {booking.end}</strong>
                          <span>{booking.customer}</span>
                          <small>{booking.phone} · {booking.service} · {platform.name}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {view === "week" && (
        <section className="card calendarPeriodCard">
          <div className="calendarPeriodNav"><button type="button" className="calendarArrow" onClick={() => navigatePeriod(-1)} aria-label="Tuần trước">←</button><strong>{dateLabel(weekDates[0])} – {dateLabel(weekDates[6])}</strong><button type="button" className="calendarArrow" onClick={() => navigatePeriod(1)} aria-label="Tuần sau">→</button></div>
          <div className="weekList weekCalendar">
          {weekDates.map((date) => {
            const dayName = new Intl.DateTimeFormat(language === "ja" ? "ja-JP" : language === "vi" ? "vi-VN" : "en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
            const dayBookings = bookings.filter((booking) => sameBookingDate(booking, date)).sort((a, b) => a.start.localeCompare(b.start));
            const isSelected = date === selectedDate;
            return (
              <div className={isSelected ? "weekListDay selectedWeekDay" : "weekListDay"} key={date}>
                <div className="weekListDayHeader"><button type="button" className="calendarDateButton" onClick={() => openDay(date)}><span className="weekDayTop"><small>{dayName}</small><em>{date.slice(5).replace("-", "/")}</em></span></button><span className="weekListCount">{dayBookings.length} {c.appointment}</span><button type="button" className="calendarAddButton" disabled={!staff.length} onClick={() => openNewBookingForDate(date)} aria-label={`Thêm lịch ${date}`}>+</button></div>
                <div className="weekBookingList">
                  {dayBookings.map((booking) => {
                    const member = staffFor(booking.staff);
                    const platform = platformFor(booking.source);
                    return (
                      <button type="button" className="weekBookingCard" key={booking.id} onClick={() => { setSelectedDate(date); setSelected(booking); setModalOpen(true); }} style={{ borderColor: member.color, background: `${member.color}16` }}>
                        <i style={{ background: member.color }} />
                        <span className="weekBookingTime"><b>{booking.start}–{booking.end}</b></span><strong>{booking.customer}</strong><span>{booking.service}</span><small>{booking.staff || "-"} · {platform.name}</small>
                      </button>
                    );
                  })}
                  {!dayBookings.length && <span className="weekEmptyState">{c.noBooking}</span>}
                </div>
              </div>
            );
          })}
          </div>
        </section>
      )}

      {view === "month" && (
        <section className="card calendarPeriodCard">
          <div className="calendarPeriodNav"><button type="button" className="calendarArrow" onClick={() => navigatePeriod(-1)} aria-label="Tháng trước">←</button><strong>{selectedDate.slice(0, 7).replace("-", "/")}</strong><button type="button" className="calendarArrow" onClick={() => navigatePeriod(1)} aria-label="Tháng sau">→</button></div>
          <div className="monthGrid">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((dayName) => <div className="monthHead" key={dayName}>{dayName}</div>)}
          {Array.from({ length: (new Date(`${visibleMonthDates[0]}T12:00:00Z`).getUTCDay() + 6) % 7 }, (_, index) => <div className="monthDay monthBlank" key={`blank-${index}`} />)}
          {visibleMonthDates.map((date) => {
            const day = Number(date.slice(-2));
            const dayBookings = bookings.filter((booking) => sameBookingDate(booking, date));
            return <div className={date === selectedDate ? "monthDay selectedMonthDay" : "monthDay"} key={date}><div className="calendarCellTop"><button type="button" className="calendarDateButton" onClick={() => openDay(date)}><strong>{day}</strong></button><button type="button" className="calendarAddButton" disabled={!staff.length} onClick={() => openNewBookingForDate(date)} aria-label={`Thêm lịch ${date}`}>+</button></div><button type="button" className="monthBookingCount" onClick={() => openDay(date)}>{dayBookings.length} {c.appointment}</button><div className="monthBookingPreview">{dayBookings.slice(0, 2).map((booking) => <button type="button" key={booking.id} onClick={() => { setSelectedDate(date); setSelected(booking); setModalOpen(true); }}><i style={{ background: staffFor(booking.staff).color }} /><span>{booking.start} {booking.customer}</span></button>)}</div><em>{dayBookings.slice(0, 4).map((booking) => <i key={booking.id} style={{ background: staffFor(booking.staff).color }} />)}</em></div>;
          })}
          </div>
        </section>
      )}

      {modalOpen && (
        <div className="bookingModalBackdrop" onMouseDown={() => setModalOpen(false)}>
          <div className="card bookingModal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modalHead"><div><p className="eyebrow">{selected.draft ? c.newLabel : c.editLabel}</p><h2>{selected.customer || c.customer}</h2></div><button className="ghost iconClose" onClick={() => setModalOpen(false)}>{tc("close")}</button></div>
            <BookingSummary booking={selected} dateText={dateLabel(selectedDate)} />
            <div className="formGrid modalForm">
              <label>{c.date}<input type="date" value={selectedDate} onChange={(event) => { const date = event.target.value; if (!date) return; setSelectedDate(date); setSelected({ ...selected, date }); }} /></label>
              <label>{c.customer}<input value={selected.customer} onChange={(event) => setSelected({ ...selected, customer: event.target.value })} placeholder={c.customer} /></label>
              <label>{c.phone}<input value={selected.phone} onChange={(event) => setSelected({ ...selected, phone: event.target.value })} placeholder="090-0000-0000" /></label>
              <label>{c.staff}<select value={selected.staff} onChange={(event) => { const assigned = staff.find((member) => member.name === event.target.value); setSelected({ ...selected, staff: event.target.value, staffId: assigned?.id || "", staffEmail: assigned?.email || "", staffRole: assigned?.role || "", staffPhone: assigned?.phone || "" }); }}>{staff.map((member) => <option key={member.id} value={member.name}>{member.name}{member.role ? ` · ${member.role}` : ""}</option>)}</select></label>
              <label>{c.platform}<select value={selected.source} onChange={(event) => setSelected({ ...selected, source: event.target.value })}>{platforms.map((platform) => <option key={platform.id} value={platform.id}>{platform.name}</option>)}</select></label>
              <label>{c.start}<select value={selected.start} onChange={(event) => setSelected({ ...selected, start: event.target.value })}>{visibleSlots.map((hour) => <option key={hour}>{hour}</option>)}</select></label>
              <label>{c.end}<select value={selected.end} onChange={(event) => setSelected({ ...selected, end: event.target.value })}>{visibleSlots.map((hour) => <option key={hour}>{hour}</option>)}</select></label>
            </div>
            {bookingError && <p className="bookingConflictNotice" role="alert">{bookingError}</p>}
            <div className="modalActions">
              <button className="ghost" type="button" disabled={isPastScheduleRange(selectedDate, selected.start, selected.end)} title={isPastScheduleRange(selectedDate, selected.start, selected.end) ? "Khung giờ đã qua" : ""} onClick={() => (selected.closedScope === "staff" || isStaffClosed || selectedStaffIsClosed) ? reopenSchedule("staff") : closeSchedule("staff")}>{(selected.closedScope === "staff" || isStaffClosed || selectedStaffIsClosed) ? "Bỏ khóa" : "Đóng lịch nhân viên"}</button>
              <button className="ghost" type="button" disabled={isPastScheduleRange(selectedDate, selected.start, selected.end)} title={isPastScheduleRange(selectedDate, selected.start, selected.end) ? "Khung giờ đã qua" : ""} onClick={() => (selected.closedScope === "salon" || isSalonClosed) ? reopenSchedule("salon") : closeSchedule("salon")}>{(selected.closedScope === "salon" || isSalonClosed) ? "Bỏ khóa" : "Đóng lịch cả quán"}</button>
              <button className="ghost dangerButton" disabled={selected.draft} onClick={deleteBooking}>{c.deleteBooking}</button>
              <button className="ghost" onClick={() => setModalOpen(false)}>{tc("cancel")}</button>
              <button className="ghost" disabled={selected?.draft} onClick={checkoutSelected}>{c.checkout}</button>
              <button className="primary" onClick={saveBooking}>{c.save}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}


