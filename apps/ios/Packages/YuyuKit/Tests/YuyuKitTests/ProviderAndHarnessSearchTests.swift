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
