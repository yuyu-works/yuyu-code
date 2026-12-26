import Foundation
import Testing

@testable import YuyuKit

@Suite("App Lock covers sharing")
struct ShareLockTests {
  @Test("App Lock covers sharing")
  func appLockCoversSharing() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = PendingShareStore(folder: folder)
    let share = PendingShare(destination: .bot(hostId: "h", botId: "b"), text: "one", files: [], action: .sendNow)
    try store.add(share, copying: [])
    let record = folder.appending(path: share.id.uuidString).appending(path: "share.json")
    let saved = try Data(contentsOf: record)
    try FileManager.default.removeItem(at: record)
    try FileManager.default.createDirectory(at: record, withIntermediateDirectories: false)
    #expect(store.pending().isEmpty)
    try #require(store.contains(share.id))
    try FileManager.default.removeItem(at: record)
    try saved.write(to: record)
    #expect(store.pending() == [share])
  }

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

  @Test("App Lock covers sharing", arguments: [0, 60])
  func appLockCoversSharing(delay: Int) {
    var state = AppLockState(isEnabled: true)
    #expect(!state.canProcessShares)
    state.didDeclineUnlock()
    #expect(!state.canProcessShares)
    state.didUnlock()
    #expect(state.canProcessShares)

    let now = Date.now
    state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: delay, now: now)
    #expect(!state.canProcessShares)
    state.sceneChanged(from: .background, to: .inactive, isEnabled: true, delaySeconds: delay, now: now)
    #expect(!state.canProcessShares)
    state.sceneChanged(
      from: .inactive, to: .active, isEnabled: true, delaySeconds: delay, now: now.addingTimeInterval(60))
    #expect(!state.canProcessShares)
    state.didUnlock()
    #expect(state.canProcessShares)
    state.sceneChanged(from: .active, to: .background, isEnabled: false, delaySeconds: delay)
    #expect(state.canProcessShares)
  }
}
