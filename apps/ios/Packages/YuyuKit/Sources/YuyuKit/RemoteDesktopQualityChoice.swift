import Foundation
import Observation

/// Only a tap chooses a preset. An unset value lets the paired computer use its own default.
@MainActor @Observable public final class RemoteDesktopQualityChoice {
  private let key: String?
  private var defaults: UserDefaults?
  private let isCurrent: @MainActor () -> Bool
  private var local: RemoteDesktopQuality?

  public init(
    instance: String, account: String?, host: String, defaults: UserDefaults? = .standard,
    isCurrent: @escaping @MainActor () -> Bool = { true }
  ) {
    self.defaults = defaults
    self.isCurrent = isCurrent
    if let account, !account.isEmpty, !instance.isEmpty, !host.isEmpty {
      key = "remoteDesktopQuality.\(instance).\(host).\(account)"
    } else {
      key = nil
    }
  }

  public var value: RemoteDesktopQuality? {
    guard isCurrent() else { return nil }
    // Another window may have made a newer choice for this computer.
    let fallback = local
    guard let key, let raw = defaults?.string(forKey: key) else { return fallback }
    return RemoteDesktopQuality(rawValue: raw) ?? fallback
  }

  public func select(_ next: RemoteDesktopQuality) -> Bool {
    guard isCurrent(), next != value else { return false }
    if let key, let defaults {
      defaults.set(next.rawValue, forKey: key)
      if defaults.string(forKey: key) != next.rawValue { self.defaults = nil }
    }
    local = next
    return true
  }

  public func send(_ next: RemoteDesktopQuality, to client: RemoteDesktopClient, viewerId: String) async {
    guard value == next else { return }
    // A reply describes this request, even if a newer tap has already changed the choice.
    _ = try? await client.setQuality(viewerId: viewerId, quality: next)
  }
}
