# testing-sandbox

テストを練習するためのサンドボックスアプリ（Todo・UI 部品集）です。UI テスト、API テスト、エージェント型の E2E テストなど、フレームワークを問わず「的」として使えます（Playwright、Cypress、[e2e.com](https://e2e.com/docs)、Maestro など）。

- **訪問者ごとにセッションが分離**されます。自分の todo・ログイン状態・プランは他の人と混ざらず、`POST /api/reset` も自分のセッションだけを初期化します。
- マークアップは**セマンティック優先**（どのツールでも `getByRole` / `getByLabel` が効く）で、主要な要素には `data-testid` も付けています。
- 特定のテスト課題を練習するためだけのページがあります。描画が遅いページ、同じ名前のボタンが 2 つあるページに加え、iframe / Shadow DOM・動的状態・ネットワーク／リトライ・時刻／タイマー・外部メール連携・共有ルームを扱う練習ページがあります。
- Bondar Academy の playground にあるような **UI 部品のページ**（フォーム、datepicker、ダイアログ、ポップオーバー、トースト、ツールチップ、編集できる表、ツリー、ドラッグ＆ドロップ、グラフ、登録とパスワード再設定、ファイルのダウンロードとアップロード）があります。playground と違い、すべての部品に正しいアクセシビリティ名が付いていて、状態を持つ部品は同じデータを API からも読めます。名前の無い部品だけを集めたページが 1 つだけあります。
- このリポジトリに練習用のテストスイートは置きません。置くのは、アプリが使えることを守る最小限のテストだけです。練習用のテストは、アプリを使う教材やコースがそれぞれの側で持ちます。

- **公開 URL:** https://testing-sandbox.rymetry.workers.dev
- **デモアカウント:** **alice / password123**（意図的に公開しています。このアプリには秘密にすべきものがありません）

## 起動する

Node.js 24.8 以上が必要です。

```bash
npm install
npm run dev        # http://localhost:3000（Vite と Cloudflare Worker がどちらもローカルで動く）
```

その他のスクリプト:

| スクリプト | 内容 |
| --- | --- |
| `npm run build` | クライアントと Worker を Build Output（`.cloudflare/output/v1/`）にビルド |
| `npm run preview` | 本番ビルドをローカルの 3000 番で配信 |
| `npm run typecheck` | `src/`（ブラウザ）、`worker/`（Workers ランタイム）、`tests/` を型チェック |
| `npm test` | Vitest のテスト（`tests/unit/`、`tests/integration/`）を実行 |
| `npm run test:coverage` | Unit をカバレッジ付き（`coverage/`）、続けて Integration を実行 |
| `npm run test:e2e` | ビルド成果物を空きポート（`127.0.0.1`）で配信し、`tests/e2e/` を Chromium で実行（初回は `npx e2e-web install chromium` が必要。結果は `.e2e/`） |
| `npm run test:e2e:run` | ビルド済みの成果物に対してテレメトリ抑止付きで `e2e run` を実行（単体テスト・デバッグ用。引数は `--` の後ろに渡す） |
| `npx mutator --since origin/main` | `main` との差分（変えたコードと、変えた Unit テストのファイルが届くコード）に変異を入れ、Unit（`tests/unit/`）が検出するかを確認（結果は標準出力。キャッシュは `.mutator/`） |
| `npm run deploy` | ビルドして Cloudflare Workers にデプロイ（初回のみ `CF_SEND_TELEMETRY=false npx cf auth login` が必要。詳細は [docs/operations.md](docs/operations.md)） |

### メールの送信先（`EMAIL_API_URL`）

`/practice/email` の送信先は、ローカルで起動するときに `EMAIL_API_URL` で指定します。次の順に探し、どこにもなければ送信は無効です。

1. 起動時の環境変数（空にすると、ファイルの値も使わず送信を無効にする）
2. `.dev.vars.<mode>`、このファイルがなければ `.dev.vars`
3. `.env.<mode>.local`、`.env.<mode>`、`.env.local`、`.env`（2 のファイルが 1 つでもあれば読まない）

`<mode>` は、`npm run dev` では起動時の mode（既定は `development`）、`npm run preview` ではビルド時の mode（既定は `production`）です。ファイルの値は、どちらも起動時に読みます。これらのファイルは Git の対象外です。

## テストスイートから使う

- テストの向き先は `http://localhost:3000`（`npm run dev`）か公開 URL にします。
- 各テストは `POST /api/reset` で初期状態に戻すか、`POST /api/session` で新しいセッションを開きます。
- 新しいブラウザコンテキストは自動的に新しいセッションになるため、後片付けは不要です。
- ロケータは `getByRole` / `getByLabel` を優先し、必要なら `data-testid` にフォールバックしてください。
- 画面のテスト契約は [docs/ui-spec.md](docs/ui-spec.md)、API・セッション仕様は [docs/api-spec.md](docs/api-spec.md) を参照してください。

## 用意されている画面・機能

サイドバーの 8 グループに分かれた画面と練習ページを用意しています。各画面の `role`・英語アクセシブル名・`data-testid`・振る舞い（補助ルート・404 含む）は [docs/ui-spec.md](docs/ui-spec.md)、API は [docs/api-spec.md](docs/api-spec.md) を参照してください。

| グループ | 代表ルート | 概要 |
| --- | --- | --- |
| Main | `/`, `/todos`, `/settings/billing`, `/slow`, `/ambiguous` | 入口ページ、Todo、要ログイン課金、2 秒遅延描画、同名ボタン |
| Forms | `/forms/layouts`, `/forms/datepicker` | 5 種のフォームレイアウトと検証・保存、日付選択 |
| Controls | `/controls/tabs`, `/controls/inputs` | タブ・アコーディオン、Combobox・スイッチ・スライダー |
| Overlays | `/overlays/*`（6 画面） | モーダル、窓、Popover、トースト、ツールチップ、標準ダイアログ・別タブ |
| Data | `/tables/smart-table`, `/tables/tree-grid`, `/board`, `/charts` | CRUD 表、階層ツリー、ドラッグ＆ドロップボード、SVG グラフ |
| Auth | `/login`（トップバー）, `/auth/*` | サインイン、セッション内アカウント登録、パスワード再設定 |
| Files | `/files` | 請求書 PDF（要ログイン）・連絡先 CSV ダウンロード、アップロード |
| Practice | `/practice/frames`, `/practice/dynamic`, `/practice/network`, `/practice/clock`, `/practice/email`, `/practice/collab`, `/unnamed` | iframe・Shadow DOM、動的状態、API モック・リトライ・遅延、時刻・タイマー、外部メール認証、複数セッション共有ルーム、無名要素 |

## ドキュメント

| ドキュメント | 内容 | 主な読者 |
| --- | --- | --- |
| [docs/ui-spec.md](docs/ui-spec.md) | 共通シェルと全 33 ルート・404 の UI テスト契約（正本） | テスト作成者・UI 開発者・AI |
| [docs/api-spec.md](docs/api-spec.md) | セッション隔離、`curl` 例、全 41 API と型（正本） | API テスト作成者・開発者・AI |
| [docs/architecture/overview.md](docs/architecture/overview.md) | 構成・原則・層と入口・3 層テスト・守り方・判断の記録（正本） | 開発者・コントリビュータ・AI |
| [docs/operations.md](docs/operations.md) | デプロイ、PR プレビュー、PR CI・Dependabot 自動マージ運用 | リポジトリ管理者・メンテナ |
| [CONTRIBUTING.md](CONTRIBUTING.md) | ブランチ・コミットメッセージ・PR の進め方 | コントリビュータ |
| [AGENTS.md](AGENTS.md) | 開発コマンド、契約保護、AI エージェント共通ルール | 開発者・AI エージェント |

## AI エージェントの設定

ルール・スキル・hook の正本を 1 か所に置き、各エージェントの設定はそれを参照します。

| | ルール | スキル | hook |
| --- | --- | --- | --- |
| **正本** | `AGENTS.md` | `.agents/skills/` | `.agents/hooks/` |
| **Claude Code** | `CLAUDE.md` が `AGENTS.md` を取り込む | `.claude/skills/` の相対シンボリックリンク | `.claude/settings.json` |
| **Codex** | `AGENTS.md` を直接読む | `.agents/skills/` を直接読む | `.codex/hooks.json` |
| **Antigravity** | `AGENTS.md` を直接読む | `.agents/skills/` を直接読む | `.agents/hooks.json` |

- コマンド実行前の hook はどのエージェントでも `jq` が必要です。`jq` がない環境では `git push` を含むコマンドの実行が停止します。
- Antigravity に配線しているのはコマンド実行前の検査のみで、コンフリクトマーカーの検出（`stop-verify.sh`）は Claude Code と Codex で動きます。
- スキルを足すときは `.agents/skills/<名前>/SKILL.md` を作り、`.claude/skills/<名前>` に `../../.agents/skills/<名前>` への相対シンボリックリンクを張ります。
- パッケージ同梱のスキル（`e2e` の `e2e`、`@mizchi/mutator` の `mutator`・`mutation-test-loop`）は `bash .github/scripts/sync-skills.sh` で `.agents/skills/<名前>/` と `.claude/skills/<名前>` に写し、`bash .github/scripts/sync-skills.sh --check` で差分がないことを確かめます。

## ライセンス

[MIT](LICENSE)
