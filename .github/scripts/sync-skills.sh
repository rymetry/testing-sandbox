#!/usr/bin/env bash
# パッケージ同梱のエージェントスキルとライセンス表記を .agents/skills/ へ写す。
# --check を付けると写さず、ずれがあれば終了コード 1 を返す。
set -euo pipefail
# CDPATH があると、cd が移動先を標準出力に書いたり、別の場所へ移動したりする。
unset CDPATH

script_dir="$(cd "$(dirname "$0")" && pwd)"
cd "$(cd "$script_dir/../.." && pwd)"

# パッケージごとに、スキルの直下へ重ねるパッケージ直下のライセンス表記、写すスキル、
# 同梱されているが写さないと決めたスキルを、それぞれ空白区切りで書く。
# 写すスキルは明示する。同梱されたものをすべて写すと、同じ名前のこのリポジトリのスキルを上書きする。
each_package() {
  "$1" node_modules/e2e 'LICENSE NOTICE' 'e2e' ''
  "$1" node_modules/@mizchi/mutator 'LICENSE' 'mutator mutation-test-loop' ''
}

fail() {
  echo "sync-skills: $1" >&2
  exit 1
}

is_listed_skill() {
  local target="$1" item
  shift
  for item in "$@"; do
    if [ "$item" = "$target" ]; then
      return 0
    fi
  done
  return 1
}

# 未定義の変数を読むなどして bash 自身が中断すると、bash 3.2 は EXIT trap の最後のコマンドの終了コードで終わる。
# 最後まで進んだときだけ成功で終わらせる。
completed=false
stage_root=''
cleanup() {
  if [ -n "$stage_root" ] && [ -d "$stage_root" ]; then
    chmod -R u+w "$stage_root" 2>/dev/null || true
    rm -rf "$stage_root"
  fi
  "$completed" || exit 1
}
trap cleanup EXIT

if [ "$#" -eq 0 ]; then
  check_only=false
elif [ "$#" -eq 1 ] && [ "$1" = "--check" ]; then
  check_only=true
else
  fail "引数は --check だけを受け付けます: $*"
fi

skills_seen=''

validate_package() {
  local package="$1" notices="$2" skills_to_sync="$3" skills_to_skip="$4"
  local notice entry name skill bundled

  [ -d "$package/skills" ] || fail "$package/skills がありません。先に npm ci を実行してください。"
  for notice in $notices; do
    [ -f "$package/$notice" ] || fail "$package/$notice がありません。"
  done

  # 一覧にないスキルや想定外のエントリは自動では写さない。エージェントへの指示が増えるため、中身を確認して決める。
  shopt -s dotglob nullglob
  local bundled_entries=("$package"/skills/*)
  shopt -u dotglob nullglob
  for entry in ${bundled_entries[@]+"${bundled_entries[@]}"}; do
    name="$(basename "$entry")"
    if [ ! -d "$entry" ] || [ -L "$entry" ]; then
      fail "$package/skills に想定外のエントリ $name があります。パッケージ構成の変化を確認してください。"
    fi
    # shellcheck disable=SC2086
    if ! is_listed_skill "$name" $skills_to_sync $skills_to_skip; then
      fail "$package に一覧にないスキル $name が同梱されています。中身を確認し、このスクリプトの一覧の写すスキルか写さないスキルに足してください。"
    fi
  done

  for skill in $skills_to_sync; do
    # 写し先は名前ごとに 1 つなので、同じ名前を 2 度写すと後のものが前の写しに混ざる。
    case " $skills_seen " in
      *" $skill "*) fail "スキル $skill を写す設定が重複しています（${package}）。このスクリプトの一覧を直してください。" ;;
    esac
    skills_seen="$skills_seen $skill"
    bundled="$package/skills/$skill"
    if [ ! -d "$bundled" ] || [ -L "$bundled" ]; then
      fail "$skill が $package に同梱されていません。名前の変更か削除を確認し、写しとこの一覧を直してください。"
    fi
    # SKILL.md のないディレクトリを写すと、写しからスキルの本体が消える。
    if [ ! -f "$bundled/SKILL.md" ] || [ -L "$bundled/SKILL.md" ]; then
      fail "$bundled/SKILL.md がありません。パッケージ構成の変化を確認してください。"
    fi
    # パッケージ直下のライセンス表記をスキル直下へ重ねるため、同名ファイルが同梱側に増えたら上書きせず止める。
    for notice in $notices; do
      if [ -e "$bundled/$notice" ] || [ -L "$bundled/$notice" ]; then
        fail "$bundled/$notice がパッケージ同梱スキル内に既に存在します。パッケージ直下の $notice との扱いを確認してください。"
      fi
    done
  done
}

# パスのうち、既にあるディレクトリまでを existing_dir に、まだない残りを missing_rest に入れる。
split_existing() {
  existing_dir="$1"
  missing_rest=''
  while [ ! -d "$existing_dir" ]; do
    missing_rest="/$(basename "$existing_dir")$missing_rest"
    existing_dir="$(dirname "$existing_dir")"
  done
}

# リンクを置く場所が写しを置く場所と重なると、写したディレクトリの中にリンクができる。
validate_layout() {
  local dir copies copies_rest links links_rest overlap=false

  for dir in .agents .agents/skills .claude .claude/skills; do
    if { [ -e "$dir" ] || [ -L "$dir" ]; } && [ ! -d "$dir" ]; then
      fail "$dir がディレクトリではありません。"
    fi
  done

  split_existing .agents/skills
  copies="$existing_dir"
  copies_rest="$missing_rest"
  split_existing .claude/skills
  links_rest="$missing_rest"
  links="$(cd -P "$existing_dir" && pwd -P)" || fail "$existing_dir を開けません。"
  # 祖先を / までたどるので、取得した場所が、調べたいディレクトリを指す絶対パスであることを確かめる。
  if [ "${links#/}" = "$links" ] || [ ! "$links" -ef "$existing_dir" ]; then
    fail "$existing_dir の場所を確かめられません。"
  fi

  # 大文字と小文字を区別しないボリュームでは、同じ場所でも表記が違うことがある。既にあるディレクトリは実体で比べる。
  if [ -n "$copies_rest" ]; then
    # 写しを置く場所がまだなければ、その中に既にあるディレクトリもない。重なるのは、まだない部分が同じ道筋のときだけ。
    if [ "$links" -ef "$copies" ]; then
      case "$links_rest/" in
        "$copies_rest/"*) overlap=true ;;
      esac
    fi
  else
    while :; do
      if [ "$links" -ef "$copies" ]; then
        overlap=true
        break
      fi
      [ "$links" != / ] || break
      links="$(dirname "$links")"
    done
  fi

  if "$overlap"; then
    fail "リンクを置く .claude/skills が、写しを置く .agents/skills と同じ場所か、その中にあります。"
  fi
}

validate_destination() {
  local skills_to_sync="$3"
  local skill copy link link_target

  for skill in $skills_to_sync; do
    copy=".agents/skills/$skill"
    link=".claude/skills/$skill"
    link_target="../../.agents/skills/$skill"

    if "$check_only"; then
      if [ ! -d "$copy" ] || [ -L "$copy" ]; then
        fail "$copy がありません。bash .github/scripts/sync-skills.sh を実行してください。"
      fi
    elif [ -L "$copy" ] || { [ -e "$copy" ] && [ ! -d "$copy" ]; }; then
      fail "$copy がディレクトリではありません。"
    fi

    # 写すときは、何もない場所にだけリンクを作る。
    if "$check_only" || [ -e "$link" ] || [ -L "$link" ]; then
      if [ "$(readlink "$link" 2>/dev/null || true)" != "$link_target" ]; then
        fail "$link が $link_target へのシンボリックリンクではありません。"
      fi
    fi
  done
}

stage_package() {
  local package="$1" notices="$2" skills_to_sync="$3"
  local skill notice stage

  for skill in $skills_to_sync; do
    stage="$stage_root/$skill"
    mkdir "$stage"
    rsync -a "$package/skills/$skill/" "$stage/"
    chmod -R u+w "$stage"
    for notice in $notices; do
      install -m 644 "$package/$notice" "$stage/$notice"
    done
  done
}

apply_package() {
  local skills_to_sync="$3"
  local skill copy link link_target stage

  for skill in $skills_to_sync; do
    copy=".agents/skills/$skill"
    link=".claude/skills/$skill"
    link_target="../../.agents/skills/$skill"
    stage="$stage_root/$skill"

    if "$check_only"; then
      # リンクをたどらずに比べる。たどると、同梱元を指すリンクに置き換わった写しも一致と判定する。
      if ! diff -ru --no-dereference "$stage" "$copy"; then
        fail "$copy がパッケージ同梱スキルと一致しません。bash .github/scripts/sync-skills.sh を実行してください。"
      fi
    else
      mkdir -p "$copy"
      chmod -R u+w "$copy"
      # サイズと更新時刻が同じで中身だけ違う写しも直すため、中身で比べる。
      rsync -ac --delete "$stage/" "$copy/"
      mkdir -p "$(dirname "$link")"
      if [ ! -L "$link" ]; then
        # 事前の検査の後にここへ何かができていたら、その中にリンクを作らずに止める。
        if [ -e "$link" ]; then
          fail "$link が $link_target へのシンボリックリンクではありません。"
        fi
        ln -s "$link_target" "$link"
      fi
    fi
  done
}

# パッケージと写し先の不備をすべて確かめ、全スキルの写す内容を用意してから、写し始める。
each_package validate_package
validate_layout
each_package validate_destination
stage_root="$(mktemp -d)"
each_package stage_package
each_package apply_package

completed=true
