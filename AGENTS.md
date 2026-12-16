# Agent Context

テストを練習するためのサンドボックスアプリ（Todo・UI 部品集）。フロントエンドは Vite 8 + React 19 + React Router v8 の SPA（`src/`）、バックエンドは Cloudflare Workers + Durable Objects SQLite（`worker/`）で構成され、訪問者ごとにセッションが分離される。練習用のテストスイートは置かず、アプリが使えることを守る最小限のテストだけを置く方針。

## コマンド

- Dev server: `npm run dev`（`http://localhost:3000`、Vite と Cloudflare Worker が同時に起動）
- Typecheck: `npm run typecheck`（`src/`・`worker/`・`tests/` を型チェック）
- Build: `npm run build`（クライアントと Worker を `dist/` にビルド）
- Tests: `npm test`（Vitest、`tests/unit/`・`tests/integration/`）。カバレッジ（Unit のみ）の表も出すときは `npm run test:coverage`
- E2E tests: `npm run test:e2e`（ビルドして `npm run preview` を e2e が選んだ空きポートで起動し、`tests/e2e/` を Chromium で実行。別の作業ツリーとは同時に実行できるが、同じ作業ツリーでの同時実行は `dist/`・`.wrangler/state`・`.e2e/` を取り合うので不可）。ビルド済み成果物に対して単体テストやデバッグオプションを回すときは `npm run test:e2e:run -- tests/e2e/<file>.e2e.ts:<line> --action-timeout 5000 --retries 0` を使う
- Policy tests: `node --test scripts/dependabot-policy.test.mjs`
- UI contract tests: `node --test scripts/ui-contract.test.mjs`
- Skill sync tests: `node --test scripts/sync-skills.test.mjs`
- Hook self-test: `bash .agents/hooks/self-test.sh`
- Skill sync check: `bash .github/scripts/sync-skills.sh --check`（パッケージ同梱の `e2e` スキルを写し直すときは `--check` を外して実行）

## ルール

### 文章

- ドキュメント、コメント、コミットメッセージ、PR、返答は日本語で書く。識別子、ブランチ名、テスト名は英語にする。コマンドやツールが出したエラーメッセージとログを引用するときは、訳さず原文のまま示す。
- 冗長にしない。人が読みやすく、AI が判断に迷わない粒度にとどめる。
- 検証結果には確認できた根拠を添える。未確認の点は未確認と明記する。

### コーディング

- 既存の部品、標準機能、導入済みの依存を優先し、追加するコードは必要最小限にする。
- リポジトリ内に同じ使い方の前例がないライブラリや外部 API を使うときは、記憶で書かず、導入済みのバージョンの型定義、ドキュメント、実装で使い方を確かめる。
- 自分の変更で不要になったコード(置き換えた旧実装と互換レイヤーを含む)は、公開 API・保存済みデータの形式・外部連携の契約のようにリポジトリの外に依存がありうるものを除いて消し、残したものは理由を報告に書く。
- 仕様や依頼で扱いが決まっていない失敗を、空の catch、既定値への差し替え、フォールバックで握りつぶさず、呼び出し元へ伝える。
- コード内の名前は内容や役割で付け、自分たちの製品名・人名・チケット番号は入れない(連携先のサービスやライブラリの名前は、それが役割を表すなら使ってよい)。
- コメントには、コードから読み取れない理由だけを簡潔に書く。Issue 番号や変更の経緯は書かない(コミットと PR に書く)。
- テストコードを書く・直す・レビューする前に、[`writing-unit-tests` スキル](.agents/skills/writing-unit-tests/SKILL.md)を読む。
- E2E テスト（`tests/e2e/`）を書く・直す・実行する前に、[`e2e` スキル](.agents/skills/e2e/SKILL.md)も読む。ただしこのリポジトリではモデル未設定の決定論的 API だけを使い（`agent.*`・`e2e mcp`・`e2e explore` は使わない）、テスト範囲は最小限にとどめ、単体実行は `npm run test:e2e:run -- ...` を使う（`npx e2e` などを直接実行するときも `E2E_TELEMETRY_DISABLED=1` が必須で、欠落時は PreToolUse hook が止める）。

### 作業の進め方

- `main` へ直接 push しない。変更は PR 経由で反映する。コミットの書き方は [CONTRIBUTING.md](CONTRIBUTING.md) に従う。
- 実行・ビルド・型検査の対象になるものを変えたら、完了を報告する前にテスト・lint・型検査を実行し、結果を示す。
- 既存のテストの仕組みで再現できる不具合を直すときは、修正を入れる前に回帰テストを足し、修正前に失敗して修正後に通ることを実行して確かめる。
- テスト・lint・型検査を通すためだけに、実装でテストの入力値を特別扱いする、テストをスキップする、期待値やアサーションを弱める、lint や型検査を無効化する、バリデーションやセキュリティを緩める、といった変更をしない。通せなかったものと、変更前から通っていないものは、通っていないと報告する。

### 安全

- Secrets やローカル環境固有の状態をコミットしない。`.dev.vars` や `.env` などの実ファイルは読まず、設定名は [worker/env.d.ts](worker/env.d.ts) で確認する。
- コンフリクトマーカーを残したまま作業を終えない。

### このサイト固有のルール

- 構成の正本は [docs/architecture/overview.md](docs/architecture/overview.md)。最初の土台を作る前、新しい種類の I/O(DB・外部 API・LLM など)を足す前、構造を変える前に読む。overview.md の層と入口に反しないと実装できないときは、勝手に変えずに相談する。
- 完了を報告する前の検証では、`npm run typecheck`、`npm run build`、`npm run test:coverage`、`npm run test:e2e`、`bash .github/scripts/sync-skills.sh --check` と、変更に関係する Policy tests・UI contract tests・Skill sync tests・Hook self-test を実行する。
- サイトの動作は `verify-testing-sandbox` スキルで確かめる（`e2e mcp` は使わない）。スキルの手順が古くなっていたら、あわせて直す。
- アプリ UI のロケータ対象文言（見出し、ボタン、ラベル、ステータスなど）は英語にする。
- サイトの変更でアクセシビリティを損なわない（下の契約にある `src/pages/UnnamedPage.tsx` を除く）。
- このアプリは外部の E2E / UI テスト自動化スイートの「的」として使われる。次の契約を意図なく壊さない。
  - [docs/ui-spec.md](docs/ui-spec.md) に定義された各画面の `role`、英語のアクセシブル名、`data-testid`、振る舞い、および [docs/api-spec.md](docs/api-spec.md) の API 契約を維持する。
  - サイドバーの `MAIN_LINKS`（Home / Todos / Billing / Slow page / Ambiguous page）の項目・順序・ラベルを維持する。新規リンク追加時も既存リンク名と部分一致衝突しない名称にする。
  - 共通シェル（サイドバー・トップバー・フッター）内に `status` / `region` / `dialog` ロールを置かない（ページ内の該当ロールをスコープ無しで指せる契約を守る）。
  - `src/pages/UnnamedPage.tsx` は意図的にアクセシブル名を欠落させた練習ページであり、アクセシビリティ改善と称して修正しない。

## 構成

- スキルの正本は `.agents/skills/`、hook の正本は `.agents/hooks/` に置く。
- 各エージェントの設定は [README.md](README.md#ai-エージェントの設定) を参照する。
