import Foundation

/// What the card of a request to approve says: the whole command it would run, and why it is asked.
public struct ApprovalWords: Hashable, Sendable {
  /// The title as the card shows it; nil where that only repeats the command.
  public var heading: String?
  /// The whole command, which the card shows in a place of its own.
  public var command: String?
  /// Why it is asked, as the computer and then the agent put it, a line each.
  public var reason: String?

  /// A reason never takes the command's place, and nothing the card already shows is said again.
  fileprivate init(title: String, input: String?, said: [String?]) {
    let command = input.flatMap(Self.trimmed)
    var reasons: [String] = []
    for text in said.compactMap({ $0.flatMap(Self.trimmed) })
    where text != title && text != command && !reasons.contains(text) {
      reasons.append(text)
    }
    let repeated = command.map { Self.repeats(title, $0) } ?? false
    self.heading = repeated ? nil : title
    self.command = command
    self.reason = reasons.isEmpty ? nil : reasons.joined(separator: "\n")
  }

  static func firstReason(_ candidates: String?...) -> String? {
    for text in candidates {
      if let text = text.flatMap(Self.trimmed) { return text }
    }
    return nil
  }

  private static func trimmed(_ text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }

  /// Whether a title says only the command, or its first line, as "Run npm test" and "`npm test`" do.
  private static func repeats(_ title: String, _ command: String) -> Bool {
    func plain(_ text: some StringProtocol) -> String {
      text.split { $0.isWhitespace || $0 == "`" }.joined(separator: " ")
    }
    let said = plain(title)
    let runs = [plain(command), plain(command.prefix { !$0.isNewline })]
    let verb = said.prefix { $0 != " " }.lowercased()
    return runs.contains(said)
      || ["run", "execute"].contains(verb) && runs.contains(String(said.dropFirst(verb.count + 1)))
  }
}

extension ToolEntry {
  /// Why the agent asks to allow this call: `permission.reason` first, falling back to `description`.
  public var permissionReason: String? {
    ApprovalWords.firstReason(permission?.reason, description)
  }

  public func approvalWords(title: String) -> ApprovalWords {
    ApprovalWords(title: title, input: toolKind == .execute ? rawInput : nil, said: [permission?.reason, description])
  }
}

extension BotWorkRequestEntry {
  /// Why the work session asks to allow this call: `permission.reason` first, falling back to `reason`.
  public var permissionReason: String? {
    ApprovalWords.firstReason(permission?.reason, reason)
  }

  public func approvalWords(title: String) -> ApprovalWords {
    ApprovalWords(title: title, input: rawInput, said: [permission?.reason, reason])
  }
}
