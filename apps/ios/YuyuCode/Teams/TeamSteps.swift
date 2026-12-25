import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit
import YuyuKit

// What the pages are made of on which a device comes to a team: the mark of the two devices, what to look over, the
// digits and the code, and the question before something is gone. They keep to the built-in colors, show nothing in
// the app switcher, and take no tap that was meant for the page before.

/// One step on a page of its own. The mark and the title stay put from step to step.
struct TeamStep<Content: View, Actions: View>: View {
  /// Nil for a page that is filled in, which has no mark.
  let reach: PairingReach.State?
  /// What is at the other end.
  var other = ImageResource.phone
  let title: String
  var text: String?
  /// The small line above the buttons.
  var note: String?
  /// The system asks for Face ID over the page.
  var isAsking = false
  var back: (() -> Void)?
  @ViewBuilder let content: () -> Content
  @ViewBuilder let actions: () -> Actions
  @Environment(\.dynamicTypeSize) private var textSize
  /// What the keyboard leaves of the page.
  @State private var height = CGFloat.infinity
  @State private var buttonsHeight: CGFloat = 0

  var body: some View {
    // On a small screen and in the largest type, everything moves closer together.
    let isShort = height < 700 || textSize.isAccessibilitySize
    // Where the buttons would take up most of the page, they scroll along, and so does Back.
    let isLong = buttonsHeight > height / 2
    // With the keyboard open on a small screen, the title goes next to Back.
    let hasBar = reach == nil && height < 400 && !isLong && !textSize.isAccessibilitySize
    StartPage(width: 480) {
      VStack(spacing: 0) {
        if hasBar {
          if let text {
            Text(verbatim: text)
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, 24)
          }
        } else {
          StartCenterHead(title: Text(verbatim: title), detail: text.map { Text(verbatim: $0) }) {
            if let reach { PairingReach(state: reach, other: other, size: isShort ? 48 : 60) }
          }
        }
        VStack(spacing: 0) { content() }
          .environment(\.isShortPage, isShort)
          .padding(.horizontal, 20)
          .padding(.top, hasBar ? 12 : isShort ? 16 : 24)
        if isLong { buttons.padding(.horizontal, 20).padding(.top, 24).id(TeamStepPart.buttons) }
      }
      .padding(.top, hasBar ? 52 : reach == nil ? (isShort ? 36 : 48) : (isShort ? 24 : 64))
      .overlay(alignment: .topLeading) { if isLong { backButton } }
    } actions: {
      if !isLong { buttons }
    }
    .overlay(alignment: .top) {
      // What scrolls away fades out below the clock, or below the title next to Back, as it does above the buttons.
      let ground = Palette.app
      VStack(spacing: 0) {
        ground
        LinearGradient(colors: [ground, ground.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 14)
      }
      .ignoresSafeArea(edges: .top)
      .frame(height: hasBar ? 62 : 14)
      .allowsHitTesting(false)
    }
    .overlay(alignment: .top) {
      if hasBar {
        Text(verbatim: title)
          .font(.headline)
          .lineLimit(2)
          .minimumScaleFactor(0.8)
          .multilineTextAlignment(.center)
          .frame(height: 44)
          .padding(.horizontal, 64)
          .padding(.top, 4)
          .accessibilityAddTraits(.isHeader)
      }
    }
    .overlay(alignment: .topLeading) { if !isLong { backButton } }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      height = $0
    }
    .preference(key: TeamStepTitle.self, value: title)
    .modifier(HiddenInAppSwitcher(isAsking: isAsking))
  }

  private var buttons: some View {
    VStack(spacing: 10) {
      if let note { TeamStepNote(text: note) }
      actions()
    }
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      buttonsHeight = $0
    }
  }

  @ViewBuilder private var backButton: some View {
    if let back { TeamStepBack(action: back) }
  }
}

/// What a step's page scrolls to by itself.
enum TeamStepPart: Hashable { case remarks, buttons }

/// The title of the step at hand.
struct TeamStepTitle: PreferenceKey {
  static let defaultValue = ""
  static func reduce(value: inout String, nextValue: () -> String) { if value.isEmpty { value = nextValue() } }
}

extension EnvironmentValues {
  /// Whether a step's page has little room, on a small screen or in the largest type.
  @Entry var isShortPage = false
}

extension TeamStep where Content == EmptyView {
  init(
    reach: PairingReach.State?, other: ImageResource = .phone, title: String, text: String? = nil, note: String? = nil,
    back: (() -> Void)? = nil, @ViewBuilder actions: @escaping () -> Actions
  ) {
    self.init(
      reach: reach, other: other, title: title, text: text, note: note, back: back, content: { EmptyView() },
      actions: actions)
  }
}

/// Back, which is the same as leaving it for later.
struct TeamStepBack: View {
  let action: () -> Void

  var body: some View {
    GlassButton(.back, label: "Back", action: action).padding(.leading, 16).padding(.top, 4)
  }
}

/// How long there is, or what keeps it from going on.
struct TeamStepNote: View {
  let text: String
  var ink = Palette.ink3
  /// Read out when it changes. A countdown is not, since it reads itself out where that matters.
  var isAnnounced = true
  /// Read out when it shows up as well, as what went wrong is.
  var isNews = false

  var body: some View {
    Text(verbatim: text)
      .font(Typography.facts)
      .foregroundStyle(ink)
      .multilineTextAlignment(.center)
      .fixedSize(horizontal: false, vertical: true)
      .onChange(of: text, initial: isNews || ink == Palette.danger) {
        if isAnnounced { AccessibilityNotification.Announcement(text).post() }
      }
  }
}

/// A wide button that takes no press right after it appeared, since that was meant for what stood there before it.
struct SteadyButton: View {
  let title: String
  var icon: ImageResource?
  var kind = YuyuButtonStyle.Kind.secondary
  let action: () -> Void
  @State private var shownAt = Date.distantFuture

  var body: some View {
    WideButton(title: title, icon: icon, kind: kind) {
      if Date.now.timeIntervalSince(shownAt) >= 0.5 { action() }
    }
    .onAppear { shownAt = .now }
  }
}

/// A quiet button under the others.
struct SteadyTextButton: View {
  let title: String
  let action: () -> Void
  @State private var shownAt = Date.distantFuture

  var body: some View {
    Button {
      if Date.now.timeIntervalSince(shownAt) >= 0.5 { action() }
    } label: {
      Text(verbatim: title).foregroundStyle(Palette.ink2)
    }
    .buttonStyle(.startText)
    .onAppear { shownAt = .now }
  }
}

// MARK: - What to look over

/// Something to look over before anybody gets in.
struct TeamFact: Identifiable {
  enum Value {
    case text(String)
    case fingerprint(String)
  }

  let name: String
  let value: Value
  var icon: ImageResource?
  /// A small line under it.
  var note: String?

  var id: String { name }

  init(_ name: String, _ value: String, icon: ImageResource? = nil, note: String? = nil) {
    (self.name, self.value, self.icon, self.note) = (name, .text(value), icon, note)
  }

  init(_ name: String, fingerprint: String, note: String? = nil) {
    (self.name, value, self.note) = (name, .fingerprint(fingerprint), note)
  }
}

struct TeamFacts: View {
  let facts: [TeamFact]

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(facts.enumerated()), id: \.offset) { index, fact in
        if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 16) }
        row(fact)
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          .accessibilityElement(children: .combine)
      }
    }
    .font(.subheadline)
    .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
  }

  private func row(_ fact: TeamFact) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      switch fact.value {
      case .text(let value):
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 12) {
            name(of: fact).fixedSize()
            Spacer(minLength: 0)
            Text(verbatim: value).fontWeight(.medium).fixedSize()
          }
          VStack(alignment: .leading, spacing: 4) {
            name(of: fact)
            Text(verbatim: value).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(Palette.ink)
      case .fingerprint(let text):
        name(of: fact)
        TeamFingerprint(text: text)
      }
      if let note = fact.note {
        Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func name(of fact: TeamFact) -> some View {
    HStack(spacing: 10) {
      if let icon = fact.icon {
        Image(icon: icon).font(.system(size: 18)).frame(width: 22).accessibilityHidden(true)
      }
      Text(verbatim: fact.name)
    }
    .foregroundStyle(fact.icon == nil ? Palette.ink2 : Palette.ink)
  }
}

/// Rows to choose one of on a page of its own.
struct TeamChoices<Item: Identifiable, Label: View>: View {
  let items: [Item]
  let pick: (Item) -> Void
  /// The mark and the words of a row.
  @ViewBuilder let label: (Item) -> Label

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
        if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 62) }
        Button {
          pick(item)
        } label: {
          HStack(spacing: 12) {
            label(item)
            Spacer(minLength: 0)
            Image(icon: .chevronRight).font(Typography.icon(14, .semibold)).foregroundStyle(Palette.faint)
              .accessibilityHidden(true)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 12)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
      }
    }
    .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
  }
}

/// The fingerprint of a device's keys, three groups a line.
struct TeamFingerprint: View {
  let text: String
  var size: CGFloat = 14
  var alignment = HorizontalAlignment.leading

  var body: some View {
    let groups = text.split(separator: " ").map(String.init)
    VStack(alignment: alignment, spacing: 5) {
      ForEach(Array(stride(from: 0, to: groups.count, by: 3)), id: \.self) { start in
        Text(verbatim: groups[start..<min(start + 3, groups.count)].joined(separator: "  "))
      }
    }
    .font(Typography.mono(size, relativeTo: .subheadline))
    .foregroundStyle(Palette.ink)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: groups.map(\.spelledOut).joined(separator: "; ")))
  }
}

extension String {
  /// Digit by digit, for a screen reader.
  var spelledOut: String { map(String.init).joined(separator: ", ") }

  /// The first two groups of a fingerprint, which tell devices in a list apart.
  var fingerprintStart: String { split(separator: " ").prefix(2).joined(separator: " ") }
}

// MARK: - The code and the digits

/// A code to scan, black on white in both themes, with the screen as bright as it gets.
struct TeamCode: View {
  /// Nil until there is one.
  let code: String?
  @Environment(\.isShortPage) private var isShort

  var body: some View {
    let side: CGFloat = isShort ? 160 : 208
    ZStack {
      if let image = code.flatMap(Self.image) {
        Image(image, scale: 1, label: Text("Approval code. Scan it with your other device.", tableName: "Yuyu"))
          .interpolation(.none)
          .resizable()
      } else {
        // The card is white in the dark too.
        DotMatrix(phase: .chase, size: 18, tint: .gray).accessibilityLabel(Text("Loading"))
      }
    }
    .frame(width: side, height: side)
    .padding(isShort ? 14 : 20)
    .background(.white, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))
    .shadow(color: .black.opacity(0.06), radius: 12, y: 6)
    .modifier(LitScreen(isBright: code != nil))
  }

  private static func image(of text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "L"
    return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
  }
}

/// This phone's digits, one group a line, for its user to read out or to fill in elsewhere.
struct TeamDigitsCard: View {
  let digits: TeamDigits
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.isShortPage) private var isShort
  @State private var isShown = false

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(digits.groups.enumerated()), id: \.offset) { index, group in
        if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 20) }
        let layout =
          textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 16))
        layout {
          Text(verbatim: yuyuText("Group \(index + 1)"))
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .frame(minWidth: 64, alignment: .leading)
          Text(verbatim: group)
            .font(Typography.mono(isShort ? 30 : 34, relativeTo: .largeTitle))
            .tracking(2)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, isShort ? 9 : 12)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(yuyuText("Group \(index + 1)")), \(group.spelledOut)"))
      }
    }
    .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    .opacity(isShown ? 1 : 0)
    .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { isShown = true } }
    .modifier(LitScreen())
  }
}

/// What is waited for, after four dots that go on for as long as it takes.
struct TeamWaitLine: View {
  let text: String

  var body: some View {
    HStack(spacing: 10) {
      PairingDots(isLit: true).accessibilityHidden(true)
      Text(verbatim: text)
        .font(Typography.facts)
        .foregroundStyle(Palette.ink2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.top, 18)
  }
}

/// Keeps the screen on while there is something on it to scan or to read out.
struct LitScreen: ViewModifier {
  /// As bright as it gets too, and as it was once the user goes on.
  var isBright = false
  @Environment(\.scenePhase) private var phase
  @State private var before: CGFloat?

  func body(content: Content) -> some View {
    content
      .onChange(of: isBright && phase == .active, initial: true) { _, isBright in
        if isBright { brighten() } else { dim() }
      }
      .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
      .onDisappear {
        UIApplication.shared.isIdleTimerDisabled = false
        dim()
      }
  }

  private var screen: UIScreen? {
    UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.screen }.first
  }

  private func brighten() {
    guard before == nil, let screen else { return }
    before = screen.brightness
    screen.brightness = 1
  }

  private func dim() {
    guard let before else { return }
    screen?.brightness = before
    self.before = nil
  }
}

// MARK: - How long there is

extension Date {
  /// "47 hours left", "10 minutes left". It never says that there is none, which is for the server to say.
  func timeLeft(from now: Date) -> String {
    let seconds = max(timeIntervalSince(now), 1)
    if seconds >= 3600 { return yuyuText("\(Int(seconds / 3600)) hours left") }
    return yuyuText("\(Int((seconds / 60).rounded(.up))) minutes left")
  }

  /// "9 min left", for the end of a line.
  func minutesLeft(from now: Date) -> String {
    yuyuText("\(max(Int((timeIntervalSince(now) / 60).rounded(.up)), 1)) min left")
  }
}

/// What changes with the time that is left. It is read out at three minutes and at one.
struct TeamCountdown<Content: View>: View {
  let until: Date
  @ViewBuilder let content: (Date) -> Content

  var body: some View {
    TimelineView(.periodic(from: .now, by: 5)) { context in
      let minutes = Int((until.timeIntervalSince(context.date) / 60).rounded(.up))
      content(context.date)
        .onChange(of: minutes) {
          guard minutes == 3 || minutes == 1 else { return }
          AccessibilityNotification.Announcement(until.timeLeft(from: context.date)).post()
        }
    }
  }
}

// MARK: - The question before something is gone

/// What is asked before a device or a team is gone from here, on a card over the page.
struct TeamQuestion {
  let title: String
  let text: String
  let action: String
  var kind = YuyuButtonStyle.Kind.danger
  var cancel = String(localized: "Cancel")
  /// The page that is asked from shows how it goes on.
  let perform: () -> Void
}

extension View {
  func teamQuestion(_ question: Binding<TeamQuestion?>) -> some View {
    modifier(TeamQuestionCover(question: question))
  }
}

private struct TeamQuestionCover: ViewModifier {
  @Binding var question: TeamQuestion?

  func body(content: Content) -> some View {
    content.fullScreenCover(isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } })) {
      if let question {
        TeamQuestionCard(question: question) { self.question = nil }
          .presentationBackground(.clear)
          .yuyuProtectedSurface()
      }
    }
    // It comes over the page and not up from below.
    .transaction(value: question != nil) { $0.disablesAnimations = true }
  }
}

private struct TeamQuestionCard: View {
  let question: TeamQuestion
  let close: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var isShown = false

  var body: some View {
    let buttons =
      textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
    ZStack {
      Palette.scrim.ignoresSafeArea()
      ViewThatFits(in: .vertical) {
        card(buttons)
        ScrollView { card(buttons) }
      }
      .frame(maxWidth: 340)
      .padding(24)
    }
    .opacity(isShown ? 1 : 0)
    .onAppear { withAnimation(.easeOut(duration: 0.15)) { isShown = true } }
    .modifier(HiddenInAppSwitcher())
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape, close)
  }

  private func card(_ buttons: AnyLayout) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(verbatim: question.title).font(.headline).foregroundStyle(Palette.ink).accessibilityAddTraits(.isHeader)
      Text(verbatim: question.text).font(.subheadline).foregroundStyle(Palette.ink2).padding(.top, 8)
      buttons {
        WideButton(title: question.cancel, action: close)
        SteadyButton(title: question.action, kind: question.kind) {
          close()
          question.perform()
        }
      }
      .padding(.top, 20)
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(20)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
  }
}
