#!/bin/bash
# Exercise the app's menu and button commands on macOS with a prebuilt YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
page=YuyuCode/Overview/OverviewAnswerPage.swift
view=YuyuCode/Overview/OverviewView.swift

# Keep the production closures, including the request lookup and the final authorization.
{
  echo 'import Foundation'
  echo 'import YuyuKit'
  echo 'enum OverviewAnswerPage {'
  sed -n '/^  static func open(in app:/,/^  }$/p; /^  private static func excludedSource(/,/^  }$/p' "$page"
  echo '}'
  echo 'extension MenuHarness {'
  echo '  func selectFromMenu() {'
  sed -n '/^        if let page = OverviewAnswerPage.open(in: app)/,/^        } else {/ { /^        } else {/!p; }' "$view"
  echo '    }'
  echo '  }'
  echo '  func tapRow(_ index: Int) { let batch = batch!'
  sed -n 's/^      Button { \(batch.toggle(index)\) } label: {$/    \1/p' "$page"
  echo '  }'
  echo '  func choose(allow: Bool) { let batch = batch!'
  sed -n '/^  private func action(allow:/,/^    } label:/ { /batch.ask(/p; /confirming =/p; }' "$page"
  echo '  }'
  echo '  func confirm() async { let batch = batch!'
  sed -n 's/^          \(Task { await batch.confirm(.*\)$/    await \1.value/p' "$page"
  echo '  }'
  echo '}'
} > "$work/Commands.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing" \
  -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" -I "$bin/Modules" \
  "$bin"/YuyuKit.build/*.o "$work/Commands.swift" Tests/OverviewAnswerMenuTests.swift -o "$work/tests"
"$work/tests" --no-parallel
