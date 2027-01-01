import SwiftUI
import YuyuKit

/// Everything of Remote Desktop's controls that does not stay on screen: how the connection does,
/// the session's own actions, how a finger works the picture, shortcuts and quality.
struct RemoteDesktopPanel: View {
  let host: HostModel
  let layout: RemoteDesktopLayout
  let stream: RemoteDesktopStream
  @Binding var touchMode: RemoteDesktopTouchMode
  @Binding var pointerSpeed: Double
  @Binding var showsMouseKeys: Bool
  @Binding var showsLatency: Bool
  @Binding var showsDiagnostics: Bool
  /// Puts a zoomed picture back; nil while it is not zoomed.
  let onFit: (() -> Void)?
  let onRotate: () -> Void
  let onVoice: () -> Void
  let onDisconnect: () -> Void
  let onClose: () -> Void

  @State private var position = ScrollPosition(edge: .top)
  @State private var atTop = true
  @State private var tilesAtStart = true
  @State private var shortcutsAtStart = true
  /// Where the pointer's speed is set, by a slide that goes the way of a pull to the side.
  @State private var speedSlider = CGRect.zero
  /// Whether a pull closes the panel, which one that began by scrolling its content does not.
  @State private var pullCloses: Bool?

  private var sideways: Bool { layout.form == .sideways }

  var body: some View {
    AsTallAsItsContent(limit: layout.panel.height, fills: sideways) {
      ScrollView { content }
        .scrollPosition($position)
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .onScrollGeometryChange(for: Bool.self) {
          $0.contentOffset.y <= 1
        } action: { _, next in
          atTop = next
        }
    }
    .onChange(of: showsDiagnostics) { _, shows in
      if shows { position.scrollTo(edge: .top) }
    }
    .frame(width: layout.panel.width)
    .background(shape.fill(Color(white: 0.11)))
    .overlay(shape.strokeBorder(.white.opacity(0.12), lineWidth: 0.75))
    .clipShape(shape)
    .simultaneousGesture(pull)
    .accessibilityElement(children: .contain)
    .accessibilityAction(.escape, onClose)
  }

  private var shape: UnevenRoundedRectangle {
    let radius: CGFloat = 22
    return switch layout.form {
    case .upright: UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius, style: .continuous)
    case .sideways: UnevenRoundedRectangle(topLeadingRadius: radius, bottomLeadingRadius: radius, style: .continuous)
    case .roomy:
      UnevenRoundedRectangle(
        cornerRadii: .init(topLeading: radius, bottomLeading: radius, bottomTrailing: radius, topTrailing: radius),
        style: .continuous)
    }
  }

  /// Pulling the panel back to where it came from closes it.
  private var pull: some Gesture {
    DragGesture(minimumDistance: 14, coordinateSpace: .global)
      .onChanged { drag in
        guard pullCloses == nil else { return }
        let across = abs(drag.translation.width) > abs(drag.translation.height)
        pullCloses =
          sideways
          ? across && tilesAtStart && shortcutsAtStart && !speedSlider.contains(drag.startLocation)
          : !across && atTop
      }
      .onEnded { drag in
        let far = sideways ? drag.translation.width : drag.translation.height
        if pullCloses == true, far > 64 { onClose() }
        pullCloses = nil
      }
  }

  private var privacyRestriction: Text {
    Text("Only the device in control can uncover the screen", tableName: "Yuyu")
  }

  private var content: some View {
    VStack(spacing: 12) {
      status
      VStack(alignment: .leading, spacing: 8) {
        tiles
        if stream.privacy.removalRestricted {
          privacyRestriction
            .font(.desktop(12.5))
            .foregroundStyle(.white.opacity(0.6))
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      RemoteDesktopChoices(
        selection: $touchMode,
        choices: [
          .init(value: .direct, name: Text("Touch (remote desktop)", tableName: "Yuyu"), icon: .tap),
          .init(value: .trackpad, name: Text("Pointer (remote desktop)", tableName: "Yuyu"), icon: .cursor),
        ])
      shortcutsSection
      pointerSpeedRow
      toggleRow(Text("Show mouse buttons", tableName: "Yuyu"), isOn: $showsMouseKeys)
      toggleRow(Text("Show latency", tableName: "Yuyu"), isOn: $showsLatency)
      quality
    }
    .padding(.horizontal, 16)
    .padding(.top, sideways ? max(12, layout.safe.top) : 14)
    .padding(.bottom, sideways ? max(16, layout.safe.bottom) : 16)
  }

  // MARK: - Status

  private var status: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 10) {
        Button {
          withAnimation(.snappy(duration: 0.22)) { showsDiagnostics.toggle() }
        } label: {
          HStack(spacing: 9) {
            statusText
              .font(.desktop(13.5, .medium))
              .foregroundStyle(.white.opacity(0.95))
              .lineLimit(2)
              .minimumScaleFactor(0.85)
              .multilineTextAlignment(.leading)
              .frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: .chevronDown)
              .font(.system(size: 16, weight: .medium))
              .foregroundStyle(.white.opacity(0.6))
              .rotationEffect(.degrees(showsDiagnostics ? 180 : 0))
          }
          .padding(.horizontal, 14)
          .frame(minHeight: 52)
          .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityHint("Stream diagnostics")

        if needsTakeOver { takeOver }
      }
      if showsDiagnostics {
        RemoteDesktopDiagnostics(host: host, stream: stream)
          .padding(.horizontal, 14)
          .padding(.bottom, 12)
      }
    }
    .background(statusColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
  }

  /// Watching without having asked to: another device has control, or had it.
  private var needsTakeOver: Bool {
    stream.mode == .view && !stream.touchLocked && stream.viewerId != nil && !stream.phase.isEnded
  }

  private var takeOver: some View {
    Button {
      stream.takeOver()
    } label: {
      Group {
        if stream.isTakingOver {
          ProgressView().loadingInk(Palette.onFill)
        } else if stream.controlledByAnotherDevice {
          Text("Take Over")
        } else {
          Text("Control (remote desktop)", tableName: "Yuyu")
        }
      }
      .font(.desktop(14, .semibold))
      .foregroundStyle(Palette.onFill)
      .padding(.horizontal, 16)
      .frame(minWidth: 64, minHeight: 48)
      .background(Palette.control, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .disabled(stream.isTakingOver)
    .padding(.trailing, 2)
  }

  private var statusText: Text {
    if needsTakeOver {
      guard let name = stream.controllerName else { return Text("View only", tableName: "Yuyu") }
      return Text("Controlled by \(name)", tableName: "Yuyu")
    }
    return Text(verbatim: RemoteDesktopDiagnostics.summary(host: host, stream: stream))
  }

  private var statusColor: Color {
    if needsTakeOver { return Palette.paneYou }
    guard !stream.isWaitingForHost else { return Palette.limitWarn }
    return switch stream.phase {
    case .live: stream.health == .good ? Palette.online : Palette.limitWarn
    case .connecting, .connectingP2p, .reconnecting, .paused, .restricted: Palette.limitWarn
    case .closed, .failed: Palette.dangerStrong
    }
  }

  // MARK: - Tiles

  private struct Tile: Identifiable {
    enum Kind { case disconnect, rotate, viewOnly, privacy, voice, sound, muteThere, display, node, fit }

    let id: Kind
    /// Without one it is the system's muted speaker, which the app's own icons lack.
    let icon: ImageResource?
    let name: Text
    var isOn = false
    var works = true
    var action: () -> Void = {}
  }

  private var tileList: [Tile] {
    var tiles = [
      Tile(id: .disconnect, icon: .power, name: Text("Disconnect"), action: onDisconnect)
    ]
    if !OrientationLock.supportsFreeRotation() {
      tiles.append(Tile(id: .rotate, icon: .screenRotate, name: Text("Rotate screen"), action: onRotate))
    }
    tiles.append(
      Tile(
        id: .viewOnly, icon: .eye, name: Text("View only", tableName: "Yuyu"),
        isOn: stream.touchLocked || stream.mode == .view, works: !needsTakeOver
      ) { stream.setTouchLocked(!stream.touchLocked) })
    if stream.privacy.visible {
      tiles.append(
        Tile(
          id: .privacy, icon: .privacyScreen, name: Text("Privacy screen", tableName: "Yuyu"),
          isOn: stream.privacy.selected, works: stream.privacy.enabled, action: stream.togglePrivacy))
    }
    tiles.append(
      Tile(
        id: .voice, icon: .mic, name: Text("Voice input", tableName: "Yuyu"), works: stream.canControl, action: onVoice)
    )
    if let sound = stream.sound, sound.visible {
      tiles.append(
        Tile(
          id: .sound, icon: .volumeUp, name: Text("Sound", tableName: "Yuyu"),
          isOn: sound.selected, action: sound.toggle))
      if sound.muteThere.visible {
        tiles.append(
          Tile(
            id: .muteThere, icon: nil, name: Text("Mute remote", tableName: "Yuyu"),
            isOn: sound.muteThere.selected, action: sound.toggleMute))
      }
    }
    if stream.canSwitchDisplay {
      tiles.append(Tile(id: .display, icon: .computer, name: Text("Switch display", tableName: "Yuyu")))
    }
    if stream.phase == .live, !stream.availableNodes.isEmpty {
      tiles.append(Tile(id: .node, icon: .server, name: Text("Switch node", tableName: "Yuyu")))
    }
    if let onFit {
      tiles.append(Tile(id: .fit, icon: .fit, name: Text("Fit screen", tableName: "Yuyu"), action: onFit))
    }
    return tiles
  }

  private var tiles: some View {
    let list = tileList
    let width = Self.tileWidth(count: list.count, room: layout.panel.width)
    return ScrollView(.horizontal) {
      HStack(spacing: Self.tileGap) {
        ForEach(list) { tile in
          if tile.id == .display {
            displayMenu(tile, width: width)
          } else if tile.id == .node {
            nodeMenu(tile, width: width)
          } else {
            Button(action: tile.action) { tileFace(tile, width: width) }
              .buttonStyle(RemoteDesktopPressStyle())
              .disabled(!tile.works)
              .accessibilityAddTraits(tile.isOn ? .isSelected : [])
              .accessibilityHint(
                tile.id == .privacy && stream.privacy.removalRestricted ? privacyRestriction : Text(verbatim: ""))
          }
        }
      }
      .padding(.horizontal, 16)
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.x <= 1
    } action: { _, next in
      tilesAtStart = next
    }
    .padding(.horizontal, -16)
  }

  private func tileFace(_ tile: Tile, width: CGFloat) -> some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    let warns = tile.id == .disconnect
    return VStack(spacing: 6) {
      (tile.icon.map { Image(icon: $0) } ?? Image(systemName: "speaker.slash"))
        .font(.system(size: 26))
        .frame(height: 28)
        .accessibilityHidden(true)
      tile.name
        .font(.desktop(12, .medium))
        .multilineTextAlignment(.center)
        .lineLimit(2)
        .minimumScaleFactor(0.8)
    }
    .foregroundStyle(warns ? Color(red: 1, green: 0.68, blue: 0.66) : tile.isOn ? Palette.onFill : .white)
    .padding(.horizontal, 4)
    .frame(width: width, height: 80)
    .background(
      warns ? Palette.dangerStrong.opacity(0.24) : tile.isOn ? Palette.control : .white.opacity(0.09), in: shape
    )
    .contentShape(shape)
    .opacity(tile.works ? 1 : 0.38)
  }

  private func displayMenu(_ tile: Tile, width: CGFloat) -> some View {
    Menu {
      ForEach(stream.displays, id: \.index) { display in
        Button {
          stream.selectDisplay(display.index)
        } label: {
          let name = display.name.isEmpty ? String(localized: "Display \(display.index + 1)") : display.name
          let size = display.width > 0 && display.height > 0 ? " (\(display.width)×\(display.height))" : ""
          if display.index == stream.activeDisplayIndex {
            Label("\(name)\(size)", image: .check)
          } else {
            Text(verbatim: "\(name)\(size)")
          }
        }
      }
    } label: {
      tileFace(tile, width: width)
    }
    .menuOrder(.fixed)
  }

  private func nodeMenu(_ tile: Tile, width: CGFloat) -> some View {
    Menu {
      if let account = host.app?.account {
        Button {
          onClose()
          stream.selectNode(nil)
        } label: {
          if account.preferredRelay == .automatic {
            Label("Automatic", image: .check)
          } else {
            Text("Automatic")
          }
        }
        ForEach(stream.availableNodes, id: \.id) { node in
          Button {
            onClose()
            stream.selectNode(node)
          } label: {
            let regions = account.regionStatus
            let origin = regions.origin(forOfficialId: node.id, main: account.services.relay)
            let latency = origin.flatMap { regions.roundTrip($0) } ?? "—"
            let current = stream.currentNode?.sameRoute(as: node) == true
            let suffix = current ? " · " + RemoteDesktopText.string("In use") : ""
            let title = "\(node.name) · \(latency)\(suffix)"
            if account.preferredRelay == .official(id: node.id) {
              Label {
                Text(verbatim: title)
              } icon: {
                Image(icon: .check)
              }
            } else {
              Text(verbatim: title)
            }
          }
        }
      }
    } label: {
      tileFace(tile, width: width)
    }
    .menuOrder(.fixed)
  }

  private static let tileGap: CGFloat = 10

  /// Tiles are about 80 wide, more with larger text. They share the row evenly when all fit, else the
  /// last one in sight is cut in half, which shows that there are more.
  private static func tileWidth(count: Int, room: CGFloat) -> CGFloat {
    let narrow = Font.desktopSpace(73)
    let wide = Font.desktopSpace(92)
    let even = (room - 32 - tileGap * CGFloat(count - 1)) / CGFloat(count)
    if even >= narrow { return min(even, wide) }
    for whole in stride(from: count - 1, through: 2, by: -1) {
      let width = (room - 16 - tileGap * CGFloat(whole)) / (CGFloat(whole) + 0.5)
      if width >= narrow { return min(width, wide) }
    }
    return narrow
  }

  // MARK: - Pointer Speed, Switches, Shortcuts and Quality

  private var shortcutsSection: some View {
    let items = stream.shortcuts.panelItems
    let mac = stream.hostIsMacOS
    return VStack(alignment: .leading, spacing: 7) {
      HStack(alignment: .center) {
        Text("Shortcuts")
          .font(.desktop(12.5))
          .foregroundStyle(.white.opacity(0.6))
          .padding(.leading, 2)
        Spacer(minLength: 8)
        if stream.canManageShortcuts {
          Button {
            stream.stopScrollGlide()
            stream.releaseHeldButtons()
            stream.shortcuts.openEditor()
          } label: {
            Text("Manage")
              .font(.desktop(13.5, .medium))
              .foregroundStyle(Color(red: 0.498, green: 0.690, blue: 1))
              .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
              .contentShape(Rectangle())
          }
          .buttonStyle(RemoteDesktopPressStyle())
          .padding(.vertical, -12)
        }
      }
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          ForEach(items) { item in
            let usable = stream.canSendShortcut(item)
            let spoken = item.spokenTitle(mac: mac)
            Button {
              guard usable, stream.sendShortcut(item) else { return }
              UIImpactFeedbackGenerator(style: .light).impactOccurred()
            } label: {
              ShortcutItemFace(item: item, isMac: mac, fontSize: 13.5, iconSize: 16)
                .foregroundStyle(.white)
                .padding(.horizontal, 13)
                .frame(minWidth: 81, minHeight: 48)
                .background(.white.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(RemoteDesktopPressStyle())
            .disabled(!usable)
            .opacity(usable ? 1 : 0.38)
            .accessibilityLabel(Text("Shortcut, \(spoken)", tableName: "Yuyu"))
          }
        }
        .padding(.horizontal, 16)
      }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .onScrollGeometryChange(for: Bool.self) {
        $0.contentOffset.x <= 1
      } action: { _, next in
        shortcutsAtStart = next
      }
      .padding(.horizontal, -16)
    }
  }

  private var pointerSpeedRow: some View {
    let works = touchMode == .trackpad
    let speed = Text(verbatim: pointerSpeed.formatted(.number.precision(.fractionLength(0...2))) + "×")
    return HStack(spacing: 12) {
      Text("Pointer speed", tableName: "Yuyu")
        .font(.desktop(15))
        .foregroundStyle(.white)
        .accessibilityHidden(true)
      Slider(value: $pointerSpeed, in: 0.5...2, step: 0.25) {
        Text("Pointer speed", tableName: "Yuyu")
      }
      .tint(Palette.switchOn)
      .accessibilityValue(speed)
      .onGeometryChange(for: CGRect.self) {
        $0.frame(in: .global)
      } action: {
        speedSlider = $0
      }
      speed
        .font(.desktop(13.5))
        .monospacedDigit()
        .foregroundStyle(.white.opacity(0.6))
        .frame(minWidth: Font.desktopSpace(38), alignment: .trailing)
        .accessibilityHidden(true)
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 52)
    .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .disabled(!works)
    .opacity(works ? 1 : 0.38)
  }

  private func toggleRow(_ name: Text, isOn: Binding<Bool>) -> some View {
    Button {
      isOn.wrappedValue.toggle()
    } label: {
      HStack {
        name
          .font(.desktop(15))
          .foregroundStyle(.white)
          .multilineTextAlignment(.leading)
        Spacer(minLength: 8)
        Toggle(isOn: .constant(isOn.wrappedValue)) { EmptyView() }
          .labelsHidden()
          .tint(Palette.switchOn)
          .allowsHitTesting(false)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 52)
      .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityRepresentation {
      Toggle(isOn: isOn) { name }
    }
  }

  private var quality: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text("Picture quality", tableName: "Yuyu")
        .font(.desktop(12.5))
        .foregroundStyle(.white.opacity(0.6))
        .padding(.leading, 2)
        .accessibilityHidden(true)
      RemoteDesktopChoices(
        selection: Binding<RemoteDesktopQuality?>(get: { stream.quality }, set: { stream.setQuality($0) }),
        choices: [
          .init(value: .smooth, name: Text("Smooth")),
          .init(value: .auto, name: Text("Auto")),
          .init(value: .crisp, name: Text("Crisp (remote desktop)", tableName: "Yuyu")),
          .init(value: .native, name: Text("Native")),
        ]
      )
      .disabled(stream.phase.isEnded)
      .opacity(stream.phase.isEnded ? 0.38 : 1)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("Picture quality", tableName: "Yuyu"))
  }
}

/// One of a few, side by side.
struct RemoteDesktopChoices<Value: Hashable>: View {
  struct Choice: Identifiable {
    let value: Value
    let name: Text
    var icon: ImageResource?

    var id: Value { value }
  }

  @Binding var selection: Value
  let choices: [Choice]

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var marks

  var body: some View {
    HStack(spacing: 0) {
      ForEach(choices) { choice in
        let isOn = choice.value == selection
        Button {
          guard !isOn else { return }
          withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { selection = choice.value }
        } label: {
          HStack(spacing: 6) {
            if let icon = choice.icon {
              Image(icon: icon).font(.system(size: 18, weight: .medium))
            }
            choice.name
              .font(.desktop(14, isOn ? .semibold : .regular))
              .lineLimit(2)
              .minimumScaleFactor(0.75)
              .multilineTextAlignment(.center)
          }
          .foregroundStyle(.white.opacity(isOn ? 1 : 0.7))
          .padding(.horizontal, 4)
          .frame(maxWidth: .infinity)
          .frame(height: 48)
          .background {
            if isOn {
              RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(.white.opacity(0.2))
                .padding(3)
                .matchedGeometryEffect(id: "mark", in: marks)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityAddTraits(isOn ? .isSelected : [])
      }
    }
    .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .sensoryFeedback(.selection, trigger: selection)
  }
}

/// Gives a scroll view the height of what it scrolls, up to `limit`, or all of it when it `fills`.
private struct AsTallAsItsContent: Layout {
  let limit: CGFloat
  let fills: Bool

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let content = subviews.first else { return .zero }
    let ideal = content.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
    return CGSize(width: proposal.width ?? ideal.width, height: fills ? limit : min(limit, ideal.height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}
