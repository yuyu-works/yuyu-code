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
