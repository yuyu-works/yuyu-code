import Foundation

/// Coarse failure reason bucket used to summarize not-done jobs in the bottom dock bar.
public enum BotNotDoneCategory: String, Hashable, Sendable, CaseIterable {
  case usageLimit
  case worktree
  case auth
  case api
  case timeout
  case expired
  case interrupted
  case failed
}

/// Aggregated count for one not-done failure reason bucket.
public struct BotNotDoneBucket: Equatable, Hashable, Sendable {
  public var category: BotNotDoneCategory
  public var count: Int

  public init(category: BotNotDoneCategory, count: Int) {
    self.category = category
    self.count = count
  }
}

/// Live sections computed for the Bot Tasks view, aligned with desktop `botTaskLists`.
public struct BotTaskSections: Equatable, Sendable {
  public var needsYou: [BotRequest]
  public var running: [BotRequest]
  public var queued: [BotRequest]
  public var waitingHost: [BotRequest]
  public var notDone: [BotRequest]
  public var todayDone: [BotRequest]
  /// Count of requests that ended in the last 7 days (including archived ones).
  public var weekCount: Int

  public init(
    needsYou: [BotRequest] = [],
    running: [BotRequest] = [],
    queued: [BotRequest] = [],
    waitingHost: [BotRequest] = [],
    notDone: [BotRequest] = [],
    todayDone: [BotRequest] = [],
    weekCount: Int = 0
  ) {
    self.needsYou = needsYou
    self.running = running
    self.queued = queued
    self.waitingHost = waitingHost
    self.notDone = notDone
    self.todayDone = todayDone
    self.weekCount = weekCount
  }

  /// Groups requests into live Tasks view sections after collapsing earlier retry attempts.
  public static func build(
    from requests: [BotRequest],
    now: Date = Date(),
    calendar: Calendar = .current
  ) -> BotTaskSections {
    let rows = BotRequest.groupedAttempts(requests).rows
    let startOfTodayMs = calendar.startOfDay(for: now).timeIntervalSince1970 * 1000
    let weekStartMs = now.timeIntervalSince1970 * 1000 - 7 * 24 * 60 * 60 * 1000

    var sections = BotTaskSections()
    for req in rows {
      if req.isEndedForRecord && req.endTimestampMs >= weekStartMs {
        sections.weekCount += 1
      }
      guard req.archivedAt == nil else { continue }

      if req.status == .delivered && req.awaitsDeliveryAction {
        sections.needsYou.append(req)
        continue
      }

      switch req.status {
      case .waitingUser:
        sections.needsYou.append(req)
      case .running:
        sections.running.append(req)
      case .queued, .received:
        sections.queued.append(req)
      case .waitingHost:
        sections.waitingHost.append(req)
      case .approvalTimeout:
        sections.notDone.append(req)
      case .failed, .expired:
        if req.endTimestampMs >= startOfTodayMs {
          sections.notDone.append(req)
        }
      case .delivered:
        if req.endTimestampMs >= startOfTodayMs {
          sections.todayDone.append(req)
        }
      case .cancelled, .other:
        break
      }
    }

    sections.needsYou.sort { $0.createdAt < $1.createdAt }
    sections.running.sort { ($0.startedAt ?? $0.createdAt) > ($1.startedAt ?? $1.createdAt) }
    sections.queued.sort { $0.queueOrderKey < $1.queueOrderKey }
    sections.waitingHost.sort { $0.createdAt < $1.createdAt }
    sections.notDone.sort { ($0.releasedAt ?? $0.endTimestampMs) > ($1.releasedAt ?? $1.endTimestampMs) }
    sections.todayDone.sort { $0.endTimestampMs > $1.endTimestampMs }
    return sections
  }

  /// How many of the jobs a Bot's Tasks view lists are today's: they came in or ended today.
  /// The host's `todayCount` is for the daily limit, which cancelled and repeated work uses up too.
  public func todayCount(now: Date = Date(), calendar: Calendar = .current) -> Int {
    let startOfTodayMs = calendar.startOfDay(for: now).timeIntervalSince1970 * 1000
    let listed = needsYou + running + queued + waitingHost + notDone + todayDone
    return listed.count { req in
      req.createdAt >= startOfTodayMs || (req.isEndedForRecord && req.endTimestampMs >= startOfTodayMs)
    }
  }

  /// How many jobs a Bot delivered today, those cleared from its Tasks view since too.
  public static func doneTodayCount(
    from requests: [BotRequest],
    now: Date = Date(),
    calendar: Calendar = .current
  ) -> Int {
    let startOfTodayMs = calendar.startOfDay(for: now).timeIntervalSince1970 * 1000
    return BotRequest.groupedAttempts(requests).rows.count { req in
      req.status == .delivered && req.endTimestampMs >= startOfTodayMs
    }
  }
}

/// The jobs a Bot handed to others by where each one stands, for the Tasks view to list after its own.
/// The same groups as the desktop's `handoffTaskRows`.
public struct BotHandoffSections: Equatable, Sendable {
  public struct Row: Hashable, Sendable, Identifiable {
    public var handoff: BotHandoffView
    public var state: PersonalAgentHelpers.HandoffState

    public var id: String { handoff.id }

    /// The job waits for the user, but a restart took what it asked: it is resumed, not answered.
    public var isCutOff: Bool { state.status == .waitingUser && state.request?.isCutOff == true }

    public init(handoff: BotHandoffView, state: PersonalAgentHelpers.HandoffState) {
      self.handoff = handoff
      self.state = state
    }
  }

  public var needsYou: [Row] = []
  public var running: [Row] = []
  public var queued: [Row] = []
  public var waitingHost: [Row] = []
  public var todayDone: [Row] = []

  public init() {}

  /// Give all of the computer's `requests`: those of the Bots doing the jobs say where each one stands.
  /// A job handed to `bot` itself is its own work, and one reassigned since is listed where it went.
  public static func build(
    for bot: BotView,
    requests: [BotRequest],
    now: Date = Date(),
    calendar: Calendar = .current
  ) -> BotHandoffSections {
    let startOfTodayMs = calendar.startOfDay(for: now).timeIntervalSince1970 * 1000

    var sections = BotHandoffSections()
    for handoff in bot.handoffs ?? [] where handoff.toBotId != bot.id && handoff.reassignedTo == nil {
      let row = Row(
        handoff: handoff,
        state: PersonalAgentHelpers.handoffState(handoffId: handoff.id, status: handoff.status, requests: requests))
      switch handoff.status {
      case .running:
        switch row.state.status {
        case .waitingUser: sections.needsYou.append(row)
        case .waitingHost: sections.waitingHost.append(row)
        case .queued: sections.queued.append(row)
        default: sections.running.append(row)
        }
      case .completed:
        if (handoff.endedAt ?? 0) >= startOfTodayMs { sections.todayDone.append(row) }
      case .failed:
        break
      }
    }
    return sections
  }

  /// How many of the handed-off jobs listed in a Bot's Tasks view came in or ended today.
  public func todayCount(now: Date = Date(), calendar: Calendar = .current) -> Int {
    let startOfTodayMs = calendar.startOfDay(for: now).timeIntervalSince1970 * 1000
    let listed = needsYou + running + queued + waitingHost + todayDone
    return listed.count { row in
      row.handoff.createdAt >= startOfTodayMs
        || (row.handoff.status == .completed && (row.handoff.endedAt ?? row.handoff.createdAt) >= startOfTodayMs)
    }
  }
}

/// A snapshot of the jobs and actionable sessions on one Bot's Tasks page.
public struct BotTaskBoard: Sendable {
  public struct GroupAsk: Identifiable, Sendable {
    public let channelKey: String
    public let group: BotChannelGroupView
    public var id: [String] { [channelKey, group.chatId] }
  }

  public let current: BotTaskSections
  public let handed: BotHandoffSections
  public let waitingTasks: [BotRequest]
  public let grantAsks: [BotGrantAsk]
  public let replies: [BotChannelReplyWait]
  public let groupAsks: [GroupAsk]
  public let waitingChats: [BotChat]
  public let waitingWork: [BotRequest]

  public var runningCount: Int { current.running.count + handed.running.count }
  public var waitingCount: Int {
    grantAsks.count + replies.count + waitingTasks.count + handed.needsYou.count
      + waitingChats.count + waitingWork.count + groupAsks.count
  }

  public init(
    bot: BotView, requests: [BotRequest], handed: BotHandoffSections, bots: [BotView], channels: [BotChannelView] = [],
    summary: (_ targetHostId: String?, _ sessionId: String) -> SessionSummary?
  ) {
    // A reconnect can deliver the superseded attempt before its replacement.
    let current = BotTaskSections.build(from: requests.filter { $0.supersededBy == nil })
    self.current = current
    // Only the Bot whose chat holds a handed-off approval can answer it.
    var handed = handed
    handed.needsYou.removeAll { row in
      guard let request = row.state.request, request.isAwaitingApproval else { return true }
      return request.askingBot(in: bots)?.id != bot.id
    }
    self.handed = handed

    // Releasing a slot leaves the approval open until its entry is cleared or the job expires.
    let pending = (current.needsYou + current.notDone.filter(\.isAwaitingApproval)).filter {
      !$0.isAwaitingApproval || $0.askingBot(in: bots) == nil
    }
    func inWorkSession(_ request: BotRequest) -> Bool {
      request.source.kind == .webhook && request.isAwaitingApproval && !request.isInterruptedWaiting
    }
    waitingTasks = pending.filter { !inWorkSession($0) }
    grantAsks = Self.looseAsks(bot, waiting: waitingTasks, bots: bots)
    replies = bot.channelReplies ?? []
    groupAsks = channels.flatMap { channel in
      let groups = channel.connection(for: bot.id)?.groups ?? []
      return groups.filter { $0.state == .asking }.map { GroupAsk(channelKey: channel.channelKey, group: $0) }
    }

    // Only subtract cards counted by this chat. Routine approvals belong to the run,
    // channel replies are separate, and a navigation fallback is not evidence of a card.
    var covered: [String: Int] = [:]
    for ask in grantAsks { covered[ask.sessionId, default: 0] += 1 }
    for request in waitingTasks + handed.needsYou.compactMap(\.state.request)
    where request.isAwaitingApproval && request.source.kind != .routine && request.escalatedEntryId?.isEmpty == false {
      if let id = request.escalatedSessionId { covered[id, default: 0] += 1 }
    }
    waitingChats = bot.allChats.filter { chat in
      guard !chat.archived, let id = chat.sessionId, !id.isEmpty, let item = summary(nil, id),
        item.isBotMain, item.archivedAt == nil, item.waits, item.bot == nil || item.bot?.botId == bot.id
      else { return false }
      return max(1, item.permissionCount) > covered[id, default: 0]
    }
    // Webhook approvals exist only in the work session, even when its summary has not arrived.
    let webhooks = pending.filter { inWorkSession($0) && $0.sessionId?.isEmpty == false }
    waitingWork =
      webhooks
      + current.running.filter { request in
        guard let id = request.sessionId, !id.isEmpty, let item = summary(request.targetHostId, id),
          item.isBotWork, item.archivedAt == nil, (item.directPermissionCount ?? 0) > 0,
          item.bot == nil || item.bot?.botId == bot.id
        else { return false }
        return item.bot?.requestId == nil || item.bot?.requestId == request.id
      }
  }

  /// Access a Bot asks for that no waiting job shows already.
  public static func looseAsks(_ bot: BotView, waiting: [BotRequest], bots: [BotView]) -> [BotGrantAsk] {
    var asks = bot.grantAsks ?? []
    for request in waiting where request.status == .waitingUser {
      let target = BotWorkApprovalTarget.resolve(bot: bot, request: request, bots: bots)
      // A job that does not name its request shows the first one of its chat.
      if let shown = asks.firstIndex(where: {
        target.entryId == nil ? $0.sessionId == target.chatSessionId : $0.entryId == target.entryId
      }) {
        asks.remove(at: shown)
      }
    }
    return asks
  }
}

/// One grouped day section for the Last 7 days screen.
public struct BotDoneDaySection: Equatable, Sendable, Identifiable {
  public var id: Double { dayStartMs }
  public var dayStartMs: Double
  public var requests: [BotRequest]

  public init(dayStartMs: Double, requests: [BotRequest]) {
    self.dayStartMs = dayStartMs
    self.requests = requests
  }
}

/// One grouped chat section for the Last 7 days screen.
public struct BotDoneChatSection: Equatable, Sendable, Identifiable {
  public var id: String
  public var title: String
  public var requests: [BotRequest]

  public init(id: String, title: String, requests: [BotRequest]) {
    self.id = id
    self.title = title
    self.requests = requests
  }
}

private enum BotNotDonePatterns {
  // swiftlint:disable force_try
  static let usageLimit = try! NSRegularExpression(
    pattern:
      "usage limit|rate limit|quota|too many requests|\\b429\\b|billing|credit balance|limit has been reached|hit your .*limit",
    options: [.caseInsensitive]
  )
  static let worktree = try! NSRegularExpression(
    pattern: "git worktree|worktree|branch .* already|already checked out|preparing worktree",
    options: [.caseInsensitive]
  )
  static let auth = try! NSRegularExpression(
    pattern:
      "unauthorized|invalid api key|authentication|not logged in|sign in|login required|\\b401\\b|\\b403\\b|permission denied",
    options: [.caseInsensitive]
  )
  static let api = try! NSRegularExpression(
    pattern:
      "badrequesterror|openaiexception|anthropicerror|apierror|econnrefused|etimedout|enotfound|network error|fetch failed|status code 5\\d\\d|\\b50[0234]\\b|bad request|invalid_request_error",
    options: [.caseInsensitive]
  )
  static let timeout = try! NSRegularExpression(
    pattern: "timed?\\s*out|timeout|deadline exceeded",
    options: [.caseInsensitive]
  )
  // swiftlint:enable force_try

  static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    return regex.firstMatch(in: text, options: [], range: range) != nil
  }
}

extension BotRequest {
  public enum StepState: Equatable, Sendable {
    case done, active, failed, pending
  }

  /// As on desktop, only the start time marks dispatch. A retry can retain an old branch,
  /// and a remote session can report an error in the same reply that starts it.
  public var executionProgress: (worktree: StepState, work: StepState) {
    guard startedAt != nil else { return (.pending, .pending) }
    let work: StepState =
      switch status {
      case .delivered: .done
      case .running, .waitingUser, .approvalTimeout: .active
      case .queued where releasedAt != nil: .active
      case .failed, .expired, .cancelled: .failed
      default: .pending
      }
    return (.done, work)
  }

  /// Effective completion timestamp in milliseconds.
  public var endTimestampMs: Double {
    endedAt ?? updatedAt
  }

  /// True when this request counts as ended for the 7-day tasks list and entry badge count.
  public var isEndedForRecord: Bool {
    status.isTerminal || status == .approvalTimeout
  }

  /// Collapses retry attempts first, then returns work record rows sorted newest-first.
  /// When `withinLast7Days` is true, keeps only tasks whose latest attempt ended within the last
  /// 7 days relative to `now`, keeping the list and `BotTaskSections.weekCount` strictly aligned.
  public static func workRecordRows(
    from requests: [BotRequest],
    withinLast7Days: Bool,
    now: Date = Date()
  ) -> [BotRequest] {
    let weekStartMs = now.timeIntervalSince1970 * 1000 - 7 * 24 * 60 * 60 * 1000
    let latest = BotRequest.groupedAttempts(requests).rows
    let filtered =
      withinLast7Days
      ? latest.filter { $0.isEndedForRecord && $0.endTimestampMs >= weekStartMs }
      : latest
    return filtered.sorted { $0.endTimestampMs > $1.endTimestampMs }
  }

  /// True when a delivered change still waits for the user to pick an action or finish steps.
  public var awaitsDeliveryAction: Bool {
    delivery?.waits == true
  }

  /// Whether this request can be dismissed from the live Tasks list without affecting active or
  /// awaiting-delivery jobs.
  public var canArchive: Bool {
    guard archivedAt == nil else { return false }
    if status == .delivered && awaitsDeliveryAction { return false }
    return status.isTerminal || status == .approvalTimeout
  }

  /// Collapses a raw error string into a single compact line suitable for list rows.
  public var oneLineError: String? {
    guard let raw = error else { return nil }
    let flat =
      raw
      .components(separatedBy: .whitespacesAndNewlines)
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    return flat.isEmpty ? nil : flat
  }

  public var interruptedRoutineId: String? {
    guard status == .failed, source.kind == .routine, errorCode == "bot_routine_interrupted",
      let id = source.routineId, !id.isEmpty
    else { return nil }
    return id
  }

  /// Classifies a not-done request into a short failure reason bucket for dock summaries.
  public var notDoneCategory: BotNotDoneCategory {
    if interruptedRoutineId != nil { return .interrupted }
    if status == .approvalTimeout { return .timeout }
    if status == .expired { return .expired }
    if let text = oneLineError {
      if BotNotDonePatterns.matches(BotNotDonePatterns.usageLimit, in: text) { return .usageLimit }
      if BotNotDonePatterns.matches(BotNotDonePatterns.worktree, in: text) { return .worktree }
      if BotNotDonePatterns.matches(BotNotDonePatterns.auth, in: text) { return .auth }
      if BotNotDonePatterns.matches(BotNotDonePatterns.api, in: text) { return .api }
      if BotNotDonePatterns.matches(BotNotDonePatterns.timeout, in: text) { return .timeout }
    }
    return .failed
  }

  /// Counts not-done requests per category, ordered by count descending (ties preserve first seen).
  public static func notDoneBuckets(
    _ requests: [BotRequest],
    maxBuckets: Int = 3
  ) -> [BotNotDoneBucket] {
    var order: [BotNotDoneCategory] = []
    var counts: [BotNotDoneCategory: Int] = [:]
    for req in requests {
      let category = req.notDoneCategory
      if counts[category] == nil {
        order.append(category)
      }
      counts[category, default: 0] += 1
    }
    let ranked =
      order
      .map { BotNotDoneBucket(category: $0, count: counts[$0] ?? 0) }
      .sorted { lhs, rhs in
        if lhs.count != rhs.count { return lhs.count > rhs.count }
        return (order.firstIndex(of: lhs.category) ?? 0) < (order.firstIndex(of: rhs.category) ?? 0)
      }
    return Array(ranked.prefix(max(0, maxBuckets)))
  }

  /// Groups requests into descending day sections using their effective completion timestamp.
  public static func groupDoneByDay(
    _ requests: [BotRequest],
    calendar: Calendar = .current
  ) -> [BotDoneDaySection] {
    var byDay: [Double: [BotRequest]] = [:]
    for req in requests {
      let date = Date(timeIntervalSince1970: req.endTimestampMs / 1000)
      let dayStartMs = calendar.startOfDay(for: date).timeIntervalSince1970 * 1000
      byDay[dayStartMs, default: []].append(req)
    }
    return byDay.keys
      .sorted(by: >)
      .map { day in
        BotDoneDaySection(
          dayStartMs: day,
          requests: (byDay[day] ?? []).sorted { $0.endTimestampMs > $1.endTimestampMs }
        )
      }
  }

  /// Groups requests by originating chat, ordered by each chat's most recent completion timestamp.
  public static func groupDoneByChat(
    _ requests: [BotRequest],
    resolveChat: (BotRequest) -> (id: String, title: String)
  ) -> [BotDoneChatSection] {
    var byId: [String: (title: String, requests: [BotRequest])] = [:]
    for req in requests {
      let info = resolveChat(req)
      if var existing = byId[info.id] {
        existing.requests.append(req)
        byId[info.id] = existing
      } else {
        byId[info.id] = (info.title, [req])
      }
    }
    return byId.map { id, entry in
      BotDoneChatSection(
        id: id,
        title: entry.title,
        requests: entry.requests.sorted { $0.endTimestampMs > $1.endTimestampMs }
      )
    }
    .sorted { lhs, rhs in
      let lTop = lhs.requests.first?.endTimestampMs ?? 0
      let rTop = rhs.requests.first?.endTimestampMs ?? 0
      if lTop != rTop { return lTop > rTop }
      return lhs.title.localizedCaseInsensitiveCompare(rhs.title) == .orderedAscending
    }
  }
}

extension BotChat {
  /// Effective latest activity timestamp in epoch ms, merging `BotChat.updatedAt` with the
  /// corresponding session summary's latest turn and update timestamps so iOS ordering matches desktop.
  public func activityTimestamp(summary: SessionSummary?) -> Double {
    max(updatedAt, max(summary?.lastTurn?.endedAt ?? 0, summary?.updatedAt ?? 0))
  }

  /// Sorts Bot chats by merged activity timestamp descending (newest activity first).
  public static func sortedByActivity(
    _ chats: [BotChat],
    summaryFor: (String) -> SessionSummary?
  ) -> [BotChat] {
    chats.sorted { lhs, rhs in
      let lAt = lhs.activityTimestamp(summary: lhs.sessionId.flatMap(summaryFor))
      let rAt = rhs.activityTimestamp(summary: rhs.sessionId.flatMap(summaryFor))
      if lAt != rAt { return lAt > rAt }
      return lhs.updatedAt > rhs.updatedAt
    }
  }
}

/// A granted project in a channel or webhook picker. Only display names from the trusted catalog.
public struct BotGrantedProjectChoice: Equatable, Hashable, Sendable, Identifiable {
  public let project: BotChannelProject
  public let hostName: String
  public var id: BotChannelProject.ID { project.id }

  /// One entry per computer and path. Preserve the grant's original ID for writes.
  public static func choices(
    from projects: [BotChannelProject], in context: BotGrantDisplay.Context
  ) -> [Self] {
    var seen: Set<BotChannelProject.ID> = []
    return projects.compactMap { project in
      guard seen.insert(key(project.id, homeHostId: context.homeHostId)).inserted else { return nil }
      return Self(project: project, hostName: BotGrantDisplay.hostName(for: project.hostId, in: context))
    }
  }

  private static func key(_ id: BotChannelProject.ID, homeHostId: String) -> BotChannelProject.ID {
    .init(hostId: id.hostId == homeHostId ? nil : id.hostId, path: id.path)
  }

  /// The home computer can be named explicitly or implicitly.
  public static func matches(
    _ lhs: BotChannelProject.ID?, _ rhs: BotChannelProject.ID?, homeHostId: String
  ) -> Bool {
    guard let lhs, let rhs else { return lhs == nil && rhs == nil }
    return key(lhs, homeHostId: homeHostId) == key(rhs, homeHostId: homeHostId)
  }

  /// Preserve a revoked selection for display. Never rebind it to another computer or the workspace.
  public static func resolve(
    selection: BotChannelProject?, in choices: [Self], homeHostId: String
  ) -> BotChannelProject? {
    guard let selection else { return nil }
    return choices.first { matches($0.id, selection.id, homeHostId: homeHostId) }?.project ?? selection
  }

  public static func duplicateNames(in choices: [Self]) -> Set<String> {
    var counts: [String: Int] = [:]
    for choice in choices { counts[choice.project.name, default: 0] += 1 }
    return Set(counts.filter { $0.value > 1 }.keys)
  }

  public static func displayValue(
    for selection: BotChannelProject.ID?, in choices: [Self], context: BotGrantDisplay.Context, defaultLabel: String
  ) -> String {
    guard let selection else { return defaultLabel }
    let name = BotGrantDisplay.projectName(hostId: selection.hostId, path: selection.path, in: context)
    let collides = choices.contains {
      $0.project.name == name && !matches($0.id, selection, homeHostId: context.homeHostId)
    }
    guard collides else { return name }
    let hostName = BotGrantDisplay.hostName(for: selection.hostId, in: context)
    return hostName.isEmpty ? name : "\(name) · \(hostName)"
  }
}

/// Where a Bot work session opens: on its target computer when paired (or the Bot's own computer
/// when no remote `targetHostId` is named), or `.computerNotPaired` when the remote computer is
/// not paired with this device.
public enum BotWorkSessionTarget: Equatable, Sendable {
  case open(hostId: String, sessionId: String)
  case computerNotPaired

  public static func resolve(
    sessionId: String?,
    targetHostId: String?,
    fallbackHostId: String,
    isPaired: (String) -> Bool
  ) -> Self? {
    guard let sessionId, !sessionId.isEmpty else { return nil }
    if let targetHostId, !targetHostId.isEmpty, targetHostId != fallbackHostId {
      return isPaired(targetHostId) ? .open(hostId: targetHostId, sessionId: sessionId) : .computerNotPaired
    }
    return .open(hostId: fallbackHostId, sessionId: sessionId)
  }
}
