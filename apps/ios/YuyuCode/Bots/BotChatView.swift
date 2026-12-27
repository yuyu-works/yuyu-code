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
  private struct PendingBotModel: Equatable {
    var agentId: String
    var model: String?
    var effort: String?
    var mode: String? = nil
  }

  let host: HostModel
  let botId: String
  var chatId: String = "main"
  var draftQuote: String? = nil
  var revealRequestId: String? = nil

  @Environment(AppModel.self) private var app
  @Environment(\.splitCanDockColumns) private var splitCanDockColumns
  @Environment(\.tabletWorkbench) private var tabletWorkbench
  @AppStorage(ComposerPreferences.returnToSendKey) private var returnToSend = false

  @State private var currentChatId: String
  /// Tracks a chat ID that has already been observed with a live session so only remotely deleted
  /// populated chats passively fall back to `defaultChat`, never a newly started empty chat.
  @State private var seenPopulatedChatId: String?
  @State private var asks = PendingAsks()
  @State private var selectedWaitingId: String?
  @State private var messageInstead = false
  @State private var firstDraft = ""
  @State private var firstVoice = VoiceInputController()
  /// The chat `firstDraft` and `firstAttachments` were written for, which they are kept under.
  @State private var firstDraftTarget: BotFirstMessageTarget?
  @State private var firstAttachments: DraftAttachments?
  /// The send of `firstDraft` that got no answer, kept with it as long as it holds something.
  @State private var firstPending: PendingSend?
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
  @State private var pendingModel: PendingBotModel?
  @State private var showPausedCalls = false
  @State private var showArchived = false
  @State private var header = BotHeaderState()
  /// The room an empty chat has between its header and the composer.
  @State private var emptyHeight: CGFloat = 0
  @State private var showQuickDispatch = false
  @State private var didApplyQuote = false
  @State private var didApplyReveal = false
  @State private var renameTarget: BotChat?
  @State private var renameDraft = ""
  @State private var deleteTarget: BotChat?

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

  private var bot: BotView? { host.bot(botId) }

  private var chatResolution: BotChatResolution? {
    guard let bot else { return nil }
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
  }

  private var sendError: String? {
    firstSendState.sendError(for: currentFirstMessageTarget)
      ?? (firstPending?.unsure == true
        ? host.unsureWords : starterPending?.unsure == true ? host.unsureSentWords : nil)
  }

  private var resolvedSessionId: String? {
    chatResolution?.sessionId
  }

  /// 是否是全 Bot 唯一一条尚未发送任何消息的空白默认槽位。
  private var isSoleEmptyChat: Bool {
    guard let bot else { return false }
    let openCount = bot.allChats.filter { !$0.archived }.count
    return openCount <= 1 && resolvedSessionId == nil
  }

  /// 当前对话是否可归档/关闭（仅有消息，或存在其他未归档对话时允许）。
  private var canDismissCurrentChat: Bool {
    guard let chat, !chat.archived else { return false }
    return !isSoleEmptyChat
  }

  /// 当前对话是否可永久删除（除全 Bot 唯一一条空白默认槽位外皆可永久删除）。
  private var canDeleteCurrentChat: Bool {
    guard let chat else { return false }
    return chat.archived || !isSoleEmptyChat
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

  private var page: some View {
    Group {
      if let bot {
        let headerCtx = makeHeaderContext(bot: bot)
        Group {
          if let sessionId = resolvedSessionId {
            let session = host.session(sessionId)
            let source = firstDraftSource(for: session)
            SessionScreen(
              model: session,
              botHeader: headerCtx,
              botApprovalDock: shouldShowApprovalDock ? AnyView(approvalDock) : nil
            )
            .task(id: source) {
              if let source { await adoptFirstDraft(from: source, in: session) }
            }
            .id("\(host.id)/\(sessionId)")
            .onAppear {
              applyQuoteIfNeeded(sessionId: sessionId)
              applyRevealIfNeeded(sessionId: sessionId)
            }
            .onScrollGeometryChange(for: Bool.self) { scroll in
              // A thread that fits stays at its top, however far a finger pulls it.
              let insets = scroll.contentInsets.top + scroll.contentInsets.bottom
              let room = scroll.contentSize.height + insets - scroll.containerSize.height
              return min(scroll.contentOffset.y + scroll.contentInsets.top, room) < 24
            } action: { _, atTop in
              header.setAtTop(atTop)
            }
          } else {
            emptyChatView(bot)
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
                canSendNow: { _ in host.state.isConnected },
                onRetry: { app.flushOfflineBotShares(for: host.id, retrying: $0) },
                onCancel: { app.cancelOfflineBotShare($0) }
              )
              .padding(.horizontal, 14)
              .padding(.vertical, 8)
              .background(Palette.app)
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
    .coversVoiceInput(
      showPausedCalls || showArchived || showQuickDispatch || choosingFirstModel || renameTarget != nil
        || deleteTarget != nil || firstChoosingPhotos || firstTakingPhoto || firstChoosingFiles
    )
    .drawer(isPresented: $showPausedCalls) {
      if let bot { BotPausedCallsDrawer(bot: bot) }
    }
    .drawer(isPresented: $showArchived) {
      BotArchivedChatsDrawer(host: host, botId: botId) { switchToChat($0) }
    }
    .drawer(isPresented: $showQuickDispatch) {
      if let bot { BotJobDrawer(host: host, bot: bot) }
    }
    .alert(
      "Rename chat",
      isPresented: Binding(get: { renameTarget != nil }, set: { if !$0 { renameTarget = nil } })
    ) {
      TextField("Chat title", text: $renameDraft)
      Button("Cancel", role: .cancel) { renameTarget = nil }
      Button("Save") {
        if let target = renameTarget, let bot {
          let title = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
          renameTarget = nil
          if !title.isEmpty { renameCurrentChat(target, bot: bot, title: title) }
        }
      }
    }
    .alert(
      deleteTarget.flatMap { target in
        bot.map { String(localized: "Delete “\(displayTitle(for: target, bot: $0))”?") }
      } ?? "",
      isPresented: Binding(get: { deleteTarget != nil }, set: { if !$0 { deleteTarget = nil } }),
      presenting: deleteTarget
    ) { target in
      Button("Delete permanently", role: .destructive) {
        deleteTarget = nil
        if let bot { deleteCurrentChat(target, bot: bot) }
      }
      if !target.archived && canDismissCurrentChat {
        Button("Archive instead") {
          deleteTarget = nil
          if let bot { archiveCurrentChat(target, bot: bot) }
        }
      }
      Button("Cancel", role: .cancel) { deleteTarget = nil }
    } message: { _ in
      if let bot {
        Text(
          "This permanently deletes all messages in this chat and cannot be undone. \(bot.name)'s memory, workspace, grants and running work sessions are not affected."
        )
      }
    }
  }

  private var trackedPage: some View {
    page
      .task(id: asks.key(askSources)) {
        await asks.refresh(askSources)
      }
      .onAppear {
        if firstDraftTarget == nil { restoreFirstDraft(for: currentFirstMessageTarget) }
        takeSharedDrafts()
        if let draftQuote, !didApplyQuote, resolvedSessionId == nil {
          firstDraft = firstDraft.isEmpty ? draftQuote : "\(draftQuote)\n\n\(firstDraft)"
          let endOffset = (draftQuote as NSString).length
          firstCaret = endOffset
          firstMoveCaret = endOffset
          didApplyQuote = true
          firstFocused = true
        }
      }
      .onChange(of: app.pendingBotDrafts) { takeSharedDrafts() }
      .onChange(of: app.lock.canProcessShares) { takeSharedDrafts() }
      .onChange(of: host.id, initial: true) { oldId, newId in
        if oldId != newId {
          switchToChat(chatId)
        }
      }
      .trackBotChatFindLifecycle(host: host, sessionId: resolvedSessionId)
      .onChange(of: resolvedSessionId, initial: true) { _, sid in
        if let sid, !sid.isEmpty {
          if bot?.chat(id: currentChatId)?.sessionId?.isEmpty == false {
            seenPopulatedChatId = currentChatId
          }
          applyRevealIfNeeded(sessionId: sid)
        } else if firstDraftTarget == nil {
          restoreFirstDraft(for: currentFirstMessageTarget)
        }
      }
      .trackBotVisibility(host: host, botId: botId, chatSessionId: resolvedSessionId)
  }

  var body: some View {
    trackedPage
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
        switchToChat(chatId)
      }
      .onChange(of: chatId) { _, next in
        if currentChatId != next {
          switchToChat(next)
        }
      }
      .onChange(of: currentFirstMessageTarget) { _, next in
        firstSendState.syncTarget(to: next)
        if resolvedSessionId != nil || firstDraftTarget == nil {
          restoreFirstDraft(for: next)
        } else {
          moveFirstDraft(to: next)
        }
        takeSharedDrafts()
      }
      .modifier(FirstDraftKeeper(text: firstDraft, attachments: activeFirstAttachments, keep: keepFirstDraft))
      .task(id: FirstSendCheck(pending: firstPending, connected: host.state.isConnected)) {
        await checkFirstSend()
      }
      .task(id: FirstSendCheck(pending: starterPending, connected: host.state.isConnected)) {
        guard let pending = starterPending, pending.unsure else { return }
        let arrived = await pending.confirm(
          with: host.client, isCurrent: { starterPending?.requestId == pending.requestId })
        if arrived { starterPending = nil }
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

  /// The same transition runs when a live chat gets a session and when it first opens with one.
  private func firstDraftSource(for session: SessionModel) -> BotFirstMessageTarget? {
    guard app.lock.canProcessShares, session.canAdoptFirstDraft, !sendingFirst, firstPending == nil,
      resolvedSessionId == session.id, session.host === host, !host.wasRemoved
    else { return nil }
    return currentFirstMessageTarget
  }

  private func adoptFirstDraft(from target: BotFirstMessageTarget, in session: SessionModel) async {
    let store = app.draftStore
    var source = target
    if store.draft(source.draftKey, on: source.hostId) == nil {
      // A share received before the first Bot snapshot used the placeholder "main".
      guard isDefaultChat, target.chatId != "main", bot?.chat(id: "main") == nil else { return }
      source = BotFirstMessageTarget(hostId: target.hostId, botId: target.botId, chatId: "main")
    }
    guard let saved = store.draft(source.draftKey, on: source.hostId), saved.pending == nil else { return }
    await store.flushAndWait()
    guard !Task.isCancelled, app.draftStore === store, firstDraftSource(for: session) == target,
      source == target || (isDefaultChat && bot?.chat(id: "main") == nil),
      session.adoptFirstDraft(from: source, store: store)
    else { return }
    if firstDraftTarget == source {
      firstDraftTarget = nil
      firstAttachments?.sent()
      firstAttachments = nil
      firstDraft = ""
    }
    await session.attachments.confirmRestored()
  }

  private func takeSharedDrafts() {
    guard currentFirstMessageTarget.chatId == (bot?.defaultChat?.id ?? "main") else { return }
    let session = resolvedSessionId.map { host.session($0) }
    guard let attachments = session?.attachments ?? activeFirstAttachments,
      session != nil || firstDraftTarget == currentFirstMessageTarget
    else { return }
    for (text, files) in app.takeBotDrafts(hostId: host.id, botId: botId, room: attachments.room) {
      if let session {
        session.addShared(text, files: files)
      } else {
        if let id = files.first?.shareId, attachments.items.contains(where: { $0.sharedFile?.shareId == id }) {
          continue
        }
        if !text.isEmpty {
          firstDraft = firstDraft.isEmpty ? text : "\(firstDraft)\n\n\(text)"
          firstCaret = (firstDraft as NSString).length
          firstMoveCaret = firstCaret
          firstFocused = true
        }
        attachments.addShared(files)
        keepFirstDraft()
      }
    }
  }

  private func keepFirstDraft() {
    guard let target = firstDraftTarget else { return }
    if firstDraft.isEmpty, firstAttachments?.isEmpty ?? true {
      guard !firstSendState.isSending(for: target) else { return }
      firstPending = nil
    }
    app.draftStore.save(
      SessionDraft(
        text: firstDraft, items: firstAttachments?.saved.items ?? [], pending: firstPending,
        sharedFiles: firstAttachments?.sharedFiles ?? []),
      for: target.draftKey, on: target.hostId)
  }

  /// What is written for an empty chat now, by the fingerprint a send of it has.
  private var firstMessage: String {
    PendingSend.message(
      text: firstDraft,
      attachments: (firstAttachments?.items ?? []).map { $0.record?.id ?? $0.id.uuidString },
      surfaces: (firstAttachments?.surfaces ?? []).map(\.token))
  }

  /// Asks the computer whether a first message without an answer arrived. The draft then goes if it
  /// still is what was sent, and stays as it is otherwise.
  private func checkFirstSend() async {
    guard let pending = firstPending, pending.unsure else { return }
    let arrived = await pending.confirm(
      with: host.client, isCurrent: { firstPending?.requestId == pending.requestId })
    guard arrived else { return }
    let untouched = firstMessage == pending.message
    firstPending = nil
    if untouched {
      firstDraft = ""
      firstCaret = 0
      firstMoveCaret = nil
      firstAttachments?.sent()
    }
    keepFirstDraft()
  }

  /// Puts what was written for an empty chat and not sent back in its box.
  private func restoreFirstDraft(for target: BotFirstMessageTarget) {
    let saved = app.draftStore.draft(target.draftKey, on: target.hostId)
    // Only the session composer should resume these uploads. An uncertain send still needs its receipt check.
    if resolvedSessionId != nil, saved?.pending == nil {
      firstDraftTarget = nil
      firstAttachments = nil
      firstDraft = ""
      firstPending = nil
      starterPending = nil
      return
    }
    let attachments = DraftAttachments(host: host, kept: true)
    if let saved { attachments.restore(saved) }
    firstDraftTarget = target
    firstDraft = saved?.text ?? ""
    firstAttachments = attachments
    firstPending = saved?.pending
    starterPending = nil
    firstCaret = (firstDraft as NSString).length
    firstMoveCaret = saved == nil ? nil : firstCaret
  }

  /// The computer may only now have said which chat this is. What was written goes along, unless
  /// that chat has a draft of its own.
  private func moveFirstDraft(to target: BotFirstMessageTarget) {
    guard let current = firstDraftTarget, current != target else { return }
    guard current.hostId == target.hostId, current.botId == target.botId, current.chatId == "main",
      isDefaultChat, bot?.chat(id: "main") == nil, firstPending == nil,
      app.draftStore.draft(current.draftKey, on: current.hostId)?.pending == nil,
      app.draftStore.draft(target.draftKey, on: target.hostId) == nil
    else {
      restoreFirstDraft(for: target)
      return
    }
    app.draftStore.removeMovedDraft(current.draftKey, on: current.hostId)
    firstDraftTarget = target
    keepFirstDraft()
  }

  /// Drops the draft of a deleted chat, with the attachments its computer holds for it.
  private func dropFirstDraft(for target: BotFirstMessageTarget) {
    let key = target.draftKey
    let records = app.draftStore.draft(key, on: target.hostId)?.items.map(\.attachment.id) ?? []
    app.draftStore.remove(key, on: target.hostId)
    if firstDraftTarget == target { firstDraftTarget = nil }
    if !records.isEmpty { host.removeAttachments(records) }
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

  private func switchToChat(_ nextChatId: String) {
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
    pendingModel = nil
    firstKeyboard.reconcileNow()
  }

  private func startNewChat(_ bot: BotView) {
    let target = BotNewChatTarget(hostId: host.id, botId: bot.id)
    guard let token = firstSendState.beginNewChat(for: target) else { return }
    let requestHost = host
    Task {
      do {
        let result = try await requestHost.newBotChat(target.botId)
        guard firstSendState.completeNewChat(token) else { return }
        switchToChat(result.chatId)
      } catch {
        guard firstSendState.failNewChat(token) else { return }
        requestHost.actionError = requestHost.words(for: error)
      }
    }
  }

  private func headline(_ bot: BotView) -> BotStateLine {
    if isDefaultChat || !host.state.isConnected {
      return BotDisplay.stateLine(for: bot, on: host, computers: app.hosts.count)
    }
    return BotStateLine(text: chat.map { displayTitle(for: $0, bot: bot) } ?? String(localized: "New chat"))
  }

  /// The chats that are not this one and have something the user has not seen or must answer.
  private func hasNewElsewhere(_ bot: BotView) -> Bool {
    let shown = chatResolution?.effectiveChatId ?? currentChatId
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
      app.open(.botAbout(BotRef(hostId: host.id, botId: bot.id)))
    }
  }

  private func makeHeaderContext(bot: BotView) -> BotChatHeaderContext {
    BotChatHeaderContext(
      bot: bot,
      host: host,
      head: header,
      chatCeiling: bot.chatCeiling(for: chat),
      isOutsideGroup: chat?.isOutsideGroup == true,
      hasNewElsewhere: hasNewElsewhere(bot),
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
      bot, list: list, on: host, current: chatResolution?.effectiveChatId ?? currentChatId, pick: { switchToChat($0) },
      new: { startNewChat(bot) }, archived: { showArchived = true }, this: thisChatItems(bot))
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
    guard let chat, !isSoleEmptyChat else { return items }
    let offline = !host.state.isConnected
    items.append(
      .row(String(localized: "Rename"), icon: .rename, disabled: offline) {
        renameDraft = displayTitle(for: chat, bot: bot)
        renameTarget = chat
      }
    )
    if chat.isDefaultCandidate, !bot.isDefaultChat(chat) {
      items.append(
        .row(String(localized: "Make it the main chat"), icon: .home, disabled: offline) {
          setCurrentChatAsDefault(chat, bot: bot)
        })
    }
    if canDismissCurrentChat {
      items.append(
        .row(String(localized: "Archive"), icon: .archiveBox, disabled: offline) { archiveCurrentChat(chat, bot: bot) })
    }
    if canDeleteCurrentChat {
      items.append(
        .row(String(localized: "Delete…"), icon: .trash, danger: true, disabled: offline) { deleteTarget = chat })
    }
    return items
  }

  private func renameCurrentChat(_ target: BotChat, bot: BotView, title: String) {
    Task {
      do {
        _ = try await host.renameBotChat(botId: bot.id, chatId: target.id, title: title)
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  private func setCurrentChatAsDefault(_ target: BotChat, bot: BotView) {
    let title = displayTitle(for: target, bot: bot)
    Task {
      do {
        _ = try await host.setBotDefaultChat(botId: bot.id, chatId: target.id)
        app.toast = Toast(
          message: String(localized: "“\(title)” is now the main chat"),
          action: String(localized: "OK")
        ) {}
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  private func archiveCurrentChat(_ target: BotChat, bot: BotView) {
    let wasDefault = bot.isDefaultChat(target)
    let isEmpty = target.sessionId == nil && resolvedSessionId == nil
    let title = displayTitle(for: target, bot: bot)
    Task {
      do {
        let updated = try await host.archiveBotChat(botId: bot.id, chatId: target.id)
        switchToChat(updated.defaultChat?.id ?? "main")
        guard !isEmpty else { return }
        let nextDefault = wasDefault ? updated.defaultChat : nil
        let message: String =
          if wasDefault, let nextDefault, nextDefault.sessionId != nil {
            String(
              localized: "Archived “\(title)”; “\(displayTitle(for: nextDefault, bot: updated))” is now the main chat")
          } else {
            String(localized: "Archived “\(title)”")
          }
        app.toast = Toast(message: message) {
          Task { _ = try? await host.restoreBotChat(botId: bot.id, chatId: target.id) }
        }
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }

  private func deleteCurrentChat(_ target: BotChat, bot: BotView) {
    let wasDefault = !target.archived && bot.isDefaultChat(target)
    let title = displayTitle(for: target, bot: bot)
    Task {
      do {
        let updated = try await host.deleteBotChat(botId: bot.id, chatId: target.id)
        dropFirstDraft(for: BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: target.id))
        switchToChat(updated.defaultChat?.id ?? "main")
        let nextDefault = wasDefault ? updated.defaultChat : nil
        let message: String =
          if wasDefault, let nextDefault, nextDefault.sessionId != nil {
            String(
              localized: "Deleted “\(title)”; “\(displayTitle(for: nextDefault, bot: updated))” is now the main chat")
          } else {
            String(localized: "Deleted “\(title)”")
          }
        app.toast = Toast(message: message, action: String(localized: "OK")) {}
      } catch {
        host.actionError = host.words(for: error)
      }
    }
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
    guard host.supportsPersonalAgent else { return [] }
    return app.pendingOfflineBotShares.filter { share in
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
          Group {
            if isPersonal {
              VStack(alignment: .leading, spacing: 8) {
                PersonalAgentBadgePill()
                Text(
                  "Drop anything here — chats, screenshots, or files. I’ll hand it to the right Bot or do it myself.",
                  tableName: "Yuyu"
                )
                .font(Font(ReplyType.font()))
                .foregroundStyle(Palette.prose)
                .lineSpacing(5)
              }
            } else {
              Text(
                "Hi, I’m \(bot.name). I split work into jobs, hand each to a session, and report back here. What should I take care of first?"
              )
              .font(Font(ReplyType.font()))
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
      .disabled(sendingFirst || !host.state.isConnected)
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
      if let sendError {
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
    let canSend = (!trimmed.isEmpty || hasAttachments) && attachmentsReady && !sendingFirst && connected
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
    let activeProviderName = decodedActiveModel.flatMap {
      host.provider(id: $0.providerId)?.name
    }
    let activeModelOverride =
      decodedActiveModel != nil
      ? host.formatModelChoiceLabel(
        agentId: agentId,
        model: activeModelValue,
        includeProvider: false
      )
      : nil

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
              firstVoice.start(appLanguage: app.language, engineOverride: .system, isSample: app.isSample)
            },
            onOpenVoiceSettings: {
              firstVoice.dismissError()
              app.open(.you(.voice))
            },
            onDismiss: { firstVoice.dismissError() }
          )
          .padding(.horizontal, 6)
        }
        if firstVoice.phase.isActive {
          let hasAnyText =
            !firstVoice.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          VoiceRecordingBar(
            controller: firstVoice,
            canSendDirectly: connected && attachmentsReady && !sendingFirst && hasAnyText,
            onCancel: { firstVoice.cancel() },
            onDoneToDraft: {
              Task { @MainActor in
                let text = await firstVoice.finish()
                guard !text.isEmpty else { return }
                let inserted = VoiceTranscriptInsertion.insert(text, into: firstDraft, caretUTF16Offset: firstCaret)
                firstDraft = inserted.text
                firstCaret = inserted.caretUTF16Offset
                firstMoveCaret = inserted.caretUTF16Offset
                firstFocused = true
              }
            },
            onDirectSend: {
              Task { @MainActor in
                let text = await firstVoice.finish()
                guard !text.isEmpty else { return }
                let inserted = VoiceTranscriptInsertion.insert(text, into: firstDraft, caretUTF16Offset: firstCaret)
                firstDraft = inserted.text
                firstCaret = inserted.caretUTF16Offset
                let nextTrimmed = firstDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                if connected && !sendingFirst && (attachments?.isReady ?? true) && !nextTrimmed.isEmpty {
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

            if let modeOption {
              ModeButton(mode: modeOption) { firstModeItems(for: bot, header: header) }
                .layoutPriority(1)
                .disabled(!connected)
                .opacity(connected ? 1 : 0.38)
            }

            Spacer(minLength: 0)

            Button {
              choosingFirstModel = true
            } label: {
              ModelChipLabel(
                agentId: agentId,
                options: options,
                fallback: host.agentName(agentId),
                online: connected,
                providerName: activeProviderName,
                modelOverride: activeModelOverride
              )
            }
            .buttonStyle(ComposerChipStyle(open: choosingFirstModel, inset: 10))
            .drawer(isPresented: $choosingFirstModel) {
              AgentPanel(
                host: host, agentId: agentId, options: options,
                set: { setFirstModelOption($0, value: $1, for: bot) },
                choose: { picked, values, _ in
                  switchFirstAgent(picked, for: bot)
                  for (id, value) in values { setFirstModelOption(id, value: value, for: bot) }
                })
            }
            .disabled(!connected)
            .opacity(connected ? 1 : 0.38)
            .accessibilityLabel(
              ComposerOptions.modelLabel(
                options,
                fallback: host.agentName(agentId),
                providerName: activeProviderName,
                modelOverride: activeModelOverride
              )
            )

            VoiceMicButton(enabled: connected && !sendingFirst, compactHitArea: true) {
              firstFocused = false
              firstVoice.start(appLanguage: app.language, isSample: app.isSample)
            }
            .layoutPriority(3)

            Button {
              sendFirstMessage(bot: bot, text: trimmed)
            } label: {
              if sendingFirst {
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
          firstDraft = inserted.text
          firstCaret = inserted.caretUTF16Offset
          firstMoveCaret = inserted.caretUTF16Offset
        }
      }
      .onDisappear {
        firstVoice.onAutoFinish = nil
        firstVoice.cancel()
      }
    } row: {
      EmptyView()
    }
    .typing(connected ? $firstFocused : nil)
  }

  private func firstModeItems(for bot: BotView, header: BotChatHeaderContext) -> [PopItem] {
    guard let mode = firstOptions(for: bot).first(where: { $0.category == .mode }) else { return [] }
    let ceiling = header.chatCeiling
    let agentId = firstAgentId(for: bot)
    let capped = header.isOutsideGroup && ceiling != .full
    return ModeMenu.items(
      mode,
      isDisabled: ceiling == .full
        ? nil : { !BotPermissionMode.isAllowed(agentId: agentId, mode: $0, ceiling: ceiling) },
      limits: capped
        ? (String(localized: "Settings › Triggers"), header.onOpenEntries)
        : (String(localized: "Settings › Access"), header.onOpenProjects)
    ) { setFirstModelOption(mode.id, value: .string($0), for: bot) }
  }

  private func activeBotModel(for bot: BotView) -> PendingBotModel {
    pendingModel ?? PendingBotModel(agentId: bot.agentId, model: bot.model, effort: bot.effort, mode: nil)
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
    if let modeOption = entry.config.first(where: { $0.category == .mode && !$0.isBoolean }) {
      let choices = modeOption.choices ?? []
      let ceiling = bot.chatCeiling(for: chat)
      let pickedMode: String? = {
        if let m = active.mode, !m.isEmpty,
          choices.contains(where: { $0.value == m }),
          BotPermissionMode.isAllowed(agentId: active.agentId, mode: m, ceiling: ceiling)
        {
          return m
        }
        return BotPermissionMode.defaultMode(choices: choices, level: bot.effectiveChatLevel(for: chat))
      }()
      if let pickedMode {
        picks[modeOption.id] = .string(pickedMode)
      }
    }
    return entry.startConfig(picks: picks).filter { option in
      option.category == .mode
        || option.category == .model
        || (option.category == .thoughtLevel && !option.isBoolean)
    }
  }

  private func setFirstModelOption(_ optionId: String, value: ConfigValue, for bot: BotView) {
    guard case .string(let stringValue) = value else { return }
    let options = firstOptions(for: bot)
    guard let option = options.first(where: { $0.id == optionId }) else { return }
    let active = activeBotModel(for: bot)
    switch option.category {
    case .mode:
      let ceiling = bot.chatCeiling(for: chat)
      guard BotPermissionMode.isAllowed(agentId: active.agentId, mode: stringValue, ceiling: ceiling) else {
        return
      }
      pendingModel = PendingBotModel(
        agentId: active.agentId, model: active.model, effort: active.effort, mode: stringValue)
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
      let nextEffort = keepEffort ? active.effort : nil
      pendingModel = PendingBotModel(
        agentId: active.agentId, model: stringValue, effort: nextEffort, mode: active.mode)
    case .thoughtLevel:
      guard active.effort != stringValue else { return }
      pendingModel = PendingBotModel(
        agentId: active.agentId, model: active.model, effort: stringValue, mode: active.mode)
    default:
      break
    }
  }

  private func switchFirstAgent(_ picked: String, for bot: BotView) {
    let active = activeBotModel(for: bot)
    guard active.agentId != picked else { return }
    if host.agentOptions.first(where: { $0.agentId == picked }) == nil {
      Task { await host.refreshAgentOptions() }
    }
    pendingModel = PendingBotModel(agentId: picked, model: nil, effort: nil, mode: nil)
  }

  private func sendFirstMessage(bot: BotView, text: String, includeAttachments: Bool = true) {
    let target = BotFirstMessageTarget(hostId: host.id, botId: bot.id, chatId: chat?.id ?? currentChatId)
    guard !firstSendState.isSending(for: target) else { return }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let attachments = activeFirstAttachments
    guard !includeAttachments || attachments?.isReady != false else { return }
    let shouldTakeAttachments =
      includeAttachments && (attachments?.isReady ?? false) && !(attachments?.isEmpty ?? true)
    let taken = shouldTakeAttachments ? (attachments?.take() ?? .empty) : .empty
    let attachmentBlocks = taken.content
    guard !trimmed.isEmpty || !attachmentBlocks.isEmpty else { return }
    guard let token = firstSendState.beginSend(for: target) else {
      if shouldTakeAttachments {
        attachments?.putBack(taken)
      }
      return
    }

    let content: [UserContent]? =
      attachmentBlocks.isEmpty
      ? nil
      : (trimmed.isEmpty ? [] : [.text(trimmed)]) + attachmentBlocks
    let previousDraft = firstDraft
    let chosenStart = pendingModel.map {
      BotChatStart(agentId: $0.agentId, model: $0.model, effort: $0.effort, mode: $0.mode)
    }
    let made = PendingSend.next(
      after: includeAttachments ? firstPending : starterPending, scope: target.botId,
      message: PendingSend.message(
        text: trimmed, attachments: taken.records, surfaces: taken.saved.surfaces.map(\.token)),
      options: PendingSend.fingerprint(chosenStart))
    starterPending = nil
    if includeAttachments {
      firstPending = nil
      firstDraft = ""
      firstCaret = 0
      firstMoveCaret = nil
      firstSlashHighlighted = 0
      firstSlashPopover = SlashPopoverState()
      firstCompletedSlash = nil
    }
    // `bots.sendMain` keeps no ids of messages, so it is only for hosts that list no chats.
    let isMainRoute = isDefaultChat && target.chatId == "main" && bot.chats?.contains { $0.id == "main" } != true
    let requestHost = host
    let store = app.draftStore
    if includeAttachments {
      store.save(
        SessionDraft(
          text: previousDraft, items: taken.saved.items, surfaces: taken.saved.surfaces, pending: made.awaitingReply),
        for: target.draftKey, on: target.hostId, immediate: true)
    }
    Task {
      do {
        if includeAttachments {
          await store.flushAndWait()
          guard app.draftStore === store, requestHost.app === app, !requestHost.wasRemoved else { return }
        }
        let result: BotSendMainResult
        if isMainRoute {
          result = try await requestHost.sendBotMain(
            botId: target.botId, text: trimmed, content: content, start: chosenStart)
        } else {
          result = try await requestHost.sendBotChat(
            botId: target.botId, chatId: target.chatId, text: trimmed, content: content, start: chosenStart,
            requestId: made.requestId)
        }
        if includeAttachments { store.finishFirstSend(made, for: target) }
        firstSendState.completeSend(token, sessionId: result.sessionId)
      } catch {
        let pending = made.failed(with: error)
        let unsure = PendingSend.mayHaveArrived(error) || pending != nil && !requestHost.state.isConnected
        // While its send is kept, the page says so by itself, until the computer tells.
        let shown = firstSendState.failSend(token, message: unsure ? nil : requestHost.words(for: error))
        guard includeAttachments else {
          if shown { starterPending = pending }
          return
        }
        // Kept first, since the chat may have been left while the message was on its way.
        let key = target.draftKey
        guard app.draftStore === store else { return }
        let current = store.draft(key, on: target.hostId)
        let free = current == nil || current?.pending?.requestId == made.requestId
        if free {
          store.save(
            SessionDraft(
              text: previousDraft, items: taken.saved.items, surfaces: taken.saved.surfaces, pending: pending),
            for: key,
            on: target.hostId, immediate: true)
        }
        if shown {
          if firstDraft.isEmpty {
            firstDraft = previousDraft
            firstPending = pending
            let restoredEnd = (previousDraft as NSString).length
            firstCaret = restoredEnd
            firstMoveCaret = restoredEnd
          }
          if attachments === activeFirstAttachments { attachments?.putBack(taken) }
        } else if !free {
          if !taken.records.isEmpty { requestHost.removeAttachments(taken.records) }
        } else if firstDraftTarget == target {
          restoreFirstDraft(for: target)
        }
      }
    }
  }
}

/// When the computer is asked about a first message without an answer: once there is one, and again
/// each time the computer is back.
private struct FirstSendCheck: Hashable {
  let pending: PendingSend?
  let connected: Bool
}

/// Keeps an empty chat's draft as it changes, and asks the computer whether it still holds the
/// attachments of one put back.
private struct FirstDraftKeeper: ViewModifier {
  let text: String
  let attachments: DraftAttachments?
  let keep: () -> Void

  func body(content: Content) -> some View {
    content
      .onChange(of: text) { keep() }
      .onChange(of: attachments?.saved.items) { keep() }
      .onChange(of: attachments?.sharedFiles) { keep() }
      .task(id: attachments.map(ObjectIdentifier.init)) { await attachments?.confirmRestored() }
  }
}

// MARK: - 共享 Bot 对话头部上下文与停靠栏组件

/// What a Bot's chat hands to the session screen and its composer.
struct BotChatHeaderContext {
  let bot: BotView
  let host: HostModel
  let head: BotHeaderState
  var chatCeiling: BotGrantLevel = .full
  var isOutsideGroup = false
  var hasNewElsewhere = false
  /// The chats button's menu.
  let chats: (BotChatList) -> [PopItem]
  let onOpenAbout: () -> Void
  let onQuickDispatch: () -> Void
  let onOpenProjects: () -> Void
  let onOpenEntries: () -> Void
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
      .holdsAnswers(item.id, chosen: selectedId, answeredHere: { asks.answeredHere(itemId: $0) }) {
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

/// Closes in-session find whenever a Bot chat switches chats, Bots, computers, or leaves the screen.
private struct BotChatFindLifecycleModifier: ViewModifier {
  let host: HostModel
  let sessionId: String?

  @Environment(AppModel.self) private var app
  @State private var lifecycle = BotChatFindLifecycle()

  private var activeTarget: RunningNowSessionKey? {
    guard let sessionId, !sessionId.isEmpty else { return nil }
    return RunningNowSessionKey(hostId: host.id, sessionId: sessionId)
  }

  func body(content: Content) -> some View {
    content
      .onAppear {
        closeFind(on: lifecycle.update(hostId: host.id, sessionId: sessionId))
      }
      .onChange(of: activeTarget, initial: true) { _, next in
        closeFind(on: lifecycle.update(hostId: next?.hostId ?? host.id, sessionId: next?.sessionId))
      }
      .onDisappear {
        closeFind(on: lifecycle.leave())
      }
  }

  private func closeFind(on target: RunningNowSessionKey?) {
    guard let target else { return }
    let targetHost = target.hostId == host.id ? host : app.host(target.hostId)
    targetHost?.session(target.sessionId).finding = false
  }
}

private extension View {
  func trackBotChatFindLifecycle(host: HostModel, sessionId: String?) -> some View {
    modifier(BotChatFindLifecycleModifier(host: host, sessionId: sessionId))
  }
}
