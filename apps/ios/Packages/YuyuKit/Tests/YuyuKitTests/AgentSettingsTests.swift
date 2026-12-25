import Foundation
import Synchronization
import Testing

@testable import YuyuKit

private final class StubChannel: HostChannel {
  private let results: [String: JSONValue]
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ results: [String: JSONValue] = [:]) { self.results = results }

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0.map { ($0.0, $0.1) } } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    return results[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func json(_ text: String) throws -> JSONValue {
  try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
}

/// What the agents' settings pages read from a host and send back.
@Suite struct AgentSettingsTests {
  @Test func readsEditableRoles() async throws {
    let channel = StubChannel([
      "roles.listEditable": try json(
        """
        {"rolesDir":"/tmp/roles","occupiedSlugs":["reviewer"],"roles":[
          {"ref":"reviewer","slug":"reviewer","title":"Reviewer","description":"Reads a change",
           "suggests":{"agent":"codex"},"needs":{"skills":["review"],"mcp":[]},"body":"Read it.",
           "origin":{"kind":"user"},"file":"/tmp/roles/reviewer.md"}]}
        """)
    ])
    let roles = try await HostClient(channel: channel).editableRoles()
    #expect(roles.occupiedSlugs == ["reviewer"])
    #expect(roles.roles[0].suggests.agent == "codex")
    #expect(roles.roles[0].needs.skills == ["review"])
    #expect(roles.roles[0].body == "Read it.")
  }

  @Test func savesARoleUnderItsNewName() async throws {
    let channel = StubChannel()
    try await HostClient(channel: channel).saveRole(
      RoleDraft(
        slug: "auditor", previousSlug: "reviewer", title: "Auditor", suggests: RoleSuggests(effort: "high"),
        body: "Read it."))
    let sent = channel.requests[0]
    #expect(sent.method == "roles.save")
    #expect(sent.params["previousSlug"]?.stringValue == "reviewer")
    #expect(sent.params["suggests"]?.objectValue == ["effort": "high"])
    #expect(RoleDraft.slug(for: "Code Reviewer", taken: ["code-reviewer"]) == "code-reviewer-2")
    #expect(RoleDraft.slug(for: "代码评审", taken: []) == "role")
  }

  @Test func readsTheHostsOwnSshServersAndSendsThemBackWhole() async throws {
    let channel = StubChannel([
      "sshVault.discoverConfig": try json(
        """
        {"state":"ok","candidates":[
          {"alias":"web-1","host":"10.0.8.41","port":22,"username":"deploy","groups":[],"tier":"standard",
           "source":"ssh_config","configFile":"~/.ssh/config"},
          {"alias":"api","host":"10.0.8.20","port":2222,"username":"deploy","groups":[],"tier":"standard",
           "alreadyAdded":true}]}
        """),
      "sshVault.importServers": ["imported": [["id": "1"]], "skipped": []],
    ])
    let client = HostClient(channel: channel)
    let hosts = try await client.sshConfigHosts()
    #expect(hosts.map(\.alias) == ["web-1", "api"])
    #expect(hosts[1].alreadyAdded)
    #expect(try await client.importSshServers([hosts[0]]) == 1)
    #expect(channel.requests[1].params["candidates"] == .array([hosts[0].json]))
    #expect(hosts[0].json["configFile"]?.stringValue == "~/.ssh/config")
  }

  @Test func throwsWhenTheSshConfigurationCannotBeRead() async throws {
    let channel = StubChannel(["sshVault.discoverConfig": ["state": "failed", "reason": "denied"]])
    await #expect(throws: SshConfigUnread(reason: "denied")) {
      try await HostClient(channel: channel).sshConfigHosts()
    }
  }

  @Test func readsAServersLastCheckAndAnUnknownProbe() throws {
    let server = try json(
      """
      {"id":"1","alias":"api","name":"API","host":"10.0.8.20","port":22,"username":"deploy","tier":"standard",
       "lastCheck":{"status":"host_key_changed","checkedAt":5,"latencyMs":12.4,
         "offeredKey":{"algorithm":"ssh-ed25519","fingerprint":"SHA256:new"},
         "expectedKey":{"algorithm":"ssh-ed25519","fingerprint":"SHA256:old"}}}
      """
    ).decode(as: SshVaultServer.self)
    #expect(server.title == "API")
    #expect(server.lastCheck?.offeredKey?.fingerprint == "SHA256:new")
    let probe = try json(#"{"serverId":"1","status":"auth_failed"}"#).decode(as: SshProbeResult.self)
    #expect(probe.status == .authFailed)
  }

  @Test func readsAndChangesTheNewerSettings() throws {
    let patch = HostSettingsPatch()
      .agentProxy("codex", .init(mode: "custom", url: "http://127.0.0.1:7890"))
      .agentProxy("claude-code", nil)
      .startedWorking(nil)
      .strictPermissions(true)
    #expect(patch.json["agentProxies"]?["codex"]?["mode"]?.stringValue == "custom")
    #expect(patch.json["agentProxies"]?["claude-code"] == .null)
    #expect(patch.json["startedSessions"]?["working"] == .null)
    #expect(patch.json["general"]?["strictPermissions"]?.boolValue == true)

    let status = try json(#"{"driver":true,"accessibility":"granted","fullDiskAccess":"denied"}"#)
      .decode(as: ComputerUseStatus.self)
    #expect(status.fullDiskAccess == false)
  }

  @Test func startsASignInAndReadsItsPage() async throws {
    let channel = StubChannel(["agents.startAgyLogin": ["url": "https://example.com/sign-in"]])
    let page = try await HostClient(channel: channel).startAntigravitySignIn("antigravity")
    #expect(page == URL(string: "https://example.com/sign-in"))
  }

  @Test func readsWhetherBotsKeepTheirOwnMemory() throws {
    let overview = try json(#"{"enabled":true,"botEnabled":false}"#).decode(as: MemoryOverview.self)
    #expect(overview.botEnabled == false)
    #expect(try json(#"{"enabled":true}"#).decode(as: MemoryOverview.self).botEnabled == nil)
  }

  @Test func allowsOnlyHttpAndHttpsSignInLinks() throws {
    #expect(AgentSignInLink.allowedWebURL(from: "https://example.com/sign-in?code=1") == URL(string: "https://example.com/sign-in?code=1"))
    #expect(AgentSignInLink.allowedWebURL(from: "HTTPS://example.com/login") == URL(string: "HTTPS://example.com/login"))
    #expect(AgentSignInLink.allowedWebURL(from: "http://127.0.0.1:8080/callback") == URL(string: "http://127.0.0.1:8080/callback"))

    #expect(AgentSignInLink.allowedWebURL(from: "javascript:alert(1)") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "myapp://approve/123") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "tel:10086") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "file:///etc/passwd") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "   ") == nil)
    #expect(AgentSignInLink.allowedWebURL(from: "https://") == nil)

    let jsURL = try #require(URL(string: "javascript:alert(1)"))
    let customURL = try #require(URL(string: "custom-app://open"))
    let httpsURL = try #require(URL(string: "https://accounts.example.com/oauth"))
    #expect(AgentSignInLink.allowedWebURL(jsURL) == nil)
    #expect(AgentSignInLink.allowedWebURL(customURL) == nil)
    #expect(AgentSignInLink.allowedWebURL(httpsURL) == httpsURL)
  }

  @Test func agentSignInDrawerOnlyOpensValidatedWebURLs() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let source = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Hosts/AgentSignIn.swift"), encoding: .utf8)

    let openCalls = source.components(separatedBy: "openURL(").count - 1
    #expect(openCalls == 1)
    let helperStart = try #require(source.range(of: "private func openSignInPage(")).lowerBound
    let helperEnd = try #require(source[helperStart...].range(of: "private func openHere()")).lowerBound
    let helper = String(source[helperStart..<helperEnd])
    let checkIdx = try #require(helper.range(of: "AgentSignInLink.allowedWebURL("))
    let openIdx = try #require(helper.range(of: "openURL(allowed)"))
    #expect(checkIdx.lowerBound < openIdx.lowerBound)
    #expect(helper.contains("failure ="))

    let openHereStart = helperEnd
    let openHereEnd = try #require(source[openHereStart...].range(of: "private func finish()")).lowerBound
    let openHere = String(source[openHereStart..<openHereEnd])
    #expect(openHere.contains("AgentSignInLink.allowedWebURL(raw)"))
    #expect(openHere.contains("AgentSignInLink.allowedWebURL(from: raw)"))
    #expect(!openHere.contains("openURL("))
  }
}
