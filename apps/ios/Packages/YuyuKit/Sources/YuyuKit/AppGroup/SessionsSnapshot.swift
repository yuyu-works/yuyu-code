import Foundation

/// 会话小组件使用的快照数据：汇总所有电脑上待处理与运行中的数量及前若干条目，
/// 由主 App 写入 App Group，小组件本身不直接访问主机。
public struct SessionsSnapshot: Codable, Hashable, Sendable {
  public struct Row: Codable, Hashable, Sendable, Identifiable {
    /// 所属主机标识，点击条目时用于深链跳转。
    public var hostId: String
    /// 会话或工作流任务的标识。
    public var itemId: String
    public var isTask: Bool
    public var title: String
    /// 会话对应的智能体标识；工作流任务为空，改用步骤环表示。
    public var agentId: String?
    /// 工作流任务各步骤状态，用于绘制分段进度环。
    public var steps: [StepState]?
    /// 是否处于等待用户处理的状态。
    public var waits: Bool
    /// 请求内容或当前正在执行的步骤/命令摘要。
    public var line: String?
    /// 开始等待或本轮开始的时间戳（毫秒）。
    public var since: Double
    /// 所属电脑显示名称（如 "MacBook Pro"），旧快照中为空。
    public var hostName: String?
    /// 所属电脑系统名（如 "macOS"、"Linux"），用于绘制系统图标。
    public var platform: String?
    /// 摘要行是否为终端命令，决定是否使用等宽字体与终端图标。
    public var isCommand: Bool?
    /// True when `line` names a file path or address rather than free-form agent copy.
    public var isFile: Bool?
    /// 运行中会话的计划已完成步数与总步数。
    public var planDone: Int?
    public var planTotal: Int?
    /// 主机 Ed25519 签名 ID（用于桌面小组件内联审批 Intent 回传主机），旧快照为空。
    public var signingHostId: String?
    /// 等待审批请求 ID，用于小组件安全内联审批。
    public var requestId: String?
    /// 安全可一键允许的一次性选项 ID（开启审批锁或高危/多行命令时为空）。
    public var allowOptionId: String?
    /// 对应的拒绝选项 ID。
    public var denyOptionId: String?
    /// 是否为 Agent 提问卡片（与命令/文件权限审批区分视觉文案）。
    public var isQuestion: Bool?
    /// 提问卡片的总选项数（用于展示「提问 · N 项」等精炼提示）。
    public var optionsCount: Int?
    /// True when this row represents a Bot conversation or work session; nil in older snapshots.
    public var isBot: Bool?
    /// Display name of the owning Bot when `isBot == true`; nil in older snapshots.
    public var botName: String?
    /// The owning Bot as `BotFaces` keys it, for its face.
    public var faceKey: String?
    /// The folder's project; nil for a session without one.
    public var projectName: String?
    public var projectPath: String?
    /// The folder is a Git repository; nil when it is not.
    public var projectIsRepo: Bool?
    /// What a request is about in the agent's words, above the command in `line`.
    public var ask: String?
    /// What allowing the request leads to, when it is more than a change in the folder.
    public var caution: String?
    /// A request that cannot be undone, which opens the app instead of being answered here.
    public var destructive: Bool?
    /// The first question's options, at most `mostOptions` of them, for a request a tap can answer.
    public var options: [Option]?
    /// A turn that ended and was not read yet, that failed, and when it ended.
    public var unread: Bool?
    public var failed: Bool?
    public var endedAt: Double?
    public var pullRequest: Int?
    /// What the last turn changed.
    public var files: Int?
    public var added: Int?
    public var removed: Int?

    /// One answer to a question, as the notice's reply names it.
    public struct Option: Codable, Hashable, Sendable, Identifiable {
      public var id: String
      public var name: String

      public init(id: String, name: String) {
        self.id = id
        self.name = name
      }
    }

    public static let mostOptions = 4

    /// Options eligible for one-tap Home Screen widget approval.
    public struct InlinePermissionDecision: Equatable, Sendable {
      public var requestId: String
      public var allowOptionId: String
      public var denyOptionId: String?

      public init(requestId: String, allowOptionId: String, denyOptionId: String?) {
        self.requestId = requestId
        self.allowOptionId = allowOptionId
        self.denyOptionId = denyOptionId
      }
    }

    /// Result of re-validating a widget inline allow tap against the host's live open entries.
    public enum WidgetAllowRevalidation: Equatable, Sendable {
      case allowed
      case notFound
      case rejected
    }

    /// Resolves whether a tool permission request may show one-tap Allow once / Deny buttons on a
    /// Home Screen widget. Requires no active lock, no extra access request, non-destructive risk,
    /// no file edit/delete/move (diffs are never shown on widgets), full single-line visibility,
    /// and an explicit `.allowOnce` option (never falls back to `.allowAlways`).
    public static func widgetInlinePermission(
      for tool: ToolEntry,
      folder: String?,
      blockInlineAllow: Bool
    ) -> InlinePermissionDecision? {
      guard !blockInlineAllow,
        let permission = tool.permission,
        tool.permissionResult == nil,
        !tool.asksForAccess,
        tool.effectivePermissionRisk != .destructive,
        tool.toolKind != .delete,
        tool.toolKind != .edit,
        tool.toolKind != .move,
        tool.fileDiffs(folder: folder).isEmpty
      else { return nil }
      if permission.elicitation != nil || permission.plan != nil || permission.questions?.isEmpty == false {
        return nil
      }
      guard tool.toolKind == .execute || tool.toolKind == .read || tool.toolKind == .fetch else {
        return nil
      }
      guard AskedSubject(tool, folder: folder).isWholeInLine else { return nil }
      guard let allow = permission.options.first(where: { $0.kind == .allowOnce }) else { return nil }
      let deny =
        (permission.options.first { $0.kind == .rejectOnce } ?? permission.options.first { !$0.kind.allows })?.id
      return InlinePermissionDecision(requestId: permission.requestId, allowOptionId: allow.id, denyOptionId: deny)
    }

    /// Re-validates a widget allow tap against the host's live waiting entries so stale snapshots
    /// (for example `.allowAlways`, `.edit`, `asksForAccess`, or destructive requests) cannot be
    /// approved outside the app.
    public static func revalidateWidgetAllow(
      entries: [ThreadEntry],
      requestId: String,
      optionId: String,
      folder: String?,
      blockInlineAllow: Bool
    ) -> WidgetAllowRevalidation {
      let matchingTool: ToolEntry? = entries.compactMap { entry -> ToolEntry? in
        switch entry {
        case .tool(let tool) where tool.permission?.requestId == requestId && tool.permissionResult == nil:
          return tool
        case .botWorkRequest(let work) where work.waits && work.permission?.requestId == requestId:
          return work.syntheticToolEntry
        default:
          return nil
        }
      }.first
      guard let tool = matchingTool else { return .notFound }
      guard let decision = widgetInlinePermission(for: tool, folder: folder, blockInlineAllow: blockInlineAllow),
        decision.allowOptionId == optionId
      else { return .rejected }
      return .allowed
    }

    public var id: String { "\(hostId)/\(isTask ? "task/" : "")\(itemId)" }

    /// Whether `line` names a command, file path, or address that must be shown whole before Allow
    /// is offered on a Home Screen widget.
    public var isCodeRequest: Bool { isCommand == true || isFile == true }

    /// What a request is about: the agent's words, the question, else what it does.
    public func requestHeading(
      runCommand: String = "Run a command",
      waitingForYou: String = "Waiting for you"
    ) -> String {
      if let ask, !ask.isEmpty { return ask }
      if isTask { return line ?? title }
      return line.map { isQuestion == true || isCommand != true ? $0 : runCommand } ?? waitingForYou
    }

    /// The command or file under `heading`; nil when there is no line or `heading` repeats it.
    public func requestCommand(heading: String) -> String? {
      guard waits, !isTask, isQuestion != true, let line, !line.isEmpty, line != heading else { return nil }
      return line
    }

    /// Layout fit for a Home Screen widget slot. Non-code requests have no command to clip and
    /// count as whole; code requests without a displayable line never count as whole.
    public func commandFit(
      heading: String, maxLines: Int, availableWidth: Double
    ) -> AskedSubject.CardCommandFit {
      guard isCodeRequest else {
        return AskedSubject.CardCommandFit(fitsWhole: true, lines: 1)
      }
      guard let command = requestCommand(heading: heading) else {
        return AskedSubject.CardCommandFit(fitsWhole: false, lines: 1)
      }
      return AskedSubject.cardCommandFit(
        command,
        maxLines: maxLines,
        availableWidth: availableWidth,
        isCommand: isCommand == true,
        fontSize: AskedSubject.CardCommandFit.widgetFontSize)
    }

    /// 构造供桌面小组件内联审批使用的 `PushNotice`，缺少安全审批字段或命令未完整展示时返回 nil。
    public var inlineNotice: PushNotice? {
      inlineNotice(
        heading: requestHeading(),
        maxLines: 3,
        availableWidth: AskedSubject.CardCommandFit.widgetMediumWidth)
    }

    /// Returns an inline approval `PushNotice` only when this widget slot can show the entire
    /// command or file path at a readable size.
    public func inlineNotice(heading: String, maxLines: Int, availableWidth: Double) -> PushNotice? {
      guard waits, !isTask, destructive != true, let signingHostId, !signingHostId.isEmpty,
        let requestId, !requestId.isEmpty, let allowOptionId, !allowOptionId.isEmpty,
        commandFit(heading: heading, maxLines: maxLines, availableWidth: availableWidth).fitsWhole
      else { return nil }
      return PushNotice(
        host: signingHostId,
        hostName: hostName ?? "",
        tag: "widget:\(itemId):\(requestId)",
        kind: .permission,
        sessionId: itemId,
        agentId: agentId,
        requestId: requestId,
        allow: allowOptionId,
        deny: denyOptionId,
        requestText: LiveActivityFeedback.normalizeText(line))
    }

    /// The question a tap on one of `options` answers, by the option's place in the list.
    public var questionNotice: PushNotice? {
      guard waits, !isTask, isQuestion == true, options?.isEmpty == false, let signingHostId, !signingHostId.isEmpty,
        let requestId, !requestId.isEmpty
      else { return nil }
      return PushNotice(
        host: signingHostId, hostName: hostName ?? "", tag: "widget:\(itemId):\(requestId)", kind: .permission,
        sessionId: itemId, agentId: agentId, requestId: requestId,
        requestText: LiveActivityFeedback.normalizeText(line))
    }

    public init(
      hostId: String, itemId: String, isTask: Bool = false, title: String, agentId: String? = nil,
      steps: [StepState]? = nil, waits: Bool, line: String? = nil, since: Double,
      hostName: String? = nil, platform: String? = nil, isCommand: Bool? = nil,
      planDone: Int? = nil, planTotal: Int? = nil,
      signingHostId: String? = nil, requestId: String? = nil,
      allowOptionId: String? = nil, denyOptionId: String? = nil,
      isQuestion: Bool? = nil, optionsCount: Int? = nil,
      isBot: Bool? = nil, botName: String? = nil
    ) {
      self.hostId = hostId
      self.itemId = itemId
      self.isTask = isTask
      self.title = title
      self.agentId = agentId
      self.steps = steps
      self.waits = waits
      self.line = line
      self.since = since
      self.hostName = hostName
      self.platform = platform
      self.isCommand = isCommand
      self.planDone = planDone
      self.planTotal = planTotal
      self.signingHostId = signingHostId
      self.requestId = requestId
      self.allowOptionId = allowOptionId
      self.denyOptionId = denyOptionId
      self.isQuestion = isQuestion
      self.optionsCount = optionsCount
      self.isBot = isBot
      self.botName = botName
    }
  }

  /// 等待处理的请求总数（包含工作流等待步骤）。
  public var needs: Int
  /// 正在运行中的会话或任务数量。
  public var running: Int
  /// Full computer totals before limiting the rows shown in the widget.
  public private(set) var runningByHost: [String: Int]?
  /// 按“待处理（最新在前）→ 运行中（最新开始在前）”排序的条目列表。
  public var rows: [Row]
  /// 当前在线电脑数，用于 Large 看板底栏。
  public var onlineHosts: Int?
  /// 今日已完成会话数，用于空闲态与纯运行态底栏提示。
  public var finishedToday: Int?
  /// 快照写入时间戳（毫秒），用于底栏同步时间展示。
  public var syncedAt: Double?
  /// 已知主机 ID 到显示名称的映射，供桌面小组件按电脑筛选使用。
  public var hostNames: [String: String]?
  /// The system each computer runs, for its mark.
  public var hostSystems: [String: String]?
  /// The computers that cannot be reached, with when each was last heard from (milliseconds, 0
  /// when unknown).
  public var offline: [String: Double]?
  /// Turns that ended, the latest first: what a quiet widget shows.
  public var recent: [Row]?
  public var bots: [BotCard]?
  public var projects: [ProjectCard]?
  /// The user keeps request details off the Lock Screen.
  public var hidesDetails: Bool?

  /// 快照最多保留的条目数（满足 Large 工作台同时展示待处理与运行中两区，并兼顾单机筛选）。
  public static let shown = 10

  public init(
    needs: Int = 0, running: Int = 0, runningByHost: [String: Int]? = nil, rows: [Row] = [],
    onlineHosts: Int? = nil, finishedToday: Int? = nil, syncedAt: Double? = nil,
    hostNames: [String: String]? = nil
  ) {
    self.needs = needs
    self.runningByHost = runningByHost
    self.running = runningByHost?.values.reduce(0, +) ?? running
    self.rows = Self.ordered(rows)
    self.onlineHosts = onlineHosts
    self.finishedToday = finishedToday
    self.syncedAt = syncedAt
    self.hostNames = hostNames
  }

  /// 按指定主机 ID 过滤会话快照；为空时返回全部电脑的汇总视图。
  public func filtered(hostId: String?) -> SessionsSnapshot {
    guard let hostId, !hostId.isEmpty else { return self }
    var shown = narrowed { $0.hostId == hostId }
    if let running = runningByHost?[hostId] { shown.running = running }
    shown.bots = bots?.filter { $0.hostId == hostId }
    shown.projects = projects?.filter { $0.hostId == hostId }
    return shown
  }

  /// What one Bot has out, with its own requests.
  public func filtered(bot key: String) -> SessionsSnapshot { narrowed { $0.faceKey == key } }

  /// One project's sessions.
  public func filtered(project key: String) -> SessionsSnapshot {
    narrowed { row in row.projectPath.map { ProjectCard.key(hostId: row.hostId, path: $0) } == key }
  }

  private func narrowed(_ keep: (Row) -> Bool) -> SessionsSnapshot {
    let matched = rows.filter(keep)
    var shown = SessionsSnapshot(
      needs: matched.count(where: \.waits), running: matched.count { !$0.waits }, rows: matched,
      onlineHosts: onlineHosts, syncedAt: syncedAt, hostNames: hostNames)
    shown.hostSystems = hostSystems
    shown.offline = offline
    shown.recent = recent?.filter(keep)
    shown.hidesDetails = hidesDetails
    return shown
  }

  /// 返回可用于小组件配置下拉的主机选项列表（按名称排序）。
  public var availableHosts: [(id: String, name: String)] {
    var map = hostNames ?? [:]
    for row in rows where !row.hostId.isEmpty {
      if map[row.hostId] == nil, let name = row.hostName, !name.isEmpty {
        map[row.hostId] = name
      }
    }
    return map.map { (id: $0.key, name: $0.value) }.sorted {
      $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
    }
  }

  /// Work on one computer, before the widget picks its visible rows. Home already groups
  /// descendants under their parent. Bot conversations and jobs live outside that tree.
  public struct ComputerActivity {
    public let running: Int
    public private(set) var runningBots: [SessionSummary] = []
    public private(set) var finishedBotsToday = 0

    public init(
      nodes: some Sequence<HomeTreeNode>, summaries: [String: SessionSummary], startOfDayMs: Double,
      isArchivedChat: (SessionSummary) -> Bool, isWaiting: (String) -> Bool = { _ in false }
    ) {
      for summary in summaries.values where summary.origin == .botMain || summary.origin == .botWork {
        guard let bucket = SessionsSnapshot.classifyBotSession(summary, startOfDayMs: startOfDayMs),
          bucket == .running || bucket == .finishedToday,
          summary.parentId == nil || !HomeTreeBuilder.isArchived(summary.id, summaries: summaries),
          summary.origin != .botMain || !isArchivedChat(summary)
        else { continue }
        if bucket == .running {
          if !isWaiting(summary.id) { runningBots.append(summary) }
        } else {
          finishedBotsToday += 1
        }
      }
      running = nodes.count(where: \.running) + runningBots.count
    }
  }

  /// Classification of an active Bot session (`bot_main` / `bot_work`) for widget snapshots,
  /// aligning with `LiveActivitySync` semantics (isolating read-only `bot_work` approvals).
  public enum BotSessionBucket: Hashable, Sendable {
    case waiting(requests: Int)
    case running
    case finishedToday
    case idle
  }

  /// Classifies a non-archived, non-prepared Bot session for widget snapshot aggregation.
  /// Returns `nil` for non-Bot, archived, or prepared sessions.
  public static func classifyBotSession(
    _ summary: SessionSummary, startOfDayMs: Double
  ) -> BotSessionBucket? {
    guard summary.archivedAt == nil, summary.prepared == nil else { return nil }
    let waits = summary.permissionCount > 0 || summary.attention == .permission
    let working = summary.status.isRunning || summary.status == .starting
    switch summary.origin {
    case .botMain:
      if waits {
        return .waiting(requests: max(1, summary.permissionCount))
      }
      if working {
        return .running
      }
      return summary.updatedAt >= startOfDayMs ? .finishedToday : .idle
    case .botWork:
      // Read-only bot_work sessions never expose direct widget approvals; bot-handled or
      // escalated permissions remain represented as running while active.
      if working || waits || summary.status == .awaitingPermission {
        return .running
      }
      return summary.updatedAt >= startOfDayMs ? .finishedToday : .idle
    default:
      return nil
    }
  }

  /// Composes a widget row title for a Bot session, prefixing `botName` when a distinct session
  /// or chat title is also present so existing widget cards identify Bot chats clearly.
  public static func botRowTitle(botName: String?, sessionTitle: String?) -> String {
    let trimmedBot = botName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedSession = sessionTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanBot = (trimmedBot?.isEmpty == false) ? trimmedBot : nil
    let cleanSession = (trimmedSession?.isEmpty == false) ? trimmedSession : nil
    switch (cleanBot, cleanSession) {
    case (let bot?, let title?):
      if title.localizedCaseInsensitiveCompare(bot) == .orderedSame
        || title.lowercased().hasPrefix("\(bot.lowercased()) ·")
      {
        return title
      }
      return "\(bot) · \(title)"
    case (let bot?, nil):
      return bot
    case (nil, let title?):
      return title
    case (nil, nil):
      return ""
    }
  }

  /// 待处理优先排前，其次是运行中，各自按时间倒序并截断至展示上限。
  static func ordered(_ rows: [Row]) -> [Row] {
    let waiting = rows.filter(\.waits).sorted { $0.since > $1.since }
    let running = rows.filter { !$0.waits }.sorted { $0.since > $1.since }
    return Array((waiting + running).prefix(shown))
  }
}

extension AppGroupFile {
  /// 会话标题与请求内容受系统锁屏保护，确保未解锁时维持上次安全时间线。
  public static func sessions(in folder: URL) -> Self where Value == SessionsSnapshot {
    Self(url: folder.appending(path: "sessions.json"), protection: .completeFileProtectionUnlessOpen)
  }
}
