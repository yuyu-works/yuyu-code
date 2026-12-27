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
}
