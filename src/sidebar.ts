import { getState, setFilter, EXPANSION_MAP, setNotificationEnabled, setNotificationVolume, safeJsonParse, RANKS, CONFIG, DOM, handleAppError, setTelopRead, mobAliasMap, setOpenMobCardNo } from "./dataManager";
import { showDetailOnly, renderMaintenanceStatus } from "./app";
import { debounce } from "./cal";
import { openUserManual, closeUserManual } from "./readme";
import { cloneTemplate } from "./mobCard";
import { now as serverNow } from "./servertime";
import { Mob } from "./types/mob";
import { isPrimaryRealtimeConnected } from "./server";
import { filterSignal, notificationEnabledSignal, appNotifyChannel, realtimeStatusChannel } from "./signals";

// ─── 定数・DOM ──────────────────────────────────────────
const SOUND_FILE = "./sound/01 FFXIV_Linkshell_Transmission.mp3";

let audioCtx: AudioContext | null = null;
let audioBuffer: AudioBuffer | null = null;
const notifiedCycles = new Set<string>();
let currentPanel: string | null = null;
(window as any).errorLog = (window as any).errorLog || [];
const MAX_ERROR_LOG = 50;

// ─── ポップアップ表示(告知/メンテ/エラー) & PCフローティング窓 ───
const POPUP_PANELS = new Set(["telop", "maintenance", "error"]);
const desktopMq = window.matchMedia("(min-width: 900px)");
let popupBackdrop: HTMLElement | null = null;
let floatingInitialized = false;
let searchFloatingInitialized = false;
let isRankOpen = false;
let isSearchOpen = false;
let searchQuery = "";

function normalizeSearchText(str: string): string {
    return str
        .trim()
        .replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
        .toLowerCase();
}

function getMainPanelEl(): HTMLElement | null {
    return (document.getElementById("appnav-panel") || DOM.appNav?.querySelector(".appnav-panel")) as HTMLElement | null;
}

function getRankPanelEl(): HTMLElement | null {
    return document.getElementById("appnav-rank-panel") as HTMLElement | null;
}

function getSearchPanelEl(): HTMLElement | null {
    return document.getElementById("appnav-search-panel") as HTMLElement | null;
}

function attachPanelChrome(panelEl: HTMLElement | null, onClose: () => void): void {
    if (!panelEl || panelEl.dataset.chromeAttached === "1") return;
    panelEl.dataset.chromeAttached = "1";

    ["tl", "tr", "bl", "br"].forEach(pos => {
        const corner = document.createElement("i");
        corner.className = `ff-corner ${pos}`;
        panelEl.appendChild(corner);
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "appnav-popup-close";
    closeBtn.setAttribute("aria-label", "閉じる");
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", onClose);
    panelEl.appendChild(closeBtn);
}

function getDefaultFloatingPos(panelArea: HTMLElement): { x: number; y: number } {
    const rect = panelArea.getBoundingClientRect();
    return {
        x: Math.round((window.innerWidth - rect.width) / 2),
        y: Math.round(window.innerHeight - rect.height - 58)
    };
}

function clampFloatingPos(x: number, y: number, panelArea: HTMLElement, size?: { width: number; height: number }): { x: number; y: number } {
    const rect = size || panelArea.getBoundingClientRect();
    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
    return {
        x: Math.min(Math.max(margin, Math.round(x)), maxX),
        y: Math.min(Math.max(margin, Math.round(y)), maxY)
    };
}

// エリア窓の出る向き(CSS の top: calc(100% + 20px) / bottom: calc(100% + 46px) に合わせる)
const AREA_WINDOW_GAP_BELOW = 20;
const AREA_WINDOW_GAP_ABOVE = 46;
const AREA_WINDOW_EDGE = 8;

function updateAreaWindowSide(): void {
    const panel = getRankPanelEl();
    const wrapper = panel?.querySelector<HTMLElement>(".appnav-filter-wrapper");
    const area = wrapper?.querySelector<HTMLElement>(".appnav-area-carousel-wrapper");
    if (!panel || !wrapper || !area) return;

    if (!panel.classList.contains("is-floating") || area.classList.contains("hidden")) {
        area.classList.remove("is-above");
        return;
    }

    const h = area.offsetHeight;
    const rect = wrapper.getBoundingClientRect();
    const roomBelow = window.innerHeight - AREA_WINDOW_EDGE - rect.bottom - AREA_WINDOW_GAP_BELOW;
    const roomAbove = rect.top - AREA_WINDOW_EDGE - AREA_WINDOW_GAP_ABOVE;
    area.classList.toggle("is-above", roomBelow < h && roomAbove > roomBelow);
}

function applyFloatingPosition(panelArea: HTMLElement, posKey: "rankWindowPos" | "searchWindowPos" = "rankWindowPos"): void {
    if (!panelArea.classList.contains("is-floating")) return;
    const stored = loadSidebarState();
    const pos = stored[posKey];
    const raw = (pos && typeof pos.x === "number" && typeof pos.y === "number")
        ? pos
        : getDefaultFloatingPos(panelArea);
    const clamped = clampFloatingPos(raw.x, raw.y, panelArea);
    panelArea.style.left = `${clamped.x}px`;
    panelArea.style.top = `${clamped.y}px`;
    if (posKey === "rankWindowPos") updateAreaWindowSide();
}

// ─── ドックしたパネルに隠れる分、一覧の下に余白を足す(layout.css の #moblist-container が --dock-h を使う) ───
const DOCK_PANEL_IDS = ["appnav-search-panel", "appnav-rank-panel"];

function updateDockInset(): void {
    let h = 0;
    for (const id of DOCK_PANEL_IDS) {
        const el = document.getElementById(id);
        if (el && el.classList.contains("is-docked")) h = Math.max(h, el.offsetHeight);
    }
    document.documentElement.style.setProperty("--dock-h", `${h}px`);
}

function initDockInset(): void {
    const ro = new ResizeObserver(updateDockInset);
    DOCK_PANEL_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (el) ro.observe(el);
    });
    updateDockInset();
}

function applyFloatablePanelMode(
    panel: HTMLElement,
    sectionId: string,
    isOpen: boolean,
    posKey: "rankWindowPos" | "searchWindowPos",
    onOpen?: () => void
): void {
    const isFloating = isOpen && desktopMq.matches;
    const isDocked = isOpen && !desktopMq.matches;

    panel.classList.toggle("expanded", isOpen);
    panel.classList.toggle("is-floating", isFloating);
    panel.classList.toggle("is-docked", isDocked);

    if (isFloating) {
        applyFloatingPosition(panel, posKey);
        requestAnimationFrame(() => applyFloatingPosition(panel, posKey));
    } else {
        panel.style.left = "";
        panel.style.top = "";
    }

    document.getElementById(sectionId)?.classList.toggle("hidden", !isOpen);
    if (isOpen) onOpen?.();

    if (isDocked) {
        DOM.appNav?.classList.add("expanded");
        DOM.body.classList.add("sidebar-expanded");
    } else if (!currentPanel || POPUP_PANELS.has(currentPanel)) {
        DOM.appNav?.classList.remove("expanded");
        DOM.body.classList.remove("sidebar-expanded");
    }

    updateDockInset();
}

function applyRankPanelMode(): void {
    const rankPanel = getRankPanelEl();
    if (!rankPanel) return;
    applyFloatablePanelMode(rankPanel, "sidebar-panel-rank", isRankOpen, "rankWindowPos", renderSidebarFilterAccordion);
}

function closeMobCardOnMobile(): void {
    if (desktopMq.matches) return;
    if (getState().openMobCardNo === null) return;
    setOpenMobCardNo(null);
    showDetailOnly();
}

function openRankPanel(): void {
    isRankOpen = true;
    saveState("rankOpen", true);
    closeMobCardOnMobile();
    applyRankPanelMode();
    setActiveNavItem(currentPanel || "home");
}

function closeRankPanel(): void {
    isRankOpen = false;
    saveState("rankOpen", false);
    if (getState().filter.clickStep === 2) {
        setFilter({ clickStep: 1 });
    }
    applyRankPanelMode();
    setActiveNavItem(currentPanel || "home");
}

function bindFloatingWindow(panelArea: HTMLElement, header: HTMLElement, posKey: "rankWindowPos" | "searchWindowPos"): void {
    header.addEventListener("pointerdown", (e: PointerEvent) => {
        if (e.button !== 0 || !panelArea.classList.contains("is-floating")) return;
        if ((e.target as HTMLElement).closest(".appnav-popup-close")) return;
        e.preventDefault();

        const rect = panelArea.getBoundingClientRect();
        const size = { width: rect.width, height: rect.height };
        const offsetX = e.clientX - rect.left;
        const offsetY = e.clientY - rect.top;
        panelArea.classList.add("is-dragging");

        let lastX = e.clientX;
        let lastY = e.clientY;
        let raf = 0;

        const place = () => {
            const next = clampFloatingPos(lastX - offsetX, lastY - offsetY, panelArea, size);
            panelArea.style.left = `${next.x}px`;
            panelArea.style.top = `${next.y}px`;
            return next;
        };

        const onMove = (ev: PointerEvent) => {
            lastX = ev.clientX;
            lastY = ev.clientY;
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                place();
            });
        };

        const onEnd = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onEnd);
            window.removeEventListener("pointercancel", onEnd);
            if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
            const last = place();
            panelArea.classList.remove("is-dragging");
            saveState(posKey, { x: last.x, y: last.y });
            if (posKey === "rankWindowPos") updateAreaWindowSide();
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
    });

    header.addEventListener("dblclick", () => {
        if (!panelArea.classList.contains("is-floating")) return;
        saveState(posKey, null);
        const def = getDefaultFloatingPos(panelArea);
        const clamped = clampFloatingPos(def.x, def.y, panelArea);
        panelArea.style.left = `${clamped.x}px`;
        panelArea.style.top = `${clamped.y}px`;
        if (posKey === "rankWindowPos") updateAreaWindowSide();
    });

    let resizeRaf = 0;
    window.addEventListener("resize", () => {
        if (resizeRaf || !panelArea.classList.contains("is-floating")) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (panelArea.classList.contains("is-floating")) {
                applyFloatingPosition(panelArea, posKey);
            }
        });
    }, { passive: true });
}

function initFloatingRankWindow(): void {
    if (floatingInitialized) return;
    const panelArea = getRankPanelEl();
    const header = document.querySelector("#sidebar-panel-rank .appnav-section-header") as HTMLElement | null;
    if (!panelArea || !header) return;
    floatingInitialized = true;

    bindFloatingWindow(panelArea, header, "rankWindowPos");

    desktopMq.addEventListener("change", () => {
        if (isRankOpen) {
            if (!desktopMq.matches && currentPanel) {
                closePanel();
            }
            applyRankPanelMode();
        }
    });
}

// ─── 検索パネル（ランクフィルターと対称） ──────────────────
function applySearchPanelMode(): void {
    const searchPanel = getSearchPanelEl();
    if (!searchPanel) return;
    applyFloatablePanelMode(searchPanel, "sidebar-panel-search", isSearchOpen, "searchWindowPos");
}

function openSearchPanel(): void {
    isSearchOpen = true;
    if (desktopMq.matches) saveState("searchOpen", true);
    closeMobCardOnMobile();
    applySearchPanelMode();
    setActiveNavItem(currentPanel || "home");
}

function closeSearchPanel(): void {
    isSearchOpen = false;
    if (desktopMq.matches) saveState("searchOpen", false);
    applySearchPanelMode();
    setActiveNavItem(currentPanel || "home");
}

export function dismissSearch(): void {
    clearSearch();
    if (!desktopMq.matches) {
        closeSearchPanel();
    }
}

function clearSearch(): void {
    const hadQuery = searchQuery !== "";
    searchQuery = "";
    const input = document.getElementById("sidebar-search-input") as HTMLInputElement | null;
    const clearBtn = document.getElementById("sidebar-search-clear");
    const searchNavBtns = document.querySelectorAll('.appnav-btn[data-nav-id="search"]');
    if (input) input.value = "";
    clearBtn?.classList.add("hidden");
    searchNavBtns.forEach(btn => btn.classList.remove("has-alert"));
    if (hadQuery) filterSignal.notify();
}

function initFloatingSearchWindow(): void {
    if (searchFloatingInitialized) return;
    const panelArea = getSearchPanelEl();
    const header = document.querySelector("#sidebar-panel-search .appnav-section-header") as HTMLElement | null;
    if (!panelArea || !header) return;
    searchFloatingInitialized = true;

    attachPanelChrome(panelArea, closeSearchPanel);

    bindFloatingWindow(panelArea, header, "searchWindowPos");

    desktopMq.addEventListener("change", () => {
        if (isSearchOpen) {
            if (!desktopMq.matches && currentPanel) {
                closePanel();
            }
            applySearchPanelMode();
        }
    });
}

function ensurePopupChrome(): void {
    const panelArea = getMainPanelEl();
    const rankPanel = getRankPanelEl();
    if (!panelArea || popupBackdrop) return;

    popupBackdrop = document.createElement("div");
    popupBackdrop.className = "appnav-backdrop";
    popupBackdrop.addEventListener("click", closePanel);
    popupBackdrop.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
    document.body.appendChild(popupBackdrop);

    attachPanelChrome(panelArea, closePanel);
    attachPanelChrome(rankPanel, closeRankPanel);

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && currentPanel && POPUP_PANELS.has(currentPanel)) closePanel();
    });
}

function applyPanelMode(panelName: string | null): void {
    const nav = DOM.appNav;
    const panelArea = getMainPanelEl();
    const isPopup = !!panelName && POPUP_PANELS.has(panelName);

    panelArea?.classList.toggle("is-popup", isPopup);
    panelArea?.classList.toggle("is-docked", !!panelName && !isPopup);

    if (panelArea) {
        if (isPopup) {
            panelArea.setAttribute("role", "dialog");
            panelArea.setAttribute("aria-modal", "true");
        } else {
            panelArea.removeAttribute("role");
            panelArea.removeAttribute("aria-modal");
        }
    }
    popupBackdrop?.classList.toggle("is-open", isPopup);

    if (isPopup) DOM.body.classList.remove("sidebar-expanded");

    Array.from(document.body.children).forEach(el => {
        if (el === popupBackdrop || el.tagName === "SCRIPT") return;
        if (nav && el.contains(nav)) return;
        el.toggleAttribute("inert", isPopup);
    });
}

// ─── 通知 ───────────────────────────────────────────────
let gainNode: GainNode | null = null;
let audioLoading: Promise<void> | null = null;

async function loadAudioBuffer(): Promise<void> {
    if (audioBuffer) return;
    if (audioLoading) return audioLoading;
    audioLoading = (async () => {
        try {
            if (!audioCtx) {
                audioCtx = new AudioContext();
                gainNode = audioCtx.createGain();
                gainNode.gain.value = getState().notificationVolume / 100;
                gainNode.connect(audioCtx.destination);
            }
            const res = await fetch(SOUND_FILE);
            if (!res.ok) throw new Error(`通知音を取得できません (${res.status})`);
            const arrayBuf = await res.arrayBuffer();
            audioBuffer = await audioCtx.decodeAudioData(arrayBuf);
        } catch (e) {
            handleAppError(e, "通知音の読み込み失敗", false);
        } finally {
            audioLoading = null;
        }
    })();
    return audioLoading;
}

function unlockAudio(): Promise<void> {
    if (!audioCtx || audioCtx.state === "running") return Promise.resolve();
    return audioCtx.resume()
        .catch(err => { handleAppError(err, "音声の有効化失敗", false); });
}

function positionVolumePopup(): void {
    const popup = DOM.notifyPopup as HTMLElement | null;
    const label = DOM.notificationToggle?.closest('.appnav-btn') as HTMLElement | null;
    const host = popup?.offsetParent as HTMLElement | null;
    if (!popup || !label || !host) return;

    const hostRect = host.getBoundingClientRect();
    const btnRect = label.getBoundingClientRect();
    const margin = 8;
    const width = popup.offsetWidth;

    const centered = btnRect.left + btnRect.width / 2 - width / 2 - hostRect.left;
    const left = Math.max(margin, Math.min(centered, hostRect.width - width - margin));

    popup.style.left = `${Math.round(left)}px`;
    popup.style.right = "auto";
}

function openVolumePopup(): void {
    DOM.notifyPopup?.classList.add('is-open');
    positionVolumePopup();
}

function closeVolumePopup(): void {
    DOM.notifyPopup?.classList.remove('is-open');
}

function ringBell(label: HTMLElement | null): void {
    if (!label) return;
    label.classList.remove('is-ring');
    requestAnimationFrame(() => {
        label.classList.add('is-ring');
        window.setTimeout(() => label.classList.remove('is-ring'), 800);
    });
}

function initNotification(): void {
    loadAudioBuffer();

    const toggle = DOM.notificationToggle;
    if (!toggle) return;

    const popup = DOM.notifyPopup;
    const volSlider = DOM.volumeSlider;

    const isEnabled = getState().notificationEnabled;
    toggle.checked = isEnabled;

    const label = toggle.closest('.appnav-btn') as HTMLElement | null;
    if (label) {
        label.classList.toggle('is-disabled', !isEnabled);
    }

    const vol = getState().notificationVolume;
    if (volSlider) {
        volSlider.value = String(vol);
        const valEl = popup?.querySelector('.js-volume-value') as HTMLElement | null;
        if (valEl) valEl.textContent = String(vol);
    }

    const onUserAction = () => {
        if (audioCtx && audioCtx.state !== 'running') void unlockAudio();
    };
    document.addEventListener('click', onUserAction, { capture: true, passive: true });
    document.addEventListener('touchend', onUserAction, { capture: true, passive: true });

    notificationEnabledSignal.subscribe((enabled) => {
        toggle.checked = enabled;
        if (label) {
            label.classList.toggle('is-disabled', !enabled);
        }
    });

    toggle.addEventListener('change', () => {
        const enabled = toggle.checked;
        if (label) {
            label.classList.toggle('is-disabled', !enabled);
        }
        setNotificationEnabled(enabled);

        if (enabled) {
            ringBell(label);
            requestNotificationPermission();
            const unlocking = unlockAudio();
            openVolumePopup();
            unlocking.then(() => playNotificationSound());
        } else {
            closeVolumePopup();
        }
    });

    let longPressTimer: ReturnType<typeof setTimeout> | null = null;
    let isLongPress = false;
    const startLongPress = () => {
        isLongPress = false;
        longPressTimer = setTimeout(() => {
            isLongPress = true;
            if (getState().notificationEnabled) {
                if (popup?.classList.contains('is-open')) {
                    closeVolumePopup();
                } else {
                    openVolumePopup();
                }
            }
        }, 500);
    };
    const cancelLongPress = () => {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
    };

    label?.addEventListener('touchstart', startLongPress, { passive: true });
    label?.addEventListener('touchend', cancelLongPress);
    label?.addEventListener('touchmove', cancelLongPress);
    label?.addEventListener('mousedown', startLongPress);
    label?.addEventListener('mouseup', cancelLongPress);
    label?.addEventListener('mouseleave', cancelLongPress);
    label?.addEventListener('click', (e) => {
        if (popup?.classList.contains('is-open') && getState().notificationEnabled) {
            e.preventDefault();
            e.stopPropagation();
            isLongPress = false;
            return;
        }
        if (isLongPress) {
            e.preventDefault();
            e.stopPropagation();
            isLongPress = false;
        }
    });

    volSlider?.addEventListener('input', () => {
        const newVol = parseInt(volSlider.value, 10);
        const valEl = popup?.querySelector('.js-volume-value') as HTMLElement | null;
        if (valEl) valEl.textContent = String(newVol);
        setNotificationVolume(newVol);
        if (gainNode) gainNode.gain.value = newVol / 100;
    });

    volSlider?.addEventListener('change', () => {
        playNotificationSound();
    });

    const handleOutside = (e: Event) => {
        if (!popup?.classList.contains('is-open')) return;
        const target = e.target as Node | null;
        if (!target) return;
        if (popup.contains(target) || (label && label.contains(target))) {
            return;
        }
        closeVolumePopup();
    };

    document.addEventListener('pointerdown', handleOutside, { capture: true, passive: true });
    document.addEventListener('click', handleOutside, { capture: true, passive: true });

    window.addEventListener('scroll', () => {
        if (popup?.classList.contains('is-open')) {
            closeVolumePopup();
        }
    }, { passive: true });
}

async function requestNotificationPermission(): Promise<void> {
    if ("Notification" in window) {
        if (Notification.permission !== "granted" && Notification.permission !== "denied") {
            await Notification.requestPermission();
        }
    }
}

let lastAudioHintAt = 0;
function showAudioHint(message: string): void {
    const now = Date.now();
    if (now - lastAudioHintAt < 60000) return;
    lastAudioHintAt = now;
    appNotifyChannel.emit({ message, type: 'info' });
}

function playNotificationSound(): void {
    if (!audioCtx || !audioBuffer || !gainNode) {
        void loadAudioBuffer();
        showAudioHint("通知音を読み込めていません。接続が戻れば、自動で読み込み直します。");
        return;
    }

    const doPlay = () => {
        const source = audioCtx!.createBufferSource();
        source.buffer = audioBuffer!;
        source.connect(gainNode!);
        source.start(0);
    };

    if (audioCtx.state === "running") {
        doPlay();
        return;
    }

    audioCtx.resume().then(() => {
        if (audioCtx!.state === "running") doPlay();
        else showAudioHint("通知音が止められています。画面を一度タップすると、鳴るようになります。");
    }).catch(err => {
        handleAppError(err, "通知音の再生失敗", false);
        showAudioHint("通知音が止められています。画面を一度タップすると、鳴るようになります。");
    });
}

async function sendBrowserNotification(title: string, body: string): Promise<void> {
    if (!getState().notificationEnabled) return;
    if (!("Notification" in window) || Notification.permission !== "granted") return;

    const options = { body, icon: "./icon/The_Hunt.png" };

    try {
        if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
            const reg = await navigator.serviceWorker.ready;
            await reg.showNotification(title, options);
        } else {
            new Notification(title, options);
        }
    } catch (err) {
        handleAppError(err, "システム通知の表示失敗", false);
    }
}

const recheckTimers = new Map<string, ReturnType<typeof setTimeout>>();
const RECHECK_HORIZON_MS = 10 * 60 * 1000;
const RECHECK_MARGIN_MS = 30;

function scheduleRecheck(mobNo: number, key: string, delayMs: number): void {
    if (delayMs > RECHECK_HORIZON_MS) return;
    if (recheckTimers.has(key) || notifiedCycles.has(key)) return;

    const timer = setTimeout(() => {
        recheckTimers.delete(key);
        const mob = getState().mobsMap.get(String(mobNo));
        if (mob) checkAndNotify(mob);
    }, delayMs + RECHECK_MARGIN_MS);

    recheckTimers.set(key, timer);
}

function fireNotification(mob: Mob, kind: "before" | "at"): void {
    const body = kind === "before" ? `まもなく（2分前）` : `時間なう！`;
    if (window.innerWidth >= CONFIG.BREAKPOINT_PC) {
        sendBrowserNotification(`【POP info】 ${mob.name}`, body);
    } else {
        playNotificationSound();
    }
}

export function checkAndNotify(mob: Mob): void {
    const state = getState();
    if (!state.notificationEnabled) return;
    if (!isPrimaryRealtimeConnected()) return;

    const info = mob.repopInfo;
    if (!info || !info.nextConditionSpawnDate || !info.conditionWindowEnd) return;

    const now = serverNow();
    const spawnTime = info.nextConditionSpawnDate.getTime();
    const endTime = info.conditionWindowEnd.getTime();
    const beforeTime = spawnTime - CONFIG.NOTIFICATION_OFFSET_MS;

    const cycleKeyBase = `${mob.No}-${spawnTime}`;
    const beforeKey = `${cycleKeyBase}-before`;
    const atKey = `${cycleKeyBase}-at`;

    if (now >= beforeTime && now < spawnTime && !notifiedCycles.has(beforeKey)) {
        fireNotification(mob, "before");
        notifiedCycles.add(beforeKey);
    }

    if (now >= spawnTime && now <= endTime && !notifiedCycles.has(atKey)) {
        fireNotification(mob, "at");
        notifiedCycles.add(atKey);
    }

    if (now > endTime) {
        if (notifiedCycles.has(beforeKey)) notifiedCycles.delete(beforeKey);
        if (notifiedCycles.has(atKey)) notifiedCycles.delete(atKey);
    }

    if (now < beforeTime) scheduleRecheck(mob.No, beforeKey, beforeTime - now);
    if (now < spawnTime) scheduleRecheck(mob.No, atKey, spawnTime - now);
}

let wasServerReady = false;
realtimeStatusChannel.on(() => {
    // データの反映が終わってから判定する
    setTimeout(() => {
        const ready = isPrimaryRealtimeConnected();
        if (ready && !wasServerReady) getState().mobs.forEach(m => checkAndNotify(m));
        wasServerReady = ready;
    }, 0);
});

// ─── フィルタ ───────────────────────────────────────────
function normalizeRank(rank: string): string {
    if (rank === RANKS.S_RANK || rank === RANKS.S) return RANKS.S;
    if (rank === RANKS.A_RANK || rank === RANKS.A) return RANKS.A;
    if (rank === RANKS.FATE || rank === RANKS.FATE_FULL || rank === RANKS.F) return RANKS.F;
    return rank;
}

let allAreasCache: string[] | null = null;
const getAllAreas = (): string[] => {
    if (!allAreasCache) {
        allAreasCache = Array.from(new Set(Object.values(EXPANSION_MAP)));
    }
    return allAreasCache;
};

let searchTextCache = new Map<string, string[]>();
let searchTextCacheAliasRef: Map<string, string[]> | null = null;

function getSearchTexts(name: string): string[] {
    if (searchTextCacheAliasRef !== mobAliasMap) {
        searchTextCache = new Map();
        searchTextCacheAliasRef = mobAliasMap;
    }
    let texts = searchTextCache.get(name);
    if (!texts) {
        texts = [normalizeSearchText(name), ...(mobAliasMap.get(name) || []).map(a => normalizeSearchText(a))];
        searchTextCache.set(name, texts);
    }
    return texts;
}

const renderAreaFilterPanel = (customContainer: HTMLElement | null = null): void => {
    const stateVal = getState();
    const targetRankKey = normalizeRank(stateVal.filter.rank);

    let items: string[] = [];
    let currentSet = new Set<string>();

    if (stateVal.filter.rank === RANKS.ALL) {
        items = [RANKS.S, RANKS.A, RANKS.F];
        currentSet = stateVal.filter.allRankSet instanceof Set ? stateVal.filter.allRankSet : new Set();
    } else {
        const expansionEntries = Object.entries(EXPANSION_MAP).sort((a, b) => Number(b[0]) - Number(a[0]));
        items = expansionEntries.map(e => e[1]);
        currentSet = (stateVal.filter.areaSets as any)[targetRankKey] instanceof Set ? (stateVal.filter.areaSets as any)[targetRankKey] : new Set();
    }

    const container = customContainer || document.querySelector("#sidebar-panel-rank .area-grid-container") as HTMLElement | null;
    if (!container) return;

    const labelOf = (item: string): string =>
        (stateVal.filter.rank === RANKS.FATE && item === RANKS.F) ? RANKS.FATE_FULL : (stateVal.filter.rank === RANKS.ALL ? (item === RANKS.F ? RANKS.FATE_FULL : `${item} rank`) : item);

    const children = container.children;
    const canReuse = children.length === items.length &&
        items.every((item, i) => (children[i] as HTMLElement).dataset.value === item && children[i].textContent === labelOf(item));

    if (canReuse) {
        items.forEach((item, i) => children[i].classList.toggle("is-selected", currentSet.has(item)));
    } else {
        container.innerHTML = "";
        const fragment = document.createDocumentFragment();
        items.forEach(item => {
            const isSelected = currentSet.has(item);
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `area-filter-btn ${isSelected ? 'is-selected' : ''}`;
            btn.textContent = labelOf(item);
            btn.dataset.value = item;
            fragment.appendChild(btn);
        });
        container.appendChild(fragment);
    }

    updateCarouselArrows();
};

const handleRankTabClick = (rank: string): void => {
    if (!rank) return;
    const stateVal = getState();
    const prevRank = stateVal.filter.rank;

    if (prevRank === rank) {
        const nextStep = stateVal.filter.clickStep === 2 ? 1 : 2;
        setFilter({ clickStep: nextStep });
    } else {
        setFilter({
            rank,
            clickStep: stateVal.filter.clickStep === 2 ? 2 : 1,
            areaSets: stateVal.filter.areaSets
        });
    }
};

export function handleAreaFilterClick(e: Event): void {
    const target = e.target as HTMLElement;
    const btn = target.closest(".area-filter-btn") as HTMLElement | null;
    if (!btn) return;
    const customContainer = btn.closest(".area-grid-container") as HTMLElement | null;

    const stateVal = getState();
    const uiRank = stateVal.filter.rank;

    const rankTrack = document.querySelector("#sidebar-panel-rank .area-grid-container");

    if (uiRank === 'ALL') {
        const currentSet = stateVal.filter.allRankSet instanceof Set ? stateVal.filter.allRankSet : new Set<string>();
        const nextSet = new Set<string>(currentSet);
        const val = btn.dataset.value;

        if (val) {
            if (nextSet.has(val)) nextSet.delete(val);
            else nextSet.add(val);
        }

        setFilter({
            rank: uiRank,
            allRankSet: nextSet
        });

        if (customContainer && customContainer !== rankTrack) renderAreaFilterPanel(customContainer);
        return;
    }

    const targetRankKey = normalizeRank(uiRank);
    const currentSet =
        (stateVal.filter.areaSets as any)[targetRankKey] instanceof Set
            ? (stateVal.filter.areaSets as any)[targetRankKey]
            : new Set<string>();

    const nextAreaSets = { ...stateVal.filter.areaSets };
    const val = btn.dataset.value || btn.dataset.area;

    if (val) {
        const area = val;
        const next = new Set<string>(currentSet);
        if (next.has(area)) next.delete(area);
        else next.add(area);
        nextAreaSets[targetRankKey] = next;
    }

    setFilter({
        rank: uiRank,
        areaSets: nextAreaSets
    });

    if (customContainer && customContainer !== rankTrack) renderAreaFilterPanel(customContainer);
}

function getMobRankKey(rankStr: string): string | null {
    if (rankStr === RANKS.S || rankStr === RANKS.A) return rankStr;
    if (rankStr === RANKS.F) return RANKS.F;
    if (rankStr.startsWith('B')) return RANKS.A;
    return null;
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();

export function filterMobsByRankAndArea(mobs: Mob[]): Mob[] {
    const filter = getState().filter;
    const uiRank = filter.rank;
    const areaSets = filter.areaSets;
    const allRankSet = filter.allRankSet;
    const allExpansions = getAllAreas().length;
    const normUiRank = normalizeRank(uiRank);

    return mobs.filter(m => {
        if (searchQuery && !getSearchTexts(m.name).some(t => t.includes(searchQuery))) return false;

        const filterKey = getMobRankKey(m.rank);
        const mobExpansion = m.Expansion;
        if (!filterKey || !mobExpansion) return false;

        if (uiRank === 'ALL') {
            if (allRankSet && allRankSet.size < 3 && !allRankSet.has(filterKey)) return false;
        } else if (filterKey !== normUiRank) {
            return false;
        }

        const targetSet = areaSets?.[filterKey] instanceof Set ? areaSets[filterKey] : EMPTY_SET;
        if (targetSet.size === 0) return false;
        if (targetSet.size === allExpansions) return true;

        return targetSet.has(mobExpansion);
    });
}

// ─── アプリナビ ─────────────────────────────────────────
let sidebarStateCache: any = null;

function loadSidebarState(): any {
    if (!sidebarStateCache) {
        sidebarStateCache = safeJsonParse(localStorage.getItem("sidebarState"), {}) || {};
    }
    return sidebarStateCache;
}

function saveState(key: string, value: any): void {
    const s = loadSidebarState();
    if (s[key] === value) return;
    s[key] = value;
    localStorage.setItem("sidebarState", JSON.stringify(s));
}

// ─── ドロワー(告知/メンテ/エラー/説明の格納) ─────────────
function getDrawerEl(): HTMLElement | null {
    return document.getElementById("appnav-drawer");
}

function getDrawerBtnEl(): HTMLElement | null {
    return document.getElementById("appnav-menu-btn");
}

function getDrawerItems(): HTMLElement[] {
    const drawer = getDrawerEl();
    return drawer ? Array.from(drawer.querySelectorAll<HTMLElement>(".appnav-btn")) : [];
}

function isDrawerOpen(): boolean {
    const drawer = getDrawerEl();
    return !!drawer && !drawer.classList.contains("hidden");
}

function setDrawerOpen(open: boolean, focusFirst = false): void {
    const drawer = getDrawerEl();
    if (!drawer) return;
    const btn = getDrawerBtnEl();
    drawer.classList.toggle("hidden", !open);
    btn?.classList.toggle("is-open", open);
    btn?.setAttribute("aria-expanded", String(open));
    if (open && focusFirst) getDrawerItems()[0]?.focus();
}

function initDrawer(): void {
    const drawer = getDrawerEl();
    const btn = getDrawerBtnEl();
    if (!drawer || !btn) return;

    btn.addEventListener("click", () => {
        const opening = !isDrawerOpen();
        if (opening && !desktopMq.matches) {
            if (isRankOpen) closeRankPanel();
            if (isSearchOpen) closeSearchPanel();
            closeMobCardOnMobile();
        }
        setDrawerOpen(opening, true);
    });

    btn.addEventListener("keydown", (e) => {
        if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !isDrawerOpen()) {
            e.preventDefault();
            setDrawerOpen(true, true);
        }
    });

    drawer.addEventListener("click", (e) => {
        const item = (e.target as HTMLElement).closest<HTMLElement>(".appnav-btn");
        if (item?.dataset.navId === "manual") setDrawerOpen(false);
    });

    document.addEventListener("pointerdown", (e) => {
        if (!isDrawerOpen()) return;
        if (currentPanel && POPUP_PANELS.has(currentPanel)) return;
        const target = e.target as Node | null;
        if (target && (drawer.contains(target) || btn.contains(target))) return;
        setDrawerOpen(false);
    }, { capture: true, passive: true });

    document.addEventListener("keydown", (e) => {
        if (!isDrawerOpen()) return;

        if (e.key === "Escape") {
            setDrawerOpen(false);
            btn.focus();
            return;
        }

        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const items = getDrawerItems();
        const active = document.activeElement as HTMLElement | null;
        if (items.length === 0 || !active || !(drawer.contains(active) || btn.contains(active))) return;

        e.preventDefault();
        const idx = items.indexOf(active);
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next = idx < 0
            ? (step === 1 ? 0 : items.length - 1)
            : (idx + step + items.length) % items.length;
        items[next].focus();
    });
}

export function initAppNav(): void {
    const nav = DOM.appNav;
    if (!nav) return;

    captureErrors();
    ensurePopupChrome();
    initFloatingRankWindow();
    initFloatingSearchWindow();

    const stored = loadSidebarState();
    const shouldRestoreRank = stored.rankOpen === true || stored.panel === "rank";
    if (stored.panel === "rank") {
        saveState("panel", null);
        saveState("rankOpen", true);
    }

    if (shouldRestoreRank) {
        openRankPanel();
    } else {
        setActiveNavItem('home');
    }

    if (stored.searchOpen === true && desktopMq.matches) {
        isSearchOpen = true;
        applySearchPanelMode();
        setActiveNavItem(currentPanel || "home");
    }

    initNotification();

    nav.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const rankBtn = target.closest('.appnav-rank-tab, .appnav-rank-header') as HTMLElement | null;
        if (rankBtn) {
            e.preventDefault();
            e.stopPropagation();
            handleRankTabClick(rankBtn.dataset.rank || "");
        }
    });

    document.addEventListener('pointerdown', (e) => {
        if (getState().filter.clickStep !== 2) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('.appnav-rank-tab, .appnav-area-carousel-wrapper')) return;
        setFilter({ clickStep: 1 });
    });

    if (!isRankOpen) {
        renderSidebarFilterAccordion();
    }

    initSearchPanel();
    initDrawer();
    initDockInset();
}

function initSearchPanel(): void {
    const input = document.getElementById("sidebar-search-input") as HTMLInputElement | null;
    const clearBtn = document.getElementById("sidebar-search-clear");
    const searchNavBtns = document.querySelectorAll('.appnav-btn[data-nav-id="search"]');
    if (!input) return;

    const dispatchFilterChanged = debounce(() => {
        filterSignal.notify();
    }, 120);

    const applySearch = () => {
        searchQuery = normalizeSearchText(input.value);
        clearBtn?.classList.toggle("hidden", input.value.length === 0);
        searchNavBtns.forEach(btn => btn.classList.toggle("has-alert", searchQuery.length > 0));
        dispatchFilterChanged();
    };

    input.addEventListener("input", applySearch);
    input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            input.blur();
        }
    });

    clearBtn?.addEventListener("click", () => {
        input.value = "";
        applySearch();
        input.focus();
    });
}

export function setActiveNavItem(id: string | null): void {
    document.querySelectorAll(".appnav-btn[data-nav-id]").forEach(btn => {
        const htmlBtn = btn as HTMLElement;
        const navId = htmlBtn.dataset.navId;
        const isActive = navId === id || (navId === "rank" && isRankOpen) || (navId === "search" && isSearchOpen);
        htmlBtn.classList.toggle("appnav-active", isActive);
    });
}

export function togglePanel(panelName: string): void {
    closeVolumePopup();

    if (panelName === "rank") {
        const wasOpen = isRankOpen;
        if (!desktopMq.matches) {
            closePanel();
        }
        if (wasOpen) {
            closeRankPanel();
        } else {
            openRankPanel();
        }
        return;
    }

    if (panelName === "search") {
        const wasOpen = isSearchOpen;
        if (!desktopMq.matches) {
            closePanel();
        }
        if (wasOpen) {
            closeSearchPanel();
        } else {
            openSearchPanel();
        }
        setActiveNavItem(isSearchOpen ? "search" : (currentPanel || "home"));
        return;
    }

    if (!desktopMq.matches && isSearchOpen) {
        closeSearchPanel();
    }

    if (!desktopMq.matches && isRankOpen) {
        closeRankPanel();
    }

    if (panelName === "manual") {
        const modal = DOM.manualModal;
        if (modal && !modal.classList.contains('hidden')) {
            closeUserManual();
            setActiveNavItem('home');
        } else {
            closePanel();
            openUserManual();
            setActiveNavItem("manual");
        }
        return;
    }

    closeUserManual();

    const nav = DOM.appNav;
    if (!nav) return;

    if (currentPanel === panelName) {
        closePanel();
        return;
    }

    nav.classList.add("expanded");
    document.body.classList.add("sidebar-expanded");
    showPanel(panelName);
    currentPanel = panelName;
    if (panelName === "telop") {
        setTelopRead();
    }
    setActiveNavItem(panelName);
    saveState("panel", panelName);
}

export function closePanel(): void {
    closeVolumePopup();
    closeUserManual();
    setDrawerOpen(false);

    if (!desktopMq.matches && isRankOpen) {
        closeRankPanel();
    }
    if (!desktopMq.matches && isSearchOpen) {
        closeSearchPanel();
    }

    const nav = DOM.appNav;
    if (!nav) return;

    if ((!isRankOpen && !isSearchOpen) || desktopMq.matches) {
        nav.classList.remove("expanded");
        DOM.body.classList.remove("sidebar-expanded");
    }
    applyPanelMode(null);

    const panelArea = getMainPanelEl();
    if (panelArea) {
        panelArea.classList.remove("expanded");
        panelArea.querySelectorAll<HTMLElement>(".js-appnav-panel-item").forEach(p => p.classList.add("hidden"));
    }

    currentPanel = null;
    setActiveNavItem('home');
    saveState("panel", null);
}

function showPanel(panelName: string): void {
    const nav = DOM.appNav;
    if (!nav) return;
    const panelArea = getMainPanelEl();

    panelArea?.querySelectorAll<HTMLElement>(".js-appnav-panel-item").forEach(p => p.classList.add("hidden"));
    const target = document.getElementById(`sidebar-panel-${panelName}`);
    if (target) {
        target.classList.remove("hidden");
        syncPanelContents(panelName);
    }

    applyPanelMode(panelName);
    if (panelArea) panelArea.classList.add("expanded");
}

function syncPanelContents(panelName: string): void {
    if (panelName === "rank") renderSidebarFilterAccordion();
    else if (panelName === "error") updateErrorPanel(true);
    else if (panelName === "telop" || panelName === "maintenance") renderMaintenanceStatus();
}

// ─── エラー ─────────────────────────────────────────────
const errorTimeFormat = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function pushErrorLog(msg: string): void {
    const log = (window as any).errorLog;
    log.unshift({ time: errorTimeFormat.format(new Date()), msg });
    if (log.length > MAX_ERROR_LOG) log.pop();
    updateErrorPanel();
    updateErrorBadge();
}

function formatLogArg(a: unknown): string {
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    if (typeof a === "object" && a !== null) {
        try {
            return JSON.stringify(a, null, 2) ?? String(a);
        } catch {
            return String(a);
        }
    }
    return String(a);
}

function captureErrors(): void {
    const origError = console.error;
    console.error = (...args) => {
        origError.apply(console, args);
        pushErrorLog(args.map(formatLogArg).join(" "));
    };

    window.addEventListener("error", (e) => {
        pushErrorLog(e.message || "Unknown error");
    });

    window.addEventListener("unhandledrejection", (e) => {
        pushErrorLog(e.reason instanceof Error ? formatLogArg(e.reason) : String(e.reason));
    });
}

export function updateErrorPanel(force = false): void {
    if (!force && currentPanel !== "error") return;

    const panels = document.querySelectorAll(".js-error-content");
    if (panels.length === 0) return;

    const fragment = document.createDocumentFragment();
    if (!(window as any).errorLog || (window as any).errorLog.length === 0) {
        const emptyMsg = document.createElement("div");
        emptyMsg.className = "appnav-error-empty";
        emptyMsg.textContent = "現在エラーはありません";
        fragment.appendChild(emptyMsg);
    } else {
        (window as any).errorLog.forEach((e: any) => {
            const el = cloneTemplate('appnav-error-item-template');
            if (el) {
                const timeEl = el.querySelector(".appnav-error-time");
                const msgEl = el.querySelector(".error-msg");
                if (timeEl) timeEl.textContent = e.time;
                if (msgEl) msgEl.textContent = e.msg;
                fragment.appendChild(el);
            }
        });
    }

    panels.forEach(el => {
        if (!el) return;
        el.innerHTML = "";
        el.appendChild(fragment.cloneNode(true));
    });
}

function updateErrorBadge(): void {
    document.querySelectorAll('.appnav-btn[data-nav-id="error"]')
        .forEach(btn => btn.classList.add("has-alert"));
}

let carouselEls: { carousel: HTMLElement; prev: HTMLElement; next: HTMLElement } | null = null;

function getCarouselEls(): { carousel: HTMLElement; prev: HTMLElement; next: HTMLElement } | null {
    if (carouselEls && carouselEls.carousel.isConnected) return carouselEls;
    const carousel = document.querySelector("#sidebar-panel-rank .appnav-area-carousel") as HTMLElement | null;
    const prev = document.querySelector("#sidebar-panel-rank .carousel-arrow-prev") as HTMLElement | null;
    const next = document.querySelector("#sidebar-panel-rank .carousel-arrow-next") as HTMLElement | null;
    if (!carousel || !prev || !next) {
        carouselEls = null;
        return null;
    }
    carouselEls = { carousel, prev, next };
    return carouselEls;
}

function updateCarouselArrows(): void {
    const els = getCarouselEls();
    if (!els) return;
    const { carousel, prev: prevBtn, next: nextBtn } = els;

    const canScrollLeft = carousel.scrollLeft > 2;
    const canScrollRight = carousel.scrollLeft + carousel.clientWidth < carousel.scrollWidth - 2;

    if (carousel.scrollWidth > carousel.clientWidth + 4) {
        prevBtn.classList.toggle("hidden", !canScrollLeft);
        nextBtn.classList.toggle("hidden", !canScrollRight);
    } else {
        prevBtn.classList.add("hidden");
        nextBtn.classList.add("hidden");
    }
}

// ─── ランク＆エリアフィルター ─────────────────────────────
let renderedFilterVersion = -1;

function renderSidebarFilterAccordion(): void {
    const container = DOM.filterAccordion;
    if (!container) return;

    const stateVal = getState();
    renderedFilterVersion = stateVal._filterVersion;
    const activeRank = stateVal.filter.rank || RANKS.ALL;

    let wrapper = container.querySelector(".appnav-filter-wrapper") as HTMLElement | null;
    if (!wrapper) {
        const templateEl = cloneTemplate('rank-filter-panel-template');
        if (templateEl) {
            container.innerHTML = "";
            container.appendChild(templateEl);
            wrapper = container.querySelector(".appnav-filter-wrapper");
        }
    }

    if (!wrapper) return;

    const tabButtons = wrapper.querySelectorAll<HTMLButtonElement>(".appnav-rank-tab");
    tabButtons.forEach(btn => {
        const rank = btn.dataset.rank;
        const isActive = rank === activeRank;
        btn.classList.toggle("is-active", isActive);
        if (!(btn as any)._hasHoverBound) {
            (btn as any)._hasHoverBound = true;
            btn.addEventListener("pointerenter", (e: PointerEvent) => {
                if (e.pointerType !== "mouse") return;
                const cur = getState();
                if (cur.filter.clickStep !== 2) return;
                const nextRank = btn.dataset.rank;
                if (!nextRank || nextRank === cur.filter.rank) return;
                setFilter({
                    rank: nextRank,
                    clickStep: 2,
                    areaSets: cur.filter.areaSets
                });
            });
        }
    });

    const isCarouselOpen = stateVal.filter.clickStep === 2;
    const carouselWrapper = wrapper.querySelector(".appnav-area-carousel-wrapper") as HTMLElement | null;
    if (carouselWrapper) {
        carouselWrapper.classList.toggle("hidden", !isCarouselOpen);
    }

    const track = wrapper.querySelector(".area-grid-container") as HTMLElement | null;
    if (track && isCarouselOpen) {
        renderAreaFilterPanel(track);
    }

    const carousel = wrapper.querySelector(".appnav-area-carousel") as HTMLElement | null;
    if (carousel && !(carousel as any)._hasScrollBound) {
        (carousel as any)._hasScrollBound = true;
        let arrowRaf = 0;
        carousel.addEventListener("scroll", () => {
            if (arrowRaf) return;
            arrowRaf = requestAnimationFrame(() => {
                arrowRaf = 0;
                updateCarouselArrows();
            });
        }, { passive: true });
    }

    const prevBtn = wrapper.querySelector(".carousel-arrow-prev") as HTMLButtonElement | null;
    if (prevBtn && !(prevBtn as any)._hasClickBound) {
        (prevBtn as any)._hasClickBound = true;
        prevBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (carousel) {
                carousel.scrollBy({ left: -carousel.clientWidth * 0.8, behavior: "smooth" });
            }
        });
    }

    const nextBtn = wrapper.querySelector(".carousel-arrow-next") as HTMLButtonElement | null;
    if (nextBtn && !(nextBtn as any)._hasClickBound) {
        (nextBtn as any)._hasClickBound = true;
        nextBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (carousel) {
                carousel.scrollBy({ left: carousel.clientWidth * 0.8, behavior: "smooth" });
            }
        });
    }

    requestAnimationFrame(() => {
        updateCarouselArrows();
        const panelArea = getRankPanelEl();
        if (panelArea?.classList.contains("is-floating")) {
            applyFloatingPosition(panelArea);
        }
    });
}

// ─── イベントリスナー ───────────────────────────────────
filterSignal.subscribe(() => {
    if (getState()._filterVersion === renderedFilterVersion) return;
    renderSidebarFilterAccordion();
});
