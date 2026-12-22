import YuyuKit
import Observation
import SwiftUI
import UniformTypeIdentifiers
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
    #if DEBUG
      if PersonalAgentGallery.isOn && PersonalAgentGallery.showOfflineQueue { return }
    #endif
    guard let store = PendingShareStore.appGroup else { return }
    let folder = FileManager.default.temporaryDirectory.appending(path: "Shared")
    let pending = store.recoverInterruptedSending(
      inFlightIds: inFlightBotShareIds,
      uncertainMessage: Self.uncertainDeliveryMessage
    )
    // One New session at a time; the others wait for the next return to the foreground.
    let newSession = pending.last { if case .newSession = $0.destination { true } else { false } }
    var remainingOffline: [PendingShare] = []

    for share in pending {
      guard let host = host(share.destination.hostId), !host.wasRemoved else {
        Logger.appGroup.notice("Dropped a share for a host this device no longer has")
        store.remove(share)
        continue
      }
      if case .bot(let hostId, let botId, let botName) = share.destination {
        if share.effectiveAction == .sendNow {
          if share.isFailed || share.isSending || inFlightBotShareIds.contains(share.id) {
            remainingOffline.append(share)
            continue
          }
          if host.state.isConnected {
            let wasAlreadyQueued = pendingOfflineBotShares.contains { $0.id == share.id }
            var sending = share
            sending.queuedOffline = true
            sending.deliveryStatus = .sending
            sending.lastError = nil
            remainingOffline.append(sending)
            sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: !wasAlreadyQueued)
          } else {
            var queued = share
            let newlyQueued = !queued.isQueuedOffline
            if newlyQueued || queued.deliveryStatus != .queued {
              queued.queuedOffline = true
              queued.deliveryStatus = .queued
              queued.lastError = nil
              try? store.update(queued)
            }
            remainingOffline.append(queued)
            if newlyQueued {
              let resolvedName = host.bot(botId)?.name ?? botName ?? String(localized: "Assistant", table: "Yuyu")
              toast = Toast(
                message: String(
                  localized: "Saved on this iPhone. Will hand off to \(resolvedName) when \(host.displayName) is online.",
                  table: "Yuyu"
                ),
                action: String(localized: "OK")
              ) {}
            }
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

    pendingOfflineBotShares = remainingOffline
  }

  /// Sends locally queued Bot shares waiting for `hostId` once it reconnects.
  /// Automatic flushes only retry `.queued` shares; pass `includeFailed: true` only when the
  /// user explicitly taps Retry after inspecting the error or conversation.
  func flushOfflineBotShares(for hostId: String, includeFailed: Bool = false) {
    guard let store = PendingShareStore.appGroup,
      let host = host(hostId),
      !host.wasRemoved,
      host.state.isConnected
    else { return }
    let recovered = store.recoverInterruptedSending(
      inFlightIds: inFlightBotShareIds,
      uncertainMessage: Self.uncertainDeliveryMessage
    )
    let queued = recovered.filter { share in
      guard case .bot(let destHostId, _, _) = share.destination else { return false }
      guard destHostId == hostId, share.effectiveAction == .sendNow else { return false }
      if share.isSending || inFlightBotShareIds.contains(share.id) { return false }
      return includeFailed ? (share.isAutoRetryable || share.isFailed) : share.isAutoRetryable
    }
    for share in queued {
      guard case .bot(_, let botId, let botName) = share.destination else { continue }
      sendBotShareNow(share, host: host, botId: botId, botName: botName, openChat: false)
    }
  }

  /// Cancels and removes a locally queued offline Bot share from the pending store.
  func cancelOfflineBotShare(_ shareId: UUID) {
    guard let store = PendingShareStore.appGroup else { return }
    if let match = store.pending().first(where: { $0.id == shareId }) {
      store.remove(match)
    }
    pendingOfflineBotShares.removeAll { $0.id == shareId }
  }

  /// Takes any pending shared files waiting for an empty Bot chat composer.
  func takePendingSharedBotFiles(hostId: String, botId: String) -> [SharedFile] {
    pendingSharedBotFiles.removeValue(forKey: "\(hostId)/\(botId)") ?? []
  }

  private func sendBotShareNow(
    _ share: PendingShare,
    host: HostModel,
    botId: String,
    botName: String?,
    openChat: Bool
  ) {
    guard let store = PendingShareStore.appGroup else { return }
    guard inFlightBotShareIds.insert(share.id).inserted else { return }
    let fileURLs = store.fileURLs(for: share)
    let fileMeta = share.files
    let hostId = host.id
    var sendingShare = share
    sendingShare.queuedOffline = true
    sendingShare.deliveryStatus = .sending
    sendingShare.lastError = nil
    try? store.update(sendingShare)
    upsertOfflineBotShare(sendingShare)

    Task { @MainActor [weak self] in
      defer { self?.inFlightBotShareIds.remove(share.id) }
      guard let self else { return }
      var sendDispatched = false
      do {
        var contentBlocks: [UserContent] = []
        let trimmedText = share.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !fileURLs.isEmpty {
          guard host.carriesBytes else {
            if trimmedText.isEmpty {
              store.remove(share)
              self.pendingOfflineBotShares.removeAll { $0.id == share.id }
              self.toast = Toast(
                message: String(localized: "Couldn’t send shared files to \(host.displayName)", table: "Yuyu"),
                action: String(localized: "OK")
              ) {}
              return
            }
            throw HostRequestError(code: "unsupported", message: "Host does not support file attachments")
          }
          for (url, meta) in zip(fileURLs, fileMeta) {
            let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url) }.value
            let ext = url.pathExtension
            let fallbackMime = meta.kind == .image ? "image/jpeg" : "application/octet-stream"
            let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? fallbackMime
            let record = try await host.client.addAttachment(
              bytes: data, mimeType: mime, name: meta.name, thumb: nil)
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
        self.pendingOfflineBotShares.removeAll { $0.id == share.id }
        let resolvedChatId = result.bot.chat(forSessionId: result.sessionId)?.id ?? defaultChat?.id ?? "main"
        let resolvedName = result.bot.name.isEmpty ? (botName ?? String(localized: "Assistant", table: "Yuyu")) : result.bot.name
        if openChat {
          self.open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: resolvedChatId)))
          self.toast = Toast(
            message: String(localized: "Handed off to \(resolvedName)", table: "Yuyu"),
            action: String(localized: "OK")
          ) {}
        } else {
          self.toast = Toast(
            message: String(localized: "Sent queued item to \(resolvedName)", table: "Yuyu"),
            action: String(localized: "Open")
          ) { [weak self] in
            self?.open(.botChat(BotChatRoute(hostId: hostId, botId: botId, chatId: resolvedChatId)))
          }
        }
      } catch {
        Logger.appGroup.error("Could not hand off shared Bot item: \(error.localizedDescription)")
        switch PendingShare.classifyDeliveryError(error, sendDispatched: sendDispatched) {
        case .dropPermanent:
          store.remove(share)
          self.pendingOfflineBotShares.removeAll { $0.id == share.id }
          let detail = host.words(for: error) ?? error.localizedDescription
          self.toast = Toast(message: detail, action: String(localized: "OK")) {}
        case .markFailed(let uncertainDelivery):
          var failed = share
          failed.queuedOffline = true
          failed.deliveryStatus = .failed
          let detail =
            uncertainDelivery
            ? Self.uncertainDeliveryMessage
            : (host.words(for: error) ?? error.localizedDescription)
          failed.lastError = detail
          try? store.update(failed)
          self.upsertOfflineBotShare(failed)
          self.toast = Toast(message: detail, action: String(localized: "OK")) {}
        case .retryWhenOnline:
          var queued = share
          queued.queuedOffline = true
          queued.deliveryStatus = .queued
          queued.lastError = nil
          try? store.update(queued)
          self.upsertOfflineBotShare(queued)
        }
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
