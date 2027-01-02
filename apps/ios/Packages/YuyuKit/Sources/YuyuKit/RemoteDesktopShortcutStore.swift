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

/// A missing `remoteDesktop.shortcuts` section identifies an older computer (0.2.14–0.2.20), which
/// stores overrides locally under the same schema. A missing platform array means nothing is pinned at hand.
@MainActor @Observable public final class RemoteDesktopShortcutStore {
  public struct Scope: Equatable, Sendable {
    private let instanceKey: String
    private let accountID: String?
    private let hostID: String
    public let hostIsMacOS: Bool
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
      self.hostIsMacOS = hostIsMacOS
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
      return ["remoteDesktop.shortcuts.v3", encode(instanceKey), owner, encode(hostID), platform].joined(separator: ".")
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
    public enum Mode: Equatable {
      case list
      case add
      case edit(id: String, originalHand: Bool)
    }

    public var mode: Mode = .list
    public var draft = RemoteDesktopShortcutDraft()
    public var name = ""
    public var nameEdited = false
    public var atHand = true
    public var tab: RemoteDesktopShortcutDraft.KeyTab = .lettersAndNumbers
    public var validationError: RemoteDesktopShortcutList.EditError?
    public var saveError = false
    /// Set after saving an edit discovers the target was deleted elsewhere; subsequent saves add as new.
    public var deletedElsewhere = false
    /// Displays the "deleted elsewhere" notice until the user saves again or edits the draft.
    public var showDeletedNotice = false
    /// Monotonic token per composer session so late write replies never touch a newer edit.
    public fileprivate(set) var token: UInt64 = 0

    public var isComposing: Bool { mode != .list }
    public var editingId: String? {
      if case .edit(let id, _) = mode { return id }
      return nil
    }
  }

  @ObservationIgnored public var canManage: () -> Bool = { true }
  public var editor: Editor?
  public enum Failure: Equatable { case read, save }
  public private(set) var failure: Failure?
  /// Confirmed stored overrides from the computer (or local fallback on older hosts).
  public private(set) var items: [RemoteDesktopShortcut] = []
  public private(set) var isSaving = false
  public var isReading: Bool { reader != nil }
  public var isCurrent: Bool { scope != nil && scope == currentScope() }
  public var isReady: Bool { loaded && isCurrent && !isSaving && !isReading }
  public var hostIsMacOS: Bool { scope?.hostIsMacOS ?? true }

  public var groups: RemoteDesktopShortcutList.Groups {
    RemoteDesktopShortcutList.groups(from: items, isMac: hostIsMacOS)
  }

  /// Pinned shortcuts ready to show on the on-screen strip. Empty while loading or offline.
  public var handItems: [RemoteDesktopShortcut] {
    isReady ? groups.hand : []
  }

  /// Shortcuts shown in the Actions panel: fixed four first, then `hand`, then custom `others`.
  public var panelItems: [RemoteDesktopShortcut] {
    RemoteDesktopShortcutList.panelItems(from: items, isMac: hostIsMacOS, ready: isReady)
  }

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
  }

  /// A refresh locks actions that need a confirmed table, without replacing an open composer form.
  public var editorPage: EditorPage {
    if editor?.isComposing == true { return .composer }
    if isSaving || isReady { return .list }
    return isReading ? .loading : .retry
  }

  public var draftKey: RemoteDesktopShortcut.Key? {
    isReady && editor?.isComposing == true ? editor?.draft.key(isMac: hostIsMacOS) : nil
  }

  public func openEditor() {
    guard canManage(), editor == nil else { return }
    editor = Editor()
    reload()
  }

  public func startAdding() {
    guard canManage(), let editor, !groups.isFull else { return }
    editor.token &+= 1
    editor.draft = RemoteDesktopShortcutDraft()
    editor.name = ""
    editor.nameEdited = false
    editor.atHand = true
    editor.tab = .lettersAndNumbers
    editor.validationError = nil
    editor.saveError = false
    editor.deletedElsewhere = false
    editor.showDeletedNotice = false
    editor.mode = .add
  }

  public func startEditing(_ item: RemoteDesktopShortcut, title: String) {
    guard canManage(), let editor else { return }
    editor.token &+= 1
    let key = item.key(isMac: hostIsMacOS)
    editor.draft = RemoteDesktopShortcutDraft(key: key)
    editor.name = item.isPreset ? title : (item.name ?? "")
    editor.nameEdited = item.isCustom
    editor.atHand = item.isAtHand
    editor.tab = key.code == "MetaLeft" ? .lettersAndNumbers : RemoteDesktopShortcutDraft.tab(for: key.code)
    editor.validationError = nil
    editor.saveError = false
    editor.deletedElsewhere = false
    editor.showDeletedNotice = false
    editor.mode = .edit(id: item.id, originalHand: item.isAtHand)
  }

  public func cancelEditing() {
    guard let editor else { return }
    editor.token &+= 1
    editor.validationError = nil
    editor.saveError = false
    editor.deletedElsewhere = false
    editor.showDeletedNotice = false
    editor.mode = .list
  }

  @discardableResult
  public func apply(_ edit: RemoteDesktopShortcutList.Edit) -> Result<Void, RemoteDesktopShortcutList.EditError> {
    guard canManage(), isReady, window.write == nil else { return .failure(.invalid) }
    switch RemoteDesktopShortcutList.apply(edit, to: items, isMac: hostIsMacOS) {
    case .failure(let error):
      return .failure(error)
    case .success(let next):
      replace(next)
      return .success(())
    }
  }

  public func pin(_ id: String) { _ = apply(.pin(id: id)) }
  public func unpin(_ id: String) { _ = apply(.unpin(id: id)) }
  public func delete(_ id: String) { _ = apply(.delete(id: id)) }

  public func moveInHand(from source: IndexSet, to destination: Int) {
    guard let edit = RemoteDesktopShortcutList.moveEdit(in: groups.hand, from: source, to: destination) else { return }
    _ = apply(edit)
  }

  @discardableResult
  private func saveAsNew(
    editor: Editor, key: RemoteDesktopShortcut.Key, existing: Set<String>, token: UInt64
  ) -> Bool {
    editor.showDeletedNotice = false
    guard
      let custom = RemoteDesktopShortcut.custom(
        name: editor.name, key: key, hand: editor.atHand, isMac: hostIsMacOS, avoiding: existing)
    else {
      editor.validationError = .invalid
      return false
    }
    switch RemoteDesktopShortcutList.apply(
      .add(item: custom, nameChanged: editor.nameEdited), to: items, isMac: hostIsMacOS)
    {
    case .success(let next):
      editor.validationError = nil
      if next == items {
        cancelEditing()
        return true
      }
      replace(next) { [weak self, weak editor] succeeded in
        guard let self, let editor, self.editor === editor, editor.token == token else { return }
        if succeeded {
          self.cancelEditing()
        } else {
          editor.saveError = true
        }
      }
      return true
    case .failure(let error):
      editor.validationError = error
      return false
    }
  }

  @discardableResult
  public func saveDraft(presetTitle: ((String) -> String?)? = nil) -> Bool {
    guard canManage(), let editor, isReady, window.write == nil, let key = editor.draft.key(isMac: hostIsMacOS) else {
      return false
    }
    editor.saveError = false
    let existing = Set(items.map(\.id))
    let token = editor.token
    switch editor.mode {
    case .list:
      return false
    case .add:
      return saveAsNew(editor: editor, key: key, existing: existing, token: token)

    case .edit(let id, let originalHand):
      if editor.deletedElsewhere {
        return saveAsNew(editor: editor, key: key, existing: existing, token: token)
      }
      let rows = groups.all
      guard let old = rows.first(where: { $0.id == id }) else {
        editor.deletedElsewhere = true
        editor.showDeletedNotice = true
        editor.validationError = nil
        editor.saveError = false
        return false
      }
      let checkedName = RemoteDesktopShortcut.cleanName(editor.name)
      let nameChanged: Bool =
        if old.isPreset, let defaultName = presetTitle?(old.id) {
          !(checkedName.valid && checkedName.cleaned == defaultName)
        } else {
          editor.nameEdited
        }
      let candidateId = old.isCustom ? old.id : nil
      let custom: RemoteDesktopShortcut? =
        if let candidateId {
          RemoteDesktopShortcut.custom(
            id: candidateId, name: editor.name, key: key, hand: originalHand, isMac: hostIsMacOS)
        } else {
          RemoteDesktopShortcut.custom(
            name: editor.name, key: key, hand: originalHand, isMac: hostIsMacOS, avoiding: existing)
        }
      guard let custom else {
        editor.validationError = .invalid
        return false
      }
      switch RemoteDesktopShortcutList.apply(
        .edit(id: id, item: custom, nameChanged: nameChanged), to: items, isMac: hostIsMacOS)
      {
      case .failure(let error):
        editor.validationError = error
        return false
      case .success(var next):
        if editor.atHand != originalHand {
          let keptPreset = old.isPreset && !nameChanged && old.key(isMac: hostIsMacOS).matches(key)
          let targetId = (old.isCustom || keptPreset) ? old.id : custom.id
          let pinEdit: RemoteDesktopShortcutList.Edit = editor.atHand ? .pin(id: targetId) : .unpin(id: targetId)
          if case .success(let updated) = RemoteDesktopShortcutList.apply(pinEdit, to: next, isMac: hostIsMacOS) {
            next = updated
          }
        }
        editor.validationError = nil
        if next == items {
          cancelEditing()
          return true
        }
        replace(next) { [weak self, weak editor] succeeded in
          guard let self, let editor, self.editor === editor, editor.token == token else { return }
          if succeeded {
            self.cancelEditing()
          } else {
            editor.saveError = true
          }
        }
        return true
      }
    }
  }

  @discardableResult
  public func deleteEditing() -> Bool {
    guard canManage(), let editor, isReady, window.write == nil, case .edit(let id, _) = editor.mode else {
      return false
    }
    editor.validationError = nil
    editor.saveError = false
    guard groups.all.contains(where: { $0.id == id }) else {
      cancelEditing()
      return true
    }
    switch RemoteDesktopShortcutList.apply(.delete(id: id), to: items, isMac: hostIsMacOS) {
    case .failure(let error):
      editor.validationError = error
      return false
    case .success(let next):
      if next == items {
        cancelEditing()
        return true
      }
      let token = editor.token
      replace(next) { [weak self, weak editor] succeeded in
        guard let self, let editor, self.editor === editor, editor.token == token else { return }
        if succeeded {
          self.cancelEditing()
        } else {
          editor.saveError = true
        }
      }
      return true
    }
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
      // An outstanding request follows the channel's normal resume rules.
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
    public func startGallery(items: [RemoteDesktopShortcut] = []) {
      stop()
      self.items = items
      local = true
      loaded = true
    }
  #endif

  /// Only the last confirmed table is displayed. The editor stays disabled until the
  /// computer replies, and a failed edit has nothing to undo or resend.
  public func replace(_ items: [RemoteDesktopShortcut], onComplete: (@MainActor (Bool) -> Void)? = nil) {
    guard canManage(), let scope, isReady, window.write == nil,
      let next = RemoteDesktopShortcut.read(.array(items.map(\.json)), isMac: scope.hostIsMacOS),
      next != self.items
    else { return }
    failure = nil
    if local {
      do {
        if connected {
          let data = try JSONEncoder().encode(JSONValue.array(next.map(\.json)))
          defaults.set(data, forKey: scope.localKey)
        }
        self.items = next
        onComplete?(true)
      } catch {
        saveFailed()
        onComplete?(false)
      }
      return
    }
    isSaving = true
    window.write = Task {
      var succeeded = false
      var deliverResult = false
      defer {
        window.write = nil
        isSaving = false
        if deliverResult { onComplete?(succeeded) }
      }
      guard !Task.isCancelled, scope.sameIdentity(as: currentScope()) else { return }
      do {
        let answer = try await client.saveDesktopShortcuts(next, for: scope.platform)
        guard !Task.isCancelled, connected, scope.sameIdentity(as: currentScope()) else { return }
        guard let shared = try sharedList(answer) else { throw invalidReply }
        if isCurrent && !isReading { self.items = shared }
        succeeded = true
        deliverResult = true
      } catch {
        if !Task.isCancelled, connected, scope.sameIdentity(as: currentScope()) {
          saveFailed()
          deliverResult = true
        }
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
      let saved = RemoteDesktopShortcut.read(json, isMac: scope.hostIsMacOS)
    else { return [] }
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
    guard let value = shortcuts[scope.platform] else { return [] }
    guard let list = RemoteDesktopShortcut.read(value, isMac: scope.hostIsMacOS) else { throw invalidReply }
    return list
  }
}
