import SwiftUI
import UIKit
import YuyuKit

extension RemoteDesktopShortcut {
  func symbol(mac: Bool) -> String {
    key(isMac: mac).symbol(isMac: mac, space: RemoteDesktopText.string("Space"))
  }

  /// Localized preset title or user-entered custom name; nil for unnamed custom shortcuts.
  func title(mac: Bool) -> String? {
    if let preset = titleKey(isMac: mac) {
      return ShownLanguage.resources(of: .main).localizedString(forKey: preset.key, value: nil, table: preset.table)
    }
    return name
  }

  func spokenTitle(mac: Bool) -> String {
    title(mac: mac) ?? symbol(mac: mac)
  }

  static func localizedTitle(for knownId: String) -> String? {
    guard let entry = RemoteDesktopShortcutList.titleKey(for: knownId) else { return nil }
    return ShownLanguage.resources(of: .main).localizedString(forKey: entry.key, value: nil, table: entry.table)
  }

  static func recognizedTitle(for key: Key, mac: Bool) -> String? {
    guard let knownId = RemoteDesktopShortcutList.recognize(key, isMac: mac) else { return nil }
    return localizedTitle(for: knownId)
  }
}

extension RemoteDesktopModifier {
  var macIcon: ImageResource {
    switch self {
    case .meta: .keyCommand
    case .alt: .keyOption
    case .ctrl: .keyControl
    case .shift: .keyShift
    }
  }
}

extension RemoteDesktopShortcut.Key {
  /// Readable single-key legend used beside Mac vector modifier icons in the mobile UI.
  func visualMainFace(isMac: Bool) -> String {
    if code == "MetaLeft" { return RemoteDesktopModifier.meta.shortcutSymbol(isMac: isMac) }
    if code == "Space" { return RemoteDesktopText.string("Space") }
    switch code {
    case "Tab": return "Tab"
    case "Escape": return "Esc"
    case "Enter": return isMac ? "↩" : "Enter"
    case "Backspace": return isMac ? "⌫" : "Backspace"
    case "Delete": return isMac ? "⌦" : "Del"
    default: return RemoteDesktopShortcut.Key(code: code).symbol(isMac: isMac, space: RemoteDesktopText.string("Space"))
    }
  }
}

/// Renders a key chord using crisp Mac modifier icons (matching the keyboard bar) or Windows text.
struct ShortcutKeyCapsView: View {
  let key: RemoteDesktopShortcut.Key
  let isMac: Bool
  let fontSize: CGFloat
  let iconSize: CGFloat
  var compact = false
  var compactWidth: CGFloat = 58

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if isMac {
      macBody
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: key.symbol(isMac: true, space: RemoteDesktopText.string("Space"))))
    } else {
      windowsBody
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: key.symbol(isMac: false, space: RemoteDesktopText.string("Space"))))
    }
  }

  @ViewBuilder private var macBody: some View {
    let mainFace = key.visualMainFace(isMac: true)
    if compact {
      let uiFont = compactFont
      let mainWidth = ceil((mainFace as NSString).size(withAttributes: [.font: uiFont]).width)
      let modWidths = key.modifiers.map { macIconWidth($0) }
      let plan = RemoteDesktopShortcutCapLayout.mac(
        modifierWidths: modWidths, mainWidth: mainWidth, spacing: 1.5,
        availableWidth: max(1, compactWidth - 1), iconSize: iconSize)
      let mainFont = Font(uiFont.withSize(uiFont.pointSize * plan.mainScale))
      if plan.twoLines {
        VStack(spacing: 2) {
          macIcons(size: plan.iconSize, spacing: 1.5)
          Text(verbatim: mainFace)
            .font(mainFont)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: compactWidth)
        }
      } else {
        HStack(spacing: 1.5) {
          macIcons(size: plan.iconSize, spacing: 1.5)
          Text(verbatim: mainFace)
            .font(mainFont)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: compactWidth)
      }
    } else {
      HStack(spacing: 3) {
        macIcons(size: iconSize, spacing: 3)
        Text(verbatim: mainFace)
          .font(.desktop(fontSize, .medium))
          .lineLimit(1)
          .fixedSize(horizontal: true, vertical: true)
      }
    }
  }

  @ViewBuilder private func macIcons(size: CGFloat, spacing: CGFloat) -> some View {
    if !key.modifiers.isEmpty {
      HStack(spacing: spacing) {
        ForEach(key.modifiers, id: \.self) { mod in
          Image(icon: mod.macIcon)
            .font(.system(size: size, weight: .medium))
            .accessibilityHidden(true)
        }
      }
    }
  }

  @ViewBuilder private var windowsBody: some View {
    let space = RemoteDesktopText.string("Space")
    if compact {
      let uiFont = compactFont
      let segments = RemoteDesktopShortcutCapLayout.windowsSegments(for: key, space: space)
      let widths = segments.map { ceil(($0 as NSString).size(withAttributes: [.font: uiFont]).width) }
      let plan = RemoteDesktopShortcutCapLayout.windows(
        segmentWidths: widths, availableWidth: max(1, compactWidth - 1))
      let scaledFont = Font(uiFont.withSize(uiFont.pointSize * plan.scale))
      if let split = plan.breakAt {
        VStack(spacing: 1) {
          Text(verbatim: segments[..<split].joined())
            .lineLimit(1)
            .minimumScaleFactor(0.8)
          Text(verbatim: segments[split...].joined())
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
        .font(scaledFont)
        .frame(maxWidth: compactWidth)
      } else {
        Text(verbatim: segments.joined())
          .font(scaledFont)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
          .frame(maxWidth: compactWidth)
      }
    } else {
      Text(verbatim: key.symbol(isMac: false, space: space))
        .font(.desktop(fontSize, .medium))
        .multilineTextAlignment(.center)
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: true)
    }
  }

  private var compactFont: UIFont {
    Typography.system(fontSize, .medium, like: .caption1, largest: 1.3, at: dynamicTypeSize)
  }

  private func macIconWidth(_ mod: RemoteDesktopModifier) -> CGFloat {
    let config = UIImage.SymbolConfiguration(pointSize: iconSize, weight: .medium)
    if let name = ImageResource.iconNames[mod.macIcon],
      let image = UIImage(named: name, in: nil, with: config)
    {
      return ceil(image.size.width)
    }
    return iconSize
  }
}

/// Displays a shortcut's name when present, or its keycaps for an unnamed custom shortcut.
struct ShortcutItemFace: View {
  let item: RemoteDesktopShortcut
  let isMac: Bool
  let fontSize: CGFloat
  let iconSize: CGFloat
  var multiline = false
  var compactWidth: CGFloat = 58

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var fitsFourCJK: Bool {
    let uiFont = Typography.system(fontSize, .medium, like: .caption1, largest: 1.3, at: dynamicTypeSize)
    let fourWidth = ceil(("截取选定" as NSString).size(withAttributes: [.font: uiFont]).width)
    return fourWidth <= max(1, compactWidth - 1)
  }

  var body: some View {
    if let title = item.title(mac: isMac) {
      if multiline {
        let caption = RemoteDesktopShortcutCapLayout.verticalCaption(title, fitsFour: fitsFourCJK)
        Text(verbatim: caption)
          .font(.desktop(fontSize, .medium))
          .multilineTextAlignment(.center)
          .minimumScaleFactor(0.85)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        Text(verbatim: title)
          .font(.desktop(fontSize, .medium))
          .fixedSize()
      }
    } else {
      ShortcutKeyCapsView(
        key: item.key(isMac: isMac), isMac: isMac, fontSize: fontSize, iconSize: iconSize,
        compact: multiline, compactWidth: compactWidth)
    }
  }
}

/// On-screen strip of shortcuts pinned "At hand". Only mounted when at least one shortcut is pinned.
/// Uses its own scroll view so dragging across keys never steers the pointer; sliding off a pressed
/// key cancels the tap without sending.
struct RemoteDesktopShortcutBar: View {
  let stream: RemoteDesktopStream
  let layout: RemoteDesktopLayout
  let bounds: CGRect
  let overPicture: Bool

  private var sideways: Bool { layout.form == .sideways }

  var body: some View {
    let items = stream.shortcuts.handItems
    let mac = stream.hostIsMacOS
    ZStack(alignment: .topLeading) {
      if overPicture { ground.transition(.opacity) }
      // Use distinct ScrollViews per orientation so turning never carries horizontal bounce/inset
      // state into the vertical column, and returning upright always starts cleanly at the left.
      if sideways {
        sidewaysStrip(items: items, mac: mac)
      } else {
        horizontalStrip(items: items, mac: mac)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .animation(.easeOut(duration: 0.2), value: overPicture)
  }

  private func sidewaysStrip(items: [RemoteDesktopShortcut], mac: Bool) -> some View {
    ScrollView(.vertical) {
      VStack(spacing: 6) {
        ForEach(items) { item in
          shortcutButton(item, mac: mac)
        }
      }
      .frame(width: bounds.width)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(width: bounds.width, height: bounds.height)
    .clipped()
    .contentShape(Rectangle())
    .padding(.leading, bounds.minX)
    .padding(.top, bounds.minY)
  }

  private func horizontalStrip(items: [RemoteDesktopShortcut], mac: Bool) -> some View {
    ScrollView(.horizontal) {
      ShortcutStripRowLayout(room: bounds.width, gap: 6, padding: 8) {
        ForEach(items) { item in
          shortcutButton(item, mac: mac)
        }
      }
      .frame(minHeight: bounds.height)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(width: bounds.width, height: bounds.height)
    .clipped()
    .contentShape(Rectangle())
    .padding(.leading, bounds.minX)
    .padding(.top, bounds.minY)
  }

  private func shortcutButton(_ item: RemoteDesktopShortcut, mac: Bool) -> some View {
    let usable = stream.canSendShortcut(item)
    let spoken = item.spokenTitle(mac: mac)
    return Button {
      guard stream.shortcuts.editor == nil, usable, stream.sendShortcut(item) else { return }
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    } label: {
      capFace(item, mac: mac)
    }
    .buttonStyle(ShortcutKeyCapStyle())
    .disabled(!usable)
    .opacity(usable ? 1 : 0.38)
    .accessibilityLabel(Text("Shortcut, \(spoken)", tableName: "Yuyu"))
  }

  /// Dark backdrop when zoomed or when a narrow landscape black bar lets the picture pass behind.
  @ViewBuilder private var ground: some View {
    switch layout.form {
    case .upright:
      let top = max(0, bounds.minY - 6)
      let height = max(bounds.height, layout.toolbar.minY - top)
      Rectangle()
        .fill(.black.opacity(0.7))
        .frame(width: layout.size.width, height: height)
        .offset(x: 0, y: top)
    case .roomy:
      let box = bounds.insetBy(dx: -4, dy: -4)
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .fill(.black.opacity(0.7))
        .frame(width: box.width, height: box.height)
        .offset(x: box.minX, y: box.minY)
    case .sideways:
      Rectangle()
        .fill(.black.opacity(0.7))
        .frame(width: bounds.maxX + 4, height: layout.size.height)
        .offset(x: 0, y: 0)
    }
  }

  @ViewBuilder private func capFace(_ item: RemoteDesktopShortcut, mac: Bool) -> some View {
    if sideways {
      ShortcutItemFace(
        item: item, isMac: mac, fontSize: 12.5, iconSize: 15, multiline: true,
        compactWidth: max(0, bounds.width - 6)
      )
      .padding(.horizontal, 3)
        .padding(.vertical, 4)
        .frame(width: bounds.width)
        .frame(minHeight: 44)
    } else {
      ShortcutItemFace(item: item, isMac: mac, fontSize: 14, iconSize: 17)
        .padding(.horizontal, 13)
        .frame(minWidth: 60, maxWidth: .infinity, minHeight: bounds.height)
    }
  }
}

private struct ShortcutKeyCapStyle: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    configuration.label
      .foregroundStyle(.white)
      .background(
        configuration.isPressed ? Color(red: 0.36, green: 0.60, blue: 1) : .white.opacity(0.12),
        in: shape
      )
      .overlay(shape.strokeBorder(.white.opacity(configuration.isPressed ? 0.5 : 0.14), lineWidth: 0.75))
      .contentShape(Rectangle())
      .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
      .animation(configuration.isPressed ? nil : .easeOut(duration: 0.16), value: configuration.isPressed)
  }
}

/// Lays out the horizontal at-hand row using natural cap widths when everything fits, or widens
/// every cap uniformly via `RemoteDesktopShortcutCapLayout.stripWidths` so the last visible cap
/// peeks past the trailing edge as a scroll hint.
private struct ShortcutStripRowLayout: Layout {
  let room: CGFloat
  var gap: CGFloat = 6
  var padding: CGFloat = 8

  struct Cache {
    var row = RemoteDesktopShortcutCapLayout.StripRow(origins: [], widths: [], totalWidth: 0)
    var height: CGFloat = 0
  }

  func makeCache(subviews: Subviews) -> Cache { Cache() }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
    guard !subviews.isEmpty else {
      cache = Cache()
      return .zero
    }
    var natural: [CGFloat] = []
    let proposedHeight = proposal.height.flatMap { $0.isFinite ? $0 : nil } ?? 0
    var maxHeight = proposedHeight
    natural.reserveCapacity(subviews.count)
    for subview in subviews {
      let size = subview.sizeThatFits(.unspecified)
      natural.append(size.width)
      maxHeight = max(maxHeight, size.height)
    }
    let row = RemoteDesktopShortcutCapLayout.stripRow(
      natural: natural, room: room, gap: gap, padding: padding)
    cache = Cache(row: row, height: maxHeight)
    return CGSize(width: row.totalWidth, height: maxHeight)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
    guard !subviews.isEmpty else { return }
    let row =
      cache.row.widths.count == subviews.count
      ? cache.row
      : RemoteDesktopShortcutCapLayout.stripRow(
        natural: subviews.map { $0.sizeThatFits(.unspecified).width },
        room: room, gap: gap, padding: padding)
    for (index, subview) in subviews.enumerated() {
      subview.place(
        at: CGPoint(x: bounds.minX + row.origins[index], y: bounds.midY),
        anchor: .leading,
        proposal: ProposedViewSize(width: row.widths[index], height: bounds.height))
    }
  }
}
