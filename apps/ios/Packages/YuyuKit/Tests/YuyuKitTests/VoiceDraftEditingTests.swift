import Foundation
import Synchronization
import Testing

@testable import YuyuKit

@Suite struct VoiceDraftEditingTests {
  @Test(arguments: [false, true], [false, true])
  func ordinaryTypingDoesNotReadOrWriteUntilTheScheduledSave(signedIn: Bool, existing: Bool) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    if existing {
      let seed = DraftStore(folder: folder, inbox: nil, voiceAccount: { signedIn ? "account-a" : nil })
      seed.save(SessionDraft(text: "original"), for: "thread", on: "host")
      seed.saveNewSession(SessionDraft(text: "original"), on: "host")
      try #require(await seed.flushAndWait())
    }
    let reads = Mutex(0)
    let writes = Mutex(0)
    let scheduled = Mutex(0)
    let store = DraftStore(
      folder: folder, beforeRead: { _ in reads.withLock { $0 += 1 } },
      beforeWrite: { _ in writes.withLock { $0 += 1 } },
      schedule: { _, _ in scheduled.withLock { $0 += 1 } },
      voiceAccount: { signedIn ? "account-a" : nil })
    let expected = existing ? "original" : nil
    #expect(store.draft("thread", on: "host", opening: true)?.text == expected)
    #expect(store.newSessionDraft(opening: true)?.draft.text == expected)
    #expect(reads.withLock { $0 } == 2)
    for text in ["first", "continued"] {
      store.save(SessionDraft(text: text), for: "thread", on: "host")
      store.saveNewSession(SessionDraft(text: text), on: "host")
      #expect(reads.withLock { $0 } == 2)
      #expect(writes.withLock { $0 } == 0)
    }
    #expect(scheduled.withLock { $0 } == 1)
    #expect(await store.flushAndWait())
    // The serial writer checks each existing file before replacing it.
    #expect(reads.withLock { $0 } == (existing ? 4 : 2))
    #expect(writes.withLock { $0 } == 2)
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { signedIn ? "account-a" : nil })
    #expect(cold.draft("thread", on: "host")?.text == "continued")
    #expect(cold.newSessionDraft()?.draft.text == "continued")
  }

  @Test func aDamagedDraftIsNeverRememberedAsAnEmptyEditor() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appending(path: "new-session.json")
    let bytes = Data("damaged".utf8)
    try bytes.write(to: file)
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { nil })
    #expect(store.newSessionDraft(opening: true) == nil)
    #expect(await !store.saveNewSessionAndFlush(SessionDraft(text: "other"), on: "host"))
    #expect(try Data(contentsOf: file) == bytes)
  }

  @Test func anUntouchedPrefillKeepsPausedSpeechOnlyForItsSpeaker() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let address = try #require(
      store.voiceDraft(.newSession, owner: account.pairingAccount, text: "Try this", caret: 8, prefilled: true))
    // Starting the microphone and cancelling it must leave the unused prompt off disk.
    #expect(store.newSessionDraft() == nil)
    let receipt = try #require(address.keep("example"))
    #expect(await receipt.value)
    let other = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-b" })
    #expect(other.newSessionDraft(opening: true) == nil)
    let original = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(original.newSessionDraft(opening: true)?.draft.text == "Try this example")
  }

  @Test func aPrefillCannotReplaceASeparateDraftEvenWhenTheTextMatches() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let owner = account.pairingAccount
    let early = try #require(store.voiceDraft(.newSession, owner: owner, text: "Try", caret: 3, prefilled: true))
    let saved = SessionDraft(text: "Try")
    try #require(await store.saveNewSessionAndFlush(saved, on: "host"))
    #expect(early.keep("private") == nil)
    #expect(store.voiceDraft(.newSession, owner: owner, text: "Try", caret: 3, prefilled: true) == nil)
    #expect(store.newSessionDraft()?.draft == saved)
  }

  @Test func recognitionFailureBeforeTheFinalReplyKeepsTheLastPreviewOnce() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let draft = try #require(store.voiceDraft(.newSession, owner: account.pairingAccount, text: "", caret: 0))
    var pause = PausedVoiceTranscript()
    pause.begin("first")
    pause.observe("first words")
    pause.observe("")
    // The error callback runs before the recognizer releases its suspended finish call.
    let failed = pause.take()
    let words = try #require(failed)
    let receipt = try #require(draft.keep(words))
    let late = pause.take()
    #expect(late == nil)
    #expect(await receipt.value)
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.newSessionDraft()?.draft.text == "first words")
  }

  @Test func explicitCancellationDiscardsThePreviewBeforeALateError() {
    var pause = PausedVoiceTranscript()
    pause.begin("private")
    pause.cancel()
    pause.observe("late")
    let failed = pause.take()
    #expect(failed == nil)
  }

  @Test func typingInTheOriginalEditorSurvivesALateSpeechReceipt() async throws {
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
    let receipt = try #require(draft.keep("partial", editing: true))
    for await _ in started { break }
    // Stay in the original editor. A delayed acknowledgement must never reopen the old snapshot.
    store.save(SessionDraft(text: "partial"), for: "thread", on: "host")
    store.save(SessionDraft(text: "partial continued"), for: "thread", on: "host")
    resume.signal()
    #expect(await receipt.value)
    #expect(store.reopenVoice(target, for: "account-a")?.draft.text == "partial continued")
    #expect(await store.flushAndWait())
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.draft("thread", on: "host")?.text == "partial continued")
    let other = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-b" })
    #expect(other.draft("thread", on: "host")?.text == "")
  }

  @Test func aReopenedEmptyBotCanEditAndSendAfterASpeechWriteFails() async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let blocked = Mutex(true)
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        if blocked.withLock({ $0 }) { try? Data("busy".utf8).write(to: folder) }
      }, schedule: { _, _ in }, voiceAccount: { "account-a" })
    let bot = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "chat")
    let target = DraftStore.VoiceTarget.session(bot.draftKey, on: bot.hostId)
    let address = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(address.keep("partial", editing: true))
    #expect(await !receipt.value)
    blocked.withLock { $0 = false }
    try FileManager.default.removeItem(at: folder)

    // A new writer in the same process compares against the empty slot, not the failed preview.
    let empty = SessionDraft(text: "")
    #expect(store.draft(bot.draftKey, on: bot.hostId, opening: true) == nil)
    #expect(!store.saveFirstDraft(SessionDraft(text: "partial"), for: bot, replacing: empty))
    let first = SessionDraft(text: "first")
    let next = SessionDraft(text: "first message")
    try #require(store.saveFirstDraft(first, for: bot, replacing: empty))
    #expect(store.saveFirstDraft(next, for: bot, replacing: first))
    #expect(await store.flushAndWait())
    let cold = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    #expect(cold.draft(bot.draftKey, on: bot.hostId) == next)
    #expect(!store.saveFirstDraft(first, for: bot, replacing: empty))
    let send = PendingSend(scope: bot.botId, message: next.message, options: "model")
    #expect(store.saveFirstDraft(next.sendingFirst(send), for: bot, replacing: next))
    #expect(await store.flushFirstSend(send, for: bot))
    #expect(store.finishFirstSend(send, for: bot) == empty)
    #expect(await store.flushAndWait())
    #expect(cold.draft(bot.draftKey, on: bot.hostId) == nil)
  }

  enum QueuedEdit: CaseIterable, Sendable { case previewOnly, speaker, otherAccount }

  @Test(arguments: QueuedEdit.allCases)
  func failedCoalescedWriteRollsBackOnlyUntouchedSpeech(_ edit: QueuedEdit) async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let (started, signal) = AsyncStream<Void>.makeStream()
    let resume = DispatchSemaphore(value: 0)
    defer { resume.signal() }
    let first = Mutex(true)
    let blocked = Mutex<URL?>(nil)
    let current = Mutex("account-a")
    let store = DraftStore(
      folder: folder,
      beforeWrite: { file in
        if first.withLock({ value in
          defer { value = false }; return value
        }) {
          signal.yield(())
          _ = resume.wait(timeout: .now() + 10)
        } else {
          // The other host has created the root. Block this host's first write only.
          blocked.withLock { path in
            guard path == nil else { return }
            let host = file.deletingLastPathComponent().lastPathComponent
            let obstruction = folder.appending(path: host, directoryHint: .notDirectory)
            try? Data("busy".utf8).write(to: obstruction)
            path = obstruction
          }
        }
      }, schedule: { _, _ in }, voiceAccount: { current.withLock { $0 } })
    store.save(SessionDraft(text: "occupy writer"), for: "other", on: "other-host", immediate: true)
    for await _ in started { break }
    let target = DraftStore.VoiceTarget.session("thread", on: "host")
    let address = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(address.keep("partial", editing: true))
    store.save(SessionDraft(text: "partial"), for: "thread", on: "host")
    switch edit {
    case .previewOnly: break
    case .speaker:
      store.save(SessionDraft(text: "partial continued"), for: "thread", on: "host")
    case .otherAccount:
      current.withLock { $0 = "account-b" }
      #expect(store.reopenVoice(target, for: "account-b")?.draft.text == "")
      store.save(SessionDraft(text: "other words"), for: "thread", on: "host")
    }
    resume.signal()
    #expect(await !receipt.value)
    let obstruction = try #require(blocked.withLock { $0 })
    try FileManager.default.removeItem(at: obstruction)
    #expect(await store.flushAndWait())
    let speaker = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    let other = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-b" })
    let saved = speaker.draft("thread", on: "host")
    if edit == .previewOnly { #expect(saved == nil) }
    #expect((saved?.text ?? "") == (edit == .speaker ? "partial continued" : ""))
    #expect((other.draft("thread", on: "host")?.text ?? "") == (edit == .otherAccount ? "other words" : ""))
  }

  enum Editor: CaseIterable, Sendable { case session, newSession, bot }

  @Test(arguments: Editor.allCases)
  func editingFailedSpeechKeepsTheWholeDraftPrivate(editor: Editor) async throws {
    let account = await AccountSetup().signedIn()
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let blocked = Mutex(true)
    let current = Mutex<String?>("account-a")
    let store = DraftStore(
      folder: folder,
      beforeWrite: { _ in
        if blocked.withLock({ $0 }) { try? Data("busy".utf8).write(to: folder) }
      }, schedule: { _, _ in }, voiceAccount: { current.withLock { $0 } })
    let bot = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "chat")
    let thread = editor == .bot ? bot.draftKey : "thread"
    let target: DraftStore.VoiceTarget = editor == .newSession ? .newSession : .session(thread, on: "host")
    let draft = try #require(store.voiceDraft(target, owner: account.pairingAccount, text: "", caret: 0))
    let receipt = try #require(draft.keep("partial", editing: true))
    #expect(await !receipt.value)
    #expect(store.reopenVoice(target, for: "account-a") == nil)
    blocked.withLock { $0 = false }
    try FileManager.default.removeItem(at: folder)

    // The rejected insertion cannot be saved by an automatic echo or another draft's flush.
    let inserted = SessionDraft(text: "partial")
    if editor == .newSession {
      store.saveNewSession(inserted, on: nil)
    } else {
      store.save(inserted, for: thread, on: "host")
    }
    store.save(SessionDraft(text: "other"), for: "other", on: "host")
    #expect(await store.flushAndWait())
    #expect(store.draft(thread, on: "host") == nil)
    #expect(store.newSessionDraft() == nil)

    let continued = SessionDraft(text: "partial continued")
    switch editor {
    case .session: store.save(continued, for: thread, on: "host")
    case .newSession: store.saveNewSession(continued, on: nil)
    case .bot: #expect(store.saveFirstDraft(continued, for: bot, replacing: inserted))
    }
    #expect(await store.flushAndWait())
    current.withLock { $0 = "account-b" }
    let reopened = store.reopenVoice(target, for: "account-b")
    #expect(editor == .newSession ? reopened == nil : reopened?.draft.text == "")
    let next = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-b" })
    let speaker = DraftStore(folder: folder, inbox: nil, voiceAccount: { "account-a" })
    if editor == .newSession {
      #expect(next.newSessionDraft(opening: true) == nil)
      #expect(speaker.newSessionDraft(opening: true)?.draft.text == continued.text)
    } else {
      #expect(next.draft(thread, on: "host", opening: true)?.text == "")
      #expect(speaker.draft(thread, on: "host", opening: true)?.text == continued.text)
    }
  }
}
