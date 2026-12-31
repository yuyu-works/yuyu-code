import CoreText
import Foundation

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

/// Only names already identified as built-in get an alias on approval cards and summaries.
private func builtinApprovalTitle(_ name: String) -> String {
  YuyuBrand.builtinToolTitle(name)
}

/// Display hints for joined names and scripts. Resolve them in the language shown by the card.
private enum ApprovalTitleHint: Sendable {
  case joined(String)
  case script(String)

  var shown: String? {
    switch self {
    case .joined(let name): return builtinApprovalTitle(name)
    case .script(let title):
      let parts = title.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
      return YuyuBrand.dottedToolTitle(parts, forApproval: true)
    }
  }
}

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

  private static func hasClippedDetails(_ tool: ToolEntry) -> Bool {
    if let marked = tool.permission?.clippedDetails { return !marked.isEmpty }

    // Older hosts only left a marker at the UTF-16 limit of each individual field.
    func cut(_ text: String?) -> Bool {
      guard let text, text.hasSuffix(computerCutMark) else { return false }
      return text.utf16.count == computerInputLimit + computerCutMark.utf16.count
    }
    if tool.locations.contains(where: { cut($0.path) }) { return true }
    return tool.content.contains { item in
      switch item {
      case .markdown(let text, _, let lines):
        return cut(text) || lines?.contains { line in
          line.params.values.contains { cut($0.stringValue) }
        } == true
      case .diff(let diff):
        return cut(diff.path) || cut(diff.oldText) || cut(diff.newText)
          || diff.hunks?.contains { cut($0.oldText) || cut($0.newText) } == true
      case .ref(.link(let uri, _)): return cut(uri)
      case .ref, .digest: return false
      }
    }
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

  // The host's tool kind is lost when several kinds become .input. Keep the display
  // hint out of both the encoded subject and the equality checks before answering.
  private var builtinName: String?
  private var titleHint: ApprovalTitleHint?

  // Keep arguments out of previews, notifications and encoded subjects.
  public private(set) var commandPreview: String?
  public var externalLine: String { commandPreview ?? line }
  private var contextKey: String?
  private var contextDetail: String?
  public var reviewText: String? {
    guard let contextDetail, !contextDetail.isEmpty else { return text }
    return text.map { $0 + "\n" + contextDetail } ?? contextDetail
  }
  public var unreadableContext: Bool { contextKey != nil && isCut }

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
    commandPreview = tool.permission?.commandPreview
    let sent = Self.filled(tool.rawInput)
    let toolHasDiff = tool.content.contains { if case .diff = $0 { true } else { false } }
    switch tool.toolKind {
    case .execute:
      kind = .command
      text = sent
    case .read:
      kind = .file
      if let fileList = Self.files(tool, folder: folder) {
        if let sent,
          Self.hasUnlistedFilePaths(rawInput: sent, paths: Self.listedFilePaths(tool), folder: folder)
        {
          text = "\(fileList)\n\(sent)"
        } else {
          text = fileList
        }
      } else {
        text = sent
      }
    case .edit, .delete, .move:
      kind = .file
      if let fileList = Self.files(tool, folder: folder) {
        let listedPaths = Self.listedFilePaths(tool)
        if let sent,
          (tool.toolKind == .move && Set(listedPaths).count > 1)
            || (toolHasDiff
              ? Self.hasUnlistedFilePaths(rawInput: sent, paths: listedPaths, folder: folder)
              : Self.hasUnshownInput(rawInput: sent, paths: listedPaths, folder: folder))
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
    let context = tool.commandInput.map { [text] in CommandContext($0, raw: tool.rawInput, primaryText: text) }
    contextKey = context == nil ? nil : tool.permissionReviewKey
    contextDetail = context?.detail
    isCut =
      context?.complete == false || (context != nil && tool.rawInput == nil && tool.isDigested)
      || Self.isCutByComputer(tool.rawInput) || Self.hasClippedDetails(tool)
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
    if agentTitle != nil {
      builtinName = tool.builtinApprovalTool
      titleHint = tool.approvalTitleHint
    }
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

  public static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.kind == rhs.kind && lhs.text == rhs.text && lhs.isCut == rhs.isCut && lhs.hasDiff == rhs.hasDiff
      && lhs.digest == rhs.digest && lhs.agentTitle == rhs.agentTitle && lhs.agentNote == rhs.agentNote
      && lhs.reason == rhs.reason && lhs.contextKey == rhs.contextKey
  }

  public func hash(into hasher: inout Hasher) {
    hasher.combine(kind)
    hasher.combine(text)
    hasher.combine(isCut)
    hasher.combine(hasDiff)
    hasher.combine(digest)
    hasher.combine(agentTitle)
    hasher.combine(agentNote)
    hasher.combine(reason)
    hasher.combine(contextKey)
  }

  public var id: Self { self }

  /// The computer did not send the command, the file or the address, which the app says instead of
  /// showing something else. A tool that takes no input is told by its name.
  public var isMissing: Bool { text == nil && (contextKey == nil || isCut) && (kind != .input || digest != nil) }

  /// True when the phone does not have all of what it asks to do: either nothing was sent or the
  /// computer cut it off past 64 KiB.
  public var isIncomplete: Bool { isMissing || isCut }

  /// The text, or the name of a tool that takes no input.
  private var told: String? { text ?? (kind == .input ? agentTitle : nil) }

  /// One line of it, with "…" wherever something is left out. Comments and empty lines before the
  /// first line that does something are left out first. What draws nothing stands as a mark.
  public var preview: String? {
    guard let text else { return nil }
    let lines = text.split(whereSeparator: \.isNewline)
      // Marked first, since trimming takes some characters that draw nothing for spaces.
      .map { VisibleText.marked(String($0)).trimmingCharacters(in: .whitespaces) }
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
    // A second word with a mark in it is named too, or the line would leave out the odd part.
    let named = words.count > 1 && (words[1].allSatisfy { $0.isLetter || $0 == "-" } || words[1].contains("⟨U+"))
    let name = Self.cut(named ? "\(first) \(words[1])" : String(first))
    let whole = name == VisibleText.marked(text).trimmingCharacters(in: .whitespacesAndNewlines)
    return whole || name.hasSuffix("…") ? name : name + " …"
  }

  /// How a command or file path fits on a Lock Screen or expanded Dynamic Island card while
  /// staying readable (never shrinking below `minFontSize`).
  public struct CardCommandFit: Equatable, Sendable {
    /// Base monospaced point size on Live Activity cards.
    public static let fontSize: Double = 13
    /// Base monospaced point size on Home Screen widget cards (`CardText.code`).
    public static let widgetFontSize: Double = 12.5
    /// Tracking applied to monospaced card lines.
    public static let tracking: Double = -0.25
    /// Smallest readable point size allowed when fitting a command whole.
    public static let minFontSize: Double = 11
    /// Corresponding SwiftUI `minimumScaleFactor`.
    public static let minScaleFactor: Double = minFontSize / fontSize
    /// Corresponding SwiftUI `minimumScaleFactor` on Home Screen widget cards.
    public static let widgetMinScaleFactor: Double = minFontSize / widgetFontSize
    /// Conservative text column width in the expanded Dynamic Island (371pt minus margins and safety slack).
    public static let expandedIslandWidth: Double = 315
    /// Conservative text column width in a Lock Screen Live Activity card.
    public static let lockScreenWidth: Double = 315
    /// Conservative text column width in `SessionsMediumCard` (364pt minus padding and safety slack).
    public static let widgetMediumWidth: Double = 326
    /// Conservative text column width in `RequestBox` (364pt minus card/box padding and safety slack).
    public static let widgetRequestBoxWidth: Double = 300
    /// Conservative text column width in `BotMediumCard` (364pt minus avatar/trailing padding and slack).
    public static let widgetBotMediumWidth: Double = 211
    /// Conservative text column width in `BotLargeCard` (364pt minus card/sheet padding and safety slack).
    public static let widgetBotLargeWidth: Double = 296

    /// Whether every character fits within `maxLines` at `>= minFontSize` with no hidden characters.
    public let fitsWhole: Bool
    /// Number of lines (`1` or `2`) needed to show the text when `fitsWhole` is true.
    public let lines: Int

    public init(fitsWhole: Bool, lines: Int) {
      self.fitsWhole = fitsWhole
      self.lines = lines
    }
  }

  /// Measures whether `text` fits wholly within `maxLines` and `availableWidth` at a readable
  /// monospaced size (`>= CardCommandFit.minFontSize`). Allow is offered only when `fitsWhole` is
  /// true; otherwise cards show Open instead of shrinking text down to an unreadable size.
  public static func cardCommandFit(
    _ text: String,
    maxLines: Int,
    availableWidth: Double,
    isCommand: Bool = true,
    fontSize: Double = CardCommandFit.fontSize
  ) -> CardCommandFit {
    let lineCap = max(1, maxLines)
    let baseSize = max(fontSize, CardCommandFit.minFontSize)
    let minSize = min(baseSize, CardCommandFit.minFontSize)
    guard availableWidth > 0, availableWidth.isFinite, VisibleText.marked(text) == text else {
      return CardCommandFit(fitsWhole: false, lines: 1)
    }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty,
      fitsLine(trimmed),
      !trimmed.contains(where: \.isNewline),
      !trimmed.contains(gap)
    else {
      return CardCommandFit(fitsWhole: false, lines: 1)
    }
    let hasHidden = trimmed.unicodeScalars.contains {
      $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
    }
    guard !hasHidden else { return CardCommandFit(fitsWhole: false, lines: 1) }
    if isCommand && ["&&", "||", ";", "|"].contains(where: { trimmed.contains($0) }) {
      return CardCommandFit(fitsWhole: false, lines: 1)
    }

    let oneAtBase = measureCardLines(trimmed, size: baseSize, width: availableWidth, maxLines: 1)
    if oneAtBase.fits {
      return CardCommandFit(fitsWhole: true, lines: 1)
    }
    if lineCap > 1 {
      let multiAtBase = measureCardLines(
        trimmed, size: baseSize, width: availableWidth, maxLines: lineCap)
      if multiAtBase.fits {
        return CardCommandFit(fitsWhole: true, lines: max(1, multiAtBase.lineCount))
      }
      let multiAtMin = measureCardLines(
        trimmed, size: minSize, width: availableWidth, maxLines: lineCap)
      if multiAtMin.fits {
        return CardCommandFit(fitsWhole: true, lines: max(1, multiAtMin.lineCount))
      }
      return CardCommandFit(fitsWhole: false, lines: 1)
    }
    let oneAtMin = measureCardLines(trimmed, size: minSize, width: availableWidth, maxLines: 1)
    return CardCommandFit(fitsWhole: oneAtMin.fits, lines: 1)
  }

  private static func monospacedCardFont(size: Double) -> CTFont {
    #if canImport(UIKit)
      UIFont.monospacedSystemFont(ofSize: size, weight: .regular) as CTFont
    #elseif canImport(AppKit)
      NSFont.monospacedSystemFont(ofSize: size, weight: .regular) as CTFont
    #else
      CTFontCreateUIFontForLanguage(.userFixedPitch, size, nil) ?? CTFontCreateWithName("Menlo" as CFString, size, nil)
    #endif
  }

  private static func measureCardLines(
    _ text: String, size: Double, width: Double, maxLines: Int
  ) -> (fits: Bool, lineCount: Int) {
    let font = monospacedCardFont(size: size)
    let attrs: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTKernAttributeName as String): CardCommandFit.tracking,
    ]
    let attributed = NSAttributedString(string: text, attributes: attrs)
    let framesetter = CTFramesetterCreateWithAttributedString(attributed)
    let path = CGPath(rect: CGRect(x: 0, y: 0, width: width, height: 10_000), transform: nil)
    let frame = CTFramesetterCreateFrame(framesetter, CFRange(location: 0, length: 0), path, nil)
    let lines = (CTFrameGetLines(frame) as? [CTLine]) ?? []
    let visible = CTFrameGetVisibleStringRange(frame)
    guard !lines.isEmpty, lines.count <= maxLines, visible.length == attributed.length else {
      return (false, lines.count)
    }
    for line in lines {
      let typographic = CTLineGetTypographicBounds(line, nil, nil, nil)
      let glyphMaxX = Double(CTLineGetBoundsWithOptions(line, .useGlyphPathBounds).maxX)
      if max(typographic, glyphMaxX) > width + 0.5 {
        return (false, lines.count)
      }
    }
    return (true, lines.count)
  }

  /// Whether a line has room for all of the text: a full-width character or an emoji takes two
  /// columns, a mark on the character before it none, and any other as many as it is drawn wide.
  public static func fitsLine(_ text: String) -> Bool {
    // The narrowest text there is has a column to a character.
    text.count <= lineLength && text.reduce(0) { $0 + drawnColumns($1) } <= Double(lineLength)
  }

  /// A few characters are drawn far wider than a terminal counts them, such as U+2E3B, a dash of
  /// five columns, or U+FDFD, a whole phrase, and push what follows out of the line.
  private static func drawnColumns(_ character: Character) -> Double {
    let counted = columns(character)
    guard !character.isASCII, counted == 1 else { return Double(counted) }
    let drawn = width(of: String(character)) / digitWidth
    // What a font rounds is no column.
    return drawn > 1.05 ? drawn : 1
  }

  private static let digitWidth = width(of: "0")

  /// In the fixed-width font of a command, or the font the system falls back to.
  private static func width(of text: String) -> Double {
    let font =
      CTFontCreateUIFontForLanguage(.userFixedPitch, 13, nil) ?? CTFontCreateWithName("Menlo" as CFString, 13, nil)
    let line = CTLineCreateWithAttributedString(
      NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font]))
    // The ink may reach further than the advance.
    return max(
      CTLineGetTypographicBounds(line, nil, nil, nil),
      Double(CTLineGetBoundsWithOptions(line, .useGlyphPathBounds).width))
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

  private var hasFormattedTitle: Bool { builtinName != nil || titleHint?.shown != nil }

  /// Whether one line shows all of it, so a place with no more room may offer to allow it. The rule
  /// is the desktop's for its notifications: a command of one step, no longer than the line.
  public var isWholeInLine: Bool {
    originalFitsLine && (text != nil || !hasFormattedTitle || Self.fitsLine(line))
  }

  /// Batch membership follows the original request in every language.
  var originalFitsLine: Bool {
    guard commandPreview == nil, contextKey == nil, !isIncomplete, !hasDiff else { return false }
    // Checked before trimming, which takes some characters that draw nothing for spaces.
    guard let told, VisibleText.marked(told) == told else { return false }
    let text = told.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return false }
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
  /// when nobody can tell, which counts as not shown. A tool with no input can show a formatted title.
  public func allowsInOneStep(lineFits: Bool, cardShown: Bool?) -> Bool {
    guard contextKey == nil, !isCut else { return false }
    guard let text else {
      if cardShown == true { return true }
      if hasFormattedTitle && kind == .input { return lineFits && isWholeInLine }
      return !isMissing
    }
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

  /// Keep the original title in `told` for the single-line approval limit.
  public var shownAgentTitle: String? { builtinName.map(builtinApprovalTitle) ?? titleHint?.shown ?? agentTitle }

  /// One line for a list: the preview, a tool's name, or that there is nothing to preview.
  public var line: String {
    preview ?? text ?? (kind == .input || !isIncomplete ? shownAgentTitle : nil) ?? missingWords
  }

  /// A title can contain the entire input. Only a tool with no input is named just once.
  public func batchLine(title: String) -> String {
    guard !title.isEmpty else { return line }
    return text == nil ? title : "\(title): \(line)"
  }

  /// Why the request is asked, preferring the host's `reason` and falling back to `agentNote`
  /// when `reason` is absent or blank.
  public var primaryReason: String? { reason ?? agentNote }

  /// What the agent says, never in the subject's place. Its title is among it when the computer
  /// sent nothing else to tell the request by.
  public var agentWords: [String] {
    var words = [isMissing ? shownAgentTitle : nil, agentNote].compactMap { $0 }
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

  /// Lowercased keys in a file tool's JSON `rawInput` that only identify a single target path
  /// without showing what changes will be made (matching desktop `hasEditChanges`).
  private static let filePathOnlyKeysLowercased: Set<String> = [
    "file_path", "path", "notebook_path", "filepath", "notebookpath",
    "absolute_path", "absolutepath", "target_file", "targetfile",
    "target_path", "targetpath", "filename", "file_name",
  ]

  /// Lowercased keys whose value may be a string or array of path strings identifying target files only.
  private static let filePathListKeysLowercased: Set<String> = ["paths", "files", "file_paths", "filepaths"]

  private static func isFilePathOnlyKey(_ key: String) -> Bool {
    filePathOnlyKeysLowercased.contains(key.lowercased())
  }

  private static func isFilePathListKey(_ key: String) -> Bool {
    filePathListKeysLowercased.contains(key.lowercased())
  }

  private static func hasSubstantiveEditValue(_ value: JSONValue) -> Bool {
    switch value {
    case .null:
      return false
    case .bool, .int, .double:
      return false
    case .string(let text):
      return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    case .bytes(let data):
      return !data.isEmpty
    case .array(let items):
      return items.contains(where: hasSubstantiveEditValue)
    case .object(let dict):
      return objectHasFileChangeDetails(dict)
    }
  }

  private static func objectHasFileChangeDetails(_ dict: JSONObject) -> Bool {
    dict.contains { key, value in
      if value == .null { return false }
      if isFilePathOnlyKey(key) {
        if case .string = value { return false }
        return hasSubstantiveEditValue(value)
      }
      if isFilePathListKey(key) {
        switch value {
        case .string:
          return false
        case .array(let items):
          return items.contains { item in
            if case .string = item { return false }
            return hasSubstantiveEditValue(item)
          }
        default:
          return hasSubstantiveEditValue(value)
        }
      }
      return hasSubstantiveEditValue(value)
    }
  }

  /// Whether `rawInput` contains change details beyond the target file path(s): either a JSON
  /// object with a field carrying substantive non-path data outside path-only keys, or non-object
  /// text that is not merely the target path itself.
  public static func hasFileChangeDetails(
    rawInput: String?, paths: [String], folder: String? = nil
  ) -> Bool {
    guard let sent = filled(rawInput) else { return false }
    let trimmed = sent.trimmingCharacters(in: .whitespacesAndNewlines)
    if let data = trimmed.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(JSONValue.self, from: data)
    {
      if case .object(let dict) = decoded {
        return objectHasFileChangeDetails(dict)
      }
      if case .array(let items) = decoded {
        return items.contains(where: hasSubstantiveEditValue)
      }
      if case .string(let scalar) = decoded {
        let clean = scalar.trimmingCharacters(in: .whitespacesAndNewlines)
        return !clean.isEmpty && !matchesKnownFilePath(clean, paths: paths, folder: folder)
      }
      return false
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

  /// Whether `rawInput` says anything the file list does not: another path, or any field that is
  /// not a path at all, flags, numbers and empty text included.
  public static func hasUnshownInput(rawInput: String?, paths: [String], folder: String? = nil) -> Bool {
    guard let sent = filled(rawInput) else { return false }
    let trimmed = sent.trimmingCharacters(in: .whitespacesAndNewlines)
    func listed(_ path: String) -> Bool { matchesSingleKnownFilePath(path, paths: paths, folder: folder) }
    guard let data = trimmed.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return !listed(sent) }
    switch decoded {
    case .string(let path): return !listed(path)
    case .object(let dict):
      // A second key (even a duplicate lost during decoding) is not an empty path list.
      if dict.isEmpty || (dict == ["paths": .array([])] && !trimmed.contains(",")) { return false }
      return dict.contains { key, value in
        switch value {
        case .null: false
        case .string(let path) where isFilePathOnlyKey(key) || isFilePathListKey(key): !listed(path)
        case .array(let items) where isFilePathListKey(key):
          items.isEmpty || items.contains { if case .string(let path) = $0 { !listed(path) } else { true } }
        default: true
        }
      }
    default: return true
    }
  }

  /// A diff does not account for arguments or targets missing from its list of files.
  public func detailsBeyondDiff(_ files: [ToolEntry.FileDiff]) -> String? {
    guard hasDiff, let text, text != files.map(\.name).joined(separator: "\n") else { return nil }
    return text
  }

  /// Whether `rawInput` names, at any depth, a file path not already present in `paths`.
  public static func hasUnlistedFilePaths(rawInput: String?, paths: [String], folder: String? = nil) -> Bool {
    guard let sent = filled(rawInput),
      let data = sent.trimmingCharacters(in: .whitespacesAndNewlines).data(using: .utf8),
      let decoded = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return false }
    func unlisted(_ path: String) -> Bool {
      let clean = path.trimmingCharacters(in: .whitespacesAndNewlines)
      return !clean.isEmpty && !matchesSingleKnownFilePath(path, paths: paths, folder: folder)
    }
    let pathKeys: Set<String> = [
      "targets", "changes", "from", "to", "source", "destination", "dest", "uri",
      "old_path", "oldpath", "new_path", "newpath", "move_path", "movepath",
    ]
    func search(_ value: JSONValue, namesFiles: Bool) -> Bool {
      switch value {
      case .string(let path): return namesFiles && unlisted(path)
      case .array(let items): return items.contains { search($0, namesFiles: namesFiles) }
      case .object(let dict):
        return dict.contains { key, value in
          if key.contains("/") || key.contains("\\"), unlisted(key) { return true }
          if key.lowercased() == "changes", case .object(let changesMap) = value {
            return changesMap.contains { changeKey, changeValue in
              unlisted(changeKey) || search(changeValue, namesFiles: false)
            }
          }
          return search(
            value,
            namesFiles: isFilePathOnlyKey(key) || isFilePathListKey(key) || pathKeys.contains(key.lowercased()))
        }
      default: return false
      }
    }
    return search(decoded, namesFiles: true)
  }

  private static func matchesSingleKnownFilePath(
    _ candidate: String, paths: [String], folder: String?
  ) -> Bool {
    func unprivate(_ path: String) -> String { path.hasPrefix("/private/") ? String(path.dropFirst(8)) : path }
    if candidate == ".", let folder, !folder.isEmpty, paths.contains(folder) { return true }
    if candidate.hasPrefix("~/"), !paths.contains(candidate) {
      // Require independent evidence from the project, never infer a home from the target alone.
      guard let folder, folder.hasPrefix("/Users/") || folder.hasPrefix("/home/") else { return false }
      let parts = folder.split(separator: "/", omittingEmptySubsequences: false)
      let tail = candidate.dropFirst(2)
      guard parts.count >= 3, !parts[2].isEmpty, parts[2].lowercased() != "shared",
        !parts.contains("."), !parts.contains(".."),
        !tail.split(separator: "/", omittingEmptySubsequences: false).contains(where: {
          $0.isEmpty || $0 == "." || $0 == ".."
        })
      else { return false }
      return paths.contains("/\(parts[1])/\(parts[2])/\(tail)")
    }
    func isWindowsPath(_ path: String) -> Bool {
      let chars = Array(path)
      if chars.count >= 2, chars[0].isASCII, chars[0].isLetter, chars[1] == ":" {
        return chars.count == 2 || chars[2] == "\\" || chars[2] == "/"
      }
      return path.hasPrefix("\\\\") || path.contains("\\")
    }
    let isWindows = (folder.map(isWindowsPath) ?? false) || paths.contains(where: isWindowsPath)
    func normalize(_ path: String) -> String {
      var value = unprivate(path)
      if isWindows {
        value = value.replacingOccurrences(of: "\\", with: "/")
      }
      while value.hasPrefix("./") { value = String(value.dropFirst(2)) }
      while value.count > 1 && value.hasSuffix("/") {
        if isWindows, value.count == 3, value[value.index(value.startIndex, offsetBy: 1)] == ":" {
          break
        }
        value.removeLast()
      }
      return isWindows ? value.lowercased() : value
    }
    let normalizedFolder = folder.map(normalize).flatMap { $0.isEmpty ? nil : $0 }
    func relativeToFolder(_ normalizedPath: String) -> String? {
      guard let normalizedFolder else { return nil }
      let prefix = normalizedFolder.hasSuffix("/") ? normalizedFolder : normalizedFolder + "/"
      guard normalizedPath.hasPrefix(prefix) else { return nil }
      return String(normalizedPath.dropFirst(prefix.count))
    }
    var known: Set<String> = []
    for path in paths where !path.isEmpty {
      let normalizedPath = normalize(path)
      known.insert(normalizedPath)
      known.insert(normalize(name(path, in: folder)))
      if let rel = relativeToFolder(normalizedPath), !rel.isEmpty {
        known.insert(rel)
      }
    }
    let normalizedCandidate = normalize(candidate)
    if known.contains(normalizedCandidate) { return true }
    if let relCandidate = relativeToFolder(normalizedCandidate), known.contains(relCandidate) {
      return true
    }
    if let folder, !folder.isEmpty {
      let relCandidate = normalize(name(candidate, in: folder))
      if known.contains(relCandidate) { return true }
    }
    return false
  }

  private static func listedFilePaths(_ tool: ToolEntry) -> [String] {
    var paths = tool.locations.map(\.path)
    for case .diff(let diff) in tool.content { paths.append(diff.path) }
    return paths
  }

  /// The files it touches, each once, named within the project.
  private static func files(_ tool: ToolEntry, folder: String?) -> String? {
    var names: [String] = []
    for path in listedFilePaths(tool) where !path.isEmpty {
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
  /// Flat names can belong to other servers, and an agent's task title is its description.
  fileprivate var builtinApprovalTool: String? {
    guard toolKind == .other || toolKind == .execute else { return nil }
    if let template = titleTemplate {
      guard template.key == "codex.approval.mcpToolTitle", template.params["server"]?.stringValue == "kettu" else {
        return nil
      }
      return template.params["tool"]?.stringValue
    }
    let name = title.trimmingCharacters(in: .whitespaces)
    guard name.hasPrefix("kettu:") || name.hasPrefix("kettu：") || name.hasPrefix("mcp__kettu__"),
      !name.contains(where: \.isNewline),
      let call = SafeTextParsers.parseMcpToolTitle(name), call.server == "kettu",
      call.tool.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") })
    else { return nil }
    return call.tool
  }

  fileprivate var approvalTitleHint: ApprovalTitleHint? {
    guard titleTemplate == nil, toolKind == .other || toolKind == .execute else { return nil }
    if let ref = permission?.mcpTool ?? permission?.displayMcpTool {
      guard ref.server == "kettu", YuyuBrand.joinedToolName(title) == ref.tool, PluginToolName(ref.tool) == nil
      else { return nil }
      return .joined(ref.tool)
    }
    return toolKind == .other && title.contains("kettu.") ? .script(title) : nil
  }

  public var approvalTitle: String {
    builtinApprovalTool.map(builtinApprovalTitle) ?? titleTemplate?.text ?? approvalTitleHint?.shown ?? title
  }

  /// The title the request dock measures for one-step approval.
  public var approvalTitleForLayout: String {
    builtinApprovalTool.map(builtinApprovalTitle) ?? titleTemplate?.approvalLayoutText ?? title
  }

  /// A plain request still shows its subject when the user has to open it to answer.
  public var showsApprovalSubject: Bool {
    guard let permission else { return false }
    return !asksForAccess && question == nil && permission.questions?.isEmpty != false && permission.plan == nil
      && permission.elicitation == nil
  }

  /// Bind review to what the user can approve. Status and streamed output may change while waiting.
  public var permissionReviewKey: String {
    struct Review: Hashable {
      let kind: Kind
      let title: String
      let note: String?
      let locations: [Location]
      let input: String?
      let commandInput: String?
      let digest: InputDigest?
      let diffs: [ToolDiff]
      let access: [String]
      let permission: PendingPermission?
    }
    let diffs = content.compactMap { item -> ToolDiff? in
      guard case .diff(let diff) = item else { return nil }
      return diff
    }
    let review = Review(
      kind: toolKind, title: title, note: description, locations: locations,
      input: rawInput, commandInput: commandInput, digest: rawInputDigest, diffs: diffs, access: askedAccess,
      permission: permission)
    return DockScrollKey.make(requestKey: "\(id):\(permission?.requestId ?? "")", content: review)
  }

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
    entry: ThreadEntry, memberName: String, sessionId: String, requestedAt: Double,
    fallbackTitle: String, folder: String? = nil, builtinName: (String) -> String? = { _ in nil }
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
    func heading(_ title: String) -> String {
      if let name = tool.builtinApprovalTool { return builtinName(name) ?? tool.approvalTitle }
      if let shown = tool.approvalTitleHint?.shown { return shown }
      if tool.toolKind == .other, title.hasPrefix("mcp__"),
        let call = SafeTextParsers.parseMcpToolTitle(title),
        call.server != "kettu"
      {
        return "\(call.server): \(call.tool)"
      }
      return title
    }
    let subject = AskedSubject(tool, folder: folder)
    let canApprove =
      !lacksEditChanges
      && tool.effectivePermissionRisk != .destructive
      && !tool.asksForAccess
      && tool.askedAccess.isEmpty
      && !subject.hasDiff
      && subject.isWholeInLine
    self.init(
      memberName: memberName, sessionId: sessionId, entryId: tool.id, requestId: permission.requestId,
      title: tool.toolKind == .execute
        ? subject.line
        : subject.agentTitle.map { heading($0) } ?? subject.preview ?? fallbackTitle,
      requestedAt: requestedAt,
      approveOptionId: canApprove ? permission.options.first(where: { $0.kind == .allowOnce })?.id : nil,
      rejectOptionId: option(.rejectOnce, .rejectAlways), subject: subject)
  }

  /// Title for a non-plain tool request (elicitation form, plan, or question) on a Swarm card.
  /// Formats bare third-party `mcp__<server>__<tool>` titles without overriding questions or templates.
  public static func fallbackToolTitle(_ tool: ToolEntry, fallbackTitle: String) -> String {
    func trimmed(_ value: String?) -> String? {
      guard let text = value?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
      return text
    }
    if let question = trimmed(tool.question) ?? trimmed(tool.permission?.questions?.first?.question) {
      return question
    }
    if let templated = trimmed(tool.titleTemplate?.text) {
      return templated
    }
    guard let shown = trimmed(tool.displayTitle) else { return fallbackTitle }
    if tool.toolKind == .other, shown.hasPrefix("mcp__"),
      let call = SafeTextParsers.parseMcpToolTitle(shown),
      call.server != "kettu"
    {
      return "\(call.server): \(call.tool)"
    }
    return shown
  }
}
