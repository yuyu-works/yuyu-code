import SwiftUI
import UIKit
import YuyuKit

/// A Bot on the computer it lives on; its route opens the Bot's main chat.
struct BotRef: Hashable, Codable {
  var hostId: String
  var botId: String
}

/// A Bot's chat. It opens on the main chat, and its other chats open in the same place from the
/// button at the bar's end. The Bot's picture, name and state sit over the thread and open About.
/// A chat without a message yet has the same header over a greeting and a few things to ask for.
struct BotChatView: View {
  let host: HostModel
  let botId: String
  var chatId: String = "main"
  var draftQuote: String? = nil
  var revealRequestId: String? = nil

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @Environment(\.tabletWorkbench) private var tabletWorkbench
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @AppStorage(TextSizeChoice.replyKey) private var replyTextSize = TextSizeChoice.followsInterface
  @AppStorage(ComposerPreferences.returnToSendKey) private var returnToSend = false

  @State private var currentChatId: String
  /// Tracks a chat ID that has already been observed with a live session so only remotely deleted
  /// populated chats passively fall back to `defaultChat`, never a newly started empty chat.
  @State private var seenPopulatedChatId: String?
  @State private var asks = PendingAsks()
  @State private var selectedWaitingId: String?
  @State private var messageInstead = false
  @State private var firstDraft = ""
  @State private var firstVoice = VoiceInputController(requiresDraft: true)
  /// Share IDs whose text has already been placed into `firstDraft`.
  @State private var firstAppliedShares: Set<UUID> = []
  /// The chat `firstDraft` and `firstAttachments` were written for, which they are kept under.
  @State private var firstDraftTarget: BotFirstMessageTarget?
  @State private var firstWriter: FirstDraftWriter?
  @State private var firstAttachments: DraftAttachments?
  @State private var firstPending: PendingSend?
  @State private var confirmingRetry = false
  @State private var retryNotice: (pending: PendingSend, words: String)?
  @State private var checkRound = 0
  @State private var expiredChecks: Set<String> = []
  /// The names of the attachments each chat's first message took, while it is on its way.
  @State private var outNames: [BotFirstMessageTarget: [String]] = [:]
  /// The same for a starter card, which leaves the draft alone.
  @State private var starterPending: PendingSend?
  @State private var firstChoosingPhotos = false
  @State private var firstTakingPhoto = false
  @State private var firstChoosingFiles = false
  @State private var firstSendState: BotFirstMessageState
  @State private var firstFocused = false
  /// The empty chat is the page in front of the user.
  @State private var emptyOnScreen = false
  @State private var firstCaret = 0
  @State private var firstMoveCaret: Int?
  @State private var firstSlashHighlighted = 0
  @State private var firstSlashPopover = SlashPopoverState()
  @State private var firstCompletedSlash: CompletedSlash?
  @State private var firstPreparedFor: String?
  @State private var choosingFirstModel = false
  @State private var firstKeyboard = KeyboardInsetObserver()
  @State private var pendingModel: SessionDraft.FirstStart?
  @State private var showPausedCalls = false
  @State private var chatsPage: BotChatsPage?
  @State private var chatActions = BotChatActions()
  @State private var header = BotHeaderState()
  /// The room an empty chat has between its header and the composer.
  @State private var emptyHeight: CGFloat = 0
  @State private var showQuickDispatch = false
  @State private var didApplyQuote = false
  @State private var didApplyReveal = false

  init(
    host: HostModel,
    botId: String,
    chatId: String = "main",
    draftQuote: String? = nil,
    revealRequestId: String? = nil
  ) {
    self.host = host
    self.botId = botId
    self.chatId = chatId
    self.draftQuote = draftQuote
    self.revealRequestId = revealRequestId
    _currentChatId = State(initialValue: chatId)
    let initialBot = host.bot(botId)
    let initialSeenPopulated = initialBot?.chat(id: chatId)?.sessionId?.isEmpty == false ? chatId : nil
    _seenPopulatedChatId = State(initialValue: initialSeenPopulated)
    let initialTarget = BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: chatId)
    let initialChatId =
      initialBot.map {
        BotChatResolution.resolve(
          bot: $0,
          hostId: host.id,
          requestedChatId: chatId,
          allowDefaultFallback: initialSeenPopulated == chatId,
          firstSendState: BotFirstMessageState(target: initialTarget)
        ).effectiveChatId
      } ?? chatId
    _firstSendState = State(
      initialValue: BotFirstMessageState(
        target: BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: initialChatId)
      )
    )
  }

  private var activeFirstAttachments: DraftAttachments? {
    firstAttachments?.host === host ? firstAttachments : nil
  }

  /// Long pastes above this threshold attach as a "Pasted text" file, matching ComposerArea.
  private static let pastedTextChars = 10_000

  private var removal: HostBot? {
    let target = BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: currentChatId)
    guard let item = BotChatChanges.shared.removing[target], item.host === host,
      item.bot.createdAt == host.bot(botId)?.createdAt
    else { return nil }
    return item
  }

  private var bot: BotView? { host.bot(botId) }

  private var chatResolution: BotChatResolution? {
    guard let bot = removal?.bot ?? bot else { return nil }
    return BotChatResolution.resolve(
      bot: bot,
      hostId: host.id,
      requestedChatId: currentChatId,
      allowDefaultFallback: seenPopulatedChatId == currentChatId,
      firstSendState: firstSendState
    )
  }

  private var chat: BotChat? {
    chatResolution?.chat
  }

  private var isDefaultChat: Bool {
    chatResolution?.isDefaultChat ?? false
  }

  private var currentFirstMessageTarget: BotFirstMessageTarget {
    BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: chatResolution?.effectiveChatId ?? currentChatId)
  }

  private var sendingFirst: Bool {
    firstSendState.isSending(for: currentFirstMessageTarget)
      || BotChatChanges.shared.sending[currentFirstMessageTarget] != nil
  }

  private var preparingFirst: Bool { sendingFirst || firstSendState.retry != nil }

  private var sendError: String? {
    if let retryNotice, retryNotice.pending == firstPending || retryNotice.pending == starterPending {
      return retryNotice.words
    }
    return firstSendState.sendError(for: currentFirstMessageTarget)
      ?? (firstPending?.unsure == true
        ? host.unsureWords : starterPending?.unsure == true ? host.unsureSentWords : nil)
  }

  private var resolvedSessionId: String? {
    chatResolution?.sessionId
  }

  private func displayTitle(for chat: BotChat, bot: BotView) -> String {
    BotDisplay.chatTitle(chat, bot: bot, on: host)
  }

  /// 收集当前 Bot 下全部已升级等待用户审批的工作项（审批必须经由 Home Host 上的 Bot 对话转发）。
  private var waitingWorkItems: [WaitingBotWork] {
    guard let bot else { return [] }
    var seen: Set<String> = []
    var out: [WaitingBotWork] = []

    // The assistant's chats ask for the jobs it handed out, which are then none of their own Bots'.
    for req in host.botRequests
    where req.isAwaitingApproval && (req.askingBot(in: host.bots)?.id ?? req.botId) == bot.id {
      let targetHost = req.targetHostId.flatMap { app.host($0) } ?? (req.targetHostId == nil ? host : nil)
      let target = BotWorkApprovalTarget.resolve(bot: bot, request: req)
      let key = target.entryId ?? req.sessionId ?? "req/\(req.id)"
      guard seen.insert(key).inserted else { continue }
      let summary = req.sessionId.flatMap { targetHost?.summary($0) }
      let chatSummary = target.chatSessionId.flatMap { host.summary($0) }
      out.append(
        WaitingBotWork(
          id: key,
          botId: bot.id,
          botName: bot.name,
          request: req,
          homeHost: host,
          approvalSessionId: target.chatSessionId,
          approvalEntryId: target.entryId,
          approvalChatId: target.chatId,
          targetHost: targetHost,
          sessionId: req.sessionId,
          summary: summary,
          title: req.title.isEmpty ? (summary?.shownTitle ?? bot.name) : req.title,
          projectName: req.projectName.isEmpty
            ? (summary.map { targetHost?.projectName($0.projectPath) ?? "" } ?? "")
            : req.projectName,
          hostName: req.targetHostName.isEmpty ? (targetHost?.displayName ?? host.displayName) : req.targetHostName,
          sourceKind: req.source.kind,
          sourceLabel: req.source.badgeLabel,
          updatedAt: max(req.updatedAt, max(summary?.updatedAt ?? 0, chatSummary?.updatedAt ?? 0))
        )
      )
    }

    return out.sorted { $0.updatedAt > $1.updatedAt }
  }

  /// 需由底部 `BotWorkApprovalDock` 跨对话承接的待审批项：
  /// 若某项正上报在当前已打开的 Bot 对话中，则交由 `SessionScreen` 原生 `RequestDock` 处理，避免双 Dock 冲突与回闪。
  /// Only the main chat gives its composer up for them: another chat was opened to write in, and the
  /// dot on the chats button says that something waits.
  private var dockWaitingWorkItems: [WaitingBotWork] {
    guard isDefaultChat else { return [] }
    return waitingWorkItems.filter { item in
      // Nothing asks for interrupted work in any chat, this one included.
      if item.interrupted { return true }
      guard let currentSid = resolvedSessionId, let approvalSid = item.approvalSessionId else { return true }
      return currentSid != approvalSid
    }
  }

  private var askSources: [AskSource] {
    dockWaitingWorkItems.compactMap { item in
      guard !item.interrupted, let approvalSessionId = item.approvalSessionId else { return nil }
      let chatUpdated = item.homeHost.summary(approvalSessionId)?.updatedAt ?? 0
      return AskSource(
        host: item.homeHost,
        sessionId: approvalSessionId,
        changedAt: max(item.updatedAt, chatUpdated)
      )
    }
  }

  private var shouldShowApprovalDock: Bool {
    !dockWaitingWorkItems.isEmpty && !messageInstead
  }

  private var chatPage: some View {
    Group {
      if let bot {
        let headerCtx = makeHeaderContext(bot: bot)
        Group {
          if let sessionId = resolvedSessionId {
            let session = host.session(sessionId)
            SessionScreen(
              model: session,
              botHeader: headerCtx,
              botApprovalDock: shouldShowApprovalDock ? AnyView(approvalDock) : nil
            )
            .task(id: sessionId) { moveDraftIntoSessionIfEmpty(sessionId) }
            .id("\(host.id)/\(sessionId)")
            .onAppear {
              applyQuoteIfNeeded(sessionId: sessionId)
              applyRevealIfNeeded(sessionId: sessionId)
            }
            .onScrollGeometryChange(for: Bool.self) { scroll in
              // A thread that fits stays at its top, however far a finger pulls it.
              let topInset = scroll.contentInsets.top
              let bottomInset = scroll.contentInsets.bottom
              let contentHeight = scroll.contentSize.height
              let containerHeight = scroll.containerSize.height
              let offsetY = scroll.contentOffset.y
              guard topInset.isFinite, bottomInset.isFinite, contentHeight.isFinite, containerHeight.isFinite,
                offsetY.isFinite
              else {
                return false
              }
              let insets = topInset + bottomInset
              let room = contentHeight + insets - containerHeight
              return min(offsetY + topInset, room) < 24
            } action: { _, atTop in
              header.setAtTop(atTop)
            }
          } else {
            emptyChatView(bot).disabled(removal != nil)
          }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
          VStack(spacing: 0) {
            BotChatHeader(bot: bot, host: host, line: headline(bot), state: header, open: headerCtx.onOpenAbout)
              .zIndex(1)
            if bot.paused, host.state.isConnected { pausedBar(bot).underBotHeader() }
            let queued = queuedOfflineSharesForBot
            if !queued.isEmpty {
              OfflineBotSharesBanner(
                shares: queued,
                host: host,
                onRetry: { app.retryOfflineBotShare($0) },
                onCancel: { app.cancelOfflineBotShare($0) }
              )
              .padding(.horizontal, 14)
              .padding(.vertical, 8)
              .background(Palette.app)
            }
          }
          .onGeometryChange(for: CGFloat.self) {
            GeometrySafety.nonNegativeFinite($0.size.height)
          } action: { height in
            if abs(height - header.insetHeight) > 0.5 || (height == 0 && header.insetHeight != 0) {
              header.insetHeight = height
            }
          }
        }
        .environment(\.botHeader, header)
        .onChange(of: resolvedSessionId) { header.startOver() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
          header.setTyping(true)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
          header.setTyping(false)
        }
      } else {
        ContentUnavailableView(
          "Bot not found",
          image: .bot,
          description: Text("This Bot was removed or its computer is not available.")
        )
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.app)
      }
    }
  }

  private var chatDialogs: some View {
    chatPage
      .coversVoiceInput(
        showPausedCalls || chatsPage != nil || showQuickDispatch || choosingFirstModel || chatActions.prompting
          || firstChoosingPhotos || firstTakingPhoto || firstChoosingFiles
      )
      .drawer(isPresented: $showPausedCalls) {
        if let bot { BotPausedCallsDrawer(bot: bot) }
      }
      .overlay(alignment: .topTrailing) {
        // Under the chats button, where these hang as cards beside a split layout.
        Color.clear.frame(width: 44, height: 1)
          .padding(.trailing, 12)
          .drawer(item: $chatsPage) { page in
            BotChatsDrawer(
              host: host, botId: botId, page: page, current: shownChatId,
              start: { if let bot { startNewChat(bot) } }
            ) { pickChat($0) }
          }
      }
      .drawer(isPresented: $showQuickDispatch) {
        if let bot { BotJobDrawer(host: host, bot: bot) }
      }
      .modifier(BotChatAlerts(actions: chatActions))
  }

  private var chatInbox: some View {
    chatDialogs
      .task(id: asks.key(askSources)) {
        await asks.refresh(askSources)
      }
      .onAppear {
        if firstDraftTarget == nil || firstWriter?.isCurrent != true {
          restoreFirstDraft(for: currentFirstMessageTarget)
        } else {
          applyEmptyBotShares()
        }
        if let draftQuote, !didApplyQuote, resolvedSessionId == nil {
          firstDraft = firstDraft.isEmpty ? draftQuote : "\(draftQuote)\n\n\(firstDraft)"
          let endOffset = (draftQuote as NSString).length
          firstCaret = endOffset
          firstMoveCaret = endOffset
          didApplyQuote = true
          firstFocused = true
        }
      }
      .onChange(of: app.sharedInboxRevision) { _, _ in
        if firstWriter?.isCurrent == false, app.lock.canProcessShares, app.host(host.id) === host {
          restoreFirstDraft(for: currentFirstMessageTarget)
        } else {
          applyEmptyBotShares()
        }
      }
      .onChange(of: app.lock.canProcessShares) { _, ready in
        if ready { resumeFirstDraft() }
      }
      .onChange(of: app.account.account?.profile.id) { _, _ in
        chatsPage = nil
        chatActions = BotChatActions()
        if app.lock.canProcessShares { restoreFirstDraft(for: currentFirstMessageTarget) }
      }
      .onChange(of: app.interruptedVoiceRevision) {
        guard let target = firstDraftTarget, target == currentFirstMessageTarget,
          app.draftStore.reopenVoice(.session(target.draftKey, on: target.hostId), for: app.account.signedInId.value)
            != nil
        else { return }
        restoreFirstDraft(for: target)
      }
      .onChange(of: host.botsLoadedLive) { _, ready in
        if ready { resumeFirstDraft() }
      }
      .onChange(of: ObjectIdentifier(host)) { _, _ in
        chatsPage = nil
        chatActions = BotChatActions()
        switchToChat(chatId)
      }
  }

  private var currentChatPage: some View {
    chatInbox
      .trackBotChatFindLifecycle(host: host, sessionId: resolvedSessionId)
      .onChange(of: resolvedSessionId, initial: true) { _, sid in
        if sid == nil, firstDraftTarget == nil {
          restoreFirstDraft(for: currentFirstMessageTarget)
        }
        if let sid, !sid.isEmpty {
          if bot?.chat(id: currentChatId)?.sessionId?.isEmpty == false {
            seenPopulatedChatId = currentChatId
          }
          applyRevealIfNeeded(sessionId: sid)
          moveDraftIntoSessionIfEmpty(sid)
        }
      }
      .trackBotVisibility(host: host, botId: botId, chatSessionId: resolvedSessionId)
      .modifier(
        ShowsBotChat(chat: ShownBotChat(hostId: host.id, botId: botId, sessionId: resolvedSessionId))
      )
      .onChange(of: dockWaitingWorkItems.map(\.id)) { old, new in
        if new.contains(where: { !old.contains($0) }) || new.isEmpty {
          messageInstead = false
        }
      }
      .onChange(of: host.state.isConnected) { _, isConnected in
        if !isConnected { choosingFirstModel = false }
      }
      .onChange(of: shouldShowApprovalDock) { _, shown in
        if shown { choosingFirstModel = false }
      }
      .onChange(of: botId) {
        chatsPage = nil
        chatActions = BotChatActions()
        switchToChat(chatId)
      }
      .onChange(of: app.botChatGone) { _, gone in
        guard let gone, gone.chat.hostId == host.id, gone.chat.botId == botId,
          gone.chat.chatId == chat?.id || gone.chat.chatId == currentChatId
        else { return }
        if firstDraftTarget == gone.chat, bot?.chat(id: gone.chat.chatId) == nil { firstDraftTarget = nil }
        switchToChat(gone.next)
      }
      .onChange(of: app.botChatAsked) { _, asked in
        guard let asked, asked.chat.hostId == host.id, asked.chat.botId == botId,
          asked.chat.chatId != currentChatId, asked.chat.chatId != chatResolution?.effectiveChatId
        else { return }
        switchToChat(asked.chat.chatId)
      }
      .onChange(of: chatId) { previous, next in
        // A route following the default can change while the other column is showing a
        // different chat. Explicit picks arrive independently through botChatAsked.
        if app.paths[.home]?.last == .bot(BotRef(hostId: host.id, botId: botId)),
          currentChatId != previous || removal != nil
        {
          return
        }
        if currentChatId != next { switchToChat(next) }
      }
      .onChange(of: currentFirstMessageTarget) { _, next in
        guard next == currentFirstMessageTarget else { return }
        firstSendState.syncTarget(to: next)
        moveFirstDraft(to: next)
      }
  }

  var body: some View {
    currentChatPage
      .modifier(FirstDraftKeeper(text: firstDraft, attachments: activeFirstAttachments, keep: keepFirstDraft))
      .alert(
        Text("The last message may not have arrived. Send it again?", tableName: "Yuyu"),
        isPresented: $confirmingRetry, presenting: firstSendState.retry
      ) { check in
        Button(role: .cancel) {
          firstSendState.cancelRetry(check)
        } label: {
          Text("Cancel")
        }
        Button {
          sendChecked(check, confirmed: true)
        } label: {
          Text("Send again", tableName: "Yuyu")
        }
      }
      .task(id: FirstSendCheck(pending: firstPending, connected: host.state.isConnected, round: checkRound)) {
        await checkFirstSend()
      }
      .task(id: FirstSendCheck(pending: starterPending, connected: host.state.isConnected, round: checkRound)) {
        guard let pending = starterPending, pending.unsure else { return }
        let arrived = await pending.confirm(
          with: host.client, isCurrent: { starterPending?.requestId == pending.requestId })
        guard !Task.isCancelled, pending == starterPending else { return }
        if arrived { firstArrived(pending, starter: true) } else { expiredChecks.insert(pending.requestId) }
      }
      .attachmentPickers(
        activeFirstAttachments, photos: $firstChoosingPhotos, camera: $firstTakingPhoto, files: $firstChoosingFiles
      )
      .onChange(of: firstChoosingPhotos) { wasOpen, open in
        if wasOpen && !open { firstKeyboard.scheduleReconcileAfterModalDismiss() }
      }
      .onChange(of: firstTakingPhoto) { wasOpen, open in
        if wasOpen && !open { firstKeyboard.scheduleReconcileAfterModalDismiss() }
      }
      .onChange(of: firstChoosingFiles) { wasOpen, open in
        if wasOpen && !open { firstKeyboard.scheduleReconcileAfterModalDismiss() }
      }
  }

  private func keepFirstDraft() {
    guard let target = firstDraftTarget, let writer = firstWriter, writer.target == target,
      writer.isCurrent, let attachments = activeFirstAttachments
    else { return }
    let empty = firstDraft.isEmpty && attachments.isEmpty && attachments.surfaces.isEmpty
    if empty { firstAppliedShares = [] }
    writer.save(
      SessionDraft(
        text: firstDraft, items: attachments.saved.items, surfaces: attachments.saved.surfaces,
        appliedShares: firstAppliedShares.isEmpty ? nil : Array(firstAppliedShares),
        sharedFiles: attachments.sharedFiles, firstStart: empty ? nil : pendingModel))
  }

  /// What is written for an empty chat now, by the fingerprint a send of it has.
  private var firstMessage: String {
    PendingSend.message(
      text: firstDraft,
      attachments: (firstAttachments?.items ?? []).map { $0.record?.id ?? $0.id.uuidString },
      surfaces: (firstAttachments?.surfaces ?? []).map(\.token))
  }

  /// Reconcile only the original request. An identical message typed after it is a separate edit.
  private func checkFirstSend() async {
    guard let pending = firstPending, pending.unsure, let writer = firstWriter,
      writer.isCurrent, writer.target == currentFirstMessageTarget, pending.scope == writer.target.botId,
      !sendingFirst
    else { return }
    func current() -> Bool {
      firstWriter === writer && writer.isCurrent && writer.target == currentFirstMessageTarget
        && firstPending == pending && !sendingFirst
    }
    let arrived = await pending.confirm(with: host.client, isCurrent: current)
    guard !Task.isCancelled, current() else { return }
    if arrived { firstArrived(pending, starter: false) } else { expiredChecks.insert(pending.requestId) }
  }

  private func firstArrived(_ pending: PendingSend, starter: Bool) {
    if let check = firstSendState.retry, check.pending == pending {
      firstSendState.cancelRetry(check)
      confirmingRetry = false
    }
    expiredChecks.remove(pending.requestId)
    if starter {
      if pending == starterPending { starterPending = nil }
      return
    }
    guard pending == firstPending, let writer = firstWriter, writer.isCurrent,
      writer.target == currentFirstMessageTarget, !sendingFirst
    else { return }
    keepFirstDraft()
    let original = writer.draft.firstMessage
    let untouched = (writer.showingFirst || original == nil) && firstMessage == pending.message
    guard let saved = app.draftStore.finishFirstSend(pending, for: writer.target) else { return }
    writer.update(saved)
    firstPending = saved.pending
    if untouched {
      firstDraft = ""
      firstAppliedShares = []
      firstCaret = 0
      firstMoveCaret = nil
      firstAttachments?.sent()
    } else if let original {
      let taken = DraftAttachments.Taken(saved: original.items, surfaces: original.surfaces, host: host)
      activeFirstAttachments?.finishShares(taken.uploadedShares)
    }
    if let sid = resolvedSessionId { moveDraftIntoSessionIfEmpty(sid) }
  }

  /// Puts what was written for an empty chat and not sent back in its box.
  private func restoreFirstDraft(for target: BotFirstMessageTarget) {
    confirmingRetry = false
    if let check = firstSendState.retry { firstSendState.cancelRetry(check) }
    // A fallback, a changed host or an account reload can also replace the writer.
    firstVoice.leavePage()
    let saved = app.draftStore.draft(target.draftKey, on: target.hostId, opening: true)
    let attachments = DraftAttachments(host: host, kept: true)
    firstWriter?.active = false
    let writer = FirstDraftWriter(target: target, attachments: attachments, initial: saved, app: app, host: host)
    let editor = writer.editor
    attachments.restore(editor)
    attachments.namesOut = outNames[target] ?? []
    firstDraftTarget = target
    firstDraft = editor.text
    pendingModel = editor.firstStart
    firstAppliedShares = Set(editor.appliedShares ?? [])
    firstAttachments = attachments
    firstPending = BotChatChanges.shared.sending[target]?.awaitingReply == saved?.pending ? nil : saved?.pending
    starterPending = nil
    firstCaret = (firstDraft as NSString).length
    firstMoveCaret = saved == nil ? nil : firstCaret
    firstWriter = writer
    applyEmptyBotShares()
    if let sid = resolvedSessionId { moveDraftIntoSessionIfEmpty(sid) }
  }

  /// SharedInbox checks the identity, live list and destination before offering any drafts.
  private func applyEmptyBotShares() {
    guard app.lock.canProcessShares, host.botsLoadedLive, resolvedSessionId == nil,
      let target = firstDraftTarget, target == currentFirstMessageTarget,
      target.hostId == host.id, target.botId == botId, target.chatId == bot?.defaultChat?.id,
      let writer = firstWriter, writer.target == target, writer.isCurrent,
      outNames[target] == nil, !sendingFirst, firstPending == nil, removal == nil,
      !host.removingEmptyMainChats.contains(botId),
      let attachments = activeFirstAttachments, let store = attachments.shareStore
    else { return }
    let entries = app.draftSharesForEmptyBot(host: host, botId: botId, chatId: target.chatId)
    var placed: [PendingShare] = []
    for entry in entries {
      guard entry.share.effectiveAction == .draft,
        case .bot(let computer, let destination, _) = entry.share.destination,
        computer == target.hostId, destination == target.botId
      else { continue }
      let plan = PendingSharePlanner.plan(
        entry: entry, appliedShareIds: firstAppliedShares,
        uploadedShareKeys: attachments.uploadedShareKeys, attachedShareKeys: attachments.shareKeys,
        existingAttachmentCount: attachments.items.count)
      if plan.addText {
        firstAppliedShares.insert(entry.id)
        firstDraft = firstDraft.isEmpty ? entry.share.text : firstDraft + "\n\n" + entry.share.text
        firstCaret = (firstDraft as NSString).length
        firstMoveCaret = firstCaret
      }
      if plan.addText || plan.markTextAlreadyPlaced { placed.append(entry.share) }
      attachments.addShared((plan.filesToAttach + plan.overflowFiles).map { SharedFile(entry, $0) })
    }
    guard !placed.isEmpty else { return }
    keepFirstDraft()
    Task { [weak writer, weak attachments, placed] in
      guard let writer, let attachments, await writer.persist(attachments),
        firstWriter === writer, firstDraftTarget == target, resolvedSessionId == nil
      else { return }
      let current = app.draftSharesForEmptyBot(host: host, botId: botId, chatId: target.chatId)
      for share in placed where writer.draft.appliedShares?.contains(share.id) == true {
        if current.contains(where: { $0.share == share }) { store.markTextPlaced(share.id) }
      }
    }
  }

  /// A change of chat never carries the previous target's draft along with it.
  private func moveFirstDraft(to target: BotFirstMessageTarget) {
    guard firstDraftTarget != target else { return }
    restoreFirstDraft(for: target)
  }

  private func resumeFirstDraft() {
    if let sid = resolvedSessionId {
      moveDraftIntoSessionIfEmpty(sid)
    } else {
      applyEmptyBotShares()
    }
  }

  /// Only the same chat can adopt an unsent first draft. A missing literal "main" may
  /// belong to a closed slot, so never use it as a fallback for an unrelated default.
  private func moveDraftIntoSessionIfEmpty(_ sid: String) {
    if resolvedSessionId == sid { firstVoice.leavePage() }
    guard !sid.isEmpty, let writer = firstWriter, let attachments = activeFirstAttachments,
      !writer.draft.isEmpty
    else { return }
    let model = host.session(sid)
    let store = app.draftStore
    let draft = writer.draft
    let target = writer.target
    let connection = host.welcomeGeneration
    func canMove() -> Bool {
      guard host.welcomeGeneration == connection, writer.isCurrent, firstWriter === writer, writer.draft == draft,
        target == firstDraftTarget, target == currentFirstMessageTarget,
        !sendingFirst, firstPending == nil, outNames[target] == nil,
        app.lock.canProcessShares, host.botsLoadedLive, !host.removingEmptyMainChats.contains(botId),
        removal == nil, !Task.isCancelled, model.host === host, resolvedSessionId == sid,
        host.bot(botId)?.chat(id: target.chatId)?.sessionId == sid,
        attachments === activeFirstAttachments, attachments.isReady,
        draft.pending == nil, draft.held.isEmpty, draft.text == firstDraft,
        draft.items == attachments.saved.items, draft.surfaces == attachments.saved.surfaces
      else { return false }
      return model.canAdoptFirstDraft && store.canReceiveDraft(sid, on: host.id)
    }
    guard canMove() else { return }
    Task {
      guard await store.flushAndWait(), canMove(), store.draft(target.draftKey, on: host.id) == draft,
        model.adoptFirstDraft(from: target, store: store)
      else { return }
      writer.active = false
      firstDraftTarget = nil
      firstWriter = nil
      firstAttachments = nil
      firstDraft = ""
      firstAppliedShares = []
      await model.attachments.confirmRestored()
    }
  }

  private func resolvedTarget(for nextChatId: String, allowDefaultFallback: Bool) -> BotFirstMessageTarget {
    let fallbackTarget = BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: nextChatId)
    let resolvedChatId =
      bot.map {
        BotChatResolution.resolve(
          bot: $0,
          hostId: host.id,
          requestedChatId: nextChatId,
          allowDefaultFallback: allowDefaultFallback,
          firstSendState: BotFirstMessageState(target: fallbackTarget)
        ).effectiveChatId
      } ?? nextChatId
    return BotFirstMessageTarget(hostId: host.id, botId: botId, chatId: resolvedChatId)
  }

  private func pickChat(_ chatId: String) {
    tabletWorkbench?.chatSelection.picked()
    switchToChat(chatId)
  }

  private func switchToChat(_ nextChatId: String) {
    firstVoice.leavePage()
    currentChatId = nextChatId
    let nextSeenPopulated = bot?.chat(id: nextChatId)?.sessionId?.isEmpty == false ? nextChatId : nil
    seenPopulatedChatId = nextSeenPopulated
    let target = resolvedTarget(for: nextChatId, allowDefaultFallback: nextSeenPopulated == nextChatId)
    firstSendState.switchTarget(to: target)
    restoreFirstDraft(for: target)
    firstFocused = false
    firstSlashHighlighted = 0
    firstSlashPopover = SlashPopoverState()
    firstCompletedSlash = nil
    firstKeyboard.reconcileNow()
  }

  private var creatingChat: Bool {
    let key = BotNewChatTarget(hostId: host.id, botId: botId)
    return firstSendState.isCreatingChat(for: key) || BotChatChanges.shared.creating.contains(key)
  }

  private func startNewChat(_ bot: BotView) {
    let context = BotChatContext(HostBot(host: host, bot: bot))
    let target = BotNewChatTarget(hostId: host.id, botId: bot.id)
    guard context.live != nil, !creatingChat, let token = firstSendState.beginNewChat(for: target) else { return }
    Task {
      do {
        let id = try await context.newChat(in: app)
        guard firstSendState.completeNewChat(token), let id, context.live != nil else { return }
        if id != shownChatId { switchToChat(id) }
      } catch {
        guard firstSendState.failNewChat(token) else { return }
        host.actionError = host.words(for: error)
      }
    }
  }

  private func headline(_ bot: BotView) -> BotStateLine {
    guard host.state.isConnected else {
      return BotDisplay.stateLine(for: bot, on: host, computers: app.hosts.count)
    }
    if isDefaultChat {
      let state = BotDisplay.stateLine(for: bot, on: host, computers: app.hosts.count)
      let summaryTitle = chat?.sessionId.flatMap { host.summary($0)?.title }
      guard let renamed = chat?.resolvedTitle(summaryTitle: summaryTitle, isDefault: true) else {
        return state
      }
      let text = state.text.isEmpty ? renamed : "\(renamed) · \(state.text)"
      return BotStateLine(text: text, working: state.working, warm: state.warm)
    }
    return BotStateLine(text: chat.map { displayTitle(for: $0, bot: bot) } ?? String(localized: "New chat"))
  }

  /// The chats that are not this one and have something the user has not seen or must answer.
  private func hasNewElsewhere(_ bot: BotView) -> Bool {
    let shown = shownChatId
    return bot.allChats.contains { other in
      guard !other.archived, other.id != shown, let id = other.sessionId else { return false }
      let attention = host.summary(id)?.attention
      return attention == .unread || attention == .permission
    }
  }

  private func openSettings(_ bot: BotView, _ page: BotSettingsRoute.Tab) {
    app.open(.botSettings(BotSettingsRoute(hostId: host.id, botId: bot.id, tab: page)))
  }

  private func openAbout(_ bot: BotView) {
    // Beside the chat only where the list keeps its place too; else over the chat, beside the list.
    if let tabletWorkbench, tabletWorkbench.canDock, !tabletWorkbench.slides {
      tabletWorkbench.toggle()
    } else {
      app.open(.botAbout(BotRef(hostId: host.id, botId: bot.id), chatSessionId: resolvedSessionId))
    }
  }

  private func makeHeaderContext(bot: BotView) -> BotChatHeaderContext {
    BotChatHeaderContext(
      bot: bot,
      host: host,
      head: header,
      chatId: shownChatId,
      hasNewElsewhere: hasNewElsewhere(bot),
      creatingChat: creatingChat, newChat: { startNewChat(bot) },
      chats: { chatItems(bot, list: $0) },
      onOpenAbout: { openAbout(bot) },
      onQuickDispatch: { showQuickDispatch = true },
      onOpenProjects: { openSettings(bot, .projects) },
      onOpenEntries: { openSettings(bot, .channels) }
    )
  }

  // MARK: - Chats

  private func chatItems(_ bot: BotView, list: BotChatList) -> [PopItem] {
    BotChatsMenu.items(
      bot, list: list, on: host, current: shownChatId, pick: { pickChat($0) }, new: { startNewChat(bot) },
      show: { chatsPage = $0 }, this: thisChatItems(bot), creating: creatingChat)
  }

  private func findInChatSessionId(_ bot: BotView) -> String? {
    BotChatFindTarget.sessionId(
      bot: bot,
      hostId: host.id,
      requestedChatId: currentChatId,
      allowDefaultFallback: seenPopulatedChatId == currentChatId,
      firstSendState: firstSendState
    )
  }

  private var shownChatId: String { chatResolution?.effectiveChatId ?? currentChatId }

  /// What can be done with the chat on screen.
  private func thisChatItems(_ bot: BotView) -> [PopItem] {
    var items: [PopItem] = []
    if let sessionId = findInChatSessionId(bot) {
      items.append(
        .row(String(localized: "Find in session"), icon: .search) {
          withAnimation(.easeOut(duration: 0.18)) {
            host.session(sessionId).finding = true
          }
        })
    }
    if let sessionId = resolvedSessionId {
      let model = host.session(sessionId)
      if model.offersBotSideChat {
        items.append(.row(String(localized: "Side chat"), icon: .sideChat) { model.sideChatOpen = true })
      }
      items.append(
        .row(String(localized: "Copy session ID"), icon: .copy) {
          app.copySessionID(host.summary(sessionId)?.copyableID ?? sessionId)
        })
    }
    if let chat {
      let target = BotChatTarget(item: HostBot(host: host, bot: bot), chat: chat, sessionId: resolvedSessionId)
      items += chatActions.items(for: target, in: app)
    }
    return items
  }

  private func applyQuoteIfNeeded(sessionId: String) {
    guard let draftQuote, !draftQuote.isEmpty, !didApplyQuote else { return }
    didApplyQuote = true
    let model = host.session(sessionId)
    if model.draft.isEmpty {
      model.draft = draftQuote
    } else if !model.draft.contains(draftQuote) {
      model.draft = draftQuote + "\n" + model.draft
    }
    model.focusComposer = true
  }

  private func applyRevealIfNeeded(sessionId: String) {
    guard let revealRequestId, !revealRequestId.isEmpty, !didApplyReveal else { return }
    didApplyReveal = true
    host.session(sessionId).revealDeliverable(requestId: revealRequestId)
  }

  private var queuedOfflineSharesForBot: [PendingShare] {
    guard app.lock.canProcessShares, host.supportsPersonalAgent, app.host(host.id) === host else { return [] }
    return app.pendingOfflineBotShares.filter { share in
      guard share.effectiveAction == .sendNow else { return false }
      if let owner = share.accountId, !owner.isEmpty, owner != app.account.signedInId.value { return false }
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == host.id && destBotId == botId
    }
  }

  /// Under the header while the Bot is paused: what it turned away, and Resume.
  private func pausedBar(_ bot: BotView) -> some View {
    let calls = bot.pausedCalls?.count ?? 0
    return HStack(spacing: 12) {
      if calls > 0 {
        Button {
          showPausedCalls = true
        } label: {
          HStack(spacing: 2) {
            Text("\(calls) calls turned away")
            Image(icon: .chevronRight).font(Typography.icon(12))
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      } else {
        Text("Takes no new work")
      }
      Button {
        host.setBotPaused(bot.id, paused: false)
      } label: {
        Label("Resume", image: .play).labelStyle(.titleAndIcon)
      }
      .buttonStyle(.secondary(.small))
    }
    .font(Typography.scaled(13.5, relativeTo: .footnote))
    .foregroundStyle(Palette.ink3)
    .padding(.bottom, 10)
    .frame(maxWidth: .infinity)
    .background(Palette.app)
  }

  @ViewBuilder private var approvalDock: some View {
    BotWorkApprovalDock(
      items: dockWaitingWorkItems,
      selectedId: $selectedWaitingId,
      asks: asks,
      onOpenApprovalChat: { item in
        app.open(.botChat(BotChatRoute(hostId: item.homeHost.id, botId: item.botId, chatId: item.approvalChatId)))
      },
      onOpenSession: { targetHost, sessionId in
        app.open(SessionRef(hostId: targetHost.id, sessionId: sessionId), regular: splitCanDockColumns)
      },
      onReplyInstead: {
        withAnimation(.easeOut(duration: 0.2)) { messageInstead = true }
      }
    )
    .padding(.horizontal, 8)
    .padding(.bottom, 6)
  }

  // MARK: - 空白新对话 / 首次主对话空态

  private func emptyChatView(_ bot: BotView) -> some View {
    let headerCtx = makeHeaderContext(bot: bot)
    let isPersonal = host.isPersonalBot(bot.id)
    let routableHelpers =
      isPersonal
      ? PersonalAgentHelpers.reassignCandidates(
        from: HomeBotOrder.bots(on: host), originatingBotId: bot.id, includePaused: false
      )
      .filter { PersonalAgentHelpers.effectiveAcceptAutoRoute(for: $0) }
      : []
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if isDefaultChat {
          let _ = dynamicTypeSize
          Group {
            if isPersonal {
              VStack(alignment: .leading, spacing: 8) {
                PersonalAgentBadgePill()
                Text(
                  "Drop anything here — chats, screenshots, or files. I’ll hand it to the right Bot or do it myself.",
                  tableName: "Yuyu"
                )
                .font(Font(ReplyType.font(sizeChoice: replyTextSize)))
                .foregroundStyle(Palette.prose)
                .lineSpacing(5)
              }
            } else {
              Text(
                "Hi, I’m \(bot.name). I split work into jobs, hand each to a session, and report back here. What should I take care of first?"
              )
              .font(Font(ReplyType.font(sizeChoice: replyTextSize)))
              .foregroundStyle(Palette.prose)
              .lineSpacing(5)
            }
          }
          .padding(.horizontal, 20)
          .padding(.top, 6)
          if isPersonal, !routableHelpers.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Text("Can hand off to", tableName: "Yuyu")
                .font(Typography.scaled(11.5, .medium, relativeTo: .caption2))
                .foregroundStyle(Palette.ink3)
                .padding(.horizontal, 20)
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                  ForEach(routableHelpers.prefix(6)) { helper in
                    HStack(spacing: 5) {
                      BotAvatarView(
                        avatar: helper.avatar,
                        size: 18,
                        host: host,
                        botId: helper.id,
                        fallbackName: helper.name,
                        ground: Palette.subtle,
                        showStatusDot: false
                      )
                      Text(verbatim: helper.name)
                        .font(Typography.scaled(12, .medium, relativeTo: .caption))
                        .foregroundStyle(Palette.ink2)
                        .lineLimit(1)
                    }
                    .padding(.leading, 4)
                    .padding(.trailing, 9)
                    .padding(.vertical, 4)
                    .background(Palette.subtle, in: Capsule())
                  }
                }
                .padding(.horizontal, 20)
              }
            }
            .padding(.top, 12)
          }
        } else {
          Text("Shares \(bot.name)’s memory and access, from a clean page.")
            .font(Typography.scaled(14.5, relativeTo: .subheadline))
            .foregroundStyle(Palette.ink3)
            .multilineTextAlignment(.center)
            .lineSpacing(2)
            .padding(.horizontal, 40)
            .frame(maxWidth: .infinity)
            .padding(.top, 6)
        }
        Spacer(minLength: 24)
        starters(bot)
      }
      .frame(maxWidth: 680)
      .frame(minHeight: emptyHeight, alignment: .top)
      .frame(maxWidth: .infinity)
    }
    .scrollBounceBehavior(.basedOnSize)
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: { next in
      if GeometrySafety.valueChangedMeaningfully(from: emptyHeight, to: next) { emptyHeight = next }
    }
    // 底部使用自管键盘垫高底栏，采用滚动即收起键盘并在拖拽开始时兜底释放焦点。
    .scrollDismissesKeyboard(.immediately)
    .onScrollPhaseChange { oldPhase, phase in
      if oldPhase != .interacting && phase == .interacting {
        firstKeyboard.dismissKeyboard()
      }
      if phase == .idle { firstKeyboard.reconcileIfNeeded() }
    }
    .background { Palette.app.ignoresSafeArea() }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      KeyboardSafeBottomBar(observer: firstKeyboard) {
        Group {
          if shouldShowApprovalDock {
            approvalDock
              .transition(.move(edge: .bottom).combined(with: .opacity))
          } else {
            firstComposerStack(bot, header: headerCtx)
          }
        }
        .frame(maxWidth: .infinity)
        // The dock holds its own answers as it moves from one job to the next, and reads them out.
        .holdsAnswers(
          shouldShowApprovalDock ? "work" : nil,
          place: AnswersPlace(
            page: "\(host.id)/\(botId)/\(currentChatId)", onScreen: emptyOnScreen, live: host.state.isConnected,
            writing: firstFocused, keyboard: firstKeyboard),
          answeredHere: { _ in false }, says: { nil })
      }
      .frame(maxWidth: .infinity)
    }
    .onAppear { emptyOnScreen = true }
    .onDisappear { emptyOnScreen = false }
    .ownKeyboardRoom()
    .background { KeyboardInsetAnchor(observer: firstKeyboard).ignoresSafeArea() }
    .navigationBarTitleDisplayMode(.inline)
    .toolbarVisibility(.hidden, for: .tabBar)
    .toolbar {
      ToolbarItem(placement: .principal) {
        BotNavTitleView(context: headerCtx)
      }
      ToolbarItem(placement: .topBarTrailing) {
        BotNavTrailingActions(context: headerCtx)
      }
    }
    .task(id: host.id) {
      await HostPlugins.of(host).follow()
    }
    .task(id: firstPreparedKey(for: bot)) {
      await followFirstPrepared(for: bot)
    }
  }

  /// Things to ask for, on cards over the composer, while the chat is empty.
  private func starters(_ bot: BotView) -> some View {
    VStack(spacing: 8) {
      if host.isPersonalBot(bot.id) {
        starter(.chat, String(localized: "Summarize a chat or screenshot", table: "Yuyu"), for: bot)
        starter(.doc, String(localized: "Turn notes into a polished document", table: "Yuyu"), for: bot)
        starter(.chart, String(localized: "Organize a table or report", table: "Yuyu"), for: bot)
      } else if isDefaultChat {
        starter(.pr, String(localized: "Go through the open pull requests"), for: bot)
        starter(.flask, String(localized: "Find out why CI is red"), for: bot)
        if let project = BotDisplay.firstPlace(of: bot, on: host, app: app) {
          starter(.folder, String(localized: "Get to know \(project)"), for: bot)
        }
      } else {
        StarterCard(icon: .taskDaily, text: String(localized: "See what’s on its plate")) {
          app.open(.botPanel(BotPanelRoute(hostId: host.id, botId: bot.id, tab: .tasks)))
        }
        starter(.calendar, String(localized: "Summarize this week’s changes"), for: bot)
      }
    }
    .padding(.horizontal, 16)
    .padding(.bottom, 12)
  }

  private func starter(_ icon: ImageResource, _ text: String, for bot: BotView) -> some View {
    StarterCard(icon: icon, text: text) { sendFirstMessage(bot: bot, text: text, includeAttachments: false) }
      .disabled(preparingFirst || !host.botsLoadedLive)
  }

  private func firstPreparedKey(for bot: BotView) -> String {
    "\(host.id)\n\(firstAgentId(for: bot))\n"
  }

  private func firstPreparedSession(for bot: BotView) -> SessionSummary? {
    let key = firstPreparedKey(for: bot)
    let agent = firstAgentId(for: bot)
    guard firstPreparedFor == key, let held = host.prepared, held.agentId == agent else { return nil }
    return held
  }

  private func followFirstPrepared(for bot: BotView) async {
    let agent = firstAgentId(for: bot)
    guard !agent.isEmpty else { return }
    let key = firstPreparedKey(for: bot)
    host.claimPrepared(key)
    defer { host.releasePrepared(key) }
    let updates = host.updates()
    if host.state.isConnected {
      await openFirstPrepared(agent: agent, key: key)
    }
    for await update in updates {
      if case .connected = update {
        await openFirstPrepared(agent: agent, key: key)
      }
    }
  }

  private func openFirstPrepared(agent: String, key: String) async {
    let opening = Task {
      try? await host.client.prepareSession(agentId: agent, projectPath: nil)
    }
    guard let summary = await opening.value else { return }
    guard let currentBot = bot, resolvedSessionId == nil,
      key == firstPreparedKey(for: currentBot), !Task.isCancelled
    else {
      if !host.preparedClaimedByOthers(key) { try? await host.client.discardSession(summary.id) }
      return
    }
    host.hold(prepared: summary, for: key)
    firstPreparedFor = key
  }

  private func firstAgentCommands(for bot: BotView) -> [SlashCommand] {
    let agent = firstAgentId(for: bot)
    if let preparedCommands = firstPreparedSession(for: bot)?.prepared?.commands, !preparedCommands.isEmpty {
      return preparedCommands
    }
    for existing in bot.allChats {
      guard let sid = existing.sessionId,
        let session = host.loadedThread(sid)?.session,
        session.agentId == agent,
        !session.commands.isEmpty
      else { continue }
      return session.commands
    }
    return []
  }

  private func firstCommands(for bot: BotView) -> [SlashCommand] {
    SlashQuery.botEmptyCommands(
      agentCommands: firstAgentCommands(for: bot),
      kettuCommands: HostPlugins.of(host).commands
    )
  }

  private func firstActiveSlash(commands: [SlashCommand]) -> SlashQuery? {
    guard host.state.isConnected, firstFocused, !commands.isEmpty else { return nil }
    return SlashQuery.nextPopoverState(
      from: firstSlashPopover,
      text: firstDraft,
      caret: firstCaret,
      commands: commands,
      completed: firstCompletedSlash
    ).slash
  }

  private func syncFirstSlashPopover(text: String, caret: Int, commands: [SlashCommand]) {
    let raw = SlashQuery.at(text, caret: caret)
    if !SlashQuery.keepsCompleted(text, completed: firstCompletedSlash, raw: raw) {
      firstCompletedSlash = nil
    }
    firstSlashPopover =
      SlashQuery.nextPopoverState(
        from: firstSlashPopover,
        text: text,
        caret: caret,
        commands: commands,
        completed: firstCompletedSlash
      ).state
  }

  private func pickFirstSlashCommand(_ command: SlashCommand, replacing slash: SlashQuery?) {
    let insertedStart: Int
    let next: (text: String, caret: Int)
    if let slash {
      insertedStart = slash.start
      next = slash.replaced(in: firstDraft, with: command.name)
    } else {
      let inserted = SlashQuery.insertCommand(command.name, in: firstDraft, at: firstCaret)
      insertedStart = max(0, inserted.caret - (command.name as NSString).length - 2)
      next = inserted
    }
    firstCompletedSlash = CompletedSlash(start: insertedStart, name: command.name)
    firstSlashPopover = SlashPopoverState(text: next.text, caret: next.caret, activeStart: nil)
    firstSlashHighlighted = 0
    firstDraft = next.text
    firstCaret = next.caret
    firstMoveCaret = next.caret
    firstFocused = true
  }

  private func startFirstCommand() {
    let (text, at) = SlashQuery.insert(in: firstDraft, at: firstCaret)
    firstCompletedSlash = nil
    firstSlashHighlighted = 0
    firstSlashPopover = SlashPopoverState(
      text: text,
      caret: at,
      activeStart: SlashQuery.at(text, caret: at)?.start
    )
    firstDraft = text
    firstCaret = at
    firstMoveCaret = at
    firstFocused = true
  }

  private func firstComposerStack(_ bot: BotView, header: BotChatHeaderContext) -> some View {
    let commands = firstCommands(for: bot)
    let activeSlash = firstActiveSlash(commands: commands)
    let matches = activeSlash.map { SlashQuery.matching(commands, query: $0.query) } ?? []
    return VStack(spacing: 0) {
      if let activeSlash, !matches.isEmpty {
        SlashMenu(
          commands: matches,
          query: activeSlash.query,
          highlighted: min(firstSlashHighlighted, matches.count - 1),
          agentId: firstAgentId(for: bot)
        ) { command in
          pickFirstSlashCommand(command, replacing: activeSlash)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
      }
      if host.state.isConnected && !host.botsLoadedLive {
        BotPermissionSyncNotice(host: host)
      } else if let sendError {
        Text(verbatim: sendError)
          .font(Typography.facts)
          .foregroundStyle(Palette.danger)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 18)
          .padding(.bottom, 6)
      }
      firstMessageComposer(
        bot,
        header: header,
        commands: commands,
        activeSlash: activeSlash,
        slashMatches: matches
      )
      .zIndex(1)
    }
    .keyboardAway(while: choosingFirstModel, focused: $firstFocused)
  }

  private func insertFirstPastedText(_ pasted: String) {
    let draft = firstDraft as NSString
    let at = min(max(0, firstCaret), draft.length)
    let next = draft.replacingCharacters(in: NSRange(location: at, length: 0), with: pasted)
    let nextCaret = at + (pasted as NSString).length
    firstDraft = next
    firstCaret = nextCaret
    firstMoveCaret = nextCaret
  }

  private func handleFirstComposerKey(_ key: UIKeyboardHIDUsage, for bot: BotView) -> Bool {
    let currentCommands = firstCommands(for: bot)
    let currentSlash = firstActiveSlash(commands: currentCommands)
    let currentMatches = currentSlash.map { SlashQuery.matching(currentCommands, query: $0.query) } ?? []
    guard !currentMatches.isEmpty else { return false }
    switch key {
    case .keyboardUpArrow:
      firstSlashHighlighted = max(0, min(firstSlashHighlighted, currentMatches.count - 1) - 1)
    case .keyboardDownArrow:
      firstSlashHighlighted = min(currentMatches.count - 1, firstSlashHighlighted + 1)
    case .keyboardReturnOrEnter, .keyboardTab:
      pickFirstSlashCommand(
        currentMatches[min(firstSlashHighlighted, currentMatches.count - 1)],
        replacing: currentSlash
      )
    default: return false
    }
    return true
  }

  private func startFirstVoice(engine: VoiceInputEngine? = nil) {
    guard let writer = firstWriter, writer.isCurrent, writer.target == firstDraftTarget,
      writer.target == currentFirstMessageTarget, resolvedSessionId == nil
    else { return }
    let recording = VoiceDraftRecording(
      target: .bot(writer.target),
      current: {
        guard firstWriter === writer, writer.isCurrent, firstDraftTarget == writer.target, resolvedSessionId == nil
        else { return nil }
        return .bot(currentFirstMessageTarget)
      },
      keep: { [offset = firstCaret] words in
        guard writer.isCurrent else { return }
        if firstWriter === writer, firstDraftTarget == writer.target, currentFirstMessageTarget == writer.target {
          insertFirstVoice(words)
        } else {
          var original = writer.editor
          original.text = VoiceTranscriptInsertion.insert(words, into: original.text, caretUTF16Offset: offset).text
          writer.save(original)
        }
      })
    var draft: DraftStore.VoiceDraft?
    if !writer.showingFirst && !sendingFirst {
      draft = app.draftStore.voiceDraft(
        .session(writer.target.draftKey, on: writer.target.hostId), owner: app.account.pairingAccount,
        text: firstDraft, caret: firstCaret)
    }
    firstVoice.start(
      appLanguage: app.language, engineOverride: engine, isSample: app.isSample, draft: draft, recording: recording)
    if firstVoice.recording === recording {
      BotChatChanges.shared.recordings.track(recording) { [weak voice = firstVoice] attempt in
        guard let voice, voice.recording === attempt else { return }
        voice.leavePage()
      }
    }
  }

  private func insertFirstVoice(_ text: String) {
    let inserted = VoiceTranscriptInsertion.insert(text, into: firstDraft, caretUTF16Offset: firstCaret)
    firstDraft = inserted.text
    firstCaret = inserted.caretUTF16Offset
    firstMoveCaret = inserted.caretUTF16Offset
    // A chat change replaces the editor before SwiftUI can observe the text change.
    keepFirstDraft()
  }

  private func firstMessageComposer(
    _ bot: BotView,
    header: BotChatHeaderContext,
    commands: [SlashCommand],
    activeSlash: SlashQuery?,
    slashMatches: [SlashCommand]
  ) -> some View {
    let connected = host.state.isConnected
    let trimmed = firstDraft.trimmingCharacters(in: .whitespacesAndNewlines)
    let attachments = activeFirstAttachments
    let hasAttachments = !(attachments?.isEmpty ?? true)
    let attachmentsReady = attachments?.isReady ?? true
    let canSend = (!trimmed.isEmpty || hasAttachments) && attachmentsReady && !preparingFirst && host.botsLoadedLive
    let placeholderText: LocalizedStringResource =
      host.isPersonalBot(bot.id)
      ? LocalizedStringResource("Drop in a chat, screenshot, or file", table: "Yuyu")
      : "Message \(bot.name)…"
    let agentId = firstAgentId(for: bot)
    let options = firstOptions(for: bot)
    let modeOption = options.first { $0.category == .mode }
    let activeModelValue = activeBotModel(for: bot).model
    let decodedActiveModel = activeModelValue.flatMap {
      AgentProviderRouting.decodeProviderModelChoice($0)
    }
    let provider = decodedActiveModel.map { SessionProviderView(providerId: $0.providerId, model: $0.modelId) }

    // No row under the box: the header already says where the Bot is and what it does.
    return ComposerTray(dimmed: !connected, folded: true) {
      VStack(alignment: .leading, spacing: 10) {
        if let attachments, AttachmentTray.shows(attachments) {
          AttachmentTray(
            attachments: attachments,
            pasteAsText: insertFirstPastedText
          )
          .padding(.horizontal, 8)
        }
        if case .error(let issue) = firstVoice.phase {
          VoiceErrorBanner(
            issue: issue,
            onFallbackToSystem: {
              startFirstVoice(engine: .system)
            },
            onOpenVoiceSettings: {
              firstVoice.dismissError()
              app.open(.you(.voice))
            },
            onDismiss: { firstVoice.dismissError() }
          )
          .padding(.horizontal, 6)
        }
        if firstVoice.phase.isActive, let recording = firstVoice.recording {
          let hasAnyText =
            !firstVoice.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          VoiceRecordingBar(
            controller: firstVoice,
            canSendDirectly: host.botsLoadedLive && attachmentsReady && !preparingFirst && hasAnyText,
            onCancel: { firstVoice.cancel(recording) },
            onDoneToDraft: {
              firstVoice.finishDraft(recording) { text in
                insertFirstVoice(text)
                firstFocused = true
              }
            },
            onDirectSend: {
              firstVoice.finishDraft(recording) { text in
                let inserted = VoiceTranscriptInsertion.insert(text, into: firstDraft, caretUTF16Offset: firstCaret)
                firstDraft = inserted.text
                firstCaret = inserted.caretUTF16Offset
                let nextTrimmed = firstDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                if connected && !preparingFirst && (attachments?.isReady ?? true) && !nextTrimmed.isEmpty {
                  sendFirstMessage(bot: bot, text: nextTrimmed)
                }
              }
            }
          )
        } else {
          Group {
            if connected {
              PlainTextEditor(
                placeholder: placeholderText,
                text: $firstDraft,
                lines: 2...6,
                isFocused: $firstFocused,
                onKey: { handleFirstComposerKey($0, for: bot) },
                style: .callout,
                references: SlashQuery.committedTokens(in: firstDraft, commands: commands, active: activeSlash),
                tinted: slashMatches.isEmpty ? nil : activeSlash?.range,
                caret: $firstCaret,
                moveCaret: $firstMoveCaret,
                onPaste: { text in
                  (text as NSString).length > Self.pastedTextChars
                    && (activeFirstAttachments?.attachPastedText(text) ?? false)
                },
                returnToSend: returnToSend,
                canSubmit: canSend,
                onSubmit: { sendFirstMessage(bot: bot, text: trimmed) }
              )
              .onChange(of: firstDraft) { firstSlashHighlighted = 0 }
              .onChange(of: SlashTriggerInput(text: firstDraft, caret: firstCaret)) { _, input in
                syncFirstSlashPopover(text: input.text, caret: input.caret, commands: firstCommands(for: bot))
              }
            } else {
              Text("\(host.displayName) is offline")
                .font(.callout)
                .foregroundStyle(Palette.faint)
                .lineLimit(2, reservesSpace: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
          }
          .padding(.horizontal, 8)

          HStack(spacing: 6) {
            AttachMenu(
              attachments: attachments,
              commands: commands,
              addCommand: { pickFirstSlashCommand($0, replacing: activeSlash) },
              choosePhotos: { firstChoosingPhotos = true },
              takePhoto: { firstTakingPhoto = true },
              chooseFiles: { firstChoosingFiles = true },
              command: commands.isEmpty ? nil : { startFirstCommand() },
              quickDispatch: header.onQuickDispatch
            )
            .layoutPriority(3)
            .disabled(!connected)
            .opacity(connected ? 1 : 0.38)

            if connected && !host.botsLoadedLive && chat?.isOutsideGroup == true {
              Text("Syncing", tableName: "Yuyu").font(Typography.facts).foregroundStyle(Palette.faint)
            } else if let modeOption {
              ModeButton(mode: modeOption, agentId: agentId) { firstModeItems(header: header) }
                .layoutPriority(1)
                .disabled(!connected)
                .opacity(connected ? 1 : 0.38)
            }

            Spacer(minLength: 0)

            let chip = ModelChipLabel(
              host: host, agentId: agentId, options: options, provider: provider, online: connected)
            Button {
              choosingFirstModel = true
            } label: {
              chip
            }
            .buttonStyle(ComposerChipStyle(open: choosingFirstModel, inset: 10))
            .drawer(isPresented: $choosingFirstModel) {
              AgentPanel(
                host: host, agentId: agentId, options: options,
                loading: host.readingLists && !host.known.contains(.agentOptions),
                set: { setFirstModelOption($0, value: $1, for: bot) },
                choose: { picked, values, _ in
                  switchFirstAgent(picked, for: bot)
                  for (id, value) in values { setFirstModelOption(id, value: value, for: bot) }
                })
            }
            .disabled(!connected)
            .opacity(connected ? 1 : 0.38)
            .accessibilityLabel(chip.words)

            VoiceMicButton(enabled: connected && !preparingFirst, compactHitArea: true) {
              firstFocused = false
              startFirstVoice()
            }
            .layoutPriority(3)

            Button {
              sendFirstMessage(bot: bot, text: trimmed)
            } label: {
              if preparingFirst {
                DotMatrix(phase: .chase, size: 16, tint: Palette.primaryInk)
                  .frame(width: 34, height: 34)
              } else {
                SendFace(face: canSend ? .send : .idle)
              }
            }
            .buttonStyle(.plain)
            .layoutPriority(3)
            .disabled(!canSend)
            .opacity(connected ? 1 : 0.38)
            .accessibilityLabel("Send")
          }
        }
      }
      .voiceInput(firstVoice, keyboard: firstKeyboard)
      .onAppear {
        firstVoice.onAutoFinish = { text in
          let inserted = VoiceTranscriptInsertion.insert(text, into: firstDraft, caretUTF16Offset: firstCaret)
          // A paused recording has already changed the stored draft. Advance this writer's
          // comparison value before the next keystroke, without replacing the editor on receipt.
          if let writer = firstWriter, writer.isCurrent, writer.target == currentFirstMessageTarget,
            let saved = app.draftStore.reopenVoice(
              .session(writer.target.draftKey, on: writer.target.hostId), for: app.account.signedInId.value),
            saved.draft.text == inserted.text
          {
            writer.update(saved.draft)
          }
          firstDraft = inserted.text
          firstCaret = inserted.caretUTF16Offset
          firstMoveCaret = inserted.caretUTF16Offset
        }
      }
      .onDisappear {
        firstVoice.onAutoFinish = nil
        firstVoice.leavePage()
      }
    } row: {
      EmptyView()
    }
    .typing(connected ? $firstFocused : nil)
  }

  private var hostVersion: String? {
    host.admin.details?.version ?? host.info.version
  }

  private func firstModeItems(header: BotChatHeaderContext) -> [PopItem] {
    header.modeItems(sessionId: nil, selection: { live in
      guard shownChatId == header.chatId, resolvedSessionId == nil,
        let option = firstOptions(for: live).first(where: { $0.category == .mode && !$0.isBoolean })
      else { return nil }
      return (firstAgentId(for: live), option)
    }) { live, id, value in
      setFirstModelOption(id, value: .string(value), for: live)
    }
  }

  private func activeBotModel(for bot: BotView) -> SessionDraft.FirstStart {
    var active = availableFirstStart ?? .init(agentId: bot.agentId)
    if active.agentId == bot.agentId, active.model == nil, active.effort == nil {
      active.model = bot.model
      active.effort = bot.effort
    }
    return active
  }

  /// Only a complete model list can retire a pick. A retry must keep its original options.
  private var availableFirstStart: SessionDraft.FirstStart? {
    guard var pick = pendingModel, let model = pick.model, !model.isEmpty,
      host.state == .connected, !host.readingLists, host.known.contains(.agentOptions), host.gaps[.agentOptions] == nil,
      let entry = host.agentOptions.first(where: { $0.agentId == pick.agentId }),
      let option = entry.config.first(where: { $0.category == .model && !$0.isBoolean }),
      option.isSelect, !option.takes(.string(model)), firstPending == nil || firstPending?.message != firstMessage
    else { return pendingModel }
    pick.model = nil
    pick.effort = nil
    return pick
  }

  private func firstAgentId(for bot: BotView) -> String {
    activeBotModel(for: bot).agentId
  }

  private func firstOptions(for bot: BotView) -> [ConfigOption] {
    let active = activeBotModel(for: bot)
    guard let entry = host.agentOptions.first(where: { $0.agentId == active.agentId }) else { return [] }
    var picks: [String: ConfigValue] = [:]
    let modelOption = entry.config.first { $0.category == .model && !$0.isBoolean }
    if let model = active.model, !model.isEmpty, let modelOption {
      picks[modelOption.id] = .string(model)
    }
    let selectedModel =
      active.model.flatMap { $0.isEmpty ? nil : $0 }
      ?? modelOption?.stringValue
    let effortOption = host.selectableEffortOption(agentId: active.agentId, model: selectedModel)
    if let effort = active.effort, !effort.isEmpty, let effortOption {
      picks[effortOption.id] = .string(effort)
      if let baseEffort = entry.config.first(where: { $0.category == .thoughtLevel && !$0.isBoolean }) {
        picks[baseEffort.id] = .string(effort)
      }
    }
    let syncingGroup = host.state.isConnected && !host.botsLoadedLive && chat?.isOutsideGroup == true
    if !syncingGroup, let modeOption = entry.config.first(where: { $0.category == .mode && !$0.isBoolean }) {
      let resolvedMode = BotPermissionMode.resolveEmptyMode(
        agentId: active.agentId,
        bot: bot,
        chat: chat,
        choices: modeOption.choices ?? [],
        explicitMode: active.mode,
        agentStartMode: entry.startMode,
        fallbackValue: modeOption.stringValue,
        hostVersion: hostVersion
      )
      if let resolvedMode {
        picks[modeOption.id] = .string(resolvedMode)
      }
    }
    return entry.startConfig(picks: picks).filter { option in
      (option.category == .mode && !syncingGroup)
        || option.category == .model
        || (option.category == .thoughtLevel && !option.isBoolean)
    }
  }

  private func setFirstModelOption(_ optionId: String, value: ConfigValue, for bot: BotView) {
    guard case .string(let stringValue) = value else { return }
    let options = firstOptions(for: bot)
    guard let option = options.first(where: { $0.id == optionId }) else { return }
    var active = activeBotModel(for: bot)
    switch option.category {
    case .mode:
      let ceiling = bot.chatCeiling(for: chat)
      guard BotPermissionMode.isAllowed(agentId: active.agentId, mode: stringValue, ceiling: ceiling, hostVersion: hostVersion) else {
        return
      }
      active = availableFirstStart ?? .init(agentId: active.agentId)
      active.mode = stringValue
      active.modeOptionId = option.id
    case .model:
      guard active.model != stringValue else { return }
      let entry = host.agentOptions.first { $0.agentId == active.agentId }
      let nextEffortOption = host.selectableEffortOption(agentId: active.agentId, model: stringValue)
      let keepEffort: Bool
      if entry?.hasNoLevels(for: stringValue) == true {
        // 目标模型已知不支持思考等级，切模型时同步清空原 effort 配置。
        keepEffort = false
      } else if let effort = active.effort, !effort.isEmpty {
        keepEffort = nextEffortOption?.takes(.string(effort)) ?? true
      } else {
        keepEffort = true
      }
      active.model = stringValue
      if !keepEffort { active.effort = nil }
    case .thoughtLevel:
      guard active.effort != stringValue else { return }
      active.effort = stringValue
    default:
      return
    }
    pendingModel = active
    keepFirstDraft()
  }

  private func switchFirstAgent(_ picked: String, for bot: BotView) {
    let active = activeBotModel(for: bot)
    guard active.agentId != picked else { return }
    if host.agentOptions.first(where: { $0.agentId == picked }) == nil {
      Task { await host.refreshAgentOptions() }
    }
    pendingModel = .init(agentId: picked)
    keepFirstDraft()
  }

  private func checkRetry(_ check: BotFirstMessageState.Retry, legacyMain: Bool) async {
    let decision = await check.check(
      with: host.client, expired: expiredChecks.contains(check.pending.requestId), legacyMain: legacyMain)
    guard firstSendState.retry == check else { return }
    let starter = check.starter != nil
    guard check.target == currentFirstMessageTarget, firstWriter?.isCurrent == true,
      (starter ? starterPending : firstPending) == check.pending, !sendingFirst
    else {
      firstSendState.cancelRetry(check)
      return
    }
    if decision != .arrived
      && (check.connection != host.welcomeGeneration || !host.botsLoadedLive
        || !app.lock.canProcessShares || resolvedSessionId != nil || !starter && firstMessage != check.pending.message)
    {
      firstSendState.cancelRetry(check)
      return
    }
    switch decision {
    case .arrived: firstArrived(check.pending, starter: starter)
    case .processing:
      firstSendState.cancelRetry(check)
      retryNotice = (
        check.pending,
        String(
          localized: "Your computer is still processing the last message.", table: "Yuyu")
      )
      checkRound += 1
    case .unavailable:
      firstSendState.cancelRetry(check)
      retryNotice = (
        check.pending,
        String(
          localized: "Couldn’t check whether the last message arrived. Try again.", table: "Yuyu")
      )
    case .confirm: confirmingRetry = true
    case .reuse: sendChecked(check, confirmed: false)
    }
  }

  private func sendChecked(_ check: BotFirstMessageState.Retry, confirmed: Bool) {
    defer { firstSendState.cancelRetry(check) }
    guard firstSendState.retry == check, check.connection == host.welcomeGeneration,
      resolvedSessionId == nil, let bot
    else { return }
    sendFirstMessage(
      bot: bot, text: check.starter ?? firstDraft, includeAttachments: check.starter == nil,
      checked: check, confirmed: confirmed)
  }

  private func sendFirstMessage(
    bot: BotView, text: String, includeAttachments: Bool = true,
    checked: BotFirstMessageState.Retry? = nil, confirmed: Bool = false
  ) {
    let target = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: chat?.id ?? currentChatId)
    guard let writer = firstWriter, writer.target == target, writer.isCurrent, app.lock.canProcessShares,
      outNames[target] == nil, !sendingFirst, BotChatChanges.shared.removing[target] == nil,
      host.botsLoadedLive, let live = host.bot(bot.id), live.createdAt == bot.createdAt,
      !includeAttachments || (writer.draft.held.isEmpty && activeFirstAttachments?.isReady == true)
    else { return }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let attachments = activeFirstAttachments
    guard !includeAttachments || attachments?.isReady != false else { return }
    let shouldTakeAttachments =
      includeAttachments && (attachments?.isReady ?? false) && !(attachments?.isEmpty ?? true)
    guard !trimmed.isEmpty || shouldTakeAttachments else { return }
    let saved = (shouldTakeAttachments ? attachments?.saved : nil) ?? DraftAttachments.Taken.empty.saved
    let pendingModel = availableFirstStart
    let chosenStart = pendingModel?.chatStart
    let message = PendingSend.message(
      text: trimmed, attachments: saved.items.map { $0.attachment.id }, surfaces: saved.surfaces.map(\.token))
    let pending = includeAttachments ? firstPending : starterPending
    // Legacy bots.sendMain does not carry a request ID and cannot deduplicate a retry.
    let isMainRoute = isDefaultChat && target.chatId == "main" && live.chats?.contains { $0.id == "main" } != true
    if checked == nil, let pending, pending.unsure, pending.message == message {
      guard
        let check = firstSendState.beginRetry(
          for: target, pending: pending, message: message, start: chosenStart,
          starter: includeAttachments ? nil : trimmed, connection: host.welcomeGeneration)
      else { return }
      retryNotice = nil
      Task { await checkRetry(check, legacyMain: isMainRoute) }
      return
    }
    guard let (token, made) = firstSendState.beginFirstMessage(
      for: target, bot: live, start: chosenStart, hostVersion: hostVersion,
      agentOptions: host.agentOptions, modeOptionId: pendingModel?.modeOptionId,
      message: message, after: pending,
      modeError: String(
        localized: "This permission mode is unavailable in this chat. Choose another mode before sending.", table: "Yuyu"),
      items: saved.items, checked: checked, confirmed: confirmed, shareGate: app.shareGate)
    else { return }
    let taken = shouldTakeAttachments ? (attachments?.take() ?? .empty) : .empty
    let attachmentBlocks = taken.content
    let content: [UserContent]? =
      attachmentBlocks.isEmpty
      ? nil
      : (trimmed.isEmpty ? [] : [.text(trimmed)]) + attachmentBlocks
    let previousDraft = firstDraft
    let previousShares = firstAppliedShares
    starterPending = nil
    let store = app.draftStore
    if includeAttachments {
      let message = SessionDraft(
        text: previousDraft, items: taken.saved.items, surfaces: taken.saved.surfaces,
        appliedShares: Array(previousShares), firstStart: pendingModel)
      guard writer.beginSend(made, message: message, replacing: confirmed ? checked?.pending : nil) else {
        attachments?.putBack(taken)
        firstSendState.failSend(token, message: String(localized: "Message not sent"))
        return
      }
      self.pendingModel = pendingModel
      outNames[target] = taken.attachmentRecords.map(\.name)
      attachments?.namesOut = outNames[target] ?? []
      firstAppliedShares = []
      firstPending = nil
      firstDraft = ""
      firstCaret = 0
      firstMoveCaret = nil
      firstSlashHighlighted = 0
      firstSlashPopover = SlashPopoverState()
      firstCompletedSlash = nil
    }
    BotChatChanges.shared.sending[target] = made
    let requestHost = host
    let connection = host.welcomeGeneration
    Task {
      defer {
        BotChatChanges.shared.sending[target] = nil
        if includeAttachments { forgetNamesOut(of: target) }
        if writer.sameOwner && firstDraftTarget == target { resumeFirstDraft() }
      }
      do {
        guard writer.sameOwner, app.lock.canProcessShares, requestHost.welcomeGeneration == connection,
          requestHost.botsLoadedLive
        else { throw CancellationError() }
        if includeAttachments {
          guard await store.flushFirstSend(made, for: target),
            writer.sameOwner, app.lock.canProcessShares, requestHost.welcomeGeneration == connection,
            requestHost.botsLoadedLive, writer.stillAwaiting(made)
          else { throw CancellationError() }
        }
        let result: BotSendMainResult = try await ShareRequestGate.$current.withValue(token.shareGate) {
          if let gate = token.shareGate, !app.ownsShareRequest(gate) { throw CancellationError() }
          if isMainRoute {
            return try await requestHost.sendBotMain(
              botId: target.botId, text: trimmed, content: content, start: chosenStart)
          } else {
            return try await requestHost.sendBotChat(
              botId: target.botId, chatId: target.chatId, text: trimmed, content: content, start: chosenStart,
              requestId: made.requestId)
          }
        }
        guard writer.sameOwner else { return }
        let shown = firstSendState.completeSend(token, sessionId: result.sessionId)
        if includeAttachments {
          let current = editorForReply(made, target: target)
          guard let saved = store.finishFirstSend(made, for: target) else { return }
          attachments?.finishShares(taken.uploadedShares)
          if let current {
            current.update(saved)
            firstPending = saved.pending
          }
        } else if shown, firstWriter === writer {
          keepFirstDraft()
        }
      } catch {
        guard writer.sameOwner else { return }
        let pending = made.failed(with: error)
        let unsure = PendingSend.mayHaveArrived(error) || pending != nil && !requestHost.state.isConnected
        let reason = error is CancellationError ? String(localized: "Message not sent") : requestHost.words(for: error)
        let shown = firstSendState.failSend(token, message: unsure ? nil : reason)
        guard includeAttachments else {
          if shown { starterPending = pending }
          return
        }
        let current = editorForReply(made, target: target)
        if let pending {
          guard let current, current.stillAwaiting(pending) else { return }
          firstPending = pending
          guard activeFirstAttachments?.isEmpty == true else { return }
          current.showUnansweredIfEmpty()
          guard current.showingFirst else { return }
        } else {
          guard let saved = store.finishFirstSend(made, for: target, rejected: true), let current else { return }
          current.update(saved)
          firstPending = saved.pending
        }
        if self.pendingModel == nil { self.pendingModel = current?.editor.firstStart }
        firstAppliedShares.formUnion(previousShares)
        let merged = SessionDraft.text(previousDraft, aheadOf: firstDraft)
        // The caret stays where the user is writing.
        let caret = firstCaret + (merged as NSString).length - (firstDraft as NSString).length
        firstDraft = merged
        firstCaret = caret
        firstMoveCaret = caret
        activeFirstAttachments?.putBack(taken)
      }
    }
  }

  /// Capture unreported edits even if switching back restored a different editor.
  private func editorForReply(_ send: PendingSend, target: BotFirstMessageTarget) -> FirstDraftWriter? {
    guard target == firstDraftTarget, target == currentFirstMessageTarget, let writer = firstWriter,
      writer.target == target, writer.isCurrent, writer.draft.pending == send.awaitingReply
    else { return nil }
    keepFirstDraft()
    return writer
  }

  private func forgetNamesOut(of target: BotFirstMessageTarget) {
    outNames[target] = nil
    if firstDraftTarget == target { activeFirstAttachments?.namesOut = [] }
  }
}

/// One thing to ask a Bot for, on a card over the composer (`.sug span`).
private struct StarterCard: View {
  let icon: ImageResource
  let text: String
  let action: () -> Void

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
    Button(action: action) {
      HStack(spacing: 11) {
        Image(icon: icon).font(Typography.icon(19)).foregroundStyle(Palette.iconInk).frame(width: 20)
        Text(verbatim: text).font(Typography.scaled(15.5, relativeTo: .callout)).foregroundStyle(Palette.ink)
          .multilineTextAlignment(.leading)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(minHeight: 47)
      .background(Palette.app, in: shape)
      .overlay(shape.strokeBorder(Palette.lineStrong, lineWidth: 0.5))
      .contentShape(shape)
    }
    .buttonStyle(.plain)
  }
}

// MARK: - 拇指区液态玻璃审批停靠栏

/// 待审批的 `bot_work` 工作项模型（审批目标为 Home Host 的 Bot 对话，而非只读的 `workSessionId`）。
struct WaitingBotWork: Identifiable {
  let id: String
  var botId: String = ""
  var botName: String = ""
  let request: BotRequest?
  /// Bot 所属宿主机：读取 `sessions.requests` 与提交 `permissions.respond` 必须发往此主机。
  let homeHost: HostModel
  /// 承接 `bot_work_request` 的 Bot 对话会话 ID（绝非只读工作会话 ID）。
  let approvalSessionId: String?
  /// 上报卡片在 Bot 对话中的 `bot_work_request` 条目 ID（用于多并发上报精确匹配）。
  let approvalEntryId: String?
  /// 承接审批的 Bot 对话 ID（用于「查看并审批」跳转）。
  let approvalChatId: String
  /// 只读工作会话所在的目标主机（仅用于「打开会话」查看）。
  let targetHost: HostModel?
  /// 只读工作会话 ID（仅用于「打开会话」查看，严禁用于审批）。
  let sessionId: String?
  let summary: SessionSummary?
  let title: String
  let projectName: String
  let hostName: String
  let sourceKind: BotRequestSourceKind
  let sourceLabel: String?
  let updatedAt: Double

  /// A restart interrupted the work: it has no card to answer and is resumed instead.
  var interrupted: Bool { request?.isInterruptedWaiting == true }
}

/// Resume and Cancel for work a restart interrupted, in place of the answers of a request.
struct InterruptedWorkButtons: View {
  let item: WaitingBotWork

  var body: some View {
    if let request = item.request {
      HStack(spacing: 8) {
        Button("Cancel") {
          Task { await item.homeHost.cancelBotRequest(request.id) }
        }
        .buttonStyle(.secondary(.regular, fill: true))
        Button {
          Task { await item.homeHost.retryPendingBotRequest(request.id) }
        } label: {
          Label("Resume", image: .play)
        }
        .buttonStyle(.primary(.regular, fill: true))
      }
      .disabled(!item.homeHost.state.isConnected)
    }
  }
}

struct BotWorkApprovalDock: View {
  let items: [WaitingBotWork]
  @Binding var selectedId: String?
  let asks: PendingAsks
  /// 打开承接该上报请求的 Bot 对话页进行完整审批。
  let onOpenApprovalChat: (WaitingBotWork) -> Void
  /// 只读打开底层工作会话查看进度。
  let onOpenSession: (HostModel, String) -> Void
  let onReplyInstead: () -> Void
  /// The job the user last turned to, by its `answersId`.
  @State private var chosenId: String?

  /// A job with its request, once it is read: Approve then stands where Review did.
  private func answersId(_ item: WaitingBotWork) -> String {
    let ask = item.approvalSessionId.flatMap { asks.ask(item.homeHost, $0, entryId: item.approvalEntryId) }
    return "\(item.id)\t\(ask?.id ?? "")"
  }

  private var currentIndex: Int {
    guard let selectedId, let idx = items.firstIndex(where: { $0.id == selectedId }) else { return 0 }
    return idx
  }

  private var current: WaitingBotWork? {
    items.indices.contains(currentIndex) ? items[currentIndex] : items.first
  }

  var body: some View {
    if let item = current {
      let approvalSessionId = item.interrupted ? nil : item.approvalSessionId
      let ask = approvalSessionId.flatMap {
        asks.ask(item.homeHost, $0, entryId: item.approvalEntryId)
      }
      let answerer = approvalSessionId.map {
        asks.answerer(item.homeHost, $0, entryId: item.approvalEntryId)
      }
      let failure = approvalSessionId.flatMap {
        asks.failure(item.homeHost, $0, entryId: item.approvalEntryId)
      }
      let answers = (ask != nil && answerer != nil) ? (ask?.answers(answerer!) ?? []) : []
      // Without room for all it would allow (or for destructive/incomplete asks), open the chat card.
      let asksForAccess: Bool =
        if case .permission(let tool)? = ask { tool.asksForAccess || !tool.askedAccess.isEmpty } else { false }
      let whole =
        !asksForAccess
        && ask?.risk != .destructive
        && ask?.isWholeInHeadline(folder: item.summary?.projectPath) == true
      let approve = whole ? answers.first { $0.role == .main && $0.missing == nil } : nil
      let reject = answers.first { $0.role == .decline }
      let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)

      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 7) {
          WaitDot(size: 7, still: false).frame(width: 14, height: 14)
          Text(verbatim: headerLine(item))
            .yuyuFont(.scaled(13, .semibold, relativeTo: .footnote))
            .foregroundStyle(Palette.att)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)

          if item.sourceKind.isExternal {
            BotSourceBadge(kind: item.sourceKind, label: item.sourceLabel, compact: true)
          }
          if items.count > 1 {
            DockPager(index: currentIndex, count: items.count) { delta in
              let next = (currentIndex + delta + items.count) % items.count
              selectedId = items[next].id
              chosenId = answersId(items[next])
            }
          }
        }
        .padding(.horizontal, 4)

        VStack(alignment: .leading, spacing: 4) {
          if let ask {
            RequestScroll {
              ask.headline(computer: item.hostName, folder: item.summary?.projectPath, mono: 13)
                .yuyuFont(.scaled(13.5, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink)
            }
            if !item.title.isEmpty {
              Text(verbatim: item.title)
                .yuyuFont(.scaled(12, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
            }
          } else {
            Text(verbatim: item.title)
              .yuyuFont(.scaled(13.5, .medium, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
              .lineLimit(2)
            if item.interrupted {
              Text(verbatim: BotV2Labels.interruptedNote)
                .yuyuFont(.scaled(12, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
            }
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.codeBlock, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).strokeBorder(Palette.line, lineWidth: 0.5))

        if case .permission(let tool)? = ask {
          let subject = AskedSubject(tool, folder: item.summary?.projectPath)
          if subject.reason != nil || !subject.agentWords.isEmpty {
            RequestScroll {
              VStack(alignment: .leading, spacing: 4) {
                if let why = subject.reason {
                  AskFact(
                    icon: tool.effectivePermissionRisk == .safe ? .shield : .alert,
                    text: Text("Why it asks: \(VisibleText.marked(why))")
                  )
                }
                AgentWords(words: subject.agentWords)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }

        if let failure {
          Banner(tone: .bad, icon: .alert) {
            Text(verbatim: failure).fixedSize(horizontal: false, vertical: true)
          }
          .transition(.opacity)
        }

        if item.interrupted {
          InterruptedWorkButtons(item: item)
        } else {
          HStack(spacing: 8) {
            if let reject {
              Button("Deny", image: .close, action: reject.action)
                .buttonStyle(BotAnswerStyle(role: .decline, large: true))
            }
            if let approve {
              Button(action: approve.action) {
                Label {
                  approve.title
                } icon: {
                  Image(icon: approve.icon)
                }
              }
              .buttonStyle(BotAnswerStyle(role: .main, large: true))
            } else if !item.botId.isEmpty {
              Button("Review", image: .external) { onOpenApprovalChat(item) }
                .buttonStyle(.secondary(.regular, fill: true))
            }
          }
          .disabled(!item.homeHost.state.isConnected)
        }

        if let targetHost = item.targetHost, let sessionId = item.sessionId {
          Button("Open session", image: .external) { onOpenSession(targetHost, sessionId) }
            .buttonStyle(.quiet(.regular, fill: true))
        }

        HStack(spacing: 8) {
          if !item.interrupted {
            Text("Approvals stay inside Kettu")
              .yuyuFont(.scaled(11.5, relativeTo: .caption2))
              .foregroundStyle(Palette.ink3)
              .lineLimit(1)
          }
          Spacer(minLength: 4)
          Button(action: onReplyInstead) {
            Text("Message Bot")
              .yuyuFont(.scaled(11.5, .semibold, relativeTo: .caption2))
              .foregroundStyle(Palette.primaryInk)
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 4)
        .padding(.top, 6)
        .overlay(alignment: .top) { Rectangle().fill(Palette.lineSubtle).frame(height: 0.5) }
      }
      .padding(.horizontal, 12)
      .padding(.top, 14)
      .padding(.bottom, 12)
      .yuyuGlass(in: shape, fallback: .tray)
      .overlay(shape.strokeBorder(Palette.attRing, lineWidth: 1))
      .yuyuProtectedSurface()
      .animation(.easeOut(duration: 0.2), value: failure)
      .holdsAnswers(
        answersId(item), chosen: chosenId,
        answeredHere: { asks.answeredHere(itemId: $0, now: [answersId(item)]) }
      ) {
        ask?.spoken(folder: item.summary?.projectPath) ?? item.title
      }
    }
  }

  private func headerLine(_ item: WaitingBotWork) -> String {
    var parts = [item.interrupted ? String(localized: "Interrupted") : String(localized: "Needs approval")]
    if !item.hostName.isEmpty { parts.append(item.hostName) }
    if !item.projectName.isEmpty { parts.append(item.projectName) }
    return parts.joined(separator: " · ")
  }
}
