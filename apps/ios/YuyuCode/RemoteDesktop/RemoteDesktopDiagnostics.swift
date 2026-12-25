import SwiftUI
import YuyuKit

/// The delay, or that the network is poor or the connection gone. A tap leads to all there is to know
/// of it.
struct RemoteDesktopLatencyLabel: View {
  let stream: RemoteDesktopStream
  let layout: RemoteDesktopLayout
  /// The computer's picture, from where this stands. Nil in the toolbar, which is over it.
  let picture: CGRect?
  let onTap: () -> Void

  var body: some View {
    if let words {
      let tone: Tone = stream.health == .good ? .neutral : .warn
      Button(action: onTap) {
        Group {
          if layout.form == .sideways {
            Tile(words: words, tone: tone, room: layout.latencyWords.size)
              .padding(.top, layout.latencyWords.minY)
              .frame(width: layout.latency.width, height: layout.latency.height, alignment: .top)
          } else {
            Pill(Text(verbatim: words).font(.desktop(12.5, .medium)).monospacedDigit(), tone: tone)
              .contentShape(Rectangle())
              .padding(.horizontal, RemoteDesktopLayout.latencyMargin.width)
              .padding(.vertical, RemoteDesktopLayout.latencyMargin.height)
          }
        }
        .background(Color.clear.contentShape(Around(picture: picture)))
      }
      .buttonStyle(RemoteDesktopPressStyle())
      .accessibilityLabel(Text("Latency", tableName: "Yuyu"))
      .accessibilityValue(Text(verbatim: words))
      .accessibilityHint("Stream diagnostics")
      .accessibilityAddTraits(.updatesFrequently)
    }
  }

  /// Nothing before the first picture and after the last one, when a card says how things are.
  private var words: String? {
    guard stream.hasRenderedFrame, !stream.isWaitingForHost, stream.phase == .live || stream.phase == .reconnecting
    else { return nil }
    let bundle = ShownLanguage.resources(of: .main)
    if stream.health == .reconnecting {
      return String(localized: "Reconnecting…", bundle: bundle, locale: ShownLanguage.locale)
    }
    guard let delay = stream.latency.shownMs ?? stream.displayRttMs else { return nil }
    let number = String(Int(max(1, delay.rounded())))
    return stream.health == .poor
      ? RemoteDesktopText.string("Poor network, \(number) ms")
      : String(localized: "\(number) ms", bundle: bundle, locale: ShownLanguage.locale)
  }

  /// What a finger may hit around the words: as much as the picture leaves. Where the picture is seen,
  /// it is the computer that is tapped.
  private nonisolated struct Around: Shape {
    let picture: CGRect?

    func path(in rect: CGRect) -> Path { picture.map { Path(rect).subtracting(Path($0)) } ?? Path(rect) }
  }

  /// The pill in the toolbar: always as wide, with what is said before the number on a line of its own.
  private struct Tile: View {
    let words: String
    let tone: Tone
    let room: CGSize

    var body: some View {
      let number = words.rangeOfCharacter(from: .decimalDigits)?.lowerBound ?? words.startIndex
      let lines = [words[..<number], words[number...]].map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty }
      Text(verbatim: lines.joined(separator: "\n"))
        .font(.desktop(12.5, .medium, for: lines, on: 1, in: room.width - 4, always: true))
        .monospacedDigit()
        .foregroundStyle(tone.ink)
        .multilineTextAlignment(.center)
        .lineLimit(lines.count)
        .minimumScaleFactor(0.75)
        .padding(2)
        .frame(width: room.width)
        .frame(minHeight: 22)
        .background(tone.tint, in: RoundedRectangle(cornerRadius: Palette.radii(dark: true).pill, style: .continuous))
        .contentShape(Rectangle())
        .frame(height: room.height)
    }
  }
}

/// How the stream does: `summary` in one line, the view in full.
struct RemoteDesktopDiagnostics: View {
  let host: HostModel
  let stream: RemoteDesktopStream

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let node = stream.rdNodeName {
        VStack(alignment: .leading, spacing: 3) {
          Text("Video via \(node)", tableName: "Yuyu")
          Text("Session via \(controlRoute)", tableName: "Yuyu")
        }
        .foregroundStyle(.white.opacity(0.9))
        .font(.desktop(12, .medium))
        .fixedSize(horizontal: false, vertical: true)
      }

      LazyVGrid(
        columns: [
          GridItem(.flexible(), spacing: 10, alignment: .leading),
          GridItem(.flexible(), spacing: 10, alignment: .leading),
        ],
        spacing: 8
      ) {
        cell("Transport", Self.route(stream.routeKind))
        cell("E2E RTT", Self.milliseconds(stream.displayRttMs))
        cell("Encode", encode)
        cell("Decode", Self.milliseconds(stream.displayDecodeMs))
        cell("Frame rate", Self.frames(stream.displayFps))
        cell("Bitrate", Self.bitrate(stream.displayBitrateBps))
        cell("Est. bandwidth", Self.bitrate(stream.displayEstimatedBandwidthBps))
        cell("Resolution", resolution)
        cell("IDR / min", "\(stream.displayIdrPerMin)")
        cell("Dropped frames", "\(stream.displayDroppedFrames)")
      }

      Toggle(isOn: Binding(get: { stream.localCursorEnabled }, set: { stream.setLocalCursor($0) })) {
        Text("Local cursor")
          .font(.desktop(13, .medium))
          .foregroundStyle(.white.opacity(0.9))
      }
      .tint(Palette.switchOn)
      .frame(minHeight: 48)
    }
  }

  private func cell(_ label: LocalizedStringKey, _ value: String) -> some View {
    VStack(alignment: .leading, spacing: 1.5) {
      Text(label)
        .font(.desktop(10.5, .medium))
        .foregroundStyle(.white.opacity(0.58))
      Text(verbatim: value)
        .font(Typography.mono(12, relativeTo: .caption))
        .foregroundStyle(.white.opacity(0.95))
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
    .accessibilityElement(children: .combine)
  }

  /// The route, the delay and the frame rate, or what the connection is up to without them.
  static func summary(host: HostModel, stream: RemoteDesktopStream) -> String {
    guard !stream.isWaitingForHost else { return host.statusLabel }
    switch stream.phase {
    case .connecting, .connectingP2p: return String(localized: "Connecting…")
    case .reconnecting: return String(localized: "Reconnecting…")
    case .paused: return String(localized: "Stream paused")
    case .closed, .failed, .restricted: return String(localized: "Remote desktop session ended.")
    case .live: break
    }
    var parts: [String] = []
    if let node = stream.rdNodeName {
      parts.append(RemoteDesktopText.string("Video via \(node)"))
    } else if let route = shortRoute(stream.routeKind) {
      parts.append(route)
    }
    if let delay = stream.displayRttMs ?? stream.displayDecodeMs { parts.append(milliseconds(max(1, delay))) }
    if let rate = stream.displayFps, rate > 0 { parts.append(frames(rate)) }
    return parts.isEmpty ? host.displayName : parts.joined(separator: " · ")
  }

  private var controlRoute: String {
    switch host.activeRouteInfo.kind {
    case .direct: return String(localized: "Direct")
    case .ownRelay(_, let name, _): return name
    case .officialRelay(let origin, _, _), .communityRelay(let origin, _, _):
      guard let account = host.app?.account else { return String(localized: "Relay") }
      return account.regionStatus.regionLabel(origin, main: account.services.relay) ?? String(localized: "Relay")
    case .mainRelay: return String(localized: "Main relay")
    case .disconnected: return host.statusLabel
    }
  }

  private static func shortRoute(_ route: RemoteDesktopRouteKind?) -> String? {
    switch route {
    case .lanDirect: String(localized: "LAN Direct")
    case .direct: String(localized: "Direct")
    case .p2p: String(localized: "P2P Direct")
    case .ownRelay: String(localized: "Own Relay")
    case .officialRelay: String(localized: "Official Relay")
    case .ssh: "SSH"
    case .local: String(localized: "Local")
    case .relay: String(localized: "Relay")
    case .rdRelay: RemoteDesktopText.string("Sponsored")
    case nil: nil
    }
  }

  private static func route(_ route: RemoteDesktopRouteKind?) -> String {
    switch route {
    case .ownRelay: String(localized: "Self-Hosted Relay")
    case .rdRelay: RemoteDesktopText.string("Sponsored node")
    default: shortRoute(route) ?? "—"
    }
  }

  private static func milliseconds(_ value: Double?) -> String {
    guard let value, value.isFinite, value >= 0 else { return "—" }
    return String(format: "%.0f ms", value.rounded())
  }

  private static func frames(_ value: Double?) -> String {
    guard let value, value.isFinite, value > 0 else { return "—" }
    return String(format: "%.0f fps", value.rounded())
  }

  private static func bitrate(_ bps: Double?) -> String {
    guard let bps, bps.isFinite, bps > 0 else { return "—" }
    return bps >= 1_000_000
      ? String(format: "%.1f Mbps", bps / 1_000_000) : String(format: "%.0f Kbps", bps / 1_000)
  }

  private var encode: String {
    let kind = stream.displayHardwareEncoded ? String(localized: "HW") : String(localized: "SW")
    guard let ms = stream.displayEncodeMs else { return kind }
    return "\(kind) · \(Self.milliseconds(ms))"
  }

  private var resolution: String {
    if let stats = stream.sessionStats, stats.width > 0, stats.height > 0 {
      return "\(stats.width)×\(stats.height)"
    }
    if let size = stream.pictureSize, size.width > 0, size.height > 0 {
      return "\(Int(size.width))×\(Int(size.height))"
    }
    return "—"
  }
}
