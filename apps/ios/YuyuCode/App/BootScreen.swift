import SwiftUI
import UIKit
import YuyuKit

/// When the process started, read by the boot screen's three-second limit.
enum BootClock {
  static let start = ContinuousClock.now
  /// Set once the boot screen gave way, so a page drawn again (a new language or text size) does
  /// not bring it back.
  @MainActor static var done = false

  static var elapsed: TimeInterval {
    let gone = ContinuousClock.now - start
    return Double(gone.components.seconds) + Double(gone.components.attoseconds) / 1e18
  }
}

/// The app's first screen after the launch screen: the same icon at the same place, its glow
/// breathing, and the real step below it once the wait passes 400 ms. It gives way as soon as Home
/// with lists, Welcome, the lock or another page can draw, and after three seconds at most.
struct BootScreen: View {
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var scenePhase
  @State private var gate = BootGate()
  @State private var step: BootGate.Step = .finding
  @State private var detail = false
  @State private var leaving = false
  @State private var gone = BootClock.done
  /// The scene reads as in the background until it first comes in front.
  @State private var cameForward = false

  var body: some View {
    if !gone {
      BootFace(step: step, detail: detail)
        .opacity(leaving ? 0 : 1)
        .allowsHitTesting(!leaving)
        .onChange(of: scenePhase, initial: true) { _, phase in
          if phase != .background { cameForward = true }
        }
        .task { await follow() }
    }
  }

  private var input: BootGate.Input {
    let dials = app.dialsHosts
    let opened = app.paths.values.contains { !$0.isEmpty }
    let otherPage =
      app.phase == .welcome || app.lock.locked || app.pairing != nil || app.openedPairing != nil
      || app.pairingLinks.hasTarget || app.needsLocalNetworkNote || app.remoteDesktop != nil
      || app.newSession != nil || app.selection != nil || opened
    let hosts = app.hosts.map { host -> BootGate.Host in
      let link: BootGate.Link
      switch host.state {
      case _ where !dials: link = .waiting
      case .connecting, .reconnecting: link = .connecting
      case .connected: link = .connected
      case .hostOffline, .unreachable: link = .failed
      }
      return BootGate.Host(name: host.displayName, link: link, loaded: host.loaded)
    }
    return BootGate.Input(
      elapsed: BootClock.elapsed, otherPage: otherPage, foreground: scenePhase != .background || !cameForward,
      hosts: hosts)
  }

  /// Reads the app every frame-ish until it gives way; the loop ends within three seconds.
  private func follow() async {
    while !Task.isCancelled {
      switch gate.update(input) {
      case .show(let next):
        if next != step { step = next }
        if !detail && BootGate.showsDetail(elapsed: BootClock.elapsed) {
          withAnimation(.easeOut(duration: 0.16)) { detail = true }
        }
      case .yield:
        BootClock.done = true
        withAnimation(.easeOut(duration: 0.2)) {
          leaving = true
        } completion: {
          gone = true
        }
        return
      }
      try? await Task.sleep(for: .milliseconds(50))
    }
  }
}

/// The design's colors, fixed like the launch screen's and in the system's appearance, which the
/// launch screen is drawn in, so the two meet without a flash.
private struct BootColors {
  let background: Color
  let track: Color
  let text: Color
  let glow: Color

  init(dark: Bool) {
    background = dark ? Color(red: 0x14 / 255, green: 0x14 / 255, blue: 0x16 / 255) : .white
    track = dark ? Color.white.opacity(0.12) : Color(red: 20 / 255, green: 20 / 255, blue: 30 / 255).opacity(0.08)
    text =
      dark
      ? Color(red: 0x8B / 255, green: 0x8B / 255, blue: 0x92 / 255)
      : Color(red: 0x8E / 255, green: 0x8E / 255, blue: 0x93 / 255)
    glow = Color(red: 0, green: 122 / 255, blue: 1).opacity(dark ? 0.3 : 0.2)
  }
}

private struct BootFace: View {
  let step: BootGate.Step
  let detail: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var breathing = false
  @State private var lit = false
  private let colors = BootColors(dark: Self.systemDark)

  /// The screen's appearance, which the launch screen follows, not the one the app chose.
  private static var systemDark: Bool {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    return scene?.screen.traitCollection.userInterfaceStyle == .dark
  }

  var body: some View {
    GeometryReader { proxy in
      let x = proxy.size.width / 2
      let y = proxy.size.height / 2
      ZStack {
        colors.background
        glow.position(x: x, y: y)
        // The launch screen's own image, so the icon is the same to the pixel.
        Image("BootIcon")
          .resizable()
          .frame(width: 128, height: 128)
          .position(x: x, y: y)
        Group {
          track.position(x: x, y: y + 56 + 34 + 2)
          Text(line)
            .font(.system(size: 13.5))
            .foregroundStyle(colors.text)
            .lineLimit(1)
            .frame(width: proxy.size.width - 48, height: 20)
            .position(x: x, y: y + 56 + 34 + 4 + 14 + 10)
        }
        .opacity(detail ? 1 : 0)
      }
    }
    .ignoresSafeArea()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: line))
    .accessibilityAddTraits([.updatesFrequently, .isModal])
    .onAppear {
      // The launch screen has no glow: it comes up instead of appearing at once.
      withAnimation(.easeOut(duration: 0.4)) { lit = true }
      guard !reduceMotion else { return }
      withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) { breathing = true }
    }
  }

  /// The design's glow: 132 points, breathing from 0.96 and 75% to 1.06 and full over 2.8 s.
  private var glow: some View {
    Circle()
      .fill(
        RadialGradient(colors: [colors.glow, colors.glow.opacity(0)], center: .center, startRadius: 0, endRadius: 66)
      )
      .frame(width: 132, height: 132)
      .scaleEffect(reduceMotion ? 1 : (breathing ? 1.06 : 0.96))
      .opacity(reduceMotion ? 1 : (breathing ? 1 : 0.75))
      .opacity(lit ? 1 : 0)
  }

  private var track: some View {
    let width: CGFloat = 168
    return ZStack(alignment: .leading) {
      Capsule().fill(colors.track)
      Capsule()
        .fill(
          LinearGradient(
            colors: [Color(red: 0x5C / 255, green: 0xB3 / 255, blue: 1), Color(red: 0, green: 0x7A / 255, blue: 1)],
            startPoint: .leading, endPoint: .trailing)
        )
        .offset(x: (step.progress - 1) * width)
        .animation(.timingCurve(0.22, 0.7, 0.2, 1, duration: 0.7), value: step.progress)
    }
    .frame(width: width, height: 4)
    .clipShape(Capsule())
  }

  private var line: String {
    let bundle = ShownLanguage.resources(of: .main)
    let locale = ShownLanguage.locale
    switch step {
    case .finding:
      return String(localized: "Looking for your computer…", table: "Yuyu", bundle: bundle, locale: locale)
    case .connecting(let name):
      return String(localized: "Connecting to \(name)…", table: "Yuyu", bundle: bundle, locale: locale)
    case .loading:
      return String(localized: "Loading sessions…", table: "Yuyu", bundle: bundle, locale: locale)
    }
  }
}
