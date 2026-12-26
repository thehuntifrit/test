import { getDurationDHMParts, formatMMDDHHmm, formatMMDDHHmmss, DHMParts } from "./cal";
import { getState, isCulled, getStatusLabel, RANKS, DOM, CONFIG } from "./dataManager";
import { now as serverNow } from "./servertime";
import { Mob, SpawnPoint, CullStatus, RepopInfo } from "./types/mob";

// ─── 汎用ユーティリティ ─────────────────────────────────
const templateCache = new Map<string, HTMLTemplateElement>();

export function cloneTemplate(id: string): HTMLElement | null {
  let template = templateCache.get(id);
  if (!template) {
    const found = document.getElementById(id) as HTMLTemplateElement | null;
    if (!found) return null;
    templateCache.set(id, found);
    template = found;
  }
  return (template.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement | null;
}

// ─── ユーティリティ ─────────────────────────────────────
const EMPTY_DATETIME_NOSEC_TEXT = "--/-- --:--";
const formatOrPlaceholderNoSec = (val: any): string =>
  val ? formatMMDDHHmmss(val).replace(/:\d{2}$/, "") : EMPTY_DATETIME_NOSEC_TEXT;
const colonRaw = (text: string): string =>
  text.replace(/:/g, '<span class="clock-colon">:</span>');
const colonHtml = (text: string): string => `<span>${colonRaw(text)}</span>`;
const withSmallSec = (text: string): string =>
  `<span>${text.replace(/^(.*):(\d{2})$/, (_m, head: string, ss: string) =>
    `${colonRaw(head)}<span class="mobcard-sec"><span class="clock-colon">:</span>${ss}</span>`)}</span>`;
const setHtml = (el: HTMLElement, html: string): void => {
  if ((el as any)._html === html) return;
  (el as any)._html = html;
  el.innerHTML = html;
};

const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function escapeHtml(str: string): string {
  if (typeof str !== "string") return str;
  return str.replace(/[&<>"']/g, function (m) {
    return ESCAPE_MAP[m];
  });
}

function processText(text: string): string {
  return escapeHtml(text).replace(/\/\//g, "<br>");
}

export function renderNameWithInstance(container: HTMLElement, name: string): void {
  if (!container) return;
  const match = name.match(/^([1-9])_(.+)/);
  container.innerHTML = "";

  const textEl = document.createElement("span");
  textEl.className = "name-text";

  const displayName = match ? match[2] : name;
  if (match) {
    const badge = document.createElement("span");
    badge.className = "instance-badge";
    badge.textContent = match[1];
    container.appendChild(badge);
  }
  textEl.textContent = displayName;
  textEl.dataset.tip = displayName;
  textEl.setAttribute("data-tip-truncate", "");
  if (!container.classList.contains("moblist-name")) {
    textEl.setAttribute("data-tip-tap", "");
  }
  container.appendChild(textEl);
}

const MAP_RATIO_KEY = "mapRatioCache_v1";
const mapRatioCache: Record<string, string> = (() => {
  try { return JSON.parse(localStorage.getItem(MAP_RATIO_KEY) || "{}") || {}; } catch { return {}; }
})();

function rememberMapRatio(name: string, w: number, h: number): string {
  const ratio = `${w} / ${h}`;
  if (mapRatioCache[name] !== ratio) {
    mapRatioCache[name] = ratio;
    try { localStorage.setItem(MAP_RATIO_KEY, JSON.stringify(mapRatioCache)); } catch { /* 保存できなくても動く */ }
  }
  return ratio;
}

export function preloadMapImages(mobs: Mob[]): void {
  if (!Array.isArray(mobs) || mobs.length === 0) return;
  const mapNames = new Set<string>();
  mobs.forEach(m => {
    if (m.mapImage && m.rank !== RANKS.F) {
      mapNames.add(m.mapImage);
    }
  });

  const queue = Array.from(mapNames);

  const schedule = () => {
    if (queue.length === 0) return;
    if ("requestIdleCallback" in window) {
      (window as any).requestIdleCallback(loadNext, { timeout: 2000 });
    } else {
      setTimeout(loadNext, 100);
    }
  };

  const loadNext = () => {
    const name = queue.shift();
    if (!name) return;
    const img = new Image();
    const finish = () => {
      if (img.naturalWidth && img.naturalHeight) {
        rememberMapRatio(name, img.naturalWidth, img.naturalHeight);
      }
      schedule();
    };
    img.src = `./maps/${name}`;
    if (typeof img.decode === "function") {
      img.decode().then(finish, finish);
    } else {
      img.onload = finish;
      img.onerror = schedule;
    }
  };

  schedule();
}

// ─── 拡大鏡 ─────────────────────────────────────────────
export function initGlobalMagnifier(): void {
  if ((window as any).magnifierInitialized) return;
  (window as any).magnifierInitialized = true;

  const magnifier = DOM.globalMagnifier as HTMLElement | null;
  const wrapper = magnifier?.querySelector('.magnifier-content-wrapper') as HTMLElement | null;
  if (!magnifier || !wrapper) return;

  let activeMapImg: HTMLImageElement | null = null;
  let activeMapContainer: HTMLElement | null = null;
  let activeMapContainerRect: DOMRect | null = null;
  let magnifierRect: DOMRect | null = null;

  const closeMagnifier = () => {
    magnifier.classList.add('hidden');
    DOM.body.classList.remove('magnifier-active');
    activeMapImg = null;
    activeMapContainer = null;
    activeMapContainerRect = null;
    magnifierRect = null;
    wrapper.innerHTML = '';
    window.removeEventListener('mousemove', onMagnifierMouseMove);
  };

  const updateMagnifier = (e: { clientX: number; clientY: number }) => {
    if (!activeMapImg || !activeMapContainer || !activeMapContainerRect) return;

    const x = e.clientX - activeMapContainerRect.left;
    const y = e.clientY - activeMapContainerRect.top;

    if (x < 0 || y < 0 || x > activeMapContainerRect.width || y > activeMapContainerRect.height) {
      closeMagnifier();
      return;
    }

    if (!magnifierRect) {
      magnifierRect = magnifier.getBoundingClientRect();
    }
    const centerX = magnifierRect.width / 2;
    const centerY = magnifierRect.height / 2;

    const translateX = centerX - (x * CONFIG.MAP_ZOOM_SCALE);
    const translateY = centerY - (y * CONFIG.MAP_ZOOM_SCALE);

    magnifier.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
    wrapper.style.transform = `translate3d(${translateX}px, ${translateY}px, 0) scale(${CONFIG.MAP_ZOOM_SCALE})`;
  };

  let magnifierRafId: number | null = null;
  const onMagnifierMouseMove = (e: MouseEvent) => {
    if (magnifierRafId) cancelAnimationFrame(magnifierRafId);
    const x = e.clientX;
    const y = e.clientY;
    magnifierRafId = requestAnimationFrame(() => {
      updateMagnifier({ clientX: x, clientY: y });
    });
  };

  document.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 2) return;

    const targetEl = e.target as HTMLElement;
    const mapContainer = targetEl.closest('.map-container') as HTMLElement | null;
    if (!mapContainer) return;

    const mapImg = mapContainer.querySelector('.mob-map-img') as HTMLImageElement | null;
    if (!mapImg) return;

    e.preventDefault();

    const rect = mapContainer.getBoundingClientRect();
    const mapW = mapContainer.offsetWidth;
    const mapH = mapContainer.offsetHeight;

    activeMapContainer = mapContainer;
    activeMapImg = mapImg;
    activeMapContainerRect = rect;

    wrapper.innerHTML = '';
    const clone = mapContainer.cloneNode(true) as HTMLElement;

    clone.classList.remove('w-full', 'u-w-full', 'pc-map-box', 'cursor-crosshair', '!cursor-crosshair');
    clone.classList.add('magnifier-clone');

    clone.style.setProperty('--map-w', `${mapW}px`);
    clone.style.setProperty('--map-h', `${mapH}px`);

    wrapper.appendChild(clone);
    magnifier.classList.remove('hidden');
    DOM.body.classList.add('magnifier-active');

    window.addEventListener('mousemove', onMagnifierMouseMove);
    updateMagnifier(e);
  }, { capture: true });

  window.addEventListener('mouseup', (e: MouseEvent) => {
    if (e.button === 2 && activeMapImg) {
      closeMagnifier();
    }
  });

  document.addEventListener('contextmenu', (e: MouseEvent) => {
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest('.map-container')) {
      e.preventDefault();
    }
  });
}

// ─── タイマー表示 ────────────────────────────────────────
function shouldDisplayMemo(mob: Mob): boolean {
  const hasMemo = mob.memo_text?.trim();
  const isMemoNewer = (mob.memo_updated_at || 0) >= (mob.last_kill_time || 0);
  return !!(hasMemo && (isMemoNewer || !mob.last_kill_time));
}

interface TimeLabelResult {
  label: string;
  labelStatus?: string;
  isTimedMob: boolean;
  dhm: DHMParts | null;
  isInWindow: boolean;
}

export function computeTimeLabel(mob: Mob): TimeLabelResult {
  const info = mob.repopInfo || {} as RepopInfo;
  const now = serverNow() / 1000;

  if (!info.status) {
    return { label: "", isTimedMob: false, dhm: null, isInWindow: false };
  }

  const isTimeOverRaw = !!info.maxRepop && now >= info.maxRepop;
  const isInWindow = !!info.isInConditionWindow;
  const isNextWindow = !isInWindow && !!info.nextConditionSpawnDate && (now < info.nextConditionSpawnDate.getTime() / 1000);
  const isTimedMob = !!(info.isInConditionWindow || info.nextConditionSpawnDate);

  let labelStatus = info.status;
  if (isTimedMob) {
    if (isInWindow) {
      labelStatus = "ConditionActive";
    } else if (info.nextConditionSpawnDate) {
      labelStatus = "NextCondition";
    }
  }

  const label = getStatusLabel(labelStatus, mob.rank);

  const windowStartSec = info.nextConditionSpawnDate ? info.nextConditionSpawnDate.getTime() / 1000 : null;
  const windowEndSec = info.conditionWindowEnd ? info.conditionWindowEnd.getTime() / 1000 : null;

  let targetSec: number;
  if (isInWindow && windowEndSec !== null) {
    targetSec = windowEndSec;
  } else if (windowStartSec !== null && windowStartSec > now) {
    targetSec = windowStartSec;
  } else if (info.minRepop && now < info.minRepop) {
    targetSec = info.minRepop;
  } else {
    targetSec = info.maxRepop || 0;
  }

  const showAsOverdue = isTimeOverRaw && !isInWindow && !isNextWindow;

  if (showAsOverdue && info.maxRepop) {
    targetSec = info.maxRepop;
  }

  const secondsRemaining = Math.max(0, showAsOverdue ? (now - targetSec) : (targetSec - now));
  const dhm = getDurationDHMParts(secondsRemaining);

  return { label, labelStatus, isTimedMob, dhm, isInWindow };
}

function updateTimerRichHTML(el: HTMLElement, dhm: DHMParts | null) {
  if (!dhm) {
    el.innerHTML = "--/-- --:--";
    el.className = 'mobcard-timer';
    (el as any)._rich = false;
    (el as any)._parts = null;
    return;
  }

  if (!(el as any)._rich) {
    const templateNode = cloneTemplate('timer-rich-template');
    if (templateNode) {
      el.innerHTML = templateNode.innerHTML;
      (el as any)._rich = true;
      (el as any)._parts = null;
    }
  }

  if (el.className !== 'mobcard-timer') el.className = 'mobcard-timer';

  const { h, m } = dhm;

  let parts = (el as any)._parts as { h: HTMLElement | null; hNum: Element | null; m: HTMLElement | null; mNum: Element | null } | null;
  if (!parts) {
    const hPart = el.querySelector('.h-part') as HTMLElement | null;
    const mPart = el.querySelector('.m-part') as HTMLElement | null;
    parts = {
      h: hPart,
      hNum: hPart ? hPart.querySelector('.mobcard-timer-num') : null,
      m: mPart,
      mNum: mPart ? mPart.querySelector('.mobcard-timer-num') : null
    };
    (el as any)._parts = parts;
  }

  const format = (elPart: HTMLElement | null, numEl: Element | null, num: string, unit: string) => {
    if (!elPart) return;
    const isHidden = unit === 'h' && (Number(num) === 0 || !num);
    elPart.classList.toggle('hidden', isHidden);
    if (!isHidden && numEl) {
      const paddedLine = String(num || 0).padStart(2, '0').replace(/^0/, '&nbsp;');
      if ((numEl as any)._v !== paddedLine) {
        (numEl as any)._v = paddedLine;
        numEl.innerHTML = paddedLine;
      }
    }
  };

  format(parts.h, parts.hNum, h, 'h');
  format(parts.m, parts.mNum, m, 'm');
}

// ─── スポーンポイント ───────────────────────────────────
interface SpawnCountInfoResult {
  countInfo: { type: string; value: number; unit: string } | null;
  remainingCount: number;
  spawnCullStatus: Record<string, CullStatus>;
  validSpawnPoints: SpawnPoint[];
}

export function getSpawnCountInfo(mob: Mob): SpawnCountInfoResult {
  const stateVal = getState();
  const instance = mob.No % 10;
  const key = `${mob.area}_${instance}`;
  const mobLocationsData = stateVal.mobLocations?.[key];
  const spawnCullStatus = mobLocationsData || mob.spawn_cull_status || {};
  const validSpawnPoints = getValidSpawnPoints(mob, spawnCullStatus);
  const remainingCount = validSpawnPoints.length;
  let countInfo = null;

  if (remainingCount === 1) {
    const pointNumber = parseInt(validSpawnPoints[0]?.id?.slice(-2) || "0", 10);
    countInfo = { type: 'single', value: pointNumber, unit: '番' };
  } else if (remainingCount > 1) {
    countInfo = { type: 'multiple', value: remainingCount, unit: '' };
  }
  return { countInfo, remainingCount, spawnCullStatus, validSpawnPoints };
}

function getValidSpawnPoints(mob: Mob, spawnCullStatus: Record<string, CullStatus>): SpawnPoint[] {
  return (mob.locations ?? []).filter(point => {
    const isTargetRank = point.mob_ranks.some(r => r === RANKS.S || r === RANKS.A);
    if (!isTargetRank) return false;
    const pointStatus = spawnCullStatus?.[point.id];
    return !isCulled(pointStatus, mob.No, mob);
  });
}

function drawSpawnPoint(point: SpawnPoint, spawnCullStatus: Record<string, CullStatus>, mobNo: number, rank: string, isLastOne: boolean, culledOverride?: boolean): HTMLElement | null {
  const el = cloneTemplate('spawn-point-template');
  if (!el) return null;

  const pointStatus = spawnCullStatus?.[point.id];
  const isCulledFlag = culledOverride ?? isCulled(pointStatus, mobNo);
  const isS_A_Cullable = point.mob_ranks.some(r => r === RANKS.S || r === RANKS.A);
  const isB_Only = point.mob_ranks.every(r => r.startsWith("B"));

  let colorClass = "";
  let dataIsInteractive = "false";

  if (isLastOne) {
    colorClass = "color-lastone";
    dataIsInteractive = "false";
  } else if (isS_A_Cullable) {
    const rankB = point.mob_ranks.find(r => r.startsWith("B"));
    if (isCulledFlag) {
      colorClass = rankB === "B1" ? "color-b1-culled" : "color-b2-culled";
    } else {
      colorClass = rankB === "B1" ? "color-b1" : "color-b2";
    }
    dataIsInteractive = "true";
  } else if (isB_Only) {
    const rankB = point.mob_ranks[0];
    colorClass = rankB === "B1" ? "color-b1-only" : "color-b2-only";
    dataIsInteractive = "false";
  }

  el.className = `spawn-point ${colorClass}`;
  el.style.setProperty('--point-x', `${point.x}%`);
  el.style.setProperty('--point-y', `${point.y}%`);

  const pointNumber = parseInt(point.id.slice(-2), 10);
  const myId = getState().lodestoneId;
  const isMine = !!myId && String((pointStatus as any)?.reporter_id ?? "") === myId;
  const stateText = isLastOne ? "(確)" : isCulledFlag ? (isMine ? "(自分済)" : "(済)") : "";
  el.dataset.tip = `${pointNumber} ${stateText}`.trim();

  Object.assign(el.dataset, {
    locationId: point.id,
    mobNo: String(mobNo),
    rank: rank,
    isCulled: String(isCulledFlag),
    isLastone: isLastOne ? "true" : "false",
    isInteractive: dataIsInteractive
  });

  return el;
}

// ─── カード作成 ─────────────────────────────────────────
export function createMobCard(mob: Mob, isDetailView = false): HTMLElement {
  if (isDetailView) return renderMobCard(mob);
  return createSimpleMobItem(mob);
}

function renderMobCard(mob: Mob): HTMLElement {
  const template = DOM.cardTemplate;
  if (!template) return document.createElement('div');
  const clone = template.content.cloneNode(true) as HTMLElement;
  const card = clone.querySelector('.mobcard-card') as HTMLElement;

  const rank = mob.rank;

  card.dataset.mobNo = String(mob.No);
  card.dataset.rank = rank;

  const nameEl = card.querySelector('.mobcard-name') as HTMLElement | null;
  if (nameEl) {
    renderNameWithInstance(nameEl, mob.name);
    nameEl.dataset.rank = rank;
  }

  const memoEl = card.querySelector('.mobcard-memo-input') as (HTMLInputElement | HTMLTextAreaElement) | null;
  if (memoEl) {
    if (document.activeElement !== memoEl) {
      memoEl.value = mob.memo_text || '';
    }
    memoEl.dataset.mobNo = String(mob.No);
    setTimeout(() => adjustMemoHeight(memoEl), 0);
  }

  const mapSection = card.querySelector('.map-section') as HTMLElement | null;
  if (mapSection) {
    if (mob.rank !== RANKS.F && mob.mapImage) {
      mapSection.classList.remove('hidden');
      updateMapOverlay(card, mob);
    } else {
      mapSection.classList.add('hidden');
    }
  }

  card.querySelectorAll('.moblist-report-btn').forEach(btn => {
    const htmlBtn = btn as HTMLElement;
    htmlBtn.dataset.reportType = rank === RANKS.A ? 'instant' : 'modal';
    htmlBtn.dataset.mobNo = String(mob.No);
  });

  updateAreaInfo(card, mob);
  updateDetailCardRealtime(card, mob);

  return card;
}

export function createSimpleMobItem(mob: Mob): HTMLElement {
  const item = cloneTemplate('moblist-item-template');
  if (!item) return document.createElement('div');

  item.classList.add(`rank-${mob.rank.toLowerCase()}`);
  item.dataset.mobNo = String(mob.No);
  item.dataset.rank = mob.rank;

  const rankBadge = item.querySelector('.moblist-rank-badge') as HTMLElement | null;
  if (rankBadge) {
    rankBadge.textContent = mob.rank;
    rankBadge.dataset.rank = mob.rank;
  }

  const nameEl = item.querySelector('.moblist-name') as HTMLElement | null;
  if (nameEl) {
    renderNameWithInstance(nameEl, mob.name);
    nameEl.dataset.rank = mob.rank;
  }

  const areaEl = item.querySelector('.moblist-area') as HTMLElement | null;
  if (areaEl) {
    areaEl.textContent = mob.area || "";
  }

  const reportBtn = item.querySelector('.moblist-report-btn') as HTMLElement | null;
  if (reportBtn) {
    reportBtn.dataset.mobNo = String(mob.No);
    reportBtn.dataset.reportType = mob.rank === 'A' ? 'instant' : 'modal';
  }

  updateSimpleMobItem(item, mob);
  return item;
}

// ─── リアルタイム更新用 ─────────────────────────
function updateDetailCardRealtime(card: HTMLElement, mob: Mob): void {
  const timeLabelObj = computeTimeLabel(mob);
  updateProgressBar(card, mob, timeLabelObj);
  updateProgressText(card, mob, timeLabelObj);
  updateExpandablePanel(card, mob);
  updateMobCount(card, mob);
}

export function updateProgressBar(element: HTMLElement, mob: Mob, timeLabelObj: TimeLabelResult | null = null): void {
  const { labelStatus } = timeLabelObj || computeTimeLabel(mob);
  const { elapsedPercent, status: repopStatus } = mob.repopInfo || {};

  const ring = getEl(element, '.percent, .moblist-percent', 'percent');
  if (ring) {
    let pct = Math.max(0, Math.min(100, Math.floor(elapsedPercent || 0)));
    if (repopStatus === "MaxOver") pct = 100;
    if (labelStatus === "Next" || labelStatus === "Maintenance") pct = 0;
    const val = String(pct / 100);
    if (ring.style.getPropertyValue('--prog-percent') !== val) {
      ring.style.setProperty('--prog-percent', val);
    }
  }

  if (element.classList.contains('moblist-item') && mob.repopInfo) {
    const isInCondition = !!mob.repopInfo.isInConditionWindow && !mob.repopInfo.isMaintenanceStop && !mob.repopInfo.isBlockedByMaintenance;
    const currentBlink = element.classList.contains('moblist-highlight-white');
    if (currentBlink !== isInCondition) {
      element.classList.toggle('moblist-highlight-white', isInCondition);
    }
  }
}

export function updateProgressText(element: HTMLElement, mob: Mob, timeLabelObj: TimeLabelResult | null = null): void {
  const { status } = mob.repopInfo || {};
  const timeLabel = timeLabelObj || computeTimeLabel(mob);
  const { label, labelStatus, dhm, isTimedMob } = timeLabel;
  const isMaint = !!(mob.repopInfo?.isBlockedByMaintenance || mob.repopInfo?.isMaintenanceStop || mob.repopInfo?.status === "Maintenance");

  const timeContainer = getEl(element, '.moblist-time', 'timeContainer');
  const percentEl = getEl(element, '.percent, .moblist-percent', 'percent');

  if (timeContainer && element.classList.contains('moblist-item')) {
    let inner = getEl(element, '.timer-inner-grid', 'timerInner');
    if (!inner) {
      timeContainer.innerHTML = "";
      inner = document.createElement("div");
      inner.className = "timer-inner-grid";
      const newLabelSpan = document.createElement("span");
      newLabelSpan.className = "timer-label timer-label-base";
      const timerNode = document.createElement('span');
      timerNode.className = 'mobcard-timer';
      inner.appendChild(newLabelSpan);
      inner.appendChild(timerNode);
      timeContainer.appendChild(inner);
    }

    updateTimerRichHTML(getEl(inner, '.mobcard-timer', 'timerNode') as HTMLElement, dhm);
    const isTimedLabel = isTimedMob && (labelStatus === "ConditionActive" || labelStatus === "NextCondition");
    const labelSpan = getEl(inner, '.timer-label-base', 'timerLabel') as HTMLElement;
    const newClass = `timer-label timer-label-base ${isTimedLabel ? 'status-' + labelStatus!.toLowerCase() + ' is-timed-badge' : ''}`;
    if (labelSpan.className !== newClass) labelSpan.className = newClass;
    const displayText = isTimedLabel ? label : "";
    if (labelSpan.textContent !== displayText) labelSpan.textContent = displayText;
    const timedValue = isTimedMob ? "1" : "0";
    if (element.dataset.timed !== timedValue) element.dataset.timed = timedValue;
    const timeCol = getEl(element, '.moblist-time-col', 'timeCol');
    const repop = mob.repopInfo;
    const tipText = (isTimedMob && repop?.nextConditionSpawnDate && repop.conditionWindowEnd)
      ? `In ${formatMMDDHHmmss(repop.nextConditionSpawnDate)}\nOut ${formatMMDDHHmmss(repop.conditionWindowEnd)}`
      : "";
    if (timeCol) {
      if (tipText) {
        if (timeCol.dataset.tip !== tipText) timeCol.dataset.tip = tipText;
        if (!timeCol.hasAttribute('data-tip-tap')) timeCol.setAttribute('data-tip-tap', '');
      } else if (timeCol.dataset.tip !== undefined) {
        delete timeCol.dataset.tip;
        timeCol.removeAttribute('data-tip-tap');
      }
    }
  }

  if (percentEl) {
    const { elapsedPercent } = mob.repopInfo || {};
    const raw = Math.max(0, Math.min(100, elapsedPercent || 0));
    const percentValue = status === "MaxOver" ? "100" : String(Math.floor(raw));

    if (percentEl.textContent !== percentValue) percentEl.textContent = percentValue;
    percentEl.dataset.digits = String(percentValue.length);
    percentEl.classList.toggle("max-over", status === "MaxOver");
    percentEl.classList.toggle("pct-0", (status === "Next" || raw === 0) && status !== "MaxOver");

    let pctTier = "blue";
    if (raw >= 80) pctTier = "orange";
    else if (raw >= 60) pctTier = "yellow";
    else if (raw >= 30) pctTier = "green";

    if (percentEl.dataset.pctTier !== pctTier) {
      percentEl.dataset.pctTier = pctTier;
    }
  }

  element.classList.toggle("is-pre-repop", status === "Next" || status === "Maintenance");
  element.classList.toggle("maintenance-gray-out", isMaint);
}

function getEl(parent: any, selector: string, key: string): HTMLElement | null {
  if (!parent._cache) parent._cache = {};
  if (parent._cache[key]) return parent._cache[key];
  const el = parent.querySelector(selector) as HTMLElement | null;
  if (el) parent._cache[key] = el;
  return el;
}

export function updateExpandablePanel(card: HTMLElement, mob: Mob): void {
  const { minRepop, maxRepop } = mob.repopInfo || {};

  const elMin = getEl(card, "[data-min-repop]", "minRepop");
  const elMax = getEl(card, "[data-max-repop]", "maxRepop");
  const elNext = getEl(card, "[data-next-possible]", "nextPossible");
  const elLast = getEl(card, "[data-last-kill]", "lastKill");

  if (elMin) setHtml(elMin, colonHtml(formatOrPlaceholderNoSec(minRepop)));
  if (elMax) setHtml(elMax, colonHtml(formatOrPlaceholderNoSec(maxRepop)));

  if (elNext && mob.repopInfo) {
    if (mob.repopInfo.nextConditionSpawnDate) {
      setHtml(elNext, withSmallSec(formatMMDDHHmmss(mob.repopInfo.nextConditionSpawnDate)));
      elNext.classList.add('text-yellow');
    } else {
      setHtml(elNext, colonHtml(EMPTY_DATETIME_NOSEC_TEXT));
      elNext.classList.remove('text-yellow');
    }
  }

  if (elLast) setHtml(elLast, colonHtml(formatOrPlaceholderNoSec(mob.last_kill_time)));

  elMin?.classList.toggle('is-empty', !minRepop);
  elMax?.classList.toggle('is-empty', !maxRepop);
  elNext?.classList.toggle('is-empty', !mob.repopInfo?.nextConditionSpawnDate);
  elLast?.classList.toggle('is-empty', !mob.last_kill_time);

  const elMemoInput = getEl(card, ".mobcard-memo-input", "memoInput") as (HTMLInputElement | HTMLTextAreaElement) | null;
  if (elMemoInput) {
    if (elMemoInput.dataset.mobNo !== String(mob.No)) elMemoInput.dataset.mobNo = String(mob.No);
    if (document.activeElement !== elMemoInput) {
      const newValue = mob.memo_text || "";
      if (elMemoInput.value !== newValue) {
        elMemoInput.value = newValue;
        adjustMemoHeight(elMemoInput);
      }
    }
  }

  const elCondition = getEl(card, ".condition-text", "conditionText");
  if (elCondition) {
    const conditionText = mob.condition ? processText(mob.condition) : "特別な出現条件はありません。";
    if (elCondition.innerHTML !== conditionText) elCondition.innerHTML = conditionText;
  }
}

export function updateMemoIcon(card: HTMLElement, mob: Mob): void {
  const memoIconContainer = getEl(card, '.memo-icon-container', 'memoIconContainer');
  if (!memoIconContainer) return;
  const shouldShowMemo = shouldDisplayMemo(mob);
  const memoText = (mob.memo_text || '').trim();

  if ((memoIconContainer as any)._lastShow === shouldShowMemo && (memoIconContainer as any)._lastText === memoText) return;
  (memoIconContainer as any)._lastShow = shouldShowMemo;
  (memoIconContainer as any)._lastText = memoText;

  memoIconContainer.innerHTML = '';
  if (shouldShowMemo) {
    memoIconContainer.classList.remove('hidden');
    memoIconContainer.dataset.tip = memoText;
    memoIconContainer.setAttribute('data-tip-tap', '');
    const el = cloneTemplate('memo-icon-template') as HTMLElement | null;
    if (el) {
      memoIconContainer.appendChild(el);
    }
  } else {
    memoIconContainer.classList.add('hidden');
    delete memoIconContainer.dataset.tip;
  }
}

export function updateMobCount(card: HTMLElement, mob: Mob, precomputed?: SpawnCountInfoResult): void {
  const countContainer = getEl(card, '.moblist-count', 'mobCount');
  if (!countContainer) return;

  const { countInfo } = precomputed || getSpawnCountInfo(mob);
  if (!countInfo || mob.rank === 'F') {
    if (countContainer.firstChild) countContainer.innerHTML = "";
    (countContainer as any)._lastCacheKey = "";
    return;
  }

  const cacheKey = `${countInfo.type}-${countInfo.value}`;
  if ((countContainer as any)._lastCacheKey === cacheKey) return;
  (countContainer as any)._lastCacheKey = cacheKey;

  const el = cloneTemplate('spawn-count-template');
  if (el) {
    el.classList.add(countInfo.type === 'single' ? 'is-single' : 'is-multiple');

    const numEl = el.querySelector('.count-num') as HTMLElement | null;
    if (numEl) numEl.textContent = String(countInfo.value);

    countContainer.innerHTML = "";
    countContainer.appendChild(el);
  }
}

function updateAreaInfo(card: HTMLElement, mob: Mob): void {
  const areaName = mob.area || "--";
  const expName = mob.Expansion || "--";
  const rank = mob.rank || RANKS.A;

  card.querySelectorAll('.mob-rank-badge, .mobcard-rank').forEach(badge => {
    badge.textContent = rank;
    (badge as HTMLElement).dataset.rank = rank;
  });

  card.querySelectorAll('.detail-area').forEach(el => el.textContent = areaName);
  card.querySelectorAll('.detail-expansion').forEach(el => el.textContent = `| ${expName}`);
}

export function adjustMemoHeight(el: HTMLElement | null): void {
  if (!el || el.tagName !== 'TEXTAREA') return;
  const textArea = el as HTMLTextAreaElement;
  textArea.style.setProperty('--memo-h', '0px');
  const h = textArea.scrollHeight;
  if (h > 0) textArea.style.setProperty('--memo-h', Math.max(24, h) + 'px');
  else textArea.style.removeProperty('--memo-h');
}

export function updateMapOverlay(card: HTMLElement, mob: Mob, precomputed?: SpawnCountInfoResult): void {
  const isDetail = card.classList.contains('mobcard-card');
  const mapContainer = getEl(card, '.map-container', 'mapContainer');
  if (!mapContainer) return;

  const mapSection = getEl(card, '.map-section', 'mapSection');

  if (mob.rank === RANKS.F) {
    mapContainer.classList.add('hidden');
    if (mapSection) mapSection.classList.add('hidden');
    const mapOverlay = getEl(mapContainer, '.map-overlay', 'mapOverlay');
    if (mapOverlay) {
      mapOverlay.innerHTML = "";
      delete (mapOverlay as any)._lastPointsHash;
    }
    return;
  }

  if (!mob.mapImage) {
    mapContainer.classList.add('hidden');
    if (mapSection) mapSection.classList.add('hidden');
    return;
  }

  const mapImg = getEl(mapContainer, '.mob-map-img', 'mapImg') as HTMLImageElement | null;
  const mapOverlay = getEl(mapContainer, '.map-overlay', 'mapOverlay');
  if (!mapOverlay) return;

  if (!isDetail) {
    if (mapOverlay.innerHTML !== "") {
      mapOverlay.innerHTML = "";
      delete (mapOverlay as any)._lastPointsHash;
    }
    return;
  }

  if (mapImg && mob.mapImage && mapImg.dataset.mobMap !== mob.mapImage) {
    const mapName = mob.mapImage;
    if (mapImg.decoding !== "async") mapImg.decoding = "async";
    mapImg.loading = "eager";
    mapImg.classList.remove("is-loaded");

    if (mapRatioCache[mapName]) mapContainer.style.setProperty("--map-ratio", mapRatioCache[mapName]);
    else mapContainer.style.removeProperty("--map-ratio");

    mapImg.onload = () => {
      if (mapImg.naturalWidth && mapImg.naturalHeight) {
        mapContainer.style.setProperty("--map-ratio", rememberMapRatio(mapName, mapImg.naturalWidth, mapImg.naturalHeight));
      }
      mapImg.classList.add("is-loaded");
    };
    mapImg.src = `./maps/${mapName}`;
    if (mapImg.complete && mapImg.naturalWidth) {
      mapContainer.style.setProperty("--map-ratio", rememberMapRatio(mapName, mapImg.naturalWidth, mapImg.naturalHeight));
      mapImg.classList.add("is-loaded");
    }
    mapImg.alt = `${mob.area} Map`;
    mapImg.dataset.mobMap = mob.mapImage;
    mapContainer.classList.remove('hidden');
    delete mapContainer.dataset.locationLoading;
  }
  if (mapContainer.classList.contains('hidden')) return;

  if (mob.mapImage && mob.locations) {
    const { spawnCullStatus, validSpawnPoints } = precomputed || getSpawnCountInfo(mob);
    const isOneLeft = (validSpawnPoints?.length || 0) === 1;

    const timeEl = getEl(card, '.map-update-time', 'mapUpdateTime');
    if (timeEl) {
      let latest = 0;
      if (spawnCullStatus) {
        Object.values(spawnCullStatus).forEach(p => {
          if (p.culled_at && (p.culled_at as any).seconds) latest = Math.max(latest, (p.culled_at as any).seconds);
          if (p.uncull_at && (p.uncull_at as any).seconds) latest = Math.max(latest, (p.uncull_at as any).seconds);
        });
      }
      setHtml(timeEl, latest > 0
        ? `<span class="map-update-label">最終更新：</span>${colonRaw(formatMMDDHHmm(latest))}`
        : `<span class="map-update-label">最終更新：</span>${colonRaw("--/-- --:--")}`);
    }

    const myId = getState().lodestoneId || "";
    const locations = mob.locations ?? [];
    const validPointIds = new Set(validSpawnPoints.map(p => p.id));
    const culledFlags = locations.map(p => {
      const isTargetRank = p.mob_ranks.some(r => r === RANKS.S || r === RANKS.A);
      return isTargetRank && !validPointIds.has(p.id);
    });
    const currentPointsHash = locations.map((p, i) => {
      const st = spawnCullStatus?.[p.id];
      const mine = !!myId && String((st as any)?.reporter_id ?? "") === myId;
      return `${p.id}-${culledFlags[i]}-${mine ? 1 : 0}`;
    }).join("|") + `|${isOneLeft}`;
    if ((mapOverlay as any)._lastPointsHash !== currentPointsHash) {
      mapOverlay.innerHTML = "";
      const fragment = document.createDocumentFragment();
      locations.forEach((point, i) => {
        const isThisPointTheLastOne = isOneLeft && point.id === validSpawnPoints[0]?.id;
        const pointEl = drawSpawnPoint(point, spawnCullStatus, mob.No, point.mob_ranks.includes("B2") ? "B2" : point.mob_ranks.includes("B1") ? "B1" : point.mob_ranks[0], isThisPointTheLastOne, culledFlags[i]);
        if (pointEl) fragment.appendChild(pointEl);
      });
      mapOverlay.appendChild(fragment);
      (mapOverlay as any)._lastPointsHash = currentPointsHash;
    }
  }
}

export function updateSimpleMobItem(item: HTMLElement, mob: Mob): void {
  const timeLabelObj = computeTimeLabel(mob);
  updateProgressBar(item, mob, timeLabelObj);
  updateProgressText(item, mob, timeLabelObj);
  updateMobCount(item, mob);
  updateMemoIcon(item, mob);
}
