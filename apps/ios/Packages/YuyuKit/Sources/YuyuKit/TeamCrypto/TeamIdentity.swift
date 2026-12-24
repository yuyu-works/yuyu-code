import CryptoKit
import Foundation

/// Device applicant metadata bound into enrollment requests and invite MACs.
public struct TeamApplicant: Equatable, Hashable, Sendable {
  public let instance: Data
  public let team: Data
  public let account: Data
  public let keys: TeamKeys
  public let kind: UInt64

  public init(instance: Data, team: Data, account: Data, keys: TeamKeys, kind: UInt64) {
    self.instance = instance
    self.team = team
    self.account = account
    self.keys = keys
    self.kind = kind
  }
}

/// Verified or pending device enrollment request (section 4.1).
public struct TeamEnrollment: Equatable, Hashable, Sendable {
  public let applicant: TeamApplicant
  public let commitment: Data
  public let request: Data
  public let invite: Data?
  public let mac: Data?

  public init(
    applicant: TeamApplicant,
    commitment: Data,
    request: Data,
    invite: Data? = nil,
    mac: Data? = nil
  ) {
    self.applicant = applicant
    self.commitment = commitment
    self.request = request
    self.invite = invite
    self.mac = mac
  }
}

/// Parsed native invite deep link or four-part invite code (section 4.4).
public struct TeamInviteLink: Equatable, Hashable, Sendable {
  public let token: Data
  public let method: UInt64
  public let secret: Data?
  public let anchor: TeamHead?

  public init(token: Data, method: UInt64, secret: Data? = nil, anchor: TeamHead? = nil) {
    self.token = token
    self.method = method
    self.secret = secret
    self.anchor = anchor
  }
}

/// The code a new device shows to another device of the same account: the body of its request, and a secret that was
/// made for that request alone. The body proves nothing until it is compared with the signed request the server has.
struct TeamScanCode: Equatable, Sendable {
  let body: Data
  let enrollment: TeamEnrollment
  let secret: TeamSecret
}

/// Derived key pair for a recovery identity (kinds 3, 4, or 5).
public struct TeamRecoveryKeys: Equatable, Hashable, Sendable {
  public let signSeed: Data
  public let kemSecret: Data
  public let signPublicKey: Data
  public let kemPublicKey: Data

  public var keys: TeamKeys { TeamKeys(sign: signPublicKey, kem: kemPublicKey) }
}

/// Fingerprints, enrollment verification, commit-reveal SAS, invite parsing, and recovery codes.
public enum TeamIdentity {
  private static let crockfordAlphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8)
  private static let crockfordLookup: [UInt8: Int] = {
    var table: [UInt8: Int] = [:]
    for (idx, byte) in crockfordAlphabet.enumerated() {
      table[byte] = idx
    }
    return table
  }()

  private static func digits(_ digest: Data, count: Int) -> String {
    let raw = Array(digest)
    var parts: [String] = []
    parts.reserveCapacity(count)
    for i in 0..<count {
      var n: UInt64 = 0
      for j in 0..<5 {
        n = (n << 8) | UInt64(raw[i * 5 + j])
      }
      let rem = n % 100_000
      let chars: [UInt8] = [
        UInt8(48 + (rem / 10_000) % 10),
        UInt8(48 + (rem / 1_000) % 10),
        UInt8(48 + (rem / 100) % 10),
        UInt8(48 + (rem / 10) % 10),
        UInt8(48 + rem % 10),
      ]
      parts.append(String(decoding: chars, as: UTF8.self))
    }
    return parts.joined(separator: " ")
  }

  /// Computes the 6-group (30-digit) device fingerprint.
  public static func fingerprint(_ keys: TeamKeys) -> String {
    digits(TeamSuite.digest("fingerprint", keys.sign, keys.kem), count: 6)
  }

  /// Computes the 32-byte SAS nonce commitment `SHA-256(sas-commit || 0x00 || nonce)`.
  public static func nonceCommit(_ nonce: Data) throws -> Data {
    try TeamCBOR.check(nonce.count == 16)
    return TeamSuite.digest("sas-commit", nonce)
  }

  /// Signs and self-verifies a device enrollment request.
  public static func signEnrollment(_ enrollment: TeamEnrollment, seed: Data) throws -> TeamSigned {
    let a = enrollment.applicant
    let record = try TeamSuite.signBody(
      domain: .enrollRequest,
      value: TeamCBOR.fields([
        .bytes(a.instance),
        .bytes(a.team),
        .bytes(a.account),
        .bytes(a.keys.sign),
        .bytes(a.keys.kem),
        .uint(a.kind),
        .bytes(enrollment.commitment),
        .bytes(enrollment.request),
        enrollment.invite.map { .bytes($0) },
        enrollment.mac.map { .bytes($0) },
      ]),
      seed: seed
    )
    _ = try verifyEnrollment(record)
    return record
  }

  /// Strictly decodes and verifies a self-signed device enrollment request.
  public static func verifyEnrollment(_ record: TeamSigned) throws -> TeamEnrollment {
    let enrollment = try readEnrollment(record.body)
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: enrollment.applicant.keys.sign,
        message: TeamSuite.domainMessage("enroll-request", record.body),
        signature: record.signature
      ),
      .invalidSignature
    )
    return enrollment
  }

  /// Strictly decodes the body of a device enrollment request, whoever wrote it.
  private static func readEnrollment(_ body: Data) throws -> TeamEnrollment {
    let m = try TeamCBOR.map(
      try TeamCBOR.decode(body),
      required: [0, 1, 2, 3, 4, 5, 6, 7],
      optional: [8, 9]
    )
    try TeamCBOR.check(m[9] == nil || m[8] != nil)
    let applicant = TeamApplicant(
      instance: try TeamCBOR.bytes(m[0], size: 16),
      team: try TeamCBOR.bytes(m[1], size: 16),
      account: try TeamCBOR.bytes(m[2], size: 16),
      keys: try TeamSuite.validateKeys(sign: m[3], kem: m[4]),
      kind: try TeamCBOR.uint(m[5], min: 1, max: 2)
    )
    return TeamEnrollment(
      applicant: applicant,
      commitment: try TeamCBOR.bytes(m[6], size: 32),
      request: try TeamSuite.uuid(m[7]),
      invite: try m[8].map { try TeamCBOR.bytes($0, size: 16) },
      mac: try m[9].map { try TeamCBOR.bytes($0, size: 32) }
    )
  }

  // MARK: - Scanning a new device

  private static let scanPrefix = "yuyu-team-enroll:"

  /// Whether a code is meant to be one of a new device, also when it is damaged.
  static func isScanCode(_ text: String) -> Bool { text.hasPrefix(scanPrefix) }

  static func scanCode(body: Data, secret: Data) throws -> String {
    try TeamCBOR.check(secret.count == 16)
    return "\(scanPrefix)\(base64URL(body)).\(base64URL(secret))"
  }

  static func parseScanCode(_ input: String) throws -> TeamScanCode {
    try TeamCBOR.check(isScanCode(input))
    let parts = input.dropFirst(scanPrefix.count).split(separator: ".", omittingEmptySubsequences: false)
    try TeamCBOR.check(parts.count == 2)
    let body = try decodeStrictBase64URL(String(parts[0]))
    let secret = try decodeStrictBase64URL(String(parts[1]), byteLength: 16)
    return TeamScanCode(body: body, enrollment: try readEnrollment(body), secret: TeamSecret(secret))
  }

  /// What a device answers with once it has read the code of a request. The new device can tell by it which one did.
  static func scanAnswer(_ enrollment: TeamEnrollment, secret: Data, approver: TeamKeys) throws -> Data {
    let applicant = enrollment.applicant
    try TeamCBOR.check(secret.count == 16 && applicant.instance.count == 16 && applicant.team.count == 16)
    try TeamCBOR.check(applicant.account.count == 16)
    try TeamSuite.validateKeys(applicant.keys)
    try TeamSuite.validateKeys(approver)
    var key = Array(TeamSuite.derive(secret: secret, domain: "scan-key"))
    defer { TeamSuite.zeroize(&key) }
    let payload = try TeamCBOR.encode(
      TeamCBOR.fields([
        .bytes(applicant.instance),
        .bytes(applicant.team),
        .bytes(try TeamSuite.validateUUIDv4(enrollment.request)),
        .bytes(applicant.account),
        .array([.bytes(applicant.keys.sign), .bytes(applicant.keys.kem)]),
        .array([.bytes(approver.sign), .bytes(approver.kem)]),
      ])
    )
    let code = HMAC<SHA256>.authenticationCode(
      for: TeamSuite.domainMessage("scan-mac", payload), using: SymmetricKey(data: key))
    return Data(Data(code).prefix(16))
  }

  /// Verifies the revealed applicant nonce and locked approver challenge, returning the 3-group SAS.
  public static func safetyCode(
    enrollment: TeamEnrollment,
    reveal: Data,
    approver: TeamKeys,
    locked: Data,
    challenge: Data
  ) throws -> String {
    let computedCommit = try nonceCommit(reveal)
    try TeamCBOR.check(locked.count == 16)
    try TeamCBOR.check(
      TeamSuite.constantTimeEqual(computedCommit, enrollment.commitment)
        && TeamSuite.constantTimeEqual(locked, challenge),
      .invalidSignature
    )
    try TeamSuite.validateKeys(approver)
    let a = enrollment.applicant
    let payload = try TeamCBOR.encode(
      TeamCBOR.fields([
        .bytes(a.instance),
        .bytes(a.team),
        .bytes(a.account),
        .array([.bytes(a.keys.sign), .bytes(a.keys.kem), .bytes(reveal)]),
        .array([.bytes(approver.sign), .bytes(approver.kem), .bytes(locked)]),
      ])
    )
    return digits(TeamSuite.digest("sas", payload), count: 3)
  }

  /// Verifies that all 3 five-digit SAS groups match the expected code.
  public static func confirmCode(_ code: String, groups: [String]) throws {
    try TeamCBOR.check(groups.count == 3, .invalidSignature)
    for group in groups {
      let bytes = Array(group.utf8)
      try TeamCBOR.check(
        bytes.count == 5 && bytes.allSatisfy { $0 >= 48 && $0 <= 57 }, .invalidSignature)
    }
    let joined = Data(groups.joined(separator: " ").utf8)
    try TeamCBOR.check(TeamSuite.constantTimeEqual(joined, Data(code.utf8)), .invalidSignature)
  }

  /// Computes the directed-invite enrollment MAC (section 4.4).
  public static func enrollMac(
    applicant: TeamApplicant, invite: Data, secret: Data
  ) throws -> Data {
    try TeamCBOR.check(
      secret.count == 16 && invite.count == 16 && applicant.instance.count == 16
        && applicant.team.count == 16 && applicant.account.count == 16
        && applicant.keys.sign.count == 32 && applicant.keys.kem.count == 32
        && (applicant.kind == 1 || applicant.kind == 2)
    )
    var keyBytes = Array(TeamSuite.derive(secret: secret, domain: "enroll-key"))
    defer { TeamSuite.zeroize(&keyBytes) }
    let payload = try TeamCBOR.encode(
      TeamCBOR.fields([
        .bytes(applicant.instance),
        .bytes(applicant.team),
        .bytes(invite),
        .bytes(applicant.account),
        .bytes(applicant.keys.sign),
        .bytes(applicant.keys.kem),
        .uint(applicant.kind),
      ])
    )
    let msg = TeamSuite.domainMessage("enroll-mac", payload)
    let mac = HMAC<SHA256>.authenticationCode(for: msg, using: SymmetricKey(data: keyBytes))
    return Data(mac)
  }

  /// Verifies a directed-invite enrollment request's invite binding, target account, and MAC.
  public static func verifyInvite(
    enrollment: TeamEnrollment, invite: Data, target: Data, secret: Data
  ) throws {
    guard let eInvite = enrollment.invite, let eMac = enrollment.mac else {
      throw TeamProtocolError(.invalidSignature)
    }
    let expected = try enrollMac(applicant: enrollment.applicant, invite: invite, secret: secret)
    try TeamCBOR.check(
      TeamSuite.constantTimeEqual(eInvite, invite)
        && TeamSuite.constantTimeEqual(target, enrollment.applicant.account)
        && TeamSuite.constantTimeEqual(eMac, expected),
      .invalidSignature
    )
  }

  private static func isCanonicalLowercaseUUIDv4(_ s: String) -> Bool {
    let bytes = Array(s.utf8)
    guard bytes.count == 36 else { return false }
    func isLowerHex(_ b: UInt8) -> Bool {
      (b >= 48 && b <= 57) || (b >= 97 && b <= 102)
    }
    for (i, b) in bytes.enumerated() {
      if i == 8 || i == 13 || i == 18 || i == 23 {
        if b != 45 { return false }
      } else if i == 14 {
        if b != 52 { return false } // '4'
      } else if i == 19 {
        if b != 56 && b != 57 && b != 97 && b != 98 { return false } // '8','9','a','b'
      } else if !isLowerHex(b) {
        return false
      }
    }
    return true
  }

  private static func base64URL(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  /// - Parameter byteLength: how many bytes it has to be, nil when any number will do.
  private static func decodeStrictBase64URL(_ input: String, byteLength: Int? = nil) throws -> Data {
    let bytes = Array(input.utf8)
    if let byteLength {
      try TeamCBOR.check(bytes.count == (byteLength * 8 + 5) / 6)
    } else {
      try TeamCBOR.check(!bytes.isEmpty && bytes.count % 4 != 1)
    }
    for b in bytes {
      let valid =
        (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 45
        || b == 95
      try TeamCBOR.check(valid)
    }
    var standard = input.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let pad = (4 - (standard.count % 4)) % 4
    if pad > 0 {
      standard.append(String(repeating: "=", count: pad))
    }
    guard let decoded = Data(base64Encoded: standard), byteLength == nil || decoded.count == byteLength else {
      throw TeamProtocolError(.invalidFormat)
    }
    try TeamCBOR.check(base64URL(decoded) == input)
    return decoded
  }

  /// Parses a native deep link or four-part invite code for an explicitly selected instance.
  public static func parseInvite(
    _ input: String, instance: String, directed: Bool
  ) throws -> TeamInviteLink {
    try TeamCBOR.check(isCanonicalLowercaseUUIDv4(instance))
    let prefix = "yuyu://team/invite/\(instance)#"
    return try parseInviteCode(
      input.hasPrefix(prefix) ? String(input.dropFirst(prefix.count)) : input, directed: directed)
  }

  /// Parses what an invite says besides the server it is for.
  static func parseInviteCode(_ code: String, directed: Bool) throws -> TeamInviteLink {
    let parts = code.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
    try TeamCBOR.check(!parts.isEmpty)
    let token = try decodeStrictBase64URL(parts[0], byteLength: 32)
    if parts.count == 1 {
      return TeamInviteLink(token: token, method: 4)
    }
    try TeamCBOR.check(directed && parts.count == 4)
    let seqBytes = Array(parts[2].utf8)
    try TeamCBOR.check(!seqBytes.isEmpty)
    if seqBytes.count == 1 {
      try TeamCBOR.check(seqBytes[0] >= 48 && seqBytes[0] <= 57)
    } else {
      try TeamCBOR.check(seqBytes[0] >= 49 && seqBytes[0] <= 57)
      try TeamCBOR.check(seqBytes.dropFirst().allSatisfy { $0 >= 48 && $0 <= 57 })
    }
    guard let seq = UInt64(parts[2]), seq <= TeamCBOR.maxUint else {
      throw TeamProtocolError(.invalidFormat)
    }
    let secret = try decodeStrictBase64URL(parts[1], byteLength: 16)
    let hash = try decodeStrictBase64URL(parts[3], byteLength: 32)
    return TeamInviteLink(token: token, method: 3, secret: secret, anchor: TeamHead(seq: seq, hash: hash))
  }

  /// Derives Ed25519 and X25519 recovery keys from a 32-byte recovery seed (kinds 3, 4, or 5).
  public static func deriveRecovery(seed: Data, kind: UInt64) throws -> TeamRecoveryKeys {
    try TeamCBOR.check(seed.count == 32 && kind >= 3 && kind <= 5)
    let payload = Data([UInt8(kind)])
    var signSeed = TeamSuite.derive(secret: seed, domain: "recovery/sign", payload)
    var kemSecret = TeamSuite.derive(secret: seed, domain: "recovery/kem", payload)
    var delivered = false
    defer {
      if !delivered {
        TeamSuite.zeroize(&signSeed)
        TeamSuite.zeroize(&kemSecret)
      }
    }
    let sign = try TeamSuite.signingPublicKey(seed: signSeed)
    let kem = try TeamSuite.kemPublicKey(secret: kemSecret)
    delivered = true
    return TeamRecoveryKeys(
      signSeed: signSeed, kemSecret: kemSecret, signPublicKey: sign, kemPublicKey: kem)
  }

  /// Encodes a 32-byte recovery seed into a hyphen-grouped `YTRK` (kind 3) or `YPRK` (kind 4) code.
  public static func encodeRecoveryCode(seed: Data, kind: UInt64) throws -> String {
    try TeamCBOR.check(seed.count == 32 && (kind == 3 || kind == 4))
    let prefix = kind == 3 ? "YTRK" : "YPRK"
    var raw = [UInt8](repeating: 0, count: 33)
    var full = [UInt8](repeating: 0, count: 35)
    defer {
      TeamSuite.zeroize(&raw)
      TeamSuite.zeroize(&full)
    }
    raw[0] = UInt8(16 + kind)
    seed.withUnsafeBytes { buf in
      for i in 0..<32 { raw[i + 1] = buf[i] }
    }
    var rawData = Data(raw)
    defer { TeamSuite.zeroize(&rawData) }
    let checksum = Array(TeamSuite.digest("recovery-code", rawData).prefix(2))
    for i in 0..<33 { full[i] = raw[i] }
    full[33] = checksum[0]
    full[34] = checksum[1]

    var out = prefix
    var bits = 0
    var acc = 0
    for byte in full {
      acc = (acc << 8) | Int(byte)
      bits += 8
      while bits >= 5 {
        bits -= 5
        if out.count % 5 == 4 {
          out.append("-")
        }
        let idx = (acc >> bits) & 31
        out.append(Character(UnicodeScalar(crockfordAlphabet[idx])))
        acc &= (1 << bits) - 1
      }
    }
    return out
  }

  /// Decodes and checksum-verifies a `YTRK` (kind 3) or `YPRK` (kind 4) recovery code.
  /// Rejects `YCRS` company recovery shares with `.offlineOnly`.
  public static func decodeRecoveryCode(_ input: String, kind: UInt64) throws -> Data {
    try TeamCBOR.check(kind == 3 || kind == 4)
    var normalized: [UInt8] = []
    normalized.reserveCapacity(input.utf8.count)
    defer { TeamSuite.zeroize(&normalized) }
    for scalar in input.unicodeScalars {
      if scalar == "-" || CharacterSet.whitespacesAndNewlines.contains(scalar) {
        continue
      }
      try TeamCBOR.check(scalar.isASCII)
      var byte = UInt8(scalar.value)
      if byte >= 97 && byte <= 122 {
        byte -= 32 // ASCII lowercase -> uppercase only
      }
      normalized.append(byte)
    }
    if normalized.count >= 4
      && normalized[0] == 89 && normalized[1] == 67 && normalized[2] == 82 && normalized[3] == 83
    {
      throw TeamProtocolError(.offlineOnly)
    }
    let expectedPrefix: [UInt8] = kind == 3 ? [89, 84, 82, 75] : [89, 80, 82, 75]
    try TeamCBOR.check(normalized.count == 60 && Array(normalized.prefix(4)) == expectedPrefix)
    var data = [UInt8](repeating: 0, count: 35)
    defer { TeamSuite.zeroize(&data) }
    var bits = 0
    var acc = 0
    var pos = 0
    for byte in normalized.dropFirst(4) {
      guard let value = crockfordLookup[byte] else {
        throw TeamProtocolError(.invalidFormat)
      }
      acc = (acc << 5) | value
      bits += 5
      if bits >= 8 {
        bits -= 8
        data[pos] = UInt8((acc >> bits) & 0xff)
        pos += 1
        acc &= (1 << bits) - 1
      }
    }
    try TeamCBOR.check(pos == 35 && bits == 0 && data[0] == UInt8(16 + kind))
    var prefixData = Data(data[0..<33])
    defer { TeamSuite.zeroize(&prefixData) }
    let expectedChecksum = Data(TeamSuite.digest("recovery-code", prefixData).prefix(2))
    try TeamCBOR.check(TeamSuite.constantTimeEqual(Data(data[33..<35]), expectedChecksum))
    return Data(data[1..<33])
  }
}
