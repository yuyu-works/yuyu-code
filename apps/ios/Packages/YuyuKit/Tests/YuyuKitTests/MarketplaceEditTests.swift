import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class MarketplaceEditChannel: HostChannel {
  private let handler: @Sendable (String, JSONValue) throws -> JSONValue
  private let calls = Mutex<[(method: String, params: JSONValue)]>([])

  init(_ handler: @escaping @Sendable (String, JSONValue) throws -> JSONValue) {
    self.handler = handler
  }

  var recorded: [(method: String, params: JSONValue)] { calls.withLock { $0 } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    calls.withLock { $0.append((method, params)) }
    return try handler(method, params)
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func makeServer(id: String, name: String) -> MarketServer {
  MarketServer(
    id: id,
    name: name,
    title: name.capitalized,
    source: "registry",
    version: "1.0.0",
    spec: McpSpec(json: [
      "type": "http", "transport": "streamable-http", "url": .string("https://\(name).example.com/mcp"),
      "headers": [],
    ]),
    agents: .all,
    on: true
  )
}

private func makeSkill(id: String, name: String) -> MarketSkill {
  MarketSkill(
    id: id,
    name: name,
    description: "Skill \(name)",
    source: "catalog",
    origin: "https://example.com/skills",
    version: "1.0.0",
    agents: .all,
    on: true
  )
}

@Test func rejectedMarketKeysStayInTheDraftUntilReviewAndAnotherSave() async throws {
  var server = makeServer(id: "io.example/alpha", name: "alpha")
  server.spec = McpSpec(json: [
    "type": "http", "url": "https://new.example.com:8443/mcp?query=hidden",
    "headers": [["input": true, "name": "Authorization", "secret": true]],
  ])
  let current = try JSONValue(encoding: server)
  server.spec = McpSpec(json: [
    "type": "http", "url": "https://old.example.com/mcp",
    "headers": [["input": true, "name": "Authorization", "secret": true]],
  ])
  let refusal = HostRequestError(code: "invalid_params", message: "Server changed")
  let channel = MarketplaceEditChannel { method, params in
    if method == "settings.get" {
      return [
        "marketplace": ["mcp": [current], "skills": []],
        "mcpKeyTargetVersions": ["io.example/alpha": "next"],
      ]
    }
    guard params["expectedTargetVersion"] == "next" else { throw refusal }
    return ["io.example/alpha": ["Authorization"]]
  }
  let client = HostClient(channel: channel)
  var draft = MarketKeyDraft(hostId: "host", server: server, targetVersion: "first")
  draft.values["Authorization"] = "sample"
  let initial = draft
  let id = server.id
  await #expect(throws: refusal) {
    try await client.setMarketKeys(
      serverId: id, values: initial.values, expectedTargetVersion: initial.targetVersion)
  }
  let refreshed = try await client.marketplace()
  let review = draft.review(hostId: "host", settings: refreshed)
  #expect(review == .changed(version: "next", origin: "https://new.example.com:8443", checkOnComputer: false))
  #expect(draft.targetVersion == "first")
  #expect(draft.review(hostId: "other", settings: refreshed) == .unavailable)
  var changed = refreshed
  changed.mcp[0].spec = McpSpec(json: ["type": "http", "headers": []])
  #expect(draft.review(hostId: "host", settings: changed) == .unavailable)
  draft.confirm(review, hostId: "host", settings: changed)
  #expect(draft.targetVersion == "first")
  draft.confirm(review, hostId: "host", settings: refreshed)
  #expect(draft.review(hostId: "host", settings: refreshed) == .ready)
  #expect(draft.targetVersion == "next")
  #expect(draft.values.count == 1)
  #expect(channel.recorded.map(\.method) == ["marketplace.setKeys", "settings.get"])
  let saved = try await client.setMarketKeys(
    serverId: server.id, values: draft.values, expectedTargetVersion: draft.targetVersion)
  #expect(saved[server.id] == ["Authorization"])
  #expect(channel.recorded.map(\.method) == ["marketplace.setKeys", "settings.get", "marketplace.setKeys"])
}

@Test func keyDraftIgnoresDescriptionsAndRequiresComputerReviewForAnUnchangedOrigin() throws {
  func settings(_ version: String, _ help: String, prefix: String = "Bearer ") throws -> MarketSettings {
    var server = makeServer(id: "io.example/alpha", name: "alpha")
    server.spec = McpSpec(json: [
      "type": "http", "url": "https://same.example/mcp?hidden=1",
      "headers": [
        ["input": true, "name": "Authorization", "secret": true,
         "description": .string(help), "prefix": .string(prefix)],
        ["input": true, "name": "Host"],
      ],
    ])
    return try MarketSettings(hostSettings: [
      "marketplace": ["mcp": [try JSONValue(encoding: server)], "skills": []],
      "mcpKeyTargetVersions": ["io.example/alpha": .string(version)],
    ])
  }
  let opened = try settings("first", "Old description")
  var draft = MarketKeyDraft(hostId: "host", server: opened.mcp[0], targetVersion: "first")
  draft.values["Authorization"] = "sample"
  let edited = try settings("first", "New description")
  #expect(draft.review(hostId: "host", settings: edited) == .ready)
  let rebound = try settings("next", "New description", prefix: "Basic ")
  #expect(draft.review(hostId: "host", settings: rebound) == .unavailable)
  let moved = try settings("next", "New description")
  let review = draft.review(hostId: "host", settings: moved)
  #expect(review == .changed(version: "next", origin: "https://same.example", checkOnComputer: true))
  #expect(draft.targetVersion == "first")
  draft.confirm(review, hostId: "host", settings: moved)
  #expect(draft.targetVersion == "next")
  #expect(draft.values.count == 1)
  #expect(draft.review(hostId: "host", settings: moved) == .ready)
}

@Test(arguments: [false, true]) func marketKeysUseTheTargetFromTheOpenedSettings(versioned: Bool) async throws {
  let server = makeServer(id: "io.example/alpha", name: "alpha")
  let marketplace: JSONValue = ["mcp": [try JSONValue(encoding: server)], "skills": []]
  let refusal = HostRequestError(code: "invalid_params", message: "Server changed")
  let channel = MarketplaceEditChannel { method, params in
    if method == "settings.get" || method == "settings.update" {
      var settings: JSONObject = ["marketplace": marketplace]
      if versioned {
        settings["mcpKeyTargetVersions"] = .object([server.id: method == "settings.get" ? "first" : "next"])
      }
      return .object(settings)
    }
    #expect(method == "marketplace.setKeys")
    let expected: JSONValue? = versioned ? .string("first") : nil
    #expect(params["expectedTargetVersion"] == expected)
    #expect(params["patch"] == ["serverId": .string(server.id), "values": ["Authorization": .null]])
    throw refusal
  }
  let client = HostClient(channel: channel)
  let opened = try await client.marketplace()
  #expect(try JSONValue(encoding: opened) == marketplace)
  let updated = try await client.editMarketServers(put: [server])
  #expect(updated.mcpKeyTargetVersions[server.id] == (versioned ? "next" : nil))
  await #expect(throws: refusal) {
    try await client.setMarketKeys(
      serverId: server.id, values: ["Authorization": nil],
      expectedTargetVersion: opened.mcpKeyTargetVersions[server.id])
  }
  #expect(channel.recorded.map(\.method) == ["settings.get", "settings.update", "marketplace.setKeys"])
}

@Test func editMarketServersUsesIncrementalMcpEditWithoutFullListReplacement() async throws {
  let existing = makeServer(id: "io.example/alpha", name: "alpha")
  let added = makeServer(id: "io.example/beta", name: "beta")
  let channel = MarketplaceEditChannel { method, params in
    #expect(method == "settings.update")
    let market = params["patch"]?["marketplace"]
    #expect(market?["mcp"] == nil)
    let put = try JSONValue(encoding: [added])
    #expect(market?["mcpEdit"] == ["put": put])
    return [
      "marketplace": [
        "mcp": try market?["mcp"] ?? JSONValue(encoding: [existing, added]),
        "skills": [],
      ]
    ]
  }

  let updated = try await HostClient(channel: channel).editMarketServers(put: [added])
  #expect(updated.mcp.map(\.id) == [existing.id, added.id])
  #expect(channel.recorded.map(\.method) == ["settings.update"])
}

@Test func editMarketServersLegacyHostReadsAuthoritativeListBeforeMerging() async throws {
  let existing = makeServer(id: "io.example/existing", name: "existing")
  let added = makeServer(id: "io.example/added", name: "added")
  let channel = MarketplaceEditChannel { method, params in
    switch method {
    case "settings.update":
      if params["patch"]?["marketplace"]?["mcpEdit"] != nil {
        throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.mcpEdit""#)
      }
      let sent = try (params["patch"]?["marketplace"]?["mcp"] ?? .null).decode(as: [MarketServer].self)
      return [
        "marketplace": [
          "mcp": try JSONValue(encoding: sent),
          "skills": [],
        ]
      ]
    case "settings.get":
      return [
        "marketplace": [
          "mcp": try JSONValue(encoding: [existing]),
          "skills": [],
        ]
      ]
    default:
      throw HostRequestError(code: "unknown_method", message: method)
    }
  }

  let updated = try await HostClient(channel: channel).editMarketServers(put: [added])
  #expect(updated.mcp.map(\.id) == [existing.id, added.id])
  #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get", "settings.update"])
}

@Test func editMarketServersLegacyFallbackDoesNotWriteWhenFreshReadFails() async {
  let added = makeServer(id: "io.example/added", name: "added")
  let channel = MarketplaceEditChannel { method, params in
    switch method {
    case "settings.update":
      if params["patch"]?["marketplace"]?["mcpEdit"] != nil {
        throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.mcpEdit""#)
      }
      Issue.record("Must not send full-list replacement when settings.get failed")
      return ["marketplace": ["mcp": [], "skills": []]]
    case "settings.get":
      throw HostRequestError(code: "offline", message: "The host is offline.")
    default:
      throw HostRequestError(code: "unknown_method", message: method)
    }
  }

  await #expect(throws: HostRequestError(code: "offline", message: "The host is offline.")) {
    try await HostClient(channel: channel).editMarketServers(put: [added])
  }
  #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get"])
}

@Test func editMarketSkillsUsesIncrementalSkillsEditWithoutFullListReplacement() async throws {
  let existing = makeSkill(id: "example/skills:alpha", name: "alpha")
  let added = makeSkill(id: "example/skills:beta", name: "beta")
  let channel = MarketplaceEditChannel { method, params in
    #expect(method == "settings.update")
    let market = params["patch"]?["marketplace"]
    #expect(market?["skills"] == nil)
    let put = try JSONValue(encoding: [added])
    #expect(market?["skillsEdit"] == ["put": put])
    return [
      "marketplace": [
        "mcp": [],
        "skills": try market?["skills"] ?? JSONValue(encoding: [existing, added]),
      ]
    ]
  }

  let updated = try await HostClient(channel: channel).editMarketSkills(put: [added])
  #expect(updated.skills.map(\.id) == [existing.id, added.id])
  #expect(channel.recorded.map(\.method) == ["settings.update"])
}

@Test(arguments: [false, true]) func editMarketSkillsKeepsProjectScopeWhenToggled(legacy: Bool) async throws {
  for mode in ["only", "except", nil] {
    var raw = try #require(try JSONValue(encoding: makeSkill(id: "example/skills:alpha", name: "alpha")).objectValue)
    if let mode {
      raw["projects"] = ["mode": .string(mode), "paths": ["/work/alpha", "/work/beta"]]
    } else {
      raw.removeValue(forKey: "projects")
    }
    let original = JSONValue.object(raw)
    raw["on"] = false
    let changed = JSONValue.object(raw)
    let channel = MarketplaceEditChannel { method, params in
      if method == "settings.get" {
        return ["marketplace": ["mcp": [], "skills": [original]]]
      }
      #expect(method == "settings.update")
      let market = params["patch"]?["marketplace"]
      if legacy, market?["skillsEdit"] != nil {
        throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#)
      }
      let sent = try #require(legacy ? market?["skills"] : market?["skillsEdit"]?["put"])
      #expect(sent == [changed])
      return ["marketplace": ["mcp": [], "skills": sent]]
    }

    let client = HostClient(channel: channel)
    let settings = try await client.marketplace()
    var skill = try #require(settings.skills.first)
    skill.on = false
    _ = try await client.editMarketSkills(put: [skill])
  }
}

@Test(arguments: [false, true]) func editMarketSkillsPreservesDisplayNamesByID(changeAgents: Bool) async throws {
  var raw = try #require(try JSONValue(encoding: makeSkill(id: "one", name: "tools")).objectValue)
  raw["projects"] = ["mode": "only", "paths": ["/work/tools"]]
  raw["displayName"] = "常用工具"
  let original = JSONValue.object(raw)
  var other = raw
  other["id"] = "two"
  other["displayName"] = "Other tools"
  let sibling = JSONValue.object(other)
  if changeAgents {
    raw["agents"] = ["codex"]
  } else {
    raw["on"] = false
  }
  let changed = JSONValue.object(raw)
  let channel = MarketplaceEditChannel { method, params in
    if method == "settings.get" {
      return ["marketplace": ["mcp": [], "skills": [sibling, original]]]
    }
    let put = params["patch"]?["marketplace"]?["skillsEdit"]?["put"]
    #expect(put == [changed])
    return ["marketplace": ["mcp": [], "skills": [sibling, changed]]]
  }

  let client = HostClient(channel: channel)
  let settings = try await client.marketplace()
  var skill = try #require(settings.skills.first { $0.id == "one" })
  if changeAgents {
    skill.agents = .some(["codex"])
  } else {
    skill.on = false
  }
  _ = try await client.editMarketSkills(put: [skill])
  #expect(try JSONValue(encoding: settings.skills[0]) == sibling)
}

@Test func editMarketSkillsLegacyHostReadsAuthoritativeListBeforeMerging() async throws {
  let existing = makeSkill(id: "example/skills:existing", name: "existing")
  let added = makeSkill(id: "example/skills:added", name: "added")
  var raw = try #require(try JSONValue(encoding: existing).objectValue)
  raw["displayName"] = "Keep this name"
  let original = JSONValue.object(raw)
  let channel = MarketplaceEditChannel { method, params in
    switch method {
    case "settings.update":
      if params["patch"]?["marketplace"]?["skillsEdit"] != nil {
        throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#)
      }
      let sent = try #require(params["patch"]?["marketplace"]?["skills"])
      let expected = try JSONValue(encoding: added)
      #expect(sent == [original, expected])
      return ["marketplace": ["mcp": [], "skills": sent]]
    case "settings.get":
      return ["marketplace": ["mcp": [], "skills": [original]]]
    default:
      throw HostRequestError(code: "unknown_method", message: method)
    }
  }

  let updated = try await HostClient(channel: channel).editMarketSkills(put: [added])
  #expect(updated.skills.map(\.id) == [existing.id, added.id])
  #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get", "settings.update"])
}

@Test func editMarketSkillsLegacyFallbackDoesNotWriteWhenFreshReadFails() async {
  let added = makeSkill(id: "example/skills:added", name: "added")
  let channel = MarketplaceEditChannel { method, params in
    switch method {
    case "settings.update":
      if params["patch"]?["marketplace"]?["skillsEdit"] != nil {
        throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#)
      }
      Issue.record("Must not send full-list replacement when settings.get failed")
      return ["marketplace": ["mcp": [], "skills": []]]
    case "settings.get":
      throw HostRequestError(code: "timeout", message: "Timed out")
    default:
      throw HostRequestError(code: "unknown_method", message: method)
    }
  }

  await #expect(throws: HostRequestError(code: "timeout", message: "Timed out")) {
    try await HostClient(channel: channel).editMarketSkills(put: [added])
  }
  #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get"])
}

@Test func editMarketRemovesOnlyTheNamedItems() async throws {
  let kept = makeServer(id: "io.example/kept", name: "kept")
  let added = makeSkill(id: "example/skills:next", name: "next")
  let channel = MarketplaceEditChannel { method, params in
    #expect(method == "settings.update")
    let market = params["patch"]?["marketplace"]
    if market?["mcpEdit"] != nil {
      #expect(market == ["mcpEdit": ["remove": ["io.example/old"]]])
    } else {
      let put = try JSONValue(encoding: [added])
      #expect(market == ["skillsEdit": ["put": put, "remove": ["example/skills:old"]]])
    }
    return ["marketplace": ["mcp": try JSONValue(encoding: [kept]), "skills": try JSONValue(encoding: [added])]]
  }
  let client = HostClient(channel: channel)
  _ = try await client.editMarketServers(remove: ["io.example/old"])
  _ = try await client.editMarketSkills(put: [added], remove: ["example/skills:old"])
  #expect(channel.recorded.count == 2)
}

@Test func editMarketRejectsUnknownOutcomesWithoutASecondWrite() async {
  for error in [
    HostRequestError(code: "timeout", message: #"Unknown setting "marketplace.mcpEdit""#),
    HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.mcpEdit.put[0].terminal""#),
    HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#),
  ] {
    let channel = MarketplaceEditChannel { _, _ in throw error }
    await #expect(throws: error) {
      try await HostClient(channel: channel).editMarketServers(remove: ["io.example/old"])
    }
    #expect(channel.recorded.map(\.method) == ["settings.update"])
  }
}

@Test func editMarketDoesNotReplaceMissingOrMalformedLists() async {
  let incomplete: [JSONValue] = [.null, ["skills": []], ["mcp": [], "skills": [["id": "broken"]]]]
  for current in incomplete {
    let channel = MarketplaceEditChannel { method, _ in
      if method == "settings.get" { return ["marketplace": current] }
      throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#)
    }
    await #expect(throws: DecodingError.self) {
      try await HostClient(channel: channel).editMarketSkills(remove: ["example/skills:old"])
    }
    #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get"])
  }
}

@Test func editMarketRechecksPermissionAfterTheLegacyRead() async {
  let channel = MarketplaceEditChannel { method, _ in
    if method == "settings.get" { return ["marketplace": ["mcp": [], "skills": []]] }
    throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.mcpEdit""#)
  }
  await #expect(throws: CancellationError.self) {
    try await HostClient(channel: channel).editMarketServers(remove: ["io.example/old"]) {
      channel.recorded.isEmpty
    }
  }
  #expect(channel.recorded.map(\.method) == ["settings.update", "settings.get"])
}

@Test func expiredSkillEditStopsBeforeReadingLegacySettings() async {
  let channel = MarketplaceEditChannel { _, _ in
    throw HostRequestError(code: "invalid_params", message: #"Unknown setting "marketplace.skillsEdit""#)
  }
  await #expect(throws: CancellationError.self) {
    try await HostClient(channel: channel).editMarketSkills(remove: ["old"]) {
      channel.recorded.isEmpty
    }
  }
  #expect(channel.recorded.map(\.method) == ["settings.update"])
}
