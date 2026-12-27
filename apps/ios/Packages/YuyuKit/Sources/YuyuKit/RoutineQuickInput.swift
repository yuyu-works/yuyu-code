import Foundation

/// Additional limits for the short command or address printed on a routine card.
/// The regular headline and permission checks still apply.
public enum RoutineQuickInput {
  public static func permits(_ tool: ToolEntry, isMcp: Bool) -> Bool {
    guard !isMcp, tool.titleTemplate?.key != "codex.approval.mcpToolTitle",
      tool.commandInput?.isEmpty != false, let input = tool.rawInput
    else { return false }
    for part in tool.content {
      guard case .markdown(let text, _, let access) = part, access?.isEmpty != false else { return false }
      if text.isEmpty { continue }
      // Accept only the exact fences used for streamed terminal output. Multiple blocks
      // separated by an explanation must not pass as a single output block.
      guard tool.toolKind == .execute, fenceToolOutput(unwrapFencedOutput(text) + "\n") == text else {
        return false
      }
    }
    guard tool.toolKind == .execute else { return tool.toolKind == .fetch }
    let command = input.trimmingCharacters(in: .whitespacesAndNewlines)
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
}
