import Foundation

/// Host capability flag advertising Phase 1 Personal Agent support (`personal-agent-v1`).
/// Clients hide Personal Agent UI when connected to hosts that do not advertise this flag.
public let personalAgentV1Feature = "personal-agent-v1"

/// How the Personal Agent dispatches matched work:
/// - `auto`: dispatch directly when confident and show a reassignable receipt; ask only when unclear.
/// - `confirm`: show a confirmation card before dispatching.
public enum BotRoutingMode: String, Codable, Hashable, Sendable, CaseIterable {
  case auto
  case confirm

  public init(from decoder: any Decoder) throws {
    let raw = try decoder.singleValueContainer().decode(String.self)
    self = BotRoutingMode(rawValue: raw) ?? .auto
  }
}

/// Preferred computer and project for a persistent Bot's auto-routed work.
public struct BotRoutingTarget: Codable, Hashable, Sendable {
  /// Computer host ID, or nil for this Bot's Home Host.
  public var hostId: String?
  /// Absolute project path on that host.
  public var projectPath: String

  public init(hostId: String? = nil, projectPath: String) {
    self.hostId = hostId
    self.projectPath = projectPath
  }

  private enum CodingKeys: String, CodingKey {
    case hostId, projectPath
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    hostId = try c.decodeIfPresent(String.self, forKey: .hostId)
    projectPath = try c.decode(String.self, forKey: .projectPath)
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    if let hostId {
      try c.encode(hostId, forKey: .hostId)
    } else {
      try c.encodeNil(forKey: .hostId)
    }
    try c.encode(projectPath, forKey: .projectPath)
  }
}

/// Routing metadata controlling how the Personal Agent matches work to a persistent Bot.
public struct BotRoutingProfile: Codable, Hashable, Sendable {
  public static let maxSpecialties = 8
  public static let maxExamples = 5

  /// Whether the Personal Agent may auto-route matching work to this Bot (defaults to true).
  public var acceptAutoRoute: Bool
  /// Short domain labels used to match incoming requests.
  public var specialties: [String]
  /// Natural-language example triggers for routing classification.
  public var examples: [String]
  /// Preferred authorized computer and project, or nil when unset.
  public var defaultTarget: BotRoutingTarget?

  public static let standard = BotRoutingProfile()

  public init(
    acceptAutoRoute: Bool = true,
    specialties: [String] = [],
    examples: [String] = [],
    defaultTarget: BotRoutingTarget? = nil
  ) {
    self.acceptAutoRoute = acceptAutoRoute
    self.specialties = specialties
    self.examples = examples
    self.defaultTarget = defaultTarget
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    acceptAutoRoute = try c.decodeIfPresent(Bool.self, forKey: .acceptAutoRoute) ?? true
    specialties = try c.decodeIfPresent([String].self, forKey: .specialties) ?? []
    examples = try c.decodeIfPresent([String].self, forKey: .examples) ?? []
    defaultTarget = try? c.decodeIfPresent(BotRoutingTarget.self, forKey: .defaultTarget)
  }
}

/// Destination target when reassigning a Bot work request or handoff (`bots.reassign`).
public enum BotReassignTarget: Hashable, Sendable {
  case bot(botId: String)
  /// Reassign to the originating Bot's own work session.
  /// Outer nil omits the key; `.some(nil)` encodes JSON `null`.
  case selfWork(hostId: String?? = nil, projectPath: String?? = nil)

  public var json: JSONValue {
    switch self {
    case .bot(let botId):
      return .object([
        "kind": .string("bot"),
        "botId": .string(botId),
      ])
    case .selfWork(let hostId, let projectPath):
      var obj: JSONObject = ["kind": .string("self")]
      if let hostId {
        obj["hostId"] = hostId.map(JSONValue.string) ?? .null
      }
      if let projectPath {
        obj["projectPath"] = projectPath.map(JSONValue.string) ?? .null
      }
      return .object(obj)
    }
  }
}

/// Provenance pointer recording where a job was reassigned from or to.
public struct BotReassignRef: Codable, Hashable, Sendable {
  public enum Kind: String, Codable, Hashable, Sendable {
    case bot
    case selfWork = "self"

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self = Kind(rawValue: raw) ?? .bot
    }
  }

  public var kind: Kind
  public var botId: String
  public var botName: String?
  public var requestId: String?
  public var handoffId: String?
  public var at: Double

  public init(
    kind: Kind,
    botId: String,
    botName: String? = nil,
    requestId: String? = nil,
    handoffId: String? = nil,
    at: Double = 0
  ) {
    self.kind = kind
    self.botId = botId
    self.botName = botName
    self.requestId = requestId
    self.handoffId = handoffId
    self.at = at
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    kind = try c.decodeIfPresent(Kind.self, forKey: .kind) ?? .bot
    botId = try c.decode(String.self, forKey: .botId)
    botName = try c.decodeIfPresent(String.self, forKey: .botName)
    requestId = try c.decodeIfPresent(String.self, forKey: .requestId)
    handoffId = try c.decodeIfPresent(String.self, forKey: .handoffId)
    at = try c.decodeIfPresent(Double.self, forKey: .at) ?? 0
  }
}

/// Parameters for `bots.reassign`. Provide exactly one of `requestId` or `handoffId`.
public struct BotReassignParams: Hashable, Sendable {
  public static let ruleNoteMaxChars = 200
  public static let promptMaxChars = 12_000

  public var requestId: String?
  public var handoffId: String?
  public var target: BotReassignTarget
  /// Optional user-completed prompt when reassigning an ended handoff whose original text was lost on restart.
  public var prompt: String?
  public var rememberRule: Bool?
  public var ruleNote: String?

  public init(
    requestId: String? = nil,
    handoffId: String? = nil,
    target: BotReassignTarget,
    prompt: String? = nil,
    rememberRule: Bool? = nil,
    ruleNote: String? = nil
  ) {
    self.requestId = requestId
    self.handoffId = handoffId
    self.target = target
    self.prompt = prompt
    self.rememberRule = rememberRule
    self.ruleNote = ruleNote
  }

  public var json: JSONValue {
    var obj: JSONObject = ["target": target.json]
    if let requestId, !requestId.isEmpty {
      obj["requestId"] = .string(requestId)
    } else if let handoffId, !handoffId.isEmpty {
      obj["handoffId"] = .string(handoffId)
    }
    if let rawPrompt = prompt?.trimmingCharacters(in: .whitespacesAndNewlines), !rawPrompt.isEmpty {
      obj["prompt"] = .string(String(rawPrompt.prefix(Self.promptMaxChars)))
    }
    if let rememberRule {
      obj["rememberRule"] = .bool(rememberRule)
    }
    if let raw = ruleNote?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
      obj["ruleNote"] = .string(String(raw.prefix(Self.ruleNoteMaxChars)))
    }
    return .object(obj)
  }
}

/// Result returned by `bots.reassign`.
public struct BotReassignResult: Codable, Hashable, Sendable {
  public var previousRequestId: String?
  public var previousHandoffId: String?
  public var request: BotRequest?
  public var handoff: BotHandoffView?
  /// True when reassigning an ended handoff after restart without the original prompt or a replacement.
  public var originalPromptUnavailable: Bool?
  public var rememberedMemoryId: String?

  public init(
    previousRequestId: String? = nil,
    previousHandoffId: String? = nil,
    request: BotRequest? = nil,
    handoff: BotHandoffView? = nil,
    originalPromptUnavailable: Bool? = nil,
    rememberedMemoryId: String? = nil
  ) {
    self.previousRequestId = previousRequestId
    self.previousHandoffId = previousHandoffId
    self.request = request
    self.handoff = handoff
    self.originalPromptUnavailable = originalPromptUnavailable
    self.rememberedMemoryId = rememberedMemoryId
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    previousRequestId = try c.decodeIfPresent(String.self, forKey: .previousRequestId)
    previousHandoffId = try c.decodeIfPresent(String.self, forKey: .previousHandoffId)
    request = try? c.decodeIfPresent(BotRequest.self, forKey: .request)
    handoff = try? c.decodeIfPresent(BotHandoffView.self, forKey: .handoff)
    originalPromptUnavailable = try c.decodeIfPresent(Bool.self, forKey: .originalPromptUnavailable)
    rememberedMemoryId = try c.decodeIfPresent(String.self, forKey: .rememberedMemoryId)
  }
}

/// Result returned by `bots.setPersonal` and broadcast via `bot.personalChanged`.
public struct BotPersonalState: Codable, Hashable, Sendable {
  public var personalBotId: String?
  public var routingMode: BotRoutingMode

  public init(personalBotId: String? = nil, routingMode: BotRoutingMode = .auto) {
    self.personalBotId = personalBotId
    self.routingMode = routingMode
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    personalBotId = try c.decodeIfPresent(String.self, forKey: .personalBotId)
    routingMode = try c.decodeIfPresent(BotRoutingMode.self, forKey: .routingMode) ?? .auto
  }
}

/// Suggested reply snippet attached to a deliverable result card for quick copy/forward.
public struct BotReplySuggestion: Codable, Hashable, Sendable {
  public var to: String?
  /// Whom the words are for, as the Bot put it and without the colon.
  public var label: String?
  public var text: String
  /// The answer without the words; empty when it was nothing else.
  public var rest: String?

  public init(to: String? = nil, label: String? = nil, text: String, rest: String? = nil) {
    self.to = to
    self.label = label
    self.text = text
    self.rest = rest
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    to = try c.decodeIfPresent(String.self, forKey: .to)
    label = try c.decodeIfPresent(String.self, forKey: .label)
    text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
    rest = try c.decodeIfPresent(String.self, forKey: .rest)
  }
}

/// Structured deliverable produced by a Bot work session or handoff.
public enum BotDeliverable: Codable, Hashable, Sendable, Identifiable {
  public enum ArtifactType: Hashable, Sendable, Codable {
    case page
    case document
    case sheet
    case slides
    case canvas
    case other(String)

    public var rawValue: String {
      switch self {
      case .page: "page"
      case .document: "document"
      case .sheet: "sheet"
      case .slides: "slides"
      case .canvas: "canvas"
      case .other(let raw): raw
      }
    }

    public init(rawValue: String) {
      switch rawValue {
      case "page", "web": self = .page
      case "document": self = .document
      case "sheet": self = .sheet
      case "slides": self = .slides
      case "canvas": self = .canvas
      default: self = .other(rawValue)
      }
    }

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self.init(rawValue: raw)
    }

    public func encode(to encoder: any Encoder) throws {
      var c = encoder.singleValueContainer()
      try c.encode(rawValue)
    }

    public var artifactKind: ArtifactKind {
      switch self {
      case .document: .document
      case .sheet: .sheet
      case .slides: .slides
      case .canvas: .canvas
      case .page, .other: .web
      }
    }
  }

  case artifact(
    artifactId: String,
    version: Int,
    title: String,
    artifactType: ArtifactType,
    hostId: String?,
    projectPath: String
  )
  case file(
    name: String,
    relativePath: String,
    bytes: Int64,
    mimeType: String?,
    hostId: String?
  )
  case codeChange(requestId: String)
  case other(kind: String)

  public var id: String {
    switch self {
    case .artifact(let artifactId, let version, _, _, let hostId, _):
      "artifact:\(hostId ?? "local"):\(artifactId):v\(version)"
    case .file(_, let relativePath, _, _, let hostId):
      "file:\(hostId ?? "local"):\(relativePath)"
    case .codeChange(let requestId):
      "code:\(requestId)"
    case .other(let kind):
      "other:\(kind)"
    }
  }

  public var displayTitle: String {
    switch self {
    case .artifact(_, _, let title, _, _, _): title
    case .file(let name, _, _, _, _): name
    case .codeChange(let requestId): requestId
    case .other(let kind): kind
    }
  }

  public var hostId: String? {
    switch self {
    case .artifact(_, _, _, _, let hostId, _), .file(_, _, _, _, let hostId): hostId
    case .codeChange, .other: nil
    }
  }

  private enum CodingKeys: String, CodingKey {
    case kind, artifactId, version, title, artifactType, hostId, projectPath
    case name, relativePath, bytes, mimeType, requestId
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? ""
    switch kind {
    case "artifact":
      let artifactId = try c.decode(String.self, forKey: .artifactId)
      let version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
      let title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
      let artifactType = try c.decodeIfPresent(ArtifactType.self, forKey: .artifactType) ?? .page
      let hostId = try c.decodeIfPresent(String.self, forKey: .hostId)
      let projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath) ?? ""
      self = .artifact(
        artifactId: artifactId,
        version: version,
        title: title,
        artifactType: artifactType,
        hostId: hostId,
        projectPath: projectPath
      )
    case "file":
      let name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      let relativePath = try c.decodeIfPresent(String.self, forKey: .relativePath) ?? name
      let bytes = try c.decodeIfPresent(Int64.self, forKey: .bytes) ?? 0
      let mimeType = try c.decodeIfPresent(String.self, forKey: .mimeType)
      let hostId = try c.decodeIfPresent(String.self, forKey: .hostId)
      self = .file(name: name, relativePath: relativePath, bytes: bytes, mimeType: mimeType, hostId: hostId)
    case "code_change":
      let requestId = try c.decode(String.self, forKey: .requestId)
      self = .codeChange(requestId: requestId)
    default:
      self = .other(kind: kind)
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .artifact(let artifactId, let version, let title, let artifactType, let hostId, let projectPath):
      try c.encode("artifact", forKey: .kind)
      try c.encode(artifactId, forKey: .artifactId)
      try c.encode(version, forKey: .version)
      try c.encode(title, forKey: .title)
      try c.encode(artifactType, forKey: .artifactType)
      if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
      try c.encode(projectPath, forKey: .projectPath)
    case .file(let name, let relativePath, let bytes, let mimeType, let hostId):
      try c.encode("file", forKey: .kind)
      try c.encode(name, forKey: .name)
      try c.encode(relativePath, forKey: .relativePath)
      try c.encode(bytes, forKey: .bytes)
      try c.encodeIfPresent(mimeType, forKey: .mimeType)
      if let hostId { try c.encode(hostId, forKey: .hostId) } else { try c.encodeNil(forKey: .hostId) }
    case .codeChange(let requestId):
      try c.encode("code_change", forKey: .kind)
      try c.encode(requestId, forKey: .requestId)
    case .other(let kind):
      try c.encode(kind, forKey: .kind)
    }
  }

  /// Decodes an optional array of deliverables leniently so one malformed item never drops the rest.
  static func decodeLenientArray<Key: CodingKey>(
    from container: KeyedDecodingContainer<Key>, forKey key: Key
  ) -> [BotDeliverable]? {
    guard let raw = try? container.decodeIfPresent([JSONValue].self, forKey: key) else { return nil }
    return raw.compactMap { item -> BotDeliverable? in
      guard let parsed = try? item.decode(as: BotDeliverable.self) else { return nil }
      if case .other = parsed { return nil }
      return parsed
    }
  }
}

/// Deliverable result card thread entry (`kind: "bot_deliverables"`).
public struct BotDeliverablesEntry: Codable, Hashable, Sendable {
  public var id: String
  public var botId: String
  public var requestId: String?
  public var handoffId: String?
  public var fromBotId: String?
  public var fromBotName: String?
  public var fromBotAvatar: BotAvatar?
  public var title: String
  public var summary: String?
  public var tookMs: Double?
  public var failed: Bool
  public var error: String?
  public var deliverables: [BotDeliverable]
  public var replySuggestion: BotReplySuggestion?
  public var loading: Bool
  public var after: String?

  public init(
    id: String,
    botId: String,
    requestId: String? = nil,
    handoffId: String? = nil,
    fromBotId: String? = nil,
    fromBotName: String? = nil,
    fromBotAvatar: BotAvatar? = nil,
    title: String = "",
    summary: String? = nil,
    tookMs: Double? = nil,
    failed: Bool = false,
    error: String? = nil,
    deliverables: [BotDeliverable] = [],
    replySuggestion: BotReplySuggestion? = nil,
    loading: Bool = false,
    after: String? = nil
  ) {
    self.id = id
    self.botId = botId
    self.requestId = requestId
    self.handoffId = handoffId
    self.fromBotId = fromBotId
    self.fromBotName = fromBotName
    self.fromBotAvatar = fromBotAvatar
    self.title = title
    self.summary = summary
    self.tookMs = tookMs
    self.failed = failed
    self.error = error
    self.deliverables = deliverables
    self.replySuggestion = replySuggestion
    self.loading = loading
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    botId = try c.decodeIfPresent(String.self, forKey: .botId) ?? ""
    requestId = try c.decodeIfPresent(String.self, forKey: .requestId)
    handoffId = try c.decodeIfPresent(String.self, forKey: .handoffId)
    fromBotId = try c.decodeIfPresent(String.self, forKey: .fromBotId)
    fromBotName = try c.decodeIfPresent(String.self, forKey: .fromBotName)
    fromBotAvatar = try? c.decodeIfPresent(BotAvatar.self, forKey: .fromBotAvatar)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
    summary = try c.decodeIfPresent(String.self, forKey: .summary)
    tookMs = try c.decodeIfPresent(Double.self, forKey: .tookMs)
    failed = try c.decodeIfPresent(Bool.self, forKey: .failed) ?? false
    error = try c.decodeIfPresent(String.self, forKey: .error)
    deliverables = BotDeliverable.decodeLenientArray(from: c, forKey: .deliverables) ?? []
    replySuggestion = try? c.decodeIfPresent(BotReplySuggestion.self, forKey: .replySuggestion)
    loading = try c.decodeIfPresent(Bool.self, forKey: .loading) ?? false
    after = try c.decodeIfPresent(String.self, forKey: .after)
  }
}

/// Primary deliverable summary carried in `turn-ended` completion push payloads.
public struct PushDeliverable: Codable, Hashable, Sendable {
  public enum Kind: Hashable, Sendable, Codable {
    case artifact
    case file
    case other(String)

    public var rawValue: String {
      switch self {
      case .artifact: "artifact"
      case .file: "file"
      case .other(let raw): raw
      }
    }

    public init(rawValue: String) {
      switch rawValue {
      case "artifact": self = .artifact
      case "file": self = .file
      default: self = .other(rawValue)
      }
    }

    public init(from decoder: any Decoder) throws {
      let raw = try decoder.singleValueContainer().decode(String.self)
      self.init(rawValue: raw)
    }

    public func encode(to encoder: any Encoder) throws {
      var c = encoder.singleValueContainer()
      try c.encode(rawValue)
    }
  }

  public var kind: Kind
  public var title: String
  public var artifactId: String?
  /// The computer that has it; nil on the one that sent the notification, or where it does not say.
  public var hostId: String?

  public init(kind: Kind, title: String, artifactId: String? = nil, hostId: String? = nil) {
    self.kind = kind
    self.title = title
    self.artifactId = artifactId
    self.hostId = hostId
  }

  init?(json: JSONValue?) {
    guard let obj = json,
      let rawKind = obj["kind"]?.stringValue, !rawKind.isEmpty,
      let rawTitle = obj["title"]?.stringValue
    else { return nil }
    let title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty else { return nil }
    let artifactId = obj["artifactId"]?.stringValue.flatMap { isPushId($0) ? $0 : nil }
    let hostId = obj["hostId"]?.stringValue.flatMap { isPushId($0) ? $0 : nil }
    self.init(kind: Kind(rawValue: rawKind), title: title, artifactId: artifactId, hostId: hostId)
  }
}

/// The sentence a host writes, in English, for a job that ended without words of its own. It says
/// only how the job ended, which the app tells in the user's language.
public enum BotJobEnding: Hashable, Sendable {
  case completed
  case failed
  case expired
  case cancelled

  public init?(_ summary: String?) {
    let text = summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let completed = "Completed \""
    if text.hasPrefix(completed), text.hasSuffix("\".") {
      // More quotation marks could be a Bot's own words, such as `Completed "A" and "B".`
      guard text.count(where: { $0 == "\"" }) == 2 else { return nil }
      self = .completed
    } else if text.hasPrefix("Task \"") {
      if text.hasSuffix("\" failed.") {
        self = .failed
      } else if text.hasSuffix("\" expired.") {
        self = .expired
      } else if text.hasSuffix("\" was cancelled.") {
        self = .cancelled
      } else {
        return nil
      }
    } else if text == "Parent task was cancelled." {
      self = .cancelled
    } else {
      return nil
    }
  }

  public var status: BotRequestStatus {
    switch self {
    case .completed: .delivered
    case .failed: .failed
    case .expired: .expired
    case .cancelled: .cancelled
    }
  }
}

/// Pure Personal Agent helpers for Bot ordering, reassignment filtering, deep-link lookup, and quotes.
public enum PersonalAgentHelpers {
  /// Deliverable proxy RPC scope (`hostId`, `sessionId`) gated by `personal-agent-v1`.
  public struct DeliverableRPCScope: Hashable, Sendable {
    public let hostId: String?
    public let sessionId: String?

    public init(hostId: String?, sessionId: String?) {
      self.hostId = hostId
      self.sessionId = sessionId
    }
  }

  /// Throws `HostRequestError(code: "unsupported")` unless the host advertises `personal-agent-v1`.
  public static func requirePersonalAgentCapability(_ supported: Bool) throws {
    guard supported else {
      throw HostRequestError(
        code: "unsupported",
        message: "Personal Agent is not supported on this computer."
      )
    }
  }

  /// Normalizes a deliverable's `sourceHostId` against the currently addressed `localHostId`.
  /// When `sourceHostId == localHostId` (or empty), returns `nil` so callers treat it as local
  /// instead of triggering a self-proxy `403 forbidden` error on the host.
  public static func normalizedDeliverableSourceHostId(
    _ sourceHostId: String?,
    localHostId: String
  ) -> String? {
    guard let trimmed = sourceHostId?.trimmingCharacters(in: .whitespacesAndNewlines),
      !trimmed.isEmpty,
      trimmed != localHostId
    else { return nil }
    return trimmed
  }

  /// Returns the `(hostId, sessionId)` scope to pass on artifact proxy RPCs.
  /// Always strips both parameters when `supportsPersonalAgent` is false so legacy hosts
  /// never receive unsupported `hostId` / `sessionId` fields. When `localHostId` is provided,
  /// a matching `sourceHostId` is normalized to `nil` to prevent self-proxy 403 errors.
  public static func deliverableRPCScope(
    supportsPersonalAgent: Bool,
    sourceHostId: String?,
    sessionId: String?,
    localHostId: String? = nil
  ) -> DeliverableRPCScope {
    guard supportsPersonalAgent else {
      return DeliverableRPCScope(hostId: nil, sessionId: nil)
    }
    let trimmedHost = sourceHostId?.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanHost: String? =
      if let localHostId {
        normalizedDeliverableSourceHostId(sourceHostId, localHostId: localHostId)
      } else {
        (trimmedHost?.isEmpty == false) ? trimmedHost : nil
      }
    let cleanSession = sessionId?.trimmingCharacters(in: .whitespacesAndNewlines)
    return DeliverableRPCScope(
      hostId: cleanHost,
      sessionId: (cleanSession?.isEmpty == false) ? cleanSession : nil
    )
  }

  /// Resolves authoritative live/handoff deliverables against a stale fallback list.
  /// An explicit empty array (`[]`) from `authoritative` clears deliverables rather than falling
  /// back to older snapshots or legacy `files`.
  public static func resolveDeliverables(
    authoritative: [BotDeliverable]?,
    fallback: [BotDeliverable]?
  ) -> [BotDeliverable] {
    if let authoritative { return authoritative }
    return fallback ?? []
  }

  /// Places Personal Agent Bots first while preserving the relative order of all remaining items.
  public static func orderedFirst<Item>(
    _ items: [Item],
    id: (Item) -> String,
    personalIds: Set<String>
  ) -> [Item] {
    guard !personalIds.isEmpty else { return items }
    let personal = items.filter { personalIds.contains(id($0)) }
    guard !personal.isEmpty else { return items }
    let rest = items.filter { !personalIds.contains(id($0)) }
    return personal + rest
  }

  /// Reorders non-personal Bots in a strip without letting any drag displace pinned Personal Agents.
  public static func moveKeepingPersonalFirst(
    _ movingId: String,
    to targetId: String,
    shownIds: [String],
    personalIds: Set<String>,
    saved: String
  ) -> String? {
    guard !personalIds.contains(movingId), !personalIds.contains(targetId) else { return nil }
    let movable = shownIds.filter { !personalIds.contains($0) }
    return BotOrder.move(movingId, to: targetId, shownIds: movable, saved: saved)
  }

  /// Moves a Bot by index while refusing to move Personal Agent slots or drop ahead of them.
  public static func moveKeepingPersonalFirst(
    from sourceIndex: Int,
    to destinationIndex: Int,
    shownIds: [String],
    personalIds: Set<String>,
    saved: String
  ) -> String? {
    guard shownIds.indices.contains(sourceIndex), shownIds.indices.contains(destinationIndex) else { return nil }
    return moveKeepingPersonalFirst(
      shownIds[sourceIndex],
      to: shownIds[destinationIndex],
      shownIds: shownIds,
      personalIds: personalIds,
      saved: saved
    )
  }

  /// Effective auto-routing flag matching `#620`: honors explicit `bot.routing.acceptAutoRoute`,
  /// defaulting to `false` for private Bots and `true` for non-private Bots.
  public static func effectiveAcceptAutoRoute(for bot: BotView) -> Bool {
    if let explicit = bot.routing?.acceptAutoRoute { return explicit }
    return bot.collab?.isPrivate != true
  }

  /// Strips a desktop-qualified `kettu-host:<hostId>:` prefix if present, returning the raw path.
  public static func normalizeProjectPath(_ path: String) -> String {
    let prefix = "kettu-host:"
    guard path.hasPrefix(prefix) else { return path }
    let rest = path.dropFirst(prefix.count)
    guard let colon = rest.firstIndex(of: ":") else { return path }
    return String(rest[rest.index(after: colon)...])
  }

  /// Classification of a `bots.reassign` response for UI confirmation vs prompt recovery.
  public enum ReassignSubmissionOutcome: Equatable, Sendable {
    case succeeded
    case needsPrompt
    case noOpFailed
  }

  /// Classifies a `bots.reassign` result so `originalPromptUnavailable` or empty responses
  /// never fake a successful reassignment.
  ///
  /// The host sets `originalPromptUnavailable` on a reassignment it carried out from what it still
  /// had, too. Asking again then would only be refused as already reassigned.
  public static func classifyReassignResult(_ result: BotReassignResult) -> ReassignSubmissionOutcome {
    if result.request != nil || result.handoff != nil {
      return .succeeded
    }
    return result.originalPromptUnavailable == true ? .needsPrompt : .noOpFailed
  }

  /// Whether the user has to say again what the job is before it can be reassigned: the host lost
  /// its instructions in a restart, and no request of the job has them either.
  public static func reassignNeedsPrompt(handoff: BotHandoffView?, request: BotRequest?) -> Bool {
    guard handoff?.originalPromptUnavailable == true else { return false }
    return request?.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false
  }

  /// The `bots.reassign` call that gives a reassigned job back to `previous`, or nil when the
  /// host's answer does not say where the job is now.
  public static func undoReassignParams(
    _ result: BotReassignResult, previous: BotReassignTarget
  ) -> BotReassignParams? {
    if let request = result.request {
      return BotReassignParams(requestId: request.id, target: previous, rememberRule: false)
    }
    if let handoff = result.handoff {
      return BotReassignParams(handoffId: handoff.id, target: previous, rememberRule: false)
    }
    return nil
  }

  /// Returns true when a Bot row in `BotReassignSheet` is eligible to be selected and submitted.
  public static func canSelectReassignCandidate(
    _ candidate: BotView,
    currentTargetBotId: String?,
    hostOnline: Bool,
    busy: Bool
  ) -> Bool {
    guard hostOnline, !busy, !candidate.paused else { return false }
    if let current = currentTargetBotId, !current.isEmpty, candidate.id == current {
      return false
    }
    return true
  }

  /// Filters persistent Bots eligible as reassignment targets from `originatingBotId`.
  /// Private Bots are excluded unless they explicitly list `originatingBotId` in `collab.exceptions`.
  /// Active Bots are sorted before paused Bots; pass `includePaused: false` for auto-route displays.
  public static func reassignCandidates(
    from bots: [BotView],
    originatingBotId: String,
    currentTargetBotId: String? = nil,
    includePaused: Bool = true
  ) -> [BotView] {
    let filtered = bots.filter { candidate in
      guard candidate.id != originatingBotId else { return false }
      if !includePaused && candidate.paused { return false }
      let isCurrent = currentTargetBotId.map { !$0.isEmpty && $0 == candidate.id } ?? false
      if isCurrent { return true }
      if candidate.collab?.isPrivate == true {
        return candidate.collab?.exceptions.contains(originatingBotId) == true
      }
      if candidate.collab?.acceptHandoffs == false {
        return false
      }
      return true
    }
    let active = filtered.filter { !$0.paused }
    let paused = filtered.filter(\.paused)
    return active + paused
  }

  /// Where a handed-off job stands, and the request that says so.
  public struct HandoffState: Hashable, Sendable {
    public let status: BotRequestStatus
    public let request: BotRequest?

    public init(status: BotRequestStatus, request: BotRequest?) {
      self.status = status
      self.request = request
    }
  }

  /// Resolves where a handed-off job stands. The hand-off itself only knows running, completed and
  /// failed; queued, waiting for the user or a computer, expired and cancelled come from the
  /// request the host made for it, linked by `source.handoffId`.
  public static func handoffState(
    handoffId: String?,
    status: BotHandoffStatus,
    summary: String? = nil,
    dispatches: [BotHandoffDispatchRef]? = nil,
    requests: [BotRequest]
  ) -> HandoffState {
    let handoffId = handoffId.flatMap { $0.isEmpty ? nil : $0 }
    let dispatched = Set((dispatches ?? []).map(\.requestId))
    let linked = requests.filter { request in
      guard request.reassignedTo == nil, request.supersededBy == nil else { return false }
      if dispatched.contains(request.id) { return true }
      return handoffId != nil && request.source.handoffId == handoffId
    }
    let newest = linked.max { ($0.endedAt ?? $0.updatedAt) < ($1.endedAt ?? $1.updatedAt) }

    switch status {
    case .running:
      // Work that ended does not end the job: its Bot may still be writing it up or have more to do.
      let request = linked.filter { !$0.status.isTerminal }.max {
        (openUrgency($0.status), $0.updatedAt) < (openUrgency($1.status), $1.updatedAt)
      }
      let status: BotRequestStatus =
        switch request?.status {
        case .waitingUser, .approvalTimeout: .waitingUser
        case .waitingHost: .waitingHost
        case .queued: .queued
        default: .running
        }
      return HandoffState(status: status, request: request ?? newest)

    case .completed:
      return HandoffState(
        status: .delivered,
        request: linked.filter { $0.status == .delivered }
          .max { ($0.endedAt ?? $0.updatedAt) < ($1.endedAt ?? $1.updatedAt) } ?? newest)

    case .failed:
      let status: BotRequestStatus =
        switch newest?.status {
        case .failed: .failed
        case .expired: .expired
        case .cancelled: .cancelled
        default: BotJobEnding(summary)?.status ?? .failed
        }
      return HandoffState(status: status, request: newest)
    }
  }

  /// Which of a job's open requests says where it stands: the one that needs the most first.
  private static func openUrgency(_ status: BotRequestStatus) -> Int {
    switch status {
    case .waitingUser, .approvalTimeout: 3
    case .waitingHost: 2
    case .queued: 1
    default: 0
    }
  }

  /// The thread entry with a finished job's result, the newest first.
  ///
  /// A notification names the request, while the result of a handed-off job only names its
  /// hand-off, so `requests` is needed to go from one to the other.
  public static func resultEntryId(
    forRequestId requestId: String?,
    handoffId: String? = nil,
    requests: [BotRequest] = [],
    in entries: [ThreadEntry]
  ) -> String? {
    let job = jobIds(requestId: requestId, handoffId: handoffId, requests: requests)
    for entry in entries.reversed() {
      switch entry {
      case .botDeliverables(let e):
        if let id = job.requestId, e.requestId == id { return e.id }
        if let id = job.handoffId, e.handoffId == id { return e.id }
      case .botDelivery(let e):
        if let id = job.requestId, e.requestId == id { return e.id }
      case .user(let u):
        guard let handoff = u.from?.handoff else { continue }
        if let id = job.requestId, handoff.requestId == id || handoff.id == id { return u.id }
        if let id = job.handoffId, handoff.id == id { return u.id }
      default:
        break
      }
    }
    return nil
  }

  /// The thread entry with a finished job's result, or its receipt while the result has not
  /// arrived, so tapping a completion notification or a "Returned" receipt jumps to it.
  public static func deliverableEntryId(
    forRequestId requestId: String?,
    handoffId: String? = nil,
    requests: [BotRequest] = [],
    in entries: [ThreadEntry]
  ) -> String? {
    if let result = resultEntryId(
      forRequestId: requestId, handoffId: handoffId, requests: requests, in: entries)
    {
      return result
    }
    let job = jobIds(requestId: requestId, handoffId: handoffId, requests: requests)
    for entry in entries.reversed() {
      switch entry {
      case .botReceipt(let e):
        if let id = job.requestId, e.jobs.contains(where: { $0.requestId == id }) { return e.id }
        if let id = job.handoffId, e.jobs.contains(where: { $0.handoffId == id }) { return e.id }
      case .botDispatch(let e):
        if let id = job.requestId, e.requestId == id { return e.id }
      case .botHandoff(let e):
        if let id = job.handoffId, e.handoffId == id { return e.id }
      default:
        break
      }
    }
    return nil
  }

  private static func jobIds(
    requestId: String?, handoffId: String?, requests: [BotRequest]
  ) -> (requestId: String?, handoffId: String?) {
    let requestId = requestId?.isEmpty == false ? requestId : nil
    let linked = requestId.flatMap { id in requests.first { $0.id == id }?.source.handoffId }
    return (requestId, [handoffId, linked].compactMap(\.self).first { !$0.isEmpty })
  }

  /// Builds a clean localized composer quote for asking the assistant to revise an artifact.
  public static func artifactRevisionQuote(title: String, version: Int?) -> String {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = cleanTitle.isEmpty ? ty("this artifact") : cleanTitle
    if let version, version > 0 {
      return ty("Please revise “\(name)” (v\(version)): ")
    }
    return ty("Please revise “\(name)”: ")
  }

  /// Builds a clean localized composer quote for asking the assistant to revise a returned job.
  public static func deliverableRevisionQuote(title: String) -> String {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanTitle.isEmpty else { return ty("Please revise this result: ") }
    return ty("Please revise “\(cleanTitle)”: ")
  }
}
