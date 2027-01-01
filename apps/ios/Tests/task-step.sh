#!/bin/bash
# Run the task page's answer commands against an offline host and an already built macOS YuyuKit.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${1:-Packages/YuyuKit/.build/debug}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
frameworks="$(xcrun --show-sdk-platform-path)/Developer/Library/Frameworks"
{
  cat Tests/TaskStepTests.swift
  sed -n '/^private let workflow:/,/^private func session(/{ /^private func session(/!p; }' \
    Packages/YuyuKit/Tests/YuyuKitTests/WorkflowTests.swift
  echo 'enum TaskDock {'
  sed -n '/^  static func needs(/,/^  }/p' YuyuCode/Tasks/TaskDock.swift
  echo '}'
  sed -n '/^enum TaskDockWords {/,/^  }/p' YuyuCode/Tasks/TaskDock.swift
  echo '}'
  sed '/^struct TaskLeftNotes:/,$d' YuyuCode/Tasks/TaskAnswers.swift
  sed -n '1,/^  func start() async {/{ /^  func start()/!p; }
    /^  func read() async {/,/^  private func receive(/{ /^  private func receive(/!p; }' YuyuCode/Tasks/TaskModel.swift
  awk '/^  func pin\(/ { pin=1 } show; pin && /^  }/ { show=1 }' YuyuCode/Tasks/TaskModel.swift
} > "$work/Page.swift"

swiftc -j 1 -swift-version 6 -default-isolation MainActor -parse-as-library \
  -plugin-path "$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host/plugins/testing" \
  -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" -I "$bin/Modules" \
  "$bin"/YuyuKit.build/*.o "$work/Page.swift" -o "$work/tests"
"$work/tests" --no-parallel
