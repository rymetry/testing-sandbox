#!/usr/bin/env bash
set -uo pipefail

output=exit-code
command_filter='[.tool_input.command // empty] | flatten | join(" ")'
if [ "${1:-}" = --json-decision ]; then
  output=json
  command_filter='.toolCall.args.CommandLine'
fi

# Antigravity の "allow" は後続の hook と既定のポリシーへの委譲で、自動承認（"auto_approve"）ではない。
allow() {
  [ "$output" = exit-code ] || echo '{"decision":"allow"}'
  exit 0
}

deny() {
  if [ "$output" = exit-code ]; then
    echo "$1" >&2
    exit 2
  fi
  jq -cn --arg reason "$1" '{decision: "deny", reason: $reason}'
  exit 0
}

# jq を入れるコマンドまで止めないよう、jq がない、または動かないときは判定しない。
jq -n 1 >/dev/null 2>&1 || allow

command_line="$(jq -er "$command_filter"' | select(length > 0) | gsub("\\\\\n"; " ")' 2>/dev/null)" ||
  deny 'Blocked: hook が実行するコマンドを入力から取り出せませんでした。'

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
    # リダイレクトはコマンドのどこにでも書ける。
    case "$word" in '>'*) continue ;; esac
    case "$state" in
      cmd)
        case "$word" in
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then e2e_disabled=1; else e2e_disabled=0; fi
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then dnt=1; else dnt=0; fi
            ;;
          [A-Za-z_]*=*) ;;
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
          [A-Za-z_]*=*) ;;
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
# 呼び出し元が空白で単語に分けられるよう、引用した空白と > は . に、リダイレクトは > で始まる 1 語に置き換える。
# 二重引用符の中でも $( ) は実行されるので、中身を別のコマンドとして分ける。
# 二重引用符の中のバッククォートは、文言の引用にも使うので分けないが、代入で受け取る e2e を見つけられるよう、囲んだ空白を残す。
split_simple_commands_unquoted() {
  # macOS の awk は、UTF-8 のロケールでも substr で 1 バイトずつ切り出し、それを正規表現と比べると異常終了する。
  LC_ALL=C awk '
    function quoted(ch) { return ch ~ /[ \t>]/ && !backquoted ? "." : ch }
    BEGIN { q = ""; hd = ""; hd_strip = 0; buf = ""; nest = 0; backquoted = 0 }
    {
      line = $0
      # Windows の jq.exe は改行を CRLF で出力する。
      sub(/\r$/, "", line)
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
            buf = buf quoted(substr(line, i + 1, 1))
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
          } else if (ch ~ /[<>]/ || (ch == "&" && substr(line, i + 1, 1) == ">")) {
            sub(/(^|[ \t])([0-9]+|[{][A-Za-z0-9_]+[}])$/, "", buf)
            buf = buf " >"
            while (substr(line, i + 1, 1) ~ /[<>&|]/) i++
            while (substr(line, i + 1, 1) ~ /[ \t]/) i++
          } else if (index(";&|()`", ch) > 0) {
            if (buf != "") { print buf; buf = "" }
            if (nest && ch == "(") {
              depth[nest]++
            } else if (nest && ch == ")" && depth[nest]-- == 0) {
              buf = outer[nest--] "."
              q = "\""
            }
          } else {
            buf = buf ch
          }
        } else if (q == "\047") {
          if (ch == "\047") { q = "" } else { buf = buf quoted(ch) }
        } else if (q == "\"") {
          if (ch == "`") backquoted = !backquoted
          if (ch == "\\" && i < len && index("\"\\$`", substr(line, i + 1, 1)) > 0) {
            buf = buf substr(line, i + 1, 1)
            i++
          } else if (ch == "\"") {
            q = ""
            backquoted = 0
          } else if (ch == "$" && substr(line, i, 2) == "$(" && substr(line, i, 3) != "$((") {
            outer[++nest] = buf
            depth[nest] = 0
            buf = ""
            q = ""
            i++
          } else {
            buf = buf quoted(ch)
          }
        }
      }
      if (q == "") {
        if (buf != "") { print buf; buf = "" }
      } else {
        buf = buf quoted(" ")
      }
    }
    END { if (buf != "") print buf }
  '
}

while read -r -a words; do
  # bash 3.2 は set -u のもとで空の配列を未定義とみなす。
  [ "${#words[@]}" -gt 0 ] || continue
  if is_e2e_without_telemetry_opt_out "${words[@]}"; then
    deny 'Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
  fi
done < <(printf '%s\n' "$command_line" | split_simple_commands_unquoted)

allow
