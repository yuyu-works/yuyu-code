import Foundation
import Synchronization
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

  func broadcast(_ event: JSONValue? = nil) {
    for subscriber in subscribers {
      subscriber.yield(event ?? ["type": "settings.changed", "settings": settings])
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
  private let copy = RemoteDesktopShortcut.preset("copy", isMac: true, hand: true)!
  private let save = RemoteDesktopShortcut.preset("save", isMac: true, hand: true)!
  private let winCopy = RemoteDesktopShortcut.preset("copy", isMac: false, hand: true)!

  deinit { UserDefaults(suiteName: domain)?.removePersistentDomain(forName: domain) }

  private func viewer(
    _ host: ShortcutComputer, id: String = "one", mac: Bool = true, site: String = "first",
    window: RemoteDesktopShortcutStore.Window = .init(), account: @escaping () -> String? = { nil }
  ) -> RemoteDesktopShortcutStore {
    let store = RemoteDesktopShortcutStore(
      client: HostClient(channel: host), defaults: UserDefaults(suiteName: domain)!, window: window,
      scope: { .init(instanceKey: site, accountID: account(), hostID: id, hostIsMacOS: mac) })
    store.start(events: host.events(), connected: true)
    return store
  }

  private func wait(_ location: SourceLocation = #_sourceLocation, _ ready: () -> Bool) async throws {
    let deadline = ContinuousClock.now + patience
    while !ready(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
    try #require(ready(), sourceLocation: location)
  }

  @Test func emptyDefaultOverridesAndExplicitEditsAreDistinct() async throws {
    let host = ShortcutComputer(["windows": []])
    let mac = viewer(host)
    let windows = viewer(host, mac: false)
    defer {
      mac.stop()
      windows.stop()
    }
    try await wait { mac.isReady && windows.isReady }
    // Nothing saved means At hand is empty, and Others holds all OS presets in factory order.
    #expect(mac.items.isEmpty && mac.handItems.isEmpty && windows.items.isEmpty && windows.handItems.isEmpty)
    #expect(mac.groups.others.map(\.id) == RemoteDesktopShortcut.presets(isMac: true).map(\.id))
    #expect(mac.panelItems.map(\.id) == RemoteDesktopShortcutList.panelFixedIds)

    let custom = try #require(
      RemoteDesktopShortcut.custom(id: "u-1234abcd", name: "Build", key: .init(code: "KeyB"), hand: true))
    mac.replace([save, custom, save])
    #expect(!mac.isReady && mac.items.isEmpty)
    try await wait { mac.isReady && windows.isReady && mac.items == [save, custom] }
    #expect(mac.handItems == [save, custom])
    #expect(mac.panelItems.map(\.id) == ["copy", "paste", "undo", "switchApp", "save", "u-1234abcd"])

    windows.replace([winCopy])
    try await wait { windows.isReady && windows.items == [winCopy] }
    let expected: [JSONValue] = [
      ["patch": ["remoteDesktop": ["shortcuts": ["mac": [save.json, custom.json]]]]],
      ["patch": ["remoteDesktop": ["shortcuts": ["windows": [winCopy.json]]]]],
    ]
    #expect(host.writes == expected)
    let otherPhone = viewer(host)
    defer { otherPhone.stop() }
    try await wait { otherPhone.isReady }
    #expect(otherPhone.items == [save, custom])
    host.shortcuts = [
      "mac": [.null, save.json, ["id": "unknown"], save.json, copy.json], "windows": [winCopy.json],
    ]
    host.broadcast()
    try await wait { mac.items == [save, copy] && otherPhone.items == [save, copy] }
    mac.replace([])
    try await wait { !mac.isSaving && otherPhone.items.isEmpty }
    #expect(host.shortcuts == ["mac": [], "windows": [winCopy.json]])
  }

  @Test func manageActionsPinUnpinMoveAddEditDeleteAndPanelDeduplicate() async throws {
    let host = ShortcutComputer(["mac": []])
    let phone = viewer(host)
    defer { phone.stop() }
    try await wait { phone.isReady }
    phone.openEditor()
    try await wait { phone.isReady }

    // Pin two presets and verify order + move
    phone.pin("save")
    try await wait { phone.isReady && phone.handItems.map(\.id) == ["save"] }
    phone.pin("search")
    try await wait { phone.isReady && phone.handItems.map(\.id) == ["save", "search"] }
    phone.moveInHand(from: IndexSet(integer: 1), to: 0)
    try await wait { phone.isReady && phone.handItems.map(\.id) == ["search", "save"] }

    // Add a custom shortcut kept in Others (atHand = false) -> appears at end of panelItems
    let editor = try #require(phone.editor)
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyB")
    editor.name = "Build"
    editor.nameEdited = true
    editor.atHand = false
    #expect(phone.saveDraft())
    try await wait { phone.isReady && phone.groups.others.first?.name == "Build" }
    let buildId = try #require(phone.groups.others.first?.id)
    #expect(phone.panelItems.map(\.id) == ["copy", "paste", "undo", "switchApp", "search", "save", buildId])

    // Duplicate key rejected without sending a write
    let writesBeforeDup = host.writes.count
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyB")
    editor.name = "Build 2"
    editor.nameEdited = true
    #expect(!phone.saveDraft())
    #expect(editor.validationError == .duplicate && host.writes.count == writesBeforeDup)

    // Edit preset with unchanged key + default name only unpins without converting to custom
    let saveItem = try #require(phone.groups.hand.first(where: { $0.id == "save" }))
    phone.startEditing(saveItem, title: "Save")
    editor.atHand = false
    #expect(phone.saveDraft(presetTitle: { $0 == "save" ? "Save" : nil }))
    try await wait { phone.isReady && phone.handItems.map(\.id) == ["search"] }
    #expect(!phone.items.contains(where: { $0.id == "save" && $0.isOff }))

    // Edit preset's name converts it to custom + marks preset off while preserving At hand
    let searchItem = try #require(phone.groups.hand.first(where: { $0.id == "search" }))
    phone.startEditing(searchItem, title: "Spotlight")
    editor.name = "Quick find"
    #expect(phone.saveDraft(presetTitle: { $0 == "search" ? "Spotlight" : nil }))
    try await wait { phone.isReady && phone.items.contains(where: { $0.id == "search" && $0.isOff }) }
    #expect(phone.handItems.count == 1 && phone.handItems[0].name == "Quick find")

    // Delete preset marks it off; re-adding its key without changing name restores & pins it
    phone.delete("copy")
    try await wait { phone.isReady && phone.items.contains(where: { $0.id == "copy" && $0.isOff }) }
    #expect(!phone.groups.all.contains(where: { $0.id == "copy" }))
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyC")
    editor.name = "Copy"
    editor.nameEdited = false
    editor.atHand = true
    #expect(phone.saveDraft())
    try await wait { phone.isReady && phone.handItems.map(\.id).contains("copy") }
    #expect(!phone.items.contains(where: { $0.id == "copy" && $0.isOff }))

    // Unpinning a preset removes its override; deleting a custom removes it completely
    phone.unpin("copy")
    try await wait { phone.isReady && !phone.items.contains(where: { $0.id == "copy" }) }
    phone.delete(buildId)
    try await wait { phone.isReady && !phone.items.contains(where: { $0.id == buildId }) }
  }

  @Test func unchangedPresetSaveWritesNothingAndWindowsStartMenuSupportsCustomEditAndRestore() async throws {
    let host = ShortcutComputer(["windows": []])
    let phone = viewer(host, mac: false)
    defer { phone.stop() }
    phone.openEditor()
    try await wait { phone.isReady }
    let startMenu = try #require(phone.groups.others.first(where: { $0.id == "startMenu" }))
    let editor = try #require(phone.editor)

    // Opening a preset and saving with unchanged key, name, and atHand writes nothing (noWrite).
    phone.startEditing(startMenu, title: "Start menu")
    #expect(phone.saveDraft(presetTitle: { $0 == "startMenu" ? "Start menu" : nil }))
    #expect(host.writes.isEmpty && editor.mode == .list && phone.items.isEmpty)

    // Toggling only atHand pins the preset without converting it to custom.
    phone.startEditing(startMenu, title: "Start menu")
    editor.atHand = true
    #expect(phone.saveDraft(presetTitle: { $0 == "startMenu" ? "Start menu" : nil }))
    try await wait { phone.isReady && phone.handItems.map(\.id) == ["startMenu"] }
    #expect(phone.items == [RemoteDesktopShortcut.preset("startMenu", isMac: false, hand: true)!])

    // Re-adding a preset already at hand fails with .duplicate without writing.
    let writesAfterPin = host.writes.count
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.name = "Start menu"
    editor.nameEdited = false
    editor.atHand = true
    #expect(!phone.saveDraft())
    #expect(editor.validationError == .duplicate && host.writes.count == writesAfterPin)

    // Adding an existing Others preset with atHand = false also fails with .duplicate.
    phone.startAdding()
    editor.draft.toggle(.ctrl)
    editor.draft.select("KeyV")
    editor.name = "Paste"
    editor.nameEdited = false
    editor.atHand = false
    #expect(!phone.saveDraft())
    #expect(editor.validationError == .duplicate && host.writes.count == writesAfterPin)

    // Renaming startMenu on Windows converts it to a custom bare-Win shortcut + startMenu off.
    let pinnedStart = try #require(phone.groups.hand.first(where: { $0.id == "startMenu" }))
    phone.startEditing(pinnedStart, title: "Start menu")
    editor.name = "我的菜单"
    editor.nameEdited = true
    #expect(phone.saveDraft(presetTitle: { $0 == "startMenu" ? "Start menu" : nil }))
    try await wait { phone.isReady && phone.items.contains(where: { $0.id == "startMenu" && $0.isOff }) }
    let renamed = try #require(phone.handItems.first)
    #expect(renamed.isCustom && renamed.name == "我的菜单" && renamed.key(isMac: false) == .init(code: "MetaLeft"))

    // Deleting custom bare-Win then adding bare Win with unchanged name restores startMenu.
    phone.delete(renamed.id)
    try await wait { phone.isReady && phone.handItems.isEmpty }
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.name = "Start menu"
    editor.nameEdited = false
    editor.atHand = false
    #expect(phone.saveDraft())
    try await wait { phone.isReady && phone.items.isEmpty }
  }

  @Test func oldComputersKeepSeparateLocalEditsUntilTheyOfferSharedSettings() async throws {
    let host = ShortcutComputer(nil)
    let secondHost = ShortcutComputer(nil)
    let first = viewer(host)
    let second = viewer(secondHost, id: "two")
    try await wait { first.isReady && second.isReady }
    #expect(first.items.isEmpty && second.items.isEmpty)
    first.replace([copy])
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
    #expect(reopened.items == [copy] && other.items == [save, copy])
    #expect(host.writes.isEmpty && secondHost.writes.isEmpty)
    host.shortcuts = [:]
    host.broadcast()
    try await wait { reopened.items.isEmpty }
    reopened.replace([copy])
    try await wait { !reopened.isSaving && host.writes.count == 1 }
    #expect(other.items == [save, copy])
  }

  @Test func localShortcutsSeparateAccountsAndSignedOutUse() async throws {
    let host = ShortcutComputer(nil)
    let custom = try #require(
      RemoteDesktopShortcut.custom(id: "u-abcdefgh", name: "Build", key: .init(code: "F6"), hand: true))
    var account: String? = "a"
    func open() async throws -> RemoteDesktopShortcutStore {
      let store = viewer(host, account: { account })
      try await wait { store.isReady }
      return store
    }
    let first = try await open()
    first.replace([custom])
    account = "b"
    #expect(!first.isReady && first.handItems.isEmpty)
    first.replace([copy])
    first.stop()
    let second = try await open()
    #expect(second.items.isEmpty)
    second.replace([copy])
    second.stop()
    account = nil
    let guest = try await open()
    #expect(guest.items.isEmpty)
    guest.replace([save])
    guest.stop()
    let cases: [(String?, [RemoteDesktopShortcut])] = [("a", [custom]), ("b", [copy]), (nil, [save])]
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
      #expect(other.items.isEmpty)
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
    #expect(old.handItems.isEmpty && next.items == [save])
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
    try await wait { host.waiting && tablet.isReady && tablet.items == [copy] }
    tablet.replace([save])
    try await wait { tablet.isReady && tablet.items == [save] && host.writes.count == 2 }
    host.resume()
    try await wait { phone.isReady && phone.items == [save] }
    #expect(tablet.items == [save] && host.shortcuts == ["mac": [save.json]])
  }

  @Test func oneEditAtATimeKeepsTheConfirmedTableUntilTheReply() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([copy, save])
    try await wait { host.waiting }
    phone.replace([])
    phone.replace([save, copy])
    #expect(phone.isSaving && !phone.isReady && phone.items == [copy])
    #expect(phone.handItems.isEmpty && host.writes.count == 1 && host.reads == 1)
    host.shortcuts = ["mac": [save.json]]
    host.broadcast(["type": "settings.changed"])
    host.resume()
    try await wait { phone.isReady && phone.items == [save] }
    #expect(host.writes.count == 1 && host.reads >= 2)
  }

  @Test(arguments: [false, true])
  func reopeningTheViewerWaitsForItsWindowsWrite(fails: Bool) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let window = RemoteDesktopShortcutStore.Window()
    let first = viewer(host, window: window)
    defer { host.resume() }
    try await wait { first.isReady }
    if fails { host.rejectHeldWrite = true } else { host.hold = "settings.update" }
    first.replace([save])
    try await wait { host.waiting }
    first.stop()
    let next = viewer(host, window: window)
    defer { next.stop() }
    await Task.yield()
    #expect(next.isReading && !next.isReady && host.reads == 1)
    host.resume()
    try await wait { next.isReady }
    #expect(next.items == (fails ? [copy] : [save]))
    #expect(next.failure == nil && host.writes.count == 1 && host.reads == 2)
  }

  @Test(arguments: [false, true])
  func foregroundOrSettingsDuringAFailedWriteWaitsAndPreservesTheError(foreground: Bool) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.rejectHeldWrite = true
    phone.replace([save])
    try await wait { host.waiting }
    host.shortcuts = ["mac": []]
    if foreground { phone.foregrounded() } else { host.broadcast(["type": "settings.changed"]) }
    try await wait { phone.isReading }
    #expect(host.reads == 1 && phone.isSaving && phone.items == [copy])
    host.resume()
    try await wait { phone.isReady }
    #expect(phone.failure == .save && phone.items.isEmpty && host.reads == 2)
    phone.foregrounded()
    try await wait { phone.isReady && host.reads == 3 }
    #expect(phone.failure == .save && host.writes.count == 1)
  }

  @Test(arguments: ["session.closed", "remoteDesktop.closed", "streams", "offline"])
  func losingTheViewerClosesTheEditorAndFinishesTheWrite(ending: String) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    if ending != "streams" && ending != "offline" { phone.startAdding() }
    editor.name = "Half"
    phone.foregrounded()
    try await wait { phone.isReady }
    #expect(phone.editor === editor && editor.name == "Half")
    host.hold = "settings.update"
    phone.replace([save])
    try await wait { host.waiting }
    switch ending {
    case "offline":
      phone.setConnected(false)
    case "remoteDesktop.closed":
      var buffer = RemoteDesktopOpenEventBuffer()
      _ = buffer.resolve(viewerId: "current")
      for id in ["other", "current"] {
        let event = try RemoteDesktopEvent(json: [
          "type": "remoteDesktop.closed", "viewerId": .string(id), "reason": "kicked_by_owner",
        ])
        if let selected = buffer.push(event) { phone.receive(selected, viewerId: "current") }
        if id == "other" { #expect(phone.editor === editor) }
      }
    default:
      let setup = await Setup()
      defer { try? FileManager.default.removeItem(at: setup.store.file) }
      let desktop = FakeDesktop(key: setup.host.key)
      let channel = setup.channel(connect: { _ in desktop.connect() })
      let lane = try await ClientDataLane.dial(via: channel)
      let session = RemoteDesktopBinarySession.attach(lane: lane, params: .init(mode: .control))
      var switched = false
      let reader = Task {
        for await event in session.events {
          phone.receive(event)
          if case .control(.displaysChanged) = event { switched = true }
        }
      }
      defer {
        reader.cancel()
        session.close()
        lane.close()
      }
      try await wait { session.canSendShortcuts }
      try await desktop.say(["type": "notice", "code": "display_asleep"])
      try await desktop.say(["type": "displays.changed", "displays": [], "activeDisplayIndex": 1])
      try await wait { switched }
      #expect(phone.editor === editor)
      if ending == "streams" {
        desktop.closeStreams()
      } else {
        let id = try #require(session.viewerIds.last)
        try await desktop.say(["type": "session.closed", "viewerId": .string(id), "reason": "kicked_by_owner"])
      }
      try await wait { phone.editor == nil }
      #expect(!lane.isClosed)
      await channel.stop()
    }
    #expect(phone.editor == nil && phone.isSaving)
    host.resume()
    try await wait { !phone.isSaving }
    #expect(host.writes.count == 1 && host.shortcuts == ["mac": [save.json]])
  }

  @Test func quietWelcomeKeepsTheEditorAndWaitsForTheFailedWrite() async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.store.file) }
    await setup.host.speak(3)
    var timing = fastTiming
    timing.hostSilence = .milliseconds(50)
    timing.returning = .milliseconds(300)
    timing.reconnecting = .seconds(1)
    let channel = setup.channel(timing: timing)
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected && $0.features.count == 1 }
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = RemoteDesktopShortcutStore(client: .init(channel: host)) {
      .init(instanceKey: "site", accountID: nil, hostID: "one", hostIsMacOS: true, connection: recorder.features.count)
    }
    defer {
      host.resume()
      phone.stop()
    }
    phone.start(events: host.events(), connected: true)
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    editor.name = "Half"
    editor.draft.select("KeyC")
    let reads = host.reads
    host.rejectHeldWrite = true
    phone.replace([save])
    try await wait { host.waiting }
    try await waitFor { await setup.host.pings >= 1 }
    await channel.setForeground(false)
    await setup.host.silence()
    try await Task.sleep(for: .milliseconds(80))
    await channel.setForeground(true)
    try await recorder.until { $0.features.count == 2 }
    #expect(recorder.states == [.connecting, .connected] && recorder.resumes == 0)
    #expect(!phone.isCurrent)
    let kept = phone.updateScope()
    #expect(kept && phone.isReading && !phone.isReady && host.reads == reads)
    host.shortcuts = ["mac": []]
    host.resume()
    try await wait { phone.isReady }
    #expect(phone.editor === editor && editor.name == "Half" && editor.draft.code == "KeyC")
    #expect(phone.failure == .save && phone.items.isEmpty)
    #expect(host.reads == reads + 1 && host.writes.count == 1 && host.subscriptions == 1)
    await channel.stop()
  }

  @Test func failedWriteCanArriveBeforeTheViewNoticesTheNewConnection() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    var generation = 1
    let phone = RemoteDesktopShortcutStore(client: .init(channel: host)) {
      .init(instanceKey: "site", accountID: nil, hostID: "one", hostIsMacOS: true, connection: generation)
    }
    defer {
      host.resume()
      phone.stop()
    }
    phone.start(events: host.events(), connected: true)
    try await wait { phone.isReady }
    host.rejectHeldWrite = true
    phone.replace([save])
    try await wait { host.waiting }
    generation += 1
    host.resume()
    try await wait { !phone.isSaving }
    #expect(phone.failure == .save && !phone.isReady)
    let kept = phone.updateScope()
    try await wait { phone.isReady }
    #expect(kept && phone.failure == .save && host.reads == 2 && host.writes.count == 1)
  }

  @Test(arguments: ["account", "host", "unpaired", "platform", "signIn"])
  func quietWelcomeReplacesTheOldReadButIdentityChangesCloseTheEditor(change: String) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    var generation = 1
    var changed = false
    let owner = NSObject()
    let another = NSObject()
    let phone = RemoteDesktopShortcutStore(client: .init(channel: host)) {
      if changed && change == "unpaired" { return nil }
      return .init(
        instanceKey: "site", accountID: changed && change == "account" ? "new" : "old",
        hostID: changed && change == "host" ? "two" : "one", hostIsMacOS: !changed || change != "platform",
        connection: generation, owner: ObjectIdentifier(changed && change == "signIn" ? another : owner))
    }
    defer {
      host.resume()
      phone.stop()
    }
    phone.start(events: host.events(), connected: true)
    host.hold = "settings.get"
    phone.openEditor()
    try await wait { host.waiting }
    let editor = try #require(phone.editor)
    generation += 1
    host.shortcuts = ["mac": [save.json]]
    let kept = phone.updateScope()
    try await wait { phone.isReady }
    host.resume()
    await Task.yield()
    #expect(kept && phone.editor === editor && phone.items == [save])
    changed = true
    let reused = phone.updateScope()
    #expect(!reused && phone.editor == nil && !phone.isReady)
  }

  @Test func settingsNoticesOnlyInvalidateEvenWithMissingOrStaleContents() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer { phone.stop() }
    try await wait { phone.isReady }
    host.shortcuts = ["mac": [save.json]]
    host.broadcast(["type": "settings.changed", "settings": ["remoteDesktop": ["shortcuts": ["mac": []]]]])
    try await wait { phone.isReady && phone.items == [save] }
    host.shortcuts = ["mac": []]
    host.broadcast(["type": "settings.changed"])
    try await wait { phone.isReady && phone.items.isEmpty }
    #expect(host.reads == 3 && host.writes.isEmpty)
  }

  @Test(arguments: [true, false])
  func channelResumeDeliversTheShortcutWriteExactlyOnce(alreadyRead: Bool) async throws {
    let setup = await Setup()
    defer { try? FileManager.default.removeItem(at: setup.store.file) }
    let applied = Mutex<[JSONValue]>([])
    await setup.host.speak(2)
    await setup.host.onRequest { method, params, _ in
      guard method == "settings.get" || method == "settings.update" else { return nil }
      if method == "settings.update", let edit = params["patch"]?["remoteDesktop"]?["shortcuts"]?["mac"] {
        applied.withLock { $0.append(edit) }
      }
      let list: JSONValue = applied.withLock { $0.last ?? [] }
      return .success(["remoteDesktop": ["shortcuts": ["mac": list]]])
    }
    let channel = setup.channel()
    let recorder = Recorder(channel.messages())
    try await recorder.until { $0.states.last == .connected }
    let phone = RemoteDesktopShortcutStore(client: .init(channel: channel)) {
      .init(instanceKey: "site", accountID: nil, hostID: "one", hostIsMacOS: true)
    }
    defer { phone.stop() }
    phone.start(events: AsyncStream { $0.finish() }, connected: true)
    try await wait { phone.isReady }
    await setup.host.mute(alreadyRead)
    await setup.host.deafen(!alreadyRead)
    phone.replace([save])
    if alreadyRead {
      try await wait { applied.withLock { $0.count == 1 } }
    } else {
      try await waitFor { await setup.host.unheard.contains { $0["method"] == "settings.update" } }
    }
    phone.setConnected(false)
    await setup.host.mute(false)
    await setup.host.deafen(false)
    await setup.host.drop()
    try await recorder.until { $0.resumes == 1 }
    phone.setConnected(true)
    try await wait { phone.isReady }
    let writes = applied.withLock { $0 }
    #expect(writes == [JSONValue.array([save.json])])
    #expect(phone.items == [save] && phone.failure == nil)
    await channel.stop()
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
    try await wait { phone.isReady && host.reads == 3 }
    #expect(phone.items == [copy] && host.writes.isEmpty)
  }

  @Test func reconnectCannotSendADeletedShortcutWhileSettingsArePending() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    #expect(phone.handItems.isEmpty)
    try await wait { phone.isReady }
    #expect(phone.handItems == [save])
    phone.setConnected(false)
    host.shortcuts = ["mac": []]
    host.hold = "settings.get"
    phone.setConnected(true)
    try await wait { host.waiting }
    #expect(phone.handItems.isEmpty)
    host.resume()
    try await wait { phone.isReady }
    #expect(!phone.handItems.contains(save))
    host.shortcuts = ["mac": [copy.json]]
    host.broadcast()
    try await wait { phone.handItems == [copy] }
    phone.stop()
    #expect(phone.handItems.isEmpty)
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
    func show(_ visible: Bool) {
      phone.setVisible(visible, events: host.events(), connected: true)
    }
    show(false)
    phone.foregrounded()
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
    #expect(host.subscriptions == 2 && host.reads == 2 && phone.failure == nil)
  }

  @Test func unknownOwnerAndChangedConnectionCannotEdit() async throws {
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
    unknown.openEditor()
    #expect(unknown.editor != nil && unknown.editorPage == .retry)
    #expect(unknown.failure == .read)
    unknown.reload()
    #expect(unknown.editorPage == .retry && unknown.failure == .read)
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
    #expect(!next.isCurrent && next.handItems.isEmpty && host.writes.count == 1)
  }

  @Test(arguments: ["settings", "foreground", "retry"])
  func readingSettingsKeepsTheActiveComposerForm(trigger: String) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    #expect(phone.editorPage == .list)
    phone.startAdding()
    #expect(phone.editorPage == .composer)
    editor.draft.toggle(.meta)
    editor.draft.select("KeyK")
    editor.name = "File"
    editor.nameEdited = true
    editor.atHand = true
    let original = try #require(phone.draftKey)
    host.shortcuts = ["mac": [save.json]]
    host.hold = "settings.get"
    if trigger == "retry" { host.refuse = host.hold }
    if trigger == "foreground" { phone.foregrounded() } else { host.broadcast() }
    try await wait { host.waiting }
    #expect(phone.isReading && phone.editorPage == .composer && phone.draftKey == nil)
    #expect(!phone.saveDraft())
    #expect(host.writes.isEmpty && editor.isComposing)
    #expect(editor.name == "File" && editor.draft.key(isMac: true) == original)
    host.resume()
    if trigger == "retry" {
      try await wait { phone.failure == .read }
      #expect(phone.editorPage == .composer && phone.draftKey == nil)
      host.refuse = nil
      phone.reload()
      #expect(phone.editorPage == .composer && phone.draftKey == nil)
    }
    try await wait { phone.isReady }
    #expect(phone.editor === editor && phone.editorPage == .composer && phone.items == [save])
    let key = try #require(phone.draftKey)
    #expect(phone.saveDraft())
    try await wait { phone.isReady && phone.items.count == 2 }
    #expect(phone.items.first == save && phone.items.last?.name == "File")
    #expect(phone.items.last?.key(isMac: true) == key && host.writes.count == 1)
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
    #expect(phone.isReading && !phone.isReady && phone.handItems.isEmpty)
    phone.replace([])
    host.resume()
    try await wait { phone.isReady }
    #expect(phone.items == [save] && host.writes.isEmpty)
  }

  @Test(arguments: [true, false])
  func failedWriteMustReadAgainBeforeEditing(readFails: Bool) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.rejectHeldWrite = true
    phone.replace([save])
    try await wait { host.waiting }
    host.shortcuts = ["mac": []]
    if readFails { host.refuse = "settings.get" }
    host.resume()
    try await wait { !phone.isReading && !phone.isSaving }
    #expect(host.reads == 2 && host.writes.count == 1)
    if readFails {
      #expect(phone.failure == .read && !phone.isReady && phone.handItems.isEmpty)
      phone.replace([save])
      #expect(!phone.isSaving && host.writes.count == 1)
      host.refuse = nil
      phone.reload()
      try await wait { phone.isReady }
      #expect(phone.failure == nil && phone.items.isEmpty && host.reads == 3)
    } else {
      #expect(phone.failure == .save && phone.isReady && phone.items.isEmpty)
    }
  }

  @Test func foregroundDuringSaveUsesTheNewTableAfterTheReply() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.hold = "settings.update"
    phone.replace([save])
    try await wait { host.waiting }
    phone.foregrounded()
    #expect(phone.isSaving && phone.isReading && host.reads == 1)
    host.shortcuts = ["mac": [copy.json, save.json]]
    host.resume()
    try await wait { phone.isReady && phone.items == [copy, save] }
    #expect(host.writes.count == 1 && phone.failure == nil)
  }

  @Test func failedWriteKeepsTheConfirmedTableAndNeverResends() async throws {
    let host = ShortcutComputer(["mac": [save.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    try await wait { phone.isReady }
    host.rejectHeldWrite = true
    phone.replace([copy])
    try await wait { host.waiting }
    phone.replace([])
    host.resume()
    try await wait { !phone.isSaving && phone.isReady }
    #expect(phone.items == [save] && phone.failure == .save)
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
    try await wait { phone.failure == .read }
    phone.replace([])
    #expect(!phone.isReady && host.writes.isEmpty && phone.handItems.isEmpty)
    host.refuse = "settings.update"
    phone.reload()
    #expect(phone.isReading && phone.failure == nil)
    try await wait { phone.isReady }
    phone.replace([copy])
    try await wait { phone.failure == .save && phone.isReady }
    #expect(phone.items == [save] && host.writes.count == 1)
    let old = viewer(ShortcutComputer(nil))
    defer { old.stop() }
    try await wait { old.isReady }
    #expect(old.items.isEmpty)
  }

  @Test func cannotManageBlocksWritesOnNewAndLegacyHosts() async throws {
    let modernHost = ShortcutComputer(["mac": [copy.json]])
    let modern = viewer(modernHost)
    modern.canManage = { false }
    defer { modern.stop() }
    try await wait { modern.isReady }

    modern.openEditor()
    #expect(modern.editor == nil)
    let modernError: RemoteDesktopShortcutList.EditError? =
      if case .failure(let error) = modern.apply(.pin(id: "paste")) { error } else { nil }
    #expect(modernError == .invalid)
    modern.replace([save])
    #expect(!modern.isSaving && modern.failure == nil && modern.items == [copy] && modernHost.writes.isEmpty)

    let legacyHost = ShortcutComputer(nil)
    let defaults = try #require(UserDefaults(suiteName: domain))
    let legacy = viewer(legacyHost, id: "legacy")
    defer { legacy.stop() }
    try await wait { legacy.isReady }
    legacy.replace([copy])
    #expect(legacy.items == [copy])
    let storedBefore = defaults.dictionaryRepresentation().filter { $0.key.hasPrefix("remoteDesktop.shortcuts.") }
    #expect(!storedBefore.isEmpty)

    legacy.canManage = { false }
    legacy.openEditor()
    #expect(legacy.editor == nil)
    let legacyError: RemoteDesktopShortcutList.EditError? =
      if case .failure(let error) = legacy.apply(.pin(id: "paste")) { error } else { nil }
    #expect(legacyError == .invalid)
    legacy.replace([save])
    let storedAfter = defaults.dictionaryRepresentation().filter { $0.key.hasPrefix("remoteDesktop.shortcuts.") }
    #expect(legacy.items == [copy] && legacy.failure == nil)
    #expect(storedBefore.keys == storedAfter.keys)
    for (key, value) in storedBefore {
      #expect((storedAfter[key] as? Data) == (value as? Data))
    }
  }

  @Test func losingManagePermissionWhileAddingBlocksSaveDraft() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    var manageable = true
    let phone = viewer(host)
    phone.canManage = { manageable }
    defer { phone.stop() }

    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyB")
    editor.name = "Build"
    editor.nameEdited = true

    manageable = false
    let saved = phone.saveDraft()
    #expect(!saved)
    #expect(editor.mode == .add && editor.validationError == nil)
    #expect(!phone.isSaving && phone.failure == nil && phone.items == [copy] && host.writes.isEmpty)

    // Blocked startAdding / startEditing leave the current editor mode untouched.
    editor.mode = .list
    phone.startAdding()
    #expect(editor.mode == .list)
    phone.startEditing(copy, title: "Copy")
    #expect(editor.mode == .list)
  }

  @Test func editingCustomShortcutWithDifferentModifierOrderDoesNotWrite() async throws {
    let named = try #require(
      RemoteDesktopShortcut.custom(
        id: "u-1234abcd", name: "Build", key: .init(code: "KeyS", modifiers: [.shift, .meta]), hand: true,
        isMac: false))
    let unnamed = try #require(
      RemoteDesktopShortcut.custom(
        id: "u-5678ef01", name: nil, key: .init(code: "KeyK", modifiers: [.shift, .ctrl]), hand: false,
        isMac: false))
    let host = ShortcutComputer(["windows": [named.json, unnamed.json]])
    let phone = viewer(host, mac: false)
    defer { phone.stop() }

    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    #expect(phone.items == [named, unnamed])

    // Opening and saving without changing name, key, or At hand sends no write despite modifier reordering.
    phone.startEditing(named, title: "Build")
    #expect(phone.draftKey == .init(code: "KeyS", modifiers: [.meta, .shift]))
    let savedNamed = phone.saveDraft()
    #expect(savedNamed && editor.mode == .list && !phone.isSaving && host.writes.isEmpty)
    #expect(phone.items == [named, unnamed])

    phone.startEditing(unnamed, title: "")
    #expect(phone.draftKey == .init(code: "KeyK", modifiers: [.ctrl, .shift]))
    let savedUnnamed = phone.saveDraft()
    #expect(savedUnnamed && editor.mode == .list && !phone.isSaving && host.writes.isEmpty)
    #expect(phone.items == [named, unnamed])

    // Changing only At hand still writes the pin change and waits for confirmation before leaving the composer.
    phone.startEditing(unnamed, title: "")
    editor.atHand = true
    let pinnedUnnamed = phone.saveDraft()
    #expect(pinnedUnnamed && editor.isComposing)
    try await wait { phone.isReady && host.writes.count == 1 }
    #expect(editor.mode == .list)
    #expect(phone.handItems.map(\.id) == ["u-1234abcd", "u-5678ef01"])
  }

  @Test func saveDraftWaitsForHostReplyAndStaysOnComposerOnFailure() async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)

    // 1. Save succeeds only after the host replies; double-tapping sends only one write.
    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyB")
    editor.name = "Build"
    editor.nameEdited = true
    editor.atHand = true
    host.hold = "settings.update"
    #expect(phone.saveDraft())
    #expect(phone.isSaving && editor.mode == .add && phone.editorPage == .composer)
    #expect(!phone.saveDraft())
    try await wait { host.waiting }
    #expect(host.writes.count == 1 && editor.mode == .add && editor.name == "Build")
    host.resume()
    try await wait { phone.isReady }
    #expect(editor.mode == .list && !editor.saveError && phone.handItems.contains(where: { $0.name == "Build" }))

    // 2. Save failure keeps the draft open with saveError, and retrying succeeds.
    phone.startAdding()
    editor.draft.toggle(.shift)
    editor.draft.toggle(.meta)
    editor.draft.select("KeyK")
    editor.name = "Deploy"
    editor.nameEdited = true
    editor.atHand = false
    host.rejectHeldWrite = true
    #expect(phone.saveDraft())
    try await wait { host.waiting }
    #expect(phone.isSaving && editor.mode == .add)
    host.resume()
    try await wait { phone.isReady }
    #expect(editor.mode == .add && editor.saveError && phone.failure == .save)
    #expect(editor.name == "Deploy" && editor.draft.code == "KeyK" && !editor.atHand)
    #expect(host.writes.count == 2)
    #expect(phone.saveDraft())
    try await wait { phone.isReady }
    #expect(editor.mode == .list && !editor.saveError && phone.groups.others.contains(where: { $0.name == "Deploy" }))
  }

  @Test func deleteEditingWaitsForHostReplyAndStaysOnFailure() async throws {
    let custom = try #require(
      RemoteDesktopShortcut.custom(id: "u-1234abcd", name: "Build", key: .init(code: "KeyB", modifiers: [.meta]), hand: true))
    let host = ShortcutComputer(["mac": [custom.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)
    phone.startEditing(custom, title: "Build")

    // Failed delete keeps the edit screen open with saveError, and double-tap sends only one write.
    host.rejectHeldWrite = true
    #expect(phone.deleteEditing())
    #expect(phone.isSaving && editor.editingId == custom.id)
    #expect(!phone.deleteEditing())
    try await wait { host.waiting }
    #expect(host.writes.count == 1)
    host.resume()
    try await wait { phone.isReady }
    #expect(editor.editingId == custom.id && editor.saveError && phone.failure == .save)
    #expect(phone.items == [custom])

    // Retrying delete waits until confirmed, then returns to the list.
    host.hold = "settings.update"
    #expect(phone.deleteEditing())
    try await wait { host.waiting }
    #expect(phone.isSaving && editor.editingId == custom.id && !editor.saveError)
    host.resume()
    try await wait { phone.isReady }
    #expect(editor.mode == .list && !editor.saveError && phone.items.isEmpty)
  }

  @Test func localOldHostSavesAndDeletesImmediatelyWithoutSpinning() async throws {
    let host = ShortcutComputer(nil)
    let phone = viewer(host, id: "legacy-sync")
    defer { phone.stop() }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)

    phone.startAdding()
    editor.draft.toggle(.meta)
    editor.draft.select("KeyB")
    editor.name = "LocalBuild"
    editor.nameEdited = true
    #expect(phone.saveDraft())
    #expect(!phone.isSaving && editor.mode == .list && host.writes.isEmpty)
    let created = try #require(phone.handItems.first(where: { $0.name == "LocalBuild" }))

    phone.startEditing(created, title: "LocalBuild")
    #expect(phone.deleteEditing())
    #expect(!phone.isSaving && editor.mode == .list && phone.items.isEmpty && host.writes.isEmpty)
  }

  @Test(arguments: [false, true])
  func lateSaveReplyDoesNotTouchNewEditOrReopenClosedSheet(fails: Bool) async throws {
    let host = ShortcutComputer(["mac": [copy.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let firstEditor = try #require(phone.editor)

    // 1. Cancel and open another item while save is in flight: late reply must not close or mark error on the new edit.
    phone.startAdding()
    firstEditor.draft.toggle(.meta)
    firstEditor.draft.select("KeyB")
    firstEditor.name = "First"
    firstEditor.nameEdited = true
    if fails { host.rejectHeldWrite = true } else { host.hold = "settings.update" }
    #expect(phone.saveDraft())
    try await wait { host.waiting }
    phone.cancelEditing()
    phone.startEditing(copy, title: "Copy")
    let secondToken = firstEditor.token
    host.resume()
    try await wait { phone.isReady }
    #expect(phone.editor === firstEditor && firstEditor.editingId == "copy" && firstEditor.token == secondToken)
    #expect(!firstEditor.saveError)

    // 2. Closing the whole sheet while save is in flight lets the write finish without reopening or leaving a spinner.
    phone.startAdding()
    firstEditor.draft.toggle(.meta)
    firstEditor.draft.select("KeyG")
    firstEditor.name = "Second"
    firstEditor.nameEdited = true
    if fails { host.rejectHeldWrite = true } else { host.hold = "settings.update" }
    #expect(phone.saveDraft())
    try await wait { host.waiting }
    phone.editor = nil
    host.resume()
    try await wait { !phone.isSaving && phone.isReady }
    #expect(phone.editor == nil && !phone.isSaving)
    #expect(host.writes.count == 2)
  }

  @Test func savingShortcutDeletedElsewhereNotifiesThenAddsAsNewWithFullAndDuplicateChecks() async throws {
    let original = try #require(
      RemoteDesktopShortcut.custom(
        id: "u-1234abcd", name: "Build", key: .init(code: "KeyB", modifiers: [.meta]), hand: true))
    let host = ShortcutComputer(["mac": [original.json]])
    let phone = viewer(host)
    defer {
      host.resume()
      phone.stop()
    }
    phone.openEditor()
    try await wait { phone.isReady }
    let editor = try #require(phone.editor)

    // 1. Another device deletes the item being edited; first Save warns and keeps the draft.
    phone.startEditing(original, title: "Build")
    editor.name = "Build App"
    editor.nameEdited = true
    host.shortcuts = ["mac": []]
    host.broadcast()
    try await wait { phone.isReady && phone.items.isEmpty }
    #expect(!phone.saveDraft())
    #expect(editor.deletedElsewhere && editor.showDeletedNotice && editor.validationError == nil)
    #expect(editor.name == "Build App" && editor.draft.code == "KeyB" && editor.atHand)
    #expect(host.writes.isEmpty)

    // Second Save follows the Add path and saves as a new custom shortcut after host confirmation.
    host.hold = "settings.update"
    #expect(phone.saveDraft())
    #expect(phone.isSaving && !editor.showDeletedNotice)
    try await wait { host.waiting }
    host.resume()
    try await wait { phone.isReady }
    #expect(editor.mode == .list && !editor.deletedElsewhere)
    let added = try #require(phone.handItems.first(where: { $0.name == "Build App" }))
    #expect(added.key(isMac: true) == .init(code: "KeyB", modifiers: [.meta]))

    // 2. Deleted elsewhere + another device took the same key -> second Save reports .duplicate.
    phone.startEditing(added, title: "Build App")
    let collider = try #require(
      RemoteDesktopShortcut.custom(
        id: "u-9999aaaa", name: "Other", key: .init(code: "KeyB", modifiers: [.meta]), hand: true))
    host.shortcuts = ["mac": [collider.json]]
    host.broadcast()
    try await wait { phone.isReady && phone.items == [collider] }
    #expect(!phone.saveDraft())
    #expect(editor.deletedElsewhere && editor.showDeletedNotice)
    #expect(!phone.saveDraft())
    #expect(!editor.showDeletedNotice && editor.validationError == .duplicate && editor.name == "Build App")

    // 3. Deleted elsewhere + list filled to 50 -> second Save reports .full.
    let target = try #require(
      RemoteDesktopShortcut.custom(
        id: "u-8888bbbb", name: "Target", key: .init(code: "KeyG", modifiers: [.meta]), hand: true))
    host.shortcuts = ["mac": [target.json]]
    host.broadcast()
    try await wait { phone.isReady && phone.items == [target] }
    phone.startEditing(target, title: "Target")
    let needed = RemoteDesktopShortcut.limit - RemoteDesktopShortcut.presets(isMac: true).count
    var filler: [JSONValue] = []
    for i in 0..<needed {
      let code = "F\((i % 24) + 1)"
      let mods: [RemoteDesktopModifier] = i < 24 ? [.ctrl] : [.alt, .ctrl]
      let item = try #require(
        RemoteDesktopShortcut.custom(
          id: String(format: "u-%08d", i), name: "K\(i)", key: .init(code: code, modifiers: mods), hand: false))
      filler.append(item.json)
    }
    host.shortcuts = ["mac": .array(filler)]
    host.broadcast()
    try await wait { phone.isReady && phone.groups.isFull }
    #expect(!phone.saveDraft())
    #expect(editor.deletedElsewhere && editor.showDeletedNotice)
    #expect(!phone.saveDraft())
    #expect(!editor.showDeletedNotice && editor.validationError == .full && editor.name == "Target")
  }
}
