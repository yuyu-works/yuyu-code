import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct NewSessionPromptSavesTests {
  @Test func returningFromARecentSessionContinuesTheVisibleDraft() {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let edits = NewSessionPromptSaves()
    let page = UUID()
    var prompt = ""
    var caret = 0
    let started = store.newSessionRevision
    let recording = VoiceDraftRecording(target: .newSession(page), current: { nil }) { words in
      edits.interrupted(
        words, in: prompt, caret: caret, retained: true,
        update: {
          prompt = $0.text
          caret = $0.caretUTF16Offset
        },
        save: { text in
          let draft = SessionDraft(text: text)
          #expect(store.saveNewSession(draft, on: nil, ifUnchanged: started, editor: page))
        })
    }
    recording.interrupt("hello")
    recording.finish("late")
    #expect(prompt == "hello")
    #expect(caret == 5)
    #expect(store.newSessionDraft()?.draft.text == prompt)
    let saved = store.newSessionRevision
    func save(_ text: String) { store.saveNewSession(SessionDraft(text: text), on: nil, editor: page) }
    edits.changed(prompt, save: save)
    #expect(store.newSessionRevision == saved)
    prompt += " again"
    edits.changed(prompt, save: save)
    store.flushNow()
    #expect(DraftStore(folder: folder, inbox: nil).newSessionDraft()?.draft.text == "hello again")
  }

  @Test func aPoppedPageOnlySavesItsSnapshot() {
    let edits = NewSessionPromptSaves()
    var prompt = "replacement"
    var saved = ""
    edits.interrupted(
      "two", in: "one three", caret: 3, retained: false,
      update: { prompt = $0.text }, save: { saved = $0 })
    #expect(prompt == "replacement")
    #expect(saved == "one two three")
  }

  @Test func directSendCanClearTheDraftAfterTheLateTextChange() {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = DraftStore(folder: folder, delay: 60, inbox: nil)
    let edits = NewSessionPromptSaves()
    func save(_ text: String) { store.saveNewSession(SessionDraft(text: text), on: nil) }

    save("typed")
    edits.beforeSending("typed and dictated", save: save)
    let sent = store.newSessionRevision
    #expect(store.newSessionDraft()?.draft.text == "typed and dictated")
    edits.changed("typed and dictated", save: save)
    #expect(store.clearNewSession(ifUnchanged: sent))
    store.flushNow()
    #expect(DraftStore(folder: folder, inbox: nil).newSessionDraft() == nil)
  }

  @Test func anEditOrDeletionBeforeTheReplyIsStillSaved() {
    for next in ["new words", ""] {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      defer { try? FileManager.default.removeItem(at: folder) }
      let store = DraftStore(folder: folder, delay: 60, inbox: nil)
      let edits = NewSessionPromptSaves()
      func save(_ text: String) { store.saveNewSession(SessionDraft(text: text), on: nil) }
      edits.beforeSending("spoken", save: save)
      let sent = store.newSessionRevision
      edits.changed(next, save: save)
      #expect(!store.clearNewSession(ifUnchanged: sent))
      #expect(store.newSessionDraft()?.draft.text == (next.isEmpty ? nil : next))
      edits.changed("spoken", save: save)
      #expect(store.newSessionDraft()?.draft.text == "spoken")
      store.flushNow()
    }
  }
}
