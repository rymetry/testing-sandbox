#!/usr/bin/env bash
# 終了コードではなく標準出力の JSON で可否を受け取る Antigravity 向けの入口。
set -- --json-decision
. "${0%/*}/pre-tool-use-policy.sh"
