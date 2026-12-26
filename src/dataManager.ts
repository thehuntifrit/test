import { Mob, RepopInfo, CullStatus } from "./types/mob";
import { AppState, FilterState } from "./types/state";
import { calculateRepop } from "./cal";
import { subscribeMobStatusDocs, subscribeMobLocations, subscribeMobMemos, subscribeMaintenance, resetRealtimeStatus } from "./server";
import { now as serverNow } from "./servertime";
import {
    maintenanceSignal,
    characterNameSignal,
    notificationEnabledSignal,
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

// ─── 定数・設定 ─────────────────────────────────────────
export const EXPANSION_MAP: Record<number, string> = { 1: "新生", 2: "蒼天", 3: "紅蓮", 4: "漆黒", 5: "暁月", 6: "黄金" };

export const RANKS = {
    S: "S",
    A: "A",
    F: "F",
    ALL: "ALL",
    S_RANK: "S rank",
    A_RANK: "A rank",
    FATE: "FATE",
    FATE_FULL: "F.A.T.E."
};

const MOB_DATA_URL = "./json/mob_data.json";
const MOB_LOCATIONS_URL = "./json/mob_locations.json";
const MOB_ALIASES_URL = "./json/mob_aliases.json";
const MAINTENANCE_URL = "./json/maintenance.json";

export let mobAliasMap: Map<string, string[]> = new Map();

export const CONFIG = {
    CONNECTION_NOTICE_MS: 5000,
    LOADING_FORCE_END_MS: 5000,
    TIER_B_UPDATE_INTERVAL: 60000,
    TOAST_DURATION: 4000,
    CLICK_THRESHOLD: 1000,
    DEBOUNCE_DELAY: 100,
    BREAKPOINT_PC: 900,
    NOTIFICATION_OFFSET_MS: 120000,
    MAINTENANCE_SHOW_BEFORE_MS: 604800000,
    MAINTENANCE_SHOW_AFTER_MS: 345600000,
    MAP_ZOOM_SCALE: 2.0,
    AUTH_TIMEOUT: 5000,
    REPORT_FUTURE_THRESHOLD: 600000,
    REPORT_EARLY_THRESHOLD: 300000,
    MEMO_MAX_LENGTH: 30,
    FIRESTORE_LOAD_TIMEOUT: 8000
};

const STATUS_LABELS: Record<string, string | { S: string; others: string }> = {
    Maintenance: "停止",
    MaxOver: "超過",
    ConditionActive: "‼️",
    PopWindow: "残り",
    Next: { S: "次回", others: "残り" },
    NextCondition: "⏳",
    Unknown: "未定"
};

export const DOM = {
    pcLeftList: document.getElementById('moblist-container'),
    pcRightDetail: document.getElementById('mobcard-detail'),
    reportModal: document.getElementById('report-modal'),
    reportForm: document.getElementById('report-form') as HTMLFormElement | null,
    modalMobName: document.getElementById('modal-mob-name'),
    modalStatus: document.getElementById('modal-status'),
    modalTimeInput: document.getElementById('report-datetime') as HTMLInputElement | null,
    modalForceSubmit: document.getElementById('report-force-submit') as HTMLInputElement | null,
    authModal: document.getElementById('auth-modal'),
    authVCode: document.getElementById('auth-v-code'),
    authStatus: document.getElementById('auth-modal-status'),
    authLodestoneId: document.getElementById('auth-lodestone-id') as HTMLInputElement | null,
    loadingOverlay: document.getElementById('loading-overlay'),
    appNav: document.getElementById('appnav'),
    manualModal: document.getElementById('manual-modal'),
    readmeContainer: document.getElementById('readme-container'),
    body: document.body,
    filterAccordion: document.getElementById('sidebar-filter-accordion'),
    cardTemplate: document.getElementById('mobcard-card-template') as HTMLTemplateElement | null,
    globalMagnifier: document.getElementById('global-magnifier'),
    authCopyCodeBtn: document.getElementById('auth-copy-code'),
    authVerifyBtn: document.getElementById('auth-verify') as HTMLButtonElement | null,
    closeManualModalBtn: document.getElementById('close-manual-modal'),
    notificationToggle: document.getElementById('appnav-notification-toggle') as HTMLInputElement | null,
    notifyPopup: document.querySelector('.js-notify-popup') as HTMLElement | null,
    volumeSlider: document.getElementById('notify-volume-slider') as HTMLInputElement | null,
    cancelReportBtn: document.getElementById('cancel-report'),
    authCancelBtn: document.getElementById('auth-cancel')
};

export function getStatusLabel(status: string, rank: string): string {
    const mapping = STATUS_LABELS[status] || STATUS_LABELS.Unknown;
    if (typeof mapping === "object") {
        return rank === 'S' ? mapping.S : mapping.others;
    }
    return mapping;
}

export function safeJsonParse(str: string | null, fallback: any = null): any {
    if (!str) return fallback;
    try {
        return JSON.parse(str);
    } catch (e) {
        return fallback;
    }
}

export function extractLodestoneId(input: string | null): string | null {
    if (!input) return null;
    const trimmed = input.trim();
    const idMatch = trimmed.match(/character\/(\d+)/);
    const lodestoneId = idMatch ? idMatch[1] : trimmed.match(/^\d+$/) ? trimmed : null;

    if (!lodestoneId || lodestoneId.length > 20) return null;
    return lodestoneId;
}

export function handleAppError(error: any, context = "エラーが発生しました", notifyUser = true): void {
    const message = error.message || String(error);
    console.error(`[${context}]`, error);

    if (notifyUser) {
        appNotifyChannel.emit({ message: `${context}: ${message}`, type: 'error' });
    }
}

["user_uuid", "lodestone_id", "character_name", "is_verified"].forEach(k => localStorage.removeItem(k));

// ─── State ──────────────────────────────────────────────
const state: AppState = {
    userId: null,
    lodestoneId: null,
    characterName: null,
    isVerified: false,
    mobs: [],
    maintenance: null,
    initialLoadComplete: false,

    filter: ((): FilterState => {
        const val = localStorage.getItem("huntFilterState");
        const parsed = safeJsonParse(val, null);
        const allAreas = Array.from(new Set(Object.values(EXPANSION_MAP)));
        const allRanks = [RANKS.S, RANKS.A, RANKS.F];

        if (!parsed) {
            return {
                rank: RANKS.ALL,
                clickStep: 2,
                areaSets: {
                    S: new Set<string>(allAreas),
                    A: new Set<string>(allAreas),
                    F: new Set<string>(allAreas),
                    ALL: new Set<string>(allAreas)
                },
                allRankSet: new Set<string>(allRanks)
            };
        }

        const clickStep = parsed.clickStep !== undefined ? parsed.clickStep : 2;

        const rawAreaSets = parsed.areaSets;
        const isOldEmptyAreaSets = !rawAreaSets || (
            (!rawAreaSets.S || rawAreaSets.S.length === 0) &&
            (!rawAreaSets.A || rawAreaSets.A.length === 0) &&
            (!rawAreaSets.F || rawAreaSets.F.length === 0)
        );

        const areaSets: Record<string, Set<string>> = isOldEmptyAreaSets
            ? {
                S: new Set<string>(allAreas),
                A: new Set<string>(allAreas),
                F: new Set<string>(allAreas),
                ALL: new Set<string>(allAreas)
            }
            : {
                S: new Set<string>(Array.isArray(rawAreaSets?.S) ? rawAreaSets.S : allAreas),
                A: new Set<string>(Array.isArray(rawAreaSets?.A) ? rawAreaSets.A : allAreas),
                F: new Set<string>(Array.isArray(rawAreaSets?.F) ? rawAreaSets.F : allAreas),
                ALL: new Set<string>(Array.isArray(rawAreaSets?.ALL) ? rawAreaSets.ALL : allAreas)
            };

        const allRankSet = new Set<string>(
            Array.isArray(parsed.allRankSet) && parsed.allRankSet.length > 0
                ? parsed.allRankSet
                : allRanks
        );

        return {
            rank: parsed.rank || RANKS.ALL,
            clickStep,
            areaSets,
            allRankSet
        };
    })(),
    openMobCardNo: null,
    notificationEnabled: localStorage.getItem("huntNotificationEnabled") === "true",
    notificationVolume: parseInt(localStorage.getItem("huntNotificationVolume") ?? "40", 10),
    pendingStatusMap: null,
    pendingMaintenanceData: null,
    pendingLocationsMap: null,
    pendingMemoData: null,
    _filterVersion: 0,
    sMobMap: new Map<string, Mob>(),
    mobsMap: new Map<string, Mob>(),
    hasUnreadTelop: false,
    mobLocations: {}
};

export function getState(): AppState {
    return state;
}

export function setUserId(uid: string | null): void {
    state.userId = uid;
}

export function setLodestoneId(id: string | null): void {
    state.lodestoneId = id;
}

export function setCharacterName(name: string | null): void {
    state.characterName = name;
    characterNameSignal.set(name);
}

export function setVerified(verified: boolean): void {
    state.isVerified = verified;
}

let authChecked = false;

export function isAuthChecked(): boolean {
    return authChecked;
}

export function setAuthChecked(checked: boolean): void {
    authChecked = checked;
}

function setMobs(data: Mob[]): void {
    state.mobs = data;
    state.mobsMap.clear();
    data.forEach(m => state.mobsMap.set(String(m.No), m));
    updateSMobMap();
}

function updateSMobMap(): void {
    state.sMobMap.clear();
    state.mobs.forEach(m => {
        if (m.rank === "S") {
            const instance = m.No % 10;
            state.sMobMap.set(`${m.area}_${instance}`, m);
        }
    });
}

export function setFilter(partial: Partial<FilterState>): void {
    state.filter = { ...state.filter, ...partial } as FilterState;
    state._filterVersion++;
    const serialized = {
        ...state.filter,
        areaSets: Object.keys(state.filter.areaSets).reduce((acc: Record<string, string[]>, key) => {
            const v = (state.filter.areaSets as any)[key];
            acc[key] = v instanceof Set ? Array.from(v) : v;
            return acc;
        }, {}),
        allRankSet: Array.from(state.filter.allRankSet || [])
    };
    localStorage.setItem("huntFilterState", JSON.stringify(serialized));
    filterSignal.set(state._filterVersion);
}

export function setOpenMobCardNo(no: number | null): void {
    state.openMobCardNo = no;
}

export function setNotificationEnabled(enabled: boolean): void {
    state.notificationEnabled = enabled;
    localStorage.setItem("huntNotificationEnabled", enabled ? "true" : "false");
    notificationEnabledSignal.set(enabled);
}

export function setNotificationVolume(volume: number): void {
    state.notificationVolume = Math.max(0, Math.min(100, volume));
    localStorage.setItem("huntNotificationVolume", String(state.notificationVolume));
}

const LAST_SEEN_TELOP_KEY = "huntLastSeenTelopMessage";

function checkTelopUnread(msg: string | null): void {
    const message = msg || "";
    if (message.trim() === "") {
        state.hasUnreadTelop = false;
        return;
    }
    const lastSeen = localStorage.getItem(LAST_SEEN_TELOP_KEY) || "";
    state.hasUnreadTelop = message !== lastSeen;
}

export function setTelopRead(): void {
    const currentMsg = (state.maintenance && state.maintenance.message) ? state.maintenance.message : "";
    localStorage.setItem(LAST_SEEN_TELOP_KEY, currentMsg);
    state.hasUnreadTelop = false;
    maintenanceSignal.notify();
}

const repopTimers = new Map<number, any>();

function scheduleRepopTimer(mobNo: number, repopInfo: RepopInfo) {
    if (repopTimers.has(mobNo)) {
        clearTimeout(repopTimers.get(mobNo));
        repopTimers.delete(mobNo);
    }

    const bSec = repopInfo.nextBoundarySec;
    if (!bSec || bSec === Infinity) return;

    const nowSec = serverNow() / 1000;
    const delayMs = (bSec - nowSec) * 1000;

    if (delayMs <= 0 || delayMs > 7 * 24 * 3600 * 1000) return;

    const timer = setTimeout(() => {
        repopTimers.delete(mobNo);
        const mob = state.mobsMap.get(String(mobNo));
        if (mob) {
            recalcMob(mob, state.maintenance, { forceRecalc: true });
        }
    }, delayMs);

    repopTimers.set(mobNo, timer);
}

function isMobInActiveFilter(mob: Mob): boolean {
    const f = state.filter;
    const rankKey = mob.rank.startsWith("B") ? RANKS.A : mob.rank;
    const exp = mob.Expansion || "";

    if (f.rank === RANKS.ALL) {
        if (f.allRankSet && f.allRankSet.size < 3 && !f.allRankSet.has(rankKey)) return false;
    } else {
        const target =
            f.rank === RANKS.S_RANK || f.rank === RANKS.S ? RANKS.S :
                f.rank === RANKS.A_RANK || f.rank === RANKS.A ? RANKS.A :
                    f.rank === RANKS.FATE || f.rank === RANKS.FATE_FULL || f.rank === RANKS.F ? RANKS.F : f.rank;
        if (rankKey !== target) return false;
    }

    const areaSet = f.areaSets?.[rankKey];
    if (!areaSet || areaSet.size === 0) return false;
    return areaSet.has(exp);
}

let currentMaintVersion = 0;
const mobCalcVersion = new WeakMap<Mob, number>();
let idleCalcHandle: number | null = null;

function cancelIdleCalc(): void {
    if (idleCalcHandle === null) return;
    if ("cancelIdleCallback" in window) {
        (window as any).cancelIdleCallback(idleCalcHandle);
    } else {
        clearTimeout(idleCalcHandle);
    }
    idleCalcHandle = null;
}

function calcSingleMob(mob: Mob, maintenance: any, version: number): void {
    mob.repopInfo = calculateRepop(mob, maintenance);
    mobCalcVersion.set(mob, version);
    scheduleRepopTimer(mob.No, mob.repopInfo);
}

export function ensureAllMobsCalculated(): void {
    const ver = currentMaintVersion;
    const maint = state.maintenance;
    for (const mob of state.mobs) {
        if (!mob.repopInfo || mobCalcVersion.get(mob) !== ver) {
            if (isMobInActiveFilter(mob)) {
                calcSingleMob(mob, maint, ver);
            }
        }
    }
}

function calculateMobsPrioritized(mobs: Mob[], maintenance: any): void {
    cancelIdleCalc();
    const ver = ++currentMaintVersion;
    const deferred: Mob[] = [];

    for (const mob of mobs) {
        if (isMobInActiveFilter(mob)) {
            calcSingleMob(mob, maintenance, ver);
        } else {
            deferred.push(mob);
        }
    }

    if (deferred.length === 0) return;

    const processChunk = (deadline?: { timeRemaining: () => number }) => {
        idleCalcHandle = null;
        if (ver !== currentMaintVersion) return;

        let count = 0;
        while (deferred.length > 0) {
            if (deadline ? deadline.timeRemaining() < 2 : count >= 15) {
                scheduleNext();
                return;
            }
            const mob = deferred.shift()!;
            if (mobCalcVersion.get(mob) !== ver) {
                calcSingleMob(mob, maintenance, ver);
            }
            count++;
        }
    };

    const scheduleNext = () => {
        if (ver !== currentMaintVersion || deferred.length === 0) return;
        if ("requestIdleCallback" in window) {
            idleCalcHandle = (window as any).requestIdleCallback(processChunk, { timeout: 500 });
        } else {
            idleCalcHandle = setTimeout(() => processChunk(), 16) as unknown as number;
        }
    };

    scheduleNext();
}

function recalcMob(mob: Mob, maintenance: any, options: { forceRecalc?: boolean } = {}): void {
    try {
        mob.repopInfo = calculateRepop(mob, maintenance, options);
        mobCalcVersion.set(mob, currentMaintVersion);
        scheduleRepopTimer(mob.No, mob.repopInfo);
        mobUpdatedChannel.emit({ mobNo: mob.No, mob });
    } catch (err) {
        handleAppError(err, `時間計算失敗 (Mob ${mob.No})`, false);
    }
}

const lastStaleRecalc = new Map<number, number>();
const STALE_RECALC_INTERVAL_MS = 15000;

export function recalcIfStale(mob: Mob, nowSec: number): void {
    const info = mob.repopInfo;
    if (!info || info.status === "Maintenance" || info.status === "MaxOver") return;

    const boundary = info.nextBoundarySec || info.maxRepop || 0;
    if (!boundary || boundary > nowSec) return;

    const nowMs = Date.now();
    if (nowMs - (lastStaleRecalc.get(mob.No) || 0) < STALE_RECALC_INTERVAL_MS) return;
    lastStaleRecalc.set(mob.No, nowMs);

    recalcMob(mob, state.maintenance, { forceRecalc: true });
}

// 送信した討伐報告を、サーバーの反映を待たずに表示する。戻り値は取り消し用
export function applyLocalReport(mobNo: number, killSec: number): () => void {
    const mob = state.mobsMap.get(String(mobNo));
    if (!mob) return () => { };
    const before = { last: mob.last_kill_time, prev: mob.prev_kill_time };

    const apply = (last: number | undefined, prev: number | undefined) => {
        mob.last_kill_time = last;
        mob.prev_kill_time = prev;
        if (!state.initialLoadComplete) return;
        mob.repopInfo = calculateRepop(mob, state.maintenance, { forceRecalc: true });
        scheduleRepopTimer(mob.No, mob.repopInfo);
        mobsBatchUpdatedChannel.emit({ mobNos: [mob.No], updateType: 'status' });
        mobsTickChannel.emit();
    };
    apply(killSec, before.last);

    return () => {
        // サーバーから新しい値が届いていたら、そのままにする
        if (mob.last_kill_time === killSec) apply(before.last, before.prev);
    };
}

// ─── データ加工・読込 ────────────────────────────────────
function processMobData(rawMobData: any, locationsData?: any): Mob[] {
    return Object.entries(rawMobData.mobs).map(([no, mobVal]: [string, any]) => {
        const area = mobVal.a;
        const locInfo = locationsData?.[area];
        const mappedMob: Mob = {
            ...mobVal,
            No: parseInt(no, 10),
            rank: mobVal.r,
            name: mobVal.n,
            area,
            repopSeconds: mobVal.min,
            maxRepopSeconds: mobVal.max,
            condition: mobVal.cond || "",
            Expansion: EXPANSION_MAP[Math.floor(parseInt(no, 10) / 10000)] || "Unknown",
            ExpansionId: Math.floor(parseInt(no, 10) / 10000),
            mapImage: locInfo?.mapImage || "",
            locations: locInfo?.locations || [],
            last_kill_time: 0,
            prev_kill_time: 0,
            spawn_cull_status: {},
            memo_text: "",
            memo_updated_at: 0
        };
        delete (mappedMob as any).r;
        delete (mappedMob as any).n;
        delete (mappedMob as any).a;
        delete (mappedMob as any).min;
        delete (mappedMob as any).max;
        delete (mappedMob as any).cond;

        return mappedMob;
    });
}

async function loadMaintenance(): Promise<any> {
    try {
        const res = await fetch(MAINTENANCE_URL);
        if (!res.ok) throw new Error("Maintenance data failed to load.");
        const data = await res.json();
        state.maintenance = (data && data.maintenance) ? data.maintenance : data;
        checkTelopUnread(state.maintenance?.message);
        return state.maintenance;
    } catch (e) {
        handleAppError(e, "メンテ情報読み込み失敗", false);
        return null;
    }
}

function fetchWithTimeout(url: string, ms: number): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

let locationsLoaded = false;
let cachedLocationsData: any = null;

function applyLocationsToMobs(locationsData: any): void {
    if (!locationsData) return;
    cachedLocationsData = locationsData;
    locationsLoaded = true;
    if (state.mobs.length === 0) return;
    for (const m of state.mobs) {
        const locInfo = locationsData[m.area];
        if (locInfo) {
            m.mapImage = locInfo.mapImage || "";
            m.locations = locInfo.locations || [];
        }
    }
    locationsSignal.set(locationsSignal.get() + 1);
}

async function loadSupplementalData(attempt = 0): Promise<void> {
    const timeoutMs = Math.min(4000 * (attempt + 1), 20000);
    try {
        const [locRes, aliasRes] = await Promise.all([
            locationsLoaded ? Promise.resolve(null) : fetchWithTimeout(MOB_LOCATIONS_URL, timeoutMs).catch(() => null),
            mobAliasMap.size > 0 ? Promise.resolve(null) : fetchWithTimeout(MOB_ALIASES_URL, timeoutMs).catch(() => null)
        ]);

        if (aliasRes && aliasRes.ok) {
            try {
                const aliasData: Record<string, string[]> = await aliasRes.json();
                mobAliasMap = new Map(
                    Object.entries(aliasData).filter(([k]) => !k.startsWith("_"))
                );
            } catch {
            }
        }

        if (!locationsLoaded) {
            if (locRes && locRes.ok) {
                const locationsData = await locRes.json();
                applyLocationsToMobs(locationsData);
            } else if (attempt < 3) {
                setTimeout(() => void loadSupplementalData(attempt + 1), 1000 * (attempt + 1));
            } else {
                handleAppError(new Error("Location data failed to load."), "位置データ読み込み失敗", false);
            }
        }
    } catch {
        if (!locationsLoaded && attempt < 3) {
            setTimeout(() => void loadSupplementalData(attempt + 1), 1000 * (attempt + 1));
        }
    }
}

export async function loadBaseMobData(attempt = 0): Promise<"ok" | "retry" | "fatal"> {
    const timeoutMs = Math.min(4000 * (attempt + 1), 20000);
    let freshData: any;

    if (attempt === 0) {
        void loadSupplementalData(0);
    }

    try {
        const mobRes = await fetchWithTimeout(MOB_DATA_URL, timeoutMs);
        if (!mobRes.ok) throw new Error("Mob data failed to load.");
        freshData = await mobRes.json();
    } catch (e) {
        handleAppError(e, "基礎データ読み込み失敗", false);
        if (location.protocol === "file:") {
            console.error("データの読み込みに失敗しました。");
            criticalDataErrorChannel.emit("基礎データの読み込みに失敗しました。\nアプリをファイルから直接開いている場合は、VS CodeのLive Serverなどを使って開いてください。");
            return "fatal";
        }
        return "retry";
    }

    try {
        const processed = processMobData(freshData, cachedLocationsData);
        setMobs(processed);

        if (cachedLocationsData) {
            locationsSignal.set(locationsSignal.get() + 1);
        }

        if (state.mobs.length > 0) {
            applyPendingRealtimeData();
        }
    } catch (e) {
        handleAppError(e, "基礎データの反映失敗", false);
        return state.mobs.length > 0 ? "ok" : "retry";
    }
    return "ok";
}

// ─── 初期化 ─────────────────────────────────────────────
const initialLoadState = {
    status: false,
    maintenance: false
};

let hasPendingMaintenance = false;
let pendingStatusAllLoaded = false;
let initialLoadTimer: any = null;
let unsubscribes: (() => void)[] = [];

function applyPendingRealtimeData(): void {
    const current = state.mobs;

    if (hasPendingMaintenance) {
        if (state.pendingMaintenanceData) {
            state.maintenance = state.pendingMaintenanceData;
            checkTelopUnread(state.pendingMaintenanceData.message);
        }
        initialLoadState.maintenance = true;
        hasPendingMaintenance = false;
    }

    if (state.pendingStatusMap) {
        const map = new Map<number, { last_kill_time: number; prev_kill_time: number }>();
        Object.values(state.pendingStatusMap).forEach((docData: any) => {
            Object.entries(docData).forEach(([mobId, mobData]: [string, any]) => {
                const mobNo = parseInt(mobId, 10);
                map.set(mobNo, {
                    last_kill_time: mobData.last_kill_time?.seconds || 0,
                    prev_kill_time: mobData.prev_kill_time?.seconds || 0,
                });
            });
        });

        current.forEach(m => {
            const dyn = map.get(m.No);
            if (dyn) {
                m.last_kill_time = dyn.last_kill_time;
                m.prev_kill_time = dyn.prev_kill_time;
            }
        });
        if (pendingStatusAllLoaded) {
            initialLoadState.status = true;
            pendingStatusAllLoaded = false;
        }
        state.pendingStatusMap = null;
    }

    if (state.pendingLocationsMap) {
        state.mobLocations = state.pendingLocationsMap;
        current.forEach(m => {
            const instance = m.No % 10;
            const key = `${m.area}_${instance}`;
            const dyn = state.pendingLocationsMap[key];
            m.spawn_cull_status = dyn || {};
        });
        state.pendingLocationsMap = null;
        locationsSignal.set(locationsSignal.get() + 1);
    }

    if (state.pendingMemoData) {
        const memoData = state.pendingMemoData;
        current.forEach(m => {
            const memos = memoData[m.No] || [];
            const latest = memos[0];
            if (latest) {
                m.memo_text = latest.memo_text;
                m.memo_updated_at = latest.created_at?.seconds || 0;
            } else {
                m.memo_text = "";
            }
        });
        state.pendingMemoData = null;
    }

    checkInitialLoadComplete();
}

function checkInitialLoadComplete(): void {
    if (state.mobs.length === 0 || state.initialLoadComplete) return;

    if (initialLoadState.status && initialLoadState.maintenance) {
        state.initialLoadComplete = true;
        if (initialLoadTimer) {
            clearTimeout(initialLoadTimer);
            initialLoadTimer = null;
        }

        calculateMobsPrioritized(state.mobs, state.maintenance);

        initialDataLoadedChannel.emit();
    }
}

const lastLocSig = new Map<string, string>();

function locationSignature(dyn: any): string {
    let sig = "";
    for (const id in dyn) {
        const s = dyn[id];
        sig += `${id}:${s?.culled_at?.seconds || 0},${s?.uncull_at?.seconds || 0},${s?.reporter_id || ""};`;
    }
    return sig;
}

function notifyRealtimeStatusChange(): void {
    realtimeStatusChannel.emit();
}

// ─── リアルタイム ───────────────────────────────────────
export function startRealtime(options: { resume?: boolean } = {}): void {
    const { resume = false } = options;

    unsubscribes.forEach(fn => fn && fn());
    unsubscribes = [];
    resetRealtimeStatus();

    if (!resume) {
        repopTimers.forEach(timer => clearTimeout(timer));
        repopTimers.clear();

        state.initialLoadComplete = false;
        initialLoadState.status = false;
        initialLoadState.maintenance = false;

        if (initialLoadTimer) clearTimeout(initialLoadTimer);
        initialLoadTimer = setTimeout(() => {
            if (!state.initialLoadComplete) {
                console.warn("Firestore initial load timed out. Forcing completion with available data.");
                if (!initialLoadState.status) initialLoadState.status = true;
                if (!initialLoadState.maintenance) {
                    initialLoadState.maintenance = true;
                    if (!state.maintenance) {
                        loadMaintenance().then(fallback => {
                            if (fallback && !state.maintenance) {
                                state.maintenance = fallback;
                                checkTelopUnread(fallback.message);
                                calculateMobsPrioritized(state.mobs, fallback);
                                filterSignal.notify();
                                mobsTickChannel.emit();
                                maintenanceSignal.set(fallback);
                            }
                        });
                    }
                }
                checkInitialLoadComplete();
            }
        }, CONFIG.FIRESTORE_LOAD_TIMEOUT);
    }

    const unsubStatus = subscribeMobStatusDocs((mobStatusDataMap: any, isAllLoaded: boolean) => {
        notifyRealtimeStatusChange();
        if (state.mobs.length === 0) {
            state.pendingStatusMap = mobStatusDataMap;
            pendingStatusAllLoaded = isAllLoaded;
            return;
        }

        const current = state.mobsMap;
        let anyChanges = false;
        const updatedMobNos = new Set<number>();

        Object.values(mobStatusDataMap).forEach((docData: any) => {
            Object.entries(docData).forEach(([mobId, mobData]: [string, any]) => {
                const mob = current.get(mobId);
                if (!mob) return;

                const newLastKill = mobData.last_kill_time?.seconds || 0;
                const newPrevKill = mobData.prev_kill_time?.seconds || 0;

                if (mob.last_kill_time !== newLastKill || mob.prev_kill_time !== newPrevKill) {
                    mob.last_kill_time = newLastKill;
                    mob.prev_kill_time = newPrevKill;
                    if (state.initialLoadComplete) {
                        mob.repopInfo = calculateRepop(mob, state.maintenance, { forceRecalc: true });
                        scheduleRepopTimer(mob.No, mob.repopInfo);
                    }
                    anyChanges = true;
                    updatedMobNos.add(parseInt(mobId, 10));
                }
            });
        });

        if (!state.initialLoadComplete) {
            if (isAllLoaded) {
                initialLoadState.status = true;
                checkInitialLoadComplete();
            }
        }

        if (anyChanges && state.initialLoadComplete) {
            mobsBatchUpdatedChannel.emit({
                mobNos: Array.from(updatedMobNos),
                updateType: 'status'
            });

            mobsTickChannel.emit();
        }
    });
    unsubscribes.push(unsubStatus);

    const unsubMaintenance = subscribeMaintenance(async (maintenanceData: any) => {
        notifyRealtimeStatusChange();
        const normalized = (maintenanceData && maintenanceData.maintenance) ? maintenanceData.maintenance : maintenanceData;

        if (state.mobs.length === 0) {
            hasPendingMaintenance = true;
            state.pendingMaintenanceData = normalized;
            if (!normalized) {
                const fallback = await loadMaintenance();
                if (fallback) {
                    state.pendingMaintenanceData = fallback;
                }
            }
            return;
        }

        if (!state.initialLoadComplete) {
            if (normalized) {
                state.maintenance = normalized;
                checkTelopUnread(normalized.message);
            } else {
                const fallback = await loadMaintenance();
                if (fallback) {
                    state.maintenance = fallback;
                    checkTelopUnread(fallback.message);
                }
            }
            initialLoadState.maintenance = true;
            checkInitialLoadComplete();
        } else {
            if (!normalized) return;
            state.maintenance = normalized;
            checkTelopUnread(normalized.message);

            const current = state.mobs;
            calculateMobsPrioritized(current, normalized);
            filterSignal.notify();
            mobsTickChannel.emit();
            maintenanceSignal.set(normalized);
        }
    });
    unsubscribes.push(unsubMaintenance);

    const unsubLoc = subscribeMobLocations((locationsMap: any) => {
        notifyRealtimeStatusChange();
        if (state.mobs.length === 0) {
            state.pendingLocationsMap = locationsMap;
            return;
        }

        state.mobLocations = locationsMap;
        const updatedMobNos: number[] = [];

        const changedKeys = new Set<string>();
        for (const key of Object.keys(locationsMap)) {
            const sig = locationSignature(locationsMap[key]);
            if (lastLocSig.get(key) !== sig) {
                lastLocSig.set(key, sig);
                changedKeys.add(key);
            }
        }
        for (const key of Array.from(lastLocSig.keys())) {
            if (!(key in locationsMap)) {
                lastLocSig.delete(key);
                changedKeys.add(key);
            }
        }

        const affectedAreas = new Set(Array.from(changedKeys).map(k => k.split('_')[0]));

        state.mobs.forEach(m => {
            if (affectedAreas.has(m.area)) {
                const instance = m.No % 10;
                const key = `${m.area}_${instance}`;
                const dyn = locationsMap[key];
                m.spawn_cull_status = dyn || {};
                if (state.initialLoadComplete && changedKeys.has(key)) {
                    updatedMobNos.push(m.No);
                }
            }
        });

        if (state.initialLoadComplete && changedKeys.size > 0) {
            if (updatedMobNos.length > 0) {
                mobsBatchUpdatedChannel.emit({ mobNos: updatedMobNos, updateType: 'location' });
            }
            locationsSignal.set(locationsSignal.get() + 1);
        }
    });
    unsubscribes.push(unsubLoc);

    const unsubMemo = subscribeMobMemos((memoData: any) => {
        notifyRealtimeStatusChange();
        if (state.mobs.length === 0) {
            state.pendingMemoData = memoData;
            return;
        }

        const memoMobNos = Object.keys(memoData);
        const updatedMobNosList: number[] = [];

        memoMobNos.forEach(mobNoStr => {
            const mob = state.mobsMap.get(mobNoStr);
            if (!mob) return;
            const mobNo = parseInt(mobNoStr, 10);

            const memos = memoData[mobNoStr] || [];
            const latest = memos[0];
            const oldMemo = mob.memo_text;

            if (latest) {
                mob.memo_text = latest.memo_text;
                mob.memo_updated_at = latest.created_at?.seconds || 0;
            } else {
                mob.memo_text = "";
                mob.memo_updated_at = 0;
            }

            if (state.initialLoadComplete && oldMemo !== mob.memo_text) {
                updatedMobNosList.push(mobNo);
            }
        });

        if (state.initialLoadComplete) {
            if (updatedMobNosList.length > 0) {
                mobsBatchUpdatedChannel.emit({
                    mobNos: updatedMobNosList,
                    updateType: 'memo'
                });
            }
            mobsTickChannel.emit();
        }
    });
    unsubscribes.push(unsubMemo);
}

// ─── ユーティリティ ─────────────────────────────────────
let serverUpCacheSrc: any = null;
let serverUpCacheMs = 0;

function getServerUpMs(): number {
    const maint = getState().maintenance;
    const src = maint?.serverUp || maint?.end;
    if (src !== serverUpCacheSrc) {
        serverUpCacheSrc = src;
        serverUpCacheMs = src ? new Date(src).getTime() : 0;
    }
    return serverUpCacheMs;
}

const tsToMs = (t: any): number =>
    t && typeof t.toMillis === "function" ? t.toMillis() : (t?.seconds ? t.seconds * 1000 : 0);

export function isCulled(pointStatus: CullStatus | undefined, mobNo: number, mob: Mob | null = null): boolean {
    const s = getState();
    if (!mob) {
        mob = s.mobsMap.get(String(mobNo)) || null;
    }
    if (!mob) return false;

    const instance = mob.No % 10;
    const targetSMob = s.sMobMap.get(`${mob.area}_${instance}`);

    const baseLastKillTime = targetSMob ? (targetSMob.last_kill_time || 0) : (mob.last_kill_time || 0);

    const serverUpSec = getServerUpMs();

    const culledMs = tsToMs(pointStatus?.culled_at);
    const uncullMs = tsToMs(pointStatus?.uncull_at);

    const lastKillMs = typeof baseLastKillTime === "number" ? baseLastKillTime * 1000 : 0;
    const validCulledMs = culledMs > serverUpSec ? culledMs : 0;
    const validUnculledMs = uncullMs > serverUpSec ? uncullMs : 0;

    if (validCulledMs === 0 && validUnculledMs === 0) return false;

    const culledAfterKill = validCulledMs > lastKillMs;
    const unculledAfterKill = validUnculledMs > lastKillMs;

    return culledAfterKill && (!unculledAfterKill || validCulledMs >= validUnculledMs);
}

// ─── 裏に回ったときの扱い(長時間の非表示からの復帰を含む) ───
const RESUME_REFRESH_THRESHOLD_MS = 10 * 60 * 1000;
const BACKGROUND_SUSPEND_MS = 5 * 60 * 1000;
let hiddenAt = 0;
let suspendTimer: ReturnType<typeof setTimeout> | null = null;
let realtimeSuspended = false;

function suspendRealtime(): void {
    if (realtimeSuspended || document.visibilityState !== 'hidden') return;
    if (state.notificationEnabled) return;
    unsubscribes.forEach(fn => fn && fn());
    unsubscribes = [];
    realtimeSuspended = true;
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        if (suspendTimer) clearTimeout(suspendTimer);
        suspendTimer = setTimeout(suspendRealtime, BACKGROUND_SUSPEND_MS);
        return;
    }
    if (suspendTimer) {
        clearTimeout(suspendTimer);
        suspendTimer = null;
    }
    if (!hiddenAt) return;
    const awayMs = Date.now() - hiddenAt;
    hiddenAt = 0;
    if (state.mobs.length === 0) return;
    if (realtimeSuspended || awayMs >= RESUME_REFRESH_THRESHOLD_MS) {
        realtimeSuspended = false;
        startRealtime({ resume: true });
    }
});
