# The Hunt プロジェクト仕様書

> 本仕様書は、リポジトリ内のソースコード・設定ファイル・静的データ・CI/CD 定義を直接参照して記述した実装仕様です。

---

## 1. プロジェクト概要

**The Hunt** は、『FINAL FANTASY XIV』Ifrit サーバーにおけるモブハント（S ランク・A ランク・F.A.T.E.）の出現予測・討伐報告・出現候補地（座標埋め）・共有メモをリアルタイムに管理・共有するための Web アプリケーション（SPA / PWA）です。

### 1.1 技術スタック

| 領域                      | 採用技術                                             | 備考                                                                 |
| ------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------- |
| フロントエンド            | TypeScript (`^5.4.0`), Vite (`^5.2.0`), Vanilla CSS  | `tsconfig.json` (`ES2022`, `strict: true`)                           |
| BaaS / リアルタイムDB     | Firebase (`^12.4.0`)                                 | Cloud Firestore, Anonymous Auth, App Check (reCAPTCHA Enterprise)    |
| エッジプロキシ / 時刻同期 | Cloudflare Workers                                   | Lodestone キャラクター認証、カスタムクレーム付与、サーバー時刻配信   |
| マークダウン描画          | `marked.min.js`, `purify.min.js`                     | `public/js/lib/` より読み込み、`docs/USER_GUIDE.md` をサニタイズ描画 |
| PWA / キャッシュ          | Service Worker (`public/sw.js`)                      | `hunt-cache-v7`                                                      |
| 自動取得 / バッチ同期     | Playwright (`^1.65.1`), `firebase-admin` (`^14.5.1`) | GitHub Actions による定期データ同期                                  |
| ホスティング / CI/CD      | GitHub Actions → GitHub Pages                        | `.github/workflows/deploy.yml`                                       |

### 1.2 ディレクトリ構成

```text
The-Hunt/
├── index.html                   # SPA エントリポイント・各種 <template> 定義
├── package.json                 # 依存関係・npm scripts (dev / build / preview / check)
├── tsconfig.json                # TypeScript コンパイラ設定
├── vite.config.js               # Vite 設定 (root: './', outDir: 'dist', port: 3000)
├── start-dev.bat                # ローカル開発サーバー起動用バッチ (Windows)
├── .hintrc                      # Webhint CSS 互換警告の除外設定
├── SPECIFICATION.md             # 本仕様書
├── README.md                    # リポジトリ概要
├── docs/
│   └── USER_GUIDE.md            # アプリ内「説明 (USER GUIDE)」モーダル用マニュアル
├── css_v.FF7/                   # 現行スタイルシート（FF7風 UI テーマ）
│   ├── root.css                 # カラー・FF7枠・アイコン参照等の CSS 変数、汎用ユーティリティ
│   ├── silkscreen.css           # Silkscreen フォント (@font-face / Base64 woff2 埋め込み)
│   ├── layout.css               # 全体レイアウト・モバイルトップバー・リスト/詳細ペイン配置
│   ├── loading.css              # マテリア表示ローディングウィンドウ・接続通知バナー
│   ├── appnav.css               # 下部ナビゲーションバー・メニュードロワー・フローティング/ドックパネル・音量ポップアップ
│   ├── moblist.css              # モブ一覧・グループ帯・進捗リング・FLiP/残像アニメーション
│   ├── mobcard.css              # モブ詳細カード・マップ・スポーンポイント・拡大鏡・メモ欄
│   ├── manual.css               # ユーザーガイドモーダル・Markdown スタイル
│   └── modal.css                # 討伐報告モーダル（PC 数字欄含む）・Lodestone 認証モーダル
├── src/
│   ├── app.ts                   # アプリ初期化、UIイベント委譲、描画ループ、スクロール/最適化制御
│   ├── cal.ts                   # リポップ計算、メンテ補正、ET/月齢/天候シード計算
│   ├── dataManager.ts           # アプリ状態管理、JSON読込、Firestore購読統合、タイマー管理、座標消去判定
│   ├── mobCard.ts               # モブリスト行・詳細カードDOM生成/差分更新、拡大鏡、マッププリロード
│   ├── mobSorter.ts             # グループ分類、ソート比較関数、フィルタ/ソートキャッシュ、変更検知
│   ├── modal.ts                 # 討伐報告モーダル（PC 数字入力制御含む）・Lodestone認証モーダルの制御
│   ├── readme.ts                # USER GUIDE モーダル制御
│   ├── server.ts                # Firebase初期化、Auth/AppCheck、Firestore購読・書き込み、Worker通信
│   ├── servertime.ts            # Cloudflare Worker `/time` を用いたサーバー時刻同期 (RTT補正)
│   ├── sidebar.ts               # ナビパネル・ドック余白・エリア窓上下切替・検索/フィルタ・通知・エラーログ
│   ├── signals.ts               # 外部依存ゼロの軽量 Signal / Channel リアクティブ通知基盤
│   ├── tooltip.ts               # 統一ツールチップ制御（ホバー追従 / タップ切替 / In-Out 時刻整形）
│   └── types/
│       ├── mob.ts               # Mob / RepopInfo / SpawnPoint / CullStatus 等の型定義とランク判定
│       ├── state.ts             # AppState / FilterState 型定義
│       └── vite-env.d.ts        # `*?raw` モジュール型宣言
├── public/
│   ├── sw.js                    # Service Worker
│   ├── icon/                    # The_Hunt.png、FF7風 SVG (ff7_cursor / ff7_materia_*.svg)
│   ├── sound/                   # リンクシェル通知音 MP3 (01 FFXIV_Linkshell_Transmission.mp3)
│   ├── js/lib/                  # marked.min.js, purify.min.js
│   ├── maps/                    # エリアマップ画像 (.webp)
│   └── json/                    # 静的マスタJSON群
├── server/
│   ├── cloudflare-worker.js     # Cloudflare Worker 本体 (/time, /code, /verify)
│   └── firestore.rules          # Firestore セキュリティルール
├── scripts/
│   ├── fetch-faloop.js          # Playwright による Faloop API レスポンス取得
│   ├── extract-ifrit.js         # Gaia レスポンスから Ifrit S/F ランク討伐データ抽出
│   └── sync-firestore.js        # ifrit-kills.json と Firestore (s_latest / f_latest) の差分同期
├── .github/workflows/
│   ├── deploy.yml               # GitHub Pages ビルド＆デプロイ
│   └── fal-fetch.yml            # 定期 Faloop 取得＆Firestore 同期ワークフロー
└── OLD/                         # 未使用・旧版の退避先（旧 css/、scratch_list_mobs.py、faloop.py 等）
```

> **備考**: 旧 CSS フォルダ (`css/`)、一度きり使用のスクリプト (`scratch_list_mobs.py`, `scripts/faloop.py`)、未参照音声 (`public/sound/13 FFXIV_Change_Hotbar.mp3`)、未編集テンプレート (`SECURITY.md`)、未追跡ミラーリポジトリ (`test.git/`) は `OLD/` 配下へ退避済みです（`.gitignore` 対象）。未使用の依存関係だった `@bruceblay/materia-ui` も削除済みです。

---

## 2. データモデルと静的マスタ

### 2.1 モブ番号体系 (`MobNo`)

`MobNo` は **5桁の数値 (`E AA S I`)** で構成されます（例: `10111`）。

- **1桁目 (`E`)**: 拡張パッケージ ID (`Math.floor(no / 10000)`)
  - `EXPANSION_MAP`: `1: "新生"`, `2: "蒼天"`, `3: "紅蓮"`, `4: "漆黒"`, `5: "暁月"`, `6: "黄金"`
- **2〜3桁目 (`AA`)**: エリア番号
- **4桁目 (`S`)**: ランク枠 (`Math.floor(no / 10) % 10`)
  - `getRankFromNo(no)` により判定:
    - `1, 2` → `"S"`
    - `3, 4, 5` → `"A"`
    - `6, 7, 8, 9` → `"F"`
- **5桁目 (`I`)**: インスタンス番号 (`no % 10`)。モブ名先頭が `"1_〜"` のように数字＋アンダースコアで始まる場合、`renderNameWithInstance()` によりインスタンスバッジとして分離表示されます。

### 2.2 静的 JSON スキーマ (`public/json/`)

| ファイル                  | 役割                                 | 主な構造                                                                                                                                                             |
| ------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mob_data.json`           | 全モブのマスタ定義                   | `{ "mobs": { "<mobNo>": { r, n, a, min, max, cond?, moonPhase?, timeRange?, timeRanges?, weatherSeedRange?, weatherSeedRanges?, weatherDuration?, conditions? } } }` |
| `mob_locations.json`      | エリア別マップ画像と出現座標         | `{ "<エリア名>": { "mapImage": "<ファイル名>.webp", "locations": [{ "id", "x", "y", "mob_ranks": string[] }] } }`                                                    |
| `mob_aliases.json`        | モブ名検索用の略称・別名辞書         | `{ "<モブ名>": ["略称1", ... ] }` (`_` 始まりキーはコメント扱いとして除外。誤字・かな揺れ略称も含む)                                                               |
| `maintenance.json`        | メンテ情報フォールバック             | `{ "maintenance": { "start", "end", "serverUp", "message"? } }`                                                                                                      |
| `faloop-mob-map.json`     | Faloop ID → The Hunt 管理番号変換    | `{ "<faloopMobId>": { "mobNo", "name", "rank", "area" } }`                                                                                                           |
| `faloop-reverse-map.json` | The Hunt 管理番号 → Faloop ID 逆引き | `{ "<mobNo>": "<faloopMobId>" }`                                                                                                                                     |

`dataManager.ts` の `processMobData()` にて、`mob_data.json` の短縮キーは `Mob` 型フィールド（`rank`, `name`, `area`, `repopSeconds`, `maxRepopSeconds`, `condition`, `Expansion`, `ExpansionId`, `mapImage`, `locations`）に正規化されます（`Mob` 型から旧 JSON 短縮キー定義は削除済み）。

### 2.3 アプリケーション状態 (`AppState`) と永続化 (`localStorage`)

`src/dataManager.ts` がシングルトン `state: AppState` を保持します。セキュリティ上、認証情報（`userId`, `lodestoneId`, `characterName`, `isVerified`）は `localStorage` に保存せず、起動時に Firebase ID トークンのカスタムクレームから復元します（旧キー `user_uuid`, `lodestone_id`, `character_name`, `is_verified` は起動時に削除）。

`localStorage` に保存される設定・キャッシュキーは以下の通りです。

| キー                                                                                 | 用途                                                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `huntFilterState`                                                                    | 選択中のランクタブ (`rank`)、拡張展開状態 (`clickStep`)、ランク別エリア集合 (`areaSets`)、Favo用ランク集合 (`allRankSet`) |
| `huntNotificationEnabled`                                                            | 通知 ON/OFF (`"true"` / `"false"`)                                                                                        |
| `huntNotificationVolume`    | 通知音量 (`0`〜`100`、初期値 `40`)                                                                                        |
| `huntLastSeenTelopMessage`  | 既読済みの告知メッセージ文字列                                                                                            |
| `sidebarState`              | PC フローティング窓の位置 (`rankWindowPos`, `searchWindowPos`)、開閉状態 (`rankOpen`, `searchOpen`, `panel`)              |
| `mapRatioCache_v1`          | マップ画像ごとのアスペクト比 (`"${w} / ${h}"`) キャッシュ                                                                 |
| `has_visited`               | 初回訪問フラグ（未設定時は初期ロード完了後に USER GUIDE を自動表示）                                                      |

> スクロール・GPU ウォームアップ設定の `localStorage` オーバーライドキー（旧 `huntWarmMs`, `huntWheelEase`, `huntWheelFirst`, `huntWheelRelease`, `huntListWheel`）は削除され、コード内定数に固定されています。

### 2.4 リアクティブ状態連携 (`src/signals.ts`)

モジュール間の状態通知は `window.dispatchEvent(new CustomEvent(...))` を介さず、外部依存ゼロの軽量 Signal / Channel 機構で型安全に直接ディスパッチします。

- **`Signal<T>` (`createSignal`)**: `Object.is` による同値スキップ付きの値保持・購読通知（`maintenanceSignal`, `characterNameSignal`, `notificationEnabledSignal`, `filterSignal`, `locationsSignal`）。
- **`Channel<T>` (`createChannel`)**: 単発イベント用の型安全リスナー呼び出し（`initialDataLoadedChannel`, `criticalDataErrorChannel`, `mobUpdatedChannel`, `mobsBatchUpdatedChannel`, `mobsTickChannel`, `appNotifyChannel`）。

---

## 3. 時刻同期・リポップ計算・出現条件エンジン

### 3.1 サーバー時刻同期 (`src/servertime.ts`)

端末時計のずれを補正するため、Cloudflare Worker の `GET /time` からサーバー時刻を取得します。

- **RTT 補正**: リクエスト送信時刻 `t0` と受信時刻 `t1` から `rtt = t1 - t0` を算出し、`rtt <= 3000ms` のサンプルのうち最小 RTT のものを用いて `offset = data.t + rtt / 2 - t1` を採用します。
- **サンプリングと更新周期**:
  - 初回同期: 3 サンプル計測（すべて失敗した場合は 2 秒から最大 60 秒まで指数バックオフで再試行、`online` イベントでも再試行）
  - 定期同期: 60 分間隔（2 サンプル計測）
  - バックグラウンド復帰: 非表示時間が 10 分以上経過して復帰した場合に再同期

### 3.2 エオルゼア時間 (ET)・月齢・天候シード (`src/cal.ts`)

| 項目           | 計算仕様                                                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ET 時間**    | ET 1 時間 = `175` 秒、ET 1 日 = `4200` 秒 (`175 * 24`)、ET 1 分 = `175000 / 60` ms (`EORZEA_MINUTE_MS = 2917`)                                                                                                                                                             |
| **月齢**       | 1 周期 = 32 ET 日 (`134400` 秒)、`EORZEA_SPEED_RATIO = 20.57142857142857`。`phase` (`1.0 <= phase < 33.0`) を算出し、4 ET 日ごとに 8 相（新月: `>=32.5` または `<4.5`, 満月: `16.5 <= phase < 20.5` 等）を判定。`getEorzeaMoonInfo()` は `{ icon, fullName }` を返却（内部計算では `getMoonPhaseAt()` を直接利用） |
| **天候シード** | `WEATHER_CYCLE_SEC = 1400` 秒（ET 8 時間）ごとに更新。`seed = eorzeanDays * 100 + timeChunk` に対し `step1 = (seed << 11) ^ seed`, `step2 = ((step1 >>> 8) ^ step1) >>> 0` を行い `step2 % 100` (`0`〜`99`) を算出。`weatherSeedCache` に最大 `10000` サイクル分キャッシュ |

### 3.3 メンテナンス補正 (`getMaintenanceRepop`)

- 定数: `MAINT_FACTOR = 0.6`（F ランクは係数 `1`）。
- メンテ開始後 30 分間（`1800` 秒）は猶予期間（`inGrace`）とし、サーバー停止前の状態として計算します（ただし既に新しい `serverUp > maintenanceStart` が設定されている場合を除く）。
- メンテ開始から 30 分経過し、まだ `serverUp` を迎えていない間は `serverUp = maintenanceStart` と見なします。
- `lastKill === 0 || lastKill <= serverUp` の場合、`minRepop = serverUp + repopSeconds * factor`、`maxRepop = serverUp + maxRepopSeconds * factor` となります。それ以外は通常の `lastKill + repopSeconds` / `lastKill + maxRepopSeconds` を使用します。

### 3.4 出現条件探索とステータス判定 (`calculateRepop`, `findNextSpawn`)

1. **条件区間探索 (`findNextSpawn`)**:
   - `getMoonPhaseIntervals`（月齢：1 周期ずつ遅延生成）→ `getValidWeatherIntervals`（`weatherSeedRange` / `weatherSeedRanges` および継続時間 `weatherDuration.minutes`）→ `getValidEtIntervals`（`timeRange` / `timeRanges` / `conditions.firstNight`・`otherNights`）の順に区間を交差させます。
   - **計算経路の最適化**:
     - **未来探索上限と過去遡及の分離**: 未来方向は `LIMIT_DAYS = 20` 日先まで探索（長周期の複合条件モブ対応）しつつ、過去方向の天候遡及は `weatherDuration` に基づく `requiredSec` 分のみに限定（継続時間条件なしの場合は過去遡及ゼロ）。
     - **ET ブロック枝刈り (`doesWeatherCycleIntersectEt`)**: 継続時間条件がないモブでは、天候サイクル（ET 8 時間＝1400 秒）が `timeRange` / `timeRanges` と交差しない場合に天候シード計算をスキップします。
     - **ET 区間の O(1) 生成**: `timeRange` / `timeRanges` は 175 秒刻みで走査せず、ET 1 日（`4200` 秒）周期の算術計算で直接区間を生成します（複合月齢条件 `conditions` のみ従来走査）。
     - **探索開始余白 (`searchAnchor`)**: `baseSec - Math.max(ET_DAY_SEC, requiredWeatherSec + WEATHER_CYCLE_SEC)` とし、過剰な遡及を防止します。
   - ループ安全上限は `MAX_SEARCH_ITERATIONS = 5000` 回です。
   - 結果は `mob._spawnCache` に保持され、`appliedFactor`・`minRepop` が変わらず、かつ `now < _spawnCache.end` の間は `forceRecalc` 指定時も含めて再利用されます。再計算時の結果が直前キャッシュと区間重複（`sameWindow`）する場合は、`start` に `Math.min(previous.start, result.start)` を引き継ぎ、ウィンドウ進行中に開始時刻がずれることを防ぎます。
2. **ステータス判定 (`RepopStatus`)**:
   - `now >= maxRepop` → `"MaxOver"` (`elapsedPercent = 100`)
   - `now < minRepop` → `"Next"` (`elapsedPercent = 0`)
   - `minRepop <= now < maxRepop`:
     - 条件付きモブかつ次回条件区間が未来 → `"NextCondition"`
     - それ以外 → `"PopWindow"`
   - 条件区間内かつ `now >= minRepop` かつ `"MaxOver"` でない場合 → `"ConditionActive"`
   - メンテナンス停止中（`now >= maintenanceStart + 1800` かつ `serverUp` 未到達）、または猶予中に `minRepop >= maintenanceStart` もしくは `nextConditionSpawnDate >= maintenanceStart` の場合 → `"Maintenance"`
3. **残り時間算出と境界キャッシュ (`getRemainingSec`, `nextBoundarySec`)**:
   - `getRemainingSec` を `cal.ts` と `app.ts`（`updateMobState`）で共通化し、状態ごとの残り時間計算式を統一しています。
   - `minRepop`, `maxRepop`, `nextConditionSpawnDate`, `conditionWindowEnd`, `maintenanceStart`, `maintenanceStart + 1800`, `serverUp` のうち現在時刻より先の最小値を `nextBoundarySec` とし、`now < nextBoundarySec` の間は完全再計算をスキップして進捗率と残り時間のみ更新します。また `dataManager.ts` 側で `nextBoundarySec` に合わせた `setTimeout` タイマーを予約します。

---

## 4. リアルタイム同期・認証・バックエンド

### 4.1 Firestore データ構造と購読 (`src/server.ts`, `src/dataManager.ts`)

| パス                                          | 用途                                                                                                 | 書き込み主体                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `mob_status/s_latest`, `a_latest`, `f_latest` | ランク別討伐時刻 (`{ [mobNo]: { last_kill_time, prev_kill_time, reporter_id } }`)                    | 認証済みユーザー / `fal-fetch` (`s_latest`, `f_latest` のみ) |
| `mob_locations/{area}_{instance}`             | S モブ座標消去状態 (`points.{locId}.{culled_at, uncull_at, reporter_id}`)                            | 認証済みユーザー                                             |
| `shared_data/memo`                            | モブ別共有メモ (`{ [mobNo]: [{ memo_text, created_at, reporter_id }] }` または `[]`)                 | 認証済みユーザー                                             |
| `shared_data/maintenance`                     | メンテナンス日時・告知メッセージ (`{ start, end, serverUp, message }` または `{ maintenance: ... }`) | 管理者のみ（クライアント書き込み不可）                       |
| `users/{userId}`                              | 旧仕様の遺物                                                                                         | 読み書き全面禁止 (`allow read, write: if false`)             |

- **リトライ制御 (`listenWithRetry`)**: 各 `onSnapshot` はエラー時に指数バックオフ（通常ベース `1000ms`、`resource-exhausted` 時は `60000ms`、上限 `300000ms`、ランダムジッター `0.5〜1.5` 倍）で最大 8 回再接続を試みます。
- **キャッシュ除外**: `snap.metadata.fromCache === false` のデータを受信して初めて `realtimeOk` の各フラグが `true` となり、ヘッダー／エラーパネルの同期表示が「サーバー同期済み」になります。
- **初期ロード完了条件と接続通知**: `initialLoadState` は `status` と `maintenance` の 2 項目のみを待機条件とします（`location` / `memo` の到着は初期表示をブロックしません）。`FIRESTORE_LOAD_TIMEOUT = 8000ms` 経過しても揃わない場合は強制完了させ、`maintenance` 未取得時は `./json/maintenance.json` へフォールバックします。また接続遅延バナーは `CONFIG.CONNECTION_NOTICE_MS = 5000ms` で表示し、主要リアルタイム接続の完了後は `LOADING_CHECK_HOLD_MS = 240ms` 待機してからローディングオーバーレイを閉じます。
- **リアルタイム状態変化通知**: `notifyRealtimeStatusChange()` により `signals.ts` の `realtimeStatusChannel` を発火し、同期インジケータを更新します。
- **Worker ベース URL**: `src/servertime.ts` の `WORKER_BASE_URL` を `src/server.ts`（認証コード取得・検証リクエスト）でも共用します（旧 `VERIFICATION_PROXY_URL` を統合）。
- **バックグラウンド省電力**: 通知が OFF の状態でタブが非表示になってから `5分` (`BACKGROUND_SUSPEND_MS`) 経過すると Firestore 購読を停止し、再表示時に再開します。また `10分` (`RESUME_REFRESH_THRESHOLD_MS`) 以上非表示だった場合も復帰時に再購読します。

### 4.2 Lodestone キャラクター認証 (`server/cloudflare-worker.js`, `src/modal.ts`)

1. **匿名ログイン & App Check**: 起動時に Firebase Anonymous Auth で `uid` を取得し、`ReCaptchaEnterpriseProvider` による App Check トークンを有効化します（`localhost` / `127.0.0.1` ではデバッグトークンを使用）。
2. **認証コード取得 (`GET /code`)**:
   - クライアントが Firebase ID トークン (`Authorization: Bearer`) と App Check トークン (`X-Firebase-AppCheck`) を付与して Worker に要求。
   - Worker は `HMAC-SHA256(HUNT_SECRET, "hunt-verify:" + uid)` の先頭 5 バイトを大文字 16 進数化した `HUNT-XXXXXXXXXX` を返却します。
3. **検証とクレーム付与 (`POST /verify`)**:
   - クライアントが Lodestone キャラクター URL または数字 ID（20 桁以内）を送信。
   - Worker は Origin チェック、Bot UA 拒否、Cloudflare `request.cf.country === 'JP'` 制限、レート制限（1 時間あたり `uid` ごとに最大 10 回）を実施。
   - `https://jp.finalfantasyxiv.com/lodestone/character/{lodestoneId}/` を取得し、`frame__chara__name` からキャラクター名、`character__selfintroduction` から認証コードの存在を検証。
   - 一致した場合、サービスアカウント JWT を用いて Google Identity Toolkit API (`accounts:update`) を呼び出し、対象 `uid` にカスタムクレーム `{ verified: true, lid: lodestoneId, cname: name }` を付与します。
   - クライアントは `user.getIdToken(true)` でトークンを強制更新し、クレームを取り込みます。

### 4.3 Firestore セキュリティルール (`server/firestore.rules`)

- `verified()` 関数（`request.auth != null && request.auth.token.verified == true`）を満たすユーザーのみ書き込み可能。
- `mob_status/{s_latest,a_latest,f_latest}`: 1 回の更新で変更できるキーは 1 つまで、ドキュメント内キー数上限 500、削除不可。
- `mob_locations/{docId}`: 新規作成時は `docId` が `.+_[0-9]` かつ 60 文字未満・2 キー以下、更新時は変更キー数 2 以下・上限 1000、削除不可。
- `shared_data/memo`: 1 回の更新で変更できるキーは 1 つまで、上限 500、削除不可。
- `shared_data/maintenance`: 読み取り専用。

---

## 5. UI・インタラクション・最適化仕様

### 5.1 画面レイアウトとレスポンシブ設計

- **ブレークポイント**:
  - `900px` (`desktopMq`): モバイルレイアウト（下部ナビ＋全画面/オーバーレイ詳細）と PC 2 カラムレイアウトの切り替え。ランク／検索パネルのドック表示 vs フローティング窓表示もこの基準で切り替わります。
  - `1024px` (`CONFIG.BREAKPOINT_PC`): 詳細ペインの `body-lock` 制御、通知方法の分岐（PC: システム通知 / モバイル: Web Audio 音声再生）に使用。
- **スクロールバー幅補正**: 起動時およびリサイズ時に `--sbw` CSS 変数を計測し、レイアウトズレを防止します。
- **UI テーマ (`css_v.FF7/`)**: FF7 風ウィンドウデザインを採用し、`.modal-content-base` 等には 4 隅の角装飾 (`.ff-corner`: `tl`, `tr`, `bl`, `br`) を付与。ローディング画面はスピナー/ジェム形式から 3 色マテリアアイコン (`.loading-materia.is-green / is-yellow / is-red`) を備えた `.loading-window` に刷新されています。数値・見出し表示用に `silkscreen.css`（Base64 WOFF2 埋め込み）を使用します。
- **アラームUIの整理**: 以前の目覚まし（アラーム）関連スタイルは削除されています。

### 5.2 グループ分け・ソート・リストアニメーション (`src/mobSorter.ts`, `src/app.ts`)

1. **グループ分類 (`getGroupKey`)**:
   - `MAINTENANCE` (`Maintenance`): `isMaintenanceStop || isBlockedByMaintenance`
   - `MAX_OVER` (`Over`): `status === "MaxOver"`
   - `WINDOW` (`Open`): `status === "PopWindow" || "ConditionActive" || "NextCondition"`
   - `NEXT` (`Cooldown`): その他（`Next`, `Unknown` 等）
   - 各グループのヘッダーをクリック／Enter・Space キーで折りたたみ可能（`collapsedGroups`）。`MAINTENANCE` は該当モブが 0 体のときは非表示。
2. **ソート順 (`allTabComparator`)**:
   - メンテ停止中を最下位に配置し、グループ順（`GROUP_ORDER`: `MAX_OVER` → `WINDOW` → `NEXT` → `MAINTENANCE`）で整列。
   - `"MaxOver"` 同士（A ランク以外）は条件区間中を優先し、`maxRepop` 昇順 → ランク優先度（`S > F > A`）→ `ExpansionId` 降順 → インスタンス番号昇順 → モブ番号昇順。
   - 条件区間中（`isInConditionWindow`）のモブを優先。
   - `NEXT` / `MAINTENANCE` 内は `minRepop` 昇順。
   - `WINDOW` 内は `elapsedPercent`（整数切り捨て）降順 → `maxRepop` 昇順 → ランク優先度（`S > A > F`）→ `ExpansionId` 降順 → インスタンス番号昇順 → モブ番号昇順。
   - その他は `elapsedPercent`（整数切り捨て）降順 → ランク優先度（`S > A > F`）→ `ExpansionId` 降順 → インスタンス番号昇順 → モブ番号昇順。
3. **描画・アニメーション**:
   - `syncDomOrder()` は既存 DOM ノードを再利用し、FLIP 法で位置変化をスライドアニメーションさせます。
   - 削除・折りたたみされる行は `ghostLayer` (`#moblist-ghosts`) に残像を生成してフェードアウト／スライドアウトさせます。
   - `WINDOW` または `MAX_OVER` に新しく入った行は `is-flash` クラスで 1 回発光させます。

### 5.3 パフォーマンス最適化 (`src/app.ts`, `src/mobCard.ts`, `src/dataManager.ts`)

- **初期・メンテ更新時の優先計算 (`calculateMobsPrioritized`)**: 現在のフィルタ条件に一致するモブを優先して同期計算し、非一致モブは `requestIdleCallback`（フォールバック `setTimeout`）でバックグラウンド計算します。フィルタ切替時は `ensureAllMobsCalculated()` で未計算分を即時補完します。
- **可視範囲監視とフレーム予算制御**: `IntersectionObserver` (`rootMargin: '800px 0px'`) により画面付近のモブ行だけを `visibleCards` として更新対象にし、新規可視化カードの更新は `pendingVisibleUpdates` キューと `flushVisibleUpdates()` によって 1 フレームあたり `VISIBLE_UPDATE_BUDGET_MS = 4ms` の予算で段階的に処理します。
- **差分ハッシュ**: `updateCardFull()` は `status`, `timeRemaining`, `Math.floor(elapsedPercent)`（整数％）, `isInConditionWindow`, `locationsSignal` のバージョン番号, `last_kill_time`, `memo`, `lodestoneId` から `stateHash` を生成し、変化がない場合は DOM 更新をスキップします（詳細カード更新時は `getSpawnCountInfo()` を 1 回だけ計算し、`updateMobCount` / `updateMapOverlay` へ共有）。
- **2 段階更新タイマーと折りたたみスキップ**: `EORZEA_MINUTE_MS` (約 2.917 秒) ごとのループ内で、全件更新する **Tier B (`60000ms`)** と、次の境界まで `125` 秒 (`URGENT_WINDOW_SEC`) 以内のモブのみ更新する **Tier C (`EORZEA_MINUTE_MS`)** を使い分けます。通知 OFF かつ折りたたみグループ内（詳細ペイン未表示）のモブは更新をスキップし、グループ展開時に `recalcIfStale()` で最新化します。
- **バックグラウンド描画抑制**: `document.visibilityState === 'hidden'` の間は DOM 更新を見送り、`needsCatchUp = true` を立てて復帰時に一括反映します。
- **カスタムホイールスクロール**: PC 環境でリスト上・余白上のホイール操作を線形補間（`EASE = 0.18`, `FIRST_STEP = 0.3`, `RELEASE_PX = 12`, `RELEASE_DELAY_MS = 30`）し、操作中は透明シールド (`#moblist-shield`) を被せて不要なホバー再計算を防ぎます。ただしタッチパッド等の細かな入力（`deltaMode === 0 && Math.abs(e.deltaY) < 40`）では平滑化を停止し、ネイティブスクロールに委ねます。
- **GPU ウォームアップ**: マウス移動後 `2000ms` (`WARM_MS`) 間、`#warm-dot` を 1px 振動させて GPU スリープによるフレーム落ちを抑制します（`prefers-reduced-motion: reduce` 時は無効）。

### 5.4 モブカード・座標埋め・拡大鏡 (`src/mobCard.ts`, `src/dataManager.ts`, `src/app.ts`)

- **共有メモ**: 最大 30 文字（改行除去）。入力確定 (`change`) 時に楽観的 UI 更新を行い、`shared_data/memo` へ保存します。メモ更新時刻が最終討伐時刻以降（または未討伐）の場合、リスト行にメモアイコン (`📝`) とツールチップを表示します。
- **座標消去判定 (`isCulled`)**:
  - 同一エリア・同一インスタンスの **S ランクモブの `last_kill_time`**（存在しない場合は対象モブ自身の `last_kill_time`）および **メンテ明け時刻 (`serverUp`)** より後の `culled_at` / `uncull_at` タイムスタンプのみを有効と見なし、最新の操作に応じて消去済み (`true`) / 未消去 (`false`) を判定します。
  - S/A ランク共有ポイントのみ操作可能（B ランク専用ポイントは表示のみ）。未確認地点が残り 1 か所になると `(確)` 強調表示（緑）となり、リスト行には `📍番号` が表示されます。複数残っている場合は残数バッジが表示されます。
  - 操作方法: PC は左クリック、タッチデバイス (`hover: none`) は `1000ms` (`CLICK_THRESHOLD`) 以内のダブルタップで切り替え（楽観的更新＋失敗時ロールバック）。
  - 詳細カードのマップ描画（`updateMapOverlay`）では `getSpawnCountInfo` で判定済みの `validSpawnPoints` を再利用し、`isCulled` の二重計算を排除しています。
- **マップ拡大鏡 (`#global-magnifier`)**: `.map-container` 上で右クリック長押し（`button === 2`）すると、2.0 倍 (`MAP_ZOOM_SCALE`) に拡大したクローンをカーソル追従表示します。
- **画像プリロードと比率キャッシュ**: 初期データ読込後に `requestIdleCallback` で F ランク以外のマップ画像を順次デコードし、縦横比を `mapRatioCache_v1` に保存してレイアウトシフトを防止します。

### 5.5 ナビゲーション・検索・通知・ツールチップ・報告モーダル (`src/sidebar.ts`, `src/tooltip.ts`, `src/modal.ts`, `src/readme.ts`)

- **ナビゲーションとメニュードロワー**: 告知 (`telop`)、メンテ (`maintenance`)、エラー (`error`)、説明 (`manual`) はメニュードロワー (`#appnav-menu-btn` / `#appnav-drawer`) 内に集約されています。
- **ドック余白の自動調整 (`--dock-h`)**: `ResizeObserver` で `#appnav-search-panel`・`#appnav-rank-panel` の高さを監視し、モバイルドック表示中に一覧下部が隠れないよう `--dock-h` を更新します。
- **フローティング窓の共通化とエリア窓の上下切替**: `rank`・`search` パネルの PC フローティング / モバイルドック切替は `applyFloatablePanelMode()` に共通化。フローティング時のエリアカルーセル窓は `updateAreaWindowSide()` で上下の空き領域（`AREA_WINDOW_GAP_BELOW = 20`, `AREA_WINDOW_GAP_ABOVE = 46`, `AREA_WINDOW_EDGE = 8`）を判定し、下側に入りきらず上側が広い場合は `is-above` を付与して上向きに表示します。
- **RANK フィルター**: `ALL` (UI表記 `Favo`), `S rank`, `A rank`, `FATE` の 4 タブ。同じタブを再クリックすると `clickStep` が `1 ↔ 2` で切り替わり、拡張／ランク別サブフィルタ（カルーセル）を開閉します。他タブへの切替時は展開済み (`clickStep === 2`) を維持し、ランクパネルを新規に開いた際は `clickStep: 1` に戻します。PC ではドラッグ移動・ダブルクリック位置リセット可能なフローティング窓になります。
- **検索**: ひらがな・カタカナ・大文字小文字を正規化し、`mob_aliases.json` の略称も含めて部分一致検索します（120ms デバウンス）。モブカードを開くと `dismissSearch()` によりクエリがクリアされ、モバイルでは検索パネルも閉じます。
- **告知・メンテ・エラー**:
  - メンテナンス情報は開始 7 日前 (`MAINTENANCE_SHOW_BEFORE_MS`) 〜 終了 4 日後 (`MAINTENANCE_SHOW_AFTER_MS`) の間に表示・アラートバッジ点灯。
  - 告知メッセージは未読時にバッジ点灯し、パネルを開くと `setTelopRead()` で既読化。キャラクター名（未認証時は「名無しさん」）を表示します。
  - エラーパネルは `console.error`, `window.error`, `unhandledrejection` をフックして最新 50 件 (`MAX_ERROR_LOG`) を保持し、同期状態（`サーバー接続中…` / `サーバー同期済み` / `オフライン`）を表示します。
- **通知機能 (`checkAndNotify`)**:
  - 通知 ON 時は現在のフィルタ外にある時限モブも含め、条件付き出現モブ（`nextConditionSpawnDate` と `conditionWindowEnd` を持つモブ）を対象に、開始 **2 分前 (`120000ms`)** と **開始直後** に通知します。通知時刻の 10 分以内に入ると精密な `setTimeout` (`scheduleRecheck`) を仕掛けます。
  - Web Audio API (`AudioContext` + `GainNode`) で `./sound/01 FFXIV_Linkshell_Transmission.mp3` を再生（モバイル）または `Notification` / Service Worker `showNotification`（PC `>= 1024px`）を発火します。初期音量は `40`。
  - ベルボタン長押し（500ms）で音量スライダーポップアップを開閉でき、`positionVolumePopup()` により表示位置を動的に調整します。
- **統一ツールチップ (`src/tooltip.ts`)**:
  - 旧月齢専用ツールチップ（`initMoonTooltip`）および `data-tooltip` / `data-tip-x` / `data-tip-y` を統合し、`[data-tip]` と `[title]`（自動で `data-tip` へ移し、空テキスト要素には `aria-label` も補完）を一括処理します。
  - マウス操作では `SHOW_DELAY_MS = 120ms` 後にカーソル種別に応じたオフセット（`pointer` / `crosshair` / `default`）で追従表示します。
  - タッチ操作（`hover: none` または `pointerType === "touch"`）では `[data-tip-tap]` および `.spawn-point` のタップで表示／非表示を切り替えます。
  - 時限モブの時間欄 (`.moblist-time-col`) に設定された `"In MM/DD HH:MM:SS\nOut MM/DD HH:MM:SS"` 形式のテキストは、`TIME_ROW` 正規表現で 2 行のレンジ表示 (`.tip-range`) または 3 列グリッド (`.tip-rows`) に整形描画します。
  - `[data-tip-truncate]` 属性を持つ要素（リスト `.moblist-name`・詳細カード `.mobcard-name`・討伐報告モーダル `.modal-mob-name` の `.name-text`）は、テキストが省略表示されている場合（`scrollWidth > clientWidth`）のみツールチップを表示します。
  - 複数行になるツールチップ（改行を含むテキスト、`.tip-range`、`.tip-rows`）では、各行の間に幅 80% の薄い区切り線 (`.tip-sep`, `--c-row-line`) を挿入します。
  - 共有メモアイコン (`.memo-icon-container`)、月齢アイコン (`.js-moon-clock`)、スポーンポイント (`.spawn-point`) もこの仕組みを利用します。
- **討伐報告 (`submitReport`, `src/modal.ts`)**:
  - A ランクはボタン押下で現在サーバー時刻を即時送信（`instant`）。S・F ランクは日時入力モーダル（`modal`）を開きます。
  - **PC 数字入力欄**: `(hover: hover) and (pointer: fine)` 環境ではネイティブの `datetime-local` 入力欄を非表示（`required` 無効化）にし、年・月・日・時・分の 5 欄 (`#report-pc-year` / `#report-pc-month` / `#report-pc-day` / `#report-pc-hour` / `#report-pc-minute`) を表示して、有効な値を隠し `#report-datetime` へ同期します。タッチ端末では引き続きネイティブの `datetime-local` を使用します。
  - PC 数字欄はモーダル表示時に「時」欄へ自動フォーカスし、半角数字以外の入力と IME 変換中入力を制限します。1 桁目で 2 桁目が確定する値（`firstDigitLimit: [10, 2, 4, 3, 6]`）は自動でゼロ埋めされ、有効な桁が揃うと次欄へフォーカス移動します。範囲チェック（年 `2000〜2099`, 月 `1〜12`, 日 `1〜31`, 時 `0〜23`, 分 `0〜59`）と実在日付チェックに失敗した欄は `.is-invalid` となり送信を抑止します。
  - 検証ルール: 現在時刻より 10 分 (`600000ms`) 以上未来の時刻は常に拒否。前回討伐がある場合の最短 POP 時刻より 5 分 (`300000ms`) 以上早い時刻は通常拒否されますが、「修正する (`#report-force-submit`)」チェックでバイパス可能です。

---

## 6. PWA / Service Worker (`public/sw.js`)

キャッシュ名 `hunt-cache-v7` を使用し、インストール時に `maintenance.json`, `mob_data.json`, `mob_locations.json`, 全マップ `.webp`, アイコン, 通知音 MP3 をプリキャッシュします。

- **除外対象**: `firestore.googleapis.com`, `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `firebasestorage.googleapis.com`, `firebaseinstallations.googleapis.com`, および `firebaseio.com`, `firebaseapp.com`, `workers.dev`（サブドメイン含む）と GET 以外のリクエストは素通りさせます。
- **キャッシュ戦略**:
  1. **不変アセット** (`/maps/`, `/icon/`, `/sound/`, 画像・音声・フォント拡張子): **Cache-First**
  2. **HTML ナビゲーション**: **Network-First**（オフライン時はキャッシュまたは `./index.html` フォールバック）
  3. **JSON / CSS / JS 等**: **Stale-While-Revalidate**

---

## 7. 自動化スクリプト & CI/CD

### 7.1 GitHub Pages デプロイ (`.github/workflows/deploy.yml`)

- **トリガー**: `main` ブランチへの push、または手動実行 (`workflow_dispatch`)。
- **処理**: Node.js 22 上で `npm ci` → `BASE_PATH=/<repo>/ npm run build` (`tsc && vite build`) → `./dist` を GitHub Pages へデプロイ。

### 7.2 Faloop データ取得・Firestore 同期 (`.github/workflows/fal-fetch.yml`)

- **トリガー**: 毎日 UTC `23:50`（JST `08:50`）および UTC `07:50`（JST `16:50`）、または手動実行。
- **処理パイプライン**:
  1. `scripts/fetch-faloop.js`: Playwright (Chromium) で `https://faloop.app/` を開き、JP / `ifrit` ワールドを選択して `/api/` の JSON レスポンスを `faloop-output/` に保存、`/data-center/gaia` レスポンスを `gaia-response.json` に保存。
  2. `scripts/extract-ifrit.js`: `gaia-response.json` から `worldId2 === "ifrit"` かつ `S` / `F` ランクのみを抽出（SS モブ `ker`, `forgiven_rebellion`, `arch_aethereater` は除外）し、`faloop-mob-map.json` / `faloop-reverse-map.json` と照合して `ifrit-kills.json` を出力。
  3. `scripts/sync-firestore.js`: `FIREBASE_SERVICE_ACCOUNT_JSON` を用いて Firestore の `mob_status/s_latest` と `mob_status/f_latest` を取得し、`ifrit-kills.json` の `last_kill_time` が既存より新しい場合（または新規）のみ `last_kill_time` と `prev_kill_time` を更新（A ランクおよび `reporter_id` は更新しない）。`--dry-run` オプション対応。

> 旧リアルタイム WebSocket 補助スクリプト `scripts/faloop.py` は未使用のため `OLD/scripts/faloop.py` へ退避済みです。

### 7.3 メンテナンス・障害復旧・更新通知の自動化（実装済み）

管理者の手作業（Firestore への直接編集）に依存せず、管理から外れても破綻しないことを目的とした「1 + 1 + 1」構成です。新規サービス（Realtime Database 等）は導入せず、既存の **GitHub Actions + Firestore + GitHub Pages** のみで完結させます。

1. **部品A：メンテ予定・障害復旧の取得（Lodestone 公式 RSS `news.xml` → Firestore）**
   - **スクリプト / ワークフロー**: `scripts/sync-lodestone-maint.js` / `.github/workflows/lodestone-maint.yml`
   - **取得頻度**: 毎日 19:00 JST（UTC 10:00）に 1 日 1 回チェック（数時間後の突発的な超直前メンテの自動取得は対象外とし、必要時は手動）。
   - **拾う文言（AND 条件）**:
     - メンテナンス：`メンテナンス` ＋（`全ワールド` / `日本データセンター` / `Gaia` / `Ifrit` / `一部エリア`）
     - 障害復旧：`復旧` ＋（`Ifrit` / `Gaia` / `日本データセンター` / `全ワールド`）※障害「発生」は追わず「復旧」のみ拾う。
   - **弾く文言（誤検知防止）**: `Lodestone` / `コンパニオン` / `モグステーション` / `オンラインストア` / `サポートセンター` / `アカウント管理` / `課金` / `決済` / `一部コンテンツ` / `[続報]` / 他 DC タグ
   - **`[続報]` の扱い**: 終了予定時刻 (`end`) の延長上書きは追わない（重要なのは実起動時刻のため）。
   - **反映ルール**:
     - メンテ・障害復旧を検知したら `shared_data/maintenance` に反映し、`appnav` のメンテナンス時間（赤点表示：開始 7 日前 ～ 終了 4 日後）に反映する。
     - 一部エリアメンテ・緊急メンテ・障害復旧については、取得できた終了（復旧）時刻を `serverUp`（起算時刻）にも設定する（当面は全モブ共通扱いで割り切り、将来的にエリア別起点を持つ拡張余地を残す）。

2. **部品B：更新通知（Push / デプロイ連動 → 静的配信）**
   - Firestore への手書き告知を廃止し、`vite.config.js` のビルド時に `__APP_VERSION__` と `version.json` を自動生成する（`public/sw.js` では `version.json` をキャッシュ対象外に設定）。
   - クライアント（`src/app.ts`）が `./version.json` を `cache: "no-store"` で確認し、バージョンが異なれば告知パネルに「新しいバージョンがあります」＋再読み込みボタンを表示する（リロードで解消）。

3. **部品C：実起動時刻の監視（メンテ中の限定レンジ → Firestore）**
   - **スクリプト / ワークフロー**: `scripts/check-server-boot.js` / `.github/workflows/boot-monitor.yml`
   - **監視対象**: 外部ステータスサイト（`is.xivup.com`）の Ifrit セルを優先取得し、失敗時は `neolobby03.ffxiv.com:54994` への TCP 接続確認へフォールバックする。
   - **監視タイミング**: `メンテ開始 + 30分` 以降、`serverUp` が未確定の間のみ 5 分おきに 1 回疎通確認する（終了予定 +24 時間経過で打ち切り）。
   - **確定ルール（5 分前起点 ＋ 10 分安定確認）**: 初回の疎通 OK を検知した時刻の **5 分前** を仮起動時刻（`bootProbe.candidateAt`）として記録し、その後 **10 分間** 落ちずに維持できたら `serverUp` として確定する。10 分以内に再び落ちた場合はリセットして再監視する。

---

## 8. 更新履歴

- **2026-12-26**: メンテナンス・障害復旧・実起動時刻・更新通知の自動化仕様（第 7.3 節：確定・未実装）を追記。

- **2026-12-20**: プロジェクト整理（未使用ファイルを `OLD/` へ退避）および `61b1bd1..294de63` の変更内容を反映。
  - `css/` → `css_v.FF7/` 移行、FF7風ウィンドウ・マテリアローディング・`silkscreen.css`・メニュードロワー・エリア窓上下自動切替・`--dock-h` 余白制御を反映。
  - 統一ツールチップ (`src/tooltip.ts`) および討伐報告モーダルの PC 専用 5 欄数字入力 (`src/modal.ts`) を追記。
  - 接続通知遅延 (`3000` → `5000ms`)、初期ロード完了待機条件の簡素化、通知音量初期値 (`80` → `40`)、可視更新フレーム予算 (`4ms`)、スクロール/ウォームアップ定数固定化、ウィンドウ重複時の `_spawnCache.start` 維持、`WINDOW` グループ内の `maxRepop` 昇順タイブレーク、`WORKER_BASE_URL` 統合、`mob.ts` / `cal.ts` の未使用項目削除、未使用定義整理・`realtimeStatusChannel` 統一・フィルタ外時限モブの通知対応・拡大鏡キャッシュ初期化・詳細カードの `getSpawnCountInfo` 共有を反映。
  - 目覚まし（アラーム）UI 削除と `mob_aliases.json` 拡充を追記。
