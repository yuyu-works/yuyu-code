import SwiftUI
import UIKit
import YuyuKit

// Every small menu that opens at its button: one line a row, the icon first, the value and the
// check at the end, and no text under a name. The one in use sits on a wash with its name in
// medium. The system's menu puts its check in front and cannot be told not to, so the card is
// drawn here. A long press on a list's row keeps the system's own menu, which has no check.

/// One line of a `PopButton`'s menu.
struct PopItem {
  enum Kind {
    case row, line, head
    /// Up to three big buttons side by side.
    case tiles([PopItem])
  }

  var kind = Kind.row
  var icon: ImageResource?
  /// Drawn in place of `icon`, such as an agent's or a computer's mark.
  var art: AnyView?
  var name = ""
  /// Optional short secondary line under `name`, e.g. why a disabled choice cannot be picked yet.
  var note: String?
  var value: String?
  /// The value's color, where it says a state: orange for what waits for the user, yellow for a
  /// warning, red for a failure.
  var tone = Palette.ink3
  /// Drawn at the row's end, before the check, such as moving dots or an unread dot.
  var tail: AnyView?
  var on = false
  var danger = false
  var disabled = false
  /// The menu stays open after a tap, for switches.
  var stays = false
  /// The next level, which takes the card's place.
  var more: [PopItem]?
  var action: @MainActor () -> Void = {}

  static var line: PopItem { PopItem(kind: .line) }

  static func head(_ name: String) -> PopItem { PopItem(kind: .head, name: name) }

  static func tiles(_ items: [PopItem]) -> PopItem { PopItem(kind: .tiles(items)) }

  static func row(
    _ name: String, icon: ImageResource? = nil, note: String? = nil, value: String? = nil,
    tone: Color = Palette.ink3, on: Bool = false, danger: Bool = false, disabled: Bool = false, stays: Bool = false,
    action: @escaping @MainActor () -> Void
  ) -> PopItem {
    PopItem(
      icon: icon, name: name, note: note, value: value, tone: tone, on: on, danger: danger, disabled: disabled,
      stays: stays, action: action)
  }

  /// A row with its own mark in place of an icon.
  static func row<Art: View>(
    _ name: String, art: Art, value: String? = nil, tone: Color = Palette.ink3, on: Bool = false,
    disabled: Bool = false,
    action: @escaping @MainActor () -> Void
  ) -> PopItem {
    PopItem(art: AnyView(art), name: name, value: value, tone: tone, on: on, disabled: disabled, action: action)
  }

  /// The row with a mark of its own at its end.
  func tail<Mark: View>(_ mark: Mark) -> PopItem {
    var item = self
    item.tail = AnyView(mark)
    return item
  }

  /// A row that opens another level in the card.
  static func more(
    _ name: String, icon: ImageResource? = nil, value: String? = nil, disabled: Bool = false, _ items: [PopItem]
  ) -> PopItem {
    PopItem(icon: icon, name: name, value: value, disabled: disabled, more: items)
  }
}

/// The menu open in a window, owned by the nearest `popHost`.
@MainActor @Observable
final class PopState {
  fileprivate(set) var items: () -> [PopItem] = { [] }
  /// Keep the source and its rows mounted while the menu returns to the button.
  fileprivate(set) var from: UUID?
  fileprivate(set) var presentation = UUID()
  fileprivate(set) var frame = CGRect.zero
  fileprivate(set) var plus: PlusLabel?
  fileprivate(set) var open = false
  /// The way into the rows' further levels, by index.
  fileprivate(set) var level: [Int] = []

  nonisolated init() {}

  fileprivate func show(_ items: @escaping () -> [PopItem], from id: UUID, at frame: CGRect, plus: PlusLabel?) {
    self.items = items
    if from != id { level = [] }
    presentation = UUID()
    from = id
    self.frame = frame
    self.plus = plus
    open = true
  }

  func close() {
    open = false
  }

  fileprivate func finishClosing(_ presentation: UUID) {
    guard !open, self.presentation == presentation else { return }
    from = nil
    plus = nil
    items = { [] }
    level = []
  }
}

extension EnvironmentValues {
  @Entry var popState: PopState?
  #if DEBUG
    @Entry fileprivate var replayPop = false
  #endif
}

/// A button whose menu opens at it. With `primary`, a tap does that and a long press opens the menu.
struct PopButton<Label: View>: View {
  private let itemsOnOpen: () -> () -> [PopItem]
  var primary: (() -> Void)?
  @ViewBuilder let label: Label
  @Environment(\.popState) private var pop
  @State private var id = UUID()
  @State private var frame = CGRect.zero
  @State private var held = false
  #if DEBUG
    @Environment(\.replayPop) private var replay
  #endif

  init(
    items: @escaping () -> [PopItem], primary: (() -> Void)? = nil, @ViewBuilder label: () -> Label
  ) {
    self.itemsOnOpen = { items }
    self.primary = primary
    self.label = label()
  }

  /// Capture a menu's order at the tap while its rows keep reading live values.
  init(itemsOnOpen: @escaping () -> () -> [PopItem], @ViewBuilder label: () -> Label) {
    self.itemsOnOpen = itemsOnOpen
    self.label = label()
  }

  var body: some View {
    Button {
      if held {
        held = false
        return
      }
      if let primary { primary() } else { toggle() }
    } label: {
      if let plus = label as? PlusLabel {
        plus.face(covered: pop?.from == id)
      } else {
        label
      }
    }
    .simultaneousGesture(
      LongPressGesture(minimumDuration: 0.35).onEnded { _ in
        guard primary != nil else { return }
        held = true
        toggle()
        // The finger may lift outside the button, which then never fires.
        Task {
          try? await Task.sleep(for: .seconds(0.8))
          held = false
        }
      }, including: primary == nil ? .subviews : .all
    )
    .onGeometryChange(for: CGRect.self) {
      $0.frame(in: .global)
    } action: { next in
      frame = next
      if pop?.from == id { pop?.frame = next }
    }
    .sensoryFeedback(.selection, trigger: held) { _, now in now }
    .accessibilityAction(named: Text("Show menu")) { toggle() }
    #if DEBUG
      .onChange(of: replay) { _, show in
        if show { toggle() } else if pop?.from == id { pop?.close() }
      }
    #endif
  }

  private func toggle() {
    guard let pop else { return }
    if pop.open && pop.from == id {
      pop.close()
    } else {
      pop.show(itemsOnOpen(), from: id, at: frame, plus: label as? PlusLabel)
    }
  }
}

extension View {
  /// Lets the `PopButton`s inside open their menus over this view: once at the window's root and
  /// once in each sheet or full-screen cover.
  @ViewBuilder func popHost() -> some View {
    #if DEBUG
      if UserDefaults.standard.string(forKey: "KettuGallery") == "pop" {
        PopGallery().modifier(PopHost())
      } else {
        modifier(PopHost())
      }
    #else
      modifier(PopHost())
    #endif
  }
}

private struct PopHost: ViewModifier {
  @State private var pop = PopState()
  /// The wider of the two side insets, such as beside the camera of a phone on its side.
  @State private var side: CGFloat = 0

  func body(content: Content) -> some View {
    content.environment(\.popState, pop)
      .onAppear { PopKeyboardTracker.shared.start() }
      .onGeometryChange(for: CGFloat.self) {
        max($0.safeAreaInsets.leading, $0.safeAreaInsets.trailing)
      } action: {
        side = $0
      }
      .overlay {
        if let id = pop.from {
          GeometryReader { proxy in
            PopOverlay(
              pop: pop, window: proxy.frame(in: .global), safeArea: proxy.safeAreaInsets, margin: max(10, side))
          }
          .ignoresSafeArea()
          .id(id)
          .transition(.identity)
          .allowsHitTesting(pop.open)
          .accessibilityHidden(!pop.open)
        }
      }
      // Drawers and sheets presented by the window do not inherit its progress style.
      .progressViewStyle(.dots)
  }
}

private struct PopOverlay: View {
  let pop: PopState
  let window: CGRect
  let safeArea: EdgeInsets
  let margin: CGFloat
  @State private var hostWindow: UIWindow?
  @State private var guideOverlap: CGFloat = 0
  @State private var keyboardRevision = 0
  @State private var subscriptionToken: UUID?
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var expanded = false
  @State private var arrived = false

  private var fade: Animation {
    if reduceMotion { return .easeOut(duration: expanded ? 0.15 : 0.12) }
    return expanded ? .easeOut(duration: 0.07) : .easeOut(duration: 0.09).delay(0.13)
  }

  @ViewBuilder private func overlayIcon(_ plus: PlusLabel) -> some View {
    switch plus {
    case .memory, .toolbar:
      let icon = plus.imageScale(.large)
      if #available(iOS 26.0, *) {
        icon.foregroundStyle(Palette.ink)
      } else {
        icon.foregroundStyle(.tint)
      }
    case .composer, .home:
      plus.foregroundStyle(.tint)
    }
  }

  var body: some View {
    let _ = keyboardRevision
    let button = pop.frame.offsetBy(dx: -window.minX, dy: -window.minY)
    let hardwareTop =
      hostWindow.map {
        max(0, $0.safeAreaInsets.top - max(0, window.minY))
      } ?? 0
    let hardwareBottom =
      hostWindow.map {
        CGFloat(
          KeyboardInsetState.effectiveBottomSafeArea(
            containerFrame: KeyboardRect(
              x: Double(window.minX), y: Double(window.minY),
              width: Double(window.width), height: Double(window.height)
            ),
            windowHeight: Double($0.bounds.height),
            windowBottomSafeArea: Double($0.safeAreaInsets.bottom)
          )
        )
      } ?? 0
    let topInset = max(safeArea.top, hardwareTop)
    let trackedOverlap = PopKeyboardTracker.shared.keyboardOverlap(
      in: window,
      window: hostWindow,
      hasGuideOverlap: guideOverlap > 0.5
    )
    // When an ancestor does not ignore `.keyboard`, SwiftUI's `safeArea.bottom` already includes
    // the keyboard; otherwise UIKit's tracker and layout guide supply the live keyboard overlap.
    let keyboardOverlap = max(trackedOverlap, guideOverlap)
    let bottomInset = max(safeArea.bottom, hardwareBottom)
    let placement = FloatingMenuLayout.popoverVerticalPlacement(
      anchorMinY: button.minY,
      anchorMaxY: button.maxY,
      containerHeight: window.height,
      topInset: topInset,
      bottomInset: bottomInset,
      keyboardOverlap: keyboardOverlap,
      gap: 6,
      topMargin: 8,
      bottomMargin: 8
    )
    let up = placement.opensUpward
    let viewportHeight = max(0, placement.maxY - placement.minY)
    let room = min(viewportHeight, max(56, placement.availableHeight))
    let bounds = PopBounds(
      button: button, placement: placement, width: window.width, margin: margin,
      progress: reduceMotion || expanded ? 1 : 0)
    return ZStack {
      Color.clear.contentShape(Rectangle()).onTapGesture { pop.close() }
        .accessibilityLabel("Close menu").accessibilityAddTraits(.isButton)
      PopPlace(bounds: bounds, room: room) {
        Color.clear
          .background(Palette.raised.opacity(0.72), in: bounds.shape)
          .yuyuGlass(in: bounds.shape)
          .shadow(color: .black.opacity(scheme == .dark ? 0.4 : 0.14), radius: 24, y: 8)
          .allowsHitTesting(false)
        PopCard(
          pop: pop, widest: max(0, window.width - margin * 2), up: up,
          expanded: reduceMotion || expanded, arrived: reduceMotion || arrived
        )
        .clipShape(bounds)
        .contentShape(bounds)
      }
      .animation(fade) { $0.opacity(expanded ? 1 : 0) }
      if let plus = pop.plus {
        // The dismissal surface handles the tap, including while the glass crosses the button.
        overlayIcon(plus)
          .rotationEffect(.degrees((reduceMotion ? pop.open : expanded) ? 45 : 0))
          .position(x: button.midX, y: button.midY)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
    }
    .background {
      PopKeyboardProbe { window, overlap in
        if hostWindow !== window { hostWindow = window }
        if abs(guideOverlap - overlap) > 0.5 || (overlap == 0 && guideOverlap != 0) {
          guideOverlap = overlap
        }
      }
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
    .onAppear {
      if let existing = subscriptionToken {
        PopKeyboardTracker.shared.unsubscribe(existing)
      }
      subscriptionToken = PopKeyboardTracker.shared.subscribe {
        keyboardRevision &+= 1
      }
    }
    .onDisappear {
      if let token = subscriptionToken {
        PopKeyboardTracker.shared.unsubscribe(token)
        subscriptionToken = nil
      }
    }
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape) { pop.close() }
    .onChange(of: pop.open, initial: true) { _, open in
      let presentation = pop.presentation
      let spring: Animation = open ? .spring(duration: 0.34, bounce: 0.12) : .spring(duration: 0.24, bounce: 0)
      withAnimation(reduceMotion ? .easeOut(duration: open ? 0.15 : 0.12) : spring, completionCriteria: .removed) {
        expanded = open
        // Rows fade in place on the way back, even when interrupted mid-flight.
        if open { arrived = true }
      } completion: {
        if !open { pop.finishClosing(presentation) }
      }
    }
  }
}

/// Tracks the latest software keyboard screen frame without publishing SwiftUI state until a
/// `PopOverlay` is actually mounted, so composer menus know the active keyboard height on frame 1.
@MainActor
private final class PopKeyboardTracker: NSObject {
  static let shared = PopKeyboardTracker()

  private var started = false
  private var keyboardScreenFrame: CGRect?
  private var subscribers: [UUID: @MainActor () -> Void] = [:]

  func start() {
    guard !started else { return }
    started = true
    let center = NotificationCenter.default
    for name in [
      UIResponder.keyboardWillShowNotification,
      UIResponder.keyboardDidShowNotification,
      UIResponder.keyboardWillChangeFrameNotification,
      UIResponder.keyboardDidChangeFrameNotification,
    ] {
      center.addObserver(self, selector: #selector(keyboardFrameChanged(_:)), name: name, object: nil)
    }
    for name in [
      UIResponder.keyboardWillHideNotification,
      UIResponder.keyboardDidHideNotification,
      UIApplication.didEnterBackgroundNotification,
    ] {
      center.addObserver(self, selector: #selector(keyboardHidden(_:)), name: name, object: nil)
    }
  }

  func subscribe(_ onChange: @escaping @MainActor () -> Void) -> UUID {
    start()
    let id = UUID()
    subscribers[id] = onChange
    return id
  }

  func unsubscribe(_ id: UUID) {
    subscribers.removeValue(forKey: id)
  }

  func keyboardOverlap(in hostGlobalFrame: CGRect, window: UIWindow?, hasGuideOverlap: Bool) -> CGFloat {
    guard let screenFrame = keyboardScreenFrame, let window else { return 0 }
    if !hasGuideOverlap && !UIResponder.hasActiveTextInputFirstResponder(in: window) {
      return 0
    }
    let keyboardInWindow =
      if let screenSpace = window.windowScene?.screen.coordinateSpace {
        window.convert(screenFrame, from: screenSpace)
      } else {
        window.convert(screenFrame, from: nil)
      }
    guard keyboardInWindow.width > 0, keyboardInWindow.height > 0,
      keyboardInWindow.minY < window.bounds.height - 0.5,
      keyboardInWindow.maxY > 0.5,
      keyboardInWindow.maxX > hostGlobalFrame.minX + 0.5,
      keyboardInWindow.minX < hostGlobalFrame.maxX - 0.5
    else {
      return 0
    }
    let allowsFloating = OrientationLock.supportsFreeRotation(in: window)
    let dockTolerance = allowsFloating ? KeyboardInsetState.floatingTolerance : KeyboardInsetState.phoneDockTolerance
    guard Double(keyboardInWindow.maxY) >= Double(window.bounds.height) - dockTolerance else {
      return 0
    }
    return min(hostGlobalFrame.height, max(0, hostGlobalFrame.maxY - keyboardInWindow.minY))
  }

  @objc private func keyboardFrameChanged(_ notification: Notification) {
    guard let frame = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else {
      return
    }
    keyboardScreenFrame = frame
    notifySubscribers()
  }

  @objc private func keyboardHidden(_ notification: Notification) {
    keyboardScreenFrame = nil
    notifySubscribers()
  }

  private func notifySubscribers() {
    for callback in subscribers.values {
      callback()
    }
  }
}

/// Lightweight UIKit probe attached only while `PopOverlay` is visible to read the hosting
/// `UIWindow` and live `UIKeyboardLayoutGuide` overlap (capturing 9-key candidate-bar changes).
private struct PopKeyboardProbe: UIViewRepresentable {
  let onUpdate: (UIWindow?, CGFloat) -> Void

  func makeUIView(context: Context) -> ProbeView {
    let view = ProbeView()
    view.onUpdate = onUpdate
    return view
  }

  func updateUIView(_ view: ProbeView, context: Context) {
    view.onUpdate = onUpdate
    view.report()
  }

  final class ProbeView: UIView {
    var onUpdate: ((UIWindow?, CGFloat) -> Void)?
    private let spacer = UIView()
    private weak var lastWindow: UIWindow?
    private var lastOverlap: CGFloat = -1

    override init(frame: CGRect) {
      super.init(frame: frame)
      backgroundColor = .clear
      isUserInteractionEnabled = false
      keyboardLayoutGuide.followsUndockedKeyboard = false
      keyboardLayoutGuide.usesBottomSafeArea = false
      spacer.backgroundColor = .clear
      spacer.isUserInteractionEnabled = false
      spacer.translatesAutoresizingMaskIntoConstraints = false
      addSubview(spacer)
      NSLayoutConstraint.activate([
        spacer.leadingAnchor.constraint(equalTo: leadingAnchor),
        spacer.widthAnchor.constraint(equalToConstant: 1),
        spacer.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
        spacer.bottomAnchor.constraint(equalTo: bottomAnchor),
      ])
    }

    required init?(coder: NSCoder) { nil }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      report()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      report()
    }

    func report() {
      let currentWindow = window
      let overlap = measuredOverlap(in: currentWindow)
      guard currentWindow !== lastWindow || abs(overlap - lastOverlap) > 0.5 || (overlap == 0 && lastOverlap != 0)
      else {
        return
      }
      lastWindow = currentWindow
      lastOverlap = overlap
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.onUpdate?(currentWindow, overlap)
      }
    }

    private func measuredOverlap(in window: UIWindow?) -> CGFloat {
      guard let window, bounds.height > 0, bounds.width > 0 else { return 0 }
      let guide = keyboardLayoutGuide.layoutFrame
      guard guide.width > 0, guide.height > 0.5,
        guide.minY < bounds.height - 0.5,
        guide.maxY > 0.5
      else {
        return 0
      }
      let allowsFloating = OrientationLock.supportsFreeRotation(in: window)
      let dockTolerance = allowsFloating ? KeyboardInsetState.floatingTolerance : KeyboardInsetState.phoneDockTolerance
      guard Double(guide.maxY) >= Double(bounds.height) - dockTolerance else { return 0 }
      return min(bounds.height, max(0, bounds.height - guide.minY))
    }
  }
}

/// Both the glass and the clip use the same rectangle, in window and card coordinates respectively.
private nonisolated struct PopBounds: Shape {
  let button: CGRect
  let placement: PopoverVerticalPlacement
  let width: CGFloat
  let margin: CGFloat
  var progress: CGFloat

  var animatableData: CGFloat {
    get { progress }
    set { progress = newValue }
  }

  private var source: CGRect {
    guard button.width > 280 else { return button }
    return CGRect(x: button.maxX - 44, y: button.minY, width: 44, height: button.height)
  }

  var shape: RoundedRectangle {
    let radius = min(source.width, source.height) / 2
    return RoundedRectangle(cornerRadius: radius + (22 - radius) * progress, style: .continuous)
  }

  func card(_ size: CGSize) -> CGRect {
    let trailing = button.midX > width / 2 || button.width > 280
    let x = FloatingMenuLayout.leadingOffset(
      anchorMinX: trailing ? button.maxX + 4 - size.width : button.minX - 8, anchorLeadInset: 0,
      menuWidth: size.width, containerWidth: width, horizontalMargin: margin)
    let y = FloatingMenuLayout.popoverOriginY(
      anchorMinY: button.minY, anchorMaxY: button.maxY, menuHeight: size.height,
      opensUpward: placement.opensUpward, minY: placement.minY, maxY: placement.maxY)
    return CGRect(origin: CGPoint(x: x, y: y), size: size)
  }

  func plate(_ card: CGRect) -> CGRect {
    let start = source
    return CGRect(
      x: start.minX + (card.minX - start.minX) * progress,
      y: start.minY + (card.minY - start.minY) * progress,
      width: start.width + (card.width - start.width) * progress,
      height: start.height + (card.height - start.height) * progress)
  }

  func path(in rect: CGRect) -> Path {
    let target = card(rect.size)
    return shape.path(in: plate(target).offsetBy(dx: rect.minX - target.minX, dy: rect.minY - target.minY))
  }
}

/// Measure the rows once at their final size. Only the glass takes the changing proposal.
private struct PopPlace: Layout {
  var bounds: PopBounds
  let room: CGFloat

  var animatableData: CGFloat {
    get { bounds.progress }
    set { bounds.progress = newValue }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(in rect: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard subviews.count == 2 else { return }
    let offer = ProposedViewSize(width: rect.width, height: room)
    let card = bounds.card(subviews[1].sizeThatFits(offer))
    let plate = bounds.plate(card)
    subviews[0].place(
      at: CGPoint(x: rect.minX + plate.minX, y: rect.minY + plate.minY), proposal: ProposedViewSize(plate.size))
    subviews[1].place(at: CGPoint(x: rect.minX + card.minX, y: rect.minY + card.minY), proposal: offer)
  }
}

/// The card's rows at the width of the longest one, or at `widest` when that is less.
private struct PopWidth: Layout {
  let widest: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let rows = subviews.first else { return .zero }
    let natural = rows.sizeThatFits(.unspecified)
    guard natural.width > widest else { return natural }
    return CGSize(width: widest, height: rows.sizeThatFits(ProposedViewSize(width: widest, height: nil)).height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(
      at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
  }
}

/// A row's name, and its value at the end. When they do not both fit, the name is cut short.
private struct PopWords: Layout {
  /// What stays free after the name, and between that and the value.
  private static let after: CGFloat = 28
  private static let before: CGFloat = 10

  private func widths(_ room: CGFloat?, _ subviews: Subviews) -> (name: CGFloat, value: CGFloat, whole: CGFloat) {
    let name = subviews.first?.sizeThatFits(.unspecified).width ?? 0
    let value = subviews.count > 1 ? subviews[1].sizeThatFits(.unspecified).width : 0
    let gap = Self.after + (subviews.count > 1 ? Self.before : 0)
    let natural = name + gap + value
    guard let room, room.isFinite else { return (name, value, natural) }
    let fit = FloatingMenuLayout.rowWidths(title: name, value: value, room: room - gap)
    return (fit.title, fit.value, max(room, 0))
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let height = subviews.map { $0.sizeThatFits(.unspecified).height }.max() ?? 0
    return CGSize(width: widths(proposal.width, subviews).whole, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let widths = widths(bounds.width, subviews)
    subviews.first?.place(
      at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading,
      proposal: ProposedViewSize(width: widths.name, height: bounds.height))
    if subviews.count > 1 {
      subviews[1].place(
        at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing,
        proposal: ProposedViewSize(width: widths.value, height: bounds.height))
    }
  }
}

private struct PopCard: View {
  let pop: PopState
  /// The most the card may take of the window's width.
  let widest: CGFloat
  let up: Bool
  let expanded: Bool
  let arrived: Bool

  /// The level shown, with the name of the row it came from.
  private var shown: (title: String?, items: [PopItem]) {
    var items = pop.items()
    var title: String?
    for index in pop.level {
      guard items.indices.contains(index), let more = items[index].more else { break }
      title = items[index].name
      items = more
    }
    return (title, items)
  }

  var body: some View {
    let shown = shown
    MenuAdaptiveScroll {
      PopWidth(widest: widest) {
        VStack(alignment: .leading, spacing: 0) {
          if let title = shown.title {
            Button {
              withAnimation(.snappy(duration: 0.2)) { _ = pop.level.popLast() }
            } label: {
              HStack(spacing: 10) {
                Image(icon: .back).font(Typography.icon(15)).frame(width: 20)
                Text(verbatim: title).font(Typography.scaled(15, .medium, relativeTo: .subheadline))
                  .lineLimit(1)
                Spacer(minLength: 18)
              }
              .foregroundStyle(Palette.ink3).padding(.horizontal, 10).frame(minWidth: min(224, max(0, widest - 12)))
              .frame(height: 40)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .opacity(expanded ? 1 : 0)
            .animation(.easeOut(duration: 0.08), value: expanded)
          }
          ForEach(Array(shown.items.enumerated()), id: \.offset) { index, item in
            let order = up ? shown.items.count - 1 - index : index
            let delay = min(0.12, 0.03 + 0.016 * Double(order))
            line(item, at: index)
              .offset(y: arrived ? 0 : up ? 8 : -8)
              .opacity(expanded ? 1 : 0)
              .animation(expanded ? .easeOut(duration: 0.16).delay(delay) : .easeOut(duration: 0.08), value: expanded)
          }
        }
        .padding(6)
      }
    }
    .scrollIndicators(.hidden)
    .fixedSize(horizontal: true, vertical: false)
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private func line(_ item: PopItem, at index: Int) -> some View {
    switch item.kind {
    case .line:
      Palette.line.frame(height: 0.5).padding(.vertical, 5).padding(.horizontal, 10)
    case .head:
      Text(verbatim: item.name).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
        .padding(.horizontal, 10).frame(height: 28)
    case .tiles(let tiles):
      HStack(spacing: 0) {
        ForEach(Array(tiles.enumerated()), id: \.offset) { _, tile in
          Button {
            pick(tile, at: index)
          } label: {
            VStack(spacing: 5) {
              if let icon = tile.icon { Image(icon: icon).font(Typography.icon(20)) }
              Text(verbatim: tile.name).font(Typography.scaled(12, .medium, relativeTo: .caption))
                .lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity).frame(minWidth: 72).frame(height: 56).contentShape(Rectangle())
          }
          .buttonStyle(PopRowStyle(on: false, danger: false))
          .disabled(tile.disabled)
        }
      }
      .foregroundStyle(Palette.ink)
    case .row:
      row(item, at: index)
    }
  }

  private func row(_ item: PopItem, at index: Int) -> some View {
    let ink = item.danger ? Palette.danger : Palette.ink
    return Button {
      pick(item, at: index)
    } label: {
      HStack(spacing: 10) {
        if let art = item.art {
          art.frame(width: 20)
        } else if let icon = item.icon {
          Image(icon: icon).font(Typography.icon(17)).frame(width: 20)
            .foregroundStyle(item.danger ? ink : Palette.ink2)
        }
        if let note = item.note {
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: item.name).font(Typography.scaled(16, item.on ? .medium : .regular, relativeTo: .callout))
              .foregroundStyle(ink)
            Text(verbatim: note).font(Typography.scaled(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
          }
          Spacer(minLength: 12)
        } else {
          PopWords {
            Text(verbatim: item.name).font(Typography.scaled(16, item.on ? .medium : .regular, relativeTo: .callout))
              .foregroundStyle(ink)
            if let value = item.value {
              Text(verbatim: value).font(Typography.scaled(15, relativeTo: .subheadline))
                .foregroundStyle(item.tone).minimumScaleFactor(0.7)
            }
          }
        }
        if let tail = item.tail { tail }
        if item.on { Image(icon: .check).font(Typography.icon(15, .semibold)).foregroundStyle(ink) }
        if item.more != nil {
          Image(icon: .chevronRight).font(Typography.icon(12)).foregroundStyle(Palette.faint).padding(.leading, -4)
        }
      }
      .lineLimit(item.note == nil ? 1 : 2)
      .padding(.horizontal, 10)
      .padding(.vertical, item.note == nil ? 0 : 6)
      .frame(minWidth: min(224, max(0, widest - 12)), minHeight: 44)
      .opacity(item.disabled ? 0.4 : 1)
      .contentShape(Rectangle())
    }
    .buttonStyle(PopRowStyle(on: item.on && !item.stays, danger: item.danger))
    .disabled(item.disabled)
    .accessibilityAddTraits(item.on ? .isSelected : [])
  }

  private func pick(_ item: PopItem, at index: Int) {
    guard pop.open else { return }
    if item.more != nil {
      withAnimation(.snappy(duration: 0.2)) { pop.level.append(index) }
      return
    }
    if !item.stays { pop.close() }
    item.action()
  }
}

/// A row's wash: the choice in use, or under the finger.
private struct PopRowStyle: ButtonStyle {
  let on: Bool
  let danger: Bool
  @Environment(\.colorScheme) private var scheme

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(
        on && danger
          ? Palette.dangerStrong.opacity(scheme == .dark ? 0.2 : 0.1)
          : on ? Palette.selected : configuration.isPressed ? Palette.hover : .clear,
        in: RoundedRectangle(cornerRadius: 16, style: .continuous))
  }
}

#if DEBUG
  /// Launch with -KettuGallery pop after onboarding (-welcomeFinished YES on a fresh install).
  /// -KettuPop 1...8 replays a button with the same placement and tap path as the app.
  private struct PopGallery: View {
    private let choice = UserDefaults.standard.integer(forKey: "KettuPop")
    @State private var replay = 0
    @State private var detail = false
    @State private var draft = "Make the sign-in button larger."
    @FocusState private var editing: Bool

    var body: some View {
      VStack(spacing: 14) {
        HStack {
          plus(3, "Left")
          Spacer()
          plus(2, "Down")
          Spacer()
          plus(4, "Right")
        }
        example(5) {
          HStack {
            Text(verbatim: "5  Full row")
            Spacer()
            Image(icon: .chevronRight)
          }
          .padding(.horizontal, 14).frame(height: 48)
          .background(Palette.raised, in: RoundedRectangle(cornerRadius: 14))
          .contentShape(Rectangle())
        }
        HStack {
          plus(6, "Scroll")
          Spacer()
          plus(7, "Submenu")
        }
        Spacer(minLength: 0)
        plus(1, "Up")
        HStack(spacing: 10) {
          example(8) { PlusLabel() }
          TextField(text: $draft) { Text(verbatim: "8  Message") }.focused($editing)
          Text(verbatim: "8").foregroundStyle(Palette.ink3)
        }
        .padding(10).yuyuGlass(in: RoundedRectangle(cornerRadius: 24))
      }
      .padding(12)
      .background(Palette.desk.ignoresSafeArea())
      .foregroundStyle(Palette.ink)
      .task {
        guard (1...8).contains(choice) else { return }
        editing = choice == 8
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled else { return }
        replay = choice
        try? await Task.sleep(for: .milliseconds(1500))
        replay = 0
      }
    }

    private func plus(_ index: Int, _ name: String) -> some View {
      VStack(spacing: 2) {
        example(index) { PlusLabel() }
        Text(verbatim: "\(index)  \(name)").font(.caption)
      }
    }

    private func example<Face: View>(_ index: Int, @ViewBuilder face: () -> Face) -> some View {
      PopButton(items: { items(index) }, label: face)
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "Menu \(index)"))
        .environment(\.replayPop, replay == index)
    }

    private func items(_ index: Int) -> [PopItem] {
      if index == 6 {
        return (1...48).map { number in
          .row("Project \(number)", icon: .folder, value: "12:30") {}
        }
      }
      if index == 7 {
        var rows: [PopItem] = [
          .head("Projects"), .more("Recent", icon: .folder, items(1)),
          .row("Show details", on: detail, stays: true) { detail.toggle() },
        ]
        if detail { rows += [.line, .row("History", icon: .history) {}] }
        return rows
      }
      return [
        .tiles([
          .row(String(localized: "Photos"), icon: .image) {},
          .row(String(localized: "Camera"), icon: .camera) {},
          .row(String(localized: "Files"), icon: .folder) {},
        ]),
        .line,
        .row(String(localized: "Mention"), icon: .at, disabled: true) {},
        .row(String(localized: "Slash commands"), icon: .slash) {},
        .row(String(localized: "Quick dispatch"), icon: .bolt) {},
      ]
    }
  }
#endif
