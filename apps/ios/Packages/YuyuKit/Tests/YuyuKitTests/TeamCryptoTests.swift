import CryptoKit
import Foundation
import Testing

@testable import YuyuKit

private struct TeamVector: Decodable, Sendable, CustomTestStringConvertible {
  let name: String
  let kind: String
  let input: [String: String]
  let output: [String: String]?
  let expect: String

  var testDescription: String { name }
}

private enum TeamVectorCorpus {
  static let expectedSHA256 = "b3efa5e0487d65bba0a1a5fdb826d64ba5e8a3945de79629a8fc82e5d9649ddc"

  static let rawFile: Data = {
    (try? resource("team-suite1")) ?? Data()
  }()

  static let vectors: [TeamVector] = {
    (try? JSONDecoder().decode([TeamVector].self, from: rawFile)) ?? []
  }()

  static let byName: [String: TeamVector] = {
    Dictionary(uniqueKeysWithValues: vectors.map { ($0.name, $0) })
  }()
}

// MARK: - Test-harness-only helpers (fixed-ephemeral HPKE and offline Shamir GF(256))

private enum TestHPKE {
  private static let kemSuiteID = Data("KEM".utf8) + Data([0x00, 0x20])
  private static let hpkeSuiteID = Data("HPKE".utf8) + Data([0x00, 0x20, 0x00, 0x01, 0x00, 0x02])
  private static let versionLabel = Data("HPKE-v1".utf8)

  private static func labeledExtract(
    suiteID: Data, salt: Data, label: String, ikm: Data
  ) -> HashedAuthenticationCode<SHA256> {
    let keyData = salt.isEmpty ? Data(count: 32) : salt
    var labeledIKM = versionLabel
    labeledIKM.append(suiteID)
    labeledIKM.append(Data(label.utf8))
    labeledIKM.append(ikm)
    return HMAC<SHA256>.authenticationCode(for: labeledIKM, using: SymmetricKey(data: keyData))
  }

  private static func labeledExpand(
    suiteID: Data, prk: HashedAuthenticationCode<SHA256>, label: String, info: Data, length: Int
  ) -> Data {
    var labeledInfo = Data([UInt8((length >> 8) & 0xff), UInt8(length & 0xff)])
    labeledInfo.append(versionLabel)
    labeledInfo.append(suiteID)
    labeledInfo.append(Data(label.utf8))
    labeledInfo.append(info)
    let expanded = HKDF<SHA256>.expand(
      pseudoRandomKey: prk, info: labeledInfo, outputByteCount: length)
    return expanded.withUnsafeBytes { Data($0) }
  }

  /// RFC 9180 Base mode DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-256-GCM with a fixed
  /// ephemeral key, confined to the vector test harness.
  static func deterministicSeal(
    ephemeralSecret: Data,
    recipientPublicKey: Data,
    info: Data,
    aad: Data,
    plaintext: Data
  ) throws -> Data {
    let skE = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: ephemeralSecret)
    let pkR = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: recipientPublicKey)
    let enc = skE.publicKey.rawRepresentation
    let dh = try skE.sharedSecretFromKeyAgreement(with: pkR).withUnsafeBytes { Data($0) }
    var kemContext = Data(capacity: 64)
    kemContext.append(enc)
    kemContext.append(recipientPublicKey)

    let eaePRK = labeledExtract(suiteID: kemSuiteID, salt: Data(), label: "eae_prk", ikm: dh)
    let sharedSecret = labeledExpand(
      suiteID: kemSuiteID, prk: eaePRK, label: "shared_secret", info: kemContext, length: 32)

    let pskIDHash = Data(
      labeledExtract(suiteID: hpkeSuiteID, salt: Data(), label: "psk_id_hash", ikm: Data()))
    let infoHash = Data(
      labeledExtract(suiteID: hpkeSuiteID, salt: Data(), label: "info_hash", ikm: info))
    var context = Data([0x00])
    context.append(pskIDHash)
    context.append(infoHash)

    let secret = labeledExtract(
      suiteID: hpkeSuiteID, salt: sharedSecret, label: "secret", ikm: Data())
    let key = labeledExpand(
      suiteID: hpkeSuiteID, prk: secret, label: "key", info: context, length: 32)
    let baseNonce = labeledExpand(
      suiteID: hpkeSuiteID, prk: secret, label: "base_nonce", info: context, length: 12)

    let box = try AES.GCM.seal(
      plaintext,
      using: SymmetricKey(data: key),
      nonce: try AES.GCM.Nonce(data: baseNonce),
      authenticating: aad
    )
    return enc + Data(box.ciphertext) + box.tag
  }

  /// Opens an arbitrary RFC 9180 Base mode message with CryptoKit `HPKE.Recipient`.
  static func open(
    recipientSecret: Data,
    sealed: Data,
    info: Data,
    aad: Data
  ) throws -> Data {
    let raw = Array(sealed)
    let skR = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: recipientSecret)
    var recipient = try HPKE.Recipient(
      privateKey: skR,
      ciphersuite: TeamEnvelope.ciphersuite,
      info: info,
      encapsulatedKey: Data(raw[0..<32])
    )
    return try recipient.open(Data(raw[32..<raw.count]), authenticating: aad)
  }
}

private enum TestShamir {
  private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8)

  private static func gfMul(_ a: UInt8, _ b: UInt8) -> UInt8 {
    var x = a
    var y = b
    var result: UInt8 = 0
    for _ in 0..<8 {
      if (y & 1) != 0 { result ^= x }
      let hi = x & 0x80
      x &<<= 1
      if hi != 0 { x ^= 0x1b }
      y &>>= 1
    }
    return result
  }

  private static func gfInv(_ a: UInt8) -> UInt8 {
    var base = a
    var exp: UInt8 = 254
    var result: UInt8 = 1
    while exp > 0 {
      if (exp & 1) != 0 { result = gfMul(result, base) }
      base = gfMul(base, base)
      exp >>= 1
    }
    return result
  }

  static func decodeOfflineShare(_ code: String, expectedDeviceIDHex: String) throws -> [UInt8] {
    // Online clients must reject YCRS shares immediately with offline_only.
    #expect(throws: TeamProtocolError(.offlineOnly)) {
      _ = try TeamIdentity.decodeRecoveryCode(code, kind: 3)
    }
    guard code.count == 68, code.hasPrefix("YCRS") else {
      throw TeamProtocolError(.invalidFormat)
    }
    var bytes = [UInt8](repeating: 0, count: 40)
    var bits = 0
    var acc = 0
    var pos = 0
    for ch in code.dropFirst(4).utf8 {
      guard let idx = alphabet.firstIndex(of: ch) else {
        throw TeamProtocolError(.invalidFormat)
      }
      acc = (acc << 5) | idx
      bits += 5
      if bits >= 8 {
        bits -= 8
        bytes[pos] = UInt8((acc >> bits) & 0xff)
        pos += 1
        acc &= (1 << bits) - 1
      }
    }
    guard pos == 40,
      bytes[0] == 18,
      toHex(Data(bytes[1..<5])) == String(expectedDeviceIDHex.prefix(8)),
      TeamSuite.constantTimeEqual(
        Data(bytes[38..<40]),
        Data(TeamSuite.digest("recovery-share", Data(bytes[0..<38])).prefix(2))
      )
    else {
      throw TeamProtocolError(.invalidFormat)
    }
    return Array(bytes[5..<38])
  }

  static func combine(_ shares: [[UInt8]]) throws -> Data {
    guard shares.count >= 2, let shareLen = shares.first?.count, shareLen == 33 else {
      throw TeamProtocolError(.invalidFormat)
    }
    let xs = shares.map { $0[32] }
    var out = [UInt8](repeating: 0, count: 32)
    for byteIndex in 0..<32 {
      var acc: UInt8 = 0
      for i in 0..<shares.count {
        var num: UInt8 = 1
        var den: UInt8 = 1
        for j in 0..<shares.count where i != j {
          num = gfMul(num, xs[j])
          den = gfMul(den, xs[i] ^ xs[j])
        }
        acc ^= gfMul(shares[i][byteIndex], gfMul(num, gfInv(den)))
      }
      out[byteIndex] = acc
    }
    return Data(out)
  }
}

// MARK: - Snapshot cache for chain-dependent vectors

private final class SnapshotResolver {
  private var cache: [String: TeamChainState] = [:]

  func snapshot(_ name: String) throws -> TeamChainState {
    if let existing = cache[name] { return existing }
    guard let vector = TeamVectorCorpus.byName[name] else {
      throw TeamProtocolError(.invalidFormat)
    }
    let input = vector.input
    let prev: TeamChainState
    if let prevName = input["prev"], !prevName.isEmpty {
      prev = try snapshot(prevName)
    } else {
      let scope = TeamScope(
        instance: fromHex(input["instance"]!),
        team: fromHex(input["group"]!),
        project: input["project"].flatMap { $0.isEmpty ? nil : fromHex($0) }
      )
      prev = try TeamChain.initial(scope: scope, mode: input["mode"] == "1" ? 1 : 2)
    }
    let teamState: TeamChainState?
    if let teamName = input["team"], !teamName.isEmpty {
      teamState = try snapshot(teamName)
    } else {
      teamState = nil
    }
    let next = try TeamChain.receive(
      prev,
      record: try TeamSuite.parseSigned(fromHex(input["signed"]!)),
      receipt: fromHex(input["receipt"]!),
      publicKeys: [fromHex(input["server"]!)],
      team: teamState
    )
    cache[name] = next
    return next
  }

  func verifiedCommit(_ name: String) throws -> TeamVerifiedCommit {
    guard let vector = TeamVectorCorpus.byName[name] else {
      throw TeamProtocolError(.invalidFormat)
    }
    let input = vector.input
    let signed = try TeamSuite.parseSigned(fromHex(input["signed"]!))
    let commit = try TeamCommit.parse(signed.body)
    let account: Data?
    if let teamName = input["team"], !teamName.isEmpty {
      account = try snapshot(teamName).devices[commit.signer]?.account
    } else {
      account = nil
    }
    let state = try snapshot(name)
    return TeamVerifiedCommit(commit: commit, hash: state.head!.hash, account: account)
  }
}

// MARK: - Vector execution

private func executeVector(_ vector: TeamVector, resolver: SnapshotResolver) throws {
  let i = vector.input
  let o = vector.output ?? [:]
  func read(_ key: String) -> Data { fromHex(i[key] ?? "") }
  func signed() throws -> TeamSigned { try TeamSuite.parseSigned(read("signed")) }

  switch vector.kind {
  case "verify":
    try TeamCBOR.check(
      TeamSuite.verify(publicKey: read("key"), message: read("msg"), signature: read("sig")),
      .invalidSignature
    )

  case "signKey":
    try TeamCBOR.check(TeamSuite.validSigningKey(read("key")))

  case "kem":
    try TeamCBOR.check(TeamSuite.validKEMKey(read("key")))

  case "recipients":
    let items = try TeamCBOR.list(try TeamCBOR.decode(read("ids")))
    let ids = try items.map { try TeamCBOR.bytes($0, size: 16) }
    let hash = try TeamSuite.recipientsHash(ids)
    #expect(toHex(hash) == o["hash"])

  case "cbor":
    _ = try TeamCBOR.decode(read("raw"), allowText: i["text"] == "true")

  case "hpke":
    let sk = read("sk")
    let pkR = try TeamSuite.kemPublicKey(secret: sk)
    let info = read("info")
    let aad = read("aad")
    let plain = fromHex(o["plain"]!)
    let sealed = try TestHPKE.deterministicSeal(
      ephemeralSecret: read("ek"),
      recipientPublicKey: pkR,
      info: info,
      aad: aad,
      plaintext: plain
    )
    #expect(toHex(sealed) == i["sealed"])
    let opened = try TestHPKE.open(
      recipientSecret: sk, sealed: read("sealed"), info: info, aad: aad)
    #expect(opened == plain)

  case "envelope":
    let scope = TeamScope(
      instance: read("instance"),
      team: read("team"),
      project: i["project"].flatMap { $0.isEmpty ? nil : fromHex($0) }
    )
    guard let epoch = UInt64(i["epoch"] ?? "") else {
      throw TeamProtocolError(.invalidEnvelope)
    }
    let ctx = TeamEnvelopeContext(
      scope: scope,
      epoch: epoch,
      recipient: read("recipient"),
      check: read("check")
    )
    let sk = read("sk")
    let key = try TeamEnvelope.open(ctx, privateKey: sk, sealed: read("sealed"))
    #expect(toHex(key) == o["plain"])
    let info = try TeamEnvelope.info(ctx)
    #expect(toHex(info) == o["info"])
    #expect(try TeamSuite.keyCheck(scope: scope, epoch: epoch, key: key) == ctx.check)
    let pkR = try TeamSuite.kemPublicKey(secret: sk)
    let exact = try TestHPKE.deterministicSeal(
      ephemeralSecret: read("ek"),
      recipientPublicKey: pkR,
      info: info,
      aad: Data(),
      plaintext: key
    )
    #expect(toHex(exact) == i["sealed"])
    let fresh = try TeamEnvelope.seal(ctx, recipientPublicKey: pkR, key: key)
    #expect(fresh.count == 80)
    #expect(try TeamEnvelope.open(ctx, privateKey: sk, sealed: fresh) == key)

  case "derive":
    let kind = UInt64(i["kind"]!)!
    let k = try TeamIdentity.deriveRecovery(seed: read("seed"), kind: kind)
    #expect(toHex(k.signPublicKey) == o["sign"])
    #expect(toHex(k.kemPublicKey) == o["kem"])
    #expect(toHex(TeamSuite.deviceID(k.keys)) == o["id"])
    #expect(TeamIdentity.fingerprint(k.keys) == o["fingerprint"])

  case "code":
    let kind = UInt64(i["kind"]!)!
    let seed = try TeamIdentity.decodeRecoveryCode(i["code"]!, kind: kind)
    #expect(toHex(seed) == o["seed"])
    let canonical = try TeamIdentity.encodeRecoveryCode(seed: seed, kind: kind)
      .replacingOccurrences(of: "-", with: "")
    #expect(canonical == o["canonical"])

  case "shares":
    let shareA = try TestShamir.decodeOfflineShare(i["a"]!, expectedDeviceIDHex: i["id"]!)
    let shareB = try TestShamir.decodeOfflineShare(i["b"]!, expectedDeviceIDHex: i["id"]!)
    let seed = try TestShamir.combine([shareA, shareB])
    #expect(toHex(seed) == o["seed"])
    let derived = try TeamIdentity.deriveRecovery(seed: seed, kind: 5)
    #expect(toHex(TeamSuite.deviceID(derived.keys)) == i["id"])

  case "enroll":
    let enrollment = try TeamIdentity.verifyEnrollment(try signed())
    try TeamIdentity.verifyInvite(
      enrollment: enrollment,
      invite: enrollment.invite!,
      target: enrollment.applicant.account,
      secret: read("secret")
    )
    #expect(toHex(enrollment.mac!) == o["mac"])
    #expect(toHex(enrollment.commitment) == o["commitment"])

  case "sas":
    let enrollRecord = try TeamSuite.parseSigned(
      fromHex(TeamVectorCorpus.byName[i["enroll"]!]!.input["signed"]!))
    let enrollment = try TeamIdentity.verifyEnrollment(enrollRecord)
    try TeamIdentity.verifyInvite(
      enrollment: enrollment,
      invite: enrollment.invite!,
      target: enrollment.applicant.account,
      secret: read("secret")
    )
    let code = try TeamIdentity.safetyCode(
      enrollment: enrollment,
      reveal: read("reveal"),
      approver: TeamKeys(sign: read("sign"), kem: read("kem")),
      locked: read("locked"),
      challenge: read("challenge")
    )
    let groups = (i["groups"] ?? "").split(separator: " ", omittingEmptySubsequences: false)
      .map(String.init)
    try TeamIdentity.confirmCode(code, groups: groups)
    #expect(code == o["code"])

  case "invite":
    let link = try TeamIdentity.parseInvite(i["uri"]!, instance: i["instance"]!, directed: true)
    #expect(toHex(link.token) == o["token"])
    #expect(link.method == (o["parts"] == "1" ? 4 : 3))

  case "accept":
    let s = try signed()
    _ = try TeamCBOR.decode(s.body)
    try TeamCBOR.check(
      TeamSuite.verify(
        publicKey: read("key"),
        message: TeamSuite.domainMessage("transfer-accept", s.body),
        signature: s.signature
      ),
      .invalidSignature
    )

  case "chain":
    let state = try resolver.snapshot(vector.name)
    #expect(state.head == TeamHead(seq: UInt64(o["seq"]!)!, hash: fromHex(o["hash"]!)))
    #expect(state.epoch == UInt64(o["epoch"]!)!)
    let encodedRecipients = try TeamCBOR.encode(.array(state.recipients.map { .bytes($0) }))
    #expect(toHex(encodedRecipients) == o["recipients"])

  case "anchors":
    let rawRecord = fromHex(TeamVectorCorpus.byName[i["record"]!]!.input["signed"]!)
    let commit = try TeamCommit.parse(try TeamSuite.parseSigned(rawRecord).body)
    let rows = try TeamCBOR.list(try TeamCBOR.decode(read("expected")))
    var expected: [Data: TeamHead] = [:]
    for row in rows {
      let cols = try TeamCBOR.list(row, min: 3, max: 3)
      let id = try TeamCBOR.bytes(cols[0])
      let h = try TeamSuite.parseHead(.array([cols[1], cols[2]]))
      expected[id] = h
    }
    try TeamChain.checkAnchors(commit.anchors, expected: expected)

  case "preview":
    try TeamLocal.confirmPreview(
      preview: TeamPreviewSummary(recovery: UInt64(i["preview"]!)!),
      actual: TeamPreviewSummary(recovery: UInt64(i["actual"]!)!),
      confirmed: i["confirmed"] == "true"
    )

  case "version":
    try TeamLocal.checkVersion(
      before: TeamVersionPoint(
        version: UInt64(i["before"]!)!,
        team: TeamHead(seq: UInt64(i["from"]!)!, hash: Data(count: 32))
      ),
      after: TeamVersionPoint(
        version: UInt64(i["after"]!)!,
        team: TeamHead(seq: UInt64(i["to"]!)!, hash: Data(count: 32))
      )
    )

  case "union":
    let decodedRows = try TeamCBOR.list(try TeamCBOR.decode(read("rows")))
    var rowsByVersion: [UInt64: [TeamCBORValue]] = [:]
    for (idx, row) in decodedRows.enumerated() {
      rowsByVersion[UInt64(idx + 1)] = try TeamCBOR.list(row)
    }
    let start = UInt64(i["start"]!)!
    let end = UInt64(i["end"]!)!
    let selected = Array(start...end)
    let merged = try TeamLocal.mergeWithdrawals(selected: selected, rows: rowsByVersion)
    #expect(merged.count == 1)
    #expect(try TeamCBOR.uint(merged[0][4]) == UInt64(o["action"]!)!)

  case "effective":
    let historyNames = i["history"]!.split(separator: ",").map(String.init)
    let projectHistory = try historyNames.map { try resolver.verifiedCommit($0) }
    let revokeCommit = try resolver.verifiedCommit(i["revocation"]!)
    let key = TeamObjectKey(type: 1, id: projectHistory[0].commit.project!)
    for early in [true, false] {
      if early {
        _ = try TeamLocal.effective(project: projectHistory, team: [])
      } else if let firstAnchor = revokeCommit.commit.anchors.first {
        let prefixCount = min(Int(firstAnchor.head.seq) + 1, projectHistory.count)
        _ = try TeamLocal.effective(
          project: Array(projectHistory.prefix(prefixCount)), team: [revokeCommit])
      }
      let result = try TeamLocal.effective(project: projectHistory, team: [revokeCommit])
      let markedStr = result.marked.sorted().map(String.init).joined(separator: ",")
      let versionsStr = (result.versions[key] ?? []).map(String.init).joined(separator: ",")
      #expect(markedStr == o["marked"])
      #expect(String(result.pauseWrites) == o["paused"])
      #expect(versionsStr == o["versions"])
    }

  case "receipt":
    let v = TeamVectorCorpus.byName[i["record"]!]!.input
    _ = try TeamChain.receive(
      try resolver.snapshot(v["prev"]!),
      record: try TeamSuite.parseSigned(fromHex(v["signed"]!)),
      receipt: read("proof"),
      publicKeys: [read("key")]
    )

  case "collection":
    let state = try resolver.snapshot(i["prev"]!)
    var envelopes: [Data: Data] = [:]
    for (k, v) in i where k != "prev" {
      envelopes[fromHex(k)] = Data(count: Int(v)!)
    }
    try TeamChain.checkEnvelopes(state, envelopes: envelopes)

  case "replay":
    let source = TeamVectorCorpus.byName[i["record"]!]!.input
    let s = try TeamSuite.parseSigned(fromHex(source["signed"]!))
    let prev = (i["prev"] ?? "").isEmpty ? nil : try resolver.snapshot(i["prev"]!)
    let stored = (i["stored"] ?? "").isEmpty ? nil : read("stored")
    let result = try TeamChain.replay(
      maintenance: i["maintenance"] == "true",
      state: prev,
      record: s,
      receipt: read("receipt"),
      publicKeys: [fromHex(source["server"]!)],
      storedHash: stored
    )
    if stored == nil {
      #expect(result.head == (try resolver.snapshot(i["record"]!)).head)
    }

  case "padding":
    let size = Int(i["size"]!)!
    let padded = try TeamObject.pad7816(Data(count: size), type: 3)
    #expect(padded.count == Int(o["size"]!)!)
    #expect(try TeamObject.unpad7816(padded, type: 3).count == size)

  case "unpad":
    _ = try TeamObject.unpad7816(read("data"), type: 3)

  case "payload":
    let type = UInt64(i["type"]!)!
    let validated = try TeamObject.validatePayload(type: type, raw: read("raw"))
    #expect(toHex(try TeamCBOR.encode(validated, allowText: true)) == i["raw"])

  case "object":
    let pubState = try resolver.snapshot(i["publication"]!)
    var pub = pubState.publications.values.first!
    if i["case"] == "digest" {
      var bytes = Array(pub.digest)
      bytes[0] &+= 1
      pub.digest = Data(bytes)
    }
    if i["case"] == "older" {
      pub.version += 1
    }
    let s = try signed()
    let teamState = (i["team"] ?? "").isEmpty ? nil : try resolver.snapshot(i["team"]!)
    let verified = try TeamObject.verifyObject(
      state: try resolver.snapshot(i["prev"]!),
      team: teamState,
      record: s,
      ciphertext: read("ct"),
      publication: i["case"] == "absent" ? nil : pub
    )
    let dek = try TeamObject.unwrapDEK(
      key: read("key"),
      nonce: verified.wrapNonce,
      wrapped: verified.wrappedDEK,
      aad: try TeamObject.wrapAAD(verified.context)
    )
    #expect(toHex(dek) == i["dek"])
    let encrypted = try TeamObject.encryptObject(
      dek: dek,
      nonce: verified.nonce,
      header: s.body,
      plain: read("plain"),
      type: verified.context.type
    )
    #expect(toHex(encrypted) == i["ct"])
    let decrypted = try TeamObject.decryptObject(
      dek: dek,
      nonce: verified.nonce,
      header: s.body,
      ciphertext: read("ct"),
      type: verified.context.type
    )
    #expect(toHex(decrypted) == i["plain"])

  case "aad":
    _ = try TeamObject.decryptObject(
      dek: read("dek"),
      nonce: read("nonce"),
      header: read("header"),
      ciphertext: read("ct"),
      type: 1
    )

  case "rewrap":
    let m = try TeamCBOR.map(
      try TeamCBOR.decode(read("original")),
      required: [0, 1, 2, 4, 5, 6, 7],
      optional: [3]
    )
    let original = TeamObjectContext(
      scope: TeamScope(
        instance: try TeamCBOR.bytes(m[1], size: 16),
        team: try TeamCBOR.bytes(m[2], size: 16),
        project: try m[3].map { try TeamCBOR.bytes($0, size: 16) }
      ),
      type: try TeamCBOR.uint(m[4]),
      id: try TeamCBOR.bytes(m[5], size: 16),
      version: try TeamCBOR.uint(m[6]),
      epoch: try TeamCBOR.uint(m[7])
    )
    let verified = try TeamObject.verifyRewrap(
      state: try resolver.snapshot(i["prev"]!),
      team: try resolver.snapshot(i["team"]!),
      record: try signed(),
      original: original
    )
    let dek = try TeamObject.unwrapDEK(
      key: read("key"),
      nonce: verified.wrapNonce,
      wrapped: verified.wrappedDEK,
      aad: try TeamObject.wrapAAD(verified.context)
    )
    #expect(toHex(dek) == o["dek"])

  default:
    Issue.record("Unknown vector kind: \(vector.kind)")
  }
}

// MARK: - Test suites

@Suite struct TeamCryptoVectors {
  @Test func matchesCloudSuite1VectorFileSHA256() {
    let raw = TeamVectorCorpus.rawFile
    #expect(!raw.isEmpty)
    #expect(toHex(Data(SHA256.hash(data: raw))) == TeamVectorCorpus.expectedSHA256)
    #expect(TeamVectorCorpus.vectors.count == 336)
    #expect(TeamVectorCorpus.byName.count == 336)
    let positive = TeamVectorCorpus.vectors.filter { $0.expect == "ok" }.count
    let negative = TeamVectorCorpus.vectors.filter { $0.expect != "ok" }.count
    #expect(positive == 138)
    #expect(negative == 198)
  }

  @Test func passesAll336InteroperabilityVectors() {
    let resolver = SnapshotResolver()
    var passed = 0
    for vector in TeamVectorCorpus.vectors {
      var reason = "ok"
      do {
        try executeVector(vector, resolver: resolver)
      } catch let error as TeamProtocolError {
        reason = error.code.rawValue
      } catch {
        Issue.record("Unexpected non-protocol error on \(vector.name): \(error)")
        continue
      }
      #expect(
        reason == vector.expect,
        "Vector \(vector.name) (\(vector.kind)): got \(reason), want \(vector.expect)"
      )
      if reason == vector.expect {
        passed += 1
      }
    }
    #expect(passed == 336)
  }
}

@Suite struct TeamCryptoSecurityChecks {
  @Test func edwards25519RejectsAllTorsionAndMixedOrderPoints() throws {
    // Basepoint B must be accepted.
    let basepoint = fromHex("5866666666666666666666666666666666666666666666666666666666666666")
    #expect(TeamSuite.validSigningKey(basepoint))

    // All 8 torsion points (order 1, 2, 4, 8) and non-canonical negative zero encodings.
    let smallOrderYHex = [
      "0000000000000000000000000000000000000000000000000000000000000000",
      "0100000000000000000000000000000000000000000000000000000000000000",
      "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
      "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    ]
    for hexY in smallOrderYHex {
      let base = Array(fromHex(hexY))
      #expect(!TeamSuite.validSigningKey(Data(base)))
      var flipped = base
      flipped[31] |= 0x80
      #expect(!TeamSuite.validSigningKey(Data(flipped)))
    }

    // All 7 non-trivial mixed-order coset points B + T_i (orders 2L, 4L, 8L).
    let mixedOrderPoints = [
      "5252cc0a7f208133b620acbd4537eba2a4123bf0a8c2e4f980c3b31bb69765ea",
      "9bad33f580df7ecc49df5342bac8145d5bedc40f573d1b067f3c4ce449689a15",
      "9599999999999999999999999999999999999999999999999999999999999999",
      "98519eadf35b995233b51b5cd23e9cc5a28b639b5a4af0ec903cb960d81b7819",
      "13661d745ad63221ca5da0456fa618713511dc60668aa464e55b09a20ff7fc1d",
      "da99e28ba529cdde35a25fba9059e78ecaee239f99755b9b1aa4f65df00803e2",
      "55ae61520ca466adcc4ae4a32dc1633a5d749c64a5b50f136fc3469f27e487e6",
    ]
    for hexPoint in mixedOrderPoints {
      #expect(!TeamSuite.validSigningKey(fromHex(hexPoint)))
    }

    // Non-canonical y >= p (p and p + 1) and wrong lengths.
    #expect(!TeamSuite.validSigningKey(fromHex("edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f")))
    #expect(!TeamSuite.validSigningKey(fromHex("eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f")))
    #expect(!TeamSuite.validSigningKey(Data(count: 31)))
    #expect(!TeamSuite.validSigningKey(Data(count: 33)))

    // Fresh CryptoKit Ed25519 keys pass validation and round-trip sign/verify.
    for _ in 0..<16 {
      let dev = TeamSuite.generateDevice()
      #expect(TeamSuite.validSigningKey(dev.signPublicKey))
      #expect(TeamSuite.validKEMKey(dev.kemPublicKey))
      let msg = Data("suite1-self-test".utf8)
      let sig = try TeamSuite.signRaw(message: msg, seed: dev.signSeed)
      #expect(TeamSuite.verify(publicKey: dev.signPublicKey, message: msg, signature: sig))
    }
  }

  @Test func commitEnforcesSingleCommitOperationCapOf64() throws {
    let instance = fromHex("01000000000040008000000000000000")
    let team = fromHex("02000000000040008000000000000000")
    let signer = fromHex("04000000000040008000000000000000")
    let prev = Data(repeating: 0xaa, count: 32)
    let account = fromHex("05000000000040008000000000000000")

    func encodedCommit(opCount: Int) throws -> Data {
      let ops = (0..<opCount).map { _ in TeamOperation.memberJoin(account: account) }
      let commit = TeamCommit(
        instance: instance,
        team: team,
        seq: 1,
        previous: prev,
        signer: signer,
        ops: ops,
        time: 1_700_000_000
      )
      return try TeamCBOR.encode(commit.cborValue)
    }

    let parsed64 = try TeamCommit.parse(try encodedCommit(opCount: 64))
    #expect(parsed64.ops.count == 64)

    #expect(throws: TeamProtocolError(.invalidFormat)) {
      _ = try TeamCommit.parse(try encodedCommit(opCount: 0))
    }
    #expect(throws: TeamProtocolError(.invalidFormat)) {
      _ = try TeamCommit.parse(try encodedCommit(opCount: 65))
    }
  }

  @Test func ownerDisabledPolicyMatchesSection39Allowlist() {
    let allowed: [TeamOwnerDisabledAction] = [
      .read,
      .writeResource,
      .exportAudit,
      .autoRekey,
      .recovery,
      .disabledOwnerTransfer,
    ]
    let blocked: [TeamOwnerDisabledAction] = [
      .modifyTeamMember,
      .manageInvites,
      .createProject,
      .modifyProjectMember,
      .publishControlObject,
      .normalTransferOrDissolve,
      .approveOrdinaryDevice,
    ]
    for action in allowed {
      #expect(TeamOwnerDisabledPolicy.isAllowed(action))
    }
    for action in blocked {
      #expect(!TeamOwnerDisabledPolicy.isAllowed(action))
    }
  }

  @Test func enrollmentAndObjectRoundTripWithCryptoKit() throws {
    let dev = TeamSuite.generateDevice()
    let instance = fromHex("01000000000040008000000000000000")
    let team = fromHex("02000000000040008000000000000000")
    let account = fromHex("06000000000040008000000000000000")
    let requestID = fromHex("07000000000040008000000000000000")
    let inviteID = fromHex("08000000000040008000000000000000")
    let nonce = fromHex("09000000000040008000000000000000")
    let secret = fromHex("0a000000000040008000000000000000")
    let applicant = TeamApplicant(
      instance: instance, team: team, account: account, keys: dev.keys, kind: 2)
    let mac = try TeamIdentity.enrollMac(applicant: applicant, invite: inviteID, secret: secret)
    let enrollment = TeamEnrollment(
      applicant: applicant,
      commitment: try TeamIdentity.nonceCommit(nonce),
      request: requestID,
      invite: inviteID,
      mac: mac
    )
    let signed = try TeamIdentity.signEnrollment(enrollment, seed: dev.signSeed)
    let verified = try TeamIdentity.verifyEnrollment(signed)
    #expect(verified == enrollment)
    try TeamIdentity.verifyInvite(
      enrollment: verified, invite: inviteID, target: account, secret: secret)
  }
}
