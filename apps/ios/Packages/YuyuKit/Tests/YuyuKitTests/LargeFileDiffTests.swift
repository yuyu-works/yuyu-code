import Foundation
import Testing

@testable import YuyuKit

@Suite("LargeFileDiff")
struct LargeFileDiffTests {
  @Test func decodesAndResolvesLargeFileWithBoundedPatch() throws {
    let patch = [
      "diff --git a/big.json b/big.json",
      "index 1111111..2222222 100644",
      "--- a/big.json",
      "+++ b/big.json",
      "@@ -10,3 +10,3 @@ section",
      "   \"a\": 1,",
      "-  \"b\": 2,",
      "+  \"b\": 3,",
      "   \"c\": 4",
      "@@ -50000 +50000,2 @@",
      "-  \"tail\": false",
      "\\ No newline at end of file",
      "+  \"tail\": true,",
      "+  \"done\": 1",
      "\\ No newline at end of file",
    ].joined(separator: "\n")

    let json = try JSONSerialization.data(withJSONObject: [
      "path": "big.json",
      "oldText": NSNull(),
      "newText": NSNull(),
      "binary": false,
      "tooLarge": true,
      "patch": patch,
    ])
    let diff = try JSONDecoder().decode(FileDiff.self, from: json)
    #expect(diff.tooLarge == true)
    #expect(diff.patch == patch)
    #expect(diff.tooLargeReason == nil)

    guard case .patch(let parsed) = diff.resolvePreview() else {
      Issue.record("Expected .patch preview for large diff carrying unified patch")
      return
    }
    #expect(parsed.insertions == 3)
    #expect(parsed.deletions == 2)
    #expect(parsed.hunks.count == 2)
    #expect(parsed.hunks[0].header == "@@ -10,3 +10,3 @@")
    #expect(parsed.hunks[1].header == "@@ -50000,1 +50000,2 @@")
    #expect(parsed.maxLineNumber == 50001)
    #expect(parsed.lines.count == 7)
    #expect(parsed.lines[0] == DiffLine(kind: .context, text: "  \"a\": 1,", oldNumber: 10, newNumber: 10))
    #expect(parsed.lines[1] == DiffLine(kind: .removed, text: "  \"b\": 2,", oldNumber: 11, newNumber: nil))
    #expect(parsed.lines[2] == DiffLine(kind: .added, text: "  \"b\": 3,", oldNumber: nil, newNumber: 11))
    #expect(parsed.lines[3] == DiffLine(kind: .context, text: "  \"c\": 4", oldNumber: 12, newNumber: 12))
    #expect(
      parsed.lines[4]
        == DiffLine(
          kind: .removed,
          text: "  \"tail\": false",
          oldNumber: 50000,
          newNumber: nil,
          noNewlineAtEndOfFile: true
        ))
    #expect(parsed.lines[5] == DiffLine(kind: .added, text: "  \"tail\": true,", oldNumber: nil, newNumber: 50000))
    #expect(
      parsed.lines[6]
        == DiffLine(
          kind: .added,
          text: "  \"done\": 1",
          oldNumber: nil,
          newNumber: 50001,
          noNewlineAtEndOfFile: true
        ))
  }

  @Test func decodesAndResolvesTooLargeReasonsWithoutPatch() throws {
    let cases: [(String, FileDiffTooLargeReason)] = [
      ("diff-too-large", .diffTooLarge),
      ("long-lines", .longLines),
      ("file-too-large", .fileTooLarge),
    ]
    for (wire, expected) in cases {
      let json = try JSONSerialization.data(withJSONObject: [
        "path": "huge.json",
        "oldText": NSNull(),
        "newText": NSNull(),
        "binary": false,
        "tooLarge": true,
        "tooLargeReason": wire,
      ])
      let diff = try JSONDecoder().decode(FileDiff.self, from: json)
      #expect(diff.patch == nil)
      #expect(diff.tooLargeReason == expected)
      #expect(diff.resolvePreview() == .tooLarge(expected))
    }

    // Unknown future reason codes decode safely instead of throwing.
    let futureJson = try JSONSerialization.data(withJSONObject: [
      "path": "future.json",
      "binary": false,
      "tooLarge": true,
      "tooLargeReason": "future-reason",
    ])
    let futureDiff = try JSONDecoder().decode(FileDiff.self, from: futureJson)
    #expect(futureDiff.tooLargeReason == nil)
    #expect(futureDiff.resolvePreview() == .tooLarge(.fileTooLarge))
  }

  @Test func preservesLegacyHostPayloadWithoutPatchOrReason() throws {
    let json = try JSONSerialization.data(withJSONObject: [
      "path": "legacy.json",
      "oldText": NSNull(),
      "newText": NSNull(),
      "binary": false,
      "tooLarge": true,
    ])
    let diff = try JSONDecoder().decode(FileDiff.self, from: json)
    #expect(diff.tooLarge == true)
    #expect(diff.patch == nil)
    #expect(diff.tooLargeReason == nil)
    #expect(diff.resolvePreview() == .tooLarge(.fileTooLarge))

    // Malformed patch falls back to the reported reason instead of producing an empty diff.
    let broken = FileDiff(
      path: "broken.json",
      oldText: nil,
      newText: nil,
      binary: false,
      tooLarge: true,
      patch: "diff --git a/broken.json b/broken.json\n",
      tooLargeReason: .diffTooLarge
    )
    #expect(broken.resolvePreview() == .tooLarge(.diffTooLarge))
  }

  @Test func handlesZeroCountHunksCrlfAndRejectsOrphanNoNewlineMarker() {
    let orphan = [
      "@@ -1,1 +1,1 @@",
      "\\ No newline at end of file",
      "-a",
      "+b",
    ].joined(separator: "\n")
    #expect(LineDiff(unifiedPatch: orphan) == nil)

    let pureInsertAndDelete = [
      "diff --git a/f.txt b/f.txt",
      "@@ -10,0 +11,2 @@",
      "+added 1",
      "+added 2",
      "@@ -20,2 +22,0 @@",
      "-deleted 1",
      "-deleted 2",
    ].joined(separator: "\r\n")
    let parsed = LineDiff(unifiedPatch: pureInsertAndDelete)
    #expect(parsed != nil)
    #expect(parsed?.insertions == 2)
    #expect(parsed?.deletions == 2)
    #expect(parsed?.hunks.count == 2)
    #expect(parsed?.lines[0] == DiffLine(kind: .added, text: "added 1", oldNumber: nil, newNumber: 11))
    #expect(parsed?.lines[1] == DiffLine(kind: .added, text: "added 2", oldNumber: nil, newNumber: 12))
    #expect(parsed?.lines[2] == DiffLine(kind: .removed, text: "deleted 1", oldNumber: 20, newNumber: nil))
    #expect(parsed?.lines[3] == DiffLine(kind: .removed, text: "deleted 2", oldNumber: 21, newNumber: nil))
  }

  @Test func resolvesLargePatchPreviewOffMainThread() async {
    var lines = [
      "diff --git a/large.json b/large.json",
      "--- a/large.json",
      "+++ b/large.json",
    ]
    for hunk in 0..<20 {
      let start = hunk * 100 + 1
      lines.append("@@ -\(start),3 +\(start),3 @@")
      lines.append("   \"before\": \(hunk),")
      lines.append("-  \"value\": \(hunk),")
      lines.append("+  \"value\": \(hunk + 1),")
      lines.append("   \"after\": \(hunk)")
    }
    let diff = FileDiff(
      path: "large.json",
      oldText: nil,
      newText: nil,
      binary: false,
      tooLarge: true,
      patch: lines.joined(separator: "\n"),
      tooLargeReason: nil
    )

    let preview = await Task.detached(priority: .userInitiated) {
      diff.resolvePreview()
    }.value

    guard case .patch(let parsed) = preview else {
      Issue.record("Expected .patch preview when resolved on a detached task")
      return
    }
    #expect(parsed.hunks.count == 20)
    #expect(parsed.insertions == 20)
    #expect(parsed.deletions == 20)
  }

  @Test func resolvesPreviewDiffTargetWithRenameOldPath() {
    let rootChanges = [
      ChangedFile(path: "docs/new-large.txt", oldPath: "docs/old-large.txt", status: .renamed, insertions: 2, deletions: 1),
    ]
    #expect(
      FilePreviewDiffTarget.resolve(
        projectRelativePath: "docs/new-large.txt",
        repoRoot: "/repo",
        projectPath: "/repo",
        changes: rootChanges
      ) == FilePreviewDiffTarget(path: "docs/new-large.txt", oldPath: "docs/old-large.txt")
    )

    let subChanges = [
      ChangedFile(path: "notes.txt", oldPath: "root-old.txt", status: .renamed, insertions: 1, deletions: 1),
      ChangedFile(
        path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt", status: .renamed,
        insertions: 3, deletions: 2),
    ]
    #expect(
      FilePreviewDiffTarget.resolve(
        projectRelativePath: "renamed.txt",
        repoRoot: "/repo",
        projectPath: "/repo/apps/mobile",
        changes: subChanges
      ) == FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt")
    )
    #expect(
      FilePreviewDiffTarget.resolve(
        projectRelativePath: "notes.txt",
        repoRoot: "/repo",
        projectPath: "/repo/apps/mobile",
        changes: subChanges
      ) == FilePreviewDiffTarget(path: "apps/mobile/notes.txt", oldPath: nil)
    )
  }

  @Test func previewDiffSkipsStatusAndChangesOnCommonPaths() async {
    let boundedPatch = [
      "diff --git a/src/App.swift b/src/App.swift",
      "--- a/src/App.swift",
      "+++ b/src/App.swift",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
    ].joined(separator: "\n")
    let commonResponses: [FileDiff?] = [
      FileDiff(path: "src/App.swift", oldText: "same\n", newText: "same\n"),
      FileDiff(path: "src/App.swift", oldText: "before\n", newText: "after\n"),
      FileDiff(path: "src/App.swift", oldText: nil, newText: nil, tooLarge: true, patch: boundedPatch),
      FileDiff(path: "src/App.swift", oldText: nil, newText: nil, tooLarge: true, tooLargeReason: .diffTooLarge),
      FileDiff(path: "src/App.swift", oldText: nil, newText: nil, tooLarge: true, tooLargeReason: .longLines),
      nil,
    ]
    for expected in commonResponses {
      var diffCalls: [FilePreviewDiffTarget] = []
      var statusCalls = 0
      var changesCalls = 0
      let result = await FilePreviewDiffTarget.loadDiff(
        projectRelativePath: "src/App.swift",
        fetchDiff: { target in
          diffCalls.append(target)
          return expected
        },
        fetchStatus: {
          statusCalls += 1
          return nil
        },
        fetchChanges: {
          changesCalls += 1
          return []
        }
      )
      #expect(result == expected)
      #expect(diffCalls == [FilePreviewDiffTarget(path: "src/App.swift", oldPath: nil)])
      #expect(statusCalls == 0)
      #expect(changesCalls == 0)
    }

    // Files opened from the Files tab with a known ChangedFile use it directly without extra RPCs.
    var knownDiffCalls: [FilePreviewDiffTarget] = []
    var knownStatusCalls = 0
    var knownChangesCalls = 0
    let known = ChangedFile(
      path: "docs/new-large.txt", oldPath: "docs/old-large.txt", status: .renamed, insertions: 1, deletions: 1)
    let knownExpected = FileDiff(path: "docs/new-large.txt", oldText: nil, newText: nil, tooLarge: true, patch: boundedPatch)
    let knownResult = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: "docs/new-large.txt",
      knownChange: known,
      fetchDiff: { target in
        knownDiffCalls.append(target)
        return knownExpected
      },
      fetchStatus: {
        knownStatusCalls += 1
        return nil
      },
      fetchChanges: {
        knownChangesCalls += 1
        return []
      }
    )
    #expect(knownResult == knownExpected)
    #expect(knownDiffCalls == [FilePreviewDiffTarget(path: "docs/new-large.txt", oldPath: "docs/old-large.txt")])
    #expect(knownStatusCalls == 0)
    #expect(knownChangesCalls == 0)
  }

  @Test func previewDiffFallsBackWithOldPathForRenamedLargeFile() async throws {
    let boundedPatch = [
      "diff --git a/docs/old-large.txt b/docs/new-large.txt",
      "--- a/docs/old-large.txt",
      "+++ b/docs/new-large.txt",
      "@@ -1,1 +1,1 @@",
      "-before",
      "+after",
    ].joined(separator: "\n")
    let rootStatus = try Self.makeGitStatus(projectPath: "/repo", repoRoot: "/repo")
    let rootChanges = [
      ChangedFile(
        path: "docs/new-large.txt", oldPath: "docs/old-large.txt", status: .renamed, insertions: 1, deletions: 1),
    ]
    var renamedCalls: [FilePreviewDiffTarget] = []
    var statusCalls = 0
    var changesCalls = 0
    let renamedResult = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: "docs/new-large.txt",
      fetchDiff: { target in
        renamedCalls.append(target)
        if target.oldPath == "docs/old-large.txt" {
          return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true, patch: boundedPatch)
        }
        return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true)
      },
      fetchStatus: {
        statusCalls += 1
        return rootStatus
      },
      fetchChanges: {
        changesCalls += 1
        return rootChanges
      }
    )
    #expect(
      renamedCalls == [
        FilePreviewDiffTarget(path: "docs/new-large.txt", oldPath: nil),
        FilePreviewDiffTarget(path: "docs/new-large.txt", oldPath: "docs/old-large.txt"),
      ])
    #expect(statusCalls == 1)
    #expect(changesCalls == 1)
    #expect(renamedResult?.patch == boundedPatch)

    // Subdirectory project file missing at repo root resolves repo-relative path and rename oldPath.
    let subStatus = try Self.makeGitStatus(projectPath: "/repo/apps/mobile", repoRoot: "/repo")
    let subChanges = [
      ChangedFile(
        path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt", status: .renamed,
        insertions: 1, deletions: 1),
    ]
    var subCalls: [FilePreviewDiffTarget] = []
    let subResult = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: "renamed.txt",
      fetchDiff: { target in
        subCalls.append(target)
        if target == FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt") {
          return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true, patch: boundedPatch)
        }
        return FileDiff(path: target.path, oldText: nil, newText: nil)
      },
      fetchStatus: { subStatus },
      fetchChanges: { subChanges }
    )
    #expect(
      subCalls == [
        FilePreviewDiffTarget(path: "renamed.txt", oldPath: nil),
        FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt"),
      ])
    #expect(subResult?.patch == boundedPatch)

    // Newly added file resolves to the same target and must not send a second fileDiff.
    var addedCalls: [FilePreviewDiffTarget] = []
    let addedInitial = FileDiff(path: "new-file.txt", oldText: nil, newText: "hello\n")
    let addedResult = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: "new-file.txt",
      fetchDiff: { target in
        addedCalls.append(target)
        return addedInitial
      },
      fetchStatus: { rootStatus },
      fetchChanges: {
        [ChangedFile(path: "new-file.txt", status: .untracked, insertions: 1, deletions: 0)]
      }
    )
    #expect(addedCalls == [FilePreviewDiffTarget(path: "new-file.txt", oldPath: nil)])
    #expect(addedResult == addedInitial)
  }

  @MainActor @Test func previewCoordinatorRendersBodyOnceBeforeInlineDiffArrives() async {
    let coordinator = FilePreviewRenderCoordinator()
    let bodyCounter = CounterBox()
    let diffGate = DeferredGate<String>()
    let sink = PreviewRenderSink()

    let diffTask = await coordinator.render(
      path: "src/App.swift",
      text: "line 1\nline 2",
      resetChanges: true,
      renderBody: {
        await bodyCounter.increment()
        return "highlighted:v1"
      },
      applyBody: { body, keepExistingChanges in
        sink.bodyWrites += 1
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in
        await diffGate.wait()
      },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )

    #expect(sink.body == "highlighted:v1")
    #expect(sink.changes == nil)
    #expect(sink.bodyWrites == 1)
    #expect(await bodyCounter.count == 1)

    await diffGate.waitUntilEntered()
    await diffGate.complete("changes:v1")
    await diffTask?.value

    #expect(sink.body == "highlighted:v1")
    #expect(sink.changes == "changes:v1")
    #expect(sink.bodyWrites == 1)
    #expect(await bodyCounter.count == 1)
  }

  @MainActor @Test func previewCoordinatorSilentReloadKeepsOrClearsChangesByText() async {
    let coordinator = FilePreviewRenderCoordinator()
    let sink = PreviewRenderSink()

    let initialTask = await coordinator.render(
      path: "src/App.swift",
      text: "v1",
      resetChanges: true,
      renderBody: { "body:v1" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in "changes:v1" },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    await initialTask?.value
    #expect(sink.body == "body:v1")
    #expect(sink.changes == "changes:v1")

    // Unchanged text during silent reload keeps existing markers while fresh diff loads.
    let unchangedGate = DeferredGate<String>()
    let unchangedTask = await coordinator.render(
      path: "src/App.swift",
      text: "v1",
      resetChanges: false,
      renderBody: { "body:v1" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await unchangedGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    #expect(sink.body == "body:v1")
    #expect(sink.changes == "changes:v1")
    await unchangedGate.waitUntilEntered()
    await unchangedGate.complete("changes:v1-refreshed")
    await unchangedTask?.value
    #expect(sink.changes == "changes:v1-refreshed")

    // Changed text during silent reload clears stale markers immediately before fresh diff arrives.
    let changedGate = DeferredGate<String>()
    let changedTask = await coordinator.render(
      path: "src/App.swift",
      text: "v2\nadded",
      resetChanges: false,
      renderBody: { "body:v2" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await changedGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    #expect(sink.body == "body:v2")
    #expect(sink.changes == nil)
    await changedGate.waitUntilEntered()
    await changedGate.complete("changes:v2")
    await changedTask?.value
    #expect(sink.body == "body:v2")
    #expect(sink.changes == "changes:v2")
  }

  @MainActor @Test func previewCoordinatorIgnoresStaleDiffOnTargetSwitchAndLoadDiffStopsOnCancel() async throws {
    let coordinator = FilePreviewRenderCoordinator()
    let staleDiffGate = DeferredGate<String>()
    let freshDiffGate = DeferredGate<String>()
    let sink = PreviewRenderSink()

    let staleDiffTask = await coordinator.render(
      path: "a.swift",
      text: "file A",
      resetChanges: true,
      renderBody: { "body:A" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await staleDiffGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    #expect(sink.body == "body:A")
    #expect(sink.changes == nil)
    await staleDiffGate.waitUntilEntered()

    // Switch to file B while file A's diff is still in flight.
    coordinator.reset(path: "b.swift")
    let freshDiffTask = await coordinator.render(
      path: "b.swift",
      text: "file B",
      resetChanges: true,
      renderBody: { "body:B" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await freshDiffGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    #expect(sink.body == "body:B")
    #expect(sink.changes == nil)
    await freshDiffGate.waitUntilEntered()
    await freshDiffGate.complete("changes:B")
    await freshDiffTask?.value
    #expect(sink.changes == "changes:B")

    // Stale file A diff resolves late and must not overwrite file B.
    await staleDiffGate.complete("changes:A")
    await staleDiffTask?.value
    #expect(sink.body == "body:B")
    #expect(sink.changes == "changes:B")

    // FilePreviewDiffTarget.loadDiff stops before sending follow-up RPCs when cancelled between steps.
    let step1Gate = DeferredGate<FileDiff?>()
    let statusCounter1 = CounterBox()
    let changesCounter1 = CounterBox()
    let cancelledStep1 = Task {
      await FilePreviewDiffTarget.loadDiff(
        projectRelativePath: "docs/new-large.txt",
        fetchDiff: { _ in await step1Gate.wait() },
        fetchStatus: {
          await statusCounter1.increment()
          return nil
        },
        fetchChanges: {
          await changesCounter1.increment()
          return []
        }
      )
    }
    await step1Gate.waitUntilEntered()
    cancelledStep1.cancel()
    await step1Gate.complete(FileDiff(path: "docs/new-large.txt", oldText: nil, newText: "new\n"))
    #expect(await cancelledStep1.value == nil)
    #expect(await statusCounter1.count == 0)
    #expect(await changesCounter1.count == 0)

    let rootStatus = try Self.makeGitStatus(projectPath: "/repo", repoRoot: "/repo")
    let step2Gate = DeferredGate<GitStatus?>()
    let changesCounter2 = CounterBox()
    let diffCounter2 = CounterBox()
    let cancelledStep2 = Task {
      await FilePreviewDiffTarget.loadDiff(
        projectRelativePath: "docs/new-large.txt",
        fetchDiff: { target in
          await diffCounter2.increment()
          return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true)
        },
        fetchStatus: { await step2Gate.wait() },
        fetchChanges: {
          await changesCounter2.increment()
          return []
        }
      )
    }
    await step2Gate.waitUntilEntered()
    cancelledStep2.cancel()
    await step2Gate.complete(rootStatus)
    #expect(await cancelledStep2.value == nil)
    #expect(await diffCounter2.count == 1)
    #expect(await changesCounter2.count == 0)

    let step3Gate = DeferredGate<[ChangedFile]>()
    let diffCounter3 = CounterBox()
    let cancelledStep3 = Task {
      await FilePreviewDiffTarget.loadDiff(
        projectRelativePath: "docs/new-large.txt",
        fetchDiff: { target in
          await diffCounter3.increment()
          return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true)
        },
        fetchStatus: { rootStatus },
        fetchChanges: { await step3Gate.wait() }
      )
    }
    await step3Gate.waitUntilEntered()
    cancelledStep3.cancel()
    await step3Gate.complete([
      ChangedFile(
        path: "docs/new-large.txt", oldPath: "docs/old-large.txt", status: .renamed, insertions: 1, deletions: 1),
    ])
    #expect(await cancelledStep3.value == nil)
    #expect(await diffCounter3.count == 1)
  }

  @MainActor @Test func previewCoordinatorSupersedesSaveWithImmediateExternalUpdate() async {
    let coordinator = FilePreviewRenderCoordinator()
    let sink = PreviewRenderSink()

    let initialTask = await coordinator.render(
      path: "src/App.swift",
      text: "v1",
      resetChanges: true,
      renderBody: { "body:v1" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in "changes:v1" },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    await initialTask?.value
    #expect(sink.changes == "changes:v1")

    // Save starts a managed render for "v2".
    let saveBodyGate = DeferredGate<String>()
    let saveDiffGate = DeferredGate<String>()
    let saveTask = coordinator.startRender(
      path: "src/App.swift",
      text: "v2",
      resetChanges: false,
      renderBody: { await saveBodyGate.wait() },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await saveDiffGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    await saveBodyGate.waitUntilEntered()

    // External update immediately supersedes save with "v3".
    let externalDiffGate = DeferredGate<String>()
    let externalDiffTask = await coordinator.render(
      path: "src/App.swift",
      text: "v3",
      resetChanges: false,
      renderBody: { "body:v3" },
      applyBody: { body, keepExistingChanges in
        sink.body = body
        if !keepExistingChanges { sink.changes = nil }
      },
      loadChanges: { _ in await externalDiffGate.wait() },
      applyChanges: { body, changes in
        sink.body = body
        sink.changes = changes
      }
    )
    #expect(sink.body == "body:v3")
    #expect(sink.changes == nil)

    // Stale save completes late and must not overwrite "v3".
    await saveBodyGate.complete("body:v2")
    await saveDiffGate.complete("changes:v2")
    await saveTask.value
    #expect(sink.body == "body:v3")
    #expect(sink.changes == nil)

    // External update's diff finishes cleanly.
    await externalDiffGate.waitUntilEntered()
    await externalDiffGate.complete("changes:v3")
    await externalDiffTask?.value
    #expect(sink.body == "body:v3")
    #expect(sink.changes == "changes:v3")
  }

  @Test func windowsSubdirectoryProjectNormalizesSeparatorsAndResolvesOldPath() async throws {
    let winSubStatus = try Self.makeGitStatus(
      projectPath: "C:\\repo\\apps\\mobile\\",
      repoRoot: "C:\\repo\\"
    )
    #expect(winSubStatus.projectRelative("apps/mobile/renamed.txt") == "renamed.txt")
    #expect(winSubStatus.projectRelative("notes.txt") == nil)

    let winSameRootStatus = try Self.makeGitStatus(
      projectPath: "C:\\repo\\",
      repoRoot: "C:/repo"
    )
    #expect(winSameRootStatus.projectRelative("docs/file.txt") == "docs/file.txt")

    let winChanges = [
      ChangedFile(path: "notes.txt", oldPath: "root-old.txt", status: .renamed, insertions: 1, deletions: 1),
      ChangedFile(
        path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt", status: .renamed,
        insertions: 2, deletions: 1),
    ]
    #expect(
      FilePreviewDiffTarget.resolve(
        projectRelativePath: "renamed.txt",
        status: winSubStatus,
        changes: winChanges
      ) == FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt")
    )
    #expect(
      FilePreviewDiffTarget.resolve(
        projectRelativePath: "notes.txt",
        status: winSubStatus,
        changes: winChanges
      ) == FilePreviewDiffTarget(path: "apps/mobile/notes.txt", oldPath: nil)
    )

    let boundedPatch = [
      "diff --git a/apps/legacy/origin.txt b/apps/mobile/renamed.txt",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
    ].joined(separator: "\n")
    var diffCalls: [FilePreviewDiffTarget] = []
    let result = await FilePreviewDiffTarget.loadDiff(
      projectRelativePath: "renamed.txt",
      fetchDiff: { target in
        diffCalls.append(target)
        if target == FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt") {
          return FileDiff(path: target.path, oldText: nil, newText: nil, tooLarge: true, patch: boundedPatch)
        }
        return FileDiff(path: target.path, oldText: nil, newText: nil)
      },
      fetchStatus: { winSubStatus },
      fetchChanges: { winChanges }
    )
    #expect(
      diffCalls == [
        FilePreviewDiffTarget(path: "renamed.txt", oldPath: nil),
        FilePreviewDiffTarget(path: "apps/mobile/renamed.txt", oldPath: "apps/legacy/origin.txt"),
      ])
    #expect(result?.patch == boundedPatch)
  }

  @MainActor @Test func previewCoordinatorCoalescesExternalChangesDuringInitialLoad() async {
    let coordinator = FilePreviewRenderCoordinator()
    let sink = PreviewRenderSink()
    let readGate = DeferredGate<String>()
    let followUpCounter = CounterBox()
    let diffInputs = StringListBox()

    let loadTask = Task { @MainActor in
      coordinator.reset(path: "src/App.swift")
      let initialText = await readGate.wait()
      let diffTask = await coordinator.render(
        path: "src/App.swift",
        text: initialText,
        resetChanges: true,
        renderBody: { "body:\(initialText)" },
        applyBody: { body, keepExistingChanges in
          sink.bodyWrites += 1
          sink.body = body
          if !keepExistingChanges { sink.changes = nil }
        },
        loadChanges: { body in
          await diffInputs.append(body)
          return "changes:\(body)"
        },
        applyChanges: { body, changes in
          sink.body = body
          sink.changes = changes
        },
        canRunPendingExternalReload: { true },
        runPendingExternalReload: { token in
          await followUpCounter.increment()
          guard coordinator.isCurrent(token) else { return nil }
          return await coordinator.render(
            path: "src/App.swift",
            text: "v2",
            resetChanges: false,
            renderBody: { "body:v2" },
            applyBody: { body, keepExistingChanges in
              sink.bodyWrites += 1
              sink.body = body
              if !keepExistingChanges { sink.changes = nil }
            },
            loadChanges: { body in
              await diffInputs.append(body)
              return "changes:\(body)"
            },
            applyChanges: { body, changes in
              sink.body = body
              sink.changes = changes
            }
          )
        }
      )
      await diffTask?.value
    }

    // Three external updates arrive while the initial read of v1 is still in flight.
    await readGate.waitUntilEntered()
    #expect(coordinator.recordExternalChange(for: "src/App.swift", canReloadNow: false) == false)
    #expect(coordinator.recordExternalChange(for: "src/App.swift", canReloadNow: false) == false)
    #expect(coordinator.recordExternalChange(for: "src/App.swift", canReloadNow: false) == false)

    await readGate.complete("v1")
    await loadTask.value

    #expect(await followUpCounter.count == 1)
    #expect(sink.body == "body:v2")
    #expect(sink.changes == "changes:body:v2")
    #expect(await diffInputs.items == ["body:v2"])

    // When the follow-up read sees an unchanged version, it skips re-rendering and loads v1's diff.
    let sameSink = PreviewRenderSink()
    let sameFollowUpCounter = CounterBox()
    let sameDiffInputs = StringListBox()
    coordinator.reset(path: "src/Same.swift")
    #expect(coordinator.recordExternalChange(for: "src/Same.swift", canReloadNow: false) == false)
    let sameDiffTask = await coordinator.render(
      path: "src/Same.swift",
      text: "v1",
      resetChanges: true,
      renderBody: { "body:v1" },
      applyBody: { body, keepExistingChanges in
        sameSink.bodyWrites += 1
        sameSink.body = body
        if !keepExistingChanges { sameSink.changes = nil }
      },
      loadChanges: { body in
        await sameDiffInputs.append(body)
        return "changes:\(body)"
      },
      applyChanges: { body, changes in
        sameSink.body = body
        sameSink.changes = changes
      },
      canRunPendingExternalReload: { true },
      runPendingExternalReload: { _ in
        await sameFollowUpCounter.increment()
        return nil
      }
    )
    await sameDiffTask?.value
    #expect(await sameFollowUpCounter.count == 1)
    #expect(sameSink.bodyWrites == 1)
    #expect(sameSink.body == "body:v1")
    #expect(sameSink.changes == "changes:body:v1")
    #expect(await sameDiffInputs.items == ["body:v1"])

    // Retrying the same path preserves a pending reload; switching to another path clears it.
    let retryFollowUpCounter = CounterBox()
    coordinator.reset(path: "src/Retry.swift")
    #expect(coordinator.recordExternalChange(for: "src/Retry.swift", canReloadNow: false) == false)
    coordinator.reset(path: "src/Retry.swift")
    let retryDiffTask = await coordinator.render(
      path: "src/Retry.swift",
      text: "v1",
      resetChanges: true,
      renderBody: { "body:v1" },
      applyBody: { _, _ in },
      loadChanges: { _ in "changes:v1" },
      applyChanges: { _, _ in },
      canRunPendingExternalReload: { true },
      runPendingExternalReload: { _ in
        await retryFollowUpCounter.increment()
        return nil
      }
    )
    await retryDiffTask?.value
    #expect(await retryFollowUpCounter.count == 1)

    let otherFollowUpCounter = CounterBox()
    #expect(coordinator.recordExternalChange(for: "src/Retry.swift", canReloadNow: false) == false)
    coordinator.reset(path: "src/Other.swift")
    let otherDiffTask = await coordinator.render(
      path: "src/Other.swift",
      text: "other",
      resetChanges: true,
      renderBody: { "body:other" },
      applyBody: { _, _ in },
      loadChanges: { _ in "changes:other" },
      applyChanges: { _, _ in },
      canRunPendingExternalReload: { true },
      runPendingExternalReload: { _ in
        await otherFollowUpCounter.increment()
        return nil
      }
    )
    await otherDiffTask?.value
    #expect(await otherFollowUpCounter.count == 0)
  }

  private static func makeGitStatus(projectPath: String, repoRoot: String?) throws -> GitStatus {
    var dict: JSONObject = [
      "projectPath": .string(projectPath),
      "head": ["branch": "main", "oid": "abc", "detached": false],
      "changes": ["staged": 0, "unstaged": 0, "untracked": 0, "conflicted": 0, "insertions": 0, "deletions": 0],
      "commits": [],
      "updatedAt": 1,
      "stale": false,
    ]
    if let repoRoot {
      dict["repo"] = ["root": .string(repoRoot), "gitDir": .string("\(repoRoot)/.git")]
    }
    return try JSONValue.object(dict).decode(as: GitStatus.self)
  }
}

private actor DeferredGate<Value: Sendable> {
  private var result: Value?
  private var waiters: [CheckedContinuation<Value, Never>] = []
  private var waitEntries = 0
  private var entryWaiters: [CheckedContinuation<Void, Never>] = []

  func wait() async -> Value {
    waitEntries += 1
    let pending = entryWaiters
    entryWaiters.removeAll()
    pending.forEach { $0.resume() }
    if let result { return result }
    return await withCheckedContinuation { continuation in
      waiters.append(continuation)
    }
  }

  func waitUntilEntered() async {
    if waitEntries > 0 { return }
    await withCheckedContinuation { continuation in
      entryWaiters.append(continuation)
    }
  }

  func complete(_ value: Value) {
    result = value
    let pending = waiters
    waiters.removeAll()
    pending.forEach { $0.resume(returning: value) }
  }
}

private actor CounterBox {
  private(set) var count = 0
  func increment() { count += 1 }
}

private actor StringListBox {
  private(set) var items: [String] = []
  func append(_ value: String) { items.append(value) }
}

@MainActor
private final class PreviewRenderSink {
  var body: String?
  var changes: String?
  var bodyWrites = 0
  nonisolated deinit {}
}
