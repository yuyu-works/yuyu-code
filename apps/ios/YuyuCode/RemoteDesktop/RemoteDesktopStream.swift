import AVFoundation
import CryptoKit
import GameController
import Observation
import UIKit
import YuyuKit

/// The keyboard shortcuts Remote Desktop has buttons for.
enum RemoteDesktopMacro: String, CaseIterable, Identifiable {
  case copy
  case paste
  case undo
  case switchApp
  case allWindows
  case desktop

  var id: String { rawValue }
}

/// Manages one live Remote Desktop session for a paired desktop host:
/// - Connects primarily over the encrypted binary Data Lane (`rd/control` + `rd/video`) using
///   direct LAN/VPN, WebRTC P2P, a self-hosted relay or a dedicated sponsor connection.
///   Ordinary community and main relay connections never carry video.
/// - Falls back to legacy RPC ONLY on non-official routes (LAN direct / self-hosted relay) when
///   talking to older hosts lacking `"data-lane"`.
/// - Sends immediate monotonic receive-acks (`video.ack` with `recvAtUs` and full packet `bytes`),
///   deferring only when decoder queue backlog exceeds 2 frames, plus async `decodeMs` updates.
/// - Coalesces continuous pointer/scroll inputs per display frame (~16 ms) while forwarding button,
///   key, and text edges fire-and-forget with zero drop.
/// - Negotiates `localCursor` and tracks E2E RTT (`session.ping`/`pong`) and `session.stats` for
///   the Diagnostics HUD.
@Observable
final class RemoteDesktopStream {
  struct RestrictionInfo: Equatable {
    let stages: [ClientDataLane.DialStage]
    let failure: DataLaneFailure?
    let p2pReason: P2pFailureReason?
  }

  enum Phase: Equatable {
    case connecting
    case connectingP2p
    /// The connection went, and the last picture stays on screen until the next one comes.
    case reconnecting
    case live
    case paused
    case restricted(RestrictionInfo)
    case closed(RemoteDesktopCloseReason, String)
    case failed(String)

    var isEnded: Bool {
      switch self {
      case .restricted, .closed, .failed: true
      case .connecting, .connectingP2p, .reconnecting, .live, .paused: false
      }
    }
  }

  /// What a picture that comes back by itself needs to find as it was.
  private struct Terms: Equatable {
    var account: String?
    var relayOn: Bool?
    var officialNodesOnly: Bool?
  }

  struct Notice: Equatable, Identifiable {
    let id = UUID()
    let code: RemoteDesktopNoticeCode
    let rawCode: String
    let message: String
    var afterSeq: Int?
    /// Said by this app, in `message`, rather than by the computer.
    var isOwn = false
    var isReturnFailure = false
  }

  private static let monotonicOrigin = RemoteDesktopReceiveAckScheduler.timeOrigin

  let host: HostModel
  private let shortcutWindow: RemoteDesktopShortcutStore.Window
  @ObservationIgnored private var shortcutsVisible = false
  private(set) var shortcuts: RemoteDesktopShortcutStore

  private(set) var shortcutSurface = RemoteDesktopShortcutSurface()
  @ObservationIgnored private var showShortcutFrame: ((UUID) -> Void)?

  private var shortcutsHavePicture: Bool {
    #if DEBUG
      if RemoteDesktopGallery.isOn { return true }
    #endif
    return shortcutSurface.ready
  }

  func attachCanvas(_ id: UUID, onFrame: @escaping (UUID) -> Void) {
    binarySession?.cancelShortcutPresses()
    shortcutSurface.attach(id)
    showShortcutFrame = onFrame
    if foreground && hasRenderedFrame { requestKeyframeRecovery() }
  }

  @discardableResult
  func detachCanvas(_ id: UUID) -> Bool {
    guard shortcutSurface.detach(id) else { return false }
    binarySession?.cancelShortcutPresses()
    showShortcutFrame = nil
    return true
  }

  func presented(_ ticket: UUID, on canvas: UUID) {
    shortcutSurface.presented(ticket, on: canvas)
  }

  var shortcutInput: RemoteDesktopShortcutInput {
    RemoteDesktopShortcutInput(
      canControl: hasControl && displaySwitch.allowsShortcuts && shortcutsHavePicture
        && phase == .live && !isAskingHost,
      connection: connectionState, foreground: foreground, session: binarySession,
      supportsLiteralInput: supportsLiteralInput)
  }

  /// Only the computer's owner while holding control may manage or add shortcuts.
  var canManageShortcuts: Bool {
    #if DEBUG
      if RemoteDesktopGallery.isOn { return !RemoteDesktopGallery.has("guest") && canControl }
    #endif
    return host.isMine && mode == .control && !touchLocked && viewerId != nil && !phase.isEnded
  }

  func canSendShortcut(_ item: RemoteDesktopShortcut) -> Bool {
    shortcutInput.canSend(item, isMac: hostIsMacOS)
  }
  @ObservationIgnored let decoder = DeviceDecoder()
  @ObservationIgnored var onCoverPicture: (() -> Void)?
  /// Stops any in-flight two-finger scroll glide on the canvas.
  @ObservationIgnored var onStopScrollGlide: (() -> Void)?
  /// Flushes any waiting canvas tap or buffered pointer move before an external button or key acts.
  @ObservationIgnored var onSettleTap: (() -> Void)?
  @ObservationIgnored var onHandOff: (() -> Void)?
  /// The same display may return before the canvas sees any change in SwiftUI.
  @ObservationIgnored var onDiscardTouches: (() -> Void)?

  func stopScrollGlide() {
    onStopScrollGlide?()
  }

  private func settleTap() {
    onSettleTap?()
  }

  private(set) var phase: Phase = .connecting
  private(set) var routeKind: RemoteDesktopRouteKind?
  private(set) var currentNode: RDNode?
  private var mediaRoute: RemoteDesktopRouteKind?
  var videoRoute: RemoteDesktopRouteKind? { mediaRoute ?? routeKind }
  var rdNodeName: String? { videoRoute == .rdRelay ? currentNode?.name : nil }

  private struct NodeChange {
    let target: RDNode
    let previous: RDNode?
    let preference: RelayPreference?
    let original: RelayPreference
  }

  @ObservationIgnored private var nodeSwitchTask: Task<Void, Never>?
  @ObservationIgnored private var nodeChange: NodeChange?
  private(set) var previousNode: RDNode?

  struct NodePrompt {
    let id: UUID
    let name: String
  }

  private(set) var nodePrompt: NodePrompt?
  @ObservationIgnored private var nodeApproval: CheckedContinuation<Bool, Never>?
  /// The user would rather not go through a node, which holds until they have the desktop opened anew.
  @ObservationIgnored private var isNodeDeclined = false
  @ObservationIgnored private var requiresManualRetry = false
  private(set) var viewerId: String?
  private(set) var mode: RemoteDesktopMode = .view {
    didSet {
      sound?.setControls(takesControl)
      if !canManageShortcuts { shortcuts.editor = nil }
    }
  }
  private var qualityChoice: RemoteDesktopQualityChoice?
  var quality: RemoteDesktopQuality? { qualityChoice?.value }
  private(set) var codec: RemoteDesktopCodec = .h264
  var displays: [RemoteDesktopDisplay] { displaySwitch.displays }
  var canSwitchDisplay: Bool { displaySwitch.canSwitchDisplay }
  var activeDisplayIndex: Int { displaySwitch.activeIndex }
  private(set) var activeController: RemoteDesktopControllerInfo?
  private(set) var agentOperator: RemoteDesktopAgentOperator?
  private(set) var cursor = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)
  let cursorImages = RemoteDesktopCursorImages()
  private(set) var cursorIncluded = true
  private(set) var localCursorEnabled = RemoteDesktopPointerPreference.current()
  private(set) var hardwareEncoded = false
  private(set) var pictureSize: CGSize?
  private(set) var fallbackImage: UIImage?
  private(set) var usingJpegFallback = false
  /// Whether a picture is on screen, be it the last one before the connection went.
  private(set) var hasRenderedFrame = false
  private(set) var averageDecodeMs: Double?
  /// How the heartbeats of the stream that is open come back.
  private(set) var latency = RemoteDesktopLatency()
  /// Whether the picture has stopped and the computer is asked if it ended it.
  private(set) var isAskingHost = false
  private(set) var sessionStats: RemoteDesktopSessionStats?
  private(set) var localFps: Double?
  private(set) var localBitrateBps: Double?
  private(set) var localIdrPerMin: Int = 0
  private(set) var localDroppedFrames: Int = 0
  private(set) var connectionState: ConnectionState
  private var notices = RemoteDesktopNotices<Notice>()
  var notice: Notice? { notices.visible }
  private(set) var privacy = RemoteDesktopPrivacy()
  private(set) var sound: RemoteDesktopAudioListener?
  @ObservationIgnored private let soundOwner = MediaAudioPlaybackOwner.remoteDesktop(UUID())
  @ObservationIgnored private var privacyTask: Task<Void, Never>?
  private(set) var isTakingOver = false
  var isSwitchingDisplay: Bool { displaySwitch.awaitingFrame }
  var visiblePicture: Int? { hasRenderedFrame && !isSwitchingDisplay ? displayGeneration : nil }
  /// The computer takes which click in a row one is, so that none has to wait for the next.
  private(set) var countsClicks = false {
    didSet { pointer.countsClicks = countsClicks }
  }
  /// The computer delivers `literal: true` keys without remapping Control on macOS.
  private(set) var supportsLiteralInput = false
  /// Local sticky modifiers (`meta`, `ctrl`, `alt`, `shift`) applied to the next click or key.
  var stickyModifiers = RemoteDesktopStickyModifiers()
  @ObservationIgnored private var hardwareKeys = RemoteDesktopHardwareKeys()
  /// View only, chosen on this phone (separate from another device holding control).
  private(set) var touchLocked = false {
    didSet {
      clipboard.setActive(sceneActive && !touchLocked)
      sound?.setControls(takesControl)
      if !canManageShortcuts { shortcuts.editor = nil }
    }
  }
  private var takesControl: Bool { mode == .control && !touchLocked }

  @ObservationIgnored private let client: RemoteDesktopClient
  @ObservationIgnored private var binarySession: RemoteDesktopBinarySession?
  @ObservationIgnored private var binaryTask: Task<Void, Never>?
  @ObservationIgnored private var usingLegacyRpc = false
  @ObservationIgnored private var messagesTask: Task<Void, Never>?
  @ObservationIgnored private var openTask: Task<Void, Never>?
  @ObservationIgnored private var ackTask: Task<Void, Never>?
  @ObservationIgnored private var inputTask: Task<Void, Never>?
  @ObservationIgnored private var binaryInputFlushTask: Task<Void, Never>?
  @ObservationIgnored private var cursorReconcileTask: Task<Void, Never>?
  @ObservationIgnored private var pingTask: Task<Void, Never>?
  @ObservationIgnored private let firstFrameWatchdog = RemoteDesktopFirstFrameWatchdog()
  @ObservationIgnored private lazy var reconnection = RemoteDesktopReconnect(
    readiness: { [weak self] in await self?.readiness() ?? .over },
    canResume: { [weak self] in self?.canResume == true },
    isAllowed: { [weak self] in self.map { $0.terms == $0.currentTerms } ?? false },
    open: { [weak self] in self?.openStream(bypassBackoff: true) },
    giveUp: { [weak self] in self?.giveUp() })
  @ObservationIgnored private var briefNoticeTask: Task<Void, Never>?
  @ObservationIgnored private var openBuffer = RemoteDesktopOpenEventBuffer()
  @ObservationIgnored private var gate = RemoteDesktopFrameGate()
  @ObservationIgnored private var acks = RemoteDesktopAcks()
  @ObservationIgnored private var ackScheduler = RemoteDesktopReceiveAckScheduler()
  @ObservationIgnored private var inputs = RemoteDesktopInputQueue()
  private let clipboard: RemoteDesktopViewerClipboard
  private(set) var imageProgress: Int?
  @ObservationIgnored private var started = false
  private var scene = RemoteDesktopScene()
  private var sceneActive: Bool { scene.active }
  private var foreground: Bool { scene.foreground }
  private var unlocked: Bool { host.app?.lock.canProcessShares == true }
  var canResume: Bool { scene.canResume(unlocked: unlocked) }
  @ObservationIgnored private var pausedByScene = false
  @ObservationIgnored private var resumingConnection = false
  @ObservationIgnored private var generation = 0
  private var displaySwitch = RemoteDesktopDisplaySwitch()
  private static let recent = RemoteDesktopReturn()
  private let page = UUID()
  var position = RemoteDesktopPosition()
  private var displayGeneration: Int { displaySwitch.generation }
  /// The way the last picture came by, which the next one tries first.
  @ObservationIgnored private var lastRoute: RemoteDesktopBinarySession.Route?
  /// This phone's viewers. The computer may hold one in control until it notices that it is gone.
  @ObservationIgnored private var ownViewerIds: Set<String> = []
  /// What the next picture asks for.
  private var claim = RemoteDesktopControlClaim()
  /// Whether the computer was told which viewer the one that is open takes the place of.
  @ObservationIgnored private var isReplacing = false
  /// What was so when the user, or the computer coming online, had the picture opened.
  @ObservationIgnored private var terms = Terms()
  /// How the last try ended, for once no other follows.
  @ObservationIgnored private var showEnding: @MainActor (RemoteDesktopStream) -> Void = showEnded
  /// The notices told since then, and those of them the computer may tell again as the picture
  /// comes back.
  @ObservationIgnored private var toldNotices: Set<String> = []
  @ObservationIgnored private var repeatedNotices: Set<String> = []
  @ObservationIgnored private var nextPingId = 1
  @ObservationIgnored private var pendingJpegDecodes = 0
  @ObservationIgnored private var waitingForLayer: Int?
  @ObservationIgnored private var waitingForJPEG: (generation: Int, surface: UUID?)?
  @ObservationIgnored private var latestJpegSeq = 0
  @ObservationIgnored private let recovery = RemoteDesktopKeyframeRecovery()
  @ObservationIgnored private(set) var pointer = RemoteDesktopHardwarePointer()
  var mouseConnected = !GCMouse.mice().isEmpty
  var nativePointer = UIDevice.current.userInterfaceIdiom != .phone
  var pointerLive: Bool { foreground && phase == .live && !isAskingHost }
  /// The on-screen mouse buttons a finger is on.
  @ObservationIgnored private var pressedKeys: Set<RemoteDesktopInputEvent.MouseButton> = []
  @ObservationIgnored private var leftKey = RemoteDesktopLeftKey()
  @ObservationIgnored private var leftTapPosition: RemoteDesktopViewport.Point?
  @ObservationIgnored private var leftKeyTask: Task<Void, Never>?
  /// Synchronizes the virtual trackpad cursor with authoritative host `cursor.state` events.
  @ObservationIgnored private var cursorSync = RemoteDesktopTrackpadCursorSync()
  @ObservationIgnored private var recentFrameTimes: [ContinuousClock.Instant] = []
  @ObservationIgnored private var recentByteSamples: [(ContinuousClock.Instant, Int)] = []
  @ObservationIgnored private var recentIdrTimes: [ContinuousClock.Instant] = []

  init(host: HostModel, shortcutWindow: RemoteDesktopShortcutStore.Window) {
    self.shortcutWindow = shortcutWindow
    self.host = host
    self.connectionState = host.state
    self.client = RemoteDesktopClient(channel: host.client.channel)
    shortcuts = Self.makeShortcutStore(host, window: shortcutWindow)
    clipboard = RemoteDesktopViewerClipboard(board: DesktopPasteboard())
    clipboard.onNotice = { [weak self] in self?.clipboardNotice($0) }
    clipboard.typeWhileLocked = { [weak self] in self?.enqueueInput(.text($0)) }
    clipboard.pictureCovered = { [weak self] in self?.displaySwitch.coveredUntilPicture ?? true }
  }

  isolated deinit {
    stopSound()
    nodeApproval?.resume(returning: false)
    messagesTask?.cancel()
    openTask?.cancel()
    binaryTask?.cancel()
    binarySession?.close()
    ackTask?.cancel()
    inputTask?.cancel()
    binaryInputFlushTask?.cancel()
    cursorReconcileTask?.cancel()
    pingTask?.cancel()
    leftKeyTask?.cancel()
    firstFrameWatchdog.close()
    briefNoticeTask?.cancel()
    privacyTask?.cancel()
  }

  /// Active monitor metadata when reported by the host.
  var activeDisplay: RemoteDesktopDisplay? {
    displaySwitch.active
  }

  /// Logical dimensions of the active monitor used for relative trackpad projection.
  var activeDisplayLogicalSize: (width: Double, height: Double) {
    if let display = activeDisplay, display.width > 0, display.height > 0 {
      return (display.logicalWidth, display.logicalHeight)
    }
    if let size = pictureSize, size.width > 0, size.height > 0 {
      return (Double(size.width), Double(size.height))
    }
    return (1920, 1080)
  }

  /// Computer-reported logical width of the active display for scroll scaling, or 0 when unreported.
  /// Never falls back to `pictureSize`, which varies with stream quality.
  var activeDisplayScrollWidth: Double {
    guard let display = activeDisplay, display.width > 0, display.scaleFactor > 0, display.scaleFactor.isFinite
    else { return 0 }
    return Double(display.width) / display.scaleFactor
  }

  /// True when interactive inputs are currently permitted to be sent to the host. A picture on a
  /// connection of its own takes them without the session's.
  private var inputAccess: (hasControl: Bool, canKeepKeyboard: Bool) {
    let controls =
      mode == .control && !touchLocked && viewerId != nil && !pausedByScene
      && (!usingLegacyRpc || connectionState.isConnected)
    return scene.input(
      unlocked: unlocked, controlsSession: controls, rendered: hasRenderedFrame, switching: isSwitchingDisplay)
  }

  private var hasControl: Bool { inputAccess.hasControl }
  var hasCurrentPicture: Bool { displaySwitch.showsPicture }
  var canControl: Bool { hasControl && !displaySwitch.needsPicture }
  var lostControl: Bool { scene.lostControl(unlocked: unlocked, claim: claim) }
  var waitingWithControl: Bool {
    hasControl && displaySwitch.needsPicture && (activeController == nil || activeController?.viewerId == viewerId)
  }

  var pictureNotice: (card: RemoteDesktopNoticeCode?, banner: String?) {
    displaySwitch.pictureNotice(notices.current?.code)
  }

  var showsWake: Bool { waitingWithControl && pictureNotice.card == .displayAsleep }
  var offersWakeRetry: Bool { displaySwitch.offersWakeRetry }

  var canWake: Bool {
    displaySwitch.canWake(hasControl: waitingWithControl, foreground: foreground)
  }

  /// A real pointer movement or the explicit Wake button can wake a confirmed display before its first frame.
  func sendWake(motion: RemoteDesktopViewport.Point? = nil) {
    guard canWake, let viewerId,
      let event = displaySwitch.wake(hasControl: waitingWithControl, foreground: foreground, motion: motion)
    else { return }
    let token = displayGeneration
    if let due = displaySwitch.nextWakeAt {
      firstFrameWatchdog.retryWake(at: due) { [weak self] in
        if self?.viewerId == viewerId { self?.displaySwitch.allowWakeRetry(at: due) }
      }
    }
    if let binarySession {
      binarySession.send(.input(event))
    } else {
      Task { [weak self] in
        guard let self, self.viewerId == viewerId, self.displaySwitch.wakeGeneration == token,
          self.waitingWithControl, self.foreground
        else { return }
        try? await self.client.input(viewerId: viewerId, event: event)
      }
    }
    scheduleFirstFrameWatchdog(for: viewerId, generation: generation)
  }

  /// Waiting over the previous picture should not by itself dismiss an open keyboard.
  var canKeepKeyboard: Bool { inputAccess.canKeepKeyboard }

  /// Nothing can be shown before the session is connected, which says more than the stream does.
  var isWaitingForHost: Bool {
    !connectionState.isConnected && (usingLegacyRpc || viewerId == nil) && phase != .reconnecting
      && !(phase.isEnded && requiresManualRetry)
  }

  /// True when opened in view-only mode because another device holds exclusive control.
  var controlledByAnotherDevice: Bool {
    guard mode == .view, let controller = activeController else { return false }
    return !ownViewerIds.contains(controller.viewerId)
  }

  /// The other device in control, if one is.
  var controllerName: String? {
    guard controlledByAnotherDevice, let controller = activeController else { return nil }
    return controller.deviceName.isEmpty ? String(localized: "Another device") : controller.deviceName
  }

  /// True when the connected host runs macOS (drives shortcut modifier defaults and keycaps).
  var hostIsMacOS: Bool { Self.isMac(host) }

  private static func isMac(_ host: HostModel) -> Bool {
    #if DEBUG
      if RemoteDesktopGallery.isOn { return !RemoteDesktopGallery.has("windows") }
    #endif
    let raw = host.adminIfCreated?.details?.system ?? host.info.system ?? ""
    return DevicePlatform.hostOS(raw) == .macOS
  }

  // MARK: - Merged Telemetry for Diagnostics HUD

  var displayFps: Double? {
    if let stats = sessionStats, stats.fps > 0 { return stats.fps }
    return localFps
  }

  /// How the connection does under the picture: well, poorly, or not at all.
  enum Health {
    case good
    case poor
    case reconnecting
  }

  var health: Health {
    if phase == .reconnecting || isAskingHost { return .reconnecting }
    return latency.isPoor ? .poor : .good
  }

  var displayRttMs: Double? {
    if let e2eRttMs = latency.smoothedMs { return e2eRttMs }
    if usingLegacyRpc { return latency.statsRttMs }
    if let stats = sessionStats, stats.rttMs > 0 { return stats.rttMs }
    return nil
  }

  var displayDecodeMs: Double? {
    if let averageDecodeMs { return averageDecodeMs }
    if let stats = sessionStats, stats.decodeMs > 0 { return stats.decodeMs }
    return nil
  }

  var displayEncodeMs: Double? {
    guard let stats = sessionStats, stats.timing.encodeMs > 0 else { return nil }
    return stats.timing.encodeMs
  }

  var displayBitrateBps: Double? {
    if let stats = sessionStats, stats.bitrateBps > 0 { return stats.bitrateBps }
    return localBitrateBps
  }

  var displayEstimatedBandwidthBps: Double? {
    guard let stats = sessionStats, stats.estimatedBandwidthBps > 0 else { return nil }
    return stats.estimatedBandwidthBps
  }

  var displayIdrPerMin: Int {
    if let stats = sessionStats { return max(stats.keyframesLastMinute, localIdrPerMin) }
    return localIdrPerMin
  }

  var displayDroppedFrames: Int {
    if let stats = sessionStats { return stats.droppedFrames + localDroppedFrames }
    return localDroppedFrames
  }

  var displayHardwareEncoded: Bool {
    sessionStats?.hardware ?? hardwareEncoded
  }

  // MARK: - Lifecycle

  /// Subscribes to `remoteDesktop.*` host events and opens the viewer stream.
  func start() {
    guard !started else { return }
    started = true
    isNodeDeclined = false
    claim.openedByUser()
    #if DEBUG
      if RemoteDesktopGallery.isOn {
        startGallery()
        return
      }
    #endif
    connectionState = host.state
    shortcutScopeChanged()
    terms = currentTerms
    displaySwitch = RemoteDesktopDisplaySwitch()
    if let account = host.app?.account {
      let saved = Self.recent.enter(
        page, account: account.signedInId.value, owner: account.pairingAccount, pairing: host, host: host.id)
      displaySwitch.shown = saved?.display
      position = saved?.position ?? .init()
      qualityChoice = .init(instance: account.scope.instanceKey, account: account.signedInId.value, host: host.id) {
        [weak host, id = host.id, weak owner = account.pairingAccount] in
        guard let host, let app = host.app, !host.wasRemoved, host.id == id, app.host(id) === host else { return false }
        return owner?.isCurrent == true && app.account.pairingAccount === owner
      }
    }
    let messages = host.remoteDesktopMessages()
    messagesTask = Task { [weak self] in
      for await message in messages {
        guard let self else { return }
        await self.handle(message)
      }
    }
    if host.state.isConnected {
      openStream(bypassBackoff: false)
    }
  }

  var shortcutScope: RemoteDesktopShortcutStore.Scope? { Self.shortcutScope(for: host) }

  private static func shortcutScope(for host: HostModel) -> RemoteDesktopShortcutStore.Scope? {
    #if DEBUG
      if RemoteDesktopGallery.isOn {
        return .init(instanceKey: "", accountID: nil, hostID: host.id, hostIsMacOS: isMac(host))
      }
    #endif
    guard let app = host.app, app.host(host.id) === host, !host.wasRemoved, host.state.isConnected else { return nil }
    let account = app.account
    let owner = account.pairingAccount
    guard !account.isSigningIn, !account.signInUnread, owner.isCurrent,
      account.account?.profile.id == account.signedInId.value
    else { return nil }
    return .init(
      instanceKey: account.instance.storageScope.instanceKey, accountID: account.account?.profile.id,
      hostID: host.id, hostIsMacOS: isMac(host), connection: host.welcomeGeneration, owner: ObjectIdentifier(owner))
  }

  private static func makeShortcutStore(
    _ host: HostModel, window: RemoteDesktopShortcutStore.Window
  ) -> RemoteDesktopShortcutStore {
    RemoteDesktopShortcutStore(client: host.client, window: window) { shortcutScope(for: host) }
  }

  func showShortcuts(_ visible: Bool) {
    #if DEBUG
      if RemoteDesktopGallery.isOn { return }
    #endif
    shortcutsVisible = visible
    shortcuts.setVisible(visible, events: host.events(), connected: host.state.isConnected)
  }

  /// Replace the subscription and editor together on a change of account, site or platform.
  func shortcutScopeChanged() {
    guard started, !shortcuts.updateScope() else { return }
    shortcuts = Self.makeShortcutStore(host, window: shortcutWindow)
    if shortcutsVisible { showShortcuts(true) }
  }

  #if DEBUG
    /// A painted screen under control, with no computer behind it.
    private func startGallery() {
      supportsLiteralInput = !RemoteDesktopGallery.has("noLiteral")
      shortcuts.startGallery(items: RemoteDesktopGallery.shortcuts(isMac: hostIsMacOS))
      let size = RemoteDesktopGallery.size
      connectionState = .connected
      viewerId = "gallery"
      mode = .control
      var screens = [
        RemoteDesktopDisplay(
          id: 1, index: 0, name: "Built-in Display", width: Int(size.width), height: Int(size.height),
          scaleFactor: 2, primary: true)
      ]
      if RemoteDesktopGallery.has("displays") {
        screens.append(
          RemoteDesktopDisplay(
            id: 2, index: 1, name: "Studio Display", width: 2560, height: 1440, scaleFactor: 2, primary: false))
      }
      displaySwitch.offer(screens)
      if RemoteDesktopGallery.has("controlled") {
        mode = .view
        activeController = RemoteDesktopControllerInfo(viewerId: "tablet", deviceId: "tablet", deviceName: "iPad")
      }
      routeKind = .lanDirect
      for id in 1...3 {
        latency.sent(id, atMs: 0)
        latency.answered(id, atMs: RemoteDesktopGallery.has("slow") ? 320 : 12)
      }
      isAskingHost = RemoteDesktopGallery.has("asking")
      localFps = 60
      pictureSize = size
      fallbackImage = RemoteDesktopGallery.picture()
      usingJpegFallback = true
      cursorIncluded = false
      countsClicks = RemoteDesktopGallery.has("clicks")
      hasRenderedFrame = true
      if !RemoteDesktopGallery.has("reconnecting") { displaySwitch.rendered() }
      privacy = RemoteDesktopGallery.privacy
      phase = RemoteDesktopGallery.has("reconnecting") ? .reconnecting : .live
      handleHostCursorState(RemoteDesktopGallery.cursor)
    }
  #endif

  /// Tears down the viewer and closes the host session cleanly.
  func stop() {
    stopScrollGlide()
    guard started || viewerId != nil || binarySession != nil else { return }
    Self.recent.leave(page, screen: displaySwitch, position: position)
    started = false
    shortcutsVisible = false
    shortcuts.stop()
    stopSound()
    privacy.end()
    nodeChange = nil
    previousNode = nil
    generation += 1
    reconnection.stop()
    messagesTask?.cancel()
    messagesTask = nil
    teardownActiveSession(closeRemoteViewer: true)
    if let remote = host.remote {
      Task.detached(priority: .utility) {
        await remote.closeP2pConnections()
      }
    }
  }

  /// Retries opening a fresh viewer stream after a failure, restriction, or host-side close.
  func reconnect(bypassBackoff: Bool = true) {
    privacy.end()
    reconnection.stop()
    nodeChange = nil
    previousNode = nil
    requiresManualRetry = false
    isNodeDeclined = false
    guard started else {
      start()
      return
    }
    teardownActiveSession(closeRemoteViewer: true)
    claim.openedByUser()
    openStream(bypassBackoff: bypassBackoff)
  }

  func refreshVideoLimit() { binarySession?.refreshVideoLimit() }

  /// This iPhone is on another network, where a picture that is on its way back may come at once.
  func networkChanged() {
    lastRoute = nil
    reconnection.networkChanged()
  }

  /// Lets go of what is held and drops what has not gone out, as when something covers the app.
  func releaseInput() {
    binarySession?.cancelShortcutPresses()
    stopScrollGlide()
    binarySession?.discardInputs()
    inputTask?.cancel()
    inputTask = nil
    inputs.clear()
    pointer.noteModifiers([])
    sendReleases(pointer.release())
    onDiscardTouches?()
    releaseHeldButtons()
    sendReleases(hardwareKeys.releaseAll())
    stickyModifiers.clear()
    releaseLocalCursorControl()
    // A request waits for the one before, so a key that just went up may be among what was dropped.
    guard usingLegacyRpc, mode == .control, let currentViewerId = viewerId else { return }
    let client = client
    Task { try? await client.releaseAll(viewerId: currentViewerId) }
  }

  /// Pauses video and releases P2P / Data Lane sockets when the app goes to the background, then
  /// reconnects automatically with a fresh keyframe upon returning from it.
  func setSceneActive(_ active: Bool, foreground: Bool) {
    if active && self.foreground && !foreground { clipboard.lostFocus() }
    let previous = scene
    let wasForeground = canResume
    let pending = scene.setSceneActive(
      active, foreground: foreground, started: started, unlocked: unlocked, generation: generation,
      canOpen: !requiresManualRetry && !phase.isEnded && !hasRenderedFrame && !pausedByScene
        && viewerId == nil && binarySession == nil && openTask == nil && connectionState.isConnected
        && terms == currentTerms)
    let returning = !wasForeground && canResume
    shortcutSurface.setForeground(canResume)
    if returning { shortcuts.foregrounded() }
    binarySession?.setMediaVisible(canResume)
    sound?.setWindowActive(canResume)
    switch pending {
    case .stream(let bypass): return openStream(bypassBackoff: bypass)
    case .legacy(let route): return openLegacyRpcStream(routeKind: route, generation: generation)
    case nil: break
    }
    if scene.needsKeyframe(after: previous, unlocked: unlocked, display: displaySwitch)
      || (returning && sceneActive && hasRenderedFrame)
    {
      requestKeyframeRecovery(retryAfter: .zero)
    }
    let active = sceneActive
    guard previous.active != active else { return }
    clipboard.setActive(active && !touchLocked)
    guard started else { pausedByScene = !active; return }

    if !active {
      cancelNodeSwitch()
      stopScrollGlide()
      releaseInput()
      firstFrameWatchdog.close()
      recovery.reset()
      gate.lost()
      guard !pausedByScene else { return }
      pausedByScene = true
      reconnection.stop()
      if !phase.isEnded { phase = .paused }

      if let session = binarySession {
        session.send(.videoPause(paused: true))
        generation += 1
        teardownActiveSession(closeRemoteViewer: false)
        if let remote = host.remote {
          Task.detached(priority: .utility) {
            await remote.closeP2pConnections()
          }
        }
      } else if let currentViewerId = viewerId {
        let client = client
        Task {
          _ = try? await client.pause(viewerId: currentViewerId, paused: true)
        }
      }
    } else {
      guard pausedByScene else { return }
      pausedByScene = false
      guard !requiresManualRetry else { return }
      if !usingLegacyRpc {
        if hasRenderedFrame {
          phase = .reconnecting
          showEnding = Self.showEnded
          reconnection.resume()
        } else if connectionState.isConnected, !phase.isEnded {
          openStream(bypassBackoff: true)
        }
        return
      }
      guard let currentViewerId = viewerId else {
        if connectionState.isConnected, !phase.isEnded, openTask == nil { openStream(bypassBackoff: true) }
        return
      }
      resumeLegacyPicture()
      acks.reset()
      let gen = generation
      Task { [weak self] in
        guard let self, self.canResume, self.generation == gen else { return }
        do {
          _ = try await self.client.pause(viewerId: currentViewerId, paused: false)
          guard self.generation == gen, self.viewerId == currentViewerId else { return }
          if self.displaySwitch.needsPicture {
            self.scheduleFirstFrameWatchdog(for: currentViewerId, generation: gen)
          }
        } catch {
          guard self.generation == gen else { return }
          if let hostErr = error as? HostRequestError, hostErr.isOfficialRelayRestricted {
            self.failStream(with: hostErr)
          } else {
            self.openStream(bypassBackoff: true)
          }
        }
      }
    }
  }

  // MARK: - Viewer Controls

  /// Claims exclusive control of the host computer, demoting any other active controller to view-only.
  func takeOver() {
    guard viewerId != nil, !isTakingOver else { return }
    touchLocked = false
    claim.asked(for: .control)
    #if DEBUG
      if RemoteDesktopGallery.isOn {
        mode = .control
        activeController = nil
        return
      }
    #endif
    if let session = binarySession {
      isTakingOver = true
      session.send(.sessionTakeOver)
      Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(600))
        self?.isTakingOver = false
      }
      return
    }
    guard let currentViewerId = viewerId else { return }
    isTakingOver = true
    Task { [weak self] in
      guard let self else { return }
      defer { self.isTakingOver = false }
      do {
        let result = try await self.client.takeOver(viewerId: currentViewerId)
        guard self.viewerId == currentViewerId else { return }
        self.mode = result.mode
        self.activeController = result.activeController
      } catch {
        self.notices.current = Notice(
          code: .unknown,
          rawCode: "takeover_failed",
          message: error.localizedDescription,
          isOwn: true
        )
      }
    }
  }

  /// Toggles read-only touch lock. Locking demotes to `view` mode on the host; unlocking restores `control`.
  func setTouchLocked(_ locked: Bool) {
    guard touchLocked != locked else { return }
    touchLocked = locked
    // Unlocking does not take control from another device.
    claim.asked(for: locked || controlledByAnotherDevice ? .view : .control)
    if locked {
      stopScrollGlide()
      releaseInput()
    }
    let nextMode: RemoteDesktopMode = locked ? .view : .control
    if let session = binarySession {
      session.send(.sessionSetMode(nextMode))
      return
    }
    guard let currentViewerId = viewerId else { return }
    Task { [weak self] in
      guard let self else { return }
      do {
        let result = try await self.client.setMode(viewerId: currentViewerId, mode: nextMode)
        guard self.viewerId == currentViewerId else { return }
        self.mode = result.mode
        self.activeController = result.activeController
      } catch {
        // Keep local touch lock intact even if the remote mode call fails transiently.
      }
    }
  }

  /// Switches the active captured monitor when the host has multiple displays.
  func selectDisplay(_ index: Int, automatic: Bool = false) {
    stopScrollGlide()
    guard let currentViewerId = viewerId, index != activeDisplayIndex else { return }
    let previousDisplayIndex = activeDisplayIndex
    resetDisplayInput()
    beginDisplaySwitch(to: index, automatic: automatic)

    let gen = generation
    let switchGen = displayGeneration
    if let target = displays.first(where: { $0.index == index }), target.width > 0, target.height > 0 {
      pictureSize = CGSize(width: target.width, height: target.height)
    }
    if let session = binarySession {
      session.send(.sessionSelectDisplay(displayIndex: index))
      return
    }
    Task { [weak self] in
      guard let self else { return }
      do {
        let result = try await self.client.selectDisplay(viewerId: currentViewerId, displayIndex: index)
        guard self.generation == gen, self.displaySwitch.acceptsReply(switchGen), self.viewerId == currentViewerId
        else {
          return
        }
        let update = self.displaySwitch.selected(
          result, foreground: self.sceneActive && !self.pausedByScene, atUs: Self.monotonicMicros())
        self.applyDisplaysUpdate(update)
        self.resetCursorForDisplayChange()
      } catch {
        guard self.generation == gen, self.viewerId == currentViewerId, self.displaySwitch.acceptsReply(switchGen)
        else { return }
        self.beginDisplaySwitch(to: previousDisplayIndex)
        if let previous = self.displays.first(where: { $0.index == previousDisplayIndex }),
          previous.width > 0, previous.height > 0
        {
          self.pictureSize = CGSize(width: previous.width, height: previous.height)
        }
        self.notices.current = Notice(
          code: .unknown, rawCode: "display_failed", message: error.localizedDescription, isOwn: true)
        self.requestKeyframeRecovery()
      }
    }
  }

  func setQuality(_ next: RemoteDesktopQuality?) {
    guard let next, started, canResume, !phase.isEnded, qualityChoice?.select(next) == true else { return }
    if let binarySession { return binarySession.send(.sessionSetQuality(next)) }
    sendLegacyQuality(next)
  }

  private func sendLegacyQuality(_ next: RemoteDesktopQuality) {
    guard let viewerId else { return }
    Task { [weak self] in
      guard let self, self.viewerId == viewerId else { return }
      await self.qualityChoice?.send(next, to: self.client, viewerId: viewerId)
    }
  }

  /// Negotiates local cursor overlay rendering (`cursorIncluded == false` on video frames).
  func setLocalCursor(_ enabled: Bool) {
    guard localCursorEnabled != enabled else { return }
    localCursorEnabled = enabled
    RemoteDesktopPointerPreference.store(enabled)
    binarySession?.send(.sessionSetLocalCursor(localCursor: enabled))
  }

  private func prepareSound(_ capabilities: RemoteDesktopCapabilities) {
    if sound == nil, capabilities.names.contains(RemoteDesktopCapabilities.audioListen),
      let access = host.app?.lock.desktopAudio
    {
      let listener = RemoteDesktopAudioListener(
        hostID: host.id, access: access, decoder: RemoteDesktopOpusDecoder(), player: RemoteDesktopAudioOutput())
      listener.setWindowActive(foreground)
      listener.setControls(takesControl)
      listener.onFailure = { [weak self] error in
        self?.showBriefly(
          Notice(code: .unknown, rawCode: error.rawValue, message: RemoteDesktopText.string(error.message), isOwn: true)
        )
      }
      listener.onMuteNotice = { [weak self] notice in
        self?.showBriefly(
          Notice(
            code: .unknown, rawCode: notice.rawValue, message: RemoteDesktopText.string(notice.message), isOwn: true))
      }
      MediaAudioSessionCoordinator.shared.registerDesktop(listener, owner: soundOwner)
      sound = listener
    }
    sound?.update(session: binarySession)
  }

  private func stopSound() {
    guard let sound else { return }
    sound.update(session: nil)
    MediaAudioSessionCoordinator.shared.unregisterDesktop(soundOwner)
    self.sound = nil
  }

  func togglePrivacy() {
    guard let session = binarySession, !session.isClosed, let on = privacy.press() else { return }
    privacyTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(5))
      guard !Task.isCancelled else { return }
      self?.privacy.timeout()
    }
    session.send(.sessionSetPrivacy(on: on))
  }

  var canDismissNotice: Bool { notice.map { displaySwitch.canDismissNotice($0.code) } ?? false }

  func dismissNotice(_ id: UUID) {
    guard canDismissNotice else { return }
    notices.dismiss(id)
  }

  private func sayTextIsTooLong() {
    notices.current = Notice(
      code: .unknown, rawCode: "clipboard_long",
      message: String(localized: "The text you copied is too long to carry over. The limit is a million characters."),
      isOwn: true)
  }

  private func clipboardNotice(_ update: RemoteDesktopViewerClipboard.Notice?) {
    switch update {
    case .progress(let percent): imageProgress = percent
    case .long: sayTextIsTooLong()
    case .stored:
      showBriefly(
        Notice(
          code: .unknown, rawCode: "clipboard_stored",
          message: RemoteDesktopText.string("The image is on the other computer’s clipboard."), isOwn: true))
    case .large:
      showBriefly(
        Notice(
          code: .unknown, rawCode: "clipboard_large",
          message: RemoteDesktopText.string("This image is too large to transfer."), isOwn: true))
    case nil: imageProgress = nil
    }
  }

  func cancelImageTransfer() { clipboard.cancel() }
  func delayedClick() { clipboard.delayedClick() }
  func missedClick() { clipboard.missedClick() }

  private func settleClicks() {
    settleTap()
    if leftKey.hasPendingClick { perform(leftKey.settleClick()) }
  }

  private func pasteFromHere(_ primary: RemoteDesktopModifier) {
    clipboard.paste(
      primary: primary,
      settle: {
        settleClicks()
        flushPendingBinaryInputs()
      },
      send: { if canControl { enqueueInput($0) } })
  }

  /// Shows what the host says, or takes away what is over.
  private func take(_ code: RemoteDesktopNoticeCode, _ rawCode: String, _ message: String, afterSeq: Int?) {
    switch code.effect(on: notices.current?.code, message: message) {
    case .show: notices.current = Notice(code: code, rawCode: rawCode, message: message, afterSeq: afterSeq)
    case .showBriefly:
      if notice?.isOwn == true { return }
      showBriefly(Notice(code: code, rawCode: rawCode, message: message))
    case .clear: notices.current = nil
    case .keep: break
    }
  }

  private func showBriefly(_ brief: Notice) {
    notices.brief = brief
    briefNoticeTask?.cancel()
    briefNoticeTask = Task { [weak self] in
      try? await Task.sleep(for: RemoteDesktopNoticeCode.unknownStays)
      if !Task.isCancelled { self?.notices.dismiss(brief.id) }
    }
  }

  // MARK: - Input Injection

  /// Marks the start of a continuous trackpad drag gesture so delayed host cursor echoes do not
  /// pull the virtual cursor backwards mid-drag.
  func beginTrackpadInteraction() {
    guard canControl else { return }
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursorSync.beginInteraction()
  }

  /// Marks the end of a continuous trackpad drag gesture and immediately flushes any pending
  /// coalesced pointer move so the final resting coordinate reaches the host without delay.
  func endTrackpadInteraction() {
    guard cursorSync.isInteracting else { return }
    cursorSync.endInteraction(at: Self.monotonicSeconds())
    flushPendingBinaryInputs()
  }

  /// Advances the normalized virtual trackpad cursor using smooth nonlinear acceleration scaled
  /// inversely with `zoomScale` and transmits an authoritative absolute `.mouseMove(x:y:)` so the
  /// host pointer stays aligned with the local cursor overlay without cumulative relative drift.
  func sendTrackpadMove(dx: Double, dy: Double, dt: Double, zoomScale: Double = 1.0, sensitivity: Double = 1.0) {
    stopScrollGlide()
    guard canControl else { return }
    settleLeftKey()
    let logical = activeDisplayLogicalSize
    guard
      let target = cursorSync.applyTrackpadDelta(
        dx: dx,
        dy: dy,
        dt: dt,
        logicalWidth: logical.width,
        logicalHeight: logical.height,
        zoomScale: zoomScale,
        sensitivity: sensitivity,
        at: Self.monotonicSeconds()
      )
    else { return }
    pointer.fingerMoved()
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursor = cursorSync.cursor
    enqueueInput(.mouseMove(x: target.x, y: target.y))
  }

  /// Dispatches a mouse button action at the current virtual trackpad cursor coordinates so clicks
  /// and drags always land at the exact hotspot shown on screen.
  func sendTrackpadMouseButton(
    _ button: RemoteDesktopInputEvent.MouseButton,
    action: RemoteDesktopInputEvent.MouseAction,
    order: RemoteDesktopMouseButtons.Order = .first
  ) {
    sendMouseButton(
      button,
      action: action,
      x: cursor.x,
      y: cursor.y,
      order: order
    )
  }

  /// Dispatches a two-finger scroll wheel event anchored at the current virtual trackpad cursor.
  func sendTrackpadWheel(deltaX: Double, deltaY: Double) {
    guard canControl else { return }
    guard deltaX != 0 || deltaY != 0 else { return }
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursorSync.recordLocalAction(at: Self.monotonicSeconds())
    sendWheel(deltaX: deltaX, deltaY: deltaY, x: cursor.x, y: cursor.y)
  }

  func leavePointer(hoverEnded: Bool) {
    if hoverEnded { pointer.endHover() } else { pointer.fingerMoved() }
  }

  /// Keep releases behind the presses in the legacy request queue. Session teardown releases directly.
  func releasePointer() {
    for event in pointer.release() { enqueueInput(event) }
  }

  private func finishFingerInput() {
    if leftKey.deadline != nil || !pressedKeys.isEmpty {
      perform(leftKey.handOff())
      for button in pressedKeys { releaseMouseKey(button) }
    }
    onHandOff?()
  }

  func sendPointer(
    _ action: RemoteDesktopHardwarePointer.Action, at point: RemoteDesktopViewport.Point,
    flags: UIKeyModifierFlags, in context: RemoteDesktopHardwarePointer.Context, panning: Bool = false
  ) {
    guard pointerLive, canControl, hasRenderedFrame, !isSwitchingDisplay, context.region != nil else {
      releasePointer()
      return
    }
    let sample = pointer.prepare(action, at: point, in: context)
    if sample.takesOver && !panning { finishFingerInput() }
    var keys: [RemoteDesktopModifier] = []
    if flags.contains(.command) { keys.append(.meta) }
    if flags.contains(.control) { keys.append(.ctrl) }
    if flags.contains(.alternate) { keys.append(.alt) }
    if flags.contains(.shift) { keys.append(.shift) }
    let events = pointer.handle(sample, modifiers: panning ? nil : keys, sticky: &stickyModifiers)
    guard !events.isEmpty else { return }
    if pointer.location != nil, let target = sample.target {
      positionPointer(at: target)
    }
    for event in events { enqueueInput(event) }
  }

  func layoutPointer(in context: RemoteDesktopHardwarePointer.Context) {
    if let target = pointer.relayout(in: context), cursor.x != target.x || cursor.y != target.y {
      positionPointer(at: target)
    }
  }

  private func positionPointer(at target: RemoteDesktopViewport.Point) {
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursorSync.applyDirectPosition(x: target.x, y: target.y, at: Self.monotonicSeconds())
    cursor = cursorSync.cursor
  }

  /// Moves the host pointer to normalized `[0, 1]` coordinates (used by Direct Touch mode).
  func sendDirectMove(x: Double, y: Double) {
    stopScrollGlide()
    guard canControl else { return }
    settleLeftKey()
    let target = cursorSync.applyDirectPosition(x: x, y: y, at: Self.monotonicSeconds())
    pointer.fingerMoved()
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursor = cursorSync.cursor
    enqueueInput(.mouseMove(x: target.x, y: target.y))
  }

  /// Sends a mouse button action, automatically applying and consuming armed sticky modifiers on
  /// press/click actions. `order` says what it is to the click before it, for a computer that counts.
  func sendMouseButton(
    _ button: RemoteDesktopInputEvent.MouseButton,
    action: RemoteDesktopInputEvent.MouseAction,
    x: Double? = nil,
    y: Double? = nil,
    order: RemoteDesktopMouseButtons.Order = .first
  ) {
    stopScrollGlide()
    settleLeftKey()
    let point: RemoteDesktopViewport.Point? = if let x, let y { .init(x: x, y: y) } else { nil }
    postMouseButton(button, action: action, at: point, order: order)
  }

  private func postMouseButton(
    _ button: RemoteDesktopInputEvent.MouseButton, action: RemoteDesktopInputEvent.MouseAction,
    at point: RemoteDesktopViewport.Point?, order: RemoteDesktopMouseButtons.Order, onKey: Bool = false
  ) {
    guard
      let event = pointer.fingerButton(
        button, action, at: point, order: order, onKey: onKey, modifiers: &stickyModifiers, canControl: canControl)
    else { return }
    if button == .left && action == .click { clipboard.settlingClick() }
    let now = Self.monotonicSeconds()
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    if case .mouseButton(_, _, let x?, let y?, _, _) = event {
      cursorSync.applyDirectPosition(x: x, y: y, at: now)
      cursor = cursorSync.cursor
    } else {
      cursorSync.recordLocalAction(at: now)
    }
    enqueueInput(event)
  }

  /// Sends a two-finger scroll wheel delta.
  func sendWheel(deltaX: Double, deltaY: Double, x: Double? = nil, y: Double? = nil) {
    guard canControl else { return }
    guard deltaX != 0 || deltaY != 0 else { return }
    settleLeftKey()
    pointer.fingerMoved()
    enqueueInput(.wheel(deltaX: deltaX, deltaY: deltaY, x: x, y: y))
  }

  /// A completed click must not consume a modifier tapped later.
  func tapModifier(_ modifier: RemoteDesktopModifier) {
    guard canControl else { return }
    stopScrollGlide()
    settleClicks()
    stickyModifiers.tap(modifier, at: ProcessInfo.processInfo.systemUptime)
  }

  /// Sends a W3C `KeyboardEvent.code` key action, merging active sticky modifiers.
  func sendKey(
    code: String,
    action: RemoteDesktopInputEvent.KeyAction = .press,
    extraModifiers: [RemoteDesktopModifier] = [],
    applyStickyModifiers: Bool = true
  ) {
    stopScrollGlide()
    guard canControl || (action == .up && viewerId != nil && mode == .control) else { return }
    settleClicks()
    var merged = extraModifiers
    if applyStickyModifiers, action == .press || action == .down {
      for mod in stickyModifiers.consumeForInput() where !merged.contains(mod) {
        merged.append(mod)
      }
    }
    enqueueInput(.key(code: code, action: action, modifiers: merged))
  }

  /// Returns false for keys that belong to the text field.
  func forwardKeyboardKey(
    usage: Int, action: RemoteDesktopInputEvent.KeyAction, special: String?, letterOrDigit: String?,
    modifiers: [RemoteDesktopModifier], composing: Bool
  ) -> Bool {
    pointer.noteModifiers(modifiers)
    return hardwareKeys.forwardKeyboardKey(
      usage: usage, action: action, special: special, letterOrDigit: letterOrDigit, modifiers: modifiers,
      composing: composing, canControl: canControl, hostIsMacOS: hostIsMacOS,
      clipboard: clipboard, settle: settleClicks, sticky: { self.stickyModifiers.activeModifiers },
      paste: {
        _ = self.stickyModifiers.consumeForInput()
        self.sendMacro(.paste)
      },
      sendKey: { self.sendKey(code: $0, action: $1, extraModifiers: $2) })
  }

  func prepareForKeyboard() {
    settleClicks()
    releaseKeyboardKeys()
    pointer.keyboardOpened()
  }

  func releaseKeyboardKeys(cancelled: Set<Int> = []) {
    let releases = hardwareKeys.releaseAll(keepingV: true, cancelled: cancelled)
    if let session = binarySession {
      session.releaseKeyboardKeys(releases)
    } else {
      for event in inputs.releaseKeyboardKeys(releases) { enqueueInput(event) }
    }
  }

  /// Sends atomic Unicode text (e.g. multi-character IME sentences or dictation) via `.text`.
  func sendText(_ text: String) {
    stopScrollGlide()
    guard canControl, !text.isEmpty else { return }
    settleTap()
    settleLeftKey()
    if stickyModifiers.hasActiveModifiers, text.count == 1, let code = Self.keyCode(forSingleCharacter: text) {
      let mods = stickyModifiers.consumeForInput()
      enqueueInput(.key(code: code, action: .press, modifiers: mods))
      return
    }
    sendLiteralText(text)
  }

  /// Dictation is always text, even with a sticky shortcut modifier.
  func sendLiteralText(_ text: String) {
    stopScrollGlide()
    guard canControl, !text.isEmpty else { return }
    settleTap()
    settleLeftKey()
    let pieces = MobileDeviceFlow.textPieces(text)
    if pieces.isEmpty {
      enqueueInput(.text(text))
    } else {
      for piece in pieces {
        enqueueInput(.text(piece))
      }
    }
  }

  /// The paste preset first offers the phone's clipboard. Other shortcuts send their chord directly,
  /// tagging Mac Ctrl shortcuts with `literal: true` when the computer supports `input.literal`.
  @discardableResult
  func sendShortcut(_ item: RemoteDesktopShortcut) -> Bool {
    let available = shortcuts.handItems.contains(item) || shortcuts.panelItems.contains(item)
    guard available, canSendShortcut(item) else { return false }
    prepareShortcut()
    return shortcutInput.send(item, isMac: hostIsMacOS, paste: { clipboard.paste() }, legacy: enqueueInput)
  }

  private func prepareShortcut() {
    stopScrollGlide()
    settleTap()
    settleLeftKey()
    flushPendingBinaryInputs()
  }

  /// Sends a shortcut as the computer's own system has it.
  func sendMacro(_ macro: RemoteDesktopMacro) {
    stopScrollGlide()
    guard canControl else { return }
    let primary: RemoteDesktopModifier = hostIsMacOS ? .meta : .ctrl
    switch macro {
    case .copy:
      sendKey(code: "KeyC", action: .press, extraModifiers: [primary], applyStickyModifiers: false)
    case .paste:
      pasteFromHere(primary)
    case .undo:
      sendKey(code: "KeyZ", action: .press, extraModifiers: [primary], applyStickyModifiers: false)
    case .switchApp:
      let switcher: RemoteDesktopModifier = hostIsMacOS ? .meta : .alt
      sendKey(code: "Tab", action: .press, extraModifiers: [switcher], applyStickyModifiers: false)
    case .allWindows:
      let code = hostIsMacOS ? "ArrowUp" : "Tab"
      sendKey(code: code, action: .press, extraModifiers: [hostIsMacOS ? .ctrl : .meta], applyStickyModifiers: false)
    case .desktop:
      let code = hostIsMacOS ? "F11" : "KeyD"
      sendKey(code: code, action: .press, extraModifiers: hostIsMacOS ? [] : [.meta], applyStickyModifiers: false)
    }
  }

  // MARK: - On-Screen Mouse Buttons

  /// Whether a finger is on an on-screen mouse button, so another one on the picture drags.
  var holdsMouseKey: Bool { !pressedKeys.isEmpty }

  /// A finger went down on an on-screen mouse button, which acts where the pointer is.
  func pressMouseKey(_ button: RemoteDesktopInputEvent.MouseButton) {
    stopScrollGlide()
    guard canControl, !pressedKeys.contains(button) else { return }
    settleTap()
    guard pressedKeys.insert(button).inserted else { return }
    guard button == .left else {
      sendTrackpadMouseButton(button, action: .down)
      return
    }
    let way: RemoteDesktopLeftKey.Way = countsClicks ? .counted : hostIsMacOS ? .paired : .plain
    perform(leftKey.down(way, at: Self.monotonicSeconds()))
  }

  func releaseMouseKey(_ button: RemoteDesktopInputEvent.MouseButton) {
    guard pressedKeys.remove(button) != nil else { return }
    guard button == .left else {
      sendTrackpadMouseButton(button, action: .up)
      return
    }
    let actions = leftKey.up(at: Self.monotonicSeconds())
    if leftKey.hasPendingClick {
      leftTapPosition = .init(x: cursor.x, y: cursor.y)
      delayedClick()
    }
    perform(actions)
  }

  /// Does what the on-screen left button comes down to.
  private func perform(_ actions: [RemoteDesktopLeftKey.Action]) {
    for action in actions {
      switch action {
      case .click: sendLeftKey(.click, at: leftTapPosition)
      case .doubleClick: sendLeftKey(.doubleClick)
      case .press: sendLeftKey(.down)
      case .nextPress: sendLeftKey(.down, order: .next)
      case .release: sendLeftKey(.up)
      }
    }
    leftKeyTask?.cancel()
    leftKeyTask = nil
    guard let deadline = leftKey.deadline else {
      leftTapPosition = nil
      return
    }
    let delay = Duration.seconds(max(0, deadline - Self.monotonicSeconds()))
    leftKeyTask = Task { [weak self] in
      try? await Task.sleep(for: delay)
      guard !Task.isCancelled else { return }
      self?.settleLeftKey()
    }
  }

  private func sendLeftKey(
    _ action: RemoteDesktopInputEvent.MouseAction, order: RemoteDesktopMouseButtons.Order = .first,
    at point: RemoteDesktopViewport.Point? = nil
  ) {
    postMouseButton(.left, action: action, at: point ?? .init(x: cursor.x, y: cursor.y), order: order, onKey: true)
  }

  /// Time is up, or something else is about to be sent, so what the left button did so far goes out.
  private func settleLeftKey() {
    perform(leftKey.settle())
  }

  private func forgetHeldButtons() {
    pointer.fingers.forget()
    pressedKeys.removeAll()
    leftKey = RemoteDesktopLeftKey()
    leftTapPosition = nil
    leftKeyTask?.cancel()
    leftKeyTask = nil
  }

  /// Lets go of what is still held on the computer (e.g. on backgrounding or touch cancel).
  func releaseHeldButtons() {
    let events = pointer.fingers.releaseAll(at: .init(x: cursor.x, y: cursor.y))
    forgetHeldButtons()
    sendReleases(events)
  }

  /// Send on the current viewer even if its input queue is about to be torn down.
  private func sendReleases(_ events: [RemoteDesktopInputEvent]) {
    guard mode == .control, !events.isEmpty else { return }
    if let session = binarySession {
      flushPendingBinaryInputs()
      for event in events { session.send(.input(event)) }
      return
    }
    guard let currentViewerId = viewerId else { return }
    let client = client
    Task {
      for event in events { try? await client.input(viewerId: currentViewerId, event: event) }
    }
  }

  // MARK: - Internal Open & Binary Data Lane Session

  /// Whether the active control lane runs over a relay tier blocked for Remote Desktop
  /// (Community Sponsored Pool or primary fallback main relay). Paid Official Relay (Pro) and
  /// self-hosted relays are permitted.
  private var isControlLaneOnBlockedRdRelay: Bool {
    host.isOnBlockedRdRelay
  }

  var availableNodes: [RDNode] {
    guard let account = host.app?.account, account.desktopNode(for: host) != nil else { return [] }
    return account.desktopNodes
  }

  func selectNode(_ selected: RDNode?) {
    guard phase == .live, let app = host.app, let target = selected ?? availableNodes.first,
      availableNodes.contains(where: { $0.sameRoute(as: target) })
    else { return }
    let choice = selected.map { RelayPreference.official(id: $0.id) } ?? .automatic
    guard let currentNode, !currentNode.sameRoute(as: target) else {
      app.setPreferredRelay(choice)
      if routeKind == .lanDirect || routeKind == .direct || routeKind == .p2p {
        notices.current = Notice(
          code: .unknown, rawCode: "direct",
          message: RemoteDesktopText.string("Connected directly. No node is needed."), isOwn: true)
      }
      return
    }
    switchNode(to: target, preference: choice)
  }

  func returnToPreviousNode() {
    guard phase.isEnded, let previousNode else { return }
    switchNode(to: previousNode, preference: nil)
  }

  /// Keep watching the old route until the user agrees. Only a picture commits the new preference.
  private func switchNode(to target: RDNode, preference: RelayPreference?) {
    guard nodeSwitchTask == nil, nodeChange == nil, started, sceneActive, !isAskingHost else { return }
    if notices.current?.isReturnFailure == true { notices.current = nil }
    guard terms == currentTerms, let app = host.app, let remote = host.remote,
      availableNodes.contains(where: { $0.sameRoute(as: target) }),
      phase.isEnded || binarySession != nil,
      let request = RDNodeSwitch(via: remote, from: binarySession)
    else { return switchFailed() }
    let gen = generation
    let change = NodeChange(
      target: target, previous: currentNode, preference: preference, original: app.account.preferredRelay)
    nodeSwitchTask = Task {
      defer { nodeSwitchTask = nil }
      guard await approveNode(target, generation: gen, switching: request),
        !Task.isCancelled, request.isCurrent, generation == gen, started, sceneActive, terms == currentTerms
      else { return }
      guard availableNodes.contains(where: { $0.sameRoute(as: target) }) else { return switchFailed() }
      nodeChange = change
      previousNode = nil
      requiresManualRetry = false
      isNodeDeclined = false
      reconnection.stop()
      openStream(bypassBackoff: true)
    }
  }

  private func cancelNodeSwitch() {
    guard let nodeSwitchTask else { return }
    nodeSwitchTask.cancel()
    resolveNodeApproval(false)
  }

  private func switchFailed(timedOut: Bool = false) {
    notices.current = Notice(
      code: .unknown, rawCode: timedOut ? "approval_timeout" : "node_unavailable",
      message: timedOut
        ? RemoteDesktopText.string("Relay node approval timed out")
        : RemoteDesktopText.string("Couldn’t switch nodes."),
      isOwn: true, isReturnFailure: phase.isEnded)
  }

  /// Store just the last consent, bound to this sign-in, signed node and policy generation.
  private func approveNode(_ node: RDNode, generation gen: Int, switching: RDNodeSwitch? = nil) async -> Bool {
    guard generation == gen, started, sceneActive, !Task.isCancelled,
      let account = host.app?.account, let id = account.signedInId.value,
      account.relayOn, !account.officialNodesOnly
    else { return false }
    return await approveSponsoredNode(node, account: account, id: id, switching: switching) {
      guard let switching else { return await askAboutNode(node, generation: gen) }
      let ask: @concurrent @Sendable (RDNode) async -> Bool = { [weak self] node in
        await self?.askAboutNode(node, generation: gen) ?? false
      }
      guard let consent = try? await switching.awaitApproval(node, approve: ask),
        !Task.isCancelled, switching.isCurrent, generation == gen, started, sceneActive, !isAskingHost
      else { return false }
      if case .timedOut = consent {
        switchFailed(timedOut: true)
        return false
      }
      guard case .answered(true) = consent else { return false }
      guard terms == currentTerms, availableNodes.contains(where: { $0.sameRoute(as: node) }) else {
        switchFailed()
        return false
      }
      return true
    }
  }

  private func askAboutNode(_ node: RDNode, generation gen: Int) async -> Bool {
    let id = UUID()
    let accepted = await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
        guard !Task.isCancelled, generation == gen, started, sceneActive, nodeApproval == nil else {
          continuation.resume(returning: false)
          return
        }
        nodeApproval = continuation
        nodePrompt = NodePrompt(id: id, name: node.name)
      }
    } onCancel: {
      Task { @MainActor [weak self] in
        guard let self, self.nodePrompt?.id == id else { return }
        self.resolveNodeApproval(false)
      }
    }
    return accepted && generation == gen && started && sceneActive
  }

  /// Whether the user agreed to `node` before.
  private func isNodeApproved(_ node: RDNode) -> Bool {
    guard let account = host.app?.account, let id = account.signedInId.value else { return false }
    return isSponsoredNodeApproved(node, account: account, id: id)
  }

  /// A dismissal or tap belongs to just the prompt that presented the buttons.
  func answerNodePrompt(_ prompt: NodePrompt, accepted: Bool) {
    guard nodePrompt?.id == prompt.id else { return }
    if !accepted, nodeSwitchTask == nil { isNodeDeclined = true }
    resolveNodeApproval(accepted)
  }

  private func resolveNodeApproval(_ accepted: Bool) {
    let continuation = nodeApproval
    nodeApproval = nil
    nodePrompt = nil
    continuation?.resume(returning: accepted)
  }

  /// While one that went is on its way back, what the user has of it stays as it is.
  private func openStream(bypassBackoff: Bool) {
    guard started,
      scene.open(
        .stream(bypassBackoff: bypassBackoff), generation: generation, unlocked: unlocked,
        legacyDisplay: usingLegacyRpc ? displaySwitch : nil)
    else { return }
    generation += 1
    let gen = generation
    teardownActiveSession(closeRemoteViewer: true)

    if !reconnection.isActive, nodeChange == nil {
      terms = currentTerms
      toldNotices.removeAll()
      hasRenderedFrame = false
      usingJpegFallback = false
      fallbackImage = nil
      notices = .init()
      displaySwitch.forgetPermission()
      agentOperator = nil
      resetCursorForDisplayChange()
    }
    phase = openingPhase
    repeatedNotices = toldNotices
    clearNumbers()

    let desiredMode = claim.mode
    let desiredDisplay = displaySwitch.preferred(in: host.currentDesktopDisplays)

    // Prefer the binary Data Lane (`rd/control` + `rd/video`) with strict `.noCommunity` QoS policy.
    if let remote = host.remote {
      usingLegacyRpc = false
      let params = RemoteDesktopBinaryOpenParams(
        mode: desiredMode,
        takeOver: false,
        replaces: claim.replaces,
        quality: quality,
        codec: .h264,
        displayIndex: desiredDisplay,
        mapPrimaryModifier: false,
        localCursor: localCursorEnabled,
        clipboard: true,
        bypassP2pBackoff: bypassBackoff
      )
      let approveNode: @concurrent @Sendable (RDNode) async -> Bool = { [weak self] node in
        await self?.approveNode(node, generation: gen) ?? false
      }
      let route = nodeChange.map { RemoteDesktopBinarySession.Route.switching(to: $0.target) } ?? lastRoute
      let unmetered: RemoteDesktopBinarySession.NetworkCost = { (false, false) }
      let session = RemoteDesktopBinarySession.open(
        via: remote, params: params, after: route,
        approveNode: isNodeDeclined ? nil : approveNode,
        isNodeApproved: { [weak self] in await self?.isNodeApproved($0) ?? false },
        networkCost: host.app?.desktopVideoNetwork ?? unmetered)
      binarySession = session
      session.setMediaVisible(canResume)
      clipboard.bind(session)

      binaryTask = Task { [weak self] in
        for await inbound in session.events {
          guard let self, self.generation == gen else { return }
          self.handleBinaryInbound(inbound, generation: gen)
        }
      }
      return
    }

    // Without a `RemoteChannel` (e.g. mock/preview channel), never allow community/main relays.
    if isControlLaneOnBlockedRdRelay {
      failStream(with: ClientDataLane.officialRelayRestrictedError(p2pReason: .unsupported))
      return
    }
    openLegacyRpcStream(routeKind: .direct, generation: gen)
  }

  private var openingPhase: Phase { hasRenderedFrame ? .reconnecting : .connecting }

  private var currentTerms: Terms {
    let account = host.app?.account
    return Terms(
      account: account?.signedInId.value, relayOn: account?.relayOn, officialNodesOnly: account?.officialNodesOnly)
  }

  private func handleBinaryInbound(_ inbound: RemoteDesktopBinaryInbound, generation gen: Int) {
    guard self.generation == gen else {
      if case .mediaVideo(let job) = inbound { job.finish() }
      return
    }
    shortcuts.receive(inbound)
    if let binarySession { clipboard.receive(inbound, from: binarySession) }
    switch inbound {
    case .phase(let nextPhase, let route):
      if nextPhase == .live { sound?.update(session: binarySession) }
      if let route {
        routeKind = route
        currentNode = route == .rdRelay ? binarySession?.route?.node : nil
      }
      if !hasRenderedFrame { phase = nextPhase == .p2p ? .connectingP2p : .connecting }

    case .control(let control):
      applyBinaryControl(control, generation: gen)

    case .mediaRoute(let route):
      mediaRoute = route
      ackScheduler.reset()

    case .video(let packet):
      receiveBinaryVideo(packet, generation: gen)

    case .mediaVideo(let job):
      guard let packet = job.packet, packet.kind != .jpeg else { return job.finish() }
      receiveBinaryVideo(packet, generation: gen, mediaJob: job)

    case .mediaOverflow:
      gate.lost()
      decoder.reset()
      requestKeyframeRecovery()

    case .videoEnded:
      sound?.update(session: binarySession)

    case .fallbackRpc(let route):
      // Strict defense-in-depth: NEVER fall back to legacy RPC over community or main relays.
      guard !isControlLaneOnBlockedRdRelay, route != .relay, route != .rdRelay else {
        failStream(with: ClientDataLane.officialRelayRestrictedError(p2pReason: .unsupported))
        return
      }
      closeBinarySession()
      binaryTask?.cancel()
      binaryTask = nil
      openLegacyRpcStream(routeKind: route, generation: gen)

    case .asking:
      releasePointer()
      sound?.update(session: nil)
      privacyTask?.cancel()
      privacy.reconnecting()
      isAskingHost = true
      cancelNodeSwitch()

    case .error(let error):
      failStream(with: error)

    case .closed(let reason, let transportDropped, let closedRoute):
      let finalReason = reason ?? .unknown
      end(.init(reason: reason, transportDropped: transportDropped, routeKind: closedRoute)) {
        $0.phase = .closed(finalReason, finalReason.rawValue)
      }
    }
  }

  private func applyBinaryControl(_ control: RemoteDesktopHostToViewerControl, generation gen: Int) {
    switch control {
    case .sessionReady(
      let readyViewerId,
      let readyMode,
      _,
      _,
      let readyCodec,
      let readyHardware,
      let readyWidth,
      let readyHeight,
      let controller,
      let operatorInfo,
      _,
      let capabilities
    ):
      let update = displaySwitch.receive(
        control, foreground: sceneActive && !pausedByScene, earlyIndices: gate.earlyIndices,
        atUs: Self.monotonicMicros(),
        legacyVideo: binarySession?.legacyVideo == true, onViewerReplacement: resetPictureRequests)
      if mode == .control && readyMode == .view && !update.releaseInput { releaseInput() }
      applyDisplaysUpdate(update, readyViewer: readyViewerId)
      if let readyMode { mode = readyMode }
      codec = readyCodec
      hardwareEncoded = readyHardware
      activeController = controller
      agentOperator = operatorInfo
      cursorImages.ready(readyViewerId, capabilities: capabilities)
      countsClicks = capabilities.countsClicks
      supportsLiteralInput = capabilities.supportsLiteralInput
      privacyTask?.cancel()
      privacy.ready(capabilities)
      prepareSound(capabilities)
      if readyWidth > 0, readyHeight > 0 {
        pictureSize = CGSize(width: readyWidth, height: readyHeight)
      }
      ownViewerIds.formUnion(binarySession?.viewerIds ?? [readyViewerId])
      isReplacing = binarySession?.isReplacing(readyViewerId) ?? false
      // Its last viewer had control, which this one goes on with.
      if let readyMode,
        claim.granted(readyMode, controller: controller, own: ownViewerIds, isReplacing: isReplacing)
      {
        binarySession?.send(.sessionTakeOver)
      }
      startPingLoop(generation: gen)
      if !sceneActive {
        pausedByScene = true
        phase = .paused
        binarySession?.send(.videoPause(paused: true))
      }

    case .displaysChanged:
      let update = displaySwitch.receive(
        control, foreground: sceneActive && !pausedByScene, earlyIndices: gate.earlyIndices,
        atUs: Self.monotonicMicros(),
        legacyVideo: binarySession?.legacyVideo == true)
      applyDisplaysUpdate(update)

    case .audioMute(let status):
      sound?.receive(status)

    case .cursorImage(let image):
      cursorImages.add(image)

    case .cursorState(let nextCursor):
      handleHostCursorState(nextCursor)

    case .modeChanged(_, let nextMode, let controller):
      if mode == .control && nextMode == .view { releaseInput() }
      mode = nextMode
      activeController = controller
      claim.granted(nextMode, controller: controller, own: ownViewerIds, isReplacing: isReplacing)
      isTakingOver = false
      if nextMode == .control { touchLocked = false }

    case .privacyChanged(let state, let removable):
      privacyTask?.cancel()
      privacy.changed(state, removable: removable)

    case .notice(let code, let rawCode, let message, let afterSeq):
      let update = displaySwitch.receive(
        control, foreground: sceneActive && !pausedByScene, atUs: Self.monotonicMicros())
      applyDisplayNotice(update)
      switch code.effect(on: notices.current?.code, message: message) {
      case .clear:
        take(code, rawCode, message, afterSeq: afterSeq)
      case .show, .showBriefly:
        toldNotices.insert(rawCode)
        if !code.isRepeat(rawCode, of: &repeatedNotices) {
          take(code, rawCode, message, afterSeq: afterSeq)
        }
      case .keep:
        break
      }

    case .sessionStats(let stats):
      sessionStats = stats
      hardwareEncoded = stats.hardware

    case .sessionClosed(_, let reason, let rawReason):
      end(.init(reason)) { $0.phase = .closed(reason, rawReason) }

    case .sessionPong(let id, _, _):
      latency.answered(id, atMs: Self.monotonicMillis())

    case .clipboard, .clipboardImage:
      break  // Handled together by the viewer clipboard before dispatch.

    case .clipboardLong:
      sayTextIsTooLong()

    case .unknown:
      break
    }
  }

  private func receiveBinaryVideo(
    _ packet: RemoteDesktopVideoPacket, generation gen: Int, mediaJob: RDMediaDecodeJob? = nil
  ) {
    let now = ContinuousClock.now
    let recvAtUs = Self.monotonicMicros(at: now)
    let wireBytes = packet.wireByteCount

    // Record local rolling FPS, bitrate, and IDR/min telemetry.
    recordPacketMetrics(kind: packet.kind, wireBytes: wireBytes, at: now)

    if mediaJob == nil, mediaRoute == nil, let session = binarySession,
      packet.kind != .config || !session.acknowledgesConfiguration
    {
      let queueDepth = decoder.pendingDecodeCount + pendingJpegDecodes
      let immediateAcks = ackScheduler.onPacketReceived(
        seq: Int(packet.seq), recvAtUs: recvAtUs, bytes: wireBytes, decoderQueueDepth: queueDepth)
      for ack in immediateAcks {
        session.send(.videoAck(seq: ack.seq, recvAtUs: ack.recvAtUs, bytes: ack.bytes))
      }
    }

    let frame = packet.asFrame(viewerId: viewerId ?? "")
    receiveFrame(
      frame, generation: gen, binaryMode: true, atUs: recvAtUs, surface: shortcutSurface.ticket, mediaJob: mediaJob)
  }

  /// Ends the stream. One whose connection went is opened again; `show` has the user see how it
  /// ended once nothing brings it back.
  private func end(
    _ ending: RemoteDesktopReconnect.Ending, closeRemoteViewer: Bool = false,
    show: @escaping @MainActor (RemoteDesktopStream) -> Void
  ) {
    shortcuts.editor = nil
    generation += 1
    teardownActiveSession(closeRemoteViewer: closeRemoteViewer)
    clearNumbers()
    if let change = nodeChange {
      nodeChange = nil
      previousNode = change.previous
      requiresManualRetry = true
      reconnection.stop()
      privacy.end()
      show(self)
      return
    }
    guard started, sceneActive, reconnection.ended(ending) else {
      privacy.end()
      if hasRenderedFrame || ending == .over { requiresManualRetry = true }
      show(self)
      return
    }
    showEnding = show
    phase = openingPhase
  }

  private func readiness() async -> RemoteChannel.Readiness { await host.remote?.checkedReadiness() ?? .over }

  private func giveUp() {
    shortcuts.editor = nil
    privacy.end()
    requiresManualRetry = true
    showEnding(self)
  }

  private static func showEnded(_ stream: RemoteDesktopStream) {
    stream.phase = .closed(.unknown, RemoteDesktopCloseReason.unknown.rawValue)
  }

  /// Sends a heartbeat every two seconds, and looks once in between at those that are still out.
  private func startPingLoop(generation gen: Int) {
    pingTask?.cancel()
    pingTask = Task { [weak self] in
      var isTurn = true
      while !Task.isCancelled {
        guard let self, self.generation == gen, let session = self.binarySession, !session.isClosed else { return }
        let now = Self.monotonicMillis()
        if isTurn {
          let id = self.nextPingId
          self.nextPingId += 1
          self.latency.sent(id, atMs: now)
          session.send(.sessionPing(id: id, sentAtMs: now))
        } else {
          self.latency.look(atMs: now)
        }
        isTurn.toggle()
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }

  /// Expires stale `session.stats` RTT on legacy RPC streams once no stats arrive.
  private func startLegacyStatsWatchdog(generation gen: Int) {
    pingTask?.cancel()
    pingTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        guard let self, self.generation == gen, self.usingLegacyRpc, self.viewerId != nil else { return }
        if !self.pausedByScene {
          self.latency.look(atMs: Self.monotonicMillis())
        }
      }
    }
  }

  // MARK: - Legacy RPC Fallback (Non-Official Routes Only)

  private func openLegacyRpcStream(routeKind: RemoteDesktopRouteKind, generation gen: Int) {
    // Hard ban: NEVER call legacy `remoteDesktop.open` over community or main relays.
    guard !isControlLaneOnBlockedRdRelay, routeKind != .relay, routeKind != .rdRelay else {
      failStream(with: ClientDataLane.officialRelayRestrictedError(p2pReason: .unsupported))
      return
    }
    privacyTask?.cancel()
    privacy.end()
    usingLegacyRpc = true
    self.routeKind = routeKind
    openBuffer.reset()
    let openingSurface = shortcutSurface.ticket

    let desiredMode = claim.mode
    let desiredDisplay = displaySwitch.preferred(in: host.currentDesktopDisplays)
    let replaces = host.features.contains(desktopReplacesFeature) ? claim.replaces : nil

    openTask = Task { [weak self] in
      guard let self, self.started, self.generation == gen, !Task.isCancelled else { return }
      defer { if self.generation == gen { self.openTask = nil } }
      guard self.terms == self.currentTerms else { return self.end(.over, show: Self.showEnded) }
      guard
        self.scene.open(
          .legacy(routeKind), generation: gen, unlocked: self.unlocked,
          legacyDisplay: self.displaySwitch)
      else { return }
      do {
        let desiredQuality = self.quality
        let result = try await self.client.open(
          mode: desiredMode,
          takeOver: false,
          replaces: replaces,
          quality: desiredQuality,
          codec: .h264,
          displayIndex: desiredDisplay,
          mapPrimaryModifier: false,
          localCursor: self.localCursorEnabled
        )
        guard self.generation == gen, self.unlocked else {
          let orphan = result.viewerId
          let client = self.client
          Task.detached(priority: .utility) { try? await client.close(viewerId: orphan) }
          return
        }
        self.ownViewerIds.insert(result.viewerId)
        self.mode = result.mode
        let update = self.displaySwitch.open(
          result, foreground: self.sceneActive && !self.pausedByScene, atUs: Self.monotonicMicros(),
          onViewerReplacement: self.resetPictureRequests)
        self.applyDisplaysUpdate(update, readyViewer: result.viewerId)
        if let next = self.quality, next != desiredQuality { self.sendLegacyQuality(next) }
        self.codec = result.codec
        self.hardwareEncoded = result.hardwareEncoder
        self.activeController = result.activeController
        self.countsClicks = result.capabilities.countsClicks
        self.supportsLiteralInput = result.capabilities.supportsLiteralInput
        self.isReplacing = replaces != nil
        self.claim.granted(
          result.mode, controller: result.activeController, own: self.ownViewerIds, isReplacing: self.isReplacing)
        if result.width > 0, result.height > 0 {
          self.pictureSize = CGSize(width: result.width, height: result.height)
        }
        self.startLegacyStatsWatchdog(generation: gen)
        if !self.sceneActive {
          self.pausedByScene = true
          self.phase = .paused
          _ = try? await self.client.pause(viewerId: result.viewerId, paused: true)
        }
        for event in self.openBuffer.resolve(viewerId: result.viewerId) {
          self.apply(event, surface: openingSurface)
        }
        if openingSurface != self.shortcutSurface.ticket { self.requestKeyframeRecovery() }
      } catch is CancellationError {
      } catch {
        guard self.generation == gen, self.sceneActive, self.unlocked else { return }
        self.openBuffer.clear()
        self.failStream(with: error)
      }
    }
  }

  private func handle(_ message: ChannelMessage) async {
    switch message {
    case .state(let state):
      connectionState = state
      shortcuts.setConnected(state.isConnected)
      guard state == .connected else {
        cancelNodeSwitch()
        if usingLegacyRpc { releaseInput() }
        return
      }
      let resumed = resumingConnection
      resumingConnection = false
      guard !reconnection.isActive else { return reconnection.sessionConnected() }
      guard started, !requiresManualRetry, sceneActive, !phase.isEnded else { return }
      if usingLegacyRpc, terms != currentTerms { return end(.over, show: Self.showEnded) }
      if resumed, usingLegacyRpc, let viewerId, !pausedByScene {
        resumeLegacyPicture()
        scheduleFirstFrameWatchdog(for: viewerId, generation: generation)
        requestKeyframeRecovery()
        return
      }
      if openTask == nil,
        RemoteDesktopReconnectPolicy.shouldOpenOnConnect(
          started: started,
          ended: phase.isEnded,
          hasBinarySession: binarySession != nil,
          hasViewerId: viewerId != nil,
          hasRenderedFrame: hasRenderedFrame,
          usingLegacyRpc: usingLegacyRpc
        )
      {
        openStream(bypassBackoff: false)
      }

    case .resumed:
      cancelNodeSwitch()
      resumingConnection = true

    case .reach(let reach):
      // If a legacy RPC session's control lane moved onto an official relay, stop it immediately
      // and pivot to binary Data Lane / P2P (fail-closed, zero official relay streaming).
      if usingLegacyRpc, case .relay(_, _, _, false) = reach, started, !phase.isEnded {
        openStream(bypassBackoff: false)
      }

    case .event(let json):
      // On binary sessions, video/control events arrive over `rd/control` & `rd/video`; ignore
      // legacy `remoteDesktop.frame` events so frames are never double-decoded.
      let surface = shortcutSurface.ticket
      let event = await Task.detached(priority: .userInitiated) {
        try? RemoteDesktopEvent(json: json)
      }.value
      guard let event else { return }
      if !usingLegacyRpc {
        if case .status(let status) = event {
          displaySwitch.offer(status.displays)
          activeController = status.activeController
          agentOperator = status.agentOperator
        }
        return
      }
      if let event = openBuffer.push(event) { apply(event, surface: surface) }

    case .features: await reconnection.quietWelcome()
    case .closing, .deviceName, .host, .terminal, .terminalsRestarted, .answered, .resync, .waiting:
      break
    }
  }

  private func apply(_ event: RemoteDesktopEvent, surface: UUID?) {
    shortcuts.receive(event, viewerId: viewerId)
    switch event {
    case .status(let status):
      displaySwitch.offer(status.displays)
      activeController = status.activeController
      agentOperator = status.agentOperator

    case .frame(let frame):
      guard frame.viewerId == viewerId else { return }
      recordPacketMetrics(
        kind: frame.kind,
        wireBytes: RemoteDesktopBinaryConstants.videoHeaderBytes + frame.data.count,
        at: .now
      )
      receiveFrame(frame, generation: generation, binaryMode: false, atUs: Self.monotonicMicros(), surface: surface)

    case .cursor(let eventViewerId, let nextCursor):
      guard eventViewerId == viewerId else { return }
      handleHostCursorState(nextCursor)

    case .displays(let eventViewerId, _, _):
      guard eventViewerId == viewerId else { return }
      let update = displaySwitch.receive(event, foreground: sceneActive && !pausedByScene, atUs: Self.monotonicMicros())
      applyDisplaysUpdate(update)

    case .modeChanged(let eventViewerId, let nextMode, let controller):
      guard eventViewerId == viewerId else { return }
      if mode == .control && nextMode == .view { releaseInput() }
      mode = nextMode
      activeController = controller
      claim.granted(nextMode, controller: controller, own: ownViewerIds, isReplacing: isReplacing)
      if nextMode == .control { touchLocked = false }

    case .notice(let eventViewerId, let code, let rawCode, let message, let afterSeq):
      guard eventViewerId == viewerId else { return }
      let update = displaySwitch.receive(event, foreground: sceneActive && !pausedByScene, atUs: Self.monotonicMicros())
      applyDisplayNotice(update)
      take(code, rawCode, message, afterSeq: afterSeq)

    case .stats(let eventViewerId, let stats):
      guard eventViewerId == viewerId else { return }
      sessionStats = stats
      latency.noteStats(rttMs: stats.rttMs, atMs: Self.monotonicMillis())
      hardwareEncoded = stats.hardware

    case .closed(let eventViewerId, let reason, let rawReason):
      guard eventViewerId == viewerId else { return }
      end(.init(reason)) { $0.phase = .closed(reason, rawReason) }

    case .other:
      break
    }
  }

  // MARK: - Decode & Latest-Frame Rendering

  private func receiveFrame(
    _ frame: RemoteDesktopFrame, generation gen: Int, binaryMode: Bool, atUs: Int64, surface: UUID?,
    mediaJob: RDMediaDecodeJob? = nil
  ) {
    guard mediaJob?.isCurrent != false else { return }
    guard
      let job = gate.receive(
        frame, display: displaySwitch, showingJPEG: usingJpegFallback, atUs: atUs,
        requestKeyframe: { requestKeyframeRecovery(retryAfter: $0) })
    else {
      mediaJob?.finish()
      // Binary receipt was already recorded. A stale picture still needs its legacy acknowledgement.
      if !binaryMode {
        recordLegacyAck(seq: frame.seq, decodeMs: nil)
      }
      return
    }
    if isSwitchingDisplay { displaySwitch.hostConfirmed() }
    if frame.width > 0, frame.height > 0 {
      let announced = CGSize(width: frame.width, height: frame.height)
      if pictureSize == nil { pictureSize = announced }
    }
    if cursorIncluded != frame.cursorIncluded { cursorIncluded = frame.cursorIncluded }
    if hardwareEncoded != frame.hardwareEncoded { hardwareEncoded = frame.hardwareEncoded }

    let seq = frame.seq
    switch job.step {
    case .configure:
      decoder.configure(record: frame.data, codec: .h264, mediaJob: mediaJob) { [weak self] size in
        defer { mediaJob?.finish() }
        guard let self, self.generation == gen, mediaJob?.isCurrent != false else { return }
        guard self.displaySwitch.accepts(job) else {
          if binaryMode { self.flushBinaryReceiveAcks() }
          return
        }
        if let size, size.width > 0, size.height > 0 {
          if self.pictureSize != size { self.pictureSize = size }
        } else if size == nil {
          self.gate.lost()
          self.requestKeyframeRecovery()
        }
        if !binaryMode {
          self.recordLegacyAck(seq: seq, decodeMs: nil)
        }
      }

    case .jpeg:
      let data = frame.data
      let startedAt = ContinuousClock.now
      pendingJpegDecodes += 1
      latestJpegSeq = seq
      Task { [weak self] in
        let image = await Task.detached(priority: .userInitiated) {
          UIImage(data: data)?.preparingForDisplay()
        }.value
        guard let self, self.generation == gen else { return }
        guard self.displaySwitch.accepts(job) else {
          if binaryMode { self.flushBinaryReceiveAcks() }
          return
        }
        self.pendingJpegDecodes = max(0, self.pendingJpegDecodes - 1)
        let decodeMs = (ContinuousClock.now - startedAt) / .milliseconds(1)
        // Render only the latest JPEG frame when bursts queue up.
        if let image, seq == self.latestJpegSeq {
          self.fallbackImage = image
          self.usingJpegFallback = true
          self.codec = .jpeg
          if self.displaySwitch.coveredUntilPicture {
            self.waitingForJPEG = (job.generation, surface)
          } else {
            self.pictureCame(surface: surface)
          }
          self.updateAverageDecodeMs(decodeMs)
          let pixelSize = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
          if pixelSize.width > 0, pixelSize.height > 0, self.pictureSize != pixelSize {
            self.pictureSize = pixelSize
          }
          if !self.pausedByScene, self.phase != .live {
            self.phase = .live
          }
        }
        if binaryMode {
          self.sendBinaryDecodeFollowUp(seq: seq, decodeMs: decodeMs)
        } else {
          self.recordLegacyAck(seq: seq, decodeMs: decodeMs)
        }
      }

    case .skip:
      mediaJob?.finish()
      localDroppedFrames += 1
      if !binaryMode {
        recordLegacyAck(seq: seq, decodeMs: nil)
      }
      requestKeyframeRecovery()

    case .decode:
      let startedAt = ContinuousClock.now
      decoder.decode(
        frame.data, dropStaleDisplay: shortcutSurface.canSkipDisplay(job), mediaJob: mediaJob
      ) { [weak self] outcome in
        defer { mediaJob?.finish() }
        guard let self, self.generation == gen, mediaJob?.isCurrent != false else { return }
        guard self.displaySwitch.accepts(job) else {
          if binaryMode { self.flushBinaryReceiveAcks() }
          return
        }
        let decodeMs = (ContinuousClock.now - startedAt) / .milliseconds(1)
        switch outcome {
        case .shown(let size):
          self.videoShown(surface: surface)
          self.updateAverageDecodeMs(decodeMs)
          if self.usingJpegFallback {
            self.usingJpegFallback = false
            self.fallbackImage = nil
          }
          self.codec = .h264
          if size.width > 0, size.height > 0, self.pictureSize != size {
            self.pictureSize = size
          }
          if !self.pausedByScene, self.phase != .live {
            self.phase = .live
          }
        case .failed:
          self.localDroppedFrames += 1
          self.gate.lost()
          self.requestKeyframeRecovery()
        }
        if binaryMode {
          self.sendBinaryDecodeFollowUp(seq: seq, decodeMs: decodeMs)
        } else {
          self.recordLegacyAck(seq: seq, decodeMs: decodeMs)
        }
      }
    }
  }

  /// Preparing an image off screen does not mean the canvas has replaced the previous one.
  func installedJPEG(_ image: UIImage) {
    guard let pending = waitingForJPEG, pending.generation == displayGeneration, fallbackImage === image else { return }
    waitingForJPEG = nil
    pictureCame(surface: pending.surface)
  }

  private func videoShown(surface: UUID?) {
    if !displaySwitch.coveredUntilPicture || decoder.layer.isReadyForDisplay {
      pictureCame(surface: surface)
      return
    }
    let token = displayGeneration
    guard waitingForLayer != token else { return }
    waitingForLayer = token
    Task { [weak self] in
      for _ in 0..<60 {
        try? await Task.sleep(for: .milliseconds(16))
        guard let self, self.displayGeneration == token, self.isSwitchingDisplay else { return }
        if self.decoder.layer.isReadyForDisplay {
          self.pictureCame(surface: surface)
          return
        }
      }
      self?.waitingForLayer = nil
      self?.requestKeyframeRecovery(retryAfter: .zero)
    }
  }

  /// The first picture of a stream takes the place of what was on screen.
  private func pictureCame(surface: UUID?) {
    if let surface, shortcutSurface.ticket == surface, !shortcutSurface.ready {
      showShortcutFrame?(surface)
    }
    if notices.current?.code.endsWithPicture == true { notices.current = nil }
    guard displaySwitch.needsPicture else { return }
    let first = !displaySwitch.gotPicture
    let fit = displaySwitch.fitGeneration
    displaySwitch.rendered()
    if fit != displaySwitch.fitGeneration { position = .init() } else if first { position = position.saved }
    firstFrameWatchdog.markFirstFrameReceived()
    guard first else { return }
    hasRenderedFrame = true
    lastRoute = binarySession?.route
    if let change = nodeChange {
      nodeChange = nil
      if let preference = change.preference, currentNode?.sameRoute(as: change.target) == true,
        terms == currentTerms, let app = host.app, app.account.preferredRelay == change.original
      {
        app.setPreferredRelay(preference)
      }
    }
    reconnection.pictureCame()
  }

  /// Even a decode invalidated by another loss can unblock earlier receive acknowledgements.
  private func flushBinaryReceiveAcks() {
    guard let session = binarySession else { return }
    let queueDepth = decoder.pendingDecodeCount + pendingJpegDecodes
    for ack in ackScheduler.onDecoderQueueDrained(decoderQueueDepth: queueDepth) {
      session.send(.videoAck(seq: ack.seq, recvAtUs: ack.recvAtUs, bytes: ack.bytes))
    }
  }

  private func sendBinaryDecodeFollowUp(seq: Int, decodeMs: Double) {
    flushBinaryReceiveAcks()
    if decodeMs.isFinite, decodeMs >= 0 {
      binarySession?.send(.videoAck(seq: seq, decodeMs: decodeMs))
    }
  }

  private func recordPacketMetrics(kind: RemoteDesktopFrame.Kind, wireBytes: Int, at now: ContinuousClock.Instant) {
    if kind != .config {
      recentFrameTimes.append(now)
      let fpsCutoff = now - .seconds(1)
      recentFrameTimes.removeAll { $0 < fpsCutoff }
      localFps = Double(recentFrameTimes.count)
    }
    if kind == .key {
      recentIdrTimes.append(now)
    }
    let idrCutoff = now - .seconds(60)
    recentIdrTimes.removeAll { $0 < idrCutoff }
    localIdrPerMin = recentIdrTimes.count

    recentByteSamples.append((now, wireBytes))
    let bpsCutoff = now - .seconds(1)
    recentByteSamples.removeAll { $0.0 < bpsCutoff }
    let totalBytes = recentByteSamples.reduce(0) { $0 + $1.1 }
    localBitrateBps = Double(totalBytes) * 8.0
  }

  private func updateAverageDecodeMs(_ decodeMs: Double) {
    guard decodeMs.isFinite, decodeMs >= 0 else { return }
    if let current = averageDecodeMs {
      averageDecodeMs = current * 0.8 + decodeMs * 0.2
    } else {
      averageDecodeMs = decodeMs
    }
  }

  /// Sends coalesced per-frame ACKs on legacy RPC fallback.
  private func recordLegacyAck(seq: Int, decodeMs: Double?) {
    guard acks.done(seq: seq, decodeMs: decodeMs) else { return }
    guard ackTask == nil else { return }
    let gen = generation
    ackTask = Task { [weak self] in
      defer { self?.ackTask = nil }
      while let self, self.generation == gen, let pending = self.acks.take() {
        guard let currentViewerId = self.viewerId else { break }
        do {
          try await self.client.ack(
            viewerId: currentViewerId,
            seq: pending.seq,
            recvAtUs: Self.monotonicMicros(),
            decodeMs: pending.decodeMs
          )
        } catch {
          guard self.generation == gen else { break }
          if let hostErr = error as? HostRequestError, hostErr.isOfficialRelayRestricted {
            self.failStream(with: hostErr)
          } else if (error as? HostRequestError)?.code == "unavailable" {
            self.requestKeyframeRecovery()
          }
          break
        }
      }
    }
  }

  private func scheduleFirstFrameWatchdog(for targetViewerId: String, generation gen: Int, recovered: Bool = false) {
    guard sceneActive, !pausedByScene,
      firstFrameWatchdog.prepareToArm(
        for: displaySwitch, viewerId: targetViewerId, generation: gen, recovered: recovered)
    else { return }
    firstFrameWatchdog.arm(
      viewerId: targetViewerId, generation: gen,
      isStillValid: { [weak self] in
        guard let self else { return false }
        return self.generation == gen && self.viewerId == targetViewerId
          && self.displaySwitch.needsPicture
      },
      canRequestKeyframe: { [weak self] in
        guard let self else { return false }
        return self.started && self.sceneActive && !self.pausedByScene && !self.isWaitingForHost
      },
      canTimeout: { [weak self] in
        guard let self else { return false }
        return self.started && self.sceneActive && !self.pausedByScene && self.displaySwitch.canTimeout
      },
      onRequestKeyframe: { [weak self] in
        self?.requestKeyframeRecovery()
      },
      onTimeout: { [weak self] _ in
        self?.endWithoutFirstFrame()
      }
    )
  }

  /// Ends a stream whose keyframe requests brought no picture. Unless one is on its way back, the
  /// viewer offers a retry rather than loading on, which stays the user's to start: the same host
  /// would likely send nothing again.
  private func endWithoutFirstFrame() {
    end(.missed, closeRemoteViewer: true) {
      $0.requiresManualRetry = true
      $0.phase = .failed(
        String(
          localized: "No new picture arrived. Try again.", table: "Yuyu",
          bundle: ShownLanguage.resources(of: .main), locale: ShownLanguage.locale))
    }
  }

  private func teardownActiveSession(closeRemoteViewer: Bool) {
    releaseInput()
    resolveNodeApproval(false)
    routeKind = nil
    mediaRoute = nil
    currentNode = nil
    openTask?.cancel()
    openTask = nil
    binaryTask?.cancel()
    binaryTask = nil
    ackTask?.cancel()
    ackTask = nil
    inputTask?.cancel()
    inputTask = nil
    binaryInputFlushTask?.cancel()
    binaryInputFlushTask = nil
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    pingTask?.cancel()
    pingTask = nil
    firstFrameWatchdog.close()
    isAskingHost = false

    // The next picture takes the place of this one, until the user has it opened.
    if binarySession != nil { closeBinarySession() } else { claim.left(viewerId) }
    isReplacing = false

    openBuffer.clear()
    acks.reset()
    ackScheduler.reset()
    gate = RemoteDesktopFrameGate()
    privacyTask?.cancel()
    privacy.reconnecting()
    countsClicks = false
    supportsLiteralInput = false
    displaySwitch.reset()
    shortcutSurface.invalidate()
    pendingJpegDecodes = 0
    recovery.reset()
    decoder.reset()

    if let closingId = viewerId {
      viewerId = nil
      if closeRemoteViewer, usingLegacyRpc {
        let client = client
        Task.detached(priority: .userInitiated) {
          try? await client.close(viewerId: closingId)
        }
      }
    }
  }

  private func closeBinarySession() {
    cursorImages.reset()
    clipboard.bind(nil)
    sound?.update(session: nil)
    claim.left(binarySession?.viewerToReplace)
    binarySession?.close()
    binarySession = nil
  }

  private func failStream(with error: any Error) {
    if let error = error as? HostRequestError, error.isEndedByOwner {
      let reason = RemoteDesktopCloseReason.hostDisconnected
      return end(.over) { $0.phase = .closed(reason, reason.rawValue) }
    }
    let stages = binarySession?.dialStages ?? []
    let isOnNode = routeKind == .rdRelay
    end((error as? HostRequestError).map { .init($0) } ?? .missed) {
      // The user's next try goes through all the ways in order.
      $0.lastRoute = nil
      if isOnNode { $0.requiresManualRetry = true }
      $0.show(error, stages: stages)
    }
  }

  private func show(_ error: any Error, stages: [ClientDataLane.DialStage]) {
    if let hostErr = error as? HostRequestError, hostErr.isOfficialRelayRestricted {
      let gen = generation
      let info = RestrictionInfo(stages: stages, failure: hostErr.dataLaneFailure, p2pReason: hostErr.p2pReason)
      if let relay = info.failure?.relay {
        switch relay {
        case .bandwidth, .streams, .approvalTimeout:
          requiresManualRetry = true
          phase = .restricted(info)
          return
        case .declined, .nodeFailed, .hostSignedOut, .accountMismatch, .disabledByHost, .updateHost:
          requiresManualRetry = true
        case .unavailable, .failed:
          break
        }
      }
      openTask = Task { [weak self, client] in
        let disabled = await client.confirmsDisabled()
        guard let self, self.generation == gen, !Task.isCancelled else { return }
        self.phase = disabled ? .closed(.disabled, "disabled") : .restricted(info)
      }
      return
    }
    phase = .failed(host.words(for: error) ?? error.localizedDescription)
  }

  private func clearNumbers() {
    sessionStats = nil
    latency = RemoteDesktopLatency()
    averageDecodeMs = nil
    localFps = nil
    localBitrateBps = nil
    localIdrPerMin = 0
    localDroppedFrames = 0
    recentFrameTimes.removeAll()
    recentByteSamples.removeAll()
    recentIdrTimes.removeAll()
  }

  /// Rate-limited keyframe recovery: `>= 300ms` over binary `rd/control`, or pause/resume fallback
  /// for older legacy RPC hosts.
  private func requestKeyframeRecovery(retryAfter: Duration? = nil) {
    guard started, sceneActive, !pausedByScene, let currentViewerId = viewerId else { return }
    let gen = generation
    let screen = displayGeneration
    recovery.request(
      binary: binarySession != nil, retryAfter: retryAfter,
      stillWaiting: { [weak self] in
        guard let self else { return false }
        return self.started && self.canResume && !self.pausedByScene && self.generation == gen
          && self.viewerId == currentViewerId && self.displayGeneration == screen && self.displaySwitch.needsPicture
      },
      send: { [weak self] in
        self?.sendKeyframeRequest(to: currentViewerId, generation: gen, screen: screen, recovering: retryAfter != nil)
      })
  }

  private func sendKeyframeRequest(to currentViewerId: String, generation gen: Int, screen: Int, recovering: Bool) {
    if let session = binarySession {
      session.send(.videoRequestKeyframe)
      return
    }

    Task { [weak self] in
      guard let self, self.generation == gen, self.viewerId == currentViewerId, self.displayGeneration == screen,
        self.sceneActive, !self.pausedByScene
      else { return }
      if recovering && (!self.canResume || !self.displaySwitch.needsPicture) {
        self.recovery.reset()
        return
      }
      do {
        try await self.client.requestKeyframe(viewerId: currentViewerId)
      } catch {
        guard self.generation == gen, self.viewerId == currentViewerId else { return }
        if let hostErr = error as? HostRequestError, hostErr.isOfficialRelayRestricted {
          self.failStream(with: hostErr)
          return
        }
        let code = (error as? HostRequestError)?.code
        if code == "unavailable" {
          self.openStream(bypassBackoff: false)
          return
        }
        do {
          _ = try await self.client.pause(viewerId: currentViewerId, paused: true)
          guard self.generation == gen, self.viewerId == currentViewerId else { return }
          _ = try await self.client.pause(viewerId: currentViewerId, paused: false)
        } catch {
          guard self.generation == gen, self.viewerId == currentViewerId else { return }
          if let hostErr = error as? HostRequestError, hostErr.isOfficialRelayRestricted {
            self.failStream(with: hostErr)
          } else if (error as? HostRequestError)?.code == "unavailable" {
            self.openStream(bypassBackoff: false)
          }
        }
      }
    }
  }

  private func resumeLegacyPicture() {
    firstFrameWatchdog.close()
    displaySwitch.interrupted()
    shortcutSurface.invalidate()
    gate.lost()
    pendingJpegDecodes = 0
    phase = openingPhase
  }

  private func resetDisplayInput() {
    releaseInput()
    clipboard.lostFocus(discardingPastes: true)
    binaryInputFlushTask?.cancel()
    binaryInputFlushTask = nil
    resetCursorForDisplayChange()
  }

  private func beginDisplaySwitch(to index: Int, automatic: Bool = false) {
    displaySwitch.begin(index: index, automatic: automatic)
    clearDisplayPicture()
    if let viewerId { scheduleFirstFrameWatchdog(for: viewerId, generation: generation) }
  }

  private func resetPictureRequests() {
    firstFrameWatchdog.close()
    recovery.reset()
  }

  private func clearDisplayPicture(keepingFormat: Bool = false) {
    shortcutSurface.invalidate()
    resetPictureRequests()
    fallbackImage = nil
    usingJpegFallback = false
    pendingJpegDecodes = 0
    gate.lost()
    if keepingFormat { decoder.discardPicture() } else { decoder.reset(clearPicture: true) }
  }

  private func applyDisplayNotice(_ update: RemoteDesktopDisplaySwitch.Change) {
    if displaySwitch.unavailable == .permissionLost { firstFrameWatchdog.close() }
    if update.releaseInput && displaySwitch.unavailable == .captureFailed {
      releaseInput()
      firstFrameWatchdog.close()
      pendingJpegDecodes = 0
      return
    }
    if update.checksPermission {
      releaseInput()
      clipboard.lostFocus(discardingPastes: true)
      gate.lost()
      pendingJpegDecodes = 0
      flushBinaryReceiveAcks()
      if let viewerId { scheduleFirstFrameWatchdog(for: viewerId, generation: generation) }
      requestKeyframeRecovery(retryAfter: .zero)
      return
    }
    if update.coverPicture {
      onCoverPicture?()
      clearDisplayPicture(keepingFormat: true)
      flushBinaryReceiveAcks()
    }
    guard update.coverPicture || update.lostPicture || update.recovered else {
      if update.releaseInput { releaseInput() }
      return
    }
    applyDisplaysUpdate(update)
  }

  private func applyDisplaysUpdate(_ update: RemoteDesktopDisplaySwitch.Change, readyViewer: String? = nil) {
    if let readyViewer {
      if RemoteDesktopNoticeCode.viewerReady(
        readyViewer, previous: viewerId, showing: notices.current?.code,
        repeated: &repeatedNotices) == .clear
      {
        notices.current = nil
      }
      viewerId = readyViewer
    }
    // Correcting a restored display already clears input and the old picture in selectDisplay.
    let selecting = viewerId != nil && update.select != nil
    if update.releaseInput && !selecting { resetDisplayInput() }
    if update.clearPicture && !selecting { clearDisplayPicture() }
    if update.lostPicture {
      shortcutSurface.invalidate()
      // Repeated notices invalidate pending frames without extending a wake already in progress.
      if update.releaseInput { firstFrameWatchdog.close() }
      gate.lost()
      pendingJpegDecodes = 0
      flushBinaryReceiveAcks()
    }
    if update.recovered {
      if RemoteDesktopNoticeCode.displayReady.effect(on: notices.current?.code, message: "") == .clear {
        notices.current = nil
      }
      recovery.reset()
    }
    if let active = activeDisplay, active.width > 0, active.height > 0 {
      pictureSize = CGSize(width: active.width, height: active.height)
    }
    if let target = update.select, viewerId != nil { return selectDisplay(target, automatic: true) }
    // A display list can arrive before ready supplies the viewer needed to start the clock.
    if update.armWatchdog || readyViewer != nil, let viewerId {
      scheduleFirstFrameWatchdog(for: viewerId, generation: generation, recovered: update.recovered)
    }
    if update.requestPicture || (readyViewer != nil && displaySwitch.coveredUntilPicture) {
      requestKeyframeRecovery()
    }
  }

  private func handleHostCursorState(_ nextCursor: RemoteDesktopCursorState) {
    let outcome = cursorSync.receiveHostCursor(
      nextCursor, at: Self.monotonicSeconds(), rttMs: displayRttMs, canControl: canControl)
    if cursor != cursorSync.cursor { cursor = cursorSync.cursor }
    switch outcome {
    case .applied, .suppressed:
      cursorReconcileTask?.cancel()
      cursorReconcileTask = nil
    case .deferredReconciliation(let delay):
      scheduleCursorReconciliation(after: delay)
    }
  }

  private func scheduleCursorReconciliation(after delay: TimeInterval) {
    cursorReconcileTask?.cancel()
    let gen = generation
    let clampedDelay = max(0.01, min(delay, RemoteDesktopTrackpadCursorSync.maxHoldOffSeconds))
    cursorReconcileTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int((clampedDelay * 1000.0).rounded(.up))))
      guard !Task.isCancelled, let self, self.generation == gen else { return }
      self.cursorReconcileTask = nil
      let now = Self.monotonicSeconds()
      if self.cursorSync.reconcilePendingIfReady(at: now, rttMs: self.displayRttMs) {
        self.cursor = self.cursorSync.cursor
      } else if let remaining = self.cursorSync.remainingHoldOff(at: now, rttMs: self.displayRttMs) {
        self.scheduleCursorReconciliation(after: remaining)
      }
    }
  }

  private func resetCursorForDisplayChange() {
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursorSync.resetForDisplayChange()
    pointer.fingers.endRow()
    if cursor != cursorSync.cursor { cursor = cursorSync.cursor }
  }

  private func releaseLocalCursorControl() {
    cursorReconcileTask?.cancel()
    cursorReconcileTask = nil
    cursorSync.releaseLocalControl()
  }

  /// Dispatches input events:
  /// - On binary `rd/control`: fire-and-forget; continuous moves/wheels coalesce per display frame
  ///   (~16 ms), while button/key/text edges flush immediately with zero drop.
  /// - On legacy RPC fallback: serialized RPC queue.
  private func enqueueInput(_ event: RemoteDesktopInputEvent) {
    #if DEBUG
      if RemoteDesktopGallery.isOn { return RemoteDesktopGallery.log(event) }
    #endif
    if let session = binarySession {
      switch event {
      case .mouseButton, .key, .text:
        // Flush any coalesced pointer move first so clicks land at the exact latest position.
        flushPendingBinaryInputs()
        session.send(.input(event))
      case .mouseMove, .mouseMoveRel, .wheel:
        inputs.add(event)
        scheduleBinaryInputFlush()
      }
      return
    }

    inputs.add(event)
    guard inputTask == nil else { return }
    let gen = generation
    inputTask = Task { [weak self] in
      defer { if !Task.isCancelled { self?.inputTask = nil } }
      while !Task.isCancelled, let self, self.generation == gen,
        let next = self.inputs.next(canControl: self.canControl)
      {
        guard let currentViewerId = self.viewerId else {
          self.inputs.clear()
          break
        }
        try? await self.client.input(viewerId: currentViewerId, event: next)
      }
    }
  }

  private func flushPendingBinaryInputs() {
    binaryInputFlushTask?.cancel()
    binaryInputFlushTask = nil
    guard let session = binarySession else { return }
    guard canControl else {
      inputs.clear()
      return
    }
    while let pending = inputs.next() {
      session.send(.input(pending))
    }
  }

  private func scheduleBinaryInputFlush() {
    guard binaryInputFlushTask == nil else { return }
    let gen = generation
    binaryInputFlushTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(16))
      guard let self else { return }
      self.binaryInputFlushTask = nil
      guard self.generation == gen, self.canControl, let session = self.binarySession else {
        self.inputs.clear()
        return
      }
      while let next = self.inputs.next() {
        session.send(.input(next))
      }
    }
  }

  private static func monotonicSeconds(at now: ContinuousClock.Instant = .now) -> TimeInterval {
    let delta = now - monotonicOrigin
    let seconds = delta / .seconds(1)
    return seconds.isFinite && seconds >= 0 ? seconds : 0
  }

  private static func monotonicMicros(at now: ContinuousClock.Instant = .now) -> Int64 {
    let delta = now - monotonicOrigin
    let micros = delta / .microseconds(1)
    return micros.isFinite && micros >= 0 ? Int64(micros) : 0
  }

  private static func monotonicMillis(at now: ContinuousClock.Instant = .now) -> Int64 {
    monotonicMicros(at: now) / 1000
  }

  private static func keyCode(forSingleCharacter text: String) -> String? {
    guard let scalar = text.unicodeScalars.first, text.unicodeScalars.count == 1 else { return nil }
    switch scalar.value {
    case 0x61...0x7A:  // a-z
      return "Key\(Character(UnicodeScalar(scalar.value - 32)!))"
    case 0x41...0x5A:  // A-Z
      return "Key\(Character(scalar))"
    case 0x30...0x39:  // 0-9
      return "Digit\(Character(scalar))"
    case 0x20:
      return "Space"
    case 0x09:
      return "Tab"
    case 0x0A, 0x0D:
      return "Enter"
    default:
      return nil
    }
  }
}

/// Both desktop and window viewing require consent for this account and signed node generation.
func approveSponsoredNode(
  _ node: RDNode, account: AccountModel, id: String, switching: RDNodeSwitch? = nil, ask: () async -> Bool
) async -> Bool {
  guard !Task.isCancelled, account.signedInId.value == id, account.relayOn, !account.officialNodesOnly else {
    return false
  }
  if switching == nil, isSponsoredNodeApproved(node, account: account, id: id) { return true }
  let owner = account.pairingAccount
  guard await ask(), !Task.isCancelled, owner.isCurrent, account.signedInId.value == id,
    account.relayOn, !account.officialNodesOnly, switching?.isCurrent != false
  else { return false }
  UserDefaults.standard.set(sponsorApproval(node, account: account, id: id), forKey: sponsorApprovalKey)
  return true
}

/// Whether that consent is there already and still holds.
func isSponsoredNodeApproved(_ node: RDNode, account: AccountModel, id: String) -> Bool {
  account.signedInId.value == id && account.relayOn && !account.officialNodesOnly
    && UserDefaults.standard.data(forKey: sponsorApprovalKey) == sponsorApproval(node, account: account, id: id)
}

private let sponsorApprovalKey = "remoteDesktopSponsorApproval.v1"

/// What the last consent is kept as.
private func sponsorApproval(_ node: RDNode, account: AccountModel, id: String) -> Data {
  let binding = "\(account.services.account.absoluteString)\0\(id)\0\(node.id)\0\(node.generation)\0\(node.pin)"
  return Data(SHA256.hash(data: Data(binding.utf8)))
}
