/// The last report belongs to this desktop, but a request belongs to just one control channel.
public struct RemoteDesktopPrivacy: Equatable, Sendable {
  public enum State: String, Sendable { case off, on, failed }

  public private(set) var visible = false
  public private(set) var removable = false
  private var connected = false
  private var state: State = .off
  private var pending: Bool?

  public init() {}

  public var selected: Bool { pending ?? (state == .on) }
  public var enabled: Bool { connected && pending == nil && (state != .on || removable) }
  public var removalRestricted: Bool { connected && pending == nil && state == .on && !removable }
  public var warns: Bool { connected && state == .failed }

  public mutating func ready(_ capabilities: RemoteDesktopCapabilities) {
    guard capabilities.names.contains(RemoteDesktopCapabilities.privacyScreen) else { return end() }
    visible = true
    connected = true
    pending = nil
  }

  public mutating func changed(_ state: State, removable: Bool) {
    guard visible else { return }
    self.state = state
    self.removable = removable
    pending = nil
  }

  public mutating func press() -> Bool? {
    guard enabled else { return nil }
    pending = state != .on
    return pending
  }

  public mutating func timeout() { pending = nil }

  public mutating func reconnecting() {
    connected = false
    pending = nil
  }

  public mutating func end() { self = Self() }
}
