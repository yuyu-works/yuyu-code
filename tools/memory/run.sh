#!/usr/bin/env bash
# bash tools/memory/run.sh host|window [git-revision ...]
# Use the same dependencies for revisions with matching lockfiles.
set -euo pipefail
probe=${1:?Specify host or window}
shift
case "$probe" in host|window) ;; *) exit 2 ;; esac
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
measure() {
  echo "$probe $1"
  MEMORY_PROBE=$probe MEMORY_SNAPSHOT="$tmp/probe.heapsnapshot" \
    node node_modules/vitest/vitest.mjs run -c tools/memory/probe.config.mts >"$tmp/log" 2>&1 ||
    { tail -50 "$tmp/log"; return 1; }
  grep -E '"heapUsed":|Duration' "$tmp/log"
  node --max-old-space-size=4096 tools/memory/summary.mjs "$tmp/probe.heapsnapshot"
}
if [ "$#" = 0 ]; then
  measure working-tree
else
  for ref in "$@"; do
    commit=$(git rev-parse --verify "$ref^{commit}")
    dir=$(mktemp -d "$tmp/checkout-XXXXXXXX")
    git archive "$commit" | tar -x -C "$dir"
    cmp pnpm-lock.yaml "$dir/pnpm-lock.yaml"
    ln -s "$root/node_modules" "$dir/node_modules"
    mkdir -p "$dir/tools/memory"
    cp tools/memory/* "$dir/tools/memory/"
    (cd "$dir" && measure "$commit")
  done
fi
