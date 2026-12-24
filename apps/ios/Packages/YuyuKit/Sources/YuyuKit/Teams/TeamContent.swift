import Foundation

/// What a team's texts say once they are open.
enum TeamText {
  struct Project: Codable, Equatable, Sendable {
    var name: String

    init(_ payload: TeamCBORValue) throws {
      name = try payload.text(0)
      // What it is about, which nothing here shows yet.
      _ = try payload.optionalText(1)
    }
  }

  struct Repository: Codable, Equatable, Sendable {
    var id: String
    var url: String
    var name: String?
    var branch: String?

    init(id: Data, _ payload: TeamCBORValue) throws {
      self.id = TeamIDs.text(id)
      url = try payload.text(1)
      branch = try payload.optionalText(3)
      name = try payload.optionalText(4)
    }
  }

  struct Resource: Sendable {
    var kind: TeamResource.Kind
    var name: String
    var text: String
    var summary: String?

    init(_ payload: TeamCBORValue) throws {
      guard let kind = TeamResource.Kind(rawValue: Int(try TeamCBOR.uint(payload.field(0), min: 1, max: 2))) else {
        throw TeamProtocolError(.invalidFormat)
      }
      self.kind = kind
      name = try payload.text(1)
      text = try payload.text(2)
      summary = try payload.optionalText(3)
    }
  }

  /// A version of a skill or a prompt, as a list in the record of a project or of the team names it.
  struct Version: Codable, Hashable, Sendable {
    var resource: String
    /// Whether it is the whole team's, and not the project's.
    var isTeams: Bool
    var version: Int

    fileprivate init(_ row: [TeamCBORValue]) throws {
      resource = TeamIDs.text(try TeamCBOR.bytes(row[0], size: 16))
      isTeams = try TeamCBOR.uint(row[1], min: 1, max: 2) == 1
      version = Int(try TeamCBOR.uint(row[2], min: 1))
    }

    init(_ id: TeamResource.ID) {
      resource = id.resource
      isTeams = id.project == nil
      version = id.version
    }
  }

  /// A version that a project uses.
  struct Use: Codable, Equatable, Sendable {
    var version: Version
    var digest: Data

    func id(in project: String) -> TeamResource.ID {
      TeamResource.ID(
        resource: version.resource, project: version.isTeams ? nil : project, version: version.version, digest: digest)
    }

    static func all(in payload: TeamCBORValue) throws -> [Use] {
      try TeamCBOR.list(payload.field(0)).map { item in
        let row = try TeamCBOR.list(item, min: 4, max: 4)
        return Use(version: try Version(row), digest: try TeamCBOR.bytes(row[3], size: 32))
      }
    }
  }

  /// What several versions of a list withdraw together.
  static func withdrawn(in payloads: [(version: UInt64, payload: TeamCBORValue)]) throws -> [Version] {
    var rows: [UInt64: [TeamCBORValue]] = [:]
    for (version, payload) in payloads { rows[version] = try TeamCBOR.list(payload.field(0)) }
    return try TeamLocal.mergeWithdrawals(selected: payloads.map(\.version), rows: rows).map(Version.init)
  }
}

extension TeamCBORValue {
  fileprivate func field(_ key: UInt8) -> TeamCBORValue? {
    if case .map(let fields) = self { fields[key] } else { nil }
  }

  fileprivate func optionalText(_ key: UInt8) throws -> String? {
    guard let value = field(key) else { return nil }
    guard case .text(let text) = value else { throw TeamProtocolError(.invalidFormat) }
    return text
  }

  fileprivate func text(_ key: UInt8) throws -> String {
    guard let text = try optionalText(key) else { throw TeamProtocolError(.invalidFormat) }
    return text
  }
}

/// Opens what a team or one of its projects keeps, once record, signature and key agree.
struct TeamReader: Sendable {
  let record: TeamRecord
  /// The team's own record, for a project.
  let team: TeamRecord?
  let keys: [UInt64: TeamSecret]

  /// A version whose signature and place in the record were checked.
  struct Version: Sendable {
    /// How far the record went when it was written, which only grows from one version to the next.
    var point: TeamVersionPoint
    var digest: Data
    /// Nil while its key is not here.
    var payload: TeamCBORValue?
  }

  /// Checks a version and opens it. It throws for one that must not be used, and `syncRequired` for one that refers
  /// to more of the record than was read.
  ///
  /// - Parameter version: the one asked for; any when nil.
  func open(_ object: TeamWire.Object, _ key: TeamObjectKey, version: UInt64?) throws -> Version {
    let (checked, header, ciphertext) = try check(object, key, version: version)
    let context = checked.context
    var result = Version(
      point: TeamVersionPoint(version: context.version, team: checked.teamHead, project: checked.projectHead),
      digest: TeamObject.objectDigest(header: header, ciphertext: ciphertext))
    guard var dek = try contentKey(of: checked, wraps: object.wraps ?? []) else { return result }
    defer { TeamSuite.zeroize(&dek) }
    let plain = try TeamObject.decryptObject(
      dek: dek, nonce: checked.nonce, header: header, ciphertext: ciphertext, type: context.type)
    result.payload = try TeamObject.validatePayload(type: context.type, raw: plain)
    return result
  }

  /// Seals the key of a text again, for whoever has only the newest key. Nil when that key opens it already, or when
  /// it does not open here.
  func seal(
    _ object: TeamWire.Object, _ key: TeamObjectKey, version: UInt64, by device: TeamVault.Device
  ) throws -> TeamSigned? {
    let (checked, _, _) = try check(object, key, version: version)
    let (epoch, wraps) = (record.state.epoch, object.wraps ?? [])
    guard checked.context.epoch < epoch, !copies(of: checked, wraps).contains(where: { $0.context.epoch == epoch }),
      let newest = keys[epoch], var dek = try contentKey(of: checked, wraps: wraps)
    else { return nil }
    defer { TeamSuite.zeroize(&dek) }
    return try TeamObject.rewrap(
      original: checked.context, state: record.state, team: team?.state, signer: device.id, seed: device.sign.bytes,
      scopeKey: newest.bytes, dek: dek)
  }

  /// Checks a version against the record and its signature.
  private func check(
    _ object: TeamWire.Object, _ key: TeamObjectKey, version: UInt64?
  ) throws -> (object: TeamVerifiedObject, header: Data, ciphertext: Data) {
    guard let header = TeamWire.bytes(object.header), let ciphertext = TeamWire.bytes(object.ciphertext),
      let signature = TeamWire.bytes(object.signature)
    else { throw TeamProtocolError(.invalidFormat) }
    let at = try states(at: header)
    let publication = version.flatMap { record.publications[key]?[$0] }
    let checked = try TeamObject.verifyObject(
      state: at.state, team: at.team, record: TeamSigned(body: header, signature: signature), ciphertext: ciphertext,
      publication: publication)
    guard checked.context.type == key.type, TeamSuite.constantTimeEqual(checked.context.id, key.id),
      version == nil || version == checked.context.version
    else { throw TeamProtocolError(.invalidObject) }
    return (checked, header, ciphertext)
  }

  /// How things stood at the heads that a header names.
  private func states(at header: Data) throws -> (state: TeamChainState, team: TeamChainState?) {
    let fields = try TeamCBOR.map(try TeamCBOR.decode(header), required: [9], optional: Array(0...13))
    func state(_ record: TeamRecord, _ field: TeamCBORValue?) throws -> TeamChainState {
      let head = try TeamSuite.parseHead(field)
      guard head.seq < UInt64(record.states.count) else { throw TeamProtocolError(.syncRequired) }
      return record.states[Int(head.seq)]
    }
    guard let team else { return (try state(record, fields[9]), nil) }
    return (try state(record, fields[10]), try state(team, fields[9]))
  }

  /// The key a text is sealed with, itself sealed with one of the team's: the one of its time, or a newer one that
  /// somebody sealed it with again.
  private func contentKey(of object: TeamVerifiedObject, wraps: [TeamWire.Object.Wrap]) throws -> Data? {
    if let key = keys[object.context.epoch] {
      return try TeamObject.unwrapDEK(
        key: key.bytes, nonce: object.wrapNonce, wrapped: object.wrappedDEK, aad: TeamObject.wrapAAD(object.context))
    }
    for copy in copies(of: object, wraps) {
      guard let key = keys[copy.context.epoch], let aad = try? TeamObject.wrapAAD(copy.context),
        let dek = try? TeamObject.unwrapDEK(key: key.bytes, nonce: copy.wrapNonce, wrapped: copy.wrappedDEK, aad: aad)
      else { continue }
      return dek
    }
    return nil
  }

  /// The copies of a text's key for newer keys of the team's. One that fails its check is passed over.
  private func copies(of object: TeamVerifiedObject, _ wraps: [TeamWire.Object.Wrap]) -> [TeamVerifiedObject] {
    wraps.compactMap { wrap in
      guard let body = TeamWire.bytes(wrap.record), let signature = TeamWire.bytes(wrap.signature),
        let at = try? states(at: body)
      else { return nil }
      return try? TeamObject.verifyRewrap(
        state: at.state, team: at.team, record: TeamSigned(body: body, signature: signature),
        original: object.context)
    }
  }
}

extension TeamRecord {
  /// A published text and its versions in force: only the latest for the team, and for a project the ones that stand
  /// when what somebody signed after they had left does not count.
  struct Published: Sendable {
    var key: TeamObjectKey
    var latest: TeamPublication
    var inForce: [UInt64]
    /// Names exactly these versions.
    var source: String
  }

  func published(_ kind: TeamObjectKind, id: Data, effective: TeamEffectiveResult?) -> Published? {
    let key = TeamObjectKey(type: kind.rawValue, id: id)
    guard let latest = state.publications[key] else { return nil }
    let inForce = effective.map { $0.versions[key] ?? [] } ?? [latest.version]
    let source = [String(latest.version), latest.digest.base64EncodedString()] + inForce.map { String($0) }
    return Published(key: key, latest: latest, inForce: inForce, source: source.joined(separator: ":"))
  }

  /// Opens the keys that were sealed to a device, each checked against the record.
  ///
  /// - Returns: the keys by epoch, and the epochs for which something came that does not open.
  func openKeys(_ envelopes: [TeamWire.Envelope], for device: TeamVault.Device) -> (
    keys: [UInt64: TeamSecret], damaged: Set<UInt64>
  ) {
    var keys: [UInt64: TeamSecret] = [:]
    var damaged: Set<UInt64> = []
    for envelope in envelopes {
      guard let epoch = UInt64(exactly: envelope.epoch), let check = keyChecks[epoch], keys[epoch] == nil else {
        continue
      }
      let context = TeamEnvelopeContext(scope: state.scope, epoch: epoch, recipient: device.id, check: check)
      if let sealed = TeamWire.bytes(envelope.envelope),
        let key = try? TeamEnvelope.open(context, privateKey: device.kem.bytes, sealed: sealed)
      {
        keys[epoch] = TeamSecret(key)
      } else {
        damaged.insert(epoch)
      }
    }
    return (keys, damaged)
  }
}
