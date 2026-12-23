import CryptoKit
import Darwin
import Foundation

/// Scope identifying a team or a project within a team and instance.
public struct TeamScope: Equatable, Hashable, Sendable {
  public let instance: Data
  public let team: Data
  public let project: Data?

  public init(instance: Data, team: Data, project: Data? = nil) {
    self.instance = instance
    self.team = team
    self.project = project
  }
}

/// Verified chain head `(seq, hash)`.
public struct TeamHead: Equatable, Hashable, Sendable {
  public let seq: UInt64
  public let hash: Data

  public init(seq: UInt64, hash: Data) {
    self.seq = seq
    self.hash = hash
  }

  public var cborValue: TeamCBORValue {
    .array([.uint(seq), .bytes(hash)])
  }
}

/// A device's Ed25519 signing and X25519 key-agreement public keys.
public struct TeamKeys: Equatable, Hashable, Sendable {
  public let sign: Data
  public let kem: Data

  public init(sign: Data, kem: Data) {
    self.sign = sign
    self.kem = kem
  }
}

/// A canonical CBOR body paired with its 64-byte Ed25519 signature.
public struct TeamSigned: Equatable, Hashable, Sendable {
  public let body: Data
  public let signature: Data

  public init(body: Data, signature: Data) {
    self.body = body
    self.signature = signature
  }
}

/// Freshly generated device key material.
public struct TeamGeneratedDevice: Sendable {
  public let signSeed: Data
  public let kemSecret: Data
  public let signPublicKey: Data
  public let kemPublicKey: Data

  public var keys: TeamKeys { TeamKeys(sign: signPublicKey, kem: kemPublicKey) }
}

/// Printing one shows nothing of its private keys.
extension TeamGeneratedDevice: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
  public var description: String { "TeamGeneratedDevice" }
  public var debugDescription: String { description }
  public var customMirror: Mirror { Mirror(self, children: []) }
}

/// Domain separation labels for signed CBOR bodies.
public enum TeamSignDomain: String, Sendable {
  case commit = "commit"
  case enrollRequest = "enroll-request"
  case transferAccept = "transfer-accept"
  case rewrapSig = "rewrap-sig"
}

/// Suite 1 cryptographic primitives, pre-checks, and domain-separated derivations.
public enum TeamSuite {
  /// The 5 canonical low-order X25519 u-coordinates (curve + quadratic twist).
  private static let excludedKEM: [[UInt8]] = [
    [UInt8](repeating: 0, count: 32),
    [1] + [UInt8](repeating: 0, count: 31),
    [
      0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
    ],
    [
      0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae,
      0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f, 0xc4, 0x6a,
      0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd,
      0x86, 0x62, 0x05, 0x16, 0x5f, 0x49, 0xb8, 0x00,
    ],
    [
      0x5f, 0x9c, 0x95, 0xbc, 0xa3, 0x50, 0x8c, 0x24,
      0xb1, 0xd0, 0xb1, 0x55, 0x9c, 0x83, 0xef, 0x5b,
      0x04, 0x44, 0x5c, 0xc4, 0x58, 0x1c, 0x8e, 0x86,
      0xd8, 0x22, 0x4e, 0xdd, 0xd0, 0x9f, 0x11, 0x57,
    ],
  ]

  static func zeroize(_ bytes: inout [UInt8]) {
    let count = bytes.count
    guard count > 0 else { return }
    bytes.withUnsafeMutableBytes { raw in
      if let ptr = raw.baseAddress {
        _ = memset_s(ptr, count, 0, count)
      }
    }
  }

  static func zeroize(_ data: inout Data) {
    let count = data.count
    guard count > 0 else { return }
    data.withUnsafeMutableBytes { raw in
      if let ptr = raw.baseAddress {
        _ = memset_s(ptr, count, 0, count)
      }
    }
  }

  /// Copies `data` into a fresh, unshared `Data` buffer so the source can be zeroized safely.
  static func copyData(_ data: Data) -> Data {
    guard !data.isEmpty else { return Data() }
    return data.withUnsafeBytes { raw in
      guard let ptr = raw.baseAddress else { return Data() }
      return Data(bytes: ptr, count: raw.count)
    }
  }

  /// Constant-time byte comparison.
  public static func constantTimeEqual(_ lhs: Data, _ rhs: Data) -> Bool {
    guard lhs.count == rhs.count else { return false }
    let a = Array(lhs)
    let b = Array(rhs)
    var diff: UInt8 = 0
    for i in 0..<a.count {
      diff |= a[i] ^ b[i]
    }
    return diff == 0
  }

  /// Unsigned lexicographic byte comparison (`0x00 < ... < 0x7f < 0x80 < ... < 0xff`).
  public static func compareUnsigned(_ lhs: Data, _ rhs: Data) -> Int {
    let a = Array(lhs)
    let b = Array(rhs)
    let limit = min(a.count, b.count)
    for i in 0..<limit {
      if a[i] != b[i] {
        return a[i] < b[i] ? -1 : 1
      }
    }
    if a.count == b.count { return 0 }
    return a.count < b.count ? -1 : 1
  }

  public static func scopeValues(_ scope: TeamScope) throws -> [TeamCBORValue?] {
    try TeamCBOR.check(scope.instance.count == 16 && scope.team.count == 16)
    if let project = scope.project {
      try TeamCBOR.check(project.count == 16)
      return [.bytes(scope.instance), .bytes(scope.team), .bytes(project)]
    }
    return [.bytes(scope.instance), .bytes(scope.team), nil]
  }

  public static func parseHead(_ value: TeamCBORValue?) throws -> TeamHead {
    let pair = try TeamCBOR.list(value, min: 2, max: 2)
    return TeamHead(seq: try TeamCBOR.uint(pair[0]), hash: try TeamCBOR.bytes(pair[1], size: 32))
  }

  public static func headMatches(_ lhs: TeamHead, _ rhs: TeamHead?) -> Bool {
    guard let rhs else { return false }
    return lhs.seq == rhs.seq && constantTimeEqual(lhs.hash, rhs.hash)
  }

  public static func sameScope(_ lhs: TeamScope, _ rhs: TeamScope) -> Bool {
    guard constantTimeEqual(lhs.instance, rhs.instance),
      constantTimeEqual(lhs.team, rhs.team)
    else { return false }
    switch (lhs.project, rhs.project) {
    case (nil, nil): return true
    case (.some(let a), .some(let b)): return constantTimeEqual(a, b)
    default: return false
    }
  }

  /// Domain-separated message `ASCII("yuyu-team/v1/" + domain) || 0x00 || payloads...`.
  public static func domainMessage(_ domain: String, _ payloads: Data...) -> Data {
    domainMessage(domain, payloads: payloads)
  }

  static func domainMessage(_ domain: String, payloads: [Data]) -> Data {
    var out = Data("yuyu-team/v1/\(domain)".utf8)
    out.append(0x00)
    for part in payloads {
      out.append(part)
    }
    return out
  }

  /// SHA-256 of the domain-separated message.
  public static func digest(_ domain: String, _ payloads: Data...) -> Data {
    Data(SHA256.hash(data: domainMessage(domain, payloads: payloads)))
  }

  /// HKDF-SHA256 with empty salt and domain-separated info, returning 32 bytes.
  public static func derive(secret: Data, domain: String, _ payloads: Data...) -> Data {
    let info = domainMessage(domain, payloads: payloads)
    let key = HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: secret),
      salt: Data(),
      info: info,
      outputByteCount: 32
    )
    return key.withUnsafeBytes { Data($0) }
  }

  /// Epoch key check value `HKDF-SHA256(key, info = key-check message, L = 32)`.
  public static func keyCheck(scope: TeamScope, epoch: UInt64, key: Data) throws -> Data {
    try TeamCBOR.check(key.count == 32 && epoch >= 1 && epoch <= TeamCBOR.maxUint)
    var items = try scopeValues(scope)
    items.append(.uint(epoch))
    let payload = try TeamCBOR.encode(TeamCBOR.fields(items))
    return derive(secret: key, domain: "key-check", payload)
  }

  /// Validates an X25519 public key per section 1.1 (32B, high bit 0, `< p`, non-low-order).
  public static func validKEMKey(_ bytes: Data) -> Bool {
    let raw = Array(bytes)
    guard TeamEdwards25519.isBelow(raw, limit: TeamEdwards25519.fieldPrime) else { return false }
    for bad in excludedKEM where raw == bad {
      return false
    }
    return true
  }

  /// Validates an Ed25519 public key (or signature `R`) in the prime-order subgroup `[L]A == O`.
  public static func validSigningKey(_ bytes: Data) -> Bool {
    TeamEdwards25519.isValidPrimeOrderPoint(Array(bytes))
  }

  /// Validates a `(sign_pk, kem_pk)` pair from CBOR values.
  public static func validateKeys(sign: TeamCBORValue?, kem: TeamCBORValue?) throws -> TeamKeys {
    let signBytes = try TeamCBOR.bytes(sign, size: 32)
    let kemBytes = try TeamCBOR.bytes(kem, size: 32)
    try TeamCBOR.check(validSigningKey(signBytes) && validKEMKey(kemBytes))
    return TeamKeys(sign: signBytes, kem: kemBytes)
  }

  /// Validates raw `(sign_pk, kem_pk)` bytes.
  public static func validateKeys(_ keys: TeamKeys) throws {
    try TeamCBOR.check(
      keys.sign.count == 32 && keys.kem.count == 32 && validSigningKey(keys.sign)
        && validKEMKey(keys.kem))
  }

  /// Derives the 16-byte device ID from `(sign_pk, kem_pk)`.
  public static func deviceID(_ keys: TeamKeys) -> Data {
    Data(digest("device-id", keys.sign, keys.kem).prefix(16))
  }

  /// Generates a fresh Ed25519 + X25519 device key pair using CryptoKit.
  public static func generateDevice() -> TeamGeneratedDevice {
    let signKey = Curve25519.Signing.PrivateKey()
    let kemKey = Curve25519.KeyAgreement.PrivateKey()
    return TeamGeneratedDevice(
      signSeed: signKey.rawRepresentation,
      kemSecret: kemKey.rawRepresentation,
      signPublicKey: signKey.publicKey.rawRepresentation,
      kemPublicKey: kemKey.publicKey.rawRepresentation
    )
  }

  /// Computes `recipients_hash` over strictly unsigned-ascending, deduplicated 16-byte device IDs.
  public static func recipientsHash(_ ids: [Data]) throws -> Data {
    for (index, id) in ids.enumerated() {
      try TeamCBOR.check(id.count == 16)
      if index > 0 {
        try TeamCBOR.check(compareUnsigned(ids[index - 1], id) < 0)
      }
    }
    let encoded = try TeamCBOR.encode(.array(ids.map { .bytes($0) }))
    return digest("recipients", encoded)
  }

  /// Verifies an Ed25519 signature after enforcing section 1.1 prime-order and scalar pre-checks.
  public static func verify(publicKey: Data, message: Data, signature: Data) -> Bool {
    let sigBytes = Array(signature)
    guard sigBytes.count == 64 else { return false }
    let rBytes = Array(sigBytes[0..<32])
    let sBytes = Array(sigBytes[32..<64])
    guard TeamEdwards25519.isBelow(sBytes, limit: TeamEdwards25519.groupOrder),
      TeamEdwards25519.isValidPrimeOrderPoint(Array(publicKey)),
      TeamEdwards25519.isValidPrimeOrderPoint(rBytes)
    else { return false }
    guard let key = try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey) else {
      return false
    }
    return key.isValidSignature(signature, for: message)
  }

  /// Signs raw message bytes with a 32-byte Ed25519 seed using CryptoKit.
  public static func signRaw(message: Data, seed: Data) throws -> Data {
    try TeamCBOR.check(seed.count == 32)
    var seedBytes = Array(seed)
    defer { zeroize(&seedBytes) }
    do {
      let privateKey = try Curve25519.Signing.PrivateKey(rawRepresentation: seedBytes)
      return try privateKey.signature(for: message)
    } catch {
      throw TeamProtocolError(.invalidSignature)
    }
  }

  /// Derives an Ed25519 public key from a 32-byte seed.
  public static func signingPublicKey(seed: Data) throws -> Data {
    try TeamCBOR.check(seed.count == 32)
    var seedBytes = Array(seed)
    defer { zeroize(&seedBytes) }
    do {
      return try Curve25519.Signing.PrivateKey(rawRepresentation: seedBytes).publicKey
        .rawRepresentation
    } catch {
      throw TeamProtocolError(.invalidFormat)
    }
  }

  /// Derives an X25519 public key from a 32-byte raw RFC 7748 private key.
  public static func kemPublicKey(secret: Data) throws -> Data {
    try TeamCBOR.check(secret.count == 32)
    var secretBytes = Array(secret)
    defer { zeroize(&secretBytes) }
    do {
      return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: secretBytes).publicKey
        .rawRepresentation
    } catch {
      throw TeamProtocolError(.invalidFormat)
    }
  }

  /// Encodes a CBOR value and signs it under the given domain separation label.
  public static func signBody(
    domain: TeamSignDomain, value: TeamCBORValue, seed: Data
  ) throws -> TeamSigned {
    let body = try TeamCBOR.encode(value)
    let sig = try signRaw(message: domainMessage(domain.rawValue, body), seed: seed)
    return TeamSigned(body: body, signature: sig)
  }

  /// Decodes a canonical CBOR signed envelope `{0: body, 1: signature(64B)}`.
  public static func parseSigned(_ raw: Data) throws -> TeamSigned {
    let entries = try TeamCBOR.map(try TeamCBOR.decode(raw), required: [0, 1])
    return TeamSigned(
      body: try TeamCBOR.bytes(entries[0]),
      signature: try TeamCBOR.bytes(entries[1], size: 64)
    )
  }

  /// Encodes a signed record into `{0: body, 1: signature(64B)}`.
  public static func encodeSigned(_ signed: TeamSigned) throws -> Data {
    try TeamCBOR.check(signed.signature.count == 64)
    return try TeamCBOR.encode(TeamCBOR.fields([.bytes(signed.body), .bytes(signed.signature)]))
  }

  /// Computes the commit hash over canonical commit body bytes (excluding signature).
  public static func commitHash(_ body: Data) -> Data {
    digest("commit-hash", body)
  }

  /// Verifies a server commit receipt against the configured receipt verification keys.
  public static func verifyReceipt(
    scope: TeamScope, head: TeamHead, signature: Data, publicKeys: [Data]
  ) throws {
    try TeamCBOR.check(head.seq <= TeamCBOR.maxUint && head.hash.count == 32, .invalidReceipt)
    let scopeItems: [TeamCBORValue?]
    do {
      scopeItems = try scopeValues(scope)
    } catch {
      throw TeamProtocolError(.invalidReceipt)
    }
    var items = scopeItems
    items.append(.uint(head.seq))
    items.append(.bytes(head.hash))
    let payload: Data
    do {
      payload = try TeamCBOR.encode(TeamCBOR.fields(items))
    } catch {
      throw TeamProtocolError(.invalidReceipt)
    }
    let input = domainMessage("receipt", payload)
    let matched = publicKeys.contains { pk in
      verify(publicKey: pk, message: input, signature: signature)
    }
    try TeamCBOR.check(matched, .invalidReceipt)
  }

  /// Validates that `value` is a 16-byte RFC 4122 UUIDv4.
  public static func validateUUIDv4(_ value: Data) throws -> Data {
    let raw = Array(value)
    try TeamCBOR.check(raw.count == 16 && (raw[6] >> 4) == 4 && (raw[8] >> 6) == 2)
    return value
  }

  /// Extracts and validates a 16-byte RFC 4122 UUIDv4 from a CBOR value.
  public static func uuid(_ value: TeamCBORValue?) throws -> Data {
    try validateUUIDv4(try TeamCBOR.bytes(value, size: 16))
  }
}
