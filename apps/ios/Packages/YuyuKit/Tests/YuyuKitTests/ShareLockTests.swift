import Foundation
import Testing

@testable import YuyuKit

@Suite("App Lock covers sharing")
struct ShareLockTests {
  @Test("App Lock covers sharing")
  @MainActor func appLockCoversSharingAccess() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var prompts = 0
    func ask() async -> Bool {
      prompts += 1
      return false
    }

    #expect(await ShareSheetAccess.authorize(in: nil, authenticate: ask) == nil)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    try ShareSheetAccess.publish(enabled: false, in: folder)
    let access = await ShareSheetAccess.authorize(in: folder, authenticate: ask)
    #expect(access?.isValid == true)
    #expect(prompts == 2)

    let store = PendingShareStore(folder: folder.appending(path: "Shares"))
    let share = PendingShare(destination: .bot(hostId: "h", botId: "b"), text: "one", files: [], action: .sendNow)
    let allowed = try #require(access)
    try store.add(share, copying: [], access: allowed)
    #expect(store.pending() == [share])
    store.remove(share)

    let file = AppGroupFile.shareLock(in: folder)
    try Data("0".utf8).write(to: file.url, options: .atomic)
    #expect(access?.isValid == false)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    try ShareSheetAccess.publish(enabled: true, in: folder)
    #expect(access?.isValid == false)
    #expect(await ShareSheetAccess.authorize(in: folder, authenticate: ask) == nil)
    #expect(prompts == 4)
    #expect(throws: CocoaError.self) { try store.add(share, copying: [], access: allowed) }
    #expect(store.pending().isEmpty)
    let confirmed = await ShareSheetAccess.authorize(in: folder) { true }
    try store.add(share, copying: [], access: #require(confirmed))
    #expect(store.pending() == [share])
  }
}
