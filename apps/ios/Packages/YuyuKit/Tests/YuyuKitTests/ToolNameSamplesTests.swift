import Foundation
import Testing

@testable import YuyuKit

private struct ToolNameSamples: Decodable {
  struct Own: Decodable {
    let title: String
    let tools: [String]
  }

  struct List: Decodable {
    let title: String
    let tools: [String]
    let keeps: [String]?
  }

  struct Other: Decodable {
    let title: String
    let keeps: [String]
  }

  struct Grant: Decodable {
    let server: String
    let tool: String
    let shows: [String]?
    let keeps: [String]?
  }

  struct Template: Decodable {
    let key: String
    let params: JSONObject
    let shows: [String]?
    let keeps: [String]?
  }

  let own: [Own]
  let lists: [List]
  let others: [Other]
  let grants: [Grant]
  let templates: [Template]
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
        let searchEntry = try toolEntry(title: sample.title, toolKind: "search")
        let work = BotWorkRequestEntry(id: "w:1", workSessionId: "s:1", toolTitle: sample.title)
        let request = try botRequest(waitingTitle: sample.title)
        let outputs = [
          YuyuBrand.toolTitle(sample.title),
          entry.displayTitle,
          searchEntry.stepTarget(),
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
        let searchEntry = try toolEntry(title: sample.title, toolKind: "search")
        let outputs = [
          YuyuBrand.toolTitle(sample.title),
          entry.displayTitle,
          searchEntry.stepTarget(),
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
    #expect(!samples.others.isEmpty)
    try await ShownLanguageTestGate.withLanguage(language) {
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
            #expect(entry.approvalTitle == "yuyu: \(YuyuBrand.builtinToolName(rawTool))")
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
  func hostMessageBrandsWantsToUseAndElicitationButLeavesSshServerAlone(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let useOwn = try #require(HostMessage("attention.wantsToUse", ["tool": "kettu: read_kettu_guide"]).text)
      #expect(!Self.containsKettu(useOwn))
      #expect(useOwn.contains(YuyuBrand.shownName))
      #expect(useOwn.contains("read_guide"))

      let useOther = try #require(HostMessage("attention.wantsToUse", ["tool": "mcp__github__kettu_search"]).text)
      #expect(!Self.containsBrand(useOther))
      #expect(useOther.contains("github"))
      #expect(useOther.contains("kettu_search"))

      let elicitationOwn = try #require(HostMessage("codex.approval.elicitationTitle", ["server": "kettu"]).text)
      #expect(!Self.containsKettu(elicitationOwn))
      #expect(elicitationOwn.contains(YuyuBrand.shownName))

      let elicitationOther = try #require(HostMessage("codex.approval.elicitationTitle", ["server": "kettu-fork"]).text)
      #expect(!Self.containsBrand(elicitationOther))
      #expect(elicitationOther.contains("kettu-fork"))

      let ssh = try #require(HostMessage("attention.botSshAccess", ["bot": "Ops", "server": "kettu"]).text)
      #expect(!Self.containsBrand(ssh))
      #expect(ssh.contains("kettu"))
    }
  }

  @Test(arguments: ["en", "zh-Hans"])
  func pushNoticeBrandsRequestTextWhileKeepingRawQuickApproval(language: String) async throws {
    try await ShownLanguageTestGate.withLanguage(language) {
      let lead = language == "zh-Hans" ? "想使用 " : "Wants to use "
      let body = lead + "kettu: read_kettu_guide"
      let fields: JSONObject = [
        "kind": "permission",
        "sessionId": "s-1",
        "requestId": "r-1",
        "title": "Fix login",
        "body": .string(body),
        "actions": [
          "allow": ["optionId": "once", "label": "Allow once"],
          "deny": ["optionId": "deny", "label": "Deny"],
        ],
      ]
      let notice = try #require(PushNotice(try push(fields)))
      let requestText = try #require(notice.requestText)
      #expect(!Self.containsKettu(requestText))
      #expect(requestText.contains(YuyuBrand.shownName))
      #expect(requestText.contains("read_guide"))
      #expect(notice.allow == "once")

      var waitingFields = fields
      waitingFields["kind"] = "waiting"
      waitingFields["count"] = 1
      let live = LiveActivityShown(try push(waitingFields))
      #expect(live.answer?.requestText == notice.requestText)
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
  func contextListBrandsBareBuiltinMcpToolName(language: String) async {
    await ShownLanguageTestGate.withLanguage(language) {
      let own = ContextList.Item(name: "browser_tabs", detail: "kettu", tokens: "~90").displayRow(listName: "MCP Tools")
      #expect(own.name == YuyuBrand.builtinToolTitle("browser_tabs"))
      #expect(own.detail == nil)

      let other = ContextList.Item(name: "kettu_search", detail: "github", tokens: "~90")
        .displayRow(listName: "MCP Tools")
      #expect(other.name == "kettu_search")
      #expect(other.detail == "github")
    }
  }

  @Test func appSurfacesBrandBuiltinServerAndKeepRawGrantIdentity() throws {
    let permissions = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Hosts/PermissionsPage.swift"), encoding: .utf8)
    #expect(permissions.contains("BotGrantDisplay.mcpServerName(item.server)"))
    #expect(permissions.contains("BotGrantDisplay.mcpToolLabel(server: item.server, tool: item.tool)"))
    #expect(permissions.contains(#"var id: String { "\(bot.id) \(grant.id)" }"#))
    #expect(permissions.contains("BotGrant.removing(item.grant, from: $0.effectiveGrants)"))

    let builtInPage = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Marketplace/MarketBuiltInPage.swift"), encoding: .utf8)
    #expect(builtInPage.contains("Text(verbatim: YuyuBrand.shownName)"))
    #expect(!builtInPage.contains("Text(verbatim: server.title)"))

    let elicitation = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/ElicitationCards.swift"), encoding: .utf8)
    #expect(elicitation.contains("YuyuBrand.serverName(server)"))
    #expect(elicitation.contains("YuyuBrand.serverName(asked.server)"))

    let choices = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Requests/RequestChoices.swift"), encoding: .utf8)
    #expect(choices.contains("YuyuBrand.serverName(server)"))

    let toolNames = try String(
      contentsOf: Self.iosRoot.appendingPathComponent("YuyuCode/Session/ToolNames.swift"), encoding: .utf8)
    #expect(toolNames.contains("let shown = displayTitle"))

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
}
