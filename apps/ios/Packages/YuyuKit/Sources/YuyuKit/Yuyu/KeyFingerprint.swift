import Foundation

/// How a computer's key is written for people to compare, the same on the desktop and both phones:
/// the first 8 bytes of its SHA-256 as 4 groups of hex, `967e be35 961d 9404`.
public enum KeyFingerprint {
  public static func of(_ publicKey: Data) -> String {
    // A computer's id is the hex of its key's SHA-256.
    let digits = Array(KnownHost.deviceId(publicKey).prefix(16))
    return stride(from: 0, to: digits.count, by: 4).map { String(digits[$0..<min($0 + 4, digits.count)]) }
      .joined(separator: " ")
  }
}
