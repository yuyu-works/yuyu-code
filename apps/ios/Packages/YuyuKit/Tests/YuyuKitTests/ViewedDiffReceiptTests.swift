import Foundation
import Testing

@testable import YuyuKit

@Suite("ViewedDiffReceipt")
struct ViewedDiffReceiptTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func makeFileDiffs(path: String = "/p/a.swift", oldText: String = "old", newText: String = "new") throws
    -> [ToolEntry.FileDiff]
  {
    let entry = ThreadEntry(json: [
      "kind": "tool", "id": "t1", "title": "Edit", "toolKind": "edit", "status": "pending",
      "content": [["type": "diff", "path": .string(path), "oldText": .string(oldText), "newText": .string(newText)]],
      "locations": [["path": .string(path)]],
      "permission": [
        "requestId": "req1", "risk": "safe",
        "options": [["id": "once", "name": "Allow once", "kind": "allow_once"]],
      ],
      "permissionResult": nil,
    ])
    guard case .tool(let tool) = entry else {
      throw NSError(domain: "ViewedDiffReceiptTests", code: 1)
    }
    return tool.fileDiffs(folder: "/p")
  }

  @Test func staysValidForSameUnchangedRequestAndInvalidatesOnRequestOrDiffChange() throws {
    let original = try makeFileDiffs(oldText: "let x = 1", newText: "let x = 2")
    let receipt = ViewedDiffReceipt(requestKey: "t1:req1", files: original)

    // Same request and unchanged diff stays viewed after closing the drawer.
    #expect(receipt.matches(requestKey: "t1:req1", files: original))

    // Different request key with identical diff does not count as viewed.
    #expect(!receipt.matches(requestKey: "t1:req2", files: original))

    // Same request key with modified diff does not count as viewed.
    let changed = try makeFileDiffs(oldText: "let x = 1", newText: "let x = 3")
    #expect(!receipt.matches(requestKey: "t1:req1", files: changed))

    // DiffHeightSample returns 0 whenever requestKey or files differ.
    let sample = DiffHeightSample(requestKey: "t1:req1", files: original, height: 96)
    #expect(sample.height(for: "t1:req1", files: original) == 96)
    #expect(sample.height(for: "t1:req2", files: original) == 0)
    #expect(sample.height(for: "t1:req1", files: changed) == 0)
  }

  @Test func requestAskRecordsViewedDiffOnDrawerAppearAndClearsOnDiffOrRequestChange() throws {
    let source = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestCard.swift"),
      encoding: .utf8)

    let askStart = try #require(source.range(of: "struct RequestAsk: View")).lowerBound
    let askSlice = String(source[askStart...])

    #expect(!askSlice.contains("diffViewed = true"))
    #expect(askSlice.contains("viewedDiff = ViewedDiffReceipt(requestKey: diff.requestKey, files: diff.files)"))
    #expect(askSlice.contains("viewedDiff?.matches(requestKey: requestKey, files: files)"))
    #expect(askSlice.contains(".onChange(of: currentDiffFiles)"))
    #expect(askSlice.contains("DiffHeightSample("))
  }
}
