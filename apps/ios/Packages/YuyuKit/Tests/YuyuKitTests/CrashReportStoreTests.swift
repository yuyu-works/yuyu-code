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
    let review = store.review(includingFiles: true)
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
    let review = store.review(includingFiles: true, draft: draft, note: "More details")
    do {
      _ = try await review.submit { throw URLError(.timedOut) }
      Issue.record("The upload should have timed out")
    } catch let error as URLError {
      #expect(error.code == .timedOut)
    }
    #expect(store.draft == draft)
    #expect(store.files == review.files)
    #expect(store.sentStamps.isEmpty)

    let setup = AccountSetup()
    let account = await setup.signedIn()
    let owner = account.pairingAccount
    let receipt = try await review.submit {
      try await account.submitReport(
        bundle: Data([0x50, 0x4B]), description: review.description, version: "1", platform: "ios", owner: owner)
    }
    #expect(receipt == "KR-7ZQ4MX")
    let sent = setup.service.state.withLock { $0.reports.first?["description"] }
    #expect(sent == Data(review.description.utf8))
    #expect(store.files.isEmpty)
    #expect(device.launch().draft == nil)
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
