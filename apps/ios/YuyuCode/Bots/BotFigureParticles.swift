import SwiftUI
import UIKit
import YuyuKit

/// Manages active confetti and heart particle batches for one avatar without polling when empty.
/// Delegates pruning to `BotFigureParticleBuffer` and always schedules cleanup for the earliest
/// particle expiry so sustained petting never accumulates dead particles.
@Observable
final class BotFigureParticleStore {
  private var buffer = BotFigureParticleBuffer()
  @ObservationIgnored private var pruneTask: Task<Void, Never>?
  @ObservationIgnored private var scheduledExpiry: TimeInterval?

  var particles: [BotFigureParticle] { buffer.particles }

  isolated deinit {
    pruneTask?.cancel()
  }

  /// Spawns one confetti burst (16 pieces) or heart beat (3 hearts) scaled to `size`.
  func emit(_ kind: BotFigureParticleKind, size: CGFloat, now: TimeInterval = Date.now.timeIntervalSinceReferenceDate) {
    buffer.emit(kind, size: Double(size), now: now)
    schedulePrune(now: now)
  }

  func clear() {
    pruneTask?.cancel()
    pruneTask = nil
    scheduledExpiry = nil
    if !buffer.particles.isEmpty {
      buffer.clear()
    }
  }

  private func schedulePrune(now: TimeInterval = Date.now.timeIntervalSinceReferenceDate) {
    guard let earliestEnd = buffer.nextExpiry else {
      pruneTask?.cancel()
      pruneTask = nil
      scheduledExpiry = nil
      return
    }
    // Keep an already-scheduled earlier cleanup intact so new heart beats never postpone eviction.
    if pruneTask != nil, let scheduled = scheduledExpiry, scheduled <= earliestEnd + 0.02 {
      return
    }
    pruneTask?.cancel()
    scheduledExpiry = earliestEnd
    let delay = max(0.02, earliestEnd - now + 0.02)
    pruneTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      guard !Task.isCancelled, let self else { return }
      let tickNow = Date.now.timeIntervalSinceReferenceDate
      self.pruneTask = nil
      self.scheduledExpiry = nil
      self.buffer.prune(at: tickNow)
      if !self.buffer.particles.isEmpty {
        self.schedulePrune(now: tickNow)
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

/// Custom single-touch recognizer that yields immediately when the finger moves more than 12 pt
/// in window coordinates (so scrolling a `List` or `ScrollView` never feels sticky) while reporting
/// exact finger-down and finger-up timing for 480 ms long-press petting and 900 ms triple-taps.
private final class BotAvatarPressRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
  var onDown: (() -> Void)?
  var onUp: (() -> Void)?
  var onCancel: (() -> Void)?

  private var activeTouch: UITouch?
  private var startWindowPoint: CGPoint = .zero
  private let maxDragDistance: CGFloat = 12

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
