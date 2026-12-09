# API 仕様

このアプリが提供する HTTP API とセッション隔離の仕様の正本です。概要と起動手順は [README.md](../README.md) を参照してください。

## 共通仕様

- すべての `/api/*` リクエストはセッション（後述）に紐づきます（`GET /health` はセッション不要で cookie を発行しません）。
- レスポンスは原則 JSON（`application/json; charset=utf-8`）で、JSON および CSV・PDF ダウンロードには `Cache-Control: no-store` が付きます（`204` は空ボディで `Content-Type`・`Cache-Control` は付きません）。
- 未知の `/api/*` パスは `404`（`{ error: "Not found" }`）、メソッド違いは `Allow` ヘッダー付きの `405`（`{ error: "Method not allowed" }`）を返します。

## セッション

- セッションを持たない最初の `/api/*` リクエストに `Set-Cookie: sid=<uuid>; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400` が返ります（HTTPS 時は `; Secure` も付与）。
- セッション ID は `^[A-Za-z0-9_-]{8,64}$` に一致する値が有効です。有効な `X-Session-Id` ヘッダー、次に有効な `sid` cookie の順で選び、どちらもなければ新しく発行します。`POST /api/session` は常に新しく発行します。ブラウザのセッションを API テストと共有したり（`browser.cookies()` → ヘッダー）、API テストが自分専用のセッションを持ったりするときに使います。
- **24 時間**リクエストが無いセッションは自動で削除されます。
- セッションごとに SQLite ストレージを持つ Durable Object が 1 つあり、共有ルーム練習用の `/api/practice/rooms/:roomId`（`room:<roomId>` 単位で 24 時間保持）を除いてセッション間で共有されるものはありません。

```bash
# シェルから独立した 2 つのセッションを作る例
curl -s -c a.txt -X POST http://localhost:3000/api/session
curl -s -b a.txt -X POST http://localhost:3000/api/todos -H 'Content-Type: application/json' -d '{"title":"Write the release notes"}'
curl -s -b a.txt http://localhost:3000/api/todos         # todo が 1 件
curl -s -c b.txt http://localhost:3000/api/todos         # [] 別のセッションなので空
```

## エンドポイント一覧

各サブセクションは [worker/index.ts](../worker/index.ts) および `worker/api/*.ts` の構成に対応しています。

### セッション・リセット・ヘルス

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `POST /api/session` | | `201 { sid }`。cookie `sid` を設定する。常に**新しい**セッションを開始する。 |
| `POST /api/reset` | | `204`。todo・登録ユーザー・トークン・フォーム送信・アップロード・Flaky API の試行回数・メール認証コードを消し、ログアウトし、Free プランに戻し、連絡先とカードをシードし直す（連絡先とカードの id は 1 から、todo の id は従来どおり続き番号）。**自分のセッションだけ。** |
| `GET /health` | | `200 { ok: true, version }` |

### Todos

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/todos` | | `200 Todo[]` |
| `POST /api/todos` | `{ title }` | `201 Todo`。タイトルが空なら `400 { error }` |
| `PATCH /api/todos/:id` | `{ done?: boolean, title?: string }` | `200 Todo`、`400`、または `404` |
| `DELETE /api/todos/:id` | | `204`、または `404` |

### 認証・パスワード

シード済みアカウントは `alice` / `password123`（メール `alice@example.com`）です。

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `POST /api/login` | `{ username, password }` | `200 { username }`、または `401 { error: "Invalid username or password" }` |
| `POST /api/logout` | | `204` |
| `GET /api/me` | | `200 { username }`。ログイン中はそのユーザー名、未ログイン時は `null` |
| `POST /api/register` | `{ fullName, email, username, password }` | `201 { username }` でサインイン済みになる。空欄・`@` の無い email・8 文字未満の password・`^[a-z0-9_]{3,20}$` 以外の username は `400 { error }`。username が alice か登録済みなら `409 { error: "Username is already taken" }`、email が登録済み（alice のものを含む）なら `409 { error: "Email is already taken" }` |
| `POST /api/password/request` | `{ email }` | `200 { token }`。email が未指定・文字列以外・空（空白のみを含む）なら `400 { error: "Email is required" }`。該当アカウントがなければ `404 { error: "No account with that email" }` |
| `POST /api/password/reset` | `{ token, password }` | `200 { username }`。不明なトークンや 8 文字未満は `400 { error }`。トークンは 1 回で無効になる |

### Billing

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/billing` | | `200 { plan: "Free" \| "Pro" }`。未ログインなら `401` |
| `POST /api/billing/upgrade` | | `200 { plan: "Pro" }`。未ログインなら `401` |

### Contacts

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/contacts` | | `200 Contact[]`（id 順。初回アクセスで 12 件がシードされる） |
| `POST /api/contacts` | `{ firstName, lastName, username, email, age }` | `201 Contact`。空欄や 0〜150 の整数でない age は `400 { error }` |
| `PATCH /api/contacts/:id` | 上の一部 | `200 Contact`、`400`、または `404` |
| `DELETE /api/contacts/:id` | | `204`、または `404` |
| `GET /api/contacts.csv` | | `200 text/csv`（`Content-Disposition: attachment; filename="contacts.csv"`）。ヘッダ行 `id,firstName,lastName,username,email,age` |

### Board

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/board` | | `200 { cards: Card[] }`（todo → doing → done の列順、列の中は position 順。初回アクセスで 6 枚がシードされる） |
| `POST /api/board/cards` | `{ title, column? }` | `201 Card`（列の末尾）。title 空や未知の column は `400` |
| `PATCH /api/board/cards/:id` | `{ column?, position? }` | `200 { cards: Card[] }`（移動後の全体）、`400`、または `404` |
| `DELETE /api/board/cards/:id` | | `204`、または `404` |

### Forms

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/forms` | | `200 FormSubmission[]`（フォームごとの最新） |
| `POST /api/forms/:form` | `{ values }` | `201 FormSubmission`。form が inline / grid / basic / block / horizontal 以外は `404`、values が文字列と真偽値のオブジェクトでなければ `400` |

### Files

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/files` | | `200 UploadedFile[]` |
| `POST /api/files` | multipart の `file` | `201 UploadedFile`（名前・サイズ・type だけ保存、中身は捨てる）。無ければ `400` |
| `DELETE /api/files/:id` | | `204`、または `404` |
| `GET /api/files/invoice.pdf` | | `200 application/pdf`（`Content-Disposition: attachment; filename="invoice.pdf"`。本文に `Invoice for <username>`、`Plan: <plan>`、`Open todos: <n>`）。未ログインなら `401` |

### Metrics

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/metrics` | | `200 { contactsByAgeGroup: [{ group, count }], cardsByColumn: [{ column, name, count }] }`。group は `<20` / `20-29` / `30-39` / `40-49` / `50+` |

### Practice

| メソッドとパス | ボディ | レスポンス |
| --- | --- | --- |
| `GET /api/practice/data` | | `200 { message: "Server response loaded", items: ["Alpha", "Beta", "Gamma"] }`。`page.route` モック練習用 |
| `GET /api/practice/flaky` | | 初回は `500 { error: "Temporary server error. Please retry.", attempt: 1 }`、2 回目以降は `200 { message: "Recovered on retry", attempt: N }` |
| `POST /api/practice/flaky/reset` | | `200 { attempts: 0 }`。当該セッションの Flaky API 試行回数だけを初期化する |
| `GET /api/practice/delay?ms=<n>` | | `n`（省略時 `1000`、`0`〜`5000` の整数）ミリ秒待機後に `200 { delayMs: n, message: "Responded after <n>ms" }`。範囲外・不正値・重複パラメータは `400 { error: "ms must be an integer between 0 and 5000" }` |
| `GET /api/practice/email/config` | | `200 { configured: boolean }`（サーバー環境変数 `EMAIL_API_URL` の設定有無） |
| `POST /api/practice/email/send` | `{ email }` | `@` 無しは `400 { error: "Email must contain @" }`、`EMAIL_API_URL` 未設定は `503 { error: "Email service is not configured" }`。6 桁数字コードをメモリ上で生成して先に `EMAIL_API_URL` へ `redirect: "manual"` で `POST { to: email, subject: "Your verification code", code, text: "Code: <code>" }` を送り、`3xx` リダイレクトを含む非 2xx・通信失敗時は既存コードを上書きせず `502 { error: "Could not send verification code" }`、最初の応答が 2xx のときのみセッションの有効コードと対象 `email` を更新し（ただし送信開始後に `POST /api/reset` が完了していた場合は保存を破棄する）コードを含めず `200 { sent: true, email }` |
| `POST /api/practice/email/verify` | `{ email, code }` | 保存済みの `email` と `code` の両方が一致したときのみ使い切りで無効化し `200 { verified: true, email }`。宛先不一致・コード不一致・未発行はいずれも保存済みコードを消費せず `400 { error: "Invalid verification code" }` |
| `GET /api/practice/rooms/:roomId` | | `200 PracticeRoomState`。`roomId` が `^[A-Za-z0-9_-]{4,64}$` 違反なら `400`。申請者の `sid` はレスポンスに含めず、`canApprove` は `state === "pending" && ctx.sid !== requesterSid` を返す |
| `POST /api/practice/rooms/:roomId/messages` | `{ author, text }` | `201 PracticeRoomMessage`。`roomId` 形式違反、`author`・`text` 未入力、`author` が 64 文字超（Unicode コードポイント数、`"Display name must be 64 characters or fewer"`）、`text` が 500 文字超（Unicode コードポイント数、`"Message must be 500 characters or fewer"`）は `400 { error }`。古い順に最大 50 件まで保持する |
| `POST /api/practice/rooms/:roomId/approval` | `{ action: "request" \| "approve", actor }` | `200 PracticeRoomApproval`。`actor` 未入力や 64 文字超（Unicode コードポイント数）は `400 { error }`。`request` は `requester: actor` と内部 `requesterSid` を保存し `state: "pending"` にする。`approve` は `state !== "pending"` なら `409 { error: "No pending approval request" }`、同一 `sid` なら表示名の異同を問わず `400 { error: "Approver must be a different session" }`、別セッションなら同名でも承認して `state: "approved"` にする |

## 主な型（DTO）

定義の正本は [worker/types.ts](../worker/types.ts) です。

- `Todo`: `{ id: number, title: string, done: boolean, createdAt: number }`
- `Contact`: `{ id: number, firstName: string, lastName: string, username: string, email: string, age: number }`
- `Card`: `{ id: number, title: string, column: "todo" | "doing" | "done", position: number }`
- `FormSubmission`: `{ form: "inline" | "grid" | "basic" | "block" | "horizontal", values: Record<string, string | boolean>, submittedAt: number }`
- `UploadedFile`: `{ id: number, name: string, size: number, type: string, uploadedAt: number }`
- `PracticeRoomApproval`: `{ state: "idle" | "pending" | "approved", requester: string | null, approver: string | null, canApprove: boolean }`
- `PracticeRoomMessage`: `{ id: number, author: string, text: string, createdAt: number }`
- `PracticeRoomState`: `{ roomId: string, approval: PracticeRoomApproval, messages: PracticeRoomMessage[] }`
