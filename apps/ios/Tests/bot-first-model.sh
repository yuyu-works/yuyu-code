#!/bin/bash
# Exercise the composer's own option handler and outgoing start with a built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
dev=$(xcode-select -p)
if [[ -d "$dev/Toolchains" ]]; then
  frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
  lib="$dev/Toolchains/XcodeDefault.xctoolchain/usr/lib"
else
  frameworks="$dev/Library/Developer/Frameworks"
  lib="$dev/usr/lib"
fi

view=YuyuCode/Bots/BotChatView.swift
{
  cat Tests/BotFirstModelTests.swift
  echo 'extension Composer {'
  sed -n '/^  private func activeBotModel(/,/^  private func switchFirstAgent(/ { /func switchFirstAgent(/!p; }' "$view"
  echo '  func outgoing() -> BotChatStart? {'
  sed -n '/^    let pendingModel = /p; /^    let chosenStart = /p' "$view"
  echo '    return chosenStart
  }
}'
} > "$work/Composer.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/Composer.swift" -o "$work/tests"
"$work/tests"
