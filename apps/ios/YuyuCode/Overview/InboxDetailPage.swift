import SwiftUI
import YuyuKit

/// Pushed message page for one Inbox sender, matching the approved design (`i-read`, `i-sent`,
/// `i-todo`, `i-fail`, `i-dark-read`): timestamp, headline, context, optional visual preview,
/// grouped attachments card (with Full session / Last run always last), sent replies with live
/// working indicator, Earlier messages, and a persistent bottom reply bar with suggested replies
/// and a Done button for hand-offs.
struct InboxDetailPage: View {
  let initialRoute: InboxDetailRoute
  /// True when displayed inside iPad Column 3 instead of pushed onto a navigation stack.
  var embedded = false

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.isSplitRoot) private var isSplitRoot
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @ScaledMetric(relativeTo: .body) private var contextBodySize: CGFloat = 17
  @State private var current: InboxDetailRoute
  @State private var loadingRoute: InboxDetailRoute?
  @State private var pendingSource: (owner: PairingAccount, store: KnownHostStore, host: HostModel)?
  @State private var isPageVisible = false
  @State private var readTracker = InboxDetailReadTracker()
  @State private var openedFile: InboxOpenedFile?
  @State private var viewingMedia: InboxOpenedMedia?

  private struct InboxOpenedFile: Identifiable {
    let host: HostModel
    let projectPath: String
    let target: FileTarget
    var id: String { "\(host.id)::\(projectPath)::\(target.id)" }
  }

  private struct InboxOpenedMedia: Identifiable {
    let id = UUID()
    let host: HostModel
    let target: MediaTarget
  }

  init(initialRoute: InboxDetailRoute, embedded: Bool = false) {
    self.initialRoute = initialRoute
    self.embedded = embedded
    _current = State(initialValue: initialRoute)
  }

  private var resolvedDetail: InboxDetail? {
    app.agentInbox.detail(for: current)
  }

  private var resolvedThread: InboxSenderThread? { resolvedDetail?.thread }

  private struct AutoReadTrigger: Equatable {
    let route: InboxDetailRoute
    let sender: ScopedInboxSender?
    let latestId: String?
    let unreadIds: [String]
    let isActive: Bool
    let isVisible: Bool
  }

  private var autoReadTrigger: AutoReadTrigger {
    let thread = resolvedThread
    return AutoReadTrigger(
      route: current,
      sender: thread?.scopedSender,
      latestId: thread?.latest.id,
      unreadIds: thread?.allItems.filter(\.unread).map(\.id) ?? [],
      isActive: scenePhase == .active,
      isVisible: isPageVisible
    )
  }

  var body: some View {
    Group {
      if let detail = resolvedDetail {
        senderPage(detail: detail).id(detail.draftKey)
      } else if loadingRoute == current || pendingDestination == current {
        ProgressView()
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        missingState
      }
    }
    .background(Palette.app.ignoresSafeArea())
    .yuyuProtectedSurface()
    .yuyuScrollEdgeSoftTop()
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.hidden, for: .tabBar)
    .onAppear {
      rememberPendingSource()
      isPageVisible = true
      syncAutoRead()
    }
    .onDisappear {
      isPageVisible = false
      syncAutoRead()
    }
    .onChange(of: initialRoute) { _, next in
      selectRoute(next)
    }
    .onChange(of: autoReadTrigger) { _, _ in
      syncAutoRead()
    }
    .onChange(of: pendingDestination, initial: true) { _, destination in
      resolvePending(destination)
    }
    .task(id: missingLoadKey) {
      guard let route = missingLoadKey, let host = missingHost else { return }
      loadingRoute = route
      defer { if loadingRoute == route { loadingRoute = nil } }
      guard await app.agentInbox.refreshForDetail(on: host) == .failed,
        !Task.isCancelled, current == route, pendingDestination == route, pendingSource?.host === host
      else { return }
      resolvePending(nil)
    }
    .sheet(item: $openedFile) { opened in
      NavigationStack {
        FilePreview(host: opened.host, projectPath: opened.projectPath, target: opened.target, change: nil)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Close", image: .close) { openedFile = nil }
            }
          }
      }
      .popHost()
    }
    .fullScreenCover(item: $viewingMedia) { media in
      MediaViewer(host: media.host, items: media.target.items, start: media.target.index)
    }
  }

  private func rememberPendingSource() {
    guard pendingSource == nil, case .pendingSummary(let id, _) = current,
      let host = app.pairedBotHomeHost(id)
    else { return }
    pendingSource = (app.account.pairingAccount, app.knownHosts, host)
  }

  private func resolvePending(_ destination: InboxDetailRoute?) {
    guard case .pendingSummary(let hostId, let notice) = current, destination != current,
      isPageVisible, app.paths[.home]?.last == .inboxDetail(current), let source = pendingSource,
      app.knownHosts === source.store, app.account.pairingAccount === source.owner, source.owner.isCurrent,
      app.pairedBotHomeHost(hostId) === source.host,
      NotificationsModel.shared.host(signedAs: notice.host) === source.host
    else { return }
    if let destination {
      app.replaceTop(.inboxDetail(destination))
    } else if let session = notice.sessionId {
      app.openExternalSession(
        hostId: hostId, sessionId: session, regular: app.usesSplitSelection, revealRequestId: notice.requestId)
    }
  }

  private var pendingDestination: InboxDetailRoute? {
    guard case .pendingSummary(let id, let notice) = current else { return nil }
    guard isPageVisible, let source = pendingSource else { return current }
    let destination = notice.inboxRoute(on: id, in: app.agentInbox.state)
    return destination == current && source.host.isOffline ? nil : destination
  }

  private var missingHost: HostModel? {
    switch current {
    case .pendingSummary(let id, _):
      isPageVisible && pendingDestination == current && app.pairedBotHomeHost(id) === pendingSource?.host
        ? pendingSource?.host : nil
    case .message(let id, _, _, _): app.pairedBotHomeHost(id)
    case .sender: nil
    }
  }

  /// Cold-launch notifications can precede the first inbox list or the host reconnecting.
  private var missingLoadKey: InboxDetailRoute? {
    resolvedThread == nil && missingHost?.state.isConnected == true ? current : nil
  }

  // MARK: - Lifecycle

  private func selectRoute(_ route: InboxDetailRoute) {
    if current != route {
      readTracker.reset()
      pendingSource = nil
      openedFile = nil
      viewingMedia = nil
    }
    current = route
    rememberPendingSource()
    syncAutoRead()
  }

  private func syncAutoRead() {
    let reads = readTracker.automaticReads(
      thread: resolvedThread, isPageVisible: isPageVisible, isAppForeground: scenePhase == .active)
    for read in reads {
      guard let host = app.host(read.hostId), !app.agentInbox.isSending(hostId: read.hostId, itemId: read.item.id)
      else { continue }
      app.agentInbox.markRead(host: host, item: read.item)
    }
  }

  // MARK: - Sender Message Page

  private func senderPage(detail: InboxDetail) -> some View {
    let thread = detail.thread
    let info = InboxSenderInfo.resolve(thread: thread, in: app)
    let item = thread.latest
    let route = detail.draftKey
    let draft = app.agentInbox[draft: route]
    let host = info.host
    let generation = host?.welcomeGeneration
    let sending = app.agentInbox.isSending(hostId: thread.hostId, itemId: item.id)
    let activeOption = draft.activeOption(for: item)
    let primary = AgentInboxApprovalSubmission.resolve(
      action: .primary, note: draft.reply, selectedOption: activeOption)
    let isSummary = item.autoArchiveSummary == true
    let replies =
      isSummary ? [item.replyText(for: item.done?.answer)].compactMap { $0 } : app.agentInbox.replies(for: thread)
    let errMsg = detail.error(in: app.agentInbox.errors)
    let others = detail.otherMessages
    let timestamp = host?.clock.local(item.createdAt) ?? item.createdAt
    let archiveState = app.agentInbox.archiveState(item, on: host)

    return ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          if let bot = info.bot, let botHost = info.botHost {
            HStack(spacing: 8) {
              BotAvatarView(
                avatar: bot.avatar,
                size: 24,
                host: botHost,
                botId: bot.id,
                fallbackName: bot.name,
                ground: Palette.app,
                showStatusDot: false,
                quiet: false
              )
              .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                  .strokeBorder(Palette.line, lineWidth: 0.5)
              )
              Text(verbatim: bot.name)
                .font(Typography.scaled(14, .semibold, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink)
            }
            .padding(.bottom, 8)
          }

          HStack(spacing: 10) {
            TimelineView(.periodic(from: .now, by: 30)) { context in
              Text(verbatim: InboxTimeFormat.messageTime(timestamp, now: context.date))
                .font(Typography.scaled(14, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink3)
                .monospacedDigit()
            }
            if archiveState != .active {
              HStack(spacing: 4) {
                Image(icon: .archive).font(Typography.icon(13.5))
                (archiveState == .session ? Text("Session archived") : Text("Archived"))
                  .font(Typography.scaled(13.5, relativeTo: .footnote))
              }
              .foregroundStyle(Palette.ink3)
            }
          }

          Text(verbatim: item.title)
            .font(Typography.scaled(27, .semibold, relativeTo: .title))
            .tracking(-0.6)
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 5)

          if let context = item.context, !context.isEmpty {
            MarkdownText(
              markdown: context,
              font: Typography.scaled(17, relativeTo: .body),
              tallAt: contextBodySize,
              projectPath: item.projectPath ?? info.summary?.projectPath
            )
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.artifactLinkHost, host)
            .environment(\.threadRefs, host?.threadRefs)
            .environment(\.openFileLink, fileLinkOpener(for: item, host: host, summary: info.summary))
            .padding(.top, 9)
          }

          if !isSummary, let options = item.options, !options.isEmpty {
            messageOptionsView(item: item, options: options, host: host, route: route)
              .disabled(archiveState != .active || sending)
              .padding(.top, 18)
          } else {
            firstVisualPreview(item: item, host: host)
          }

          attachmentsCard(thread: thread, info: info)
            .padding(.top, 18)

          if let notDone = item.notDone?.trimmingCharacters(in: .whitespacesAndNewlines), !notDone.isEmpty {
            (Text(verbatim: String(localized: "Inbox summary: Not done", defaultValue: "Not done"))
              .font(Typography.scaled(15.5, .semibold, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
              + Text(verbatim: "  ")
              + Text(verbatim: notDone)
              .font(Typography.scaled(15.5, relativeTo: .callout))
              .foregroundStyle(Palette.ink2))
              .lineSpacing(3)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 16)
          }

          if (isSummary || archiveState != .active), !draft.unsentText.isEmpty {
            Text(verbatim: draft.unsentText)
              .textSelection(.enabled)
              .padding(.top, 16)
          }

          if !replies.isEmpty {
            sentRepliesSection(replies: replies, thread: thread, info: info)
              .padding(.top, 18)
              .id(SenderPageAnchor.replies)
          }

          if let errMsg, !errMsg.isEmpty {
            Banner(tone: .bad, icon: .alert) {
              Text(verbatim: errMsg).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.top, 14)
            .id(SenderPageAnchor.error)
          }

          if !others.isEmpty {
            earlierSection(items: others, thread: thread, host: host)
              .padding(.top, 30)
          }
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 28)
        .frame(maxWidth: 640, alignment: .leading)
        .frame(maxWidth: .infinity)
      }
      .scrollDismissesKeyboard(.interactively)
      // The keyboard covers the page's end, where a sent reply or its refusal shows.
      .onChange(of: replies.count) { old, new in
        if new > old {
          withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(SenderPageAnchor.replies, anchor: .bottom) }
        }
      }
      .onChange(of: errMsg) { _, new in
        if new != nil {
          withAnimation(reduceMotion ? nil : .default) { proxy.scrollTo(SenderPageAnchor.error, anchor: .bottom) }
        }
      }
      .onChange(of: host?.state.isConnected) { _, connected in
        if connected == true { app.agentInbox.forgetError(for: "\(thread.hostId)/\(item.id)") }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if !isSummary && archiveState == .active {
          InboxReplyFooter(
            senderName: info.name,
            suggestions: replies.isEmpty ? (item.suggestions ?? []) : [],
            isHandOff: item.kind == .handOff,
            isHandOffOpen: item.kind == .handOff && item.status == .open && item.renderKind != .approval,
            showDoneCheck: item.kind == .handOff && item.status == .done && replies.isEmpty,
            showApprovalRow: item.renderKind == .approval && item.status == .open,
            sendsReply: primary.sendsReply,
            connected: host?.state.isConnected == true,
            busy: sending,
            draft: Binding(
              get: { app.agentInbox[draft: route] },
              set: { app.agentInbox[draft: route] = $0 }
            ),
            onSend: {
              submit(host: host, generation: generation, thread: thread, draft: draft)
            },
            onDone: {
              let submission = AgentInboxHandOffSubmission.resolve(item: item, selectedOption: activeOption)
              let label = submission.label == .done ? String(localized: "Done") : nil
              submit(
                host: host, generation: generation, thread: thread, draft: draft, answer: submission.answer,
                label: label)
            },
            onApprove: {
              submitApproval(host: host, generation: generation, thread: thread, draft: draft, submission: primary)
            },
            onDecline: {
              submitApproval(
                host: host, generation: generation, thread: thread, draft: draft,
                submission: .resolve(action: .decline, note: draft.reply))
            }
          )
          .id(route)
          .holdsAnswers(ofCards: [item.answerKey(hostId: thread.hostId)], asks: app.requests.asks)
        }
      }
      .yuyuNavigationTitle(
        Text(verbatim: info.name),
        subtitle: info.subtitle.isEmpty ? nil : Text(verbatim: info.subtitle),
        ground: Palette.app,
        subtitleTruncation: .tail
      )
      .toolbar {
        if !isSummary {
          ToolbarItem(placement: .topBarTrailing) {
            PopButton {
              moreMenu(detail: detail, host: host)
            } label: {
              Image(icon: .more)
                .frame(minWidth: 32, minHeight: 32)
            }
            .accessibilityLabel("More")
          }
        }
      }
    }
  }

  private enum SenderPageAnchor { case replies, error }

  // MARK: - More Menu

  private func perform(_ action: InboxItemAction, detail: InboxDetail, host: HostModel?) {
    let through = Date.now
    let item = detail.thread.latest
    guard let host, isPageVisible, host.id == detail.thread.hostId,
      let shown = resolvedDetail, shown.pinnedRoute == detail.pinnedRoute,
      shown.thread.latest.answerTarget == item.answerTarget,
      !app.agentInbox.isSending(hostId: host.id, itemId: item.id)
    else { return }
    // Pin before the optimistic write removes the message from its sender's visible list.
    current = detail.pinnedRoute
    if isSplitRoot, !embedded, initialRoute != current, app.paths[.home]?.last == .inboxDetail(initialRoute) {
      app.replaceTop(.inboxDetail(current))
    }
    Task { @MainActor in
      guard await app.agentInbox.updateSingleItem(action, host: host, item: item, through: through),
        isPageVisible, current == detail.pinnedRoute, resolvedDetail?.draftKey == detail.draftKey,
        action.shouldDismiss(draft: app.agentInbox[draft: detail.draftKey], inSplitView: embedded || isSplitRoot),
        app.paths[.home]?.last == .inboxDetail(initialRoute)
      else { return }
      dismiss()
    }
  }

  private func moreMenu(detail: InboxDetail, host: HostModel?) -> [PopItem] {
    let thread = detail.thread
    let item = thread.latest
    let archiveState = app.agentInbox.archiveState(item, on: host)
    let sending = app.agentInbox.isSending(hostId: thread.hostId, itemId: item.id)
    let disabled = host?.state.isConnected != true || sending
    var items: [PopItem] = [
      .row(String(localized: "Mark as unread"), icon: .mailOpen, disabled: disabled || archiveState == .message) {
        guard let host, host.state.isConnected, !app.agentInbox.isSending(hostId: host.id, itemId: item.id),
          resolvedDetail?.draftKey == detail.draftKey
        else { return }
        readTracker.didMarkUnread(sender: thread.scopedSender, latestItemId: item.id)
        app.agentInbox.markRead(host: host, item: item, unread: true)
        if !embedded && !isSplitRoot { dismiss() }
      }
    ]
    if item.autoArchiveSummary != true && archiveState.allowsItemActions {
      if item.status == .open {
        items.append(
          .row(String(localized: "Inbox action: Later", defaultValue: "Later"), icon: .clock, disabled: disabled) {
            perform(.later, detail: detail, host: host)
          })
        items.append(
          .row(String(localized: "Archive"), icon: .archive, disabled: disabled) {
            perform(.archive, detail: detail, host: host)
          })
      } else {
        items.append(
          .row(String(localized: "Reopen"), icon: .undo, disabled: disabled) {
            perform(.reopen, detail: detail, host: host)
          })
      }
    }
    if let thread = detail.source, thread.supportsSenderActions {
      items.append(
        .row(
          thread.isMuted ? String(localized: "Unmute this sender") : String(localized: "Mute this sender"),
          icon: thread.isMuted ? .bell : .bellOff
        ) {
          guard let host else { return }
          Task {
            _ = await app.agentInbox.setMuted(host: host, sender: thread.sender, muted: !thread.isMuted)
          }
        })
      items.append(.line)
      items.append(
        .row(String(localized: "Remove from Inbox"), icon: .trash, danger: true) {
          guard let host else { return }
          let sender = thread.sender
          let route = current
          Task {
            guard isPageVisible, current == route,
              let removal = await app.agentInbox.removeSender(host: host, thread: thread)
            else { return }
            if !embedded, isPageVisible, current == route { dismiss() }
            app.toast = Toast(
              message: String(localized: "Removed from Inbox"),
              action: String(localized: "Undo")
            ) {
              Task {
                await app.agentInbox.restoreSender(host: host, sender: sender, removal: removal)
              }
            }
          }
        })
    }
    return items
  }

  // MARK: - Attachments Card

  private struct AttachmentRow: Identifiable {
    let id: String
    let icon: ImageResource
    let iconColor: Color
    let title: String
    let subtitle: String
    let subtitleColor: Color
    let trailingIcon: ImageResource
    let action: (() -> Void)?
  }

  private func attachmentsCard(thread: InboxSenderThread, info: InboxSenderInfo) -> some View {
    let rows = buildAttachmentRows(thread: thread, info: info)
    return VStack(spacing: 0) {
      ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
        if index > 0 {
          Rectangle()
            .fill(Palette.line)
            .frame(height: 0.5)
            .padding(.leading, 49)
            .padding(.trailing, 16)
        }
        if let action = row.action {
          Button(action: action) {
            attachmentRowContent(row)
          }
          .buttonStyle(RowPressStyle())
        } else {
          attachmentRowContent(row)
        }
      }
    }
    .background(Palette.app, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .strokeBorder(Palette.lineStrong, lineWidth: 0.75)
    )
  }

  private func attachmentRowContent(_ row: AttachmentRow) -> some View {
    HStack(spacing: 13) {
      Image(icon: row.icon)
        .font(Typography.icon(20))
        .foregroundStyle(row.iconColor)
        .frame(width: 22)

      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: row.title)
          .font(Typography.scaled(16, .medium, relativeTo: .callout))
          .tracking(-0.2)
          .foregroundStyle(Palette.ink)
          .lineLimit(1)
        if !row.subtitle.isEmpty {
          Text(verbatim: row.subtitle)
            .font(Typography.scaled(14, relativeTo: .subheadline))
            .foregroundStyle(row.subtitleColor)
            .lineLimit(1)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if row.action != nil {
        Image(icon: row.trailingIcon)
          .font(Typography.icon(15))
          .foregroundStyle(Palette.ink3)
      }
    }
    .padding(.horizontal, 16)
    .frame(minHeight: 62)
    .contentShape(Rectangle())
  }

  private func buildAttachmentRows(thread: InboxSenderThread, info: InboxSenderInfo) -> [AttachmentRow] {
    let item = thread.latest
    let host = info.host
    let resolved = InboxAttachmentResolver.resolve(
      item: item,
      summary: info.summary,
      hasSessionTarget: host != nil
    )
    var rows: [AttachmentRow] = []

    for entry in resolved {
      switch entry {
      case .pullRequest(let pr):
        let subtitle: String =
          if pr.isMerged {
            String(localized: "Merged")
          } else if !pr.repo.isEmpty {
            pr.repo
          } else {
            prFallbackState(pr.state)
          }
        rows.append(
          AttachmentRow(
            id: "pr:\(pr.key)",
            icon: .pr,
            iconColor: prColor(pr.state),
            title: String(localized: "Pull request #\(pr.number)"),
            subtitle: subtitle,
            subtitleColor: Palette.ink2,
            trailingIcon: .external,
            action: InboxAttachmentResolver.safeExternalURL(pr.url).map { url in { openURL(url) } }
          )
        )
      case .link(let id, let title, let subtitle, let rawURL):
        rows.append(
          AttachmentRow(
            id: id,
            icon: .globe,
            iconColor: Palette.ink2,
            title: title,
            subtitle: subtitle ?? "",
            subtitleColor: Palette.ink2,
            trailingIcon: .external,
            action: linkAction(rawURL, host: host)
          )
        )
      case .artifact(let artifact):
        guard let host else { continue }
        let meta = [artifact.kind?.capitalized, artifact.version.map { "v\($0)" }]
          .compactMap { $0 }
          .joined(separator: ", ")
        rows.append(
          AttachmentRow(
            id: "artifact:\(artifact.id)",
            icon: .note,
            iconColor: Palette.ink2,
            title: artifact.title,
            subtitle: meta.isEmpty ? String(localized: "Artifact") : meta,
            subtitleColor: Palette.ink2,
            trailingIcon: .external,
            action: { app.open(.artifact(hostId: host.id, id: artifact.id, sheet: nil)) }
          )
        )
      case .fact(let idx, let label, let value, let mono, let opensSession):
        let isFailureFact = item.kind == .failed && idx == (item.facts?.count ?? 0) - 1 && !mono
        let icon: ImageResource =
          if item.autoArchiveSummary == true {
            .note
          } else if label.localizedCaseInsensitiveContains("asked")
            || label.localizedCaseInsensitiveContains("run")
          {
            .repeat
          } else {
            .info
          }
        rows.append(
          AttachmentRow(
            id: "fact:\(idx):\(label)",
            icon: icon,
            iconColor: Palette.ink2,
            title: label,
            subtitle: value,
            subtitleColor: isFailureFact ? Palette.danger : Palette.ink2,
            trailingIcon: opensSession ? .external : .chevronRight,
            action: opensSession
              ? host.map { host in
                { openFullSession(host: host, thread: thread, info: info) }
              }
              : nil
          )
        )
      }
    }

    // Last row is ALWAYS Full session (or Last run for routines)
    let isRoutine = thread.sender.kind == .routine
    let sessionTitle = isRoutine ? String(localized: "Last run") : String(localized: "Full session")
    let (sessionSubtitle, isBad) = fullSessionSubtitle(thread: thread, info: info)
    rows.append(
      AttachmentRow(
        id: "session:\(item.sessionId)",
        icon: .chat,
        iconColor: Palette.ink2,
        title: sessionTitle,
        subtitle: sessionSubtitle,
        subtitleColor: isBad ? Palette.danger : Palette.ink2,
        trailingIcon: .external,
        action: host.map { host in
          { openFullSession(host: host, thread: thread, info: info) }
        }
      )
    )
    return rows
  }

  private func linkAction(_ raw: String, host: HostModel?) -> (() -> Void)? {
    if let url = URL(string: raw), let artifact = ArtifactLink(url) {
      return { app.openArtifact(artifact, on: host) }
    }
    return InboxAttachmentResolver.safeExternalURL(raw).map { url in { openURL(url) } }
  }

  private func prColor(_ state: String?) -> Color {
    switch state?.lowercased() {
    case "merged": Palette.ghMerged
    case "closed": Palette.ghClosed
    case "draft": Palette.ghDraft
    default: Palette.ghOpen
    }
  }

  private func prFallbackState(_ state: String?) -> String {
    switch state?.lowercased() {
    case "merged": String(localized: "Merged")
    case "closed": String(localized: "Closed")
    case "draft": String(localized: "Draft")
    default: String(localized: "Open")
    }
  }

  private func fullSessionSubtitle(thread: InboxSenderThread, info: InboxSenderInfo) -> (String, Bool) {
    let item = thread.latest
    let isRoutine = thread.sender.kind == .routine
    let isFailed = item.kind == .failed

    if let finished = item.finished {
      let dur = InboxTimeFormat.duration(finished.durationMs)
      if isRoutine {
        let time = InboxTimeFormat.listTime(info.host?.clock.local(item.createdAt) ?? item.createdAt)
        if isFailed {
          return (String(localized: "\(time), stopped after \(dur)"), true)
        }
        return (String(localized: "\(time), \(dur)"), false)
      }
      var parts: [String] = []
      if finished.steps > 0 {
        parts.append(
          finished.steps == 1 ? String(localized: "1 step") : String(localized: "\(finished.steps) steps")
        )
      }
      if finished.durationMs > 0 {
        parts.append(dur)
      }
      if !parts.isEmpty {
        return (parts.joined(separator: ", "), isFailed)
      }
    }

    if let task = info.task, !task.steps.isEmpty {
      let done = task.steps.count { $0.state == .done }
      return (String(localized: "\(done) of \(task.steps.count) steps"), isFailed)
    }
    if let plan = info.summary?.plan, plan.total > 0 {
      return (String(localized: "\(plan.done) of \(plan.total) steps"), isFailed)
    }
    if isRoutine {
      let time = InboxTimeFormat.listTime(info.host?.clock.local(item.createdAt) ?? item.createdAt)
      return (isFailed ? String(localized: "\(time), failed") : time, isFailed)
    }
    return (String(localized: "Open session"), isFailed)
  }

  private func fileLinkOpener(
    for item: AgentInboxItem, host: HostModel?, summary: SessionSummary?
  ) -> OpenFileLinkAction? {
    let roots = LocalFileLink.inboxRoots(itemProjectPath: item.projectPath, summary: summary)
    guard let host, !roots.isEmpty else { return nil }
    return OpenFileLinkAction { url in
      let currentRoots = LocalFileLink.inboxRoots(
        itemProjectPath: item.projectPath, summary: host.summary(item.sessionId))
      return openFileLink(
        url, host: host, roots: currentRoots.isEmpty ? roots : currentRoots, sessionId: item.sessionId)
    }
  }

  private func openFileLink(_ url: URL, host: HostModel, roots: [String], sessionId: String) -> Bool {
    guard let rawTarget = LocalFileLink.unwrap(url),
      let resolved = LocalFileLink.classify(rawTarget, roots: roots)
    else { return false }
    switch resolved.action {
    case .media(let path, _):
      if let root = resolved.matchedRoot ?? roots.first,
        let mediaItem = MediaItem(path: path, projectPath: root, sessionId: sessionId)
      {
        viewingMedia = InboxOpenedMedia(host: host, target: MediaTarget(items: [mediaItem], index: 0))
      } else {
        app.toast = Toast(message: String(localized: "Can't open this file link."), action: String(localized: "OK")) {}
      }
    case .projectFile(let relativePath, let line):
      guard let root = resolved.matchedRoot ?? roots.first else {
        app.toast = Toast(message: String(localized: "Can't open this file link."), action: String(localized: "OK")) {}
        return true
      }
      openedFile = InboxOpenedFile(host: host, projectPath: root, target: FileTarget(path: relativePath, line: line))
    case .audio:
      app.toast = Toast(message: String(localized: "Can't open this file link."), action: String(localized: "OK")) {}
    case .unreadable(_, let reason):
      let message: String =
        switch reason {
        case .outsideProject: String(localized: "This file is outside the project.")
        case .traversal, .invalid: String(localized: "Can't open this file link.")
        }
      app.toast = Toast(message: message, action: String(localized: "OK")) {}
    }
    return true
  }

  private func openFullSession(host: HostModel, thread: InboxSenderThread, info: InboxSenderInfo) {
    let item = thread.latest
    guard app.pairedBotHomeHost(host.id) === host else { return }
    if case .message = current {
      if let route = app.botChatRoute(for: info.summary ?? host.summary(item.sessionId), on: host) {
        app.open(.botChat(route))
      } else {
        app.open(SessionRef(hostId: host.id, sessionId: item.sessionId), regular: splitCanDockColumns)
      }
      return
    }
    if item.autoArchiveSummary == true {
      app.openSessionOrBotChat(item.sessionId, on: host, summary: info.summary, regular: splitCanDockColumns)
    } else if let task = info.task {
      app.open(TaskRef(hostId: host.id, taskId: task.id))
    } else if thread.sender.kind == .routine, let routine = info.routine,
      let run = routine.activeRun ?? routine.lastRun
    {
      app.open(.routineRun(RoutineRunRef(host: host, routine: routine, run: run, sessionId: item.sessionId)))
    } else if thread.sender.kind == .bot {
      switch app.inboxBotTarget(for: thread) {
      case .bot(let hostId, let botId):
        if let chat = app.botChatRoute(for: info.summary ?? host.summary(item.sessionId), on: host) {
          app.open(.botChat(chat))
        } else {
          app.open(BotRef(hostId: hostId, botId: botId))
        }
      case .session(let hostId, let sessionId):
        if let targetHost = app.host(hostId) {
          app.openSessionOrBotChat(
            sessionId, on: targetHost,
            summary: targetHost.id == host.id ? info.summary : nil,
            regular: splitCanDockColumns)
        } else {
          app.open(SessionRef(hostId: hostId, sessionId: sessionId), regular: splitCanDockColumns)
        }
      }
    } else {
      app.openSessionOrBotChat(item.sessionId, on: host, summary: info.summary, regular: splitCanDockColumns)
    }
  }

  // MARK: - Visual Preview & Options

  @ViewBuilder
  private func firstVisualPreview(item: AgentInboxItem, host: HostModel?) -> some View {
    if let host, let firstArtifact = item.artifacts?.first {
      // Only show when a visual preview thumbnail is meaningful; otherwise artifacts appear cleanly in the rows card.
      if let previewKind = firstArtifact.kind?.lowercased(),
        ["page", "canvas", "image", "slides", "diagram"].contains(previewKind)
      {
        InboxArtifactPreviewBox(host: host, artifactId: firstArtifact.id)
          .padding(.top, 18)
      }
    }
  }

  @ViewBuilder
  private func messageOptionsView(
    item: AgentInboxItem, options: [AgentInboxOption], host: HostModel?, route: InboxDetailRoute
  ) -> some View {
    let isDone = item.status == .done
    let doneOptionId: String? = {
      if case .reply(let opt, _)? = item.done?.answer { return opt }
      return nil
    }()
    let activeId =
      isDone ? (doneOptionId ?? item.recommendedOption?.id) : app.agentInbox[draft: route].activeOption(for: item)?.id
    let useGrid =
      (item.renderKind == .pick || item.kind == .defaultChosen || item.hasVisualPreviews)
      && options.count <= 3
      && !options.contains { !($0.pros ?? []).isEmpty || !($0.cons ?? []).isEmpty }

    if useGrid {
      let columns = Array(repeating: GridItem(.flexible(), spacing: 10), count: max(2, min(3, options.count)))
      LazyVGrid(columns: columns, spacing: 10) {
        ForEach(options) { option in
          let isOn = option.id == activeId
          Button {
            guard !isDone else { return }
            withAnimation(.snappy(duration: 0.16)) { app.agentInbox[draft: route].selectedOptionId = option.id }
          } label: {
            VStack(alignment: .leading, spacing: 0) {
              ZStack(alignment: .topTrailing) {
                InboxOptionPreviewView(option: option, sessionId: item.sessionId, host: host)
                  .frame(height: 86)
                  .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                if isOn {
                  Image(icon: .check)
                    .font(Typography.icon(12, .bold))
                    .foregroundStyle(Palette.onFill)
                    .frame(width: 22, height: 22)
                    .background(Palette.control, in: Circle())
                    .padding(6)
                }
              }
              Text(verbatim: option.title)
                .font(Typography.scaled(14, .semibold, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
                .padding(.top, 8)
              if let summary = option.summary, !summary.isEmpty {
                Text(verbatim: summary)
                  .font(Typography.scaled(12.5, relativeTo: .caption))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(2)
              }
              if option.recommended == true {
                Text("Recommended")
                  .font(Typography.scaled(11, .medium, relativeTo: .caption2))
                  .foregroundStyle(Palette.primaryInk)
                  .padding(.horizontal, 5)
                  .frame(height: 19)
                  .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                  .padding(.top, 6)
              }
            }
            .padding(8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(isOn ? Palette.control : Palette.line, lineWidth: isOn ? 2 : 0.5)
            )
          }
          .buttonStyle(.plain)
          .disabled(isDone)
        }
      }
    } else {
      VStack(spacing: 8) {
        ForEach(Array(options.enumerated()), id: \.element.id) { idx, option in
          let isOn = option.id == activeId
          let pros = option.pros ?? []
          let cons = option.cons ?? []
          Button {
            guard !isDone else { return }
            withAnimation(.snappy(duration: 0.16)) { app.agentInbox[draft: route].selectedOptionId = option.id }
          } label: {
            HStack(alignment: .top, spacing: 10) {
              Text(verbatim: "\(idx + 1)")
                .font(Typography.scaled(13, .semibold, relativeTo: .caption))
                .foregroundStyle(isOn ? Palette.onFill : Palette.ink2)
                .frame(width: 24, height: 24)
                .background(isOn ? Palette.control : Palette.subtle, in: Circle())
                .padding(.top, 1)
              VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                  Text(verbatim: option.title)
                    .font(Typography.scaled(15.5, .medium, relativeTo: .subheadline))
                    .foregroundStyle(Palette.ink)
                  if option.recommended == true {
                    Text("Recommended")
                      .font(Typography.scaled(11.5, .medium, relativeTo: .caption2))
                      .foregroundStyle(Palette.primaryInk)
                      .padding(.horizontal, 6)
                      .frame(height: 19)
                      .background(Palette.primaryBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                  }
                }
                if let summary = option.summary, !summary.isEmpty {
                  Text(verbatim: summary)
                    .font(Typography.scaled(14, relativeTo: .footnote))
                    .foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                }
                if isOn && (!pros.isEmpty || !cons.isEmpty) {
                  VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(pros.enumerated()), id: \.offset) { _, pro in
                      HStack(alignment: .top, spacing: 5) {
                        Text(verbatim: "+").fontWeight(.semibold).foregroundStyle(Palette.success)
                        Text(verbatim: pro).foregroundStyle(Palette.ink2)
                      }
                      .font(Typography.scaled(13, relativeTo: .footnote))
                    }
                    ForEach(Array(cons.enumerated()), id: \.offset) { _, con in
                      HStack(alignment: .top, spacing: 5) {
                        Text(verbatim: "–").fontWeight(.semibold).foregroundStyle(Palette.danger)
                        Text(verbatim: con).foregroundStyle(Palette.ink2)
                      }
                      .font(Typography.scaled(13, relativeTo: .footnote))
                    }
                  }
                  .padding(.top, 4)
                }
              }
              Spacer(minLength: 0)
            }
            .padding(12)
            .background(
              isOn ? Palette.controlTint : Palette.card,
              in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(isOn ? Palette.control : Palette.line, lineWidth: isOn ? 1.5 : 0.5)
            )
          }
          .buttonStyle(.plain)
          .disabled(isDone)
        }
      }
    }
  }

  // MARK: - Sent Replies & Working Status

  private func sentRepliesSection(replies: [String], thread: InboxSenderThread, info: InboxSenderInfo) -> some View {
    let isWorking = info.summary?.working == true || info.task?.status == .running
    // Between sending a reply and its turn: no turn has ended since the reply left.
    let isAwaited: Bool = {
      guard thread.latest.autoArchiveSummary != true, let host = info.host, host.state.isConnected,
        let sentAt = app.agentInbox.lastReplySentAt(for: thread)
      else { return false }
      guard let endedAt = info.summary?.lastTurn?.endedAt else { return true }
      return host.clock.local(endedAt) < sentAt
    }()
    let liveActivity: String? = {
      if let title = info.summary?.activity?.shownText, !title.isEmpty {
        return title
      }
      if let step = info.summary?.plan?.current?.text.trimmingCharacters(in: .whitespacesAndNewlines), !step.isEmpty {
        return step
      }
      return nil
    }()
    let workingLabel = liveActivity ?? String(localized: "Working")

    return VStack(alignment: .trailing, spacing: 8) {
      ForEach(Array(replies.enumerated()), id: \.offset) { _, reply in
        Text(verbatim: reply)
          .font(Typography.scaled(16, relativeTo: .body))
          .foregroundStyle(Palette.ink)
          .padding(.horizontal, 16)
          .padding(.vertical, 9)
          .background(Palette.messageUserBg, in: RoundedRectangle(cornerRadius: 21, style: .continuous))
          .frame(maxWidth: 290, alignment: .trailing)
      }

      if isWorking || isAwaited {
        HStack(spacing: 9) {
          Text(verbatim: workingLabel)
            .font(Typography.scaled(15, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink2)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Palette.subtle, in: Capsule())
          Spacer(minLength: 0)
        }
        .padding(.top, 4)
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  // MARK: - Earlier Messages

  private func earlierSection(items: [AgentInboxItem], thread: InboxSenderThread, host: HostModel?) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Earlier")
        .font(Typography.scaled(14, .medium, relativeTo: .subheadline))
        .foregroundStyle(Palette.ink3)
        .padding(.bottom, 6)
        .accessibilityAddTraits(.isHeader)

      ForEach(items) { old in
        let oldTime = host?.clock.local(old.createdAt) ?? old.createdAt
        let oldReply = old.replyText(for: old.done?.answer)

        VStack(alignment: .leading, spacing: 0) {
          Rectangle()
            .fill(Palette.line)
            .frame(height: 0.5)

          Button {
            guard let host, app.pairedBotHomeHost(host.id) === host else { return }
            let route = thread.messageRoute(for: old)
            if embedded {
              selectRoute(route)
            } else {
              app.replaceTop(.inboxDetail(route))
            }
          } label: {
            HStack(alignment: .top, spacing: 12) {
              VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: old.title)
                  .font(Typography.scaled(16, relativeTo: .body))
                  .tracking(-0.2)
                  .foregroundStyle(Palette.ink)
                  .fixedSize(horizontal: false, vertical: true)
                if let oldReply {
                  Text("You: \(oldReply)")
                    .font(Typography.scaled(14, relativeTo: .subheadline))
                    .foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)

              Text(verbatim: InboxTimeFormat.earlierTime(oldTime))
                .font(Typography.scaled(14, relativeTo: .subheadline))
                .foregroundStyle(Palette.ink3)
                .monospacedDigit()
                .fixedSize()
            }
            .padding(.vertical, 11)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
    }
  }

  // MARK: - Actions

  private func submit(
    host: HostModel?, generation: Int?, thread: InboxSenderThread, draft: InboxReplyDraft,
    answer: AgentInboxAnswer? = nil, label: String? = nil
  ) {
    let item = thread.latest
    let route = InboxDetailRoute.message(hostId: thread.hostId, itemId: item.id)
    Task { @MainActor in
      guard let host, isPageVisible, scenePhase == .active, !app.lock.locked,
        app.pairedBotHomeHost(thread.hostId) === host, host.state.isConnected, host.welcomeGeneration == generation,
        let shown = resolvedThread, shown.hostId == thread.hostId, shown.latest.answerTarget == item.answerTarget,
        !app.agentInbox.isSending(hostId: host.id, itemId: item.id), app.agentInbox[draft: route] == draft
      else { return }
      if let answer {
        await app.agentInbox.answer(host: host, item: item, answer: answer, draft: draft, label: label)
      } else {
        await app.agentInbox.sendReply(host: host, thread: thread, draft: draft)
      }
    }
  }

  private func submitApproval(
    host: HostModel?, generation: Int?, thread: InboxSenderThread, draft: InboxReplyDraft,
    submission: AgentInboxApprovalSubmission
  ) {
    let label: String? =
      switch submission.label {
      case .approved: String(localized: "Approved")
      case .declined: String(localized: "Declined")
      case nil: nil
      }
    submit(host: host, generation: generation, thread: thread, draft: draft, answer: submission.answer, label: label)
  }

  private var missingState: some View {
    ContentUnavailableView {
      Label("Not found", image: .eyeOff)
    } description: {
      EmptyView()
    } actions: {
      // Older computers can omit the message from their list. Never substitute another message.
      if case .message(let hostId, _, let sessionId?, _) = current,
        !sessionId.isEmpty, let host = app.pairedBotHomeHost(hostId)
      {
        Button("Full session") {
          guard app.pairedBotHomeHost(hostId) === host else { return }
          app.openSessionOrBotChat(sessionId, on: host, regular: splitCanDockColumns)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

// MARK: - Visual Artifact Preview Box

/// Loads and displays a rounded 208pt preview when an Inbox message attaches a visual artifact.
private struct InboxArtifactPreviewBox: View {
  let host: HostModel
  let artifactId: String

  @State private var summary: ArtifactSummary?

  var body: some View {
    Group {
      if let summary {
        ArtifactThumbnail(host: host, artifact: summary)
          .frame(maxWidth: .infinity)
          .frame(height: 208)
          .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
              .strokeBorder(Palette.line, lineWidth: 0.5)
          )
      }
    }
    .task(id: "\(host.id):\(artifactId)") {
      guard host.state.isConnected else { return }
      if let list = try? await host.client.artifacts() {
        summary = list.first { $0.id == artifactId }
      }
    }
  }
}

// MARK: - Stable Bottom Reply Footer

/// Fixed bottom reply footer matching `i-read`, `i-sent`, `i-todo`, `i-fail`, and `i-dark-read`.
/// Keeps the `TextField` in a fixed structural position across redraws so tapping Reply keeps the
/// keyboard up and background state updates (such as `markRead` completing) never steal focus.
private struct InboxReplyFooter: View {
  let senderName: String
  let suggestions: [String]
  let isHandOff: Bool
  let isHandOffOpen: Bool
  let showDoneCheck: Bool
  let showApprovalRow: Bool
  let sendsReply: Bool
  let connected: Bool
  let busy: Bool
  @Binding var draft: InboxReplyDraft
  let onSend: () -> Void
  let onDone: () -> Void
  let onApprove: () -> Void
  let onDecline: () -> Void

  @FocusState private var isFocused: Bool

  private var canSend: Bool {
    sendsReply && connected && !busy
  }

  var body: some View {
    VStack(spacing: 0) {
      if !suggestions.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(suggestions.prefix(6), id: \.self) { chip in
              Button {
                draft.toggleSuggestion(chip)
              } label: {
                Text(verbatim: chip)
                  .font(Typography.scaled(16, .medium, relativeTo: .callout))
                  .tracking(-0.2)
                  .foregroundStyle(Palette.ink)
                  .padding(.horizontal, 17)
                  .frame(height: 44)
                  .background(Palette.messageUserBg, in: Capsule())
              }
              .buttonStyle(.plain)
              .disabled(!connected || busy)
            }
          }
          .padding(.horizontal, 16)
          .padding(.bottom, 10)
        }
      }

      if showApprovalRow {
        HStack(spacing: 8) {
          Button(action: onDecline) {
            HStack(spacing: 5) {
              Image(icon: .close).font(Typography.icon(15, .semibold)).foregroundStyle(Palette.dangerStrong)
              Text("Decline")
            }
            .font(Typography.scaled(16, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Palette.card, in: Capsule())
            .overlay(Capsule().strokeBorder(Palette.line, lineWidth: 0.75))
          }
          .buttonStyle(.plain)
          .disabled(!connected || busy)

          Button(action: onApprove) {
            HStack(spacing: 5) {
              Image(icon: .check).font(Typography.icon(15, .semibold))
              sendsReply ? Text("Send") : Text("Approve")
            }
            .font(Typography.scaled(16, .semibold, relativeTo: .callout))
            .foregroundStyle(Palette.primaryInk)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Palette.primaryBg, in: Capsule())
          }
          .buttonStyle(.plain)
          .disabled(!connected || busy)
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
      }

      HStack(spacing: 8) {
        HStack(spacing: 8) {
          Group {
            if let suggestion = draft.suggestion, !draft.text.isEmpty {
              Button {
                draft.toggleSuggestion(suggestion)
              } label: {
                HStack {
                  Text(verbatim: suggestion)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                  Image(icon: .close)
                }
              }
              .buttonStyle(.plain)
              .accessibilityHint("Cancel")
            } else {
              TextField("Reply", text: Binding(get: { draft.reply }, set: { draft.text = $0 }))
                .focused($isFocused)
                .submitLabel(.send)
                .onSubmit {
                  if canSend { onSend() }
                }
                .accessibilityLabel(Text("Reply to \(senderName)"))
            }
          }
          .font(Typography.scaled(17, relativeTo: .body))
          .tracking(-0.25)
          .foregroundStyle(Palette.ink)

          Button {
            if canSend {
              onSend()
            } else {
              isFocused = true
            }
          } label: {
            Image(icon: .send)
              .font(Typography.icon(18, .medium))
              .foregroundStyle(canSend ? Palette.primaryInk : Palette.faint)
              .frame(width: 36, height: 36)
              .background(canSend ? Palette.primaryBg : Palette.hover, in: Circle())
          }
          .buttonStyle(.plain)
          .disabled(busy)
          .accessibilityLabel("Send")
        }
        .padding(.leading, 18)
        .padding(.trailing, 6)
        .frame(height: 48)
        .yuyuGlass(in: Capsule(), interactive: true, fallback: .surface)

        if isHandOffOpen {
          Button(action: onDone) {
            HStack(spacing: 6) {
              Image(icon: .check)
                .font(Typography.icon(17, .semibold))
              Text("Done")
                .font(Typography.scaled(17, .semibold, relativeTo: .body))
                .tracking(-0.25)
            }
            .foregroundStyle(Palette.primaryInk)
            .padding(.leading, 16)
            .padding(.trailing, 20)
            .frame(height: 48)
            .background(Palette.primaryBg, in: Capsule())
          }
          .buttonStyle(.plain)
          .disabled(!connected || busy)
        } else if showDoneCheck {
          HStack(spacing: 6) {
            Image(icon: .check)
              .font(Typography.icon(17, .medium))
            Text("Done")
              .font(Typography.scaled(17, .medium, relativeTo: .body))
          }
          .foregroundStyle(Palette.ink2)
          .padding(.horizontal, 14)
          .frame(height: 48)
        }
      }
      .padding(.horizontal, 12)
      .padding(.bottom, 10)
    }
    .padding(.top, 16)
    .background {
      LinearGradient(
        stops: [
          .init(color: Palette.app.opacity(0), location: 0),
          .init(color: Palette.app.opacity(0.92), location: 0.32),
          .init(color: Palette.app, location: 1),
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .ignoresSafeArea(edges: .bottom)
      .allowsHitTesting(false)
    }
    .frame(maxWidth: 640)
    .frame(maxWidth: .infinity)
  }
}
