# 運用

デプロイ、PR プレビュー、PR CI、および Dependabot 自動マージポリシーの正本です。アプリの概要やローカル起動方法は [README.md](../README.md) を参照してください。

## デプロイ

### 構成と手動デプロイ

アプリは Cloudflare Worker 1 つです。静的アセットと、Worker が処理する `/api/*` と `/health`、状態を持つ Durable Objects（SQLite 型、Workers Free プランで利用可能）で構成されています。

```bash
CF_SEND_TELEMETRY=false npx cf cli telemetry disable   # 1 回だけ（別のマシンではもう一度）
npx cf auth login                                      # 1 回だけ
npm run deploy                                         # → https://testing-sandbox.rymetry.workers.dev
```

Worker の設定は `cloudflare.config.ts` に書きます。`npm run build`（`vite build`）が成果物を Build Output（`.cloudflare/output/v1/`）に書き出し、`cf deploy --prebuilt` がそれをそのままデプロイします。Cloudflare の CLI（`cf`）は、匿名の利用状況を既定で外部へ送ります。上の `telemetry disable` を実行すると、そのマシンで同じユーザーが使う `cf` は、ほかのプロジェクトも含めて送らなくなります（`wrangler` の設定には影響しません）。送信を再開するときは `npx cf cli telemetry enable` を実行します。設定のない環境でも送らないよう、`npm run deploy`・PR CI・Workers Builds では `CF_SEND_TELEMETRY=false` も付けています。

### 自動デプロイ（Cloudflare Workers Builds）

本番デプロイは Cloudflare Workers Builds（Git 連携）で行います。`main` ブランチを連携し、ビルドコマンドに `npm run build`、デプロイコマンドに `CF_SEND_TELEMETRY=false npx cf deploy --prebuilt` を設定しておくことで、`main` への push 時に自動でビルドと本番デプロイが実行されます。GitHub Actions のデプロイ用ワークフローや、GitHub Secrets への `CLOUDFLARE_API_TOKEN` 設定は不要です。

次の場合、`cf deploy` は本番を更新せずにエラーで止まり、本番は前の版のまま残ります。

- Worker を最後に変更したのがダッシュボードで、その設定と `cloudflare.config.ts` の競合を `cf` が見つけたとき（`Aborting the upload operation because of conflicts.`）
- Worker を最後に変更したのが API だったとき（同じメッセージ）
- 段階的デプロイで、複数の版にトラフィックを分けているとき（`Deploy cancelled. The active traffic split is unchanged.`）

ビルドログにこのエラーが出たら、手元の端末で `npm run deploy` を実行します。端末では止まらずに確認（既定は No）が出るので、上書きしてよい変更なら Yes を選びます。競合の確認で No を選ぶと、`Deploy complete` と表示されますが、本番は更新されていません。

ダッシュボードでコードだけを直した場合は、`cf deploy` が止まらず、次の自動デプロイで上書きされることがあります。ダッシュボードで緊急の修正をしたら、次に `main` へマージする前に、同じ修正を Git に反映してください。

Durable Objects のクラスは `cloudflare.config.ts` の `worker.exports` で宣言しています。`exports` で一度デプロイした Worker は、以前の `migrations`（`wrangler.jsonc`）の設定ではデプロイできません。本番を前の動作に戻すときは、`cloudflare.config.ts` を残したまま、戻したい変更だけを revert します。

### PR プレビューの方針

Cloudflare Workers Builds の非本番ブランチのプレビュービルドは**無効**にしています。プレビュービルドは依存のインストールスクリプトとビルドを、デプロイ用の API トークンがある Cloudflare 側の環境で実行します。Dependabot のブランチでは自動マージの検証より前に未検証の依存コードがそこで動きますが、Workers Builds の設定では `dependabot/*` ブランチだけを対象から外せないためです。PR の変更を画面で確かめるときは、ブランチを手元に取り込んで `npm run dev` で確認します。

いまの設定のままでは、プレビューを有効にできません。`cloudflare.config.ts` の `SESSIONS` は Worker 名を指定した Durable Object binding で、プレビューでもデプロイ済みの Worker（本番）の `SessionDO` namespace を指すためです。プレビューが本番のデータにつながらないよう、`cloudflare.config.ts` はプレビュー用のビルド（`cf previews deploy`）をエラーで止めています。

再び有効にする場合は、先に Worker が `SessionDO` を `ctx.exports` 経由で呼ぶように変えて（プレビューごとに専用の namespace になります）、`cloudflare.config.ts` のエラーを外します。そのうえで、Workers Builds の「プレビューのベース」で「プレビューブランチのビルド」をオンにします（プレビューコマンド `CF_SEND_TELEMETRY=false npx cf previews deploy`）。

> 有効にする前に、Workers Builds で `dependabot/*` ブランチを除外できるようになっているか確認してください。Preview URL はデフォルトで公開アクセス可能なので、制限したい場合は Cloudflare Access で保護します。

## PR CI と Dependabot 自動マージ

### 管理者の初期設定

`main` を対象とする PR では、シークレットを使わない **PR CI** が型チェックとビルドを実行します。Dependabot PR のマージは既定で無効です。自動化を使うには、管理者が次を順に設定してください。

1. 普通の PR で `typecheck-build` が通ることを確認します。
2. `main` を対象とする **Active** な Ruleset で GitHub Actions の `typecheck-build` を必須チェックに指定し、「Require branches to be up to date before merging」をオンにします。GitHub Actions にこのルールをバイパスさせないでください。既存のレビュー要件は維持し、リポジトリでマージコミットを許可してください。
3. リポジトリ変数 `DEPENDABOT_AUTOMERGE` を `true` にします。停止する場合は削除するか、`false` にします。

### 自動マージ対象と検証方式

<!-- scripts/dependabot-policy.test.mjs の自動照合対象のため、対象一覧と 2 つの箇条書きの見出し・照合項目文面の書式を維持する -->

対象は `@cloudflare/workers-types`、`@fontsource/ibm-plex-sans`、`vite`、`@cloudflare/vite-plugin`、`typescript`、`vitest`、`@vitest/coverage-v8`、`e2e`、`@e2e-dev/web` の、完全固定した安定版のマイナー・パッチ更新です。1 本の PR で上げてよいのは 1 件だけか、同時更新の組（`vitest` + `@vitest/coverage-v8`、`e2e` + `@e2e-dev/web`）のどちらか 1 つに収まる組み合わせだけです。版はメジャー 1 以上で同一メジャー内の上げに限り、`e2e` と `@e2e-dev/web` だけは 0.x の中でのマイナー・パッチの上げも対象にします（0.x → 1.x は手動レビュー）。PR は同じリポジトリの Dependabot から開かれ、CI が通ったコミットが現在の `main` を唯一の親として持つ必要があります。

- **単一リーフパッケージ（`@cloudflare/workers-types` / `@fontsource/ibm-plex-sans`）:** ロックは対象パッケージ 1 件のバージョン・配布URL・整合性ハッシュだけを変更できます。
- **ビルドツール・コンパイラ・テストツール（`vite` / `@cloudflare/vite-plugin` / `typescript` / `vitest` / `@vitest/coverage-v8` / `e2e` / `@e2e-dev/web`）:** 更新したパッケージ（組なら更新したメンバーそれぞれ）から通常依存・オプション依存で辿れる依存グラフ内のロック変更（200 件まで）を許可し、全到達エッジの固定バージョン一致と、公開 npm の配布URL・SHA-512 整合性・インストールスクリプト有無・依存メタデータ・`bin`（`node_modules/.bin` に置くコマンド名とその実体）・対応環境（`engines` / `os` / `cpu` / `libc`）との一致を照合します。非推奨の表示（`deprecated`）は、ロックにあるときだけ公開されている値と照合します（公開後に変わる項目で、npm は既存のエントリーの値を取り直さないため）。変更されたエントリーに、判定が確かめない項目（`scripts` / `acceptDependencies` / `bundleDependencies` / `hasShrinkwrap` など）があれば拒否します。`npm ci` はロックのエントリーをパッケージの定義として使うためです。エントリーに書かれたインストール時のスクリプト（`preinstall` / `install` / `postinstall`）は実行され、ほかの項目も依存の解決や展開を変えます。`hasShrinkwrap` のように npm が正しく書くことのある項目も、それを持つ版が公開されていれば手動レビューに回ります。依存の種別（`dev` / `optional` / `devOptional` / `peer`）と表示用の項目（`license` / `funding`）は、照合せずに認めます。tarball に `binding.gyp` があると、`npm ci` はインストールスクリプトがなくても `node-gyp rebuild` を実行します。判定は tarball の中身を見ないので、公開メタデータにそれが現れない版は検出できません。インストールスクリプトは、更新前から依存グラフにある既知パッケージ（`workerd` / `esbuild` / `fsevents`）の継続更新に限り、新規追加は拒否します。

### 制約・グループ化・共有依存の扱い

- **cooldown:** `.github/dependabot.yml` の `cooldown` により、公開から 3 日未満の直接依存の版では PR を作りません（バージョン更新のみで、セキュリティ更新には効きません。推移的依存の公開日も照合しません）。
- **禁止条件と手動レビュー対象:** peer 依存だけのリンクや他の直接依存への越境（他の直接依存そのもののエントリーや、そこからしか辿れないパッケージの変更）は許可せず、スクリプト・設定の変更、組以外の複数パッケージの同時更新、メジャーや事前リリースへの直接更新は手動レビューです。
- **グループ化と peer 依存の実態:** `vitest` と e2e の組、React 系（`react` / `react-dom` / `@types/react` / `@types/react-dom`）は、peer 依存の不整合を防ぐため `.github/dependabot.yml` でグループ化しています（React 系は手動レビュー）。`vitest` と `@vitest/coverage-v8` は互いを完全一致の peer で要求し、`@e2e-dev/web` は `e2e` が完全一致で入れる `@e2e-dev/core` を範囲指定の peer（現在は `>=0.25.1 <1`）で要求します。組の片方だけの PR も判定の対象ですが、`vitest` と `@vitest/coverage-v8` は完全一致の peer で結ばれているため、片方だけ上げると `npm ci` が失敗して CI で止まります。
- **共有推移的パッケージの扱い:** 更新対象から辿れる推移的パッケージは、もう一方の組や `vite`・`cf` などほかの直接依存と共有していても置き換えられ、自動マージの対象になります（現在のロックでは、2 つの組が `chai`・`@vitest/spy` など 8 件を、`vitest` の組が `vite` と `fdir`・`picomatch`・`source-map-js`・`tinyglobby` を、`e2e` が `vite` と `picocolors` を、両方の組が `@cloudflare/vite-plugin`・`cf`・`@mizchi/mutator` と `@jridgewell/resolve-uri`・`@jridgewell/sourcemap-codec` を、`vitest` の組が `@mizchi/mutator` と `magic-string` を、`e2e` の組が `@mizchi/mutator` と `get-tsconfig`・`resolve-pkg-maps` を共有しています）。ほかの直接依存について確かめるのは完全一致のピンと必須依存の有無だけで、範囲指定を満たすかは確かめないため、テスト依存の更新で `vite` やもう一方の組の依存ツリーが変わることがあります。
- **GitHub Actions の更新:** GitHub Actions の更新は `GITHUB_TOKEN` に `workflows` 権限がないため手動レビューとし、`.github/dependabot.yml` で週次 1 本のグループ PR にまとめています。
- **判定不能時と適用タイミング:** 範囲や CI の紐づけを確認できない場合も自動マージせず、判定理由はワークフローのステップサマリーに出力します。既に `DEPENDABOT_AUTOMERGE=true` の場合、このポリシーは `main` にマージした後の対象 CI から適用されます。

### PR CI（e2e ジョブ）とブランチ保護の関係

自動マージは PR CI のワークフロー全体（`typecheck-build` と `e2e` の両ジョブ）が成功したときだけ動くため、E2E が失敗した更新は自動ではマージされず手動レビューに残ります。e2e は 0.x で、マイナー更新でも API や設定が変わることがあり、その検知は `e2e` ジョブに頼っています。さらに `typecheck-build` で `bash .github/scripts/sync-skills.sh --check` を実行するため、`e2e` パッケージ同梱のスキルに差分がある更新や一覧外のスキルが増えた更新は必須チェックで止まり、自動マージされません（手元で `bash .github/scripts/sync-skills.sh` を実行し、エージェントへの指示変更を確認してからマージします）。変異テストの `@mizchi/mutator` は自動マージの対象に入れておらず、更新は常に手動レビューです（mutator が使う推移的パッケージは、上の共有の扱いどおり、自動マージの対象であるほかの直接依存の更新で置き換わることがあります）。同梱スキル（`mutator`・`mutation-test-loop`）に差分がある更新は、同じ必須チェックで止まるので、同じ手順で写し直します。デプロイに使う `cf` も自動マージの対象に入れておらず、更新は常に手動レビューです。`@cloudflare/vite-plugin` が書き出す Build Output を `cf` がデプロイできるかは、`typecheck-build` の `cf deploy --prebuilt --dry-run` で確かめます。ブランチ保護の必須チェックは `typecheck-build` だけなので、手動でマージするときは `e2e` ジョブの結果も確かめてください。

### マージ後の本番自動デプロイ

Dependabot の PR が `main` にマージされると、`main` への push イベントを契機に Cloudflare Workers Builds が自動で本番ビルド・デプロイを実行します（追加の PAT やシークレットは不要です）。一時的な障害で失敗した場合は、Cloudflare ダッシュボードから再実行してください。`cf deploy` が競合やトラフィックの分割で止まった場合は、再実行しても同じエラーになるので、「自動デプロイ」の手順で復旧します。
