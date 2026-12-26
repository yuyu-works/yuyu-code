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
  let projectPath: String
  /// The agent picked in the share, else New session's own choice.
  let agentId: String?
  let draft: String
  /// The pictures and files, for the composer to add as it adds its own.
  let files: [SharedFile]
}

/// A share routed to a Bot (including the Personal Agent), either placed in its draft or sent now.
struct SharedBotShare: Identifiable {
  let id: UUID
  let hostId: String
  let botId: String
  let botName: String?
  let chatId: String
  let draft: String
  let files: [SharedFile]
  let action: PendingShare.Action
}

/// A shared picture or file, moved into the app's temporary folder.
struct SharedFile {
  let url: URL
  let kind: PendingShare.File.Kind
}

extension AppModel {
  /// Puts what was shared to Kettu in place, at launch and on each return to the foreground: a
  /// session's share into its draft, the latest share for New session into `shared`, Bot shares
  /// either handed off right away, queued locally while offline, or loaded into the Bot's draft.
  func receiveShares() {
    guard lock.canProcessShares else { return }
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
        let pending = await Task.detached(priority: .userInitiated) { store.pending() }.value
        guard lock.canProcessShares else { break }
        if !pending.isEmpty || !pendingOfflineBotShares.isEmpty { place(pending, from: store) }
      }
      receivingShares = false
    }
  }

  private func place(_ pending: [PendingShare], from store: PendingShareStore) {
    let folder = FileManager.default.temporaryDirectory.appending(path: "Shared")
    let pending =
      pending.contains { $0.effectiveDeliveryStatus == .sending && !inFlightBotShareIds.contains($0.id) }
      ? store.recoverInterruptedSending(
        inFlightIds: inFlightBotShareIds,
        uncertainMessage: Self.uncertainDeliveryMessage
      )
      : pending
    // One New session at a time; the others wait for the next return to the foreground.
    let newSession = pending.last { if case .newSession = $0.destination { true } else { false } }
    var remainingOffline: [PendingShare] = []

    let activeAccountId = account.signedInId.value
    let awaitingCloudHosts = account.isSignedIn || account.status == .signingIn

    for share in pending {
      if let shareAccountId = share.accountId, !shareAccountId.isEmpty, shareAccountId != activeAccountId {
        // Without an account the sign-in may only be unread yet; signing out clears the queue itself.
        guard activeAccountId != nil else { continue }
        Logger.appGroup.notice("Dropped a share belonging to a different account")
        cancelledBotShareIds.insert(share.id)
        store.remove(share)
        continue
      }
      guard let host = host(share.destination.hostId) else {
        if !awaitingCloudHosts {
          Logger.appGroup.notice("Dropped a share for a host this device no longer has")
          cancelledBotShareIds.insert(share.id)
          store.remove(share)
        }
        continue
      }
      guard !host.wasRemoved else {
        Logger.appGroup.notice("Dropped a share for a removed host")
        cancelledBotShareIds.insert(share.id)
        store.remove(share)
        continue
      }
      if case .bot(let hostId, let botId, let botName) = share.destination {
        if share.effectiveAction == .sendNow {
          if cancelledBotShareIds.contains(share.id) {
            continue
          }
          if share.isFailed || share.isSending || inFlightBotShareIds.contains(share.id)
            || scheduledBotShareIds.contains(share.id)
          {
            let existing = pendingOfflineBotShares.first(where: { $0.id == share.id }) ?? share
            remainingOffline.append(existing)
            continue
          }
          if host.state.isConnected {
            let wasAlreadyQueued = pendingOfflineBotShares.contains { $0.id == share.id }
            var pendingSend = share
            pendingSend.queuedOffline = true
            pendingSend.deliveryStatus = .queued
            pendingSend.lastError = nil
            remainingOffline.append(pendingSend)
            sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: !wasAlreadyQueued)
          } else {
            var queued = share
            let newlyQueued = !queued.isQueuedOffline
            if newlyQueued || queued.deliveryStatus != .queued {
              queued.queuedOffline = true
              queued.deliveryStatus = .queued
              queued.lastError = nil
              _ = store.updateIfPresent(queued)
            }
            remainingOffline.append(queued)
            if newlyQueued { unannouncedBotShareIds.insert(share.id) }
          }
          continue
        }
        // Draft action for a Bot: take immediately and open the Bot's default chat with draft + files.
        let files: [SharedFile]
        do {
          files = zip(try store.take(share, into: folder), share.files).map { SharedFile(url: $0, kind: $1.kind) }
        } catch {
          Logger.appGroup.error("Could not take a Bot share: \(error.localizedDescription)")
          continue
        }
        let defaultChat = host.bot(botId)?.defaultChat
        let chatId = defaultChat?.id ?? "main"
        if let sessionId = defaultChat?.sessionId, !sessionId.isEmpty {
          host.session(sessionId).addShared(share.text, files: files)
          if !isOpeningNewSession {
            shared = .bot(
              SharedBotShare(
                id: share.id, hostId: hostId, botId: botId, botName: botName, chatId: chatId,
                draft: "", files: [], action: .draft))
          }
        } else {
          if !files.isEmpty {
            pendingSharedBotFiles["\(hostId)/\(botId)", default: []].append(contentsOf: files)
          }
          if !isOpeningNewSession {
            let existingDraft: String
            if case .bot(let prev) = shared, prev.hostId == hostId, prev.botId == botId, !prev.draft.isEmpty {
              existingDraft = share.text.isEmpty ? prev.draft : "\(prev.draft)\n\n\(share.text)"
            } else {
              existingDraft = share.text
            }
            shared = .bot(
              SharedBotShare(
                id: share.id, hostId: hostId, botId: botId, botName: botName, chatId: chatId,
                draft: existingDraft, files: pendingSharedBotFiles["\(hostId)/\(botId)"] ?? files, action: .draft))
          }
        }
        continue
      }

      if case .newSession = share.destination, share.id != newSession?.id || isOpeningNewSession { continue }
      let files: [SharedFile]
      do {
        files = zip(try store.take(share, into: folder), share.files).map { SharedFile(url: $0, kind: $1.kind) }
      } catch {
        Logger.appGroup.error("Could not take a share: \(error.localizedDescription)")
        continue
      }
      switch share.destination {
      case .session(let hostId, let sessionId):
        host.session(sessionId).addShared(share.text, files: files)
        if !isOpeningNewSession { shared = .session(SessionRef(hostId: hostId, sessionId: sessionId)) }
      case .newSession(let hostId, let projectPath, let agentId):
        shared = .newSession(
          SharedNewSession(
            id: share.id, hostId: hostId, projectPath: projectPath, agentId: agentId, draft: share.text, files: files))
      case .bot:
        break
      }
    }

    // Keep any actively in-flight share visible even if foreground refresh raced its store update.
    for existing in pendingOfflineBotShares where inFlightBotShareIds.contains(existing.id) {
      if !remainingOffline.contains(where: { $0.id == existing.id }) {
        remainingOffline.append(existing)
      }
    }
    pendingOfflineBotShares = remainingOffline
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
  /// Automatic flushes only retry `.queued` shares; pass `includeFailed: true` only when the
  /// user explicitly taps Retry after inspecting the error or conversation.
  func flushOfflineBotShares(for hostId: String, includeFailed: Bool = false) {
    guard lock.canProcessShares else { return }
    guard let store = PendingShareStore.appGroup,
      let host = host(hostId),
      !host.wasRemoved,
      host.state.isConnected
    else { return }
    let recovered = store.recoverInterruptedSending(
      inFlightIds: inFlightBotShareIds,
      uncertainMessage: Self.uncertainDeliveryMessage
    )
    let activeAccountId = account.signedInId.value
    let queued = recovered.filter { share in
      if let shareAccountId = share.accountId, !shareAccountId.isEmpty, shareAccountId != activeAccountId {
        guard activeAccountId != nil else { return false }
        cancelledBotShareIds.insert(share.id)
        store.remove(share)
        pendingOfflineBotShares.removeAll { $0.id == share.id }
        return false
      }
      guard case .bot(let destHostId, _, _) = share.destination else { return false }
      guard destHostId == hostId, share.effectiveAction == .sendNow else { return false }
      guard !cancelledBotShareIds.contains(share.id),
        !share.isSending,
        !inFlightBotShareIds.contains(share.id),
        !scheduledBotShareIds.contains(share.id)
      else { return false }
      return includeFailed ? (share.isAutoRetryable || share.isFailed) : share.isAutoRetryable
    }
    for share in queued {
      guard case .bot(_, let botId, let botName) = share.destination else { continue }
      sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: false)
    }
  }

  /// Cancels and removes a locally queued offline Bot share when it is not actively sending.
  /// In-flight shares are refused to avoid racing disk reads with active attachment uploads.
  @discardableResult
  func cancelOfflineBotShare(_ shareId: UUID) -> Bool {
    guard !inFlightBotShareIds.contains(shareId) else { return false }
    if pendingOfflineBotShares.first(where: { $0.id == shareId })?.isSending == true {
      return false
    }
    cancelledBotShareIds.insert(shareId)
    if let store = PendingShareStore.appGroup {
      guard store.cancelIfNotInFlight(shareId, inFlightIds: inFlightBotShareIds) || !store.contains(shareId) else {
        cancelledBotShareIds.remove(shareId)
        return false
      }
    }
    pendingOfflineBotShares.removeAll { $0.id == shareId }
    return true
  }

  /// Takes any pending shared files waiting for an empty Bot chat composer.
  func takePendingSharedBotFiles(hostId: String, botId: String) -> [SharedFile] {
    pendingSharedBotFiles.removeValue(forKey: "\(hostId)/\(botId)") ?? []
  }

  /// Prunes pending shares and staged Bot draft files on sign-out or account switch.
  func prunePendingSharesForAccountChange(activeAccountId: String?) {
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForAccountChange(activeAccountId: activeAccountId)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard let activeAccountId, !activeAccountId.isEmpty else { return true }
      return share.accountId != activeAccountId
    }
    discardPendingSharedBotFiles { _ in true }
  }

  /// Prunes pending shares and staged Bot draft files for a removed or forgotten host.
  func prunePendingShares(forHost hostId: String) {
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForHost(hostId)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { $0.destination.hostId == hostId }
    let prefix = "\(hostId)/"
    discardPendingSharedBotFiles { $0.hasPrefix(prefix) }
  }

  /// Prunes pending shares and staged Bot draft files for a deleted Bot.
  func prunePendingShares(forHost hostId: String, botId: String) {
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneForBot(hostId: hostId, botId: botId)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && destBotId == botId
    }
    let key = "\(hostId)/\(botId)"
    discardPendingSharedBotFiles { $0 == key }
  }

  /// Prunes pending Bot shares on `hostId` whose Bot no longer exists after a live Bot list sync.
  func prunePendingSharesForMissingBots(hostId: String, validBotIds: Set<String>) {
    if let store = PendingShareStore.appGroup {
      let removed = store.pruneMissingBots(hostId: hostId, validBotIds: validBotIds)
      for item in removed { cancelledBotShareIds.insert(item.id) }
    }
    pendingOfflineBotShares.removeAll { share in
      guard case .bot(let destHostId, let destBotId, _) = share.destination else { return false }
      return destHostId == hostId && !validBotIds.contains(destBotId)
    }
    let prefix = "\(hostId)/"
    discardPendingSharedBotFiles { key in
      guard key.hasPrefix(prefix) else { return false }
      let botId = String(key.dropFirst(prefix.count))
      return !validBotIds.contains(botId)
    }
  }

  private func discardPendingSharedBotFiles(matching shouldRemove: (String) -> Bool) {
    let keys = pendingSharedBotFiles.keys.filter(shouldRemove)
    for key in keys {
      guard let files = pendingSharedBotFiles.removeValue(forKey: key) else { continue }
      for file in files {
        try? FileManager.default.removeItem(at: file.url)
      }
    }
    if case .bot(let staged) = shared, shouldRemove("\(staged.hostId)/\(staged.botId)") {
      shared = nil
    }
  }

  private func sendBotShareNow(
    _ share: PendingShare,
    host: HostModel,
    botId: String,
    botName: String?,
    openChat: Bool
  ) {
    guard !cancelledBotShareIds.contains(share.id) else { return }
    guard scheduledBotShareIds.insert(share.id).inserted else { return }
    let batch = botShareBatch
    botShareSerialQueue.enqueue(hostId: host.id) { [weak self] in
      await self?.performBotShareSend(
        share, batch: batch, host: host, botId: botId, botName: botName, openChat: openChat)
    }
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
    openChat: Bool
  ) async {
    guard batch == botShareBatch else { return }
    defer {
      scheduledBotShareIds.remove(share.id)
      inFlightBotShareIds.remove(share.id)
    }
    guard lock.canProcessShares else { return pauseBotShares() }
    guard let store = PendingShareStore.appGroup else { return }
    guard !cancelledBotShareIds.contains(share.id), store.contains(share.id) else {
      pendingOfflineBotShares.removeAll { $0.id == share.id }
      return
    }
    let activeAccountId = account.signedInId.value
    if let shareAccountId = share.accountId, !shareAccountId.isEmpty, shareAccountId != activeAccountId {
      guard activeAccountId != nil else { return }
      cancelledBotShareIds.insert(share.id)
      store.remove(share)
      pendingOfflineBotShares.removeAll { $0.id == share.id }
      return
    }
    guard !host.wasRemoved, host.state.isConnected else { return }
    // Verify the target Bot still exists on a live-synced host BEFORE uploading any attachments.
    if host.loaded && host.cachedAt == nil && host.bot(botId) == nil {
      prunePendingShares(forHost: host.id, botId: botId)
      toast = Toast(
        message: String(localized: "Bot not found", table: "Yuyu"),
        action: String(localized: "OK")
      ) {}
      return
    }
    guard inFlightBotShareIds.insert(share.id).inserted else { return }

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

    func requeue() {
      var queued = share
      queued.queuedOffline = true
      queued.deliveryStatus = .queued
      queued.lastError = nil
      queued.uncertainDelivery = nil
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
          let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
          guard lock.canProcessShares else {
            pauseBotShares()
            return requeue()
          }
          let ext = url.pathExtension
          let fallbackMime = meta.kind == .image ? "image/jpeg" : "application/octet-stream"
          let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? fallbackMime
          let record = try await host.client.addAttachment(
            bytes: data, mimeType: mime, name: meta.name, thumb: nil)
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
      let defaultChat = host.bot(botId)?.defaultChat
      let result: BotSendMainResult
      sendDispatched = true
      if let defaultChat {
        result = try await host.sendBotChat(
          botId: botId, chatId: defaultChat.id, text: sendText, content: contentArg)
      } else {
        result = try await host.sendBotMain(botId: botId, text: sendText, content: contentArg)
      }
      store.remove(share)
      pendingOfflineBotShares.removeAll { $0.id == share.id }
      unannouncedBotShareIds.remove(share.id)
      let resolvedChatId = result.bot.chat(forSessionId: result.sessionId)?.id ?? defaultChat?.id ?? "main"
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
        ) { [weak self] in
          self?.open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: resolvedChatId)))
        }
      }
    } catch {
      Logger.appGroup.error("Could not hand off shared Bot item: \(error.localizedDescription)")
      // Never resurrect a share that was already cancelled or pruned while this attempt ran.
      guard !cancelledBotShareIds.contains(share.id), store.contains(share.id) else {
        pendingOfflineBotShares.removeAll { $0.id == share.id }
        return
      }
      switch PendingShare.classifyDeliveryError(error, sendDispatched: sendDispatched) {
      case .markFailed(let uncertainDelivery):
        var failed = share
        failed.queuedOffline = true
        failed.deliveryStatus = .failed
        let detail =
          uncertainDelivery
          ? Self.uncertainDeliveryMessage
          : (host.botWords(for: error) ?? error.localizedDescription)
        failed.lastError = detail
        failed.uncertainDelivery = uncertainDelivery
        if store.updateIfPresent(failed) {
          upsertOfflineBotShare(failed)
        } else {
          pendingOfflineBotShares.removeAll { $0.id == share.id }
        }
        toast = Toast(message: detail, action: String(localized: "OK")) {}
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

  private var isOpeningNewSession: Bool {
    if case .newSession = shared { true } else { false }
  }
}

extension SessionModel {
  /// Adds a share to the draft through the composer's own paths, its files once the host is
  /// connected; nothing is sent.
  func addShared(_ text: String, files: [SharedFile]) {
    if !text.isEmpty { draft = draft.isEmpty ? text : draft + "\n\n" + text }
    attachments.addShared(files)
  }
}
