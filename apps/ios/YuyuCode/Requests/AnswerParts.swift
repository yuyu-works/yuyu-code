import SwiftUI
import YuyuKit

// What every request is answered with, wherever it shows. Green lets it happen and red stops it,
// always in the same two places; how dangerous it is shows on the card and never changes what a
// button's color means. Nothing is chosen beforehand and nothing is answered by a swipe.

extension Palette {
  static let allowInk = Color(light: 0x12662F, dark: 0x6BD694)
  static let allowFill = Color(light: 0x22A05A, 0.2, dark: 0x3FBF86, 0.28)
  static let allowEdge = Color(light: 0x22A05A, 0.55, dark: 0x3FBF86, 0.55)
  static let denyInk = Color(light: 0xC4332E, dark: 0xFF7B72)
  static let denyFill = Color(light: 0xDC3F3A, 0.13, dark: 0xE5534B, 0.24)
  static let riskInk = Color(light: 0x8A6000, dark: 0xE0A92E)
  static let riskFill = Color(light: 0xE5A000, 0.16, dark: 0xE0A92E, 0.22)
  static let destroyFill = Color(light: 0xDC3F3A, 0.06, dark: 0xE5534B, 0.12)
  static let destroyTag = Color(light: 0xDC3F3A, 0.16, dark: 0xE5534B, 0.22)
  static let destroyEdge = Color(light: 0xDC3F3A, 0.28, dark: 0xE5534B, 0.28)
  /// The ground of what a request asks for, on a white card or drawer.
  static let askFill = Color(light: 0x000000, 0.045, dark: 0xFFFFFF, 0.045)
  /// A drawer that holds one thing to decide or pick from rather than cards.
  static let panel = Color(light: 0xFFFFFF, dark: 0x222225)
}

/// A capsule that answers: Deny, Allow once, or a choice that is neither.
struct AnswerCapsule: ButtonStyle {
  enum Tone { case allow, deny, blue, plain }

  let tone: Tone
  /// Allowing something destructive: the green stays, its fill goes.
  var outlined = false
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Typography.scaled(17, .semibold, relativeTo: .body, protected: true))
      .lineLimit(1)
      .minimumScaleFactor(0.78)
      .foregroundStyle(ink)
      .padding(.horizontal, 12)
      .frame(maxWidth: .infinity, minHeight: 50)
      .background(fill, in: Capsule())
      .overlay { if outlined { Capsule().strokeBorder(Palette.allowEdge, lineWidth: 1.2) } }
      .contentShape(Capsule())
      .opacity(configuration.isPressed ? 0.6 : isEnabled ? 1 : 0.45)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }

  private var ink: Color {
    switch tone {
    case .allow: Palette.allowInk
    case .deny: Palette.denyInk
    case .blue: Palette.primaryInk
    case .plain: Palette.ink
    }
  }

  private var fill: Color {
    if outlined { return .clear }
    return switch tone {
    case .allow: Palette.allowFill
    case .deny: Palette.denyFill
    case .blue: Palette.primaryBg
    case .plain: Palette.selected
    }
  }
}

/// An answer's icon and words.
struct AnswerTitle: View {
  let title: Text
  var icon: ImageResource?

  var body: some View {
    HStack(spacing: 7) {
      if let icon { Image(icon: icon).font(Typography.icon(16, .bold)) }
      title
    }
  }
}

/// Answers side by side, or one under the other where their words would not fit.
struct AnswerRow<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if typeSize.isAccessibilitySize {
      // The combined width can fit even when the longer answer overflows its half.
      AnswerPairLayout(horizontalSpacing: 10, mainFirstWhenStacked: false) { content }
    } else {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) { content }
        VStack(spacing: 8) { content }
      }
    }
  }
}

/// A quiet line under the answers: what else can be answered, named exactly.
struct AnswerLine: View {
  let title: Text
  var icon: ImageResource = .checkDouble
  let action: () -> Void
  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Image(icon: icon).font(Typography.icon(15)).foregroundStyle(Palette.ink3)
        title.multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
      }
      .font(Typography.scaled(15, relativeTo: .subheadline, protected: true))
      .foregroundStyle(Palette.ink2)
      .padding(.vertical, 6)
      .frame(maxWidth: .infinity, minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(PressScale(scale: 0.98))
    .opacity(isEnabled ? 1 : 0.45)
  }
}

/// A request's answers as every place shows them: the one that stops it on the left, the one that
/// lets it happen on the right, and the wider ones as lines under them.
struct RequestAnswers: View {
  let answers: [RequestAnswer]
  /// Says why nothing wider is offered.
  var askedEveryTime = false
  /// Right as an answer is given. Stays before the other closures, so that a trailing one is this.
  var given: () -> Void = {}
  /// Opens the request where it may be allowed; what would allow it is then not here.
  var open: (() -> Void)?
  /// Title on the open capsule when `open` is provided.
  var openTitle: Text = Text("Open")
  /// Shows first what an answer would allow, when that is not on screen; true when it did.
  var showsFirst: () -> Bool = { false }
  /// Checked right before firing an answer so a stale drawer cannot answer a newer request.
  var stillCurrent: () -> Bool = { true }
  var onStale: () -> Void = {}
  @Environment(\.requestFoldGate) private var foldGate
  @State private var confirming: RequestAnswer?

  var body: some View {
    let answers = open == nil ? answers : answers.filter { $0.missing == nil }
    let stops = answers.filter { $0.role == .decline }
    let allows = answers.filter { $0.role == .main }
    let wider = answers.filter { $0.role == .more || $0.role == .extra }
    let scrollBlocked = foldGate?.hasUnscrolledOverflow == true
    VStack(spacing: 2) {
      AnswerRow {
        ForEach(stops) { capsule($0, scrollBlocked: scrollBlocked) }
        ForEach(allows) { capsule($0, scrollBlocked: scrollBlocked) }
        if let open { OpenCapsule(title: openTitle, action: open) }
      }
      ForEach(wider) { answer in
        AnswerLine(title: answer.title, icon: answer.icon) { give(answer) }
          .disabled(answer.allows && scrollBlocked)
      }
      if askedEveryTime, wider.isEmpty, open == nil {
        Text("Asked every time. It can’t be always allowed.")
          .font(Typography.Role.facts.font(protected: true))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity, minHeight: 44)
      }
    }
    .confirmsMissing($confirming, given: given, stillCurrent: stillCurrent, onStale: onStale)
  }

  private func capsule(_ answer: RequestAnswer, scrollBlocked: Bool) -> some View {
    Button {
      give(answer)
    } label: {
      AnswerTitle(title: answer.title, icon: answer.icon)
    }
    .buttonStyle(AnswerCapsule(tone: answer.tone, outlined: answer.outlined))
    .disabled(answer.allows && scrollBlocked)
  }

  private func give(_ answer: RequestAnswer) {
    guard stillCurrent() else {
      onStale()
      return
    }
    if answer.allows {
      if foldGate?.revealIfFolded() == true { return }
      if showsFirst() { return }
    }
    guard answer.missing == nil else { return confirming = answer }
    given()
    answer.action()
  }
}

extension Array where Element == RequestAnswer {
  /// Wraps every answer closure so it refuses to fire if the active request changed since `opened`.
  func guarded(
    for opened: OpenedSubject,
    currentKey: @escaping () -> String,
    dismiss: @escaping () -> Void
  ) -> [RequestAnswer] {
    map { answer in
      var copy = answer
      let original = answer.action
      copy.action = {
        opened.performIfCurrent(currentRequestKey: currentKey(), dismiss: dismiss, send: original)
      }
      return copy
    }
  }
}

extension View {
  /// Asks once more before allowing what the computer did not send or cut short.
  func confirmsMissing(
    _ answer: Binding<RequestAnswer?>,
    given: @escaping () -> Void = {},
    stillCurrent: @escaping () -> Bool = { true },
    onStale: @escaping () -> Void = {}
  ) -> some View {
    alert(
      Text(verbatim: answer.wrappedValue?.missing?.missingWords ?? ""),
      isPresented: Binding(get: { answer.wrappedValue != nil }, set: { if !$0 { answer.wrappedValue = nil } }),
      presenting: answer.wrappedValue
    ) { answer in
      Button("Cancel", role: .cancel) {}
      Button("Allow anyway") {
        guard stillCurrent() else {
          onStale()
          return
        }
        given()
        answer.action()
      }
    } message: { answer in
      if answer.missing?.isCut == true {
        Text("The computer cut it off past 64 KiB, so you can’t see the rest.")
      } else {
        Text("You can't see what it will do.")
      }
    }
  }
}

/// What a request asks for, on the ground its risk gives it: nothing said when it is safe, a small
/// amber tag when it is risky, and the whole card red when it destroys something.
struct AskCard<Content: View>: View {
  let icon: ImageResource
  let title: Text
  var risk = PermissionRisk.safe
  @ViewBuilder let content: Content

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    let destroys = risk == .destructive
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Image(icon: icon).font(Typography.icon(16))
          .foregroundStyle(destroys ? Palette.denyInk : Palette.ink2)
          .frame(width: 18)
          .accessibilityHidden(true)
        title.font(Typography.scaled(16, .medium, relativeTo: .callout, protected: true)).foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
        RiskTag(risk: risk)
      }
      content
    }
    .padding(13)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(destroys ? Palette.destroyFill : Palette.askFill, in: shape)
    .overlay { if destroys { shape.strokeBorder(Palette.destroyEdge, lineWidth: 0.75) } }
    .environment(\.askRisk, risk)
    .yuyuProtectedSurface()
    .accessibilityElement(children: .contain)
  }
}

extension AskCard where Content == EmptyView {
  init(icon: ImageResource, title: Text, risk: PermissionRisk = .safe) {
    self.init(icon: icon, title: title, risk: risk) { EmptyView() }
  }
}

extension EnvironmentValues {
  @Entry fileprivate var askRisk = PermissionRisk.safe
  /// Shared fold gate for the enclosing approval card/dock so Allow expands folded sections first.
  @Entry var requestFoldGate: RequestFoldGate? = nil
}

struct RiskTag: View {
  let risk: PermissionRisk

  var body: some View {
    switch risk {
    case .safe: EmptyView()
    case .risky: tag(Text("Risky"), Palette.riskInk, Palette.riskFill)
    case .destructive: tag(Text("Destructive"), Palette.denyInk, Palette.destroyTag)
    }
  }

  private func tag(_ words: Text, _ ink: Color, _ fill: Color) -> some View {
    words.font(Typography.scaled(12, .semibold, relativeTo: .caption, protected: true)).foregroundStyle(ink)
      .lineLimit(1)
      .padding(.horizontal, 8)
      .frame(minHeight: 21)
      .background(fill, in: Capsule())
      .fixedSize()
  }
}

/// What an answer that runs a command asks of the text it is about, so it never runs what is folded.
struct AskGate: Equatable {
  /// All of the text is drawn; false until it is laid out.
  var isWhole = false
  private(set) var opens = 0

  /// Opens the text in place when not all of it is drawn; true when it did, so the answer waits.
  mutating func openFirst() -> Bool {
    guard !isWhole else { return false }
    opens += 1
    return true
  }
}

/// The command or path a request is about, as it will run. What is cut ends in "…", and Show all
/// under it opens the rest in place.
struct AskCode: View {
  let text: String
  /// Marks what would not show; off for an output, which allows nothing.
  var marks = true
  /// Told whether all of the text is drawn, and opens it when an answer asks.
  var gate: Binding<AskGate>?
  var lines = 6
  var size: CGFloat = 13
  var indent: CGFloat = 26
  /// When set, marks this code block for `AskedSpot` visibility queries with its `whole` state.
  var spotId: String? = nil
  /// When set, registers with the enclosing `RequestFoldGate` so Allow expands this block first.
  var foldId: String? = nil
  /// Reports whether all of the text is currently visible (not clipped, or expanded via Show all).
  var onWholeChange: ((Bool) -> Void)? = nil
  var onExpand: (() -> Void)? = nil
  @Environment(\.requestFoldGate) private var foldGate
  @State private var foldOwner = UUID()
  @State private var open = false
  @State private var shownSample = FoldHeightSample()
  @State private var wholeSample = FoldHeightSample()

  private var measureKey: String { "\(foldId ?? spotId ?? "")|\(text)" }
  private var shown: Double { shownSample.height(for: measureKey) }
  private var whole: Double { wholeSample.height(for: measureKey) }

  /// Text this long is cut for sure, so it is not laid out whole to find out.
  private var isLong: Bool { text.count > 4000 }
  private var isCut: Bool { isLong || (shown > 0 && whole > shown + 1) }
  private var isWhole: Bool {
    AskedSubject.isTextWhole(
      shownHeight: shown, wholeHeight: whole, isLong: isLong, isExpanded: open)
  }

  var body: some View {
    let key = measureKey
    let drawn = marks ? VisibleText.marked(text) : text
    let words = words(drawn)
    VStack(alignment: .leading, spacing: 0) {
      words.lineLimit(open ? nil : lines)
        .copies(text, drawnAs: drawn)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Keep `shown` at the collapsed height while expanded so collapsing flips `isWhole`
        // back to false synchronously without waiting for a scroll or second layout pass.
        .onGeometryChange(
          for: FoldHeightSample.self, of: { FoldHeightSample(key: key, height: Double($0.size.height)) }
        ) {
          if !open || shownSample.key != $0.key { shownSample = $0 }
        }
        .background(alignment: .top) {
          if !isLong {
            words.fixedSize(horizontal: false, vertical: true)
              .onGeometryChange(
                for: FoldHeightSample.self, of: { FoldHeightSample(key: key, height: Double($0.size.height)) }
              ) {
                wholeSample = $0
              }
              .hidden()
              .accessibilityHidden(true)
          }
        }
      if isCut || open {
        Button {
          withAnimation(.easeOut(duration: 0.2)) { open.toggle() }
        } label: {
          HStack(spacing: 4) {
            open ? Text("Show less") : Text("Show all")
            Image(icon: .chevronDown).font(Typography.icon(12)).rotationEffect(.degrees(open ? 180 : 0))
          }
          .font(Typography.scaled(13, .medium, relativeTo: .footnote, protected: true))
          .foregroundStyle(Palette.ink)
          .frame(minHeight: 36)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .onChange(of: isWhole, initial: true) { gate?.wrappedValue.isWhole = isWhole }
    .onChange(of: gate?.wrappedValue.opens) { withAnimation(.easeOut(duration: 0.2)) { open = true } }
    .padding(.leading, indent)
    .padding(.top, 7)
    .background {
      if let spotId { AskedSpot(requestId: spotId, whole: isWhole) }
    }
    .onChange(of: measureKey) { _, _ in
      open = false
      onWholeChange?(false)
      if let foldId {
        foldGate?.report(foldId, owner: foldOwner, whole: false) {
          withAnimation(.easeOut(duration: 0.2)) { open = true }
        }
      }
    }
    .onChange(of: foldId) { old, new in
      if let old { foldGate?.remove(old, owner: foldOwner) }
      open = false
      if let new {
        foldGate?.report(new, owner: foldOwner, whole: false) {
          withAnimation(.easeOut(duration: 0.2)) { open = true }
        }
      }
    }
    .onChange(of: open) { _, expanded in
      if expanded { onExpand?() }
    }
    .onChange(of: isWhole, initial: true) { _, next in
      onWholeChange?(next)
      if let foldId {
        foldGate?.report(foldId, owner: foldOwner, whole: next) {
          withAnimation(.easeOut(duration: 0.2)) { open = true }
        }
      }
    }
    .onDisappear {
      if let foldId { foldGate?.remove(foldId, owner: foldOwner) }
    }
  }

  private func words(_ drawn: String) -> some View {
    Text(verbatim: drawn)
      .font(Typography.mono(size, relativeTo: .footnote, protected: true))
      .foregroundStyle(Palette.ink2)
  }
}

extension View {
  /// Lets the text be selected; where marks stand in it, it is copied whole, without them.
  @ViewBuilder func copies(_ text: String, drawnAs drawn: String) -> some View {
    if text == drawn {
      textSelection(.enabled)
    } else {
      contextMenu {
        Button("Copy", image: .copy) { UIPasteboard.general.string = text }
      }
    }
  }
}

/// What a permission asks about, or that the computer did not send it.
struct AskSubject: View {
  let subject: AskedSubject
  var lines = 6
  var indent: CGFloat = 26
  var spotId: String? = nil
  var onWholeChange: ((Bool) -> Void)? = nil

  var body: some View {
    if let text = subject.reviewText {
      VStack(alignment: .leading, spacing: 0) {
        AskCode(text: text, lines: lines, indent: indent, spotId: spotId, onWholeChange: onWholeChange)
        if subject.isCut {
          AskFact(icon: .alertCircle, text: Text(verbatim: subject.cutWarning))
        }
      }
    } else if subject.isMissing {
      AskFact(icon: .alertCircle, text: Text(verbatim: subject.missingWords))
        .background { if let spotId { AskedSpot(requestId: spotId, whole: false) } }
    }
  }
}

/// What the agent says about its request, on lines that say whose words they are.
struct AgentWords: View {
  let words: [String]

  var body: some View {
    ForEach(Array(words.enumerated()), id: \.offset) { _, said in
      AskFact(icon: .message, text: Text("The agent says: \(VisibleText.marked(said))"), quiet: true)
    }
  }
}

struct DiffRequestDetails: View {
  let text: String

  var body: some View {
    Text(verbatim: VisibleText.marked(text))
      .font(Typography.mono(13, relativeTo: .footnote, protected: true))
      .foregroundStyle(Palette.ink)
      .frame(maxWidth: .infinity, alignment: .leading)
      .fixedSize(horizontal: false, vertical: true)
  }
}

/// All of what a permission asks about, opened from a line that has no room for it.
struct SubjectDrawer: View {
  let subject: AskedSubject
  /// Full per-file diffs when opened for an edit request whose preview was clipped or multi-file.
  var fileDiffs: [ToolEntry.FileDiff] = []
  /// The request's answers, for one that is not answered on the line itself.
  var answers: [RequestAnswer] = []
  /// Checked right before firing an answer so a stale drawer cannot answer a newer request.
  var stillCurrent: () -> Bool = { true }
  var onStale: () -> Void = {}
  var given: () -> Void = {}

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: title)
      ScrollView {
        VStack(alignment: .leading, spacing: 4) {
          if !fileDiffs.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
              if let details = subject.detailsBeyondDiff(fileDiffs) {
                DiffRequestDetails(text: details)
              }
              ForEach(fileDiffs) { file in
                if fileDiffs.count > 1 {
                  Text(verbatim: VisibleText.marked(file.name))
                    .font(Typography.mono(13, relativeTo: .footnote, protected: true))
                    .foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 4)
                    .accessibilityAddTraits(.isHeader)
                }
                ForEach(Array(file.segments.enumerated()), id: \.offset) { _, segment in
                  CompactDiff(segments: [segment], inset: 12)
                }
              }
            }
            .padding(.vertical, 4)
            if subject.isCut {
              AskFact(icon: .alertCircle, text: Text(verbatim: subject.cutWarning))
            }
          } else if let text = subject.reviewText {
            let drawn = VisibleText.marked(text)
            Text(verbatim: drawn)
              .font(Typography.mono(14, relativeTo: .subheadline, protected: true))
              .foregroundStyle(Palette.ink)
              .copies(text, drawnAs: drawn)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(13)
              .background(Palette.askFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            if subject.isCut {
              AskFact(icon: .alertCircle, text: Text(verbatim: subject.cutWarning))
            }
          } else if subject.isMissing {
            AskFact(icon: .alertCircle, text: Text(verbatim: subject.missingWords))
          } else {
            AskFact(icon: .code, text: Text(verbatim: subject.line))
          }
          if let reason = subject.reason {
            AskFact(icon: .shield, text: Text("Why it asks: \(VisibleText.marked(reason))"))
          }
          AgentWords(words: subject.agentWords)
          if !answers.isEmpty {
            RequestAnswers(answers: answers, given: given, stillCurrent: stillCurrent, onStale: onStale)
              .holdsAnswersWhileOpening()
              .padding(.top, 14)
          }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
      }
    }
    .environment(\.requestFoldGate, nil)
    .drawerHeight(fileDiffs.isEmpty ? .half(380, tall: 620) : .full, fill: Palette.panel)
    .yuyuProtectedSurface()
  }

  private var title: Text {
    if !fileDiffs.isEmpty {
      return fileDiffs.count > 1 ? Text("\(fileDiffs.count) files") : Text("File")
    }
    switch subject.kind {
    case .command: return Text("Command")
    case .file: return Text("File")
    case .address: return Text("Address")
    case .input: return Text("Input")
    }
  }
}

/// One thing to know before answering, in the color of the risk.
struct AskFact: View {
  let icon: ImageResource
  let text: Text
  var lines: Int?
  /// Never in the color of the risk, such as the agent's own reason.
  var quiet = false
  @Environment(\.askRisk) private var cardRisk

  private var risk: PermissionRisk { quiet ? .safe : cardRisk }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(icon: icon).font(Typography.icon(14)).frame(width: 18).accessibilityHidden(true)
      text.font(Typography.scaled(13, risk == .safe ? .regular : .medium, relativeTo: .footnote, protected: true))
        .lineLimit(lines)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .foregroundStyle(ink)
    .padding(.top, 7)
  }

  private var ink: Color {
    switch risk {
    case .safe: Palette.ink3
    case .risky: Palette.riskInk
    case .destructive: Palette.denyInk
    }
  }
}

/// Rows of what a request would change or start, inside its card.
struct AskRows<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { rows in
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
          row
            .frame(minHeight: 36)
            .overlay(alignment: .top) {
              if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5) }
            }
        }
      }
    }
    .font(Typography.scaled(14.5, relativeTo: .subheadline, protected: true))
    .padding(.leading, 26)
    .padding(.top, 5)
  }
}

extension ToolEntry {
  /// What a permission asks for in one line of plain text, its verb in the app's language rather
  /// than in the title the agent gave it.
  func askedLine(folder: String?) -> String {
    let subject = AskedSubject(self, folder: folder)
    let line = subject.line
    if subject.isMissing { return line }
    switch toolKind {
    case .execute: return String(localized: "Run \(line)")
    case .edit: return String(localized: "Edit \(line)")
    case .delete: return String(localized: "Delete \(line)")
    case .move: return String(localized: "Move \(line)")
    case .read: return String(localized: "Read file \(line)")
    case .fetch: return String(localized: "Fetch \(line)")
    default: return title.isEmpty ? line : approvalTitle
    }
  }
}

/// A permission in plain words: what kind of thing it does and what is always true of doing it.
/// The words are Kettu's own, read from the command itself, so an agent cannot dress up what it
/// asks for; the agent's reason is shown as its own line.
struct PermissionWords {
  let icon: ImageResource
  let title: Text
  /// What always follows from it, shown when the host says it is risky.
  var truth: (icon: ImageResource, text: Text)?

  static func of(_ tool: ToolEntry, folder: String?) -> PermissionWords {
    switch tool.toolKind {
    case .execute:
      return command(tool.rawInput ?? "")
    case .fetch:
      if let host = AskedSubject(tool).text.flatMap(URL.init(string:))?.host() {
        return .init(icon: .globe, title: Text("Open \(host)"))
      }
      return .init(icon: .globe, title: Text("Open a page"))
    case .edit: return .init(icon: .fileEdit, title: Text("Edit a file"))
    case .delete:
      return .init(
        icon: .trash, title: Text("Delete a file"), truth: (.alert, Text("It doesn’t go to the Trash")))
    case .move: return .init(icon: .fileEdit, title: Text("Move a file"))
    case .read: return .init(icon: .fileView, title: Text("Read a file"))
    case .search: return .init(icon: .search, title: Text("Search"))
    default: return .init(icon: tool.kindIcon, title: Text(verbatim: tool.approvalTitle))
    }
  }

  private static func command(_ command: String) -> PermissionWords {
    for (pattern, words) in known where command.contains(pattern) { return words() }
    return .init(icon: .terminal, title: Text("Run a command"))
  }

  /// The commands whose meaning does not depend on their arguments, the most destructive first.
  private static let known: [(Regex<Substring>, () -> PermissionWords)] = [
    (
      /\brm\s+(?:-\w+\s+)*\S/,
      { .init(icon: .trash, title: Text("Delete files"), truth: (.alert, Text("It can’t be undone"))) }
    ),
    (
      /\bgit\s+push\b[^|;&]*(?:\s-f\b|\s--force)/,
      {
        .init(
          icon: .upload, title: Text("Overwrite a branch on the server"),
          truth: (.alert, Text("It can drop commits others pushed")))
      }
    ),
    (
      /\bgit\s+(?:reset\s+--hard|clean\s+-\w*f|checkout\s+--\s)/,
      { .init(icon: .undo, title: Text("Throw away changes"), truth: (.alert, Text("Uncommitted work is lost"))) }
    ),
    (
      /\bgit\s+worktree\s+remove\b/,
      {
        .init(
          icon: .trash, title: Text("Remove a worktree"),
          truth: (.alert, Text("Uncommitted work in it is lost")))
      }
    ),
    (
      /\bgit\s+push\b/,
      {
        .init(
          icon: .upload, title: Text("Push a branch"), truth: (.eye, Text("Everyone in the repository will see it")))
      }
    ),
    (/\bgit\s+commit\b/, { .init(icon: .commit, title: Text("Commit changes")) }),
    (
      /\bgh\s+pr\s+merge\b/,
      { .init(icon: .merge, title: Text("Merge a pull request"), truth: (.eye, Text("It changes the shared branch"))) }
    ),
    (
      /\bgh\s+pr\s+create\b/,
      {
        .init(
          icon: .pr, title: Text("Open a pull request"), truth: (.eye, Text("Everyone in the repository will see it")))
      }
    ),
    (
      /\bsudo\s/,
      {
        .init(
          icon: .terminal, title: Text("Run a command as administrator"),
          truth: (.alert, Text("It can change anything on the computer")))
      }
    ),
    (
      /\b(?:npm|pnpm|yarn|bun)\s+publish\b/,
      { .init(icon: .package, title: Text("Publish a package"), truth: (.eye, Text("Everyone can install it"))) }
    ),
    (
      /\b(?:(?:npm|pnpm|yarn|bun|brew|pip3?|cargo|gem)\s+(?:install|add|i)\b|apt(?:-get)?\s+install\b)/,
      { .init(icon: .package, title: Text("Install packages")) }
    ),
    (
      /\b(?:npm|pnpm|yarn|bun|cargo|go|swift)\s+(?:run\s+)?test|\b(?:vitest|jest|pytest)\b/,
      { .init(icon: .test, title: Text("Run tests")) }
    ),
  ]
}
