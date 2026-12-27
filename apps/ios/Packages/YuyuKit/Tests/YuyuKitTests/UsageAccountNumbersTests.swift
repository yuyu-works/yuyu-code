import Foundation
import Testing

@testable import YuyuKit

@Suite struct UsageAccountNumbersTests {
  private func agent(_ id: String, _ name: String, email: String? = nil, workspace: String? = nil) throws -> AgentStatus
  {
    var data: JSONObject = [
      "id": .string(id), "name": .string(name), "harnessName": "Codex", "state": "ready", "limits": [],
    ]
    if let email {
      var account: JSONObject = ["kind": "account", "label": "Team", "email": .string(email)]
      if let workspace { account["id"] = .string(workspace) }
      data["account"] = .object(account)
    }
    return try JSONValue.object(data).decode()
  }

  @Test func numbersFollowAccountsAcrossSortsAndRestarts() throws {
    var book = UsageAccountNumbers()
    let a = try agent("codex", "Night shift", email: "one@example.com", workspace: "east")
    let b = try agent("codex~work", "Personal", email: "one@example.com", workspace: "west")
    let c = try agent("codex~third", "other@example.com", email: "other@example.com")
    func show(_ items: [AgentStatus]) -> [String: String] {
      let hosts = [("one", items)]
      return book.labels(hosts: hosts, accounts: PlanReadings(hosts: hosts).accounts)
    }
    let first = show([a, b])
    #expect(first["account:codex\n#east"] == "Codex 1")
    #expect(first["account:codex\n#west"] == "Codex 2")
    let saved = try JSONEncoder().encode(book)
    book = try JSONDecoder().decode(UsageAccountNumbers.self, from: saved)
    #expect(show([b, a]) == first)
    #expect(show([b]).values.first == "Codex")
    #expect(show([a, b]) == first)
    let changed = show([c, b])
    #expect(Set(changed.values) == ["Codex 2", "Codex 3"])
    let output = (Array(first.values) + Array(changed.values)).joined() + String(decoding: saved, as: UTF8.self)
    for secret in ["one@example.com", "other@example.com", "Night shift", "Personal", "east", "west"] {
      #expect(!output.contains(secret))
    }
  }

  @Test func adoptsAnIdAndKeepsUnidentifiedAgentsApart() throws {
    var book = UsageAccountNumbers()
    let old = try agent("codex", "Private", email: "me@example.com")
    let current = try agent("codex~work", "Other", email: "me@example.com", workspace: "team")
    let local = try agent("codex~local", "Custom")
    func show(_ hosts: [(String, [AgentStatus])]) -> [String: String] {
      book.labels(hosts: hosts, accounts: PlanReadings(hosts: hosts).accounts)
    }
    let initial = show([("a", [old, local]), ("b", [local])])
    #expect(Set(initial.values) == ["Codex 1", "Codex 2", "Codex 3"])
    let offline = show([("b", [local]), ("a", [current])])
    #expect(offline["account:codex\n#team"] == "Codex 1")
    #expect(offline["b/codex~local"] == "Codex 3")
    let back = show([("a", [current, local]), ("b", [local, old])])
    #expect(back["a/codex~local"] == "Codex 2")
    #expect(back.count == 3)
  }
}
