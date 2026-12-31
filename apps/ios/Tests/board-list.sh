#!/bin/bash
# Like bot-archive-undo.sh, compile the app entry points against an already built YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d "${TMPDIR:-/tmp}/board.XXXXXX")
trap 'rm -r -- "$work"' EXIT
dev=$(xcode-select -p)
if [[ -d "$dev/Toolchains" ]]; then
  frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
  lib="$dev/Toolchains/XcodeDefault.xctoolchain/usr/lib"
else
  frameworks="$dev/Library/Developer/Frameworks"
  lib="$dev/usr/lib"
fi

# Keep message dispatch, the two list readers, retry and screen handoff in the app's
# own source. Leave out unrelated messages, disk writes and non-session lists.
{
  cat Tests/BoardListTests.swift
  echo 'extension HostModel {
  func publish() {'
  sed -n '/^    if boardListReady != cache.boardListReady/p' YuyuCode/App/HostModel.swift
  echo '  }'
  sed -n '
    /^  func start()/,/^  }/p
    /^  func remember(_ known:/,/^  }/p
    /^  func retry()/,/^  }/p
    /^  func screenChanged(/,/^  }/p
    /^  private func handle(_ messages:/,/^    switch message {/p
    /^    case .resync(let sessionId, let seq):/,/^    case .features(/ { /^    case .features(/!p; }
    /^    case .host(let known):/,/^    case .event(let json):/ { /^    case .event(/!p; }
  ' YuyuCode/App/HostModel.swift
  echo '    default: break
    }
  }'
  sed -n '
    /^  private func cancelSessionsRefresh()/,/^    \/\/ Apart, since older hosts/ p
    /^    if gaps.isEmpty {/,/^    if sessionsRead { cachedAt = nil }/p
    /^    deleteSavedThreads(of: deletedSessions)/p
  ' YuyuCode/App/HostModel.swift
  echo '  }'
  sed -n '/^  private func note(_ found:/,/^  }/p' YuyuCode/App/HostModel.swift
  echo '}'
  echo 'extension SessionModel {'
  sed -n '
    /^  func prefetch()/,/^  }/ { /tappedAt =/d; /firstFrame/d; p; }
    /^  private func releaseTap(/,/^  }/p
    /^  func appear(_ screen:/,/^    if let tapClaim { releaseTap/p
  ' YuyuCode/App/SessionModel.swift
  echo '  }'
  sed -n '/^  func disappear(_ screen:/,/^  }/p' YuyuCode/App/SessionModel.swift
  echo '}'
  cat Tests/InboxAlertTests.swift
  echo 'extension AgentInboxStore {'
  sed -n '/^  func deferRoutinesUntilListed(/,/^  }/p' YuyuCode/Overview/AgentInboxStore.swift
  echo '}'
  echo 'extension NotificationsModel {'
  sed -n '/^  func clearMessageNotifications(/,/^  }/p' YuyuCode/Notifications/NotificationsModel.swift
  echo '}'
} > "$work/Board.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$lib/swift/host/plugins/testing" -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" \
  -Xlinker -rpath -Xlinker "$frameworks/../usr/lib" -I "$bin/Modules" "$bin"/YuyuKit.build/*.o "$work/Board.swift" -o "$work/tests"
"$work/tests"
