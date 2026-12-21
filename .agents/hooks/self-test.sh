#!/usr/bin/env bash
# hook の判定を確かめる自己検査。失敗があれば終了コード 1 を返す。
set -uo pipefail

hooks_dir="$(cd "$(dirname "$0")" && pwd)"
failures=0

# テストの送信先を、実行者の remote.*.push などの設定に左右させない。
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

# パスに main を含む場所(domain)でも判定が変わらないことを、すべてのケースで確かめる。
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT
repository="$sandbox/domain"
git init -q "$repository"
git init -q "$sandbox/launcher"
git -C "$sandbox/launcher" symbolic-ref HEAD refs/heads/feature

# 判定は現在のブランチにも依存するため、ブランチを決めたリポジトリを対象にする。
on_branch() {
  branch="$1"
  git -C "$repository" symbolic-ref HEAD "refs/heads/$branch"
}

# 終了コードと標準エラーを 1 行で返す。
result_of() {
  local reason
  reason="$("$@" 2>&1 >/dev/null)"
  echo "$? $reason"
}

# hook を起動した場所ではなく入力の cwd で判定することを確かめるため、リポジトリへ移動せずに動かす。
run_policy() {
  jq -cn --arg command "$1" --arg cwd "$repository" \
    '{cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}' |
    bash "$hooks_dir/pre-tool-use-policy.sh"
}

# Antigravity の既定の作業場所はトップレベルの cwd。hook の起動場所は常に feature にする。
run_json_decision() {
  jq -cn --arg command "$1" --arg message "${2:-}" --arg cwd "$repository" \
    '{cwd: $cwd, toolCall: {name: "run_command", args: {CommandLine: $command}}, lastUserInput: $message}' |
    (cd "$sandbox/launcher" && bash "$hooks_dir/pre-tool-use-json-decision.sh")
}

json_decision() {
  run_json_decision "$@" | jq -r .decision
}

allowed='0 '
blocked_reason='Blocked: force push to main is not allowed.'

# 同じコマンドは、どのエージェントの入力でも同じ判定になる。
expect_both() {
  local decision="$1" command="$2" expected="$allowed"
  [ "$decision" = allow ] || expected="2 ${3:-$blocked_reason}"
  expect "policy: $decision on $branch: $command" "$expected" "$(result_of run_policy "$command")"
  expect "json decision: $decision on $branch: $command" "$decision" "$(json_decision "$command")"
}

force_push='git push --force origin main'

on_branch feature
expect_both deny "$force_push"
expect_both deny 'git push --force-with-lease origin main'
expect_both deny 'git push --force --all origin'
expect_both deny 'git push -f --branches origin'
expect_both deny 'git push --mirror origin'
expect_both allow 'git push --all origin'
expect_both allow 'git push --branches origin'
expect_both deny 'git push -f origin main'
expect_both deny 'git push -uf origin main'
expect_both deny 'git push origin +main'
expect_both deny 'git push -f origin :'
expect_both deny 'git push --force origin :'
expect_both deny 'git push origin +:'
expect_both deny 'git push -f origin "refs/heads/*:refs/heads/*"'
expect_both deny 'git push origin "+refs/heads/*:refs/heads/*"'
expect_both deny 'git push --force origin refs/heads/\*:refs/heads/\*'
expect_both allow 'git push --force origin refs/heads/\*:refs/heads/review/\*'
expect_both allow "git push origin +: '^refs/heads/main'"
expect_both allow "git push --force origin 'refs/heads/*:refs/heads/*' '^refs/heads/ma*'"
expect_both deny "git push origin +: '^refs/heads/feature'"
expect_both deny "git push origin +: '^main'"
expect_both deny 'git push origin +: # ^refs/heads/main'
expect_both deny "git push -f origin '#123' main"
expect_both deny 'git push -f origin "#123" main'
expect_both allow "git push -f origin '#123' feature"
expect_both deny "git push -f origin 'feat(1)' main"
expect_both deny "git push -f origin 'feat>one' main"
expect_both deny "git push -f -o '' origin main"
expect_both deny "bash -lc 'git push -f origin main'"
expect_both deny "env bash -c 'git push -f origin main'"
expect_both deny "bash -e -c 'git push -f origin main'"
expect_both deny "bash --norc -euo pipefail -c 'git push -f origin main'"
expect_both allow "env bash -c 'git push -f origin feature'"
expect_both allow "bash -c 'echo ok' 'git push -f origin main'"
expect_both allow 'git push -f origin feature # main'
expect_both deny $'git push -f origin feature # main\ngit push -f origin main'
expect_both allow "git push -f origin '^refs/heads/main' ':'"
expect_both deny "git push origin +feature:main '^refs/heads/feature'"
expect_both allow 'git push --force-if-includes origin :'
expect_both deny 'git push --force-if-includes --force-with-lease origin :'
expect_both allow 'git push origin :'
expect_both allow 'git push origin +feature :'
expect_both allow 'git push origin +feature "refs/heads/*:refs/heads/*"'
expect_both deny 'git push origin feature +:'
expect_both deny 'git push origin : -f'
expect_both allow 'git push origin "refs/heads/*:refs/heads/*"'
expect_both allow 'git push -f origin "refs/heads/*:refs/heads/review/*"'
expect_both allow 'git push -f origin "refs/tags/*:refs/tags/*"'
expect_both deny 'git -c push.default=matching push -f origin'
expect_both deny 'git -c Push.Default=matching push -f'
expect_both allow 'git -c push.default=matching push -f origin feature'

# 作業ブランチへの通常の push は止めない。
expect_both allow 'git push origin feature'
expect_both allow 'git push -u origin feature'
expect_both allow 'git push'

# main の削除も履歴を失う点で force push と同じに扱う。
expect_both deny 'git push origin :main'
expect_both deny 'git push origin :refs/heads/main'
expect_both deny 'git push origin --delete main'
expect_both deny 'git push -d origin main'
expect_both deny 'git push origin feature :main'
expect_both deny 'git push --end-of-options origin :main'
expect_both allow 'git push origin :feature'
expect_both allow 'git push origin --delete feature'
expect_both allow 'git push -d origin feature'

# git が受け付ける長いオプションの一意な省略形も、省略しない形と同じに扱う。
expect_both deny 'git push --del origin main'
expect_both deny 'git push --de origin main'
expect_both deny 'git push --mirr origin'
expect_both deny 'git push --m origin'
expect_both deny 'git push -f --al origin'
expect_both deny 'git push -f --br origin'
expect_both deny 'git push -f --b origin'
expect_both allow 'git push --force-i origin main'
expect_both allow 'git push -f --ta origin'
expect_both deny 'git push --force-w origin main'
# --prune はリモートにしかないブランチを消す。
expect_both deny 'git push --prune --all origin'
expect_both deny 'git push --pru --b origin'
expect_both allow 'git push --prune origin feature'

# git 本体のオプションが取る値を、サブコマンドと取り違えない。
expect_both deny 'git --git-dir /tmp/.git push -f origin main'
expect_both deny 'git --work-tree /tmp push -f origin main'
expect_both deny 'git --namespace ns push -f origin main'
expect_both deny 'git --config-env foo=BAR push -f origin main'
expect_both deny 'git --attr-source HEAD push -f origin main'
expect_both deny 'git --shallow-file /x push -f origin main'

expect_both deny 'git push -f origin refs/heads/*'
expect_both deny 'git push -f origin refs/heads/*:refs/heads/*'
expect_both allow 'git push origin refs/heads/*'
expect_both deny 'git push -f origin m*'
expect_both deny 'git push -f origin refs/*'
expect_both allow 'git push -f origin feature/*'
expect_both allow 'git push -f origin refs/tags/*'
expect_both deny 'git push -fodemo origin main'
expect_both allow 'git push -ofoo origin main'
expect_both deny 'git push -f -ofoo origin main'
expect_both allow 'git push -uodeploy origin feature'
expect_both deny 'git push -f --push-option=x origin main'
expect_both allow 'git push --dry-run origin main'
expect_both deny 'git push -f --end-of-options origin main'
expect_both deny 'git push -f --signed origin main'
expect_both allow 'git push --force-if-includes origin main'
expect_both deny 'git push --force-with-lease --force-if-includes origin main'
expect_both allow 'git push --progress origin main'
expect_both allow 'git push --porcelain origin main'
expect_both deny 'git push -f --progress origin main'
expect_both deny 'git push -f --porcelain origin main'
expect_both allow 'git push --atomic -f origin feature'

git -C "$repository" config push.default matching
expect_both allow 'git push --force-with-lease=feature origin'
expect_both allow 'git push --force-with-lease=refs/heads/feature:abc origin'
expect_both deny 'git push --force-with-lease=main origin'
expect_both deny 'git push --force-with-lease=refs/heads/main:abc origin'
expect_both deny 'git push --force-with-lease=feature --force origin'
expect_both deny 'git push --force-with-lease=feature origin +main'
expect_both deny 'git push --force-with-lease origin'
expect_both allow 'git push origin'
expect_both allow 'git push -f --tags origin'
expect_both deny 'git push -f --follow-tags origin'
expect_both deny 'git push -f -o "ci.variable=MSG=ready now" origin'
expect_both deny "git push -f --push-option='ci.variable=MSG=ready now' origin"
expect_both deny 'git push -f -o ci.variable=MSG=ready\ now origin'
expect_both allow 'git push -f -o "ci.variable=MSG=ready now" origin feature'
expect_both allow 'git push -f origin HEAD'
expect_both allow 'git -c push.default=current push -f origin'
expect_both deny 'git push -fo ci.skip origin'
expect_both deny 'git push -fofoo origin'
expect_both allow 'git push -ofoo origin'
expect_both allow 'git push -fo ci.skip origin feature'
expect_both deny 'git push -f --recurse-submodules check origin'
expect_both deny 'git push -f --receive-pack git-receive-pack origin'
expect_both deny 'git push -f --exec git-receive-pack origin'
expect_both allow 'git push -f --recurse-submodules check origin feature'

# コマンドの指定、リモートの push 設定、push.default の順で送信先が決まる。
git -C "$repository" config remote.origin.push feature
expect_both allow 'git push --force-with-lease origin'
expect_both deny 'git push --force-with-lease origin main'
git -C "$repository" config --add remote.origin.push ':'
expect_both deny 'git -c push.default=current push --force origin'
git -C "$repository" config --replace-all remote.origin.push ':'
git -C "$repository" config push.default current
expect_both deny 'git push --force-with-lease origin'
expect_both allow 'git push --force-with-lease origin feature'
expect_both allow 'git push --force-with-lease other'
expect_both allow 'git push origin'
git -C "$repository" config remote.origin.push '+:'
expect_both deny 'git push origin'
git -C "$repository" config --add remote.origin.push '^refs/heads/main'
expect_both allow 'git push origin'
git -C "$repository" config --unset-all remote.origin.push

git -C "$repository" config branch.feature.remote origin
git -C "$repository" config branch.feature.merge refs/heads/main
git -C "$repository" config push.default upstream
git -C "$repository" config branch.main.merge refs/heads/feature
expect_both deny 'git push -f origin main'
git -C "$repository" config branch.main.remote origin
expect_both allow 'git push -f origin main'
git -C "$repository" config --add branch.main.merge refs/heads/other
expect_both deny 'git push -f origin main'
git -C "$repository" config --remove-section branch.main
expect_both deny 'git push --force-with-lease origin feature'
expect_both deny 'git push -f origin refs/heads/feature'
expect_both allow 'git push -f origin feature:feature'
expect_both allow 'git push -f origin +feature'
expect_both allow 'git -c remote.origin.push=refs/heads/feature:refs/heads/review push -f origin feature'
expect_both deny 'git -c remote.origin.push=refs/heads/other:refs/heads/review push -f origin feature'
expect_both deny 'git push --force-with-lease origin'
expect_both deny 'git push -f'
expect_both allow 'git push --force-with-lease origin HEAD'
expect_both allow 'git -c push.default=current push -f origin'
git -C "$repository" config branch.feature.merge refs/heads/feature
expect_both allow 'git push -f origin'
git -C "$repository" config remote.other.push ':'
git -C "$repository" config remote.pushDefault other
expect_both deny 'git push -f'
git -C "$repository" config branch.feature.pushRemote origin
expect_both allow 'git push -f'
expect_both deny 'git push -f --repo=other'
expect_both deny 'git push -f --repo other'
expect_both deny 'git push -f --rep other'
git -C "$repository" config --remove-section branch.feature
git -C "$repository" config --remove-section remote.other
git -C "$repository" config --unset remote.pushDefault
expect_both deny 'git -c remote.origin.push=+: push origin'
git -C "$repository" config push.default current

split_reason='Blocked: ブランチ切り替え後の宛先を確認できません。切り替えと force push を別々に実行してください。'
# ブランチ名だけを渡すと、Git は設定から宛先と強制指定を補う。
git -C "$repository" config remote.origin.push '+refs/heads/feature:refs/heads/main'
expect_both deny 'git push origin feature'
expect_both deny 'git push origin other feature'
expect_both deny 'git push origin heads/feature'
expect_both deny 'git push origin refs/heads/feature'
expect_both allow 'git push origin feature:feature'
expect_both allow 'git push origin +feature'
expect_both allow 'git push origin HEAD'
expect_both allow 'git push origin other'
expect_both allow 'git push other feature'
expect_both allow "git push origin feature '^refs/heads/main'"
# 削除は送信元を持たないので、設定で宛先を補わない。
expect_both allow 'git push origin --delete feature'
git -C "$repository" config remote.origin.push 'refs/heads/feature:refs/heads/main'
expect_both allow 'git push origin feature'
expect_both deny 'git push --force-with-lease origin feature'
git -C "$repository" config remote.origin.push '+refs/heads/work/*:refs/heads/*'
expect_both deny 'git push origin work/main'
expect_both allow 'git push origin work/feature'
git -C "$repository" config remote.origin.push 'refs/heads/*:refs/heads/review/*'
expect_both allow 'git push -f origin main'
expect_both deny 'git push origin --delete main'
git -C "$repository" config --unset-all remote.origin.push

git -C "$repository" config remote.origin.mirror true
expect_both deny 'git push --all origin'
expect_both deny 'git push --branches origin'
expect_both deny 'git push --tags origin'
expect_both deny 'git push --tags'
expect_both allow 'git push --tags other'
expect_both deny 'git push origin'
expect_both deny 'git push'
expect_both allow 'git push other'
expect_both allow 'git -c remote.origin.mirror=false push origin'
git -C "$repository" config --unset remote.origin.mirror
expect_both deny 'git -c remote.origin.mirror=yes push origin'

git -C "$repository" config branch.feature.pushRemote origin
git -C "$repository" config branch.main.pushRemote backup
git -C "$repository" config remote.backup.push '+:'
expect_both allow 'git push'
expect_both deny 'git switch main && git push' "$split_reason"
expect_both allow 'git switch main && git push origin'
git -C "$repository" config --unset remote.backup.push
git -C "$repository" config remote.backup.mirror true
expect_both deny 'git checkout main && git push' "$split_reason"
git -C "$repository" config remote.backup.mirror false
expect_both allow 'git switch main && git push'
git -C "$repository" config --remove-section branch.main
git -C "$repository" config --remove-section branch.feature
git -C "$repository" config --remove-section remote.backup

expect_both deny 'git switch main && git push -f origin HEAD' "$split_reason"
expect_both deny 'git switch main && git push --force origin HEAD' "$split_reason"
expect_both deny 'git checkout main; git push --force-with-lease' "$split_reason"
expect_both allow 'git switch main && git push origin HEAD'
expect_both allow 'git checkout main && git push -f origin feature'
expect_both allow 'git checkout main'
expect_both deny 'git push -f origin HEAD:main'
expect_both deny 'git push origin +feature:refs/heads/main'
expect_both deny 'git push -f origin feature:heads/main'
expect_both deny 'git fetch; git push -f origin main'
expect_both deny $'git push \\\n  -f origin main'
expect_both deny 'git -C app push -f origin "main" 2>&1 | tail -3'
expect_both deny 'git -c push.default=current push -f origin main'
expect_both deny '/usr/bin/git push -f origin main'
expect_both deny 'git push -f 2>&1 origin main'
expect_both deny 'echo "$(git push -f origin main)"'
expect_both deny 'echo "$(git status)" && git push -f origin main'
expect_both deny 'echo `git push -f origin main`'
expect_both allow 'git push -f origin feature > main'
expect_both allow 'git push origin main'
expect_both allow 'git push -u origin main'
expect_both allow 'git push --follow-tags origin main'
expect_both allow 'git push -f'
expect_both allow 'git push -f origin'
expect_both allow 'git push -f origin HEAD'
expect_both allow 'git push -f origin feature'
expect_both allow 'git push -f origin main:feature'
expect_both allow 'git push -f main feature'
expect_both allow 'git push -f origin "$BRANCH"'
expect_both allow 'git push --force-with-lease origin "$(git branch --show-current)"'
expect_both allow 'echo main && git push -f origin feature'
expect_both allow 'git commit -m "git push -f origin main"'
expect_both allow $'gh pr create --body "$(cat <<\'EOF\'\n## 概要\nforce push を止める(github)\nEOF\n)"'

on_branch main
expect 'json decision uses the command directory over the default cwd' deny \
  "$(jq -cn --arg cwd "$sandbox/launcher" --arg dir "$repository" \
    '{cwd: $cwd, toolCall: {args: {CommandLine: "git push -f", Cwd: $dir}}}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision)"
expect_both deny 'git push -f'
expect_both deny 'git push --force origin'
expect_both deny 'git push -f origin HEAD'
expect_both deny 'git push -f origin @'
expect_both deny 'git push -f origin "$BRANCH"'
expect_both deny 'git push --force-with-lease origin "$(git branch --show-current)"'
expect_both deny 'git push -f origin 2>&1'
expect_both deny 'git push -f origin > push.log'
expect_both deny 'git push -f && echo done'
expect_both deny 'git push -f 2>&1 | tail -3'
expect_both deny 'git push -fo ci.skip origin'
expect_both allow 'git push -uodeploy origin'
expect_both deny 'git push -f --signed origin'
# 値を取るオプションの値は、省略形で書いてもリモートに数えない。
for option in -o --push-option --pu --repo --rep --receive-pack --rece --exec --ex --e --recurse-submodules --recu; do
  expect_both deny "git push -f $option value origin"
done
expect_both deny 'git push origin --delete main'
expect_both allow 'git push'
expect_both allow 'git push origin HEAD'
expect_both allow 'git push -f origin feature'

# 同じ名前のタグがあると、短縮した参照名は heads/main になる。
# 署名や commit hook などの個人設定で準備が失敗しないようにし、タグができたことも確かめる。
git -C "$repository" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false \
  -c core.hooksPath=/dev/null commit -q --allow-empty -m initial
git -C "$repository" -c tag.gpgSign=false tag main
expect 'a tag named main exists' yes \
  "$(git -C "$repository" rev-parse -q --verify refs/tags/main >/dev/null && echo yes || echo no)"
expect_both deny 'git push --force'
git -C "$repository" -c tag.gpgSign=false tag release
git -C "$repository" config remote.origin.push '+refs/tags/release:refs/heads/main'
expect_both deny 'git push origin release'
expect_both deny 'git push origin refs/tags/release'
expect_both allow 'git push origin release:refs/tags/release'
expect_both allow 'git push origin +release'
git -C "$repository" config --unset-all remote.origin.push

# ブランチが分からないときは main とみなす。
git -C "$repository" checkout -q --detach
branch=detached
expect_both deny 'git push -f'
expect_both deny 'git push -f origin "$BRANCH"'
expect_both allow 'git push -f origin HEAD:refs/heads/feature'

expect 'policy joins a command given as an array' "2 $blocked_reason" \
  "$(jq -cn '{tool_input: {command: ["git", "push", "-f", "origin", "main"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy preserves a branch starting with # in an array' "2 $blocked_reason" \
  "$(jq -cn '{tool_input: {command: ["git", "push", "-f", "origin", "#123", "main"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy checks a shell command given as an array' "2 $blocked_reason" \
  "$(jq -cn '{tool_input: {command: ["bash", "-lc", "git push -f origin main"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy allows an ordinary command given as an array' "$allowed" \
  "$(jq -cn '{tool_input: {command: ["ls", "-la"]}}' | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy blocks input that is not JSON' '2 Blocked: hook の入力を JSON として読めません。' \
  "$(printf 'not json' | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
missing_command='2 Blocked: hook が実行するコマンドを入力から取り出せませんでした。'
missing_command_decision='{"decision":"deny","reason":"hook が実行するコマンドを入力から取り出せませんでした。"}'
expect 'policy rejects a missing command' "$missing_command" \
  "$(printf '{}' | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
for command in '""' '"  "' '[]' '[""]' 'null' '{}' '["git",false]'; do
  expect "policy rejects invalid command $command" "$missing_command" \
    "$(printf '{"tool_input":{"command":%s}}' "$command" | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
done

expect 'json decision passes on the reason for a denial' \
  "$(jq -cn --arg reason "$blocked_reason" '{decision: "deny", reason: $reason}')" \
  "$(run_json_decision "$force_push")"
expect 'json decision allows an ordinary command' allow "$(json_decision 'npm test')"
expect 'json decision ignores the user message' allow "$(json_decision 'ls' "$force_push")"

# 別のブランチの作業ディレクトリから呼び出しても、入力の cwd のブランチで判定する。
other_repo="$sandbox/other-repo"
git init -q "$other_repo"
git -C "$other_repo" symbolic-ref HEAD refs/heads/feature
on_branch main
expect 'json decision uses top-level cwd when args.Cwd is absent (denies on main)' deny \
  "$(cd "$other_repo" && jq -cn --arg command 'git push -f origin' --arg cwd "$repository" \
    '{toolCall: {args: {CommandLine: $command}}, cwd: $cwd}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision)"
expect 'json decision uses top-level cwd when args.Cwd is empty (denies on main)' deny \
  "$(cd "$other_repo" && jq -cn --arg command 'git push -f origin' --arg cwd "$repository" \
    '{toolCall: {args: {CommandLine: $command, Cwd: ""}}, cwd: $cwd}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision)"
git -C "$other_repo" symbolic-ref HEAD refs/heads/main
on_branch feature
expect 'json decision uses top-level cwd when args.Cwd is absent (allows on feature)' allow \
  "$(cd "$other_repo" && jq -cn --arg command 'git push -f origin' --arg cwd "$repository" \
    '{toolCall: {args: {CommandLine: $command}}, cwd: $cwd}' |
    bash "$hooks_dir/pre-tool-use-json-decision.sh" | jq -r .decision)"

# jq がない、または動かないときも、jq を入れるコマンドは通し、git push だけを止める。
jq_required_reason='Blocked: hook の実行に jq が必要です。jq を入れてから実行してください。'
jq_required_decision='{"decision":"deny","reason":"hook の実行に jq が必要です。jq を入れてから実行してください。"}'
broken_jq_dir="$sandbox/broken-jq"
mkdir "$broken_jq_dir"
printf '#!/bin/sh\nexit 126\n' > "$broken_jq_dir/jq"
chmod +x "$broken_jq_dir/jq"
for path in /nonexistent "$broken_jq_dir"; do
  expect "policy blocks git push without a working jq ($path)" "2 $jq_required_reason" \
    "$(printf '{"tool_input":{"command":"git push origin feature"}}' |
      result_of env PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
  expect "policy allows installing jq without a working jq ($path)" "$allowed" \
    "$(printf '{"tool_input":{"command":"brew install jq"}}' |
      result_of env PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
  expect "json decision denies git push without a working jq ($path)" "$jq_required_decision" \
    "$(printf '{"toolCall":{"args":{"CommandLine":"git push origin feature"}}}' |
      PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
  expect "json decision denies an empty command without a working jq ($path)" "$missing_command_decision" \
    "$(printf '{"toolCall":{"args":{"CommandLine":""}}}' |
      PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
  expect "json decision allows installing jq without a working jq ($path)" '{"decision":"allow"}' \
    "$(printf '{"toolCall":{"args":{"CommandLine":"brew install jq"}}}' |
      PATH="$path" /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
done
# 実行対象と同じキーが別の場所にもあっても、指定の階層だけを判定する。
expect 'policy checks the actual command after metadata without jq' "2 $jq_required_reason" \
  "$(printf '%s' '{"metadata":{"command":"pwd"},"tool_input":{"command":"git push -f origin main"}}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy ignores nested tool input without jq' "$allowed" \
  "$(printf '%s' '{"metadata":[{"tool_input":{"command":"git push"}}],"tool_input":{"command":"brew install jq"}}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'json decision checks the actual command after metadata without jq' "$jq_required_decision" \
  "$(printf '%s' '{"toolCall":{"metadata":{"args":{"CommandLine":"pwd"}},"args":{"CommandLine":"git push -f origin main"}}}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
expect 'json decision ignores nested tool calls without jq' '{"decision":"allow"}' \
  "$(printf '%s' '{"metadata":{"toolCall":{"args":{"CommandLine":"git push"}}},"toolCall":{"args":{"CommandLine":"brew install jq"}}}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
# パスや直前のユーザー発言にある git と push では止めない。
expect 'policy ignores git and push in the working directory without jq' "$allowed" \
  "$(printf '{"cwd":"/work/github/web-push","tool_input":{"command":"brew install jq"}}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy ignores a trailing cwd without jq' "$allowed" \
  "$(printf '{"tool_input":{"command":"brew install jq"},"cwd":"/work/github/web-push"}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy ignores a trailing cwd after an array without jq' "$allowed" \
  "$(printf '{"tool_input":{"command":["brew","install","jq"]},"cwd":"/work/github/web-push"}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy ignores the user message after an array without jq' "$allowed" \
  "$(printf '{"tool_input":{"command":["brew","install","jq"]},"lastUserInput":"git push"}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy blocks a push in an array without jq' "2 $jq_required_reason" \
  "$(printf '{"tool_input":{"command":["git","push","origin","feature"]}}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy blocks git push with escaped quotes without jq' "2 $jq_required_reason" \
  "$(printf '{"tool_input":{"command":"git push -f \\"origin\\" main"},"cwd":"/tmp"}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy handles an escaped trailing backslash before a trailing cwd without jq' "$allowed" \
  "$(printf '{"tool_input":{"command":"echo \\\\"},"cwd":"/work/github/web-push"}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy rejects a renamed command key without jq' "$missing_command" \
  "$(printf '{"tool_input":{"cmd":"git push origin feature"}}' |
    result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
for payload in '{}' '{"command":"ls"}' '{"tool_input":{"metadata":{"command":"ls"}}}' \
  '{"tool_input":{"command":"ls","command":"git push"}}' '{"tool_input":{"command":"ls"},"tool_input":{}}' \
  '{"tool_input":{"command":"\u0067it push"}}' '{"tool_input":{"command":"ls"}}{}' \
  '{"tool_input":{"command":""}}' '{"tool_input":{"command":[]}}' '{"tool_input":{"command":[""," "]}}'; do
  expect "policy rejects an invalid command payload without jq: $payload" "$missing_command" \
    "$(printf '%s' "$payload" | result_of env PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-policy.sh")"
done
for payload in '{}' '{"CommandLine":"ls"}' '{"toolCall":{"CommandLine":"ls"}}' \
  '{"toolCall":{"args":{"CommandLine":"ls"},"args":{"CommandLine":"git push"}}}' \
  '{"toolCall":{"args":{"commandLine":"brew install jq"}}}' \
  '{"toolCall":{"args":{"CommandLine":""}}}'; do
  expect "json decision denies an invalid command payload without jq: $payload" "$missing_command_decision" \
    "$(printf '%s' "$payload" | PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
done
expect 'json decision ignores a trailing cwd without jq' '{"decision":"allow"}' \
  "$(printf '{"toolCall":{"args":{"CommandLine":"brew install jq"}},"cwd":"/work/github/web-push"}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
expect 'json decision ignores the user message without jq' '{"decision":"allow"}' \
  "$(printf '{"toolCall":{"args":{"CommandLine":"brew install jq"}},"lastUserInput":"git push"}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
expect 'json decision checks a command after the user message without jq' "$jq_required_decision" \
  "$(printf '{"lastUserInput":"ok","toolCall":{"args":{"CommandLine":"git push origin feature"}}}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"
expect 'json decision blocks git push with escaped quotes without jq' "$jq_required_decision" \
  "$(printf '{"toolCall":{"args":{"CommandLine":"git push \\"origin\\" feature"}},"cwd":"/tmp"}' |
    PATH=/nonexistent /bin/bash "$hooks_dir/pre-tool-use-json-decision.sh")"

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

# 設定が hook を呼ぶ書き方を変えると、エージェントは何も知らせずに hook を無効にする。
repository_root="$(cd "$hooks_dir/../.." && pwd)"
expect_hook() {
  local config="$1" group="$2" event="$3" matcher="$4" root="$5" script="$6"
  local command="/usr/bin/env bash \"$root/.agents/hooks/$script\""
  expect "$config $event $matcher $script" yes "$(
    jq -se --arg group "$group" --arg event "$event" --arg matcher "$matcher" --arg command "$command" '
      length == 1 and any(.[0][$group][$event][];
        (.matcher // "") == $matcher and
        any(.hooks[]; .type == "command" and .command == $command))
    ' "$repository_root/$config" >/dev/null && echo yes || echo no
  )"
}

git_root='$(git rev-parse --show-toplevel)'
for config in .claude/settings.json .codex/hooks.json; do
  root="$git_root"
  if [ "$config" = .claude/settings.json ]; then root='$CLAUDE_PROJECT_DIR'; fi
  expect_hook "$config" hooks PreToolUse '^Bash$' "$root" pre-tool-use-policy.sh
  expect_hook "$config" hooks Stop '' "$root" stop-verify.sh
done
expect_hook .agents/hooks.json command-policy PreToolUse run_command "$git_root" pre-tool-use-json-decision.sh

for config in .claude/settings.json .codex/hooks.json .agents/hooks.json; do
  referenced_scripts="$(grep -o '\.[A-Za-z]*/hooks/[A-Za-z0-9_-]*\.sh' "$repository_root/$config" | sort -u)"
  expect "$config refers to a hook script" yes "$([ -n "$referenced_scripts" ] && echo yes || echo no)"
  for script in $referenced_scripts; do
    expect "$config: $script exists" yes "$([ -f "$repository_root/$script" ] && echo yes || echo no)"
  done
done

# スキルの正本はどれも Claude Code で読めること。
for source_file in "$repository_root"/.agents/skills/*/SKILL.md; do
  skill="$(basename "$(dirname "$source_file")")"
  expect ".claude/skills/$skill target" "../../.agents/skills/$skill" \
    "$(readlink "$repository_root/.claude/skills/$skill")"
done

# 引数の glob を hook の作業ディレクトリのファイル名に展開しない（展開すると m* が mfeature になり見逃す）。
glob_dir="$sandbox/glob"
mkdir -p "$glob_dir"
touch "$glob_dir/mfeature"
expect 'policy does not expand globs against files in its working directory' "2 $blocked_reason" \
  "$(cd "$glob_dir" && result_of run_policy 'git push -f origin m*')"

# e2e / e2e-web CLI を直接実行するときはテレメトリ抑止が必須。npm run test:e2e* や引用・heredoc 内の文言は通す。
telemetry_blocked_reason='Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
expect_telemetry_both() {
  local decision="$1" command="$2" expected="$allowed"
  [ "$decision" = allow ] || expected="2 $telemetry_blocked_reason"
  expect "policy telemetry: $decision: $command" "$expected" "$(result_of run_policy "$command")"
  expect "json decision telemetry: $decision: $command" "$decision" "$(json_decision "$command")"
}

on_branch feature
expect_telemetry_both deny 'npx e2e run'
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
expect_telemetry_both deny 'git push origin feature && npx e2e run'
expect_telemetry_both allow 'E2E_TELEMETRY_DISABLED=1 npx e2e run'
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
expect_telemetry_both allow 'git push origin feature && E2E_TELEMETRY_DISABLED=1 npx e2e run'

expect 'json decision passes on the reason for a telemetry denial' \
  "$(jq -cn --arg reason "$telemetry_blocked_reason" '{decision: "deny", reason: $reason}')" \
  "$(run_json_decision 'npx e2e run')"
expect 'policy blocks e2e given as an array' "2 $telemetry_blocked_reason" \
  "$(jq -cn '{tool_input: {command: ["npx", "e2e", "run"]}}' | result_of bash "$hooks_dir/pre-tool-use-policy.sh")"
expect 'policy allows e2e with the opt-out given as an array' "$allowed" \
  "$(jq -cn '{tool_input: {command: ["env", "E2E_TELEMETRY_DISABLED=1", "npx", "e2e", "run"]}}' |
    result_of bash "$hooks_dir/pre-tool-use-policy.sh")"

# 終了コード、標準出力、標準エラーを 1 行で返す。
run_stop() {
  local output
  output="$(cd "${2:-$repository}" && bash "$hooks_dir/stop-verify.sh" <<< "$1" 2>"$sandbox/stop.err")"
  echo "$?|$output|$(<"$sandbox/stop.err")"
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

# 作業ツリーで解消しても、ステージに残っていれば止める。
printf 'resolved\n' > "$repository/file.txt"
expect 'stop-verify blocks staged markers' "2||$unresolved" "$(run_stop "$first_stop")"
git -C "$repository" add file.txt
expect 'stop-verify passes after restaging' '0||' "$(run_stop "$first_stop")"
expect 'stop-verify passes after resolution on retry' '0||' "$(run_stop "$next_stop")"

mkdir "$repository/sub"
for marker in '<<<<<<< HEAD' '>>>>>>> topic' '||||||| base' '<<<<<<<' '>>>>>>>' $'<<<<<<< HEAD\n======='; do
  printf '%s\n' "$marker" > "$repository/file.txt"
  expect "stop-verify blocks $marker outside the current directory" "2||$unresolved" \
    "$(run_stop "$first_stop" "$repository/sub")"
done
printf 'resolved\n<<<<<<<<\n<<<<<<<HEAD\n<<<<<< HEAD\n========\n>>>>>>>main\n|||||||base\n' > "$repository/file.txt"
expect 'stop-verify allows similar text' '0||' "$(run_stop "$first_stop")"
printf 'resolved\n' > "$repository/file.txt"

mkdir -p "$repository/node_modules/pkg"
printf '<<<<<<< HEAD\n' > "$repository/node_modules/pkg/index.js"
expect 'stop-verify ignores untracked markers under node_modules' '0||' "$(run_stop "$first_stop")"
git -C "$repository" add -f node_modules/pkg/index.js
expect 'stop-verify ignores staged markers under node_modules' '0||' "$(run_stop "$first_stop")"
git -C "$repository" rm -q -f --cached node_modules/pkg/index.js
rm -rf "$repository/node_modules"

# 未追跡ファイルに残ったマーカーも止める。名前の空白・引用符・先頭の :・非 ASCII でも見逃さない。
git -C "$repository" config core.quotepath true
for name in untracked.txt 'my file.md' "it's.md" ':glob.md' '日本語.md'; do
  printf '<<<<<<< HEAD\n' > "$repository/$name"
  expect "stop-verify blocks markers in an untracked file named $name" "2||$unresolved" \
    "$(run_stop "$first_stop")"
  rm "$repository/$name"
done
expect 'stop-verify passes after the untracked files are removed' '0||' "$(run_stop "$first_stop")"

# ======= は Markdown の見出し下線にもなるので、追跡前・ステージ・追跡中のどれでも、単独では止めない。
printf 'Title\n=======\n' > "$repository/heading.md"
expect 'stop-verify ignores an untracked heading underline' '0||' "$(run_stop "$first_stop")"
git -C "$repository" add heading.md
expect 'stop-verify ignores a staged heading underline' '0||' "$(run_stop "$first_stop")"
git -C "$repository" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false \
  -c core.hooksPath=/dev/null commit -q -m heading
expect 'stop-verify ignores a tracked heading underline' '0||' "$(run_stop "$first_stop")"

printf 'invalid\n' > "$sandbox/bad-index"
expect 'stop-verify reports an unreadable index' "2||$check_failed" \
  "$(GIT_INDEX_FILE="$sandbox/bad-index" run_stop "$first_stop")"
expect 'stop-verify reports a failed check on retry' "0|{\"systemMessage\":\"$check_failed\"}|" \
  "$(GIT_INDEX_FILE="$sandbox/bad-index" run_stop "$next_stop")"

[ "$failures" -eq 0 ]
