import Foundation

/// What a permission request asks about, as the computer sent it: the command to run, the file to
/// change, the address to open or the input of a tool. Every place that shows a request takes it
/// from here, so the agent's own words never stand where the command belongs, a cut is always
/// marked, and nothing else stands in for a command the computer did not send.
public struct AskedSubject: Codable, Hashable, Sendable, Identifiable {
  public enum Kind: String, Codable, Hashable, Sendable {
    case command, file, address, input
  }

  /// The widest text a place with one line offers to allow, in columns of a terminal.
  public static let lineLength = 60
  /// Where a preview ends at the latest; its line cuts it sooner.
  static let previewLength = 240
  /// So many spaces in a row push the rest of a line out of sight, so a line ends before them.
  private static let gap = String(repeating: " ", count: 16)
  /// The computer cuts a longer input and ends what it sends with `computerCutMark`.
  public static let computerInputLimit = 64 * 1024
  private static let computerCutMark = "\n…"

  public static func isCutByComputer(_ text: String?) -> Bool {
    guard let text else { return false }
    return text.utf16.count >= computerInputLimit && text.hasSuffix(computerCutMark)
  }

  public let kind: Kind
  /// The text as the computer sent it, several files on a line each; nil when it sent none.
  public let text: String?
  /// True when the computer truncated the input past `computerInputLimit` and ended it with `\n…`.
  public let isCut: Bool
  /// True when the request includes file diffs that cannot be represented in a single headline line.
  public let hasDiff: Bool
  /// Its size, when the computer sent only that.
  public let digest: ToolEntry.InputDigest?
  /// The agent's own name for the call; nil when it only repeats the command.
  public let agentTitle: String?
  /// The agent's own words about it.
  public let agentNote: String?
  /// Why it is asked at all, when that says more than the agent's note.
  public let reason: String?

  private enum CodingKeys: String, CodingKey {
    case kind, text, isCut, hasDiff, digest, agentTitle, agentNote, reason
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    kind = try c.decode(Kind.self, forKey: .kind)
    let decodedText = try c.decodeIfPresent(String.self, forKey: .text)
    text = decodedText
    isCut = try c.decodeIfPresent(Bool.self, forKey: .isCut) ?? Self.isCutByComputer(decodedText)
    hasDiff = try c.decodeIfPresent(Bool.self, forKey: .hasDiff) ?? false
    digest = try c.decodeIfPresent(ToolEntry.InputDigest.self, forKey: .digest)
    agentTitle = try c.decodeIfPresent(String.self, forKey: .agentTitle)
    agentNote = try c.decodeIfPresent(String.self, forKey: .agentNote)
    reason = try c.decodeIfPresent(String.self, forKey: .reason)
  }

  public init(_ tool: ToolEntry, folder: String? = nil) {
    let sent = Self.filled(tool.rawInput)
    let toolHasDiff = tool.content.contains { if case .diff = $0 { true } else { false } }
    switch tool.toolKind {
    case .execute:
      kind = .command
      text = sent
    case .read:
      kind = .file
      text = Self.files(tool, folder: folder) ?? sent
    case .edit, .delete, .move:
      kind = .file
      if let fileList = Self.files(tool, folder: folder) {
        if !toolHasDiff,
          let sent,
          Self.hasFileChangeDetails(rawInput: sent, paths: tool.locations.map(\.path), folder: folder)
        {
          text = "\(fileList)\n\(sent)"
        } else {
          text = fileList
        }
      } else {
        text = sent
      }
    case .fetch:
      kind = .address
      text = ToolStepTarget.semanticInput(for: tool) ?? sent
    case .search, .think:
      kind = .input
      text = ToolStepTarget.semanticInput(for: tool) ?? sent
    case .switchMode, .other:
      kind = .input
      text = sent
    }
    isCut = Self.isCutByComputer(tool.rawInput) || Self.isCutByComputer(text)
    hasDiff = toolHasDiff
    digest = text == nil ? tool.rawInputDigest : nil
    let title = Self.filled(tool.title)?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let title, let command = text?.trimmingCharacters(in: .whitespacesAndNewlines) {
      let flatTitle = title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      let flatCommand = command.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      if title.contains(command.prefix(24)) || (!flatCommand.isEmpty && flatTitle.contains(flatCommand.prefix(24))) {
        agentTitle = nil
      } else {
        agentTitle = title
      }
    } else {
      agentTitle = title
    }
    agentNote = Self.filled(tool.description)?.trimmingCharacters(in: .whitespacesAndNewlines)
    let why = Self.filled(tool.permission?.reason)?.trimmingCharacters(in: .whitespacesAndNewlines)
    reason = why == agentNote ? nil : why
  }

  /// A command that is no tool call, such as one over SSH.
  public init(command: String) {
    kind = .command
    text = Self.filled(command)
    isCut = Self.isCutByComputer(command)
    hasDiff = false
    digest = nil
    agentTitle = nil
    agentNote = nil
    reason = nil
  }

  public var id: Self { self }

  /// The computer did not send the command, the file or the address, which the app says instead of
  /// showing something else. A tool that takes no input is told by its name.
  public var isMissing: Bool { text == nil && (kind != .input || digest != nil) }

  /// True when the phone does not have all of what it asks to do: either nothing was sent or the
  /// computer cut it off past 64 KiB.
  public var isIncomplete: Bool { isMissing || isCut }

  /// The text, or the name of a tool that takes no input.
  private var told: String? { text ?? (kind == .input ? agentTitle : nil) }

  /// One line of it, with "…" wherever something is left out. Comments and empty lines before the
  /// first line that does something are left out first.
  public var preview: String? {
    guard let text else { return nil }
    let lines = text.split(whereSeparator: \.isNewline)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
    guard !lines.isEmpty else { return nil }
    // An input laid out over several lines reads as one, with nothing left out.
    if kind == .input { return Self.cut(lines.joined(separator: " ")) }
    let index = kind == .command ? lines.firstIndex { !$0.hasPrefix("#") } ?? 0 : 0
    let line = Self.cut(lines[index])
    let more = index < lines.count - 1 && !line.hasSuffix(" …")
    return (index > 0 ? "… " : "") + line + (more ? " …" : "")
  }

  /// A command by its name alone, `git push …` or `rm -rf …`, where all of it is a tap away.
  public var name: String? {
    guard kind == .command, let text, let preview else { return nil }
    let shown = preview.hasPrefix("… ") ? String(preview.dropFirst(2)) : preview
    let words = shown.split(whereSeparator: \.isWhitespace)
    guard let first = words.first else { return nil }
    let named = words.count > 1 && words[1].allSatisfy { $0.isLetter || $0 == "-" }
    let name = Self.cut(named ? "\(first) \(words[1])" : String(first))
    let whole = name == text.trimmingCharacters(in: .whitespacesAndNewlines)
    return whole || name.hasSuffix("…") ? name : name + " …"
  }

  /// Whether a line has room for all of the text: a full-width character or an emoji takes two
  /// columns, a mark on the character before it none.
  public static func fitsLine(_ text: String) -> Bool {
    // The narrowest text there is has a column to a character.
    text.count <= lineLength && text.reduce(0) { $0 + columns($1) } <= lineLength
  }

  private static func columns(_ character: Character) -> Int {
    let scalars = character.unicodeScalars
    // An emoji of several parts is drawn as one. Digits are emoji too, unless a selector says so.
    if scalars.contains(where: { $0.value == 0xFE0F || $0.properties.isEmoji && $0.value > 0xFF }) { return 2 }
    return scalars.reduce(0) { sum, scalar in
      switch scalar.properties.generalCategory {
      case .nonspacingMark, .enclosingMark, .format: return sum
      default: break
      }
      switch scalar.value {
      // The vowels and finals of a syllable spelled out in Hangul letters.
      case 0x1160...0x11FF, 0xD7B0...0xD7FF: return sum
      case 0x1100...0x115F, 0x2E80...0xA4CF, 0xA960...0xA97F, 0xAC00...0xD7A3, 0xF900...0xFAFF,
        0xFE10...0xFE19, 0xFE30...0xFE6F, 0xFF01...0xFF60, 0xFFE0...0xFFE6, 0x16FE0...0x18DFF,
        0x1AFF0...0x1B2FF, 0x1F200...0x1F2FF, 0x20000...0x3FFFD:
        return sum + 2
      default: return sum + 1
      }
    }
  }

  /// Whether one line shows all of it, so a place with no more room may offer to allow it. The rule
  /// is the desktop's for its notifications: a command of one step, no longer than the line.
  public var isWholeInLine: Bool {
    guard !isIncomplete, !hasDiff else { return false }
    guard let text = told?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return false }
    guard Self.fitsLine(text), !text.contains(where: \.isNewline), !text.contains(Self.gap) else {
      return false
    }
    // Characters that draw nothing, or turn the direction of what follows, do not show.
    let hidden = text.unicodeScalars.contains {
      $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
    }
    guard !hidden else { return false }
    return kind != .command || !["&&", "||", ";", "|"].contains { text.contains($0) }
  }

  /// Whether Allow on the line above the composer allows at once, rather than first opening all of
  /// it: when the user can see what it allows, on the line or on the request's card. The line shows a
  /// command by its name, and `lineFits` says that its width cuts none of that. `cardShown` is nil
  /// when nobody can tell, which counts as not shown. A tool that takes no input has no more to show.
  public func allowsInOneStep(lineFits: Bool, cardShown: Bool?) -> Bool {
    guard !isCut else { return false }
    guard let text else { return !isMissing || cardShown == true }
    if cardShown == true { return true }
    let line = name ?? preview
    return lineFits && isWholeInLine && VisibleText.marked(text) == text
      && line == text.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// Whether a collapsible text block currently shows all of its content: either expanded by the
  /// user, or measured (below the long-text cutoff) and not clipped to fewer lines. Fails closed
  /// until both heights have been measured.
  public static func isTextWhole(
    shownHeight: Double, wholeHeight: Double, isLong: Bool, isExpanded: Bool
  ) -> Bool {
    if isExpanded { return true }
    if isLong { return false }
    guard shownHeight.isFinite, wholeHeight.isFinite, shownHeight > 0, wholeHeight > 0 else {
      return false
    }
    return wholeHeight <= shownHeight + 1
  }

  /// Whether a clipped diff preview shows every changed file and every line without truncation.
  /// Fails closed until both heights are measured unless the user already opened the full diff.
  public static func isDiffWhole(
    fileCount: Int, shownHeight: Double, wholeHeight: Double, isExpanded: Bool
  ) -> Bool {
    if isExpanded { return true }
    guard fileCount <= 1 else { return false }
    guard shownHeight.isFinite, wholeHeight.isFinite, shownHeight > 0, wholeHeight > 0 else {
      return false
    }
    return wholeHeight <= shownHeight + 1
  }

  /// Whether a card's text is completely revealed (`whole`) and more than half of it shows in the
  /// room its thread has for it; `false` when clipped/folded, `nil` when either frame has no height yet.
  public static func isMostlyShown(
    top: Double, bottom: Double, roomTop: Double, roomBottom: Double, whole: Bool = true
  ) -> Bool? {
    guard [top, bottom, roomTop, roomBottom].allSatisfy(\.isFinite), bottom > top, roomBottom > roomTop else {
      return nil
    }
    guard whole else { return false }
    return min(bottom, roomBottom) - max(top, roomTop) > (bottom - top) / 2
  }

  /// Says that the computer did not send it, or sent only the start of it.
  public var missingWords: String {
    if isCut {
      return t("The computer sent only the start of it")
    }
    switch kind {
    case .command:
      guard let digest else {
        return t("The computer didn't send the command")
      }
      let size = ByteCountFormatter.string(fromByteCount: Int64(digest.size), countStyle: .file)
      return t("The computer sent only the size of the command, \(size)")
    case .file: return t("The computer didn't say which file")
    case .address: return t("The computer didn't send the address")
    case .input:
      guard let digest else {
        return t("The computer didn't send the input")
      }
      let size = ByteCountFormatter.string(fromByteCount: Int64(digest.size), countStyle: .file)
      return t("The computer sent only the size of the input, \(size)")
    }
  }

  /// Shown beside truncated text when the computer cut off an input longer than 64 KiB.
  public var cutWarning: String {
    t("Content exceeds 64 KiB and was cut off by the computer. Confirm the full text on the computer before allowing.")
  }

  /// One line for a list: the preview, a tool's name, or that there is nothing to preview.
  public var line: String { preview ?? told ?? missingWords }

  /// Why the request is asked, preferring the host's `reason` and falling back to `agentNote`
  /// when `reason` is absent or blank.
  public var primaryReason: String? { reason ?? agentNote }

  /// What the agent says, never in the subject's place. Its title is among it when the computer
  /// sent nothing else to tell the request by.
  public var agentWords: [String] {
    var words = [isMissing ? agentTitle : nil, agentNote].compactMap { $0 }
    if words.count == 2, words[0] == words[1] { words.removeLast() }
    return words
  }

  private static func filled(_ text: String?) -> String? {
    guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return text
  }

  private static func cut(_ line: String) -> String {
    if let gap = line.range(of: gap) { return cut(String(line[..<gap.lowerBound])) + " …" }
    return line.count > previewLength ? line.prefix(previewLength) + " …" : line
  }

  /// Keys in a file tool's JSON `rawInput` that only identify a single target path without showing
  /// what changes will be made (matching desktop `hasEditChanges`).
  private static let filePathOnlyKeys: Set<String> = [
    "file_path", "path", "notebook_path", "filePath", "absolute_path", "target_file", "targetFile",
  ]

  /// Keys whose value may be a string or array of path strings identifying target files only.
  private static let filePathListKeys: Set<String> = ["paths", "files"]

  private static func isPathOnlyEntry(key: String, value: JSONValue) -> Bool {
    if value == .null { return true }
    if filePathOnlyKeys.contains(key) {
      if case .string = value { return true }
      return false
    }
    if filePathListKeys.contains(key) {
      switch value {
      case .string:
        return true
      case .array(let items):
        return items.allSatisfy {
          if case .string = $0 { true } else { false }
        }
      default:
        return false
      }
    }
    return false
  }

  /// Whether `rawInput` contains change details beyond the target file path(s): either a JSON
  /// object with a field carrying non-path data outside path-only keys, or non-object text that is
  /// not merely the target path itself.
  public static func hasFileChangeDetails(
    rawInput: String?, paths: [String], folder: String? = nil
  ) -> Bool {
    guard let sent = filled(rawInput) else { return false }
    let trimmed = sent.trimmingCharacters(in: .whitespacesAndNewlines)
    if let data = trimmed.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(JSONValue.self, from: data)
    {
      if case .object(let dict) = decoded {
        return dict.contains { key, value in
          !isPathOnlyEntry(key: key, value: value)
        }
      }
      if case .string(let scalar) = decoded {
        return !matchesKnownFilePath(scalar.trimmingCharacters(in: .whitespacesAndNewlines), paths: paths, folder: folder)
      }
    }
    return !matchesKnownFilePath(trimmed, paths: paths, folder: folder)
  }

  private static func matchesKnownFilePath(_ candidate: String, paths: [String], folder: String?) -> Bool {
    func unprivate(_ path: String) -> String { path.hasPrefix("/private/") ? String(path.dropFirst(8)) : path }
    var known: Set<String> = []
    var normalized: [String] = []
    for path in paths where !path.isEmpty {
      let clean = path.trimmingCharacters(in: .whitespacesAndNewlines)
      known.insert(clean)
      known.insert(unprivate(clean))
      let rel = name(clean, in: folder)
      known.insert(rel)
      known.insert(unprivate(rel))
      if !normalized.contains(rel) { normalized.append(rel) }
    }
    if !normalized.isEmpty {
      let joined = normalized.joined(separator: "\n")
      known.insert(joined)
      known.insert(unprivate(joined))
    }
    if paths.count == 1, let only = paths.first?.trimmingCharacters(in: .whitespacesAndNewlines), !only.isEmpty {
      let base = (only as NSString).lastPathComponent
      if !base.isEmpty { known.insert(base) }
    }
    return known.contains(candidate) || known.contains(unprivate(candidate))
  }

  /// The files it touches, each once, named within the project.
  private static func files(_ tool: ToolEntry, folder: String?) -> String? {
    var paths = tool.locations.map(\.path)
    for case .diff(let diff) in tool.content { paths.append(diff.path) }
    var names: [String] = []
    for path in paths where !path.isEmpty {
      let name = name(path, in: folder)
      if !names.contains(name) { names.append(name) }
    }
    return names.isEmpty ? nil : names.joined(separator: "\n")
  }

  /// A file by its path within the project, or its whole path outside of it.
  fileprivate static func name(_ path: String, in folder: String?) -> String {
    // macOS reports /tmp as /private/tmp on one side or the other.
    func unprivate(_ path: String) -> String { path.hasPrefix("/private/") ? String(path.dropFirst(8)) : path }
    let root = unprivate(folder ?? "")
    let file = unprivate(path)
    return !root.isEmpty && file.hasPrefix(root + "/") ? String(file.dropFirst(root.count + 1)) : path
  }
}

/// Binds an opened subject drawer to the exact request key it was opened for, so a background
/// request switch closes the drawer and blocks stale answers from being sent to a newer request.
public struct OpenedSubject: Hashable, Sendable, Identifiable {
  public let requestKey: String
  public let subject: AskedSubject
  public var answered: Bool
  public var fileDiffs: [ToolEntry.FileDiff]

  public init(
    requestKey: String, subject: AskedSubject, answered: Bool = false, fileDiffs: [ToolEntry.FileDiff] = []
  ) {
    self.requestKey = requestKey
    self.subject = subject
    self.answered = answered
    self.fileDiffs = fileDiffs
  }

  public var id: Self { self }

  /// True only while the active request still matches the one this drawer opened for.
  public func matches(currentRequestKey: String) -> Bool {
    requestKey == currentRequestKey
  }

  /// Runs `send` only when `currentRequestKey` still matches `requestKey`; otherwise calls `dismiss`.
  @discardableResult
  public func performIfCurrent(
    currentRequestKey: String,
    dismiss: () -> Void,
    send: () -> Void
  ) -> Bool {
    guard matches(currentRequestKey: currentRequestKey) else {
      dismiss()
      return false
    }
    send()
    return true
  }
}

extension ToolEntry {
  /// What a call would change in one file.
  public struct FileDiff: Hashable, Sendable, Identifiable {
    public let name: String
    public internal(set) var segments: [ToolDiff.Segment]

    public var id: String { name }
  }

  /// Every change the call would make, by file, each file named as its request names it.
  public func fileDiffs(folder: String? = nil) -> [FileDiff] {
    var files: [FileDiff] = []
    for case .diff(let diff) in content {
      let name = AskedSubject.name(diff.path, in: folder)
      if let index = files.firstIndex(where: { $0.name == name }) {
        files[index].segments += diff.segments
      } else {
        files.append(FileDiff(name: name, segments: diff.segments))
      }
    }
    return files
  }
}

extension SwarmPendingApproval {
  /// A member's plain permission, its own or that of a Bot's work session; nil for a question, a
  /// plan or a form. It has an answer that approves only when the popover's line shows all of what
  /// it would run, so a longer one is opened instead.
  public init?(
    entry: ThreadEntry, memberName: String, sessionId: String, requestedAt: Double, fallbackTitle: String
  ) {
    let tool: ToolEntry
    let lacksEditChanges: Bool
    switch entry {
    case .tool(let asked):
      tool = asked
      lacksEditChanges = false
    case .botWorkRequest(let work) where work.waits:
      tool = work.syntheticToolEntry
      lacksEditChanges = work.lacksEditChanges
    default: return nil
    }
    guard let permission = tool.permission, permission.plan == nil, permission.elicitation == nil,
      permission.questions == nil, tool.question == nil
    else { return nil }
    func option(_ first: PermissionKind, _ second: PermissionKind) -> String? {
      (permission.options.first { $0.kind == first } ?? permission.options.first { $0.kind == second })?.id
    }
    let subject = AskedSubject(tool)
    let canApprove =
      !lacksEditChanges
      && tool.effectivePermissionRisk != .destructive
      && !tool.asksForAccess
      && tool.askedAccess.isEmpty
      && !subject.hasDiff
      && subject.isWholeInLine
    self.init(
      memberName: memberName, sessionId: sessionId, entryId: tool.id, requestId: permission.requestId,
      title: tool.toolKind == .execute ? subject.line : subject.agentTitle ?? subject.preview ?? fallbackTitle,
      requestedAt: requestedAt,
      approveOptionId: canApprove ? permission.options.first(where: { $0.kind == .allowOnce })?.id : nil,
      rejectOptionId: option(.rejectOnce, .rejectAlways), subject: subject)
  }
}
