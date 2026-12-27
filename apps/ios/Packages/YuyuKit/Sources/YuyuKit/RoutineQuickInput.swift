import Foundation

/// Additional limits for the short command or address printed on a routine card.
/// The regular headline and permission checks still apply.
public enum RoutineQuickInput {
  /// A routine card cannot distinguish two different one-time approvals.
  public static func soleAllowOnce(in options: [PendingPermission.Option]) -> PendingPermission.Option? {
    let choices = options.filter { $0.kind == .allowOnce }
    return choices.count == 1 ? choices.first : nil
  }

  public static func permits(_ tool: ToolEntry, isMcp: Bool) -> Bool {
    guard !isMcp, tool.titleTemplate?.key != "codex.approval.mcpToolTitle",
      tool.permission?.mcpTool == nil, tool.permission?.displayMcpTool == nil,
      tool.commandInput?.isEmpty != false, let input = tool.rawInput
    else { return false }
    let command = input.trimmingCharacters(in: .whitespacesAndNewlines)
    for part in tool.content {
      guard case .markdown(let text, _, nil) = part else { return false }
      let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if body.isEmpty { continue }
      guard tool.toolKind == .execute, echoes(body, command: command) else { return false }
    }
    guard tool.toolKind == .execute else { return tool.toolKind == .fetch }
    guard !command.isEmpty else { return false }
    if command.first == "{" || command.first == "[",
      (try? JSONSerialization.jsonObject(with: Data(command.utf8))) != nil
    {
      return false
    }
    // A lone ampersand starts a background job. Keep &>, &>>, >& and <& redirections.
    let bytes = Array(command.utf8)
    for i in bytes.indices where bytes[i] == UInt8(ascii: "&") {
      if i + 1 < bytes.count, bytes[i + 1] == UInt8(ascii: ">") { continue }
      if i > 0, bytes[i - 1] == UInt8(ascii: ">") || bytes[i - 1] == UInt8(ascii: "<"),
        i == 1 || bytes[i - 2] != UInt8(ascii: "\\")
      {
        continue
      }
      return false
    }
    return true
  }

  /// A pending command has no terminal output yet. Even fenced text can be an
  /// explanation, so compare the entire block after removing at most one wrapper.
  private static func echoes(_ text: String, command: String) -> Bool {
    func matches(_ body: String) -> Bool {
      body.utf8.elementsEqual(command.utf8) || body.utf8.elementsEqual("$ \(command)".utf8)
    }
    if matches(text) { return true }
    guard text.hasPrefix("`"), text.hasSuffix("`") else { return false }
    let body = text.hasPrefix("```") ? unwrapFencedOutput(text) : String(text.dropFirst().dropLast())
    return matches(body.trimmingCharacters(in: .whitespacesAndNewlines))
  }
}
