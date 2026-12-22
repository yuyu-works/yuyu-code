import Foundation

extension PendingPermission {
  /// Whether it is a request for access and nothing else, by the options Codex gives one.
  public var asksForAccess: Bool {
    options.contains { ["allow_permissions_turn", "allow_permissions_session"].contains($0.id) }
  }
}

extension ToolEntry {
  /// Whether it asks to use something its title and command don't name, such as the network or a
  /// folder: it can only be allowed where `askedAccess` is shown.
  public var asksForAccess: Bool {
    guard let permission, permissionResult == nil else { return false }
    return permission.asksForAccess
      || content.contains { if case .markdown(_, _, .some) = $0 { true } else { false } }
  }

  /// What it asks to use, a line each: in the app's language where this version knows every line of
  /// the computer's list, else in the computer's words. Empty where the computer says nothing.
  public var askedAccess: [String] {
    guard let permission, permissionResult == nil, asksForAccess || toolKind == .execute else { return [] }
    return content.flatMap { item -> [String] in
      guard case .markdown(let markdown, _, let lines) = item else { return [] }
      let worded = (lines ?? []).compactMap(\.text)
      if !worded.isEmpty, worded.count == lines?.count { return worded }
      // A computer before 0.2.6 doesn't tell what a command asks for from what an agent says of it.
      if lines == nil, !permission.asksForAccess, repeatsCommand(markdown) { return [] }
      return markdown.split(whereSeparator: \.isNewline).compactMap { line in
        let words = line.trimmingCharacters(in: .whitespaces)
        let text = words.hasPrefix("- ") ? String(words.dropFirst(2)) : words
        return text.isEmpty ? nil : text
      }
    }
  }

  /// Whether a text only repeats the command, or is what it printed.
  private func repeatsCommand(_ markdown: String) -> Bool {
    let text = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.hasPrefix("`") || text.hasPrefix("$ ") || text == rawInput || text == title
  }
}
