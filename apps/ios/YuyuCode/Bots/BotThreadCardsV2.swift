import SwiftUI
import YuyuKit

// Bot v2 全部新增会话内卡片、事件行与只读工作会话底栏：
// - BotReceiptCard（轻回执）
// - BotDeliveryCard（代码交付三态）
// - BotNoticeCard（仅主人可见外部触发通知）
// - BotEventLine（暂停/恢复事件行）
// - BotTargetAccessCard / BotTargetAccessLine（就地放行项目/文件夹/整台电脑）
// - BotSshAccessCard / BotSshAccessLine（就地放行托管 SSH 服务器）
// - BotChannelReplyCard / BotChannelReplyLine（群回帖审核 + 编辑 Sheet）
// - BotWorkRequestCard（工作会话上报到主对话的权限卡）
// - BotWorkReadOnlyBar（只读工作会话底栏：Stop / Tell <Bot> / Copy as mine）

// MARK: - Several jobs handed out

struct BotReceiptCard: View {
  let entry: BotReceiptEntry
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  var body: some View {
    BotJobsCard(title: Text("Handed out \(entry.jobs.count)")) {
      ForEach(Array(entry.jobs.enumerated()), id: \.offset) { index, job in
        if index > 0 { Rectangle().fill(Palette.lineSubtle).frame(height: 1) }
        Button {
          open(job)
        } label: {
          BotJobRow(
            host: model.host, requestId: job.requestId, title: job.title.isEmpty ? job.projectName : job.title,
            agentId: job.agentId, place: place(job), written: job.status)
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func place(_ job: BotReceiptJob) -> String {
    let folder =
      job.workspace == true
      ? String(localized: "\(model.host.bot(entry.botId)?.name ?? String(localized: "Bot"))’s workspace")
      : job.projectName
    return [folder, job.targetHostName].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func open(_ job: BotReceiptJob) {
    let live = model.host.botRequest(job.requestId)
    let hostId = live?.targetHostId ?? job.targetHostId
    if let session = live?.sessionId ?? job.sessionId,
      let host = hostId.flatMap({ app.host($0) }) ?? (hostId == nil ? model.host : nil)
    {
      app.open(SessionRef(hostId: host.id, sessionId: session), regular: splitCanDockColumns)
    } else {
      app.open(.botPanel(BotPanelRoute(hostId: model.host.id, botId: entry.botId, tab: .tasks)))
    }
  }
}

// MARK: - 2. 代码交付三态卡（bot_delivery）

struct BotDeliveryCard: View {
  let entry: BotDeliveryEntry
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @State private var answer = BotDeliveryAnswer()

  /// The computer it was worked on; nil when this device has not paired it.
  private var targetHost: HostModel? {
    entry.targetHostId.flatMap { app.host($0) } ?? (entry.targetHostId == nil ? model.host : nil)
  }

  var body: some View {
    let request = model.host.botRequest(entry.requestId)
    let delivery = request?.delivery ?? entry.delivery
    let workActive = request?.status.isTerminal == false
    let needsAction = !workActive && delivery.waitsForUser
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Image(icon: .pr)
          .font(Typography.icon(15, .medium))
          .foregroundStyle(needsAction ? Palette.att : Palette.ink2)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: entry.title.isEmpty ? entry.projectName : entry.title)
            .font(Typography.scaled(14.5, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          Text(verbatim: entry.projectName)
            .font(Typography.scaled(12, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
        }
        Spacer(minLength: 4)
        if let sid = entry.sessionId {
          Button("Session") {
            if let targetHost {
              app.open(SessionRef(hostId: targetHost.id, sessionId: sid), regular: splitCanDockColumns)
            }
          }
          .font(Typography.scaled(12, .semibold, relativeTo: .caption))
          .foregroundStyle(Palette.primaryInk)
          .buttonStyle(.plain)
        }
      }

      BotDeliveryDetailBlock(
        delivery: delivery,
        branch: entry.branch,
        busy: answer.busy,
        disabled: !model.host.state.isConnected,
        workActive: workActive,
        onAction: { action in
          answer.send(
            action,
            on: .init(
              requestId: entry.requestId, sessionId: entry.sessionId, branch: entry.branch,
              summary: delivery.summary.isEmpty ? entry.title : delivery.summary),
            host: model.host, target: targetHost)
        }
      )
    }
    .padding(13)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(needsAction ? Palette.attRing : Palette.line, lineWidth: 0.7)
    }
    .deliveryAnswer(answer, delivery: delivery, workActive: workActive)
  }
}

// MARK: - 3. 仅主人可见外部通知卡（bot_notice）

struct BotNoticeCard: View {
  let entry: BotNoticeEntry
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  var body: some View {
    let live = model.host.botRequest(entry.requestId)
    let status = live?.status ?? entry.job.status
    let badge = BotV2Labels.requestStatusLabel(status, of: live)
    let display = BotNoticeDisplay.resolve(
      entry: entry,
      routineFallbackLabel: String(localized: "Routine")
    )

    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        BotSourceBadge(
          kind: entry.sourceKind,
          label: display.badgeLabel,
          compact: true,
          maxWidth: display.senderLabel == nil ? 180 : 120
        )
        .layoutPriority(1)
        if let sender = display.senderLabel {
          Text(verbatim: sender)
            .font(Typography.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
            .lineLimit(1)
            .truncationMode(.tail)
        }
        Spacer(minLength: 4)
        Text("Visible only to you")
          .font(Typography.scaled(11, relativeTo: .caption2))
          .foregroundStyle(Palette.ink3)
          .lineLimit(1)
          .truncationMode(.tail)
          .layoutPriority(2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if let asked = display.asked {
        Text(verbatim: asked)
          .font(Typography.scaled(13.5, relativeTo: .footnote))
          .foregroundStyle(Palette.ink)
          .lineLimit(3)
          .truncationMode(.tail)
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }

      Button {
        let sid = live?.sessionId ?? entry.job.sessionId
        if let sid {
          let targetHost =
            (live?.targetHostId ?? entry.job.targetHostId).flatMap { app.host($0) }
            ?? ((live?.targetHostId ?? entry.job.targetHostId) == nil ? model.host : nil)
          if let targetHost {
            app.open(SessionRef(hostId: targetHost.id, sessionId: sid), regular: splitCanDockColumns)
          }
        }
      } label: {
        HStack(spacing: 8) {
          if status == .running {
            DotMatrix(phase: .chase, size: 11, tint: Palette.fox)
          } else {
            Image(icon: .taskDaily).font(Typography.icon(13)).foregroundStyle(Palette.ink2)
          }
          Text(verbatim: display.jobTitle)
            .font(Typography.scaled(13, .medium, relativeTo: .footnote))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
          Text(verbatim: badge.text)
            .font(Typography.scaled(10.5, .semibold, relativeTo: .caption2))
            .foregroundStyle(badge.ink)
            .lineLimit(1)
            .padding(.horizontal, 6.5)
            .padding(.vertical, 2)
            .background(badge.tint, in: Capsule())
            .fixedSize(horizontal: true, vertical: true)
            .layoutPriority(1)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
      }
      .buttonStyle(.plain)
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5)
    }
  }
}

// MARK: - 4. 暂停/恢复事件行（bot_event）

struct BotEventLine: View {
  let entry: BotEventEntry
  let clock: HostClock

  var body: some View {
    AnsweredRequestLine(
      .quiet(entry.event == .paused ? .pause : .play),
      entry.event == .paused
        ? String(localized: "\(entry.botName) was paused") : String(localized: "\(entry.botName) was resumed"),
      subject: entry.at > 0 ? BotV2Labels.relativeTime(clock.local(entry.at)) : nil)
  }
}

// MARK: - 5. 就地放行项目/文件夹/整台电脑卡片（bot_target_access）

/// What a Bot asks for in its chat: what it is and where, its reason beside a bar, and the answers
/// when no dock under the thread gives them.
private struct BotAskCard<Answers: View>: View {
  let icon: ImageResource
  let title: Text
  let place: Text
  let reason: String
  var danger = false
  @ViewBuilder let answers: Answers
  @Environment(\.answersInDock) private var answersInDock

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 10) {
        BotRowTile(raised: true) { Image(icon: icon).font(Typography.icon(17)) }
        VStack(alignment: .leading, spacing: 2) {
          title.yuyuFont(.scaled(16, .semibold, relativeTo: .callout)).foregroundStyle(Palette.ink)
          place.yuyuFont(.scaled(14, relativeTo: .footnote)).foregroundStyle(Palette.ink3)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      if !reason.isEmpty {
        Text(BotDisplay.inline(VisibleText.marked(reason)))
          .yuyuFont(.scaled(14.5, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink2)
          .lineSpacing(3)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
      }
      if !answersInDock {
        VStack(spacing: 6) { answers }.frame(maxWidth: .infinity)
      }
    }
    .padding(14)
    .background(Palette.card, in: shape)
    .overlay { shape.strokeBorder(danger ? Palette.danger.opacity(0.4) : Palette.attRing, lineWidth: 1) }
    .yuyuProtectedSurface()
  }
}

struct BotProjectGrantNote: View {
  let preview: BotTargetGrantPreview

  var body: some View {
    let level = BotV2Labels.grantLevelTitle(preview.level)
    Group {
      if preview.computer {
        Text("Project access: \(level) (existing computer grant)", tableName: "Yuyu")
      } else if preview.pathGrant {
        Text("Project access: \(level) (existing path grant)", tableName: "Yuyu")
      } else {
        Text("Project access: \(level) (selected level)", tableName: "Yuyu")
      }
    }
    .yuyuFont(.facts)
    .foregroundStyle(preview.level == .full ? Palette.dangerStrong : Palette.ink)
    .fixedSize(horizontal: false, vertical: true)
  }
}

struct BotTargetAccessCard: View {
  let entry: BotTargetAccessEntry
  let model: SessionModel

  @State private var chosenLevel: BotGrantLevel
  @State private var busy = false
  @State private var failure: String?
  @State private var foldGate = RequestFoldGate()

  init(entry: BotTargetAccessEntry, model: SessionModel) {
    self.entry = entry
    self.model = model
    _chosenLevel = State(initialValue: entry.requestedLevel)
  }

  private var title: Text {
    Text(verbatim: BotTargetAccessCopy.cardTitle(for: entry, level: chosenLevel))
  }

  private var place: Text {
    Text(verbatim: BotTargetAccessCopy.placeLine(for: entry))
  }

  var body: some View {
    BotAskCard(
      icon: entry.unregisterProjectOnly
        ? .trash
        : entry.handoff != nil
          ? .bot
          : entry.registerProjectOnly ? .folderAdd : BotTargetAccessCopy.isEntireComputer(entry) ? .computer : .folder,
      title: title, place: place, reason: entry.reason, danger: entry.handoff == nil && chosenLevel == .full
    ) {
      if entry.unregisterProjectOnly {
        Button("Deny", image: .close) { answer(.decline) }.buttonStyle(BotAnswerStyle(role: .decline, large: true))
      } else if let handoff = entry.handoff {
        if !handoff.text.isEmpty {
          AskCode(text: handoff.text, lines: 4, indent: 0, foldId: "bot-handoff-text:\(entry.id)")
        }
        HStack(spacing: 8) {
          Button("Deny", image: .close) { answer(.decline) }.buttonStyle(BotAnswerStyle(role: .decline, large: true))
          Button("Allow once", image: .check) { answer(.allowOnce) }
            .buttonStyle(BotAnswerStyle(role: .main, large: true))
        }
      } else {
        // A lower level than the one asked for can be given, never a higher one.
        let preview = entry.projectGrantPreview(at: chosenLevel)
        let projectLevel = preview?.level ?? chosenLevel
        if let preview { BotProjectGrantNote(preview: preview) }
        let levels = entry.registerProjectOnly ? [] : BotGrantLevel.upTo(entry.requestedLevel)
        if levels.count > 1 {
          PopButton {
            levels.map { level in
              .row(BotV2Labels.grantLevelTitle(level), on: chosenLevel == level) { chosenLevel = level }
            }
          } label: {
            HStack(spacing: 5) {
              Text(verbatim: BotV2Labels.grantLevelTitle(chosenLevel))
              Image(icon: .chevronDown).font(Typography.icon(11))
            }
            .yuyuFont(.scaled(14, relativeTo: .footnote))
            .foregroundStyle(chosenLevel == .full ? Palette.dangerStrong : Palette.ink2)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        } else {
          BotGrantLevelPill(level: chosenLevel, compact: true)
        }
        HStack(spacing: 8) {
          Button("Deny", image: .close) { answer(.decline) }.buttonStyle(BotAnswerStyle(role: .decline, large: true))
          if entry.registerProjectOnly {
            Button {
              answer(.allowPermanent, registerProject: true, preview: preview)
            } label: {
              Label {
                Text("Register (\(BotV2Labels.grantLevelTitle(projectLevel)))", tableName: "Yuyu")
              } icon: {
                Image(icon: .check)
              }
            }
            .buttonStyle(BotAnswerStyle(role: .main, large: true))
          } else {
            Button("Allow once", image: .check) { answer(.allowOnce) }
              .buttonStyle(BotAnswerStyle(role: .main, large: true))
          }
        }
        if !entry.registerProjectOnly {
          Button {
            answer(.allowPermanent, preview: preview)
          } label: {
            Label {
              Text(verbatim: BotTargetAccessCopy.permanentAllowTitle(for: entry, level: chosenLevel, preview: preview))
            } icon: {
              Image(icon: .checkDouble)
            }
          }
          .buttonStyle(.ghost(.small))
        }
        if entry.canPromoteLocalFolderToProject {
          Button {
            answer(.allowPermanent, registerProject: true, preview: preview)
          } label: {
            Label {
              Text("Add as project & always allow (\(BotV2Labels.grantLevelTitle(projectLevel)))", tableName: "Yuyu")
                .fixedSize(horizontal: false, vertical: true)
            } icon: {
              Image(icon: .folderAdd)
            }
          }
          .buttonStyle(.ghost(.small))
        }
      }
    }
    .environment(\.requestFoldGate, foldGate)
    .onChange(of: entry.id) { _, currentId in
      foldGate.reset(keeping: currentId)
      chosenLevel = entry.requestedLevel
    }
    .disabled(busy || !model.host.state.isConnected)
    .failureAlert($failure)
  }

  private func answer(
    _ decision: BotTargetAccessDecision, registerProject: Bool? = nil, preview: BotTargetGrantPreview? = nil
  ) {
    guard !entry.unregisterProjectOnly || decision == .decline else { return }
    if decision != .decline, foldGate.revealIfFolded() { return }
    busy = true
    let mode: BotHostProjectMode? = entry.requestedProjectPath == nil ? .allProjects : .selectedProjects
    let paths: [String]? = entry.requestedProjectPath.map { [$0] }
    let reviewedLevel = chosenLevel
    Task {
      defer { busy = false }
      if decision != .decline {
        let choosesFullAccess = chosenLevel == .full
        guard await AppLock.mayAuthorize(allows: true, choosesFullAccess: choosesFullAccess),
          model.isOpenEntry(entry.id), model.host.app?.lock.locked != true,
          chosenLevel == reviewedLevel, BotGrantLevel.upTo(entry.requestedLevel).contains(reviewedLevel),
          model.requests.contains(where: {
            guard case .botTargetAccess(let current) = $0 else { return false }
            return current == entry && !current.unregisterProjectOnly
          })
        else { return }
      }
      do {
        try await model.host.answerBotTargetAccess(
          model.id, entryId: entry.id, decision: decision,
          projectMode: decision == .decline ? nil : mode,
          projectPaths: decision == .decline ? nil : paths,
          level: decision == .decline ? nil : reviewedLevel,
          registerProject: decision == .allowPermanent ? registerProject : nil, reviewed: entry, preview: preview
        )
      } catch {
        failure = model.host.words(for: error)
      }
    }
  }
}

struct BotTargetAccessLine: View {
  let entry: BotTargetAccessEntry

  var body: some View {
    if let handoff = entry.handoff, !entry.unregisterProjectOnly { handed(handoff) } else { placeLine }
  }

  @ViewBuilder private func handed(_ handoff: BotTargetAccessEntry.Handoff) -> some View {
    let handle = BotTargetAccessCopy.handoffBotLabel(handoff)
    switch entry.outcome {
    case .allowed(let permanent, _, _, _, _, _):
      AnsweredRequestLine(
        .ok,
        permanent
          ? String(shown: "Work for \(handle) goes without asking from now on")
          : String(shown: "You let it hand this to \(handle)"))
    case .declined: AnsweredRequestLine(.no, String(shown: "Not handed to \(handle)"))
    case .expired:
      AnsweredRequestLine(
        .quiet(.clock), String(shown: "Nobody answered in time"),
        subject: String(shown: "Not handed to \(handle)"))
    case .ended, nil: AnsweredRequestLine(.quiet(.bot), String(shown: "No longer asked"), subject: handle)
    }
  }

  @ViewBuilder private var placeLine: some View {
    let place =
      entry.requestedProjectName ?? entry.requestedProjectPath.map(SessionLocationInfo.lastPathComponent)
      ?? entry.hostName
    let name = entry.botName.isEmpty ? String(localized: "the Bot") : entry.botName
    switch entry.outcome {
    case .allowed(_, _, let paths, _, _, _) where entry.unregisterProjectOnly:
      AnsweredRequestLine(
        .ok, String(localized: "Project removal approved", table: "Yuyu"),
        subject: paths.map { VisibleText.singleLine($0) }.joined(separator: "\n"))
    case .declined where entry.unregisterProjectOnly:
      AnsweredRequestLine(.no, String(localized: "Project removal declined", table: "Yuyu"), subject: place)
    case .allowed(let permanent, let projectMode, let paths, let level, let promotedProject, let incompleteRegistration):
      if let message = BotTargetAccessCopy.registrationReceiptMessage(
        for: entry, permanent: permanent, projectMode: projectMode, projectPaths: paths, level: level,
        promotedProject: promotedProject, incompleteRegistration: incompleteRegistration)
      {
        HStack(alignment: .top, spacing: 7) {
          Image(icon: .xCircle)
            .font(Typography.icon(16))
            .foregroundStyle(Palette.dangerStrong)
            .frame(width: Typography.iconSpace(16))
            .padding(.top, 2)
            .accessibilityHidden(true)
          Text(verbatim: message)
            .fontWeight(.medium)
            .foregroundStyle(Palette.dangerStrong)
            .fixedSize(horizontal: false, vertical: true)
        }
        .threadFont(14, relativeTo: .subheadline)
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 26, alignment: .leading)
        .accessibilityElement(children: .combine)
      } else {
        let receipt = BotTargetAccessCopy.receipt(
          for: entry, permanent: permanent, level: level, promotedProject: promotedProject,
          incompleteRegistration: incompleteRegistration)
        if let resolved = receipt.level {
          let reads = resolved == .read
          AnsweredRequestLine(
            .ok,
            permanent
              ? (reads
                ? String(localized: "You always let \(name) read \(place)")
                : String(localized: "You always let \(name) change \(place)"))
              : (reads
                ? String(localized: "You let \(name) read \(place)")
                : String(localized: "You let \(name) change \(place)")))
        } else {
          AnsweredRequestLine(.ok, BotTargetAccessCopy.allowedUnknownLevelLabel, subject: place)
        }
      }
    case .declined: AnsweredRequestLine(.no, String(localized: "You kept \(name) out of \(place)"))
    case .expired:
      AnsweredRequestLine(.quiet(.clock), String(localized: "Nobody answered in time"), subject: place)
    case .ended, nil: AnsweredRequestLine(.quiet(.shield), String(localized: "No longer asked"), subject: place)
    }
  }
}

// MARK: - 6. 就地放行托管 SSH 卡片（bot_ssh_access）

struct BotSshAccessCard: View {
  let entry: BotSshAccessEntry
  let model: SessionModel

  @State private var chosenLevel: BotSshGrantLevel
  @State private var busy = false
  @State private var failure: String?

  init(entry: BotSshAccessEntry, model: SessionModel) {
    self.entry = entry
    self.model = model
    _chosenLevel = State(initialValue: entry.level)
  }

  var body: some View {
    let server = entry.serverLabel
    let endpoint = VisibleText.marked(entry.endpoint)
    BotAskCard(
      icon: .server, title: Text("Let it use SSH on \(server)?"),
      place: entry.production ? Text("\(endpoint) · production") : Text(verbatim: endpoint),
      reason: entry.reason, danger: entry.production
    ) {
      if entry.level == .exec && entry.current == .none {
        Segmented(selection: $chosenLevel, options: [.read, .exec]) { Text(verbatim: BotV2Labels.sshLevelTitle($0)) }
      }
      HStack(spacing: 8) {
        Button("Deny", image: .close) { answer(.decline) }.buttonStyle(BotAnswerStyle(role: .decline, large: true))
        Button("Allow once", image: .check) { answer(.allowOnce) }
          .buttonStyle(BotAnswerStyle(role: .main, large: true))
      }
      Button("Always allow SSH to \(VisibleText.marked(server))", image: .checkDouble) { answer(.allowPermanent) }
        .buttonStyle(.ghost(.small))
    }
    .disabled(busy || !model.host.state.isConnected)
    .onChange(of: entry) { _, next in chosenLevel = next.level }
    .failureAlert($failure)
  }

  private func answer(_ decision: BotSshAccessDecision) {
    let reviewedLevel = chosenLevel
    busy = true
    Task {
      defer { busy = false }
      if decision != .decline {
        let choosesFullAccess = reviewedLevel == .exec
        guard !entry.endpoint.isEmpty, !choosesFullAccess || entry.level == .exec,
          await AppLock.mayAuthorize(allows: true, choosesFullAccess: choosesFullAccess),
          chosenLevel == reviewedLevel, model.host.app?.lock.locked != true,
          model.isOpenEntry(entry.id), model.requests.contains(.botSshAccess(entry))
        else { return }
      }
      do {
        try await model.host.client.answerBotSshAccess(
          model.id, entryId: entry.id, decision: decision,
          level: decision == .decline ? nil : reviewedLevel
        )
      } catch {
        failure = model.host.words(for: error)
      }
    }
  }
}

struct BotSshAccessLine: View {
  let entry: BotSshAccessEntry

  var body: some View {
    let server = entry.serverLabel
    switch entry.outcome {
    case .allowed(let permanent, let level):
      AnsweredRequestLine(
        .ok,
        permanent
          ? String(localized: "SSH to \(server) is allowed from now on")
          : String(localized: "You let it use SSH on \(server) once"),
        subject: BotV2Labels.sshLevelTitle(level))
    case .declined: AnsweredRequestLine(.no, String(localized: "You did not allow SSH to \(server)"))
    case .expired:
      AnsweredRequestLine(.quiet(.clock), String(localized: "Nobody answered in time"), subject: server)
    case .ended, nil: AnsweredRequestLine(.quiet(.server), String(localized: "No longer asked"), subject: server)
    }
  }
}

// MARK: - 7. 群聊回帖审核卡片（bot_channel_reply）

struct BotChannelReplyCard: View {
  let entry: BotChannelReplyEntry
  let model: SessionModel

  @State private var editing = false
  @State private var busy = false
  @State private var failure: String?
  @State private var foldGate = RequestFoldGate()

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 7) {
        Image(icon: .reply).font(Typography.icon(15)).foregroundStyle(Palette.att)
        Text(
          entry.chatTitle.map { String(localized: "Reply to \(VisibleText.marked($0))") }
            ?? String(localized: "Reply to \(VisibleText.marked(entry.channelTitle))")
        )
        .yuyuFont(.scaled(14, .semibold, relativeTo: .callout))
        .foregroundStyle(Palette.ink)
        .fixedSize(horizontal: false, vertical: true)
        Spacer()
        BotMiniTag(verbatim: VisibleText.marked(entry.channelTitle))
      }

      if let ask = entry.ask, !ask.text.isEmpty {
        BotChannelReplyAskView(entryId: entry.id, ask: ask)
      }

      if !entry.body.isEmpty {
        Text(verbatim: VisibleText.marked(entry.body))
          .yuyuFont(.scaled(14, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
          .padding(10)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }

      if !entry.replyFiles.isEmpty {
        BotChannelReplyFilesView(entryId: entry.id, files: entry.replyFiles)
      }

      if let sendAs = entry.sendAs, !sendAs.isEmpty {
        Text("Will send as \(VisibleText.marked(sendAs))")
          .yuyuFont(.scaled(11.5, relativeTo: .caption2))
          .foregroundStyle(Palette.ink3)
      }

      HStack(spacing: 8) {
        Button("Send") {
          submit(send: true, customText: nil)
        }
        .buttonStyle(.secondary(.regular, fill: true))
        .disabled(busy || !model.host.state.isConnected)

        Button("Edit") {
          if foldGate.revealIfFolded() { return }
          editing = true
        }
        .buttonStyle(.secondary(.regular, fill: true))
        .disabled(busy || !model.host.state.isConnected)

        Button("Keep in Kettu") {
          submit(send: false, customText: nil)
        }
        .buttonStyle(.quiet(.regular, fill: true))
        .disabled(busy || !model.host.state.isConnected)
      }
    }
    .padding(13)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.attRing, lineWidth: 0.8)
    }
    .environment(\.requestFoldGate, foldGate)
    .onChange(of: entry.id) { _, currentId in foldGate.reset(keeping: currentId) }
    .yuyuProtectedSurface()
    .drawer(isPresented: $editing) {
      BotReplyEditor(text: entry.body) { submit(send: true, customText: $0) }
    }
    .failureAlert($failure)
  }

  private func submit(send: Bool, customText: String?) {
    if send, foldGate.revealIfFolded() { return }
    busy = true
    Task {
      defer { busy = false }
      if send {
        guard await AppLock.mayAllow(), model.isOpenChannelReply(entry.id) else { return }
      }
      do {
        _ = try await model.host.answerBotChannelReply(
          botId: entry.botId, replyId: entry.replyId, sendToChannel: send, text: customText)
      } catch {
        failure = model.host.words(for: error)
      }
    }
  }
}

/// Expandable quoted incoming message for `BotChannelReplyCard`, wired into `RequestFoldGate` so
/// long `ask` text clipped past 2 lines must be revealed before sending.
private struct BotChannelReplyAskView: View {
  let entryId: String
  let ask: BotChannelReplyEntry.Ask
  @Environment(\.requestFoldGate) private var foldGate
  @State private var foldOwner = UUID()
  @State private var expanded = false
  @State private var shownSample = FoldHeightSample()
  @State private var wholeSample = FoldHeightSample()

  private var fullText: String {
    VisibleText.marked((ask.senderLabel.map { "\($0): " } ?? "") + ask.text)
  }

  private var foldId: String { "channel-reply-ask:\(entryId)" }
  private var measureKey: String { "\(foldId)|\(fullText)" }
  private var isLong: Bool { fullText.count > 4000 }
  private var shownHeight: Double { shownSample.height(for: measureKey) }
  private var wholeHeight: Double { wholeSample.height(for: measureKey) }
  private var isCut: Bool { isLong || (shownHeight > 0 && wholeHeight > shownHeight + 1) }
  private var isWhole: Bool {
    AskedSubject.isTextWhole(
      shownHeight: shownHeight, wholeHeight: wholeHeight, isLong: isLong, isExpanded: expanded)
  }

  var body: some View {
    let key = measureKey
    let textView = Text(verbatim: fullText)
      .yuyuFont(.scaled(12.5, relativeTo: .caption))
      .foregroundStyle(Palette.ink3)
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .top, spacing: 6) {
        Rectangle().fill(Palette.line).frame(width: 2)
        textView
          .lineLimit(expanded ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onGeometryChange(
            for: FoldHeightSample.self,
            of: { FoldHeightSample(key: key, height: Double($0.size.height)) }
          ) {
            if !expanded || shownSample.key != $0.key { shownSample = $0 }
          }
          .background(alignment: .top) {
            if !isLong {
              textView
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(
                  for: FoldHeightSample.self,
                  of: { FoldHeightSample(key: key, height: Double($0.size.height)) }
                ) { wholeSample = $0 }
                .hidden()
                .accessibilityHidden(true)
            }
          }
      }
      if isCut || expanded {
        Button {
          withAnimation(.easeOut(duration: 0.2)) { expanded.toggle() }
        } label: {
          Text(expanded ? "Show less" : "Show all")
            .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
            .foregroundStyle(Palette.control)
        }
        .buttonStyle(.plain)
        .padding(.leading, 8)
      }
    }
    .onChange(of: measureKey) { _, _ in
      expanded = false
      foldGate?.report(foldId, owner: foldOwner, whole: false) {
        withAnimation(.easeOut(duration: 0.2)) { expanded = true }
      }
    }
    .onChange(of: foldId) { old, new in
      foldGate?.remove(old, owner: foldOwner)
      expanded = false
      foldGate?.report(new, owner: foldOwner, whole: false) {
        withAnimation(.easeOut(duration: 0.2)) { expanded = true }
      }
    }
    .onChange(of: isWhole, initial: true) { _, next in
      foldGate?.report(foldId, owner: foldOwner, whole: next) {
        withAnimation(.easeOut(duration: 0.2)) { expanded = true }
      }
    }
    .onDisappear { foldGate?.remove(foldId, owner: foldOwner) }
  }
}

/// Files attached to a Bot's channel reply, showing full marked name, byte size, kind, and any
/// delivery problem; folds past 5 files into `RequestFoldGate`.
private struct BotChannelReplyFilesView: View {
  let entryId: String
  let files: [BotChannelReplyEntry.ReplyFile]
  @Environment(\.requestFoldGate) private var foldGate
  @State private var foldOwner = UUID()
  @State private var showsAll = false

  private var folds: Bool { files.count > 5 }
  private var isWhole: Bool { !folds || showsAll }
  private var foldId: String { "channel-reply-files:\(entryId)" }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Attachments (\(files.count))", tableName: "Yuyu")
        .yuyuFont(.scaled(12, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(files.prefix(isWhole ? files.count : 5).enumerated()), id: \.offset) { index, file in
          VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text(verbatim: VisibleText.marked(file.name))
                .yuyuFont(.mono(12.5, relativeTo: .footnote))
                .foregroundStyle(file.problem == nil ? Palette.ink : Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
              Spacer(minLength: 6)
              Text(verbatim: Int64(file.size).formatted(.byteCount(style: .file)))
                .yuyuFont(.scaled(11.5, relativeTo: .caption2))
                .foregroundStyle(Palette.ink3)
                .monospacedDigit()
                .fixedSize()
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              kindText(file.kind)
                .yuyuFont(.scaled(11.5, relativeTo: .caption2))
                .foregroundStyle(Palette.ink3)
              if let problem = file.problem {
                Text(verbatim: "·").foregroundStyle(Palette.ink3)
                problemText(problem)
                  .yuyuFont(.scaled(11.5, .medium, relativeTo: .caption2))
                  .foregroundStyle(Palette.danger)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
          }
          .padding(.vertical, 4)
          .overlay(alignment: .top) {
            if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5) }
          }
        }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 4)
      .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      if folds {
        Button {
          withAnimation(.snappy(duration: 0.22)) { showsAll.toggle() }
        } label: {
          showsAll ? Text("Show less") : Text("Show all \(files.count)")
        }
        .yuyuFont(.scaled(12.5, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.control)
        .buttonStyle(.plain)
      }
    }
    .onChange(of: foldId) { old, new in
      foldGate?.remove(old, owner: foldOwner)
      showsAll = false
      foldGate?.report(new, owner: foldOwner, whole: !folds) {
        withAnimation(.snappy(duration: 0.22)) { showsAll = true }
      }
    }
    .onChange(of: isWhole, initial: true) { _, next in
      foldGate?.report(foldId, owner: foldOwner, whole: next) {
        withAnimation(.snappy(duration: 0.22)) { showsAll = true }
      }
    }
    .onDisappear { foldGate?.remove(foldId, owner: foldOwner) }
  }

  private func kindText(_ kind: BotChannelReplyEntry.ReplyFile.Kind) -> Text {
    switch kind {
    case .image: Text("Image", tableName: "Yuyu")
    case .file: Text("File")
    }
  }

  private func problemText(_ problem: BotChannelReplyEntry.ReplyFile.Problem) -> Text {
    switch problem {
    case .unsupported: Text("Channel does not support files", tableName: "Yuyu")
    case .missing: Text("File is missing or unreadable", tableName: "Yuyu")
    case .changed: Text("File changed since preview", tableName: "Yuyu")
    case .unknown: Text("Cannot be sent", tableName: "Yuyu")
    }
  }
}

/// A reply changed before it goes to the group.
private struct BotReplyEditor: View {
  @State var text: String
  let send: (String) -> Void
  @Environment(\.putAway) private var putAway

  var body: some View {
    VStack(spacing: 0) {
      DrawerBar(title: Text("Edit reply")) {
        Button("Send") {
          send(text)
          putAway()
        }
        .fontWeight(.semibold)
        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
      TextEditor(text: $text)
        .yuyuFont(.scaled(16, relativeTo: .body))
        .scrollContentBackground(.hidden)
        .padding(10)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
    }
    .drawerHeight(.half(380, tall: 620))
    .yuyuProtectedSurface()
  }
}

struct BotChannelReplyLine: View {
  let entry: BotChannelReplyEntry

  var body: some View {
    let whereName = VisibleText.marked(entry.chatTitle ?? entry.channelTitle)
    let baseText: String =
      switch entry.state {
      case .sent:
        entry.edited == true
          ? String(localized: "Edited & sent reply to \(whereName)")
          : String(localized: "Sent reply to \(whereName)")
      case .kept:
        String(localized: "Kept reply for \(whereName) in Kettu")
      case .failed:
        String(localized: "Failed to send reply to \(whereName): \(entry.error ?? "")")
      case .waiting:
        String(localized: "Waiting to send reply to \(whereName)")
      }
    let filesNote: String? = {
      guard entry.state == .sent, entry.sentFileCount > 0 else { return nil }
      return entry.sentFileCount == 1
        ? String(localized: "With 1 file", table: "Yuyu")
        : String(localized: "With \(entry.sentFileCount) files", table: "Yuyu")
    }()
    let text = filesNote.map { "\(baseText) · \($0)" } ?? baseText
    HStack(spacing: 6) {
      Image(icon: entry.state == .failed ? .alert : .reply)
        .font(Typography.icon(13))
        .foregroundStyle(entry.state == .failed ? Palette.danger : Palette.ink3)
      Text(verbatim: text)
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(entry.state == .failed ? Palette.danger : Palette.ink3)
      Spacer()
    }
    .padding(.vertical, 3)
  }
}

// MARK: - 8. 工作会话上报权限卡（bot_work_request）

struct BotWorkRequestCard: View {
  let entry: BotWorkRequestEntry
  let model: SessionModel

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @Environment(\.answersInDock) private var answersInDock
  @State private var answered = 0
  @State private var confirming: RequestAnswer?
  @State private var foldGate = RequestFoldGate()

  private var targetHost: HostModel? {
    entry.workSessionHost(local: model.host, paired: app.pairedBotHomeHost)
  }

  private var missingPairing: some View {
    Text("This phone is not paired with that computer.", tableName: "Yuyu")
      .yuyuFont(.facts)
      .foregroundStyle(Palette.ink3)
      .fixedSize(horizontal: false, vertical: true)
  }

  /// 来源副标题：工作会话标题 + 所在主机名。
  private var sourceSubtitle: String {
    [entry.workSessionTitle, entry.workHostName]
      .compactMap { $0 }
      .filter { !$0.isEmpty }
      .joined(separator: " · ")
  }

  /// 请求的内容：命令原文、文件或输入；电脑没有发来时明确说明，不拿标题代替。
  private var subject: AskedSubject { AskedSubject(entry.syntheticToolEntry) }

  private func openWorkSession() {
    guard let targetHost else { return }
    app.open(
      SessionRef(hostId: targetHost.id, sessionId: entry.workSessionId),
      regular: splitCanDockColumns
    )
  }

  var body: some View {
    if entry.waits, let perm = entry.permission, usesNativeCompoundCard(perm) {
      let tool = entry.syntheticToolEntry
      let asksInCard = perm.elicitation == nil && perm.questions?.isEmpty == false
      VStack(alignment: .leading, spacing: 6) {
        if entry.askedBy == nil {
          escalatedSourceHeader
        } else if !asksInCard {
          AskingBotLine(entry: entry, host: model.host).padding(.horizontal, 4)
        }
        if case .form(let server, let message, let fields) = perm.elicitation, ElicitationFormCard.draws(fields) {
          ElicitationFormCard(tool: tool, server: server, message: message, fields: fields, model: model)
        } else if case .url(let server, let message, let url) = perm.elicitation {
          ElicitationLinkCard(tool: tool, server: server, message: message, url: url, model: model)
        } else if perm.questions?.isEmpty == false {
          QuestionCard(tool: tool, model: model, asking: entry.askedBy == nil ? nil : entry)
        } else if perm.plan != nil {
          PlanApprovalCard(tool: tool, model: model)
        }
      }
    } else if entry.askedBy != nil, case .answered(_, _, let details)? = entry.permissionResult,
      let questions = details?.questions, !questions.isEmpty
    {
      AskingBotAnswers(entry: entry, questions: questions, host: model.host)
    } else if case .answered(_, _, let details) = entry.permissionResult, details?.questions?.isEmpty == false {
      // What was asked and answered stays readable in the record.
      VStack(alignment: .leading, spacing: 6) {
        escalatedSourceHeader
        AnsweredLine(tool: entry.syntheticToolEntry, thisDevice: model.host.deviceName)
      }
    } else {
      permissionSummaryCard
    }
  }

  /// 提问、计划与 MCP 表单/链接审批统一复用原生复合卡片，经由当前 Bot 对话的 `model.id` 提交。
  private func usesNativeCompoundCard(_ permission: PendingPermission) -> Bool {
    if case .form(_, _, let fields) = permission.elicitation, ElicitationFormCard.draws(fields) { return true }
    if case .url = permission.elicitation { return true }
    if permission.questions?.isEmpty == false { return true }
    if permission.plan != nil { return true }
    return false
  }

  private var escalatedSourceHeader: some View {
    HStack(spacing: 6) {
      AgentMark(entry.workAgentId, size: 14)
      Text(verbatim: sourceSubtitle.isEmpty ? entry.workSessionTitle : sourceSubtitle)
        .font(Typography.scaled(12, .medium, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
        .lineLimit(1)
      Spacer(minLength: 4)
      if targetHost != nil {
        Button("Open", action: openWorkSession)
          .font(Typography.scaled(12, .semibold, relativeTo: .caption))
          .foregroundStyle(Palette.primaryInk)
          .buttonStyle(.plain)
      } else {
        missingPairing
      }
    }
    .padding(.horizontal, 4)
  }

  private var cardTitle: Text {
    switch entry.toolKind {
    case .execute: Text("Run a command")
    case .read, .edit, .delete, .move, .fetch: PermissionWords.of(entry.syntheticToolEntry, folder: nil).title
    default: Text(verbatim: entry.toolTitle.isEmpty ? entry.workSessionTitle : entry.syntheticToolEntry.approvalTitle)
    }
  }

  /// What was asked, after the name of the other Bot that asked once it is settled.
  private var summaryTitle: Text {
    guard !entry.waits, let asker = entry.askerName(on: model.host) else { return cardTitle }
    return Text(verbatim: "\(asker) · ") + cardTitle
  }

  private var permissionSummaryCard: some View {
    VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 7) {
        if entry.askedBy != nil {
          AskingBotAvatar(entry: entry, host: model.host)
        } else {
          Image(icon: entry.waits ? .alert : .checkCircle)
            .font(Typography.icon(15))
            .foregroundStyle(entry.waits ? Palette.att : Palette.ink3)
        }
        VStack(alignment: .leading, spacing: 1) {
          if entry.waits, let asks = entry.asksYou(on: model.host) {
            asks
              .yuyuFont(.scaled(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink2)
              .lineLimit(1)
          }
          summaryTitle
            .yuyuFont(.scaled(14.5, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          if entry.askedBy == nil, !sourceSubtitle.isEmpty {
            Text(verbatim: sourceSubtitle)
              .yuyuFont(.scaled(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
        }
        Spacer()
        if targetHost != nil {
          Button("Open", action: openWorkSession)
            .yuyuFont(.scaled(12.5, .semibold, relativeTo: .caption))
            .foregroundStyle(Palette.primaryInk)
            .buttonStyle(.plain)
        }
      }
      if targetHost == nil { missingPairing }

      if let text = subject.reviewText {
        AskCode(
          text: text, lines: 3, size: 12, indent: 0,
          spotId: entry.waits ? entry.permission?.requestId : nil,
          foldId: entry.waits ? "bot-work-code:\(entry.id)" : nil
        )
        .padding(.horizontal, 9)
        .padding(.top, 2)
        .padding(.bottom, 9)
        .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        if subject.isCut {
          AskFact(icon: .alertCircle, text: Text(verbatim: subject.cutWarning))
        }
      } else if subject.isMissing {
        AskFact(icon: .alertCircle, text: Text(verbatim: subject.missingWords))
      }

      if entry.waits, entry.lacksEditChanges, targetHost != nil {
        AskFact(
          icon: .alertCircle,
          text: Text("The computer didn’t send what would change. Open the session to review.", tableName: "Yuyu")
        )
      }

      if entry.waits { AskedAccessRows(tool: entry.syntheticToolEntry) }

      // An answered request keeps its reason, though not its permission.
      let fallbackReason = entry.reason?.trimmingCharacters(in: .whitespacesAndNewlines)
      if let reason = subject.reason ?? (fallbackReason?.isEmpty == false ? fallbackReason : nil) {
        AskFact(icon: .shield, text: Text("Why it asks: \(VisibleText.marked(reason))"))
      }
      AgentWords(words: subject.agentWords)

      if let perm = entry.permission, entry.permissionResult == nil {
        if !answersInDock {
          if entry.lacksEditChanges {
            let deny = perm.options.first { $0.kind == .rejectOnce } ?? perm.options.first { !$0.kind.allows }
            HStack(spacing: 8) {
              if let deny {
                Button {
                  answer(perm, deny, subject)
                } label: {
                  Text(
                    verbatim: PermissionOptionCopy.title(for: deny, isEdit: true, fallback: String(localized: "Deny")))
                }
                .buttonStyle(.secondary(.regular, fill: true))
                .disabled(!model.host.state.isConnected)
              }
              if targetHost != nil {
                Button(action: openWorkSession) {
                  Label {
                    Text("Open work session", tableName: "Yuyu")
                  } icon: {
                    Image(icon: .external)
                  }
                  .frame(maxWidth: .infinity)
                }
                .buttonStyle(.secondary(.regular, fill: true))
              }
            }
          } else {
            let destroys = entry.syntheticToolEntry.effectivePermissionRisk == .destructive
            let botMcpOption =
              destroys || subject.unreadableContext ? nil : perm.options.first { $0.id == kettuAllowBotMcpOptionId }
            let standardOptions = perm.options.filter {
              $0.id != kettuAllowBotMcpOptionId && !(subject.unreadableContext && $0.kind.allows)
                && !(destroys && $0.kind.allows && $0.kind != .allowOnce)
            }
            VStack(spacing: 8) {
              if !standardOptions.isEmpty {
                HStack(spacing: 8) {
                  ForEach(standardOptions.prefix(3)) { option in
                    Button {
                      answer(perm, option, subject)
                    } label: {
                      Text(verbatim: PermissionOptionCopy.title(for: option, isEdit: entry.toolKind == .edit))
                    }
                    .buttonStyle(.secondary(.regular, fill: true))
                    .disabled(!model.host.state.isConnected)
                  }
                }
              }
              if let botMcpOption {
                Button {
                  answer(perm, botMcpOption, subject)
                } label: {
                  Label("Always allow for this Bot", image: .bot)
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.secondary(.regular, fill: true))
                .disabled(!model.host.state.isConnected)
              }
            }
          }
        }
      } else if let res = entry.permissionResult {
        let label: String =
          switch res {
          case .answered(let optionId, let kind, let details):
            if details?.questions?.isEmpty == false {
              String(localized: "Answered")
            } else if optionId == kettuAllowBotMcpOptionId {
              String(localized: "Always allowed for this Bot")
            } else if optionId == kettuAllowSessionOptionId {
              String(localized: "Always allowed in this session")
            } else {
              kind.allows ? String(localized: "Allowed") : String(localized: "Declined")
            }
          case .cancelled: String(localized: "Cancelled")
          case .withdrawn: String(localized: "Withdrawn")
          }
        Text(verbatim: label)
          .font(Typography.scaled(12, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
        if case .answered(_, let kind, _) = res, kind.allows,
          let link = model.elicitationLinks.attemptedLink(for: entry.id)
        {
          ApprovedElicitationLink(link: link, model: model)
        }
      }
    }
    .padding(13)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(entry.waits ? Palette.attRing : Palette.line, lineWidth: 0.7)
    }
    .environment(\.requestFoldGate, foldGate)
    .onChange(of: entry.id) { _, currentId in
      foldGate.reset(keeping: currentId)
      confirming = nil
    }
    .yuyuProtectedSurface()
    .sensoryFeedback(.success, trigger: answered)
    .confirmsMissing($confirming)
  }

  private func answer(_ permission: PendingPermission, _ option: PendingPermission.Option, _ subject: AskedSubject) {
    if option.kind.allows, entry.lacksEditChanges { return }
    if option.kind.allows, subject.unreadableContext { return }
    if option.kind.allows, foldGate.revealIfFolded() { return }
    let send = {
      answered += 1
      model.answerer.permission(permission.requestId, option, reviewed: entry.syntheticToolEntry)
    }
    guard subject.isIncomplete, option.kind.allows else { return send() }
    confirming = RequestAnswer(
      id: option.id, title: Text(verbatim: PermissionOptionCopy.title(for: option, isEdit: entry.toolKind == .edit)),
      icon: .check, role: .main, missing: subject,
      action: send)
  }
}

// MARK: - 8b. Direct In-Place Bot Work Approval & Legacy Restricted Fallback

/// Binds a link on a work computer to the matching request on the Bot's home computer.
/// Keep this instance with an uncertain answer so a retry can check the exact chat card.
final class BotWorkLinkApproval {
  struct Mismatch: Error {}

  private weak var model: SessionModel?
  private weak var workHost: HostModel?
  private weak var homeHost: HostModel?
  private let workRequestId: String?
  private let chatSessionId: String?
  private let entryId: String?
  private var matched: [String: (entryId: String, requestId: String)] = [:]

  init(model: SessionModel, homeHost: HostModel?, request: BotRequest?, chatSessionId: String?) {
    self.model = model
    workHost = model.host
    self.homeHost = homeHost
    workRequestId = request?.id
    self.chatSessionId = chatSessionId
    entryId = request?.escalatedEntryId
  }

  func isChat(_ host: HostModel, sessionId: String) -> Bool {
    host !== workHost || sessionId != model?.id
  }

  private func paired(_ host: HostModel, sessionId: String) -> Bool {
    guard host === homeHost, sessionId == chatSessionId, let workHost, let app = workHost.app,
      app.pairedBotHomeHost(workHost.id) === workHost, app.pairedBotHomeHost(host.id) === host,
      let model, let ref = model.summary?.bot ?? workHost.summary(model.id)?.bot,
      app.resolveBotHomeHost(for: ref, on: workHost.id) == host.id
    else { return false }
    if let workRequestId {
      if let id = ref.requestId, !id.isEmpty, workRequestId != id { return false }
      // A completed job can leave the list before its recorded answer is reopened.
      if let request = host.botRequest(workRequestId) {
        guard request.botId == ref.botId, request.sessionId == model.id,
          (request.targetHostId ?? host.id) == workHost.id
        else { return false }
      }
    }
    return true
  }

  func requestId(for tool: ToolEntry, on host: HostModel, sessionId: String) async throws -> String? {
    guard let model, let workHost else { throw Mismatch() }
    if !isChat(host, sessionId: sessionId) { return tool.permission?.requestId }
    guard paired(host, sessionId: sessionId) else { throw Mismatch() }
    let snapshot = try await host.client.requests(sessionId)
    try Task.checkCancellation()
    guard paired(host, sessionId: sessionId) else { throw Mismatch() }
    let entries = snapshot.entries.map { ThreadEntry(json: $0) }
    let key = tool.permissionReviewKey
    let previous = matched[key]
    let expected = previous?.entryId ?? entryId
    if let expected, !expected.isEmpty, !entries.contains(where: { $0.id == expected }) { return nil }
    let request = workRequestId.flatMap { host.botRequest($0) }
    guard workRequestId == nil || request != nil,
      let card = BotWorkApprovalRouting.chatLinkRequest(
        for: tool, workHostId: workHost.id, workSessionId: model.id, homeHostId: host.id,
        chatSessionId: sessionId, request: request, entries: entries),
      let permission = card.permission, expected?.isEmpty != false || card.id == expected,
      previous == nil || previous?.requestId == permission.requestId
    else { throw Mismatch() }
    matched[key] = (card.id, permission.requestId)
    return permission.requestId
  }

  func ownAnswer(for tool: ToolEntry, on host: HostModel, sessionId: String) async throws -> Bool {
    guard let model, let workHost, let cardId = matched[tool.permissionReviewKey]?.entryId,
      paired(host, sessionId: sessionId)
    else { return false }
    let receipt = try await host.client.entry(sessionId, entryId: cardId)
    try Task.checkCancellation()
    guard paired(host, sessionId: sessionId), case .botWorkRequest(let card) = ThreadEntry(json: receipt)
    else { return false }
    let result = try await workHost.client.entry(model.id, entryId: tool.id)
    try Task.checkCancellation()
    guard paired(host, sessionId: sessionId), let deviceId = workHost.app?.deviceId,
      case .tool(let work) = ThreadEntry(json: result)
    else { return false }
    return BotWorkApprovalRouting.ownsChatLinkAnswer(
      for: tool, workHostId: workHost.id, workSessionId: model.id, homeHostId: host.id, cardId: cardId,
      deviceId: deviceId, card: card, work: work)
  }

  func openChat() {
    guard let homeHost, let chatSessionId, let app = homeHost.app, paired(homeHost, sessionId: chatSessionId)
    else {
      model?.botWorkDirectRestricted = true
      return
    }
    if let id = entryId ?? (matched.count == 1 ? matched.values.first?.entryId : nil), !id.isEmpty {
      let session = homeHost.session(chatSessionId)
      session.dockPage = id
      session.returnToDock()
      session.reveal(entryId: id)
    }
    app.open(SessionRef(hostId: homeHost.id, sessionId: chatSessionId))
  }
}

/// Resolves the live `BotWorkApprovalRoute` and fallback-capable `RequestAnswerer` for a `bot_work` session.
struct BotWorkApprovalContext {
  let route: BotWorkApprovalRoute
  let answerer: RequestAnswerer
  let workRequest: BotRequest?
  let homeHost: HostModel?
  let bot: BotView?
  let botName: String

  @MainActor
  static func resolve(model: SessionModel, app: AppModel) -> BotWorkApprovalContext {
    let botRef = model.summary?.bot ?? model.host.summary(model.id)?.bot
    let resolvedHomeId = botRef.map { app.resolveBotHomeHost(for: $0, on: model.host.id) } ?? model.host.id
    let homeHost = app.pairedBotHomeHost(resolvedHomeId)
    let bot = botRef.flatMap { homeHost?.bot($0.botId) }
    let botName = bot?.name ?? botRef?.botName ?? String(localized: "Bot")
    let workRequest = homeHost.flatMap {
      BotWorkApprovalRouting.findWorkRequest(
        in: $0.botRequests, workSessionId: model.id, requestId: botRef?.requestId)
    }
    let target = bot.map { BotWorkApprovalTarget.resolve(bot: $0, request: workRequest) }
    let botMainSessionId = target?.chatSessionId ?? bot?.mainSessionId ?? bot?.defaultChat?.sessionId

    let route = BotWorkApprovalRouting.resolveRoute(
      workHostId: model.host.id,
      workSessionId: model.id,
      workRequest: workRequest,
      botHomeHostId: resolvedHomeId,
      botHomeHostOnline: homeHost?.state.isConnected ?? false,
      botMainSessionId: botMainSessionId,
      botsLoaded: true,
      directRestrictedByHost: model.botWorkDirectRestricted
    )

    var answerer: RequestAnswerer
    if case .direct(let targetHostId, let targetSessionId, let fallbackHostId, let fallbackSessionId) = route {
      let targetHost = app.host(targetHostId) ?? model.host
      let fallbackHost = fallbackHostId.flatMap { app.pairedBotHomeHost($0) }
      answerer = RequestAnswerer(
        host: targetHost,
        sessionId: targetSessionId,
        fallbackHost: fallbackHost,
        fallbackSessionId: fallbackSessionId,
        failed: { [weak model] in model?.fail($0) },
        onRestricted: { [weak model] in model?.botWorkDirectRestricted = true },
        isOpenRequest: { [weak model] in model?.isOpenRequest(requestId: $0) ?? false },
        currentRequest: { [weak model] id in model?.requests.first { $0.id == id } }
      )
      answerer.botWorkLink = BotWorkLinkApproval(
        model: model, homeHost: homeHost, request: workRequest,
        chatSessionId: fallbackSessionId ?? workRequest?.escalatedSessionId ?? botMainSessionId)
    } else {
      answerer = model.answerer
    }

    return BotWorkApprovalContext(
      route: route, answerer: answerer, workRequest: workRequest,
      homeHost: homeHost, bot: bot, botName: botName)
  }
}

/// Renders pending permissions, questions, plan approvals, and MCP elicitations directly in place
/// inside `bot_work` sessions, falling back cleanly when the Bot is still handling internally or
/// when an older host rejects direct approval with `restricted`.
struct BotWorkPermissionEntryView: View {
  let tool: ToolEntry
  let model: SessionModel

  @Environment(AppModel.self) private var app

  var body: some View {
    let context = BotWorkApprovalContext.resolve(model: model, app: app)
    switch context.route {
    case .direct:
      Group {
        if case .form(let server, let message, let fields) = tool.permission?.elicitation,
          ElicitationFormCard.draws(fields)
        {
          ElicitationFormCard(tool: tool, server: server, message: message, fields: fields, model: model)
        } else if case .url(let server, let message, let url) = tool.permission?.elicitation {
          ElicitationLinkCard(tool: tool, server: server, message: message, url: url, model: model)
        } else if tool.permission?.questions?.isEmpty == false {
          QuestionCard(tool: tool, model: model)
        } else if tool.permission?.plan != nil {
          PlanApprovalCard(tool: tool, model: model)
        } else {
          PermissionCard(tool: tool, model: model)
        }
      }
      .environment(\.requestAnswerer, context.answerer)

    case .fallbackBanner:
      BotWorkReadOnlyPermissionCard(tool: tool, model: model, forceFallbackBanner: true)

    case .botHandling:
      BotWorkReadOnlyPermissionCard(tool: tool, model: model, forceFallbackBanner: false)
    }
  }
}

/// Status or fallback card shown inside `bot_work` when the Bot is still handling a request
/// internally or when an older host requires answering inside the Bot chat.
struct BotWorkReadOnlyPermissionCard: View {
  let tool: ToolEntry
  let model: SessionModel
  var forceFallbackBanner: Bool = false

  @Environment(AppModel.self) private var app

  private var botRef: BotSessionRef? {
    model.host.summary(model.id)?.bot
  }

  var body: some View {
    let resolvedRef = botRef
    let homeHost = resolvedRef.flatMap { app.pairedBotHomeHost(app.resolveBotHomeHost(for: $0, on: model.host.id)) }
    let bot = resolvedRef.flatMap { homeHost?.bot($0.botId) }
    let botName = bot?.name ?? resolvedRef?.botName ?? String(localized: "Bot")
    let workRequest = homeHost.flatMap {
      BotWorkApprovalRouting.findWorkRequest(
        in: $0.botRequests, workSessionId: model.id, requestId: resolvedRef?.requestId)
    }
    let escalated =
      forceFallbackBanner || workRequest?.status == .waitingUser || workRequest?.status == .approvalTimeout
    VStack(alignment: .leading, spacing: 9) {
      HStack(spacing: 8) {
        if escalated {
          Image(icon: .alert)
            .font(Typography.icon(15))
            .foregroundStyle(Palette.att)
        } else {
          DotMatrix(phase: .chase, size: 12, tint: Palette.att)
        }

        VStack(alignment: .leading, spacing: 2) {
          if forceFallbackBanner {
            Text("Answer in Bot chat")
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
          } else if escalated {
            Text("Waiting for your approval")
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
          } else {
            Text("Waiting for \(botName)")
              .font(Typography.scaled(13.5, .semibold, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
          }
          let asked =
            tool.permission == nil
            ? tool.displayTitle : tool.toolKind == .execute ? AskedSubject(tool).line : tool.askedLine(folder: nil)
          if !asked.isEmpty {
            Text(verbatim: asked)
              .font(Typography.scaled(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
              .lineLimit(2)
          }
        }
        Spacer(minLength: 0)
      }

      AskedAccessRows(tool: tool)

      if escalated, let homeHost, let botId = botRef?.botId {
        let target = bot.map { BotWorkApprovalTarget.resolve(bot: $0, request: workRequest, bots: homeHost.bots) }
        Button {
          app.open(
            .botChat(
              BotChatRoute(hostId: homeHost.id, botId: target?.botId ?? botId, chatId: target?.chatId ?? "main")))
        } label: {
          Label(
            forceFallbackBanner
              ? String(localized: "Answer in Bot chat")
              : String(localized: "Open \(target.flatMap { homeHost.bot($0.botId)?.name } ?? botName)"),
            image: .external
          )
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(.secondary(.regular, fill: true))
      }
    }
    .padding(12)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 15, style: .continuous)
        .strokeBorder(escalated ? Palette.attRing : Palette.line, lineWidth: 0.7)
    }
  }
}

// MARK: - 9. Bot Watch-Only Work Session Bar (Stop / Tell <Bot> / Copy as mine)

struct BotWorkReadOnlyBar: View {
  let model: SessionModel
  let session: SessionView

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @State private var confirmCopy = false
  @State private var copying = false
  @State private var failure: String?

  private var botRef: BotSessionRef? {
    model.host.summary(model.id)?.bot
  }

  private var isRunning: Bool {
    session.status == .running || session.status == .starting || session.status == .awaitingPermission
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
    let retry = model.botWorkRetry
    let resolvedRef = botRef
    let homeHost = resolvedRef.flatMap { app.pairedBotHomeHost(app.resolveBotHomeHost(for: $0, on: model.host.id)) }
    let bot = resolvedRef.flatMap { homeHost?.bot($0.botId) }
    let botName = bot?.name ?? resolvedRef?.botName ?? String(localized: "Bot")
    let workRequest = homeHost.flatMap {
      BotWorkApprovalRouting.findWorkRequest(
        in: $0.botRequests, workSessionId: model.id, requestId: resolvedRef?.requestId)
    }
    let executionLevel = BotWorkApprovalRouting.executionLevel(
      agentId: session.agentId, request: workRequest, config: model.config)
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .top, spacing: 8) {
        if let bot, let homeHost {
          BotAvatarView(
            avatar: bot.avatar, size: 22, status: bot.status, host: homeHost, botId: bot.id,
            fallbackName: bot.name, ground: Palette.card
          )
          .padding(.top, 1)
        } else {
          Image(icon: .bot).font(Typography.icon(16)).foregroundStyle(Palette.ink2)
            .padding(.top, 1)
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(
            retry != nil
              ? String(localized: "Watch-only · \(botName)", table: "Yuyu")
              : isRunning
                ? String(localized: "\(botName) is running this session · Watch-only")
                : String(localized: "\(botName) ran this session · Watch-only")
          )
          .font(Typography.scaled(13, .semibold, relativeTo: .footnote))
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
          if let retry {
            BotWorkReason(model: model, retry: retry)
              .font(Typography.scaled(13, .medium, relativeTo: .footnote))
              .foregroundStyle(Palette.dangerStrong)
              .lineLimit(2)
              .fixedSize(horizontal: false, vertical: true)
          } else {
            Text("Guide the Bot in chat or copy this session to take over.", tableName: "Yuyu")
              .font(Typography.scaled(11.5, relativeTo: .caption2))
              .foregroundStyle(Palette.ink3)
              .lineLimit(2)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        HStack(spacing: 6) {
          if let executionLevel {
            let isFull = executionLevel == .full
            Text(
              isRunning
                ? String(localized: "Runs at \(BotV2Labels.grantLevelShort(executionLevel))")
                : String(localized: "Ran at \(BotV2Labels.grantLevelShort(executionLevel))")
            )
            .font(Typography.scaled(10.5, .semibold, relativeTo: .caption2))
            .foregroundStyle(isFull ? Palette.dangerStrong : Palette.ink2)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(isFull ? Palette.dangerTint : Palette.subtle, in: Capsule())
            .fixedSize()
          }
          if isRunning {
            DotMatrix(phase: .chase, size: 11, tint: Palette.fox)
          }
        }
        .padding(.top, 1)
      }

      if let retry {
        BotWorkSwitchButton(model: model, retry: retry)
          .disabled(copying)
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) { actions(homeHost, botName: botName, horizontal: true) }
        VStack(spacing: 6) { actions(homeHost, botName: botName, horizontal: false) }
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .yuyuGlass(in: shape, fallback: .tray)
    .overlay(shape.strokeBorder(Palette.line, lineWidth: 0.5))
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
    .alert("Copy as your own session?", isPresented: $confirmCopy) {
      Button("Copy as mine") { copyAsMine() }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        isRunning
          ? "This stops \(botName)’s run here and copies the full conversation into a new session you control."
          : "This copies the full conversation into a new session you control in this project."
      )
    }
    .failureAlert($failure)
  }

  @ViewBuilder private func actions(_ homeHost: HostModel?, botName: String, horizontal: Bool) -> some View {
    if isRunning {
      Button {
        model.stop()
      } label: {
        Label("Stop", image: .stop)
          .fixedSize(horizontal: horizontal, vertical: false)
      }
      .buttonStyle(.asking(.secondary(.regular)))
      .disabled(!model.host.state.isConnected)
    }

    if let homeHost, let botId = botRef?.botId {
      Button {
        let title = session.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let quote =
          title.isEmpty
          ? String(localized: "About this session: ", table: "Yuyu")
          : String(localized: "About “\(title)”: ", table: "Yuyu")
        let chatId = resolveSourceChatId(botId: botId, on: homeHost)
        app.open(.botChat(BotChatRoute(hostId: homeHost.id, botId: botId, chatId: chatId, draftQuote: quote)))
      } label: {
        Label("Tell \(botName)", image: .chat).wrapsLargeText()
          .fixedSize(horizontal: horizontal, vertical: false)
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(.secondary(.regular, fill: true))
    }

    Button {
      confirmCopy = true
    } label: {
      if copying {
        DotMatrix(phase: .chase, size: 14, tint: Palette.ink2)
      } else {
        Label("Copy as mine", image: .copy).wrapsLargeText()
          .fixedSize(horizontal: horizontal, vertical: false)
      }
    }
    .buttonStyle(.quiet(.regular))
    .disabled(copying || model.retrying || !model.host.state.isConnected)
  }

  private func resolveSourceChatId(botId: String, on homeHost: HostModel) -> String {
    guard let bot = homeHost.bot(botId) else { return "main" }
    if let reqId = botRef?.requestId,
      let req = homeHost.botRequest(reqId),
      let sid = req.source.sessionId,
      let matched = bot.chat(forSessionId: sid), !matched.archived
    {
      return matched.id
    }
    return bot.defaultChat?.id ?? "main"
  }

  private func copyAsMine() {
    copying = true
    Task {
      defer { copying = false }
      do {
        let result = try await model.host.copyBotWorkAsMySession(model.id)
        let destHostId = result.hostId ?? model.host.id
        app.open(SessionRef(hostId: destHostId, sessionId: result.session.id), regular: splitCanDockColumns)
      } catch {
        failure = model.host.words(for: error)
      }
    }
  }
}
