import Foundation

/// Which way a compact phone's page may face. Pages stay upright. A viewer that reads better
/// sideways lets the page follow the phone while it is open, and its rotate button turns the page
/// whatever way the phone is held.
public struct ScreenTurn: Sendable {
  public enum Side: Hashable, Sendable {
    case upright
    case sideways
  }

  public enum Allowed: Hashable, Sendable {
    case upright
    /// Either way up, so turning the phone end over end still works.
    case sideways
    /// Every way but upside down.
    case followsPhone
  }

  private var viewers: Set<UUID> = []
  /// The side the button asked for, against the way the phone is held.
  private var held: Side?

  public init() {}

  public var allowed: Allowed {
    guard !viewers.isEmpty else { return .upright }
    switch held {
    case .upright: return .upright
    case .sideways: return .sideways
    case nil: return .followsPhone
    }
  }

  public mutating func open(_ viewer: UUID) {
    viewers.insert(viewer)
  }

  public mutating func close(_ viewer: UUID) {
    viewers.remove(viewer)
    if viewers.isEmpty { held = nil }
  }

  /// The side the button turns the page to, or nil while no viewer lets it turn. The page keeps to
  /// that side until the next tap, or iOS would turn it back at the phone's next movement. A page put
  /// back upright on an upright phone follows the phone again.
  public mutating func turn(from side: Side, phone: Side?) -> Side? {
    guard !viewers.isEmpty else { return nil }
    let next: Side = side == .upright ? .sideways : .upright
    held = next == .upright && phone != .sideways ? nil : next
    return next
  }

  /// iOS kept the page as it was, so the page follows the phone again.
  public mutating func refused() {
    held = nil
  }
}
