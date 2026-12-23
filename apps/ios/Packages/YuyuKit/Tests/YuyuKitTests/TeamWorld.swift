import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import YuyuKit

/// A server with one team on it, made up for tests. What it hands out is real: every commit is signed by a device
/// that may sign it and carries the server's receipt, and every text is sealed with the team's keys.
final class TeamWorld: Sendable {
  struct Person: Sendable {
    let id: String
    let name: String
    /// The devices that are in the team, and their kinds: 1 for a computer, 2 for a phone.
    var devices: [TeamGeneratedDevice]

    var account: Data { TeamIDs.bytes(id)! }
    var device: TeamGeneratedDevice { devices[0] }
  }

  enum Answer: Sendable {
    case json(Int, JSONValue)
    /// Something in front of the server answers with a page.
    case page(Int)
    case nothing

    static func refusal(_ status: Int, _ code: String) -> Answer { .json(status, ["error": .string(code)]) }
  }

  /// The record of the team or of a project, with its keys and what it keeps.
  struct Chain: Sendable {
    var commits: [TeamWire.Commit] = []
    var states: [TeamChainState] = []
    var keys: [UInt64: Data] = [:]
    /// By device and epoch, of which there can be several.
    var envelopes: [Data: [UInt64: [Data]]] = [:]
    var objects: [TeamObjectKey: [UInt64: JSONValue]] = [:]
  }

  /// A device that asks to be let in, as the server keeps it.
  struct Asked: Sendable {
    /// What a device of the team left there: its part of the digits, or its answer to the code.
    struct Check: Sendable {
      var account: String
      var device: TeamKeys
      var nonce: Data
      /// In seconds since the start.
      var expiresAt: TimeInterval
    }

    let signed: TeamSigned
    let enrollment: TeamEnrollment
    var account: String
    var model: String?
    var expiresAt: TimeInterval
    var status = "pending"
    var checks: [Check] = []
    var revealed: Data?
    var declinedBy: String?

    var id: String { TeamIDs.text(enrollment.request) }
    var keys: TeamKeys { enrollment.applicant.keys }
  }

  struct State: Sendable {
    let instance: Data
    let team: Data
    let mode: UInt64
    var name: String
    var receiptKey = Curve25519.Signing.PrivateKey()
    var olderReceiptKeys: [Data] = []
    /// Nil stands for the team itself.
    var chains: [String?: Chain] = [:]
    var projects: [String] = []
    var people: [String: Person] = [:]
    /// The team's recovery identities by kind: 3 for the team's own and 5 for the company's.
    var recovery: [UInt64: TeamGeneratedDevice] = [:]
    /// The people in the server's list, with their standing there.
    var standing: [String: String] = [:]
    var requests: [Asked] = []
    /// Accounts that came by a link and that nobody has let in yet.
    var claimants: Set<String> = []
    /// Whether it is from before devices had names.
    var isOld = false
    var tasks: [JSONValue] = []
    /// How many of the last commits of the team it does not give, although it names the last one.
    var withheld = 0
    var isRestoring = false
    var alarms: [JSONValue] = []
    var asked: [String] = []
    /// All that was sent to it.
    var sent: [JSONValue] = []
    /// What answers in front of the server, whatever is asked.
    var front: Answer?
    var access: TeamServer.Access?
    /// What it answers instead, by how the path ends.
    var instead: [String: Answer] = [:]
    /// The same, for the next time only.
    var once: [String: Answer] = [:]
    /// Answers that get lost on the way, by how the path ends, once each.
    var lost: Set<String> = []
    /// What happens right after an answer, by how its path ends.
    var next: [String: @Sendable (inout State) -> Void] = [:]
    /// How often it was asked who it is, and whether it does not say.
    var identified = 0
    var isNameless = false
    var elapsed: TimeInterval = 0
    /// How far the clock of the phones is ahead.
    var drift: TimeInterval = 0
    fileprivate var count = 0

    var isAway: Bool {
      get { if case .nothing? = front { true } else { false } }
      set { front = newValue ? .nothing : nil }
    }
  }

  static let url = URL(string: "https://yuyu.shanque.example")!
  static let start = 1_797_897_600

  private let state: Mutex<State>
  private let origin = ContinuousClock.now

  /// The nth id, always the same.
  static func id(_ n: Int) -> String { "5a3c0000-0000-4000-8000-" + String(format: "%012x", n) }

  /// - Parameter recovery: 1 when only members can recover the team, 2 when the company can as well.
  init(_ name: String = "支付组", number: Int = 2, mode: UInt64 = 2, recovery: UInt64 = 1) {
    let owner = Person(id: Self.id(number * 100), name: "林晓", devices: [TeamSuite.generateDevice()])
    let kinds: [UInt64] = recovery == 2 ? [3, 5] : [3]
    var made = State(
      instance: TeamIDs.bytes(Self.id(1))!, team: TeamIDs.bytes(Self.id(number))!, mode: mode, name: name)
    made.people[owner.id] = owner
    made.standing[owner.id] = "active"
    made.count = number * 100
    var ops: [TeamOperation] = [
      .genesis(mode: mode, recovery: recovery, owner: owner.account),
      .addDevice(account: owner.account, keys: owner.device.keys, kind: 1, method: 0, request: nil),
    ]
    for kind in kinds {
      let device = TeamSuite.generateDevice()
      made.recovery[kind] = device
      ops.append(.addDevice(account: nil, keys: device.keys, kind: kind, method: 0, request: nil))
    }
    made.commit(ops, by: owner.device)
    state = Mutex(made)
    ownerID = owner.id
  }

  private let ownerID: String

  func change<Result: Sendable>(_ change: (inout State) -> Result) -> Result { state.withLock { change(&$0) } }

  var now: State { state.withLock { $0 } }
  var id: String { TeamIDs.text(now.team) }
  var owner: Person { now.people[ownerID]! }
  func chain(_ project: String? = nil) -> Chain { now.chains[project]! }

  // MARK: - The team

  /// Somebody new, let in by an owner or an admin.
  func join(_ name: String, kind: UInt64 = 1, method: UInt64 = 4, by: Person? = nil) -> Person {
    let signer = (by ?? owner).device
    return change { state in
      let person = Person(id: state.nextID(), name: name, devices: [TeamSuite.generateDevice()])
      state.people[person.id] = person
      state.standing[person.id] = "active"
      let request = TeamIDs.bytes(state.nextID())!
      state.commit(
        [
          .memberJoin(account: person.account),
          .addDevice(account: person.account, keys: person.device.keys, kind: kind, method: method, request: request),
        ], by: signer)
      return person
    }
  }

  /// Another device of somebody's, approved by the first one, with all keys handed over.
  func add(
    _ device: TeamGeneratedDevice, of person: Person, kind: UInt64 = 2, method: UInt64 = 1,
    by signer: TeamGeneratedDevice? = nil, handsOver: Bool = true
  ) {
    change { state in
      let request = TeamIDs.bytes(state.nextID())!
      state.commit(
        [.addDevice(account: person.account, keys: device.keys, kind: kind, method: method, request: request)],
        by: signer ?? person.device)
      state.people[person.id]!.devices.append(device)
      guard handsOver else { return }
      for project in state.chains.keys { state.handOver(project, to: device.keys) }
    }
  }

  func handOver(_ project: String? = nil, to device: TeamGeneratedDevice, epochs: Set<UInt64>? = nil) {
    change { $0.handOver(project, to: device.keys, epochs: epochs) }
  }

  func remove(_ person: Person, reason: UInt64 = 1) {
    let signer = owner.device
    change { state in
      let devices = state.chains[nil]!.states.last!.devices.filter {
        $0.value.account == person.account && !$0.value.revoked
      }
      state.commit(
        [.memberRemove(account: person.account, reason: reason)]
          + devices.keys.map { .revokeDevice(device: $0, reason: 2) },
        by: signer, anchors: state.anchors)
      state.standing[person.id] = nil
    }
  }

  func revoke(_ device: TeamGeneratedDevice, by signer: TeamGeneratedDevice? = nil) {
    revoke(device.keys, by: signer)
  }

  func revoke(_ device: TeamKeys, by signer: TeamGeneratedDevice? = nil) {
    let signer = signer ?? owner.device
    change { state in
      state.commit([.revokeDevice(device: TeamSuite.deviceID(device), reason: 1)], by: signer, anchors: state.anchors)
    }
  }

  /// - Parameter team: the commit of the team that one in a project goes by, the last one when nil.
  func commit(
    _ ops: [TeamOperation], by device: TeamGeneratedDevice? = nil, in project: String? = nil, asOf team: Int? = nil
  ) {
    let signer = device ?? owner.device
    change { $0.commit(ops, by: signer, in: project, asOf: team) }
  }

  /// The company gives the team to somebody else.
  func recover(for person: Person) {
    change { state in
      let head = state.chains[nil]!.states.last!.head!
      let old = TeamSuite.deviceID(state.recovery[3]!.keys)
      let new = TeamSuite.generateDevice()
      let accepted = try! TeamCBOR.encode(
        TeamCBOR.fields([
          .bytes(state.instance), .bytes(state.team), .bytes(person.account), .bytes(old), .bytes(new.keys.sign),
          .bytes(new.keys.kem), .bytes(TeamSuite.deviceID(person.device.keys)), head.cborValue,
        ]))
      let signature = try! TeamSuite.signRaw(
        message: TeamSuite.domainMessage("transfer-accept", accepted), seed: person.device.signSeed)
      state.commit(
        [
          .transferOwner(
            newOwner: person.account, acceptDevice: TeamSuite.deviceID(person.device.keys), acceptSignature: signature),
          .revokeDevice(device: old, reason: 4),
          .addDevice(account: nil, keys: new.keys, kind: 3, method: 5, request: nil),
        ], by: state.recovery[5]!)
      state.recovery[3] = new
    }
  }

  // MARK: - Projects and what is in them

  @discardableResult
  func project(_ name: String, about: String? = nil, with people: [Person] = [], by: Person? = nil) -> String {
    let lead = by ?? owner
    return change { state in
      let id = state.nextID()
      state.projects.append(id)
      state.commit([.projectGenesis(creator: lead.account)], by: lead.device, in: id)
      state.publish(
        .project, id: id, TeamCBOR.fields([.text(name), about.map { .text($0) }]), in: id, by: lead.device)
      for person in people {
        state.commit([.projectGrant(account: person.account, role: 2)], by: lead.device, in: id)
      }
      // Each of them got a new key and none of those before it.
      if !people.isEmpty { state.sealAgain(.project, id: id, version: 1, in: id, by: lead.device) }
      return id
    }
  }

  @discardableResult
  func publish(
    _ kind: TeamObjectKind, id: String? = nil, _ payload: TeamCBORValue, in project: String? = nil,
    by device: TeamGeneratedDevice? = nil, asOf team: Int? = nil
  ) -> String {
    let signer = device ?? owner.device
    return change { state in
      let id = id ?? (kind == .repository || kind == .resource ? state.nextID() : project ?? TeamIDs.text(state.team))
      state.publish(kind, id: id, payload, in: project, by: signer, asOf: team)
      return id
    }
  }

  /// Seals the key of a text again, for the newest key of the team or the project it is in.
  func sealAgain(_ kind: TeamObjectKind, id: String, version: UInt64, in project: String? = nil) {
    let signer = owner.device
    change { $0.sealAgain(kind, id: id, version: version, in: project, by: signer) }
  }

  @discardableResult
  func skill(_ name: String, _ text: String, id: String? = nil, in project: String? = nil) -> String {
    publish(.resource, id: id, TeamCBOR.fields([.uint(1), .text(name), .text(text), .text("关于\(name)")]), in: project)
  }

  /// A row for a project's list of versions in use.
  func using(_ id: String, version: UInt64, of project: String? = nil) -> TeamCBORValue {
    let object = chain(project).objects[TeamObjectKey(type: 3, id: TeamIDs.bytes(id)!)]![version]!
    func bytes(_ key: String) -> Data { TeamWire.bytes(object[key]!.stringValue!)! }
    let digest = TeamObject.objectDigest(header: bytes("header"), ciphertext: bytes("ciphertext"))
    return .array([.bytes(TeamIDs.bytes(id)!), .uint(project == nil ? 1 : 2), .uint(version), .bytes(digest)])
  }

  /// A row for a list of withdrawn versions.
  static func withdrawing(_ id: String, version: UInt64, ofProject: Bool, stops: Bool = false) -> TeamCBORValue {
    .array([
      .bytes(TeamIDs.bytes(id)!), .uint(ofProject ? 2 : 1), .uint(version), .uint(2), .uint(stops ? 2 : 1),
    ])
  }

  static func list(_ rows: TeamCBORValue...) -> TeamCBORValue { TeamCBOR.fields([.array(rows)]) }

  // MARK: - Devices that ask to be let in

  @discardableResult
  func ask(_ device: TeamGeneratedDevice, of person: Person, kind: UInt64 = 2, model: String? = "iPhone 15") -> String {
    change { state in
      let id = state.nextID()
      let enrollment = TeamEnrollment(
        applicant: TeamApplicant(
          instance: state.instance, team: state.team, account: person.account, keys: device.keys, kind: kind),
        commitment: try! TeamIdentity.nonceCommit(Data(repeating: 7, count: 16)), request: TeamIDs.bytes(id)!)
      let signed = try! TeamIdentity.signEnrollment(enrollment, seed: device.signSeed)
      state.people[person.id] = person
      state.requests.append(
        Asked(
          signed: signed, enrollment: enrollment, account: person.id, model: model,
          expiresAt: state.elapsed + 48 * 3600))
      return id
    }
  }

  func request(_ id: String) -> Asked { now.requests.first { $0.id == id }! }

  /// A device of the team is ready to compare digits with the one that asks.
  @discardableResult
  func check(_ request: String, by person: Person, on device: TeamGeneratedDevice? = nil, nonce: Data? = nil) -> Data {
    let nonce = nonce ?? Data((0..<16).map { _ in UInt8.random(in: 0...255) })
    change { state in
      let check = Asked.Check(
        account: person.id, device: (device ?? person.device).keys, nonce: nonce, expiresAt: state.elapsed + 600)
      state.requests[state.index(request)].checks.append(check)
    }
    return nonce
  }

  /// A device of the team scans the code of the one that asks, and answers it.
  func scan(_ code: String, by person: Person, on device: TeamGeneratedDevice? = nil) throws {
    let code = try TeamIdentity.parseScanCode(code)
    let answer = try TeamIdentity.scanAnswer(
      code.enrollment, secret: code.secret.bytes, approver: (device ?? person.device).keys)
    check(TeamIDs.text(code.enrollment.request), by: person, on: device, nonce: answer)
  }

  /// The digits a device of the team compares with. Nil until it has the other part of them.
  func digits(_ request: String, on device: TeamGeneratedDevice) throws -> [String]? {
    let asked = self.request(request)
    guard let nonce = asked.checks.first(where: { $0.device == device.keys })?.nonce, let reveal = asked.revealed else {
      return nil
    }
    let code = try TeamIdentity.safetyCode(
      enrollment: asked.enrollment, reveal: reveal, approver: device.keys, locked: nonce, challenge: nonce)
    return code.split(separator: " ").map(String.init)
  }

  /// A device of the team lets in the one that asks, and hands all keys over.
  func approve(_ request: String, by signer: TeamGeneratedDevice, method: UInt64) {
    change { $0.approve(request, by: signer, method: method) }
  }

  // MARK: - The server

  /// The team API as one of the people sees it.
  func server(as person: Person) -> TeamServer {
    TeamServer(base: Self.url, fetch: { [self] request in try await fetch(request) }) { [self] refused in
      now.access ?? (refused == nil ? .token(person.id) : .token("\(person.id) again"))
    }
  }

  var receiptKeys: [Data] { [now.receiptKey.publicKey.rawRepresentation] }

  /// Who it says it is. Nil when it does not say.
  func identify() -> InstanceDiscovery? {
    change { state in
      state.identified += 1
      if state.front != nil || state.isNameless { return nil }
      let older = state.olderReceiptKeys.map { "\"\($0.base64EncodedString())\"" }.joined(separator: ",")
      let document = """
        {"schemaVersion":1,"instanceId":"\(TeamIDs.text(state.instance))",
        "mode":"\(state.mode == 1 ? "hosted" : "self-hosted")","name":"山雀内网","egress":"internal",
        "recovery":"members-only","minimumClientVersion":"0.1.0","modules":["account","teams"],
        "identityProviders":[{"type":"oidc","issuer":"https://sso.shanque.example","start":"/api/auth/oidc/start"}],
        "endpoints":{"account":"\(Self.url)","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
        "receiptPk":"\(state.receiptKey.publicKey.rawRepresentation.base64EncodedString())",
        "receiptVerifyKeys":[\(older)]}
        """
      return try! InstanceDiscovery.parse(data: Data(document.utf8), expectedOrigin: "\(Self.url)")
    }
  }

  // MARK: - Time

  /// Clocks that stand still until a test lets time pass.
  var time: SessionTime {
    SessionTime(
      now: { [self] in origin + .seconds(now.elapsed) },
      date: { [self] in Date(timeIntervalSince1970: TimeInterval(Self.start) + now.elapsed + now.drift) })
  }

  func pass(_ seconds: TimeInterval) { change { $0.elapsed += seconds } }

  // MARK: - Answering

  func fetch(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let path = String(request.url!.path().dropFirst("/api/v1/teams".count))
    let method = request.httpMethod!
    let person = request.value(forHTTPHeaderField: "Authorization")!.split(separator: " ")[1]
    let body = try request.httpBody.map { try JSONDecoder().decode(JSONValue.self, from: $0) }
    let answer = change { state -> Answer in
      state.asked.append("\(method) \(path)")
      if let body, state.front == nil { state.sent.append(body) }
      if let front = state.front { return front }
      // The list of teams has no path of its own to go by.
      let name = path.isEmpty ? "teams" : path
      if let other = state.once.first(where: { name.hasSuffix($0.key) }) {
        state.once[other.key] = nil
        return other.value
      }
      if let other = state.instead.first(where: { name.hasSuffix($0.key) }) { return other.value }
      let answer = state.answer(method, path, body: body, as: String(person))
      if let next = state.next.first(where: { name.hasSuffix($0.key) }) {
        state.next[next.key] = nil
        next.value(&state)
      }
      if let lost = state.lost.first(where: { name.hasSuffix($0) }) {
        state.lost.remove(lost)
        return .nothing
      }
      return answer
    }
    let status: Int
    let data: Data
    switch answer {
    case .nothing: throw URLError(.cannotConnectToHost)
    case .page(let code): (status, data) = (code, Data("<html></html>".utf8))
    case .json(let code, let json): (status, data) = (code, try JSONEncoder().encode(json))
    }
    return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
  }
}

extension TeamWorld.State {
  mutating func nextID() -> String {
    count += 1
    return TeamWorld.id(count)
  }

  func scope(_ project: String?) -> TeamScope {
    TeamScope(instance: instance, team: team, project: project.map { TeamIDs.bytes($0)! })
  }

  /// Where each project stands, for a commit that takes somebody's rights away.
  var anchors: [TeamAnchor] {
    projects.map { TeamAnchor(project: TeamIDs.bytes($0)!, head: chains[$0]!.states.last!.head!) }
      .sorted { TeamSuite.compareUnsigned($0.project, $1.project) < 0 }
  }

  /// Signs and records a commit. New keys come with it when what it does calls for them, sealed to all who get them.
  mutating func commit(
    _ given: [TeamOperation], by device: TeamGeneratedDevice, in project: String? = nil, anchors: [TeamAnchor] = [],
    asOf teamSeq: Int? = nil
  ) {
    let scope = scope(project)
    var chain = chains[project] ?? TeamWorld.Chain()
    let before = chain.states.last ?? (try! TeamChain.initial(scope: scope, mode: mode))
    let team = project == nil ? nil : chains[nil]!.states[teamSeq ?? chains[nil]!.states.count - 1]
    var ops = given
    var after = before
    let since = team?.head?.seq ?? UInt64(chain.commits.count)
    var rotates = before.recipients.contains { team?.devices[$0]?.revoked == true }
    for op in ops {
      switch op {
      case .genesis(_, _, let account), .projectGenesis(let account), .memberJoin(let account):
        after.members[account] = TeamMember(role: 1, since: since, epoch: 1)
        rotates = true
      case .projectGrant(let account, let role):
        rotates = rotates || role == 2 || after.members[account] == nil
        after.members[account] = after.members[account] ?? TeamMember(role: role, since: since, epoch: 1)
      case .memberRole(_, let role): rotates = rotates || role == 2
      case .memberRemove(let account, _), .projectRevoke(let account, _):
        after.members[account] = nil
        rotates = true
      case .addDevice(let account, let keys, let kind, _, _):
        after.devices[TeamSuite.deviceID(keys)] = TeamDevice(
          keys: keys, kind: kind, account: account, added: 0, revoked: false)
      case .revokeDevice(let id, _):
        after.devices[id]!.revoked = true
        rotates = true
      case .transferOwner(let account, _, _):
        after.members[after.owner!]!.role = 2
        after.members[account]!.role = 1
        after.owner = account
        rotates = true
      default: break
      }
    }
    if rotates {
      let key = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
      let epoch = before.epoch + 1
      let check = try! TeamSuite.keyCheck(scope: scope, epoch: epoch, key: key)
      let recipients = try! TeamSuite.recipientsHash(TeamChain.recipientIDs(after, team: team ?? after))
      ops.append(
        project == nil
          ? .rotateTeamKey(epoch: epoch, check: check, recipients: recipients)
          : .rotateProjectKey(epoch: epoch, check: check, recipients: recipients))
      chain.keys[epoch] = key
    }
    let commit = TeamCommit(
      instance: scope.instance, team: scope.team, project: scope.project, seq: UInt64(chain.commits.count),
      previous: before.head?.hash, signer: TeamSuite.deviceID(device.keys), ops: ops, teamHead: team?.head,
      time: UInt64(TeamWorld.start + chain.commits.count * 60), anchors: anchors)
    let record = try! TeamSuite.signBody(domain: .commit, value: commit.cborValue, seed: device.signSeed)
    let next = try! TeamChain.apply(before, record: record, team: team)
    chain.states.append(next)
    chain.commits.append(
      TeamWire.Commit(
        seq: chain.commits.count, hash: next.head!.hash.base64EncodedString(),
        body: record.body.base64EncodedString(), signature: record.signature.base64EncodedString(),
        receipt: receipt(for: next).base64EncodedString()))
    chains[project] = chain
    if rotates {
      let devices = (team ?? next).devices
      for id in next.recipients {
        if let keys = devices[id]?.keys { handOver(project, to: keys, epochs: [next.epoch]) }
      }
    }
  }

  func receipt(for state: TeamChainState, by key: Curve25519.Signing.PrivateKey? = nil) -> Data {
    var items = try! TeamSuite.scopeValues(state.scope)
    items += [.uint(state.head!.seq), .bytes(state.head!.hash)]
    let message = TeamSuite.domainMessage("receipt", try! TeamCBOR.encode(TeamCBOR.fields(items)))
    return try! (key ?? receiptKey).signature(for: message)
  }

  mutating func approve(_ request: String, by signer: TeamGeneratedDevice, method: UInt64) {
    let index = self.index(request)
    let asked = requests[index].enrollment
    let (account, keys) = (asked.applicant.account, asked.applicant.keys)
    let isNew = chains[nil]!.states.last!.members[account] == nil
    commit(
      (isNew ? [.memberJoin(account: account)] : []) + [
        .addDevice(account: account, keys: keys, kind: asked.applicant.kind, method: method, request: asked.request)
      ], by: signer)
    requests[index].status = "approved"
    claimants.remove(TeamIDs.text(account))
    standing[TeamIDs.text(account)] = "active"
    for project in chains.keys { handOver(project, to: keys) }
  }

  mutating func handOver(_ project: String?, to keys: TeamKeys, epochs: Set<UInt64>? = nil) {
    let id = TeamSuite.deviceID(keys)
    for (epoch, key) in chains[project]!.keys where epochs?.contains(epoch) != false {
      let context = TeamEnvelopeContext(
        scope: scope(project), epoch: epoch, recipient: id,
        check: try! TeamSuite.keyCheck(scope: scope(project), epoch: epoch, key: key))
      let sealed = try! TeamEnvelope.seal(context, recipientPublicKey: keys.kem, key: key)
      chains[project]!.envelopes[id, default: [:]][epoch] = [sealed]
    }
  }

  mutating func publish(
    _ kind: TeamObjectKind, id: String, _ payload: TeamCBORValue, in project: String?, by device: TeamGeneratedDevice,
    asOf teamSeq: Int? = nil
  ) {
    let chain = chains[project]!
    let key = TeamObjectKey(type: kind.rawValue, id: TeamIDs.bytes(id)!)
    let version = UInt64((chain.objects[key]?.count ?? 0) + 1)
    let state = chain.states.last!
    let sealed = try! TeamObject.sealObject(
      context: TeamObjectContext(
        scope: scope(project), type: kind.rawValue, id: key.id, version: version, epoch: state.epoch),
      state: state, team: project == nil ? nil : chains[nil]!.states[teamSeq ?? chains[nil]!.states.count - 1],
      signer: TeamSuite.deviceID(device.keys), seed: device.signSeed, scopeKey: chain.keys[state.epoch]!,
      plain: try! TeamCBOR.encode(payload, allowText: true))
    chains[project]!.objects[key, default: [:]][version] = [
      "version": .int(Int(version)), "header": .string(sealed.body.base64EncodedString()),
      "ciphertext": .string(sealed.ciphertext.base64EncodedString()),
      "signature": .string(sealed.signature.base64EncodedString()),
    ]
    guard kind != .resource else { return }
    let digest = TeamObject.objectDigest(header: sealed.body, ciphertext: sealed.ciphertext)
    commit(
      [
        project == nil
          ? .publishTeamControl(type: key.type, id: key.id, version: version, digest: digest)
          : .publishProjectControl(type: key.type, id: key.id, version: version, digest: digest)
      ], by: device, in: project, asOf: teamSeq)
  }

  mutating func sealAgain(
    _ kind: TeamObjectKind, id: String, version: UInt64, in project: String?, by device: TeamGeneratedDevice
  ) {
    let chain = chains[project]!
    let key = TeamObjectKey(type: kind.rawValue, id: TeamIDs.bytes(id)!)
    var object = chain.objects[key]![version]!.objectValue!
    let header = TeamWire.bytes(object["header"]!.stringValue!)!
    let fields = try! TeamCBOR.map(TeamCBOR.decode(header), required: [], optional: Array(0...13))
    let original = TeamObjectContext(
      scope: scope(project), type: key.type, id: key.id, version: version,
      epoch: try! TeamCBOR.uint(fields[7], min: 1))
    let dek = try! TeamObject.unwrapDEK(
      key: chain.keys[original.epoch]!, nonce: TeamCBOR.bytes(fields[12], size: 12),
      wrapped: TeamCBOR.bytes(fields[13], size: 48), aad: TeamObject.wrapAAD(original))
    let copy = try! TeamObject.rewrap(
      original: original, state: chain.states.last!, team: project == nil ? nil : chains[nil]!.states.last!,
      signer: TeamSuite.deviceID(device.keys), seed: device.signSeed,
      scopeKey: chain.keys[chain.states.last!.epoch]!, dek: dek)
    object["wraps"] = [
      [
        "record": .string(copy.body.base64EncodedString()), "signature": .string(copy.signature.base64EncodedString()),
      ]
    ]
    chains[project]!.objects[key]![version] = .object(object)
  }

  // MARK: - Answers

  fileprivate mutating func answer(_ method: String, _ path: String, body: JSONValue?, as account: String)
    -> TeamWorld.Answer
  {
    let id = TeamIDs.text(team)
    let isMember = standing[account] == "active"
    if path == "" {
      let row: JSONValue = [
        "id": .string(id), "name": .string(name), "role": .string(role(account)),
        "restoreReplayMode": .bool(isRestoring),
      ]
      return .json(200, ["teams": isMember ? [row] : []])
    }
    var parts = path.split(separator: "/").map(String.init)
    guard parts.removeFirst() == id, isMember || claimants.contains(account) && Self.isForClaimants(method, parts)
    else {
      return .refusal(404, "not_found")
    }
    var project: String?
    if parts.count > 1, parts[0] == "projects" {
      project = parts[1]
      parts.removeFirst(2)
      let isIn = chains[project]?.states.last!.members[TeamIDs.bytes(account)!] != nil
      guard isIn else { return .refusal(404, "not_found") }
    }
    if method == "POST", parts == ["security-alarms"] {
      alarms.append(body!)
      return .json(200, ["recorded": true])
    }
    switch (project == nil, parts.first ?? "") {
    case (true, "members"): return .json(200, ["members": .array(memberRows)])
    case (true, "projects"): return .json(200, ["projects": .array(projectRows(account))])
    case (true, "devices") where parts == ["devices"]: return .json(200, ["devices": .array(deviceRows(account))])
    case (true, "devices") where parts[1] == "requests":
      return requestAnswer(method, Array(parts.dropFirst(2)), body: body, as: account)
    case (true, "rekey"): return .json(200, ["tasks": .array(tasks)])
    case (_, "chain"): return chainPage(project, from: Int(parts[2])!)
    case (_, "devices"): return envelopePage(project, device: parts[1], from: UInt64(parts[4])!)
    case (_, "resources") where parts.count == 1:
      let rows = chains[project]!.objects.filter { $0.key.type == 3 }.map { key, versions -> JSONValue in
        ["id": .string(TeamIDs.text(key.id)), "kind": 1, "version": .int(versions.count)]
      }
      return .json(200, ["resources": .array(rows.sorted { $0["id"]!.stringValue! < $1["id"]!.stringValue! })])
    default: return object(project, parts)
    }
  }

  /// What somebody may do who came by a link, before they are let in.
  private static func isForClaimants(_ method: String, _ parts: [String]) -> Bool {
    parts[0] == "chain" || parts == ["devices"]
      || parts.starts(with: ["devices", "requests"]) && parts != ["devices", "requests"]
      || method == "POST" && parts == ["devices", "requests"]
  }

  func index(_ request: String) -> Int { requests.firstIndex { $0.id == request }! }

  private func time(_ seconds: TimeInterval) -> JSONValue {
    .string(Date(timeIntervalSince1970: TimeInterval(TeamWorld.start) + seconds).formatted(.iso8601))
  }

  private func isOpen(_ asked: TeamWorld.Asked) -> Bool { asked.status == "pending" && asked.expiresAt > elapsed }

  private mutating func requestAnswer(_ method: String, _ parts: [String], body: JSONValue?, as account: String)
    -> TeamWorld.Answer
  {
    guard let id = parts.first else {
      if method == "POST" { return create(body!, as: account) }
      let shown = requests.filter { isOpen($0) && (role(account) != "member" || $0.account == account) }
      return .json(200, ["requests": .array(shown.map { .object(row($0)) })])
    }
    guard let index = requests.firstIndex(where: { $0.id == id }),
      requests[index].account == account || role(account) != "member" && method == "GET"
    else { return .refusal(404, "not_found") }
    let asked = requests[index]
    switch (method, parts.last!) {
    case ("DELETE", _):
      guard isOpen(asked) || asked.status == "withdrawn" else { return .refusal(409, "team_conflict") }
      requests[index].status = "withdrawn"
      return .json(200, ["requestId": .string(id), "status": "withdrawn"])
    case ("POST", "reveal"):
      let nonce = TeamWire.bytes(body!["nonce"]!.stringValue!)!
      guard isOpen(asked), asked.revealed == nil, asked.checks.contains(where: { $0.expiresAt > elapsed }) else {
        return .refusal(409, "team_conflict")
      }
      guard try! TeamIdentity.nonceCommit(nonce) == asked.enrollment.commitment else {
        return .refusal(400, "invalid_request")
      }
      requests[index].revealed = nonce
      return .json(200, ["revealed": true])
    default:
      var row = row(asked)
      row["status"] = asked.status == "pending" && !isOpen(asked) ? "expired" : .string(asked.status)
      row["revealedNonce"] = asked.revealed.map { .string($0.base64EncodedString()) } ?? .null
      row["declinedBy"] = asked.declinedBy.map { .string($0) } ?? .null
      row["challenges"] = .array(
        asked.checks.map { check in
          [
            "approverAccountId": .string(check.account), "approverDisplayName": .string(people[check.account]!.name),
            "approverDeviceId": .string(TeamIDs.text(TeamSuite.deviceID(check.device))),
            "signPk": .string(check.device.sign.base64EncodedString()),
            "kemPk": .string(check.device.kem.base64EncodedString()),
            "nonce": .string(check.nonce.base64EncodedString()), "expiresAt": time(check.expiresAt),
            "expired": .bool(check.expiresAt <= elapsed),
          ]
        })
      return .json(200, .object(row))
    }
  }

  private mutating func create(_ body: JSONValue, as account: String) -> TeamWorld.Answer {
    if isRestoring { return .refusal(409, "restore_replay_mode") }
    let signed = TeamSigned(
      body: TeamWire.bytes(body["body"]!.stringValue!)!, signature: TeamWire.bytes(body["signature"]!.stringValue!)!)
    guard let enrollment = try? TeamIdentity.verifyEnrollment(signed), enrollment.applicant.team == team,
      enrollment.applicant.instance == instance, enrollment.applicant.account == TeamIDs.bytes(account),
      !isOld || body["deviceModel"] == nil
    else { return .refusal(400, "invalid_request") }
    guard
      !requests.contains(where: { $0.enrollment.request == enrollment.request || $0.keys == enrollment.applicant.keys })
    else { return .refusal(409, "team_conflict") }
    let devices = chains[nil]!.states.last!.devices.values.filter {
      !$0.revoked && $0.account == TeamIDs.bytes(account)
    }
    if devices.count >= 20 { return .refusal(429, "quota_exceeded") }
    let mine = requests.filter { $0.account == account && $0.status != "approved" }
    if mine.filter(isOpen).count >= 5 || mine.count >= 10 { return .refusal(429, "rate_limited") }
    let asked = TeamWorld.Asked(
      signed: signed, enrollment: enrollment, account: account, model: body["deviceModel"]?.stringValue,
      expiresAt: elapsed + 48 * 3600)
    requests.append(asked)
    return .json(
      201,
      [
        "requestId": .string(asked.id), "deviceId": .string(TeamIDs.text(TeamSuite.deviceID(asked.keys))),
        "expiresAt": time(asked.expiresAt),
      ])
  }

  private func row(_ asked: TeamWorld.Asked) -> [String: JSONValue] {
    [
      "requestId": .string(asked.id), "accountId": .string(asked.account),
      "displayName": .string(people[asked.account]!.name),
      "deviceId": .string(TeamIDs.text(TeamSuite.deviceID(asked.keys))),
      "kind": .int(Int(asked.enrollment.applicant.kind)),
      "body": .string(asked.signed.body.base64EncodedString()),
      "signature": .string(asked.signed.signature.base64EncodedString()),
      "deviceModel": asked.model.map { .string($0) } ?? .null, "expiresAt": time(asked.expiresAt),
    ]
  }

  private func role(_ account: String) -> String {
    let state = chains[nil]!.states.last!
    let account = TeamIDs.bytes(account)
    return state.owner == account ? "owner" : account.flatMap { state.members[$0] }?.role == 1 ? "admin" : "member"
  }

  private var memberRows: [JSONValue] {
    standing.sorted { $0.key < $1.key }.map { id, status in
      [
        "accountId": .string(id), "displayName": .string(people[id]!.name), "role": .string(role(id)),
        "status": .string(status), "accountStatus": "active",
      ]
    }
  }

  private func projectRows(_ account: String) -> [JSONValue] {
    projects.filter { chains[$0]!.states.last!.members[TeamIDs.bytes(account)!] != nil }
      .map { ["id": .string($0), "code": .string("P-\($0.suffix(3))"), "role": "member"] }
  }

  private func deviceRows(_ account: String) -> [JSONValue] {
    chains[nil]!.states.last!.devices.sorted { TeamSuite.compareUnsigned($0.key, $1.key) < 0 }.map { id, device in
      let owner = device.account.map(TeamIDs.text)
      return [
        "deviceId": .string(TeamIDs.text(id)), "accountId": owner.map { .string($0) } ?? .null,
        "kind": .int(Int(device.kind)), "revokedSeq": device.revoked ? 1 : .null, "revokedAt": .null,
        "deviceModel": owner == account ? "iPhone 15" : .null,
      ]
    }
  }

  private func chainPage(_ project: String?, from seq: Int) -> TeamWorld.Answer {
    let commits = chains[project]!.commits
    let given = commits.dropLast(project == nil ? withheld : 0)
    let page = given.dropFirst(seq).prefix(2)
    let rows = page.map { commit -> JSONValue in
      [
        "seq": .int(commit.seq), "hash": .string(commit.hash), "body": .string(commit.body),
        "signature": .string(commit.signature), "receipt": .string(commit.receipt),
      ]
    }
    let last = commits.last!
    return .json(
      200,
      [
        "commits": .array(rows), "hasMore": .bool(seq + page.count < given.count),
        "head": ["seq": .int(last.seq), "hash": .string(last.hash)],
      ])
  }

  private func envelopePage(_ project: String?, device: String, from epoch: UInt64) -> TeamWorld.Answer {
    let all = (chains[project]!.envelopes[TeamIDs.bytes(device)!] ?? [:]).filter { $0.key >= epoch }
    let page = all.sorted { $0.key < $1.key }.prefix(2)
    let next = page.last.flatMap { last in all.keys.filter { $0 > last.key }.min() }
    return .json(
      200,
      [
        "envelopes": .array(
          page.flatMap { epoch, sealed in
            sealed.map { ["epoch": .int(Int(epoch)), "envelope": .string($0.base64EncodedString())] }
          }),
        "nextEpoch": next.map { .int(Int($0)) } ?? .null,
      ])
  }

  private func object(_ project: String?, _ parts: [String]) -> TeamWorld.Answer {
    let kind: UInt64 =
      switch parts.first {
      case "repositories": 2
      case "resources": 3
      case "activations": 4
      case "withdrawals": 5
      default: 1
      }
    let hasID = kind == 2 || kind == 3
    let id = hasID ? TeamIDs.bytes(parts[1])! : project.map { TeamIDs.bytes($0)! } ?? team
    let versions = chains[project]!.objects[TeamObjectKey(type: kind, id: id)] ?? [:]
    let version = parts.dropLast().last == "versions" ? UInt64(parts.last!)! : UInt64(versions.count)
    guard let object = versions[version] else { return .refusal(404, "not_found") }
    return .json(200, object)
  }
}

/// A Keychain that lives as long as the test.
final class SecretBox: TeamSecretStore {
  private let state = Mutex<(items: [String: Data], trouble: OSStatus?)>(([:], nil))

  var items: [String: Data] {
    get { state.withLock { $0.items } }
    set { state.withLock { $0.items = newValue } }
  }

  /// Set while it can neither be read nor written.
  var trouble: OSStatus? {
    get { state.withLock { $0.trouble } }
    set { state.withLock { $0.trouble = newValue } }
  }

  private func use<Result: Sendable>(_ use: (inout [String: Data]) -> Result) throws -> Result {
    try state.withLock { state in
      if let status = state.trouble { throw KeychainError(status: status) }
      return use(&state.items)
    }
  }

  func read(account: String) throws -> Data? { try use { $0[account] } }
  func add(_ secret: Data, account: String) throws -> Data {
    try use { items in
      if let kept = items[account] { return kept }
      items[account] = secret
      return secret
    }
  }
  func write(_ secret: Data, account: String) throws { try use { $0[account] = secret } }
  func delete(account: String) throws { try use { $0[account] = nil } }
  func accounts() throws -> [String] { try use { Array($0.keys) } }
}

/// What a phone has in its backups.
final class BackupBox: Sendable {
  private let state = Mutex<[String]>([])
  var marks: TeamMarks {
    TeamMarks { [self] in
      state.withLock { $0 }
    } write: { [self] marks in
      state.withLock { $0 = marks }
    }
  }
}

/// A folder of its own for each test, gone when the test is over.
final class TestFolder: Sendable {
  let url = URL.temporaryDirectory.appending(path: "teams-\(UUID().uuidString)", directoryHint: .isDirectory)
  deinit { try? FileManager.default.removeItem(at: url) }
}

/// A phone with the app on it, where somebody is signed in to a made-up server.
final class TestPhone: Sendable {
  let world: TeamWorld
  let person: TeamWorld.Person
  let device = TeamSuite.generateDevice()
  let box = SecretBox()
  let backup = BackupBox()
  let folder = TestFolder()

  var vault: TeamVault { TeamVault(store: box) }
  var files: TeamFiles { TeamFiles(root: folder.url) }
  var place: TeamPlace { TeamPlace(server: "s1", account: person.id, team: world.id) }

  /// - Parameters:
  ///   - isApproved: whether the team let the phone in before.
  ///   - handsOver: whether it has all keys then, or none yet.
  init(_ world: TeamWorld, _ person: TeamWorld.Person, isApproved: Bool = true, handsOver: Bool = true) throws {
    self.world = world
    self.person = person
    try files.beginInstall {}
    guard isApproved else { return }
    world.add(device, of: person, handsOver: handsOver)
    try vault.write(TeamVault.Device(device), as: .device, of: place)
  }

  /// The app as it starts, with what the phone has kept.
  func start(_ api: TeamServer? = nil) -> TeamSync {
    let (world, person) = (world, person)
    let account = TeamAccount(server: "s1", id: person.id, api: api ?? world.server(as: person), isOn: true) {
      world.identify()
    }
    return TeamSync(account!, vault: vault, files: files, marks: backup.marks, time: world.time)
  }

  /// The team after one more look at the server.
  func look(_ sync: TeamSync, open: Bool = true) async throws -> TeamDetail {
    await sync.refresh(open: open ? world.id : nil)
    return try #require(await sync.load().first)
  }

  var keys: TeamVault.Keys? { get throws { try vault.read(.keys, of: place) } }
  var request: TeamVault.Request? { get throws { try vault.read(.request, of: place) } }

  /// Spoils a file of the team that is kept here.
  func damage(_ name: String) throws {
    let folder = folder.url.appending(path: "\(place.server)/\(place.name)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try Data("?".utf8).write(to: folder.appending(path: name))
  }
}
