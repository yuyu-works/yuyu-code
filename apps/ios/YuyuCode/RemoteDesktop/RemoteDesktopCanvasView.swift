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
  let activeDisplayIndex: Int
  let activeDisplayScrollWidth: Double
  let hostIsMacOS: Bool
  let pictureSize: CGSize?
  let visiblePicture: Int?
  let fallbackImage: UIImage?
  let usingJpegFallback: Bool
  let cursor: RemoteDesktopCursorState
  let cursorPicture: RemoteDesktopCursorImage.Picture?
  let cursorIncluded: Bool
  let localCursorEnabled: Bool
  let canControl: Bool
  /// The computer takes which click in a row one is, so that none has to wait for the next.
  let countsClicks: Bool
  let hasStickyModifiers: Bool
  let showsMouseKeys: Bool
  let pointerEnabled: Bool
  let pointerControls: RemoteDesktopHardwarePointer.Controls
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
      activeDisplayIndex: activeDisplayIndex,
      activeDisplayScrollWidth: activeDisplayScrollWidth,
      hostIsMacOS: hostIsMacOS,
      pictureSize: pictureSize,
      hasPicture: visiblePicture != nil && visiblePicture == stream.visiblePicture,
      fallbackImage: fallbackImage,
      usingJpegFallback: usingJpegFallback,
      cursor: cursor,
      cursorPicture: cursorPicture,
      cursorIncluded: cursorIncluded,
      localCursorEnabled: localCursorEnabled,
      canControl: canControl,
      countsClicks: countsClicks,
      hasStickyModifiers: hasStickyModifiers,
      showsMouseKeys: showsMouseKeys,
      pointerEnabled: pointerEnabled,
      pointerControls: pointerControls,
      keyboardTop: keyboardTop,
      covers: covers,
      viewport: viewport
    )
  }
}

final class RemoteDesktopCanvasUIView: UIView {
  private let stream: RemoteDesktopStream
  /// The picture and the pointer, which move up together for the keyboard.
  private let stage = UIView()
  private let videoContainer = UIView()
  private let fallbackImageView = UIImageView()
  private let canvasID = UUID()
  private var pendingPicture: UUID?
  private var presentation: CADisplayLink?
  private let cursorPin = RemoteDesktopCursorOverlayView()

  private var touchMode: RemoteDesktopTouchMode = .trackpad
  private var pointerSpeed = 1.0
  private var activeDisplayIndex = 0
  private var activeDisplayScrollWidth = 0.0
  private var hostIsMacOS = true
  private var videoSize = CGSize(width: 1920, height: 1080)
  private var hasPicture = false
  private var cursor = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)
  private var cursorPicture: RemoteDesktopCursorImage.Picture?
  private var cursorIncluded = true
  private var localCursorEnabled = true
  private var canControl = false
  private var countsClicks = false
  private var hasStickyModifiers = false
  private var showsMouseKeys = true
  private var pointerEnabled = false
  private var pointerControls: RemoteDesktopHardwarePointer.Controls?
  private lazy var pointerInput = RemoteDesktopPointerInput(canvas: self)
  private var edgeClock: CADisplayLink?
  private var keyboardTop: CGFloat?
  private var keyboardAvoidance = RemoteDesktopHardwarePointer.KeyboardAvoidance()
  private var lift: CGFloat = 0
  private var viewport = RemoteDesktopViewport()
  private var lastBoundsSize: CGSize = .zero
  private var lastOrigin = CGPoint.zero
  private var panningAfterResize = false

  var onViewportChange: ((RemoteDesktopViewport) -> Void)?

  /// Feeds single-finger and two-finger touches to `RemoteDesktopCanvasTouch` with exact touch timestamps.
  private lazy var surfaceGesture: RemoteDesktopSurfaceGesture = {
    RemoteDesktopSurfaceGesture(
      context: { [weak self] in self?.touchContext() ?? RemoteDesktopCanvasTouch.Context() },
      delayedClick: { [weak self] in self?.stream.delayedClick() },
      perform: { [weak self] in self?.perform($0) }
    )
  }()

  /// Receives iPad external trackpad pinch transform events without competing with screen touches.
  private lazy var trackpadPinchGesture: UIPinchGestureRecognizer = {
    let g = UIPinchGestureRecognizer(target: self, action: #selector(handleTrackpadPinch(_:)))
    g.allowedTouchTypes = []
    return g
  }()

  // Live gesture tracking state
  private var isPanTrackingTrackpad = false
  private var isDirectDragging = false
  private var isTrackpadDragging = false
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

    fallbackImageView.contentMode = .scaleAspectFit
    fallbackImageView.isHidden = true
    videoContainer.addSubview(fallbackImageView)

    stage.isUserInteractionEnabled = false
    addSubview(stage)
    stage.addSubview(videoContainer)
    videoContainer.addSubview(cursorPin)
    cursorPin.isUserInteractionEnabled = false

    addGestureRecognizer(surfaceGesture)
    addGestureRecognizer(trackpadPinchGesture)
    pointerInput.refresh()

    NotificationCenter.default.addObserver(
      self, selector: #selector(stopScrollGlide), name: UIApplication.willResignActiveNotification, object: nil
    )
    NotificationCenter.default.addObserver(
      self, selector: #selector(stopScrollGlide), name: UIApplication.didEnterBackgroundNotification, object: nil
    )

    isAccessibilityElement = true
    accessibilityTraits = [.allowsDirectInteraction]
    accessibilityLabel = String(localized: "Remote desktop screen")
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  private func confirmInstalledJPEG() {
    guard !fallbackImageView.isHidden, let image = fallbackImageView.image else { return }
    Task { [weak self] in
      guard let self, self.window != nil, self.fallbackImageView.image === image else { return }
      self.stream.installedJPEG(image)
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      videoContainer.layer.insertSublayer(stream.decoder.layer, at: 0)
      pointerInput.refreshDevices()
      pointerInput.refresh()
      if stream.visiblePicture == nil { videoContainer.isHidden = true }
      confirmInstalledJPEG()
      stream.attachCanvas(canvasID) { [weak self] ticket in self?.waitForPresentation(ticket) }
      stream.onCoverPicture = { [weak self] in
        self?.videoContainer.isHidden = true
        self?.fallbackImageView.image = nil
      }
      stream.onStopScrollGlide = { [weak self] in self?.stopScrollGlide() }
      stream.onSettleTap = { [weak self] in self?.settleTap() }
      stream.onDiscardTouches = { [weak self] in self?.discardTouches() }
      stream.onHandOff = { [weak self] in self?.surfaceGesture.handOff() }
    } else {
      if stream.detachCanvas(canvasID) {
        stream.onCoverPicture = nil
        stream.onStopScrollGlide = nil
        stream.onSettleTap = nil
        stream.onHandOff = nil
        stream.onDiscardTouches = nil
      }
      presentation?.invalidate()
      presentation = nil
      pendingPicture = nil
      releasePointer()
      surfaceGesture.tearDown()
    }
  }

  // Decoding can finish while the window is between canvases. Wait for the actual
  // layer (or the current JPEG in the image view) on a display refresh.
  private func waitForPresentation(_ ticket: UUID) {
    pendingPicture = ticket
    guard presentation == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(checkPresentation(_:)))
    presentation = link
    link.add(to: .main, forMode: .common)
  }

  @objc private func checkPresentation(_ link: CADisplayLink) {
    if let ticket = pendingPicture, ticket == stream.shortcutSurface.ticket, window != nil {
      guard hasPicture, !videoContainer.isHidden, !videoContainer.bounds.isEmpty else { return }
      if stream.usingJpegFallback {
        guard let image = stream.fallbackImage, fallbackImageView.image === image, !fallbackImageView.isHidden
        else { return }
      } else {
        let layer = stream.decoder.layer
        guard layer.superlayer === videoContainer.layer, layer.isReadyForDisplay, fallbackImageView.isHidden
        else { return }
      }
      stream.presented(ticket, on: canvasID)
    }
    link.invalidate()
    presentation = nil
    pendingPicture = nil
  }

  @objc private func stopScrollGlide() {
    surfaceGesture.stopGlide()
  }

  private func settleTap() {
    surfaceGesture.settleTap()
  }

  private func discardTouches() {
    // The stream releases held buttons and cursor control itself. Never flush a waiting tap here.
    _ = surfaceGesture.handleEnvironmentChange(
      modeChanged: false, countsChanged: false, controlChanged: true, displayChanged: true, countsClicks: countsClicks)
    isTrackpadDragging = false
    isDirectDragging = false
    isPanTrackingTrackpad = false
  }

  func update(
    touchMode: RemoteDesktopTouchMode,
    pointerSpeed: Double,
    activeDisplayIndex: Int,
    activeDisplayScrollWidth: Double,
    hostIsMacOS: Bool,
    pictureSize: CGSize?,
    hasPicture: Bool,
    fallbackImage: UIImage?,
    usingJpegFallback: Bool,
    cursor: RemoteDesktopCursorState,
    cursorPicture: RemoteDesktopCursorImage.Picture?,
    cursorIncluded: Bool,
    localCursorEnabled: Bool,
    canControl: Bool,
    countsClicks: Bool,
    hasStickyModifiers: Bool,
    showsMouseKeys: Bool,
    pointerEnabled: Bool,
    pointerControls: RemoteDesktopHardwarePointer.Controls,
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
    let controlChanged = RemoteDesktopCanvasTouch.controlChanged(from: self.canControl, to: canControl)
    let displayChanged = self.activeDisplayIndex != activeDisplayIndex
    self.activeDisplayIndex = activeDisplayIndex
    self.activeDisplayScrollWidth = activeDisplayScrollWidth
    self.hostIsMacOS = hostIsMacOS
    self.countsClicks = countsClicks
    self.canControl = canControl

    if !canControl {
      surfaceGesture.stopGlide()
    }
    let wasFollowing = isPanTrackingTrackpad || surfaceGesture.isTrackpadFollowing
    if modeChanged || countsChanged || controlChanged || displayChanged {
      let actions = surfaceGesture.handleEnvironmentChange(
        modeChanged: modeChanged,
        countsChanged: countsChanged,
        controlChanged: controlChanged,
        displayChanged: displayChanged,
        countsClicks: countsClicks
      )
      if !actions.isEmpty { perform(actions) }
    }
    if modeChanged || countsChanged || !canControl || displayChanged {
      if isPanTrackingTrackpad || wasFollowing {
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
    videoContainer.isHidden = !hasPicture
    fallbackImageView.image = fallbackImage
    fallbackImageView.isHidden = !(usingJpegFallback && fallbackImage != nil)
    if !hasPicture { confirmInstalledJPEG() }
    self.cursor = cursor
    self.cursorPicture = cursorPicture
    self.cursorIncluded = cursorIncluded
    self.localCursorEnabled = localCursorEnabled
    self.pointerSpeed = pointerSpeed
    self.hasStickyModifiers = hasStickyModifiers
    self.showsMouseKeys = showsMouseKeys
    self.pointerEnabled = pointerEnabled
    self.pointerControls = pointerControls
    if !pointerEnabled || !hasPicture || !canControl { releasePointer() }
    var viewport = viewport
    viewport.covers = covers
    if self.viewport != viewport {
      self.viewport = viewport
      needsRelayout = true
    }
    if needsRelayout {
      if !hasPicture { cursorPin.isHidden = true }
      setNeedsLayout()
    } else {
      updateCursorOverlay()
    }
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
    pointerInput.refresh()
  }

  private func touchContext() -> RemoteDesktopCanvasTouch.Context {
    RemoteDesktopCanvasTouch.Context(
      isTrackpad: touchMode == .trackpad,
      canControl: canControl && stream.canControl,
      countsClicks: countsClicks,
      holdsMouseKey: stream.holdsMouseKey,
      isMac: hostIsMacOS,
      screenWidth: activeDisplayScrollWidth,
      viewport: viewport,
      videoSize: video,
      containerSize: container,
      lift: Double(lift),
      cursor: .init(x: stream.cursor.x, y: stream.cursor.y)
    )
  }

  /// Moves the picture up while the keyboard is there, so that it does not cover the pointer.
  private func liftForKeyboard(layout: Bool = false) {
    let next = keyboardAvoidance.lift(for: stream.pointer, in: pointerContext, cursor: cursor, layout: layout)
    guard next != Double(lift) else { return }
    lift = next
    stage.frame.origin.y = -lift
    pointerInput.refresh()
  }

  private var container: RemoteDesktopViewport.Size {
    RemoteDesktopViewport.Size(width: Double(bounds.width), height: Double(bounds.height))
  }

  private var video: RemoteDesktopViewport.Size {
    RemoteDesktopViewport.Size(width: Double(videoSize.width), height: Double(videoSize.height))
  }

  /// Where the picture's view starts on the screen. A split view can move the window itself.
  private var screenOrigin: CGPoint {
    guard let window else { return convert(CGPoint.zero, to: nil) }
    return convert(CGPoint.zero, to: window.screen.coordinateSpace)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if lastBoundsSize != .zero, bounds.size != lastBoundsSize {
      stopScrollGlide()
    }
    let origin = screenOrigin
    if lastBoundsSize != bounds.size || lastOrigin != origin { panningAfterResize = true }
    lastOrigin = origin
    lastBoundsSize = bounds.size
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
    updateCursorOverlay(layout: true)
    pointerInput.refresh()
    if panningAfterResize { updateEdgeClock() }
  }

  private func updateCursorOverlay(layout: Bool = false) {
    if layout, panningAfterResize {
      stream.layoutPointer(in: pointerContext)
      readCursor()
    }
    if keyboardTop != nil { liftForKeyboard(layout: layout) }
    let videoBounds = videoContainer.bounds
    guard hasPicture, videoBounds.width > 0, videoBounds.height > 0,
      let cursor = stream.pointer.overlay(
        for: self.cursor, included: cursorIncluded, in: pointerContext, localCursorEnabled: localCursorEnabled,
        touchSteering: touchMode == .trackpad || showsMouseKeys)
    else {
      cursorPin.isHidden = true
      return
    }
    cursorPin.isHidden = false
    // Draw the pointer at its real size relative to how large the desktop is drawn on this device.
    let scale = RemoteDesktopCursorMetrics.scale(
      videoRectWidth: Double(videoBounds.width),
      desktopLogicalWidth: stream.activeDisplayLogicalSize.width
    )
    cursorPin.configure(
      shape: cursor.shape,
      picture: cursorPicture,
      dragging: isTrackpadDragging || stream.holdsMouseKey,
      modifiersActive: hasStickyModifiers,
      readOnly: !canControl,
      scale: scale
    )
    let x = cursor.x.isFinite ? min(1, max(0, cursor.x)) : 0.5
    let y = cursor.y.isFinite ? min(1, max(0, cursor.y)) : 0.5
    cursorPin.positionHotspot(at: CGPoint(x: x * videoBounds.width, y: y * videoBounds.height))
  }

  // MARK: - Mouse and trackpad

  var pointerContext: RemoteDesktopHardwarePointer.Context {
    var context = RemoteDesktopHardwarePointer.Context(
      viewport: viewport, video: video, container: container, lift: lift, keyboardTop: keyboardTop.map { Double($0) },
      canControl: canControl && stream.canControl, hasPicture: hasPicture && !stream.isSwitchingDisplay,
      live: pointerEnabled && stream.pointerLive && window != nil, isMac: hostIsMacOS,
      screenWidth: activeDisplayScrollWidth, controls: pointerControls)
    let origin = screenOrigin
    context.screenOrigin = .init(x: origin.x, y: origin.y)
    return context
  }

  func mouseChanged(connected: Bool) {
    guard connected != stream.mouseConnected else { return }
    stream.mouseConnected = connected
    if !connected { stream.nativePointer = UIDevice.current.userInterfaceIdiom != .phone }
  }

  func receivePointer(_ action: RemoteDesktopHardwarePointer.Action, at point: CGPoint, flags: UIKeyModifierFlags) {
    panningAfterResize = false
    if !stream.nativePointer { stream.nativePointer = true }
    stream.sendPointer(action, at: .init(x: point.x, y: point.y), flags: flags, in: pointerContext)
    syncCursorOverlayFromStream()
    updateEdgeClock()
  }

  private func updateEdgeClock() {
    if stream.pointer.pan(in: pointerContext, seconds: 1.0 / 60) == nil {
      stopEdgeClock()
    } else if edgeClock == nil {
      let link = CADisplayLink(target: self, selector: #selector(panAtPointer))
      link.add(to: .main, forMode: .common)
      edgeClock = link
    }
  }

  @objc private func panAtPointer(_ link: CADisplayLink) {
    guard let point = stream.pointer.location,
      let next = stream.pointer.pan(in: pointerContext, seconds: link.targetTimestamp - link.timestamp)
    else { return stopEdgeClock() }
    lift = next.lift
    commitViewport(next.viewport)
    // Layout moves the desktop locally. The next physical event carries the new hotspot.
    guard !panningAfterResize else { return }
    stream.sendPointer(.hover, at: point, flags: [], in: pointerContext, panning: true)
    syncCursorOverlayFromStream()
  }

  private func stopEdgeClock() {
    edgeClock?.invalidate()
    edgeClock = nil
  }

  func leavePointer(hoverEnded: Bool = false) {
    stream.leavePointer(hoverEnded: hoverEnded)
    if stream.pointer.location == nil { stopEdgeClock() }
    updateCursorOverlay()
  }

  func releasePointer() {
    stopEdgeClock()
    stream.releasePointer()
    updateCursorOverlay()
  }

  // MARK: - Gesture Handlers

  private func perform(_ actions: [RemoteDesktopCanvasTouch.Action]) {
    for action in actions {
      switch action {
      case .trackpad(let steps):
        performTrackpad(steps)

      case .trackpadEnd:
        stream.endTrackpadInteraction()

      case .directClick(let point, let order):
        click(
          .left, .click, at: point, order: order,
          haptic: hapticLight, intensity: order == .next ? 0.65 : 0.45
        )

      case .desktopClick(let point):
        guard canControl, !stream.holdsMouseKey else { continue }
        stream.sendMouseButton(.left, action: .click, x: point.x, y: point.y)
        syncCursorOverlayFromStream()
        hapticLight.impactOccurred(intensity: 0.45)

      case .directDoubleClick(let point):
        click(
          .left, .doubleClick, at: surfaceGesture.engine.picturePoint(at: point, in: touchContext()),
          haptic: hapticLight, intensity: 0.65)

      case .directRightClick(let point, let isLongPress):
        click(
          .right, .click, at: surfaceGesture.engine.picturePoint(at: point, in: touchContext()),
          haptic: hapticMedium, intensity: isLongPress ? 0.8 : 0.65
        )

      case .directDragDown(let point, let order):
        guard canControl, !stream.holdsMouseKey else { continue }
        isDirectDragging = true
        stream.sendDirectMove(x: point.x, y: point.y)
        stream.sendMouseButton(.left, action: .down, x: point.x, y: point.y, order: order)
        syncCursorOverlayFromStream()

      case .directDragMove(let point):
        guard isDirectDragging, canControl else { continue }
        stream.sendDirectMove(x: point.x, y: point.y)
        syncCursorOverlayFromStream()

      case .directDragUp(let point):
        guard isDirectDragging else { continue }
        isDirectDragging = false
        if let point {
          stream.sendMouseButton(.left, action: .up, x: point.x, y: point.y)
          syncCursorOverlayFromStream()
        } else {
          stream.sendMouseButton(.left, action: .up)
        }

      case .steerBegin:
        guard canControl else { continue }
        isPanTrackingTrackpad = true
        stream.beginTrackpadInteraction()

      case .steerMove(let dx, let dy, let dt):
        guard isPanTrackingTrackpad, canControl else { continue }
        stream.sendTrackpadMove(dx: dx, dy: dy, dt: dt, zoomScale: viewport.scale)
        autoFollowZoomedCursor()

      case .steerEnd:
        guard isPanTrackingTrackpad else { continue }
        isPanTrackingTrackpad = false
        stream.endTrackpadInteraction()

      case .trackpadRightClick:
        click(.right, .click, haptic: hapticMedium, intensity: 0.65)

      case .trackpadWheel(let dx, let dy):
        stream.sendTrackpadWheel(deltaX: dx, deltaY: dy)

      case .directWheel(let dx, let dy, let anchor):
        stream.sendWheel(deltaX: dx, deltaY: dy, x: anchor.x, y: anchor.y)

      case .pinch(let anchor, let factor, let dx, let dy):
        leavePointer()
        applyPinch(anchor: anchor, factor: factor, dx: dx, dy: dy)

      case .panViewport(let dx, let dy):
        leavePointer()
        applyViewportPan(dx: dx, dy: dy)
      }
    }
  }

  @objc private func handleTrackpadPinch(_ gesture: UIPinchGestureRecognizer) {
    let center = gesture.location(in: self)
    let anchor = RemoteDesktopViewport.Point(x: Double(center.x), y: Double(center.y))
    switch gesture.state {
    case .began:
      stopEdgeClock()
      stopScrollGlide()
      let scale = Double(gesture.scale)
      if scale.isFinite, scale > 0, scale != 1 {
        applyPinch(anchor: anchor, factor: scale)
        gesture.scale = 1
      }
    case .changed:
      let scale = Double(gesture.scale)
      guard scale.isFinite, scale > 0, scale != 1 else { return }
      applyPinch(anchor: anchor, factor: scale)
      gesture.scale = 1
    case .ended:
      if stream.pointer.location != nil { receivePointer(.hover, at: center, flags: gesture.modifierFlags) }
    default:
      break
    }
  }

  private func applyPinch(anchor: RemoteDesktopViewport.Point, factor: Double, dx: Double = 0, dy: Double = 0) {
    var next = viewport
    let stageAnchor = RemoteDesktopViewport.Point(x: anchor.x, y: anchor.y + Double(lift))
    next.zoom(to: next.scale * factor, anchor: stageAnchor, videoSize: video, containerSize: container)
    if dx != 0 || dy != 0 {
      next.pan(dx: dx, dy: dy, videoSize: video, containerSize: container)
    }
    commitViewport(next)
  }

  /// Does what one finger in trackpad mode comes down to.
  private func performTrackpad(_ actions: [RemoteDesktopTrackpadTouch.Action]) {
    if surfaceGesture.isTrackpadFollowing { stream.beginTrackpadInteraction() }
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
  }

  /// Clicks where the pointer is, or under the finger in direct touch, where there is nothing to click
  /// beside the picture. A click would let go of what an on-screen button holds.
  private func click(
    _ button: RemoteDesktopInputEvent.MouseButton, _ action: RemoteDesktopInputEvent.MouseAction,
    at target: RemoteDesktopViewport.Point? = nil, order: RemoteDesktopMouseButtons.Order = .first,
    haptic: UIImpactFeedbackGenerator, intensity: CGFloat
  ) {
    guard canControl, !stream.holdsMouseKey else { return }
    switch touchMode {
    case .trackpad:
      stream.sendTrackpadMouseButton(button, action: action, order: order)
    case .direct:
      guard let norm = target else {
        if button == .left { stream.missedClick() }
        return
      }
      // One that follows goes where the first went, so the pointer stays there.
      if order == .first { stream.sendDirectMove(x: norm.x, y: norm.y) }
      stream.sendMouseButton(button, action: action, x: norm.x, y: norm.y, order: order)
      syncCursorOverlayFromStream()
    }
    haptic.impactOccurred(intensity: intensity)
  }

  // MARK: - Coordinate Helpers

  private func applyViewportPan(dx: Double, dy: Double) {
    var next = viewport
    next.pan(dx: dx, dy: dy, videoSize: video, containerSize: container)
    commitViewport(next)
  }

  private func readCursor() {
    cursor = stream.cursor
    cursorPicture = stream.cursorImages.picture(for: cursor)
  }

  private func syncCursorOverlayFromStream() {
    readCursor()
    updateCursorOverlay()
  }

  private func autoFollowZoomedCursor() {
    readCursor()
    guard viewport.scale > 1.0 else {
      updateCursorOverlay(layout: true)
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
      updateCursorOverlay(layout: true)
    }
  }

  private func commitViewport(_ next: RemoteDesktopViewport) {
    viewport = next
    setNeedsLayout()
    layoutIfNeeded()
    onViewportChange?(next)
  }
}

/// Feeds single-finger and multi-finger touches to `RemoteDesktopCanvasTouch` using touch
/// timestamps, advancing time-driven timers and scroll glide via `CADisplayLink` after touches
/// have been delivered in each frame.
private final class RemoteDesktopSurfaceGesture: UIGestureRecognizer {
  private let contextProvider: () -> RemoteDesktopCanvasTouch.Context
  private let delayedClick: () -> Void
  private let perform: ([RemoteDesktopCanvasTouch.Action]) -> Void
  private(set) var engine = RemoteDesktopCanvasTouch()
  private var activeTouches: [UITouch] = []
  private var fingerIds: [ObjectIdentifier: Int] = [:]
  private var nextFingerId = 1
  /// Runs while there is a glide, join window, long press, or tap deadline to wait for. A frame
  /// hears of its touches before its display-link callback.
  private var clock: CADisplayLink?

  init(
    context: @escaping () -> RemoteDesktopCanvasTouch.Context,
    delayedClick: @escaping () -> Void,
    perform: @escaping ([RemoteDesktopCanvasTouch.Action]) -> Void
  ) {
    self.contextProvider = context
    self.delayedClick = delayedClick
    self.perform = perform
    super.init(target: nil, action: nil)
    allowedTouchTypes = [UITouch.TouchType.direct, .indirect, .pencil].map { NSNumber(value: $0.rawValue) }
  }

  var isTrackpadFollowing: Bool { engine.isTrackpadFollowing }

  override var isEnabled: Bool {
    didSet {
      if !isEnabled {
        activeTouches.removeAll()
        fingerIds.removeAll()
      }
    }
  }

  func stopGlide() {
    _ = engine.stopGlide()
    keepTime()
  }

  func settleTap() {
    tell(engine.settleTap(in: contextProvider()))
  }

  func handOff() {
    let actions = engine.handOff(in: contextProvider())
    discardTouches()
    if !actions.isEmpty { perform(actions) }
  }

  func tearDown() {
    let context = contextProvider()
    let actions = handleEnvironmentChange(
      modeChanged: false,
      countsChanged: false,
      controlChanged: !context.canControl,
      displayChanged: true,
      countsClicks: context.countsClicks
    )
    if !actions.isEmpty { perform(actions) }
    clock?.invalidate()
    clock = nil
  }

  func handleEnvironmentChange(
    modeChanged: Bool,
    countsChanged: Bool,
    controlChanged: Bool,
    displayChanged: Bool,
    countsClicks: Bool
  ) -> [RemoteDesktopCanvasTouch.Action] {
    if engine.hasPendingClick, !displayChanged, contextProvider().canControl, modeChanged || countsChanged {
      settleTap()
    }
    let actions = engine.handleEnvironmentChange(
      modeChanged: modeChanged,
      countsChanged: countsChanged,
      controlChanged: controlChanged,
      displayChanged: displayChanged,
      countsClicks: countsClicks
    )
    discardTouches()
    return actions
  }

  private func discardTouches() {
    let hadTouches = !activeTouches.isEmpty
    activeTouches.removeAll()
    fingerIds.removeAll()
    keepTime()
    // Has UIKit cleanly end an in-progress gesture when fingers were dropped mid-flight.
    if hadTouches, isEnabled {
      isEnabled = false
      isEnabled = true
    }
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    pruneEndedTouches()
    (view as? RemoteDesktopCanvasUIView)?.leavePointer()
    let existing = activeTouches.map { makeFinger(for: $0) }
    var added: [RemoteDesktopCanvasTouch.Finger] = []
    var time: TimeInterval = 0
    for touch in touches where !activeTouches.contains(where: { $0 === touch }) {
      activeTouches.append(touch)
      added.append(makeFinger(for: touch))
      time = max(time, touch.timestamp)
    }
    guard !added.isEmpty else { return }
    tell(engine.touchesBegan(added, existing: existing, at: time, in: contextProvider()))
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard !activeTouches.isEmpty else { return }
    let context = contextProvider()
    if activeTouches.count == 1, !engine.isInMultiTouch {
      let finger = activeTouches[0]
      guard touches.contains(finger) else { return }
      let id = fingerId(for: finger)
      let kind = Self.touchKind(of: finger)
      for sample in event.coalescedTouches(for: finger) ?? [finger] {
        let loc = sample.location(in: view)
        let moved = RemoteDesktopCanvasTouch.Finger(
          id: id,
          point: RemoteDesktopViewport.Point(x: Double(loc.x), y: Double(loc.y)),
          kind: kind
        )
        tell(engine.touchesMoved([moved], at: sample.timestamp, in: context))
      }
      return
    }
    let moved = activeTouches.map { makeFinger(for: $0) }
    let time = touches.map(\.timestamp).max() ?? activeTouches.map(\.timestamp).max() ?? 0
    tell(engine.touchesMoved(moved, at: time, in: context))
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    let ended = activeTouches.filter { touches.contains($0) }
    guard !ended.isEmpty else { return }
    let endedFingers = ended.map { makeFinger(for: $0) }
    let time = ended.map(\.timestamp).max() ?? touches.map(\.timestamp).max() ?? 0
    removeTouches(ended)
    let remaining = activeTouches.map { makeFinger(for: $0) }
    tell(engine.touchesEnded(endedFingers, remaining: remaining, at: time, in: contextProvider()))
    if engine.hasPendingClick { delayedClick() }
    if activeTouches.isEmpty {
      state = state == .possible ? .failed : .ended
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    let cancelled = activeTouches.filter { touches.contains($0) }
    guard !cancelled.isEmpty else { return }
    let cancelledFingers = cancelled.map { makeFinger(for: $0) }
    let time = cancelled.map(\.timestamp).max() ?? touches.map(\.timestamp).max() ?? 0
    removeTouches(cancelled)
    tell(engine.touchesCancelled(cancelledFingers, at: time, in: contextProvider()))
    if activeTouches.isEmpty {
      state = state == .possible ? .failed : .cancelled
    }
  }

  /// Also comes when another gesture or the system takes over, without a word on the touches.
  /// Leaves active scroll glide running when UIKit resets after a normal `.ended`.
  override func reset() {
    super.reset()
    guard !activeTouches.isEmpty else { return }
    let remaining = activeTouches.map { makeFinger(for: $0) }
    activeTouches.removeAll()
    fingerIds.removeAll()
    tell(engine.touchesCancelled(remaining, at: ProcessInfo.processInfo.systemUptime, in: contextProvider()))
  }

  private func pruneEndedTouches() {
    let stale = activeTouches.filter { $0.phase == .ended || $0.phase == .cancelled }
    guard !stale.isEmpty else { return }
    let staleFingers = stale.map { makeFinger(for: $0) }
    removeTouches(stale)
    tell(engine.touchesCancelled(staleFingers, at: ProcessInfo.processInfo.systemUptime, in: contextProvider()))
  }

  private func removeTouches(_ removed: [UITouch]) {
    let removedIds = Set(removed.map(ObjectIdentifier.init))
    activeTouches.removeAll { removedIds.contains(ObjectIdentifier($0)) }
    for id in removedIds { fingerIds.removeValue(forKey: id) }
    if activeTouches.isEmpty { fingerIds.removeAll() }
  }

  private func fingerId(for touch: UITouch) -> Int {
    let key = ObjectIdentifier(touch)
    if let existing = fingerIds[key] { return existing }
    let id = nextFingerId
    nextFingerId &+= 1
    fingerIds[key] = id
    return id
  }

  private func makeFinger(for touch: UITouch) -> RemoteDesktopCanvasTouch.Finger {
    let loc = touch.location(in: view)
    return RemoteDesktopCanvasTouch.Finger(
      id: fingerId(for: touch),
      point: RemoteDesktopViewport.Point(x: Double(loc.x), y: Double(loc.y)),
      kind: Self.touchKind(of: touch)
    )
  }

  private static func touchKind(of touch: UITouch) -> RemoteDesktopCanvasTouch.TouchKind {
    switch touch.type {
    case .direct: .finger
    case .indirectPointer: .indirectPointer
    case .pencil: .pencil
    default: .other
    }
  }

  private func tell(_ actions: [RemoteDesktopCanvasTouch.Action]) {
    if engine.isActivelyRecognizing {
      state = state == .possible ? .began : .changed
    }
    if !actions.isEmpty {
      perform(actions)
    }
    keepTime()
  }

  private func keepTime() {
    if !engine.needsClock {
      clock?.invalidate()
      clock = nil
    } else if clock == nil {
      let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
      link.add(to: .main, forMode: .common)
      clock = link
    }
  }

  @objc private func tick(_ link: CADisplayLink) {
    tell(engine.tick(at: link.timestamp, in: contextProvider()))
  }
}

/// Crisp high-contrast local cursor overlay rendered at the projected trackpad hotspot so pointer
/// movement has zero perceived network latency even over cellular relays.
private final class RemoteDesktopCursorOverlayView: UIView {
  private let pictureLayer = CALayer()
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
    layer.addSublayer(pictureLayer)
    draw(pointer)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func configure(
    shape: RemoteDesktopCursorState.Shape,
    picture: RemoteDesktopCursorImage.Picture?,
    dragging: Bool,
    modifiersActive: Bool,
    readOnly: Bool,
    scale: Double
  ) {
    let factor = RemoteDesktopCursorMetrics.clamp(scale)
    let changed = currentShape != shape || currentScale != factor
    if changed {
      currentShape = shape
      currentScale = factor
      pointer = RemoteDesktopPointer(shape)
      draw(pointer)
    }
    if changed || edgeLayer.isHidden != (picture != nil) || (pictureLayer.contents as AnyObject?) !== picture?.bitmap {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      edgeLayer.isHidden = picture != nil
      inkLayer.isHidden = picture != nil
      pictureLayer.contents = picture?.bitmap
      if let picture {
        pictureLayer.frame = CGRect(
          x: pointer.hotspot.x * factor - picture.hotspot.x,
          y: pointer.hotspot.y * factor - picture.hotspot.y,
          width: picture.size.width, height: picture.size.height)
      }
      CATransaction.commit()
    }
    alpha = readOnly && picture == nil ? 0.55 : 1.0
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
    edgeLayer.lineWidth = CGFloat(
      RemoteDesktopCursorMetrics.lineWidth(base: pointer.solid ? 3.2 : 4.4, scale: currentScale))
    edgeLayer.shadowRadius = 3 * factor
    edgeLayer.shadowOffset = CGSize(width: 0, height: 1.5 * factor)
    inkLayer.path = scaledPath
    inkLayer.lineWidth = CGFloat(RemoteDesktopCursorMetrics.lineWidth(base: 1.8, scale: currentScale))
    inkLayer.fillColor = pointer.solid ? ink : UIColor.clear.cgColor
    inkLayer.strokeColor = pointer.solid ? UIColor.clear.cgColor : ink
    CATransaction.commit()
  }
}
