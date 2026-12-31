import Foundation

// Routines: prompts the host sends on a schedule, each run a session of its own. Field names
// match the host's JSON; times are milliseconds since 1970.

/// A run's trigger.
public enum RunTrigger: Hashable, Sendable, Codable {
  case schedule, catchUp, manual
  case other(String)

  public init(from decoder: any Decoder) throws {
    let value = try decoder.singleValueContainer().decode(String.self)
    switch value {
    case "schedule": self = .schedule
    case "catch-up": self = .catchUp
    case "manual": self = .manual
    default: self = .other(value)
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .schedule: try container.encode("schedule")
    case .catchUp: try container.encode("catch-up")
    case .manual: try container.encode("manual")
    case .other(let value): try container.encode(value)
    }
  }
}

/// What a run may do without asking, once the host answers inside it.
public struct PermissionScope: Codable, Hashable, Sendable {
  public enum Level: String, Codable, Sendable, CaseIterable {
    case read, edit, commands

    public init(from decoder: any Decoder) throws {
      // An unknown level reads as the narrowest.
      self = Level(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .read
    }
  }

  public var level: Level
  public var web: Bool

  public init(level: Level, web: Bool) {
    self.level = level
    self.web = web
  }

  public static let standard = PermissionScope(level: .read, web: false)
}

/// An agent option value a routine starts with, as `sessions.create` takes it.
public struct RoutineOption: Codable, Hashable, Sendable {
  public var id: String
  public var value: ConfigValue

  public init(id: String, value: ConfigValue) {
    self.id = id
    self.value = value
  }
}

/// The routine run a session is: which routine sent its prompt, and when it was due.
public struct RoutineRef: Codable, Hashable, Sendable {
  public var routineId: String
  public var runId: String
  public var trigger: RunTrigger
  /// The scheduled time it stands for; nil for Run now.
  public var scheduledFor: Double?
}

/// How a routine is triggered; only a schedule exists so far.
public struct RoutineTrigger: Codable, Hashable, Sendable {
  public var kind: String
  public var schedule: Schedule

  /// Nested in the wire schedule, independent of the existing Schedule cases.
  public var timeZone: String?

  public init(schedule: Schedule, timeZone: String? = nil) {
    kind = "schedule"
    self.schedule = schedule
    if case .every = schedule { self.timeZone = nil } else { self.timeZone = timeZone }
  }

  private enum CodingKeys: String, CodingKey { case kind, schedule }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    kind = try c.decode(String.self, forKey: .kind)
    schedule = try c.decode(Schedule.self, forKey: .schedule)
    let fields = try c.nestedContainer(keyedBy: Schedule.CodingKeys.self, forKey: .schedule)
    timeZone = try fields.decodeIfPresent(String.self, forKey: .timeZone)
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(kind, forKey: .kind)
    try schedule.encode(to: c.superEncoder(forKey: .schedule), timeZone: timeZone)
  }
}

public enum RunStatus: Hashable, Sendable, Codable {
  /// Due, waiting for a free slot.
  case queued
  /// Its session is being created.
  case starting
  case running
  /// A permission request beyond its scope waits for the user.
  case waiting
  case succeeded, failed
  case timedOut
  /// Stopped by the user.
  case cancelled
  /// Stopped by quitting, or by the agent host stopping.
  case interrupted
  case skipped
  case other(String)

  private static let names: [(RunStatus, String)] = [
    (.queued, "queued"), (.starting, "starting"), (.running, "running"), (.waiting, "waiting"),
    (.succeeded, "succeeded"), (.failed, "failed"), (.timedOut, "timed_out"), (.cancelled, "cancelled"),
    (.interrupted, "interrupted"), (.skipped, "skipped"),
  ]

  public init(from decoder: any Decoder) throws {
    let value = try decoder.singleValueContainer().decode(String.self)
    self = Self.names.first { $0.1 == value }?.0 ?? .other(value)
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    if case .other(let value) = self {
      try container.encode(value)
    } else {
      try container.encode(Self.names.first { $0.0 == self }?.1 ?? "")
    }
  }

  public var isActive: Bool { [.queued, .starting, .running, .waiting].contains(self) }
  public var isFailed: Bool { self == .failed || self == .timedOut }
}

public struct RoutineRun: Codable, Hashable, Sendable, Identifiable {
  public struct RunError: Codable, Hashable, Sendable {
    public var message: String
    public var detail: String?

    public init(message: String, detail: String? = nil) {
      self.message = message
      self.detail = detail
    }
  }

  public var id: String
  public var routineId: String
  public var trigger: RunTrigger
  public var scheduledFor: Double?
  /// Scheduled times it stands for: more than 1 for a catch-up or merged skips.
  public var count: Int
  public var status: RunStatus
  /// Why it was skipped: "overlap", "plan_limit", "bot_limit" or "bot_unavailable".
  public var reason: String?
  /// For "plan_limit", the routine's `pausePercent` then; nil from older hosts.
  public var pausePercent: Double?
  /// nil for a skip, and once the session is deleted or removed.
  public var sessionId: String?
  public var startedAt: Double?
  public var endedAt: Double?
  /// Time working, without the time waiting for approval.
  public var workingMs: Double
  public var stopReason: String?
  public var error: RunError?
  public var output: String?
  public var usage: TokenTotals?
  public var changedFiles: [String]
  public var seen: Bool

  public init(
    id: String, routineId: String, trigger: RunTrigger, scheduledFor: Double?, count: Int = 1, status: RunStatus,
    reason: String? = nil, sessionId: String? = nil, startedAt: Double? = nil, endedAt: Double? = nil,
    workingMs: Double = 0, stopReason: String? = nil, error: RunError? = nil, output: String? = nil,
    usage: TokenTotals? = nil, changedFiles: [String] = [], seen: Bool = true
  ) {
    self.id = id
    self.routineId = routineId
    self.trigger = trigger
    self.scheduledFor = scheduledFor
    self.count = count
    self.status = status
    self.reason = reason
    self.sessionId = sessionId
    self.startedAt = startedAt
    self.endedAt = endedAt
    self.workingMs = workingMs
    self.stopReason = stopReason
    self.error = error
    self.output = output
    self.usage = usage
    self.changedFiles = changedFiles
    self.seen = seen
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    routineId = try c.decode(String.self, forKey: .routineId)
    trigger = try c.decode(RunTrigger.self, forKey: .trigger)
    scheduledFor = try c.decodeIfPresent(Double.self, forKey: .scheduledFor)
    count = try c.decodeIfPresent(Int.self, forKey: .count) ?? 1
    status = try c.decode(RunStatus.self, forKey: .status)
    reason = try c.decodeIfPresent(String.self, forKey: .reason)
    pausePercent = try c.decodeIfPresent(Double.self, forKey: .pausePercent)
    sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
    startedAt = try c.decodeIfPresent(Double.self, forKey: .startedAt)
    endedAt = try c.decodeIfPresent(Double.self, forKey: .endedAt)
    workingMs = try c.decodeIfPresent(Double.self, forKey: .workingMs) ?? 0
    stopReason = try c.decodeIfPresent(String.self, forKey: .stopReason)
    error = try c.decodeIfPresent(RunError.self, forKey: .error)
    output = try c.decodeIfPresent(String.self, forKey: .output)
    usage = try? c.decodeIfPresent(TokenTotals.self, forKey: .usage)
    changedFiles = try c.decodeIfPresent([String].self, forKey: .changedFiles) ?? []
    seen = try c.decodeIfPresent(Bool.self, forKey: .seen) ?? true
  }

  /// When it was due, or when it started for Run now.
  public var time: Double? { trigger == .manual ? startedAt : scheduledFor ?? startedAt }
}

/// A routine as the host lists it: what it is, and what it is doing.
public struct Routine: Codable, Hashable, Sendable, Identifiable {
  public enum State: Hashable, Sendable, Codable {
    case on, off, done, paused
    case other(String)

    public init(from decoder: any Decoder) throws {
      let value = try decoder.singleValueContainer().decode(String.self)
      self = ["on": .on, "off": .off, "done": .done, "paused": .paused][value] ?? .other(value)
    }

    public func encode(to encoder: any Encoder) throws {
      var container = encoder.singleValueContainer()
      switch self {
      case .on: try container.encode("on")
      case .off: try container.encode("off")
      case .done: try container.encode("done")
      case .paused: try container.encode("paused")
      case .other(let value): try container.encode(value)
      }
    }
  }

  /// While its agent's plan-limit window is near: that window, which the routine waits out.
  public struct Pause: Codable, Hashable, Sendable {
    public var agentId: String
    /// The plan limit's window, such as "five_hour".
    public var window: String
    /// nil when the window is reached.
    public var usedPercent: Double?
    /// nil when the window gives no reset; the pause then lasts an hour.
    public var resetsAt: Double?

    public init(agentId: String, window: String, usedPercent: Double?, resetsAt: Double?) {
      self.agentId = agentId
      self.window = window
      self.usedPercent = usedPercent
      self.resetsAt = resetsAt
    }
  }

  /// Why a one-time routine's run could not start at its time; it runs once when the reason is gone.
  public enum Wait: Hashable, Sendable, Codable {
    case planLimit, overlap, botSlots, botDaily
    /// A reason this version does not know.
    case other

    private struct Stored: Codable {
      var `for`: String
    }

    private static let names: [(Wait, String)] = [
      (.planLimit, "plan_limit"), (.overlap, "overlap"), (.botSlots, "bot_slots"), (.botDaily, "bot_daily"),
    ]

    public init(from decoder: any Decoder) throws {
      // Never throws: a value of another shape must not fail the whole list.
      let value = (try? Stored(from: decoder))?.for
      self = Self.names.first { $0.1 == value }?.0 ?? .other
    }

    public func encode(to encoder: any Encoder) throws {
      try Stored(for: Self.names.first { $0.0 == self }?.1 ?? "").encode(to: encoder)
    }
  }

  /// External-turn ceiling kept on routines made or edited outside the owner's private chat.
  public struct Hold: Codable, Hashable, Sendable {
    public enum Level: String, Codable, Hashable, Sendable {
      case read, write, commands, full
    }

    public var outside: Bool
    public var level: Level
    /// True when the wire carried a hold this client could not parse (fails closed to outside + read).
    public var unreadable: Bool

    public init(outside: Bool, level: Level, unreadable: Bool = false) {
      self.outside = outside
      self.level = level
      self.unreadable = unreadable
    }

    private enum CodingKeys: String, CodingKey { case outside, level }

    public init(from decoder: any Decoder) throws {
      // Never throws: an unknown or newer hold shape fails closed instead of breaking routines.list.
      guard let c = try? decoder.container(keyedBy: CodingKeys.self),
        let outside = try? c.decode(Bool.self, forKey: .outside),
        let rawLevel = try? c.decode(String.self, forKey: .level),
        let level = Level(rawValue: rawLevel)
      else {
        self.outside = true
        self.level = .read
        self.unreadable = true
        return
      }
      self.outside = outside
      self.level = level
      self.unreadable = false
    }

    public func encode(to encoder: any Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(outside, forKey: .outside)
      try c.encode(level.rawValue, forKey: .level)
    }

    public var isHeldBack: Bool { unreadable || outside || level != .full }
  }

  /// Runs not seen since they ended.
  public struct Unseen: Codable, Hashable, Sendable {
    public var failed: Int
    public var ended: Int

    public init(failed: Int, ended: Int) {
      self.failed = failed
      self.ended = ended
    }
  }

  public var id: String
  public var name: String
  public var prompt: String
  public var agentId: String
  /// nil: the routine's own scratch folder.
  public var projectPath: String?
  /// Optional extra readable folders outside projectPath for standalone routines.
  public var readRoots: [String]?
  /// Optional Bot ID that owns scheduled runs of this routine.
  public var botId: String?
  /// When bound to a Bot, inherits the Bot's current agent/model/effort at run time.
  public var inheritBotAgent: Bool?
  public var botFullAccess: Bool?
  /// Optional 4-tier workflow permission preset ("ask", "accept-edits", "auto", "full-access").
  public var permissionMode: String?
  /// Whether runs may spawn sub-sessions via start_session.
  public var allowSubsessions: Bool?
  /// Completion report policy for Bot-bound routines ("always", "on_error", "never").
  public var reportPolicy: String?
  public var options: [RoutineOption]
  public var trigger: RoutineTrigger
  public var scope: PermissionScope
  public var timeLimitMinutes: Int
  public var keptRunSessions: Int?
  public var keepAllRunSessions: Bool?
  public var startedOutside: Bool?
  public var hold: Hold?
  public var enabled: Bool
  public var createdAt: Double
  public var updatedAt: Double
  public var checkedThrough: Double
  public var state: State
  /// nil while off, done or paused.
  public var nextRunAt: Double?
  public var pause: Pause?
  /// The use of a plan limit, in percent, that pauses its host's routines; nil from older hosts,
  /// where it is 90.
  public var pausePercent: Double?
  /// nil unless a one-time run is owed, and on computers before 0.1.100.
  public var waiting: Wait?
  public var activeRun: RoutineRun?
  public var lastRun: RoutineRun?
  public var unseen: Unseen
  /// Runs that still have a session, for the delete confirmation.
  public var sessions: Int

  public static let timeLimits = [15, 30, 60, 120, 240]
  public static let keptRunChoices = [10, 25, 50, 100, 200]
  public static let maxNameCharacters = 120
  /// The sessions of each routine's latest runs that the host keeps.
  public static let keptRunSessions = 100
  /// How many runs work at once across all routines.
  public static let workingRuns = 2

  /// An agent choice offered in a routine's picker, including a fallback for the currently selected
  /// agent when the host no longer lists it.
  public struct AgentChoice: Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var harnessName: String?
    public var email: String?

    public init(id: String, name: String, harnessName: String? = nil, email: String? = nil) {
      self.id = id
      self.name = name
      self.harnessName = harnessName
      self.email = email
    }
  }

  /// Returns all usable menu agents across every harness supported by the host, preserving
  /// `selectedAgentId` as a fallback entry when it is not currently in `menuAgents`.
  public static func selectableAgents(
    from agents: [AgentStatus], selectedAgentId: String? = nil
  ) -> [AgentChoice] {
    var choices = agents.menuAgents.map {
      AgentChoice(id: $0.id, name: $0.name, harnessName: $0.harnessName, email: $0.account?.email)
    }
    if let selected = selectedAgentId, !selected.isEmpty,
      !choices.contains(where: { $0.id == selected })
    {
      if let existing = agents.first(where: { $0.id == selected }) {
        choices.append(
          AgentChoice(
            id: existing.id, name: existing.name, harnessName: existing.harnessName, email: existing.account?.email))
      } else {
        choices.append(AgentChoice(id: selected, name: selected))
      }
    }
    return choices
  }

  /// Returns the default agent for a new routine: the first usable menu agent across any harness,
  /// falling back to the first listed agent or `"claude-code"` when the host has none yet.
  public static func defaultAgent(in agents: [AgentStatus]) -> String {
    agents.menuAgents.first?.id ?? agents.listedAgents.first?.id ?? "claude-code"
  }

  /// Keeps the chosen computer while it is still listed (even offline); otherwise picks the first
  /// connected one.
  public static func selectedHostId(
    chosenId: String?,
    hosts: [(id: String, isConnected: Bool)]
  ) -> String? {
    if let chosenId, hosts.contains(where: { $0.id == chosenId }) {
      return chosenId
    }
    return hosts.first(where: \.isConnected)?.id
  }

  /// Whether syncing a host should fill in default project and agent values for `hostId`.
  public static func shouldResetPlace(hostId: String, isConnected: Bool, placedHostId: String?) -> Bool {
    isConnected && placedHostId != hostId
  }

  public var schedule: Schedule { trigger.schedule }

  private static func sliceUTF16(_ text: String, maxUnits: Int) -> String {
    guard maxUnits > 0 else { return "" }
    if text.utf16.count <= maxUnits { return text }
    var out = ""
    var units = 0
    for ch in text {
      let count = ch.utf16.count
      if units + count > maxUnits { break }
      out.append(ch)
      units += count
    }
    return out
  }

  /// Formats a copy name with a localized suffix, clamped to the host's UTF-16 character limit
  /// while keeping the suffix intact (matching desktop `duplicateRoutineName`).
  public static func duplicatedName(from name: String, format: (String) -> String) -> String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return "" }
    let formatted = format(trimmed)
    if formatted.utf16.count <= maxNameCharacters { return formatted }
    let suffixOnly = format("")
    let budget = max(0, maxNameCharacters - suffixOnly.utf16.count)
    var prefix = sliceUTF16(trimmed, maxUnits: budget)
    while let last = prefix.last, last.isWhitespace { prefix.removeLast() }
    return sliceUTF16(format(prefix), maxUnits: maxNameCharacters)
  }

  /// Builds a safe off copy draft preserving Bot ownership, time zone, folders, and settings,
  /// never carrying full access and never widening a held routine.
  public func duplicateDraft(name: String) -> RoutineDraft {
    let effectiveHold = hold ?? (startedOutside == true ? Hold(outside: false, level: .full) : nil)
    let heldBack = effectiveHold?.isHeldBack == true
    let unreadableHold = effectiveHold?.unreadable == true

    let narrowedLevel: PermissionScope.Level = switch effectiveHold?.level {
    case .read: .read
    case .write: scope.level == .read ? .read : .edit
    case .commands, .full, nil: scope.level
    }
    let copiedScope = PermissionScope(
      level: narrowedLevel,
      web: (unreadableHold || effectiveHold?.outside == true) ? false : scope.web)

    // Never carry full-access; unknown/future presets fail closed to "ask"; cap allowed tiers by hold.level.
    let copiedPermissionMode: String? = {
      guard let raw = permissionMode?.trimmingCharacters(in: .whitespacesAndNewlines),
        !raw.isEmpty, raw != "full-access"
      else { return nil }
      let safe = ["ask", "accept-edits", "auto"].contains(raw) ? raw : "ask"
      guard let holdLevel = effectiveHold?.level, holdLevel != .full else { return safe }
      switch holdLevel {
      case .read: return "ask"
      case .write: return safe == "ask" ? "ask" : "accept-edits"
      case .commands, .full: return safe
      }
    }()

    let copiedBotId = botId?.isEmpty == false ? botId : nil
    let copiedReadRoots: [String]? =
      (!unreadableHold && (readRoots?.isEmpty == false)) ? readRoots : nil
    let copiedReportPolicy: String? =
      reportPolicy.flatMap { ["always", "on_error", "never"].contains($0) ? $0 : nil }
    let copiedKeepAll: Bool? = keepAllRunSessions == true ? true : nil
    let copiedKept: Int? =
      copiedKeepAll == true
      ? 200
      : keptRunSessions.flatMap { Self.keptRunChoices.contains($0) ? $0 : nil }
    let copiedTimeZone: String? = {
      if case .every = trigger.schedule { return nil }
      return trigger.timeZone
    }()

    return RoutineDraft(
      name: Self.sliceUTF16(name, maxUnits: Self.maxNameCharacters),
      prompt: prompt,
      agentId: agentId,
      projectPath: projectPath,
      options: options,
      schedule: trigger.schedule,
      scope: copiedScope,
      timeLimitMinutes: timeLimitMinutes,
      enabled: false,
      readRoots: copiedReadRoots,
      botId: copiedBotId,
      inheritBotAgent: (copiedBotId != nil && inheritBotAgent == true) ? true : nil,
      timeZone: copiedTimeZone,
      permissionMode: copiedPermissionMode,
      allowSubsessions: (!heldBack && allowSubsessions == true) ? true : nil,
      reportPolicy: copiedReportPolicy,
      keptRunSessions: copiedKept,
      keepAllRunSessions: copiedKeepAll)
  }

  public static let botFullAccessFeature = "bot-routine-full-access"

  public var hasBotFullAccess: Bool {
    botId?.isEmpty == false && scope.level == .commands && botFullAccess == true
  }

  /// The standalone session permission mode preset when this routine has no Bot and a non-empty mode.
  public var standalonePermissionMode: String? {
    guard botId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false else { return nil }
    guard let raw = permissionMode?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    return raw
  }

  public var hasStandaloneFullAccess: Bool { standalonePermissionMode == "full-access" }

  public func supportsBotFullAccess(features: Set<String>) -> Bool {
    botId?.isEmpty == false && features.contains(Self.botFullAccessFeature)
  }

  /// The one-time run this routine still owes, with the plan limit holding it when any.
  public var owedWait: (wait: Wait, pause: Pause?)? {
    guard enabled, let waiting, waiting != .other else { return nil }
    return (waiting, pause)
  }

  /// What it is doing, by the priority its row and page show: its run first.
  public var activity: Activity {
    if let run = activeRun {
      switch run.status {
      case .waiting: return .waiting(since: run.startedAt.map { $0 + run.workingMs })
      case .starting: return .starting
      case .running: return .running(since: run.startedAt)
      case .queued: return .queued
      default: break
      }
    }
    // Ahead of the state: a wait for plan limits also reads as paused.
    if let owed = owedWait { return .owed(owed.wait, owed.pause) }
    switch state {
    case .off: return .off
    case .done: return .done
    case .paused: return .paused(pause)
    default: return nextRunAt.map(Activity.next) ?? .on
    }
  }

  public enum Activity: Hashable, Sendable {
    /// Its working time stops while it waits, so the wait began that long after its start.
    case waiting(since: Double?)
    case starting
    case running(since: Double?)
    case queued, off, done, on
    case paused(Pause?)
    /// A one-time run that could not start at its time, and the plan limit's window if one holds it.
    case owed(Wait, Pause?)
    case next(Double)
  }

  /// Whether its last run failed and nobody has looked since.
  public var failedUnseen: Bool { unseen.failed > 0 }

  /// The one thing a routine's row says about it, the most pressing first.
  public enum RowStatus: Hashable, Sendable {
    /// Its run waits for the user's answer, since when it began to wait.
    case waiting(since: Double?)
    case starting, queued
    case running(since: Double?)
    /// Its last run failed and nobody has looked since.
    case failed(at: Double?)
    /// Paused near its agent's plan limit, or at it once the window is reached.
    case paused(reached: Bool)
    case next(Double)
    /// Nothing coming: when it last ran, if it ever did.
    case last(Double?)
  }

  public var rowStatus: RowStatus {
    switch activity {
    case .waiting(let since): return .waiting(since: since)
    case .starting: return .starting
    case .queued: return .queued
    case .running(let since): return .running(since: since)
    default: break
    }
    if failedUnseen { return .failed(at: lastRun?.time) }
    switch activity {
    case .paused(let pause): return .paused(reached: pause != nil && pause?.usedPercent == nil)
    case .next(let at): return .next(at)
    default: return .last(lastRun?.time)
    }
  }

  /// The routine that runs next among these: one that is on, with the soonest next run.
  public static func next(_ routines: [Routine]) -> Routine? {
    routines.filter { $0.enabled && $0.state == .on && $0.nextRunAt != nil }
      .min { ($0.nextRunAt ?? .infinity, $0.name) < ($1.nextRunAt ?? .infinity, $1.name) }
  }

  /// The routines under On: waiting and working ones first, then by their next run, then name.
  public static func on(_ routines: [Routine]) -> [Routine] {
    routines.filter { $0.state != .off && $0.state != .done }.sorted {
      ($0.urgency, $0.nextRunAt ?? .infinity) == ($1.urgency, $1.nextRunAt ?? .infinity)
        ? $0.name.localizedStandardCompare($1.name) == .orderedAscending
        : ($0.urgency, $0.nextRunAt ?? .infinity) < ($1.urgency, $1.nextRunAt ?? .infinity)
    }
  }

  /// The routines under Off, by name, with done one-time routines last.
  public static func off(_ routines: [Routine]) -> [Routine] {
    routines.filter { $0.state == .off || $0.state == .done }.sorted {
      let a = $0.state == .done ? 1 : 0
      let b = $1.state == .done ? 1 : 0
      return a == b ? $0.name.localizedStandardCompare($1.name) == .orderedAscending : a < b
    }
  }

  private var urgency: Int {
    switch activeRun?.status {
    case .waiting: 0
    case .starting, .running, .queued: 1
    default: 2
    }
  }
}

/// `routines.list`: the routines, and what became of the file when it could not be read.
public struct RoutineList: Codable, Hashable, Sendable {
  public struct Problem: Codable, Hashable, Sendable {
    public var reason: String
    /// The file it was moved to.
    public var backup: String?

    public init(reason: String, backup: String?) {
      self.reason = reason
      self.backup = backup
    }
  }

  public var routines: [Routine]
  public var problem: Problem?
  public var timeZone: String?

  public init(routines: [Routine], problem: Problem?, timeZone: String? = nil) {
    self.timeZone = timeZone
    self.routines = routines
    self.problem = problem
  }
}

/// A routine's runs page, newest first, with the cursor of the page before it.
public struct RunPage: Codable, Hashable, Sendable {
  public var runs: [RoutineRun]
  public var older: Double?

  public init(runs: [RoutineRun], older: Double?) {
    self.runs = runs
    self.older = older
  }
}

/// A new routine, as the app asks for one; the host adds the rest.
public struct RoutineDraft: Hashable, Sendable {
  /// Empty: the host names it after the prompt's first line.
  public var name: String
  public var prompt: String
  public var agentId: String
  public var projectPath: String?
  public var options: [RoutineOption]
  public var schedule: Schedule
  public var scope: PermissionScope
  public var timeLimitMinutes: Int
  public var enabled: Bool?
  public var readRoots: [String]?
  public var botId: String?
  public var inheritBotAgent: Bool?
  public var timeZone: String?
  public var permissionMode: String?
  public var allowSubsessions: Bool?
  public var reportPolicy: String?
  public var keptRunSessions: Int?
  public var keepAllRunSessions: Bool?

  public init(
    name: String = "", prompt: String = "", agentId: String = "claude-code", projectPath: String? = nil,
    options: [RoutineOption] = [], schedule: Schedule = .standard, scope: PermissionScope = .standard,
    timeLimitMinutes: Int = 60, enabled: Bool? = nil, readRoots: [String]? = nil, botId: String? = nil,
    inheritBotAgent: Bool? = nil, timeZone: String? = nil, permissionMode: String? = nil,
    allowSubsessions: Bool? = nil, reportPolicy: String? = nil, keptRunSessions: Int? = nil,
    keepAllRunSessions: Bool? = nil
  ) {
    self.name = name
    self.prompt = prompt
    self.agentId = agentId
    self.projectPath = projectPath
    self.options = options
    self.schedule = schedule
    self.scope = scope
    self.timeLimitMinutes = timeLimitMinutes
    self.enabled = enabled
    self.readRoots = readRoots
    self.botId = botId
    self.inheritBotAgent = inheritBotAgent
    self.timeZone = timeZone
    self.permissionMode = permissionMode
    self.allowSubsessions = allowSubsessions
    self.reportPolicy = reportPolicy
    self.keptRunSessions = keptRunSessions
    self.keepAllRunSessions = keepAllRunSessions
  }

  public var json: JSONValue {
    get throws {
      var draft: JSONObject = [
        "name": .string(name), "prompt": .string(prompt), "agentId": .string(agentId),
        "projectPath": projectPath.map(JSONValue.string) ?? .null, "options": try JSONValue(encoding: options),
        "trigger": try JSONValue(encoding: RoutineTrigger(schedule: schedule, timeZone: timeZone)),
        "scope": try JSONValue(encoding: scope), "timeLimitMinutes": .int(timeLimitMinutes),
      ]
      if let enabled { draft["enabled"] = .bool(enabled) }
      if let readRoots, !readRoots.isEmpty { draft["readRoots"] = .array(readRoots.map(JSONValue.string)) }
      if let botId, !botId.isEmpty { draft["botId"] = .string(botId) }
      if inheritBotAgent == true { draft["inheritBotAgent"] = .bool(true) }
      if let permissionMode, ["ask", "accept-edits", "auto"].contains(permissionMode) {
        draft["permissionMode"] = .string(permissionMode)
      }
      if allowSubsessions == true { draft["allowSubsessions"] = .bool(true) }
      if let reportPolicy, ["always", "on_error", "never"].contains(reportPolicy) {
        draft["reportPolicy"] = .string(reportPolicy)
      }
      if let keptRunSessions { draft["keptRunSessions"] = .int(keptRunSessions) }
      if keepAllRunSessions == true { draft["keepAllRunSessions"] = .bool(true) }
      return .object(draft)
    }
  }
}

/// What `routines.update` changes: any field of the draft, and the switch.
public enum RoutineChange: Hashable, Sendable {
  case name(String)
  case prompt(String)
  case agent(String, options: [RoutineOption])
  case projectPath(String?)
  case options([RoutineOption])
  case schedule(Schedule)
  case trigger(RoutineTrigger)
  case scope(PermissionScope, botFullAccess: Bool? = nil, clearPermissionMode: Bool = false)
  case timeLimitMinutes(Int)
  case enabled(Bool)

  public var json: JSONObject {
    get throws {
      switch self {
      case .name(let name): ["name": .string(name)]
      case .prompt(let prompt): ["prompt": .string(prompt)]
      case .agent(let agentId, let options): ["agentId": .string(agentId), "options": try JSONValue(encoding: options)]
      case .projectPath(let path): ["projectPath": path.map(JSONValue.string) ?? .null]
      case .options(let options): ["options": try JSONValue(encoding: options)]
      case .trigger(let trigger): ["trigger": try JSONValue(encoding: trigger)]
      case .schedule(let schedule): ["trigger": try JSONValue(encoding: RoutineTrigger(schedule: schedule))]
      case .scope(let scope, let full, let clearPermissionMode):
        try Self.scopeJson(scope, botFullAccess: full, clearPermissionMode: clearPermissionMode)
      case .timeLimitMinutes(let minutes): ["timeLimitMinutes": .int(minutes)]
      case .enabled(let enabled): ["enabled": .bool(enabled)]
      }
    }
  }

  private static func scopeJson(
    _ scope: PermissionScope, botFullAccess: Bool?, clearPermissionMode: Bool
  ) throws -> JSONObject {
    var fields: JSONObject = ["scope": try JSONValue(encoding: scope)]
    if let botFullAccess {
      fields["botFullAccess"] = .bool(botFullAccess && scope.level == .commands)
    }
    if clearPermissionMode {
      fields["permissionMode"] = .null
    }
    return fields
  }
}

/// An agent's creation, change, deletion, or run of a routine: a card while it waits for the user
/// (`outcome` nil), then the settled line it leaves. Every one asks, in Full access too.
public struct RoutineChangeEntry: Decodable, Hashable, Sendable {
  public enum Action: String, Codable, Hashable, Sendable {
    case create
    case update
    case delete
    case run
  }

  public enum Decision: String, Hashable, Sendable {
    case confirm
    case decline
  }

  /// Cross-harness session permission preset optionally applied to a routine's runs.
  public enum PermissionMode: Hashable, Sendable, Codable {
    case ask
    case acceptEdits
    case auto
    case fullAccess
    case other(String)

    public init(from decoder: any Decoder) throws {
      let value = try decoder.singleValueContainer().decode(String.self)
      switch value {
      case "ask": self = .ask
      case "accept-edits": self = .acceptEdits
      case "auto": self = .auto
      case "full-access": self = .fullAccess
      default: self = .other(value)
      }
    }

    public func encode(to encoder: any Encoder) throws {
      var container = encoder.singleValueContainer()
      switch self {
      case .ask: try container.encode("ask")
      case .acceptEdits: try container.encode("accept-edits")
      case .auto: try container.encode("auto")
      case .fullAccess: try container.encode("full-access")
      case .other(let value): try container.encode(value)
      }
    }
  }

  /// The turn that made, changed, or ran a routine when it was not the owner's own.
  public struct Hold: Codable, Hashable, Sendable {
    /// Someone else's text set it off, not the owner in their private chat.
    public var outside: Bool
    /// The turn's level, which the routine's runs do not go beyond.
    public var level: BotGrantLevel?

    public init(outside: Bool, level: BotGrantLevel? = nil) {
      self.outside = outside
      self.level = level
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      outside = try c.decodeIfPresent(Bool.self, forKey: .outside) ?? false
      level = try? c.decodeIfPresent(BotGrantLevel.self, forKey: .level)
    }
  }

  /// A routine's settings as its confirmation card shows them.
  public struct CardFields: Codable, Hashable, Sendable {
    public var name: String
    public var prompt: String
    public var schedule: Schedule
    /// Nil for the routine's own scratch folder.
    public var projectPath: String?
    /// Extra local folders outside the project that the routine may read and search.
    public var readRoots: [String]?
    public var agentId: String
    /// The model's and effort's display names; nil for the agent's own default.
    public var model: String?
    public var effort: String?
    public var scope: PermissionScope
    public var permissionMode: PermissionMode?
    public var allowSubsessions: Bool?
    public var timeLimitMinutes: Int
    public var enabled: Bool

    /// Non-empty trimmed extra read-only folder paths.
    public var normalizedReadRoots: [String] {
      (readRoots ?? [])
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
    }

    public init(
      name: String, prompt: String = "", schedule: Schedule = .standard, projectPath: String? = nil,
      agentId: String = "claude-code", model: String? = nil, effort: String? = nil,
      scope: PermissionScope = .standard, permissionMode: PermissionMode? = nil,
      allowSubsessions: Bool? = nil, timeLimitMinutes: Int = 60, enabled: Bool = true,
      readRoots: [String]? = nil
    ) {
      self.name = name
      self.prompt = prompt
      self.schedule = schedule
      self.projectPath = projectPath
      self.readRoots = readRoots
      self.agentId = agentId
      self.model = model
      self.effort = effort
      self.scope = scope
      self.permissionMode = permissionMode
      self.allowSubsessions = allowSubsessions
      self.timeLimitMinutes = timeLimitMinutes
      self.enabled = enabled
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
      prompt = try c.decodeIfPresent(String.self, forKey: .prompt) ?? ""
      schedule = try c.decode(Schedule.self, forKey: .schedule)
      projectPath = try c.decodeIfPresent(String.self, forKey: .projectPath)
      readRoots = try c.decodeIfPresent([String].self, forKey: .readRoots)
      agentId = try c.decodeIfPresent(String.self, forKey: .agentId) ?? "claude-code"
      model = try c.decodeIfPresent(String.self, forKey: .model)
      effort = try c.decodeIfPresent(String.self, forKey: .effort)
      scope = try c.decodeIfPresent(PermissionScope.self, forKey: .scope) ?? .standard
      permissionMode = try c.decodeIfPresent(PermissionMode.self, forKey: .permissionMode)
      allowSubsessions = try c.decodeIfPresent(Bool.self, forKey: .allowSubsessions)
      timeLimitMinutes = try c.decodeIfPresent(Int.self, forKey: .timeLimitMinutes) ?? 60
      enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }
  }

  /// What became of a routine card once answered, timed out, or ended.
  public enum Outcome: Hashable, Sendable {
    case done(routineId: String)
    case declined
    case expired
    case ended
    case failed(message: String)
  }

  public var id: String
  public var action: Action
  /// Target routine ID; nil when proposing a new routine.
  public var routineId: String?
  /// The routine as it is to be: created, changed, deleted, or run.
  public var routine: CardFields
  /// Snapshot prior to modification so update cards list only what differs; else nil.
  public var before: CardFields?
  /// Number of run sessions deleted with the routine (delete action only); else nil.
  public var sessions: Int?
  /// Set when the routine change was initiated outside the owner's private chat.
  public var hold: Hold?
  /// Expiry timestamp (ms) after which an unanswered card counts as declined.
  public var expiresAt: Double
  public var outcome: Outcome?
  /// Set when a paired device answered; nil when the host's own window did.
  public var device: FromDevice?
  public var after: String?

  /// Whether confirming this change creates, updates, or runs a routine with Full access.
  public var grantsFullAccess: Bool {
    guard action != .delete else { return false }
    return routine.permissionMode == .fullAccess
  }

  /// Whether this routine change was triggered by an outside message.
  public var isOutsideHold: Bool { hold?.outside == true }

  /// Risk level shown on approval cards: destructive for deletion, risky for Full access.
  public var approvalRisk: PermissionRisk {
    if action == .delete { return .destructive }
    return grantsFullAccess ? .risky : .safe
  }

  enum CodingKeys: String, CodingKey {
    case id, action, routineId, routine, before, sessions, hold, expiresAt, outcome, device, after
  }

  public init(
    id: String, action: Action, routineId: String? = nil, routine: CardFields, before: CardFields? = nil,
    sessions: Int? = nil, expiresAt: Double = 0, outcome: Outcome? = nil, device: FromDevice? = nil,
    after: String? = nil, hold: Hold? = nil
  ) {
    self.id = id
    self.action = action
    self.routineId = routineId
    self.routine = routine
    self.before = before
    self.sessions = sessions
    self.hold = hold
    self.expiresAt = expiresAt
    self.outcome = outcome
    self.device = device
    self.after = after
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    action = try c.decode(Action.self, forKey: .action)
    routineId = try c.decodeIfPresent(String.self, forKey: .routineId)
    routine = try c.decode(CardFields.self, forKey: .routine)
    before = try c.decodeIfPresent(CardFields.self, forKey: .before)
    sessions = try c.decodeIfPresent(Int.self, forKey: .sessions)
    hold = try c.decodeIfPresent(Hold.self, forKey: .hold)
    expiresAt = try c.decodeIfPresent(Double.self, forKey: .expiresAt) ?? 0
    device = try c.decodeIfPresent(FromDevice.self, forKey: .device)
    after = try c.decodeIfPresent(String.self, forKey: .after)
    if let raw = try c.decodeIfPresent(JSONValue.self, forKey: .outcome), raw != .null {
      switch raw["kind"]?.stringValue {
      case "done":
        outcome = .done(routineId: raw["routineId"]?.stringValue ?? routineId ?? "")
      case "declined":
        outcome = .declined
      case "expired":
        outcome = .expired
      case "ended":
        outcome = .ended
      case "failed":
        outcome = .failed(message: raw["message"]?.stringValue ?? "")
      default:
        outcome = nil
      }
    }
  }
}
