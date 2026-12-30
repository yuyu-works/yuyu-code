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
