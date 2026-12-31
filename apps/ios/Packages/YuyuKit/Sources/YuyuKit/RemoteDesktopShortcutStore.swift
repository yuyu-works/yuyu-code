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
  public struct Scope: Equatable, Sendable {
    private let instanceKey: String
    private let accountID: String?
    private let hostID: String
    fileprivate let platform: String
    // A replacement connection or sign-in invalidates outstanding work, not local preferences.
    private let connection: Int
    private let owner: ObjectIdentifier?

    public init(
      instanceKey: String, accountID: String?, hostID: String, hostIsMacOS: Bool,
      connection: Int = 0, owner: ObjectIdentifier? = nil
    ) {
      self.connection = connection
      self.owner = owner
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
  public var isCurrent: Bool { scope != nil && scope == currentScope() }
  public var isReady: Bool { loaded && isCurrent }
  /// An unconfirmed order must not dispatch a shortcut another viewer may have removed.
  public var activeItems: [RemoteDesktopShortcut] { isReady ? items : [] }
  public var isSaving: Bool { writer != nil }
  public enum Failure { case read, save }
  public private(set) var failure: Failure? {
    didSet { if let failure { onFailure?(failure) } }
  }
  @ObservationIgnored public var onFailure: ((Failure) -> Void)?

  private let client: HostClient
  private let scope: Scope?
  private let currentScope: () -> Scope?
  private let defaults: UserDefaults
  private var connected = false
  private var local = false
  private var confirmed = RemoteDesktopShortcut.defaults
  private var revision = 0
  private var pending: PendingOrder?

  // Only the order waiting behind the current write. Keep the dragged IDs so a swap
  // can be replayed without guessing which of the two keys the user picked up.
  private struct PendingOrder {
    let base: Set<String>
    var items: [RemoteDesktopShortcut]
    enum Anchor { case previous, next }
    var moved: [String: Anchor] = [:]

    func applying(to list: [RemoteDesktopShortcut]) -> [RemoteDesktopShortcut] {
      let removed = base.subtracting(items.map(\.id))
      var result = list.filter { !removed.contains($0.id) }
      for item in items where !base.contains(item.id) && !result.contains(where: { $0.id == item.id }) {
        if result.count < RemoteDesktopShortcut.limit { result.append(item) }
      }
      // Position each moved key next to a surviving neighbour. Use the incoming
      // binding, and never bring back a key removed on another device.
      let down = items.indices.filter { moved[items[$0].id] == .previous }
      let up = items.indices.reversed().filter { moved[items[$0].id] == .next }
      for index in down + up {
        guard let source = result.firstIndex(where: { $0.id == items[index].id }) else { continue }
        let key = result.remove(at: source)
        let right = items.suffix(from: index + 1).lazy.compactMap { item in
          result.firstIndex { $0.id == item.id }
        }.first
        let left = items.prefix(index).reversed().lazy.compactMap { item in
          result.firstIndex { $0.id == item.id }
        }.first
        let after = left.map { $0 + 1 }
        let destination = moved[key.id] == .previous ? (after ?? right) : (right ?? after)
        result.insert(key, at: destination ?? source)
      }
      return result
    }
  }
  private var writer: Task<Void, Never>?
  @ObservationIgnored private var reader: Task<Void, Never>?
  @ObservationIgnored private var observer: Task<Void, Never>?

  public init(client: HostClient, defaults: UserDefaults = .standard, scope: @escaping () -> Scope?) {
    self.client = client
    self.defaults = defaults
    self.scope = scope()
    currentScope = scope
  }

  isolated deinit {
    observer?.cancel()
    reader?.cancel()
  }

  /// A hidden strip needs neither a settings subscription nor a settings request.
  public func setVisible(_ visible: Bool, events: @autoclosure () -> AsyncStream<JSONValue>, connected: Bool) {
    guard visible, isCurrent else { return stop() }
    if observer == nil {
      start(events: events(), connected: connected)
    } else {
      setConnected(connected)
    }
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
    guard !connected || observer != nil else { return }
    guard self.connected != connected || (!connected && isSaving) else { return }
    self.connected = connected
    reader?.cancel()
    loaded = false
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
    #if DEBUG
      if !connected && loaded && local { return }
    #endif
    failure = nil
    readSettings()
  }

  private func readSettings() {
    loaded = false
    guard connected, isCurrent, !isSaving else { return }
    reader?.cancel()
    reader = Task { [weak self, client] in
      do {
        guard !Task.isCancelled, self?.isCurrent == true else { return }
        let settings = try await client.desktopShortcuts()
        guard !Task.isCancelled, let self, isCurrent else { return }
        if let shared = try sharedList(settings) {
          accept(shared, local: false)
        } else {
          accept(localList(), local: true)
        }
      } catch {
        if !Task.isCancelled, self?.isCurrent == true { self?.failure = .read }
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

  public func replace(_ items: [RemoteDesktopShortcut], moving: Set<String> = []) {
    guard let scope, isReady, let next = RemoteDesktopShortcut.read(.array(items.map(\.json))), next != self.items
    else { return }
    reader?.cancel()
    failure = nil
    if local {
      #if DEBUG
        if !connected { return accept(next, local: true) }
      #endif
      do {
        let data = try JSONEncoder().encode(JSONValue.array(next.map(\.json)))
        defaults.set(data, forKey: scope.localKey)
        accept(next, local: true)
      } catch {
        failure = .save
      }
      return
    }
    var order = pending ?? PendingOrder(base: Set(self.items.map(\.id)), items: next)
    order.items = next
    for id in moving {
      guard let old = self.items.firstIndex(where: { $0.id == id }), let new = next.firstIndex(where: { $0.id == id })
      else { continue }
      order.moved[id] = new > old ? .previous : .next
    }
    pending = order
    self.items = next
    guard !isSaving else { return }
    writer = Task { await save() }
  }

  // Keep one write in flight and only the latest order behind it.
  private func save() async {
    var reconcile = false
    while !Task.isCancelled, let scope, isCurrent, let next = pending {
      pending = nil
      let before = revision
      do {
        let answer = try await client.saveDesktopShortcuts(next.items, for: scope.platform)
        guard !Task.isCancelled else { return }
        guard isCurrent else { break }
        guard let shared = try sharedList(answer) else { throw invalidReply }
        // A broadcast can overtake a reply. If they disagree, ask for the current order.
        reconcile = revision != before && shared != confirmed
        if !reconcile { confirmed = shared }
      } catch {
        guard !Task.isCancelled else { return }
        reconcile = true
        pending = nil
        if connected && isCurrent { failure = .save }
        break
      }
    }
    guard !Task.isCancelled else { return }
    items = confirmed
    pending = nil
    writer = nil
    if reconcile || !isReady { readSettings() }
  }

  private func accept(_ list: [RemoteDesktopShortcut], local: Bool) {
    revision &+= 1
    self.local = local
    confirmed = list
    items = pending?.applying(to: list) ?? list
    if items == list {
      pending = nil
    } else {
      pending = PendingOrder(base: Set(list.map(\.id)), items: items, moved: pending?.moved ?? [:])
    }
    loaded = true
  }

  private func localList() -> [RemoteDesktopShortcut] {
    guard let scope, let data = defaults.data(forKey: scope.localKey),
      let json = try? JSONDecoder().decode(JSONValue.self, from: data),
      let saved = RemoteDesktopShortcut.read(json)
    else { return RemoteDesktopShortcut.defaults }
    return saved
  }

  private var invalidReply: DecodingError {
    .dataCorrupted(.init(codingPath: [], debugDescription: "Invalid desktop shortcut settings"))
  }

  private func sharedList(_ settings: JSONValue) throws -> [RemoteDesktopShortcut]? {
    guard let scope, case .object = settings else { throw invalidReply }
    guard let desktop = settings["remoteDesktop"] else { return nil }
    guard case .object = desktop else { throw invalidReply }
    guard let shortcuts = desktop["shortcuts"] else { return nil }
    guard case .object = shortcuts else { throw invalidReply }
    guard let value = shortcuts[scope.platform] else { return RemoteDesktopShortcut.defaults }
    guard let list = RemoteDesktopShortcut.read(value) else { throw invalidReply }
    return list
  }
}
