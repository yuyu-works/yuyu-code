#!/bin/bash
# Run on macOS with an already built YuyuKit. The package cannot import the app target.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"

# Compile the app commands with the same main actor isolation and an offline host.
{
  echo 'import Foundation'
  echo 'import Observation'
  echo 'import YuyuKit'
  sed -n '/^struct Toast: Identifiable {/,/^}/p' YuyuCode/App/AppModel.swift
  sed -n '/^struct BotChatContext {/,/  func newChat(in /{ /  func newChat(in /!p; }' YuyuCode/Bots/HostBot.swift
  echo '}'
  awk '
    /^@Observable final class BotChatChanges/ { keep=1 }
    /^\/\/\/ One writer per restored composer/ { keep=0 }
    /^struct BotChatGone:/ { keep=1 }
    /^  func items\(for / { keep=0 }
    /^  func remove\(_ target:/ { keep=1 }
    /^struct BotChatAlerts:/ { keep=0 }
    /^extension BotChatActions/ { keep=1 }
    keep
  ' YuyuCode/Bots/BotChatActions.swift
} > "$work/Commands.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing" \
  -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" -I "$bin/Modules" \
  "$bin"/YuyuKit.build/*.o "$work/Commands.swift" Tests/BotArchiveUndoTests.swift -o "$work/tests"
"$work/tests" --no-parallel
