import Foundation

/// Keep the original bytes of every untouched entry, including fields and numbers
/// this version cannot represent. Foundation validates the JSON before we split it.
struct PairingFile: Sendable {
  struct Entry: Sendable {
    let bytes: Data
    let host: KnownHost?
    let publicKey: Data?
    let pairing: UUID

    init(_ host: KnownHost, pairing: UUID, updating previous: Entry? = nil) throws {
      var encoded = try JSONEncoder().encode(host)
      if let previous, let open = previous.bytes.firstIndex(of: UInt8(ascii: "{")),
        let close = previous.bytes.lastIndex(of: UInt8(ascii: "}")), open < close
      {
        // Preserve future fields byte for byte. A known optional field may have been cleared.
        encoded.removeLast()
        for field in PairingFile.elements(previous.bytes[(open + 1)..<close]) {
          guard let name = PairingFile.fieldName(field) else { throw CocoaError(.fileReadCorruptFile) }
          if KnownHost.knowsField(name) { continue }
          encoded.append(UInt8(ascii: ","))
          encoded.append(field)
        }
        encoded.append(UInt8(ascii: "}"))
      }
      bytes = encoded
      self.host = host
      publicKey = host.publicKey
      self.pairing = pairing
    }

    private struct Identity: Decodable { let publicKey: Data }

    init(bytes: Data) {
      self.bytes = bytes
      let decoder = JSONDecoder()
      let decoded = try? decoder.decode(KnownHost.self, from: bytes)
      host = decoded?.publicKey.count == 32 ? decoded : nil
      publicKey = decoded?.publicKey ?? (try? decoder.decode(Identity.self, from: bytes))?.publicKey
      pairing = UUID()
    }
  }

  private var prefix = Data(#"{"version":1,"hosts":["#.utf8)
  private var suffix = Data("]}".utf8)
  var entries: [Entry] = []

  init() {}

  init?(_ data: Data, previous: [Entry]) {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let hosts = object["hosts"] as? [Any],
      let start = data.firstIndex(of: UInt8(ascii: "{")), let end = data.lastIndex(of: UInt8(ascii: "}"))
    else { return nil }

    var list: Range<Int>?
    for field in Self.elements(data[(start + 1)..<end]) {
      guard Self.fieldName(field) == "hosts" else { continue }
      guard list == nil, let open = field.firstIndex(of: UInt8(ascii: "[")),
        let close = field.lastIndex(of: UInt8(ascii: "]")), open < close
      else { return nil }
      list = (open + 1)..<close
    }
    guard let list else { return nil }
    prefix = data[..<list.lowerBound]
    suffix = data[list.upperBound...]
    let parts = Self.elements(data[list])
    guard parts.count == hosts.count else { return nil }
    entries = parts.map { bytes in
      previous.first { $0.bytes == bytes } ?? Entry(bytes: bytes)
    }
  }

  /// A colon inside a future key belongs to the name, not the separator.
  private static func fieldName(_ field: Data) -> String? {
    var escaped = false
    var quoted = false
    for index in field.indices {
      let byte = field[index]
      if escaped {
        escaped = false
      } else if quoted && byte == UInt8(ascii: "\\") {
        escaped = true
      } else if byte == UInt8(ascii: "\"") {
        if quoted { return try? JSONDecoder().decode(String.self, from: field[...index]) }
        quoted = true
      }
    }
    return nil
  }

  /// Only unquoted commas at the current level separate fields or array elements.
  private static func elements(_ data: Data) -> [Data] {
    var result: [Data] = []
    var start = data.startIndex
    var depth = 0
    var quoted = false
    var escaped = false
    for index in data.indices {
      let byte = data[index]
      if escaped {
        escaped = false
      } else if quoted && byte == UInt8(ascii: "\\") {
        escaped = true
      } else if byte == UInt8(ascii: "\"") {
        quoted.toggle()
      } else if !quoted {
        switch byte {
        case UInt8(ascii: "["), UInt8(ascii: "{"): depth += 1
        case UInt8(ascii: "]"), UInt8(ascii: "}"): depth -= 1
        case UInt8(ascii: ",") where depth == 0:
          result.append(data[start..<index])
          start = index + 1
        default: break
        }
      }
    }
    let last = data[start...]
    if last.contains(where: { $0 > 32 }) { result.append(last) }
    return result
  }

  var data: Data {
    var data = prefix
    for (index, entry) in entries.enumerated() {
      if index > 0 { data.append(UInt8(ascii: ",")) }
      data.append(entry.bytes)
    }
    data.append(suffix)
    return data
  }

  /// A new copy never replaces a previous one. Verify it before allowing a reset.
  static func backup(_ bytes: Data, beside file: URL) throws -> URL {
    let base = file.deletingPathExtension()
    var number = 1
    while true {
      let copy = base.appendingPathExtension("damaged-\(number)").appendingPathExtension(file.pathExtension)
      do {
        if try Data(contentsOf: copy) == bytes { return copy }
      } catch CocoaError.fileReadNoSuchFile {
        try bytes.write(to: copy, options: [.withoutOverwriting, .completeFileProtectionUntilFirstUserAuthentication])
        guard try Data(contentsOf: copy) == bytes else { throw CocoaError(.fileWriteUnknown) }
        return copy
      }
      number += 1
    }
  }
}
