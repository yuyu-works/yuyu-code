#!/bin/bash
# Compile the app's batch entry points with an offline host against an already built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/market.XXXXXX")
trap 'rm -r -- "$work"' EXIT
dev=$(xcode-select -p)
if [[ -d "$dev/Toolchains" ]]; then
  frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
  lib="$dev/Toolchains/XcodeDefault.xctoolchain/usr/lib"
else
  frameworks="$dev/Library/Developer/Frameworks"
  lib="$dev/usr/lib"
fi
market=YuyuCode/Marketplace
{
  cat Tests/MarketBatchTests.swift
  sed '/^import SwiftUI/d' "$market/HostPlugins.swift"
  sed -n '/^private let contents:/,/^private func installed(/{ /^private func installed(/!p; }
    /^private func installed(/,/^}/p' Packages/YuyuKit/Tests/YuyuKitTests/PluginTests.swift
  sed -n '/^struct MarketToast:/,/^}/p' "$market/MarketplaceModel.swift"
  sed -n '/^struct McpCommandDraft {/,/^}/p' "$market/McpServerTabs.swift"
  sed -n '/^\/\/\/ Every computer.s Marketplace,/,/^  \/\/\/ Follows what is installed/{
    /var needs:/d; /var count:/d; /var read:/d; p;
  }' "$market/MarketFleet.swift"
  echo '}
  extension MarketplaceModel {'
  sed -n '
    /^  private func runKept(/,/^  }/p
    /^  func loadKept(/,/^  }/p
    /^  func checkSkillUpdates(/,/^  }/p
    /^  func loadSkillFiles(/,/^  }/p
    /^  func pendingUpdateSelection(/,/^  \/\/\/ Imports an external/p
    /^  private func settingsForEdit(/,/^  }/p
    /^  func editSkillsByID(/,/^  }/p
    /^  func show(/,/^  }/p
  ' "$market/MarketplaceModel.swift"
  sed -n '
    /^  static func pluginBusy(/p
    /^  private func runPluginSerial</,/^  }/p
    /^  func checkPluginUpdate(/,/^  }/p
  ' "$market/PluginActions.swift"
  sed -n '
    /^  func loadCommunityInstalled(/,/^  }/p
    /^  func updateCommunitySkill(/,/^  }/p
    /^  func addCommunityWorkflow(/,/^  }/p
  ' "$market/MarketCommunityModel.swift"
  echo '}'
} > "$work/Batch.swift"
swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/Batch.swift" -o "$work/tests"
"$work/tests" --no-parallel
