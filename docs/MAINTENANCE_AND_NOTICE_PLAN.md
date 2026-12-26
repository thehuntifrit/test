# メンテナンス情報取得・告知更新・実起動監視 設計まとめ

本ドキュメントは、現在 Firestore コンソールへの手書きに依存している「メンテナンス日時」「告知（更新通知）」「実サーバー起動時刻（`serverUp`）」の運用を自動化し、管理者の手を離れても破綻しない構成へ移行するための仕様と事前調査結果をまとめたものです。

---

## 1. 全体方針（`1 + 1 + 1` 構成）

- **新規サービスは追加しない**：Realtime Database や外部の常時稼働サーバーは導入せず、既存の **GitHub Actions + Firestore + GitHub Pages** のみで完結させます。
- **役割の分離**：
  - **部品 A（メンテ予定・障害復旧）**：Lodestone 公式 RSS（1日1回程度） → Firestore
  - **部品 B（更新通知）**：リポジトリ Push / デプロイ連動 → GitHub Pages（静的 JSON）
  - **部品 C（実起動時刻）**：メンテ中の限定レンジ内のみ外部疎通確認 → Firestore

### 現行コード上の関連箇所
- メンテ情報購読・配信：[src/server.ts](file:///c:/Users/kyle_PC/Documents/The-Hunt/src/server.ts)（`shared_data/maintenance`）
- 表示期間・赤点制御：[src/app.ts](file:///c:/Users/kyle_PC/Documents/The-Hunt/src/app.ts) / [src/dataManager.ts](file:///c:/Users/kyle_PC/Documents/The-Hunt/src/dataManager.ts)（開始 7 日前 ～ 終了 4 日後まで `appnav` の赤点 `has-alert` を表示）
- リポップ計算・メンテ停止判定：[src/cal.ts](file:///c:/Users/kyle_PC/Documents/The-Hunt/src/cal.ts)（メンテ開始 30 分後から停止扱い、`serverUp` を起算時刻として利用）
- 既存ワークフロー：[deploy.yml](file:///c:/Users/kyle_PC/Documents/The-Hunt/.github/workflows/deploy.yml) / [fal-fetch.yml](file:///c:/Users/kyle_PC/Documents/The-Hunt/.github/workflows/fal-fetch.yml)

---

## 2. 各部品の仕様

### 部品 A：メンテ予定・障害復旧の取得（Lodestone 公式 RSS → Firestore）
- **取得元**：`https://jp.finalfantasyxiv.com/lodestone/news/news.xml`（Atom フィード）
- **取得頻度**：1 日 1 回・**日本時間 19:00（UTC 10:00）** に定期実行（数時間後の超直前緊急メンテの自動取得は対象外とし、必要時は手動）。
- **抽出ルール（タイトルの AND / NOT 条件）**：
  - **拾う（メンテナンス）**：`メンテナンス` ＋（`全ワールド` / `日本データセンター` / `一部エリア` 等）
  - **拾う（障害復旧）**：`復旧` ＋（`Ifrit` / `Gaia` / `日本データセンター` / `全ワールド`）
    ※ 障害「発生」は追わず「復旧」のみを拾う。
  - **弾く（誤検知防止）**：`Lodestone` / `コンパニオン` / `モグステーション` / `オンラインストア` / `サポートセンター` / `アカウント管理` / `課金` / `一部コンテンツ`
  - **`[続報]` の扱い**：`endAt` の延長上書きは追わない（計算上重要なのは実起動時刻のため）。
- **Firestore 反映ルール**：
  - 検知したメンテ・障害復旧を `shared_data/maintenance` に反映し、`appnav` の赤点（開始 7 日前 ～ 終了 4 日後）で知らせる。
  - **一部エリアメンテ・緊急メンテ・障害復旧**については、記事から取得できた終了（復旧）時刻を `serverUp`（起算時刻）にも設定する（当面は全モブ共通扱いで割り切り、将来的にエリア別起点を分離する拡張余地を残す）。

### 部品 B：更新通知（Push / デプロイ連動 → 静的配信）
- **Firestore 手書きからの脱却**：更新通知を Firestore に手書きする運用を廃止し、GitHub への Push（ビルド・デプロイ）に連動して自動更新される静的ファイル（例：`version.json`）を配信する。
- **クライアント検知**：起動時や定期チェック時に `cache: 'no-store'` で静的ファイルを取得し、ビルド時のバージョンと異なれば通知を出す。
- **表示内容**：詳細な更新内容は載せず、「新しいバージョンがあります」といった定型案内を表示し、ページのリロードで解消する（大きな機能追加は説明書側に記載）。

### 部品 C：実起動時刻の監視（メンテ中の限定レンジ → Firestore）
- **監視ウィンドウ**：`メンテ開始 + 30分` 以降、`serverUp` が未確定の間のみ定期チェック（例：5 分おき）。
  - GitHub Actions の 1 ジョブ最大 6 時間制限に引っかからないよう、ジョブ内で待機し続けず「1 回の定期実行で 1 回チェックして終了する」ステートレス構成にする（丸一日の大型メンテにも対応可能）。
- **確定ルール（5 分前起点 ＋ 10 分安定確認）**：
  - 5 分おき巡回で初めて疎通 OK を検知した時刻の **5 分前** を「仮起動時刻（`bootProbe.candidateAt`）」として保持する。
  - その後 **10 分間** 落ちずに維持できたら `serverUp` として確定する（テスト起動後に再メンテ・延長に入るケースを弾くため）。
  - 10 分以内に再び落ちた場合は仮起動時刻をリセットして再監視する。

---

## 3. 外部サイト・サーバーからの疎通確認 調査結果

2026-12-26 時点で、GitHub Actions（Node.js 等）から外部サイトやゲームサーバーの状態を取得・疎通確認できるか実測調査した結果は以下の通りです。

### 候補の比較表

| 候補 | 取得元 / 対象 | 疎通結果（実測） | 方式 | メリット | 注意点・制約 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. `is.xivup.com`（第一候補）** | `https://is.xivup.com/` | **200 OK**（約 287 KB HTML） | HTTP GET + HTML パース | ・**Ifrit 単体**の稼働状態が取れる<br>・SSR のため Playwright 不要、通常の `fetch` で取得可能 | ・外部サイト依存（HTML 構造変更時は追従が必要）<br>・旧 `/indexdata` は `Not Found`（廃止） |
| **2. Gaia ロビー直接 TCP（第二候補）** | `neolobby03.ffxiv.com:54994` | **TCP OPEN**（応答あり） | TCP ポート接続確認 | ・外部サイトに依存せず直接疎通できる<br>・ICMP Ping より GitHub Actions 環境で通りやすい | ・Gaia ロビー単位のため、Ifrit 単体の閉鎖・開放とわずかにズレる可能性がある |
| **3. Lodestone ワールド稼働状況** | `https://jp.finalfantasyxiv.com/lodestone/worldstatus/` | **200 OK**（`Ifrit` 含む） | HTTP GET + HTML パース | ・公式情報源 | ・Web 表示の反映ラグがある場合がある |
| **4. 公式 JSON（参考・非推奨）** | `frontier.ffxiv.com/worldStatus/` | `world_status.json`: **404**<br>`gate_status.json`: **200** `{"status":1}` | HTTP GET (JSON) | ・軽量 JSON | ・`world_status.json` は廃止済み<br>・`gate_status.json` はログインゲート全体のみでワールド別ではない |

### 確認できた `is.xivup.com` のデータ構造
`https://is.xivup.com/` の HTML 内に、以下のように各ワールドの行が直接埋め込まれています（2026-12-26 確認）。

```html
<tr class="lh-sm realm-row" data-realm-name="Ifrit" data-dc-name="Gaia">
  ...
  <td class="py-0 px-1" id="Ifrit">
    <svg class="xivicon status-good" role="img" aria-label="Online" width="16" height="16">
      <use href="#check-circle-fill" xlink:href="#check-circle-fill"></use>
    </svg>
  </td>
</tr>
```

- `id="Ifrit"` の `<td>` 要素内にある `status-good` クラスまたは `aria-label="Online"` を判定することで、ブラウザ起動（Playwright）なしの軽量なスクリプトで Ifrit のオンライン状態を取得できます。

### 推奨する疎通確認方式（二段構え）
1. **プライマリ**：`https://is.xivup.com/` を HTTP GET し、`id="Ifrit"` のセルが `Online`（`status-good`）になっているか判定する。
2. **フォールバック**：`is.xivup.com` へのアクセス失敗・構造変化時は、`neolobby03.ffxiv.com` のポート `54994` への TCP 接続確認（または Lodestone `worldstatus`）へフォールバックする。

---

## 4. 実装ファイル一覧（実装済み）

1. **部品 B（更新通知）**：[vite.config.js](file:///c:/Users/kyle_PC/Documents/The-Hunt/vite.config.js)（`__APP_VERSION__` 埋め込み・`version.json` 生成）、[public/sw.js](file:///c:/Users/kyle_PC/Documents/The-Hunt/public/sw.js)（`version.json` の SW キャッシュ除外）、[src/app.ts](file:///c:/Users/kyle_PC/Documents/The-Hunt/src/app.ts)（バージョン比較と告知パネル表示）、[css_v.FF7/appnav.css](file:///c:/Users/kyle_PC/Documents/The-Hunt/css_v.FF7/appnav.css)
2. **部品 A（Lodestone RSS 取得）**：[scripts/sync-lodestone-maint.js](file:///c:/Users/kyle_PC/Documents/The-Hunt/scripts/sync-lodestone-maint.js)、[.github/workflows/lodestone-maint.yml](file:///c:/Users/kyle_PC/Documents/The-Hunt/.github/workflows/lodestone-maint.yml)（毎日 19:00 JST / UTC 10:00）
3. **部品 C（実起動時刻監視）**：[scripts/check-server-boot.js](file:///c:/Users/kyle_PC/Documents/The-Hunt/scripts/check-server-boot.js)、[.github/workflows/boot-monitor.yml](file:///c:/Users/kyle_PC/Documents/The-Hunt/.github/workflows/boot-monitor.yml)（5 分おき、開始+30分〜未確定時のみ疎通）
