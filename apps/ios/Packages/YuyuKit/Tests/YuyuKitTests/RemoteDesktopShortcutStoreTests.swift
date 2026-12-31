import Foundation
import Testing

@testable import YuyuKit

/// settings.get, settings.update and the host's fan-out to all of its viewers.
@MainActor private final class ShortcutComputer: HostChannel {
  var shortcuts: JSONObject?
  var refuse: String?
  var rejectHeldWrite = false
  var hold: String?
  private var held: CheckedContinuation<Void, Never>?
  private var subscribers: [AsyncStream<JSONValue>.Continuation] = []
  private(set) var reads = 0
  private(set) var writes: [JSONValue] = []
  var subscriptions: Int { subscribers.count }
  var waiting: Bool { held != nil }

  init(_ shortcuts: JSONObject? = [:]) {
    self.shortcuts = shortcuts
  }

  private var settings: JSONValue {
    var desktop: JSONObject = ["enabled": true, "defaultQuality": "smooth"]
    if let shortcuts { desktop["shortcuts"] = .object(shortcuts) }
    return ["general": ["sessionTitles": true], "remoteDesktop": .object(desktop)]
  }

  nonisolated func messages() -> AsyncStream<ChannelMessage> { AsyncStream { $0.finish() } }

  func events() -> AsyncStream<JSONValue> {
    let pair = AsyncStream.makeStream(of: JSONValue.self)
    subscribers.append(pair.continuation)
    return pair.stream
  }

  func broadcast() {
    for subscriber in subscribers {
      subscriber.yield(["type": "settings.changed", "settings": settings])
    }
  }

  func resume() {
    held?.resume()
    held = nil
  }

  func request(_ method: String, _ params: JSONValue) async throws -> JSONValue {
    let refused = HostRequestError(code: "forbidden", message: "Unavailable")
    switch method {
    case "settings.get":
      #expect(params == .null)
      reads += 1
      if hold == method && refuse == method {
        hold = nil
        await withCheckedContinuation { held = $0 }
        throw refused
      }
      if refuse == method { throw refused }
    case "settings.update":
      writes.append(params)
      guard let edit = params["patch"]?["remoteDesktop"]?["shortcuts"]?.objectValue, edit.count == 1,
        let (os, value) = edit.first, ["mac", "windows"].contains(os), case .array = value,
        params == ["patch": ["remoteDesktop": ["shortcuts": .object(edit)]]], shortcuts != nil
      else {
        Issue.record("Only a single platform's list may be sent")
        throw refused
      }
      if refuse == method { throw refused }
      if rejectHeldWrite {
        rejectHeldWrite = false
        await withCheckedContinuation { held = $0 }
        throw refused
      }
      shortcuts?[os] = value
      broadcast()
    default:
      Issue.record("Unexpected request")
      throw refused
    }
    let answer = settings
    if hold == method {
      hold = nil
      await withCheckedContinuation { held = $0 }
    }
    return answer
  }
}

@MainActor @Suite(ShownLanguageScope("en")) final class RemoteDesktopShortcutStoreTests {
  private let domain = "DesktopShortcuts." + UUID().uuidString
  private let copy = RemoteDesktopShortcut(id: "copy")!
  private let save = RemoteDesktopShortcut(id: "save")!

  deinit { UserDefaults(suiteName: domain)?.removePersistentDomain(forName: domain) }

  private func viewer(
    _ host: ShortcutComputer, id: String = "one", mac: Bool = true, site: String = "first",
    account: @escaping () -> String? = { nil }
  ) -> RemoteDesktopShortcutStore {
    let store = RemoteDesktopShortcutStore(
      client: HostClient(channel: host), defaults: UserDefaults(suiteName: domain)!,
      scope: { .init(instanceKey: site, accountID: account(), hostID: id, hostIsMacOS: mac) })
    store.start(events: host.events(), connected: true)
    return store
  }

  private func wait(_ location: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
    let deadline = ContinuousClock.now + patience
    while !ready(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
    try #require(ready(), sourceLocation: location)
  }

  @Test func defaultsEmptyAndExplicitEditsAreDistinct() async throws {
    let host = ShortcutComputer(["windows": []])
    let mac = viewer(host)
    let windows = viewer(host, mac: false)
    defer {
      mac.stop()
      windows.stop()
    }
    try await wait { mac.isReady && windows.isReady }
    #expect(mac.items == RemoteDesktopShortcut.defaults && windows.items.isEmpty)
    let custom = try #require(RemoteDesktopShortcut(id: "u-1234abcd", name: "Build", key: .init(code: "KeyB")))
    mac.replace([save, custom, save])
    #expect(mac.items == [save, custom])
    try await wait { !mac.isSaving }
    windows.replace([copy])
    try await wait { !windows.isSaving }
    let expected: [JSONValue] = [
      ["patch": ["remoteDesktop": ["shortcuts": ["mac": [save.json, custom.json]]]]],
      ["patch": ["remoteDesktop": ["shortcuts": ["windows": [copy.json]]]]],
    ]
    #expect(host.writes == expected)
    let otherPhone = viewer(host)
    defer { otherPhone.stop() }
    try await wait { otherPhone.isReady }
    #expect(otherPhone.items == [save, custom])
    host.shortcuts = ["mac": [nil, save.json, ["id": "unknown"], save.json, copy.json], "windows": [copy.json]]
    host.broadcast()
    try await wait { mac.items == [save, copy] && otherPhone.items == [save, copy] }
    mac.replace([])
    try await wait { !mac.isSaving && otherPhone.items.isEmpty }
    #expect(host.shortcuts == ["mac": [], "windows": [copy.json]])
  }

  @Test func oldComputersKeepSeparateLocalEditsUntilTheyOfferSharedSettings() async throws {
    let host = ShortcutComputer(nil)
    let secondHost = ShortcutComputer(nil)
    let first = viewer(host)
    let second = viewer(secondHost, id: "two")
    try await wait { first.isReady && second.isReady }
    first.replace([])
    second.replace([save, copy])
    first.stop()
    second.stop()
    let reopened = viewer(host)
    let other = viewer(secondHost, id: "two")
    defer {
      reopened.stop()
      other.stop()
    }
    try await wait { reopened.isReady && other.isReady }
    #expect(reopened.items.isEmpty && other.items == [save, copy])
    #expect(host.writes.isEmpty && secondHost.writes.isEmpty)
    host.shortcuts = [:]
    host.broadcast()
    try await wait { reopened.items == RemoteDesktopShortcut.defaults }
    reopened.replace([copy])
    try await wait { !reopened.isSaving && host.writes.count == 1 }
    #expect(other.items == [save, copy])
  }

  @Test func localShortcutsSeparateAccountsAndSignedOutUse() async throws {
    let host = ShortcutComputer(nil)
    let custom = try #require(RemoteDesktopShortcut(id: "u-abcdefgh", name: "Build", key: .init(code: "F6")))
    var account: String? = "a"
    func open() async throws -> RemoteDesktopShortcutStore {
      let store = viewer(host, account: { account })
      try await wait { store.isReady }
      return store
    }
    let first = try await open()
    first.replace([custom])
    account = "b"
    #expect(!first.isReady && first.activeItems.isEmpty)
    first.replace([copy])
    first.stop()
    let second = try await open()
    #expect(second.items == RemoteDesktopShortcut.defaults)
    second.replace([])
    second.stop()
    account = nil
    let guest = try await open()
    #expect(guest.items == RemoteDesktopShortcut.defaults)
    guest.replace([save])
    guest.stop()
    let cases: [(String?, [RemoteDesktopShortcut])] = [("a", [custom]), ("b", []), (nil, [save])]
    for (id, expected) in cases {
      account = id
      let reopened = try await open()
      #expect(reopened.items == expected)
      reopened.stop()
    }
    account = "a"
    let others = [
      viewer(host, id: "two", account: { account }), viewer(host, mac: false, account: { account }),
      viewer(host, site: "another", account: { account }),
    ]
    for other in others {
      try await wait { other.isReady }
      #expect(other.items == RemoteDesktopShortcut.defaults)
      other.stop()
    }
    #expect(host.writes.isEmpty)
  }

  @Test func accountChangeWhileReadingCannotReuseAnOldReply() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    host.hold = "settings.get"
    var account = "a"
    let old = viewer(host, account: { account })
    defer { old.stop() }
    try await wait { host.waiting }
    account = "b"
    host.resume()
    let next = viewer(host, account: { account })
    defer { next.stop() }
    try await wait { next.isReady }
    #expect(old.activeItems.isEmpty && next.items == [save])
    old.replace([copy])
    #expect(host.writes.isEmpty)
    next.replace([copy])
    try await wait { !next.isSaving }
    account = "a"
    let again = viewer(host, account: { account })
    defer { again.stop() }
    try await wait { again.isReady }
    #expect(again.items == [copy] && host.writes.count == 1)
  }

  @Test func laterDeviceWinsDespiteAnOlderReplyComingLast() async throws {
    let host = ShortcutComputer()
    let phone = viewer(host)
    let tablet = viewer(host)
    defer {
      host.resume()
      phone.stop()
      tablet.stop()
    }
    try await wait { phone.isReady && tablet.isReady }
    host.hold = "settings.update"
    phone.replace([copy])
    try await wait { host.waiting && tablet.items == [copy] }
    tablet.replace([save])
    try await wait { !tablet.isSaving && host.writes.count == 2 }
    host.resume()
    try await wait { !phone.isSaving && phone.items == [save] }
    #expect(tablet.items == [save] && host.shortcuts == ["mac": [save.json]])
  }

  @Test func pendingEditsFollowTheOtherPhonesLatestOrder() async throws {
    let undo = try #require(RemoteDesktopShortcut(id: "undo"))
    let search = try #require(RemoteDesktopShortcut(id: "search"))
    let paste = try #require(RemoteDesktopShortcut(id: "paste"))
    let host = ShortcutComputer(["mac": [copy.json], "windows": []])
    let phone = viewer(host)
    let tablet = viewer(host)
    defer {
      host.resume()
      phone.stop()
      tablet.stop()
    }
    try await wait { phone.isReady && tablet.isReady }
    host.hold = "settings.update"
    phone.replace([copy, save, paste])
    try await wait { host.waiting && tablet.items == [copy, save, paste] }
    phone.replace([copy, save, paste, undo])
    phone.replace([copy, save, undo])
    phone.replace([save, copy, undo], moving: [save.id])
    tablet.replace([search, copy, save, paste])
    try await wait { !tablet.isSaving && phone.items == [search, save, copy, undo] }
    #expect(host.writes.count == 2)
    host.resume()
    try await wait { !phone.isSaving && tablet.items == [search, save, copy, undo] }
    #expect(host.writes.count == 3)
    #expect(host.shortcuts == ["mac": [search.json, save.json, copy.json, undo.json], "windows": []])
  }

  @Test func aDownwardDragStaysAfterItsTargetWhenAnotherPhoneInsertsANeighbour() async throws {
    let undo = try #require(RemoteDesktopShortcut(id: "undo"))
    let search = try #require(RemoteDesktopShortcut(id: "search"))
    let host = ShortcutComputer(["mac": []])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([copy, save, undo])
    try await wait { host.waiting }
    phone.replace([save, copy, undo], moving: [copy.id])
    host.shortcuts = ["mac": [copy.json, save.json, search.json, undo.json]]
    host.broadcast()
    try await wait { phone.items.contains(search) }
    #expect(phone.items == [save, copy, search, undo])
    host.resume()
    try await wait { !phone.isSaving }
    #expect(host.shortcuts == ["mac": [save.json, copy.json, search.json, undo.json]])
  }

  @Test func aQueuedMoveDoesNotRestoreADeletedKey() async throws {
    let undo = try #require(RemoteDesktopShortcut(id: "undo"))
    let host = ShortcutComputer(["mac": []])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([copy, save])
    try await wait { host.waiting }
    phone.replace([save, copy], moving: [save.id])
    host.shortcuts = ["mac": [undo.json, copy.json]]
    host.broadcast()
    try await wait { phone.items == [undo, copy] }
    phone.replace([undo])
    host.resume()
    try await wait { !phone.isSaving }
    #expect(host.shortcuts == ["mac": [undo.json]])
  }

  @Test func rapidEditsApplyImmediatelyAndFinishInOrderEvenWhenLeaving() async throws {
    let host = ShortcutComputer()
    let phone = viewer(host)
    defer { host.resume() }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([save])
    try await wait { host.waiting }
    phone.replace([save, copy])
    phone.replace([copy, save])
    #expect(phone.items == [copy, save] && host.writes.count == 1)
    phone.stop()
    host.resume()
    try await wait { !phone.isSaving }
    #expect(host.writes.count == 2)
    #expect(host.shortcuts == ["mac": [copy.json, save.json]])
  }

  @Test func reconnectReadsAgainAndAnOldReadCannotUndoANotification() async throws {
    let host = ShortcutComputer()
    host.hold = "settings.get"
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { host.waiting }
    host.shortcuts = ["mac": [save.json]]
    host.broadcast()
    try await wait { phone.isReady && phone.items == [save] }
    host.resume()
    phone.setConnected(false)
    phone.replace([])
    #expect(!phone.isReady && phone.items == [save])
    host.shortcuts = ["mac": [copy.json]]
    phone.setConnected(true)
    try await wait { phone.isReady && host.reads == 2 }
    #expect(phone.items == [copy] && host.writes.isEmpty)
  }

  @Test func reconnectCannotSendADeletedShortcutWhileSettingsArePending() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    #expect(phone.activeItems.isEmpty)
    try await wait { phone.isReady }
    #expect(phone.activeItems == [save])
    phone.setConnected(false)
    host.shortcuts = ["mac": []]
    host.hold = "settings.get"
    phone.setConnected(true)
    try await wait { host.waiting }
    #expect(phone.activeItems.isEmpty)
    host.resume()
    try await wait { phone.isReady }
    #expect(!phone.activeItems.contains(save))
    host.shortcuts = ["mac": [copy.json]]
    host.broadcast()
    try await wait { phone.activeItems == [copy] }
    phone.stop()
    #expect(phone.activeItems.isEmpty)
  }

  @Test func disconnectDoesNotReplayAnUnsentEditOverANewerOrder() async throws {
    let host = ShortcutComputer()
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([save])
    try await wait { host.waiting }
    phone.replace([])
    phone.setConnected(false)
    host.shortcuts = ["mac": [copy.json]]
    host.resume()
    phone.setConnected(true)
    try await wait { phone.isReady && !phone.isSaving }
    #expect(phone.items == [copy] && host.writes.count == 1)
  }

  @Test func hiddenShortcutsNeverSubscribeOrReportALateReadFailure() async throws {
    let host = ShortcutComputer()
    let phone = RemoteDesktopShortcutStore(client: .init(channel: host)) {
      .init(instanceKey: "site", accountID: nil, hostID: "one", hostIsMacOS: false)
    }
    defer {
      host.resume()
      phone.stop()
    }
    var failures = 0
    phone.onFailure = { _ in failures += 1 }
    func show(_ visible: Bool) {
      phone.setVisible(visible, events: host.events(), connected: true)
    }
    show(false)
    phone.setConnected(true)
    show(false)
    await Task.yield()
    #expect(host.subscriptions == 0 && host.reads == 0)
    host.refuse = "settings.get"
    host.hold = host.refuse
    show(true)
    show(true)
    try await wait { host.waiting }
    show(false)
    host.resume()
    host.refuse = nil
    show(true)
    try await wait { phone.isReady }
    #expect(host.subscriptions == 2 && host.reads == 2 && failures == 0)
  }

  @Test func unknownOwnerCannotReadOrEditAndAChangedConnectionDropsQueuedWork() async throws {
    let host = ShortcutComputer()
    var connection: Int?
    func make() -> RemoteDesktopShortcutStore {
      let phone = RemoteDesktopShortcutStore(client: .init(channel: host)) {
        guard let connection else { return nil }
        return .init(instanceKey: "site", accountID: nil, hostID: "one", hostIsMacOS: true, connection: connection)
      }
      phone.setVisible(true, events: host.events(), connected: true)
      return phone
    }
    let unknown = make()
    unknown.replace([])
    await Task.yield()
    #expect(!unknown.isCurrent && !unknown.isReady && host.reads == 0 && host.subscriptions == 0)
    connection = 1
    let phone = make()
    defer { host.resume() }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([copy])
    try await wait { host.waiting }
    phone.replace([save])
    phone.stop()
    connection = 2
    host.resume()
    try await wait { !phone.isSaving }
    #expect(host.writes.count == 1 && host.shortcuts == ["mac": [copy.json]])
    let next = make()
    defer { next.stop() }
    try await wait { next.isReady }
    connection = nil
    next.replace([])
    #expect(!next.isCurrent && next.activeItems.isEmpty && host.writes.count == 1)
  }

  @Test func openingTheEditorRequiresFreshSettings() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.shortcuts = ["mac": [save.json]]
    host.hold = "settings.get"
    phone.reload()
    try await wait { host.waiting }
    #expect(!phone.isReady && phone.activeItems.isEmpty)
    phone.replace([])
    host.resume()
    try await wait { phone.isReady }
    #expect(phone.items == [save] && host.writes.isEmpty)
  }

  @Test func aFailedWriteDropsQueuedEditsAndNeverResends() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    var failures = 0
    phone.onFailure = { _ in failures += 1 }
    try await wait { phone.isReady }
    host.rejectHeldWrite = true
    phone.replace([copy])
    try await wait { host.waiting }
    phone.replace([])
    host.resume()
    try await wait { !phone.isSaving && phone.isReady }
    #expect(phone.items == [save] && failures == 1)
    phone.stop()
    phone.start(events: host.events(), connected: true)
    try await wait { phone.isReady }
    #expect(phone.items == [save] && host.writes.count == 1)
  }

  @Test func failedRequestsNeverCreateALocalCopyOrOverwriteAnotherEdit() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    host.refuse = "settings.get"
    let phone = viewer(host)
    defer { phone.stop() }
    var failures = 0
    phone.onFailure = { _ in failures += 1 }
    try await wait { failures == 1 }
    phone.replace([])
    #expect(!phone.isReady && host.writes.isEmpty && phone.activeItems.isEmpty)
    host.refuse = "settings.update"
    phone.reload()
    try await wait { phone.isReady }
    phone.replace([copy])
    try await wait { failures == 2 && !phone.isSaving }
    #expect(phone.items == [save] && host.writes.count == 1)
    let old = viewer(ShortcutComputer(nil))
    defer { old.stop() }
    try await wait { old.isReady }
    #expect(old.items == RemoteDesktopShortcut.defaults)
  }
}
