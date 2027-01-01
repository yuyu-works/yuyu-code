#!/bin/bash
# Exercise the app's inbox and clock observation with a prebuilt YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/inbox.XXXXXX")
trap 'rm -r -- "$work"' EXIT
dev=$(xcode-select -p)
if [[ -d "$dev/Toolchains" ]]; then
  frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
  lib="$dev/Toolchains/XcodeDefault.xctoolchain/usr/lib"
else
  frameworks="$dev/Library/Developer/Frameworks"
  lib="$dev/usr/lib"
fi
if [[ -f "$bin/YuyuKit.o" ]]; then
  kit=(-I "$bin" "$bin/YuyuKit.o")
else
  kit=(-I "$bin/Modules" "$bin"/YuyuKit.build/*.o)
fi

# Keep the app's request sharing, event handling, deferral scheduling and host observation.
{
  cat Tests/InboxSyncTests.swift
  echo 'extension AppModel {'
  sed -n '/^  func nextChange(/,/^  }/p' YuyuCode/AppGroup/AppGroupSync.swift
  echo '}'
  sed -n '/^private nonisolated struct NextChangeGate:/,/^}/p' YuyuCode/AppGroup/AppGroupSync.swift
  echo 'extension NotificationsModel {
  func followClocks(_ app: AppModel) async {
    while !Task.isCancelled {'
  sed -n '/^  private func followHosts()/,/^  }/ {
    /^      keepPushHosts()/,/^      }/p
  }' YuyuCode/Notifications/NotificationsModel.swift
  echo '    }
  }
}'
  echo 'final class AgentInboxStore: StoreFixture {'
  sed -n '
    /^  private(set) var state = AgentInboxReducerState()/,/^  }/p
    /^  enum ListResult /p
    /private var loadingHosts:/,/^  @ObservationIgnored private var lastRemovals:/ { /lastRemovals/!p; }
    /^  func applyEvent(hostId:/,/^  }/p
    /^  func removeHost(/,/^  }/p
    /^  func beginFullReload(on:/,/^  }/p
    /^  func syncClocks(/,/^  }/p
    /^  func markRead(host:/,/^  }/p
    /^  func isSending(/,/^  }/p
    /^  func refresh(hosts:/,/^  \/\/ MARK: - Read State Actions/p
  ' YuyuCode/Overview/AgentInboxStore.swift
  echo '}'
  page=YuyuCode/Overview/InboxDetailPage.swift
  echo 'extension HostModel {'
  sed -n '/^  var isOffline: Bool /p' YuyuCode/Home/HomeRows.swift
  echo '}
extension InboxDetailPage {
  func appear() {'
  sed -n '/^    \.onAppear {/,/^    }/ { /^    \.onAppear/d; /syncAutoRead()/d; p; /^    }/q; }' "$page"
  echo '  func changed(_ destination: InboxDetailRoute?) {'
  sed -n '/^    \.onChange(of: pendingDestination,/,/^    }/ { /^    \.onChange/d; p; }' "$page"
  echo '  func load() async {'
  sed -n '
    /^    \.task(id: missingLoadKey)/,/^    }/ { /^    \.task/d; p; }
    /^  private func rememberPendingSource(/,/^  }/p
    /^  private func resolvePending(/,/^  }/p
    /^  private var pendingDestination:/,/^  }/p
    /^  private var missingHost:/,/^  }/p
    /^  private var missingLoadKey:/,/^  }/p
  ' "$page"
  echo '}'
} > "$work/Inbox.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library -target "$(uname -m)-apple-macosx15.0" \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" "${kit[@]}" "$work/Inbox.swift" -o "$work/tests"
"$work/tests"
