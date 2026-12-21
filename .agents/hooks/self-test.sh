#!/usr/bin/env bash
# hook の判定を確かめる自己検査。失敗があれば終了コード 1 を返す。
set -uo pipefail

hooks_dir="$(cd "$(dirname "$0")" && pwd)"
failures=0

expect() {
  local label="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label: expected '$expected', got '$actual'"
    failures=$((failures + 1))
  fi
}

sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
repository="$sandbox/domain"
git init -q "$repository"

# 終了コードと標準エラーを 1 行で返す。
result_of() {
  local reason
  reason="$("$@" 2>&1 >/dev/null)"
  echo "$? $reason"
}

run_policy() {
  jq -cn --arg command "$1" '{tool_name: "Bash", tool_input: {command: $command}}' |
    bash "$hooks_dir/pre-tool-use-policy.sh"
}

run_json_decision() {
  jq -cn --arg command "$1" '{toolCall: {name: "run_command", args: {CommandLine: $command}}}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh"
}

json_decision() {
  run_json_decision "$@" | jq -r .decision
}

allowed='0 '

# jq を入れるコマンドを止めないよう、jq がない、または動かないときは判定しない。
broken_jq_dir="$sandbox/broken-jq"
mkdir "$broken_jq_dir"
printf '#!/bin/sh\nexit 126\n' > "$broken_jq_dir/jq"
chmod +x "$broken_jq_dir/jq"
for path in /nonexistent "$broken_jq_dir"; do
  expect "policy allows installing jq without a working jq ($path)" "$allowed" \
    "$(printf '{"tool_input":{"command":"brew install jq"}}' |
      result_of env PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
  expect "json decision allows installing jq without a working jq ($path)" '{"decision":"allow"}' \
    "$(printf '{"toolCall":{"args":{"CommandLine":"brew install jq"}}}' |
      PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
done

# コマンドを取り出せない入力は判定できないので、許可せずに止める。
missing_command='2 Blocked: hook が実行するコマンドを入力から取り出せませんでした。'
for payload in '{}' '{"tool_input":{"cmd":"ls"}}' '{"tool_input":{"command":""}}' '{"tool_input":{"command":[]}}' 'not json'; do
  expect "policy blocks a payload without a command: $payload" "$missing_command" \
    "$(printf '%s' "$payload" | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
done

json_decision_for_payload() {
  jq -cn "$1" | bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision
}

expect 'json decision denies a payload without a command' deny "$(json_decision_for_payload '{}')"
expect 'json decision denies a renamed command field' deny \
  "$(json_decision_for_payload '{toolCall: {args: {commandLine: "ls"}}}')"
expect 'json decision denies an empty command' deny \
  "$(json_decision_for_payload '{toolCall: {args: {CommandLine: ""}}}')"
expect 'json decision denies input that is not JSON' deny \
  "$(printf 'not json' | bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision)"

# 設定ファイルが指す hook が存在しないと、エージェントは何も知らせずに hook を無効にする。
repository_root="$(cd "$hooks_dir/../.." && pwd)"
for config in .claude/settings.json .codex/hooks.json .agents/hooks.json; do
  referenced_scripts="$(grep -o '\.[A-Za-z]*/hooks/[A-Za-z0-9_-]*\.sh' "$repository_root/$config" | sort -u)"
  expect "$config refers to a hook script" yes "$([ -n "$referenced_scripts" ] && echo yes || echo no)"
  for script in $referenced_scripts; do
    expect "$config: $script exists" yes "$([ -f "$repository_root/$script" ] && echo yes || echo no)"
  done
done

# e2e / e2e-web CLI を直接実行するときはテレメトリ抑止が必須。npm run test:e2e* や引用・heredoc 内の文言は通す。
telemetry_blocked_reason='Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
expect_telemetry_both() {
  local decision="$1" command="$2" expected="$allowed"
  [ "$decision" = allow ] || expected="2 $telemetry_blocked_reason"
  expect "policy telemetry: $decision: $command" "$expected" "$(result_of run_policy "$command")"
  expect "json decision telemetry: $decision: $command" "$decision" "$(json_decision "$command")"
}

expect_telemetry_both deny 'npx e2e run tests/e2e/todos.e2e.ts:25 --action-timeout 5000 --retries 0'
expect_telemetry_both deny 'npx e2e list'
expect_telemetry_both deny 'npx --no-install -y e2e run'
expect_telemetry_both deny 'npm exec -- e2e list'
expect_telemetry_both deny 'npm x -- e2e run'
expect_telemetry_both deny './node_modules/.bin/e2e list'
expect_telemetry_both deny 'e2e run'
expect_telemetry_both deny 'npx e2e-web install chromium'
expect_telemetry_both deny 'E2E_TELEMETRY_DISABLED=0 npx e2e list'
expect_telemetry_both deny 'E2E_TELEMETRY_DISABLED=false npx e2e list'
expect_telemetry_both deny 'DO_NOT_TRACK=0 npx e2e list'
expect_telemetry_both deny 'E2E_TELEMETRY_DISABLED=1 npm run build && npx e2e run'
expect_telemetry_both deny 'export E2E_TELEMETRY_DISABLED=1 && E2E_TELEMETRY_DISABLED=0 npx e2e list'
expect_telemetry_both deny 'export E2E_TELEMETRY_DISABLED=1 && unset E2E_TELEMETRY_DISABLED && npx e2e list'
expect_telemetry_both deny 'export E2E_TELEMETRY_DISABLED=1 && env -i npx e2e list'
expect_telemetry_both deny 'export E2E_TELEMETRY_DISABLED=1 && env -u E2E_TELEMETRY_DISABLED npx e2e list'
expect_telemetry_both deny 'for i in 1 2; do npx e2e run; done'
expect_telemetry_both deny 'if npx e2e list; then echo ok; fi'
expect_telemetry_both deny 'if false; then npx e2e list; fi'
expect_telemetry_both deny 'if false; then true; elif npx e2e list; then true; fi'
expect_telemetry_both deny 'if false; then true; else npx e2e list; fi'
expect_telemetry_both deny 'while npx e2e list; do break; done'
expect_telemetry_both deny 'until npx e2e list; do break; done'
expect_telemetry_both deny '! npx e2e list'
expect_telemetry_both deny '{ npx e2e list; }'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 npx e2e run tests/e2e/todos.e2e.ts:25 --action-timeout 5000 --retries 0'
expect_telemetry_both allow 'for i in 1 2; do E2E_TELEMETRY_DISABLED=1 npx e2e run; done'
expect_telemetry_both allow 'if E2E_TELEMETRY_DISABLED=1 npx e2e list; then echo ok; fi'
expect_telemetry_both allow 'if true; then echo "npx e2e"; fi'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED="1" npx e2e list'
expect_telemetry_both allow 'DO_NOT_TRACK=1 npx e2e list'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=true ./node_modules/.bin/e2e list'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 npx e2e-web install chromium'
expect_telemetry_both allow 'env E2E_TELEMETRY_DISABLED=1 npx e2e list'
expect_telemetry_both allow 'export E2E_TELEMETRY_DISABLED=1 && npx e2e run'
expect_telemetry_both allow 'export E2E_TELEMETRY_DISABLED=1 && DO_NOT_TRACK=0 npx e2e list'
expect_telemetry_both allow 'npm run test:e2e'
expect_telemetry_both allow 'npm run test:e2e:run -- tests/e2e/todos.e2e.ts:25 --action-timeout 5000 --retries 0'
expect_telemetry_both allow 'git commit -m "docs: `npx e2e run` の制約を追加"'
expect_telemetry_both allow $'git commit -m "line 1\nnpx e2e run\nline 3"'
expect_telemetry_both allow $'cat <<\'EOF\'\nnpx e2e run tests/e2e/todos.e2e.ts:25\nEOF'
expect_telemetry_both allow 'rg "npx e2e" AGENTS.md'
expect_telemetry_both allow 'ls tests/e2e'
expect_telemetry_both allow 'echo ok # npx e2e run'
expect_telemetry_both deny $'npx \\\n  e2e run'

expect 'json decision passes on the reason for a denial' \
  "$(jq -cn --arg reason "$telemetry_blocked_reason" '{decision: "deny", reason: $reason}')" \
  "$(run_json_decision 'npx e2e run')"
expect 'policy blocks e2e given as an array' "2 $telemetry_blocked_reason" \
  "$(printf '{"tool_input":{"command":["bash","-lc","cd app && npx e2e run"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy allows an opted-out e2e given as an array' "$allowed" \
  "$(printf '{"tool_input":{"command":["env","E2E_TELEMETRY_DISABLED=1","npx","e2e","run"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
# 入力には作業ディレクトリや直前のユーザー発言も含まれるので、実行するコマンドだけを判定する。
expect 'json decision ignores e2e outside the command' '{"decision":"allow"}' \
  "$(printf '{"cwd":"/work/e2e","lastUserInput":"npx e2e run","toolCall":{"args":{"CommandLine":"ls"}}}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh")"

printf 'resolved\n<<<<<<<<\n<<<<<<<HEAD\n========\n>>>>>>>main\n|||||||base\n' > "$repository/file.txt"
git -C "$repository" add file.txt
expect 'stop-verify passes without conflict markers' 0 \
  "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
# Markdown の見出し下線など、他のマーカーがないファイルの ======= だけでは止めない。
printf 'Title\n=======\n' > "$repository/file.txt"
git -C "$repository" add file.txt
expect 'stop-verify ignores ======= without other markers' 0 \
  "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
for marker in '<<<<<<< HEAD' '<<<<<<<' '>>>>>>> origin/main' '>>>>>>>' '||||||| base' $'<<<<<<< HEAD\n======='; do
  printf '%s\n' "$marker" > "$repository/file.txt"
  git -C "$repository" add file.txt
  expect "stop-verify blocks conflict marker: $marker" 2 \
    "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
done
mkdir -p "$repository/node_modules/pkg"
printf 'resolved\n' > "$repository/file.txt"
printf '<<<<<<< HEAD\n' > "$repository/node_modules/pkg/index.js"
git -C "$repository" add file.txt
git -C "$repository" add -f node_modules/pkg/index.js
expect 'stop-verify ignores markers under node_modules' 0 \
  "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
git -C "$repository" rm -q --cached node_modules/pkg/index.js
rm -rf "$repository/node_modules"
mkdir -p "$repository/sub/dir"
printf '<<<<<<< HEAD\n' > "$repository/file.txt"
git -C "$repository" add file.txt
expect 'stop-verify checks repo root when invoked from a subdirectory' 2 \
  "$(cd "$repository/sub/dir" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
expect 'stop-verify still blocks when stop_hook_active is false' 2 \
  "$(cd "$repository" && echo '{"stop_hook_active": false, "x": true}' | bash "$hooks_dir/stop-verify.sh" >/dev/null 2>&1; echo $?)"
expect 'stop-verify lets the agent stop on the retry after a block' 0 \
  "$(cd "$repository" && echo '{"stop_hook_active": true}' | bash "$hooks_dir/stop-verify.sh" >/dev/null 2>&1; echo $?)"
git -C "$repository" rm -q --cached file.txt
expect 'stop-verify checks untracked files' 2 \
  "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
rm "$repository/file.txt"
# GNU xargs は入力が空でもコマンドを 1 回実行する。その挙動を真似たシムでも、マーカーのないリポジトリ全体を grep しない。
shim_dir="$sandbox/gnu-xargs"
mkdir -p "$shim_dir"
cat > "$shim_dir/xargs" <<SHIM
#!/usr/bin/env bash
input="$sandbox/xargs-input"
cat > "\$input"
if [ -s "\$input" ]; then exec $(command -v xargs) "\$@" < "\$input"; fi
no_run=0
while case "\$1" in -0) ;; -r) no_run=1 ;; *) false ;; esac; do shift; done
[ "\$no_run" = 1 ] || exec "\$@"
SHIM
chmod +x "$shim_dir/xargs"
printf 'Title\n=======\n' > "$repository/heading.md"
expect 'stop-verify does not grep everything when xargs runs on empty input' 0 \
  "$(cd "$repository" && PATH="$shim_dir:$PATH" bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
rm "$repository/heading.md"
# ファイル名の空白・引用符・先頭の :・非 ASCII（core.quotepath=true で引用される）でも見逃さない。
git -C "$repository" config core.quotepath true
for name in 'my file.md' "it's.md" ':glob.md' '日本語.md'; do
  printf '<<<<<<< HEAD\n' > "$repository/$name"
  expect "stop-verify checks a file named $name" 2 \
    "$(cd "$repository" && bash "$hooks_dir/stop-verify.sh" </dev/null >/dev/null 2>&1; echo $?)"
  rm "$repository/$name"
done

[ "$failures" -eq 0 ]
