#!/usr/bin/env bash
# Runs the session benches on an iOS simulator and prints what they measured.
#
#   tools/bench.sh [simulator id] [all|scroll|stream|memory|idle|code|open|home|usage|hand|live|busy|launch]
#
# Builds the Debug app (add BENCH_OPT=1 for -O optimization), installs it on the simulator (the
# booted one by default), launches it with -KettuBench, and prints Documents/bench/latest.json from
# the app's container.
#
# With `launch`, first seeds cached lists for 3 computers (350 sessions, 6 projects, 200 inbox
# items), then cold-launches the app LAUNCH_RUNS times (default 10) and writes the median and max
# of all five cold-launch stages to Documents/bench/latest.json.
set -euo pipefail
cd "$(dirname "$0")/.."

device=${1:-}
which=${2:-all}
if [ -z "$device" ]; then
  device=$(xcrun simctl list devices booted | grep -oE '[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}' | head -1 || true)
fi
if [ -z "$device" ]; then
  echo "No simulator is booted; boot one or pass its id." >&2
  exit 1
fi

opt_flags=()
if [ "${BENCH_OPT:-0}" = "1" ]; then
  opt_flags=(SWIFT_OPTIMIZATION_LEVEL=-O GCC_OPTIMIZATION_LEVEL=s)
fi

xcodebuild -project YuyuCode.xcodeproj -scheme YuyuCode -configuration Debug -destination "id=$device" \
  -derivedDataPath build/dd CODE_SIGNING_ALLOWED=NO "${opt_flags[@]}" build -quiet
xcrun simctl install "$device" build/dd/Build/Products/Debug-iphonesimulator/YuyuCode.app

bench_dir="$(xcrun simctl get_app_container "$device" com.anzhiyu.yuyucode.ios data)/Documents/bench"
results="$bench_dir/latest.json"
rm -f "$results"

if [ "$which" = "launch" ]; then
  runs="${LAUNCH_RUNS:-10}"
  seeded="$bench_dir/launch-seeded.json"
  run_file="$bench_dir/launch-run.json"
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT

  rm -rf "$bench_dir/launch-cache" "$seeded" "$run_file"
  xcrun simctl terminate "$device" com.anzhiyu.yuyucode.ios >/dev/null 2>&1 || true
  xcrun simctl launch --terminate-running-process "$device" com.anzhiyu.yuyucode.ios \
    -KettuBench launch-seed -localNetworkNoteShown YES >/dev/null
  for _ in $(seq 1 120); do
    [ -f "$seeded" ] && break
    sleep 0.5
  done
  xcrun simctl terminate "$device" com.anzhiyu.yuyucode.ios >/dev/null 2>&1 || true
  if [ ! -f "$seeded" ]; then
    echo "The launch bench failed to seed cached lists." >&2
    exit 1
  fi

  for i in $(seq 1 "$runs"); do
    rm -f "$run_file"
    xcrun simctl terminate "$device" com.anzhiyu.yuyucode.ios >/dev/null 2>&1 || true
    sleep 1
    xcrun simctl launch --terminate-running-process "$device" com.anzhiyu.yuyucode.ios \
      -KettuBench launch -localNetworkNoteShown YES >/dev/null
    for _ in $(seq 1 120); do
      [ -f "$run_file" ] && break
      sleep 0.25
    done
    xcrun simctl terminate "$device" com.anzhiyu.yuyucode.ios >/dev/null 2>&1 || true
    if [ ! -f "$run_file" ]; then
      echo "Launch run $i produced no output within 30 s." >&2
      exit 1
    fi
    cp "$run_file" "$tmp_dir/run-$i.json"
  done

  node - "$tmp_dir" "$results" "$runs" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')
const [tmpDir, outFile, countRaw] = process.argv.slice(2)
const runs = Number(countRaw)
const samples = []
for (let i = 1; i <= runs; i += 1) {
  samples.push(JSON.parse(fs.readFileSync(path.join(tmpDir, `run-${i}.json`), 'utf8')))
}
const round1 = (v) => Math.round(Math.max(0, v) * 10) / 10
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
  return { medianMs: round1(median), maxMs: round1(sorted[sorted.length - 1]) }
}
const first = samples[0] || {}
const result = {
  date: new Date().toISOString(),
  runs: samples.length,
  hosts: first.hosts ?? 0,
  projects: first.projects ?? 0,
  sessions: first.sessions ?? 0,
  inboxItems: first.inboxItems ?? 0,
  milestones: {
    appInit: stats(samples.map((s) => s.appInitMs)),
    firstFrame: stats(samples.map((s) => s.firstFrameMs)),
    cachedHome: stats(samples.map((s) => s.cachedHomeMs)),
    connected: stats(samples.map((s) => s.connectedMs)),
    freshHome: stats(samples.map((s) => s.freshHomeMs)),
  },
  segments: {
    processToFirstFrame: stats(samples.map((s) => s.firstFrameMs)),
    firstFrameToCachedHome: stats(samples.map((s) => Math.max(0, s.cachedHomeMs - s.firstFrameMs))),
    cachedHomeToConnected: stats(samples.map((s) => Math.max(0, s.connectedMs - s.cachedHomeMs))),
    connectedToFreshHome: stats(samples.map((s) => Math.max(0, s.freshHomeMs - s.connectedMs))),
    processToFreshHome: stats(samples.map((s) => s.freshHomeMs)),
  },
  mainThreadToCachedHome: stats(samples.map((s) => s.mainThreadToCachedHomeMs)),
  mainThreadToFreshHome: stats(samples.map((s) => s.mainThreadToFreshHomeMs)),
  samples,
}
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`)
EOF
  cat "$results"
  exit 0
fi

xcrun simctl launch --terminate-running-process "$device" com.anzhiyu.yuyucode.ios \
  -KettuBench "$which" -localNetworkNoteShown YES >/dev/null

# The scroll takes about a minute, the streamed turn about 20 s, the memory bench about 2 min, the
# idle one about 40 s, the code one about 20 s, the open one about a minute, the home one about 40 s
# and the usage one about 30 s.
for _ in $(seq 1 600); do
  [ -f "$results" ] && break
  sleep 1
done
xcrun simctl terminate "$device" com.anzhiyu.yuyucode.ios >/dev/null 2>&1 || true
if [ ! -f "$results" ]; then
  echo "The bench wrote no results in 10 minutes." >&2
  exit 1
fi
cat "$results"
