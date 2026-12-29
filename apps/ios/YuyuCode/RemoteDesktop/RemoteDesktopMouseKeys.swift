import SwiftUI
import UIKit
import YuyuKit

/// The mouse buttons and the wheel kept on screen, which act where the pointer is.
struct RemoteDesktopMouseKeys: View {
  let layout: RemoteDesktopLayout
  let stream: RemoteDesktopStream

  var body: some View {
    ZStack {
      key(.left, at: layout.leftKey)
      key(.right, at: layout.rightKey)
      key(.middle, at: layout.middleKey)
      MouseWheel(stream: stream)
        .frame(width: layout.wheelHit.width, height: layout.wheelHit.height)
        .position(x: layout.wheelHit.midX, y: layout.wheelHit.midY)
    }
  }

  private func key(_ button: RemoteDesktopInputEvent.MouseButton, at center: CGPoint) -> some View {
    MouseKey(button: button, stream: stream)
      .frame(width: RemoteDesktopLayout.keyArea, height: RemoteDesktopLayout.keyArea)
      .position(center)
  }
}

private struct MouseKey: UIViewRepresentable {
  let button: RemoteDesktopInputEvent.MouseButton
  let stream: RemoteDesktopStream

  func makeUIView(context: Context) -> MouseKeyView { MouseKeyView(button: button, stream: stream) }
  func updateUIView(_ view: MouseKeyView, context: Context) {}
}

private struct MouseWheel: UIViewRepresentable {
  let stream: RemoteDesktopStream

  func makeUIView(context: Context) -> MouseWheelView { MouseWheelView(stream: stream) }
  func updateUIView(_ view: MouseWheelView, context: Context) {}
}

/// Dark enough to read on a white page, light enough to be seen on the black around the picture.
private enum KeyLook {
  static let ground = UIColor(white: 0.2, alpha: 0.62)
  static let edge = UIColor(white: 1, alpha: 0.28)
  static let ink = UIColor(white: 1, alpha: 0.96)
  static let resting: CGFloat = 0.75
}

/// A mouse button as a circle. It is down for as long as the finger is on it, wherever that finger
/// drifts, so another finger on the picture drags.
private final class MouseKeyView: UIView {
  private let button: RemoteDesktopInputEvent.MouseButton
  private let stream: RemoteDesktopStream
  private let disc = CAShapeLayer()
  private let filled = CAShapeLayer()
  private let outline = CAShapeLayer()
  private let haptic = UIImpactFeedbackGenerator(style: .light)
  private var isDown = false

  init(button: RemoteDesktopInputEvent.MouseButton, stream: RemoteDesktopStream) {
    self.button = button
    self.stream = stream
    super.init(frame: .zero)
    disc.fillColor = KeyLook.ground.cgColor
    disc.strokeColor = KeyLook.edge.cgColor
    disc.lineWidth = 1
    filled.fillColor = KeyLook.ink.cgColor
    outline.fillColor = UIColor.clear.cgColor
    outline.strokeColor = KeyLook.ink.cgColor
    outline.lineWidth = 1.8
    outline.lineJoin = .round
    for part in [disc, filled, outline] { layer.addSublayer(part) }
    alpha = KeyLook.resting

    isAccessibilityElement = true
    accessibilityTraits = .button
    accessibilityLabel =
      switch button {
      case .left: RemoteDesktopText.string("Left mouse button")
      case .right: RemoteDesktopText.string("Right mouse button")
      case .middle: RemoteDesktopText.string("Middle mouse button")
      }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    let side = RemoteDesktopLayout.key
    let circle = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
    disc.path = CGPath(ellipseIn: circle.insetBy(dx: 0.5, dy: 0.5), transform: nil)
    drawMouse(in: CGRect(x: bounds.midX - 9.5, y: bounds.midY - 13.5, width: 19, height: 27))
  }

  /// A mouse seen from above, with this button filled in.
  private func drawMouse(in body: CGRect) {
    let shell = CGPath(roundedRect: body, cornerWidth: body.width / 2, cornerHeight: body.width / 2, transform: nil)
    let split = body.minY + body.height * 0.43
    let lines = CGMutablePath()
    lines.addPath(shell)
    switch button {
    case .left, .right:
      let x = button == .left ? body.minX : body.midX
      let half = CGRect(x: x, y: body.minY, width: body.width / 2, height: split - body.minY)
      filled.path = shell.intersection(CGPath(rect: half, transform: nil))
      lines.addLines(between: [CGPoint(x: body.minX, y: split), CGPoint(x: body.maxX, y: split)])
      lines.addLines(between: [CGPoint(x: body.midX, y: body.minY), CGPoint(x: body.midX, y: split)])
    case .middle:
      let wheel = CGRect(x: body.midX - 3, y: body.minY + 4.5, width: 6, height: 10)
      filled.path = CGPath(roundedRect: wheel, cornerWidth: 3, cornerHeight: 3, transform: nil)
    }
    outline.path = lines
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) { press() }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { release() }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { release() }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { release() }
  }

  override func accessibilityActivate() -> Bool {
    press()
    release()
    return true
  }

  private func press() {
    guard !isDown else { return }
    isDown = true
    haptic.impactOccurred(intensity: 0.7)
    stream.pressMouseKey(button)
    show()
  }

  private func release() {
    guard isDown else { return }
    isDown = false
    stream.releaseMouseKey(button)
    show()
  }

  private func show() {
    disc.fillColor = (isDown ? UIColor(Palette.control) : KeyLook.ground).cgColor
    let ink = (isDown ? UIColor(Palette.onFill) : KeyLook.ink).cgColor
    filled.fillColor = ink
    outline.strokeColor = ink
    let still = UIAccessibility.isReduceMotionEnabled
    // A view takes no touches while it animates unless told to, which would lose a double click's second press.
    UIView.animate(withDuration: isDown || still ? 0 : 0.2, delay: 0, options: .allowUserInteraction) {
      self.alpha = self.isDown ? 1 : KeyLook.resting
      self.transform = self.isDown && !still ? CGAffineTransform(scaleX: 0.93, y: 0.93) : .identity
    }
  }
}

/// The scroll wheel as a slider that springs back to the middle: the further it is pushed, the faster
/// the page scrolls that way, for as long as the finger holds it there.
private final class MouseWheelView: UIView {
  private static let travel = (RemoteDesktopLayout.wheel.height - RemoteDesktopLayout.wheelSlider.height) / 2
  /// Around the middle nothing scrolls.
  private static let rest: CGFloat = 5
  /// In the computer's pixels a second.
  private static let slowest = 120.0
  private static let fastest = 2400.0
  /// What one step of a screen reader's gesture scrolls.
  private static let step = 240.0

  private let stream: RemoteDesktopStream
  private let strip = CAShapeLayer()
  private let slider = UIView()
  private let arrows = CAShapeLayer()
  private let haptic = UIImpactFeedbackGenerator(style: .light)
  /// Where on the slider the finger took hold of it.
  private var grip: CGFloat = 0
  private var push: CGFloat = 0
  /// Computers scroll by whole pixels, so what is left of one waits for the next turn.
  private var remainder = 0.0
  private var link: CADisplayLink?

  init(stream: RemoteDesktopStream) {
    self.stream = stream
    super.init(frame: .zero)
    strip.fillColor = KeyLook.ground.cgColor
    strip.strokeColor = KeyLook.edge.cgColor
    strip.lineWidth = 1
    layer.addSublayer(strip)
    slider.isUserInteractionEnabled = false
    slider.backgroundColor = UIColor(white: 0.93, alpha: 1)
    slider.layer.cornerRadius = RemoteDesktopLayout.wheelSlider.width / 2
    slider.bounds.size = RemoteDesktopLayout.wheelSlider
    addSubview(slider)
    arrows.fillColor = UIColor.clear.cgColor
    arrows.strokeColor = UIColor(white: 0.16, alpha: 1).cgColor
    arrows.lineWidth = 2
    arrows.lineCap = .round
    arrows.lineJoin = .round
    let middle = RemoteDesktopLayout.wheelSlider.width / 2
    let path = CGMutablePath()
    path.addLines(between: [
      CGPoint(x: middle - 4, y: 12), CGPoint(x: middle, y: 8), CGPoint(x: middle + 4, y: 12),
    ])
    path.addLines(between: [
      CGPoint(x: middle - 4, y: 20), CGPoint(x: middle, y: 24), CGPoint(x: middle + 4, y: 20),
    ])
    arrows.path = path
    slider.layer.addSublayer(arrows)
    alpha = KeyLook.resting

    isAccessibilityElement = true
    accessibilityTraits = .adjustable
    accessibilityLabel = RemoteDesktopText.string("Scroll wheel")
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = RemoteDesktopLayout.wheel
    let rect = CGRect(
      x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2, width: size.width, height: size.height)
    strip.path = CGPath(
      roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), cornerWidth: size.width / 2 - 0.5,
      cornerHeight: size.width / 2 - 0.5,
      transform: nil)
    slider.center = CGPoint(x: bounds.midX, y: bounds.midY + push)
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    stream.stopScrollGlide()
    guard link == nil, stream.canControl, let touch = touches.first else { return }
    let y = touch.location(in: self).y - bounds.midY
    // A finger on the slider takes hold of it. One beside it pulls the slider over.
    grip = abs(y) <= RemoteDesktopLayout.wheelSlider.height / 2 ? y : 0
    haptic.impactOccurred(intensity: 0.5)
    alpha = 1
    let link = CADisplayLink(target: self, selector: #selector(turn(_:)))
    link.add(to: .main, forMode: .common)
    self.link = link
    move(to: y)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard link != nil, let touch = touches.first else { return }
    move(to: touch.location(in: self).y - bounds.midY)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { letGo() }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { letGo() }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { letGo() }
  }

  override func accessibilityIncrement() {
    stream.stopScrollGlide()
    stream.sendTrackpadWheel(deltaX: 0, deltaY: -Self.step)
  }
  override func accessibilityDecrement() {
    stream.stopScrollGlide()
    stream.sendTrackpadWheel(deltaX: 0, deltaY: Self.step)
  }

  private func move(to y: CGFloat) {
    push = min(Self.travel, max(-Self.travel, y - grip))
    slider.center.y = bounds.midY + push
  }

  private func letGo() {
    guard let link else { return }
    link.invalidate()
    self.link = nil
    push = 0
    remainder = 0
    let settle = {
      self.slider.center.y = self.bounds.midY
      self.alpha = KeyLook.resting
    }
    if UIAccessibility.isReduceMotionEnabled {
      settle()
    } else {
      UIView.animate(
        withDuration: 0.25, delay: 0, usingSpringWithDamping: 0.75, initialSpringVelocity: 0,
        options: .allowUserInteraction, animations: settle)
    }
  }

  /// Up scrolls up, which a wheel's delta counts as negative.
  @objc private func turn(_ link: CADisplayLink) {
    let share = Double(max(0, abs(push) - Self.rest) / (Self.travel - Self.rest))
    guard share > 0 else { return }
    let speed = Self.slowest + (Self.fastest - Self.slowest) * share * share
    remainder += (push < 0 ? -speed : speed) * (link.targetTimestamp - link.timestamp)
    let pixels = remainder.rounded(.towardZero)
    remainder -= pixels
    stream.sendTrackpadWheel(deltaX: 0, deltaY: pixels)
  }
}
