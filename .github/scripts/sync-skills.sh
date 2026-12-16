#!/usr/bin/env bash
# パッケージ同梱のエージェントスキルとライセンス表記を .agents/skills/ へ写す。
# --check を付けると写さず、ずれがあれば終了コード 1 を返す。
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
cd "$(cd "$script_dir/../.." && pwd)"

package=node_modules/e2e
# 写すスキルは明示する。同梱されたものをすべて写すと、同じ名前のこのリポジトリのスキルを上書きする。
skills_to_sync=(e2e)
# 同梱されているが写さないと決めたスキルは、ここに書く。
skills_to_skip=()

fail() {
  echo "sync-skills: $1" >&2
  exit 1
}

is_listed_skill() {
  local target="$1" item
  for item in ${skills_to_sync[@]+"${skills_to_sync[@]}"} ${skills_to_skip[@]+"${skills_to_skip[@]}"}; do
    if [ "$item" = "$target" ]; then
      return 0
    fi
  done
  return 1
}

if [ "$#" -eq 0 ]; then
  check_only=false
elif [ "$#" -eq 1 ] && [ "$1" = "--check" ]; then
  check_only=true
else
  fail "引数は --check だけを受け付けます: $*"
fi

[ -d "$package/skills" ] || fail "$package/skills がありません。先に npm ci を実行してください。"
[ -f "$package/LICENSE" ] || fail "$package/LICENSE がありません。"
[ -f "$package/NOTICE" ] || fail "$package/NOTICE がありません。"

# 一覧にないスキルや想定外のエントリは自動では写さない。エージェントへの指示が増えるため、中身を確認して決める。
shopt -s dotglob nullglob
bundled_entries=("$package"/skills/*)
shopt -u dotglob nullglob
for entry in ${bundled_entries[@]+"${bundled_entries[@]}"}; do
  name="$(basename "$entry")"
  if [ ! -d "$entry" ] || [ -L "$entry" ]; then
    fail "$package/skills に想定外のエントリ $name があります。パッケージ構成の変化を確認してください。"
  fi
  if ! is_listed_skill "$name"; then
    fail "一覧にないスキル $name が同梱されています。中身を確認し、このスクリプトの skills_to_sync か skills_to_skip に足してください。"
  fi
done

stage_root="$(mktemp -d)"
cleanup() {
  if [ -d "$stage_root" ]; then
    chmod -R u+w "$stage_root" 2>/dev/null || true
    rm -rf "$stage_root"
  fi
}
trap cleanup EXIT

for skill in ${skills_to_sync[@]+"${skills_to_sync[@]}"}; do
  bundled="$package/skills/$skill"
  copy=".agents/skills/$skill"
  link=".claude/skills/$skill"
  link_target="../../.agents/skills/$skill"
  stage="$stage_root/$skill"

  if [ ! -d "$bundled" ] || [ -L "$bundled" ]; then
    fail "$skill がパッケージに同梱されていません。名前の変更か削除を確認し、写しとこの一覧を直してください。"
  fi

  # パッケージ直下の LICENSE / NOTICE をスキル直下へ重ねるため、同名ファイルが同梱側に増えたら上書きせず止める。
  if [ -e "$bundled/LICENSE" ] || [ -L "$bundled/LICENSE" ]; then
    fail "$bundled/LICENSE がパッケージ同梱スキル内に既に存在します。パッケージ直下の LICENSE との扱いを確認してください。"
  fi
  if [ -e "$bundled/NOTICE" ] || [ -L "$bundled/NOTICE" ]; then
    fail "$bundled/NOTICE がパッケージ同梱スキル内に既に存在します。パッケージ直下の NOTICE との扱いを確認してください。"
  fi

  mkdir -p "$stage"
  rsync -a "$bundled/" "$stage/"
  chmod -R u+w "$stage"
  install -m 644 "$package/LICENSE" "$stage/LICENSE"
  install -m 644 "$package/NOTICE" "$stage/NOTICE"

  if "$check_only"; then
    if [ ! -d "$copy" ] || [ -L "$copy" ]; then
      fail "$copy がありません。bash .github/scripts/sync-skills.sh を実行してください。"
    fi
    if ! diff -ru "$stage" "$copy"; then
      fail "$copy がパッケージ同梱スキルと一致しません。bash .github/scripts/sync-skills.sh を実行してください。"
    fi
  else
    if [ -L "$copy" ] || { [ -e "$copy" ] && [ ! -d "$copy" ]; }; then
      fail "$copy がディレクトリではありません。"
    fi
    mkdir -p "$copy"
    chmod -R u+w "$copy"
    rsync -a --delete "$stage/" "$copy/"
    mkdir -p "$(dirname "$link")"
    # 何もないときだけリンクを作る。ディレクトリがある場所に作ると、その中にリンクができる。
    [ -e "$link" ] || [ -L "$link" ] || ln -s "$link_target" "$link"
  fi

  if [ "$(readlink "$link" 2>/dev/null || true)" != "$link_target" ]; then
    fail "$link が $link_target へのシンボリックリンクではありません。"
  fi
done
