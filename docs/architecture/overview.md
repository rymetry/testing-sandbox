# アーキテクチャ

構成と判断の正本。

## 原則

- 層にする I/O は、費用・Secret・データの持ち主・テストのしにくさに関わるものだけにする。その種類の I/O が初めて出たときに、層（ディレクトリと、入口のモジュール 1 つ）を作る。
- I/O の手段（Durable Object binding・SQLite ストレージ・fetch クライアント・Secret）は層の外に渡さない。層の外からは入口だけを使う。
- 守り方は、TypeScript の型境界（`tsconfig.json` / `tsconfig.worker.json` によるクライアント・Worker の分離）、自動テスト（`tests/`（Vitest・e2e）/ `scripts/*.test.mjs` / `.agents/hooks/self-test.sh`）、レビューの順に選ぶ。
- フレームワーク・プラットフォームが I/O の置き場所を決めている箇所（`wrangler.jsonc` の Worker エントリポイントや Durable Object export）は例外とし、理由と一緒に「層と入口」の表に書く。
- UI 層は宣言的な React + React Router に限定し、状態管理・データ取得・UI コンポーネント集・CSS-in-JS などの追加ライブラリは入れない。テスト自動化の「的」として素直で予測可能な DOM・アクセシビリティ契約を優先する。
- テストは、アプリが使えることを守る最小限だけを置く。層ごとに守るものを 1 つに絞り、同じことを 2 つの層で重ねて検証しない。
- **入れないもの（やらないこと）**：練習用のテストスイート（教材・コース側で持つ）、追加の状態管理／データ取得／UI 部品／CSS-in-JS ライブラリ、外部データベースや秘密情報の保管。

## 構成

ブラウザ向けの React + React Router SPA（`src/`）と、Cloudflare Workers + Durable Objects（SQLite）の API バックエンド（`worker/`）を単一 Worker として配信する。`wrangler.jsonc` の `run_worker_first` により `/api/*` と `/health` のみを Worker が処理し、それ以外は SPA アセット（`index.html` フォールバック）を直接配信する。クライアントと Worker のデータ型契約は `worker/types.ts` を正本とし、`src/types.ts` が再エクスポートする。

| 役割 | 採用 | 備考 |
| --- | --- | --- |
| Runtime | Browser (ES2022) / Cloudflare Workers | 開発・ビルド・運用スクリプトは Node.js 24.8+ |
| Hosting | Cloudflare Workers | Static Assets + Worker + Durable Objects（Free プラン対応） |
| Framework | Vite 8 + React 19 + React Router v8 (`@cloudflare/vite-plugin`, `@vitejs/plugin-react`) | Declarative モードの軽量 SPA。状態管理・UI 部品ライブラリは入れない |
| Data | Cloudflare Durable Objects SQLite (`SessionDO`) | 訪問者セッション単位で分離（cookie `sid` または `X-Session-Id`、24 時間 TTL）。`/practice/collab` の共有ルームのみ `room:<roomId>` 名の `SessionDO` インスタンスで同一 TTL を共有する。テーマは `localStorage` |
| Test | Vitest 5 + `@vitest/coverage-v8`（`tests/unit/`, `tests/integration/`）/ e2e 0.26 + `@e2e-dev/web` 0.17（`tests/e2e/`、Chromium のみ）/ `node --test` (`scripts/*.test.mjs`) / `bash .agents/hooks/self-test.sh` / `@mizchi/mutator` 0.5（変異テスト、Unit のみ） | Unit は境界値や変換を間違えやすい純粋ロジックを Node 上で守る。Integration は [docs/api-spec.md](../api-spec.md) の API 契約とセッション分離を、`globalSetup` で起動した実 Worker（Vite の `createServer()` + `@cloudflare/vite-plugin`、空きポート、`persistState: false` で状態はメモリ上だけ）に HTTP 越しで守る。テストごとにランダムな `X-Session-Id` で Durable Object を分ける。設定は `vite.config.ts` と別の `vitest.config.ts`（Unit に cloudflare plugin を読ませない）。E2E はビルド済みアプリの主要な利用フローを、`e2e.config.ts` の `app.command` が起動した `npm run preview`（`127.0.0.1` の、e2e が実行ごとに選ぶ空きポート。別の作業ツリーと同時に走らせられるよう、Worker の inspector は開かない）に対して守る。`agent.*`・モデル・API キーは使わず、`test` / `expect` / `screen` の決定的な API だけで書く。テストごとに新しいブラウザコンテキスト（= 新しい `sid`）になるので後始末は要らない。変異テストは `npx mutator --since origin/main` を手元で実行する追加検証で、CI では実行しない。`mutator.config.ts` が `src/`・`worker/` を変異の対象にし、`vitest.mutation.config.ts` で Unit だけを実行する（Integration と E2E は別プロセスの Worker・ブラウザを通すので変異が届かない）。型検査は `npm run typecheck`、デプロイ束確認は `wrangler deploy --dry-run` |

### 層と入口

| 層 | ディレクトリ | 入口 | 守るもの | 例外(理由) |
| --- | --- | --- | --- | --- |
| UI・画面 | `index.html`, `src/App.tsx`, `src/auth.tsx`, `src/shell/`, `src/pages/`（配下に `forms/`・`controls/`・`overlays/`・`tables/`・`auth/`・`practice/`）, `src/ui/`（共通部品: `DatePicker`・`ToastPortal`・`Tooltip`・`PageLayout`・`format`）, `src/styles/`（`tokens`・`base`・`layout`・`components`）, `src/nav.ts`, `public/`（そのまま配信する静的ファイル。OGP 画像など） | `src/main.tsx` | [docs/ui-spec.md](../ui-spec.md) に定義した `role`・アクセシブル名・`data-testid`・共通シェル（`src/shell/`・`src/auth.tsx`・`index.html`）非汚染 | `src/pages/UnnamedPage.tsx` は練習用に意図的にアクセシブル名を省く。純粋データ定義の `src/nav.ts`（他モジュール値 import・JSX・非 erasable 構文を持たない）、共通シェル（`src/shell/` 配下・`src/auth.tsx`・`index.html`）、および `src/styles/tokens.css` は契約検証のため `scripts/ui-contract.test.mjs` から直接参照する |
| クライアント API 通信 | `src/api.ts` | `src/api.ts` | `/api/*` 呼び出し、エラーハンドリング、セッション cookie 送受信 | なし |
| 共有型契約 | `worker/types.ts`, `src/types.ts` | `worker/types.ts` | クライアント・Worker 間の DTO 整合 | なし |
| Worker HTTP API | `worker/index.ts`, `worker/api/`（`todos`・`auth`・`billing`・`contacts`・`board`・`forms`・`files`・`metrics`・`practice` と共通 `http.ts`）、`worker/pdf.ts` | `worker/index.ts` | セッション識別（cookie / `X-Session-Id`）、ルーティング、`Cache-Control: no-store`、請求書 PDF の生成 | `wrangler.jsonc` の `main` が `worker/index.ts` を直接指定するため、`SessionDO` クラスもここから再エクスポートする |
| セッション永続化 | `worker/session-do.ts`, `worker/seed.ts` | `worker/session-do.ts` | セッション単位の SQLite スキーマ・シード・24 時間自動削除 | Durable Object の `storage.sql` は `SessionDO` クラス内に閉じる |
| 外部メール配信 | `worker/email/` | `worker/email/index.ts` | `env.EMAIL_API_URL` への認証コード POST 送信（SSRF 防止のため送信先をサーバー環境変数に固定） | なし |
| CI・ガバナンス | `scripts/`, `.agents/hooks/`, `.github/scripts/`, `.github/workflows/` | `scripts/dependabot-policy.mjs`, `.agents/hooks/`, `.github/scripts/sync-skills.sh` | Dependabot 自動マージ判定（許可した開発依存 1 件、または `.github/dependabot.yml` と同じ同時更新の組 1 つ）、UI 契約・WCAG コントラスト検証、force push 防止、`e2e` CLI のテレメトリ抑止漏れ防止、コンフリクトマーカー検出、パッケージ同梱スキルの差分・新規追加検知 | なし |

**守り方**：
- `npm run typecheck` が `tsconfig.json`（ブラウザ DOM 型・`react-jsx`・`erasableSyntaxOnly`）と `tsconfig.worker.json`（Workers 型）を独立して検証し（テストは `tsconfig.test.json`（DOM 型）で、Worker のコードを import する Unit テストだけは `tests/unit/worker/` に置いて `tsconfig.worker.json` で検証する）、クライアントから Workers 専用 API への依存、Worker への React 混入、および Node.js Type Stripping 非対応構文の混入を防ぐ。
- `bash .github/scripts/sync-skills.sh --check`、`node --test scripts/sync-skills.test.mjs`、`node --test scripts/dependabot-policy.test.mjs`、`node --test scripts/ui-contract.test.mjs`、`bash .agents/hooks/self-test.sh` を PR CI（`.github/workflows/pr-ci.yml`）で毎回実行する。`sync-skills.sh --check` が `.agents/skills/e2e/`（`LICENSE`・`NOTICE` 含む）と `.agents/skills/mutator/`・`.agents/skills/mutation-test-loop/`（`LICENSE` 含む）、および `.claude/skills/` の同名のシンボリックリンクが、導入済みの `e2e`・`@mizchi/mutator` パッケージ同梱のスキルと完全一致することを検証し、差分や一覧外の同梱スキルがあれば必須チェック `typecheck-build` で止める。`scripts/ui-contract.test.mjs` が `MAIN_LINKS` 順序・ラベル・パス、全ナビゲーションリンク間の部分一致衝突、共通シェル（`src/shell/` 再帰走査＋`src/auth.tsx`＋`index.html`）への禁止ロール・外部 UI 部品・生 HTML 注入の非混入、`src/styles/tokens.css` の WCAG AA / 1.4.11 コントラスト比・トークン網羅性・Dark 2 ブロック整合性を自動で守る。
- `npm run test:coverage`（Vitest）を PR CI で毎回実行し、カバレッジ（V8、閾値なし）の表をジョブのサマリーに出す。`test:coverage` は Unit をカバレッジ付きで実行し、続けて Integration をカバレッジなしで実行するので、数字に入るのは Unit が実行したコードだけ。Worker の API ハンドラや画面は Unit の対象外なので、全体の割合は低く出る。
- `npm run test:e2e`（e2e）を PR CI の別ジョブ `e2e` で毎回実行し、失敗したら `.e2e/` を artifact に残す。ブランチ保護の必須チェックは `typecheck-build` だけだが、Dependabot の自動マージは PR CI 全体の成功で起動するので、`e2e` が落ちた PR は自動ではマージされない。
- 静的ガードでは捕まえられない箇所（`src/shell/`・`src/auth.tsx` 外に置かれた共通ラッパー部品、DOM 参照経由の間接的な属性操作、実 CSS で `CONTRAST_PAIRS` 未登録の既存トークン同士を組み合わせた新規前景/背景ペアと `CONTRAST_PAIRS` 追記漏れ、`src/styles/tokens.css` 外の直書き色、`opacity` 合成、各ページの [docs/ui-spec.md](../ui-spec.md) 個別契約、`src/pages/UnnamedPage.tsx` の無名仕様維持、`src/` から `worker/api/` 等への直接参照）は、レビューでの [docs/ui-spec.md](../ui-spec.md) との照合で守る。

## 後で決めること

- `mobile/` に予定している Expo 版アプリを追加する際のディレクトリ境界・API クライアント共有方針。

## 判断の記録

- 2026-11-27(repo-template 取り込み): 現行の Vite 8 + Vanilla TS SPA、Cloudflare Workers + Durable Objects (SQLite)、共有型 `worker/types.ts`、およびアプリ本体に E2E テストを置かず `scripts/*.test.mjs` (`node --test`) と `.agents/hooks/self-test.sh` で検証する構成を正本として記録。退けた案: フロントエンドフレームワーク導入、Vitest / `@mizchi/mutator` 導入（アプリを小さく保ちテスト対象の契約に集中する方針と合わないため不採用）。（※フロントエンドフレームワーク不採用の部分は 2026-11-28 の判断で、Vitest 不採用とアプリ本体に E2E テストを置かない部分は 2026-11-29 の判断で、`@mizchi/mutator` 不採用の部分は 2026-12-21 の判断で置き換え）
- 2026-11-28(Issue #25): 保守性（手動 `esc()` による XSS リスクと手動クリーンアップの解消）および実務に近い React アプリとしての練習価値のため、`src/` を React 19 + React Router v7（Declarative モード）へ移行し、共通シェルを `src/shell/` に分離して `scripts/ui-contract.test.mjs` をディレクトリ走査＋JSX AST 解析へ拡張する。退けた案: Vanilla TS 維持（上記課題が解消しない）、Preact / TanStack Router / SSR フレームワーク導入（現実味・固定ルート規模・Worker 構成との整合性から不採用）。
- 2026-11-29(Issue #44): 外部スイートの「的」が壊れると利用者が練習できなくなるのに、画面や API が動くことを守る自動テストがなかったため、方針を「練習用のスイートは置かない。アプリが使えることを守る最小限のテストだけを置く」に改める。層ごとに守るものを 1 つに絞る（Unit = 純粋ロジック、Integration = README の API 契約とセッション分離、E2E = ビルド済みアプリの主要な利用フロー）。Unit は Vitest 5.1.2 + `@vitest/coverage-v8` 5.1.2 で、カバレッジは Unit のみ・閾値なし。`scripts/*.test.mjs` は `node --test` のまま移さない。退けた案: `@cloudflare/vitest-pool-workers`（peer が `vitest ^4.1.0` で、Vitest を 1 メジャー古く固定することになる）、React コンポーネントの統合テスト（jsdom + Testing Library。依存が増え、`src/auth.tsx` のモジュール変数のリセットも要る。画面の結線は E2E で守る）。
- 2026-11-29(Issue #46): E2E は e2e 0.25.0 + `@e2e-dev/web` 0.17.0 で、ロケーター（README の role と英語のアクセシブル名、補助に `data-testid`）とアサーションの自動リトライだけを使う。e2e の CLI は匿名の利用状況を既定で外部（PostHog）へ送るため、`npm run test:e2e` で `E2E_TELEMETRY_DISABLED=1` を付けて止める。`npx e2e init` はエージェント向けの設定や `.gitignore` を書き換えるので使わず、`e2e.config.ts` を手で書く。
- 2026-11-29(Issue #48): テスト依存（`vitest`・`@vitest/coverage-v8`・`e2e`・`@e2e-dev/web`）を Dependabot 自動マージの対象に加える。peer でつながるため（`vitest` と `@vitest/coverage-v8` は互いを完全一致の peer で要求し、`@e2e-dev/web` は `e2e` が完全一致で入れる `@e2e-dev/core` を範囲指定の peer で要求する）、`vitest` + `@vitest/coverage-v8` と `e2e` + `@e2e-dev/web` を同時更新の組とし、1 本の PR で上げてよいのは 1 件か 1 つの組に限る。ロックの変更は更新したメンバーから辿れる範囲に限る。変えられないのは、ほかの直接依存そのもののエントリーと、そこからしか辿れないパッケージで、ほかの直接依存と共有する推移的パッケージは置き換えられる。現在のロックでは、2 つの組が `chai` など 7 件（`@vitest/*` は含まない。`e2e` だけの PR でも 7 件すべてに届く）を、`vitest` の組が `vite` と `fdir`・`picomatch`・`source-map-js`・`tinyglobby` を、`e2e` が `vite` と `picocolors` を、両方の組が `wrangler`・`@cloudflare/vite-plugin` と `@jridgewell/resolve-uri`・`@jridgewell/sourcemap-codec` を共有する。ほかの直接依存について検査するのは完全一致のピンと必須依存の有無だけで、範囲指定を満たすかは検査しない。既存のグラフツール（`wrangler` と `@cloudflare/vite-plugin` など）と同じ扱いとして受け入れる。0.x の許可は 0.x のままマイナー更新が続く `e2e` と `@e2e-dev/web` だけとし、破壊的変更の検知は `e2e` ジョブに頼る。
- 2026-12-09(Issue #65): `/practice/email` から外部メール受信サービス（`defineService`）へ認証コードを送信する HTTP I/O が加わったため、SSRF 防止のため送信先をサーバー環境変数 `env.EMAIL_API_URL` のみに固定した外部メール配信層（`worker/email/`、入口 `worker/email/index.ts`、`redirect: "manual"` で最初の応答が 2xx のときのみ成功判定）を新設する。起動時に `EMAIL_API_URL` を明示した場合は、`vite dev` では空の `.dev.vars` を持つ一時 `userConfigPath` と `config` 関数でローカル `.dev.vars` より起動指定を優先し、`vite preview` では共有の `dist/worker/.dev.vars` を触らず起動ごとに独立した一時 `root` と `wrangler.json` を生成して `EMAIL_API_URL` のみを `workerd` へ渡すとともに `persistState` を元の `.wrangler/state` に固定して Durable Objects の永続化を維持する。通常ビルド・開発での `CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH` はそのまま尊重し、親プロセスの他環境変数を渡さず本番ビルド成果物（`dist/worker/wrangler.json`）にも焼き込まない。結合テストのみ `configPath` を `wrangler.jsonc` に固定し、一時 `root` と空の `.dev.vars` で `.env.local` やローカル設定から隔離する。
- 2026-12-09(Issue #66): `/practice/collab` の複数セッション間チャット・承認ハンドオフ状態は、新規の Durable Object クラス（マイグレーション）を増やさず既存の `SessionDO` に `room:<roomId>` 名のインスタンス（`sid` の文字種と衝突しない接頭辞）として保持し、24 時間 TTL アラームを共有する。
- 2026-12-17: `e2e` パッケージ同梱の公式スキルを `.github/scripts/sync-skills.sh` で `.agents/skills/e2e/`（Apache-2.0 の `LICENSE`・`NOTICE` 含む）と `.claude/skills/e2e` リンクへ写し、PR CI の `typecheck-build` で `--check` と `scripts/sync-skills.test.mjs` を毎回実行してスキル差分や一覧外スキルの混入を検知して止める。モデル未設定・決定論的 API のみ（`agent.*`・`e2e mcp`・`e2e explore` は不使用）・最小限テスト方針・動作確認は `verify-testing-sandbox` を使う規約は `AGENTS.md` の上位制約として維持し、テレメトリ抑止は `npm run test:e2e` / `npm run test:e2e:run` と `.agents/hooks/pre-tool-use-policy.sh` の直接実行ガードで担保する。`tests/e2e/` と `e2e.config.ts` は公式スキルの構造（1 ファイル 1 `describe`、1 テスト 1 振る舞い、末尾アサーション、`credentials`）へ揃える。退けた案: `e2e` スキルを自前でフォーク保守する案（0.x 更新と乖離しやすいため）、`e2e mcp` で `verify-testing-sandbox` を置き換える案（Cloudflare Durable Objects の `.wrangler/state` 隔離と `vite dev` 証拠採取が失われるため）、PR ブランチへ自動 push でスキル同期する案（未検証の Dependabot ブランチに書き込み権限を与えない運用方針に反するため）。
- 2026-12-21(repo-template の再取り込み): Unit テストが入った後は、最小限のテストが誤りを検出できることを確かめる手段が要るため、`@mizchi/mutator` 0.5.9 を開発依存に加え、同梱スキル `mutator`・`mutation-test-loop` を `sync-skills.sh` で写す（2026-11-27 の不採用を置き換え）。変異テストは `npx mutator --since origin/main` を手元で実行する追加検証とし、PR CI では実行せず、スコアの閾値も設けない（画面と API ハンドラは E2E・Integration で守る方針で Unit の対象外なので、全体のスコアは低く出る）。Vitest の設定は `vitest.mutation.config.ts` に分け、Unit だけを実行する（mutator はプロジェクトを選べず、Integration は実 Worker を別プロセスで起動するので変異が届かない）。変異の型検査は切る（mutator が使える tsconfig は 1 つで、`src/`（DOM 型）と `worker/`（Workers 型）を 1 つでは検査できず、プログラムにないファイルの変異で異常終了する）。Dependabot の自動マージ対象には入れず、更新は手動レビューとする。退けた案: `sync-skills.sh` をパッケージごとに分ける案（境界の検査が二重になる）、PR ブランチ上で写しを自動で直す案（2026-12-17 の判断と同じ理由）。
