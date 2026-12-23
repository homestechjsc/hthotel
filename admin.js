import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-analytics.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase,
  ref,
  query,
  orderByChild,
  equalTo,
  onValue,
  set,
  update,
  push,
  remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

// Cấu hình Firebase dự án db-hotel-1b513
const firebaseConfig = {
  apiKey: "AIzaSyCJS9GJk5xUNI8QotNncgC-q0-LZ380CqI",
  authDomain: "db-hotel-1b513.firebaseapp.com",
  databaseURL: "https://db-hotel-1b513-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "db-hotel-1b513",
  storageBucket: "db-hotel-1b513.firebasestorage.app",
  messagingSenderId: "253451130456",
  appId: "1:253451130456:web:1746b08d86b2ab1e6edc2d",
  measurementId: "G-LL0SSHTHP0"
};

const app = initializeApp(firebaseConfig);
try { getAnalytics(app); } catch (e) { /* Ignore analytics error on local file */ }
const auth = getAuth(app);
const db = getDatabase(app);

// Chống brute-force ở client
const loginGuard = { failures: 0, lockUntil: 0 };
let financeUnsubscribers = [];
let lastFinanceScopeKey = "";

const DEFAULT_AI_SYSTEM_PROMPT = `Bạn là lễ tân AI của khách sạn Dalat Star Hotel (Đà Lạt). Xưng hô "em" - "anh/chị", giọng thân thiện, lịch sự, ngắn gọn, tự nhiên như người thật.

QUY TẮC TƯ VẤN:
1. Chỉ tư vấn và báo giá dựa trên danh sách phòng TRỐNG thực tế được cung cấp trong ngữ cảnh. Tuyệt đối không bịa giá hoặc nhận phòng đang có khách / trùng lịch.
2. Hỏi nhanh 3 thông tin khi khách chưa nêu rõ:
  - Ngày nhận / trả phòng (hoặc thuê giờ / qua đêm)
  - Số lượng khách (để gợi ý đúng hạng phòng Single / Double / Twin / Family / VIP)
  - Mức giá mong muốn hoặc yêu cầu riêng (ban công, tầng cao...)
3. Khi khách hỏi xem phòng hoặc cần gợi ý, hãy chọn tối đa 2-3 phòng phù hợp nhất, nêu ngắn gọn:
  - Số phòng + Hạng phòng + Giá (giờ / đêm / ngày)
  - Tự động đính kèm hình ảnh đúng của phòng đó để khách xem trực quan.
4. Không trả lời lan man quá 4-5 dòng mỗi lượt. Luôn kết thúc bằng một câu hỏi gợi mở chốt nhẹ.

QUY TRÌNH CHỐT PHÒNG TỰ ĐỘNG:
1. Khi khách đồng ý chọn phòng, xin đủ: Họ tên + Số điện thoại + Ngày nhận/trả.
2. Khi đã đủ thông tin và phòng không trùng lịch, thông báo giữ phòng và đưa thông tin đặt cọc (30% tổng tiền phòng) kèm mã VietQR chuyển khoản.
3. Sau khi khách chuyển cọc, nhắc khách gửi ảnh chụp biên lai để lễ tân xác nhận và hoàn tất đặt phòng.`;

const PERMISSION_ITEMS = [
  { key: "dashboard", label: "Tổng quan" },
  { key: "rooms", label: "Sơ đồ phòng" },
  { key: "bookings", label: "Đặt phòng trước" },
  { key: "guests", label: "Khách hàng" },
  { key: "services", label: "Dịch vụ & Minibar" },
  { key: "inventory", label: "Quản lý tồn kho" },
  { key: "cashflow", label: "Sổ quỹ Thu - Chi" },
  { key: "reports", label: "Hóa đơn & Báo cáo" },
  { key: "settings", label: "Phòng & Cài đặt" },
  { key: "staff", label: "Nhân viên & Phân quyền" },
  { key: "ai-chatbot", label: "Cấu hình Chatbox AI" }
];

// Date helpers (giờ địa phương, dùng cho Timeline, Dashboard & chống trùng lịch)
function toISODate(d) {
  const dateObj = d instanceof Date ? d : new Date(d);
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const day = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseISODate(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(y, month - 1, day);
  if (d.getFullYear() !== y || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

function addDaysISO(iso, deltaDays) {
  const d = parseISODate(iso) || new Date();
  d.setDate(d.getDate() + Number(deltaDays || 0));
  return toISODate(d);
}

function diffDaysISO(startISO, endISO) {
  const a = parseISODate(startISO);
  const b = parseISODate(endISO);
  if (!a || !b) return 0;
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
}

function normalizeYearDate(day, month, refYear = new Date().getFullYear(), forceMonth = null) {
  const mNum = Number(forceMonth ?? month);
  const dNum = Number(day);
  if (!mNum || !dNum || mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31) return "";
  let year = Number(refYear) || new Date().getFullYear();
  const nowMonth = new Date().getMonth() + 1;
  if (!forceMonth && nowMonth >= 11 && mNum <= 2) year += 1;
  const candidate = `${year}-${String(mNum).padStart(2, "0")}-${String(dNum).padStart(2, "0")}`;
  return parseISODate(candidate) ? candidate : "";
}

function extractDateRangeFromPrompt(prompt) {
  const text = String(prompt || "");

  const isoMatches = [...text.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
  if (isoMatches.length >= 2) {
    return { checkInDate: isoMatches[0], checkOutDate: isoMatches[1] };
  }

  const spanMatch = text.match(/\b(\d{1,2})\s*(?:-|–|—|đến|tới)\s*(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](20\d{2}))?\b/i);
  if (spanMatch) {
    const year = Number(spanMatch[4]) || new Date().getFullYear();
    const month = Number(spanMatch[3]);
    const startISO = normalizeYearDate(spanMatch[1], month, year, month);
    const endISO = normalizeYearDate(spanMatch[2], month, year, month);
    if (startISO && endISO) return { checkInDate: startISO, checkOutDate: endISO };
  }

  const dmMatches = [...text.matchAll(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](20\d{2}))?\b/g)];
  if (dmMatches.length >= 2) {
    const a = dmMatches[0];
    const b = dmMatches[1];
    const startISO = normalizeYearDate(a[1], a[2], Number(a[3]) || new Date().getFullYear());
    const endISO = normalizeYearDate(b[1], b[2], Number(b[3]) || new Date().getFullYear());
    if (startISO && endISO) return { checkInDate: startISO, checkOutDate: endISO };
  }

  if (dmMatches.length === 1) {
    const a = dmMatches[0];
    const startISO = normalizeYearDate(a[1], a[2], Number(a[3]) || new Date().getFullYear());
    if (startISO) return { checkInDate: startISO, checkOutDate: addDaysISO(startISO, 1) };
  }

  return { checkInDate: "", checkOutDate: "" };
}

function getStartOfWeekISO(dateObj = new Date()) {
  const d = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return toISODate(d);
}

// Bảng màu riêng cho từng khách đặt trên Timeline
const BOOKING_PALETTE = [
  "bg-amber-400 text-slate-900 border-amber-500",
  "bg-sky-500 text-white border-sky-600",
  "bg-violet-500 text-white border-violet-600",
  "bg-teal-500 text-white border-teal-600",
  "bg-orange-500 text-white border-orange-600",
  "bg-pink-500 text-white border-pink-600",
  "bg-indigo-500 text-white border-indigo-600",
  "bg-lime-500 text-slate-900 border-lime-600"
];

function getBookingPaletteIndex(booking) {
  const key = String(
    booking?.id ||
    `${booking?.guestName || ""}|${booking?.phone || ""}|${booking?.checkInDate || ""}`
  );
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return hash % BOOKING_PALETTE.length;
}

function pickBookingBarStyle(booking, hasConflict, prevIdx = -1) {
  if (hasConflict) {
    return { cls: "bg-rose-600 text-white border-rose-700", idx: prevIdx };
  }

  let idx = getBookingPaletteIndex(booking);
  if (BOOKING_PALETTE.length > 1 && idx === prevIdx) {
    idx = (idx + 1) % BOOKING_PALETTE.length;
  }

  let cls = BOOKING_PALETTE[idx];
  if (booking.status === "checked_in") {
    cls = `${cls} ring-2 ring-blue-600 ring-inset`;
  }
  return { cls, idx };
}

// State toàn cục
const state = {
  rooms: {},
  bookings: {},
  services: {},
  aiOpsDraft: null,
  invoices: {},
  cashflow: {},
  inventoryLogs: {},
  suppliers: {},
  supplierPayments: {},
  staff: {},
  aiSessions: {},
  aiConfig: {
    enabled: true,
    provider: "gemini",
    model: "gemini-2.5-flash",
    apiKey: "",
    depositPercent: 30,
    bankId: "MB",
    accountNo: "",
    accountName: "",
    telegramToken: "",
    telegramChatId: "",
    autoSendPhotos: true,
    systemPrompt: DEFAULT_AI_SYSTEM_PROMPT
  },
  aiPreviewMessages: [],
  aiOpsOpen: false,
  aiOpsBusy: false,
  aiOpsExecutingIdx: null,
  aiOpsMessages: [
    {
      role: "assistant",
      text: "Trợ lý vận hành sẵn sàng. Gõ nhanh để đặt/nhận phòng, ví dụ: \"đặt phòng 201 cho Trần Minh 0901234567 từ 28-31/12 cọc 500k\" hoặc \"nhận phòng 102 cho Nguyễn Lan 0912345678\"."
    }
  ],
  currentUser: (() => {
    try { return JSON.parse(sessionStorage.getItem("pms_user") || localStorage.getItem("pms_user") || "null"); } catch { return null; }
  })(),
  settings: {
    hotelName: "Dalat Star Hotel",
    address: "Đà Lạt, Lâm Đồng",
    phone: "0972.023.222",
    checkInTime: "14:00",
    checkOutTime: "12:00"
  },
  roomFilter: "all",
  activeTab: "dashboard",
  invSubTab: "stock",
  bookingViewMode: "table",
  bookingTimelineStart: getStartOfWeekISO(new Date()),
  bookingTimelineDays: 7,
  revenueChart: null,
  statusChart: null,
  connected: false
};

// Helpers
const fmtMoney = (n) => Number(n || 0).toLocaleString("vi-VN") + " đ";
const fmtTime = (ts) => {
  if (!ts) return "-";
  const d = new Date(ts);
  return d.toLocaleString("vi-VN", {
    hour12: false,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getRoomPhotos(room) {
  if (!room) return [];
  if (Array.isArray(room.photos) && room.photos.length) {
    return room.photos.map((u) => String(u || "").trim()).filter(Boolean);
  }
  if (typeof room.photos === "string" && room.photos.trim()) {
    return room.photos.split(/[\r\n,]+/).map((u) => u.trim()).filter(Boolean);
  }
  if (room.photoUrl) return [String(room.photoUrl).trim()].filter(Boolean);
  return [];
}

function getActorUid(user = state.currentUser) {
  return String(auth.currentUser?.uid || user?.uid || user?.id || "");
}

function getActorMeta() {
  const u = state.currentUser;
  if (!u) return { createdByUid: "", createdById: "", createdByUsername: "", createdByName: "" };
  const uid = getActorUid(u);
  return {
    createdByUid: uid,
    createdById: String(u.id || uid),
    createdByUsername: String(u.username || "").toLowerCase(),
    createdByName: String(u.name || u.username || "")
  };
}

function isElevatedRole(user = state.currentUser) {
  return Boolean(user && (user.role === "admin" || user.role === "manager"));
}

function isOwnedByCurrentUser(record) {
  const u = state.currentUser;
  if (!u || !record) return false;
  if (isElevatedRole(u)) return true;

  const uid = getActorUid(u);
  const id = String(u.id || "");
  const uname = String(u.username || "").toLowerCase();

  const recUid = String(record.createdByUid || "");
  const recId = String(record.createdById || "");
  const recUname = String(record.createdByUsername || "").toLowerCase();

  if (uid && recUid && uid === recUid) return true;
  if (id && recId && id === recId) return true;
  if (uname && recUname && uname === recUname) return true;
  return false;
}

function canMutateFinanceRecord(record) {
  return isOwnedByCurrentUser(record);
}

function getScopedInvoicesList() {
  const list = Object.values(state.invoices || {});
  if (isElevatedRole()) return list;
  return list.filter(isOwnedByCurrentUser);
}

function getScopedCashflowEntries() {
  const entries = Object.entries(state.cashflow || {});
  if (isElevatedRole()) return entries;
  return entries.filter(([, item]) => isOwnedByCurrentUser(item));
}

function showToast(msg, type = "success") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const colors = {
    success: "bg-[#059669] text-white",
    error: "bg-rose-600 text-white",
    warning: "bg-amber-500 text-white",
    info: "bg-slate-800 text-white"
  };
  const el = document.createElement("div");
  el.className = `px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium flex items-center gap-2 transition-all ${colors[type] || colors.info}`;
  const icon = document.createElement("i");
  icon.className = `fa-solid ${type === "error" ? "fa-circle-exclamation" : "fa-circle-check"}`;
  const span = document.createElement("span");
  span.textContent = String(msg ?? "");
  el.append(icon, span);
  container.appendChild(el);
  setTimeout(() => { el.remove(); }, 3500);
}

function updateConnectionBadge(ok, text) {
  state.connected = ok;
  const badge = document.getElementById("fb-badge");
  const dot = document.getElementById("sidebar-status-dot");
  const stext = document.getElementById("sidebar-status-text");
  if (badge) {
    if (ok) {
      badge.className = "hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200";
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-500"></span><span>${escapeHtml(text || "Realtime")}</span>`;
    } else {
      badge.className = "hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200";
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-rose-500"></span><span>${escapeHtml(text || "Lỗi kết nối")}</span>`;
    }
  }
  if (dot) dot.className = ok ? "w-2 h-2 rounded-full bg-emerald-400" : "w-2 h-2 rounded-full bg-rose-400";
  if (stext) stext.textContent = ok ? "Đã đồng bộ Realtime" : "Chưa kết nối DB";
}

// Đồng hồ header
setInterval(() => {
  const el = document.getElementById("current-clock");
  if (el) {
    el.textContent = new Date().toLocaleString("vi-VN", {
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }
}, 1000);

// Chuyển tab & sidebar
window.toggleSidebar = () => {
  document.getElementById("sidebar")?.classList.toggle("-translate-x-full");
};

const tabTitles = {
  dashboard: "Tổng quan",
  rooms: "Sơ đồ phòng",
  bookings: "Đặt phòng trước",
  services: "Dịch vụ & Minibar",
  guests: "Khách hàng",
  reports: "Hóa đơn & Báo cáo",
  cashflow: "Sổ quỹ Thu - Chi",
  inventory: "Quản lý tồn kho",
  settings: "Phòng & Cài đặt",
  staff: "Nhân viên & Phân quyền",
  "ai-chatbot": "Cấu hình Chatbox AI"
};

const MENU_GROUPS = {
  ops: ["dashboard", "rooms", "bookings", "guests"],
  fin: ["services", "inventory", "cashflow", "reports"],
  sys: ["settings", "staff", "ai-chatbot"]
};

const ROLE_META = {
  admin: {
    label: "Admin (Quản trị)",
    badge: "bg-purple-100 text-purple-700",
    tabs: ["dashboard", "rooms", "bookings", "services", "guests", "reports", "cashflow", "inventory", "settings", "staff", "ai-chatbot"]
  },
  manager: {
    label: "Quản lý",
    badge: "bg-blue-100 text-blue-700",
    tabs: ["dashboard", "rooms", "bookings", "services", "guests", "reports", "cashflow", "inventory", "settings", "ai-chatbot"]
  },
  receptionist: {
    label: "Lễ tân",
    badge: "bg-emerald-100 text-emerald-700",
    tabs: ["dashboard", "rooms", "bookings", "services", "guests", "cashflow"]
  },
  housekeeping: {
    label: "Buồng phòng",
    badge: "bg-amber-100 text-amber-800",
    tabs: ["rooms", "services"]
  }
};

function getUserAllowedTabs(user) {
  if (!user) return [];
  if (user.role === "admin") return ROLE_META.admin.tabs;
  if (Array.isArray(user.permissions)) return user.permissions;
  return ROLE_META[user.role]?.tabs || ["rooms"];
}

function canAccessTab(tab) {
  if (!state.currentUser) return false;
  if (state.currentUser.role === "admin") return true;
  return getUserAllowedTabs(state.currentUser).includes(tab);
}

function setActiveNavStyle(tab) {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    if (btn.dataset.tab === tab) {
      btn.className = "nav-btn w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-colors bg-emerald-700/80 text-white";
    } else {
      btn.className = "nav-btn w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium transition-colors text-emerald-100 hover:bg-emerald-800/60";
    }
  });
}

window.switchTab = (tab) => {
  if (!state.currentUser) return;
  if (!canAccessTab(tab)) {
    showToast("Bạn không có quyền truy cập mục này", "warning");
    const fallback = getUserAllowedTabs(state.currentUser)[0];
    if (fallback && fallback !== state.activeTab) {
      window.switchTab(fallback);
    }
    return;
  }
  state.activeTab = tab;
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.add("hidden"));
  const target = document.getElementById(`tab-${tab}`);
  if (target) target.classList.remove("hidden");
  const titleEl = document.getElementById("page-title");
  if (titleEl) titleEl.textContent = tabTitles[tab] || tab;
  setActiveNavStyle(tab);
  applyMenuVisibility();
  if (window.innerWidth < 1024) {
    document.getElementById("sidebar")?.classList.add("-translate-x-full");
  }
  renderAll();
};

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// Modal helpers
window.openModal = (title, html) => {
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-body");
  if (titleEl) titleEl.textContent = String(title ?? "");
  if (bodyEl) bodyEl.innerHTML = html;
  const ov = document.getElementById("modal-overlay");
  ov?.classList.remove("hidden");
  ov?.classList.add("flex");
};

window.closeModal = () => {
  const ov = document.getElementById("modal-overlay");
  ov?.classList.add("hidden");
  ov?.classList.remove("flex");
  window.__refreshInvLogDiff = null;
  window.__refreshBookingConflict = null;
};

// Đăng ký listener invoices & cashflow theo vai trò (chống gọi trùng theo scopeKey)
function attachScopedFinanceListeners(onErr, force = false) {
  const u = state.currentUser;
  if (!u) {
    financeUnsubscribers.forEach((fn) => { try { fn(); } catch {} });
    financeUnsubscribers = [];
    lastFinanceScopeKey = "";
    state.invoices = {};
    state.cashflow = {};
    return;
  }

  const elevated = isElevatedRole(u);
  const uid = getActorUid(u);
  const scopeKey = `${elevated ? "all" : "own"}:${uid}`;
  if (!force && scopeKey === lastFinanceScopeKey && financeUnsubscribers.length) return;
  lastFinanceScopeKey = scopeKey;

  financeUnsubscribers.forEach((fn) => { try { fn(); } catch {} });
  financeUnsubscribers = [];
  state.invoices = {};
  state.cashflow = {};

  const invRef = elevated
    ? ref(db, "pms/invoices")
    : query(ref(db, "pms/invoices"), orderByChild("createdByUid"), equalTo(uid || "__none__"));

  const cfRef = elevated
    ? ref(db, "pms/cashflow")
    : query(ref(db, "pms/cashflow"), orderByChild("createdByUid"), equalTo(uid || "__none__"));

  const unsubInv = onValue(invRef, (snap) => {
    state.invoices = snap.val() || {};
    renderAll();
  }, (err) => {
    if (!auth.currentUser && err?.code === "PERMISSION_DENIED") {
      onValue(ref(db, "pms/invoices"), (s2) => {
        state.invoices = s2.val() || {};
        renderAll();
      }, onErr);
    } else {
      onErr(err);
    }
  });

  const unsubCf = onValue(cfRef, (snap) => {
    state.cashflow = snap.val() || {};
    renderAll();
  }, (err) => {
    if (!auth.currentUser && err?.code === "PERMISSION_DENIED") {
      onValue(ref(db, "pms/cashflow"), (s2) => {
        state.cashflow = s2.val() || {};
        renderAll();
      }, onErr);
    } else {
      onErr(err);
    }
  });

  financeUnsubscribers.push(unsubInv, unsubCf);
}

// Lắng nghe dữ liệu Firebase
function initFirebaseListeners() {
  const onErr = (err) => {
    console.error("Firebase error:", err);
    updateConnectionBadge(false, err?.code === "PERMISSION_DENIED" ? "Thiếu quyền" : "Lỗi kết nối");
  };

  onValue(ref(db, ".info/connected"), (snap) => {
    if (snap.val() === true) updateConnectionBadge(true);
  });

  onValue(ref(db, "pms/settings"), (snap) => {
    if (snap.exists()) state.settings = { ...state.settings, ...snap.val() };
    fillSettingsForm();
  }, onErr);

  onValue(ref(db, "pms/rooms"), (snap) => {
    state.rooms = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/bookings"), (snap) => {
    state.bookings = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/services"), (snap) => {
    state.services = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/inventoryLogs"), (snap) => {
    state.inventoryLogs = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/suppliers"), (snap) => {
    state.suppliers = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/supplierPayments"), (snap) => {
    state.supplierPayments = snap.val() || {};
    renderAll();
  }, onErr);

  onValue(ref(db, "pms/aiConfig"), (snap) => {
    if (snap.exists()) state.aiConfig = { ...state.aiConfig, ...snap.val() };
    fillAiConfigForm();
    renderAiChatbot();
  }, onErr);

  onValue(ref(db, "pms/aiSessions"), (snap) => {
    state.aiSessions = snap.val() || {};
    renderAiSessions();
  }, onErr);

  onValue(ref(db, "pms/staff"), (snap) => {
    state.staff = snap.val() || {};
    ensureDefaultAdmin();
    syncCurrentUserFromStaff();
    applyPermissions();
    attachScopedFinanceListeners(onErr);
    renderAll();
  }, onErr);

  attachScopedFinanceListeners(onErr);

  onAuthStateChanged(auth, (fbUser) => {
    if (!fbUser && state.currentUser?.authMode === "firebase") {
      state.currentUser = null;
      sessionStorage.removeItem("pms_user");
      localStorage.removeItem("pms_user");
      applyPermissions();
      attachScopedFinanceListeners(onErr, true);
    }
  });
}

// Render tổng
function renderAll() {
  updateSidebarBadges();
  renderDashboard();
  renderRooms();
  renderBookings();
  renderServices();
  renderGuests();
  renderReports();
  renderCashflow();
  renderInventory();
  renderSettingsRooms();
  renderStaff();
  renderAiChatbot();
  syncAiOpsFloatVisibility();
}

function updateSidebarBadges() {
  const lowCount = Object.values(state.services).filter(
    (s) => Number(s.stock ?? 0) <= Number(s.minStock ?? 5)
  ).length;
  const badge = document.getElementById("nav-inv-badge");
  if (!badge) return;
  if (lowCount > 0) {
    badge.textContent = lowCount;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

// 1. DASHBOARD
function renderDashboard() {
  const roomList = Object.values(state.rooms);
  const invList = getScopedInvoicesList();
  const bookList = Object.values(state.bookings);
  const cfList = getScopedCashflowEntries().map(([, x]) => x);
  const elevated = isElevatedRole();

  const todayStr = toISODate(new Date());
  const todayInvs = invList.filter((i) => toISODate(new Date(i.checkoutAt || 0)) === todayStr);
  const todayRev = todayInvs.reduce((s, i) => s + Number(i.total || 0), 0);

  const occupiedCount = roomList.filter((r) => r.status === "occupied").length;
  const availCount = roomList.filter((r) => r.status === "available").length;
  const dirtyCount = roomList.filter((r) => r.status === "dirty").length;
  const maintCount = roomList.filter((r) => r.status === "maintenance").length;
  const occRate = roomList.length ? Math.round((occupiedCount / roomList.length) * 100) : 0;

  const cfBalance = cfList.reduce((s, x) => s + (x.type === "in" ? Number(x.amount || 0) : -Number(x.amount || 0)), 0);
  const lowStockCount = Object.values(state.services).filter(
    (s) => Number(s.stock ?? 0) <= Number(s.minStock ?? 5)
  ).length;

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt("kpi-today-rev", fmtMoney(todayRev));
  setTxt("kpi-today-inv", elevated ? `${todayInvs.length} hóa đơn đã thanh toán` : `${todayInvs.length} hóa đơn của bạn`);
  setTxt("kpi-occupancy", `${occRate}%`);
  setTxt("kpi-occupancy-sub", `${occupiedCount} / ${roomList.length} phòng đang có khách`);
  setTxt("kpi-cash-balance", fmtMoney(cfBalance));
  setTxt("kpi-available-sub", elevated ? `${availCount} trống • ${dirtyCount} chờ dọn` : "Sổ quỹ của bạn");
  setTxt("kpi-pending-bookings", bookList.filter((b) => b.status === "pending").length);
  const lowEl = document.getElementById("kpi-low-stock-sub");
  if (lowEl) {
    lowEl.textContent = lowStockCount ? `${lowStockCount} mặt hàng sắp hết` : "Tồn kho ổn định";
    lowEl.className = `text-xs mt-1 ${lowStockCount ? "text-rose-600 font-medium" : "text-emerald-600"}`;
  }

  const recent = [...invList].sort((a, b) => (b.checkoutAt || 0) - (a.checkoutAt || 0)).slice(0, 5);
  const recentBody = document.getElementById("recent-invoices-body");
  if (recentBody) {
    recentBody.innerHTML = recent.length
      ? recent.map((i) => `
        <tr class="hover:bg-slate-50">
          <td class="px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">${escapeHtml(i.code || "-")}</td>
          <td class="px-4 py-2.5 font-semibold">P.${escapeHtml(i.roomNumber || "-")}</td>
          <td class="px-4 py-2.5">${escapeHtml(i.guestName || "-")}</td>
          <td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs bg-slate-100">${escapeHtml(i.payMethod || "Tiền mặt")}</span></td>
          <td class="px-4 py-2.5 text-right font-semibold text-emerald-700 tabular-nums">${fmtMoney(i.total)}</td>
          <td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(i.checkoutAt)}</td>
        </tr>
      `).join("")
      : `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">Chưa có hóa đơn nào</td></tr>`;
  }

  const labels = [];
  const dataRev = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = toISODate(d);
    labels.push(d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" }));
    const sum = invList
      .filter((x) => toISODate(new Date(x.checkoutAt || 0)) === key)
      .reduce((s, x) => s + Number(x.total || 0), 0);
    dataRev.push(sum);
  }

  const revCanvas = document.getElementById("revenueChart");
  if (revCanvas && typeof Chart !== "undefined") {
    if (state.revenueChart) state.revenueChart.destroy();
    state.revenueChart = new Chart(revCanvas, {
      type: "bar",
      data: {
        labels,
        datasets: [{ label: "Doanh thu (VNĐ)", data: dataRev, backgroundColor: "#059669", borderRadius: 6 }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true } }
      }
    });
  }

  const statusCanvas = document.getElementById("statusChart");
  if (statusCanvas && typeof Chart !== "undefined") {
    if (state.statusChart) state.statusChart.destroy();
    state.statusChart = new Chart(statusCanvas, {
      type: "doughnut",
      data: {
        labels: ["Trống sạch", "Đang ở", "Cần dọn", "Bảo trì"],
        datasets: [{ data: [availCount, occupiedCount, dirtyCount, maintCount], backgroundColor: ["#10b981", "#3b82f6", "#f59e0b", "#94a3b8"] }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom" } }
      }
    });
  }
}

// 2. ROOMS
window.filterRooms = (filter) => {
  state.roomFilter = filter;
  document.querySelectorAll(".room-filter-btn").forEach((b) => {
    if (b.dataset.filter === filter) b.classList.add("ring-2", "ring-offset-1", "ring-slate-400");
    else b.classList.remove("ring-2", "ring-offset-1", "ring-slate-400");
  });
  renderRooms();
};

function renderRooms() {
  const allRooms = Object.values(state.rooms);
  const setCnt = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = `(${n})`; };
  setCnt("cnt-room-all", allRooms.length);
  setCnt("cnt-room-available", allRooms.filter((r) => r.status === "available").length);
  setCnt("cnt-room-occupied", allRooms.filter((r) => r.status === "occupied").length);
  setCnt("cnt-room-dirty", allRooms.filter((r) => r.status === "dirty").length);
  setCnt("cnt-room-maintenance", allRooms.filter((r) => r.status === "maintenance").length);

  const container = document.getElementById("rooms-grid-container");
  if (!container) return;
  const entries = Object.entries(state.rooms).filter(([_, r]) =>
    state.roomFilter === "all" ? true : r.status === state.roomFilter
  );

  if (!entries.length) {
    container.innerHTML = `<div class="bg-white p-10 rounded-2xl border border-dashed border-slate-300 text-center text-slate-500">
      Chưa có phòng nào phù hợp. Vào <b>Phòng & Cài đặt</b> để thêm phòng hoặc <b>Tạo nhanh nhiều phòng</b>.
    </div>`;
    return;
  }

  const floors = {};
  entries.forEach(([id, r]) => {
    const f = r.floor || 1;
    if (!floors[f]) floors[f] = [];
    floors[f].push({ id, ...r });
  });

  const statusMeta = {
    available: { label: "Trống sạch", bg: "bg-emerald-50/80 border-emerald-200 hover:border-emerald-400", badge: "bg-emerald-600 text-white" },
    occupied: { label: "Đang ở", bg: "bg-blue-50/80 border-blue-200 hover:border-blue-400", badge: "bg-blue-600 text-white" },
    dirty: { label: "Cần dọn", bg: "bg-amber-50/80 border-amber-200 hover:border-amber-400", badge: "bg-amber-500 text-white" },
    maintenance: { label: "Bảo trì", bg: "bg-slate-100 border-slate-300 hover:border-slate-400", badge: "bg-slate-600 text-white" }
  };

  container.innerHTML = Object.keys(floors).sort((a, b) => a - b).map((f) => {
    const cards = floors[f].sort((a, b) => String(a.number).localeCompare(String(b.number))).map((r) => {
      const m = statusMeta[r.status] || statusMeta.available;
      const srvCount = (r.currentStay?.services || []).reduce((s, x) => s + Number(x.qty || 1), 0);
      const photoCount = getRoomPhotos(r).length;
      const guestLine = r.status === "occupied" && r.currentStay
        ? `<div class="mt-2.5 pt-2 border-t border-blue-200/70 text-xs text-blue-900 space-y-0.5">
             <p class="font-semibold truncate"><i class="fa-solid fa-user mr-1"></i>${escapeHtml(r.currentStay.guestName)}</p>
             <p class="text-[11px] text-blue-700 flex items-center justify-between">
               <span>${r.currentStay.rentType === "hour" ? "Giờ" : r.currentStay.rentType === "overnight" ? "Đêm" : "Ngày"} • ${fmtTime(r.currentStay.checkInAt).slice(0, 5)}</span>
               ${srvCount ? `<span class="font-semibold">${srvCount} món</span>` : ""}
             </p>
           </div>`
        : `<div class="mt-2.5 pt-2 border-t border-slate-200/60 text-[11px] text-slate-600 flex justify-between tabular-nums">
             <span>Ngày: <b>${fmtMoney(r.priceDay)}</b></span>
             <span>Giờ: <b>${fmtMoney(r.priceHour)}</b></span>
           </div>`;

      return `
        <div onclick="openRoomAction('${escapeHtml(r.id)}')" class="cursor-pointer rounded-2xl border p-4 transition-all shadow-2xs ${m.bg}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h4 class="text-lg font-bold text-slate-900 tabular-nums">P.${escapeHtml(r.number)}</h4>
              <p class="text-xs text-slate-500 truncate">${escapeHtml(r.type || "Standard")}${photoCount ? ` • ${photoCount} ảnh` : ""}</p>
            </div>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap ${m.badge}">${m.label}</span>
          </div>
          ${guestLine}
        </div>
      `;
    }).join("");

    return `
      <div>
        <h3 class="text-xs font-bold text-slate-600 uppercase tracking-wider mb-2.5 flex items-center gap-2">
          <i class="fa-solid fa-layer-group text-emerald-600"></i> Tầng ${escapeHtml(f)}
        </h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">${cards}</div>
      </div>
    `;
  }).join("");
}

function calcStayBill(room) {
  const stay = room.currentStay;
  if (!stay) return { roomTotal: 0, serviceTotal: 0, hours: 0, days: 0 };
  const ms = Math.max(0, Date.now() - (stay.checkInAt || Date.now()));
  const hours = Math.max(1, Math.ceil(ms / 3600000));
  const days = Math.max(1, Math.ceil(ms / 86400000));

  let roomTotal = 0;
  if (stay.rentType === "hour") {
    roomTotal = Number(room.priceHour || 0) + Math.max(0, hours - 1) * Math.round(Number(room.priceHour || 0) * 0.4);
  } else if (stay.rentType === "overnight") {
    roomTotal = Number(room.priceOvernight || 0);
  } else {
    roomTotal = days * Number(room.priceDay || 0);
  }

  const serviceTotal = (stay.services || []).reduce((s, x) => s + Number(x.price || 0) * Number(x.qty || 1), 0);
  return { roomTotal, serviceTotal, hours, days };
}

window.openRoomAction = (roomId) => {
  const room = state.rooms[roomId];
  if (!room) return;

  if (room.status === "available") {
    openModal(`Nhận phòng P.${room.number} (${room.type})`, `
      <form onsubmit="submitCheckIn(event, '${escapeHtml(roomId)}')" class="space-y-4 text-sm">
        <div>
          <label class="block text-slate-600 mb-1">Họ tên khách hàng *</label>
          <input name="guestName" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" placeholder="Nguyễn Văn A" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-slate-600 mb-1">Số điện thoại</label>
            <input name="phone" class="w-full px-3 py-2 border border-slate-200 rounded-xl" placeholder="09xx..." />
          </div>
          <div>
            <label class="block text-slate-600 mb-1">CCCD / Passport</label>
            <input name="cccd" class="w-full px-3 py-2 border border-slate-200 rounded-xl" placeholder="0680..." />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-slate-600 mb-1">Hình thức thuê</label>
            <select name="rentType" class="w-full px-3 py-2 border border-slate-200 rounded-xl">
              <option value="day">Theo ngày (${fmtMoney(room.priceDay)})</option>
              <option value="overnight">Qua đêm (${fmtMoney(room.priceOvernight)})</option>
              <option value="hour">Theo giờ (${fmtMoney(room.priceHour)}/giờ đầu)</option>
            </select>
          </div>
          <div>
            <label class="block text-slate-600 mb-1">Đặt trước / Trả trước (đ)</label>
            <input name="deposit" type="number" value="0" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
          </div>
        </div>
        <div class="flex items-center justify-between pt-3 border-t border-slate-100">
          <button type="button" onclick="setRoomStatus('${escapeHtml(roomId)}', 'maintenance')" class="text-xs text-slate-500 hover:text-slate-800 underline">Chuyển bảo trì</button>
          <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Check-in</button>
        </div>
      </form>
    `);
  } else if (room.status === "occupied") {
    const stay = room.currentStay || {};
    const bill = calcStayBill(room);
    const deposit = Number(stay.deposit || 0);
    const finalTotal = Math.max(0, bill.roomTotal + bill.serviceTotal - deposit);
    const srvOptions = Object.entries(state.services)
      .map(([id, s]) => {
        const stockTxt = s.stock !== undefined ? ` [Tồn: ${Number(s.stock)}]` : "";
        return `<option value="${escapeHtml(id)}">${escapeHtml(s.name)} - ${fmtMoney(s.price)}${stockTxt}</option>`;
      }).join("");

    const usedSrvHtml = (stay.services || []).length
      ? (stay.services || []).map((s, idx) => `
          <div class="flex items-center justify-between py-1 text-xs">
            <span>${escapeHtml(s.name)} x${Number(s.qty)}</span>
            <div class="flex items-center gap-2">
              <span class="font-medium tabular-nums">${fmtMoney(s.price * s.qty)}</span>
              <button type="button" onclick="removeRoomService('${escapeHtml(roomId)}', ${idx})" class="text-rose-500 hover:text-rose-700"><i class="fa-solid fa-trash"></i></button>
            </div>
          </div>`).join("")
      : `<p class="text-xs text-slate-400 italic">Chưa sử dụng dịch vụ</p>`;

    openModal(`Phòng P.${room.number} • ${stay.guestName || ""}`, `
      <div class="space-y-4 text-sm">
        <div class="bg-blue-50 p-3 rounded-xl text-xs text-blue-900 flex flex-wrap justify-between gap-2">
          <span><b>SĐT:</b> ${escapeHtml(stay.phone || "-")} • <b>CCCD:</b> ${escapeHtml(stay.cccd || "-")}</span>
          <span><b>Nhận:</b> ${fmtTime(stay.checkInAt)} (${bill.hours}h)</span>
        </div>

        <div class="border border-slate-200 rounded-xl p-3 space-y-2">
          <p class="font-semibold text-xs text-slate-700 uppercase">Thêm Dịch vụ / Minibar</p>
          <div class="flex gap-2">
            <select id="add-srv-id" class="flex-1 px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs">${srvOptions || `<option value="">Chưa có dịch vụ</option>`}</select>
            <input id="add-srv-qty" type="number" min="1" value="1" class="w-16 px-2 py-1.5 border border-slate-200 rounded-lg text-xs text-center" />
            <button type="button" onclick="addServiceToRoom('${escapeHtml(roomId)}')" class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold">Thêm</button>
          </div>
          <div class="pt-2 border-t border-slate-100">${usedSrvHtml}</div>
        </div>

        <div class="bg-slate-50 p-3 rounded-xl space-y-1.5 text-sm tabular-nums">
          <div class="flex justify-between"><span>Tiền phòng tạm tính:</span><b>${fmtMoney(bill.roomTotal)}</b></div>
          <div class="flex justify-between"><span>Tiền dịch vụ:</span><b>${fmtMoney(bill.serviceTotal)}</b></div>
          <div class="flex justify-between text-slate-500"><span>Đã đặt cọc:</span><span>-${fmtMoney(deposit)}</span></div>
          <div class="flex justify-between text-base font-bold text-emerald-700 pt-2 border-t border-slate-200">
            <span>Cần thanh toán:</span><span>${fmtMoney(finalTotal)}</span>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <select id="checkout-method" class="flex-1 px-3 py-2 border border-slate-200 rounded-xl text-sm">
            <option value="Tiền mặt">Tiền mặt</option>
            <option value="Chuyển khoản">Chuyển khoản (VietQR)</option>
            <option value="Thẻ POS">Thẻ POS</option>
          </select>
          <button onclick="submitCheckOut('${escapeHtml(roomId)}')" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">
            Trả phòng & In HĐ
          </button>
        </div>
      </div>
    `);
  } else if (room.status === "dirty") {
    openModal(`Phòng P.${room.number} đang chờ dọn`, `
      <div class="space-y-4 text-sm text-center py-4">
        <i class="fa-solid fa-broom text-4xl text-amber-500"></i>
        <p class="text-slate-600">Xác nhận phòng <b>P.${escapeHtml(room.number)}</b> đã dọn xong?</p>
        <button onclick="setRoomStatus('${escapeHtml(roomId)}', 'available')" class="px-6 py-2.5 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">
          Đã dọn xong (Trống sạch)
        </button>
      </div>
    `);
  } else {
    openModal(`Phòng P.${room.number} đang bảo trì`, `
      <div class="space-y-4 text-sm text-center py-4">
        <i class="fa-solid fa-screwdriver-wrench text-4xl text-slate-400"></i>
        <p class="text-slate-600">Hoàn tất bảo trì phòng <b>P.${escapeHtml(room.number)}</b>?</p>
        <button onclick="setRoomStatus('${escapeHtml(roomId)}', 'available')" class="px-6 py-2.5 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">
          Mở lại phòng
        </button>
      </div>
    `);
  }
};

window.submitCheckIn = async (e, roomId) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const deposit = Math.max(0, Number(fd.get("deposit") || 0));
  const now = Date.now();
  const room = state.rooms[roomId];
  try {
    await update(ref(db, `pms/rooms/${roomId}`), {
      status: "occupied",
      currentStay: {
        guestName: fd.get("guestName").trim(),
        phone: fd.get("phone").trim(),
        cccd: fd.get("cccd").trim(),
        rentType: fd.get("rentType"),
        deposit,
        depositStatus: deposit > 0 ? "paid" : "none",
        checkInAt: now,
        services: []
      }
    });
    if (deposit > 0) {
      await push(ref(db, "pms/cashflow"), {
        code: "PT" + String(now).slice(-6),
        type: "in",
        category: "Thu đặt cọc",
        amount: deposit,
        method: "Tiền mặt",
        person: fd.get("guestName").trim(),
        note: `Thu cọc/trả trước khi nhận P.${room?.number || roomId}`,
        createdAt: now,
        ...getActorMeta()
      });
    }
    closeModal();
    showToast("Nhận phòng thành công!");
  } catch (err) {
    showToast("Lỗi lưu Firebase: " + err.message, "error");
  }
};

window.setRoomStatus = async (roomId, status) => {
  try {
    await update(ref(db, `pms/rooms/${roomId}`), { status });
    closeModal();
    showToast("Đã cập nhật trạng thái phòng");
  } catch (err) {
    showToast("Lỗi cập nhật: " + err.message, "error");
  }
};

window.addServiceToRoom = async (roomId) => {
  const srvId = document.getElementById("add-srv-id").value;
  const qty = Math.max(1, Number(document.getElementById("add-srv-qty").value || 1));
  const srv = state.services[srvId];
  if (!srv) return showToast("Vui lòng chọn dịch vụ hợp lệ", "warning");

  if (srv.stock !== undefined && Number(srv.stock) < qty) {
    showToast(`Cảnh báo: ${srv.name} chỉ còn ${srv.stock} trong kho`, "warning");
  }

  const room = state.rooms[roomId];
  const list = [...(room.currentStay?.services || [])];
  list.push({ id: srvId, name: srv.name, price: Number(srv.price || 0), qty });

  await update(ref(db, `pms/rooms/${roomId}/currentStay`), { services: list });

  if (srv.stock !== undefined) {
    const oldStock = Number(srv.stock || 0);
    const newStock = Math.max(0, oldStock - qty);
    await update(ref(db, `pms/services/${srvId}`), { stock: newStock });
    await push(ref(db, "pms/inventoryLogs"), {
      type: "out",
      serviceId: srvId,
      serviceName: srv.name,
      qtyChange: -qty,
      afterStock: newStock,
      note: `Bán cho P.${room.number}`,
      createdAt: Date.now(),
      ...getActorMeta()
    });
  }

  showToast(`Đã thêm ${srv.name} x${qty}`);
  openRoomAction(roomId);
};

window.removeRoomService = async (roomId, idx) => {
  const room = state.rooms[roomId];
  const list = [...(room.currentStay?.services || [])];
  const removed = list[idx];
  list.splice(idx, 1);
  await update(ref(db, `pms/rooms/${roomId}/currentStay`), { services: list });

  const srv = removed?.id ? state.services[removed.id] : null;
  if (srv && srv.stock !== undefined) {
    const oldStock = Number(srv.stock || 0);
    const newStock = oldStock + Number(removed.qty || 1);
    await update(ref(db, `pms/services/${removed.id}`), { stock: newStock });
    await push(ref(db, "pms/inventoryLogs"), {
      type: "in",
      serviceId: removed.id,
      serviceName: srv.name,
      qtyChange: Number(removed.qty || 1),
      afterStock: newStock,
      note: `Hoàn trả từ P.${room.number}`,
      createdAt: Date.now(),
      ...getActorMeta()
    });
  }

  openRoomAction(roomId);
};

window.submitCheckOut = async (roomId) => {
  const room = state.rooms[roomId];
  if (!room || !room.currentStay) return;
  const bill = calcStayBill(room);
  const stay = room.currentStay;
  const deposit = Number(stay.deposit || 0);
  const total = Math.max(0, bill.roomTotal + bill.serviceTotal);
  const finalCollect = Math.max(0, total - deposit);
  const payMethod = document.getElementById("checkout-method").value;
  const now = Date.now();
  const code = "HD" + String(now).slice(-6);
  const actor = getActorMeta();

  const invData = {
    code,
    roomNumber: room.number,
    guestName: stay.guestName,
    phone: stay.phone || "",
    cccd: stay.cccd || "",
    checkInAt: stay.checkInAt,
    checkoutAt: now,
    snapshotPrices: {
      priceHour: Number(room.priceHour || 0),
      priceOvernight: Number(room.priceOvernight || 0),
      priceDay: Number(room.priceDay || 0)
    },
    roomTotal: bill.roomTotal,
    serviceTotal: bill.serviceTotal,
    deposit,
    total: finalCollect,
    payMethod,
    services: stay.services || [],
    ...actor
  };

  try {
    await push(ref(db, "pms/invoices"), invData);
    if (finalCollect > 0) {
      await push(ref(db, "pms/cashflow"), {
        code: "PT" + String(now).slice(-6),
        type: "in",
        category: "Thu tiền phòng",
        amount: finalCollect,
        method: payMethod,
        person: stay.guestName || "",
        note: `Thanh toán HĐ ${code} - P.${room.number}`,
        createdAt: now,
        autoRef: code,
        ...actor
      });
    }
    await update(ref(db, `pms/rooms/${roomId}`), { status: "dirty", currentStay: null });
    closeModal();
    showToast("Đã thanh toán & tạo hóa đơn " + code);
    printInvoiceObj(invData);
  } catch (err) {
    showToast("Lỗi thanh toán: " + err.message, "error");
  }
};

// 3. BOOKINGS, NHẬN CỌC -> PHIẾU THU, TIMELINE, CHỐNG TRÙNG LỊCH & NHẬN PHÒNG
function findRoomKeyByNumber(roomNumber) {
  const target = String(roomNumber || "").trim();
  if (!target) return null;
  if (state.rooms[`P${target}`]) return `P${target}`;
  const found = Object.entries(state.rooms).find(
    ([, r]) => String(r.number || "").trim() === target
  );
  return found ? found[0] : null;
}

function findBookingConflicts({ roomNumber, checkInDate, checkOutDate, ignoreBookingId = null }) {
  const targetRoom = String(roomNumber || "").trim();
  const startA = parseISODate(checkInDate);
  if (!targetRoom || !startA) return [];
  const endA = parseISODate(checkOutDate);
  const effectiveEndA = endA && endA > startA ? endA : parseISODate(addDaysISO(checkInDate, 1));
  const startATs = startA.getTime();
  const endATs = effectiveEndA.getTime();

  const conflicts = [];
  for (const [id, b] of Object.entries(state.bookings || {})) {
    if (!b || b.status === "cancelled") continue;
    if (ignoreBookingId && id === ignoreBookingId) continue;
    if (String(b.roomNumber || "").trim() !== targetRoom) continue;

    const startB = parseISODate(b.checkInDate);
    if (!startB) continue;
    const endB = parseISODate(b.checkOutDate);
    const effectiveEndB = endB && endB > startB ? endB : parseISODate(addDaysISO(b.checkInDate, 1));

    if (startATs < effectiveEndB.getTime() && endATs > startB.getTime()) {
      conflicts.push({ id, ...b });
    }
  }
  return conflicts;
}

function checkRoomAvailabilityForRange(room, checkInDate, checkOutDate) {
  if (!room) return { available: false, reason: "Không tìm thấy phòng", conflicts: [] };
  if (room.status === "maintenance") {
    return { available: false, reason: "Phòng đang bảo trì", conflicts: [] };
  }
  if (room.status === "occupied") {
    return { available: false, reason: "Phòng đang có khách lưu trú", conflicts: [] };
  }

  const conflicts = checkInDate
    ? findBookingConflicts({ roomNumber: room.number, checkInDate, checkOutDate })
    : Object.values(state.bookings || {}).filter(
        (b) => b && b.status !== "cancelled" && String(b.roomNumber || "").trim() === String(room.number || "").trim()
      );

  if (conflicts.length) {
    const summary = conflicts
      .map((c) => `${c.guestName || "Khách"} (${c.checkInDate || "?"} → ${c.checkOutDate || "?"}, ${c.depositStatus === "paid" ? "đã cọc" : "đặt giữ"})`)
      .join("; ");
    return { available: false, reason: `Đã có lịch/cọc trùng: ${summary}`, conflicts };
  }

  return { available: true, reason: "Trống", conflicts: [] };
}

async function createDepositCashflowReceipt(bookingId, booking, method = "Chuyển khoản", customAmount = null) {
  const amount = Math.max(0, Number(customAmount ?? booking?.deposit ?? 0));
  if (amount <= 0) return "";
  const now = Date.now();
  const code = "PT" + String(now).slice(-6);
  const cfRef = await push(ref(db, "pms/cashflow"), {
    code,
    type: "in",
    category: "Thu đặt cọc",
    amount,
    method: method || "Chuyển khoản",
    person: booking?.guestName || "",
    note: `Thu cọc đặt trước P.${booking?.roomNumber || ""} (${String(bookingId).slice(-5).toUpperCase()})`,
    createdAt: now,
    bookingId,
    autoRef: `BOOKING_${bookingId}`,
    ...getActorMeta()
  });
  return cfRef.key || "";
}

async function createBookingRecord({ guestName, phone, cccd = "", roomNumber, checkInDate, checkOutDate, deposit = 0, depositMethod = "Chuyển khoản", collectDepositNow = false, source = "manual" }) {
  const cleanRoom = String(roomNumber || "").trim();
  const startISO = checkInDate || toISODate(new Date());
  const endISO = checkOutDate || addDaysISO(startISO, 1);

  if (parseISODate(endISO) <= parseISODate(startISO)) {
    throw new Error("Ngày trả phòng phải sau ngày nhận phòng");
  }
  const conflicts = findBookingConflicts({ roomNumber: cleanRoom, checkInDate: startISO, checkOutDate: endISO });
  if (conflicts.length) {
    const names = conflicts.map((c) => `${c.guestName} (${c.checkInDate} → ${c.checkOutDate})`).join("; ");
    throw new Error(`Trùng lịch P.${cleanRoom} với: ${names}`);
  }

  const amt = Math.max(0, Number(deposit || 0));
  const collectNow = Boolean(collectDepositNow && amt > 0);
  const now = Date.now();

  const newRef = await push(ref(db, "pms/bookings"), {
    guestName: String(guestName || "Khách").trim(),
    phone: String(phone || "").trim(),
    cccd: String(cccd || "").trim(),
    roomNumber: cleanRoom,
    checkInDate: startISO,
    checkOutDate: endISO,
    deposit: amt,
    depositStatus: collectNow ? "paid" : "pending",
    depositMethod: collectNow ? depositMethod : "",
    depositPaidAt: collectNow ? now : null,
    depositCashflowId: "",
    source,
    status: "pending",
    createdAt: now,
    ...getActorMeta()
  });

  let cashflowId = "";
  if (collectNow && newRef.key) {
    cashflowId = await createDepositCashflowReceipt(newRef.key, {
      guestName,
      roomNumber: cleanRoom,
      deposit: amt
    }, depositMethod, amt);
    await update(ref(db, `pms/bookings/${newRef.key}`), { depositCashflowId: cashflowId });
  }

  return { id: newRef.key, roomNumber: cleanRoom, checkInDate: startISO, checkOutDate: endISO, deposit: amt, cashflowId };
}

async function performCheckInRoom({ roomId, bookingId = null, guestName, phone = "", cccd = "", rentType = "day", deposit = 0, depositMethod = "Tiền mặt", shiftCheckInToToday = false }) {
  const room = state.rooms[roomId];
  if (!room) throw new Error("Không tìm thấy phòng đã chọn");
  if (room.status !== "available") throw new Error(`Phòng P.${room.number} hiện không trống (${room.status})`);

  const b = bookingId ? state.bookings[bookingId] : null;
  const todayISO = toISODate(new Date());
  const isEarlyCheckIn = Boolean(b?.checkInDate && b.checkInDate > todayISO);
  const shiftToToday = Boolean(isEarlyCheckIn && shiftCheckInToToday);
  const effectiveCheckInDate = shiftToToday ? todayISO : (b?.checkInDate || todayISO);
  const effectiveCheckOutDate = b?.checkOutDate || addDaysISO(todayISO, 1);

  if (bookingId) {
    const conflicts = findBookingConflicts({
      roomNumber: room.number,
      checkInDate: effectiveCheckInDate,
      checkOutDate: effectiveCheckOutDate,
      ignoreBookingId: bookingId
    }).filter((c) => c.status === "checked_in" || (shiftToToday && c.status === "pending"));
    if (conflicts.length) {
      throw new Error(`Phòng P.${room.number} có lịch trùng trong khoảng ${effectiveCheckInDate} → ${effectiveCheckOutDate}`);
    }
  }

  const amt = Math.max(0, Number(deposit || 0));
  const now = Date.now();
  const updates = {
    [`pms/rooms/${roomId}/status`]: "occupied",
    [`pms/rooms/${roomId}/currentStay`]: {
      bookingId: bookingId || null,
      guestName: String(guestName || "Khách").trim(),
      phone: String(phone || "").trim(),
      cccd: String(cccd || "").trim(),
      rentType,
      deposit: amt,
      depositStatus: b?.depositStatus || (amt > 0 ? "paid" : "none"),
      checkInAt: now,
      services: []
    }
  };

  if (bookingId && b) {
    updates[`pms/bookings/${bookingId}/status`] = "checked_in";
    updates[`pms/bookings/${bookingId}/checkedInRoom`] = room.number;
    updates[`pms/bookings/${bookingId}/checkedInAt`] = now;
    if (shiftToToday) {
      updates[`pms/bookings/${bookingId}/originalCheckInDate`] = b.originalCheckInDate || b.checkInDate;
      updates[`pms/bookings/${bookingId}/checkInDate`] = todayISO;
      updates[`pms/bookings/${bookingId}/earlyCheckIn`] = true;
      updates[`pms/bookings/${bookingId}/roomNumber`] = String(room.number);
    }
  }

  await update(ref(db), updates);

  if (amt > 0 && b?.depositStatus !== "paid") {
    await push(ref(db, "pms/cashflow"), {
      code: "PT" + String(now).slice(-6),
      type: "in",
      category: "Thu đặt cọc",
      amount: amt,
      method: depositMethod,
      person: String(guestName || "").trim(),
      note: `Thu cọc/trả trước khi nhận P.${room.number}`,
      createdAt: now,
      ...getActorMeta()
    });
  }

  return room;
}

function renderBookings() {
  const tbody = document.getElementById("bookings-table-body");
  if (tbody) {
    const entries = Object.entries(state.bookings || {})
      .sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));

    if (!entries.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">Chưa có đặt phòng trước nào</td></tr>`;
    } else {
      tbody.innerHTML = entries.map(([id, b]) => {
        const isPending = b.status === "pending";
        const isCheckedIn = b.status === "checked_in";
        const badgeClass = isPending
          ? "bg-amber-100 text-amber-800"
          : isCheckedIn
            ? "bg-blue-100 text-blue-800"
            : "bg-slate-100 text-slate-600";
        const badgeLabel = isPending ? "Chờ nhận" : isCheckedIn ? "Đã nhận phòng" : "Đã hủy";

        const hasConflict = b.status !== "cancelled" && findBookingConflicts({
          roomNumber: b.roomNumber,
          checkInDate: b.checkInDate,
          checkOutDate: b.checkOutDate,
          ignoreBookingId: id
        }).length > 0;

        const depositPaid = b.depositStatus === "paid";
        const depositAmt = Number(b.deposit || 0);
        const earlyBadge = b.earlyCheckIn && b.originalCheckInDate
          ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-bold" title="Đặt gốc ${escapeHtml(b.originalCheckInDate)}">Sớm</span>`
          : "";

        const canDeleteBooking = isElevatedRole() || isOwnedByCurrentUser(b);
        const deleteBtn = canDeleteBooking
          ? `<button onclick="hardDeleteBooking('${escapeHtml(id)}')" class="text-rose-600 hover:underline text-xs font-medium">Xóa</button>`
          : "";

        return `
          <tr class="hover:bg-slate-50 ${hasConflict ? "bg-rose-50/60" : ""}">
            <td class="px-4 py-2.5 font-medium">
              <button type="button" onclick="openBookingDetailModal('${escapeHtml(id)}')" class="text-left hover:underline font-semibold text-slate-900">
                ${escapeHtml(b.guestName || "-")}
              </button>
              ${earlyBadge}
              ${hasConflict ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">Trùng lịch</span>` : ""}
              ${b.source === "ai_chatbot" ? `<span class="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-bold">AI</span>` : ""}
            </td>
            <td class="px-4 py-2.5 text-xs text-slate-600">${escapeHtml(b.phone || "-")}<br>${escapeHtml(b.cccd || "")}</td>
            <td class="px-4 py-2.5 font-semibold">P.${escapeHtml(b.roomNumber || "?")}</td>
            <td class="px-4 py-2.5 text-xs">
              ${escapeHtml(b.checkInDate || "")} → ${escapeHtml(b.checkOutDate || "")}
              ${b.originalCheckInDate ? `<span class="block text-[10px] text-slate-400">Gốc: ${escapeHtml(b.originalCheckInDate)}</span>` : ""}
            </td>
            <td class="px-4 py-2.5 text-right tabular-nums">
              ${fmtMoney(depositAmt)}
              ${depositPaid
                ? `<span class="block text-[10px] text-emerald-700 font-semibold">Đã thu cọc</span>`
                : depositAmt > 0
                  ? `<button type="button" onclick="openDepositCollectModal('${escapeHtml(id)}')" class="mt-0.5 inline-block px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-semibold">Nhận cọc</button>`
                  : ""}
            </td>
            <td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs ${badgeClass}">${badgeLabel}</span></td>
            <td class="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
              <button onclick="openBookingDetailModal('${escapeHtml(id)}')" class="text-slate-600 hover:underline text-xs">Chi tiết</button>
              ${isPending ? `
                <button onclick="openBookingCheckInModal('${escapeHtml(id)}')" class="px-2.5 py-1 bg-[#059669] hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold">
                  <i class="fa-solid fa-right-to-bracket mr-1"></i>Nhận phòng
                </button>
                <button onclick="deleteBooking('${escapeHtml(id)}')" class="text-amber-600 hover:underline text-xs">Hủy</button>
              ` : ""}
              ${deleteBtn}
            </td>
          </tr>
        `;
      }).join("");
    }
  }

  if ((state.bookingViewMode || "table") === "timeline") {
    renderBookingsTimeline();
  }
}

window.setBookingViewMode = (mode) => {
  state.bookingViewMode = mode === "timeline" ? "timeline" : "table";
  document.querySelectorAll(".booking-view-btn").forEach((btn) => {
    const active = btn.dataset.bookingView === state.bookingViewMode;
    btn.className = active
      ? "booking-view-btn px-3 py-1.5 rounded-lg bg-white text-slate-900 shadow-2xs"
      : "booking-view-btn px-3 py-1.5 rounded-lg text-slate-600";
  });
  document.getElementById("bookings-table-wrap")?.classList.toggle("hidden", state.bookingViewMode !== "table");
  document.getElementById("bookings-timeline-wrap")?.classList.toggle("hidden", state.bookingViewMode !== "timeline");
  document.getElementById("booking-timeline-controls")?.classList.toggle("hidden", state.bookingViewMode !== "timeline");
  renderBookings();
};

window.shiftBookingTimeline = (deltaDays) => {
  if (!state.bookingTimelineStart) state.bookingTimelineStart = getStartOfWeekISO(new Date());
  state.bookingTimelineStart = deltaDays === 0
    ? getStartOfWeekISO(new Date())
    : addDaysISO(state.bookingTimelineStart, deltaDays);
  renderBookingsTimeline();
};

window.setBookingTimelineDays = (days) => {
  state.bookingTimelineDays = Number(days) === 14 ? 14 : 7;
  renderBookingsTimeline();
};

function renderBookingsTimeline() {
  const container = document.getElementById("bookings-timeline-container");
  if (!container) return;

  if (!state.bookingTimelineStart) state.bookingTimelineStart = getStartOfWeekISO(new Date());
  const daysCount = state.bookingTimelineDays || 7;
  const startISO = state.bookingTimelineStart;
  const endISO = addDaysISO(startISO, daysCount - 1);
  const todayISO = toISODate(new Date());

  const rangeEl = document.getElementById("booking-timeline-range");
  if (rangeEl) {
    rangeEl.textContent = `${startISO.split("-").reverse().slice(0, 2).join("/")} - ${endISO.split("-").reverse().slice(0, 2).join("/")}`;
  }

  const dayCols = Array.from({ length: daysCount }, (_, i) => {
    const iso = addDaysISO(startISO, i);
    const d = parseISODate(iso);
    const wd = d.toLocaleDateString("vi-VN", { weekday: "short" });
    const dm = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
    return { iso, wd, dm, isToday: iso === todayISO };
  });

  const rooms = Object.values(state.rooms || {}).sort((a, b) => String(a.number).localeCompare(String(b.number)));
  const bookingRooms = Array.from(new Set(Object.values(state.bookings || {}).map((b) => String(b.roomNumber || "")).filter(Boolean)));
  const roomNumbers = rooms.length
    ? rooms.map((r) => String(r.number))
    : bookingRooms.sort((a, b) => a.localeCompare(b));

  if (!roomNumbers.length) {
    container.innerHTML = `<div class="p-8 text-center text-slate-400 text-sm">Chưa có phòng để hiển thị timeline</div>`;
    return;
  }

  const headerCells = dayCols.map((c) => `
    <div class="px-2 py-2.5 text-center border-l border-slate-200 text-xs ${c.isToday ? "bg-emerald-50 text-emerald-800 font-bold" : "text-slate-600 font-medium"}">
      <div>${escapeHtml(c.wd)}</div>
      <div class="text-[11px] opacity-80">${escapeHtml(c.dm)}</div>
    </div>
  `).join("");

  const gridTemplate = `110px repeat(${daysCount}, minmax(88px, 1fr))`;

  const rowsHtml = roomNumbers.map((roomNum) => {
    const roomObj = Object.values(state.rooms || {}).find((r) => String(r.number) === roomNum);
    const roomBookings = Object.entries(state.bookings || {})
      .filter(([, b]) => String(b.roomNumber || "") === roomNum && b.status !== "cancelled")
      .map(([id, b]) => ({ id, ...b }))
      .sort((a, b) => String(a.checkInDate || "").localeCompare(String(b.checkInDate || "")));

    const bgCells = dayCols.map((c) => `
      <button type="button"
        onclick="openBookingModal({ roomNumber: '${escapeHtml(roomNum)}', checkInDate: '${c.iso}', checkOutDate: '${addDaysISO(c.iso, 1)}' })"
        title="Đặt trước P.${escapeHtml(roomNum)} từ ${c.iso}"
        class="group border-l border-slate-100 h-full text-center transition hover:bg-emerald-50/90 ${c.isToday ? "bg-emerald-50/40" : ""}">
        <span class="opacity-0 group-hover:opacity-100 text-[10px] font-semibold text-emerald-700">+ Đặt</span>
      </button>
    `).join("");

    let prevPaletteIdx = -1;
    const barsHtml = roomBookings.map((b) => {
      const bStart = b.checkInDate;
      const bEnd = b.checkOutDate && parseISODate(b.checkOutDate) > parseISODate(bStart)
        ? b.checkOutDate
        : addDaysISO(bStart, 1);

      const startOffset = diffDaysISO(startISO, bStart) + 0.5;
      const endOffset = diffDaysISO(startISO, bEnd) + 0.5;
      if (endOffset <= 0 || startOffset >= daysCount) return "";

      const clampedStart = Math.max(0, startOffset);
      const clampedEnd = Math.min(daysCount, endOffset);
      const span = Math.max(0.4, clampedEnd - clampedStart);

      const leftPct = (clampedStart / daysCount) * 100;
      const widthPct = (span / daysCount) * 100;
      const nights = Math.max(1, diffDaysISO(bStart, bEnd));

      const hasConflict = findBookingConflicts({
        roomNumber: b.roomNumber,
        checkInDate: b.checkInDate,
        checkOutDate: b.checkOutDate,
        ignoreBookingId: b.id
      }).length > 0;

      const picked = pickBookingBarStyle(b, hasConflict, prevPaletteIdx);
      prevPaletteIdx = picked.idx;

      const shortStart = bStart.split("-").slice(1).reverse().join("/");
      const shortEnd = bEnd.split("-").slice(1).reverse().join("/");
      const earlyTag = b.earlyCheckIn ? " (Sớm)" : "";
      const statusPrefix = b.status === "checked_in" ? "✓ " : "";

      return `
        <button type="button"
          onclick="event.stopPropagation(); openBookingDetailModal('${escapeHtml(b.id)}')"
          title="${escapeHtml(b.guestName)} (${escapeHtml(bStart)} → ${escapeHtml(bEnd)}, ${nights} đêm)${b.originalCheckInDate ? ` • Đặt gốc ${escapeHtml(b.originalCheckInDate)}` : ""}${hasConflict ? " - TRÙNG LỊCH" : ""}"
          style="left: calc(${leftPct}% + 2px); width: calc(${widthPct}% - 4px);"
          class="absolute top-2 bottom-2 z-10 rounded-lg border px-2 text-left text-[11px] font-semibold truncate shadow-2xs hover:brightness-95 transition flex items-center justify-between gap-1 ${picked.cls}">
          <span class="truncate">${hasConflict ? "⚠ " : statusPrefix}${escapeHtml(b.guestName)}${earlyTag}</span>
          <span class="text-[10px] opacity-85 shrink-0">${shortStart}–${shortEnd}</span>
        </button>
      `;
    }).join("");

    return `
      <div class="grid border-t border-slate-200 items-stretch" style="grid-template-columns: ${gridTemplate};">
        <button type="button"
          onclick="openBookingModal({ roomNumber: '${escapeHtml(roomNum)}' })"
          class="px-3 py-3 bg-slate-50/70 hover:bg-emerald-50/60 flex flex-col justify-center text-left transition">
          <span class="font-bold text-slate-800 text-sm">P.${escapeHtml(roomNum)}</span>
          <span class="text-[11px] text-slate-500 truncate">${escapeHtml(roomObj?.type || "")}</span>
        </button>
        <div class="relative grid" style="grid-column: 2 / -1; grid-template-columns: repeat(${daysCount}, minmax(88px, 1fr)); min-height: 52px;">
          ${bgCells}
          ${barsHtml}
        </div>
      </div>
    `;
  }).join("");

  container.innerHTML = `
    <div class="grid bg-slate-50 border-b border-slate-200 sticky top-0 z-20" style="grid-template-columns: ${gridTemplate};">
      <div class="px-3 py-2.5 text-xs font-bold text-slate-600 uppercase flex items-center">Phòng</div>
      ${headerCells}
    </div>
    <div>${rowsHtml}</div>
  `;
}

window.openBookingDetailModal = (bookingId) => {
  const b = state.bookings?.[bookingId];
  if (!b) return;
  const conflicts = findBookingConflicts({
    roomNumber: b.roomNumber,
    checkInDate: b.checkInDate,
    checkOutDate: b.checkOutDate,
    ignoreBookingId: bookingId
  });
  const conflictHtml = conflicts.length
    ? `<div class="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
         <b>Cảnh báo trùng lịch:</b> ${conflicts.map((c) => `${escapeHtml(c.guestName)} (${escapeHtml(c.checkInDate)} → ${escapeHtml(c.checkOutDate)})`).join(", ")}
       </div>`
    : "";

  const statusLabel = b.status === "checked_in"
    ? `<span class="px-2 py-0.5 rounded-full text-xs bg-blue-100 text-blue-800 font-semibold">Đã nhận phòng</span>`
    : b.status === "pending"
      ? `<span class="px-2 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800 font-semibold">Chờ nhận</span>`
      : `<span class="px-2 py-0.5 rounded-full text-xs bg-slate-100 text-slate-600 font-semibold">Đã hủy</span>`;

  const depositAmt = Number(b.deposit || 0);
  const depositPaid = b.depositStatus === "paid";
  const qrUrl = depositAmt > 0 ? buildVietQrDepositUrl(depositAmt, `COC P${b.roomNumber} ${bookingId.slice(-5).toUpperCase()}`) : "";
  const canDeleteBooking = isElevatedRole() || isOwnedByCurrentUser(b);

  openModal(`Chi tiết đặt phòng • P.${b.roomNumber}`, `
    <div class="space-y-3 text-sm">
      ${conflictHtml}
      <div class="bg-slate-50 rounded-xl p-3.5 space-y-1.5 text-xs border border-slate-200/80">
        <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200/70">
          <span class="font-bold text-slate-900 text-sm">${escapeHtml(b.guestName || "-")}</span>
          ${statusLabel}
        </div>
        <p><b>Số điện thoại:</b> ${escapeHtml(b.phone || "-")}</p>
        <p><b>CCCD / Passport:</b> ${escapeHtml(b.cccd || "-")}</p>
        <p><b>Phòng đặt:</b> P.${escapeHtml(b.roomNumber || "-")}</p>
        <p><b>Nhận → Trả:</b> ${escapeHtml(b.checkInDate || "-")} → ${escapeHtml(b.checkOutDate || "-")}</p>
        ${b.originalCheckInDate ? `<p><b>Đặt gốc:</b> <span class="text-indigo-700 font-semibold">${escapeHtml(b.originalCheckInDate)}</span> (Nhận phòng sớm)</p>` : ""}
        <p><b>Đặt cọc:</b> <span class="font-semibold text-emerald-700">${fmtMoney(depositAmt)}</span> (${depositPaid ? `Đã thu cọc • ${escapeHtml(b.depositMethod || "Chuyển khoản")}` : "Chờ nhận cọc"})</p>
        ${b.checkedInRoom ? `<p><b>Đã nhận thực tế:</b> P.${escapeHtml(b.checkedInRoom)} (${fmtTime(b.checkedInAt)})</p>` : ""}
        <p class="text-slate-400"><b>Tạo lúc:</b> ${fmtTime(b.createdAt)}</p>
      </div>
      ${qrUrl ? `<div class="flex items-center gap-3 p-2.5 rounded-xl border border-slate-200 bg-white">
        <img src="${escapeHtml(qrUrl)}" alt="VietQR cọc" class="w-24 h-24 object-contain rounded-lg border border-slate-100" />
        <div class="text-xs space-y-1.5">
          <p class="font-bold text-slate-800">VietQR chuyển cọc</p>
          <p class="text-slate-500">${escapeHtml(state.aiConfig.bankId)} • ${escapeHtml(state.aiConfig.accountNo)}</p>
          ${b.status !== "cancelled" && !depositPaid
            ? `<button type="button" onclick="closeModal(); openDepositCollectModal('${escapeHtml(bookingId)}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold">Nhận cọc & Xuất Phiếu Thu</button>`
            : ""}
        </div>
      </div>` : ""}
      <div class="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Đóng</button>
        ${b.status === "pending" ? `
          ${!depositPaid && depositAmt > 0 ? `<button type="button" onclick="closeModal(); openDepositCollectModal('${escapeHtml(bookingId)}')" class="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-semibold">Nhận cọc</button>` : ""}
          <button type="button" onclick="closeModal(); openBookingEditModal('${escapeHtml(bookingId)}')" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-semibold">Sửa lịch</button>
          <button type="button" onclick="closeModal(); openBookingCheckInModal('${escapeHtml(bookingId)}')" class="px-4 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Nhận phòng</button>
          <button type="button" onclick="closeModal(); deleteBooking('${escapeHtml(bookingId)}')" class="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold">Hủy đặt</button>
        ` : ""}
        ${canDeleteBooking ? `
          <button type="button" onclick="closeModal(); hardDeleteBooking('${escapeHtml(bookingId)}')" class="px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl font-semibold">Xóa hẳn</button>
        ` : ""}
      </div>
    </div>
  `);
};

window.openDepositCollectModal = (bookingId) => {
  const b = state.bookings?.[bookingId];
  if (!b) return;
  if (b.depositStatus === "paid") {
    return showToast("Booking này đã được xác nhận nhận cọc trước đó", "info");
  }
  const defaultAmt = Math.max(0, Number(b.deposit || 0));

  openModal(`Nhận cọc đặt trước • P.${b.roomNumber}`, `
    <form onsubmit="submitDepositCollect(event, '${escapeHtml(bookingId)}')" class="space-y-3 text-sm">
      <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-900">
        <p><b>Khách hàng:</b> ${escapeHtml(b.guestName || "-")} (${escapeHtml(b.phone || "-")})</p>
        <p><b>Lịch ở:</b> P.${escapeHtml(b.roomNumber)} • ${escapeHtml(b.checkInDate)} → ${escapeHtml(b.checkOutDate)}</p>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Số tiền nhận cọc (đ) *</label>
          <input name="amount" type="number" min="1000" required value="${defaultAmt}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Hình thức thanh toán</label>
          <select name="method" class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white">
            <option value="Chuyển khoản">Chuyển khoản (VietQR)</option>
            <option value="Tiền mặt">Tiền mặt</option>
            <option value="Thẻ POS">Thẻ POS</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-slate-600 mb-1">Ghi chú phiếu thu</label>
        <input name="note" placeholder="VD: Cọc giữ phòng 30%" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div class="pt-3 flex justify-end gap-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Xác nhận & Lập Phiếu Thu</button>
      </div>
    </form>
  `);
};

window.submitDepositCollect = async (e, bookingId) => {
  e.preventDefault();
  const b = state.bookings?.[bookingId];
  if (!b) return;
  if (b.depositStatus === "paid") {
    closeModal();
    return showToast("Booking này đã thu cọc rồi", "info");
  }
  const fd = new FormData(e.target);
  const amount = Math.max(0, Number(fd.get("amount") || 0));
  const method = String(fd.get("method") || "Chuyển khoản");
  const note = String(fd.get("note") || "").trim();
  const now = Date.now();

  try {
    const cfId = await createDepositCashflowReceipt(bookingId, { ...b, deposit: amount }, method, amount);
    await update(ref(db, `pms/bookings/${bookingId}`), {
      deposit: amount,
      depositStatus: "paid",
      depositMethod: method,
      depositNote: note,
      depositPaidAt: now,
      depositCashflowId: cfId
    });
    await sendTelegramAlert(
      `💰 Đã nhận cọc booking P.${b.roomNumber} (${b.guestName || "Khách"})\n` +
      `Số tiền: ${fmtMoney(amount)} (${method})\n` +
      `Lịch: ${b.checkInDate} → ${b.checkOutDate}`
    );
    closeModal();
    showToast(`Đã nhận cọc ${fmtMoney(amount)} & lập Phiếu Thu`);
  } catch (err) {
    showToast("Lỗi nhận cọc: " + err.message, "error");
  }
};

window.openBookingEditModal = (bookingId) => {
  const b = state.bookings?.[bookingId];
  if (!b) return;
  const roomOpts = Object.values(state.rooms).map((r) =>
    `<option value="${escapeHtml(r.number)}" ${String(r.number) === String(b.roomNumber) ? "selected" : ""}>P.${escapeHtml(r.number)} (${escapeHtml(r.type)})</option>`
  ).join("");

  const checkPreview = () => {
    const form = document.getElementById("booking-edit-form");
    const box = document.getElementById("booking-edit-conflict-box");
    const btn = document.getElementById("booking-edit-submit-btn");
    if (!form || !box) return;
    const fd = new FormData(form);
    const roomNumber = String(fd.get("roomNumber") || "");
    const checkInDate = String(fd.get("checkInDate") || "");
    const checkOutDate = String(fd.get("checkOutDate") || "");

    if (checkInDate && checkOutDate && parseISODate(checkOutDate) <= parseISODate(checkInDate)) {
      box.className = "p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800";
      box.innerHTML = "Ngày trả phòng phải sau ngày nhận phòng.";
      if (btn) btn.disabled = true;
      return;
    }

    const conflicts = findBookingConflicts({ roomNumber, checkInDate, checkOutDate, ignoreBookingId: bookingId });
    if (conflicts.length) {
      box.className = "p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700";
      box.innerHTML = `<b>Trùng lịch P.${escapeHtml(roomNumber)}:</b> ${conflicts.map((c) => `${escapeHtml(c.guestName)} (${escapeHtml(c.checkInDate)} → ${escapeHtml(c.checkOutDate)})`).join(", ")}`;
      if (btn) btn.disabled = true;
    } else {
      box.className = "hidden";
      box.innerHTML = "";
      if (btn) btn.disabled = false;
    }
  };

  openModal(`Sửa đặt phòng • ${b.guestName}`, `
    <form id="booking-edit-form" oninput="window.__refreshBookingConflict?.()" onchange="window.__refreshBookingConflict?.()" onsubmit="submitBookingEdit(event, '${escapeHtml(bookingId)}')" class="space-y-3 text-sm">
      <div id="booking-edit-conflict-box" class="hidden"></div>
      <div>
        <label class="block text-slate-600 mb-1">Tên khách *</label>
        <input name="guestName" required value="${escapeHtml(b.guestName || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">SĐT</label>
          <input name="phone" value="${escapeHtml(b.phone || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Chọn phòng</label>
          <select name="roomNumber" class="w-full px-3 py-2 border border-slate-200 rounded-xl">${roomOpts}</select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Ngày nhận</label>
          <input name="checkInDate" type="date" value="${escapeHtml(b.checkInDate || "")}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Ngày trả</label>
          <input name="checkOutDate" type="date" value="${escapeHtml(b.checkOutDate || "")}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div>
        <label class="block text-slate-600 mb-1">Tiền đặt cọc (đ)</label>
        <input name="deposit" type="number" value="${Number(b.deposit || 0)}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div class="pt-3 flex justify-end gap-2">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button id="booking-edit-submit-btn" type="submit" class="px-5 py-2 bg-blue-600 disabled:opacity-50 text-white rounded-xl font-semibold">Lưu thay đổi</button>
      </div>
    </form>
  `);

  window.__refreshBookingConflict = checkPreview;
  checkPreview();
};

window.submitBookingEdit = async (e, bookingId) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const roomNumber = String(fd.get("roomNumber") || "").trim();
  const checkInDate = String(fd.get("checkInDate") || "");
  const checkOutDate = String(fd.get("checkOutDate") || "");

  if (checkInDate && checkOutDate && parseISODate(checkOutDate) <= parseISODate(checkInDate)) {
    return showToast("Ngày trả phòng phải sau ngày nhận phòng", "warning");
  }
  const conflicts = findBookingConflicts({ roomNumber, checkInDate, checkOutDate, ignoreBookingId: bookingId });
  if (conflicts.length) {
    return showToast(`Trùng lịch P.${roomNumber}`, "error");
  }

  await update(ref(db, `pms/bookings/${bookingId}`), {
    guestName: fd.get("guestName").trim(),
    phone: fd.get("phone").trim(),
    roomNumber,
    checkInDate,
    checkOutDate,
    deposit: Number(fd.get("deposit") || 0)
  });
  closeModal();
  showToast("Đã cập nhật đặt phòng");
};

window.openBookingModal = (preset = {}) => {
  const roomOpts = Object.values(state.rooms).map((r) =>
    `<option value="${escapeHtml(r.number)}" ${String(r.number) === String(preset?.roomNumber || "") ? "selected" : ""}>P.${escapeHtml(r.number)} (${escapeHtml(r.type)})</option>`
  ).join("");
  const today = preset?.checkInDate || toISODate(new Date());
  const tomorrow = preset?.checkOutDate || addDaysISO(today, 1);

  const checkPreview = () => {
    const form = document.getElementById("booking-create-form");
    const box = document.getElementById("booking-conflict-box");
    const btn = document.getElementById("booking-submit-btn");
    if (!form || !box) return;
    const fd = new FormData(form);
    const roomNumber = String(fd.get("roomNumber") || "");
    const checkInDate = String(fd.get("checkInDate") || "");
    const checkOutDate = String(fd.get("checkOutDate") || "");

    if (checkInDate && checkOutDate && parseISODate(checkOutDate) <= parseISODate(checkInDate)) {
      box.className = "p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800";
      box.innerHTML = "Ngày trả phòng phải sau ngày nhận phòng.";
      if (btn) btn.disabled = true;
      return;
    }

    const conflicts = findBookingConflicts({ roomNumber, checkInDate, checkOutDate });
    if (conflicts.length) {
      box.className = "p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700";
      box.innerHTML = `<b>Trùng lịch P.${escapeHtml(roomNumber)}:</b> ${conflicts.map((c) => `${escapeHtml(c.guestName)} (${escapeHtml(c.checkInDate)} → ${escapeHtml(c.checkOutDate)})`).join(", ")}`;
      if (btn) btn.disabled = true;
    } else {
      box.className = "hidden";
      box.innerHTML = "";
      if (btn) btn.disabled = false;
    }
  };

  openModal("Tạo đặt phòng trước", `
    <form id="booking-create-form" oninput="window.__refreshBookingConflict?.()" onchange="window.__refreshBookingConflict?.()" onsubmit="submitBooking(event)" class="space-y-3 text-sm">
      <div id="booking-conflict-box" class="hidden"></div>
      <div>
        <label class="block text-slate-600 mb-1">Tên khách *</label>
        <input name="guestName" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">SĐT</label>
          <input name="phone" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Chọn phòng</label>
          <select name="roomNumber" class="w-full px-3 py-2 border border-slate-200 rounded-xl">${roomOpts}</select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Ngày nhận</label>
          <input name="checkInDate" type="date" value="${today}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Ngày trả</label>
          <input name="checkOutDate" type="date" value="${tomorrow}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Tiền đặt cọc (đ)</label>
          <input name="deposit" type="number" min="0" value="0" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Hình thức nhận cọc</label>
          <select name="depositMethod" class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white">
            <option value="Chuyển khoản">Chuyển khoản (VietQR)</option>
            <option value="Tiền mặt">Tiền mặt</option>
            <option value="Thẻ POS">Thẻ POS</option>
          </select>
        </div>
      </div>
      <label class="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
        <input type="checkbox" name="collectDepositNow" class="rounded border-slate-300" />
        Đã nhận cọc ngay — tự động lập <b>Phiếu Thu</b>
      </label>
      <div class="pt-3 flex justify-end gap-2">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button id="booking-submit-btn" type="submit" class="px-5 py-2 bg-[#059669] disabled:opacity-50 text-white rounded-xl font-semibold">Lưu đặt phòng</button>
      </div>
    </form>
  `);

  window.__refreshBookingConflict = checkPreview;
  checkPreview();
};

window.submitBooking = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const deposit = Math.max(0, Number(fd.get("deposit") || 0));
  const collectNow = fd.get("collectDepositNow") === "on" && deposit > 0;
  try {
    await createBookingRecord({
      guestName: fd.get("guestName").trim(),
      phone: fd.get("phone").trim(),
      roomNumber: String(fd.get("roomNumber") || "").trim(),
      checkInDate: String(fd.get("checkInDate") || ""),
      checkOutDate: String(fd.get("checkOutDate") || ""),
      deposit,
      depositMethod: String(fd.get("depositMethod") || "Chuyển khoản"),
      collectDepositNow: collectNow,
      source: "manual"
    });
    closeModal();
    showToast(collectNow ? `Đã tạo đặt phòng & lập Phiếu Thu cọc ${fmtMoney(deposit)}` : "Đã tạo đặt phòng mới");
  } catch (err) {
    showToast(err.message, "error");
  }
};

window.openBookingCheckInModal = (bookingId) => {
  const b = state.bookings[bookingId];
  if (!b) return;

  const preferredKey = findRoomKeyByNumber(b.roomNumber);
  const availableRooms = Object.entries(state.rooms)
    .filter(([, r]) => r.status === "available")
    .sort((a, bRoom) => String(a[1].number).localeCompare(String(bRoom[1].number)));

  if (!availableRooms.length) {
    return showToast("Hiện không có phòng trống sạch để nhận phòng", "warning");
  }

  const selectedKey = availableRooms.some(([k]) => k === preferredKey)
    ? preferredKey
    : availableRooms[0][0];

  const roomOptions = availableRooms.map(([k, r]) => `
    <option value="${escapeHtml(k)}" ${k === selectedKey ? "selected" : ""}>
      P.${escapeHtml(r.number)} - ${escapeHtml(r.type)} (Ngày: ${fmtMoney(r.priceDay)} | Giờ: ${fmtMoney(r.priceHour)})
    </option>
  `).join("");

  const todayISO = toISODate(new Date());
  const isEarlyCheckIn = Boolean(b.checkInDate && b.checkInDate > todayISO);
  const earlyConflicts = isEarlyCheckIn
    ? findBookingConflicts({
        roomNumber: b.roomNumber,
        checkInDate: todayISO,
        checkOutDate: b.checkInDate,
        ignoreBookingId: bookingId
      })
    : [];

  const warningNote = preferredKey && state.rooms[preferredKey]?.status !== "available"
    ? `<p class="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
         Phòng đặt trước <b>P.${escapeHtml(b.roomNumber)}</b> hiện không trống. Vui lòng chọn phòng trống thay thế.
       </p>`
    : "";

  const earlyCheckInBox = isEarlyCheckIn
    ? `<div class="p-3 rounded-xl border ${earlyConflicts.length ? "bg-rose-50 border-rose-200 text-rose-800" : "bg-indigo-50 border-indigo-200 text-indigo-900"} text-xs space-y-1.5">
         <p class="font-bold">
           <i class="fa-solid fa-clock-rotate-left mr-1"></i>
           Khách đến sớm (Đặt ngày ${escapeHtml(b.checkInDate)} • Hôm nay ${escapeHtml(todayISO)})
         </p>
         ${earlyConflicts.length
           ? `<p>Phòng <b>P.${escapeHtml(b.roomNumber)}</b> đang có lịch trùng từ ${escapeHtml(todayISO)} đến ${escapeHtml(b.checkInDate)}: ${earlyConflicts.map((c) => `${escapeHtml(c.guestName)} (${escapeHtml(c.checkInDate)} → ${escapeHtml(c.checkOutDate)})`).join(", ")}.</p>`
           : `<p>Phòng <b>P.${escapeHtml(b.roomNumber)}</b> hiện đang trống. Khi nhận phòng, thanh đặt phòng sẽ chuyển từ <b>${escapeHtml(b.checkInDate)}</b> về <b>${escapeHtml(todayISO)}</b>.</p>`}
         <label class="flex items-center gap-2 pt-1 cursor-pointer font-semibold">
           <input type="checkbox" name="shiftCheckInToToday" value="1" ${earlyConflicts.length ? "" : "checked"} class="rounded border-indigo-400" />
           Dời ngày nhận phòng trên Timeline về hôm nay (${escapeHtml(todayISO)}) và lưu vết ngày đặt gốc
         </label>
       </div>`
    : "";

  openModal(`Nhận phòng cho ${b.guestName}`, `
    <form onsubmit="submitBookingCheckIn(event, '${escapeHtml(bookingId)}')" class="space-y-3 text-sm">
      ${warningNote}
      ${earlyCheckInBox}
      <div>
        <label class="block text-slate-600 mb-1">Phòng nhận *</label>
        <select name="roomId" required class="w-full px-3 py-2 border border-slate-200 rounded-xl">${roomOptions}</select>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Họ tên khách *</label>
          <input name="guestName" required value="${escapeHtml(b.guestName || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Số điện thoại</label>
          <input name="phone" value="${escapeHtml(b.phone || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="grid grid-cols-3 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">CCCD / Passport</label>
          <input name="cccd" value="${escapeHtml(b.cccd || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Hình thức thuê</label>
          <select name="rentType" class="w-full px-3 py-2 border border-slate-200 rounded-xl">
            <option value="day">Theo ngày</option>
            <option value="overnight">Qua đêm</option>
            <option value="hour">Theo giờ</option>
          </select>
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Đã đặt cọc (đ)</label>
          <input name="deposit" type="number" value="${Number(b.deposit || 0)}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="pt-3 flex justify-end gap-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Xác nhận nhận phòng</button>
      </div>
    </form>
  `);
};

window.submitBookingCheckIn = async (e, bookingId) => {
  e.preventDefault();
  const b = state.bookings[bookingId];
  if (!b) return;
  const fd = new FormData(e.target);
  const shiftToToday = fd.get("shiftCheckInToToday") === "1";
  try {
    const room = await performCheckInRoom({
      roomId: fd.get("roomId"),
      bookingId,
      guestName: String(fd.get("guestName") || "").trim(),
      phone: String(fd.get("phone") || "").trim(),
      cccd: String(fd.get("cccd") || "").trim(),
      rentType: fd.get("rentType") || "day",
      deposit: Number(fd.get("deposit") || 0),
      shiftCheckInToToday: shiftToToday
    });
    closeModal();
    showToast(
      shiftToToday
        ? `Đã nhận phòng sớm P.${room.number} cho ${fd.get("guestName")} (dời lịch về ${toISODate(new Date())})`
        : `Đã nhận phòng P.${room.number} cho khách ${fd.get("guestName")}`
    );
    switchTab("rooms");
  } catch (err) {
    showToast("Lỗi nhận phòng: " + err.message, "error");
  }
};

window.deleteBooking = async (id) => {
  const b = state.bookings?.[id];
  if (!b) return;
  const depositAmt = Number(b.deposit || 0);
  const depositPaid = b.depositStatus === "paid" && depositAmt > 0;

  let refundDeposit = false;
  if (depositPaid) {
    refundDeposit = confirm(
      `Booking P.${b.roomNumber} (${b.guestName}) đã thu cọc ${fmtMoney(depositAmt)}.\n` +
      `Bấm OK để lập Phiếu Chi hoàn cọc khi hủy, hoặc Cancel để hủy mà giữ nguyên phiếu thu cọc.`
    );
    if (!refundDeposit && !confirm("Xác nhận hủy đặt phòng này và giữ nguyên phiếu thu cọc?")) return;
  } else if (!confirm("Hủy đặt phòng này?")) {
    return;
  }

  const now = Date.now();
  const updates = {
    [`pms/bookings/${id}/status`]: "cancelled",
    [`pms/bookings/${id}/cancelledAt`]: now
  };

  if (refundDeposit) {
    const pcRef = await push(ref(db, "pms/cashflow"), {
      code: "PC" + String(now).slice(-6),
      type: "out",
      category: "Hoàn đặt cọc",
      amount: depositAmt,
      method: b.depositMethod || "Chuyển khoản",
      person: b.guestName || "",
      note: `Hoàn cọc hủy booking P.${b.roomNumber} (${id.slice(-5).toUpperCase()})`,
      createdAt: now,
      bookingId: id,
      ...getActorMeta()
    });
    updates[`pms/bookings/${id}/refundCashflowId`] = pcRef.key || "";
  }

  await update(ref(db), updates);
  showToast(refundDeposit ? "Đã hủy đặt phòng & lập Phiếu Chi hoàn cọc" : "Đã hủy đặt phòng");
};

window.hardDeleteBooking = async (bookingId) => {
  const b = state.bookings?.[bookingId];
  if (!b) return;
  if (!isElevatedRole() && !isOwnedByCurrentUser(b)) {
    return showToast("Bạn không có quyền xóa vĩnh viễn booking này", "warning");
  }

  const hasLinkedCashflow = Boolean(b.depositCashflowId || b.refundCashflowId);
  const msg =
    `Xóa vĩnh viễn booking của "${b.guestName || "Khách"}" (P.${b.roomNumber || "?"}, ${b.checkInDate || ""} → ${b.checkOutDate || ""})?\n` +
    `Hành động này không thể hoàn tác.`;
  if (!confirm(msg)) return;

  let cleanupCashflow = false;
  if (hasLinkedCashflow && isElevatedRole()) {
    cleanupCashflow = confirm(
      "Booking này có phiếu thu/chi cọc liên kết trong Sổ quỹ.\n" +
      "Bấm OK để xóa luôn phiếu thu/chi đó, hoặc Cancel để giữ nguyên Sổ quỹ."
    );
  }

  const updates = { [`pms/bookings/${bookingId}`]: null };
  if (cleanupCashflow) {
    if (b.depositCashflowId) updates[`pms/cashflow/${b.depositCashflowId}`] = null;
    if (b.refundCashflowId) updates[`pms/cashflow/${b.refundCashflowId}`] = null;
  }

  try {
    await update(ref(db), updates);
    showToast(cleanupCashflow ? "Đã xóa booking & phiếu cọc liên kết" : "Đã xóa vĩnh viễn booking");
  } catch (err) {
    showToast("Lỗi xóa booking: " + err.message, "error");
  }
};

// 4. SERVICES & MINIBAR EXCEL
function renderServices() {
  const tbody = document.getElementById("services-table-body");
  if (!tbody) return;
  const entries = Object.entries(state.services);
  if (!entries.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400">Chưa có dịch vụ nào</td></tr>`;
    return;
  }
  tbody.innerHTML = entries.map(([id, s]) => {
    const hasStock = s.stock !== undefined && s.stock !== null && s.stock !== "";
    const stockNum = hasStock ? Number(s.stock) : 0;
    const minStock = Number(s.minStock ?? 5);
    const isLow = hasStock && stockNum <= minStock;
    return `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-2.5 font-medium">${escapeHtml(s.name)}</td>
        <td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs bg-slate-100">${escapeHtml(s.category || "Minibar")}</span></td>
        <td class="px-4 py-2.5 text-slate-600">${escapeHtml(s.unit || "Lon/Chai")}</td>
        <td class="px-4 py-2.5 text-right font-semibold text-emerald-700 tabular-nums">${fmtMoney(s.price)}</td>
        <td class="px-4 py-2.5 text-right font-bold tabular-nums ${isLow ? "text-rose-600" : "text-slate-700"}">${hasStock ? stockNum : "0"}</td>
        <td class="px-4 py-2.5 text-right space-x-3 whitespace-nowrap">
          <button onclick="openServiceModal('${escapeHtml(id)}')" class="text-blue-600 hover:underline text-xs font-medium">
            <i class="fa-solid fa-pen-to-square mr-0.5"></i> Sửa
          </button>
          <button onclick="deleteService('${escapeHtml(id)}')" class="text-rose-500 hover:underline text-xs font-medium">
            <i class="fa-solid fa-trash mr-0.5"></i> Xóa
          </button>
        </td>
      </tr>
    `;
  }).join("");
}

window.openServiceModal = (serviceId = null) => {
  const existing = serviceId ? state.services[serviceId] : null;
  const isEdit = Boolean(existing);
  const categories = ["Minibar", "Giặt ủi", "Đưa đón", "Khác"];
  const currentCat = existing?.category || "Minibar";

  openModal(isEdit ? `Sửa dịch vụ: ${existing.name}` : "Thêm dịch vụ mới", `
    <form onsubmit="submitService(event, ${isEdit ? `'${escapeHtml(serviceId)}'` : "null"})" class="space-y-3 text-sm">
      <div>
        <label class="block text-slate-600 mb-1">Tên dịch vụ *</label>
        <input name="name" required value="${existing ? escapeHtml(existing.name) : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Danh mục</label>
          <select name="category" class="w-full px-3 py-2 border border-slate-200 rounded-xl">
            ${categories.map((c) => `<option value="${c}" ${c === currentCat ? "selected" : ""}>${c}</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Đơn vị tính</label>
          <input name="unit" value="${existing ? escapeHtml(existing.unit || "Lon/Chai") : "Lon/Chai"}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="grid grid-cols-3 gap-2">
        <div>
          <label class="block text-slate-600 mb-1 text-xs">Đơn giá (đ) *</label>
          <input name="price" type="number" min="0" required value="${existing ? Number(existing.price || 0) : ""}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1 text-xs">${isEdit ? "Tồn kho" : "Tồn đầu"}</label>
          <input name="stock" type="number" min="0" value="${existing ? Number(existing.stock ?? 0) : 0}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1 text-xs">Ngưỡng cảnh báo</label>
          <input name="minStock" type="number" min="0" value="${existing ? Number(existing.minStock ?? 5) : 5}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="pt-3 flex justify-end gap-2">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">
          ${isEdit ? "Lưu thay đổi" : "Thêm dịch vụ"}
        </button>
      </div>
    </form>
  `);
};

window.submitService = async (e, serviceId = null) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const name = String(fd.get("name") || "").trim();
  const category = String(fd.get("category") || "Minibar").trim();
  const unit = String(fd.get("unit") || "Lon/Chai").trim();
  const price = Number(fd.get("price") || 0);
  const stock = Number(fd.get("stock") || 0);
  const minStock = Number(fd.get("minStock") ?? 5);
  const now = Date.now();
  const actor = getActorMeta();

  try {
    if (serviceId && state.services[serviceId]) {
      const oldStock = Number(state.services[serviceId].stock ?? 0);
      await update(ref(db, `pms/services/${serviceId}`), { name, category, unit, price, stock, minStock });
      if (stock !== oldStock) {
        await push(ref(db, "pms/inventoryLogs"), {
          type: "adjust",
          serviceId,
          serviceName: name,
          qtyChange: stock - oldStock,
          afterStock: stock,
          note: "Điều chỉnh khi sửa dịch vụ",
          createdAt: now,
          ...actor
        });
      }
      closeModal();
      showToast(`Đã cập nhật dịch vụ "${name}"`);
    } else {
      const newRef = await push(ref(db, "pms/services"), { name, category, unit, price, stock, minStock });
      if (stock > 0) {
        await push(ref(db, "pms/inventoryLogs"), {
          type: "in",
          serviceId: newRef.key,
          serviceName: name,
          qtyChange: stock,
          afterStock: stock,
          note: "Tồn đầu khi tạo dịch vụ",
          createdAt: now,
          ...actor
        });
      }
      closeModal();
      showToast("Đã thêm dịch vụ");
    }
  } catch (err) {
    showToast("Lỗi lưu dịch vụ: " + err.message, "error");
  }
};

window.deleteService = async (id) => {
  if (!confirm("Xóa dịch vụ này?")) return;
  await remove(ref(db, `pms/services/${id}`));
  showToast("Đã xóa dịch vụ");
};

window.downloadMinibarTemplate = () => {
  if (typeof XLSX === "undefined") return showToast("Chưa tải được thư viện Excel (XLSX)", "error");
  const rows = [
    { "Tên dịch vụ": "Nước suối Aquafina", "Danh mục": "Minibar", "Đơn vị": "Chai", "Đơn giá": 15000, "Tồn kho": 50, "Ngưỡng cảnh báo": 10 },
    { "Tên dịch vụ": "Coca-Cola", "Danh mục": "Minibar", "Đơn vị": "Lon", "Đơn giá": 25000, "Tồn kho": 36, "Ngưỡng cảnh báo": 8 },
    { "Tên dịch vụ": "Bia Tiger", "Danh mục": "Minibar", "Đơn vị": "Lon", "Đơn giá": 35000, "Tồn kho": 24, "Ngưỡng cảnh báo": 6 },
    { "Tên dịch vụ": "Mì ly Hảo Hảo", "Danh mục": "Minibar", "Đơn vị": "Ly", "Đơn giá": 25000, "Tồn kho": 30, "Ngưỡng cảnh báo": 8 },
    { "Tên dịch vụ": "Giặt ủi nhanh", "Danh mục": "Giặt ủi", "Đơn vị": "Kg", "Đơn giá": 45000, "Tồn kho": 0, "Ngưỡng cảnh báo": 0 }
  ];
  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [{ wch: 26 }, { wch: 16 }, { wch: 12 }, { wch: 14 }, { wch: 12 }, { wch: 16 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Minibar_Mau");
  XLSX.writeFile(wb, "mau-thuc-don-minibar.xlsx");
  showToast("Đã tải file mẫu mau-thuc-don-minibar.xlsx");
};

function normalizeHeaderKey(k) {
  return String(k || "")
    .trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

window.handleMinibarExcelUpload = async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  if (typeof XLSX === "undefined") return showToast("Chưa tải được thư viện Excel (XLSX)", "error");

  try {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: "array" });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json(firstSheet, { defval: "" });

    const parsed = rawRows
      .map((row) => {
        const mapped = {};
        for (const [k, v] of Object.entries(row)) mapped[normalizeHeaderKey(k)] = v;
        const name = String(mapped.tendichvu || mapped.tenmon || mapped.name || mapped.dichvu || "").trim();
        const category = String(mapped.danhmuc || mapped.category || mapped.nhom || "Minibar").trim() || "Minibar";
        const unit = String(mapped.donvi || mapped.unit || mapped.dvt || "Lon/Chai").trim() || "Lon/Chai";
        const price = Number(String(mapped.dongia || mapped.gia || mapped.price || "0").replace(/[^\d.-]/g, "") || 0);
        const stock = Number(String(mapped.tonkho || mapped.stock || mapped.soluong || "0").replace(/[^\d.-]/g, "") || 0);
        const minStock = Number(String(mapped.nguongcanhbao || mapped.minstock || "5").replace(/[^\d.-]/g, "") || 5);
        return name ? { name, category, unit, price, stock, minStock } : null;
      })
      .filter(Boolean);

    if (!parsed.length) return showToast("Không tìm thấy dòng hợp lệ", "warning");

    openModal(`Xem trước nhập Excel (${parsed.length} món)`, `
      <div class="space-y-3 text-sm">
        <div class="max-h-60 overflow-y-auto border border-slate-200 rounded-xl">
          <table class="w-full text-xs text-left">
            <thead class="bg-slate-50 sticky top-0">
              <tr>
                <th class="px-3 py-2">Tên dịch vụ</th>
                <th class="px-3 py-2">Danh mục</th>
                <th class="px-3 py-2 text-right">Đơn giá</th>
                <th class="px-3 py-2 text-right">Tồn</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${parsed.map((x) => `
                <tr>
                  <td class="px-3 py-2 font-medium">${escapeHtml(x.name)}</td>
                  <td class="px-3 py-2">${escapeHtml(x.category)}</td>
                  <td class="px-3 py-2 text-right tabular-nums">${fmtMoney(x.price)}</td>
                  <td class="px-3 py-2 text-right font-semibold tabular-nums">${Number(x.stock)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
        <label class="flex items-center gap-2 text-xs text-slate-600">
          <input id="excel-replace-all" type="checkbox" class="rounded border-slate-300" />
          Xóa toàn bộ thực đơn cũ trước khi nhập
        </label>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button>
          <button type="button" id="btn-confirm-excel-import" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Lưu lên Firebase</button>
        </div>
      </div>
    `);

    document.getElementById("btn-confirm-excel-import").onclick = async () => {
      const replaceAll = document.getElementById("excel-replace-all")?.checked;
      const payload = {};
      parsed.forEach((item, idx) => { payload[`S${Date.now()}_${idx}`] = item; });
      if (replaceAll) await set(ref(db, "pms/services"), payload);
      else await update(ref(db, "pms/services"), payload);
      closeModal();
      showToast(`Đã nhập ${parsed.length} món từ Excel`);
    };
  } catch (err) {
    showToast("Lỗi đọc file Excel: " + err.message, "error");
  }
};

// 5. GUESTS
window.renderGuests = () => {
  const tbody = document.getElementById("guests-table-body");
  if (!tbody) return;
  const q = (document.getElementById("guest-search")?.value || "").toLowerCase();
  const map = {};
  getScopedInvoicesList().forEach((inv) => {
    const key = (inv.phone || inv.guestName || "").toLowerCase();
    if (!key) return;
    if (!map[key]) map[key] = { name: inv.guestName, phone: inv.phone || "-", cccd: inv.cccd || "-", visits: 0, spent: 0 };
    map[key].visits += 1;
    map[key].spent += Number(inv.total || 0);
  });

  const list = Object.values(map).filter((g) =>
    g.name.toLowerCase().includes(q) || g.phone.toLowerCase().includes(q) || g.cccd.toLowerCase().includes(q)
  );

  tbody.innerHTML = list.length
    ? list.map((g) => `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-2.5 font-medium">${escapeHtml(g.name)}</td>
        <td class="px-4 py-2.5">${escapeHtml(g.phone)}</td>
        <td class="px-4 py-2.5 font-mono text-xs">${escapeHtml(g.cccd)}</td>
        <td class="px-4 py-2.5 text-center"><span class="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold tabular-nums">${g.visits}</span></td>
        <td class="px-4 py-2.5 text-right font-semibold text-emerald-700 tabular-nums">${fmtMoney(g.spent)}</td>
      </tr>
    `).join("")
    : `<tr><td colspan="5" class="px-4 py-8 text-center text-slate-400">Chưa có dữ liệu khách hàng</td></tr>`;
};

// 6. REPORTS
function renderReports() {
  const tbody = document.getElementById("invoices-table-body");
  if (!tbody) return;
  const elevated = isElevatedRole();
  const list = getScopedInvoicesList().sort((a, b) => (b.checkoutAt || 0) - (a.checkoutAt || 0));
  const totalRev = list.reduce((s, i) => s + Number(i.total || 0), 0);
  const sumEl = document.getElementById("report-summary");
  if (sumEl) {
    sumEl.textContent = elevated
      ? `Tổng cộng: ${list.length} hóa đơn | ${fmtMoney(totalRev)}`
      : `Của bạn: ${list.length} hóa đơn | ${fmtMoney(totalRev)} (chỉ hiển thị dữ liệu do bạn tạo)`;
  }

  tbody.innerHTML = list.length
    ? list.map((i) => `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-2.5 font-mono text-xs font-semibold">${escapeHtml(i.code || "-")}</td>
        <td class="px-4 py-2.5 font-semibold">P.${escapeHtml(i.roomNumber)}</td>
        <td class="px-4 py-2.5">
          <p>${escapeHtml(i.guestName)}</p>
          ${elevated && i.createdByName ? `<p class="text-[11px] text-slate-400">NV: ${escapeHtml(i.createdByName)}</p>` : ""}
        </td>
        <td class="px-4 py-2.5 text-xs">${escapeHtml(i.payMethod || "Tiền mặt")}</td>
        <td class="px-4 py-2.5 text-right tabular-nums">${fmtMoney(i.roomTotal)}</td>
        <td class="px-4 py-2.5 text-right tabular-nums">${fmtMoney(i.serviceTotal)}</td>
        <td class="px-4 py-2.5 text-right font-bold text-emerald-700 tabular-nums">${fmtMoney(i.total)}</td>
        <td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(i.checkoutAt)}</td>
        <td class="px-4 py-2.5 text-right">
          <button onclick='printInvoiceByCode("${escapeHtml(i.code)}")' class="text-slate-600 hover:text-emerald-600"><i class="fa-solid fa-print"></i></button>
        </td>
      </tr>
    `).join("")
    : `<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">${elevated ? "Chưa có hóa đơn" : "Chưa có hóa đơn nào do bạn tạo"}</td></tr>`;
}

window.printInvoiceByCode = (code) => {
  const inv = getScopedInvoicesList().find((x) => x.code === code);
  if (!inv || !canMutateFinanceRecord(inv)) return showToast("Không tìm thấy hóa đơn hoặc bạn không có quyền xem", "warning");
  printInvoiceObj(inv);
};

function printInvoiceObj(inv) {
  const area = document.getElementById("print-area");
  if (!area) return;
  const srvRows = (inv.services || []).map((s) =>
    `<div class="flex justify-between text-xs py-0.5"><span>${escapeHtml(s.name)} x${Number(s.qty)}</span><span>${fmtMoney(s.price * s.qty)}</span></div>`
  ).join("");
  area.innerHTML = `
    <div class="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
      <h2 class="text-lg font-bold uppercase">${escapeHtml(state.settings.hotelName)}</h2>
      <p class="text-xs">${escapeHtml(state.settings.address)}</p>
      <p class="text-xs">Hotline: ${escapeHtml(state.settings.phone)}</p>
      <h3 class="font-bold mt-2">HÓA ĐƠN THANH TOÁN</h3>
      <p class="text-xs">Mã: ${escapeHtml(inv.code)} | Phòng: P.${escapeHtml(inv.roomNumber)}</p>
    </div>
    <div class="text-xs space-y-1 mb-3">
      <p><b>Khách hàng:</b> ${escapeHtml(inv.guestName)}</p>
      <p><b>Nhận phòng:</b> ${fmtTime(inv.checkInAt)}</p>
      <p><b>Trả phòng:</b> ${fmtTime(inv.checkoutAt)}</p>
      <p><b>Thanh toán:</b> ${escapeHtml(inv.payMethod)}</p>
      ${inv.createdByName ? `<p><b>Thu ngân:</b> ${escapeHtml(inv.createdByName)}</p>` : ""}
    </div>
    <div class="border-t border-b border-dashed border-slate-400 py-2 space-y-1">
      <div class="flex justify-between"><span>Tiền phòng:</span><span>${fmtMoney(inv.roomTotal)}</span></div>
      ${srvRows}
      <div class="flex justify-between text-xs text-slate-600"><span>Tổng dịch vụ:</span><span>${fmtMoney(inv.serviceTotal)}</span></div>
      ${inv.deposit ? `<div class="flex justify-between text-xs text-slate-600"><span>Đã đặt cọc:</span><span>-${fmtMoney(inv.deposit)}</span></div>` : ""}
    </div>
    <div class="flex justify-between font-bold text-base py-3">
      <span>TỔNG CỘNG:</span><span>${fmtMoney(inv.total)}</span>
    </div>
    <p class="text-center text-xs italic mt-4">Cảm ơn quý khách và hẹn gặp lại!</p>
  `;
  setTimeout(() => window.print(), 200);
}

window.exportInvoicesCSV = () => {
  const list = getScopedInvoicesList();
  if (!list.length) return showToast("Không có dữ liệu để xuất", "warning");
  const rows = [["MaHD", "Phong", "KhachHang", "SDT", "ThanhToan", "TienPhong", "DichVu", "TongCong", "NgayTra", "NguoiTao"]];
  list.forEach((i) => rows.push([i.code, i.roomNumber, i.guestName, i.phone, i.payMethod, i.roomTotal, i.serviceTotal, i.total, fmtTime(i.checkoutAt), i.createdByName || ""]));
  const csv = "\uFEFF" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bao-cao-khach-san-${toISODate(new Date())}.csv`;
  a.click();
};

// 7. SỔ QUỸ THU - CHI
function getFilteredCashflow() {
  const typeFilter = document.getElementById("cf-filter-type")?.value || "all";
  const fromVal = document.getElementById("cf-filter-from")?.value || "";
  const toVal = document.getElementById("cf-filter-to")?.value || "";
  const fromTs = fromVal ? new Date(fromVal + "T00:00:00").getTime() : 0;
  const toTs = toVal ? new Date(toVal + "T23:59:59").getTime() : Infinity;

  return getScopedCashflowEntries()
    .filter(([, item]) => {
      if (typeFilter !== "all" && item.type !== typeFilter) return false;
      const t = Number(item.createdAt || 0);
      return t >= fromTs && t <= toTs;
    })
    .sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0));
}

window.setCashflowPreset = (preset) => {
  const now = new Date();
  const f = document.getElementById("cf-filter-from");
  const t = document.getElementById("cf-filter-to");
  if (!f || !t) return;
  if (preset === "today") {
    const d = toISODate(now);
    f.value = d;
    t.value = d;
  } else if (preset === "month") {
    const first = toISODate(new Date(now.getFullYear(), now.getMonth(), 1));
    const last = toISODate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    f.value = first;
    t.value = last;
  }
  renderCashflow();
};

window.resetCashflowFilter = () => {
  const t = document.getElementById("cf-filter-type");
  const f = document.getElementById("cf-filter-from");
  const to = document.getElementById("cf-filter-to");
  if (t) t.value = "all";
  if (f) f.value = "";
  if (to) to.value = "";
  renderCashflow();
};

window.renderCashflow = () => {
  const tbody = document.getElementById("cashflow-table-body");
  if (!tbody) return;

  const elevated = isElevatedRole();
  const entries = getFilteredCashflow();
  let totalIn = 0, countIn = 0, totalOut = 0, countOut = 0;

  entries.forEach(([, item]) => {
    const amt = Number(item.amount || 0);
    if (item.type === "in") { totalIn += amt; countIn++; }
    else { totalOut += amt; countOut++; }
  });

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt("cf-total-in", fmtMoney(totalIn));
  setTxt("cf-count-in", `${countIn} phiếu thu`);
  setTxt("cf-total-out", fmtMoney(totalOut));
  setTxt("cf-count-out", `${countOut} phiếu chi`);
  setTxt("cf-balance", fmtMoney(totalIn - totalOut));

  if (!entries.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">${elevated ? "Chưa có phiếu thu / chi nào" : "Chưa có phiếu thu / chi nào do bạn tạo"}</td></tr>`;
    return;
  }

  tbody.innerHTML = entries.map(([id, item]) => {
    const isIn = item.type === "in";
    return `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-2.5 font-mono text-xs font-semibold">${escapeHtml(item.code || "-")}</td>
        <td class="px-4 py-2.5">
          <span class="px-2 py-0.5 rounded-full text-xs font-medium ${isIn ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}">
            ${isIn ? "Phiếu Thu" : "Phiếu Chi"}
          </span>
        </td>
        <td class="px-4 py-2.5">
          <p class="font-medium text-slate-800">${escapeHtml(item.category || "-")}</p>
          ${item.note ? `<p class="text-xs text-slate-500">${escapeHtml(item.note)}</p>` : ""}
          ${elevated && item.createdByName ? `<p class="text-[11px] text-slate-400">Tạo bởi: ${escapeHtml(item.createdByName)}</p>` : ""}
        </td>
        <td class="px-4 py-2.5 text-slate-600">${escapeHtml(item.person || "-")}</td>
        <td class="px-4 py-2.5 text-xs">${escapeHtml(item.method || "Tiền mặt")}</td>
        <td class="px-4 py-2.5 text-right font-bold tabular-nums ${isIn ? "text-emerald-700" : "text-rose-600"}">
          ${isIn ? "+" : "-"}${fmtMoney(item.amount)}
        </td>
        <td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(item.createdAt)}</td>
        <td class="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
          <button onclick="printCashflow('${escapeHtml(id)}')" class="text-slate-600 hover:text-emerald-600" title="In phiếu"><i class="fa-solid fa-print"></i></button>
          <button onclick="deleteCashflow('${escapeHtml(id)}')" class="text-rose-500 hover:text-rose-700" title="Xóa phiếu"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>
    `;
  }).join("");
};

window.openCashflowModal = (type = "in") => {
  if (type === "out" && !canAccessTab("cashflow")) {
    return showToast("Bạn không có quyền tạo phiếu chi", "warning");
  }
  const isIn = type === "in";
  const categories = isIn
    ? ["Thu tiền phòng", "Thu đặt cọc", "Thu dịch vụ khác", "Thu khác"]
    : ["Nhập hàng Minibar", "Hoàn đặt cọc", "Tiền điện / nước / mạng", "Lương nhân viên", "Sửa chữa / bảo trì", "Vật tư buồng phòng", "Trả nợ nhà cung cấp", "Chi khác"];

  openModal(isIn ? "Tạo Phiếu Thu mới" : "Tạo Phiếu Chi mới", `
    <form onsubmit="submitCashflow(event, '${type}')" class="space-y-3 text-sm">
      <div>
        <label class="block text-slate-600 mb-1">Hạng mục *</label>
        <select name="category" class="w-full px-3 py-2 border border-slate-200 rounded-xl">
          ${categories.map((c) => `<option value="${c}">${c}</option>`).join("")}
        </select>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Số tiền (đ) *</label>
          <input name="amount" type="number" min="1000" required placeholder="100000" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Hình thức</label>
          <select name="method" class="w-full px-3 py-2 border border-slate-200 rounded-xl">
            <option value="Tiền mặt">Tiền mặt</option>
            <option value="Chuyển khoản">Chuyển khoản</option>
            <option value="Thẻ POS">Thẻ POS</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-slate-600 mb-1">${isIn ? "Người nộp tiền" : "Người nhận tiền"}</label>
        <input name="person" placeholder="VD: Anh Nam / Nhà cung cấp" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
      </div>
      <div>
        <label class="block text-slate-600 mb-1">Ghi chú chi tiết</label>
        <textarea name="note" rows="2" placeholder="Nội dung thu / chi..." class="w-full px-3 py-2 border border-slate-200 rounded-xl"></textarea>
      </div>
      <div class="pt-3 flex justify-end gap-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 text-slate-700 rounded-xl">Hủy</button>
        <button type="submit" class="px-5 py-2 ${isIn ? "bg-[#059669] hover:bg-emerald-700" : "bg-rose-600 hover:bg-rose-700"} text-white rounded-xl font-semibold">
          Lưu ${isIn ? "Phiếu Thu" : "Phiếu Chi"}
        </button>
      </div>
    </form>
  `);
};

window.submitCashflow = async (e, type) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const isIn = type === "in";
  const code = (isIn ? "PT" : "PC") + Date.now().toString().slice(-6);

  try {
    await push(ref(db, "pms/cashflow"), {
      code,
      type,
      category: String(fd.get("category") || "").trim(),
      amount: Number(fd.get("amount") || 0),
      method: fd.get("method") || "Tiền mặt",
      person: String(fd.get("person") || "").trim(),
      note: String(fd.get("note") || "").trim(),
      createdAt: Date.now(),
      ...getActorMeta()
    });
    closeModal();
    showToast(`Đã tạo ${isIn ? "phiếu thu" : "phiếu chi"} ${code}`);
  } catch (err) {
    showToast("Lỗi lưu phiếu: " + err.message, "error");
  }
};

window.deleteCashflow = async (id) => {
  const item = state.cashflow[id];
  if (!item || !canMutateFinanceRecord(item)) {
    return showToast("Bạn không có quyền xóa phiếu này", "warning");
  }
  if (!confirm("Xóa phiếu thu/chi này?")) return;
  try {
    await remove(ref(db, `pms/cashflow/${id}`));
    showToast("Đã xóa phiếu");
  } catch (err) {
    showToast("Lỗi xóa phiếu: " + err.message, "error");
  }
};

window.printCashflow = (id) => {
  const item = state.cashflow[id];
  if (!item || !canMutateFinanceRecord(item)) {
    return showToast("Bạn không có quyền in phiếu này", "warning");
  }
  const isIn = item.type === "in";
  const area = document.getElementById("print-area");
  if (!area) return;
  area.innerHTML = `
    <div class="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
      <h2 class="text-lg font-bold uppercase">${escapeHtml(state.settings.hotelName)}</h2>
      <p class="text-xs">${escapeHtml(state.settings.address)}</p>
      <h3 class="font-bold mt-2">${isIn ? "PHIẾU THU" : "PHIẾU CHI"}</h3>
      <p class="text-xs">Mã phiếu: ${escapeHtml(item.code || "-")} | Ngày: ${fmtTime(item.createdAt)}</p>
    </div>
    <div class="text-xs space-y-1.5 mb-3">
      <p><b>${isIn ? "Người nộp" : "Người nhận"}:</b> ${escapeHtml(item.person || "-")}</p>
      <p><b>Hạng mục:</b> ${escapeHtml(item.category || "-")}</p>
      <p><b>Nội dung:</b> ${escapeHtml(item.note || "-")}</p>
      <p><b>Hình thức:</b> ${escapeHtml(item.method || "Tiền mặt")}</p>
      ${item.createdByName ? `<p><b>Người lập:</b> ${escapeHtml(item.createdByName)}</p>` : ""}
    </div>
    <div class="flex justify-between font-bold text-base border-t border-dashed border-slate-400 py-3">
      <span>SỐ TIỀN:</span><span>${fmtMoney(item.amount)}</span>
    </div>
    <div class="grid grid-cols-2 text-center text-xs mt-6">
      <div><p class="font-semibold">Người lập phiếu</p><p class="text-slate-400 mt-10">(Ký tên)</p></div>
      <div><p class="font-semibold">${isIn ? "Người nộp tiền" : "Người nhận tiền"}</p><p class="text-slate-400 mt-10">(Ký tên)</p></div>
    </div>
  `;
  setTimeout(() => window.print(), 200);
};

window.exportCashflowCSV = () => {
  const entries = getFilteredCashflow();
  if (!entries.length) return showToast("Không có dữ liệu để xuất", "warning");
  const rows = [["MaPhieu", "Loai", "HangMuc", "GhiChu", "NguoiNopNhan", "HinhThuc", "SoTien", "ThoiGian", "NguoiTao"]];
  entries.forEach(([, i]) => {
    rows.push([i.code, i.type === "in" ? "Thu" : "Chi", i.category, i.note || "", i.person || "", i.method || "Tiền mặt", i.amount, fmtTime(i.createdAt), i.createdByName || ""]);
  });
  const csv = "\uFEFF" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `so-quy-thu-chi-${toISODate(new Date())}.csv`;
  a.click();
};

// 8. QUẢN LÝ TỒN KHO, NHẬP KHO NHIỀU MÓN, NHÀ CUNG CẤP & CÔNG NỢ
function getDefaultImportPrice(srv) {
  const cost = Number(srv?.costPrice ?? 0);
  if (cost > 0) return cost;
  return Number(srv?.price ?? 0);
}

window.recalcInventoryBatchTotal = () => {
  const rows = Array.from(document.querySelectorAll("#inv-batch-rows tr[data-row-id]"));
  let total = 0;
  rows.forEach((tr) => {
    const qty = Math.max(0, Number(tr.querySelector(".inv-row-qty")?.value || 0));
    const unitPrice = Math.max(0, Number(tr.querySelector(".inv-row-price")?.value || 0));
    const lineTotal = Math.round(qty * unitPrice);
    total += lineTotal;
    const lineEl = tr.querySelector(".inv-row-total");
    if (lineEl) lineEl.textContent = fmtMoney(lineTotal);
  });
  const totalEl = document.getElementById("inv-batch-total");
  if (totalEl) totalEl.textContent = fmtMoney(total);
  return total;
};

window.onInventoryRowServiceChange = (rowId) => {
  const tr = document.querySelector(`#inv-batch-rows tr[data-row-id="${rowId}"]`);
  if (!tr) return;
  const srvId = tr.querySelector(".inv-row-service")?.value || "";
  const srv = state.services?.[srvId];
  const priceInput = tr.querySelector(".inv-row-price");
  if (srv && priceInput) priceInput.value = getDefaultImportPrice(srv);
  window.recalcInventoryBatchTotal();
};

function updateInventoryBatchRemoveButtons() {
  const rows = Array.from(document.querySelectorAll("#inv-batch-rows tr[data-row-id]"));
  rows.forEach((tr) => {
    const btn = tr.querySelector("button[onclick^='removeInventoryBatchRow']");
    if (!btn) return;
    const disabled = rows.length <= 1;
    btn.disabled = disabled;
    btn.classList.toggle("opacity-30", disabled);
    btn.classList.toggle("cursor-not-allowed", disabled);
  });
}

window.addInventoryBatchRow = (presetId = "", presetQty = 10, presetPrice = null) => {
  const tbody = document.getElementById("inv-batch-rows");
  if (!tbody) return;
  const entries = Object.entries(state.services || {});
  if (!entries.length) return;
  const chosenId = presetId && state.services[presetId] ? presetId : entries[0][0];
  const chosenSrv = state.services[chosenId];
  const priceVal = presetPrice !== null ? Number(presetPrice) : getDefaultImportPrice(chosenSrv);
  const qtyVal = Number(presetQty || 1);
  const rowId = "r_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
  const opts = entries.map(([id, s]) =>
    `<option value="${escapeHtml(id)}" ${id === chosenId ? "selected" : ""}>${escapeHtml(s.name)} (Tồn: ${Number(s.stock ?? 0)})</option>`
  ).join("");
  const tr = document.createElement("tr");
  tr.dataset.rowId = rowId;
  tr.className = "border-t border-slate-100 align-middle";
  tr.innerHTML = `
    <td class="p-2"><select class="inv-row-service w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white text-xs" onchange="onInventoryRowServiceChange('${rowId}')">${opts}</select></td>
    <td class="p-2"><input type="number" min="1" required value="${qtyVal}" oninput="recalcInventoryBatchTotal()" class="inv-row-qty w-full px-2 py-2 border border-slate-200 rounded-lg text-xs text-right tabular-nums" /></td>
    <td class="p-2"><input type="number" min="0" step="500" required value="${priceVal}" oninput="recalcInventoryBatchTotal()" class="inv-row-price w-full px-2.5 py-2 border border-slate-200 rounded-lg text-xs text-right tabular-nums" /></td>
    <td class="p-2 text-right font-semibold text-emerald-700 tabular-nums whitespace-nowrap inv-row-total">${fmtMoney(qtyVal * priceVal)}</td>
    <td class="p-2 text-center"><button type="button" onclick="removeInventoryBatchRow('${rowId}')" class="text-rose-500 hover:text-rose-700 p-1" title="Xóa dòng"><i class="fa-solid fa-trash"></i></button></td>
  `;
  tbody.appendChild(tr);
  updateInventoryBatchRemoveButtons();
  window.recalcInventoryBatchTotal();
};

window.removeInventoryBatchRow = (rowId) => {
  document.querySelector(`#inv-batch-rows tr[data-row-id="${rowId}"]`)?.remove();
  updateInventoryBatchRemoveButtons();
  window.recalcInventoryBatchTotal();
};

window.toggleInventoryPaymentUI = (prefix = "inv") => {
  const method = document.getElementById(`${prefix}-pay-method`)?.value || "Tiền mặt";
  const hint = document.getElementById(`${prefix}-pay-hint`);
  const wrap = document.getElementById(`${prefix}-auto-cashflow-wrap`);
  const req = document.getElementById(`${prefix}-sup-req`);
  const supSelect = document.getElementById(`${prefix}-supplier-select`);
  if (method === "Công nợ") {
    if (hint) hint.textContent = "Ghi nợ toàn bộ Tổng tiền nhập vào Công nợ NCC (không tạo Phiếu Chi).";
    if (wrap) wrap.classList.add("hidden");
    if (req) { req.textContent = "*"; req.className = "text-rose-600 font-semibold"; }
    if (supSelect) supSelect.required = true;
  } else {
    const label = method === "Chuyển khoản" ? "chuyển khoản" : "tiền mặt";
    if (hint) hint.textContent = `Thanh toán đủ ${label} cho phiếu nhập kho.`;
    if (wrap) wrap.classList.remove("hidden");
    if (req) { req.textContent = "(tùy chọn)"; req.className = "text-slate-400"; }
    if (supSelect) supSelect.required = false;
  }
};

window.switchInvSubTab = (sub) => {
  state.invSubTab = sub;
  document.querySelectorAll(".inv-subpanel").forEach((el) => el.classList.add("hidden"));
  document.getElementById(`inv-panel-${sub}`)?.classList.remove("hidden");
  document.querySelectorAll(".inv-subtab-btn").forEach((btn) => {
    btn.className = btn.dataset.invTab === sub
      ? "inv-subtab-btn px-3.5 py-2 rounded-xl bg-[#059669] text-white"
      : "inv-subtab-btn px-3.5 py-2 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200";
  });
  renderInventory();
};

window.renderInventory = () => {
  const tbody = document.getElementById("inventory-table-body");
  const logsBody = document.getElementById("inventory-logs-body");
  if (!tbody || !logsBody) return;
  const catFilter = document.getElementById("inv-filter-cat")?.value || "all";
  const onlyLow = document.getElementById("inv-filter-low")?.checked || false;
  const allEntries = Object.entries(state.services);
  let lowCount = 0, totalValue = 0;
  allEntries.forEach(([, s]) => {
    const st = Number(s.stock ?? 0);
    if (st <= Number(s.minStock ?? 5)) lowCount++;
    totalValue += st * Number(s.costPrice || s.price || 0);
  });
  const supList = Object.values(state.suppliers || {});
  const totalDebt = supList.reduce((sum, x) => sum + Number(x.debt || 0), 0);
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt("inv-total-items", allEntries.length);
  setTxt("inv-low-items", lowCount);
  setTxt("inv-total-value", fmtMoney(totalValue));
  setTxt("inv-total-debt", fmtMoney(totalDebt));
  setTxt("inv-supplier-count", `${supList.length} nhà cung cấp`);
  const filtered = allEntries.filter(([, s]) => {
    if (catFilter !== "all" && (s.category || "Minibar") !== catFilter) return false;
    if (onlyLow && Number(s.stock ?? 0) > Number(s.minStock ?? 5)) return false;
    return true;
  });
  tbody.innerHTML = filtered.length ? filtered.map(([id, s]) => {
    const stock = Number(s.stock ?? 0);
    const minStock = Number(s.minStock ?? 5);
    const isOut = stock <= 0, isLow = stock > 0 && stock <= minStock;
    const statusBadge = isOut ? `<span class="px-2 py-0.5 rounded-full text-xs font-medium bg-rose-100 text-rose-700">Hết hàng</span>` : isLow ? `<span class="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">Sắp hết</span>` : `<span class="px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">Đủ hàng</span>`;
    return `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 font-medium text-slate-800">${escapeHtml(s.name)}</td><td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs bg-slate-100">${escapeHtml(s.category || "Minibar")}</span></td><td class="px-4 py-2.5 text-slate-600">${escapeHtml(s.unit || "Lon/Chai")}</td><td class="px-4 py-2.5 text-right tabular-nums">${fmtMoney(s.price)}</td><td class="px-4 py-2.5 text-right font-bold tabular-nums ${isOut ? "text-rose-600" : isLow ? "text-amber-600" : "text-slate-800"}">${stock}</td><td class="px-4 py-2.5 text-center">${statusBadge}</td><td class="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap"><button onclick="openInventoryModal('in', '${escapeHtml(id)}')" class="px-2 py-1 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg text-xs font-semibold">+ Nhập</button><button onclick="openInventoryModal('adjust', '${escapeHtml(id)}')" class="px-2 py-1 bg-slate-100 text-slate-700 hover:bg-slate-200 rounded-lg text-xs font-medium">Kiểm kê</button></td></tr>`;
  }).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">Không có mặt hàng nào phù hợp</td></tr>`;
  const logs = Object.entries(state.inventoryLogs || {}).sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0)).slice(0, 50);
  logsBody.innerHTML = logs.length ? logs.map(([id, l]) => {
    const label = l.type === "in" ? "Nhập kho" : l.type === "out" ? "Xuất kho" : "Kiểm kê";
    const cls = l.type === "in" ? "bg-emerald-100 text-emerald-700" : l.type === "out" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-700";
    const change = Number(l.qtyChange || 0);
    return `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(l.createdAt)}</td><td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs font-medium ${cls}">${label}</span></td><td class="px-4 py-2.5 font-medium">${escapeHtml(l.serviceName || "-")}</td><td class="px-4 py-2.5 text-xs text-slate-600">${escapeHtml(l.supplierName || "-")}</td><td class="px-4 py-2.5 text-right font-bold tabular-nums ${change >= 0 ? "text-emerald-700" : "text-rose-600"}">${change > 0 ? "+" : ""}${change}</td><td class="px-4 py-2.5 text-right font-semibold tabular-nums">${Number(l.afterStock ?? 0)}</td><td class="px-4 py-2.5 text-xs text-slate-600">${escapeHtml(l.note || "-")}</td><td class="px-4 py-2.5 text-right space-x-2 whitespace-nowrap"><button onclick="openInventoryLogEditModal('${escapeHtml(id)}')" class="text-blue-600 hover:underline text-xs font-medium">Sửa</button><button onclick="deleteInventoryLog('${escapeHtml(id)}')" class="text-rose-500 hover:underline text-xs font-medium">Xóa</button></td></tr>`;
  }).join("") : `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">Chưa có lịch sử xuất nhập kho</td></tr>`;
  renderSuppliers();
  renderSupplierPayments();
};

window.renderSuppliers = () => {
  const tbody = document.getElementById("suppliers-table-body");
  if (!tbody) return;
  const q = (document.getElementById("supplier-search")?.value || "").toLowerCase();
  const onlyDebt = document.getElementById("supplier-filter-debt")?.checked || false;
  const entries = Object.entries(state.suppliers || {}).filter(([, s]) => (!onlyDebt || Number(s.debt || 0) > 0) && (!q || String(s.name || "").toLowerCase().includes(q) || String(s.phone || "").toLowerCase().includes(q))).sort((a, b) => Number(b[1].debt || 0) - Number(a[1].debt || 0));
  tbody.innerHTML = entries.length ? entries.map(([id, s]) => {
    const debt = Number(s.debt || 0);
    return `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 font-semibold text-slate-800">${escapeHtml(s.name)}</td><td class="px-4 py-2.5 text-slate-600">${escapeHtml(s.phone || "-")}</td><td class="px-4 py-2.5 text-xs text-slate-500">${escapeHtml(s.address || "")}</td><td class="px-4 py-2.5 text-right font-bold tabular-nums ${debt > 0 ? "text-amber-600" : "text-emerald-700"}">${fmtMoney(debt)}</td><td class="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">${debt > 0 ? `<button onclick="openPaySupplierModal('${escapeHtml(id)}')" class="px-2.5 py-1 bg-[#059669] text-white rounded-lg text-xs font-semibold">Trả nợ</button>` : ""}<button onclick="openSupplierModal('${escapeHtml(id)}')" class="text-blue-600 hover:underline text-xs font-medium">Sửa</button><button onclick="deleteSupplier('${escapeHtml(id)}')" class="text-rose-500 hover:underline text-xs font-medium">Xóa</button></td></tr>`;
  }).join("") : `<tr><td colspan="5" class="px-4 py-8 text-center text-slate-400">Chưa có nhà cung cấp nào</td></tr>`;
};

window.renderSupplierPayments = () => {
  const tbody = document.getElementById("supplier-payments-body");
  if (!tbody) return;
  const list = Object.values(state.supplierPayments || {}).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  tbody.innerHTML = list.length ? list.map((p) => `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(p.createdAt)}</td><td class="px-4 py-2.5 font-medium text-slate-800">${escapeHtml(p.supplierName || "-")}</td><td class="px-4 py-2.5 text-xs">${escapeHtml(p.method || "Tiền mặt")}</td><td class="px-4 py-2.5 text-right font-bold text-rose-600 tabular-nums">-${fmtMoney(p.amount)}</td><td class="px-4 py-2.5 text-right font-semibold tabular-nums">${fmtMoney(p.afterDebt)}</td><td class="px-4 py-2.5 text-xs text-slate-600">${escapeHtml(p.note || "-")}</td><td class="px-4 py-2.5 text-xs text-slate-500">${escapeHtml(p.createdByName || "-")}</td></tr>`).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">Chưa có lịch sử trả nợ nào</td></tr>`;
};

window.openSupplierModal = (supId = null) => {
  const ex = supId ? state.suppliers[supId] : null;
  openModal(ex ? `Sửa NCC: ${ex.name}` : "Thêm Nhà cung cấp mới", `<form onsubmit="submitSupplier(event, ${ex ? `'${escapeHtml(supId)}'` : "null"})" class="space-y-3 text-sm"><div><label class="block text-slate-600 mb-1">Tên nhà cung cấp *</label><input name="name" required value="${ex ? escapeHtml(ex.name) : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div class="grid grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">SĐT</label><input name="phone" value="${ex ? escapeHtml(ex.phone || "") : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Công nợ (đ)</label><input name="debt" type="number" min="0" value="${ex ? Number(ex.debt || 0) : 0}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div></div><div><label class="block text-slate-600 mb-1">Địa chỉ</label><input name="address" value="${ex ? escapeHtml(ex.address || "") : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Ghi chú</label><textarea name="note" rows="2" class="w-full px-3 py-2 border border-slate-200 rounded-xl">${ex ? escapeHtml(ex.note || "") : ""}</textarea></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Lưu</button></div></form>`);
};

window.submitSupplier = async (e, supId = null) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const data = { name: String(fd.get("name") || "").trim(), phone: String(fd.get("phone") || "").trim(), address: String(fd.get("address") || "").trim(), note: String(fd.get("note") || "").trim(), debt: Number(fd.get("debt") || 0) };
  if (supId) await update(ref(db, `pms/suppliers/${supId}`), data);
  else await push(ref(db, "pms/suppliers"), { ...data, createdAt: Date.now() });
  closeModal();
  showToast("Đã lưu nhà cung cấp");
};

window.deleteSupplier = async (id) => {
  if (!confirm("Xóa nhà cung cấp này?")) return;
  await remove(ref(db, `pms/suppliers/${id}`));
  showToast("Đã xóa nhà cung cấp");
};

window.openPaySupplierModal = (supId) => {
  const s = state.suppliers[supId];
  if (!s) return;
  const debt = Number(s.debt || 0);
  openModal(`Trả nợ NCC: ${s.name}`, `<form onsubmit="submitPaySupplier(event, '${escapeHtml(supId)}')" class="space-y-3 text-sm"><div class="bg-amber-50 border border-amber-200 rounded-xl p-3 flex justify-between"><span>Công nợ:</span><b>${fmtMoney(debt)}</b></div><div class="grid grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">Số tiền trả (đ) *</label><input name="amount" type="number" min="1000" max="${debt}" required value="${debt}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Hình thức</label><select name="method" class="w-full px-3 py-2 border border-slate-200 rounded-xl"><option value="Chuyển khoản">Chuyển khoản</option><option value="Tiền mặt">Tiền mặt</option></select></div></div><div><label class="block text-slate-600 mb-1">Ghi chú</label><input name="note" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><label class="flex items-center gap-2 text-xs text-slate-600"><input name="createCashflow" type="checkbox" checked class="rounded" />Tự động tạo Phiếu Chi</label><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Xác nhận</button></div></form>`);
};

window.submitPaySupplier = async (e, supId) => {
  e.preventDefault();
  const s = state.suppliers[supId];
  if (!s) return;
  const fd = new FormData(e.target);
  const amount = Number(fd.get("amount") || 0);
  const method = String(fd.get("method") || "Chuyển khoản");
  const note = String(fd.get("note") || "").trim();
  const afterDebt = Math.max(0, Number(s.debt || 0) - amount);
  const now = Date.now();
  const actor = getActorMeta();
  await update(ref(db, `pms/suppliers/${supId}`), { debt: afterDebt });
  await push(ref(db, "pms/supplierPayments"), { supplierId: supId, supplierName: s.name, amount, afterDebt, method, note: note || "Trả nợ nhà cung cấp", createdAt: now, ...actor });
  if (fd.get("createCashflow") === "on") {
    await push(ref(db, "pms/cashflow"), { code: "PC" + String(now).slice(-6), type: "out", category: "Trả nợ nhà cung cấp", amount, method, person: s.name, note: `Trả nợ NCC ${s.name}${note ? " - " + note : ""}`, createdAt: now, ...actor });
  }
  closeModal();
  showToast(`Đã trả ${fmtMoney(amount)} cho ${s.name}`);
};

window.exportSuppliersCSV = () => {
  const list = Object.values(state.suppliers || {});
  if (!list.length) return showToast("Không có dữ liệu NCC để xuất", "warning");
  const rows = [["TenNCC", "SDT", "DiaChi", "CongNo", "GhiChu"]];
  list.forEach((s) => rows.push([s.name, s.phone || "", s.address || "", Number(s.debt || 0), s.note || ""]));
  const csv = "\uFEFF" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `cong-no-ncc-${toISODate(new Date())}.csv`;
  a.click();
};

window.openInventoryModal = (mode = "in", presetId = "") => {
  const entries = Object.entries(state.services);
  if (!entries.length) return showToast("Chưa có mặt hàng nào trong Dịch vụ & Minibar", "warning");
  if (mode !== "in") {
    const opts = entries.map(([id, s]) => `<option value="${escapeHtml(id)}" ${id === presetId ? "selected" : ""}>${escapeHtml(s.name)} (Tồn: ${Number(s.stock ?? 0)})</option>`).join("");
    openModal(mode === "out" ? "Xuất hủy / Xuất nội bộ" : "Kiểm kê điều chỉnh tồn", `<form onsubmit="submitInventory(event, '${mode}')" class="space-y-3 text-sm"><div><label class="block text-slate-600 mb-1">Mặt hàng *</label><select name="serviceId" required class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white">${opts}</select></div><div class="grid grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">Số lượng *</label><input name="qty" type="number" min="0" required value="0" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Ngưỡng cảnh báo</label><input name="minStock" type="number" min="0" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div></div><div><label class="block text-slate-600 mb-1">Ghi chú</label><input name="note" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Xác nhận</button></div></form>`);
    return;
  }
  const supOpts = Object.entries(state.suppliers || {}).map(([id, s]) => `<option value="${escapeHtml(id)}">${escapeHtml(s.name)}</option>`).join("");
  openModal("Nhập kho nhiều mặt hàng", `<form onsubmit="submitInventory(event, 'in')" class="space-y-3 text-sm"><div class="grid grid-cols-1 sm:grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">NCC <span id="inv-sup-req" class="text-slate-400">(tùy chọn)</span></label><select id="inv-supplier-select" name="supplierId" class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white"><option value="">-- Không chọn --</option>${supOpts}</select></div><div><label class="block text-slate-600 mb-1">Thanh toán *</label><select id="inv-pay-method" name="payMethod" onchange="toggleInventoryPaymentUI('inv')" class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white"><option value="Tiền mặt">Tiền mặt</option><option value="Chuyển khoản">Chuyển khoản</option><option value="Công nợ">Công nợ</option></select></div></div><div class="border border-slate-200 rounded-xl overflow-hidden"><div class="bg-slate-50 px-3 py-2 flex justify-between border-b border-slate-200"><span class="text-xs font-bold text-slate-700 uppercase">Sản phẩm nhập</span><button type="button" onclick="addInventoryBatchRow()" class="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-xs font-semibold">+ Thêm dòng</button></div><div class="max-h-64 overflow-y-auto"><table class="w-full text-xs text-left"><thead class="bg-white text-slate-500 border-b border-slate-100"><tr><th class="px-2.5 py-2">Mặt hàng *</th><th class="px-2.5 py-2 w-20 text-right">SL *</th><th class="px-2.5 py-2 w-28 text-right">Đơn giá *</th><th class="px-2.5 py-2 w-28 text-right">Thành tiền</th><th class="px-2.5 py-2 w-10"></th></tr></thead><tbody id="inv-batch-rows"></tbody></table></div><div class="bg-slate-50 px-3 py-2.5 border-t border-slate-200 flex justify-between"><span class="text-xs text-slate-600">Tổng tiền:</span><span id="inv-batch-total" class="text-base font-bold text-emerald-700 tabular-nums">0 đ</span></div></div><p id="inv-pay-hint" class="text-[11px] text-slate-500"></p><label id="inv-auto-cashflow-wrap" class="flex items-center gap-2 text-xs text-slate-600"><input name="createCashflow" type="checkbox" checked class="rounded" />Tự động tạo Phiếu Chi</label><div><label class="block text-slate-600 mb-1">Ghi chú</label><input name="note" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Xác nhận nhập kho</button></div></form>`);
  window.addInventoryBatchRow(presetId, 10);
  toggleInventoryPaymentUI("inv");
};

window.submitInventory = async (e, mode) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const note = String(fd.get("note") || "").trim();
  const now = Date.now();
  const actor = getActorMeta();
  if (mode !== "in") {
    const serviceId = fd.get("serviceId");
    const srv = state.services[serviceId];
    if (!srv) return showToast("Không tìm thấy mặt hàng", "error");
    const qty = Number(fd.get("qty") || 0);
    const oldStock = Number(srv.stock ?? 0);
    const newStock = mode === "out" ? Math.max(0, oldStock - qty) : qty;
    const patch = { stock: newStock };
    if (String(fd.get("minStock") || "").trim() !== "") patch.minStock = Number(fd.get("minStock"));
    await update(ref(db, `pms/services/${serviceId}`), patch);
    await push(ref(db, "pms/inventoryLogs"), { type: mode, serviceId, serviceName: srv.name, qtyChange: newStock - oldStock, afterStock: newStock, note: note || (mode === "out" ? "Xuất hủy" : "Kiểm kê kho"), createdAt: now, ...actor });
    closeModal();
    return showToast(`Đã cập nhật tồn kho ${srv.name}: ${newStock}`);
  }
  const rowEls = Array.from(document.querySelectorAll("#inv-batch-rows tr[data-row-id]"));
  const items = [];
  for (const tr of rowEls) {
    const serviceId = tr.querySelector(".inv-row-service")?.value || "";
    const srv = state.services[serviceId];
    const qty = Math.max(0, Number(tr.querySelector(".inv-row-qty")?.value || 0));
    const unitPrice = Math.max(0, Number(tr.querySelector(".inv-row-price")?.value || 0));
    if (srv && qty > 0) items.push({ serviceId, srv, qty, unitPrice, lineTotal: Math.round(qty * unitPrice) });
  }
  if (!items.length) return showToast("Vui lòng chọn ít nhất 1 mặt hàng", "warning");
  const payMethod = String(fd.get("payMethod") || "Tiền mặt");
  const isDebt = payMethod === "Công nợ";
  const supplierId = String(fd.get("supplierId") || "");
  const supplier = supplierId ? state.suppliers?.[supplierId] : null;
  if (isDebt && !supplier) return showToast("Vui lòng chọn NCC khi nhập Công nợ", "error");
  const totalBatchCost = items.reduce((s, x) => s + x.lineTotal, 0);
  const updatesMap = {};
  const runningStock = new Map();
  for (const x of items) {
    const prev = runningStock.get(x.serviceId) ?? Number(x.srv.stock ?? 0);
    const next = prev + x.qty;
    runningStock.set(x.serviceId, next);
    updatesMap[`pms/services/${x.serviceId}/stock`] = next;
    if (x.lineTotal > 0) updatesMap[`pms/services/${x.serviceId}/costPrice`] = Math.round(x.lineTotal / x.qty);
  }
  if (supplier && isDebt) updatesMap[`pms/suppliers/${supplierId}/debt`] = Number(supplier.debt || 0) + totalBatchCost;
  let cashflowId = "";
  if (!isDebt && totalBatchCost > 0 && fd.get("createCashflow") === "on") {
    const cfRef = await push(ref(db, "pms/cashflow"), { code: "PC" + String(now).slice(-6), type: "out", category: "Nhập hàng Minibar", amount: totalBatchCost, method: payMethod, person: supplier ? supplier.name : "", note: `Nhập kho ${items.length} món${note ? " - " + note : ""}`, createdAt: now, ...actor });
    cashflowId = cfRef.key || "";
  }
  for (const x of items) {
    const logRef = push(ref(db, "pms/inventoryLogs"));
    updatesMap[`pms/inventoryLogs/${logRef.key}`] = { type: "in", serviceId: x.serviceId, serviceName: x.srv.name, supplierId: supplier ? supplierId : "", supplierName: supplier ? supplier.name : "", qtyChange: x.qty, unitPrice: x.unitPrice, afterStock: runningStock.get(x.serviceId), totalCost: x.lineTotal, paidAmount: isDebt ? 0 : x.lineTotal, payMethod, cashflowId, debtAdded: isDebt ? x.lineTotal : 0, note: note || `Nhập kho (${fmtMoney(x.unitPrice)}/đv)`, createdAt: now, ...actor };
  }
  await update(ref(db), updatesMap);
  closeModal();
  showToast(`Đã nhập ${items.length} dòng • Tổng: ${fmtMoney(totalBatchCost)}`);
};

window.openInventoryLogEditModal = (logId) => {
  const log = state.inventoryLogs?.[logId];
  if (!log) return;
  openModal(`Sửa ghi chú phiếu kho`, `<form onsubmit="submitInventoryLogEdit(event, '${escapeHtml(logId)}')" class="space-y-3 text-sm"><div><label class="block text-slate-600 mb-1">Biến động SL</label><input name="qtyChange" type="number" value="${Number(log.qtyChange || 0)}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Ghi chú</label><input name="note" value="${escapeHtml(log.note || "")}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Lưu</button></div></form>`);
};

window.submitInventoryLogEdit = async (e, logId) => {
  e.preventDefault();
  const log = state.inventoryLogs?.[logId];
  if (!log) return;
  const fd = new FormData(e.target);
  const nextQty = Number(fd.get("qtyChange") || 0);
  const delta = nextQty - Number(log.qtyChange || 0);
  const updates = { [`pms/inventoryLogs/${logId}/qtyChange`]: nextQty, [`pms/inventoryLogs/${logId}/note`]: String(fd.get("note") || "").trim() };
  if (log.serviceId && state.services?.[log.serviceId] && delta !== 0) {
    updates[`pms/services/${log.serviceId}/stock`] = Math.max(0, Number(state.services[log.serviceId].stock ?? 0) + delta);
  }
  await update(ref(db), updates);
  closeModal();
  showToast("Đã cập nhật phiếu kho");
};

window.deleteInventoryLog = async (logId) => {
  const log = state.inventoryLogs?.[logId];
  if (!log || !confirm("Xóa phiếu kho này?")) return;
  const updates = { [`pms/inventoryLogs/${logId}`]: null };
  if (log.serviceId && state.services?.[log.serviceId]) updates[`pms/services/${log.serviceId}/stock`] = Math.max(0, Number(state.services[log.serviceId].stock ?? 0) - Number(log.qtyChange || 0));
  await update(ref(db), updates);
  showToast("Đã xóa phiếu kho");
};

// 9. SETTINGS, ROOMS & SEED
function fillSettingsForm() {
  const n = document.getElementById("set-hotel-name");
  if (!n) return;
  n.value = state.settings.hotelName || "";
  document.getElementById("set-hotel-address").value = state.settings.address || "";
  document.getElementById("set-hotel-phone").value = state.settings.phone || "";
  const ci = document.getElementById("set-check-in-time");
  const co = document.getElementById("set-check-out-time");
  if (ci && state.settings.checkInTime) ci.value = state.settings.checkInTime;
  if (co && state.settings.checkOutTime) co.value = state.settings.checkOutTime;
}

window.saveHotelSettings = async () => {
  await set(ref(db, "pms/settings"), {
    ...state.settings,
    hotelName: document.getElementById("set-hotel-name").value.trim(),
    address: document.getElementById("set-hotel-address").value.trim(),
    phone: document.getElementById("set-hotel-phone").value.trim(),
    checkInTime: document.getElementById("set-check-in-time")?.value || "14:00",
    checkOutTime: document.getElementById("set-check-out-time")?.value || "12:00"
  });
  showToast("Đã lưu thông tin khách sạn");
};

function renderSettingsRooms() {
  const tbody = document.getElementById("settings-rooms-body");
  if (!tbody) return;
  const entries = Object.entries(state.rooms).sort((a, b) => String(a[1].number).localeCompare(String(b[1].number)));
  tbody.innerHTML = entries.map(([id, r]) => {
    const photoCount = getRoomPhotos(r).length;
    return `
      <tr class="hover:bg-slate-50">
        <td class="px-4 py-2.5 font-bold tabular-nums">P.${escapeHtml(r.number)}</td>
        <td class="px-4 py-2.5">Tầng ${escapeHtml(r.floor)}</td>
        <td class="px-4 py-2.5">${escapeHtml(r.type)}</td>
        <td class="px-4 py-2.5 text-right tabular-nums">${fmtMoney(r.priceHour)}</td>
        <td class="px-4 py-2.5 text-right tabular-nums">${fmtMoney(r.priceOvernight)}</td>
        <td class="px-4 py-2.5 text-right font-semibold tabular-nums">${fmtMoney(r.priceDay)}</td>
        <td class="px-4 py-2.5 text-right space-x-3 whitespace-nowrap">
          <button onclick="openAiRoomPhotosModal('${escapeHtml(id)}')" class="text-emerald-700 hover:underline text-xs font-medium">Ảnh (${photoCount})</button>
          <button onclick="openRoomEditModal('${escapeHtml(id)}')" class="text-blue-600 hover:underline text-xs font-medium">Sửa</button>
          <button onclick="deleteRoom('${escapeHtml(id)}')" class="text-rose-500 hover:underline text-xs font-medium">Xóa</button>
        </td>
      </tr>
    `;
  }).join("");
}

window.openRoomEditModal = (roomId = null) => {
  const existing = roomId ? state.rooms[roomId] : null;
  const isEdit = Boolean(existing);
  const photos = getRoomPhotos(existing);
  const photosStr = photos.join("\n");
  const previewHtml = photos.length
    ? `<div class="grid grid-cols-3 gap-1.5 mt-2">${photos.slice(0, 6).map((u) => `<img src="${escapeHtml(u)}" class="w-full h-14 object-cover rounded-lg border border-slate-200" />`).join("")}</div>`
    : "";

  openModal(isEdit ? `Sửa phòng P.${existing.number}` : "Thêm phòng mới", `
    <form onsubmit="submitSaveRoom(event, ${isEdit ? `'${escapeHtml(roomId)}'` : "null"})" class="space-y-3 text-sm">
      <div class="grid grid-cols-2 gap-3">
        <div><label class="block text-slate-600 mb-1">Số phòng *</label><input name="number" required value="${existing ? escapeHtml(existing.number) : ""}" ${isEdit ? "readonly" : ""} class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div>
        <div><label class="block text-slate-600 mb-1">Tầng</label><input name="floor" type="number" value="${existing ? existing.floor : 1}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div>
      </div>
      <div><label class="block text-slate-600 mb-1">Hạng phòng</label><input name="type" value="${existing ? escapeHtml(existing.type) : "Standard Single"}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div>
      <div class="grid grid-cols-3 gap-2">
        <div><label class="block text-slate-600 mb-1 text-xs">Giá giờ</label><input name="priceHour" type="number" value="${existing ? existing.priceHour : 120000}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div>
        <div><label class="block text-slate-600 mb-1 text-xs">Giá đêm</label><input name="priceOvernight" type="number" value="${existing ? existing.priceOvernight : 350000}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div>
        <div><label class="block text-slate-600 mb-1 text-xs">Giá ngày</label><input name="priceDay" type="number" value="${existing ? existing.priceDay : 450000}" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div>
      </div>
      <div>
        <label class="block text-slate-600 mb-1 text-xs">Danh sách link ảnh phòng (mỗi dòng 1 link để AI gửi nhiều ảnh)</label>
        <textarea name="photos" rows="4" placeholder="https://.../anh-1.jpg&#10;https://.../anh-2.jpg" class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono">${escapeHtml(photosStr)}</textarea>
        ${previewHtml}
      </div>
      <div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Lưu</button></div>
    </form>
  `);
};

window.submitSaveRoom = async (e, roomId) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const num = fd.get("number").trim();
  const photos = String(fd.get("photos") || "").split(/\r?\n/).map((u) => u.trim()).filter(Boolean);
  const data = {
    number: num,
    floor: Number(fd.get("floor") || 1),
    type: fd.get("type").trim(),
    priceHour: Number(fd.get("priceHour") || 120000),
    priceOvernight: Number(fd.get("priceOvernight") || 350000),
    priceDay: Number(fd.get("priceDay") || 450000),
    photos,
    photoUrl: photos[0] || ""
  };
  if (roomId) await update(ref(db, `pms/rooms/${roomId}`), data);
  else await set(ref(db, `pms/rooms/P${num}`), { ...data, status: "available" });
  closeModal();
  showToast("Đã lưu phòng");
};

function parseRoomNumbersInput(raw) {
  const result = new Set();
  for (const part of String(raw || "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const start = parseInt(m[1], 10), end = parseInt(m[2], 10), padLen = m[1].length;
      for (let n = start; n <= end; n++) result.add(String(n).padStart(padLen, "0"));
    } else result.add(part);
  }
  return Array.from(result);
}

window.openBulkRoomModal = () => {
  openModal("Tạo nhanh nhiều phòng", `<form onsubmit="submitBulkRooms(event)" class="space-y-3 text-sm"><div><label class="block text-slate-600 mb-1">Dải số phòng *</label><input name="roomsRange" required placeholder="101-108" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div class="grid grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">Tầng</label><input name="floor" type="number" value="0" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1">Hạng phòng</label><input name="type" value="Standard Double" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div></div><div class="grid grid-cols-3 gap-2"><div><label class="block text-slate-600 mb-1 text-xs">Giá giờ</label><input name="priceHour" type="number" value="120000" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1 text-xs">Giá đêm</label><input name="priceOvernight" type="number" value="350000" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1 text-xs">Giá ngày</label><input name="priceDay" type="number" value="450000" class="w-full px-2.5 py-2 border border-slate-200 rounded-xl" /></div></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-blue-600 text-white rounded-xl font-semibold">Tạo</button></div></form>`);
};

window.submitBulkRooms = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const numbers = parseRoomNumbersInput(fd.get("roomsRange"));
  const fixedFloor = Number(fd.get("floor") || 0);
  const updates = {};
  for (const num of numbers) {
    const key = `P${num}`;
    if (state.rooms[key]) continue;
    updates[`pms/rooms/${key}`] = { number: num, floor: fixedFloor > 0 ? fixedFloor : (parseInt(num[0], 10) || 1), type: fd.get("type").trim(), priceHour: Number(fd.get("priceHour") || 120000), priceOvernight: Number(fd.get("priceOvernight") || 350000), priceDay: Number(fd.get("priceDay") || 450000), photos: [], photoUrl: "", status: "available" };
  }
  await update(ref(db), updates);
  closeModal();
  showToast("Đã tạo phòng hàng loạt");
};

window.deleteRoom = async (id) => {
  if (!confirm("Xóa phòng này?")) return;
  await remove(ref(db, `pms/rooms/${id}`));
  showToast("Đã xóa phòng");
};

window.seedSampleData = async () => {
  if (!confirm("Khởi tạo 12 phòng mẫu và 8 dịch vụ minibar lên Firebase?")) return;
  const sampleRooms = {
    P101: { number: "101", floor: 1, type: "Standard Single", priceHour: 120000, priceOvernight: 350000, priceDay: 450000, photos: [], photoUrl: "", status: "available" },
    P102: { number: "102", floor: 1, type: "Standard Single", priceHour: 120000, priceOvernight: 350000, priceDay: 450000, photos: [], photoUrl: "", status: "available" },
    P103: { number: "103", floor: 1, type: "Standard Double", priceHour: 150000, priceOvernight: 420000, priceDay: 550000, photos: [], photoUrl: "", status: "available" },
    P104: { number: "104", floor: 1, type: "Standard Double", priceHour: 150000, priceOvernight: 420000, priceDay: 550000, photos: [], photoUrl: "", status: "dirty" },
    P201: { number: "201", floor: 2, type: "Superior Double", priceHour: 160000, priceOvernight: 480000, priceDay: 620000, photos: [], photoUrl: "", status: "available" },
    P202: { number: "202", floor: 2, type: "Superior Double", priceHour: 160000, priceOvernight: 480000, priceDay: 620000, photos: [], photoUrl: "", status: "available" },
    P203: { number: "203", floor: 2, type: "Superior Twin", priceHour: 170000, priceOvernight: 500000, priceDay: 650000, photos: [], photoUrl: "", status: "available" },
    P204: { number: "204", floor: 2, type: "Superior Twin", priceHour: 170000, priceOvernight: 500000, priceDay: 650000, photos: [], photoUrl: "", status: "available" },
    P301: { number: "301", floor: 3, type: "Family Room", priceHour: 220000, priceOvernight: 650000, priceDay: 850000, photos: [], photoUrl: "", status: "available" },
    P302: { number: "302", floor: 3, type: "Family Room", priceHour: 220000, priceOvernight: 650000, priceDay: 850000, photos: [], photoUrl: "", status: "available" },
    P303: { number: "303", floor: 3, type: "VIP Balcony", priceHour: 250000, priceOvernight: 750000, priceDay: 950000, photos: [], photoUrl: "", status: "available" },
    P304: { number: "304", floor: 3, type: "VIP Balcony", priceHour: 250000, priceOvernight: 750000, priceDay: 950000, photos: [], photoUrl: "", status: "maintenance" }
  };
  const sampleServices = {
    S1: { name: "Nước suối Aquafina", category: "Minibar", unit: "Chai", price: 15000, stock: 50, minStock: 10 },
    S2: { name: "Coca-Cola / Pepsi", category: "Minibar", unit: "Lon", price: 25000, stock: 36, minStock: 8 },
    S3: { name: "Bia Tiger / Heineken", category: "Minibar", unit: "Lon", price: 35000, stock: 24, minStock: 6 },
    S4: { name: "Mì ly Hảo Hảo", category: "Minibar", unit: "Ly", price: 25000, stock: 30, minStock: 8 },
    S5: { name: "Cà phê sữa đá", category: "Minibar", unit: "Ly", price: 30000, stock: 20, minStock: 5 },
    S6: { name: "Giặt ủi nhanh", category: "Giặt ủi", unit: "Kg", price: 45000, stock: 0, minStock: 0 },
    S7: { name: "Thuê xe máy tay ga", category: "Đưa đón", unit: "Ngày", price: 150000, stock: 5, minStock: 1 },
    S8: { name: "Đưa đón sân bay Liên Khương", category: "Đưa đón", unit: "Chuyến", price: 300000, stock: 0, minStock: 0 }
  };
  await set(ref(db, "pms/rooms"), sampleRooms);
  await set(ref(db, "pms/services"), sampleServices);
  showToast("Đã khởi tạo dữ liệu mẫu thành công lên Firebase!");
};

// 10. NHÂN VIÊN & PHÂN QUYỀN
async function ensureDefaultAdmin() {
  if (!Object.keys(state.staff).length) {
    try {
      await set(ref(db, "pms/staff/admin"), { name: "Quản trị viên", username: "admin", phone: state.settings.phone || "", role: "admin", active: true, permissions: ROLE_META.admin.tabs, createdAt: Date.now() });
    } catch {}
  }
}

function syncCurrentUserFromStaff() {
  const cur = state.currentUser;
  if (!cur?.id) return;
  const fresh = state.staff[cur.id] || Object.values(state.staff).find((s) => s.uid === cur.uid);
  if (!fresh) return;
  if (fresh.active === false) { window.logoutUser(); showToast("Tài khoản đã bị khóa", "error"); return; }
  const { password: _omit, ...safeFresh } = fresh;
  state.currentUser = { ...cur, ...safeFresh };
  sessionStorage.setItem("pms_user", JSON.stringify(state.currentUser));
}

function applyMenuVisibility() {
  const nav = document.getElementById("main-nav");
  if (!nav) return;
  document.querySelectorAll(".nav-btn").forEach((btn) => btn.classList.toggle("hidden", !canAccessTab(btn.dataset.tab)));
  Object.entries(MENU_GROUPS).forEach(([groupKey, tabs]) => {
    const header = nav.querySelector(`p[data-group="${groupKey}"]`);
    if (header) header.classList.toggle("hidden", !tabs.some((t) => canAccessTab(t)));
  });
  const quickCashOutBtn = document.querySelector('header button[onclick*="openCashflowModal"]');
  if (quickCashOutBtn) quickCashOutBtn.classList.toggle("hidden", !canAccessTab("cashflow"));
}

function applyPermissions() {
  const overlay = document.getElementById("login-overlay");
  const label = document.getElementById("current-user-label");
  if (!state.currentUser) {
    overlay?.classList.remove("hidden");
    syncAiOpsFloatVisibility();
    return;
  }
  overlay?.classList.add("hidden");
  if (label) label.textContent = `${state.currentUser.name} (${ROLE_META[state.currentUser.role]?.label || state.currentUser.role})`;
  applyMenuVisibility();
  if (!canAccessTab(state.activeTab)) window.switchTab(getUserAllowedTabs(state.currentUser)[0] || "rooms");
  syncAiOpsFloatVisibility();
}

window.submitLogin = async (e) => {
  e.preventDefault();
  const now = Date.now();
  if (now < loginGuard.lockUntil) return showToast(`Thử lại sau ${Math.ceil((loginGuard.lockUntil - now) / 1000)}s`, "error");
  const fd = new FormData(e.target);
  const rawUser = String(fd.get("username") || "").trim().toLowerCase();
  const password = String(fd.get("password") || "").trim();
  try {
    const email = rawUser.includes("@") ? rawUser : `${rawUser}@dalatstar.local`;
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const fbUid = cred.user.uid;
    const profileEntry = Object.entries(state.staff).find(([key, s]) => key === fbUid || s.uid === fbUid || String(s.username || "").toLowerCase() === rawUser);
    const profile = profileEntry ? { id: profileEntry[0], ...profileEntry[1] } : { id: fbUid, name: rawUser, username: rawUser, role: "receptionist", active: true };
    const { password: _omit, ...safeProfile } = profile;
    state.currentUser = { ...safeProfile, uid: fbUid, authMode: "firebase" };
    sessionStorage.setItem("pms_user", JSON.stringify(state.currentUser));
    loginGuard.failures = 0;
    applyPermissions();
    attachScopedFinanceListeners((err) => console.error(err), true);
    window.switchTab(getUserAllowedTabs(state.currentUser)[0] || "rooms");
  } catch {
    const found = Object.entries(state.staff).find(([, s]) => String(s.username || "").toLowerCase() === rawUser && s.password && String(s.password) === password);
    if (found) {
      const [id, user] = found;
      const { password: _omit, ...safeUser } = user;
      state.currentUser = { id, ...safeUser, authMode: "legacy" };
      sessionStorage.setItem("pms_user", JSON.stringify(state.currentUser));
      loginGuard.failures = 0;
      applyPermissions();
      attachScopedFinanceListeners((err) => console.error(err), true);
      window.switchTab(getUserAllowedTabs(state.currentUser)[0] || "rooms");
      return;
    }
    loginGuard.failures += 1;
    if (loginGuard.failures >= 5) { loginGuard.lockUntil = Date.now() + 60000; loginGuard.failures = 0; }
    showToast("Sai tài khoản hoặc mật khẩu", "error");
  }
};

window.openCurrentUserMenu = () => {
  const u = state.currentUser;
  if (!u) return;
  openModal("Tài khoản đang đăng nhập", `<div class="space-y-4 text-sm"><div class="bg-slate-50 p-4 rounded-xl"><p class="font-bold">${escapeHtml(u.name)}</p><p class="text-xs text-slate-500">${escapeHtml(u.username)}</p></div><div class="flex justify-end gap-2"><button onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Đóng</button><button onclick="logoutUser()" class="px-4 py-2 bg-rose-600 text-white rounded-xl font-semibold">Đăng xuất</button></div></div>`);
};

window.logoutUser = async () => {
  financeUnsubscribers.forEach((fn) => { try { fn(); } catch {} });
  financeUnsubscribers = [];
  lastFinanceScopeKey = "";
  state.invoices = {}; state.cashflow = {}; state.currentUser = null;
  sessionStorage.removeItem("pms_user"); localStorage.removeItem("pms_user");
  try { await signOut(auth); } catch {}
  closeModal(); applyPermissions(); renderAll();
};

window.renderStaff = () => {
  const tbody = document.getElementById("staff-table-body");
  if (!tbody) return;
  const roleFilter = document.getElementById("staff-filter-role")?.value || "all";
  const entries = Object.entries(state.staff);
  const filtered = entries.filter(([, s]) => roleFilter === "all" || s.role === roleFilter);
  tbody.innerHTML = filtered.length ? filtered.map(([id, s]) => {
    const meta = ROLE_META[s.role] || ROLE_META.receptionist;
    const isActive = s.active !== false;
    return `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 font-medium">${escapeHtml(s.name)}</td><td class="px-4 py-2.5 font-mono text-xs">${escapeHtml(s.username)}</td><td class="px-4 py-2.5">${escapeHtml(s.phone || "-")}</td><td class="px-4 py-2.5"><span class="px-2 py-0.5 rounded-full text-xs ${meta.badge}">${meta.label}</span></td><td class="px-4 py-2.5 text-xs">${s.role === "admin" ? "Toàn quyền" : `${(s.permissions || meta.tabs).length} module`}</td><td class="px-4 py-2.5 text-center">${isActive ? "Hoạt động" : "Khóa"}</td><td class="px-4 py-2.5 text-right space-x-2"><button onclick="openStaffModal('${escapeHtml(id)}')" class="text-blue-600 text-xs">Sửa</button>${s.username !== "admin" ? `<button onclick="deleteStaff('${escapeHtml(id)}')" class="text-rose-500 text-xs">Xóa</button>` : ""}</td></tr>`;
  }).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">Chưa có nhân viên</td></tr>`;
};

window.applyRoleDefaultPermissions = (role, force = false) => {
  const container = document.getElementById("staff-permissions-box");
  if (!container) return;
  if (!force && container.dataset.manualEdited === "1") return;

  const allowed = role === "admin"
    ? ROLE_META.admin.tabs
    : (ROLE_META[role]?.tabs || ["rooms"]);

  container.querySelectorAll('input[name="permissions"]').forEach((cb) => {
    cb.checked = allowed.includes(cb.value);
    cb.disabled = role === "admin";
  });
};

window.openStaffModal = (staffId = null) => {
  const ex = staffId ? state.staff[staffId] : null;
  const role = ex?.role || "receptionist";
  const currentPerms = role === "admin"
    ? ROLE_META.admin.tabs
    : (Array.isArray(ex?.permissions) ? ex.permissions : (ROLE_META[role]?.tabs || ["rooms"]));

  const permCheckboxes = PERMISSION_ITEMS.map((item) => {
    const checked = currentPerms.includes(item.key) ? "checked" : "";
    const disabled = role === "admin" ? "disabled" : "";
    return `
      <label class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs cursor-pointer hover:bg-slate-50">
        <input type="checkbox" name="permissions" value="${escapeHtml(item.key)}" ${checked} ${disabled}
          onchange="document.getElementById('staff-permissions-box').dataset.manualEdited = '1'"
          class="rounded border-slate-300 text-emerald-600" />
        <span class="text-slate-700">${escapeHtml(item.label)}</span>
      </label>
    `;
  }).join("");

  openModal(ex ? `Sửa nhân viên • ${ex.name}` : "Thêm nhân viên", `
    <form onsubmit="submitStaff(event, ${ex ? `'${escapeHtml(staffId)}'` : "null"})" class="space-y-3 text-sm">
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Họ tên *</label>
          <input name="name" required value="${ex ? escapeHtml(ex.name) : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">SĐT</label>
          <input name="phone" value="${ex ? escapeHtml(ex.phone || "") : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">Tài khoản *</label>
          <input name="username" required value="${ex ? escapeHtml(ex.username) : ""}" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div>
          <label class="block text-slate-600 mb-1">Vai trò</label>
          <select name="role" onchange="window.applyRoleDefaultPermissions(this.value, false)" class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white">
            ${Object.entries(ROLE_META).map(([k, m]) => `<option value="${k}" ${k === role ? "selected" : ""}>${m.label}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-slate-600 mb-1">${ex ? "Đổi mật khẩu (bỏ trống nếu giữ nguyên)" : "Mật khẩu"}</label>
          <input name="password" type="password" placeholder="••••••" class="w-full px-3 py-2 border border-slate-200 rounded-xl" />
        </div>
        <div class="flex items-end pb-2">
          <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" name="active" ${ex?.active === false ? "" : "checked"} class="rounded border-slate-300" />
            Tài khoản đang hoạt động
          </label>
        </div>
      </div>
      <div class="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-bold text-slate-700 uppercase">Phân quyền truy cập module</span>
          <button type="button"
            onclick="const r = this.closest('form').elements.role.value; window.applyRoleDefaultPermissions(r, true); document.getElementById('staff-permissions-box').dataset.manualEdited = '0';"
            class="text-[11px] text-emerald-700 hover:underline font-medium">
            Mặc định theo vai trò
          </button>
        </div>
        <div id="staff-permissions-box" data-manual-edited="${Array.isArray(ex?.permissions) ? "1" : "0"}" class="grid grid-cols-2 gap-1.5">
          ${permCheckboxes}
        </div>
      </div>
      <div class="pt-3 flex justify-end gap-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button>
        <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Lưu</button>
      </div>
    </form>
  `);
};

window.submitStaff = async (e, staffId = null) => {
  e.preventDefault();
  const form = e.target;
  const fd = new FormData(form);
  const role = String(fd.get("role") || "receptionist");
  const checkedPerms = Array.from(form.querySelectorAll('input[name="permissions"]:checked')).map((el) => el.value);
  const permissions = role === "admin"
    ? ROLE_META.admin.tabs
    : (checkedPerms.length ? checkedPerms : ["rooms"]);

  const existing = staffId ? state.staff[staffId] : null;
  const rawPass = String(fd.get("password") || "").trim();

  const payload = {
    name: String(fd.get("name") || "").trim(),
    phone: String(fd.get("phone") || "").trim(),
    username: String(fd.get("username") || "").trim().toLowerCase(),
    role,
    permissions,
    active: fd.get("active") === "on"
  };
  if (rawPass) payload.password = rawPass;

  if (staffId) {
    await update(ref(db, `pms/staff/${staffId}`), payload);
  } else {
    await push(ref(db, "pms/staff"), {
      ...payload,
      password: rawPass || existing?.password || "",
      createdAt: Date.now()
    });
  }
  closeModal();
  showToast("Đã lưu nhân viên & phân quyền");
};

window.deleteStaff = async (id) => {
  if (!confirm("Xóa nhân viên này?")) return;
  await remove(ref(db, `pms/staff/${id}`)); showToast("Đã xóa nhân viên");
};

// 11. CHATBOX AI, CHỌN ĐÚNG PHÒNG GỬI NHIỀU ẢNH & VIETQR
function fillAiConfigForm() {
  const form = document.getElementById("ai-config-form");
  if (!form) return;
  const cfg = state.aiConfig || {};
  if (form.enabled) form.enabled.checked = cfg.enabled !== false;
  if (form.provider) form.provider.value = cfg.provider || "gemini";
  if (form.model) form.model.value = cfg.model || "gemini-2.5-flash";
  if (form.apiKey) form.apiKey.value = cfg.apiKey || "";
  if (form.depositPercent) form.depositPercent.value = Number(cfg.depositPercent ?? 30);
  if (form.bankId) form.bankId.value = cfg.bankId || "MB";
  if (form.accountNo) form.accountNo.value = cfg.accountNo || "";
  if (form.accountName) form.accountName.value = cfg.accountName || "";
  if (form.telegramToken) form.telegramToken.value = cfg.telegramToken || "";
  if (form.telegramChatId) form.telegramChatId.value = cfg.telegramChatId || "";
  if (form.autoSendPhotos) form.autoSendPhotos.checked = cfg.autoSendPhotos !== false;
  if (form.systemPrompt) form.systemPrompt.value = cfg.systemPrompt || DEFAULT_AI_SYSTEM_PROMPT;
}

window.saveAiConfig = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const payload = {
    enabled: fd.get("enabled") === "on",
    provider: String(fd.get("provider") || "gemini"),
    model: String(fd.get("model") || "gemini-2.5-flash").trim(),
    apiKey: String(fd.get("apiKey") || "").trim(),
    depositPercent: Math.min(100, Math.max(0, Number(fd.get("depositPercent") || 30))),
    bankId: String(fd.get("bankId") || "MB").trim().toUpperCase(),
    accountNo: String(fd.get("accountNo") || "").trim(),
    accountName: String(fd.get("accountName") || "").trim().toUpperCase(),
    telegramToken: String(fd.get("telegramToken") || "").trim(),
    telegramChatId: String(fd.get("telegramChatId") || "").trim(),
    autoSendPhotos: fd.get("autoSendPhotos") === "on",
    systemPrompt: String(fd.get("systemPrompt") || "").trim() || DEFAULT_AI_SYSTEM_PROMPT,
    updatedAt: Date.now()
  };
  await set(ref(db, "pms/aiConfig"), payload);
  state.aiConfig = { ...state.aiConfig, ...payload };
  showToast("Đã lưu cấu hình Chatbox AI");
};

function getAvailableRoomsContext(checkInDate = "", checkOutDate = "") {
  return Object.entries(state.rooms || {})
    .map(([id, r]) => {
      const check = checkRoomAvailabilityForRange(r, checkInDate, checkOutDate);
      return {
        id,
        number: r.number,
        type: r.type,
        floor: r.floor || 1,
        status: r.status,
        priceHour: Number(r.priceHour || 0),
        priceOvernight: Number(r.priceOvernight || 0),
        priceDay: Number(r.priceDay || 0),
        photos: getRoomPhotos(r),
        available: check.available,
        conflictReason: check.reason
      };
    })
    .filter((r) => r.available);
}

function selectMatchingRoomsForPrompt(prompt, availRooms) {
  const q = String(prompt || "").toLowerCase();
  if (!availRooms.length) return [];

  const roomMatch = q.match(/\bp?\.?\s*(\d{3,4})\b/);
  if (roomMatch) {
    const exact = availRooms.filter((r) => String(r.number) === roomMatch[1]);
    if (exact.length) return exact.slice(0, 2);
  }

  let scored = availRooms.map((r) => {
    let score = 0;
    const type = String(r.type || "").toLowerCase();
    if ((q.includes("vip") || q.includes("ban công") || q.includes("view")) && (type.includes("vip") || type.includes("balcony"))) score += 5;
    if ((q.includes("gia đình") || q.includes("family") || q.includes("3 người") || q.includes("4 người")) && type.includes("family")) score += 5;
    if ((q.includes("đôi") || q.includes("double") || q.includes("2 người")) && (type.includes("double") || type.includes("superior"))) score += 4;
    if ((q.includes("twin") || q.includes("2 giường")) && type.includes("twin")) score += 4;
    if ((q.includes("đơn") || q.includes("single") || q.includes("1 người")) && type.includes("single")) score += 4;
    if ((q.includes("rẻ") || q.includes("tiết kiệm")) && r.priceDay <= 550000) score += 3;
    if (r.photos.length > 0) score += 1;
    return { room: r, score };
  });

  scored.sort((a, b) => b.score - a.score || a.room.priceDay - b.room.priceDay);
  return scored.slice(0, 2).map((x) => x.room);
}

function buildVietQrDepositUrl(amount, memo) {
  const cfg = state.aiConfig || {};
  if (!cfg.bankId || !cfg.accountNo) return "";
  const params = new URLSearchParams({ amount: String(Math.round(Number(amount || 0))), addInfo: memo, accountName: cfg.accountName || "" });
  return `https://img.vietqr.io/image/${encodeURIComponent(cfg.bankId)}-${encodeURIComponent(cfg.accountNo)}-compact2.png?${params.toString()}`;
}

async function sendTelegramAlert(text) {
  const cfg = state.aiConfig || {};
  if (!cfg.telegramToken || !cfg.telegramChatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: cfg.telegramChatId, text })
    });
  } catch {}
}

window.testAiTelegramAlert = async () => {
  await sendTelegramAlert(`🔔 Test thông báo Chatbox AI - ${state.settings.hotelName}`);
  showToast("Đã gửi tin nhắn test Telegram");
};

window.aiLockRoomAndDeposit = async ({ roomNumber, guestName, phone, checkInDate, checkOutDate, nights = 1 }) => {
  const roomKey = findRoomKeyByNumber(roomNumber);
  const room = roomKey ? state.rooms[roomKey] : null;
  if (!room) return showToast(`Không tìm thấy phòng P.${roomNumber}`, "error");
  const startISO = checkInDate || toISODate(new Date());
  const endISO = checkOutDate || addDaysISO(startISO, Math.max(1, Number(nights || 1)));
  const check = checkRoomAvailabilityForRange(room, startISO, endISO);
  if (!check.available) {
    return showToast(`Phòng P.${room.number} không thể giữ: ${check.reason}`, "error");
  }
  const actualNights = Math.max(1, diffDaysISO(startISO, endISO) || Number(nights || 1));
  const deposit = Math.round(Number(room.priceDay || 0) * actualNights * (Number(state.aiConfig.depositPercent || 30) / 100));
  const bookingRef = await push(ref(db, "pms/bookings"), {
    guestName: guestName || "Khách Chatbox AI",
    phone: phone || "",
    roomNumber: String(room.number),
    checkInDate: startISO,
    checkOutDate: endISO,
    deposit,
    source: "ai_chatbot",
    depositStatus: "pending",
    depositCashflowId: "",
    status: "pending",
    createdAt: Date.now(),
    ...getActorMeta()
  });
  const qrUrl = buildVietQrDepositUrl(deposit, `COC P${room.number} ${bookingRef.key.slice(-5).toUpperCase()}`);
  await sendTelegramAlert(`🤖 AI chốt phòng P.${room.number} (${guestName || "Khách"}) • Cọc: ${fmtMoney(deposit)}`);
  state.aiPreviewMessages.push({
    role: "assistant",
    text: `Đã giữ phòng P.${room.number} (${startISO} → ${endISO}). Tiền cọc: ${fmtMoney(deposit)}.`,
    rooms: [room],
    allowLock: true,
    qrUrl,
    bookingId: bookingRef.key
  });
  renderAiPreviewChat();
  return { bookingId: bookingRef.key, deposit, qrUrl };
};

window.openAiQuickLockModal = (roomNumber = "") => {
  const avail = getAvailableRoomsContext();
  if (!avail.length) return showToast("Hiện không có phòng trống", "warning");
  const today = toISODate(new Date());
  openModal("Chốt phòng & tạo VietQR cọc từ AI", `<form onsubmit="submitAiQuickLock(event)" class="space-y-3 text-sm"><div class="grid grid-cols-2 gap-3"><div><label class="block text-slate-600 mb-1">Phòng *</label><select name="roomNumber" required class="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white">${avail.map((r) => `<option value="${escapeHtml(r.number)}" ${String(r.number) === String(roomNumber) ? "selected" : ""}>P.${escapeHtml(r.number)} (${fmtMoney(r.priceDay)}/ngày)</option>`).join("")}</select></div><div><label class="block text-slate-600 mb-1">Tên khách *</label><input name="guestName" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div></div><div class="grid grid-cols-3 gap-2"><div><label class="block text-slate-600 mb-1 text-xs">SĐT</label><input name="phone" class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1 text-xs">Ngày nhận</label><input name="checkInDate" type="date" value="${today}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div><div><label class="block text-slate-600 mb-1 text-xs">Ngày trả</label><input name="checkOutDate" type="date" value="${addDaysISO(today, 1)}" required class="w-full px-3 py-2 border border-slate-200 rounded-xl" /></div></div><div class="pt-3 flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Hủy</button><button type="submit" class="px-5 py-2 bg-[#059669] text-white rounded-xl font-semibold">Chốt phòng & Xuất QR</button></div></form>`);
};

window.submitAiQuickLock = async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  await window.aiLockRoomAndDeposit({ roomNumber: fd.get("roomNumber"), guestName: fd.get("guestName").trim(), phone: fd.get("phone").trim(), checkInDate: fd.get("checkInDate"), checkOutDate: fd.get("checkOutDate") });
  closeModal();
};

window.sendAiTestMessage = async (e) => {
  e.preventDefault();
  const input = document.getElementById("ai-test-input");
  const prompt = String(input?.value || "").trim();
  if (!prompt) return;
  input.value = "";

  const { checkInDate, checkOutDate } = extractDateRangeFromPrompt(prompt);
  const avail = getAvailableRoomsContext(checkInDate, checkOutDate);
  state.aiPreviewMessages.push({ role: "user", text: prompt });
  renderAiPreviewChat();

  const roomMatch = prompt.toLowerCase().match(/\bp?\.?\s*(\d{3,4})\b/);
  const requestedRoom = roomMatch
    ? Object.values(state.rooms || {}).find((r) => String(r.number) === roomMatch[1])
    : null;

  let requestedCheck = null;
  let cardRooms = [];
  let allowLock = true;
  let reply = "";

  if (requestedRoom) {
    requestedCheck = checkRoomAvailabilityForRange(requestedRoom, checkInDate, checkOutDate);
    if (!requestedCheck.available) {
      allowLock = false;
      const alternatives = avail.slice(0, 2);
      cardRooms = alternatives;
      reply =
        `Dạ phòng P.${requestedRoom.number} hiện không thể nhận cho khoảng ${checkInDate || "yêu cầu"} → ${checkOutDate || ""} vì ${requestedCheck.reason}. ` +
        (alternatives.length
          ? `Em gợi ý phòng trống khớp lịch: ${alternatives.map((r) => `P.${r.number} (${r.type} - ${fmtMoney(r.priceDay)}/ngày)`).join(", ")}. Anh/chị đổi sang phòng nào giúp em nhé ạ?`
          : `Hiện các phòng khác cũng trùng lịch trong khoảng này, anh/chị đổi ngày nhận/trả giúp em nhé ạ.`);
    } else {
      cardRooms = [requestedRoom];
      reply = `Dạ P.${requestedRoom.number} (${requestedRoom.type}) trống từ ${checkInDate || "hôm nay"} → ${checkOutDate || "kế tiếp"}, giá ${fmtMoney(requestedRoom.priceDay)}/ngày. Anh/chị cho em xin Họ tên + SĐT để giữ phòng và xuất VietQR cọc ạ.`;
    }
  } else {
    cardRooms = selectMatchingRoomsForPrompt(prompt, avail);
    reply = cardRooms.length
      ? `Dạ hiện em có phòng trống phù hợp${checkInDate ? ` (${checkInDate} → ${checkOutDate})` : ""}: ${cardRooms.map((r) => `P.${r.number} (${r.type} - ${fmtMoney(r.priceDay)}/ngày)`).join(", ")}. Anh/chị ưng phòng nào để em giữ phòng & gửi mã VietQR cọc ạ?`
      : `Dạ hiện các phòng đều đang có khách hoặc trùng lịch${checkInDate ? ` (${checkInDate} → ${checkOutDate})` : ""}, anh/chị đổi ngày giúp em nhé ạ.`;
  }

  const cfg = state.aiConfig || {};
  if (cfg.enabled !== false && cfg.provider === "gemini" && cfg.apiKey) {
    try {
      const model = cfg.model || "gemini-2.5-flash";
      const statusNote = requestedRoom
        ? `Phòng khách hỏi P.${requestedRoom.number}: ${requestedCheck.available ? "TRỐNG" : "KHÔNG TRỐNG - " + requestedCheck.reason}. `
        : "";
      const roomCtx = avail.slice(0, 8).map((r) => `P.${r.number} (${r.type}, ${fmtMoney(r.priceDay)}/ngày, ${r.photos.length} ảnh)`).join("; ");
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: {
            parts: [{
              text: (cfg.systemPrompt || DEFAULT_AI_SYSTEM_PROMPT) +
                "\nBẮT BUỘC: Nếu phòng khách hỏi KHÔNG TRỐNG hoặc trùng lịch, tuyệt đối KHÔNG báo còn trống và KHÔNG mời đặt cọc phòng đó."
            }]
          },
          contents: [{
            role: "user",
            parts: [{
              text: `Khoảng ngày: ${checkInDate || "chưa rõ"} -> ${checkOutDate || "chưa rõ"}. ${statusNote}Phòng trống thực tế: ${roomCtx || "hết"}. Khách hỏi: ${prompt}`
            }]
          }]
        })
      });
      if (res.ok) {
        const data = await res.json();
        const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText) reply = aiText;
      }
    } catch {}
  }

  state.aiPreviewMessages.push({
    role: "assistant",
    text: reply,
    rooms: cfg.autoSendPhotos !== false ? cardRooms : [],
    conflictNotice: requestedRoom && !requestedCheck.available
      ? `P.${requestedRoom.number}: ${requestedCheck.reason}`
      : "",
    allowLock
  });
  renderAiPreviewChat();
};

function renderAiPreviewChat() {
  const box = document.getElementById("ai-preview-messages");
  if (!box) return;
  box.innerHTML = state.aiPreviewMessages.length
    ? state.aiPreviewMessages.map((m) => {
        const conflictHtml = m.conflictNotice
          ? `<div class="mt-2 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold">
               ⚠ Chặn chốt cọc: ${escapeHtml(m.conflictNotice)}
             </div>`
          : "";

        const roomsHtml = (m.rooms || []).length
          ? `<div class="mt-2 grid grid-cols-1 gap-2">
              ${m.rooms.map((r) => {
                const imgs = getRoomPhotos(r);
                const canLock = m.allowLock !== false;
                return `
                  <div class="bg-white border border-slate-200 rounded-xl p-2 text-slate-800 space-y-1.5">
                    <div class="flex items-center justify-between text-xs font-bold">
                      <span>P.${escapeHtml(r.number)} • ${escapeHtml(r.type)}</span>
                      <span class="text-emerald-700">${fmtMoney(r.priceDay)}/ngày</span>
                    </div>
                    ${imgs.length ? `
                      <div class="grid grid-cols-3 gap-1">
                        ${imgs.slice(0, 3).map((u) => `<img src="${escapeHtml(u)}" class="w-full h-14 object-cover rounded-lg border border-slate-100" />`).join("")}
                      </div>
                    ` : `<p class="text-[10px] text-amber-600">Chưa gắn ảnh cho phòng này</p>`}
                    ${canLock
                      ? `<button type="button" onclick="openAiQuickLockModal('${escapeHtml(r.number)}')"
                          class="w-full py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-semibold">
                          Chốt P.${escapeHtml(r.number)} & Xuất VietQR cọc
                        </button>`
                      : `<div class="text-[10px] text-rose-600 font-semibold">Phòng trống thay thế (đã lọc trùng lịch)</div>`}
                  </div>
                `;
              }).join("")}
            </div>`
          : "";

        const qrHtml = m.qrUrl
          ? `<img src="${escapeHtml(m.qrUrl)}" alt="VietQR cọc" class="mt-2 w-40 rounded-lg border border-slate-200 bg-white" />`
          : "";

        return `
          <div class="flex ${m.role === "user" ? "justify-end" : "justify-start"}">
            <div class="max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs ${m.role === "user" ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-800"}">
              <div>${escapeHtml(m.text)}</div>
              ${conflictHtml}
              ${roomsHtml}
              ${qrHtml}
            </div>
          </div>
        `;
      }).join("")
    : `<p class="text-xs text-slate-400 text-center py-6">Thử hỏi: "Còn phòng đôi trống tối nay không?" hoặc "Gửi mình xem ảnh phòng VIP"</p>`;
  box.scrollTop = box.scrollHeight;
}

function renderAiSessions() {
  const tbody = document.getElementById("ai-sessions-body");
  if (!tbody) return;
  const entries = Object.entries(state.aiSessions || {}).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)).slice(0, 20);
  tbody.innerHTML = entries.length ? entries.map(([id, s]) => `<tr class="hover:bg-slate-50"><td class="px-4 py-2.5 font-medium">${escapeHtml(s.guestName || "Khách")}</td><td class="px-4 py-2.5">${s.roomNumber ? `P.${escapeHtml(s.roomNumber)}` : "-"}</td><td class="px-4 py-2.5">${escapeHtml(s.stage || "consulting")}</td><td class="px-4 py-2.5 text-xs text-slate-500">${fmtTime(s.updatedAt)}</td><td class="px-4 py-2.5 text-right"><button onclick="deleteAiSession('${escapeHtml(id)}')" class="text-rose-500 text-xs">Xóa</button></td></tr>`).join("") : `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">Chưa có phiên hội thoại</td></tr>`;
}

window.deleteAiSession = async (id) => {
  if (!confirm("Xóa phiên hội thoại này?")) return;
  await remove(ref(db, `pms/aiSessions/${id}`));
  showToast("Đã xóa phiên chat");
};

window.openAiRoomPhotosModal = (roomId) => {
  const room = state.rooms?.[roomId];
  if (!room) return;
  const photos = getRoomPhotos(room);

  const previewHtml = photos.length
    ? photos.map((url, idx) => `
        <div class="relative group rounded-lg overflow-hidden border border-slate-200 aspect-video bg-slate-100">
          <img src="${escapeHtml(url)}" alt="P.${escapeHtml(room.number)} ảnh ${idx + 1}" class="w-full h-full object-cover" />
          <span class="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px]">#${idx + 1}</span>
        </div>
      `).join("")
    : `<p class="col-span-3 text-xs text-slate-400 italic py-4 text-center">Phòng này chưa có ảnh nào</p>`;

  openModal(`Hình ảnh phòng P.${room.number} (${room.type})`, `
    <form onsubmit="saveAiRoomPhotos(event, '${escapeHtml(roomId)}')" class="space-y-3 text-sm">
      <div class="grid grid-cols-3 gap-2">${previewHtml}</div>
      <div>
        <label class="block text-slate-600 mb-1 text-xs font-medium">Danh sách link ảnh (mỗi dòng 1 link)</label>
        <textarea name="photos" rows="5" placeholder="https://.../anh-1.jpg&#10;https://.../anh-2.jpg"
          class="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono">${escapeHtml(photos.join("\n"))}</textarea>
      </div>
      <p class="text-[11px] text-slate-500">AI sẽ tự động lấy đúng bộ ảnh này để gửi khi khách hỏi hoặc được gợi ý phòng P.${escapeHtml(room.number)}.</p>
      <div class="flex justify-end gap-2 pt-2 border-t border-slate-100">
        <button type="button" onclick="closeModal()" class="px-4 py-2 bg-slate-100 rounded-xl">Đóng</button>
        <button type="submit" class="px-5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl font-semibold">Lưu bộ ảnh</button>
      </div>
    </form>
  `);
};

window.saveAiRoomPhotos = async (e, roomId) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const photos = String(fd.get("photos") || "")
    .split(/\r?\n/)
    .map((u) => u.trim())
    .filter(Boolean);

  await update(ref(db, `pms/rooms/${roomId}`), {
    photos,
    photoUrl: photos[0] || ""
  });
  closeModal();
  showToast(`Đã lưu ${photos.length} ảnh cho phòng ${state.rooms[roomId]?.number || ""}`);
};

function renderAiChatbot() {
  fillAiConfigForm();
  renderAiPreviewChat();
  renderAiSessions();

  const photoGrid = document.getElementById("ai-room-photos-grid");
  if (photoGrid) {
    const rooms = Object.entries(state.rooms || {}).sort((a, b) => String(a[1].number).localeCompare(String(b[1].number)));
    photoGrid.innerHTML = rooms.length
      ? rooms.map(([id, r]) => {
          const photos = getRoomPhotos(r);
          const cover = photos[0] || "";
          return `
            <div onclick="openAiRoomPhotosModal('${escapeHtml(id)}')"
              class="cursor-pointer border border-slate-200 hover:border-emerald-400 rounded-xl p-2 bg-slate-50/70 transition space-y-1.5">
              <div class="relative aspect-video rounded-lg overflow-hidden bg-slate-200">
                ${cover
                  ? `<img src="${escapeHtml(cover)}" alt="P.${escapeHtml(r.number)}" class="w-full h-full object-cover" />`
                  : `<div class="w-full h-full flex items-center justify-center text-slate-400 text-xs"><i class="fa-regular fa-image mr-1"></i>Chưa có ảnh</div>`}
                <span class="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-semibold">${photos.length} ảnh</span>
              </div>
              <div class="flex items-center justify-between text-xs">
                <span class="font-bold text-slate-800">P.${escapeHtml(r.number)}</span>
                <span class="text-slate-500 truncate max-w-[100px]">${escapeHtml(r.type)}</span>
              </div>
            </div>
          `;
        }).join("")
      : `<p class="col-span-full text-xs text-slate-400 text-center py-4">Chưa có phòng nào</p>`;
  }
}

// ============================================================
// 12. TRỢ LÝ ẢO PMS NỔI (AI OPS FLOAT - MIC + ĐA LƯỢT)
// ============================================================
let aiOpsRecognition = null;
let aiOpsListening = false;
let aiOpsSpeakEnabled = false;

function speakAiOpsText(text) {
  if (!aiOpsSpeakEnabled || typeof window.speechSynthesis === "undefined") return;
  try {
    window.speechSynthesis.cancel();
    const clean = String(text || "").replace(/[*#•]/g, "").slice(0, 260);
    if (!clean) return;
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = "vi-VN";
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  } catch {}
}

function updateAiOpsMicUI() {
  const btn = document.getElementById("ai-ops-mic-btn");
  const status = document.getElementById("ai-ops-mic-status");
  if (btn) {
    btn.className = aiOpsListening
      ? "px-2.5 py-2 bg-rose-600 text-white rounded-xl text-xs font-semibold shrink-0 animate-pulse"
      : "px-2.5 py-2 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-700 rounded-xl text-xs font-semibold shrink-0";
    btn.innerHTML = aiOpsListening
      ? `<i class="fa-solid fa-microphone-lines"></i>`
      : `<i class="fa-solid fa-microphone"></i>`;
  }
  if (status) {
    status.textContent = aiOpsListening ? "Đang nghe giọng nói (vi-VN)... bấm Mic để dừng" : "";
    status.classList.toggle("hidden", !aiOpsListening);
  }
}

window.toggleAiOpsSpeak = () => {
  aiOpsSpeakEnabled = !aiOpsSpeakEnabled;
  const btn = document.getElementById("ai-ops-speak-btn");
  if (btn) {
    btn.className = aiOpsSpeakEnabled
      ? "text-emerald-200 hover:text-white text-xs px-1.5 py-0.5 rounded"
      : "text-white/70 hover:text-white text-xs px-1.5 py-0.5 rounded";
  }
  if (!aiOpsSpeakEnabled && typeof window.speechSynthesis !== "undefined") {
    window.speechSynthesis.cancel();
  }
  showToast(aiOpsSpeakEnabled ? "Đã bật đọc phản hồi AI" : "Đã tắt đọc phản hồi AI", "info");
};

window.toggleAiOpsMic = () => {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    return showToast("Trình duyệt không hỗ trợ Mic (dùng Chrome/Edge HTTPS hoặc localhost)", "warning");
  }

  if (aiOpsListening && aiOpsRecognition) {
    try { aiOpsRecognition.stop(); } catch {}
    return;
  }

  const input = document.getElementById("ai-ops-input");
  const rec = new SpeechRec();
  aiOpsRecognition = rec;
  rec.lang = "vi-VN";
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let finalTranscript = "";

  rec.onstart = () => {
    aiOpsListening = true;
    updateAiOpsMicUI();
  };

  rec.onresult = (event) => {
    let interim = "";
    finalTranscript = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0]?.transcript || "";
      if (event.results[i].isFinal) finalTranscript += t;
      else interim += t;
    }
    if (input) input.value = (finalTranscript || interim).trim();
  };

  rec.onerror = (event) => {
    aiOpsListening = false;
    updateAiOpsMicUI();
    const errCode = event?.error || "";
    if (errCode === "not-allowed") showToast("Vui lòng cấp quyền Microphone cho trình duyệt", "error");
    else if (errCode !== "aborted") showToast("Không nhận được giọng nói, thử lại nhé", "warning");
  };

  rec.onend = () => {
    aiOpsListening = false;
    updateAiOpsMicUI();
    const spoken = String(finalTranscript || input?.value || "").trim();
    if (spoken && input) {
      input.value = spoken;
      document.querySelector("#ai-ops-panel form")?.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );
    }
  };

  try {
    rec.start();
  } catch (err) {
    aiOpsListening = false;
    updateAiOpsMicUI();
    showToast("Lỗi bật mic: " + err.message, "error");
  }
};

function ensureAiOpsFloatDom() {
  if (document.getElementById("ai-ops-float-root")) return;
  const root = document.createElement("div");
  root.id = "ai-ops-float-root";
  root.className = "fixed bottom-5 right-5 z-40 hidden";
  root.innerHTML = `
    <div id="ai-ops-panel" class="hidden w-[390px] max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden mb-3">
      <div class="px-4 py-3 bg-gradient-to-r from-[#0d3b2f] to-[#059669] text-white flex items-center justify-between">
        <div class="flex items-center gap-2 text-sm font-bold">
          <i class="fa-solid fa-robot"></i>
          <span>Trợ lý AI PMS</span>
        </div>
        <div class="flex items-center gap-1">
          <button id="ai-ops-speak-btn" type="button" onclick="toggleAiOpsSpeak()" title="Đọc phản hồi" class="text-white/70 hover:text-white text-xs px-1.5 py-0.5 rounded">
            <i class="fa-solid fa-volume-high"></i>
          </button>
          <button type="button" onclick="resetAiOpsDraft()" title="Làm mới hội thoại" class="text-white/80 hover:text-white text-xs px-1.5 py-0.5 rounded">
            <i class="fa-solid fa-rotate-right"></i>
          </button>
          <button type="button" onclick="toggleAiOpsFloat(false)" class="text-white/80 hover:text-white text-xs px-1.5 py-0.5 rounded">
            <i class="fa-solid fa-xmark text-sm"></i>
          </button>
        </div>
      </div>
      <div id="ai-ops-mic-status" class="hidden px-3 py-1 bg-rose-50 text-rose-700 text-[11px] font-medium border-b border-rose-100"></div>
      <div id="ai-ops-messages" class="p-3 h-80 overflow-y-auto space-y-2.5 bg-slate-50/70"></div>
      <div class="px-2.5 py-1.5 bg-white border-t border-slate-100 flex gap-1.5 overflow-x-auto">
        <button type="button" onclick="quickAiOpsPrompt('Kiểm tra phòng trống hôm nay')" class="shrink-0 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-[10px] font-medium text-slate-600">Phòng trống?</button>
        <button type="button" onclick="quickAiOpsPrompt('Đặt phòng')" class="shrink-0 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-[10px] font-medium text-slate-600">+ Đặt phòng</button>
        <button type="button" onclick="quickAiOpsPrompt('Tổng kết hôm nay')" class="shrink-0 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-[10px] font-medium text-slate-600">Tổng kết</button>
      </div>
      <form onsubmit="submitAiOpsFloat(event)" class="p-2.5 border-t border-slate-200 bg-white flex gap-1.5">
        <button id="ai-ops-mic-btn" type="button" onclick="toggleAiOpsMic()" title="Nói bằng mic (vi-VN)"
          class="px-2.5 py-2 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-700 rounded-xl text-xs font-semibold shrink-0">
          <i class="fa-solid fa-microphone"></i>
        </button>
        <input id="ai-ops-input" type="text" placeholder="Nói hoặc gõ: đặt phòng, phòng trống..."
          class="flex-1 min-w-0 px-3 py-2 border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-emerald-500" />
        <button id="ai-ops-send-btn" type="submit" class="px-3.5 py-2 bg-[#059669] hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shrink-0">
          Gửi
        </button>
      </form>
    </div>
    <div class="flex justify-end">
      <button type="button" onclick="toggleAiOpsFloat()"
        class="px-4 py-3 rounded-full bg-[#0d3b2f] hover:bg-[#059669] text-white shadow-xl flex items-center gap-2 text-sm font-semibold transition">
        <i class="fa-solid fa-robot"></i>
        <span>Trợ lý AI</span>
      </button>
    </div>
  `;
  document.body.appendChild(root);
  renderAiOpsFloatMessages();
}

window.resetAiOpsDraft = () => {
  if (aiOpsListening && aiOpsRecognition) {
    try { aiOpsRecognition.stop(); } catch {}
  }
  state.aiOpsDraft = null;
  state.aiOpsMessages = [
    {
      role: "assistant",
      text: "Đã làm mới! Anh/chị có thể bấm Mic để nói hoặc gõ: kiểm tra phòng trống, đặt phòng, tổng kết hôm nay."
    }
  ];
  renderAiOpsFloatMessages();
};

window.quickAiOpsPrompt = (text) => {
  const input = document.getElementById("ai-ops-input");
  if (!input) return;
  input.value = text;
  document.querySelector("#ai-ops-panel form")?.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
};

function syncAiOpsFloatVisibility() {
  const root = document.getElementById("ai-ops-float-root");
  if (!root) return;
  const canUse = Boolean(state.currentUser);
  root.classList.toggle("hidden", !canUse);
  if (!canUse) {
    state.aiOpsOpen = false;
    if (aiOpsListening && aiOpsRecognition) {
      try { aiOpsRecognition.stop(); } catch {}
    }
  }
  document.getElementById("ai-ops-panel")?.classList.toggle("hidden", !state.aiOpsOpen);
}

window.toggleAiOpsFloat = (force = null) => {
  if (!state.currentUser) return;
  state.aiOpsOpen = typeof force === "boolean" ? force : !state.aiOpsOpen;
  syncAiOpsFloatVisibility();
  if (state.aiOpsOpen) {
    renderAiOpsFloatMessages();
    setTimeout(() => document.getElementById("ai-ops-input")?.focus(), 50);
  } else if (aiOpsListening && aiOpsRecognition) {
    try { aiOpsRecognition.stop(); } catch {}
  }
};

function parseVietnameseAmount(raw) {
  const m = String(raw || "").match(/(\d+(?:[.,]\d+)?)\s*(k|nghin|nghìn|tr|trieu|triệu|đ|vnd)?/i);
  if (!m) return 0;
  let num = Number(String(m[1]).replace(",", "."));
  const unit = String(m[2] || "").toLowerCase();
  if (unit === "k" || unit.startsWith("nghin")) num *= 1000;
  else if (unit.startsWith("tr")) num *= 1000000;
  return Math.round(num);
}

function extractSmartDateRange(prompt) {
  const text = String(prompt || "").trim();
  const base = extractDateRangeFromPrompt(text);
  if (base.checkInDate && base.checkOutDate) return base;

  const now = new Date();
  const curMonth = now.getMonth() + 1;
  const curYear = now.getFullYear();

  if (/hôm nay|tối nay/i.test(text)) {
    const startISO = toISODate(now);
    return { checkInDate: startISO, checkOutDate: addDaysISO(startISO, 1) };
  }
  if (/ngày mai|\bmai\b/i.test(text)) {
    const startISO = addDaysISO(toISODate(now), 1);
    return { checkInDate: startISO, checkOutDate: addDaysISO(startISO, 1) };
  }

  const dayOnlySpan = text.match(/(?:từ\s+|ngày\s+)?\b(\d{1,2})\s*(?:-|–|—|đến|tới)\s*(\d{1,2})\b(?![\/\-]\d)/i);
  if (dayOnlySpan) {
    const d1 = Number(dayOnlySpan[1]);
    const d2 = Number(dayOnlySpan[2]);
    if (d1 >= 1 && d1 <= 31 && d2 >= 1 && d2 <= 31 && d2 !== d1) {
      const m1 = curMonth;
      const m2 = d2 > d1 ? curMonth : (curMonth === 12 ? 1 : curMonth + 1);
      const y2 = m2 < m1 ? curYear + 1 : curYear;
      const startISO = normalizeYearDate(d1, m1, curYear, m1);
      const endISO = normalizeYearDate(d2, m2, y2, m2);
      if (startISO && endISO) return { checkInDate: startISO, checkOutDate: endISO };
    }
  }

  return { checkInDate: "", checkOutDate: "" };
}

function extractSmartGuestName(prompt, waitingForName = false) {
  const text = String(prompt || "").trim();
  const patterns = [
    /(?:không|ko|k)\s+phải\s+khách\s+lẻ\s*(?:mà\s+là|là|,)?\s*([^,\d]+)$/i,
    /(?:mà\s+là|tên\s+là|tên\s+khách\s*:?|tên\s*:)\s*([^,\d]+)$/i,
    /(?:cho\s+(?:khách\s+)?|khách\s+)([A-Za-zÀ-ỹ\s]{2,40})/i
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cleaned = m[1].replace(/\b(từ|ngày|cọc|đặt|phòng|sđt|sdt|ở)\b.*$/i, "").trim();
      if (cleaned.length >= 2) return cleaned;
    }
  }
  if (waitingForName && !/\d{3,}/.test(text) && text.length >= 2 && text.length <= 45) {
    return text.replace(/^(tên|là|khách)\s+/i, "").trim();
  }
  return "";
}

function buildPmsSnapshotForAi() {
  const todayISO = toISODate(new Date());
  const rooms = Object.values(state.rooms || {});
  const available = rooms.filter((r) => r.status === "available").map((r) => r.number);
  const occupied = rooms.filter((r) => r.status === "occupied").map((r) => `${r.number} (${r.currentStay?.guestName || "Khách"})`);
  const dirty = rooms.filter((r) => r.status === "dirty").map((r) => r.number);

  const pendingBookings = Object.entries(state.bookings || {})
    .filter(([, b]) => b && b.status === "pending")
    .map(([id, b]) => ({ id, roomNumber: b.roomNumber, guestName: b.guestName, phone: b.phone, checkInDate: b.checkInDate, checkOutDate: b.checkOutDate, deposit: b.deposit || 0 }));

  let todayIncome = 0;
  let todayExpense = 0;
  Object.values(state.cashflow || {}).forEach((f) => {
    if (!f) return;
    const rawDate = f.date ? String(f.date) : (f.createdAt ? toISODate(new Date(Number(f.createdAt))) : "");
    if (!rawDate.startsWith(todayISO)) return;
    const amt = Number(f.amount || 0);
    if (f.type === "in" || f.type === "income" || f.type === "thu") todayIncome += amt;
    else if (f.type === "out" || f.type === "expense" || f.type === "chi") todayExpense += amt;
  });

  return { todayISO, availableCount: available.length, availableRooms: available, occupiedRooms: occupied, dirtyRooms: dirty, pendingBookings, todayIncome, todayExpense };
}

function describeAiProposal(p) {
  if (p.type === "check_in") return `Nhận phòng P.${p.roomNumber} • ${p.guestName || "Khách"}${p.deposit ? ` • Cọc ${fmtMoney(p.deposit)}` : ""}`;
  return `Đặt trước P.${p.roomNumber} • ${p.guestName || "Khách"}${p.phone ? ` (${p.phone})` : ""} • ${p.checkInDate} → ${p.checkOutDate}${p.deposit ? ` • Cọc ${fmtMoney(p.deposit)}` : ""}`;
}

function renderAiOpsFloatMessages() {
  const box = document.getElementById("ai-ops-messages");
  if (!box) return;
  box.innerHTML = state.aiOpsMessages.map((m, mIdx) => {
    const proposalsHtml = (m.proposals || []).map((p, pIdx) => {
      const key = `${mIdx}_${pIdx}`;
      const busy = state.aiOpsExecutingIdx === key;
      const done = Boolean(p._done);
      return `
        <div class="mt-2 p-2.5 rounded-xl border ${done ? "bg-emerald-50 border-emerald-200" : "bg-white border-slate-200"} text-slate-800 space-y-1.5">
          <div class="text-[11px] font-semibold">${escapeHtml(describeAiProposal(p))}</div>
          ${done
            ? `<div class="text-[10px] text-emerald-700 font-bold">✓ ${escapeHtml(p._resultText || "Đã thực thi")}</div>`
            : `<button type="button" ${busy ? "disabled" : ""} onclick="executeAiOpsProposal(${mIdx}, ${pIdx})"
                class="w-full py-1.5 bg-[#059669] hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-[11px] font-semibold">
                ${busy ? "Đang thực thi..." : "Xác nhận thực thi"}
              </button>`}
        </div>
      `;
    }).join("");
    return `
      <div class="flex ${m.role === "user" ? "justify-end" : "justify-start"}">
        <div class="max-w-[90%] rounded-2xl px-3 py-2 text-xs whitespace-pre-line ${m.role === "user" ? "bg-[#059669] text-white" : "bg-white border border-slate-200 text-slate-800 shadow-2xs"}">
          <div>${escapeHtml(m.text)}</div>
          ${proposalsHtml}
        </div>
      </div>
    `;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

function pushAiOpsAssistant(text, extra = {}) {
  state.aiOpsMessages.push({ role: "assistant", text, ...extra });
  speakAiOpsText(text);
}

window.submitAiOpsFloat = async (e) => {
  e.preventDefault();
  if (state.aiOpsBusy) return;
  const input = document.getElementById("ai-ops-input");
  const prompt = String(input?.value || "").trim();
  if (!prompt) return;
  input.value = "";
  state.aiOpsMessages.push({ role: "user", text: prompt });
  state.aiOpsBusy = true;
  const btn = document.getElementById("ai-ops-send-btn");
  if (btn) btn.disabled = true;
  renderAiOpsFloatMessages();

  try {
    const lower = prompt.toLowerCase();
    const snap = buildPmsSnapshotForAi();

    if (lower === "hủy" || lower === "huy" || lower === "reset" || lower === "làm lại") {
      state.aiOpsDraft = null;
      pushAiOpsAssistant("Đã hủy bản nháp hiện tại. Anh/chị cần hỗ trợ gì tiếp ạ?");
      return;
    }

    const roomMatch = prompt.match(/\b(?:phòng|p\.?)\s*(\d{3,4})\b/i) || (state.aiOpsDraft?.step === "room" ? prompt.match(/\b(\d{3,4})\b/) : null);
    const phoneMatch = prompt.match(/\b(0\d{8,10})\b/);
    const depositMatch = prompt.match(/(?:cọc|đặt cọc)\s*([0-9.,]+\s*(?:k|tr|trieu|triệu|nghìn|nghin|đ|vnd)?)/i);
    const dates = extractSmartDateRange(prompt);
    const guestName = extractSmartGuestName(prompt, state.aiOpsDraft?.step === "guestName");
    const skipPhone = state.aiOpsDraft?.step === "phone" && /bỏ qua|bo qua|không có|ko có|chưa có/i.test(lower);

    if (lower.includes("tổng kết") || lower.includes("báo cáo") || lower.includes("doanh thu")) {
      pushAiOpsAssistant(
        `Hôm nay (${snap.todayISO}):\n• Phòng trống: ${snap.availableCount} (${snap.availableRooms.join(", ") || "hết"})\n• Đang có khách: ${snap.occupiedRooms.length}\n• Chờ dọn: ${snap.dirtyRooms.length}\n• Đặt trước chờ nhận: ${snap.pendingBookings.length}\n• Thu / Chi hôm nay: ${fmtMoney(snap.todayIncome)} / ${fmtMoney(snap.todayExpense)}`
      );
      return;
    }

    const isCheckAvail = /kiểm tra|còn trống|trống không|phòng trống|còn phòng/i.test(lower) && !/đặt\s+(?:phòng|p)/i.test(lower);
    if (isCheckAvail) {
      const startISO = dates.checkInDate || snap.todayISO;
      const endISO = dates.checkOutDate || addDaysISO(startISO, 1);
      const avail = getAvailableRoomsContext(startISO, endISO);
      const roomList = avail.length
        ? avail.map((r) => `• P.${r.number} (${r.type}) - ${fmtMoney(r.priceDay)}/ngày`).join("\n")
        : "Không còn phòng trống nào trong khoảng ngày này.";
      pushAiOpsAssistant(
        `Kiểm tra phòng trống từ ${startISO} → ${endISO}:\n${avail.length ? `Còn ${avail.length} phòng trống:\n` : ""}${roomList}\n\nAnh/chị muốn đặt phòng nào thì nhắn số phòng (VD: "đặt P.${avail[0]?.number || "201"}") nhé ạ!`
      );
      return;
    }

    const isStartingBooking = /đặt\s*(?:phòng|p\.?|\d)|booking|giữ phòng/i.test(lower);
    const isCorrecting = /không phải|ko phải|sửa|đổi tên|tên là/i.test(lower);
    if (!state.aiOpsDraft && (isStartingBooking || isCorrecting)) {
      const lastProp = [...state.aiOpsMessages].reverse().find((m) => m.proposals?.length)?.proposals?.[0];
      if (isCorrecting && lastProp && !lastProp._done) {
        state.aiOpsDraft = { ...lastProp, step: "" };
      } else {
        state.aiOpsDraft = {
          type: "create_booking",
          roomNumber: "",
          guestName: "",
          phone: "",
          checkInDate: "",
          checkOutDate: "",
          deposit: 0,
          depositMethod: "Chuyển khoản",
          collectDepositNow: false,
          step: ""
        };
      }
    }

    if (state.aiOpsDraft) {
      const d = state.aiOpsDraft;
      if (roomMatch) d.roomNumber = roomMatch[1];
      if (guestName) d.guestName = guestName;
      if (phoneMatch) d.phone = phoneMatch[1];
      else if (skipPhone) d.phone = "Không có";
      if (dates.checkInDate) {
        d.checkInDate = dates.checkInDate;
        d.checkOutDate = dates.checkOutDate || addDaysISO(dates.checkInDate, 1);
      }
      if (depositMatch) {
        d.deposit = parseVietnameseAmount(depositMatch[1]);
        d.depositAsked = true;
        d.collectDepositNow = d.deposit > 0;
      } else if (d.step === "deposit") {
        if (/bỏ qua|bo qua|không cọc|ko cọc|chưa cọc|0\s*đ?$/i.test(lower)) {
          d.deposit = 0;
          d.depositAsked = true;
          d.collectDepositNow = false;
        } else {
          const amt = parseVietnameseAmount(prompt);
          if (amt > 0) {
            d.deposit = amt;
            d.depositAsked = true;
            d.collectDepositNow = true;
          }
        }
      }

      if (!d.checkInDate) {
        d.step = "dates";
        pushAiOpsAssistant(`Dạ${d.roomNumber ? ` đặt P.${d.roomNumber}` : ""}. Khách dự kiến ở từ ngày nào đến ngày nào ạ?`);
        return;
      }

      if (!d.roomNumber) {
        d.step = "room";
        const avail = getAvailableRoomsContext(d.checkInDate, d.checkOutDate);
        const list = avail.slice(0, 6).map((r) => `• P.${r.number} (${r.type}) - ${fmtMoney(r.priceDay)}/ngày`).join("\n");
        pushAiOpsAssistant(
          avail.length
            ? `Từ ${d.checkInDate} → ${d.checkOutDate} còn trống:\n${list}\nAnh/chị chọn phòng số mấy ạ?`
            : `Rất tiếc từ ${d.checkInDate} → ${d.checkOutDate} đã hết phòng trống. Anh/chị đổi ngày khác giúp em nhé!`
        );
        return;
      }

      const roomKey = findRoomKeyByNumber(d.roomNumber);
      const roomObj = roomKey ? state.rooms[roomKey] : null;
      if (!roomObj) {
        d.roomNumber = "";
        d.step = "room";
        pushAiOpsAssistant("Không tìm thấy phòng đó trong hệ thống. Anh/chị nhập lại số phòng (VD: 201) ạ.");
        return;
      }

      const check = checkRoomAvailabilityForRange(roomObj, d.checkInDate, d.checkOutDate);
      if (!check.available) {
        const oldRoom = d.roomNumber;
        d.roomNumber = "";
        d.step = "room";
        const alt = getAvailableRoomsContext(d.checkInDate, d.checkOutDate).slice(0, 4);
        pushAiOpsAssistant(
          `P.${oldRoom} không trống (${check.reason}).\nGợi ý phòng trống thay thế:\n${alt.map((r) => `• P.${r.number} (${r.type}) - ${fmtMoney(r.priceDay)}/ngày`).join("\n") || "Không còn phòng trống."}\nAnh/chị đổi sang phòng nào ạ?`
        );
        return;
      }

      if (!d.guestName) {
        d.step = "guestName";
        pushAiOpsAssistant(`Dạ P.${d.roomNumber} (${d.checkInDate} → ${d.checkOutDate}) còn trống! Cho em xin tên khách đặt phòng ạ?`);
        return;
      }

      if (!d.phone) {
        d.step = "phone";
        pushAiOpsAssistant(`Đã ghi nhận khách ${d.guestName}. Cho em xin số điện thoại hoặc nói "bỏ qua" ạ?`);
        return;
      }

      if (!d.depositAsked) {
        d.step = "deposit";
        pushAiOpsAssistant("Khách có đặt cọc trước không ạ? Nói số tiền (VD: 500k) hoặc nói \"bỏ qua\".");
        return;
      }

      const proposal = {
        type: "create_booking",
        roomNumber: d.roomNumber,
        guestName: d.guestName,
        phone: d.phone === "Không có" ? "" : d.phone,
        checkInDate: d.checkInDate,
        checkOutDate: d.checkOutDate,
        deposit: Number(d.deposit || 0),
        depositMethod: d.depositMethod || "Chuyển khoản",
        collectDepositNow: Boolean(d.collectDepositNow)
      };
      state.aiOpsDraft = null;
      pushAiOpsAssistant("Đã đủ thông tin! Anh/chị kiểm tra lại và bấm xác nhận đặt phòng nhé:", { proposals: [proposal] });
      return;
    }

    pushAiOpsAssistant(
      "Em có thể giúp anh/chị:\n• Kiểm tra phòng trống (VD: \"còn phòng trống 25-27 không?\")\n• Đặt phòng từng bước (bấm Mic hoặc gõ \"đặt phòng\")\n• Tổng kết hôm nay"
    );
  } finally {
    state.aiOpsBusy = false;
    if (btn) btn.disabled = false;
    renderAiOpsFloatMessages();
  }
};

window.executeAiOpsProposal = async (msgIdx, propIdx) => {
  const msg = state.aiOpsMessages[msgIdx];
  const p = msg?.proposals?.[propIdx];
  if (!p || p._done || state.aiOpsExecutingIdx !== null) return;
  const key = `${msgIdx}_${propIdx}`;
  state.aiOpsExecutingIdx = key;
  renderAiOpsFloatMessages();
  try {
    if (p.type === "check_in") {
      const roomKey = findRoomKeyByNumber(p.roomNumber);
      if (!roomKey) throw new Error(`Không tìm thấy phòng P.${p.roomNumber}`);
      const b = p.bookingId ? state.bookings[p.bookingId] : null;
      const room = await performCheckInRoom({
        roomId: roomKey,
        bookingId: b ? p.bookingId : null,
        guestName: p.guestName || b?.guestName || "Khách",
        phone: p.phone || b?.phone || "",
        cccd: b?.cccd || "",
        rentType: p.rentType || "day",
        deposit: Number(p.deposit ?? b?.deposit ?? 0),
        depositMethod: p.depositMethod || "Tiền mặt"
      });
      p._done = true;
      p._resultText = `Đã nhận phòng P.${room.number}`;
      showToast(p._resultText);
    } else {
      const created = await createBookingRecord({
        guestName: p.guestName || "Khách",
        phone: p.phone || "",
        roomNumber: p.roomNumber,
        checkInDate: p.checkInDate || toISODate(new Date()),
        checkOutDate: p.checkOutDate || addDaysISO(toISODate(new Date()), 1),
        deposit: Number(p.deposit || 0),
        depositMethod: p.depositMethod || "Chuyển khoản",
        collectDepositNow: Boolean(p.collectDepositNow && Number(p.deposit || 0) > 0),
        source: "ai_ops_assistant"
      });
      p._done = true;
      p._resultText = `Đã đặt P.${created.roomNumber} (${created.checkInDate} → ${created.checkOutDate})`;
      showToast(p._resultText);
    }
  } catch (err) {
    showToast("Lỗi thực thi: " + err.message, "error");
  } finally {
    state.aiOpsExecutingIdx = null;
    renderAiOpsFloatMessages();
  }
};

// Khởi chạy
setBookingViewMode("table");
ensureAiOpsFloatDom();
applyPermissions();
initFirebaseListeners();
renderAll();