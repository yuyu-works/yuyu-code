import Foundation

/// What the notification extension leaves in a notification it opened, for the app: enough to open
/// its session, answer its request, mute its session, and tell when it no longer applies.
public struct PushNotice: Codable, Hashable, Sendable, CustomStringConvertible {
  public var description: String { "PushNotice(\(kind.rawValue))" }

  /// 权限审批通知分类：允许一次 + 打开 + 拒绝，或仅允许一次 + 打开。
  public static let permissionCategory = "permission"
  public static let allowOnlyCategory = "permission.allow"
  /// Destructive permission notification category: Open and Deny only, never Allow.
  public static let denyOnlyCategory = "permission.deny"
  /// 单选提问快捷分类（2 项或 3 项，结合正文编号项长按直选，同时支持打字自定义回答）。
  public static let question2Category = "question.2"
  public static let question3Category = "question.3"
  /// 自由输入或超过 3 项单题提问分类（支持直接打字提交自定义回答或打开 App）。
  public static let questionReplyCategory = "question.reply"
  /// 常规会话事件分类（回合完成 / 报错 / Routine 完成）：打开 + 静音此会话。
  public static let sessionCategory = "session.mute"
  /// Completed Bot deliverable notification category: View artifact + Open + Mute this session.
  public static let deliverableCategory = "bot.deliverable"
  /// What a Bot said or finished: write back, open, or keep it quiet for an hour.
  public static let botCategory = "bot.message"
  /// 套餐额度告警分类：直达用量页。
  public static let planLimitCategory = "plan.limit"

  /// 各分类绑定的动作标识符。
  public static let allowAction = "allow"
  public static let denyAction = "deny"
  public static let openAction = "open"
  public static let muteAction = "mute"
  public static let viewArtifactAction = "view.artifact"
  public static let questionOptionPrefix = "question."
  public static let questionReplyAction = "question.reply"
  public static let botReplyAction = "bot.reply"
  public static let quietAction = "bot.quiet"

  private static let key = "kettu"

  public enum Kind: String, Codable, Hashable, Sendable {
    case permission, turnEnded, error, routineEnded, routinePaused, planLimit, subscriptionExpiry, deviceRequest,
      deviceJoined
  }

  /// The id of the host that sent it, as its notifications name it.
  public var host: String
  public var hostName: String
  public var tag: String
  public var kind: Kind
  public var sessionId: String?
  /// The workflow it is about, in place of a session.
  public var taskId: String?
  public var agentId: String?
  public var requestId: String?
  /// The device that joined the host.
  public var deviceId: String?
  /// The options that answer the request once, by the agent's ids.
  public var allow: String?
  public var deny: String?
  /// 单选提问在通知长按菜单中对应的 2–3 个选项 ID（按展示顺序对应 question.0/1/2）。
  public var quickOptionIds: [String]?
  /// True when the notification represents a single non-multi-select question that supports inline
  /// custom text replies from the Lock Screen without unlocking.
  public var allowsTextReply: Bool?
  /// Optional notification sound scenario override carried from the host (such as `bot` or `subtask`).
  public var soundScenario: YuyuNotificationSoundScenario?
  /// Bot identifier for Bot completion pushes (`turn-ended`); nil for regular sessions or older hosts.
  public var botId: String?
  /// Display name of the Bot that returned deliverables; nil for regular sessions or older hosts.
  public var botName: String?
  /// Number of deliverables attached to a completed Bot work request.
  public var deliverableCount: Int?
  /// Primary deliverable metadata enabling a direct "View artifact" action from the notification.
  public var primaryDeliverable: PushDeliverable?
  /// Optional plan limit level (`"warning"`, `"reached"`, or `"reset"`) carried on `.planLimit` notices.
  public var limitLevel: String?
  /// Digests of the opaque event keys, shared by different computers reporting the same event.
  public var subscriptionKeys: [String]?
  public var subscriptionReplay: Bool?
  var subscriptionRoute: String?
  var subscriptionSentAt: Date?
  /// The Bot whose chat or job it is, as `BotCard.key` names it.
  public var botKey: String?
  /// What was typed as an answer that wasn't used, on the notification that says so. Only the person
  /// takes that one away: the text is nowhere else.
  public var typed: String?
  private var replyOwner: ReplyOwner?
  private var requestGone: Bool?

  /// The pairing key identifies the computer independently of its notification signer.
  public struct ReplyOwner: Codable, Hashable, Sendable {
    private let account: String
    private let instance: String
    private let host: String

    public init?(account: String?, instance: String, host: String) {
      guard let account, !account.isEmpty, !instance.isEmpty, !host.isEmpty else { return nil }
      self.account = account
      self.instance = instance
      self.host = host
    }
  }

  public func replyText(for owner: ReplyOwner?) -> String? {
    guard let owner, replyOwner == owner else { return nil }
    return typed
  }

  /// The answered request's own short text (nil when redacted or absent), used for Live Activity confirmation.
  public var requestText: String?
  /// Inbox summary item opened when tapping an auto-archive completion notification (`turn-ended`).
  public var inboxItemId: String?

  public init(
    host: String, hostName: String, tag: String, kind: Kind, sessionId: String? = nil, agentId: String? = nil,
    requestId: String? = nil, deviceId: String? = nil, allow: String? = nil, deny: String? = nil,
    quickOptionIds: [String]? = nil, allowsTextReply: Bool? = nil,
    soundScenario: YuyuNotificationSoundScenario? = nil,
    botId: String? = nil, botName: String? = nil, deliverableCount: Int? = nil,
    primaryDeliverable: PushDeliverable? = nil,
    limitLevel: String? = nil, requestText: String? = nil, inboxItemId: String? = nil
  ) {
    self.host = host
    self.hostName = hostName
    self.tag = tag
    self.kind = kind
    self.sessionId = sessionId
    self.agentId = agentId
    self.requestId = requestId
    self.deviceId = deviceId
    self.allow = allow
    self.deny = deny
    self.quickOptionIds = quickOptionIds
    self.allowsTextReply = allowsTextReply
    self.soundScenario = soundScenario
    self.botId = botId
    self.botName = botName
    self.deliverableCount = deliverableCount
    self.primaryDeliverable = primaryDeliverable
    self.limitLevel = limitLevel
    self.requestText = requestText
    self.inboxItemId = inboxItemId
  }

  /// The notice of a notification's content; nil for content no notification shows.
  public init?(_ content: PushContent) {
    let kind: Kind
    var agentId: String? = content.facts.agentId
    var requestId: String?
    var deviceId: String?
    var actions: PushActions?
    var quickOptionIds: [String]?
    var allowsTextReply: Bool?
    var requestText: String?
    var inboxItemId: String?

    switch content.kind {
    case .permission(_, let request, let answers):
      kind = .permission
      requestId = request
      actions = answers
      let shown = content.shownText
      requestText =
        (shown.title != nil && !content.facts.redacted) ? LiveActivityFeedback.normalizeText(shown.body) : nil
      let isQuestion = content.facts.actionKind == "question" || content.facts.quickOptions?.target == .question
      // Allow Lock Screen quick choice and inline text reply only when details are visible and this
      // is a single non-multi-select question with a requestId, preventing blind answers.
      if !content.facts.redacted, !content.facts.requireFaceIDToAllow,
        content.title != nil, content.body != nil, request != nil, isQuestion
      {
        let quick = content.facts.quickOptions
        let singleQuestion = (quick?.questionCount ?? 1) == 1 && !(quick?.multiSelect ?? false)
        if singleQuestion {
          allowsTextReply = true
          if let quick,
            quick.target == .question,
            quick.total <= LiveQuickOptions.maxItems,
            (2...3).contains(quick.items.count)
          {
            quickOptionIds = quick.items.map(\.id)
          }
        }
      }
    case .turnEnded:
      kind = .turnEnded
      requestId = content.facts.requestId
      inboxItemId = content.facts.inboxItemId
    case .error:
      kind = .error
      requestId = content.facts.requestId
    case .routineEnded: kind = .routineEnded
    case .routinePaused(let agent):
      kind = .routinePaused
      agentId = agent
    case .subscriptionExpiry(let alert):
      self.init(
        host: content.host, hostName: alert.safeHost(content.hostName), tag: content.tag,
        kind: .subscriptionExpiry, agentId: alert.agentId, limitLevel: alert.level.rawValue)
      subscriptionKeys = alert.digests
      subscriptionRoute = alert.route
      subscriptionSentAt = alert.sentAt
      return
    case .planLimit(let agent):
      kind = .planLimit
      agentId = agent
    case .deviceRequest(let request):
      kind = .deviceRequest
      requestId = String(request)
    case .deviceJoined(let device):
      kind = .deviceJoined
      deviceId = device
    case .withdraw, .waiting, .running, .limit, .feedback, .activity: return nil
    }

    let isDestructive = content.facts.risk == .destructive
    let bodyAllowsQuickApprove =
      !content.facts.redacted && !content.facts.requireFaceIDToAllow
      && content.title != nil && content.allowsQuickApproval(showing: content.shownText.body)
    let allowId = (isDestructive || !bodyAllowsQuickApprove) ? nil : actions?.allow.optionId
    let denyId = actions?.deny?.optionId ?? content.facts.denyOnly?.optionId
    if isDestructive {
      quickOptionIds = nil
      allowsTextReply = nil
    }

    let detailsVisible = content.title != nil && content.body != nil && !content.facts.redacted
    self.init(
      host: content.host, hostName: content.hostName, tag: content.tag, kind: kind,
      sessionId: content.taskId == nil ? content.sessionId : nil, agentId: agentId, requestId: requestId,
      deviceId: deviceId, allow: allowId,
      deny: denyId, quickOptionIds: quickOptionIds, allowsTextReply: allowsTextReply,
      soundScenario: content.facts.soundScenario,
      botId: content.facts.botId,
      botName: detailsVisible ? content.facts.botName : nil,
      deliverableCount: detailsVisible ? content.facts.deliverableCount : nil,
      primaryDeliverable: detailsVisible ? content.facts.primaryDeliverable : nil,
      limitLevel: content.facts.limitLevel,
      requestText: requestText, inboxItemId: inboxItemId)
    taskId = content.taskId
  }

  /// Whether a workflow's notice still says something: it waits for the user, or nobody saw its end.
  public func applies(to task: TaskSummary?) -> Bool {
    guard let task, task.archivedAt == nil else { return false }
    return kind == .permission ? task.needsYou : task.unread
  }

  /// The caller resolves the notification signer to this app host before looking up the summary.
  public func inboxSummary(_ scoped: ScopedAgentInboxItem?, on hostId: String) -> AgentInboxItem? {
    guard kind == .turnEnded, let scoped, scoped.hostId == hostId,
      scoped.item.id == inboxItemId, scoped.item.sessionId == sessionId, scoped.item.autoArchiveSummary == true
    else { return nil }
    return scoped.item
  }

  /// Agent and request text safe to show on the Lock Screen Live Activity confirmation card.
  public func feedbackDetails(showDetails: Bool) -> (agentId: String?, requestText: String?) {
    showDetails ? (agentId, requestText) : (nil, nil)
  }

  /// The category whose actions answer or manage the notification, nil when none apply.
  public var category: String? {
    switch kind {
    case .permission:
      if let ids = quickOptionIds, requestId != nil, sessionId != nil {
        if ids.count == 2 { return Self.question2Category }
        if ids.count == 3 { return Self.question3Category }
      }
      guard requestId != nil, sessionId != nil else { return nil }
      if allowsTextReply == true {
        return Self.questionReplyCategory
      }
      if allow != nil {
        return deny == nil ? Self.allowOnlyCategory : Self.permissionCategory
      }
      return deny != nil ? Self.denyOnlyCategory : nil
    case .turnEnded:
      guard sessionId != nil else { return nil }
      if primaryDeliverable?.kind == .artifact,
        let artifactId = primaryDeliverable?.artifactId, !artifactId.isEmpty
      {
        return Self.deliverableCategory
      }
      return botKey == nil ? Self.sessionCategory : Self.botCategory
    case .error, .routineEnded:
      return sessionId == nil ? nil : botKey == nil ? Self.sessionCategory : Self.botCategory
    case .planLimit:
      return Self.planLimitCategory
    case .routinePaused, .subscriptionExpiry, .deviceRequest, .deviceJoined:
      return nil
    }
  }

  /// Whether a remote push permission body shows the full subject on one line without truncation,
  /// hidden characters, wide padding gaps, or chained shell steps, allowing an inline Allow action
  /// even when an older host sends `actions.allow` for long or complex commands.
  public static func allowsRemoteQuickApproval(_ body: String?) -> Bool {
    guard let raw = body?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return false }
    guard !raw.contains(where: \.isNewline) else { return false }
    let shown = YuyuBrand.permissionBody(raw, style: .approvalLayout)
    if shown.contains("…") || shown.contains("...") || raw.contains("…") || raw.contains("...") {
      return false
    }
    let gap = String(repeating: " ", count: 16)
    if raw.contains(gap) || shown.contains(gap) {
      return false
    }
    let hasHidden: (String) -> Bool = { text in
      text.unicodeScalars.contains {
        $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
      }
    }
    guard !hasHidden(raw), !hasHidden(shown) else { return false }
    let multiStepOperators = ["&&", "||", ";", "|"]
    if multiStepOperators.contains(where: { raw.contains($0) || shown.contains($0) }) {
      return false
    }
    return AskedSubject.fitsLine(raw) && AskedSubject.fitsLine(shown)
  }

  /// Outcome of re-reading live session entries before allowing a request from a notification.
  public enum NotificationAllowCheck: Equatable, Sendable {
    /// Safe to submit the permission answer (including all regular session requests).
    case allow
    /// Escalated Bot work file change without shown change details; user must open the app.
    case rejectUnshownBotWorkEdit
    case rejectCommandContext
    /// Request is no longer waiting in the session.
    case notFound
  }

  /// Checks live session entries for a non-widget notification Allow action. Refuses escalated Bot
  /// work edits that lack both diff content and `rawInput` change details, without blocking Bot
  /// edits that carry changes, long-path deletes/moves, or regular sessions.
  public static func checkNotificationAllow(
    entries: [ThreadEntry], requestId: String
  ) -> NotificationAllowCheck {
    for entry in entries {
      switch entry {
      case .botWorkRequest(let work) where work.waits && work.permission?.requestId == requestId:
        if work.commandInput != nil || work.permission?.commandPreview != nil { return .rejectCommandContext }
        if work.lacksEditChanges {
          return .rejectUnshownBotWorkEdit
        }
        return .allow
      case .tool(let tool) where tool.permissionResult == nil && tool.permission?.requestId == requestId:
        if tool.commandInput != nil || tool.permission?.commandPreview != nil { return .rejectCommandContext }
        return .allow
      default:
        continue
      }
    }
    return .notFound
  }

  public enum NotificationQuestionCheck: Equatable, Sendable {
    case allow, reject, notFound
  }

  /// Push previews may be clipped or absent. Validate the answer against the pending question.
  public func checkNotificationQuestion(entries: [ThreadEntry], choice: Int? = nil) -> NotificationQuestionCheck {
    guard kind == .permission, let id = requestId, !id.isEmpty else { return .reject }
    let matches = entries.compactMap { entry -> ToolEntry? in
      switch entry {
      case .tool(let tool) where tool.permissionResult == nil && tool.permission?.requestId == id:
        return tool
      case .botWorkRequest(let work) where work.waits && work.permission?.requestId == id:
        return work.syntheticToolEntry
      default: return nil
      }
    }
    guard let tool = matches.first else { return .notFound }
    guard matches.count == 1, let questions = tool.permission?.questions, questions.count == 1,
      let question = questions.first, !question.multiSelect,
      choice.map({ question.options.indices.contains($0) }) ?? question.allowsText
    else { return .reject }
    return .allow
  }

  /// Builds a single-question custom ("Something else") answer from inline notification text input.
  /// Returns nil when the typed string is empty or whitespace-only.
  public static func questionTextAnswer(from rawText: String) -> QuestionAnswer? {
    let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    return QuestionAnswer(question: 0, choices: [], text: trimmed)
  }

  /// The notice of the notification that says an answer wasn't used: it opens the same session and
  /// offers no answers itself. `typed` is what was written, kept until it is opened.
  public func unanswered(typed: String? = nil, owner: ReplyOwner? = nil, gone: Bool = false) -> PushNotice {
    var notice = self
    notice.allow = nil
    notice.deny = nil
    notice.quickOptionIds = nil
    notice.allowsTextReply = nil
    notice.typed = typed
    notice.replyOwner = typed == nil ? nil : owner
    notice.requestGone = gone ? true : nil
    return notice
  }

  /// Keep a draft or final feedback separate from the computer's session-wide notification tag.
  public var unansweredId: String {
    if typed != nil { return "typed:\(tag):\(requestId ?? "")" }
    return requestGone == true ? "gone:\(host):\(sessionId ?? ""):\(requestId ?? "")" : tag
  }

  public var keepsAnswerFeedback: Bool { typed != nil || requestGone == true }

  /// A session tag can cover several Inbox messages. Their read receipts carry the precise IDs.
  public func shouldRemove(tag: String, identifier: String, inboxItemId: String? = nil) -> Bool {
    !keepsAnswerFeedback && self.inboxItemId == inboxItemId && (identifier == tag || self.tag == tag)
  }

  /// Only muting a session (no answered request) clears its other notifications.
  public func shouldRemove(host: String, sessionId: String, answeredRequestId: String?) -> Bool {
    guard self.host == host, self.sessionId == sessionId, typed == nil else { return false }
    guard let answeredRequestId else { return true }
    return !answeredRequestId.isEmpty && kind == .permission && requestId == answeredRequestId && requestGone != true
  }

  /// 解析通知动作标识符中的单选提问选项 ID（如 "question.1" → quickOptionIds[1]）。
  public func questionOptionId(for actionIdentifier: String) -> String? {
    guard actionIdentifier.hasPrefix(Self.questionOptionPrefix),
      let index = Int(actionIdentifier.dropFirst(Self.questionOptionPrefix.count)),
      let ids = quickOptionIds,
      ids.indices.contains(index)
    else { return nil }
    return ids[index]
  }

  /// The notice in a notification's user info.
  public var userInfo: [String: String] {
    guard let data = try? JSONEncoder().encode(self) else { return [:] }
    return [Self.key: String(decoding: data, as: UTF8.self)]
  }

  /// The notice a notification carries, nil for one without.
  public init?(userInfo: [AnyHashable: Any]) {
    guard let text = userInfo[Self.key] as? String,
      let notice = try? JSONDecoder().decode(Self.self, from: Data(text.utf8))
    else { return nil }
    self = notice
  }
}

/// 锁屏通知中断分级（映射至 UNNotificationInterruptionLevel，保持 YuyuKit 纯 Foundation 无 UI 依赖）。
public enum PushInterruptionLevel: String, Codable, Hashable, Sendable {
  /// 高优时效性：审批、提问、报错、额度触顶、新设备请求加入（可穿透专注模式）。
  case timeSensitive
  /// 标准送达：回合完成、限额预警/重置、新设备已加入。
  case active
  /// 静默留痕：无异常的常规 Routine 完成，入通知中心不亮屏不打扰。
  case passive
}

/// What a notification shows of the content a host sealed:
/// - 开启详情：采用原生 3 层排版（`title` 为会话/事件核心，`subtitle` 固定呈现状态、电脑与智能体，`body` 保留最大宽度给正文）；
/// - 隐藏详情：严格脱敏不泄露任何标题与代码，但通过安全事件分级让用户判断紧急程度。
public struct PushPresentation: Hashable, Sendable {
  /// Age threshold after which delayed turn/routine completion alerts are downgraded to passive.
  public static let staleTurnAlertAge: TimeInterval = 15 * 60

  public var title: String
  public var subtitle: String
  public var body: String
  public var threadIdentifier: String
  /// Empty for a notification without actions.
  public var category: String
  public var interruptionLevel: PushInterruptionLevel
  public var relevanceScore: Double
  public var notice: PushNotice

  /// Nil for content no notification shows, such as a withdrawal or Live Activity state.
  public init?(_ content: PushContent) {
    self.init(content, now: nil)
  }

  /// Nil for content no notification shows, such as a withdrawal or Live Activity state.
  /// Pass `now` when presenting a live push so stale turn/routine completion alerts downgrade to passive.
  public init?(_ content: PushContent, now: Date?) {
    guard let notice = PushNotice(content) else { return nil }
    let isQuestion = content.facts.actionKind == "question" || content.facts.quickOptions?.target == .question

    if !content.facts.redacted, case (let rawTitle?, let rawBody?) = content.shownText {
      self.title = Self.cleanTitle(rawTitle, content: content, kind: notice.kind)
      self.subtitle = Self.buildSubtitle(content: content, notice: notice, isQuestion: isQuestion)
      let brandsBody =
        notice.kind == .permission && notice.taskId == nil && !isQuestion && content.facts.actionKind != "execute"
      self.body = Self.buildBody(
        rawBody: brandsBody ? YuyuBrand.permissionBody(rawBody) : rawBody, content: content,
        notice: notice)
    } else {
      let redacted =
        notice.taskId == nil
        ? Self.redactedCopy(kind: notice.kind, isQuestion: isQuestion, hostName: notice.hostName)
        : Self.redactedWorkflowCopy(kind: notice.kind, hostName: notice.hostName)
      self.title = redacted.title
      self.subtitle = redacted.subtitle
      self.body = redacted.body
    }

    self.threadIdentifier =
      notice.kind == .subscriptionExpiry
      ? "subscription-expiry"
      : "\(content.host):\(notice.taskId ?? notice.sessionId ?? notice.agentId ?? notice.kind.rawValue)"
    self.category = notice.category ?? ""
    var level = Self.level(for: notice.kind, limitLevel: notice.limitLevel)
    if let now,
      notice.kind == .turnEnded || notice.kind == .routineEnded,
      now.timeIntervalSince(content.at) > Self.staleTurnAlertAge
    {
      level = .passive
    }
    self.interruptionLevel = level
    self.relevanceScore = Self.relevance(for: level)
    self.notice = notice
  }

  /// Says whose session it is, by what the app last kept: a Bot's carries the Bot's name, and one
  /// in a project carries the project, whose notifications stack together. Nothing is added to a
  /// notification that keeps its details to itself.
  public mutating func tellWhose(_ faces: BotFaces, content: PushContent) {
    guard content.title != nil, content.body != nil, !content.facts.redacted, let sessionId = notice.sessionId else {
      return
    }
    let isQuestion = content.facts.actionKind == "question" || content.facts.quickOptions?.target == .question
    let statusPrefix = Self.statusPrefix(for: notice.kind, content: content, isQuestion: isQuestion)
    if let (key, face) = faces.face(forSession: sessionId) {
      notice.botKey = key
      category = notice.category ?? ""
      let chat = Self.botChatSubtitle(from: title, face: face, sessionId: sessionId)
      title = face.name
      subtitle = [statusPrefix, chat].filter { !$0.isEmpty }.joined(separator: " · ")
      threadIdentifier = "\(content.host):bot:\(key)"
    } else if let project = faces.projects?[sessionId], !project.isEmpty {
      subtitle = [statusPrefix, project].filter { !$0.isEmpty }.joined(separator: " · ")
      threadIdentifier = "\(content.host):project:\(project)"
    }
  }

  private static let mainChatLabels: Set<String> = ["Main chat", "主对话"]

  /// Removes the trailing completion marker on turn-ended titles because iOS notifications already
  /// express completion via their subtitle or Bot mood avatar. Auto-archive completion notices keep
  /// the Inbox summary headline verbatim.
  private static func cleanTitle(_ rawTitle: String, content: PushContent, kind: PushNotice.Kind) -> String {
    guard kind == .turnEnded else { return rawTitle }
    if content.facts.inboxItemId != nil { return rawTitle }
    if case .turnEnded(let turn) = content.parts { return turn.session }
    return stripDoneSuffix(rawTitle)
  }

  private static func stripDoneSuffix(_ title: String) -> String {
    var suffixes = [" · done", " · 已完成"]
    let marker = "\u{001F}"
    let localized = t("\(marker) · done")
    if localized.hasPrefix(marker) {
      let suffix = String(localized.dropFirst(marker.count))
      if !suffix.isEmpty, !suffixes.contains(suffix) { suffixes.append(suffix) }
    }
    for suffix in suffixes where title.hasSuffix(suffix) {
      let trimmed = String(title.dropLast(suffix.count))
      if !trimmed.isEmpty { return trimmed }
    }
    return title
  }

  /// Extracts the secondary chat or task label under a Bot notification, omitting the Bot's own
  /// name prefix and leaving the Bot's default main chat empty.
  private static func botChatSubtitle(from sessionTitle: String, face: BotFace, sessionId: String) -> String {
    if face.mainSessionId == sessionId { return "" }
    let trimmed = sessionTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty || trimmed == face.name { return "" }
    let prefix = "\(face.name) · "
    let remainder =
      trimmed.hasPrefix(prefix)
      ? String(trimmed.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
      : trimmed
    if remainder.isEmpty || mainChatLabels.contains(remainder) { return "" }
    return remainder
  }

  /// Short status prefix kept in Bot and project subtitles when user action or attention is needed.
  private static func statusPrefix(
    for kind: PushNotice.Kind, content: PushContent, isQuestion: Bool
  ) -> String {
    switch kind {
    case .error:
      if let code = content.facts.exitCode {
        return t("Error (exit \(code))")
      }
      return t("Error")
    case .permission:
      return isQuestion ? t("Question") : t("Needs approval")
    default:
      return ""
    }
  }

  /// 构建原生副标题：`[状态/关键指标, 电脑名, 智能体名]`，彻底避免长标题截断电脑名。
  private static func buildSubtitle(content: PushContent, notice: PushNotice, isQuestion: Bool) -> String {
    guard notice.taskId == nil else {
      return [ty("Workflow"), notice.hostName].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var parts: [String] = []
    switch notice.kind {
    case .permission:
      parts.append(isQuestion ? t("Question") : t("Needs approval"))
    case .turnEnded:
      if notice.inboxItemId != nil { break }
      if let botName = content.facts.botName, !botName.isEmpty {
        parts.append(ty("\(botName) returned"))
        if let count = content.facts.deliverableCount, count > 0 {
          parts.append(count == 1 ? ty("1 deliverable") : ty("\(count) deliverables"))
        }
      } else if let count = content.facts.deliverableCount, count > 0 {
        parts.append(t("Turn finished"))
        parts.append(count == 1 ? ty("1 deliverable") : ty("\(count) deliverables"))
      } else if let files = content.facts.changedFiles, files > 0 {
        parts.append(files == 1 ? t("Turn finished · 1 file") : t("Turn finished · \(files) files"))
      } else {
        parts.append(t("Turn finished"))
      }
    case .error:
      if let code = content.facts.exitCode {
        parts.append(t("Error (exit \(code))"))
      } else {
        parts.append(t("Error"))
      }
    case .routineEnded:
      parts.append(t("Routine"))
    case .routinePaused:
      parts.append(t("Routines paused"))
    case .subscriptionExpiry:
      return [ty("Subscription expiry"), notice.hostName].filter { !$0.isEmpty }.joined(separator: " · ")
    case .planLimit:
      if let win = content.facts.window, !win.isEmpty {
        parts.append(t("Plan limit · \(win)"))
      } else {
        parts.append(t("Plan limit"))
      }
    case .deviceRequest:
      parts.append(t("New device"))
    case .deviceJoined:
      parts.append(t("Device joined"))
    }

    if !content.hostName.isEmpty {
      parts.append(content.hostName)
    }
    if notice.botId == nil, let agent = Self.agentDisplayName(notice.agentId) {
      parts.append(agent)
    }
    return parts.joined(separator: " · ")
  }

  /// 2–3 项短单选提问时，在正文末尾附编号选项行，配合长按「Choose 1 / 2 / 3」零歧义直选。
  private static func buildBody(rawBody: String, content: PushContent, notice: PushNotice) -> String {
    guard notice.quickOptionIds != nil,
      let items = content.facts.quickOptions?.items,
      (2...3).contains(items.count)
    else {
      return rawBody
    }
    let choicesLine = items.enumerated().map { idx, item in
      "\(idx + 1). \(item.label)"
    }.joined(separator: "  ")
    return "\(rawBody)\n\(choicesLine)"
  }

  /// 锁屏隐私隐藏态（showDetails = false）下的安全分级脱敏文案，不暴露标题、命令或代码。
  private static func redactedCopy(
    kind: PushNotice.Kind, isQuestion: Bool, hostName: String
  ) -> (title: String, subtitle: String, body: String) {
    switch kind {
    case .permission:
      if isQuestion {
        return (t("Agent question"), hostName, t("A question is waiting for your choice"))
      }
      return (t("Needs approval"), hostName, t("A request is waiting for your confirmation"))
    case .turnEnded:
      return (t("Turn finished"), hostName, t("A session finished its turn"))
    case .error:
      return (t("Session error"), hostName, t("A session stopped with an error"))
    case .routineEnded:
      return (t("Routine finished"), hostName, t("A scheduled run finished"))
    case .routinePaused:
      return (t("Routines paused"), hostName, t("Routines paused near a plan limit"))
    case .subscriptionExpiry:
      return (ty("Subscription expiry"), hostName, ty("A subscription needs your attention"))
    case .planLimit:
      return (t("Plan limit"), hostName, t("A subscription limit needs attention"))
    case .deviceRequest:
      return (t("Device request"), hostName, t("A device asked to join this computer"))
    case .deviceJoined:
      return (t("Device joined"), hostName, t("A device joined this computer"))
    }
  }

  private static func redactedWorkflowCopy(
    kind: PushNotice.Kind, hostName: String
  ) -> (title: String, subtitle: String, body: String) {
    (ty("Workflow"), hostName, kind == .permission ? ty("A workflow is waiting for you") : ty("A workflow ended"))
  }

  private static func level(for kind: PushNotice.Kind, limitLevel: String?) -> PushInterruptionLevel {
    switch kind {
    case .permission, .error, .routinePaused, .deviceRequest:
      return .timeSensitive
    case .subscriptionExpiry:
      return limitLevel == "stopped" ? .timeSensitive : .active
    case .planLimit:
      return limitLevel == "reached" ? .timeSensitive : .active
    case .turnEnded, .deviceJoined:
      return .active
    case .routineEnded:
      return .passive
    }
  }

  private static func relevance(for level: PushInterruptionLevel) -> Double {
    switch level {
    case .timeSensitive: return 1.0
    case .active: return 0.65
    case .passive: return 0.25
    }
  }

  private static func agentDisplayName(_ agentId: String?) -> String? {
    guard let raw = agentId, !raw.isEmpty else { return nil }
    let base = raw.split(separator: "~", maxSplits: 1).first.map(String.init) ?? raw
    switch base {
    case "claude-code": return "Claude Code"
    case "codex": return "Codex"
    case "antigravity": return "Antigravity"
    case "opencode": return "OpenCode"
    case "gemini-cli": return "Gemini CLI"
    default: return nil
    }
  }
}

extension PushContent {
  /// A phone can translate the surrounding words even when the host omitted the template.
  func allowsQuickApproval(showing shown: String?) -> Bool {
    guard let body, PushNotice.allowsRemoteQuickApproval(body) else { return false }
    if body == shown { return true }
    guard case .run(let command?, 0, _) = parts, let shown else { return false }
    return body.contains(command) && shown.contains(command) && PushNotice.allowsRemoteQuickApproval(shown)
  }
}
