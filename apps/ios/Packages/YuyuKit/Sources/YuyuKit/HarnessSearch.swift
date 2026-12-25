import Foundation

/// Searchable aliases for harness ids.
/// Keep in sync with `HARNESS_SEARCH_ALIASES` in `src/shared/harness-list.ts`.
public enum HarnessSearch {
  public static let aliases: [String: [String]] = [
    "doubao": ["豆包", "doubao-cli", "bytedance", "字节跳动", "字节"],
    "trae": ["doubao", "豆包", "bytedance", "字节跳动", "字节"],
  ]

  public static func aliases(for agentOrHarnessId: String) -> [String] {
    let harness = agentOrHarnessId.split(separator: "~", maxSplits: 1).first.map(String.init) ?? agentOrHarnessId
    return aliases[harness] ?? []
  }

  public static func matches(harnessId: String, name: String, query: String) -> Bool {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return true }
    if name.lowercased().contains(needle) || harnessId.lowercased().contains(needle) {
      return true
    }
    return aliases(for: harnessId).contains { $0.lowercased().contains(needle) }
  }
}
