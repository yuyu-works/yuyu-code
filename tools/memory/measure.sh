#!/usr/bin/env bash
# Linux, Node 24. Build with pnpm exec vite build -c tools/memory/profile.config.mts
# in both versions with these same tools. Copy the baseline output to out/base.
# To trace callers separately, build with TRACE_READS=1 and run the profile with
# --trace on a fresh copy (pass the original seed directory as the second argument).
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node out/base/profile.cjs "$dir/fixture"
node out/base/profile.cjs "$dir/fixture" --maintain
db="$dir/fixture/state/threads.db"
node tools/memory/compare.mjs out/base out/memory "$db" --check
node tools/memory/compare.mjs out/base out/memory "$db"
for version in base memory memory base base memory; do
  echo "Measuring $version"
  mkdir "$dir/run" "$dir/run/state"
  cp "$dir/fixture/state/"{threads.db,usage.db,sessions.json,projects.json} "$dir/run/state/"
  node "out/$version/profile.cjs" "$dir/run" --stream
  rm -rf "$dir/run"
done
