import Foundation
import Testing

@testable import YuyuKit

private struct ToolNameSamples: Decodable, Sendable {
  struct Own: Decodable, Sendable {
    let title: String
    let tools: [String]
  }

  struct List: Decodable, Sendable {
    let title: String
    let tools: [String]
    let keeps: [String]?
  }

  struct Other: Decodable, Sendable {
    let title: String
    let keeps: [String]
  }

  struct Grant: Decodable, Sendable {
    let server: String
    let tool: String
    let shows: [String]?
    let keeps: [String]?
  }

  struct Template: Decodable, Sendable {
    let key: String
    let params: JSONObject
    let shows: [String]?
    let keeps: [String]?
  }

  struct KindSample: Decodable, Sendable {
    let kind: String
    let title: String
    let rawInput: String?
    let shows: [String]?
    let keeps: [String]?
  }

  struct BodySample: Decodable, Sendable {
    let body: String
    let shows: [String]?
    let keeps: [String]?
  }

  struct ContextSample: Decodable, Sendable {
    let name: String
    let server: String?
    let shows: [String]?
    let keeps: [String]?
  }

  let own: [Own]
  let lists: [List]
  let others: [Other]
  let grants: [Grant]
  let templates: [Template]
  let kinds: [KindSample]
  let bodies: [BodySample]
  let context: [ContextSample]
  let builtinSkills: [String]
  let flatOthers: [String]
}

@Suite(.serialized) struct ToolNameSamplesTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
  private static let repoRoot = iosRoot.deletingLastPathComponent().deletingLastPathComponent()

  private static func loadSamples() throws -> ToolNameSamples {
    let url = repoRoot.appendingPathComponent("src/shared/yuyu/tool-name-samples.json")
    let data = try Data(contentsOf: url)
    return try JSONDecoder().decode(ToolNameSamples.self, from: data)
  }

  private static func containsKettu(_ text: String) -> Bool {
    text.lowercased().contains("kettu")
  }

  private static func containsBrand(_ text: String) -> Bool {
    text.contains(YuyuBrand.name) || text.contains(YuyuBrand.chineseName)
  }

  private func toolEntry(
    title: String,
    toolKind: String = "other",
    rawInput: String? = nil,
    titleTemplate: HostMessage? = nil
  ) throws -> ToolEntry {
    var json: JSONObject = [
      "id": "t:1",
      "title": .string(title),
      "toolKind": .string(toolKind),
      "status": "pending",
      "content": [],
      "locations": [],
    ]
    if let rawInput {
      json["rawInput"] = .string(rawInput)
    }
    if let titleTemplate {
      json["titleTemplate"] = .object([
        "key": .string(titleTemplate.key),
        "params": .object(titleTemplate.params),
      ])
    }
    return try JSONValue.object(json).decode()
  }

  private func botRequest(waitingTitle: String, template: HostMessage? = nil) throws -> BotRequest {
    var json: JSONObject = [
      "id": "w:1",
      "botId": "b:1",
      "status": "waiting_user",
      "waitingTitle": .string(waitingTitle),
    ]
    if let template {
      json["waitingTitleTemplate"] = .object([
        "key": .string(template.key),
        "params": .object(template.params),
      ])
    }
    return try JSONValue.object(json).decode()
  }

  private func push(_ fields: JSONObject) throws -> PushContent {
    var json: JSONObject = [
      "v": 1,
      "host": .string(Relay.hostId(publicKey: Data("tool-name-samples".utf8))),
      "hostName": "Studio",
      "at": 1_762_560_000_000,
      "tag": "t",
    ]
    for (key, value) in fields { json[key] = value }
    return try #require(PushContent(json: .object(json)))
  }

  @Test(arguments: ["en", "zh-Hans"])
  func ownSamplesShowAppNameAndTools(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.own.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.own {
        let entry = try toolEntry(title: sample.title)
        let jsonExecuteEntry = try toolEntry(title: sample.title, toolKind: "execute", rawInput: #"{"tab":1}"#)
        let work = BotWorkRequestEntry(id: "w:1", workSessionId: "s:1", toolTitle: sample.title)
        let request = try botRequest(waitingTitle: sample.title)
        let outputs = [
          YuyuBrand.toolTitle(sample.title),
          entry.displayTitle,
          jsonExecuteEntry.stepTarget(),
          entry.semanticSubject,
          SessionActivity.displayTitle(sample.title),
          work.shownToolTitle,
          try #require(request.shownWaitingTitle),
        ]
        for output in outputs {
          #expect(!Self.containsKettu(output), "Leaked kettu for \(sample.title) in \(language): \(output)")
          #expect(output.contains(YuyuBrand.shownName), "Missing brand for \(sample.title) in \(language): \(output)")
          for tool in sample.tools {
            #expect(output.contains(tool), "Missing tool \(tool) for \(sample.title) in \(language): \(output)")
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func listSamplesBrandBuiltinToolsAndKeepOthers(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.lists.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.lists {
        let entry = try toolEntry(title: sample.title)
        let jsonExecuteEntry = try toolEntry(title: sample.title, toolKind: "execute", rawInput: #"{"tab":1}"#)
        let outputs = [
          YuyuBrand.toolTitle(sample.title),
          entry.displayTitle,
          jsonExecuteEntry.stepTarget(),
          entry.semanticSubject,
          SessionActivity.displayTitle(sample.title),
        ]
        for output in outputs {
          #expect(!Self.containsKettu(output), "Leaked kettu for \(sample.title) in \(language): \(output)")
          #expect(output.contains(YuyuBrand.shownName), "Missing brand for \(sample.title) in \(language): \(output)")
          for tool in sample.tools {
            #expect(output.contains(tool), "Missing tool \(tool) for \(sample.title) in \(language): \(output)")
          }
          for kept in sample.keeps ?? [] {
            #expect(output.contains(kept), "Missing kept \(kept) for \(sample.title) in \(language): \(output)")
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func otherSamplesStayUnbranded(language: String) async throws {
    let samples = try Self.loadSamples()
    let titles = samples.others.map(\.title)
    #expect(titles.contains("mcp__kettu_notes__add"))
    #expect(titles.contains("mcp__kettu_notes__list_sessions"))
    try await ShownLanguageTestGate.withLanguage(language) {
      for title in titles + ["mcp__kettu_tidy__sort"] where title.hasPrefix("mcp__") {
        let call = try #require(YuyuBrand.parseMcpCalls(title, strict: true)?.first)
        #expect(YuyuBrand.joinedToolName(title) == nil)
        #expect(YuyuBrand.unlistedJoinedTool(in: title) == nil)
        #expect(YuyuBrand.toolTitle(title) == title)
        #expect(SessionActivity.displayTitle(title) == "\(call.server): \(call.tool)")
      }
      for sample in samples.others {
        let entry = try toolEntry(title: sample.title)
        let searchEntry = try toolEntry(title: sample.title, toolKind: "search")
        let outputs = [
          YuyuBrand.toolTitle(sample.title),
          entry.displayTitle,
          searchEntry.stepTarget(),
          entry.semanticSubject,
          SessionActivity.displayTitle(sample.title),
        ]
        for output in outputs {
          #expect(!Self.containsBrand(output), "Unexpected brand for \(sample.title) in \(language): \(output)")
          for kept in sample.keeps {
            #expect(output.contains(kept), "Missing kept \(kept) for \(sample.title) in \(language): \(output)")
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func joinedToolTitlesUseTheSharedList(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.flatOthers.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      let lead = language == "zh-Hans" ? "想使用 " : "Wants to use "
      let plugins = ["kettu_tidy__sort", "mcp_kettu_tidy__sort"]
      for title in samples.flatOthers + plugins + ["  kettu_notes_add  "] {
        let entry = try toolEntry(title: title)
        let activity = SessionActivity(entryId: "a", toolKind: .other, title: title, startedAt: 0)
        let context = ContextList.Item(name: title, detail: nil, tokens: "~1")
        #expect(YuyuBrand.toolTitle(title) == title)
        #expect(entry.displayTitle == title)
        #expect(entry.approvalTitle == title)
        #expect(activity.displayText(builtinName: { _ in "Localized" }) == title)
        #expect(YuyuBrand.unlistedJoinedTool(in: title) != nil)
        #expect(YuyuBrand.permissionBody(lead + title) == lead + title)
        #expect(context.displayRow(listName: "MCP tools").name == title)
      }
      for title in plugins {
        let joined = try #require(YuyuBrand.joinedToolName(title))
        let plugin = try #require(PluginToolName(joined))
        #expect(plugin.plugin == "Tidy" && plugin.tool == "Sort")
      }
      for title in ["mcp_kettu_ list_sessions", "mcp__kettu_\tlist_sessions", "mcp_kettu_ notes_add"] {
        #expect(YuyuBrand.toolTitle(title) == title)
        #expect(SessionActivity.displayTitle(title) == title)
        #expect(YuyuBrand.permissionBody(lead + title) == lead + title)
      }
      for prefix in ["kettu_", "mcp_kettu_", "mcp__kettu_"] {
        let title = prefix + "list_sessions"
        let expected = YuyuBrand.builtinToolTitle("list_sessions")
        #expect(YuyuBrand.toolTitle(title) == expected)
        #expect(SessionActivity.displayTitle(title) == expected)
        #expect(YuyuBrand.permissionBody(lead + title) == lead + expected)
        let context = ContextList.Item(name: prefix + "notes_add", detail: "kettu", tokens: "~1")
        #expect(context.displayRow(listName: "MCP tools").name == YuyuBrand.builtinToolTitle("notes_add"))
      }
      for prefix in ["kettu: ", "kettu：", "mcp__kettu__", "kettu.", "kettu/"] {
        let title = prefix + "notes_add"
        let expected = YuyuBrand.builtinToolTitle("notes_add")
        #expect(YuyuBrand.toolTitle(title) == expected)
        #expect(SessionActivity.displayTitle(title) == expected)
      }
      let parsed = try #require(YuyuBrand.parseMcpCalls("kettu_notes_add")?.first)
      #expect(parsed.server == "kettu" && parsed.tool == "notes_add")
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func notificationsMeasureTheFullApprovalLine(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let chinese = language == "zh-Hans"
      let lead = chinese ? "想使用 " : "Wants to use "
      let columns = AskedSubject.lineLength - (chinese ? 7 : lead.count) - "kettu_".count
      for (name, fits) in [("kettu_notes_add", true), ("kettu_" + String(repeating: "a", count: columns), false)] {
        let raw = lead + name
        #expect(AskedSubject.fitsLine(raw))
        #expect(PushNotice.allowsRemoteQuickApproval(raw) == fits)
        var fields: JSONObject = [
          "kind": "permission", "sessionId": "s", "requestId": "r", "title": "Notes", "body": .string(raw),
          "actions": ["allow": ["optionId": "once", "label": "Allow once"]],
        ]
        let plain = try push(fields)
        #expect(plain.allowsQuickApproval(showing: plain.shownText.body) == fits)
        fields["bodyTemplate"] = ["key": "attention.wantsToUse", "params": ["tool": .string(name)]]
        fields["parts"] = ["kind": "use", "tool": .string(name)]
        let content = try push(fields)
        #expect(content.body == raw && content.shownText.body == raw)
        let shown = try #require(PushPresentation(content))
        #expect(shown.body == raw)
        #expect(shown.notice.allow == (fits ? "once" : nil))
        fields["parts"] = ["kind": "use", "tool": "kettu_list_sessions"]
        let other = try push(fields)
        #expect(!other.allowsQuickApproval(showing: other.shownText.body))
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func grantSamplesBrandOnlyBuiltinServer(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.grants.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.grants {
        let grant = BotGrant.mcpTool(server: sample.server, tool: sample.tool, grantedAt: nil)
        let splitServer = BotGrantDisplay.mcpServerName(sample.server)
        let splitTool = BotGrantDisplay.mcpToolLabel(server: sample.server, tool: sample.tool)
        let outputs = [
          BotGrantDisplay.mcpToolName(server: sample.server, tool: sample.tool),
          grant.displayName,
          "\(splitServer) · \(splitTool)",
        ]
        if sample.server == "kettu" {
          #expect(splitServer == YuyuBrand.shownName)
          #expect(!Self.containsKettu(splitTool))
          for output in outputs {
            #expect(!Self.containsKettu(output), "Leaked kettu for grant \(sample.server)/\(sample.tool): \(output)")
            #expect(output.contains(YuyuBrand.shownName))
            for shown in sample.shows ?? [] {
              #expect(output.contains(shown), "Missing \(shown) for grant \(sample.server)/\(sample.tool): \(output)")
            }
          }
        } else {
          #expect(splitServer == sample.server)
          #expect(splitTool == sample.tool)
          for output in outputs {
            #expect(!Self.containsBrand(output), "Unexpected brand for grant \(sample.server)/\(sample.tool): \(output)")
            for kept in sample.keeps ?? [] {
              #expect(output.contains(kept), "Missing kept \(kept) for grant \(sample.server)/\(sample.tool): \(output)")
            }
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func templateSamplesBrandOnlyBuiltinServerWithoutMutatingParams(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.templates.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.templates {
        let message = HostMessage(sample.key, sample.params)
        let rendered = try #require(message.text)
        #expect(message.params == sample.params)

        var outputs = [rendered]
        if sample.key == "codex.approval.mcpToolTitle" {
          let entry = try toolEntry(title: "raw", titleTemplate: message)
          var work = BotWorkRequestEntry(id: "w:1", workSessionId: "s:1", toolTitle: "raw")
          work.toolTitleTemplate = message
          let request = try botRequest(waitingTitle: "raw", template: message)
          outputs.append(contentsOf: [
            entry.displayTitle,
            entry.semanticSubject,
            work.shownToolTitle,
            try #require(request.shownWaitingTitle),
          ])
          if sample.params["server"]?.stringValue == "kettu", let rawTool = sample.params["tool"]?.stringValue {
            #expect(entry.approvalTitle == YuyuBrand.builtinToolTitle(rawTool))
          }
        } else if sample.key == "permission.allowBotMcpDescription" {
          var option = PendingPermission.Option(
            id: kettuAllowBotMcpOptionId, name: "Always allow for this Bot", kind: .allowAlways)
          option.descriptionTemplate = message
          outputs.append(try #require(PermissionOptionCopy.description(for: option)))
        }

        if sample.params["server"]?.stringValue == "kettu" {
          for output in outputs {
            #expect(!Self.containsKettu(output), "Leaked kettu for template \(sample.key): \(output)")
            #expect(output.contains(YuyuBrand.shownName))
            for shown in sample.shows ?? [] {
              #expect(output.contains(shown), "Missing \(shown) for template \(sample.key): \(output)")
            }
          }
        } else {
          for output in outputs {
            #expect(!Self.containsBrand(output), "Unexpected brand for template \(sample.key): \(output)")
            for kept in sample.keeps ?? [] {
              #expect(output.contains(kept), "Missing kept \(kept) for template \(sample.key): \(output)")
            }
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func kindSamplesRespectToolKindAndRawInput(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.kinds.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.kinds {
        let entry = try toolEntry(title: sample.title, toolKind: sample.kind, rawInput: sample.rawInput)
        let work = BotWorkRequestEntry(
          id: "w:1", workSessionId: "s:1", toolTitle: sample.title, toolKind: entry.toolKind, rawInput: sample.rawInput)
        var outputs = [entry.displayTitle, entry.semanticSubject, work.shownToolTitle]
        if entry.toolKind != .other && entry.toolKind != .switchMode {
          outputs.append(entry.stepTarget())
        }
        if let shows = sample.shows {
          for output in outputs {
            #expect(!Self.containsKettu(output), "Leaked kettu for kind \(sample.kind) \(sample.title): \(output)")
            #expect(output.contains(YuyuBrand.shownName), "Missing brand for \(sample.kind) \(sample.title): \(output)")
            for word in shows {
              #expect(output.contains(word), "Missing \(word) for \(sample.kind) \(sample.title): \(output)")
            }
          }
        } else if let keeps = sample.keeps {
          for output in outputs {
            #expect(output == sample.title, "Changed \(sample.kind) \(sample.title) to \(output)")
            #expect(!Self.containsBrand(output), "Unexpected brand for \(sample.kind) \(sample.title): \(output)")
            for kept in keeps {
              #expect(output.contains(kept), "Missing kept \(kept) for \(sample.kind) \(sample.title): \(output)")
            }
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func bodySamplesFollowNotificationPrefixRule(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.bodies.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.bodies {
        let formatted = YuyuBrand.permissionBody(sample.body)
        let permissionPush = try push([
          "kind": "permission",
          "sessionId": "s-1",
          "requestId": "r-1",
          "title": "Fix login",
          "body": .string(sample.body),
        ])
        let presentation = try #require(PushPresentation(permissionPush))
        let waitingPush = try push([
          "kind": "waiting",
          "count": 1,
          "sessionId": "s-1",
          "requestId": "r-1",
          "title": "Fix login",
          "body": .string(sample.body),
        ])
        let liveText = try #require(LiveActivityShown(waitingPush).text)
        let outputs = [formatted, presentation.body, liveText]
        if let shows = sample.shows {
          for output in outputs {
            #expect(!Self.containsKettu(output), "Leaked kettu for body \(sample.body): \(output)")
            #expect(output.contains(YuyuBrand.shownName), "Missing brand for body \(sample.body): \(output)")
            for word in shows {
              #expect(output.contains(word), "Missing \(word) for body \(sample.body): \(output)")
            }
          }
        } else if let keeps = sample.keeps {
          for output in outputs {
            #expect(output == sample.body, "Changed body \(sample.body) to \(output)")
            #expect(!Self.containsBrand(output), "Unexpected brand for body \(sample.body): \(output)")
            for kept in keeps {
              #expect(output.contains(kept), "Missing kept \(kept) for body \(sample.body): \(output)")
            }
          }
        }
      }
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func contextSamplesPrioritizeExplicitServerName(language: String) async throws {
    let samples = try Self.loadSamples()
    #expect(!samples.context.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
      for sample in samples.context {
        let row = ContextList.Item(name: sample.name, detail: sample.server, tokens: "~90")
          .displayRow(listName: "MCP Tools")
        if let shows = sample.shows {
          #expect(!Self.containsKettu(row.name), "Leaked kettu for context \(sample.name): \(row.name)")
          #expect(row.name.contains(YuyuBrand.shownName))
          #expect(row.detail == nil)
          for word in shows {
            #expect(row.name.contains(word), "Missing \(word) for context \(sample.name): \(row.name)")
          }
        } else if let keeps = sample.keeps {
          #expect(row.name == sample.name)
          #expect(row.detail == sample.server)
          #expect(!Self.containsBrand(row.name))
          #expect(!Self.containsBrand(row.detail ?? ""))
          let combined = [row.name, row.detail].compactMap(\.self).joined(separator: " ")
          for kept in keeps {
            #expect(combined.contains(kept), "Missing kept \(kept) for context \(sample.name): \(combined)")
          }
        }
      }

      // Codex numbered duplicate built-in server names also count as built-in in MCP Tools.
      for (name, server, expectedTool) in [
        ("browser_click", "kettu-kettu", "browser_click"),
        ("mcp__kettu-kettu__read_kettu_guide", "kettu-kettu", "read_guide"),
        ("mcp__kettu-kettu-2__browser_tabs", "kettu-kettu-2", "browser_tabs"),
      ] {
        let row = ContextList.Item(name: name, detail: server, tokens: "~90").displayRow(listName: "MCP Tools")
        #expect(row.name == YuyuBrand.builtinToolTitle(expectedTool))
        #expect(row.detail == nil)
      }

      // Non-MCP lists never rewrite items as built-in tools.
      let memoryRow = ContextList.Item(name: "kettu_notes", detail: "project", tokens: "~40")
        .displayRow(listName: "Memory Files")
      #expect(memoryRow.name == "kettu_notes")
      #expect(memoryRow.detail == "project")
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func hostMessageOnlyBrandsAllowlistedMcpKeys(language: String) async throws {
    for key in [
      "codex.approval.mcpToolTitle",
      "codex.approval.mcp",
      "codex.approval.elicitationTitle",
      "permission.allowBotMcpDescription",
      "elicitation.formTitle",
      "elicitation.urlTitle",
      "notice.mcp.failed",
      "notice.mcp.missing",
    ] {
      #expect(HostMessage.isMcpServerKey(key))
    }
    #expect(!HostMessage.isMcpServerKey("attention.botSshAccess"))
    #expect(!HostMessage.isMcpServerKey("session.busy"))

    try await ShownLanguageTestGate.withLanguage(language) {
      let useOwn = try #require(HostMessage("attention.wantsToUse", ["tool": "kettu: read_kettu_guide"]).text)
      #expect(!Self.containsKettu(useOwn))
      #expect(useOwn.contains(YuyuBrand.shownName))
      #expect(useOwn.contains("read_guide"))
      #expect(HostMessage("attention.wantsToUse", ["tool": "kettu: read_kettu_guide"]).rawText?.contains("kettu: read_kettu_guide") == true)

      let useOther = try #require(HostMessage("attention.wantsToUse", ["tool": "mcp__github__kettu_search"]).text)
      #expect(!Self.containsBrand(useOther))
      #expect(useOther.contains("github"))
      #expect(useOther.contains("kettu_search"))

      for key in ["codex.approval.elicitationTitle", "elicitation.formTitle", "elicitation.urlTitle", "notice.mcp.failed"] {
        let own = try #require(HostMessage(key, ["server": "kettu"]).text)
        #expect(!Self.containsKettu(own))
        #expect(own.contains(YuyuBrand.shownName))

        let other = try #require(HostMessage(key, ["server": "kettu-fork"]).text)
        #expect(!Self.containsBrand(other))
        #expect(other.contains("kettu-fork"))
      }

      let ssh = try #require(HostMessage("attention.botSshAccess", ["bot": "Ops", "server": "kettu"]).text)
      #expect(!Self.containsBrand(ssh))
      #expect(ssh.contains("kettu"))
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func notificationsKeepRawIdentityAndQuickApprovalWhileBrandingDisplay(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let lead = language == "zh-Hans" ? "想使用 " : "Wants to use "
      let rawGuideBody = lead + "kettu: read_kettu_guide"

      // 1. With bodyTemplate + parts.use: Lock Screen allow stays enabled, requestText stays raw,
      //    and presentation / waiting card / feedback card draw the branded name.
      let templatedFields: JSONObject = [
        "kind": "permission",
        "sessionId": "s-1",
        "requestId": "r-1",
        "title": "Fix login",
        "body": "Wants to use kettu: read_kettu_guide",
        "bodyTemplate": ["key": "attention.wantsToUse", "params": ["tool": "kettu: read_kettu_guide"]],
        "parts": ["kind": "use", "tool": "kettu: read_kettu_guide"],
        "actions": [
          "allow": ["optionId": "once", "label": "Allow once"],
          "deny": ["optionId": "deny", "label": "Deny"],
        ],
      ]
      let templatedContent = try push(templatedFields)
      #expect(templatedContent.body == rawGuideBody)
      let templatedPresentation = try #require(PushPresentation(templatedContent))
      #expect(!Self.containsKettu(templatedPresentation.body))
      #expect(templatedPresentation.body.contains(YuyuBrand.shownName))
      #expect(templatedPresentation.body.contains("read_guide"))
      #expect(templatedPresentation.notice.allow == "once")
      #expect(templatedPresentation.notice.deny == "deny")
      #expect(templatedPresentation.notice.requestText == rawGuideBody)

      var templatedWaitingFields = templatedFields
      templatedWaitingFields["kind"] = "waiting"
      templatedWaitingFields["count"] = 1
      let templatedLive = LiveActivityShown(try push(templatedWaitingFields))
      #expect(templatedLive.text == templatedPresentation.body)
      #expect(templatedLive.answer?.requestText == rawGuideBody)
      #expect(templatedLive.answer?.requestText == templatedPresentation.notice.requestText)

      let feedbackShown = LiveActivityShown(
        try push([
          "kind": "feedback",
          "tone": "allow",
          "title": "Allowed once",
          "body": .string(try #require(templatedPresentation.notice.requestText)),
        ]))
      #expect(feedbackShown.text == templatedPresentation.body)

      // Distinct raw tools that share a display alias stay distinguishable by requestText.
      var aliasFields = templatedFields
      aliasFields["body"] = "Wants to use kettu: read_guide"
      aliasFields["bodyTemplate"] = ["key": "attention.wantsToUse", "params": ["tool": "kettu: read_guide"]]
      aliasFields["parts"] = ["kind": "use", "tool": "kettu: read_guide"]
      let aliasNotice = try #require(PushNotice(try push(aliasFields)))
      #expect(aliasNotice.requestText != templatedPresentation.notice.requestText)

      // 2. Without bodyTemplate or parts (older host): same raw identity + branded display.
      let plainFields: JSONObject = [
        "kind": "permission",
        "sessionId": "s-1",
        "requestId": "r-2",
        "title": "Fix login",
        "body": .string(rawGuideBody),
        "actions": [
          "allow": ["optionId": "once", "label": "Allow once"],
          "deny": ["optionId": "deny", "label": "Deny"],
        ],
      ]
      let plainPresentation = try #require(PushPresentation(try push(plainFields)))
      #expect(plainPresentation.body == templatedPresentation.body)
      #expect(plainPresentation.notice.allow == "once")
      #expect(plainPresentation.notice.requestText == rawGuideBody)

      // 3. Question text stays verbatim even if it looks like a tool title or ambiguous name.
      for question in ["kettu: browser_tabs", "Use kettu_sync?"] {
        let qFields: JSONObject = [
          "kind": "permission",
          "sessionId": "s-1",
          "requestId": "r-q",
          "actionKind": "question",
          "title": "Fix login",
          "body": .string(question),
        ]
        let qPresentation = try #require(PushPresentation(try push(qFields)))
        #expect(qPresentation.body == question)
        #expect(qPresentation.notice.requestText == question)

        var qWaiting = qFields
        qWaiting["kind"] = "waiting"
        qWaiting["count"] = 1
        qWaiting["quickOptions"] = [
          "target": "question",
          "total": 2,
          "items": [["id": "0", "label": "Yes"], ["id": "1", "label": "No"]],
        ]
        let qLive = LiveActivityShown(try push(qWaiting))
        #expect(qLive.text == question)
        #expect(qLive.answer?.requestText == question)

        let qFeedback = LiveActivityShown(
          try push([
            "kind": "feedback",
            "tone": "option",
            "actionKind": "question",
            "title": "Answer sent",
            "body": .string(question),
          ]))
        #expect(qFeedback.text == question)
      }

      // 4. Execute command named `kettu_sync` stays raw end-to-end across notification, Live Activity,
      //    isShownWhole, primaryAction, and feedback.
      let execFields: JSONObject = [
        "kind": "permission",
        "sessionId": "s-1",
        "requestId": "r-exec",
        "actionKind": "execute",
        "title": "Fix login",
        "body": "Run kettu_sync",
        "actions": [
          "allow": ["optionId": "once", "label": "Allow once"],
          "deny": ["optionId": "deny", "label": "Deny"],
        ],
      ]
      let execPresentation = try #require(PushPresentation(try push(execFields)))
      #expect(execPresentation.body == "Run kettu_sync")
      #expect(execPresentation.notice.allow == "once")
      #expect(execPresentation.notice.requestText == "Run kettu_sync")

      var execWaiting = execFields
      execWaiting["kind"] = "waiting"
      execWaiting["count"] = 1
      let execLive = LiveActivityShown(try push(execWaiting))
      #expect(execLive.text == "Run kettu_sync")
      #expect(execLive.answer?.requestText == "Run kettu_sync")
      #expect(execLive.answer?.allow == "once")
      let heading = execLive.requestHeading()
      #expect(execLive.requestCommand(heading: heading) == "kettu_sync")
      #expect(execLive.isShownWhole(heading: heading, inIsland: false))
      #expect(execLive.primaryAction(heading: heading, inIsland: false) == .allowOnce)

      let execFeedback = LiveActivityShown(
        try push([
          "kind": "feedback",
          "tone": "allow",
          "actionKind": "execute",
          "title": "Allowed once",
          "body": "Run kettu_sync",
        ]))
      #expect(execFeedback.text == "Run kettu_sync")
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func approvalButtonCodeSnippetsBrandOnlyMcpKettuPrefix(language: String) async throws {
    func option(_ id: String, _ name: String, _ ruleMeta: JSONValue?) throws -> PendingPermission.Option {
      var json: JSONObject = ["id": .string(id), "name": .string(name), "kind": "allow_always"]
      json["ruleMeta"] = ruleMeta
      return try JSONValue.object(json).decode()
    }

    let addRules = try option(
      "allow-with-updates",
      "Always allow `mcp__kettu__browser_click` in this project",
      [
        "label": ["key": "permission.allowAlways"],
        "changes": [
          [
            "label": ["key": "permission.addRules"],
            "place": ["key": "permission.place.project"],
            "items": [
              "`mcp__kettu__browser_click`",
              "`mcp__kettu__read_kettu_guide(topic)`",
              "`kettu_sync`",
              "`kettu: browser_tabs`",
              "`mcp__github__kettu_search`",
            ],
          ]
        ],
      ])
    let addDirs = try option(
      "allow-with-updates",
      "Always allow access to `/tmp/kettu` for this session",
      [
        "label": ["key": "permission.allowAlways"],
        "changes": [
          [
            "label": ["key": "permission.addDirectories"],
            "place": ["key": "permission.place.session"],
            "items": ["`/tmp/kettu`"],
          ]
        ],
      ])
    let codexPrefix = try option(
      "accept_execpolicy_amendment",
      "Always allow `kettu sync`",
      ["label": ["key": "codex.approval.allowPrefix", "params": ["command": "kettu sync"]]])
    let legacyRule = try option(
      "allow-with-updates",
      "Always allow `mcp__kettu__browser_click` in this project",
      nil)
    let legacyCommand = try option(
      "allow-with-updates",
      "Always allow `kettu_sync` in this project",
      nil)

    try await ShownLanguageTestGate.withLanguage(language) {
      let sep = language == "zh-Hans" ? "：" : ": "
      let rulesTitle = PermissionOptionCopy.title(for: addRules)
      #expect(rulesTitle.contains("`\(YuyuBrand.shownName)\(sep)browser_click`"))
      #expect(rulesTitle.contains("`\(YuyuBrand.shownName)\(sep)read_guide(topic)`"))
      #expect(rulesTitle.contains("`kettu_sync`"))
      #expect(rulesTitle.contains("`kettu: browser_tabs`"))
      #expect(rulesTitle.contains("`mcp__github__kettu_search`"))

      let dirsTitle = PermissionOptionCopy.title(for: addDirs)
      #expect(dirsTitle.contains("`/tmp/kettu`"))
      #expect(!Self.containsBrand(dirsTitle))

      let prefixTitle = PermissionOptionCopy.title(for: codexPrefix)
      #expect(prefixTitle.contains("`kettu sync`"))
      #expect(!Self.containsBrand(prefixTitle))

      let legacyRuleTitle = PermissionOptionCopy.title(for: legacyRule)
      #expect(legacyRuleTitle == "Always allow `\(YuyuBrand.shownName)\(sep)browser_click` in this project")
      #expect(PermissionOptionCopy.title(for: legacyCommand) == "Always allow `kettu_sync` in this project")
    }
  }

  @Test func permissionOptionCopyBrandsLegacyBotMcpDescriptionFallback() {
    let enOwn = PendingPermission.Option(
      id: kettuAllowBotMcpOptionId, name: "Always allow for this Bot", kind: .allowAlways,
      description: "Always allow MCP tool kettu · read_kettu_guide for this Bot across sessions")
    #expect(
      PermissionOptionCopy.description(for: enOwn)
        == "Always allow MCP tool Yuyu Code · read_guide for this Bot across sessions")

    let zhOwn = PendingPermission.Option(
      id: kettuAllowBotMcpOptionId, name: "对此 Bot 始终允许", kind: .allowAlways,
      description: "在本 Bot 的所有会话中始终允许使用 MCP 工具 kettu · browser_click")
    #expect(
      PermissionOptionCopy.description(for: zhOwn)
        == "在本 Bot 的所有会话中始终允许使用 MCP 工具 鱼鱼 Code · browser_click")

    for raw in [
      "Always allow MCP tool github · kettu_search for this Bot across sessions",
      "Always allow MCP tool kettu-fork · browser_click for this Bot across sessions",
      "在本 Bot 的所有会话中始终允许使用 MCP 工具 kettu-fork · browser_click",
    ] {
      let other = PendingPermission.Option(
        id: kettuAllowBotMcpOptionId, name: "Always allow for this Bot", kind: .allowAlways, description: raw)
      #expect(PermissionOptionCopy.description(for: other) == raw)
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func revokingOneSameNamedGrantPreservesOtherServersAcrossPersistence(language: String) async throws {
    let own = BotGrant.mcpTool(server: "kettu", tool: "browser_click", grantedAt: 1_700_000_000_000)
    let fork = BotGrant.mcpTool(server: "kettu-fork", tool: "browser_click", grantedAt: 1_700_000_000_001)
    let ownGuide = BotGrant.mcpTool(server: "kettu", tool: "read_kettu_guide", grantedAt: 1_700_000_000_002)
    let thirdPartyYuyu = BotGrant.mcpTool(server: "yuyu", tool: "read_guide", grantedAt: 1_700_000_000_003)

    #expect(own.id != fork.id)
    #expect(own.resourceKey != fork.resourceKey)
    #expect(ownGuide.id != thirdPartyYuyu.id)
    #expect(ownGuide.resourceKey != thirdPartyYuyu.resourceKey)

    try await ShownLanguageTestGate.withLanguage(language) {
      #expect(BotGrantDisplay.mcpServerName("kettu") == YuyuBrand.shownName)
      #expect(BotGrantDisplay.mcpServerName("kettu-fork") == "kettu-fork")
      #expect(BotGrantDisplay.mcpServerName("yuyu") == "yuyu")
      #expect(BotGrantDisplay.mcpToolLabel(server: "kettu", tool: "read_kettu_guide") == "read_guide")
      #expect(BotGrantDisplay.mcpToolLabel(server: "yuyu", tool: "read_guide") == "read_guide")
      #expect(BotGrantDisplay.mcpToolName(server: "yuyu", tool: "read_guide") == "yuyu / read_guide")
      #expect(!Self.containsBrand(BotGrantDisplay.mcpToolName(server: "yuyu", tool: "read_guide")))

      // Third-party server named `yuyu` stays unbranded across context, templates, and approval titles.
      let yuyuCtx = ContextList.Item(name: "read_guide", detail: "yuyu", tokens: "~50").displayRow(listName: "MCP Tools")
      #expect(yuyuCtx.name == "read_guide")
      #expect(yuyuCtx.detail == "yuyu")
      let yuyuTemplate = try #require(
        HostMessage("codex.approval.mcpToolTitle", ["server": "yuyu", "tool": "read_guide"]).text)
      #expect(!Self.containsBrand(yuyuTemplate))
      #expect(yuyuTemplate.contains("yuyu"))
      #expect(yuyuTemplate.contains("read_guide"))
      let yuyuApproval = try toolEntry(title: "mcp__yuyu__read_guide")
      #expect(yuyuApproval.approvalTitle == "mcp__yuyu__read_guide")
    }

    let initial = [own, fork, ownGuide, thirdPartyYuyu]
    let afterRevokingOwn = BotGrant.removing(own, from: initial)
    #expect(afterRevokingOwn == [fork, ownGuide, thirdPartyYuyu])

    let encoded = try JSONEncoder().encode(afterRevokingOwn)
    let reloaded = try JSONDecoder().decode([BotGrant].self, from: encoded)
    #expect(reloaded == [fork, ownGuide, thirdPartyYuyu])

    let afterRevokingGuide = BotGrant.removing(ownGuide, from: reloaded)
    #expect(afterRevokingGuide == [fork, thirdPartyYuyu])
    let reloadedAgain = try JSONDecoder().decode([BotGrant].self, from: try JSONEncoder().encode(afterRevokingGuide))
    #expect(reloadedAgain == [fork, thirdPartyYuyu])
  }

  @Test(arguments: ["en", "zh-Hans"])
  func contextServerOnlyRowsBrandBuiltinServersOnly(language: String) async {
    await ShownLanguageTestGate.withLanguage(language) {
      for listName in ["MCP tools", "MCP Tools"] {
        for server in ["kettu", "kettu-kettu", "kettu-kettu-2"] {
          for emptyDetail in [nil as String?, ""] {
            let row = ContextList.Item(name: server, detail: emptyDetail, tokens: "8k tokens")
              .displayRow(listName: listName)
            #expect(row.name == YuyuBrand.shownName)
            #expect(row.detail == nil)
            #expect(!Self.containsKettu(row.name))
          }
        }
        for otherServer in ["github", "kettu-fork"] {
          let row = ContextList.Item(name: otherServer, detail: nil, tokens: "4k tokens")
            .displayRow(listName: listName)
          #expect(row.name == otherServer)
          #expect(row.detail == nil)
          #expect(!Self.containsBrand(row.name))
        }
      }

      let memoryNoDetail = ContextList.Item(name: "kettu", detail: nil, tokens: "~40")
        .displayRow(listName: "Memory Files")
      #expect(memoryNoDetail.name == "kettu")
      #expect(memoryNoDetail.detail == nil)
      #expect(!Self.containsBrand(memoryNoDetail.name))

      let memoryWithDetail = ContextList.Item(name: "kettu", detail: "project", tokens: "~40")
        .displayRow(listName: "Memory Files")
      #expect(memoryWithDetail.name == "kettu")
      #expect(memoryWithDetail.detail == "project")
      #expect(!Self.containsBrand(memoryWithDetail.name))
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func sessionActivityDisplayTextRespectsToolKind(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let localizedTabs = language == "zh-Hans" ? "浏览器标签页" : "Browser tabs"
      let builtinName: (String) -> String? = { tool in
        switch tool {
        case "browser_tabs": localizedTabs
        case "sync", "log": "WRONG"
        default: nil
        }
      }

      // Ambiguous titles stay verbatim for execute and read.
      let execAmbiguous = SessionActivity(entryId: "a1", toolKind: .execute, title: "kettu_sync", startedAt: 0)
      #expect(execAmbiguous.displayText == "kettu_sync")
      #expect(execAmbiguous.displayText(builtinName: builtinName) == "kettu_sync")

      let readAmbiguous = SessionActivity(entryId: "a2", toolKind: .read, title: "kettu.log", startedAt: 0)
      #expect(readAmbiguous.displayText == "kettu.log")
      #expect(readAmbiguous.displayText(builtinName: builtinName) == "kettu.log")

      // Explicit built-in titles still brand for execute, preferring builtinName when supplied.
      let execExplicit = SessionActivity(
        entryId: "a3", toolKind: .execute, title: "mcp__kettu__browser_tabs", startedAt: 0)
      let execFallback = try #require(execExplicit.displayText)
      #expect(execFallback == YuyuBrand.builtinToolTitle("browser_tabs"))
      #expect(!Self.containsKettu(execFallback))
      #expect(execExplicit.displayText(builtinName: builtinName) == localizedTabs)

      let execColon = SessionActivity(entryId: "a3b", toolKind: .execute, title: "kettu: browser_tabs", startedAt: 0)
      #expect(execColon.displayText == YuyuBrand.builtinToolTitle("browser_tabs"))
      #expect(execColon.displayText(builtinName: builtinName) == localizedTabs)

      // Ambiguous built-in titles still brand for other.
      let otherDot = SessionActivity(entryId: "a4", toolKind: .other, title: "kettu.browser_tabs", startedAt: 0)
      let otherFallback = try #require(otherDot.displayText)
      #expect(otherFallback == YuyuBrand.builtinToolTitle("browser_tabs"))
      #expect(!Self.containsKettu(otherFallback))
      #expect(otherDot.displayText(builtinName: builtinName) == localizedTabs)

      // Explicit detail always wins over title formatting.
      let withDetailExec = SessionActivity(
        entryId: "a5", toolKind: .execute, title: "mcp__kettu__browser_tabs", detail: "pnpm test", startedAt: 0)
      #expect(withDetailExec.displayText == "pnpm test")
      #expect(withDetailExec.displayText(builtinName: builtinName) == "pnpm test")

      let withDetailOther = SessionActivity(
        entryId: "a6", toolKind: .other, title: "kettu.browser_tabs", detail: "kettu_sync --dry-run", startedAt: 0)
      #expect(withDetailOther.displayText == "kettu_sync --dry-run")
      #expect(withDetailOther.displayText(builtinName: builtinName) == "kettu_sync --dry-run")

      // Third-party MCP tools keep their existing formatting regardless of kind.
      let thirdParty = SessionActivity(
        entryId: "a7", toolKind: .execute, title: "mcp__github__kettu_search", startedAt: 0)
      #expect(thirdParty.displayText == "github: kettu_search")
      #expect(thirdParty.displayText(builtinName: builtinName) == "github: kettu_search")
    }
  }

  @Test func widgetCatalogLocalizesKettu() throws {
    let widgetCatalogData = try Data(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuWidgets/Localizable.xcstrings"))
    let widgetCatalog = try #require(JSONSerialization.jsonObject(with: widgetCatalogData) as? [String: Any])
    let strings = try #require(widgetCatalog["strings"] as? [String: Any])
    let kettu = try #require(strings["Kettu"] as? [String: Any])
    let localizations = try #require(kettu["localizations"] as? [String: Any])
    let en = try #require((localizations["en"] as? [String: Any])?["stringUnit"] as? [String: Any])
    let zh = try #require((localizations["zh-Hans"] as? [String: Any])?["stringUnit"] as? [String: Any])
    #expect(en["value"] as? String == YuyuBrand.name)
    #expect(zh["value"] as? String == YuyuBrand.chineseName)
  }

  @Test(arguments: ["en", "zh-Hans"])
  func pluginDenialRequestUsesExplicitBrandingOnly(language: String) async {
    await ShownLanguageTestGate.withLanguage(language) {
      let mcpSessions = YuyuBrand.explicitToolTitle("mcp__kettu__list_sessions")
      #expect(mcpSessions == YuyuBrand.builtinToolTitle("list_sessions"))
      #expect(!Self.containsKettu(mcpSessions))

      let colonNav = YuyuBrand.explicitToolTitle("kettu: browser_navigate")
      #expect(colonNav == YuyuBrand.builtinToolTitle("browser_navigate"))
      #expect(!Self.containsKettu(colonNav))

      let mixed = YuyuBrand.explicitToolTitle("mcp__kettu__list_sessions, mcp__github__list_issues")
      #expect(mixed == "\(YuyuBrand.builtinToolTitle("list_sessions")), mcp__github__list_issues")

      for verbatim in [
        "kettu/log",
        "kettu_sync",
        "echo kettu: x",
        "mcp__github__list_issues",
        "mcp__github__kettu_search",
        "mcp__github__kettu_search,  mcp__github__other",
        "mcp__kettu__list_sessions, kettu_sync",
      ] {
        #expect(YuyuBrand.explicitToolTitle(verbatim) == verbatim)
      }
    }
  }

  @Test func builtinSkillIdsMatchSharedSamples() throws {
    let samples = try Self.loadSamples()
    #expect(!samples.builtinSkills.isEmpty)
    #expect(YuyuBrand.builtinSkillIds == samples.builtinSkills)
  }

  @Test(arguments: ["en", "zh-Hans"])
  func builtinSkillAndWorkflowToolNamesBrandBuiltinIdsAndRespectLibrary(language: String) async {
    await ShownLanguageTestGate.withLanguage(language) {
      // Built-in skills screen helper rewrites any `kettu-` prefix from the host's built-in list.
      #expect(YuyuBrand.builtinSkillName("kettu-artifacts") == "yuyu-artifacts")
      #expect(YuyuBrand.builtinSkillName("kettu-future-builtin") == "yuyu-future-builtin")
      #expect(YuyuBrand.builtinSkillName("my-kettu-tool") == "my-kettu-tool")
      #expect(YuyuBrand.builtinSkillName("code-review") == "code-review")

      // Workflow skill helpers match the built-in allowlist (case-insensitive, kettu-* or yuyu-*).
      for known in ["kettu-artifacts", "yuyu-artifacts", "Kettu-Artifacts", "Yuyu-Artifacts"] {
        #expect(YuyuBrand.isBuiltinSkill(known))
        #expect(YuyuBrand.workflowSkillName(known) == "yuyu-artifacts")
        let row = YuyuBrand.workflowSkillUse(name: known, installedName: nil)
        #expect(row.displayName == "yuyu-artifacts")
        #expect(row.isBuiltinReady)
      }

      for unknown in ["kettu-release-notes", "kettu-x", "yuyu-foo", "my-kettu-tool", "code-review"] {
        #expect(!YuyuBrand.isBuiltinSkill(unknown))
        #expect(YuyuBrand.workflowSkillName(unknown) == unknown)
        let row = YuyuBrand.workflowSkillUse(name: unknown, installedName: nil)
        #expect(row.displayName == unknown)
        #expect(!row.isBuiltinReady)
      }

      // User library skills with the same name win over the built-in default.
      let userShadowedBuiltin = YuyuBrand.workflowSkillUse(
        name: "kettu-artifacts", installedName: "kettu-artifacts")
      #expect(userShadowedBuiltin.displayName == "kettu-artifacts")
      #expect(!userShadowedBuiltin.isBuiltinReady)

      #expect(YuyuBrand.workflowServerName("kettu") == YuyuBrand.shownName)
      #expect(YuyuBrand.workflowServerName("Kettu") == YuyuBrand.shownName)
      #expect(YuyuBrand.workflowServerName("kettu-fork") == "kettu-fork")
      #expect(YuyuBrand.workflowServerName("github") == "github")

      let builtinServer = YuyuBrand.workflowServerUse(name: "kettu", installedTitle: nil)
      #expect(builtinServer.displayName == YuyuBrand.shownName)
      #expect(builtinServer.isBuiltinReady)

      let builtinServerUpper = YuyuBrand.workflowServerUse(name: "Kettu", installedTitle: nil)
      #expect(builtinServerUpper.displayName == YuyuBrand.shownName)
      #expect(builtinServerUpper.isBuiltinReady)

      let externalServer = YuyuBrand.workflowServerUse(name: "github", installedTitle: nil)
      #expect(externalServer.displayName == "github")
      #expect(!externalServer.isBuiltinReady)
    }
  }

  @Test func parseMcpCallsRespectsStrictKindForCommaLists() throws {
    let readStrict = !YuyuBrand.allowsAmbiguousToolTitle(kind: .read, rawInput: nil)
    #expect(readStrict)
    #expect(YuyuBrand.parseMcpCalls("kettu/a, kettu/b", strict: readStrict) == nil)
    #expect(YuyuBrand.parseMcpCalls("kettu_a, kettu_b", strict: readStrict) == nil)

    let otherStrict = !YuyuBrand.allowsAmbiguousToolTitle(kind: .other, rawInput: nil)
    #expect(!otherStrict)
    let dotted = try #require(YuyuBrand.parseMcpCalls("kettu.list_sessions, kettu.get_session", strict: otherStrict))
    #expect(dotted.count == 2)
    #expect(dotted[0].server == "kettu" && dotted[0].tool == "list_sessions" && dotted[0].direct == false)
    #expect(dotted[1].server == "kettu" && dotted[1].tool == "get_session" && dotted[1].direct == false)

    let execStrict = !YuyuBrand.allowsAmbiguousToolTitle(kind: .execute, rawInput: "echo hi")
    #expect(execStrict)
    let explicitList = try #require(
      YuyuBrand.parseMcpCalls("mcp__kettu__list_sessions, mcp__github__list_issues", strict: execStrict))
    #expect(explicitList.count == 2)
    #expect(explicitList[0].server == "kettu" && explicitList[0].tool == "list_sessions")
    #expect(explicitList[1].server == "github" && explicitList[1].tool == "list_issues")

    #expect(YuyuBrand.parseMcpCalls("mcp__kettu__list_sessions, kettu/log", strict: execStrict) == nil)
    let thirdParty = try #require(YuyuBrand.parseMcpCalls("mcp__github__kettu_search", strict: execStrict))
    #expect(thirdParty.count == 1)
    #expect(thirdParty[0].server == "github" && thirdParty[0].tool == "kettu_search")
  }
}
