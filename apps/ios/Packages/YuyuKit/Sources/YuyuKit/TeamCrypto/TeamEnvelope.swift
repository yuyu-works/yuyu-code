import CryptoKit
import Foundation

/// Context bound into the HPKE `info` parameter of a team or project key envelope.
public struct TeamEnvelopeContext: Equatable, Hashable, Sendable {
  public let scope: TeamScope
  public let epoch: UInt64
  public let recipient: Data
  public let check: Data

  public init(scope: TeamScope, epoch: UInt64, recipient: Data, check: Data) {
    self.scope = scope
    self.epoch = epoch
    self.recipient = recipient
    self.check = check
  }
}

/// Suite 1 HPKE Base mode key envelopes using CryptoKit (`DHKEM(X25519, HKDF-SHA256)`,
/// `HKDF-SHA256`, `AES-256-GCM`).
public enum TeamEnvelope {
  public static let ciphersuite = HPKE.Ciphersuite(
    kem: .Curve25519_HKDF_SHA256,
    kdf: .HKDF_SHA256,
    aead: .AES_GCM_256
  )

  /// Builds the domain-separated HPKE `info` bytes for an envelope context.
  public static func info(_ ctx: TeamEnvelopeContext) throws -> Data {
    try TeamCBOR.check(
      ctx.epoch >= 1 && ctx.epoch <= TeamCBOR.maxUint && ctx.recipient.count == 16
        && ctx.check.count == 32)
    var items = try TeamSuite.scopeValues(ctx.scope)
    items.append(.uint(ctx.epoch))
    items.append(.bytes(ctx.recipient))
    items.append(.bytes(ctx.check))
    let payload = try TeamCBOR.encode(TeamCBOR.fields(items))
    return TeamSuite.domainMessage("envelope", payload)
  }

  /// Seals a 32-byte TK_e or PK_e to a recipient's X25519 public key, returning the 80-byte
  /// envelope `enc(32B) || ct(32B) || tag(16B)`.
  public static func seal(
    _ ctx: TeamEnvelopeContext, recipientPublicKey: Data, key: Data
  ) throws -> Data {
    var keyBytes = Array(key)
    defer { TeamSuite.zeroize(&keyBytes) }
    do {
      try TeamCBOR.check(
        keyBytes.count == 32 && TeamSuite.validKEMKey(recipientPublicKey), .invalidEnvelope)
      let expectedCheck = try TeamSuite.keyCheck(
        scope: ctx.scope, epoch: ctx.epoch, key: Data(keyBytes))
      try TeamCBOR.check(TeamSuite.constantTimeEqual(expectedCheck, ctx.check), .invalidEnvelope)
      let infoBytes = try info(ctx)
      let publicKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: recipientPublicKey)
      var sender = try HPKE.Sender(
        recipientKey: publicKey, ciphersuite: ciphersuite, info: infoBytes)
      let ct = try sender.seal(keyBytes, authenticating: Data())
      var out = Data(capacity: 80)
      out.append(sender.encapsulatedKey)
      out.append(ct)
      try TeamCBOR.check(out.count == 80, .invalidEnvelope)
      return out
    } catch {
      throw TeamProtocolError(.invalidEnvelope)
    }
  }

  /// Opens an 80-byte envelope with the recipient's 32-byte X25519 private key and verifies
  /// the recovered key against `ctx.check`.
  public static func open(
    _ ctx: TeamEnvelopeContext, privateKey: Data, sealed: Data
  ) throws -> Data {
    var secretBytes = Array(privateKey)
    defer { TeamSuite.zeroize(&secretBytes) }
    do {
      let sealedBytes = Array(sealed)
      try TeamCBOR.check(sealedBytes.count == 80 && secretBytes.count == 32, .invalidEnvelope)
      let infoBytes = try info(ctx)
      let recipientPrivateKey = try Curve25519.KeyAgreement.PrivateKey(
        rawRepresentation: secretBytes)
      let enc = Data(sealedBytes[0..<32])
      let ct = Data(sealedBytes[32..<80])
      var recipient = try HPKE.Recipient(
        privateKey: recipientPrivateKey,
        ciphersuite: ciphersuite,
        info: infoBytes,
        encapsulatedKey: enc
      )
      var plain = Array(try recipient.open(ct, authenticating: Data()))
      guard plain.count == 32 else {
        TeamSuite.zeroize(&plain)
        throw TeamProtocolError(.invalidEnvelope)
      }
      let derived = try TeamSuite.keyCheck(scope: ctx.scope, epoch: ctx.epoch, key: Data(plain))
      guard TeamSuite.constantTimeEqual(derived, ctx.check) else {
        TeamSuite.zeroize(&plain)
        throw TeamProtocolError(.invalidEnvelope)
      }
      return Data(plain)
    } catch {
      throw TeamProtocolError(.invalidEnvelope)
    }
  }
}
