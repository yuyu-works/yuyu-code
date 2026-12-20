import Foundation

extension AgentStatus {
  /// Older hosts offer the same method in a terminal and cannot return a code to the phone.
  public var supportsCodexDeviceSignIn: Bool {
    (harnessId ?? id) == "codex"
      && authMethods?.contains {
        $0.id == CodexDeviceSignIn.method && $0.type == "agent" && $0.delegated == true
      } == true
  }
}

/// Each attempt owns its page event and cancellation. The code never enters the host cache.
public struct CodexDeviceSignIn: Sendable, Equatable {
  fileprivate static let method = "chat-gpt-device-code"
  public static let page = "https://auth.openai.com/codex/device"
  private let agentId: String
  private let signInId = UUID().uuidString.lowercased()

  public init(agentId: String) { self.agentId = agentId }

  public func start(on client: HostClient) async throws {
    try await client.send(
      "agents.authenticate",
      ["agentId": .string(agentId), "methodId": .string(Self.method), "signInId": .string(signInId)])
  }

  public func cancel(on client: HostClient) async throws {
    try await client.send("agents.cancelSignIn", ["agentId": .string(agentId), "signInId": .string(signInId)])
  }

  public func code(in event: JSONValue) -> String? {
    guard event["type"]?.stringValue == "agents.signInLink", event["agentId"]?.stringValue == agentId,
      event["signInId"]?.stringValue == signInId, event["url"]?.stringValue == Self.page,
      let code = event["deviceCode"]?.stringValue, code.wholeMatch(of: /[A-Z0-9]{4}-[A-Z0-9]{4,5}/) != nil
    else { return nil }
    return code
  }
}
