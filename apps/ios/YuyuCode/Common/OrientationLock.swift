import OSLog
import UIKit
import YuyuKit

/// Manages dynamic interface orientations on compact iPhones: standard pages stay portrait,
/// explicit viewers (Artifacts, video) temporarily unlock landscape, and unfolded dual-screen
/// phones (`iPhone Duo` inner display) or iPads rotate freely in every orientation.
@MainActor
enum OrientationLock {
  /// Minimum shortest-side length (pt) that identifies a tablet-class or unfolded dual-screen canvas
  /// (e.g. iPhone Duo inner screen at 669×951 pt vs folded 466×678 pt and standard iPhones ≤440 pt).
  private static let freeRotationMinSide: CGFloat = 600

  /// What the open viewers and their rotate button ask of compact portrait-locked phones.
  private static var turn = ScreenTurn()

  /// Interface orientations permitted on compact portrait-locked phone displays.
  static var allowed: UIInterfaceOrientationMask {
    switch turn.allowed {
    case .upright: .portrait
    case .sideways: .landscape
    case .followsPhone: .allButUpsideDown
    }
  }

  /// True when `window` (or the active scene) is on iPad or an unfolded regular-canvas phone
  /// such as iPhone Duo's inner display, where all orientations should remain enabled.
  static func supportsFreeRotation(in window: UIWindow? = nil) -> Bool {
    if UIDevice.current.userInterfaceIdiom == .pad { return true }
    let targetWindow = window ?? activeScene?.windows.first(where: \.isKeyWindow) ?? activeScene?.windows.first
    if let traits = targetWindow?.traitCollection,
      traits.horizontalSizeClass == .regular && traits.verticalSizeClass == .regular
    {
      return true
    }
    let bounds =
      targetWindow?.windowScene?.screen.fixedCoordinateSpace.bounds
      ?? targetWindow?.windowScene?.coordinateSpace.bounds
      ?? targetWindow?.bounds
      ?? .zero
    return min(bounds.width, bounds.height) >= freeRotationMinSide
  }

  /// Resolved orientation mask returned from `UIApplicationDelegate`.
  static func supportedOrientations(for window: UIWindow?) -> UIInterfaceOrientationMask {
    supportsFreeRotation(in: window) ? .all : allowed
  }

  /// Re-evaluates supported orientations after a fold/unfold or size-class transition.
  static func refreshSupportedOrientations() {
    notifyOrientationUpdate()
  }

  /// Whether the active scene is currently in a landscape orientation.
  static var isLandscape: Bool {
    activeScene?.effectiveGeometry.interfaceOrientation.isLandscape ?? false
  }

  /// Unlocks landscape rotation while a viewer holds `token`.
  static func allowLandscape(_ token: UUID) {
    turn.open(token)
    notifyOrientationUpdate()
  }

  /// Revokes landscape permission for `token` and restores portrait on portrait-locked phones.
  static func disallowLandscape(_ token: UUID) {
    turn.close(token)
    notifyOrientationUpdate()
    if turn.allowed == .upright, !supportsFreeRotation(), isLandscape {
      request(.portrait)
    }
  }

  /// Turns the page the other way inside landscape-enabled viewers on portrait-locked phones, however
  /// the phone is held. `refused` runs when iOS keeps the page as it was.
  static func toggleOrientation(refused: @escaping @MainActor () -> Void = {}) {
    guard !supportsFreeRotation() else { return }
    let device = UIDevice.current.orientation
    let phone: ScreenTurn.Side? = device.isLandscape ? .sideways : device.isPortrait ? .upright : nil
    guard let side = turn.turn(from: isLandscape ? .sideways : .upright, phone: phone) else { return }
    notifyOrientationUpdate()
    // The interface's right is the device's left. Turn to the side the phone already lies on.
    let sideways: UIInterfaceOrientationMask = device == .landscapeRight ? .landscapeLeft : .landscapeRight
    request(side == .sideways ? sideways : .portrait) {
      turn.refused()
      notifyOrientationUpdate()
      UINotificationFeedbackGenerator().notificationOccurred(.error)
      refused()
    }
  }

  #if DEBUG
    private static var galleryToken: UUID?

    /// Unlocks landscape and requests a specific interface orientation for gallery verification.
    static func requestGalleryOrientation(_ mask: UIInterfaceOrientationMask) {
      guard !supportsFreeRotation() else { return }
      if galleryToken == nil {
        let token = UUID()
        galleryToken = token
        turn.open(token)
      }
      notifyOrientationUpdate()
      request(mask)
    }

    /// Current interface orientation of the active window scene, for gallery verification.
    static var galleryOrientation: UIInterfaceOrientation {
      activeScene?.effectiveGeometry.interfaceOrientation ?? .unknown
    }
  #endif

  private static var activeScene: UIWindowScene? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
      ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
  }

  /// iOS goes by the page in front, so the pages over the root have to hear of the change as well.
  private static func notifyOrientationUpdate() {
    guard let scene = activeScene else { return }
    for window in scene.windows {
      var page = window.rootViewController
      while let current = page {
        current.setNeedsUpdateOfSupportedInterfaceOrientations()
        page = current.presentedViewController
      }
    }
  }

  private static func request(_ mask: UIInterfaceOrientationMask, refused: @escaping @MainActor () -> Void = {}) {
    guard let scene = activeScene else { return }
    scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { error in
      Logger.orientation.error(
        "iOS did not turn the page: \(DiagnosticRedaction.errorSummary(error), privacy: .public)")
      Task { @MainActor in refused() }
    }
  }
}

extension Logger {
  nonisolated static let orientation = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "orientation")
}
