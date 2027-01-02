import Foundation
import Observation

/// Overview and Inbox show waiting groups first, then visible unread messages.
public enum OverviewBadgeState: Equatable, Sendable {
  case waiting(Int)
  case unread(Int)
  case hidden

  public static func resolve(waitingCount: Int, threads: [InboxSenderThread], nowMs: Double) -> Self {
    if waitingCount > 0 { return .waiting(waitingCount) }
    let count = threads.reduce(0) { $0 + $1.unreadCount(nowMs: nowMs) }
    return count > 0 ? .unread(count) : .hidden
  }

  public var isWaiting: Bool {
    if case .waiting = self { return true }
    return false
  }

  public static func resolve(waitingCount: Int) -> OverviewBadgeState {
    waitingCount > 0 ? .waiting(waitingCount) : .hidden
  }

  /// Legacy compatibility overload ignoring `readyCount` so callers always stay blocking-only.
  public static func resolve(waitingCount: Int, readyCount _: Int) -> OverviewBadgeState {
    resolve(waitingCount: waitingCount)
  }

  public static func formattedCount(_ count: Int, cap: Int = 99) -> String {
    count > cap ? "\(cap)+" : "\(count)"
  }

  public var count: Int {
    switch self {
    case .waiting(let n), .unread(let n): n
    case .hidden: 0
    }
  }

  public var displayText: String? {
    switch self {
    case .waiting(let n), .unread(let n): Self.formattedCount(n)
    case .hidden: nil
    }
  }
}

/// Filter chips retained for RequestSheet scoping compatibility.
public enum InboxRequestCategory: String, CaseIterable, Hashable, Sendable {
  case all, permissions, questions, plans
}

/// Semantic kind of a waiting blocking request row in Inbox (`Needs you`).
public enum InboxRequestRowKind: Equatable, Sendable {
  case permission(PermissionRisk)
  case decision
  case question
  case plan
  case other

  public var category: InboxRequestCategory {
    switch self {
    case .permission: .permissions
    case .question: .questions
    case .plan: .plans
    case .decision, .other: .all
    }
  }

  public func matches(_ filter: InboxRequestCategory) -> Bool {
    switch filter {
    case .all: true
    case .permissions:
      if case .permission = self { true } else { false }
    case .questions: self == .question
    case .plans: self == .plan
    }
  }

  public var isDestructive: Bool {
    self == .permission(.destructive)
  }

  /// Tag tone for a blocking request row.
  public var tone: AgentInboxTone {
    isDestructive ? .danger : .wait
  }
}

/// Pure formatting helpers for single-line Inbox request titles.
public enum InboxRequestFormatter {
  /// A shell command for a row: its first line, marked where more follows, or the `whole` of it.
  public static func commandTitle(_ raw: String, whole: Bool = false) -> String {
    let command = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !whole, let end = command.firstIndex(where: \.isNewline) else { return command }
    return command[..<end].trimmingCharacters(in: .whitespaces) + " …"
  }

  /// Extracts a plan's heading from its Markdown, falling back to the first meaningful line.
  public static func planTitle(markdown: String?) -> String? {
    guard let markdown else { return nil }
    var firstNonEmpty: String?
    for rawLine in markdown.split(whereSeparator: \.isNewline) {
      let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { continue }
      if trimmed.hasPrefix("#") {
        let stripped = trimmed.drop(while: { $0 == "#" || $0 == " " })
          .trimmingCharacters(in: .whitespacesAndNewlines)
        if !stripped.isEmpty { return stripInlineMarkdown(stripped) }
      }
      if firstNonEmpty == nil {
        let plain = stripListPrefix(trimmed)
        if !plain.isEmpty { firstNonEmpty = stripInlineMarkdown(plain) }
      }
    }
    return firstNonEmpty
  }

  private static func stripListPrefix(_ line: String) -> String {
    if let match = line.firstMatch(of: #/^(?:\d{1,3}[.)]|[-*+])\s+(?:\[[ xX]\]\s+)?(.+)$/#) {
      return String(match.1).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return line
  }

  private static func stripInlineMarkdown(_ text: String) -> String {
    text.replacingOccurrences(of: "**", with: "")
      .replacingOccurrences(of: "__", with: "")
      .replacingOccurrences(of: "`", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

/// Core metadata for one waiting request row produced from a session's `sessions.requests` response.
public struct InboxRequestRow: Equatable, Sendable {
  public var entryId: String
  public var kind: InboxRequestRowKind
  public var askedAt: Double
  public var isBatchEligible: Bool
  public var isSuggestion: Bool
  public var commandTitle: String?
  public var questionText: String?
  public var planTitle: String?
  public var decisionTitle: String?

  public init(
    entryId: String, kind: InboxRequestRowKind, askedAt: Double, isBatchEligible: Bool, isSuggestion: Bool = false,
    commandTitle: String? = nil, questionText: String? = nil, planTitle: String? = nil, decisionTitle: String? = nil
  ) {
    self.entryId = entryId
    self.kind = kind
    self.askedAt = askedAt
    self.isBatchEligible = isBatchEligible
    self.isSuggestion = isSuggestion
    self.commandTitle = commandTitle
    self.questionText = questionText
    self.planTitle = planTitle
    self.decisionTitle = decisionTitle
  }

  /// Expands one session's waiting entries and workflow suggestions into one row per waiting request.
  public static func rows(
    entries: [ThreadEntry],
    askedAt: [String: Double]?,
    suggestions: [WorkflowSuggestion]?,
    hiddenEntryIds: Set<String> = [],
    fallbackAskedAt: Double
  ) -> [InboxRequestRow] {
    var out: [InboxRequestRow] = []
    for entry in entries {
      guard let mapped = map(entry: entry, askedAt: askedAt, fallbackAskedAt: fallbackAskedAt) else { continue }
      guard !hiddenEntryIds.contains(mapped.entryId) else { continue }
      out.append(mapped)
    }
    for suggestion in suggestions ?? [] {
      guard !hiddenEntryIds.contains(suggestion.id) else { continue }
      out.append(
        InboxRequestRow(
          entryId: suggestion.id, kind: .other, askedAt: suggestion.createdAt, isBatchEligible: false,
          isSuggestion: true))
    }
    return out
  }

  /// Computes chip counts across All, Permissions, Questions, and Plans.
  public static func filterCounts(for kinds: [InboxRequestRowKind]) -> [InboxRequestCategory: Int] {
    var counts: [InboxRequestCategory: Int] = [
      .all: kinds.count,
      .permissions: 0,
      .questions: 0,
      .plans: 0,
    ]
    for kind in kinds {
      switch kind {
      case .permission: counts[.permissions, default: 0] += 1
      case .question: counts[.questions, default: 0] += 1
      case .plan: counts[.plans, default: 0] += 1
      case .decision, .other: break
      }
    }
    return counts
  }

  private static func map(
    entry: ThreadEntry, askedAt: [String: Double]?, fallbackAskedAt: Double
  ) -> InboxRequestRow? {
    func mapTool(_ tool: ToolEntry, timestampKey: String, allowBatch: Bool = true) -> InboxRequestRow? {
      guard let permission = tool.permission, tool.permissionResult == nil else { return nil }
      let at = askedAt?[timestampKey] ?? fallbackAskedAt
      if permission.elicitation != nil {
        return InboxRequestRow(entryId: tool.id, kind: .other, askedAt: at, isBatchEligible: false)
      }
      if permission.questions?.isEmpty == false {
        let text = permission.questions?.first?.question ?? tool.question ?? tool.displayTitle
        return InboxRequestRow(
          entryId: tool.id, kind: .question, askedAt: at, isBatchEligible: false, questionText: text)
      }
      if let plan = permission.plan {
        return InboxRequestRow(
          entryId: tool.id, kind: .plan, askedAt: at, isBatchEligible: false,
          planTitle: InboxRequestFormatter.planTitle(markdown: plan.markdown))
      }
      let risk = tool.effectivePermissionRisk
      let command =
        tool.toolKind == .execute
        ? AskedSubject(tool).line
        : nil
      return InboxRequestRow(
        entryId: tool.id, kind: .permission(risk), askedAt: at,
        isBatchEligible: allowBatch && tool.isBatchSafePermission(),
        commandTitle: command)
    }

    switch entry {
    case .tool(let tool):
      return mapTool(tool, timestampKey: tool.id)
    case .botWorkRequest(let work) where work.waits:
      return mapTool(work.syntheticToolEntry, timestampKey: work.id, allowBatch: !work.lacksEditChanges)
    case .decision(let e) where e.isBlockingWaiting:
      return InboxRequestRow(
        entryId: e.id, kind: .decision, askedAt: askedAt?[e.id] ?? e.at ?? fallbackAskedAt, isBatchEligible: false,
        decisionTitle: e.title.isEmpty ? nil : e.title)
    case .fileAccess(let e) where e.isWaitingTool:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .settingsChange(let e) where e.asked && e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .surfaceAccess(let e) where e.decision == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .deviceAccess(let e) where e.decision == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .mcpChange(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .extensionChange(let e) where e.waits:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .botChange(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .botTargetAccess(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .botSshAccess(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .sshAccess(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .sshExec(let e) where e.phase == .pendingExec:
      return InboxRequestRow(
        entryId: "\(e.id):exec", kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .sshExec(let e) where e.phase == .pendingRollout:
      return InboxRequestRow(
        entryId: "\(e.id):rollout", kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .routineChange(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .projectHooks(let e) where e.decision == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .memory(let e) where (e.layer == .global || e.layer == .bot) && e.status == .proposed:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .controlAsk(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .hostRequest(let e) where e.answer == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .marketPublish(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .problemReport(let e) where e.outcome == nil:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    case .genui(let e) where e.status == .waiting:
      return InboxRequestRow(
        entryId: e.id, kind: .other, askedAt: askedAt?[e.id] ?? fallbackAskedAt, isBatchEligible: false)
    default:
      // Non-blocking project MCP cards and answered entries are excluded from Inbox waiting rows.
      return nil
    }
  }
}

// MARK: - Multi-Host Agent Inbox State, Sorting & Day-Bucketing

/// One `AgentInboxItem` tagged with the paired host it lives on.
public struct ScopedAgentInboxItem: Equatable, Hashable, Sendable, Identifiable {
  public var hostId: String
  public var item: AgentInboxItem

  public var id: String { "\(hostId)/\(item.id)" }

  public init(hostId: String, item: AgentInboxItem) {
    self.hostId = hostId
    self.item = item
  }
}

/// Identifies one Inbox sender scoped to the computer it lives on.
public struct ScopedInboxSender: Hashable, Sendable, Identifiable {
  public var hostId: String
  public var sender: AgentInboxSender

  public var id: String { "\(hostId)/\(sender.kind.rawValue):\(sender.id)" }

  public init(hostId: String, sender: AgentInboxSender) {
    self.hostId = hostId
    self.sender = sender
  }
}

/// Indicator dot shown on the Inbox tab icon: orange when an unmuted hand-off waits,
/// else blue when an unmuted message is unread, else none. Never displays a count.
public enum InboxTabDot: Equatable, Hashable, Sendable {
  case none
  case unread
  case waiting
}

/// A single wake-up for all hosts. A sleeping device can miss a deadline, so foregrounding
/// also publishes the current wall time and discards any expired deadlines.
@MainActor @Observable
public final class InboxDeferralClock {
  public private(set) var nowMs: Double
  private let now: () -> Double
  private let schedule: (Double, @escaping @MainActor () -> Void) -> () -> Void
  @ObservationIgnored private var deadlines: [Double] = []
  @ObservationIgnored private var cancel: (() -> Void)?

  public init(
    now: @escaping () -> Double = { Date.now.timeIntervalSince1970 * 1000 },
    schedule: @escaping (Double, @escaping @MainActor () -> Void) -> () -> Void
  ) {
    self.now = now
    self.schedule = schedule
    nowMs = now()
  }

  public func update(_ state: AgentInboxReducerState) {
    let updated = state.items.values.compactMap { $0.item.status == .open ? state.localDeadline($0) : nil }
    guard updated != deadlines else { return }
    deadlines = updated
    reschedule()
  }

  public func reschedule() {
    cancel?()
    cancel = nil
    let time = now()
    nowMs = time
    guard let next = deadlines.lazy.filter({ $0.isFinite && $0 > time }).min() else { return }
    cancel = schedule(next - time) { [weak self] in self?.reschedule() }
  }
}

/// Pure read-state tracker for an open Inbox message page:
/// - Marks only the read target (one message or an unpinned sender) while visible and active.
/// - Does not mark newly arrived messages read while the app is backgrounded or the page is obscured;
///   marks them once the app returns to the foreground and the page is visible.
/// - Preserves an explicit "Mark as unread" action when staying on the page (e.g. iPad split view)
///   until a newer message arrives or the user switches senders.
/// - Avoids retry loops if a `markRead` RPC fails and rolls back while staying on the same page.
public struct InboxDetailReadTracker: Equatable, Sendable {
  public private(set) var activeSender: ScopedInboxSender?
  public private(set) var suppressedLatestItemId: String?
  private var attemptedUnreadIds: Set<String> = []

  public init() {}

  /// Resets sender tracking (e.g. when navigating to a new route).
  public mutating func reset() {
    activeSender = nil
    suppressedLatestItemId = nil
    attemptedUnreadIds.removeAll()
  }

  /// Records that the user explicitly tapped "Mark as unread" while on this page.
  public mutating func didMarkUnread(sender: ScopedInboxSender, latestItemId: String) {
    activeSender = sender
    suppressedLatestItemId = latestItemId
    attemptedUnreadIds.removeAll()
  }

  public mutating func automaticReads(
    thread: InboxSenderThread?, isPageVisible: Bool, isAppForeground: Bool
  ) -> [ScopedAgentInboxItem] {
    guard shouldAutoMarkSenderRead(thread: thread, isPageVisible: isPageVisible, isAppForeground: isAppForeground),
      let thread
    else { return [] }
    return thread.allItems.filter(\.unread).map { ScopedAgentInboxItem(hostId: thread.hostId, item: $0) }
  }

  /// Evaluates whether the visible read target should be marked as read right now.
  public mutating func shouldAutoMarkSenderRead(
    thread: InboxSenderThread?,
    isPageVisible: Bool,
    isAppForeground: Bool
  ) -> Bool {
    guard isPageVisible, isAppForeground else {
      attemptedUnreadIds.removeAll()
      return false
    }
    guard let thread else { return false }
    let scoped = thread.scopedSender
    if activeSender != scoped {
      activeSender = scoped
      suppressedLatestItemId = nil
      attemptedUnreadIds.removeAll()
    }
    let unreadIds = Set(thread.allItems.filter(\.unread).map(\.id))
    guard !unreadIds.isEmpty else {
      attemptedUnreadIds.removeAll()
      return false
    }
    if let suppressed = suppressedLatestItemId {
      if thread.latest.id == suppressed {
        return false
      }
      suppressedLatestItemId = nil
    }
    if unreadIds.isSubset(of: attemptedUnreadIds) {
      return false
    }
    attemptedUnreadIds.formUnion(unreadIds)
    return true
  }
}

/// One row in the Inbox list: all messages from a single sender on one computer, newest first.
public struct InboxSenderThread: Equatable, Identifiable, Sendable {
  public var hostId: String
  public var sender: AgentInboxSender
  public var latest: AgentInboxItem
  public var earlier: [AgentInboxItem]
  public var isMuted: Bool
  /// False when the host did not return `muted` in `agentInbox.list` (older host).
  public var supportsSenderActions: Bool
  public var clockOffset: Double

  public var id: String { ScopedInboxSender(hostId: hostId, sender: sender).id }
  public var scopedSender: ScopedInboxSender { ScopedInboxSender(hostId: hostId, sender: sender) }
  public var allItems: [AgentInboxItem] { [latest] + earlier }

  /// Newest open, non-deferred `hand_off` item for an unmuted sender, even when a newer report followed it.
  public func waitingMessage(nowMs: Double = Date.now.timeIntervalSince1970 * 1000) -> AgentInboxItem? {
    guard !isMuted else { return nil }
    return allItems.first { $0.kind == .handOff && $0.status == .open && !$0.isDeferred(nowMs: nowMs - clockOffset) }
  }

  /// True when tapping a Bot thread should go straight to its chat instead of a message page.
  public var opensBotPage: Bool { inboxRoute() == nil }

  /// True when an unmuted, non-deferred `hand_off` item is still open and waiting for the user.
  public var hasWaitingHandOff: Bool {
    waitingMessage() != nil
  }

  public func indicator(nowMs: Double) -> InboxTabDot {
    guard !isMuted else { return .none }
    if waitingMessage(nowMs: nowMs) != nil { return .waiting }
    return unreadCount(nowMs: nowMs) > 0 ? .unread : .none
  }

  fileprivate func unreadCount(nowMs: Double) -> Int {
    isMuted ? 0 : allItems.count { $0.unread && !$0.isDeferred(nowMs: nowMs - clockOffset) }
  }

  /// True when this sender has any unread message and is neither muted nor waiting on a hand-off.
  public var hasUnread: Bool {
    indicator(nowMs: Date.now.timeIntervalSince1970 * 1000) == .unread
  }

  /// True when the newest message is an unread failure from an unmuted sender (styled in red).
  public var isUnreadFailure: Bool {
    !isMuted && latest.kind == .failed && latest.unread
  }

  /// Ordering timestamp across all computers (newest message or reply first; reading does not jump).
  public var sortTimestamp: Double {
    max(latest.createdAt, latest.done?.at ?? 0)
  }

  public init(
    hostId: String,
    sender: AgentInboxSender,
    latest: AgentInboxItem,
    earlier: [AgentInboxItem],
    isMuted: Bool,
    supportsSenderActions: Bool,
    clockOffset: Double = 0
  ) {
    self.hostId = hostId
    self.sender = sender
    self.latest = latest
    self.earlier = earlier
    self.isMuted = isMuted
    self.supportsSenderActions = supportsSenderActions
    self.clockOffset = clockOffset
  }
}

/// One original read time per exact version, without message contents.
public struct InboxReadCache {
  private let key: String
  private let defaults: UserDefaults
  public init(site: String, account: String?, hostId: String, defaults: UserDefaults = .standard) {
    key = "inbox.read.\(site).\(hostId).\(account ?? "")"
    self.defaults = defaults
  }
  fileprivate var saved: [String: [String: Date]] {
    get { defaults.dictionary(forKey: key) as? [String: [String: Date]] ?? [:] }
    nonmutating set { defaults.set(newValue.isEmpty ? nil : newValue, forKey: key) }
  }
  public var isEmpty: Bool { saved.isEmpty }

  fileprivate func version(_ item: AgentInboxItem) -> String {
    "\(item.updatedAt).\(PendingSend.fingerprint(item.answerTarget))"
  }

  public func discard(_ id: String) {
    if saved[id] != nil { saved[id] = nil }
  }

  public func received(_ event: AgentInboxChangedEvent) {
    if event.allRead == true { saved = [:] }
    if let id = event.removedId ?? event.item.flatMap({ $0.unread ? nil : $0.id }) { discard(id) }
  }
}

/// Pure multi-host state reducer for non-blocking `agentInbox` items, sender grouping, and muted senders.
public struct AgentInboxReducerState: Equatable, Sendable {
  /// Items keyed by `"\(hostId)/\(item.id)"`.
  public var items: [String: ScopedAgentInboxItem]
  private struct LocalRead: Equatable, Sendable {
    enum Phase: Equatable, Sendable { case sending, deferred, confirmed, unverified }
    let original: ScopedAgentInboxItem
    let through: Date
    let senderReadThrough: Date?
    let token = UUID()
    var phase: Phase = .sending

    func matches(_ incoming: AgentInboxItem) -> Bool {
      phase != .unverified && incoming.unread == original.item.unread && incoming.updatedAt == original.item.updatedAt
        && incoming.answerTarget == original.item.answerTarget
    }
  }
  private var localReads: [String: LocalRead] = [:]
  var pendingItemActions: [String: PendingItemAction] = [:]
  private struct AllReadBatch: Equatable, Sendable {
    let token = UUID()
    let notifications: InboxReadNotifications
    let reads: Set<UUID>
    var earlier: Set<UUID>
    var confirmed = false
  }
  private var allReadBatches: [String: AllReadBatch] = [:]
  /// The RPC and the ordered stream can reach the main actor in either order.
  private var allReadMarks: [String: UUID] = [:]
  /// Hosts whose Inbox list is current for this connection.
  public var loadedHosts: Set<String>
  /// Milliseconds added to each computer's clock to get device time.
  public var clockOffsets: [String: Double] = [:]

  fileprivate func localDeadline(_ scoped: ScopedAgentInboxItem) -> Double? {
    scoped.item.laterAt.map { $0 + (clockOffsets[scoped.hostId] ?? 0) }
  }
  /// A receipt can arrive before the first full list can rule out unread siblings.
  var readsBeforeFirstList: [String: [String: Date]] = [:]
  /// Muted senders per host, populated from `agentInbox.list` / `agentInbox.changed` / `agentInbox.mute`.
  public var mutedByHost: [String: Set<AgentInboxSender>]
  /// Hosts whose `agentInbox.list` or `agentInbox.changed` included `muted`, indicating sender-action support.
  public var supportsSenderActionsHosts: Set<String>
  /// Keep the reservation until the RPC returns, even if a host event closes or replaces the item.
  private struct PendingReply: Equatable, Sendable {
    let token = UUID()
    let startedAt = Date.now
    var valid = true
  }
  private var pendingReplies: [String: PendingReply] = [:]

  public init(
    items: [String: ScopedAgentInboxItem] = [:],
    loadedHosts: Set<String> = [],
    mutedByHost: [String: Set<AgentInboxSender>] = [:],
    supportsSenderActionsHosts: Set<String> = []
  ) {
    self.items = items
    self.loadedHosts = loadedHosts
    self.mutedByHost = mutedByHost
    self.supportsSenderActionsHosts = supportsSenderActionsHosts
  }

  /// Replaces every item belonging to `hostId` with the fresh list from `agentInbox.list`.
  /// When `muted` is non-nil, records the host's muted senders and marks sender actions supported;
  /// when `muted` is nil, treats the host as an older version without mute/remove support.
  public mutating func applyList(hostId: String, items newItems: [AgentInboxItem], muted: [AgentInboxSender]?) {
    applyRefresh(hostId: hostId, response: AgentInboxListResponse(items: newItems, muted: muted), since: self)
  }

  /// Keep changes received during the request. A local read can be confirmed by an event
  /// without changing the visible item, so compare its reservation too.
  public mutating func applyRefresh(
    hostId: String, response: AgentInboxListResponse, since start: Self, offline: InboxReadCache? = nil
  ) {
    var refreshed = items.filter { $0.value.hostId != hostId }
    for item in response.items {
      let scoped = ScopedAgentInboxItem(hostId: hostId, item: item)
      if start.items[scoped.id] != nil && items[scoped.id] == nil { continue }
      refreshed[scoped.id] = scoped
    }
    for (key, current) in items where current.hostId == hostId {
      let next = refreshed[key]?.item
      if current != start.items[key] || localReads[key]?.token != start.localReads[key]?.token {
        refreshed[key] = current
      } else if let next, next.unread, !current.item.unread,
        current.item.createdAt == next.createdAt, current.item.updatedAt > next.updatedAt
      {
        // A reconnect list may predate a read already confirmed on this device.
        refreshed[key] = current
      } else if let read = localReads[key] {
        if let next, read.matches(next) {
          refreshed[key] = current
          if read.phase == .deferred { localReads[key]?.phase = .confirmed }
        } else {
          localReads[key] = nil
        }
      }
      checkPendingReply(key: key, next: refreshed[key]?.item)
    }
    items = refreshed
    if let offline, !offline.isEmpty {
      var saved = offline.saved
      let listed = Set(response.items.filter { saved[$0.id] != nil })
      for (id, versions) in saved {
        let key = "\(hostId)/\(id)"
        if localReads[key] != nil { continue }
        if let item = items[key], item.item.unread, listed.contains(item.item),
          let through = versions[offline.version(item.item)]
        {
          markRead(item, through: through)
          localReads[key]?.phase = .confirmed
        } else {
          saved[id] = nil
        }
      }
      offline.saved = saved
    }
    loadedHosts.insert(hostId)
    readsBeforeFirstList[hostId] = nil
    guard mutedByHost[hostId] == start.mutedByHost[hostId] else { return }
    if let muted = response.muted {
      mutedByHost[hostId] = Set(muted)
      supportsSenderActionsHosts.insert(hostId)
    } else {
      mutedByHost.removeValue(forKey: hostId)
      supportsSenderActionsHosts.remove(hostId)
    }
  }

  /// Legacy overload for callers without muted sender info (older host behavior).
  public mutating func applyList(hostId: String, items newItems: [AgentInboxItem]) {
    applyList(hostId: hostId, items: newItems, muted: nil)
  }

  func pendingReadDates(hostId: String, item: AgentInboxItem) -> (through: Date, sender: Date?)? {
    guard let read = localReads["\(hostId)/\(item.id)"], read.phase != .unverified,
      read.original.item.sessionId == item.sessionId, read.original.item.createdAt == item.createdAt
    else { return nil }
    return (read.through, read.senderReadThrough)
  }

  /// Capture the original action time before an event or receipt consumes its reservation.
  public func notificationCutoff(hostId: String, item: AgentInboxItem, through: Date = .now) -> Date? {
    let key = "\(hostId)/\(item.id)"
    guard let current = items[key]?.item else { return loadedHosts.contains(hostId) ? nil : through }
    guard current.sessionId == item.sessionId, current.createdAt == item.createdAt else { return nil }
    if item.laterAt != nil || item.isArchivedInInbox {
      if let action = pendingItemActions[key] { return action.through }
      if item.laterAt != current.laterAt || item.isArchivedInInbox != current.isArchivedInInbox { return through }
    }
    if let read = pendingReadDates(hostId: hostId, item: item) { return read.through }
    guard current.unread else { return nil }
    return pendingReplies[key]?.startedAt ?? through
  }

  func hasOutstandingRead(_ scoped: ScopedAgentInboxItem) -> Bool {
    scoped.item.unread || localReads[scoped.id] != nil
  }

  /// A failed action cannot confirm a separate read that was already in flight.
  public mutating func rollbackItemAction(hostId: String, expected: AgentInboxItem, previous: AgentInboxItem) {
    let key = "\(hostId)/\(expected.id)"
    guard items[key]?.item == expected else { return }
    if !previous.unread, let read = localReads[key] {
      items[key]?.item = previous
      if read.phase != .unverified { deferRead(read.original) }
    } else {
      replaceItem(hostId: hostId, expected: expected, with: previous)
    }
  }

  /// Returns true for a host-wide read from another device. A local read only covers its snapshot.
  @discardableResult
  public mutating func applyEvent(hostId: String, event: AgentInboxChangedEvent) -> Bool {
    if let muted = event.muted {
      mutedByHost[hostId] = Set(muted)
      supportsSenderActionsHosts.insert(hostId)
    }
    let readWholeHost = event.allRead == true && !consumeAllReadEvent(hostId: hostId)
    if readWholeHost {
      clearPendingReads(hostId: hostId)
      for (key, scoped) in items where scoped.hostId == hostId && scoped.item.unread {
        var copy = scoped
        copy.item.unread = false
        items[key] = copy
      }
    }
    if let removedId = event.removedId, !removedId.isEmpty {
      let key = "\(hostId)/\(removedId)"
      checkPendingReply(key: key, next: nil)
      localReads[key] = nil
      items.removeValue(forKey: key)
    }
    if let item = event.item {
      let scoped = ScopedAgentInboxItem(hostId: hostId, item: item)
      if localReads[scoped.id]?.matches(item) == true { return readWholeHost }
      localReads[scoped.id] = nil
      checkPendingReply(key: scoped.id, next: item)
      items[scoped.id] = scoped
    }
    return readWholeHost
  }

  /// A notification or review link identifies a message, not the sender's newest post.
  public func messageThread(hostId: String, itemId: String, sessionId: String?) -> InboxSenderThread? {
    guard let scoped = items["\(hostId)/\(itemId)"], scoped.hostId == hostId, scoped.item.id == itemId,
      sessionId == nil || scoped.item.sessionId == sessionId
    else { return nil }
    return InboxSenderThread(
      hostId: hostId, sender: scoped.item.resolvedSender, latest: scoped.item, earlier: [],
      isMuted: false, supportsSenderActions: false, clockOffset: clockOffsets[hostId] ?? 0)
  }

  public func isSending(hostId: String, itemId: String) -> Bool {
    let key = "\(hostId)/\(itemId)"
    return pendingReplies[key] != nil || pendingItemActions[key] != nil
  }

  /// Reserve only the exact message the user saw. Read receipts do not change that message.
  public mutating func beginReply(hostId: String, item: AgentInboxItem) -> UUID? {
    let key = "\(hostId)/\(item.id)"
    guard pendingReplies[key] == nil, !item.isArchivedInInbox, item.autoArchiveSummary != true,
      items[key]?.item.answerTarget == item.answerTarget
    else { return nil }
    let pending = PendingReply()
    pendingReplies[key] = pending
    return pending.token
  }

  private mutating func checkPendingReply(key: String, next: AgentInboxItem?) {
    guard pendingReplies[key] != nil else { return }
    guard let previous = items[key]?.item, let next,
      (previous.status == .open && next.status == .done) || previous.answerTarget == next.answerTarget
    else {
      pendingReplies[key]?.valid = false
      return
    }
  }

  public func isCurrentReply(hostId: String, itemId: String, token: UUID) -> Bool {
    guard let pending = pendingReplies["\(hostId)/\(itemId)"] else { return false }
    return pending.valid && pending.token == token
  }

  /// A late completion from a removed host must not release a new pairing's request.
  public mutating func finishReply(hostId: String, itemId: String, token: UUID) {
    let key = "\(hostId)/\(itemId)"
    if pendingReplies[key]?.token == token { pendingReplies[key] = nil }
  }

  /// An event can arrive before the receipt. Only the original question and its own confirmed
  /// answer can consume a draft, and a later reopen or removal takes precedence.
  public mutating func settleAnswer(
    hostId: String, token: UUID, submitted: AgentInboxItem, answer: AgentInboxAnswer, result: AgentInboxItem
  ) -> Bool {
    guard isCurrentReply(hostId: hostId, itemId: submitted.id, token: token),
      submitted.status == .open, result.status == .done, result.done?.answer == answer,
      let current = items["\(hostId)/\(submitted.id)"]?.item
    else { return false }
    var expected = submitted
    expected.status = .done
    expected.laterAt = nil
    expected.done = result.done
    guard expected.answerTarget == result.answerTarget else { return false }
    if current.status == .done { return current.answerTarget == result.answerTarget }
    guard current.answerTarget == submitted.answerTarget else { return false }
    applyEvent(hostId: hostId, event: AgentInboxChangedEvent(item: result))
    return true
  }

  /// Removes every item and muted state belonging to a removed/unpaired host.
  public mutating func removeHost(_ hostId: String) {
    items = items.filter { $0.value.hostId != hostId }
    clearPendingReads(hostId: hostId)
    loadedHosts.remove(hostId)
    clockOffsets[hostId] = nil
    readsBeforeFirstList[hostId] = nil
    pendingItemActions = pendingItemActions.filter { !$0.key.hasPrefix("\(hostId)/") }
    pendingReplies = pendingReplies.filter { !$0.key.hasPrefix("\(hostId)/") }
    mutedByHost.removeValue(forKey: hostId)
    supportsSenderActionsHosts.remove(hostId)
  }

  public func supportsSenderActions(on hostId: String) -> Bool {
    supportsSenderActionsHosts.contains(hostId)
  }

  public func isMuted(hostId: String, sender: AgentInboxSender) -> Bool {
    mutedByHost[hostId]?.contains(sender) == true
  }

  /// Updates the local muted set for a host (used by optimistic mute/unmute).
  public mutating func setMuted(hostId: String, sender: AgentInboxSender, muted: Bool) {
    var set = mutedByHost[hostId] ?? []
    if muted {
      set.insert(sender)
    } else {
      set.remove(sender)
    }
    mutedByHost[hostId] = set
  }

  /// Removes all local items of a sender and returns the removed snapshot for rollback or undo.
  @discardableResult
  public mutating func removeSender(hostId: String, sender: AgentInboxSender) -> [AgentInboxItem] {
    var removed: [AgentInboxItem] = []
    for (key, scoped) in items where scoped.hostId == hostId && scoped.item.resolvedSender == sender {
      removed.append(scoped.item)
      items.removeValue(forKey: key)
      localReads.removeValue(forKey: key)
    }
    return removed
  }

  /// Undo must not roll a live update back to the snapshot taken before removal.
  public mutating func restoreItems(hostId: String, items restored: [AgentInboxItem]) {
    for item in restored {
      let scoped = ScopedAgentInboxItem(hostId: hostId, item: item)
      if items[scoped.id] == nil { items[scoped.id] = scoped }
    }
  }

  /// Replaces a single message only when the local copy still matches `expected`, so a rollback
  /// or late RPC response cannot overwrite a newer live event or resurrect a removed message.
  @discardableResult
  public mutating func replaceItem(hostId: String, expected: AgentInboxItem, with next: AgentInboxItem) -> Bool {
    let key = "\(hostId)/\(expected.id)"
    guard next.id == expected.id, items[key]?.item == expected else { return false }
    localReads[key] = nil
    checkPendingReply(key: key, next: next)
    items[key] = ScopedAgentInboxItem(hostId: hostId, item: next)
    return true
  }

  /// Returns all currently unread items across all hosts (or a single host) for rollback snapshots.
  public func unreadItems(hostId: String? = nil) -> [ScopedAgentInboxItem] {
    items.values.filter { scoped in
      if let hostId, scoped.hostId != hostId { return false }
      return scoped.item.unread
    }
  }

  /// Returns whether a scoped item should appear in `senderThreads()`, `senderThread()`, and
  /// `tabDot`. Excludes explicitly archived messages as well as messages whose session or workflow
  /// task is archived — except auto-archive summaries (`autoArchiveSummary == true`), which stay
  /// visible in Inbox so the user can read the summary and open the original session.
  public func isVisibleInInbox(
    _ scoped: ScopedAgentInboxItem,
    isSessionArchived: (_ hostId: String, _ sessionId: String) -> Bool = { _, _ in false },
    isTaskArchived: (_ hostId: String, _ taskId: String) -> Bool = { _, _ in false },
    taskIdForSession: (_ hostId: String, _ sessionId: String) -> String? = { _, _ in nil },
    taskOwnerForSession: (_ hostId: String, _ sessionId: String, _ hintedTaskId: String?) -> InboxTaskOwner? = {
      _, _, _ in nil
    }
  ) -> Bool {
    let item = scoped.item
    if item.isArchivedInInbox { return false }
    if item.autoArchiveSummary != true {
      if isSessionArchived(scoped.hostId, item.sessionId) { return false }
      if item.resolvedSender.kind == .session,
        item.resolvedSender.id != item.sessionId,
        isSessionArchived(scoped.hostId, item.resolvedSender.id)
      {
        return false
      }
    }
    let hintedTaskId =
      item.taskId
      ?? (item.resolvedSender.kind == .task ? item.resolvedSender.id : nil)
      ?? taskIdForSession(scoped.hostId, item.sessionId)
    if let owner = taskOwnerForSession(scoped.hostId, item.sessionId, hintedTaskId) {
      if !owner.taskId.isEmpty, isTaskArchived(owner.hostId, owner.taskId) {
        return false
      }
    } else if let hintedTaskId, !hintedTaskId.isEmpty, isTaskArchived(scoped.hostId, hintedTaskId) {
      return false
    }
    return true
  }

  /// Groups visible messages across all computers into one row per sender, newest first.
  /// Both open and non-archived done messages stay; older hosts group by `botId`/`routineId`/`taskId`/`sessionId`.
  public func senderThreads(
    isSessionArchived: (_ hostId: String, _ sessionId: String) -> Bool = { _, _ in false },
    isTaskArchived: (_ hostId: String, _ taskId: String) -> Bool = { _, _ in false },
    taskIdForSession: (_ hostId: String, _ sessionId: String) -> String? = { _, _ in nil },
    taskOwnerForSession: (_ hostId: String, _ sessionId: String, _ hintedTaskId: String?) -> InboxTaskOwner? = {
      _, _, _ in nil
    }
  ) -> [InboxSenderThread] {
    let visible = items.values.filter {
      isVisibleInInbox(
        $0,
        isSessionArchived: isSessionArchived,
        isTaskArchived: isTaskArchived,
        taskIdForSession: taskIdForSession,
        taskOwnerForSession: taskOwnerForSession
      )
    }
    let grouped = Dictionary(grouping: visible) { scoped in
      ScopedInboxSender(hostId: scoped.hostId, sender: scoped.item.resolvedSender)
    }
    return grouped.compactMap { scopedSender, entries -> InboxSenderThread? in
      let sorted = entries.map(\.item).sorted { a, b in
        if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return a.id > b.id
      }
      guard let latest = sorted.first else { return nil }
      return InboxSenderThread(
        hostId: scopedSender.hostId,
        sender: scopedSender.sender,
        latest: latest,
        earlier: Array(sorted.dropFirst()),
        isMuted: isMuted(hostId: scopedSender.hostId, sender: scopedSender.sender),
        supportsSenderActions: supportsSenderActions(on: scopedSender.hostId),
        clockOffset: clockOffsets[scopedSender.hostId] ?? 0
      )
    }
    .sorted { a, b in
      if a.sortTimestamp != b.sortTimestamp { return a.sortTimestamp > b.sortTimestamp }
      return a.id < b.id
    }
  }

  /// Looks up one visible sender thread by host and sender.
  public func senderThread(
    hostId: String,
    sender: AgentInboxSender,
    isSessionArchived: (_ hostId: String, _ sessionId: String) -> Bool = { _, _ in false },
    isTaskArchived: (_ hostId: String, _ taskId: String) -> Bool = { _, _ in false },
    taskIdForSession: (_ hostId: String, _ sessionId: String) -> String? = { _, _ in nil },
    taskOwnerForSession: (_ hostId: String, _ sessionId: String, _ hintedTaskId: String?) -> InboxTaskOwner? = {
      _, _, _ in nil
    }
  ) -> InboxSenderThread? {
    let matching = items.values
      .filter {
        $0.hostId == hostId
          && $0.item.resolvedSender == sender
          && isVisibleInInbox(
            $0,
            isSessionArchived: isSessionArchived,
            isTaskArchived: isTaskArchived,
            taskIdForSession: taskIdForSession,
            taskOwnerForSession: taskOwnerForSession
          )
      }
      .map(\.item)
      .sorted { a, b in
        if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return a.id > b.id
      }
    guard let latest = matching.first else { return nil }
    return InboxSenderThread(
      hostId: hostId,
      sender: sender,
      latest: latest,
      earlier: Array(matching.dropFirst()),
      isMuted: isMuted(hostId: hostId, sender: sender),
      supportsSenderActions: supportsSenderActions(on: hostId),
      clockOffset: clockOffsets[hostId] ?? 0
    )
  }

  /// Inbox tab dot state across visible items: orange when an unmuted, non-deferred hand-off
  /// waits, else blue when something is unread.
  public func tabDot(
    nowMs: Double = Date.now.timeIntervalSince1970 * 1000,
    isSessionArchived: (_ hostId: String, _ sessionId: String) -> Bool = { _, _ in false },
    isTaskArchived: (_ hostId: String, _ taskId: String) -> Bool = { _, _ in false },
    taskIdForSession: (_ hostId: String, _ sessionId: String) -> String? = { _, _ in nil },
    taskOwnerForSession: (_ hostId: String, _ sessionId: String, _ hintedTaskId: String?) -> InboxTaskOwner? = {
      _, _, _ in nil
    }
  ) -> InboxTabDot {
    var anyUnread = false
    for scoped in items.values {
      guard
        isVisibleInInbox(
          scoped,
          isSessionArchived: isSessionArchived,
          isTaskArchived: isTaskArchived,
          taskIdForSession: taskIdForSession,
          taskOwnerForSession: taskOwnerForSession
        )
      else { continue }
      let sender = scoped.item.resolvedSender
      guard !isMuted(hostId: scoped.hostId, sender: sender) else { continue }
      if scoped.item.isDeferred(nowMs: nowMs - (clockOffsets[scoped.hostId] ?? 0)) { continue }
      if scoped.item.kind == .handOff && scoped.item.status == .open { return .waiting }
      if scoped.item.unread {
        anyUnread = true
      }
    }
    return anyUnread ? .unread : .none
  }

  /// Inbox tab dot state when session/task archive context is not supplied.
  public var tabDot: InboxTabDot {
    tabDot()
  }

  public mutating func clearPendingReads(hostId: String) {
    cancelMarkAllRead(hostId: hostId)
    localReads = localReads.filter { $0.value.original.hostId != hostId }
  }

  public mutating func markRead(
    _ snapshot: ScopedAgentInboxItem, senderReadThrough: Date? = nil, through: Date = .now
  ) {
    guard snapshot.item.unread, items[snapshot.id] == snapshot else { return }
    localReads[snapshot.id] = LocalRead(
      original: snapshot, through: senderReadThrough ?? through, senderReadThrough: senderReadThrough)
    items[snapshot.id]?.item.unread = false
  }

  public func pendingReadToken(for snapshot: ScopedAgentInboxItem) -> UUID? {
    guard let read = localReads[snapshot.id], read.original == snapshot else { return nil }
    return read.token
  }

  /// Retry only after a host list confirms the same unread version.
  public mutating func deferRead(_ snapshot: ScopedAgentInboxItem, retry: Bool = true, offline: InboxReadCache? = nil) {
    guard let read = localReads[snapshot.id], read.original == snapshot else { return }
    localReads[snapshot.id]?.phase = retry ? .deferred : .unverified
    guard let offline else { return }
    offline.saved[snapshot.item.id] = retry ? [offline.version(snapshot.item): read.through] : nil
  }

  public func hasDeferredReads(hostId: String) -> Bool {
    readsBeforeFirstList[hostId]?.isEmpty == false
      || localReads.values.contains { $0.original.hostId == hostId && $0.phase == .deferred }
  }

  public mutating func takeDeferredReads(hostId: String) -> [AgentInboxItem] {
    var retry: [AgentInboxItem] = []
    for (key, read) in localReads where read.original.hostId == hostId && read.phase == .confirmed {
      localReads[key]?.phase = .sending
      retry.append(read.original.item)
    }
    return retry
  }

  @discardableResult
  public mutating func finishRead(_ snapshot: ScopedAgentInboxItem) -> Bool {
    guard localReads[snapshot.id]?.original == snapshot else { return false }
    localReads.removeValue(forKey: snapshot.id)
    return true
  }

  /// A late batch failure only owns the unread bit of the version it changed.
  @discardableResult
  public mutating func restoreUnread(_ snapshot: ScopedAgentInboxItem) -> Bool {
    // The single read failed first. Keep the optimistic state until the covering batch settles.
    if let token = pendingReadToken(for: snapshot), allReadBatches[snapshot.hostId]?.earlier.remove(token) != nil {
      return false
    }
    var expected = snapshot
    expected.item.unread = false
    guard finishRead(snapshot), items[snapshot.id] == expected else { return false }
    items[snapshot.id]?.item.unread = true
    return true
  }

  /// Optimistically marks all unread items read across all hosts (or a specific host),
  /// returning the set of host ids that had unread items modified.
  @discardableResult
  public mutating func markAllRead(hostId: String? = nil, through: Date = .now) -> Set<String> {
    var affected: Set<String> = []
    for scoped in items.values {
      if let hostId, scoped.hostId != hostId { continue }
      guard scoped.item.unread else { continue }
      markRead(scoped, through: through)
      affected.insert(scoped.hostId)
    }
    return affected
  }

  public func pendingMarkAllRead(hostId: String) -> UUID? { allReadBatches[hostId]?.token ?? allReadMarks[hostId] }

  private func readTokens(on hostId: String) -> Set<UUID> {
    Set(localReads.values.compactMap { $0.original.hostId == hostId ? $0.token : nil })
  }

  /// A successful batch also confirms earlier reads. A later read of the same item has its own token.
  public mutating func beginMarkAllRead(hostId: String, through: Date = .now) -> UUID? {
    guard pendingMarkAllRead(hostId: hostId) == nil else { return nil }
    let notifications = notificationsForMarkAllRead(hostId: hostId, through: through)
    let earlier = readTokens(on: hostId)
    guard markAllRead(hostId: hostId, through: through).contains(hostId) else { return nil }
    let batch = AllReadBatch(notifications: notifications, reads: readTokens(on: hostId), earlier: earlier)
    allReadBatches[hostId] = batch
    allReadMarks[hostId] = batch.token
    return batch.token
  }

  /// No event after the answer in the stream can be the local allRead, even if its event was lost.
  public mutating func markAllReadAnswered(hostId: String, mark: UUID) {
    if allReadMarks[hostId] == mark { allReadMarks[hostId] = nil }
  }

  private mutating func consumeAllReadEvent(hostId: String) -> Bool {
    guard allReadMarks.removeValue(forKey: hostId) != nil else { return false }
    allReadBatches[hostId]?.confirmed = true
    return true
  }

  /// A missing result is a failure unless the host's event has already confirmed the read.
  @discardableResult
  public mutating func finishMarkAllRead(
    hostId: String, token: UUID, count: Int?, marked: Bool = false
  ) -> InboxReadNotifications? {
    guard let batch = allReadBatches[hostId], batch.token == token else { return nil }
    allReadBatches[hostId] = nil
    let confirmed = batch.confirmed || count != nil
    if !marked || (count ?? 0) == 0 { allReadMarks[hostId] = nil }
    for read in localReads.values where batch.reads.contains(read.token) {
      if confirmed {
        finishRead(read.original)
      } else if !batch.earlier.contains(read.token) {
        restoreUnread(read.original)
      }
    }
    return confirmed ? deferRoutinesUntilListed(batch.notifications, hostId: hostId) : nil
  }

  public mutating func cancelMarkAllRead(hostId: String) {
    if let token = pendingMarkAllRead(hostId: hostId) {
      finishMarkAllRead(hostId: hostId, token: token, count: nil)
    }
    allReadMarks[hostId] = nil
  }

  /// Open non-blocking messages: non-deferred newest first (`createdAt` desc), followed by
  /// `Later`-deferred items ordered by earliest `laterAt` first so newly deferred items land at the end.
  public func openItems(nowMs: Double = Date.now.timeIntervalSince1970 * 1000) -> [ScopedAgentInboxItem] {
    items.values
      .filter { $0.item.status == .open }
      .sorted { lhs, rhs in
        let a = lhs.item
        let b = rhs.item
        let aLater = localDeadline(lhs) ?? -Double.infinity
        let bLater = localDeadline(rhs) ?? -Double.infinity
        if (aLater > nowMs) != (bLater > nowMs) { return aLater <= nowMs }
        if aLater > nowMs {
          if aLater != bLater { return aLater < bLater }
          if a.updatedAt != b.updatedAt { return a.updatedAt < b.updatedAt }
          return lhs.id < rhs.id
        }
        if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return lhs.id > rhs.id
      }
  }

  /// Completed non-blocking messages sorted by completion time (`doneAt`) descending.
  public func doneItems() -> [ScopedAgentInboxItem] {
    items.values
      .filter { $0.item.status == .done }
      .sorted { lhs, rhs in
        let aAt = lhs.item.doneAt
        let bAt = rhs.item.doneAt
        if aAt != bAt { return aAt > bAt }
        if lhs.item.updatedAt != rhs.item.updatedAt { return lhs.item.updatedAt > rhs.item.updatedAt }
        return lhs.id > rhs.id
      }
  }

  /// Unread count among open non-blocking messages (used for "Mark all read", never for the badge).
  public var unreadOpenCount: Int {
    items.values.count { $0.item.status == .open && $0.item.unread }
  }
}

/// Dock action invoked on an open `.approval` non-blocking Agent Inbox item.
public enum AgentInboxApprovalAction: Equatable, Hashable, Sendable {
  /// Explicit Decline button. Always preserves `.decline` semantics even when a note is present,
  /// matching desktop and Android (`agentInbox.answer` has no note-bearing decline payload).
  case decline
  /// Approve when there is no choice or note to send.
  case primary
}

/// Canonical answer label for a resolved `.approval` action (localized by the UI layer).
public enum AgentInboxApprovalLabel: String, Equatable, Hashable, Sendable {
  case approved = "Approved"
  case declined = "Declined"
}

/// Resolved `agentInbox.answer` payload and optional default label for an `.approval` message action.
public struct AgentInboxApprovalSubmission: Equatable, Hashable, Sendable {
  public var answer: AgentInboxAnswer
  public var label: AgentInboxApprovalLabel?

  public init(answer: AgentInboxAnswer, label: AgentInboxApprovalLabel?) {
    self.answer = answer
    self.label = label
  }

  /// An option alone is a reply even when the note stays empty.
  public var sendsReply: Bool {
    if case .reply = answer { return true }
    return false
  }

  /// True when the resolved payload actually sends the user's draft note (`.reply` with non-empty text).
  /// Decline and empty-note approvals do not consume the draft, so the UI must preserve any typed text.
  public var consumesNote: Bool {
    if case .reply(_, let text) = answer {
      return !(text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }
    return false
  }

  /// Resolves the protocol-accurate `agentInbox.answer` payload for an `.approval` message action.
  ///
  /// - `decline`: always resolves to `.decline` with `.declined` label regardless of draft note text,
  ///   preventing Decline from degrading into a generic `.reply`.
  /// - `primary`: submits the selected option and any note. Only a plain approval uses `.approve`.
  public static func resolve(
    action: AgentInboxApprovalAction,
    note: String,
    selectedOption: AgentInboxOption? = nil
  ) -> AgentInboxApprovalSubmission {
    switch action {
    case .decline:
      return AgentInboxApprovalSubmission(answer: .decline, label: .declined)
    case .primary:
      let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
      if selectedOption == nil && trimmed.isEmpty {
        return AgentInboxApprovalSubmission(answer: .approve, label: .approved)
      }
      return AgentInboxApprovalSubmission(
        answer: .reply(option: selectedOption?.id, text: trimmed.isEmpty ? nil : trimmed), label: nil)
    }
  }
}

/// yuyu: Suggestions preview a reply before sending. Keep the note separate even when its text
/// happens to match the selected suggestion.
public struct InboxReplyDraft: Sendable, Equatable {
  // A new note can match the submitted one exactly, even after the old draft has been removed.
  private var revision: UUID?
  public var text = "" {
    didSet {
      revision = UUID()
      suggestion = nil
    }
  }
  public private(set) var suggestion: String?
  public var selectedOptionId: String? {
    didSet { revision = UUID() }
  }

  public var reply: String { suggestion ?? text }
  public var unsentText: String { text.isEmpty ? reply : text }
  public var hasNote: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  public func activeOption(for item: AgentInboxItem) -> AgentInboxOption? {
    guard item.status == .open else { return nil }
    if let selectedOptionId, let option = item.options?.first(where: { $0.id == selectedOptionId }) {
      return option
    }
    return item.recommendedOption
  }

  public init() {}

  public mutating func toggleSuggestion(_ chip: String) {
    revision = UUID()
    suggestion = suggestion == chip ? nil : chip
  }

  /// yuyu: Keep the draft in place through failures and navigation, and consume only the
  /// unchanged snapshot of a confirmed text reply.
  public mutating func didSend(_ answer: AgentInboxAnswer, snapshot: Self) {
    guard self == snapshot else { return }
    if suggestion != nil {
      suggestion = nil
    } else if case .reply(_, let sent?) = answer, !sent.isEmpty,
      sent == text.trimmingCharacters(in: .whitespacesAndNewlines)
    {
      text = ""
    }
    if !hasNote { self = Self() }
  }
}

/// Canonical answer label for a resolved `.handOff` Done action (localized by the UI layer).
public enum AgentInboxHandOffLabel: String, Equatable, Hashable, Sendable {
  case done = "Done"
}

/// Resolved `agentInbox.answer` payload and optional default label when tapping Done on a `.handOff`.
public struct AgentInboxHandOffSubmission: Equatable, Hashable, Sendable {
  public var answer: AgentInboxAnswer
  public var label: AgentInboxHandOffLabel?

  public init(answer: AgentInboxAnswer, label: AgentInboxHandOffLabel?) {
    self.answer = answer
    self.label = label
  }

  /// Preserves the chosen option when the open `.handOff` presents selectable options; otherwise
  /// resolves to `.approve` with `.done`.
  public static func resolve(
    item: AgentInboxItem,
    selectedOption: AgentInboxOption?
  ) -> AgentInboxHandOffSubmission {
    if item.status == .open,
      let selectedOption,
      item.options?.contains(where: { $0.id == selectedOption.id }) == true
    {
      return AgentInboxHandOffSubmission(
        answer: .reply(option: selectedOption.id, text: nil),
        label: nil
      )
    }
    return AgentInboxHandOffSubmission(answer: .approve, label: .done)
  }
}

/// Day bucket for grouping completed items on the Done tab.
public enum InboxDoneDayBucket: Hashable, Sendable {
  case today
  case yesterday
  /// Start of calendar day (in the active calendar's timezone) for dates older than yesterday.
  case day(Date)
}

/// One day-grouped section on the Done tab.
public struct InboxDoneDaySection<Item>: Identifiable {
  public let bucket: InboxDoneDayBucket
  public let items: [Item]

  public var id: InboxDoneDayBucket { bucket }

  public init(bucket: InboxDoneDayBucket, items: [Item]) {
    self.bucket = bucket
    self.items = items
  }
}

/// Pure sorting and grouping helpers for blocking items, Done tab day bucketing, and Running now.
public enum InboxOrdering {
  /// Orders blocking items: non-deferred newest `askedAt` first, deferred (`Later`) items appended
  /// at the end sorted by earliest deferral timestamp first.
  public static func orderBlocking<Item>(
    _ items: [Item],
    id: (Item) -> String,
    askedAt: (Item) -> Double,
    deferredAt: [String: Double]
  ) -> [Item] {
    items.sorted { lhs, rhs in
      let lid = id(lhs)
      let rid = id(rhs)
      let lDef = deferredAt[lid]
      let rDef = deferredAt[rid]
      switch (lDef, rDef) {
      case (nil, _?): return true
      case (_?, nil): return false
      case (let a?, let b?):
        if a != b { return a < b }
        return lid < rid
      case (nil, nil):
        let la = askedAt(lhs)
        let ra = askedAt(rhs)
        if la != ra { return la > ra }
        return lid < rid
      }
    }
  }

  /// Sorts Done items newest completion timestamp first and groups them into calendar day buckets
  /// (`Today`, `Yesterday`, then earlier dates descending).
  public static func groupDoneByDay<Item>(
    _ items: [Item],
    doneAt: (Item) -> Double,
    id: (Item) -> String,
    now: Date = .now,
    calendar: Calendar = .current
  ) -> [InboxDoneDaySection<Item>] {
    let sorted = items.sorted { lhs, rhs in
      let la = doneAt(lhs)
      let ra = doneAt(rhs)
      if la != ra { return la > ra }
      return id(lhs) > id(rhs)
    }
    var sections: [InboxDoneDaySection<Item>] = []
    var currentBucket: InboxDoneDayBucket?
    var currentItems: [Item] = []

    for item in sorted {
      let date = Date(timeIntervalSince1970: doneAt(item) / 1000)
      let bucket: InboxDoneDayBucket
      if calendar.isDate(date, inSameDayAs: now) {
        bucket = .today
      } else if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
        calendar.isDate(date, inSameDayAs: yesterday)
      {
        bucket = .yesterday
      } else {
        bucket = .day(calendar.startOfDay(for: date))
      }

      if bucket == currentBucket {
        currentItems.append(item)
      } else {
        if let existing = currentBucket {
          sections.append(InboxDoneDaySection(bucket: existing, items: currentItems))
        }
        currentBucket = bucket
        currentItems = [item]
      }
    }
    if let existing = currentBucket, !currentItems.isEmpty {
      sections.append(InboxDoneDaySection(bucket: existing, items: currentItems))
    }
    return sections
  }

  /// Running Now sheet grouping priority: `needsYou` first, then `running`, then `paused`.
  public enum RunningNowGroup: Int, CaseIterable, Hashable, Sendable {
    case needsYou = 0
    case running = 1
    case paused = 2
  }

  /// Sorts Running Now rows: `needsYou` before `running`, then newest `updatedAt` first.
  public static func sortRunningNow<Item>(
    _ items: [Item],
    group: (Item) -> RunningNowGroup,
    updatedAt: (Item) -> Double,
    id: (Item) -> String
  ) -> [Item] {
    items.sorted { lhs, rhs in
      let lg = group(lhs).rawValue
      let rg = group(rhs).rawValue
      if lg != rg { return lg < rg }
      let lu = updatedAt(lhs)
      let ru = updatedAt(rhs)
      if lu != ru { return lu > ru }
      return id(lhs) < id(rhs)
    }
  }
}

// MARK: - Overview Running Now Classification & Deduplication

/// Deduplication key pairing a target computer ID with a session ID.
public struct RunningNowSessionKey: Hashable, Sendable {
  public let hostId: String
  public let sessionId: String

  public init(hostId: String, sessionId: String) {
    self.hostId = hostId
    self.sessionId = sessionId
  }
}

/// Pure host snapshot used to classify and deduplicate Overview Running Now entries in tests.
public struct OverviewRunningNowHostSnapshot: Sendable {
  public let hostId: String
  public let botRequests: [BotRequest]
  public let tasks: [TaskSummary]
  public let sessions: [SessionSummary]
  public let archivedBotSessionIds: Set<String>

  public init(
    hostId: String,
    botRequests: [BotRequest] = [],
    tasks: [TaskSummary] = [],
    sessions: [SessionSummary] = [],
    archivedBotSessionIds: Set<String> = []
  ) {
    self.hostId = hostId
    self.botRequests = botRequests
    self.tasks = tasks
    self.sessions = sessions
    self.archivedBotSessionIds = archivedBotSessionIds
  }
}

/// Pure projected Running Now entry produced by `OverviewRunningNowLogic.collect(hosts:)`.
public struct OverviewRunningNowRecord: Equatable, Sendable {
  public enum Kind: Equatable, Sendable {
    case botDispatch
    case task
    case session
  }

  public let id: String
  public let kind: Kind
  public let hostId: String
  public let sessionId: String?
  public let group: InboxOrdering.RunningNowGroup
  public let updatedAt: Double

  public init(
    id: String,
    kind: Kind,
    hostId: String,
    sessionId: String?,
    group: InboxOrdering.RunningNowGroup,
    updatedAt: Double
  ) {
    self.id = id
    self.kind = kind
    self.hostId = hostId
    self.sessionId = sessionId
    self.group = group
    self.updatedAt = updatedAt
  }
}

/// Pure classification and cross-host deduplication rules for iPhone Overview's Running Now list.
public enum OverviewRunningNowLogic {
  /// Classifies a running workflow task: waiting on user takes precedence, errored tasks are paused
  /// (excluded from the active running count), and healthy tasks are running.
  public static func taskGroup(task: TaskSummary, nodeNeedsYou: Bool) -> InboxOrdering.RunningNowGroup? {
    guard task.archivedAt == nil, task.status == .running else { return nil }
    if task.needsYou || nodeNeedsYou { return .needsYou }
    if task.error { return .paused }
    return .running
  }

  /// A Bot handles its own work session's permission. An escalation to the user
  /// shows up on the dispatch and in the Bot chat instead. Older hosts may omit
  /// ownership, so a bare awaiting status still counts as waiting for the user.
  private static func delegated(_ summary: SessionSummary) -> Bool {
    summary.origin == .botWork && (summary.bot?.role == .work || summary.waits)
      && (summary.waits || summary.status == .awaitingPermission)
  }

  /// Whether a session is waiting on the user, including `.awaitingPermission` even when `permissionCount == 0`.
  public static func sessionWaits(_ summary: SessionSummary) -> Bool {
    !delegated(summary) && (summary.waits || summary.status == .awaitingPermission)
  }

  /// Whether a session starts or its turn is at work. A turn held open only to wait on background
  /// tasks is not, as on the desktop and in the Live Activity.
  public static func sessionWorks(_ summary: SessionSummary) -> Bool {
    summary.status == .starting || summary.work == .running || delegated(summary)
  }

  /// Whether a session's row on Home works: the session, or a sub-agent or sub-session under it.
  public static func nodeWorks(_ node: HomeTreeNode) -> Bool {
    node.session.map(sessionWorks) == true || node.subagents.contains(where: sessionWorks)
      || node.children.contains { child in
        child.session.map(sessionWorks) == true || child.subagents.contains(where: sessionWorks)
      }
  }

  /// Classifies a session for Overview Running Now. Waiting always comes before working.
  public static func sessionGroup(
    _ summary: SessionSummary,
    nodeNeedsYou: Bool = false,
    nodeRunning: Bool = false
  ) -> InboxOrdering.RunningNowGroup? {
    guard summary.archivedAt == nil else { return nil }
    if nodeNeedsYou || sessionWaits(summary) { return .needsYou }
    if nodeRunning || sessionWorks(summary) { return .running }
    return nil
  }

  /// Resolves the target computer ID for a Bot dispatch, falling back to the Bot's home host.
  public static func botDispatchTargetHostId(request: BotRequest, homeHostId: String) -> String {
    if let target = request.targetHostId, !target.isEmpty { return target }
    return homeHostId
  }

  /// Deduplication key `(targetHostId, sessionId)` for a Bot dispatch that already has a work session.
  public static func botDispatchSessionKey(request: BotRequest, homeHostId: String) -> RunningNowSessionKey? {
    guard let sessionId = request.sessionId, !sessionId.isEmpty else { return nil }
    return RunningNowSessionKey(
      hostId: botDispatchTargetHostId(request: request, homeHostId: homeHostId),
      sessionId: sessionId
    )
  }

  /// Classifies an active Bot dispatch. Only unarchived `.running` and `.received` dispatches enter
  /// Running Now (`.queued`, `.waitingUser`, and terminal states are excluded). If the target session
  /// is waiting on the user, it downgrades to `.needsYou`.
  public static func botDispatchGroup(
    request: BotRequest,
    targetSession: SessionSummary? = nil
  ) -> InboxOrdering.RunningNowGroup? {
    guard request.archivedAt == nil else { return nil }
    guard request.status == .running || request.status == .received else { return nil }
    if let targetSession {
      if sessionWaits(targetSession) { return .needsYou }
      if targetSession.work.isBackground && !sessionWorks(targetSession) { return nil }
    }
    return .running
  }

  /// Projects and deduplicates Bot dispatches, workflow tasks, and sessions across paired hosts.
  public static func collect(hosts: [OverviewRunningNowHostSnapshot]) -> [OverviewRunningNowRecord] {
    var sessionLookup: [RunningNowSessionKey: SessionSummary] = [:]
    var seenSessions: Set<RunningNowSessionKey> = []
    for host in hosts {
      // An escalation wins even if another computer still reports the dispatch as running.
      for request in host.botRequests where request.isAwaitingApproval {
        if let key = botDispatchSessionKey(request: request, homeHostId: host.hostId) {
          seenSessions.insert(key)
        }
      }
      for summary in host.sessions {
        sessionLookup[RunningNowSessionKey(hostId: host.hostId, sessionId: summary.id)] = summary
      }
    }

    var out: [OverviewRunningNowRecord] = []

    // 1. Active Bot dispatches deduplicated by (targetHostId ?? homeHostId, sessionId).
    for host in hosts {
      for req in host.botRequests {
        let targetHostId = botDispatchTargetHostId(request: req, homeHostId: host.hostId)
        let sessionKey = botDispatchSessionKey(request: req, homeHostId: host.hostId)
        if req.isAwaitingApproval, let sessionKey {
          seenSessions.insert(sessionKey)
          continue
        }
        let targetSession = sessionKey.flatMap { sessionLookup[$0] }
        guard let group = botDispatchGroup(request: req, targetSession: targetSession) else { continue }
        if let sessionKey {
          guard seenSessions.insert(sessionKey).inserted else { continue }
        }
        out.append(
          OverviewRunningNowRecord(
            id: "botreq:\(host.hostId)/\(req.id)",
            kind: .botDispatch,
            hostId: targetHostId,
            sessionId: req.sessionId,
            group: group,
            updatedAt: req.updatedAt
          )
        )
      }
    }

    // 2. Active workflow tasks and their step sessions attributed to each step's executing host.
    for host in hosts {
      for task in host.tasks {
        guard let group = taskGroup(task: task, nodeNeedsYou: false) else { continue }
        for stepSession in task.stepSessions(on: host.hostId) {
          seenSessions.insert(RunningNowSessionKey(hostId: stepSession.hostId, sessionId: stepSession.sessionId))
        }
        out.append(
          OverviewRunningNowRecord(
            id: "task:\(host.hostId)/\(task.id)",
            kind: .task,
            hostId: host.hostId,
            sessionId: nil,
            group: group,
            updatedAt: task.updatedAt
          )
        )
      }
    }

    // 3. Remaining user, botMain, and botWork sessions not already claimed by a dispatch or workflow step.
    for host in hosts {
      for summary in host.sessions {
        guard summary.archivedAt == nil,
          summary.origin == .user || summary.origin == .botMain || summary.origin == .botWork
        else { continue }
        if summary.origin == .botMain, host.archivedBotSessionIds.contains(summary.id) { continue }
        guard let group = sessionGroup(summary) else { continue }
        let key = RunningNowSessionKey(hostId: host.hostId, sessionId: summary.id)
        guard seenSessions.insert(key).inserted else { continue }
        out.append(
          OverviewRunningNowRecord(
            id: "session:\(host.hostId)/\(summary.id)",
            kind: .session,
            hostId: host.hostId,
            sessionId: summary.id,
            group: group,
            updatedAt: summary.updatedAt
          )
        )
      }
    }

    return InboxOrdering.sortRunningNow(out, group: \.group, updatedAt: \.updatedAt, id: \.id)
  }
}

// MARK: - Auto-Archive Summary Attachments & PR Deduplication

public enum InboxItemAction: Equatable, Sendable {
  case later, archive, reopen

  public func optimisticUpdate(
    of previous: AgentInboxItem, nowMs: Double = Date.now.timeIntervalSince1970 * 1000
  ) -> AgentInboxItem? {
    guard previous.status == (self == .reopen ? .done : .open), previous.autoArchiveSummary != true else { return nil }
    var item = previous
    switch self {
    case .later:
      item.unread = false
      item.laterAt = nowMs + 60 * 60_000
    case .archive:
      item.status = .done
      item.unread = false
      item.laterAt = nil
      item.done = AgentInboxDone(
        answer: .archive, at: nowMs, label: "Archived", outcome: ["Archived"],
        artifacts: previous.artifacts?.isEmpty == false ? previous.artifacts : nil)
    case .reopen:
      item.status = .open
      item.done = nil
      item.laterAt = nil
    }
    return item
  }

  public func request(client: HostClient, itemId: String) async throws -> AgentInboxItem {
    switch self {
    case .later: try await client.agentInboxLater(id: itemId)
    case .archive: try await client.agentInboxArchive(id: itemId)
    case .reopen: try await client.agentInboxReopen(id: itemId)
    }
  }

  public func shouldDismiss(draft: InboxReplyDraft, inSplitView: Bool) -> Bool {
    !inSplitView && (self == .later || (self == .archive && draft.unsentText.isEmpty))
  }
}

/// Resolves whether an Inbox message's backing session is currently archived, preferring live
/// `SessionSummary.archivedAt` over the snapshot recorded on the Inbox item.
public enum InboxArchiveState: Equatable, Sendable {
  case active, message, session, container

  public var allowsItemActions: Bool { self == .active || self == .message }

  public static func resolve(item: AgentInboxItem, sessionArchived: Bool, containerArchived: Bool) -> Self {
    if sessionArchived { return .session }
    if containerArchived { return .container }
    return item.isArchivedInInbox ? .message : .active
  }

  public static func isSessionArchived(summary: SessionSummary?, item: AgentInboxItem) -> Bool {
    if let summary {
      return summary.archivedAt != nil
    }
    return item.sessionArchived == true
  }
}

/// Resolved pull request row for an Inbox detail attachments card (deduplicated across
/// `finished.pullRequests`, `link`, `facts`, and live `SessionSummary.prs`).
public struct ResolvedInboxPullRequest: Equatable, Hashable, Sendable {
  public var key: String
  public var url: String
  public var repo: String
  public var number: Int
  /// Effective lowercase state (`"open"`, `"draft"`, `"merged"`, `"closed"`, or `nil`),
  /// preferring live `SessionSummary.prs` / `pr` over `finished.pullRequests[].state`.
  public var state: String?

  public var isMerged: Bool { state == "merged" }

  public init(key: String, url: String, repo: String, number: Int, state: String?) {
    self.key = key
    self.url = url
    self.repo = repo
    self.number = number
    self.state = state
  }
}

/// Resolved non-PR link or fact row for an Inbox detail attachments card.
public enum ResolvedInboxAttachmentItem: Equatable, Hashable, Sendable {
  case pullRequest(ResolvedInboxPullRequest)
  case link(id: String, title: String, subtitle: String?, url: String)
  case artifact(AgentInboxArtifact)
  case fact(index: Int, label: String, value: String, mono: Bool, opensSession: Bool)
}

/// Pure resolver for Inbox attachments: deduplicates GitHub PRs across `finished.pullRequests`,
/// `link`, and `facts`; prefers live `SessionSummary.prs` state; turns safe `facts[].url` entries
/// into clickable links; and preserves empty `facts[].value` without trailing blanks.
public enum InboxAttachmentResolver {
  public struct ParsedGitHubPR: Equatable, Hashable, Sendable {
    public var key: String
    public var repo: String
    public var number: Int
    public var canonicalURL: String
  }

  /// Validates that `raw` is a safe `http` or `https` URL with a non-empty host.
  public static func safeExternalURL(_ raw: String?) -> URL? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty,
      let url = URL(string: trimmed),
      let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https",
      let host = url.host(), !host.isEmpty
    else { return nil }
    return url
  }

  /// Extracts host display label for an external URL.
  public static func linkHost(of raw: String) -> String {
    guard let url = safeExternalURL(raw), let host = url.host() else { return raw }
    return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
  }

  /// Parses a canonical GitHub pull request URL (`https://github.com/<owner>/<repo>/pull/<number>`).
  public static func parseGitHubPR(url raw: String) -> ParsedGitHubPR? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      let match = trimmed.firstMatch(
        of:
          #/^https?:\/\/[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]\/([^\/\s]+\/[^\/\s]+)\/[Pp][Uu][Ll][Ll]\/(\d+)(?:[\/?#].*)?$/#
      )
    else { return nil }
    let repo = String(match.1)
    guard let number = Int(match.2), number > 0 else { return nil }
    let lowerRepo = repo.lowercased()
    return ParsedGitHubPR(
      key: "\(lowerRepo)#\(number)",
      repo: repo,
      number: number,
      canonicalURL: "https://github.com/\(lowerRepo)/pull/\(number)"
    )
  }

  /// Matches a pull request against live `SessionSummary.prs` (and legacy `SessionSummary.pr`),
  /// returning the live state when known.
  public static func livePullRequestState(
    url: String,
    repo: String,
    number: Int,
    summary: SessionSummary?
  ) -> String? {
    guard let summary else { return nil }
    let parsed = parseGitHubPR(url: url)
    let targetURL = parsed?.canonicalURL ?? url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let targetRepo = (parsed?.repo ?? repo).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

    if let prs = summary.prs {
      for live in prs {
        let liveParsed = parseGitHubPR(url: live.url)
        let liveURL = liveParsed?.canonicalURL ?? live.url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if liveURL == targetURL {
          return normalizedState(live.state)
        }
        let liveRepo = "\(live.owner)/\(live.repo)".lowercased()
        if !targetRepo.isEmpty && liveRepo == targetRepo && live.number == number {
          return normalizedState(live.state)
        }
      }
    }
    if let single = summary.pr {
      let singleParsed = parseGitHubPR(url: single.url)
      let singleURL =
        singleParsed?.canonicalURL ?? single.url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      if singleURL == targetURL
        || (single.number == number && (targetRepo.isEmpty || singleParsed?.repo.lowercased() == targetRepo))
      {
        return normalizedState(single.state)
      }
    }
    return nil
  }

  /// Returns true when a plain (non-URL) fact duplicates a pull request already listed in the card.
  public static func factDuplicatesKnownPR(
    label: String,
    value: String,
    knownPRs: [ResolvedInboxPullRequest]
  ) -> Bool {
    guard !knownPRs.isEmpty else { return false }
    for text in [label, value] {
      if let match = text.firstMatch(
        of: #/https?:\/\/[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]\/([^\/\s]+\/[^\/\s]+)\/[Pp][Uu][Ll][Ll]\/(\d+)/#
      ),
        let num = Int(match.2)
      {
        let key = "\(String(match.1).lowercased())#\(num)"
        if knownPRs.contains(where: { $0.key == key }) { return true }
      }
    }
    let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      let numMatch = trimmedLabel.firstMatch(
        of: #/^(?:(?:合并请求|[Pp][Uu][Ll][Ll]\s*[Rr][Ee][Qq][Uu][Ee][Ss][Tt]|[Pp][Rr])\s*)?#(\d+)$/#
      ),
      let number = Int(numMatch.1)
    else { return false }
    let sameNum = knownPRs.filter { $0.number == number }
    guard !sameNum.isEmpty else { return false }
    if let repoMatch = value.firstMatch(of: #/\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:#(\d+))?\b/#) {
      let mentionedRepo = String(repoMatch.1).lowercased()
      return sameNum.contains { $0.repo.lowercased() == mentionedRepo }
    }
    return sameNum.count == 1
  }

  /// Builds the ordered, deduplicated attachment items preceding the final "Full session" row.
  public static func resolve(
    item: AgentInboxItem,
    summary: SessionSummary?,
    hasSessionTarget: Bool
  ) -> [ResolvedInboxAttachmentItem] {
    var out: [ResolvedInboxAttachmentItem] = []
    var knownPRs: [ResolvedInboxPullRequest] = []
    var seenPRKeys: Set<String> = []

    func pushPR(url: String, repo: String, number: Int, fallbackState: String?) {
      let parsed = parseGitHubPR(url: url)
      let resolvedRepo = (parsed?.repo ?? repo).trimmingCharacters(in: .whitespacesAndNewlines)
      let key = parsed?.key ?? "\(resolvedRepo.lowercased())#\(number)"
      guard seenPRKeys.insert(key).inserted else { return }
      let liveState = livePullRequestState(url: url, repo: resolvedRepo, number: number, summary: summary)
      let effectiveState = liveState ?? normalizedState(fallbackState)
      let resolved = ResolvedInboxPullRequest(
        key: key,
        url: url,
        repo: resolvedRepo,
        number: number,
        state: effectiveState
      )
      knownPRs.append(resolved)
      out.append(.pullRequest(resolved))
    }

    // 1. Pull requests from `finished.pullRequests`, or fallback to live session PRs when none listed.
    if let finishedPRs = item.finished?.pullRequests, !finishedPRs.isEmpty {
      for pr in finishedPRs {
        pushPR(url: pr.url, repo: pr.repo, number: pr.number, fallbackState: pr.state)
      }
    } else if let sessionPRs = summary?.prs, !sessionPRs.isEmpty {
      for pr in sessionPRs {
        pushPR(url: pr.url, repo: "\(pr.owner)/\(pr.repo)", number: pr.number, fallbackState: pr.state)
      }
    } else if let single = summary?.pr {
      let parsed = parseGitHubPR(url: single.url)
      pushPR(url: single.url, repo: parsed?.repo ?? "", number: single.number, fallbackState: single.state)
    }

    // 2. External link (deduplicated against PRs if it points to a GitHub PR).
    if let link = item.link {
      if let parsedPR = parseGitHubPR(url: link.url) {
        pushPR(url: link.url, repo: parsedPR.repo, number: parsedPR.number, fallbackState: nil)
      } else {
        let host = linkHost(of: link.url)
        let subtitle: String? = {
          if let sub = link.subtitle?.trimmingCharacters(in: .whitespacesAndNewlines), !sub.isEmpty {
            return sub
          }
          return host != link.label ? host : nil
        }()
        out.append(.link(id: "link:\(link.url)", title: link.label, subtitle: subtitle, url: link.url))
      }
    }

    // 3. Artifacts.
    for artifact in item.artifacts ?? [] {
      out.append(.artifact(artifact))
    }

    // 4. Facts (with optional `url` and empty `value` support, deduplicated against known PRs).
    let isAutoSummary = item.autoArchiveSummary == true
    for (idx, fact) in (item.facts ?? []).enumerated() {
      if let safeURL = safeExternalURL(fact.url) {
        let rawURL = safeURL.absoluteString
        if let parsedPR = parseGitHubPR(url: rawURL) {
          pushPR(url: rawURL, repo: parsedPR.repo, number: parsedPR.number, fallbackState: nil)
          continue
        }
        let host = linkHost(of: rawURL)
        let trimmedVal = fact.value.trimmingCharacters(in: .whitespacesAndNewlines)
        let subtitle: String? =
          !trimmedVal.isEmpty ? trimmedVal : (host != fact.label ? host : nil)
        out.append(.link(id: "fact:\(idx):\(rawURL)", title: fact.label, subtitle: subtitle, url: rawURL))
        continue
      }
      if factDuplicatesKnownPR(label: fact.label, value: fact.value, knownPRs: knownPRs) {
        continue
      }
      out.append(
        .fact(
          index: idx,
          label: fact.label,
          value: fact.value.trimmingCharacters(in: .whitespacesAndNewlines),
          mono: fact.mono == true,
          opensSession: isAutoSummary && hasSessionTarget
        )
      )
    }

    return out
  }

  private static func normalizedState(_ raw: String?) -> String? {
    guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !s.isEmpty else { return nil }
    return s
  }
}

/// Identifies host errors returned by older daemons that do not support atomic `unarchive: true`
/// on `sessions.prompt` / `sessions.queue` / `sessions.switchAgent` or `agentInbox.answer`.
public enum LegacyUnarchiveFallback {
  public static func shouldFallback(for error: any Error) -> Bool {
    guard let hostError = error as? HostRequestError else { return false }
    if hostError.isUnsupportedMethod { return true }
    let code = hostError.code.lowercased()
    let message = hostError.message.lowercased()
    if code == "invalid_params" && message.contains("unarchive") {
      return true
    }
    if code == "restricted" {
      // Never auto-unarchive a session whose project itself is archived.
      if message.contains("project") || hostError.message.contains("项目") {
        return false
      }
      if message.contains("archived") || hostError.message.contains("已归档") {
        return true
      }
    }
    return false
  }
}


/// Owning computer and task ID for a workflow step session.
public struct InboxTaskOwner: Hashable, Sendable {
  public let hostId: String
  public let taskId: String

  public init(hostId: String, taskId: String) {
    self.hostId = hostId
    self.taskId = taskId
  }

  /// Resolves the owning computer and task for `(sessionHostId, sessionId)` by inspecting each
  /// known computer's tasks' `stepSessions(on:)`. When `hintedTaskId` is non-empty, prefers a
  /// matching task ID and falls back to `(sessionHostId, hintedTaskId)` if no step owns the
  /// session. Never guesses across hosts when the owning computer is unavailable or unknown.
  public static func resolve(
    sessionHostId: String,
    sessionId: String,
    hintedTaskId: String? = nil,
    tasksByHost: [(hostId: String, tasks: [TaskSummary])]
  ) -> InboxTaskOwner? {
    let hint = hintedTaskId.flatMap { $0.isEmpty ? nil : $0 }
    if !sessionId.isEmpty {
      let target = StepSession(hostId: sessionHostId, sessionId: sessionId)
      var fallbackMatch: InboxTaskOwner?
      for (ownerHostId, tasks) in tasksByHost {
        for task in tasks {
          guard task.stepSessions(on: ownerHostId).contains(target) else { continue }
          let candidate = InboxTaskOwner(hostId: ownerHostId, taskId: task.id)
          if let hint {
            if task.id == hint { return candidate }
            if fallbackMatch == nil { fallbackMatch = candidate }
          } else {
            return candidate
          }
        }
      }
      if let fallbackMatch { return fallbackMatch }
    }
    if let hint {
      return InboxTaskOwner(hostId: sessionHostId, taskId: hint)
    }
    return nil
  }
}

/// Pre-indexed `(sessionHostId, sessionId) -> [InboxTaskOwner]` lookup table built once per pass
/// over all known computers' tasks so per-message Inbox checks stay O(1).
public struct InboxTaskOwnerIndex: Sendable {
  private let ownersByStepSession: [StepSession: [InboxTaskOwner]]

  public init(tasksByHost: [(hostId: String, tasks: [TaskSummary])]) {
    self.init(tasksByHost: tasksByHost) { task, ownerHostId in
      task.stepSessions(on: ownerHostId)
    }
  }

  public init(
    tasksByHost: [(hostId: String, tasks: [TaskSummary])],
    stepSessions: (_ task: TaskSummary, _ ownerHostId: String) -> [StepSession]
  ) {
    var map: [StepSession: [InboxTaskOwner]] = [:]
    for (ownerHostId, tasks) in tasksByHost {
      for task in tasks {
        let owner = InboxTaskOwner(hostId: ownerHostId, taskId: task.id)
        for stepSession in stepSessions(task, ownerHostId) {
          guard !stepSession.sessionId.isEmpty else { continue }
          var list = map[stepSession] ?? []
          if !list.contains(owner) {
            list.append(owner)
          }
          map[stepSession] = list
        }
      }
    }
    self.ownersByStepSession = map
  }

  /// Resolves the owning computer and task for `(sessionHostId, sessionId)` in O(1), preferring a
  /// match whose `taskId == hintedTaskId` and falling back to `(sessionHostId, hintedTaskId)` when
  /// no known step owns the session.
  public func resolve(
    sessionHostId: String,
    sessionId: String,
    hintedTaskId: String? = nil
  ) -> InboxTaskOwner? {
    let hint = hintedTaskId.flatMap { $0.isEmpty ? nil : $0 }
    if !sessionId.isEmpty,
      let candidates = ownersByStepSession[StepSession(hostId: sessionHostId, sessionId: sessionId)],
      !candidates.isEmpty
    {
      if let hint, let exact = candidates.first(where: { $0.taskId == hint }) {
        return exact
      }
      return candidates[0]
    }
    if let hint {
      return InboxTaskOwner(hostId: sessionHostId, taskId: hint)
    }
    return nil
  }
}
