import Foundation

// Typed models, events, flow-control gates, sticky modifier state, and trackpad/viewport math for
// a paired desktop host's `remoteDesktop.*` requests and events.

/// Quality tiers for a remote desktop video stream.
public enum RemoteDesktopQuality: String, Codable, Hashable, Sendable, CaseIterable {
  case auto
  case smooth
  case crisp
  case native
}

/// Interactive permission mode of a remote desktop viewer session.
public enum RemoteDesktopMode: String, Codable, Hashable, Sendable {
  case control
  case view
}

/// Wire video codec negotiated for a remote desktop viewer session.
public enum RemoteDesktopCodec: String, Codable, Hashable, Sendable {
  case h264
  case jpeg
}

/// Transport route used by an active remote desktop controller.
public enum RemoteDesktopVia: String, Codable, Hashable, Sendable {
  case direct
  case p2p
  case relay
  case local

  public init(from decoder: any Decoder) throws {
    let raw = (try? decoder.singleValueContainer().decode(String.self)) ?? ""
    self = Self(rawValue: raw) ?? .relay
  }
}

/// Effective viewer transport route classification for telemetry and diagnostics HUD.
public enum RemoteDesktopRouteKind: String, CaseIterable, Codable, Hashable, Sendable {
  case lanDirect = "lan-direct"
  case direct
  case p2p
  case ownRelay = "own-relay"
  case rdRelay = "rd-relay"
  case officialRelay = "official-relay"
  case ssh
  case local
  case relay

  public init(dataLaneRoute: DataLaneRouteKind) {
    switch dataLaneRoute {
    case .lanDirect: self = .lanDirect
    case .direct: self = .direct
    case .ssh: self = .ssh
    case .p2p: self = .p2p
    case .ownRelay: self = .ownRelay
    case .rdRelay: self = .rdRelay
    case .officialRelay: self = .officialRelay
    case .communityRelay, .mainRelay: self = .relay
    }
  }
}

/// Breakdown of IDR keyframe generation reasons reported in `session.stats`.
public struct RemoteDesktopIdrReasons: Codable, Hashable, Sendable {
  public var initial: Int
  public var reconfigure: Int
  public var viewerRequest: Int
  public var postEncodeDrop: Int

  public init(initial: Int = 0, reconfigure: Int = 0, viewerRequest: Int = 0, postEncodeDrop: Int = 0) {
    self.initial = initial
    self.reconfigure = reconfigure
    self.viewerRequest = viewerRequest
    self.postEncodeDrop = postEncodeDrop
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    initial = try container.decodeIfPresent(Int.self, forKey: .initial) ?? 0
    reconfigure = try container.decodeIfPresent(Int.self, forKey: .reconfigure) ?? 0
    viewerRequest = try container.decodeIfPresent(Int.self, forKey: .viewerRequest) ?? 0
    postEncodeDrop = try container.decodeIfPresent(Int.self, forKey: .postEncodeDrop) ?? 0
  }
}

/// Per-stage frame pipeline timings (milliseconds) reported by the host encoder in `session.stats`.
public struct RemoteDesktopFrameTiming: Codable, Hashable, Sendable {
  public var captureToEncodeMs: Double
  public var encodeMs: Double
  public var encodeToSendMs: Double
  public var sendMs: Double

  public init(
    captureToEncodeMs: Double = 0,
    encodeMs: Double = 0,
    encodeToSendMs: Double = 0,
    sendMs: Double = 0
  ) {
    self.captureToEncodeMs = captureToEncodeMs
    self.encodeMs = encodeMs
    self.encodeToSendMs = encodeToSendMs
    self.sendMs = sendMs
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    captureToEncodeMs = try container.decodeIfPresent(Double.self, forKey: .captureToEncodeMs) ?? 0
    encodeMs = try container.decodeIfPresent(Double.self, forKey: .encodeMs) ?? 0
    encodeToSendMs = try container.decodeIfPresent(Double.self, forKey: .encodeToSendMs) ?? 0
    sendMs = try container.decodeIfPresent(Double.self, forKey: .sendMs) ?? 0
  }
}

/// Periodic (~1 Hz) encoder and transport diagnostics emitted by the Remote Desktop host plugin.
public struct RemoteDesktopSessionStats: Codable, Hashable, Sendable {
  public var fps: Double
  public var bitrateBps: Double
  public var estimatedBandwidthBps: Double
  public var width: Int
  public var height: Int
  public var rttMs: Double
  public var minRttMs: Double
  public var queueDelayMs: Double
  public var decodeMs: Double
  public var inFlightFrames: Int
  public var inFlightBytes: Int
  public var droppedFrames: Int
  public var keyframesLastMinute: Int
  public var idrReasons: RemoteDesktopIdrReasons
  public var timing: RemoteDesktopFrameTiming
  public var hardware: Bool
  public var localCursor: Bool

  public init(
    fps: Double = 0,
    bitrateBps: Double = 0,
    estimatedBandwidthBps: Double = 0,
    width: Int = 0,
    height: Int = 0,
    rttMs: Double = 0,
    minRttMs: Double = 0,
    queueDelayMs: Double = 0,
    decodeMs: Double = 0,
    inFlightFrames: Int = 0,
    inFlightBytes: Int = 0,
    droppedFrames: Int = 0,
    keyframesLastMinute: Int = 0,
    idrReasons: RemoteDesktopIdrReasons = RemoteDesktopIdrReasons(),
    timing: RemoteDesktopFrameTiming = RemoteDesktopFrameTiming(),
    hardware: Bool = false,
    localCursor: Bool = false
  ) {
    self.fps = fps
    self.bitrateBps = bitrateBps
    self.estimatedBandwidthBps = estimatedBandwidthBps
    self.width = width
    self.height = height
    self.rttMs = rttMs
    self.minRttMs = minRttMs
    self.queueDelayMs = queueDelayMs
    self.decodeMs = decodeMs
    self.inFlightFrames = inFlightFrames
    self.inFlightBytes = inFlightBytes
    self.droppedFrames = droppedFrames
    self.keyframesLastMinute = keyframesLastMinute
    self.idrReasons = idrReasons
    self.timing = timing
    self.hardware = hardware
    self.localCursor = localCursor
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    fps = try container.decodeIfPresent(Double.self, forKey: .fps) ?? 0
    bitrateBps = try container.decodeIfPresent(Double.self, forKey: .bitrateBps) ?? 0
    estimatedBandwidthBps = try container.decodeIfPresent(Double.self, forKey: .estimatedBandwidthBps) ?? 0
    width = try container.decodeIfPresent(Int.self, forKey: .width) ?? 0
    height = try container.decodeIfPresent(Int.self, forKey: .height) ?? 0
    rttMs = try container.decodeIfPresent(Double.self, forKey: .rttMs) ?? 0
    minRttMs = try container.decodeIfPresent(Double.self, forKey: .minRttMs) ?? 0
    queueDelayMs = try container.decodeIfPresent(Double.self, forKey: .queueDelayMs) ?? 0
    decodeMs = try container.decodeIfPresent(Double.self, forKey: .decodeMs) ?? 0
    inFlightFrames = try container.decodeIfPresent(Int.self, forKey: .inFlightFrames) ?? 0
    inFlightBytes = try container.decodeIfPresent(Int.self, forKey: .inFlightBytes) ?? 0
    droppedFrames = try container.decodeIfPresent(Int.self, forKey: .droppedFrames) ?? 0
    keyframesLastMinute = try container.decodeIfPresent(Int.self, forKey: .keyframesLastMinute) ?? 0
    idrReasons =
      try container.decodeIfPresent(RemoteDesktopIdrReasons.self, forKey: .idrReasons) ?? RemoteDesktopIdrReasons()
    timing =
      try container.decodeIfPresent(RemoteDesktopFrameTiming.self, forKey: .timing) ?? RemoteDesktopFrameTiming()
    hardware = try container.decodeIfPresent(Bool.self, forKey: .hardware) ?? false
    localCursor = try container.decodeIfPresent(Bool.self, forKey: .localCursor) ?? false
  }
}

/// A physical or virtual monitor attached to the host computer.
public struct RemoteDesktopDisplay: Codable, Hashable, Sendable, Identifiable {
  public var id: Int?
  public var index: Int
  public var name: String
  public var width: Int
  public var height: Int
  public var scaleFactor: Double
  public var primary: Bool

  enum CodingKeys: String, CodingKey {
    case id, index, name, width, height, scaleFactor, primary
  }

  public init(
    id: Int, index: Int, name: String, width: Int, height: Int, scaleFactor: Double = 1.0, primary: Bool = false
  ) {
    self.id = id
    self.index = index
    self.name = name
    self.width = width
    self.height = height
    self.scaleFactor = scaleFactor
    self.primary = primary
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decodeIfPresent(Int.self, forKey: .id)
    index = try container.decodeIfPresent(Int.self, forKey: .index) ?? 0
    name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
    width = try container.decodeIfPresent(Int.self, forKey: .width) ?? 0
    height = try container.decodeIfPresent(Int.self, forKey: .height) ?? 0
    scaleFactor = try container.decodeIfPresent(Double.self, forKey: .scaleFactor) ?? 1.0
    primary = try container.decodeIfPresent(Bool.self, forKey: .primary) ?? false
  }

  /// Logical width in points (`width / scaleFactor`), falling back to pixel width when scale is invalid.
  public var logicalWidth: Double {
    let scale = scaleFactor > 0 && scaleFactor.isFinite ? scaleFactor : 1.0
    return Double(max(1, width)) / scale
  }

  /// Logical height in points (`height / scaleFactor`), falling back to pixel height when scale is invalid.
  public var logicalHeight: Double {
    let scale = scaleFactor > 0 && scaleFactor.isFinite ? scaleFactor : 1.0
    return Double(max(1, height)) / scale
  }
}

/// OS capture and input-injection permissions on the host computer.
public struct RemoteDesktopPermissions: Codable, Hashable, Sendable {
  public var screenRecording: Bool
  public var accessibility: Bool

  public init(screenRecording: Bool = false, accessibility: Bool = false) {
    self.screenRecording = screenRecording
    self.accessibility = accessibility
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    screenRecording = try container.decodeIfPresent(Bool.self, forKey: .screenRecording) ?? false
    accessibility = try container.decodeIfPresent(Bool.self, forKey: .accessibility) ?? false
  }
}

/// The remote client currently holding exclusive interactive control of the host.
public struct RemoteDesktopControllerInfo: Codable, Hashable, Sendable {
  public var viewerId: String
  public var deviceId: String
  public var deviceName: String
  public var via: RemoteDesktopVia

  public init(viewerId: String, deviceId: String, deviceName: String, via: RemoteDesktopVia = .relay) {
    self.viewerId = viewerId
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.via = via
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    viewerId = try container.decode(String.self, forKey: .viewerId)
    deviceId = try container.decodeIfPresent(String.self, forKey: .deviceId) ?? ""
    deviceName = try container.decodeIfPresent(String.self, forKey: .deviceName) ?? ""
    via = try container.decodeIfPresent(RemoteDesktopVia.self, forKey: .via) ?? .relay
  }
}

/// An agent session currently driving the host desktop when present.
public struct RemoteDesktopAgentOperator: Codable, Hashable, Sendable {
  public var sessionId: String
  public var agentName: String

  public init(sessionId: String, agentName: String) {
    self.sessionId = sessionId
    self.agentName = agentName
  }
}

/// Capability and runtime status reported by `remoteDesktop.status` and `remoteDesktop.status` events.
public struct RemoteDesktopHostStatus: Codable, Hashable, Sendable {
  public var supported: Bool
  public var installed: Bool
  public var enabled: Bool
  public var permissions: RemoteDesktopPermissions
  public var permissionsReady: Bool
  public var hardwareEncoder: Bool
  public var displays: [RemoteDesktopDisplay]
  public var activeController: RemoteDesktopControllerInfo?
  public var viewerCount: Int
  public var agentOperator: RemoteDesktopAgentOperator?

  enum CodingKeys: String, CodingKey {
    case supported, installed, enabled, permissions, permissionsReady, hardwareEncoder, displays
    case activeController, viewerCount, agentOperator
  }

  public init(
    supported: Bool,
    installed: Bool,
    enabled: Bool,
    permissions: RemoteDesktopPermissions = RemoteDesktopPermissions(),
    permissionsReady: Bool? = nil,
    hardwareEncoder: Bool = false,
    displays: [RemoteDesktopDisplay] = [],
    activeController: RemoteDesktopControllerInfo? = nil,
    viewerCount: Int = 0,
    agentOperator: RemoteDesktopAgentOperator? = nil
  ) {
    self.supported = supported
    self.installed = installed
    self.enabled = enabled
    self.permissions = permissions
    self.permissionsReady = permissionsReady ?? (permissions.screenRecording && permissions.accessibility)
    self.hardwareEncoder = hardwareEncoder
    self.displays = displays
    self.activeController = activeController
    self.viewerCount = viewerCount
    self.agentOperator = agentOperator
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    supported = try container.decodeIfPresent(Bool.self, forKey: .supported) ?? false
    installed = try container.decodeIfPresent(Bool.self, forKey: .installed) ?? false
    enabled = try container.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
    let decodedPermissions =
      try container.decodeIfPresent(RemoteDesktopPermissions.self, forKey: .permissions)
      ?? RemoteDesktopPermissions()
    permissions = decodedPermissions
    permissionsReady =
      try container.decodeIfPresent(Bool.self, forKey: .permissionsReady)
      ?? (decodedPermissions.screenRecording && decodedPermissions.accessibility)
    hardwareEncoder = try container.decodeIfPresent(Bool.self, forKey: .hardwareEncoder) ?? false
    displays = try container.decodeIfPresent([RemoteDesktopDisplay].self, forKey: .displays) ?? []
    activeController = try container.decodeIfPresent(RemoteDesktopControllerInfo.self, forKey: .activeController)
    viewerCount = try container.decodeIfPresent(Int.self, forKey: .viewerCount) ?? 0
    agentOperator = try container.decodeIfPresent(RemoteDesktopAgentOperator.self, forKey: .agentOperator)
  }

  /// True when the host supports remote desktop, has the plugin installed, is enabled locally,
  /// and holds the required OS permissions.
  public var isReadyToConnect: Bool {
    supported && installed && enabled && permissionsReady
  }

  /// True when the host supports remote desktop but still requires local setup or authorization.
  public var needsHostSetup: Bool {
    supported && !isReadyToConnect
  }
}

/// Generation-checked host remote desktop availability state so a stale error from an earlier
/// connection never clears or marks unsupported the status read on a newer connection.
public struct RemoteDesktopStatusState: Equatable, Sendable {
  public private(set) var status: RemoteDesktopHostStatus?
  public private(set) var unsupported: Bool
  public private(set) var generation: Int?

  public init(status: RemoteDesktopHostStatus? = nil, unsupported: Bool = false, generation: Int? = nil) {
    self.status = status
    self.unsupported = unsupported
    self.generation = generation
  }

  /// Applies a status response only when its connection generation is still current.
  @discardableResult
  public mutating func apply(
    status: RemoteDesktopHostStatus,
    forGeneration requestGeneration: Int,
    currentGeneration: Int
  ) -> Bool {
    guard requestGeneration == currentGeneration else { return false }
    self.generation = requestGeneration
    self.status = status
    self.unsupported = !status.supported
    return true
  }

  /// Applies an unsupported/forbidden status failure only when its connection generation is still current.
  @discardableResult
  public mutating func markUnsupported(
    forGeneration requestGeneration: Int,
    currentGeneration: Int
  ) -> Bool {
    guard requestGeneration == currentGeneration else { return false }
    self.generation = nil
    self.status = nil
    self.unsupported = true
    return true
  }
}

/// What a host names in `capabilities` as it opens a viewer. Older hosts leave the list out, and one
/// that is damaged names nothing.
public struct RemoteDesktopCapabilities: Codable, Hashable, Sendable {
  /// Takes `clicks` on a `mouseButton` event.
  public static let clicks = "input.clicks"
  /// Delivers a `key` event with `literal: true` without swapping Ctrl and Command on macOS.
  public static let inputLiteral = "input.literal"
  public static let privacyScreen = "privacy.screen"
  public static let audioListen = "audio.listen"
  static let audioMute = "audio.mute"

  public var names: Set<String>

  public init(names: Set<String> = []) {
    self.names = names
  }

  public init(_ json: JSONValue?) {
    if case .array(let items)? = json {
      names = Set(items.compactMap(\.stringValue))
    } else {
      names = []
    }
  }

  public init(from decoder: any Decoder) throws {
    self.init(try? decoder.singleValueContainer().decode(JSONValue.self))
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(names.sorted())
  }

  public var countsClicks: Bool { names.contains(Self.clicks) }
  public var supportsLiteralInput: Bool { names.contains(Self.inputLiteral) }
}

/// Result returned by `remoteDesktop.open`.
public struct RemoteDesktopOpenResult: Codable, Hashable, Sendable {
  public var viewerId: String
  public var mode: RemoteDesktopMode
  var hasDisplayList = true
  public var displays: [RemoteDesktopDisplay]
  public var activeDisplayIndex: Int
  public var codec: RemoteDesktopCodec
  public var hardwareEncoder: Bool
  public var width: Int
  public var height: Int
  public var activeController: RemoteDesktopControllerInfo?
  public var capabilities: RemoteDesktopCapabilities

  enum CodingKeys: String, CodingKey {
    case viewerId, mode, displays, activeDisplayIndex, codec, hardwareEncoder, width, height, activeController
    case capabilities
  }

  public init(
    viewerId: String,
    mode: RemoteDesktopMode,
    displays: [RemoteDesktopDisplay],
    activeDisplayIndex: Int,
    codec: RemoteDesktopCodec,
    hardwareEncoder: Bool,
    width: Int,
    height: Int,
    activeController: RemoteDesktopControllerInfo? = nil,
    capabilities: RemoteDesktopCapabilities = RemoteDesktopCapabilities()
  ) {
    self.viewerId = viewerId
    self.mode = mode
    self.displays = displays
    self.activeDisplayIndex = activeDisplayIndex
    self.codec = codec
    self.hardwareEncoder = hardwareEncoder
    self.width = width
    self.height = height
    self.activeController = activeController
    self.capabilities = capabilities
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    viewerId = try container.decode(String.self, forKey: .viewerId)
    mode = try container.decodeIfPresent(RemoteDesktopMode.self, forKey: .mode) ?? .view
    let list = try container.decodeIfPresent([RemoteDesktopDisplay].self, forKey: .displays)
    hasDisplayList = list != nil
    displays = list ?? []
    activeDisplayIndex = try container.decodeIfPresent(Int.self, forKey: .activeDisplayIndex) ?? 0
    codec = try container.decodeIfPresent(RemoteDesktopCodec.self, forKey: .codec) ?? .h264
    hardwareEncoder = try container.decodeIfPresent(Bool.self, forKey: .hardwareEncoder) ?? false
    width = try container.decodeIfPresent(Int.self, forKey: .width) ?? 0
    height = try container.decodeIfPresent(Int.self, forKey: .height) ?? 0
    activeController = try container.decodeIfPresent(RemoteDesktopControllerInfo.self, forKey: .activeController)
    capabilities =
      try container.decodeIfPresent(RemoteDesktopCapabilities.self, forKey: .capabilities)
      ?? RemoteDesktopCapabilities()
  }
}

/// Result returned by `remoteDesktop.takeOver` and `remoteDesktop.setMode`.
public struct RemoteDesktopModeResult: Codable, Hashable, Sendable {
  public var mode: RemoteDesktopMode
  public var activeController: RemoteDesktopControllerInfo?

  public init(mode: RemoteDesktopMode, activeController: RemoteDesktopControllerInfo? = nil) {
    self.mode = mode
    self.activeController = activeController
  }
}

/// Result returned by `remoteDesktop.selectDisplay`.
public struct RemoteDesktopSelectDisplayResult: Codable, Hashable, Sendable {
  public var activeDisplayIndex: Int
  public var display: RemoteDesktopDisplay?

  public init(activeDisplayIndex: Int, display: RemoteDesktopDisplay) {
    self.activeDisplayIndex = activeDisplayIndex
    self.display = display
  }
}

/// Live host cursor position, visibility, and visual shape on the active display.
public struct RemoteDesktopCursorState: Codable, Hashable, Sendable {
  public enum Shape: String, Codable, Hashable, Sendable {
    case arrow
    case ibeam
    case pointingHand
    case crosshair
    case resizeHorizontal
    case resizeVertical

    public init(from decoder: any Decoder) throws {
      let raw = (try? decoder.singleValueContainer().decode(String.self)) ?? ""
      self = Self(rawValue: raw) ?? .arrow
    }
  }

  public var x: Double
  public var y: Double
  public var visible: Bool
  public var shape: Shape
  public var image: String?

  public init(x: Double, y: Double, visible: Bool = true, shape: Shape = .arrow, image: String? = nil) {
    self.x = Self.clampUnit(x)
    self.y = Self.clampUnit(y)
    self.visible = visible
    self.shape = shape
    self.image = image
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    x = Self.clampUnit(try container.decodeIfPresent(Double.self, forKey: .x) ?? 0.5)
    y = Self.clampUnit(try container.decodeIfPresent(Double.self, forKey: .y) ?? 0.5)
    visible = try container.decodeIfPresent(Bool.self, forKey: .visible) ?? true
    shape = try container.decodeIfPresent(Shape.self, forKey: .shape) ?? .arrow
    image = RemoteDesktopCursorImage.identifier(try? container.decode(JSONValue.self, forKey: .image))
  }

  /// Whether the phone draws the pointer over the picture. `steering` is true where a finger moves it
  /// as on a trackpad; `inPicture` while the host's frames carry a pointer of their own. A steered
  /// pointer stays in view even when the host reports its own hidden, as Windows does with no mouse
  /// plugged in.
  public func isDrawn(steering: Bool, inPicture: Bool) -> Bool {
    steering || (visible && !inPicture)
  }

  private static func clampUnit(_ value: Double) -> Double {
    value.isFinite ? min(1, max(0, value)) : 0.5
  }
}

/// Keyboard modifier flags attached to key presses or mouse clicks.
public enum RemoteDesktopModifier: String, Codable, Hashable, Sendable, CaseIterable {
  case meta
  case ctrl
  case alt
  case shift

  /// The modifiers held on an external keyboard, as the computer's own: the Ctrl of a Windows
  /// keyboard is a Mac's Command, and an Apple keyboard's Command is Ctrl anywhere else. With both
  /// held they stay as they are. The keys the phone draws are already the computer's.
  public static func fromKeyboard(_ held: [Self], hostIsMacOS: Bool) -> [Self] {
    let main: Self = hostIsMacOS ? .meta : .ctrl
    let other: Self = hostIsMacOS ? .ctrl : .meta
    guard !held.contains(main) else { return held }
    return held.map { $0 == other ? main : $0 }
  }
}

/// Input event sent via `remoteDesktop.input`.
public enum RemoteDesktopInputEvent: Hashable, Sendable {
  public enum MouseButton: String, Codable, Hashable, Sendable {
    case left
    case right
    case middle
  }

  public enum MouseAction: String, Codable, Hashable, Sendable {
    case down
    case up
    case click
    case doubleClick
  }

  public enum KeyAction: String, Codable, Hashable, Sendable {
    case down
    case up
    case press
  }

  /// Normalized `[0.0, 1.0]` pointer position on the active display.
  case mouseMove(x: Double, y: Double)
  /// Relative logical-point delta for mobile trackpad mode.
  case mouseMoveRel(dx: Double, dy: Double)
  /// Mouse button transition at an optional normalized position with optional modifiers. `clicks` is
  /// which click in a row this is, 1 to 9, and only for a host with `input.clicks`.
  case mouseButton(
    button: MouseButton,
    action: MouseAction,
    x: Double? = nil,
    y: Double? = nil,
    modifiers: [RemoteDesktopModifier] = [],
    clicks: Int? = nil
  )
  /// Scroll wheel delta in logical pixels at an optional normalized position.
  case wheel(deltaX: Double, deltaY: Double, x: Double? = nil, y: Double? = nil)
  /// Standard W3C `KeyboardEvent.code` transition with optional modifiers.
  /// `literal` is sent only when true, keeping Ctrl unmapped on macOS hosts with `input.literal`.
  case key(code: String, action: KeyAction, modifiers: [RemoteDesktopModifier] = [], literal: Bool = false)
  /// Atomic Unicode text injection (e.g. IME sentences or dictation).
  case text(String)

  public var json: JSONValue {
    switch self {
    case .mouseMove(let x, let y):
      return [
        "kind": "mouseMove",
        "x": .double(Self.clampUnit(x)),
        "y": .double(Self.clampUnit(y)),
      ]
    case .mouseMoveRel(let dx, let dy):
      return [
        "kind": "mouseMoveRel",
        "dx": .double(Self.finite(dx)),
        "dy": .double(Self.finite(dy)),
      ]
    case .mouseButton(let button, let action, let x, let y, let modifiers, let clicks):
      var object: JSONObject = [
        "kind": "mouseButton",
        "button": .string(button.rawValue),
        "action": .string(action.rawValue),
      ]
      if let x, let y {
        object["x"] = .double(Self.clampUnit(x))
        object["y"] = .double(Self.clampUnit(y))
      }
      if !modifiers.isEmpty {
        object["modifiers"] = .array(modifiers.map { .string($0.rawValue) })
      }
      if let clicks { object["clicks"] = .int(clicks) }
      return .object(object)
    case .wheel(let deltaX, let deltaY, let x, let y):
      var object: JSONObject = [
        "kind": "wheel",
        "deltaX": .double(Self.finite(deltaX)),
        "deltaY": .double(Self.finite(deltaY)),
      ]
      if let x, let y {
        object["x"] = .double(Self.clampUnit(x))
        object["y"] = .double(Self.clampUnit(y))
      }
      return .object(object)
    case .key(let code, let action, let modifiers, let literal):
      var object: JSONObject = [
        "kind": "key",
        "code": .string(code),
        "action": .string(action.rawValue),
      ]
      if !modifiers.isEmpty {
        object["modifiers"] = .array(modifiers.map { .string($0.rawValue) })
      }
      if literal {
        object["literal"] = .bool(true)
      }
      return .object(object)
    case .text(let value):
      return [
        "kind": "text",
        "text": .string(value),
      ]
    }
  }

  private static func clampUnit(_ value: Double) -> Double {
    value.isFinite ? min(1, max(0, value)) : 0
  }

  private static func finite(_ value: Double) -> Double {
    value.isFinite ? value : 0
  }
}

/// One decoded frame message from a `remoteDesktop.frame` event.
public struct RemoteDesktopFrame: Hashable, Sendable {
  public enum Kind: String, Hashable, Sendable {
    /// ISO/IEC 14496-15 AVCDecoderConfigurationRecord (`avcC`).
    case config
    /// 4-byte big-endian length-prefixed AVCC IDR access unit.
    case key
    /// 4-byte big-endian length-prefixed AVCC non-IDR access unit.
    case delta
    /// Complete baseline JPEG image payload.
    case jpeg
  }

  public var viewerId: String
  public var kind: Kind
  public var displayIndex: Int
  public var seq: Int
  public var timestampUs: Int64
  public var width: Int
  public var height: Int
  public var cursorIncluded: Bool
  public var hardwareEncoded: Bool
  public var data: Data

  public init(
    viewerId: String,
    kind: Kind,
    displayIndex: Int,
    seq: Int,
    timestampUs: Int64,
    width: Int,
    height: Int,
    cursorIncluded: Bool = true,
    hardwareEncoded: Bool = false,
    data: Data
  ) {
    self.viewerId = viewerId
    self.kind = kind
    self.displayIndex = displayIndex
    self.seq = seq
    self.timestampUs = timestampUs
    self.width = width
    self.height = height
    self.cursorIncluded = cursorIncluded
    self.hardwareEncoded = hardwareEncoded
    self.data = data
  }
}

/// Non-blocking host notice codes emitted during a remote desktop session.
public enum RemoteDesktopNoticeCode: String, Codable, Hashable, Sendable {
  case uipiBlocked = "uipi_blocked"
  case uipiCleared = "uipi_cleared"
  case permissionLost = "permission_lost"
  case encoderFallback = "encoder_fallback"
  case screenSaverViewOnly = "screen_saver_view_only"
  case screenSaverProtected = "screen_saver_protected"
  case screenSaverActive = "screen_saver_active"
  case screenSaverCleared = "screen_saver_cleared"
  case screenLocked = "screen_locked"
  case screenUnlocked = "screen_unlocked"
  case displayWaiting = "display_waiting"
  case displayReady = "display_ready"
  case displayAsleep = "display_asleep"
  case noActiveDisplay = "no_active_display"
  case captureFailed = "capture_failed"
  case privacyCovered = "privacy_covered"
  case privacyUncovered = "privacy_uncovered"
  case unknown

  /// How long a notice this version does not know stays: it cannot tell which later one ends it.
  public static let unknownStays: Duration = .seconds(10)

  /// The earlier notices this one ends. Nil for a notice that says something itself.
  private var ends: [RemoteDesktopNoticeCode]? {
    switch self {
    case .uipiCleared: [.uipiBlocked]
    case .screenSaverCleared: [.screenSaverViewOnly, .screenSaverProtected, .screenSaverActive]
    case .screenUnlocked: [.screenLocked]
    case .displayReady: [.displayWaiting, .displayAsleep, .noActiveDisplay, .captureFailed]
    default: nil
    }
  }

  /// Whether a picture shown after it ends it too, as the notice that ends it may never come.
  public var endsWithPicture: Bool {
    self == .screenLocked || Self.displayReady.ends?.contains(self) == true
  }

  public var offersRetry: Bool { self == .captureFailed || self == .noActiveDisplay || self == .permissionLost }

  /// Only a successful open retires the previous viewer's permission and lock notices.
  public static func viewerReady(
    _ viewer: String, previous: String?, showing code: Self?, repeated: inout Set<String>
  ) -> Effect {
    guard viewer != previous else { return .keep }
    repeated.remove(Self.permissionLost.rawValue)
    return code == .permissionLost || code == .screenLocked ? .clear : .keep
  }

  /// Whether the user was already told this before the picture went and it is on its way back. A lock
  /// or a wait is about the new picture, so it is told each time.
  public func isRepeat(_ rawCode: String, of repeated: inout Set<String>) -> Bool {
    repeated.remove(rawCode) != nil && self != .screenLocked && self != .displayWaiting
  }

  public func pictureMessage(hasControl: Bool) -> String? {
    switch self {
    case .displayAsleep:
      hasControl
        ? t("The display is asleep. Tap Wake to continue.")
        : t("The display is asleep. The picture returns when it wakes.")
    case .noActiveDisplay:
      t("No display is on at that computer. Connect one or open the lid, and the picture will appear.")
    case .permissionLost: HostMessage("rd_permissions_missing").text
    case .captureFailed:
      t("That computer can’t capture its screen right now. Retrying automatically.")
    default: nil
    }
  }

  /// What a viewer does with the notice it shows once this one arrives.
  public enum Effect: Hashable, Sendable {
    case show
    /// Shown in general words, and taken away after `unknownStays`.
    case showBriefly
    case clear, keep
  }

  public func effect(on shown: RemoteDesktopNoticeCode?, message: String) -> Effect {
    if self == .privacyCovered || self == .privacyUncovered { return .keep }
    if self == .displayWaiting, shown?.offersRetry == true || shown == .displayAsleep { return .keep }
    if let ends { return shown.map(ends.contains) == true ? .clear : .keep }
    guard self == .unknown else { return .show }
    // Without a message it most likely ends another. With one it says something, but not more than a
    // notice the user can read.
    let isBlank = message.allSatisfy(\.isWhitespace)
    return isBlank || (shown != nil && shown != .unknown) ? .keep : .showBriefly
  }

  /// Whether it still says something once the screen has ended: a permission taken away can be why
  /// it did. The rest are about a picture that is gone.
  public var staysAfterEnd: Bool { self == .permissionLost }
}

/// A brief message can expire while the condition underneath changes or ends.
public struct RemoteDesktopNotices<Notice: Identifiable> {
  public var current: Notice? {
    didSet { if current != nil { brief = nil } }
  }
  public var brief: Notice?
  public var visible: Notice? { brief ?? current }

  public init() {}

  public mutating func dismiss(_ id: Notice.ID) {
    guard visible?.id == id else { return }
    if brief != nil { brief = nil } else { current = nil }
  }
}

/// Whether the pointer is drawn on this device rather than in the picture, as the user chose here
/// for every computer.
public enum RemoteDesktopPointerPreference {
  static let key = "remoteDesktopDrawsPointer"

  public static func current(in defaults: UserDefaults = .standard) -> Bool {
    defaults.object(forKey: key) as? Bool ?? true
  }

  public static func store(_ drawsHere: Bool, in defaults: UserDefaults = .standard) {
    defaults.set(drawsHere, forKey: key)
  }
}

/// The line under the computer's name: how fast its screen comes.
public enum RemoteDesktopMetricsLine {
  /// Nil when there is nothing to say of the speed, as once the screen has ended. `connecting`
  /// stands in for the frame rate until there is one. Decode time belongs only in the details.
  public static func text(
    ended: Bool, rttMs: Double?, decodeMs _: Double? = nil, fps: Double?, connecting: String? = nil, jpeg: Bool = false
  ) -> String? {
    guard !ended else { return nil }
    var parts: [String] = []
    if let ms = rttMs, ms.isFinite, ms >= 0 {
      parts.append(String(format: "%.0f ms", max(1, ms.rounded())))
    }
    if let fps, fps.isFinite, fps > 0 {
      parts.append(String(format: "%.0f fps", fps.rounded()))
    } else if let connecting {
      parts.append(connecting)
    }
    if jpeg { parts.append("JPEG") }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
  }
}

/// Decides whether a remote desktop stream should open again when the host connection recovers.
public enum RemoteDesktopReconnectPolicy {
  /// Returns `true` only for a started stream that has not ended (`closed`, `restricted`, or
  /// `failed`), keeping ended screens stopped until the user reconnects explicitly.
  public static func shouldOpenOnConnect(
    started: Bool,
    ended: Bool,
    hasBinarySession: Bool,
    hasViewerId: Bool,
    hasRenderedFrame: Bool,
    usingLegacyRpc: Bool
  ) -> Bool {
    guard started, !ended else { return false }
    if !hasBinarySession && (!hasViewerId || !hasRenderedFrame) {
      return true
    }
    return usingLegacyRpc
  }
}

/// Reasons a host closed an active remote desktop viewer session.
public enum RemoteDesktopCloseReason: String, CaseIterable, Codable, Hashable, Sendable {
  case hostDisconnected = "host_disconnected"
  case kickedByOwner = "kicked_by_owner"
  case pluginStopped = "plugin_stopped"
  case disabled
  case unknown

  /// What a computer closed the streams of a picture for, or nil when it named nothing. Its goodbye
  /// says the same, but on a line full of the picture that is lost with its stream.
  init?(closing error: HostRequestError?) {
    guard let word = error?.message.wholeMatch(of: /Closed: (\w+)/)?.1 else { return nil }
    self = Self(rawValue: String(word)) ?? .unknown
  }
}

/// Server-pushed `remoteDesktop.*` events on the host channel.
public enum RemoteDesktopEvent: Hashable, Sendable {
  case status(RemoteDesktopHostStatus)
  case frame(RemoteDesktopFrame)
  case cursor(viewerId: String, cursor: RemoteDesktopCursorState)
  case displays(viewerId: String, displays: [RemoteDesktopDisplay], activeDisplayIndex: Int)
  case modeChanged(viewerId: String, mode: RemoteDesktopMode, activeController: RemoteDesktopControllerInfo?)
  case notice(viewerId: String, code: RemoteDesktopNoticeCode, rawCode: String, message: String, afterSeq: Int? = nil)
  case stats(viewerId: String, stats: RemoteDesktopSessionStats)
  case closed(viewerId: String, reason: RemoteDesktopCloseReason, rawReason: String)
  case other(type: String)

  public struct Malformed: Error, Hashable, Sendable {
    public var type: String
  }

  /// Whether an event type belongs to the remote desktop domain.
  public static func isRemoteDesktopEvent(_ type: String) -> Bool {
    type.hasPrefix("remoteDesktop.")
  }

  /// Viewer identifier for viewer-scoped events, or `nil` for host-wide status/unknown events.
  public var viewerId: String? {
    switch self {
    case .frame(let frame):
      frame.viewerId
    case .cursor(let viewerId, _),
      .displays(let viewerId, _, _),
      .modeChanged(let viewerId, _, _),
      .notice(let viewerId, _, _, _, _),
      .stats(let viewerId, _),
      .closed(let viewerId, _, _):
      viewerId
    case .status, .other:
      nil
    }
  }

  /// Decodes a `remoteDesktop.*` JSON event. Frame payloads accept both binary `$bytes` channel
  /// values and standard base64 strings seamlessly.
  public init(json: JSONValue) throws {
    let type = json["type"]?.stringValue ?? ""
    switch type {
    case "remoteDesktop.status":
      guard let status = try? (json["status"] ?? .null).decode(as: RemoteDesktopHostStatus.self) else {
        throw Malformed(type: type)
      }
      self = .status(status)

    case "remoteDesktop.frame":
      let field = json["data"]
      guard
        let viewerId = json["viewerId"]?.stringValue,
        let kind = json["kind"]?.stringValue.flatMap(RemoteDesktopFrame.Kind.init(rawValue:)),
        let seq = json["seq"]?.intValue,
        let data = field?.bytesValue ?? field?.stringValue.flatMap({ Data(base64Encoded: $0) })
      else {
        throw Malformed(type: type)
      }
      let displayIndex = json["displayIndex"]?.intValue ?? 0
      let timestampUs: Int64 =
        if let int = json["timestampUs"]?.intValue {
          Int64(int)
        } else if let number = json["timestampUs"]?.numberValue, number.isFinite {
          Int64(number)
        } else {
          0
        }
      let width = json["width"]?.intValue ?? 0
      let height = json["height"]?.intValue ?? 0
      let cursorIncluded = json["cursorIncluded"]?.boolValue ?? true
      let hardwareEncoded = json["hardwareEncoded"]?.boolValue ?? false
      self = .frame(
        RemoteDesktopFrame(
          viewerId: viewerId,
          kind: kind,
          displayIndex: displayIndex,
          seq: seq,
          timestampUs: timestampUs,
          width: width,
          height: height,
          cursorIncluded: cursorIncluded,
          hardwareEncoded: hardwareEncoded,
          data: data
        ))

    case "remoteDesktop.cursor":
      guard
        let viewerId = json["viewerId"]?.stringValue,
        let x = json["x"]?.numberValue,
        let y = json["y"]?.numberValue
      else {
        throw Malformed(type: type)
      }
      let visible = json["visible"]?.boolValue ?? true
      let shape = json["shape"]?.stringValue.flatMap(RemoteDesktopCursorState.Shape.init(rawValue:)) ?? .arrow
      self = .cursor(
        viewerId: viewerId,
        cursor: RemoteDesktopCursorState(x: x, y: y, visible: visible, shape: shape)
      )

    case "remoteDesktop.displays":
      guard
        let viewerId = json["viewerId"]?.stringValue,
        case .array(let rawDisplays)? = json["displays"]
      else {
        throw Malformed(type: type)
      }
      let displays = rawDisplays.compactMap { try? $0.decode(as: RemoteDesktopDisplay.self) }
      let activeDisplayIndex = json["activeDisplayIndex"]?.intValue ?? 0
      self = .displays(viewerId: viewerId, displays: displays, activeDisplayIndex: activeDisplayIndex)

    case "remoteDesktop.modeChanged":
      guard
        let viewerId = json["viewerId"]?.stringValue,
        let mode = json["mode"]?.stringValue.flatMap(RemoteDesktopMode.init(rawValue:))
      else {
        throw Malformed(type: type)
      }
      let controller: RemoteDesktopControllerInfo? =
        if let raw = json["activeController"], raw != .null {
          try? raw.decode(as: RemoteDesktopControllerInfo.self)
        } else {
          nil
        }
      self = .modeChanged(viewerId: viewerId, mode: mode, activeController: controller)

    case "remoteDesktop.notice":
      guard let viewerId = json["viewerId"]?.stringValue, let rawCode = json["code"]?.stringValue else {
        throw Malformed(type: type)
      }
      let code = RemoteDesktopNoticeCode(rawValue: rawCode) ?? .unknown
      let message = json["message"]?.stringValue ?? ""
      self = .notice(
        viewerId: viewerId, code: code, rawCode: rawCode, message: message, afterSeq: json["afterSeq"]?.intValue)

    case "remoteDesktop.stats":
      guard let viewerId = json["viewerId"]?.stringValue,
        let stats = try? (json["stats"] ?? .null).decode(as: RemoteDesktopSessionStats.self)
      else {
        throw Malformed(type: type)
      }
      self = .stats(viewerId: viewerId, stats: stats)

    case "remoteDesktop.closed":
      guard let viewerId = json["viewerId"]?.stringValue else {
        throw Malformed(type: type)
      }
      let rawReason = json["reason"]?.stringValue ?? ""
      let reason = RemoteDesktopCloseReason(rawValue: rawReason) ?? .unknown
      self = .closed(viewerId: viewerId, reason: reason, rawReason: rawReason)

    default:
      self = .other(type: type)
    }
  }
}

// MARK: - Stream Flow Control

/// Gates H.264 frames so delta frames wait for a keyframe after start, reconfigure, or decode error.
public struct RemoteDesktopFrameGate: Sendable {
  private static let untimedWaitUs: Int64 = 3_000_000
  public enum Step: Hashable, Sendable {
    /// New `avcC` configuration record: rebuild the VideoToolbox decoder.
    case configure
    /// Decodable H.264 access unit (IDR keyframe or valid delta).
    case decode
    /// Fallback baseline JPEG frame.
    case jpeg
    /// Delta arrived before a keyframe: skip decoding but still acknowledge.
    case skip
  }

  public private(set) var waitingForKey = true
  /// Configuration or a failed decode must not hide another display's queued or shown frame.
  public private(set) var earlyIndices: Set<Int> = []
  private var lastCaptureUs: Int64 = 0
  private var captureOffsetUs: Int64?

  public init() {}

  /// Carry the display generation and rendering decision through the asynchronous decoder.
  public struct Job: Sendable {
    public let step: Step
    public let generation: Int
    public let dropStaleDisplay: Bool
  }

  public mutating func receive(
    _ frame: RemoteDesktopFrame, display: RemoteDesktopDisplaySwitch, showingJPEG: Bool, atUs: Int64 = 0,
    requestKeyframe: (Duration) -> Void = { _ in }
  ) -> Job? {
    guard display.accepts(frame) else { return nil }
    // A keyframe can be prefixed with a configuration recorded much earlier.
    if frame.kind != .config && !fresh(frame.timestampUs, received: max(0, atUs), display: display) {
      if display.needsPicture, let loss = display.lostAtUs {
        let wait = frame.timestampUs == 0 ? Self.untimedWaitUs + 1 - (max(0, atUs) - loss) : 0
        requestKeyframe(.microseconds(wait))
      }
      return nil
    }
    if !display.hasTarget { earlyIndices.insert(frame.displayIndex) }
    // A skipped enqueue still reports a successful decode. The first H.264 image must actually
    // replace what is on screen, including a JPEG covering the video layer.
    return Job(
      step: admit(frame.kind), generation: display.generation, dropStaleDisplay: !display.needsPicture && !showingJPEG)
  }

  /// As on the desktop, estimate the capture clock from the shortest transit on this connection.
  /// Only a display loss sets a cutoff. A restarted capture clock starts a new estimate.
  private mutating func fresh(_ capture: Int64, received: Int64, display: RemoteDesktopDisplaySwitch) -> Bool {
    let offset = captureOffsetUs
    let previous = lastCaptureUs
    let restarted = capture > 0 && capture < previous
    if capture > 0 {
      lastCaptureUs = capture
      let gap = received - capture
      captureOffsetUs = restarted ? gap : min(offset ?? gap, gap)
    }
    guard let loss = display.lostAtUs, loss > 0 else { return true }
    if capture == 0 { return received - loss > Self.untimedWaitUs }
    // A first or restarted clock supplies a baseline, not evidence about that same frame.
    // Keep checking through skipped deltas and failed decodes until rendered() clears the cutoff.
    guard let offset, capture > previous else { return false }
    return capture - loss > -offset
  }

  public mutating func admit(_ kind: RemoteDesktopFrame.Kind) -> Step {
    switch kind {
    case .config:
      waitingForKey = true
      return .configure
    case .jpeg:
      return .jpeg
    case .key:
      waitingForKey = false
      return .decode
    case .delta:
      return waitingForKey ? .skip : .decode
    }
  }

  /// Marks decoder state lost (e.g. after a decode failure, resume, or display switch).
  public mutating func lost() {
    waitingForKey = true
  }
}

/// Coalesces per-frame acknowledgements so at most one ACK waits in flight with the newest sequence
/// number and decode duration.
public struct RemoteDesktopAcks: Sendable {
  public struct Pending: Hashable, Sendable {
    public var seq: Int
    public var decodeMs: Double?

    public init(seq: Int, decodeMs: Double? = nil) {
      self.seq = seq
      self.decodeMs = decodeMs
    }
  }

  private var waiting: Pending?

  public init() {}

  /// Records a completed or skipped frame; returns `true` when the caller should schedule a flush.
  public mutating func done(seq: Int, decodeMs: Double? = nil) -> Bool {
    let shouldSchedule = waiting == nil
    waiting = Pending(seq: seq, decodeMs: decodeMs)
    return shouldSchedule
  }

  /// Pops the latest pending acknowledgement once.
  public mutating func take() -> Pending? {
    defer { waiting = nil }
    return waiting
  }

  /// Clears any pending acknowledgement (e.g. on reconnect or stream close).
  public mutating func reset() {
    waiting = nil
  }
}

/// Ordered input queue that coalesces back-to-back pointer moves and scroll wheels without dropping
/// button clicks, key events, or Unicode text.
public struct RemoteDesktopInputQueue: Sendable {
  private var waiting: [RemoteDesktopInputEvent] = []
  private var sentKeys: Set<String> = []

  public init() {}

  public var isEmpty: Bool { waiting.isEmpty }
  public var count: Int { waiting.count }

  public mutating func add(_ event: RemoteDesktopInputEvent) {
    switch event {
    case .mouseMove:
      if case .mouseMove? = waiting.last {
        waiting[waiting.count - 1] = event
        return
      }
    case .mouseMoveRel(let dx, let dy):
      if case .mouseMoveRel(let prevDx, let prevDy)? = waiting.last {
        waiting[waiting.count - 1] = .mouseMoveRel(dx: prevDx + dx, dy: prevDy + dy)
        return
      }
    case .wheel(let dx, let dy, let x, let y):
      // Preserve both steps when their sum would be rejected as a single oversized wheel.
      if case .wheel(let prevDx, let prevDy, let prevX, let prevY)? = waiting.last, prevX == x, prevY == y,
        abs(prevDx + dx) <= RemoteDesktopScroll.longestStep, abs(prevDy + dy) <= RemoteDesktopScroll.longestStep
      {
        waiting[waiting.count - 1] = .wheel(deltaX: prevDx + dx, deltaY: prevDy + dy, x: x, y: y)
        return
      }
    case .mouseButton, .key, .text:
      break
    }
    waiting.append(event)
  }

  /// A picture can go away while an earlier request is still being sent.
  public mutating func next(canControl: Bool = true) -> RemoteDesktopInputEvent? {
    while !waiting.isEmpty {
      let event = waiting.removeFirst()
      switch event {
      case .key(let code, .down, _, _) where canControl:
        sentKeys.insert(code)
        return event
      case .key(let code, .up, _, _):
        sentKeys.remove(code)
        return event
      case .mouseButton(_, .up, _, _, _, _): return event
      default: if canControl { return event }
      }
    }
    return nil
  }

  /// Discard only the unmatched tail. A queued up belongs to an earlier, complete pair.
  public mutating func releaseKeyboardKeys(_ releases: [RemoteDesktopInputEvent]) -> [RemoteDesktopInputEvent] {
    releases.filter { event in
      guard case .key(let code, .up, _, _) = event else { return false }
      for index in waiting.indices.reversed() {
        guard case .key(let key, let edge, _, _) = waiting[index], key == code else { continue }
        if edge == .up { return false }
        if edge == .down { waiting.remove(at: index) }
      }
      return sentKeys.contains(code)
    }
  }

  public mutating func clear() {
    waiting.removeAll()
    sentKeys.removeAll()
  }
}

// MARK: - Sticky Modifiers State Machine

/// State machine for mobile toolbar modifier keys (`meta`, `ctrl`, `alt`, `shift`):
/// - Single tap arms a modifier for the next key press or click, then auto-releases it.
/// - Double tap (or explicit lock) locks the modifier until tapped again.
public struct RemoteDesktopStickyModifiers: Hashable, Sendable {
  public enum State: Hashable, Sendable {
    case off
    case armed
    case locked
  }

  /// Maximum interval in seconds between two taps on the same modifier to promote armed -> locked.
  public static let doubleTapWindow: TimeInterval = 0.35

  private var states: [RemoteDesktopModifier: State] = [:]
  private var lastTapTimestamps: [RemoteDesktopModifier: TimeInterval] = [:]

  public init() {}

  public func state(for modifier: RemoteDesktopModifier) -> State {
    states[modifier] ?? .off
  }

  /// Active modifiers in canonical order.
  public var activeModifiers: [RemoteDesktopModifier] {
    RemoteDesktopModifier.allCases.filter { state(for: $0) != .off }
  }

  public var hasActiveModifiers: Bool {
    RemoteDesktopModifier.allCases.contains { state(for: $0) != .off }
  }

  /// Handles a tap on `modifier` at monotonic timestamp `now` (seconds).
  /// - `.off` -> `.armed`
  /// - `.armed` within `doubleTapWindow` -> `.locked`
  /// - `.armed` after `doubleTapWindow` -> `.off`
  /// - `.locked` -> `.off`
  public mutating func tap(_ modifier: RemoteDesktopModifier, at now: TimeInterval) {
    let current = state(for: modifier)
    switch current {
    case .off:
      states[modifier] = .armed
      lastTapTimestamps[modifier] = now
    case .armed:
      if let previous = lastTapTimestamps[modifier], now - previous >= 0, now - previous <= Self.doubleTapWindow {
        states[modifier] = .locked
        lastTapTimestamps[modifier] = nil
      } else {
        states[modifier] = .off
        lastTapTimestamps[modifier] = nil
      }
    case .locked:
      states[modifier] = .off
      lastTapTimestamps[modifier] = nil
    }
  }

  /// Explicitly locks `modifier` until tapped again.
  public mutating func lock(_ modifier: RemoteDesktopModifier) {
    states[modifier] = .locked
    lastTapTimestamps[modifier] = nil
  }

  /// Returns currently active modifiers and auto-releases any one-shot `.armed` modifiers while
  /// preserving `.locked` modifiers.
  public mutating func consumeForInput() -> [RemoteDesktopModifier] {
    let active = activeModifiers
    for modifier in RemoteDesktopModifier.allCases where states[modifier] == .armed {
      states[modifier] = .off
      lastTapTimestamps[modifier] = nil
    }
    return active
  }

  /// Resets all modifiers to `.off`.
  public mutating func clear() {
    states.removeAll()
    lastTapTimestamps.removeAll()
  }
}

// MARK: - Trackpad Acceleration & Viewport Math

/// Pure coordinate math for mobile trackpad acceleration and normalized cursor updates.
public enum RemoteDesktopTrackpadMath {
  /// Applies a smooth nonlinear acceleration curve to a finger drag delta `(dx, dy)` in screen
  /// points over elapsed time `dt` (seconds):
  /// - Slow movements stay precise (gain ~0.9x) for small desktop controls.
  /// - Fast flicks accelerate smoothly up to ~3.0x to cross wide monitors comfortably.
  public static func acceleratedDelta(
    dx: Double,
    dy: Double,
    dt: Double,
    sensitivity: Double = 1.0
  ) -> (dx: Double, dy: Double) {
    guard dx.isFinite, dy.isFinite, sensitivity.isFinite, sensitivity > 0 else { return (0, 0) }
    let distance = hypot(dx, dy)
    guard distance > 0 else { return (0, 0) }

    let clampedDt = dt.isFinite ? max(0.004, min(dt, 0.25)) : (1.0 / 60.0)
    let speed = distance / clampedDt  // points per second

    // Smooth S-curve from 0.9x at precision speeds (<= 80 pt/s) up to 3.0x at fast flicks (>= 900 pt/s).
    let lowSpeed = 80.0
    let highSpeed = 900.0
    let t = min(1.0, max(0.0, (speed - lowSpeed) / (highSpeed - lowSpeed)))
    let smoothT = t * t * (3.0 - 2.0 * t)
    let gain = (0.9 + smoothT * 2.1) * sensitivity
    return (dx * gain, dy * gain)
  }

  /// Advances a normalized `[0, 1]` cursor by a logical-point delta on a display of logical size
  /// `(logicalWidth, logicalHeight)` and clamps the result into `[0, 1]`.
  public static func advanceCursor(
    x: Double,
    y: Double,
    dx: Double,
    dy: Double,
    logicalWidth: Double,
    logicalHeight: Double
  ) -> (x: Double, y: Double) {
    let safeW = logicalWidth.isFinite && logicalWidth > 0 ? logicalWidth : 1920.0
    let safeH = logicalHeight.isFinite && logicalHeight > 0 ? logicalHeight : 1080.0
    let nextX = (x.isFinite ? x : 0.5) + (dx.isFinite ? dx : 0) / safeW
    let nextY = (y.isFinite ? y : 0.5) + (dy.isFinite ? dy : 0) / safeH
    return (min(1.0, max(0.0, nextX)), min(1.0, max(0.0, nextY)))
  }
}

/// Pure state machine synchronizing the local virtual trackpad cursor with authoritative host
/// `cursor.state` events across relative trackpad moves, clicks, RTT-delayed echoes, zoom changes,
/// display switches, and reconnects.
///
/// Trackpad deltas advance the local normalized `[0, 1]` cursor (with zoom-aware scaling) and emit
/// exact normalized target coordinates for absolute `mouseMove(x, y)` / `mouseButton(..., x, y)`
/// injection, eliminating cumulative relative-delta drift caused by host async event races, integer
/// rounding, logical-size mismatches, or edge clamping.
public struct RemoteDesktopTrackpadCursorSync: Hashable, Sendable {
  /// Outcome returned when processing an inbound host `cursor.state` update.
  public enum HostCursorOutcome: Hashable, Sendable {
    /// Local cursor state (including position) was updated immediately from the host.
    case applied
    /// Shape/visibility updated; position was intentionally held (active drag or converged echo).
    case suppressed
    /// Shape/visibility updated; a divergent host position arrived during the RTT settling window
    /// and should be reconciled after `after` seconds if no confirming echo arrives first.
    case deferredReconciliation(after: TimeInterval)
  }

  /// Minimum RTT settling window (seconds) after a local pointer command.
  public static let minHoldOffSeconds: TimeInterval = 0.18
  /// Maximum RTT settling window (seconds) so host-side clamps/warps still reconcile promptly.
  public static let maxHoldOffSeconds: TimeInterval = 1.2
  /// Normalized Euclidean tolerance within which a host echo is treated as converged with the
  /// local pointer target (absorbs 1-pixel display normalization and cursor hotspot bitmap offsets
  /// without visibly jittering the local overlay).
  public static let convergenceTolerance: Double = 0.015

  /// Prediction moves the hotspot only. Visibility and shape belong to the last host report.
  public private(set) var cursor: RemoteDesktopCursorState
  public private(set) var isInteracting = false
  public private(set) var hasLocalControl = false
  public private(set) var lastLocalInputTime: TimeInterval?
  public private(set) var lastHostPosition: RemoteDesktopViewport.Point?
  public private(set) var pendingRemoteReconciliation: RemoteDesktopCursorState?

  public init(
    cursor: RemoteDesktopCursorState = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)
  ) {
    self.cursor = cursor
  }

  /// Computes the dynamic RTT-aware hold-off window (seconds) during which stale in-flight host
  /// cursor echoes from prior moves are suppressed from snapping the local cursor backwards.
  public static func holdOffDuration(rttMs: Double?) -> TimeInterval {
    guard let rttMs, rttMs.isFinite, rttMs > 0 else {
      return minHoldOffSeconds
    }
    let scaled = (rttMs / 1000.0) * 1.5 + 0.08
    return min(maxHoldOffSeconds, max(minHoldOffSeconds, scaled))
  }

  /// Marks the start of an active continuous trackpad drag gesture.
  public mutating func beginInteraction() {
    isInteracting = true
    pendingRemoteReconciliation = nil
  }

  /// Marks the end of an active continuous trackpad drag gesture and anchors the settling window.
  public mutating func endInteraction(at now: TimeInterval) {
    isInteracting = false
    if hasLocalControl, now.isFinite {
      lastLocalInputTime = now
    }
  }

  /// Applies an incremental trackpad touch delta `(dx, dy)` in screen points over `dt` seconds,
  /// scales sensitivity inversely with `zoomScale` (`>= 1.0`) for fine zoomed control, updates the
  /// normalized `[0, 1]` virtual cursor, and returns the exact normalized coordinates to transmit
  /// via `.mouseMove(x:y:)`.
  public mutating func applyTrackpadDelta(
    dx: Double,
    dy: Double,
    dt: Double,
    logicalWidth: Double,
    logicalHeight: Double,
    zoomScale: Double = 1.0,
    sensitivity: Double = 1.0,
    at now: TimeInterval
  ) -> RemoteDesktopViewport.Point? {
    guard sensitivity.isFinite, sensitivity > 0 else { return nil }
    let safeZoom = zoomScale.isFinite ? max(RemoteDesktopViewport.minScale, zoomScale) : RemoteDesktopViewport.minScale
    let accelerated = RemoteDesktopTrackpadMath.acceleratedDelta(
      dx: dx,
      dy: dy,
      dt: dt,
      sensitivity: sensitivity / safeZoom
    )
    guard accelerated.dx != 0 || accelerated.dy != 0 else { return nil }
    let projected = RemoteDesktopTrackpadMath.advanceCursor(
      x: cursor.x,
      y: cursor.y,
      dx: accelerated.dx,
      dy: accelerated.dy,
      logicalWidth: logicalWidth,
      logicalHeight: logicalHeight
    )
    cursor.x = projected.x
    cursor.y = projected.y
    hasLocalControl = true
    if now.isFinite { lastLocalInputTime = now }
    pendingRemoteReconciliation = nil
    return RemoteDesktopViewport.Point(x: projected.x, y: projected.y)
  }

  /// Sets the cursor directly to normalized `[0, 1]` coordinates (e.g. Direct Touch mode) and
  /// returns the clamped target coordinates.
  @discardableResult
  public mutating func applyDirectPosition(
    x: Double,
    y: Double,
    at now: TimeInterval
  ) -> RemoteDesktopViewport.Point {
    let nx = x.isFinite ? min(1.0, max(0.0, x)) : 0.5
    let ny = y.isFinite ? min(1.0, max(0.0, y)) : 0.5
    cursor.x = nx
    cursor.y = ny
    hasLocalControl = true
    if now.isFinite { lastLocalInputTime = now }
    pendingRemoteReconciliation = nil
    return RemoteDesktopViewport.Point(x: nx, y: ny)
  }

  /// Records a discrete trackpad button or wheel event dispatched at the current virtual cursor
  /// coordinates so stale echoes do not overwrite the cursor position around the click.
  public mutating func recordLocalAction(at now: TimeInterval) {
    hasLocalControl = true
    if now.isFinite { lastLocalInputTime = now }
    pendingRemoteReconciliation = nil
  }

  /// Processes an authoritative host `cursor.state` update without fighting active local gestures
  /// or high-RTT in-flight echoes while still converging on host clamps, warps, and physical mouse
  /// movement.
  public mutating func receiveHostCursor(
    _ remote: RemoteDesktopCursorState,
    at now: TimeInterval,
    rttMs: Double?,
    canControl: Bool
  ) -> HostCursorOutcome {
    let previousHostPos = lastHostPosition
    let remotePos = RemoteDesktopViewport.Point(x: remote.x, y: remote.y)
    lastHostPosition = remotePos

    // In read-only mode or before any local pointer input on this display/session, immediately
    // mirror the host cursor position.
    guard canControl, hasLocalControl else {
      cursor = remote
      pendingRemoteReconciliation = nil
      return .applied
    }

    // Appearance is current even when a predicted position wins over a delayed echo.
    cursor.shape = remote.shape
    cursor.visible = remote.visible
    cursor.image = remote.image
    // Never pull the cursor backwards while a finger is actively dragging on the trackpad.
    if isInteracting {
      pendingRemoteReconciliation = nil
      return .suppressed
    }

    let holdOff = Self.holdOffDuration(rttMs: rttMs)
    let distToLocal = hypot(remote.x - cursor.x, remote.y - cursor.y)

    if let lastInput = lastLocalInputTime, now.isFinite {
      let elapsed = now - lastInput
      if elapsed >= 0 && elapsed < holdOff {
        if distToLocal <= Self.convergenceTolerance {
          // The pointer may only have passed here on its way out and back, with later echoes of that way
          // still to come. A click that does not wait must not go to one of those, so keep settling.
          pendingRemoteReconciliation = nil
          return .suppressed
        }
        // Hold divergent position until the RTT settling window elapses in case a newer echo arrives.
        pendingRemoteReconciliation = remote
        return .deferredReconciliation(after: max(0.01, holdOff - elapsed))
      }
    }

    // Settled outside the hold-off window.
    pendingRemoteReconciliation = nil
    lastLocalInputTime = nil

    // Ignore shape-only or quantization echoes near the already-converged local cursor.
    let hostMoved = previousHostPos.map { hypot(remote.x - $0.x, remote.y - $0.y) } ?? .infinity
    if distToLocal <= Self.convergenceTolerance && hostMoved <= Self.convergenceTolerance {
      return .suppressed
    }

    cursor = remote
    return .applied
  }

  /// Applies a deferred divergent host cursor position once the RTT settling window has elapsed.
  /// Returns `true` when `cursor` was updated.
  @discardableResult
  public mutating func reconcilePendingIfReady(at now: TimeInterval, rttMs: Double?) -> Bool {
    guard !isInteracting, let pending = pendingRemoteReconciliation else { return false }
    if let remaining = remainingHoldOff(at: now, rttMs: rttMs), remaining > 0 {
      return false
    }
    cursor = pending
    pendingRemoteReconciliation = nil
    lastLocalInputTime = nil
    return true
  }

  /// Remaining settling delay (seconds) for a pending host cursor reconciliation, or `nil` when
  /// no reconciliation is waiting or the hold-off window has already elapsed.
  public func remainingHoldOff(at now: TimeInterval, rttMs: Double?) -> TimeInterval? {
    guard !isInteracting, pendingRemoteReconciliation != nil, let lastInput = lastLocalInputTime, now.isFinite else {
      return nil
    }
    let elapsed = now - lastInput
    guard elapsed >= 0 else { return nil }
    let remaining = Self.holdOffDuration(rttMs: rttMs) - elapsed
    return remaining > 0 ? remaining : nil
  }

  /// Resets cursor position and synchronization state for a new session, reconnect, or active
  /// display/resolution topology change so the next host cursor update adopts immediately.
  public mutating func resetForDisplayChange() {
    cursor = RemoteDesktopCursorState(x: 0.5, y: 0.5, visible: true, shape: .arrow)
    isInteracting = false
    hasLocalControl = false
    lastLocalInputTime = nil
    lastHostPosition = nil
    pendingRemoteReconciliation = nil
  }

  /// Releases local cursor suppression (e.g. when demoted to read-only or backgrounded) while
  /// keeping the current cursor visible until the next host update arrives.
  public mutating func releaseLocalControl() {
    isInteracting = false
    hasLocalControl = false
    lastLocalInputTime = nil
    pendingRemoteReconciliation = nil
  }
}

/// Pure viewport model for pinch-to-zoom (`1.0x...4.0x`), pan clamping, direct-touch normalized
/// mapping, and automatic edge-follow panning in trackpad mode.
public struct RemoteDesktopViewport: Hashable, Sendable {
  public struct Size: Hashable, Sendable {
    public var width: Double
    public var height: Double

    public init(width: Double, height: Double) {
      self.width = width
      self.height = height
    }
  }

  public struct Point: Hashable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
      self.x = x
      self.y = y
    }
  }

  public struct Rect: Hashable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
      self.x = x
      self.y = y
      self.width = width
      self.height = height
    }
  }

  /// How much of the container's edges a toolbar or a camera covers.
  public struct Covers: Hashable, Sendable {
    public var top: Double
    public var left: Double
    public var bottom: Double
    public var right: Double
    /// Whether the unzoomed video gets smaller to fit between them, on a screen with room to spare.
    public var shrinksVideo: Bool

    public init(
      top: Double = 0, left: Double = 0, bottom: Double = 0, right: Double = 0, shrinksVideo: Bool = false
    ) {
      self.top = top
      self.left = left
      self.bottom = bottom
      self.right = right
      self.shrinksVideo = shrinksVideo
    }
  }

  public static let minScale: Double = 1.0
  public static let maxScale: Double = 4.0

  public private(set) var scale: Double
  public var covers = Covers()
  /// Offset in container points relative to where the scaled video rests.
  public private(set) var panX: Double
  public private(set) var panY: Double

  public init(scale: Double = 1.0, panX: Double = 0.0, panY: Double = 0.0) {
    self.scale = Self.clampScale(scale)
    self.panX = panX.isFinite ? panX : 0
    self.panY = panY.isFinite ? panY : 0
  }

  public static func clampScale(_ scale: Double) -> Double {
    guard scale.isFinite else { return minScale }
    return min(maxScale, max(minScale, scale))
  }

  /// Unzoomed aspect-fit rectangle of `videoSize` centered inside `containerSize`.
  public static func aspectFitRect(videoSize: Size, containerSize: Size) -> Rect {
    guard videoSize.width > 0, videoSize.height > 0, containerSize.width > 0, containerSize.height > 0 else {
      return Rect(x: 0, y: 0, width: max(0, containerSize.width), height: max(0, containerSize.height))
    }
    let ratio = min(containerSize.width / videoSize.width, containerSize.height / videoSize.height)
    let w = videoSize.width * ratio
    let h = videoSize.height * ratio
    return Rect(x: (containerSize.width - w) / 2.0, y: (containerSize.height - h) / 2.0, width: w, height: h)
  }

  /// Where the scaled video rests along one axis, and how far it can be panned either way. It stays
  /// as near the middle as the covers let it. Too large to fit between them, it can be panned until
  /// its own edges come out from under them; unzoomed it is shown whole instead, under them if need be
  /// and they do not shrink it.
  private func rest(
    _ length: Double, in container: Double, near: Double, far: Double
  ) -> (origin: Double, reach: Double) {
    let middle = (container - length) / 2.0
    let end = container - far
    let excess = length - (end - near)
    if excess <= 0 { return (min(max(middle, near), end - length), 0) }
    if scale == Self.minScale { return (max(0, min(middle, end - length)), 0) }
    return ((near + end - length) / 2.0, excess / 2.0)
  }

  private func rest(videoSize: Size, containerSize: Size) -> (video: Rect, reachX: Double, reachY: Double) {
    var room = containerSize
    if covers.shrinksVideo {
      room.width -= covers.left + covers.right
      room.height -= covers.top + covers.bottom
    }
    let base = Self.aspectFitRect(videoSize: videoSize, containerSize: room)
    let width = base.width * scale
    let height = base.height * scale
    let x = rest(width, in: containerSize.width, near: covers.left, far: covers.right)
    let y = rest(height, in: containerSize.height, near: covers.top, far: covers.bottom)
    return (Rect(x: x.origin, y: y.origin, width: width, height: height), x.reach, y.reach)
  }

  /// Clamps `panX` and `panY` so the zoomed video stays within valid viewport bounds.
  public mutating func clampPan(videoSize: Size, containerSize: Size) {
    let rest = rest(videoSize: videoSize, containerSize: containerSize)
    panX = min(rest.reachX, max(-rest.reachX, panX.isFinite ? panX : 0))
    panY = min(rest.reachY, max(-rest.reachY, panY.isFinite ? panY : 0))
  }

  /// Rendered video rectangle in container coordinates for the current zoom and pan.
  public func videoRect(videoSize: Size, containerSize: Size) -> Rect {
    var panned = self
    panned.clampPan(videoSize: videoSize, containerSize: containerSize)
    var video = rest(videoSize: videoSize, containerSize: containerSize).video
    video.x += panned.panX
    video.y += panned.panY
    return video
  }

  /// Maps a container point (e.g. a direct finger touch) to normalized `[0, 1]` display coordinates.
  /// Returns `nil` when `clampToBounds == false` and the touch lands on letterbox bars.
  public func normalizedPoint(
    for viewPoint: Point,
    videoSize: Size,
    containerSize: Size,
    clampToBounds: Bool = true
  ) -> Point? {
    let rect = videoRect(videoSize: videoSize, containerSize: containerSize)
    guard rect.width > 0, rect.height > 0 else { return nil }
    let nx = (viewPoint.x - rect.x) / rect.width
    let ny = (viewPoint.y - rect.y) / rect.height
    guard nx.isFinite, ny.isFinite else { return nil }
    if !clampToBounds, (nx < 0 || nx > 1 || ny < 0 || ny > 1) { return nil }
    return Point(x: min(1.0, max(0.0, nx)), y: min(1.0, max(0.0, ny)))
  }

  /// Maps a normalized `[0, 1]` display coordinate to container view coordinates.
  public func viewPoint(forNormalized x: Double, y: Double, videoSize: Size, containerSize: Size) -> Point {
    let rect = videoRect(videoSize: videoSize, containerSize: containerSize)
    let nx = x.isFinite ? min(1.0, max(0.0, x)) : 0.5
    let ny = y.isFinite ? min(1.0, max(0.0, y)) : 0.5
    return Point(x: rect.x + nx * rect.width, y: rect.y + ny * rect.height)
  }

  /// Translates the viewport by `(dx, dy)` container points and clamps within bounds.
  public mutating func pan(dx: Double, dy: Double, videoSize: Size, containerSize: Size) {
    guard dx.isFinite, dy.isFinite else { return }
    panX += dx
    panY += dy
    clampPan(videoSize: videoSize, containerSize: containerSize)
  }

  /// Zooms to `targetScale` (clamped to `1.0...4.0`), keeping `anchor` (in container coordinates)
  /// fixed over the same desktop pixel.
  public mutating func zoom(
    to targetScale: Double,
    anchor: Point,
    videoSize: Size,
    containerSize: Size
  ) {
    let clamped = Self.clampScale(targetScale)
    let before = videoRect(videoSize: videoSize, containerSize: containerSize)
    guard before.width > 0, before.height > 0 else {
      scale = clamped
      panX = 0
      panY = 0
      return
    }
    let nx = (anchor.x - before.x) / before.width
    let ny = (anchor.y - before.y) / before.height
    scale = clamped
    let rest = rest(videoSize: videoSize, containerSize: containerSize).video
    panX = anchor.x - nx * rest.width - rest.x
    panY = anchor.y - ny * rest.height - rest.y
    clampPan(videoSize: videoSize, containerSize: containerSize)
  }

  /// Automatically pans the zoomed viewport so a trackpad cursor approaching the screen edges stays
  /// comfortably inside the inner margin box.
  public mutating func autoPanToKeepCursorVisible(
    cursorX: Double,
    cursorY: Double,
    videoSize: Size,
    containerSize: Size,
    edgeMarginFraction: Double = 0.14
  ) {
    guard scale > 1.0, containerSize.width > 0, containerSize.height > 0 else { return }
    let marginFraction = min(0.4, max(0.0, edgeMarginFraction))
    let cursorPoint = viewPoint(forNormalized: cursorX, y: cursorY, videoSize: videoSize, containerSize: containerSize)

    func adjustment(_ position: Double, _ container: Double, near: Double, far: Double) -> Double {
      let margin = (container - near - far) * marginFraction
      return min(max(position, near + margin), container - far - margin) - position
    }
    let adjustX = adjustment(cursorPoint.x, containerSize.width, near: covers.left, far: covers.right)
    let adjustY = adjustment(cursorPoint.y, containerSize.height, near: covers.top, far: covers.bottom)
    if adjustX != 0 || adjustY != 0 {
      pan(dx: adjustX, dy: adjustY, videoSize: videoSize, containerSize: containerSize)
    }
  }

  /// Resets zoom and pan back to fit the full screen.
  public mutating func reset() {
    scale = Self.minScale
    panX = 0
    panY = 0
  }
}

/// Buffers viewer-scoped `remoteDesktop.*` events that arrive while `remoteDesktop.open` is still
/// in flight, then hands back the matching ones once `open` resolves with its `viewerId`.
public struct RemoteDesktopOpenEventBuffer: Sendable {
  public static let defaultMaxBuffered = 64

  public let maxBuffered: Int
  private var settled = false
  private var viewerId: String?
  private var buffered: [RemoteDesktopEvent] = []

  public init(maxBuffered: Int = RemoteDesktopOpenEventBuffer.defaultMaxBuffered) {
    self.maxBuffered = max(0, maxBuffered)
  }

  /// Number of viewer-scoped events currently queued awaiting `resolve(viewerId:)`.
  public var pendingCount: Int {
    buffered.count
  }

  /// Takes an incoming event and returns it when it is to be handled now: a host-wide event always,
  /// a viewer-scoped one once resolved for that viewer. While opening, viewer-scoped events wait.
  ///
  /// Events are returned rather than passed to a closure because handling one may end the screen,
  /// which clears this buffer; from inside a mutating call that is an exclusivity violation.
  public mutating func push(_ event: RemoteDesktopEvent) -> RemoteDesktopEvent? {
    guard let eventViewerId = event.viewerId else { return event }
    if !settled && viewerId == nil {
      if buffered.count < maxBuffered {
        buffered.append(event)
      }
      return nil
    }
    return eventViewerId == viewerId ? event : nil
  }

  /// Binds the buffer to `viewerId` and returns the buffered events of that viewer, in order.
  public mutating func resolve(viewerId: String) -> [RemoteDesktopEvent] {
    settled = true
    self.viewerId = viewerId
    let queued = buffered
    buffered.removeAll(keepingCapacity: false)
    return queued.filter { $0.viewerId == viewerId }
  }

  /// Drops any pending events and stops forwarding viewer-scoped events until `reset()`.
  public mutating func clear() {
    settled = true
    viewerId = nil
    buffered.removeAll(keepingCapacity: false)
  }

  /// Arms the buffer for a fresh `remoteDesktop.open` attempt.
  public mutating func reset() {
    settled = false
    viewerId = nil
    buffered.removeAll(keepingCapacity: false)
  }
}
