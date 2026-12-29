import Observation
import SwiftUI
import UniformTypeIdentifiers
import YuyuKit
import os

/// Where something shared from another app went, for the navigation to open.
enum SharedDestination {
  /// Its draft already holds the share.
  case session(SessionRef)
  case newSession(SharedNewSession)
  /// A Bot destination (draft pre-filled or already handed off).
  case bot(SharedBotShare)
}

/// New session to open with what was shared to it: its host and project, and the draft.
struct SharedNewSession: Identifiable {
  let id: UUID
  let hostId: String
  let projectPath: String?
  /// The agent picked in the share, else New session's own choice.
  let agentId: String?
  let draft: String
}

/// Navigation only. A Bot draft stays with its destination until its composer takes it.
struct SharedBotShare: Identifiable {
  let id: UUID
  let hostId: String
  let botId: String
  let chatId: String
}

struct EmptyBotDraft {
  let entry: PendingShareEntry
  let host: ObjectIdentifier
  let generation: Int
  let chatId: String
}

/// A file held until delivery or explicit removal.
struct SharedFile {
  let url: URL
  let kind: PendingShare.File.Kind
  let shareId: UUID
  let fileIndex: Int
  let source: PendingShare
  var shareKey: String { PendingShare.shareKey(shareId: shareId, fileIndex: fileIndex) }

  @MainActor
  init?(saved: SessionDraft.Item, host: HostModel?) {
    guard let host, let app = host.app, let key = saved.shareKey,
      let file = PendingShareStore.appGroup?.draftFile(
        key: key, hostId: host.id, accountId: app.account.signedInId.value, destination: saved.shareDestination),
      app.canPlace(file.entry.share, on: host)
    else { return nil }
    self.init(file.entry, file.index)
  }

  init(_ entry: PendingShareEntry, _ index: Int) {
    source = entry.share
    url = entry.fileURLs[index]
    kind = entry.share.files[index].kind
    shareId = entry.share.id
    fileIndex = index
  }
}

extension DraftAttachments {
  /// Adds the files that shares for New session on this computer still hold, as New session's
  /// restored or new draft takes them.
  func addNewSessionShares(opening: UUID?) {
    guard let shareStore, let host, let app = host.app, app.lock.canProcessShares, !host.wasRemoved else { return }
    let entries = PendingSharePlanner.newSessionEntries(shareStore.pendingEntries(), hostId: host.id, opening: opening)
    for entry in entries {
      guard app.canPlace(entry.share, on: host) else { continue }
      let plan = PendingSharePlanner.plan(
        entry: entry, appliedShareIds: [entry.id], uploadedShareKeys: uploadedShareKeys,
        attachedShareKeys: shareKeys, existingAttachmentCount: items.count)
      addShared((plan.alreadyUploadedFiles + plan.filesToAttach + plan.overflowFiles).map { SharedFile(entry, $0) })
    }
  }
}

extension AppModel {
  var shareGate: ShareRequestGate {
    lock.bindShareRequests(to: account.pairingAccount)
    return lock.shareRequests
  }

  func ownsShareRequest(_ gate: ShareRequestGate) -> Bool {
    gate === lock.shareRequests && gate.owner === account.pairingAccount && gate.matches(account.signedInId.value)
  }

  private var shareIdentityReady: Bool {
    lock.canProcessShares && !account.isSigningIn && account.account?.profile.id == account.signedInId.value
      && (account.isSignedIn || localMode)
  }

  func canPlace(_ share: PendingShare, on target: HostModel) -> Bool {
    shareIdentityReady && !target.wasRemoved && host(share.destination.hostId) === target
      && share.belongs(to: account.signedInId.value)
  }

  func draftSharesForEmptyBot(host: HostModel, botId: String, chatId: String) -> [PendingShareEntry] {
    _ = sharedInboxRevision
    guard shareIdentityReady, !host.removingEmptyMainChats.contains(botId), let bot = host.shareBot(botId),
      let chat = bot.defaultChat, chat.id == chatId, (chat.sessionId ?? "").isEmpty,
      let store = PendingShareStore.appGroup
    else { return [] }
    let candidates = emptyBotShares.compactMap { snapshot -> PendingShareEntry? in
      guard snapshot.host == ObjectIdentifier(host), snapshot.generation == host.welcomeGeneration,
        snapshot.chatId == chatId, case .bot(_, botId, _) = snapshot.entry.share.destination,
        canPlace(snapshot.entry.share, on: host), let current = store.entry(snapshot.entry.id),
        current.share == snapshot.entry.share, !current.isComplete
      else { return nil }
      return current
    }
    return PendingSharePlanner.emptyBotEntries(
      candidates, hostId: host.id, botId: botId, accountId: account.signedInId.value)
  }

  /// Puts what was shared to Kettu in place, at launch and on each return to the foreground: a
  /// session's share into its draft, the first available share for New session into `shared`, Bot shares
  /// either handed off right away, queued locally while offline, or loaded into the Bot's draft.
  func receiveShares() {
    guard lock.canProcessShares, shareIdentityReady else { return }
    #if DEBUG
      if PersonalAgentGallery.isOn && PersonalAgentGallery.queue != nil { return }
    #endif
    guard let store = PendingShareStore.appGroup else { return }
    // One read at a time, so none places a share twice.
    receivesSharesAgain = true
    guard !receivingShares else { return }
    receivingShares = true
    // The folder is read off the main actor, so its disk does not hold up the frame the app comes
    // forward in.
    Task {
      while receivesSharesAgain && lock.canProcessShares {
        receivesSharesAgain = false
        let instance = activeInstance.storageScope
        let pending = await Task.detached(priority: .userInitiated) {
          store.pendingEntries().filter(\.progressReadable)
        }.value
        guard lock.canProcessShares, shareIdentityReady else { break }
        guard instance == activeInstance.storageScope else { continue }
        place(pending, from: store)
      }
      receivingShares = false
    }
  }

  private func place(_ pending: [PendingShareEntry], from store: PendingShareStore) {
    // The inbox is oldest first. A second share must not replace a composer on either column.
    waitingForNewSession = false
    var emptyDrafts: [EmptyBotDraft] = []
    var redirectedDeletedBotShare = false
    var remainingOffline: [PendingShare] = []

    var interrupted: [UUID: PendingShare] = [:]
    if pending.contains(where: {
      $0.share.effectiveDeliveryStatus == .sending && !inFlightBotShareIds.contains($0.id)
    }) {
      let recovered = store.recoverInterruptedSending(
        inFlightIds: inFlightBotShareIds, uncertainMessage: Self.uncertainDeliveryMessage
      ) { item in
        guard let target = host(item.destination.hostId) else { return false }
        return canPlace(item, on: target)
      }
      for item in recovered { interrupted[item.id] = item }
    }
    for original in pending {
      let share = interrupted[original.id] ?? original.share
      // The detached read may predate a cancellation, redirect or send. Re-read only its ID.
      guard let host = host(share.destination.hostId), canPlace(share, on: host),
        let current = store.entry(share.id), current.share == share
      else { continue }
      if case .bot(_, let botId, _) = share.destination, host.removingEmptyMainChats.contains(botId) {
        hasDeferredBotShares = true
        continue
      }
      if share.effectiveAction == .sendNow {
        guard case .bot(_, let botId, let botName) = share.destination,
          !cancelledBotShareIds.contains(share.id)
        else { continue }
        if !share.isAutoRetryable || inFlightBotShareIds.contains(share.id) || scheduledBotShareIds.contains(share.id) {
          remainingOffline.append(share)
        } else if botShareTarget(share, on: host, botId: botId) != nil {
          let known = pendingOfflineBotShares.contains { $0.id == share.id }
          remainingOffline.append(share)
          sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: !known)
        } else {
          if !host.botsLoadedLive { hasDeferredBotShares = true }
          var queued = share
          if !host.state.isConnected && !share.isQueuedOffline {
            queued.queuedOffline = true
            queued.deliveryStatus = .queued
            if store.updateIfPresent(queued) { unannouncedBotShareIds.insert(share.id) } else { queued = share }
          }
          remainingOffline.append(queued)
        }
        continue
      }

      let entry = current
      switch share.destination {
      case .session(let hostId, let sessionId):
        guard host.session(sessionId).applyShared(entry, from: store) else { continue }
        if PendingSharePlanner.shouldOpenShare(
          entry, isOpeningNewSession: isOpeningNewSession, openedShareIds: openedShareIds)
        {
          openedShareIds.insert(share.id)
          store.markOpened(share.id)
          shared = .session(SessionRef(hostId: hostId, sessionId: sessionId))
        }
      case .bot(let hostId, let botId, _):
        let bot = host.shareBot(botId)
        if bot != nil && bot?.defaultChat == nil {
          // Only channel chats exist. Wait for a personal chat instead of claiming a deleted Bot.
          hasDeferredBotShares = true
          continue
        }
        let ref = SharedBotShare(id: share.id, hostId: hostId, botId: botId, chatId: bot?.defaultChat?.id ?? "main")
        switch PendingSharePlanner.botDisposition(
          botExists: bot != nil,
          chatSessionId: bot?.defaultChat?.sessionId,
          botsLoadedLive: host.botsLoadedLive)
        {
        case .chatSession(let chat):
          // Open the chat so its writer can move the first draft. Filling the session first
          // would block that move or duplicate files from a send still awaiting confirmation.
          let first = BotFirstMessageTarget(hostId: hostId, botId: botId, chatId: ref.chatId)
          if draftStore.canReceiveDraft(first.draftKey, on: hostId) {
            guard host.session(chat).applyShared(entry, from: store) else { continue }
          } else {
            hasDeferredBotShares = true
          }
          if PendingSharePlanner.shouldOpenShare(
            entry, isOpeningNewSession: isOpeningNewSession, openedShareIds: openedShareIds)
          {
            openedShareIds.insert(share.id)
            store.markOpened(share.id)
            shared = .bot(ref)
          }
        case .emptyBot:
          emptyDrafts.append(
            EmptyBotDraft(
              entry: entry, host: ObjectIdentifier(host), generation: host.welcomeGeneration, chatId: ref.chatId))
          if PendingSharePlanner.shouldOpenEmptyBotShare(
            entry, isOpeningNewSession: isOpeningNewSession, openedShareIds: openedShareIds)
          {
            openedShareIds.insert(share.id)
            // Keep `textPlaced` false until `BotChatView` saves the first-message draft on disk.
            store.markOpened(share.id)
            shared = .bot(ref)
          }
        case .deletedBot:
          // The host's live Bot list loaded without this Bot: move text and files to New session.
          if store.redirect(share.id, to: .newSession(hostId: hostId, projectPath: "", agentId: nil)) != nil {
            openedShareIds.remove(share.id)
            redirectedDeletedBotShare = true
          }
        case .deferUntilBotsLoaded:
          // Bots may still be loading on cold launch or while offline; keep the share intact.
          hasDeferredBotShares = true
        }
      case .newSession(let hostId, let projectPath, let agentId):
        guard share.effectiveAction == .draft, !entry.progress.opened, !openedShareIds.contains(share.id) else {
          continue
        }
        guard !isOpeningNewSession, share.files.count <= AttachmentLimits.count,
          draftStore.canPlaceNewSessionShare(share)
        else {
          waitingForNewSession = true
          continue
        }
        openedShareIds.insert(share.id)
        shared = .newSession(
          SharedNewSession(
            id: share.id, hostId: hostId, projectPath: projectPath.isEmpty ? nil : projectPath,
            agentId: agentId, draft: entry.needsText ? share.text : ""))
      }
    }

    // Keep any actively in-flight share visible even if foreground refresh raced its store update.
    for existing in pendingOfflineBotShares where inFlightBotShareIds.contains(existing.id) {
      if !remainingOffline.contains(where: { $0.id == existing.id }) {
        remainingOffline.append(existing)
      }
    }
    pendingOfflineBotShares = remainingOffline
    if !emptyDrafts.isEmpty || !emptyBotShares.isEmpty {
      emptyBotShares = emptyDrafts
      sharedInboxRevision &+= 1
    }
    if redirectedDeletedBotShare {
      toast = Toast(
        message: String(localized: "That Bot was deleted. Moved what you shared to New session."),
        action: String(localized: "OK")
      ) {}
      receiveShares()
    }
    Set(remainingOffline.map(\.destination.hostId)).forEach { announceQueuedBotShares(for: $0) }
  }

  /// Says, once, that what was shared waits for its computer. Only when that is known to be offline:
  /// one still connecting, as on every return to the app, most often takes it a moment later.
  func announceQueuedBotShares(for hostId: String) {
    guard !unannouncedBotShareIds.isEmpty, let host = host(hostId) else { return }
    switch host.state {
    case .hostOffline, .unreachable: break
    case .connecting, .connected, .reconnecting: return
    }
    let waiting = pendingOfflineBotShares.filter {
      $0.destination.hostId == hostId && unannouncedBotShareIds.contains($0.id)
    }
    guard !waiting.isEmpty else { return }
    unannouncedBotShareIds.subtract(waiting.map(\.id))
    toast = Toast(
      message: String(
        localized: "\(host.displayName) is offline. This will send once it’s online and Yuyu Code is open.",
        table: "Yuyu"
      ),
      action: String(localized: "OK")
    ) {}
  }

  /// Sends locally queued Bot shares waiting for `hostId` once it reconnects.
  func flushOfflineBotShares(for hostId: String, retrying selected: PendingShare? = nil) {
    if let selected {
      if selected.destination.hostId == hostId { retryOfflineBotShare(selected) }
      return
    }
    guard lock.canProcessShares, shareIdentityReady, let store = PendingShareStore.appGroup,
      let host = host(hostId), host.botsLoadedLive
    else { return }
    for entry in store.pendingEntries() where entry.progressReadable {
      let share = entry.share
      guard share.isAutoRetryable, share.destination.hostId == hostId else { continue }
      guard case .bot(_, let botId, let botName) = share.destination else { continue }
      sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: false)
    }
  }

  func canRetryOfflineBotShare(_ preview: PendingShare) -> Bool {
    guard case .bot(let hostId, let botId, _) = preview.destination,
      let host = host(hostId), botShareTarget(preview, on: host, botId: botId) != nil,
      !cancelledBotShareIds.contains(preview.id),
      !scheduledBotShareIds.contains(preview.id),
      !inFlightBotShareIds.contains(preview.id)
    else { return false }
    return PendingSharePlanner.canRetry(
      preview, visible: pendingOfflineBotShares.first { $0.id == preview.id },
      stored: PendingShareStore.appGroup?.entry(preview.id)?.share, accountId: account.signedInId.value)
  }

  @discardableResult
  func retryOfflineBotShare(_ preview: PendingShare) -> Bool {
    guard canRetryOfflineBotShare(preview), case .bot(let hostId, let botId, let name) = preview.destination,
      let host = host(hostId)
    else { return false }
    return sendBotShareNow(preview, host: host, botId: botId, botName: name, openChat: false, manual: true)
  }

  /// Cancels and removes a locally queued offline Bot share when it is not actively sending.
  /// In-flight shares are refused to avoid racing disk reads with active attachment uploads.
  @discardableResult
  func cancelOfflineBotShare(_ shareId: UUID) -> Bool {
    guard !inFlightBotShareIds.contains(shareId),
      let visible = pendingOfflineBotShares.first(where: { $0.id == shareId }),
      let host = host(visible.destination.hostId), canPlace(visible, on: host), visible.effectiveAction == .sendNow
    else { return false }
    if visible.isSending {
      return false
    }
    cancelledBotShareIds.insert(shareId)
    if let store = PendingShareStore.appGroup {
      guard
        !store.contains(shareId)
          || (store.entry(shareId)?.share == visible
            && store.cancelIfNotInFlight(shareId, inFlightIds: inFlightBotShareIds))
      else {
        cancelledBotShareIds.remove(shareId)
        return false
      }
    }
    pendingOfflineBotShares.removeAll { $0.id == shareId }
    return true
  }

  /// Drop navigation state only. Originals belong to the inbox until an explicit action.
  private func discardBotRoutes(matching matches: (String, String) -> Bool) {
    emptyBotShares.removeAll { snapshot in
      guard case .bot(let hostId, let botId, _) = snapshot.entry.share.destination else { return false }
      return matches(hostId, botId)
    }
    sharedInboxRevision &+= 1
    if case .bot(let staged) = shared, matches(staged.hostId, staged.botId) { shared = nil }
  }

  func prunePendingSharesForAccountChange(activeAccountId: String?) {
    // Direct connections can outlive the account, including calls already waiting for unlock.
    lock.bindShareRequests(to: account.pairingAccount)
    if let botShareToastId, toast?.id == botShareToastId { toast = nil }
    botShareToastId = nil
    discardBotRoutes { _, _ in true }
    if case .newSession = shared { shared = nil }
    waitingForNewSession = false
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForAccountChange(activeAccountId: activeAccountId)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard let activeAccountId, !activeAccountId.isEmpty else { return true }
      return share.accountId != activeAccountId
    }
  }

  /// Prunes pending shares and staged Bot drafts for a removed or forgotten host.
  func prunePendingShares(forHost hostId: String) {
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForHost(hostId)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { $0.destination.hostId == hostId }
    discardBotRoutes { id, _ in id == hostId }
    if case .newSession(let staged) = shared, staged.hostId == hostId { shared = nil }
  }

  /// Prunes pending shares and staged Bot drafts for a deleted Bot.
  func prunePendingShares(forHost hostId: String, botId: String) {
    guard shareIdentityReady, let host = host(hostId), host.botsLoadedLive, host.shareBot(botId) == nil else {
      hasDeferredBotShares = true
      return
    }
    defer { receiveShares() }
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForBot(hostId: hostId, botId: botId) { canPlace($0, on: host) }
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && destBotId == botId
    }
    discardBotRoutes { $0 == hostId && $1 == botId }
  }

  /// Prunes pending Bot shares on `hostId` whose Bot no longer exists after a live Bot list sync.
  func prunePendingSharesForMissingBots(hostId: String, validBotIds: Set<String>) {
    guard shareIdentityReady, let host = host(hostId), host.botsLoadedLive else { return }
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneMissingBots(hostId: hostId, validBotIds: validBotIds) { canPlace($0, on: host) }
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && !validBotIds.contains(destBotId)
    }
    discardBotRoutes { $0 == hostId && !validBotIds.contains($1) }
  }

  private func botShareTarget(_ share: PendingShare, on host: HostModel, botId: String) -> PendingShare.BotSendTarget? {
    guard canPlace(share, on: host), !host.removingEmptyMainChats.contains(botId) else { return nil }
    return share.botSendTarget(hostId: host.id, accountId: account.signedInId.value, liveBot: host.shareBot(botId))
  }

  @discardableResult
  private func sendBotShareNow(
    _ share: PendingShare, host: HostModel, botId: String, botName: String?, openChat: Bool, manual: Bool = false
  ) -> Bool {
    guard let target = botShareTarget(share, on: host, botId: botId),
      manual || share.isAutoRetryable,
      !cancelledBotShareIds.contains(share.id), !inFlightBotShareIds.contains(share.id),
      scheduledBotShareIds.insert(share.id).inserted
    else { return false }
    let batch = botShareBatch
    let generation = host.welcomeGeneration
    botShareSerialQueue.enqueue(hostId: host.id) { [weak self, gate = shareGate] in
      await ShareRequestGate.$current.withValue(gate) {
        await self?.performBotShareSend(
          share, batch: batch, host: host, botId: botId, botName: botName, openChat: openChat,
          manual: manual, generation: generation, target: target)
      }
    }
    return true
  }

  /// The next read schedules the whole waiting batch in disk order, including its first item.
  private func pauseBotShares() {
    botShareBatch = UUID()
    scheduledBotShareIds.formIntersection(inFlightBotShareIds)
  }

  private func performBotShareSend(
    _ share: PendingShare,
    batch: UUID,
    host: HostModel,
    botId: String,
    botName: String?,
    openChat: Bool,
    manual: Bool,
    generation: Int,
    target: PendingShare.BotSendTarget
  ) async {
    guard batch == botShareBatch else { return }
    defer {
      scheduledBotShareIds.remove(share.id)
      inFlightBotShareIds.remove(share.id)
      // A reconnect may have skipped this item while its old operation still owned the slot.
      if !manual, generation != host.welcomeGeneration, host.botsLoadedLive, canPlace(share, on: host),
        PendingShareStore.appGroup?.entry(share.id)?.share.isAutoRetryable == true
      {
        receiveShares()
      }
    }
    guard let gate = ShareRequestGate.current, ownsShareRequest(gate) else { return }
    guard lock.canProcessShares else { return pauseBotShares() }
    guard let store = PendingShareStore.appGroup else { return }
    func currentTarget(_ expected: PendingShare) -> PendingShare.BotSendTarget? {
      guard ownsShareRequest(gate), batch == botShareBatch, !cancelledBotShareIds.contains(share.id),
        generation == host.welcomeGeneration, let live = botShareTarget(share, on: host, botId: botId),
        target.accepts(live), store.entry(share.id)?.share == expected
      else { return nil }
      return live
    }
    guard currentTarget(share) != nil,
      manual ? pendingOfflineBotShares.first(where: { $0.id == share.id }) == share : share.isAutoRetryable,
      inFlightBotShareIds.insert(share.id).inserted
    else { return }
    let fileURLs = store.fileURLs(for: share)
    let fileMeta = share.files
    let hostId = host.id
    var sendingShare = share
    sendingShare.queuedOffline = true
    sendingShare.deliveryStatus = .sending
    sendingShare.lastError = nil
    sendingShare.uncertainDelivery = nil
    guard store.updateIfPresent(sendingShare) else {
      pendingOfflineBotShares.removeAll { $0.id == share.id }
      return
    }
    upsertOfflineBotShare(sendingShare)

    func ownsAttempt() -> Bool {
      self.host(hostId) === host && !host.wasRemoved && share.belongs(to: account.signedInId.value)
        && !cancelledBotShareIds.contains(share.id) && store.entry(share.id)?.share == sendingShare
    }

    func requeue() {
      guard ownsAttempt() else { return }
      // An interrupted manual attempt never turns an uncertain or failed send into an automatic one.
      var queued = share
      if !manual {
        queued.queuedOffline = true
        queued.deliveryStatus = .queued
      }
      if store.updateIfPresent(queued) {
        upsertOfflineBotShare(queued)
      } else {
        pendingOfflineBotShares.removeAll { $0.id == share.id }
      }
    }

    var sendDispatched = false
    do {
      var contentBlocks: [UserContent] = []
      let trimmedText = share.text.trimmingCharacters(in: .whitespacesAndNewlines)
      if !fileURLs.isEmpty {
        guard host.carriesBytes else {
          throw HostRequestError(
            code: "unsupported",
            message: String(localized: "Couldn’t send shared files to \(host.displayName)", table: "Yuyu"))
        }
        for (url, meta) in zip(fileURLs, fileMeta) {
          let record: Attachment? = try await host.sharedUploads.withSlot {
            guard !Task.isCancelled, currentTarget(sendingShare) != nil else { return nil }
            let data = try await Task.detached(priority: .userInitiated) {
              try AttachmentFile.readBoundedBytes(at: url)
            }.value
            guard lock.canProcessShares else {
              pauseBotShares()
              return nil
            }
            guard !Task.isCancelled, currentTarget(sendingShare) != nil else { return nil }
            let ext = url.pathExtension
            let fallbackMime = meta.kind == .image ? "image/jpeg" : "application/octet-stream"
            let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? fallbackMime
            return try await host.client.addAttachment(
              bytes: data, mimeType: mime, name: meta.name, thumb: nil)
          }
          guard let record else { return requeue() }
          guard lock.canProcessShares else {
            pauseBotShares()
            return requeue()
          }
          contentBlocks.append(.ref(.attachment(record)))
        }
      }
      let sendText = trimmedText.isEmpty ? fileMeta.map(\.name).joined(separator: ", ") : trimmedText
      if !trimmedText.isEmpty {
        contentBlocks.append(.text(trimmedText))
      }
      let contentArg: [UserContent]? = contentBlocks.isEmpty ? nil : contentBlocks
      guard !Task.isCancelled, let destination = currentTarget(sendingShare) else { return requeue() }
      let result: BotSendMainResult
      sendDispatched = true
      if let chatId = destination.chatId {
        result = try await host.sendBotChat(
          botId: botId, chatId: chatId, text: sendText, content: contentArg)
      } else {
        result = try await host.sendBotMain(botId: botId, text: sendText, content: contentArg)
      }
      guard ownsAttempt() else { return }
      store.remove(share)
      pendingOfflineBotShares.removeAll { $0.id == share.id }
      unannouncedBotShareIds.remove(share.id)
      guard ownsShareRequest(gate), canPlace(share, on: host), batch == botShareBatch,
        generation == host.welcomeGeneration, result.bot.id == botId,
        let resolvedChatId = result.bot.chat(forSessionId: result.sessionId)?.id ?? destination.chatId,
        let resolved = host.shareBot(botId)?.chat(id: resolvedChatId), resolved.isDefaultCandidate,
        resolved.channel == nil
      else { return }
      let resolvedName =
        result.bot.name.isEmpty ? (botName ?? String(localized: "Bot")) : result.bot.name
      if openChat {
        open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: resolvedChatId)))
        toast = Toast(
          message: String(localized: "Handed over to \(resolvedName)", table: "Yuyu"),
          action: String(localized: "OK")
        ) {}
      } else {
        toast = Toast(
          message: String(localized: "Sent queued item to \(resolvedName)", table: "Yuyu"),
          action: String(localized: "Open")
        ) { [weak self, weak host] in
          guard let self, let host, self.canPlace(share, on: host),
            host.shareBot(botId)?.chat(id: resolvedChatId)?.isDefaultCandidate == true
          else { return }
          self.open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: resolvedChatId)))
        }
      }
      botShareToastId = toast?.id
    } catch {
      guard ownsShareRequest(gate) else { return }
      Logger.appGroup.error("Could not hand off shared Bot item: \(error.localizedDescription)")
      // Never resurrect a share that was already cancelled or pruned while this attempt ran.
      guard ownsAttempt() else { return }
      let tooLarge = error as? AttachmentFile.ReadFailure == .tooLarge
      if manual && !sendDispatched { return requeue() }
      switch PendingShare.classifyDeliveryError(error, sendDispatched: sendDispatched) {
      case .markFailed(let uncertainDelivery):
        var failed = share
        failed.queuedOffline = true
        failed.deliveryStatus = .failed
        let detail =
          uncertainDelivery
          ? Self.uncertainDeliveryMessage
          : (tooLarge ? RemoteChannel.tooLarge : (host.botWords(for: error) ?? error.localizedDescription))
        failed.lastError = detail
        failed.uncertainDelivery = uncertainDelivery
        if store.updateIfPresent(failed) {
          upsertOfflineBotShare(failed)
        } else {
          pendingOfflineBotShares.removeAll { $0.id == share.id }
        }
        toast = Toast(message: detail, action: String(localized: "OK")) {}
        botShareToastId = toast?.id
      case .retryWhenOnline:
        if !lock.canProcessShares { pauseBotShares() }
        requeue()
      }
    }
  }

  private func upsertOfflineBotShare(_ share: PendingShare) {
    if let index = pendingOfflineBotShares.firstIndex(where: { $0.id == share.id }) {
      pendingOfflineBotShares[index] = share
    } else {
      pendingOfflineBotShares.append(share)
    }
  }

  static var uncertainDeliveryMessage: String {
    String(
      localized: "May have already been sent. Check the conversation before retrying.",
      table: "Yuyu"
    )
  }

  func deferShare(_ id: UUID) { openedShareIds.remove(id) }

  private var isOpeningNewSession: Bool {
    if case .newSession = shared { return true }
    return newSession != nil
      || paths.values.contains { routes in
        routes.contains { if case .newSession = $0 { true } else { false } }
      }
  }
}

extension DraftStore {
  /// A crash can leave a durable draft whose placement receipt has not reached the inbox.
  func canPlaceNewSessionShare(_ share: PendingShare) -> Bool {
    guard case .newSession(let hostId, _, _) = share.destination, share.effectiveAction == .draft else { return false }
    if canReceiveNewSessionDraft() { return true }
    guard let saved = newSessionDraft(), saved.hostId == hostId else { return false }
    return saved.draft.appliedShares?.contains(share.id) == true
      || saved.draft.items.contains { item in
        item.shareDestination == share.destination
          && share.files.indices.contains {
            PendingShare.shareKey(shareId: share.id, fileIndex: $0) == item.shareKey
          }
      }
  }
}

extension SessionModel {
  /// Adds a share to the draft through the composer's own paths, its files once the host is
  /// connected; nothing is sent. Taking the same share again adds nothing twice.
  func applyShared(_ entry: PendingShareEntry, from store: PendingShareStore) -> Bool {
    guard entry.share.effectiveAction == .draft, let app = host.app, app.canPlace(entry.share, on: host),
      host.savedDraft(id) != nil || app.draftStore.canReceiveDraft(id, on: host.id)
    else { return false }
    // A send awaiting a receipt still owns its share, even across a relaunch.
    let heldKeys = (held + unconfirmed).flatMap { $0.taken.saved.items.compactMap(\.shareKey) }
    let plan = PendingSharePlanner.plan(
      entry: entry, appliedShareIds: appliedShares, uploadedShareKeys: attachments.uploadedShareKeys,
      attachedShareKeys: attachments.shareKeys.union(heldKeys), existingAttachmentCount: attachments.items.count)
    if plan.addText {
      appliedShares.insert(entry.share.id)
      draft = draft.isEmpty ? entry.share.text : draft + "\n\n" + entry.share.text
    }
    if plan.addText || plan.markTextAlreadyPlaced {
      Task { [weak self, weak host] in
        guard let self, let host, self.appliedShares.contains(entry.id), !self.draft.isEmpty,
          await self.persistDraftNow(), self.appliedShares.contains(entry.id),
          host.app?.canPlace(entry.share, on: host) == true, store.entry(entry.id)?.share == entry.share
        else { return }
        if case .bot(_, let botId, _) = entry.share.destination,
          host.shareBot(botId)?.defaultChat?.sessionId != self.id
        {
          return
        }
        store.markTextPlaced(entry.id)
      }
    }
    let indices = plan.alreadyUploadedFiles + plan.filesToAttach + plan.overflowFiles
    attachments.addShared(indices.map { SharedFile(entry, $0) })
    return true
  }
}
