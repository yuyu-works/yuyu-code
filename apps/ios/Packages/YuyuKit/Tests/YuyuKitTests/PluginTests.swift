import Foundation
import Synchronization
import Testing

@testable import YuyuKit

// Kettu's plugins as the agent host shapes them (`src/shared/plugins.ts`, `plugin-refs.ts`,
// `thread.ts`) and the requests it validates, with a host before plugins answering as it does.

private final class PluginChannel: HostChannel {
  private let results: [String: JSONValue]
  private let unknown: Set<String>
  private let asked = Mutex<[(String, JSONValue)]>([])

  init(_ results: [String: JSONValue] = [:], unknown: Set<String> = []) {
    self.results = results
    self.unknown = unknown
  }

  var requests: [(method: String, params: JSONValue)] { asked.withLock { $0.map { ($0.0, $0.1) } } }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    asked.withLock { $0.append((method, params)) }
    if unknown.contains(method) {
      throw HostRequestError(code: "unknown_method", message: "Unknown method \"\(method)\"")
    }
    return results[method] ?? .null
  }

  func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }
}

private func j(_ value: JSONValue) -> JSONValue { value }

private let contents: JSONValue = [
  "name": "release-kit", "title": "Release kit", "description": "Notes, a checklist and a status bar",
  "version": "1.2.0", "author": "kettu-labs", "homepage": nil, "repository": "https://github.com/KettuAI/plugins",
  "license": "MIT", "titles": ["zh-CN": "发布工具包"], "descriptions": [:], "kettu": ">=0.3.0", "icon": nil,
  "skills": [["name": "changelog", "description": "Write the changelog", "path": "skills/changelog"]],
  "servers": [["name": "linear", "type": "streamable-http", "runs": "https://mcp.linear.app/mcp"]],
  "commands": [["name": "ship", "description": "Run the release checklist", "path": "sh.kettu/commands/ship.md"]],
  "roles": [
    ["name": "reviewer", "title": "Reviewer", "description": "Reads diffs", "path": "sh.kettu/roles/reviewer.md"]
  ],
  "workflows": [], "themes": [], "templates": [],
  "script": ["entry": "dist/plugin.js", "api": 1],
  "permissions": ["tools", "network:api.linear.app", "sessions.content", "prompt.attach"],
  "events": ["session.beforeSend"],
  "settings": [
    ["key": "team", "type": "string", "title": "Team key", "default": "ENG"],
    ["key": "token", "type": "secret", "title": "API token"],
    ["key": "notify", "type": "boolean", "title": "Notify", "default": true],
  ],
  "tools": [["name": "find_issue", "description": "Find a Linear issue", "inputSchema": ["type": "object"]]],
  "views": [["id": "board", "kind": "list", "title": ["en": "Board"], "pane": true]],
  "mentions": [["id": "issues", "title": ["en": "Issues"], "icon": "bug"]],
  "links": [["id": "issue", "patterns": ["https://linear.app/{team}/issue/{key}/**"], "icon": "link"]],
  "hooks": false, "warnings": [],
]

private func installed(extra: JSONObject = [:]) -> JSONValue {
  var object: JSONObject = [
    "id": "p0123456789ab", "source": ["kind": "kettu", "id": "abcdefghij"], "development": false, "enabled": true,
    "installedAt": 1_762_000_000_000, "updatedAt": 1_762_000_100_000, "revision": "1.2.0",
    "origin": "@kettu-labs/release-kit", "contents": contents,
    "kept": ["skills": ["plugin:p0123456789ab:changelog"], "servers": [], "workflows": []],
    "previous": ["version": "1.1.0", "revision": "1.1.0"], "held": nil, "updateError": nil,
  ]
  object.merge(extra) { _, new in new }
  return .object(object)
}

@Suite struct PluginDecoding {
  @Test func staleConfirmationCannotApplyAReplacement() throws {
    let shown: InstalledYuyuPlugin = try installed(extra: [
      "held": ["revision": "new", "script": false, "permissions": [], "foundAt": 1, "updateToken": "A"]
    ]).decode()
    var current = shown
    #expect(shown.matchesReviewedUpdate(current))
    current.held?.updateToken = "B"
    #expect(!shown.matchesReviewedUpdate(current))
    #expect(!shown.matchesReviewedUpdate(nil))
    current = shown
    current.held?.permissions = ["sessions.content"]
    #expect(!shown.matchesReviewedUpdate(current))
    current = shown
    current.revision = "reinstalled"
    #expect(!shown.matchesReviewedUpdate(current))
    current = shown
    current.updatedAt += 1
    #expect(!shown.matchesReviewedUpdate(current))
    current = shown
    current.enabled.toggle()
    #expect(!shown.matchesReviewedUpdate(current))
    current = shown
    current.origin = "another"
    #expect(!shown.matchesReviewedUpdate(current))
    var legacy = shown
    legacy.held?.updateToken = nil
    #expect(legacy.matchesReviewedUpdate(legacy))
    current = legacy
    current.held?.revision = "another"
    #expect(!legacy.matchesReviewedUpdate(current))
  }

  @Test func heldUpdateChecksPackageAndAccessConsent() throws {
    func held(_ fields: [String: Any]) throws -> PluginHeldUpdate {
      var raw: [String: Any] = ["revision": "new", "script": false, "foundAt": 1, "permissions": []]
      raw.merge(fields) { _, value in value }
      return try JSONDecoder().decode(PluginHeldUpdate.self, from: JSONSerialization.data(withJSONObject: raw))
    }
    #expect(try held(["updateToken": "package"]).requiresDesktopUpdate)
    #expect(try held(["updateToken": "package", "contents": ["version": "2"]]).requiresDesktopUpdate)
    #expect(try held(["contents": [:]]).requiresDesktopUpdate)
    #expect(try held(["native": true]).requiresDesktopUpdate)
    #expect(try held(["permissions": ["future.permission"]]).requiresDesktopUpdate)
    #expect(try held(["servers": [["name": "new"]]]).requiresDesktopUpdate)
    #expect(try held(["allows": [["kind": "new"]]]).requiresDesktopUpdate)
    #expect(try !held(["script": true]).requiresDesktopUpdate)
    #expect(try !held(["permissions": ["sessions.content"]]).requiresDesktopUpdate)
  }

  @Test func readsAnInstalledPluginWithItsSettingsAndState() throws {
    let plugin: InstalledYuyuPlugin = try installed(extra: [
      "values": ["team": "ENG", "notify": false], "secretsSet": ["token"], "scriptState": "idle",
    ]).decode()
    #expect(plugin.id == "p0123456789ab" && plugin.enabled && !plugin.development)
    #expect(plugin.source == .kettu(id: "abcdefghij"))
    #expect(plugin.contents.script == .init(entry: "dist/plugin.js", api: 1))
    #expect(plugin.contents.settings.map(\.type) == ["string", "secret", "boolean"])
    #expect(plugin.contents.settings[0].default == "ENG")
    #expect(plugin.setting("notify") == .bool(false) && plugin.setting("team") == .text("ENG"))
    #expect(plugin.setting("token") == nil)
    #expect(plugin.secretIsSet("token") && !plugin.secretIsSet("other"))
    #expect(plugin.scriptState == "idle")
    #expect(plugin.contents.shownTitle(locale: "zh-CN") == "发布工具包")
    #expect(plugin.contents.shownTitle(locale: "fr") == "Release kit")
    #expect(plugin.previous?.version == "1.1.0")
  }

  @Test func readsAPluginFromAHostThatSendsNoSettingsState() throws {
    // The fields a host adds later are missing from an earlier one's answer.
    var bare = contents.objectValue ?? [:]
    for key in ["views", "mentions", "links", "settings", "tools", "events", "warnings", "titles", "descriptions"] {
      bare[key] = nil
    }
    let plugin: InstalledYuyuPlugin = try installed(extra: ["contents": .object(bare)]).decode()
    #expect(plugin.values == nil && plugin.secretsSet == nil && plugin.scriptState == nil)
    #expect(plugin.contents.settings.isEmpty && plugin.contents.links.isEmpty && plugin.contents.views.isEmpty)
    #expect(!plugin.secretIsSet("token") && plugin.setting("team") == nil)
  }

  @Test func listsWhatAPackageHoldsAsTags() throws {
    let tags = try contents.decode(as: PluginContents.self).tags
    #expect(tags.map(\.kind) == [.skill, .server, .command, .role, .script])
    #expect(tags[1].name == "linear" && tags[0].name == nil)
    let adds: [MarketPublishEntry.Adds] = try j([
      ["label": "skills", "items": ["a", "b"]], ["label": "servers", "items": ["gh", "x"]],
      ["label": "script", "items": ["tools"]],
    ]).decode()
    let listed = PluginTag.of(adds: adds)
    #expect(listed.map(\.kind) == [.skill, .server, .script])
    #expect(listed[0].count == 2 && listed[1].name == nil)
    #expect(PluginTag.of(adds: nil).isEmpty)
  }

  @Test func ordersPermissionsByRiskAndReadsTheirParts() {
    let listed = PluginPermission.listed([
      "sessions.content", "network:*.linear.app", "tools", "prompt.attach", "future.thing",
    ])
    #expect(
      listed.map(\.raw) == ["network:*.linear.app", "tools", "prompt.attach", "sessions.content", "future.thing"])
    #expect(listed.map(\.risk) == [.normal, .normal, .caution, .high, .high])
    #expect(listed[0].kind == .network && listed[0].domain == "linear.app" && listed[0].subdomains)
    #expect(listed[4].kind == .other)
    #expect(PluginPermission("requests.answer").risk == .high && PluginPermission("sessions.start").risk == .high)
    #expect(PluginPermission("network:api.linear.app").subdomains == false)
    #expect(PluginPermission("network:api.linear.app").risk == .normal)
    #expect(PluginPermission("network:*").kind == .other && PluginPermission("network:*").risk == .high)
    #expect(PluginPermission("network:not-a-valid-host").risk == .high)
    #expect(PluginPermission("unknown.future.perm").risk == .high)

    // Full desktop permission table parity (`src/shared/plugin-permissions.ts` + `plugin-platform.ts`).
    for normal in [
      "sessions.summary", "tools", "system.notify", "system.open", "providers.read",
      "workspace.read", "usage.read", "remote.hosts", "yuyu.pages",
    ] {
      #expect(PluginPermission(normal).risk == .normal, "\(normal)")
    }
    for caution in [
      "prompt.attach", "requests.check", "git.read", "system.clipboard", "system.shortcuts",
      "background", "models.ask", "plugins.call", "projects.paths", "projects.add", "artifacts",
      "yuyu.files.pick", "yuyu.library", "yuyu.media.export",
    ] {
      #expect(PluginPermission(caution).risk == .caution, "\(caution)")
    }
    for high in [
      "sessions.content", "sessions.start", "sessions.control", "prompt.rewrite", "requests.answer",
      "requests.decide", "files.read", "files.write", "files.anywhere", "process.run", "native",
      "terminal", "git.write", "network:*", "network.custom", "network.listen", "providers.register",
      "agents.register", "extensions.register", "memory", "automation", "bots.bridge", "bots.manage",
      "settings.write", "browser.control", "devices.control", "computer.control", "ssh",
      "remote.stream", "remote.forward", "kettu.connector", "desktop.control",
      "yuyu.profiles.use", "yuyu.jobs.submit", "yuyu.sessions.attach",
    ] {
      #expect(PluginPermission(high).risk == .high, "\(high)")
    }
  }

  @Test func readsAPlanAndAHeldUpdate() throws {
    let plan: PluginPlan = try j([
      "token": "11111111-2222-3333-4444-555555555555", "source": ["kind": "github", "url": "https://github.com/a/b"],
      "contents": contents, "replaces": "p0123456789ab", "blocked": "A skill named changelog is kept already.",
    ]).decode()
    #expect(plan.source == .github(url: "https://github.com/a/b") && plan.blocked != nil)
    let held: PluginHeldUpdate = try j([
      "version": "2.0.0", "revision": "2.0.0", "script": true, "permissions": ["sessions.content"],
      "declared": ["tools", "sessions.content"], "foundAt": 1_762_000_200_000,
    ]).decode()
    #expect(held.unchanged == ["tools"])
    let older: PluginHeldUpdate = try j([
      "version": nil, "revision": "abc", "script": false, "permissions": ["tools"], "foundAt": 1,
    ]).decode()
    #expect(older.declared == nil && older.unchanged.isEmpty)
  }

  @Test func encodesSourcesAsTheHostValidatesThem() throws {
    #expect(
      try JSONValue(encoding: PluginSource.github(url: "https://github.com/a/b")) == [
        "kind": "github", "url": "https://github.com/a/b",
      ])
    #expect(try JSONValue(encoding: PluginSource.kettu(id: "abcdefghij")) == ["kind": "kettu", "id": "abcdefghij"])
  }

  @Test func readsMentionAndLinkAnswers() throws {
    let found: PluginMentionResult = try j([
      "ok": true, "items": [["id": "ENG-41", "title": "Fix the login loop", "end": "Open"]], "truncated": true,
    ]).decode()
    guard case .found(let items, let truncated) = found else { Issue.record("not found"); return }
    #expect(items.map(\.id) == ["ENG-41"] && truncated)
    let failed: PluginMentionResult = try j(["ok": false, "error": ["code": "timeout"]]).decode()
    #expect(failed == .failed(PluginViewError(code: "timeout", detail: nil)))
    let card: PluginLinkResult = try j([
      "ok": true,
      "card": [
        "label": "ENG-41", "title": "Fix the login loop", "badges": [["text": "Open", "tone": "success"]],
        "fields": [["label": "Owner", "value": "Mira"]],
      ],
    ]).decode()
    guard case .card(let linked) = card else { Issue.record("no card"); return }
    #expect(
      linked.label == "ENG-41" && linked.badges?.first?.tone == "success" && linked.fields?.first?.value == "Mira")
  }

  @Test func namesWhatAMentionIsWrittenAs() {
    func word(_ id: String, _ title: String, _ word: String? = nil) -> String {
      PluginMention.word(for: PluginMentionItem(id: id, title: title, word: word))
    }
    #expect(word("ENG-41", "Fix the login loop") == "ENG-41")
    #expect(word("x y", "Fix the login loop", "login") == "login")
    #expect(word("two words", "Fix the login loop") == "Fix-the-login-loop")
    #expect(word("???", "!!!") == "item")
    #expect(word(String(repeating: "a", count: 41), "Short title") == "Short-title")
  }

  @Test func namesAPluginsToolAsWords() {
    let name = PluginToolName("release_tools__find_issue")
    #expect(name?.plugin == "Release tools" && name?.tool == "Find issue")
    #expect(PluginToolName("create_artifact") == nil)
    #expect(PluginToolName("Release__find") == nil)
    #expect(PluginToolName("release__1find") == nil)
    #expect(PluginToolName(String(repeating: "a", count: 25) + "__find") == nil)
  }

  @Test func picksTheChoiceARoleSuggests() throws {
    let model: ConfigOption = try j([
      "id": "model", "name": "Model", "category": "model", "type": "select", "value": "opus-4-8",
      "choices": [["value": "opus-4-8", "name": "Opus 4.8"], ["value": "sonnet-5-5", "name": "Sonnet 5.5"]],
    ]).decode()
    #expect(RoleSuggests.choice("sonnet-5-5", in: model) == "sonnet-5-5")
    #expect(RoleSuggests.choice("opus 4.8", in: model) == "opus-4-8")
    #expect(RoleSuggests.choice("Sonnet", in: model) == "sonnet-5-5")
    #expect(RoleSuggests.choice("gpt-5.5", in: model) == nil)
    #expect(RoleSuggests.choice("  ", in: model) == nil && RoleSuggests.choice(nil, in: model) == nil)
    #expect(RoleSuggests.choice("opus", in: nil) == nil)
  }

  @Test func readsASettingsDefault() throws {
    let plugin: InstalledYuyuPlugin = try installed().decode()
    let defaults = plugin.contents.settings.map(\.defaultValue)
    #expect(defaults == [.text("ENG"), nil, .bool(true)])
  }

  @Test func matchesLinksAgainstPatterns() throws {
    let pattern = try #require(PluginLinkPattern("https://linear.app/{team}/issue/{key}/**"))
    let hit = pattern.match(URL(string: "https://linear.app/eng/issue/ENG-41/fix-the-login-loop")!)
    #expect(hit == ["team": "eng", "key": "ENG-41"])
    #expect(pattern.match(URL(string: "https://linear.app/eng/issue/ENG-41")!) == ["team": "eng", "key": "ENG-41"])
    #expect(pattern.match(URL(string: "https://linear.app/eng/project/ENG-41")!) == nil)
    #expect(pattern.match(URL(string: "http://linear.app/eng/issue/ENG-41")!) == nil)
    #expect(pattern.match(URL(string: "https://evil.example/eng/issue/ENG-41")!) == nil)
    let wildcard = try #require(PluginLinkPattern("https://*.example.com/docs/*"))
    #expect(wildcard.match(URL(string: "https://a.example.com/docs/x")!) == [:])
    #expect(wildcard.match(URL(string: "https://example.com/docs/x")!) == nil)
    #expect(PluginLinkPattern("http://a.com/x") == nil && PluginLinkPattern("https://a.com/x?q=1") == nil)
    #expect(PluginLinkPattern("https://a.com/**/x") == nil && PluginLinkPattern("https://a.com/{a}/{a}") == nil)
    let decl = PluginLinkDecl(
      id: "issue", patterns: ["not a pattern", "https://linear.app/{team}/issue/{key}"], icon: nil)
    #expect(decl.matches(URL(string: "https://linear.app/eng/issue/ENG-1")!))
  }

  @Test func readsBotChannelsNoticeChannelsToolAgentsAndPluginStates() throws {
    var v2Contents = contents.objectValue ?? [:]
    v2Contents["category"] = "connectors"
    v2Contents["tags"] = ["im", "bots"]
    v2Contents["runtimeTier"] = "tier2"
    v2Contents["actions"] = [
      ["id": "search-issues", "title": ["en": "Search issues", "zh-CN": "搜索任务"], "icon": "search"]
    ]
    v2Contents["channels"] = [
      ["id": "feishu-dm", "title": ["en": "Feishu DM", "zh-CN": "飞书私信"], "icon": "message"]
    ]
    v2Contents["botChannels"] = [
      [
        "id": "feishu",
        "title": ["en": "Feishu", "zh-CN": "飞书"],
        "shortLabel": "FS",
        "description": ["en": "Connect Feishu bots", "zh-CN": "接入飞书机器人"],
        "capabilities": ["direct": true, "group": true, "pairing": true],
      ]
    ]
    v2Contents["settings"] = [
      ["key": "appId", "type": "string", "title": "App ID", "required": true],
      ["key": "appSecret", "type": "secret", "title": "App Secret", "required": true],
    ]
    let needsSetup: InstalledYuyuPlugin = try installed(extra: [
      "contents": .object(v2Contents),
      "values": ["appId": "cli_123"],
      "secretsSet": [],
      "channelKinds": ["feishu-dm": ["turnEnded", "permission"]],
      "toolAgents": ["claude-code"],
      "skipped": [["name": "changelog", "from": "kettu"]],
      "status": "Connecting",
    ]).decode()
    #expect(needsSetup.resolvedCategory == "connectors" && needsSetup.resolvedRuntimeTier == "tier2")
    #expect(needsSetup.declaredBotChannels.count == 1)
    #expect(needsSetup.declaredBotChannels.first?.shownTitle(locale: "zh-CN") == "飞书")
    #expect(needsSetup.declaredBotChannels.first?.shortLabel == "FS")
    #expect(needsSetup.declaredBotChannels.first?.capabilities?.direct == true)
    #expect(needsSetup.contents.channels.first?.shownTitle(locale: "zh-CN") == "飞书私信")
    #expect(needsSetup.contents.actions.first?.shownTitle(locale: "zh-CN") == "搜索任务")
    #expect(needsSetup.channelKinds?["feishu-dm"] == ["turnEnded", "permission"])
    #expect(needsSetup.toolAgents == .some(["claude-code"]))
    #expect(needsSetup.skipped?.first?.name == "changelog")
    #expect(needsSetup.missingRequiredSettings.map(\.key) == ["appSecret"])
    #expect(needsSetup.state == .needsSetup)

    let ready: InstalledYuyuPlugin = try installed(extra: [
      "contents": .object(v2Contents),
      "values": ["appId": "cli_123"],
      "secretsSet": ["appSecret"],
    ]).decode()
    #expect(ready.state == .ready)

    let failed: InstalledYuyuPlugin = try installed(extra: [
      "contents": .object(v2Contents),
      "values": ["appId": "cli_123"],
      "secretsSet": ["appSecret"],
      "scriptState": "crashed",
    ]).decode()
    #expect(failed.state == .error)

    let off: InstalledYuyuPlugin = try installed(extra: ["enabled": false]).decode()
    #expect(off.state == .off)

    #expect(PluginPermission("bots.bridge").kind == .botsBridge && PluginPermission("bots.bridge").risk == .high)
    #expect(
      PluginPermission("network.custom").kind == .networkCustom && PluginPermission("network.custom").risk == .high)
    #expect(
      PluginPermission("kettu.connector").kind == .kettuConnector && PluginPermission("kettu.connector").risk == .high)
  }

  @Test func readsMemoryBackendDeclarationAndActiveMemoryLayers() throws {
    var withMemory = contents.objectValue ?? [:]
    withMemory["memoryBackend"] = [
      "id": "mem0",
      "title": ["en": "Mem0 Cloud", "zh-CN": "Mem0 云记忆"],
      "description": ["en": "Hosted semantic memory", "zh-CN": "托管语义记忆"],
      "layers": ["global", "bot"],
      "capabilities": [
        "semanticSearch": true, "write": true, "update": true, "delete": true, "sessionContext": true,
      ],
    ]
    let plugin: InstalledYuyuPlugin = try installed(extra: [
      "contents": .object(withMemory),
      "activeMemoryLayers": ["global", "bot"],
    ]).decode()
    let backend = try #require(plugin.contents.memoryBackend)
    #expect(backend.id == "mem0")
    #expect(backend.shownTitle(locale: "zh-CN") == "Mem0 云记忆")
    #expect(backend.shownTitle(locale: "en") == "Mem0 Cloud")
    #expect(backend.shownDescription(locale: "zh-CN") == "托管语义记忆")
    #expect(backend.layers == [.global, .bot])
    #expect(backend.capabilities.semanticSearch && backend.capabilities.write)
    #expect(plugin.activeMemoryLayers == [.global, .bot])

    let legacy: InstalledYuyuPlugin = try installed().decode()
    #expect(legacy.contents.memoryBackend == nil)
    #expect(legacy.activeMemoryLayers == nil)
  }

  @Test func countsOnlyInstalledUpdatesInUpdateAll() throws {
    let before: InstalledYuyuPlugin = try installed().decode()

    let heldAfter: InstalledYuyuPlugin = try installed(extra: [
      "held": [
        "version": "1.3.0", "revision": "1.3.0", "script": false,
        "permissions": ["sessions.content"], "foundAt": 1,
      ]
    ]).decode()
    let heldOutcome = MarketUpdateOutcome.forPluginUpdate(before: before, after: heldAfter)
    #expect(heldOutcome == .needsConfirmation)
    #expect(MarketUpdateOutcome.updatedCount([heldOutcome]) == 0)

    let failedAfter: InstalledYuyuPlugin = try installed(extra: ["updateError": "network timeout"]).decode()
    let failedOutcome = MarketUpdateOutcome.forPluginUpdate(before: before, after: failedAfter)
    #expect(failedOutcome == .failed)
    #expect(MarketUpdateOutcome.updatedCount([failedOutcome]) == 0)
    #expect(MarketUpdateOutcome.updatedCount([.failed]) == 0)

    let unchangedAfter: InstalledYuyuPlugin = try installed().decode()
    let noUpdateOutcome = MarketUpdateOutcome.forPluginUpdate(before: before, after: unchangedAfter)
    #expect(noUpdateOutcome == .noUpdate)
    #expect(MarketUpdateOutcome.updatedCount([noUpdateOutcome]) == 0)
    #expect(MarketUpdateOutcome.forPluginUpdate(before: before, after: nil) == .noUpdate)
    #expect(MarketUpdateOutcome.forSkillUpdate(beforeVersion: "1.0.0", afterVersion: "1.0.0") == .noUpdate)

    var newerContents = contents.objectValue ?? [:]
    newerContents["version"] = "1.3.0"
    let updatedAfter: InstalledYuyuPlugin = try installed(extra: [
      "revision": "1.3.0", "contents": .object(newerContents),
    ]).decode()
    let updatedOutcome = MarketUpdateOutcome.forPluginUpdate(before: before, after: updatedAfter)
    #expect(updatedOutcome == .updated)
    #expect(MarketUpdateOutcome.updatedCount([updatedOutcome]) == 1)
    #expect(MarketUpdateOutcome.forSkillUpdate(beforeVersion: "1.0.0", afterVersion: "1.1.0") == .updated)

    #expect(MarketUpdateOutcome.updatedCount([updatedOutcome, heldOutcome]) == 1)
  }

  @Test func summarizesUpdateAllBatchOutcomesAcrossAllSevenStates() {
    let updatedOnly = MarketUpdateOutcome.batchSummary([.updated, .updated, .noUpdate])
    #expect(updatedOnly == MarketUpdateBatchSummary(updated: 2, needsConfirmation: 0, failed: 0))
    #expect(updatedOnly?.ok == true)

    let confirmOnly = MarketUpdateOutcome.batchSummary([.needsConfirmation, .noUpdate])
    #expect(confirmOnly == MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 0))
    #expect(confirmOnly?.ok == true)

    let failedOnly = MarketUpdateOutcome.batchSummary([.failed, .noUpdate])
    #expect(failedOnly == MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 1))
    #expect(failedOnly?.ok == false)

    let updatedAndConfirm = MarketUpdateOutcome.batchSummary([.updated, .needsConfirmation, .noUpdate])
    #expect(updatedAndConfirm == MarketUpdateBatchSummary(updated: 1, needsConfirmation: 1, failed: 0))
    #expect(updatedAndConfirm?.ok == true)

    let updatedAndFailed = MarketUpdateOutcome.batchSummary([.updated, .failed, .noUpdate])
    #expect(updatedAndFailed == MarketUpdateBatchSummary(updated: 1, needsConfirmation: 0, failed: 1))
    #expect(updatedAndFailed?.ok == false)

    let confirmAndFailed = MarketUpdateOutcome.batchSummary([.needsConfirmation, .failed, .noUpdate])
    #expect(confirmAndFailed == MarketUpdateBatchSummary(updated: 0, needsConfirmation: 1, failed: 1))
    #expect(confirmAndFailed?.ok == false)

    let allThree = MarketUpdateOutcome.batchSummary([.updated, .updated, .needsConfirmation, .failed, .noUpdate])
    #expect(allThree == MarketUpdateBatchSummary(updated: 2, needsConfirmation: 1, failed: 1))
    #expect(allThree?.ok == false)

    #expect(MarketUpdateOutcome.batchSummary([.noUpdate, .noUpdate]) == nil)
    #expect(MarketUpdateOutcome.batchSummary([]) == nil)
  }

  @Test func classifiesWorkflowAndThemeUpdateOutcomes() throws {
    let sampleWorkflow: JSONValue = [
      "format": 1,
      "name": "Ship",
      "description": "Ship a release.",
      "sendBackLimit": 2,
      "steps": [
        [
          "id": "build", "name": "Build", "prompt": "Build it.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]], "youReview": false,
          "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    func workflowEntry(
      version: String,
      approval: String,
      enabled: Bool = true,
      pending: JSONValue? = nil
    ) throws -> WorkflowEntry {
      var obj: JSONObject = [
        "id": "ship",
        "source": "community",
        "workflow": sampleWorkflow,
        "name": "Ship",
        "problems": [],
        "approval": .string(approval),
        "hash": .string("hash-\(version)"),
        "origin": [
          "kind": "community", "listingId": "wf1", "version": .string(version), "handle": "pub", "slug": "ship",
        ],
        "pins": [:],
        "enabled": .bool(enabled),
      ]
      if let pending { obj["pending"] = pending }
      return try JSONValue.object(obj).decode(as: WorkflowEntry.self)
    }

    let upgradedUsable = try workflowEntry(version: "1.1.0", approval: "approved")
    #expect(MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: upgradedUsable) == .updated)

    let waitingApproval = try workflowEntry(version: "1.1.0", approval: "pending")
    #expect(
      MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: waitingApproval) == .needsConfirmation)

    let stagedOnApproved = try workflowEntry(
      version: "1.0.0",
      approval: "approved",
      pending: ["hash": "hash-1.1.0", "version": "1.1.0", "at": 100])
    #expect(
      MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: stagedOnApproved) == .needsConfirmation)

    // Cross-version snapshot: approved elsewhere to 1.1.0 and now staging 1.2.0 must still need confirmation.
    let crossVersionStaged = try workflowEntry(
      version: "1.1.0",
      approval: "approved",
      pending: ["hash": "hash-1.2.0", "version": "1.2.0", "at": 200])
    #expect(
      MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: crossVersionStaged) == .needsConfirmation)

    let unchangedApproved = try workflowEntry(version: "1.0.0", approval: "approved")
    #expect(MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: unchangedApproved) == .noUpdate)

    // A disabled workflow that genuinely updated to an approved version counts as updated.
    let disabledUpgrade = try workflowEntry(version: "1.1.0", approval: "approved", enabled: false)
    #expect(MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: disabledUpgrade) == .updated)

    let changedUpgrade = try workflowEntry(version: "1.1.0", approval: "changed")
    #expect(MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: changedUpgrade) == .needsConfirmation)

    #expect(MarketUpdateOutcome.forThemeUpdate(status: "installed") == .updated)
    #expect(MarketUpdateOutcome.forThemeUpdate(status: "conflict") == .needsConfirmation)
    #expect(MarketUpdateOutcome.forThemeUpdate(status: "failed") == .failed)
  }

  @Test func decodesAvailableUpdatePresentAbsentAndMalformed() throws {
    let present: InstalledYuyuPlugin = try installed(extra: [
      "availableUpdate": [
        "version": "1.3.0", "revision": "1.3.0", "sends": ["chat.send"], "foundAt": 1_762_000_200_000,
      ]
    ]).decode()
    #expect(
      present.availableUpdate
        == PluginAvailableUpdate(
          version: "1.3.0", revision: "1.3.0", sends: ["chat.send"], foundAt: 1_762_000_200_000))

    let absent: InstalledYuyuPlugin = try installed().decode()
    #expect(absent.availableUpdate == nil)

    let explicitNull: InstalledYuyuPlugin = try installed(extra: ["availableUpdate": .null]).decode()
    #expect(explicitNull.availableUpdate == nil)

    let malformedValues: [JSONValue] = [
      .string("1.3.0"),
      .int(42),
      .object([:]),
      .object(["revision": ""]),
      .object(["revision": 123]),
      .object(["revision": "1.3.0", "foundAt": "not-a-number"]),
      .object(["revision": "1.3.0", "sends": "bad"]),
    ]
    for bad in malformedValues {
      let decoded: InstalledYuyuPlugin = try installed(extra: ["availableUpdate": bad]).decode()
      #expect(decoded.availableUpdate == nil)
    }
  }

  @Test func pendingUpdateSelectionExcludesMcpAndStagedWorkflowsAndPlansHostThemesOnce() throws {
    let pluginReady: InstalledYuyuPlugin = try installed().decode()
    let pluginHeld: InstalledYuyuPlugin = try installed(extra: [
      "id": "p_held",
      "source": ["kind": "kettu", "id": "bbbbbbbbbb"],
      "held": ["version": "2.0.0", "revision": "2.0.0", "script": false, "permissions": [], "foundAt": 1],
    ]).decode()

    let server: MarketServer = try j([
      "id": "kettu:cccccccccc",
      "name": "linear",
      "title": "Linear MCP",
      "source": "kettu",
      "version": "1.0.0",
      "spec": ["type": "http", "url": "https://mcp.linear.app/mcp"],
      "agents": "all",
      "on": true,
    ]).decode()

    let skill: MarketSkill = try j([
      "id": "kettu:dddddddddd",
      "name": "release-notes",
      "description": "Write release notes",
      "source": "kettu",
      "origin": "kettu:dddddddddd",
      "version": "1.0.0",
      "agents": "all",
      "on": true,
    ]).decode()

    let sampleWorkflow: JSONValue = [
      "format": 1, "name": "Ship", "description": "Ship.", "sendBackLimit": 2,
      "steps": [
        [
          "id": "build", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]], "youReview": false,
          "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    let readyWorkflow: WorkflowEntry = try j([
      "id": "wf-ready", "source": "community", "workflow": sampleWorkflow, "name": "Ship Ready",
      "problems": [], "approval": "approved", "hash": "h1",
      "origin": [
        "kind": "community", "listingId": "eeeeeeeeee", "version": "1.0.0", "handle": "pub", "slug": "ship",
      ],
      "pins": [:], "enabled": true,
    ]).decode()
    let stagedWorkflow: WorkflowEntry = try j([
      "id": "wf-staged", "source": "community", "workflow": sampleWorkflow, "name": "Ship Staged",
      "problems": [], "approval": "approved", "hash": "h1",
      "origin": [
        "kind": "community", "listingId": "ffffffffff", "version": "1.0.0", "handle": "pub", "slug": "staged",
      ],
      "pins": [:], "enabled": true,
      "pending": ["hash": "h2", "version": "1.1.0", "at": 100],
    ]).decode()

    let standings: [String: CommunityStanding] = [
      "abcdefghij": .listed(current: "1.3.0", versions: ["1.2.0", "1.3.0"], unlisted: false),
      "bbbbbbbbbb": .listed(current: "2.0.0", versions: ["1.2.0", "2.0.0"], unlisted: false),
      "cccccccccc": .listed(current: "1.5.0", versions: ["1.0.0", "1.5.0"], unlisted: false),
      "dddddddddd": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
      "eeeeeeeeee": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
      "ffffffffff": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
    ]

    let selection = MarketPendingUpdates.selection(
      plugins: [pluginReady, pluginHeld],
      skills: [skill],
      workflows: [readyWorkflow, stagedWorkflow],
      standings: standings)
    #expect(selection.pluginIds == [pluginReady.id])
    #expect(selection.skillIds == [skill.id])
    #expect(selection.workflowIds == [readyWorkflow.id])

    let names = MarketPendingUpdates.names(
      plugins: [pluginReady, pluginHeld],
      skills: [skill],
      servers: [server],
      workflows: [readyWorkflow, stagedWorkflow],
      standings: standings)
    #expect(names == ["Release kit", "release-notes", "Ship Ready"])
    #expect(!names.contains("Linear MCP"))
    #expect(!names.contains("Ship Staged"))

    #expect(!MarketPendingUpdates.workflowNeedsAttention(readyWorkflow))
    #expect(MarketPendingUpdates.workflowNeedsAttention(stagedWorkflow))

    let hostA = MarketPendingUpdates.Selection(pluginIds: ["p1"], themeIds: ["theme-1"])
    let hostB = MarketPendingUpdates.Selection(skillIds: ["s1"], themeIds: ["theme-1"])
    let hostC = MarketPendingUpdates.Selection(themeIds: ["theme-1"])
    let plan = MarketPendingUpdates.planHosts([
      (hostId: "host-a", selection: hostA),
      (hostId: "host-b", selection: hostB),
      (hostId: "host-c", selection: hostC),
    ])
    #expect(plan.count == 2)
    #expect(plan[0].hostId == "host-a" && plan[0].includeThemes)
    #expect(plan[1].hostId == "host-b" && !plan[1].includeThemes)
  }

  @Test func plansEachComputerAndEachSharedThemeOnce() {
    let first = MarketPendingUpdates.Selection(skillIds: ["one"], themeIds: ["shared"])
    let second = MarketPendingUpdates.Selection(pluginIds: ["one"], themeIds: ["shared", "other"])
    let plan = MarketPendingUpdates.planHosts([
      (hostId: "a", selection: first), (hostId: "a", selection: first), (hostId: "b", selection: second),
    ])
    #expect(plan.map(\.hostId) == ["a", "b"])
    #expect(plan.map(\.includeThemes) == [true, true])
  }

  @Test func workflowUpdatesNeverSendApproveAndUnapprovedStaysNeedsConfirmation() throws {
    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    func readSource(_ relative: String) throws -> String {
      try String(contentsOf: iosRoot.appendingPathComponent(relative), encoding: .utf8)
    }

    let communityModel = try readSource("YuyuCode/Marketplace/MarketCommunityModel.swift")
    #expect(communityModel.contains("let shouldApprove = approve && !update"))
    #expect(communityModel.contains("host.client.addCommunityWorkflow(listingId, approve: shouldApprove ? true : nil)"))

    for path in [
      "YuyuCode/Marketplace/MarketplaceModel.swift",
      "YuyuCode/Marketplace/MarketCommunity.swift",
      "YuyuCode/Marketplace/MarketDiscover.swift",
    ] {
      let src = try readSource(path)
      #expect(!src.contains("update: true, approve: true"), "Unexpected approve: true on update in \(path)")
    }

    let sampleWorkflow: JSONValue = [
      "format": 1, "name": "Ship", "description": "Ship.", "sendBackLimit": 2,
      "steps": [
        [
          "id": "build", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]], "youReview": false,
          "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    let unapprovedUpdated: WorkflowEntry = try j([
      "id": "wf-pending", "source": "community", "workflow": sampleWorkflow, "name": "Ship",
      "problems": [], "approval": "pending", "hash": "hash-1.1.0",
      "origin": [
        "kind": "community", "listingId": "wf1", "version": "1.1.0", "handle": "pub", "slug": "ship",
      ],
      "pins": [:], "enabled": true,
    ]).decode()
    let outcome = MarketUpdateOutcome.forWorkflowUpdate(beforeVersion: "1.0.0", after: unapprovedUpdated)
    #expect(outcome == .needsConfirmation)
    #expect(MarketUpdateOutcome.updatedCount([outcome]) == 0)
  }

  @Test func decodesWorkflowPendingPresentAbsentAndMalformed() throws {
    let sampleWorkflow: JSONValue = [
      "format": 1, "name": "Ship", "description": "Ship.", "sendBackLimit": 2,
      "steps": [
        [
          "id": "build", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]], "youReview": false,
          "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    func decodeEntry(pending: JSONValue?) throws -> WorkflowEntry {
      var obj: JSONObject = [
        "id": "ship", "source": "community", "workflow": sampleWorkflow, "name": "Ship",
        "problems": [], "approval": "approved", "hash": "h1", "pins": [:], "enabled": true,
      ]
      if let pending { obj["pending"] = pending }
      return try JSONValue.object(obj).decode(as: WorkflowEntry.self)
    }

    let present = try decodeEntry(pending: ["hash": "h2", "version": "1.2.0", "at": 200])
    #expect(present.pending == WorkflowEntry.PendingVersion(hash: "h2", version: "1.2.0", at: 200))

    let absent = try decodeEntry(pending: nil)
    #expect(absent.pending == nil)

    let explicitNull = try decodeEntry(pending: .null)
    #expect(explicitNull.pending == nil)

    let malformed: [JSONValue] = [
      .string("h2"),
      .int(1),
      .object([:]),
      .object(["hash": ""]),
      .object(["hash": 123]),
      .object(["hash": "h2", "version": 42]),
      .object(["hash": "h2", "at": "not-a-number"]),
    ]
    for bad in malformed {
      let decoded = try decodeEntry(pending: bad)
      #expect(decoded.id == "ship")
      #expect(decoded.pending == nil)
    }
  }

  @Test func countsRemainingUpdatesAsFailedWhenStandingsDisappearMidBatch() throws {
    let listed: [String: CommunityStanding] = [
      "aaaaaaaaaa": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
      "bbbbbbbbbb": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
      "cccccccccc": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
    ]

    // Three queued updates: first runs and succeeds, then standings clear (disconnect/account switch).
    var standings: [String: CommunityStanding]? = listed
    let items = [("aaaaaaaaaa", "1.0.0"), ("bbbbbbbbbb", "1.0.0"), ("cccccccccc", "1.0.0")]
    var outcomes: [MarketUpdateOutcome] = []
    for (listingId, version) in items {
      switch MarketPendingUpdates.batchDecision(
        standings: standings, listingId: listingId, installedVersion: version)
      {
      case .run:
        outcomes.append(.updated)
        standings = nil
      case .skip:
        break
      case .fail:
        outcomes.append(.failed)
      }
    }
    let summary = MarketUpdateOutcome.batchSummary(outcomes)
    #expect(summary == MarketUpdateBatchSummary(updated: 1, needsConfirmation: 0, failed: 2))
    #expect(summary?.ok == false)

    // Pre-start disconnect: all 3 fail instead of producing an empty silent summary.
    let preStartOutcomes: [MarketUpdateOutcome] = items.map { listingId, version in
      MarketPendingUpdates.batchDecision(standings: nil, listingId: listingId, installedVersion: version) == .fail
        ? .failed : .noUpdate
    }
    #expect(
      MarketUpdateOutcome.batchSummary(preStartOutcomes)
        == MarketUpdateBatchSummary(updated: 0, needsConfirmation: 0, failed: 3))

    // Readable standings with no newer version still skip cleanly without failing.
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "aaaaaaaaaa", installedVersion: "1.1.0")
        == .skip)

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let modelSrc = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketplaceModel.swift"), encoding: .utf8)
    #expect(modelSrc.contains("MarketPendingUpdates.batchDecision("))
    #expect(modelSrc.contains("case .fail:"))
  }

  @Test func stagedWorkflowVersionSuppressesSameVersionUpdateAndStillOffersNewerAcrossHosts() throws {
    let sampleWorkflow: JSONValue = [
      "format": 1, "name": "Ship", "description": "Ship.", "sendBackLimit": 2,
      "steps": [
        [
          "id": "build", "name": "Build", "prompt": "Build.", "by": "agent", "handIn": "note",
          "outcomes": [["name": "Done", "to": [], "end": "done", "limit": nil]], "youReview": false,
          "hint": nil, "reviewOf": [], "tools": ["mcp": [], "skills": []],
        ]
      ],
    ]
    func entry(version: String, pendingVersion: String?) throws -> WorkflowEntry {
      var obj: JSONObject = [
        "id": "wf-ship", "source": "community", "workflow": sampleWorkflow, "name": "Ship",
        "problems": [], "approval": "approved", "hash": .string("h-\(version)"),
        "origin": [
          "kind": "community", "listingId": "eeeeeeeeee", "version": .string(version), "handle": "pub", "slug": "ship",
        ],
        "pins": [:], "enabled": true,
      ]
      if let pendingVersion {
        obj["pending"] = ["hash": .string("h-\(pendingVersion)"), "version": .string(pendingVersion), "at": 200]
      }
      return try JSONValue.object(obj).decode(as: WorkflowEntry.self)
    }

    let hostAStaged2 = try entry(version: "1.0.0", pendingVersion: "2.0.0")
    let hostBOn1 = try entry(version: "1.0.0", pendingVersion: nil)
    let olderStaged = try entry(version: "2.0.0", pendingVersion: "1.5.0")

    #expect(hostAStaged2.settledCommunityVersion == "2.0.0")
    #expect(hostBOn1.settledCommunityVersion == "1.0.0")
    #expect(olderStaged.settledCommunityVersion == "2.0.0")

    let standing2 = CommunityStanding.listed(current: "2.0.0", versions: ["1.0.0", "2.0.0"], unlisted: false)
    #expect(standing2.update(from: hostAStaged2.settledCommunityVersion) == nil)
    #expect(standing2.update(from: hostBOn1.settledCommunityVersion) == "2.0.0")

    // Two hosts: Host A already staged 2.0.0, Host B is still on 1.0.0 -> only Host B receives the update.
    let hosts: [(id: String, workflow: WorkflowEntry)] = [("host-a", hostAStaged2), ("host-b", hostBOn1)]
    let targets = hosts.filter { standing2.update(from: $0.workflow.settledCommunityVersion) != nil }.map(\.id)
    #expect(targets == ["host-b"])

    // When 2.1.0 is published later, even the host holding staged 2.0.0 is offered 2.1.0.
    let standing21 = CommunityStanding.listed(
      current: "2.1.0", versions: ["1.0.0", "2.0.0", "2.1.0"], unlisted: false)
    #expect(standing21.update(from: hostAStaged2.settledCommunityVersion) == "2.1.0")

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let communityModel = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketCommunityModel.swift"), encoding: .utf8)
    #expect(communityModel.contains("listingWorkflow(listingId)?.settledCommunityVersion"))
    let workflowPage = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/WorkflowPage.swift"), encoding: .utf8)
    #expect(workflowPage.contains("settledCommunityVersion"))
    let communityPage = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketCommunity.swift"), encoding: .utf8)
    #expect(communityPage.contains(#"model.communityUpdate(listing.id, kind: "workflow")"#))
  }

  @Test func batchDecisionFailsOnMissingOrUnknownStandingAndAccountSwitchStopsBatch() throws {
    let listed: [String: CommunityStanding] = [
      "aaaaaaaaaa": .listed(current: "1.1.0", versions: ["1.0.0", "1.1.0"], unlisted: false),
      "bbbbbbbbbb": .unknown("lookup failed"),
      "cccccccccc": .takenDown,
    ]

    #expect(
      MarketPendingUpdates.batchDecision(standings: nil, listingId: "aaaaaaaaaa", installedVersion: "1.0.0") == .fail)
    #expect(
      MarketPendingUpdates.batchDecision(standings: [:], listingId: "aaaaaaaaaa", installedVersion: "1.0.0") == .fail)
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "dddddddddd", installedVersion: "1.0.0")
        == .fail)
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "bbbbbbbbbb", installedVersion: "1.0.0")
        == .fail)
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "aaaaaaaaaa", installedVersion: "1.0.0") == .run)
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "aaaaaaaaaa", installedVersion: "1.1.0")
        == .skip)
    #expect(
      MarketPendingUpdates.batchDecision(standings: listed, listingId: "cccccccccc", installedVersion: "1.0.0")
        == .skip)

    // Account revision changes after item 1 even while fresh valid standings exist: stop and fail remaining 2.
    let selection = MarketPendingUpdates.Selection(
      pluginIds: ["p1"], workflowIds: ["wf1"], themeIds: ["theme1"])
    let items = selection.orderedItems
    let startRevision = 1
    var currentRevision = 1
    var outcomes: [MarketUpdateOutcome] = []
    var executed: [MarketPendingUpdates.BatchItem] = []
    for (index, item) in items.enumerated() {
      if currentRevision != startRevision {
        outcomes.append(contentsOf: repeatElement(.failed, count: items.count - index))
        break
      }
      executed.append(item)
      outcomes.append(.updated)
      currentRevision += 1
    }
    #expect(executed == [.plugin("p1")])
    #expect(
      MarketUpdateOutcome.batchSummary(outcomes)
        == MarketUpdateBatchSummary(updated: 1, needsConfirmation: 0, failed: 2))

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let fleetSrc = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketFleet.swift"), encoding: .utf8)
    #expect(fleetSrc.contains("expectedAccountRevision:"))
    let modelSrc = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketplaceModel.swift"), encoding: .utf8)
    #expect(modelSrc.contains("if accountRevision != startRevision"))
    #expect(modelSrc.contains("repeatElement(.failed, count: items.count - index)"))
  }
}

@Suite struct PluginThreadShapes {
  @Test func readsAMessageThatStartedWithACommand() throws {
    let entry = ThreadEntry(json: [
      "kind": "user", "id": "u1",
      "content": [
        [
          "type": "text", "text": "/ship the 1.2 train",
          "command": [
            "name": "ship",
            "origin": ["kind": "plugin", "id": "p0123456789ab", "name": "release-kit", "title": "Release kit"],
            "sent": "Run the release checklist for the 1.2 train.",
          ],
        ],
        [
          "type": "ref",
          "ref": [
            "kind": "plugin", "pluginId": "p0123456789ab", "source": "issues", "item": "ENG-41", "word": "ENG-41",
            "name": "Fix the login loop",
          ],
        ],
      ],
      "attached": [
        [
          "pluginId": "p0123456789ab", "plugin": "Release kit",
          "items": [["title": "ENG-41", "text": "Body of the issue"], ["text": "", "failed": "timeout"]],
        ]
      ],
    ])
    guard case .user(let user) = entry else { Issue.record("not a user entry"); return }
    #expect(user.content.plainText == "/ship the 1.2 train")
    let run = try #require(user.content.commandRun)
    #expect(run.name == "ship" && run.sent.hasPrefix("Run the release") && run.origin.qualifier == "release-kit")
    #expect(
      user.content.contains { if case .ref(.plugin(let mention)) = $0 { mention.word == "ENG-41" } else { false } })
    let attached = try #require(user.attached?.first)
    #expect(attached.added.map(\.title) == ["ENG-41"] && attached.missed.first?.failed == "timeout")
  }

  @Test func readsAMessageFromAHostBeforePlugins() throws {
    let entry = ThreadEntry(json: ["kind": "user", "id": "u2", "content": [["type": "text", "text": "hello"]]])
    guard case .user(let user) = entry else { Issue.record("not a user entry"); return }
    #expect(user.content == [.text("hello")] && user.attached == nil && user.content.commandRun == nil)
    // A command part a host sends without a readable run is still the words the user typed.
    let odd = ThreadEntry(json: [
      "kind": "user", "id": "u3", "content": [["type": "text", "text": "/x", "command": ["name": 4]]],
    ])
    guard case .user(let plain) = odd else { Issue.record("not a user entry"); return }
    #expect(plain.content == [.text("/x")])
  }

  @Test func readsAPluginsDenial() {
    let entry = ThreadEntry(json: [
      "kind": "plugin_denial", "id": "d1", "pluginId": "p0123456789ab", "plugin": "Release kit",
      "request": "git push --force", "reason": "Force pushes need you", "after": "a1",
    ])
    guard case .pluginDenial(let denial) = entry else { Issue.record("not a denial"); return }
    #expect(denial.plugin == "Release kit" && denial.request == "git push --force" && denial.after == "a1")
    // One without what it needs is a card that says it is only shown on the host.
    #expect(ThreadEntry(json: ["kind": "plugin_denial", "id": "d2"]) == .unsupported(id: "d2", kind: "plugin_denial"))
  }

  @Test func roundTripsAPluginMention() throws {
    let ref = ContentRef.plugin(
      PluginMentionRef(pluginId: "p0123456789ab", source: "issues", item: "ENG-41", word: "ENG-41", name: "Fix"))
    let json = try JSONValue(encoding: UserContent.ref(ref))
    #expect(json["ref"]?["kind"] == "plugin" && json["ref"]?["pluginId"] == "p0123456789ab")
    #expect(try json.decode(as: UserContent.self) == .ref(ref))
  }

  @Test func listsKettusCommandsBesideTheAgentsAndNamesAClash() throws {
    let commands: [YuyuCommand] = try j([
      [
        "name": "ship", "description": "Run the checklist", "inputHint": "<version>",
        "origin": ["kind": "plugin", "id": "p0123456789ab", "name": "release-kit", "title": "Release kit"],
      ],
      ["name": "review", "description": "Mine", "origin": ["kind": "user"]],
      [
        "name": "ship", "description": "Another",
        "origin": ["kind": "plugin", "id": "p1123456789ab", "name": "other", "title": "Other"],
      ],
    ]).decode()
    let agent = [
      SlashCommand(name: "review", description: "The agent's"), SlashCommand(name: "init", description: "Set up"),
    ]
    let merged = agent.merged(withKettu: commands)
    #expect(merged.map(\.name) == ["release-kit:ship", "user:review", "other:ship", "review", "init"])
    #expect(
      merged[1].source == .user
        && merged[0].source == .plugin(id: "p0123456789ab", name: "release-kit", title: "Release kit"))
    #expect(merged[3].source == nil && merged[0].inputHint == "<version>")
    #expect([SlashCommand]().merged(withKettu: [commands[0]]).map(\.name) == ["ship"])
    let sourced: SlashCommand = try j(["name": "btw", "description": "Ask beside", "source": ["kind": "kettu"]])
      .decode()
    #expect(sourced.source == .kettu)
  }

  @Test func readsRolesAndTheirSuggestions() throws {
    let roles: [YuyuRole] = try j([
      [
        "ref": "release-kit:reviewer", "title": "Reviewer", "description": "Reads diffs",
        "suggests": ["agent": "codex", "model": "gpt-5.5", "effort": "high"],
        "origin": ["kind": "plugin", "id": "p0123456789ab", "name": "release-kit", "title": "Release kit"],
      ],
      ["ref": "scribe", "title": "Scribe", "description": "", "suggests": [:], "origin": ["kind": "user"]],
    ]).decode()
    #expect(roles[0].suggests == RoleSuggests(agent: "codex", model: "gpt-5.5", effort: "high"))
    #expect(roles[1].suggests.agent == nil && roles[1].origin == .user && roles[0].id == "release-kit:reviewer")
  }
}

@Suite struct PluginRequests {
  @Test func sendsTheParamsTheHostValidates() async throws {
    let channel = PluginChannel([
      "plugins.list": ["plugins": [installed()]],
      "plugins.inspect": [
        "token": "11111111-2222-3333-4444-555555555555", "source": ["kind": "kettu", "id": "abcdefghij"],
        "contents": contents, "replaces": nil, "blocked": nil,
      ],
      "plugins.install": installed(),
      "plugins.setEnabled": installed(extra: ["enabled": false]),
      "plugins.setSetting": installed(),
      "plugins.setSecret": installed(extra: ["secretsSet": ["token"]]),
      "plugins.checkUpdates": ["plugins": [installed()]],
      "plugins.refs": ["plugins": []],
      "plugins.mentionSearch": ["ok": true, "items": []],
      "commands.list": ["commands": []],
      "roles.list": ["roles": []],
    ])
    let client = HostClient(channel: channel)
    #expect(try await client.plugins().map(\.id) == ["p0123456789ab"])
    let plan = try await client.inspectPlugin(.kettu(id: "abcdefghij"))
    _ = try await client.installPlugin(token: plan.token)
    try await client.discardPlugin(token: plan.token)
    try await client.uninstallPlugin(id: "p0123456789ab")
    #expect(try await client.setPluginEnabled(id: "p0123456789ab", enabled: false).enabled == false)
    _ = try await client.setPluginSetting(id: "p0123456789ab", key: "notify", value: .bool(true))
    _ = try await client.setPluginSecret(id: "p0123456789ab", key: "token", value: "lin_api_x")
    _ = try await client.setPluginSecret(id: "p0123456789ab", key: "token", value: nil)
    _ = try await client.checkPluginUpdates()
    _ = try await client.checkPluginUpdates(id: "p0123456789ab")
    _ = try await client.pluginRefs()
    _ = try await client.searchMentions(pluginId: "p0123456789ab", source: "issues", query: "login")
    _ = try await client.kettuCommands()
    _ = try await client.kettuRoles()
    let asked = channel.requests
    #expect(
      asked.map(\.method) == [
        "plugins.list", "plugins.inspect", "plugins.install", "plugins.discard", "plugins.uninstall",
        "plugins.setEnabled", "plugins.setSetting", "plugins.setSecret", "plugins.setSecret", "plugins.checkUpdates",
        "plugins.checkUpdates", "plugins.refs", "plugins.mentionSearch", "commands.list", "roles.list",
      ])
    #expect(asked[1].params == ["source": ["kind": "kettu", "id": "abcdefghij"]])
    #expect(asked[1].params["platform"] == nil && asked[1].params["shown"] == nil)
    #expect(asked[2].params == ["token": "11111111-2222-3333-4444-555555555555"])
    #expect(asked[5].params == ["pluginId": "p0123456789ab", "enabled": false])
    #expect(asked[6].params == ["pluginId": "p0123456789ab", "key": "notify", "value": true])
    #expect(asked[7].params == ["pluginId": "p0123456789ab", "key": "token", "value": "lin_api_x"])
    #expect(asked[8].params == ["pluginId": "p0123456789ab", "key": "token", "value": nil])
    #expect(asked[9].params == [:] && asked[10].params == ["pluginId": "p0123456789ab"])
    #expect(asked[12].params == ["pluginId": "p0123456789ab", "source": "issues", "query": "login"])
  }

  @Test func applyPluginUpdateDoesNotDeclarePlatformOrAccessAndInstallDisplaysBlockedReason() async throws {
    let channel = PluginChannel(["plugins.applyUpdate": installed()])
    let client = HostClient(channel: channel)
    _ = try await client.applyPluginUpdate(id: "p0123456789ab")
    let req = try #require(channel.requests.first)
    #expect(req.method == "plugins.applyUpdate")
    #expect(req.params == ["pluginId": "p0123456789ab"])
    #expect(req.params["platform"] == nil && req.params["shown"] == nil)
    _ = try await client.applyPluginUpdate(id: "p0123456789ab", updateToken: "reviewed")
    let reviewed = try #require(channel.requests.last)
    #expect(reviewed.params == ["pluginId": "p0123456789ab", "updateToken": "reviewed"])

    let iosRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let installSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/PluginInstall.swift"), encoding: .utf8)
    #expect(installSource.contains("if let blocked = plan.blocked"))
    #expect(installSource.contains(".disabled(plan.blocked != nil)"))
    #expect(installSource.contains("Banner(tone: .bad, icon: .alert)"))
    #expect(installSource.contains("VisibleText.marked(blocked)"))

    let partsSource = try String(
      contentsOf: iosRoot.appendingPathComponent("YuyuCode/Marketplace/PluginParts.swift"), encoding: .utf8)
    #expect(partsSource.contains("Pill(Text(\"High risk\"), tone: .bad)"))
  }

  @Test func sendsChannelKindsToolAgentsAndReloadRequests() async throws {
    let channel = PluginChannel([
      "plugins.setChannelKinds": installed(extra: ["channelKinds": ["feishu-dm": ["turnEnded"]]]),
      "plugins.setToolAgents": installed(extra: ["toolAgents": ["claude-code"]]),
      "plugins.reload": installed(),
    ])
    let client = HostClient(channel: channel)
    let updatedChannel = try await client.setPluginChannelKinds(
      id: "p0123456789ab", channel: "feishu-dm", kinds: [PluginNoticeKind.turnEnded.rawValue])
    #expect(updatedChannel.channelKinds?["feishu-dm"] == ["turnEnded"])
    let updatedAgents = try await client.setPluginToolAgents(id: "p0123456789ab", agents: .some(["claude-code"]))
    #expect(updatedAgents.toolAgents == .some(["claude-code"]))
    _ = try await client.reloadPlugin(id: "p0123456789ab")
    let asked = channel.requests
    #expect(asked.map(\.method) == ["plugins.setChannelKinds", "plugins.setToolAgents", "plugins.reload"])
    #expect(asked[0].params == ["pluginId": "p0123456789ab", "channel": "feishu-dm", "kinds": ["turnEnded"]])
    #expect(asked[1].params == ["pluginId": "p0123456789ab", "agents": ["claude-code"]])
    #expect(asked[2].params == ["pluginId": "p0123456789ab"])
  }

  @Test func saysSoWhenTheHostIsBeforePlugins() async throws {
    let channel = PluginChannel(unknown: ["plugins.list", "plugins.inspect", "commands.list", "plugins.discard"])
    let client = HostClient(channel: channel)
    for call in [
      { _ = try await client.plugins() },
      { _ = try await client.inspectPlugin(.github(url: "https://github.com/a/b")) },
      { _ = try await client.kettuCommands() }, { try await client.discardPlugin(token: "t") },
    ] as [() async throws -> Void] {
      do {
        try await call()
        Issue.record("an unknown method went through")
      } catch let error as HostRequestError {
        #expect(error.unknownMethod && error.message == PluginsUnavailable.message && !error.message.isEmpty)
      }
    }
  }

  @Test func startsASessionAsARole() async throws {
    let channel = PluginChannel([
      "sessions.create": ["id": "s1", "agentId": "claude-code", "title": nil, "status": "idle"]
    ])
    _ = try? await HostClient(channel: channel).createSession(
      agentId: "claude-code", projectPath: "/p", prompt: nil, role: "release-kit:reviewer")
    let params = try #require(channel.requests.first?.params)
    #expect(params["role"] == "release-kit:reviewer" && params["agentId"] == "claude-code")
    _ = try? await HostClient(channel: channel).createSession(agentId: "claude-code", projectPath: "/p", prompt: nil)
    #expect(channel.requests.last?.params["role"] == nil)
  }

  @Test func readsAgentsOwnPlugins() throws {
    let own: AgentOwnPlugins = try j([
      "plugins": [
        [
          "id": "code-review@claude-plugins-official", "harness": "claude-code", "agentId": "claude-code",
          "version": nil, "scope": "user", "enabled": true, "projectPath": nil,
        ]
      ],
      "errors": [["agentId": "codex", "message": "not signed in"]],
    ]).decode()
    #expect(own.plugins.first?.name == "code-review" && own.errors.first?.agentId == "codex")
  }

  @Test func decodesLocalizedPluginSettingsInSplitAndInlineObjectForms() throws {
    // 1. Split format emitted by agent-host (`title` + `titles`, `description` + `descriptions`).
    let splitSetting: PluginSetting = try j([
      "key": "mode",
      "type": "select",
      "title": "Sync mode",
      "titles": ["en": "Sync mode", "zh-CN": "同步模式"],
      "description": "How often to sync",
      "descriptions": ["en": "How often to sync", "zh-CN": "同步频率"],
      "options": [
        ["value": "auto", "title": "Automatic", "titles": ["en": "Automatic", "zh-CN": "自动"]],
        ["value": "manual", "title": "Manual", "titles": ["en": "Manual", "zh-CN": "手动"]],
      ],
    ]).decode()
    #expect(splitSetting.shownTitle(locale: "zh-Hans-CN") == "同步模式")
    #expect(splitSetting.shownTitle(locale: "en-US") == "Sync mode")
    #expect(splitSetting.shownDescription(locale: "zh-CN") == "同步频率")
    #expect(splitSetting.options?.first?.shownTitle(locale: "zh-Hans") == "自动")

    // 2. Inline localized map format (`title: Record<string, string>`, `description: Record<string, string>`).
    let inlineSetting: PluginSetting = try j([
      "key": "channel",
      "type": "select",
      "title": ["en": "Delivery channel", "zh-CN": "投递渠道"],
      "description": ["en": "Select where alerts go", "zh-CN": "选择提醒去向"],
      "options": [
        ["value": "dm", "title": ["en": "Direct message", "zh-CN": "私聊"]],
        ["value": "group", "title": ["en": "Group chat", "zh-CN": "群聊"]],
      ],
    ]).decode()
    #expect(inlineSetting.title == "Delivery channel")
    #expect(inlineSetting.shownTitle(locale: "zh-CN") == "投递渠道")
    #expect(inlineSetting.shownTitle(locale: "en") == "Delivery channel")
    #expect(inlineSetting.shownDescription(locale: "zh-Hans-CN") == "选择提醒去向")
    #expect(inlineSetting.shownDescription(locale: "en-US") == "Select where alerts go")
    #expect(inlineSetting.options?[0].shownTitle(locale: "zh-CN") == "私聊")
    #expect(inlineSetting.options?[1].shownTitle(locale: "en-US") == "Group chat")
  }
}
