import Foundation
import Testing

@testable import YuyuKit

@Suite("ProviderAndHarnessSearch")
struct ProviderAndHarnessSearchTests {
  private static func iosSource(_ relativePath: String) throws -> String {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent(relativePath)
    return try String(contentsOf: url, encoding: .utf8)
  }

  @Test(ShownLanguageScope("zh-Hans")) func presetLabelsFollowTheShownLanguage() throws {
    let json: JSONValue = [
      "id": "yuyu", "name": "YUYU.API", "zhName": "鱼鱼API",
      "description": "Unified API", "zhDescription": "多模型统一 API",
      "consoleName": "YUYU.API Console", "zhConsoleName": "鱼鱼API 控制台",
    ]
    var preset = try json.decode(as: ProviderPreset.self)
    #expect(preset.displayName == "鱼鱼API")
    #expect(preset.displayDescription == "多模型统一 API")
    #expect(preset.displayConsoleName == "鱼鱼API 控制台")
    #expect(preset.consoleInText == "鱼鱼API 控制台")
    #expect(preset.matchesSearch("yuyu.api"))
    #expect(preset.matchesSearch("鱼鱼"))

    preset.zhConsoleName = ""
    #expect(preset.displayConsoleName == "鱼鱼API")
    #expect(preset.consoleInText == "鱼鱼API ")
    preset.zhName = ""
    preset.zhDescription = ""
    #expect(preset.displayName == "YUYU.API")
    #expect(preset.displayDescription == "Unified API")
    #expect(preset.consoleInText == " YUYU.API ")

    ShownLanguage.show("en")
    let english = try json.decode(as: ProviderPreset.self)
    #expect(english.displayName == "YUYU.API")
    #expect(english.displayDescription == "Unified API")
    #expect(english.displayConsoleName == "YUYU.API Console")
    #expect(english.consoleInText == "YUYU.API Console")
    preset.consoleName = ""
    #expect(preset.displayConsoleName == preset.name)
  }

  @Test(ShownLanguageScope("zh-Hans")) func presetLabelsWithoutLocalizedFields() throws {
    let json: JSONValue = ["id": "ai302", "name": "302AI"]
    let preset = try json.decode(as: ProviderPreset.self)
    #expect(preset.displayName == "302AI")
    #expect(preset.displayDescription == nil)
    #expect(preset.displayConsoleName == "302AI")
    #expect(preset.consoleInText == " 302AI ")
    #expect(ProviderPreset(id: "", name: "").consoleInText == "")
  }

  @Test func decodesModelKeywordsAndMatchesDoubaoQueries() throws {
    let json: JSONValue = [
      [
        "id": "volcengine-ark",
        "name": "Volcengine Ark",
        "zhName": "火山方舟",
        "icon": "volcengine",
        "category": "official",
        "modelKeywords": ["doubao", "豆包", "seed", "deepseek", "ark", "bytedance", "字节"],
        "endpoints": ["chat": "https://ark.cn-beijing.volces.com/api/v3"],
        "authKind": "bearer",
        "models": [],
      ],
      [
        "id": "volcengine-ark-coding",
        "name": "Ark Coding Plan",
        "zhName": "方舟 Coding Plan",
        "icon": "volcengine",
        "category": "official",
        "modelKeywords": ["doubao", "豆包", "seed", "volcengine", "bytedance", "字节", "coding"],
        "endpoints": ["chat": "https://ark.cn-beijing.volces.com/api/coding/v3"],
        "authKind": "bearer",
        "models": [],
      ],
      [
        "id": "deepseek",
        "name": "DeepSeek",
        "icon": "deepseek",
        "category": "official",
        "modelKeywords": ["deepseek", "v4"],
        "endpoints": ["chat": "https://api.deepseek.com/v1"],
        "authKind": "bearer",
        "models": [],
      ],
    ]
    let presets = try json.decode(as: [ProviderPreset].self)
    #expect(presets[0].modelKeywords?.contains("豆包") == true)
    #expect(presets[1].modelKeywords?.contains("豆包") == true)

    for query in ["豆包", "doubao", "字节"] {
      let hits = presets.filter { $0.matchesSearch(query) }.map(\.id)
      #expect(hits == ["volcengine-ark", "volcengine-ark-coding"])
    }
    #expect(presets[0].matchesSearch("火山方舟"))
    #expect(!presets[2].matchesSearch("豆包"))
  }

  @Test func harnessSearchMatchesDoubaoAndTraeAliases() {
    for query in ["豆包", "doubao", "Doubao", "字节", "ByteDance"] {
      #expect(HarnessSearch.matches(harnessId: "doubao", name: "Doubao CLI", query: query))
      #expect(HarnessSearch.matches(harnessId: "doubao~work", name: "Doubao Work", query: query))
      #expect(HarnessSearch.matches(harnessId: "trae", name: "TRAE CLI", query: query))
      #expect(HarnessSearch.matches(harnessId: "trae~work", name: "TRAE Work", query: query))
      #expect(!HarnessSearch.matches(harnessId: "claude-code", name: "Claude Code", query: query))
    }
  }

  @Test func providerAndAgentSearchScreensUseKeywordAndAliasMatching() throws {
    let providersSource = try Self.iosSource("YuyuCode/Hosts/ModelProvidersPage.swift")
    let agentPanelSource = try Self.iosSource("YuyuCode/Session/AgentPanel.swift")
    let searchResultsSource = try Self.iosSource("YuyuCode/Search/SearchResults.swift")
    #expect(providersSource.contains(".matchesSearch(query)"))
    #expect(agentPanelSource.contains("HarnessSearch.matches("))
    #expect(searchResultsSource.contains("HarnessSearch.matches("))
  }
}
