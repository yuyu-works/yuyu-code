import Foundation
import Synchronization
import Testing

@testable import YuyuKit

// The owner's host-level calls as the host's parent reads them (`src/main/host-admin.ts` and
// `src/shared/settings.ts`), and its results and events as it writes them.

/// Answers each request with the result given for its method, and keeps what was asked.
private final class RecordingChannel: HostChannel {
  private let results: [String: JSONValue]
  private let failure: String?
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ results: [String: JSONValue] = [:], failure: String? = nil) {
    self.results = results
    self.failure = failure
  }

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0.map { ($0.0, $0.1) } } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    if let failure { throw HostRequestError(code: failure, message: failure) }
    return results[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private let device: JSONValue = [
  "id": "0123456789abcdef0123456789abcdef", "publicKey": "AAAA", "name": "Amigoer's iPad", "kind": "ios",
  "platform": "iPadOS 26.1", "model": "iPad Pro", "addedAt": 1_762_000_000_000, "lastConnectedAt": nil,
]

private let settings: JSONValue = [
  "general": ["sessionTitles": true],
  "agents": ["claude-code": ["binaryPath": "/opt/homebrew/bin/claude", "hidden": true]],
  "addedAgents": [["id": "claude-code~work", "name": "Work", "configDir": "/Users/a/.kettu/work", "created": true]],
  "disabledAgents": ["codex"],
  "proxy": ["mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost"],
  "terminal": [:],
  "git": ["backgroundFetch": false],
  "mcp": ["kettu": ["off": []]],
  "startModes": ["claude-code": "acceptEdits"],
  "updates": ["automatic": "download"],
  "usage": ["fromComputer": true],
  "remote": [
    "enabled": true, "name": nil, "direct": ["enabled": true, "port": 51760, "addresses": []], "terminal": false,
    "relay": true,
  ],
]

@Suite struct HostAdminRequests {
  @Test func sendsBaseRequestsWithoutOptionalHostFields() async throws {
    let channel = RecordingChannel(["settings.update": settings])
    let client = HostClient(channel: channel)
    try await client.prompt("s", content: [.text("Hello")])
    try await client.respondToPermission("s", requestId: "p", optionId: "allow")
    _ = try await client.updateHostSettings(HostSettingsPatch().sessionTitles(false))
    let expected: [JSONValue] = [
      ["sessionId": "s", "content": [["type": "text", "text": "Hello"]]],
      ["sessionId": "s", "requestId": "p", "optionId": "allow"],
      ["patch": ["general": ["sessionTitles": false]]],
    ]
    #expect(channel.requests.map(\.method) == ["sessions.prompt", "permissions.respond", "settings.update"])
    #expect(channel.requests.map(\.params) == expected)
  }

  @Test func rejectsHostOnlyRemoteChangesBeforeSending() async throws {
    let channel = RecordingChannel(["settings.update": settings])
    let client = HostClient(channel: channel)
    for patch in [
      HostSettingsPatch().directEnabled(true), HostSettingsPatch().hostName("Studio").officialRelay(true),
      HostSettingsPatch().communityRelay(false), HostSettingsPatch().terminal(true),
    ] {
      await #expect(throws: HostRequestError.self) { try await client.updateHostSettings(patch) }
    }
    #expect(channel.requests.isEmpty)
  }

  @Test func patchesOnlyTheHostsKeysInTheShapesTheHostMerges() async throws {
    let channel = RecordingChannel(["settings.update": settings])
    let client = HostClient(channel: channel)
    let patch = HostSettingsPatch()
      .sessionTitles(false)
      .startMode("claude-code", "plan")
      .startMode("codex", nil)
      .disabledAgents(["opencode"])
      .hostName("Studio")
      .allowUserForwards(true)
      .inboxRequireConfirm(true)
      .proxy(.environment)
    let updated = try await client.updateHostSettings(patch)
    #expect(updated.startModes == ["claude-code": "acceptEdits"])
    let expected: JSONValue = [
      "patch": [
        "general": ["sessionTitles": false],
        "startModes": ["claude-code": "plan", "codex": nil],
        "disabledAgents": ["opencode"],
        "remote": [
          "name": "Studio", "allowUserForwards": true, "inbox": ["requireConfirm": true],
        ],
        "proxy": ["mode": "environment"],
      ]
    ]
    #expect(channel.requests.map(\.method) == ["settings.update"])
    #expect(channel.requests.first?.params == expected)

    let offPatch = HostSettingsPatch().proxy(.off)
    #expect(offPatch.json == ["proxy": ["mode": "off"]])

    let plainCustomPatch = HostSettingsPatch().proxy(.custom(url: "http://proxy:8080", noProxy: "localhost"))
    #expect(plainCustomPatch.json == ["proxy": ["mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost"]])

    let browserCustomPatch = HostSettingsPatch().proxy(
      .custom(url: "http://proxy:8080", noProxy: "localhost", applyToBrowser: true))
    #expect(
      browserCustomPatch.json
        == ["proxy": ["mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost", "applyToBrowser": true]])
  }

  @Test func namesThePairingAndTheDeviceAsTheHostChecksThem() async throws {
    let channel = RecordingChannel(["remote.pair": 7, "remote.removeDevice": "not_removed"])
    let client = HostClient(channel: channel)
    #expect(try await client.openPairing() == 7)
    try await client.answerPairing(7, add: true, name: "Amigoer's iPad")
    try await client.closePairing(7)
    await #expect(throws: HostRequestError(code: "not_removed", message: "not_removed")) {
      try await client.removeDevice("0123456789abcdef0123456789abcdef")
    }
    #expect(
      channel.requests.map(\.params) == [
        .null, ["codeId": 7, "add": true, "name": "Amigoer's iPad"], ["codeId": 7],
        ["id": "0123456789abcdef0123456789abcdef"],
      ])
  }

  @Test func asksForAReportTheHostParses() async throws {
    let zip = Data("PK".utf8)
    let channel = RecordingChannel([
      "host.report": [
        "ok": true, "zip": .string(zip.base64EncodedString()), "files": [["path": "logs/main.log", "size": 12]],
        "size": 2, "ref": "r1",
      ],
      "host.submitReport": ["ok": false, "reason": "signed_out"],
    ])
    let client = HostClient(channel: channel)
    let report = try await client.buildReport(description: "It froze", range: .twoDays, extras: [.titles])
    #expect(report.zip == zip && report.ref == "r1" && report.files.map(\.path) == ["logs/main.log"])
    #expect(
      channel.requests.first?.params == [
        "request": [
          "description": "It froze", "range": ["kind": "twoDays"], "extras": ["titles"], "context": nil,
        ]
      ])
    await #expect(throws: ReportNotSubmitted(reason: "signed_out")) { try await client.submitReport("r1") }
  }

  /// Without a way the computer picks it, as for a program it installs again.
  @Test func asksForAnInstallByTheWayItNamesOrByNone() async throws {
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)
    try await client.installAgent("opencode")
    try await client.installAgent("opencode", method: "npm")
    #expect(channel.requests.map(\.method) == ["agents.install", "agents.install"])
    #expect(channel.requests.map(\.params) == [["agentId": "opencode"], ["agentId": "opencode", "method": "npm"]])
  }

  @Test func keepsTheHostsReportQuotaMessage() async {
    let channel = RecordingChannel([
      "host.submitReport": ["ok": false, "reason": "report_quota_exceeded", "message": "No room left."]
    ])
    let client = HostClient(channel: channel)
    await #expect(throws: ReportNotSubmitted(reason: "report_quota_exceeded", message: "No room left.")) {
      try await client.submitReport("r1")
    }
  }

  @Test func readsAndWritesAClaudeAgentsSettingsAsTheAgentHostTakesThem() async throws {
    let channel = RecordingChannel([
      "agents.claudeSettings": [
        "defaultWindow": 400_000,
        "compact": [
          ["model": "claude-opus-4-1", "name": "Opus", "window": nil],
          ["model": "claude-haiku-4", "name": nil, "window": 200_000],
        ],
        "promptCacheTtl": nil,
      ]
    ])
    let client = HostClient(channel: channel)
    let read = try await client.claudeSettings("claude-code~work")
    #expect(read.defaultWindow == 400_000 && read.promptCacheTtl == nil)
    #expect(read.compact.map(\.window) == [nil, 200_000] && read.compact.map(\.name) == ["Opus", nil])
    try await client.setClaudeSetting("claude-code~work", .autoCompactWindow(model: nil, tokens: nil))
    try await client.setClaudeSetting("claude-code~work", .autoCompactWindow(model: "claude-haiku-4", tokens: 300_000))
    try await client.setClaudeSetting("claude-code~work", .promptCacheTtl("1h"))
    #expect(
      channel.requests.map(\.params) == [
        ["agentId": "claude-code~work"],
        ["agentId": "claude-code~work", "change": ["setting": "autoCompactWindow", "model": nil, "value": nil]],
        [
          "agentId": "claude-code~work",
          "change": ["setting": "autoCompactWindow", "model": "claude-haiku-4", "value": 300_000],
        ],
        ["agentId": "claude-code~work", "change": ["setting": "promptCacheTtl", "value": "1h"]],
      ])
  }
}

@Suite struct HostAdminResults {
  @Test func startModesUseTheSelectedAccountsHostOptions() throws {
    let host = try settings.decode(as: HostSettings.self)
    let options: JSONValue = [
      "agentId": "qoder", "remembered": [:], "observedAt": 1,
      "config": [
        [
          "id": "mode", "name": "Mode", "category": "mode", "type": "select", "value": "default",
          "choices": [
            ["value": "default", "name": "Ask"], ["value": "auto", "name": "Auto"],
            ["value": "yolo", "name": "Full access"], ["value": "other", "name": "Other"],
          ],
        ]
      ],
    ]
    var entry = try options.decode(as: AgentOptions.self)
    for id in ["qoder", "qoder-cn~work"] {
      entry.agentId = id
      #expect(host.startModeChoices(entry).map(\.value) == ["default", "auto", "yolo"])
      #expect(host.startModeChoices(entry, hostVersion: "0.2.17").isEmpty)
      #expect(host.startModeChoices(entry, hostVersion: "0.2.18").map(\.value) == ["default", "auto", "yolo"])
      #expect(host.startModeChoices(entry, hostVersion: "0.2.19").map(\.value) == ["default", "auto", "yolo"])
    }
    entry.agentId = "codex"
    #expect(host.startModeChoices(entry).count == 4)
    #expect(host.startModeChoices(entry, hostVersion: "0.2.17").count == 4)
    entry.agentId = "pi"
    #expect(host.startModeChoices(entry).isEmpty)
    entry.agentId = "qoder"
    entry.config[0].category = .model
    #expect(host.startModeChoices(entry).isEmpty)
    entry.config = []
    #expect(host.startModeChoices(entry).isEmpty)
  }

  @Test func readsTheSettingsPart() throws {
    let part = try settings.decode(as: HostSettings.self)
    #expect(part.proxy == .custom(url: "http://proxy:8080", noProxy: "localhost"))
    #expect(part.agents["claude-code"]?.binaryPath == "/opt/homebrew/bin/claude")
    #expect(part.addedAgents.first?.created == true)
    #expect(part.remote.direct.port == 51760 && part.remote.name == nil)
    #expect(part.remote.direct.web == nil && !part.remote.direct.webEnabled)
    #expect(part.terminal.shellPath == nil)

    let withWebOn = try JSONValue.object(["enabled": true, "port": 51760, "addresses": [], "web": true])
      .decode(as: HostSettings.Remote.Direct.self)
    #expect(withWebOn.web == true && withWebOn.webEnabled)

    let withWebOff = try JSONValue.object(["enabled": true, "port": 51760, "addresses": [], "web": false])
      .decode(as: HostSettings.Remote.Direct.self)
    #expect(withWebOff.web == false && !withWebOff.webEnabled)

    let offProxy = try JSONValue.object(["mode": "off"]).decode(as: HostSettings.Proxy.self)
    #expect(offProxy == .off)
    #expect(try JSONValue(encoding: offProxy) == ["mode": "off"])

    let browserProxy = try JSONValue.object([
      "mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost", "applyToBrowser": true,
    ]).decode(as: HostSettings.Proxy.self)
    #expect(browserProxy == .custom(url: "http://proxy:8080", noProxy: "localhost", applyToBrowser: true))
    #expect(
      try JSONValue(encoding: browserProxy)
        == ["mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost", "applyToBrowser": true])

    let omittedBrowserProxy = try JSONValue.object([
      "mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost",
    ]).decode(as: HostSettings.Proxy.self)
    #expect(omittedBrowserProxy == .custom(url: "http://proxy:8080", noProxy: "localhost", applyToBrowser: false))
    #expect(
      try JSONValue(encoding: omittedBrowserProxy)
        == ["mode": "custom", "url": "http://proxy:8080", "noProxy": "localhost"])

    let badBrowserFlagProxy = try JSONValue.object([
      "mode": "custom", "url": "http://proxy:8080", "noProxy": "", "applyToBrowser": "true",
    ]).decode(as: HostSettings.Proxy.self)
    #expect(badBrowserFlagProxy == .custom(url: "http://proxy:8080", noProxy: "", applyToBrowser: false))

    let unknownModeProxy = try JSONValue.object(["mode": "future"]).decode(as: HostSettings.Proxy.self)
    #expect(unknownModeProxy == .environment)
  }

  @Test func channelSummaryTracksOnlyReportedChannels() {
    let summary = HostSettings.Updates.channelSummary
    #expect(summary(["stable", "beta"]) == .mixed)
    #expect(summary(["beta", "stable"]) == .mixed)
    #expect(summary(["stable", nil]) == .stable)
    #expect(summary(["beta"]) == .beta)
    #expect(summary(["stable", "stable"]) == .stable)
    #expect(summary(["beta", nil, "beta"]) == .beta)
    #expect(summary([nil, nil]) == nil)
    #expect(summary([]) == nil)
  }

  @Test func automaticUpdateSwitchLeavesMatchingComputersAlone() {
    #expect(HostSettings.Updates.automaticMode(from: "download", enabling: true) == nil)
    #expect(HostSettings.Updates.automaticMode(from: "download", enabling: false) == "notify")
    #expect(HostSettings.Updates.automaticMode(from: "restart", enabling: true) == nil)
    #expect(HostSettings.Updates.automaticMode(from: "restart", enabling: false) == "notify")
    #expect(HostSettings.Updates.automaticMode(from: "notify", enabling: true) == "download")
    #expect(HostSettings.Updates.automaticMode(from: "notify", enabling: false) == nil)
    #expect(HostSettings.Updates.automaticMode(from: "off", enabling: true) == "download")
    #expect(HostSettings.Updates.automaticMode(from: "off", enabling: false) == nil)
  }

  @Test func readsRemoteAccessWithItsRoutes() throws {
    let statusJSON: JSONValue = [
      "state": "on", "hostName": "MacBook Pro", "systemName": "Amigoer's MacBook Pro", "devices": [device],
      "online": ["0123456789abcdef0123456789abcdef"], "plainTextKey": false,
      "direct": ["state": "listening", "port": 51760, "addresses": [["host": "192.168.1.20", "port": 51760]]],
      "relay": [
        "state": "on",
        "relays": [
          ["id": "hk", "url": "wss://hk.relay", "connection": ["state": "connected"]],
          ["id": "fra", "url": "wss://fra.relay", "connection": ["state": "retrying", "error": "unreachable"]],
        ],
      ],
    ]
    let status = try statusJSON.decode(as: RemoteAccessStatus.self)
    #expect(status.devices.first?.lastConnectedAt == nil)
    #expect(status.direct == .listening(port: 51760, addresses: [DirectAddress(host: "192.168.1.20", port: 51760)]))
    #expect(status.relay?.summary == "connected")
    guard case .on(let relays) = status.relay else { Issue.record("no relays"); return }
    #expect(relays.last?.connection == RelayLink(state: "retrying", error: "unreachable"))

    let olderJSON: JSONValue = [
      "state": "failed", "hostName": "dev-box", "devices": [], "online": [],
      "direct": ["state": "failed", "port": 22, "reason": "not_permitted"],
    ]
    let older = try olderJSON.decode(as: RemoteAccessStatus.self)
    #expect(older.relay == nil && older.direct == .failed(port: 22, reason: "not_permitted"))
  }

  @Test func marksTheDevicesOfAnotherAccount() throws {
    guard case .object(var other) = device else {
      Issue.record("The device is not an object")
      return
    }
    other["account"] = "acct-2"
    var same = other
    same["account"] = "acct-1"
    let json: JSONValue = [
      "state": "on", "hostName": "MacBook Pro", "systemName": "MacBook Pro",
      "devices": [device, .object(other), .object(same)],
      "online": [], "direct": ["state": "off"], "account": "acct-1",
    ]
    let status = try json.decode(as: RemoteAccessStatus.self)
    #expect(status.account == "acct-1")
    #expect(status.devices.map(status.isOtherAccount) == [false, true, false])
    // A host signed in to no account lets every device in.
    var signedOut = status
    signedOut.account = nil
    #expect(!signedOut.devices.contains(where: signedOut.isOtherAccount))
  }

  @Test func readsTheEventsOnlyItsOwnDevicesHear() {
    let confirm = HostAdminEvent(json: [
      "type": "remote.pairing",
      "event": [
        "codeId": 3,
        "pairing": [
          "state": "confirm",
          "device": ["name": "iPad", "model": "iPad Pro", "kind": "ios", "platform": "iPadOS 26.1", "known": false],
        ],
      ],
    ])
    #expect(
      confirm
        == .pairing(
          codeId: 3,
          .confirm(
            PairingRequest(name: "iPad", model: "iPad Pro", kind: "ios", platform: "iPadOS 26.1", known: false),
            code: nil)))
    let confirmWithCode = HostAdminEvent(json: [
      "type": "remote.pairing",
      "event": [
        "codeId": 4,
        "pairing": [
          "state": "confirm",
          "device": ["name": "iPad", "model": "iPad Pro", "kind": "ios", "platform": "iPadOS 26.1", "known": false],
          "code": "098632",
        ],
      ],
    ])
    #expect(
      confirmWithCode
        == .pairing(
          codeId: 4,
          .confirm(
            PairingRequest(name: "iPad", model: "iPad Pro", kind: "ios", platform: "iPadOS 26.1", known: false),
            code: "098632")))
    let confirmWithMalformedCode = HostAdminEvent(json: [
      "type": "remote.pairing",
      "event": [
        "codeId": 5,
        "pairing": [
          "state": "confirm",
          "device": ["name": "iPad", "model": "iPad Pro", "kind": "ios", "platform": "iPadOS 26.1", "known": false],
          "code": "abc",
        ],
      ],
    ])
    #expect(
      confirmWithMalformedCode
        == .pairing(
          codeId: 5,
          .confirm(
            PairingRequest(name: "iPad", model: "iPad Pro", kind: "ios", platform: "iPadOS 26.1", known: false),
            code: nil)))
    #expect(
      HostAdminEvent(json: [
        "type": "remote.pairing", "event": ["codeId": 3, "pairing": ["state": "void", "reason": "expired"]],
      ])
        == .pairing(codeId: 3, .void(reason: "expired")))
    let ready = HostAdminEvent(json: [
      "type": "updates.changed",
      "status": [
        "state": ["kind": "ready", "version": "0.3.1", "notes": ["en": ["Long sessions open faster"]]],
        "mode": "install", "readOnly": false, "current": "0.3.0", "updatedFrom": nil, "dismissed": nil,
      ],
    ])
    #expect(
      ready
        == .updatesChanged(
          HostUpdateStatus(
            state: .ready(version: "0.3.1", notes: ["en": ["Long sessions open faster"]]), current: "0.3.0",
            mode: "install")))
    #expect(HostAdminEvent(json: ["type": "attention", "attention": [:]]) == nil)
  }
}

// A host's settings pages beyond the settings file: sharing with the owner's Cloudflare account,
// artifacts' page permissions, usage's logs, the devices agents may always use and the session
// list, as `src/main/host-admin.ts` and the agent host's `HostContract` take and answer them.

private let sharingStatus: JSONValue = [
  "kettu": ["account": ["email": "a@example.com"], "storage": ["used": 1_048_576, "limit": 1_073_741_824]],
  "cloudflare": ["accountId": "0123456789abcdef0123456789abcdef", "subdomain": "example", "plainText": true],
  "published": [
    [
      "id": "art_1", "url": "https://k3x9.kettu.page/", "version": 4, "publishedAt": 1_762_000_000_000,
      "target": "kettu", "otherAccount": false, "accountEmail": nil, "access": "private", "code": nil,
      "codeLocked": false,
    ]
  ],
  "auto": ["enabled": true, "notice": false, "blocked": []],
]

@Suite struct HostSettingsPagesRequests {
  @Test func sendsACloudflareTokenOnlyInTheConnectRequest() async throws {
    let token = "cfut_secret-token-0123456789"
    let channel = RecordingChannel(["sharing.connect": ["status": sharingStatus]])
    let client = HostClient(channel: channel)
    guard case .connected(let status) = try await client.connectCloudflare(token: token) else {
      Issue.record("not connected")
      return
    }
    #expect(status.cloudflare?.plainText == true && status.cloudflare?.subdomain == "example")
    #expect(channel.requests.map(\.method) == ["sharing.connect"])
    #expect(channel.requests.first?.params == ["token": .string(token), "accountId": nil])
    // Nothing on the device keeps the token once the host has it.
    let kept = UserDefaults.standard.dictionaryRepresentation().values.compactMap { $0 as? String }
    #expect(!kept.contains { $0.contains(token) })
  }

  @Test func readsTheAccountsATokenReachesAndWhyAConnectFailed() async throws {
    let several = HostClient(
      channel: RecordingChannel([
        "sharing.connect": [
          "accounts": [
            ["id": "0123456789abcdef0123456789abcdef", "name": "Personal", "subdomain": "example"],
            ["id": "fedcba9876543210fedcba9876543210", "name": "Work", "subdomain": nil],
          ]
        ]
      ]))
    #expect(
      try await several.connectCloudflare(token: "cfut_x", accountId: nil)
        == .choose([
          CloudflareAccountChoice(id: "0123456789abcdef0123456789abcdef", name: "Personal", subdomain: "example"),
          CloudflareAccountChoice(id: "fedcba9876543210fedcba9876543210", name: "Work", subdomain: nil),
        ]))
    let refused = HostClient(
      channel: RecordingChannel(["sharing.connect": ["failed": "invalid_token", "message": nil]]))
    await #expect(throws: SharingFailure(reason: "invalid_token", message: nil)) {
      try await refused.connectCloudflare(token: "cfut_x", accountId: "0123456789abcdef0123456789abcdef")
    }
    #expect(HostClient.isCloudflareToken("cfut_abc-123"))
    #expect(!HostClient.isCloudflareToken("has space"))
    #expect(!HostClient.isCloudflareToken(""))
    #expect(!HostClient.isCloudflareToken(String(repeating: "a", count: 257)))
  }

  @Test func removesAndRefreshesWithTheStatusTheHostAnswers() async throws {
    let channel = RecordingChannel(["sharing.remove": sharingStatus, "sharing.refresh": sharingStatus])
    let client = HostClient(channel: channel)
    #expect(try await client.removeCloudflare().published.map(\.id) == ["art_1"])
    #expect(try await client.refreshSharing(cloudSharing: true).kettu.storage?.limit == 1_073_741_824)
    #expect(channel.requests.map(\.method) == ["sharing.remove", "sharing.refresh"])
    #expect(channel.requests.map(\.params) == [.null, .null])
  }

  @Test func listsAndRevokesPagePermissions() async throws {
    let channel = RecordingChannel([
      "artifacts.consents": [
        [
          "artifactId": "art_1", "title": "Streak explorer", "project": "/Users/a/habit-tracker",
          "capabilities": ["files", "sample"], "agent": "Claude Code",
        ],
        ["artifactId": "art_2", "title": "Notes", "project": "", "capabilities": ["files"], "agent": nil],
        ["title": "Unreadable"],
      ]
    ])
    let client = HostClient(channel: channel)
    let consents = try await client.artifactConsents()
    #expect(consents.map(\.id) == ["art_1", "art_2"])
    #expect(consents.first?.capabilities == [.files, .sample] && consents.first?.agent == "Claude Code")
    try await client.revokeConsent("art_1")
    #expect(channel.requests.last?.method == "artifacts.revokeConsent")
    #expect(channel.requests.last?.params == ["id": "art_1"])
  }

  @Test func reimportsAndClearsUsageAndRemovesEverySession() async throws {
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)
    try await client.reimportUsage("claude-code~work")
    try await client.clearUsageRecord()
    try await client.removeAllSessions()
    #expect(channel.requests.map(\.method) == ["usage.reimport", "usage.clearRecord", "sessions.removeAll"])
    #expect(channel.requests.map(\.params) == [["agentId": "claude-code~work"], .null, .null])
  }

  @Test func listsAndForgetsTheAlwaysAllowedDevices() async throws {
    let channel = RecordingChannel(["devices.allowed": ["deviceIds": ["ios-sim:A1", "android:R5"]]])
    let client = MobileDeviceClient(channel: channel)
    #expect(try await client.allowed() == ["ios-sim:A1", "android:R5"])
    try await client.forget("ios-sim:A1")
    #expect(channel.requests.map(\.method) == ["devices.allowed", "devices.forget"])
    #expect(channel.requests.map(\.params) == [[:], ["deviceId": "ios-sim:A1"]])
  }

  @Test func setsTheWorktreeLocationAndReadsIt() async throws {
    let channel = RecordingChannel(["settings.update": settings])
    let client = HostClient(channel: channel)
    _ = try await client.updateHostSettings(HostSettingsPatch().worktreeRoot("/Users/a/worktrees"))
    _ = try await client.updateHostSettings(HostSettingsPatch().worktreeRoot(nil))
    #expect(
      channel.requests.map(\.params) == [
        ["patch": ["git": ["worktreeRoot": "/Users/a/worktrees"]]], ["patch": ["git": ["worktreeRoot": nil]]],
      ])
    let gitJSON: JSONValue = ["backgroundFetch": true, "worktreeRoot": "/w"]
    let git = try gitJSON.decode(as: HostSettings.Git.self)
    #expect(git.worktreeRoot == "/w")
    #expect(try settings.decode(as: HostSettings.self).git.worktreeRoot == nil)
  }

  @Test func readsTheWholeSharingStatusFromItsEvent() throws {
    guard case .sharingChanged(let status) = HostAdminEvent(json: ["type": "sharing.changed", "status": sharingStatus])
    else {
      Issue.record("no sharing event")
      return
    }
    #expect(status.auto?.enabled == true && status.kettu.account?.email == "a@example.com")
    #expect(HostAdminEvent(json: ["type": "sharing.changed", "status": ["published": []]]) == nil)
  }

  @Test func sendsOptionalCustomAccessCodesInSharingRequests() async throws {
    let channel = RecordingChannel([
      "sharing.publish": ["status": sharingStatus],
      "sharing.setAccess": ["status": sharingStatus],
      "sharing.setCode": ["status": sharingStatus],
    ])
    let client = HostClient(channel: channel)

    _ = try await client.publish("art_1", version: 2, access: .code, target: .kettu, code: "demo2026")
    _ = try await client.publish("art_1", version: 2, access: .public, target: .kettu, code: "ignored")
    _ = try await client.setShareAccess("art_1", .code, code: "launch01")
    _ = try await client.setShareCode("art_1", code: "projectalpha2026")

    #expect(
      channel.requests.map(\.method) == ["sharing.publish", "sharing.publish", "sharing.setAccess", "sharing.setCode"])
    #expect(
      channel.requests[0].params
        == ["id": "art_1", "version": 2, "target": "kettu", "access": "code", "code": "demo2026"])
    #expect(
      channel.requests[1].params
        == ["id": "art_1", "version": 2, "target": "kettu", "access": "public"])
    #expect(channel.requests[2].params == ["id": "art_1", "access": "code", "code": "launch01"])
    #expect(channel.requests[3].params == ["id": "art_1", "code": "projectalpha2026"])
  }

  @Test func decodesDualRelaySettingsAndOwnConnectionWhenOfficialIsOff() throws {
    let dualSettings: JSONValue = [
      "general": ["sessionTitles": true],
      "agents": [:],
      "addedAgents": [],
      "disabledAgents": [],
      "proxy": ["mode": "environment"],
      "terminal": ["shellPath": nil],
      "git": ["backgroundFetch": true],
      "mcp": ["kettu": ["off": []]],
      "startModes": [:],
      "updates": ["automatic": "notify"],
      "usage": ["fromComputer": false],
      "idleSessions": ["release": "auto", "outOfView": 5, "inView": 15, "limit": 3],
      "remote": [
        "enabled": true,
        "name": nil,
        "direct": ["enabled": true, "port": 51760, "addresses": []],
        "terminal": false,
        "relay": true,
        "ownRelayEnabled": true,
        "discoverable": true,
        "ownRelay": ["url": "https://relay.example.com", "pin": nil],
      ],
    ]
    let decoded = try dualSettings.decode(as: HostSettings.self)
    #expect(decoded.remote.kettuRelayEnabled)
    #expect(decoded.remote.isOwnRelayEnabled)

    let ownOnlyWhenOfficialOff: JSONValue = [
      "state": "on",
      "hostName": "Studio",
      "devices": [],
      "online": [],
      "direct": ["state": "listening", "port": 51760, "addresses": []],
      "relay": [
        "state": "off",
        "own": [
          "url": "https://relay.example.com",
          "pinned": false,
          "version": "0.1.0",
          "rtt": 14,
          "web": true,
          "keyEnd": "abcd",
          "connection": ["state": "connected"],
        ],
      ],
    ]
    let status = try ownOnlyWhenOfficialOff.decode(as: RemoteAccessStatus.self)
    #expect(status.relay == .off)
    #expect(status.ownRelay?.connection == RelayLink(state: "connected", error: nil))
    #expect(status.ownRelay?.rtt == 14)

    let patch = HostSettingsPatch().relay(false).ownRelayEnabled(true)
    #expect(patch.json["remote"] == ["relay": false, "ownRelayEnabled": true])
  }

  @Test func decodesReadOnlyCloudSettingAndDefaultsMissingToEnabled() throws {
    let base: [String: JSONValue] = [
      "general": ["sessionTitles": true],
      "agents": [:],
      "addedAgents": [],
      "disabledAgents": [],
      "proxy": ["mode": "environment"],
      "terminal": ["shellPath": nil],
      "git": ["backgroundFetch": true],
      "mcp": ["kettu": ["off": []]],
      "startModes": [:],
      "updates": ["automatic": "notify"],
      "usage": ["fromComputer": false],
      "remote": [
        "enabled": true,
        "name": nil,
        "direct": ["enabled": true, "port": 51760, "addresses": []],
        "terminal": false,
        "relay": true,
      ],
    ]

    let older = try JSONValue.object(base).decode(as: HostSettings.self)
    #expect(older.cloud == nil)
    #expect(older.cloudEnabled)

    var offJSON = base
    offJSON["cloud"] = ["enabled": false]
    let off = try JSONValue.object(offJSON).decode(as: HostSettings.self)
    #expect(off.cloud == HostSettings.Cloud(enabled: false))
    #expect(!off.cloudEnabled)

    var onJSON = base
    onJSON["cloud"] = ["enabled": true]
    let on = try JSONValue.object(onJSON).decode(as: HostSettings.self)
    #expect(on.cloud == HostSettings.Cloud(enabled: true))
    #expect(on.cloudEnabled)

    // Live `settings.changed` broadcasts carry updated read-only cloud state.
    guard
      case .settingsChanged(let eventOff) = HostAdminEvent(json: [
        "type": "settings.changed", "settings": .object(offJSON),
      ])
    else {
      Issue.record("missing settings.changed event with cloud off")
      return
    }
    #expect(!eventOff.cloudEnabled)

    guard
      case .settingsChanged(let eventOlder) = HostAdminEvent(json: [
        "type": "settings.changed", "settings": .object(base),
      ])
    else {
      Issue.record("missing settings.changed event without cloud field")
      return
    }
    #expect(eventOlder.cloudEnabled)
  }

  @Test func decodesRelayRegionMetadataAndEvaluatesOfflineDeviceDisableWarning() throws {
    let payload: JSONValue = [
      "state": "on",
      "hostName": "Studio Mac",
      "systemName": "Studio Mac",
      "account": "acct-1",
      "devices": [
        [
          "id": "dev-phone",
          "name": "Sam's iPhone",
          "kind": "ios",
          "platform": "iOS 26.1",
          "model": "iPhone",
          "addedAt": 1_700_000_000_000,
          "lastConnectedAt": 1_700_000_100_000,
          "account": "acct-1",
        ],
        [
          "id": "dev-laptop",
          "name": "Work Studio Mac",
          "kind": "desktop",
          "platform": "macOS 26.1",
          "model": "MacBook Pro",
          "addedAt": 1_700_000_000_000,
          "lastConnectedAt": 1_700_000_050_000,
          "account": "acct-1",
        ],
        [
          "id": "dev-other-acct",
          "name": "Guest Laptop",
          "kind": "desktop",
          "platform": "macOS 26.1",
          "model": "MacBook Air",
          "addedAt": 1_700_000_000_000,
          "lastConnectedAt": nil,
          "account": "acct-2",
        ],
      ],
      "online": ["dev-phone"],
      "direct": ["state": "listening", "port": 51760, "addresses": []],
      "relay": [
        "state": "on",
        "relays": [
          [
            "id": "sh-1",
            "url": "https://203.0.113.10:8443",
            "name": "Shanghai",
            "names": ["en": "Shanghai", "zh-CN": "上海"],
            "rtt": 16,
            "connection": ["state": "connected"],
          ],
          [
            "id": "main",
            "url": "https://relay.kettu.sh",
            "rtt": 142.4,
            "connection": ["state": "connected"],
          ],
        ],
      ],
    ]

    let status = try payload.decode(as: RemoteAccessStatus.self)
    guard case .on(let relays)? = status.relay else {
      Issue.record("expected .on relay report")
      return
    }
    #expect(relays.count == 2)
    #expect(relays[0].id == "sh-1")
    #expect(relays[0].rtt == 16)
    #expect(relays[0].localizedName(for: "zh-CN") == "上海")
    #expect(relays[0].localizedName(for: "en") == "Shanghai")
    #expect(relays[1].rtt == 142)
    #expect(relays[1].localizedName(for: "zh-CN") == nil)

    // Only same-account offline devices (excluding current device) trigger the warning.
    let offline = status.offlinePairedDevices(excluding: "dev-phone")
    #expect(offline.map(\.id) == ["dev-laptop"])

    let warnOfficial = RelayDisableWarning.evaluate(
      target: .official, officialEnabled: true, ownEnabled: true, status: status, excluding: "dev-phone")
    #expect(warnOfficial?.target == .official)
    #expect(warnOfficial?.offlineDevices.map(\.name) == ["Work Studio Mac"])

    let warnOwn = RelayDisableWarning.evaluate(
      target: .own, officialEnabled: true, ownEnabled: true, status: status, excluding: "dev-phone")
    #expect(warnOwn?.target == .own)
    #expect(warnOwn?.offlineDevices.count == 1)

    // No warning when only one relay is active.
    #expect(
      RelayDisableWarning.evaluate(
        target: .official, officialEnabled: true, ownEnabled: false, status: status, excluding: "dev-phone") == nil)
    #expect(
      RelayDisableWarning.evaluate(
        target: .own, officialEnabled: false, ownEnabled: true, status: status, excluding: "dev-phone") == nil)
  }

  @Test func sendsRemoteMeasureRelaysRPC() async throws {
    let channel = FakeAdminChannel()
    let client = HostClient(channel: channel)
    try await client.measureRelays()
    #expect(channel.calls.map(\.method) == ["remote.measureRelays"])
  }

  @Test func decodesHostComputerUseCapabilityAndSettings() throws {
    let desktopDetails: JSONValue = [
      "name": "Studio Mac",
      "version": "0.1.35",
      "system": "macOS 26.2 (arm64)",
      "sharing": true,
      "updates": true,
      "remoteSwitch": true,
      "remoteReset": true,
      "computerUse": true,
    ]
    let daemonDetails: JSONValue = [
      "name": "Build Box",
      "version": "0.1.35",
      "system": "Ubuntu 24.04 (x64)",
      "sharing": false,
      "updates": false,
      "remoteSwitch": false,
      "remoteReset": true,
      "computerUse": false,
    ]
    let olderDetails: JSONValue = [
      "name": "Old Mac",
      "version": "0.1.30",
      "system": "macOS 26.0 (arm64)",
      "sharing": true,
      "updates": true,
      "remoteSwitch": true,
      "remoteReset": true,
    ]

    #expect(ComputerUseSupport(details: nil) == .loading)
    #expect(ComputerUseSupport(details: try desktopDetails.decode(as: HostDetails.self)) == .supported)
    #expect(ComputerUseSupport(details: try daemonDetails.decode(as: HostDetails.self)) == .unsupported)
    #expect(ComputerUseSupport(details: try olderDetails.decode(as: HostDetails.self)) == .older)

    guard case .object(var withComputerUse) = settings else {
      Issue.record("settings fixture is not an object")
      return
    }
    let olderSettings = try settings.decode(as: HostSettings.self)
    #expect(olderSettings.computerUse == nil)
    #expect(olderSettings.effectiveComputerUse == .default)

    withComputerUse["computerUse"] = [
      "enabled": true,
      "allowedApps": [
        ["id": "com.apple.Notes", "name": "Notes"],
        ["id": "com.apple.Notes", "name": "Duplicate"],
        ["id": "", "name": "Invalid Empty ID"],
        ["id": "com.apple.TextEdit", "name": "TextEdit"],
      ],
      "pauseOnUse": false,
      "stopShortcut": "Control+Shift+Escape",
    ]
    let decodedInvalidShortcut = try JSONValue.object(withComputerUse).decode(as: HostSettings.self)
    #expect(decodedInvalidShortcut.computerUse?.enabled == true)
    #expect(decodedInvalidShortcut.computerUse?.pauseOnUse == false)
    #expect(decodedInvalidShortcut.computerUse?.stopShortcut == "")
    #expect(
      decodedInvalidShortcut.computerUse?.allowedApps == [
        HostSettings.ComputerUse.App(id: "com.apple.Notes", name: "Notes"),
        HostSettings.ComputerUse.App(id: "com.apple.TextEdit", name: "TextEdit"),
      ])

    withComputerUse["computerUse"] = [
      "enabled": true,
      "allowedApps": [["id": "com.apple.Safari", "name": "Safari"]],
      "pauseOnUse": true,
      "stopShortcut": "Control+Alt+Command+K",
    ]
    guard
      case .settingsChanged(let eventSettings) = HostAdminEvent(json: [
        "type": "settings.changed",
        "settings": .object(withComputerUse),
      ])
    else {
      Issue.record("missing settings.changed event with computerUse")
      return
    }
    #expect(eventSettings.effectiveComputerUse.enabled)
    #expect(eventSettings.effectiveComputerUse.stopShortcut == "Control+Alt+Command+K")
    #expect(eventSettings.effectiveComputerUse.allowedApps.map(\.id) == ["com.apple.Safari"])
  }

  @Test func requestsAndDecodesComputerStatusAcrossPlatforms() async throws {
    let macPayload: JSONValue = [
      "driver": true,
      "accessibility": "granted",
      "screenRecording": "not-determined",
      "sessionType": nil,
      "desktop": nil,
    ]
    let channel = RecordingChannel(["computer.status": macPayload])
    let client = HostClient(channel: channel)
    let macStatus = try await client.computerStatus()
    #expect(channel.requests.map(\.method) == ["computer.status"])
    #expect(channel.requests.map(\.params) == [.null])
    #expect(macStatus.driver)
    #expect(macStatus.accessibility == .granted)
    #expect(macStatus.screenRecording == .notDetermined)
    #expect(
      ComputerUsePlatformDisplay.resolve(hostOS: .macOS, status: macStatus)
        == .macOSPermissions(accessibility: .granted, screenRecording: .notDetermined))

    // Unknown future permission and session values decode safely without throwing.
    let futurePayload: JSONValue = [
      "driver": false,
      "accessibility": "future-state",
      "screenRecording": "denied",
      "sessionType": "mir",
      "desktop": "CustomDE",
    ]
    let future = try futurePayload.decode(as: ComputerUseStatus.self)
    #expect(!future.driver)
    #expect(future.accessibility == .unknown)
    #expect(future.screenRecording == .denied)
    #expect(future.sessionType == .other("mir"))

    // Windows host shows Windows section without macOS permissions.
    let winStatus = ComputerUseStatus(driver: true)
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .windows, status: winStatus) == .windows)
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .windows, status: nil) == .windows)

    // Linux desktop resolution covers X11, Wayland GNOME/KDE/other, and headless.
    let x11 = ComputerUseStatus(driver: true, sessionType: .x11, desktop: "XFCE")
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .linux, status: x11) == .linux(.x11(desktop: "XFCE")))

    let gnome = ComputerUseStatus(driver: true, sessionType: .wayland, desktop: "ubuntu:GNOME")
    #expect(
      ComputerUsePlatformDisplay.resolve(hostOS: .linux, status: gnome)
        == .linux(.waylandGNOME(desktop: "ubuntu:GNOME")))

    let kde = ComputerUseStatus(driver: true, sessionType: .wayland, desktop: "KDE")
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .linux, status: kde) == .linux(.waylandKDE(desktop: "KDE")))

    let sway = ComputerUseStatus(driver: true, sessionType: .wayland, desktop: "Sway")
    #expect(
      ComputerUsePlatformDisplay.resolve(hostOS: .linux, status: sway) == .linux(.waylandOther(desktop: "Sway")))

    let noDesktop = ComputerUseStatus(driver: true, sessionType: nil, desktop: nil)
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .linux, status: noDesktop) == .linux(.none))

    // Pending macOS status resolves to .none until computer.status arrives.
    #expect(ComputerUsePlatformDisplay.resolve(hostOS: .macOS, status: nil) == .none)
  }

  @Test func validatesAndFormatsComputerUseStopShortcuts() {
    #expect(ComputerUseShortcut.isValid(""))
    #expect(ComputerUseShortcut.isValid("Control+Alt+Command+."))
    #expect(ComputerUseShortcut.isValid("Control+Shift+F12"))
    #expect(!ComputerUseShortcut.isValid("Command+."))
    #expect(!ComputerUseShortcut.isValid("Control+Control+A"))
    #expect(!ComputerUseShortcut.isValid("Control+Alt+Escape"))
    #expect(!ComputerUseShortcut.isValid("Control+Alt+a"))
    #expect(!ComputerUseShortcut.isValid("Control+Alt++"))

    #expect(ComputerUseShortcut.keys(for: "", os: .macOS) == ["⌃", "⌥", "⌘", "."])
    #expect(ComputerUseShortcut.displayText(for: "", os: .macOS) == "⌃⌥⌘.")
    #expect(ComputerUseShortcut.keys(for: "", os: .windows) == ["Ctrl", "Alt", "Shift", "."])
    #expect(ComputerUseShortcut.displayText(for: "", os: .linux) == "Ctrl+Alt+Shift+.")
    #expect(ComputerUseShortcut.keys(for: "Control+Shift+K", os: .macOS) == ["⌃", "⇧", "K"])
    #expect(ComputerUseShortcut.keys(for: "invalid", os: .macOS) == ["⌃", "⌥", "⌘", "."])
  }
}

private final class FakeAdminChannel: HostChannel, @unchecked Sendable {
  struct Call {
    let method: String
    let params: JSONValue
  }
  private(set) var calls: [Call] = []

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    calls.append(Call(method: method, params: params))
    return .null
  }

  func messages() -> AsyncStream<ChannelMessage> {
    AsyncStream { $0.finish() }
  }
}

@Suite struct NewSessionAccountTests {
  private func account(_ id: String) throws -> AgentStatus {
    let value: JSONValue = [
      "id": .string(id), "name": "Work", "state": "available", "registered": true, "signIn": "signed-in", "limits": [],
      "account": ["kind": "account", "label": "Work", "id": .string("login-" + id)],
    ]
    return try value.decode(as: AgentStatus.self)
  }

  @MainActor @Test func changedDefaultReachesPreparationAndCreation() async throws {
    let a = try account("codex~a")
    let b = try account("codex~b")
    var initial = try settings.decode(as: HostSettings.self)
    let general: JSONValue = ["sessionTitles": true, "defaultAgent": "codex~a"]
    initial.general = try general.decode(as: HostSettings.General.self)
    initial.agentOrder = [a.id, b.id]
    var updated = initial
    updated.general.defaultAgent = b.id
    func summary(_ id: String) -> JSONValue {
      [
        "id": .string("held-" + id), "agentId": .string(id), "status": "ready", "projectPath": "/test",
        "scratch": false, "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
        "origin": "user", "missing": false,
      ]
    }
    let channel = RecordingChannel([
      "settings.get": try JSONValue(encoding: initial), "settings.update": try JSONValue(encoding: updated),
      "sessions.prepare": summary(b.id), "sessions.create": summary(b.id),
    ])
    let client = HostClient(channel: channel)
    let before = try await client.hostSettings()
    #expect(before.sessionDefault(in: [b, a]) == a.id)
    #expect(channel.requests.map(\.method) == ["settings.get"])
    let after = try await client.changeAccount(.use(b.id), from: before)
    #expect(channel.requests.last?.params == ["patch": ["general": ["defaultAgent": "codex~b"]]])
    #expect(after.agentOrder == initial.agentOrder)
    let choice = try #require(NewSessionAccount(agents: [a, b], settings: after, last: a.id))
    let held = try await choice.prepare(on: client, project: nil, options: [:], provider: nil)
    let event: JSONValue = [
      "type": "agent.status",
      "status": ["id": "codex~b", "name": "Work", "state": "starting", "registered": true, "limits": []],
    ]
    guard case .agentStatus(let starting) = try HostEvent(json: event) else {
      Issue.record("Expected a starting agent")
      return
    }
    let sending = try #require(NewSessionAccount(agents: [a, starting], settings: after, last: a.id))
    #expect(sending.id == b.id)
    let stale = try summary(a.id).decode(as: SessionSummary.self)
    #expect(choice.preparedID(stale) == nil)
    _ = try await SendOnce().startSession(
      SessionStart(agentId: sending.id, projectPath: nil, prompt: [.text("Test")], preparedId: sending.preparedID(held),
                   picks: .init()), on: "test", client: client)
    let calls = channel.requests.suffix(2)
    #expect(calls.map(\.method) == ["sessions.prepare", "sessions.create"])
    #expect(calls.allSatisfy { $0.params["agentId"] == "codex~b" })
    #expect(calls.last?.params["preparedId"] == "held-codex~b")
    #expect(NewSessionAccount(agents: [b, a], settings: after, last: b.id, explicit: NewSessionChoice(a))?.id == a.id)
  }

  @Test func cleanResumeReadsOnlySettingsAndDropsOldReplies() async throws {
    var recovery = HostConnectionRecovery()
    let generation = recovery.channelStateChanged(.connected, resuming: false)
    let first = try #require(generation)
    recovery.reloadSucceeded(generation: first)
    var state = SessionAccountSettings()
    state.disconnected()
    recovery.channelStateChanged(.reconnecting, resuming: false)
    #expect(recovery.channelStateChanged(.connected, resuming: true) == nil)
    let read = RecordingChannel(["settings.get": settings])
    let client = HostClient(channel: read)
    let result = await state.readAfterResume(on: client, connection: 1)
    let old = try #require(result)
    #expect(state.finish(old, connection: 2) == false)
    #expect(state.waiting)
    var pushed = try settings.decode(as: HostSettings.self)
    pushed.disabledAgents = ["b"]
    state.accept(pushed)
    #expect(state.finish(old, connection: 1) == false)
    #expect(state.value?.disabledAgents == ["b"])
    state.disconnected()
    #expect(state.finish(old, connection: 1) == false)
    let next = await state.readAfterResume(on: client, connection: 2)
    let current = try #require(next)
    #expect(state.finish(current, connection: 2) == true)
    #expect(!state.waiting)
    #expect(state.value?.disabledAgents == ["codex"])
    let skipped = await state.readAfterResume(on: client, connection: 2)
    #expect(skipped == nil)
    #expect(read.requests.map(\.method) == ["settings.get", "settings.get"])
    state.disconnected()
    let failed = RecordingChannel()
    let missing = await state.readAfterResume(on: HostClient(channel: failed), connection: 3)
    let failure = try #require(missing)
    #expect(state.finish(failure, connection: 3) == true)
    #expect(!state.waiting)
    #expect(state.value == nil)
    let agents = [try account("a"), try account("b")]
    #expect(state.requiresChoice)
    #expect(
      NewSessionAccount(
        agents: agents, settings: state.value, last: "b", waiting: state.waiting,
        requiresChoice: state.requiresChoice) == nil)
    #expect(failed.requests.map(\.method) == ["settings.get"])
  }

  @MainActor @Test func failedListAfterLastRemovalCannotReusePreparation() async throws {
    let a = try account("a")
    let raw: JSONValue = [
      "id": "held-a", "agentId": "a", "status": "ready", "projectPath": "/test",
      "scratch": false, "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
      "origin": "user", "missing": false, "prepared": ["config": [], "commands": [], "notices": [], "openedAt": 1],
    ]
    let held = try raw.decode(as: SessionSummary.self)
    var cache = HostCache()
    cache.loadMetadata(projects: [], agents: [a], agentOptions: [])
    cache.apply(.sessionSummary(held))
    #expect(cache.prepared?.id == held.id)
    let other = cache
    let channel = RecordingChannel(["settings.get": settings])
    let client = HostClient(channel: channel)
    let current = try settings.decode(as: HostSettings.self)
    let after = try await client.changeAccount(.remove(a.id), from: current) { removed in
      cache.invalidateRegistration(removed)
    }
    let failed = try? await client.agents()
    #expect(failed == nil)
    cache.apply(.agentStatus(a))
    cache.apply(.sessionSummary(held))
    #expect(cache.prepared == nil)
    #expect(NewSessionAccount(agents: cache.agents, settings: after, last: a.id) == nil)
    #expect(NewSessionAccount(agents: cache.agents, settings: after, last: nil, explicit: NewSessionChoice(a)) == nil)
    #expect(other.agents == [a] && other.prepared?.id == held.id)
    cache.loadAgents([])
    cache.apply(.agentStatus(a))
    #expect(cache.agents.isEmpty)
    #expect(channel.requests.map(\.method) == ["settings.removeAgent", "settings.get", "agents.list"])
    cache.loadMetadata(projects: [], agents: [a], agentOptions: [])
    #expect(NewSessionAccount(agents: cache.agents, settings: after, last: nil)?.id == a.id)
  }

  @MainActor @Test func removalTakesEffectBeforeReadingSettingsAgain() async throws {
    let a = try account("a")
    var cache = HostCache()
    cache.loadAgents([a])
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)
    let current = try settings.decode(as: HostSettings.self)
    let result = try? await client.changeAccount(.remove(a.id), from: current) { removed in
      cache.invalidateRegistration(removed)
    }
    #expect(result == nil)
    #expect(channel.requests.map(\.method) == ["settings.removeAgent", "settings.get"])
    cache.apply(.agentStatus(a))
    #expect(cache.agents.isEmpty)
  }

  @Test func aRemovalOnTheComputerInvalidatesThePickedAccountBeforeAListReturns() throws {
    let picked = try account("codex~work")
    let other = try account("other")
    var cache = HostCache()
    cache.loadAgents([picked, other])
    let askedAt = cache.accountRevision
    let choice = NewSessionChoice(picked)
    let event: JSONValue = ["type": "agent.removed", "agentId": .string(picked.id)]
    cache.apply(try HostEvent(json: event))
    #expect(cache.agents == [other])
    cache.apply(.agentStatus(picked))
    cache.loadAgents([picked, other], askedAt: askedAt)
    #expect(cache.agents == [other])
    #expect(NewSessionAccount(agents: cache.agents, settings: nil, last: other.id, explicit: choice) == nil)
    let confirmation = cache.accountRevision
    cache.invalidateRegistration(picked.id)
    cache.loadAgents([picked, other], askedAt: confirmation)
    #expect(cache.agents == [picked, other])
  }

  @Test func loginPushWinsOverLateAgentListsForLiveAndRestoredChoices() throws {
    let original = try account("codex~work")
    let other = try account("other")
    var replacement = original
    replacement.account?.id = "second"
    var draft = SessionDraft(text: "Keep this")
    draft.newSessionAgent = original.id
    draft.newSessionAccountID = original.account?.id
    let saved = try JSONValue(encoding: draft).decode(as: SessionDraft.self)

    for metadata in [false, true] {
      var cache = HostCache()
      cache.loadAgents([original])
      let askedAt = cache.accountRevision
      cache.apply(.agentStatus(replacement))
      let stale = [original, other]
      if metadata {
        let reply = HostListsReply(
          sessions: .failure(CancellationError()), projects: .failure(CancellationError()),
          agents: .success(try HostItems(JSONValue(encoding: stale), id: "id")),
          agentOptions: .failure(CancellationError()))
        cache.load(reply, agentsAskedAt: askedAt)
      } else {
        cache.loadAgents(stale, askedAt: askedAt)
      }
      #expect(cache.agents == [replacement, other])
      for choice in [NewSessionChoice(original), try #require(saved.newSessionChoice)] {
        #expect(NewSessionAccount(agents: cache.agents, settings: nil, last: other.id, explicit: choice) == nil)
      }
      let pick = NewSessionChoice(replacement)
      #expect(NewSessionAccount(agents: cache.agents, settings: nil, last: other.id, explicit: pick)?.id == original.id)
      #expect(saved.text == "Keep this")
      let next = cache.accountRevision
      cache.invalidateRegistration(original.id)
      cache.loadAgents(stale, askedAt: next)
      #expect(cache.agents == [other])
      cache.loadAgents(stale, askedAt: cache.accountRevision)
      #expect(cache.agents == stale)
    }
  }

  @Test func restoredDraftChecksTheLoginBehindTheSameRegistration() throws {
    var original = try account("codex~work")
    original.account = .init(kind: "account", label: "Work", id: "first")
    var draft = SessionDraft(text: "Keep this")
    draft.newSessionAgent = original.id
    draft.newSessionAccountID = original.account?.id
    let saved = try JSONValue(encoding: draft).decode(as: SessionDraft.self)
    var replacement = original
    replacement.account?.id = "second"
    func resolve(_ status: AgentStatus, _ choice: NewSessionChoice?) -> String? {
      NewSessionAccount(agents: [status], settings: nil, last: status.id, explicit: choice)?.id
    }
    #expect(resolve(original, saved.newSessionChoice) == original.id)
    #expect(resolve(replacement, saved.newSessionChoice) == nil)
    #expect(resolve(replacement, NewSessionChoice(original)) == nil)
    #expect(resolve(replacement, NewSessionChoice(replacement)) == replacement.id)
    draft.newSessionAccountID = nil
    #expect(resolve(original, draft.newSessionChoice) == nil)
    #expect(saved.text == "Keep this")
  }

  @Test func unavailableDraftAccountRequiresReselection() throws {
    let a = try account("a")
    let b = try account("b")
    var draft = SessionDraft(text: "Draft")
    draft.newSessionAgent = b.id
    draft.newSessionAccountID = b.account?.id
    let saved = try JSONValue(encoding: draft).decode(as: SessionDraft.self)
    var latest = try settings.decode(as: HostSettings.self)
    let general: JSONValue = ["sessionTitles": true, "defaultAgent": "a"]
    latest.general = try general.decode(as: HostSettings.General.self)
    #expect(NewSessionAccount(agents: [a], settings: latest, last: a.id, explicit: saved.newSessionChoice) == nil)
    latest.disabledAgents = [b.id]
    #expect(NewSessionAccount(agents: [a, b], settings: latest, last: a.id, explicit: saved.newSessionChoice) == nil)
    #expect(NewSessionAccount(agents: [a, b], settings: latest, last: b.id)?.id == a.id)
    #expect(saved.text == "Draft" && saved.newSessionAgent == b.id)
    #expect(NewSessionAccount(agents: [a], settings: nil, last: nil, explicit: NewSessionChoice(a), waiting: true) == nil)
  }

  @Test func modelChoiceBelongsToTheRestoredAccount() throws {
    var draft = SessionDraft(text: "Draft")
    draft.newSessionAgent = "a"
    draft.newSessionAccountID = "login-a"
    draft.newSessionProvider = .provider(SessionProviderView(providerId: "custom", model: "small"))
    let saved = try JSONValue(encoding: draft).decode(as: SessionDraft.self)
    var latest = try settings.decode(as: HostSettings.self)
    let general: JSONValue = ["sessionTitles": true, "defaultAgent": "b"]
    latest.general = try general.decode(as: HostSettings.General.self)
    let agents = [try account("b"), try account("a")]
    let choice = NewSessionAccount(agents: agents, settings: latest, last: "b", explicit: saved.newSessionChoice)
    #expect(choice?.id == "a")
    #expect(saved.newSessionProvider?.view?.providerId == "custom")
    #expect(saved.newSessionProvider?.view?.model == "small")
  }

  @Test func defaultsRequireAModelSourceAndTheSameLogin() throws {
    let raw: JSONValue = [
      "id": "a", "name": "Work", "state": "available", "registered": true, "limits": [],
      "officialDisabled": true, "hasUsableProvider": false,
      "account": ["kind": "account", "id": "old", "label": "Work"],
    ]
    var before = try raw.decode(as: AgentStatus.self)
    #expect(!before.eligibleForDefault)
    before.hasUsableProvider = true
    #expect(before.eligibleForDefault)
    var replacement = before
    replacement.account?.id = "new"
    #expect(!AccountChange.use("a").accepts([before], in: [replacement]))
    #expect(!AccountChange.use("a").accepts([], in: [before]))
    #expect(AccountChange.use("a").accepts([before], in: [before]))
  }

  @Test func unsupportedDefaultIsNotAnExplicitNull() async throws {
    var current = try settings.decode(as: HostSettings.self)
    let channel = RecordingChannel()
    let client = HostClient(channel: channel)
    let old = current
    await #expect(throws: HostRequestError.self) { _ = try await client.changeAccount(.use(nil), from: old) }
    #expect(channel.requests.isEmpty)
    let general: JSONValue = ["sessionTitles": true, "defaultAgent": nil]
    current.general = try general.decode(as: HostSettings.General.self)
    #expect(AccountChange.use(nil).matches(current))
    #expect(!AccountChange.use(nil).matches(old))
    let a = try account("a")
    let b = try account("b")
    #expect(NewSessionAccount(agents: [a, b], settings: current, last: b.id)?.id == b.id)
    var draft = SessionDraft(text: "Test")
    draft.newSessionAgent = a.id
    draft.newSessionAccountID = a.account?.id
    let restored = try JSONValue(encoding: draft).decode(as: SessionDraft.self)
    current.general.defaultAgent = b.id
    #expect(NewSessionAccount(agents: [b, a], settings: current, last: b.id, explicit: restored.newSessionChoice)?.id == a.id)
    var other = a
    other.account = .init(kind: "account", label: "Work", id: "other")
    #expect(!a.sameRegistration(as: other))
  }

  @Test func defaultAgentUnsetSwitchesBetweenLastAndAskAndPreservesDisabledAgents() async throws {
    let lastGeneralJSON: JSONValue = [
      "sessionTitles": true, "defaultAgent": nil, "defaultAgentUnset": "last",
    ]
    let askGeneralJSON: JSONValue = [
      "sessionTitles": true, "defaultAgent": nil, "defaultAgentUnset": "ask",
    ]
    let legacyGeneralJSON: JSONValue = [
      "sessionTitles": true, "defaultAgent": nil,
    ]
    let pinnedGeneralJSON: JSONValue = [
      "sessionTitles": true, "defaultAgent": "codex", "defaultAgentUnset": "last",
    ]

    let lastGeneral = try lastGeneralJSON.decode(as: HostSettings.General.self)
    #expect(lastGeneral.defaultAgent == nil)
    #expect(lastGeneral.defaultAgentUnset == "last")
    #expect(lastGeneral.supportsLastUsedDefaultAgent)
    #expect(lastGeneral.defaultAgentSetting == .lastUsed)

    let encodedLast = try JSONEncoder().encode(lastGeneral)
    let decodedLast = try JSONDecoder().decode(HostSettings.General.self, from: encodedLast)
    #expect(decodedLast == lastGeneral)

    let askGeneral = try askGeneralJSON.decode(as: HostSettings.General.self)
    #expect(askGeneral.defaultAgentUnset == "ask")
    #expect(askGeneral.supportsLastUsedDefaultAgent)
    #expect(askGeneral.defaultAgentSetting == .ask)

    let legacyGeneral = try legacyGeneralJSON.decode(as: HostSettings.General.self)
    #expect(legacyGeneral.defaultAgentUnset == nil)
    #expect(!legacyGeneral.supportsLastUsedDefaultAgent)
    #expect(legacyGeneral.defaultAgentSetting == .ask)

    // Unreadable or unknown defaultAgentUnset values decode as absent without failing settings decode.
    for rawBad in [JSONValue.int(1), .bool(true), .string(""), .string("other"), .array([]), .null] {
      let badJSON: JSONValue = ["sessionTitles": true, "defaultAgent": nil, "defaultAgentUnset": rawBad]
      let decoded = try badJSON.decode(as: HostSettings.General.self)
      #expect(decoded.defaultAgentUnset == nil)
      #expect(!decoded.supportsLastUsedDefaultAgent)
      #expect(decoded.defaultAgentSetting == .ask)
    }

    // A pinned default agent stays .agent(id) even if disabled or unlisted, while sessionDefault filters it out.
    let pinnedGeneral = try pinnedGeneralJSON.decode(as: HostSettings.General.self)
    #expect(pinnedGeneral.defaultAgentSetting == .agent("codex"))
    #expect(pinnedGeneral.supportsLastUsedDefaultAgent)
    var disabledSettings = try settings.decode(as: HostSettings.self)
    disabledSettings.general = pinnedGeneral
    disabledSettings.disabledAgents = ["codex"]
    let codex = try account("codex")
    #expect(disabledSettings.sessionDefault(in: [codex]) == nil)
    #expect(disabledSettings.general.defaultAgentSetting == .agent("codex"))
    var unlistedGeneral = pinnedGeneral
    unlistedGeneral.defaultAgent = "ghost~1"
    #expect(unlistedGeneral.defaultAgentSetting == .agent("ghost~1"))

    var hostInLast = try settings.decode(as: HostSettings.self)
    hostInLast.general = lastGeneral
    var hostInAsk = hostInLast
    hostInAsk.general = askGeneral
    var hostPinned = hostInLast
    hostPinned.general = pinnedGeneral
    var legacyHost = hostInLast
    legacyHost.general = legacyGeneral

    // Switching from "last" to "Ask each time" sends defaultAgent=nil and defaultAgentUnset="ask".
    let askChannel = RecordingChannel(["settings.update": try JSONValue(encoding: hostInAsk)])
    let askReply = try await HostClient(channel: askChannel).changeAccount(.use(nil), from: hostInLast)
    #expect(askChannel.requests.last?.params == [
      "patch": ["general": ["defaultAgent": nil, "defaultAgentUnset": "ask"]],
    ])
    #expect(askReply.general.defaultAgent == nil)
    #expect(askReply.general.defaultAgentUnset == "ask")

    // Switching from "ask" to "Last used" sends defaultAgent=nil and defaultAgentUnset="last".
    let lastChannel = RecordingChannel(["settings.update": try JSONValue(encoding: hostInLast)])
    let lastReply = try await HostClient(channel: lastChannel).changeAccount(.useLast, from: hostInAsk)
    #expect(lastChannel.requests.last?.params == [
      "patch": ["general": ["defaultAgent": nil, "defaultAgentUnset": "last"]],
    ])
    #expect(lastReply.general.defaultAgent == nil)
    #expect(lastReply.general.defaultAgentUnset == "last")

    // Pinning a specific agent leaves defaultAgentUnset out of the patch.
    let pinChannel = RecordingChannel(["settings.update": try JSONValue(encoding: hostPinned)])
    _ = try await HostClient(channel: pinChannel).changeAccount(.use("codex"), from: hostInLast)
    #expect(pinChannel.requests.last?.params == [
      "patch": ["general": ["defaultAgent": "codex"]],
    ])

    // Reply mismatches fail verification for both .use(nil) and .useLast.
    let stuckLastChannel = RecordingChannel(["settings.update": try JSONValue(encoding: hostInLast)])
    await #expect(throws: HostRequestError.self) {
      _ = try await HostClient(channel: stuckLastChannel).changeAccount(.use(nil), from: hostInLast)
    }
    let stuckAskChannel = RecordingChannel(["settings.update": try JSONValue(encoding: hostInAsk)])
    await #expect(throws: HostRequestError.self) {
      _ = try await HostClient(channel: stuckAskChannel).changeAccount(.useLast, from: hostInAsk)
    }

    // Older host without defaultAgentUnset: .use(nil) sends only defaultAgent=nil; .useLast refuses without sending.
    let legacyAskChannel = RecordingChannel(["settings.update": try JSONValue(encoding: legacyHost)])
    _ = try await HostClient(channel: legacyAskChannel).changeAccount(.use(nil), from: legacyHost)
    #expect(legacyAskChannel.requests.last?.params == [
      "patch": ["general": ["defaultAgent": nil]],
    ])
    let legacyLastChannel = RecordingChannel()
    do {
      _ = try await HostClient(channel: legacyLastChannel).changeAccount(.useLast, from: legacyHost)
      Issue.record("Expected unknown_method when host does not report defaultAgentUnset")
    } catch let error as HostRequestError {
      #expect(error.code == "unknown_method")
    }
    #expect(legacyLastChannel.requests.isEmpty)
  }

  @Test func unavailableDefaultsAndLateSettings() throws {
    let a = try account("a")
    var b = try account("b")
    var current = try settings.decode(as: HostSettings.self)
    let general: JSONValue = ["sessionTitles": true, "defaultAgent": "b"]
    current.general = try general.decode(as: HostSettings.General.self)
    #expect(NewSessionAccount(agents: [a, b], settings: nil, last: a.id, waiting: true) == nil)
    #expect(NewSessionAccount(agents: [a, b], settings: nil, last: b.id)?.id == b.id)
    let edits: [(inout AgentStatus) -> Void] = [
      { $0.disabled = true }, { $0.credentialExpired = true }, { $0.registered = false }, { $0.hidden = true },
      { $0.signIn = "required" }, { $0.signIn = "expired" }, { $0.state = "failed" },
      { $0.subscription = .init(renews: false, stopped: .init(at: 2)) },
    ]
    for edit in edits {
      b = try account("b")
      edit(&b)
      #expect(current.sessionDefault(in: [b, a]) == nil)
      #expect(NewSessionAccount(agents: [b, a], settings: current, last: a.id)?.id == a.id)
    }
    current.disabledAgents = ["a", "b"]
    #expect(NewSessionAccount(agents: [a, b], settings: current, last: a.id) == nil)
  }

  @Test func changesOnlyOneRegistrationAndChecksTheReply() async throws {
    let initial = try settings.decode(as: HostSettings.self)
    var off = initial
    off.disabledAgents.append("codex~c")
    let channel = RecordingChannel(["settings.update": try JSONValue(encoding: off), "settings.get": settings])
    let client = HostClient(channel: channel)
    _ = try await client.changeAccount(.disabled("codex~c", true), from: initial)
    #expect(channel.requests.last?.params == [
      "patch": ["disabledAgents": ["codex", "codex~c"]], "disabledAgentIds": ["codex~c"],
    ])
    await #expect(throws: HostRequestError.self) {
      _ = try await client.changeAccount(.disabled("codex~c", false), from: off)
    }
    #expect(channel.requests.last?.params == [
      "patch": ["disabledAgents": ["codex"]], "disabledAgentIds": ["codex~c"],
    ])
    _ = try await client.changeAccount(.remove("codex~c"), from: off)
    #expect(channel.requests.suffix(2).map(\.method) == ["settings.removeAgent", "settings.get"])
    #expect(channel.requests[4].params == ["agentId": "codex~c", "trash": false])
  }

  @Test func removalCarriesTheConfirmedLoginAndRequiresReviewIfItChanged() async throws {
    var target = try account("codex~work")
    let current = try settings.decode(as: HostSettings.self)
    let channel = RecordingChannel(["settings.get": settings])
    let client = HostClient(channel: channel)
    _ = try await client.changeAccount(.remove(target.id), from: current, expectedLoginId: target.sessionLoginID)
    #expect(channel.requests.first?.params == [
      "agentId": "codex~work", "trash": false, "expectedLoginId": "login-codex~work",
    ])
    target.account?.id = nil
    let legacy = try #require(target.sessionLoginID)
    #expect(legacy.hasPrefix("legacy:"))
    let refused = RecordingChannel(failure: "invalid_params")
    do {
      _ = try await HostClient(channel: refused).changeAccount(.remove(target.id), from: current, expectedLoginId: legacy)
      Issue.record("A changed login was removed")
    } catch let error as HostRequestError {
      #expect(error.code == "stale")
    }
    #expect(refused.requests.map(\.method) == ["settings.removeAgent"])
    #expect(refused.requests.first?.params["expectedLoginId"]?.stringValue == legacy)
  }

  @Test func disabledAccountsStartWithTheLatestComputerList() async throws {
    let stale = try settings.decode(as: HostSettings.self)
    var latest = stale
    latest.disabledAgents.append("other")
    var result = latest
    result.disabledAgents.append("work")
    let channel = RecordingChannel([
      "settings.get": try JSONValue(encoding: latest), "settings.update": try JSONValue(encoding: result),
    ])
    _ = try await HostClient(channel: channel).changeAccount(.disabled("work", true), from: stale)
    #expect(channel.requests.map(\.method) == ["settings.get", "settings.update"])
    #expect(channel.requests.last?.params == [
      "patch": ["disabledAgents": ["codex", "other", "work"]], "disabledAgentIds": ["work"],
    ])
    _ = try await HostClient(channel: channel).changeAccount(.disableGroup(["other", "work"]), from: stale)
    #expect(channel.requests.last?.params == [
      "patch": ["disabledAgents": ["codex", "other", "work"]], "disabledAgentIds": ["other", "work"],
    ])
    let failed = RecordingChannel()
    let write = try? await HostClient(channel: failed).changeAccount(.disabled("work", false), from: stale)
    #expect(write == nil)
    #expect(failed.requests.map(\.method) == ["settings.get"])
  }

  @Test func timedOutSettingsAllowOnlyOneVerifiedAgent() async throws {
    var state = SessionAccountSettings()
    let timeout = await HostClient(channel: RecordingChannel(failure: "timeout")).sessionSettingsRead()
    state.accept(timeout.snapshot?.settings, unsupported: timeout.unsupported)
    let a = try account("a")
    let b = try account("b")
    func resolve(_ agents: [AgentStatus], explicit: NewSessionChoice? = nil, waiting: Bool = false) -> String? {
      NewSessionAccount(
        agents: agents, settings: state.value, last: a.id, explicit: explicit, waiting: waiting,
        requiresChoice: state.requiresChoice)?.id
    }
    #expect(state.requiresChoice)
    #expect(resolve([a]) == a.id)
    #expect(resolve([a], waiting: true) == nil)
    #expect(resolve([a, b]) == nil)
    #expect(resolve([a, b], explicit: NewSessionChoice(b)) == b.id)
    #expect(resolve([a], explicit: NewSessionChoice(b)) == nil)
    var changed = a
    changed.account?.id = "replacement"
    #expect(resolve([changed], explicit: NewSessionChoice(a)) == nil)
    #expect(
      NewSessionAccount(
        agents: [changed], settings: nil, last: a.id, requiresChoice: state.requiresChoice,
        previousAutomatic: NewSessionChoice(a)) == nil)
    var disabled = a
    disabled.disabled = true
    #expect(resolve([disabled]) == nil)
    var missing = a
    missing.registered = nil
    #expect(resolve([missing]) == nil)
    var expired = a
    expired.signIn = "expired"
    #expect(resolve([expired]) == nil)
    let legacy = await HostClient(channel: RecordingChannel(failure: "unknown_method")).sessionSettingsRead()
    state.accept(legacy.snapshot?.settings, unsupported: legacy.unsupported)
    #expect(!state.requiresChoice)
    #expect(resolve([b, a]) == a.id)
    let skipped = await state.readAfterResume(on: HostClient(channel: RecordingChannel()), connection: 1)
    #expect(skipped == nil)
  }

  @Test func timedOutSettingsRetryAfterResumeWithoutBlockingTheFirstSend() async throws {
    var state = SessionAccountSettings()
    state.disconnected()
    let failed = HostClient(channel: RecordingChannel(failure: "timeout"))
    let missing = await state.readAfterResume(on: failed, connection: 1)
    let failure = try #require(missing)
    #expect(state.finish(failure, connection: 1) == true)
    #expect(!state.waiting && state.requiresChoice)
    let channel = RecordingChannel(["settings.get": settings])
    let retry = await state.readAfterResume(on: HostClient(channel: channel), connection: 1)
    let reply = try #require(retry)
    #expect(!state.waiting)
    #expect(state.finish(reply, connection: 2) == false)
    #expect(state.finish(reply, connection: 1) == true)
    #expect(!state.requiresChoice)
    #expect(state.value?.disabledAgents == ["codex"])
    #expect(state.finish(failure, connection: 1) == false)
    #expect(channel.requests.map(\.method) == ["settings.get"])
  }

  @Test func sameNameMenusIdentifyTheRegistration() throws {
    let a = try account("codex")
    let b = try account("codex~work")
    #expect(a.registrationLabel == "Work · codex")
    #expect(b.registrationLabel == "Work · codex~work")
    #expect(b.subscriptionLabel == "Work · codex~work")
    var c = b
    c.account?.email = "work@example.invalid"
    #expect(c.subscriptionLabel == "work@example.invalid · codex~work")
  }

  @Test func legacyDraftComparesEmailOrLabel() throws {
    var a = try account("a")
    a.account?.id = nil
    for email: String? in [nil, "a@example.invalid"] {
      a.account?.email = email
      let saved = NewSessionChoice(id: a.id, accountID: NewSessionChoice(a).accountID)
      #expect(NewSessionAccount(agents: [a], settings: nil, last: nil, explicit: saved)?.id == a.id)
      var other = a
      other.account?.label = "Other"
      other.account?.email = email == nil ? nil : "other@example.invalid"
      #expect(NewSessionAccount(agents: [other], settings: nil, last: nil, explicit: saved) == nil)
    }
  }

  @Test func shareSnapshotKeepsThePickedLoginAndFollowsDefaults() throws {
    let a = try account("codex")
    var b = try account("codex~work")
    let list = ShareChoices.Agent.offered([a, b], defaultAgent: b.id)
    #expect(ShareChoices.Agent.defaultID(in: list) == b.id)
    #expect(ShareChoices.Agent.defaultID(in: ShareChoices.Agent.offered([a, b])) == nil)
    let selected = try #require(list.first(where: { $0.id == b.id }))
    b.account?.id = "new-login"
    let saved = NewSessionChoice(id: selected.id, accountID: selected.accountID)
    #expect(NewSessionAccount(agents: [a, b], settings: nil, last: nil, explicit: saved) == nil)
  }

  @MainActor @Test func newSessionUsesHostLastUsedAgentWhenUnsetIsLast() async throws {
    let a = try account("codex~a")
    let b = try account("codex~b")
    let c = try account("codex~c")
    let d = try account("codex~d")
    let all = [a, b, c, d]

    func makeSettings(
      defaultAgent: JSONValue = .null,
      unset: JSONValue? = .string("last"),
      lastUsed: JSONValue? = nil,
      disabled: [String] = []
    ) throws -> HostSettings {
      var general: JSONObject = ["sessionTitles": true, "defaultAgent": defaultAgent]
      if let unset { general["defaultAgentUnset"] = unset }
      if let lastUsed { general["lastUsedAgent"] = lastUsed }
      var host = try settings.decode(as: HostSettings.self)
      host.general = try JSONValue.object(general).decode(as: HostSettings.General.self)
      host.disabledAgents = disabled
      return host
    }

    func summary(_ id: String) -> JSONValue {
      [
        "id": .string("held-" + id), "agentId": .string(id), "status": "ready", "projectPath": "/test",
        "scratch": false, "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
        "origin": "user", "missing": false,
      ]
    }

    // 1. Decode/encode lastUsedAgent and ignore empty or non-string values without failing decode.
    let hostLastB = try makeSettings(lastUsed: .string("  codex~b  "))
    #expect(hostLastB.general.lastUsedAgent == b.id)
    #expect(hostLastB.general.defaultAgent == nil)
    #expect(hostLastB.general.defaultAgentSetting == .lastUsed)
    #expect(hostLastB.sessionDefault(in: all) == nil)
    let encoded = try JSONEncoder().encode(hostLastB.general)
    let decoded = try JSONDecoder().decode(HostSettings.General.self, from: encoded)
    #expect(decoded == hostLastB.general)

    for badLast in [JSONValue.int(7), .bool(false), .string(""), .string("   "), .array([]), .null] {
      let decodedBad = try makeSettings(lastUsed: badLast)
      #expect(decodedBad.general.lastUsedAgent == nil)
    }

    // 2. First item & phone local history are a, computer policy is last with lastUsedAgent = b -> picks & prepares b.
    let picked = try #require(NewSessionAccount(agents: all, settings: hostLastB, last: a.id))
    #expect(picked.id == b.id)
    let channel = RecordingChannel(["sessions.prepare": summary(b.id)])
    let client = HostClient(channel: channel)
    _ = try await picked.prepare(on: client, project: nil, options: [:], provider: nil)
    #expect(channel.requests.last?.method == "sessions.prepare")
    #expect(channel.requests.last?.params["agentId"] == JSONValue.string(b.id))

    // Fixed default c and explicit choice d each take precedence over lastUsedAgent b.
    let pinnedC = try makeSettings(defaultAgent: .string(c.id), unset: .string("last"), lastUsed: .string(b.id))
    #expect(NewSessionAccount(agents: all, settings: pinnedC, last: a.id)?.id == c.id)
    #expect(NewSessionAccount(agents: all, settings: hostLastB, last: a.id, explicit: NewSessionChoice(d))?.id == d.id)
    #expect(NewSessionAccount(agents: all, settings: pinnedC, last: a.id, explicit: NewSessionChoice(d))?.id == d.id)
    // A disabled fixed default falls back to local/first rather than jumping to lastUsedAgent.
    let disabledPinnedC = try makeSettings(
      defaultAgent: .string(c.id), unset: .string("last"), lastUsed: .string(b.id), disabled: [c.id])
    #expect(NewSessionAccount(agents: all, settings: disabledPinnedC, last: a.id)?.id == a.id)

    // 3. Switching computers uses each computer's own lastUsedAgent (never leaks across hosts),
    // and late-arriving settings update automatic picks without overriding an explicit choice.
    var hostOneSettings = SessionAccountSettings()
    let acceptedOne = hostOneSettings.accept(hostLastB)
    #expect(acceptedOne)
    #expect(NewSessionAccount(
      agents: all, settings: hostOneSettings.value, last: a.id, waiting: hostOneSettings.waiting)?.id == b.id)

    var hostTwoSettings = SessionAccountSettings()
    #expect(NewSessionAccount(
      agents: all, settings: hostTwoSettings.value, last: a.id, waiting: hostTwoSettings.waiting) == nil)
    let hostTwoLastC = try makeSettings(unset: .string("last"), lastUsed: .string(c.id))
    let acceptedTwo = hostTwoSettings.accept(hostTwoLastC)
    #expect(acceptedTwo)
    #expect(NewSessionAccount(
      agents: all, settings: hostTwoSettings.value, last: a.id, waiting: hostTwoSettings.waiting)?.id == c.id)
    #expect(NewSessionAccount(
      agents: all, settings: hostTwoSettings.value, last: a.id, explicit: NewSessionChoice(d),
      waiting: hostTwoSettings.waiting)?.id == d.id)

    // Disconnecting clears host settings (including lastUsedAgent).
    hostTwoSettings.disconnected()
    #expect(hostTwoSettings.value == nil)
    #expect(hostTwoSettings.waiting)

    // Disabled, removed, or ineligible b falls back to local history / first; unavailable explicit stays nil.
    let disabledB = try makeSettings(unset: .string("last"), lastUsed: .string(b.id), disabled: [b.id])
    #expect(NewSessionAccount(agents: all, settings: disabledB, last: a.id)?.id == a.id)
    #expect(NewSessionAccount(agents: [a, c], settings: hostLastB, last: a.id)?.id == a.id)
    var stoppedB = b
    stoppedB.uninstalled = true
    #expect(NewSessionAccount(agents: [a, stoppedB, c], settings: hostLastB, last: a.id)?.id == a.id)
    var replacedD = d
    replacedD.account?.id = "different-login"
    #expect(NewSessionAccount(
      agents: [a, b, replacedD], settings: hostLastB, last: a.id, explicit: NewSessionChoice(d)) == nil)

    // 4. Older hosts missing fields and "ask" policy keep previous behavior and never write history as fixed default.
    let legacy = try makeSettings(defaultAgent: .null, unset: nil, lastUsed: nil)
    #expect(legacy.general.defaultAgent == nil)
    #expect(legacy.general.defaultAgentSetting == .ask)
    #expect(NewSessionAccount(agents: all, settings: legacy, last: a.id)?.id == a.id)
    #expect(NewSessionAccount(agents: all, settings: legacy, last: nil)?.id == a.id)

    let askWithLast = try makeSettings(defaultAgent: .null, unset: .string("ask"), lastUsed: .string(b.id))
    #expect(askWithLast.general.defaultAgent == nil)
    #expect(askWithLast.general.defaultAgentSetting == .ask)
    #expect(askWithLast.sessionDefault(in: all) == nil)
    #expect(NewSessionAccount(agents: all, settings: askWithLast, last: a.id)?.id == a.id)
  }

  @MainActor @Test func switchingHostWithoutExplicitChoiceMatchesOpeningTargetHostDirectly() async throws {
    let claudeA = try account("claude-code~a")
    let codexWork = try account("codex~work")
    let claudeB = try account("claude-code~b")
    let codexPrivate = try account("codex~private")
    let codexOther = try account("codex~other")
    let agentsA = [claudeA, codexWork]
    let agentsB = [claudeB, codexPrivate]

    func makeSettings(
      defaultAgent: JSONValue = .null,
      unset: JSONValue? = .string("last"),
      lastUsed: JSONValue? = nil,
      disabled: [String] = []
    ) throws -> HostSettings {
      var general: JSONObject = ["sessionTitles": true, "defaultAgent": defaultAgent]
      if let unset { general["defaultAgentUnset"] = unset }
      if let lastUsed { general["lastUsedAgent"] = lastUsed }
      var host = try settings.decode(as: HostSettings.self)
      host.general = try JSONValue.object(general).decode(as: HostSettings.General.self)
      host.disabledAgents = disabled
      return host
    }

    func summary(_ id: String) -> JSONValue {
      [
        "id": .string("held-" + id), "agentId": .string(id), "status": "ready", "projectPath": "/test",
        "scratch": false, "attention": "none", "permissionCount": 0, "createdAt": 1, "updatedAt": 1,
        "origin": "user", "missing": false,
      ]
    }

    func preparedAgent(for resolved: NewSessionAccount) async throws -> String? {
      let channel = RecordingChannel(["sessions.prepare": summary(resolved.id)])
      let client = HostClient(channel: channel)
      _ = try await resolved.prepare(on: client, project: nil, options: [:], provider: nil)
      #expect(channel.requests.last?.method == "sessions.prepare")
      return channel.requests.last?.params["agentId"]?.stringValue
    }

    let settingsA = try makeSettings(defaultAgent: .null, unset: .string("last"), lastUsed: .string(codexWork.id))

    func verifySwitchMatchesDirect(
      targetAgents: [AgentStatus],
      targetSettings: HostSettings?,
      lastHost: String?,
      lastAgent: String?,
      expected: String
    ) async throws {
      var page = NewSessionAgentSelection()
      page.settle(hostId: "host-a", lastSessionHostId: lastHost, lastSessionAgentId: lastAgent)
      #expect(page.choice == nil)
      let onA = try #require(page.account(agents: agentsA, settings: settingsA))
      #expect(onA.id == codexWork.id)
      page.previousAutomatic = NewSessionChoice(codexWork)

      page.switchHost(
        to: "host-b", nextAgents: targetAgents, nextSettings: targetSettings, currentAgent: onA.id,
        lastSessionHostId: lastHost, lastSessionAgentId: lastAgent)
      #expect(page.hostId == "host-b")
      #expect(page.choice == nil)
      #expect(page.previousAutomatic == nil)
      let switched = try #require(page.account(agents: targetAgents, settings: targetSettings))

      var direct = NewSessionAgentSelection()
      direct.settle(hostId: "host-b", lastSessionHostId: lastHost, lastSessionAgentId: lastAgent)
      let opened = try #require(direct.account(agents: targetAgents, settings: targetSettings))

      #expect(switched.id == expected)
      #expect(opened.id == expected)
      #expect(switched.id == opened.id)
      let switchedPrepared = try await preparedAgent(for: switched)
      let openedPrepared = try await preparedAgent(for: opened)
      #expect(switchedPrepared == expected)
      #expect(openedPrepared == expected)
    }

    // 1. Target B is "ask": must not inherit A's codex harness from A's lastUsedAgent.
    let askB = try makeSettings(defaultAgent: .null, unset: .string("ask"), lastUsed: .string(codexPrivate.id))
    try await verifySwitchMatchesDirect(
      targetAgents: agentsB, targetSettings: askB, lastHost: "host-a", lastAgent: claudeA.id, expected: claudeB.id)

    // 2. Target B is an older host missing unset/lastUsed fields.
    let legacyB = try makeSettings(defaultAgent: .null, unset: nil, lastUsed: nil)
    try await verifySwitchMatchesDirect(
      targetAgents: agentsB, targetSettings: legacyB, lastHost: "host-a", lastAgent: claudeA.id, expected: claudeB.id)

    // 3. Target B's lastUsedAgent is disabled, even when another codex account exists on B.
    let disabledLastB = try makeSettings(
      defaultAgent: .null, unset: .string("last"), lastUsed: .string(codexPrivate.id), disabled: [codexPrivate.id])
    try await verifySwitchMatchesDirect(
      targetAgents: [claudeB, codexPrivate, codexOther], targetSettings: disabledLastB,
      lastHost: "host-a", lastAgent: claudeA.id, expected: claudeB.id)

    // 4. Target B's lastUsedAgent was removed from B.
    let removedLastB = try makeSettings(
      defaultAgent: .null, unset: .string("last"), lastUsed: .string("codex~gone"))
    try await verifySwitchMatchesDirect(
      targetAgents: agentsB, targetSettings: removedLastB, lastHost: "host-a", lastAgent: claudeA.id,
      expected: claudeB.id)

    // 5. Target B has a valid fixed default.
    let pinnedB = try makeSettings(defaultAgent: .string(codexPrivate.id), unset: .string("ask"), lastUsed: nil)
    try await verifySwitchMatchesDirect(
      targetAgents: agentsB, targetSettings: pinnedB, lastHost: "host-a", lastAgent: claudeA.id,
      expected: codexPrivate.id)

    // 6. Target B has a valid lastUsedAgent under "last".
    let lastB = try makeSettings(
      defaultAgent: .null, unset: .string("last"), lastUsed: .string(codexPrivate.id))
    try await verifySwitchMatchesDirect(
      targetAgents: agentsB, targetSettings: lastB, lastHost: "host-a", lastAgent: claudeA.id,
      expected: codexPrivate.id)

    // 7. Target B has its own phone last session history under "ask": preserved even when A used another harness.
    let settingsAClaude = try makeSettings(
      defaultAgent: .null, unset: .string("last"), lastUsed: .string(claudeA.id))
    var ownHistoryPage = NewSessionAgentSelection()
    ownHistoryPage.settle(hostId: "host-a", lastSessionHostId: "host-b", lastSessionAgentId: codexPrivate.id)
    let onAClaude = try #require(ownHistoryPage.account(agents: agentsA, settings: settingsAClaude))
    #expect(onAClaude.id == claudeA.id)
    ownHistoryPage.switchHost(
      to: "host-b", nextAgents: agentsB, nextSettings: askB, currentAgent: onAClaude.id,
      lastSessionHostId: "host-b", lastSessionAgentId: codexPrivate.id)
    var ownHistoryDirect = NewSessionAgentSelection()
    ownHistoryDirect.settle(hostId: "host-b", lastSessionHostId: "host-b", lastSessionAgentId: codexPrivate.id)
    let switchedOwn = try #require(ownHistoryPage.account(agents: agentsB, settings: askB))
    let openedOwn = try #require(ownHistoryDirect.account(agents: agentsB, settings: askB))
    #expect(switchedOwn.id == codexPrivate.id)
    #expect(openedOwn.id == codexPrivate.id)
    let switchedOwnPrepared = try await preparedAgent(for: switchedOwn)
    let openedOwnPrepared = try await preparedAgent(for: openedOwn)
    #expect(switchedOwnPrepared == codexPrivate.id)
    #expect(openedOwnPrepared == codexPrivate.id)

    // 8. Exact agent id match on A (without suffix) must not bleed into B when automatic.
    let opencode = try account("opencode")
    let plainCodex = try account("codex")
    let settingsPlainA = try makeSettings(
      defaultAgent: .null, unset: .string("last"), lastUsed: .string(plainCodex.id))
    var exactPage = NewSessionAgentSelection()
    exactPage.settle(hostId: "host-a", lastSessionHostId: "host-a", lastSessionAgentId: plainCodex.id)
    let exactOnA = try #require(exactPage.account(agents: [opencode, plainCodex], settings: settingsPlainA))
    #expect(exactOnA.id == plainCodex.id)
    exactPage.switchHost(
      to: "host-b", nextAgents: [opencode, plainCodex], nextSettings: askB, currentAgent: exactOnA.id,
      lastSessionHostId: "host-a", lastSessionAgentId: plainCodex.id)
    var exactDirect = NewSessionAgentSelection()
    exactDirect.settle(hostId: "host-b", lastSessionHostId: "host-a", lastSessionAgentId: plainCodex.id)
    let exactSwitched = try #require(exactPage.account(agents: [opencode, plainCodex], settings: askB))
    let exactOpened = try #require(exactDirect.account(agents: [opencode, plainCodex], settings: askB))
    #expect(exactSwitched.id == opencode.id)
    #expect(exactOpened.id == opencode.id)

    // 9. An explicit manual pick on A still carries its harness as fallback on an "ask" target B,
    // while clearing explicit choice and yielding to B's own pinned default when present.
    var manualPage = NewSessionAgentSelection()
    manualPage.settle(hostId: "host-a", lastSessionHostId: "host-a", lastSessionAgentId: claudeA.id)
    manualPage.choose(agent: codexWork.id, in: agentsA)
    let manualOnA = try #require(manualPage.account(agents: agentsA, settings: settingsA))
    #expect(manualOnA.id == codexWork.id)
    manualPage.switchHost(
      to: "host-b", nextAgents: agentsB, nextSettings: askB, currentAgent: manualOnA.id,
      lastSessionHostId: "host-a", lastSessionAgentId: claudeA.id)
    #expect(manualPage.choice == nil)
    let manualOnAskB = try #require(manualPage.account(agents: agentsB, settings: askB))
    #expect(manualOnAskB.id == codexPrivate.id)
    let manualPrepared = try await preparedAgent(for: manualOnAskB)
    #expect(manualPrepared == codexPrivate.id)
    let pinnedClaudeB = try makeSettings(defaultAgent: .string(claudeB.id), unset: .string("ask"))
    #expect(manualPage.account(agents: agentsB, settings: pinnedClaudeB)?.id == claudeB.id)

    // 10. An invalidated explicit draft stays blocked on A and never leaks its harness onto B after switching.
    var staleDraftPage = NewSessionAgentSelection()
    staleDraftPage.settle(
      hostId: "host-a", explicit: NewSessionChoice(id: codexWork.id, accountID: "previous-login"),
      lastSessionHostId: "host-a", lastSessionAgentId: claudeA.id)
    #expect(staleDraftPage.account(agents: agentsA, settings: settingsA) == nil)
    staleDraftPage.switchHost(
      to: "host-b", nextAgents: agentsB, nextSettings: askB, currentAgent: nil,
      lastSessionHostId: "host-a", lastSessionAgentId: claudeA.id)
    #expect(staleDraftPage.choice == nil)
    let afterStaleSwitch = try #require(staleDraftPage.account(agents: agentsB, settings: askB))
    #expect(afterStaleSwitch.id == claudeB.id)
  }
}

@Suite struct KettuToolsSettingsTests {
  @Test func updatesOneAgentInKettuToolsOffList() throws {
    // Turn on one agent.
    #expect(HostSettings.kettuServerOff(["codex", "opencode"], setting: "codex", on: true) == ["opencode"])
    // Turn off one agent.
    #expect(HostSettings.kettuServerOff(["opencode"], setting: "codex", on: false) == ["opencode", "codex"])
    // Turning off an already-off agent does not duplicate it.
    #expect(HostSettings.kettuServerOff(["codex"], setting: "codex", on: false) == ["codex"])
    // Turning on an already-on agent leaves the list unchanged.
    #expect(HostSettings.kettuServerOff(["opencode"], setting: "codex", on: true) == ["opencode"])
    // Entries for uninstalled agents stay intact when toggling installed ones.
    let kept = HostSettings.kettuServerOff(["uninstalled-agent", "codex"], setting: "codex", on: true)
    #expect(kept == ["uninstalled-agent"])
    #expect(
      HostSettings.kettuServerOff(kept, setting: "claude-code", on: false) == ["uninstalled-agent", "claude-code"])

    // Through HostSettings and HostSettingsPatch.
    var raw = settings
    guard case .object(var obj) = raw else {
      Issue.record("Expected settings object")
      return
    }
    obj["mcp"] = ["kettu": ["off": ["uninstalled-agent", "codex"]]]
    raw = .object(obj)
    let decoded = try raw.decode(as: HostSettings.self)
    let nextOff = decoded.kettuServerOff(setting: "codex", on: true)
    #expect(nextOff == ["uninstalled-agent"])
    #expect(HostSettingsPatch().kettuServerOff(nextOff).json == ["mcp": ["kettu": ["off": ["uninstalled-agent"]]]])
  }

  @Test func summarizesKettuToolsAcrossSetUpAgents() throws {
    func settingsWithOff(_ off: [String]) throws -> HostSettings {
      guard case .object(var obj) = settings else {
        throw HostRequestError(code: "test", message: "invalid fixture")
      }
      obj["mcp"] = ["kettu": ["off": .array(off.map(JSONValue.string))]]
      return try JSONValue.object(obj).decode(as: HostSettings.self)
    }

    let setUp = ["claude-code", "codex", "claude-code~work"]
    // All on (including when only uninstalled agents are off).
    #expect(try settingsWithOff([]).kettuToolsSummary(for: setUp) == .allOn)
    #expect(try settingsWithOff(["uninstalled-agent"]).kettuToolsSummary(for: setUp) == .allOn)
    // All off (including when extra uninstalled agents are also off).
    #expect(try settingsWithOff(setUp).kettuToolsSummary(for: setUp) == .allOff)
    #expect(try settingsWithOff(setUp + ["uninstalled-agent"]).kettuToolsSummary(for: setUp) == .allOff)
    // Some on: counts only set-up agents.
    #expect(
      try settingsWithOff(["codex", "uninstalled-agent"]).kettuToolsSummary(for: setUp)
        == .partial(on: 2, total: 3))
    // No set-up agents.
    #expect(try settingsWithOff([]).kettuToolsSummary(for: []) == .noAgents)
    #expect(try settingsWithOff(["uninstalled-agent"]).kettuToolsSummary(for: []) == .noAgents)
  }
}
