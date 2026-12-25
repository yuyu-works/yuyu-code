import Foundation
import Testing

@testable import YuyuKit

@Suite("BotChannelReplyFiles")
struct BotChannelReplyFilesTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  @Test func decodesReplyFilesWithKindsSizesAndProblems() throws {
    let entry = ThreadEntry(json: [
      "kind": "bot_channel_reply",
      "id": "cr:1",
      "botId": "b1",
      "replyId": "r1",
      "channelKey": "feishu:main",
      "channelTitle": "Feishu",
      "chatTitle": "Ops",
      "body": "Here are the logs",
      "files": [
        ["name": "report.pdf", "size": 4096, "kind": "file"],
        ["name": "chart.png", "size": 8192, "kind": "image"],
        ["name": "secret.zip", "size": 1024, "kind": "file", "problem": "unsupported"],
        ["name": "gone.txt", "size": 512, "kind": "file", "problem": "missing"],
        ["name": "edited.log", "size": 256, "kind": "file", "problem": "changed"],
      ],
      "state": "waiting",
    ])
    guard case .botChannelReply(let reply) = entry else {
      Issue.record("Expected botChannelReply entry")
      return
    }
    #expect(reply.replyFiles.count == 5)
    #expect(reply.replyFiles[0].name == "report.pdf" && reply.replyFiles[0].size == 4096 && reply.replyFiles[0].kind == .file && reply.replyFiles[0].problem == nil)
    #expect(reply.replyFiles[1].kind == .image)
    #expect(reply.replyFiles[2].problem == .unsupported)
    #expect(reply.replyFiles[3].problem == .missing)
    #expect(reply.replyFiles[4].problem == .changed)
    #expect(reply.sentFileCount == 2)
  }

  @Test func channelReplyCardListsMarkedFilesGatesFoldedAskAndFilesAndLineShowsFileCount() throws {
    let source = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Bots/BotThreadCardsV2.swift"),
      encoding: .utf8)
    let cardStart = try #require(source.range(of: "struct BotChannelReplyCard:")).lowerBound
    let editorStart = try #require(source.range(of: "private struct BotReplyEditor:")).lowerBound
    let cardSlice = String(source[cardStart..<editorStart])

    #expect(cardSlice.contains("BotChannelReplyAskView("))
    #expect(cardSlice.contains("BotChannelReplyFilesView("))
    #expect(cardSlice.contains("RequestFoldGate()"))
    #expect(cardSlice.contains("if send, foldGate.revealIfFolded() { return }"))
    #expect(cardSlice.contains("VisibleText.marked(file.name)"))
    #expect(cardSlice.contains("channel-reply-ask:"))
    #expect(cardSlice.contains("channel-reply-files:"))

    let lineStart = try #require(source.range(of: "struct BotChannelReplyLine:")).lowerBound
    let workStart = try #require(source.range(of: "struct BotWorkRequestCard:")).lowerBound
    let lineSlice = String(source[lineStart..<workStart])
    #expect(lineSlice.contains("entry.sentFileCount"))
    #expect(lineSlice.contains("With 1 file"))
  }
}
