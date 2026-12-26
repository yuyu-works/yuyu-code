import CryptoKit
import Foundation

/// The device's first-seen order. Keep retired slots so that a different account never
/// acquires their numbers. Neither a mailbox nor a user's label belongs in this record.
public struct UsageAccountNumbers: Codable, Equatable, Sendable {
  private var numbers: [String: [String: Int]] = [:]

  public init() {}

  private func digest(_ key: String) -> String {
    Data(SHA256.hash(data: Data(key.utf8))).base64EncodedString()
  }

  /// Use the quota card's identity across computers. An unidentified agent is local to its host.
  public mutating func labels(
    hosts: [(id: String, agents: [AgentStatus])], accounts: AccountKeys,
    history: [String] = []
  ) -> [String: String] {
    var slots: [String: (name: String, number: Int)] = [:]
    var counts: [String: Int] = [:]
    var known: Set<String> = []
    func assign(_ key: String, name: String, previous: String? = nil) {
      guard slots[key] == nil else { return }
      let token = digest(key)
      var group = numbers[name] ?? [:]
      if group[token] == nil, let previous, previous != key {
        group[token] = group.removeValue(forKey: digest(previous))
      }
      let number = group[token] ?? ((group.values.max() ?? 0) + 1)
      group[token] = number
      numbers[name] = group
      slots[key] = (name, number)
      counts[name, default: 0] += 1
    }

    for host in hosts {
      for agent in host.agents {
        known.insert(agent.id)
        let identity = agent.accountIdentity
        let key = accounts.key(of: identity).map { "account:" + $0 } ?? "\(host.id)/\(agent.id)"
        var previous: String?
        if let email = identity.byEmail {
          let old = "account:" + email
          if accounts.current([old], prefix: "account:") == [key] { previous = old }
        }
        let reported = agent.harnessName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = reported.flatMap { $0.isEmpty || $0.contains("@") ? nil : $0 } ?? Self.harness(agent.id)
        assign(key, name: name, previous: previous)
      }
    }
    for id in history where !known.contains(id) {
      assign("history/" + id, name: Self.harness(id))
    }
    return slots.mapValues { slot in
      counts[slot.name] == 1 ? slot.name : "\(slot.name) \(slot.number)"
    }
  }

  /// Older computers and historical usage may report only the id. Never show its account suffix.
  private static func harness(_ id: String) -> String {
    switch id.prefix(while: { $0 != "~" }) {
    case "claude-code": "Claude Code"
    case "codex": "Codex"
    case "gemini": "Gemini CLI"
    case "opencode": "OpenCode"
    case "antigravity": "Antigravity"
    default: t("the agent")
    }
  }
}
