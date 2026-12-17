import Foundation

/// Decides whether the cold-launch boot screen stays up or gives way, and which real step it shows.
///
/// The screen never holds the app back: it gives way as soon as a page of the app can draw (Home
/// with lists, Welcome, the lock or a page opened from a notification or link), when every computer
/// has already failed, after `limit`, or once the app has left the foreground. Once it gave way it
/// never comes back.
public struct BootGate: Sendable {
  /// How long the screen may stay up at most.
  public static let limit: TimeInterval = 3
  /// How long the bar and the line wait before they show.
  public static let detailDelay: TimeInterval = 0.4

  public enum Link: Sendable, Hashable {
    /// The app has not started dialing this computer yet.
    case waiting
    /// Connecting or reconnecting.
    case connecting
    case connected
    /// Unreachable, offline or closed: Home shows that state.
    case failed
  }

  public struct Host: Sendable, Hashable {
    public var name: String
    public var link: Link
    /// Its lists are on screen, read from this device's cache or from the computer.
    public var loaded: Bool

    public init(name: String, link: Link, loaded: Bool) {
      self.name = name
      self.link = link
      self.loaded = loaded
    }
  }

  public struct Input: Sendable, Hashable {
    public var elapsed: TimeInterval
    /// Welcome, the lock, pairing, a page opened from outside or any other page that is not Home.
    public var otherPage: Bool
    public var foreground: Bool
    public var hosts: [Host]

    public init(elapsed: TimeInterval, otherPage: Bool = false, foreground: Bool = true, hosts: [Host]) {
      self.elapsed = elapsed
      self.otherPage = otherPage
      self.foreground = foreground
      self.hosts = hosts
    }
  }

  public enum Step: Sendable, Hashable {
    case finding
    case connecting(String)
    case loading

    /// Where the bar stands at this step.
    public var progress: Double {
      switch self {
      case .finding: 0.3
      case .connecting: 0.52
      case .loading: 0.8
      }
    }
  }

  public enum Decision: Sendable, Hashable {
    case show(Step)
    case yield
  }

  public private(set) var yielded = false

  public init() {}

  /// Reads the latest input; a `yield` sticks.
  public mutating func update(_ input: Input) -> Decision {
    if yielded { return .yield }
    let decision = Self.decide(input)
    if decision == .yield { yielded = true }
    return decision
  }

  /// Whether the bar and the line show yet.
  public static func showsDetail(elapsed: TimeInterval) -> Bool { elapsed >= detailDelay }

  public static func decide(_ input: Input) -> Decision {
    if input.elapsed >= limit || !input.foreground || input.otherPage { return .yield }
    let hosts = input.hosts
    if hosts.isEmpty || hosts.contains(where: \.loaded) { return .yield }
    if hosts.contains(where: { $0.link == .connected }) { return .show(.loading) }
    let connecting = hosts.filter { $0.link == .connecting }
    let waiting = hosts.contains { $0.link == .waiting }
    if connecting.isEmpty && !waiting { return .yield }
    // Several computers dialed at once: which one answers is not known yet.
    if connecting.count == 1 && !waiting { return .show(.connecting(connecting[0].name)) }
    return .show(.finding)
  }
}
