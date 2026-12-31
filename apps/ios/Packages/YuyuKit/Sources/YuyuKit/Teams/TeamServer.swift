import Foundation
import Synchronization

/// Why the team server gave nothing.
public enum TeamServerError: Error, Equatable, Sendable {
  /// Nothing answered, or something in front of the server did: a gateway, a sign-in page or a maintenance page.
  /// Nothing follows from it, whatever its status.
  case unreached
  /// The sign-in on this phone is over.
  case signInNeeded
  /// The request must wait for another version of the app. It says nothing about membership.
  case updateRequired
  /// The server itself said no.
  case refused(TeamRefusal)

  /// Whether the server itself says that this is not there for the account.
  var deniesAccess: Bool { if case .refused(let refusal) = self { refusal.deniesAccess } else { false } }
}

/// How the server words a refusal.
public struct TeamRefusal: Error, Equatable, Hashable, Sendable {
  public var status: Int
  public var code: String
  public var retryAfter: TimeInterval?
  var lastLeadProjectIDs: [String] = []

  public init(status: Int, code: String, retryAfter: TimeInterval? = nil) {
    self.status = status
    self.code = code
    self.retryAfter = retryAfter
  }

  /// Whether the server only had something else to do, and takes the same again a second later.
  var isBusy: Bool { code == "rate_limited" && retryAfter.map { $0 <= 1 } == true }

  /// Whether what was asked for is not there for this account. The last two refuse the device or the age of the
  /// sign-in, which says nothing of the thing asked for.
  public var deniesAccess: Bool {
    (status == 403 || status == 404) && code != "device_not_allowed" && code != "reauth_required"
  }
}

/// The team API of one server, asked as one signed-in account.
///
/// It goes out through the account's own requests, so the rules for the server, its certificate and the sign-in
/// hold here as they do there.
public struct TeamServer: Sendable {
  /// What the account has to show the server.
  public enum Access: Equatable, Sendable {
    case token(String)
    case signedOut
    /// Signed in, but there is no access to be had right now.
    case unavailable
  }

  static let timeout: TimeInterval = 15
  static let requestsPerSync = 100

  var firstHostedList: HostedTeamListing?
  let base: URL
  private let fetch: AccountService.Fetch
  private let access: @Sendable (_ refused: String?) async -> Access
  private var patience: Patience?
  // TeamSync installs the window shared by this account across sign-ins.
  var budget = TeamRequestBudget(window: TeamRequestWindow(), time: SessionTime(), owner: nil)
  var finalPass: TeamRequestBudget.Batch?
  /// An explicit departure with deferred deliveries resumes on the next tap instead of waiting unattended.
  private(set) var waitForBudget = true

  /// - Parameter access: gives an access token, another one than `refused`, which the server did not take.
  public init(
    base: URL, fetch: @escaping AccountService.Fetch, access: @escaping @Sendable (_ refused: String?) async -> Access
  ) {
    self.base = base
    self.fetch = fetch
    self.access = access
  }

  /// Two unanswered requests stop a pass. A rate limit only defers the operation that received it.
  func forOneSync(waitForBudget: Bool = true) -> TeamServer {
    var copy = self
    copy.waitForBudget = waitForBudget
    copy.patience = Patience()
    return copy
  }

  /// Whether the server was given up on. One that was only asked enough for now is still there.
  var hasGivenUp: Bool { patience?.isOver == true }

  /// Whether something was not asked for because this sync has asked enough, although the server answers.
  var isSpent: Bool { !hasGivenUp && patience?.isSpent == true }

  /// Requests still available to this pass, including the checks before delivering project keys.
  var requestsLeft: Int { patience?.remaining ?? .max }

  private final class Patience: Sendable {
    private let state = Mutex((left: TeamServer.requestsPerSync, unanswered: 0))
    var isOver: Bool { state.withLock { $0.unanswered >= 2 } }
    var isSpent: Bool { state.withLock { $0.left < 0 } }
    var remaining: Int { state.withLock { max(0, $0.left) } }
    /// Counts one more request, and says whether it may go out.
    func allowsOneMore() -> Bool {
      state.withLock { state in
        state.left -= 1
        return state.left >= 0 && state.unanswered < 2
      }
    }
    func answered() { state.withLock { $0.unanswered = 0 } }
    func wentUnanswered() { state.withLock { $0.unanswered += 1 } }
  }

  // MARK: - Requests

  func get<Answer: Decodable>(_ path: String, as _: Answer.Type = Answer.self) async throws(TeamServerError) -> Answer {
    try await send("GET", path)
  }

  func post<Answer: Decodable>(
    _ path: String, _ body: JSONValue, as _: Answer.Type = Answer.self, inviteTeam: String? = nil
  ) async throws(TeamServerError) -> Answer {
    try await send("POST", path, body: body, inviteTeam: inviteTeam)
  }

  enum TeamLeave: Sendable { case preview(UUID), confirm(UUID) }

  func canAsk(_ team: String) -> Bool { budget.allows("POST \(Self.path(team))/devices/requests") }

  func canDeliver(_ team: String, project: String?) -> Bool {
    let path = "\(Self.path(team, project))/envelopes"
    return budget.allows(Self.operation("POST", path, body: nil, inviteTeam: nil))
  }

  static func leaveOperation(_ team: String) -> String { "POST \(path(team))/leave" }

  /// Before preview there is no team ID. Keep a process-local identifier without holding on to the token.
  private static func invitationScope(_ path: String, _ body: JSONValue?) -> String? {
    guard path.hasPrefix("/api/v1/team-invites/"), let token = body?["token"]?.stringValue else { return nil }
    return "invite-\(token.hashValue)"
  }

  /// A request kind includes the verb and team, but not the particular project, device or page.
  private static func operation(_ method: String, _ path: String, body: JSONValue?, inviteTeam: String?) -> String {
    if let invitation = invitationScope(path, body) {
      return "\(method) \(path) \(inviteTeam ?? invitation)"
    }
    var parts = path.split(separator: "/")
    if parts.count > 4, parts[2] == "teams" {
      // Preview and confirmation are two steps of the same leave.
      if parts[4] == "leave" { return leaveOperation(String(parts[3])) }
      for i in 5..<parts.count where Int(parts[i]) != nil || UUID(uuidString: String(parts[i])) != nil {
        parts[i] = ":id"
      }
    }
    return "\(method) /" + parts.joined(separator: "/")
  }

  /// - Parameter body: goes out as it is given, so a repeated request says the same.
  func send<Answer: Decodable>(
    _ method: String, _ path: String, body: JSONValue? = nil, headers: [String: String] = [:],
    retryUnauthorized: Bool = true, teamLeave: TeamLeave? = nil, inviteTeam: String? = nil,
    operation: String? = nil, hostedProbe: Bool = false
  ) async throws(TeamServerError) -> Answer {
    let operation = operation ?? Self.operation(method, path, body: body, inviteTeam: inviteTeam)
    let invitation = Self.invitationScope(path, body)
    let scope = inviteTeam ?? invitation ?? path.split(separator: "/").dropFirst(3).first.map(String.init)
    var needsUpdate: Bool {
      firstHostedList?.requiresUpdate == true || budget.window.requiresUpdate(scope)
        || (invitation != nil && budget.window.requiresUpdate(invitation))
    }
    let limited = TeamServerError.refused(TeamRefusal(status: 429, code: "rate_limited"))
    let bytes = try body.map(Self.encoded)
    var refused: String?
    while true {
      guard budget.isCurrent else { throw .signInNeeded }
      guard !needsUpdate else { throw .updateRequired }
      guard budget.allows(operation) else { throw limited }
      if patience?.allowsOneMore() == false { throw .unreached }
      let batch: TeamRequestBudget.Batch
      if let finalPass {
        batch = finalPass
      } else {
        guard let one = await budget.reserve(1, forSync: patience != nil, wait: waitForBudget) else {
          if !waitForBudget, budget.isCurrent, !Task.isCancelled { throw limited }
          throw .unreached
        }
        batch = one
      }
      defer {
        if finalPass == nil { budget.window.release(batch.id) }
      }
      let token: String
      switch await access(refused) {
      case .token(let given): token = given
      case .signedOut: throw .signInNeeded
      case .unavailable: throw .unreached
      }
      // The account had nothing better to show.
      if token == refused { throw .signInNeeded }
      guard !needsUpdate else { throw .updateRequired }
      // Another attempt may have received a limit while we waited for access or renewed it.
      guard budget.allows(operation) else { throw limited }
      var request = URLRequest(url: base.appending(path: String(path.drop(while: { $0 == "/" }))))
      request.httpMethod = method
      request.timeoutInterval = Self.timeout
      request.cachePolicy = .reloadIgnoringLocalCacheData
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      if teamLeave != nil { request.setValue("no-store", forHTTPHeaderField: "Cache-Control") }
      var payload = bytes
      switch teamLeave {
      case .preview(let id):
        guard budget.leaveScope.contains(id) else {
          throw .refused(TeamRefusal(status: 409, code: "leave_scope_changed"))
        }
      case .confirm(let id):
        // Do not put the scope in a request until access is ready. Dismissal and sign-out can still cancel it.
        guard let token = budget.leaveScope.take(id) else {
          throw .refused(TeamRefusal(status: 409, code: "leave_scope_changed"))
        }
        payload = try Self.encoded(["scopeToken": .string(token)])
      case nil: break
      }
      if let bytes = payload {
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = bytes
      }
      for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
      let data: Data
      let response: HTTPURLResponse
      // Charge only actual attempts, including a renewed GET. A local wait is not a network failure.
      guard budget.send(batch, operation: operation) else { throw .unreached }
      do {
        (data, response) = try await fetch(request)
        patience?.answered()
      } catch {
        patience?.wentUnanswered()
        throw .unreached
      }
      if hostedProbe || firstHostedList != nil, method == "GET", path == "/api/v1/teams", response.statusCode == 404 {
        throw .refused(TeamRefusal(status: 404, code: "not_found"))
      }
      if response.statusCode == 429 {
        let header = response.value(forHTTPHeaderField: "Retry-After")
        let answer = try? JSONDecoder().decode(JSONValue.self, from: data)
        let seconds = answer?["retryAfter"]?.intValue
        // A full device roster is a capacity limit, not a request to wait.
        if header != nil || seconds != nil || answer?["error"]?.stringValue != "quota_exceeded" {
          budget.deferRequests(for: operation, retryAfter: header, seconds: seconds)
        }
      }
      if teamLeave != nil {
        // An older server may have no preview route and return a plain 404.
        // Only a separate membership check can distinguish that from a missing team.
        if case .preview = teamLeave, response.statusCode == 404 {
          throw .refused(TeamRefusal(status: 404, code: "not_found"))
        }
        switch response.statusCode {
        case 401: throw .signInNeeded
        case 403: throw .refused(Self.refusal(data, response) ?? TeamRefusal(status: 403, code: "forbidden"))
        case 429: throw limited
        case 201..<300: throw .unreached
        default: break
        }
      }
      if (200..<300).contains(response.statusCode) {
        // A page put in front of the server answers 200 as well, but not with this.
        guard let answer = try? JSONDecoder().decode(Answer.self, from: data) else { throw .unreached }
        return answer
      }
      guard let refusal = Self.refusal(data, response, teamLeave: teamLeave) else {
        // A plain 429 starts the same wait as a structured response, including on the first read.
        throw response.statusCode == 429 ? limited : .unreached
      }
      if refusal.status == 426, refusal.code == "client_upgrade_required" {
        // A late response from an old sign-in must not stop a newer one.
        _ = budget.commit { budget.window.requireUpdate(for: scope, invitation: invitation) }
        throw .updateRequired
      }
      if refusal.status == 401 {
        guard retryUnauthorized, finalPass == nil, refused == nil else { throw .signInNeeded }
        refused = token
        continue
      }
      throw .refused(refusal)
    }
  }

  private static func encoded(_ body: JSONValue) throws(TeamServerError) -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    guard let bytes = try? encoder.encode(body) else { throw .unreached }
    return bytes
  }

  /// The team server names its errors in snake case. Gateways answer in prose, with a page or not at all.
  private static func refusal(_ data: Data, _ response: HTTPURLResponse, teamLeave: TeamLeave? = nil) -> TeamRefusal? {
    guard let body = try? JSONDecoder().decode(JSONValue.self, from: data), let code = body["error"]?.stringValue,
      code.wholeMatch(of: /[a-z][a-z0-9_]*/) != nil
    else { return nil }
    let seconds = response.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
    var refusal = TeamRefusal(
      status: response.statusCode, code: code, retryAfter: seconds.flatMap { $0.isFinite && $0 > 0 ? $0 : nil })
    if teamLeave != nil, refusal.status == 409, code == "last_lead",
      let ids = try? body["projectIds"]?.decode(as: [String].self),
      ids.allSatisfy({ TeamIDs.bytes($0) != nil }), Set(ids).count == ids.count
    {
      refusal.lastLeadProjectIDs = ids
    }
    return refusal
  }
}

// MARK: - Reading

extension TeamServer {
  /// A team, or one of its projects.
  private static func path(_ team: String, _ project: String? = nil) -> String {
    let path = "/api/v1/teams/\(team)"
    return project.map { "\(path)/projects/\($0)" } ?? path
  }

  func teams() async throws(TeamServerError) -> [TeamWire.Team] {
    if let teams = firstHostedList?.take() { return teams }
    let answer: TeamWire.Teams = try await get("/api/v1/teams")
    return answer.teams
  }

  /// Whether the server is being restored from a backup. Then it turns down whatever is to be written before it looks
  /// at it, so it is asked for a team without saying which, and never makes one. Nil when its answer settles nothing.
  func isRestoring() async -> Bool? {
    do throws(TeamServerError) {
      let _: JSONValue = try await post("/api/v1/teams", .object([:]))
      return nil
    } catch {
      guard case .refused(let refusal) = error else { return nil }
      if refusal.code == "restore_replay_mode" { return true }
      return refusal.status == 400 ? false : nil
    }
  }

  func members(_ team: String) async throws(TeamServerError) -> [TeamWire.Member] {
    let answer: TeamWire.Members = try await get("\(Self.path(team))/members")
    return answer.members
  }

  func projects(_ team: String) async throws(TeamServerError) -> [TeamWire.Project] {
    let answer: TeamWire.Projects = try await get("\(Self.path(team))/projects")
    return answer.projects
  }

  func devices(_ team: String) async throws(TeamServerError) -> [TeamWire.Device] {
    let answer: TeamWire.Devices = try await get("\(Self.path(team))/devices")
    return answer.devices
  }

  func requests(_ team: String) async throws(TeamServerError) -> [TeamWire.Request] {
    let answer: TeamWire.Requests = try await get("\(Self.path(team))/devices/requests")
    return answer.requests
  }

  func rekeys(_ team: String) async throws(TeamServerError) -> [TeamWire.Rekey] {
    let answer: TeamWire.Rekeys = try await get("\(Self.path(team))/rekey")
    return answer.tasks
  }

  /// The record of a team or a project from commit `seq` on, a page of it.
  func chain(_ team: String, project: String? = nil, from seq: Int) async throws(TeamServerError) -> TeamWire.Chain {
    try await get("\(Self.path(team, project))/chain/from/\(seq)")
  }

  /// The keys sealed to a device, a page of them.
  func envelopes(_ team: String, project: String? = nil, device: String, from epoch: Int)
    async throws(TeamServerError) -> TeamWire.Envelopes
  {
    // Pages of one project's keys share a wait, never a different project's.
    let scope = Self.path(team, project)
    return try await send("GET", "\(scope)/devices/\(device)/envelopes/from/\(epoch)", operation: "read keys \(scope)")
  }

  func resources(_ team: String, project: String? = nil) async throws(TeamServerError) -> [TeamWire.Resource] {
    let answer: TeamWire.Resources = try await get("\(Self.path(team, project))/resources")
    return answer.resources
  }

  /// - Parameter version: the newest one when nil.
  func object(_ team: String, project: String?, kind: TeamObjectKind, id: String, version: Int? = nil)
    async throws(TeamServerError) -> TeamWire.Object
  {
    let suffix = version.map { "/versions/\($0)" } ?? ""
    let place =
      switch kind {
      case .project: ""
      case .repository: "/repositories/\(id)"
      case .resource: "/resources/\(id)"
      case .activations: "/activations"
      case .withdrawals: "/withdrawals"
      }
    return try await get(Self.path(team, project) + place + suffix)
  }

  /// Tells the server that this phone refused something it gave. It takes a reason and how far the record had been
  /// checked, and nothing else.
  func raiseAlarm(_ team: String, project: String?, reason: TeamErrorReason, head: TeamHead?)
    async throws(TeamServerError)
  {
    var body: [String: JSONValue] = ["reasonCode": .string(reason.rawValue)]
    if let project { body["projectId"] = .string(project) }
    if let head {
      body["seq"] = .int(Int(head.seq))
      body["hash"] = .string(head.hash.base64EncodedString())
    }
    let _: JSONValue = try await post("\(Self.path(team))/security-alarms", .object(body))
  }
}

// MARK: - A device that asks to be let in

extension TeamServer {
  private static func path(request: String, in team: String) -> String {
    "\(path(team))/devices/requests/\(request)"
  }

  /// - Parameter model: what kind of phone it is, for people to tell it by. It proves nothing.
  func ask(_ team: String, _ signed: TeamSigned, model: String?) async throws(TeamServerError) -> TeamWire.Receipt {
    var body: [String: JSONValue] = [
      "body": .string(signed.body.base64EncodedString()),
      "signature": .string(signed.signature.base64EncodedString()),
    ]
    if let model { body["deviceModel"] = .string(model) }
    return try await post("\(Self.path(team))/devices/requests", .object(body))
  }

  func request(_ id: String, in team: String) async throws(TeamServerError) -> TeamWire.Asked {
    try await get(Self.path(request: id, in: team))
  }

  func withdraw(_ request: String, in team: String) async throws(TeamServerError) {
    let _: JSONValue = try await send("DELETE", Self.path(request: request, in: team))
  }

  /// Gives away the applicant's part of the digits. The server takes it once.
  func reveal(_ nonce: Data, for request: String, in team: String) async throws(TeamServerError) {
    let body: JSONValue = ["nonce": .string(nonce.base64EncodedString())]
    let _: JSONValue = try await post("\(Self.path(request: request, in: team))/reveal", body)
  }
}

// MARK: - Coming by an invite

extension TeamServer {
  private static func about(_ token: String, _ more: [String: JSONValue] = [:]) -> JSONValue {
    .object(more.merging(["token": .string(token)]) { $1 })
  }

  func preview(_ token: String) async throws(TeamServerError) -> TeamWire.Preview {
    try await post("/api/v1/team-invites/preview", Self.about(token))
  }

  /// The record of the team that an invite is for, from commit `seq` on, a page of it.
  func chain(for token: String, from seq: Int, in team: String? = nil) async throws(TeamServerError) -> TeamWire.Chain {
    try await post("/api/v1/team-invites/chain", Self.about(token, ["fromSeq": .int(seq)]), inviteTeam: team)
  }

  /// Takes an invite, which works once.
  func claim(_ token: String, in team: String? = nil) async throws(TeamServerError) -> TeamWire.Claim {
    try await post("/api/v1/team-invites/claim", Self.about(token), inviteTeam: team)
  }

  func turnDown(_ token: String) async throws(TeamServerError) {
    let _: JSONValue = try await post("/api/v1/team-invites/decline", Self.about(token))
  }
}

// MARK: - Letting devices in

extension TeamServer {
  /// The invites that nobody confirmed yet. Only somebody who lets others in gets them.
  func invites(_ team: String) async throws(TeamServerError) -> [TeamWire.Invite] {
    let answer: TeamWire.Invites = try await get("\(Self.path(team))/invites")
    return answer.invites
  }

  /// Leaves a device's part of the digits for a request, or its answer to the code of one. The server takes one of
  /// each device, and that one again until its time is up.
  func check(_ nonce: Data, by device: Data, of request: String, in team: String)
    async throws(TeamServerError) -> TeamWire.Checking
  {
    let body: JSONValue = [
      "approverDeviceId": .string(TeamIDs.text(device)), "nonce": .string(nonce.base64EncodedString()),
    ]
    return try await post("\(Self.path(request: request, in: team))/sas", body)
  }

  func decline(_ request: String, in team: String) async throws(TeamServerError) {
    let _: JSONValue = try await send("POST", "\(Self.path(request: request, in: team))/decline")
  }

  /// - Parameter older: keys that the device may have besides the one that the commit brings.
  func approve(
    _ request: String, in team: String, _ commit: TeamDraft, older: [TeamSealedKey] = [], project: TeamDraft? = nil
  ) async throws(TeamServerError) {
    var body = Self.approval(commit, project: project)
    if !older.isEmpty { body["backfillEnvelopes"] = .array(older.map { $0.json(withEpoch: true) }) }
    let _: JSONValue = try await post("\(Self.path(request: request, in: team))/approve", .object(body))
  }

  /// The same for somebody who came by an invite that was for nobody in particular.
  func confirm(
    _ invite: String, for account: String, in team: String, _ commit: TeamDraft, project: TeamDraft?
  ) async throws(TeamServerError) {
    var body = Self.approval(commit, project: project)
    body["accountId"] = .string(account)
    let _: JSONValue = try await post("\(Self.path(team))/invites/\(invite)/confirm", .object(body))
  }

  private static func approval(_ commit: TeamDraft, project: TeamDraft?) -> [String: JSONValue] {
    var body: [String: JSONValue] = ["teamCommit": commit.signed.json]
    if !commit.keys.isEmpty { body["teamEnvelopes"] = .array(commit.keys.map { $0.json() }) }
    if let project {
      body["projectCommit"] = project.signed.json
      body["projectEnvelopes"] = .array(project.keys.map { $0.json() })
    }
    return body
  }

  /// How many keys, and how many copies of a text's key, the server takes at a time.
  static let (mostKeys, mostCopies) = (500, 100)

  /// Hands over keys that were there before. What a device has already is passed over, so this can be done again.
  func handOver(_ keys: [TeamSealedKey], from device: Data, in team: String, project: String?)
    async throws(TeamServerError)
  {
    let body: JSONValue = [
      "senderDeviceId": .string(TeamIDs.text(device)), "envelopes": .array(keys.map { $0.json(withEpoch: true) }),
    ]
    let answer: JSONValue = try await post("\(Self.path(team, project))/envelopes", body)
    // A successful batch skips rows already stored for this sender, including after a lost receipt.
    guard let stored = answer["stored"]?.intValue, (0...keys.count).contains(stored) else { throw .unreached }
  }

  /// Gives the server the keys of texts as they were sealed again for the newest key.
  func keep(_ copies: [TeamSigned], in team: String, project: String?) async throws(TeamServerError) {
    let wraps = copies.map { copy -> JSONValue in
      [
        "record": .string(copy.body.base64EncodedString()), "signature": .string(copy.signature.base64EncodedString()),
      ]
    }
    let _: JSONValue = try await post("\(Self.path(team, project))/objects/wraps", ["wraps": .array(wraps)])
  }
}

// MARK: - Taking somebody out

extension TeamServer {
  enum ChainWrite { case replaceKey, fulfillTask, revokeDevice }

  /// Only a key change without a task is limited separately for each project.
  /// All three actions share the wire format and the account's rolling request budget.
  func append(_ commit: TeamDraft, to team: String, project: String? = nil, for action: ChainWrite)
    async throws(TeamServerError)
  {
    let operation =
      switch action {
      case .replaceKey: "replace \(Self.path(team, project))"
      case .fulfillTask: "renew \(team)"
      case .revokeDevice: "revoke \(team)"
      }
    let _: JSONValue = try await send(
      "POST", "\(Self.path(team, project))/chain",
      body: ["commit": commit.signed.json, "envelopes": .array(commit.keys.map { $0.json() })], operation: operation)
  }

  /// Where the projects stand that some devices signed something in, which a commit names that takes these out.
  func anchors(of devices: [Data], in team: String) async throws(TeamServerError) -> [TeamAnchor] {
    let answer: TeamWire.Anchors = try await post(
      "\(Self.path(team))/chain/anchors", ["deviceIds": .array(devices.map { .string(TeamIDs.text($0)) })])
    let anchors = answer.anchors.compactMap(TeamAnchor.init)
    guard anchors.count == answer.anchors.count else { throw .unreached }
    return anchors
  }

  /// Lets a device do nothing more. Whoever calls this has asked the user whether it may be their last one.
  func shutOut(_ device: Data, in team: String) async throws(TeamServerError) {
    let _: JSONValue = try await send(
      "DELETE", "\(Self.path(team))/devices/\(TeamIDs.text(device))", headers: ["Yuyu-Confirm": "last_device"])
  }
}

extension TeamSigned {
  fileprivate var json: JSONValue {
    ["body": .string(body.base64EncodedString()), "signature": .string(signature.base64EncodedString())]
  }
}

extension TeamSealedKey {
  /// - Parameter withEpoch: for one that is not of the commit it goes with.
  fileprivate func json(withEpoch: Bool = false) -> JSONValue {
    var fields: [String: JSONValue] = [
      "deviceId": .string(TeamIDs.text(device)), "envelope": .string(envelope.base64EncodedString()),
    ]
    if withEpoch { fields["epoch"] = .int(Int(epoch)) }
    return .object(fields)
  }
}

// MARK: - The signed-in account

extension YuyuAccount {
  /// Access for the teams of `account` and of nobody else: asked as whoever signed in meanwhile, the server would say
  /// that these teams are not there.
  /// - Parameter account: as `TeamAccount.id` writes it.
  public func teamAccess(of account: String, refused: String?) async -> TeamServer.Access {
    let token = await accessToken(refused: refused)
    // Only now, since that can be the access of a sign-in that took the place of the last one.
    guard status.account?.profile.id.lowercased() == account else { return .signedOut }
    return token.map { .token($0) } ?? .unavailable
  }
}
