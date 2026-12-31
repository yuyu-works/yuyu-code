import Foundation
import YuyuKit
import Observation
import SwiftUI
import UIKit

/// Navigation payload pushed when tapping an item in Overview.
enum OverviewDetailRoute: Hashable {
  case workflow(hostId: String, taskId: String)
  case session(hostId: String, sessionId: String)
  case routine(hostId: String, routineId: String)

  var hostId: String {
    switch self {
    case .workflow(let hostId, _), .session(let hostId, _), .routine(let hostId, _): hostId
    }
  }
}

/// One group for Overview's Away count and Inbox badge. Review can step through its requests.
struct OverviewWaitingEntry: Identifiable {
  enum Kind {
    /// One or more blocking requests (permissions, questions, plans, workflow review, routine run)
    /// belonging to the same canonical session, workflow task, or routine.
    case need([NeedItem])
    /// An unmuted Inbox hand-off waiting for user action, not already represented by a blocking need.
    case handOff(InboxSenderThread)
  }

  let key: OverviewWaitingKey
  let id: String
  let title: String
  let updatedAt: Double
  let kind: Kind

  /// Keep the selected request in view when another request for the same work disappears.
  var reviewPages: [OverviewWaitingEntry] {
    guard case .need(let items) = kind else { return [self] }
    return items.map { item in
      OverviewWaitingEntry(
        key: key, id: "need:\(item.id)", title: title, updatedAt: item.askedAt, kind: .need([item]))
    }
  }

  var primaryNeed: NeedItem? {
    if case .need(let items) = kind { items.first } else { nil }
  }

  var handOffThread: InboxSenderThread? {
    if case .handOff(let thread) = kind { thread } else { nil }
  }
}

/// One unified item displayed in Overview's project-grouped list across all paired computers.
struct OverviewWorkItem: Identifiable {
  enum Payload {
    case workflow(TaskSummary)
    case session(SessionSummary, bot: BotView?, botName: String?, subSessions: [SessionSummary])
    case routine(Routine)
    case inboxHandOff(InboxSenderThread)
  }

  let id: String
  let host: HostModel
  let projectPath: String?
  let projectName: String
  let kind: OverviewKind
  let bucket: OverviewBucket
  let title: String
  let activityLine: String
  let updatedAt: Double
  let unread: Bool
  let payload: Payload

  var task: TaskSummary? {
    if case .workflow(let task) = payload { task } else { nil }
  }

  var session: SessionSummary? {
    if case .session(let summary, _, _, _) = payload { summary } else { nil }
  }

  var routine: Routine? {
    if case .routine(let routine) = payload { routine } else { nil }
  }

  var inboxHandOff: InboxSenderThread? {
    if case .inboxHandOff(let thread) = payload { thread } else { nil }
  }

  var bot: BotView? {
    if case .session(_, let bot, _, _) = payload { bot } else { nil }
  }

  var botName: String? {
    if case .session(_, _, let name, _) = payload { name } else { nil }
  }

  var subSessions: [SessionSummary] {
    if case .session(_, _, _, let subs) = payload { subs } else { [] }
  }

  var canDelete: Bool { inboxHandOff == nil && task?.status != .running }
  var canCreateSubSession: Bool { session.map { !$0.isBotWork } ?? false }
  var canRename: Bool { task != nil || canCreateSubSession }
  var canPin: Bool { canRename && session?.parentId == nil }

  /// True when the item can be stopped from Overview (running or waiting session/workflow, or active routine run).
  var canStop: Bool {
    switch payload {
    case .workflow(let task):
      return task.status == .running
    case .session(let summary, _, _, _):
      // A hand-off or a waiting child alone does not make this session stoppable.
      return summary.working || summary.waits
    case .routine(let routine):
      return routine.activeRun?.status == .running || routine.activeRun?.status == .starting
    case .inboxHandOff:
      return false
    }
  }

  /// True when a workflow was stopped/cancelled — stopped workflows cannot be resumed.
  var isStoppedWorkflow: Bool {
    if case .workflow(let task) = payload {
      return task.status == .cancelled
    }
    return false
  }

  /// True when a disconnected/interrupted session can be resumed with one tap (never workflows).
  var canResume: Bool {
    guard case .session(let summary, _, _, _) = payload, summary.acceptsOverviewReply else { return false }
    if summary.interrupted != nil { return true }
    if bucket == .stopped && summary.lastTurn?.reason == .cancelled { return true }
    return false
  }

  /// True when the item can be archived (not running, and not a routine or inbox hand-off).
  var canArchive: Bool {
    switch payload {
    case .workflow(let task):
      return task.status != .running
    case .session(let summary, _, _, _):
      return summary.parentId == nil && !canStop && bucket != .waiting && bucket != .running
    case .routine, .inboxHandOff:
      return false
    }
  }

  /// Step progress for planned sessions (`4/6`).
  var stepProgress: (current: Int, total: Int)? {
    guard case .session(let summary, _, _, _) = payload, let plan = summary.plan, plan.total > 0 else { return nil }
    let current = min(
      plan.total, max(plan.done + (plan.done < plan.total ? 1 : 0), (plan.current?.index ?? plan.done) + 1))
    return (current, plan.total)
  }

  var detailRoute: OverviewDetailRoute? {
    switch payload {
    case .workflow(let task): .workflow(hostId: host.id, taskId: task.id)
    case .session(let summary, _, _, _): .session(hostId: host.id, sessionId: summary.id)
    case .routine(let routine): .routine(hostId: host.id, routineId: routine.id)
    case .inboxHandOff: nil
    }
  }
}

/// One project section in Overview (all computers merged under matching project names or "No project").
struct OverviewProjectGroup: Identifiable {
  let id: String
  let name: String
  let isNoProject: Bool
  let items: [OverviewWorkItem]

  var waitingCount: Int { items.count { $0.bucket == .waiting } }
  var runningCount: Int { items.count { $0.bucket == .running } }
  var hasWaiting: Bool { waitingCount > 0 }
}

@MainActor
final class OverviewWorkflowStop {
  let host: HostModel
  let task: TaskSummary
  let prompt: WorkflowStopPrompt
  private let generation: Int
  private let lockGeneration: Int
  private let view: TaskView?

  init(host: HostModel, task: TaskSummary, view: TaskView? = nil, app: AppModel) {
    self.host = host
    self.task = task
    self.view = view
    generation = host.welcomeGeneration
    lockGeneration = app.lock.lockGeneration
    prompt = view.map { WorkflowStopPrompt(view: $0) } ?? WorkflowStopPrompt(summary: task)
  }

  func isCurrent(in app: AppModel) -> Bool {
    app.host(host.id) === host && host.state.isConnected && !host.wasRemoved
      && generation == host.welcomeGeneration && !app.lock.locked && !app.lock.unlocking
      && lockGeneration == app.lock.lockGeneration && host.tasks[task.id]?.matchesWorkflowStop(task) == true
  }

  func matches(_ current: TaskView) -> Bool {
    guard current.summary.matchesWorkflowStop(task) else { return false }
    guard let view else { return true }
    return current.workflowHash == view.workflowHash && current.rounds.map(\.id) == view.rounds.map(\.id)
      && current.waiting == view.waiting
  }
}

struct OverviewBatchStop {
  let items: [OverviewWorkItem]
  let workflows: [String: OverviewWorkflowStop]

  @MainActor func isCurrent(in app: AppModel) -> Bool {
    workflows.values.allSatisfy { $0.isCurrent(in: app) }
  }
}

/// Central reactive state & host-action coordinator for the Overview / Inbox tab.
@Observable
@MainActor
final class OverviewStore {
  /// Remembered active side (`Overview` vs `Inbox`), defaulting to `.overview` on first open.
  var side: OverviewSide =
    UserDefaults.standard.string(forKey: "overviewSide").flatMap(OverviewSide.init(rawValue:)) ?? .overview
  {
    didSet {
      UserDefaults.standard.set(side.rawValue, forKey: "overviewSide")
      if side == .inbox && editing {
        exitEditMode()
      }
    }
  }

  /// Active kind filter chip in Overview.
  var kind: OverviewKind = .all

  /// System-style Edit Mode active in Overview.
  var editing = false
  var selectedIds: Set<String> = []
  var foldedGroups: Set<String> = []
  var expandedSubSessionParents: Set<String> = []

  /// Local away-return tracker for the "While you were away" summary card (no extra permissions).
  var awayTracker: OverviewAwayTracker { shared.awayTracker }

  /// Pending confirmation state for stopping a single workflow or batch of items.
  var pendingStopWorkflow: OverviewWorkflowStop?
  var pendingBatchStop: OverviewBatchStop?
  var batchBusy = false
  var batchFailure: OverviewBatchSummary?

  /// Presents the unified step-by-step waiting review drawer opened by "Review" on the Away card.
  var reviewQueueSheet = false

  /// Selection and navigation belong to the window. The Undo timer, drafts and host actions
  /// must stay unique across windows, including after the initiating window closes.
  @MainActor
  @Observable
  fileprivate final class Shared {
    var awayTracker = OverviewAwayTracker(
      dismissedBatchKey: UserDefaults.standard.string(forKey: "overviewAwayDismissedBatch"))
    var failures: [DeferredWorkflowAnswerCoordinator.SendFailure] = []
    var pending: [String: DeferredWorkflowAnswerCoordinator.PendingEntry] = [:]
    @ObservationIgnored let answers = DeferredWorkflowAnswerCoordinator()
    @ObservationIgnored var dismissToast: [String: () -> Void] = [:]
    @ObservationIgnored var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    @ObservationIgnored var actions: Set<String> = []

    init() {
      answers.onChange = { [weak self] in
        guard let self else { return }
        pending = answers.pending
      }
      answers.onToastDismiss = { [weak self] key in
        self?.dismissToast.removeValue(forKey: key)?()
      }
      answers.onForegroundFailure = { [weak self] failure in self?.enqueue(failure) }
    }

    func enqueue(_ failure: DeferredWorkflowAnswerCoordinator.SendFailure) {
      failures.removeAll { $0.id == failure.id }
      failures.append(failure)
    }
  }

  private let shared: Shared
  private var deferredAnswers: DeferredWorkflowAnswerCoordinator { shared.answers }
  var sendFailureAlert: [DeferredWorkflowAnswerCoordinator.SendFailure] { shared.failures }
  var pendingWorkflowAnswers: [String: DeferredWorkflowAnswerCoordinator.PendingEntry] { shared.pending }

  init(sharing root: OverviewStore? = nil) {
    shared = root?.shared ?? Shared()
  }

  // MARK: - Lifecycle (While you were away & Background Flush)

  func handleForegroundChange(
    _ foreground: Bool,
    in app: AppModel? = nil,
    nowMs: Double = Date.now.timeIntervalSince1970 * 1000
  ) {
    deferredAnswers.isForeground = foreground
    if foreground {
      shared.awayTracker.didBecomeActive(at: nowMs)
      endFlushBackgroundTask()
      let failures = deferredAnswers.consumeDeferredFailures()
      if !failures.isEmpty {
        for failure in failures { shared.enqueue(failure) }
        if let app {
          for hostId in Set(failures.map(\.hostId)) {
            app.host(hostId)?.requestsMayDiffer()
          }
        }
      }
    } else {
      shared.awayTracker.didLeaveForeground(at: nowMs)
      flushOnBackgroundIfNeeded()
    }
  }

  /// Flushes all waiting/in-flight workflow answers belonging to `hostId` (or all hosts if nil).
  func flushPendingAnswers(hostId: String? = nil) async {
    if let hostId {
      await deferredAnswers.flush(hostId: hostId)
    } else {
      await deferredAnswers.flushAll()
    }
  }

  /// Returns true when any deferred workflow answer is currently waiting or sending for `hostId`.
  func hasPendingAnswers(for hostId: String) -> Bool {
    pendingWorkflowAnswers.values.contains { $0.hostId == hostId }
  }

  /// Losing the connection invalidates an authorized but unsent answer. A fast reconnect
  /// must not turn that into permission to send to a new connection.
  func handleHostDisconnected(hostId: String) {
    guard hasPendingAnswers(for: hostId) else { return }
    deferredAnswers.invalidate(hostId: hostId, reason: String(localized: "Computer is offline"))
  }

  /// Pairing or login ended. No later user should see this account's pending titles or replies.
  func discardPendingAnswers(hostId: String? = nil) {
    deferredAnswers.discard(hostId: hostId)
    shared.failures.removeAll { hostId == nil || $0.hostId == hostId }
    if !deferredAnswers.hasPendingWork { endFlushBackgroundTask() }
  }

  func clearSendFailureAlert() {
    shared.failures.removeAll()
  }

  /// Flushes pending deferred workflow answers immediately when the app starts leaving the
  /// foreground (e.g. `.active -> .inactive` on Lock or Home) so approvals do not wait for the
  /// background transition animation to complete. Idempotent with `handleForegroundChange(false)`.
  func flushOnLeavingForeground() {
    flushOnBackgroundIfNeeded()
  }

  private func flushOnBackgroundIfNeeded() {
    guard deferredAnswers.hasPendingWork else { return }
    beginFlushBackgroundTask()
    Task { @MainActor in
      await deferredAnswers.flushAll()
      endFlushBackgroundTask()
    }
  }

  private func beginFlushBackgroundTask() {
    guard shared.backgroundTask == .invalid else { return }
    shared.backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Send pending workflow answers") {
      [weak self] in
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.deferredAnswers.markExpiredInBackground(
          reason: String(localized: "The app was suspended before the request finished.")
        )
        self.endFlushBackgroundTask()
      }
    }
  }

  private func endFlushBackgroundTask() {
    guard shared.backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(shared.backgroundTask)
    shared.backgroundTask = .invalid
  }

  func dismissAway(batchKey: String) {
    shared.awayTracker.dismiss(batchKey: batchKey)
    UserDefaults.standard.set(batchKey, forKey: "overviewAwayDismissedBatch")
  }

  #if DEBUG
    func seedAwayForGallery(durationMs: Double, sinceMs: Double) {
      shared.awayTracker = OverviewAwayTracker(
        backgroundedAt: nil,
        awayDurationMs: durationMs,
        awaySinceMs: sinceMs,
        dismissedBatchKey: nil
      )
    }
  #endif

  // MARK: - Edit Mode

  func enterEditMode() {
    editing = true
    selectedIds = []
  }

  func exitEditMode() {
    editing = false
    selectedIds = []
  }

  func toggleSelection(_ id: String) {
    if selectedIds.contains(id) {
      selectedIds.remove(id)
    } else {
      selectedIds.insert(id)
    }
  }

  func toggleSelectAll(visibleIds: [String]) {
    let visible = Set(visibleIds)
    if !visible.isEmpty && visible.isSubset(of: selectedIds) {
      selectedIds.subtract(visible)
    } else {
      selectedIds.formUnion(visible)
    }
  }

  func toggleFold(_ groupId: String) {
    if foldedGroups.contains(groupId) {
      foldedGroups.remove(groupId)
    } else {
      foldedGroups.insert(groupId)
    }
  }

  func toggleSubSessions(_ itemId: String) {
    if expandedSubSessionParents.contains(itemId) {
      expandedSubSessionParents.remove(itemId)
    } else {
      expandedSubSessionParents.insert(itemId)
    }
  }

  // MARK: - Canonical Waiting Queue (Single Source of Truth)

  private func waitingHandOffs(in app: AppModel) -> [InboxSenderThread] {
    app.agentInbox.senderThreads().compactMap { thread in
      guard let host = app.host(thread.hostId) else { return nil }
      return OverviewWaitingDeduplicator.waitingThread(thread) { app.agentInbox.isArchived($0, on: host) }
    }
  }

  /// Deduplicated waiting items across sessions, workflow tasks, routines, and Inbox hand-offs.
  /// Guarantees identical counts across Overview's "Needs you" rows, the "While you were away"
  /// summary card, and the Inbox switcher badge.
  func waitingEntries(in app: AppModel) -> [OverviewWaitingEntry] {
    var blockingOrder: [OverviewWaitingKey] = []
    var blockingNeeds: [OverviewWaitingKey: [NeedItem]] = [:]
    var blockingTitle: [OverviewWaitingKey: String] = [:]
    var blockingUpdatedAt: [OverviewWaitingKey: Double] = [:]

    for item in app.requests.items(in: app) {
      let key = canonicalWaitingKey(for: item)
      if blockingNeeds[key] == nil {
        blockingOrder.append(key)
        blockingTitle[key] = item.name(in: app)
        blockingUpdatedAt[key] = item.askedAt
      } else {
        blockingUpdatedAt[key] = max(blockingUpdatedAt[key] ?? 0, item.askedAt)
      }
      blockingNeeds[key, default: []].append(item)
    }

    var handOffOrder: [OverviewWaitingKey] = []
    var handOffByKey: [OverviewWaitingKey: InboxSenderThread] = [:]
    for thread in waitingHandOffs(in: app) {
      let key = OverviewWaitingKey.fromInboxSender(
        hostId: thread.hostId,
        sender: thread.sender,
        taskId: thread.latest.taskId,
        routineId: thread.latest.routineId,
        sessionId: thread.latest.sessionId
      )
      if case .task(let hostId, let taskId) = key, app.host(hostId)?.tasks[taskId]?.status == .cancelled {
        continue
      }
      if handOffByKey[key] == nil {
        handOffOrder.append(key)
        handOffByKey[key] = thread
      }
    }

    let orderedKeys = OverviewWaitingDeduplicator.uniqueKeys(blocking: blockingOrder, handOffs: handOffOrder)
    var entries: [OverviewWaitingEntry] = []
    for key in orderedKeys {
      if let items = blockingNeeds[key], !items.isEmpty {
        entries.append(
          OverviewWaitingEntry(
            key: key,
            id: waitingKeyId(key),
            title: blockingTitle[key] ?? items[0].name(in: app),
            updatedAt: blockingUpdatedAt[key] ?? items[0].askedAt,
            kind: .need(items)
          )
        )
      } else if let thread = handOffByKey[key] {
        let info = InboxSenderInfo.resolve(thread: thread, in: app)
        entries.append(
          OverviewWaitingEntry(
            key: key,
            id: "\(waitingKeyId(key))/\(thread.latest.id)",
            title: info.name,
            updatedAt: thread.sortTimestamp,
            kind: .handOff(thread)
          )
        )
      }
    }
    return entries.sorted { a, b in
      a.updatedAt != b.updatedAt ? a.updatedAt > b.updatedAt : a.id < b.id
    }
  }

  private func canonicalWaitingKey(for item: NeedItem) -> OverviewWaitingKey {
    switch item.kind {
    case .task(let task):
      return .task(hostId: item.host.id, taskId: task.id)
    case .run(let need):
      return .routine(hostId: item.host.id, routineId: need.routine.id)
    case .session(let summary):
      if let node = item.node {
        switch node.kind {
        case .task(let task):
          return .task(hostId: item.host.id, taskId: task.id)
        case .session(let parent):
          return .session(hostId: item.host.id, sessionId: parent.id)
        }
      }
      return .session(hostId: item.host.id, sessionId: summary.id)
    }
  }

  private func waitingKeyId(_ key: OverviewWaitingKey) -> String {
    switch key {
    case .session(let hostId, let sessionId): "session:\(hostId)/\(sessionId)"
    case .task(let hostId, let taskId): "task:\(hostId)/\(taskId)"
    case .routine(let hostId, let routineId): "routine:\(hostId)/\(routineId)"
    case .bot(let hostId, let botId): "bot:\(hostId)/\(botId)"
    }
  }

  // MARK: - Projection (Zero per-row detail calls)

  /// Collects all non-archived active items across all paired computers from existing list summaries.
  func allItems(in app: AppModel) -> (active: [OverviewWorkItem], idle: [OverviewWorkItem], quietProjects: Int) {
    var active: [OverviewWorkItem] = []
    var idle: [OverviewWorkItem] = []
    var seenSessions: Set<SessionRef> = []
    var seenWaitingKeys: Set<OverviewWaitingKey> = []
    var activeProjectKeys: Set<String> = []
    var totalProjectKeys: Set<String> = []

    let failedRoutineMessages = Dictionary(
      grouping: app.agentInbox.state.items.values.filter { $0.item.kind == .failed && $0.item.routineId != nil },
      by: { "\($0.hostId)/\($0.item.routineId ?? "")" }
    )
    let waitingHandOffThreads = waitingHandOffs(in: app)
    var waitingHandOffKeys: Set<OverviewWaitingKey> = []
    for thread in waitingHandOffThreads {
      waitingHandOffKeys.insert(
        OverviewWaitingKey.fromInboxSender(
          hostId: thread.hostId,
          sender: thread.sender,
          taskId: thread.latest.taskId,
          routineId: thread.latest.routineId,
          sessionId: thread.latest.sessionId
        )
      )
    }

    for host in app.hosts {
      for project in host.projects where project.archivedAt == nil {
        totalProjectKeys.insert("\(host.id)/\(project.path)")
      }

      // 1. Workflow tasks and top-level sessions from `host.homeTree`.
      for node in host.homeTree {
        switch node.kind {
        case .task(let task):
          guard task.archivedAt == nil else { continue }
          for step in task.steps {
            if let sid = step.sessionId { seenSessions.insert(SessionRef(hostId: host.id, sessionId: sid)) }
          }
          let taskKey = OverviewWaitingKey.task(hostId: host.id, taskId: task.id)
          let hasHandOff = waitingHandOffKeys.contains(taskKey)
          let bucket = task.status == .cancelled ? .stopped : (hasHandOff ? .waiting : taskBucket(task, node: node))
          if bucket == .waiting { seenWaitingKeys.insert(taskKey) }
          let isNoProj = task.projectPath.isEmpty
          let projName = isNoProj ? String(localized: "No project") : host.projectName(task.projectPath)
          let item = OverviewWorkItem(
            id: "task:\(host.id)/\(task.id)",
            host: host,
            projectPath: isNoProj ? nil : task.projectPath,
            projectName: projName,
            kind: .workflow,
            bucket: bucket,
            title: task.title,
            activityLine: taskActivityLine(task),
            updatedAt: task.updatedAt,
            unread: task.unread,
            payload: .workflow(task)
          )
          if bucket == .idle {
            idle.append(item)
          } else {
            active.append(item)
            if !isNoProj { activeProjectKeys.insert("\(host.id)/\(task.projectPath)") }
          }

        case .session(let summary):
          guard summary.archivedAt == nil, summary.prepared == nil else { continue }
          let ref = SessionRef(hostId: host.id, sessionId: summary.id)
          guard seenSessions.insert(ref).inserted else { continue }

          let childSessions = node.children.compactMap(\.session).filter { $0.archivedAt == nil }
          for sub in childSessions {
            seenSessions.insert(SessionRef(hostId: host.id, sessionId: sub.id))
          }

          let sessionKey = OverviewWaitingKey.session(hostId: host.id, sessionId: summary.id)
          let hasHandOff = waitingHandOffKeys.contains(sessionKey)
          let bucket = hasHandOff ? .waiting : sessionBucket(summary, node: node, childSessions: childSessions)
          if bucket == .waiting { seenWaitingKeys.insert(sessionKey) }
          let isBot = summary.isBotWork
          let resolvedBot = summary.bot.flatMap { b in
            app.host(b.homeHostId ?? host.id)?.bot(b.botId) ?? host.bot(b.botId)
          }
          let resolvedBotName = resolvedBot?.name ?? summary.bot?.botName
          let isNoProj = summary.scratch || summary.projectPath.isEmpty
          let projName = isNoProj ? String(localized: "No project") : host.projectName(summary.projectPath)
          let unread = summary.attention == .unread || childSessions.contains { $0.attention == .unread }

          let item = OverviewWorkItem(
            id: "session:\(host.id)/\(summary.id)",
            host: host,
            projectPath: isNoProj ? nil : summary.projectPath,
            projectName: projName,
            kind: isBot ? .bot : .session,
            bucket: bucket,
            title: summary.shownTitle,
            activityLine: sessionActivityLine(summary, bucket: bucket, childSessions: childSessions),
            updatedAt: max(summary.updatedAt, childSessions.map(\.updatedAt).max() ?? 0),
            unread: unread,
            payload: .session(summary, bot: resolvedBot, botName: resolvedBotName, subSessions: childSessions)
          )
          if bucket == .idle {
            idle.append(item)
          } else {
            active.append(item)
            if !isNoProj { activeProjectKeys.insert("\(host.id)/\(summary.projectPath)") }
          }
        }
      }

      // 2. Private Bot work sessions and escalated `bot_main` waiting sessions not listed in project tree.
      for summary in host.summaries.values {
        guard summary.archivedAt == nil, summary.prepared == nil else { continue }
        let isBotWork = summary.isBotWork
        let isWaitingBotMain = summary.origin == .botMain && summary.waits
        guard isBotWork || isWaitingBotMain else { continue }
        let ref = SessionRef(hostId: host.id, sessionId: summary.id)
        guard seenSessions.insert(ref).inserted else { continue }
        let sessionKey = OverviewWaitingKey.session(hostId: host.id, sessionId: summary.id)
        let hasHandOff = waitingHandOffKeys.contains(sessionKey)
        let bucket = hasHandOff ? .waiting : standaloneSessionBucket(summary)
        guard bucket != .idle else { continue }
        if bucket == .waiting { seenWaitingKeys.insert(sessionKey) }
        let resolvedBot = summary.bot.flatMap { b in
          app.host(b.homeHostId ?? host.id)?.bot(b.botId) ?? host.bot(b.botId)
        }
        let resolvedBotName = resolvedBot?.name ?? summary.bot?.botName
        let isNoProj = summary.scratch || summary.projectPath.isEmpty
        let projName = isNoProj ? String(localized: "No project") : host.projectName(summary.projectPath)
        active.append(
          OverviewWorkItem(
            id: "session:\(host.id)/\(summary.id)",
            host: host,
            projectPath: isNoProj ? nil : summary.projectPath,
            projectName: projName,
            kind: .bot,
            bucket: bucket,
            title: summary.shownTitle,
            activityLine: sessionActivityLine(summary, bucket: bucket, childSessions: []),
            updatedAt: summary.updatedAt,
            unread: summary.attention == .unread,
            payload: .session(summary, bot: resolvedBot, botName: resolvedBotName, subSessions: [])
          )
        )
        if !isNoProj { activeProjectKeys.insert("\(host.id)/\(summary.projectPath)") }
      }

      // 3. Routines with waiting runs, active runs, failures, or unseen completions.
      for routine in app.requests.routines.lists[host.id]?.routines ?? [] {
        let activeRun = routine.activeRun
        let isWaitingRun: Bool = {
          if case .waiting = routine.rowStatus { return true }
          return activeRun?.sessionId.flatMap { host.summary($0)?.waits } == true
        }()
        let routineKey = OverviewWaitingKey.routine(hostId: host.id, routineId: routine.id)
        let hasHandOff = waitingHandOffKeys.contains(routineKey)
        let isRunning = activeRun?.status == .running || activeRun?.status == .starting
        let failedInbox = failedRoutineMessages["\(host.id)/\(routine.id)"]?.first?.item
        let isFailed =
          routine.lastRun?.status == .failed || failedInbox != nil || routine.unseen.failed > 0
        let isUnseen = routine.unseen.ended > 0 || routine.unseen.failed > 0
        guard isWaitingRun || hasHandOff || isRunning || isFailed || isUnseen else { continue }

        let bucket: OverviewBucket =
          if isWaitingRun || hasHandOff {
            .waiting
          } else if isRunning {
            .running
          } else if isFailed {
            .stopped
          } else {
            .doneUnread
          }
        if bucket == .waiting { seenWaitingKeys.insert(routineKey) }
        let projPath = routine.projectPath.flatMap { $0.isEmpty ? nil : $0 }
        let projName = projPath.map { host.projectName($0) } ?? String(localized: "No project")
        let activity: String =
          if isWaitingRun {
            String(localized: "Waiting for you")
          } else if let failedInbox, !failedInbox.title.isEmpty {
            failedInbox.title
          } else if isFailed {
            routine.lastRun?.error?.message ?? String(localized: "Last run failed")
          } else if isRunning {
            String(localized: "Running")
          } else {
            String(localized: "Finished")
          }
        let updated = max(
          activeRun?.startedAt ?? 0,
          routine.lastRun?.endedAt ?? routine.lastRun?.startedAt ?? 0,
          failedInbox?.createdAt ?? 0,
          routine.updatedAt
        )
        active.append(
          OverviewWorkItem(
            id: "routine:\(host.id)/\(routine.id)",
            host: host,
            projectPath: projPath,
            projectName: projName,
            kind: .routine,
            bucket: bucket,
            title: routine.name.isEmpty ? String(localized: "Routine") : routine.name,
            activityLine: activity,
            updatedAt: updated,
            unread: isUnseen || failedInbox?.unread == true,
            payload: .routine(routine)
          )
        )
        if let projPath { activeProjectKeys.insert("\(host.id)/\(projPath)") }
      }
    }

    // 4. Waiting Inbox hand-offs whose routine/session/task/bot is not already listed above.
    for thread in waitingHandOffThreads {
      let key = OverviewWaitingKey.fromInboxSender(
        hostId: thread.hostId,
        sender: thread.sender,
        taskId: thread.latest.taskId,
        routineId: thread.latest.routineId,
        sessionId: thread.latest.sessionId
      )
      guard !seenWaitingKeys.contains(key), let host = app.host(thread.hostId) else { continue }
      seenWaitingKeys.insert(key)
      let info = InboxSenderInfo.resolve(thread: thread, in: app)
      let projPath = thread.latest.projectPath.flatMap { $0.isEmpty ? nil : $0 }
      let projName = projPath.map { host.projectName($0) } ?? String(localized: "No project")
      let kind: OverviewKind =
        switch thread.sender.kind {
        case .task: .workflow
        case .routine: .routine
        case .bot: .bot
        case .session: .session
        }
      active.append(
        OverviewWorkItem(
          id: "handoff:\(thread.id)/\(thread.latest.id)",
          host: host,
          projectPath: projPath,
          projectName: projName,
          kind: kind,
          bucket: .waiting,
          title: info.name,
          activityLine: thread.latest.title,
          updatedAt: thread.sortTimestamp,
          unread: thread.hasUnread,
          payload: .inboxHandOff(thread)
        )
      )
      if let projPath { activeProjectKeys.insert("\(host.id)/\(projPath)") }
    }

    idle.sort { $0.updatedAt > $1.updatedAt }
    let quietProjects = max(0, totalProjectKeys.subtracting(activeProjectKeys).count)
    return (active, idle, quietProjects)
  }

  /// Counts per filter kind (used by the horizontal kind filter chips).
  func kindCounts(active: [OverviewWorkItem]) -> [OverviewKind: Int] {
    var counts: [OverviewKind: Int] = [.all: active.count]
    for item in active {
      counts[item.kind, default: 0] += 1
    }
    return counts
  }

  /// Project-grouped active items filtered by `kind`, sorted with waiting groups first and
  /// within each group by `OverviewBucket` then newest first.
  func groups(active: [OverviewWorkItem], kind: OverviewKind) -> [OverviewProjectGroup] {
    let filtered = kind == .all ? active : active.filter { $0.kind == kind }
    let byGroup = Dictionary(grouping: filtered) { item -> String in
      item.projectPath == nil ? "__no_project__" : item.projectName
    }
    return byGroup.map { key, list in
      let sorted = list.sorted { a, b in
        if a.bucket != b.bucket { return a.bucket < b.bucket }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return a.id < b.id
      }
      let isNoProject = key == "__no_project__"
      return OverviewProjectGroup(
        id: key,
        name: isNoProject ? String(localized: "No project") : key,
        isNoProject: isNoProject,
        items: sorted
      )
    }
    .sorted { a, b in
      if a.isNoProject != b.isNoProject { return !a.isNoProject }
      if a.hasWaiting != b.hasWaiting { return a.hasWaiting }
      let aTop = a.items.first?.updatedAt ?? 0
      let bTop = b.items.first?.updatedAt ?? 0
      return aTop > bTop
    }
  }

  // MARK: - Bucket & Activity Line Helpers

  private func taskBucket(_ task: TaskSummary, node: HomeNode) -> OverviewBucket {
    if task.status == .cancelled { return .stopped }
    if task.status == .done || task.status == .dropped { return task.unread ? .doneUnread : .idle }
    if task.needsYou || node.needsYou { return .waiting }
    if task.error { return .stopped }
    if task.running || task.status == .running { return .running }
    return task.unread ? .doneUnread : .idle
  }

  private func sessionBucket(_ summary: SessionSummary, node: HomeNode, childSessions: [SessionSummary])
    -> OverviewBucket
  {
    // Respect `node.needsYou` (read-only `bot_work` sessions delegate permissions to their Bot and
    // run rather than waiting on the user, matching Home and RequestStore).
    if node.needsYou { return .waiting }
    if summary.interrupted != nil { return .stopped }
    if summary.attention == .error || summary.status == .failed { return .stopped }
    if case .limit? = RowEnding(summary) { return .stopped }
    if case .failed? = RowEnding(summary) { return .stopped }
    if node.running || summary.working || summary.status == .starting || summary.isBotWork && summary.waits
      || childSessions.contains(where: \.working)
    {
      return .running
    }
    if summary.attention == .unread || childSessions.contains(where: { $0.attention == .unread }) {
      return .doneUnread
    }
    return .idle
  }

  private func standaloneSessionBucket(_ summary: SessionSummary) -> OverviewBucket {
    if !summary.isBotWork && summary.waits { return .waiting }
    if summary.interrupted != nil || summary.attention == .error || summary.status == .failed { return .stopped }
    if summary.working || summary.status == .starting || (summary.isBotWork && summary.waits) { return .running }
    if summary.attention == .unread { return .doneUnread }
    return .idle
  }

  private func taskActivityLine(_ task: TaskSummary) -> String {
    if task.status == .cancelled { return String(localized: "Stopped") }
    if task.status == .done || task.status == .dropped {
      return (task.status == .dropped || task.end == .dropped)
        ? String(localized: "Dropped") : String(localized: "Done")
    }
    let waiting = task.steps.filter { $0.state == .needsYou }
    let running = task.steps.filter { $0.state == .running }
    if let firstWait = waiting.first {
      if running.isEmpty {
        return String(localized: "\(firstWait.shownName) needs your review")
      }
      return String(localized: "\(firstWait.shownName) ready, \(running.count) running")
    }
    if let firstRun = running.first {
      if firstRun.rounds > 1 {
        return String(localized: "\(firstRun.shownName) round \(firstRun.rounds)")
      }
      if running.count > 1 {
        return String(localized: "\(firstRun.shownName) +\(running.count - 1)")
      }
      return firstRun.shownName
    }
    if task.error { return String(localized: "Stopped with an error") }
    return task.shownWorkflowName
  }

  private func sessionActivityLine(
    _ summary: SessionSummary,
    bucket: OverviewBucket,
    childSessions: [SessionSummary]
  ) -> String {
    if bucket == .waiting {
      if childSessions.contains(where: \.waits) && !summary.waits {
        return String(localized: "A sub-session needs you")
      }
      if let text = summary.plan?.current?.text, !text.isEmpty {
        return String(localized: "Waiting · \(text)")
      }
      return String(localized: "Waiting for you")
    }
    if summary.interrupted != nil {
      return String(localized: "Overview status: Interrupted", defaultValue: "Interrupted")
    }
    if bucket == .stopped {
      if let err = summary.lastTurn?.error, !err.isEmpty { return err }
      if summary.lastTurn?.reason == .cancelled { return String(localized: "Stopped") }
      return String(localized: "Stopped")
    }
    if bucket == .running {
      if let detail = summary.activity?.detail, !detail.isEmpty { return detail }
      if let current = summary.plan?.current?.text, !current.isEmpty { return current }
      if let phase = summary.phase, !phase.isEmpty { return phase }
      return String(localized: "Working")
    }
    if let summaryText = summary.lastTurn?.summary, !summaryText.isEmpty { return summaryText }
    if let files = summary.lastTurn?.changedFiles, files > 0 {
      return files == 1 ? String(localized: "Done, changed 1 file") : String(localized: "Done, changed \(files) files")
    }
    return bucket == .doneUnread ? String(localized: "Done") : (summary.branch ?? String(localized: "Quiet"))
  }

  // MARK: - Single-Row & Batch Actions

  func stopItem(_ item: OverviewWorkItem, in app: AppModel) {
    if let task = item.task {
      let stop = OverviewWorkflowStop(host: item.host, task: task, app: app)
      guard stop.isCurrent(in: app) else { return }
      pendingStopWorkflow = stop
      return
    }
    Task {
      if let reason = await performStop(item, in: app) { item.host.actionError = reason }
    }
  }

  func confirmStopWorkflow(_ stop: OverviewWorkflowStop, in app: AppModel) {
    guard pendingStopWorkflow === stop else { return }
    pendingStopWorkflow = nil
    Task {
      if let reason = await stopWorkflow(stop, in: app) { stop.host.actionError = reason }
    }
  }

  // MARK: - Deferred Workflow Answers (5-Second Background-Safe Undo Window)

  func pendingWorkflowAnswerKey(hostId: String, taskId: String, roundId: String) -> String {
    "\(hostId)/\(taskId)/\(roundId)"
  }

  /// Cancels a deferred workflow answer if it is still within its 5-second Undo window.
  @discardableResult
  func undoPendingWorkflowAnswer(key: String) -> Bool {
    deferredAnswers.undo(key: key)
  }

  typealias WorkflowAnswer = DeferredWorkflowAnswerCoordinator.Answer

  /// Reserve the same step as the task dock through Undo. At commit, hand the reservation to
  /// HostModel.send, which re-reads the exact workflow and round before it sends anything.
  func scheduleWorkflowAnswer(
    host: HostModel, view: TaskView, need: TaskNeed, answer: WorkflowAnswer, draft: String,
    in app: AppModel, owner: PairingAccount, generation: Int,
    currentView: @MainActor () -> TaskView?,
    onComplete: @escaping @MainActor (TaskView) -> Void,
    onError: @escaping @MainActor (String) -> Void
  ) async -> Bool {
    let roundId: String
    let actionLabel: String
    let waitingMessage: String
    switch (need, answer) {
    case (.review(_, let round), .review(let approve)):
      roundId = round
      actionLabel = approve ? String(localized: "Approve") : String(localized: "Send back")
      waitingMessage = approve ? String(localized: "Sending approval in 5s") : String(localized: "Sending back in 5s")
    case (.person(_, let round), .outcome(let outcome)):
      roundId = round
      actionLabel = outcome
      waitingMessage = String(localized: "Sending \u{201C}\(outcome)\u{201D} in 5s")
    default: return false
    }
    let taskId = view.id
    let key = pendingWorkflowAnswerKey(hostId: host.id, taskId: taskId, roundId: roundId)
    let step = host.stepKey(taskId, need)
    guard owner.isCurrent, generation == host.welcomeGeneration, available(host, in: app),
      TaskDock.needs(view).contains(need), !host.taskSends.contains(step) else { return false }
    let note = draft.noteValue
    var reserved = false
    let result = await deferredAnswers.submit(
      .init(
        key: key, hostId: host.id, taskId: taskId, roundId: roundId, title: view.summary.title,
        actionLabel: actionLabel, waitingMessage: waitingMessage, phase: .waiting),
      need: need, answer: answer, mayAllow: { await AppLock.mayAllow() },
      currentNeeds: {
        guard owner.isCurrent, generation == host.welcomeGeneration, app.isInFront, available(host, in: app),
          let current = currentView(), current.id == taskId else { return nil }
        // A summary can announce completion before the detail page finishes refreshing.
        if let latest = host.tasks[taskId], latest.updatedAt > current.summary.updatedAt,
          latest.status != .running || !latest.needsYou { return [] }
        return TaskDock.needs(current)
      },
      reserve: {
        guard currentView() == view, host.stepDraft(step).wrappedValue == draft,
          host.taskSends.insert(step).inserted else { return false }
        reserved = true
        let seconds = DeferredWorkflowAnswerCoordinator.holdSeconds
        let toast = Toast(message: waitingMessage, seconds: seconds) { [weak self] in
          self?.deferredAnswers.undo(key: key)
        }
        shared.dismissToast[key] = { [weak app, id = toast.id] in
          if app?.toast?.id == id { app?.toast = nil }
        }
        app.toast = toast
        return true
      },
      send: { [self] in
        let offline = HostRequestError(code: "offline", message: String(localized: "Computer is offline"))
        let changed = HostRequestError(code: "conflict", message: HostModel.stepHandled)
        guard owner.isCurrent, available(host, in: app) else { throw offline }
        guard generation == host.welcomeGeneration, host.stepDraft(step).wrappedValue == draft else { throw changed }
        reserved = false
        host.taskSends.remove(step)
        let result = await host.send(taskId, step, expected: view) { client in
          guard owner.isCurrent, available(host, in: app), generation == host.welcomeGeneration,
            host.stepDraft(step).wrappedValue == draft else { throw changed }
          let updated: TaskView
          switch answer {
          case .review(let approve):
            updated = try await client.reviewRound(taskId: taskId, roundId: roundId, approve: approve, note: note)
          case .outcome(let outcome):
            updated = try await client.answerStep(taskId: taskId, roundId: roundId, outcome: outcome, note: note)
          }
          // HostModel.send clears the draft only after this closure returns successfully.
          guard owner.isCurrent, available(host, in: app), generation == host.welcomeGeneration,
            host.stepDraft(step).wrappedValue == draft, updated.id == taskId
          else { throw changed }
          return updated
        }
        guard owner.isCurrent, available(host, in: app), generation == host.welcomeGeneration else { throw offline }
        switch result {
        case .sent(let updated):
          app.requests.asks.answeredTask(taskId)
          onComplete(updated)
        case .handled(let current):
          if current.id == taskId { onComplete(current) }
          throw changed
        case .failed(let words):
          throw HostRequestError(code: "failed", message: words ?? host.unsureWords)
        case .ignored:
          throw offline
        }
      },
      onFailure: { reason in onError(reason.isEmpty ? host.unsureWords : reason) },
      onUndo: {
        // Expiry may race a send in progress. In that case only HostModel.send may release it.
        if reserved { host.taskSends.remove(step) }
      }
    )
    if result == .handled { onError(HostModel.stepHandled) }
    return result == .scheduled
  }

  private var changed: String {
    String(localized: "The list has changed. Check it again before continuing.", table: "Yuyu")
  }

  private func available(_ host: HostModel, in app: AppModel) -> Bool {
    !Task.isCancelled && app.host(host.id) === host && !host.wasRemoved && host.state.isConnected
      && !app.lock.locked && !app.lock.unlocking
  }

  private var offline: String { String(localized: "Computer is offline") }

  func stopWorkflow(_ stop: OverviewWorkflowStop, in app: AppModel) async -> String? {
    let host = stop.host
    guard available(host, in: app), stop.isCurrent(in: app) else { return changed }
    do {
      let live = try await host.client.task(stop.task.id)
      guard available(host, in: app), stop.isCurrent(in: app), stop.matches(live) else { return changed }
      // A stopped workflow must not be advanced by an answer still in the Undo window.
      for entry in pendingWorkflowAnswers.values where entry.hostId == host.id && entry.taskId == stop.task.id {
        guard undoPendingWorkflowAnswer(key: entry.key) else { return changed }
      }
      guard try await host.stopWorkflow(stop.task.id) else { return changed }
      return nil
    } catch {
      return host.words(for: error) ?? error.localizedDescription
    }
  }

  func stopSession(_ shown: SessionSummary, on host: HostModel, in app: AppModel) async -> String? {
    guard available(host, in: app) else { return offline }
    let key = "session:\(host.id)/\(shown.id)"
    guard let current = host.summary(shown.id), current.matchesOverviewTurn(shown),
      current.working || current.waits, !host.isArchived(shown.id), shared.actions.insert(key).inserted
    else { return changed }
    defer { shared.actions.remove(key) }
    do {
      try await host.client.cancel(shown.id)
      return nil
    } catch {
      return host.words(for: error) ?? error.localizedDescription
    }
  }

  private func performStop(_ item: OverviewWorkItem, in app: AppModel, stop: OverviewWorkflowStop? = nil) async
    -> String?
  {
    let host = item.host
    guard available(host, in: app) else { return offline }
    guard item.canStop else { return changed }
    switch item.payload {
    case .workflow(let task):
      guard let stop, stop.host === host, stop.task.id == task.id else { return changed }
      return await stopWorkflow(stop, in: app)
    case .session(let summary, _, _, _):
      return await stopSession(summary, on: host, in: app)
    case .routine(let routine):
      guard let run = routine.activeRun,
        let current = app.requests.routines.routine(host.id, routine.id)?.activeRun,
        current.id == run.id, current.status == .running || current.status == .starting,
        shared.actions.insert(item.id).inserted else { return changed }
      defer { shared.actions.remove(item.id) }
      do {
        try await host.client.cancelRun(run.id)
        return nil
      } catch {
        return host.words(for: error) ?? error.localizedDescription
      }
    case .inboxHandOff:
      return changed
    }
  }

  /// Check the exact selection again when the batch runs. A child starting work in the
  /// meantime must not get archived with an idle parent.
  private func stillArchivable(_ item: OverviewWorkItem) -> Bool {
    guard item.canArchive else { return false }
    let host = item.host
    switch item.payload {
    case .workflow(let task):
      guard let current = host.tasks[task.id] else { return false }
      return current.createdAt == task.createdAt && current.status != .running && current.archivedAt == nil
    case .session(let shown, _, _, _):
      guard let current = host.summary(shown.id), current.matchesOverviewTurn(shown),
        current.parentId == nil, !host.isArchived(shown.id), !current.working, !current.waits else { return false }
      return !host.homeTree.contains { node in
        node.session?.id == shown.id && (node.running || node.needsYou)
      }
    case .routine, .inboxHandOff: return false
    }
  }

  func archiveItem(_ item: OverviewWorkItem, in app: AppModel) {
    guard available(item.host, in: app) else { item.host.actionError = offline; return }
    guard stillArchivable(item), !shared.actions.contains(item.id) else { item.host.actionError = changed; return }
    switch item.payload {
    case .workflow(let task):
      app.archiveTask(item.host, task)
    case .session(let summary, _, _, _):
      app.archive(item.host, summary)
    case .routine, .inboxHandOff:
      break
    }
  }

  func resumeItem(_ item: OverviewWorkItem, in app: AppModel) {
    guard item.canResume, let summary = item.session else { return }
    Task {
      if let reason = await resumeSession(summary, on: item.host, in: app) {
        item.host.actionError = reason
      }
    }
  }

  func canReply(_ summary: SessionSummary, on host: HostModel) -> Bool {
    summary.acceptsOverviewReply && !host.isArchived(summary.id) && host.archivedProject(for: summary) == nil
  }

  func resumeSession(_ shown: SessionSummary, on host: HostModel, in app: AppModel) async -> String? {
    let owner = app.account.pairingAccount
    let generation = host.welcomeGeneration
    let key = "session:\(host.id)/\(shown.id)"
    guard available(host, in: app) else { return offline }
    guard let current = host.summary(shown.id), current.matchesOverviewTurn(shown),
      canReply(current, on: host), current.interrupted == shown.interrupted,
      current.interrupted != nil || current.lastTurn?.reason == .cancelled,
      shared.actions.insert(key).inserted else { return changed }
    defer { shared.actions.remove(key) }
    do {
      var needsMessage = current.interrupted == nil
      if !needsMessage {
        do {
          guard try await host.client.resumeInterrupted(shown.id) else { return changed }
        } catch let error as HostRequestError where
          ["unknown_method", "method_not_found", "not_implemented"].contains(error.code) {
          // Older computers understand only Continue. A timeout is not proof that resume failed.
          needsMessage = true
        }
      }
      if needsMessage {
        guard owner.isCurrent, generation == host.welcomeGeneration, available(host, in: app),
          let latest = host.summary(shown.id), latest.matchesOverviewTurn(shown),
          latest.interrupted == shown.interrupted, canReply(latest, on: host) else { return changed }
        let text = String(localized: "Continue", comment: "The message Resume sends")
        _ = try await SendOnce.shared(
          from: "overview-resume:\(shown.updatedAt)", on: host.id, to: shown.id, sent: text, client: host.client,
          send: { try await host.client.queue(shown.id, content: [.text(text)], requestId: $0) })
      }
      guard owner.isCurrent, app.host(host.id) === host else { return changed }
      app.toast = Toast(
        message: String(localized: "Resumed \u{201C}\(shown.shownTitle)\u{201D}"),
        action: String(localized: "OK")) {}
      return nil
    } catch {
      return host.words(forSend: error) ?? error.localizedDescription
    }
  }

  func toggleUnread(_ item: OverviewWorkItem) {
    let host = item.host
    guard host.state.isConnected else { return }
    let nextUnread = !item.unread
    Task {
      do {
        switch item.payload {
        case .workflow(let task):
          let updated = try await host.client.updateTask(task.id, unread: nextUnread)
          host.applyTaskSummary(updated.summary)
        case .session(let summary, _, _, _):
          try await host.client.markUnread(summary.id, unread: nextUnread)
        case .routine, .inboxHandOff:
          break
        }
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  func renameItem(_ item: OverviewWorkItem, to newTitle: String) {
    let trimmed = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard item.canRename, !trimmed.isEmpty else { return }
    let host = item.host
    guard host.state.isConnected else { return }
    Task {
      do {
        switch item.payload {
        case .workflow(let task):
          let updated = try await host.client.updateTask(task.id, title: trimmed)
          host.applyTaskSummary(updated.summary)
        case .session(let summary, _, _, _):
          try await host.client.rename(summary.id, title: trimmed)
        case .routine, .inboxHandOff:
          break
        }
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  func deleteItem(_ item: OverviewWorkItem, in app: AppModel) {
    let host = item.host
    guard available(host, in: app) else { host.actionError = offline; return }
    guard item.canDelete else { return }
    switch item.payload {
    case .workflow(let task):
      guard let current = host.tasks[task.id], current.status != .running, current.createdAt == task.createdAt
      else { host.actionError = changed; return }
      DustCoordinator.shared.deleteTask(host: host, taskId: task.id)
    case .session(let summary, _, _, _):
      guard host.summary(summary.id)?.createdAt == summary.createdAt else { host.actionError = changed; return }
      DustCoordinator.shared.deleteSession(host: host, sessionId: summary.id)
    case .routine(let routine):
      app.requests.routines.delete(host, routine)
    case .inboxHandOff:
      break
    }
  }

  func pinItem(_ item: OverviewWorkItem, in app: AppModel) {
    guard item.canPin, available(item.host, in: app) else { return }
    switch item.payload {
    case .workflow(let task):
      app.pinning = PinPickerTarget(subject: .task(item.host, task))
    case .session(let summary, _, _, _):
      app.pinning = PinPickerTarget(subject: .session(item.host, summary))
    case .routine, .inboxHandOff:
      break
    }
  }

  // MARK: - Batch Stop & Archive (Partial failure reporting)

  func requestBatchStop(selected items: [OverviewWorkItem], in app: AppModel) {
    let stoppable = items.filter(\.canStop)
    guard !stoppable.isEmpty else { return }
    var workflows: [String: OverviewWorkflowStop] = [:]
    for item in stoppable {
      if let task = item.task {
        workflows[item.id] = OverviewWorkflowStop(host: item.host, task: task, app: app)
      }
    }
    let batch = OverviewBatchStop(items: stoppable, workflows: workflows)
    if batch.isCurrent(in: app) { pendingBatchStop = batch }
  }

  func executeBatchStop(_ batch: OverviewBatchStop, in app: AppModel) {
    pendingBatchStop = nil
    guard batch.isCurrent(in: app) else { return }
    executeBatch(
      batch.items, in: app,
      perform: { [self] item, app in
        await performStop(item, in: app, stop: batch.workflows[item.id])
      }
    ) { count in
      count == 1 ? String(localized: "Stopped 1 item") : String(localized: "Stopped \(count) items")
    }
  }

  func executeBatchArchive(_ items: [OverviewWorkItem], in app: AppModel) {
    executeBatch(items.filter(\.canArchive), in: app, perform: performArchive) { count in
      count == 1 ? String(localized: "Archived 1 item") : String(localized: "Archived \(count) items")
    }
  }

  private func performArchive(_ item: OverviewWorkItem, in app: AppModel) async -> String? {
    let host = item.host
    guard available(host, in: app) else { return offline }
    guard stillArchivable(item), shared.actions.insert(item.id).inserted else { return changed }
    defer { shared.actions.remove(item.id) }
    do {
      switch item.payload {
      case .workflow(let task):
        let updated = try await host.client.updateTask(task.id, archived: true)
        guard updated.id == task.id, updated.summary.archivedAt != nil else { return changed }
        if app.host(host.id) === host { host.applyTaskSummary(updated.summary) }
      case .session(let summary, _, _, _):
        try await host.client.archive(summary.id, subSessions: true)
      case .routine, .inboxHandOff:
        return changed
      }
      return nil
    } catch {
      return host.words(for: error) ?? error.localizedDescription
    }
  }

  private func executeBatch(
    _ items: [OverviewWorkItem], in app: AppModel,
    perform: @escaping @MainActor (OverviewWorkItem, AppModel) async -> String?,
    success: @escaping (Int) -> String
  ) {
    guard !items.isEmpty, !batchBusy else { return }
    batchBusy = true
    let owner = app.account.pairingAccount
    Task { @MainActor in
      defer { batchBusy = false }
      var failures: [OverviewBatchSummary.Failure] = []
      let tasks: [Task<OverviewBatchSummary.Failure?, Never>] = items.map { item in
        Task { @MainActor in
          guard owner.isCurrent, let reason = await perform(item, app) else { return nil }
          return OverviewBatchSummary.Failure(id: item.id, title: item.title, reason: reason)
        }
      }
      for task in tasks {
        if let failure = await task.value { failures.append(failure) }
      }
      guard owner.isCurrent else { return }
      exitEditMode()
      let summary = OverviewBatchSummary(succeeded: items.count - failures.count, failures: failures)
      if summary.isAllSucceeded {
        app.toast = Toast(message: success(summary.succeeded), action: String(localized: "OK")) {}
      } else {
        batchFailure = summary
      }
    }
  }
}
