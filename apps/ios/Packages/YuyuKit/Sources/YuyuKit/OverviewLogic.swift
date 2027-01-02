import CoreGraphics
import Foundation

/// Active sub-view inside the Overview/Inbox tab, remembered across launches (defaults to `.overview`).
public enum OverviewSide: String, Codable, CaseIterable, Hashable, Sendable {
  case overview
  case inbox
}

/// The short id in older links names a message in Inbox and a session in Overview.
/// An unscoped link may select a tab, but cannot pick an item on a different computer.
public enum OverviewLink: Equatable, Sendable {
  case root(OverviewSide)
  case message(host: String, item: String, session: String?)
  case session(host: String, id: String)
  case workflow(host: String, id: String)
  case routine(host: String, id: String)

  public init(side: OverviewSide, query: [String: String]) {
    let fields = query.filter { !$0.value.isEmpty }
    guard let host = fields["host"] else { self = .root(side); return }
    let session = fields["session"] ?? fields["sessionId"]
    if let item = fields["item"] ?? fields["itemId"] ?? (side == .inbox ? fields["id"] : nil) {
      self = .message(host: host, item: item, session: session)
    } else if let task = fields["task"] {
      self = .workflow(host: host, id: task)
    } else if let routine = fields["routine"] {
      self = .routine(host: host, id: routine)
    } else if let session = session ?? fields["id"] {
      self = .session(host: host, id: session)
    } else {
      self = .root(side)
    }
  }
}

/// Only a list selection carries its sender. Notifications and review links stay single-message.
public enum InboxDetailRoute: Hashable, Sendable {
  case pendingSummary(hostId: String, notice: PushNotice)
  case sender(hostId: String, sender: AgentInboxSender)
  case message(hostId: String, itemId: String, sessionId: String? = nil, fromSender: AgentInboxSender? = nil)

  /// Tapping the row again reopens the displayed message without changing the split view's route.
  public func unreadOnReselection(of selected: Self, in thread: InboxSenderThread) -> AgentInboxItem? {
    guard self == selected, case .message(let host, let id, let session, _) = self, host == thread.hostId else {
      return nil
    }
    return thread.allItems.first { $0.unread && $0.id == id && $0.sessionId == session }
  }
}

extension PushNotice {
  /// Keep the signed target until the corresponding computer has supplied its inbox.
  public func inboxRoute(on hostId: String, in state: AgentInboxReducerState) -> InboxDetailRoute? {
    guard kind == .turnEnded, let id = inboxItemId, !id.isEmpty, sessionId?.isEmpty == false else { return nil }
    if let item = inboxSummary(state.items["\(hostId)/\(id)"], on: hostId) {
      return .message(hostId: hostId, itemId: item.id, sessionId: item.sessionId)
    }
    return state.loadedHosts.contains(hostId) ? nil : .pendingSummary(hostId: hostId, notice: self)
  }
}

/// What a Bot sender's row opens when none of its messages needs a page of its own.
public enum InboxBotTarget: Hashable, Sendable {
  case bot(hostId: String, botId: String)
  case session(hostId: String, sessionId: String)
}

extension InboxSenderThread {
  /// A nil route opens the Bot chat. Waiting hand-offs take precedence over open choices.
  public func inboxRoute(
    nowMs: Double = Date.now.timeIntervalSince1970 * 1000, drafts: [InboxDetailRoute: InboxReplyDraft] = [:]
  ) -> InboxDetailRoute? {
    if latest.autoArchiveSummary == true {
      return .message(hostId: hostId, itemId: latest.id, sessionId: latest.sessionId)
    }
    if let waiting = waitingMessage(nowMs: nowMs) { return messageRoute(for: waiting) }
    let items = allItems
    if let choice = items.first(where: {
      $0.status == .open && $0.options?.isEmpty == false && [.defaultChosen, .failed, .report].contains($0.kind)
    }) {
      return messageRoute(for: choice)
    }
    if sender.kind == .bot, !drafts.isEmpty,
      let unsent = items.first(where: { item in
        drafts[.message(hostId: hostId, itemId: item.id)]?.unsentText.isEmpty == false
      })
    {
      return messageRoute(for: unsent)
    }
    if sender.kind == .bot, !items.contains(where: { $0.kind == .handOff && $0.status == .open }) { return nil }
    // Keep history and sender actions available without marking the other messages read.
    return messageRoute(for: latest)
  }

  public func messageRoute(for item: AgentInboxItem) -> InboxDetailRoute {
    .message(hostId: hostId, itemId: item.id, sessionId: item.sessionId, fromSender: sender)
  }

  /// Resolves whether a Bot sender opens the Bot's page (here or where it moved) or the message's
  /// own session on `hostId`. Dispatched work sessions always open the session.
  public func botTarget(
    summary: SessionSummary?,
    bot: BotView?,
    homeHostId: (BotSessionRef) -> String? = { _ in nil }
  ) -> InboxBotTarget {
    let session = InboxBotTarget.session(hostId: hostId, sessionId: latest.sessionId)
    guard sender.kind == .bot, !sender.id.isEmpty, summary?.isBotWork != true else { return session }
    if let bot {
      guard bot.chat(forSessionId: latest.sessionId) != nil || summary?.isBotMain == true else {
        return session
      }
      return .bot(hostId: hostId, botId: sender.id)
    }
    guard summary?.isBotMain == true, let ref = summary?.bot,
      let home = homeHostId(ref), !home.isEmpty
    else { return session }
    return .bot(hostId: home, botId: sender.id)
  }
}

/// The read target is independent of the visible sender snapshot used by Mute and Remove.
/// Keep the latter in its original order so Remove can still validate exactly what was shown.
public struct InboxDetail: Sendable {
  public let thread: InboxSenderThread
  public let source: InboxSenderThread?
  public let pinnedRoute: InboxDetailRoute

  public var otherMessages: [AgentInboxItem] {
    source?.allItems.filter { $0.id != thread.latest.id } ?? []
  }

  public var draftKey: InboxDetailRoute {
    .message(hostId: thread.hostId, itemId: thread.latest.id)
  }

  public func error(in errors: [String: String]) -> String? {
    errors["\(thread.hostId)/\(thread.latest.id)"] ?? errors[thread.id]
  }
}

extension AgentInboxReducerState {
  public func detail(
    for route: InboxDetailRoute,
    isSessionArchived: (String, String) -> Bool = { _, _ in false },
    isTaskArchived: (String, String) -> Bool = { _, _ in false },
    taskIdForSession: (String, String) -> String? = { _, _ in nil },
    taskOwnerForSession: (_ hostId: String, _ sessionId: String, _ hintedTaskId: String?) -> InboxTaskOwner? = {
      _, _, _ in nil
    }
  ) -> InboxDetail? {
    func source(_ hostId: String, _ sender: AgentInboxSender) -> InboxSenderThread? {
      senderThread(
        hostId: hostId, sender: sender, isSessionArchived: isSessionArchived, isTaskArchived: isTaskArchived,
        taskIdForSession: taskIdForSession, taskOwnerForSession: taskOwnerForSession)
    }
    switch route {
    case .pendingSummary: return nil
    case .sender(let hostId, let sender):
      guard let row = source(hostId, sender) else { return nil }
      return InboxDetail(thread: row, source: row, pinnedRoute: row.messageRoute(for: row.latest))
    case .message(let hostId, let itemId, let sessionId, let sender):
      guard let thread = messageThread(hostId: hostId, itemId: itemId, sessionId: sessionId),
        sender == nil || sender == thread.sender
      else { return nil }
      return InboxDetail(thread: thread, source: sender.flatMap { source(hostId, $0) }, pinnedRoute: route)
    }
  }
}

extension SessionSummary {
  /// The Overview field must not bypass a read-only composer on the full session page.
  public var acceptsOverviewReply: Bool {
    archivedAt == nil && !isBotWork && origin != .subagent
      && status != .authRequired && !goneWorktreeHidesComposer
  }

  /// A delayed Stop/Resume cannot target a later turn of the same session. Old hosts omit
  /// turnStartedAt, so use the timestamp of the summary the user saw in that case.
  public func matchesOverviewTurn(_ shown: SessionSummary) -> Bool {
    guard id == shown.id, createdAt == shown.createdAt, agentId == shown.agentId, origin == shown.origin,
      projectPath == shown.projectPath, turnStartedAt == shown.turnStartedAt
    else { return false }
    return turnStartedAt != nil || updatedAt == shown.updatedAt
  }
}

/// Kind filter pills shown across Overview (`All`, `Workflows`, `Sessions`, `Bots`, `Routines`).
public enum OverviewKind: String, Codable, CaseIterable, Hashable, Sendable, Identifiable {
  case all
  case workflow
  case session
  case bot
  case routine

  public var id: String { rawValue }
}

/// Priority bucket within a project group in Overview: waiting first, then disconnected/stopped/failed,
/// running, finished unread, and finally quiet/idle sessions (shown under the Sessions filter).
public enum OverviewBucket: Int, Comparable, Hashable, Sendable {
  case waiting = 0
  case stopped = 1
  case running = 2
  case doneUnread = 3
  case idle = 4

  public static func < (lhs: Self, rhs: Self) -> Bool {
    lhs.rawValue < rhs.rawValue
  }
}

/// Horizontal workflow flowchart geometry computed directly from a `TaskSummary` (never requiring
/// per-row `tasks.get` calls). When `TaskSummary.edges` is `nil` (older hosts), nodes are laid out
/// sequentially with `hasTopology == false` and zero edges — connectors are never guessed.
public struct OverviewFlowSummaryLayout: Equatable, Sendable {
  public enum Mode: Equatable, Sendable {
    /// Compact horizontal mini-chart inside Overview's All rows (24pt pills, taken send-back arcs only).
    case compact
    /// Expanded horizontal chart under the Workflows filter (44pt cards with agent + duration + all send-back arcs).
    case expanded
  }

  public struct Node: Identifiable, Equatable, Sendable {
    public var id: String
    public var step: TaskStepSummary
    public var x: CGFloat
    public var y: CGFloat
    public var width: CGFloat
    public var height: CGFloat
    public var column: Int
    public var lane: Int
    public var compactDot: Bool
  }

  public struct Edge: Identifiable, Equatable, Sendable {
    public var id: String
    public var from: String
    public var to: String
    public var back: Bool
    public var went: Bool
    public var join: Bool
    public var points: [CGPoint]
    public var label: String?
    public var labelCenter: CGPoint?
  }

  public static let maxSteps = 30
  public static let maxOutcomes = 8
  public static let maxParallel = 12
  public static let defaultSendBackLimit = 3

  public var hasTopology: Bool
  public var width: CGFloat
  public var height: CGFloat
  public var nodes: [Node]
  public var edges: [Edge]

  /// Computes horizontal layout for `task`. Pass `maxCompactWidth` when shrinking done/todo nodes
  /// into compact dots is desired in `.compact` mode (pass `nil` to keep full labels & scroll).
  /// Supply localized `roundLabel`, `waitingLabel`, and `secondaryLabel` so step boxes always fit
  /// their actual rendered text without truncating in horizontally scrollable strips.
  public static func of(
    _ task: TaskSummary,
    mode: Mode,
    maxCompactWidth: CGFloat? = nil,
    roundLabel: (Int) -> String = { "R\($0)" },
    waitingLabel: String = "Needs review",
    secondaryLabel: ((TaskStepSummary) -> String)? = nil
  ) -> OverviewFlowSummaryLayout {
    // Repeated IDs cannot represent two different nodes. Avoid duplicate SwiftUI identities
    // and a uniqueKeysWithValues trap on a partial snapshot.
    var seen = Set<String>()
    let steps = task.steps.prefix(maxSteps).filter { seen.insert($0.id).inserted }
    guard !steps.isEmpty else {
      return OverviewFlowSummaryLayout(hasTopology: task.edges != nil, width: 0, height: 0, nodes: [], edges: [])
    }

    let nodeH: CGFloat = mode == .compact ? 24 : 44
    let colGap: CGFloat = mode == .compact ? 16 : 24
    let laneGap: CGFloat = mode == .compact ? 6 : 8
    let pad: CGFloat = 2

    func widthFor(_ step: TaskStepSummary, compactDot: Bool) -> CGFloat {
      nodeWidth(
        step,
        mode: mode,
        compactDot: compactDot,
        roundLabel: roundLabel,
        waitingLabel: waitingLabel,
        secondaryLabel: secondaryLabel
      )
    }

    // Older hosts omit `edges`: list steps sequentially with zero connectors (never guess lines).
    guard let rawEdges = task.edges else {
      var x: CGFloat = pad
      let nodes: [Node] = steps.enumerated().map { idx, step in
        let w = widthFor(step, compactDot: false)
        let n = Node(
          id: step.id, step: step, x: x, y: pad, width: w, height: nodeH, column: idx, lane: 0, compactDot: false)
        x += w + (mode == .compact ? 6 : 8)
        return n
      }
      let totalW = max(0, x - (mode == .compact ? 6 : 8) + pad)
      return OverviewFlowSummaryLayout(
        hasTopology: false,
        width: totalW,
        height: nodeH + pad * 2,
        nodes: nodes,
        edges: []
      )
    }

    let stepIndex = Dictionary(uniqueKeysWithValues: steps.enumerated().map { ($0.element.id, $0.offset) })
    let stepById = Dictionary(uniqueKeysWithValues: steps.map { ($0.id, $0) })
    let sendBackLimit = task.sendBackLimit ?? defaultSendBackLimit

    // Bound edges per source step to `maxOutcomes` and targets per edge to `maxParallel`.
    var perSourceCount: [String: Int] = [:]
    var boundedEdges: [TaskSummaryEdge] = []
    for edge in rawEdges {
      guard stepIndex[edge.from] != nil else { continue }
      let seen = perSourceCount[edge.from, default: 0]
      guard seen < maxOutcomes else { continue }
      perSourceCount[edge.from] = seen + 1
      var copy = edge
      copy.to = Array(edge.to.filter { stepIndex[$0] != nil }.prefix(maxParallel))
      boundedEdges.append(copy)
    }

    func isBackEdge(_ edge: TaskSummaryEdge) -> Bool {
      if edge.isBack { return true }
      guard let fromIdx = stepIndex[edge.from] else { return false }
      return edge.to.contains { (stepIndex[$0] ?? Int.max) <= fromIdx }
    }

    // 1. Topological column assignment (equivalent to `row` before `sideways`).
    var colOf: [String: Int] = [:]
    for (idx, step) in steps.enumerated() {
      var maxParentCol = -1
      for edge in boundedEdges where !isBackEdge(edge) && edge.to.contains(step.id) {
        if let parentIdx = stepIndex[edge.from], parentIdx < idx, let pc = colOf[edge.from] {
          maxParentCol = max(maxParentCol, pc)
        }
      }
      if maxParentCol >= 0 {
        colOf[step.id] = maxParentCol + 1
      } else {
        colOf[step.id] = idx == 0 ? 0 : (colOf[steps[idx - 1].id] ?? 0) + 1
      }
    }

    let maxCol = colOf.values.max() ?? 0
    var byCol = Array(repeating: [TaskStepSummary](), count: maxCol + 1)
    for step in steps {
      let c = min(maxCol, max(0, colOf[step.id] ?? 0))
      if byCol[c].count < maxParallel {
        byCol[c].append(step)
      }
    }

    // Optional compact-dot shrinking if caller specifies a tight width budget in `.compact` mode.
    var compactDots: Set<String> = []
    // Precompute forward parents for branch-lane continuation alignment.
    var forwardParents: [String: [String]] = [:]
    for edge in boundedEdges where !isBackEdge(edge) {
      for target in edge.to {
        forwardParents[target, default: []].append(edge.from)
      }
    }

    func buildLayout() -> OverviewFlowSummaryLayout {
      let colWidths: [CGFloat] = byCol.map { colSteps in
        colSteps.map { widthFor($0, compactDot: compactDots.contains($0.id)) }.max() ?? nodeH
      }
      let maxLanes = max(1, byCol.map(\.count).max() ?? 1)
      let lanesTotalH = CGFloat(maxLanes) * nodeH + CGFloat(max(0, maxLanes - 1)) * laneGap
      let centerOffset = (lanesTotalH - nodeH) / 2

      // 1. Place nodes relative to y = 0 first so we know which lane each node occupies
      // (a single-step continuation after a parallel branch stays on its parent's lane).
      var colX: [CGFloat] = []
      var cursorX = pad
      for w in colWidths {
        colX.append(cursorX)
        cursorX += w + colGap
      }
      let contentRight = max(pad, cursorX - colGap)

      var relY: [String: CGFloat] = [:]
      for (c, colSteps) in byCol.enumerated() {
        let colTotalH = CGFloat(colSteps.count) * nodeH + CGFloat(max(0, colSteps.count - 1)) * laneGap
        let yStart = (lanesTotalH - colTotalH) / 2
        if colSteps.count == 1 {
          let step = colSteps[0]
          let parents = (forwardParents[step.id] ?? []).filter { (colOf[$0] ?? c) < c }
          if parents.count == 1, let pId = parents.first, let py = relY[pId], abs(py - centerOffset) > 1 {
            relY[step.id] = py
          } else {
            relY[step.id] = yStart
          }
        } else {
          for (lane, step) in colSteps.enumerated() {
            relY[step.id] = yStart + CGFloat(lane) * (nodeH + laneGap)
          }
        }
      }

      // 2. Collect visible back-edges and blocked forward skip-edges to reserve top/bottom rail room.
      struct BackArc {
        let edge: TaskSummaryEdge
        let to: String
        let topSide: Bool
      }
      struct SkipArc {
        let edgeIdx: Int
        let edge: TaskSummaryEdge
        let to: String
      }
      var topBacks: [BackArc] = []
      var bottomBacks: [BackArc] = []
      var topSkips: [SkipArc] = []

      for (eIdx, edge) in boundedEdges.enumerated() {
        if isBackEdge(edge) {
          let taken = edge.takenCount
          if mode == .compact && taken == 0 { continue }
          for target in edge.to {
            guard let fromCol = colOf[edge.from], let toCol = colOf[target], fromCol >= toCol else { continue }
            let fy = relY[edge.from] ?? centerOffset
            let ty = relY[target] ?? centerOffset
            // Route top-lane loops (e.g. Load test -> Backend) above lane 0 so they never cross lower lanes.
            let isTop = maxLanes > 1 && fy < 1 && ty < 1
            let arc = BackArc(edge: edge, to: target, topSide: isTop)
            if isTop { topBacks.append(arc) } else { bottomBacks.append(arc) }
          }
        } else {
          guard let fromCol = colOf[edge.from] else { continue }
          let fy = relY[edge.from] ?? centerOffset
          let lineY = fy + nodeH / 2
          for target in edge.to {
            guard let toCol = colOf[target], toCol > fromCol + 1 else { continue }
            // Check if any intermediate column has a node intersecting the horizontal run at lineY.
            let blocked = ((fromCol + 1)..<toCol).contains { midCol in
              byCol[midCol].contains { midStep in
                let my = relY[midStep.id] ?? centerOffset
                return lineY >= my - 4 && lineY <= my + nodeH + 4
              }
            }
            if blocked {
              topSkips.append(SkipArc(edgeIdx: eIdx, edge: edge, to: target))
            }
          }
        }
      }

      let backLaneStep: CGFloat = mode == .compact ? 11 : 18
      let topTrackCount = topBacks.count + topSkips.count
      let topRoom: CGFloat =
        topTrackCount == 0 ? 0 : (mode == .compact ? 12 : 20) + CGFloat(topTrackCount - 1) * backLaneStep
      let bottomRoom: CGFloat =
        bottomBacks.isEmpty ? 0 : (mode == .compact ? 12 : 20) + CGFloat(bottomBacks.count - 1) * backLaneStep
      let baseTop = pad + topRoom

      var nodes: [Node] = []
      var nodeMap: [String: Node] = [:]
      for (c, colSteps) in byCol.enumerated() {
        let colW = colWidths[c]
        for (lane, step) in colSteps.enumerated() {
          let isDot = compactDots.contains(step.id)
          let w = isDot ? nodeH : (colSteps.count > 1 ? colW : widthFor(step, compactDot: false))
          let x = colX[c] + (colW - w) / 2
          let y = baseTop + (relY[step.id] ?? centerOffset)
          let node = Node(
            id: step.id, step: step, x: x, y: y, width: w, height: nodeH, column: c, lane: lane, compactDot: isDot)
          nodes.append(node)
          nodeMap[step.id] = node
        }
      }

      var edgesOut: [Edge] = []
      var incomingCount: [String: Int] = [:]
      let skipKeySet = Set(topSkips.map { "\($0.edgeIdx):\($0.edge.from)->\($0.to)" })

      // Forward edges: clear corridors draw cleanly across lanes; blocked skip-column edges route
      // over a top skip rail with their outcome label (e.g. "Small change").
      for (eIdx, edge) in boundedEdges.enumerated() where !isBackEdge(edge) {
        guard let fromNode = nodeMap[edge.from] else { continue }
        for targetId in edge.to {
          guard let toNode = nodeMap[targetId] else { continue }
          incomingCount[targetId, default: 0] += 1
          let skipKey = "\(eIdx):\(edge.from)->\(targetId)"
          if skipKeySet.contains(skipKey) { continue }
          let start = CGPoint(x: fromNode.x + fromNode.width, y: fromNode.y + fromNode.height / 2)
          let end = CGPoint(x: toNode.x, y: toNode.y + toNode.height / 2)
          let midX =
            fromNode.column + 1 == toNode.column
            ? (start.x + end.x) / 2
            : max(start.x + colGap / 2, end.x - colGap / 2)
          let points: [CGPoint]
          if abs(start.y - end.y) < 0.5 {
            points = [start, end]
          } else {
            points = [start, CGPoint(x: midX, y: start.y), CGPoint(x: midX, y: end.y), end]
          }
          let fromStep = stepById[edge.from]
          let toStep = stepById[targetId]
          let went =
            edge.takenCount > 0 || (fromStep?.state == .done && toStep?.state != .notReached && toStep?.state != nil)
          edgesOut.append(
            Edge(
              id: "f:\(eIdx):\(edge.from)->\(targetId)",
              from: edge.from,
              to: targetId,
              back: false,
              went: went,
              join: false,
              points: points,
              label: nil,
              labelCenter: nil
            )
          )
        }
      }

      // Blocked forward skip-column bridges (e.g. Research -> Build "Small change" over Design & Plan).
      for (idx, skip) in topSkips.enumerated() {
        guard let fromNode = nodeMap[skip.edge.from], let toNode = nodeMap[skip.to] else { continue }
        let laneOffset = (mode == .compact ? 8 : 13) + CGFloat(topBacks.count + idx) * backLaneStep
        let railY = baseTop - laneOffset
        let start = CGPoint(x: fromNode.x + fromNode.width, y: fromNode.y + fromNode.height * 0.32)
        let turnOutX = fromNode.x + fromNode.width + colGap * 0.35
        let turnInX = toNode.x - colGap * 0.35
        let end = CGPoint(x: toNode.x, y: toNode.y + toNode.height * 0.32)
        let points = [
          start,
          CGPoint(x: turnOutX, y: start.y),
          CGPoint(x: turnOutX, y: railY),
          CGPoint(x: turnInX, y: railY),
          CGPoint(x: turnInX, y: end.y),
          end,
        ]
        let labelText: String? = mode == .expanded ? skip.edge.shownLabel : nil
        edgesOut.append(
          Edge(
            id: "s:\(skip.edgeIdx):\(skip.edge.from)->\(skip.to)",
            from: skip.edge.from,
            to: skip.to,
            back: false,
            went: skip.edge.takenCount > 0,
            join: false,
            points: points,
            label: labelText,
            labelCenter: labelText != nil ? CGPoint(x: (turnOutX + turnInX) / 2, y: railY) : nil
          )
        )
      }
      for idx in edgesOut.indices where !edgesOut[idx].back {
        edgesOut[idx].join = incomingCount[edgesOut[idx].to, default: 0] > 1
      }

      // Send-back dashed edges.
      func appendBacks(_ list: [BackArc], topSide: Bool) {
        for (idx, arc) in list.enumerated() {
          guard let fromNode = nodeMap[arc.edge.from], let toNode = nodeMap[arc.to] else { continue }
          let laneOffset = (mode == .compact ? 8 : 13) + CGFloat(idx) * backLaneStep
          let railY =
            topSide
            ? baseTop - laneOffset
            : baseTop + lanesTotalH + laneOffset
          let startY = topSide ? fromNode.y : fromNode.y + fromNode.height
          let endY = topSide ? toNode.y : toNode.y + toNode.height
          let sx = fromNode.x + fromNode.width * 0.5
          let ex = toNode.x + toNode.width * 0.5
          let points = [
            CGPoint(x: sx, y: startY),
            CGPoint(x: sx, y: railY),
            CGPoint(x: ex, y: railY),
            CGPoint(x: ex, y: endY),
          ]
          let taken = arc.edge.takenCount
          let limit = arc.edge.limit ?? sendBackLimit
          let labelText: String? =
            mode == .expanded
            ? (taken > 0 ? "\(arc.edge.shownLabel) \(taken)/\(limit)" : arc.edge.shownLabel)
            : nil
          edgesOut.append(
            Edge(
              id: "b:\(topSide ? "t" : "d"):\(idx):\(arc.edge.from)->\(arc.to)",
              from: arc.edge.from,
              to: arc.to,
              back: true,
              went: taken > 0,
              join: false,
              points: points,
              label: labelText,
              labelCenter: labelText != nil ? CGPoint(x: (sx + ex) / 2, y: railY) : nil
            )
          )
        }
      }
      appendBacks(topBacks, topSide: true)
      appendBacks(bottomBacks, topSide: false)

      return OverviewFlowSummaryLayout(
        hasTopology: true,
        width: contentRight + pad,
        height: baseTop + lanesTotalH + bottomRoom + pad,
        nodes: nodes,
        edges: edgesOut
      )
    }

    var layout = buildLayout()
    if mode == .compact, let maxW = maxCompactWidth, layout.width > maxW {
      // Shrink completed steps first (oldest first), then not-reached steps (furthest first).
      for targetState in [StepState.done, .notReached] {
        let candidates = targetState == .done ? steps : steps.reversed()
        for step in candidates where step.state == targetState {
          if layout.width <= maxW { break }
          compactDots.insert(step.id)
          layout = buildLayout()
        }
      }
    }
    return layout
  }

  private static func nodeWidth(
    _ step: TaskStepSummary,
    mode: Mode,
    compactDot: Bool,
    roundLabel: (Int) -> String,
    waitingLabel: String,
    secondaryLabel: ((TaskStepSummary) -> String)?
  ) -> CGFloat {
    if compactDot { return 24 }
    let iconW: CGFloat =
      switch step.state {
      case .done: 15
      case .running: 16
      case .error: 15
      default: 0
      }
    if mode == .expanded {
      let nameW = estimatedTextWidth(step.shownName, fontSize: 12.5)
      let roundW: CGFloat = step.rounds > 1 ? 5 + estimatedTextWidth(roundLabel(step.rounds), fontSize: 10.5) : 0
      let line1W = iconW + nameW + roundW
      let hasSecondLine = step.state != .notReached || step.mode == "review"
      let secondText = secondaryLabel?(step) ?? (step.state == .needsYou ? waitingLabel : "")
      let markW: CGFloat = (step.agentId != nil && step.state != .notReached) ? 15 : 0
      let line2W: CGFloat = hasSecondLine ? (markW + estimatedTextWidth(secondText, fontSize: 11)) : 0
      return max(112, ceil(18 + max(line1W, line2W) + 8))
    }
    let textW = estimatedTextWidth(step.shownName, fontSize: 12)
    let extraW: CGFloat =
      if step.state == .needsYou {
        5 + estimatedTextWidth(waitingLabel, fontSize: 10.5)
      } else if step.rounds > 1 {
        5 + estimatedTextWidth(roundLabel(step.rounds), fontSize: 10.5)
      } else {
        0
      }
    return max(48, ceil(16 + iconW + textW + extraW + 8))
  }

  public static func estimatedTextWidth(_ text: String, fontSize: CGFloat) -> CGFloat {
    text.unicodeScalars.reduce(0) { sum, scalar in
      if (0x2E80...0xFFEF).contains(scalar.value) {
        return sum + fontSize * 1.05
      }
      let ch = Character(scalar)
      if ch.isUppercase {
        return sum + fontSize * 0.72
      }
      if " .,ilItfrj/".contains(ch) {
        return sum + fontSize * 0.42
      }
      return sum + fontSize * 0.64
    }
  }
}

/// Pure local state machine for Overview's "While you were away" summary card.
/// Relies strictly on local foreground/background timestamps — no extra permissions or network calls.
public struct OverviewAwayTracker: Equatable, Sendable {
  /// Default minimum time away before surfacing the summary card (15 minutes).
  public static let defaultThresholdMs: Double = 15 * 60 * 1000

  /// Timestamp (epoch ms) when the app last left the foreground.
  public var backgroundedAt: Double?
  /// Timestamp (epoch ms) when the user returned after an away interval.
  public var awayDurationMs: Double?
  /// Start of the away window (epoch ms) used to filter newly arrived summaries.
  public var awaySinceMs: Double?
  /// Fingerprint of the last batch acknowledged via "Got it".
  public var dismissedBatchKey: String?

  public init(
    backgroundedAt: Double? = nil,
    awayDurationMs: Double? = nil,
    awaySinceMs: Double? = nil,
    dismissedBatchKey: String? = nil
  ) {
    self.backgroundedAt = backgroundedAt
    self.awayDurationMs = awayDurationMs
    self.awaySinceMs = awaySinceMs
    self.dismissedBatchKey = dismissedBatchKey
  }

  /// Records that the app moved out of active foreground.
  public mutating func didLeaveForeground(at nowMs: Double) {
    if backgroundedAt == nil {
      backgroundedAt = nowMs
    }
  }

  /// Records that the app returned to active foreground; activates an away window when the elapsed
  /// time meets or exceeds `thresholdMs`.
  public mutating func didBecomeActive(at nowMs: Double, thresholdMs: Double = defaultThresholdMs) {
    guard let left = backgroundedAt else { return }
    backgroundedAt = nil
    let elapsed = nowMs - left
    guard elapsed >= thresholdMs else { return }
    awaySinceMs = left
    awayDurationMs = elapsed
  }

  /// Computes whether the away card should display for the current waiting & summary IDs.
  public func activeBatchKey(waitingIds: [String], summaryIds: [String]) -> String? {
    guard awayDurationMs != nil else { return nil }
    guard !waitingIds.isEmpty || !summaryIds.isEmpty else { return nil }
    let key = (waitingIds.sorted() + ["|"] + summaryIds.sorted()).joined(separator: ",")
    return key == dismissedBatchKey ? nil : key
  }

  /// Dismisses the current batch so the same waiting/summary items do not reappear.
  public mutating func dismiss(batchKey: String) {
    dismissedBatchKey = batchKey
    awayDurationMs = nil
    awaySinceMs = nil
  }
}

/// Result summary for batch Stop / Archive actions in Overview Edit Mode.
public struct OverviewBatchSummary: Equatable, Sendable {
  public struct Failure: Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var reason: String

    public init(id: String, title: String, reason: String) {
      self.id = id
      self.title = title
      self.reason = reason
    }
  }

  public var succeeded: Int
  public var failures: [Failure]

  public init(succeeded: Int, failures: [Failure]) {
    self.succeeded = succeeded
    self.failures = failures
  }

  public var isAllSucceeded: Bool { failures.isEmpty }
  public var isPartialFailure: Bool { succeeded > 0 && !failures.isEmpty }
}

// MARK: - Canonical Waiting Deduplication

/// Canonical entity key used to deduplicate waiting counts across Overview list rows, the
/// "While you were away" summary card, the Inbox badge, and the step-by-step Review queue.
public enum OverviewWaitingKey: Hashable, Sendable {
  case session(hostId: String, sessionId: String)
  case task(hostId: String, taskId: String)
  case routine(hostId: String, routineId: String)
  case bot(hostId: String, botId: String)

  /// Maps an Inbox sender thread (and its latest item metadata) to the same canonical key used by
  /// Overview rows and blocking requests so duplicate waiting counts never occur.
  public static func fromInboxSender(
    hostId: String,
    sender: AgentInboxSender,
    taskId: String?,
    routineId: String?,
    sessionId: String?
  ) -> OverviewWaitingKey {
    switch sender.kind {
    case .task:
      return .task(hostId: hostId, taskId: sender.id)
    case .routine:
      return .routine(hostId: hostId, routineId: sender.id)
    case .session:
      if let taskId, !taskId.isEmpty { return .task(hostId: hostId, taskId: taskId) }
      if let routineId, !routineId.isEmpty { return .routine(hostId: hostId, routineId: routineId) }
      return .session(hostId: hostId, sessionId: sender.id)
    case .bot:
      if let taskId, !taskId.isEmpty { return .task(hostId: hostId, taskId: taskId) }
      if let routineId, !routineId.isEmpty { return .routine(hostId: hostId, routineId: routineId) }
      if let sessionId, !sessionId.isEmpty, sender.id.isEmpty {
        return .session(hostId: hostId, sessionId: sessionId)
      }
      return .bot(hostId: hostId, botId: sender.id)
    }
  }
}

/// Pure deduplication helpers guaranteeing exact count parity across list rows, Away card, badge,
/// and the step-by-step waiting review queue.
public enum OverviewWaitingDeduplicator {
  /// In the review queue, an unrelated newer report must never receive the answer to a hand-off.
  public static func waitingThread(
    _ thread: InboxSenderThread, nowMs: Double = Date.now.timeIntervalSince1970 * 1000,
    isArchived: (AgentInboxItem) -> Bool
  ) -> InboxSenderThread? {
    guard !thread.isMuted else { return nil }
    let items = thread.allItems
    guard
      let handOff = items.first(where: {
        $0.kind == .handOff && $0.status == .open && !$0.isDeferred(nowMs: nowMs - thread.clockOffset)
          && !isArchived($0)
      })
    else { return nil }
    var result = thread
    result.latest = handOff
    result.earlier = items.filter { $0.id != handOff.id }
    return result
  }

  /// Merges blocking-request keys and waiting Inbox hand-off keys into an ordered, deduplicated list.
  public static func uniqueKeys(
    blocking: [OverviewWaitingKey],
    handOffs: [OverviewWaitingKey]
  ) -> [OverviewWaitingKey] {
    var seen: Set<OverviewWaitingKey> = []
    var out: [OverviewWaitingKey] = []
    for key in blocking where seen.insert(key).inserted {
      out.append(key)
    }
    for key in handOffs where seen.insert(key).inserted {
      out.append(key)
    }
    return out
  }
}

// MARK: - Review Document Excerpt

/// Extracts a concise opening excerpt from a Markdown review document for inline preview cards.
public enum OverviewDocumentExcerpt {
  public static func extract(markdown: String, title: String? = nil, maxCharacters: Int = 260) -> String? {
    var text = markdown.replacingOccurrences(of: "\r\n", with: "\n")
    // Strip optional YAML frontmatter (`--- ... ---`) at the very top of the file.
    if text.hasPrefix("---\n"),
      let end = text.range(of: "\n---\n", range: text.index(text.startIndex, offsetBy: 4)..<text.endIndex)
    {
      text = String(text[end.upperBound...])
    }

    let normalizedTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    var lines = text.components(separatedBy: "\n")
    var paragraphs: [String] = []
    var current: [String] = []
    var inCodeFence = false
    var skippedFirstHeading = false

    func flushParagraph() {
      let joined = current.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
      current.removeAll()
      guard !joined.isEmpty else { return }
      paragraphs.append(joined)
    }

    while !lines.isEmpty {
      let raw = lines.removeFirst()
      let trimmed = raw.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("```") {
        inCodeFence.toggle()
        continue
      }
      if inCodeFence { continue }
      if trimmed.isEmpty {
        flushParagraph()
        if paragraphs.count >= 2 { break }
        continue
      }
      if trimmed.hasPrefix("#") {
        let headingBody = trimmed.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)
        if !skippedFirstHeading, paragraphs.isEmpty, current.isEmpty {
          skippedFirstHeading = true
          if normalizedTitle == nil || headingBody.lowercased() == normalizedTitle {
            continue
          }
        }
        if !paragraphs.isEmpty || !current.isEmpty {
          flushParagraph()
          break
        }
        if !headingBody.isEmpty {
          current.append(cleanInlineMarkdown(headingBody))
        }
        continue
      }
      // Skip horizontal rules and markdown table separator lines (`|---|---|`).
      if trimmed.allSatisfy({ $0 == "-" || $0 == "_" || $0 == "*" || $0 == "|" || $0 == ":" || $0 == " " }) {
        continue
      }
      var line = trimmed
      if line.hasPrefix("> ") { line = String(line.dropFirst(2)) }
      if line.hasPrefix("- ") || line.hasPrefix("* ") {
        flushParagraph()
        line = "• " + String(line.dropFirst(2))
        paragraphs.append(cleanInlineMarkdown(line))
        if paragraphs.count >= 3 { break }
        continue
      }
      current.append(cleanInlineMarkdown(line))
    }
    flushParagraph()

    let combined = paragraphs.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !combined.isEmpty else { return nil }
    guard combined.count > maxCharacters else { return combined }
    let cutoff = combined.index(combined.startIndex, offsetBy: maxCharacters)
    let prefix = String(combined[..<cutoff]).trimmingCharacters(in: .whitespacesAndNewlines)
    return prefix + "…"
  }

  private static func cleanInlineMarkdown(_ raw: String) -> String {
    var s = raw
    // Convert `[label](url)` -> `label`.
    while let open = s.firstIndex(of: "["),
      let mid = s.range(of: "](", range: open..<s.endIndex),
      let close = s[mid.upperBound...].firstIndex(of: ")")
    {
      let label = String(s[s.index(after: open)..<mid.lowerBound])
      s.replaceSubrange(open...close, with: label)
    }
    for token in ["**", "__", "~~", "`"] {
      s = s.replacingOccurrences(of: token, with: "")
    }
    return s.trimmingCharacters(in: .whitespaces)
  }
}

// MARK: - Deferred Workflow Answer Coordinator (Background-Safe Undo Window)

/// Coordinates deferred workflow review and person-step answers across the 5-second Undo window.
/// Guarantees at-most-once execution per scheduled answer, flushes immediately when the app leaves
/// the foreground or a host disconnects/switches, cancels cleanly on Undo, and records failures
/// that happen in the background so they are surfaced unmistakably on the next foreground return.
@MainActor
public final class DeferredWorkflowAnswerCoordinator {
  public static let holdSeconds: Double = 5

  public enum Phase: Equatable, Sendable {
    /// Held in the Undo window; not sent to the host yet.
    case waiting
    /// Currently sending to the host; Undo is no longer possible.
    case sending
  }

  public struct PendingEntry: Equatable, Sendable {
    public var key: String
    public var hostId: String
    public var taskId: String
    public var roundId: String
    public var title: String
    public var actionLabel: String
    public var waitingMessage: String
    public var phase: Phase

    public init(
      key: String,
      hostId: String,
      taskId: String,
      roundId: String,
      title: String,
      actionLabel: String,
      waitingMessage: String,
      phase: Phase
    ) {
      self.key = key
      self.hostId = hostId
      self.taskId = taskId
      self.roundId = roundId
      self.title = title
      self.actionLabel = actionLabel
      self.waitingMessage = waitingMessage
      self.phase = phase
    }

    /// Preserve the original workflow title and choice when reporting a delayed failure.
    fileprivate func failure(_ reason: String) -> SendFailure {
      SendFailure(
        id: key, hostId: hostId, taskId: taskId, roundId: roundId,
        title: title, actionLabel: actionLabel, reason: reason)
    }
  }

  public struct SendFailure: Identifiable, Equatable, Sendable {
    public var id: String
    public var hostId: String
    public var taskId: String
    public var roundId: String
    public var title: String
    public var actionLabel: String
    public var reason: String

    public init(
      id: String,
      hostId: String,
      taskId: String,
      roundId: String,
      title: String,
      actionLabel: String,
      reason: String
    ) {
      self.id = id
      self.hostId = hostId
      self.taskId = taskId
      self.roundId = roundId
      self.title = title
      self.actionLabel = actionLabel
      self.reason = reason
    }
  }

  private final class Record {
    let entry: PendingEntry
    let send: @MainActor () async throws -> Void
    let onSuccess: @MainActor () -> Void
    let onFailure: @MainActor (String) -> Void
    let onUndo: @MainActor () -> Void
    var committed = false
    var sleepTask: Task<Void, Never>?
    var sendTask: Task<Void, Never>?

    init(
      entry: PendingEntry,
      send: @escaping @MainActor () async throws -> Void,
      onSuccess: @escaping @MainActor () -> Void,
      onFailure: @escaping @MainActor (String) -> Void,
      onUndo: @escaping @MainActor () -> Void
    ) {
      self.entry = entry
      self.send = send
      self.onSuccess = onSuccess
      self.onFailure = onFailure
      self.onUndo = onUndo
    }
  }

  public private(set) var pending: [String: PendingEntry] = [:]
  public private(set) var deferredForegroundFailures: [SendFailure] = []
  public var isForeground = true

  public var onChange: (() -> Void)?
  public var onToastDismiss: ((String) -> Void)?
  public var onForegroundFailure: ((SendFailure) -> Void)?

  private var records: [String: Record] = [:]

  public init() {}

  public var hasPendingWork: Bool { !records.isEmpty }

  public enum Answer: Sendable {
    case review(approve: Bool)
    case outcome(String)

    var allows: Bool {
      if case .review(false) = self { return false }
      return true
    }
  }

  public enum Submission: Equatable, Sendable {
    case cancelled, handled, scheduled
  }

  /// Authenticate the tap before reserving a step or starting Undo. A nil snapshot means the
  /// user left the original context. A different round on the same step cannot take this answer.
  public func submit(
    _ entry: PendingEntry, need: TaskNeed, answer: Answer,
    mayAllow: @MainActor () async -> Bool,
    currentNeeds: @MainActor () -> [TaskNeed]?,
    reserve: @MainActor () -> Bool,
    send: @escaping @MainActor () async throws -> Void,
    onFailure: @escaping @MainActor (String) -> Void = { _ in },
    onUndo: @escaping @MainActor () -> Void = {}
  ) async -> Submission {
    guard entry.phase == .waiting, records[entry.key] == nil else { return .cancelled }
    if answer.allows, !(await mayAllow()) { return .cancelled }
    guard !Task.isCancelled, records[entry.key] == nil, let needs = currentNeeds() else { return .cancelled }
    guard needs.contains(need) else { return .handled }
    guard reserve() else { return .cancelled }
    let record = Record(entry: entry, send: send, onSuccess: {}, onFailure: onFailure, onUndo: onUndo)
    enqueue(record, holdDuration: .seconds(Self.holdSeconds))
    return .scheduled
  }

  public func schedule(
    key: String,
    hostId: String,
    taskId: String,
    roundId: String,
    title: String,
    actionLabel: String,
    waitingMessage: String,
    holdDuration: Duration = .seconds(DeferredWorkflowAnswerCoordinator.holdSeconds),
    send: @escaping @MainActor () async throws -> Void,
    onSuccess: @escaping @MainActor () -> Void = {},
    onFailure: @escaping @MainActor (String) -> Void = { _ in },
    onUndo: @escaping @MainActor () -> Void = {}
  ) {
    let entry = PendingEntry(
      key: key,
      hostId: hostId,
      taskId: taskId,
      roundId: roundId,
      title: title,
      actionLabel: actionLabel,
      waitingMessage: waitingMessage,
      phase: .waiting
    )
    let record = Record(entry: entry, send: send, onSuccess: onSuccess, onFailure: onFailure, onUndo: onUndo)
    enqueue(record, holdDuration: holdDuration)
  }

  private func enqueue(_ record: Record, holdDuration: Duration) {
    let key = record.entry.key
    // An accidental second tap must never replace an approval or its note during Undo.
    guard records[key] == nil else { return }
    records[key] = record
    pending[key] = record.entry
    onChange?()

    record.sleepTask = Task { @MainActor [weak self, weak record] in
      try? await Task.sleep(for: holdDuration)
      guard let self, let record, !Task.isCancelled, self.records[key] === record else { return }
      self.startCommit(key: key, record: record)
    }
  }

  /// Cancels a waiting entry during its Undo window. Returns false if it already started sending.
  @discardableResult
  public func undo(key: String) -> Bool {
    guard let record = records[key], !record.committed else { return false }
    record.sleepTask?.cancel()
    records[key] = nil
    pending[key] = nil
    onToastDismiss?(key)
    onChange?()
    record.onUndo()
    return true
  }

  /// Immediately commits all waiting answers and awaits completion of every in-flight send.
  public func flushAll() async {
    let keys = Array(records.keys)
    var tasks: [Task<Void, Never>] = []
    for key in keys {
      if let task = commitIfNeeded(key: key) {
        tasks.append(task)
      }
    }
    for task in tasks {
      await task.value
    }
  }

  /// Immediately commits all waiting answers belonging to a specific host and awaits completion.
  public func flush(hostId: String) async {
    let keys = records.filter { $0.value.entry.hostId == hostId }.map(\.key)
    var tasks: [Task<Void, Never>] = []
    for key in keys {
      if let task = commitIfNeeded(key: key) {
        tasks.append(task)
      }
    }
    for task in tasks {
      await task.value
    }
  }

  /// Records any still-in-flight sends as unconfirmed failures if iOS forcibly expires background
  /// execution time before the network call completes.
  public func markExpiredInBackground(reason: String) {
    cancel(hostId: nil, reason: reason, deferFailure: true)
  }

  /// A disconnected host must not inherit a delayed answer when it comes back online.
  public func invalidate(hostId: String, reason: String) {
    cancel(hostId: hostId, reason: reason, deferFailure: !isForeground)
  }

  /// Forget the old pairing's work before another host or account can take its place.
  public func discard(hostId: String? = nil) {
    cancel(hostId: hostId, reason: nil, deferFailure: false)
    deferredForegroundFailures.removeAll { hostId == nil || $0.hostId == hostId }
  }

  private func cancel(hostId: String?, reason: String?, deferFailure: Bool) {
    let stillActive = records.filter { hostId == nil || $0.value.entry.hostId == hostId }
    for (key, record) in stillActive {
      record.sleepTask?.cancel()
      record.sendTask?.cancel()
      records[key] = nil
      pending[key] = nil
      if !record.committed { onToastDismiss?(key) }
      record.onUndo()
      guard let reason else { continue }
      let failure = record.entry.failure(reason)
      if deferFailure {
        appendDeferredFailure(failure)
      } else {
        record.onFailure(reason)
        onForegroundFailure?(failure)
      }
    }
    if !stillActive.isEmpty { onChange?() }
  }

  /// Drains failures recorded while the app was away from the foreground.
  public func consumeDeferredFailures() -> [SendFailure] {
    let out = deferredForegroundFailures
    deferredForegroundFailures.removeAll()
    return out
  }

  @discardableResult
  private func commitIfNeeded(key: String) -> Task<Void, Never>? {
    guard let record = records[key] else { return nil }
    if let existing = record.sendTask { return existing }
    return startCommit(key: key, record: record)
  }

  @discardableResult
  private func startCommit(key: String, record: Record) -> Task<Void, Never> {
    if let existing = record.sendTask { return existing }
    record.committed = true
    record.sleepTask?.cancel()
    record.sleepTask = nil
    pending[key]?.phase = .sending
    onToastDismiss?(key)
    onChange?()

    let task = Task { @MainActor [weak self, weak record] in
      guard let self, let record, self.records[key] === record, !Task.isCancelled else { return }
      do {
        try await record.send()
        guard self.records[key] === record else { return }
        self.records[key] = nil
        self.pending[key] = nil
        self.onChange?()
        record.onSuccess()
      } catch {
        guard self.records[key] === record else { return }
        self.records[key] = nil
        self.pending[key] = nil
        self.onChange?()
        let reason = error.localizedDescription
        record.onUndo()
        record.onFailure(reason)
        let failure = record.entry.failure(reason)
        if self.isForeground {
          self.onForegroundFailure?(failure)
        } else {
          self.appendDeferredFailure(failure)
        }
      }
    }
    record.sendTask = task
    return task
  }

  private func appendDeferredFailure(_ failure: SendFailure) {
    deferredForegroundFailures.removeAll { $0.id == failure.id }
    deferredForegroundFailures.append(failure)
  }
}

/// Display label priority for a session's agent/Bot row: live resolved Bot name, then the name
/// recorded on the session, then the harness agent name.
public enum SessionActorLabel {
  public static func resolve(
    resolvedBotName: String?,
    recordedBotName: String?,
    agentName: String
  ) -> String {
    if let resolvedBotName, !resolvedBotName.isEmpty { return resolvedBotName }
    if let recordedBotName, !recordedBotName.isEmpty { return recordedBotName }
    return agentName
  }
}
