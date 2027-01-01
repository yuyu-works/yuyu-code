#!/bin/bash
# Exercise HostModel.publish(), summary(_:), homeIndex, ObservedByKey, and SessionModel.boardWork
# against a built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/board-work.XXXXXX")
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
  cat Tests/BoardWorkObservationTests.swift
  sed '1d' YuyuCode/Common/ObservedByKey.swift
  echo 'extension HostModel {'
  sed -n '/^  private func publish()/,/^  }/p' YuyuCode/App/HostModel.swift
  sed -n '/^  private func buildHomeTreeWhole()/,/^  }/p' YuyuCode/App/HostModel.swift
  sed -n '/^  func summary(_ id: String) -> SessionSummary?/p' YuyuCode/App/HostModel.swift
  sed -n '/^  func archivedAt(_ id: String) -> Double?/,/^  }/p' YuyuCode/App/HostModel.swift
  echo '}'
  echo 'extension SessionModel {'
  sed -n '/^  var boardWork: SessionBoardWork/,/^  }/p' YuyuCode/App/SessionModel.swift
  echo '}'
  echo 'extension SuggestionCards {'
  sed -n '/^  var runningTask: TaskSummary?/,/^  }/p' YuyuCode/Workflows/SuggestionCards.swift
  echo '}'
} > "$work/BoardWork.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/BoardWork.swift" -o "$work/tests"
"$work/tests"
