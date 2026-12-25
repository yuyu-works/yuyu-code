import Foundation
import Synchronization
import os

/// A line for the log of how this device got to a computer, or why it did not.
///
/// It is made of words written in this app, numbers and the names of an enum's cases. A text from
/// anywhere else does not compile, so that no address, port, network, account or node gets into the
/// log, which the user may send in with a report.
struct TraceLine: ExpressibleByStringInterpolation, Equatable, Sendable {
  struct StringInterpolation: StringInterpolationProtocol {
    fileprivate var text = ""

    init(literalCapacity: Int, interpolationCount: Int) {}

    mutating func appendLiteral(_ words: StaticString) { text += "\(words)" }
    mutating func appendInterpolation(_ number: Int) { text += "\(number)" }
    mutating func appendInterpolation(_ line: TraceLine) { text += line.text }
    mutating func appendInterpolation<Word: CaseIterable & RawRepresentable>(_ word: Word)
    where Word.RawValue == String { text += word.rawValue }
    /// In whole milliseconds.
    mutating func appendInterpolation(ms time: Duration) { text += "\(Int((time / .milliseconds(1)).rounded()))" }
  }

  let text: String

  init(stringLiteral words: StaticString) { text = "\(words)" }
  init(stringInterpolation: StringInterpolation) { text = stringInterpolation.text }
  init(_ lines: [TraceLine], by separator: StaticString = ", ") {
    text = lines.map(\.text).joined(separator: "\(separator)")
  }

  func write() { Logger.remote.notice("\(text, privacy: .public)") }
}

/// What this device is on a network by, for the log.
public struct DeviceNetwork: Equatable, Sendable {
  public enum Link: String, CaseIterable, Sendable { case wifi = "Wi-Fi", cellular, wired, other, none, unknown }

  /// As the system last told the app.
  public static var current: DeviceNetwork {
    get { latest.withLock(\.self) }
    set { latest.withLock { $0 = newValue } }
  }

  private static let latest = Mutex(DeviceNetwork(link: .unknown))

  public var link: Link
  public var isThroughVPN: Bool

  public init(link: Link, isThroughVPN: Bool = false) {
    self.link = link
    self.isThroughVPN = isThroughVPN
  }

  var trace: TraceLine { isThroughVPN ? "network \(link) through a VPN" : "network \(link)" }
}
