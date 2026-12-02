const FIREBASE_VERSION = "13.0.0";
const APP_VARIANTS = Object.freeze({
  misu: {
    name: "미슈",
    symbol: "♥",
    themeColor: "#fff0f4",
    description: "미슈(Miss You), 연인과 다음 만남을 함께 기다리는 앱",
    manifest: "../../manifests/misu.webmanifest",
    icon: "../../assets/brand/dmddo-icon.svg",
    touchIcon: "../../assets/brand/dmddo-icon-192.png"
  },
  milli: {
    name: "밀리",
    symbol: "⌂",
    themeColor: "#fbf1e5",
    description: "밀리, 가족과 약속과 일정을 함께 나누는 앱",
    manifest: "../../manifests/milli.webmanifest",
    icon: "../../assets/brand/dmddo-icon-milli.svg",
    touchIcon: "../../assets/brand/dmddo-icon-milli-192.png"
  },
  mates: {
    name: "메이츠",
    symbol: "✦",
    themeColor: "#edf3ed",
    description: "메이츠, 친구와 약속과 일정을 함께 나누는 앱",
    manifest: "../../manifests/mates.webmanifest",
    icon: "../../assets/brand/dmddo-icon-mates.svg",
    touchIcon: "../../assets/brand/dmddo-icon-mates-192.png"
  }
});
const APP_MODE = "mates";
const scopedStorageKey = (key) => APP_MODE === "misu"
  ? key
  : key.replace(/^dmddo\./, `dmddo.${APP_MODE}.`);
const appProfileFields = (fields) => APP_MODE === "misu"
  ? fields
  : { pairings: { [APP_MODE]: fields } };
const LOCAL_MEETING_KEY = scopedStorageKey("dmddo.meetings");
const LEGACY_MEETING_KEY = scopedStorageKey("dmddo.meeting");
const LOCAL_CALENDAR_EVENTS_KEY = scopedStorageKey("dmddo.calendarEvents");
const LOCAL_NAME_KEY = scopedStorageKey("dmddo.displayName");
const ACTIVE_COUPLE_ID_KEY = scopedStorageKey("dmddo.activeCoupleId");
const LEGACY_GROUP_DATA_KEY = scopedStorageKey("dmddo.legacyGroupData");
const SYNCED_COUPLE_KEY = scopedStorageKey("dmddo.syncedCoupleId");
const SYNCED_CALENDAR_EVENTS_COUPLE_KEY = scopedStorageKey("dmddo.syncedCalendarEventsCoupleId");
const MAX_GROUP_MEMBERS = 20;
const $ = (id) => document.getElementById(id);

let initialActiveCoupleId = null;
let activeCoupleStorageError = null;
try {
  initialActiveCoupleId = localStorage.getItem(ACTIVE_COUPLE_ID_KEY);
} catch (error) {
  activeCoupleStorageError = error;
}
let meetings = readMeetings(
  storageKeyForCouple(LOCAL_MEETING_KEY, initialActiveCoupleId),
  storageKeyForCouple(LEGACY_MEETING_KEY, initialActiveCoupleId)
);
let calendarEvents = readCalendarEvents(storageKeyForCouple(
  LOCAL_CALENDAR_EVENTS_KEY,
  initialActiveCoupleId
));
let selectedDate = dateKey(getNextMeeting(meetings)?.dateTime || new Date());
let calendarMonth = monthStart(dateFromKey(selectedDate));
let app = null;
let backendReady = false;
let db = null;
let auth = null;
let functions = null;
let messaging = null;
let workerRegistration = null;
let currentUser = null;
let coupleId = initialActiveCoupleId;
let coupleIds = [];
let coupleMembers = [];
let coupleNames = [];
let unsubscribeCouple = null;
let unsubscribeEvents = null;
let unsubscribeMeetings = null;
let unsubscribeCalendarEvents = null;
let unsubscribeProposal = null;
let sharedMeetings = [];
let sharedCalendarEvents = [];
let currentProposal = null;
let legacyMeeting = null;
let coupleLoaded = false;
let calendarLoaded = false;
let calendarEventsLoaded = false;
let initialMeetings = [];
let initialCalendarEvents = [];
let migrationStarted = false;
let calendarEventsMigrationStarted = false;
let adjustingProposal = false;
let toastTimeout = 0;
let mapsPromise = null;
const formPanelCloseTimers = new WeakMap();
const formPanelAnimationFrames = new WeakMap();

function storageKeyForCouple(key, id = coupleId) {
  return APP_MODE === "mates" && id ? `${key}.group.${id}` : key;
}

function getSyncedGroupIds(key) {
  const stored = localStorage.getItem(key);
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    if (Array.isArray(parsed)) return parsed.filter((id) => typeof id === "string");
  } catch {
    return [stored];
  }
  return [];
}

function updateSyncedGroupIds(key, id, synced) {
  const ids = new Set(getSyncedGroupIds(key));
  if (synced) ids.add(id);
  else ids.delete(id);
  if (ids.size) localStorage.setItem(key, JSON.stringify([...ids]));
  else localStorage.removeItem(key);
}

function showMessage(message, isError = false) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.remove("visible"), 4200);
}

if (activeCoupleStorageError) {
  showMessage(`선택한 그룹을 불러오지 못했어요: ${activeCoupleStorageError.message}`, true);
}

function initializeAppSwitcher() {
  const variant = APP_VARIANTS[APP_MODE];
  const switcher = $("appSwitcher");
  const toggle = $("appSwitcherToggle");
  const menu = $("appSwitcherMenu");
  document.documentElement.dataset.appMode = APP_MODE;
  if (APP_MODE === "mates") {
    document.querySelectorAll("[data-mates-symbol]").forEach((icon) => {
      icon.textContent = icon.dataset.matesSymbol;
    });
    document.querySelectorAll("[data-mates-copy]").forEach((copy) => {
      copy.textContent = copy.dataset.matesCopy;
    });
  }
  document.title = variant.name;
  document.querySelector('meta[name="theme-color"]').content = variant.themeColor;
  document.querySelector('meta[name="description"]').content = variant.description;
  document.querySelector('link[rel="manifest"]').href = variant.manifest;
  document.querySelector('link[rel="icon"]').href = variant.icon;
  document.querySelector('link[rel="apple-touch-icon"]').href = variant.touchIcon;
  $("brandMark").textContent = variant.symbol;
  $("brandName").textContent = variant.name;
  toggle.setAttribute("aria-label", `앱 선택: ${variant.name}`);
  document.querySelectorAll("[data-app-mode-option]").forEach((option) => {
    if (option.dataset.appModeOption === APP_MODE) option.setAttribute("aria-current", "page");
    else option.removeAttribute("aria-current");
  });

  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!expanded));
    menu.hidden = expanded;
  });
  document.addEventListener("click", (event) => {
    if (switcher.contains(event.target)) return;
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus();
  });
}

function isValidMeeting(value) {
  return value && typeof value.dateTime === "string" &&
    Number.isFinite(new Date(value.dateTime).getTime()) &&
    typeof value.place === "string" &&
    (value.note === undefined || (typeof value.note === "string" && value.note.length <= 500));
}

function readMeetings(storageKey = LOCAL_MEETING_KEY, legacyKey = LEGACY_MEETING_KEY) {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) return parsed.filter(isValidMeeting);
      if (isValidMeeting(parsed)) return [parsed];
    }
    const legacy = localStorage.getItem(legacyKey);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (isValidMeeting(parsed)) return [parsed];
    }
    return [];
  } catch (error) {
    showMessage(`저장된 약속을 읽지 못했어요: ${error.message}`, true);
    return [];
  }
}

function isValidCalendarEvent(value) {
  const validDate = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key) && dateKey(dateFromKey(key)) === key;
  const validTime = (time) => typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  const hasStartTime = value?.startTime !== undefined;
  const hasEndTime = value?.endTime !== undefined;
  return value && typeof value.id === "string" &&
    typeof value.eventName === "string" && value.eventName.trim().length > 0 &&
    (value.note === undefined || (typeof value.note === "string" && value.note.length <= 500)) &&
    validDate(value.startDate) && validDate(value.endDate) &&
    value.startDate <= value.endDate &&
    hasStartTime === hasEndTime &&
    (!hasStartTime || (
      validTime(value.startTime) &&
      validTime(value.endTime) &&
      (value.startDate < value.endDate || value.startTime <= value.endTime)
    )) &&
    (value.time === undefined || validTime(value.time));
}

function readCalendarEvents(storageKey = LOCAL_CALENDAR_EVENTS_KEY) {
  try {
    const stored = localStorage.getItem(storageKey);
    const parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter(isValidCalendarEvent) : [];
  } catch (error) {
    showMessage(`저장된 일정을 읽지 못했어요: ${error.message}`, true);
    return [];
  }
}

function mergeCalendarEvents(...sources) {
  const byId = new Map();
  for (const source of sources) {
    for (const event of source) {
      if (isValidCalendarEvent(event)) byId.set(event.id, event);
    }
  }
  return [...byId.values()].sort((a, b) => a.startDate.localeCompare(b.startDate));
}

function storeCalendarEvents(nextEvents) {
  try {
    localStorage.setItem(storageKeyForCouple(LOCAL_CALENDAR_EVENTS_KEY), JSON.stringify(nextEvents));
    calendarEvents = nextEvents;
    return true;
  } catch (error) {
    showMessage(`일정을 기기에 저장하지 못했어요: ${error.message}`, true);
    return false;
  }
}

function getCalendarEventsForDate(key, source = calendarEvents) {
  return source.filter((event) => event.startDate <= key && event.endDate >= key);
}

function dateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateFromKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function monthStart(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function getNextMeeting(source = meetings) {
  const now = Date.now();
  return source
    .filter(isValidMeeting)
    .filter((item) => new Date(item.dateTime).getTime() > now)
    .sort((a, b) => new Date(a.dateTime) - new Date(b.dateTime))[0] || null;
}

function getMeetingForDate(key, source = meetings) {
  return source.find((item) => dateKey(item.dateTime) === key) || null;
}

function mergeMeetings(...sources) {
  const byDate = new Map();
  for (const source of sources) {
    for (const item of source) {
      if (isValidMeeting(item)) byDate.set(dateKey(item.dateTime), item);
    }
  }
  return [...byDate.values()].sort((a, b) => new Date(a.dateTime) - new Date(b.dateTime));
}

function storeMeetings(nextMeetings) {
  try {
    localStorage.setItem(storageKeyForCouple(LOCAL_MEETING_KEY), JSON.stringify(nextMeetings));
    localStorage.removeItem(storageKeyForCouple(LEGACY_MEETING_KEY));
    meetings = nextMeetings;
    return true;
  } catch (error) {
    showMessage(`약속을 기기에 저장하지 못했어요: ${error.message}`, true);
    return false;
  }
}

function currentName() {
  return $("displayName").value.trim() || "나";
}

function localTimeValue(isoDate) {
  const date = new Date(isoDate);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatMeetingDate(isoDate) {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "long",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(isoDate));
}

function renderMeeting() {
  const nextMeeting = getNextMeeting();
  if (nextMeeting) {
    $("meetingSummary").textContent = formatMeetingDate(nextMeeting.dateTime);
    $("meetingPlaceSummary").textContent = [
      nextMeeting.place || "장소를 추가해보세요",
      nextMeeting.note ? `메모: ${nextMeeting.note}` : ""
    ].filter(Boolean).join(" · ");
  } else {
    $("meetingSummary").textContent = "아직 정해진 약속이 없어요";
    $("meetingPlaceSummary").textContent = "캘린더에서 다음 만남을 정해보세요";
  }
  updateCountdown(nextMeeting);
}

function updateCountdown(nextMeeting = getNextMeeting()) {
  if (!nextMeeting) {
    $("countdownMessage").textContent = "약속 날짜를 함께 정해봐요.";
    ["days", "hours", "minutes", "seconds"].forEach((id) => { $(id).textContent = "--"; });
    return;
  }

  const remaining = new Date(nextMeeting.dateTime).getTime() - Date.now();
  if (!Number.isFinite(remaining)) {
    $("countdownMessage").textContent = "약속 시간을 다시 확인해주세요.";
    return;
  }
  if (remaining <= 0) {
    $("countdownMessage").textContent = "약속 시간이 되었어요. 즐거운 만남 보내요!";
    ["days", "hours", "minutes", "seconds"].forEach((id) => { $(id).textContent = "0"; });
    return;
  }

  const seconds = Math.floor(remaining / 1000);
  $("days").textContent = String(Math.floor(seconds / 86400)).padStart(2, "0");
  $("hours").textContent = String(Math.floor((seconds % 86400) / 3600)).padStart(2, "0");
  $("minutes").textContent = String(Math.floor((seconds % 3600) / 60)).padStart(2, "0");
  $("seconds").textContent = String(seconds % 60).padStart(2, "0");
  $("countdownMessage").textContent = "설레는 마음으로 기다리는 중";
}

function renderCalendar() {
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  $("calendarMonthLabel").textContent = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long"
  }).format(calendarMonth);
  const grid = $("calendarGrid");
  grid.replaceChildren();
  const offset = new Date(year, month, 1).getDay();
  const dayCount = new Date(year, month + 1, 0).getDate();
  for (let index = 0; index < offset; index += 1) {
    const empty = document.createElement("span");
    empty.className = "calendar-empty";
    empty.setAttribute("role", "presentation");
    grid.append(empty);
  }
  const today = dateKey(new Date());
  for (let day = 1; day <= dayCount; day += 1) {
    const key = dateKey(new Date(year, month, day));
    const button = document.createElement("button");
    button.className = "calendar-day";
    button.type = "button";
    button.dataset.date = key;
    button.setAttribute("role", "gridcell");
    button.setAttribute("aria-pressed", String(key === selectedDate));
    button.setAttribute("aria-label", new Intl.DateTimeFormat("ko-KR", {
      year: "numeric",
      month: "long",
      day: "numeric"
    }).format(dateFromKey(key)));
    button.textContent = String(day);
    if (key === today) button.classList.add("is-today");
    if (key === selectedDate) button.classList.add("is-selected");
    if (getMeetingForDate(key)) button.classList.add("has-meeting");
    if (getCalendarEventsForDate(key).length > 0) button.classList.add("has-calendar-event");
    grid.append(button);
  }
  const trailing = (7 - ((offset + dayCount) % 7)) % 7;
  for (let index = 0; index < trailing; index += 1) {
    const empty = document.createElement("span");
    empty.className = "calendar-empty";
    empty.setAttribute("role", "presentation");
    grid.append(empty);
  }
  updateSelectedMeetingForm();
  updateCalendarRouteLink();
}

function updateSelectedMeetingForm() {
  const date = dateFromKey(selectedDate);
  $("selectedDateLabel").textContent = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long"
  }).format(date);
  const selectedMeeting = getMeetingForDate(selectedDate);
  if (document.activeElement !== $("meetingTime")) {
    if (!adjustingProposal) $("meetingTime").value = selectedMeeting ? localTimeValue(selectedMeeting.dateTime) : "";
  }
  if (document.activeElement !== $("meetingPlace")) {
    if (!adjustingProposal) $("meetingPlace").value = selectedMeeting?.place || "";
  }
  if (document.activeElement !== $("meetingNote")) {
    if (!adjustingProposal) $("meetingNote").value = selectedMeeting?.note || "";
  }
  $("deleteMeetingButton").hidden = !selectedMeeting;
  renderSelectedCalendarItems();
}

function renderSelectedCalendarItems() {
  const items = [];
  const meeting = getMeetingForDate(selectedDate);
  if (meeting) {
    items.push(`확정된 약속 · ${localTimeValue(meeting.dateTime)} · ${meeting.place}${meeting.note ? ` · 메모: ${meeting.note}` : ""}`);
  }
  for (const event of getCalendarEventsForDate(selectedDate)) {
    const start = formatCalendarDate(event.startDate);
    const end = formatCalendarDate(event.endDate);
    const range = event.startTime && event.endTime
      ? event.startDate === event.endDate
        ? `${start} ${event.startTime} ~ ${event.endTime}`
        : `${start} ${event.startTime} ~ ${end} ${event.endTime}`
      : event.startDate === event.endDate
        ? start
        : `${start} ~ ${end}`;
    items.push(`${event.eventName} · ${range}${event.time ? ` · ${event.time}` : ""}${event.note ? ` · 메모: ${event.note}` : ""}`);
  }
  $("selectedCalendarItems").textContent = items.length > 0 ? items.join("\n") : "등록된 일정이 없어요.";
}

function formatCalendarDate(key) {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "long",
    day: "numeric"
  }).format(dateFromKey(key));
}

function updateCalendarRouteLink() {
  const nextMeeting = getNextMeeting();
  $("googleMapsLink").hidden = !nextMeeting?.place;
  if (nextMeeting?.place) {
    const params = new URLSearchParams({
      api: "1",
      destination: nextMeeting.place,
      travelmode: "transit"
    });
    $("googleMapsLink").href = `https://www.google.com/maps/dir/?${params}`;
  }
}

function renderAllMeetings() {
  renderMeeting();
  renderCalendar();
}

function isFirebaseConfigured(config) {
  const firebase = config?.firebase;
  return Boolean(firebase?.apiKey && firebase?.authDomain && firebase?.projectId &&
    firebase?.appId && firebase?.messagingSenderId);
}

function renderConnection() {
  const connected = coupleMembers.length >= 2;
  const peerNames = coupleMembers
    .map((uid, index) => uid === currentUser?.uid ? null : coupleNames[index] || "멤버")
    .filter(Boolean);

  if (connected && APP_MODE === "mates") {
    const visibleNames = peerNames.slice(0, 3).join(", ");
    const remaining = Math.max(0, peerNames.length - 3);
    $("connectionStatus").textContent = `✦ ${coupleMembers.length}명 그룹 · ${visibleNames}${remaining ? ` 외 ${remaining}명` : ""}`;
    $("missYouButton").disabled = false;
    $("missYouHint").textContent = "누르면 그룹 멤버들에게 '까먹지마라' 알림을 보내요.";
  } else if (connected && APP_MODE === "milli") {
    $("connectionStatus").textContent = `💞 가족 ${coupleMembers.length}명이 함께 연결되어 있어요.`;
    $("missYouButton").disabled = false;
    $("missYouHint").textContent = "누르면 가족 그룹에 '보고 싶어' 알림을 보내요.";
  } else if (connected) {
    $("connectionStatus").textContent = `💞 ${peerNames[0] || "상대"}님과 연결되어 있어요.`;
    $("missYouButton").disabled = false;
    $("missYouHint").textContent = "누르면 상대에게 '보고 싶어' 알림을 보내요.";
  } else if (coupleId && backendReady) {
    $("connectionStatus").textContent = APP_MODE === "mates"
      ? "친구 그룹이 만들어졌어요. 초대 코드를 공유해 멤버를 초대하세요."
      : APP_MODE === "milli"
        ? "가족 공간이 만들어졌어요. 초대 코드를 공유해 가족을 초대하세요."
        : "초대 코드가 만들어졌어요. 코드를 상대에게 보내주세요.";
    $("missYouButton").disabled = true;
    $("missYouHint").textContent = "상대가 초대 코드로 연결하면 마음을 전할 수 있어요.";
  } else if (backendReady) {
    $("connectionStatus").textContent = APP_MODE === "mates"
      ? "친구 그룹을 만들거나 초대 코드로 참여하세요."
      : APP_MODE === "milli"
        ? "가족 공간을 만들거나 초대 코드로 참여하세요."
        : "초대 코드를 만들거나 상대의 코드를 입력해 연결하세요.";
    $("missYouButton").disabled = true;
    $("missYouHint").textContent = APP_MODE === "mates"
      ? "친구 그룹을 연결하면 보챌 수 있어요."
      : APP_MODE === "milli"
        ? "가족을 연결하면 마음을 바로 전할 수 있어요."
        : "상대를 연결하면 마음을 바로 전할 수 있어요.";
  } else {
    $("connectionStatus").textContent = "Firebase 설정 후 초대 코드를 만들 수 있어요.";
    $("missYouButton").disabled = true;
  }

  $("createInviteButton").disabled = !backendReady ||
    (APP_MODE === "misu" && Boolean(coupleId) && connected) ||
    (APP_MODE === "mates" && (!coupleId || coupleMembers.length >= MAX_GROUP_MEMBERS));
  $("createGroupButton").disabled = !backendReady;
  $("joinForm").querySelector("button").disabled = !backendReady ||
    (APP_MODE !== "mates" && Boolean(coupleId));
  $("notificationsButton").disabled = !backendReady || !coupleId || !messaging || !workerRegistration;
}

function canShareWithGroup() {
  return coupleMembers.length >= 2 && (APP_MODE !== "misu" || coupleMembers.length === 2);
}

function isProposalTarget(proposal, uid) {
  const targets = Array.isArray(proposal?.currentToUids)
    ? proposal.currentToUids
    : [proposal?.currentToUid];
  return Boolean(uid && targets.includes(uid));
}

async function refreshMateGroups(preferredId = coupleId) {
  if (APP_MODE !== "mates") return preferredId;
  const { doc, getDoc } = window.dmddoFirebase;
  const groups = await Promise.all(coupleIds.map(async (id) => {
    const snapshot = await getDoc(doc(db, "couples", id));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    const members = Array.isArray(data.members) ? data.members : [];
    if (data.appMode !== APP_MODE || !members.includes(currentUser?.uid)) return null;
    const memberNames = Array.isArray(data.memberNames) ? data.memberNames : [];
    const peers = members
      .map((uid, index) => uid === currentUser?.uid ? null : memberNames[index] || "멤버")
      .filter(Boolean);
    const description = peers.length
      ? `${peers.slice(0, 2).join(" · ")}${peers.length > 2 ? ` 외 ${peers.length - 2}명` : ""}`
      : "내 친구 그룹";
    return { id, label: `${description} (${members.length}명)` };
  }));
  coupleIds = groups.filter(Boolean).map((group) => group.id);
  const selector = $("groupSelector");
  selector.replaceChildren();
  groups.filter(Boolean).forEach((group) => {
    const option = document.createElement("option");
    option.value = group.id;
    option.textContent = group.label;
    selector.append(option);
  });
  const groupLabel = $("groupSelectorLabel");
  selector.hidden = coupleIds.length < 2;
  groupLabel.hidden = coupleIds.length < 2;

  let savedId = null;
  try {
    savedId = localStorage.getItem(ACTIVE_COUPLE_ID_KEY);
  } catch (error) {
    showMessage(`선택한 그룹을 불러오지 못했어요: ${error.message}`, true);
  }
  const selectedId = [preferredId, savedId, coupleIds[0]]
    .find((id) => id && coupleIds.includes(id)) || null;
  coupleId = selectedId;
  if (selectedId) {
    selector.value = selectedId;
    try {
      localStorage.setItem(ACTIVE_COUPLE_ID_KEY, selectedId);
    } catch (error) {
      showMessage(`선택한 그룹을 저장하지 못했어요: ${error.message}`, true);
    }
  }
  const currentUrl = new URL(window.location.href);
  if (currentUrl.searchParams.has("group")) {
    currentUrl.searchParams.delete("group");
    window.history.replaceState(null, "", currentUrl);
  }
  return selectedId;
}

function loadMateGroupLocalData(id) {
  if (APP_MODE !== "mates") return;
  const meetingsKey = storageKeyForCouple(LOCAL_MEETING_KEY, id);
  const legacyMeetingKey = storageKeyForCouple(LEGACY_MEETING_KEY, id);
  const eventsKey = storageKeyForCouple(LOCAL_CALENDAR_EVENTS_KEY, id);
  try {
    const hasGroupData = localStorage.getItem(meetingsKey) !== null ||
      localStorage.getItem(eventsKey) !== null;
    const legacyGroupId = localStorage.getItem(LEGACY_GROUP_DATA_KEY);
    if (!legacyGroupId) {
      if (!hasGroupData) {
        meetings = readMeetings(LOCAL_MEETING_KEY, LEGACY_MEETING_KEY);
        calendarEvents = readCalendarEvents(LOCAL_CALENDAR_EVENTS_KEY);
        localStorage.setItem(meetingsKey, JSON.stringify(meetings));
        localStorage.setItem(eventsKey, JSON.stringify(calendarEvents));
        localStorage.removeItem(LOCAL_MEETING_KEY);
        localStorage.removeItem(LEGACY_MEETING_KEY);
        localStorage.removeItem(LOCAL_CALENDAR_EVENTS_KEY);
      } else {
        meetings = readMeetings(meetingsKey, legacyMeetingKey);
        calendarEvents = readCalendarEvents(eventsKey);
      }
      localStorage.setItem(LEGACY_GROUP_DATA_KEY, id);
    } else {
      meetings = readMeetings(meetingsKey, legacyMeetingKey);
      calendarEvents = readCalendarEvents(eventsKey);
    }
  } catch (error) {
    showMessage(`그룹 일정을 불러오지 못했어요: ${error.message}`, true);
    meetings = readMeetings(meetingsKey, legacyMeetingKey);
    calendarEvents = readCalendarEvents(eventsKey);
  }
  renderAllMeetings();
}

function selectMateGroup(id) {
  if (!coupleIds.includes(id)) return;
  coupleId = id;
  $("invitePanel").hidden = true;
  try {
    localStorage.setItem(ACTIVE_COUPLE_ID_KEY, id);
  } catch (error) {
    showMessage(`선택한 그룹을 저장하지 못했어요: ${error.message}`, true);
  }
  subscribeToCouple(id);
  renderConnection();
}

function errorText(error) {
  if (error?.code === "permission-denied") return "권한이 없어요. Firebase 보안 규칙과 연결 상태를 확인해주세요.";
  if (error?.code === "unavailable") return "서비스에 연결할 수 없어요. 인터넷 연결을 확인해주세요.";
  if (error?.code === "resource-exhausted") return error.message || "잠시 후 다시 눌러주세요.";
  return error?.message || "알 수 없는 오류가 발생했어요.";
}

function subscribeToCouple(id) {
  unsubscribeCouple?.();
  unsubscribeEvents?.();
  unsubscribeMeetings?.();
  unsubscribeCalendarEvents?.();
  unsubscribeProposal?.();
  coupleId = id;
  loadMateGroupLocalData(id);
  coupleLoaded = false;
  coupleMembers = [];
  coupleNames = [];
  calendarLoaded = false;
  calendarEventsLoaded = false;
  migrationStarted = false;
  calendarEventsMigrationStarted = false;
  initialMeetings = [...meetings];
  initialCalendarEvents = [...calendarEvents];
  sharedMeetings = [];
  sharedCalendarEvents = [];
  currentProposal = null;
  legacyMeeting = null;
  renderProposalInbox();
  const { doc, onSnapshot, collection, query, orderBy, limit } = window.dmddoFirebase;
  const coupleRef = doc(db, "couples", id);

  unsubscribeCouple = onSnapshot(coupleRef, (snapshot) => {
    if (coupleId !== id) return;
    if (!snapshot.exists()) {
      coupleId = null;
      coupleMembers = [];
      coupleNames = [];
      renderConnection();
      showMessage("연결된 약속 공간을 찾지 못했어요.", true);
      return;
    }
    const data = snapshot.data();
    if ((data.appMode || "misu") !== APP_MODE) {
      coupleId = null;
      coupleMembers = [];
      coupleNames = [];
      renderConnection();
      showMessage("이 연결은 다른 앱 공간에 속해 있어요.", true);
      return;
    }
    coupleId = id;
    coupleMembers = data.members || [];
    coupleNames = data.memberNames || [];
    legacyMeeting = isValidMeeting(data.meeting) ? data.meeting : null;
    coupleLoaded = true;
    updateMeetingsFromCloud();
    reconcileInitialMeetings(id);
    renderConnection();
  }, (error) => showMessage(`약속 동기화 실패: ${errorText(error)}`, true));

  const eventsQuery = query(collection(db, "couples", id, "events"), orderBy("createdAt", "desc"), limit(10));
  let firstSnapshot = true;
  unsubscribeEvents = onSnapshot(eventsQuery, (snapshot) => {
    if (coupleId !== id) return;
    if (firstSnapshot) {
      firstSnapshot = false;
      return;
    }
    snapshot.docChanges().forEach((change) => {
      const event = change.doc.data();
      if (change.type === "added" && event.fromUid !== currentUser?.uid) {
        showMessage(`${event.fromName || "멤버"}님이 그룹에 까먹지 말라고 전했어요.`);
      }
    });
  }, (error) => showMessage(`알림 동기화 실패: ${errorText(error)}`, true));

  unsubscribeMeetings = onSnapshot(collection(db, "couples", id, "meetings"), (snapshot) => {
    if (coupleId !== id) return;
    sharedMeetings = snapshot.docs
      .map((meetingDoc) => ({ ...meetingDoc.data(), id: meetingDoc.id }))
      .filter(isValidMeeting);
    calendarLoaded = true;
    updateMeetingsFromCloud();
    reconcileInitialMeetings(id);
  }, (error) => showMessage(`캘린더 동기화 실패: ${errorText(error)}`, true));

  unsubscribeCalendarEvents = onSnapshot(collection(db, "couples", id, "calendarEvents"), (snapshot) => {
    if (coupleId !== id) return;
    sharedCalendarEvents = snapshot.docs
      .map((eventDoc) => ({ ...eventDoc.data(), id: eventDoc.id }))
      .filter(isValidCalendarEvent);
    calendarEventsLoaded = true;
    updateCalendarEventsFromCloud();
    reconcileInitialCalendarEvents(id);
  }, (error) => showMessage(`내 일정 동기화 실패: ${errorText(error)}`, true));

  unsubscribeProposal = onSnapshot(doc(db, "couples", id, "proposals", "current"), (snapshot) => {
    if (coupleId !== id) return;
    const wasPending = currentProposal?.status === "pending";
    currentProposal = snapshot.exists() ? snapshot.data() : null;
    if (wasPending && currentProposal?.status === "accepted" && currentProposal.currentOffer?.dateKey) {
      closeProposalForm();
      selectedDate = currentProposal.currentOffer.dateKey;
      calendarMonth = monthStart(dateFromKey(selectedDate));
      renderCalendar();
    }
    renderProposalInbox();
  }, (error) => showMessage(`약속 제안을 불러오지 못했어요: ${errorText(error)}`, true));
}

function updateMeetingsFromCloud() {
  if (!coupleLoaded || !calendarLoaded) return;
  const merged = mergeMeetings(sharedMeetings, legacyMeeting ? [legacyMeeting] : []);
  storeMeetings(merged);
  renderAllMeetings();
}

async function reconcileInitialMeetings(id) {
  if (!coupleLoaded || coupleMembers.length < 2 || !calendarLoaded || migrationStarted) return;
  migrationStarted = true;
  const { doc, updateDoc, serverTimestamp } = window.dmddoFirebase;
  try {
    const alreadySynced = getSyncedGroupIds(SYNCED_COUPLE_KEY).includes(id);
    const sourceMeetings = mergeMeetings(
      alreadySynced ? [] : initialMeetings,
      legacyMeeting ? [legacyMeeting] : []
    );
    if (sourceMeetings.length > 0) {
      const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
      await httpsCallable(functions, "migrateLegacyMeetings")({
        appMode: APP_MODE,
        coupleId: id,
        meetings: sourceMeetings.map((item) => ({
          dateKey: dateKey(item.dateTime),
          dateTime: item.dateTime,
          place: item.place,
          ...(item.note ? { note: item.note } : {})
        }))
      });
    }
    updateSyncedGroupIds(SYNCED_COUPLE_KEY, id, true);
    if (legacyMeeting) {
      await updateDoc(doc(db, "couples", id), {
        meeting: null,
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    migrationStarted = false;
    showMessage(`기존 약속을 캘린더로 옮기지 못했어요: ${errorText(error)}`, true);
  }
}

function updateCalendarEventsFromCloud() {
  if (!calendarEventsLoaded) return;
  storeCalendarEvents(mergeCalendarEvents(sharedCalendarEvents));
  renderCalendar();
}

async function reconcileInitialCalendarEvents(id) {
  if (!coupleLoaded || !calendarEventsLoaded || calendarEventsMigrationStarted) return;
  calendarEventsMigrationStarted = true;
  const { doc, setDoc, serverTimestamp } = window.dmddoFirebase;
  try {
    const alreadySynced = getSyncedGroupIds(SYNCED_CALENDAR_EVENTS_COUPLE_KEY).includes(id);
    if (!alreadySynced) {
      for (const event of initialCalendarEvents) {
        if (!sharedCalendarEvents.some((shared) => shared.id === event.id)) {
          await setDoc(doc(db, "couples", id, "calendarEvents", event.id), {
            eventName: event.eventName,
            startDate: event.startDate,
            endDate: event.endDate,
            ...(event.startTime ? { startTime: event.startTime, endTime: event.endTime } : {}),
            ...(event.time ? { time: event.time } : {}),
            ...(event.note ? { note: event.note } : {}),
            createdBy: currentUser.uid,
            updatedAt: serverTimestamp()
          });
        }
      }
    }
    updateSyncedGroupIds(SYNCED_CALENDAR_EVENTS_COUPLE_KEY, id, true);
  } catch (error) {
    calendarEventsMigrationStarted = false;
    showMessage(`저장된 일정을 공유하지 못했어요: ${errorText(error)}`, true);
  }
}

async function initializeFirebase() {
  const config = globalThis.DMDDO_CONFIG;
  if (!isFirebaseConfigured(config)) {
    renderConnection();
    return;
  }

  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/`;
  try {
    const [appSdk, authSdk, firestoreSdk, functionsSdk, messagingSdk] = await Promise.all([
      import(`${base}firebase-app.js`),
      import(`${base}firebase-auth.js`),
      import(`${base}firebase-firestore.js`),
      import(`${base}firebase-functions.js`),
      import(`${base}firebase-messaging.js`)
    ]);
    const firebaseApp = appSdk.initializeApp(config.firebase);
    app = firebaseApp;
    auth = authSdk.getAuth(firebaseApp);
    db = firestoreSdk.getFirestore(firebaseApp);
    functions = functionsSdk.getFunctions(firebaseApp, "asia-northeast3");
    window.dmddoFirebase = firestoreSdk;

    if (!auth.currentUser) await authSdk.signInAnonymously(auth);
    currentUser = auth.currentUser;
    if (!currentUser) throw new Error("로그인 세션을 만들지 못했어요.");

    let supported = false;
    try {
      supported = await messagingSdk.isSupported();
    } catch (error) {
      showMessage(`이 브라우저의 푸시 지원을 확인하지 못했어요: ${errorText(error)}`, true);
    }
    if (supported) {
      messaging = messagingSdk.getMessaging(firebaseApp);
      messagingSdk.onMessage(messaging, (payload) => {
        const notificationMode = payload.data?.appMode;
        if (notificationMode && APP_VARIANTS[notificationMode] && notificationMode !== APP_MODE) {
          showMessage(`${APP_VARIANTS[notificationMode].name}에 새 알림이 도착했어요.`);
          return;
        }
        const title = payload.data?.title || "새 알림";
        const body = payload.data?.body;
        showMessage(body ? `${title} ${body}` : title);
      });
    }

    try {
      if ("serviceWorker" in navigator) {
        workerRegistration = await navigator.serviceWorker.register("./firebase-messaging-sw.js");
      }
    } catch (error) {
      showMessage(`푸시 준비 실패: ${errorText(error)}`, true);
    }

    const userRef = firestoreSdk.doc(db, "users", currentUser.uid);
    const profile = await firestoreSdk.getDoc(userRef);
    const profileData = profile.exists() ? profile.data() : {};
    const appProfile = APP_MODE === "misu"
      ? profileData
      : profileData.pairings?.[APP_MODE] || {};
    if (appProfile.displayName) $("displayName").value = appProfile.displayName;
    backendReady = true;
    if (APP_MODE === "mates") {
      coupleIds = Array.isArray(appProfile.coupleIds)
        ? [...new Set(appProfile.coupleIds.filter((id) => typeof id === "string" && id))]
        : [];
      if (appProfile.coupleId && !coupleIds.includes(appProfile.coupleId)) {
        coupleIds.push(appProfile.coupleId);
      }
      coupleId = await refreshMateGroups(new URLSearchParams(window.location.search).get("group"));
    } else {
      coupleId = appProfile.coupleId || null;
    }
    if (coupleId) subscribeToCouple(coupleId);
    renderConnection();
  } catch (error) {
    app = null;
    backendReady = false;
    db = null;
    auth = null;
    functions = null;
    messaging = null;
    renderConnection();
    showMessage(`Firebase 연결 실패: ${errorText(error)}`, true);
  }
}

async function saveDisplayName() {
  const name = currentName();
  try {
    localStorage.setItem(LOCAL_NAME_KEY, name);
  } catch (error) {
    showMessage(`이름을 기기에 저장하지 못했어요: ${error.message}`, true);
    return;
  }
  if (backendReady && currentUser) {
    try {
      const { doc, setDoc } = window.dmddoFirebase;
      await setDoc(doc(db, "users", currentUser.uid), appProfileFields({ displayName: name }), { merge: true });
    } catch (error) {
      showMessage(`이름 동기화 실패: ${errorText(error)}`, true);
      return;
    }
  }
  showMessage("이름을 저장했어요.");
}

function setProposalFormMode(isAdjusting) {
  adjustingProposal = isAdjusting;
  $("proposalHeading").textContent = isAdjusting ? "제안 조정하기" : "약속 제안하기";
  $("meetingSubmitButton").textContent = isAdjusting ? "조율안 보내기" : "약속 제안 보내기";
}

function setFormPanelOpen(panel, isOpen) {
  const closeTimer = formPanelCloseTimers.get(panel);
  if (closeTimer) window.clearTimeout(closeTimer);
  formPanelCloseTimers.delete(panel);
  const animationFrame = formPanelAnimationFrames.get(panel);
  if (animationFrame) window.cancelAnimationFrame(animationFrame);
  formPanelAnimationFrames.delete(panel);
  panel.dataset.open = String(isOpen);
  const actionButtonId = panel.id === "proposalFormPanel"
    ? "showProposalFormButton"
    : "showScheduleFormButton";
  const actionButton = $(actionButtonId);
  actionButton.classList.toggle("is-selected", isOpen);
  actionButton.setAttribute("aria-expanded", String(isOpen));

  if (isOpen) {
    panel.hidden = false;
    panel.style.height = "";
    panel.classList.remove("is-closing");
    panel.classList.remove("is-open");
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      panel.classList.add("is-open");
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      formPanelAnimationFrames.delete(panel);
      if (panel.dataset.open === "true") panel.classList.add("is-open");
    });
    formPanelAnimationFrames.set(panel, frame);
    return;
  }

  panel.classList.remove("is-open");
  if (panel.hidden || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    panel.hidden = true;
    panel.style.height = "";
    panel.classList.remove("is-closing");
    return;
  }
  panel.style.height = `${panel.getBoundingClientRect().height}px`;
  panel.classList.add("is-closing");
  const frame = window.requestAnimationFrame(() => {
    formPanelAnimationFrames.delete(panel);
    if (panel.dataset.open === "false") panel.style.height = "0px";
  });
  formPanelAnimationFrames.set(panel, frame);
  const timer = window.setTimeout(() => {
    if (panel.dataset.open !== "true") {
      panel.hidden = true;
      panel.style.height = "";
      panel.classList.remove("is-closing");
    }
    formPanelCloseTimers.delete(panel);
  }, 460);
  formPanelCloseTimers.set(panel, timer);
}

function isFormPanelOpen(panel) {
  return panel.dataset.open === "true";
}

function openProposalForm() {
  const proposalPanel = $("proposalFormPanel");
  if (isFormPanelOpen(proposalPanel)) {
    closeProposalForm();
    return;
  }
  setFormPanelOpen($("scheduleFormPanel"), false);
  setFormPanelOpen(proposalPanel, true);
  setProposalFormMode(false);
  updateSelectedMeetingForm();
  proposalPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function openScheduleForm() {
  const schedulePanel = $("scheduleFormPanel");
  if (isFormPanelOpen(schedulePanel)) {
    setFormPanelOpen(schedulePanel, false);
    return;
  }
  setFormPanelOpen($("proposalFormPanel"), false);
  setProposalFormMode(false);
  setFormPanelOpen(schedulePanel, true);
  $("scheduleStartDateTime").value = `${selectedDate}T09:00`;
  $("scheduleEndDateTime").value = `${selectedDate}T10:00`;
  $("scheduleName").value = "";
  $("scheduleNote").value = "";
  schedulePanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function closeProposalForm() {
  setFormPanelOpen($("proposalFormPanel"), false);
  setProposalFormMode(false);
  renderProposalInbox();
}

function renderProposalInbox() {
  const inbox = $("proposalInbox");
  inbox.replaceChildren();
  const proposal = currentProposal;
  if (adjustingProposal &&
      (!proposal || proposal.status !== "pending" || !isProposalTarget(proposal, currentUser?.uid))) {
    setFormPanelOpen($("proposalFormPanel"), false);
    setProposalFormMode(false);
  }
  const incoming = isProposalTarget(proposal, currentUser?.uid);
  if (!proposal || proposal.status !== "pending" || !canShareWithGroup() ||
      (!incoming && proposal.currentFromUid !== currentUser?.uid)) {
    inbox.hidden = true;
    return;
  }

  const offer = proposal.currentOffer;
  if (!offer || !isValidMeeting({ dateTime: offer.dateTime, place: offer.place, note: offer.note })) {
    inbox.hidden = true;
    return;
  }
  const card = document.createElement("article");
  card.className = `card proposal-card ${incoming ? "proposal-incoming" : "proposal-outgoing"}`;
  const title = document.createElement("h2");
  title.textContent = incoming
    ? `${proposal.currentFromName || "상대"}님의 ${proposal.kind === "adjustment" ? "조율안" : "제안"}이에요!`
    : APP_MODE === "mates"
      ? `친구 그룹에 ${proposal.kind === "adjustment" ? "조율안" : "제안"}을 보냈어요`
      : `가족 그룹에 ${proposal.kind === "adjustment" ? "조율안" : "제안"}을 보냈어요`;
  card.append(title);
  const details = document.createElement("p");
  details.textContent = [
    formatMeetingDate(offer.dateTime),
    offer.place,
    offer.note ? `메모: ${offer.note}` : ""
  ].filter(Boolean).join("\n");
  card.append(details);

  if (incoming) {
    const actions = document.createElement("div");
    actions.className = "proposal-actions";
    const accept = document.createElement("button");
    accept.className = "button button-primary";
    accept.type = "button";
    accept.dataset.proposalAction = "accept";
    accept.textContent = "수락";
    const adjust = document.createElement("button");
    adjust.className = "button button-secondary";
    adjust.type = "button";
    adjust.dataset.proposalAction = "adjust";
    adjust.textContent = "조정";
    actions.append(accept, adjust);
    card.append(actions);
  } else {
    const waiting = document.createElement("p");
    waiting.className = "proposal-waiting";
    waiting.textContent = APP_MODE === "mates"
      ? "그룹 멤버의 답변을 기다리고 있어요."
      : "가족의 답변을 기다리고 있어요.";
    card.append(waiting);
  }
  inbox.append(card);
  inbox.hidden = false;
}

function openAdjustmentForm() {
  const offer = currentProposal?.currentOffer;
  if (!offer || !isProposalTarget(currentProposal, currentUser?.uid)) return;
  selectedDate = offer.dateKey || dateKey(offer.dateTime);
  calendarMonth = monthStart(dateFromKey(selectedDate));
  $("meetingTime").value = offer.time || localTimeValue(offer.dateTime);
  $("meetingPlace").value = offer.place;
  $("meetingNote").value = offer.note || "";
  setFormPanelOpen($("scheduleFormPanel"), false);
  setFormPanelOpen($("proposalFormPanel"), true);
  $("proposalInbox").hidden = true;
  setProposalFormMode(true);
  renderCalendar();
  $("proposalFormPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function submitProposal(event) {
  event.preventDefault();
  if (!backendReady || !functions || !coupleId || !canShareWithGroup()) {
    showMessage("약속을 제안하려면 그룹에 다른 멤버가 참여해야 해요.", true);
    return;
  }
  const timeValue = $("meetingTime").value;
  const place = $("meetingPlace").value.trim();
  const note = $("meetingNote").value.trim();
  const date = new Date(`${selectedDate}T${timeValue}`);
  if (!timeValue || Number.isNaN(date.getTime()) || !place || note.length > 500) {
    showMessage("날짜, 시간, 장소와 메모를 확인해주세요.", true);
    return;
  }
  if (date.getTime() <= Date.now()) {
    showMessage("약속 시간은 현재보다 나중으로 정해주세요.", true);
    return;
  }

  const button = $("meetingSubmitButton");
  button.disabled = true;
  const wasAdjusting = adjustingProposal;
  try {
    const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
    const call = httpsCallable(functions, adjustingProposal ? "respondToMeetingProposal" : "proposeMeeting");
    const result = await call(adjustingProposal
      ? {
          appMode: APP_MODE,
          coupleId,
          proposalId: "current",
          action: "adjust",
          dateKey: selectedDate,
          dateTime: date.toISOString(),
          time: timeValue,
          place,
          note
        }
      : { appMode: APP_MODE, coupleId, dateKey: selectedDate, dateTime: date.toISOString(), time: timeValue, place, note });
    closeProposalForm();
    showMessage(result.data.delivered
      ? wasAdjusting ? "조율안을 보냈어요." : "약속 제안과 알림을 보냈어요."
      : wasAdjusting
        ? "조율안은 보냈지만 푸시 알림은 전송되지 않았어요."
        : "제안은 보냈지만 푸시 알림은 전송되지 않았어요.");
  } catch (error) {
    showMessage(`약속 제안을 보내지 못했어요: ${errorText(error)}`, true);
  } finally {
    button.disabled = false;
  }
}

async function addCalendarEvent(event) {
  event.preventDefault();
  const startDateTime = $("scheduleStartDateTime").value;
  const endDateTime = $("scheduleEndDateTime").value;
  const eventName = $("scheduleName").value.trim();
  const dateTimePattern = /^(\d{4}-\d{2}-\d{2})T(([01]\d|2[0-3]):[0-5]\d)$/;
  const start = dateTimePattern.exec(startDateTime);
  const end = dateTimePattern.exec(endDateTime);
  if (!start || !end || !eventName || startDateTime > endDateTime ||
      dateKey(dateFromKey(start[1])) !== start[1] ||
      dateKey(dateFromKey(end[1])) !== end[1]) {
    showMessage("시작·종료 날짜와 시간, 일정 이름을 확인해주세요.", true);
    return;
  }
  const note = $("scheduleNote").value.trim();
  if (note.length > 500) {
    showMessage("메모는 500자 이내로 입력해주세요.", true);
    return;
  }
  const id = globalThis.crypto?.randomUUID?.() ||
    `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const calendarEvent = {
    id,
    eventName,
    startDate: start[1],
    startTime: start[2],
    endDate: end[1],
    endTime: end[2],
    ...(note ? { note } : {})
  };
  if (!storeCalendarEvents(mergeCalendarEvents(calendarEvents, [calendarEvent]))) return;
  renderCalendar();
  setFormPanelOpen($("scheduleFormPanel"), false);

  if (backendReady && coupleId) {
    try {
      const { doc, setDoc, serverTimestamp } = window.dmddoFirebase;
      await setDoc(doc(db, "couples", coupleId, "calendarEvents", id), {
        eventName,
        startDate: start[1],
        startTime: start[2],
        endDate: end[1],
        endTime: end[2],
        ...(note ? { note } : {}),
        createdBy: currentUser.uid,
        updatedAt: serverTimestamp()
      });
      showMessage("일정을 친구 그룹의 캘린더에 추가했어요.");
    } catch (error) {
      initialCalendarEvents = mergeCalendarEvents(initialCalendarEvents, [calendarEvent]);
      calendarEventsMigrationStarted = false;
      updateSyncedGroupIds(SYNCED_CALENDAR_EVENTS_COUPLE_KEY, coupleId, false);
      showMessage(`이 기기에는 추가했지만 그룹과 공유하지 못했어요: ${errorText(error)}`, true);
    }
  } else {
    showMessage("이 기기의 캘린더에 일정을 추가했어요. 그룹과 공유하려면 연결해주세요.");
  }
}

async function respondToProposal(action) {
  if (!backendReady || !functions || !currentProposal) return;
  if (action === "adjust") {
    openAdjustmentForm();
    return;
  }
  const buttons = $("proposalInbox").querySelectorAll("button");
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
    const result = await httpsCallable(functions, "respondToMeetingProposal")({
      appMode: APP_MODE,
      coupleId,
      proposalId: "current",
      action: "accept"
    });
    showMessage(result.data.delivered
      ? "수락했어요. 약속을 캘린더에 저장하고 그룹에 알렸어요."
      : "약속을 캘린더에 저장했어요. 그룹 푸시 알림은 전송되지 않았어요.");
  } catch (error) {
    showMessage(`제안에 응답하지 못했어요: ${errorText(error)}`, true);
    buttons.forEach((button) => { button.disabled = false; });
  }
}

async function deleteMeeting() {
  const existing = getMeetingForDate(selectedDate);
  if (!existing) return;
  const updatedMeetings = meetings.filter((item) => dateKey(item.dateTime) !== selectedDate);
  if (!storeMeetings(updatedMeetings)) return;
  renderAllMeetings();
  if (backendReady && coupleId) {
    try {
      const { doc, deleteDoc, updateDoc, serverTimestamp } = window.dmddoFirebase;
      await deleteDoc(doc(db, "couples", coupleId, "meetings", selectedDate));
      if (legacyMeeting && dateKey(legacyMeeting.dateTime) === selectedDate) {
        await updateDoc(doc(db, "couples", coupleId), {
          meeting: null,
          updatedAt: serverTimestamp()
        });
      }
      showMessage("캘린더에서 약속을 삭제했어요.");
    } catch (error) {
      showMessage(`이 기기에서는 삭제했지만 그룹과 동기화하지 못했어요: ${errorText(error)}`, true);
    }
  } else {
    showMessage("이 날짜의 약속을 삭제했어요.");
  }
}

async function createInvite(createNewGroup = false) {
  if (!backendReady || !functions) {
    showMessage("Firebase 설정이 필요해요.", true);
    return;
  }
  const button = $(createNewGroup ? "createGroupButton" : "createInviteButton");
  button.disabled = true;
  try {
    const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
    const request = { appMode: APP_MODE, displayName: currentName() };
    if (APP_MODE === "mates") {
      request.newGroup = createNewGroup;
      if (!createNewGroup && coupleId) request.coupleId = coupleId;
    }
    const result = await httpsCallable(functions, "createPairInvite")(request);
    if (APP_MODE === "mates") {
      coupleIds = Array.isArray(result.data.coupleIds)
        ? [...new Set(result.data.coupleIds)]
        : [...new Set([...coupleIds, result.data.coupleId])];
      coupleId = result.data.coupleId;
      await refreshMateGroups(result.data.coupleId);
    } else {
      coupleId = result.data.coupleId;
    }
    $("inviteCodeDisplay").textContent = result.data.code;
    $("invitePanel").hidden = false;
    subscribeToCouple(coupleId);
    renderConnection();
    showMessage(createNewGroup
      ? "친구 그룹을 만들었어요. 초대 코드를 공유해 멤버를 초대하세요."
      : "초대 코드를 만들었어요. 그룹에 초대할 사람에게 공유해주세요.");
  } catch (error) {
    button.disabled = false;
    renderConnection();
    showMessage(`초대 코드 생성 실패: ${errorText(error)}`, true);
  }
}

async function joinWithInvite(event) {
  event.preventDefault();
  if (!backendReady || !functions) {
    showMessage("Firebase 설정이 필요해요.", true);
    return;
  }
  const code = $("inviteCode").value.trim().toUpperCase();
  if (!/^[A-F0-9]{12}$/.test(code)) {
    showMessage("초대 코드는 영문과 숫자 12자리예요.", true);
    return;
  }
  const button = $("joinForm").querySelector("button");
  button.disabled = true;
  try {
    const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
    const result = await httpsCallable(functions, "joinPair")({ appMode: APP_MODE, code, displayName: currentName() });
    if (APP_MODE === "mates") {
      coupleIds = Array.isArray(result.data.coupleIds)
        ? [...new Set(result.data.coupleIds)]
        : [...new Set([...coupleIds, result.data.coupleId])];
      coupleId = result.data.coupleId;
      await refreshMateGroups(result.data.coupleId);
    } else {
      coupleId = result.data.coupleId;
    }
    $("inviteCode").value = "";
    $("invitePanel").hidden = true;
    subscribeToCouple(coupleId);
    renderConnection();
    showMessage("친구 그룹에 참여했어요 ✦");
  } catch (error) {
    button.disabled = false;
    renderConnection();
    showMessage(`연결 실패: ${errorText(error)}`, true);
  }
}

async function enableNotifications() {
  if (!backendReady || !messaging || !currentUser || !globalThis.DMDDO_CONFIG?.vapidKey) {
    showMessage("Firebase Web Push 키 설정이 필요해요.", true);
    return;
  }
  if (!("Notification" in window) || !workerRegistration) {
    showMessage("이 브라우저에서는 푸시 알림을 사용할 수 없어요.", true);
    return;
  }
  if (Notification.permission === "denied") {
    showMessage("알림이 차단되어 있어요. 브라우저 설정에서 허용해주세요.", true);
    return;
  }
  const button = $("notificationsButton");
  button.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error("알림 권한을 허용해야 푸시를 받을 수 있어요.");
    const { getToken } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-messaging.js`);
    const token = await getToken(messaging, {
      vapidKey: globalThis.DMDDO_CONFIG.vapidKey,
      serviceWorkerRegistration: workerRegistration
    });
    if (!token) throw new Error("푸시 토큰을 만들지 못했어요. HTTPS와 Firebase Web Push 설정을 확인해주세요.");
    const { doc, setDoc } = window.dmddoFirebase;
    await setDoc(doc(db, "users", currentUser.uid), { fcmToken: token }, { merge: true });
    showMessage("알림 설정이 완료됐어요. 그룹 멤버가 까먹지마라를 누르면 알려드릴게요.");
  } catch (error) {
    showMessage(`알림 설정 실패: ${errorText(error)}`, true);
  } finally {
    renderConnection();
  }
}

async function sendMissYou() {
  if (!backendReady || !functions || !coupleId || coupleMembers.length < 2) {
    showMessage("친구 그룹에 다른 멤버가 참여한 뒤 사용할 수 있어요.", true);
    return;
  }
  const button = $("missYouButton");
  button.disabled = true;
  try {
    const { httpsCallable } = await import(`https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}/firebase-functions.js`);
    const result = await httpsCallable(functions, "sendMissYou")({ appMode: APP_MODE, coupleId });
    showMessage(result.data.delivered
      ? "그룹 멤버들에게 알림을 보냈어요 ✦"
      : "알림을 보냈어요. 그룹 멤버가 앱을 열면 확인할 수 있어요.");
  } catch (error) {
    showMessage(`전송 실패: ${errorText(error)}`, true);
  } finally {
    renderConnection();
  }
}

function loadMapsApi() {
  if (mapsPromise) return mapsPromise;
  const key = globalThis.DMDDO_CONFIG?.googleMapsApiKey;
  if (!key) return Promise.reject(new Error("Google Maps API 키를 설정해주세요."));

  mapsPromise = new Promise((resolve, reject) => {
    window.dmddoMapsReady = resolve;
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => reject(new Error("Google Maps 로딩 시간이 초과됐어요.")), 15000);
    const params = new URLSearchParams({
      key,
      loading: "async",
      callback: "dmddoMapsReady",
      v: "weekly"
    });
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Google Maps를 불러오지 못했어요."));
    };
    window.dmddoMapsReady = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    document.head.append(script);
  }).catch((error) => {
    mapsPromise = null;
    throw error;
  });
  return mapsPromise;
}

function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("이 브라우저에서는 위치 확인을 지원하지 않아요."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      maximumAge: 60000,
      timeout: 15000
    });
  });
}

async function showTravelTime(targetMeeting = getNextMeeting()) {
  const button = $("routeButton");
  const timeOutput = $("travelTime");
  const distanceOutput = $("travelDistance");
  if (!targetMeeting?.place) {
    showMessage("먼저 캘린더에 약속 장소를 저장해주세요.", true);
    return;
  }
  button.disabled = true;
  timeOutput.textContent = "현재 위치를 확인하고 있어요…";
  distanceOutput.textContent = "위치는 경로 계산에만 사용돼요.";
  try {
    await loadMapsApi();
    const position = await getCurrentPosition();
    const { Route } = await google.maps.importLibrary("routes");
    const { routes } = await Route.computeRoutes({
      origin: { lat: position.coords.latitude, lng: position.coords.longitude },
      destination: targetMeeting.place,
      travelMode: "TRANSIT",
      fields: ["durationMillis", "distanceMeters"]
    });
    const route = routes?.[0];
    if (!route || !Number.isFinite(route.durationMillis)) {
      throw new Error("대중교통 경로를 찾지 못했어요. 장소를 주소로 입력해보세요.");
    }
    const minutes = Math.max(1, Math.round(route.durationMillis / 60000));
    const kilometres = (route.distanceMeters / 1000).toFixed(1);
    timeOutput.textContent = `약 ${minutes}분`;
    distanceOutput.textContent = `대중교통 · 약 ${kilometres}km · 지금 출발 기준`;
  } catch (error) {
    const message = error.code === 1
      ? "위치 권한을 허용해야 이동 시간을 계산할 수 있어요."
      : error.code === 2
        ? "현재 위치를 확인하지 못했어요."
        : error.code === 3
          ? "위치 확인 시간이 초과됐어요. 다시 눌러주세요."
          : errorText(error);
    timeOutput.textContent = "이동 시간을 확인하지 못했어요";
    distanceOutput.textContent = message;
    showMessage(message, true);
  } finally {
    button.disabled = false;
  }
}

async function registerPwa() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    renderConnection();
    return;
  }
  try {
    workerRegistration = await navigator.serviceWorker.register("./firebase-messaging-sw.js");
    renderConnection();
  } catch (error) {
    showMessage(`앱 설치/푸시 준비 실패: ${errorText(error)}`, true);
  }
}

let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("installButton").hidden = false;
});

$("installButton").addEventListener("click", async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  $("installButton").hidden = true;
});

$("meetingForm").addEventListener("submit", submitProposal);
$("scheduleForm").addEventListener("submit", addCalendarEvent);
$("showProposalFormButton").addEventListener("click", openProposalForm);
$("showScheduleFormButton").addEventListener("click", openScheduleForm);
$("cancelProposalButton").addEventListener("click", closeProposalForm);
$("cancelScheduleButton").addEventListener("click", () => { setFormPanelOpen($("scheduleFormPanel"), false); });
$("proposalInbox").addEventListener("click", (event) => {
  const action = event.target.closest("button[data-proposal-action]")?.dataset.proposalAction;
  if (action) respondToProposal(action);
});
$("deleteMeetingButton").addEventListener("click", deleteMeeting);
$("calendarPrev").addEventListener("click", () => {
  calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1);
  renderCalendar();
});
$("calendarNext").addEventListener("click", () => {
  calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1);
  renderCalendar();
});
$("calendarGrid").addEventListener("click", (event) => {
  const dayButton = event.target.closest("button[data-date]");
  if (!dayButton) return;
  selectedDate = dayButton.dataset.date;
  calendarMonth = monthStart(dateFromKey(selectedDate));
  renderCalendar();
});
$("saveNameButton").addEventListener("click", saveDisplayName);
$("createInviteButton").addEventListener("click", () => createInvite(false));
$("createGroupButton").addEventListener("click", () => createInvite(true));
$("groupSelector").addEventListener("change", (event) => selectMateGroup(event.target.value));
$("joinForm").addEventListener("submit", joinWithInvite);
$("notificationsButton").addEventListener("click", enableNotifications);
$("missYouButton").addEventListener("click", sendMissYou);
$("routeButton").addEventListener("click", () => showTravelTime());
const tabDefinitions = [
  { tab: "tabHome", panel: "homePanel" },
  { tab: "tabCalendar", panel: "calendarPanel" },
  { tab: "tabChat", panel: "chatPanel" },
  { tab: "tabProfile", panel: "profilePanel" }
];
function activateTab(tabId, focus = false) {
  for (const [index, item] of tabDefinitions.entries()) {
    const active = item.tab === tabId;
    const tab = $(item.tab);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    tab.classList.toggle("is-active", active);
    $(item.panel).hidden = !active;
    if (active && focus) tab.focus();
    if (active && item.panel === "calendarPanel") renderCalendar();
  }
}
for (const [index, item] of tabDefinitions.entries()) {
  $(item.tab).addEventListener("click", () => activateTab(item.tab));
  $(item.tab).addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = tabDefinitions[(index + offset + tabDefinitions.length) % tabDefinitions.length];
    activateTab(next.tab, true);
  });
}
if (window.location.hash === "#calendar") activateTab("tabCalendar");
try {
  $("displayName").value = localStorage.getItem(LOCAL_NAME_KEY) || "";
} catch (error) {
  showMessage(`이름을 불러오지 못했어요: ${error.message}`, true);
}
$("displayName").addEventListener("change", saveDisplayName);
$("copyInviteButton").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("inviteCodeDisplay").textContent);
    showMessage("초대 코드를 복사했어요.");
  } catch (error) {
    showMessage(`복사 실패: ${errorText(error)}`, true);
  }
});

initializeAppSwitcher();
renderAllMeetings();
renderConnection();
registerPwa();
initializeFirebase();
window.setInterval(renderMeeting, 1000);
