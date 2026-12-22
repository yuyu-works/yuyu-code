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
  /// 按 Bot ID 索引的外部会话待确认记忆提议列表。
  public private(set) var botMemoryProposals: [String: [BotMemoryProposal]] = [:]
  /// This connection's prepared session, which the host sends to this device alone.
  public private(set) var prepared: SessionSummary?
  /// The lists have been read at least once, from the host or from what this device saved of it.
  public private(set) var loaded = false
  /// Host session-list delta revision cursor, updated from `session-list-delta` responses and live events once synced.
  public private(set) var sessionsRevision: Int?
  /// True until a live `sessions.list` sync completes after startup, disconnect, or global resync.
  public private(set) var needsSessionsBaselineSync = true
  /// Monotonic counter invalidating superseded or interrupted `sessions.list` syncs.
  private var sessionsSyncEpoch = 0
  /// Active in-flight `sessions.list` sync epoch currently buffering concurrent session events.
  private var activeSessionsSyncEpoch: Int?
  /// Live `session.summary` / `session.removed` events received while a `sessions.list` sync is in flight.
  private var bufferedSessionEvents: [HostEvent] = []
  /// Sessions archived here that the host has not answered for yet, with when.
  private var archiving: [String: Double] = [:]
  /// Sub-sessions an archive here leaves in the list, by that archive's time, with their parent and
  /// the parent the host last reported for them.
  private var leaving: [String: (at: Double, parentId: String, reported: String?)] = [:]
  /// 正在执行“灰飞烟灭”占位或等待主机确认删除的会话树事务，按根会话 id 索引。
  private var pendingDeletes: [String: PendingSessionDelete] = [:]
  /// 正在执行“灰飞烟灭”占位或等待主机确认删除的工作流任务事务，按任务 id 索引。
  private var pendingTaskDeletes: [String: PendingTaskDelete] = [:]
  /// Monotonic counter advanced on local Bot chat mutations so older in-flight `bots.list` or
  /// `bots.get` responses cannot erase a newly created empty Bot chat.
  public private(set) var botMutationEpoch = 0
  /// Recently created empty Bot chats held against stale `bot.changed` events or older
  /// `bots.list` / `bots.get` snapshots that predate the `bots.newChat` response.
  private var pendingCreatedBotChats: [String: [String: PendingCreatedBotChat]] = [:]

  private struct PendingCreatedBotChat: Sendable {
    var chat: BotChat
    var freshness: Double
    var epoch: Int
  }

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

  /// The lists as the host just read them out.
  public mutating func load(
    sessions: [SessionSummary], projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]
  ) {
    replaceSessions(sessions, clearPrepared: true)
    sessionsRevision = nil
    needsSessionsBaselineSync = false
    self.projects = projects
    self.agents = agents
    self.agentOptions = agentOptions
    loaded = true
  }

  /// 应用主机返回的 `SessionListDelta`（支持 `full == true` 全量基线替换与 `full == false` 增量 upsert/删除），
  /// 并一并更新其余列表与 `sessionsRevision`。
  public mutating func load(
    sessions delta: SessionListDelta, projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]
  ) {
    apply(delta: delta, clearPreparedOnFull: true)
    self.projects = projects
    self.agents = agents
    self.agentOptions = agentOptions
    prepared = nil
    loaded = true
  }

  /// Updates the non-session base lists alongside a finished `sessions.list` sync.
  public mutating func loadMetadata(projects: [Project], agents: [AgentStatus], agentOptions: [AgentOptions]) {
    self.projects = projects
    self.agents = agents
    self.agentOptions = agentOptions
    loaded = true
  }

  /// Marks the cached session list as needing a sync before live events may advance `sessionsRevision`.
  public mutating func markSessionsNeedSync(resetRevision: Bool = false) {
    sessionsSyncEpoch += 1
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
    needsSessionsBaselineSync = true
    if resetRevision { sessionsRevision = nil }
  }

  /// Starts a `sessions.list` sync, returning the `since` cursor and buffering concurrent list events.
  public mutating func beginSessionsSync(supportsDelta: Bool, forceFull: Bool = false) -> SessionsSyncToken {
    sessionsSyncEpoch += 1
    let epoch = sessionsSyncEpoch
    activeSessionsSyncEpoch = epoch
    bufferedSessionEvents.removeAll()
    let since: Int? = supportsDelta ? (forceFull || !loaded ? 0 : (sessionsRevision ?? 0)) : nil
    return SessionsSyncToken(epoch: epoch, since: since)
  }

  /// Clears buffered concurrent events if an in-flight `sessions.list` sync fails or is cancelled.
  public mutating func cancelSessionsSync(_ token: SessionsSyncToken) {
    guard activeSessionsSyncEpoch == token.epoch else { return }
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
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
    let buffered = bufferedSessionEvents
    activeSessionsSyncEpoch = nil
    bufferedSessionEvents.removeAll()
    if let delta = sync.delta {
      apply(delta: delta, clearPreparedOnFull: clearPrepared)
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
      replaceSessions(sync.sessions, clearPrepared: clearPrepared)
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
    loaded = true
    return true
  }

  private mutating func replaceSessions(_ sessions: [SessionSummary], clearPrepared: Bool) {
    // The host lists no step session, so a reload keeps the ones known, which their task's page
    // and its row read; they go with their task.
    let steps = summaries.filter { $0.value.origin == .task && !isDeletingSession($0.key) }
    let shown = sessions.compactMap { item -> SessionSummary? in
      guard !isDeletingSession(item.id) else { return nil }
      return listed(item)
    }
    var next = Dictionary(uniqueKeysWithValues: shown.map { ($0.id, $0) }).merging(steps) { listed, _ in listed }
    reapplyHoldingSessions(into: &next)
    summaries = next
    touched(nil)
    if clearPrepared { prepared = nil }
  }

  /// 仅应用一条 `SessionListDelta` 会话列表增量或全量响应。
  public mutating func apply(delta: SessionListDelta) {
    apply(delta: delta, clearPreparedOnFull: false)
  }

  private mutating func apply(delta: SessionListDelta, clearPreparedOnFull: Bool) {
    if delta.full {
      // 全量替换时保留步骤会话（origin == .task），并直接采用主机新基线修订号（兼容主机重启后修订号重置）
      replaceSessions(delta.changed, clearPrepared: clearPreparedOnFull)
      sessionsRevision = delta.revision
    } else {
      var changedIds: Set<String> = []
      for item in delta.changed {
        if prepared?.id == item.id { prepared = nil }
        guard !isDeletingSession(item.id) else { continue }
        let shown = listed(item)
        updateHoldingSnapshot(shown)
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
      if !changedIds.isEmpty { touched(changedIds) }
      sessionsRevision = max(sessionsRevision ?? 0, delta.revision)
    }
    needsSessionsBaselineSync = false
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
    guard !needsSessionsBaselineSync, let rev, rev > (sessionsRevision ?? 0) else { return }
    sessionsRevision = rev
  }

  /// The tasks as the host just listed them, read apart from the other lists since an older host
  /// has none.
  public mutating func load(tasks: [TaskSummary]) {
    var next = Dictionary(
      tasks.filter { !isDeletingTask($0.id) }.map { ($0.id, $0) },
      uniquingKeysWith: { _, last in last }
    )
    reapplyHoldingTasks(into: &next)
    self.tasks = next
    let live = Set(self.tasks.keys)
    dropSteps { !live.contains($0) }
  }

  /// Bots, requests, and installed plugin Bot channels read from `bots.list`.
  /// Pass `startedAtEpoch` captured before issuing `bots.list` so an older in-flight reload
  /// cannot drop a newly created empty Bot chat.
  public mutating func load(bots list: BotList, startedAtEpoch: Int? = nil) {
    var nextBots: [String: BotView] = [:]
    for bot in list.bots {
      nextBots[bot.id] = reconcileIncomingBot(bot, startedAtEpoch: startedAtEpoch)
    }
    bots = nextBots
    pendingCreatedBotChats = pendingCreatedBotChats.filter { nextBots[$0.key] != nil }
    botRequests = Dictionary(list.requests.map { ($0.id, $0) }) { _, last in last }
    botChannels = list.channels
    personalBotId = list.personalBotId
    botRoutingMode = list.routingMode ?? .auto
    botOrder = list.order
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

  /// Records the Bot snapshot returned by `bots.newChat`, ensuring the newly created chat slot
  /// is present and protected against older in-flight `bot.changed`, `bots.list`, or `bots.get`
  /// snapshots.
  public mutating func applyNewBotChat(_ result: BotNewChatResult) {
    botMutationEpoch += 1
    let epoch = botMutationEpoch
    var normalizedBot = result.bot
    let createdChat =
      normalizedBot.chat(id: result.chatId)
      ?? BotChat(
        id: result.chatId,
        kind: .user,
        sessionId: nil,
        title: "",
        archived: false,
        createdAt: normalizedBot.updatedAt,
        updatedAt: normalizedBot.updatedAt
      )
    if !(normalizedBot.chats ?? []).contains(where: { $0.id == result.chatId }) {
      var nextChats = normalizedBot.chats ?? []
      nextChats.append(createdChat)
      normalizedBot.chats = nextChats
    }
    var retained: [String: PendingCreatedBotChat] = [:]
    if let existingPending = pendingCreatedBotChats[normalizedBot.id] {
      for (chatId, pending) in existingPending {
        if let live = (normalizedBot.chats ?? []).first(where: { $0.id == chatId }),
          live.sessionId == nil, !live.archived
        {
          retained[chatId] = PendingCreatedBotChat(
            chat: live,
            freshness: max(pending.freshness, Self.botChatFreshness(normalizedBot)),
            epoch: pending.epoch
          )
        }
      }
    }
    if createdChat.sessionId == nil && !createdChat.archived {
      retained[result.chatId] = PendingCreatedBotChat(
        chat: createdChat,
        freshness: max(Self.botChatFreshness(normalizedBot), createdChat.updatedAt),
        epoch: epoch
      )
    }
    pendingCreatedBotChats[normalizedBot.id] = retained.isEmpty ? nil : retained
    bots[normalizedBot.id] = normalizedBot
  }

  /// Applies an authoritative local Bot mutation response (such as send, archive, delete, restore,
  /// or rename) and advances `botMutationEpoch`.
  public mutating func applyBotMutation(_ bot: BotView) {
    botMutationEpoch += 1
    let epoch = botMutationEpoch
    if let existingPending = pendingCreatedBotChats[bot.id] {
      let freshness = Self.botChatFreshness(bot)
      var retained: [String: PendingCreatedBotChat] = [:]
      for (chatId, pending) in existingPending {
        if let live = (bot.chats ?? []).first(where: { $0.id == chatId }),
          live.sessionId == nil, !live.archived
        {
          retained[chatId] = PendingCreatedBotChat(
            chat: live,
            freshness: max(pending.freshness, freshness),
            epoch: epoch
          )
        }
      }
      pendingCreatedBotChats[bot.id] = retained.isEmpty ? nil : retained
    }
    bots[bot.id] = bot
  }

  /// Applies a single Bot snapshot fetched via `bots.get`, reconciling against any newly created
  /// empty chats if `startedAtEpoch` predates the local mutation.
  public mutating func applyBotSnapshot(_ bot: BotView, startedAtEpoch: Int? = nil) {
    bots[bot.id] = reconcileIncomingBot(bot, startedAtEpoch: startedAtEpoch)
  }

  private static func botChatFreshness(_ bot: BotView) -> Double {
    max(bot.updatedAt, bot.chats?.map(\.updatedAt).max() ?? 0)
  }

  private mutating func reconcileIncomingBot(_ incoming: BotView, startedAtEpoch: Int?) -> BotView {
    guard let pendingByChat = pendingCreatedBotChats[incoming.id], !pendingByChat.isEmpty else {
      return incoming
    }
    var merged = incoming
    let incomingFreshness = Self.botChatFreshness(incoming)
    var remaining: [String: PendingCreatedBotChat] = [:]

    for (chatId, pending) in pendingByChat {
      if let existing = (merged.chats ?? []).first(where: { $0.id == chatId }) {
        if existing.sessionId == nil && !existing.archived {
          var updated = pending
          updated.chat = existing
          updated.freshness = max(pending.freshness, incomingFreshness)
          remaining[chatId] = updated
        }
        continue
      }

      let isOlderRequest = startedAtEpoch.map { $0 < pending.epoch } ?? false
      let isAuthoritativeFreshRead = startedAtEpoch.map { $0 >= pending.epoch } ?? false
      let isStaleTimestamp = incomingFreshness <= pending.freshness

      if isOlderRequest || (!isAuthoritativeFreshRead && isStaleTimestamp) {
        var nextChats = merged.chats ?? []
        nextChats.append(pending.chat)
        merged.chats = nextChats
        remaining[chatId] = pending
      }
    }

    pendingCreatedBotChats[incoming.id] = remaining.isEmpty ? nil : remaining
    return merged
  }

  /// 本地乐观清除指定 Bot 的未读标记（在 `bots.show` 回推到达前先消除红/蓝点延迟）。
  /// 仅当该 Bot 当前确实处于未读态时执行更新并返回 `true`。
  @discardableResult
  public mutating func clearBotUnread(_ botId: String) -> Bool {
    guard var bot = bots[botId], bot.unread else { return false }
    bot.unread = false
    bots[botId] = bot
    return true
  }

  /// Replaces the installed plugin Bot channel snapshots with `channels`.
  public mutating func load(botChannels channels: [BotChannelView]) {
    botChannels = channels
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

  public mutating func upsert(project: Project) {
    if let index = projects.firstIndex(where: { $0.path == project.path }) {
      projects[index] = project
    } else {
      projects.append(project)
    }
    loaded = true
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
      if activeSessionsSyncEpoch != nil, summary.prepared == nil {
        bufferedSessionEvents.append(event)
      }
      applySessionSummaryEvent(summary, rev: rev)
    case .sessionRemoved(let id, let rev):
      if activeSessionsSyncEpoch != nil {
        bufferedSessionEvents.append(event)
      }
      applySessionRemovedEvent(id, rev: rev)
    case .agentStatus(let status):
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
      self.projects = projects
      if let noProject { self.noProject = noProject }
    case .taskChanged(let task):
      guard !isDeletingTask(task.id) else { return }
      if pendingTaskDeletes[task.id]?.holding == true {
        pendingTaskDeletes[task.id]?.task = task
      }
      tasks[task.id] = task
    case .taskRemoved(let id):
      if pendingTaskDeletes[id]?.holding == true {
        pendingTaskDeletes[id]?.hostConfirmed = true
        return
      }
      tasks[id] = nil
      dropSteps { $0 == id }
    case .botChanged(let bot):
      bots[bot.id] = reconcileIncomingBot(bot, startedAtEpoch: nil)
    case .botRemoved(let id):
      bots[id] = nil
      pendingCreatedBotChats[id] = nil
      botRequests = botRequests.filter { $0.value.botId != id }
      botMemoryProposals[id] = nil
      if personalBotId == id { personalBotId = nil }
    case .botRequest(let request):
      botRequests[request.id] = request
    case .botMemoryProposals(let botId, let proposals):
      botMemoryProposals[botId] = proposals
    case .botChannelsChanged(let channels):
      botChannels = channels
    case .botPersonalChanged(let id, let mode):
      personalBotId = id
      botRoutingMode = mode
    case .botOrderChanged(let order):
      botOrder = order
    case .botTargetsChanged, .botHostOnline, .agentInboxChanged, .providersChanged, .agentProvidersChanged,
      .sessionPatches, .sshLeases, .other:
      break
    }
  }

  /// Shows a session archived before the host has closed it, with the sub-sessions it leaves in the
  /// list on their own when `subSessions` is false; `archiveSettled` says how the host's went.
  public mutating func archiveNow(_ id: String, subSessions: Bool, at: Double) {
    archiving[id] = at
    var ids: Set<String> = [id]
    defer { touched(ids) }
    if summaries[id]?.archivedAt == nil { summaries[id]?.archivedAt = at }
    guard !subSessions else { return }
    for kid in listedSubSessions(of: id) {
      guard let parentId = kid.parentId else { continue }
      leaving[kid.id] = (at, parentId, parentId)
      summaries[kid.id]?.parentId = nil
      ids.insert(kid.id)
    }
  }

  /// How the host's archive asked for `at` went; one that failed brings the session back.
  public mutating func archiveSettled(_ id: String, at: Double, archived: Bool) {
    guard archiving[id] == at else { return }
    archiving[id] = nil
    var ids: Set<String> = [id]
    defer { touched(ids) }
    if !archived && summaries[id]?.archivedAt == at { summaries[id]?.archivedAt = nil }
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
      // One the host opened in place of the one held is newer; a late answer of an older one is not.
      let newer = prepared.map { $0.id == summary.id || ($0.prepared?.openedAt ?? 0) <= info.openedAt } ?? true
      if newer && summary.status == .ready { prepared = summary }
    } else {
      if prepared?.id == summary.id { prepared = nil }
      guard !isDeletingSession(summary.id) else { return }
      let shown = listed(summary)
      updateHoldingSnapshot(shown)
      summaries[summary.id] = shown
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
    if let at = archiving[summary.id], shown.archivedAt == nil { shown.archivedAt = at }
    if leaving[summary.id] != nil {
      leaving[summary.id]?.reported = summary.parentId
      shown.parentId = nil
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

  /// 主机返回任务删除结果；若失败则恢复任务与其步骤会话。
  public mutating func deleteTaskSettled(_ id: String, at: Double, deleted: Bool) {
    guard let pending = pendingTaskDeletes[id], pending.at == at else { return }
    if deleted {
      if pending.holding {
        pendingTaskDeletes[id]?.hostConfirmed = true
      } else {
        pendingTaskDeletes[id] = nil
      }
      return
    }
    pendingTaskDeletes[id] = nil
    guard !pending.holding else { return }
    if tasks[id] == nil { tasks[id] = pending.task }
    var restored: Set<String> = []
    for (stepId, summary) in pending.steps where summaries[stepId] == nil {
      summaries[stepId] = summary
      restored.insert(stepId)
    }
    if !restored.isEmpty { touched(restored) }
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
    self = HostCache()
    summaryRevision = revision
    touched(nil)
  }
}
