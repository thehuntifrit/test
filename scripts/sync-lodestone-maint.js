import { initializeApp, cert } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const NEWS_XML_URL = "https://jp.finalfantasyxiv.com/lodestone/news/news.xml";
const dryRun = process.argv.includes("--dry-run");

const EXCLUDE_KEYWORDS = [
  "Lodestone",
  "コンパニオン",
  "モグステーション",
  "オンラインストア",
  "サポートセンター",
  "アカウント管理",
  "課金",
  "決済",
  "一部コンテンツ",
  "[続報]"
];

const OTHER_DC_TAGS = [
  "[Primal]",
  "[Aether]",
  "[Crystal]",
  "[Dynamis]",
  "[Chaos]",
  "[Light]",
  "[Elemental]",
  "[Mana]",
  "[Meteor]"
];

const MAINT_TARGET_KEYWORDS = [
  "全ワールド",
  "日本データセンター",
  "Gaia",
  "Ifrit",
  "一部エリア"
];

const RECOVERY_TARGET_KEYWORDS = [
  "Ifrit",
  "Gaia",
  "日本データセンター",
  "全ワールド"
];

function decodeXmlEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function parseEntries(xml) {
  const entries = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let match;
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1];
    const title = decodeXmlEntities((block.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? "").trim());
    const id = (block.match(/<id>([\s\S]*?)<\/id>/)?.[1] ?? "").trim();
    const updated = (block.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] ?? "").trim();
    const altLink = block.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1]
      ?? block.match(/<link[^>]*href="([^"]+)"[^>]*rel="alternate"/)?.[1]
      ?? "";
    if (title && id) {
      entries.push({ title, id, updated, url: altLink });
    }
  }
  return entries;
}

function classifyEntry(title) {
  if (EXCLUDE_KEYWORDS.some((kw) => title.includes(kw))) return null;
  if (OTHER_DC_TAGS.some((tag) => title.includes(tag))) return null;
  if (title.includes("ワールド") && !title.includes("全ワールド") && !title.includes("Ifrit")) {
    return null;
  }

  if (title.includes("メンテナンス") && MAINT_TARGET_KEYWORDS.some((kw) => title.includes(kw))) {
    const isImmediate = title.includes("一部エリア") || title.includes("緊急");
    return isImmediate ? "partial_or_emergency" : "maintenance";
  }

  if (title.includes("復旧") && RECOVERY_TARGET_KEYWORDS.some((kw) => title.includes(kw))) {
    return "recovery";
  }

  return null;
}

function toJstIso(year, month, day, hour, minute) {
  const baseMs = Date.UTC(year, month - 1, day, 0, 0, 0) + (hour * 60 + minute) * 60_000 - 9 * 3600_000;
  const jst = new Date(baseMs + 9 * 3600_000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${jst.getUTCFullYear()}-${pad(jst.getUTCMonth() + 1)}-${pad(jst.getUTCDate())}T${pad(jst.getUTCHours())}:${pad(jst.getUTCMinutes())}:00+09:00`;
}

function extractMaintTimes(html) {
  const plain = decodeXmlEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  const section = plain.match(/日\s*時[：:]\s*(.+?)(?:※|対\s*象|影\s*響|作業内容|$)/)?.[1];
  if (!section) return null;

  // 例1: 2026年12月14日(月) 9:49頃より 2026年12月15日(火) 6:40頃まで
  const twoDates = section.match(
    /(\d{4})年(\d{1,2})月(\d{1,2})日[^0-9]*(\d{1,2}):(\d{2})[^0-9]*(?:より|から|～|~)\s*(\d{4})年(\d{1,2})月(\d{1,2})日[^0-9]*(\d{1,2}):(\d{2})/
  );
  if (twoDates) {
    const [, y1, m1, d1, h1, min1, y2, m2, d2, h2, min2] = twoDates.map(Number);
    return {
      start: toJstIso(y1, m1, d1, h1, min1),
      end: toJstIso(y2, m2, d2, h2, min2)
    };
  }

  // 例2: 2026年12月25日(金) 16:00より16:30頃まで
  const sameDate = section.match(
    /(\d{4})年(\d{1,2})月(\d{1,2})日[^0-9]*(\d{1,2}):(\d{2})[^0-9]*(?:より|から|～|~)\s*(\d{1,2}):(\d{2})/
  );
  if (sameDate) {
    const [, y, m, d, h1, min1, h2, min2] = sameDate.map(Number);
    const start = toJstIso(y, m, d, h1, min1);
    let end = toJstIso(y, m, d, h2, min2);
    if (Date.parse(end) < Date.parse(start)) {
      end = toJstIso(y, m, d + 1, h2, min2);
    }
    return { start, end };
  }

  return null;
}

async function main() {
  console.log(`Lodestone RSS 取得: ${NEWS_XML_URL}`);
  const rssRes = await fetch(NEWS_XML_URL);
  if (!rssRes.ok) {
    throw new Error(`RSS取得失敗: HTTP ${rssRes.status}`);
  }
  const xml = await rssRes.text();
  const entries = parseEntries(xml);
  console.log(`取得エントリ数: ${entries.length}`);

  const matched = [];
  for (const entry of entries) {
    const kind = classifyEntry(entry.title);
    if (kind) matched.push({ ...entry, kind });
  }

  if (matched.length === 0) {
    console.log("該当するメンテナンス・障害復旧記事はありません。");
    return;
  }

  // 新しい順（updated 降順）に並べ、最新1件を対象にする
  matched.sort((a, b) => Date.parse(b.updated || 0) - Date.parse(a.updated || 0));
  const target = matched[0];
  console.log(`対象記事 [${target.kind}]: ${target.title}`);
  console.log(`URL: ${target.url}`);

  let times = null;
  if (target.url) {
    const parsedUrl = new URL(target.url);
    if (parsedUrl.origin !== "https://jp.finalfantasyxiv.com" || !parsedUrl.pathname.startsWith("/lodestone/")) {
      throw new Error(`許可されていない記事URLです: ${target.url}`);
    }
    const pageRes = await fetch(parsedUrl.href);
    if (!pageRes.ok) {
      throw new Error(`記事ページ取得失敗: HTTP ${pageRes.status}`);
    }
    times = extractMaintTimes(await pageRes.text());
  }

  if (!times) {
    if (target.kind === "recovery" && target.updated) {
      const updatedMs = Date.parse(target.updated);
      const jst = new Date(updatedMs + 9 * 3600_000);
      const iso = toJstIso(
        jst.getUTCFullYear(),
        jst.getUTCMonth() + 1,
        jst.getUTCDate(),
        jst.getUTCHours(),
        jst.getUTCMinutes()
      );
      times = { start: iso, end: iso };
    } else {
      throw new Error(`記事から日時を抽出できませんでした: ${target.title}`);
    }
  }

  console.log(`抽出日時: start=${times.start}, end=${times.end}`);

  if (dryRun) {
    console.log("DRY RUN: Firestore への書き込みは行いません。");
    return;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serviceAccountJson) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON が設定されていません");
  }

  initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) });
  const db = getFirestore();
  const docRef = db.collection("shared_data").doc("maintenance");
  const snap = await docRef.get();
  const current = snap.exists ? (snap.data() ?? {}) : {};

  if (current.sourceId === target.id) {
    console.log("同一記事がすでに反映済みのためスキップします。");
    return;
  }

  const nowMs = Date.now();
  const currentStartMs = current.start ? Date.parse(current.start) : 0;
  const nextStartMs = Date.parse(times.start);
  const isCurrentFutureScheduled = currentStartMs > nowMs && current.sourceKind === "maintenance";
  const isTargetImmediateOrRecovery = target.kind === "partial_or_emergency" || target.kind === "recovery";
  const shouldOverrideFutureWithImmediate = isCurrentFutureScheduled && isTargetImmediateOrRecovery && nextStartMs <= nowMs;

  if (currentStartMs && nextStartMs < currentStartMs && !shouldOverrideFutureWithImmediate) {
    console.log("既存のメンテナンス開始時刻より古い記事のためスキップします。");
    return;
  }

  if (shouldOverrideFutureWithImmediate) {
    const currentServerUpMs = current.serverUp ? Date.parse(current.serverUp) : 0;
    const nextServerUpMs = Date.parse(times.end);
    if (currentServerUpMs && nextServerUpMs <= currentServerUpMs) {
      console.log("既存の serverUp より古いためスキップします。");
      return;
    }
    const serverUpOnlyPayload = {
      serverUp: times.end,
      sourceId: target.id
    };
    await docRef.set(serverUpOnlyPayload, { merge: true });
    console.log("未来の予定メンテを維持したまま serverUp のみ更新しました。", serverUpOnlyPayload);
    return;
  }

  const updatePayload = {
    start: times.start,
    end: times.end,
    sourceId: target.id,
    sourceKind: target.kind,
    sourceTitle: target.title,
    sourceUrl: target.url,
    bootProbe: FieldValue.delete()
  };

  if (target.kind === "partial_or_emergency" || target.kind === "recovery") {
    const currentServerUpMs = current.serverUp ? Date.parse(current.serverUp) : 0;
    const nextServerUpMs = Date.parse(times.end);
    if (!currentServerUpMs || nextServerUpMs > currentServerUpMs) {
      updatePayload.serverUp = times.end;
    }
  }

  await docRef.set(updatePayload, { merge: true });
  console.log("Firestore shared_data/maintenance を更新しました。", updatePayload);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
