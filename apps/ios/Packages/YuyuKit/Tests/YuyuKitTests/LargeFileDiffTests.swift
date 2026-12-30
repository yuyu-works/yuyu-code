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
}
