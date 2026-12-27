import Foundation
import Testing
import YuyuKit

@Suite struct RoutineFieldEditTests {
  @Test func requiresConfirmationForEachNewSchedule() {
    let nine = Schedule.once(at: "2030-02-01T09:00")
    let ten = Schedule.once(at: "2030-02-01T10:00")
    let eleven = Schedule.once(at: "2030-02-01T11:00")
    #expect(RoutineFieldEdit.compare(original: nine, draft: ten, saved: eleven) == .confirm)
    #expect(RoutineFieldEdit.compare(original: eleven, draft: ten, saved: eleven) == .save)
    #expect(RoutineFieldEdit.compare(original: eleven, draft: ten, saved: nine) == .confirm)
    #expect(RoutineFieldEdit.compare(original: nine, draft: ten, saved: ten) == .unchanged)
  }

  @Test func offlineNameCanBeRetriedWithoutLosingTheOriginal() {
    let drafts = DraftStore(
      folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), inbox: nil)
    defer { drafts.discard() }
    let name = RoutineTextStorage(drafts, host: "a", routine: "one", field: .name)
    var edit = RoutineTextEdit("old")
    edit.text = "new"
    name.keep(edit)
    #expect(name.edit?.decision(saved: "elsewhere") == .confirm)
    edit.original = "elsewhere"
    name.keep(edit)
    #expect(name.edit?.decision(saved: "elsewhere") == .save)
    #expect(RoutineTextStorage(drafts, host: "b", routine: "one", field: .name).edit == nil)
    #expect(RoutineTextStorage(drafts, host: "a", routine: "one", field: .prompt).edit == nil)
    name.clear(edit)
    #expect(name.edit == nil)
  }

  @Test func viewingAPromptCannotReplaceAnExternalEdit() {
    var edit = RoutineTextEdit("first")
    #expect(edit.decision(saved: "remote") == .unchanged)
    edit.text = "mine"
    #expect(edit.decision(saved: "remote") == .confirm)
    #expect(edit.decision(saved: "mine") == .unchanged)
    edit.original = "remote"
    #expect(edit.decision(saved: "changed again") == .confirm)
    #expect(edit.decision(saved: "remote") == .save)
  }

  @Test func retainsFailedPromptAndIgnoresLateSuccessAfterMoreTyping() {
    let drafts = DraftStore(
      folder: FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), inbox: nil)
    defer { drafts.discard() }
    let prompt = RoutineTextStorage(drafts, host: "a", routine: "one", field: .prompt)
    var first = RoutineTextEdit("original")
    first.text = "local"
    prompt.keep(first)
    let reopened = RoutineTextStorage(drafts, host: "a", routine: "one", field: .prompt)
    #expect(reopened.edit == first)
    var next = first
    next.text = ""
    reopened.keep(next)
    prompt.clear(first)
    #expect(prompt.edit == next)
    reopened.clear(next)
    #expect(prompt.edit == nil)
  }
}
