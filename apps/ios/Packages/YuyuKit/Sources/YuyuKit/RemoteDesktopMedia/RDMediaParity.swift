import Foundation

/// Recover missing shards using the host's systematic Cauchy matrix over GF(256).
enum RDMediaParity {
  private struct Tables {
    let inverse: [UInt8]
    let products: [[UInt8]]

    init() {
      var exp = [UInt8](repeating: 0, count: 510)
      var log = [Int](repeating: 0, count: 256)
      var x = 1
      for i in 0..<255 {
        exp[i] = UInt8(x)
        exp[i + 255] = UInt8(x)
        log[x] = i
        x = (x << 1) ^ (x & 128 == 0 ? 0 : 0x11d)
      }
      inverse = log.map { exp[255 - $0] }
      var rows = [[UInt8]](repeating: [UInt8](repeating: 0, count: 256), count: 256)
      for a in 1..<256 {
        for b in 1..<256 { rows[a][b] = exp[log[a] + log[b]] }
      }
      products = rows
    }
  }

  private static let tables = Tables()

  private static func accumulate(_ result: inout Data, _ shard: Data, factor: UInt8) {
    let table = tables.products[Int(factor)]
    result.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) in
      shard.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
        for i in out.indices { out[i] ^= table[Int(source[i])] }
      }
    }
  }

  private struct Row {
    var coefficients: [UInt8]
    var rhs: Data

    mutating func normalize(at i: Int) {
      let scale = tables.products[Int(tables.inverse[Int(coefficients[i])])]
      for j in coefficients.indices { coefficients[j] = scale[Int(coefficients[j])] }
      rhs.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
        for j in bytes.indices { bytes[j] = scale[Int(bytes[j])] }
      }
    }

    mutating func eliminate(_ pivot: Row, at i: Int) {
      let factor = coefficients[i]
      let table = tables.products[Int(factor)]
      for j in coefficients.indices { coefficients[j] ^= table[Int(pivot.coefficients[j])] }
      accumulate(&rhs, pivot.rhs, factor: factor)
    }
  }

  /// The packet layout guarantees equal sizes and at most 48 data and 127 parity indices.
  static func repair(_ shards: inout [Int: Data], count: Int) -> Bool {
    guard shards.count >= count else { return false }
    let missing = (0..<count).filter { shards[$0] == nil }
    if missing.isEmpty { return true }

    var rows: [Row] = []
    for (index, shard) in shards where index >= count {
      var rhs = shard
      for i in 0..<count {
        if let known = shards[i] { accumulate(&rhs, known, factor: tables.inverse[index ^ i]) }
      }
      rows.append(Row(coefficients: missing.map { tables.inverse[index ^ $0] }, rhs: rhs))
      if rows.count == missing.count { break }
    }
    // Every square submatrix, including each leading minor, is invertible.
    for i in rows.indices {
      rows[i].normalize(at: i)
      let pivot = rows[i]
      for j in rows.indices where j != i { rows[j].eliminate(pivot, at: i) }
    }
    for i in missing.indices { shards[missing[i]] = rows[i].rhs }
    return true
  }
}
