/// The strip and the editor's test button must agree about whether the current viewer can send.
public struct RemoteDesktopShortcutInput: Sendable {
  private let allowed: Bool
  private let session: RemoteDesktopBinarySession?

  public init(canControl: Bool, connection: ConnectionState, foreground: Bool, session: RemoteDesktopBinarySession?) {
    allowed = canControl && connection == .connected && foreground
    self.session = session
  }

  public var enabled: Bool { allowed && (session?.canSendShortcuts ?? true) }

  public func visible(typing: Bool, dictating: Bool, panelOpen: Bool) -> Bool {
    enabled && !typing && !dictating && !panelOpen
  }

  /// A handled paste must not also paste the computer's previous clipboard contents.
  @discardableResult
  public func send(
    _ item: RemoteDesktopShortcut, isMac: Bool, paste: () -> Bool, legacy: (RemoteDesktopInputEvent) -> Void
  ) -> Bool {
    guard enabled else { return false }
    if item.id == "paste", paste() { return true }
    return send(item.key(isMac: isMac), legacy: legacy)
  }

  /// Each combination owns its modifiers. It never consumes the keyboard's sticky keys.
  @discardableResult
  public func send(_ key: RemoteDesktopShortcut.Key, legacy: (RemoteDesktopInputEvent) -> Void) -> Bool {
    guard enabled else { return false }
    let events = key.events
    guard !events.isEmpty else { return false }
    if let session { return session.sendShortcut(events) }
    for event in events { legacy(event) }
    return true
  }
}

/// Local to the editor. Only the explicit test button sends input.
public struct RemoteDesktopShortcutDraft: Sendable {
  public static let order: [RemoteDesktopModifier] = [.ctrl, .alt, .shift, .meta]
  public private(set) var modifiers: [RemoteDesktopModifier] = []
  public private(set) var code: String?
  public var key: RemoteDesktopShortcut.Key? { code.map { .init(code: $0, modifiers: modifiers) } }

  public init() {}

  public mutating func toggle(_ modifier: RemoteDesktopModifier) {
    var held = Set(modifiers)
    if !held.insert(modifier).inserted { held.remove(modifier) }
    modifiers = Self.order.filter(held.contains)
  }

  public mutating func select(_ special: String) {
    code = code == special ? nil : special
  }

  public mutating func type(_ text: String) {
    guard let character = text.last, let byte = character.asciiValue else { return }
    switch byte {
    case 48...57: code = "Digit" + String(character)
    case 65...90, 97...122: code = "Key" + character.uppercased()
    default: break
    }
  }
}
