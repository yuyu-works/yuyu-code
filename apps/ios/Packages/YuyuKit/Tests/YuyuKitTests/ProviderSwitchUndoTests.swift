import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct ProviderSwitchUndoTests {
  private let original = SessionProviderView(providerId: "a", model: "first", protocol: .responses)
  private let picked = SessionProviderView(providerId: "b", model: "next", protocol: .responses)
  private let first = AgentDefaultProviderChoice.provider("a", model: "first")
  private let next = AgentDefaultProviderChoice.provider("b", model: "next")

  private actor Computer: HostChannel {
    var selection: JSONValue = AgentDefaultProviderChoice.provider("a", model: "first").json
    var session: JSONValue?
    var starts: [JSONValue] = []
    var writes: [JSONValue] = []
    var delaySave = false
    var rejectUndo = false
    var unavailable: String?
    var delayed: CheckedContinuation<Void, Never>?

    nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

    var config: JSONValue {
      ["bindings": [["providerId": "a"], ["providerId": "b"], ["providerId": "c"]], "defaultSelection": selection]
    }

    func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
      if method == unavailable { throw HostRequestError(code: "unknown_method", message: method) }
      switch method {
      case "agentProviders.listAll": return ["codex": config]
      case "agentProviders.get":
        #expect(params["agentId"] == "codex")
        return config
      case "agentProviders.setDefault":
        #expect(params["agentId"] == "codex")
        let choice = try #require(params["choice"])
        if delaySave && writes.isEmpty && session?["providerId"] != "a" {
          await withCheckedContinuation { delayed = $0 }
        }
        writes.append(choice)
        selection = choice
        return config
      case "sessions.setProvider":
        #expect(params["sessionId"] == "existing")
        #expect(params["sameProtocol"] == true)
        if rejectUndo && params["provider"]?["providerId"] == "a" { throw CancellationError() }
        session = params["provider"]
        if session?["providerId"] == "a" {
          delayed?.resume()
          delayed = nil
        }
        return ["applied": "next-turn", "provider": session ?? .null]
      case "sessions.create":
        starts.append(params)
        return [
          "id": "new", "agentId": "codex", "projectPath": "/repo", "scratch": false, "status": "ready",
          "attention": "none",
          "permissionCount": 0, "createdAt": 1, "updatedAt": 1, "origin": "user", "missing": false,
        ]
      default: throw HostRequestError(code: "unknown_method", message: method)
      }
    }

    func setup(delay: Bool = false, reject: Bool = false, unavailable: String? = nil) {
      delaySave = delay
      rejectUndo = reject
      self.unavailable = unavailable
    }

    func chooseElsewhere(_ value: JSONValue) { selection = value }
  }

  private final class Cache {
    var config: AgentProvidersConfig
    init(_ config: AgentProvidersConfig) { self.config = config }
  }

  private func pick(_ client: HostClient, cache: Cache) async throws -> ProviderDefaultChange {
    let change = ProviderDefaultChange(
      client: client, agentId: "codex", previous: cache.config.defaultSelection, choice: next
    ) { cache.config = $0 }
    _ = try await client.setSessionProvider("existing", provider: picked, sameProtocol: true)
    return change
  }

  private func start(_ client: HostClient, config: AgentProvidersConfig) async throws {
    let providers = ["a", "b"].map {
      HostModelProvider(id: $0, name: $0, endpoints: ProviderEndpoints(responses: "https://example.org/v1"))
    }
    let source = AgentProviderRouting.resolveDefaultProvider(agentId: "codex", config: config, providers: providers)
    let start = SessionStart(
      agentId: "codex", projectPath: "/repo", prompt: [.text("hello")],
      provider: source.map(SessionProviderArg.provider),
      picks: .init())
    _ = try await SendOnce().startSession(start, on: "host", client: client)
  }

  @Test(arguments: [false, true])
  func undoRestoresTheSessionAndFirstSendAfterReload(lateSave: Bool) async throws {
    let host = Computer()
    await host.setup(delay: lateSave)
    let client = HostClient(channel: host)
    let cache = Cache(try #require(try await client.listAllAgentProviders()["codex"]))
    let change = try await pick(client, cache: cache)
    if !lateSave { _ = await change.saved.value }
    try await client.undoProviderSwitch("existing", provider: original, defaultChange: change)
    _ = await change.saved.value
    #expect(await host.session == original.json)
    #expect(await host.writes == [next.json, first.json])
    #expect(cache.config.defaultSelection == first)
    try await start(client, config: cache.config)
    let restarted = HostClient(channel: host)
    let reloaded = try #require(try await restarted.listAllAgentProviders()["codex"])
    try await start(restarted, config: reloaded)
    #expect(await host.starts.map { $0["provider"] } == [original.json, original.json])
  }

  @Test func noUndoKeepsThePickAndFailedUndoChangesNeitherValue() async throws {
    let host = Computer()
    await host.setup(reject: true)
    let client = HostClient(channel: host)
    let cache = Cache(try #require(try await client.listAllAgentProviders()["codex"]))
    let change = try await pick(client, cache: cache)
    _ = await change.saved.value
    try await start(client, config: cache.config)
    #expect(await host.starts.first?["provider"] == picked.json)
    #expect(await host.selection == next.json)
    await #expect(throws: CancellationError.self) {
      try await client.undoProviderSwitch("existing", provider: original, defaultChange: change)
    }
    #expect(await host.session == picked.json)
    #expect(await host.writes == [next.json])
    #expect(cache.config.defaultSelection == next)
  }

  @Test(arguments: [AgentDefaultProviderChoice.provider("c"), .provider("b", model: "other")])
  func undoKeepsAnotherDevicesNewDefault(other: AgentDefaultProviderChoice) async throws {
    let host = Computer()
    let client = HostClient(channel: host)
    let cache = Cache(try #require(try await client.listAllAgentProviders()["codex"]))
    let change = try await pick(client, cache: cache)
    _ = await change.saved.value
    await host.chooseElsewhere(other.json)
    try await client.undoProviderSwitch("existing", provider: original, defaultChange: change)
    #expect(await host.session == original.json)
    #expect(await host.writes == [next.json])
    #expect(await host.selection == other.json)
    #expect(cache.config.defaultSelection == other)
  }

  @Test(arguments: ["agentProviders.get", "agentProviders.setDefault"])
  func unavailableDefaultsStillAllowDirectSessionUndo(method: String) async throws {
    let host = Computer()
    await host.setup(unavailable: method)
    let client = HostClient(channel: host)
    let cache = Cache(try #require(try await client.listAllAgentProviders()["codex"]))
    let change = try await pick(client, cache: cache)
    try await client.undoProviderSwitch("existing", provider: original, defaultChange: change)
    #expect(await host.session == original.json)
    #expect(await host.writes == (method == "agentProviders.get" ? [next.json] : []))
  }

  @Test func repeatedPicksRestoreAnUnsetDefault() async throws {
    let host = Computer()
    await host.chooseElsewhere(.null)
    let client = HostClient(channel: host)
    let cache = Cache(try #require(try await client.listAllAgentProviders()["codex"]))
    let change = try await pick(client, cache: cache)
    _ = await change.saved.value
    let third = AgentDefaultProviderChoice.provider("c", model: "third")
    let later = ProviderDefaultChange(
      client: client, agentId: "codex", previous: cache.config.defaultSelection, choice: third, replacing: change
    ) { cache.config = $0 }
    _ = try await client.setSessionProvider(
      "existing", provider: SessionProviderView(providerId: "c", model: "third"), sameProtocol: true)
    try await client.undoProviderSwitch("existing", provider: original, defaultChange: later)
    #expect(await host.writes == [next.json, third.json, .null])
    #expect(cache.config.defaultSelection == nil)
  }
}
