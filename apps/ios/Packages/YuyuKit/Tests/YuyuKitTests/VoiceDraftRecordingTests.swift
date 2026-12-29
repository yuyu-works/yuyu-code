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
