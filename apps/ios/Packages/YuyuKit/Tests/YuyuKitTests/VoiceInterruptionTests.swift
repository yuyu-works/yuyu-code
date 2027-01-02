import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// The controller runs on iOS. Keep its account boundaries covered alongside the draft-store tests.
@Suite struct VoiceInterruptionTests {
  private func controller(from start: String, to end: String) throws -> String {
    let ios = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let source = try String(
      contentsOf: ios.appending(path: "YuyuCode/Voice/VoiceInputController.swift"), encoding: .utf8)
    let lower = try #require(source.range(of: start)).upperBound
    let upper = try #require(source[lower...].range(of: end)).lowerBound
    return String(source[lower..<upper])
  }

  @Test func losingTheAccountWhileRecordingInterruptsInsteadOfCancelling() throws {
    let observed = try controller(from: "owner.observeEnd(", to: "func start(")
    #expect(observed.contains("self.interrupt()"))
    #expect(!observed.contains("self.cancel()"))
  }

  @Test func losingTheAccountWhileFinishingCannotSendOrDropThePartialText() throws {
    let finished = try controller(from: "let result = try await finishRecognition()", to: "return transcript")
    #expect(finished.contains("interrupt()"))
    let failed = try controller(from: "private func failRecognition(", to: "private func fail(")
    #expect(failed.contains("interrupt()"))
  }

  @Test func serverSwitchKeepsRecognizedWordsOnlyInTheOriginalDraft() async throws {
    let account = await AccountSetup().signedIn()
    let owner = account.pairingAccount
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let first = folder.appending(path: "first")
    let store = DraftStore(folder: first, inbox: nil, voiceAccount: { "account-a" })
    let second = DraftStore(folder: folder.appending(path: "second"), inbox: nil, voiceAccount: { "account-a" })
    let share = UUID()
    let saved = SessionDraft(text: "make call", appliedShares: [share])
    store.save(saved, for: "thread", on: "host")
    let address = try #require(
      store.voiceDraft(.session("thread", on: "host"), owner: owner, text: saved.text, caret: 4))
    owner.endCloudVoice()
    let receipt = try #require(address.keep("async"))
    #expect(store.draft("thread", on: "host")?.text == "make async call")
    #expect(await receipt.value)
    let opened = DraftStore(folder: first, inbox: nil, voiceAccount: { "account-a" })
    #expect(opened.draft("thread", on: "host")?.text == "make async call")
    #expect(opened.draft("thread", on: "host")?.appliedShares == [share])
    #expect(opened.draft("thread", on: "host")?.held.isEmpty == true)
    #expect(opened.draft("thread", on: "host")?.sending.isEmpty == true)
    #expect(opened.draft("thread", on: "host")?.pending == nil)
    #expect(second.draft("thread", on: "host") == nil)
    #expect(opened.draft("other", on: "host") == nil)
    #expect(opened.draft("thread", on: "other") == nil)
  }

  @Test func signOutDuringFinalizationKeepsTheNewSessionForTheSpeaker() async throws {
    let account = await AccountSetup().signedIn()
    let current = Mutex<String?>("account-a")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { current.withLock { $0 } })
    let item = SessionDraft.Item(attachment: YuyuKit.Attachment(id: "file-a", type: "file", name: "a"))
    var draft = SessionDraft(text: "draft", items: [item])
    draft.newSessionAgent = "agent"
    store.saveNewSession(draft, on: "host")
    let address = try #require(
      store.voiceDraft(.newSession, owner: account.pairingAccount, text: draft.text, caret: 5))
    await account.signOut()
    current.withLock { $0 = nil }
    let receipt = try #require(address.keep("partial"))
    #expect(await receipt.value)
    #expect(store.newSessionDraft()?.draft.items.isEmpty != false)
    current.withLock { $0 = "account-b" }
    #expect(store.newSessionDraft(opening: true)?.draft.newSessionAgent == nil)
    let otherItem = SessionDraft.Item(attachment: YuyuKit.Attachment(id: "file-b", type: "file", name: "b"))
    let other = SessionDraft(text: "other", items: [otherItem])
    store.saveNewSession(other, on: "host-b")
    #expect(await store.flushAndWait())
    current.withLock { $0 = "account-a" }
    #expect(store.newSessionDraft(opening: true)?.draft.text == "draft partial")
    #expect(store.newSessionDraft()?.draft.items == [item])
    #expect(store.newSessionDraft()?.draft.newSessionAgent == "agent")
    #expect(store.newSessionDraft()?.hostId == "host")
    #expect(store.clearNewSession(ifUnchanged: store.newSessionRevision))
    #expect(await store.flushAndWait())
    #expect(store.newSessionDraft()?.draft.isEmpty != false)
    current.withLock { $0 = "account-b" }
    #expect(store.newSessionDraft()?.draft == other)
    #expect(store.newSessionDraft()?.hostId == "host-b")
  }

  @Test func aLateWriteCannotReplaceSpeechBeforeItsComposerIsRestored() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let original = SessionDraft(text: "already written")
    store.save(original, for: "thread", on: "host")
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let address = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: original.text, caret: 15))
    let receipt = try #require(address.keep("dictated"))
    #expect(await receipt.value)
    _ = store.draft("thread", on: "host")
    store.save(original, for: "thread", on: "host")
    #expect(await store.flushAndWait())
    let reopened = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    reopened.save(original, for: "thread", on: "host")
    #expect(await reopened.flushAndWait())
    #expect(reopened.draft("thread", on: "host", opening: true)?.text == "already written dictated")
    #expect(reopened.reopenVoice(target, for: "account-b")?.draft.text == "")
    #expect(reopened.reopenVoice(target, for: nil)?.draft.text == "")
    #expect(reopened.reopenVoice(target, for: "account-a")?.draft.text == "already written dictated")
    #expect(await reopened.saveAndFlush(SessionDraft(text: ""), for: "thread", on: "host"))
    #expect(reopened.draft("thread", on: "host") == nil)
    #expect(store.draft("thread", on: "host") == nil)
  }

  @Test func anotherSignInCannotCleanUpTheSpeakersLocalAttachments() async throws {
    let account = await AccountSetup().signedIn()
    let current = Mutex<String?>("account-a")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { current.withLock { $0 } })
    let file = SessionDraft.SharedFile(
      shareId: UUID(), index: 0, file: .init(name: "photo.jpg", kind: .image), owner: .init(accountId: "account-a"))
    let url = store.sharedURL(file, on: "host-a")
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data([42]).write(to: url)
    store.saveNewSession(SessionDraft(text: "my", sharedFiles: [file]), on: "host-a")
    #expect(await store.flushAndWait())
    let draft = try #require(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "my", caret: 2))
    let receipt = try #require(draft.keep("photo"))
    #expect(await receipt.value)
    current.withLock { $0 = "account-b" }
    #expect(store.newSessionDraft(opening: true) == nil)
    store.saveNewSession(SessionDraft(text: "other"), on: "host-b")
    #expect(await store.flushAndWait())
    #expect(try Data(contentsOf: url) == Data([42]))
    #expect(!FileManager.default.fileExists(atPath: store.sharedURL(file, on: "host-b").path))
    store.remove(host: "host-a")
    #expect(store.newSessionDraft()?.draft.text == "other")
    #expect(store.newSessionDraft()?.hostId == "host-b")
    current.withLock { $0 = "account-a" }
    #expect(store.newSessionDraft()?.draft == SessionDraft(text: "my photo"))
    #expect(store.newSessionDraft()?.hostId == nil)
  }

  @Test func returningBeforeTheOldWriteFinishesKeepsTheNewerEdit() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let (started, signal) = AsyncStream<Void>.makeStream()
    let resume = DispatchSemaphore(value: 0)
    let first = Mutex(true)
    defer { resume.signal() }
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        guard
          first.withLock({ value in
            defer { value = false }; return value
          })
        else { return }
        signal.yield(())
        _ = resume.wait(timeout: .now() + 10)
      }, schedule: { _, _ in }, voiceAccount: { "account-a" })
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let draft = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(draft.keep("partial"))
    for await _ in started { break }
    let returned = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" }, resumingVoiceFrom: store)
    #expect(returned !== store)
    #expect(returned.draft("thread", on: "host", opening: true)?.text == "partial")
    returned.save(SessionDraft(text: "partial continued"), for: "thread", on: "host")
    resume.signal()
    #expect(await receipt.value)
    #expect(await returned.flushAndWait())
    store.save(SessionDraft(text: "stale"), for: "thread", on: "host")
    #expect(await store.flushAndWait())
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.draft("thread", on: "host")?.text == "partial continued")
  }

  @Test func continuingBeforeTheInterruptedWriteStartsStillConfirmsTheSave() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let (started, signal) = AsyncStream<Void>.makeStream()
    let resume = DispatchSemaphore(value: 0)
    let first = Mutex(true)
    defer { resume.signal() }
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        guard
          first.withLock({ value in
            defer { value = false }; return value
          })
        else { return }
        signal.yield(())
        _ = resume.wait(timeout: .now() + 10)
      }, schedule: { _, _ in }, voiceAccount: { "account-a" })
    // Another file still occupies the writer. The speaker returns and continues the same draft.
    store.save(SessionDraft(text: "other"), for: "other", on: "host", immediate: true)
    for await _ in started { break }
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let draft = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(draft.keep("partial"))
    let returned = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" }, resumingVoiceFrom: store)
    #expect(returned.draft("thread", on: "host", opening: true)?.text == "partial")
    returned.save(SessionDraft(text: "partial continued"), for: "thread", on: "host")
    resume.signal()
    #expect(await receipt.value)
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.draft("thread", on: "host")?.text == "partial continued")
  }

  @Test func cancellingOrNeverRecognizingWordsDoesNotTouchTheDraft() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let original = SessionDraft(text: "draft")
    store.saveNewSession(original, on: nil)
    let revision = store.newSessionRevision
    var target = store.voiceDraft(.newSession, owner: account.pairingAccount, text: "draft", caret: 5)
    try #require(target != nil)
    #expect(target?.keep("  ") == nil)
    target = nil
    await account.signOut()
    #expect(store.newSessionRevision == revision)
    #expect(store.newSessionDraft()?.draft == original)
  }

  @Test func theSameProfileReturningBeforeInterruptionCanEditItsRecoveredDraft() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { account.pairingAccount.id })
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let capture = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    for id in ["account-b", "account-a"] {
      try await setup.changeProfile(to: id, on: account)
    }
    #expect(!capture.belongs(to: account.pairingAccount))
    let receipt = try #require(capture.keep("heard"))
    #expect(await receipt.value)
    #expect(store.reopenVoice(target, for: "account-a")?.draft.text == "heard")
    #expect(await store.saveAndFlush(SessionDraft(text: "edited"), for: "thread", on: "host"))
    #expect(store.draft("thread", on: "host")?.text == "edited")
    #expect(capture.keep("late") == nil)
  }

  @Test func anUnreadableDraftIsNotAnEmptyDestination() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let seed = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    seed.saveNewSession(SessionDraft(text: "draft"), on: "host")
    try #require(await seed.flushAndWait())
    let directories = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    let file = try #require(directories.first).appending(path: "new-session.json")
    let bytes = Data("incomplete".utf8)
    try bytes.write(to: file)
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "", caret: 0) == nil)
    store.saveNewSession(SessionDraft(text: "late edit"), on: "host")
    store.flushNow()
    #expect(try Data(contentsOf: file) == bytes)
  }

  @Test func botDraftKeepsItsTargetAndNeverBecomesAFirstSend() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { account.pairingAccount.id })
    let target = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "chat")
    let address = try #require(
      store.voiceDraft(.session(target.draftKey, on: target.hostId), owner: account.pairingAccount, text: "", caret: 0))
    try await setup.changeProfile(to: "account-b", on: account)
    let receipt = try #require(address.keep("first words"))
    #expect(await receipt.value)
    #expect(store.draft(target.draftKey, on: target.hostId)?.text != "first words")
    try await setup.changeProfile(to: "account-a", on: account)
    let draft = try #require(store.draft(target.draftKey, on: target.hostId, opening: true))
    #expect(draft.text == "first words")
    #expect(draft.firstMessage == nil)
    #expect(draft.pending == nil)
    #expect(store.saveFirstDraft(SessionDraft(text: ""), for: target, replacing: draft))
    #expect(await store.flushAndWait())
    #expect(store.draft(target.draftKey, on: target.hostId) == nil)
  }

  @Test func changedOrDiscardedDraftCannotReceiveOldResults() async throws {
    let account = await AccountSetup().signedIn()
    let owner = account.pairingAccount
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { owner.id })
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let address = try #require(store.voiceDraft(target, owner: owner, text: "", caret: 0))
    store.save(SessionDraft(text: "edit"), for: "thread", on: "host")
    #expect(address.keep("old") == nil)
    #expect(store.draft("thread", on: "host")?.text == "edit")
    let next = try #require(store.voiceDraft(target, owner: owner, text: "edit", caret: 0))
    store.remove(host: "host")
    #expect(next.keep("old") == nil)
    let last = try #require(store.voiceDraft(target, owner: owner, text: "", caret: 0))
    store.discard()
    #expect(last.keep("old") == nil)
    #expect(!FileManager.default.fileExists(atPath: folder.path))
  }

  @Test func pausingBeforeAccountChangeKeepsTheSpeakersNewSession() async throws {
    let pause = try controller(from: "private func autoFinish(", to: "#if DEBUG")
    #expect(pause.contains("keepInterrupted("))
    let observers = try controller(from: "private func observeInterruptions(", to: "private func pushLevel(")
    #expect(observers.contains("autoFinish(id: id, pausing: true)"))
    let account = await AccountSetup().signedIn()
    let current = Mutex<String?>("account-a")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { current.withLock { $0 } })
    let address = try #require(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(address.keep("partial"))
    #expect(await receipt.value)
    current.withLock { $0 = "account-b" }
    #expect(store.newSessionDraft(opening: true) == nil)
    current.withLock { $0 = "account-a" }
    #expect(store.newSessionDraft(opening: true)?.draft.text == "partial")
  }

  @Test func anotherAccountsFlushDoesNotRetryFailedSpeech() async throws {
    let account = await AccountSetup().signedIn()
    let current = Mutex<String?>("account-a")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let blocked = Mutex(true)
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        if blocked.withLock({ $0 }) { try? Data("busy".utf8).write(to: folder) }
      }, schedule: { _, _ in }, voiceAccount: { current.withLock { $0 } })
    store.save(SessionDraft(text: "before"), for: "thread", on: "host")
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let address = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "before", caret: 6))
    let receipt = try #require(address.keep("partial"))
    #expect(await !receipt.value)
    #expect(store.draft("thread", on: "host")?.text == "before")
    // A delayed save from the old page must not put the failed insertion back on the queue.
    store.save(SessionDraft(text: "before partial"), for: "thread", on: "host")
    current.withLock { $0 = "account-b" }
    blocked.withLock { $0 = false }
    try FileManager.default.removeItem(at: folder)
    store.save(SessionDraft(text: "other"), for: "other", on: "host")
    #expect(await store.flushAndWait())
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.draft("thread", on: "host")?.text == "before")
    #expect(cold.draft("other", on: "host")?.text == "other")
  }

  @Test func reopeningAnEmptyDraftCannotSaveThePreviousSpeakersFailedInsertion() async throws {
    let account = await AccountSetup().signedIn()
    let current = Mutex<String?>("account-a")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let blocked = Mutex(true)
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        if blocked.withLock({ $0 }) { try? Data("busy".utf8).write(to: folder) }
      }, schedule: { _, _ in }, voiceAccount: { current.withLock { $0 } })
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let draft = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(draft.keep("partial"))
    #expect(await !receipt.value)
    // Don't clear the text that is still visible in the original editor.
    #expect(store.reopenVoice(target, for: "account-a") == nil)
    blocked.withLock { $0 = false }
    try FileManager.default.removeItem(at: folder)
    current.withLock { $0 = "account-b" }
    #expect(store.reopenVoice(target, for: "account-b")?.draft.isEmpty == true)
    // The old editor delivers its delayed save after the new one has reopened the same thread.
    store.save(SessionDraft(text: "partial"), for: "thread", on: "host")
    store.save(SessionDraft(text: "another"), for: "other", on: "host")
    #expect(await store.flushAndWait())
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-b" })
    #expect(cold.draft("thread", on: "host") == nil)
    #expect(cold.draft("other", on: "host")?.text == "another")
    #expect(await store.saveAndFlush(SessionDraft(text: "new"), for: "thread", on: "host"))
    #expect(cold.draft("thread", on: "host")?.text == "new")
  }

  @Test func aFailedWriteDoesNotAcknowledgeTheInterruptedDraft() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(
      folder: folder, beforeWrite: { _ in try? Data("busy".utf8).write(to: folder) },
      schedule: nil, voiceAccount: { "account-a" })
    let address = try #require(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(address.keep("partial"))
    #expect(await !receipt.value)
    #expect(try Data(contentsOf: folder) == Data("busy".utf8))
  }

  @Test func aPersonalDraftWithNoCompanySupportHasNoVoiceStorage() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil)
    #expect(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "", caret: 0) == nil)
    #expect(!FileManager.default.fileExists(atPath: folder.path))
    let draft = SessionDraft(text: "plain")
    let bytes = try JSONEncoder().encode(draft)
    #expect(!String(decoding: bytes, as: UTF8.self).contains("interruptedVoice"))
  }

  @Test func aSeparateNewSessionCannotSilentlyDropOrPublishInterruptedSpeech() throws {
    let interrupted = try controller(from: "func interrupt(switching:", to: "private func keepInterrupted(")
    #expect(interrupted.contains("requiresDraft"))
    let paused = try controller(from: "private func autoFinish(", to: "#if DEBUG")
    #expect(paused.contains("requiresDraft"))
    let ios = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let page = try String(contentsOf: ios.appending(path: "YuyuCode/NewSession/NewSessionView.swift"), encoding: .utf8)
    #expect(page.contains("VoiceInputController(requiresDraft: true)"))
    #expect(page.contains("prefilled: keeping == .notYet"))
  }

  @Test func pausedBotSpeechCannotBecomeAnOrdinaryEditOfAnUnconfirmedFirstSend() throws {
    let ios = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let page = try String(contentsOf: ios.appending(path: "YuyuCode/Bots/BotChatView.swift"), encoding: .utf8)
    // An unanswered first send is displayed for retry, but has no safe speech destination.
    #expect(page.contains("!writer.showingFirst"))
    #expect(page.contains("firstVoice = VoiceInputController(requiresDraft: true)"))
    let pause = try controller(from: "private func autoFinish(", to: "#if DEBUG")
    #expect(pause.contains("pausing && requiresDraft"))
    #expect(pause.contains("keepInterrupted(text, in: destination"))
  }

  @Test func anErrorCallbackConsumesPausedSpeechBeforeCancellingRecognition() throws {
    let failure = try controller(from: "private func fail(_ issue:", to: "private func autoFinish(")
    let rescue = try #require(failure.range(of: "pausedTranscript.take()"))
    let cancellation = try #require(failure.range(of: "cancel()"))
    try #require(rescue.upperBound <= cancellation.lowerBound)
    #expect(failure[rescue.upperBound..<cancellation.lowerBound].contains("interrupt()"))
    let cancel = try controller(from: "func cancel()", to: "private func stopCapture(")
    #expect(cancel.contains("pausedTranscript.cancel()"))
  }

  @Test func aFailedFinishShowsTheErrorOnlyToTheOriginalSpeaker() throws {
    let failure = try controller(from: "private func fail(_ issue:", to: "private func autoFinish(")
    let check = try #require(failure.range(of: "let showError = canContinue"))
    let rescue = try #require(failure.range(of: "interrupt()"))
    let report = try #require(failure.range(of: "if showError { phase = .error(issue) }"))
    #expect(check.upperBound <= rescue.lowerBound && rescue.upperBound <= report.lowerBound)
    #expect(!failure.contains("return interrupt()"))
    // A changed account must not fall through to the unconditional error for other failures.
    #expect(failure[report.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("return"))
  }

  @MainActor
  @Test(arguments: [false, true])
  func interruptedSpeechUsesOnlyTheSpeakersEditor(failedFinish: Bool) throws {
    typealias Route = VoiceInterruptionRoute
    // Each row has two editor states. No slot always overrides a supposed success.
    let cases: [(slot: Bool, saved: Bool, same: Bool, open: Route, closed: Route)] = [
      (false, false, false, .notKept, .notKept),
      (false, false, true, .editor, .recording),
      (false, true, false, .notKept, .notKept),
      (false, true, true, .editor, .recording),
      (true, false, false, .notKept, .notKept),
      (true, false, true, .editor, .recording),
      (true, true, false, .originalDraft, .originalDraft),
      (true, true, true, .originalDraft, .originalDraft),
    ]
    for row in cases {
      for open in [false, true] {
        let target = VoiceDraftRecording.Target.newSession(UUID())
        var kept: [String] = []
        var inserted: [String] = []
        let attempt = VoiceDraftRecording(
          target: target, current: { open ? target : nil }, keep: { kept.append($0) })
        var paused = PausedVoiceTranscript()
        paused.begin("preview")
        paused.observe("spoken")
        paused.observe("")
        let preview = paused.take()
        let words = failedFinish ? try #require(preview) : "final"
        let route = Route.choose(
          hasDraft: row.slot, saved: row.saved, sameSpeaker: row.same, editorIsCurrent: attempt.isCurrent)
        let expected = open ? row.open : row.closed
        #expect(route == expected)
        route.deliver(words, to: attempt, onAutoFinish: { inserted.append($0) })
        attempt.finish("late", using: { _ in Issue.record("Sent after interruption") })
        #expect(inserted == (expected == .editor ? [words] : []))
        #expect(kept == (expected == .recording ? [words] : []))
      }
    }
  }

  @Test func pauseAndFailurePreserveTheRecordingUntilItsDestinationIsKnown() throws {
    let interrupted = try controller(from: "func interrupt(switching:", to: "private func keepInterrupted(")
    let detach = try #require(interrupted.range(of: "recording = nil"))
    let cancellation = try #require(interrupted.range(of: "cancel()"))
    #expect(detach.upperBound <= cancellation.lowerBound)
    #expect(interrupted.contains("attempt: attempt"))
    let pause = try controller(from: "private func autoFinish(", to: "#if DEBUG")
    #expect(pause.contains("speaker: speaker"))
  }

  @Test func aVisibleVoiceInsertionIsNotReopenedByItsDiskReceipt() throws {
    let keep = try controller(from: "private func keepInterrupted(", to: "static func reportInterruptedText(")
    #expect(keep.contains("keep(words, editing: editing)"))
    #expect(keep.contains("if !switching && !editing"))
    #expect(keep.contains("destination?.belongs(to: app.account.pairingAccount) == true"))
    #expect(keep.contains("app.account.pairingAccount.isCurrent"))
  }
}
