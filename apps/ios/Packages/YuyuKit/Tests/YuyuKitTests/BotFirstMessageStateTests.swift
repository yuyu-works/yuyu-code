import Foundation
import Testing

@testable import YuyuKit

@Suite("BotFirstMessageState")
struct BotFirstMessageStateTests {
  @Test(arguments: [false, true])
  func adoptsOnlyAnUnsentDraftIntoAnEmptySession(cold: Bool) throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    func reopen() -> DraftStore { DraftStore(folder: folder, inbox: inbox) }
    let source = root.appending(path: "source")
    let bytes = Data([7, 8, 9])
    try bytes.write(to: source)
    let share = PendingShare(
      destination: .bot(hostId: mainTarget.hostId, botId: mainTarget.botId),
      text: "offline", files: [.init(name: "file", kind: .file)])
    try inbox.add(share, copying: [source])
    let first = SessionDraft(text: share.text, sharedFiles: share.draftFiles)
    let store = reopen()
    let key = mainTarget.draftKey
    let host = mainTarget.hostId
    store.save(first, for: key, on: host)
    store.flushNow()
    try FileManager.default.removeItem(at: source)
    let current = cold ? reopen() : store
    #expect(current.adoptFirstDraft(from: otherHostMain, into: "sid") == nil)
    #expect(current.adoptFirstDraft(from: otherBotMain, into: "sid") == nil)
    #expect(current.adoptFirstDraft(from: chatBTarget, into: "sid") == nil)
    let existing = SessionDraft(text: "existing")
    current.save(existing, for: "sid", on: host)
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    current.flushNow()
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    #expect(current.draft("sid", on: host) == existing)
    #expect(current.draft(key, on: host) == first)
    current.remove("sid", on: host)
    current.flushNow()
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == first)
    let after = reopen()
    #expect(after.draft(key, on: host) == nil)
    #expect(after.draft("sid", on: host) == first)
    let file = try #require(first.sharedFiles.first)
    #expect(try Data(contentsOf: after.sharedURL(file, on: host)) == bytes)
    after.remove("sid", on: host)
    after.flushNow()
    #expect(reopen().adoptFirstDraft(from: mainTarget, into: "sid") == nil)
  }

  @Test func neverAdoptsUnconfirmedOrSentFirstMessages() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, inbox: nil)
    let target = mainTarget
    let send = PendingSend(scope: target.botId, message: PendingSend.message(text: "sent"), options: "")
    let draft = SessionDraft(text: "sent", pending: send.awaitingReply)
    store.save(draft, for: target.draftKey, on: target.hostId)
    store.flushNow()
    let cold = DraftStore(folder: root, inbox: nil)
    #expect(cold.adoptFirstDraft(from: target, into: "sid") == nil)
    #expect(cold.draft(target.draftKey, on: target.hostId)?.pending?.unsure == true)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.adoptFirstDraft(from: target, into: "sid") == nil)
    #expect(cold.draft(target.draftKey, on: target.hostId) == nil)
    var edited = draft
    edited.text = "edited while awaiting a reply"
    cold.save(edited, for: target.draftKey, on: target.hostId)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.draft(target.draftKey, on: target.hostId)?.text == edited.text)
    #expect(cold.draft(target.draftKey, on: target.hostId)?.pending == nil)
    let newer = SessionDraft(text: "new draft")
    cold.save(newer, for: target.draftKey, on: target.hostId)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.draft(target.draftKey, on: target.hostId) == newer)
  }

  @Test(arguments: [false, true])
  func adoptsOnlyAnUnsentDraftIntoAnEmptySessionWithInboxProgress(cold: Bool) throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let inbox = PendingShareStore(folder: root.appending(path: "inbox"))
    let folder = root.appending(path: "drafts")
    func reopen() -> DraftStore { DraftStore(folder: folder) }
    let source = root.appending(path: "source")
    let bytes = Data([7, 8, 9])
    try bytes.write(to: source)
    let share = PendingShare(
      destination: .bot(hostId: mainTarget.hostId, botId: mainTarget.botId),
      text: "offline", files: [.init(name: "file", kind: .file)])
    try inbox.add(share, copying: [source])
    let keyForFile = PendingShare.shareKey(shareId: share.id, fileIndex: 0)
    let item = SessionDraft.Item(
      attachment: YuyuKit.Attachment(id: "remote", type: "file", name: "file"),
      shareKey: keyForFile, shareDestination: share.destination)
    let first = SessionDraft(text: share.text, items: [item], appliedShares: [share.id])
    let store = reopen()
    let key = mainTarget.draftKey
    let host = mainTarget.hostId
    store.save(first, for: key, on: host)
    store.flushNow()
    try FileManager.default.removeItem(at: source)
    let current = cold ? reopen() : store
    #expect(current.adoptFirstDraft(from: otherHostMain, into: "sid") == nil)
    #expect(current.adoptFirstDraft(from: otherBotMain, into: "sid") == nil)
    #expect(current.adoptFirstDraft(from: chatBTarget, into: "sid") == nil)
    let existing = SessionDraft(text: "existing")
    current.save(existing, for: "sid", on: host)
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    current.flushNow()
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    #expect(current.draft("sid", on: host) == existing)
    #expect(current.draft(key, on: host) == first)
    current.remove("sid", on: host)
    current.flushNow()
    #expect(current.adoptFirstDraft(from: mainTarget, into: "sid") == first)
    let after = reopen()
    #expect(after.draft(key, on: host) == nil)
    #expect(after.draft("sid", on: host) == first)
    let file = try #require(
      inbox.draftFile(key: keyForFile, hostId: host, accountId: nil, destination: share.destination))
    #expect(try Data(contentsOf: file.entry.fileURLs[file.index]) == bytes)
    after.remove("sid", on: host)
    after.flushNow()
    #expect(reopen().adoptFirstDraft(from: mainTarget, into: "sid") == nil)
  }

  @Test func neverAdoptsUnconfirmedOrSentFirstMessagesWithInboxProgress() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root)
    let target = mainTarget
    let send = PendingSend(scope: target.botId, message: PendingSend.message(text: "sent"), options: "")
    let draft = SessionDraft(text: "sent", pending: send.awaitingReply)
    store.save(draft, for: target.draftKey, on: target.hostId)
    store.flushNow()
    let cold = DraftStore(folder: root)
    #expect(cold.adoptFirstDraft(from: target, into: "sid") == nil)
    #expect(cold.draft(target.draftKey, on: target.hostId)?.pending?.unsure == true)
    let other = PendingSend(scope: target.botId, message: send.message, options: "")
    cold.finishFirstSend(other, for: target)
    #expect(cold.draft(target.draftKey, on: target.hostId) == draft)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.adoptFirstDraft(from: target, into: "sid") == nil)
    #expect(cold.draft(target.draftKey, on: target.hostId) == nil)
    var edited = draft
    edited.text = "edited while awaiting a reply"
    cold.save(edited, for: target.draftKey, on: target.hostId)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.draft(target.draftKey, on: target.hostId)?.text == edited.text)
    #expect(cold.draft(target.draftKey, on: target.hostId)?.pending == nil)
    let newer = SessionDraft(text: "new draft")
    cold.save(newer, for: target.draftKey, on: target.hostId)
    cold.finishFirstSend(send, for: target)
    cold.flushNow()
    #expect(cold.draft(target.draftKey, on: target.hostId) == newer)
  }

  @Test(arguments: [false, true])
  func aModelPickInAnotherWindowDoesNotLoseTyping(pickFirst: Bool) throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder)
    let first = SessionDraft(text: "Sent", firstStart: .init(agentId: "codex", model: "original"))
    let send = PendingSend(scope: mainTarget.botId, message: first.message, options: "original")
    let base = first.sendingFirst(send).editingFirst(SessionDraft(text: "Draft"))
    try #require(store.saveFirstDraft(base, for: mainTarget, replacing: SessionDraft(text: "")))
    var picked = base
    picked.firstStart = .init(agentId: "codex", model: "new")
    var typed = base
    typed.text += " continued"
    typed.items = [.init(attachment: .init(id: "photo", type: "image", name: "photo.png"))]
    for edit in pickFirst ? [picked, typed] : [typed, picked] {
      try #require(store.saveFirstDraft(edit, for: mainTarget, replacing: base))
    }
    var stale = picked
    stale.text = "Different text"
    #expect(!store.saveFirstDraft(stale, for: mainTarget, replacing: picked))
    store.flushNow()
    let saved = DraftStore(folder: folder).draft(mainTarget.draftKey, on: mainTarget.hostId)
    typed.firstStart = picked.firstStart
    #expect(saved == typed)
    #expect(saved?.firstMessage == first)
  }

  @Test(arguments: [false, true])
  func firstSendSurvivesEditingAndClearingBeforeRestart(clear: Bool) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    func reopen() -> DraftStore { DraftStore(folder: folder) }
    let target = mainTarget
    let host = target.hostId
    let key = target.draftKey
    let a = sharedDraft("A")
    let b = sharedDraft("B")
    let send = PendingSend(scope: target.botId, message: a.message, options: "model")
    let store = reopen()
    let waiting = a.sendingFirst(send)
    #expect(store.saveFirstDraft(waiting, for: target, replacing: SessionDraft(text: "")))
    #expect(await store.flushFirstSend(send, for: target))
    #expect(store.saveFirstDraft(waiting.editingFirst(b), for: target, replacing: waiting))
    store.flushNow()
    if clear {
      let changed = try #require(store.draft(key, on: host))
      #expect(store.saveFirstDraft(changed.editingFirst(SessionDraft(text: "")), for: target, replacing: changed))
      store.flushNow()
    }

    let cold = reopen()
    let saved = try #require(cold.draft(key, on: host))
    #expect(saved.pending == send.awaitingReply)
    #expect(saved.firstMessage == a)
    #expect(saved.text == (clear ? "" : b.text))
    #expect(saved.items == (clear ? [] : b.items))
    #expect(cold.adoptFirstDraft(from: target, into: "sid") == nil)
    #expect(!cold.saveFirstDraft(b, for: target, replacing: saved))
    #expect(!cold.saveFirstDraft(SessionDraft(text: ""), for: target, replacing: saved))
    let wrong = PendingSend(scope: target.botId, message: send.message, options: send.options)
    #expect(cold.finishFirstSend(wrong, for: target) == nil)
    #expect(cold.finishFirstSend(wrong, for: target, rejected: true) == nil)
    for other in [otherHostMain, otherBotMain, chatBTarget] {
      #expect(cold.finishFirstSend(send, for: other) == nil)
    }
    #expect(cold.draft(key, on: host) == saved)
    #expect(cold.finishFirstSend(send, for: target) == (clear ? SessionDraft(text: "") : b))
    cold.flushNow()
    #expect(reopen().draft(key, on: host) == (clear ? nil : b))
    #expect(reopen().adoptFirstDraft(from: target, into: "sid") == (clear ? nil : b))
  }

  @Test func refusalRestoresOnlyTheMatchingMessageAheadOfLaterEdits() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder)
    let target = mainTarget
    let a = sharedDraft("A")
    let b = sharedDraft("B")
    let send = PendingSend(scope: target.botId, message: a.message, options: "")
    let waiting = a.sendingFirst(send)
    store.save(waiting.editingFirst(b), for: target.draftKey, on: target.hostId)
    let merged = try #require(store.finishFirstSend(send, for: target, rejected: true))
    #expect(merged.text == "A\nB")
    #expect(merged.items == a.items + b.items)
    #expect(merged.surfaces == a.surfaces + b.surfaces)
    #expect(Set(merged.appliedShares ?? []) == Set((a.appliedShares ?? []) + (b.appliedShares ?? [])))
    #expect(merged.pending == nil && merged.firstMessage == nil)
    #expect(store.finishFirstSend(send, for: target, rejected: true) == nil)
    #expect(store.finishFirstSend(send, for: target) == nil)
    store.flushNow()
    #expect(DraftStore(folder: folder).draft(target.draftKey, on: target.hostId) == merged)
  }

  @Test func anIdenticalFollowupIsNotTheAcknowledgedFirstMessage() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder)
    let target = mainTarget
    let a = SessionDraft(text: "same")
    let send = PendingSend(scope: target.botId, message: a.message, options: "")
    store.save(a.sendingFirst(send).editingFirst(a), for: target.draftKey, on: target.hostId)
    #expect(store.finishFirstSend(send, for: target) == a)
    store.flushNow()
    #expect(DraftStore(folder: folder).draft(target.draftKey, on: target.hostId) == a)
  }

  @Test func anEditDuringTheFirstWriteKeepsItsOwnReceipt() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let target = mainTarget
    let a = sharedDraft("A")
    let b = sharedDraft("B")
    let send = PendingSend(scope: target.botId, message: a.message, options: "")
    let waiting = a.sendingFirst(send)
    let (started, signal) = AsyncStream<Void>.makeStream()
    let resume = DispatchSemaphore(value: 0)
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        signal.yield(())
        resume.wait()
      }, schedule: { _, _ in })
    store.save(waiting, for: target.draftKey, on: target.hostId)
    let attempt = Task { await store.flushFirstSend(send, for: target) }
    for await _ in started { break }
    let edited = waiting.editingFirst(b)
    #expect(store.saveFirstDraft(edited, for: target, replacing: waiting))
    resume.signal()
    resume.signal()
    #expect(await attempt.value)
    #expect(!store.saveFirstDraft(waiting, for: target, replacing: waiting))
    #expect(!(await store.flushFirstDraft(waiting, for: target)))
    #expect(DraftStore(folder: folder).draft(target.draftKey, on: target.hostId) == edited)
  }

  @Test func legacyPendingSurvivesANewEditAndAnExplicitSecondSend() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder)
    let target = mainTarget
    let a = sharedDraft("A")
    let b = sharedDraft("B")
    let first = PendingSend(scope: target.botId, message: a.message, options: "")
    let second = PendingSend(scope: target.botId, message: b.message, options: "")
    var legacy = a
    legacy.pending = first.awaitingReply
    store.save(legacy, for: target.draftKey, on: target.hostId)
    store.flushNow()
    let cold = DraftStore(folder: folder)
    let loaded = try #require(cold.draft(target.draftKey, on: target.hostId))
    let next = loaded.editingFirst(b).sendingFirst(second)
    #expect(cold.saveFirstDraft(next, for: target, replacing: loaded))
    #expect(cold.finishFirstSend(first, for: target) == nil)
    let remaining = try #require(cold.finishFirstSend(second, for: target))
    #expect(remaining.pending == first.awaitingReply)
    #expect(remaining.firstMessage == a)
    #expect(cold.finishFirstSend(first, for: target)?.isEmpty == true)
    cold.flushNow()
  }

  private func sharedDraft(_ id: String) -> SessionDraft {
    let share = UUID()
    let item = SessionDraft.Item(
      attachment: YuyuKit.Attachment(id: id, type: "file", name: id), mention: "@\(id)",
      shareKey: PendingShare.shareKey(shareId: share, fileIndex: 0),
      shareDestination: .bot(hostId: mainTarget.hostId, botId: mainTarget.botId))
    let surface = SessionDraft.Surface(token: "@page:\(id)", ref: .page(tabId: id, name: id))
    return SessionDraft(text: id, items: [item], surfaces: [surface], appliedShares: [share])
  }

  @Test func inFlightDraftStaysVisibleButCannotMove() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let (started, signal) = AsyncStream<Void>.makeStream()
    let resume = DispatchSemaphore(value: 0)
    let store = DraftStore(
      folder: root,
      beforeWrite: { _ in
        signal.yield(())
        resume.wait()
      }, schedule: nil)
    let draft = SessionDraft(text: "saving")
    store.save(draft, for: mainTarget.draftKey, on: mainTarget.hostId, immediate: true)
    for await _ in started { break }
    #expect(store.draft(mainTarget.draftKey, on: mainTarget.hostId) == draft)
    #expect(store.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    resume.signal()
    store.waitForQueue()
    #expect(store.adoptFirstDraft(from: mainTarget, into: "sid") == draft)
  }

  @Test func undoRequiresAStableDraftAndANewSlot() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = DraftStore(folder: root, beforeWrite: nil, schedule: { _, _ in })
    let host = mainTarget.hostId
    let key = mainTarget.draftKey
    let undo = "\(key)/undo/reserved"
    let original = SessionDraft(text: "original", appliedShares: [UUID()])
    let replacement = SessionDraft(text: "new chat")
    store.save(original, for: key, on: host)
    #expect(!store.moveDraft(from: key, to: undo, on: host, matching: original))
    store.flushNow()
    #expect(!store.moveDraft(from: key, to: undo, on: host, matching: replacement))
    #expect(store.moveDraft(from: key, to: undo, on: host, matching: original))
    store.save(replacement, for: key, on: host)
    store.flushNow()
    #expect(!store.moveDraft(from: undo, to: key, on: host, matching: original))
    #expect(store.moveDraft(from: undo, to: chatBTarget.draftKey, on: host, matching: original))
    let cold = DraftStore(folder: root)
    #expect(cold.draft(chatBTarget.draftKey, on: host) == original)
    #expect(cold.draft(key, on: host) == replacement)
    #expect(cold.canReceiveDraft(undo, on: host))
    let held = SessionDraft(text: "", held: [.init(text: "offline")])
    store.save(held, for: key, on: host)
    store.flushNow()
    #expect(store.adoptFirstDraft(from: mainTarget, into: "sid") == nil)
    #expect(store.draft(key, on: host) == held)
  }

  private let mainTarget = BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: "main")
  private let chatBTarget = BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: "chat-b")
  private let chatCTarget = BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: "chat-c")
  private let otherBotMain = BotFirstMessageTarget(hostId: "host-1", botId: "bot-2", chatId: "main")
  private let otherHostMain = BotFirstMessageTarget(hostId: "host-2", botId: "bot-1", chatId: "main")

  /// Async harness mirroring `BotChatView`'s `sendFirstMessage` / `switchToChat` / `startNewChat`
  /// MainActor task lifecycle with controllable suspended continuations for deterministic race tests.
  @MainActor
  private final class AsyncBotChatHarness {
    private(set) var state: BotFirstMessageState
    var draft = ""
    var bot: BotView?
    var start: BotChatStart?
    var agentOptions: [AgentOptions] = []
    var version: String?
    var pending: PendingSend?
    var attachments: [String] = []
    var attachmentToken = UUID()
    var putBackRecords: [[String]] = []
    var removedOrphanRecords: [[String]] = []
    var actionErrors: [String] = []

    private var sendContinuations: [Int: CheckedContinuation<String, any Error>] = [:]
    private var nextSendCallId = 0
    private var newChatContinuations: [Int: CheckedContinuation<String, any Error>] = [:]
    private var nextNewChatCallId = 0
    private var sendTasks: [Int: Task<Void, Never>] = [:]
    private var newChatTasks: [Int: Task<Void, Never>] = [:]

    init(initialTarget: BotFirstMessageTarget) {
      self.state = BotFirstMessageState(target: initialTarget)
    }

    var currentTarget: BotFirstMessageTarget { state.currentTarget }
    var isSending: Bool { state.isSending(for: currentTarget) }
    var sendError: String? { state.sendError(for: currentTarget) }
    var resolvedEmptySessionId: String? {
      state.resolvedSessionId(chatSessionId: nil, isDefaultChat: false, mainSessionId: nil, for: currentTarget)
    }

    func switchTo(_ next: BotFirstMessageTarget) {
      state.switchTarget(to: next)
      draft = ""
      attachmentToken = UUID()
    }

    @discardableResult
    func sendFirst(
      text: String,
      includeAttachments: Bool = true,
      attachmentRecords: [String] = []
    ) -> Int? {
      let target = currentTarget
      let snapshot = bot ?? BotView(id: target.botId, name: "Dev", handle: "dev")
      let message = PendingSend.message(text: text, attachments: attachmentRecords)
      guard !state.isSending(for: target),
        let (token, _) = state.beginFirstMessage(
          for: target, bot: snapshot, start: start, hostVersion: version,
          agentOptions: agentOptions, modeOptionId: "mode",
          message: message, after: pending, modeError: "Choose another permission mode")
      else { return nil }
      if includeAttachments { attachments.removeAll() }
      let previousDraft = draft
      if includeAttachments {
        draft = ""
      }
      let capturedAttachmentToken = attachmentToken
      let shouldTakeAttachments = includeAttachments && !attachmentRecords.isEmpty
      nextSendCallId += 1
      let callId = nextSendCallId
      let task = Task { @MainActor in
        do {
          let sessionId = try await withCheckedThrowingContinuation { continuation in
            self.sendContinuations[callId] = continuation
          }
          self.state.completeSend(token, sessionId: sessionId)
        } catch {
          let message = error.localizedDescription
          if self.state.failSend(token, message: message) {
            if includeAttachments && self.draft.isEmpty {
              self.draft = previousDraft
            }
            if shouldTakeAttachments {
              if capturedAttachmentToken == self.attachmentToken {
                self.putBackRecords.append(attachmentRecords)
              } else {
                self.removedOrphanRecords.append(attachmentRecords)
              }
            }
          } else if !attachmentRecords.isEmpty {
            self.removedOrphanRecords.append(attachmentRecords)
          }
        }
      }
      sendTasks[callId] = task
      return callId
    }

    @discardableResult
    func startNewChat() -> Int? {
      let target = BotNewChatTarget(hostId: currentTarget.hostId, botId: currentTarget.botId)
      guard let token = state.beginNewChat(for: target) else { return nil }
      nextNewChatCallId += 1
      let callId = nextNewChatCallId
      let task = Task { @MainActor in
        do {
          let newChatId = try await withCheckedThrowingContinuation { continuation in
            self.newChatContinuations[callId] = continuation
          }
          guard self.state.completeNewChat(token) else { return }
          self.switchTo(
            BotFirstMessageTarget(hostId: target.hostId, botId: target.botId, chatId: newChatId)
          )
        } catch {
          guard self.state.failNewChat(token) else { return }
          self.actionErrors.append(error.localizedDescription)
        }
      }
      newChatTasks[callId] = task
      return callId
    }

    func waitUntilSendSuspended(_ callId: Int) async {
      while sendContinuations[callId] == nil {
        await Task.yield()
      }
    }

    func waitUntilNewChatSuspended(_ callId: Int) async {
      while newChatContinuations[callId] == nil {
        await Task.yield()
      }
    }

    func finishSend(_ callId: Int, with result: Result<String, any Error>) async {
      await waitUntilSendSuspended(callId)
      let continuation = sendContinuations.removeValue(forKey: callId)!
      let task = sendTasks.removeValue(forKey: callId)
      continuation.resume(with: result)
      await task?.value
    }

    func finishNewChat(_ callId: Int, with result: Result<String, any Error>) async {
      await waitUntilNewChatSuspended(callId)
      let continuation = newChatContinuations.removeValue(forKey: callId)!
      let task = newChatTasks.removeValue(forKey: callId)
      continuation.resume(with: result)
      await task?.value
    }

    func drain() async {
      let remaining = Array(sendTasks.values) + Array(newChatTasks.values)
      sendTasks.removeAll()
      newChatTasks.removeAll()
      for task in remaining {
        await task.value
      }
    }
  }

  private struct TestFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  private func modeOptions(_ agent: String, _ values: [String], id: String = "mode") -> AgentOptions {
    let option = ConfigOption(
      id: id, name: "Mode", description: nil, category: .mode, type: "select", value: .string(values.first ?? ""),
      choices: values.map { ConfigOption.Choice(value: $0, name: $0) }, idleOnly: nil)
    return AgentOptions(agentId: agent, config: [option], remembered: [:], observedAt: 1)
  }

  @Test func restoredFirstStartRequiresTheCurrentModeAndCanRetryTheSameRequest() throws {
    let json: JSONValue = [
      "text": "Review", "items": [], "surfaces": [],
      "firstStart": [
        "agentId": "codex", "model": "custom", "effort": "high", "mode": "workspace-write", "modeOptionId": "access",
      ],
    ]
    let draft = try json.decode(as: SessionDraft.self)
    var state = BotFirstMessageState(target: mainTarget)
    let bot = BotView(id: mainTarget.botId, name: "Dev", handle: "dev", agentId: "codex")
    func send(_ editor: SessionDraft, modes: [String], after pending: PendingSend? = nil) -> PendingSend? {
      state.beginFirstMessage(
        for: mainTarget, bot: bot, start: editor.firstStart?.chatStart, hostVersion: "0.2.19",
        agentOptions: [modeOptions("codex", modes, id: "access")], modeOptionId: editor.firstStart?.modeOptionId,
        message: editor.message, after: pending, modeError: "Choose another permission mode")?.1
    }
    #expect(send(draft, modes: ["read-only"]) == nil)
    #expect(state.sendError(for: mainTarget) == "Choose another permission mode")
    let sent = try #require(send(draft, modes: ["workspace-write"]))
    let expected = BotChatStart(agentId: "codex", model: "custom", effort: "high", mode: "workspace-write")
    #expect(sent.options == PendingSend.fingerprint(expected))
    let saved = try JSONValue(encoding: draft.sendingFirst(sent)).decode(as: SessionDraft.self)
    state.switchTarget(to: mainTarget)
    let original = try #require(saved.firstMessage)
    #expect(send(original, modes: ["workspace-write"], after: saved.pending)?.requestId == sent.requestId)
  }

  @Test @MainActor func firstSendRequiresTheSelectedAgentsCurrentModeChoice() async throws {
    let harness = AsyncBotChatHarness(initialTarget: mainTarget)
    harness.bot = BotView(id: mainTarget.botId, name: "Dev", handle: "dev", agentId: "claude-code", chatLevel: .read)
    let pick = BotChatStart(agentId: "codex", model: "m", effort: "high", mode: "danger-full-access-ask")
    let codex = modeOptions("codex", ["read-only", "danger-full-access-ask"])
    var removed = codex
    removed.config = []
    let other = modeOptions("claude-code", ["danger-full-access-ask"])
    harness.draft = "Review"
    harness.attachments = ["file"]
    harness.start = pick
    harness.agentOptions = [codex, other]
    for options in [
      [modeOptions("codex", ["read-only"]), other], [removed, other], [other],
      [modeOptions("codex", ["danger-full-access-ask"], id: "other")],
    ] {
      harness.agentOptions = options
      #expect(harness.sendFirst(text: harness.draft, attachmentRecords: harness.attachments) == nil)
      #expect(harness.sendError == "Choose another permission mode")
      #expect(harness.draft == "Review" && harness.attachments == ["file"])
      #expect(harness.start == pick)
    }
    harness.agentOptions = [other, codex]
    let sent = try #require(harness.sendFirst(text: harness.draft, attachmentRecords: harness.attachments))
    #expect(sent == 1)
    await harness.finishSend(sent, with: .success("s"))
  }

  @Test @MainActor func firstSendRechecksDroidBeforeTakingTheDraft() async throws {
    let key = "plugin:tg:bot"
    let group = BotChat(id: chatBTarget.chatId, kind: .channel, channel: BotChatChannel(channelKey: key, chatId: "g"))
    let bot = BotView(
      id: chatBTarget.botId, name: "Dev", handle: "dev", channels: [key: .init(enabled: true, maxLevel: .read)],
      chats: [group])
    let harness = AsyncBotChatHarness(initialTarget: chatBTarget)
    harness.bot = bot
    harness.agentOptions = [modeOptions("droid", ["spec"]), modeOptions("codex", ["read-only"])]
    harness.draft = "Review the spec"
    harness.attachments = ["file"]
    let spec = BotChatStart(agentId: "droid", model: "m", effort: "high", mode: "spec")
    #expect(BotPermissionMode.isAllowed(agentId: "droid", mode: "spec", ceiling: bot.chatCeiling(for: group)))
    harness.start = spec
    harness.version = "0.2.18"
    #expect(harness.sendFirst(text: harness.draft, attachmentRecords: harness.attachments) == nil)
    #expect(harness.sendError == "Choose another permission mode")
    #expect(!harness.isSending)
    #expect(harness.draft == "Review the spec")
    #expect(harness.attachments == ["file"])
    #expect(harness.start == spec)
    harness.start = BotChatStart(agentId: "codex", mode: "read-only")
    let sent = try #require(harness.sendFirst(text: harness.draft, attachmentRecords: harness.attachments))
    #expect(sent == 1)
    #expect(harness.sendError == nil)
    #expect(harness.sendFirst(text: "again") == nil)
    await harness.finishSend(sent, with: .success("s"))
  }

  @Test func firstSendUsesTheEffectiveLevelOnlyForOutsideGroups() {
    let key = "plugin:tg:bot"
    let group = BotChat(
      id: chatBTarget.chatId, kind: .channel, level: .read, channel: BotChatChannel(channelKey: key, chatId: "g"))
    var direct = group
    direct.channel?.direct = true
    var open = group
    open.level = .full
    let personal = BotChat(id: chatBTarget.chatId, kind: .user, level: .read)
    for chat in [group, direct, personal, open] {
      let bot = BotView(
        id: chatBTarget.botId, name: "Dev", handle: "dev", channels: [key: .init(enabled: true, maxLevel: .full)],
        chats: [chat], chatLevel: .read)
      #expect(bot.chatCeiling(for: chat) == .full)
      var state = BotFirstMessageState(target: chatBTarget)
      let sent = state.beginFirstMessage(
        for: chatBTarget, bot: bot, start: BotChatStart(agentId: "codex", mode: "workspace-write"), hostVersion: nil,
        agentOptions: [modeOptions("codex", ["workspace-write"])], modeOptionId: "mode",
        message: "Review", after: nil, modeError: "Choose again")
      #expect((sent == nil) == (chat == group))
      #expect(state.sendError(for: chatBTarget) == (chat == group ? "Choose again" : nil))
    }
  }

  @Test func firstSendUsesLiveCeilingAndKeepsUnansweredRequestIdentity() throws {
    let key = "plugin:tg:bot"
    let group = BotChat(id: chatBTarget.chatId, kind: .channel, channel: BotChatChannel(channelKey: key, chatId: "g"))
    var bot = BotView(
      id: chatBTarget.botId, name: "Dev", handle: "dev", channels: [key: .init(enabled: true, maxLevel: .read)],
      chats: [group, BotChat(id: mainTarget.chatId, kind: .main)])
    let spec = BotChatStart(agentId: "droid", mode: "spec")
    let message = PendingSend.message(text: "Saved", attachments: ["file"])
    func attempt(_ target: BotFirstMessageTarget, _ mode: BotChatStart?, _ version: String, after: PendingSend? = nil)
      -> PendingSend? {
      var state = BotFirstMessageState(target: target)
      return state.beginFirstMessage(
        for: target, bot: bot, start: mode, hostVersion: version,
        agentOptions: [modeOptions("droid", ["spec", "normal", "auto-high"])], modeOptionId: "mode",
        message: message, after: after, modeError: "Choose again")?.1
    }
    #expect(attempt(chatBTarget, nil, "0.2.18") != nil)
    #expect(attempt(mainTarget, spec, "0.2.18") != nil)
    let sent = try #require(attempt(chatBTarget, spec, "0.2.19"))
    let pending = sent.awaitingReply
    #expect(attempt(chatBTarget, spec, "0.2.19", after: pending)?.requestId == sent.requestId)
    #expect(attempt(chatBTarget, .init(agentId: "droid", mode: "normal"), "0.2.19", after: pending) == nil)
    bot.channels?[key]?.maxLevel = .full
    let high = BotChatStart(agentId: "droid", mode: "auto-high")
    #expect(attempt(chatBTarget, high, "0.2.19") != nil)
    bot.channels?[key]?.access = ["owner": "ask"]
    #expect(attempt(chatBTarget, high, "0.2.19") == nil)
  }

  private func timedOutFirst(_ draft: SessionDraft) throws -> PendingSend {
    let old: BotChatStart? = BotChatStart(agentId: "codex", mode: "agent-full-access")
    let sent = PendingSend(scope: mainTarget.botId, message: draft.message, options: PendingSend.fingerprint(old))
    return try #require(sent.failed(with: HostRequestError(code: "timeout", message: "")))
  }

  @MainActor private func retryFirst(
    _ pending: PendingSend, draft: SessionDraft, channel: CallRecorder, taps: Int = 1,
    confirm: Bool = true
  ) async throws -> (prompts: Int, sends: [PendingSend], remaining: SessionDraft?) {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder)
    let target = mainTarget
    let waiting = draft.sendingFirst(pending)
    try #require(store.saveFirstDraft(waiting, for: target, replacing: SessionDraft(text: "")))
    let bot = BotView(id: target.botId, name: "Dev", handle: "dev", chats: [BotChat(id: "main", kind: .main)])
    let start: BotChatStart? = BotChatStart(agentId: "codex", mode: "read-only")
    var state = BotFirstMessageState(target: target)
    var prompts = 0
    var sends: [PendingSend] = []
    for _ in 0..<taps {
      guard
        let check = state.beginRetry(for: target, pending: pending, message: draft.message, start: start, connection: 1)
      else { continue }
      #expect(
        state.beginRetry(for: target, pending: pending, message: draft.message, start: start, connection: 1) == nil)
      let decision = await check.check(with: HostClient(channel: channel), expired: false)
      switch decision {
      case .arrived:
        state.cancelRetry(check)
        store.finishFirstSend(pending, for: target)
        continue
      case .processing, .unavailable:
        state.cancelRetry(check)
        continue
      case .confirm:
        prompts += 1
        guard confirm else {
          state.cancelRetry(check)
          continue
        }
      case .reuse: break
      }
      guard
        let (_, made) = state.beginFirstMessage(
          for: target, bot: bot, start: start, hostVersion: "0.2.20",
          agentOptions: [modeOptions("codex", ["read-only"])], modeOptionId: "mode", message: draft.message,
          after: pending, modeError: "Choose again", items: draft.items, checked: check, confirmed: decision == .confirm
        )
      else { continue }
      let saved = try #require(store.retryFirstSend(made, message: draft, for: target, replacing: pending, in: waiting))
      #expect(store.finishFirstSend(pending, for: target) == nil)
      #expect(saved.firstMessage == draft)
      sends.append(made)
    }
    if let made = sends.first { store.finishFirstSend(made, for: target) }
    store.flushNow()
    return (prompts, sends, store.draft(target.draftKey, on: target.hostId))
  }

  @Test @MainActor func timedOutFirstMissingRequiresConfirmationAndKeepsAttachments() async throws {
    let draft = sharedDraft("file")
    let pending = try timedOutFirst(draft)
    let channel = CallRecorder(["sessions.checkSend": ["sent": false]])
    let cancelled = try await retryFirst(pending, draft: draft, channel: channel, confirm: false)
    #expect(cancelled.prompts == 1 && cancelled.sends.isEmpty)
    #expect(cancelled.remaining?.pending == pending && cancelled.remaining?.firstMessage == draft)
    let result = try await retryFirst(pending, draft: draft, channel: channel)
    #expect(channel.requests.count == 2)
    #expect(channel.requests.allSatisfy { $0.params["requestId"]?.stringValue == pending.requestId })
    #expect(result.prompts == 1 && result.sends.count == 1)
    #expect(result.sends.first?.requestId != pending.requestId && result.sends.first?.message == draft.message)
    #expect(result.remaining == nil)
  }

  @Test @MainActor func timedOutFirstLateSuccessClearsWithoutResending() async throws {
    let draft = sharedDraft("file")
    let pending = try timedOutFirst(draft)
    let processing = CallRecorder(["sessions.checkSend": ["sent": false, "pending": true]])
    let waiting = try await retryFirst(pending, draft: draft, channel: processing)
    #expect(waiting.prompts == 0 && waiting.sends.isEmpty && waiting.remaining?.pending == pending)
    let arrived = CallRecorder(["sessions.checkSend": ["sent": true]])
    let result = try await retryFirst(pending, draft: draft, channel: arrived)
    #expect(arrived.last?.params["requestId"]?.stringValue == pending.requestId)
    #expect(result.prompts == 0 && result.sends.isEmpty && result.remaining == nil)
  }

  @Test @MainActor func timedOutFirstRepeatedTapsSendOnce() async throws {
    let draft = sharedDraft("file")
    let pending = try timedOutFirst(draft)
    let channel = CallRecorder(["sessions.checkSend": ["sent": false]])
    let result = try await retryFirst(pending, draft: draft, channel: channel, taps: 3)
    #expect(channel.requests.count == 1)
    #expect(result.prompts == 1 && result.sends.count == 1)
    #expect(result.remaining == nil)
  }

  @Test func timedOutFirstExpiredOrOldHostAsksButProcessingStillWaits() async throws {
    let draft = sharedDraft("file")
    let pending = try timedOutFirst(draft)
    let start = BotChatStart(agentId: "codex", mode: "agent-full-access")
    var state = BotFirstMessageState(target: mainTarget)
    let started = state.beginRetry(
      for: mainTarget, pending: pending, message: draft.message, start: start, connection: 1)
    let check = try #require(started)
    let missing = HostClient(channel: CallRecorder(["sessions.checkSend": ["sent": false]]))
    #expect(await check.check(with: missing, expired: false) == .reuse)
    #expect(await check.check(with: missing, expired: true) == .confirm)
    let old = CallRecorder(errors: ["sessions.checkSend": HostRequestError(code: "unknown_method", message: "")])
    #expect(await check.check(with: HostClient(channel: old), expired: false) == .confirm)
    let incomplete = CallRecorder(["sessions.checkSend": [:]])
    #expect(await check.check(with: HostClient(channel: incomplete), expired: false) == .confirm)
    let busy = CallRecorder(["sessions.checkSend": ["sent": false, "pending": true]])
    #expect(await check.check(with: HostClient(channel: busy), expired: true) == .processing)
    state.switchTarget(to: chatBTarget)
    #expect(state.retry == nil)
  }

  @Test func currentFirstSendSucceedsAndTokenIsSingleUse() {
    var state = BotFirstMessageState(target: mainTarget)
    let token = state.beginSend(for: mainTarget)
    #expect(token != nil)
    #expect(state.isSending(for: mainTarget))
    #expect(state.activeSessionId(for: mainTarget) == nil)

    // Duplicate send on the same chat while in flight is rejected without mutating the token.
    let duplicate = state.beginSend(for: mainTarget)
    #expect(duplicate == nil)
    #expect(state.inFlightSend == token)

    let completed = state.completeSend(token!, sessionId: "sess-main")
    #expect(completed)
    #expect(!state.isSending(for: mainTarget))
    #expect(state.activeSessionId(for: mainTarget) == "sess-main")
    #expect(
      state.resolvedSessionId(chatSessionId: nil, isDefaultChat: true, mainSessionId: nil, for: mainTarget)
        == "sess-main"
    )
    #expect(state.sendError(for: mainTarget) == nil)

    // Replaying the same token is a no-op.
    let replaySuccess = state.completeSend(token!, sessionId: "sess-other")
    let replayFailure = state.failSend(token!, message: "Late error")
    #expect(!replaySuccess)
    #expect(!replayFailure)
    #expect(state.activeSessionId(for: mainTarget) == "sess-main")
    #expect(state.sendError(for: mainTarget) == nil)
  }

  @Test func completeSendIgnoresEmptySessionIdFallback() {
    var state = BotFirstMessageState(target: mainTarget)
    let token = state.beginSend(for: mainTarget)!
    let completed = state.completeSend(token, sessionId: "")
    #expect(completed)
    #expect(!state.isSending(for: mainTarget))
    #expect(state.activeSessionId(for: mainTarget) == nil)
  }

  @Test func currentFirstSendFailureRecordsErrorAndNextSendClearsIt() {
    var state = BotFirstMessageState(target: mainTarget)
    let first = state.beginSend(for: mainTarget)!
    let failed = state.failSend(first, message: "Offline")
    #expect(failed)
    #expect(!state.isSending(for: mainTarget))
    #expect(state.sendError(for: mainTarget) == "Offline")
    #expect(state.activeSessionId(for: mainTarget) == nil)

    // Suppressed failure (nil message) clears sending state without recording an error banner.
    let silent = state.beginSend(for: mainTarget)!
    let silentFailed = state.failSend(silent, message: nil)
    #expect(silentFailed)
    #expect(!state.isSending(for: mainTarget))
    #expect(state.sendError(for: mainTarget) == nil)

    let retry = state.beginSend(for: mainTarget)!
    #expect(retry.generation > silent.generation)
    #expect(state.isSending(for: mainTarget))
    #expect(state.sendError(for: mainTarget) == nil)
    let retryCompleted = state.completeSend(retry, sessionId: "sess-retry")
    #expect(retryCompleted)
    #expect(state.activeSessionId(for: mainTarget) == "sess-retry")
  }

  @Test func staleSuccessAfterSwitchingToAnotherEmptyChatDoesNotPolluteNewChat() {
    var state = BotFirstMessageState(target: mainTarget)
    let tokenA = state.beginSend(for: mainTarget)!
    #expect(state.isSending(for: mainTarget))

    // User switches to empty chat B while chat A's send is still in flight.
    state.switchTarget(to: chatBTarget)
    #expect(!state.isSending(for: chatBTarget))
    #expect(state.activeSessionId(for: chatBTarget) == nil)

    // Chat A's send returns late with a newly created session ID.
    let staleApplied = state.completeSend(tokenA, sessionId: "sess-a")
    #expect(!staleApplied)
    #expect(state.activeSessionId(for: chatBTarget) == nil)
    #expect(
      state.resolvedSessionId(chatSessionId: nil, isDefaultChat: false, mainSessionId: nil, for: chatBTarget) == nil
    )
    #expect(!state.isSending(for: chatBTarget))
    #expect(state.sendError(for: chatBTarget) == nil)
  }

  @Test func staleFailureAfterSwitchingToAnotherEmptyChatDoesNotPolluteNewChat() {
    var state = BotFirstMessageState(target: mainTarget)
    let tokenA = state.beginSend(for: mainTarget)!

    state.switchTarget(to: chatBTarget)
    let staleFailed = state.failSend(tokenA, message: "Request timed out")
    #expect(!staleFailed)
    #expect(state.sendError(for: chatBTarget) == nil)
    #expect(state.activeSessionId(for: chatBTarget) == nil)
    #expect(!state.isSending(for: chatBTarget))
  }

  @Test func switchingAwayAndBackInvalidatesEarlierRequestEvenForSameChatId() {
    var state = BotFirstMessageState(target: chatBTarget)
    let firstToken = state.beginSend(for: chatBTarget)!

    // Switch away to chat C and immediately switch back to chat B.
    state.switchTarget(to: chatCTarget)
    state.switchTarget(to: chatBTarget)
    #expect(!state.isSending(for: chatBTarget))

    // Stale failure from before leaving chat B must not inject an old error or restore the old draft.
    let staleFailure = state.failSend(firstToken, message: "Stale error")
    #expect(!staleFailure)
    #expect(state.sendError(for: chatBTarget) == nil)

    // Stale success from before leaving chat B must not populate activeSessionId either.
    let staleSuccess = state.completeSend(firstToken, sessionId: "sess-stale")
    #expect(!staleSuccess)
    #expect(state.activeSessionId(for: chatBTarget) == nil)
  }

  @Test func switchAwayBackAndResendRejectsStaleRequestInBothArrivalOrders() {
    // Order 1: stale request R1 finishes BEFORE newer request R2 on the same chat.
    do {
      var state = BotFirstMessageState(target: chatBTarget)
      let r1 = state.beginSend(for: chatBTarget)!
      state.switchTarget(to: chatCTarget)
      state.switchTarget(to: chatBTarget)
      let r2 = state.beginSend(for: chatBTarget)!
      #expect(r2.generation > r1.generation)

      // R1 fails early -> must not clear R2's sending state or write R1's error.
      let r1Failed = state.failSend(r1, message: "Old timeout")
      #expect(!r1Failed)
      #expect(state.isSending(for: chatBTarget))
      #expect(state.sendError(for: chatBTarget) == nil)

      // R1 succeeding early must also be rejected while R2 is still active.
      let r1Completed = state.completeSend(r1, sessionId: "sess-r1")
      #expect(!r1Completed)
      #expect(state.isSending(for: chatBTarget))
      #expect(state.activeSessionId(for: chatBTarget) == nil)

      // R2 succeeds and binds cleanly.
      let r2Completed = state.completeSend(r2, sessionId: "sess-r2")
      #expect(r2Completed)
      #expect(!state.isSending(for: chatBTarget))
      #expect(state.activeSessionId(for: chatBTarget) == "sess-r2")
    }

    // Order 2: newer request R2 finishes BEFORE stale request R1 arrives.
    do {
      var state = BotFirstMessageState(target: chatBTarget)
      let r1 = state.beginSend(for: chatBTarget)!
      state.switchTarget(to: chatCTarget)
      state.switchTarget(to: chatBTarget)
      let r2 = state.beginSend(for: chatBTarget)!

      let r2Completed = state.completeSend(r2, sessionId: "sess-r2")
      #expect(r2Completed)
      #expect(state.activeSessionId(for: chatBTarget) == "sess-r2")

      // Late R1 failure or success must not clobber R2's session or error state.
      let r1Failed = state.failSend(r1, message: "Late R1 failure")
      let r1Completed = state.completeSend(r1, sessionId: "sess-r1")
      #expect(!r1Failed)
      #expect(!r1Completed)
      #expect(state.activeSessionId(for: chatBTarget) == "sess-r2")
      #expect(state.sendError(for: chatBTarget) == nil)
    }
  }

  @Test func concurrentSendsAcrossTwoEmptyChatsRemainIsolated() {
    var state = BotFirstMessageState(target: mainTarget)
    let sendA = state.beginSend(for: mainTarget)!

    state.switchTarget(to: chatBTarget)
    let sendB = state.beginSend(for: chatBTarget)!
    #expect(state.isSending(for: chatBTarget))

    // Chat A's request returns first (success or error) and must not disturb Chat B's in-flight send.
    let aCompleted = state.completeSend(sendA, sessionId: "sess-a")
    let aFailed = state.failSend(sendA, message: "Err A")
    #expect(!aCompleted)
    #expect(!aFailed)
    #expect(state.isSending(for: chatBTarget))
    #expect(state.activeSessionId(for: chatBTarget) == nil)
    #expect(state.sendError(for: chatBTarget) == nil)

    // Chat B's request finishes and applies exclusively to Chat B.
    let bCompleted = state.completeSend(sendB, sessionId: "sess-b")
    #expect(bCompleted)
    #expect(!state.isSending(for: chatBTarget))
    #expect(state.activeSessionId(for: chatBTarget) == "sess-b")
  }

  @Test func switchingBotOrHostInvalidatesInFlightSendEvenWithSameChatId() {
    // Same chatId ("main") on another Bot.
    var botSwitch = BotFirstMessageState(target: mainTarget)
    let botToken = botSwitch.beginSend(for: mainTarget)!
    botSwitch.switchTarget(to: otherBotMain)
    let botCompleted = botSwitch.completeSend(botToken, sessionId: "sess-bot-1")
    let botFailed = botSwitch.failSend(botToken, message: "Bot 1 error")
    #expect(!botCompleted)
    #expect(!botFailed)
    #expect(botSwitch.activeSessionId(for: otherBotMain) == nil)
    #expect(botSwitch.sendError(for: otherBotMain) == nil)

    // Same botId and chatId ("main") on another Host.
    var hostSwitch = BotFirstMessageState(target: mainTarget)
    let hostToken = hostSwitch.beginSend(for: mainTarget)!
    hostSwitch.switchTarget(to: otherHostMain)
    let hostCompleted = hostSwitch.completeSend(hostToken, sessionId: "sess-host-1")
    let hostFailed = hostSwitch.failSend(hostToken, message: "Host 1 error")
    #expect(!hostCompleted)
    #expect(!hostFailed)
    #expect(hostSwitch.activeSessionId(for: otherHostMain) == nil)
    #expect(hostSwitch.sendError(for: otherHostMain) == nil)
  }

  @Test func targetScopedReadersNeverLeakAcrossTargetsBeforeOnChangeRuns() {
    var state = BotFirstMessageState(target: mainTarget)
    let token = state.beginSend(for: mainTarget)!
    // Before switchTarget runs (e.g., SwiftUI body pass right after botId/hostId/chatId changes),
    // readers for another target must already return false / nil.
    #expect(state.isSending(for: mainTarget))
    #expect(!state.isSending(for: chatBTarget))
    #expect(!state.isSending(for: otherBotMain))
    #expect(!state.isSending(for: otherHostMain))

    let completed = state.completeSend(token, sessionId: "sess-main")
    #expect(completed)
    #expect(state.activeSessionId(for: mainTarget) == "sess-main")
    #expect(state.activeSessionId(for: chatBTarget) == nil)
    #expect(state.activeSessionId(for: otherBotMain) == nil)
    #expect(state.activeSessionId(for: otherHostMain) == nil)
    #expect(
      state.resolvedSessionId(chatSessionId: nil, isDefaultChat: false, mainSessionId: nil, for: chatBTarget) == nil
    )

    // Same isolation holds for sendError.
    let retry = state.beginSend(for: mainTarget)!
    let failed = state.failSend(retry, message: "Main failed")
    #expect(failed)
    #expect(state.sendError(for: mainTarget) == "Main failed")
    #expect(state.sendError(for: chatBTarget) == nil)
    #expect(state.sendError(for: otherBotMain) == nil)
    #expect(state.sendError(for: otherHostMain) == nil)
  }

  @Test func syncTargetIsNoOpForSameTargetAndInvalidatesOnPassiveFallback() {
    var state = BotFirstMessageState(target: chatBTarget)
    let sendToken = state.beginSend(for: chatBTarget)!
    let newChatToken = state.beginNewChat(for: BotNewChatTarget(hostId: "host-1", botId: "bot-1"))!

    // No-op when resolved target did not change.
    state.syncTarget(to: chatBTarget)
    #expect(state.inFlightSend == sendToken)
    #expect(state.inFlightNewChat == newChatToken)

    // Passive chat fallback on the same Bot invalidates the chat-specific send but keeps same-Bot newChat.
    state.syncTarget(to: mainTarget)
    let staleSend = state.completeSend(sendToken, sessionId: "sess-b")
    #expect(!staleSend)
    #expect(state.inFlightNewChat == newChatToken)

    // Passive Bot/Host change invalidates newChat too.
    state.syncTarget(to: otherBotMain)
    let staleNewChat = state.completeNewChat(newChatToken)
    #expect(!staleNewChat)
  }

  @Test func newChatReusingSameEmptyChatIdStillInvalidatesInFlightSend() {
    // Host `bots.newChat` may reuse an existing empty chat ID if no session was created yet.
    var state = BotFirstMessageState(target: chatBTarget)
    let staleSend = state.beginSend(for: chatBTarget)!
    let newChat = state.beginNewChat(for: BotNewChatTarget(hostId: "host-1", botId: "bot-1"))!

    let completedNewChat = state.completeNewChat(newChat)
    #expect(completedNewChat)
    state.switchTarget(to: chatBTarget)

    let staleSuccess = state.completeSend(staleSend, sessionId: "sess-stale")
    let staleFailure = state.failSend(staleSend, message: "Stale error")
    #expect(!staleSuccess)
    #expect(!staleFailure)
    #expect(state.activeSessionId(for: chatBTarget) == nil)
    #expect(state.sendError(for: chatBTarget) == nil)
  }

  @Test func newChatRaceConditionsRespectSwitchesResendsAndBotChanges() {
    let bot1 = BotNewChatTarget(hostId: "host-1", botId: "bot-1")
    let bot2 = BotNewChatTarget(hostId: "host-1", botId: "bot-2")

    // 1. Send R1 then tap New Chat: R1 completing early must NOT cancel the user's pending New Chat.
    do {
      var state = BotFirstMessageState(target: mainTarget)
      let send = state.beginSend(for: mainTarget)!
      let newChat = state.beginNewChat(for: bot1)!
      // Duplicate New Chat tap while in flight is deduped.
      let duplicateNewChat = state.beginNewChat(for: bot1)
      #expect(duplicateNewChat == nil)
      let sendCompleted = state.completeSend(send, sessionId: "sess-main")
      #expect(sendCompleted)
      #expect(state.isCreatingChat(for: bot1))
      let newChatCompleted = state.completeNewChat(newChat)
      #expect(newChatCompleted)
      #expect(!state.isCreatingChat(for: bot1))
    }

    // 2. Tap New Chat then manually switch to Chat C before newBotChat returns -> stale New Chat ignored.
    do {
      var state = BotFirstMessageState(target: mainTarget)
      let newChat = state.beginNewChat(for: bot1)!
      state.switchTarget(to: chatCTarget)
      let completed = state.completeNewChat(newChat)
      let failed = state.failNewChat(newChat)
      #expect(!completed)
      #expect(!failed)
    }

    // 3. Tap New Chat then start sending a message in the current chat -> stale New Chat must not yank view away.
    do {
      var state = BotFirstMessageState(target: mainTarget)
      let newChat = state.beginNewChat(for: bot1)!
      _ = state.beginSend(for: mainTarget)!
      let completed = state.completeNewChat(newChat)
      let failed = state.failNewChat(newChat)
      #expect(!completed)
      #expect(!failed)
    }

    // 4. Tap New Chat on Bot 1, switch to Bot 2, tap New Chat on Bot 2 -> Bot 1's response must not affect Bot 2.
    do {
      var state = BotFirstMessageState(target: mainTarget)
      let bot1NewChat = state.beginNewChat(for: bot1)!
      state.switchTarget(to: otherBotMain)
      let bot2NewChat = state.beginNewChat(for: bot2)!
      let bot1Completed = state.completeNewChat(bot1NewChat)
      let bot1Failed = state.failNewChat(bot1NewChat)
      #expect(!bot1Completed)
      #expect(!bot1Failed)
      #expect(state.isCreatingChat(for: bot2))
      let bot2Completed = state.completeNewChat(bot2NewChat)
      #expect(bot2Completed)
      #expect(!state.isCreatingChat(for: bot2))
    }
  }

  @Test @MainActor func asyncSwitchToEmptyChatBlocksLateSuccessAndFailurePollution() async {
    let harness = AsyncBotChatHarness(initialTarget: mainTarget)
    harness.draft = "Hello from chat A"

    let callA = harness.sendFirst(text: "Hello from chat A", attachmentRecords: ["att-a1"])!
    await harness.waitUntilSendSuspended(callA)
    #expect(harness.isSending)
    #expect(harness.draft.isEmpty)

    // Switch to empty chat B while chat A's send is still in flight.
    harness.switchTo(chatBTarget)
    #expect(!harness.isSending)
    #expect(harness.draft.isEmpty)

    // Chat A fails late -> must NOT restore chat A's draft, show error, or put back into B's attachments,
    // and must clean up chat A's orphaned attachment records on the host.
    await harness.finishSend(callA, with: .failure(TestFailure(message: "Connection reset")))
    await harness.drain()

    #expect(harness.currentTarget == chatBTarget)
    #expect(harness.draft.isEmpty)
    #expect(harness.sendError == nil)
    #expect(harness.resolvedEmptySessionId == nil)
    #expect(harness.putBackRecords.isEmpty)
    #expect(harness.removedOrphanRecords == [["att-a1"]])
  }

  @Test @MainActor func asyncNewChatSwitchBlocksLateSuccessFromPreviousChat() async {
    let harness = AsyncBotChatHarness(initialTarget: mainTarget)
    harness.draft = "First message in main"

    let sendMain = harness.sendFirst(text: "First message in main")!
    await harness.waitUntilSendSuspended(sendMain)

    let newChat = harness.startNewChat()!
    await harness.waitUntilNewChatSuspended(newChat)

    // bots.newChat resolves first and switches to empty chat-b.
    await harness.finishNewChat(newChat, with: .success("chat-b"))
    #expect(harness.currentTarget == chatBTarget)
    #expect(!harness.isSending)
    #expect(harness.resolvedEmptySessionId == nil)

    // Old main send succeeds late -> chat-b must remain empty and unpolluted.
    await harness.finishSend(sendMain, with: .success("sess-main-1"))
    await harness.drain()

    #expect(harness.currentTarget == chatBTarget)
    #expect(harness.resolvedEmptySessionId == nil)
    #expect(harness.sendError == nil)
    #expect(!harness.isSending)
  }

  @Test @MainActor func asyncRoundTripResendKeepsNewerRequestIntactWhenOlderFails() async {
    let harness = AsyncBotChatHarness(initialTarget: chatBTarget)
    harness.draft = "Attempt 1"

    let call1 = harness.sendFirst(text: "Attempt 1", attachmentRecords: ["att-1"])!
    await harness.waitUntilSendSuspended(call1)

    // Switch away to chat C and back to chat B, then send Attempt 2.
    harness.switchTo(chatCTarget)
    harness.switchTo(chatBTarget)
    harness.draft = "Attempt 2"

    let call2 = harness.sendFirst(text: "Attempt 2", attachmentRecords: ["att-2"])!
    await harness.waitUntilSendSuspended(call2)
    #expect(harness.isSending)

    // Stale Attempt 1 fails while Attempt 2 is still in flight.
    await harness.finishSend(call1, with: .failure(TestFailure(message: "Attempt 1 failed")))
    #expect(harness.isSending)
    #expect(harness.draft.isEmpty)
    #expect(harness.sendError == nil)
    #expect(harness.putBackRecords.isEmpty)
    #expect(harness.removedOrphanRecords == [["att-1"]])

    // Attempt 2 succeeds cleanly.
    await harness.finishSend(call2, with: .success("sess-b-2"))
    await harness.drain()

    #expect(!harness.isSending)
    #expect(harness.resolvedEmptySessionId == "sess-b-2")
    #expect(harness.sendError == nil)
  }

  // MARK: - BotChatResolution & HostCache New-Chat Race Guards

  @Test func explicitNewChatMissingFromStaleSnapshotDoesNotFallBackToDefaultChat() {
    let populatedMain = BotChat(
      id: "main", kind: .main, sessionId: "sess-main", title: "Main", archived: false, createdAt: 1, updatedAt: 100
    )
    let staleBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-main",
      defaultChatId: "main",
      chats: [populatedMain],
      updatedAt: 100
    )
    let state = BotFirstMessageState(target: chatBTarget)

    // Newly created chat "chat-b" is absent from a stale Bot snapshot -> must remain empty on
    // "chat-b" (sessionId == nil) instead of hijacking onto defaultChat's "sess-main".
    let resolution = BotChatResolution.resolve(
      bot: staleBot,
      hostId: "host-1",
      requestedChatId: "chat-b",
      allowDefaultFallback: false,
      firstSendState: state
    )
    #expect(resolution.chat == nil)
    #expect(resolution.effectiveChatId == "chat-b")
    #expect(!resolution.isDefaultChat)
    #expect(resolution.sessionId == nil)

    // Once the first message succeeds on "chat-b", its scoped activeSessionId resolves cleanly.
    var sentState = state
    let token = sentState.beginSend(for: chatBTarget)!
    let completed = sentState.completeSend(token, sessionId: "sess-b")
    #expect(completed)
    let afterSend = BotChatResolution.resolve(
      bot: staleBot,
      hostId: "host-1",
      requestedChatId: "chat-b",
      allowDefaultFallback: false,
      firstSendState: sentState
    )
    #expect(afterSend.effectiveChatId == "chat-b")
    #expect(afterSend.sessionId == "sess-b")
  }

  @Test func legacyMainAndRemotelyDeletedPopulatedChatsStillFallBackToDefaultChat() {
    let activeDefault = BotChat(
      id: "chat-2", kind: .user, sessionId: "sess-2", title: "Active", archived: false, createdAt: 2, updatedAt: 200
    )
    let bot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-2",
      defaultChatId: "chat-2",
      chats: [activeDefault],
      updatedAt: 200
    )

    // Legacy "main" alias falls back to the dynamic default chat when "main" no longer exists.
    let mainAlias = BotChatResolution.resolve(
      bot: bot,
      hostId: "host-1",
      requestedChatId: "main",
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: mainTarget)
    )
    #expect(mainAlias.chat?.id == "chat-2")
    #expect(mainAlias.effectiveChatId == "chat-2")
    #expect(mainAlias.isDefaultChat)
    #expect(mainAlias.sessionId == "sess-2")

    // A previously-seen populated non-"main" chat deleted remotely falls back when allowed.
    let deletedPopulated = BotChatResolution.resolve(
      bot: bot,
      hostId: "host-1",
      requestedChatId: "chat-deleted",
      allowDefaultFallback: true,
      firstSendState: BotFirstMessageState(
        target: BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: "chat-deleted")
      )
    )
    #expect(deletedPopulated.chat?.id == "chat-2")
    #expect(deletedPopulated.effectiveChatId == "chat-2")
    #expect(deletedPopulated.sessionId == "sess-2")
  }

  @Test func emptyNewDefaultChatNeverInheritsStaleOrArchivedMainSessionId() {
    // 1. New empty `.user` chat promoted to defaultChat while stale `mainSessionId` lingers.
    let emptyNew = BotChat(
      id: "chat-new", kind: .user, sessionId: nil, title: "", archived: false, createdAt: 10, updatedAt: 200
    )
    let archivedMain = BotChat(
      id: "main", kind: .main, sessionId: "sess-archived", title: "Old", archived: true, createdAt: 1, updatedAt: 50
    )
    let botWithEmptyDefault = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-archived",
      defaultChatId: "chat-new",
      chats: [archivedMain, emptyNew],
      updatedAt: 200
    )
    let emptyTarget = BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: "chat-new")
    let res1 = BotChatResolution.resolve(
      bot: botWithEmptyDefault,
      hostId: "host-1",
      requestedChatId: "chat-new",
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: emptyTarget)
    )
    #expect(res1.chat?.id == "chat-new")
    #expect(res1.isDefaultChat)
    #expect(res1.sessionId == nil)

    // 2. Empty `.user` default chat with an orphaned stale `mainSessionId` not present in `chats`.
    let botOrphanMain = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-stale",
      defaultChatId: "chat-new",
      chats: [emptyNew],
      updatedAt: 200
    )
    let res2 = BotChatResolution.resolve(
      bot: botOrphanMain,
      hostId: "host-1",
      requestedChatId: "chat-new",
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: emptyTarget)
    )
    #expect(res2.chat?.id == "chat-new")
    #expect(res2.isDefaultChat)
    #expect(res2.sessionId == nil)

    // 3. All chats archived while `mainSessionId` still points to the archived chat:
    // opening the blank default slot must stay empty (not resurrect `sess-archived`), while
    // explicitly opening archived "main" from Archived Chats still opens the archived session.
    let allArchived = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-archived",
      defaultChatId: nil,
      chats: [archivedMain],
      updatedAt: 200
    )
    let blankDefaultId = allArchived.defaultChat!.id
    let blankTarget = BotFirstMessageTarget(hostId: "host-1", botId: "bot-1", chatId: blankDefaultId)
    let res3 = BotChatResolution.resolve(
      bot: allArchived,
      hostId: "host-1",
      requestedChatId: blankDefaultId,
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: blankTarget)
    )
    #expect(res3.chat?.archived == false)
    #expect(res3.isDefaultChat)
    #expect(res3.sessionId == nil)

    let archivedExplicit = BotChatResolution.resolve(
      bot: allArchived,
      hostId: "host-1",
      requestedChatId: "main",
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: mainTarget)
    )
    #expect(archivedExplicit.chat?.archived == true)
    #expect(archivedExplicit.sessionId == "sess-archived")

    // 4. Legacy pre-multi-chat host (`chats == nil`) still resolves `mainSessionId`.
    let legacyHostBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-legacy",
      chats: nil,
      updatedAt: 100
    )
    let res4 = BotChatResolution.resolve(
      bot: legacyHostBot,
      hostId: "host-1",
      requestedChatId: "main",
      allowDefaultFallback: false,
      firstSendState: BotFirstMessageState(target: mainTarget)
    )
    #expect(res4.chat?.id == "main")
    #expect(res4.isDefaultChat)
    #expect(res4.sessionId == "sess-legacy")
  }

  @Test func hostCachePreservesNewlyCreatedBotChatAcrossStaleEventsAndInFlightReloads() {
    let existingMain = BotChat(
      id: "main", kind: .main, sessionId: "sess-main", title: "Main", archived: false, createdAt: 1, updatedAt: 100
    )
    let createdChat = BotChat(
      id: "chat-new", kind: .user, sessionId: nil, title: "", archived: false, createdAt: 105, updatedAt: 105
    )
    let preCreateBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-main",
      defaultChatId: "main",
      chats: [existingMain],
      updatedAt: 100,
      unread: true
    )
    let postCreateBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-main",
      defaultChatId: "main",
      chats: [existingMain, createdChat],
      updatedAt: 105,
      unread: false
    )

    var cache = HostCache()
    cache.load(bots: BotList(bots: [preCreateBot], requests: [], channels: []))

    // Start an in-flight `bots.list` reload and `bots.get` BEFORE `newBotChat` returns.
    let preReloadAskedAt = cache.botChatsTaken

    // `bots.newChat` returns and records the newly created empty chat.
    cache.applyNewBotChat(BotNewChatResult(chatId: "chat-new", bot: postCreateBot))
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") != nil)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new")?.sessionId == nil)

    // Stale `bot.changed` event from before `newBotChat` arrives (with updated metadata like activeCount = 2)
    // and omits "chat-new": cache must keep "chat-new" while applying the event's metadata.
    var staleEventBot = preCreateBot
    staleEventBot.activeCount = 2
    staleEventBot.unread = false
    cache.apply(.botChanged(staleEventBot))
    #expect(cache.bots["bot-1"]?.activeCount == 2)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") != nil)

    // Matching `bot.changed` arrives with "chat-new" still empty.
    cache.apply(.botChanged(postCreateBot))
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") != nil)

    // Earlier in-flight `bots.list` reload (asked for at preReloadAskedAt) finishes late without "chat-new":
    // cache must STILL preserve "chat-new".
    cache.load(bots: BotList(bots: [preCreateBot], requests: [], channels: []), askedAt: preReloadAskedAt)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") != nil)

    // Earlier in-flight `bots.get` (asked for at preReloadAskedAt) finishes late without "chat-new":
    // cache must STILL preserve "chat-new".
    cache.applyBotSnapshot(preCreateBot, askedAt: preReloadAskedAt)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") != nil)

    // A fresh `bots.list` started AFTER `applyNewBotChat` that omits "chat-new" legitimately clears it.
    let postCreateAskedAt = cache.botChatsTaken
    cache.load(bots: BotList(bots: [preCreateBot], requests: [], channels: []), askedAt: postCreateAskedAt)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-new") == nil)
  }

  @Test func hostCacheSynthesizesMissingNewChatAndAcceptsNewerRemovalOrLocalMutation() {
    let existingMain = BotChat(
      id: "main", kind: .main, sessionId: "sess-main", title: "Main", archived: false, createdAt: 1, updatedAt: 100
    )
    // Host returns chatId "chat-synth" even though `result.bot.chats` omitted it.
    let partialResultBot = BotView(
      id: "bot-1", name: "Dev", handle: "dev",
      mainSessionId: "sess-main",
      defaultChatId: "main",
      chats: [existingMain],
      updatedAt: 110
    )

    var cache = HostCache()
    cache.applyNewBotChat(BotNewChatResult(chatId: "chat-synth", bot: partialResultBot))
    #expect(cache.bots["bot-1"]?.chat(id: "chat-synth") != nil)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-synth")?.sessionId == nil)

    // Strictly newer `bot.changed` event (updatedAt: 120 > 110) omitting "chat-synth" removes it.
    var newerBot = partialResultBot
    newerBot.updatedAt = 120
    cache.apply(.botChanged(newerBot))
    #expect(cache.bots["bot-1"]?.chat(id: "chat-synth") == nil)

    // Authoritative local mutation (e.g., archiving/closing empty chat) clears the pending guard immediately.
    cache.applyNewBotChat(BotNewChatResult(chatId: "chat-close", bot: newerBot))
    #expect(cache.bots["bot-1"]?.chat(id: "chat-close") != nil)
    cache.applyBotAnswer(newerBot)
    #expect(cache.bots["bot-1"]?.chat(id: "chat-close") == nil)
  }
}
