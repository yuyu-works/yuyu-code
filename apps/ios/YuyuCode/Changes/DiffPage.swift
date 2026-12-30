import YuyuKit
import SwiftUI

/// One file's change as a compact unified diff: hunk headers, both line numbers, changed lines
/// tinted with a bar at the edge and their changed words marked darker.
/// Lines wrap, unchanged stretches fold away, and the arrows or a sideways swipe step to the
/// previous or next changed file.
struct DiffPage: View {
  let changes: DiffSet
  @State private var path: String
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(changes: DiffSet, path: String) {
    self.changes = changes
    _path = State(initialValue: path)
  }

  private var index: Int? { changes.files.firstIndex { $0.path == path } }
  private var file: ChangedFile? { index.map { changes.files[$0] } }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        summary
        if let file { DiffBody(changes: changes, file: file) }
      }
      .padding(.bottom, 24)
    }
    .id(path)
    .simultaneousGesture(
      DragGesture(minimumDistance: 40).onEnded { drag in
        let x = drag.translation.width
        guard abs(x) > abs(drag.translation.height) * 2, abs(x) > 80 else { return }
        step(x < 0 ? 1 : -1)
      }
    )
    .panelPage(Text(verbatim: FilePath.name(path)), subtitle: subtitle, gradient: false)
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button("Previous file", image: .chevronUp) { step(-1) }
          .disabled((index ?? 0) == 0)
      }
      YuyuToolbarSpacer(placement: .topBarTrailing)
      ToolbarItem(placement: .topBarTrailing) {
        Button("Next file", image: .chevronDown) { step(1) }
          .disabled((index ?? changes.files.count) >= changes.files.count - 1)
      }
    }
    .onChange(of: DiffLoadKey(file: file, generation: changes.generation), initial: true) {
      if let file { changes.open(file) }
    }
    .task(id: changes.host.state.isConnected) {
      if let file { changes.retryOnConnect(file) }
    }
    .sensoryFeedback(.selection, trigger: path)
  }

  /// The file's folder, the commit when the change is one's, and which file of the change it is.
  private var subtitle: String? {
    let folder = FilePath.folder(path)
    let place = index.map { String(localized: "\($0 + 1) of \(changes.files.count)") }
    let parts = [folder.isEmpty ? nil : folder, changes.commit.map { String($0.oid.prefix(7)) }, place]
      .compactMap(\.self)
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }

  private func step(_ by: Int) {
    guard let index, changes.files.indices.contains(index + by) else { return }
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { path = changes.files[index + by].path }
  }

  /// What happened to the file, and its line counts.
  private var summary: some View {
    HStack(spacing: 8) {
      if let file {
        ChangeLetter(status: file.status).frame(width: 14)
        Text(verbatim: file.status.label)
      }
      Spacer(minLength: 0)
      if let file, let counts = changes.counts(file) {
        DiffCounts(insertions: counts.insertions, deletions: counts.deletions)
      }
    }
    .font(Typography.scaled(13, relativeTo: .footnote))
    .foregroundStyle(Palette.ink3)
    .padding(.leading, 20)
    .padding(.trailing, 16)
    .frame(height: 34)
  }
}

/// A commit's diff: its files, read first, then each one's change against its first parent.
struct CommitDiffPage: View {
  @State private var changes: DiffSet
  @State private var retryAttempt = 0
  @State private var lastManualAttempt = 0
  /// The file to open on; the commit's first when nil.
  private let path: String?

  private struct LoadTrigger: Equatable {
    let connected: Bool
    let attempt: Int
  }

  init(host: HostModel, projectPath: String, commit: CommitSummary, path: String? = nil) {
    _changes = State(initialValue: DiffSet(host: host, projectPath: projectPath, commit: commit))
    self.path = path
  }

  var body: some View {
    Group {
      if let first = changes.files.first {
        DiffPage(changes: changes, path: changes.files.first { $0.path == path }?.path ?? first.path)
      } else if changes.loaded {
        PanelEmpty(
          icon: .branch, title: Text(changes.commit?.subject ?? ""),
          detail: Text("This commit changes no files."))
      } else if let failure = changes.failure {
        PanelEmpty(
          icon: .alert, title: Text("Couldn't read this commit"), detail: Text(failure)
        ) {
          Button("Try again") { retryAttempt += 1 }
        }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .background(Palette.app)
    .task(id: LoadTrigger(connected: changes.host.state.isConnected, attempt: retryAttempt)) {
      let manualRetry = retryAttempt != lastManualAttempt
      if manualRetry { lastManualAttempt = retryAttempt }
      guard manualRetry || changes.commitLoadState.shouldLoadCommit(connected: changes.host.state.isConnected) else {
        return
      }
      await changes.loadCommit(force: manualRetry)
    }
  }
}

/// The file's diff, every line a row of its own so a long diff draws only what is on screen.
private struct DiffBody: View {
  let changes: DiffSet
  let file: ChangedFile

  var body: some View {
    switch changes.diffs[file.path] {
    case .ready(let document):
      if document.isPartialPatch {
        Text("File exceeds 1 MB — showing changed hunks only.", tableName: "Yuyu")
          .font(.footnote)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
          .padding(.vertical, 8)
          .background(Palette.subtle)
      }
      UnifiedDiffRows(document: document, revealed: changes.revealed[file.path] ?? []) {
        changes.reveal($0, in: file.path)
      }
    case .binary:
      message(Text("A binary file's change is not shown."))
    case .tooLarge(let reason):
      switch reason {
      case .diffTooLarge:
        message(Text("The diff exceeds the 256 KB preview limit.", tableName: "Yuyu"))
      case .longLines:
        message(Text("This change includes lines over 4,000 characters, such as a minified file.", tableName: "Yuyu"))
      case .fileTooLarge:
        message(Text("One side of this change is over 1 MB, so it is only described here."))
      }
    case .failed(let text):
      PanelEmpty(icon: .alert, title: Text("Couldn't show this change"), detail: Text(text)) {
        Button("Try again") { changes.open(file, force: true) }
      }
    case .loading, nil:
      ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 60)
    }
  }

  private func message(_ text: Text) -> some View {
    text
      .font(.subheadline)
      .foregroundStyle(.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 16)
      .padding(.vertical, 14)
  }
}

/// One file's unified diff rows: hunk headers, dual line numbers, syntax-highlighted diff lines,
/// and collapsible unchanged stretches.
struct UnifiedDiffRows: View {
  let document: DiffDocument
  let revealed: Set<Int>
  let reveal: (Int) -> Void

  /// Lines shown per batch so very long patches never lay out every row at once.
  static let batchSize = 200
  @State private var lineLimit = Self.batchSize
  @AppStorage(TextSizeChoice.codeKey) private var codeTextSize = TextSizeChoice.followsInterface
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private enum Row: Identifiable {
    case empty
    case hunk(Int, header: String)
    case line(Int)
    /// Hidden unchanged lines: above a hunk, or below the last one.
    case gap(Int, count: Int)
    /// Remaining lines held back until the user expands the next batch.
    case more(remaining: Int)

    var id: String {
      switch self {
      case .empty: "m"
      case .hunk(let index, _): "h\(index)"
      case .line(let index): "l\(index)"
      case .gap(let index, _): "g\(index)"
      case .more: "more"
      }
    }
  }

  private var numberWidth: CGFloat {
    let digits = String(document.diff.maxLineNumber).count
    return digits <= 4 ? 26 : CGFloat(digits) * 7
  }

  var body: some View {
    ForEach(rows) { view($0) }
  }

  private var rows: [Row] {
    let diff = document.diff
    guard !diff.hunks.isEmpty else { return [.empty] }
    var rows: [Row] = []
    var emittedLines = 0
    var totalLines = 0
    func appendLines(_ range: Range<Int>) {
      totalLines += range.count
      for index in range where emittedLines < lineLimit {
        rows.append(.line(index))
        emittedLines += 1
      }
    }
    for (index, hunk) in diff.hunks.enumerated() {
      let gap = diff.gap(before: index)
      if revealed.contains(index) {
        appendLines(gap)
      } else {
        if !gap.isEmpty && emittedLines < lineLimit { rows.append(.gap(index, count: gap.count)) }
        if emittedLines < lineLimit { rows.append(.hunk(index, header: hunk.header)) }
      }
      appendLines(hunk.range)
    }
    let rest = diff.trailingGap
    if revealed.contains(diff.hunks.count) {
      appendLines(rest)
    } else if !rest.isEmpty && emittedLines < lineLimit {
      rows.append(.gap(diff.hunks.count, count: rest.count))
    }
    if totalLines > emittedLines {
      rows.append(.more(remaining: totalLines - emittedLines))
    }
    return rows
  }

  @ViewBuilder private func view(_ row: Row) -> some View {
    switch row {
    case .empty:
      Text("Both sides of this file are the same now.")
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    case .hunk(_, let header):
      let _ = dynamicTypeSize
      let codeTraits = TextSizeChoice.effectiveTraits(codeTextSize)
      let gutter = DiffLineRow.gutterWidth(numberWidth, codeTraits: codeTraits)
      Text(verbatim: header)
        .font(Typography.codeMono(11, relativeTo: .caption2, traits: codeTraits))
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .padding(.leading, gutter)
        .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading)
        .background(Palette.subtle)
    case .line(let index):
      DiffLineRow(
        line: document.diff.lines[index],
        text: document.text(index),
        numberWidth: numberWidth
      )
    case .gap(let index, let count):
      let _ = dynamicTypeSize
      let gutter = DiffLineRow.gutterWidth(numberWidth, codeTraits: TextSizeChoice.effectiveTraits(codeTextSize))
      Button {
        reveal(index)
      } label: {
        HStack(spacing: 7) {
          Image(icon: .upDown).font(Typography.icon(15))
          Text("Show ^[\(count) unchanged line](inflect: true)")
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.leading, gutter)
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    case .more(let remaining):
      Button {
        lineLimit += Self.batchSize
      } label: {
        Text("Show more (\(remaining) lines left)", tableName: "Yuyu")
          .font(.footnote.weight(.medium))
          .foregroundStyle(Palette.control)
          .frame(maxWidth: .infinity, minHeight: 38, alignment: .center)
          .background(Palette.subtle)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
  }
}

/// One line of a diff: its old and new numbers, its sign, its colored text wrapped, and a changed
/// line's tint and bar at the edge.
private struct DiffLineRow: View {
  let line: DiffLine
  let text: AttributedString
  var numberWidth: CGFloat = 26

  @AppStorage(TextSizeChoice.codeKey) private var codeTextSize = TextSizeChoice.followsInterface
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  /// Where the code starts: the edge, two number columns and the sign.
  static func gutterWidth(_ numberWidth: CGFloat, codeTraits: UITraitCollection?) -> CGFloat {
    let scale = numScale(codeTraits: codeTraits)
    return (numberWidth * 2 + 15) * scale
  }

  private static func numScale(codeTraits: UITraitCollection?) -> CGFloat {
    let pt = Typography.codeMonoUI(10.5, like: .caption2, traits: codeTraits).pointSize
    return max(1, pt / 10.5)
  }

  private var color: Color { line.kind == .added ? Palette.ghOpen : Palette.ghClosed }

  var body: some View {
    let _ = dynamicTypeSize
    let codeTraits = TextSizeChoice.effectiveTraits(codeTextSize)
    let scale = Self.numScale(codeTraits: codeTraits)
    let numFont = Typography.codeMono(10.5, relativeTo: .caption2, traits: codeTraits)
    let lineFont = Typography.codeMono(12, relativeTo: .footnote, traits: codeTraits)
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline, spacing: 0) {
        Text(verbatim: line.oldNumber.map(String.init) ?? "").frame(width: numberWidth * scale, alignment: .trailing)
        Text(verbatim: line.newNumber.map(String.init) ?? "").frame(width: numberWidth * scale, alignment: .trailing)
        Text(verbatim: line.kind == .added ? "+" : line.kind == .removed ? "\u{2212}" : " ")
          .foregroundStyle(line.kind == .context ? AnyShapeStyle(.tertiary) : AnyShapeStyle(color))
          .frame(width: 15 * scale, alignment: .trailing)
        Text(text.characters.isEmpty ? AttributedString(" ") : text)
          .font(lineFont)
          .padding(.leading, 5)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      if line.noNewlineAtEndOfFile {
        Text(verbatim: "\\ No newline at end of file")
          .font(numFont)
          .foregroundStyle(.tertiary)
          .padding(.leading, (numberWidth * 2 + 15) * scale + 5)
          .padding(.top, 1)
      }
    }
    .font(numFont)
    .foregroundStyle(.tertiary)
    .padding(.vertical, 1.5)
    .padding(.leading, 3)
    .padding(.trailing, 10)
    .background(tint)
    .overlay(alignment: .leading) {
      if line.kind != .context { Rectangle().fill(color).frame(width: 3) }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
    .accessibilityValue(Text(line.text))
  }

  private var tint: Color {
    switch line.kind {
    case .added: Palette.diffAdd
    case .removed: Palette.diffDel
    case .context: .clear
    }
  }

  private var label: Text {
    switch line.kind {
    case .added: Text("Added line \(line.newNumber ?? 0)")
    case .removed: Text("Removed line \(line.oldNumber ?? 0)")
    case .context: Text("Line \(line.newNumber ?? 0)")
    }
  }
}
