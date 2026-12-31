import SwiftUI
import YuyuKit

/// A request in a session that waits for the user and is answered from the dock: its card in the
/// thread only says what is asked. MCP forms and pages, Marketplace publishes and problem reports
/// bring their own dock, which the screen that shows them draws.
enum OpenRequest: Identifiable, Hashable {
  case permission(ToolEntry)
  /// Escalated Bot work edit without diff or extra rawInput: cannot be approved on phone.
  case botWorkUnshownEdit(BotWorkRequestEntry)
  case questions(ToolEntry)
  case plan(ToolEntry)
  case settings(SettingsChangeEntry)
  case surface(SurfaceAccessEntry)
  case device(DeviceAccessEntry)
  case projectMcp(ProjectMcpEntry)
  /// An agent's card that adds or switches a library MCP server.
  case mcpChange(McpChangeEntry)
  /// An agent's card that installs a plugin, skill or theme, or switches installed ones.
  case extensionChange(ExtensionChangeEntry)
  /// An agent's card that proposes creating, updating, deleting, or editing a Bot's role.
  case botChange(BotChangeEntry)
  /// Bot 就地放行项目、文件夹或整台电脑的授权申请。
  case botTargetAccess(BotTargetAccessEntry)
  /// Bot 就地放行托管 SSH 服务器的授权申请。
  case botSshAccess(BotSshAccessEntry)
  /// 普通会话的托管 SSH 访问租约申请（`outcome == nil`）。
  case sshAccess(SshAccessEntry)
  /// 普通会话的托管 SSH 命令执行审批（`phase == .pendingExec`）。
  case sshExec(SshExecEntry)
  /// 普通会话的托管 SSH 试跑后推开审批（`phase == .pendingRollout`）。
  case sshRollout(SshExecEntry)
  /// An agent's card that proposes creating, updating, deleting, or running a routine.
  case routineChange(RoutineChangeEntry)
  case projectHooks(ProjectHooksEntry)
  case memory(MemoryWriteEntry)
  case control(ControlAskEntry)
  case hostRequest(HostRequestEntry)
  case fileAccess(FileAccessEntry)
  /// An MCP server's form or page.
  case mcpAsk(ToolEntry)
  case publish(MarketPublishEntry)
  case report(ProblemReportEntry)
  /// An agent's workflow card, which the host keeps beside the thread.
  case suggestion(YuyuKit.WorkflowSuggestion)
  /// A blocking inline GenUI card waiting for user submission or dismissal.
  case genui(GenUiEntry)
  /// A blocking visual decision card waiting for the user to pick an option.
  case decision(DecisionEntry)

  var id: String {
    switch self {
    case .permission(let e), .questions(let e), .plan(let e), .mcpAsk(let e): e.id
    case .botWorkUnshownEdit(let e): e.id
    case .publish(let e): e.id
    case .report(let e): e.id
    case .settings(let e): e.id
    case .surface(let e): e.id
    case .device(let e): e.id
    case .projectMcp(let e): e.id
    case .mcpChange(let e): e.id
    case .extensionChange(let e): e.id
    case .botChange(let e): e.id
    case .botTargetAccess(let e): e.id
    case .botSshAccess(let e): e.id
    case .sshAccess(let e): e.id
    case .sshExec(let e): "\(e.id):exec"
    case .sshRollout(let e): "\(e.id):rollout"
    case .routineChange(let e): e.id
    case .projectHooks(let e): e.id
    case .memory(let e): e.id
    case .control(let e): e.id
    case .hostRequest(let e): e.id
    case .fileAccess(let e): e.id
    case .suggestion(let card): card.id
    case .genui(let e): e.id
    case .decision(let e): e.id
    }
  }

  /// Identifies this specific waiting request instance (including permission `requestId`), so a
  /// drawer opened for one request cannot answer a different request after a background switch.
  var drawerKey: String {
    switch self {
    case .permission(let tool): "\(tool.id):\(tool.permission?.requestId ?? "")"
    case .botWorkUnshownEdit(let e): "\(e.id):\(e.permission?.requestId ?? "")"
    default: id
    }
  }

  /// Identifies both the request and a digest of its current content so in-place updates on the
  /// same request reset `DockScroll` progress and re-lock Allow until scrolled to the bottom.
  var scrollKey: String {
    if case .permission(let tool) = self { return tool.permissionReviewKey }
    return DockScrollKey.make(requestKey: drawerKey, content: self)
  }

  /// The owning `ThreadEntry.id` in the conversation thread, or `nil` for sidecar workflow
  /// suggestion cards that live outside the thread entries array.
  var entryId: String? {
    switch self {
    case .permission(let e), .questions(let e), .plan(let e), .mcpAsk(let e): e.id
    case .botWorkUnshownEdit(let e): e.id
    case .publish(let e): e.id
    case .report(let e): e.id
    case .settings(let e): e.id
    case .surface(let e): e.id
    case .device(let e): e.id
    case .projectMcp(let e): e.id
    case .mcpChange(let e): e.id
    case .extensionChange(let e): e.id
    case .botChange(let e): e.id
    case .botTargetAccess(let e): e.id
    case .botSshAccess(let e): e.id
    case .sshAccess(let e): e.id
    case .sshExec(let e), .sshRollout(let e): e.id
    case .routineChange(let e): e.id
    case .projectHooks(let e): e.id
    case .memory(let e): e.id
    case .control(let e): e.id
    case .hostRequest(let e): e.id
    case .fileAccess(let e): e.id
    case .suggestion: nil
    case .genui(let e): e.id
    case .decision(let e): e.id
    }
  }

  /// When the host stops waiting for it, in its milliseconds, where it says.
  var expiresAt: Double? {
    switch self {
    case .settings(let e): e.expiresAt
    case .surface(let e): e.expiresAt
    case .device(let e): e.expiresAt
    case .hostRequest(let e): e.expiresAt
    case .mcpChange(let e): e.expiresAt
    case .extensionChange(let e): e.expiresAt > 0 ? e.expiresAt : nil
    case .botChange(let e): e.expiresAt > 0 ? e.expiresAt : nil
    case .botTargetAccess(let e): e.expiresAt > 0 ? e.expiresAt : nil
    case .botSshAccess(let e): e.expiresAt > 0 ? e.expiresAt : nil
    case .sshAccess(let e): e.expiresAt > 0 ? e.expiresAt : nil
    case .sshExec(let e): e.expiresAt.flatMap { $0 > 0 ? $0 : nil }
    case .sshRollout(let e): e.expiresAt.flatMap { $0 > 0 ? $0 : nil }
    case .routineChange(let e): e.expiresAt > 0 ? e.expiresAt : nil
    default: nil
    }
  }

  /// The entry as a dock request while it still waits; nil once answered.
  init?(_ entry: ThreadEntry) {
    switch entry {
    case .tool(let tool):
      guard let permission = tool.permission, tool.permissionResult == nil else { return nil }
      if case .form(_, _, let fields) = permission.elicitation, ElicitationFormCard.draws(fields) {
        self = .mcpAsk(tool)
      } else if case .url = permission.elicitation {
        self = .mcpAsk(tool)
      } else if permission.questions?.isEmpty == false {
        self = .questions(tool)
      } else if permission.plan != nil {
        self = .plan(tool)
      } else {
        self = .permission(tool)
      }
    case .botWorkRequest(let work):
      // Bot 工作会话上报到主对话的权限/提问/计划/表单请求，统一复用原生请求模型，经由当前 Bot 对话提交审批。
      guard work.waits else { return nil }
      if work.lacksEditChanges,
        work.permission?.elicitation == nil,
        work.permission?.questions?.isEmpty != false,
        work.permission?.plan == nil
      {
        self = .botWorkUnshownEdit(work)
        return
      }
      guard let resolved = OpenRequest(.tool(work.syntheticToolEntry)) else { return nil }
      self = resolved
    case .settingsChange(let e) where e.asked && e.outcome == nil: self = .settings(e)
    case .surfaceAccess(let e) where e.decision == nil: self = .surface(e)
    case .deviceAccess(let e) where e.decision == nil: self = .device(e)
    case .projectMcp(let e) where e.waits: self = .projectMcp(e)
    case .mcpChange(let e) where e.outcome == nil: self = .mcpChange(e)
    case .extensionChange(let e) where e.waits: self = .extensionChange(e)
    case .botChange(let e) where e.outcome == nil: self = .botChange(e)
    case .botTargetAccess(let e) where e.outcome == nil: self = .botTargetAccess(e)
    case .botSshAccess(let e) where e.outcome == nil: self = .botSshAccess(e)
    case .sshAccess(let e) where e.outcome == nil: self = .sshAccess(e)
    case .sshExec(let e) where e.phase == .pendingExec: self = .sshExec(e)
    case .sshExec(let e) where e.phase == .pendingRollout: self = .sshRollout(e)
    case .routineChange(let e) where e.outcome == nil: self = .routineChange(e)
    case .projectHooks(let e) where e.decision == nil: self = .projectHooks(e)
    case .memory(let e) where (e.layer == .global || e.layer == .bot) && e.status == .proposed: self = .memory(e)
    case .controlAsk(let e) where e.outcome == nil: self = .control(e)
    case .hostRequest(let e) where e.answer == nil: self = .hostRequest(e)
    case .fileAccess(let e) where e.isWaitingTool: self = .fileAccess(e)
    case .marketPublish(let e) where e.outcome == nil: self = .publish(e)
    case .problemReport(let e) where e.outcome == nil: self = .report(e)
    case .genui(let e) where e.status == .waiting: self = .genui(e)
    case .decision(let e) where e.isBlockingWaiting: self = .decision(e)
    default: return nil
    }
  }

  /// It asks without holding the turn: the folder's card for its own settings, which the agent works
  /// without until answered. Its dock is calm, the status line stays as it is, and it never stands
  /// for the session on Home.
  var calm: Bool {
    if case .projectMcp(let e) = self { return !e.isFolderTrust }
    return false
  }

  /// Whether this request is answered directly inside its inline thread card rather than split
  /// into the bottom dock.
  var answeredInline: Bool {
    switch self {
    case .questions(let tool): tool.permission?.answeredInlineInSession == true
    case .genui, .decision, .suggestion: true
    default: false
    }
  }

  /// Every request still waiting, oldest first, as the dock pages through them; a workflow card at
  /// its call.
  static func waiting(in entries: [ThreadEntry], cards: SuggestionCards? = nil) -> [OpenRequest] {
    let open = Dictionary(
      (cards?.waiting(in: entries) ?? []).map { ($0.tool.id, $0.card) }, uniquingKeysWith: { first, _ in first })
    guard !open.isEmpty else { return entries.compactMap(OpenRequest.init) }
    return entries.compactMap { entry in
      if case .tool(let tool) = entry, let card = open[tool.id] { return .suggestion(card) }
      return OpenRequest(entry)
    }
  }
}

extension EnvironmentValues {
  /// The request cards in the thread leave their answers to the dock.
  @Entry var answersInDock = false
  /// The requests a Bot's chat keeps to one line while the dock asks them, by their entry's id.
  @Entry var dockedAsks: [String: OpenRequest] = [:]
  /// Optional override answerer used by `bot_work` sessions for direct approval with legacy `restricted` fallback.
  @Entry var requestAnswerer: RequestAnswerer? = nil
}

extension OpenRequest {
  func canApproveSSH(at hostTime: Double) -> Bool {
    if let expiresAt, expiresAt <= hostTime { return false }
    switch self {
    case .sshAccess(let entry):
      return entry.outcome == nil && !entry.targets.isEmpty
    case .sshExec(let entry):
      return entry.phase == .pendingExec && !entry.targets.isEmpty && !entry.command.isEmpty
    case .sshRollout(let entry):
      return entry.phase == .pendingRollout && !entry.targets.isEmpty && !entry.command.isEmpty
    default:
      return false
    }
  }
}
