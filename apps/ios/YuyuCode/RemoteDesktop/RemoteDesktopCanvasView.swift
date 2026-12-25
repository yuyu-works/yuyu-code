import AVFoundation
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass
import YuyuKit

/// What a finger on the picture does.
enum RemoteDesktopTouchMode: String, CaseIterable, Identifiable {
  /// Moves the pointer by as much as the finger, as a trackpad does.
  case trackpad
  /// Clicks and drags right where the finger is.
  case direct

  var id: String { rawValue }

  /// Until someone picks: the pointer on iPhone, direct touch on the larger iPad.
  static var platformDefault: RemoteDesktopTouchMode {
    UIDevice.current.userInterfaceIdiom == .pad ? .direct : .trackpad
  }
}

/// Full-screen hardware-decoded Remote Desktop video canvas supporting:
/// - `AVSampleBufferDisplayLayer` (VideoToolbox H.264) with seamless JPEG fallback `UIImageView`.
/// - Pinch-to-zoom (`1.0x...4.0x`) around the pinch midpoint with bounded pan and trackpad edge-follow.
/// - Trackpad mode: nonlinear relative pointer motion, local cursor overlay pin, single-tap left click,
///   double-tap double-click, a tap and a press held in place that then drags, two-finger tap right
///   click, two-finger scroll wheel.
/// - Direct Touch mode: direct `[0..1]` mapping for taps/drags, long-press right click, pinch zoom & two-finger pan.
/// - With a finger on an on-screen mouse button, one on the picture only moves the pointer, in both modes.
struct RemoteDesktopCanvasView: UIViewRepresentable {
  let stream: RemoteDesktopStream
  let touchMode: RemoteDesktopTouchMode
  /// Multiplies how far a finger takes the pointer in trackpad mode.
  let pointerSpeed: Double
  let pictureSize: CGSize?
  let hasPicture: Bool
  let fallbackImage: UIImage?
  let usingJpegFallback: Bool
  let cursor: RemoteDesktopCursorState
  let cursorIncluded: Bool
  let canControl: Bool
  /// The computer takes which click in a row one is, so that none has to wait for the next.
  let countsClicks: Bool
  let hasStickyModifiers: Bool
  let showsMouseKeys: Bool
  /// Where the keyboard's keys start, while it is up.
  let keyboardTop: CGFloat?
  let covers: RemoteDesktopViewport.Covers
  @Binding var viewport: RemoteDesktopViewport

  func makeUIView(context: Context) -> RemoteDesktopCanvasUIView {
    RemoteDesktopCanvasUIView(stream: stream)
  }

  func updateUIView(_ view: RemoteDesktopCanvasUIView, context: Context) {
    view.onViewportChange = { next in
      if viewport != next { viewport = next }
    }
    view.update(
      touchMode: touchMode,
      pointerSpeed: pointerSpeed,
      pictureSize: pictureSize,
      hasPicture: hasPicture,
      fallbackImage: fallbackImage,
      usingJpegFallback: usingJpegFallback,
      cursor: cursor,
      cursorIncluded: cursorIncluded,
      canControl: canControl,
      countsClicks: countsClicks,
      hasStickyModifiers: hasStickyModifiers,
      showsMouseKeys: showsMouseKeys,
      keyboardTop: keyboardTop,
      covers: covers,
      viewport: viewport
    )
  }
}

final class RemoteDesktopCanvasUIView: UIView, UIGestureRecognizerDelegate {
  private let stream: RemoteDesktopStream
  /// The picture and the pointer, which move up together for the keyboard.
  private let stage = UIView()
  private let videoContainer = UIView()
  private let fallbackImageView = UIImageView()
  private let cursorPin = RemoteDesktopCursorOverlayView()

  private var touchMode: RemoteDesktopTouchMode = .trackpad
  private var pointerSpeed = 1.0
  private var videoSize = CGSize(width: 1920, height: 1080)
  private var hasPicture = false
  private var cursor = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)
  private var cursorIncluded = true
  private var canControl = false
  private var countsClicks = false
  private var hasStickyModifiers = false
  private var showsMouseKeys = true
  private var keyboardTop: CGFloat?
  private var lift: CGFloat = 0
  private var viewport = RemoteDesktopViewport()

  var onViewportChange: ((RemoteDesktopViewport) -> Void)?

  // Gesture recognizers
  /// One finger in trackpad mode. The other gestures of one finger are for direct touch, and for a
  /// picture that is only watched.
  private lazy var trackpadGesture: RemoteDesktopTrackpadGesture = {
    let g = RemoteDesktopTrackpadGesture { [weak self] in self?.perform($0) }
    g.delegate = self
    g.isEnabled = false
    return g
  }()

  private lazy var singleTapGesture: UITapGestureRecognizer = {
    let g = UITapGestureRecognizer(target: self, action: #selector(handleSingleTap(_:)))
    g.numberOfTapsRequired = 1
    g.numberOfTouchesRequired = 1
    g.delegate = self
    return g
  }()

  private lazy var doubleTapGesture: UITapGestureRecognizer = {
    let g = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
    g.numberOfTapsRequired = 2
    g.numberOfTouchesRequired = 1
    g.delegate = self
    return g
  }()

  private lazy var twoFingerTapGesture: UITapGestureRecognizer = {
    let g = UITapGestureRecognizer(target: self, action: #selector(handleTwoFingerTap(_:)))
    g.numberOfTapsRequired = 1
    g.numberOfTouchesRequired = 2
    g.delegate = self
    return g
  }()

  private lazy var oneFingerPanGesture: UIPanGestureRecognizer = {
    let g = UIPanGestureRecognizer(target: self, action: #selector(handleOneFingerPan(_:)))
    g.minimumNumberOfTouches = 1
    g.maximumNumberOfTouches = 1
    g.delegate = self
    return g
  }()

  private lazy var twoFingerPanGesture: UIPanGestureRecognizer = {
    let g = UIPanGestureRecognizer(target: self, action: #selector(handleTwoFingerPan(_:)))
    g.minimumNumberOfTouches = 2
    g.maximumNumberOfTouches = 2
    g.delegate = self
    return g
  }()

  private lazy var pinchGesture: UIPinchGestureRecognizer = {
    let g = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
    g.delegate = self
    return g
  }()

  private lazy var longPressGesture: UILongPressGestureRecognizer = {
    let g = UILongPressGestureRecognizer(target: self, action: #selector(handleLongPress(_:)))
    g.minimumPressDuration = 0.42
    g.numberOfTouchesRequired = 1
    g.allowableMovement = 14
    g.delegate = self
    return g
  }()

  /// How far beside the picture a finger still counts as on its edge.
  private static let edgeSlack: CGFloat = 12

  // Live gesture tracking state
  private var lastPanPoint: CGPoint = .zero
  private var lastPanTimestamp: TimeInterval = 0
  private var lastTwoFingerPoint: CGPoint = .zero
  private var pinchStartScale: Double = 1.0
  private var isPinching = false
  private var isPanTrackingTrackpad = false
  private var isDirectDragging = false
  private var isTrackpadDragging = false
  private var primaryTouchDownPoint: CGPoint = .zero
  private var primaryTouchDownTime: TimeInterval = 0
  /// The taps of direct touch, for a computer that counts clicks.
  private var taps = RemoteDesktopTapRow()
  private let hapticLight = UIImpactFeedbackGenerator(style: .light)
  private let hapticMedium = UIImpactFeedbackGenerator(style: .medium)

  init(stream: RemoteDesktopStream) {
    self.stream = stream
    super.init(frame: .zero)
    backgroundColor = .black
    clipsToBounds = true
    isMultipleTouchEnabled = true

    videoContainer.backgroundColor = .black
    videoContainer.clipsToBounds = true
    stream.decoder.layer.videoGravity = .resizeAspect
    videoContainer.layer.addSublayer(stream.decoder.layer)

    fallbackImageView.contentMode = .scaleAspectFit
    fallbackImageView.isHidden = true
    videoContainer.addSubview(fallbackImageView)

    stage.isUserInteractionEnabled = false
    addSubview(stage)
    stage.addSubview(videoContainer)
    stage.addSubview(cursorPin)

    addGestureRecognizer(trackpadGesture)
    addGestureRecognizer(singleTapGesture)
    addGestureRecognizer(doubleTapGesture)
    addGestureRecognizer(twoFingerTapGesture)
    addGestureRecognizer(oneFingerPanGesture)
    addGestureRecognizer(twoFingerPanGesture)
    addGestureRecognizer(pinchGesture)
    addGestureRecognizer(longPressGesture)

    isAccessibilityElement = true
    accessibilityTraits = [.allowsDirectInteraction]
    accessibilityLabel = String(localized: "Remote desktop screen")
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(
    touchMode: RemoteDesktopTouchMode,
    pointerSpeed: Double,
    pictureSize: CGSize?,
    hasPicture: Bool,
    fallbackImage: UIImage?,
    usingJpegFallback: Bool,
    cursor: RemoteDesktopCursorState,
    cursorIncluded: Bool,
    canControl: Bool,
    countsClicks: Bool,
    hasStickyModifiers: Bool,
    showsMouseKeys: Bool,
    keyboardTop: CGFloat?,
    covers: RemoteDesktopViewport.Covers,
    viewport: RemoteDesktopViewport
  ) {
    var needsRelayout = false
    let modeChanged = self.touchMode != touchMode
    if modeChanged {
      self.touchMode = touchMode
      needsRelayout = true
    }
    let countsChanged = self.countsClicks != countsClicks
    let controlLost = self.canControl && !canControl
    if modeChanged || countsChanged || controlLost {
      self.countsClicks = countsClicks
      taps.end()
    }
    if modeChanged || countsChanged || !canControl {
      if isPanTrackingTrackpad || trackpadGesture.isFollowing {
        isPanTrackingTrackpad = false
        stream.endTrackpadInteraction()
      }
      if isTrackpadDragging || isDirectDragging {
        isTrackpadDragging = false
        isDirectDragging = false
        stream.releaseHeldButtons()
      }
    }
    if let pictureSize, pictureSize.width > 0, pictureSize.height > 0, pictureSize != self.videoSize {
      self.videoSize = pictureSize
      needsRelayout = true
    }
    self.hasPicture = hasPicture
    fallbackImageView.image = fallbackImage
    fallbackImageView.isHidden = !(usingJpegFallback && fallbackImage != nil)
    self.cursor = cursor
    self.cursorIncluded = cursorIncluded
    self.canControl = canControl
    let usesTrackpad = canControl && touchMode == .trackpad
    trackpadGesture.countsClicks = countsClicks
    if trackpadGesture.isEnabled != usesTrackpad {
      trackpadGesture.isEnabled = usesTrackpad
      for gesture in [singleTapGesture, oneFingerPanGesture, longPressGesture] {
        gesture.isEnabled = !usesTrackpad
      }
    }
    let takesDoubleTaps = !usesTrackpad && !countsClicks
    if doubleTapGesture.isEnabled != takesDoubleTaps { doubleTapGesture.isEnabled = takesDoubleTaps }
    self.pointerSpeed = pointerSpeed
    self.hasStickyModifiers = hasStickyModifiers
    self.showsMouseKeys = showsMouseKeys
    var viewport = viewport
    viewport.covers = covers
    if self.viewport != viewport {
      self.viewport = viewport
      needsRelayout = true
    }
    updateCursorOverlay()
    if needsRelayout { setNeedsLayout() }
    if self.keyboardTop != keyboardTop {
      self.keyboardTop = keyboardTop
      if UIAccessibility.isReduceMotionEnabled {
        liftForKeyboard()
      } else {
        UIView.animate(withDuration: 0.25, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
          self.liftForKeyboard()
        }
      }
    }
  }

  /// Moves the picture up while the keyboard is there, so that it does not cover the pointer.
  private func liftForKeyboard() {
    let picture = videoContainer.frame
    lift =
      keyboardTop.map {
        RemoteDesktopLayout.lift(above: $0, below: viewport.covers.top, pointer: pointerPosition.y, picture: picture)
      } ?? 0
    stage.frame.origin.y = -lift
  }

  private var pointerPosition: CGPoint {
    let point = viewport.viewPoint(forNormalized: cursor.x, y: cursor.y, videoSize: video, containerSize: container)
    return CGPoint(x: point.x, y: point.y)
  }

  private var container: RemoteDesktopViewport.Size {
    RemoteDesktopViewport.Size(width: Double(bounds.width), height: Double(bounds.height))
  }

  private var video: RemoteDesktopViewport.Size {
    RemoteDesktopViewport.Size(width: Double(videoSize.width), height: Double(videoSize.height))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    stage.frame = CGRect(x: 0, y: -lift, width: bounds.width, height: bounds.height)
    var clamped = viewport
    clamped.clampPan(videoSize: video, containerSize: container)
    if clamped != viewport {
      viewport = clamped
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.onViewportChange?(self.viewport)
      }
    }
    let rect = viewport.videoRect(videoSize: video, containerSize: container)
    let frame = CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
    videoContainer.frame = frame
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    stream.decoder.layer.frame = videoContainer.bounds
    CATransaction.commit()
    fallbackImageView.frame = videoContainer.bounds
    if keyboardTop != nil { liftForKeyboard() }
    updateCursorOverlay()
  }

  private func updateCursorOverlay() {
    // The buttons act where the pointer is, so it stays in sight with them.
    let steering = canControl && (touchMode == .trackpad || showsMouseKeys)
    let byFinger = canControl && !steering
    let showPin =
      hasPicture && !byFinger && cursor.isDrawn(steering: steering, inPicture: cursorIncluded) && bounds.width > 0
      && bounds.height > 0
    cursorPin.isHidden = !showPin
    guard showPin else { return }
    // Draw the pointer at its real size relative to how large the desktop is drawn on this device.
    let rect = viewport.videoRect(videoSize: video, containerSize: container)
    let scale = RemoteDesktopCursorMetrics.scale(
      videoRectWidth: rect.width,
      desktopLogicalWidth: stream.activeDisplayLogicalSize.width
    )
    cursorPin.configure(
      shape: cursor.shape,
      dragging: isTrackpadDragging || stream.holdsMouseKey,
      modifiersActive: hasStickyModifiers,
      readOnly: !canControl,
      scale: scale
    )
    cursorPin.positionHotspot(at: pointerPosition)
  }

  // MARK: - UIGestureRecognizerDelegate

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    let pair = Set([ObjectIdentifier(gestureRecognizer), ObjectIdentifier(otherGestureRecognizer)])
    let pinchPanPair = Set([ObjectIdentifier(pinchGesture), ObjectIdentifier(twoFingerPanGesture)])
    return pair == pinchPanPair
  }

  /// A tap waits for a second one only where that makes a double click.
  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    gestureRecognizer === singleTapGesture && otherGestureRecognizer === doubleTapGesture && !countsClicks
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesBegan(touches, with: event)
    if touches.count == 1, event?.touches(for: self)?.count == 1, let touch = touches.first {
      primaryTouchDownPoint = touch.location(in: self)
      primaryTouchDownTime = touch.timestamp
    } else {
      taps.end()
    }
  }

  // MARK: - Gesture Handlers

  /// Does what one finger in trackpad mode comes down to.
  private func perform(_ actions: [RemoteDesktopTrackpadTouch.Action]) {
    if trackpadGesture.isFollowing { stream.beginTrackpadInteraction() }
    for action in actions {
      switch action {
      case .click: click(.left, .click, haptic: hapticLight, intensity: 0.45)
      case .nextClick: click(.left, .click, order: .next, haptic: hapticLight, intensity: 0.65)
      case .doubleClick: click(.left, .doubleClick, haptic: hapticLight, intensity: 0.65)
      case .press:
        // An on-screen button drags already.
        guard canControl, !stream.holdsMouseKey else { continue }
        isTrackpadDragging = true
        hapticMedium.impactOccurred(intensity: 0.7)
        stream.sendTrackpadMouseButton(.left, action: .down, order: .drag)
        syncCursorOverlayFromStream()
      case .move(let dx, let dy, let dt):
        stream.sendTrackpadMove(dx: dx, dy: dy, dt: dt, zoomScale: viewport.scale, sensitivity: pointerSpeed)
        autoFollowZoomedCursor()
      case .release:
        guard isTrackpadDragging else { continue }
        isTrackpadDragging = false
        stream.endTrackpadInteraction()
        stream.sendTrackpadMouseButton(.left, action: .up)
        syncCursorOverlayFromStream()
      }
    }
    if !trackpadGesture.isFollowing { stream.endTrackpadInteraction() }
  }

  @objc private func handleSingleTap(_ gesture: UITapGestureRecognizer) {
    let point = gesture.location(in: self)
    let follows =
      countsClicks
      && taps.tap(
        down: Self.point(primaryTouchDownPoint), at: primaryTouchDownTime, up: Self.point(point),
        at: ProcessInfo.processInfo.systemUptime)
    click(
      .left, .click, at: point, order: follows ? .next : .first, haptic: hapticLight, intensity: follows ? 0.65 : 0.45)
  }

  @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
    click(.left, .doubleClick, at: gesture.location(in: self), haptic: hapticLight, intensity: 0.65)
  }

  @objc private func handleTwoFingerTap(_ gesture: UITapGestureRecognizer) {
    click(.right, .click, at: gesture.location(in: self), haptic: hapticMedium, intensity: 0.65)
  }

  /// Clicks where the pointer is, or under the finger in direct touch, where there is nothing to click
  /// beside the picture. A click would let go of what an on-screen button holds.
  private func click(
    _ button: RemoteDesktopInputEvent.MouseButton, _ action: RemoteDesktopInputEvent.MouseAction,
    at point: CGPoint? = nil, order: RemoteDesktopMouseButtons.Order = .first, haptic: UIImpactFeedbackGenerator,
    intensity: CGFloat
  ) {
    guard canControl, !stream.holdsMouseKey else { return }
    switch touchMode {
    case .trackpad:
      stream.sendTrackpadMouseButton(button, action: action, order: order)
    case .direct:
      guard let point, let norm = picturePoint(at: point) else { return }
      // One that follows goes where the first went, so the pointer stays there.
      if order == .first { stream.sendDirectMove(x: norm.x, y: norm.y) }
      stream.sendMouseButton(button, action: action, x: norm.x, y: norm.y, order: order)
      syncCursorOverlayFromStream()
    }
    haptic.impactOccurred(intensity: intensity)
  }

  @objc private func handleLongPress(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began else { return }
    click(.right, .click, at: gesture.location(in: self), haptic: hapticMedium, intensity: 0.8)
  }

  @objc private func handleOneFingerPan(_ gesture: UIPanGestureRecognizer) {
    let point = gesture.location(in: self)
    let now = ProcessInfo.processInfo.systemUptime

    switch gesture.state {
    case .began:
      lastPanPoint = point
      lastPanTimestamp = now
      if !canControl { return }

      if stream.holdsMouseKey {
        isPanTrackingTrackpad = true
        stream.beginTrackpadInteraction()
      } else if let start = picturePoint(at: primaryTouchDownPoint) {
        // Press where the finger went down, not where the slide was told from a tap.
        isDirectDragging = true
        stream.sendDirectMove(x: start.x, y: start.y)
        let follows = taps.isFollowed(at: Self.point(primaryTouchDownPoint), time: primaryTouchDownTime)
        taps.end()
        stream.sendMouseButton(.left, action: .down, x: start.x, y: start.y, order: follows ? .drag : .first)
        syncCursorOverlayFromStream()
      }

    case .changed:
      let dx = Double(point.x - lastPanPoint.x)
      let dy = Double(point.y - lastPanPoint.y)
      let dt = max(0.004, now - lastPanTimestamp)
      lastPanPoint = point
      lastPanTimestamp = now

      if !canControl {
        // In read-only mode, single-finger drag pans a zoomed viewport naturally.
        if viewport.scale > 1.0 {
          applyViewportPan(dx: dx, dy: dy)
        }
        return
      }

      if isDirectDragging {
        if let norm = normalizedPoint(for: point) {
          stream.sendDirectMove(x: norm.x, y: norm.y)
          syncCursorOverlayFromStream()
        }
      } else if isPanTrackingTrackpad {
        stream.sendTrackpadMove(dx: dx, dy: dy, dt: dt, zoomScale: viewport.scale)
        autoFollowZoomedCursor()
      }

    case .ended, .cancelled, .failed:
      if isPanTrackingTrackpad {
        isPanTrackingTrackpad = false
        stream.endTrackpadInteraction()
      }
      if isDirectDragging {
        isDirectDragging = false
        if let norm = normalizedPoint(for: point) {
          stream.sendMouseButton(.left, action: .up, x: norm.x, y: norm.y)
          syncCursorOverlayFromStream()
        } else {
          stream.sendMouseButton(.left, action: .up)
        }
      }

    default:
      break
    }
  }

  @objc private func handleTwoFingerPan(_ gesture: UIPanGestureRecognizer) {
    let point = gesture.location(in: self)
    switch gesture.state {
    case .began:
      lastTwoFingerPoint = point

    case .changed:
      let dx = Double(point.x - lastTwoFingerPoint.x)
      let dy = Double(point.y - lastTwoFingerPoint.y)
      lastTwoFingerPoint = point
      guard dx != 0 || dy != 0 else { return }

      if isPinching || !canControl || (touchMode == .direct && viewport.scale > 1.01) {
        applyViewportPan(dx: dx, dy: dy)
      } else {
        // The page follows the fingers. A wheel's positive delta moves it the other way.
        let deltaX = -dx * 1.35
        let deltaY = -dy * 1.35
        if touchMode == .direct, let norm = normalizedPoint(for: point) {
          stream.sendWheel(deltaX: deltaX, deltaY: deltaY, x: norm.x, y: norm.y)
        } else {
          stream.sendTrackpadWheel(deltaX: deltaX, deltaY: deltaY)
        }
      }

    case .ended, .cancelled, .failed:
      break

    default:
      break
    }
  }

  @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
    let center = gesture.location(in: stage)
    let anchor = RemoteDesktopViewport.Point(x: Double(center.x), y: Double(center.y))

    switch gesture.state {
    case .began:
      pinchStartScale = viewport.scale
      isPinching = false

    case .changed:
      if !isPinching && abs(gesture.scale - 1.0) > 0.04 {
        isPinching = true
      }
      guard isPinching else { return }
      var next = viewport
      next.zoom(
        to: pinchStartScale * Double(gesture.scale),
        anchor: anchor,
        videoSize: video,
        containerSize: container
      )
      commitViewport(next)

    case .ended, .cancelled, .failed:
      isPinching = false

    default:
      break
    }
  }

  // MARK: - Coordinate Helpers

  private static func point(_ point: CGPoint) -> RemoteDesktopViewport.Point {
    RemoteDesktopViewport.Point(x: Double(point.x), y: Double(point.y))
  }

  /// Where on the computer's screen a point of this view is, or nil beside the picture.
  private func picturePoint(at point: CGPoint) -> RemoteDesktopViewport.Point? {
    let near = videoContainer.frame.insetBy(dx: -Self.edgeSlack, dy: -Self.edgeSlack)
    return near.contains(convert(point, to: stage)) ? normalizedPoint(for: point) : nil
  }

  private func normalizedPoint(for point: CGPoint) -> RemoteDesktopViewport.Point? {
    viewport.normalizedPoint(
      for: RemoteDesktopViewport.Point(x: Double(point.x), y: Double(point.y + lift)),
      videoSize: video,
      containerSize: container,
      clampToBounds: true
    )
  }

  private func applyViewportPan(dx: Double, dy: Double) {
    var next = viewport
    next.pan(dx: dx, dy: dy, videoSize: video, containerSize: container)
    commitViewport(next)
  }

  private func syncCursorOverlayFromStream() {
    cursor = stream.cursor
    updateCursorOverlay()
  }

  private func autoFollowZoomedCursor() {
    cursor = stream.cursor
    defer { if keyboardTop != nil { liftForKeyboard() } }
    guard viewport.scale > 1.0 else {
      updateCursorOverlay()
      return
    }
    var next = viewport
    next.autoPanToKeepCursorVisible(
      cursorX: cursor.x,
      cursorY: cursor.y,
      videoSize: video,
      containerSize: container
    )
    if next != viewport {
      commitViewport(next)
    } else {
      updateCursorOverlay()
    }
  }

  private func commitViewport(_ next: RemoteDesktopViewport) {
    viewport = next
    setNeedsLayout()
    layoutIfNeeded()
    onViewportChange?(next)
  }
}

/// One finger on the picture in trackpad mode, told as what it comes down to. A second finger ends it,
/// since two of them tap, scroll and pinch, unless the first one has the pointer already.
private final class RemoteDesktopTrackpadGesture: UIGestureRecognizer {
  private let perform: ([RemoteDesktopTrackpadTouch.Action]) -> Void
  private var trackpad = RemoteDesktopTrackpadTouch()
  private var finger: UITouch?
  /// Runs while there is something to wait for. A frame hears of its touches before its time, so a
  /// finger that moved while the app was busy is not taken for a still one.
  private var clock: CADisplayLink?

  init(perform: @escaping ([RemoteDesktopTrackpadTouch.Action]) -> Void) {
    self.perform = perform
    super.init(target: nil, action: nil)
  }

  /// A change drops what the finger did so far, which was for another computer.
  var countsClicks = false {
    didSet {
      guard countsClicks != oldValue else { return }
      drop()
      // Has UIKit end a gesture that is under way, which would hear no more of its finger.
      if isEnabled {
        isEnabled = false
        isEnabled = true
      }
    }
  }

  /// Whether the pointer goes where the finger goes.
  var isFollowing: Bool { trackpad.isFollowing }

  override var isEnabled: Bool {
    didSet { if !isEnabled { drop() } }
  }

  private func drop() {
    finger = nil
    trackpad = RemoteDesktopTrackpadTouch(countsClicks: countsClicks)
    keepTime()
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    // One this gesture gave up on may be down still, and it is not told of that one any more.
    let down = event.allTouches?.filter { $0.view == view && $0.phase != .ended && $0.phase != .cancelled }
    if finger == nil, down?.count == 1, let touch = touches.first {
      finger = touch
      tell(trackpad.down(at: point(of: touch), time: touch.timestamp))
    } else if isFollowing {
      for touch in touches { ignore(touch, for: event) }
    } else {
      finger = nil
      tell(trackpad.cancel())
      state = .failed
    }
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let finger, touches.contains(finger) else { return }
    for touch in event.coalescedTouches(for: finger) ?? [finger] {
      tell(trackpad.move(to: point(of: touch), time: touch.timestamp))
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let finger, touches.contains(finger) else { return }
    self.finger = nil
    tell(trackpad.up(at: point(of: finger), time: finger.timestamp))
    state = state == .possible ? .failed : .ended
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let finger, touches.contains(finger) else { return }
    self.finger = nil
    tell(trackpad.cancel())
    state = state == .possible ? .failed : .cancelled
  }

  /// Also comes when another gesture wins, without a word on the touches.
  override func reset() {
    super.reset()
    guard finger != nil else { return }
    finger = nil
    tell(trackpad.cancel())
  }

  private func tell(_ actions: [RemoteDesktopTrackpadTouch.Action]) {
    if isFollowing { state = state == .possible ? .began : .changed }
    perform(actions)
    keepTime()
  }

  private func keepTime() {
    if trackpad.deadline == nil {
      clock?.invalidate()
      clock = nil
    } else if clock == nil {
      clock = CADisplayLink(target: self, selector: #selector(tick))
      clock?.add(to: .main, forMode: .common)
    }
  }

  @objc private func tick(_ clock: CADisplayLink) {
    tell(trackpad.wait(until: clock.timestamp))
  }

  private func point(of touch: UITouch) -> RemoteDesktopTrackpadTouch.Point {
    let point = touch.location(in: view)
    return RemoteDesktopTrackpadTouch.Point(x: Double(point.x), y: Double(point.y))
  }
}

/// Crisp high-contrast local cursor overlay rendered at the projected trackpad hotspot so pointer
/// movement has zero perceived network latency even over cellular relays.
private final class RemoteDesktopCursorOverlayView: UIView {
  private let edgeLayer = CAShapeLayer()
  private let inkLayer = CAShapeLayer()
  private let ringLayer = CAShapeLayer()
  private var currentShape: RemoteDesktopCursorState.Shape = .arrow
  private var pointer = RemoteDesktopPointer(.arrow)
  private var currentScale: Double = 1

  override init(frame: CGRect) {
    super.init(frame: CGRect(x: 0, y: 0, width: RemoteDesktopPointer.side, height: RemoteDesktopPointer.side))
    isOpaque = false
    backgroundColor = .clear

    ringLayer.fillColor = UIColor.clear.cgColor
    ringLayer.isHidden = true
    layer.addSublayer(ringLayer)

    edgeLayer.fillColor = UIColor.clear.cgColor
    edgeLayer.strokeColor = UIColor.white.cgColor
    edgeLayer.shadowColor = UIColor.black.cgColor
    edgeLayer.shadowOpacity = 0.45
    for shape in [edgeLayer, inkLayer] {
      shape.lineJoin = .round
      shape.lineCap = .round
      layer.addSublayer(shape)
    }
    draw(pointer)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func configure(
    shape: RemoteDesktopCursorState.Shape,
    dragging: Bool,
    modifiersActive: Bool,
    readOnly: Bool,
    scale: Double
  ) {
    let factor = RemoteDesktopCursorMetrics.clamp(scale)
    if currentShape != shape || currentScale != factor {
      currentShape = shape
      currentScale = factor
      pointer = RemoteDesktopPointer(shape)
      draw(pointer)
    }
    alpha = readOnly ? 0.55 : 1.0
    if dragging || modifiersActive {
      ringLayer.isHidden = false
      let ringColor = dragging ? UIColor(Palette.switchOn) : UIColor(Palette.paneYou)
      ringLayer.strokeColor = ringColor.withAlphaComponent(0.9).cgColor
      ringLayer.fillColor = ringColor.withAlphaComponent(0.18).cgColor
      let radius = (dragging ? 13 : 11) * CGFloat(factor)
      ringLayer.lineWidth = CGFloat(RemoteDesktopCursorMetrics.lineWidth(base: 2.0, scale: factor))
      ringLayer.path =
        UIBezierPath(
          ovalIn: CGRect(
            x: pointer.hotspot.x * CGFloat(factor) - radius,
            y: pointer.hotspot.y * CGFloat(factor) - radius,
            width: radius * 2,
            height: radius * 2
          )
        ).cgPath
    } else {
      ringLayer.isHidden = true
    }
  }

  func positionHotspot(at point: CGPoint) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let factor = CGFloat(currentScale)
    let side = RemoteDesktopPointer.side * factor
    frame = CGRect(
      x: point.x - pointer.hotspot.x * factor,
      y: point.y - pointer.hotspot.y * factor,
      width: side,
      height: side
    )
    CATransaction.commit()
  }

  private func draw(_ pointer: RemoteDesktopPointer) {
    let ink = UIColor(white: 0.08, alpha: 0.96).cgColor
    let factor = CGFloat(currentScale)
    var transform = CGAffineTransform(scaleX: factor, y: factor)
    let scaledPath = pointer.path.copy(using: &transform) ?? pointer.path
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    edgeLayer.path = scaledPath
    edgeLayer.lineWidth = CGFloat(RemoteDesktopCursorMetrics.lineWidth(base: pointer.solid ? 3.2 : 4.4, scale: currentScale))
    edgeLayer.shadowRadius = 3 * factor
    edgeLayer.shadowOffset = CGSize(width: 0, height: 1.5 * factor)
    inkLayer.path = scaledPath
    inkLayer.lineWidth = CGFloat(RemoteDesktopCursorMetrics.lineWidth(base: 1.8, scale: currentScale))
    inkLayer.fillColor = pointer.solid ? ink : UIColor.clear.cgColor
    inkLayer.strokeColor = pointer.solid ? UIColor.clear.cgColor : ink
    CATransaction.commit()
  }
}
