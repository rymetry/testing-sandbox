#!/usr/bin/env bash
# エージェントが普通に書く main への force push と main の削除、テレメトリ抑止なしの e2e CLI 直接実行を、実行前に止める。
# 意図して回避する書き方(エイリアス、eval、変数の展開など)は追わない。最後の守りは GitHub のブランチ保護に任せる。
set -uo pipefail

field=command
if [ "${1:-}" = --json-decision ]; then field=CommandLine; fi

allow() {
  if [ "$field" = CommandLine ]; then echo '{"decision":"allow"}'; fi
  exit 0
}

# JSON に埋め込む理由は固定文に限り、入力やコマンド出力を含めない。
deny() {
  if [ "$field" = CommandLine ]; then
    printf '{"decision":"deny","reason":"%s"}\n' "$1"
    exit 0
  fi
  echo "Blocked: ${1#Blocked: }" >&2
  exit 2
}

missing_command='hook が実行するコマンドを入力から取り出せませんでした。'
IFS= read -r -d '' input || true

# Antigravity では個別の指定があれば既定の cwd より優先する。
# 改行を含むコマンドと作業場所を一度に取り出すため、NUL で区切る。
if ! { IFS= read -r -d '' cwd && IFS= read -r -d '' command_line; } < <(
  jq -js --arg field "$field" '
    select(length == 1) | .[0] |
    (if $field == "CommandLine" then
       (.toolCall.args.Cwd | select(. != "")) // .cwd
     else .cwd end // ".") as $cwd |
    (if $field == "CommandLine" then .toolCall.args.CommandLine
     else .tool_input.command |
       if type == "array" and all(.[]; type == "string") then
         if any(.[]; test("\\S")) then @sh else "" end
       else . end
     end) |
    $cwd, "\u0000", (if type == "string" then gsub("\\\\\n"; " ") else "" end), "\u0000"
  ' <<<"$input" 2>/dev/null
); then
  if jq -n 1 >/dev/null 2>&1; then
    deny 'hook の入力を JSON として読めません。'
  fi

  # jq の導入前は Bash だけで指定の階層をたどる。キーが重複する場合や読めない形式は拒否する。
  string='"([^"\\[:cntrl:]]|\\(["\\/bfnrt]|u[[:xdigit:]]{4}))*"'
  scalar="$string|null|true|false|-?(0|[1-9][0-9]*)([.][0-9]+)?([Ee][+-]?[0-9]+)?"
  array="\\[[[:space:]]*($string([[:space:]]*,[[:space:]]*$string)*)?[[:space:]]*\\]"
  value="$string"
  if [ "$field" = command ]; then value="$string|$array"; fi

  take() {
    local pattern="^[[:space:]]*($1)[[:space:]]*"
    [[ $input =~ $pattern ]] || return 1
    input=${input:${#BASH_REMATCH[0]}}
  }

  # 引数は残りのキー。対象外のオブジェクトや配列は引数なしで読み飛ばす。
  read_container() {
    local key= seen=0 end='\}'
    if [ "$#" -eq 0 ] && take '\['; then
      end='\]'
    else
      take '\{' || deny "$missing_command"
    fi
    if take "$end"; then return; fi
    while true; do
      if [ "$end" = '\}' ]; then
        take '"([^"\\[:cntrl:]]*)"[[:space:]]*:' || deny "$missing_command"
        key=${BASH_REMATCH[2]}
      fi
      if [ "$#" -gt 0 ] && [ "$key" = "$1" ]; then
        [ "$seen" = 0 ] || deny "$missing_command"
        seen=1
        if [ "$#" -gt 1 ]; then
          read_container "${@:2}"
        else
          take "$value" || deny "$missing_command"
          command_line=${BASH_REMATCH[1]}
        fi
      elif [[ $input == '{'* || $input == '['* ]]; then
        read_container
      else
        take "$scalar" || deny "$missing_command"
      fi
      if take "$end"; then return; fi
      take ',' || deny "$missing_command"
    done
  }

  command_line=
  if [ "$field" = command ]; then
    read_container tool_input command
  else
    read_container toolCall args CommandLine
  fi
  # Unicode エスケープを含むコマンドは jq なしでは判定しない。
  [[ -z $input && $command_line != *'\u'* ]] || deny "$missing_command"
  empty='^([][",[:space:]]|\\[ntr])*$'
  if [[ $command_line =~ $empty ]]; then deny "$missing_command"; fi
  if [[ $command_line == *git*push* ]]; then
    deny 'hook の実行に jq が必要です。jq を入れてから実行してください。'
  fi
  allow
fi

[[ $command_line =~ [^[:space:]] ]] || deny "$missing_command"

branch_changed=0
split_reason='Blocked: ブランチ切り替え後の宛先を確認できません。切り替えと force push を別々に実行してください。'

# 送信元だけが指定された場合、Git は完全な参照名で最初に一致する設定を使う。
map_source() {
  local word="$1" settings="$2" mode="$3" ref spec src dst part branch upstream remote_name
  case "$word" in
    refs/*) ref=$word ;;
    heads/*|tags/*) ref="refs/$word" ;;
    *)
      ref="refs/heads/$word"
      if [[ -n $settings ]] && git -C "$cwd" show-ref --verify --quiet "refs/tags/$word"; then
        ref="refs/tags/$word"
      fi ;;
  esac
  while IFS= read -r spec; do
    [[ $spec == *:* && $spec != : && $spec != +: ]] || continue
    src=${spec#+}
    src=${src%:*}
    [[ $ref == $src ]] || continue
    dst=${spec##*:}
    if [[ $src == *'*'* ]]; then
      part=${ref#"${src%%\**}"}
      part=${part%"${src#*\*}"}
      dst=${dst/\*/$part}
    fi
    if [[ $spec == +* ]]; then dst="+$dst"; fi
    printf '%s\n' "$dst"
    return
  done <<<"$settings"

  if [[ $mode == upstream || $mode == tracking ]] && [[ $ref == refs/heads/* ]]; then
    # Git は追跡先が一つに決まる場合だけ、指定されたブランチの宛先を変更する。
    branch=${ref#refs/heads/}
    remote_name="$("${query[@]}" config --get --default '' "branch.$branch.remote")" || return 1
    upstream="$("${query[@]}" config --get-all "branch.$branch.merge")" || [ "$?" = 1 ] || return 1
    if [[ -n $remote_name && -n $upstream && $upstream != *$'\n'* ]]; then
      word=$upstream
    fi
  fi
  printf '%s\n' "$word"
}

# check_command の refspecs を、コマンドで省略された宛先と強制指定を補った形にする。
resolve_refspecs() {
  local remote="$1" force="$2" bulk="$3" branch= key settings mode= remotes mirror i word
  local sources=()
  if (( ${#refspecs[@]} )); then
    for i in "${!refspecs[@]}"; do
      case "${refspecs[i]}" in *:*|+*|^*|HEAD|@|*'$'*|*'*'*) continue ;; esac
      sources+=("$i")
    done
    (( ${#sources[@]} )) || return 0
  fi
  if [ -z "$remote" ]; then
    branch="$(git -C "$cwd" branch --show-current)" || return 1
    for key in "branch.$branch.pushRemote" remote.pushDefault "branch.$branch.remote"; do
      remote="$("${query[@]}" config --get --default '' "$key")" || return 1
      [ -z "$remote" ] || break
    done
    if [ -z "$remote" ]; then
      remotes="$("${query[@]}" remote)" || return 1
      case "$remotes" in ''|*$'\n'*) remote=origin ;; *) remote="$remotes" ;; esac
    fi
  fi

  if [ "${#refspecs[@]}" = 0 ]; then
    mirror="$("${query[@]}" config --type=bool --get --default false "remote.$remote.mirror")" || return 1
    # mirror 設定は --all や --tags と併用しても他の参照を上書き・削除する。
    if [ "$mirror" = true ]; then refspecs=('+refs/*'); return; fi
    if [ -n "$bulk" ]; then refspecs=("$bulk"); return; fi
  fi
  settings="$("${query[@]}" config --get-all "remote.$remote.push")" || [ "$?" = 1 ] || return 1
  if [[ -n $settings && ${#refspecs[@]} == 0 ]]; then
    while IFS= read -r word; do refspecs+=("$word"); done <<<"$settings"
    return
  fi
  if [ "$force" = 1 ]; then
    mode="$("${query[@]}" config --get --default simple push.default)" || return 1
  fi
  if [ "${#refspecs[@]}" = 0 ]; then
    case "$mode" in
      matching) refspecs=(:) ;;
      upstream|tracking)
        branch="${branch:-$(git -C "$cwd" branch --show-current)}"
        [ -n "$branch" ] || return 1
        refspecs=("$("${query[@]}" config --get --default HEAD "branch.$branch.merge")") || return 1 ;;
      *) refspecs=(HEAD) ;;
    esac
    return
  fi

  for i in "${sources[@]}"; do
    refspecs[i]="$(map_source "${refspecs[i]}" "$settings" "$mode")" || return 1
  done
}

# 切り替え先の pushRemote は現在のブランチからは分からない。
may_force_after_switch() {
  local mirrors
  "${query[@]}" config --get-regexp '^remote\..*\.push$' '^[+]' >/dev/null && return 0
  [ "$?" = 1 ] || return 0
  if mirrors="$("${query[@]}" config --type=bool --get-regexp '^remote\..*\.mirror$')"; then
    [[ $mirrors$'\n' == *' true'$'\n'* ]]
  else
    [ "$?" != 1 ]
  fi
}

check_command() {
  local state=start force=0 delete=0 remote= repo_option= bulk= word destination current_branch= i
  local refspecs=() query=(git -C "$cwd")
  for word in "$@"; do
    case "$state" in
      start)
        case "${word##*/}" in
          git) state=git ;;
          sh|bash|zsh) state=shell ;;
        esac
        ;;
      shell)
        case "$word" in --*) ;; -*c*) state=script ;; esac
        ;;
      script)
        [ "$word" = -- ] && continue
        check_line <<<"$word"
        return ;;
      git)
        case "$word" in
          -C|--git-dir|--work-tree|--namespace|--config-env|--attr-source|--shallow-file) state=git_option_value ;;
          -c) state=git_config ;;
          -*) ;;
          push) state=push ;;
          switch|checkout) branch_changed=1; return ;;
          # コミットメッセージなど、push 以外のサブコマンドの引数は判定しない。
          *) return ;;
        esac
        ;;
      git_config)
        # Git の設定名は大文字小文字を区別しない。
        shopt -s nocasematch
        case "$word" in
          push.default=*|remote.*.push=*|remote.*.mirror=*|remote.*.mirror|remote.pushdefault=*|branch.*.remote=*|branch.*.pushremote=*|branch.*.merge=*)
            query+=(-c "$word") ;;
        esac
        shopt -u nocasematch
        state=git
        ;;
      git_option_value) state=git ;;
      repo_value) repo_option="$word"; state=push ;;
      push_option_value) state=push ;;
      push)
        # Git は長いオプションの一意な省略形も受け付ける(--de は --delete、--m は --mirror、--b は --branches など)。
        case "$word" in
          --force-i*) ;;
          --force-w*=*)
            # 参照名付きの lease は他の宛先を強制更新しない。
            destination=${word#*=}
            case "${destination%%:*}" in main|heads/main|refs/heads/main|*\$*) force=1 ;; esac
            ;;
          --force*) force=1 ;;
          # 削除も履歴を失う点で force push と同じに扱う。
          --de*) delete=1 ;;
          # --prune はリモートにしかないブランチを消す。
          --pru*) force=1 ;;
          # --mirror は force なしでも上書きする。
          --al*|--b*) bulk='refs/heads/*' ;;
          --m*) refspecs+=('+refs/*') ;;
          --ta*) bulk='refs/tags/*' ;;
          --rep*=*) repo_option="${word#*=}" ;;
          --rep*) state=repo_value ;;
          --*=*) ;;
          -o|--pu*|--recu*|--e|--ex*|--rece*) state=push_option_value ;;
          --*) ;;
          # -fo は次の引数を、-ofoo は foo を push オプションの値にする。
          -*)
            case "${word%%o*}" in *f*) force=1 ;; esac
            case "${word%%o*}" in *d*) delete=1 ;; esac
            if [ -z "${word#*o}" ]; then state=push_option_value; fi
            ;;
          *)
            # 最初の位置引数はリモートで、refspec はその後に続く。
            if [ -z "$remote" ]; then remote="$word"; else refspecs+=("$word"); fi
            ;;
        esac
        ;;
    esac
  done

  [ "$state" = push ] || return
  remote=${remote:-$repo_option}
  # --delete の引数は消す宛先の名前。送信元のない refspec に直し、設定からの宛先の補完を受けないようにする。
  if [[ $delete == 1 && ${#refspecs[@]} != 0 ]]; then
    for i in "${!refspecs[@]}"; do refspecs[i]=":${refspecs[i]##*:}"; done
  fi
  if [[ $branch_changed == 1 && ${#refspecs[@]} == 0 ]]; then
    if [[ $force == 1 && -z $bulk ]] || { [ -z "$remote" ] && may_force_after_switch 2>/dev/null; }; then
      deny "$split_reason"
    fi
  fi
  resolve_refspecs "$remote" "$force" "$bulk" 2>/dev/null ||
    deny 'Git の送信先を確認できません。リモートと宛先を明示してください。'

  # 除外は指定順に関係なく、送信先の完全な参照名に対して適用される。
  for word in "${refspecs[@]}"; do
    if [[ $word == ^* && refs/heads/main == ${word#^} ]]; then return; fi
  done

  # --force はすべての refspec に、先頭の + はその refspec だけに効く。:main のように送信元のない refspec は宛先を消す。
  for word in "${refspecs[@]}"; do
    [[ $force == 1 || $word == +* || $word == :?* ]] || continue
    word="${word#+}"
    destination="${word##*:}"
    # : はリモートにも同名のブランチがあるものを一括で送る。
    if [ "$word" = : ]; then destination='*'; fi
    case "$destination" in
      HEAD|@|*\$*)
        if [ "$branch_changed" = 1 ]; then
          deny "$split_reason"
        fi
        # 同名のタグがあると symbolic-ref --short は heads/main になる。ブランチが不明なら main とみなす。
        current_branch="${current_branch:-$(git -C "$cwd" branch --show-current 2>/dev/null)}"
        destination="${current_branch:-main}"
        ;;
    esac
    if [[ refs/heads/main == $destination || heads/main == $destination || main == $destination ]]; then
      deny 'Blocked: force push to main is not allowed.'
    fi
  done
}

# 引用符内の空白や # は引数の一部。コマンドを評価せずに単語の境界だけを読む。
check_line() {
  local word quote= ch redirect= args=() end="${1-}"
  while IFS= read -r -n 1 ch; do
    # コマンド置換は内側を検査してから、元の引数の続きに戻る。
    if [[ $quote != "'" ]]; then
      if [[ $ch == '(' && ${word-} == *'$' ]]; then check_line ')'; continue; fi
      if [[ $ch == '`' && $end != '`' ]]; then word+='$'; check_line '`'; continue; fi
    fi
    if [[ -n $quote && -n $ch ]]; then
      if [ "$ch" = "$quote" ]; then quote=; continue; fi
      if [[ $quote == "'" || $ch != '\' ]]; then word+="$ch"; continue; fi
    fi
    case "$ch" in
      "'"|'"') quote="$ch"; word=${word-}; continue ;;
      '\') IFS= read -r -n 1 ch; word+="$ch"; continue ;;
      '#')
        if [[ ${word+x} ]]; then word+="$ch"; continue; fi
        IFS= read -r _ ;;
      '>'|'<')
        # 2>&1 や > file などのリダイレクト先は refspec に含めない。
        if [[ ${word-} == *[!0-9]* ]]; then args+=("$word"); fi
        unset word; redirect=1; continue ;;
      '&') if [[ $redirect && ! ${word+x} ]]; then word+="$ch"; continue; fi ;;
      ''|'|'|';'|'('|')'|'`'|[[:space:]]) ;;
      *) word+="$ch"; continue ;;
    esac
    if [[ ${word+x} ]]; then
      if [[ ! $redirect ]]; then args+=("$word"); fi
      unset word; redirect=
    fi
    [[ $ch == [[:space:]] ]] && continue
    if (( ${#args[@]} )); then
      check_command "${args[@]}"
    fi
    [[ -n $end && $ch == "$end" ]] && return
    args=()
    quote= redirect=
  done
}

is_truthy_opt_out() {
  case "$1" in
    ''|0|[Ff][Aa][Ll][Ss][Ee]) return 1 ;;
    *) return 0 ;;
  esac
}

# export / unset による同一コマンドライン内のテレメトリ抑止状態の引き継ぎを追う。
exported_e2e_disabled=0
exported_dnt=0

# 単純コマンド 1 つ分の単語を受け取り、テレメトリ抑止なしで e2e / e2e-web CLI を直接起動するなら 0 を返す。
is_e2e_without_telemetry_opt_out() {
  local state=cmd e2e_disabled="$exported_e2e_disabled" dnt="$exported_dnt" word
  for word in "$@"; do
    case "$state" in
      cmd)
        case "$word" in
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then e2e_disabled=1; else e2e_disabled=0; fi
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then dnt=1; else dnt=0; fi
            ;;
          [A-Za-z_][A-Za-z0-9_]*=*) ;;
          export) state=export ;;
          unset) state=unset ;;
          env) state=env ;;
          command|exec|time|if|then|elif|else|do|while|until|'!'|'{') ;;
          npx|*/npx) state=npx ;;
          npm|*/npm) state=npm ;;
          e2e|*/e2e|e2e-web|*/e2e-web)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          *) return 1 ;;
        esac
        ;;
      export)
        case "$word" in
          -*) ;;
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then exported_e2e_disabled=1; else exported_e2e_disabled=0; fi
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then exported_dnt=1; else exported_dnt=0; fi
            ;;
        esac
        ;;
      unset)
        case "$word" in
          -*) ;;
          E2E_TELEMETRY_DISABLED) exported_e2e_disabled=0 ;;
          DO_NOT_TRACK) exported_dnt=0 ;;
        esac
        ;;
      env)
        case "$word" in
          -i|-) e2e_disabled=0; dnt=0 ;;
          -u|--unset) state=env_unset ;;
          --unset=E2E_TELEMETRY_DISABLED) e2e_disabled=0 ;;
          --unset=DO_NOT_TRACK) dnt=0 ;;
          -C|-S|-P|--chdir|--split-string) state=env_opt_val ;;
          -*) ;;
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then e2e_disabled=1; else e2e_disabled=0; fi
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then dnt=1; else dnt=0; fi
            ;;
          [A-Za-z_][A-Za-z0-9_]*=*) ;;
          npx|*/npx) state=npx ;;
          npm|*/npm) state=npm ;;
          e2e|*/e2e|e2e-web|*/e2e-web)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          *) return 1 ;;
        esac
        ;;
      env_unset)
        case "$word" in
          E2E_TELEMETRY_DISABLED) e2e_disabled=0 ;;
          DO_NOT_TRACK) dnt=0 ;;
        esac
        state=env
        ;;
      env_opt_val) state=env ;;
      npm)
        case "$word" in
          --prefix|-C|--userconfig|--cache) state=npm_opt_val ;;
          -*) ;;
          exec|x) state=npx ;;
          *) return 1 ;;
        esac
        ;;
      npm_opt_val) state=npm ;;
      npx)
        case "$word" in
          -p|--package|-c|--call|--workspace|-w|--prefix) state=npx_opt_val ;;
          --) state=npx_cmd ;;
          -*) ;;
          e2e|*/e2e|e2e-web|*/e2e-web|e2e@*|@e2e-dev/web|@e2e-dev/web@*)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          *) return 1 ;;
        esac
        ;;
      npx_opt_val) state=npx ;;
      npx_cmd)
        case "$word" in
          e2e|*/e2e|e2e-web|*/e2e-web|e2e@*|@e2e-dev/web|@e2e-dev/web@*)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          *) return 1 ;;
        esac
        ;;
    esac
  done
  return 1
}

# コミットメッセージや heredoc 内の文言（`npx e2e` など）をコマンドとして誤検出しないよう、
# 引用符と heredoc 本文を考慮して単純コマンド単位へ分割する。
split_simple_commands_unquoted() {
  awk '
    BEGIN { q = ""; hd = ""; hd_strip = 0; buf = ""; }
    {
      line = $0
      if (hd != "") {
        check = line
        if (hd_strip) sub(/^\t+/, "", check)
        if (check == hd) { hd = ""; hd_strip = 0 }
        next
      }
      len = length(line)
      for (i = 1; i <= len; i++) {
        ch = substr(line, i, 1)
        if (q == "") {
          if (ch == "\\" && i < len) {
            buf = buf substr(line, i + 1, 1)
            i++
          } else if (ch == "\047" || ch == "\"") {
            q = ch
          } else if (ch == "#" && (buf == "" || substr(buf, length(buf), 1) ~ /[ \t]/)) {
            break
          } else if (ch == "<" && substr(line, i, 2) == "<<" && substr(line, i, 3) != "<<<") {
            j = i + 2
            strip = 0
            if (substr(line, j, 1) == "-") { strip = 1; j++ }
            while (j <= len && substr(line, j, 1) ~ /[ \t]/) j++
            delim = ""
            dq = ""
            while (j <= len) {
              dc = substr(line, j, 1)
              if (dq == "") {
                if (dc ~ /[ \t;&|()<>]/) break
                if (dc == "\047" || dc == "\"") { dq = dc }
                else if (dc == "\\" && j < len) { delim = delim substr(line, j + 1, 1); j++ }
                else { delim = delim dc }
              } else if (dc == dq) {
                dq = ""
              } else {
                delim = delim dc
              }
              j++
            }
            if (delim != "" && hd == "") { hd = delim; hd_strip = strip }
            i = j - 1
          } else if (index(";&|()`", ch) > 0) {
            if (buf != "") { print buf; buf = "" }
          } else {
            buf = buf ch
          }
        } else if (q == "\047") {
          if (ch == "\047") { q = "" } else { buf = buf ch }
        } else if (q == "\"") {
          if (ch == "\\" && i < len && index("\"\\$`", substr(line, i + 1, 1)) > 0) {
            buf = buf substr(line, i + 1, 1)
            i++
          } else if (ch == "\"") {
            q = ""
          } else {
            buf = buf ch
          }
        }
      }
      if (q == "") {
        if (buf != "") { print buf; buf = "" }
      } else {
        buf = buf " "
      }
    }
    END { if (buf != "") print buf }
  '
}

# git status のような大半のコマンドでは、ブランチや Git の設定を調べない。
unquoted=${command_line//\"/}
if [[ ${unquoted//\'/} == *git*push* ]]; then
  check_line <<<"$command_line"
fi

if [[ $command_line == *e2e* ]]; then
  # 単語に分けるときに * などがファイル名へ展開されないようにする。
  set -f
  while IFS= read -r simple_command; do
    # shellcheck disable=SC2086 # 単語に分けるために引用符を付けない。
    if is_e2e_without_telemetry_opt_out $simple_command; then
      deny 'Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
    fi
  done < <(printf '%s\n' "$command_line" | split_simple_commands_unquoted)
fi

allow
