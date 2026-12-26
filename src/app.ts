import { getState, loadBaseMobData, startRealtime, setOpenMobCardNo, setUserId, setLodestoneId, setCharacterName, setVerified, setAuthChecked, CONFIG, DOM, handleAppError, recalcIfStale, ensureAllMobsCalculated } from "./dataManager";
import { calculateRepop, formatDurationColon, formatMMDDHHmm, debounce, getEorzeaTime, getEorzeaMoonInfo, EORZEA_MINUTE_MS, getRemainingSec } from "./cal";
import { createMobCard, updateProgressBar, updateProgressText, updateExpandablePanel, updateMemoIcon, updateMobCount, updateMapOverlay, createSimpleMobItem, updateSimpleMobItem, initGlobalMagnifier, adjustMemoHeight, preloadMapImages, computeTimeLabel, getSpawnCountInfo } from "./mobCard";
import { getGroupKey, GROUP_LABELS, getSortedFilteredMobs, getFilteredMobs, invalidateFilterCache, invalidateSortCache, hasMobSortKeyChanged, rememberMobSortKeys } from "./mobSorter";
import { openAuthModal, openReportModal, initModal } from "./modal";
import { handleAreaFilterClick, initAppNav, togglePanel, closePanel, setActiveNavItem, checkAndNotify, updateErrorPanel, dismissSearch } from "./sidebar";
import { initializeAuth, getUserData, submitReport, submitMemo, toggleCrushStatus, isRealtimeConnected, isPrimaryRealtimeConnected, lastAuthFatalError } from "./server";
import "./perfProbe";
import { now as serverNow, startTimeSync, onTimeSynced } from "./servertime";
import { initTooltip } from "./tooltip";
import { Mob, RepopInfo } from "./types/mob";
import {
  maintenanceSignal,
  characterNameSignal,
  filterSignal,
  locationsSignal,
  initialDataLoadedChannel,
  criticalDataErrorChannel,
  mobUpdatedChannel,
  mobsBatchUpdatedChannel,
  mobsTickChannel,
  appNotifyChannel,
  realtimeStatusChannel
} from "./signals";
import { openUserManual } from "./readme";

// ─── 定数 ───────────────────────────────────────────────
const cardCache = new Map<string, Set<HTMLElement>>();

const visibleCards = new Set<string>();

const CULLED_CLASS_MAP: Record<string, string> = {
  "color-b1": "color-b1-culled",
  "color-b2": "color-b2-culled",
};

const UNCULLED_CLASS_MAP: Record<string, string> = {
  "color-b1-culled": "color-b1",
  "color-b2-culled": "color-b2",
};

let lastClickTime = 0;
let lastClickLocationId: string | null = null;
let locationEventsAttached = false;
let needsCatchUp = false;

// ─── 起動時の接続(認証・基礎データ)とローディング表示 ─────────────
const CONNECTION_NOTICE_TEXT = "情報の取得に時間がかかっています。再接続しています";
let connectionMonitorTimer: number | null = null;
let connectionNoticeEl: HTMLElement | null = null;

function waitOrOnline(ms: number): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener("online", done, { once: true });
  });
}

function applyUserData(userData: { lodestone_id: string; character_name: string } | null): void {
  if (userData && userData.lodestone_id) {
    setLodestoneId(userData.lodestone_id);
    setVerified(true);
    setCharacterName(userData.character_name || null);
  } else {
    setVerified(false);
    setLodestoneId(null);
    setCharacterName(null);
  }
}

async function authenticateWithRetry(): Promise<void> {
  let delay = 1000;
  for (let attempt = 0; ; attempt++) {
    try {
      const userId = await initializeAuth();
      if (userId) {
        setUserId(userId);
        applyUserData(await getUserData(userId));
        setAuthChecked(true);
        return;
      }
      if (lastAuthFatalError) {
        applyUserData(null);
        setAuthChecked(true);
        return;
      }
      if (attempt >= 2) {
        setAuthChecked(true);
      }
    } catch (err) {
      handleAppError(err, "認証確認失敗(再接続します)", false);
    }
    await waitOrOnline(delay);
    delay = Math.min(delay * 2, 30000);
  }
}

async function loadBaseWithRetry(): Promise<void> {
  let delay = 1000;
  for (let attempt = 0; ; attempt++) {
    const result = await loadBaseMobData(attempt);
    if (result === "ok" || result === "fatal") return;
    await waitOrOnline(delay);
    delay = Math.min(delay * 2, 15000);
  }
}

function isConnectionPending(): boolean {
  return getState().mobs.length === 0 || !isPrimaryRealtimeConnected();
}

function setConnectionNotice(show: boolean): void {
  if (show && !connectionNoticeEl) {
    connectionNoticeEl = document.createElement("div");
    connectionNoticeEl.id = "connection-notice";
    connectionNoticeEl.setAttribute("role", "status");
    connectionNoticeEl.textContent = CONNECTION_NOTICE_TEXT;
    document.body.appendChild(connectionNoticeEl);
  }
  connectionNoticeEl?.classList.toggle("hidden", !show);
}

function endLoadingScreen(): void {
  const overlay = DOM.loadingOverlay;
  if (!overlay || overlay.classList.contains("hidden")) return;
  console.warn("Loading timeout: Forcing UI display.");
  if (!getState().initialLoadComplete) {
    initialDataLoadedChannel.emit();
  }
  overlay.classList.add("hidden");
}

function stopConnectionMonitor(): void {
  if (connectionMonitorTimer !== null) {
    window.clearInterval(connectionMonitorTimer);
    connectionMonitorTimer = null;
  }
}

const LOADING_STEPS: Array<{ id: string; label: string; done: () => boolean }> = [
  { id: "base", label: "基礎データ", done: () => getState().mobs.length > 0 },
  { id: "sync", label: "最新データ", done: () => getState().initialLoadComplete && isPrimaryRealtimeConnected() }
];
const loadingStepEls: Record<string, HTMLElement> = {};

function buildLoadingDecor(): void {
  const overlay = DOM.loadingOverlay;
  if (!overlay || overlay.querySelector(".loading-steps li")) return;

  if (!overlay.querySelector(".loading-window")) {
    const legacyText = overlay.querySelector(".loading-text");
    const label = legacyText?.textContent?.trim() || "Loading...";
    legacyText?.remove();
    overlay.querySelector(".loading-spinner")?.remove();
    overlay.querySelector(".loading-gem")?.remove();

    const win = document.createElement("div");
    win.className = "loading-window";

    const row = document.createElement("div");
    row.className = "loading-materia-row";
    for (const color of ["green", "yellow", "red"]) {
      const m = document.createElement("span");
      m.className = `loading-materia is-${color}`;
      row.appendChild(m);
    }

    const text = document.createElement("span");
    text.className = "loading-text";
    text.textContent = label;

    win.append(row, text);
    overlay.insertBefore(win, overlay.firstChild);
  }

  let list = overlay.querySelector<HTMLElement>(".loading-steps");
  if (!list) {
    list = document.createElement("ul");
    list.className = "loading-steps";
    overlay.appendChild(list);
  }
  for (const step of LOADING_STEPS) {
    const li = document.createElement("li");
    li.className = "loading-step";
    const mark = document.createElement("span");
    mark.className = "loading-step-mark";
    const stepLabel = document.createElement("span");
    stepLabel.textContent = step.label;
    li.append(mark, stepLabel);
    list.appendChild(li);
    loadingStepEls[step.id] = li;
  }
}

function updateLoadingSteps(): void {
  for (const step of LOADING_STEPS) {
    const li = loadingStepEls[step.id];
    if (li && !li.classList.contains("is-done") && step.done()) li.classList.add("is-done");
  }
}

const LOADING_CHECK_HOLD_MS = 240;
let loadingHideScheduled = false;

function hideLoadingOverlay(): void {
  updateLoadingSteps();
  if (!isPrimaryRealtimeConnected()) return;
  const overlay = DOM.loadingOverlay;
  if (!overlay || overlay.classList.contains("hidden") || loadingHideScheduled) return;
  loadingHideScheduled = true;
  window.setTimeout(() => overlay.classList.add("hidden"), LOADING_CHECK_HOLD_MS);
}

type SyncState = "connecting" | "slow" | "synced" | "offline";
const SYNC_LABELS: Record<SyncState, string> = {
  connecting: "サーバー同期: 接続中…",
  slow: "サーバー同期: 接続が遅れています",
  synced: "サーバー同期: 接続済み",
  offline: "サーバー同期: オフライン"
};
const SYNC_SLOW_MS = 5000;
let lastSyncState: SyncState | null = null;
let connectingSince = 0;
let slowTimer: number | null = null;

function updateSyncStatus(): void {
  const base: Exclude<SyncState, "slow"> = !navigator.onLine ? "offline" : (isRealtimeConnected() ? "synced" : "connecting");

  if (base === "connecting") {
    if (!connectingSince) connectingSince = performance.now();
    if (slowTimer === null) {
      slowTimer = window.setTimeout(() => {
        slowTimer = null;
        updateSyncStatus();
      }, SYNC_SLOW_MS);
    }
  } else {
    connectingSince = 0;
    if (slowTimer !== null) {
      window.clearTimeout(slowTimer);
      slowTimer = null;
    }
  }

  const s: SyncState = (base === "connecting" && performance.now() - connectingSince >= SYNC_SLOW_MS - 50) ? "slow" : base;
  if (s === lastSyncState) return;
  lastSyncState = s;
  document.querySelectorAll<HTMLElement>(".js-sync-signal").forEach(el => {
    el.dataset.sync = s;
    el.dataset.tip = SYNC_LABELS[s];
    el.setAttribute("aria-label", SYNC_LABELS[s]);
  });
}

function startConnectionMonitor(): void {
  buildLoadingDecor();
  updateSyncStatus();

  window.addEventListener("online", updateSyncStatus);
  window.addEventListener("offline", updateSyncStatus);

  // Firestoreの購読状態が更新されたときに同期表示を更新
  realtimeStatusChannel.on(updateSyncStatus);

  // 別タブから戻ったときにも現在の状態を確認
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      updateSyncStatus();
    }
  });

  const startedAt = performance.now();
  connectionMonitorTimer = window.setInterval(() => {
    updateLoadingSteps();

    if (getState().initialLoadComplete) hideLoadingOverlay();

    if (!isConnectionPending()) {
      setConnectionNotice(false);
      stopConnectionMonitor();
      return;
    }

    const elapsed = performance.now() - startedAt;
    if (elapsed >= CONFIG.LOADING_FORCE_END_MS) endLoadingScreen();

    if (elapsed >= CONFIG.CONNECTION_NOTICE_MS) {
      const overlay = DOM.loadingOverlay;
      if (!overlay || overlay.classList.contains("hidden")) {
        setConnectionNotice(true);
      } else {
        const text = overlay.querySelector(".loading-text");
        if (text && text.textContent !== CONNECTION_NOTICE_TEXT) {
          text.textContent = CONNECTION_NOTICE_TEXT;
        }
      }
    }
  }, 80);
}

function updateScrollbarWidthVar(): void {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;scrollbar-width:thin;";
  document.body.appendChild(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  document.documentElement.style.setProperty("--sbw", `${width}px`);
}

// ─── 初期化 ─────────────────────────────────────────────
let isAppInitialized = false;

async function initApp(): Promise<void> {
  if (isAppInitialized || (window as any).__theHuntInitialized) {
    return;
  }
  isAppInitialized = true;
  (window as any).__theHuntInitialized = true;

  try {
    updateScrollbarWidthVar();
    window.addEventListener("resize", debounce(updateScrollbarWidthVar, 200));
    initAppEventListeners();
    attachMobCardEvents();
    initGlobalMagnifier();

    onTimeSynced(() => { updateHeaderTime(); scheduleHeaderClock(); });
    startTimeSync();

    void loadBaseWithRetry();
    void authenticateWithRetry();

    startRealtime();
    setOpenMobCardNo(null);
    initModal();
    updateHeaderTime();
    scheduleHeaderClock();
    initAppNav();
    initTooltip();
    attachLocationEvents();
    attachGlobalEventListeners();

    startConnectionMonitor();

  } catch (e) {
    handleAppError(e, "アプリ初期化致命的エラー");
    DOM.loadingOverlay?.classList.add("hidden");
  }
}

// ─── メンテナンス表示 ───────────────────────────────────
interface MaintStatus {
  is_active: boolean;
  scheduled: boolean;
  ended?: boolean;
  start_time?: string;
  end_time?: string;
  message: string;
}

function getMaintenanceStatus(): MaintStatus {
  const state = getState();
  const maintenance = state.maintenance;

  if (!maintenance || !maintenance.start || !maintenance.end) {
    return {
      is_active: false,
      scheduled: false,
      message: maintenance ? maintenance.message : ""
    };
  }

  const now = new Date(serverNow());
  const start = new Date(maintenance.start);
  const end = new Date(maintenance.end);
  const showFrom = new Date(start.getTime() - CONFIG.MAINTENANCE_SHOW_BEFORE_MS);
  const showUntil = new Date(end.getTime() + CONFIG.MAINTENANCE_SHOW_AFTER_MS);

  const isWithinDisplayWindow = now >= showFrom && now <= showUntil;

  const status: MaintStatus = {
    is_active: false,
    scheduled: false,
    start_time: maintenance.start,
    end_time: maintenance.end,
    message: maintenance.message || ""
  };

  if (isWithinDisplayWindow) {
    if (now >= start && now <= end) {
      status.is_active = true;
    } else if (now < start) {
      status.scheduled = true;
    } else {
      status.ended = true;
    }
  }

  return status;
}

export function renderMaintenanceStatus(): void {
  const state = getState();
  const maintenance = getMaintenanceStatus();

  const maintPanels = document.querySelectorAll(".js-maintenance-content");
  const telopPanels = document.querySelectorAll(".js-telop-content");

  const hasMaintenance = maintenance.is_active || maintenance.scheduled || !!maintenance.ended;

  maintPanels.forEach(p => {
    p.classList.toggle("is-maint-time", hasMaintenance);
    p.classList.toggle("is-maint-empty", !hasMaintenance);
    if (!hasMaintenance) {
      p.textContent = "現在予定されているメンテナンスはありません";
      return;
    }
    const start = formatMMDDHHmm(maintenance.start_time);
    const end = maintenance.end_time ? formatMMDDHHmm(maintenance.end_time) : "";
    p.textContent = end ? `${start} ～ ${end}` : `${start} ～`;
  });

  const telopMsg = (maintenance && maintenance.message && maintenance.message.trim() !== "") ? maintenance.message : "";

  const nameToDisplay = (state.isVerified && state.characterName) ? state.characterName : "ユーザー";

  document.querySelectorAll<HTMLElement>(".js-manual-welcome-name").forEach(el => {
    if (el.textContent !== nameToDisplay) el.textContent = nameToDisplay;
  });

  telopPanels.forEach(p => {
    p.textContent = "";
    if (hasAppUpdate) {
      const msgSpan = document.createElement("span");
      msgSpan.textContent = "新しいバージョンがあります";
      const reloadBtn = document.createElement("button");
      reloadBtn.type = "button";
      reloadBtn.className = "appnav-reload-btn";
      reloadBtn.textContent = "再読み込み";
      reloadBtn.addEventListener("click", () => window.location.reload());
      p.append(msgSpan, reloadBtn);
      return;
    }
    const msgSpan = document.createElement("span");
    if (telopMsg) {
      const parts = telopMsg.split(/\/\/|<br>/i);
      parts.forEach((part, i) => {
        msgSpan.appendChild(document.createTextNode(part));
        if (i < parts.length - 1) {
          msgSpan.appendChild(document.createElement('br'));
        }
      });
    } else {
      msgSpan.textContent = "メッセージはありません。";
    }
    p.appendChild(msgSpan);
  });

  document.querySelectorAll(`.appnav-btn[data-nav-id="maintenance"]`)
    .forEach(btn => btn.classList.toggle("has-alert", hasMaintenance));

  document.querySelectorAll(`.appnav-btn[data-nav-id="telop"]`)
    .forEach(btn => btn.classList.toggle("has-alert", state.hasUnreadTelop || hasAppUpdate));

  const errorLogCount = (window as any).errorLog ? (window as any).errorLog.length : 0;
  const hasError = errorLogCount > 0;
  document.querySelectorAll(`.appnav-btn[data-nav-id="error"]`)
    .forEach(btn => btn.classList.toggle("has-alert", hasError));
}

// ─── ヘッダー時刻 ───────────────────────────────────────
let headerClocks: { lt: Element[]; et: Element[]; moon: HTMLElement[] } | null = null;
let lastLtStr = "";
let lastEtStr = "";
let lastMoonIcon = "";
let lastMoonName = "";

const ET_MINUTE_MS_EXACT = 175000 / 60;
let headerTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleHeaderClock(): void {
  if (headerTimer !== null) clearTimeout(headerTimer);
  const t = serverNow();
  const toNextLt = 60000 - (t % 60000);
  const toNextEt = ET_MINUTE_MS_EXACT - (t % ET_MINUTE_MS_EXACT);
  const delay = Math.min(toNextLt, toNextEt) + 5;
  headerTimer = setTimeout(() => {
    updateHeaderTime();
    scheduleHeaderClock();
  }, delay);
}

function setClockText(el: Element, str: string): void {
  if (el.textContent === str) return;
  el.textContent = "";
  const [a, b] = str.split(":");
  el.append(a);
  const colon = document.createElement("span");
  colon.className = "clock-colon";
  colon.textContent = ":";
  el.append(colon, b);
}

function updateHeaderTime(): void {
  if (document.visibilityState === 'hidden') return;

  const now = new Date(serverNow());
  const et = getEorzeaTime(now);
  const moon = getEorzeaMoonInfo(now);
  const ltStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const etStr = `${et.hours}:${et.minutes}`;

  if (ltStr === lastLtStr && etStr === lastEtStr && moon.icon === lastMoonIcon && moon.fullName === lastMoonName) return;

  lastLtStr = ltStr;
  lastEtStr = etStr;
  lastMoonIcon = moon.icon;
  lastMoonName = moon.fullName;

  if (!headerClocks) {
    headerClocks = {
      lt: Array.from(document.querySelectorAll('.js-lt-clock')),
      et: Array.from(document.querySelectorAll('.js-et-clock')),
      moon: Array.from(document.querySelectorAll<HTMLElement>('.js-moon-clock'))
    };
  }

  headerClocks.lt.forEach(el => setClockText(el, ltStr));
  headerClocks.et.forEach(el => setClockText(el, etStr));
  headerClocks.moon.forEach(el => {
    if (el.textContent !== moon.icon) el.textContent = moon.icon;
    const label = `月齢: ${moon.fullName}`;
    if (el.getAttribute('aria-label') !== label) {
      el.setAttribute('aria-label', label);
    }
    if (el.hasAttribute('title')) el.removeAttribute('title');
    if (el.dataset.tip !== moon.fullName) el.dataset.tip = moon.fullName;
    if (!el.hasAttribute('data-tip-tap')) el.setAttribute('data-tip-tap', '');
  });
}

// ─── ソート＆描画 ─────────────────────────────────────────
function getMobMap(): Map<string, Mob> {
  return getState().mobsMap;
}

function updateVisibleCardsSet(): void {
  const container = document.getElementById('moblist-container');
  if (!container) return;

  const items = container.querySelectorAll<HTMLElement>('.moblist-item');

  items.forEach(el => {
    observeCard(el);
  });
}

const canHover = window.matchMedia("(hover: hover) and (pointer: fine)");
const scrollIdleTimers = new WeakMap<Element, number>();
document.addEventListener("scroll", (e) => {
  if (!canHover.matches) return;

  const el = e.target;
  if (!(el instanceof HTMLElement)) return;
  if (!el.matches("#moblist-container, .mobcard-content")) return;

  if (el.classList.contains("is-wheeling")) return;

  if (!el.classList.contains("is-scrolling")) el.classList.add("is-scrolling");
  window.clearTimeout(scrollIdleTimers.get(el));
  scrollIdleTimers.set(el, window.setTimeout(() => el.classList.remove("is-scrolling"), 120));
}, { capture: true, passive: true });

function attachListWarmUp(): void {
  const list = document.getElementById('moblist-container');
  if (!list || (list as any).__warmUpAttached) return;
  (list as any).__warmUpAttached = true;

  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const WARM_MS = 2000;

  const dot = document.createElement('div');
  dot.id = 'warm-dot';
  document.body.appendChild(dot);

  let until = 0;
  let running = false;
  let flip = false;

  const loop = () => {
    if (document.visibilityState !== 'visible' || performance.now() >= until) {
      running = false;
      return;
    }
    flip = !flip;
    dot.style.transform = flip ? 'translateX(1px)' : 'translateX(0)';
    requestAnimationFrame(loop);
  };

  list.addEventListener('pointermove', (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    until = performance.now() + WARM_MS;
    if (!running) {
      running = true;
      requestAnimationFrame(loop);
    }
  }, { passive: true });
}

function attachMoblistBackgroundWheel(): void {
  const main = document.querySelector('.main-content-area') as HTMLElement | null;
  if (!main || (main as any).__moblistBgWheelAttached) return;
  (main as any).__moblistBgWheelAttached = true;

  const EASE = 0.18;
  const FIRST_STEP = 0.3;
  const RELEASE_PX = 12;
  const RELEASE_DELAY_MS = 30;
  let current = 0;
  let target = 0;
  let rafId: number | null = null;
  let lastTs = 0;

  const shield = document.createElement('div');
  shield.id = 'moblist-shield';
  shield.addEventListener('pointerdown', () => stop(), { passive: true });
  main.appendChild(shield);

  const measureShield = (list: HTMLElement) => {
    const lr = list.getBoundingClientRect();
    const mr = main.getBoundingClientRect();
    return { left: lr.left - mr.left, top: lr.top - mr.top, width: lr.width, height: lr.height };
  };

  let wheelIdleTimer = 0;
  let lockReleased = true;
  const releaseWheeling = (delay: number) => {
    window.clearTimeout(wheelIdleTimer);
    wheelIdleTimer = window.setTimeout(() => {
      shield.classList.remove('is-on');
      document.getElementById('moblist-container')?.classList.remove('is-wheeling');
    }, delay);
  };
  const markWheeling = (list: HTMLElement, box: { left: number; top: number; width: number; height: number } | null) => {
    lockReleased = false;
    if (box) {
      shield.style.left = `${box.left}px`;
      shield.style.top = `${box.top}px`;
      shield.style.width = `${box.width}px`;
      shield.style.height = `${box.height}px`;
      shield.classList.add('is-on');
    }
    if (!list.classList.contains('is-wheeling')) list.classList.add('is-wheeling');
    releaseWheeling(3000);
  };

  const stop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    lockReleased = true;
    releaseWheeling(60);
  };

  const step = (ts: number) => {
    const el = document.getElementById('moblist-container');
    if (!el) { rafId = null; return; }

    const dt = lastTs ? Math.min(ts - lastTs, 50) : 16.67;
    lastTs = ts;

    const diff = target - current;

    if (!lockReleased && Math.abs(diff) < RELEASE_PX) {
      lockReleased = true;
      releaseWheeling(RELEASE_DELAY_MS);
    }

    if (Math.abs(diff) < 0.5) {
      current = target;
      el.scrollTop = current;
      rafId = null;
      lastTs = 0;
      if (!lockReleased) {
        lockReleased = true;
        releaseWheeling(RELEASE_DELAY_MS);
      }
      return;
    }

    current += diff * (1 - Math.pow(1 - EASE, dt / 16.67));
    el.scrollTop = current;
    rafId = requestAnimationFrame(step);
  };

  const pushDelta = (list: HTMLElement, deltaY: number, deltaMode: number) => {
    const box = shield.classList.contains('is-on') ? null : measureShield(list);

    let delta = deltaY;
    if (deltaMode === 1) delta *= 16;
    else if (deltaMode === 2) delta *= list.clientHeight;

    const wasIdle = rafId === null;
    if (wasIdle) {
      current = list.scrollTop;
      target = current;
    }

    const max = list.scrollHeight - list.clientHeight;
    target = Math.max(0, Math.min(max, target + delta));

    if (wasIdle) {
      current += (target - current) * FIRST_STEP;
      list.scrollTop = current;
      lastTs = 0;
      rafId = requestAnimationFrame(step);
    }

    markWheeling(list, box);
  };

  const listEl = document.getElementById('moblist-container');
  if (listEl) {
    listEl.addEventListener('pointerdown', stop, { passive: true });

    listEl.addEventListener('wheel', (e: WheelEvent) => {
      if (e.defaultPrevented || e.deltaY === 0 || e.ctrlKey) return;
      if (e.deltaMode === 0 && Math.abs(e.deltaY) < 40) {
        stop();
        return;
      }
      if (listEl.scrollHeight <= listEl.clientHeight) return;
      e.preventDefault();
      pushDelta(listEl, e.deltaY, e.deltaMode);
    }, { passive: false });
  }

  main.addEventListener('wheel', (e: Event) => {
    const we = e as WheelEvent;
    if (we.defaultPrevented || we.deltaY === 0 || we.ctrlKey) return;

    const t = we.target instanceof Element ? we.target : null;
    if (!t) return;

    if (t.closest('#moblist-container')) return;
    if (t.closest('.mobcard-card')) return;
    if (t.closest('#manual-modal:not(.hidden), #report-modal:not(.hidden), #auth-modal:not(.hidden)')) return;

    const list = document.getElementById('moblist-container');
    if (!list || list.scrollHeight <= list.clientHeight) return;

    const pane = document.getElementById('mobcard-pane');
    if (pane && pane.classList.contains('is-active') && window.innerWidth < 900 && t.closest('#mobcard-pane')) {
      return;
    }

    pushDelta(list, we.deltaY, we.deltaMode);
  }, { passive: true });
}

attachMoblistBackgroundWheel();
attachListWarmUp();

const cardIntersectionState = new WeakMap<HTMLElement, boolean>();
let cardIntersectionObserver: IntersectionObserver | null = null;

const pendingVisibleUpdates: string[] = [];
let visibleUpdateRaf = 0;
const VISIBLE_UPDATE_BUDGET_MS = 4;

function flushVisibleUpdates(): void {
  visibleUpdateRaf = 0;
  const mobMap = getMobMap();
  const startedAt = performance.now();

  while (pendingVisibleUpdates.length > 0 && performance.now() - startedAt < VISIBLE_UPDATE_BUDGET_MS) {
    const mobNo = pendingVisibleUpdates.shift()!;
    if (!visibleCards.has(mobNo)) continue;
    const mob = mobMap.get(mobNo);
    const cards = cardCache.get(mobNo);
    if (!mob || !cards) continue;
    cards.forEach(card => {
      if (card.closest('#moblist-container')) updateCardFull(card, mob);
    });
  }

  if (pendingVisibleUpdates.length > 0) visibleUpdateRaf = requestAnimationFrame(flushVisibleUpdates);
}

function getCardIntersectionObserver(): IntersectionObserver | null {
  const container = document.getElementById('moblist-container');
  if (!container) return null;

  if (!cardIntersectionObserver) {
    cardIntersectionObserver = new IntersectionObserver((entries) => {
      const newlyVisible: string[] = [];

      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        const mobNo = el.dataset.mobNo;
        if (!mobNo) continue;

        const wasVisible = visibleCards.has(mobNo);
        cardIntersectionState.set(el, entry.isIntersecting);

        const cards = cardCache.get(mobNo);
        const hasVisibleListCard = cards
          ? Array.from(cards).some(card =>
            card.isConnected &&
            card.closest('#moblist-container') &&
            cardIntersectionState.get(card) === true
          )
          : false;

        if (hasVisibleListCard) {
          visibleCards.add(mobNo);
          if (!wasVisible) newlyVisible.push(mobNo);
        } else {
          visibleCards.delete(mobNo);
        }
      }

      if (newlyVisible.length > 0) {
        pendingVisibleUpdates.push(...newlyVisible);
        if (!visibleUpdateRaf) visibleUpdateRaf = requestAnimationFrame(flushVisibleUpdates);
      }
    }, {
      root: container,
      rootMargin: '800px 0px',
      threshold: 0
    });
  }

  return cardIntersectionObserver;
}

function observeCard(el: HTMLElement): void {
  if (!el || !el.dataset.mobNo) return;

  const mobNo = el.dataset.mobNo;
  let set = cardCache.get(mobNo);

  if (!set) {
    set = new Set<HTMLElement>();
    cardCache.set(mobNo, set);
  }

  set.add(el);

  if (el.closest('#moblist-container')) {
    getCardIntersectionObserver()?.observe(el);
  }
}

function unobserveCard(el: HTMLElement): void {
  if (!el || !el.dataset.mobNo) return;

  const mobNo = el.dataset.mobNo;

  if (el.closest('#moblist-container')) {
    cardIntersectionObserver?.unobserve(el);
    cardIntersectionState.delete(el);
  }

  const set = cardCache.get(mobNo);

  if (set) {
    set.delete(el);

    if (set.size === 0) {
      cardCache.delete(mobNo);
      visibleCards.delete(mobNo);
      return;
    }

    const hasVisibleListCard = Array.from(set).some(card =>
      card.isConnected &&
      card.closest('#moblist-container') &&
      cardIntersectionState.get(card) === true
    );

    if (!hasVisibleListCard) visibleCards.delete(mobNo);
  }
}

function updateCardFull(card: HTMLElement, mob: Mob): void {
  if (document.visibilityState === 'hidden') { needsCatchUp = true; return; }

  const info = mob.repopInfo || {} as RepopInfo;

  const memoHash = `${mob.memo_updated_at || 0}:${mob.memo_text || ""}`;
  const pctInt = Math.floor(info.elapsedPercent || 0);
  const s = getState();
  const baseKill = s.sMobMap.get(`${mob.area}_${mob.No % 10}`)?.last_kill_time ?? mob.last_kill_time ?? 0;
  const stateHash = `${info.status}|${info.timeRemaining}|${pctInt}|${info.isInConditionWindow}|${locationsSignal.get()}|${baseKill}|${memoHash}|${s.lodestoneId || ""}`;

  if ((card as any)._lastStateHash === stateHash) return;
  (card as any)._lastStateHash = stateHash;

  const isDetail = card.classList.contains('mobcard-card');
  const isListItem = card.classList.contains('moblist-item');

  if (isDetail) {
    const timeLabelObj = computeTimeLabel(mob);
    const spawnInfo = getSpawnCountInfo(mob);
    updateProgressText(card, mob, timeLabelObj);
    updateProgressBar(card, mob, timeLabelObj);
    updateMobCount(card, mob, spawnInfo);
    updateMapOverlay(card, mob, spawnInfo);
    updateExpandablePanel(card, mob);
    updateMemoIcon(card, mob);
  } else if (isListItem) {
    updateSimpleMobItem(card, mob);
  }
}

const updateVisibleCards = function (): void {
  const mobMap = getMobMap();
  for (const mobNoStr of visibleCards) {
    const cards = cardCache.get(mobNoStr);
    const mob = mobMap.get(mobNoStr);
    if (cards && mob) {
      cards.forEach(card => updateCardFull(card, mob));
    }
  }
  updateVisibleDetailCard(mobMap);
};

function updateVisibleDetailCard(mobMap: Map<string, Mob>): void {
  const rightPane = DOM.pcRightDetail || document.getElementById("mobcard-detail");
  if (!rightPane || (rightPane as HTMLElement).offsetParent === null) return;

  if (rightPane.dataset.renderedMobNo && rightPane.dataset.renderedMobNo !== "none") {
    const detailCard = rightPane.firstElementChild as HTMLElement | null;
    const mob = mobMap.get(rightPane.dataset.renderedMobNo);
    if (detailCard && mob) updateCardFull(detailCard, mob);
  }
}

const debouncedSortAndRedistribute = debounce(() => {
  sortAndRedistribute({ immediate: true });
}, 60);

const sortAndRedistribute = (options: { immediate?: boolean } = {}): void => {
  const { immediate = false } = options;
  if (immediate) {
    filterAndRender();
  } else {
    debouncedSortAndRedistribute();
  }
};

const collapsedGroups = new Set<string>();

// 一覧から外れる行の「残像」を置く層。行をいきなり消さず、所属する帯へ向かって滑らせながら薄れさせる
let ghostLayer: HTMLElement | null = null;
let syncAnimGen = 0;

interface GhostSpec {
  node: HTMLElement;
  rect: DOMRect;
  gy: number;   // 残像が滑る距離(所属する帯の新しい位置へ向かう。0 なら、その場で薄れるだけ)
}

function spawnGhosts(listRect: DOMRect, ghosts: GhostSpec[]): void {
  if (ghosts.length === 0) return;
  if (!ghostLayer) {
    ghostLayer = document.createElement("div");
    ghostLayer.id = "moblist-ghosts";
    document.body.appendChild(ghostLayer);
  }
  ghostLayer.style.left = `${listRect.left}px`;
  ghostLayer.style.top = `${listRect.top}px`;
  ghostLayer.style.width = `${listRect.width}px`;
  ghostLayer.style.height = `${listRect.height}px`;

  const made: HTMLElement[] = [];
  for (const { node, rect, gy } of ghosts) {
    const g = node.cloneNode(true) as HTMLElement;
    g.className = node.className.replace(/\bis-(entering|moving|flash)\b/g, "").trim() + " moblist-ghost";
    g.removeAttribute("id");
    g.style.cssText = `position:absolute;left:${rect.left - listRect.left}px;top:${rect.top - listRect.top}px;width:${rect.width}px;height:${rect.height}px;margin:0;--gy:${gy}px;`;
    ghostLayer.appendChild(g);
    made.push(g);
  }
  window.setTimeout(() => made.forEach(g => g.remove()), 400);
}

// Open / Over に入った時刻が「たった今」のときだけ光らせる(長く離席していた場合の、まとめて反映された変化では光らせない)
const FLASH_RECENT_SEC = 8;

function justEnteredOpenOrOver(mob: Mob): boolean {
  const info = mob.repopInfo;
  if (!info) return false;
  let entrySec = 0;
  if (info.status === "MaxOver") {
    entrySec = info.maxRepop || 0;
  } else {
    const condStartSec = info.isInConditionWindow && info.nextConditionSpawnDate
      ? info.nextConditionSpawnDate.getTime() / 1000
      : 0;
    entrySec = Math.max(info.minRepop || 0, condStartSec);
  }
  if (!entrySec) return false;
  const age = serverNow() / 1000 - entrySec;
  return age >= -1 && age <= FLASH_RECENT_SEC;
}

const GROUP_RENDER_ORDER = ["MAX_OVER", "WINDOW", "NEXT", "MAINTENANCE"];

// 並び・折りたたみ・帯の有無が、今のDOMと同じなら true(同じなら、位置の測定も並べ替えもいらない)
function isDomOrderCurrent(list: HTMLElement, groups: Record<string, Mob[]>): boolean {
  const children = list.children;
  let i = 0;
  for (const key of GROUP_RENDER_ORDER) {
    const members = groups[key];
    if (key === "MAINTENANCE" && members.length === 0) continue;

    const header = children[i++] as HTMLElement | undefined;
    if (!header || header.dataset.mobNo || header.dataset.groupKey !== key) return false;

    const collapsed = collapsedGroups.has(key);
    if (header.classList.contains("is-collapsed") !== collapsed) return false;
    if (collapsed) continue;

    for (const m of members) {
      const row = children[i++] as HTMLElement | undefined;
      if (!row || row.dataset.mobNo !== String(m.No)) return false;
    }
  }
  return i === children.length;
}

const syncDomOrder = function (quick = false): void {
  if (!DOM.pcLeftList) return;
  const list = DOM.pcLeftList;

  const sortedMobs = getSortedFilteredMobs();
  const groups: Record<string, Mob[]> = { MAX_OVER: [], WINDOW: [], NEXT: [], MAINTENANCE: [] };
  sortedMobs.forEach(m => {
    groups[getGroupKey(m)].push(m);
  });

  if (isDomOrderCurrent(list, groups)) {
    rememberMobSortKeys(sortedMobs);
    return;
  }

  const idealNodes: HTMLElement[] = [];
  const currentNodes = Array.from(list.children) as HTMLElement[];
  const nodeMap = new Map<string, HTMLElement>();
  currentNodes.forEach(node => {
    if (node.classList.contains("is-moving")) {
      node.classList.remove("is-moving");
    }
    node.style.transform = "";
    node.style.transition = "";
    node.style.opacity = "";
    if (node.dataset.mobNo) nodeMap.set(`mob-${node.dataset.mobNo}`, node);
    else if (node.dataset.groupKey) nodeMap.set(`header-${node.dataset.groupKey}`, node);
  });

  const animGen = ++syncAnimGen;

  // FLIP用: 並べ替え前の、全要素の位置を記録する(画面1つ分の範囲だけを、あとで動かす)
  const oldRects = new Map<HTMLElement, DOMRect>();
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const reduceMotion = quick || prefersReduced;
  const listRect = list.getBoundingClientRect();
  const minY = listRect.top - 120;
  const maxY = listRect.bottom + 120;
  if (!reduceMotion && currentNodes.length > 0) {
    currentNodes.forEach(node => oldRects.set(node, node.getBoundingClientRect()));
  }

  const headerNodes = new Map<string, HTMLElement>();                       // グループ名 → 帯
  const enterRows: Array<{ row: HTMLElement; key: string }> = [];           // 既存の帯の下に、新しく出る行
  let enterCount = 0;
  const groupOrder = GROUP_RENDER_ORDER;
  groupOrder.forEach(key => {
    const groupMobs = groups[key];
    if (key === "MAINTENANCE" && groupMobs.length === 0) return;

    const headerText = (GROUP_LABELS as any)[key];
    const headerKey = `header-${key}`;
    let header = nodeMap.get(headerKey);
    const hadHeader = !!header;
    const isCollapsed = collapsedGroups.has(key);

    if (!header) {
      header = document.createElement("div");
      header.className = "moblist-group-header status-group-separator";
      header.dataset.groupKey = key;
      header.setAttribute("role", "button");
      header.setAttribute("tabindex", "0");
      header.title = "クリックで折りたたみ / 展開";

      const labelSpan = document.createElement("span");
      labelSpan.className = "status-group-label";
      labelSpan.textContent = headerText;
      header.appendChild(labelSpan);

      const countBadge = document.createElement("span");
      countBadge.className = "status-group-count";
      header.appendChild(countBadge);

      const toggleIcon = document.createElement("span");
      toggleIcon.className = "status-group-toggle-icon";
      toggleIcon.textContent = "▼";
      header.appendChild(toggleIcon);

      const toggleHandler = () => {
        if (collapsedGroups.has(key)) {
          collapsedGroups.delete(key);
        } else {
          collapsedGroups.add(key);
        }
        syncDomOrder();
      };

      header.addEventListener("click", toggleHandler);
      header.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleHandler();
        }
      });
    }

    header.classList.toggle("is-collapsed", isCollapsed);
    const countEl = header.querySelector(".status-group-count");
    if (countEl) countEl.textContent = String(groupMobs.length);

    headerNodes.set(key, header);
    idealNodes.push(header);

    if (!isCollapsed) {
      groupMobs.forEach(m => {
        const itemKey = `mob-${m.No}`;
        let item = nodeMap.get(itemKey);
        if (!item) {
          item = createSimpleMobItem(m);
          if (currentNodes.length > 0 && !reduceMotion) {
            if (hadHeader) {
              // 既存の帯の下に出る行は、帯の位置から広がる(動かすのは、位置が決まったあと)
              enterRows.push({ row: item, key });
            } else {
              // 帯ごと新しいときだけ、最初の9行を、少しずつ時間をずらして現す
              const enteringEl = item;
              enteringEl.classList.add("is-entering");
              enteringEl.style.animationDelay = `${Math.min(enterCount++, 8) * 18}ms`;
              enteringEl.addEventListener("animationend", () => {
                enteringEl.classList.remove("is-entering");
                enteringEl.style.animationDelay = "";
              }, { once: true });
            }
          }
        }
        const prevKey = item.dataset.groupKey;
        item.dataset.groupKey = key;
        // Open / Over に新しく入った行は、1回だけ光って知らせる
        if (prevKey && prevKey !== key && !reduceMotion && (key === "WINDOW" || key === "MAX_OVER") && justEnteredOpenOrOver(m)) {
          const flashEl = item;
          flashEl.classList.remove("is-flash");
          requestAnimationFrame(() => {
            flashEl.classList.add("is-flash");
            window.setTimeout(() => flashEl.classList.remove("is-flash"), 1000);
          });
        }
        idealNodes.push(item);
      });
    }
  });

  // 一覧から外れる行(折りたたみ・絞り込み)。残像は、位置が決まったあとで作る
  const keep = new Set(idealNodes);
  const removedNodes = currentNodes.filter(n => !keep.has(n));

  for (let i = 0; i < idealNodes.length; i++) {
    const ideal = idealNodes[i];
    const current = list.children[i] as HTMLElement | null;

    if (current !== ideal) {
      list.insertBefore(ideal, current || null);
    }
    if (ideal.dataset.mobNo) observeCard(ideal);
  }

  while (list.children.length > idealNodes.length) {
    const last = list.lastChild as HTMLElement;
    // 画面から外す行は、管理表からも外す
    if (last.dataset && last.dataset.mobNo) unobserveCard(last);
    list.removeChild(last);
  }

  if (oldRects.size > 0 && !reduceMotion) {
    const maxShift = Math.max(listRect.height, 200);
    const newRects = idealNodes.map(node => node.getBoundingClientRect());   // 読み取りを先にまとめる
    const rectOf = new Map<HTMLElement, DOMRect>();
    idealNodes.forEach((node, i) => rectOf.set(node, newRects[i]));

    // 外れた行: 所属する帯の新しい位置へ向かって滑りながら、薄れる(帯が無くなるときは、その場で薄れる)
    const ghosts: GhostSpec[] = [];
    for (const node of removedNodes) {
      const rect = oldRects.get(node);
      if (!rect || rect.bottom < minY || rect.top > maxY) continue;
      const header = headerNodes.get(node.dataset.groupKey || "");
      const hNew = header ? rectOf.get(header) : undefined;
      const gy = hNew ? Math.max(-maxShift, Math.min(maxShift, hNew.top - rect.top)) : 0;
      ghosts.push({ node, rect, gy });
      if (ghosts.length >= 24) break;
    }
    spawnGhosts(listRect, ghosts);

    const entering: Array<{ row: HTMLElement; idx: number }> = [];
    enterRows.forEach(({ row, key }, idx) => {
      const header = headerNodes.get(key);
      const hNew = header ? rectOf.get(header) : undefined;
      const r = rectOf.get(row);
      if (!hNew || !r || r.bottom < minY || r.top > maxY) return;
      const dy = Math.max(-maxShift, Math.min(maxShift, hNew.top - r.top));
      row.style.transition = "none";
      row.style.transform = `translateY(${dy}px)`;
      row.style.opacity = "0";
      entering.push({ row, idx });
    });

    const movingEls: HTMLElement[] = [];
    let hasHeaderMove = false;
    idealNodes.forEach((node, i) => {
      const oldRect = oldRects.get(node);
      if (!oldRect) return;
      const r = newRects[i];
      const inOld = oldRect.bottom >= minY && oldRect.top <= maxY;
      const inNew = r.bottom >= minY && r.top <= maxY;
      if (!inOld && !inNew) return;

      const rawDy = oldRect.top - r.top;
      if (Math.abs(rawDy) < 2) return;

      if (!node.dataset.mobNo) hasHeaderMove = true;
      const dy = Math.max(-maxShift, Math.min(maxShift, rawDy));
      node.style.transition = "none";
      node.style.transform = `translateY(${dy}px)`;
      movingEls.push(node);
    });

    if (movingEls.length > 0 || entering.length > 0) {
      const accordionDelayMs = (hasHeaderMove || ghosts.length > 0) ? 160 : 0;
      void list.offsetHeight;
      requestAnimationFrame(() => {
        if (animGen !== syncAnimGen) return;

        movingEls.forEach(node => {
          if (!node.isConnected) return;
          node.style.transition = "";
          node.classList.add("is-moving");
          node.style.transform = "";
          const cleanup = () => node.classList.remove("is-moving");
          const onEnd = (e: TransitionEvent) => {
            if (e.target !== node || e.propertyName !== "transform") return;
            node.removeEventListener("transitionend", onEnd);
            cleanup();
          };
          node.addEventListener("transitionend", onEnd);
          window.setTimeout(cleanup, 280);
        });

        const startAccordion = () => {
          if (animGen !== syncAnimGen) return;
          entering.forEach(({ row, idx }) => {
            if (!row.isConnected) return;
            const stagger = Math.min(idx, 10) * 12;
            row.style.transition = `transform 0.24s var(--ease-snap) ${stagger}ms, opacity 0.18s ease-out ${stagger}ms`;
            row.style.transform = "";
            row.style.opacity = "";
            window.setTimeout(() => {
              if (animGen === syncAnimGen) row.style.transition = "";
            }, 300 + stagger);
          });
        };

        if (accordionDelayMs > 0 && entering.length > 0) {
          window.setTimeout(startAccordion, accordionDelayMs);
        } else {
          startAccordion();
        }
      });
    }
  }

  // 絞り込みの切り替えでは、行を動かさず一覧全体をふわっと表示する
  if (quick && !prefersReduced) {
    list.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 100, easing: "ease-out" });
  }

  // 今回の並び順に対応するソート条件を保存する
  rememberMobSortKeys(sortedMobs);
};

function renderDetailPane(): void {
  const detailContainer = document.getElementById("mobcard-detail");
  const pane = document.getElementById("mobcard-pane");

  if (!detailContainer || !pane) return;

  const openMobNo = getState().openMobCardNo;
  if (openMobNo) {
    let cardEl: HTMLElement | null = null;
    let isNewCard = false;
    if (detailContainer.dataset.renderedMobNo !== String(openMobNo)) {
      const targetMob = getMobMap().get(String(openMobNo));
      if (targetMob) {
        const oldCard = detailContainer.querySelector(".mobcard-card") as HTMLElement | null;
        if (oldCard) unobserveCard(oldCard);
        detailContainer.innerHTML = "";
        const newCard = createMobCard(targetMob, true);
        detailContainer.appendChild(newCard);
        observeCard(newCard);
        detailContainer.dataset.renderedMobNo = String(openMobNo);
        cardEl = newCard;
        isNewCard = true;
      }
    } else {
      cardEl = detailContainer.querySelector(".mobcard-card") as HTMLElement | null;
    }
    if (cardEl) {
      if (isNewCard) {
        const target = cardEl;
        requestAnimationFrame(() => {
          if (target.isConnected) target.classList.add("is-open");
        });
      } else {
        cardEl.classList.add("is-open");
      }
    }
    pane.classList.add("is-active");
    if (window.innerWidth < CONFIG.BREAKPOINT_PC) {
      document.body.classList.add('body-lock');
    }
  } else {
    const cardEl = detailContainer.querySelector(".mobcard-card") as HTMLElement | null;
    if (cardEl) {
      cardEl.classList.remove("is-open");
    }
    if (detailContainer.dataset.renderedMobNo !== "none") {
      if (cardEl) unobserveCard(cardEl);
      detailContainer.innerHTML = window.innerWidth >= CONFIG.BREAKPOINT_PC ? '<div class="text-center text-gray-500 mt-20 text-sm">モブを選択すると詳細が表示されます</div>' : "";
      detailContainer.dataset.renderedMobNo = "none";
    }
    pane.classList.remove("is-active");
    document.body.classList.remove('body-lock');
  }
}

export function showDetailOnly(): void {
  if (!getState().initialLoadComplete) return;
  renderDetailPane();
  updateVisibleDetailCard(getMobMap());
}

function filterAndRender(options: { isInitialLoad?: boolean; quick?: boolean } = {}): void {
  const { isInitialLoad = false, quick = false } = options;
  if (document.visibilityState === 'hidden' && !isInitialLoad) {
    needsCatchUp = true;
    return;
  }
  const state = getState();
  if (!state.initialLoadComplete && !isInitialLoad) {
    return;
  }

  const activeElement = document.activeElement as HTMLElement | null;
  let focusedMobNo: string | null = null;
  let focusedAction: string | null = null;
  let selectionStart: number | null = null;
  let selectionEnd: number | null = null;

  if (activeElement && activeElement.closest('.mobcard-card, .moblist-item')) {
    const container = activeElement.closest('.mobcard-card, .moblist-item') as HTMLElement;
    focusedMobNo = container.dataset.mobNo || null;
    if (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA') {
      focusedAction = (activeElement as any).dataset.action || null;
      selectionStart = (activeElement as HTMLInputElement).selectionStart;
      selectionEnd = (activeElement as HTMLInputElement).selectionEnd;
    }
  }

  if (DOM.pcLeftList) {
    syncDomOrder(quick);
  }

  renderDetailPane();

  if (isInitialLoad) hideLoadingOverlay();

  updateVisibleCardsSet();
  updateVisibleCards();

  if (focusedMobNo) {
    const cards = cardCache.get(String(focusedMobNo));
    if (cards && focusedAction) {
      for (const card of cards) {
        const input = card.querySelector(`input[data-action="${focusedAction}"], textarea[data-action="${focusedAction}"]`) as HTMLInputElement | null;
        if (input) {
          input.focus();
          if (selectionStart !== null && selectionEnd !== null) {
            try { input.setSelectionRange(selectionStart, selectionEnd); } catch (e) { }
          }
          break;
        }
      }
    }
  }
}

let lastTierBTime = 0;
let lastTierCTime = 0;

const URGENT_WINDOW_SEC = 125;
const TICK_TOLERANCE_MS = 100;

const updateProgressBarsOptimized = function (force = false): void {
  if (document.visibilityState === 'hidden' && !force) return;

  const state = getState();
  const now = Date.now();
  const nowSec = serverNow() / 1000;

  const isTierB = force || (now - lastTierBTime >= CONFIG.TIER_B_UPDATE_INTERVAL - TICK_TOLERANCE_MS);
  const isTierC = force || (now - lastTierCTime >= EORZEA_MINUTE_MS - TICK_TOLERANCE_MS);

  if (!isTierB && !isTierC) return;

  const filtered = getFilteredMobs();
  let sortKeyChanged = false;
  const skipCollapsed = !state.notificationEnabled && collapsedGroups.size > 0;
  const openNo = state.openMobCardNo;

  filtered.forEach(mob => {
    const info = mob.repopInfo;
    if (!info || info.status === "Maintenance") return;
    if (skipCollapsed && mob.No !== openNo && collapsedGroups.has(getGroupKey(mob))) return;

    if (!isTierB) {
      const boundary = info.nextBoundarySec || info.maxRepop || 0;
      if (!boundary || (boundary - nowSec) > URGENT_WINDOW_SEC) return;
    }

    updateMobState(mob, nowSec, state);

    if (hasMobSortKeyChanged(mob)) {
      sortKeyChanged = true;
    }

    checkAndNotify(mob);
  });

  if (state.notificationEnabled) {
    const filteredSet = new Set(filtered);
    state.mobs.forEach(mob => {
      if (filteredSet.has(mob)) return;
      const info = mob.repopInfo;
      if (!info || info.status === "Maintenance") return;
      if (!info.nextConditionSpawnDate || !info.conditionWindowEnd) return;
      if (isTierB || (info.nextBoundarySec && info.nextBoundarySec - nowSec <= URGENT_WINDOW_SEC)) {
        updateMobState(mob, nowSec, state);
      }
      checkAndNotify(mob);
    });
  }

  lastTierCTime = now;
  if (isTierB) lastTierBTime = now;

  if (sortKeyChanged) {
    invalidateSortCache();
    syncDomOrder();
  }

  if (document.visibilityState === 'visible') {
    updateVisibleCards();
  }
};

const updateMobState = function (mob: Mob, nowSec: number, state: any): void {
  const info = mob.repopInfo;
  if (!info) return;

  const isBoundaryCrossed = (info.nextBoundarySec && nowSec >= info.nextBoundarySec) ||
    (info.maxRepop && nowSec >= info.maxRepop && info.status !== "MaxOver") ||
    (info.minRepop && nowSec >= info.minRepop && info.status === "Next");

  if (isBoundaryCrossed) {
    mob.repopInfo = calculateRepop(mob, state.maintenance);
  } else {
    if (info.maxRepop && nowSec >= info.maxRepop) {
      info.status = "MaxOver";
      info.elapsedPercent = 100;
      info.timeRemaining = formatDurationColon(nowSec - info.maxRepop);
    } else {
      const hasCondition = !!(
        mob.moonPhase ||
        mob.timeRange ||
        mob.timeRanges ||
        mob.weatherSeedRange ||
        mob.weatherSeedRanges ||
        mob.conditions
      );
      info.timeRemaining = formatDurationColon(getRemainingSec({
        status: String(info.status),
        now: nowSec,
        minRepop: info.minRepop || 0,
        maxRepop: info.maxRepop || 0,
        hasCondition,
        nextConditionSec: info.nextConditionSpawnDate ? info.nextConditionSpawnDate.getTime() / 1000 : null,
        windowEndSec: info.conditionWindowEnd ? info.conditionWindowEnd.getTime() / 1000 : null,
        isInWindow: !!info.isInConditionWindow,
        fallbackSec: info.maxRepop || info.nextBoundarySec || nowSec
      }));

      if (info.minRepop && info.maxRepop) {
        const range = info.maxRepop - info.minRepop;
        info.elapsedPercent = (range <= 0 || nowSec < info.minRepop) ? 0 : Math.min(100, ((nowSec - info.minRepop) / range) * 100);
      }
    }
  }

  recalcIfStale(mob, nowSec);
};

// ─── 報告処理 ───────────────────────────────────────────
function showToast(message: string, type: "error" | "success" | "info" = "error"): void {
  if (type === "error") {
    console.error(message);
  }
  let container = document.getElementById("toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-container";
    container.className = "toast-container-wrapper";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  const colorClass = type === "error" ? "toast-error" : type === "success" ? "toast-success" : "toast-info";
  toast.className = `toast-item-base ${colorClass} opacity-0 translate-x-full whitespace-pre-wrap`;
  toast.textContent = message;
  toast.style.setProperty("--toast-ms", `${CONFIG.TOAST_DURATION}ms`);

  container.appendChild(toast);

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      toast.classList.remove("translate-x-full", "opacity-0");
    });
  });

  setTimeout(() => {
    toast.classList.add("translate-x-full", "opacity-0");
    const removeToast = () => {
      if (toast.parentElement) toast.remove();
    };
    toast.addEventListener("transitionend", removeToast, { once: true });
    setTimeout(removeToast, 500);
  }, CONFIG.TOAST_DURATION);
}

function handleReportResult(result: any): void {
  if (!result.success) {
    if (result.code === "permission-denied" || (result.error && result.error.includes("permission"))) {
      showToast("アクセス権限エラーが発生しました。\n再度認証を行ってください。", "error");
      openAuthModal();
    } else {
      showToast("報告エラー: " + (result.error || "不明なエラー"), "error");
    }
  } else {
    showToast("討伐報告を送信しました", "success");
  }
}

async function handleInstantReport(mobNo: number): Promise<void> {
  const result = await submitReport(mobNo, new Date(serverNow()).toISOString());
  handleReportResult(result);
}

async function handleReportSubmit(e: Event): Promise<void> {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const mobNo = parseInt(form.dataset.mobNo!, 10);
  const timeISO = (form.elements.namedItem("kill-time") as HTMLInputElement).value;
  const result = await submitReport(mobNo, timeISO);
  handleReportResult(result);
}

// ─── スポーン操作 ───────────────────────────────────────
function applyOptimisticDOM(point: HTMLElement, nextCulled: boolean): void {
  point.dataset.isCulled = String(nextCulled);

  const classMap = nextCulled ? CULLED_CLASS_MAP : UNCULLED_CLASS_MAP;
  for (const [from, to] of Object.entries(classMap)) {
    if (point.classList.contains(from)) {
      point.classList.replace(from, to);
      break;
    }
  }
}

function applyOptimisticState(mobNo: number, area: string, locationId: string, nextCulled: boolean): void {
  const stateVal = getState();
  const instance = mobNo % 10;
  const key = `${area}_${instance}`;
  if (!stateVal.mobLocations) {
    stateVal.mobLocations = {};
  }
  if (!stateVal.mobLocations[key]) {
    stateVal.mobLocations[key] = {};
  }
  if (!stateVal.mobLocations[key][locationId]) {
    stateVal.mobLocations[key][locationId] = {};
  }
  const t = serverNow();
  const now = { toMillis: () => t, seconds: Math.floor(t / 1000) };
  if (nextCulled) {
    stateVal.mobLocations[key][locationId].culled_at = now;
  } else {
    stateVal.mobLocations[key][locationId].uncull_at = now;
  }
  (stateVal.mobLocations[key][locationId] as any).reporter_id = stateVal.lodestoneId;

  stateVal.mobs.forEach(m => {
    if (m.area === area && (m.No % 10) === instance) {
      m.spawn_cull_status = stateVal.mobLocations![key];
    }
  });

  locationsSignal.set(locationsSignal.get() + 1);
}

function handleCrushToggle(e: Event): void {
  const target = e.target as HTMLElement;
  const point = target.closest(".spawn-point") as HTMLElement | null;
  if (!point) return;

  const stateVal = getState();
  if (!stateVal.isVerified) {
    openAuthModal();
    return;
  }

  if (point.dataset.isInteractive !== "true") return;
  if (point.dataset.isLastone === "true") return;

  const card = target.closest(".mobcard-card") as HTMLElement | null;
  if (!card) return;

  e.preventDefault();
  e.stopPropagation();

  const mobNo = parseInt(card.dataset.mobNo!, 10);
  const mob = stateVal.mobs.find(m => m.No === mobNo);
  if (!mob) return;

  const locationId = point.dataset.locationId!;
  const area = mob.area;

  const isTouchDevice = window.matchMedia("(hover: none)").matches;
  if (isTouchDevice) {
    const now = Date.now();
    const timeDiff = now - lastClickTime;

    if (locationId === lastClickLocationId && timeDiff < CONFIG.CLICK_THRESHOLD) {
      lastClickTime = 0;
      lastClickLocationId = null;
    } else {
      lastClickTime = now;
      lastClickLocationId = locationId;
      return;
    }
  }

  const isCurrentlyCulled = point.dataset.isCulled === "true";
  const nextCulled = !isCurrentlyCulled;

  applyOptimisticDOM(point, nextCulled);
  applyOptimisticState(mobNo, area, locationId, nextCulled);

  toggleCrushStatus(mobNo, area, locationId, nextCulled).then(result => {
    if (!result?.success) {
      applyOptimisticDOM(point, !nextCulled);
      applyOptimisticState(mobNo, area, locationId, !nextCulled);
    }
  });
}

function attachLocationEvents(): void {
  if (locationEventsAttached) return;

  const moblistContainer = document.getElementById("moblist-container");
  if (moblistContainer) {
    moblistContainer.addEventListener("click", handleCrushToggle);
  }

  const mobcardDetail = document.getElementById("mobcard-detail");
  if (mobcardDetail) {
    mobcardDetail.addEventListener("click", handleCrushToggle);
  }

  locationEventsAttached = true;
}

// ─── イベント委譲 ───────────────────────────────────────
function attachGlobalEventListeners(): void {
  let prevWidth = window.innerWidth;
  window.addEventListener("resize", debounce(() => {
    const currentWidth = window.innerWidth;
    if ((prevWidth >= CONFIG.BREAKPOINT_PC) !== (currentWidth >= CONFIG.BREAKPOINT_PC)) {
      prevWidth = currentWidth;
      sortAndRedistribute();
    }
  }, CONFIG.DEBOUNCE_DELAY));

  document.body.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;

    const navBtn = target.closest('.appnav-btn[data-nav-id]') as HTMLElement | null;
    if (navBtn) {
      const navId = navBtn.dataset.navId!;
      if (navId === 'notify') return;
      e.preventDefault();
      e.stopPropagation();
      if (navId === 'home') {
        closePanel();
        const container = document.getElementById("moblist-container");
        if (container) container.scrollTo({ top: 0, behavior: "smooth" });
        setActiveNavItem('home');
      } else {
        togglePanel(navId);
      }
      return;
    }

    const filterBtn = target.closest(".area-filter-btn");
    if (filterBtn) {
      e.stopPropagation();
      handleAreaFilterClick(e);
      return;
    }

    if (target.closest('.appnav-logo')) {
      window.location.reload();
      return;
    }
  });

  if (DOM.reportForm) {
    DOM.reportForm.addEventListener('submit', handleReportSubmit);
  }

  document.body.addEventListener('input', (e) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('mobcard-memo-input') || target.matches("[data-action='save-memo']")) {
      adjustMemoHeight(target);
    }
  });

  document.body.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    if (input.classList.contains('mobcard-memo-input') || input.matches("[data-action='save-memo']")) {
      const mobNo = parseInt(input.dataset.mobNo!, 10);
      const value = input.value.replace(/\r\n?/g, '\n').trim();
      if (!isNaN(mobNo)) {
        if (!getState().isVerified) {
          input.value = '';
          openAuthModal();
          return;
        }

        // 楽観的更新: 即時反映
        const mobMap = getMobMap();
        const mob = mobMap?.get(String(mobNo));
        const prevMemoText = mob?.memo_text;
        const prevMemoUpdatedAt = mob?.memo_updated_at;
        if (mob) {
          mob.memo_text = value;
          mob.memo_updated_at = Math.floor(serverNow() / 1000);
          const cards = cardCache.get(String(mobNo));
          if (cards) {
            cards.forEach(card => updateCardFull(card, mob));
          }
        }

        const result = await submitMemo(mobNo, value);
        if (!result.success && mob) {
          mob.memo_text = prevMemoText;
          mob.memo_updated_at = prevMemoUpdatedAt;
          input.value = prevMemoText || '';
          const cards = cardCache.get(String(mobNo));
          if (cards) {
            cards.forEach(card => updateCardFull(card, mob));
          }
        }
      }
    }
  });

  document.body.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('mobcard-memo-input') || target.matches("[data-action='save-memo']")) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        (target as HTMLElement).blur();
      }
    }
  });

  let touchStartX = 0;
  document.body.addEventListener('touchstart', (e) => {
    const target = e.target as HTMLElement;
    const reportBtn = target.closest('.report-side-bar') as HTMLElement | null;
    if (reportBtn) touchStartX = e.changedTouches[0].screenX;
  }, { passive: true });

  document.body.addEventListener('touchend', (e) => {
    const target = e.target as HTMLElement;
    const reportBtn = target.closest('.report-side-bar') as HTMLElement | null;
    if (reportBtn) {
      const touchEndX = e.changedTouches[0].screenX;
      if (touchEndX - touchStartX > 30) {
        const mobNo = parseInt(reportBtn.dataset.mobNo!, 10);
        if (reportBtn.dataset.reportType === 'modal') openReportModal(mobNo);
        else reportBtn.click();
      }
    }
  }, { passive: true });
}

let hasAppUpdate = false;
let lastVersionCheckAt = 0;
const VERSION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function checkAppVersion(): Promise<void> {
  if ((import.meta as any).env?.DEV || hasAppUpdate) return;
  const now = Date.now();
  if (now - lastVersionCheckAt < VERSION_CHECK_INTERVAL_MS) return;
  lastVersionCheckAt = now;
  try {
    const res = await fetch("./version.json", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data && typeof data.version === "string" && data.version !== __APP_VERSION__) {
      hasAppUpdate = true;
      renderMaintenanceStatus();
    }
  } catch {
    // ネットワーク一時エラーは無視
  }
}

// ─── イベント ───────────────────────────────────────────
function initAppEventListeners(): void {
  maintenanceSignal.subscribe(() => renderMaintenanceStatus());
  void checkAppVersion();
  window.setInterval(() => void checkAppVersion(), VERSION_CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void checkAppVersion();
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      setOpenMobCardNo(null);
      document.querySelectorAll('.appnav-rank-item.appnav-active').forEach(el => el.classList.remove('appnav-active'));
    }
  });

  let initialRendered = false;
  initialDataLoadedChannel.on(() => {
    try {
      if (initialRendered) {
        renderMaintenanceStatus();
        invalidateFilterCache();
        filterAndRender();
        lastTierBTime = 0;
        lastTierCTime = 0;
        updateProgressBarsOptimized();
        return;
      }
      initialRendered = true;

      renderMaintenanceStatus();
      updateErrorPanel();
      updateHeaderTime();
      filterAndRender({ isInitialLoad: true });
      lastTierBTime = 0;
      lastTierCTime = 0;
      updateProgressBarsOptimized();

      const isFirstVisit = !localStorage.getItem("has_visited");
      if (isFirstVisit) {
        localStorage.setItem("has_visited", "true");
        openUserManual();
      }
    } catch (e) {
      console.error("初期ロード処理失敗:", e);
      DOM.loadingOverlay?.classList.add("hidden");
    }
  });

  const unsubCritical = criticalDataErrorChannel.on((message) => {
    unsubCritical();
    stopConnectionMonitor();
    const overlay = DOM.loadingOverlay;
    if (overlay) {
      const spinner = overlay.querySelector('.loading-spinner');
      if (spinner) spinner.classList.add('u-hidden');
      overlay.querySelector('.loading-materia-row')?.classList.add('hidden');
      const text = overlay.querySelector('.loading-text');
      if (text) {
        text.classList.add('u-pre-wrap', 'u-text-error');
        text.textContent = message;
      }
    }
  });

  characterNameSignal.subscribe(() => renderMaintenanceStatus());

  mobsBatchUpdatedChannel.on(({ mobNos }) => {
    const mobMap = getMobMap();

    let needsSort = false;

    mobNos.forEach((mobNo: number) => {
      const mob = mobMap.get(String(mobNo));
      if (!mob) return;

      checkAndNotify(mob);

      const cards = cardCache.get(String(mobNo));
      if (cards) {
        cards.forEach(card => updateCardFull(card, mob));
      }

      if (hasMobSortKeyChanged(mob)) {
        needsSort = true;
      }
    });

    updateVisibleDetailCard(mobMap);

    if (needsSort) {
      invalidateSortCache();
      sortAndRedistribute();
    }
  });

  mobUpdatedChannel.on(({ mobNo, mob }) => {
    const mobMap = getMobMap();

    const cards = cardCache.get(String(mobNo));

    if (cards) {
      cards.forEach(card => updateCardFull(card, mob));
    }

    updateVisibleDetailCard(mobMap);

    if (hasMobSortKeyChanged(mob)) {
      invalidateSortCache();
      sortAndRedistribute();
    }
  });

  filterSignal.subscribe(() => {
    ensureAllMobsCalculated();
    invalidateFilterCache();
    filterAndRender({ quick: true });
  });

  mobsTickChannel.on(() => updateProgressBarsOptimized());
  let mapPreloaded = false;
  locationsSignal.subscribe(() => {
    updateVisibleCards();
    if (!mapPreloaded && getState().mobs.some(m => m.mapImage)) {
      mapPreloaded = true;
      preloadMapImages(getState().mobs);
    }
  });

  appNotifyChannel.on(({ message, type }) => {
    showToast(message, type);
  });
}

function attachMobCardEvents(): void {
  const containers = [
    document.getElementById("moblist-container"),
    document.getElementById("mobcard-detail")
  ].filter(Boolean) as HTMLElement[];

  containers.forEach(c => c.addEventListener("click", handleGeneralClick));

  const pane = document.getElementById("mobcard-pane");
  if (pane) {
    pane.addEventListener("click", (e) => {
      closePanel();
      if (e.target === pane && window.innerWidth < CONFIG.BREAKPOINT_PC) {
        setOpenMobCardNo(null);
        showDetailOnly();
      }
    });
  }
}

function handleGeneralClick(e: Event): void {
  const target = e.target as HTMLElement;
  const item = target.closest(".moblist-item, .mobcard-card") as HTMLElement | null;
  if (!item) return;

  const mobNo = parseInt(item.dataset.mobNo!, 10);
  const mob = getState().mobs.find(m => m.No === mobNo);
  if (!mob) return;

  const reportBtn = target.closest(".moblist-report-btn") as HTMLElement | null;
  if (reportBtn) {
    e.preventDefault();
    e.stopPropagation();
    if (!getState().isVerified) {
      openAuthModal();
      return;
    }
    const type = reportBtn.dataset.reportType || (mob.rank === 'A' ? 'instant' : 'modal');
    if (type === "modal") openReportModal(mobNo);
    else handleInstantReport(mobNo);
    return;
  }

  if (target.closest('[data-action="close-card"]')) {
    e.stopPropagation();
    closePanel();
    setOpenMobCardNo(null);
    showDetailOnly();
    return;
  }

  if (target.closest(".moblist-item") || target.classList.contains('mobcard-card')) {
    closePanel();
    dismissSearch();
    const currentOpen = getState().openMobCardNo;
    setOpenMobCardNo(currentOpen === mobNo ? null : mobNo);
    showDetailOnly();
  }
}

if ((window as any).appInterval) clearInterval((window as any).appInterval);
(window as any).appInterval = setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  updateProgressBarsOptimized();
}, EORZEA_MINUTE_MS);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    updateHeaderTime();
    updateProgressBarsOptimized(true);
    if (needsCatchUp) {
      needsCatchUp = false;
      invalidateSortCache();
      filterAndRender();
    }
  }
});

if (document.readyState === "loading") {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  queueMicrotask(initApp);
}