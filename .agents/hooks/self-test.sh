#!/usr/bin/env bash
# hook の判定を確かめる自己検査。失敗があれば 0 以外の終了コードを返す。
# -e がないと、準備に失敗したまま進み、一時領域を含む外側のリポジトリを操作したり、
# 確かめていない検査を成功にしたりすることがある。
set -euo pipefail

# 利用者の CDPATH や除外設定で、検査の結果を変えない。
unset CDPATH
hooks_dir="$(cd "$(dirname "$0")" && pwd)"
failures=0

# 呼び出し元の Git の環境変数を引き継ぐと、外部のリポジトリを変更することがある。
unset ${!GIT_@}
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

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
export XDG_CONFIG_HOME="$sandbox/config"
repository="$sandbox/domain"
git init -q "$repository"

# 終了コードと標準エラーを 1 行で返す。
result_of() {
  local reason status=0
  reason="$("$@" 2>&1 >/dev/null)" || status=$?
  echo "$status $reason"
}

run_policy() {
  jq -cn --arg command "$1" '{tool_name: "Bash", tool_input: {command: $command}}' |
    bash "$hooks_dir/pre-tool-use-policy.sh"
}

json_decision_hook="$hooks_dir/pre-tool-use-json-decision.sh"
json_payload() {
  jq -cn --arg command "$1" '{toolCall: {name: "run_command", args: {CommandLine: $command}}}'
}

# 判定と理由を 1 行で返す。hook が 0 以外で終わったら、その終了コードも返す。
decision_of() {
  bash "$1" | jq -r '"\(.decision) \(.reason // "")"' | awk '{ sub(/\r$/, ""); print }' || echo "exit $?"
}

allowed='0 '

broken_jq_dir="$sandbox/broken-jq"
mkdir "$broken_jq_dir"
printf '#!/bin/sh\nexit 126\n' > "$broken_jq_dir/jq"
chmod +x "$broken_jq_dir/jq"

crlf_jq_dir="$sandbox/crlf-jq"
mkdir "$crlf_jq_dir"
cat > "$crlf_jq_dir/jq" <<'EOF'
#!/usr/bin/env bash
# Windows の jq.exe と同じく、改行を CRLF で出力する。元の jq が CRLF を出す環境でも、CR を重ねない。
# 終了コードも、元の jq に合わせる。
set -o pipefail
"$REAL_JQ" "$@" | awk '{ sub(/\r$/, ""); printf "%s\r\n", $0 }'
EOF
chmod +x "$crlf_jq_dir/jq"

expect 'policy allows installing jq without a working jq' "$allowed" \
  "$(PATH="$broken_jq_dir:$PATH" result_of bash "$hooks_dir/pre-tool-use-policy.sh" \
    <<< '{"tool_input":{"command":"brew install jq"}}')"
expect 'json decision allows installing jq without a working jq' '{"decision":"allow"} 0' \
  "$(PATH="$broken_jq_dir:$PATH" bash "$json_decision_hook" \
    <<< '{"toolCall":{"args":{"CommandLine":"brew install jq"}}}') $?"

missing_command='2 Blocked: hook が実行するコマンドを入力から取り出せませんでした。'
for payload in '{}' '{"tool_input":{"cmd":"ls"}}' '{"tool_input":{"command":""}}' '{"tool_input":{"command":[]}}' 'not json'; do
  expect "policy blocks a payload without a command: $payload" "$missing_command" \
    "$(printf '%s' "$payload" | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
  expect "policy blocks a payload without a command when jq emits CRLF: $payload" "$missing_command" \
    "$(printf '%s' "$payload" | REAL_JQ="$(command -v jq)" PATH="$crlf_jq_dir:$PATH" result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
done

for payload in '{}' '{"toolCall":{"args":{"commandLine":"ls"}}}' '{"toolCall":{"args":{"CommandLine":""}}}' \
  '{"toolCall":{"args":{"CommandLine":["bash","-lc","npx e2e run"]}}}' 'not json'; do
  expect "json decision denies a payload without a command: $payload" "deny ${missing_command#2 }" \
    "$(printf '%s' "$payload" | decision_of "$json_decision_hook")"
done

# 設定が hook を呼ぶ書き方を間違えると、エージェントは何も知らせずに hook を無効にする。
repository_root="$(cd "$hooks_dir/../.." && pwd)"
expect_hook() {
  local config="$1" group="$2" event="$3" matcher="$4" root="$5" script="$6"
  local command="/usr/bin/env bash \"$root/.agents/hooks/$script\""
  expect "$config $event runs $script" yes "$(
    jq -e --arg group "$group" --arg event "$event" --arg matcher "$matcher" --arg command "$command" '
      [.[$group][$event][] | (.matcher // "") as $parent | .hooks[] |
        select(.type == "command" and .command == $command) | {matcher: $parent, timeout}] |
      any(.matcher == $matcher) and all(.timeout | type == "number" and . > 0)
    ' "$repository_root/$config" >/dev/null && echo yes || echo no
  )"
}

git_root='$(git rev-parse --show-toplevel)'
expect_hook .claude/settings.json hooks PreToolUse '^Bash$' '$CLAUDE_PROJECT_DIR' pre-tool-use-policy.sh
expect_hook .claude/settings.json hooks Stop '' '$CLAUDE_PROJECT_DIR' stop-verify.sh
expect_hook .codex/hooks.json hooks PreToolUse '^Bash$' "$git_root" pre-tool-use-policy.sh
expect_hook .codex/hooks.json hooks Stop '' "$git_root" stop-verify.sh
expect_hook .agents/hooks.json command-policy PreToolUse run_command "$git_root" pre-tool-use-json-decision.sh

# スキルの正本はどれも Claude Code で読めること。
for source_file in "$repository_root"/.agents/skills/*/SKILL.md; do
  skill="$(basename "$(dirname "$source_file")")"
  expect ".claude/skills/$skill target" "../../.agents/skills/$skill" \
    "$(readlink "$repository_root/.claude/skills/$skill")"
done

# e2e / e2e-web CLI を直接実行するときはテレメトリ抑止が必須。npm run test:e2e* や引用・heredoc 内の文言は通す。
telemetry_blocked_reason='Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
expect_telemetry_both() {
  local decision="$1" command="$2" status=0 reason=''
  [ "$decision" = allow ] || status=2 reason="$telemetry_blocked_reason"
  expect "policy telemetry: $decision: $command" "$status $reason" "$(result_of run_policy "$command")"
  expect "json decision telemetry: $decision: $command" "$decision $reason" \
    "$(json_payload "$command" | decision_of "$json_decision_hook")"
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
expect_telemetry_both allow "git commit -m 'docs: \`npx e2e run\` の制約を追加'"
expect_telemetry_both deny 'git commit -m "docs: `npx e2e run` の制約を追加"'
expect_telemetry_both allow $'git commit -m "line 1\nnpx e2e run\nline 3"'
expect_telemetry_both allow $'cat <<\'EOF\'\nnpx e2e run tests/e2e/todos.e2e.ts:25\nEOF'
expect_telemetry_both allow 'rg "npx e2e" AGENTS.md'
expect_telemetry_both allow 'ls tests/e2e'
expect_telemetry_both allow 'echo ok # npx e2e run'
expect_telemetry_both deny $'npx \\\n  @e2e-dev/web install chromium'
expect_telemetry_both allow $'E2E_TELEMETRY_DISABLED=1 \\\n  npx e2e run'
expect_telemetry_both deny $'npm run build && \nnpx e2e run'
expect_telemetry_both deny $'echo \'x\\\'\nnpx e2e run'
expect_telemetry_both deny 'X=1 npx e2e run'
expect_telemetry_both deny 'env X=1 npx e2e run'
expect_telemetry_both deny 'REPORTER="list json" npx e2e run'
expect_telemetry_both deny 'REPORTER=list\ json npx e2e run'
expect_telemetry_both deny "REPORTER='list json' npx e2e run"
expect_telemetry_both deny $'REPORTER="list\njson" npx e2e run'
expect_telemetry_both deny "npx --prefix '>project' e2e run"
expect_telemetry_both deny "export 'DO NOT TRACK=1'; npx e2e run"
expect_telemetry_both deny 'npx e2e run "日本語"'
expect_telemetry_both deny '2>/dev/null npx e2e run'
expect_telemetry_both deny '> out.log npx e2e run'
expect_telemetry_both deny '2>"my log" npx e2e run'
expect_telemetry_both deny '2>&1 npx e2e run'
expect_telemetry_both deny '&>/dev/null npx e2e run'
expect_telemetry_both deny '<in npx e2e run'
expect_telemetry_both deny '>|out.log npx e2e run'
expect_telemetry_both deny '{log}>out.log npx e2e run'
expect_telemetry_both deny 'npx {Log_1}>out.log e2e run'
expect_telemetry_both deny $'npx\t10>out.log e2e run'
expect_telemetry_both deny 'npx 2>/dev/null e2e run'
expect_telemetry_both deny $'cat <<<word\nnpx e2e run'
expect_telemetry_both deny 'cat <(npx e2e list)'
expect_telemetry_both deny 'npx > >(tee e2e.log) e2e run'
expect_telemetry_both deny 'yes | npx e2e run'
expect_telemetry_both deny 'npm test && npx e2e run | tee e2e.log'
expect_telemetry_both deny $'# it\'s\nnpx e2e run'
expect_telemetry_both deny $'echo a\t#\tit\'s\nnpx e2e run'
expect_telemetry_both deny $'>\te2e.log\tnpx\te2e\trun'
expect_telemetry_both deny $'REPORTER="list\tjson" npx e2e run'
expect_telemetry_both allow $'git commit -m "docs: title\n\nnpx e2e run"'
expect_telemetry_both deny $'npm test \\\n  --silent\nnpx e2e run'
expect_telemetry_both deny $'out=`date\nnpx e2e list`'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 2>/dev/null npx e2e run'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 &>/dev/null npx e2e run'
expect_telemetry_both allow '>e2e ls'
expect_telemetry_both deny 'out="$(npx e2e list)"'
expect_telemetry_both deny 'out="`npx e2e list`"'
expect_telemetry_both deny 'echo "$(npx e2e list)"'
expect_telemetry_both deny 'echo "$(echo "$(npx e2e list)")"'
expect_telemetry_both deny 'X="$(date)" npx e2e run'
expect_telemetry_both deny 'echo "$( (date); npx e2e run )"'
expect_telemetry_both deny $'echo "$((1<<2))"\nnpx e2e run'
expect_telemetry_both allow 'out="$(E2E_TELEMETRY_DISABLED=1 npx e2e list)"'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 X="$(date)" npx e2e run'
expect_telemetry_both allow 'echo "$( (date) ) npx e2e run"'
expect_telemetry_both allow $'git commit -m "$(cat <<\'EOF\'\nnpx e2e run\nEOF\n)"'
expect_telemetry_both deny 'REPORT=$(pwd)/report npx e2e run'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 REPORT=$(date +%s) npx e2e run'
expect_telemetry_both allow 'out="`E2E_TELEMETRY_DISABLED=1 npx e2e list`"'
expect_telemetry_both deny 'out="$(case a in a) npx e2e list ;; esac)"'
expect_telemetry_both allow 'echo "$(case a in (a) :;; esac) && npx e2e run"'
expect_telemetry_both allow 'case $layer in unit) npm test ;; e2e) npm run test:e2e ;; esac'
expect_telemetry_both deny 'case $layer in unit) npm test ;; e2e) npx e2e run ;; esac'
expect_telemetry_both allow 'case $layer in (e2e|browser) npm run test:e2e ;; esac'
expect_telemetry_both deny 'case $layer in e2e) npx e2e run | tee e2e.log ;; esac'
expect_telemetry_both deny 'for i in 1 2; do npx e2e run | tee e2e.log; done'
expect_telemetry_both deny 'x=`case $a in 1) echo 2 ;; esac`; (npx e2e run | tee e2e.log)'
expect_telemetry_both allow 'case $layer in "e2e"|browser) npm run test:e2e ;; esac'
expect_telemetry_both allow 'case $layer in(e2e|browser) npm run test:e2e ;; esac'
expect_telemetry_both allow 'case ${layer:-} in unit|e2e) npm test ;; esac'
expect_telemetry_both allow 'case $layer in unit|e2e) npm test ;& ui|e2e) npm run lint ;; esac'
expect_telemetry_both allow $'case\t$layer\tin\t(\tunit\t|\te2e\t)\tnpm\ttest\t;;\n\tesac'
case_e2e='case $layer in unit|e2e) npm test ;; esac'
expect_telemetry_both allow "if $case_e2e; then $case_e2e; elif $case_e2e; then :; else $case_e2e; fi"
expect_telemetry_both allow "while $case_e2e; do $case_e2e; done; until ! $case_e2e; do { $case_e2e; }; done; time $case_e2e; time -p $case_e2e"
expect_telemetry_both allow $'\t\ttime\t\t-p\t\t'"$case_e2e"
for separator in ';' '|' '&' '</dev/null;' '>/dev/null;'; do
  expect_telemetry_both deny "case \$a in 1) :;; esac$separator npx e2e run | tee e2e.log"
done
expect_telemetry_both deny $'case $a in\n\t1) :;;\n\t\tesac\nnpx e2e run | tee e2e.log'
expect_telemetry_both deny $'grep -n case e2e.sh\nnpx e2e run'
expect_telemetry_both deny 'function f { case $1 in e2e) npx e2e run ;; esac; }; f e2e'
expect_telemetry_both allow $'case $1\nin unit|e2e) npm run test:e2e ;; esac'
expect_telemetry_both deny 'echo "$(case $1 in @(lint|unit)) npm test ;; *) npx e2e run ;; esac)"'
expect_telemetry_both deny $'export DO_NOT_TRACK=1\n(\n  unset DO_NOT_TRACK\n  case $OSTYPE # OS\n\n  in\n    darwin*) npx e2e run ;;\n  esac\n)'
expect_telemetry_both allow 'echo "$(for ((;;)); do break; done) && npx e2e run"'
expect_telemetry_both allow '[[ -d tests/unit && -d tests/e2e ]] && npm run test:e2e'
expect_telemetry_both deny $'export DO_NOT_TRACK=1\n(\n  unset DO_NOT_TRACK\n  case $a in\n    1) case $b in 2) : ;; esac ;;\n    3) npx e2e run ;;\n  esac\n)'
expect_telemetry_both deny '(export DO_NOT_TRACK=1; case $a in 1) :; esac); npx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1; closers=(")" "]"); npx e2e run'
expect_telemetry_both allow $'dirs=(tests/e2e tests/unit)\ndirs+=(\n  tests/e2e # it\'s\n  tests/e2e\n)'
expect_telemetry_both deny 'out=($(npx e2e list))'
expect_telemetry_both deny 'dirs=(tests/e2e); (npx e2e run)'
expect_telemetry_both deny 'args=(run); out=$(npx e2e "${args[@]}")'
expect_telemetry_both deny 'npx --prefix $(pwd) e2e run'
expect_telemetry_both deny 'npx e2e run tests/@(a|b).e2e.ts'
expect_telemetry_both deny 'X=${Y:-a b} npx e2e run'
expect_telemetry_both deny 'X=${Y%'\''}'\''} npx e2e run'
expect_telemetry_both deny 'X="${Y:-'\''$(npx e2e list)'\''}"'
expect_telemetry_both deny '$(command -v npx) e2e run'
expect_telemetry_both deny $'echo $\'it\\\'s\' && npx e2e run'
expect_telemetry_both deny 'npx e2e run < <(date) 2> >(cat)'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 npx e2e run < <(date) 2> >(cat)'
expect_telemetry_both allow 'grep -f <(date) e2e README.md'
expect_telemetry_both deny '(export DO_NOT_TRACK=1); npx e2e run'
expect_telemetry_both allow '(export DO_NOT_TRACK=1; npx e2e run)'
expect_telemetry_both deny 'out="$(export DO_NOT_TRACK=1; date)"; npx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1; out="$(unset DO_NOT_TRACK; date)"; npx e2e run'
expect_telemetry_both allow 'export E2E_TELEMETRY_DISABLED=1; (unset E2E_TELEMETRY_DISABLED); npx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1; report=$(basename "$(pwd)"); npx e2e run'
expect_telemetry_both deny '(export E2E_TELEMETRY_DISABLED=1; (date)); npx e2e run'
expect_telemetry_both deny 'export DO_NOT_TRACK=1; DO_NOT_TRACK=0; npx e2e run'
expect_telemetry_both allow 'DO_NOT_TRACK=1; export DO_NOT_TRACK; npx e2e run'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1; export E2E_TELEMETRY_DISABLED; npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=1; npx e2e run'
expect_telemetry_both deny 'E2E_TELEMETRY_DISABLED=1; npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=1; report=$(pwd); npx e2e run'
expect_telemetry_both deny 'E2E_TELEMETRY_DISABLED=1; report=$(pwd); npx e2e run'
expect_telemetry_both allow 'DO_NOT_TRACK=1; report=$(pwd); export DO_NOT_TRACK; npx e2e run'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1; report=$(pwd); export E2E_TELEMETRY_DISABLED; npx e2e run'
expect_telemetry_both allow 'MSG='\''docs: `npm` e2e setup'\'''
expect_telemetry_both deny 'TITLE='\''check `Save` button'\'' npx e2e run'
expect_telemetry_both deny 'npx --prefix "2">/dev/null e2e run'
expect_telemetry_both deny 'npx --cache "" e2e run'
expect_telemetry_both allow 'npx --cache /tmp/e2e prettier --check src'
expect_telemetry_both allow 'npx --cache "${CACHE:-}" prettier tests/e2e'
expect_telemetry_both allow 'npx eslint tests/e2e'
expect_telemetry_both allow 'npx -- eslint tests/e2e'
expect_telemetry_both allow 'npm help exec e2e'
expect_telemetry_both allow 'DO_NOT_TRACK=1 e2e run'
expect_telemetry_both deny '/usr/local/bin/npm exec e2e run'
expect_telemetry_both deny '/usr/local/bin/npx e2e run'
expect_telemetry_both deny 'e2e-web install chromium'
expect_telemetry_both deny 'node_modules/.bin/e2e-web install chromium'
for package in node_modules/.bin/e2e e2e@latest e2e-web node_modules/.bin/e2e-web @e2e-dev/web @e2e-dev/web@latest; do
  expect_telemetry_both deny "npx $package run"
done
for option in --prefix -C --userconfig --cache --loglevel --registry --workspace -w; do
  expect_telemetry_both deny "npx $option value e2e run"
  expect_telemetry_both deny "npm $option value exec e2e run"
done
expect_telemetry_both deny 'npx -p tsx e2e run'
expect_telemetry_both deny 'npx --package tsx e2e run'
for call in '-c e2e' -c=e2e '--call e2e' --call=e2e; do
  expect_telemetry_both deny "npx $call"
done
expect_telemetry_both allow 'npx --call=tsc'
expect_telemetry_both deny 'npm exec -p e2e run'
expect_telemetry_both deny 'npx $([ -n "$CI" ] && echo --no-install) e2e run'
expect_telemetry_both deny 'npx ${CI:+--no-install --yes} e2e run'
expect_telemetry_both deny 'npx ${use_ci_1+--no-install} e2e run'
expect_telemetry_both deny 'echo ${HOME}; npx e2e run'
expect_telemetry_both deny ': ${LAYER:-unit}; REPORTER="list json" npx e2e run'
expect_telemetry_both deny 'npx "${CI:+--no-install}" e2e run'
expect_telemetry_both deny 'npx ${E2E_FLAGS:=--yes} e2e run'
expect_telemetry_both deny '${NPX:=npx} e2e run'
expect_telemetry_both deny $'${NICE:-env\t-v} npx e2e run'
expect_telemetry_both deny 'npx ${WEB:+e2e-web} install chromium'
expect_telemetry_both deny 'npx ${E2E_FLAGS:-} e2e run'
for empty in '""' "''" "\$''" '"${ROOT:-}"' "\"\${ROOT:-''}\""; do
  expect_telemetry_both deny "npx --prefix $empty e2e run"
done
expect_telemetry_both allow 'export DO_NOT_TRACK=1; npx ${E2E_FLAGS:-$(echo --yes)} e2e run'
expect_telemetry_both allow ': "${OUT:=$(env "DO_NOT_TRACK=1" npx e2e list)}"'
expect_telemetry_both deny '${E2E_BIN:-node_modules/.bin/e2e} run'
expect_telemetry_both deny '"${ROOT:+$ROOT/}node_modules/.bin/e2e" run'
expect_telemetry_both deny '93/node_modules/.bin/e2e run'
expect_telemetry_both deny '${DRY_RUN:+echo} npx e2e run'
expect_telemetry_both allow '${DRY_RUN:+echo} npm run test:e2e'
expect_telemetry_both allow '${DRY_RUN:-echo} npx e2e run'
expect_telemetry_both allow 'echo ${COMMAND:-npx e2e run}'
expect_telemetry_both allow '"${COMMAND:-npx e2e}" run'
expect_telemetry_both allow $'cat <<EOF\n${COMMAND:-e2e}\nEOF'
expect_telemetry_both deny 'npm $([ -n "$CI" ] && echo --silent) exec e2e run'
expect_telemetry_both deny 'npm ${CI:+--silent} exec e2e run'
expect_telemetry_both allow 'npx $LINTER tests/e2e'
expect_telemetry_both allow '. scripts/e2e'
expect_telemetry_both allow '2to3 tests/e2e'
expect_telemetry_both allow 'timeout 300 2to3 tests/e2e'
expect_telemetry_both allow 'timeout 300 $LINTER tests/e2e'
expect_telemetry_both allow 'timeout $((5 * 60)) $LINTER tests/e2e'
expect_telemetry_both allow 'timeout $(cat limit.txt) $PWD/node_modules/.bin/eslint tests/e2e'
expect_telemetry_both deny 'npm --silent exec e2e run'
for launcher in 'env --ignore-signal=PIPE' 'env -unpm_config_cache' 'env -P./bin'; do
  expect_telemetry_both allow "export DO_NOT_TRACK=1; $launcher npx e2e run"
done
for launcher in \
  '/usr/bin/env CI=1' \
  'env -v CI=1' \
  'env $(true) -v CI=1' \
  'env ${CI:+-v} -u CI' \
  'env ${CI:+DO_NOT_TRACK=1}' \
  '${NICE:-env -v}' \
  '${CI:+time -p}' \
  'env -C .. --chdir ..' \
  'env -a name --argv0 name' \
  'env -S CI=1' \
  'env -vP "$PATH"' \
  'command --' \
  'command -p' \
  'command time -odev.time' \
  exec \
  'exec -a name' \
  /usr/bin/nohup \
  'nohup timeout 300' \
  'timeout $((5 * 60))' \
  'timeout $(true) 300' \
  'timeout $(true) $LIMIT' \
  'timeout $(true) .5s' \
  'timeout $(true) -k 5 $LIMIT' \
  'timeout ${CI:+--foreground} -k 5 $LIMIT' \
  'timeout $(true) -k5 $LIMIT' \
  'timeout $(true) --kill-after=5 $LIMIT' \
  'env -C "${ROOT:-}"' \
  'env -C ${ROOT:-my\ project}' \
  'env -C ${ROOT:-"my project"}' \
  'env -C ${ROOT:-}' \
  'env -C ${ROOT-} -v' \
  'timeout --foreground -k 5 $LIMIT' \
  'timeout --kill-after 5 $LIMIT' \
  'timeout -s KILL $LIMIT' \
  'timeout --signal KILL $LIMIT' \
  '/usr/bin/timeout 300' \
  'gtimeout $LIMIT' \
  '/opt/homebrew/bin/gtimeout 300' \
  'time -p' \
  '/usr/bin/time -p' \
  '/usr/bin/time -f %e --format %e' \
  '/usr/bin/time -po time.txt --output time.txt' \
  '/usr/bin/time -otime.info'; do
  expect_telemetry_both deny "$launcher e2e run"
done
for name in E2E_TELEMETRY_DISABLED DO_NOT_TRACK; do
  for value in 1 true True TRUE; do
    expect_telemetry_both allow "$name=$value npx e2e run"
  done
  for launcher in 'env -iv' 'env -' 'env --ignore-environment' 'env ${CI:+-i}' 'env $(true)' "env -u $name" "env -vu$name" "env --unset $name" "env --unset=$name" 'exec -c'; do
    expect_telemetry_both deny "export $name=1; $launcher npx e2e run"
  done
  expect_telemetry_both allow "env \${CI:+-i} $name=1 npx e2e run"
  expect_telemetry_both allow "env \$(true) $name=1 npx e2e run"
  for optional in "\${CI:+$name=1}" "\"\${EXTRA:-$name=1}\"" "\${EXTRA:-\"$name=1\"}" \
    "\${EXTRA:-CI=1 $name=1}" "\${EXTRA:-CI=1 \"$name=1\"}"; do
    expect_telemetry_both deny "export NODE_ENV=test $optional; npx e2e run"
    expect_telemetry_both deny "env $optional npx e2e run"
  done
  expect_telemetry_both deny "export $name=1; export $name=0; npx e2e run"
  expect_telemetry_both deny "$name=1; export NODE_ENV=test \${CI:+$name}; npx e2e run"
  expect_telemetry_both deny "export NODE_ENV=test \${CI:+$name=1}; $name=1; npx e2e run"
  expect_telemetry_both deny "export $name=1 \${CI:+$name=0}; npx e2e run"
  expect_telemetry_both deny "export $name=1; export NODE_ENV=test \$(cat test.env); npx e2e run"
  expect_telemetry_both allow "export \$(cat test.env); export $name=1; npx e2e run"
  expect_telemetry_both allow "export $name=1; export NODE_ENV=\$(cat env.txt); npx e2e run"
  expect_telemetry_both allow "$name=1 env NODE_ENV=\${NODE_ENV:-a=b} \${CI:+CI=1} --chdir=\$ROOT npx e2e run"
  expect_telemetry_both deny "export $name=1; for line in \$(cat test.env); do export \"\$line\"; done; npx e2e run"
  for word in '"${EXTRA:-}"' '"${EXTRA:-CI=1}"' '${EXTRA:+$EXTRA}' '"E2E_$key=0"' '"E2E_${key:-DEBUG}=0"'; do
    expect_telemetry_both deny "export $name=1; export NODE_ENV=test $word; npx e2e run"
  done
  expect_telemetry_both deny "export $name=1; unset \$(cat names.txt); npx e2e run"
  expect_telemetry_both deny "export $name=1; unset \$(cat names.txt); $name=1; npx e2e run"
  expect_telemetry_both deny "export $name=1; unset \$(cat names.txt); export $name; npx e2e run"
  expect_telemetry_both deny "export \${KEYS:-CI $name}; $name=1; npx e2e run"
  expect_telemetry_both deny "export $name=1; unset \${KEY:-CI}; npx e2e run"
  expect_telemetry_both deny "export $name=1; unset E2E_\$KEY; npx e2e run"
  expect_telemetry_both allow "export $name=1; unset \$(cat names.txt); export $name=1; npx e2e run"
  expect_telemetry_both deny $'export\t${CI:+'"$name=1}; npx e2e run"
  for launcher in 'env -u "$key"' 'env -u"$key"' 'env --unset="$key"' 'env -u "${key:-CI}"' 'env -u${key:-CI}' \
    'env -u "E2E_$key"' 'env -u"E2E_$key"' 'env --unset="E2E_$key"' 'env -u "E2E_${key:-DEBUG}"' 'env "${EXTRA:-CI=1}"' \
    'env ${OPTS:--v}' 'env "E2E_$key=0"' 'env "E2E_${key:-DEBUG}=0"' \
    'env ${CLEAN:+-u${key:-CI}}' 'env -u${key:-CI -v}' 'env -v"$clean"' 'env -v"${clean:-0}"' 'env "--$mode"' 'env "${mode:---debug}"'; do
    expect_telemetry_both deny "export $name=1; $launcher npx e2e run"
    expect_telemetry_both allow "export $name=1; $launcher $name=1 npx e2e run"
  done
  for launcher in 'env -C"$PWD"' 'env -vC"$PWD"' 'env -C"${ROOT:-.}"' 'env ${CI:+-u CI}' 'env ${CI:+-uCI} ${CI:+CI=1}'; do
    expect_telemetry_both allow "export $name=1; $launcher npx e2e run"
  done
  expect_telemetry_both deny "export $name=1; unset \${CI:+$name}; npx e2e run"
  expect_telemetry_both allow "export $name=1; unset \${CI:+DEBUG}; npx e2e run"
  expect_telemetry_both allow "echo \${CI:+CI}; export $name=1 \${CI:+CI=1}; npx e2e run"
  expect_telemetry_both allow "export $name=1 \"\${CI:+CI=1}\"; npx e2e run"
  expect_telemetry_both deny "$name=1 \${CI:+npx e2e list}; export $name; npx e2e run"
  expect_telemetry_both deny "$name=1 \${CI:+echo CI}; export $name; npx e2e run"
  expect_telemetry_both deny "$name=1 \$(command -v xvfb-run); export $name; npx e2e run"
  expect_telemetry_both deny "\$(command -v xvfb-run) $name=1; export $name; npx e2e run"
  expect_telemetry_both deny "export $name=1; $name=0 \$(true); npx e2e run"
  expect_telemetry_both allow "$name=1; \$(command -v xvfb-run); export $name; npx e2e run"
  expect_telemetry_both allow "(export $name=1; echo \${CI:+CI}; npx e2e run)"
  expect_telemetry_both deny "(export $name=1; echo \${CI:+CI}); npx e2e run"
  expect_telemetry_both deny "export $name=1; env \${CI:+--unset=$name} npx e2e run"
  expect_telemetry_both deny "export $name=1; unset $name; $name=1; npx e2e run"
  expect_telemetry_both deny "export $name=1; unset $name; export $name; npx e2e run"
done
expect_telemetry_both allow 'env E2E_TELEMETRY_DISABLED=1 timeout 300 npx e2e run'
expect_telemetry_both deny 'export DO_NOT_TRACK=0; env DO_NOT_TRACK=1 | grep TRACK; npx e2e run'
expect_telemetry_both allow 'if command -v e2e >/dev/null; then E2E_TELEMETRY_DISABLED=1 e2e list; fi'
expect_telemetry_both allow 'command -pV e2e'
expect_telemetry_both deny 'export DO_NOT_TRACK=1 E2E_TELEMETRY_DISABLED=1; env -uDO_NOT_TRACK -uE2E_TELEMETRY_DISABLED npx e2e run'
expect_telemetry_both allow 'export E2E_TELEMETRY_DISABLED=1; env -uDO_NOT_TRACK npx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1; env -uE2E_TELEMETRY_DISABLED npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=$(printenv DO_NOT_TRACK) npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=${DO_NOT_TRACK:-0} npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=${CI:+1} npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK="${1}" npx e2e run'
expect_telemetry_both deny 'nohup npx e2e run > e2e.log 2>&1 &'
expect_telemetry_both deny 'timeout 300 e2e run 2>&1 | tail -5'
expect_telemetry_both deny '\npx e2e run'
expect_telemetry_both deny 'npx --prefix ${ROOT} e2e run --action-timeout 5000'
expect_telemetry_both deny 'npx --prefix ${ROOT:-} e2e run'
expect_telemetry_both deny 'npx --cache ${CI:+""} e2e run'
for word in '-u${EXTRA:-}' '-u${EXTRA:-""}' "-u\${EXTRA:-''}" '-u${EXTRA:-${OTHER:-}}' '-u${EXTRA:-"${OTHER:-}"}' '-u ${EXTRA:-${CI:+CI}}' '-u"${EXTRA:-}"' '-u ${EXTRA:-}' '-u ${EXTRA-CI}' '-u ${EXTRA-""}' '-u${EXTRA-CI}' '-C${EXTRA:-}' '-u${EXTRA:- }'; do
  expect_telemetry_both deny "env $word NODE_OPTIONS npx e2e run"
done
expect_telemetry_both deny 'env -u ${EXTRA:- CI} npx e2e run'
expect_telemetry_both deny 'env -u${EXTRA:- CI} npx e2e run'
expect_telemetry_both allow 'npx --cache "${CACHE:-}" prettier e2e'
expect_telemetry_both allow 'npx --cache ${CACHE:-""} prettier e2e'
expect_telemetry_both allow 'npx ${CI:+--yes} prettier ${FILE} e2e'
expect_telemetry_both allow 'npx --cache ${CI:+/tmp/}"${CACHE-npm-cache}" prettier --check tests/e2e'
expect_telemetry_both deny 'npx --cache ${CI:+/tmp/}"${CACHE-npm-cache}" e2e run'
for word in '")"' '"|"' '"&"'; do
  expect_telemetry_both deny "export DO_NOT_TRACK=1; (unset DO_NOT_TRACK; $word; npx e2e run)"
done
expect_telemetry_both deny '(export DO_NOT_TRACK=1; "("); npx e2e run'
expect_telemetry_both deny 'env ${OPTS:---chdir /tmp} npx e2e run'
expect_telemetry_both deny 'npx ${FLAGS:-} e2e run'
expect_telemetry_both deny 'npx "${FLAGS:-}" e2e run'
expect_telemetry_both deny 'npx ${FLAGS:-""} e2e run'
expect_telemetry_both deny 'npx --cache ${LOCAL_CACHE:-} ${CI:+/tmp/npm-cache} e2e run'
expect_telemetry_both deny 'env ${CLEAN:+-i} ${CI:+xvfb-run} npx e2e run'
expect_telemetry_both deny 'export DO_NOT_TRACK=1; env ${CLEAN:+-i} ${CI:+xvfb-run} npx e2e run'
expect_telemetry_both deny '${A:+x} ${B:+x} ${C:+x} ${D:+x} ${E:+x} ${F:+xvfb-run} npx e2e run'
expect_telemetry_both deny 'DO_NOT_TRACK=1 env ${A:+-v} ${B:+-uB} ${C:+-uC} ${D:+-uD} ${E:+-uDO_NOT_TRACK} npx e2e run'
expect_telemetry_both deny 'NODE_ENV=test npx "e2e${CI:+@0.26.1}" run'
expect_telemetry_both deny 'npx e2e${VERSION:+@$VERSION} run'
expect_telemetry_both deny 'npx${CI:+ --yes} e2e run'
expect_telemetry_both deny 'npx${FLAGS:- --yes} e2e run'
expect_telemetry_both deny 'npx "e2e${VERSION:-}" run'
expect_telemetry_both deny 'npx ${CI:+--yes }${OFFLINE:+--offline }e2e run'
expect_telemetry_both deny 'npx ${CI:+--yes }${CLI:-e2e} run'
expect_telemetry_both deny '"${PREFIX:-}e2e" run'
expect_telemetry_both deny 'echo ${CI:+Build }#42; npx e2e run'
expect_telemetry_both deny 'echo v#1; npx e2e run'
expect_telemetry_both allow 'if [[ -n "$CI" && "${SUITE:-e2e}" == "e2e" ]]; then echo browser; fi'
expect_telemetry_both allow $'if [[ -n "$CI" &&\n  e2e == "$SUITE" ]]; then echo browser; fi'
expect_telemetry_both allow '[[ $SUITE =~ ^(unit|e2e)$ || ( e2e == $SUITE ) ]]'
expect_telemetry_both deny '[[ -n $CI && ( -z $SUITE ) ]] 2>/dev/null && npx e2e run'
expect_telemetry_both deny $'[[ -n $CI || -n $SUITE ]]\nnpx e2e run'
expect_telemetry_both deny 'echo "$([[ -n $CI && ( -z $SUITE ) ]] && npx e2e run)"'
expect_telemetry_both deny '[[ -n $CI && -n $(npx e2e list) ]]'
# [[ の直後の改行、)]] で終わる条件式、引用した ]] も読み分ける。
for operator in '&&' '||' $'\n' ';'; do
  expect_telemetry_both deny '[[ -z $CI && ( -z $SUITE || $SUITE == unit)]]'"$operator"' npx e2e guide'
  expect_telemetry_both deny '[[( -z $CI )]]'"$operator"' npx e2e guide'
done
for blank in $'\n' $'\n  ' $' \\\n  '; do
  expect_telemetry_both allow "if [[$blank"$'-n $CI &&\n  "${SUITE:-e2e}" == "e2e"\n]]; then echo browser; fi'
  expect_telemetry_both allow "[[$blank"'"${SUITE:-e2e}" == "e2e" ]] && echo browser'
  expect_telemetry_both deny "[[$blank"$'-n $CI\n]] && npx e2e run'
done
expect_telemetry_both allow '[[ $LAST == "]]" || e2e == $SUITE ]] && echo browser'
expect_telemetry_both allow '[[ $LAST == \]\] || e2e == $SUITE ]] && echo browser'
expect_telemetry_both deny '[[ $REF =~ ^(.+)#([0-9]+)$ ]] && npx e2e run'
expect_telemetry_both deny '[[ $LINE =~ ^(#|$) ]] || npx e2e run'
expect_telemetry_both allow '[[(-z $CI || $CI == false) && "${SUITE:-e2e}" == e2e ]] && echo browser'
# 関数の本体は、いつ、どのシェルで実行されるか分からないので、抑止は引き継がず、抑止を消す変更は引き継ぐ。
for body in '{ CI=1 DO_NOT_TRACK=1; export CI DO_NOT_TRACK; }' '{ export DO_NOT_TRACK=1; }' $'\n{\n  export DO_NOT_TRACK=1\n}' \
  '{ if :; then export DO_NOT_TRACK=1; fi }' '{ { export DO_NOT_TRACK=1; }; }' '{ export DO_NOT_TRACK=1; { :; }; }' \
  '{ g() { :; }; export DO_NOT_TRACK=1; }' '{ { case $1 in a) :;; esac; }; export DO_NOT_TRACK=1; }' \
  '{ if { :; }; then { :; }; elif { :; }; then { :; }; else { :; }; fi; export DO_NOT_TRACK=1; }' \
  '{ while { :; }; do { break; }; done; until { :; }; do { :; }; done; export DO_NOT_TRACK=1; }' \
  '{ time { :; }; time -p { :; }; ! { :; }; export DO_NOT_TRACK=1; }' '{ echo }; export DO_NOT_TRACK=1; }' \
  '{ for x in 1; do export DO_NOT_TRACK=1; done }' '{ case $1 in a) export DO_NOT_TRACK=1;; esac }' \
  '{ (cd app); export DO_NOT_TRACK=1; }' '( export DO_NOT_TRACK=1 )'; do
  for name in 'f()' 'f ( )' 'function f' 'function f()'; do
    expect_telemetry_both deny "$name $body"$'\n(f; echo "$CI")\nnpx e2e guide'
    expect_telemetry_both allow "$name $body"$'\n(f; echo "$CI")\nDO_NOT_TRACK=1 npx e2e guide'
  done
done
expect_telemetry_both deny 'export DO_NOT_TRACK=1; f() { unset DO_NOT_TRACK; }; f; npx e2e run'
expect_telemetry_both deny 'export DO_NOT_TRACK=1; f() { g() { unset DO_NOT_TRACK; }; g; }; f; npx e2e run'
expect_telemetry_both deny 'export DO_NOT_TRACK=1; f() { export DO_NOT_TRACK=${CI:+0}; }; f; npx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1; f() { echo "${1:-}"; }; f; npx e2e run'
expect_telemetry_both allow 'f() { export DO_NOT_TRACK=1; npx e2e "$@"; }; f run'
expect_telemetry_both allow '{ export DO_NOT_TRACK=1; }; npx e2e run'
expect_telemetry_both allow 'f() (cd app); { export DO_NOT_TRACK=1; }; npx e2e run'
expect_telemetry_both allow 'f() { :; }; { export DO_NOT_TRACK=1; }; npx e2e run'
expect_telemetry_both deny 'f() { npx e2e run; }; f'
expect_telemetry_both deny 'function f { npx e2e run; }; f'
expect_telemetry_both deny '(f() { :; }; export DO_NOT_TRACK=1); npx e2e run'
expect_telemetry_both deny '(f ( ) { :; }; export DO_NOT_TRACK=1); npx e2e run'
expect_telemetry_both allow 'e2e() { npm run test:e2e:run -- "$@"; }'
expect_telemetry_both allow $'e2e () {\n  npm run test:e2e:run -- "$@"\n}'
expect_telemetry_both allow 'args=(); { export DO_NOT_TRACK=1; }; npx e2e run'
expect_telemetry_both deny 'f() { args=(a b); export DO_NOT_TRACK=1; }; npx e2e run'
expect_telemetry_both deny 'args=(a b) n=1; npx e2e run'
# 配列の要素と case のパターンは、[[ や case と書いても、コマンドの始まりではない。
for word in "'[['" "'[[' x" 'case x in' '! {' 'function x'; do
  expect_telemetry_both deny "words=($word a); npx e2e guide"
  expect_telemetry_both deny "words=("$'\n'"  $word"$'\n'"  a"$'\n'"); npx e2e guide"
  expect_telemetry_both allow "words=($word a); DO_NOT_TRACK=1 npx e2e guide"
done
expect_telemetry_both deny "case \$1 in '[[') npx e2e guide ;; esac"
expect_telemetry_both deny "case \$1 in a|'[['|b) ;; *) npx e2e guide ;; esac"
expect_telemetry_both allow "case \$1 in a|'[['|e2e) echo test ;; esac"
expect_telemetry_both allow 'files=(!(e2e|dist)); echo "${files[@]}"'
# 拡張パターンの ( ) と | は、コマンドを区切らない。
for mark in '?' '*' '+' '@' '!'; do
  expect_telemetry_both allow "ls tests/$mark(unit|e2e)/*.ts"
  expect_telemetry_both allow "ls tests $mark(unit|e2e|*.@(js|ts)|npx e2e)"
  expect_telemetry_both deny "ls tests/$mark(unit|e2e)|npx e2e run"
  expect_telemetry_both deny "ls tests/$mark(unit|\$(npx e2e list))"
  expect_telemetry_both deny "ls tests/$mark(unit|e2e) && npx e2e run"
  # 中の $( ) は別の範囲で、中の ( ) は対にして数える。
  expect_telemetry_both deny "ls tests/$mark(unit|\$(cd tests && npx e2e list))"
  expect_telemetry_both deny "(ls 'report'$mark( ([0-9])).html; export DO_NOT_TRACK=1); npx e2e guide"
  expect_telemetry_both allow "(export DO_NOT_TRACK=1; ls 'report'$mark( ([0-9])).html; npx e2e list)"
done
expect_telemetry_both deny 'if !(npx e2e run); then echo failed; fi'
expect_telemetry_both deny '!(true && npx e2e run)'
expect_telemetry_both allow 'case $1 in @(unit|e2e)) echo tests ;; esac'
expect_telemetry_both deny 'case $1 in @(unit|e2e)) npx e2e run ;; esac'
expect_telemetry_both allow 'case $1 in !(e2e)) echo unit ;; (!(unit)) echo e2e ;; esac'
expect_telemetry_both deny 'case $1 in !(e2e)) npx e2e run ;; esac'
expect_telemetry_both deny 'echo $((2*(1<<3)))|npx e2e run'
expect_telemetry_both deny '(ms=$((1000*(1 << (n-1)))); export DO_NOT_TRACK=1); npx e2e guide'
expect_telemetry_both allow '(export DO_NOT_TRACK=1; ms=$((1000*(1 << (n-1)))); npx e2e run)'
# 宣言のコマンドが抑止の変数に触れた後は、値も、書き出し方も、代入できるかも分からないので、env で渡した抑止だけを認める。
for name in E2E_TELEMETRY_DISABLED DO_NOT_TRACK; do
  for keyword in local declare typeset readonly 'declare -r'; do
    for value in '="$CI"' '=' '=0' '=1' ''; do
      expect_telemetry_both deny "export $name=1; f() { $keyword $name$value; npx e2e \"\$@\"; }; f guide"
      expect_telemetry_both deny "f() { $keyword $name$value; export $name=1; npx e2e \"\$@\"; }; f guide"
      expect_telemetry_both deny "f() { $keyword $name$value; $name=1 npx e2e \"\$@\"; }; f guide"
      expect_telemetry_both allow "f() { $keyword $name$value; env $name=1 npx e2e \"\$@\"; }; f guide"
    done
    for variable in '"$1"' '"${1:-CI}"' '"${1:-CI}=0"' '"$1[0]=0"'; do
      expect_telemetry_both deny "f() { $keyword $variable; export $name=1; npx e2e guide; }; f $name"
      expect_telemetry_both allow "f() { $keyword $variable; env $name=1 npx e2e guide; }; f $name"
    done
    # 配列の添字の展開は、変数の名前を変えない。
    for element in 'args[$i]=guide' '"args[$i]=guide"' '"args[${i:-0}]=guide"' "${name}_BACKUP[\$i]=\"\$$name\""; do
      expect_telemetry_both allow "export $name=1; $keyword -a $element; npx e2e guide"
      expect_telemetry_both allow "$keyword -a $element; $name=1 npx e2e guide"
    done
    expect_telemetry_both deny "export $name=1; $keyword -a $name[\$i]=0; npx e2e guide"
    expect_telemetry_both allow "export $name=1; f() { $keyword args=\"\$*\"; npx e2e guide; }; f"
    # 名前の前方が同じだけの、別の変数。
    for other in "${name}_BACKUP" "${name}_BACKUP=0" "${name}2+=0" "OLD_$name=\"\$$name\""; do
      expect_telemetry_both allow "export $name=1; f() { $keyword $other; npx e2e guide; }; f"
      expect_telemetry_both allow "f() { $keyword $other; $name=1 npx e2e guide; }; f"
    done
    expect_telemetry_both deny "export $name=1; f() { $keyword $name+=0; npx e2e guide; }; f"
    expect_telemetry_both deny "export $name=1; f() { $keyword -a $name[0]=0; npx e2e guide; }; f"
    # 配列の後の語も、同じコマンドの引数。
    expect_telemetry_both deny "f() { $keyword -a args=(\"\$@\") $name=1; export $name; npx e2e \"\${args[@]}\"; }; f guide"
    expect_telemetry_both deny "export $name=1; f() { $keyword args=("$'\n'"  a \$(date)"$'\n'") $name; npx e2e guide; }; f"
    expect_telemetry_both allow "export $name=1; f() { $keyword args=(\"\$@\") rc; npx e2e \"\${args[@]}\"; }; f guide"
  done
  # 値を表示するだけのオプション。
  expect_telemetry_both allow "export $name=1; declare -p $name; npx e2e guide"
  expect_telemetry_both allow "export $name=1; typeset -p $name; npx e2e guide"
  # local と readonly は、-p を付けても変数を変える。
  expect_telemetry_both deny "export $name=1; readonly -p $name=0 && npx e2e guide"
  expect_telemetry_both deny "readonly -p $name && $name=1 npx e2e guide"
  expect_telemetry_both deny "export $name=1; f() { local -p $name && npx e2e guide; }; f"
  # 名前を受け取って、変数の値を変えるコマンド。
  for change in "printf -v $name %s 0" "printf -v$name %s 0" "printf -v \"$name\" '%s' \"\$old\"" "printf -v $name[0] 0" \
    'printf -v "$flag" "%s" "$old"' 'printf -v "${flag:-CI}" "%s" "$old"' 'printf -v"$flag" "%s" "$old"' \
    "read -r $name <<< \"\$old\"" "read -r a $name < saved.txt" 'read -r "$flag" <<< "$old"' 'read -r "${flag:-CI}" <<< "$old"' "IFS= read -r $name" \
    "for $name in 0; do :; done" "select $name in 0; do break; done"; do
    expect_telemetry_both deny "export $name=1; $change; npx e2e guide"
    expect_telemetry_both allow "export $name=1; $change; $name=1 npx e2e guide"
    expect_telemetry_both allow "export $name=1; $change; $name=1; npx e2e guide"
  done
  expect_telemetry_both deny "export $name=1; mapfile -t $name < saved.txt; npx e2e guide"
  expect_telemetry_both deny "export $name=1; readarray -t $name < saved.txt; npx e2e guide"
  for change in "printf '%s\\n' \"\$$name\"" "printf '%s' $name" "printf -v line '%s' \"\$$name\"" "printf -v line '%s' $name" "printf -v 'args[\$i]' '%s' guide" \
    "printf -- -v $name" "read -r line <<< \"\$$name\"" "read -r ${name}_BACKUP < saved.txt" "for f in $name \"\$@\"; do echo \"\$f\"; done" "for f in a; do $name=1; done" \
    'mapfile -t files < <(ls "$dir")' "unset 'args[0]' \"args[\$i]\" \"args[\${i:-0}]\""; do
    expect_telemetry_both allow "export $name=1; $change; npx e2e guide"
  done
done
expect_telemetry_both allow 'export DO_NOT_TRACK=1; f() { local E2E_TELEMETRY_DISABLED=0; npx e2e guide; }; f'
expect_telemetry_both allow 'export E2E_TELEMETRY_DISABLED=1; f() { local DO_NOT_TRACK=0; npx e2e guide; }; f'
expect_telemetry_both allow 'echo ${CI:+Build } #42; npx e2e run'
expect_telemetry_both allow 'npx "prettier${CI:+@3}" tests/e2e'
expect_telemetry_both allow 'npx --cache "${CI:+/tmp/cache}" prettier tests/e2e'
expect_telemetry_both deny $'printf "\002"\nnpx e2e run'
expect_telemetry_both deny '${CI:+xvfb-run ${DEBUG:+-e x.log}} npx e2e run'
expect_telemetry_both deny '${CI:+xvfb-run ${DEBUG:+-e x.log}} ${CI:+nice ${LEVEL}} npx e2e run'
expect_telemetry_both deny '${RUNNER:- npx -y} e2e run'
expect_telemetry_both deny $'cat <<\'EOF\' > note.md\nmemo\nEOF\nnpx e2e run'
expect_telemetry_both allow 'export DO_NOT_TRACK=1>/dev/null; npx e2e run'
expect_telemetry_both allow 'npm test | tee >(tail -5) tests/e2e'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 timeout 300 npx e2e run'
expect_telemetry_both allow 'timeout 300 rg e2e'
expect_telemetry_both deny $'npx e2\\\ne run'
expect_telemetry_both deny 'npx e2e run \'
expect_telemetry_both deny $'echo ok # \\\nnpx e2e run'
expect_telemetry_both deny 'open http://localhost:3000/#top && npx e2e run'
expect_telemetry_both deny $'echo $(((1<<2)+1))\nnpx e2e run'
expect_telemetry_both deny $'cat <<EOF\n$(npx e2e list)\nEOF'
expect_telemetry_both allow $'cat <<EOF\nx\\\nEOF\nnpx e2e run\nEOF'
expect_telemetry_both allow $'cat <<EOF\nnpx e2e run\n\\$(npx e2e list)\nEOF'
expect_telemetry_both deny $'cat <<EOF\n<p>it\'s $(date) ${Y:-it\'s} "</p>\nEOF\nnpx e2e run'
expect_telemetry_both allow $'gh pr create --body "$(cat << \'EOF\'\n`npx e2e run`\nEOF\n)"'
expect_telemetry_both deny $'git commit -m "$(cat <<\'EOF\'\nfix\nEOF)" && npx e2e run'
expect_telemetry_both allow $'cat <<A - <<-\'B C\'\nnpx e2e run\nA\nnpx e2e run\n\tB C'
expect_telemetry_both deny $'cat <<A - <<-\'B C\'\n1\nA\n2\n\tB C\nnpx e2e run'
for delimiter in "'EOF'" '"EOF"' '\EOF'; do
  expect_telemetry_both allow "cat <<$delimiter"$'\n$(npx e2e list)\nEOF'
  expect_telemetry_both deny "cat <<$delimiter"$'\nit\'s\nEOF\nnpx e2e run'
done
expect_telemetry_both deny $'cat <<EOF|npx e2e run\n1\nEOF'
expect_telemetry_both deny $'(cat <<EOF)\n1\nEOF\nnpx e2e run'
for rest in ';' '|cat' '&' '<f' '>f' $'\t>f'; do
  expect_telemetry_both deny $'cat <<\tEOF'"$rest"$'\nit\'s\nEOF\nnpx e2e run'
done
for command in 'npx e2e' $'npx e2e\nls'; do
  REAL_JQ="$(command -v jq)" PATH="$crlf_jq_dir:$PATH" expect_telemetry_both deny "$command"
done

expect 'json decision passes on the reason for a denial' \
  "$(jq -cn --arg reason "$telemetry_blocked_reason" '{decision: "deny", reason: $reason}') 0" \
  "$(json_payload 'npx e2e run' | bash "$json_decision_hook") $?"
expect 'json decision works when started from its own directory' "deny $telemetry_blocked_reason" \
  "$(cd "$hooks_dir" && json_payload 'npx e2e run' | decision_of pre-tool-use-json-decision.sh)"
expect 'policy prints nothing when it allows a command' 0 "$(run_policy ls; echo "$?")"
for command in '["npx","e2e","run"]' '["npx","--prefix",">project","e2e","run"]' \
  '["npx","--prefix","my project","e2e","run"]' \
  '["bash","-lc","npx e2e run","_","filter"]' '["/bin/zsh","-l","-c","cd app && npx e2e run"]' \
  '["bash","-Eeuc","npx e2e run"]' '["bash","-eo","pipefail","-c","npx e2e run"]' \
  '["bash","-c","-e","npx e2e run"]' '["bash","--rcfile","rc","+O","extglob","-c","npx e2e run"]' \
  '["C:\\\\Git\\\\bin\\\\bash.exe","-c","--","npx e2e run"]'; do
  expect "policy blocks e2e given as an array: $command" "2 $telemetry_blocked_reason" \
    "$(result_of bash "$hooks_dir/pre-tool-use-policy.sh" <<< "{\"tool_input\":{\"command\":$command}}")"
done
for command in '["env","E2E_TELEMETRY_DISABLED=1","npx","e2e","run"]' '["git","commit","-m","a; npx e2e run"]' \
  '["bash","-lc","echo \"$1\"","_","npx e2e run"]' '["ls"]' '["/bin/bash"]' '["bash","scripts/lint.sh","tests/e2e"]' \
  '["bash","scripts/test.sh","-c","e2e"]' '["bash","--","scripts/test.sh","-c","e2e"]'; do
  expect "policy allows a command given as an array: $command" "$allowed" \
    "$(result_of bash "$hooks_dir/pre-tool-use-policy.sh" <<< "{\"tool_input\":{\"command\":$command}}")"
done
expect 'json decision ignores e2e outside the command' '{"decision":"allow"} 0' \
  "$(printf '{"cwd":"/work/e2e","lastUserInput":"npx e2e run","toolCall":{"args":{"CommandLine":"ls"}}}' |
    bash "$json_decision_hook") $?"

run_stop() {
  local output status=0
  output="$(cd "${2:-$repository}" && bash "$hooks_dir/stop-verify.sh" <<< "$1" 2>"$sandbox/stop.err")" || status=$?
  echo "$status|$output|$(<"$sandbox/stop.err")"
}

first_stop='{"hook_event_name":"Stop","stop_hook_active":false}'
next_stop='{"hook_event_name":"Stop","stop_hook_active":true}'
unresolved='コンフリクトマーカーが残っています。作業範囲外なら変更せず、未解決と報告してください。'
check_failed='コンフリクトマーカーの検査に失敗しました。git grep の終了コードは 128 です。'

printf 'resolved\n' > "$repository/file.txt"
git -C "$repository" add file.txt
expect 'stop-verify passes without conflict markers' '0||' "$(run_stop "$first_stop")"
printf '<<<<<<<\nours\n=======\ntheirs\n>>>>>>>\n' > "$repository/file.txt"
git -C "$repository" add file.txt
expect 'stop-verify blocks conflict markers' "2||$unresolved" "$(run_stop '')"
expect 'stop-verify still blocks when stop_hook_active is false' "2||$unresolved" \
  "$(run_stop '{"stop_hook_active": false, "x": true}')"
expect 'stop-verify reports unresolved markers on retry' "0|{\"systemMessage\":\"$unresolved\"}|" \
  "$(run_stop "$next_stop")"

expect 'stop-verify warns if jq cannot read the retry flag' \
  "0|{\"systemMessage\":\"$unresolved jq で Stop の入力を確認できませんでした。\"}|" \
  "$(PATH="$broken_jq_dir:$PATH" run_stop "$next_stop")"

expect 'stop-verify ignores GIT_LITERAL_PATHSPECS' "2||$unresolved" "$(GIT_LITERAL_PATHSPECS=1 run_stop "$first_stop")"

printf 'resolved\n' > "$repository/file.txt"
expect 'stop-verify blocks staged markers' "2||$unresolved" "$(run_stop "$first_stop")"
git -C "$repository" add file.txt
expect 'stop-verify passes after restaging' '0||' "$(run_stop "$first_stop")"
expect 'stop-verify passes after resolution on retry' '0||' "$(run_stop "$next_stop")"

mkdir "$repository/sub"
for marker in '<<<<<<< HEAD' '>>>>>>> topic' '||||||| base' '<<<<<<<' '>>>>>>>' $'<<<<<<<\r' $'<<<<<<< HEAD\n======='; do
  printf '%s\n' "$marker" > "$repository/file.txt"
  expect "stop-verify blocks $marker outside the current directory" "2||$unresolved" \
    "$(run_stop "$first_stop" "$repository/sub")"
done
printf 'resolved\n<<<<<<<<\n<<<<<<<HEAD\n<<<<<< HEAD\n========\n>>>>>>>main\n|||||||base\n' > "$repository/file.txt"
expect 'stop-verify allows similar text' '0||' "$(run_stop "$first_stop")"
printf 'resolved\n' > "$repository/file.txt"

mkdir -p "$repository/node_modules/pkg"
printf '<<<<<<< HEAD\n' > "$repository/node_modules/pkg/index.js"
expect 'stop-verify ignores untracked markers under node_modules' '0||' "$(run_stop "$first_stop" "$repository/sub")"
git -C "$repository" add -f node_modules/pkg/index.js
expect 'stop-verify ignores staged markers under node_modules' '0||' "$(run_stop "$first_stop")"
git -C "$repository" rm -q -f --cached node_modules/pkg/index.js
rm -rf "$repository/node_modules"

git -C "$repository" config core.quotepath true
for name in untracked.txt 'my file.md' "it's.md" ':glob.md' '日本語.md'; do
  printf '<<<<<<< HEAD\n' > "$repository/$name"
  expect "stop-verify blocks markers in an untracked file named $name" "2||$unresolved" \
    "$(run_stop "$first_stop")"
  rm "$repository/$name"
done
expect 'stop-verify passes after the untracked files are removed' '0||' "$(run_stop "$first_stop")"

printf 'Title\n=======\n' > "$repository/heading.md"
expect 'stop-verify ignores an untracked heading underline' '0||' "$(run_stop "$first_stop")"
git -C "$repository" add heading.md
expect 'stop-verify ignores a staged heading underline' '0||' "$(run_stop "$first_stop")"
git -C "$repository" -c user.name=test -c user.email=test@example.com commit -q -m heading
expect 'stop-verify ignores a tracked heading underline' '0||' "$(run_stop "$first_stop")"

git -C "$repository" config submodule.recurse true
expect 'stop-verify passes with submodule.recurse' '0||' "$(run_stop "$first_stop")"
printf '<<<<<<< HEAD\n' > "$repository/untracked.txt"
expect 'stop-verify blocks markers with submodule.recurse' "2||$unresolved" "$(run_stop "$first_stop")"
rm "$repository/untracked.txt"
git -C "$repository" config --unset submodule.recurse

printf 'invalid\n' > "$sandbox/bad-index"
expect 'stop-verify reports an unreadable index' "2||$check_failed" \
  "$(GIT_INDEX_FILE="$sandbox/bad-index" run_stop "$first_stop")"
expect 'stop-verify reports a failed check on retry' "0|{\"systemMessage\":\"$check_failed\"}|" \
  "$(GIT_INDEX_FILE="$sandbox/bad-index" run_stop "$next_stop")"

# Claude Code のデスクトップアプリは、ワークツリーのセッションでも hook を元のリポジトリで起動する。
worktree="$sandbox/work tree"
git -C "$repository" worktree add -q --detach "$worktree"
stop_in() {
  jq -cn --arg cwd "$1" --argjson active "$2" '{hook_event_name: "Stop", cwd: $cwd, stop_hook_active: $active}'
}
stop_in_worktree="$(stop_in "$worktree" false)"
expect 'stop-verify passes in a clean worktree' '0||' "$(run_stop "$stop_in_worktree")"
printf '<<<<<<< HEAD\n' > "$worktree/file.txt"
expect 'stop-verify blocks markers in the worktree of the session' "2||$unresolved" "$(run_stop "$stop_in_worktree")"
mkdir "$worktree/sub"
stop_in_subfolder="$(stop_in "$worktree/sub" false)"
expect 'stop-verify blocks markers if the session is in a subfolder' "2||$unresolved" "$(run_stop "$stop_in_subfolder")"
stop_again_in_worktree="$(stop_in "$worktree" true)"
expect 'stop-verify reports markers in the worktree on retry' "0|{\"systemMessage\":\"$unresolved\"}|" \
  "$(run_stop "$stop_again_in_worktree")"

expect 'stop-verify reads the session folder if jq writes CRLF' "2||$unresolved" \
  "$(REAL_JQ="$(command -v jq)" PATH="$crlf_jq_dir:$PATH" run_stop "$stop_in_worktree")"

# 別のリポジトリを指す変数が残っていても、作業フォルダーのリポジトリを検査すること。
other="$sandbox/other"
git init -q "$other"
printf 'resolved\n' > "$other/file.txt"
git -C "$other" add file.txt
expect_ignored() {
  local location="$1" variable
  shift
  for variable in "$@"; do
    expect "stop-verify ignores ${variable%%=*} for markers in the $location" "2||$unresolved" \
      "$(export "${variable%%=*}=$other/${variable#*=}"; run_stop "$stop_in_subfolder")"
  done
}
# 見逃すマーカーの場所は、変数によって違う。
expect_ignored file GIT_DIR=.git GIT_WORK_TREE=
git -C "$worktree" add file.txt
printf 'resolved\n' > "$worktree/file.txt"
expect_ignored stage GIT_DIR=.git GIT_COMMON_DIR=.git GIT_INDEX_FILE=.git/index GIT_OBJECT_DIRECTORY=.git/objects
git -C "$worktree" checkout -q HEAD -- file.txt
printf '<<<<<<< HEAD\n' > "$repository/file.txt"
expect 'stop-verify ignores markers outside the worktree of the session' '0||' "$(run_stop "$stop_in_worktree")"
missing_folder='コンフリクトマーカーの検査に失敗しました。セッションの作業フォルダーを開けません。'
stop_in_missing="$(stop_in "$sandbox/missing" false)"
expect 'stop-verify reports a missing session folder' "2||$missing_folder" "$(run_stop "$stop_in_missing")"
stop_again_in_missing="$(stop_in "$sandbox/missing" true)"
expect 'stop-verify reports a missing session folder on retry' "0|{\"systemMessage\":\"$missing_folder\"}|" \
  "$(run_stop "$stop_again_in_missing")"
# CR を除いた名前の別のフォルダーと取り違えないこと。Windows では CR を含む名前を作れないので、作らずに確かめる。
mkdir "$sandbox/crname"
stop_in_cr="$(stop_in "$sandbox/"$'cr\rname' false)"
expect 'stop-verify keeps CR in the session folder if jq writes CRLF' "2||$missing_folder" \
  "$(REAL_JQ="$(command -v jq)" PATH="$crlf_jq_dir:$PATH" run_stop "$stop_in_cr")"
git -C "$repository" checkout -q -- file.txt
expect 'stop-verify warns if jq cannot read the session folder' \
  '0|{"systemMessage":"jq で Stop の入力を確認できませんでした。"}|' \
  "$(PATH="$broken_jq_dir:$PATH" run_stop "$stop_in_worktree")"

# 一時リポジトリの作成に失敗したら、一時領域を含む外側のリポジトリに触れずに終了すること。
if [ -z "${SELF_TEST_INNER-}" ]; then
  outer="$sandbox/outer"
  git init -q "$outer"
  mkdir "$outer/tmp" "$sandbox/failing-init" "$sandbox/failing-mktemp"
  cat > "$sandbox/failing-init/git" <<'EOF'
#!/bin/sh
# Git と同じく、ディレクトリを作ってから失敗する。
if [ "$1" = init ]; then
  for directory; do :; done
  mkdir -p "$directory"
  exit 128
fi
exec "$REAL_GIT" "$@"
EOF
  cat > "$sandbox/failing-init/mktemp" <<'EOF'
#!/bin/sh
exec "$REAL_MKTEMP" -d "$OUTER/tmp/XXXXXX"
EOF
  printf '%s\n' '#!/bin/sh' 'exit 1' > "$sandbox/failing-mktemp/mktemp"
  printf '%s\n' '#!/bin/sh' 'echo "git $*"' 'exit 1' > "$sandbox/failing-mktemp/git"
  chmod +x "$sandbox/failing-init/"* "$sandbox/failing-mktemp/"*
  export SELF_TEST_INNER=1 OUTER="$outer" REAL_GIT="$(command -v git)" REAL_MKTEMP="$(command -v mktemp)"
  status=0
  inner="$(PATH="$sandbox/failing-init:$PATH" bash "$hooks_dir/self-test.sh" 2>&1)" || status=$?
  tracked="$(git -C "$outer" ls-files)"
  expect 'self-test stops if it cannot create a repository' '128||' "$status|$inner|$tracked"
  status=0
  inner="$(PATH="$sandbox/failing-mktemp:$PATH" bash "$hooks_dir/self-test.sh" 2>&1)" || status=$?
  expect 'self-test stops if it cannot create a temporary directory' '1|' "$status|$inner"
fi

[ "$failures" -eq 0 ]
