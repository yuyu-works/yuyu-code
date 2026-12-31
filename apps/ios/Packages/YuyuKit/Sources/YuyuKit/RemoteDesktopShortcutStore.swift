import Foundation
import Observation

private extension HostClient {
  // HostSettings omits the desktop section. Read just the list this viewer can edit.
  func desktopShortcuts() async throws -> JSONValue {
    try await channel.request("settings.get", .null)
  }

  func saveDesktopShortcuts(_ items: [RemoteDesktopShortcut], for platform: String) async throws -> JSONValue {
    let shortcuts: JSONValue = [platform: .array(items.map(\.json))]
    return try await channel.request("settings.update", ["patch": ["remoteDesktop": ["shortcuts": shortcuts]]])
  }
}

/// A missing shortcuts section identifies an older computer. A missing platform in a present
/// section uses the five defaults, and an empty list is a deliberate choice.
@MainActor @Observable public final class RemoteDesktopShortcutStore {
  public private(set) var items = RemoteDesktopShortcut.defaults
  public private(set) var isReady = false
  /// An unconfirmed order must not dispatch a shortcut another viewer may have removed.
  public var activeItems: [RemoteDesktopShortcut] { isReady ? items : [] }
  public var isSaving: Bool { writer != nil }
  @ObservationIgnored public var onFailure: ((any Error) -> Void)?

  private let client: HostClient
  private let platform: String
  private let defaults: UserDefaults
  private let localKey: String
  private var connected = false
  private var local = false
  private var confirmed = RemoteDesktopShortcut.defaults
  private var revision = 0
  private var pending: [RemoteDesktopShortcut]?
  private var writer: Task<Void, Never>?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var observer: Task<Void, Never>?

  public init(client: HostClient, hostID: String, hostIsMacOS: Bool, defaults: UserDefaults = .standard) {
    self.client = client
    self.defaults = defaults
    platform = hostIsMacOS ? "mac" : "windows"
    localKey = "remoteDesktop.shortcuts.\(platform).\(hostID)"
  }

  isolated deinit {
    observer?.cancel()
    reader?.cancel()
  }

  /// Subscribe before the first request so an edit made on another device cannot fall in between.
  public func start(events: AsyncStream<JSONValue>, connected: Bool) {
    stop()
    observer = Task { [weak self] in
      for await event in events {
        guard !Task.isCancelled, let self else { return }
        guard self.connected, event["type"] == "settings.changed", let settings = event["settings"],
          let shared = try? sharedList(settings)
        else { continue }
        reader?.cancel()
        accept(shared, local: false)
      }
    }
    setConnected(connected)
  }

  /// Closing the viewer must not discard its last edit. The writer finishes against its own host.
  public func stop() {
    observer?.cancel()
    observer = nil
    reader?.cancel()
    connected = false
    isReady = false
  }

  public func setConnected(_ connected: Bool) {
    guard self.connected != connected else { return }
    self.connected = connected
    reader?.cancel()
    isReady = false
    if connected {
      reload()
    } else {
      // The next connection may see edits from another viewer. Never replay a queued order.
      writer?.cancel()
      writer = nil
      pending = nil
      items = confirmed
    }
  }

  public func reload() {
    guard connected, !isSaving else { return }
    reader?.cancel()
    reader = Task { [weak self, client] in
      do {
        let settings = try await client.desktopShortcuts()
        guard !Task.isCancelled, let self else { return }
        if let shared = try sharedList(settings) {
          accept(shared, local: false)
        } else {
          accept(localList(), local: true)
        }
      } catch {
        if !Task.isCancelled { self?.onFailure?(error) }
      }
    }
  }

  #if DEBUG
    /// The gallery edits a painted computer in memory only.
    public func startGallery() {
      stop()
      accept(RemoteDesktopShortcut.defaults, local: true)
    }
  #endif

  public func replace(_ items: [RemoteDesktopShortcut]) {
    guard isReady, let next = RemoteDesktopShortcut.read(.array(items.map(\.json))), next != self.items else { return }
    reader?.cancel()
    if local {
      #if DEBUG
        if !connected { return accept(next, local: true) }
      #endif
      do {
        let data = try JSONEncoder().encode(JSONValue.array(next.map(\.json)))
        defaults.set(data, forKey: localKey)
        accept(next, local: true)
      } catch {
        onFailure?(error)
      }
      return
    }
    self.items = next
    pending = next
    guard !isSaving else { return }
    writer = Task { await save() }
  }

  // Keep one write in flight and only the latest order behind it.
  private func save() async {
    var reconcile = false
    while !Task.isCancelled, let next = pending {
      pending = nil
      let before = revision
      do {
        let answer = try await client.saveDesktopShortcuts(next, for: platform)
        guard !Task.isCancelled else { return }
        guard let shared = try sharedList(answer) else { throw invalidReply }
        // A broadcast can overtake a reply. If they disagree, ask for the current order.
        reconcile = revision != before && shared != confirmed
        if !reconcile { confirmed = shared }
      } catch {
        guard !Task.isCancelled else { return }
        reconcile = true
        if pending == nil && connected { onFailure?(error) }
      }
    }
    guard !Task.isCancelled else { return }
    items = confirmed
    writer = nil
    if reconcile || !isReady { reload() }
  }

  private func accept(_ list: [RemoteDesktopShortcut], local: Bool) {
    revision &+= 1
    self.local = local
    confirmed = list
    if !isSaving { items = list }
    isReady = true
  }

  private func localList() -> [RemoteDesktopShortcut] {
    guard let data = defaults.data(forKey: localKey),
      let json = try? JSONDecoder().decode(JSONValue.self, from: data),
      let saved = RemoteDesktopShortcut.read(json)
    else { return RemoteDesktopShortcut.defaults }
    return saved
  }

  private var invalidReply: DecodingError {
    .dataCorrupted(.init(codingPath: [], debugDescription: "Invalid desktop shortcut settings"))
  }

  private func sharedList(_ settings: JSONValue) throws -> [RemoteDesktopShortcut]? {
    guard case .object = settings else { throw invalidReply }
    guard let desktop = settings["remoteDesktop"] else { return nil }
    guard case .object = desktop else { throw invalidReply }
    guard let shortcuts = desktop["shortcuts"] else { return nil }
    guard case .object = shortcuts else { throw invalidReply }
    guard let value = shortcuts[platform] else { return RemoteDesktopShortcut.defaults }
    guard let list = RemoteDesktopShortcut.read(value) else { throw invalidReply }
    return list
  }
}
