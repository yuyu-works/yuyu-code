#!/bin/bash
# Exercise HostModel.cachedNeedsYou with RequestStore.sources(in:) and tasks(on:) against a built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/needs-you.XXXXXX")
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
  cat Tests/NeedsYouObservationTests.swift
  sed '1d' YuyuCode/Common/ObservedByKey.swift
  sed '/^import /d' YuyuCode/Home/HomeTree.swift
  echo 'extension HostModel {'
  sed -n '/^  private func publish()/,/^  }/p' YuyuCode/App/HostModel.swift
  sed -n '/^  private func buildHomeTreeWhole()/,/^  }/p' YuyuCode/App/HostModel.swift
  sed -n '/^  private func buildHomeParents(of ids: Set<String>)/,/^  }/p' YuyuCode/App/HostModel.swift
  echo '}'
  echo 'extension RequestStore {'
  sed -n '/^  func sources(in app: AppModel)/,/^  }/p' YuyuCode/Requests/RequestStore.swift
  sed -n '/^  func tasks(on hosts: \[HostModel\])/,/^  }/p' YuyuCode/Requests/RequestStore.swift
  echo '}'
} > "$work/NeedsYou.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/NeedsYou.swift" -o "$work/tests"
"$work/tests"
