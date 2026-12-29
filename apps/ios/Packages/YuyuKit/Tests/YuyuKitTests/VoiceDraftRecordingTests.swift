import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct VoiceDraftRecordingTests {
  private let main = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "main")
  private let other = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "new")

  @Test func anArchiveFromTheSidebarCapturesDictationBeforeUndoTakesItsSnapshot() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let recordings = BotVoiceDrafts()
    let chat = other
    let recording = VoiceDraftRecording(target: .bot(chat), current: { .bot(chat) }) { text in
      let saved = store.saveFirstDraft(SessionDraft(text: text), for: chat, replacing: SessionDraft(text: ""))
      #expect(saved)
    }
    recordings.track(recording) { $0.interrupt("") }
    recording.recognized("still speaking")
    recordings.beforeArchive(main)
    #expect(recording.isCurrent)
    recordings.beforeArchive(chat)
    let original = try #require(store.draft(chat.draftKey, on: chat.hostId))
    #expect(original.text == "still speaking")
    recordings.beforeArchive(chat)
    recording.finish("late", using: { _ in Issue.record("Archived recording sent a message") })
    store.flushNow()
    let reopened = BotFirstMessageTarget(hostId: chat.hostId, botId: chat.botId, chatId: "reopened")
    #expect(store.moveDraft(from: chat.draftKey, to: reopened.draftKey, on: chat.hostId, matching: original))
    let restored = DraftStore(folder: folder, inbox: nil).draft(reopened.draftKey, on: chat.hostId)
    #expect(restored?.text == "still speaking")
  }

  @Test func archivingACancelledOrDifferentChatCannotStopTheNextRecording() {
    let recordings = BotVoiceDrafts()
    let editor = Editor(.bot(main))
    let old = editor.record()
    recordings.track(old) { _ in Issue.record("Cancelled recording was reactivated") }
    old.cancel()
    editor.target = .bot(other)
    let next = editor.record()
    recordings.track(next) { $0.interrupt("wrong chat") }
    recordings.beforeArchive(main)
    recordings.beforeArchive(BotFirstMessageTarget(hostId: "second", botId: other.botId, chatId: other.chatId))
    next.finish("next", using: editor.send)
    #expect(editor.sent == ["next"])
    #expect(editor.drafts.isEmpty)
  }

  @Test func switchingEmptyChatsKeepsWordsInTheFirstDraftBeforeTheNextSend() {
    let editor = Editor(.bot(main))
    let first = editor.record()
    first.finish("heard in main")
    editor.target = .bot(other)
    first.finish("late result", using: editor.send)
    let next = editor.record()
    next.finish("new message", using: editor.send)
    #expect(editor.drafts == [.bot(main): ["heard in main"]])
    #expect(editor.sent == ["new message"])
  }

  @Test func aChangedComputerBotOrChatCannotTakeAnOutstandingResult() {
    for changed in [
      BotFirstMessageTarget(hostId: "different", botId: main.botId, chatId: main.chatId),
      BotFirstMessageTarget(hostId: main.hostId, botId: "different", chatId: main.chatId),
      other,
    ] {
      let editor = Editor(.bot(main))
      let recording = editor.record()
      editor.target = .bot(changed)
      recording.finish("final", using: editor.send)
      #expect(editor.drafts == [.bot(main): ["final"]])
      #expect(editor.sent.isEmpty)
    }
  }

  @Test func returningToTheSameChatDoesNotReviveThePreviousRecording() {
    let editor = Editor(.bot(main))
    let first = editor.record()
    first.finish("partial")
    let second = editor.record()
    first.finish("late", using: editor.send)
    second.finish("second", using: editor.send)
    second.finish("duplicate", using: editor.send)
    #expect(editor.drafts == [.bot(main): ["partial"]])
    #expect(editor.sent == ["second"])
  }

  @Test func leavingOrBeingCoveredReturnsOnlyTheOriginalPartialOnce() {
    let session = VoiceDraftRecording.Target.session(hostId: "host", sessionId: "old")
    let editor = Editor(session)
    let recording = editor.record()
    editor.target = .session(hostId: "host", sessionId: "new")
    recording.interrupt("  visible words  ")
    recording.interrupt("again")
    recording.finish("late", using: editor.send)
    #expect(editor.drafts == [session: ["visible words"]])
    #expect(editor.sent.isEmpty)
  }

  @Test func cancellingAndLeavingAnEmptyRecordingKeepNothing() {
    let editor = Editor(.newSession(UUID()))
    let cancelled = editor.record()
    cancelled.cancel()
    cancelled.interrupt("discarded")
    cancelled.finish("late", using: editor.send)
    let empty = editor.record()
    empty.interrupt("  ")
    empty.finish("late", using: editor.send)
    #expect(editor.drafts.isEmpty)
    #expect(editor.sent.isEmpty)
  }

  @Test func interruptedWordsUseTheExistingCaretAndSpacing() {
    var result: VoiceTranscriptInsertion.Result?
    let recording = VoiceDraftRecording(
      target: .session(hostId: "host", sessionId: "session"), current: { nil },
      keep: { result = VoiceTranscriptInsertion.insert($0, into: "one three", caretUTF16Offset: 3) })
    recording.interrupt("two")
    #expect(result?.text == "one two three")
    #expect(result?.caretUTF16Offset == 7)
  }

  @Test func interruptedFinalizationKeepsVisibleWordsOnceWithoutSending() {
    let editor = Editor(.bot(main))
    let recording = editor.record()
    recording.recognized("before the call")
    recording.recognized("")
    recording.interrupt("")
    recording.interrupt("timeout")
    recording.finish("late completion", using: editor.send)
    #expect(editor.drafts == [.bot(main): ["before the call"]])
    #expect(editor.sent.isEmpty)
  }

  @Test func emptyFinalResponseCannotSendPartialWords() {
    let editor = Editor(.bot(main))
    let recording = editor.record()
    recording.recognized("first")
    recording.recognized("last visible words")
    recording.finish("  ", using: editor.send)
    #expect(editor.drafts == [.bot(main): ["last visible words"]])
    #expect(editor.sent.isEmpty)
  }

  @Test func finalResponseReplacesPartialWordsAndHonorsTheButtonOnlyOnce() {
    let editor = Editor(.bot(main))
    let recording = editor.record()
    recording.recognized("partial")
    recording.finish("final", using: editor.send)
    recording.interrupt("late error")
    let automatic = editor.record()
    automatic.recognized("draft partial")
    automatic.finish("draft final")
    automatic.interrupt("late timeout")
    #expect(editor.sent == ["final"])
    #expect(editor.drafts == [.bot(main): ["draft final"]])
  }

  @Test func explicitCancelClearsTheBackupEvenWhileFinishing() {
    let editor = Editor(.bot(main))
    let recording = editor.record()
    recording.recognized("discard")
    recording.cancel()
    recording.interrupt("")
    recording.finish("late result", using: editor.send)
    #expect(editor.sent.isEmpty)
    #expect(editor.drafts.isEmpty)
  }

  @MainActor
  private final class Editor {
    var target: VoiceDraftRecording.Target
    var drafts: [VoiceDraftRecording.Target: [String]] = [:]
    var sent: [String] = []

    init(_ target: VoiceDraftRecording.Target) { self.target = target }

    func record() -> VoiceDraftRecording {
      let original = target
      return VoiceDraftRecording(target: original, current: { self.target }) { text in
        self.drafts[original, default: []].append(text)
      }
    }

    func send(_ text: String) { sent.append(text) }
  }
}
