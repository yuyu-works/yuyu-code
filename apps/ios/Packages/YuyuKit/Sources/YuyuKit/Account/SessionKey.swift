import CryptoKit
import Foundation

/// The key of one sign-in to a company server. The server knows its public half and renews the sign-in only for
/// requests signed with it, so a copied refresh token is of no use alone. Each sign-in in the browser makes its own,
/// and it goes with that sign-in. It is not this device's key in teams.
struct SessionKey: Hashable, Sendable, CustomStringConvertible {
  /// The request header a proof goes in.
  static let header = "Yuyu-Session-Proof"
  private static let domain = Data("yuyu-instance/v1/session-proof".utf8) + [0]

  /// The private key. It is kept in the Keychain and goes nowhere else.
  let seed: Data
  let publicKey: Data

  init() { self.init(Curve25519.Signing.PrivateKey()) }

  /// Nil for anything but the 32 bytes of a key.
  init?(seed: Data) {
    guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: seed) else { return nil }
    self.init(key)
  }

  private init(_ key: Curve25519.Signing.PrivateKey) {
    seed = key.rawRepresentation
    publicKey = key.publicKey.rawRepresentation
  }

  /// Nothing of what is in it, should it ever be printed.
  var description: String { "SessionKey" }

  /// `bind_pk_sha256`, by which the browser's sign-in names the key.
  var fingerprint: String { base64URL(Data(SHA256.hash(data: publicKey))) }

  /// `bind_pk`, with which the code is exchanged.
  var boundKey: String { publicKey.base64EncodedString() }

  /// Proves that the key's holder sends `body` now. A server takes each proof once.
  /// - Parameters:
  ///   - body: the very bytes that are sent.
  ///   - time: seconds since 1970 by the server's clock.
  func proof(
    instanceId: UUID, method: String = "POST", path: String, body: Data, time: Int64,
    nonce: Data = Data(SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) })
  ) throws -> String {
    let payload = try TeamCBOR.encode(
      TeamCBOR.fields([
        .bytes(withUnsafeBytes(of: instanceId.uuid) { Data($0) }), .text(method), .text(path),
        .bytes(Data(SHA256.hash(data: body))), .uint(UInt64(max(0, time))), .bytes(nonce),
      ]), allowText: true)
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: seed)
    let signature = try key.signature(for: Self.domain + payload)
    return "\(payload.base64EncodedString()).\(signature.base64EncodedString())"
  }
}
