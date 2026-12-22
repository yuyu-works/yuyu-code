import Foundation

/// Protocol rejection reason codes shared across clients and cloud.
public enum TeamErrorReason: String, Hashable, Sendable {
  case invalidFormat = "invalid_format"
  case invalidSignature = "invalid_signature"
  case invalidCommit = "invalid_commit"
  case chainConflict = "chain_conflict"
  case syncRequired = "sync_required"
  case commitForbidden = "commit_forbidden"
  case invalidRecipients = "invalid_recipients"
  case staleEpoch = "stale_epoch"
  case invalidObject = "invalid_object"
  case invalidReceipt = "invalid_receipt"
  case invalidEnvelope = "invalid_envelope"
  case offlineOnly = "offline_only"
}

/// Error raised when a team key protocol structure, signature, or invariant fails validation.
public struct TeamProtocolError: Error, Equatable, Hashable, Sendable, CustomStringConvertible {
  public let code: TeamErrorReason

  public init(_ code: TeamErrorReason) {
    self.code = code
  }

  public var description: String { code.rawValue }
}

/// Value in the team key protocol's deterministic CBOR subset (RFC 8949 section 4.2.1).
public enum TeamCBORValue: Equatable, Sendable {
  case uint(UInt64)
  case bytes(Data)
  case text(String)
  case array([TeamCBORValue])
  case map([UInt8: TeamCBORValue])
}

/// Minimal deterministic CBOR encoder and strict round-trip decoder for suite 1.
public enum TeamCBOR {
  /// Maximum integer value allowed in protocol structures (`2^53 - 1`).
  public static let maxUint: UInt64 = (1 << 53) - 1
  /// Maximum container nesting depth.
  public static let maxDepth = 8
  /// Maximum encoded byte length (2 MiB).
  public static let maxBytes = 1 << 21

  @inline(__always)
  static func check(_ condition: Bool, _ code: TeamErrorReason = .invalidFormat) throws {
    if !condition {
      throw TeamProtocolError(code)
    }
  }

  /// Builds a CBOR map with sequential integer keys starting at 0, omitting nil entries.
  public static func fields(_ values: [TeamCBORValue?]) -> TeamCBORValue {
    var result: [UInt8: TeamCBORValue] = [:]
    result.reserveCapacity(values.count)
    for (index, value) in values.enumerated() {
      if let value {
        result[UInt8(index)] = value
      }
    }
    return .map(result)
  }

  /// Extracts a byte string, optionally checking an exact length.
  public static func bytes(_ value: TeamCBORValue?, size: Int? = nil) throws -> Data {
    guard case .bytes(let data) = value else {
      throw TeamProtocolError(.invalidFormat)
    }
    if let size, data.count != size {
      throw TeamProtocolError(.invalidFormat)
    }
    return data
  }

  /// Extracts an unsigned integer within `[min, max]`.
  public static func uint(
    _ value: TeamCBORValue?, min: UInt64 = 0, max: UInt64 = TeamCBOR.maxUint
  ) throws -> UInt64 {
    guard case .uint(let number) = value, number >= min, number <= max else {
      throw TeamProtocolError(.invalidFormat)
    }
    return number
  }

  /// Extracts an array with element count within `[min, max]`.
  public static func list(
    _ value: TeamCBORValue?, min: Int = 0, max: Int = Int.max
  ) throws -> [TeamCBORValue] {
    guard case .array(let items) = value, items.count >= min, items.count <= max else {
      throw TeamProtocolError(.invalidFormat)
    }
    return items
  }

  /// Extracts a map whose keys include all `required` keys and only keys in `required` or `optional`.
  public static func map(
    _ value: TeamCBORValue?, required: [UInt8], optional: [UInt8] = []
  ) throws -> [UInt8: TeamCBORValue] {
    guard case .map(let entries) = value else {
      throw TeamProtocolError(.invalidFormat)
    }
    for key in required where entries[key] == nil {
      throw TeamProtocolError(.invalidFormat)
    }
    for key in entries.keys {
      if !required.contains(key) && !optional.contains(key) {
        throw TeamProtocolError(.invalidFormat)
      }
    }
    return entries
  }

  /// Encodes a value into canonical deterministic CBOR bytes.
  public static func encode(_ value: TeamCBORValue, allowText: Bool = false) throws -> Data {
    var out: [UInt8] = []
    try writeValue(value, depth: 0, allowText: allowText, into: &out)
    try check(out.count <= maxBytes)
    return Data(out)
  }

  /// Strictly decodes canonical deterministic CBOR and verifies exact round-trip equality.
  public static func decode(_ raw: Data, allowText: Bool = false) throws -> TeamCBORValue {
    let input = Array(raw)
    try check(input.count <= maxBytes)
    var pos = 0
    let result = try readValue(from: input, pos: &pos, depth: 0, allowText: allowText)
    try check(pos == input.count)
    let reencoded = try encode(result, allowText: allowText)
    try check(reencoded.count == input.count && reencoded.elementsEqual(input))
    return result
  }

  private static func writeHeader(major: UInt8, value n: UInt64, into out: inout [UInt8]) throws {
    try check(n <= maxUint)
    let prefix = major << 5
    if n < 24 {
      out.append(prefix | UInt8(n))
    } else if n < 256 {
      out.append(prefix | 24)
      out.append(UInt8(n))
    } else if n < 65536 {
      out.append(prefix | 25)
      out.append(UInt8((n >> 8) & 0xff))
      out.append(UInt8(n & 0xff))
    } else if n < (1 << 32) {
      out.append(prefix | 26)
      out.append(UInt8((n >> 24) & 0xff))
      out.append(UInt8((n >> 16) & 0xff))
      out.append(UInt8((n >> 8) & 0xff))
      out.append(UInt8(n & 0xff))
    } else {
      out.append(prefix | 27)
      for shift in stride(from: 56, through: 0, by: -8) {
        out.append(UInt8((n >> shift) & 0xff))
      }
    }
  }

  private static func writeValue(
    _ value: TeamCBORValue, depth: Int, allowText: Bool, into out: inout [UInt8]
  ) throws {
    try check(out.count < maxBytes)
    switch value {
    case .uint(let n):
      try writeHeader(major: 0, value: n, into: &out)
    case .bytes(let data):
      try writeHeader(major: 2, value: UInt64(data.count), into: &out)
      try check(out.count + data.count <= maxBytes)
      out.append(contentsOf: data)
    case .text(let string):
      try check(allowText)
      let utf8 = Array(string.utf8)
      try writeHeader(major: 3, value: UInt64(utf8.count), into: &out)
      try check(out.count + utf8.count <= maxBytes)
      out.append(contentsOf: utf8)
    case .array(let items):
      try check(depth < maxDepth)
      try writeHeader(major: 4, value: UInt64(items.count), into: &out)
      for item in items {
        try writeValue(item, depth: depth + 1, allowText: allowText, into: &out)
      }
    case .map(let entries):
      try check(depth < maxDepth && entries.count <= 24)
      try writeHeader(major: 5, value: UInt64(entries.count), into: &out)
      for key in entries.keys.sorted() {
        try check(key <= 23)
        try writeHeader(major: 0, value: UInt64(key), into: &out)
        if let entry = entries[key] {
          try writeValue(entry, depth: depth + 1, allowText: allowText, into: &out)
        }
      }
    }
  }

  private static func nextByte(from input: [UInt8], pos: inout Int) throws -> UInt8 {
    try check(pos < input.count)
    let byte = input[pos]
    pos += 1
    return byte
  }

  private static func readValue(
    from input: [UInt8], pos: inout Int, depth: Int, allowText: Bool
  ) throws -> TeamCBORValue {
    let first = try nextByte(from: input, pos: &pos)
    let major = first >> 5
    let ai = first & 31
    try check(ai <= 27)
    var n: UInt64 = UInt64(ai)
    if ai >= 24 {
      let width = 1 << Int(ai - 24)
      try check(width <= input.count - pos)
      n = 0
      for _ in 0..<width {
        n = (n << 8) | UInt64(input[pos])
        pos += 1
      }
    }
    if major == 0 {
      try check(n <= maxUint)
      return .uint(n)
    }
    let remaining = UInt64(input.count - pos)
    try check(n <= remaining)
    if major == 2 || major == 3 {
      let count = Int(n)
      let slice = Array(input[pos..<(pos + count)])
      pos += count
      if major == 2 {
        return .bytes(Data(slice))
      }
      try check(allowText)
      // Strict UTF-8 validation without BOM stripping or NFC normalization.
      guard let string = String(validating: slice, as: UTF8.self) else {
        throw TeamProtocolError(.invalidFormat)
      }
      return .text(string)
    }
    try check(depth < maxDepth)
    if major == 4 {
      let count = Int(n)
      var items: [TeamCBORValue] = []
      items.reserveCapacity(min(count, 64))
      for _ in 0..<count {
        items.append(try readValue(from: input, pos: &pos, depth: depth + 1, allowText: allowText))
      }
      return .array(items)
    }
    try check(major == 5 && n <= 24)
    let count = Int(n)
    var entries: [UInt8: TeamCBORValue] = [:]
    entries.reserveCapacity(count)
    var last = -1
    for _ in 0..<count {
      let keyByte = try nextByte(from: input, pos: &pos)
      try check(keyByte <= 23 && Int(keyByte) > last)
      entries[keyByte] = try readValue(from: input, pos: &pos, depth: depth + 1, allowText: allowText)
      last = Int(keyByte)
    }
    return .map(entries)
  }
}
