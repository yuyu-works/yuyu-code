import Observation
import SwiftUI
import YuyuKit

/// Sends the answers to one session's requests, wherever they are answered: the session's dock or
/// a card on Home. An answer that allows waits for Face ID first when the user asked for it. One to
/// a request that is gone has the session's requests read again; a list, where the row just goes,
/// says so too, while on the session's page the entry's update shows it.
struct RequestAnswerer {
  let host: HostModel
  let sessionId: String
  var botWorkLink: BotWorkLinkApproval?
  /// Optional fallback target used when an older host rejects direct `bot_work` approval with `restricted`.
  var fallbackHost: HostModel? = nil
  var fallbackSessionId: String? = nil
  /// Invoked when direct submission fails with `restricted` and either no fallback exists or fallback fails.
  var onRestricted: (@MainActor () -> Void)? = nil
  /// Says what went wrong, in `FailureWords`, where the answer was given: on Home's card or the
  /// session's page; nil for a failure that needs no word.
  var failed: @MainActor (String?) -> Void
  /// Right after an answer is sent, so a card can hide the request at once.
  var sent: @MainActor () -> Void = {}
  /// The request was answered on another device or withdrawn before this answer came.
  var gone: @MainActor () -> Void = {}
  /// Re-checked after authentication succeeds for permission/form RPCs (by `requestId`).
  var isOpenRequest: (@MainActor (String) -> Bool)? = nil
  /// Resolve the live request by entry ID, including any in-place updates during authentication.
  var currentRequest: (@MainActor (String) -> OpenRequest?)? = nil

  init(
    host: HostModel, sessionId: String, fallbackHost: HostModel? = nil, fallbackSessionId: String? = nil,
    failed: (@MainActor (String?) -> Void)? = nil,
    sent: @escaping @MainActor () -> Void = {},
    gone: @escaping @MainActor () -> Void = {},
    onRestricted: (@MainActor () -> Void)? = nil,
    isOpenRequest: (@MainActor (String) -> Bool)? = nil,
    currentRequest: (@MainActor (String) -> OpenRequest?)? = nil
  ) {
    self.host = host
    self.sessionId = sessionId
    self.fallbackHost = fallbackHost
    self.fallbackSessionId = fallbackSessionId
    self.onRestricted = onRestricted
    self.failed = failed ?? { [host] in host.actionError = $0 }
    self.sent = sent
    self.gone = gone
    self.isOpenRequest = isOpenRequest
    self.currentRequest = currentRequest
  }

  /// Bind a card or dock to the content it showed, even when the host reuses the same entry id.
  private var reviewed: OpenRequest?

  func reviewing(_ request: OpenRequest) -> Self {
    var copy = self
    copy.reviewed = request
    return copy
  }

  func currentKey(for request: OpenRequest) -> String {
    guard let currentRequest else { return request.scrollKey }
    return currentRequest(request.id)?.scrollKey ?? ""
  }

  private enum OpenCheck {
    case request(String)
    case entry(String)
    case permission(ToolEntry)

    var target: InFlightAnswers.Target {
      switch self {
      case .request(let id): .request(id)
      case .entry(let id): .entry(id)
      case .permission(let tool):
        if let id = tool.permission?.requestId { .request(id) } else { .entry(tool.id) }
      }
    }
  }

  private func isStillOpen(_ check: OpenCheck) -> Bool {
    switch check {
    case .request(let requestId): return isOpenRequest?(requestId) ?? true
    case .entry(let openId):
      if let reviewed {
        guard reviewed.id == openId, currentRequest?(openId) == reviewed else { return false }
        switch reviewed {
        case .sshAccess, .sshExec, .sshRollout:
          guard reviewed.canApproveSSH(at: host.clock.hostMs()) else { return false }
        default: break
        }
      }
      if let currentRequest {
        guard let entry = currentRequest(openId) else { return false }
        if case .botTargetAccess(let target) = entry { return !target.unregisterProjectOnly }
      }
      return true
    case .permission(let tool):
      // yuyu: URL requests are stored as MCP asks. Review the same permission, including its URL.
      if case .url = tool.permission?.elicitation {
        guard case .mcpAsk(let current) = currentRequest?(tool.id) else { return false }
        return current.permissionReviewKey == tool.permissionReviewKey
      }
      return currentKey(for: .permission(tool)) == tool.permissionReviewKey
    }
  }

  private func send(
    allows: Bool, choosesFullAccess: Bool = false, check: OpenCheck,
    _ call: @escaping (HostClient, String) async throws -> Void
  ) {
    @MainActor func perform() async {
      @MainActor func requestChanged() {
        failed(String(localized: "This request changed. Review it and confirm again.", table: "Yuyu"))
      }
      if allows || choosesFullAccess {
        if !isStillOpen(check) { return requestChanged() }
        guard host.app?.lock.locked != true else { return }
        guard await AppLock.mayAuthorize(allows: allows, choosesFullAccess: choosesFullAccess) else { return }
        guard isStillOpen(check) else { return requestChanged() }
        guard host.app?.lock.locked != true, host.state.isConnected, !host.wasRemoved else { return }
      }
      sent()
      do {
        try await call(host.client, sessionId)
      } catch let error as HostRequestError where error.answeredAlready || error.code == "not_found" {
        host.requestsMayDiffer(sessionId)
        gone()
      } catch let error as HostRequestError where BotWorkApprovalRouting.shouldFallback(from: error) {
        if let fallbackHost, let fallbackSessionId {
          if case .permission = check, !isStillOpen(check) { return requestChanged() }
          if allows || choosesFullAccess {
            guard isStillOpen(check), host.app?.lock.locked != true, !fallbackHost.wasRemoved,
              fallbackHost.state.isConnected, host.app?.pairedBotHomeHost(fallbackHost.id) === fallbackHost
            else { return }
          }
          do {
            try await call(fallbackHost.client, fallbackSessionId)
            return
          } catch let fbError as HostRequestError where fbError.answeredAlready || fbError.code == "not_found" {
            fallbackHost.requestsMayDiffer(fallbackSessionId)
            gone()
            return
          } catch {
            if let onRestricted {
              onRestricted()
            } else {
              failed(fallbackHost.words(for: error))
            }
            return
          }
        }
        if let onRestricted {
          onRestricted()
        } else {
          failed(host.words(for: error))
        }
      } catch {
        failed(host.words(for: error))
      }
    }
    Task { @MainActor in
      guard let inFlight = host.app?.requests.inFlight else { return await perform() }
      await inFlight.submit(host: host.id, session: sessionId, target: check.target, perform)
    }
  }

  func permission(
    _ requestId: String, _ option: PendingPermission.Option, note: String? = nil, reviewed: ToolEntry? = nil
  ) {
    let check = reviewed.map(OpenCheck.permission) ?? .request(requestId)
    send(allows: option.kind.allows, choosesFullAccess: option.choosesFullAccess, check: check) {
      try await $0.respondToPermission($1, requestId: requestId, optionId: option.id, note: note)
    }
  }

  func questions(_ requestId: String, _ answers: [QuestionAnswer]) {
    send(allows: false, check: .request(requestId)) {
      try await $0.respondToQuestions($1, requestId: requestId, answers: answers)
    }
  }

  func form(_ requestId: String, values: [String: FormValue]) {
    send(allows: true, check: .request(requestId)) {
      try await $0.respondWithValues($1, requestId: requestId, values: values)
    }
  }

  func settings(_ entryId: String, _ decision: SettingsChangeEntry.Decision) {
    send(allows: decision == .change, check: .entry(entryId)) {
      try await $0.answerSettingsChange($1, entryId: entryId, decision: decision)
    }
  }

  func surface(_ entryId: String, _ choice: SurfaceAccessEntry.Choice) {
    send(allows: choice == .allow, check: .entry(entryId)) {
      try await $0.answerSurfaceAccess($1, entryId: entryId, choice: choice)
    }
  }

  func device(_ entryId: String, _ choice: DeviceAccessEntry.Choice) {
    send(allows: choice != .deny, check: .entry(entryId)) {
      try await $0.answerDeviceAccess($1, entryId: entryId, choice: choice)
    }
  }

  func projectMcp(_ entryId: String, _ choice: ProjectMcpEntry.Choice) {
    send(allows: choice != .skip, check: .entry(entryId)) {
      try await $0.answerProjectMcp($1, entryId: entryId, choice: choice)
    }
  }

  func mcpChange(_ entryId: String, _ decision: McpChangeEntry.Decision) {
    send(allows: decision == .confirm, check: .entry(entryId)) {
      try await $0.answerMcpChange($1, entryId: entryId, decision: decision)
    }
  }

  func extensionChange(_ entryId: String, _ decision: ExtensionChangeEntry.Decision) {
    send(allows: decision == .confirm, check: .entry(entryId)) {
      try await $0.answerExtensionChange($1, entryId: entryId, decision: decision)
    }
  }

  func botChange(
    _ entryId: String, decision: BotChangeEntry.Decision, keepSessions: Bool? = nil,
    grantsFullAccess: Bool = false, shown: [String] = ["tools"]
  ) {
    send(
      allows: decision == .confirm, choosesFullAccess: decision == .confirm && grantsFullAccess,
      check: .entry(entryId)
    ) {
      try await $0.answerBotChange(
        $1, entryId: entryId, decision: decision, keepSessions: keepSessions,
        shown: decision == .confirm ? shown : [])
    }
  }

  private var reviewedTarget: BotTargetAccessEntry? {
    guard case .botTargetAccess(let entry) = reviewed else { return nil }
    return entry
  }

  func botTargetAccess(
    _ entryId: String, decision: BotTargetAccessDecision,
    projectMode: BotHostProjectMode? = nil, projectPaths: [String]? = nil, level: BotGrantLevel? = nil,
    registerProject: Bool? = nil, preview: BotTargetGrantPreview? = nil
  ) {
    send(
      allows: decision != .decline, choosesFullAccess: decision != .decline && level == .full,
      check: .entry(entryId)
    ) {
      try await $0.answerBotTargetAccess(
        $1, entryId: entryId, decision: decision,
        projectMode: projectMode, projectPaths: projectPaths, level: level,
        registerProject: registerProject, reviewed: reviewedTarget, preview: preview)
    }
  }

  func botSshAccess(_ entryId: String, decision: BotSshAccessDecision, level: BotSshGrantLevel? = nil) {
    send(
      allows: decision != .decline, choosesFullAccess: decision != .decline && level == .exec,
      check: .entry(entryId)
    ) {
      try await $0.answerBotSshAccess($1, entryId: entryId, decision: decision, level: level)
    }
  }

  /// 回答普通会话的托管 SSH 访问租约申请。
  func sshAccess(_ entryId: String, decision: SshAccessDecision, durationMinutes: Int? = nil) {
    send(allows: decision != .deny, check: .entry(entryId)) {
      try await $0.answerSshAccess(
        $1, entryId: entryId, decision: decision, durationMinutes: decision == .deny ? nil : durationMinutes)
    }
  }

  /// 回答普通会话的托管 SSH 命令执行审批。
  func sshExec(
    _ entryId: String, decision: SshExecDecision, canary: Bool? = nil, canaryAlias: String? = nil
  ) {
    send(allows: decision == .run, check: .entry("\(entryId):exec")) {
      try await $0.answerSshExec(
        $1, entryId: entryId, decision: decision,
        canary: decision == .deny ? nil : canary,
        canaryAlias: decision == .deny ? nil : canaryAlias)
    }
  }

  /// 回答普通会话的托管 SSH 试跑后推开审批。
  func sshRollout(_ entryId: String, decision: SshRolloutDecision) {
    send(allows: decision == .continue, check: .entry("\(entryId):rollout")) {
      try await $0.answerSshRollout($1, entryId: entryId, decision: decision)
    }
  }

  func deferPublish(_ entryId: String) {
    send(allows: false, check: .entry(entryId)) {
      try await $0.answerPublish($1, entryId: entryId, decision: .later, visibility: nil, notes: nil, handle: nil)
    }
  }

  func routineChange(_ entryId: String, decision: RoutineChangeEntry.Decision, grantsFullAccess: Bool = false) {
    send(
      allows: decision == .confirm, choosesFullAccess: decision == .confirm && grantsFullAccess,
      check: .entry(entryId)
    ) {
      try await $0.answerRoutineChange($1, entryId: entryId, decision: decision)
    }
  }

  func projectHooks(_ entryId: String, _ choice: ProjectHooksEntry.Choice) {
    send(allows: choice != .skip, check: .entry(entryId)) {
      try await $0.answerProjectHooks($1, entryId: entryId, choice: choice)
    }
  }

  func memory(_ entryId: String, remember: Bool) {
    send(allows: remember, check: .entry(entryId)) {
      try await $0.answerMemory($1, entryId: entryId, remember: remember)
    }
  }

  func control(_ entryId: String, _ outcome: ControlAskEntry.Answer) {
    send(allows: false, check: .entry(entryId)) { try await $0.answerControlAsk($1, entryId: entryId, outcome: outcome) }
  }

  func app(_ entryId: String, _ choice: HostRequestEntry.AppChoice) {
    send(allows: choice != .deny, check: .entry(entryId)) {
      try await $0.answerComputerApp($1, entryId: entryId, choice: choice)
    }
  }

  func site(_ entryId: String, _ choice: HostRequestEntry.SiteChoice) {
    send(allows: choice != .deny, check: .entry(entryId)) {
      try await $0.answerBrowserOrigin($1, entryId: entryId, choice: choice)
    }
  }

  func declineSetup(_ entryId: String) {
    send(allows: false, check: .entry(entryId)) { try await $0.declineComputerSetup($1, entryId: entryId) }
  }

  func declineFileAccess(_ entryId: String) {
    send(allows: false, check: .entry(entryId)) { try await $0.declineFileAccess($1, entryId: entryId) }
  }

  func dismissFileAccessFallback(_ entryId: String) {
    send(allows: false, check: .entry(entryId)) { try await $0.dismissFileAccessFallback($1, entryId: entryId) }
  }

  /// Submits a visual decision choice (`decisions.answer`); enforces Face ID when picking an option.
  func decision(_ entryId: String, kind: DecisionAnswerKind, optionId: String?, note: String?) {
    send(allows: kind == .pick, check: .entry(entryId)) {
      _ = try await $0.answerDecision($1, entryId: entryId, kind: kind, optionId: optionId, note: note)
    }
  }

  /// Undoes the latest decision answer (`decisions.undo`).
  func undoDecision(_ entryId: String) {
    send(allows: false, check: .entry(entryId)) {
      _ = try await $0.undoDecision($1, entryId: entryId)
    }
  }
}

/// 提问草稿的可观察包装器：底层状态统一复用 `YuyuKit.QuestionDraftState`，
/// 确保会话流卡片、首页待处理卡片与单元测试遵循完全一致的作答逻辑。
@Observable
final class QuestionDraft {
  private var state: QuestionDraftState
  /// 供首页卡片或兜底 dock 切换到纯输入框模式时使用。
  var writing = false {
    didSet {
      if writing { state.chooseOther() }
    }
  }

  init(questions: [PendingQuestion]) {
    self.state = QuestionDraftState(questions: questions)
  }

  var questions: [PendingQuestion] { state.questions }

  var index: Int {
    get { state.index }
    set { state.go(to: newValue) }
  }

  var choices: [Int: Set<Int>] {
    get { state.choices }
    set { state.choices = newValue }
  }

  var texts: [Int: String] {
    get { state.texts }
    set { state.texts = newValue }
  }

  var current: Int { state.current }
  var isLast: Bool { state.isLast }
  var canGoBack: Bool { state.canGoBack }
  var currentQuestion: PendingQuestion? { state.currentQuestion }
  var givenCount: Int { state.givenCount }
  var anyGiven: Bool { state.anyGiven }
  var answers: [QuestionAnswer] { state.answers }

  func given(_ question: Int) -> Bool { state.given(question) }
  func go(to step: Int) { state.go(to: step) }
  func toggle(_ offset: Int, at question: Int? = nil) { state.toggle(offset, at: question) }
  func chooseOther(at question: Int) { state.chooseOther(at: question) }
  func setText(_ text: String, at question: Int? = nil) { state.setText(text, at: question) }
  func skip(_ question: Int? = nil) { state.skip(question) }

  /// 返回某道题当前已选/已填的摘要文案。
  func answerText(_ question: Int) -> String? {
    state.answerText(question, answeredLabel: String(localized: "Answered"))
  }

  /// 多题步骤条的短标题：优先使用题目的 `header`，为空时回退到题号。
  func stepTitle(at step: Int) -> String {
    guard questions.indices.contains(step) else { return "" }
    return QuestionDraftState.stepTitle(for: questions[step], fallback: String(localized: "Question \(step + 1)"))
  }

  /// 单题卡片中与题干不同的辅助分组标题。
  func headerNote(at step: Int) -> String? {
    guard questions.indices.contains(step) else { return nil }
    return QuestionDraftState.headerNote(for: questions[step])
  }

  /// 拆分 `"选项名 (Recommended)"` 的文本与推荐标记。
  static func split(_ label: String) -> (String, Bool) {
    let result = QuestionDraftState.splitOptionLabel(label)
    return (result.label, result.recommended)
  }
}

/// The drafts of the asks open on a screen, one per request, so the thread's card and the dock
/// share them and paging away keeps what was picked.
@Observable
final class RequestDrafts {
  @ObservationIgnored private var questions: [String: QuestionDraft] = [:]
  /// What Keep planning… says should change, per plan.
  var planNotes: [String: String] = [:]
  /// The mode a plan starts building in, per plan.
  var planModes: [String: String] = [:]
  /// 普通会话 SSH 访问申请在流内卡片与底部 Dock 间共享的已选授权时长（分钟；0 表示本次会话）。
  var sshAccessDurations: [String: Int] = [:]
  /// 普通会话 SSH 命令审批共享的试跑开关状态。
  var sshExecCanaryEnabled: [String: Bool] = [:]
  /// 普通会话 SSH 命令审批共享的试跑服务器别名。
  var sshExecCanaryAlias: [String: String] = [:]
  /// Selected option id per visual decision entry, synced across thread card, dock, and compare sheet.
  var decisionSelection: [String: String] = [:]
  /// Optional note per visual decision entry.
  var decisionNotes: [String: String] = [:]
  /// Selected grant level per Bot target access request when downgraded in the dock.
  var botTargetLevels: [BotTargetAccessEntry: BotGrantLevel] = [:]

  /// Resolves the currently selected option id for a visual decision entry.
  func decisionOption(for entry: DecisionEntry) -> String {
    if let picked = decisionSelection[entry.id], entry.options.contains(where: { $0.id == picked }) {
      return picked
    }
    return entry.defaultOptionId ?? ""
  }

  /// Resolves the chosen Bot grant level (never exceeding the requested level).
  func botTargetLevel(for entry: BotTargetAccessEntry) -> BotGrantLevel {
    if let picked = botTargetLevels[entry], BotGrantLevel.upTo(entry.requestedLevel).contains(picked) {
      return picked
    }
    return entry.requestedLevel
  }

  /// 读取某条 SSH 访问申请当前选中的授权时长，未修改过时回落到条目默认值。
  func sshAccessDuration(for entry: SshAccessEntry) -> Int {
    SshLeaseDuration.normalized(sshAccessDurations[entry.id] ?? entry.defaultDurationMinutes)
  }

  /// 读取某条 SSH 命令审批当前是否开启单台试跑，未修改过时回落到条目默认值。
  func sshExecCanary(for entry: SshExecEntry) -> Bool {
    guard entry.supportsCanary else { return false }
    return sshExecCanaryEnabled[entry.id] ?? entry.defaultCanary
  }

  /// 读取某条 SSH 命令审批当前选中的试跑服务器别名，确保始终落在目标列表中。
  func sshExecCanaryTarget(for entry: SshExecEntry) -> String {
    if let picked = sshExecCanaryAlias[entry.id], entry.targets.contains(where: { $0.alias == picked }) {
      return picked
    }
    if entry.targets.contains(where: { $0.alias == entry.canaryTargetAlias }) {
      return entry.canaryTargetAlias
    }
    return entry.resolvedCanaryAlias
  }

  func questions(_ tool: ToolEntry) -> QuestionDraft {
    if let draft = questions[tool.id] { return draft }
    let draft = QuestionDraft(questions: tool.permission?.questions ?? [])
    questions[tool.id] = draft
    return draft
  }

  func existing(_ toolId: String) -> QuestionDraft? { questions[toolId] }

  /// The modes a plan can start building in. Full access is never offered from a plan.
  static func buildModes(_ tool: ToolEntry) -> [PendingPermission.Option] {
    (tool.permission?.options ?? []).filter { option in
      let words = "\(option.id) \(option.name)".lowercased()
      return option.note != true && !words.contains("bypass") && !words.contains("full access")
    }
  }

  /// The mode a plan starts building in: the one picked, else the agent's preferred one.
  func planMode(_ tool: ToolEntry) -> PendingPermission.Option? {
    let modes = Self.buildModes(tool)
    return modes.first { $0.id == planModes[tool.id] } ?? modes.first { $0.preferred == true } ?? modes.first
  }
}

// MARK: - URL approvals

/// The dock and the thread share one approval. An entry can become an answered row
/// before the original RPC has returned, or be replaced with a different request.
@Observable
final class ElicitationLinks {
  private var links: [String: ElicitationLinkApproval] = [:]

  func matching(_ tool: ToolEntry) -> ElicitationLinkApproval? {
    guard let link = links[tool.id], link.tool.permissionReviewKey == tool.permissionReviewKey else { return nil }
    return link
  }

  func approval(for tool: ToolEntry, page: URL?) -> ElicitationLinkApproval {
    if let link = matching(tool) { return link }
    let link = ElicitationLinkApproval(tool: tool, page: page)
    links[tool.id] = link
    return link
  }

  // A patch can show an answer even when its RPC receipt is still missing.
  func attemptedLink(for entryId: String) -> ElicitationLinkApproval? {
    guard let link = links[entryId], link.askedToOpen else { return nil }
    return link
  }
}

@Observable
final class ElicitationLinkApproval {
  let tool: ToolEntry
  let page: URL?
  fileprivate var askedToOpen = false
  let wait = LinkAnswerWait()
  var opened = false
  fileprivate var accountId: String?
  fileprivate weak var workHost: HostModel?
  // Recheck the recipient that actually received the answer, including a restricted fallback.
  fileprivate weak var recipient: HostModel?
  fileprivate var sessionId: String?
  fileprivate var route: BotWorkLinkApproval?

  init(tool: ToolEntry, page: URL?) {
    self.tool = tool
    self.page = page
  }

  func canReopen(_ answered: ToolEntry, in model: SessionModel) -> Bool {
    guard let app = model.host.app, !app.lock.locked, app.account.signedInId.value == accountId,
      model.host === workHost, app.pairedBotHomeHost(model.host.id) === model.host,
      let recipient, app.pairedBotHomeHost(recipient.id) === recipient,
      case .tool(let current) = model.thread?.byId[tool.id],
      page == answered.elicitation?.url.flatMap(ElicitationSite.web)
    else { return false }
    return wait.canReopen(tool, answer: answered) && wait.canReopen(tool, answer: current)
  }
}

extension RequestAnswerer {
  private enum LinkReply {
    case send(String), alreadyAllowed, gone
  }

  private func linkReply(
    _ link: ElicitationLinkApproval, on target: HostModel, session: String, route: BotWorkLinkApproval?,
    option: PendingPermission.Option, attempt: UUID
  ) async throws -> LinkReply {
    let tool = link.tool
    if let route, route.isChat(target, sessionId: session) {
      if let id = try await route.requestId(for: tool, on: target, sessionId: session) { return .send(id) }
      guard link.wait.current(attempt), link.sessionId != nil else { return .gone }
      if link.wait.allowed { return .alreadyAllowed }
      let own = try await route.ownAnswer(for: tool, on: target, sessionId: session)
      return own ? .alreadyAllowed : .gone
    }
    guard let permission = tool.permission else { return .gone }
    guard link.sessionId != nil else { return .send(permission.requestId) }
    let pending = try await target.client.requests(session)
    guard link.wait.current(attempt) else { return .gone }
    if let entry = pending.entries.lazy.map({ ThreadEntry(json: $0) }).first(where: { $0.id == tool.id }) {
      guard case .mcpAsk(let live) = OpenRequest(entry), live.permissionReviewKey == tool.permissionReviewKey
      else { return .gone }
      return .send(permission.requestId)
    }
    if link.wait.allowed { return .alreadyAllowed }
    // Absence is not an acknowledgment. After a lost reply require this device's recorded answer.
    let entry = ThreadEntry(json: try await target.client.entry(session, entryId: tool.id))
    guard entry.id == tool.id, let device = target.app?.deviceId, !device.isEmpty else { return .gone }
    let answered: ToolEntry
    switch entry {
    case .tool(let item):
      guard case .url(let server, _, let url) = permission.elicitation,
        item.elicitation?.url == url, item.elicitation?.server == server
      else { return .gone }
      answered = item
    case .botWorkRequest(let card): answered = card.syntheticToolEntry
    default: return .gone
    }
    guard case .answered(let id, let kind, let details) = answered.permissionResult,
      id == option.id, kind.allows, details?.device?.id == device
    else { return .gone }
    return .alreadyAllowed
  }

  func answerLink(
    _ link: ElicitationLinkApproval, open: Bool, workHost: HostModel, openPage: @escaping @MainActor () -> Void
  ) {
    let tool = link.tool
    guard !open || link.page != nil, open || !link.wait.allowed,
      let option = tool.permission?.options.first(where: { $0.kind.allows == open })
    else { return }
    let wait = link.wait
    let accountId = workHost.app?.account.signedInId.value
    guard !link.askedToOpen || link.accountId == accountId else { return }
    let route = link.route ?? botWorkLink
    var target = link.recipient ?? host
    var session = link.sessionId ?? sessionId
    let workGeneration = workHost.welcomeGeneration
    var generation = target.welcomeGeneration
    let noReply = String(localized: "The computer hasn’t replied. The link didn’t open.")
    guard
      let attempt = wait.begin(
        connected: {
          workHost.app?.account.signedInId.value == accountId
            && workHost.state.isConnected && !workHost.wasRemoved && workHost.welcomeGeneration == workGeneration
            && target.state.isConnected && !target.wasRemoved && target.welcomeGeneration == generation
        }, expired: { failed(noReply) })
    else { return }

    Task { @MainActor in
      defer { wait.finish(attempt) }
      @MainActor func changed() {
        if let route, route.isChat(target, sessionId: session) {
          route.openChat()
        } else {
          failed(String(localized: "This request changed. Review it and confirm again.", table: "Yuyu"))
        }
      }
      guard wait.current(attempt), host.app?.lock.locked != true else { return }
      guard link.sessionId == nil || link.recipient != nil else { return changed() }
      var needsAuthorization = open || option.choosesFullAccess
      @MainActor func authorize() async -> Bool {
        guard isStillOpen(.permission(tool)) else {
          changed()
          return false
        }
        if needsAuthorization {
          let authorized = await AppLock.mayAuthorize(allows: open, choosesFullAccess: option.choosesFullAccess)
          guard wait.current(attempt), authorized, !Task.isCancelled, target.app?.lock.locked != true else {
            return false
          }
          needsAuthorization = false
        }
        return true
      }
      // On a retry the computer may already have recorded our answer. Only a new
      // approval needs authentication, and only a fresh tap can open the link.
      if link.sessionId == nil {
        guard await authorize() else { return }
      }
      wait.startDeadline(attempt)
      while wait.current(attempt), !Task.isCancelled, target.app?.lock.locked != true {
        do {
          let reply = try await linkReply(
            link, on: target, session: session, route: route, option: option, attempt: attempt)
          guard wait.current(attempt), !Task.isCancelled, target.app?.lock.locked != true else { return }
          switch reply {
          case .gone:
            target.requestsMayDiffer(session)
            return changed()
          case .alreadyAllowed:
            guard open else { return changed() }
          case .send(let requestId):
            if needsAuthorization {
              guard await authorize() else { return }
              // Authentication can outlive the forwarded request. Check its ID again.
              if route?.isChat(target, sessionId: session) == true { continue }
            }
            guard isStillOpen(.permission(tool)) else { return changed() }
            if open { link.askedToOpen = true }
            link.accountId = accountId
            link.workHost = workHost
            link.recipient = target
            link.sessionId = session
            link.route = route
            sent()
            try await target.client.respondToPermission(session, requestId: requestId, optionId: option.id)
          }
          guard wait.finish(attempt, allowed: open), open, !Task.isCancelled,
            target.app?.lock.locked != true, workHost.app?.lock.locked != true,
            currentRequest?(tool.id) == nil || isStillOpen(.permission(tool))
          else { return }
          openPage()
          return
        } catch {
          guard wait.current(attempt), !Task.isCancelled else { return }
          if let failure = error as? HostRequestError {
            if BotWorkApprovalRouting.shouldFallback(from: failure) {
              guard target === host, session == sessionId, let fallbackHost, let fallbackSessionId,
                fallbackHost !== host || fallbackSessionId != sessionId,
                let route, route.isChat(fallbackHost, sessionId: fallbackSessionId),
                host.app?.pairedBotHomeHost(fallbackHost.id) === fallbackHost
              else {
                if let route { route.openChat() } else { onRestricted?() }
                return
              }
              target = fallbackHost
              session = fallbackSessionId
              generation = target.welcomeGeneration
              continue
            }
            if failure.answeredAlready || failure.code == "not_found" {
              target.requestsMayDiffer(session)
              return changed()
            }
          }
          if error is BotWorkLinkApproval.Mismatch { return changed() }
          if PendingSend.mayHaveArrived(error) || (error as? HostRequestError)?.failureDisplay == .offline {
            failed(noReply)
          } else {
            failed(target.words(for: error) ?? noReply)
          }
          return
        }
      }
    }
  }
}
