import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class ShownRecordingChannel: HostChannel {
  private let recorded = Mutex<[(method: String, params: JSONValue)]>([])
  private let response: JSONValue

  init(response: JSONValue = .null) {
    self.response = response
  }

  var last: (method: String, params: JSONValue)? {
    recorded.withLock { $0.last }
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    recorded.withLock { $0.append((method, params)) }
    return response
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

@Suite("AnswerShownDeclaration")
struct AnswerShownDeclarationTests {
  @Test func answerBotChangeDeclaresShownTools() async throws {
    let channel = ShownRecordingChannel()
    try await HostClient(channel: channel).answerBotChange("s1", entryId: "e1", decision: .confirm)
    #expect(channel.last?.method == "bots.answerChange")
    #expect(channel.last?.params["shown"] == .array([.string("tools")]))

    try await HostClient(channel: channel).answerBotChange("s1", entryId: "e1", decision: .decline)
    #expect(channel.last?.params["shown"] == nil)

    try await HostClient(channel: channel).answerBotChange("s1", entryId: "e1", decision: .confirm, shown: [])
    #expect(channel.last?.params["shown"] == nil)
  }

  @Test func answerBotChannelReplyDeclaresShownFiles() async throws {
    let botJson: JSONValue = [
      "id": "b1", "name": "Ops", "handle": "ops", "description": "", "agentId": "claude-code",
      "avatar": ["kind": "preset", "preset": "fox", "palette": "fox"], "targets": [],
      "scope": ["level": "read", "web": false], "limits": [:],
    ]
    let channel = ShownRecordingChannel(response: botJson)
    _ = try await HostClient(channel: channel).answerBotChannelReply(
      botId: "b1", replyId: "r1", sendToChannel: true)
    #expect(channel.last?.method == "bots.channelReplyAnswer")
    #expect(channel.last?.params["shown"] == .array([.string("files")]))
  }

  @Test func targetGrantAnswersFollowTheReviewedEntry() async throws {
    for register in [true, false] {
      let channel = ShownRecordingChannel()
      let client = HostClient(channel: channel)
      func card(_ revision: JSONValue) throws -> BotTargetAccessEntry {
        let raw: JSONValue = [
          "id": "target", "requestedProjectPath": "/repo", "level": "write",
          "requestedFolder": .bool(register), "registerProjectOnly": .bool(register),
          "existingFolderGrantLevel": register ? .null : .string("write"), "grantRevision": revision,
        ]
        return try raw.decode(as: BotTargetAccessEntry.self)
      }
      let first = try card(.null)
      let one = try card(.int(1))
      let two = try card(.int(2))
      #expect(one != two)
      for invalid: JSONValue in [.int(-1), .int(0), .string("1"), .bool(true), .int(1 << 53)] {
        let decoded = try card(invalid)
        #expect(decoded.grantRevision == nil)
      }
      for (entry, revision) in [(first, nil as Int?), (one, 1), (two, 2)] {
        try await client.answerBotTargetAccess(
          "s", entryId: entry.id, decision: .allowPermanent, projectMode: .selectedProjects,
          projectPaths: ["/repo"], level: .write, registerProject: register, reviewed: entry)
        #expect(channel.last?.params["grantRevision"] == revision.map(JSONValue.int))
      }
      try await client.answerBotTargetAccess("s", entryId: one.id, decision: .decline, reviewed: one)
      #expect(channel.last?.params["grantRevision"] == nil)
    }
  }

  @Test func projectActionKeepsTheSelectedLevelAcrossGrantChanges() async throws {
    let channel = ShownRecordingChannel()
    let client = HostClient(channel: channel)
    for folder in [true, false] {
      var card = BotTargetAccessEntry(
        id: "target", botId: "b", botName: "Bot", botHandle: "bot", requestedProjectPath: "/repo",
        requestedFolder: folder, level: .commands, grantsChecked: true, existingFolderGrantLevel: .write)
      for revision in 1...3 {
        card.grantRevision = revision
        card.existingComputerGrantLevel = revision == 2 ? .full : nil
        let preview = try #require(card.projectGrantPreview(at: .read))
        #expect(preview.level == (revision == 2 ? .full : .write))
        #expect(preview.computer == (revision == 2))
        #expect(preview.pathGrant == (revision != 2))
        for decision in [BotTargetAccessDecision.allowOnce, .allowPermanent] {
          for register in folder && decision == .allowPermanent ? [true, false] : [false] {
            try await client.answerBotTargetAccess(
              "s", entryId: card.id, decision: decision, projectMode: .selectedProjects,
              projectPaths: ["/repo"], level: .read, registerProject: register, reviewed: card, preview: preview)
            let params = try #require(channel.last?.params)
            #expect(params["level"] == .string("read"))
            #expect(params["grantRevision"] == .int(revision))
            #expect(params["registerProject"] == (register ? .bool(true) : nil))
            let project = decision == .allowPermanent && (register || !folder)
            let shown: JSONValue = project ? ["handoff", "grantOutcome"] : ["handoff"]
            #expect(params["shown"] == shown)
          }
        }
      }
    }
  }

  @Test func targetGrantPreviewBindsSourceLevelAndRevision() async throws {
    let channel = ShownRecordingChannel()
    let client = HostClient(channel: channel)
    for register in [true, false] {
      var card = BotTargetAccessEntry(
        id: "target", botId: "b", botName: "Bot", botHandle: "bot", requestedProjectPath: "/repo",
        requestedFolder: register, registerProjectOnly: register, level: .commands, grantsChecked: true,
        existingFolderGrantLevel: .write, existingComputerGrantLevel: .full)
      card.grantRevision = 1
      let old = try #require(card.projectGrantPreview(at: .read))
      #expect(old.level == .full && old.computer)
      try await client.answerBotTargetAccess(
        "s", entryId: card.id, decision: .allowPermanent, projectMode: .selectedProjects,
        projectPaths: ["/repo"], level: .read, registerProject: register, reviewed: card, preview: old)
      #expect(channel.last?.params["shown"] == .array([.string("handoff"), .string("grantOutcome")]))
      card.grantRevision = 2
      card.existingComputerGrantLevel = nil
      let selected = try #require(card.projectGrantPreview(at: .commands))
      #expect(selected.level == .commands && !selected.computer)
      let preview = try #require(card.projectGrantPreview(at: .read))
      #expect(preview.level == .write && !preview.computer)
      for shown in [nil, old, selected, preview] {
        try await client.answerBotTargetAccess(
          "s", entryId: card.id, decision: .allowPermanent, projectMode: .selectedProjects,
          projectPaths: ["/repo"], level: .read, registerProject: register, reviewed: card, preview: shown)
        let expected: JSONValue = shown == preview ? ["handoff", "grantOutcome"] : ["handoff"]
        #expect(channel.last?.params["shown"] == expected)
        #expect(channel.last?.params["grantRevision"] == .int(2))
      }
      for decision: BotTargetAccessDecision in [.allowOnce, .decline, .allowPermanent] {
        try await client.answerBotTargetAccess(
          "s", entryId: card.id, decision: decision, projectMode: .selectedProjects,
          projectPaths: ["/repo"], level: .commands, registerProject: register, reviewed: card, preview: selected)
        #expect(channel.last?.params["shown"] == .array([.string("handoff")]))
      }
    }
  }

  @Test func answerBotTargetAccessDeclaresShownHandoff() async throws {
    let channel = ShownRecordingChannel()
    try await HostClient(channel: channel).answerBotTargetAccess(
      "s1", entryId: "e2", decision: .allowOnce, projectMode: .selectedProjects, projectPaths: ["/p"], level: .read)
    #expect(channel.last?.method == "sessions.answerBotTargetAccess")
    #expect(channel.last?.params["shown"] == .array([.string("handoff")]))
  }

  @Test func answerProjectMcpDeclaresShownFolderTrust() async throws {
    let channel = ShownRecordingChannel()
    try await HostClient(channel: channel).answerProjectMcp("s1", entryId: "e3", choice: .use)
    #expect(channel.last?.method == "sessions.answerProjectMcp")
    #expect(channel.last?.params["shown"] == .array([.string("folderTrust")]))
  }

  @Test func answerExtensionChangeDeclaresShownAllowedTools() async throws {
    let channel = ShownRecordingChannel()
    try await HostClient(channel: channel).answerExtensionChange("s1", entryId: "e4", decision: .confirm)
    #expect(channel.last?.method == "market.answerExtensionChange")
    #expect(channel.last?.params["shown"] == .array([.string("allowedTools")]))
  }
}
