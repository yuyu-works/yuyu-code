import SwiftUI

// The kit's small parts (`.pill`, `.tag`, `.chip`, `.tile`, `.seg`, `.banner`, `.card`,
// `.search`, `.hello`): status pills, kind tags, filter chips, icon tiles, the segmented control,
// banners, cards and a tab root's opening sentence.

/// The kit's tones, shared by pills, tiles and banners.
enum Tone {
  case neutral, ok, warn, bad, fox, blue, violet, merged

  var ink: Color {
    switch self {
    case .neutral: Palette.info
    case .ok: Palette.success
    case .warn: Palette.warning
    case .bad: Palette.danger
    case .fox: Palette.att
    case .blue: Palette.primaryInk
    case .violet: Palette.violet
    case .merged: Palette.merged
    }
  }

  var tint: Color {
    switch self {
    case .neutral: Palette.infoTint
    case .ok: Palette.successTint
    case .warn: Palette.warningTint
    case .bad: Palette.dangerTint
    case .fox: Palette.attTint
    case .blue: Palette.primaryBg
    case .violet: Palette.violetTint
    case .merged: Palette.mergedTint
    }
  }
}

/// A state in words on its tint (`.pill`), such as Done, Needs you, Your step, Failed or Auto;
/// `outline` draws only the hairline.
struct Pill: View {
  let text: Text
  var tone: Tone = .neutral
  var icon: ImageResource?
  var outline = false
  /// Line limit for the pill text; set `fixed: false` for longer status strings so Dynamic Type wraps cleanly.
  var lineLimit: Int? = 1
  var fixed = true
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  init(
    _ text: Text, tone: Tone = .neutral, icon: ImageResource? = nil, outline: Bool = false,
    lineLimit: Int? = 1, fixed: Bool = true
  ) {
    self.text = text
    self.tone = tone
    self.icon = icon
    self.outline = outline
    self.lineLimit = lineLimit
    self.fixed = fixed
  }

  init(
    _ key: LocalizedStringKey, tone: Tone = .neutral, icon: ImageResource? = nil, outline: Bool = false,
    lineLimit: Int? = 1, fixed: Bool = true
  ) {
    self.init(Text(key), tone: tone, icon: icon, outline: outline, lineLimit: lineLimit, fixed: fixed)
  }

  var body: some View {
    let radius = Palette.radii(dark: colorScheme == .dark, protected: protectedSurface).pill
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    HStack(spacing: 4) {
      if let icon { Image(icon: icon).font(Typography.icon(13)).accessibilityHidden(true) }
      text
        .lineLimit(lineLimit)
        .multilineTextAlignment(.leading)
    }
    .yuyuFont(.pill)
    .foregroundStyle(outline ? Palette.ink2 : tone.ink)
    .padding(.horizontal, 8)
    .padding(.vertical, fixed ? 0 : 3)
    .frame(minHeight: 22)
    .background {
      if outline {
        shape.strokeBorder(Palette.lineStrong, lineWidth: 0.5)
      } else {
        shape.fill(tone.tint)
      }
    }
    .fixedSize(horizontal: fixed, vertical: true)
  }
}

/// A tiny outlined tag of a kind (`.tag`), such as Skill or MCP.
struct KindTag: View {
  let text: Text
  var icon: ImageResource?

  init(_ text: Text, icon: ImageResource? = nil) {
    self.text = text
    self.icon = icon
  }

  init(_ key: LocalizedStringKey, icon: ImageResource? = nil) {
    self.init(Text(key), icon: icon)
  }

  var body: some View {
    HStack(spacing: 3) {
      if let icon { Image(icon: icon).font(Typography.icon(11)) }
      text.lineLimit(1)
    }
    .yuyuFont(.tag)
    .foregroundStyle(Palette.ink3)
    .padding(.horizontal, 5)
    .frame(minHeight: 18)
    .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(Palette.lineStrong, lineWidth: 0.5))
    .fixedSize()
  }
}

/// A filter chip (`.chip`): gray, or the ink fill while chosen; `large` 36 points high, for chips
/// a sheet offers as its choices.
struct FilterChip: View {
  let title: Text
  var icon: ImageResource?
  let on: Bool
  var large = false
  /// On the gray desk, where the sunk gray would not show: `--bg-selected` instead.
  var desk = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 5) {
        if let icon { Image(icon: icon).font(Typography.icon(15)) }
        title.lineLimit(1)
      }
      .yuyuFont(.scaled(14, .medium, relativeTo: .subheadline))
      .foregroundStyle(on ? Palette.onFill : Palette.ink2)
      .padding(.horizontal, large ? 14 : 12)
      .frame(minHeight: large ? 36 : 32)
      .background(on ? Palette.inkFill : desk ? Palette.selected : Palette.subtle, in: Capsule())
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// An icon on a rounded tile (`.tile`): 40 points, or `.small` 28, `.tiny` 22, `.large` 56,
/// `.xlarge` 64.
struct Tile: View {
  enum Size {
    case tiny, small, regular, large, xlarge

    var side: CGFloat {
      switch self {
      case .tiny: 22
      case .small: 28
      case .regular: 40
      case .large: 56
      case .xlarge: 64
      }
    }

    var radius: CGFloat {
      switch self {
      case .tiny: 6
      case .small: 8
      case .regular: 11
      case .large: 15
      case .xlarge: 17
      }
    }
  }

  let icon: ImageResource
  /// Nil for the sunk gray tile.
  var tone: Tone?
  var size: Size = .regular
  /// White with the card's ring instead of the sunk gray.
  var white = false

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: size.radius, style: .continuous)
    Image(icon: icon)
      .font(.system(size: size.side * 0.48))
      .foregroundStyle(tone?.ink ?? Palette.ink2)
      .frame(width: size.side, height: size.side)
      .background {
        if white {
          Color.clear.raised(.card, in: shape)
        } else {
          shape.fill(tone?.tint ?? Palette.subtle).overlay(shape.strokeBorder(Palette.lineSubtle, lineWidth: 0.5))
        }
      }
  }
}

/// A mark of its own on the tile's shape, such as a computer's system or an agent's mark.
struct MarkTile<Content: View>: View {
  var size: Tile.Size = .regular
  var white = false
  @ViewBuilder var content: Content

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: size.radius, style: .continuous)
    content
      .foregroundStyle(Palette.ink2)
      .frame(width: size.side, height: size.side)
      .background {
        if white {
          Color.clear.raised(.card, in: shape)
        } else {
          shape.fill(Palette.subtle).overlay(shape.strokeBorder(Palette.lineSubtle, lineWidth: 0.5))
        }
      }
  }
}

/// 记录分段控件各槽位在轨道坐标系中的位置。
private struct SegmentedSlotFramesKey: PreferenceKey {
  static var defaultValue: [Int: CGRect] = [:]

  static func reduce(value: inout [Int: CGRect], nextValue: () -> [Int: CGRect]) {
    value.merge(nextValue(), uniquingKeysWith: { _, new in new })
  }
}

/// 记录分段控件轨道总宽度。
private struct SegmentedTrackWidthKey: PreferenceKey {
  static var defaultValue: CGFloat = 0

  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    let next = nextValue()
    if next > 0 { value = next }
  }
}

/// 监听按下状态但不拦截点击与外层滚动的分段按钮样式。
private struct SegmentedItemButtonStyle: ButtonStyle {
  let onPressedChanged: (Bool) -> Void

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .onChange(of: configuration.isPressed) { _, pressed in
        onPressedChanged(pressed)
      }
  }
}

/// 全站统一分段控件（`.seg`）：
/// - 独立滑动胶囊采用前缘领先拉伸曲线（前缘 155ms / 后缘 225ms），支持按下微缩与水平拖拽切换；
/// - `glass` 为导航栏/工具条液态玻璃样式，`large` 为大号主选样式；
/// - 完整尊重系统「减弱动态效果」辅助功能偏好。
struct Segmented<Value: Hashable, Label: View>: View {
  private enum SlideDirection {
    case none, left, right
  }

  @Binding var selection: Value
  let options: [Value]
  var small = false
  var glass = false
  var large = false
  /// A page's own switch between two of its faces: a capsule as wide as the page, 40 high.
  var round = false
  /// The ground under the options; a card's own fill needs a darker one than the page.
  var track = Palette.subtle
  /// The options' height, where a page sets its own.
  var height: CGFloat?
  /// How many things wait behind an option, on an orange dot after its name.
  var badge: (Value) -> Int = { _ in 0 }
  var columns: Int?
  var outline: Color?
  var radius: CGFloat?
  var thumb: Color
  @State private var top: CGFloat = 0
  @State private var bottom: CGFloat = 0
  @State private var down = false
  let label: (Value) -> Label
  /// A selection that writes remotely needs to distinguish motion from release.
  let dragSelection: ((Value, Bool) -> Void)?
  @GestureState private var trackingDrag = false

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.yuyuProtectedSurface) private var protectedSurface
  @State private var slotFrames: [Int: CGRect] = [:]
  @State private var trackWidth: CGFloat = 0
  @State private var pillLeading: CGFloat = 0
  @State private var pillTrailing: CGFloat = 0
  @State private var pillReady = false
  @State private var direction: SlideDirection = .none
  @State private var animateSlide = false
  @State private var buttonPressed = false
  @State private var dragPressed = false

  private let trackSpace = "kettu-segmented-track"

  init(
    selection: Binding<Value>, options: [Value], small: Bool = false, glass: Bool = false, large: Bool = false,
    round: Bool = false, track: Color = Palette.subtle, height: CGFloat? = nil,
    columns: Int? = nil, outline: Color? = nil, radius: CGFloat? = nil, thumb: Color = Palette.raised,
    badge: @escaping (Value) -> Int = { _ in 0 },
    dragSelection: ((Value, Bool) -> Void)? = nil,
    @ViewBuilder label: @escaping (Value) -> Label
  ) {
    _selection = selection
    self.options = options
    self.small = small
    self.glass = glass
    self.large = large
    self.round = round
    self.badge = badge
    self.track = track
    self.dragSelection = dragSelection
    self.height = height
    self.columns = columns
    self.outline = outline
    self.radius = radius
    self.thumb = thumb
    self.label = label
  }

  private var selectedIndex: Int? {
    options.firstIndex(of: selection)
  }

  private var isPressed: Bool {
    buttonPressed || dragPressed || trackingDrag
  }

  private var leadingAnimation: Animation? {
    guard animateSlide, !reduceMotion else { return nil }
    let duration: Double =
      switch direction {
      case .left: 0.155
      case .right: 0.225
      case .none: 0.20
      }
    return .timingCurve(0.25, 0.9, 0.3, 1.0, duration: duration)
  }

  private var trailingAnimation: Animation? {
    guard animateSlide, !reduceMotion else { return nil }
    let duration: Double =
      switch direction {
      case .right: 0.155
      case .left: 0.225
      case .none: 0.20
      }
    return .timingCurve(0.25, 0.9, 0.3, 1.0, duration: duration)
  }

  private var pressAnimation: Animation? {
    reduceMotion ? nil : .timingCurve(0.25, 0.9, 0.3, 1.0, duration: 0.13)
  }

  var body: some View {
    let inner: CGFloat = radius ?? (round ? 17 : glass ? 16 : 9)
    // 5 段及以上在紧凑宽度下收紧水平内边距，允许字号略微自适应。
    let compact = !glass && small && options.count >= 5
    let layout =
      columns.map { AnyLayout(SegmentGrid(columns: $0, gap: outline == nil ? 0 : 10)) }
      ?? AnyLayout(HStackLayout(spacing: 0))
    layout {
      ForEach(Array(options.enumerated()), id: \.element) { index, option in
        let on = option == selection
        Button {
          guard !trackingDrag else { return }
          selection = option
        } label: {
          let waiting = badge(option)
          HStack(spacing: 6) {
            label(option)
              .font(
                Typography.scaled(
                  small ? 13 : round ? 15 : large ? 14.5 : 14, round && on ? .semibold : .medium,
                  relativeTo: .subheadline, protected: protectedSurface)
              )
              .foregroundStyle(on ? Palette.ink : Palette.ink2)
              .lineLimit(1)
              .allowsTightening(true)
              .minimumScaleFactor(compact ? 0.72 : 0.8)
            if waiting > 0 {
              Text(waiting, format: .number)
                .font(Typography.scaled(11.5, .semibold, relativeTo: .caption2, protected: protectedSurface))
                .monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 5)
                .frame(minWidth: 18, minHeight: 18)
                .background(Palette.attDot, in: Capsule())
            }
          }
          .padding(.horizontal, outline != nil ? 0 : glass ? 14 : compact ? 4 : 6)
          .frame(maxWidth: glass ? nil : .infinity, minHeight: height ?? (small ? 28 : round ? 34 : large ? 36 : 32))
          .background {
            if !pillReady, on, outline == nil {
              RoundedRectangle(cornerRadius: inner, style: .continuous)
                .fill(thumb)
                .shadow(color: .black.opacity(0.1), radius: 1, y: 1)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(
          SegmentedItemButtonStyle { pressed in
            buttonPressed = pressed
          }
        )
        .background(
          GeometryReader { proxy in
            Color.clear.preference(
              key: SegmentedSlotFramesKey.self,
              value: [index: proxy.frame(in: .named(trackSpace))]
            )
          }
        )
        .accessibilityAddTraits(on ? .isSelected : [])
      }
    }
    .background {
      GeometryReader { proxy in
        Color.clear.preference(key: SegmentedTrackWidthKey.self, value: proxy.size.width)
      }
    }
    .background {
      if pillReady, selectedIndex != nil, trackWidth > 0, outline == nil {
        RoundedRectangle(cornerRadius: inner, style: .continuous)
          .fill(thumb)
          .shadow(color: .black.opacity(0.1), radius: 1, y: 1)
          .scaleEffect(isPressed && !reduceMotion ? 0.965 : 1)
          .animation(pressAnimation, value: isPressed)
          .modifier(placement)
      }
    }
    .overlay {
      if let outline, pillReady, selectedIndex != nil {
        RoundedRectangle(cornerRadius: inner, style: .continuous)
          .strokeBorder(outline, lineWidth: 2)
          .scaleEffect(isPressed && !reduceMotion ? 0.965 : 1)
          .animation(pressAnimation, value: isPressed)
          .modifier(placement)
      }
    }
    .coordinateSpace(name: trackSpace)
    .onPreferenceChange(SegmentedSlotFramesKey.self) { frames in
      slotFrames = frames
      syncPill(animated: false)
    }
    .onPreferenceChange(SegmentedTrackWidthKey.self) { width in
      trackWidth = width
      syncPill(animated: false)
    }
    .onChange(of: selection) { _, _ in
      syncPill(animated: true)
    }
    .onChange(of: options) { _, _ in
      syncPill(animated: false)
    }
    .simultaneousGesture(
      DragGesture(minimumDistance: 8, coordinateSpace: .named(trackSpace))
        .updating($trackingDrag) { _, tracking, _ in
          if dragSelection != nil { tracking = true }
        }
        .onChanged { value in
          // 仅在明显偏向水平滑动时接管拖拽切换，不阻塞外层列表垂直滚动。
          guard abs(value.translation.width) >= abs(value.translation.height) else { return }
          if dragSelection == nil { dragPressed = true }
          if let hit = optionIndex(at: value.location), hit < options.count, options[hit] != selection {
            if let dragSelection { dragSelection(options[hit], false) } else { selection = options[hit] }
          }
        }
        .onEnded { value in
          dragPressed = false
          guard let dragSelection, abs(value.translation.width) >= abs(value.translation.height),
            let hit = optionIndex(at: value.location), hit < options.count,
            slotFrames[hit]?.contains(value.location) == true
          else { return }
          dragSelection(options[hit], true)
        }
    )
    .padding(outline != nil ? 0 : glass || round ? 3 : 2)
    .background {
      if glass {
        Color.clear.yuyuGlass(in: RoundedRectangle(cornerRadius: 19, style: .continuous))
      } else {
        RoundedRectangle(cornerRadius: radius.map { $0 + 2 } ?? (round ? 20 : 11), style: .continuous).fill(track)
      }
    }
    .sensoryFeedback(.selection, trigger: selection)
    // 将外层容器标记为统一的无障碍容器，避免每个分段重复朗读标题。
    .accessibilityElement(children: .contain)
  }

  /// 计算给定水平坐标最接近的槽位索引，供横向拖拽切换使用。
  private func optionIndex(at point: CGPoint) -> Int? {
    let x = point.x
    guard !options.isEmpty else { return nil }
    if !slotFrames.isEmpty {
      var bestIndex: Int?
      var bestDistance = CGFloat.greatestFiniteMagnitude
      for (index, rect) in slotFrames where index < options.count {
        let distance = abs(x - rect.midX) + (columns == nil ? 0 : abs(point.y - rect.midY))
        if distance < bestDistance {
          bestDistance = distance
          bestIndex = index
        }
      }
      if let bestIndex { return bestIndex }
    }
    guard trackWidth > 0 else { return nil }
    let clamped = min(max(x, 0), trackWidth - 0.1)
    return min(options.count - 1, max(0, Int((clamped / trackWidth) * CGFloat(options.count))))
  }

  /// 将滑块胶囊同步到当前选中项；尺寸校准无动画落位，用户切换播放前缘拉伸过渡。
  private func syncPill(animated: Bool) {
    guard let index = selectedIndex, trackWidth > 0 else { return }
    let targetLeading: CGFloat
    let targetTrailing: CGFloat
    if let rect = slotFrames[index], rect.width > 0 {
      targetLeading = max(0, rect.minX)
      targetTrailing = max(0, trackWidth - rect.maxX)
    } else if !glass, !options.isEmpty {
      let slotWidth = trackWidth / CGFloat(options.count)
      targetLeading = slotWidth * CGFloat(index)
      targetTrailing = max(0, trackWidth - slotWidth * CGFloat(index + 1))
    } else {
      return
    }

    if columns != nil, let rect = slotFrames[index] {
      down = rect.minY > top
      top = rect.minY
      bottom = max(0, (slotFrames.values.map(\.maxY).max() ?? 0) - rect.maxY)
    } else {
      top = 0
      bottom = 0
    }
    if !pillReady || !animated || reduceMotion {
      animateSlide = false
      direction = .none
      pillLeading = targetLeading
      pillTrailing = targetTrailing
      pillReady = true
      return
    }

    if abs(targetLeading - pillLeading) > 0.5 {
      direction = targetLeading > pillLeading ? .right : .left
    } else {
      direction = .none
    }
    animateSlide = true
    pillLeading = targetLeading
    pillTrailing = targetTrailing
  }

  private var placement: SegmentPlacement {
    let fast: Animation? = animateSlide && !reduceMotion ? .timingCurve(0.25, 0.9, 0.3, 1, duration: 0.155) : nil
    let slow: Animation? = animateSlide && !reduceMotion ? .timingCurve(0.25, 0.9, 0.3, 1, duration: 0.225) : nil
    return SegmentPlacement(
      left: pillLeading, right: pillTrailing, top: top, bottom: bottom,
      leading: leadingAnimation, trailing: trailingAnimation, upper: down ? slow : fast, lower: down ? fast : slow)
  }
}

private struct SegmentPlacement: ViewModifier {
  let left, right, top, bottom: CGFloat
  let leading, trailing, upper, lower: Animation?

  func body(content: Content) -> some View {
    content
      .padding(.leading, left).animation(leading, value: left)
      .padding(.trailing, right).animation(trailing, value: right)
      .padding(.top, top).animation(upper, value: top)
      .padding(.bottom, bottom).animation(lower, value: bottom)
      .allowsHitTesting(false)
  }
}

private struct SegmentGrid: Layout {
  let columns: Int
  let gap: CGFloat

  private func cell(_ width: CGFloat, _ views: Subviews) -> CGSize {
    let w = max(0, (width + gap) / CGFloat(columns) - gap)
    let h = views.map { $0.sizeThatFits(ProposedViewSize(width: w, height: nil)).height }.max() ?? 0
    return CGSize(width: w, height: h)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let w = proposal.width ?? 320
    let rows = (subviews.count + columns - 1) / columns
    return CGSize(width: w, height: CGFloat(rows) * (cell(w, subviews).height + gap) - gap)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let size = cell(bounds.width, subviews)
    for (index, view) in subviews.enumerated() {
      view.place(
        at: CGPoint(
          x: bounds.minX + CGFloat(index % columns) * (size.width + gap),
          y: bounds.minY + CGFloat(index / columns) * (size.height + gap)), proposal: ProposedViewSize(size))
    }
  }
}

/// A note in a tinted box (`.banner`): an icon and a line or two.
struct Banner<Content: View>: View {
  var tone: Tone?
  var icon: ImageResource?
  @ViewBuilder var content: Content
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  var body: some View {
    let radius = Palette.radii(dark: colorScheme == .dark, protected: protectedSurface).banner
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      if let icon { Image(icon: icon).font(Typography.icon(17)) }
      content.frame(maxWidth: .infinity, alignment: .leading)
    }
    .yuyuFont(.scaled(14, relativeTo: .subheadline))
    .foregroundStyle(tone?.ink ?? Palette.ink2)
    .padding(.horizontal, 13)
    .padding(.vertical, 11)
    .background(tone?.tint ?? Palette.subtle, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
  }
}

private struct KitCardModifier: ViewModifier {
  let padding: CGFloat?
  let sunk: Bool
  let attention: Bool
  let explicitRadius: CGFloat?
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  func body(content: Content) -> some View {
    let resolved = explicitRadius ?? Palette.radii(dark: colorScheme == .dark, protected: protectedSurface).card
    let shape = RoundedRectangle(cornerRadius: resolved, style: .continuous)
    content
      .padding(padding ?? 0)
      .background {
        if sunk {
          shape.fill(Palette.subtle)
        } else {
          Color.clear.raised(.card, in: shape)
        }
      }
      .overlay {
        if attention { shape.strokeBorder(Palette.attRing, lineWidth: 1) }
      }
  }
}

extension View {
  /// The kit's card (`.card`): white, theme card radius (default 18), the hairline ring; `sunk`
  /// for the gray one and `attention` for one that waits for the user.
  func kitCard(padding: CGFloat? = 14, sunk: Bool = false, attention: Bool = false, radius: CGFloat? = nil)
    -> some View
  {
    modifier(KitCardModifier(padding: padding, sunk: sunk, attention: attention, explicitRadius: radius))
  }
}

/// A search field on the sunk gray (`.search`).
struct SearchField: View {
  let prompt: Text
  @Binding var text: String
  /// White with the card's ring, for a field on the gray desk.
  var raised = false
  /// `--bg-selected` instead of the sunk gray, for a field on the gray desk among its chips.
  var desk = false
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.yuyuProtectedSurface) private var protectedSurface

  var body: some View {
    let radius = Palette.radii(dark: colorScheme == .dark, protected: protectedSurface).control
    HStack(spacing: 7) {
      Image(icon: .search).font(Typography.icon(17)).foregroundStyle(Palette.ink3)
      TextField(text: $text, prompt: prompt.foregroundStyle(Palette.faint)) { prompt }
        .yuyuFont(.body)
        .foregroundStyle(Palette.ink)
      if !text.isEmpty {
        Button {
          text = ""
        } label: {
          Image(icon: .xCircle).font(Typography.icon(16)).foregroundStyle(Palette.faint)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear")
      }
    }
    .padding(.horizontal, 11)
    .frame(minHeight: 38)
    .background {
      let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
      if raised { Color.clear.raised(.card, in: shape) } else { shape.fill(desk ? Palette.selected : Palette.subtle) }
    }
  }
}

extension ContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text?, Actions == EmptyView {
  /// An empty or failed state led by a kit icon.
  init(_ title: LocalizedStringKey, image: ImageResource, description: Text? = nil) {
    self.init {
      SwiftUI.Label(title, image: image)
    } description: {
      description
    }
  }

  init(verbatim title: String, image: ImageResource, description: Text? = nil) {
    self.init {
      SwiftUI.Label {
        Text(verbatim: title)
      } icon: {
        Image(icon: image)
      }
    } description: {
      description
    }
  }
}

/// A choice row (`.opt`): white with a strong hairline, radius 14; once chosen, ringed in the
/// control blue on its tint. `dashed` is Something else, waiting for words; `compact` the tighter
/// row of a request card (`.nq-opts .opt`).
struct OptionStyle: ButtonStyle {
  var selected = false
  var dashed = false
  var compact = false
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    configuration.label
      .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, compact ? 11 : 12)
      .padding(.vertical, compact ? 9 : 11)
      .background(selected ? Palette.controlTint : dashed ? .clear : Palette.card, in: shape)
      .overlay {
        if selected {
          shape.strokeBorder(Palette.control, lineWidth: 1.5)
        } else if dashed {
          shape.strokeBorder(Palette.lineStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        } else {
          shape.strokeBorder(Palette.lineStrong, lineWidth: 0.5)
        }
      }
      .opacity(configuration.isPressed ? 0.75 : isEnabled ? 1 : 0.45)
      .contentShape(shape)
  }
}
