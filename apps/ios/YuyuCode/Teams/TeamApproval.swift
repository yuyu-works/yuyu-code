import Foundation
import Observation
import YuyuKit

/// Letting a device into a team with this phone: which one it is, how the user makes sure of that, and what came of it.
@Observable
final class TeamApproval {
  enum Page {
    /// The camera, for the code that a device of the user's own shows.
    case scan
    /// The server is asked whose code this is.
    case lookup(String)
    /// What the device is, or how far comparing digits with it is.
    case device
    case over(Outcome)
  }

  enum Outcome {
    /// This phone let it in.
    case approved
    /// The user said that a device of their account is not theirs.
    case notMine
    case mismatch, timedOut
    /// Nil for another device of this account's.
    case approvedAlready(by: String?)
    case askedAgain(TeamWaitingDevice)
    case gone, notAllowed, differs
    case needsLead(by: String?)
    case checkedElsewhere(by: String?)
    case checkStarted, answeredCode
    /// A phone that anybody can pick up and use lets nobody in.
    case noPasscode

    // What a code turned out to be, besides a device that can be let in.
    case notACode, expiredCode, approvedCode
    /// Nil when it is not up to this account either way.
    case someoneElses(TeamWaitingDevice?)
    /// The pages were opened for another team than the code is for. Nil when this phone is not in that one itself.
    case anotherTeam(TeamWaitingDevice?, TeamScannedCode?)

    case trouble(TeamObstacle)
  }

  /// Nil until a code says which team it is for.
  private(set) var team: String?
  /// As the user saw it first, which is what gets signed.
  private(set) var device: TeamWaitingDevice?
  /// Nil where digits are compared.
  private(set) var code: TeamScannedCode?
  private(set) var page: Page
  /// The digits that were filled in.
  var entry = TeamDigitEntry()
  private(set) var isBusy = false
  /// Face ID covers the page.
  private(set) var isAsking = false
  /// What it goes on after, or what the user has to know before they try once more.
  private(set) var holdup: TeamObstacle?
  /// Goes up whenever scanning starts over, so a code still in view is read again.
  private(set) var scans = 0

  @ObservationIgnored let teams: TeamsModel
  @ObservationIgnored private var isClosed = false

  /// For a device that waits, or for whichever of the user's own shows its code.
  init(_ device: TeamWaitingDevice?, in team: String, teams: TeamsModel) {
    (self.device, self.team, self.teams) = (device, team, teams)
    // Its code will not do any more once digits are being compared.
    page = if let device, !device.isMine || device.check != nil { .device } else { .scan }
  }

  /// For a code that was read somewhere else in the app.
  init(code: String, teams: TeamsModel) {
    self.teams = teams
    page = .lookup(code)
  }

  /// The team as it is now.
  var detail: TeamDetail? { team.flatMap(teams.team) }

  var needsUpdate: Bool {
    switch page {
    case .over(.differs), .over(.mismatch), .over(.notMine), .over(.trouble(.paused)): return false
    default: return holdup == .updateRequired || detail?.requiresUpdate == true
    }
  }

  /// Whether its code shows which device it is. Digits are compared otherwise.
  var isByCode: Bool {
    #if DEBUG
      if isStagedByCode { return true }
    #endif
    return code != nil
  }

  /// How far comparing digits is.
  var check: TeamCheck? { waiting?.check }

  /// Whether the device of the digits is not on the list any more, for another reason than what this phone does.
  var isGone: Bool {
    guard case .device = page, code == nil, !isBusy else { return false }
    return waiting == nil
  }

  private var waiting: TeamWaitingDevice? { detail?.waiting.first { $0.id == device?.id } }

  // MARK: - While it is in front

  func follow() async {
    isClosed = false
    while !Task.isCancelled {
      switch page {
      case .lookup(let text): await look(up: text)
      case .device where code == nil && check != nil && !isBusy:
        guard let team, let device else { break }
        try? await teams.run { await $0.readCheck(of: device.id, in: team) }
      default: break
      }
      try? await Task.sleep(for: .seconds(2))
    }
  }

  /// Nothing that waits for the server or for the team's keys goes on without its page.
  func close() { isClosed = true }

  // MARK: - Which device it is

  func read(_ text: String) {
    guard case .scan = page else { return }
    page = .lookup(text)
    Task { await look(up: text) }
  }

  func scanAgain() {
    (page, code, holdup) = (.scan, nil, nil)
    scans += 1
  }

  /// Goes on with a device by comparing digits.
  func compareDigits(with device: TeamWaitingDevice) {
    (self.device, code, holdup, entry) = (device, nil, nil, TeamDigitEntry())
    page = .device
  }

  /// Goes on with the device of a code for another team.
  func change(to device: TeamWaitingDevice, by code: TeamScannedCode) { show(device, code) }

  private func show(_ device: TeamWaitingDevice, _ code: TeamScannedCode) {
    (self.device, self.code, holdup) = (device, code, nil)
    page = .device
  }

  private func look(up text: String) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    let scan: TeamScan
    do throws(TeamObstacle) {
      scan = try await teams.run { (sync) async throws(TeamObstacle) in try await sync.read(code: text) }
    } catch {
      holdup = error
      if error != .unreached, error != .signInNeeded { page = .over(.trouble(error)) }
      return
    }
    // The user may have gone on without it.
    guard case .lookup(text) = page else { return }
    holdup = nil
    let opened = team
    switch scan {
    case .device(let device, let team, let code):
      self.team = team
      if opened == nil || opened == team { show(device, code) } else { page = .over(.anotherTeam(device, code)) }
    case .someoneElses(let device, let team):
      self.team = team
      page = .over(.someoneElses(device))
    case .unapproved(let team):
      self.team = team
      page = .over(.anotherTeam(nil, nil))
    case .expired(let team):
      self.team = team
      page = .over(.expiredCode)
    case .approved(let team):
      self.team = team
      page = .over(.approvedCode)
    case .differs(let team):
      self.team = team
      page = .over(.differs)
    case .unknown: page = .over(.notACode)
    }
  }

  // MARK: - What the user does

  func start() async {
    guard let team, let device else { return }
    await perform { (sync) async throws(TeamObstacle) in try await sync.startCheck(of: device, in: team) }
  }

  func approve() async {
    guard let team, let device, !isBusy else { return }
    guard AppLock.hasPasscode else { return page = .over(.noPasscode) }
    isAsking = true
    let answer = await AppLock.confirm(reason: yuyuText("Confirm it’s you before approving this device"))
    isAsking = false
    guard case .confirmed = answer, !isClosed else { return }
    let proof: TeamProof = code.map { .code($0) } ?? .digits(entry.groups)
    let isDone = await perform { (sync) async throws(TeamObstacle) in
      try await sync.approve(device, by: proof, in: team)
    }
    guard isDone else { return }
    page = .over(.approved)
    // It gets the rest of its keys with the next look.
    teams.restart()
  }

  /// Turns the device down, which takes no more than a tap.
  func decline() async -> Bool {
    guard let team, let device else { return false }
    let isDone = await perform { (sync) async throws(TeamObstacle) in try await sync.decline(device, in: team) }
    if isDone, device.isMine { page = .over(.notMine) }
    return isDone
  }

  /// The user has looked again, and the digits are different.
  func stop() { putAside(.mismatch) }

  func timedOut() { putAside(.timedOut) }

  /// Nobody can compare digits with this phone for the same request again.
  private func putAside(_ outcome: Outcome) {
    page = .over(outcome)
    guard let team, let device else { return }
    Task { try? await teams.run { await $0.putAside(device.id, in: team) } }
  }

  /// Says what became of the request when it is not on the list any more.
  func settle() { page = .over(outcome) }

  private var outcome: Outcome {
    guard let detail, let device else { return .gone }
    if let handled = detail.handled.first(where: { $0.id == device.id }), handled.isApproved {
      return .approvedAlready(by: handled.by)
    }
    let newer = detail.waiting
      .filter { $0.account == device.account && $0.kind == device.kind && $0.askedAt > device.askedAt }
      .max { $0.askedAt < $1.askedAt }
    return newer.map(Outcome.askedAgain) ?? .gone
  }

  /// Does something, and goes on with it by itself once the server answers or the team has its new keys.
  ///
  /// - Returns: whether it is done.
  @discardableResult
  private func perform(_ work: @escaping (TeamSync) async throws(TeamObstacle) -> Void) async -> Bool {
    guard !isBusy else { return false }
    (isBusy, holdup) = (true, nil)
    defer { isBusy = false }
    while !isClosed {
      do throws(TeamObstacle) {
        try await teams.run(work)
        holdup = nil
        return true
      } catch {
        holdup = error
        guard error == .unreached || error == .updating else {
          stop(at: error)
          return false
        }
      }
      try? await Task.sleep(for: .seconds(4))
    }
    return false
  }

  private func stop(at obstacle: TeamObstacle) {
    switch obstacle {
    // The user can go on from where they are.
    case .overtaken, .signInNeeded: break
    case .changed: device = waiting ?? device
    case .mismatch: putAside(.mismatch)
    case .checkOver: putAside(.timedOut)
    case .gone: page = .over(code == nil ? outcome : .expiredCode)
    case .approvedAlready(let by): page = .over(.approvedAlready(by: by))
    case .notAllowed: page = .over(.notAllowed)
    case .differs: page = .over(.differs)
    case .needsLead(let by): page = .over(.needsLead(by: by))
    case .checkedElsewhere(let by): page = .over(.checkedElsewhere(by: by))
    case .checkStarted: page = .over(.checkStarted)
    case .answeredCode: page = .over(.answeredCode)
    default: page = .over(.trouble(obstacle))
    }
  }

  // MARK: - Afterwards

  /// The next device that waits in this team.
  var next: TeamWaitingDevice? { detail?.waiting.first { $0.id != device?.id } }

  /// The phone that the new device may have taken the place of: another one of the user's, or this one when that is
  /// the only one.
  var oldPhone: TeamOwnDevice? {
    guard let device, device.isMine, let detail else { return nil }
    let phones = detail.devices.filter {
      $0.kind == .phone && $0.standing == .active && $0.fingerprint != device.fingerprint
    }
    return phones.first { !$0.isThis } ?? (device.kind == .phone ? phones.first : nil)
  }

  #if DEBUG
    private var isStagedByCode = false

    /// Fills the pages for the gallery. Nothing is asked of a server.
    func stage(_ page: Page, entry: [String] = [], isByCode: Bool = false) {
      (self.page, isStagedByCode) = (page, isByCode)
      self.entry = TeamDigitEntry(groups: entry)
    }
  #endif
}

/// Three groups of five digits as they are filled in, one after another.
struct TeamDigitEntry: Equatable {
  static let length = 5
  private(set) var groups = ["", "", ""]
  /// The one that takes what is typed.
  private(set) var active = 0

  init(groups: [String] = []) {
    for (index, group) in groups.enumerated() { self.groups[index] = group }
    active = max(groups.count - 1, 0)
  }

  /// How many groups are right, from the first one on.
  func matching(_ digits: TeamExpectedDigits) -> Int {
    groups.indices.prefix { digits.matches(groups[$0], at: $0) }.count
  }

  /// Goes to a group. The ones after the first that is not right have to wait.
  mutating func go(to index: Int, _ digits: TeamExpectedDigits) { active = min(index, matching(digits), 2) }

  /// Takes digits that were typed one by one or pasted, for the group at hand or for all three.
  mutating func type(_ text: String, _ digits: TeamExpectedDigits) {
    let typed = text.filter { !$0.isWhitespace }
    guard typed.allSatisfy({ $0.isASCII && $0.isNumber }) else { return }
    switch typed.count {
    case 1:
      if groups[active].count == Self.length {
        // One that is right goes over into the next, and one that is not starts anew.
        if digits.matches(groups[active], at: active), active < 2 { active += 1 } else { groups[active] = "" }
      }
      groups[active] += typed
    case Self.length: groups[active] = typed
    case Self.length * 3:
      for index in groups.indices {
        groups[index] = String(typed.dropFirst(index * Self.length).prefix(Self.length))
      }
    default: return
    }
    if groups[active].count == Self.length { active = min(matching(digits), 2) }
  }

  /// Takes the last digit away. A group that is empty after that hands over to the one before it.
  mutating func delete() {
    if !groups[active].isEmpty { groups[active].removeLast() }
    if groups[active].isEmpty, active > 0 { active -= 1 }
  }
}

/// Taking devices of the user's own out of a team, once they have shown that it is them.
@Observable
final class TeamRemoval {
  private(set) var isBusy = false
  /// Face ID covers the page.
  private(set) var isAsking = false
  /// What it goes on after, or what keeps it from being done.
  private(set) var obstacle: TeamObstacle?
  @ObservationIgnored private var isClosed = false

  func close() { isClosed = true }

  func forget() { obstacle = nil }

  /// - Returns: whether they are out.
  func revoke(_ devices: Set<TeamOwnDevice.ID>, in team: String, teams: TeamsModel) async -> Bool {
    guard !isBusy else { return false }
    (isBusy, isAsking, isClosed, obstacle) = (true, true, false, nil)
    defer { isBusy = false }
    let answer = await AppLock.confirm(reason: yuyuText("Confirm it’s you before revoking this device"))
    isAsking = false
    guard case .confirmed = answer else { return false }
    while !isClosed {
      do throws(TeamObstacle) {
        try await teams.run { (sync) async throws(TeamObstacle) in try await sync.revoke(devices, in: team) }
        obstacle = nil
        teams.restart()
        return true
      } catch {
        obstacle = error
        guard error == .unreached || error == .updating else { return false }
      }
      try? await Task.sleep(for: .seconds(4))
    }
    return false
  }

  /// What to say of it on the page that it was asked for on.
  func note(server: String, hosted: Bool) -> String? {
    guard obstacle != .updateRequired else { return nil }
    return obstacle?.note(
      server: server,
      whileUpdating: yuyuText("The team’s keys are updating. This continues when that’s done."),
      hosted: hosted)
  }
}

extension TeamObstacle {
  /// A line over the buttons, for what the user can wait for or try once more.
  func note(server: String, whileUpdating: String, hosted: Bool) -> String {
    switch self {
    case .unreached: yuyuText("Can’t reach \(server). This picks up once you’re back.")
    case .updating: whileUpdating
    case .overtaken: yuyuText("Someone else just changed the team. Try once more.")
    case .changed:
      yuyuText(
        "The project this person would join has changed, so nothing was approved. Check the one shown now, then approve again."
      )
    default:
      {
        let trouble = trouble(in: "", hosted: hosted)
        return [trouble.title, trouble.text].compactMap(\.self).joined(separator: "\n")
      }()
    }
  }
}
