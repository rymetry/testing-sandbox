# 画面仕様（UI テスト契約）

このドキュメントは `testing-sandbox` の**画面仕様および UI テスト契約の正本**です。概要や起動手順は [README.md](../README.md)、バックエンド API の仕様は [docs/api-spec.md](api-spec.md) を参照してください。

- **文言の言語方針**: ロケータの名前になる文言（見出し、ボタン、ラベル、ステータスなど）は各フレームワークのドキュメントの例と揃えるため**英語**、説明の段落は**日本語**です。
- **デモアカウント**: 初期アカウントは **alice / password123**（`alice@example.com`）です。`/auth/register` で登録したアカウントも、そのセッション内でログインできます。

## 共通シェル（全画面共通）

`/embed/form` を除くすべての画面に共通の**サイドバー**、**トップバー**、**フッター**があります。

### サイドバー

- サイドバー（`complementary`）には以下を配置します。
  - `link` "Testing Sandbox"（`/` へ）
  - **Main** という名前の `navigation`: **Home** / **Todos** / **Billing** / **Slow page** / **Ambiguous page** のリンク（項目・順序・ラベルは固定）
  - **Components** という名前の `navigation`: 部品ページへのリンク（以下の各画面セクションに記載のサイドバーリンク名がそのままリンク名）

### トップバーと `header-context`・`Dark mode`

- トップバー（`banner`）には現在ページのセクションとページ名の表示、テーマ切替ボタン、および認証表示を配置します。
- 現在ページのセクションとページ名の表示（`data-testid="header-context"`、幅 640px 未満では非表示）:
  - Main のリンク: `"Workspace / リンク名"`
  - Components のリンク: `"グループ名 / リンク名"`
  - `/login`: `"Account / Sign in"`
  - `/new-tab`: `"Overlays / New tab page"`
  - それ以外: `"Workspace / Page not found"`
  - `/` 以外ではページ名が `h1` と同じ文字列になるので、テキストで指すときは `main` にスコープします。
- `button` "Dark mode"（`data-testid="theme"`）:
  - 名前は状態によらず固定で、`aria-pressed` は表示中のテーマがダークなら `true`。
  - 未設定時は OS の `prefers-color-scheme` に従い、クリックで Light / Dark を切り替えて `localStorage` の `theme` に保存します。
  - OS 設定に従う状態へはアプリ内から戻せません。

### 認証表示と `sign-out-error`

- 未ログインなら **Sign in** リンク（`data-testid="sign-in-link"`）が出ます。
- ログイン中なら `"Signed in as alice"` のテキスト（別ユーザーで登録・サインインした場合はそのユーザー名）と **Sign out** ボタン（`data-testid="sign-out"`）が出ます。
- Sign out が失敗（通信失敗、`204` 以外の応答）すると、サインイン済みの表示のまま、ボタンの隣に `alert` "Could not sign out"（`data-testid="sign-out-error"`）が出ます（押し直すといったん消え、別のページへ移ると消えます）。

### フッター

- フッター（`contentinfo`）にはアプリの説明、著作権表示、`link` "GitHub repository"（`data-testid="github-link"`、外部の github.com を新しいタブで開く）があります。

### レスポンシブ挙動とページタイトル

- 幅 900px 未満ではサイドバーが隠れ、`button` "Open menu" で開きます。
- Escape か背景のクリックで閉じ、Escape ではフォーカスが "Open menu" に戻ります。
- ドキュメントタイトルは `<ページ名> · Testing Sandbox` です。

### ロールのスコープ契約

- 共通部分（サイドバー・トップバー・フッター）には `status` / `region` / `dialog` を置いていないので、ページ内のそれらをスコープ無しで指せます。
- `alert` は Sign out の失敗時だけ共通部分にも出るので、その間はページの `alert` を `main` か `data-testid` でスコープします。

## Main

サイドバー `navigation` "Main" に並ぶ 5 画面です。トップバー表記は `"Workspace / <リンク名>"`。

### `/`

- **サイドバーリンク**: "Home"
- **要素**:
  - `heading` "Testing Sandbox"
  - `region` "Session reset"（`button` "Reset session"、成功時 `status` "Session has been reset"、失敗時 `alert` "Could not reset the session"）
  - `searchbox` "Filter pages"
  - `list` "Pages" の `listitem` に各ページへの `link`（名前は「ページ名 + 説明」なのでサイドバーのリンクとは別）
  - 0 件一致時の段落 "No matching pages"（`status` ロール無し）
- **data-testid**: `reset-session`, `reset-session-error`, `reset-session-result`, `page-filter`, `pages`, `pages-empty`
- **振る舞い**:
  - 入口ページ。ページ名・説明文の部分一致（大小文字区別なし、前後空白無視）で一覧を絞り込む（0 件でも `list` "Pages" は可視のまま）。
  - Reset session は確認モーダル無しで `POST /api/reset` を実行し、ヘッダーのサインイン表示も即時更新する。

### `/todos`

- **サイドバーリンク**: "Todos"
- **要素**:
  - `textbox` "New todo"、`button` "Add"
  - `group` "Filter" の中に `radio` "All" / "Active" / "Completed"
  - `list` "Todos" の中の `listitem`（それぞれ todo 名の `checkbox` と `button` "Delete"）
  - `status` "N remaining"
  - 一覧の取得失敗は `alert` "Could not load todos"、追加・削除の失敗は `todo-error` 内の `alert`（"Could not add the todo" / "Could not delete the todo"）
- **data-testid**: `new-todo-form`, `new-todo-input`, `add-todo`, `todo-error`, `filters`, `todo-list`, `todo-item`, `delete-todo`, `remaining`, `todos-load-error`
- **振る舞い**:
  - 空のまま送信しても何も起きない。チェックすると "N remaining" が減る。ログイン不要。
  - 一覧の取得に失敗しても画面は表示する。
  - 追加に失敗すると `alert` を出し、入力欄が空なら送信した文字を戻す（通信中に次の文字を打っていればそちらを残す）。
  - チェックの保存中はその `checkbox` が `disabled` になり、保存に失敗すると元の状態に戻る。
  - 削除に失敗すると todo は一覧に残る（`404` は削除済みとして一覧から外す）。
  - 追加・削除に成功すると `todo-error` の `alert` は消える。
  - 取得失敗の `alert` と `todo-error` の `alert` は同時に出ることがあるので、`data-testid` でスコープする。

### `/settings/billing`

- **サイドバーリンク**: "Billing"
- **要素**:
  - `status` "Current plan: Free"（または "Pro"）、`button` "Upgrade to Pro"
  - "Upgrade to Pro?" という見出しの `dialog` に `button` "Confirm" と `button` "Cancel"
  - プランの取得失敗は `alert` "Could not load the plan"、アップグレードの失敗は `alert` "Could not upgrade the plan"
- **data-testid**: `plan`, `plan-name`, `upgrade`, `upgrade-dialog`, `confirm-upgrade`, `cancel-upgrade`, `plan-load-error`, `upgrade-error`
- **振る舞い**:
  - 未ログインなら `/login` へリダイレクト。
  - Confirm で `status` が "Pro" になり、Upgrade ボタンが消える（フォーカスが Upgrade ボタンにあった場合は `status` に移る）。
  - Confirm が失敗（通信失敗、200 以外、想定外の応答）するとダイアログを閉じて `alert` を出し、Upgrade ボタンは残る（Confirm を押すと `alert` はいったん消え、再び失敗すると出直す）。
  - サインイン確認（`/api/me`）の通信失敗・200 以外・想定外の応答や、`/api/billing` の 200 以外（401 を含む）・想定外の応答でも画面は表示し、`alert` を出して `status` と Upgrade ボタンは出さない。

### `/slow`

- **サイドバーリンク**: "Slow page"
- **要素**: 2 秒間 `status` "Loading…"、その後 `heading` "Loaded"
- **data-testid**: `loading`, `loaded`
- **振る舞い**: sleep ではなく明示的な待機を練習するためのページ。

### `/ambiguous`

- **サイドバーリンク**: "Ambiguous page"
- **要素**: "Drafts" と "Published" の 2 つの `region`、それぞれに `button` "Delete"。`status` にどちらを押したかが出る。
- **data-testid**: `drafts`, `published`, `delete-draft`, `delete-published`, `ambiguous-result`
- **振る舞い**: 複数要素に一致してしまうロケータを練習するためのページ。

## Forms

サイドバー `navigation` "Components" > `Forms` 配下の画面です。トップバー表記は `"Forms / <リンク名>"`。

### `/forms/layouts`

- **サイドバーリンク**: "Form layouts"
- **要素**:
  - 5 つの `form`（"Inline form" / "Using the grid" / "Basic form" / "Block form" / "Horizontal form"）
  - 中に `textbox` "Name" / "Email" / "First name" / "Last name" / "Website"、"Password"（`type=password`）、`checkbox` "Remember me" / "Check me out"、`group` "Option" の `radio` "Option 1" / "Option 2"、`button` "Submit" または "Sign in"
  - 検証エラーは `alert`（"Name is required"、"Email must contain @"、"Password must be at least 8 characters"）、送信後は同じ `form` 内の `status` "Submitted: key=value, …"
  - 保存の失敗（通信失敗、`201` 以外、想定外の応答）は `alert` "Could not save the form"。保存済み送信の取得失敗は `alert` "Could not load saved submissions"
- **data-testid**: `form-<id>`, `form-<id>-error`, `form-<id>-result`（`id` は `inline` / `grid` / `basic` / `block` / `horizontal`）, `forms-load-error`
- **振る舞い**:
  - 同じ "Email" が 5 つあるので `form` の名前でスコープする。
  - 送信内容は `POST /api/forms/:form` に保存され、リロード後も `status` に残る。
  - 取得に失敗してもフォームは表示し、送信できる。取得失敗の `alert` はフォームの検証 `alert` と同時に出ることがあるので、`form` か `data-testid` でスコープする。

### `/forms/datepicker`

- **サイドバーリンク**: "Datepicker"
- **要素**:
  - `group` "Date" / "Start date" / "End date" / "Date with limits"
  - それぞれ読み取り専用の `textbox`（同名）と `button` "Choose date"（`aria-expanded`）
  - 開くと `dialog` "Choose date" に `button` "Previous month" / "Next month"、月名のテキスト、`grid` の `gridcell` に `button`（表示は日、名前は "15 November 2026" 形式）
- **data-testid**: `date`, `start-date`, `end-date`, `limited-date`, `<id>-month`
- **振る舞い**: 値は `YYYY-MM-DD`。End date は Start date より前が無効。Date with limits は今日の前後 7 日以外が `disabled`。Esc と外側クリックで閉じる。

## Controls

サイドバー `navigation` "Components" > `Controls` 配下の画面です。トップバー表記は `"Controls / <リンク名>"`。

### `/controls/tabs`

- **サイドバーリンク**: "Tabs & Accordion"
- **要素**:
  - `tablist` "Sections" の `tab` "Overview" / "Specs" / "Changelog"（`aria-selected` / `aria-controls`）と対応する `tabpanel`
  - アコーディオンの `button`（`aria-expanded`："What is session isolation?" / "How do I reset state?" / "Which locators should I use?"）と `region` パネル
  - 結果の `status`（"Selected tab: <タブ名>" / "Expanded: <見出し>" / "Collapsed: <見出し>"）
- **data-testid**: `tabs-list`, `tab-overview`, `tab-specs`, `tab-changelog`, `tabpanel-overview`, `tabpanel-specs`, `tabpanel-changelog`, `accordion`, `accordion-trigger-1..3`, `accordion-panel-1..3`, `controls-tabs-result`
- **振る舞い**: クライアント完結（リロードで初期化）。タブはクリックと左右矢印・Home・End キーで自動切替。アコーディオンは先頭のみ初期展開で複数同時展開可。

### `/controls/inputs`

- **サイドバーリンク**: "Combobox & Controls"
- **要素**:
  - `combobox` "Country"（`aria-expanded` / `aria-activedescendant`）と `listbox` "Country suggestions" 内の `option`（10 カ国）
  - `switch` "Email notifications"（初期 `true`）/ "Auto-save"（初期 `false`）
  - `slider` "Timeout (seconds)"（0〜60、5 刻み、初期 30）
  - `button` "Apply settings"、`status`（"Applied: key=value, …"）
- **data-testid**: `controls-form`, `country-combobox`, `country-listbox`, `switch-notifications`, `switch-autosave`, `slider-timeout`, `slider-timeout-value`, `apply-controls`, `controls-result`
- **振る舞い**: クライアント完結（リロードで初期化）。入力で候補を絞り込み、上下矢印＋Enter またはクリックで選択。Esc や外側クリックで候補を閉じる。

## Overlays

サイドバー `navigation` "Components" > `Overlays` 配下の画面です。トップバー表記は `"Overlays / <リンク名>"`。

### `/overlays/dialog`

- **サイドバーリンク**: "Dialog"
- **要素**:
  - `button` "Open dialog" / "Open dialog with backdrop close" / "Open dialog without Esc" / "Enter name"
  - `dialog` "Dialog" / "Dialog with backdrop close" / "Dialog without Esc"（それぞれ `button` "Close"）
  - `dialog` "Enter your name"（`textbox` "Name"、`button` "Submit" / "Cancel"）
  - 結果は `status`
- **data-testid**: `open-dialog`, `open-backdrop-dialog`, `open-no-esc-dialog`, `open-name-dialog`, `dialog-basic`, `dialog-backdrop`, `dialog-no-esc`, `dialog-name`, `dialog-result`
- **振る舞い**: `status` は "Closed by button" / "Closed by backdrop" / "Closed by Escape" / "Cancelled" / "Hello, <name>"。閉じている `dialog` は画面ツリーに出ない。

### `/overlays/window`

- **サイドバーリンク**: "Window"
- **要素**:
  - `button` "Open window form" / "Open window with text"
  - 非モーダルの `dialog` "Window form"（`textbox` "Subject" / "Text"、`button` "Send"）と `dialog` "Window with text"
  - 各ウィンドウのタイトルバーに `button` "Minimize"（`aria-pressed`）/ "Maximize"（`aria-pressed`）/ "Close"
  - 結果は `status`
- **data-testid**: `open-window-form`, `open-window-text`, `window-form`, `window-text`, `window-result`
- **振る舞い**: 2 つ同時に開ける。Send で `status` が "Sent: <subject>" になりウィンドウが閉じる。

### `/overlays/popover`

- **サイドバーリンク**: "Popover"
- **要素**:
  - `button` "Top" / "Right" / "Bottom" / "Left"（`aria-expanded`。開くと `dialog` "Popover" に "Hello, how are you today?"）
  - `button` "Show on hover"（`tooltip` "Popover on hover"）
  - `button` "Open form popover"（`dialog` "Send a message" に `textbox` "Recipients" / "Subject" / "Message"、`button` "Send"）
  - 結果は `status`
- **data-testid**: `popover-<placement>`, `popover-hover`, `popover-form`, `popover-result`
- **振る舞い**: ブラウザ標準の Popover API。同時に開くのは 1 つ。Send で `status` が "Sent to <recipients>"。

### `/overlays/toastr`

- **サイドバーリンク**: "Toastr"
- **要素**:
  - `combobox` "Position" / "Type"、`textbox` "Title" / "Message"、`spinbutton` "Duration (ms)"、`checkbox` "Prevent duplicates"、`button` "Show toast" / "Random toast"
  - トーストは `status`（Type が danger なら `alert`）で、中に `button` "Dismiss"
- **data-testid**: `toast-form`, `show-toast`, `random-toast`, `toasts`, `toast`
- **振る舞い**: Duration 後に消える（0 なら残る）。同じトーストを 2 回出すと `status` が 2 つになる。

### `/overlays/tooltip`

- **サイドバーリンク**: "Tooltip"
- **要素**: `button` "Top" / "Right" / "Bottom" / "Left" / "With icon"。hover か focus で `tooltip`（"Tooltip on top" など、"This is a tooltip"）が出て `aria-describedby` で結ばれる。
- **data-testid**: `tooltip-<placement>`, `tooltip-icon`
- **振る舞い**: 出ていない `tooltip` は画面ツリーに無い。Esc で隠れる。

### `/overlays/browser`

- **サイドバーリンク**: "Browser alerts"
- **要素**:
  - `region` "Native alerts & prompts" に `button` "Trigger alert" / "Trigger confirm" / "Trigger prompt" と `status`
  - `region` "New tab" に `link` "Open in new tab"（`target="_blank" rel="noopener noreferrer"`）
- **data-testid**: `trigger-alert`, `trigger-confirm`, `trigger-prompt`, `browser-alert-result`, `open-new-tab`
- **振る舞い**: クライアント完結。ブラウザ標準の `alert` / `confirm` / `prompt` の結果が `status`（"Alert acknowledged" / "Confirmed" / "Dismissed" / "Entered: <text>" / "Entered: (empty)" / "Cancelled"）に出る。別タブ遷移は `context.waitForEvent('page')` 等で捕捉する。

## Data

サイドバー `navigation` "Components" > `Data` 配下の画面です。トップバー表記は `"Data / <リンク名>"`。

### `/tables/smart-table`

- **サイドバーリンク**: "Smart table"
- **要素**:
  - `button` "Add new" / "Clear filters"
  - `table` "Contacts"（列 ID / First name / Last name / Username / Email / Age / Actions）。列見出しに `button` "Sort by <列名>"（`th` の `aria-sort`）、2 行目に `textbox` "Filter by <列名>"
  - 各行は `row` で、`button` "Edit" / "Delete"。編集行には `textbox` "First name" / "Last name" / "Username" / "Email"、`spinbutton` "Age"、`button` "Create"（新規）または "Save"、"Cancel"
  - Delete は `dialog` "Delete this contact?" の `button` "Confirm" / "Cancel"
  - `navigation` "Pagination" に `button` "Previous page" / "Page N"（現在は `aria-current`）/ "Next page"
  - 一覧の取得失敗は `alert` "Could not load contacts"
- **data-testid**: `add-new`, `clear-filters`, `contacts`, `contact-row`, `new-contact-row`, `edit-contact-row`, `contact-error`, `contacts-load-error`, `page-summary`, `delete-dialog`, `delete-target`, `confirm-delete`, `cancel-delete`
- **振る舞い**:
  - 初期 12 件（10 件ずつ 2 ページ）。絞り込みは部分一致、並べ替えは昇順 → 降順 → 無し。`GET /api/contacts` と同じデータ。
  - 一覧の取得に失敗しても表は表示し、"No contacts match the filters" は出さない。
  - 取得失敗の `alert` と `contact-error` の `alert` は同時に出ることがあるので、`data-testid` でスコープする。

### `/tables/tree-grid`

- **サイドバーリンク**: "Tree grid"
- **要素**: `textbox` "Filter"、`tree` "Files" の `treeitem`（"Projects" / "Reports" / "Other" と配下のファイル。フォルダは `aria-expanded`、`aria-level` 付き）
- **data-testid**: `tree-filter`, `file-tree`, `tree-item`
- **振る舞い**: クリック、Enter、→ / ← で開閉、↑ / ↓ で移動。絞り込むと一致した項目の親が開く。固定データ。

### `/board`

- **サイドバーリンク**: "Board"
- **要素**:
  - `textbox` "New card"、`combobox` "Column"、`button` "Add card"
  - `list` "To do" / "In progress" / "Done" の `listitem`（カード。`draggable`）に `button` "Move left" / "Move right"（端の列では `disabled`）/ "Delete"
  - カードの取得失敗は `alert` "Could not load the board"
- **data-testid**: `new-card-form`, `add-card`, `board-error`, `board-load-error`, `column-todo`, `column-doing`, `column-done`, `card`
- **振る舞い**:
  - ドラッグ＆ドロップでも、ボタンでも動く。`GET /api/board` と同じ並び。初期 6 枚。
  - 取得に失敗しても 3 列は表示し、カードの移動に成功すると一覧がサーバーの内容に置き換わって `alert` は消える。
  - 取得失敗の `alert` と `board-error` の `alert` は同時に出ることがあるので、`data-testid` でスコープする。

### `/charts`

- **サイドバーリンク**: "Charts"
- **要素**:
  - `button` "Reload"
  - `img` "Contacts by age group"（SVG 棒グラフ）と `table` "Contacts by age group"（Age group / Contacts）
  - `img` "Cards by column"（SVG 円グラフ）と `table` "Cards by column"（Column / Cards）
  - 集計の取得失敗は `alert` "Could not load metrics"
- **data-testid**: `reload-charts`, `age-chart`, `column-chart`, `charts-load-error`
- **振る舞い**: 値は `GET /api/metrics`。テストは `table` か API で確かめる。取得に失敗しても Reload は使え、成功すると `alert` は消える（それまでに取得できたグラフは残る）。

## Auth

`/auth/*` はサイドバー `navigation` "Components" > `Auth` 配下の画面です（トップバー表記: `"Auth / <リンク名>"`）。**`/login` はサイドバーの `Components > Auth` 配下ではなく、トップバーの `Sign in` リンクから開くナビ外ルート（トップバー表記 `"Account / Sign in"`）です。**

### `/login`

- **ナビゲーション**: ナビ外（サイドバー `Components > Auth` 配下ではない。トップバーの **Sign in** リンクから開く。トップバー表記: `"Account / Sign in"`）
- **要素**:
  - `textbox` "Username"、パスワード欄（`type=password`、`getByLabel('Password')` で指定）、`button` "Sign in"
  - `401` は `alert` "Invalid username or password"、それ以外の失敗（通信失敗、本文を JSON として読めない応答、`401` 以外のエラー応答）は `alert` "Could not sign in"。本文を JSON として読めない応答は `401` でも後者になる（空の本文は読める扱い）。
- **data-testid**: `login-form`, `username`, `password`, `sign-in`, `login-error`
- **振る舞い**:
  - 成功すると `/todos` へ移動し、ヘッダーに `Signed in as <username>` が表示される。
  - 失敗するとフォーカスが Password に移る。`401` ではパスワード欄を空にし、それ以外の失敗では入力を残す。
  - サインインに成功した後のサインイン確認（`/api/me`）が失敗しても `/todos` へ移動し、ヘッダーは `POST /api/login` の応答の `username` を使って `Signed in as <username>` を表示する（応答に空でない文字列の `username` が無ければ **Sign in** リンク）。

### `/auth/register`

- **サイドバーリンク**: "Register"
- **要素**:
  - `textbox` "Full name" / "Email" / "Username"、"Password" / "Repeat password"（`type=password`）、`checkbox` "Agree to Terms & Conditions"、`button` "Register"、`link` "Already have an account? Sign in"
  - エラーは `alert`（"Passwords do not match"、"You must agree to the terms"、"Username is already taken"、"Email is already taken" など。通信失敗や本文に `error` の文字列が無い応答は "Could not register"）
- **data-testid**: `register-form`, `register-error`, `register`
- **振る舞い**:
  - 成功するとサインイン済みで `/todos` へ移動する（サインイン確認（`/api/me`）が失敗しても移動し、ヘッダーは `POST /api/register` の応答の `username` で "Signed in as <username>" になる。応答に空でない文字列の `username` が無ければ **Sign in** リンク）。
  - アカウントはそのセッションにだけ存在し、`/login` で使える。

### `/auth/request-password`

- **サイドバーリンク**: "Request password"
- **要素**:
  - `textbox` "Email"、`button` "Request password"
  - 成功で `status` "Reset token: <token>" と `link` "Continue to reset password"、その下に `button` "Copy token"（コピー成功時は `aria-live="polite"` 内に "Copied to clipboard" で `status` ロール無し、失敗時は `alert` "Could not copy the token"）
  - 入力に `@` がなければ送信前に `alert` "Email must contain @"。送信後の失敗は `alert` に API のエラー文（未登録なら "No account with that email"）を表示する。通信失敗、非 JSON 応答、エラー文がない失敗応答では "Could not request a reset"
- **data-testid**: `request-password-form`, `request-error`, `request-password`, `request-result`, `reset-token`, `copy-token`, `copy-token-feedback`, `copy-token-error`
- **振る舞い**: メールは送らず、トークンを画面に出す。alice のメールは `alice@example.com`。Copy token は Clipboard API でトークンをコピーし、失敗時は `alert` を出す。

### `/auth/reset-password`

- **サイドバーリンク**: "Reset password"
- **要素**:
  - `textbox` "Token"（`?token=` で埋まる）、"New password" / "Confirm password"（`type=password`）、`button` "Change password"
  - 成功で `status` "Password changed" と `link` "Back to sign in"
  - 失敗は `alert`（送信前の検証で "Token is required"、"Password must be at least 8 characters"、"Passwords do not match"。送信後は応答の `error` の文言で、通信失敗や本文に `error` の文字列が無い応答は "Could not change the password"）
- **data-testid**: `reset-password-form`, `reset-error`, `change-password`, `reset-result`
- **振る舞い**: 以後その新しいパスワードでサインインできる（`POST /api/reset` で元に戻る）。

## Files

サイドバー `navigation` "Components" > `Files` 配下の画面です。トップバー表記は `"Files / Files"`。

### `/files`

- **サイドバーリンク**: "Files"
- **要素**:
  - `link` "Download invoice (PDF)" / "Download contacts (CSV)"
  - ファイル入力 "Upload a file"、`button` "Upload"、`group` "File drop zone"（`data-dragging="true|false"`）
  - `list` "Uploaded files" の `listitem`（"名前 (サイズ)" と `button` "Delete"）
  - ファイル未選択の送信は `alert` "Choose a file first"、空ドロップは `alert` "No file was dropped"、一覧の取得失敗は `alert` "Could not load uploaded files"、削除の失敗は `alert` "Could not delete the file"
- **data-testid**: `download-invoice`, `download-contacts`, `upload-form`, `upload-input`, `upload`, `upload-dropzone`, `upload-error`, `uploaded-files`, `uploaded-file`, `no-files`, `files-load-error`, `delete-file-error`
- **振る舞い**:
  - 請求書 PDF は未サインインだと `401`。
  - フォーム選択またはドラッグ＆ドロップ（複数可）でアップロードでき、名前とサイズだけ保存する。フォルダを含むドロップは全体を断り、`alert` "Could not upload the file" を出す。
  - 一覧の取得に失敗しても画面は表示し、"No files uploaded yet" は出さない（アップロードは引き続きできる）。
  - 削除に失敗するとファイルは一覧に残る（`404` は削除済みとして一覧から外す。ただし本文を JSON として読めない応答は `404` でも失敗として扱う。空の本文は読める扱い）。
  - 取得・アップロード・削除の失敗の `alert` は同時に出ることがあるので、`data-testid` でスコープする。

## Practice

サイドバー `navigation` "Components" > `Practice` 配下の画面です。トップバー表記は `"Practice / <リンク名>"`。

### `/practice/frames`

- **サイドバーリンク**: "Iframe & Shadow DOM"
- **要素**:
  - `region` "Embedded iframe"（`iframe` title "Embedded form" と `status` "Iframe status"）
  - `region` "Shadow DOM"（Open Shadow DOM 内の `textbox` "Shadow input"・`button` "Apply shadow"・`status` "Shadow status"）
- **data-testid**: `embedded-frame`, `frame-parent-result`, `shadow-host`, `shadow-form`, `shadow-input`, `shadow-apply`, `shadow-result`
- **振る舞い**:
  - クライアント完結（リロードで初期化）。2 つの名前付き `region` と `status` の `aria-label` でスコープ分離。
  - iframe 内の送信は `postMessage` で親の "Iframe status" に反映される（埋め込み先は `/embed/form`）。
  - Shadow input を空のまま Apply shadow すると "Shadow status" が "Shadow input is required" になる。

### `/practice/dynamic`

- **サイドバーリンク**: "Dynamic states"
- **要素**: 3 つの名前付き `region`
  - "Delayed enable"（`button` "Enable action" / "Run action"、`status` "Delayed action status"）
  - "Job progress"（`button` "Start job"、`progressbar` "Job progress"、`status` "Job status"）
  - "Infinite feed"（`list` "Feed items"、`button` "Load more"、件数テキスト）
- **data-testid**: `enable-action`, `delayed-action`, `delayed-result`, `start-job`, `job-progress`, `job-result`, `feed-container`, `feed-list`, `feed-item`, `load-more`, `feed-count`
- **振る舞い**:
  - クライアント完結（リロードで初期化）。
  - Enable action は 1.5 秒後に Run action を有効化（待機中は Enable action 自身も `disabled`）。
  - Start job は実行中 `disabled` で、1.5 秒（300ms×5）で `aria-valuenow="100"` になり "Job completed"。
  - Feed は初期 10 件、スクロール下端到達または Load more で 10 件ずつ最大 50 件まで追加。

### `/practice/network`

- **サイドバーリンク**: "Network & retries"
- **要素**: 3 つの名前付き `region`
  - "Mockable fetch"（`button` "Fetch data"、`status` "Fetch status"、`list` "Fetched items"、失敗時 `alert`）
  - "Flaky request"（`button` "Send flaky request"・失敗時のみ `button` "Retry"・`button` "Reset flaky state"、`status` "Flaky status"、失敗時 `alert`）
  - "Delayed response"（`spinbutton` "Delay (ms)"・`button` "Send delayed request"、`status` "Delay status"、失敗時 `alert`）
- **data-testid**: `mock-fetch-region`, `fetch-data`, `fetch-status`, `fetched-items`, `fetched-item`, `fetch-error`, `flaky-request-region`, `flaky-request`, `flaky-retry`, `flaky-reset`, `flaky-status`, `flaky-error`, `delayed-response-region`, `delay-form`, `delay-ms`, `send-delayed`, `delay-status`, `delay-error`
- **振る舞い**:
  - 各 `status` は固有の `aria-label` で区別でき、複数の `alert` が出得るため各 `region` または `*-error` でスコープする。
  - Mockable fetch は `GET /api/practice/data`（通信中 "Loading data…"、成功時 "Server response loaded" と 3 項目）。
  - Flaky request は初回 500 で `alert` "Temporary server error. Please retry." と "Retry" が出、2 回目以降は `status` "Recovered on retry (attempt N)"、Reset で "Flaky state reset"（失敗時 "Could not reset flaky state" で Retry 非表示）。送信中・リセット中は表示中のボタンがすべて `disabled`。そのため応答が返らない場合（`page.route` で fulfill しないモックなど）は、再読み込みするまでこの領域を操作できない。
  - Delayed response は通信中 "Waiting for response…"、完了時 "Responded after <n>ms"、範囲外や不正値は 400 `alert` "ms must be an integer between 0 and 5000"。
  - どの領域も、200 でも JSON でない応答や形が想定と違う応答は `alert` "Unexpected response" になる。

### `/practice/clock`

- **サイドバーリンク**: "Clock & timers"
- **要素**: 3 つの名前付き `region`
  - "Business hours"（`button` "Check time"、`status` "Current time"、`status` "Service window"）
  - "Token countdown"（`button` "Start 60s countdown"、`status` "Countdown status"）
  - "Heartbeat ticker"（`button` "Reset ticks"、`status` "Heartbeat count"（`aria-live="off"`））
- **data-testid**: `business-hours-region`, `current-time`, `service-window`, `check-time`, `countdown-region`, `start-countdown`, `countdown-status`, `ticker-region`, `heartbeat-count`, `reset-ticks`
- **振る舞い**:
  - クライアント完結（リロードで初期化）。各 `status` は固有の `aria-label` で区別できる。
  - Business hours は初期描画時および "Check time" 押下時の `Date.now()` を UTC の `"YYYY-MM-DD HH:mm:ss UTC"` 形式で "Current time" に表示し、UTC 09:00〜17:59（09:00:00 以上 18:00:00 未満）なら `"Open (09:00-18:00 UTC)"`、それ以外は `"Closed (outside 09:00-18:00 UTC)"` を "Service window" に表示する。
  - Token countdown は初期 `"Idle"` で、"Start 60s countdown" を押すと直後に `"Expires in 60s"` となり、`performance.now()` ベースで 1 秒ごとに残り秒数を更新して 0 秒到達で `"Token expired"` になる（`Date.now()` を固定しても経過時間で進行する）。
  - Heartbeat ticker は初期 `"Ticks: 0"` から 500ms ごとに `"Ticks: N"` を加算し、"Reset ticks" で `"Ticks: 0"` に戻して次の 500ms から再開する（500ms 周期の自動読み上げ通知を抑止するため `aria-live="off"` を持つ）。

### `/practice/email`

- **サイドバーリンク**: "Email verification"
- **要素**:
  - `heading` "Email verification"（level 1）
  - `EMAIL_API_URL` 未設定時の案内段落 `"Email delivery service is not configured on this server. Start Testing Sandbox locally with EMAIL_API_URL via e2e services."`（`role="status"` は使わない）
  - `form` "Send code"（`textbox` "Email"、`button` "Send verification code"）
  - `form` "Verify code"（`textbox` "Verification code"、`button` "Verify code"）
  - 成功時 `status`（送信時 `"Verification code sent to <email>"`、検証完了時 `"Verified <email>"`）
  - 失敗時 `alert`（未設定 `"Email service is not configured"`、形式不正 `"Email must contain @"`、外部送信失敗 `"Could not send verification code"`、不一致・未発行 `"Invalid verification code"`）
- **data-testid**: `email-service-mode`, `send-code-form`, `verify-email-input`, `send-code`, `verify-code-form`, `verification-code-input`, `verify-code`, `email-verify-status`, `email-verify-error`
- **振る舞い**:
  - 初回描画時に `GET /api/practice/email/config` を確認し、未設定（公開環境など `configured: false`）のときのみ案内段落を表示する。
  - Send code は `POST /api/practice/email/send` を呼び出し、6 桁数字コード自体は画面上に一切表示しない。
  - Verify code は現在の "Email" 入力値と "Verification code" 入力値を組にして `POST /api/practice/email/verify` へ送り、成功すると入力中のコード欄をクリアして `"Verified <email>"` を表示する。

### `/practice/collab`

- **サイドバーリンク**: "Shared room"
- **要素**:
  - `heading` "Shared room"（level 1）
  - `region` "Room setup"（`textbox` "Room ID"、`textbox` "Display name"、`button` "Join room"、`button` "Generate room"）
  - 参加後に表示される `region` "Approval handoff"（`status` "Approval status"、`button` "Request approval"、`button` "Approve request"）
  - 参加後に表示される `region` "Room chat"（`textbox` "Message"、`button` "Send message"、`button` "Refresh room"、`list` "Messages"）
  - 失敗時 `alert`（未入力、Room ID 形式違反、表示名 64 文字超、メッセージ 500 文字超、自己承認拒否、未申請時の承認、通信エラー）
- **data-testid**: `room-setup`, `room-id-input`, `display-name-input`, `join-room`, `generate-room`, `approval-region`, `approval-status`, `request-approval`, `approve-request`, `room-chat-region`, `room-messages`, `room-message-input`, `send-room-message`, `refresh-room`, `collab-error`
- **振る舞い**:
  - 初回描画時に URL の `?room=<id>` があれば "Room ID" 入力欄へ初期反映する。"Generate room" は `^[A-Za-z0-9_-]{4,64}$` を満たす新しい Room ID を "Room ID" に設定する。表示名（"Display name"）は前後空白を除いて 1〜64 文字（サロゲートペアの絵文字も 1 文字として数える Unicode コードポイント数）。
  - "Join room" でルーム状態（`GET /api/practice/rooms/:roomId`）を取得して参加し、参加中は 1 秒間隔の自動ポーリング（前回ポーリングが進行中なら中断せずスキップ、ページ非表示時は停止）と操作直後の即時再取得で別セッションの投稿・承認をリロードなしで反映する。
  - "Approval status" は `"No request yet"`（`idle`）、`"Pending approval from <requester>"`（`pending`）、`"Approved by <approver>"`（`approved`）を表示する。同一セッションからの自己承認は表示名を変えても `400` `alert` `"Approver must be a different session"` で拒否される。
  - "Message" は前後空白を除いて 1〜500 文字（Unicode コードポイント数）で、送信完了時に現在の入力値が送信開始時点と同じ場合のみ入力欄を空にする（送信中に書いた次の下書きは保持する）。"Messages" の各 `listitem` は `"<author>: <text>"` 形式で古い順に表示され、空白のない長い文字列も行内で折り返され、最大 50 件まで保持される。

### `/unnamed`

- **サイドバーリンク**: "Unnamed elements"
- **要素**: **わざと名前の無い部品だけ**: `aria-label` 無しのアイコン `button` 3 つ、ラベル無し（placeholder "Search..." だけ）の `textbox`、`div` で作ったボタン、見出しの無い `table`、`href` 無しの `<a>`、role 無しの結果表示
- **data-testid**: `fake-button`, `unnamed-result`
- **振る舞い**: 名前以外の手がかり（順番、テキスト、test id、親からの絞り込み）で指す練習用（意図的にアクセシブル名を欠落させており、アクセシビリティ改善の対象外）。

## 補助ルート・404

サイドバーには並ばない補助ルートと 404 の仕様です。

### `/new-tab`

- **ナビゲーション**: ナビ外・共通シェル付き（トップバー表記: `"Overlays / New tab page"`）
- **要素**: `heading` "New tab page"、`status` "Opened in a new tab"、`link` "Back to alerts"
- **data-testid**: `new-tab-status`
- **振る舞い**: `/overlays/browser` の "Open in new tab" から別タブで開かれる補助ページ（共通シェル付き）。

### `/embed/form`

- **ナビゲーション**: ナビ外・共通シェル無し（`/api/me` 不発火）
- **要素**: `heading` "Embedded form"、`textbox` "Frame note"、`button` "Send from frame"、`status` "Embedded form status"
- **data-testid**: `frame-form`, `frame-note`, `frame-send`, `frame-result`
- **振る舞い**: `/practice/frames` から埋め込まれる専用補助ルート（共通シェル無し・`/api/me` 不発火）。空でない Frame note の送信時だけ同一オリジンの親へ `postMessage` を送る。空なら "Embedded form status" が "Frame note is required" になり、親には送らない。

### それ以外のパス（404）

- **ナビゲーション**: ナビ外・共通シェル付き（トップバー表記: `"Workspace / Page not found"`）
- **要素**: `heading` "Page not found"
- **data-testid**: なし
- **振る舞い**: クライアント側の 404（上記 33 ルートと完全一致しないパス。大文字小文字違いや末尾スラッシュ付きを含む）。
