---
name: verify-testing-sandbox
description: テスト練習用サンドボックスアプリ（Todo・UI 部品集の Web UI と /api）を実際に起動し、ブラウザで利用者と同じ操作をして、動作の証拠を残す手順。画面・Worker API・スタイルの変更が本当に動くかを確かめるとき、不具合を再現するとき、スクリーンショットや動作の証拠を求められたとき、「動かして確認して」「検証して」と依頼されたときに使う。
---

# アプリの動作検証

検証専用のサーバーを起動し、Chromium で操作して証拠を残す。テストスイートの代わりではない。回帰を守るテストは `tests/` に書く（`unit-integration-tests` スキル・`e2e` スキル）。

コマンドはリポジトリのルートで実行する。`<run>` は検証ごとに付ける名前（英数字・`-`・`_`）で、サーバー・状態・証拠がすべて `.verify/<run>/` に分かれる。

```bash
node .agents/skills/verify-testing-sandbox/scripts/verify.mjs up <run>
node .agents/skills/verify-testing-sandbox/scripts/verify.mjs doctor <run>
node .agents/skills/verify-testing-sandbox/scripts/verify.mjs drive <run> .agents/skills/verify-testing-sandbox/features/todos.md
node .agents/skills/verify-testing-sandbox/scripts/verify.mjs down <run>
```

## 起動（up）

- 準備：`node_modules` が無ければ `npm ci`。Chromium が無いと言われたら `E2E_TELEMETRY_DISABLED=1 npx e2e-web install chromium`。
- `ready http://127.0.0.1:<port>` が出たら使える。Home が Chromium で描画され、`doctor` が通るまで待ってから出る。
- `npm run dev` と同じ `vite.config.ts` で作業ツリーのソースを動かす。変えるのは、ポート（空きポート）、Worker の状態とキャッシュの保存先、メールの送信先（付属の受信サーバー）だけ。`.dev.vars` や `.env` 系の値は Worker に渡さない。
- 利用者の `npm run dev`（3000 番）や別の `<run>` と同時に動かせる。自分が `up` したもの以外は操作しない。
- `src/` と `worker/` の編集は起動したまま反映される。依存・`vite.config.ts`・`cloudflare.config.ts` を変えたとき、ブランチを切り替えたときは、`down` して新しい `<run>` で起動し直す。
- ビルド済みの成果物は対象外。ビルドで変わる部分は `npm run test:e2e` で確かめる。

## 確認（doctor）

操作してよい状態かを調べ、1 つでも `FAIL` なら終了コード 1 を返す。使い捨てのセッションで読むだけで、操作中のセッションには触れない。`drive` が想定外の失敗をしたら、アプリの不具合と判断する前に実行する。`FAIL` なら `.verify/<run>/server.log` を読み、新しい `<run>` で起動し直す。

## 操作（drive）

`drive <run> <file>` は、`.md` なら `js` ブロックだけを上から順に 1 つのスクリプトとして、それ以外はファイル全体を実行する。`-` を渡すと標準入力を読む。毎回新しいブラウザで開くので、空のセッション（todo なし、未サインイン、Free プラン、連絡先とカードはシード済み）から始まる。1 つの `<run>` に対する `drive` は 1 本ずつ実行する（ログが混ざる）。

1. [features/README.md](features/README.md) で、変更に関係する機能のファイルを探して実行する。
2. 変更した動作がそこに無ければ、手順を書いて実行する。ロケータの名前と期待する振る舞いは [docs/ui-spec.md](../../../docs/ui-spec.md) から取る。

```bash
node .agents/skills/verify-testing-sandbox/scripts/verify.mjs drive <run> - <<'EOS'
await app.open('/board');
const doing = screen.getByRole('list', 'In progress').getByRole('listitem');
await expect(doing).toHaveCount(2);
await screen.getByRole('listitem').filter({ hasText: 'Fix the login timeout' }).getByRole('button', 'Move right').click();
await expect(doing).toHaveCount(3);
await shot('moved');
console.log((await api('/api/board')).body);
EOS
```

手順の中で使えるもの：

| 名前 | 内容 |
| --- | --- |
| `app` / `screen` / `browser` / `expect` | `tests/e2e/` と同じ e2e の API（`node_modules/e2e/docs/reference/` の `screen.mdx`・`web.mdx`・`expect.mdx`） |
| `shot(label)` | スクリーンショットと、URL・画面ツリーのテキストを証拠に保存する |
| `api(path)` | 同じセッションで API を GET し、`{ status, body }` を返す。応答を証拠に保存する |
| `download(trigger)` | ダウンロードを待って証拠に保存し、中身を文字列で返す |
| `mail(address)` | 受信サーバーに届いた、その宛先への最新のメールを返す |
| `peer()` | 別セッションの 2 人目を開き、`app` / `screen` / `browser` / `shot` / `api` / `download` を返す |

- `getByRole` と英語のアクセシブル名で指す。無理なら `data-testid`。座標やタブ順には頼らない。
- 固定時間で待たず、`expect` の再試行で待つ。
- 画面は 1280×720、「視差効果を減らす」設定で開く。狭い幅は `browser.setViewport`、ダークとアニメーションは `browser.emulateMedia` で切り替える。
- `toContainText` に配列を渡しても、余分な要素は検出されない。件数は `toHaveCount` で確かめる。

## 証拠

`drive` ごとに `.verify/<run>/evidence/<時刻>-<名前>/` へ残る。

| ファイル | 内容 |
| --- | --- |
| `result.json` | 合否、エラー、対象のコミットと未コミットのファイル |
| `journey.md` / `journey.js` | 実行した手順そのもの |
| `NN-<label>.png` / `.txt` | `shot` の結果。失敗したときは `failure` が自動で付く |
| `requests.log` | サーバーに届いた API リクエストとステータス（`browser.route` で差し替えたものは出ない） |
| `server.log` | 操作中に出たサーバーのログと、ブラウザの `console.error` / `console.warn`・未捕捉の例外。何も出なければ作られない |
| `api.txt` / `mail.jsonl` / ダウンロードしたファイル | `api`・メール・`download` の中身 |

証拠として認める条件：

- 利用者が通る操作で確かめる。準備や操作を API・`browser.evaluate` で代用しない。
- 操作の途中と結果の両方を `shot` で残し、画像を自分で開いて見た目も確かめる。
- 画面の表示だけで終えず、リロード・`api`・`download`・`mail` など別の経路で保存や送信の結果を確かめる。
- 通信の差し替え（`browser.route`）は、通信失敗など実物では起こせない状態を見るときだけに使い、使ったことを報告に書く。
- 不具合の修正なら、修正前のコードで手順が落ちることも確かめる。
- 報告には、通した入口、証拠のパス、確かめていない点を書く。到達できなかった入口を、別の入口の結果で済ませない。

## 後片付け（down）

`up` が起動したプロセスだけを止め、状態とキャッシュを消す。証拠とログは `.verify/<run>/` に残る（git の対象外）。`up` や `drive` が失敗したときも必ず実行する。同じ `<run>` 名は使い回せない。プロセス名を指定して止めない（利用者の `npm run dev` も止まる）。

## 機能マップの手入れ

画面や振る舞いを変えたら、該当する `features/*.md` も同じ変更の中で直す。
