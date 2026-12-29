import Foundation
import Testing

@testable import YuyuKit

@MainActor
struct CrashReportStoreTests {
  @Test func sendingReviewedFilesKeepsALateReport() throws {
    let name = UUID().uuidString
    let folder = FileManager.default.temporaryDirectory.appending(path: name, directoryHint: .isDirectory)
    let defaults = try #require(UserDefaults(suiteName: name))
    defer {
      try? FileManager.default.removeItem(at: folder)
      defaults.removePersistentDomain(forName: name)
    }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let store = CrashReportStore(folder: folder, defaults: defaults)
    let first = folder.appending(path: "crash-\(Int(Date.now.timeIntervalSince1970) - 2).json")
    let late = folder.appending(path: "crash-\(Int(Date.now.timeIntervalSince1970) - 1).json")
    try Data("{}".utf8).write(to: first)
    store.load()
    let review = store.review(includingFiles: true, draft: store.draft)
    #expect(review.files.map(\.lastPathComponent) == [first.lastPathComponent])

    try Data("{}".utf8).write(to: late)
    store.load()
    review.sent()

    #expect(store.files.map(\.lastPathComponent) == [late.lastPathComponent])
    #expect(store.sentStamps == Set([first.lastPathComponent]))
    #expect(!FileManager.default.fileExists(atPath: first.path))
    #expect(FileManager.default.fileExists(atPath: late.path))
  }
}

extension CrashReportStoreTests {
  @MainActor
  private final class Device {
    let name: String
    let folder: URL
    let defaults: UserDefaults
    var now = Date(timeIntervalSince1970: 1_800_000_000)

    init() throws {
      let suite = UUID().uuidString
      name = suite
      defaults = try #require(UserDefaults(suiteName: suite))
      folder = FileManager.default.temporaryDirectory.appending(path: suite, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    func clear() {
      try? FileManager.default.removeItem(at: folder)
      defaults.removePersistentDomain(forName: name)
    }

    func launch(version: String = "1 (22)", system: String = "iOS 18") -> CrashReportStore {
      now.addTimeInterval(10)
      let store = CrashReportStore(folder: folder, defaults: defaults, now: { self.now })
      store.start(version: version, system: system, device: "iPhone")
      return store
    }

    func interrupted() -> CrashReportStore {
      let first = launch()
      first.record(.foreground)
      first.record(.artifact)
      first.record(.webStopped)
      return launch()
    }
  }

  @Test func submissionSurvivesReopeningTheSameDraft() throws {
    let device = try Device()
    defer { device.clear() }
    func submission(_ store: CrashReportStore, _ note: String = "") throws -> UUID {
      let review = store.review(includingFiles: false, draft: try #require(store.draft), note: note)
      return try #require(review.submissionID)
    }
    let first = device.interrupted()
    let id = try submission(first)
    #expect(try submission(first) == id)
    let next = device.launch()
    #expect(try submission(next) == id)
    let changed = try submission(next, "another description")
    #expect(changed != id)
    #expect(try submission(device.launch(), "another description") == changed)
  }

  @Test func onlyAnUnfinishedForegroundSurvivesLaunch() throws {
    let device = try Device()
    defer { device.clear() }
    let first = device.launch()
    #expect(first.draft == nil)
    first.record(.webStopped)
    #expect(device.launch().draft == nil)
    let active = device.launch()
    active.record(.foreground)
    active.start(version: "1 (22)", system: "iOS 18", device: "iPhone")
    #expect(active.draft == nil)
    let reopened = device.launch()
    #expect(reopened.draft?.activity == .foreground)
    #expect(reopened.notice)
    reopened.presented()
    let again = device.launch()
    #expect(!again.notice)
    #expect(again.draft?.id == reopened.draft?.id)
  }

  @Test func onlyAVisibleNoticeIsConsumedOnLeavingTheForeground() throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    store.record(.foreground)
    store.record(nil)
    store.record(.foreground)
    #expect(store.notice)
    store.presented()
    store.record(nil)
    store.record(.foreground)
    #expect(!store.notice)
    #expect(store.draft?.activity == .webStopped)
  }

  @Test func normalDepartureAndUpgradesAreNotInterruptions() throws {
    let device = try Device()
    defer { device.clear() }
    let active = device.launch()
    active.record(.artifact)
    active.record(.webStopped)
    #expect(!active.notice)
    active.record(.foreground)
    active.record(nil)
    let background = device.launch()
    #expect(background.draft == nil)
    background.record(.artifact)
    let updated = device.launch(version: "1 (23)")
    #expect(updated.draft == nil)
    updated.record(.foreground)
    #expect(device.launch(version: "1 (23)", system: "iOS 19").draft == nil)
  }

  @Test func offlineReviewNeedsNoInputAndIncludesTheExportedDescription() throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    let draft = try #require(store.draft)
    #expect(draft.activity == .webStopped)
    #expect(store.notice)
    store.closeNotice()
    let review = store.review(includingFiles: false, draft: draft, note: " \n")
    #expect(!review.description.isEmpty)
    #expect(review.description.contains("1 (22)"))
    #expect(review.description.contains("iPhone"))
    #expect(review.description.contains(draft.date.ISO8601Format()))
    #expect(review.files.isEmpty)
    try review.writeDescription(to: device.folder)
    let exported = try String(contentsOf: device.folder.appending(path: "description.txt"), encoding: .utf8)
    #expect(exported == review.description)
    let later = device.launch()
    #expect(!later.notice)
    #expect(later.draft == draft)
    device.now.addTimeInterval(7 * 86_400)
    later.load()
    #expect(later.draft == nil)
  }

  @Test func aDelayedDiagnosticDoesNotChangeTheReviewOrReopenTheNotice() throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    store.closeNotice()
    let draft = try #require(store.draft)
    let note = "My own words"
    let review = store.review(includingFiles: true, draft: draft, note: note)
    let ended = device.now.addingTimeInterval(-2)
    for _ in 0..<2 { try store.keep(ended: ended, json: Data("{}".utf8)) }
    let updated = try #require(store.draft(id: draft.id))
    #expect(!store.notice)
    #expect(updated.diagnostics.count == 1)
    #expect(updated.description(includingFiles: true, note: note).hasSuffix(note))
    #expect(review.files.isEmpty)
    #expect(review.description == draft.description(includingFiles: false, note: note))
    review.sent()
    let later = device.launch()
    #expect(!later.notice)
    #expect(later.files.count == 1)
    #expect(later.sentStamps.isEmpty)
    let followUp = try #require(later.draft)
    later.review(includingFiles: true, draft: followUp).sent()
    try later.keep(ended: ended, json: Data("{}".utf8))
    #expect(later.files.isEmpty)
    #expect(later.draft == nil)
  }

  @Test func standaloneCrashWithoutAnActivityCanBeExcluded() throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.launch()
    try store.keep(ended: device.now, json: Data("{}".utf8))
    let draft = try #require(store.draft)
    #expect(draft.activity == nil)
    #expect(store.notice)
    let review = store.review(includingFiles: false, draft: draft)
    #expect(review.files.isEmpty)
    review.sent()
    let next = device.launch()
    #expect(!next.notice)
    #expect(next.files.count == 1)
    #expect(next.manualFiles == draft.diagnostics)
    #expect(next.sentStamps.isEmpty)
    #expect(next.draft == nil)
  }
}

extension CrashReportStoreTests {
  @Test func defaultReviewDoesNotCopyDiagnosticContentOrUserNotesIntoTheJournal() throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    let privateText = "PRIVATE_TITLE /private/example session-secret"
    let diagnostic = Data(privateText.utf8)
    try store.keep(ended: device.now.addingTimeInterval(-1), json: diagnostic)
    let draft = try #require(store.draft)
    let review = store.review(includingFiles: false, draft: draft)
    #expect(review.files.isEmpty)
    #expect(!review.description.contains("PRIVATE_TITLE"))
    #expect(!review.description.contains("/private/"))
    #expect(!review.description.contains("session-secret"))
    let withNote = store.review(includingFiles: true, draft: draft, note: privateText)
    #expect(withNote.description.hasSuffix(privateText))
    #expect(withNote.files.count == 1)
    store.closeNotice()
    let next = device.launch()
    let restored = try #require(next.draft)
    #expect(!restored.description(includingFiles: false).contains(privateText))
    let journal = try Data(contentsOf: device.folder.appending(path: "activity.plist"))
    #expect(journal.range(of: diagnostic) == nil)
  }

  @Test func failedSubmissionKeepsTheDraftForRetryWithTheSameAccount() async throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    try store.keep(ended: device.now.addingTimeInterval(-1), json: Data("{}".utf8))
    let draft = try #require(store.draft)
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    let notes = ReportNotes(owner: owner)
    notes[draft.id] = "More details"
    let review = store.review(includingFiles: true, draft: draft, notes: notes)
    do {
      _ = try await review.submit { throw URLError(.timedOut) }
      Issue.record("The upload should have timed out")
    } catch let error as URLError {
      #expect(error.code == .timedOut)
    }
    #expect(store.draft == draft)
    #expect(store.files == review.files)
    #expect(store.sentStamps.isEmpty)
    #expect(notes[draft.id] == "More details")

    let receipt = try await review.submit {
      try await account.submitReport(
        bundle: Data([0x50, 0x4B]), description: review.description, version: "1", platform: "ios", owner: owner)
    }
    #expect(receipt == "KR-7ZQ4MX")
    let sent = setup.service.state.withLock { $0.reports.first?["description"] }
    #expect(sent == Data(review.description.utf8))
    #expect(notes[draft.id].isEmpty)
    #expect(store.files.isEmpty)
    #expect(device.launch().draft == nil)
  }

  @Test func aLostReceiptBlocksOnlyItsOwnDraftUntilChecked() async throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    let a = try #require(store.draft)
    try store.keep(ended: a.date.addingTimeInterval(-60), json: Data("{}".utf8))
    let b = try #require(store.drafts.first { $0.id != a.id })
    let account = await AccountSetup().signedIn()
    let notes = ReportNotes(owner: account.pairingAccount)
    func review(_ draft: CrashReportStore.Draft?) -> CrashReportStore.Review {
      store.review(includingFiles: false, draft: draft, note: "Ordinary report", notes: notes)
    }

    var uploads: [String] = []
    for draft in [a, b, a] {
      #expect(review(draft).needsFeedbackCheck == uploads.contains(draft.id))
      await #expect(throws: ReportUnconfirmed.self) {
        try await review(draft).submit {
          uploads.append(draft.id)
          throw ReportUnconfirmed()
        }
      }
    }
    #expect(uploads == [a.id, b.id])
    #expect(review(a).needsFeedbackCheck)
    #expect(review(b).needsFeedbackCheck)
    #expect(!review(nil).needsFeedbackCheck)
    let ordinary = try await review(nil).submit { "KR-123ABC" }
    #expect(ordinary == "KR-123ABC")
    review(b).confirmMissing()
    #expect(!review(b).needsFeedbackCheck)
    #expect(review(a).needsFeedbackCheck)
    review(a).confirmMissing()
    let receipt = try await review(a).submit { "KR-123DEF" }
    #expect(receipt == "KR-123DEF")
  }

  @Test func switchingAccountsInvalidatesAReviewedUpload() async throws {
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    await account.signOut()
    setup.service.state.withLock { $0.id = "account-b" }
    _ = await account.signIn { [service = setup.service] url in service.approve(url) }
    #expect(account.pairingAccount !== owner)
    await #expect(throws: AccountNotSignedIn.self) {
      try await account.submitReport(
        bundle: Data(), description: "Old account", version: "1", platform: "ios", owner: owner)
    }
    #expect(setup.service.state.withLock { $0.reportAttempts == 0 })
  }
}

extension CrashReportStoreTests {
  @Test(arguments: [-120.0, 30.0])
  func cancellingBothReportsAllowsSeparateOfflineExports(offset: TimeInterval) throws {
    let device = try Device()
    defer { device.clear() }
    let setup = AccountSetup()
    let account = setup.account()
    let notes = ReportNotes(owner: account.pairingAccount)
    let store = device.interrupted()
    let a = try #require(store.noticeDraft)
    store.closeNotice(for: a.id)
    notes[a.id] = "Details A"

    device.now.addTimeInterval(60)
    try store.keep(ended: a.date.addingTimeInterval(offset), json: Data("{}".utf8))
    let b = try #require(store.noticeDraft)
    #expect(b.activity == nil)
    #expect(store.draft == b)
    store.closeNotice(for: a.id)
    #expect(store.noticeDraft == b)
    store.closeNotice(for: b.id)
    notes[b.id] = "Details B"
    store.load()
    #expect(!store.notice)
    #expect(store.drafts == (offset < 0 ? [a, b] : [b, a]))

    for (event, note) in [(a, "Details A"), (b, "Details B")] {
      let reopened = try #require(store.draft(id: event.id))
      let review = store.review(includingFiles: false, draft: reopened, notes: notes)
      try review.writeDescription(to: device.folder)
      let exported = try String(contentsOf: device.folder.appending(path: "description.txt"), encoding: .utf8)
      #expect(exported == event.description(includingFiles: false, note: note))
      #expect(review.files.isEmpty)
    }
    #expect(store.drafts.count == 2)
    #expect(store.files == b.diagnostics)
    #expect(store.sentStamps.isEmpty)
    #expect(setup.service.state.withLock { $0.reportAttempts == 0 })
    notes[b.id] = ""
    #expect(notes[b.id].isEmpty)
    let empty = store.review(includingFiles: false, draft: b, note: "Ordinary feedback", notes: notes)
    #expect(empty.description == b.description(includingFiles: false))
    #expect(notes[a.id] == "Details A")
    let journal = try Data(contentsOf: device.folder.appending(path: "activity.plist"))
    #expect(journal.range(of: Data("Details".utf8)) == nil)
  }

  @Test func sendingOneEventKeepsOtherDiagnosticsAndEdits() async throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    let account = await AccountSetup().signedIn()
    let notes = ReportNotes(owner: account.pairingAccount)
    try store.keep(ended: device.now.addingTimeInterval(-1), json: Data("{}".utf8))
    let a = try #require(store.draft)
    store.closeNotice()
    notes[a.id] = "Details A"
    try store.keep(ended: device.now.addingTimeInterval(-120), json: Data("{}".utf8))
    let b = try #require(store.noticeDraft)
    notes[b.id] = "Details B"
    let review = store.review(includingFiles: true, draft: a, notes: notes)
    #expect(review.files == a.diagnostics)
    #expect(review.description == a.description(includingFiles: true, note: "Details A"))
    let ordinary = store.review(includingFiles: true, note: "Separate report")
    #expect(ordinary.files.isEmpty)
    #expect(ordinary.description == "Separate report")
    _ = try await review.submit {
      notes[b.id] = "Edited during upload"
      return "receipt"
    }
    #expect(store.drafts == [b])
    #expect(store.noticeDraft == b)
    #expect(store.files == b.diagnostics)
    #expect(store.sentStamps == Set(a.diagnostics.map(\.lastPathComponent)))
    #expect(notes[a.id].isEmpty)
    #expect(notes[b.id] == "Edited during upload")
    #expect(device.launch().drafts == [b])
  }

  @Test func aLateReceiptCannotClearANewerEditOrAnotherSignIn() async throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.interrupted()
    let a = try #require(store.draft)
    let setup = AccountSetup()
    let account = await setup.signedIn()
    let notes = ReportNotes(owner: account.pairingAccount)
    notes[a.id] = "First"
    let review = store.review(includingFiles: false, draft: a, notes: notes)
    _ = try await review.submit {
      notes[a.id] = "Revised"
      return "first"
    }
    #expect(store.draft == a)
    #expect(notes[a.id] == "Revised")

    let revised = store.review(includingFiles: false, draft: a, notes: notes)
    _ = try await revised.submit {
      await account.signOut()
      return "late"
    }
    #expect(notes[a.id].isEmpty)
    setup.service.state.withLock { $0.id = "account-b" }
    _ = await account.signIn { [service = setup.service] url in service.approve(url) }
    let next = ReportNotes(owner: account.pairingAccount)
    #expect(next[a.id].isEmpty)
    next[a.id] = "New account"
    notes[a.id] = "Stale input"
    await #expect(throws: AccountNotSignedIn.self) {
      try await revised.submit {
        Issue.record("A stale review attempted an upload")
        return "unexpected"
      }
    }
    #expect(notes[a.id].isEmpty)
    #expect(next[a.id] == "New account")
    #expect(store.draft == a)
  }

  @Test func switchingServersRetiresReviewsEvenWhenCredentialsRemainValid() async throws {
    let device = try Device()
    defer { device.clear() }
    let store = device.launch()
    try store.keep(ended: device.now, json: Data("{}".utf8))
    let event = try #require(store.draft)
    let account = await AccountSetup().signedIn()
    let notes = ReportNotes(owner: account.pairingAccount)
    notes[event.id] = "Old server"
    let review = store.review(includingFiles: true, draft: event, notes: notes)
    _ = try await review.submit {
      notes.end()
      return "late"
    }
    #expect(account.pairingAccount.isCurrent)
    #expect(notes[event.id].isEmpty)
    #expect(!review.isCurrent())
    #expect(store.draft == event)
    #expect(store.files == event.diagnostics)
    #expect(store.sentStamps.isEmpty)
  }

  @Test func theLeastRecentlyEditedNoteIsEvictedFirst() {
    let account = AccountSetup().account()
    let notes = ReportNotes(owner: account.pairingAccount)
    for i in 0..<ReportNotes.capacity { notes[String(i)] = "Saved" }
    notes["0"] = "Recent"
    notes["extra"] = "Newest"
    #expect(notes["0"] == "Recent")
    #expect(notes["1"].isEmpty)
    #expect(notes["extra"] == "Newest")
  }
}
