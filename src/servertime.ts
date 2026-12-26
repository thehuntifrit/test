export const WORKER_BASE_URL = "https://hunt-auth-rs.the-hunt-ifrit.workers.dev/";

const TIME_SYNC_FIRST_SAMPLES = 3;
const TIME_SYNC_REGULAR_SAMPLES = 2;
const TIME_SYNC_MAX_RTT_MS = 3000;
const TIME_SYNC_INTERVAL_MS = 60 * 60 * 1000;
const TIME_SYNC_RESUME_AWAY_MS = 10 * 60 * 1000;

let offset = 0;

export function now(): number {
    return Date.now() + offset;
}

const syncListeners: Array<() => void> = [];

export function onTimeSynced(cb: () => void): void {
    syncListeners.push(cb);
}

let syncing = false;
let hasSynced = false;

let retryDelayMs = 2000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

async function syncTime(): Promise<void> {
    if (syncing) return;
    syncing = true;
    try {
        let best: { rtt: number; offset: number } | null = null;
        const samples = hasSynced ? TIME_SYNC_REGULAR_SAMPLES : TIME_SYNC_FIRST_SAMPLES;

        for (let i = 0; i < samples; i++) {
            const ctrl = new AbortController();
            const abortTimer = setTimeout(() => ctrl.abort(), TIME_SYNC_MAX_RTT_MS + 1000);
            try {
                const t0 = Date.now();
                const res = await fetch(`${WORKER_BASE_URL}time?_=${t0}`, { cache: "no-store", signal: ctrl.signal });
                if (!res.ok) continue;
                const data = (await res.json()) as { t?: number };
                const t1 = Date.now();

                const rtt = t1 - t0;
                if (typeof data.t !== "number" || rtt > TIME_SYNC_MAX_RTT_MS) continue;

                const off = data.t + rtt / 2 - t1;
                if (!best || rtt < best.rtt) best = { rtt, offset: off };
            } catch {
            } finally {
                clearTimeout(abortTimer);
            }
        }

        if (best) {
            offset = best.offset;
            hasSynced = true;
            retryDelayMs = 2000;
            if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = null;
            }
            syncListeners.forEach(cb => { try { cb(); } catch { /* 通知側の失敗は無視 */ } });
        } else if (!hasSynced) {
            if (retryTimer) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => void syncTime(), retryDelayMs);
            retryDelayMs = Math.min(retryDelayMs * 2, 60000);
        }
    } finally {
        syncing = false;
    }
}

let initialOffset: Promise<number | null> | null = null;

export function useInitialTime(source: Promise<number | null>): void {
    initialOffset = source;
}

// 起動時は /boot の結果を使い、使えなければ /time で合わせる
async function syncFirst(): Promise<void> {
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), 3000));
    const value = initialOffset ? await Promise.race([initialOffset, timeout]) : null;
    if (value === null) return syncTime();
    offset = value;
    hasSynced = true;
    syncListeners.forEach(cb => { try { cb(); } catch { /* 通知側の失敗は無視 */ } });
}

let started = false;

export function startTimeSync(): void {
    if (started) return;
    started = true;

    void syncFirst();
    setInterval(() => void syncTime(), TIME_SYNC_INTERVAL_MS);

    window.addEventListener("online", () => { if (!hasSynced) void syncTime(); });

    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            hiddenAt = Date.now();
            return;
        }
        if (!hiddenAt) return;
        const awayMs = Date.now() - hiddenAt;
        hiddenAt = 0;
        if (awayMs >= TIME_SYNC_RESUME_AWAY_MS) void syncTime();
    });
}
