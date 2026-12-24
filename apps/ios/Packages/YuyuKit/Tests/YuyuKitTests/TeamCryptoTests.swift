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
  static let expectedSHA256 = "01502d9849aa9984aacb35871b01003ed2b81581d30639ee4ca1d292ec491131"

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

// MARK: - Snapshot cache and independent dual-chain replay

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
}

/// Replays both chains from genesis independently of the snapshot cache.
/// When `projectFirst` is true, syncs the referenced team prefix before each project commit.
private func replayHistories(
  _ input: [String: String], projectFirst: Bool = false
) throws -> (project: [TeamVerifiedCommit], team: [TeamVerifiedCommit]) {
  var project: [TeamVerifiedCommit] = []
  var team: [TeamVerifiedCommit] = []
  let teamNames = (input["teamHistory"] ?? "").split(separator: ",").map(String.init)
  var teams: [TeamChainState] = []
  var state: TeamChainState?

  func readStep(_ name: String, prev: TeamChainState?, ref: TeamChainState?) throws -> (
    TeamChainState, TeamVerifiedCommit
  ) {
    guard let i = TeamVectorCorpus.byName[name]?.input else {
      throw TeamProtocolError(.invalidFormat)
    }
    let signed = try TeamSuite.parseSigned(fromHex(i["signed"]!))
    let commit = try TeamCommit.parse(signed.body)
    let before: TeamChainState
    if let prev {
      before = prev
    } else {
      let scope = TeamScope(
        instance: fromHex(i["instance"]!),
        team: fromHex(i["group"]!),
        project: i["project"].flatMap { $0.isEmpty ? nil : fromHex($0) }
      )
      before = try TeamChain.initial(scope: scope, mode: i["mode"] == "1" ? 1 : 2)
    }
    let after = try TeamChain.receive(
      before,
      record: signed,
      receipt: fromHex(i["receipt"]!),
      publicKeys: [fromHex(i["server"]!)],
      team: ref
    )
    let account = ref?.devices[commit.signer]?.account
    let row = TeamVerifiedCommit(commit: commit, hash: after.head!.hash, account: account)
    return (after, row)
  }

  func syncTeam(to count: Int) throws {
    while teams.count < count {
      let (after, row) = try readStep(teamNames[teams.count], prev: teams.last, ref: nil)
      teams.append(after)
      team.append(row)
    }
  }

  if !projectFirst {
    try syncTeam(to: teamNames.count)
  }
  for name in (input["history"] ?? "").split(separator: ",").map(String.init) {
    guard let i = TeamVectorCorpus.byName[name]?.input else {
      throw TeamProtocolError(.invalidFormat)
    }
    guard let teamName = i["team"], let ref = teamNames.firstIndex(of: teamName) else {
      throw TeamProtocolError(.syncRequired)
    }
    try syncTeam(to: ref + 1)
    let (after, row) = try readStep(name, prev: state, ref: teams[ref])
    state = after
    project.append(row)
    let allAnchorsReached = team.allSatisfy { teamEntry in
      teamEntry.commit.anchors.allSatisfy { anchor in
        !TeamSuite.constantTimeEqual(anchor.project, row.commit.project!)
          || anchor.head.seq < UInt64(project.count)
      }
    }
    if projectFirst || allAnchorsReached {
      _ = try TeamLocal.effective(project: project, team: team)
    }
  }
  try syncTeam(to: teamNames.count)
  return (project, team)
}

// MARK: - Vector execution

private func executeVector(_ vector: TeamVector, resolver: SnapshotResolver) throws {
  let i = vector.input
  let o = vector.output ?? [:]
  let expectOK = vector.expect == "ok"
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
    guard expectOK else { return }
    #expect(toHex(hash) == o["hash"])

  case "cbor":
    _ = try TeamCBOR.decode(read("raw"), allowText: i["text"] == "true")

  case "hpke":
    let sk = read("sk")
    let pkR = try TeamSuite.kemPublicKey(secret: sk)
    let info = read("info")
    let aad = read("aad")
    let opened = try TestHPKE.open(
      recipientSecret: sk, sealed: read("sealed"), info: info, aad: aad)
    guard expectOK else { return }
    let plain = fromHex(try #require(o["plain"]))
    #expect(opened == plain)
    let sealed = try TestHPKE.deterministicSeal(
      ephemeralSecret: read("ek"),
      recipientPublicKey: pkR,
      info: info,
      aad: aad,
      plaintext: plain
    )
    #expect(toHex(sealed) == i["sealed"])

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
    guard expectOK else { return }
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
    let kind = UInt64(try #require(i["kind"])) ?? 0
    let k = try TeamIdentity.deriveRecovery(seed: read("seed"), kind: kind)
    guard expectOK else { return }
    #expect(toHex(k.signPublicKey) == o["sign"])
    #expect(toHex(k.kemPublicKey) == o["kem"])
    #expect(toHex(TeamSuite.deviceID(k.keys)) == o["id"])
    #expect(TeamIdentity.fingerprint(k.keys) == o["fingerprint"])

  case "code":
    let kind = UInt64(try #require(i["kind"])) ?? 0
    let seed = try TeamIdentity.decodeRecoveryCode(try #require(i["code"]), kind: kind)
    guard expectOK else { return }
    #expect(toHex(seed) == o["seed"])
    let canonical = try TeamIdentity.encodeRecoveryCode(seed: seed, kind: kind)
      .replacingOccurrences(of: "-", with: "")
    #expect(canonical == o["canonical"])

  case "shares":
    let expectedID = try #require(i["id"])
    let shareA = try TestShamir.decodeOfflineShare(try #require(i["a"]), expectedDeviceIDHex: expectedID)
    let shareB = try TestShamir.decodeOfflineShare(try #require(i["b"]), expectedDeviceIDHex: expectedID)
    let seed = try TestShamir.combine([shareA, shareB])
    guard expectOK else { return }
    #expect(toHex(seed) == o["seed"])
    let derived = try TeamIdentity.deriveRecovery(seed: seed, kind: 5)
    #expect(toHex(TeamSuite.deviceID(derived.keys)) == expectedID)

  case "enroll":
    let enrollment = try TeamIdentity.verifyEnrollment(try signed())
    try TeamIdentity.verifyInvite(
      enrollment: enrollment,
      invite: try #require(enrollment.invite),
      target: enrollment.applicant.account,
      secret: read("secret")
    )
    guard expectOK else { return }
    #expect(toHex(try #require(enrollment.mac)) == o["mac"])
    #expect(toHex(enrollment.commitment) == o["commitment"])

  case "sas":
    let enrollName = try #require(i["enroll"])
    let enrollRecord = try TeamSuite.parseSigned(
      fromHex(try #require(TeamVectorCorpus.byName[enrollName]?.input["signed"])))
    let enrollment = try TeamIdentity.verifyEnrollment(enrollRecord)
    try TeamIdentity.verifyInvite(
      enrollment: enrollment,
      invite: try #require(enrollment.invite),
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
    guard expectOK else { return }
    #expect(code == o["code"])

  case "invite":
    let link = try TeamIdentity.parseInvite(
      try #require(i["uri"]), instance: try #require(i["instance"]), directed: true)
    guard expectOK else { return }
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
    guard expectOK else { return }
    let seq = try #require(o["seq"].flatMap(UInt64.init))
    let hash = fromHex(try #require(o["hash"]))
    let epoch = try #require(o["epoch"].flatMap(UInt64.init))
    let members = try #require(o["members"].flatMap(Int.init))
    #expect(state.head == TeamHead(seq: seq, hash: hash))
    #expect(state.epoch == epoch)
    #expect(String(state.recovering) == o["recovering"])
    #expect(state.members.count == members)
    let encodedRecipients = try TeamCBOR.encode(.array(state.recipients.map { .bytes($0) }))
    #expect(toHex(encodedRecipients) == o["recipients"])

  case "anchors":
    let recordName = try #require(i["record"])
    let rawRecord = fromHex(try #require(TeamVectorCorpus.byName[recordName]?.input["signed"]))
    let commit = try TeamCommit.parse(try TeamSuite.parseSigned(rawRecord).body)
    if let projectHeadName = i["projectHead"], !projectHeadName.isEmpty {
      let state = try resolver.snapshot(projectHeadName)
      let projectID = try #require(state.scope.project)
      let head = try #require(state.head)
      try TeamChain.checkAnchors(commit.anchors, expected: [projectID: head])
    }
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
      preview: TeamPreviewSummary(recovery: try #require(i["preview"].flatMap(UInt64.init))),
      actual: TeamPreviewSummary(recovery: try #require(i["actual"].flatMap(UInt64.init))),
      confirmed: i["confirmed"] == "true"
    )

  case "version":
    try TeamLocal.checkVersion(
      before: TeamVersionPoint(
        version: try #require(i["before"].flatMap(UInt64.init)),
        team: TeamHead(seq: try #require(i["from"].flatMap(UInt64.init)), hash: Data(count: 32))
      ),
      after: TeamVersionPoint(
        version: try #require(i["after"].flatMap(UInt64.init)),
        team: TeamHead(seq: try #require(i["to"].flatMap(UInt64.init)), hash: Data(count: 32))
      )
    )

  case "union":
    let sourceName = try #require(i["source"])
    let sourceInput = try #require(TeamVectorCorpus.byName[sourceName]?.input)
    let (project, team) = try replayHistories(sourceInput)
    let eff = try TeamLocal.effective(project: project, team: team)
    let projectID = try #require(project.first?.commit.project)
    let selected = eff.versions[TeamObjectKey(type: 5, id: projectID)] ?? []
    let decodedRows = try TeamCBOR.list(try TeamCBOR.decode(read("rows")))
    var rowsByVersion: [UInt64: [TeamCBORValue]] = [:]
    for (idx, row) in decodedRows.enumerated() {
      rowsByVersion[UInt64(idx + 1)] = try TeamCBOR.list(row)
    }
    if let missingStr = i["missing"], !missingStr.isEmpty, let missing = UInt64(missingStr) {
      rowsByVersion.removeValue(forKey: missing)
    }
    let merged = try TeamLocal.mergeWithdrawals(selected: selected, rows: rowsByVersion)
    guard expectOK else { return }
    let expectedCount = try #require(o["count"].flatMap(Int.init))
    let expectedAction = try #require(o["action"].flatMap(UInt64.init))
    let resourceHex = try #require(i["resource"])
    #expect(merged.count == expectedCount)
    let matchedRow = merged.first { row in
      (try? toHex(TeamCBOR.bytes(row[0]))) == resourceHex
    }
    let row = try #require(matchedRow)
    #expect(try TeamCBOR.uint(row[4]) == expectedAction)

  case "effective":
    for projectFirst in [true, false] {
      let (project, team) = try replayHistories(i, projectFirst: projectFirst)
      let result = try TeamLocal.effective(project: project, team: team)
      guard expectOK else { continue }
      let lastProject = try #require(project.last)
      let lastTeam = try #require(team.last)
      var output: [String: String] = [
        "teamHash": toHex(lastTeam.hash),
        "projectHash": toHex(lastProject.hash),
        "marked": result.marked.sorted().map(String.init).joined(separator: ","),
        "paused": String(result.pauseWrites),
      ]
      for (key, latest) in result.latest {
        let type = String(key.type)
        let selected = result.versions[key] ?? []
        output["selected\(type)"] = selected.map(String.init).joined(separator: ",")
        output["required\(type)"] = TeamLocal.requiredVersions(selected: selected, latest: latest)
          .map(String.init).joined(separator: ",")
      }
      #expect(output == o)
    }

  case "receipt":
    let recordName = try #require(i["record"])
    let v = try #require(TeamVectorCorpus.byName[recordName]?.input)
    _ = try TeamChain.receive(
      try resolver.snapshot(try #require(v["prev"])),
      record: try TeamSuite.parseSigned(fromHex(try #require(v["signed"]))),
      receipt: read("proof"),
      publicKeys: [read("key")]
    )

  case "collection":
    let state = try resolver.snapshot(try #require(i["prev"]))
    var envelopes: [Data: Data] = [:]
    for (k, v) in i where k != "prev" {
      envelopes[fromHex(k)] = Data(count: Int(v) ?? 0)
    }
    try TeamChain.checkEnvelopes(state, envelopes: envelopes)

  case "resume":
    let prevName = try #require(i["prev"])
    let firstName = try #require(i["first"])
    let nextName = try #require(i["next"])
    let doneName = try #require(i["done"])
    var state = try resolver.snapshot(prevName)
    for stepName in [firstName, nextName, doneName] {
      let row = try #require(TeamVectorCorpus.byName[stepName]?.input)
      state = try TeamChain.receive(
        state,
        record: try TeamSuite.parseSigned(fromHex(try #require(row["signed"]))),
        receipt: fromHex(try #require(row["receipt"])),
        publicKeys: [fromHex(try #require(row["server"]))],
        team: try resolver.snapshot(try #require(row["team"]))
      )
      guard expectOK else { continue }
      #expect(state == (try resolver.snapshot(stepName)))
      #expect(state.recovering == (stepName != doneName))
    }
    guard expectOK else { return }
    #expect(toHex(try #require(state.head?.hash)) == o["hash"])

  case "replay":
    let recordName = try #require(i["record"])
    let source = try #require(TeamVectorCorpus.byName[recordName]?.input)
    let s = try TeamSuite.parseSigned(fromHex(try #require(source["signed"])))
    let prev = (i["prev"] ?? "").isEmpty ? nil : try resolver.snapshot(try #require(i["prev"]))
    let stored = (i["stored"] ?? "").isEmpty ? nil : read("stored")
    let result = try TeamChain.replay(
      maintenance: i["maintenance"] == "true",
      state: prev,
      record: s,
      receipt: read("receipt"),
      publicKeys: [fromHex(try #require(source["server"]))],
      storedHash: stored
    )
    guard expectOK else { return }
    if stored == nil {
      #expect(result.head == (try resolver.snapshot(recordName)).head)
    }

  case "padding":
    let size = try #require(i["size"].flatMap(Int.init))
    let padded = try TeamObject.pad7816(Data(count: size), type: 3)
    guard expectOK else { return }
    #expect(padded.count == (try #require(o["size"].flatMap(Int.init))))
    #expect(try TeamObject.unpad7816(padded, type: 3).count == size)

  case "unpad":
    _ = try TeamObject.unpad7816(read("data"), type: 3)

  case "payload":
    let type = try #require(i["type"].flatMap(UInt64.init))
    let validated = try TeamObject.validatePayload(type: type, raw: read("raw"))
    guard expectOK else { return }
    #expect(toHex(try TeamCBOR.encode(validated, allowText: true)) == i["raw"])

  case "object":
    let pubState = try resolver.snapshot(try #require(i["publication"]))
    var pub = try #require(pubState.publications.values.first)
    if i["case"] == "digest" {
      var bytes = Array(pub.digest)
      bytes[0] &+= 1
      pub.digest = Data(bytes)
    }
    if i["case"] == "older" {
      pub.version += 1
    }
    let s = try signed()
    let teamState = (i["team"] ?? "").isEmpty ? nil : try resolver.snapshot(try #require(i["team"]))
    let verified = try TeamObject.verifyObject(
      state: try resolver.snapshot(try #require(i["prev"])),
      team: teamState,
      record: s,
      ciphertext: read("ct"),
      publication: i["case"] == "absent" ? nil : pub
    )
    guard expectOK else { return }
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
      state: try resolver.snapshot(try #require(i["prev"])),
      team: try resolver.snapshot(try #require(i["team"])),
      record: try signed(),
      original: original
    )
    guard expectOK else { return }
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
    #expect(TeamVectorCorpus.vectors.count == 455)
    #expect(TeamVectorCorpus.byName.count == 455)
    let positive = TeamVectorCorpus.vectors.filter { $0.expect == "ok" }.count
    let negative = TeamVectorCorpus.vectors.filter { $0.expect != "ok" }.count
    #expect(positive == 210)
    #expect(negative == 245)
  }

  @Test func passesAll455InteroperabilityVectors() {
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
    #expect(passed == 455)
  }
}

/// The code of a new device, and what the device that read it answers with. All clients share these vectors, which are
/// a file of their own.
@Suite struct TeamScanVectors {
  private static let file = (try? resource("team-scan")) ?? Data()
  private static let vectors = (try? JSONDecoder().decode([TeamVector].self, from: file)) ?? []

  @Test func theFileIsTheOneAllClientsShare() {
    #expect(
      toHex(Data(SHA256.hash(data: Self.file))) == "636eb18396f5935a420c08822c58c49c0bbeeb127f8a769e490d77660ff1a379")
    #expect(Self.vectors.count == 8)
  }

  @Test(arguments: vectors) private func passes(_ vector: TeamVector) throws {
    func read(_ key: String) -> Data { fromHex(vector.input[key] ?? "") }
    let code = try #require(vector.input["code"])
    guard let output = vector.output else {
      let error = #expect(throws: TeamProtocolError.self) { try TeamIdentity.parseScanCode(code) }
      #expect(error?.code.rawValue == vector.expect)
      return
    }
    let scan = try TeamIdentity.parseScanCode(code)
    #expect(try TeamIdentity.scanCode(body: scan.body, secret: scan.secret.bytes) == code)
    let approver = TeamKeys(sign: read("sign"), kem: read("kem"))
    let answer = try TeamIdentity.scanAnswer(scan.enrollment, secret: scan.secret.bytes, approver: approver)
    #expect(toHex(answer) == output["answer"])
    #expect((answer == read("nonce")) == (vector.expect == "ok"))
  }

  @Test func printingACodeShowsNoSecret() throws {
    let code = try #require(Self.vectors.first?.input["code"])
    let scan = try TeamIdentity.parseScanCode(code)
    #expect(!"\(scan) \(String(reflecting: scan))".contains(scan.secret.bytes.base64EncodedString()))
    var dumped = ""
    dump(scan, to: &dumped)
    #expect(dumped.contains("secret"))
    #expect(!dumped.contains("2B2B") && !dumped.contains("43, 43"))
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

  @Test func sensitiveBufferCleanupPreservesReturnedValuesAndHandlesErrors() throws {
    // 1. Envelope seal/open success and failure paths.
    let dev = TeamSuite.generateDevice()
    let scope = TeamScope(
      instance: fromHex("01000000000040008000000000000000"),
      team: fromHex("02000000000040008000000000000000")
    )
    let key = Data((0..<32).map { UInt8($0 + 1) })
    let check = try TeamSuite.keyCheck(scope: scope, epoch: 1, key: key)
    let ctx = TeamEnvelopeContext(
      scope: scope, epoch: 1, recipient: TeamSuite.deviceID(dev.keys), check: check)
    let sealed = try TeamEnvelope.seal(ctx, recipientPublicKey: dev.kemPublicKey, key: key)
    let opened = try TeamEnvelope.open(ctx, privateKey: dev.kemSecret, sealed: sealed)
    #expect(opened == key)
    var wrongCheck = Array(check)
    wrongCheck[0] ^= 0xff
    let badCtx = TeamEnvelopeContext(
      scope: scope, epoch: 1, recipient: ctx.recipient, check: Data(wrongCheck))
    #expect(throws: TeamProtocolError(.invalidEnvelope)) {
      _ = try TeamEnvelope.open(badCtx, privateKey: dev.kemSecret, sealed: sealed)
    }

    // 2. Recovery code encode/decode and derivation paths.
    let seed = Data((0..<32).map { UInt8(0xa0 &+ $0) })
    let code = try TeamIdentity.encodeRecoveryCode(seed: seed, kind: 3)
    #expect(try TeamIdentity.decodeRecoveryCode(code, kind: 3) == seed)
    #expect(throws: TeamProtocolError(.invalidFormat)) {
      _ = try TeamIdentity.decodeRecoveryCode(code, kind: 4)
    }
    let derived = try TeamIdentity.deriveRecovery(seed: seed, kind: 3)
    #expect(derived.signPublicKey == (try TeamSuite.signingPublicKey(seed: derived.signSeed)))
    #expect(derived.kemPublicKey == (try TeamSuite.kemPublicKey(secret: derived.kemSecret)))

    // 3. Object pad/unpad and encrypt/decrypt success, encrypt-error, and unpad-error paths.
    let dek = Data((0..<32).map { UInt8(0x50 &+ $0) })
    let nonce = Data((0..<12).map { UInt8($0 + 1) })
    let header = Data("header".utf8)
    let plain = Data("plaintext-survives-local-zeroize".utf8)
    let ct = try TeamObject.encryptObject(
      dek: dek, nonce: nonce, header: header, plain: plain, type: 1)
    let roundTrip = try TeamObject.decryptObject(
      dek: dek, nonce: nonce, header: header, ciphertext: ct, type: 1)
    #expect(roundTrip == plain)

    // Oversized plaintext triggers encryptObject failure path.
    #expect(throws: TeamProtocolError(.invalidObject)) {
      _ = try TeamObject.encryptObject(
        dek: dek, nonce: nonce, header: header, plain: Data(count: 32 << 10), type: 1)
    }

    // Valid AES-GCM ciphertext containing malformed ISO 7816-4 padding triggers unpad failure path.
    let badPadded = Data(repeating: 0x00, count: 256)
    let badBox = try AES.GCM.seal(
      badPadded,
      using: SymmetricKey(data: dek),
      nonce: try AES.GCM.Nonce(data: nonce),
      authenticating: TeamObject.objectAAD(header)
    )
    let badCT = Data(badBox.ciphertext) + badBox.tag
    #expect(throws: TeamProtocolError(.invalidObject)) {
      _ = try TeamObject.decryptObject(
        dek: dek, nonce: nonce, header: header, ciphertext: badCT, type: 1)
    }

    // DEK wrap/unwrap preserves returned key after local buffer zeroization.
    let scopeKey = Data((0..<32).map { UInt8(0x20 &+ $0) })
    let aad = Data("wrap-aad".utf8)
    let wrapped = try TeamObject.wrapDEK(key: scopeKey, nonce: nonce, dek: dek, aad: aad)
    #expect(try TeamObject.unwrapDEK(key: scopeKey, nonce: nonce, wrapped: wrapped, aad: aad) == dek)
  }
}
