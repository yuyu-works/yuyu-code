#!/bin/bash
# Verify LoopOpacity cosine keyframes and that PlanStrip.Breathing runs on Core Animation.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/breathing-opacity.XXXXXX")
trap 'rm -r -- "$work"' EXIT
dev=$(xcode-select -p)
if [[ -d "$dev/Toolchains" ]]; then
  frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
  lib="$dev/Toolchains/XcodeDefault.xctoolchain/usr/lib"
else
  frameworks="$dev/Library/Developer/Frameworks"
  lib="$dev/usr/lib"
fi

{
  cat Tests/BreathingOpacityTests.swift
  echo 'enum LoopOpacityCurve {'
  sed -n '/^  static let samples =/,/^  }/p' YuyuCode/Common/LoopLayers.swift
  echo '}'
} > "$work/BreathingOpacity.swift"

swiftc -j 1 -swift-version 6 -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" "$work/BreathingOpacity.swift" -o "$work/tests"
"$work/tests"
