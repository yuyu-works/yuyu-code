import Foundation

/// Puts the app's settings back as they were before the example, after it closes or, when the app
/// was ended while it showed, at the next launch.
public struct SampleDefaults {
  static let key = "settingsBeforeSample"
  private let defaults: UserDefaults
  private let domain: String

  public init(_ defaults: UserDefaults = .standard, domain: String = Bundle.main.bundleIdentifier ?? "") {
    self.defaults = defaults
    self.domain = domain
  }

  /// Keeps the settings as they are now.
  public func keep() {
    guard defaults.object(forKey: Self.key) == nil else { return }
    defaults.set(defaults.persistentDomain(forName: domain) ?? [:], forKey: Self.key)
  }

  /// Undoes every change since `keep`; nothing without one.
  public func restore() {
    guard let kept = defaults.persistentDomain(forName: domain)?[Self.key] as? [String: Any] else { return }
    defaults.setPersistentDomain(kept, forName: domain)
  }
}

/// The example has no account: nothing is read or kept, and no request is sent.
public enum SampleAccount {
  struct Offline: Error {}

  public static let fetch: AccountService.Fetch = { _ in throw Offline() }

  public static func store() -> AccountStore { AccountStore(store: Secrets()) }

  /// The relay regions of no account, of which none is read, timed or kept.
  public static func regions(main: String) -> RelayRegionService {
    RelayRegionService(
      main: main, file: nil, accessToken: { _ in nil }, exchange: { throw Offline() }, fetch: fetch,
      pinnedFetch: { _, _ in throw Offline() }, ping: { _ in nil })
  }

  private struct Secrets: SecretStore {
    func read(account: String) throws -> Data? { nil }
    func add(_ secret: Data, account: String) throws -> Data { secret }
    func write(_ secret: Data, account: String) throws {}
    func delete(account: String) throws {}
  }
}
