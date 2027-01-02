import SwiftUI
import YuyuKit

// MARK: - Work handed out

/// One job a Bot handed out: what runs it, its name, where, and how it goes at the end. Its live
/// state wins over what the thread wrote down.
struct BotJobRow: View {
  let host: HostModel
  let requestId: String
  let title: String
  let agentId: String
  let place: String
  let written: BotRequestStatus
  var opens = true

  private var live: BotRequest? { host.botRequest(requestId) }
  private var status: BotRequestStatus { live?.status ?? written }

  var body: some View {
    HStack(spacing: 12) {
      BotRowTile(raised: true) { AgentMark(agentId, size: 16) }
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: title).threadFont(15, .medium, relativeTo: .subheadline).foregroundStyle(Palette.ink)
          .lineLimit(2)
        if !place.isEmpty {
          Text(verbatim: place).threadFont(13, relativeTo: .footnote).foregroundStyle(Palette.ink3).lineLimit(1)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      state.threadFont(13, relativeTo: .footnote).fixedSize()
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var state: some View {
    switch status {
    case .running:
      HStack(spacing: 5) {
        DotMatrix(phase: .chase, size: 11, tint: Palette.fox)
        Text(verbatim: since).monospacedDigit().foregroundStyle(Palette.ink3)
      }
      .accessibilityLabel(Text("Working, \(since)"))
    case .waitingUser:
      Text(live?.isInterruptedWaiting == true ? "Interrupted" : "Needs you")
        .foregroundStyle(live?.isInterruptedWaiting == true ? Palette.warning : Palette.att)
    case .approvalTimeout: Text("Needs you").foregroundStyle(Palette.att)
    case .delivered:
      Image(icon: .checkCircle).font(Typography.icon(17)).foregroundStyle(Palette.success)
        .accessibilityLabel("Done")
    case .failed: Text("Failed").foregroundStyle(Palette.danger)
    case .waitingHost: Text("Offline").foregroundStyle(Palette.ink3)
    default: Text(verbatim: BotV2Labels.requestStatusLabel(status, of: live).text).foregroundStyle(Palette.ink3)
    }
  }

  /// "now", "2 min", "3 h".
  private var since: String {
    guard let at = live?.startedAt ?? live?.createdAt, at > 0 else { return String(localized: "now") }
    let minutes = Int((host.clock.hostMs() - at) / 1000 / 60)
    if minutes < 1 { return String(localized: "now") }
    return minutes < 60 ? String(localized: "\(minutes) min") : String(localized: "\(minutes / 60) h")
  }
}

/// The card work is handed out on: how many, then a row each.
struct BotJobsCard<Rows: View>: View {
  let title: Text
  /// The card's edge, when something about it needs the user.
  var edge: Color?
  @ViewBuilder let rows: Rows

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Image(icon: .taskDaily).font(Typography.icon(14))
        title.threadFont(13.5, relativeTo: .footnote)
      }
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 14)
      .padding(.top, 12)
      .padding(.bottom, 1)
      rows
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background { Color.clear.raised(.card, in: shape) }
    .overlay { if let edge { shape.strokeBorder(edge, lineWidth: 1) } }
    .padding(.vertical, 2)
  }
}

/// One job handed out from a chat, with what can be done about it when it did not start.
struct BotDispatchCard: View {
  let entry: BotDispatchEntry
  let model: SessionModel
  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @State private var busyAction: BusyAction?
  @State private var confirmingDetach = false
  @State private var detachedLocally = false
  @State private var actionError: String?

  private enum BusyAction {
    case detach
    case retry
    case cancel
  }

  private var liveRequest: BotRequest? {
    model.host.botRequest(entry.requestId)
  }

  private var status: BotRequestStatus { liveRequest?.status ?? entry.status }
  private var sessionId: String? { liveRequest?.sessionId ?? entry.sessionId }
  private var summaryText: String? { liveRequest?.shownSummary ?? entry.summary }
  private var errorText: String? {
    let live = liveRequest?.shownError?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let live, !live.isEmpty { return live }
    let staticErr = entry.error?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let staticErr, !staticErr.isEmpty { return staticErr }
    return nil
  }
  private var targetHostName: String {
    let live = liveRequest?.targetHostName ?? ""
    return !live.isEmpty ? live : (entry.targetHostName.isEmpty ? model.host.displayName : entry.targetHostName)
  }
  private var projectName: String {
    let live = liveRequest?.projectName ?? ""
    if !live.isEmpty { return live }
    if !entry.projectName.isEmpty { return entry.projectName }
    return SessionLocationInfo.lastPathComponent(entry.projectPath)
  }
  private var rawTargetHostId: String? {
    liveRequest?.targetHostId ?? entry.targetHostId
  }
  private var resolvedTargetHost: HostModel? {
    if let rawTargetHostId {
      if rawTargetHostId == model.host.id { return model.host }
      return app.host(rawTargetHostId)
    }
    return model.host
  }
  private var canOpenSession: Bool {
    sessionId != nil && resolvedTargetHost != nil
  }
  private var canDetachToRegularSession: Bool {
    guard !detachedLocally else { return false }
    let summary = sessionId.flatMap { model.host.summary($0) }
    return BotSessionDetachPolicy.isEligible(
      entry: entry,
      liveRequest: liveRequest,
      homeHostId: model.host.id,
      sessionSummary: summary
    )
  }
  private var canRetry: Bool {
    isInterrupted || status == .waitingHost || status == .failed
  }
  private var isInterrupted: Bool { liveRequest?.isInterruptedWaiting == true }
  private var isBusy: Bool { busyAction != nil }

  var body: some View {
    BotJobsCard(
      title: Text("Handed out \(1)"),
      edge: status == .waitingUser ? Palette.attRing : status == .failed ? Palette.dangerBorder : nil
    ) {
      Button(action: openWorkSession) {
        BotJobRow(
          host: model.host, requestId: entry.requestId, title: entry.title.isEmpty ? projectName : entry.title,
          agentId: entry.agentId, place: placeLine, written: entry.status)
      }
      .buttonStyle(.plain)
      .disabled(!canOpenSession)
      if let note {
        Text(verbatim: note.text)
          .threadFont(13.5, relativeTo: .footnote)
          .foregroundStyle(note.bad ? Palette.danger : Palette.ink2)
          .lineLimit(4)
          .padding(.leading, 56)
          .padding(.trailing, 14)
          .padding(.bottom, 10)
      }
      if canRetry || canDetachToRegularSession && status != .running {
        HStack(spacing: 8) {
          if canRetry {
            if isInterrupted {
              Button(action: retryRequest) { Label("Resume", image: .play) }.buttonStyle(.primary(.small))
            } else {
              Button(action: retryRequest) { Label("Try again", image: .refresh) }.buttonStyle(.secondary(.small))
            }
          }
          if canDetachToRegularSession && status != .running {
            Button("Make it my session") { confirmingDetach = true }.buttonStyle(.ghost(.small))
          }
          if isBusy { DotMatrix(phase: .chase, size: 11, tint: Palette.ink3) }
        }
        .disabled(!model.host.state.isConnected || isBusy)
        .padding(.leading, 56)
        .padding(.bottom, 12)
      }
    }
    .contextMenu { contextMenuItems }
    .alert("Make it your session?", isPresented: $confirmingDetach) {
      Button("Make it mine") { if let sessionId { detach(sessionId: sessionId) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("It leaves the Bot and goes on in its project, among your own sessions.")
    }
  }

  /// What came of it, or why it has not started.
  private var note: (text: String, bad: Bool)? {
    if let failure = actionError ?? errorText { return (failure, true) }
    if status == .waitingHost { return (String(localized: "It starts when \(targetHostName) is back."), false) }
    if detachedLocally { return (String(localized: "Among your own sessions now."), false) }
    guard let summary = summaryText?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty else {
      return nil
    }
    return (summary, false)
  }

  private var placeLine: String {
    [projectName, targetHostName].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  @ViewBuilder private var contextMenuItems: some View {
    if canOpenSession {
      Button(action: openWorkSession) {
        Label("Open session", image: .external)
      }
    }
    if canDetachToRegularSession {
      Button {
        confirmingDetach = true
      } label: {
        Label("Make it my session", image: .unlink)
      }
      .disabled(!model.host.state.isConnected || isBusy)
    }
    if canRetry {
      Button(action: retryRequest) {
        if isInterrupted {
          Label("Resume", image: .play)
        } else {
          Label("Try again", image: .refresh)
        }
      }
      .disabled(!model.host.state.isConnected || isBusy)
    }
    if status.isWorking || status == .waitingHost {
      Button(role: .destructive) {
        cancelRequest()
      } label: {
        Label("Stop", image: .stop)
      }
      .destructiveMenuIcon()
      .disabled(!model.host.state.isConnected || isBusy)
    }
  }

  private func openWorkSession() {
    guard let sessionId, let targetHost = resolvedTargetHost else { return }
    app.open(SessionRef(hostId: targetHost.id, sessionId: sessionId), regular: splitCanDockColumns)
  }

  private func detach(sessionId: String) {
    busyAction = .detach
    actionError = nil
    Task {
      do {
        let ok = try await model.host.detachBotSessionThrowing(sessionId)
        if ok {
          detachedLocally = true
          app.toast = Toast(message: String(localized: "Among your own sessions now")) {}
        } else {
          actionError = String(localized: "This session is no longer managed by the Bot.")
        }
      } catch {
        actionError = model.host.words(for: error)
      }
      busyAction = nil
    }
  }

  private func retryRequest() {
    busyAction = .retry
    actionError = nil
    Task {
      do {
        let updated = try await model.host.retryBotRequest(entry.requestId)
        if updated.status == .failed, let err = updated.error, !err.isEmpty {
          actionError = err
        }
      } catch {
        actionError = model.host.words(for: error)
      }
      busyAction = nil
    }
  }

  private func cancelRequest() {
    busyAction = .cancel
    actionError = nil
    Task {
      await model.host.cancelBotRequest(entry.requestId)
      busyAction = nil
    }
  }
}

/// Lightweight inline row inside a normal session showing an @Bot handoff and its summary.
struct BotHandoffRow: View {
  let entry: BotHandoffEntry
  let model: SessionModel
  @Environment(AppModel.self) private var app

  /// The job, where it was cancelled or expired.
  private var ended: BotRoutingReceiptCard.JobPresentation? {
    guard entry.status == .failed else { return nil }
    let job = BotRoutingReceiptCard.JobPresentation(handoff: entry, model: model)
    return job.endedEarly ? job : nil
  }

  var body: some View {
    let ended = ended
    let bot = model.host.isPairedBotHomeHost ? model.host.bot(entry.botId) : nil
    Group {
      if let bot {
        Button {
          app.open(BotRef(hostId: model.host.id, botId: bot.id))
        } label: {
          rowContent(bot: bot, ended: ended)
        }
        .buttonStyle(.plain)
      } else {
        rowContent(bot: nil, ended: ended)
      }
    }
    .padding(.vertical, 2)
  }

  private func rowContent(bot: BotView?, ended: BotRoutingReceiptCard.JobPresentation?) -> some View {
    HStack(spacing: 8) {
      if let bot {
        BotAvatarView(avatar: bot.avatar, size: 22, host: model.host, botId: bot.id, fallbackName: bot.name)
      } else {
        Image(icon: .bot)
          .font(Typography.icon(14))
          .foregroundStyle(Palette.ink2)
          .frame(width: 22, height: 22)
          .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
      }
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 5) {
          Text(verbatim: entry.botName.isEmpty ? "@\(entry.botHandle)" : entry.botName)
            .fontWeight(.semibold)
            .foregroundStyle(Palette.threadInk)
          if !entry.botHandle.isEmpty {
            Text(verbatim: "@\(entry.botHandle)")
              .foregroundStyle(Palette.threadFaint)
          }
          if entry.fromBot == true {
            BotMiniTag("Handoff")
          }
          if let state = ended?.stateWords {
            Text(verbatim: state)
              .foregroundStyle(Palette.ink3)
          } else {
            Text(statusWord)
              .foregroundStyle(statusColor)
          }
        }
        .lineLimit(1)
        if let title = entry.title, !title.isEmpty {
          Text(verbatim: title)
            .fontWeight(.medium)
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
        }
        if let text = preview(ended), !text.isEmpty {
          Text(verbatim: text)
            .foregroundStyle(Palette.threadMuted)
            .lineLimit(2)
        }
        if let dispatches = entry.dispatches, !dispatches.isEmpty {
          Text("^[\(dispatches.count) task](inflect: true) dispatched")
            .font(Typography.scaled(11.5, relativeTo: .caption2))
            .foregroundStyle(Palette.ink3)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if bot != nil {
        Image(icon: .chevronRight)
          .font(Typography.icon(12))
          .foregroundStyle(Palette.threadFaint)
      }
    }
    .threadFont(13.5, relativeTo: .footnote)
    .padding(.horizontal, 11)
    .padding(.vertical, 8)
    .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .contentShape(Rectangle())
  }

  private func preview(_ ended: BotRoutingReceiptCard.JobPresentation?) -> String? {
    if let ended {
      let words = BotDeliverableCard.words(entry.summary, failure: ended.failure)
      return words.failure ?? words.summary ?? entry.prompt
    }
    if let summary = entry.summary, !summary.isEmpty { return summary }
    return entry.prompt.isEmpty ? nil : entry.prompt
  }

  private var statusWord: LocalizedStringKey {
    switch entry.status {
    case .sent: "Sent"
    case .completed: "Completed"
    case .failed: "Failed"
    }
  }

  private var statusColor: Color {
    switch entry.status {
    case .sent: Palette.primaryInk
    case .completed: Palette.success
    case .failed: Palette.danger
    }
  }
}

/// Confirmation card proposed by an agent to create, update, delete, or edit ROLE.md on a Bot.
struct BotChangeCard: View {
  let entry: BotChangeEntry
  let model: SessionModel
  @Environment(AppModel.self) private var app
  @Environment(\.answersInDock) private var answersInDock
  @State private var busy: String?
  @State private var foldGate = RequestFoldGate()

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 10) {
        BotAvatarView(avatar: entry.bot.avatar, size: 32, fallbackName: entry.bot.name)
        VStack(alignment: .leading, spacing: 2) {
          title
            .threadFont(15.5, .semibold, relativeTo: .callout)
            .foregroundStyle(Palette.ink)
          Text(verbatim: "\(VisibleText.singleLine(entry.bot.name)) · @\(VisibleText.singleLine(entry.bot.handle))")
            .threadFont(13.5, relativeTo: .footnote)
            .foregroundStyle(Palette.threadMuted)
            .lineLimit(1)
          if let proposerName = entry.proposer?.botName, !proposerName.isEmpty {
            Text("Proposed by \(VisibleText.singleLine(proposerName))")
              .yuyuFont(.scaled(11.5, relativeTo: .caption2))
              .foregroundStyle(Palette.ink3)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.horizontal, 14)
      .padding(.top, 13)
      .padding(.bottom, answersInDock ? 14 : 10)

      if answersInDock {
        BotChangeGrantsSection(entry: entry, host: model.host, indent: 0)
          .padding(.horizontal, 14)
          .padding(.bottom, 10)
      }

      if entry.action == .create && !entry.hasUnshownChanges && !entry.diff.hasToolChanges {
        Button {
          app.open(
            .newBot(
              NewBotRoute(
                hostId: model.host.id,
                prefill: NewBotRoute.Prefill(
                  name: entry.bot.name,
                  handle: entry.bot.handle,
                  description: entry.bot.description,
                  avatar: entry.bot.avatar,
                  agentId: entry.bot.agentId,
                  model: entry.bot.model,
                  effort: entry.bot.effort,
                  grants: entry.bot.grants ?? [],
                  roleMarkdown: entry.bot.roleMarkdown ?? "",
                  limits: entry.bot.limits,
                  sourceHostId: model.host.id,
                  sourceSessionId: model.id,
                  sourceEntryId: entry.id
                )
              )))
        } label: {
          Label("Edit first", image: .edit)
            .yuyuFont(.scaled(13, .semibold, relativeTo: .footnote))
            .foregroundStyle(Palette.primaryInk)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 14)
        .padding(.bottom, 10)
      }

      if !answersInDock {
        BotChangeDock(entry: entry, host: model.host)
          .padding(.horizontal, 12)
          .padding(.bottom, 12)
        CardRule()
        AnswerButtons(answers: answers, busy: busy) { item in
          if item.id == "confirm", foldGate.revealIfFolded() { return }
          busy = item.id
          Task {
            await model.answerBotChange(
              entry.id,
              decision: item.id == "confirm" ? .confirm : .decline,
              keepSessions: entry.bot.keepSessions)
            busy = nil
          }
        }
        .disabled(!model.host.state.isConnected)
        .padding(10)
      }
    }
    .environment(\.requestFoldGate, foldGate)
    .onChange(of: entry.id) { _, currentId in foldGate.reset(keeping: currentId) }
    .requestCard()
    .waitingCard(true)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text("Bot change request"))
  }

  private var title: Text {
    switch entry.action {
    case .create: Text("Create Bot")
    case .update: Text("Update Bot")
    case .delete: Text("Delete Bot")
    case .roleEdit: Text("Update Bot role")
    }
  }

  private var answers: [AnswerButtons.Answer] {
    if entry.hasUnshownChanges {
      return [.init(id: "decline", title: String(localized: "Don’t"), look: .deny)]
    }
    let confirmTitle: String =
      switch entry.action {
      case .create: String(localized: "Create")
      case .update: String(localized: "Update")
      case .delete: String(localized: "Delete")
      case .roleEdit: String(localized: "Save role")
      }
    return [
      .init(id: "decline", title: String(localized: "Don’t"), look: .deny),
      .init(id: "confirm", title: confirmTitle, look: .allow),
    ]
  }
}

/// Renders a Bot change request's grants (diffed against `before` on update), skill & MCP tool
/// additions/removals, installed-tools switch changes, role markdown, and unshown-fields warnings,
/// all wired into `RequestFoldGate`.
struct BotChangeGrantsSection: View {
  let entry: BotChangeEntry
  let host: HostModel
  var indent: CGFloat = 0
  @Environment(AppModel.self) private var app: AppModel?
  @Environment(\.requestFoldGate) private var foldGate
  @State private var foldOwner = UUID()
  @State private var showsAllGrants = false
  @State private var showsAllTools = false

  private var diff: BotChangeDiff { entry.diff }
  private var grants: [BotGrant] { entry.bot.grants ?? [] }
  private var grantRowCount: Int { diff.isUpdate ? diff.grantChanges.count : grants.count }
  private var foldsGrants: Bool { grantRowCount > 6 }
  private var grantsWhole: Bool { !foldsGrants || showsAllGrants }
  private var grantsFoldId: String { "bot-grants:\(entry.id)" }
  private var hasSshGrants: Bool {
    if grants.contains(where: { if case .ssh = $0 { true } else { false } }) { return true }
    return diff.grantChanges.contains { change in
      switch change {
      case .added(let g), .removed(let g):
        if case .ssh = g { true } else { false }
      case .changed(let from, let to):
        if case .ssh = from { true } else if case .ssh = to { true } else { false }
      }
    }
  }

  private var toolRowCount: Int { diff.addedTools.count + diff.removedTools.count }
  private var foldsTools: Bool { toolRowCount > 6 }
  private var toolsWhole: Bool { !foldsTools || showsAllTools }
  private var toolsFoldId: String { "bot-tools:\(entry.id)" }

  private var roleMarkdown: String? {
    if diff.isUpdate && !diff.roleMarkdownChanged { return nil }
    let trimmed = entry.bot.roleMarkdown?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : entry.bot.roleMarkdown
  }

  private var roleMarkdownCleared: Bool {
    diff.isUpdate && diff.roleMarkdownChanged && roleMarkdown == nil
  }

  var body: some View {
    let widerSet = Set(entry.proposer?.widerGrantIndices ?? [])
    VStack(alignment: .leading, spacing: 8) {
      if diff.hasUnshownDifferences {
        Banner(tone: .warn, icon: .alert) {
          Text(
            "This change includes details that can’t be fully shown on this phone. Review it on your computer.",
            tableName: "Yuyu"
          )
          .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, indent)
      }

      if diff.isUpdate {
        if !diff.grantChanges.isEmpty {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(diff.grantChanges.prefix(grantsWhole ? diff.grantChanges.count : 6))) { change in
              grantChangeRow(change, widerSet: widerSet)
            }
            if foldsGrants {
              Button {
                withAnimation(.snappy(duration: 0.22)) { showsAllGrants.toggle() }
              } label: {
                showsAllGrants ? Text("Show less") : Text("Show all \(diff.grantChanges.count)")
              }
              .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.control)
              .buttonStyle(.plain)
            }
          }
          .padding(.leading, indent)
          .padding(.top, indent > 0 ? 7 : 0)
        }
      } else if !grants.isEmpty {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(Array(grants.prefix(grantsWhole ? grants.count : 6).enumerated()), id: \.offset) { idx, grant in
            grantRow(grant, wider: widerSet.contains(idx))
          }
          if foldsGrants {
            Button {
              withAnimation(.snappy(duration: 0.22)) { showsAllGrants.toggle() }
            } label: {
              showsAllGrants ? Text("Show less") : Text("Show all \(grants.count)")
            }
            .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.control)
            .buttonStyle(.plain)
          }
        }
        .padding(.leading, indent)
        .padding(.top, indent > 0 ? 7 : 0)
      }

      if toolRowCount > 0 || diff.installedToolsChanged {
        toolsSection
          .padding(.leading, indent)
          .padding(.top, indent > 0 ? 4 : 0)
      }

      if let roleMarkdown {
        VStack(alignment: .leading, spacing: 2) {
          Text("Role")
            .yuyuFont(.scaled(12, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .padding(.leading, indent)
            .padding(.top, 4)
          AskCode(text: roleMarkdown, lines: 4, size: 12.5, indent: indent, foldId: "bot-role:\(entry.id)")
        }
      } else if roleMarkdownCleared {
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 6) {
            Text("Role")
              .yuyuFont(.scaled(12, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
            Text("Cleared", tableName: "Yuyu")
              .yuyuFont(.scaled(12, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.danger)
          }
          if let prior = entry.before?.roleMarkdown,
            !prior.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          {
            Text(verbatim: VisibleText.marked(prior))
              .strikethrough(color: Palette.ink3)
              .yuyuFont(.scaled(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.leading, indent)
        .padding(.top, 4)
      }
    }
    .onChange(of: grantsFoldId) { old, new in
      foldGate?.remove(old, owner: foldOwner)
      showsAllGrants = false
      foldGate?.report(new, owner: foldOwner, whole: !foldsGrants) {
        withAnimation(.snappy(duration: 0.22)) { showsAllGrants = true }
      }
    }
    .onChange(of: grantsWhole, initial: true) { _, next in
      foldGate?.report(grantsFoldId, owner: foldOwner, whole: next) {
        withAnimation(.snappy(duration: 0.22)) { showsAllGrants = true }
      }
    }
    .onChange(of: toolsFoldId) { old, new in
      foldGate?.remove(old, owner: foldOwner)
      showsAllTools = false
      foldGate?.report(new, owner: foldOwner, whole: !foldsTools) {
        withAnimation(.snappy(duration: 0.22)) { showsAllTools = true }
      }
    }
    .onChange(of: toolsWhole, initial: true) { _, next in
      foldGate?.report(toolsFoldId, owner: foldOwner, whole: next) {
        withAnimation(.snappy(duration: 0.22)) { showsAllTools = true }
      }
    }
    .task(id: "\(host.id)/\(host.state.isConnected)") {
      guard host.state.isConnected else { return }
      if host.botTargets.isEmpty { await host.refreshBotTargets() }
      if hasSshGrants && host.sshServers.isEmpty { await host.refreshSshServers() }
    }
    .onDisappear {
      foldGate?.remove(grantsFoldId, owner: foldOwner)
      foldGate?.remove(toolsFoldId, owner: foldOwner)
    }
  }

  @ViewBuilder private var toolsSection: some View {
    let allEntries: [(added: Bool, item: BotChangeEntry.ToolItem)] =
      diff.addedTools.map { (true, $0) } + diff.removedTools.map { (false, $0) }
    let shownEntries = toolsWhole ? allEntries : Array(allEntries.prefix(6))
    VStack(alignment: .leading, spacing: 5) {
      Text("Skills & MCP", tableName: "Yuyu")
        .yuyuFont(.scaled(12, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
      if diff.installedToolsChanged {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text("Computer’s installed skills & MCP", tableName: "Yuyu")
            .yuyuFont(.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 4)
          if diff.isUpdate, let before = entry.before {
            let wasOn = before.installedTools != false
            let nowOn = entry.bot.installedTools != false
            HStack(spacing: 4) {
              Text(wasOn ? "On" : "Off").strikethrough(color: Palette.ink3).foregroundStyle(Palette.ink3)
              Text(verbatim: "→").foregroundStyle(Palette.ink3)
              Text(nowOn ? "On" : "Off").fontWeight(.medium).foregroundStyle(Palette.ink)
            }
            .yuyuFont(.scaled(12.5, relativeTo: .caption))
          } else {
            Text(entry.bot.installedTools == false ? "Off" : "On")
              .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
              .foregroundStyle(Palette.ink)
          }
        }
      }
      ForEach(Array(shownEntries.enumerated()), id: \.offset) { _, row in
        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(verbatim: row.added ? "+" : "−")
              .yuyuFont(.mono(12.5, relativeTo: .caption, weight: .semibold))
              .foregroundStyle(row.added ? Palette.ok : Palette.danger)
            Text(verbatim: VisibleText.marked(row.item.displayTitle))
              .strikethrough(!row.added, color: Palette.ink3)
              .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
              .foregroundStyle(row.added ? Palette.ink : Palette.ink2)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Text(row.item.kind == .skill ? "Skill" : "MCP")
              .yuyuFont(.scaled(11, relativeTo: .caption2))
              .foregroundStyle(Palette.ink3)
              .fixedSize()
          }
          if !row.added {
            Text("Will be uninstalled from the computer", tableName: "Yuyu")
              .yuyuFont(.scaled(11.5, relativeTo: .caption2))
              .foregroundStyle(Palette.danger)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.leading, 14)
          }
        }
      }
      if foldsTools {
        Button {
          withAnimation(.snappy(duration: 0.22)) { showsAllTools.toggle() }
        } label: {
          showsAllTools ? Text("Show less") : Text("Show all \(toolRowCount)")
        }
        .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.control)
        .buttonStyle(.plain)
      }
    }
  }

  @ViewBuilder private func grantChangeRow(_ change: BotChangeDiff.GrantChange, widerSet: Set<Int>) -> some View {
    switch change {
    case .added(let grant):
      let idx = grants.firstIndex(of: grant)
      HStack(alignment: .top, spacing: 6) {
        Text(verbatim: "+")
          .yuyuFont(.mono(12.5, relativeTo: .caption, weight: .semibold))
          .foregroundStyle(Palette.ok)
        grantRow(grant, wider: idx.map { widerSet.contains($0) } ?? false)
      }
    case .removed(let grant):
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .top, spacing: 6) {
          Text(verbatim: "−")
            .yuyuFont(.mono(12.5, relativeTo: .caption, weight: .semibold))
            .foregroundStyle(Palette.danger)
          Text(verbatim: BotPlaces.cardTitle(grant, on: host, app: app))
            .strikethrough(color: Palette.ink3)
            .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 4)
          grantLevelPill(grant)
            .opacity(0.65)
            .fixedSize()
        }
        if let detail = BotPlaces.cardDetail(grant, on: host, app: app) {
          Text(verbatim: detail)
            .font(Typography.mono(11.5, relativeTo: .caption2, protected: true))
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 14)
        }
      }
    case .changed(let from, let to):
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: BotPlaces.cardTitle(to, on: host, app: app))
          .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
        grantLevelChangeRow(from: from, to: to)
        if let detail = BotPlaces.cardDetail(to, on: host, app: app) {
          Text(verbatim: detail)
            .font(Typography.mono(11.5, relativeTo: .caption2, protected: true))
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  @ViewBuilder private func grantLevelChangeRow(from: BotGrant, to: BotGrant) -> some View {
    let fromLabel = Text(verbatim: grantLevelLabel(from))
      .strikethrough(color: Palette.ink3)
      .yuyuFont(.scaled(11.5, relativeTo: .caption2))
      .foregroundStyle(Palette.ink3)
    let isProdSsh: Bool = {
      if case .ssh(let serverId, _, _) = to {
        return host.sshServers.first(where: { $0.id == serverId })?.tier == .production
      }
      return false
    }()
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 5) {
        fromLabel.fixedSize()
        Text(verbatim: "→")
          .yuyuFont(.scaled(11.5, relativeTo: .caption2))
          .foregroundStyle(Palette.ink3)
        if isProdSsh {
          Pill(Text("PROD", tableName: "Yuyu"), tone: .bad)
        }
        grantLevelPill(to)
      }
      VStack(alignment: .leading, spacing: 3) {
        fromLabel.fixedSize(horizontal: false, vertical: true)
        BotChipFlow(spacing: 5) {
          Text(verbatim: "→")
            .yuyuFont(.scaled(11.5, relativeTo: .caption2))
            .foregroundStyle(Palette.ink3)
          if isProdSsh {
            Pill(Text("PROD", tableName: "Yuyu"), tone: .bad)
          }
          grantLevelPill(to)
        }
      }
    }
  }

  private func grantLevelLabel(_ grant: BotGrant) -> String {
    switch grant {
    case .ssh(_, _, let lvl): BotV2Labels.sshLevelTitle(lvl)
    case .mcpTool: String(localized: "Always allow")
    case .project(_, _, _, _, let lvl), .folder(_, _, _, _, let lvl), .computer(_, _, let lvl):
      BotV2Labels.grantLevelTitle(lvl)
    case .unsupported:
      String(localized: "Unrecognized grant", table: "Yuyu")
    }
  }

  @ViewBuilder private func grantLevelPill(_ grant: BotGrant) -> some View {
    switch grant {
    case .ssh(_, _, let lvl):
      BotSshLevelPill(level: lvl)
    case .mcpTool:
      BotMiniTag("Always allow")
    case .project(_, _, _, _, let lvl), .folder(_, _, _, _, let lvl), .computer(_, _, let lvl):
      BotGrantLevelPill(level: lvl, compact: true)
    case .unsupported:
      BotMiniTag(verbatim: String(localized: "Unrecognized grant", table: "Yuyu"))
    }
  }

  @ViewBuilder private func grantRow(_ grant: BotGrant, wider: Bool) -> some View {
    let title = Text(verbatim: BotPlaces.cardTitle(grant, on: host, app: app))
      .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
      .foregroundStyle(Palette.ink)
    let isProdSsh: Bool = {
      if case .ssh(let serverId, _, _) = grant {
        return host.sshServers.first(where: { $0.id == serverId })?.tier == .production
      }
      return false
    }()
    VStack(alignment: .leading, spacing: 2) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .top, spacing: 6) {
          title.fixedSize()
          Spacer(minLength: 4)
          HStack(spacing: 4) {
            grantRowBadges(grant, wider: wider, isProdSsh: isProdSsh)
          }
          .fixedSize()
        }
        VStack(alignment: .leading, spacing: 3) {
          title.fixedSize(horizontal: false, vertical: true)
          BotChipFlow(spacing: 4) {
            grantRowBadges(grant, wider: wider, isProdSsh: isProdSsh)
          }
        }
      }
      if let detail = BotPlaces.cardDetail(grant, on: host, app: app) {
        Text(verbatim: detail)
          .font(Typography.mono(11.5, relativeTo: .caption2, protected: true))
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  @ViewBuilder private func grantRowBadges(_ grant: BotGrant, wider: Bool, isProdSsh: Bool) -> some View {
    if wider {
      Text("Wider than proposer")
        .yuyuFont(.scaled(10.5, .semibold, relativeTo: .caption2))
        .foregroundStyle(Palette.warning)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Palette.warningTint, in: Capsule())
        .fixedSize(horizontal: false, vertical: true)
    }
    if isProdSsh {
      Pill(Text("PROD", tableName: "Yuyu"), tone: .bad)
    }
    grantLevelPill(grant)
  }
}

/// Structured fields shown inside the approval dock or card for a `bot_change` entry: on update,
/// lists only fields that differ between `before` and `bot` as `before → after`.
struct BotChangeDock: View {
  let entry: BotChangeEntry
  let host: HostModel

  private var diff: BotChangeDiff { entry.diff }

  private var hasGrantsOrToolsSection: Bool {
    if diff.hasUnshownDifferences || diff.hasToolChanges { return true }
    if diff.isUpdate {
      return !diff.grantChanges.isEmpty || diff.roleMarkdownChanged
    }
    return !(entry.bot.grants ?? []).isEmpty
      || !(entry.bot.roleMarkdown?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if diff.isUpdate, let before = entry.before {
        updateFacts(before: before, after: entry.bot)
      } else {
        fullFacts
      }
      if hasGrantsOrToolsSection {
        BotChangeGrantsSection(entry: entry, host: host, indent: 0)
          .padding(12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .kitCard(padding: nil, radius: 14)
      }
    }
  }

  @ViewBuilder private var fullFacts: some View {
    DockFacts {
      DockFact(label: Text("Bot")) {
        Text(verbatim: "\(VisibleText.singleLine(entry.bot.name)) (@\(VisibleText.singleLine(entry.bot.handle)))")
          .fontWeight(.medium)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let proposer = entry.proposer?.botName, !proposer.isEmpty {
        DockFact(label: Text("Proposed by")) {
          Text(verbatim: VisibleText.singleLine(proposer)).fixedSize(horizontal: false, vertical: true)
        }
      }
      DockFact(label: Text("Agent")) {
        HStack(spacing: 5) {
          AgentMark(entry.bot.agentId, size: 14)
          Text(verbatim: agentSummary(entry.bot))
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      if !entry.bot.description.isEmpty {
        DockFact(label: Text("About"), compact: true) {
          AskCode(text: entry.bot.description, lines: 3, size: 13, indent: 0, foldId: "bot-desc:\(entry.id)")
            .padding(.top, -7)
        }
      }
      DockFact(label: Text("Limits")) {
        Text(verbatim: Self.limitsSummary(entry.bot.limits)).fixedSize(horizontal: false, vertical: true)
      }
      if let showInProjects = entry.bot.showWorkInProjects {
        DockFact(label: Text("Show work in Projects", tableName: "Yuyu")) {
          Text(showInProjects ? "On" : "Off")
        }
      }
      if entry.action == .delete, let sessions = entry.sessions, sessions > 0 {
        DockFact(label: Text("Sessions")) {
          Text(
            entry.bot.keepSessions != false
              ? "Keeps \(sessions) historical sessions"
              : "Deletes \(sessions) historical sessions"
          )
        }
      }
    }
  }

  @ViewBuilder private func updateFacts(
    before: BotChangeEntry.CardFields, after: BotChangeEntry.CardFields
  ) -> some View {
    let hasFieldRows =
      diff.nameChanged || diff.handleChanged || diff.descriptionChanged || diff.agentChanged
      || diff.modelChanged || diff.effortChanged || diff.limitsChanged || diff.showWorkInProjectsChanged
      || diff.avatarChanged || (entry.proposer?.botName?.isEmpty == false)
    if hasFieldRows {
      DockFacts {
        if let proposer = entry.proposer?.botName, !proposer.isEmpty {
          DockFact(label: Text("Proposed by")) {
            Text(verbatim: VisibleText.singleLine(proposer)).fixedSize(horizontal: false, vertical: true)
          }
        }
        if diff.nameChanged {
          DockFact(label: Text("Name")) {
            diffText(VisibleText.singleLine(before.name), VisibleText.singleLine(after.name))
          }
        }
        if diff.handleChanged {
          DockFact(label: Text("Handle")) {
            diffText(VisibleText.singleLine("@\(before.handle)"), VisibleText.singleLine("@\(after.handle)"))
          }
        }
        if diff.agentChanged || diff.modelChanged || diff.effortChanged {
          DockFact(label: Text("Agent")) {
            diffText(agentSummary(before), agentSummary(after))
          }
        }
        if diff.limitsChanged {
          DockFact(label: Text("Limits")) {
            diffText(Self.limitsSummary(before.limits), Self.limitsSummary(after.limits))
          }
        }
        if diff.showWorkInProjectsChanged {
          DockFact(label: Text("Show work in Projects", tableName: "Yuyu")) {
            diffText(
              before.showWorkInProjects == true ? String(localized: "On") : String(localized: "Off"),
              after.showWorkInProjects == true ? String(localized: "On") : String(localized: "Off"))
          }
        }
        if diff.descriptionChanged {
          DockFact(label: Text("About"), compact: true) {
            VStack(alignment: .leading, spacing: 4) {
              if !before.description.isEmpty {
                Text(verbatim: VisibleText.marked(before.description))
                  .strikethrough(color: Palette.ink3)
                  .foregroundStyle(Palette.ink3)
                  .fixedSize(horizontal: false, vertical: true)
              }
              if !after.description.isEmpty {
                AskCode(text: after.description, lines: 3, size: 13, indent: 0, foldId: "bot-desc:\(entry.id)")
                  .padding(.top, -7)
              }
            }
          }
        }
        if diff.avatarChanged {
          DockFact(label: Text("Avatar", tableName: "Yuyu")) {
            Text("Updated", tableName: "Yuyu")
          }
        }
      }
    }
  }

  private func diffText(_ from: String, _ to: String) -> some View {
    let oldText = Text(verbatim: from).strikethrough(color: Palette.ink3).foregroundStyle(Palette.ink3)
    let arrow = Text(verbatim: " → ").foregroundStyle(Palette.ink3)
    let newText = Text(verbatim: to).fontWeight(.medium).foregroundStyle(Palette.ink)
    return Text("\(oldText)\(arrow)\(newText)")
      .fixedSize(horizontal: false, vertical: true)
  }

  private func agentSummary(_ fields: BotChangeEntry.CardFields) -> String {
    var parts = [host.agentName(fields.agentId)]
    if let model = host.formatModelChoiceLabel(agentId: fields.agentId, model: fields.model), !model.isEmpty {
      parts.append(VisibleText.marked(model))
    }
    if let effort = host.formatEffortChoiceLabel(
      agentId: fields.agentId, model: fields.model, effort: fields.effort), !effort.isEmpty
    {
      parts.append(VisibleText.marked(effort))
    }
    return parts.joined(separator: " · ")
  }

  /// 将可选的 4 项限额拼成紧凑摘要；全为 `nil` 时显示“无限制”。
  private static func limitsSummary(_ limits: BotLimits) -> String {
    var parts: [String] = []
    if let maxConcurrent = limits.maxConcurrent {
      parts.append(String(localized: "\(maxConcurrent) at once"))
    }
    if let maxDaily = limits.maxDaily {
      parts.append(String(localized: "\(maxDaily)/day"))
    }
    if let timeLimitMinutes = limits.timeLimitMinutes {
      parts.append(String(localized: "\(timeLimitMinutes) min each"))
    }
    if let maxUnattendedRounds = limits.maxUnattendedRounds {
      parts.append(String(localized: "\(maxUnattendedRounds) unattended rounds"))
    }
    if let inactivityLimitMinutes = limits.inactivityLimitMinutes {
      parts.append(String(localized: "Idle \(inactivityLimitMinutes) min", table: "Yuyu"))
    }
    return parts.isEmpty ? String(localized: "Unlimited") : parts.joined(separator: " · ")
  }
}

/// Settled single-line summary for an answered `bot_change` card.
struct BotChangeLine: View {
  let entry: BotChangeEntry
  let model: SessionModel

  var body: some View {
    HStack(spacing: 7) {
      Image(icon: mark.icon)
        .font(Typography.icon(14))
        .foregroundStyle(mark.color)
        .frame(width: Typography.iconSpace(14))
      words.lineLimit(1)
      Spacer(minLength: 8)
      if let device = model.otherDevice(entry.device) {
        Text(verbatim: device).threadFont(13, relativeTo: .footnote).fixedSize()
      }
    }
    .threadFont(13.5, relativeTo: .footnote)
    .foregroundStyle(Palette.threadMuted)
    .frame(minHeight: 24)
  }

  private var mark: (icon: ImageResource, color: Color) {
    switch entry.outcome {
    case .done?: (.checkCircle, Palette.ok)
    case .failed?: (.xCircle, Palette.dangerStrong)
    default: (.xCircle, Palette.threadFaint)
    }
  }

  private var words: Text {
    let name = Text(verbatim: VisibleText.singleLine(entry.bot.name)).fontWeight(.medium).foregroundStyle(
      Palette.threadText)
    switch entry.outcome {
    case .done?:
      switch entry.action {
      case .create: return Text("Created Bot \(name)")
      case .update: return Text("Updated Bot \(name)")
      case .delete: return Text("Deleted Bot \(name)")
      case .roleEdit: return Text("Updated role for \(name)")
      }
    case .failed(let message)? where !message.isEmpty:
      return Text("Bot change failed: \(message)")
    case .expired?:
      return Text("Bot change expired")
    default:
      return Text("Declined Bot change for \(name)")
    }
  }
}
