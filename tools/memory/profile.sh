#!/usr/bin/env bash
# Linux, Node 24, cc and sqlite3ext.h. Run from the repository root. Pass --small for 500
# sessions, EXTENDED=1 for a warm search and SNAPSHOTS=1 for a per-isolate breakdown.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
pnpm exec vite build -c tools/memory/profile.config.mts > "$dir/build.log" || { tail -20 "$dir/build.log"; exit 1; }
node out/memory/profile.cjs "$dir/data" "$@"
for snapshot in "$dir"/data/*.heapsnapshot; do
  if [[ -f $snapshot ]]; then
    echo "Heap $(basename "$snapshot")"
    node --max-old-space-size=6144 tools/memory/summary.mjs "$snapshot"
  fi
done
