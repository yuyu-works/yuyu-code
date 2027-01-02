#!/bin/bash
# Exercise HostModel's real botAppear / markBotSeen / settlement wiring against a built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/bot-unread.XXXXXX")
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
  cat Tests/BotUnreadWiringTests.swift
  echo 'extension HostModel {'
  echo '  func wireBotScreens() {'
  sed -n '/^    botScreens\.onShowSettled = {/,/^    asking\.onSlow/{ /^    asking\.onSlow/!p; }' YuyuCode/App/HostModel.swift
  echo '  }'
  sed -n '/^  func botAppear(/,/^  \/\/\/ 刷新单个 Bot/{ /^  \/\/\/ 刷新单个 Bot/!p; }' YuyuCode/App/HostModel.swift
  echo '}'
} > "$work/BotUnreadWiring.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library   -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks"   -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/BotUnreadWiring.swift" -o "$work/tests"
"$work/tests"
