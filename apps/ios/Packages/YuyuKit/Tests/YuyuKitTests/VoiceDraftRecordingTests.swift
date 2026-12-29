import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct VoiceDraftRecordingTests {
  private let main = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "main")
  private let other = BotFirstMessageTarget(hostId: "host", botId: "bot", chatId: "new")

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
