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
    // A quiet welcome invalidates reads without changing who owns the editor.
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

    fileprivate func sameIdentity(as other: Scope?) -> Bool {
      guard let other else { return false }
      return instanceKey == other.instanceKey && accountID == other.accountID && hostID == other.hostID
        && owner == other.owner && platform == other.platform
    }

    // Never adopt a list saved without an owner. Components cannot contain the separator.
    fileprivate var localKey: String {
      func encode(_ value: String) -> String { Data(value.utf8).base64EncodedString() }
      let owner = accountID.map { "user-" + encode($0) } ?? "signed-out"
      return ["remoteDesktop.shortcuts.v2", encode(instanceKey), owner, encode(hostID), platform].joined(separator: ".")
    }
  }

  /// A viewer can be closed and reopened in the same window while a write is in flight.
  /// The window retains only that operation, never an order to send later.
  @MainActor public final class Window {
    fileprivate var write: Task<Void, Never>?
    public init() {}
  }

  /// The draft belongs to one presentation, independent of settings reads.
  @MainActor @Observable public final class Editor: Identifiable {
    public var making = false
    public var draft = RemoteDesktopShortcutDraft()
    public var name = ""
  }

  public var editor: Editor?
  public enum Failure { case read, save }
  public private(set) var failure: Failure?
  public private(set) var items = RemoteDesktopShortcut.defaults
  public private(set) var isSaving = false
  public var isReading: Bool { reader != nil }
  public var isCurrent: Bool { scope != nil && scope == currentScope() }
  public var isReady: Bool { loaded && isCurrent && !isSaving && !isReading }
  public var activeItems: [RemoteDesktopShortcut] { isReady ? items : [] }

  private let client: HostClient
  private var scope: Scope?
  private let currentScope: () -> Scope?
  private let defaults: UserDefaults
  private let window: Window
  private var connected = false
  private var loaded = false
  private var local = false
  private var reader: Task<Void, Never>?
  @ObservationIgnored private var observer: Task<Void, Never>?

  public init(
    client: HostClient, defaults: UserDefaults = .standard, window: Window = .init(), scope: @escaping () -> Scope?
  ) {
    self.client = client
    self.defaults = defaults
    self.window = window
    self.scope = scope()
    currentScope = scope
  }

  isolated deinit {
    observer?.cancel()
    reader?.cancel()
  }

  public enum EditorPage: Equatable {
    case list, composer, loading, retry

    public func startsRecording(after previous: Self) -> Bool {
      previous == .list && self == .composer
    }
  }

  /// A refresh locks the actions that need a confirmed table, without replacing the form.
  public var editorPage: EditorPage {
    if editor?.making == true { return .composer }
    if isSaving || isReady { return .list }
    return isReading ? .loading : .retry
  }

  public var draftKey: RemoteDesktopShortcut.Key? {
    isReady && editor?.making == true ? editor?.draft.key : nil
  }

  public func addDraft() {
    guard let editor, let key = draftKey, items.count < RemoteDesktopShortcut.limit,
      let item = RemoteDesktopShortcut.custom(name: editor.name, key: key),
      !items.contains(where: { $0.id == item.id })
    else { return }
    replace(items + [item])
    editor.making = false
  }

  public func openEditor() {
    guard isCurrent, editor == nil else { return }
    editor = Editor()
    reload()
  }

  /// The stream filters old generations and the RPC buffer filters other viewers.
  public func receive(_ event: RemoteDesktopBinaryInbound) {
    switch event {
    case .control(.sessionClosed), .videoEnded, .asking, .closed, .error: editor = nil
    default: break
    }
  }

  public func receive(_ event: RemoteDesktopEvent, viewerId: String?) {
    if case .closed(let id, _, _) = event, id == viewerId { editor = nil }
  }

  /// Keep the subscription and pending write across a silent route change.
  /// Return false when the viewer needs a new store.
  public func updateScope() -> Bool {
    guard let next = currentScope(), let scope, scope.sameIdentity(as: next) else {
      stop()
      return false
    }
    if scope != next {
      self.scope = next
      refresh()
    }
    return true
  }

  public func setVisible(_ visible: Bool, events: @autoclosure () -> AsyncStream<JSONValue>, connected: Bool) {
    guard visible else { return stop() }
    guard updateScope() else { return }
    if observer == nil {
      start(events: events(), connected: connected)
    } else {
      setConnected(connected)
    }
  }

  public func start(events: AsyncStream<JSONValue>, connected: Bool) {
    stop()
    observer = Task { [weak self] in
      for await event in events {
        guard !Task.isCancelled, let self else { return }
        // Even a complete-looking snapshot can describe an earlier change or another device.
        if event["type"] == "settings.changed" { refresh() }
      }
    }
    setConnected(connected)
  }

  public func stop() {
    editor = nil
    observer?.cancel()
    observer = nil
    reader?.cancel()
    reader = nil
    connected = false
    loaded = false
    failure = nil
  }

  public func setConnected(_ connected: Bool) {
    if !connected { editor = nil }
    guard observer != nil, self.connected != connected else { return }
    self.connected = connected
    if connected {
      reload()
    } else {
      reader?.cancel()
      reader = nil
      loaded = false
      // An outstanding request follows the channel’s normal resume rules.
    }
  }

  /// Always start a new read on entry. A notification during a write waits for its reply too.
  public func reload() { readSettings(opening: true) }

  public func foregrounded() { refresh() }

  private func refresh() {
    guard connected, isCurrent else { return }
    readSettings(opening: false)
  }

  private func readSettings(opening: Bool) {
    #if DEBUG
      if !connected && loaded && local { return }
    #endif
    reader?.cancel()
    reader = nil
    loaded = false
    guard connected, isCurrent else {
      failure = .read
      return
    }
    if opening || failure == .read { failure = nil }
    let previous = window.write
    reader = Task { [weak self] in
      await previous?.value
      guard !Task.isCancelled, let self else { return }
      defer { if !Task.isCancelled { reader = nil } }
      guard isCurrent else { return }
      if opening { failure = nil }
      do {
        let settings = try await client.desktopShortcuts()
        guard !Task.isCancelled, isCurrent else { return }
        let shared = try sharedList(settings)
        local = shared == nil
        items = shared ?? localList()
        loaded = true
      } catch {
        if !Task.isCancelled, isCurrent { failure = .read }
      }
    }
  }

  #if DEBUG
    public func startGallery() {
      stop()
      local = true
      loaded = true
    }
  #endif

  /// Only the last confirmed table is displayed. The editor stays disabled until the
  /// computer replies, and a failed edit has nothing to undo or resend.
  public func replace(_ items: [RemoteDesktopShortcut]) {
    guard let scope, isReady, window.write == nil,
      let next = RemoteDesktopShortcut.read(.array(items.map(\.json))), next != self.items
    else { return }
    failure = nil
    if local {
      do {
        if connected {
          let data = try JSONEncoder().encode(JSONValue.array(next.map(\.json)))
          defaults.set(data, forKey: scope.localKey)
        }
        self.items = next
      } catch {
        saveFailed()
      }
      return
    }
    isSaving = true
    window.write = Task {
      defer {
        window.write = nil
        isSaving = false
      }
      guard !Task.isCancelled, scope.sameIdentity(as: currentScope()) else { return }
      do {
        let answer = try await client.saveDesktopShortcuts(next, for: scope.platform)
        guard !Task.isCancelled, connected, scope.sameIdentity(as: currentScope()) else { return }
        guard let shared = try sharedList(answer) else { throw invalidReply }
        if isCurrent && !isReading { self.items = shared }
      } catch {
        if !Task.isCancelled, connected, scope.sameIdentity(as: currentScope()) { saveFailed() }
      }
    }
  }

  private func saveFailed() {
    failure = .save
    // A read requested during the write is already waiting for this answer.
    if !isReading { refresh() }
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
