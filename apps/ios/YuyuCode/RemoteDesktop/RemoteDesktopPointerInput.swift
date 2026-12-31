import GameController
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass
import YuyuKit

/// The wake card covers the canvas. Only measure physical movement here, never clicks, wheel
/// translations, pencil hover, or the synthetic pointer updates made while panning the picture.
struct RemoteDesktopWakeHover: UIGestureRecognizerRepresentable {
  let stream: RemoteDesktopStream

  final class Coordinator {
    var last: CGPoint?
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UIHoverGestureRecognizer {
    let hover = UIHoverGestureRecognizer()
    hover.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
    return hover
  }

  func handleUIGestureRecognizerAction(_ hover: UIHoverGestureRecognizer, context: Context) {
    guard hover.state == .began || hover.state == .changed else {
      context.coordinator.last = nil
      return
    }
    let point = hover.location(in: nil)
    defer { context.coordinator.last = point }
    guard hover.state == .changed, let last = context.coordinator.last else { return }
    stream.sendWake(motion: .init(x: point.x - last.x, y: point.y - last.y))
  }
}

struct RemoteDesktopWakeDrag: UIGestureRecognizerRepresentable {
  let stream: RemoteDesktopStream

  func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
    let drag = UIPanGestureRecognizer()
    drag.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
    drag.allowedScrollTypesMask = []
    drag.cancelsTouchesInView = false
    return drag
  }

  func handleUIGestureRecognizerAction(_ drag: UIPanGestureRecognizer, context: Context) {
    guard drag.state == .began || drag.state == .changed else { return }
    let delta = drag.translation(in: nil)
    drag.setTranslation(.zero, in: nil)
    stream.sendWake(motion: .init(x: delta.x, y: delta.y))
  }
}

/// UIKit pauses hover while any mouse button is down. A single indirect touch then carries
/// position and all changes to the button mask, up to and including the last release.
private final class PointerContact: UIGestureRecognizer {
  private var tracking = false

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = touches.first else { return }
    tracking = true
    change(touch, event, taps: max(1, touch.tapCount))
    state = .began
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard tracking, let touch = touches.first else { return }
    change(touch, event, taps: nil)
    state = .changed
  }

  private func change(_ touch: UITouch, _ event: UIEvent, taps: Int?) {
    var buttons: Set<RemoteDesktopHardwarePointer.Button> = []
    let mask = event.buttonMask
    if mask.contains(.primary) { buttons.insert(.left) }
    if mask.contains(.secondary) { buttons.insert(.right) }
    if mask.contains(.button(3)) { buttons.insert(.middle) }
    (view as? RemoteDesktopCanvasUIView)?.receivePointer(
      .buttons(buttons, taps: taps, at: touch.timestamp), at: touch.location(in: view), flags: event.modifierFlags)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    guard tracking, let touch = touches.first else { return }
    tracking = false
    (view as? RemoteDesktopCanvasUIView)?.receivePointer(
      .buttons([], at: touch.timestamp), at: touch.location(in: view), flags: event.modifierFlags)
    state = .ended
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    cancelContact()
    state = .cancelled
  }

  override func reset() {
    cancelContact()
    super.reset()
  }

  private func cancelContact() {
    guard tracking else { return }
    tracking = false
    (view as? RemoteDesktopCanvasUIView)?.releasePointer()
  }
}

/// Only takes pointer events. Fingers, pencil and the trackpad pinch keep their own recognizers.
final class RemoteDesktopPointerInput: NSObject, UIPointerInteractionDelegate, UIGestureRecognizerDelegate {
  private weak var canvas: RemoteDesktopCanvasUIView?
  private lazy var interaction = UIPointerInteraction(delegate: self)
  private var region: RemoteDesktopViewport.Rect?

  init(canvas: RemoteDesktopCanvasUIView) {
    self.canvas = canvas
    super.init()
    let types = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
    let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovered))
    hover.allowedTouchTypes = types
    hover.delegate = self
    canvas.addGestureRecognizer(hover)
    let contact = PointerContact(target: nil, action: nil)
    contact.allowedTouchTypes = types
    contact.delegate = self
    canvas.addGestureRecognizer(contact)
    for kind in [UIScrollTypeMask.continuous, .discrete] {
      let pan = UIPanGestureRecognizer(target: self, action: #selector(scrolled))
      pan.allowedTouchTypes = []
      pan.allowedScrollTypesMask = kind
      pan.delegate = self
      canvas.addGestureRecognizer(pan)
    }
    canvas.addInteraction(interaction)
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(mouseChanged), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(mouseChanged), name: .GCMouseDidConnect, object: nil)
    center.addObserver(self, selector: #selector(mouseChanged), name: .GCMouseDidDisconnect, object: nil)
  }

  @objc private func mouseChanged(_ note: Notification) {
    guard let canvas, canvas.window != nil else { return }
    if note.name == .GCMouseDidDisconnect { canvas.releasePointer() }
    refreshDevices()
  }

  func refreshDevices() {
    canvas?.mouseChanged(connected: !GCMouse.mice().isEmpty)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    otherGestureRecognizer.view === canvas && !(otherGestureRecognizer is UIPinchGestureRecognizer)
  }

  @objc private func hovered(_ gesture: UIHoverGestureRecognizer) {
    switch gesture.state {
    case .began, .changed:
      canvas?.receivePointer(.hover, at: gesture.location(in: canvas), flags: gesture.modifierFlags)
    case .ended, .cancelled, .failed:
      canvas?.leavePointer(hoverEnded: true)
    default: break
    }
  }

  @objc private func scrolled(_ gesture: UIPanGestureRecognizer) {
    guard gesture.state == .began || gesture.state == .changed || gesture.state == .ended else { return }
    let delta = gesture.translation(in: canvas)
    gesture.setTranslation(.zero, in: canvas)
    canvas?.receivePointer(
      .scroll(
        dx: delta.x, dy: delta.y, discrete: gesture.allowedScrollTypesMask == .discrete, began: gesture.state == .began),
      at: gesture.location(in: canvas), flags: gesture.modifierFlags)
  }

  func refresh() {
    let next = canvas?.pointerContext.region
    guard next != region else { return }
    region = next
    interaction.invalidate()
  }

  func pointerInteraction(
    _ interaction: UIPointerInteraction, regionFor request: UIPointerRegionRequest, defaultRegion: UIPointerRegion
  ) -> UIPointerRegion? {
    guard let context = canvas?.pointerContext, let rect = context.region,
      context.target(at: .init(x: request.location.x, y: request.location.y)) != nil
    else { return nil }
    return UIPointerRegion(rect: CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height))
  }

  func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
    canvas?.pointerContext.region == nil ? nil : .hidden()
  }
}
