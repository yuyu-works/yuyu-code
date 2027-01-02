import Observation
import SwiftUI
import YuyuKit
import os

/// A session open on screen: the device's copy of its thread, kept current by patches.
@Observable
final class SessionModel {
  unowned let host: HostModel
  let id: String
  /// Each change is followed by `threadChanged`, which reads again what it touched.
  private(set) var thread: ThreadState? {
    didSet {
      if session != thread?.session { session = thread?.session }
      let swarm = thread?.swarm != nil
      if hasSwarm != swarm { hasSwarm = swarm }
      let members = thread?.swarm?.members ?? []
      if swarmMembers != members { swarmMembers = members }
    }
  }
  /// The thread's session, kept apart from its entries: a view that reads this is drawn again when
  /// the session changes, not for each piece of a reply.
  private(set) var session: SessionView?
  /// The thread carries a swarm's state.
  private(set) var hasSwarm = false
  private var swarmMembers: [SwarmMember] = []

  var boardWork: SessionBoardWork {
    SessionBoardWork(
      id: id, summary: { host.summary($0) }, index: host.homeIndex,
      tasks: session?.id == id ? session?.background ?? [] : [],
      connected: host.signal == .online, connecting: host.boardConnecting, loaded: host.boardListReady,
      listCached: host.cachedAt != nil, listGap: host.gaps[.sessions] != nil, sessionCached: cachedAt != nil,
      retryingSnapshot: retryingSnapshot, sessionMatches: session?.id == id,
      hasSwarm: hasSwarm, swarmMembers: swarmMembers, watched: host.screens.isWatched(id),
      needsRead: needsRead, awaitingSnapshot: awaitingSnapshot)
  }

  /// The first decision that holds the session up until the user makes it.
  private(set) var waitingDecision: DecisionEntry?
  /// How many rows the thread has.
  private(set) var rowCount = 0
  /// Whether earlier turns in the loaded thread are waiting to materialize their rows on demand.
  private(set) var hasWaitingRows = false
  /// The thread's last entry says something went wrong.
  private(set) var endsInError = false
  /// The thread's entries in order and its rows, by turn: a batch makes again only the rows of the
  /// turns it changed.
  @ObservationIgnored private var turns = SessionModel.turns(hidesHandOuts: false)
  /// Whether the rows leave out the calls that hand a job out, as in the Personal Agent's chats.
  @ObservationIgnored private var hidesHandOuts = false
  /// What the screen compares of the entries from one change to the next.
  private(set) var mark = EntriesMark()
  /// The thread's requests waiting for the user, oldest first, without the workflow cards.
  private(set) var requests: [OpenRequest] = []
  /// The thread's latest plan.
  private(set) var latestPlan: TurnPlan?
  /// The messages of the user's in the thread, of any kind.
  private(set) var userMessages = 0
  /// The thread has a message the composer's history can bring back.
  private(set) var hasSentMessages = false
  /// The thread has a call of a workflow tool, whose cards the host keeps.
  private(set) var callsWorkflow = false
  /// Own user prompt IDs after the latest agent switch that are eligible for Edit from here.
  private(set) var editableOwnPromptIds: Set<String> = []
  /// ID of the latest non-steered user entry in the thread.
  private(set) var lastTurnUserId: String?
  /// ID of the latest `turn_end` entry in the thread.
  private(set) var lastTurnEndId: String?
  /// The entry the latest turn's rows begin at.
  private(set) var latestTurnStartId: String?
  /// Turn ends a message steered in after them, which leaves no empty reply to speak of. Each is
  /// found from the turn before the one that message starts.
  private(set) var overtakenEndIds: Set<String> = []
  /// The empty replies whose Retry is on its way, by their turn end, and why one did not go.
  private(set) var retryingReplies: Set<String> = []
  private(set) var retryFailures: [String: String] = [:]
  /// What the running turn does, as its status line says it.
  private(set) var runActivity = RunActivity()
  /// What the thread's rows read of the session, kept apart from the thread so that a streaming
  /// reply or a changed option does not redraw every row.
  private(set) var origin: SessionOrigin?
  private(set) var agentId: String?
  private(set) var projectPath: String?
  private(set) var status: SessionStatus?
  private(set) var firstEntryId: String?
  /// The session's summary on its host, which the host hands over when it changes.
  private(set) var summary: SessionSummary?
  /// What the rows read of the summary and the parent's, each set only when it changes, since the
  /// summary changes with about every step: the folder it works in, its worktree's when it has one,
  /// which the thread's view does not carry.
  private(set) var folder: String?
  /// The session's pull request.
  private(set) var pr: PullRequestRef?
  /// The agent of the session that started this one, else this session's own.
  private(set) var parentAgentId: String?
  /// Values the user just chose for the session's options, shown until the host's session holds
  /// them too, so a switch moves under the finger instead of waiting for the computer.
  private(set) var pendingOptions: [String: ConfigValue] = [:]
  /// Optimistic provider selection while `sessions.setProvider` is in flight; outer nil means none in flight.
  private(set) var optimisticProvider: SessionProviderView?? = nil
  /// Staged provider target for `sessions.switchAgent` (handoff or cross-agent switch).
  var switchProvider: SessionProviderArg? = nil
  /// Notice banner state for an active next-turn or handoff provider switch.
  private(set) var providerSwitchNotice: SessionProviderNotice? = nil
  /// Monotonic counter guarding optimistic provider state against stale responses.
  @ObservationIgnored private var providerSwitchToken = 0
  /// When this device saw the thread's tool calls start and end.
  @ObservationIgnored private(set) var toolTimes = ToolTimes()
  /// When the thread shown was last current, while it is not live: the time this device saved it,
  /// for a thread drawn from the cache, or when the connection dropped. Nil once the host's
  /// snapshot has replaced it.
  private(set) var cachedAt: Date?
  private(set) var failure: String?
  private(set) var retryingSnapshot = false
  /// Where the host's earlier entries end, while it has some before the first one here.
  private(set) var older: Int?
  /// Counts the times the thread was replaced as a whole, by a snapshot or a saved copy, as
  /// against patched or given earlier entries.
  private(set) var threadGeneration = 0
  /// Monotonic counter incremented when disk-backed `.file` media in this session should revalidate.
  /// Only views rendering `.file` media observe this property.
  private(set) var mediaGeneration: UInt64 = 0
  @ObservationIgnored private var mediaRefreshTask: Task<Void, Never>?
  /// The host's earlier page is on its way.
  private(set) var loadingOlder = false
  /// Steps whose whole entry is being read, and those whose read failed.
  private(set) var readingWhole: Set<String> = []
  private(set) var wholeFailed: Set<String> = []
  /// Per-row expand/collapse overrides for tool steps and multi-step work groups; kept
  /// `@ObservationIgnored` at the container level so toggling one row invalidates only that row.
  @ObservationIgnored private let disclosures = SessionDisclosureStore()
  var draft = "" {
    didSet { if draft != oldValue { keepDraft() } }
  }
  /// What goes with the draft.
  let attachments: DraftAttachments
  @ObservationIgnored var appliedShares: Set<UUID> = []
  /// The send of the draft that got no answer, which the same message sent again goes on from; kept
  /// as long as the draft holds something.
  @ObservationIgnored private var pendingSend: PendingSend?
  /// Asks the computer whether that send arrived.
  @ObservationIgnored private var sendCheck: Task<Void, Never>?
  /// The agent that send switches to.
  @ObservationIgnored private var pendingSwitch: String?
  /// 队列立即发送协调器，确保在途期间防止连点重复派发，并在失败时保留队列条目。
  let queueSend = QueueSendNowCoordinator()
  /// Coordinates editing queued prompts back into the composer without dropping non-text payloads.
  let queueEdit = QueueEditCoordinator()
  /// Locally tracked optimistic queued prompts awaiting host `session.patches` reconciliation.
  private(set) var optimisticQueue = OptimisticQueue()
  /// Optimistic local queue reorder state cleared as soon as the host queue or session changes.
  private var optimisticQueueReorder = OptimisticQueueReorder()
  /// Tracks dismissal and optimistic in-flight suppression for the composer's next-message guess.
  private(set) var suggestionState = PromptSuggestionState()
  /// The values chosen for the agent picked to take over, such as its model, and whether it sums
  /// up the earlier conversation first.
  var switchOptions: [String: ConfigValue] = [:]
  var switchSummarize = false
  /// A held agent switch sent to the host, waiting for the session event to confirm it before
  /// draining another held message.
  @ObservationIgnored private var awaitingHeldSwitch: SessionDraft.Held.Switch?
  @ObservationIgnored private var heldBaseProvider: SessionProviderView?
  @ObservationIgnored private var heldConfig: [ConfigOption] = []
  /// The last request that failed, said over the composer or the dock until it is closed.
  var actionFailure: ActionFailure?
  /// Tracks whether an older host rejected direct `bot_work` approval with `restricted` without a usable fallback.
  var botWorkDirectRestricted = false
  /// A session forked from this one, to open.
  var forked: String?
  /// The pictures and videos the viewer shows over the conversation.
  var viewing: MediaTarget?
  /// Another agent picked to take over with the next message, between turns. It stays until the
  /// switch is undone or the thread shows it made.
  private(set) var switchingTo: String?
  /// The computer made the switch, which the thread here does not show yet.
  private(set) var switched = false
  /// A passage of a reply the user is answering, shown over the reply box until it is sent.
  var replyQuote: String?
  /// A message to scroll to once the thread is on screen, as a search hit opens it: its entry and
  /// its position in the thread.
  var revealOnOpen: (entryId: String, pos: Int)?
  /// Entry ID briefly highlighted after jumping from a completion notification or routing receipt.
  private(set) var highlightedEntryId: String?
  @ObservationIgnored private var pendingDeliverableReveal: DeliverableReveal?
  @ObservationIgnored private var highlightClearTask: Task<Void, Never>?
  /// The model menu is asked to open on its agents, as a notice's Switch agent does.
  var choosingAgent = false
  /// A report the agent drafted, open in Report a problem to change before it goes.
  var reportDraft: ReportDraft?
  /// A short word at the top of the page that something was done, such as a copy.
  private(set) var flashed: Flash?
  /// What is picked and written so far for the requests in the dock.
  let requestDrafts = RequestDrafts()
  /// The request the dock shows, by its id; the oldest waiting when nil or answered.
  var dockPage: String?
  /// The dock gave way to the composer for a reply, until the requests change.
  var replyingInstead = false {
    didSet { if replyingInstead { dockChosen = nil } }
  }
  /// The request the user turned the dock to.
  private(set) var dockChosen: String?
  /// What the user did with the dock of a waiting step, in a step's session.
  var stepDock = StepDockChoice()
  /// The composer has the keyboard.
  var composing = false
  /// Asks the composer to take the keyboard, with the caret at the end; it clears it once done.
  var focusComposer = false
  /// What another part of the app wrote into the empty draft, for the user to send or change.
  private(set) var prefilled: String?
  /// The draft is that, as it was written.
  var draftIsPrefilled: Bool { !draft.isEmpty && draft == prefilled }

  func prefill(_ text: String) {
    prefilled = text
    draft = text
    focusComposer = true
  }

  /// Session info's sheet, opened from the tray's place/status items or the title menu.
  var infoOpen = false
  /// The side chat's sheet.
  var sideChatOpen = false

  private var botChat: BotChat? {
    if let botId = session?.bot?.botId ?? summary?.bot?.botId {
      return host.bot(botId)?.chat(forSessionId: id)
    } else {
      // Older hosts may omit the session's Bot reference.
      return host.bots.lazy.compactMap { $0.chat(forSessionId: self.id) }.first
    }
  }

  var syncingGroupPermissions: Bool {
    host.state.isConnected && !host.botsLoadedLive && session?.origin == .botMain && botChat?.isOutsideGroup == true
  }

  var offersBotSideChat: Bool {
    guard let session, session.origin == .botMain, session.sideChat != nil else { return false }
    return session.offersBotSideChat(in: botChat?.kind)
  }

  /// An empty question opens the sheet without asking the host.
  var sideQuestion: String? {
    guard let session else { return nil }
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      ComposerSendRoute.isSideQuestion(
        trimmedText: text, hasSideChat: session.sideChat != nil, sessionCommands: session.commands),
      // Preserve the existing "/btw question" shortcut outside personal Bot chats.
      text.hasPrefix("/btw ") || offersBotSideChat
    else { return nil }
    return String(text.dropFirst(4)).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// The list of sent messages in the composer's place.
  var historyOpen = false
  /// A passage of a reply the next side question is about.
  var sideQuote: String?
  /// The find bar over the thread.
  var finding = false
  /// Comments on passages of replies, sent with the next message.
  var comments: [PassageComment] = []
  /// True while `sessions.rewind` is in flight, preventing duplicate Edit from here requests.
  private(set) var rewinding = false
  /// True while `sessions.putBack` is in flight, disabling the Put back button.
  private(set) var puttingBack = false
  /// Pending Edit from here confirmation facts presented as a sheet on `SessionScreen`.
  var pendingEditFacts: EditFromFacts?
  /// The messages the computer has not answered, oldest first: those written while it was being
  /// reached again, which go in order once it is back, and those on their way.
  private(set) var held: [HeldMessage] = [] {
    didSet { keepDraft() }
  }
  /// Messages awaiting a receipt after a relaunch. Never drain them as an offline queue.
  private(set) var unconfirmed: [HeldMessage] = []
  @ObservationIgnored private var arrivalCheck: Task<Void, Never>?
  @ObservationIgnored private var sideSends: [HeldMessage] = []

  /// Active drain task for `sendHeld`, cancelled when the session is forgotten.
  @ObservationIgnored private var drainHeldTask: Task<Void, Never>?

  /// Those of `held` to say over the box: the others are in the thread, in the optimistic queue,
  /// or only just went.
  var heldCards: [HeldMessage] { held.filter(\.showsInHeldCards) }

  /// The message that hands the session to `switchingTo`, until the computer answers it. The
  /// switch cannot be changed meanwhile.
  var handover: HeldMessage? { held.first { $0.switchTo != nil } }

  /// The thread's entries in order.
  var entries: [ThreadEntry] {
    access(keyPath: \.entries)
    return turns.entries
  }

  /// The conversation as its rows draw it.
  var items: [ConversationItem] {
    access(keyPath: \.items)
    return turns.rows
  }

  /// The requests waiting for the user, oldest first, a workflow card the host keeps at its call.
  var openRequests: [OpenRequest] {
    let cards = SuggestionCards.of(host, session: id)
    guard !cards.cards.isEmpty else { return requests }
    // The dock holds only the cards after the last message of the user's.
    let entries = entries
    let start = (entries.lastIndex { if case .user = $0 { true } else { false } }).map { $0 + 1 } ?? 0
    let tail = Array(entries[start...])
    let open = Dictionary(
      cards.waiting(in: tail).map { ($0.tool.id, $0.card) }, uniquingKeysWith: { first, _ in first })
    guard !open.isEmpty else { return requests }
    let before = requests.count - tail.count { OpenRequest($0) != nil }
    return Array(requests.prefix(before))
      + tail.compactMap { entry in
        if case .tool(let tool) = entry, let card = open[tool.id] { return .suggestion(card) }
        return OpenRequest(entry)
      }
  }

  /// 需要在会话底部 dock 展示的待处理请求，排除已在消息流内直接作答的提问卡片。
  var dockRequests: [OpenRequest] {
    openRequests.filter { !$0.answeredInline }
  }

  /// The request the dock shows: the one paged to while it waits, else the oldest.
  var dockRequest: OpenRequest? {
    let open = dockRequests
    // A request that holds the turn goes before one that does not, such as the folder's card.
    return open.first { $0.id == dockPage } ?? open.first { !$0.calm } ?? open.first
  }

  /// Pages the dock by `by` requests, wrapping at the ends.
  func turnDock(_ by: Int) {
    let open = dockRequests
    guard open.count > 1 else { return }
    let at = open.firstIndex { $0.id == dockRequest?.id } ?? 0
    dockPage = open[((at + by) % open.count + open.count) % open.count].id
    dockChosen = dockPage
  }

  /// The dock shows `id` now. Moved on by itself, it no longer shows what the user chose, even when
  /// that one comes back.
  func dockShows(_ id: String?) {
    if id != dockChosen { dockChosen = nil }
  }

  /// Takes the user back from the composer to the request that waits.
  func returnToDock() {
    replyingInstead = false
  }

  let elicitationLinks = ElicitationLinks()

  /// The requests of the dock answered on this device a moment ago.
  @ObservationIgnored private var ownAnswers = OwnAnswers()

  func answeredInDock(_ id: String) { ownAnswers.note(id, at: Date.now.timeIntervalSinceReferenceDate) }

  func answeredHere(_ id: String) -> Bool { ownAnswers.has(id, at: Date.now.timeIntervalSinceReferenceDate) }

  /// Sends the answers to this session's requests; failures show on the session's page.
  var answerer: RequestAnswerer {
    RequestAnswerer(
      host: host, sessionId: id,
      failed: { [weak self] in self?.fail($0) },
      isOpenRequest: { [weak self] in self?.isOpenRequest(requestId: $0) ?? false },
      currentRequest: { [weak self] id in self?.requests.first { $0.id == id } }
    )
  }

  struct Flash: Identifiable, Equatable {
    let id = UUID()
    let text: String
  }

  @ObservationIgnored private var seq = 0
  /// 本地挂起中的乐观发送气泡队列，待主机回声后无感原位替换或失败时撤回。
  @ObservationIgnored private var optimisticSends = OptimisticSendQueue()
  /// Logical tick captured when `reconnecting()` begins before `HostModel` requests a reconnect snapshot.
  @ObservationIgnored private var pendingReconnectSnapshotTick: UInt64?
  /// Batches that wait for a snapshot, or for a thread that is not live to be live again.
  @ObservationIgnored private var early: [PatchBatch] = []
  /// The thread went stale only because the connection dropped, so a resumed session makes it
  /// live again.
  @ObservationIgnored private var droppedLive = false
  /// A snapshot is on its way, so batches wait for it instead of applying to the thread shown,
  /// which may be behind them.
  private var awaitingSnapshot = false
  /// The snapshot being read, which another ask for one waits for.
  @ObservationIgnored private var opening: Task<Bool, Never>?
  /// Monotonic counter invalidating superseded snapshot loads across rapid session switches and reconnects.
  @ObservationIgnored private var readGeneration = 0
  @ObservationIgnored private var gap = SessionPatchGap()
  @ObservationIgnored private var snapshotRetry: Task<Void, Never>?
  /// The thread missed patches while no screen showed it, so it is read again before it is shown,
  /// and patches meanwhile are dropped.
  private var needsRead = false
  /// The claim a tap holds on the session until its screen appears, so the thread is asked for at
  /// the tap instead of after the screen's first layout.
  @ObservationIgnored private var tapClaim: UUID?
  /// When the session was last tapped, for the time it took to show.
  @ObservationIgnored private var tappedAt: ContinuousClock.Instant?
  /// From the tap to the first frame that draws the live thread, for Instruments.
  @ObservationIgnored private var firstFrame: OSSignpostIntervalState?
  /// The session's screens alive, in front or under a screen pushed over them; while one is, the
  /// thread stays.
  @ObservationIgnored private var screensAlive = 0

  init(host: HostModel, id: String) {
    self.host = host
    self.id = id
    attachments = DraftAttachments(host: host, kept: true)
    summary = host.summary(id)
    mirrorSummary()
    // Here rather than when the screen appears, so its first frame is the saved thread.
    drawCached()
    if let stored = host.savedDraft(id, opening: true) {
      movingDraftContent = true
      let saved = attachments.restore(stored)
      appliedShares = Set(saved.appliedShares ?? [])
      let options = runsWith
      held = saved.held.map { HeldMessage(saved: $0, in: id, options: options, host: host) }
      if let switchTo = handover?.switchTo { pick(switchTo) }
      unconfirmed = saved.sending.map { HeldMessage(saved: $0, in: id, options: options, host: host) }
      pendingSend = saved.pending
      draft = saved.text
      movingDraftContent = false
      if saved.pending?.unsure == true { actionFailure = .unsure(host.unsureWords) }
    }
    attachments.changed = { [weak self] in self?.keepDraft() }
    attachments.persistSharedDraft = { [weak self] in await self?.persistDraftNow() ?? false }
    checkPendingSend()
    checkUnconfirmed()
  }

  private func currentSessionDraft() -> SessionDraft {
    let (items, surfaces) = attachments.saved
    let sending = unconfirmed + held.filter { $0.isSending && !$0.isPermissionNote } + sideSends
    return SessionDraft(
      text: draft, items: items, surfaces: surfaces, held: held.filter(\.isWaiting).map(\.saved),
      pending: pendingSend, appliedShares: appliedShares.isEmpty ? nil : Array(appliedShares),
      sending: sending.map(\.saved), sharedFiles: attachments.sharedFiles)
  }

  var canAdoptFirstDraft: Bool {
    host.botsLoadedLive && !host.wasRemoved && !movingDraftContent
      && draft.isEmpty && attachments.isEmpty && attachments.surfaces.isEmpty && comments.isEmpty
      && held.isEmpty && unconfirmed.isEmpty && sideSends.isEmpty && pendingSend == nil && !rewinding && !puttingBack
      && !queueEdit.isEditing
  }

  @ObservationIgnored private var movingDraftContent = false

  /// Adopt only the exact live chat. A placeholder main is not proof of a different chat's identity.
  func adoptFirstDraft(from target: BotFirstMessageTarget, store: DraftStore) -> Bool {
    guard !Task.isCancelled, canAdoptFirstDraft, target.hostId == host.id,
      let app = host.app, app.host(host.id) === host, app.draftStore === store, app.lock.canProcessShares,
      !host.removingEmptyMainChats.contains(target.botId),
      let chat = host.shareBot(target.botId)?.chat(id: target.chatId), !chat.archived, chat.sessionId == id,
      let saved = store.adoptFirstDraft(from: target, into: id)
    else { return false }
    movingDraftContent = true
    defer { movingDraftContent = false }
    attachments.restore(saved)
    appliedShares = Set(saved.appliedShares ?? [])
    draft = saved.text
    app.retryDeferredBotShares()
    return true
  }

  /// Keeps what the box holds and the messages held on disk, so they outlive the app.
  private func keepDraft(immediate: Bool = false) {
    guard !movingDraftContent else { return }
    if !hasDraftContent {
      pendingSend = nil
      appliedShares = []
    }
    host.keepDraft(currentSessionDraft(), for: id, immediate: immediate)
  }

  /// Saves the draft and held queue and waits until `DraftStore` writes them to disk.
  @discardableResult
  func persistDraftNow() async -> Bool {
    let snapshot = currentSessionDraft()
    guard await host.saveAndFlushDraft(snapshot, for: id) else { return false }
    return currentSessionDraft() == snapshot
  }

  /// Effective queue rendered in `ComposerQueue`, overlaying optimistic local queue entries and
  /// in-flight reorder previews onto `hostQueue` while filtering out items removed via `sessions.unqueue`.
  func displayedQueue(for hostQueue: [QueuedPrompt]) -> [QueuedPrompt] {
    let merged = optimisticQueue.merged(with: hostQueue)
    return optimisticQueueReorder.applying(to: merged, sessionId: id)
  }

  /// The session's agent by its harness's name, such as Claude Code for any of its accounts, or
  /// "the agent".
  var agentName: String { host.harnessName(summary?.agentId ?? agentId) }

  /// Whether this session has at least one completed or recorded user turn.
  var hasTurns: Bool { userMessages > 0 || older != nil }

  /// The picker and its actions must agree on the account while a cached thread is replaced.
  var activeSessionAgentId: String? {
    guard let current = session?.agentId ?? agentId else { return summary?.agentId }
    return AgentPanelSelection.activeSessionAgentId(
      sessionAgentId: current, summaryAgentId: summary?.agentId,
      isConnected: host.state.isConnected, isCachedThread: cachedAt != nil)
  }

  private var activeModelOption: ConfigOption? {
    guard session?.agentId == activeSessionAgentId else { return nil }
    return session?.config.first { $0.category == .model }
  }

  /// Authoritative provider recorded on the host for this session (nil when official).
  var baseProvider: SessionProviderView? {
    if activeSessionAgentId != session?.agentId { return summary?.provider }
    return session?.provider ?? summary?.provider
  }

  /// Effective provider shown in the composer chip and model sheet.
  var effectiveProvider: SessionProviderView? {
    if let switchingTo {
      if let switchProvider {
        if case .official = switchProvider, host.isOfficialDisabled(for: switchingTo) {
          return host.defaultProviderView(for: switchingTo)
        }
        return switchProvider.view
      }
      if switchingTo != activeSessionAgentId {
        return host.defaultProviderView(for: switchingTo)
      }
      return nil
    }
    return AgentProviderRouting.resolveEffectiveProvider(
      optimistic: optimisticProvider,
      pendingProvider: activeSessionAgentId == session?.agentId ? session?.pendingProvider : nil,
      localSwitch: providerSwitchNotice?.target,
      sessionProvider: baseProvider
    )
  }

  /// The session's options as the controls show them: the host's, with the values just chosen
  /// and dynamic reasoning effort resolved when a custom provider is active.
  var config: [ConfigOption] {
    var shown = session?.config ?? []
    if !pendingOptions.isEmpty {
      shown = shown.map { option in
        guard let value = pendingOptions[option.id] else { return option }
        return option.applyingOptimisticPick(value)
      }
    }
    guard let currentAgentId = session?.agentId ?? agentId else { return shown }
    return host.served(
      shown, by: effectiveProvider, agentId: currentAgentId, picks: pendingOptions,
      reportedOn: switchingTo == nil ? baseProvider : nil)
  }

  /// The host's summary of this session changed.
  func summaryChanged(_ next: SessionSummary?) {
    if summary != next { summary = next }
    mirrorSummary()
  }

  /// Copies what the rows read of the summary and of the parent's, each only when it changed.
  private func mirrorSummary() {
    let folder = summary?.folder ?? projectPath
    if self.folder != folder { self.folder = folder }
    if pr != summary?.pr { pr = summary?.pr }
    let parent = session?.parentId.flatMap { host.summary($0)?.agentId } ?? session?.agentId
    if parentAgentId != parent { parentAgentId = parent }
  }

  /// What changed of the thread, so that only what it touched is read again.
  private enum ThreadChange {
    /// Replaced as a whole, reset or truncated.
    case whole
    /// Earlier entries put before the others.
    case prepended
    /// The thread this device saved, whose earlier turns wait for their rows.
    case saved
    /// A fresh host snapshot whose earlier turns materialize rows lazily as the user scrolls up.
    case snapshot
    /// Entries changed or added at the end, by id; none when only the session changed.
    case entries(Set<String>)
  }

  private static func turns(hidesHandOuts: Bool) -> ThreadTurns<ConversationItem, TurnFacts> {
    ThreadTurns(
      starts: { entry in
        // A card's answer draws no message, so it starts no turn of rows.
        if case .user(let user) = entry { user.approval != true } else { false }
      },
      make: { entries, runState in
        let items = ConversationItem.build(entries, runState: runState, hidesHandOuts: hidesHandOuts)
        return (items, TurnFacts(entries))
      },
      facts: { TurnFacts($0) })
  }

  /// Reads again what a change of the thread touched: the rows of the turns it changed, and what is
  /// worked out of the entries and the session, each set only when it changed.
  private func threadChanged(_ change: ThreadChange) {
    if let thread { toolTimes.observe(thread) } else { toolTimes = ToolTimes() }
    // The rows are made again as a whole when the chat turns out to be the Personal Agent's.
    let hides = thread.map { $0.session.origin == .botMain && host.isPersonalBot($0.session.bot?.botId ?? "") } ?? false
    let remade = hides != hidesHandOuts
    if remade {
      hidesHandOuts = hides
      turns = Self.turns(hidesHandOuts: hides)
    }
    let interval = Signposts.session.beginInterval("Build rows", id: Signposts.session.makeSignpostID())
    let lastRunState = session?.turnRunState ?? .idle
    let changed =
      switch (change, thread) {
      case (.entries(let ids), let thread?) where !remade:
        (!ids.isEmpty || lastRunState != turns.lastTurnRunState)
          && turns.update(thread, changed: ids, lastTurnRunState: lastRunState)
      case (.saved, let thread?), (.snapshot, let thread?):
        readLazy(thread, lastTurnRunState: lastRunState)
      case (.whole, let thread?):
        readWhole(thread, lastTurnRunState: lastRunState)
      default:
        turns.read(thread, lastTurnRunState: lastRunState)
      }
    Signposts.session.endInterval("Build rows", interval)
    if changed {
      if case .prepended = change { entriesChanged(edit: false) } else { entriesChanged(edit: true) }
    } else if hasWaitingRows != (turns.waiting > 0) {
      hasWaitingRows = turns.waiting > 0
    }
    if origin != session?.origin { origin = session?.origin }
    let agentChanged = agentId != session?.agentId
    if agentChanged {
      agentId = session?.agentId
      choosingAgent = false
    }
    if projectPath != session?.projectPath { projectPath = session?.projectPath }
    let turned = status != session?.status
    if turned { status = session?.status }
    let providerChanged = heldBaseProvider != baseProvider
    if providerChanged { heldBaseProvider = baseProvider }
    let configChanged = heldConfig != (session?.config ?? [])
    if configChanged { heldConfig = session?.config ?? [] }
    if let waiting = awaitingHeldSwitch, let session,
      waiting.matches(agentId: session.agentId, provider: baseProvider)
    {
      awaitingHeldSwitch = nil
    }
    // Written only when it changed: the composer reads it, and would be drawn again for each piece of
    // a reply.
    var suggestion = suggestionState
    suggestion.observe(suggestion: session?.suggestion, isActivelyRunning: session?.isActivelyRunning ?? false)
    if suggestionState != suggestion { suggestionState = suggestion }
    if let queue = session?.queue { queueEdit.reconcileQueue(queue) }
    mirrorSummary()
    // A value the host now holds or has queued as pending needs no holding here.
    if !pendingOptions.isEmpty, let config = session?.config {
      for option in config {
        guard let held = pendingOptions[option.id] else { continue }
        if (held == option.value && option.pending == nil) || option.matchesPending(held) {
          pendingOptions[option.id] = nil
        }
      }
    }
    if let notice = providerSwitchNotice, notice.mode == .sameProtocol, session?.isActivelyRunning == true {
      providerSwitchNotice = nil
    }
    let kept = turns.turns
    let run = RunActivity(
      turns.entries, active: { kind in kept.reduce(0) { $0 + $1.facts.active[kind, default: 0] } },
      subagents: { kept.flatMap(\.facts.subagents) }, waits: session?.status == .awaitingPermission)
    if runActivity != run { runActivity = run }
    // A held message may wait for the turn to end or for a prior switch to update the session.
    if (turned || agentChanged || providerChanged || configChanged), cachedAt == nil,
      held.first?.switchTo != nil
    {
      sendHeld()
    }
  }

  /// Tells the views that read the entries and the rows, and works out again what they hold.
  private func entriesChanged(edit: Bool) {
    #if DEBUG
      let probeStart = Speed2Probe.threadCpuMs()
      defer {
        let elapsed = max(0, Speed2Probe.threadCpuMs() - probeStart)
        Speed2Probe.update {
          $0.entriesChangedCalls += 1
          $0.entriesChangedCpuMs += elapsed
          if elapsed > $0.entriesChangedMaxMs { $0.entriesChangedMaxMs = elapsed }
        }
      }
    #endif
    withMutation(keyPath: \.entries) {}
    withMutation(keyPath: \.items) {}
    let entries = turns.entries
    let lastUserID: String? = if case .user(let user) = entries.last { user.id } else { nil }
    mark = EntriesMark(
      changes: mark.changes + 1, edits: mark.edits + (edit ? 1 : 0), count: entries.count, rows: turns.rows.count,
      lastUserID: lastUserID)
    if rowCount != turns.rows.count { rowCount = turns.rows.count }
    let waitingRows = turns.waiting > 0
    if hasWaitingRows != waitingRows { hasWaitingRows = waitingRows }
    if firstEntryId != entries.first?.id { firstEntryId = entries.first?.id }
    #if DEBUG
      let mergeStart = Speed2Probe.threadCpuMs()
    #endif
    let summary = ThreadEntrySummary.merge(turns.turns) { $0.facts.entrySummary }
    #if DEBUG
      let mergeElapsed = max(0, Speed2Probe.threadCpuMs() - mergeStart)
      Speed2Probe.update { $0.entriesChangedSummaryCpuMs += mergeElapsed }
    #endif
    if waitingDecision != summary.waitingDecision { waitingDecision = summary.waitingDecision }
    let failed = if case .notice(let notice) = entries.last { notice.severity == .error } else { false }
    if endsInError != failed { endsInError = failed }
    let facts = turns.turns.map(\.facts)
    let requests = facts.flatMap(\.requests)
    if self.requests != requests {
      self.requests = requests
      if requests.isEmpty && botWorkDirectRestricted {
        botWorkDirectRestricted = false
      }
    }
    if latestPlan != summary.latestPlan { latestPlan = summary.latestPlan }
    let users = facts.reduce(0) { $0 + $1.users }
    if userMessages != users { userMessages = users }
    let sent = facts.contains { $0.sent }
    if hasSentMessages != sent { hasSentMessages = sent }
    let workflow = facts.contains { $0.callsWorkflow }
    if callsWorkflow != workflow { callsWorkflow = workflow }
    if editableOwnPromptIds != summary.editableOwnPromptIds {
      editableOwnPromptIds = summary.editableOwnPromptIds
    }
    if lastTurnUserId != summary.lastTurnUserId { lastTurnUserId = summary.lastTurnUserId }
    if lastTurnEndId != summary.lastTurnEndId { lastTurnEndId = summary.lastTurnEndId }
    let latestStart = turns.turns.last.map { entries[$0.entries.lowerBound].id }
    if latestTurnStartId != latestStart { latestTurnStartId = latestStart }
    if overtakenEndIds != summary.overtakenEndIds { overtakenEndIds = summary.overtakenEndIds }
    // 当会话中出现已授予的 SSH 访问租约时，按需触发一次租约快照拉取以精确显示「撤销」按钮。
    if host.state.isConnected, summary.hasActiveSshLease {
      let sessionId = id
      Task { [weak host] in
        await host?.ensureSshLeasesLoaded(for: sessionId)
      }
    }
    resolveDeliverableRevealIfReady()
  }

  /// A finished job whose result is to be shown once the thread and the host's requests have it.
  private struct DeliverableReveal {
    var requestId: String?
    var handoffId: String?
    /// The receipt was shown meanwhile, as when the thread kept on the phone ends before the result.
    var showedReceipt = false
    let until = Date.now.addingTimeInterval(20)
  }

  /// Scrolls to the result card of a finished Bot job and highlights it for a moment, or its
  /// receipt until the result is there.
  func revealDeliverable(requestId: String?, handoffId: String? = nil) {
    let requestId = requestId?.isEmpty == false ? requestId : nil
    let handoffId = handoffId?.isEmpty == false ? handoffId : nil
    guard requestId != nil || handoffId != nil else { return }
    pendingDeliverableReveal = DeliverableReveal(requestId: requestId, handoffId: handoffId)
    resolveDeliverableRevealIfReady()
  }

  /// Also called when the host's requests change: a notification names the request, and only the
  /// requests say which hand-off's result that is.
  func resolveDeliverableRevealIfReady() {
    guard let pending = pendingDeliverableReveal else { return }
    guard pending.until > .now else {
      pendingDeliverableReveal = nil
      return
    }
    let entries = turns.entries
    if let result = PersonalAgentHelpers.resultEntryId(
      forRequestId: pending.requestId, handoffId: pending.handoffId, requests: host.botRequests, in: entries)
    {
      pendingDeliverableReveal = nil
      reveal(entryId: result)
    } else if !pending.showedReceipt,
      let receipt = PersonalAgentHelpers.deliverableEntryId(
        forRequestId: pending.requestId, handoffId: pending.handoffId, requests: host.botRequests, in: entries)
    {
      pendingDeliverableReveal?.showedReceipt = true
      reveal(entryId: receipt)
    }
  }

  func reveal(entryId: String) {
    let pos = turns.rows.firstIndex { $0.id == entryId } ?? max(0, turns.rows.count - 1)
    revealOnOpen = (entryId: entryId, pos: pos)
    highlightedEntryId = entryId
    highlightClearTask?.cancel()
    highlightClearTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2.2))
      guard !Task.isCancelled else { return }
      if self?.highlightedEntryId == entryId {
        self?.highlightedEntryId = nil
      }
    }
  }

  /// The session was tapped and its screen is on its way: the host is asked for it now, under a
  /// claim of the tap's own that the screen takes over, or that lapses if it never comes.
  func prefetch() {
    tappedAt = .now
    if let firstFrame { Signposts.session.endInterval("First frame", firstFrame) }
    firstFrame = Signposts.session.beginInterval("First frame", id: Signposts.session.makeSignpostID())
    guard tapClaim == nil else { return }
    let claim = UUID()
    tapClaim = claim
    host.screens.appear(claim, sessionId: id)
    Task { await load() }
    Task {
      try? await Task.sleep(for: .seconds(10))
      releaseTap(claim)
    }
  }

  private func releaseTap(_ claim: UUID) {
    guard tapClaim == claim else { return }
    tapClaim = nil
    host.screens.disappear(claim)
  }

  /// `screen` shows this session; each screen that does holds its own watch on it.
  func appear(_ screen: UUID) async {
    host.screens.appear(screen, sessionId: id)
    host.retryMissingSessionList()
    host.screenChanged(id)
    if let tapClaim { releaseTap(tapClaim) }
    if thread == nil { drawCached() }
    let generationBeforeLoad = threadGeneration
    await load()
    // Re-entering a session whose thread is still live does not trigger `readSnapshot`, so
    // invalidate here once to ensure any overwritten disk files revalidate via `length: 0`.
    if threadGeneration == generationBeforeLoad {
      invalidateSessionMedia(immediate: true)
    }
    // What was held when the app last ran, or while no screen showed the session, goes now.
    if cachedAt == nil { sendHeld() }
    await attachments.confirmRestored()
  }

  /// Marks disk-backed `.file` media in this session stale and notifies mounted media views to
  /// revalidate (debounced for bursts of tool completions, or immediate on session entry/snapshot).
  func invalidateSessionMedia(immediate: Bool = false) {
    MediaLoading.invalidateSession(hostId: host.id, sessionId: id)
    if immediate {
      bumpMediaGeneration()
    } else {
      scheduleMediaRefresh()
    }
  }

  /// Notifies mounted `.file` media views to revalidate after an external/host-wide invalidation.
  func bumpMediaGeneration() {
    mediaRefreshTask?.cancel()
    mediaRefreshTask = nil
    mediaGeneration &+= 1
  }

  private func scheduleMediaRefresh() {
    mediaRefreshTask?.cancel()
    mediaRefreshTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(180))
      guard !Task.isCancelled, let self else { return }
      self.mediaRefreshTask = nil
      self.mediaGeneration &+= 1
    }
  }

  /// The screen drew the live thread for the first time since the tap.
  func drewLive() {
    guard let tappedAt, thread != nil, cachedAt == nil else { return }
    self.tappedAt = nil
    if let firstFrame { Signposts.session.endInterval("First frame", firstFrame) }
    firstFrame = nil
    let ms = (ContinuousClock.now - tappedAt) / .milliseconds(1)
    Logger.timing.notice("session \(self.id, privacy: .private) shown in \(Int(ms)) ms")
    #if DEBUG
      SessionBench.firstFrameMs = ms
    #endif
  }

  /// Draws the session this device just started, with its first message, until the host's
  /// snapshot replaces it.
  func started(_ summary: SessionSummary, config: [ConfigOption], prompt: [UserContent]) {
    guard thread == nil, let first = try? ThreadState(started: summary, config: config, prompt: prompt, at: .now)
    else { return }
    thread = first
    threadChanged(.whole)
    threadGeneration += 1
    cachedAt = .now
  }

  /// Draws the thread this device saved, until the host's snapshot replaces it. Only its latest
  /// turns get their rows at once, so opening a long session is not held up making rows the screen
  /// does not show; earlier turns materialize on demand as the user scrolls up or jumps to an entry.
  private func drawCached() {
    #if DEBUG
      let started = ContinuousClock.now
      defer { SessionBench.savedThreadMs = (ContinuousClock.now - started) / .milliseconds(1) }
    #endif
    guard let cached = host.cachedThread(id), let saved = try? ThreadState(cached: cached) else { return }
    thread = saved
    threadChanged(.saved)
    threadGeneration += 1
    cachedAt = cached.savedAt
  }

  /// The latest entries of a cached or freshly opened snapshot whose turns get their rows at once.
  private static let entriesAtOnce = 30

  /// Reads a thread with rows for its latest turns, pulling in earlier turns until there are more
  /// rows than the screen first draws so initial presentation renders only the visible tail.
  private func readLazy(
    _ thread: ThreadState, lastTurnRunState: TurnRunState, minEntries: Int = SessionModel.entriesAtOnce
  ) -> Bool {
    let changed = turns.read(thread, rowsForLast: minEntries, lastTurnRunState: lastTurnRunState)
    while turns.waiting > 0, turns.rows.count <= SessionScreen.firstDrawn { turns.makeRows(turns: 1) }
    return changed
  }

  /// Re-reads the thread after a structural change while preserving the lazy window whenever
  /// earlier turns are still waiting for their rows.
  private func readWhole(_ thread: ThreadState, lastTurnRunState: TurnRunState) -> Bool {
    if turns.waiting > 0, turns.waiting <= turns.turns.count {
      let materializedEntries = max(
        Self.entriesAtOnce,
        turns.entries.count - turns.turns[turns.waiting - 1].entries.upperBound
      )
      return readLazy(thread, lastTurnRunState: lastTurnRunState, minEntries: materializedEntries)
    }
    return turns.read(thread, lastTurnRunState: lastTurnRunState)
  }

  /// Materializes rows for earlier turns deferred during initial cache/snapshot load.
  /// Pass `atLeastRows` to bound main-thread work per scroll-up batch, or `nil` to materialize all
  /// remaining waiting turns (for example before jumping to a search or outline target).
  /// Returns the number of rows prepended ahead of the existing rows.
  @discardableResult
  func makeWaitingRows(atLeastRows targetRows: Int? = nil) -> Int {
    guard turns.waiting > 0 else { return 0 }
    let before = turns.rows.count
    if let targetRows {
      let target = max(1, targetRows)
      while turns.waiting > 0, turns.rows.count - before < target {
        turns.makeRows(turns: 1)
      }
    } else {
      turns.makeRows()
    }
    let added = turns.rows.count - before
    if rowCount != turns.rows.count { rowCount = turns.rows.count }
    let waitingRows = turns.waiting > 0
    if hasWaitingRows != waitingRows { hasWaitingRows = waitingRows }
    if added > 0 {
      withMutation(keyPath: \.items) {}
    }
    return added
  }

  /// The connection dropped at `date`, so the thread shown is no longer live.
  func dropped(at date: Date) {
    cancelSnapshotRetry()
    if awaitingSnapshot, opening == nil {
      // The grouped reopen will not install its snapshot after this disconnect.
      awaitingSnapshot = false
      gap.require(through: nil)
      needsRead = true
      early = []
    }
    guard thread != nil, cachedAt == nil, !needsRead else { return }
    cachedAt = date
    droppedLive = true
  }

  /// The host stopped sending patches for this session while it was off screen, so reopening it
  /// must watch and read a fresh snapshot, and any late patches meanwhile are ignored.
  func unwatched() {
    cancelOpening()
    needsRead = true
    droppedLive = false
    early = []
    heldBatches = []
  }

  /// The host kept the session through the drop: the thread is live again, and what it sends
  /// meanwhile applies on top.
  func resumed() {
    guard droppedLive else { return }
    droppedLive = false
    cachedAt = nil
    let held = early
    early = []
    apply(held)
  }

  /// Keep the target even when the notification races an open or the last screen just left.
  func resync(through required: Int? = nil) {
    if let required, thread != nil, cachedAt == nil, !needsRead, seq >= required { return }
    gap.require(through: required)
    needsRead = true
    droppedLive = false
    retryPendingResync()
  }

  func retryPendingResync(after delay: Duration = .zero) {
    guard gap.pending, !awaitingSnapshot, opening == nil, snapshotRetry == nil, host.screens.isOnScreen(id),
      host.state.isConnected
    else { return }
    snapshotRetry = Task { [weak self] in
      if delay > .zero { try? await Task.sleep(for: delay) }
      guard !Task.isCancelled, let self else { return }
      self.snapshotRetry = nil
      guard self.gap.pending, !self.awaitingSnapshot, self.opening == nil, self.host.screens.isOnScreen(self.id),
        self.host.state.isConnected
      else { return }
      if self.host.screens.isWatched(self.id), self.thread != nil {
        // Refresh an already open thread without asking the agent to load its history again.
        await self.read { model in try await model.host.client.snapshot(model.id) }
      } else {
        await self.load()
      }
    }
  }

  func disappear(_ screen: UUID) {
    host.screens.disappear(screen)
    if !host.screens.isOnScreen(id) {
      choosingAgent = false
      cancelSnapshotRetry()
    }
    host.screenChanged(id)
  }

  func screenMade() {
    screensAlive += 1
    attachments.didEnterSession()
  }

  func screenGone() {
    screensAlive = max(0, screensAlive - 1)
    // After the update that let the screen go.
    if screensAlive == 0 {
      attachments.didLeaveSession()
      host.scheduleReleaseThreads()
    }
  }

  /// Lets the thread go, and the rows made of it, while no screen holds the session, the host no
  /// longer sends it and no message still has to go; the draft stays. A screen that shows it again
  /// draws the copy saved on this device, then reads the host's.
  func releaseThread() {
    guard thread != nil, screensAlive == 0, opening == nil, !awaitingSnapshot, held.isEmpty else { return }
    attachments.didLeaveSession()
    host.settleThread(of: self)
    // The times this device saw its calls take, which no snapshot gives back.
    var times = toolTimes
    times.compact()
    thread = nil
    threadChanged(.whole)
    toolTimes = times
    older = nil
    cachedAt = nil
    droppedLive = false
    early = []
    heldBatches = []
    optimisticSends.clear()
    optimisticQueue.clear()
    optimisticQueueReorder.clear()
    pendingReconnectSnapshotTick = nil
    needsRead = true
  }

  /// Drops the conversation, which the host no longer lets this device see.
  func forget(because reason: ClosingReason) {
    cancelOpening()
    mediaRefreshTask?.cancel()
    mediaRefreshTask = nil
    MediaLoading.forgetSession(hostId: host.id, sessionId: id)
    drainHeldTask?.cancel()
    drainHeldTask = nil
    arrivalCheck?.cancel()
    arrivalCheck = nil
    sendCheck?.cancel()
    sendCheck = nil
    thread = nil
    threadChanged(.whole)
    cachedAt = nil
    droppedLive = false
    early = []
    heldBatches = []
    optimisticSends.clear()
    optimisticQueue.clear()
    optimisticQueueReorder.clear()
    pendingReconnectSnapshotTick = nil
    failure = reason.notice
  }

  /// Cancels any in-flight snapshot read and invalidates its generation so stale responses are ignored.
  func cancelOpening() {
    cancelSnapshotRetry()
    gap = SessionPatchGap()
    retryingSnapshot = false
    readGeneration += 1
    opening?.cancel()
    opening = nil
    awaitingSnapshot = false
  }

  private func cancelSnapshotRetry() {
    snapshotRetry?.cancel()
    snapshotRetry = nil
  }

  /// Watches and opens the session in one round trip, the watch first, so no batch after the
  /// snapshot is missed; earlier ones are dropped by seq. A thread kept from an earlier visit stays
  /// on screen meanwhile, though the batches that come now may be ahead of it. A thread still live
  /// and watched, as one left a moment ago, is current already and not read again.
  func load() async {
    if let opening {
      if await opening.value || gap.pending { return }
      guard !Task.isCancelled else { return }
    } else if thread != nil, cachedAt == nil, !awaitingSnapshot, !needsRead, host.screens.isWatched(id) {
      return
    }
    awaitingSnapshot = true
    let interval = Signposts.session.beginInterval("Open session", id: Signposts.session.makeSignpostID())
    #if DEBUG
      let started = ContinuousClock.now
    #endif
    await read { model in try await model.host.screens.watchAndOpen(model.id) }
    Signposts.session.endInterval("Open session", interval)
    #if DEBUG
      SessionBench.openSessionMs = (ContinuousClock.now - started) / .milliseconds(1)
    #endif
  }

  /// Reads the conversation again from a snapshot, once the session is watched. A read already on
  /// its way, as when a reconnect and the screen ask together, is waited for instead of asking
  /// again: its batches are checked by seq like any other.
  func open() async {
    if let opening {
      if await opening.value || gap.pending { return }
      guard !Task.isCancelled else { return }
    }
    await read { model in try await model.host.client.open(model.id) }
  }

  /// The connection was made again and the session is about to be watched and opened with the
  /// others on screen, so the batches that come from now on wait for its snapshot.
  func reconnecting() {
    // Patch sequences belong to the old host process and may restart from zero.
    cancelOpening()
    needsRead = true
    early = []
    awaitingSnapshot = true
    awaitingHeldSwitch = nil
    pendingReconnectSnapshotTick = optimisticQueue.currentTick
  }

  /// Takes the snapshot the reconnect read with its watch, or watches and reads the session again
  /// when it had none, as when its watch failed.
  func reopened(_ snapshot: Result<SessionSnapshot, any Error>?) async {
    guard let snapshot else {
      await load()
      if cachedAt == nil { sendHeld() }
      return
    }
    if let opening {
      if await opening.value {
        if cachedAt == nil { sendHeld() }
        return
      }
      guard !Task.isCancelled else { return }
    }
    await read(startedAt: 0) { _ in try snapshot.get() }
    if cachedAt == nil { sendHeld() }
  }

  private func read(startedAt: Int? = nil, _ snapshot: @escaping (SessionModel) async throws -> SessionSnapshot?) async
  {
    cancelSnapshotRetry()
    let start = startedAt ?? gap.generation
    readGeneration += 1
    let generation = readGeneration
    opening?.cancel()
    awaitingSnapshot = true
    let task = Task { [weak self] in
      guard let self else { return false }
      return await self.readSnapshot(snapshot, generation: generation, startedAt: start)
    }
    opening = task
    _ = await task.value
  }

  /// Whether a snapshot replaced the thread; nil from `read` means no screen shows the session any
  /// more, so it was not read.
  private func readSnapshot(
    _ read: (SessionModel) async throws -> SessionSnapshot?, generation: Int, startedAt start: Int
  ) async -> Bool {
    var reread = false
    let snapshotStartTick = pendingReconnectSnapshotTick ?? optimisticQueue.currentTick
    pendingReconnectSnapshotTick = nil
    defer {
      if readGeneration == generation {
        opening = nil
        awaitingSnapshot = false
        if gap.pending {
          early = []
          needsRead = true
          if reread {
            retryPendingResync()
          } else {
            droppedLive = false
            retryingSnapshot = true
            if cachedAt == nil { cachedAt = .now }
            let delay = gap.retryDelay()
            retryPendingResync(after: delay)
          }
        }
      }
    }
    do {
      let summaryVersion = host.summaryVersion(for: id)
      guard let snapshot = try await read(self) else {
        guard !Task.isCancelled, readGeneration == generation else { return false }
        needsRead = true
        early = []
        return false
      }
      guard !Task.isCancelled, readGeneration == generation else { return false }
      var thread = try await ThreadState.reading(snapshot)
      guard !Task.isCancelled, readGeneration == generation else { return false }
      let held = early
      early = []
      let applied = try thread.apply(held, after: snapshot.seq, partial: snapshot.older != nil)
      guard gap.covered(through: applied, startedAt: start) else {
        reread = start != gap.generation
        return false
      }
      seq = applied
      retryingSnapshot = false
      // Reconcile pending optimistic bubbles and queued prompts against the authoritative snapshot
      // so echoed/accepted items settle cleanly without duplicates while unsent ones stay visible.
      let claimedUserEntryIds = optimisticSends.reconcileSnapshot(&thread, ownDeviceId: ownDeviceId)
      let drainedQueuedIds = optimisticQueue.reconcileSnapshot(
        thread,
        snapshotStartTick: snapshotStartTick,
        earlyBatches: held,
        afterSeq: snapshot.seq,
        ownDeviceId: ownDeviceId,
        claimedUserEntryIds: claimedUserEntryIds
      )
      for drainedId in drainedQueuedIds {
        queueEdit.forget(drainedId)
      }
      optimisticQueueReorder.clear()
      self.thread = thread
      threadChanged(.snapshot)
      host.reconcileSessionSummary(from: thread.session, expectedVersion: summaryVersion)
      threadGeneration += 1
      invalidateSessionMedia(immediate: true)
      older = snapshot.older
      needsRead = false
      cachedAt = nil
      droppedLive = false
      failure = nil
      settleHeld()
      // It has every patch that came before the answer, so it is past the switch.
      if switched { clearSwitch() }
      host.saveThread(of: self)
      sendHeld()
      return true
    } catch is CancellationError {
      return false
    } catch let missing as PatchGap {
      guard !Task.isCancelled, readGeneration == generation else { return false }
      // A batch the host merged across the snapshot: start again from another one.
      reread = start != gap.generation || !gap.pending
      gap.require(through: missing.seq)
    } catch {
      guard !Task.isCancelled, readGeneration == generation else { return false }
      if !gap.pending, thread != nil || (error as? HostRequestError)?.code == "timeout" {
        gap.require(through: nil)
      }
      if needsRead { early = [] }
      if let words = host.words(for: error) { failure = words }
    }
    return false
  }

  /// Puts the host's page of entries before the first one here, once `ready` returns; false when
  /// none was read. The page is the host's own size, or `entries` back to the start of their turn.
  func loadOlder(
    entries: Int? = nil, ready: () async -> Void = {}, shouldInsert: @MainActor () -> Bool = { true },
    beforeInsert: @MainActor () -> Bool = { true }
  ) async -> Bool {
    guard let before = older, !loadingOlder, cachedAt == nil else { return false }
    let generation = threadGeneration
    loadingOlder = true
    defer { loadingOlder = false }
    let from = entries.map { max(0, before - $0) }
    guard var page = await readPage(before: before, from: from), threadGeneration == generation, shouldInsert()
    else { return false }
    pageEntries = Set(page.entries.compactMap { $0["id"]?.stringValue })
    await ready()
    let changed = pageEntryChanged
    pageEntries = []
    pageEntryChanged = false
    if changed {
      // One of its entries changed while it waited, which the thread could not take in.
      guard threadGeneration == generation, shouldInsert(), let again = await readPage(before: before, from: from)
      else { return false }
      page = again
    }
    // The reader may have turned around during either the wait or the second read.
    // Capture the reading position only at the last check, after any second read.
    guard threadGeneration == generation, shouldInsert(), beforeInsert() else { return false }
    return prepend(page, before: before)
  }

  /// Reads an earlier page. What the host sent before it, which may still wait for the scroll, is
  /// taken in first: the page has it already.
  private func readPage(before: Int, from: Int?) async -> OlderPage? {
    guard let page = try? await host.client.page(id, before: before, from: from) else { return nil }
    applyHeldBatches()
    return page
  }

  /// Puts an earlier page before the first entry, unless the thread was read again meanwhile.
  private func prepend(_ page: OlderPage, before: Int) -> Bool {
    guard var thread, older == before, cachedAt == nil else { return false }
    thread.prepend(page.entries)
    insertingAbove {
      self.thread = thread
      threadChanged(.prepended)
      older = page.older
    }
    return true
  }

  /// Reads back to the turn holding `pos` in one page, as a jump to a search hit needs; false when
  /// it is already here or nothing was read.
  func loadThrough(_ pos: Int) async -> Bool {
    guard let before = older, pos < before, !loadingOlder, cachedAt == nil else { return false }
    let generation = threadGeneration
    loadingOlder = true
    defer { loadingOlder = false }
    guard let page = await readPage(before: before, from: pos), threadGeneration == generation else { return false }
    return prepend(page, before: before)
  }

  /// Reads a step's whole entry, which the host sent with its long output, input or change left out,
  /// and puts it in place of the digest.
  func readWhole(_ entryId: String) async {
    guard !readingWhole.contains(entryId) else { return }
    readingWhole.insert(entryId)
    wholeFailed.remove(entryId)
    defer { readingWhole.remove(entryId) }
    guard let entry = try? await host.client.entry(id, entryId: entryId) else {
      wholeFailed.insert(entryId)
      return
    }
    guard var thread else { return }
    thread.replace(entry)
    self.thread = thread
    threadChanged(.entries([entryId]))
    host.saveThread(of: self)
  }

  /// A finger, or its momentum, moves the thread. What the host sends is then taken in a few times a
  /// second rather than as it comes, since each update costs the scroll a frame.
  @ObservationIgnored var isScrolling = false {
    didSet { if !isScrolling { applyHeldBatches() } }
  }
  /// The batches that wait while the thread scrolls.
  @ObservationIgnored private var heldBatches: [PatchBatch] = []
  /// The entries of an earlier page that was read and waits to be put in, and whether the host
  /// changed one of them since.
  @ObservationIgnored private var pageEntries: Set<String> = []
  @ObservationIgnored private var pageEntryChanged = false

  /// Takes in the batches the host sent, at once or a moment later while the thread scrolls.
  func receive(_ batches: [PatchBatch]) {
    guard isScrolling else {
      apply(batches)
      return
    }
    heldBatches += batches
    guard heldBatches.count == batches.count else { return }
    Task {
      try? await Task.sleep(for: .milliseconds(300))
      applyHeldBatches()
    }
  }

  private func applyHeldBatches() {
    guard !heldBatches.isEmpty else { return }
    let held = heldBatches
    heldBatches = []
    apply(held)
  }

  /// Applies the batches that came since the last pass together, so a backlog is one update.
  private func apply(_ batches: [PatchBatch]) {
    // A thread waiting for a snapshot holds incoming batches until the snapshot arrives, even if
    // it was previously unwatched, so batches emitted right after the new watch are not lost.
    if awaitingSnapshot {
      early.append(contentsOf: batches)
      return
    }
    if needsRead { return }
    // A thread that is not live waits for the snapshot that replaces it, as no thread does.
    guard let session, cachedAt == nil else {
      early.append(contentsOf: batches)
      return
    }
    guard batches.contains(where: { $0.seq > seq }) else { return }
    let interval = Signposts.session.beginInterval("Apply patches", id: Signposts.session.makeSignpostID())
    defer { Signposts.session.endInterval("Apply patches", interval) }
    do {
      let oldSeq = seq
      let previousHostQueue = session.queue
      let mayMutateDisk = batches.contains { batch in
        batch.seq > oldSeq
          && batch.patches.contains { patch in
            switch patch {
            case .entryAppendText, .entryAppendOutput, .sessionUpdate: false
            default: true
            }
          }
      }
      let previousEntries = mayMutateDisk ? updatedEntries(batches, after: oldSeq) : [:]
      // In place, since a second copy of a long thread would be made for each piece of a reply; a
      // patch that does not apply leaves the thread as it was.
      let result = try optimisticSends.apply(
        batches, after: seq, partial: older != nil, ownDeviceId: ownDeviceId, to: &thread!)
      seq = result.lastSeq
      var queue = optimisticQueue
      let drainedQueuedIds = queue.reconcilePatches(
        batches,
        after: oldSeq,
        previousHostQueue: previousHostQueue,
        currentHostQueue: self.session?.queue ?? [],
        sessionStatus: self.session?.status ?? session.status,
        ownDeviceId: ownDeviceId,
        claimedUserEntryIds: result.settledUserEntryIds
      )
      if optimisticQueue != queue { optimisticQueue = queue }
      for drainedId in drainedQueuedIds {
        queueEdit.forget(drainedId)
      }
      let hostUpdatedQueue = batches.contains { batch in
        batch.seq > oldSeq
          && batch.patches.contains { patch in
            switch patch {
            case .threadReset: true
            case .sessionUpdate(let changes): changes["queue"] != nil
            default: false
            }
          }
      }
      if hostUpdatedQueue {
        optimisticQueueReorder.clear()
      } else {
        let mergedIds = optimisticQueue.merged(with: self.session?.queue ?? []).map(\.id)
        optimisticQueueReorder.reconcile(sessionId: id, hostQueueIds: mergedIds)
      }
      if !pageEntries.isDisjoint(with: result.touchedIds) { pageEntryChanged = true }
      threadChanged(result.structural ? .whole : .entries(result.touchedIds))
      settleHeld()
      if mayMutateDisk,
        MediaThreadMutation.mayHaveMutatedMedia(
          previous: previousEntries, current: thread?.byId ?? [:], batches: batches, after: oldSeq)
      {
        invalidateSessionMedia(immediate: false)
      }
      host.saveThread(of: self)
    } catch {
      // A gap, as when something was dropped on the way, or a patch that does not apply: the
      // thread stays on screen until a snapshot replaces it.
      resync(through: batches.map(\.seq).max())
    }
  }

  /// The entries the batches after `seq` update, as they are before those apply.
  private func updatedEntries(_ batches: [PatchBatch], after seq: Int) -> [String: ThreadEntry] {
    var entries: [String: ThreadEntry] = [:]
    for batch in batches where batch.seq > seq {
      for case .entryUpdate(let id, _) in batch.patches { entries[id] = thread?.byId[id] }
    }
    return entries
  }

  /// 当前设备在主机上的配对标识，用于区分本机回声与跨设备消息。
  private var ownDeviceId: String? { host.app?.deviceId }

  /// 查询工具/思考步骤是否处于展开状态（按 entryId 持久记忆且仅订阅当前行状态）。
  func isToolExpanded(_ entryId: String, defaultOpen: Bool) -> Bool {
    disclosures.isToolExpanded(entryId, defaultOpen: defaultOpen)
  }

  /// 切换指定工具/思考步骤的展开与折叠状态并按 entryId 记住。
  func toggleToolExpanded(_ entryId: String, defaultOpen: Bool) {
    disclosures.toggleToolExpanded(entryId, defaultOpen: defaultOpen)
  }

  /// 查询多步骤工作组是否展开（按组 ID 持久记忆且仅订阅当前组状态）。
  func isWorkExpanded(_ workId: String) -> Bool {
    disclosures.isWorkExpanded(workId)
  }

  /// 切换多步骤工作组展开与折叠状态。
  func toggleWorkExpanded(_ workId: String) {
    disclosures.toggleWorkExpanded(workId)
  }

  /// 立即在当前线程末尾追加一条本地乐观发送气泡，返回其唯一本地 ID。
  private func appendOptimistic(content: [UserContent], steered: Bool = false) -> String? {
    guard var current = thread,
      let item = try? optimisticSends.enqueue(content: content, steered: steered, into: &current)
    else { return nil }
    thread = current
    threadChanged(.entries([item.id]))
    return item.id
  }

  /// 撤回指定 ID 的乐观发送气泡（发送 RPC 失败或转入排队队列时调用）。
  @discardableResult
  private func rollbackOptimistic(_ optimisticId: String?) -> Bool {
    guard let optimisticId else { return false }
    if optimisticSends.rollback(id: optimisticId, from: &thread) {
      threadChanged(.whole)
      return true
    }
    return false
  }

  /// What the batches after `seq` changed of the thread.
  private static func change(of batches: [PatchBatch], after seq: Int) -> ThreadChange {
    var ids: Set<String> = []
    for batch in batches where batch.seq > seq {
      for patch in batch.patches {
        switch patch {
        case .entryAdd(let entry): if let id = entry["id"]?.stringValue { ids.insert(id) }
        case .entryAppendText(let id, _), .entryAppendOutput(let id, _), .entryUpdate(let id, _): ids.insert(id)
        case .sessionUpdate: continue
        case .threadReset, .threadTruncate: return .whole
        }
      }
    }
    return .entries(ids)
  }

  // MARK: Actions

  private func run(_ action: @escaping () async throws -> Void) {
    Task {
      do { try await action() } catch { fail(error) }
    }
  }

  /// Says why a request failed over the bottom of the page; `notSent` when it was a message, which
  /// is back in the box.
  func fail(_ error: any Error, notSent: Bool = false) {
    fail(host.words(for: error), notSent: notSent)
  }

  func fail(_ words: String?, notSent: Bool = false) {
    guard let words else { return }
    actionFailure = ActionFailure(words: words, notSent: notSent)
  }

  // MARK: Sends without an answer

  /// What the session's own settings decide of how a message in it runs.
  private var runsWith: String {
    let values = (session?.config ?? []).map { option in
      JSONValue.array([.string(option.id), (pendingOptions[option.id] ?? option.value)?.json ?? .null])
    }
    let decides: [JSONValue] = [
      "queue", .string(session?.agentId ?? agentId ?? ""),
      .string(baseProvider.map { "\($0.providerId)/\($0.model)" } ?? ""), .array(values),
    ]
    return PendingSend.fingerprint(decides)
  }

  /// The same for a message that switches agents.
  private static func runsWith(_ target: SessionDraft.Held.Switch) -> String {
    let decides: [JSONValue] = [
      "switch", .string(target.agentId), .object(target.options.mapValues(\.json)), .bool(target.summarize),
      target.provider.map { .array([$0.json]) } ?? .null,
    ]
    return PendingSend.fingerprint(decides)
  }

  /// The box as it is now, by the fingerprint a send of it has.
  private var draftMessage: String {
    PendingSend.message(
      text: draft, attachments: attachments.items.map { $0.record?.id ?? $0.id.uuidString },
      surfaces: attachments.surfaces.map(\.token), comments: comments)
  }

  /// Check the original request IDs only on this session's host. A timeout leaves the
  /// record intact for the next connection.
  private func checkUnconfirmed() {
    guard host.state.isConnected, !unconfirmed.isEmpty, arrivalCheck == nil else { return }
    let asked = unconfirmed
    let client = host.client
    arrivalCheck = Task { [weak self, weak host] in
      defer { if !Task.isCancelled { self?.arrivalCheck = nil } }
      var fates: [(HeldMessage, PendingSend.Fate)] = []
      for message in asked {
        guard let self, message.send.scope == id, !Task.isCancelled else { return }
        guard let fate = await message.send.fate(with: client) else { break }
        fates.append((message, fate))
      }
      guard let self, let host, !Task.isCancelled, !host.wasRemoved else { return }
      for (message, fate) in fates.reversed() where unconfirmed.contains(where: { $0.id == message.id }) {
        switch fate {
        case .arrived:
          attachments.finishShares(message.taken.uploadedShares)
          unconfirmed.removeAll { $0.id == message.id }
          keepDraft(immediate: true)
        case .missing, .unknown:
          putBackUnconfirmed(message, missing: fate == .missing)
        }
      }
    }
  }

  func putBackUnconfirmed(_ message: HeldMessage, missing: Bool = false) {
    guard !host.wasRemoved, let at = unconfirmed.firstIndex(where: { $0.id == message.id }) else { return }
    unconfirmed.remove(at: at)
    putBack([message], because: HostRequestError(code: "host_restarted", message: ""))
    if missing {
      actionFailure = ActionFailure(
        words: String(shown: "\(host.displayName) never got this message, so it's back in the box."),
        notSent: true)
    }
  }

  /// Asks the computer whether the draft's send without an answer arrived, from the start when it
  /// is asked already, as once the computer is back.
  private func checkPendingSend() {
    sendCheck?.cancel()
    sendCheck = nil
    guard let pending = pendingSend, pending.unsure else { return }
    let client = host.client
    sendCheck = Task { [weak self] in
      let arrived = await pending.confirm(
        with: client, isCurrent: { self?.pendingSend?.requestId == pending.requestId })
      guard arrived, !Task.isCancelled else { return }
      self?.sendArrived(pending)
    }
  }

  /// The draft's message had arrived: the draft goes if it still is what was sent, and stays as it
  /// is otherwise.
  private func sendArrived(_ pending: PendingSend) {
    guard pendingSend?.requestId == pending.requestId else { return }
    let untouched = attachments.isReady && draftMessage == pending.message
    pendingSend = nil
    if actionFailure?.unsure == true { actionFailure = nil }
    if let pendingSwitch, pendingSwitch == switchingTo { cancelSwitch() }
    pendingSwitch = nil
    if untouched {
      attachments.sent()
      comments = []
      draft = ""
    }
    keepDraft(immediate: true)
  }

  /// 当前是否已有队列消息“立即发送”请求在途。
  var isSendingQueuedNow: Bool { queueSend.isSending }

  /// Whether a queued prompt edit (`sessions.unqueue`) is currently in flight.
  var isEditingQueued: Bool { queueEdit.isEditing }

  /// Queued prompt IDs currently locked by an in-flight `sessions.sendNow` or `sessions.unqueue`
  /// edit request and therefore neither movable nor crossable by sibling reorders.
  var lockedQueueItemIds: Set<String> {
    var locked: Set<String> = []
    if let sendingId = queueSend.inFlightItemId { locked.insert(sendingId) }
    if let editingId = queueEdit.inFlightItemId { locked.insert(editingId) }
    return locked
  }

  /// 输入框是否包含草稿内容（非空白文本、附件或批注评论，包含尚未上传完成的附件）。
  var hasDraftContent: Bool {
    let hasText = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return hasText || !attachments.isEmpty || !comments.isEmpty
  }

  /// Whether the draft can go: text or attachments, every attachment added, to a live thread that
  /// is not being handed to another agent, rewinding, putting back, or editing a queued item.
  var canSend: Bool {
    !syncingGroupPermissions && !rewinding && !puttingBack && !queueEdit.isEditing && hasDraftContent
      && attachments.isReady && (cachedAt == nil || host.signal.isBusy) && handover?.isSending != true
  }

  /// The send action can arrive before the editor reports the deletion of a mention.
  private func refreshDraftMentions() -> Bool {
    attachments.keepMentions(in: draft)
    return hasDraftContent
  }

  /// Empties the box for a message, keeping unsent tray attachments when `attachmentDisposition`
  /// is `.preserveTrayAttachments` and optionally carrying the picked agent switch.
  private func take(
    switching: Bool = false,
    attachmentDisposition: PermissionDenyAttachmentDisposition = .takeAll,
    textOverride: String? = nil,
    options: String? = nil
  ) -> HeldMessage {
    // The caller immediately puts this message into held. Saving the empty box before then
    // would remove a shared original that the message still owns.
    movingDraftContent = true
    defer { movingDraftContent = false }
    let before = pendingSend
    let raw = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let taking = attachments.take(disposition: attachmentDisposition)
    let pendingMessage = PendingSend.message(
      text: draft, attachments: taking.records, surfaces: taking.saved.surfaces.map(\.token), comments: comments)
    let target = switching ? (handover?.switchTo ?? picked) : nil
    let send = PendingSend.next(
      after: before, scope: id, message: pendingMessage, options: options ?? target.map(Self.runsWith) ?? runsWith)
    let message = HeldMessage(
      text: textOverride ?? raw,
      taken: taking,
      comments: comments,
      switchTo: target,
      restoreText: textOverride == nil ? nil : raw,
      send: send)
    pendingSend = nil
    draft = ""
    comments = []
    return message
  }

  /// Puts messages back into the box, ahead of anything written since.
  private func putBack(_ messages: [HeldMessage], because error: (any Error)? = nil) {
    movingDraftContent = true
    held.removeAll { gone in messages.contains { $0.id == gone.id } }
    for message in messages.reversed() {
      let restored = message.restoreText ?? message.text
      if !restored.isEmpty {
        draft = SessionDraft.text(restored, aheadOf: draft)
      }
      attachments.putBack(message.taken, restored: message.restored)
      comments = message.comments + comments
      if let switchTo = message.switchTo, switchingTo == nil { pick(switchTo) }
    }
    movingDraftContent = false
    if messages.contains(where: \.restored) {
      Task { await attachments.confirmRestored() }
    }
    guard let error else {
      keepDraft(immediate: true)
      return
    }
    if let primary = messages.first, messages.count == 1 {
      pendingSend = primary.send.failed(with: error)
      pendingSwitch = primary.switchTo?.agentId
      keepDraft(immediate: true)
      // One that never left the phone this time may still have arrived the time before.
      if PendingSend.mayHaveArrived(error)
        || (primary.again && (error as? HostRequestError)?.code == "offline")
      {
        actionFailure = .unsure(host.unsureWords)
      } else {
        fail(error, notSent: true)
      }
      checkPendingSend()
    } else {
      keepDraft(immediate: true)
      fail(error, notSent: true)
    }
  }

  /// Current next-message suggestion eligible to display, accounting for dismissal and in-flight
  /// sends.
  var activeSuggestion: String? {
    suggestionState.visible(from: session?.suggestion)
  }

  /// Hides the current next-message suggestion on this device until the host emits a new one.
  func dismissSuggestion() {
    suggestionState.dismiss(current: session?.suggestion)
  }

  /// Fills the composer with `text` and sends it immediately via the standard send pipeline.
  func sendSuggestion(_ text: String, runningMode: RunningSendMode? = nil) {
    guard !rewinding, !puttingBack, !queueEdit.isEditing else { return }
    guard !syncingGroupPermissions, let accepted = PromptSuggestion.acceptedText(text) else { return }
    draft = accepted
    send(runningMode: runningMode)
  }

  /// The session's active agent status from the host's agent list, if known.
  var currentAgent: AgentStatus? {
    guard let id = session?.agentId ?? agentId else { return nil }
    return host.agents.first { $0.id == id }
  }

  /// Whether the session's active agent supports steering messages into a running turn.
  var supportsSteering: Bool {
    currentAgent?.capabilities?.steering == true
  }

  /// Whether this session currently accepts Edit from here requests.
  var canEditSession: Bool {
    guard host.state.isConnected, cachedAt == nil else { return false }
    guard session?.heldOutside != true, summary?.worktree?.state != "gone" else { return false }
    return Rewind.canEditSession(session, agent: currentAgent, archived: host.isArchived(id))
  }

  /// Whether `entryId` can be edited from right now.
  func canEditFrom(_ entryId: String) -> Bool {
    !rewinding && !puttingBack && canEditSession && editableOwnPromptIds.contains(entryId)
  }

  /// Returns the last turn's user entry ID when `turnEndId` is the latest turn end and that user
  /// message can be edited from.
  func canEditCancelledTurn(turnEndId: String) -> String? {
    guard turnEndId == lastTurnEndId, let userId = lastTurnUserId, canEditFrom(userId) else { return nil }
    return userId
  }

  /// Starts Edit from here for `entryId`: rewinds immediately when trivial, or presents the
  /// confirmation sheet with the affected turns, work, files, and prompt cache facts.
  func requestEditFrom(_ entryId: String) {
    guard !rewinding, !puttingBack, canEditSession, let thread else { return }
    guard let facts = Rewind.facts(in: entries, session: thread.session, agent: currentAgent, entryId: entryId)
    else { return }
    if facts.needsConfirmation {
      pendingEditFacts = facts
    } else {
      editFromMessage(entryId)
    }
  }

  /// Rewinds the session to before `entryId`, saving the current composer draft on the host for
  /// Put back and prepending the rewound message above what the composer already holds.
  func editFromMessage(_ entryId: String) {
    guard !rewinding, !puttingBack else { return }
    guard host.state.isConnected else {
      fail(host.words(for: HostRequestError(code: "offline", message: "")))
      return
    }
    pendingEditFacts = nil
    actionFailure = nil
    let draftSnapshot = currentDraftContent()
    rewinding = true
    Task {
      defer { rewinding = false }
      do {
        let content = try await host.client.rewind(id, entryId: entryId, draft: draftSnapshot)
        let payload = Rewind.extractDraftPayload(from: content)
        draft = Rewind.prependMessage(SessionMentionDraft.draft(from: payload.text), to: draft)
        attachments.prependRestored(attachments: payload.attachments, surfaces: payload.surfaces)
        replyingInstead = false
        focusComposer = true
      } catch is CancellationError {
        return
      } catch {
        let reason = host.words(for: error) ?? error.localizedDescription
        fail(String(localized: "Could not edit from here: \(reason)"))
      }
    }
  }

  /// Restores turns set aside by Edit from here and restores the composer draft saved before it,
  /// preserving any text, comments, attachments, or mentions added while Put back was in flight.
  func putBackRewound() {
    guard !puttingBack, !rewinding else { return }
    guard host.state.isConnected else {
      fail(host.words(for: HostRequestError(code: "offline", message: "")))
      return
    }
    actionFailure = nil
    let snapshot = PutBackDraftSnapshot(
      text: draft,
      commentIds: Set(comments.map(\.id)),
      attachmentIds: Set(attachments.items.map(\.id)),
      surfaceTokens: Set(attachments.surfaces.map(\.token))
    )
    puttingBack = true
    Task {
      defer { puttingBack = false }
      do {
        let returned = try await host.client.putBack(id)
        let payload = Rewind.extractDraftPayload(from: returned)
        let nextDraft = Rewind.reconcilePutBackDraft(
          restored: SessionMentionDraft.draft(from: payload.text),
          draftAtStart: snapshot.text,
          currentDraft: draft
        )
        attachments.replaceRestored(
          attachments: payload.attachments,
          surfaces: payload.surfaces,
          preserving: snapshot
        )
        comments = Rewind.reconcilePutBackComments(
          current: comments,
          commentIdsAtStart: snapshot.commentIds,
          id: \.id
        )
        if draft != nextDraft {
          draft = nextDraft
        }
      } catch is CancellationError {
        return
      } catch {
        let reason = host.words(for: error) ?? error.localizedDescription
        fail(String(localized: "Could not put back: \(reason)"))
      }
    }
  }

  private func currentDraftContent() -> [UserContent] {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let message = Self.commentedMessage(comments, host.namingSessions(in: text))
    return (message.isEmpty ? [] : [.text(message)]) + attachments.content
  }

  /// Sends the draft and its attachments. While a turn is running, respects `runningMode` (or the
  /// device's stored `RunningSendMode` preference when nil), falling back to queueing when the
  /// active agent does not support steering.
  func send(runningMode: RunningSendMode? = nil) {
    guard canSend, let session else { return }
    actionFailure = nil
    if let question = sideQuestion {
      sideChatOpen = true
      if question.isEmpty {
        draft = ""
        keepDraft(immediate: true)
        return
      }
      // The attachments stay in the box, since a side question takes none.
      let asked = PendingSend.next(
        after: pendingSend, scope: id, message: PendingSend.message(text: draft), options: "side")
      let side = HeldMessage(text: draft, send: asked)
      sideSends.append(side)
      pendingSend = nil
      draft = ""
      keepDraft(immediate: true)
      let hold = suggestionState.beginSend(current: session.suggestion)
      Task {
        do {
          try await host.client.sideAsk(id, question: question, requestId: asked.requestId)
          sideSends.removeAll { $0.id == side.id }
          keepDraft(immediate: true)
          suggestionState.endSend(hold, failed: false)
        } catch {
          suggestionState.endSend(hold, failed: true)
          sideSends.removeAll { $0.id == side.id }
          putBack([side], because: error)
        }
      }
      return
    }

    guard refreshDraftMentions() else { return }
    let running = session.isActivelyRunning
    let route = ComposerSendRoute.resolve(
      isActivelyRunning: running,
      isWaitingBackground: session.isWaitingBackground,
      hasComments: !comments.isEmpty && switchingTo == nil,
      runningMode: runningMode ?? RunningSendMode.current(),
      supportsSteering: supportsSteering
    )
    let follow: Follow =
      if case .queueAndSteer = route { .steer } else { .wait }
    let switching = handover != nil || (switchingTo != nil && !switched)
    post(take(switching: switching), then: follow)
  }

  private func recordQueued(_ itemId: String?, message: HeldMessage) {
    guard let itemId else { return }
    queueEdit.recordQueued(itemId: itemId, snapshot: message.queuedSnapshot)
  }

  /// What becomes of a message the computer queued behind the running turn.
  private enum Follow {
    case wait
    /// It goes into the turn.
    case steer
    /// It goes into the turn where the agent can take it; otherwise the turn stops and it is next.
    case sendNow
  }

  /// Sends a message, or keeps it on the phone while the computer is reached again, to go as typed
  /// once it is back.
  private func post(
    _ message: HeldMessage,
    then follow: Follow = .wait
  ) {
    if !ComposerStagedSwitchRouting.shouldHoldSend(
      isConnected: host.state.isConnected,
      hasHeldMessages: held.contains(where: \.isWaiting),
      hasStagedSwitch: message.switchTo != nil,
      isActivelyRunning: session?.isActivelyRunning == true,
      isWaitingBackground: session?.isWaitingBackground == true
    ) {
      start(message, then: follow)
    } else {
      held.append(message)
      keepDraft(immediate: true)
      sendHeld()
    }
  }

  /// Sends a message, which stays in `held` until the computer answers. It shows in the thread at
  /// once where it starts a turn or goes into one, or in the optimistic queue when queued behind a
  /// running turn. Gives whether the computer took it.
  @discardableResult
  private func start(
    _ message: HeldMessage,
    then follow: Follow = .wait
  ) -> Task<Bool, Never> {
    let afterEntryId = thread?.order.last { !PendingOptimisticSend.isOptimistic(id: $0) }
    let content = message.content(on: host)
    let skipOptimistic = message.again || message.restored
    // Behind one still on its way it joins the queue.
    let isNext =
      session?.isActivelyRunning != true && optimisticSends.isEmpty
      && !held.contains(where: \.isSending)
    let bubble: String?
    let pendingQueueId: String?
    if skipOptimistic {
      bubble = nil
      pendingQueueId = nil
    } else if isNext || follow != .wait {
      bubble = appendOptimistic(content: content, steered: follow != .wait)
      pendingQueueId = nil
    } else if message.switchTo == nil {
      bubble = nil
      pendingQueueId =
        optimisticQueue.enqueue(content: content, comments: message.marker, in: thread).localId
    } else {
      bubble = nil
      pendingQueueId = nil
    }
    let going = track(message, bubble: bubble, pendingQueueId: pendingQueueId)
    keepDraft(immediate: true)
    let hold = suggestionState.beginSend(current: session?.suggestion)
    return Task {
      do {
        let queued = try await deliver(going, then: follow, afterEntryId: afterEntryId)
        suggestionState.endSend(hold, failed: false)
        if queued { rollbackOptimistic(going.bubble) }
        arrived(going)
        return true
      } catch {
        suggestionState.endSend(hold, failed: true)
        if let pendingQueueId = going.pendingQueueId { optimisticQueue.rollback(localId: pendingQueueId) }
        return refused(going, because: error)
      }
    }
  }

  /// Whether the message waits in the computer's queue, rather than in the thread.
  private func deliver(
    _ message: HeldMessage,
    then follow: Follow,
    afterEntryId: String?
  ) async throws -> Bool {
    guard !syncingGroupPermissions, message.taken.belongs(to: host.app?.account.signedInId.value) else {
      throw CancellationError()
    }
    let content = message.content(on: host)
    let requestId = message.send.requestId
    let skipOptimistic = message.again || message.restored
    if let target = message.switchTo {
      let result = try await host.client.sendHeld(
        id, content: content, comments: message.marker, requestId: requestId, to: target, step: step(for: target))
      switch result {
      case .switched:
        if !has(target) { awaitingHeldSwitch = target }
        return false
      case .queued(let itemId):
        if let itemId { recordQueued(itemId, message: message) }
        return itemId != nil
      }
    }
    // Through the queue, which sends at once when no turn runs and keeps their order.
    guard
      let itemId = try await host.client.queue(
        id, content: content, comments: message.marker, requestId: requestId)
    else {
      if let pendingQueueId = message.pendingQueueId { optimisticQueue.rollback(localId: pendingQueueId) }
      return false
    }
    recordQueued(itemId, message: message)
    do {
      switch follow {
      case .wait:
        if let pendingQueueId = message.pendingQueueId {
          optimisticQueue.confirm(
            localId: pendingQueueId,
            itemId: itemId,
            currentHostQueue: session?.queue ?? []
          )
        } else if !skipOptimistic {
          let wasUnsettled = message.bubble == nil ? true : rollbackOptimistic(message.bubble)
          if wasUnsettled {
            optimisticQueue.insertConfirmed(
              hostId: itemId,
              content: content,
              comments: message.marker,
              afterEntryId: afterEntryId,
              wasEmpty: afterEntryId == nil,
              currentHostQueue: session?.queue ?? [],
              currentThread: thread,
              ownDeviceId: ownDeviceId
            )
          }
        }
        return true
      case .steer: try await host.client.steer(id, itemId: itemId)
      case .sendNow: try await host.client.sendNow(id, itemId: itemId)
      }
      return false
    } catch {
      // One sent again may have left the queue already.
      if message.again { return false }
      // It is in the queue all the same, and goes when the turn ends.
      let wasUnsettled = message.bubble == nil ? true : rollbackOptimistic(message.bubble)
      if wasUnsettled {
        optimisticQueue.insertConfirmed(
          hostId: itemId,
          content: content,
          comments: message.marker,
          afterEntryId: afterEntryId,
          wasEmpty: afterEntryId == nil,
          currentHostQueue: session?.queue ?? [],
          currentThread: thread,
          ownDeviceId: ownDeviceId
        )
      }
      fail(error)
      return true
    }
  }

  /// Keeps a message that goes now in `held`, with where the thread was.
  private func track(
    _ message: HeldMessage,
    bubble: String? = nil,
    pendingQueueId: String? = nil
  ) -> HeldMessage {
    var message = message
    message.sent = thread.map { SentMark(in: $0) }
    if let at = held.firstIndex(where: { $0.id == message.id }) {
      message.delivery.beginSending(bubble: bubble, pendingQueueId: pendingQueueId, wasAlreadyHeld: true)
      held[at] = message
      return message
    }
    message.delivery.beginSending(bubble: bubble, pendingQueueId: pendingQueueId, wasAlreadyHeld: false)
    held.append(message)
    Task { [id = message.id] in
      try? await Task.sleep(for: .milliseconds(400))
      if let at = held.firstIndex(where: { $0.id == id }) { held[at].delivery.isLate = true }
    }
    return message
  }

  /// The computer has the message.
  private func arrived(_ message: HeldMessage) {
    guard held.contains(where: { $0.id == message.id }) else { return }
    attachments.finishShares(message.taken.uploadedShares)
    held.removeAll { $0.id == message.id }
    keepDraft(immediate: true)
    guard message.switchTo != nil else { return }
    switched = true
    settleSwitch()
  }

  /// A message did not go, or its answer was lost with the connection. True when the thread has it
  /// all the same.
  private func refused(_ message: HeldMessage, because error: any Error) -> Bool {
    guard let at = held.firstIndex(where: { $0.id == message.id }) else { return true }
    rollbackOptimistic(message.bubble)
    if error is HeldMessageWaits {
      held[at].delivery.returnToWaiting()
      held[at].sent = nil
      keepDraft(immediate: true)
      return false
    }
    switch (error as? HostRequestError)?.code {
    case "offline", "host_restarted":
      // It waits for the computer to be back. One the computer may have taken keeps where the
      // thread was, so that `sendHeld` looks for it first.
      held[at].delivery.returnToWaiting()
      if (error as? HostRequestError)?.code == "offline" { held[at].sent = nil }
      keepDraft(immediate: true)
    default:
      // What waits behind it was written to follow it.
      let back = held.filter { $0.id == message.id || $0.isWaiting }
      putBack(back, because: error)
    }
    return false
  }

  /// Lets go of the messages whose copies are in the thread now, whatever became of their answers.
  private func settleHeld() {
    let settled = optimisticSends.takeSettled()
    for message in held where message.bubble.map(settled.contains) == true { arrived(message) }
    settleSwitch()
  }

  func stop() { run { try await self.host.client.cancel(self.id) } }

  /// Whether Session info's Compact now can send `/compact` without touching composer state.
  var canCompactNow: Bool {
    guard let session else { return false }
    return CompactNow.check(
      isConnected: host.state.isConnected,
      isCached: cachedAt != nil,
      isActivelyRunning: session.isActivelyRunning,
      isWaitingBackground: session.isWaitingBackground,
      isRewinding: rewinding,
      isPuttingBack: puttingBack,
      isEditingQueue: queueEdit.isEditing,
      hasCompactCommand: session.commands.contains { $0.name == "compact" }
    ) == nil
  }

  /// Sends `/compact` directly without modifying the composer draft, attachments, comments, or
  /// staged agent switch. Returns an error message when blocked or rejected, or nil on success.
  @discardableResult
  func compactNow() async -> String? {
    let blocked = CompactNow.check(
      isConnected: host.state.isConnected,
      isCached: cachedAt != nil,
      isActivelyRunning: session?.isActivelyRunning == true,
      isWaitingBackground: session?.isWaitingBackground == true,
      isRewinding: rewinding,
      isPuttingBack: puttingBack,
      isEditingQueue: queueEdit.isEditing,
      hasCompactCommand: session?.commands.contains { $0.name == "compact" } == true
    )
    if let blocked {
      return switch blocked {
      case .offline:
        host.words(for: HostRequestError(code: "offline", message: ""))
          ?? String(shown: "This computer is offline.")
      case .running:
        String(shown: "Wait for the current turn to finish before compacting.")
      case .editingQueue:
        String(shown: "Finish editing before compacting.")
      case .unsupported:
        String(shown: "This agent doesn't support compacting.")
      }
    }
    do {
      try await CompactNow.send(sessionId: id, client: host.client)
      return nil
    } catch is CancellationError {
      return nil
    } catch {
      return host.words(for: error) ?? error.localizedDescription
    }
  }

  /// Sends the draft into the running turn where the agent can steer; otherwise the host stops the
  /// turn and sends it as the next one. Once queued, a failed steer leaves it in the queue.
  func sendIntoTurn() {
    guard canSend else { return }
    if switchingTo != nil || handover != nil {
      send()
      return
    }
    guard refreshDraftMentions() else { return }
    post(take(), then: .sendNow)
  }

  /// Denies the request in the dock with the draft as what to do instead: the denial first, then
  /// the words, sent into the turn the denial lets go on. An option that takes a note carries the
  /// text directly while preserving any unsent tray attachments in the composer.
  func deny(_ tool: ToolEntry) {
    guard canSend, let permission = tool.permission else { return }
    // Ensure the permission request shown on screen is still open before taking the draft or answering.
    guard
      openRequests.contains(where: {
        switch $0 {
        case .permission(let open): return open.permission?.requestId == permission.requestId
        case .botWorkUnshownEdit(let open): return open.permission?.requestId == permission.requestId
        default: return false
        }
      })
    else { return }
    guard refreshDraftMentions(),
      let plan = PermissionDenyPlan.resolve(
        permission: permission,
        draftText: draft,
        comments: comments,
        hasAttachments: !attachments.isEmpty || !attachments.surfaces.isEmpty
      )
    else { return }
    guard let finish = RequestStore.beginAnswer(host, id, plan.requestId) else { return }
    var taken = take(attachmentDisposition: plan.attachmentDisposition)
    // A note goes with the permission response. It has no message receipt to query or retry.
    taken.isPermissionNote = !plan.steersDraft
    let message = track(taken)
    keepDraft(immediate: true)
    let unusedMentionRecords = PermissionDenyPlan.unsentMentionRecordIdsToCleanUp(
      disposition: plan.attachmentDisposition,
      takenRecords: message.taken.attachmentRecords
    )
    Task {
      defer { finish() }
      do {
        try await host.client.respondToPermission(
          id, requestId: plan.requestId, optionId: plan.option.id, note: plan.note)
      } catch {
        putBack([message])
        fail(error, notSent: true)
        return
      }
      if !unusedMentionRecords.isEmpty {
        host.removeAttachments(unusedMentionRecords)
      }
      if plan.steersDraft { start(message, then: .sendNow) } else { arrived(message) }
    }
  }

  /// Drops a message held while the computer was away, and the attachments it added there.
  /// Messages currently awaiting host confirmation are not dropped mid-flight.
  func removeHeld(_ message: HeldMessage) {
    guard let index = held.firstIndex(where: { $0.id == message.id }), held[index].isWaiting else { return }
    held.remove(at: index)
    keepDraft(immediate: true)
    attachments.finishShares(message.taken.uploadedShares)
    host.removeAttachments(message.taken.records)
    if host.state.isConnected, cachedAt == nil { sendHeld() }
  }

  /// What a held message that switches does next, waiting while the thread is not live.
  private func step(for target: SessionDraft.Held.Switch) -> SessionDraft.Held.Switch.Step {
    guard cachedAt == nil, let session else { return .wait }
    return target.step(
      agentId: session.agentId, provider: baseProvider, config: session.config,
      isBusy: session.isActivelyRunning || session.isWaitingBackground,
      awaitingSwitch: awaitingHeldSwitch)
  }

  func isolateHeldShares(for accountId: String?) {
    restoreInterruptedVoice(for: accountId)
    guard held.contains(where: { !$0.taken.belongs(to: accountId) }) else { return }
    held.removeAll { !$0.taken.belongs(to: accountId) }
  }

  /// An open session model can outlive the sign-in. Changing the text on display is not an edit.
  func restoreInterruptedVoice(for accountId: String?) {
    guard let app = host.app, app.allHosts.contains(where: { $0 === host }),
      let restored = app.draftStore.reopenVoice(.session(id, on: host.id), for: accountId),
      currentSessionDraft() != restored.draft
    else { return }
    let wasMoving = movingDraftContent
    movingDraftContent = true
    let saved = attachments.restore(restored.draft)
    appliedShares = Set(saved.appliedShares ?? [])
    pendingSend = saved.pending
    held = saved.held.map { HeldMessage(saved: $0, in: id, options: runsWith, host: host) }
    unconfirmed = saved.sending.map { HeldMessage(saved: $0, in: id, options: runsWith, host: host) }
    draft = saved.text
    movingDraftContent = wasMoving
  }

  /// Sends what waits for the computer, oldest first. One whose answer was lost is looked for in
  /// the thread first, once that is read again, and goes only when it is not there.
  func sendHeld() {
    checkPendingSend()
    checkUnconfirmed()
    guard host.state.isConnected, drainHeldTask == nil, held.contains(where: \.isWaiting) else { return }
    drainHeldTask = Task {
      defer { drainHeldTask = nil }
      var taken: Set<String> = []
      while !Task.isCancelled, host.state.isConnected, !syncingGroupPermissions, let thread,
        let next = held.first(where: \.isWaiting)
      {
        guard next.taken.belongs(to: host.app?.account.signedInId.value) else { return }
        if let sent = next.sent {
          guard cachedAt == nil, !awaitingSnapshot, !needsRead else { return }
          switch sent.delivery(
            of: next.content(on: host), in: thread, whole: older == nil, ownDeviceId: ownDeviceId, taken: &taken)
          {
          case .arrived:
            arrived(next)
            if switched { clearSwitch() }
            await persistDraftNow()
            continue
          case .unknown:
            putBack([next], because: HostRequestError(code: "host_restarted", message: ""))
            await persistDraftNow()
            continue
          case .missing: break
          }
        }
        if let target = next.switchTo, step(for: target) == .wait { return }
        let sent = await start(next).value
        await persistDraftNow()
        guard sent else { return }
      }
    }
  }

  /// Adds a comment on the passage in `replyQuote`; with `send`, sends it with the draft now.
  func addComment(_ note: String, send now: Bool) {
    let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let quote = replyQuote, !words.isEmpty else { return }
    replyQuote = nil
    comments.append(PassageComment(passage: quote, note: words))
    if now { send() }
  }

  /// Each comment as its passage quoted and the note under it, then the message itself.
  static func commentedMessage(_ comments: [PassageComment], _ text: String) -> String {
    PassageComment.formatMessage(comments, text: text)
  }

  static func replyMessage(_ passage: String, _ answer: String) -> String {
    PassageComment.formatReply(passage, answer)
  }

  /// Picks the agent that takes over with the next message, with the values chosen for it; the
  /// session's own agent undoes the switch.
  func switchTo(_ agentId: String, options: [String: ConfigValue], provider: SessionProviderArg? = nil) {
    guard handover == nil else { return }
    choosingAgent = false
    switched = false
    guard agentId != activeSessionAgentId || provider != nil else {
      cancelSwitch()
      for (id, value) in options { setOption(id, value) }
      return
    }
    if agentId != activeSessionAgentId { providerSwitchNotice = nil }
    if switchingTo != agentId { switchOptions = [:] }
    switchingTo = agentId
    if let provider {
      if case .official = provider, host.isOfficialDisabled(for: agentId) {
        switchProvider = host.defaultProviderView(for: agentId).map(SessionProviderArg.provider)
      } else {
        switchProvider = provider
      }
    } else if agentId != activeSessionAgentId {
      switchProvider = host.defaultProviderView(for: agentId).map(SessionProviderArg.provider)
    } else {
      switchProvider = nil
    }
    switchOptions.merge(options) { $1 }
  }

  /// Handles choosing another agent (or returning to the session's own agent) from `AgentPanel`,
  /// preserving explicit Official selections instead of falling back to the agent's default provider.
  func chooseAgent(
    _ pickedAgentId: String, options: [String: ConfigValue], selection: ModelMenuProviderSelection?
  ) {
    guard handover == nil else { return }
    choosingAgent = false
    let explicit: ExplicitProviderChoice? = selection.map { picked in
      if let provider = picked.provider {
        return .provider(
          SessionProviderView(
            providerId: provider.id, model: picked.modelId, protocol: picked.protocol))
      }
      return .official(modelId: picked.modelId)
    }
    switch AgentProviderRouting.resolveCrossAgentSelection(
      sessionAgentId: activeSessionAgentId,
      pickedAgentId: pickedAgentId,
      explicit: explicit,
      officialDisabled: host.isOfficialDisabled(for: pickedAgentId),
      defaultProvider: host.defaultProviderView(for: pickedAgentId)
    ) {
    case .cancelAgentSwitch:
      switchTo(pickedAgentId, options: options, provider: nil)

    case .returnToSessionAgentWithProvider:
      cancelSwitch()
      guard let selection else { return }
      let modelOptionId =
        activeModelOption?.id
        ?? host.agentOptions.first(where: { $0.agentId == pickedAgentId })?.config
        .first(where: { $0.category == .model })?.id
      let extraOptions = options.filter { $0.key != modelOptionId }
      selectProvider(selection, extraOptions: extraOptions)

    case .stageAgentSwitch(let targetAgentId, let provider):
      var mergedOptions = options
      let modelOptionId =
        host.agentOptions.first(where: { $0.agentId == targetAgentId })?.config
        .first(where: { $0.category == .model })?.id
      if let provider {
        switch provider {
        case .official:
          if let modelOptionId, let modelId = selection?.modelId, !modelId.isEmpty {
            mergedOptions[modelOptionId] = .string(modelId)
          }
        case .provider:
          if let modelOptionId {
            mergedOptions[modelOptionId] = nil
          }
        }
      }
      switchTo(targetAgentId, options: mergedOptions, provider: provider)
    }
  }

  func cancelSwitch() {
    guard handover == nil else { return }
    clearSwitch()
  }

  private func clearSwitch() {
    switched = false
    switchingTo = nil
    switchOptions = [:]
    switchSummarize = false
    switchProvider = nil
    providerSwitchNotice = nil
  }

  private func pick(_ switchTo: SessionDraft.Switch) {
    switchingTo = switchTo.agentId
    switchOptions = switchTo.options
    switchSummarize = switchTo.summarize
    switchProvider = switchTo.provider
  }

  /// The switch picked, as a message takes it along.
  private var picked: SessionDraft.Switch? {
    guard let agent = switchingTo else { return nil }
    let provider: SessionProviderArg? =
      if let switchProvider {
        if case .official = switchProvider, host.isOfficialDisabled(for: agent) {
          host.defaultProviderView(for: agent).map(SessionProviderArg.provider)
        } else {
          switchProvider
        }
      } else if agent != activeSessionAgentId {
        host.defaultProviderView(for: agent).map(SessionProviderArg.provider)
      } else {
        nil
      }
    return SessionDraft.Switch(
      agentId: agent, options: switchOptions, summarize: switchSummarize, provider: provider)
  }

  /// Whether the session has the agent and the provider a switch is to.
  private func has(_ switchTo: SessionDraft.Switch) -> Bool {
    guard let session, session.agentId == switchTo.agentId else { return false }
    guard let provider = switchTo.provider else { return true }
    return provider.view?.providerId == session.provider?.providerId && provider.view?.model == session.provider?.model
  }

  /// Forgets the switch picked once the session has it, whoever made it.
  private func settleSwitch() {
    guard handover == nil, let picked, let session, session.agentId == picked.agentId else { return }
    if has(picked) || (switched && session.isActivelyRunning) { clearSwitch() }
  }

  func dismissProviderSwitchNotice() {
    if providerSwitchNotice?.mode == .handoff {
      cancelSwitch()
    } else {
      providerSwitchNotice = nil
    }
  }

  /// Applies a picked custom provider or official model in this session, following desktop policy.
  func selectProvider(_ selection: ModelMenuProviderSelection, extraOptions: [String: ConfigValue] = [:]) {
    guard handover == nil, let currentAgentId = activeSessionAgentId else { return }
    if switched { clearSwitch() }
    // Selection can be staged while background work drains. Delivery still waits for the switch.
    let running = session?.isActivelyRunning == true
    let nextView: SessionProviderView? = selection.provider.map { provider in
      SessionProviderView(providerId: provider.id, model: selection.modelId, protocol: selection.protocol)
    }

    // When already staging a switch to another agent, keep provider staged on that switch.
    if let stagedAgent = switchingTo, stagedAgent != currentAgentId {
      if nextView == nil, host.isOfficialDisabled(for: stagedAgent) {
        return
      }
      switchProvider = nextView.map(SessionProviderArg.provider) ?? .official
      if let modelOptId = host.agentOptions.first(where: { $0.agentId == stagedAgent })?.config
        .first(where: { $0.category == .model })?.id
      {
        if nextView == nil, !selection.modelId.isEmpty {
          switchOptions[modelOptId] = .string(selection.modelId)
        } else if nextView != nil {
          switchOptions[modelOptId] = nil
        }
      }
      return
    }

    let currentBase = baseProvider
    let officialDisabled = host.isOfficialDisabled(for: currentAgentId)
    let priorSameProtocolNotice = providerSwitchNotice?.mode == .sameProtocol ? providerSwitchNotice : nil
    let originalPreviousProvider =
      priorSameProtocolNotice != nil ? priorSameProtocolNotice?.previousProvider : currentBase
    let revertingToOriginalSource =
      priorSameProtocolNotice != nil
      && AgentProviderRouting.sameSessionProvider(originalPreviousProvider, nextView)

    // Never switch to official or fall back to official when officialDisabled is set.
    // Only allow cancelling a pending provider switch or reverting an unexecuted same-protocol
    // switch on an existing historical official session.
    if nextView == nil, officialDisabled {
      let restoringHistoricalOfficial = revertingToOriginalSource && originalPreviousProvider == nil
      guard (currentBase == nil && hasTurns) || restoringHistoricalOfficial else { return }
      if !restoringHistoricalOfficial && effectiveProvider == nil && session?.pendingProvider == nil
        && providerSwitchNotice == nil
      {
        return
      }
    }
    let currentBaseRecord = currentBase.flatMap { host.provider(id: $0.providerId) }
    let currentTarget: SessionProviderTarget =
      if let currentBase {
        .provider(
          providerId: currentBase.providerId,
          protocol: AgentProviderRouting.resolveProtocol(
            agentId: currentAgentId, activeProvider: currentBase, providerRecord: currentBaseRecord),
          model: currentBase.model
        )
      } else {
        .official
      }
    let nextTarget: SessionProviderTarget =
      if let nextView {
        .provider(
          providerId: nextView.providerId,
          protocol: nextView.`protocol`
            ?? AgentProviderRouting.resolveProtocol(
              agentId: currentAgentId, activeProvider: nextView, providerRecord: selection.provider),
          model: nextView.model
        )
      } else {
        .official
      }
    let mode = AgentProviderRouting.classifySwitch(
      agentId: currentAgentId,
      hasTurns: hasTurns,
      current: currentTarget,
      next: nextTarget,
      revertingToOriginalSource: revertingToOriginalSource
    )
    let decision = AgentProviderRouting.decideSelection(
      turnBusy: running,
      sessionProvider: currentBase,
      nextProvider: nextView,
      mode: mode
    )

    let modelOptionId =
      activeModelOption?.id
      ?? host.agentOptions.first(where: { $0.agentId == currentAgentId })?.config
      .first(where: { $0.category == .model })?.id
    let previousModelValue = activeModelOption?.stringValue ?? ""
    let originalPreviousModel = priorSameProtocolNotice?.previousModelValue ?? previousModelValue

    if case .blockHandoff = decision {
      actionFailure = ActionFailure(
        words: String(localized: "Wait for the current turn to finish before switching to official login.")
      )
      return
    }

    // Remember agent default selection when this agent uses custom providers.
    let agentConfig = host.agentProviderConfig(for: currentAgentId)
    let defaultChoice: AgentDefaultProviderChoice? =
      if let provider = selection.provider {
        agentConfig.bindings.contains { $0.providerId == provider.id }
          ? .provider(provider.id, model: selection.modelId) : nil
      } else if !officialDisabled, agentConfig.defaultSelection?.kind == .provider || !agentConfig.bindings.isEmpty {
        .official(model: selection.modelId)
      } else {
        nil
      }
    let defaultChange = defaultChoice.flatMap {
      host.rememberAgentModelSelection(
        agentId: currentAgentId, choice: $0, replacing: priorSameProtocolNotice?.defaultChange)
    }

    switch decision {
    case .blockHandoff:
      return

    case .stageHandoff:
      var handoffOpts = extraOptions
      if nextView == nil, let modelOptionId, !selection.modelId.isEmpty {
        handoffOpts[modelOptionId] = .string(selection.modelId)
      }
      switchingTo = currentAgentId
      switchProvider = nextView.map(SessionProviderArg.provider) ?? .official
      switchOptions = handoffOpts
      providerSwitchNotice = SessionProviderNotice(
        target: nextTarget,
        targetTitle: host.switchTitle(selection, agentId: currentAgentId),
        mode: .handoff,
        previousProvider: originalPreviousProvider,
        previousModelValue: originalPreviousModel
      )
      return

    case .cancelPending, .queueProvider, .applyInPlace, .applySameProtocol:
      if nextView == nil, currentBase == nil, session?.pendingProvider == nil, providerSwitchNotice == nil,
        let modelOpt = session?.config.first(where: { $0.category == .model && !$0.isBoolean }),
        modelOpt.matchesPending(.string(selection.modelId))
      {
        return
      }
      if switchingTo == currentAgentId {
        switchingTo = nil
        switchProvider = nil
        switchOptions = [:]
      }
      let sameProtocol: Bool =
        switch decision {
        case .queueProvider(let sp): sp
        case .applySameProtocol: true
        default: false
        }
      if decision == .applySameProtocol, hasTurns, !revertingToOriginalSource {
        providerSwitchNotice = SessionProviderNotice(
          target: nextTarget,
          targetTitle: host.switchTitle(selection, agentId: currentAgentId),
          mode: .sameProtocol,
          previousProvider: originalPreviousProvider,
          previousModelValue: originalPreviousModel,
          defaultChange: defaultChange
        )
      } else {
        providerSwitchNotice = nil
      }

      providerSwitchToken += 1
      let token = providerSwitchToken
      optimisticProvider = .some(nextView)
      let pendingModelOptionId = nextView == nil && !selection.modelId.isEmpty ? modelOptionId : nil
      let pendingModelValue: ConfigValue? = pendingModelOptionId != nil ? .string(selection.modelId) : nil
      if let pendingModelOptionId, let pendingModelValue {
        pendingOptions[pendingModelOptionId] = pendingModelValue
      }

      Task {
        do {
          _ = try await host.client.setSessionProvider(id, provider: nextView, sameProtocol: sameProtocol)
          if let pendingModelOptionId, let pendingModelValue {
            try await host.client.setConfigOption(id, optionId: pendingModelOptionId, value: pendingModelValue)
          }
          try? await Task.sleep(for: .milliseconds(350))
          if providerSwitchToken == token {
            optimisticProvider = nil
          }
          if let pendingModelOptionId, let pendingModelValue,
            pendingOptions[pendingModelOptionId] == pendingModelValue
          {
            // Match `setOption(_:_:)`: allow a short window for the host's patch or alias
            // resolution, then release `pendingOptions` so a stale pick never pins permanently.
            try? await Task.sleep(for: .milliseconds(2650))
            if pendingOptions[pendingModelOptionId] == pendingModelValue {
              pendingOptions[pendingModelOptionId] = nil
            }
          }
        } catch {
          if providerSwitchToken == token {
            optimisticProvider = nil
            providerSwitchNotice = nil
          }
          if let pendingModelOptionId, let pendingModelValue,
            pendingOptions[pendingModelOptionId] == pendingModelValue
          {
            pendingOptions[pendingModelOptionId] = nil
          }
          fail(error)
        }
      }
      for (optId, optValue) in extraOptions { setOption(optId, optValue) }
    }
  }

  /// Reverts a pending next-turn or staged handoff provider switch back to the session's previous source.
  func undoProviderSwitch() {
    guard handover == nil else { return }
    guard let notice = providerSwitchNotice else {
      cancelSwitch()
      return
    }
    switch AgentProviderRouting.decideUndo(
      isHandoff: notice.mode == .handoff,
      previousProvider: notice.previousProvider
    ) {
    case .cancelStagedHandoff:
      cancelSwitch()

    case .revertSameProtocol(let previousProvider):
      providerSwitchNotice = nil
      if switchingTo == activeSessionAgentId {
        switchingTo = nil
        switchProvider = nil
        switchOptions = [:]
      }
      providerSwitchToken += 1
      let token = providerSwitchToken
      optimisticProvider = .some(previousProvider)
      Task {
        do {
          try await host.client.undoProviderSwitch(id, provider: previousProvider, defaultChange: notice.defaultChange)
          try? await Task.sleep(for: .milliseconds(350))
          if providerSwitchToken == token {
            optimisticProvider = nil
          }
        } catch {
          if providerSwitchToken == token {
            optimisticProvider = nil
            providerSwitchNotice = notice
          }
          fail(error)
        }
      }
    }
  }

  /// 立即发送指定队列消息：若智能体支持实时插入则直接并入当前轮次，否则由主机停止当前轮次并作为下一轮发送。
  /// 在途期间忽略重复触发；操作失败时保留队列消息并展示错误原因。
  func sendNow(_ itemId: String) {
    guard !syncingGroupPermissions else { return }
    guard !PendingQueuedPrompt.isOptimistic(id: itemId) else { return }
    guard !queueSend.isSending else { return }
    actionFailure = nil
    _ = queueSend.startSendNow(sessionId: id, itemId: itemId, using: host.client) { [weak self] error in
      guard let self else { return }
      if let hostError = error as? HostRequestError, hostError.code == "not_found" {
        if self.optimisticQueue.discardMissing(hostId: itemId) {
          self.queueEdit.forget(itemId)
        }
      }
      self.fail(error)
    }
  }

  func resumeQueue() { run { try await self.host.client.resumeQueue(self.id) } }

  /// Takes a queued message back into the composer to edit, restoring its text, structured passage
  /// comments, attachments, and surface references after removing it from the host queue.
  func edit(_ item: QueuedPrompt) {
    guard !item.isOptimisticPending else { return }
    guard !queueEdit.isEditing, !rewinding, !puttingBack else { return }
    guard queueSend.inFlightItemId != item.id else { return }
    guard host.state.isConnected else {
      fail(host.words(for: HostRequestError(code: "offline", message: "")))
      return
    }
    actionFailure = nil

    let existingAttachmentCount = attachments.items.count
    let existingAttachmentIds = Set(attachments.items.compactMap(\.record?.id))

    _ = queueEdit.startEdit(
      sessionId: id,
      item: item,
      existingAttachmentCount: existingAttachmentCount,
      existingAttachmentIds: existingAttachmentIds,
      using: host.client
    ) { [weak self] outcome in
      guard let self else { return }
      switch outcome {
      case .restored(let payload, let localSnapshot):
        self.optimisticQueue.markRemoved(hostId: item.id)
        self.optimisticQueueReorder.clear()
        let nextDraft = QueuedPromptEdit.mergeDraft(
          restored: SessionMentionDraft.draft(from: payload.text), into: self.draft)
        let mentions = QueuedPromptEdit.resolvedAttachmentMentions(
          for: payload.attachments,
          localSnapshot: localSnapshot,
          draftText: nextDraft
        )
        let pasted = localSnapshot?.pastedTexts ?? [:]
        // Update attachments and comments before assigning `draft` so SwiftUI's mention pruning
        // observes the merged text and preserves restored surface and file mentions.
        self.attachments.prependRestored(
          attachments: payload.attachments,
          surfaces: payload.surfaces,
          mentions: mentions,
          pasted: pasted
        )
        if !payload.comments.isEmpty {
          self.comments = QueuedPromptEdit.mergeComments(restored: payload.comments, into: self.comments)
        }
        if self.draft != nextDraft {
          self.draft = nextDraft
        }
        self.focusComposer = true
      case .blocked(let reason):
        switch reason {
        case .unsupportedRefs:
          self.fail(
            String(
              localized: "This queued message contains attachments that can't be edited back into the composer."))
        case .attachmentLimitExceeded(let limit, _, _):
          self.fail(
            String(
              localized: "Remove some attachments from the draft before editing this queued message (limit \(limit))."))
        }
      case .busy:
        break
      }
    } onError: { [weak self] error in
      guard let self else { return }
      if let hostError = error as? HostRequestError, hostError.code == "not_found" {
        if self.optimisticQueue.discardMissing(hostId: item.id) {
          self.queueEdit.forget(item.id)
        }
      }
      self.fail(error)
    }
  }

  private var retryState = SessionRetryState()
  var retrying: Bool { retryState.retrying }
  private(set) var startingOver = false

  var retryNotice: NoticeEntry? {
    thread?.retryableNotice(allowLatePlan: summary?.supportsTargetedRetry == true)
  }

  var retryTarget: RetryTarget { RetryTarget(notice: retryNotice, summary: summary, status: status) }

  func retry(_ failure: RetryTarget) {
    guard origin != .botWork, retryState.begin() else { return }
    let next = picked
    run {
      defer { self.retryState.finish() }
      let accepted: Bool
      if let next {
        accepted = try await self.host.client.retry(
          self.id, switchingTo: next.agentId, options: next.options, summarize: next.summarize,
          provider: next.provider, failure: failure)
      } else {
        accepted = try await self.host.client.retry(self.id, failure: failure)
      }
      if !accepted { self.resync() }
    }
  }

  func startOver() {
    guard origin != .botWork, retryState.begin() else { return }
    startingOver = true
    run {
      defer {
        self.startingOver = false
        self.retryState.finish()
      }
      let accepted = try await self.host.client.retry(self.id, startOver: true)
      if !accepted { self.resync() }
    }
  }

  /// Hands the failed or limit-stopped turn to another agent, which runs it again at once.
  func retry(
    _ failure: RetryTarget, switchingTo agentId: String, options: [String: ConfigValue] = [:], official: Bool = false
  ) {
    guard origin != .botWork, let agent = host.agents.first(where: { $0.id == agentId }),
      let provider = botWorkProvider(for: agent, official: official), retryState.begin()
    else { return }
    run {
      defer { self.retryState.finish() }
      let accepted = try await self.host.client.retry(
        self.id, switchingTo: agentId, options: options, provider: provider, failure: failure)
      if !accepted { self.resync() }
    }
  }

  var botWorkFailure: ThreadState.BotWorkFailure? { botWorkRetry?.failure }

  var botWorkRetry: BotWorkRetry? {
    guard origin == .botWork, host.state.isConnected, host.cachedAt == nil, cachedAt == nil,
      !retryingSnapshot, !needsRead, !awaitingSnapshot, !gap.pending, switchingTo == nil,
      let thread, let summary, summary.canRetryBotWorkWithAgent == true,
      let retry = BotWorkRetry(
        thread: thread, summary: summary, seq: seq, connection: host.welcomeGeneration, generation: threadGeneration),
      !retryState.alreadySubmitted(retry), canResumeBotWork(summary)
    else { return nil }
    return retry
  }

  /// Re-check the execution host's menu and route when a selection is made.
  func botWorkProvider(for agent: AgentStatus, official: Bool = false) -> SessionProviderArg? {
    guard agent.id != agentId else { return nil }
    return agent.botWorkRetryProvider(
      custom: official ? nil : host.defaultProviderView(for: agent.id),
      officialDisabled: host.isOfficialDisabled(for: agent.id))
  }

  /// The account the plan-limit card offers to run the stopped turn on. Not offered on a host whose
  /// retry would also send the messages held in a paused queue.
  var limitBackup: LimitBackupAccount? {
    guard let session, summary?.lastTurn?.reason == .limit || retryNotice != nil,
      !session.queuePaused || session.queue.isEmpty || host.info.keepsPausedQueueOnRetry
    else { return nil }
    return LimitBackupAccount.best(
      for: session.agentId, config: config, summaryModel: summary?.model,
      among: host.agents.map { agent in
        LimitBackupAccount.Candidate(
          agent: agent, options: host.agentOptions.first { $0.agentId == agent.id },
          limits: host.planLimits(of: agent), officialDisabled: host.isOfficialDisabled(for: agent.id))
      },
      now: Date.now.timeIntervalSince1970 * 1000)
  }

  func retryBotWork(_ retry: BotWorkRetry, with target: BotWorkRetry.Target? = nil) {
    guard retryState.begin() else { return }
    actionFailure = nil
    Task { [self, host] in
      do {
        try await retry.submit(using: host.client, target: target) {
          self.applyHeldBatches()
          guard host.screens.isOnScreen(self.id), retry.matches(self.botWorkRetry) else { return false }
          guard let target else { return true }
          return self.botWorkTargets.contains(target)
        }
        retryState.finish(accepted: retry)
      } catch {
        retryState.finish()
        showBotWorkRetryError(error)
      }
    }
  }

  /// Sends the latest turn's message again after an empty reply. Only the user's press does this,
  /// since a turn of long thinking costs much of a plan.
  func retryEmptyReply(_ endId: String) {
    guard retryingReplies.insert(endId).inserted else { return }
    retryFailures[endId] = nil
    let client = host.client
    let language = AccountModel.language
    Task { [self] in
      do {
        try await SendOnce.shared(
          from: "empty-reply", on: host.id, to: id, sent: endId, client: client,
          arrived: { [weak self] in self?.retryFailures[endId] = nil },
          send: { try await client.retryEmpty(self.id, entryId: endId, language: language, requestId: $0) })
        // Held: the button goes once the turn that starts reaches the thread.
      } catch {
        retryingReplies.remove(endId)
        if (error as? HostRequestError)?.code == "unknown_method" {
          retryFailures[endId] = String(
            localized: "Kettu on that computer is too old to send it again. Update it there.")
        } else if PendingSend.mayHaveArrived(error) {
          retryFailures[endId] = host.unsureSentWords
        } else {
          retryFailures[endId] = host.words(for: error)
        }
      }
    }
  }

  /// Picks up a turn the agent's exit cut short: "Continue" through the queue, as the desktop's
  /// Resume sends it, which starts the agent again.
  func resume() {
    let text = String(localized: "Continue", comment: "The message Resume sends")
    let client = host.client
    Task { [self] in
      do {
        _ = try await SendOnce.shared(
          from: "continue:\(entries.last?.id ?? "")", on: host.id, to: id, sent: text, client: client,
          arrived: { [weak self] in
            if self?.actionFailure?.unsure == true { self?.actionFailure = nil }
          },
          send: { try await client.queue(self.id, content: [.text(text)], requestId: $0) })
      } catch {
        if PendingSend.mayHaveArrived(error) {
          actionFailure = .unsure(host.unsureSentWords)
        } else {
          fail(error)
        }
      }
    }
  }

  /// Shows `text` at the top of the page for a moment.
  func flash(_ text: String) {
    let shown = Flash(text: text)
    flashed = shown
    Task {
      try? await Task.sleep(for: .seconds(1.6))
      if flashed == shown { flashed = nil }
    }
  }

  /// Whether `requestId` is still an active waiting permission, question, plan, or elicitation request.
  func isOpenRequest(requestId: String) -> Bool {
    requests.contains { request in
      switch request {
      case .permission(let tool), .questions(let tool), .plan(let tool), .mcpAsk(let tool):
        return tool.permission?.requestId == requestId
      case .botWorkUnshownEdit(let e):
        return e.permission?.requestId == requestId
      default:
        return false
      }
    }
  }

  /// Whether `entryId` is still an active waiting entry request in this session.
  func isOpenEntry(_ entryId: String) -> Bool {
    requests.contains { $0.id == entryId }
  }

  /// Whether `entryId` is still a waiting Bot channel reply in this session.
  func isOpenChannelReply(_ entryId: String) -> Bool {
    entries.contains { entry in
      if case .botChannelReply(let reply) = entry {
        return reply.id == entryId && reply.state == .waiting
      }
      return false
    }
  }

  /// Answers a request; one that allows waits for Face ID first when the user asked for it.
  /// `note` goes with an option that takes one, such as what to change in a plan.
  func answer(requestId: String, optionId: String, allows: Bool, note: String? = nil) {
    guard isOpenRequest(requestId: requestId), let finish = RequestStore.beginAnswer(host, id, requestId) else { return }
    run {
      defer { finish() }
      if allows {
        guard await AppLock.mayAllow(), self.isOpenRequest(requestId: requestId) else { return }
      }
      try await self.host.client.respondToPermission(self.id, requestId: requestId, optionId: optionId, note: note)
    }
  }

  /// Answers an ask's questions together; none skips them all.
  func answer(requestId: String, answers: [QuestionAnswer]) {
    guard isOpenRequest(requestId: requestId), let finish = RequestStore.beginAnswer(host, id, requestId) else { return }
    run {
      defer { finish() }
      try await self.host.client.respondToQuestions(self.id, requestId: requestId, answers: answers)
    }
  }

  /// Answers an agent's request to use a mobile device; allowing waits for Face ID first when the
  /// user asked for it.
  func answerDeviceAccess(_ entryId: String, _ choice: DeviceAccessEntry.Choice) {
    guard isOpenEntry(entryId) else { return }
    Task {
      if choice != .deny {
        guard await AppLock.mayAllow(), self.isOpenEntry(entryId) else { return }
      }
      do {
        try await host.client.answerDeviceAccess(id, entryId: entryId, choice: choice)
      } catch let error as HostRequestError where error.code == "not_found" {
        // Answered already, here or on another device; the entry's update shows the answer.
      } catch {
        fail(error)
      }
    }
  }

  /// Answers the card holding the folder's own MCP servers; using them waits for Face ID first when
  /// the user asked for it.
  func answerProjectMcp(_ entryId: String, _ choice: ProjectMcpEntry.Choice) {
    guard isOpenEntry(entryId) else { return }
    Task {
      if choice != .skip {
        guard await AppLock.mayAllow(), self.isOpenEntry(entryId) else { return }
      }
      do {
        try await host.client.answerProjectMcp(id, entryId: entryId, choice: choice)
      } catch let error as HostRequestError where error.code == "not_found" {
        // Answered already, here or on another device; the entry's update shows the answer.
      } catch {
        fail(error)
      }
    }
  }

  /// Answers an agent's card that adds or switches a library MCP server; doing it waits for Face ID
  /// first when the user asked for it.
  func answerMcpChange(_ entryId: String, _ decision: McpChangeEntry.Decision) async {
    guard isOpenEntry(entryId) else { return }
    if decision == .confirm {
      guard await AppLock.mayAllow(), isOpenEntry(entryId) else { return }
    }
    do {
      try await host.client.answerMcpChange(id, entryId: entryId, decision: decision)
    } catch let error as HostRequestError where error.code == "not_found" || error.answeredAlready {
      // Answered already, here or on another device; the entry's update shows the answer.
    } catch {
      fail(error)
    }
  }

  /// Answers an agent's card that installs or switches an extension.
  func answerExtensionChange(_ entryId: String, _ decision: ExtensionChangeEntry.Decision) async {
    guard isOpenEntry(entryId) else { return }
    if decision == .confirm {
      guard await AppLock.mayAllow(), isOpenEntry(entryId) else { return }
    }
    do {
      try await host.client.answerExtensionChange(id, entryId: entryId, decision: decision)
    } catch let error as HostRequestError where error.code == "not_found" || error.answeredAlready {
      // Answered already, here or on another device; the entry's update shows the answer.
    } catch {
      fail(error)
    }
  }

  /// Confirms or declines a Bot creation, update, deletion, or role-edit card.
  func answerBotChange(_ entryId: String, decision: BotChangeEntry.Decision, keepSessions: Bool? = nil) async {
    guard isOpenEntry(entryId) else { return }
    let openEntry: BotChangeEntry? = requests.compactMap {
      if case .botChange(let entry) = $0, entry.id == entryId { return entry }
      return nil
    }.first
    if decision == .confirm {
      guard let openEntry, !openEntry.hasUnshownChanges else { return }
      let grantsFullAccess = openEntry.grantsFullAccess
      guard await AppLock.mayAuthorize(allows: true, choosesFullAccess: grantsFullAccess), isOpenEntry(entryId) else {
        return
      }
    }
    let shown = decision == .confirm ? (openEntry?.shownCapabilities ?? []) : []
    do {
      try await host.client.answerBotChange(
        id, entryId: entryId, decision: decision, keepSessions: keepSessions, shown: shown)
    } catch let error as HostRequestError where error.code == "not_found" || error.answeredAlready {
      // Answered already, here or on another device; the entry's update shows the answer.
    } catch {
      fail(error)
    }
  }

  /// Confirms or declines a routine creation, update, deletion, or run card.
  func answerRoutineChange(_ entryId: String, decision: RoutineChangeEntry.Decision) async {
    guard isOpenEntry(entryId) else { return }
    if decision == .confirm {
      let grantsFullAccess = requests.contains {
        if case .routineChange(let entry) = $0 { return entry.id == entryId && entry.grantsFullAccess }
        return false
      }
      guard await AppLock.mayAuthorize(allows: true, choosesFullAccess: grantsFullAccess), isOpenEntry(entryId) else {
        return
      }
    }
    do {
      try await host.client.answerRoutineChange(id, entryId: entryId, decision: decision)
    } catch let error as HostRequestError where error.code == "not_found" || error.answeredAlready {
      // Answered already, here or on another device; the entry's update shows the answer.
    } catch {
      fail(error)
    }
  }

  /// Persists debounced local state edits on an inline GenUI card without interrupting interaction.
  func genUiSaveState(entryId: String, state: GenUiState) async throws {
    try await host.client.genUiSaveState(id, entryId: entryId, state: state)
  }

  /// Submits a GenUI card action to the host.
  func genUiSubmit(
    entryId: String, action: String, label: String?, summary: String?, state: GenUiState,
    payload: GenUiState?
  ) async throws {
    let key = GenUiDraftKey(hostId: host.id, sessionId: id, entryId: entryId)
    host.genUiDrafts.beginTerminalAction(for: key)
    var succeeded = false
    var caughtError: (any Error)?
    defer {
      host.genUiDrafts.endTerminalAction(
        for: key, error: succeeded ? nil : (caughtError ?? CancellationError()))
    }
    do {
      try await host.client.genUiSubmit(
        id, entryId: entryId, action: action, label: label, summary: summary, state: state,
        payload: payload)
      succeeded = true
    } catch {
      caughtError = error
      throw error
    }
  }

  /// Dismisses a blocking GenUI card without submitting.
  func genUiDismiss(entryId: String) async throws {
    let key = GenUiDraftKey(hostId: host.id, sessionId: id, entryId: entryId)
    host.genUiDrafts.beginTerminalAction(for: key)
    var succeeded = false
    var caughtError: (any Error)?
    defer {
      host.genUiDrafts.endTerminalAction(
        for: key, error: succeeded ? nil : (caughtError ?? CancellationError()))
    }
    do {
      try await host.client.genUiDismiss(id, entryId: entryId)
      succeeded = true
    } catch {
      caughtError = error
      throw error
    }
  }

  /// Promotes an inline GenUI card into a versioned project Artifact.
  func genUiPromote(entryId: String) async throws -> GenUiPromoteResult {
    try await host.client.genUiPromote(id, entryId: entryId)
  }

  /// Answers a request by its entry; one answered already, here or on another device, needs no
  /// word, since the entry's update shows the answer. Allowing waits for Face ID first when the
  /// user asked for it.
  private func answerEntry(allows: Bool, _ send: @escaping () async throws -> Void) {
    Task {
      if allows, !(await AppLock.mayAllow()) { return }
      do {
        try await send()
      } catch let error as HostRequestError where error.answeredAlready {
      } catch {
        fail(error)
      }
    }
  }

  func answerProjectHooks(_ entryId: String, _ choice: ProjectHooksEntry.Choice) {
    guard isOpenEntry(entryId) else { return }
    answerEntry(allows: choice != .skip) {
      guard self.isOpenEntry(entryId) else { return }
      try await self.host.client.answerProjectHooks(self.id, entryId: entryId, choice: choice)
    }
  }

  func answerMemory(_ entryId: String, remember: Bool) {
    answerEntry(allows: false) {
      try await self.host.client.answerMemory(self.id, entryId: entryId, remember: remember)
    }
  }

  /// Takes a project memory write back; the host refuses once the entry changed again.
  func undoMemory(_ entryId: String) async {
    do {
      try await host.client.undoMemory(id, entryId: entryId)
    } catch let error as HostRequestError where error.code == "conflict" {
      fail(String(localized: "The memory changed after this write, so it stays as it is."))
    } catch let error as HostRequestError where error.code == "not_found" {
      fail(String(localized: "This write can no longer be undone."))
    } catch {
      fail(error)
    }
  }

  func answerControlAsk(_ entryId: String, _ outcome: ControlAskEntry.Answer) {
    guard isOpenEntry(entryId) else { return }
    answerEntry(allows: false) {
      try await self.host.client.answerControlAsk(self.id, entryId: entryId, outcome: outcome)
    }
  }

  func answerComputerApp(_ entryId: String, _ choice: HostRequestEntry.AppChoice) {
    guard isOpenEntry(entryId) else { return }
    answerEntry(allows: choice != .deny) {
      guard self.isOpenEntry(entryId) else { return }
      try await self.host.client.answerComputerApp(self.id, entryId: entryId, choice: choice)
    }
  }

  func answerBrowserOrigin(_ entryId: String, _ choice: HostRequestEntry.SiteChoice) {
    guard isOpenEntry(entryId) else { return }
    answerEntry(allows: choice != .deny) {
      guard self.isOpenEntry(entryId) else { return }
      try await self.host.client.answerBrowserOrigin(self.id, entryId: entryId, choice: choice)
    }
  }

  func declineComputerSetup(_ entryId: String) {
    answerEntry(allows: false) { try await self.host.client.declineComputerSetup(self.id, entryId: entryId) }
  }

  func declineFileAccess(_ entryId: String) {
    answerEntry(allows: false) { try await self.host.client.declineFileAccess(self.id, entryId: entryId) }
  }

  func dismissFileAccessFallback(_ entryId: String) {
    answerEntry(allows: false) { try await self.host.client.dismissFileAccessFallback(self.id, entryId: entryId) }
  }

  /// Takes back the session's allow for a device, so the agent's next use asks again.
  func revokeDeviceAccess(_ deviceId: String) async {
    do {
      try await host.client.revokeDeviceAccess(id, deviceId: deviceId)
    } catch {
      fail(error)
    }
  }

  /// Submits an MCP server's form; it waits for Face ID first when the user asked for it.
  func submitForm(requestId: String, values: [String: FormValue]) {
    guard isOpenRequest(requestId: requestId) else { return }
    answerEntry(allows: true) {
      guard self.isOpenRequest(requestId: requestId) else { return }
      try await self.host.client.respondWithValues(self.id, requestId: requestId, values: values)
    }
  }

  func unqueue(_ itemId: String) async {
    guard !PendingQueuedPrompt.isOptimistic(id: itemId) else { return }
    do {
      try await host.client.unqueue(id, itemId: itemId)
      queueEdit.forget(itemId)
      optimisticQueue.markRemoved(hostId: itemId)
      optimisticQueueReorder.clear()
    } catch {
      if let hostError = error as? HostRequestError, hostError.code == "not_found" {
        if optimisticQueue.discardMissing(hostId: itemId) {
          queueEdit.forget(itemId)
          optimisticQueueReorder.clear()
        }
      }
      fail(error)
    }
  }

  /// Reorders a queued prompt locally and sends `sessions.moveQueued` to the host.
  /// Returns the resolved move plan when a request is started so callers can announce the new
  /// position, or `nil` when reordering is unsupported, locked, or leaves the order unchanged.
  @discardableResult
  func moveQueued(
    _ itemId: String,
    action: QueueReorderAction,
    onRevert: (@MainActor () -> Void)? = nil
  ) -> QueueMovePlan? {
    let merged = optimisticQueue.merged(with: session?.queue ?? [])
    let displayed = optimisticQueueReorder.applying(to: merged, sessionId: id)
    guard
      let plan = QueueReorder.plan(
        action,
        for: itemId,
        in: displayed,
        features: host.features,
        lockedItemIds: lockedQueueItemIds
      )
    else {
      return nil
    }
    return commitMoveQueued(plan, merged: merged, displayed: displayed, onRevert: onRevert)
  }

  /// Re-validates a finishing drag session against the live queue, features, and locked items on
  /// `@MainActor`, then applies an immediate optimistic order and sends `sessions.moveQueued`.
  @discardableResult
  func moveQueued(
    from dragSession: QueueDragSession,
    onRevert: (@MainActor () -> Void)? = nil
  ) -> QueueMovePlan? {
    let merged = optimisticQueue.merged(with: session?.queue ?? [])
    let displayed = optimisticQueueReorder.applying(to: merged, sessionId: id)
    guard
      let plan = dragSession.commitPlan(
        in: displayed.map(\.id),
        features: host.features,
        lockedItemIds: lockedQueueItemIds
      )
    else {
      return nil
    }
    return commitMoveQueued(plan, merged: merged, displayed: displayed, onRevert: onRevert)
  }

  private func commitMoveQueued(
    _ plan: QueueMovePlan,
    merged: [QueuedPrompt],
    displayed: [QueuedPrompt],
    onRevert: (@MainActor () -> Void)?
  ) -> QueueMovePlan? {
    guard host.state.isConnected, cachedAt == nil else {
      fail(host.words(for: HostRequestError(code: "offline", message: "")))
      return nil
    }
    let displayedIds = displayed.map(\.id)
    // Verify the target still produces a changed order on the live displayed queue before mutating.
    let nextIds = QueueReorder.reorderedIds(applying: plan, to: displayedIds)
    guard nextIds != displayedIds else { return nil }

    actionFailure = nil
    let token = optimisticQueueReorder.begin(
      sessionId: id,
      hostQueueIds: merged.map(\.id),
      displayedIds: displayedIds,
      plan: plan
    )

    Task { [weak self] in
      guard let self else { return }
      do {
        let result = try await self.host.client.moveQueued(
          self.id, itemId: plan.itemId, beforeItemId: plan.beforeItemId
        )
        let currentMergedIds = self.optimisticQueue.merged(with: self.session?.queue ?? []).map(\.id)
        let cleared = self.optimisticQueueReorder.finish(
          token: token,
          moved: result.moved,
          sessionId: self.id,
          currentHostQueueIds: currentMergedIds
        )
        if !result.moved {
          onRevert?()
          return
        }
        if cleared {
          return
        }
        // Hold the optimistic order briefly until the host's `session.patches` arrives, then clear
        // so a stale order can never linger if the queue later returns to an earlier arrangement.
        try? await Task.sleep(for: .seconds(3))
        self.optimisticQueueReorder.clearIfMatching(token: token)
      } catch {
        self.optimisticQueueReorder.clearIfMatching(token: token)
        onRevert?()
        if let hostError = error as? HostRequestError,
          hostError.code == "not_found" || hostError.unknownMethod
        {
          if hostError.code == "not_found", self.optimisticQueue.discardMissing(hostId: plan.itemId) {
            self.queueEdit.forget(plan.itemId)
          }
          return
        }
        if let words = self.host.words(for: error) {
          let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
          self.fail(
            trimmed.isEmpty
              ? String(localized: "Couldn't reorder queued messages. Try again.", table: "Yuyu")
              : trimmed
          )
        }
      }
    }
    return plan
  }

  /// Shows the value at once and sends it; a value the host refuses goes back to the host's.
  func setOption(_ optionId: String, _ value: ConfigValue) {
    if let current = session?.config.first(where: { $0.id == optionId }), current.matchesPending(value) {
      return
    }
    pendingOptions[optionId] = value
    Task {
      do {
        try await host.client.setConfigOption(id, optionId: optionId, value: value)
        // The host's patch with the value most often comes first, but can wait behind a long answer
        // on the relay; after that the host's own value shows, whatever it holds.
        try? await Task.sleep(for: .seconds(3))
      } catch {
        fail(error)
      }
      if pendingOptions[optionId] == value { pendingOptions[optionId] = nil }
    }
  }

  /// The agent may offer models it did not list when the session attached.
  func refreshModels() {
    Task { [host, id] in
      do { try await host.client.refreshModels(id) } catch {
        Logger.models.error(
          "Could not read the agent's models again: \(DiagnosticRedaction.errorSummary(error), privacy: .public)")
      }
    }
  }

  func rename(_ title: String) {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    run { try await self.host.client.rename(self.id, title: trimmed.isEmpty ? nil : trimmed) }
  }
}

extension Logger {
  /// How long a session took to show after it was tapped, one line per open.
  static let timing = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "timing")
  static let models = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "models")
}

/// What the session works out of one turn of its thread, once, when the turn's rows are made.
struct TurnFacts {
  /// Its requests still waiting, oldest first.
  var requests: [OpenRequest] = []
  /// Its messages of the user's, of any kind, and whether one can come back in the composer.
  var users = 0
  var sent = false
  var callsWorkflow = false
  /// Its steps still going, by kind, and its sub-agents' sessions, for the running turn's line.
  var active: [ToolEntry.Kind: Int] = [:]
  var subagents: [String] = []
  /// Per-turn summary merged incrementally in `entriesChanged(edit:)`.
  let entrySummary: TurnEntrySummary

  init(_ entries: ArraySlice<ThreadEntry>) {
    entrySummary = TurnEntrySummary(entries)
    for entry in entries {
      if let request = OpenRequest(entry) { requests.append(request) }
      switch entry {
      case .user(let user):
        users += 1
        if !sent { sent = InputHistory.text(of: user) != nil }
      case .tool(let tool):
        if tool.isActive { active[tool.kind, default: 0] += 1 }
        if !callsWorkflow { callsWorkflow = WorkflowCall.workflowTool(tool.title) != nil }
      case .subagent(let subagent): subagents.append(subagent.sessionId)
      default: break
      }
    }
  }
}

/// What the screen compares of the thread's entries from one change to the next, so it compares
/// no entries.
struct EntriesMark: Equatable {
  /// Counts the changes of the entries, and of those the ones that did more than put earlier
  /// entries before the others.
  var changes = 0
  var edits = 0
  var count = 0
  /// The rows the entries made.
  var rows = 0
  /// A prepend can change the count without changing the message at the end.
  var lastUserID: String?
}

/// A request of the session's that failed, as the bottom of its page says it.
struct ActionFailure: Identifiable, Equatable {
  let id = UUID()
  let words: String
  /// It was a message, which is back in the box.
  var notSent = false
  /// It was a message that got no answer, so it may have arrived.
  var unsure = false

  static func unsure(_ words: String) -> ActionFailure { ActionFailure(words: words, unsure: true) }
}

/// A message the computer has not answered: it waits until the computer is back, or is on its way.
struct HeldMessage: Identifiable {
  let id = UUID()
  let text: String
  /// Its attachments, which go back into the box if the computer refuses it.
  let taken: DraftAttachments.Taken
  let comments: [PassageComment]
  /// The agent it hands the session to.
  let switchTo: SessionDraft.Switch?
  /// Original draft text to put back when `text` carried a temporary instruction prefix.
  let restoreText: String?
  /// Its send, kept with it on disk, so one the app closed on while it was on its way runs once.
  let send: PendingSend
  /// It was held when the app last ran.
  let restored: Bool
  /// Where the thread was when it went. One that has it and waits lost its answer, and may have
  /// arrived.
  var sent: SentMark?
  /// Active presentation and delivery tracking for this held message.
  var delivery = HeldMessageDeliveryState()
  var isPermissionNote = false

  var isSending: Bool { delivery.isSending }
  var isLate: Bool { delivery.isLate }
  var bubble: String? { delivery.bubble }
  var pendingQueueId: String? { delivery.pendingQueueId }
  var isWaiting: Bool { delivery.isWaiting }
  var showsInHeldCards: Bool { delivery.showsInHeldCards }
  /// It is sent again, so it may be in the thread or the queue already.
  var again: Bool { send.unsure }

  init(
    text: String, taken: DraftAttachments.Taken = .empty, comments: [PassageComment] = [],
    switchTo: SessionDraft.Switch? = nil, restoreText: String? = nil, send: PendingSend
  ) {
    self.text = text
    self.taken = taken
    self.comments = comments
    self.switchTo = switchTo
    self.restoreText = restoreText
    self.send = send
    restored = false
  }

  /// As the session's saved draft kept it.
  @MainActor
  init(saved: SessionDraft.Held, in sessionId: String, options: String, host: HostModel? = nil) {
    text = saved.text
    taken = DraftAttachments.Taken(saved: saved.items, surfaces: saved.surfaces, host: host)
    let comments = saved.comments.map { PassageComment(passage: $0.passage, note: $0.note) }
    self.comments = comments
    switchTo = saved.switchTo
    restoreText = nil
    sent = saved.sent
    send =
      saved.pending
      ?? PendingSend(
        scope: sessionId,
        message: PendingSend.message(
          text: saved.text, attachments: saved.items.map(\.attachment.id),
          surfaces: saved.surfaces.map(\.token), comments: comments),
        options: options)
    restored = true
  }

  /// What the session's saved draft keeps of it.
  var saved: SessionDraft.Held {
    let (items, surfaces) = taken.saved
    return SessionDraft.Held(
      text: text, comments: comments.map { .init(passage: $0.passage, note: $0.note) }, items: items,
      surfaces: surfaces, switchTo: switchTo, sent: sent, pending: send)
  }

  var queuedSnapshot: LocalQueuedPromptSnapshot {
    LocalQueuedPromptSnapshot(
      draft: text,
      comments: comments,
      attachmentMentions: taken.mentionsByRecordId,
      pastedTexts: taken.pastedByRecordId
    )
  }

  var content: [UserContent] { (message.isEmpty ? [] : [.text(message)]) + taken.content }

  /// Content formatted for `host`, resolving session mention tokens as the host expects them.
  func content(on host: HostModel) -> [UserContent] {
    let formatted = SessionModel.commentedMessage(comments, host.namingSessions(in: text))
    return (formatted.isEmpty ? [] : [.text(formatted)]) + taken.content
  }

  /// What goes, comments first, as `send` writes it.
  var message: String { SessionModel.commentedMessage(comments, text) }

  var marker: QueuedComments? {
    PassageComment.queuedMarker(comments, text: text)
  }
}
