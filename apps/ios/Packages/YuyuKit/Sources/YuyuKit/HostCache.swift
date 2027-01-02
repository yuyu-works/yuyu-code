import Foundation

/// Token tracking one in-flight `sessions.list` sync so concurrent live events are buffered and
/// replayed atomically on top of the fetched response.
public struct SessionsSyncToken: Equatable, Sendable {
  public let epoch: Int
  public let since: Int?

  public init(epoch: Int, since: Int?) {
    self.epoch = epoch
    self.since = since
  }
}

/// What the device keeps of one host's lists: its sessions, projects and agents, as the host last
/// sent them. None of it outlasts the host removing the device.
public struct HostCache: Sendable {
  public private(set) var summaries: [String: SessionSummary] = [:]
  public private(set) var projects: [Project] = []
  /// The No project group's orders; nil until a host that keeps them has said.
  public private(set) var noProject: NoProject?
  public private(set) var agents: [AgentStatus] = []
  /// A list may race a status push for just one of its registrations.
  public private(set) var accountRevision = 0
  private var lastAgentListRevision = 0
  private var agentStatusRevisions: [String: Int] = [:]
  private var removedRegistrations: Set<String> = []
  public private(set) var agentOptions: [AgentOptions] = []
  /// The host's workflow tasks; empty on a host from before them.
  public private(set) var tasks: [String: TaskSummary] = [:]
  /// The host's Bots, dispatch requests, and installed plugin Bot channels.
  public private(set) var bots: [String: BotView] = [:]
  public private(set) var botRequests: [String: BotRequest] = [:]
  public private(set) var botChannels: [BotChannelView] = []
  /// ID of the host's designated Personal Agent Bot, or nil when unset or on older hosts.
  public private(set) var personalBotId: String?
  /// Routing mode for the Personal Agent (`auto` or `confirm`).
  public private(set) var botRoutingMode: BotRoutingMode = .auto
  /// The user's order of the host's Bots by ID, empty until they set one; nil on a host from
  /// before it kept one.
  public private(set) var botOrder: [String]?
  /// Bots pinned on this host (`BotGroupsState.pins`), kept beside the Bots' definitions.
  public private(set) var botPins: [String: BotPin] = [:]
  /// 按 Bot ID 索引的外部会话待确认记忆提议列表。
  public private(set) var botMemoryProposals: [String: [BotMemoryProposal]] = [:]
  /// This connection's prepared session, which the host sends to this device alone.
  public private(set) var prepared: SessionSummary?
  /// The lists read at least once, from the host or from what this device saved of it.
  public internal(set) var known: Set<HostList> = []
  /// The sessions are among them, without which the others say little.
  public var loaded: Bool { known.contains(.sessions) }
  /// Host session-list delta revision cursor, updated from `session-list-delta` responses and live events once synced.
  public private(set) var sessionsRevision: Int?
  /// True until a live `sessions.list` sync completes after startup, disconnect, or global resync.
  public private(set) var needsSessionsBaselineSync = true
  // A clean resume keeps the board live unless a reset or an unread row requires a full list.
  private var requiresFullSessionList = false
  public var boardListReady: Bool { loaded && !requiresFullSessionList }
  /// Monotonic counter invalidating superseded or interrupted `sessions.list` syncs.
  private var sessionsSyncEpoch = 0
  /// Active in-flight `sessions.list` sync epoch currently buffering concurrent session events.
  private var activeSessionsSyncEpoch: Int?
  /// Live `session.summary` / `session.removed` events received while a `sessions.list` sync is in flight.
  private var bufferedSessionEvents: [HostEvent] = []
  private enum PendingEventKey: Hashable, Sendable {
    case session(String)
    case task(String)
    case bot(String)
    case botRequest(String)
    case botChannels
    case botOrder
    case personalBot
  }

  private struct PendingListEvents: Sendable {
    let epoch: Int
    var inFlight: Int
    private var nextOrder = 0
    private var entries: [PendingEventKey: (order: Int, event: HostEvent)] = [:]

    init(epoch: Int, inFlight: Int = 1) {
      self.epoch = epoch
      self.inFlight = inFlight
    }

    mutating func record(_ key: PendingEventKey, _ event: HostEvent) {
      nextOrder += 1
      entries[key] = (nextOrder, event)
    }

    var ordered: [HostEvent] {
      entries.values.sorted { $0.order < $1.order }.map(\.event)
    }
  }

  /// The latest event of each item since its list was asked for, removed once all in-flight reads
  /// of that list finish. The list may be older than these; for sessions, until it is in they also
  /// say nothing of what changed before them.
  private var sinceAsked: [HostList: PendingListEvents] = [:]
  private var listAskEpoch = 0
  /// Sessions archived here that the host has not answered for yet, with when and any cleared pin.
  private var archiving: [String: (at: Double, pinnedAt: Double?, pinScope: PinScope?)] = [:]
  /// Sub-sessions an archive here leaves in the list, by that archive's time, with their parent and
  /// the parent the host last reported for them.
  private var leaving: [String: (at: Double, parentId: String, reported: String?)] = [:]
  /// 正在执行“灰飞烟灭”占位或等待主机确认删除的会话树事务，按根会话 id 索引。
  private var pendingDeletes: [String: PendingSessionDelete] = [:]
  /// 正在执行“灰飞烟灭”占位或等待主机确认删除的工作流任务事务，按任务 id 索引。
  private var pendingTaskDeletes: [String: PendingTaskDelete] = [:]
  /// Tells an older state of a Bot from a newer one, for the chats it shows.
  private var botChatsOrder = BotChatsOrder()
  /// Bot chats archived or restored here that the host has not answered for yet, by Bot.
  private var markedBotChats: [String: [(chatId: String, archived: Bool)]] = [:]

  private struct PendingBotUnreadClear: Sendable {
    let token: Int
    let botId: String
    var chatSessionIds: Set<String>
    var waitingForShow: Bool
    let tracksIndividualSessions: Bool
    var showFailed: Bool
    var hostBotUnread: Bool
    var hostSessionAttentions: [String: SessionAttention]
  }

  /// Optimistic Bot chat unread clears waiting for their `bots.show` RPC to settle.
  private var pendingBotUnreadClears: [PendingBotUnreadClear] = []

  private struct PendingSessionDelete: Sendable {
    let at: Double
    /// 为 true 时表示清扫波尚未结束，会话树继续暂留在 summaries 中维持列表行高占位。
    var holding: Bool
    /// 主机是否已通过 RPC 成功或 sessionRemoved 事件确认根会话已删除。
    var hostConfirmed: Bool
    /// 被删根会话及其所有后代会话的快照，用于失败回滚或全量刷新期间的占位恢复。
    var saved: [String: SessionSummary]
  }

  private struct PendingTaskDelete: Sendable {
    let at: Double
    /// 为 true 时表示清扫波尚未结束，任务与步骤会话继续暂留在缓存中维持行高占位。
    var holding: Bool
    /// 主机是否已确认该任务删除。
    var hostConfirmed: Bool
    var task: TaskSummary
    var steps: [String: SessionSummary]
  }
  /// Counts the changes to `summaries`, which `changedSessions(since:)` reads.
  public private(set) var summaryRevision = 0
  /// The sessions each of the latest changes to `summaries` touched, by revision; nil for one that
  /// may have touched any of them.
  private var touches: [(revision: Int, ids: Set<String>?)] = []
  /// Moves on with every change to how many requests a session waits with, one that is undone in
  /// the same moment too, since another request may then wait in place of the one before.
  public private(set) var requestRounds = RequestRounds()

  public init() {}

  /// The sessions whose summaries may have changed since `revision`, so a reader of the lists goes
  /// over only those; nil when any of them may have.
  public func changedSessions(since revision: Int) -> Set<String>? {
    guard revision < summaryRevision else { return [] }
    guard let first = touches.first, first.revision <= revision + 1 else { return nil }
    var ids: Set<String> = []
    for touch in touches where touch.revision > revision {
      guard let touched = touch.ids else { return nil }
      ids.formUnion(touched)
    }
    return ids
  }

  private mutating func touched(_ ids: Set<String>?) {
    summaryRevision += 1
    touches.append((summaryRevision, ids))
    if touches.count > 16 { touches.removeFirst(touches.count - 16) }
  }

  /// The requests of `sessionId`, or of every session, may be others than those read before,
  /// though nothing in the lists says so: the connection is new, or an answer came too late.
  public mutating func requestsMayDiffer(_ sessionId: String? = nil) { requestRounds.next(sessionId) }

  private mutating func countRequests(of id: String, now: SessionSummary?) {
    if summaries[id]?.permissionCount ?? 0 != now?.permissionCount ?? 0 { requestRounds.next(id) }
  }

  /// The lists as the host just read them out.
  public mutating func load(
    sessions: [SessionSummary], projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]
  ) {
    replace(sessions: sessions, clearPrepared: true)
    sessionsRevision = nil
    needsSessionsBaselineSync = false
    self.projects = projects
    loadAgents(agents)
    self.agentOptions = agentOptions
    known.formUnion([.sessions, .projects, .agents, .agentOptions])
  }

  /// 应用主机返回的 `SessionListDelta`（支持 `full == true` 全量基线替换与 `full == false` 增量 upsert/删除），
  /// 并一并更新其余列表与 `sessionsRevision`。
  public mutating func load(
    sessions delta: SessionListDelta, projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]
  ) {
    apply(delta: delta, clearPreparedOnFull: true)
    self.projects = projects
    loadAgents(agents)
    self.agentOptions = agentOptions
    dropPrepared()
    known.formUnion([.sessions, .projects, .agents, .agentOptions])
  }

  /// Takes what could be read of the lists: one that failed stays as it was, and so does an item
  /// the host sent that this device could not read.
  public mutating func load(_ reply: HostListsReply, agentsAskedAt: Int? = nil) {
    if case .success(let sync) = reply.sessions {
      if let delta = sync.delta {
        apply(delta: delta, unread: sync.unread)
      } else {
        sessionsRevision = nil
        replace(sessions: sync.sessions, keeping: sync.unread)
        needsSessionsBaselineSync = false
      }
      listAnswered(.sessions, upTo: sync.delta?.revision)
      known.insert(.sessions)
    }
    if case .success(let items) = reply.projects {
      projects = items.filled { path in projects.first { $0.path == path } }
      known.insert(.projects)
    }
    if case .success(let items) = reply.agents {
      loadAgents(items.filled { id in agents.first { $0.id == id } }, askedAt: agentsAskedAt)
    }
    if case .success(let items) = reply.agentOptions {
      agentOptions = items.filled { id in agentOptions.first { $0.agentId == id } }
      known.insert(.agentOptions)
    }
  }

  /// A status event can predate removal. Only a fresh list can confirm a new registration.
  public mutating func invalidateRegistration(_ id: String) {
    // The event and the reply can both report the same removal. Keep a later confirmation read.
    guard !id.isEmpty, removedRegistrations.insert(id).inserted else { return }
    advanceAgentList()
    agents.removeAll { $0.id == id }
    if prepared?.agentId == id { dropPrepared() }
  }

  private mutating func advanceAgentList() {
    accountRevision += 1
    lastAgentListRevision = accountRevision
    agentStatusRevisions.removeAll()
  }

  /// Reject reads overtaken by a removal or a whole list. Keep newer statuses in the host's order,
  /// including registrations first seen while the list was in flight.
  @discardableResult
  public mutating func loadAgents(_ list: [AgentStatus], askedAt: Int? = nil) -> Bool {
    let revision = askedAt ?? accountRevision
    guard revision >= lastAgentListRevision else { return false }
    var merged = list
    for status in agents where agentStatusRevisions[status.id, default: 0] > revision {
      if let index = merged.firstIndex(where: { $0.id == status.id }) {
        merged[index] = status
      } else {
        merged.append(status)
      }
    }
    advanceAgentList()
    agents = merged
    for agent in merged where agent.registered != false { removedRegistrations.remove(agent.id) }
    known.insert(.agents)
    return true
  }

  /// Updates the non-session base lists alongside a finished `sessions.list` sync.
  public mutating func loadMetadata(projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]) {
    self.projects = projects
    loadAgents(agents)
    self.agentOptions = agentOptions
    known.formUnion([.projects, .agents, .agentOptions])
  }

  /// Marks the cached session list as needing a sync before live events may advance `sessionsRevision`.
  public mutating func markSessionsNeedSync(resetRevision: Bool = false) {
    sessionsSyncEpoch += 1
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
    sinceAsked[.sessions] = nil
    needsSessionsBaselineSync = true
    if resetRevision {
      sessionsRevision = nil
      requiresFullSessionList = true
    }
  }

  /// Starts a `sessions.list` sync, returning the `since` cursor and buffering concurrent list events.
  public mutating func beginSessionsSync(supportsDelta: Bool, forceFull: Bool = false) -> SessionsSyncToken {
    sessionsSyncEpoch += 1
    let epoch = sessionsSyncEpoch
    activeSessionsSyncEpoch = epoch
    // The connection can deliver events before the reload task starts.
    bufferedSessionEvents = sinceAsked.removeValue(forKey: .sessions)?.ordered ?? []
    let since: Int? = supportsDelta ? (forceFull || !boardListReady ? 0 : (sessionsRevision ?? 0)) : nil
    return SessionsSyncToken(epoch: epoch, since: since)
  }

  /// Clears buffered concurrent events if an in-flight `sessions.list` sync fails or is cancelled.
  /// Only a failure of the current read can leave a gap to retry.
  @discardableResult
  public mutating func cancelSessionsSync(_ token: SessionsSyncToken, error: (any Error)? = nil) -> Bool {
    guard activeSessionsSyncEpoch == token.epoch else { return false }
    if let error, !Task.isCancelled, ReplyFailure(error)?.stage == .decode {
      resetSessionsRevision()
      return true
    }
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
    return true
  }

  /// Finishes a `sessions.list` sync, applying the response and replaying any newer live events that
  /// arrived while the request was in flight. Returns `false` if a newer sync or reset superseded it.
  @discardableResult
  public mutating func finishSessionsSync(
    _ token: SessionsSyncToken,
    sync: SessionListSync,
    clearPrepared: Bool = true
  ) -> Bool {
    guard activeSessionsSyncEpoch == token.epoch else { return false }
    // A resume can replay events, but cannot recover rows missing from the previous baseline.
    if sync.failure != nil {
      requiresFullSessionList = true
    } else if sync.delta?.full != false {
      requiresFullSessionList = false
    }
    let buffered = bufferedSessionEvents
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
    if let delta = sync.delta {
      apply(delta: delta, unread: sync.unread, clearPreparedOnFull: clearPrepared)
      for event in buffered {
        switch event {
        case .sessionSummary(let summary, let rev):
          if let rev, rev <= delta.revision { continue }
          applySessionSummaryEvent(summary, rev: rev)
        case .sessionRemoved(let id, let rev):
          if let rev, rev <= delta.revision { continue }
          applySessionRemovedEvent(id, rev: rev)
        default:
          break
        }
      }
    } else {
      replace(sessions: sync.sessions, keeping: sync.unread, clearPrepared: clearPrepared)
      sessionsRevision = nil
      needsSessionsBaselineSync = false
      for event in buffered {
        switch event {
        case .sessionSummary(let summary, _):
          if let existing = summaries[summary.id], existing.updatedAt > summary.updatedAt { continue }
          applySessionSummaryEvent(summary, rev: nil)
        case .sessionRemoved(let id, _):
          applySessionRemovedEvent(id, rev: nil)
        default:
          break
        }
      }
    }
    known.insert(.sessions)
    return true
  }

  /// The sessions of `before`, the summaries held until the host sent its lists again, that it
  /// deleted meanwhile. It lists no Routine's sessions, nor maybe those of a kind newer than this
  /// app, so that one of these is missing says nothing.
  public func deletedSessions(since before: [String: SessionSummary]) -> Set<String> {
    Set(before.values.filter { summaries[$0.id] == nil && $0.origin != .routine && $0.origin != .unknown }.map(\.id))
  }

  /// Step sessions removed from `summaries` since `before` because their workflow task was deleted.
  public func deletedTaskStepSessions(since before: [String: SessionSummary]) -> Set<String> {
    Set(
      before.values.filter {
        summaries[$0.id] == nil && $0.task != nil && $0.origin == .task
      }.map(\.id)
    )
  }

  /// The host drops a connection's prepared session with the connection.
  public mutating func dropPrepared() { prepared = nil }

  /// The sessions as the host listed them all, with what was known of the `unread` ones.
  private mutating func replace(sessions: [SessionSummary], keeping unread: [String] = [], clearPrepared: Bool = false)
  {
    // The host lists no step session, so a reload keeps the ones known, which their task's page
    // and its row read; they go with their task.
    let unread = Set(unread)
    let kept = summaries.filter {
      ($0.value.origin == .task || unread.contains($0.key)) && !isDeletingSession($0.key)
    }
    let shown = sessions.compactMap { item -> SessionSummary? in
      guard !isDeletingSession(item.id) else { return nil }
      return listed(item)
    }
    var next = Dictionary(shown.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
      .merging(kept) { listed, _ in listed }
    reapplyHoldingSessions(into: &next)
    for id in Set(summaries.keys).union(next.keys) { countRequests(of: id, now: next[id]) }
    summaries = next
    reconcilePendingBotUnreadForSummaries()
    touched(nil)
    if clearPrepared { prepared = nil }
  }

  /// 仅应用一条 `SessionListDelta` 会话列表增量或全量响应；`unread` 中读不出来的会话保留本地已有的摘要。
  public mutating func apply(delta: SessionListDelta, unread: [String] = []) {
    apply(delta: delta, unread: unread, clearPreparedOnFull: false)
  }

  private mutating func apply(delta: SessionListDelta, unread: [String] = [], clearPreparedOnFull: Bool) {
    if delta.full {
      // 全量替换时保留步骤会话（origin == .task），并直接采用主机新基线修订号（兼容主机重启后修订号重置）
      replace(sessions: delta.changed, keeping: unread, clearPrepared: clearPreparedOnFull)
      sessionsRevision = delta.revision
    } else {
      var changedIds: Set<String> = []
      for item in delta.changed {
        if prepared?.id == item.id { prepared = nil }
        guard !isDeletingSession(item.id) else { continue }
        let shown = listed(item)
        updateHoldingSnapshot(shown)
        countRequests(of: item.id, now: shown)
        summaries[item.id] = shown
        changedIds.insert(item.id)
      }
      for removedId in delta.removed {
        if interceptHoldingRemoval(sessionId: removedId) {
          if prepared?.id == removedId { prepared = nil }
          continue
        }
        if summaries.removeValue(forKey: removedId) != nil {
          changedIds.insert(removedId)
        }
        if prepared?.id == removedId { prepared = nil }
      }
      if !changedIds.isEmpty {
        reconcilePendingBotUnreadForSummaries()
        touched(changedIds)
      }
      sessionsRevision = max(sessionsRevision ?? 0, delta.revision)
    }
    needsSessionsBaselineSync = false
  }

  /// A reload might have read the previous list and still be reopening screens.
  /// Any Bot read started after the welcome covers it, including a reload's own catch-up.
  public private(set) var botListReadDue = false

  /// A welcome can replace the connection without a new connected state. Its list must
  /// never replay events buffered by reads from the previous connection.
  public mutating func botListWelcome() {
    sinceAsked[.bots] = nil
    botListReadDue = true
  }

  /// The `list` is about to be asked for, before any event of the request or connection is applied.
  /// Pass `reset: false` when joining an overlapping read (such as `refreshBots` alongside
  /// `readLists`) so the existing event buffer stays intact until every in-flight read settles.
  @discardableResult
  public mutating func listAsked(_ list: HostList, reset: Bool = true) -> Int {
    if list == .bots { botListReadDue = false }
    if !reset, var existing = sinceAsked[list] {
      existing.inFlight += 1
      sinceAsked[list] = existing
      return existing.epoch
    }
    listAskEpoch += 1
    let epoch = listAskEpoch
    sinceAsked[list] = PendingListEvents(epoch: epoch, inFlight: 1)
    return epoch
  }

  public func isPendingList(_ list: HostList, epoch: Int) -> Bool {
    sinceAsked[list]?.epoch == epoch
  }

  /// Ends one in-flight read of `list` that failed or was cancelled without loading a list,
  /// dropping the buffer once no reads remain in flight. Pass the `epoch` from `listAsked` so a
  /// cancelled earlier round does not decrement a newer reconnect round.
  public mutating func listFailed(_ list: HostList, epoch: Int? = nil) {
    guard var pending = sinceAsked[list] else { return }
    if let epoch, pending.epoch != epoch { return }
    pending.inFlight -= 1
    if pending.inFlight <= 0 {
      sinceAsked.removeValue(forKey: list)
    } else {
      sinceAsked[list] = pending
    }
  }

  /// The sessions are about to be asked for, before any event of the connection that asks is applied.
  public mutating func sessionsAsked() { _ = listAsked(.sessions) }

  /// The `list` asked for is in (up to `revision` when the list carries one): what came since is
  /// newer, and goes on top again. When overlapping reads remain in flight, keeps the buffer until
  /// the last one finishes.
  private mutating func listAnswered(_ list: HostList, upTo revision: Int? = nil) {
    guard var pending = sinceAsked.removeValue(forKey: list) else { return }
    pending.inFlight -= 1
    for event in pending.ordered {
      if let revision {
        switch event {
        case .sessionSummary(_, let rev?), .sessionRemoved(_, let rev?):
          if rev <= revision { continue }
        default: break
        }
      }
      apply(event)
    }
    if pending.inFlight > 0 {
      sinceAsked[list] = pending
    }
  }

  /// 清空会话列表增量修订号（用于切换账号、重置缓存或强制下次全量基线拉取）。
  public mutating func resetSessionsRevision() {
    markSessionsNeedSync(resetRevision: true)
  }

  /// Reconciles a cached summary against a freshly opened live `SessionView` (for example a stored
  /// `closed` or `ready` snapshot) when no newer summary event arrived while loading.
  @discardableResult
  public mutating func reconcileSummary(from view: SessionView) -> Bool {
    guard var existing = summaries[view.id], existing.prepared == nil, !isDeletingSession(view.id) else {
      return false
    }
    if view.updatedAt > 0, view.updatedAt < existing.updatedAt { return false }
    existing.status = view.status
    existing.turnStartedAt = view.isActivelyRunning ? view.turnStartedAt : nil
    existing.plan = view.status == .closed ? nil : existing.plan
    existing.phase =
      if view.isActivelyRunning {
        existing.phase
      } else if view.isWaitingBackground {
        "waiting_background"
      } else {
        nil
      }
    existing.activity = view.isActivelyRunning ? existing.activity : nil
    existing.updatedAt = max(existing.updatedAt, view.updatedAt)
    guard existing != summaries[view.id] else { return false }
    let shown = listed(existing)
    updateHoldingSnapshot(shown)
    summaries[view.id] = shown
    touched([view.id])
    return true
  }

  /// Advances `sessionsRevision` from live events only once the baseline `sessions.list` sync has
  /// caught up, so events arriving before a reconnect/resync reload never skip missed transitions.
  private mutating func advanceSessionsRevision(_ rev: Int?) {
    guard !needsSessionsBaselineSync, activeSessionsSyncEpoch == nil, sinceAsked[.sessions] == nil,
      let rev, rev > (sessionsRevision ?? 0)
    else { return }
    sessionsRevision = rev
  }

  /// The tasks as the host just listed them, read apart from the other lists since an older host
  /// has none.
  public mutating func load(tasks: [TaskSummary]) {
    load(tasks: tasks, keepingStepsOf: [], allowDropSteps: true)
  }

  /// The tasks that could be read, with what was known of the others.
  public mutating func load(tasks items: HostItems<TaskSummary>) {
    let known = tasks
    load(
      tasks: items.filled { known[$0] },
      keepingStepsOf: Set(items.unread),
      allowDropSteps: !items.hasUnidentifiedUnread
    )
  }

  private mutating func load(
    tasks: [TaskSummary], keepingStepsOf unreadTaskIds: Set<String>, allowDropSteps: Bool
  ) {
    known.insert(.tasks)
    var next = Dictionary(
      tasks.filter { !isDeletingTask($0.id) }.map { ($0.id, $0) },
      uniquingKeysWith: { _, last in last }
    )
    reapplyHoldingTasks(into: &next)
    self.tasks = next
    if allowDropSteps {
      let live = Set(self.tasks.keys).union(unreadTaskIds)
      dropSteps { !live.contains($0) }
    }
    listAnswered(.tasks)
  }

  /// How often the chats of a Bot were taken from what the host sent, to note before asking for
  /// `bots.list` or `bots.get`.
  public var botChatsTaken: Int { botChatsOrder.taken }

  /// Bots, requests, and installed plugin Bot channels read from `bots.list`; `askedAt` is what
  /// `botChatsTaken` was when it was asked for, by default just now.
  public mutating func load(bots list: BotList, askedAt: Int? = nil) {
    known.insert(.bots)
    let askedAt = askedAt ?? botChatsTaken
    bots = [:]
    for bot in list.bots { show(botChatsOrder.listed(bot, askedAt: askedAt)) }
    botChatsOrder.keepOnly(Set(bots.keys))
    botRequests = Dictionary(list.requests.map { ($0.id, $0) }) { _, last in last }
    botChannels = list.channels
    personalBotId = list.personalBotId
    botRoutingMode = list.routingMode ?? .auto
    botOrder = list.order
    listAnswered(.bots)
  }

  /// The order the host answered a move with.
  public mutating func load(botOrder: [String]?) {
    self.botOrder = botOrder
  }

  /// Updates the cached Personal Agent selection and routing mode from `bots.setPersonal`.
  public mutating func applyPersonalBotState(_ state: BotPersonalState) {
    personalBotId = state.personalBotId
    botRoutingMode = state.routingMode
  }

  /// Takes the answer to `bots.newChat`, with the new chat in it even if the host left it out.
  public mutating func applyNewBotChat(_ result: BotNewChatResult) {
    var bot = result.bot
    let chats = bot.chats ?? []
    if !chats.contains(where: { $0.id == result.chatId }) {
      let created =
        bot.chat(id: result.chatId)
        ?? BotChat(id: result.chatId, kind: .user, createdAt: bot.updatedAt, updatedAt: bot.updatedAt)
      bot.chats = chats + [created]
    }
    applyBotAnswer(bot)
  }

  /// Takes a Bot from the answer to a call, which may come before events the host sent earlier.
  public mutating func applyBotAnswer(_ bot: BotView) {
    show(botChatsOrder.answered(bot))
  }

  /// Takes a Bot read with `bots.get`; `askedAt` is what `botChatsTaken` was when it was asked for.
  public mutating func applyBotSnapshot(_ bot: BotView, askedAt: Int) {
    show(botChatsOrder.listed(bot, askedAt: askedAt))
  }

  /// Read-only pages do not acknowledge a pending change or settle an optimistic archive.
  public mutating func appendBotChats(
    _ result: BotChatsResult, to botId: String, archived: Bool, before: BotChatPage.Cursor, askedAt: Int
  ) -> Bool {
    guard let bot = bots[botId],
      botChatsOrder.append(result, to: botId, archived: archived, before: before, askedAt: askedAt)
    else { return false }
    show(botChatsOrder.withHostChats(bot))
    return true
  }

  /// The host is on a new connection, which brings nothing that waited on the last one.
  public mutating func reconnected() {
    botChatsOrder.reconnected()
    pendingBotUnreadClears.removeAll()
  }

  /// Shows a Bot chat archived, or restored, before the host has done it; `settleBotChat` says how
  /// the host's went.
  public mutating func markBotChat(_ chatId: String, of botId: String, archived: Bool) {
    guard let bot = bots[botId] else { return }
    markedBotChats[botId, default: []].append((chatId, archived))
    show(botChatsOrder.withHostChats(bot))
  }

  /// The host's answer to an archive or a restore shown before it, or nil for one that failed, which
  /// takes back that chat's change alone.
  public mutating func settleBotChat(_ chatId: String, of botId: String, archived: Bool, answer: BotView?) {
    var marks = markedBotChats[botId] ?? []
    if let index = marks.firstIndex(where: { $0 == (chatId, archived) }) { marks.remove(at: index) }
    markedBotChats[botId] = marks.isEmpty ? nil : marks
    if let answer {
      applyBotAnswer(answer)
    } else if let bot = bots[botId] {
      show(botChatsOrder.withHostChats(bot))
    }
  }

  /// Shows a Bot as its host has it, but for the chats archived or restored here meanwhile
  /// and any in-flight optimistic unread clear waiting for `bots.show` to settle.
  private mutating func show(_ bot: BotView) {
    var shown = (markedBotChats[bot.id] ?? []).reduce(bot) { shown, mark in
      shown.withChat(mark.chatId, archived: mark.archived)
    }
    var hasPending = false
    for index in pendingBotUnreadClears.indices where pendingBotUnreadClears[index].botId == shown.id {
      pendingBotUnreadClears[index].hostBotUnread = shown.unread
      hasPending = true
    }
    if hasPending, shown.unread {
      let excluded = pendingViewedSessionIds(for: shown.id)
      if !hasRemainingUnreadOpenChat(in: shown, excludingSessionIds: excluded) {
        shown.unread = false
      }
    }
    bots[shown.id] = shown
  }

  private func pendingViewedSessionIds(for botId: String, extra: Set<String> = []) -> Set<String> {
    var ids = extra
    for entry in pendingBotUnreadClears where entry.botId == botId {
      ids.formUnion(entry.chatSessionIds)
    }
    return ids
  }

  private func isSessionPendingUnreadClear(_ sessionId: String) -> Bool {
    pendingBotUnreadClears.contains { $0.chatSessionIds.contains(sessionId) }
  }

  /// Returns the session IDs of all non-archived unread chats belonging to `botId`.
  public func unreadOpenChatSessionIds(for botId: String) -> [String] {
    var ids: [String] = []
    var seen: Set<String> = []
    if let bot = bots[botId] {
      for chat in bot.allChats {
        guard let sid = chat.sessionId, !sid.isEmpty else { continue }
        if chat.archived {
          seen.insert(sid)
          continue
        }
        guard seen.insert(sid).inserted else { continue }
        if let summary = summaries[sid], summary.archivedAt == nil, summary.attention == .unread {
          ids.append(sid)
        }
      }
    }
    for summary in summaries.values
    where summary.archivedAt == nil && summary.isBotMain && summary.bot?.botId == botId {
      guard seen.insert(summary.id).inserted else { continue }
      if summary.attention == .unread {
        ids.append(summary.id)
      }
    }
    return ids
  }

  private func hasRemainingUnreadOpenChat(
    in bot: BotView, excludingSessionIds excluded: Set<String>
  ) -> Bool {
    var checked: Set<String> = []
    for chat in bot.allChats {
      guard let sid = chat.sessionId, !sid.isEmpty else { continue }
      checked.insert(sid)
      if chat.archived || excluded.contains(sid) { continue }
      if let summary = summaries[sid], summary.archivedAt == nil, summary.attention == .unread {
        return true
      }
    }
    for summary in summaries.values
    where summary.archivedAt == nil && summary.isBotMain && summary.bot?.botId == bot.id {
      if checked.contains(summary.id) || excluded.contains(summary.id) { continue }
      if summary.attention == .unread { return true }
    }
    return false
  }

  private mutating func reconcilePendingBotUnreadForSummaries() {
    guard !pendingBotUnreadClears.isEmpty else { return }
    var checkedBots: Set<String> = []
    for entry in pendingBotUnreadClears where checkedBots.insert(entry.botId).inserted {
      guard entry.hostBotUnread, var bot = bots[entry.botId], !bot.unread else { continue }
      let excluded = pendingViewedSessionIds(for: entry.botId)
      if hasRemainingUnreadOpenChat(in: bot, excludingSessionIds: excluded) {
        bot.unread = true
        bots[entry.botId] = bot
      }
    }
  }

  private mutating func restoreBotUnreadIfNeeded(
    botId: String, hostBotUnread: Bool, restoreHostFlag: Bool
  ) {
    guard var bot = bots[botId], !bot.unread else { return }
    let excluded = pendingViewedSessionIds(for: botId)
    let hasUnreadRemaining = hasRemainingUnreadOpenChat(in: bot, excludingSessionIds: excluded)
    let shouldRestoreHostFlag =
      restoreHostFlag && hostBotUnread && !pendingBotUnreadClears.contains { $0.botId == botId }
    if hasUnreadRemaining || shouldRestoreHostFlag {
      bot.unread = true
      bots[botId] = bot
    }
  }

  /// Optimistically clears unread attention for the given Bot chats and updates the Bot badge
  /// from its remaining unread open chats. When `pendingToken` is given, stale snapshots arriving
  /// before the RPCs settle do not flash the cleared state back.
  @discardableResult
  public mutating func clearBotUnread(
    _ botId: String,
    chatSessionIds: [String],
    pendingToken: Int? = nil,
    waitingForShow: Bool = true,
    tracksIndividualSessions: Bool = false
  ) -> Bool {
    let sessionIds = Set(chatSessionIds.filter { !$0.isEmpty })
    if let pendingToken, waitingForShow || !sessionIds.isEmpty {
      let existingBotUnread = pendingBotUnreadClears.last { $0.botId == botId }?.hostBotUnread
      let hostBotUnread = existingBotUnread ?? bots[botId]?.unread ?? false
      var hostSessionAttentions: [String: SessionAttention] = [:]
      for sid in sessionIds {
        let existing = pendingBotUnreadClears.last { $0.chatSessionIds.contains(sid) }?.hostSessionAttentions[sid]
        if let attention = existing ?? summaries[sid]?.attention {
          hostSessionAttentions[sid] = attention
        }
      }
      pendingBotUnreadClears.removeAll { $0.token == pendingToken }
      pendingBotUnreadClears.append(
        PendingBotUnreadClear(
          token: pendingToken,
          botId: botId,
          chatSessionIds: sessionIds,
          waitingForShow: waitingForShow,
          tracksIndividualSessions: tracksIndividualSessions,
          showFailed: false,
          hostBotUnread: hostBotUnread,
          hostSessionAttentions: hostSessionAttentions
        )
      )
    }
    var changed = false
    var touchedIds: Set<String> = []
    for sid in sessionIds {
      if var summary = summaries[sid], summary.attention == .unread {
        summary.attention = .none
        summaries[sid] = summary
        touchedIds.insert(sid)
        changed = true
      }
    }
    if !touchedIds.isEmpty {
      touched(touchedIds)
    }
    if var bot = bots[botId], bot.unread {
      let excluded = pendingViewedSessionIds(for: botId, extra: sessionIds)
      if !hasRemainingUnreadOpenChat(in: bot, excludingSessionIds: excluded) {
        bot.unread = false
        bots[botId] = bot
        changed = true
      }
    }
    return changed
  }

  /// Convenience overload for clearing a single viewed Bot chat.
  @discardableResult
  public mutating func clearBotUnread(
    _ botId: String, chatSessionId: String? = nil, pendingToken: Int? = nil
  ) -> Bool {
    clearBotUnread(
      botId,
      chatSessionIds: chatSessionId.map { [$0] } ?? [],
      pendingToken: pendingToken,
      waitingForShow: true,
      tracksIndividualSessions: false
    )
  }

  /// Releases an optimistic Bot unread clear once its `bots.show` RPC settles.
  /// Restores the host's last reported unread state if the RPC failed.
  public mutating func settleBotUnreadClear(token: Int, succeeded: Bool) {
    guard let index = pendingBotUnreadClears.firstIndex(where: { $0.token == token }) else { return }
    if pendingBotUnreadClears[index].tracksIndividualSessions {
      pendingBotUnreadClears[index].waitingForShow = false
      if !succeeded { pendingBotUnreadClears[index].showFailed = true }
      guard pendingBotUnreadClears[index].chatSessionIds.isEmpty else { return }
      let entry = pendingBotUnreadClears.remove(at: index)
      restoreBotUnreadIfNeeded(
        botId: entry.botId, hostBotUnread: entry.hostBotUnread, restoreHostFlag: entry.showFailed)
      return
    }
    let entry = pendingBotUnreadClears.remove(at: index)
    guard !succeeded else { return }
    var restoredIds: Set<String> = []
    for sid in entry.chatSessionIds where entry.hostSessionAttentions[sid] == .unread {
      guard !isSessionPendingUnreadClear(sid),
        var summary = summaries[sid],
        summary.attention == .none
      else { continue }
      summary.attention = .unread
      summaries[sid] = summary
      restoredIds.insert(sid)
    }
    if !restoredIds.isEmpty { touched(restoredIds) }
    restoreBotUnreadIfNeeded(botId: entry.botId, hostBotUnread: entry.hostBotUnread, restoreHostFlag: true)
  }

  /// Settles one per-chat `sessions.markUnread(false)` request from a multi-chat `markBotSeen`.
  /// Restores only that chat on failure and recalculates the Bot badge from remaining unread chats.
  public mutating func settleBotUnreadChat(token: Int, sessionId: String, succeeded: Bool) {
    guard let index = pendingBotUnreadClears.firstIndex(where: { $0.token == token }) else { return }
    let botId = pendingBotUnreadClears[index].botId
    let hostAttention = pendingBotUnreadClears[index].hostSessionAttentions.removeValue(forKey: sessionId)
    pendingBotUnreadClears[index].chatSessionIds.remove(sessionId)
    let finished =
      !pendingBotUnreadClears[index].waitingForShow && pendingBotUnreadClears[index].chatSessionIds.isEmpty
    let finishedEntry: PendingBotUnreadClear? = finished ? pendingBotUnreadClears.remove(at: index) : nil

    if !succeeded,
      hostAttention == .unread,
      !isSessionPendingUnreadClear(sessionId),
      var summary = summaries[sessionId],
      summary.attention == .none
    {
      summary.attention = .unread
      summaries[sessionId] = summary
      touched([sessionId])
    }

    let restoreHostFlag = finishedEntry?.showFailed == true
    let hostBotUnread =
      finishedEntry?.hostBotUnread ?? pendingBotUnreadClears.last { $0.botId == botId }?.hostBotUnread ?? false
    restoreBotUnreadIfNeeded(botId: botId, hostBotUnread: hostBotUnread, restoreHostFlag: restoreHostFlag)
  }

  /// Replaces the installed plugin Bot channel snapshots with `channels`.
  public mutating func load(botChannels channels: [BotChannelView]) {
    botChannels = channels
  }

  /// Replaces cached per-Bot pin records read from `bots.groups` or `bot.groupsChanged`.
  public mutating func load(botPins pins: [String: BotPin]) {
    botPins = pins
  }

  // MARK: - Optimistic pin mutations & rollback

  /// Optimistically updates a session's pin state and returns its previous values for rollback.
  @discardableResult
  public mutating func setSessionPin(
    _ id: String,
    pinnedAt: Double?,
    pinScope: PinScope?
  ) -> (pinnedAt: Double?, pinScope: PinScope?)? {
    guard var summary = summaries[id] else { return nil }
    let previous = (summary.pinnedAt, summary.pinScope)
    summary.pinnedAt = pinnedAt
    summary.pinScope = pinnedAt != nil ? pinScope : nil
    summaries[id] = summary
    touched([id])
    return previous
  }

  /// Restores a session's previous pin state after a refused optimistic pin, unless a newer pin changed it.
  public mutating func restoreSessionPin(
    _ id: String,
    previous: (pinnedAt: Double?, pinScope: PinScope?),
    ifTimestamp appliedAt: Double?
  ) {
    guard var summary = summaries[id], summary.pinnedAt == appliedAt else { return }
    summary.pinnedAt = previous.pinnedAt
    summary.pinScope = previous.pinScope
    summaries[id] = summary
    touched([id])
  }

  /// Optimistically updates a task's pin state and returns its previous values for rollback.
  @discardableResult
  public mutating func setTaskPin(
    _ id: String,
    pinnedAt: Double?,
    pinScope: PinScope?
  ) -> (pinnedAt: Double?, pinScope: PinScope?)? {
    guard var task = tasks[id] else { return nil }
    let previous = (task.pinnedAt, task.pinScope)
    task.pinnedAt = pinnedAt
    task.pinScope = pinnedAt != nil ? pinScope : nil
    tasks[id] = task
    return previous
  }

  /// Restores a task's previous pin state after a refused optimistic pin, unless a newer pin changed it.
  public mutating func restoreTaskPin(
    _ id: String,
    previous: (pinnedAt: Double?, pinScope: PinScope?),
    ifTimestamp appliedAt: Double?
  ) {
    guard var task = tasks[id], task.pinnedAt == appliedAt else { return }
    task.pinnedAt = previous.pinnedAt
    task.pinScope = previous.pinScope
    tasks[id] = task
  }

  /// Optimistically updates a task's archived state (clearing any pin when archiving) and returns its previous state.
  @discardableResult
  public mutating func setTaskArchived(_ id: String, archivedAt: Double?) -> TaskSummary? {
    guard var task = tasks[id] else { return nil }
    let previous = task
    task.archivedAt = archivedAt
    if archivedAt != nil {
      task.pinnedAt = nil
      task.pinScope = nil
    }
    tasks[id] = task
    return previous
  }

  /// Optimistically updates a project's (or No project's, when `path == nil`) pin state and returns previous values.
  @discardableResult
  public mutating func setProjectPin(
    _ path: String?,
    pinnedAt: Double?,
    pinScope: PinScope?
  ) -> (pinnedAt: Double?, pinScope: PinScope?)? {
    let normalizedScope: PinScope? = (pinnedAt != nil && pinScope == .sidebar) ? .sidebar : nil
    if let path {
      guard let index = projects.firstIndex(where: { $0.path == path }) else { return nil }
      let previous = (projects[index].pinnedAt, projects[index].pinScope)
      projects[index].pinnedAt = pinnedAt
      projects[index].pinScope = normalizedScope
      return previous
    } else {
      var current = noProject ?? NoProject()
      let previous = (current.pinnedAt, current.pinScope)
      current.pinnedAt = pinnedAt
      current.pinScope = normalizedScope
      noProject = current
      return previous
    }
  }

  /// Restores a project's (or No project's) previous pin state after a refused optimistic pin.
  public mutating func restoreProjectPin(
    _ path: String?,
    previous: (pinnedAt: Double?, pinScope: PinScope?),
    ifTimestamp appliedAt: Double?
  ) {
    if let path {
      guard let index = projects.firstIndex(where: { $0.path == path }),
        projects[index].pinnedAt == appliedAt
      else { return }
      projects[index].pinnedAt = previous.pinnedAt
      projects[index].pinScope = previous.pinScope
    } else {
      guard var current = noProject, current.pinnedAt == appliedAt else { return }
      current.pinnedAt = previous.pinnedAt
      current.pinScope = previous.pinScope
      noProject = current
    }
  }

  /// Optimistically updates a Bot's pin record and returns the previous record for rollback.
  @discardableResult
  public mutating func setBotPin(_ botId: String, pin: BotPin?) -> BotPin? {
    let previous = botPins[botId]
    botPins[botId] = pin
    return previous
  }

  /// Restores a Bot's previous pin record after a refused optimistic pin, unless a newer pin changed it.
  public mutating func restoreBotPin(_ botId: String, previous: BotPin?, ifTimestamp appliedAt: Double?) {
    guard botPins[botId]?.pinnedAt == appliedAt else { return }
    botPins[botId] = previous
  }

  /// Upserts a single updated plugin Bot channel snapshot in place.
  public mutating func upsert(botChannel channel: BotChannelView) {
    if let index = botChannels.firstIndex(where: { $0.channelKey == channel.channelKey }) {
      botChannels[index] = channel
    } else {
      botChannels.append(channel)
    }
  }

  /// 更新指定 Bot 的待确认记忆提议缓存。
  public mutating func load(botMemoryProposals proposals: [BotMemoryProposal], for botId: String) {
    botMemoryProposals[botId] = proposals
  }

  /// Inserts or replaces a single project entry in place without reordering existing items.
  /// The projects as the host just listed them, in its order.
  public mutating func load(projects: [Project]) {
    self.projects = projects
    known.insert(.projects)
  }

  public mutating func load(noProject: NoProject?) {
    self.noProject = noProject
  }

  /// Puts a project just before `before`, or last with nil, as the host's `projects.move` does,
  /// so the new order shows before the host lists it. Every project then has a place. False when
  /// either is not listed or they are the same.
  @discardableResult
  public mutating func moveProject(_ path: String, before: String?) -> Bool {
    guard path != before, let from = projects.firstIndex(where: { $0.path == path }) else { return false }
    var ordered = projects
    let moved = ordered.remove(at: from)
    let at: Int
    if let before {
      guard let index = ordered.firstIndex(where: { $0.path == before }) else { return false }
      at = index
    } else {
      at = ordered.count
    }
    ordered.insert(moved, at: at)
    for index in ordered.indices {
      ordered[index].order = Double(index)
      ordered[index].movable = true
    }
    projects = ordered
    return true
  }

  /// Optimistically updates the pinned project order so dragging pinned projects reflects
  /// immediately before `projects.setPinnedOrder` settles.
  @discardableResult
  public mutating func setPinnedProjectOrder(_ order: [String]) -> Bool {
    guard noProject?.pinnedProjectOrder != order else { return false }
    if var current = noProject {
      current.pinnedProjectOrder = order
      noProject = current
    } else {
      noProject = NoProject(pinnedProjectOrder: order)
    }
    return true
  }

  /// Restores `noProject.pinnedProjectOrder` after a refused `projects.setPinnedOrder`, without
  /// overwriting concurrent pin-scope or `sidebarPins` updates on `noProject`.
  public mutating func restorePinnedProjectOrder(_ previous: [String]?, ifOrder applied: [String]) {
    guard var current = noProject, current.pinnedProjectOrder == applied else { return }
    current.pinnedProjectOrder = previous
    noProject = current
  }

  /// Optimistically applies a per-project or No project session sort and custom order, returning
  /// the prior `(sort, order)` for rollback if the host rejects the write.
  @discardableResult
  public mutating func setSessionSort(
    _ sort: SessionSort?, order: [String]?, for group: SessionSortGroup
  ) -> (sort: SessionSort?, order: [String]?)? {
    switch group {
    case .project(let path):
      guard let index = projects.firstIndex(where: { $0.path == path }) else { return nil }
      let prior = (projects[index].sessionSort, projects[index].sessionOrder)
      projects[index].sessionSort = sort
      if let order { projects[index].sessionOrder = order }
      return prior
    case .noProject:
      let prior = (noProject?.sessionSort, noProject?.sessionOrder)
      var current = noProject ?? NoProject()
      current.sessionSort = sort
      if let order { current.sessionOrder = order }
      noProject = current
      return prior
    case .pinned:
      let prior = (noProject?.pinnedSessionSort, noProject?.pinnedSessionOrder)
      var current = noProject ?? NoProject()
      current.pinnedSessionSort = sort
      if let order { current.pinnedSessionOrder = order }
      noProject = current
      return prior
    }
  }

  /// Restores the prior session sort/order after a failed write if no newer state overwrote it.
  public mutating func restoreSessionSort(
    _ previousSort: SessionSort?, order previousOrder: [String]?, for group: SessionSortGroup,
    ifSort appliedSort: SessionSort?, ifOrder appliedOrder: [String]?
  ) {
    switch group {
    case .project(let path):
      guard let index = projects.firstIndex(where: { $0.path == path }),
        projects[index].sessionSort == appliedSort,
        appliedOrder == nil || projects[index].sessionOrder == appliedOrder
      else { return }
      projects[index].sessionSort = previousSort
      projects[index].sessionOrder = previousOrder
    case .noProject:
      guard var current = noProject,
        current.sessionSort == appliedSort,
        appliedOrder == nil || current.sessionOrder == appliedOrder
      else { return }
      current.sessionSort = previousSort
      current.sessionOrder = previousOrder
      noProject = current
    case .pinned:
      guard var current = noProject,
        current.pinnedSessionSort == appliedSort,
        appliedOrder == nil || current.pinnedSessionOrder == appliedOrder
      else { return }
      current.pinnedSessionSort = previousSort
      current.pinnedSessionOrder = previousOrder
      noProject = current
    }
  }

  public mutating func upsert(project: Project) {
    if let index = projects.firstIndex(where: { $0.path == project.path }) {
      projects[index] = project
    } else {
      projects.append(project)
    }
  }

  /// Sessions read apart from the list, such as a task's steps, which the list leaves out.
  public mutating func add(sessions: [SessionSummary]) {
    for session in sessions { summaries[session.id] = session }
    touched(Set(sessions.map(\.id)))
  }

  /// Lets go of the step sessions of the tasks `gone` names.
  private mutating func dropSteps(of gone: (String) -> Bool) {
    let kept = summaries.filter { $0.value.task.map { !gone($0.taskId) } ?? true }
    guard kept.count != summaries.count else { return }
    let dropped = Set(summaries.keys).subtracting(kept.keys)
    summaries = kept
    touched(dropped)
  }

  /// An event that changes one of the lists; the others are left to the screens that read them.
  public mutating func apply(_ event: HostEvent) {
    switch event {
    case .sessionSummary(let summary, let rev):
      if summary.prepared == nil { sinceAsked[.sessions]?.record(.session(summary.id), event) }
      if activeSessionsSyncEpoch != nil, summary.prepared == nil {
        bufferedSessionEvents.append(event)
      }
      applySessionSummaryEvent(summary, rev: rev)
    case .sessionRemoved(let id, let rev):
      sinceAsked[.sessions]?.record(.session(id), event)
      if activeSessionsSyncEpoch != nil {
        bufferedSessionEvents.append(event)
      }
      applySessionRemovedEvent(id, rev: rev)
    case .agentRemoved(let id):
      invalidateRegistration(id)
    case .agentStatus(let status):
      guard !removedRegistrations.contains(status.id) else { return }
      accountRevision += 1
      agentStatusRevisions[status.id] = accountRevision
      if let index = agents.firstIndex(where: { $0.id == status.id }) {
        agents[index] = status
      } else {
        agents.append(status)
      }
    case .agentOptions(let options):
      if let index = agentOptions.firstIndex(where: { $0.agentId == options.agentId }) {
        agentOptions[index] = options
      } else {
        agentOptions.append(options)
      }
    case .projectsChanged(let projects, let noProject):
      load(projects: projects)
      if let noProject { self.noProject = noProject }
    case .taskChanged(let task):
      sinceAsked[.tasks]?.record(.task(task.id), event)
      guard !isDeletingTask(task.id) else { return }
      if pendingTaskDeletes[task.id]?.holding == true {
        pendingTaskDeletes[task.id]?.task = task
      }
      tasks[task.id] = task
    case .taskRemoved(let id):
      sinceAsked[.tasks]?.record(.task(id), event)
      if pendingTaskDeletes[id]?.holding == true {
        pendingTaskDeletes[id]?.hostConfirmed = true
        return
      }
      tasks[id] = nil
      dropSteps { $0 == id }
    case .botChanged(let bot):
      sinceAsked[.bots]?.record(.bot(bot.id), event)
      show(botChatsOrder.pushed(bot))
    case .botRemoved(let id):
      sinceAsked[.bots]?.record(.bot(id), event)
      pendingBotUnreadClears.removeAll { $0.botId == id }
      bots[id] = nil
      botPins[id] = nil
      botChatsOrder.keepOnly(Set(bots.keys))
      botRequests = botRequests.filter { $0.value.botId != id }
      botMemoryProposals[id] = nil
      if personalBotId == id { personalBotId = nil }
    case .botRequest(let request):
      // Reject stale pushes before they can replace a newer answer in the list replay buffer.
      if let current = botRequests[request.id], request.updatedAt < current.updatedAt { return }
      sinceAsked[.bots]?.record(.botRequest(request.id), event)
      botRequests[request.id] = request
    case .botMemoryProposals(let botId, let proposals):
      botMemoryProposals[botId] = proposals
    case .botChannelsChanged(let channels):
      sinceAsked[.bots]?.record(.botChannels, event)
      botChannels = channels
    case .botPersonalChanged(let id, let mode):
      sinceAsked[.bots]?.record(.personalBot, event)
      personalBotId = id
      botRoutingMode = mode
    case .botOrderChanged(let order):
      sinceAsked[.bots]?.record(.botOrder, event)
      botOrder = order
    case .botGroupsChanged(let state):
      botPins = state.pins
    case .botTargetsChanged, .botHostOnline, .agentInboxChanged, .providersChanged, .agentProvidersChanged,
      .sessionPatches, .sshLeases, .other:
      break
    }
  }

  /// Shows a session archived before the host has closed it, clearing any pin and with the
  /// sub-sessions it leaves in the list on their own when `subSessions` is false; `archiveSettled`
  /// says how the host's went.
  public mutating func archiveNow(_ id: String, subSessions: Bool, at: Double) {
    let previousPin = (pinnedAt: summaries[id]?.pinnedAt, pinScope: summaries[id]?.pinScope)
    archiving[id] = (at, previousPin.pinnedAt, previousPin.pinScope)
    var ids: Set<String> = [id]
    defer { touched(ids) }
    if summaries[id]?.archivedAt == nil {
      summaries[id]?.archivedAt = at
      summaries[id]?.pinnedAt = nil
      summaries[id]?.pinScope = nil
    }
    guard !subSessions else { return }
    for kid in listedSubSessions(of: id) {
      guard let parentId = kid.parentId else { continue }
      leaving[kid.id] = (at, parentId, parentId)
      summaries[kid.id]?.parentId = nil
      ids.insert(kid.id)
    }
  }

  /// How the host's archive asked for `at` went; one that failed brings the session and its pin back.
  public mutating func archiveSettled(_ id: String, at: Double, archived: Bool) {
    guard let entry = archiving[id], entry.at == at else { return }
    archiving[id] = nil
    var ids: Set<String> = [id]
    defer { touched(ids) }
    if !archived && summaries[id]?.archivedAt == at {
      summaries[id]?.archivedAt = nil
      summaries[id]?.pinnedAt = entry.pinnedAt
      summaries[id]?.pinScope = entry.pinScope
    }
    for (kidId, left) in leaving where left.at == at {
      leaving[kidId] = nil
      // A host from before archiving alone archives the whole tree and keeps its sub-sessions
      // under the session.
      if !archived || left.reported != nil {
        summaries[kidId]?.parentId = left.parentId
        ids.insert(kidId)
      }
    }
  }

  private mutating func applySessionSummaryEvent(_ summary: SessionSummary, rev: Int?) {
    advanceSessionsRevision(rev)
    if let info = summary.prepared {
      guard !removedRegistrations.contains(summary.agentId) else { return }
      // One the host opened in place of the one held is newer; a late answer of an older one is not.
      let newer = prepared.map { $0.id == summary.id || ($0.prepared?.openedAt ?? 0) <= info.openedAt } ?? true
      if newer && summary.status == .ready { prepared = summary }
    } else {
      if prepared?.id == summary.id { prepared = nil }
      guard !isDeletingSession(summary.id) else { return }
      let shown = listed(summary)
      updateHoldingSnapshot(shown)
      countRequests(of: summary.id, now: shown)
      summaries[summary.id] = shown
      reconcilePendingBotUnreadForSummaries()
      touched([summary.id])
    }
  }

  private mutating func applySessionRemovedEvent(_ id: String, rev: Int?) {
    advanceSessionsRevision(rev)
    if prepared?.id == id { prepared = nil }
    if interceptHoldingRemoval(sessionId: id) { return }
    summaries[id] = nil
    touched([id])
  }

  /// A summary as the list shows it: one archived here stays archived, and a sub-session it leaves
  /// stays on its own, until the host answers.
  private mutating func listed(_ summary: SessionSummary) -> SessionSummary {
    var shown = summary
    if let entry = archiving[summary.id], shown.archivedAt == nil {
      shown.archivedAt = entry.at
      shown.pinnedAt = nil
      shown.pinScope = nil
    }
    if leaving[summary.id] != nil {
      leaving[summary.id]?.reported = summary.parentId
      shown.parentId = nil
    }
    var suppressingUnread = false
    for index in pendingBotUnreadClears.indices
    where pendingBotUnreadClears[index].chatSessionIds.contains(summary.id) {
      pendingBotUnreadClears[index].hostSessionAttentions[summary.id] = summary.attention
      suppressingUnread = true
    }
    if suppressingUnread, shown.attention == .unread {
      shown.attention = .none
    }
    return shown
  }

  /// The sub-sessions right under a session that the list shows, reached through its sub-agents.
  private func listedSubSessions(of id: String) -> [SessionSummary] {
    summaries.values.filter { $0.parentId == id }.flatMap { kid -> [SessionSummary] in
      if kid.origin == .subagent { return listedSubSessions(of: kid.id) }
      return kid.archivedAt == nil ? [kid] : []
    }
  }

  // MARK: - 乐观删除与粒子清扫暂留

  /// 在“灰飞烟灭”粒子清扫期间暂留会话树，不让主机提前推回的移除事件打断行高占位；
  /// 返回该会话及其全部后代会话的 id 集合。
  @discardableResult
  public mutating func holdDelete(_ id: String, at: Double) -> Set<String> {
    let ids = sessionTreeIds(of: id)
    var saved: [String: SessionSummary] = [:]
    for sessionId in ids {
      if let summary = summaries[sessionId] { saved[sessionId] = summary }
    }
    pendingDeletes[id] = PendingSessionDelete(at: at, holding: true, hostConfirmed: false, saved: saved)
    return ids
  }

  /// 清扫波结束时正式将暂留中的会话树从 `summaries` 中移出，让列表行平滑合拢。
  @discardableResult
  public mutating func commitDelete(_ id: String, at: Double) -> Set<String> {
    guard var pending = pendingDeletes[id], pending.at == at else { return [] }
    guard pending.holding else { return Set(pending.saved.keys) }
    pending.holding = false
    let removed = Set(pending.saved.keys).union([id])
    for sessionId in removed {
      summaries[sessionId] = nil
      if prepared?.id == sessionId { prepared = nil }
    }
    if pending.hostConfirmed {
      pendingDeletes[id] = nil
    } else {
      pendingDeletes[id] = pending
    }
    touched(removed)
    return removed
  }

  /// 立即乐观移除会话树（用于无粒子路径，如减弱动态效果或详情页直接删除）。
  @discardableResult
  public mutating func deleteNow(_ id: String, at: Double) -> Set<String> {
    _ = holdDelete(id, at: at)
    return commitDelete(id, at: at)
  }

  /// 主机返回会话删除结果；若失败则自动恢复被乐观移除的整棵会话树。
  public mutating func deleteSettled(_ id: String, at: Double, deleted: Bool) {
    guard let pending = pendingDeletes[id], pending.at == at else { return }
    if deleted {
      if pending.holding {
        pendingDeletes[id]?.hostConfirmed = true
      } else {
        pendingDeletes[id] = nil
      }
      return
    }
    pendingDeletes[id] = nil
    guard !pending.holding else { return }
    var restored: Set<String> = []
    for (sessionId, summary) in pending.saved where summaries[sessionId] == nil {
      summaries[sessionId] = summary
      restored.insert(sessionId)
    }
    if !restored.isEmpty { touched(restored) }
  }

  /// 在粒子清扫期间暂留工作流任务及其步骤会话。
  @discardableResult
  public mutating func holdDeleteTask(_ id: String, at: Double) -> Set<String> {
    guard let task = tasks[id] else { return [] }
    let steps = summaries.filter { $0.value.task?.taskId == id }
    pendingTaskDeletes[id] = PendingTaskDelete(at: at, holding: true, hostConfirmed: false, task: task, steps: steps)
    return Set(steps.keys)
  }

  /// 清扫波结束后从缓存移出工作流任务及其步骤会话。
  @discardableResult
  public mutating func commitDeleteTask(_ id: String, at: Double) -> Set<String> {
    guard var pending = pendingTaskDeletes[id], pending.at == at else { return [] }
    guard pending.holding else { return Set(pending.steps.keys) }
    pending.holding = false
    tasks[id] = nil
    let stepIds = Set(pending.steps.keys)
    dropSteps { $0 == id }
    if pending.hostConfirmed {
      pendingTaskDeletes[id] = nil
    } else {
      pendingTaskDeletes[id] = pending
    }
    return stepIds
  }

  /// 立即乐观移除工作流任务。
  @discardableResult
  public mutating func deleteTaskNow(_ id: String, at: Double) -> Set<String> {
    _ = holdDeleteTask(id, at: at)
    return commitDeleteTask(id, at: at)
  }

  /// 主机返回任务删除结果；若失败则恢复任务与其步骤会话，成功则返回随之删除的步骤会话 id。
  @discardableResult
  public mutating func deleteTaskSettled(_ id: String, at: Double, deleted: Bool) -> Set<String> {
    guard let pending = pendingTaskDeletes[id], pending.at == at else { return [] }
    if deleted {
      let stepIds = Set(pending.steps.keys)
      if pending.holding {
        pendingTaskDeletes[id]?.hostConfirmed = true
      } else {
        pendingTaskDeletes[id] = nil
      }
      return stepIds
    }
    pendingTaskDeletes[id] = nil
    guard !pending.holding else { return [] }
    if tasks[id] == nil { tasks[id] = pending.task }
    var restored: Set<String> = []
    for (stepId, summary) in pending.steps where summaries[stepId] == nil {
      summaries[stepId] = summary
      restored.insert(stepId)
    }
    if !restored.isEmpty { touched(restored) }
    return []
  }

  /// 收集根会话及其所有后代会话 id（带访问集合避免异常数据形成环）。
  private func sessionTreeIds(of rootId: String) -> Set<String> {
    var result: Set<String> = [rootId]
    var queue: [String] = [rootId]
    while !queue.isEmpty {
      let current = queue.removeFirst()
      for summary in summaries.values where summary.parentId == current {
        if result.insert(summary.id).inserted {
          queue.append(summary.id)
        }
      }
    }
    return result
  }

  private func isDeletingSession(_ id: String) -> Bool {
    pendingDeletes.values.contains { !$0.holding && ($0.saved[id] != nil) }
      || pendingTaskDeletes.values.contains { !$0.holding && ($0.steps[id] != nil) }
  }

  private func isDeletingTask(_ id: String) -> Bool {
    pendingTaskDeletes[id]?.holding == false
  }

  private mutating func updateHoldingSnapshot(_ summary: SessionSummary) {
    for (rootId, pending) in pendingDeletes where pending.holding && pending.saved[summary.id] != nil {
      pendingDeletes[rootId]?.saved[summary.id] = summary
    }
  }

  /// 拦截正在粒子清扫占位期间提前到达的移除通知，防止下方行过早顶入未扫完的像素区域。
  private mutating func interceptHoldingRemoval(sessionId: String) -> Bool {
    var intercepted = false
    for (rootId, pending) in pendingDeletes
    where pending.holding && (rootId == sessionId || pending.saved[sessionId] != nil) {
      intercepted = true
      if rootId == sessionId {
        pendingDeletes[rootId]?.hostConfirmed = true
      }
    }
    for (taskId, pending) in pendingTaskDeletes where pending.holding && pending.steps[sessionId] != nil {
      intercepted = true
      _ = taskId
    }
    return intercepted
  }

  private mutating func reapplyHoldingSessions(into next: inout [String: SessionSummary]) {
    for (rootId, pending) in pendingDeletes where pending.holding {
      if next[rootId] == nil {
        pendingDeletes[rootId]?.hostConfirmed = true
      }
      for (sessionId, saved) in pending.saved {
        if let fresh = next[sessionId] {
          pendingDeletes[rootId]?.saved[sessionId] = fresh
        } else {
          next[sessionId] = saved
        }
      }
    }
    for (taskId, pending) in pendingTaskDeletes where pending.holding {
      for (stepId, saved) in pending.steps where next[stepId] == nil {
        next[stepId] = saved
        _ = taskId
      }
    }
  }

  private mutating func reapplyHoldingTasks(into next: inout [String: TaskSummary]) {
    for (taskId, pending) in pendingTaskDeletes where pending.holding {
      if let fresh = next[taskId] {
        pendingTaskDeletes[taskId]?.task = fresh
      } else {
        pendingTaskDeletes[taskId]?.hostConfirmed = true
        next[taskId] = pending.task
      }
    }
  }

  /// An agent by the name the host gives it, or "the agent" when the host lists none by its id.
  public func agentName(_ agentId: String?) -> String {
    agents.first { $0.id == agentId }?.name ?? t("the agent")
  }

  /// The host ended the connection for `reason`; one that forgets this device leaves nothing.
  public mutating func closed(_ reason: ClosingReason) {
    guard reason.forgetsDevice else { return }
    let revision = summaryRevision
    var rounds = requestRounds
    rounds.next()
    self = HostCache()
    summaryRevision = revision
    requestRounds = rounds
    touched(nil)
  }
}

extension BotView {
  /// The Bot with one of its chats archived or restored, as its host is about to have it.
  fileprivate func withChat(_ chatId: String, archived: Bool) -> BotView {
    guard var chats, let index = chats.firstIndex(where: { $0.id == chatId }) else { return self }
    var next = self
    let target = chats[index]
    if archived {
      if target.sessionId == nil {
        chats.remove(at: index)
      } else {
        chats[index].archived = true
      }
      next.chats = chats
      if defaultChatId == chatId || (target.sessionId != nil && mainSessionId == target.sessionId) {
        let nextDefault = chats.filter(\.isDefaultCandidate).max(by: { $0.updatedAt < $1.updatedAt })
        next.defaultChatId = nextDefault?.id
        next.mainSessionId = nextDefault?.sessionId
      }
    } else {
      chats[index].archived = false
      next.chats = chats
      if defaultChatId == nil && chats[index].isDefaultCandidate {
        next.defaultChatId = chatId
        next.mainSessionId = chats[index].sessionId
      }
    }
    return next
  }
}
