import SwiftUI
import YuyuKit

// What the page's parts are drawn with: its colors, the small bars, the pickers over the lists,
// the cards and the horizontal scrub of a chart.

extension Palette {
  /// The statistics' cards, a shade off the page.
  static let usageWell = Color(light: 0xF8F8F9, dark: 0x1C1C1F)
  static let usageWarn = Color(light: 0xA96F00, dark: 0xE0B04A)
  static let usageBad = Color(light: 0xCF352F, dark: 0xEE7A74)

  /// A kind of token: cache read, cache write, input, output, reasoning.
  static func usagePart(_ index: Int) -> Color { usageParts[min(index, usageParts.count - 1)] }
  private static let usageParts: [Color] = [
    Color(light: 0x2A78D6, dark: 0x3987E5), Color(light: 0x82AEE7, dark: 0x2C5A92),
    Color(light: 0x1BAF7A, dark: 0x199E70), Color(light: 0xEB6834, dark: 0xE0672F),
    Color(light: 0x7C3AED, dark: 0xA78BFA),
  ]

  /// A day's shade in the activity.
  static func usageHeat(_ level: Int) -> Color {
    guard level > 0 else { return usageHeatNone }
    return usageHeatSteps[min(level, 4) - 1]
  }
  private static let usageHeatNone = Color(light: 0x141A22, 0.06, dark: 0xFFFFFF, 0.07)
  private static let usageHeatSteps: [Color] = [
    Color(light: 0xFEE1D5, dark: 0x513021), Color(light: 0xFDBBA1, dark: 0x824223),
    Color(light: 0xFC8C60, dark: 0xBC5726), Color(light: 0xFA5615, dark: 0xFA6E28),
  ]

  static func quota(_ tone: QuotaWindow.Tone) -> Color {
    switch tone {
    case .idle, .ok: limitOk
    case .warn: limitWarn
    case .bad: limitBad
    }
  }
}

extension View {
  /// Asks a `ViewThatFits` for `width` points at the default text size, more at a larger one, and
  /// takes what there is. A narrow window or large text then goes on to the next layout.
  func usageRoom(_ width: CGFloat) -> some View {
    let grown = Typography.scale(.systemFont(ofSize: 100), like: .footnote).pointSize / 100
    return frame(minWidth: 0, idealWidth: width * grown, maxWidth: .infinity)
  }
}

/// A filter that is on, with a cross that takes it off.
struct UsageChip<Label: View>: View {
  let off: () -> Void
  @ViewBuilder var label: Label

  var body: some View {
    Button(action: off) {
      HStack(spacing: 6) {
        label
        Image(icon: .close).font(Typography.icon(12, .medium)).opacity(0.7)
      }
      .font(Typography.scaled(14, relativeTo: .subheadline)).tracking(-0.14).lineLimit(1)
      .foregroundStyle(Palette.primaryInk)
      .padding(.horizontal, 10)
      .frame(minHeight: 34)
      .background(Palette.primaryBg, in: Capsule())
      .padding(.vertical, 5)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint(Text("Takes the filter off"))
  }
}

/// Keep the standard segmented control's gestures and motion, sizing it to its labels.
struct UsageSegments<Value: Hashable, Label: View>: View {
  @Binding var selection: Value
  let options: [Value]
  let height: CGFloat
  let inset: CGFloat
  @ViewBuilder let label: (Value) -> Label

  var body: some View {
    ViewThatFits(in: .horizontal) {
      control(columns: nil).fixedSize(horizontal: true, vertical: false)
      control(columns: 1)
    }
  }

  private func control(columns: Int?) -> some View {
    Segmented(
      selection: $selection, options: options, small: true, track: UsageStyle.track(),
      height: height - 4, columns: columns, radius: 7, thumb: UsageStyle.pair(0xffffff, 0x4b4b50)
    ) { option in
      label(option).lineLimit(nil).minimumScaleFactor(1)
        .padding(.horizontal, inset - 6)
    }
  }
}

/// A statistics card: its title and what it is of, or the values under the finger.
struct UsageCard<Head: View, Content: View>: View {
  let title: Text
  var inlineHead = false
  @ViewBuilder var head: Head
  @ViewBuilder var content: Content

  private var heading: some View {
    title.font(Typography.scaled(16, .semibold, relativeTo: .callout)).tracking(-0.32)
      .foregroundStyle(Palette.ink).accessibilityAddTraits(.isHeader)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) {
          heading
          if !inlineHead { Spacer(minLength: 0) }
          head
        }
        VStack(alignment: .leading, spacing: 8) {
          heading
          HStack(spacing: 10) { head }
        }
      }
      .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
      content
    }
    .padding(.horizontal, 18).padding(.vertical, 15)
    .frame(maxWidth: .infinity, alignment: .leading)
    .usageSurface(22)
    .padding(.bottom, 10)
  }
}

/// What a card is of, at the end of its title.
struct UsageMeta: View {
  let text: Text

  var body: some View {
    text.font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1).minimumScaleFactor(0.65)
  }
}

/// The bar under the finger: its time, then its value.
struct UsageRead: View {
  let name: String
  let value: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Text(verbatim: name).font(Typography.facts).foregroundStyle(Palette.ink2)
      UsageNumber.text(value, 15)
        .foregroundStyle(Palette.ink)
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

/// A note at the end of a part.
struct UsageEndNote: View {
  let text: Text

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 7) {
      Image(icon: .info).font(Typography.icon(14)).foregroundStyle(Palette.faint)
      text.font(Typography.scaled(12.5, relativeTo: .caption)).lineSpacing(2.5).foregroundStyle(Palette.ink3)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, 2)
    .padding(.top, 14)
    .accessibilityElement(children: .combine)
  }
}

/// A part with nothing to show: what is missing, and the button that helps.
struct UsageNothing<Action: View>: View {
  let icon: ImageResource
  let title: Text
  let note: Text
  @ViewBuilder var action: Action

  var body: some View {
    VStack(spacing: 0) {
      Image(icon: icon).font(Typography.icon(24)).foregroundStyle(Palette.ink2)
        .frame(width: 52, height: 52)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      title.font(Typography.scaled(17, .semibold, relativeTo: .headline)).tracking(-0.34)
        .foregroundStyle(Palette.ink).multilineTextAlignment(.center)
        .padding(.top, 15).padding(.bottom, 9)
      note.font(Typography.scaled(14.5, relativeTo: .subheadline)).lineSpacing(3).foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
      action.padding(.top, 20)
    }
    .padding(.horizontal, 22).padding(.top, 40).padding(.bottom, 34)
    .frame(maxWidth: .infinity)
    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Palette.line, lineWidth: 1))
  }
}

extension UsageNothing where Action == EmptyView {
  init(icon: ImageResource, title: Text, note: Text) {
    self.init(icon: icon, title: title, note: note) { EmptyView() }
  }
}

/// The blue button of an empty part.
struct UsageAction: View {
  let title: Text
  var busy = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      title.font(Typography.scaled(15.5, .medium, relativeTo: .callout)).foregroundStyle(Palette.primaryInk)
        .multilineTextAlignment(.center)
        .opacity(busy ? 0 : 1)
        .overlay { if busy { ProgressView().controlSize(.small) } }
        .padding(.horizontal, 20).padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(Palette.primaryBg, in: Capsule())
    }
    .buttonStyle(PressScale(scale: 0.97))
    .disabled(busy)
  }
}

/// A gray bar that breathes where a figure is still read.
struct UsagePulse: View {
  var width: CGFloat?
  var height: CGFloat = 12
  var radius: CGFloat = 6
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    let bar = RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Palette.selected)
      .frame(width: width, height: height)
      .frame(maxWidth: width == nil ? .infinity : nil)
      .accessibilityHidden(true)
    if still {
      bar
    } else {
      bar.phaseAnimator([1, 0.45]) {
        $0.opacity($1)
      } animation: { _ in
        .easeInOut(duration: 0.75)
      }
    }
  }
}

/// The title row of a drawer that is confirmed or left: words at both ends.
struct UsageDrawerHead<Trail: View>: View {
  let title: Text
  @ViewBuilder var trail: Trail
  @Environment(\.putAway) private var putAway

  var body: some View {
    ZStack {
      title.font(Typography.scaled(17, .semibold, relativeTo: .headline)).foregroundStyle(Palette.ink)
        .lineLimit(1).padding(.horizontal, 80)
        .accessibilityAddTraits(.isHeader)
      HStack {
        Button("Cancel", action: putAway)
          .frame(minHeight: 44).contentShape(Rectangle())
        Spacer(minLength: 0)
        trail
      }
      .font(Typography.scaled(16.5, relativeTo: .body)).foregroundStyle(Palette.primaryInk)
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 22)
    .padding(.top, 16)
    .padding(.bottom, 14)
  }
}

/// A finger that slides along a chart. It starts only on a sideways move, so the page still
/// scrolls when the finger goes up or down over the chart, and a tap reads one place.
struct UsageScrub: UIGestureRecognizerRepresentable {
  /// The place under the finger, and whether the finger only tapped it.
  let at: (CGPoint, Bool) -> Void
  var ended: () -> Void = {}

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
      guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
      let speed = pan.velocity(in: pan.view)
      return abs(speed.x) > abs(speed.y)
    }
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
    let pan = UIPanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.delegate = context.coordinator
    return pan
  }

  func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
    switch recognizer.state {
    case .began, .changed: at(context.converter.localLocation, false)
    case .ended, .cancelled, .failed: ended()
    default: break
    }
  }
}

/// A finger that rests on a card for a moment, and then slides along it.
private struct UsageHold: UIGestureRecognizerRepresentable {
  let at: (CGPoint) -> Void
  let ended: () -> Void

  func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
    let press = UILongPressGestureRecognizer()
    press.minimumPressDuration = 0.18
    return press
  }

  func handleUIGestureRecognizerAction(_ press: UILongPressGestureRecognizer, context: Context) {
    switch press.state {
    case .began, .changed: at(context.converter.localLocation)
    case .ended, .cancelled, .failed: ended()
    default: break
    }
  }
}

/// Reads a card's small chart: a finger that rests on the card or slides sideways over it, or a
/// pointer, picks the part under it until it leaves. A tap still does what the card does.
struct UsageReader<Part: Equatable>: ViewModifier {
  @Binding var read: Part?
  let part: (CGPoint) -> Part?

  func body(content: Content) -> some View {
    content
      .gesture(UsageHold(at: { read = part($0) }, ended: { read = nil }))
      .gesture(UsageScrub(at: { point, _ in read = part(point) }, ended: { read = nil }))
      .onContinuousHover { phase in
        if case .active(let point) = phase { read = part(point) } else { read = nil }
      }
      .sensoryFeedback(.selection, trigger: read) { $1 != nil }
      .animation(.easeOut(duration: 0.12), value: read)
  }
}

extension View {
  /// Reads one of `count` bars that lie `inset` from the card's sides.
  func usageReading(_ read: Binding<Int?>, count: Int, width: CGFloat, inset: CGFloat = 14) -> some View {
    modifier(
      UsageReader(read: read) { point in
        let room = width - inset * 2
        guard count > 0, room > 0 else { return nil }
        return min(count - 1, max(0, Int((point.x - inset) / room * CGFloat(count))))
      })
  }

  /// Reads the place under a tap or a sideways finger.
  func usageScrub(_ at: @escaping (CGPoint, Bool) -> Void) -> some View {
    contentShape(Rectangle())
      .onTapGesture(coordinateSpace: .local) { at($0, true) }
      .gesture(UsageScrub(at: at))
  }
}
