import Foundation

/// Bytes only this phone may know, such as a private key. Printing one, or anything that holds one, tells no more
/// than that it is there.
public struct TeamSecret: Hashable, Codable, Sendable {
  let bytes: Data

  init(_ bytes: Data) { self.bytes = bytes }

  public init(from decoder: any Decoder) throws { bytes = try decoder.singleValueContainer().decode(Data.self) }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(bytes)
  }
}

extension TeamSecret: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "secret" }
  public var debugDescription: String { "secret" }
  public var customMirror: Mirror { Mirror(self, children: []) }
}
