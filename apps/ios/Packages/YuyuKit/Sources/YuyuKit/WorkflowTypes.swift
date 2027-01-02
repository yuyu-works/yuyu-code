import Foundation

// Workflows and the tasks that run through them, as the host shares them: a workflow is a
// flowchart of steps, a task runs one requirement through it, each agent step in a session of its
// own. Field names match the host's JSON; times are milliseconds since 1970. Kinds and states this
// version does not know decode as `unknown`, so a newer host never fails a whole task.

extension RawRepresentable where RawValue == String {
  init(lenient decoder: any Decoder, or fallback: Self) throws {
    self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? fallback
  }
}

/// How fast or careful a task should be; handed to every agent that picks, nothing more.
public enum Pace: String, Codable, Hashable, Sendable, CaseIterable {
  case quick, balanced, thorough

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .balanced) }
}

public enum StepBy: String, Codable, Hashable, Sendable {
  case agent, you, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// What a step must hand in: a document artifact, a conclusion among its outcomes, or a note.
public enum HandIn: String, Codable, Hashable, Sendable {
  case document, outcome, note, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

public enum TaskEnd: String, Codable, Hashable, Sendable {
  case done, dropped, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// One arrow of a step: where an outcome goes, to steps or to the task's end.
public struct WorkflowOutcome: Codable, Hashable, Sendable {
  public var name: String
  /// The steps it starts, several at once for parallel work; empty when it ends the task.
  public var to: [String]
  public var end: TaskEnd?
  /// This arrow's own send-back limit, when it points back; the workflow's otherwise.
  public var limit: Int?
}

/// The MCP servers and Skills a step's session is handed, by the names Kettu knows them by.
public struct StepTools: Codable, Hashable, Sendable {
  public var mcp: [String]
  public var skills: [String]

  public init(mcp: [String] = [], skills: [String] = []) {
    self.mcp = mcp
    self.skills = skills
  }
}

public struct WorkflowStep: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var name: String
  /// What to do; on a person's step, what to ask them.
  public var prompt: String
  public var by: StepBy
  public var handIn: HandIn
  public var outcomes: [WorkflowOutcome]
  /// First nonblank line of the actual instruction, independent of the agent selection hint.
  public var promptPreview: String? {
    for line in prompt.split(whereSeparator: \.isNewline) {
      let text = line.trimmingCharacters(in: .whitespaces)
      if !text.isEmpty { return VisibleText.singleLine(text) }
    }
    return nil
  }

  /// The person approves what it hands in before its arrow is followed.
  public var youReview: Bool
  /// Free text for whoever picks the step's agent.
  public var hint: String?
  /// The steps it reviews, whose agent and model it must not share.
  public var reviewOf: [String]
  public var tools: StepTools
  public var role: String?
  public var host: String?
  public var project: String?
  public var permission: String?
  public var allowedPaths: [String]?
  public var interactive: Bool?
  public var mode: String?
  public var output: String?

  public init(
    id: String,
    name: String,
    prompt: String,
    by: StepBy,
    handIn: HandIn,
    outcomes: [WorkflowOutcome],
    youReview: Bool,
    hint: String? = nil,
    reviewOf: [String] = [],
    tools: StepTools = StepTools(mcp: [], skills: []),
    role: String? = nil,
    host: String? = nil,
    project: String? = nil,
    permission: String? = nil,
    allowedPaths: [String]? = nil,
    interactive: Bool? = nil,
    mode: String? = nil,
    output: String? = nil
  ) {
    self.id = id
    self.name = name
    self.prompt = prompt
    self.by = by
    self.handIn = handIn
    self.outcomes = outcomes
    self.youReview = youReview
    self.hint = hint
    self.reviewOf = reviewOf
    self.tools = tools
    self.role = role
    self.host = host
    self.project = project
    self.permission = permission
    self.allowedPaths = allowedPaths
    self.interactive = interactive
    self.mode = mode
    self.output = output
  }
}

/// A workflow's name, description, step names and outcome names in another language.
public struct WorkflowLocale: Codable, Hashable, Sendable {
  public var name: String?
  public var description: String?
  public var steps: [String: String]?
  public var outcomes: [String: [String: String]]?

  public init(
    name: String? = nil,
    description: String? = nil,
    steps: [String: String]? = nil,
    outcomes: [String: [String: String]]? = nil
  ) {
    self.name = name
    self.description = description
    self.steps = steps
    self.outcomes = outcomes
  }
}

public struct Workflow: Codable, Hashable, Sendable {
  public var format: Int
  public var name: String
  public var description: String
  public var locales: [String: WorkflowLocale]
  public var sendBackLimit: Int
  public var parallel: Int?
  public var maxRounds: Int?
  public var maxDurationMinutes: Int?
  /// In forward order; the first is the start. An arrow to itself or an earlier step sends back.
  public var steps: [WorkflowStep]

  /// The step's index, nil when the workflow has none by that id.
  public func stepIndex(_ stepId: String) -> Int? { steps.firstIndex { $0.id == stepId } }

  /// Whether an outcome of `from` points back: to itself or an earlier step.
  public func isBack(from stepId: String, _ outcome: WorkflowOutcome) -> Bool {
    guard let at = stepIndex(stepId) else { return false }
    return outcome.to.contains { (stepIndex($0) ?? .max) <= at }
  }

  /// The workflow's locale entry for `locale` in the desktop fallback order.
  private func localeEntry(_ locale: String?) -> WorkflowLocale? {
    guard let locale else { return nil }
    return PluginText.pickLocale(locales, locale: locale)
  }

  /// A step's name in `locale` when the workflow has one, else the file's own.
  public func stepName(_ stepId: String, locale: String? = nil) -> String {
    if let own = localeEntry(locale)?.steps?[stepId], !own.isEmpty { return own }
    return steps.first { $0.id == stepId }?.name ?? stepId
  }

  /// An outcome's name in `locale` when the workflow has one, else the file's own.
  /// Only for showing it: reports, comparisons and answers keep the file's own name.
  public func outcomeName(_ stepId: String, _ outcome: String, locale: String? = nil) -> String {
    if let own = localeEntry(locale)?.outcomes?[stepId]?[outcome], !own.isEmpty { return own }
    return outcome
  }

  /// The workflow's name and description in `locale`, falling back to the file's own.
  public func text(locale: String? = nil) -> (name: String, description: String) {
    let own = localeEntry(locale)
    let localizedName = own?.name.flatMap { $0.isEmpty ? nil : $0 }
    return (localizedName ?? name, own?.description ?? description)
  }
}

extension Workflow {
  /// The text only a list or a translation shows is read as empty when a host leaves it out.
  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    format = try c.decode(Int.self, forKey: .format)
    name = try c.decode(String.self, forKey: .name)
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    locales = try c.decodeIfPresent([String: WorkflowLocale].self, forKey: .locales) ?? [:]
    sendBackLimit = try c.decode(Int.self, forKey: .sendBackLimit)
    parallel = try c.decodeIfPresent(Int.self, forKey: .parallel)
    maxRounds = try c.decodeIfPresent(Int.self, forKey: .maxRounds)
    maxDurationMinutes = try c.decodeIfPresent(Int.self, forKey: .maxDurationMinutes)
    steps = try c.decode([WorkflowStep].self, forKey: .steps)
  }
}

/// Where the validator found a problem: a path such as `steps[2].outcomes[0].to`, and why.
public struct WorkflowProblem: Codable, Hashable, Sendable {
  public var at: String
  public var message: String
  public var code: String?
  public var params: JSONObject?

  public var shownMessage: String { HostMessage.worded(message, code: code, params: params) ?? message }
}

/// Official workflows ship with Kettu; the rest are the user's, by how they came.
public enum WorkflowSource: String, Codable, Hashable, Sendable {
  case official, github, file, agent, user, community, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

public enum WorkflowOrigin: Hashable, Sendable, Decodable {
  /// The file's page or raw URL as given.
  case github(url: String)
  /// The file name the user picked.
  case file(name: String)
  case agent(sessionId: String, agentId: String)
  /// A listing of the Kettu Marketplace, at the version written into the library.
  case community(listingId: String, version: String, handle: String, slug: String)
  case unknown

  private enum Keys: String, CodingKey { case kind, url, name, sessionId, agentId, listingId, version, handle, slug }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "github": self = .github(url: try c.decode(String.self, forKey: .url))
    case "file": self = .file(name: try c.decode(String.self, forKey: .name))
    case "agent":
      self = .agent(
        sessionId: try c.decode(String.self, forKey: .sessionId), agentId: try c.decode(String.self, forKey: .agentId))
    case "community":
      self = .community(
        listingId: try c.decode(String.self, forKey: .listingId), version: try c.decode(String.self, forKey: .version),
        handle: try c.decode(String.self, forKey: .handle), slug: try c.decode(String.self, forKey: .slug))
    default: self = .unknown
    }
  }
}

/// Whether a workflow may start tasks: an official one always; one of the library only while its
/// content is the one the user approved. `changed` was approved, then changed.
public enum WorkflowApproval: String, Codable, Hashable, Sendable {
  case official, approved, pending, changed, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// Who does a step: an agent with its model and effort; nil ones leave the agent's own.
/// Computer-set fields (`fast`, `serviceTier`, `host`, `project`, `permissionMode`) stay as raw
/// JSON values so omitted keys and explicit `null` stay distinct on the wire.
public struct StepPick: Codable, Hashable, Sendable {
  public static let extraKeys: [String] = ["fast", "serviceTier", "host", "project", "permissionMode"]

  public var agentId: String
  public var model: String?
  public var effort: String?
  public var extra: JSONObject

  private enum CodingKeys: String, CodingKey {
    case agentId, model, effort, fast, serviceTier, host, project, permissionMode
  }

  private static let extraCodingKeys: [(CodingKeys, String)] = [
    (.fast, "fast"),
    (.serviceTier, "serviceTier"),
    (.host, "host"),
    (.project, "project"),
    (.permissionMode, "permissionMode"),
  ]

  public init(agentId: String, model: String?, effort: String?, extra: JSONObject = [:]) {
    self.agentId = agentId
    self.model = model
    self.effort = effort
    var kept: JSONObject = [:]
    for key in Self.extraKeys {
      if let value = extra[key] { kept[key] = value }
    }
    self.extra = kept
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    agentId = try c.decode(String.self, forKey: .agentId)
    model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? nil
    effort = (try? c.decodeIfPresent(String.self, forKey: .effort)) ?? nil
    var kept: JSONObject = [:]
    for (key, name) in Self.extraCodingKeys where c.contains(key) {
      if (try? c.decodeNil(forKey: key)) == true {
        kept[name] = .null
      } else if let value = try? c.decode(JSONValue.self, forKey: key) {
        kept[name] = value
      }
    }
    extra = kept
  }

  public func encode(to encoder: any Encoder) throws {
    // The host checks for null, not a missing key, when the agent's own is meant.
    var c = encoder.container(keyedBy: CodingKeys.self)
    for (key, name) in Self.extraCodingKeys {
      guard let value = extra[name] else { continue }
      if value == .null {
        try c.encodeNil(forKey: key)
      } else {
        try c.encode(value, forKey: key)
      }
    }
    try c.encode(agentId, forKey: .agentId)
    try c.encode(model, forKey: .model)
    try c.encode(effort, forKey: .effort)
  }
}

/// Keeps computer-only fields (`host`, `project`, `permissionMode`, and `fast`/`serviceTier` while
/// the agent stays the same) from the pick a phone replaces, matching host `phoneStepPick`.
public func phoneStepPick(_ pick: StepPick?, own: StepPick?, workflow: StepPick? = nil) -> StepPick? {
  guard let pick else { return nil }
  var extra: JSONObject = [:]
  if let own {
    for key in ["host", "project", "permissionMode"] {
      if let value = own.extra[key] { extra[key] = value }
    }
  }
  let speed = own ?? workflow
  let keepsSpeed =
    speed?.agentId == pick.agentId && pick.extra["fast"] == nil && pick.extra["serviceTier"] == nil
  if keepsSpeed, let speed {
    for key in ["fast", "serviceTier"] {
      if let value = speed.extra[key] { extra[key] = value }
    }
  }
  for key in StepPick.extraKeys {
    if let value = pick.extra[key] { extra[key] = value }
  }
  return StepPick(agentId: pick.agentId, model: pick.model, effort: pick.effort, extra: extra)
}

/// Why an enabled workflow cannot start a task now, most pressing first.
public enum WorkflowBlock: Hashable, Sendable {
  case unreadable, problems, pending, changed, unavailable

  /// Approval waits on the person, the rest on the file or an unknown host state.
  public var waits: Bool { self == .pending || self == .changed }
}

/// An unreadable row has no actionable entry, even when part of its header decoded.
public struct WorkflowListRow: Identifiable, Sendable {
  public let id: String
  public let name: String?
  public let entry: WorkflowEntry?

  public init(_ entry: WorkflowEntry) {
    id = "entry:\(entry.id)"
    name = entry.name
    self.entry = entry
  }

  init(index: Int, raw: JSONValue, duplicates: Set<String>) {
    if let key = raw["id"]?.stringValue, !key.isEmpty, !duplicates.contains(key),
      let decoded = try? raw.decode(as: WorkflowEntry.self)
    {
      self.init(decoded)
    } else {
      self.init(unreadable: index, name: raw["name"]?.stringValue)
    }
  }

  private init(unreadable index: Int, name: String?) {
    id = "unreadable:\(index)"
    self.name = name
    entry = nil
  }
}

public struct WorkflowEntry: Decodable, Hashable, Sendable, Identifiable {
  public var id: String
  public var source: WorkflowSource
  /// Nil when the file does not read; `problems` says why.
  public var workflow: Workflow?
  /// The workflow's name, or the file's when it does not read.
  public var name: String
  /// Empty for one that can be used.
  public var problems: [WorkflowProblem]
  public var approval: WorkflowApproval
  /// SHA-256 of the file as read, hex; what an approval names.
  public var hash: String
  public var origin: WorkflowOrigin?
  /// The file on the host; nil for an official workflow.
  public var file: String?
  public var addedAt: Double?
  /// When the current or last approved version was approved; nil before approval or on an older record or host.
  public var approvedAt: Double?
  /// When an approved workflow's file changed; nil while unchanged, unapproved, or on an older host.
  public var changedAt: Double?
  /// Who does each step for every task of this workflow, by step id; Auto for the rest.
  public var pins: [String: StepPick]
  /// A newer version staged alongside an approved or edited workflow until the user approves it.
  public struct PendingVersion: Decodable, Hashable, Sendable {
    public var hash: String
    public var version: String?
    public var at: Double?
    /// Whether the user edited the current file; nil when unknown or from an older host.
    public var edited: Bool?
    /// Whether the host supports `workflows.keepMine` for this waiting version.
    public var keepable: Bool?

    private enum CodingKeys: String, CodingKey { case hash, version, at, edited, keepable }

    public init(
      hash: String,
      version: String? = nil,
      at: Double? = nil,
      edited: Bool? = nil,
      keepable: Bool? = nil
    ) {
      self.hash = hash
      self.version = version
      self.at = at
      self.edited = edited
      self.keepable = keepable
    }

    /// True when the user may choose between taking the new version and keeping their own file.
    public var choosesVersion: Bool { keepable == true && edited != false }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      let decodedHash = try c.decode(String.self, forKey: .hash)
      guard !decodedHash.isEmpty else {
        throw DecodingError.dataCorruptedError(
          forKey: .hash, in: c, debugDescription: "pending hash must not be empty")
      }
      hash = decodedHash
      version = try c.decodeIfPresent(String.self, forKey: .version)
      let decodedAt = try c.decodeIfPresent(Double.self, forKey: .at)
      if let decodedAt, !decodedAt.isFinite {
        throw DecodingError.dataCorruptedError(
          forKey: .at, in: c, debugDescription: "pending timestamp must be finite")
      }
      at = decodedAt
      edited = try c.decodeIfPresent(Bool.self, forKey: .edited)
      keepable = try c.decodeIfPresent(Bool.self, forKey: .keepable)
    }
  }

  /// Whether this workflow is enabled in the workflow menu; omitted by older hosts (treated as true).
  public var enabled: Bool?
  /// Whether the file differs from what its source last wrote; nil when unknown or from an older host.
  public var edited: Bool?
  /// Staged replacement version waiting for approval; absent on older hosts or when none is staged.
  public var pending: PendingVersion?

  private enum CodingKeys: String, CodingKey {
    case id, source, workflow, name, problems, approval, hash, origin, file, addedAt, approvedAt, changedAt,
      pins, enabled, edited, pending
  }

  /// Whether the user chooses between keeping their own version and adopting the waiting update.
  public var choosesVersion: Bool { pending?.choosesVersion == true }

  /// Whether this workflow is currently enabled.
  public var isEnabled: Bool { enabled ?? true }

  /// Newer of the installed community version and any staged `pending` version, or nil if not from the Marketplace.
  public var settledCommunityVersion: String? {
    guard case .community(_, let originVersion, _, _)? = origin else { return nil }
    let staged = pending?.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !staged.isEmpty, MarketVersion.compare(staged, originVersion) > 0 {
      return staged
    }
    return originVersion
  }

  /// Why this workflow cannot start a task when enabled, most pressing first; nil when readable,
  /// valid and approved.
  public var block: WorkflowBlock? {
    if workflow == nil { return .unreadable }
    if approval == .pending { return .pending }
    if approval == .changed { return .changed }
    if !problems.isEmpty { return .problems }
    if approval != .official && approval != .approved { return .unavailable }
    return nil
  }

  /// It reads, has no problem, is enabled and is approved, so a new task may use it.
  public var usable: Bool {
    workflow != nil && problems.isEmpty && isEnabled && (approval == .official || approval == .approved)
  }
}

extension WorkflowEntry {
  /// Decodes optional `pending` leniently so a malformed value never turns a valid workflow unreadable.
  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    source = try c.decode(WorkflowSource.self, forKey: .source)
    workflow = try c.decodeIfPresent(Workflow.self, forKey: .workflow)
    name = try c.decode(String.self, forKey: .name)
    problems = try c.decode([WorkflowProblem].self, forKey: .problems)
    approval = try c.decode(WorkflowApproval.self, forKey: .approval)
    hash = try c.decode(String.self, forKey: .hash)
    origin = try c.decodeIfPresent(WorkflowOrigin.self, forKey: .origin)
    file = try c.decodeIfPresent(String.self, forKey: .file)
    addedAt = try c.decodeIfPresent(Double.self, forKey: .addedAt)
    approvedAt = try c.decodeIfPresent(Double.self, forKey: .approvedAt)
    changedAt = try c.decodeIfPresent(Double.self, forKey: .changedAt)
    pins =
      (try? c.decodeIfPresent([String: JSONValue].self, forKey: .pins))?.compactMapValues {
        try? $0.decode(as: StepPick.self)
      } ?? [:]
    enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled)
    edited = (try? c.decodeIfPresent(Bool.self, forKey: .edited)) ?? nil
    pending = (try? c.decodeIfPresent(PendingVersion.self, forKey: .pending)) ?? nil
  }
}

/// Pure filtering and default-selection helpers for New session's Workflow menu, matching host
/// `usable` semantics.
public enum WorkflowMenu {
  /// Workflows shown in New session's Workflow menu: disabled workflows are hidden, while enabled
  /// entries that still wait on approval or cannot run stay visible as blocked rows.
  public static func entries(from library: [WorkflowEntry]) -> [WorkflowEntry] {
    library.filter(\.isEnabled)
  }

  /// Workflows that can start a new task right now.
  public static func usableEntries(from library: [WorkflowEntry]) -> [WorkflowEntry] {
    library.filter(\.usable)
  }

  /// The first workflow eligible for automatic default selection in Workflow mode.
  public static func defaultEntry(in entries: [WorkflowEntry]) -> WorkflowEntry? {
    entries.first(where: \.usable)
  }

  /// Resolves the active workflow for Workflow mode: keeps `rememberedId` only while it is still
  /// `usable`, otherwise falls back to the first `usable` entry.
  public static func resolve(
    rememberedId: String?,
    in entries: [WorkflowEntry]
  ) -> (entry: WorkflowEntry, workflow: Workflow)? {
    if let id = rememberedId,
      let entry = entries.first(where: { $0.id == id }),
      entry.usable,
      let workflow = entry.workflow
    {
      return (entry, workflow)
    }
    if let first = defaultEntry(in: entries), let workflow = first.workflow {
      return (first, workflow)
    }
    return nil
  }
}

/// The workflow chosen for each project, kept on this device as the desktop keeps it, so New
/// session in a project starts as it was left; a project not listed starts as Chat.
public struct WorkflowChoice {
  public static let defaultsKey = "workflowChoice"
  private let defaults: UserDefaults
  private var chosen: [String: String]

  public init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    self.chosen = defaults.dictionary(forKey: Self.defaultsKey) as? [String: String] ?? [:]
  }

  private static func key(host: String, project: String) -> String { "\(host)\n\(project)" }

  public func chosen(host: String, project: String) -> String? {
    chosen[Self.key(host: host, project: project)]
  }

  public mutating func choose(_ workflowId: String?, host: String, project: String) {
    let entryKey = Self.key(host: host, project: project)
    guard chosen[entryKey] != workflowId else { return }
    chosen[entryKey] = workflowId
    defaults.set(chosen, forKey: Self.defaultsKey)
  }

  /// Persists `workflowId` when it is `nil` (Chat) or names a `usable` entry in `entries`.
  /// Returns `true` when the selection was accepted.
  @discardableResult
  public mutating func chooseUsable(
    _ workflowId: String?,
    host: String,
    project: String,
    entries: [WorkflowEntry]
  ) -> Bool {
    guard let workflowId else {
      choose(nil, host: host, project: project)
      return true
    }
    guard entries.first(where: { $0.id == workflowId })?.usable == true else { return false }
    choose(workflowId, host: host, project: project)
    return true
  }

  /// Returns the active usable workflow for `(host, project)`, falling back to the first `usable`
  /// entry when the persisted choice is missing or no longer `usable`.
  public func resolve(
    host: String,
    project: String,
    entries: [WorkflowEntry]
  ) -> (entry: WorkflowEntry, workflow: Workflow)? {
    WorkflowMenu.resolve(rememberedId: chosen(host: host, project: project), in: entries)
  }

  /// Ensures `(host, project)` has a usable workflow selected when entering Workflow mode: keeps
  /// a still-usable persisted choice, otherwise falls back to and persists the first `usable`
  /// entry (or clears a stale persisted choice when the loaded library has no usable workflow).
  @discardableResult
  public mutating func selectForWorkflowMode(
    host: String,
    project: String,
    entries: [WorkflowEntry],
    loaded: Bool = true,
    error: String? = nil
  ) -> WorkflowEntry? {
    let remembered = chosen(host: host, project: project)
    if let resolved = WorkflowMenu.resolve(rememberedId: remembered, in: entries) {
      choose(resolved.entry.id, host: host, project: project)
      return resolved.entry
    }
    if remembered != nil, loaded, error == nil || !entries.isEmpty {
      choose(nil, host: host, project: project)
    }
    return nil
  }

  /// Reconciles any persisted workflow for `(host, project)` against the loaded library: keeps it
  /// only while it remains `usable`, otherwise replaces it with the first `usable` entry or clears
  /// it when none is usable. Preserves persisted state until the library finishes loading cleanly.
  @discardableResult
  public mutating func reconcile(
    host: String,
    project: String,
    entries: [WorkflowEntry],
    loaded: Bool,
    error: String? = nil
  ) -> String? {
    guard let remembered = chosen(host: host, project: project) else { return nil }
    guard loaded, error == nil || !entries.isEmpty else { return remembered }
    let next = WorkflowMenu.resolve(rememberedId: remembered, in: entries)?.entry.id
    choose(next, host: host, project: project)
    return next
  }
}

/// What a changed workflow was when the user last approved it, returned when the workflow is read
/// so clients can show what changed, when it was approved and when it changed.
public struct ApprovedWorkflow: Decodable, Hashable, Sendable {
  /// SHA-256 of the approved file as read, hex.
  public var hash: String
  /// The approved YAML file; nil when the approval predates keeping a copy.
  public var text: String?
  /// The parsed approved workflow; nil when `text` is absent or no longer reads.
  public var workflow: Workflow?
  /// When this version was approved; nil when the record predates keeping the time.
  public var approvedAt: Double?
  /// When the file changed after approval; nil while unchanged.
  public var changedAt: Double?
}

/// The waiting workflow version as read by `workflows.read`, for comparing beside the active copy.
public struct PendingWorkflowRead: Decodable, Hashable, Sendable {
  public var hash: String
  public var version: String?
  public var at: Double?
  public var edited: Bool?
  public var keepable: Bool?
  public var text: String
  /// Nil when the waiting version no longer reads or fails strict decoding.
  public var workflow: Workflow?
  /// Validation and tool problems blocking approval; empty when none or omitted by an older host.
  public var problems: [WorkflowProblem]
  /// True when a non-null `workflow` or `problems` payload failed to decode; strictly blocks approval.
  public var unreadablePayload: Bool

  private enum CodingKeys: String, CodingKey {
    case hash, version, at, edited, keepable, text, workflow, problems
  }

  public init(
    hash: String,
    version: String? = nil,
    at: Double? = nil,
    edited: Bool? = nil,
    keepable: Bool? = nil,
    text: String,
    workflow: Workflow?,
    problems: [WorkflowProblem] = [],
    unreadablePayload: Bool = false
  ) {
    self.hash = hash
    self.version = version
    self.at = at
    self.edited = edited
    self.keepable = keepable
    self.text = text
    self.workflow = workflow
    self.problems = problems
    self.unreadablePayload = unreadablePayload
  }

  public var choosesVersion: Bool { keepable == true && edited != false }

  private static let recognizedPermissions: Set<String> = ["read-only", "ask", "accept-edits", "auto"]
  private static let recognizedStepBys: Set<String> = ["agent", "you"]
  private static let recognizedHandIns: Set<String> = ["document", "outcome", "note"]
  private static let recognizedTaskEnds: Set<String> = ["done", "dropped"]

  private static func isNonEmptyStringArray(_ value: JSONValue) -> Bool {
    guard case .array(let items) = value else { return false }
    for item in items {
      guard case .string(let text) = item,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { return false }
    }
    return true
  }

  private static func isOptionalString(_ value: JSONValue?) -> Bool {
    guard let value, value != .null else { return true }
    if case .string = value { return true }
    return false
  }

  private static func isOptionalBool(_ value: JSONValue?) -> Bool {
    guard let value, value != .null else { return true }
    if case .bool = value { return true }
    return false
  }

  private static func isRequiredInt(_ value: JSONValue?, min: Int, max: Int? = nil) -> Bool {
    guard let value, value != .null else { return false }
    let intValue: Int
    switch value {
    case .int(let n): intValue = n
    case .double(let d):
      guard let exact = Int(exactly: d) else { return false }
      intValue = exact
    default: return false
    }
    if intValue < min { return false }
    if let max, intValue > max { return false }
    return true
  }

  private static func isOptionalPositiveInt(_ value: JSONValue?) -> Bool {
    guard let value, value != .null else { return true }
    return isRequiredInt(value, min: 1)
  }

  /// Validates the raw JSON structure of a staged workflow so unknown executors, duplicate or empty
  /// step ids, empty step lists, or malformed approval-relevant fields never pass silently.
  public static func isValidRawWorkflow(_ raw: JSONValue) -> Bool {
    guard case .object(let obj) = raw else { return false }
    guard isRequiredInt(obj["format"], min: 1, max: 2) else { return false }
    guard case .string = obj["name"] else { return false }
    if !isOptionalString(obj["description"]) { return false }
    if let locales = obj["locales"], locales != .null {
      guard case .object = locales else { return false }
    }
    guard isRequiredInt(obj["sendBackLimit"], min: 1) else { return false }
    if !isOptionalPositiveInt(obj["parallel"]) { return false }
    if !isOptionalPositiveInt(obj["maxRounds"]) { return false }
    if !isOptionalPositiveInt(obj["maxDurationMinutes"]) { return false }
    guard case .array(let rawSteps) = obj["steps"], !rawSteps.isEmpty else { return false }

    var seenIds = Set<String>()
    var seenTrimmedIds = Set<String>()
    for item in rawSteps {
      guard case .object(let step) = item else { return false }
      guard case .string(let id) = step["id"] else { return false }
      let trimmedId = id.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmedId.isEmpty, seenIds.insert(id).inserted, seenTrimmedIds.insert(trimmedId).inserted else {
        return false
      }
      guard case .string = step["name"] else { return false }
      guard case .string = step["prompt"] else { return false }
      guard case .string(let by) = step["by"], recognizedStepBys.contains(by) else { return false }
      guard case .bool = step["youReview"] else { return false }
      guard case .string(let rawHandIn) = step["handIn"], recognizedHandIns.contains(rawHandIn) else {
        return false
      }
      guard case .array(let outcomes) = step["outcomes"] else { return false }
      for outcomeItem in outcomes {
        guard case .object(let outcome) = outcomeItem else { return false }
        guard case .string = outcome["name"] else { return false }
        guard case .array(let targets) = outcome["to"] else { return false }
        for target in targets {
          guard case .string(let targetId) = target,
            !targetId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          else { return false }
        }
        if let end = outcome["end"], end != .null {
          guard case .string(let rawEnd) = end, recognizedTaskEnds.contains(rawEnd) else { return false }
        }
        if !isOptionalPositiveInt(outcome["limit"]) { return false }
      }
      guard let reviewOf = step["reviewOf"], reviewOf != .null, isNonEmptyStringArray(reviewOf) else {
        return false
      }
      guard let tools = step["tools"], tools != .null, case .object(let toolsObj) = tools else {
        return false
      }
      guard let mcp = toolsObj["mcp"], mcp != .null, isNonEmptyStringArray(mcp),
        let skills = toolsObj["skills"], skills != .null, isNonEmptyStringArray(skills)
      else { return false }
      if let permission = step["permission"], permission != .null {
        guard case .string(let rawPerm) = permission, recognizedPermissions.contains(rawPerm) else {
          return false
        }
      }
      if let allowedPaths = step["allowedPaths"], allowedPaths != .null {
        guard isNonEmptyStringArray(allowedPaths) else { return false }
      }
      if !isOptionalString(step["host"]) { return false }
      if !isOptionalString(step["project"]) { return false }
      if !isOptionalString(step["role"]) { return false }
      if !isOptionalString(step["mode"]) { return false }
      if !isOptionalString(step["output"]) { return false }
      if !isOptionalBool(step["interactive"]) { return false }
    }
    return true
  }

  /// Model-level completeness check for a staged workflow (also catches direct construction).
  public static func isCompleteWorkflow(_ workflow: Workflow) -> Bool {
    guard workflow.format == 1 || workflow.format == 2 else { return false }
    guard workflow.sendBackLimit >= 1 else { return false }
    guard !workflow.steps.isEmpty else { return false }
    var seenIds = Set<String>()
    var seenTrimmedIds = Set<String>()
    for step in workflow.steps {
      let trimmedId = step.id.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmedId.isEmpty, seenIds.insert(step.id).inserted, seenTrimmedIds.insert(trimmedId).inserted else {
        return false
      }
      guard step.by == .agent || step.by == .you else { return false }
      guard step.handIn == .document || step.handIn == .outcome || step.handIn == .note else {
        return false
      }
      for target in step.reviewOf where target.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return false
      }
      if let permission = step.permission, !recognizedPermissions.contains(permission) {
        return false
      }
      if let allowedPaths = step.allowedPaths {
        for path in allowedPaths where path.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          return false
        }
      }
      for mcp in step.tools.mcp where mcp.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return false
      }
      for skill in step.tools.skills where skill.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return false
      }
    }
    return true
  }

  /// True only when the waiting file was read cleanly, parsed completely, and has no problems.
  public var isApprovable: Bool {
    guard !hash.isEmpty, !text.isEmpty, let workflow, problems.isEmpty, !unreadablePayload else {
      return false
    }
    return Self.isCompleteWorkflow(workflow)
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let decodedHash = try c.decode(String.self, forKey: .hash)
    guard !decodedHash.isEmpty else {
      throw DecodingError.dataCorruptedError(
        forKey: .hash, in: c, debugDescription: "pending read hash must not be empty")
    }
    hash = decodedHash
    version = try c.decodeIfPresent(String.self, forKey: .version)
    let decodedAt = try c.decodeIfPresent(Double.self, forKey: .at)
    if let decodedAt, !decodedAt.isFinite {
      throw DecodingError.dataCorruptedError(
        forKey: .at, in: c, debugDescription: "pending read timestamp must be finite")
    }
    at = decodedAt
    edited = try c.decodeIfPresent(Bool.self, forKey: .edited)
    keepable = try c.decodeIfPresent(Bool.self, forKey: .keepable)
    text = try c.decode(String.self, forKey: .text)

    var payloadCorrupt = false
    if let rawWorkflow = try c.decodeIfPresent(JSONValue.self, forKey: .workflow), rawWorkflow != .null {
      if Self.isValidRawWorkflow(rawWorkflow),
        let decodedWorkflow = try? rawWorkflow.decode(as: Workflow.self),
        Self.isCompleteWorkflow(decodedWorkflow)
      {
        workflow = decodedWorkflow
      } else {
        workflow = nil
        payloadCorrupt = true
      }
    } else {
      workflow = nil
    }

    if let rawProblems = try c.decodeIfPresent(JSONValue.self, forKey: .problems), rawProblems != .null {
      if let decodedProblems = try? rawProblems.decode(as: [WorkflowProblem].self) {
        problems = decodedProblems
      } else {
        problems = []
        payloadCorrupt = true
      }
    } else {
      problems = []
    }
    unreadablePayload = payloadCorrupt
  }
}

/// A workflow's entry with the file's text as read, for its page; the text is nil for an official
/// one, `approved` carries what was approved before the file changed, and `pending` carries a
/// waiting newer version when present.
public struct WorkflowFile: Decodable, Hashable, Sendable {
  public var entry: WorkflowEntry
  public var text: String?
  /// What was approved before the file changed; nil while unapproved, unchanged, or from an older host.
  public var approved: ApprovedWorkflow?
  /// A newer version waiting for approval beside the active copy; nil when absent, malformed, or on older hosts.
  public var pending: PendingWorkflowRead?

  private enum CodingKeys: String, CodingKey { case entry, text, approved, pending }

  public init(
    entry: WorkflowEntry,
    text: String? = nil,
    approved: ApprovedWorkflow? = nil,
    pending: PendingWorkflowRead? = nil
  ) {
    self.entry = entry
    self.text = text
    self.approved = approved
    self.pending = pending
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    entry = try c.decode(WorkflowEntry.self, forKey: .entry)
    text = try c.decodeIfPresent(String.self, forKey: .text)
    approved = try c.decodeIfPresent(ApprovedWorkflow.self, forKey: .approved)
    pending = (try? c.decodeIfPresent(PendingWorkflowRead.self, forKey: .pending)) ?? nil
  }
}

/// Result of `workflows.approve`: the updated entry plus an optional backup copy id when adopting a
/// newer version replaced edits made to the user's file.
public struct ApprovedWorkflowReceipt: Decodable, Hashable, Sendable {
  public var entry: WorkflowEntry
  public var replacedCopy: String?

  private enum CodingKeys: String, CodingKey { case replacedCopy }

  public init(entry: WorkflowEntry, replacedCopy: String? = nil) {
    self.entry = entry
    self.replacedCopy = replacedCopy
  }

  public init(from decoder: any Decoder) throws {
    entry = try WorkflowEntry(from: decoder)
    let c = try decoder.container(keyedBy: CodingKeys.self)
    if let raw = try? c.decodeIfPresent(String.self, forKey: .replacedCopy) {
      let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      replacedCopy = trimmed.isEmpty ? nil : trimmed
    } else {
      replacedCopy = nil
    }
  }
}

/// A GitHub workflow read again; a changed file waits for approval again.
public struct WorkflowRefresh: Decodable, Hashable, Sendable {
  public var entry: WorkflowEntry
  public var changed: Bool
}

public struct WorkflowSettings: Decodable, Hashable, Sendable {
  public struct Agent: Decodable, Hashable, Sendable {
    public var agentId: String
    /// Auto may pick it.
    public var allowed: Bool
    /// What `allowed` is with no choice made: on for a subscription, off for an API key.
    public var byDefault: Bool
  }

  /// Agents of ordinary sessions see list_workflows and suggest_workflow.
  public var suggest: Bool
  /// The agents that can run workflow steps and whether Auto may pick them; disabled ones are left out.
  public var agents: [Agent]
}

// Tasks.

public enum TaskStatus: String, Codable, Hashable, Sendable {
  case running, done, dropped, cancelled, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// A step's state as the progress ring draws it: `done` green, `running` fox orange, `needsYou`
/// amber, `error` red, the rest gray.
public enum StepState: String, Codable, Hashable, Sendable {
  case notReached = "not_reached"
  case waiting, running
  case needsYou = "needs_you"
  case error, done, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// How a round's agent was chosen.
public enum PickedBy: Hashable, Sendable, Decodable {
  /// New session's tray or the suggestion card.
  case first
  case taskPin
  case workflowPin
  /// The step that handed off to it.
  case agent(stepId: String, roundId: String, agentId: String)
  /// A step sent back keeps its person.
  case previous(roundId: String)
  /// A person's step.
  case person
  case unknown

  private enum Keys: String, CodingKey { case kind, stepId, roundId, agentId }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "first": self = .first
    case "task_pin": self = .taskPin
    case "workflow_pin": self = .workflowPin
    case "agent":
      self = .agent(
        stepId: try c.decode(String.self, forKey: .stepId), roundId: try c.decode(String.self, forKey: .roundId),
        agentId: try c.decode(String.self, forKey: .agentId))
    case "previous": self = .previous(roundId: try c.decode(String.self, forKey: .roundId))
    case "person": self = .person
    default: self = .unknown
    }
  }
}

/// The user holds a step: they stopped it, or spoke into it. It waits until they let it go on.
public enum HeldByUser: String, Codable, Hashable, Sendable {
  case stopped, talking

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .talking) }
}

/// The workflow-hold state displayed in the bar tucked directly above a step session's composer.
public enum StepHoldBarState: Equatable, Sendable {
  /// The user stopped the step; Stop workflow is the primary action.
  case stopped
  /// The user spoke into the step; Keep going is the primary action.
  case talking(stepName: String)
  /// The whole workflow has been stopped; offers returning to the originating conversation when present.
  case workflowStopped(canReturnToOrigin: Bool)

  /// Resolves what the step hold bar should display for a step session.
  ///
  /// When the workflow is cancelled, `.workflowStopped` stays visible even while a turn runs so
  /// the user can always return to the originating conversation. While a step is held by the user,
  /// the bar hides during an active turn (`isActivelyRunning == true`) because the host keeps
  /// `heldByUser` set until the turn finishes, and reappears once the turn ends if still held.
  public static func resolve(
    taskStatus: TaskStatus?,
    heldByUser: HeldByUser?,
    isActivelyRunning: Bool,
    stepName: String,
    canReturnToOrigin: Bool
  ) -> StepHoldBarState? {
    if taskStatus == .cancelled {
      return .workflowStopped(canReturnToOrigin: canReturnToOrigin)
    }
    guard !isActivelyRunning, let heldByUser else { return nil }
    switch heldByUser {
    case .stopped:
      return .stopped
    case .talking:
      return .talking(stepName: stepName)
    }
  }
}

/// A round's state: `queued` waits for a free session, `starting` opens its session, `working` until
/// its report, `picking` until it picked who does the next steps, `reviewing` while the person
/// reviews what it handed in, `person` while a person's step waits for its answer, `stuck` while it
/// waits for Retry, `done` once its arrow was followed, `stopped` when a send back, the end or a
/// cancel stopped it.
public enum RoundState: String, Codable, Hashable, Sendable {
  case queued, starting, working, picking, reviewing, person, stuck, done, stopped, unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

public enum StuckReason: String, Codable, Hashable, Sendable {
  /// An arrow back was taken as often as it may be.
  case sendBackLimit = "send_back_limit"
  /// The session stopped without reporting, once after a reminder.
  case noReport = "no_report"
  /// The session stopped without picking, once after a reminder.
  case noPick = "no_pick"
  /// Three picks in a row did not hold.
  case picksRefused = "picks_refused"
  /// Its session was deleted.
  case sessionGone = "session_gone"
  /// Its session could not start.
  case startFailed = "start_failed"
  /// Merging a branch at the end conflicted or failed.
  case mergeFailed = "merge_failed"
  /// It changed files outside the paths it may change, which the detail lists.
  case pathsOutside = "paths_outside"
  case unknown

  public init(from decoder: any Decoder) throws { try self.init(lenient: decoder, or: .unknown) }
}

/// What a round was sent back with, shown on top of its session and given to its agent.
public struct SentBack: Decodable, Hashable, Sendable {
  /// The step that sent it back, or its own for a review.
  public var stepId: String
  public var roundId: String
  /// Nil for a review sent back.
  public var outcome: String?
  public var note: String?
  /// The open comments on the document it handed in, for a review sent back.
  public var comments: [String]
  /// `agent` or `person`.
  public var by: String
  /// Times this arrow was taken now, and how often it may be.
  public var count: Int
  public var limit: Int
}

/// The document artifact a round handed in, at the version it handed in.
public struct HandedDocument: Decodable, Hashable, Sendable {
  public var artifactId: String
  public var version: Int
  public var title: String
}

public struct RoundView: Decodable, Hashable, Sendable, Identifiable {
  public struct Stuck: Decodable, Hashable, Sendable {
    public var reason: StuckReason
    public var detail: String?
  }

  /// Branches still to merge at a join, and the files that conflict.
  public struct Merge: Decodable, Hashable, Sendable {
    public var branches: [String]
    public var conflicts: [String]
    public var error: String?
  }

  public var id: String
  public var stepId: String
  /// The step's round, from 1.
  public var n: Int
  public var state: RoundState
  /// Nil on a person's step.
  public var by: StepPick?
  public var pickedBy: PickedBy
  /// Why the picking agent chose it; the computer's own reason has a kind too.
  public var reason: String?
  public var reasonKind: String?
  public var reasonParams: JSONObject?
  public var sessionId: String?
  public var hostId: String? = nil
  /// The branch it works on: the task's, or a parallel branch's; nil outside Git.
  public var branch: String?
  public var queuedAt: Double
  public var startedAt: Double?
  public var endedAt: Double?
  public var outcome: String?
  public var note: String?
  public var document: HandedDocument?
  /// The files and links its report handed over, as the host sent them; `handedFiles` reads them.
  public var deliverables: [JSONValue]?
  public var sentBack: SentBack?
  public var stuck: Stuck?
  /// The session asks the person something: a permission, a question or a plan.
  public var asking: Bool?
  /// Non-nil when the user holds this round (stopped it or spoke into it); omitted by older hosts.
  public var heldByUser: HeldByUser?
  public var merge: Merge?

  public var shownReason: String? { HostMessage.worded(reason, code: reasonKind, params: reasonParams) }
  /// Waiting for the person's review with no document handed in, as a `hand_in: note` step does:
  /// the note is all there is to read, and Approve and Send back still answer it.
  public var isNoteOnlyReview: Bool { state == .reviewing && document == nil }

  /// The host checks unresolved comments as part of the review. Local counts can be stale.
  public func needsSendBackReason(note: String?) -> Bool {
    document == nil && note == nil
  }

  /// The files and links it handed over that this version can list.
  public var handedFiles: [TaskDeliveryEntry.Deliverable] {
    (deliverables ?? []).compactMap { try? $0.decode(as: TaskDeliveryEntry.Deliverable.self) }
  }
}

/// Why a step that should start cannot.
public enum BlockedReason: Hashable, Sendable, Decodable {
  /// The agent's plan limit is reached; the step starts at the reset.
  case limit(agentId: String, resetsAt: Double?)
  /// `why` is disabled, removed, harness, model, effort, no_kettu or not_ready.
  case unusable(agentId: String, why: String)
  /// No agent Auto may pick.
  case noAgent
  /// No agent handed off to it, so it needs a pin.
  case noPicker
  /// It waits for that round's agent to pick.
  case picking(roundId: String)
  /// Named MCP servers or Skills not installed and on.
  case tools(missing: [String])
  case hostOffline(host: String)
  /// The host isn't paired with the computer that runs the task.
  case hostUnknown(host: String)
  case projectUnknown(host: String, project: String)
  /// The task's Auto pool is empty, or none of its candidates can be used now.
  case poolUnavailable(empty: Bool, issues: [PoolIssue])
  /// `conflict` is pin or review: the pick is outside the pool, or a review has no other model.
  case poolConflict(conflict: String, agentId: String?, model: String?)
  case unknown

  /// Why one candidate of the Auto pool can't be used.
  public struct PoolIssue: Decodable, Hashable, Sendable {
    public var agentId: String
    public var model: String
    public var why: String
  }

  private enum Keys: String, CodingKey {
    case kind, agentId, resetsAt, why, roundId, missing, host, project, empty, issues, conflict, model
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "limit":
      self = .limit(
        agentId: try c.decode(String.self, forKey: .agentId),
        resetsAt: try c.decodeIfPresent(Double.self, forKey: .resetsAt))
    case "unusable":
      self = .unusable(
        agentId: try c.decode(String.self, forKey: .agentId), why: try c.decode(String.self, forKey: .why))
    case "no_agent": self = .noAgent
    case "no_picker": self = .noPicker
    case "picking": self = .picking(roundId: try c.decode(String.self, forKey: .roundId))
    // A field one of these lacks leaves it unknown, so the need stays on the page.
    case "tools":
      let missing = (try? c.decode([String].self, forKey: .missing)) ?? []
      self = missing.isEmpty ? .unknown : .tools(missing: missing)
    case "host_offline":
      self = (try? c.decode(String.self, forKey: .host)).map { .hostOffline(host: $0) } ?? .unknown
    case "host_unknown":
      self = (try? c.decode(String.self, forKey: .host)).map { .hostUnknown(host: $0) } ?? .unknown
    case "project_unknown":
      if let host = try? c.decode(String.self, forKey: .host),
        let project = try? c.decode(String.self, forKey: .project)
      {
        self = .projectUnknown(host: host, project: project)
      } else {
        self = .unknown
      }
    case "pool_unavailable":
      let empty = (try? c.decode(Bool.self, forKey: .empty)) ?? false
      let issues = (try? c.decode([PoolIssue].self, forKey: .issues)) ?? []
      self = empty || !issues.isEmpty ? .poolUnavailable(empty: empty, issues: issues) : .unknown
    case "pool_conflict":
      self =
        (try? c.decode(String.self, forKey: .conflict)).map {
          .poolConflict(
            conflict: $0, agentId: try? c.decode(String.self, forKey: .agentId),
            model: try? c.decode(String.self, forKey: .model))
        } ?? .unknown
    default: self = .unknown
    }
  }

  /// Whether Retry helps: what blocks it can be fixed elsewhere and tried again.
  public var canRetry: Bool {
    switch self {
    case .unusable, .noAgent, .tools, .projectUnknown: true
    default: false
    }
  }
}

/// The workflow's limit on rounds or time that paused a task, and where the task stood.
public struct PauseLimit: Hashable, Sendable {
  public enum Kind: String, Hashable, Sendable {
    case rounds = "max_rounds"
    case duration = "max_duration"
  }

  public var kind: Kind
  public var rounds: Int
  public var elapsedMs: Double
  /// Rounds, or minutes for `duration`.
  public var limit: Int

  public init(kind: Kind, rounds: Int, elapsedMs: Double, limit: Int) {
    (self.kind, self.rounds, self.elapsedMs, self.limit) = (kind, rounds, elapsedMs, limit)
  }
}

/// A pick made for a step ahead of its start.
public struct HeldPick: Decodable, Hashable, Sendable {
  public var by: StepPick
  public var pickedBy: PickedBy
  public var reason: String?
}

/// A step waiting to start: at a join, for a pick, or blocked.
public struct WaitingView: Decodable, Hashable, Sendable {
  public var stepId: String
  public var since: Double
  public var blocked: BlockedReason?
  /// The pick it will start with, when one was made ahead.
  public var pick: HeldPick?
}

/// What waits for the person on a task, newest last.
public enum TaskNeed: Hashable, Sendable, Decodable {
  /// A person's step waits for its answer.
  case person(stepId: String, roundId: String)
  /// What a step handed in waits for the person's review.
  case review(stepId: String, roundId: String)
  /// A step's session asks a permission, a question or a plan, or the step itself stopped to ask
  /// `question`, which a message in its session answers. Nil from a host before 0.1.103.
  case asking(stepId: String, roundId: String, sessionId: String, question: String?)
  case blocked(stepId: String, reason: BlockedReason)
  case stuck(stepId: String, roundId: String, reason: StuckReason, detail: String?)
  /// Merging the branches at the end conflicted or failed.
  case endMerge(stepId: String, conflicts: [String], error: String?, code: String?)
  /// The task reached the workflow's limit on rounds or time and waits to be extended.
  /// `limit` is nil when the host leaves out what the page needs to offer to continue.
  case paused(stepId: String, limit: PauseLimit?)
  case unknown

  private enum Keys: String, CodingKey {
    case kind, stepId, roundId, sessionId, question, reason, detail, conflicts, error, errorCode, rounds, elapsedMs,
      limit
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let step = { try c.decode(String.self, forKey: .stepId) }
    let round = { try c.decode(String.self, forKey: .roundId) }
    switch try c.decode(String.self, forKey: .kind) {
    case "person": self = .person(stepId: try step(), roundId: try round())
    case "review": self = .review(stepId: try step(), roundId: try round())
    case "asking":
      let question = try c.decodeIfPresent(String.self, forKey: .question)
      self = .asking(
        stepId: try step(), roundId: try round(), sessionId: try c.decode(String.self, forKey: .sessionId),
        question: question?.isEmpty == true ? nil : question)
    case "blocked": self = .blocked(stepId: try step(), reason: try c.decode(BlockedReason.self, forKey: .reason))
    case "stuck":
      self = .stuck(
        stepId: try step(), roundId: try round(), reason: try c.decode(StuckReason.self, forKey: .reason),
        detail: try c.decodeIfPresent(String.self, forKey: .detail))
    case "end_merge":
      self = .endMerge(
        stepId: try step(), conflicts: try c.decode([String].self, forKey: .conflicts),
        error: try c.decodeIfPresent(String.self, forKey: .error),
        code: try c.decodeIfPresent(String.self, forKey: .errorCode))
    case "circuit_breaker":
      var limit: PauseLimit?
      if let kind = (try? c.decode(String.self, forKey: .reason)).flatMap(PauseLimit.Kind.init),
        let rounds = try? c.decode(Int.self, forKey: .rounds),
        let elapsed = try? c.decode(Double.self, forKey: .elapsedMs),
        let max = try? c.decode(Int.self, forKey: .limit)
      {
        limit = PauseLimit(kind: kind, rounds: rounds, elapsedMs: elapsed, limit: max)
      }
      self = .paused(stepId: try step(), limit: limit)
    default: self = .unknown
    }
  }

  /// The step it is about; nil for one this version does not know.
  public var stepId: String? {
    switch self {
    case .person(let id, _), .review(let id, _), .asking(let id, _, _, _), .blocked(let id, _), .stuck(let id, _, _, _),
      .endMerge(let id, _, _, _), .paused(let id, _):
      id
    case .unknown: nil
    }
  }
}

/// An arrow the task took: solid lines on the flowchart; a send back counts its trips.
public struct ArrowView: Decodable, Hashable, Sendable {
  public var from: String
  public var outcome: String
  public var to: [String]
  public var back: Bool
  public var taken: Int
  /// For an arrow back.
  public var limit: Int?
}

public struct TaskNote: Decodable, Hashable, Sendable {
  public var at: Double
  public var text: String
}

/// A workflow edge carried on a `TaskSummary` so list rows can draw branches, joins, and send-back
/// loops without fetching per-row task details. Intentionally omits `id` and `agentId`.
public struct TaskSummaryEdge: Codable, Hashable, Sendable {
  public var from: String
  public var outcome: String
  /// Optional localized label from the host; falls back to `outcome`.
  public var label: String?
  /// Target step ids (multiple elements indicate parallel fan-out; empty when `end != nil`).
  public var to: [String]
  public var end: TaskEnd?
  public var back: Bool?
  public var taken: Int?
  public var limit: Int?

  public init(
    from: String,
    outcome: String,
    label: String? = nil,
    to: [String],
    end: TaskEnd? = nil,
    back: Bool? = nil,
    taken: Int? = nil,
    limit: Int? = nil
  ) {
    self.from = from
    self.outcome = outcome
    self.label = label
    self.to = to
    self.end = end
    self.back = back
    self.taken = taken
    self.limit = limit
  }

  public var isBack: Bool { back == true }
  public var takenCount: Int { taken ?? 0 }
  public var shownLabel: String {
    if let label, !label.isEmpty { return label }
    return outcome
  }
}

public struct TaskStepSummary: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var name: String
  /// The name its latest round's agent gave it; nil before one and from an older host.
  public var generatedTitle: String?
  /// Optional localized step label supplied by newer hosts; falls back to `name`.
  public var displayName: String? = nil
  /// Optional step mode (`review`, `auto`, `person`) from newer hosts.
  public var mode: String? = nil
  public var state: StepState
  /// What it asked the person and waits for; nil otherwise and from an older host.
  public var question: String?
  public var rounds: Int
  /// The agent of its latest round; nil before one, or on a person's step.
  public var agentId: String?
  public var sessionId: String?
  public var hostId: String? = nil
  public var startedAt: Double?
  /// Start timestamp of the latest round (epoch ms) when a step runs again after send-back.
  public var roundStartedAt: Double? = nil
  public var endedAt: Double?
  /// Non-nil when the user holds this step (stopped it or spoke into it); omitted by older hosts.
  public var heldByUser: HeldByUser? = nil
  /// A session for each round that had one of its own, oldest first; nil from an older host.
  public var roundSessions: [RoundSession]?

  public struct RoundSession: Codable, Hashable, Sendable {
    public var roundId: String?
    public var n: Int?
    public var sessionId: String
    public var hostId: String?

    public init(roundId: String? = nil, n: Int? = nil, sessionId: String, hostId: String? = nil) {
      self.roundId = roundId
      self.n = n
      self.sessionId = sessionId
      self.hostId = hostId
    }
  }

  /// The sessions of all its rounds, oldest first: doing a step again leaves the earlier ones be.
  public var sessionIds: [String] {
    let rounds = roundSessions?.map(\.sessionId) ?? []
    return sessionId.map { rounds.contains($0) ? rounds : rounds + [$0] } ?? rounds
  }

  public var shownName: String {
    if let displayName, !displayName.isEmpty { return displayName }
    return name
  }

  public var effectiveRoundStartedAt: Double? {
    roundStartedAt ?? startedAt
  }
}

/// A task as a list row shows it.
public struct TaskSummary: Codable, Hashable, Sendable, Identifiable {
  public var id: String
  public var projectPath: String
  public var title: String
  public var workflowId: String
  public var workflowName: String
  /// Short workflow label when provided by the host; falls back to `workflowName`.
  public var workflowShortName: String? = nil
  public var status: TaskStatus
  public var end: TaskEnd?
  public var steps: [TaskStepSummary]
  /// Optional workflow topology edges supplied by newer hosts. When `nil` (older hosts), list rows
  /// must render steps sequentially without guessing connectors.
  public var edges: [TaskSummaryEdge]? = nil
  /// Default send-back limit for this workflow when supplied by newer hosts.
  public var sendBackLimit: Int? = nil
  /// The step furthest along the workflow that started, 1-based, for step/total; nil before any.
  public var at: Int?
  public var needsYou: Bool
  /// The kinds of what waits for the user on it; nil from an older host.
  public var needKinds: [String]?
  public var error: Bool
  public var running: Bool
  /// The task's own branch and worktree; nil outside Git.
  public var branch: String?
  public var worktreePath: String?
  public var agents: [String]
  public var pinnedAt: Double?
  /// Where this task is pinned (`'project'`, `'global'`, or `'sidebar'`); nil reads as `'global'` when pinned.
  public var pinScope: PinScope? = nil
  public var archivedAt: Double?
  public var unread: Bool
  public var createdAt: Double
  public var updatedAt: Double
  /// When it ended; nil while it runs and from an older host.
  public var endedAt: Double?
  /// The session whose suggestion card started it; nil from an older host.
  public var from: TaskView.From?

  public var shownWorkflowName: String {
    if let workflowShortName, !workflowShortName.isEmpty { return workflowShortName }
    return workflowName
  }

  /// Effective pin place when pinned (`nil` when unpinned; absent or unknown `pinScope` reads as `.global`).
  public var effectivePinScope: PinScope? {
    guard pinnedAt != nil else { return nil }
    return pinScope ?? .global
  }

  private enum CodingKeys: String, CodingKey {
    case id, projectPath, title, workflowId, workflowName, workflowShortName, status, end, steps
    case edges, sendBackLimit, at, needsYou, needKinds, error, running
    case branch, worktreePath, agents, pinnedAt, pinScope, archivedAt, unread, createdAt, updatedAt, endedAt, from
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decode(String.self, forKey: .id)
    projectPath = try container.decode(String.self, forKey: .projectPath)
    title = try container.decode(String.self, forKey: .title)
    workflowId = try container.decode(String.self, forKey: .workflowId)
    workflowName = try container.decode(String.self, forKey: .workflowName)
    workflowShortName = try container.decodeIfPresent(String.self, forKey: .workflowShortName)
    status = try container.decode(TaskStatus.self, forKey: .status)
    end = try container.decodeIfPresent(TaskEnd.self, forKey: .end)
    steps = try container.decode([TaskStepSummary].self, forKey: .steps)
    // A host with a different edge format can still show all steps without connectors.
    edges = try? container.decode([TaskSummaryEdge].self, forKey: .edges)
    sendBackLimit = try? container.decode(Int.self, forKey: .sendBackLimit)
    at = try container.decodeIfPresent(Int.self, forKey: .at)
    needsYou = try container.decode(Bool.self, forKey: .needsYou)
    needKinds = try container.decodeIfPresent([String].self, forKey: .needKinds)
    error = try container.decode(Bool.self, forKey: .error)
    running = try container.decode(Bool.self, forKey: .running)
    branch = try container.decodeIfPresent(String.self, forKey: .branch)
    worktreePath = try container.decodeIfPresent(String.self, forKey: .worktreePath)
    agents = try container.decode([String].self, forKey: .agents)
    pinnedAt = try container.decodeIfPresent(Double.self, forKey: .pinnedAt)
    pinScope = PinScope.decodeLenient(from: container, forKey: .pinScope)
    archivedAt = try container.decodeIfPresent(Double.self, forKey: .archivedAt)
    unread = try container.decode(Bool.self, forKey: .unread)
    createdAt = try container.decode(Double.self, forKey: .createdAt)
    updatedAt = try container.decode(Double.self, forKey: .updatedAt)
    endedAt = try container.decodeIfPresent(Double.self, forKey: .endedAt)
    from = try container.decodeIfPresent(TaskView.From.self, forKey: .from)
  }
}

/// A task with everything its page shows; its summary's fields read through it.
@dynamicMemberLookup
public struct TaskView: Decodable, Hashable, Sendable, Identifiable {
  public struct From: Codable, Hashable, Sendable {
    public var sessionId: String
  }

  public var summary: TaskSummary
  public var text: String
  /// Nil from a host that no longer sends it: new tasks omit the legacy pace hint.
  public var pace: Pace?
  public var paceReason: String?
  /// The workflow as it was when the task started; later changes never reach it.
  public var workflow: Workflow
  public var workflowHash: String
  public var pins: [String: StepPick]
  /// Who does a step of this task, set while it ran; empty from an older host.
  public var stepOverrides: [String: StepPick]
  /// The one agent chosen for every step; nil when each step's is picked as it starts.
  public var lockedPick: StepPick?
  public var notes: [TaskNote]
  public var rounds: [RoundView]
  public var waiting: [WaitingView]
  public var arrows: [ArrowView]
  public var needs: [TaskNeed]
  /// Missing metadata is normal. Unreadable entries mean the page is incomplete.
  public let unreadableRecordCount: Int
  /// The session whose agent suggested it, when it came from a suggestion card.
  public var from: From?
  public var hasSourceRecord: Bool
  /// What it delivered so far: its pull requests, each step's latest document, then the files and
  /// links the steps reported; nil from an older host.
  public var deliverables: [TaskDeliveryEntry.Deliverable]?
  /// Worktrees of its parallel branches that were not removed when it ended; nil when there are
  /// none and from an older host.
  public var keptWorktrees: [TaskKeptWorktree]?

  private enum Keys: String, CodingKey {
    case text, pace, paceReason, workflow, workflowHash, pins, stepOverrides, stepModel, notes, rounds, waiting, arrows,
      needs, from, deliverables, keptWorktrees
  }

  public init(from decoder: any Decoder) throws {
    summary = try TaskSummary(from: decoder)
    let c = try decoder.container(keyedBy: Keys.self)
    hasSourceRecord = c.contains(.from)
    text = try c.decode(String.self, forKey: .text)
    pace = try c.decodeIfPresent(Pace.self, forKey: .pace)
    paceReason = try c.decodeIfPresent(String.self, forKey: .paceReason)
    workflow = try c.decode(Workflow.self, forKey: .workflow)
    workflowHash = try c.decodeIfPresent(String.self, forKey: .workflowHash) ?? ""
    rounds = try c.decode([RoundView].self, forKey: .rounds)
    from = try c.decodeIfPresent(From.self, forKey: .from)

    var unreadable = 0
    func record<T: Decodable>(_ value: JSONValue, as type: T.Type) -> T? {
      do {
        return try value.decode(as: type)
      } catch {
        unreadable += 1
        return nil
      }
    }
    func readable<T: Decodable>(_ type: T.Type, _ key: Keys) throws -> [T]? {
      try c.decodeIfPresent([JSONValue].self, forKey: key)?.compactMap { record($0, as: type) }
    }
    pins =
      try c.decodeIfPresent([String: JSONValue].self, forKey: .pins)?.compactMapValues {
        record($0, as: StepPick.self)
      } ?? [:]
    stepOverrides =
      try c.decodeIfPresent([String: JSONValue].self, forKey: .stepOverrides)?.compactMapValues {
        record($0, as: StepPick.self)
      } ?? [:]
    let model = try c.decodeIfPresent(JSONValue.self, forKey: .stepModel)
    lockedPick = model?["mode"]?.stringValue == "locked" ? model?["pick"].flatMap { try? $0.decode() } : nil
    notes = try readable(TaskNote.self, .notes) ?? []
    waiting = try readable(WaitingView.self, .waiting) ?? []
    arrows = try readable(ArrowView.self, .arrows) ?? []
    needs = try readable(TaskNeed.self, .needs) ?? []
    deliverables = try readable(TaskDeliveryEntry.Deliverable.self, .deliverables)
    keptWorktrees = try readable(TaskKeptWorktree.self, .keptWorktrees)
    unreadableRecordCount = unreadable + needs.filter { $0 == .unknown }.count
  }

  public var id: String { summary.id }

  /// The rounds whose outcome led to `stepId`, the latest of each step: what a person's step is
  /// asked to decide on.
  public func rounds(leadingTo stepId: String) -> [RoundView] {
    workflow.steps.compactMap { step in
      guard step.id != stepId, let last = rounds.last(where: { $0.stepId == step.id }), last.state == .done,
        step.outcomes.contains(where: { $0.name == last.outcome && $0.to.contains(stepId) })
      else { return nil }
      return last
    }
  }

  /// The step ids currently held by the user (stopped or being talked to).
  public var heldStepIds: Set<String> {
    var ids = Set(summary.steps.filter { $0.heldByUser != nil }.map(\.id))
    for round in rounds where round.heldByUser != nil && round.state != .done && round.state != .stopped {
      ids.insert(round.stepId)
    }
    return ids
  }

  /// Needs that the UI dock should offer to act on: none once the task has ended, none unknown to
  /// this version, and none belonging to a step or round currently held by the user.
  public func actionableNeeds() -> [TaskNeed] {
    guard summary.status == .running else { return [] }
    let heldSteps = heldStepIds
    let heldRounds = Set(
      rounds.filter { $0.heldByUser != nil && $0.state != .done && $0.state != .stopped }.map(\.id))
    return needs.filter { need in
      switch need {
      case .unknown:
        return false
      case .stuck(let stepId, let roundId, _, _):
        return !heldSteps.contains(stepId) && !heldRounds.contains(roundId)
      default:
        if let stepId = need.stepId, heldSteps.contains(stepId) { return false }
        return true
      }
    }
  }

  public subscript<T>(dynamicMember keyPath: KeyPath<TaskSummary, T>) -> T { summary[keyPath: keyPath] }
}

/// A parallel branch's worktree that an ended task left on disk, since it holds work.
public struct TaskKeptWorktree: Decodable, Hashable, Sendable, Identifiable {
  /// The parallel branch of the task, which names the worktree to the host.
  public var lane: String
  public var path: String
  public var branch: String
  public var holds: [WorktreeHold]

  public var id: String { lane }

  /// It could not be checked when the task ended, such as on a drive that is not there.
  public var isUnchecked: Bool { holds.contains { $0.why == .unknown } }
}

/// Why a repository of a worktree stays on disk.
public struct WorktreeHold: Decodable, Hashable, Sendable {
  public enum Why: String, Decodable, Hashable, Sendable {
    case uncommitted, unpushed, unknown, failed

    public init(from decoder: any Decoder) throws {
      self = Why(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
  }

  public var repo: String
  public var path: String
  public var why: Why
  /// The files or commits.
  public var count: Int?
  /// What Git said, with `failed`.
  public var message: String?
}

/// What removing a task's worktree did.
public struct TaskWorktreeRemoved: Decodable, Hashable, Sendable {
  public var task: TaskView
  /// When true the host returned a snapshot from before deletion.
  public var taskRemoved: Bool?
  /// What keeps the rest of it on disk, when not all of it could go.
  public var kept: [WorktreeHold]?
  /// The commits no branch has any more.
  public var saved: [WorktreeSavedCommits]?

  public func currentTask(removedLocally: Bool) -> TaskView? {
    taskRemoved == true || removedLocally ? nil : task
  }
}

/// What starts a task, as New session or a suggestion card chose it.
public struct TaskStart: Encodable, Hashable, Sendable {
  public struct Worktree: Encodable, Hashable, Sendable {
    /// The ref to cut from.
    public var base: String
    /// The branch's name; the host names it when nil.
    public var branch: String?

    public init(base: String, branch: String?) {
      self.base = base
      self.branch = branch
    }
  }

  public struct From: Encodable, Hashable, Sendable {
    public var sessionId: String
  }

  public var projectPath: String
  public var workflowId: String
  public var text: String
  public var title: String?
  public var pace: Pace?
  public var paceReason: String?
  /// The first step's agent and its option values, as New session's tray chose them.
  public var agentId: String
  public var options: [String: ConfigValue]
  /// Who does steps for this task only, by step id.
  public var pins: [String: StepPick]?
  /// The task's worktree in a Git repository.
  public var worktree: Worktree?
  /// The session whose agent suggested it.
  public var from: From?

  public init(
    projectPath: String, workflowId: String, text: String, title: String? = nil, pace: Pace? = nil,
    paceReason: String? = nil, agentId: String, options: [String: ConfigValue] = [:],
    pins: [String: StepPick]? = nil, worktree: Worktree? = nil, fromSession: String? = nil
  ) {
    self.projectPath = projectPath
    self.workflowId = workflowId
    self.text = text
    self.title = title
    self.pace = pace
    self.paceReason = paceReason
    self.agentId = agentId
    self.options = options
    self.pins = pins
    self.worktree = worktree
    from = fromSession.map { From(sessionId: $0) }
  }
}

/// A step session's link to its task, on its summary.
public struct SessionTaskRef: Codable, Hashable, Sendable {
  public var taskId: String
  public var stepId: String
  public var roundId: String
  /// True once the user manually renamed this workflow step session on the host.
  public var titleLocked: Bool?

  public init(taskId: String, stepId: String, roundId: String, titleLocked: Bool? = nil) {
    self.taskId = taskId
    self.stepId = stepId
    self.roundId = roundId
    self.titleLocked = titleLocked
  }

  /// Resolves the navigation bar title for an open workflow step session: prefers the user's
  /// manually locked session title when present, otherwise keeps the workflow step name so
  /// default composite session titles never obscure the step name.
  public func resolvedStepTitle(stepName: String?, sessionTitle: String?) -> String? {
    if titleLocked == true,
      let custom = sessionTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
      !custom.isEmpty
    {
      return custom
    }
    if let step = stepName?.trimmingCharacters(in: .whitespacesAndNewlines), !step.isEmpty {
      return step
    }
    if let fallback = sessionTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !fallback.isEmpty {
      return fallback
    }
    return nil
  }
}

// The checks Kettu shows on a report's or a pick's card.

/// One check of a report or a pick: `check` names it, as `step_open` or `model`.
public struct CheckLine: Decodable, Hashable, Sendable {
  public var check: String
  public var ok: Bool
  /// What did not hold, for the agent and the card.
  public var detail: String?
  public var errorCode: String?
  public var errorParams: JSONObject?

  public var shownDetail: String? { HostMessage.worded(detail, code: errorCode, params: errorParams) }
}

/// What happens after an accepted report or pick, for the card's last line.
public enum CheckNext: Hashable, Sendable, Decodable {
  /// The person reviews what it handed in.
  case review
  /// It picks who does these.
  case pick(steps: [String])
  case start(steps: [String])
  /// These wait for other branches.
  case wait(steps: [String])
  case person(steps: [String])
  case end(TaskEnd)
  /// Refused: fix and report or pick again.
  case retry
  /// Refused too often: the task waits for the person.
  case stuck
  /// The step asked the person something and waits for the reply.
  case user
  case unknown

  private enum Keys: String, CodingKey { case kind, steps, end }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    let steps = { try c.decode([String].self, forKey: .steps) }
    switch try c.decode(String.self, forKey: .kind) {
    case "review": self = .review
    case "pick": self = .pick(steps: try steps())
    case "start": self = .start(steps: try steps())
    case "wait": self = .wait(steps: try steps())
    case "person": self = .person(steps: try steps())
    case "end": self = .end(try c.decode(TaskEnd.self, forKey: .end))
    case "retry": self = .retry
    case "stuck": self = .stuck
    case "user": self = .user
    default: self = .unknown
    }
  }
}
