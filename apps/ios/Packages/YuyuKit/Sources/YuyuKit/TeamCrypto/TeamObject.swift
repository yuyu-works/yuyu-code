import CryptoKit
import Foundation

/// Object identity and scope context bound into DEK wrapping AAD and headers.
public struct TeamObjectContext: Equatable, Hashable, Sendable {
  public let scope: TeamScope
  public let type: UInt64
  public let id: Data
  public let version: UInt64
  public let epoch: UInt64

  public init(scope: TeamScope, type: UInt64, id: Data, version: UInt64, epoch: UInt64) {
    self.scope = scope
    self.type = type
    self.id = id
    self.version = version
    self.epoch = epoch
  }
}

/// Verified object header or rewrap header fields extracted after chain and signature checks.
public struct TeamVerifiedObject: Equatable, Hashable, Sendable {
  public let context: TeamObjectContext
  public let signer: Data
  public let signerPublicKey: Data
  public let teamHead: TeamHead
  public let projectHead: TeamHead?
  public let nonce: Data
  public let wrapNonce: Data
  public let wrappedDEK: Data
}

/// Sealed encrypted object bundle ready for upload.
public struct TeamSealedObject: Equatable, Hashable, Sendable {
  public let body: Data
  public let ciphertext: Data
  public let signature: Data
}

/// Suite 1 encrypted objects, ISO 7816-4 padding, DEK wrapping, payloads, and rewraps (sections 5.4-5.7).
public enum TeamObject {
  private static let tagBytes = 16
  private static let maxResourceBytes = 256 << 10
  private static let maxControlBytes = 32 << 10

  /// Builds the `wrap` AAD for DEK wrapping and rewrapping.
  public static func wrapAAD(_ ctx: TeamObjectContext) throws -> Data {
    try TeamCBOR.check(
      ctx.type >= 1 && ctx.type <= 5 && ctx.id.count == 16 && ctx.version >= 1
        && ctx.version <= TeamCBOR.maxUint && ctx.epoch >= 1 && ctx.epoch <= TeamCBOR.maxUint)
    var items: [TeamCBORValue?] = [.uint(1)]
    items.append(contentsOf: try TeamSuite.scopeValues(ctx.scope))
    items.append(.uint(ctx.type))
    items.append(.bytes(ctx.id))
    items.append(.uint(ctx.version))
    items.append(.uint(ctx.epoch))
    return TeamSuite.domainMessage("wrap", try TeamCBOR.encode(TeamCBOR.fields(items)))
  }

  /// Builds the `object` AAD for content encryption.
  public static func objectAAD(_ header: Data) -> Data {
    TeamSuite.domainMessage("object", header)
  }

  /// Computes `SHA-256(header || ciphertext)` anchored by `op 9` / `op 28`.
  public static func objectDigest(header: Data, ciphertext: Data) -> Data {
    var hasher = SHA256()
    hasher.update(data: header)
    hasher.update(data: ciphertext)
    return Data(hasher.finalize())
  }

  private static func bucket(_ size: Int) throws -> Int {
    try TeamCBOR.check(size > 0)
    if size <= 4096 { return ((size + 255) / 256) * 256 }
    if size <= 65536 { return ((size + 1023) / 1024) * 1024 }
    return ((size + 16383) / 16384) * 16384
  }

  private static func maxPlaintextBytes(for type: UInt64) -> Int {
    type == 3 ? maxResourceBytes : maxControlBytes
  }

  private static func pad7816Bytes(_ plain: Data, type: UInt64) throws -> [UInt8] {
    let length = try bucket(plain.count + 1)
    try TeamCBOR.check(length <= maxPlaintextBytes(for: type), .invalidObject)
    var out = [UInt8](repeating: 0, count: length)
    plain.withUnsafeBytes { buf in
      for i in 0..<buf.count { out[i] = buf[i] }
    }
    out[plain.count] = 0x80
    return out
  }

  /// Applies ISO/IEC 7816-4 padding up to the minimum bucket boundary.
  public static func pad7816(_ plain: Data, type: UInt64) throws -> Data {
    var out = try pad7816Bytes(plain, type: type)
    defer { TeamSuite.zeroize(&out) }
    return Data(out)
  }

  /// Strips ISO/IEC 7816-4 padding and verifies the minimum bucket boundary.
  public static func unpad7816(_ padded: Data, type: UInt64) throws -> Data {
    let maxBytes = maxPlaintextBytes(for: type)
    try TeamCBOR.check(
      !padded.isEmpty && padded.count <= maxBytes && padded.count % 256 == 0, .invalidObject)
    return try padded.withUnsafeBytes { buf in
      var index = buf.count - 1
      while index >= 0 && buf[index] == 0 {
        index -= 1
      }
      try TeamCBOR.check(index >= 0 && buf[index] == 0x80, .invalidObject)
      try TeamCBOR.check(try bucket(index + 1) == buf.count, .invalidObject)
      guard index > 0, let ptr = buf.baseAddress else { return Data() }
      return Data(bytes: ptr, count: index)
    }
  }

  /// Wraps a 32-byte DEK with AES-256-GCM returning 48 bytes (`ct(32B) || tag(16B)`).
  public static func wrapDEK(key: Data, nonce: Data, dek: Data, aad: Data) throws -> Data {
    try TeamCBOR.check(key.count == 32 && nonce.count == 12 && dek.count == 32)
    do {
      let box = try AES.GCM.seal(
        dek,
        using: SymmetricKey(data: key),
        nonce: try AES.GCM.Nonce(data: nonce),
        authenticating: aad
      )
      return Data(box.ciphertext) + box.tag
    } catch {
      throw TeamProtocolError(.invalidObject)
    }
  }

  /// Unwraps a 48-byte wrapped DEK (`ct(32B) || tag(16B)`).
  public static func unwrapDEK(key: Data, nonce: Data, wrapped: Data, aad: Data) throws -> Data {
    let wrappedBytes = Array(wrapped)
    guard key.count == 32, nonce.count == 12, wrappedBytes.count == 48 else {
      throw TeamProtocolError(.invalidObject)
    }
    do {
      let box = try AES.GCM.SealedBox(
        nonce: try AES.GCM.Nonce(data: nonce),
        ciphertext: Data(wrappedBytes[0..<32]),
        tag: Data(wrappedBytes[32..<48])
      )
      var plain = try AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: aad)
      defer { TeamSuite.zeroize(&plain) }
      try TeamCBOR.check(plain.count == 32, .invalidObject)
      return TeamSuite.copyData(plain)
    } catch {
      throw TeamProtocolError(.invalidObject)
    }
  }

  /// Pads and encrypts object plaintext with AES-256-GCM returning `ct || tag(16B)`.
  public static func encryptObject(
    dek: Data, nonce: Data, header: Data, plain: Data, type: UInt64
  ) throws -> Data {
    try TeamCBOR.check(dek.count == 32 && nonce.count == 12)
    var padded = try pad7816Bytes(plain, type: type)
    defer { TeamSuite.zeroize(&padded) }
    do {
      let box = try AES.GCM.seal(
        padded,
        using: SymmetricKey(data: dek),
        nonce: try AES.GCM.Nonce(data: nonce),
        authenticating: objectAAD(header)
      )
      return Data(box.ciphertext) + box.tag
    } catch {
      throw TeamProtocolError(.invalidObject)
    }
  }

  /// Decrypts `ct || tag(16B)` and removes/verifies ISO 7816-4 minimum-bucket padding.
  public static func decryptObject(
    dek: Data, nonce: Data, header: Data, ciphertext: Data, type: UInt64
  ) throws -> Data {
    let ctBytes = Array(ciphertext)
    guard dek.count == 32, nonce.count == 12, ctBytes.count > tagBytes else {
      throw TeamProtocolError(.invalidObject)
    }
    do {
      let split = ctBytes.count - tagBytes
      let box = try AES.GCM.SealedBox(
        nonce: try AES.GCM.Nonce(data: nonce),
        ciphertext: Data(ctBytes[0..<split]),
        tag: Data(ctBytes[split..<ctBytes.count])
      )
      var padded = try AES.GCM.open(
        box, using: SymmetricKey(data: dek), authenticating: objectAAD(header))
      defer { TeamSuite.zeroize(&padded) }
      return try unpad7816(padded, type: type)
    } catch {
      throw TeamProtocolError(.invalidObject)
    }
  }

  /// Strictly validates decrypted object payload CBOR schemas for types 1 through 5 (section 5.7).
  public static func validatePayload(type: UInt64, raw: Data) throws -> TeamCBORValue {
    let value = try TeamCBOR.decode(raw, allowText: true)
    func text(_ item: TeamCBORValue?, min: Int, max: Int) throws -> String {
      guard case .text(let string) = item else {
        throw TeamProtocolError(.invalidFormat)
      }
      let utf8Count = string.utf8.count
      try TeamCBOR.check(utf8Count >= min && utf8Count <= max)
      return string
    }
    switch type {
    case 1:
      let m = try TeamCBOR.map(value, required: [0], optional: [1])
      _ = try text(m[0], min: 1, max: 128)
      if let desc = m[1] { _ = try text(desc, min: 0, max: 2048) }
    case 2:
      let m = try TeamCBOR.map(value, required: [0, 1], optional: [2, 3, 4])
      _ = try TeamCBOR.uint(m[0], min: 1, max: 4)
      let url = try text(m[1], min: 1, max: 1024)
      try TeamCBOR.check(!url.contains("?") && !url.contains("#") && !url.contains("@"))
      if let immutableID = m[2] { _ = try text(immutableID, min: 1, max: 256) }
      if let defaultBranch = m[3] { _ = try text(defaultBranch, min: 1, max: 256) }
      if let displayName = m[4] { _ = try text(displayName, min: 1, max: 128) }
    case 3:
      let m = try TeamCBOR.map(value, required: [0, 1, 2], optional: [3])
      _ = try TeamCBOR.uint(m[0], min: 1, max: 2)
      _ = try text(m[1], min: 1, max: 128)
      _ = try text(m[2], min: 0, max: maxResourceBytes)
      if let summary = m[3] { _ = try text(summary, min: 0, max: 512) }
    case 4, 5:
      let m = try TeamCBOR.map(value, required: [0])
      let entries = try TeamCBOR.list(m[0])
      let rowLen = Int(type)
      for entry in entries {
        let row = try TeamCBOR.list(entry, min: rowLen, max: rowLen)
        _ = try TeamCBOR.bytes(row[0], size: 16)
        _ = try TeamCBOR.uint(row[1], min: 1, max: 2)
        _ = try TeamCBOR.uint(row[2], min: 1)
        if type == 4 {
          _ = try TeamCBOR.bytes(row[3], size: 32)
        } else {
          _ = try TeamCBOR.uint(row[3], min: 1, max: 4)
          _ = try TeamCBOR.uint(row[4], min: 1, max: 2)
        }
      }
    default:
      throw TeamProtocolError(.invalidFormat)
    }
    return value
  }

  private static func parseAuthor(
    state: TeamChainState, team: TeamChainState?, record: TeamSigned, rewrap: Bool
  ) throws -> TeamVerifiedObject {
    try TeamCBOR.check(!state.recovering, .commitForbidden)
    var required: [UInt8] = [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12]
    if !rewrap { required.append(13) }
    let m = try TeamCBOR.map(
      try TeamCBOR.decode(record.body),
      required: required,
      optional: [3, 10]
    )
    let scope = TeamScope(
      instance: try TeamCBOR.bytes(m[1], size: 16),
      team: try TeamCBOR.bytes(m[2], size: 16),
      project: try m[3].map { try TeamCBOR.bytes($0, size: 16) }
    )
    let ctx = TeamObjectContext(
      scope: scope,
      type: try TeamCBOR.uint(m[4], min: 1, max: 5),
      id: try TeamCBOR.bytes(m[5], size: 16),
      version: try TeamCBOR.uint(m[6], min: 1),
      epoch: try TeamCBOR.uint(m[7], min: 1)
    )
    try TeamCBOR.check(
      try TeamCBOR.uint(m[0]) == 1
        && TeamSuite.sameScope(ctx.scope, state.scope)
        && TeamChain.validObjectID(state, type: ctx.type, id: ctx.id)
        && (ctx.scope.project != nil) == (m[10] != nil)
    )
    let th = try TeamSuite.parseHead(m[9])
    let ph = try m[10].map { try TeamSuite.parseHead($0) }
    let t: TeamChainState
    if state.scope.project != nil {
      guard let teamRef = team,
        teamRef.scope.project == nil,
        TeamSuite.constantTimeEqual(teamRef.scope.instance, state.scope.instance),
        TeamSuite.constantTimeEqual(teamRef.scope.team, state.scope.team),
        TeamSuite.headMatches(th, teamRef.head),
        let ph,
        TeamSuite.headMatches(ph, state.head),
        let stateTeamHead = state.teamHead,
        th.seq >= stateTeamHead.seq
      else {
        throw TeamProtocolError(.chainConflict)
      }
      t = teamRef
    } else {
      try TeamCBOR.check(TeamSuite.headMatches(th, state.head), .chainConflict)
      t = state
    }
    try TeamCBOR.check(state.epoch == ctx.epoch, .staleEpoch)

    let signer = try TeamCBOR.bytes(m[8], size: 16)
    guard let device = t.devices[signer],
      !device.revoked,
      device.kind <= 2,
      let account = device.account,
      state.scope.project != nil
        ? TeamChain.lead(state, team: t, account: account)
        : TeamChain.manager(t, account: account)
    else {
      throw TeamProtocolError(.commitForbidden)
    }

    let nonce = try TeamCBOR.bytes(m[11], size: 12)
    let wrapNonce = try TeamCBOR.bytes(m[rewrap ? 11 : 12], size: 12)
    let wrapped = try TeamCBOR.bytes(m[rewrap ? 12 : 13], size: 48)
    return TeamVerifiedObject(
      context: ctx,
      signer: signer,
      signerPublicKey: device.keys.sign,
      teamHead: th,
      projectHead: ph,
      nonce: nonce,
      wrapNonce: wrapNonce,
      wrappedDEK: wrapped
    )
  }

  /// Verifies an object's header, size bucketing, publication anchor (types 1/2/4/5), and signature.
  public static func verifyObject(
    state: TeamChainState,
    team: TeamChainState?,
    record: TeamSigned,
    ciphertext: Data,
    publication: TeamPublication? = nil
  ) throws -> TeamVerifiedObject {
    let header = try parseAuthor(state: state, team: team, record: record, rewrap: false)
    let plainLen = ciphertext.count - tagBytes
    try TeamCBOR.check(
      plainLen > 0 && plainLen <= maxPlaintextBytes(for: header.context.type)
        && (try bucket(plainLen)) == plainLen,
      .invalidObject
    )
    if header.context.type != 3 {
      guard let pub = publication,
        pub.version == header.context.version,
        pub.type == header.context.type,
        TeamSuite.constantTimeEqual(pub.id, header.context.id),
        TeamSuite.constantTimeEqual(pub.signer, header.signer),
        TeamSuite.headMatches(pub.previous, state.head),
        TeamSuite.headMatches(pub.team, header.teamHead),
        TeamSuite.constantTimeEqual(pub.digest, objectDigest(header: record.body, ciphertext: ciphertext))
      else {
        throw TeamProtocolError(.invalidObject)
      }
    }
    let ctHash = Data(SHA256.hash(data: ciphertext))
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: header.signerPublicKey,
        message: TeamSuite.domainMessage("object-sig", record.body, ctHash),
        signature: record.signature
      ),
      .invalidSignature
    )
    return header
  }

  /// Verifies a DEK rewrap record against the original object context and current chain snapshots.
  public static func verifyRewrap(
    state: TeamChainState,
    team: TeamChainState?,
    record: TeamSigned,
    original: TeamObjectContext
  ) throws -> TeamVerifiedObject {
    let header = try parseAuthor(state: state, team: team, record: record, rewrap: true)
    try TeamCBOR.check(
      TeamSuite.sameScope(header.context.scope, original.scope)
        && header.context.type == original.type
        && TeamSuite.constantTimeEqual(header.context.id, original.id)
        && header.context.version == original.version
    )
    try TeamCBOR.check(header.context.epoch > original.epoch, .staleEpoch)
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: header.signerPublicKey,
        message: TeamSuite.domainMessage("rewrap-sig", record.body),
        signature: record.signature
      ),
      .invalidSignature
    )
    return header
  }

  private static func randomNonce() -> Data {
    Data(AES.GCM.Nonce())
  }

  private static func randomKeyData() -> Data {
    SymmetricKey(size: .bits256).withUnsafeBytes { raw in
      guard let ptr = raw.baseAddress else { return Data() }
      return Data(bytes: ptr, count: raw.count)
    }
  }

  /// Validates plaintext, wraps a fresh DEK, encrypts, signs, and self-checks a new object version.
  public static func sealObject(
    context: TeamObjectContext,
    state: TeamChainState,
    team: TeamChainState?,
    signer: Data,
    seed: Data,
    scopeKey: Data,
    plain: Data
  ) throws -> TeamSealedObject {
    _ = try validatePayload(type: context.type, raw: plain)
    let nonce = randomNonce()
    let wrapNonce = randomNonce()
    var dek = randomKeyData()
    defer { TeamSuite.zeroize(&dek) }
    guard let teamHead = (team ?? state).head else {
      throw TeamProtocolError(.chainConflict)
    }
    let projectHead: TeamHead? = context.scope.project != nil ? state.head : nil
    let wrapped = try wrapDEK(key: scopeKey, nonce: wrapNonce, dek: dek, aad: try wrapAAD(context))
    let body = try TeamCBOR.encode(
      TeamCBOR.fields([
        .uint(1),
        .bytes(context.scope.instance),
        .bytes(context.scope.team),
        context.scope.project.map { .bytes($0) },
        .uint(context.type),
        .bytes(context.id),
        .uint(context.version),
        .uint(context.epoch),
        .bytes(signer),
        teamHead.cborValue,
        projectHead?.cborValue,
        .bytes(nonce),
        .bytes(wrapNonce),
        .bytes(wrapped),
      ])
    )
    let ciphertext = try encryptObject(
      dek: dek, nonce: nonce, header: body, plain: plain, type: context.type)
    let ctHash = Data(SHA256.hash(data: ciphertext))
    let signature = try TeamSuite.signRaw(
      message: TeamSuite.domainMessage("object-sig", body, ctHash), seed: seed)
    let verified = try parseAuthor(
      state: state, team: team, record: TeamSigned(body: body, signature: signature), rewrap: false)
    let expectedPK = try TeamSuite.signingPublicKey(seed: seed)
    try TeamCBOR.check(
      TeamSuite.constantTimeEqual(verified.signerPublicKey, expectedPK), .commitForbidden)
    return TeamSealedObject(body: body, ciphertext: ciphertext, signature: signature)
  }

  /// Creates, signs, and self-verifies a DEK rewrap record for the current scope epoch.
  public static func rewrap(
    original: TeamObjectContext,
    state: TeamChainState,
    team: TeamChainState?,
    signer: Data,
    seed: Data,
    scopeKey: Data,
    dek: Data
  ) throws -> TeamSigned {
    let nonce = randomNonce()
    let targetContext = TeamObjectContext(
      scope: original.scope,
      type: original.type,
      id: original.id,
      version: original.version,
      epoch: state.epoch
    )
    let wrapped = try wrapDEK(
      key: scopeKey, nonce: nonce, dek: dek, aad: try wrapAAD(targetContext))
    guard let teamHead = (team ?? state).head else {
      throw TeamProtocolError(.chainConflict)
    }
    let projectHead: TeamHead? = original.scope.project != nil ? state.head : nil
    let record = try TeamSuite.signBody(
      domain: .rewrapSig,
      value: TeamCBOR.fields([
        .uint(1),
        .bytes(original.scope.instance),
        .bytes(original.scope.team),
        original.scope.project.map { .bytes($0) },
        .uint(original.type),
        .bytes(original.id),
        .uint(original.version),
        .uint(state.epoch),
        .bytes(signer),
        teamHead.cborValue,
        projectHead?.cborValue,
        .bytes(nonce),
        .bytes(wrapped),
      ]),
      seed: seed
    )
    _ = try verifyRewrap(state: state, team: team, record: record, original: original)
    return record
  }
}
