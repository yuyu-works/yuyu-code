import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct NewSessionPromptSavesTests {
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
