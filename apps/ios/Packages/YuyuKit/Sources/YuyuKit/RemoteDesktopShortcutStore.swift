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

/// Shared by this computer's viewers. A delayed failure can outlive the sheet that made the edit.
/// Keep only the latest unconfirmed order per owner in memory. Never replay it automatically.
@MainActor @Observable public final class RemoteDesktopShortcutEdits {
  fileprivate struct Order {
    let id = UUID()
    let items: [RemoteDesktopShortcut]
    var failed = false
  }

  fileprivate var orders: [RemoteDesktopShortcutStore.Scope: Order] = [:]

  public init() {}
}

/// A missing shortcuts section identifies an older computer. A missing platform in a present
/// section uses the five defaults, and an empty list is a deliberate choice.
@MainActor @Observable public final class RemoteDesktopShortcutStore {
  public struct Scope: Hashable, Sendable {
    private let instanceKey: String
    private let accountID: String?
    private let hostID: String
    fileprivate let platform: String

    public init(instanceKey: String, accountID: String?, hostID: String, hostIsMacOS: Bool) {
      self.instanceKey = instanceKey
      self.accountID = accountID
      self.hostID = hostID
      platform = hostIsMacOS ? "mac" : "windows"
    }

    // Never adopt a list saved without an owner. Components cannot contain the separator.
    fileprivate var localKey: String {
      func encode(_ value: String) -> String { Data(value.utf8).base64EncodedString() }
      let owner = accountID.map { "user-" + encode($0) } ?? "signed-out"
      return ["remoteDesktop.shortcuts.v2", encode(instanceKey), owner, encode(hostID), platform].joined(separator: ".")
    }
  }

  public private(set) var items = RemoteDesktopShortcut.defaults
  private var loaded = false
  public var isCurrent: Bool { scope == currentScope() }
  public var isReady: Bool { loaded && isCurrent }
  /// An unconfirmed order must not dispatch a shortcut another viewer may have removed.
  public var activeItems: [RemoteDesktopShortcut] { isReady ? items : [] }
  public var isSaving: Bool { writer != nil }
  @ObservationIgnored public var onFailure: ((any Error) -> Void)?

  private let client: HostClient
  private let scope: Scope
  private let currentScope: () -> Scope
  private let defaults: UserDefaults
  private var connected = false
  private var local = false
  private var confirmed = RemoteDesktopShortcut.defaults
  private var revision = 0
  private let edits: RemoteDesktopShortcutEdits
  private var pending: RemoteDesktopShortcutEdits.Order?
  private var latest: UUID?
  private var writer: Task<Void, Never>?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var observer: Task<Void, Never>?

  public init(
    client: HostClient, defaults: UserDefaults = .standard, edits: RemoteDesktopShortcutEdits = .init(),
    scope: @escaping () -> Scope
  ) {
    self.edits = edits
    self.client = client
    self.defaults = defaults
    self.scope = scope()
    currentScope = scope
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
        guard self.connected, isCurrent, event["type"] == "settings.changed", let settings = event["settings"],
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
    loaded = false
  }

  public func setConnected(_ connected: Bool) {
    guard self.connected != connected else { return }
    self.connected = connected
    reader?.cancel()
    loaded = false
    if connected {
      reload()
    } else {
      // The next connection may see edits from another viewer. Never replay a queued order.
      if let latest { failed(latest) }
      writer?.cancel()
      writer = nil
      pending = nil
      items = confirmed
    }
  }

  public func reload() {
    guard connected, isCurrent, !isSaving else { return }
    reader?.cancel()
    reader = Task { [weak self, client] in
      do {
        let settings = try await client.desktopShortcuts()
        guard !Task.isCancelled, let self, isCurrent else { return }
        if let shared = try sharedList(settings) {
          accept(shared, local: false)
        } else {
          accept(localList(), local: true)
        }
      } catch {
        if !Task.isCancelled, self?.isCurrent == true { self?.onFailure?(error) }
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

  public var unsaved: [RemoteDesktopShortcut]? {
    guard isReady, !local, let order = edits.orders[scope], order.failed else { return nil }
    return order.items
  }

  public func retryUnsaved() {
    guard let unsaved else { return }
    if unsaved == items { return discardUnsaved() }
    replace(unsaved)
  }

  public func discardUnsaved() {
    guard unsaved != nil else { return }
    edits.orders[scope] = nil
  }

  private func failed(_ id: UUID) {
    guard edits.orders[scope]?.id == id else { return }
    edits.orders[scope]?.failed = true
  }

  public func replace(_ items: [RemoteDesktopShortcut]) {
    guard isReady, let next = RemoteDesktopShortcut.read(.array(items.map(\.json))), next != self.items else { return }
    reader?.cancel()
    if local {
      #if DEBUG
        if !connected { return accept(next, local: true) }
      #endif
      do {
        let data = try JSONEncoder().encode(JSONValue.array(next.map(\.json)))
        defaults.set(data, forKey: scope.localKey)
        accept(next, local: true)
      } catch {
        onFailure?(error)
      }
      return
    }
    self.items = next
    let order = RemoteDesktopShortcutEdits.Order(items: next)
    edits.orders[scope] = order
    latest = order.id
    pending = order
    guard !isSaving else { return }
    writer = Task { await save() }
  }

  // Keep one write in flight and only the latest order behind it.
  private func save() async {
    var reconcile = false
    while !Task.isCancelled, isCurrent, let order = pending {
      pending = nil
      let before = revision
      do {
        let answer = try await client.saveDesktopShortcuts(order.items, for: scope.platform)
        guard !Task.isCancelled else { return }
        guard isCurrent else { break }
        guard let shared = try sharedList(answer) else { throw invalidReply }
        // A broadcast can overtake a reply. If they disagree, ask for the current order.
        reconcile = revision != before && shared != confirmed
        if !reconcile { confirmed = shared }
        if edits.orders[scope]?.id == order.id { edits.orders[scope] = nil }
      } catch {
        guard !Task.isCancelled else { return }
        reconcile = true
        if edits.orders[scope]?.id == order.id {
          failed(order.id)
          if connected && isCurrent { onFailure?(error) }
        }
      }
    }
    guard !Task.isCancelled else { return }
    if !isCurrent, let latest { failed(latest) }
    items = confirmed
    pending = nil
    writer = nil
    if reconcile || !isReady { reload() }
  }

  private func accept(_ list: [RemoteDesktopShortcut], local: Bool) {
    revision &+= 1
    self.local = local
    confirmed = list
    if !local, let order = edits.orders[scope], order.failed, order.items == list {
      edits.orders[scope] = nil
    }
    if !isSaving { items = list }
    loaded = true
  }

  private func localList() -> [RemoteDesktopShortcut] {
    guard let data = defaults.data(forKey: scope.localKey),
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
    guard let value = shortcuts[scope.platform] else { return RemoteDesktopShortcut.defaults }
    guard let list = RemoteDesktopShortcut.read(value) else { throw invalidReply }
    return list
  }
}
