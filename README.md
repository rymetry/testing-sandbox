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

ローカルのデータは `.cloudflare/state` に保存します（以前の `.wrangler/state` は引き継ぎません）。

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
| `npm run deploy` | ビルドして Cloudflare Workers にデプロイ（初回のみ `cf` の設定とログインが必要。手順は [docs/operations.md](docs/operations.md)） |

### メールの送信先（`EMAIL_API_URL`）

`/practice/email` の送信先は、ローカルで起動するときに `EMAIL_API_URL` で指定します。次の順に探し、どこにもなければ送信は無効です。

1. 起動時の環境変数（空にすると、ファイルの値も使わず送信を無効にする）
2. `.dev.vars.<mode>`、このファイルがなければ `.dev.vars`
3. `.env.<mode>.local`、`.env.<mode>`、`.env.local`、`.env`（2 のファイルが 1 つでもあれば、送信先には使わない）

`<mode>` は、`npm run dev` では起動時の mode（既定は `development`）、`npm run preview` ではビルド時の mode（既定は `production`）です。ファイルの値は、どちらも起動時に読みます（起動中の変更は、`npm run dev` だけが反映します）。これらのファイルは Git の対象外です。

- `.env` 系のファイルを送信先に使わせたくないときは、空の `.dev.vars` を置きます。`CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` は効きません。
- `.env` 系のファイルに書いた `${変数}` は、起動元に同じ名前の環境変数があると、その値に置き換わります。送信先を固定するときは、URL を直接書きます。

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

## main への直接 push を防ぐ

Git の `pre-push` hook が、`main` への直接 push を止めます。人とエージェントのどちらが push しても動きます。clone ごとに 1 回導入してください。

```bash
bash .github/scripts/install-pre-push.sh
```

`pre-push: 有効` と、対象のリポジトリのパスが表示されれば導入できています。後から確かめるときは `--check` を付けます。

- 正本は [`.agents/hooks/pre-push`](.agents/hooks/pre-push) です。Git の hooks ディレクトリへコピーするので、同じ clone のどのブランチと worktree でも動きます（worktree ごとに `core.hooksPath` を変えている場合を除く）。
- 更新先に `main` があれば、通常の更新・強制更新・削除のどれでも、その送信先への push 全体を止めます（`pushurl` が複数あれば、送信先ごとに判定します）。`remote.<name>.mirror` が有効なリモートへの push も止めます。
- 導入と確認の対象は、現在のディレクトリがあるリポジトリです。そのリポジトリの `.github/scripts/` にあるスクリプトで実行してください。ほかの場所にあるスクリプトでは導入しません。`GIT_DIR`・`GIT_WORK_TREE`・`GIT_COMMON_DIR` が残るシェルでは、Git が別のリポジトリの hook を使うことがあります。`unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR` を実行してから、`git rev-parse --git-path hooks/pre-push` で参照先を確かめてください。
- 正本を更新したときは、`git rev-parse --git-path hooks/pre-push` が示す以前のコピーを退避してから、もう一度導入します。

次の push は止められないので、GitHub のブランチ保護も併用します。

- `git push --no-verify`、`git send-pack`、実行時に `core.hooksPath` を変えた push（Git がこの hook を呼びません）
- 明示的な `git push --mirror` による、リモートにしかない `main` の削除（Git が hook に知らせないことがあります）
- 導入していない clone からの push

### 既存の hook と競合したとき

既存の `pre-push` や `core.hooksPath` は上書きせず、理由を表示して終了コード 1 を返します。次の手順で、手動で導入してください。

1. `git config --show-origin --get core.hooksPath` で設定元を確かめます。未設定なら、配置先は `git rev-parse --git-path hooks/pre-push` で分かります。
2. 配置先をこのリポジトリだけが使い、`pre-push` もなければ、正本を `pre-push` としてコピーし、実行権限を付けます。
3. 既存の `pre-push` がある場合や、配置先をほかのリポジトリと共有する場合は、repo-template の[統合の例](https://github.com/rymetry/repo-template/blob/main/README.md#統合の例)に沿って、両方の処理に同じ引数（`"$@"`）と標準入力の全行を渡します。実行権限のある既存の hook は、名前と場所を変えません。共有する場所に正本を直接置くと、ほかのリポジトリの `main` への push も止まります。
4. `core.hooksPath` の指定先に置いた hook や、統合した hook は、`--check` では未導入と表示されます。テスト用のリモートで、既存の処理が動くことと、`main` への更新が拒否されることを確かめてください。共有する場所なら、ほかのリポジトリの push が変わらないことも確かめます。

## AI エージェントの設定

ルール・スキル・hook の正本を 1 か所に置き、各エージェントの設定はそれを参照します。

| | ルール | スキル | hook |
| --- | --- | --- | --- |
| **正本** | `AGENTS.md` | `.agents/skills/` | `.agents/hooks/` |
| **Claude Code** | `CLAUDE.md` が `AGENTS.md` を取り込む | `.claude/skills/` の相対シンボリックリンク | `.claude/settings.json` |
| **Codex** | `AGENTS.md` を直接読む | `.agents/skills/` を直接読む | `.codex/hooks.json` |
| **Antigravity** | `AGENTS.md` を直接読む | `.agents/skills/` を直接読む | `.agents/hooks.json` |

- コマンド実行前の hook は、`E2E_TELEMETRY_DISABLED=1` か `DO_NOT_TRACK=1` を付けずに `e2e`・`e2e-web` を直接起動するコマンドを止めます。`bash -c 'npx e2e run'` のように、引用符で囲んで別のシェルに渡したコマンドは調べません。判定には `jq` が必要で、`jq` がない環境では止めずに通します。
- 終了時の hook（`stop-verify.sh`）は、セッションの作業フォルダーがあるリポジトリ（ワークツリーならそのワークツリー）を対象に、未追跡ファイルとステージも含めてコンフリクトマーカーを探し、残っていれば終了を 1 回止めます。次の終了時は警告だけを表示します。作業フォルダーと、再度の終了かどうかの判定に `jq` を使います。`jq` がない環境では、hook の起動場所を検査し、終了のたびに警告だけを表示します。Claude Code と Codex で動き、Antigravity には配線していません。
- スキルを足すときは `.agents/skills/<名前>/SKILL.md` を作り、`.claude/skills/<名前>` に `../../.agents/skills/<名前>` への相対シンボリックリンクを張ります。
- パッケージ同梱のスキル（`e2e` の `e2e`、`@mizchi/mutator` の `mutator`・`mutation-test-loop`）は `bash .github/scripts/sync-skills.sh` で `.agents/skills/<名前>/` と `.claude/skills/<名前>` に写し、`bash .github/scripts/sync-skills.sh --check` で差分がないことを確かめます。

## ライセンス

[MIT](LICENSE)
