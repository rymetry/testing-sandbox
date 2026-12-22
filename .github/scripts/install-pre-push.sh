#!/usr/bin/env bash
set -euo pipefail

# git config だけが参照する変数。残すと Git が実際に使う core.hooksPath を見落とす。
unset GIT_CONFIG
# 相対パスへの cd が別の場所に移動するのを防ぐ。
unset CDPATH

unavailable() {
  echo "pre-push: 未導入。$1" >&2
  echo "${2:-原因を解消し、bash .github/scripts/install-pre-push.sh を実行してください。}" >&2
  exit 1
}

case "$#:${1-}" in
  0:|1:--check) ;;
  *) echo '使い方: bash .github/scripts/install-pre-push.sh [--check]' >&2; exit 2 ;;
esac

# $(...) は末尾の改行を除くため、改行で終わる名前を x で保つ。
root=$(git rev-parse --show-toplevel && printf x) || unavailable 'リポジトリのルートを確認できません。'
root=${root%$'\nx'}
# ルートへは移動しない。GIT_DIR が相対パスだと、移動した先で別のリポジトリを指す。
source_hook=$root/.agents/hooks/pre-push
combine='両方に同じ引数（"$@"）と標準入力を渡し、どちらかが失敗したら push を止めてください。'
if git config --get core.hooksPath >/dev/null; then
  unavailable 'core.hooksPath が設定されています。' \
    "既存の設定を保ち、指定先に .agents/hooks/pre-push を手動で導入してください。ほかのリポジトリと共有する指定先なら、このリポジトリのときだけ呼び出してください。既存の hook があれば、$combine"
elif [[ $? != 1 ]]; then
  unavailable 'core.hooksPath の設定を確認できません。'
fi

# 確認後に core.hooksPath が変わっても、共有の hooks ディレクトリには書き込まない。
common=$(git rev-parse --git-common-dir && printf x) || unavailable 'Git の hooks ディレクトリを確認できません。'
common=${common%$'\nx'}
hooks=$common/hooks
target=$hooks/pre-push
[[ -f "$source_hook" && ! -L "$source_hook" ]] || unavailable "正本 $source_hook が通常ファイルではありません。"
[[ ! -L "$hooks" && ! -L "$target" ]] || unavailable 'hooks または pre-push がシンボリックリンクです。リンク先を確認し、README の手順で手動で統合してください。'

if [[ ! -e "$target" ]]; then
  [[ $# == 0 ]] || unavailable "$target がありません。"
  (
    # 移動後に確認し、途中で hooks がリンクに替わってもリンク先に書き込まない。
    # -P がないと、リンク経由の現在地では .. が Git と違う場所を指す。
    cd -P "$common" && mkdir -p hooks && cd ./hooks && [[ .. -ef "$OLDPWD" ]] || exit 1
    tmp=$(mktemp -d ./.install.XXXXXX) || exit 1
    trap 'rm -rf "$tmp"' EXIT
    # 並行して別の hook が作られても上書きしない。
    install -m 755 "$source_hook" "$tmp/pre-push" && ln "$tmp/pre-push" ./
  ) || unavailable "$target を作成できません。"
fi

if [[ ! -f "$target" ]] || ! cmp -s "$source_hook" "$target"; then
  unavailable "既存の $target が正本と異なります。" \
    "以前の正本のコピーなら、差分を確認して退避し、再実行してください。別の hook なら .agents/hooks/pre-push と手動で統合し、$combine"
fi
[[ -x "$target" ]] || unavailable "$target に実行権限がありません。" "内容を確認し、手動で chmod +x \"$target\" を実行してください。"
[[ "$(git rev-parse --git-path hooks)" -ef "$hooks" ]] || unavailable "Git が $hooks を参照していません。core.hooksPath を確認してください。"
echo "pre-push: 有効 ($target)"
