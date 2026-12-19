import SwiftUI
import YuyuKit

struct YuyuMonster {
  let body: CGPath
  let mouth: CGPath?
  let tooth: CGPath?
  let eyes: [YuyuMonsterEye]
}

struct YuyuMonsterEye {
  let white: CGPath
  let pupil: CGPath
  let x: CGFloat
  let y: CGFloat
  let radius: CGFloat
  var smile: YuyuMonsterSmile?
}

/// One-eyed figures squint when done, since a lone thin lid reads as a missing eye.
struct YuyuMonsterSmile {
  let cheekX: CGFloat
  let cheekY: CGFloat
  let cheekRadius: CGFloat
  let pupilY: CGFloat
}

extension BotAvatarPreset {
  var displayLabel: String {
    ShownLanguage.resources(of: .main)
      .localizedString(forKey: "bot.avatar.\(resolvedAnimal.rawValue)", value: nil, table: "Yuyu")
  }
}

/// The figure is drawn on the same 512-unit artboard as the desktop and Android avatars.
/// SwiftUI interpolates just the layer transforms. No display link runs between blinks or hops.
struct YuyuMonsterView: View {
  let preset: BotAvatarPreset
  let palette: BotAvatarPalette
  let size: CGFloat
  var status: BotStatus?
  var unread = false
  var quiet = false

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var done = false
  @State private var lift: CGFloat = 0
  @State private var gaze: CGFloat = 0
  @State private var blinking = false

  private enum Motion { case idle, working, needs, done }
  private static let ink = Color(hex: 0x18161D)
  private static let ivory = Color(hex: 0xFFFCF4)
  private var scale: CGFloat { size / 512 }
  private var happy: Bool { done || (unread && (status == .idle || status == nil)) }

  private var motion: Motion? {
    guard size >= 20, !quiet, !reduceMotion else { return nil }
    switch status {
    case .running: return .working
    case .needsYou: return .needs
    case .paused: return nil
    case .idle, nil: return done ? .done : (unread ? nil : .idle)
    }
  }

  private var drawing: some View {
    let figure = YuyuMonsterData.figures[preset.resolvedAnimal.rawValue] ?? YuyuMonsterData.figures["fox"]!
    return ZStack {
      path(figure.body).fill(palette.swatchColor)
      if let mouth = figure.mouth { path(mouth).fill(Self.ink) }
      if let tooth = figure.tooth { path(tooth).fill(Self.ivory) }
      ForEach(figure.eyes, id: \.x) { eye in
        if happy, let smile = eye.smile {
          smileEye(eye, smile)
        } else if status == .paused || happy {
          lid(eye)
        } else {
          openEye(eye)
        }
      }
    }
    .frame(width: size, height: size)
    .offset(y: -lift * scale)
    .opacity(status == .paused ? 0.58 : 1)
    .allowsHitTesting(false)
  }

  var body: some View {
    drawing
      .onChange(of: status) { (old: BotStatus?, new: BotStatus?) in
        done = (old == .running || old == .needsYou) && new == .idle
      }
      .onChange(of: unread) { (_, new: Bool) in
        if new && (status == .idle || status == nil) { done = true }
      }
      .task(id: done) { await endFlourish() }
      .task(id: motion) { await resetMotion() }
  }

  private func endFlourish() async {
    guard done else { return }
    try? await Task.sleep(for: .milliseconds(950))
    if !Task.isCancelled { done = false }
  }

  private func resetMotion() async {
    lift = 0
    gaze = 0
    blinking = false
    if let motion { try? await animate(motion) }
  }

  private func path(_ source: CGPath) -> Path {
    Path(source).applying(CGAffineTransform(scaleX: scale, y: scale))
  }

  private func openEye(_ eye: YuyuMonsterEye) -> some View {
    let white = path(eye.white)
    let alert = status == .needsYou
    return ZStack {
      white.fill(Self.ivory)
      path(eye.pupil).fill(Self.ink)
        .offset(x: gaze * scale)
        .clipShape(white)
    }
    .frame(width: size, height: size)
    .scaleEffect(
      x: alert ? 1.06 : 1, y: alert ? 1.12 : (blinking ? 0.06 : 1),
      anchor: UnitPoint(x: eye.x / 512, y: eye.y / 512))
  }

  /// Cutting the eye, rather than painting the cheek over it, leaves no pale fringe.
  private func smileEye(_ eye: YuyuMonsterEye, _ smile: YuyuMonsterSmile) -> some View {
    let white = path(eye.white)
    let r = smile.cheekRadius
    var outside = Path(CGRect(x: 0, y: 0, width: 512, height: 512))
    outside.addEllipse(in: CGRect(x: smile.cheekX - r, y: smile.cheekY - r, width: 2 * r, height: 2 * r))
    return ZStack {
      white.fill(Self.ivory)
      path(eye.pupil).fill(Self.ink)
        .offset(y: smile.pupilY * scale)
        .clipShape(white)
    }
    .frame(width: size, height: size)
    .clipShape(outside.applying(CGAffineTransform(scaleX: scale, y: scale)), style: FillStyle(eoFill: true))
  }

  private func lid(_ eye: YuyuMonsterEye) -> some View {
    let r = eye.radius
    let bend = happy ? -r : r
    var curve = Path()
    curve.move(to: CGPoint(x: eye.x - 0.66 * r, y: eye.y - 0.15 * bend))
    curve.addQuadCurve(
      to: CGPoint(x: eye.x + 0.66 * r, y: eye.y - 0.15 * bend),
      control: CGPoint(x: eye.x, y: eye.y + 0.6 * bend))
    return curve.applying(CGAffineTransform(scaleX: scale, y: scale))
      .stroke(Self.ink, style: StrokeStyle(lineWidth: max(12, r * 0.18) * scale, lineCap: .round))
  }

  private func animate(_ motion: Motion) async throws {
    if motion == .idle {
      try await Task.sleep(for: .seconds(Double.random(in: 2.5...4.2)))
    }
    while !Task.isCancelled {
      switch motion {
      case .idle:
        withAnimation(.easeIn(duration: 0.08)) { blinking = true }
        try await Task.sleep(for: .milliseconds(80))
        withAnimation(.easeOut(duration: 0.12)) { blinking = false }
        try await Task.sleep(for: .milliseconds(4320))
      case .working:
        withAnimation(.easeInOut(duration: 1.2)) {
          gaze = gaze < 0 ? 14 : -14
          lift = lift == 0 ? 9 : 0
        }
        try await Task.sleep(for: .milliseconds(1200))
      case .needs, .done:
        withAnimation(.easeOut(duration: 0.18)) { lift = 18 }
        try await Task.sleep(for: .milliseconds(180))
        withAnimation(.easeIn(duration: 0.22)) { lift = 0 }
        if motion == .done { return }
        try await Task.sleep(for: .milliseconds(2420))
      }
    }
  }
}
