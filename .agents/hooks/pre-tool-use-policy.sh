#!/usr/bin/env bash
set -uo pipefail

output=exit-code
# 配列は、シェルなら -c に渡すスクリプトを、それ以外は引数の境界を保った文字列を判定する。
# シェルのオプションは、オプションでもその値でもない最初の引数（$first）で終わる。
command_filter='.tool_input.command | if type != "array" then .
  elif (.[0] | test("(^|[/\\\\])(ba|da|z)?sh([.]exe)?$")) then
    . as $args | [range(1; length) | select(
      ($args[.] | test("^[-+]") | not) and
      ($args[. - 1] | test("^([-+][a-zA-Z]*[oO]|--rcfile|--init-file)$") | not)
    )][0] as $first
    | if $first and any($args[1:$first][]; test("^-[a-zA-Z]*c")) then $args[$first] else @sh end
  else @sh end'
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

command_line="$(jq -er "$command_filter"' | strings | select(length > 0)' 2>/dev/null)" ||
  deny 'Blocked: hook が実行するコマンドを入力から取り出せませんでした。'

# 展開した値は実行するまで分からないので、抑止すると確かに分かる値だけを認める。
is_truthy_opt_out() {
  case "$1" in
    1|[Tt][Rr][Uu][Ee]) return 0 ;;
    *) return 1 ;;
  esac
}

# 同一コマンドライン内で引き継がれる変数を追う。value は抑止する値か、exported は子プロセスに渡るか。
e2e_disabled_value=0 e2e_disabled_exported=0
dnt_value=0 dnt_exported=0
# local や readonly などが触れた変数は、関数の中か、配列か、どの属性かで、値も、書き出し方も、代入できるかも変わる。
# それ以後は、シェルの変数による抑止を信用せず、env で渡した抑止だけを認める。
e2e_disabled_trusted=1 dnt_trusted=1

# 以下の 2 つは、is_e2e_without_telemetry_opt_out の変数を変える。
drop_inherited() {
  case "$1" in
    E2E_TELEMETRY_DISABLED) e2e_disabled=0 ;;
    DO_NOT_TRACK) dnt=0 ;;
    *[$'$\003']*) e2e_disabled=0 dnt=0 ;;
  esac
}

# env など、別のコマンドを起動するコマンドのオプションを 1 語読む。何も起動しないなら 1 を返す。
read_launcher_option() {
  local rest="${1#-}"
  case "$1" in
    -|--ignore-environment) e2e_disabled=0 dnt=0 ;;
    --unset=*) drop_inherited "${1#*=}" ;;
    --unset) state=env_unset ;;
    --argv0|--chdir|--kill-after|--signal|--format|--output) state=launcher_opt_val ;;
    --*) ;;
    *)
      # -iv のようにまとめた短いオプション。値を取るものは、残りの文字か次の語を値にする。
      while [ -n "$rest" ]; do
        case "$launcher -${rest:0:1}" in
          'command -v'|'command -V') return 1 ;;
          'env -i'|'env -'[$'$\003']|'exec -c') e2e_disabled=0 dnt=0 ;;
          'env -u')
            drop_inherited "${rest:1}"
            [ -n "${rest:1}" ] || state=env_unset
            break
            ;;
          'env -'[aCP]|'exec -a'|'time -'[fo]|'timeout -'[ks])
            [ -n "${rest:1}" ] || state=launcher_opt_val
            break
            ;;
        esac
        rest="${rest:1}"
      done
      ;;
  esac
}

# 単純コマンド 1 つ分の単語を受け取り、テレメトリ抑止なしで e2e / e2e-web CLI を直接起動するなら 0 を返す。
is_e2e_without_telemetry_opt_out() {
  local state=cmd launcher='' unsure='' word marked name e2e_disabled dnt
  local assigned_e2e_disabled="$e2e_disabled_value" assigned_dnt="$dnt_value"
  e2e_disabled=$((e2e_disabled_value & e2e_disabled_exported & e2e_disabled_trusted))
  dnt=$((dnt_value & dnt_exported & dnt_trusted))
  for word in "$@"; do
    # リダイレクトはコマンドのどこにでも書ける。
    case "$word" in '>'*) continue ;; esac
    marked="$word"
    case "$word" in
      *[$'\003\004']*)
        marked=${word//$'\004'/}
        word=${marked//$'\003'/}
        case "$word" in
          '') word="${marked:+\$}" ;;
          # 値の分からない展開の中の代入は、抑止と認めない。
          [A-Za-z_]*=*) [ "$word" = "$marked" ] || word="${word%%=*}=" ;;
        esac
        ;;
    esac
    # 変数名に、値の分からない展開があると、どの変数にもなりうるので、抑止が消えたとみなす。配列の添字は、名前に含めない。
    name="${marked%%[=+[]*}"
    # printf -v名前 は、printf -v 名前 と同じ。
    case "$state $name" in 'printf -v'?*) state=assign name="${name#-v}" ;; esac
    case "$state $name" in
      'export '*[$'$\003']*|'read '*[$'$\003']*|'assign '*[$'$\003']*) e2e_disabled_value=0 dnt_value=0; continue ;;
      'declare '*[$'$\003']*|'local '*[$'$\003']*) e2e_disabled_trusted=0 dnt_trusted=0 ;;
      'unset '*[$'$\003']*) e2e_disabled_value=0 e2e_disabled_exported=0 dnt_value=0 dnt_exported=0 ;;
      'cmd '*[$'$\003']*)
        # env では、値しだいで、抑止を消すオプションや代入にもなる。短いオプションは、read_launcher_option が調べる。
        case "$launcher $marked" in 'env '*=*|'env --'*|'env '$'\003'-*) e2e_disabled=0 dnt=0 ;; esac
        ;;
    esac
    case "$state" in
      cmd)
        case "$word" in
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then e2e_disabled=1; else e2e_disabled=0; fi
            assigned_e2e_disabled="$e2e_disabled"
            [ "$launcher" = env ] || e2e_disabled=$((e2e_disabled & e2e_disabled_trusted))
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then dnt=1; else dnt=0; fi
            assigned_dnt="$dnt"
            [ "$launcher" = env ] || dnt=$((dnt & dnt_trusted))
            ;;
          [A-Za-z_]*=*) ;;
          export) state=export ;;
          unset) state=unset ;;
          declare|typeset) state=declare ;;
          local|readonly|mapfile|readarray) state=local ;;
          read) state=read ;;
          for|select) state=assign ;;
          printf) state=printf ;;
          -*)
            [ "$launcher" != 'timeout $' ] || state=timeout launcher=timeout
            marked=${marked#$'\003'}
            [ -n "$launcher" ] && read_launcher_option "$marked" || return 1
            ;;
          # $( ) だけの語は、空にも、オプションにも、npx にも展開されうる。env では、-i かもしれない。
          '$')
            unsure=1
            [ "$launcher" != env ] || e2e_disabled=0 dnt=0
            ;;
          env|*/env|command|exec|nohup|*/nohup|time|*/time) launcher="${word##*/}" ;;
          timeout|*/timeout|gtimeout|*/gtimeout) state=timeout launcher=timeout ;;
          if|then|elif|else|do|while|until|'!'|'{') ;;
          function) state=launcher_opt_val ;;
          npx|*/npx) state=npx ;;
          npm|*/npm) state=npm launcher=npm ;;
          e2e|*/e2e|e2e-web|*/e2e-web)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          */*) return 1 ;;
          # timeout の直後の $( ) がオプションなら、その次が制限時間。
          [0-9.]*|'$'*) [ "$launcher" = 'timeout $' ] && launcher=timeout || return 1 ;;
          *) return 1 ;;
        esac
        ;;
      timeout)
        # 制限時間の次が、実行するコマンド。
        case "$word" in
          -*) read_launcher_option "$word" ;;
          '$') state=cmd launcher='timeout $' ;;
          *) state=cmd ;;
        esac
        ;;
      export)
        case "$word" in
          E2E_TELEMETRY_DISABLED=*)
            if is_truthy_opt_out "${word#*=}"; then e2e_disabled_value=1; else e2e_disabled_value=0; fi
            e2e_disabled_exported=1
            ;;
          DO_NOT_TRACK=*)
            if is_truthy_opt_out "${word#*=}"; then dnt_value=1; else dnt_value=0; fi
            dnt_exported=1
            ;;
          E2E_TELEMETRY_DISABLED) e2e_disabled_exported=1 ;;
          DO_NOT_TRACK) dnt_exported=1 ;;
        esac
        ;;
      declare|local)
        case "$state $name" in
          # declare -p は、値を表示するだけ。local -p と readonly -p は、変数も変える。
          'declare -'*p*) return 1 ;;
          *' E2E_TELEMETRY_DISABLED') e2e_disabled_trusted=0 ;;
          *' DO_NOT_TRACK') dnt_trusted=0 ;;
        esac
        ;;
      printf) [ "$word" = -v ] && state=assign || return 1 ;;
      # read はすべての引数の、assign は次の 1 語の変数の、値を変える。
      read|assign)
        case "$name" in
          E2E_TELEMETRY_DISABLED) e2e_disabled_value=0 ;;
          DO_NOT_TRACK) dnt_value=0 ;;
        esac
        [ "$state" = read ] || return 1
        ;;
      unset)
        case "$name" in
          E2E_TELEMETRY_DISABLED) e2e_disabled_value=0 e2e_disabled_exported=0 ;;
          DO_NOT_TRACK) dnt_value=0 dnt_exported=0 ;;
        esac
        ;;
      env_unset) drop_inherited "$marked"; state=cmd ;;
      launcher_opt_val) if [ "$launcher" = timeout ]; then state=timeout; else state=cmd; fi ;;
      npm)
        case "$word" in
          --prefix|-C|--userconfig|--cache|--loglevel|--registry|--workspace|-w) state=npm_opt_val ;;
          -*|'$') ;;
          exec|x) state=npx ;;
          *) return 1 ;;
        esac
        ;;
      npm_opt_val) state=npm ;;
      npx)
        case "$word" in -c=*|--call=*) word="${word#*=}" ;; esac
        case "$word" in
          # npm exec の -p は --parseable で、値を取らない。
          -p) [ "$launcher" = npm ] || state=npx_opt_val ;;
          --package|--prefix|-C|--userconfig|--cache|--loglevel|--registry|--workspace|-w) state=npx_opt_val ;;
          -*|'$') ;;
          e2e|*/e2e|e2e-web|*/e2e-web|e2e@*|@e2e-dev/web|@e2e-dev/web@*)
            [ "$e2e_disabled" = 0 ] && [ "$dnt" = 0 ] && return 0
            return 1
            ;;
          *) return 1 ;;
        esac
        ;;
      npx_opt_val) state=npx ;;
    esac
  done
  if [ "$state" = cmd ] && [ -z "$launcher" ]; then
    # コマンドのない代入は、シェルの変数を変える。$( ) がコマンドになるなら変えないので、どちらでも抑止するときだけ引き継ぐ。
    [ -z "$unsure" ] || assigned_e2e_disabled=$((assigned_e2e_disabled & e2e_disabled_value)) assigned_dnt=$((assigned_dnt & dnt_value))
    e2e_disabled_value="$assigned_e2e_disabled" dnt_value="$assigned_dnt"
  fi
  return 1
}

# 引用符と heredoc の中の文言（`npx e2e` など）をコマンドと誤検出しないよう、シェルの入れ子をたどって
# 単純コマンドごとに 1 行で出力する。サブシェルとコマンド置換の前後には、( と ) だけの行を出力する。
# 値しだいで変わるコマンドは、( の後に候補を並べ、候補ごとに | だけの行を、最後に & だけの行を出力する。
# 呼び出し元が単語に分けて読めるよう、引用した空白と > ( ) ] | & は . に、$( ) は $ に、$(( )) は 0 に、
# リダイレクトは > で始まる 1 語に置き換える。${名前:-値} のように、別の値にもなるものには \003 を、空でも引用で残る語には
# \004 を付ける。
split_simple_commands() {
  # macOS の awk は、UTF-8 のロケールでも substr で 1 バイトずつ切り出し、それを正規表現と比べると異常終了する。
  LC_ALL=C awk '
    # 開いている引用符や括弧を、閉じる文字で kind に積む。1 文字で閉じない $\047 \047 と heredoc の本文は、2 文字で表す。
    BEGIN {
      top = 0
      command_start = "^[ \t]*((if|then|elif|else|while|until|do|time([ \t]+-p)?|!|[{]|function[ \t]+[^ \t]+)[ \t]+)*"
      case_word = command_start "case[ \t]"
      test_word = command_start "[[][[]([ \t(]|$)"
      negation = command_start "!$"
    }
    function drop_optional(text) {
      while (gsub(/\001[^\001\002]*\002/, "", text)) continue
      return text
    }
    # ${名前:+値} や ${名前:-} は空にもなるので、値がある場合とない場合の行を出力する。
    # 組み合わせが増えすぎないよう、6 つ目からは値がない場合だけにする。
    function print_variants(text, count,    start, end) {
      end = count < 5 ? index(text, "\002") : 0
      if (!end) {
        print drop_optional(text)
        if (varies) print "|"
        return
      }
      start = end
      while (substr(text, start, 1) != "\001") start--
      print_variants(substr(text, 1, start - 1) substr(text, end + 1), count + 1)
      print_variants(substr(text, 1, start - 1) substr(text, start + 1, end - start - 1) substr(text, end + 1), count + 1)
    }
    # 関数の本体は、いつ、どのシェルで実行されるか分からないので、実行しない場合と並べた候補として出力する。
    function track_body(    count, j) {
      count = split(substr(buf, 1, 256), words)
      for (j = 1; j <= count; j++) {
        if (words[j] == "function") {
          defining[top] = 1
          j++
        } else if (words[j] == "{") {
          is_body[top, ++depth[top]] = defining[top]
          if (defining[top]) print "(\n|"
          defining[top] = 0
        } else if (words[j] == "}") {
          if (is_body[top, depth[top]--]) print "|\n&"
        } else if (words[j] !~ /^(if|then|elif|else|fi|while|until|do|done|esac|time|-p|!)$/) break
      }
    }
    function flush() {
      # 配列の要素は、コマンドではない。
      if (buf != "" && !array[top]) {
        if (buf ~ /[{}]|function/) track_body()
        varies = index(buf, "\002")
        if (varies) print "("
        print_variants(buf, 0)
        if (varies) print "&"
      }
      # 配列の要素は、[[ や case と書いても、コマンドの始まりとみなさない。
      buf = array[top] ? ". " : ""
    }
    # case のパターンはコマンドではなく、その ) は ( を閉じない。
    function track_case() {
      if (pattern[top]) {
        if (buf ~ /^[ \t]*esac$/) pattern[top] = 0
      } else if (substr(buf, length(buf) - 2) ~ /^[ \t]in$/ && buf ~ case_word) {
        flush()
        pattern[top] = 1
      }
    }
    function enter(closer) {
      kind[++top] = closer
      replaced[top] = replaced[top - 1]
      unquoted[top] = 0
      operator[top] = ""
    }
    # [[ ]] の中の && や ( ) は、コマンドを区切らない。
    function in_test() { return !pattern[top] && buf ~ test_word && buf !~ /[ \t)][]][]]([ \t]|$)/ }
    # @(a|b) のような拡張パターンの中も同じ。if !(a) の ! は、パターンではない。
    function in_glob(ch) {
      if (ch == "(" && (globs[top] || buf ~ /[?*+@!]$/ && (pattern[top] || buf !~ negation))) globs[top]++
      else if (ch == ")" && globs[top]) return globs[top]--
      return globs[top]
    }
    function starts_word() { return buf == "" || substr(buf, length(buf) - 1) ~ /[ \t]\002?$/ }
    # 空の引用も 1 つの引数なので、語として残す。
    function leave_quote() { if (starts_word() || substr(buf, length(buf)) == "\002") buf = buf "\004"; top-- }
    function enter_commands(closer, rest) {
      print "("
      enter(closer)
      outer[top] = rest
      replaced[top] = 0
      pattern[top] = 0
      array[top] = 0
      # 計算式の << は heredoc ではない。
      arithmetic[top] = closer == ")" && substr(line, i + 1, 1) == "("
      buf = ""
    }
    function leave_commands() {
      flush()
      print ")"
      buf = outer[top--]
    }
    function add_quoted(ch, escaped) {
      if (ch ~ /[] \t>()|&]/) ch = unquoted[top] && !escaped && ch ~ /[ \t]/ ? " " : "."
      if (replaced[top] && ch != " " && starts_word()) buf = buf "\003"
      buf = buf ch
    }
    function skip(chars) { while (substr(line, i + 1, 1) ~ chars) i++ }
    # コマンド置換と ${ } は、二重引用符や heredoc の中でも解釈される。
    function enter_expansion(ch) {
      if (ch == "$" && substr(line, i + 1, 1) == "{") {
        name = substr(line, i + 2, 64)
        # ${名前:+値} と ${名前:-値} は、値に置き換えて読む。代入の中では、文字どおりの抑止と区別できないので置き換えない。
        if (kind[top] != "<<" && name ~ /^[A-Za-z0-9_]+:?[-+=]/ && buf !~ /=[^ \t]*$/) {
          sub(/[-+=].*/, "", name)
          i += length(name) + 2
          enter("}")
          unquoted[top] = in_commands || unquoted[top - 1]
          operator[top] = substr(line, i, 1) == "+" ? "+" : name ~ /:/ ? ":-" : "-"
          if (operator[top] != "+") replaced[top] = 1
          before[top] = length(buf)
        } else {
          i++
          buf = buf "$"
          enter("}")
        }
        return 1
      }
      if (ch == "$" && substr(line, i + 1, 1) == "(") { i++; ch = ")" }
      else if (ch != "`") return 0
      # 計算式の値は、必ず数字になる。
      enter_commands(ch, buf (ch == ")" && substr(line, i + 1, 1) == "(" ? "0" : "$"))
      return 1
    }
    # 閉じた ${ } の値を、空になりうる範囲と、値の分からない印で表す。
    function leave_expansion(    value, least, mark) {
      if (operator[top] != "") {
        value = substr(buf, before[top] + 1)
        buf = substr(buf, 1, before[top])
        least = drop_optional(value)
        mark = value ~ /^[ \t]*\003/ ? "" : "\003"
        # ${名前:+値} は、値があるかないかのどちらかなので、文字どおりに読める。
        if (operator[top] == "+") buf = buf "\001" value "\002"
        # 既定値に文字があれば、${名前:-値} は空にならない。
        else if (operator[top] == ":-" && least ~ /[^ \t\004]/) buf = buf mark value
        else buf = buf "\001" mark value "\002" (operator[top] == ":-" && least ~ /\004/ ? "\004" : "")
      }
      top--
    }
    function read_heredoc_delimiter(    ch, quote) {
      i += 2
      heredocs++
      strip[heredocs] = substr(line, i, 1) == "-"
      if (strip[heredocs]) i++
      while (substr(line, i, 1) ~ /[ \t]/) i++
      for (; i <= len; i++) {
        ch = substr(line, i, 1)
        if (quote == "" && ch ~ /[ \t;&|()<>`]/) break
        if (ch == quote) { quote = ""; continue }
        if (quote == "" && ch ~ /["\047\\]/) {
          literal[heredocs] = 1
          if (ch != "\\") { quote = ch; continue }
          ch = substr(line, ++i, 1)
        }
        delimiter[heredocs] = delimiter[heredocs] ch
      }
      i--
    }
    function enter_heredoc() {
      if (started < heredocs) { enter("<<"); body[top] = ++started }
    }
    {
      line = $0
      # Windows の jq.exe は改行を CRLF で出力する。
      sub(/\r$/, "", line)
      # 展開した値の印と区別する。\001 と \002 は、空になりうる範囲を囲む。
      gsub(/[\001-\004]/, "", line)
      if (kind[top] == "<<" && !continued) {
        if (strip[body[top]]) sub(/^\t+/, "", line)
        closer = delimiter[body[top]]
        # bash は、$( ) の中では終端の直後の ) も受け付ける。
        if (line == closer || kind[top - 1] == ")" && index(line, closer ")") == 1) {
          line = substr(line, length(closer) + 1)
          top--
        } else if (literal[body[top]]) next
      }
      len = length(line)
      continued = 0
      for (i = 1; i <= len; i++) {
        ch = substr(line, i, 1)
        in_commands = kind[top] == "" || kind[top] ~ /[)`]/
        if (in_commands && ch ~ /[ \t;&|()<>]/) track_case()
        if (ch == "\\" && kind[top] != "\047") {
          if (i == len) { continued = 1; break }
          ch = substr(line, ++i, 1)
          if (kind[top] != "<<") add_quoted(ch, 1)
        } else if (in_commands && ch ~ /[&|()]/ && (in_test() || in_glob(ch))) {
          buf = buf ch
        } else if (in_commands && pattern[top] && (ch ~ /[|)]/ || ch == "(" && buf ~ /^[ \t]*$/)) {
          buf = ""
          if (ch == ")") pattern[top] = 0
        } else if (ch == kind[top]) {
          if (in_commands) leave_commands()
          else if (ch != "}") leave_quote()
          else leave_expansion()
        } else if (kind[top] == "\047" || kind[top] == "$\047") {
          if (ch == "\047") leave_quote(); else add_quoted(ch)
        } else if (enter_expansion(ch)) {
        } else if (ch == "\"" && kind[top] != "<<") {
          enter("\"")
        } else if (ch == "\047" && (in_commands || kind[top] == "}" && kind[top - 1] !~ /["<]/)) {
          enter(substr(line, i - 1, 1) == "$" ? "$\047" : "\047")
        } else if (!in_commands) {
          if (kind[top] != "<<") add_quoted(ch)
        } else if (ch == "#" && starts_word() && substr(line, i - 1, 1) != "}") {
          break
        } else if (ch ~ /[<>]/ && substr(line, i + 1, 1) == "(") {
          i++
          enter_commands(")", buf ".")
        } else if (ch ~ /[<>]/ || (ch == "&" && substr(line, i + 1, 1) == ">")) {
          # 引用した数字は、ファイル記述子ではなく引数になる。
          if (substr(line, i - 1, 1) ~ /[0-9}]/) sub(/(^|[ \t])([0-9]+|[{][A-Za-z0-9_]+[}])$/, " ", buf)
          if (!arithmetic[top] && substr(line, i, 2) == "<<" && substr(line, i, 3) != "<<<") {
            read_heredoc_delimiter()
          } else {
            buf = buf " >"
            skip("[<>&|]")
            skip("[ \t]")
          }
        } else if (ch == "(" && buf !~ /=$/ && substr(line, i + 1, 64) ~ /^[ \t]*[)]/) {
          skip("[ \t]")
          i++
          # 関数の名前は、コマンドではない。
          sub(/[^ \t]+[ \t]*$/, "", buf)
          flush()
          defining[top] = 1
        } else if (ch == "(") {
          # 配列は、代入の値になる 1 語。
          is_array = buf ~ /=$/
          if (!is_array) {
            flush()
            defining[top] = 0
          }
          enter_commands(")", is_array ? buf "." : "")
          array[top] = is_array
          flush()
          if (arithmetic[top - 1]) arithmetic[top] = 1
        } else if (ch ~ /[;&|)]/) {
          flush()
          if (ch == ";" && !arithmetic[top] && substr(line, i + 1, 1) ~ /[;&]/) pattern[top] = 1
        } else {
          buf = buf ch
        }
      }
      if (continued) next
      if (kind[top] == "" || kind[top] ~ /[)`]/) {
        track_case()
        # case の in と [[ ]] は、次の行にも書ける。
        if (buf ~ case_word || in_test()) buf = buf " "; else flush()
        enter_heredoc()
      } else if (kind[top] != "<<") {
        buf = buf "."
      }
    }
    END { flush() }
  '
}

# 引き継ぐ状態を 4 桁で表したもの。
restore() { e2e_disabled_value="${1:0:1}" e2e_disabled_exported="${1:1:1}" dnt_value="${1:2:1}" dnt_exported="${1:3:1}"; }
# scopes には、範囲ごとに、始まりの状態と、どの候補でも成り立つ状態を積む。
scopes=''
while read -r -a words; do
  # bash 3.2 は set -u のもとで空の配列を未定義とみなす。
  [ "${#words[@]}" -gt 0 ] || continue
  inherited="$e2e_disabled_value$e2e_disabled_exported$dnt_value$dnt_exported"
  case "${words[0]}" in
    '(') scopes="${inherited}1111$scopes"; continue ;;
    # サブシェルの中の変更は、外に引き継がれない。
    ')') restore "$scopes"; scopes="${scopes:8}"; continue ;;
    # どの候補も同じ状態から判定し、すべての候補で成り立つ状態だけを引き継ぐ。
    '|')
      printf -v common '%04o' $((8#${scopes:4:4} & 8#$inherited))
      restore "$scopes"
      scopes="${scopes:0:4}$common${scopes:8}"
      continue
      ;;
    '&') restore "${scopes:4}"; scopes="${scopes:8}"; continue ;;
  esac
  if is_e2e_without_telemetry_opt_out "${words[@]}"; then
    deny 'Blocked: e2e CLI を直接実行するときは E2E_TELEMETRY_DISABLED=1 を付けるか npm run test:e2e / npm run test:e2e:run を使ってください。'
  fi
done < <(printf '%s\n' "$command_line" | split_simple_commands)

allow
