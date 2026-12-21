import SwiftUI
import UIKit
import YuyuKit

/// Particle kind emitted beside a preset Bot avatar (never clipped by the avatar squircle).
enum BotFigureParticleKind: Sendable {
  case confetti
  case heart
}

/// One confetti piece or floating heart with precomputed deterministic trajectory matching desktop
/// `motion.ts` (`particles(kind, size)`).
struct BotFigureParticle: Identifiable, Sendable {
  let id: UInt64
  let kind: BotFigureParticleKind
  let startedAt: TimeInterval
  let duration: TimeInterval
  /// Starting origin as fraction of avatar `size` (`0...1`).
  let originX: Double
  let originY: Double
  /// Displacement in points over `duration`.
  let dx: Double
  let dy: Double
  let width: Double
  let height: Double
  let isRound: Bool
  let spinDegrees: Double
  let fromScale: Double
  let toScale: Double
  let palette: BotAvatarPalette
}

/// Manages active confetti and heart particle batches for one avatar without polling when empty.
@Observable
final class BotFigureParticleStore {
  private(set) var particles: [BotFigureParticle] = []
  @ObservationIgnored private var nextId: UInt64 = 0
  @ObservationIgnored private var pruneTask: Task<Void, Never>?

  private static let confettiPalettes: [BotAvatarPalette] = [.fox, .amber, .cyan, .rose, .indigo, .sage]

  isolated deinit {
    pruneTask?.cancel()
  }

  /// Spawns one confetti burst (16 pieces) or heart beat (3 hearts) scaled to `size`.
  func emit(_ kind: BotFigureParticleKind, size: CGFloat, now: TimeInterval = Date.now.timeIntervalSinceReferenceDate) {
    let u = Double(size) / 100.0
    let batch: [BotFigureParticle]
    switch kind {
    case .heart:
      batch = (0..<3).map { i in
        nextId &+= 1
        return BotFigureParticle(
          id: nextId,
          kind: .heart,
          startedAt: now,
          duration: (1300.0 + Double(i) * 150.0) / 1000.0,
          originX: 0.50 + Double(i - 1) * 0.16 + Double.random(in: -0.03...0.03),
          originY: 0.34,
          dx: Double.random(in: -9.0...9.0) * u,
          dy: -48.0 * u,
          width: 16.0 * u,
          height: 15.0 * u,
          isRound: false,
          spinDegrees: 0,
          fromScale: 0.4,
          toScale: 1.1,
          palette: .rose)
      }
    case .confetti:
      batch = (0..<16).map { i in
        nextId &+= 1
        let angle = -Double.pi / 2 + Double.random(in: -1.3...1.3)
        let distance = Double.random(in: 34.0...64.0)
        let round = i.isMultiple(of: 3)
        return BotFigureParticle(
          id: nextId,
          kind: .confetti,
          startedAt: now,
          duration: Double.random(in: 1.1...1.5),
          originX: 0.50,
          originY: 0.42,
          dx: cos(angle) * distance * u,
          dy: (sin(angle) * distance + 26.0) * u,
          width: (round ? 5.2 : 4.0) * u,
          height: (round ? 5.2 : 8.0) * u,
          isRound: round,
          spinDegrees: Double.random(in: -360.0...360.0),
          fromScale: 0.6,
          toScale: 1.0,
          palette: Self.confettiPalettes[i % Self.confettiPalettes.count])
      }
    }
    particles.append(contentsOf: batch)
    schedulePrune()
  }

  func clear() {
    pruneTask?.cancel()
    pruneTask = nil
    if !particles.isEmpty {
      particles.removeAll()
    }
  }

  private func schedulePrune() {
    pruneTask?.cancel()
    guard let latestEnd = particles.map({ $0.startedAt + $0.duration }).max() else { return }
    let delay = max(0.05, latestEnd - Date.now.timeIntervalSinceReferenceDate + 0.05)
    pruneTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled, let self else { return }
      let now = Date.now.timeIntervalSinceReferenceDate
      self.particles.removeAll { now >= $0.startedAt + $0.duration }
      if !self.particles.isEmpty {
        self.schedulePrune()
      }
    }
  }
}

/// GPU-composited Canvas rendering confetti pieces and floating hearts outside the avatar tile clip.
struct BotFigureParticlesView: View {
  let particles: [BotFigureParticle]
  let size: CGFloat
  let paused: Bool

  private static let blushColor = Color(.sRGB, red: 1.0, green: 0x8F / 255.0, blue: 0xA3 / 255.0)

  var body: some View {
    TimelineView(.animation(paused: paused || particles.isEmpty)) { timeline in
      let now = timeline.date.timeIntervalSinceReferenceDate
      Canvas { context, canvasSize in
        let padX = (canvasSize.width - size) * 0.5
        let padY = (canvasSize.height - size) * 0.5
        for particle in particles {
          let elapsed = now - particle.startedAt
          guard elapsed >= 0, elapsed <= particle.duration else { continue }
          let rawT = elapsed / particle.duration
          let k =
            particle.kind == .heart
            ? BotAvatarMotionCurve.cubicBezier(rawT, x1: 0, y1: 0, x2: 0.58, y2: 1)
            : BotAvatarMotionCurve.cubicBezier(rawT, x1: 0.15, y1: 0.7, x2: 0.4, y2: 1)

          let x = padX + particle.originX * Double(size) + particle.dx * k
          let y = padY + particle.originY * Double(size) + particle.dy * k
          let scale = particle.fromScale + (particle.toScale - particle.fromScale) * k
          // Fade out over the second half of flight so steep ease-out motion stays visible while expanding.
          let opacity = max(0, 1.0 - rawT * rawT)

          var piece = context
          piece.opacity *= opacity
          piece.translateBy(x: x, y: y)
          if particle.spinDegrees != 0 {
            piece.rotate(by: .degrees(particle.spinDegrees * k))
          }
          piece.scaleBy(x: scale, y: scale)

          switch particle.kind {
          case .heart:
            let path = Self.heartPath(width: particle.width, height: particle.height)
            piece.fill(path, with: .color(Self.blushColor))
          case .confetti:
            let rect = CGRect(
              x: -particle.width * 0.5, y: -particle.height * 0.5,
              width: particle.width, height: particle.height)
            let path =
              particle.isRound
              ? Path(ellipseIn: rect)
              : Path(roundedRect: rect, cornerRadius: max(0.8, Double(size) / 100.0))
            piece.fill(path, with: .color(particle.palette.swatchColor))
          }
        }
      }
    }
    // Generous drawing canvas around the avatar tile so bursts fly past the squircle border.
    .frame(width: size * 2.4, height: size * 2.4)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  /// Desktop heart silhouette mapped from viewBox `(-8.5, -1.5, 17, 16)`.
  private static func heartPath(width: Double, height: Double) -> Path {
    let sx = width / 17.0
    let sy = height / 16.0
    func pt(_ x: Double, _ y: Double) -> CGPoint {
      CGPoint(x: x * sx, y: (y - 6.5) * sy)
    }
    var path = Path()
    path.move(to: pt(0, 3))
    path.addCurve(to: pt(-8, 4), control1: pt(-3, -1), control2: pt(-8, 0))
    path.addCurve(to: pt(0, 14), control1: pt(-8, 8), control2: pt(-3, 11))
    path.addCurve(to: pt(8, 4), control1: pt(3, 11), control2: pt(8, 8))
    path.addCurve(to: pt(0, 3), control1: pt(8, 0), control2: pt(3, -1))
    path.closeSubpath()
    return path
  }
}

/// Transparent UIKit touch overlay for interactive hero avatars. Detects touch-down, continuous
/// hold release, and quick taps without delaying or blocking enclosing `List`/`ScrollView` pans,
/// and remains invisible to VoiceOver so accessibility labels never change.
struct BotAvatarTouchOverlay: UIViewRepresentable {
  let onDown: () -> Void
  let onUp: () -> Void
  let onCancel: () -> Void

  func makeUIView(context: Context) -> BotAvatarTouchView {
    let view = BotAvatarTouchView()
    view.updateHandlers(onDown: onDown, onUp: onUp, onCancel: onCancel)
    return view
  }

  func updateUIView(_ uiView: BotAvatarTouchView, context: Context) {
    uiView.updateHandlers(onDown: onDown, onUp: onUp, onCancel: onCancel)
  }
}

final class BotAvatarTouchView: UIView {
  private let recognizer = BotAvatarPressRecognizer()

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    isOpaque = false
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    addGestureRecognizer(recognizer)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func updateHandlers(onDown: @escaping () -> Void, onUp: @escaping () -> Void, onCancel: @escaping () -> Void) {
    recognizer.onDown = onDown
    recognizer.onUp = onUp
    recognizer.onCancel = onCancel
  }
}

/// Custom single-touch recognizer that yields immediately when the finger moves more than 10 pt
/// in window coordinates (so scrolling a `List` or `ScrollView` never feels sticky) while reporting
/// exact finger-down and finger-up timing for 480 ms long-press petting and 900 ms triple-taps.
private final class BotAvatarPressRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
  var onDown: (() -> Void)?
  var onUp: (() -> Void)?
  var onCancel: (() -> Void)?

  private var activeTouch: UITouch?
  private var startWindowPoint: CGPoint = .zero
  private let maxDragDistance: CGFloat = 10

  override init(target: Any?, action: Selector?) {
    super.init(target: target, action: action)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
    delegate = self
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    guard activeTouch == nil, let touch = touches.first else { return }
    activeTouch = touch
    startWindowPoint = touch.location(in: view?.window)
    state = .began
    onDown?()
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesMoved(touches, with: event)
    guard let activeTouch, touches.contains(activeTouch) else { return }
    let current = activeTouch.location(in: view?.window)
    if hypot(current.x - startWindowPoint.x, current.y - startWindowPoint.y) > maxDragDistance {
      self.activeTouch = nil
      state = .cancelled
      onCancel?()
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    guard let activeTouch, touches.contains(activeTouch) else { return }
    self.activeTouch = nil
    state = .ended
    onUp?()
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    guard let activeTouch, touches.contains(activeTouch) else { return }
    self.activeTouch = nil
    state = .cancelled
    onCancel?()
  }

  override func reset() {
    super.reset()
    activeTouch = nil
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    true
  }
}
