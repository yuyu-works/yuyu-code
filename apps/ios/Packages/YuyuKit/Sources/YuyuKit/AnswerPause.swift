import Foundation

/// Holds a request's answers back for a moment when a page moved to it by itself, because the one
/// it showed was handled elsewhere or because it took the composer's place: a tap or a key meant
/// for what stood there must not answer it.
///
/// A page holds the answers while `holds` says so, waits `wait` and then calls `settle`. What was
/// tapped meanwhile is gone.
public struct AnswerPause: Equatable, Sendable {
  public static let length: Duration = .milliseconds(600)
  /// After a message was being written, counted from when the keyboard is away.
  public static let writingLength: Duration = .seconds(1)
  /// How long the answers, or the keyboard, take to slide to their place.
  public static let slide: Duration = .milliseconds(250)

  /// What the user last had time to look at.
  private enum Before: Equatable {
    /// The page has just opened, or shows no requests as a rule: the first one does not wait.
    case unknown
    /// The page stood without a request, with something else to tap or write in.
    case nothing
    case request(String)
  }

  private var before = Before.unknown

  public init() {}

  /// The request the user last had time to look at, or nil when none was shown.
  public var settled: String? {
    if case .request(let id) = before { id } else { nil }
  }

  /// Whether the answers of the request shown wait. `chosen` is the one the user last turned to, and
  /// `answeredHere` whether the settled one went because it was answered on this page.
  public func holds(_ shown: String?, chosen: String? = nil, answeredHere: (String) -> Bool = { _ in false }) -> Bool {
    guard let shown, shown != chosen else { return false }
    switch before {
    case .unknown: return false
    case .nothing: return true
    case .request(let settled): return shown != settled && !answeredHere(settled)
    }
  }

  /// How long the answers wait, `writing` when a message was being written as the request came. The
  /// page first waits for the keyboard to start going away then.
  public func wait(writing: Bool) -> Duration {
    guard before == .nothing else { return Self.length }
    return Self.slide + (writing ? Self.writingLength : Self.length)
  }

  /// The user has had time to see that this one is shown, or turned to it.
  public mutating func settle(_ shown: String?) { before = shown.map { .request($0) } ?? .unknown }

  /// The page stands without a request, so the next one takes the place of something in use.
  public mutating func standEmpty() { before = .nothing }

  /// The user left the page. What waits when they open it again is what they came for.
  public mutating func leave() { before = .unknown }
}

/// The requests answered on this device a moment ago. One counts for a short time only, since an
/// answer can fail, and the request may then be handled elsewhere much later.
public struct OwnAnswers: Equatable, Sendable {
  static let window: TimeInterval = 5
  private var times: [String: TimeInterval] = [:]

  public init() {}

  public mutating func note(_ id: String, at now: TimeInterval) {
    times = times.filter { now - $0.value <= Self.window }
    times[id] = now
  }

  /// The answer did not go.
  public mutating func forget(_ id: String) { times[id] = nil }

  public func has(_ id: String, at now: TimeInterval) -> Bool {
    times[id].map { now >= $0 && now - $0 <= Self.window } ?? false
  }
}
