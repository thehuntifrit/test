import net from "node:net";
import { initializeApp, cert } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const XIVUP_URL = "https://is.xivup.com/";
const GAIA_LOBBY_HOST = "neolobby03.ffxiv.com";
const GAIA_LOBBY_PORT = 54994;

const START_GRACE_MS = 30 * 60_000;          // メンテ開始 +30分後から監視
const MAX_AFTER_END_MS = 24 * 3600_000;      // 終了予定 +24時間を超えたら打ち切り
const BACKDATE_MS = 5 * 60_000;              // 5分毎巡回のためヒット時刻の5分前を起点とする
const STABLE_CONFIRM_MS = 9.5 * 60_000;      // 10分間の安定確認（cronジッター考慮で9.5分）

const dryRun = process.argv.includes("--dry-run");

function toJstIsoFromMs(ms) {
  const jst = new Date(ms + 9 * 3600_000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}T${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:${pad(jst.getUTCSeconds())}+09:00`;
}

async function checkXivupIfrit() {
  const res = await fetch(XIVUP_URL, {
    signal: AbortSignal.timeout(8000),
    headers: { "user-agent": "The-Hunt-BootMonitor/1.0" }
  });
  if (!res.ok) {
    throw new Error(`is.xivup.com HTTP ${res.status}`);
  }
  const html = await res.text();
  const cellMatch = html.match(/<td[^>]*id="Ifrit"[^>]*>([\s\S]*?)<\/td>/i);
  if (!cellMatch) {
    throw new Error("is.xivup.com のHTMLから Ifrit セルを検出できませんでした");
  }
  const cell = cellMatch[1];
  const online = /status-good|aria-label="Online"/i.test(cell);
  return { online, source: "xivup" };
}

function checkGaiaLobbyTcp() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: GAIA_LOBBY_HOST, port: GAIA_LOBBY_PORT });
    let settled = false;
    const finish = (online) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ online, source: "tcp" });
    };
    socket.setTimeout(4000);
    socket.on("connect", () => finish(true));
    socket.on("timeout", () => finish(false));
    socket.on("error", () => finish(false));
  });
}

async function probeServerOnline() {
  try {
    return await checkXivupIfrit();
  } catch (err) {
    console.warn(`is.xivup.com 確認失敗のため TCP フォールバックを実行します: ${err.message}`);
    return await checkGaiaLobbyTcp();
  }
}

async function main() {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON が設定されていません");
  }

  initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) });
  const db = getFirestore();
  const docRef = db.collection("shared_data").doc("maintenance");
  const snap = await docRef.get();

  if (!snap.exists) {
    console.log("shared_data/maintenance が存在しないため終了します。");
    return;
  }

  const data = snap.data() ?? {};
  const startMs = data.start ? Date.parse(data.start) : NaN;
  const endMs = data.end ? Date.parse(data.end) : NaN;
  const serverUpMs = data.serverUp ? Date.parse(data.serverUp) : 0;

  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    console.log("メンテナンス開始/終了時刻が未設定のため終了します。");
    return;
  }

  if (serverUpMs > startMs) {
    console.log("今回のメンテナンスの serverUp はすでに確定済みです。");
    return;
  }

  const nowMs = Date.now();
  if (nowMs < startMs + START_GRACE_MS) {
    console.log("メンテ開始から30分未満のため監視対象外です。");
    return;
  }

  if (nowMs > endMs + MAX_AFTER_END_MS) {
    console.log("メンテ終了予定から24時間以上経過したため監視をスキップします。");
    return;
  }

  const { online, source } = await probeServerOnline();
  console.log(`疎通結果: online=${online}, source=${source}`);

  const bootProbe = data.bootProbe ?? null;

  if (!online) {
    if (bootProbe) {
      console.log("再停止を検知したため仮起動時刻 (bootProbe) をリセットします。");
      if (!dryRun) {
        await docRef.update({ bootProbe: FieldValue.delete() });
      }
    }
    return;
  }

  // 初回 OK 検知: 5分前を仮起動時刻として記録し、10分安定確認を開始
  if (!bootProbe || !bootProbe.candidateAt || !bootProbe.firstDetectedAt) {
    const candidateAt = toJstIsoFromMs(nowMs - BACKDATE_MS);
    const nowIso = toJstIsoFromMs(nowMs);
    console.log(`初回起動検知: 仮起動時刻=${candidateAt} (検知=${nowIso}, source=${source})`);
    if (!dryRun) {
      await docRef.set({
        bootProbe: {
          candidateAt,
          firstDetectedAt: nowIso,
          lastOkAt: nowIso,
          source
        }
      }, { merge: true });
    }
    return;
  }

  const firstDetectedMs = Date.parse(bootProbe.firstDetectedAt);
  const elapsedMs = nowMs - firstDetectedMs;
  if (elapsedMs >= STABLE_CONFIRM_MS) {
    console.log(`10分安定確認完了: serverUp=${bootProbe.candidateAt} を確定します。`);
    if (!dryRun) {
      await docRef.set({
        serverUp: bootProbe.candidateAt,
        bootProbe: FieldValue.delete()
      }, { merge: true });
    }
  } else {
    const remainSec = Math.ceil((STABLE_CONFIRM_MS - elapsedMs) / 1000);
    console.log(`安定確認継続中 (残り約 ${remainSec} 秒): candidateAt=${bootProbe.candidateAt}`);
    if (!dryRun) {
      await docRef.set({
        bootProbe: {
          ...bootProbe,
          lastOkAt: toJstIsoFromMs(nowMs),
          source
        }
      }, { merge: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
