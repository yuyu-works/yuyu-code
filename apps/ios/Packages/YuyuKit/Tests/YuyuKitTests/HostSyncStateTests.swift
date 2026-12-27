import Foundation
import Testing

@testable import YuyuKit

/// What the Cloud sync page makes of the state a computer sends. The sample is held against the
/// computer's own types, so a field or a value that changes there fails here.
@Suite struct HostSyncStateTests {
  private static let sample: JSONObject = [
    "enabled": true, "status": "idle", "plan": "pro", "cloudOff": false, "keyInitialized": true,
    "keyFingerprint": "9f2c41aa07be63d1", "lastKeyVerifiedAt": 1000, "lastSyncAt": 2000, "vaultGeneration": 2,
    "objectCount": 40, "syncedDomainCount": 12, "usedBytes": 1024, "quotaBytes": 4096,
    "coreDomains": [
      "settings": true, "themes": false, "skills": true, "mcp": true, "workflows": true, "commands-roles": true,
      "plugins": true, "memory": true, "secrets": true, "hosts-network": true, "tasks-board": true,
      "client-prefs": true,
    ],
    "optionalDomains": ["botPersonas": true, "routines": false, "sshBookmarks": true, "modelProviders": false],
    "backendId": "own-relay:home",
    "availableBackends": [["id": "own-relay:home", "name": "Home", "kind": "own-relay"]],
    "relayPushEnabled": true, "autoTrustPairedKeyHandoff": false, "requireExecutableGate": true,
    "pendingApprovals": [
      [
        "id": "gate_1", "kind": "mcp_stdio", "domain": "mcp", "itemId": "server:s1", "sourceDevice": nil,
        "summary": "postgres", "command": "npx", "args": ["-y", "server-postgres"], "checksum": "abc",
        "status": "pending", "createdAt": 1000, "updatedAt": 1000,
      ]
    ],
    // Nobody knows the other computer's name here, and the item has none.
    "conflicts": [
      [
        "id": "conf_1", "domain": "themes", "itemId": "nordic-frost", "title": "nordic-frost", "detectedAt": 1000,
        "localUpdatedAt": 1000, "remoteUpdatedAt": 1001, "localDeviceName": "Mac Studio", "remoteDeviceName": "",
        "localPreview": "a", "remotePreview": "b",
      ]
    ],
    "snapshots": [], "maxSnapshots": 10,
    "handoff": [
      "requestId": "handoff-in-1", "direction": "incoming", "peerDeviceId": "dev_2", "peerDeviceName": "MacBook Air",
      "viaLabel": "noise", "sasCode": "482 917", "createdAt": 1000, "expiresAt": 9999, "status": "pending",
    ],
    "onlinePeers": [["hostId": "dev_2", "name": "MacBook Air", "platform": "darwin"]],
    "managePlanUrl": "https://example.com/account/",
    "issues": [
      ["domain": "skills", "itemId": "custom:s1", "title": "pdf-tools", "reason": "too_large"],
      ["domain": "commands-roles", "itemId": "role:r1", "title": "Reviewer", "reason": "quota"],
    ],
    "error": nil, "errorCode": nil,
  ]

  private func state(_ changes: JSONObject = [:]) throws -> HostConfigSyncState {
    try JSONValue.object(Self.sample.merging(changes: changes)).decode()
  }

  /// The first entry of a list, or the object, under `field` in the sample.
  private static func entry(_ field: String, _ changes: JSONObject = [:]) throws -> JSONObject {
    let value = if case .array(let list) = sample[field] { list.first } else { sample[field] }
    return try #require(value?.objectValue).merging(changes: changes)
  }

  // MARK: The computer's own types

  /// Their source. The path is resolved because a check may build the tests through links to them.
  private static func types() throws -> String {
    var repo = URL(fileURLWithPath: #filePath).resolvingSymlinksInPath()
    for _ in 1...7 { repo.deleteLastPathComponent() }
    return try String(contentsOf: repo.appending(path: "src/shared/config-sync.ts"), encoding: .utf8)
  }

  private static func declared(_ start: String, until end: String) throws -> Substring {
    let text = try types()
    let open = try #require(text.range(of: start), "\(start)").upperBound
    let close = try #require(text.range(of: end, range: open..<text.endIndex)).lowerBound
    return text[open..<close]
  }

  /// The fields of a type, each with whether every computer sends it.
  private static func fields(of type: String) throws -> [String: Bool] {
    let lines = try declared("export interface \(type) {\n", until: "\n}").split(separator: "\n")
    return Dictionary(
      uniqueKeysWithValues: lines.compactMap { $0.prefixMatch(of: #/  (\w+)(\??): /#) }
        .map { (String($0.1), $0.2.isEmpty) })
  }

  /// The texts that a type or a list of them allows.
  private static func choices(_ start: String) throws -> Set<String> {
    Set(try declared(start, until: "\n\n").matches(of: #/'([\w-]+)'/#).map { String($0.1) })
  }

  @Test func theSampleIsWhatAComputerSends() throws {
    let parts: [(type: String, sent: JSONObject)] = [
      ("ConfigSyncState", Self.sample), ("SyncOptionalDomains", try Self.entry("optionalDomains")),
      ("ConfigSyncBackendOption", try Self.entry("availableBackends")),
      ("PendingExecutableApproval", try Self.entry("pendingApprovals")),
      ("ConfigSyncConflictItem", try Self.entry("conflicts")),
      ("ConfigSyncKeyHandoffRequest", try Self.entry("handoff")),
      ("ConfigSyncOnlinePeer", try Self.entry("onlinePeers")), ("SyncIssue", try Self.entry("issues")),
    ]
    for (type, sent) in parts {
      let fields = try Self.fields(of: type)
      #expect(sent.keys.filter { fields[$0] == nil } == [], "\(type) has no such fields")
      #expect(fields.filter { $0.value && sent[$0.key] == nil }.keys.sorted() == [], "\(type) has these too")
    }
    let core = try Self.choices("export const CONFIG_SYNC_CORE_DOMAINS = [")
    #expect(try Set(Self.entry("coreDomains").keys) == core)
    // The page has a row for each.
    #expect(try Set(HostConfigSyncState.domainKeys) == core.union(Self.fields(of: "SyncOptionalDomains").keys))
    #expect(try Set(Self.standings.map(\.0)) == Self.choices("export type SyncStateKind ="))
  }

  @Test func readsAnOlderComputersStateWithoutTheListsThatCameLater() throws {
    let later = ["pendingApprovals", "conflicts", "handoff", "onlinePeers", "issues", "availableBackends"]
    let sent = Self.sample.filter { !later.contains($0.key) }
    let older = try JSONValue.object(sent).decode(as: HostConfigSyncState.self)
    #expect(older.standing == .synced)
    #expect(older.pendingAttentionCount == 0)
    #expect(older.shownIssues.isEmpty)
  }

  // MARK: Where sync stands

  private static let standings: [(String, HostSyncStanding)] = [
    ("idle", .synced), ("syncing", .syncing), ("account_confirm", .waiting), ("generation_mismatch", .waiting),
    ("locked", .waiting), ("pro_required", .notSynced), ("disabled", .off), ("error", .failed),
  ]

  @Test(arguments: HostSyncStateTests.standings)
  func readsEachSyncStatus(_ status: String, _ standing: HostSyncStanding) throws {
    #expect(try state(["status": .string(status)]).standing == standing)
  }

  @Test func anUnrecognizedStatusIsUnknownEvenAfterASuccessfulSync() throws {
    #expect(try state(["status": "a_status_from_a_later_version"]).standing == .unknown)
    let future = try state(["status": "a_status_from_a_later_version", "error": "internal_code"])
    #expect(future.standing == .unknown)
    #expect(future.detail == nil)
  }

  @Test func onlyAFinishedSyncReadsAsSynced() throws {
    #expect(try state(["lastSyncAt": nil]).standing == .notSynced)
    #expect(try state(["error": "No network"]).standing == .failed)
    for status in ["locked", "disabled"] {
      #expect(try state(["status": .string(status), "keyInitialized": false]).standing == .noKey, "\(status)")
    }
  }

  @Test func saysWhatToDoOnTheComputerInsteadOfItsInternalWords() async throws {
    // The status, the computer's own words with it, and what the page says.
    let cases: [(String, JSONValue, String?)] = [
      (
        "account_confirm", nil,
        "The content on this computer was synced with another account. Confirm on the computer whether to merge it."
      ),
      (
        "generation_mismatch", "Vault generation mismatch: local=3, remote=4",
        "The synced content in the cloud was reset. Confirm on the computer to go on syncing."
      ),
      (
        "locked", "The vault is encrypted with another key",
        "The cloud content has a new recovery code. Enter it on the computer."
      ),
      ("pro_required", "pro_required", "The current account plan does not include cloud sync."),
      ("error", "No network [network]", "see why on the Cloud sync page of the computer"),
      ("idle", "No network [network]", "see why on the Cloud sync page of the computer"),
      // The last failure, sent again while the computer retries and once sync is off.
      ("syncing", "No network", nil), ("disabled", "No network", nil),
    ]
    try await ShownLanguageTestGate.withLanguage("en") { () throws in
      for (status, error, words) in cases {
        #expect(try state(["status": .string(status), "error": error]).detail == words, "\(status)")
      }
      #expect(try state().detail == nil)
    }
  }

  // MARK: What syncs

  @Test func aKindOfContentTheComputerDidNotSendIsUnknown() async throws {
    let some = try state(["coreDomains": ["settings": true, "themes": false], "optionalDomains": ["routines": false]])
    #expect(some.isOn("settings") == true)
    #expect(some.isOn("themes") == false)
    #expect(some.isOn("routines") == false)
    #expect(some.isOn("memory") == nil)
    #expect(some.isOn("botPersonas") == nil)
    let missing = try state(["coreDomains": nil, "optionalDomains": nil])
    #expect(HostConfigSyncState.domainKeys.allSatisfy { missing.isOn($0) == nil })

    await ShownLanguageTestGate.withLanguage("en") {
      let keys = HostConfigSyncState.domainKeys + ["optional", "a_kind_from_a_later_version"]
      let names = keys.map(HostConfigSyncState.domainName)
      #expect(Set(names).count == keys.count)
      #expect(names.last == "Other content")
    }
  }

  @Test func whatWaitsForApprovalIsNamedInWords() async throws {
    func item(_ changes: JSONObject) throws -> HostSyncPendingApproval {
      try JSONValue.object(try Self.entry("pendingApprovals", changes)).decode()
    }
    let kinds = ["mcp_stdio": "MCP server", "plugin_code": "Plugin", "workflow": "Workflow"]
    #expect(try Set(kinds.keys) == Self.choices("export type PendingExecutableKind ="))
    try await ShownLanguageTestGate.withLanguage("en") { () throws in
      for (kind, words) in kinds { #expect(try item(["kind": .string(kind)]).shownKind == words) }
      #expect(try item(["kind": "a_kind_from_a_later_version"]).shownKind == "MCP servers")
      #expect(try item([:]).shownName == "postgres")
      #expect(try item(["summary": ""]).shownName == "No name")
    }
    #expect(try item([:]).fullCommandLine == "npx -y server-postgres")
  }

  @Test func aConflictIsNamedWithoutACodeOrAnId() async throws {
    func name(_ domain: String, _ itemId: String, _ title: String) throws -> String {
      let sent = try Self.entry(
        "conflicts", ["domain": .string(domain), "itemId": .string(itemId), "title": .string(title)])
      return try JSONValue.object(sent).decode(as: HostSyncConflict.self).shownName
    }
    try await ShownLanguageTestGate.withLanguage("en") { () throws in
      #expect(try state().conflicts.map(\.shownName) == ["Themes · No name"])
      #expect(try name("commands-roles", "command:deploy", "/deploy.md") == "Slash commands & roles · /deploy.md")
      #expect(try name("secrets", "provider-key:p1", "p1") == "Credentials vault (E2EE) · No name")
      // These always have a name, which may be the same as the id.
      #expect(try name("workflows", "review", "review") == "Workflows · review")
      #expect(try name("plugins", "notes", "notes") == "Plugins · notes")
    }
  }

  @Test func missingComputerAndStorageNamesHaveAPlaceholder() async throws {
    let peer = try Self.entry("onlinePeers", ["name": ""])
    let backend = try Self.entry("availableBackends", ["name": "  "])
    let unnamed = try state(["onlinePeers": [.object(peer)], "availableBackends": [.object(backend)]])
    let named = try state()
    await ShownLanguageTestGate.withLanguage("en") {
      #expect(unnamed.onlinePeers.first?.shownName == "No name")
      #expect(unnamed.availableBackends.first?.shownName == "No name")
      #expect(named.onlinePeers.first?.shownName == "MacBook Air")
      #expect(named.availableBackends.first?.shownName == "Home")
      #expect(named.conflicts.first?.shownRemoteDevice == "The other computer")
    }
  }

  // MARK: The key

  @Test func aKeyTransferSaysWhoAsksWhomAndWhereToConfirm() async throws {
    func handoff(_ changes: JSONObject = [:]) throws -> HostSyncKeyHandoffRequest {
      try #require(state(["handoff": .object(try Self.entry("handoff", changes))]).activeHandoff)
    }
    let asked = try handoff(["viaLabel": "direct"])
    let outgoing = try Self.entry("handoff", ["direction": "outgoing"])
    let receiving = try state(["status": "locked", "keyInitialized": false, "handoff": .object(outgoing)])
    #expect(receiving.standing == .noKey)
    let asks = try #require(receiving.activeHandoff)
    #expect(!asked.isOutgoing)
    #expect(asks.isOutgoing)
    try await ShownLanguageTestGate.withLanguage("en") {
      #expect(asked.request(on: "Mac Studio") == "MacBook Air asks Mac Studio for the sync key")
      #expect(asked.confirmation(on: "Mac Studio") == "Check that Mac Studio shows the same code, and confirm there.")
      #expect(asks.request(on: "Mac Studio") == "Mac Studio asks MacBook Air for the sync key")
      #expect(asks.confirmation(on: "Mac Studio") == "Check that MacBook Air shows the same code, and confirm there.")
      let unnamed = try handoff(["peerDeviceName": ""])
      #expect(unnamed.request(on: "Mac Studio") == "The other computer asks Mac Studio for the sync key")
      #expect(unnamed.shownPeer == "your other computer")
    }
    // How the key travels comes as a code. The app does not keep it, so no page can show it.
    #expect(try handoff(["viaLabel": "noise"]) == asked)
  }

  @Test func countsWhatWaitsForTheUser() throws {
    #expect(try state().pendingAttentionCount == 3)
    let decided = try Self.entry("pendingApprovals", ["status": "approved"])
    let done = try Self.entry("handoff", ["status": "completed"])
    #expect(
      try state(["pendingApprovals": [.object(decided)], "handoff": .object(done), "conflicts": []])
        .pendingAttentionCount == 0)
  }

  // MARK: What did not sync

  @Test func saysHowManyItemsDidNotSync() async throws {
    let one = JSONValue.object(try Self.entry("issues"))
    try await ShownLanguageTestGate.withLanguage("en") {
      #expect(try state().issuesTitle == "2 items did not sync")
      #expect(try state(["issues": [one]]).issuesTitle == "1 item did not sync")
      #expect(try state().issuesDetail == "Everything else keeps syncing.")
      let offline = try state(["status": "error", "error": "No network"])
      #expect(offline.issuesTitle != nil && offline.issuesDetail == nil)
    }
    // Once sync is off, the list says nothing about now.
    #expect(try state(["issues": []]).issuesTitle == nil)
    #expect(try state(["status": "disabled", "enabled": false]).issuesTitle == nil)
    #expect(try state(["status": "locked", "keyInitialized": false]).issuesTitle == nil)
  }

  @Test func eachReasonHasItsWordsAndNoItemIsNamedByAnId() async throws {
    func issue(_ domain: String, _ itemId: String, _ title: String, _ reason: String = "quota") -> HostSyncIssue {
      HostSyncIssue(domain: domain, itemId: itemId, title: title, reason: reason)
    }
    let reasons = try Self.choices("export type SyncIssueReason =").union(["a_reason_from_a_later_version"])
    let issues =
      reasons.map { issue("mcp", "server:s1", "github", $0) }
      + ["commands-roles", "workflows", "skills"].map { issue($0, "x:1", "x", "too_large") }
      + [issue("workflows", "", "", "read_failed")]
    await ShownLanguageTestGate.withLanguage("en") {
      let words = issues.map(\.shownReason)
      #expect(Set(words).count == issues.count)
      for (issue, words) in zip(issues, words) {
        #expect(!words.isEmpty && !words.contains(issue.reason), "\(issue.reason)")
      }

      #expect(issue("mcp", "server:s1", "github").shownName == "MCP servers · github")
      #expect(issue("mcp", "server:s1", "").shownName == "MCP servers")
      #expect(issue("commands-roles", "", "").shownName == "Slash commands & roles")
      #expect(issue("secrets", "provider-key:p1", "p1").shownName == "Credentials vault (E2EE)")
      #expect(issue("settings", "conflict-notice-0a1b", "conflict-notice").shownName == "Sync conflict notice")
    }
  }
}
