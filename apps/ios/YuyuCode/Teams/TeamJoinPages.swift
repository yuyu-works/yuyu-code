import Observation
import SwiftUI
import YuyuKit

// This phone's way into a team, as its user sees it: the code or the digits that show whose it is, waiting for
// whoever lets it in, one more look at the team, and how it ends when it does not work out.

/// What the pages have to know besides the team itself.
@Observable
final class TeamJoin {
  let team: String
  /// Compares digits though another phone could scan this one.
  var usesDigits = false
  /// None of the user's devices in the team is at hand.
  var hasNoDevices = false
  /// Whom of several to compare digits with, before anything is shown to them.
  var picked: TeamChecker.ID?
  /// The user's devices that wait, once there are too many of them.
  var waiting: [TeamWaitingDevice]?
  private(set) var isBusy = false
  /// Why the last thing that the user asked for did not happen.
  private(set) var obstacle: TeamObstacle?
  /// The user wants another request in place of one that is over.
  private var asksAgain: Bool
  #if DEBUG
    /// For the gallery, which has no request.
    @ObservationIgnored var sampleCode: String?
  #endif

  @ObservationIgnored let teams: TeamsModel

  /// - Parameter again: whether the user asks for another request, also after one that ended for good reason.
  init(_ team: String, again: Bool, teams: TeamsModel) {
    self.team = team
    self.teams = teams
    asksAgain = false
    if case .over(let end) = teams.team(team)?.joining?.step, again || end.isWorthAnother { startAgain() }
  }

  /// Looks how the request stands for as long as its page is in front, and sends one when there is none.
  func follow() async {
    while !Task.isCancelled {
      if isUnasked {
        await ask()
      } else if !isBusy {
        try? await teams.run { [team] in await $0.checkRequest(in: team) }
      }
      try? await Task.sleep(for: .seconds(isClose ? 2 : 4))
    }
  }

  /// Sends another request, or stops at what has to be done before that.
  func askAgain() {
    startAgain()
    if asksAgain { Task { await ask() } }
  }

  private func startAgain() {
    (usesDigits, picked, obstacle, waiting) = (false, nil, nil, nil)
    hasNoDevices = teams.team(team).map { [.lostDevices, .recoveryCode].contains($0.wayIn) } ?? false
    asksAgain = !hasNoDevices
  }

  func forget() { obstacle = nil }

  /// The code for another phone of the user's. Nil until the server has the request.
  func code() async -> String? {
    #if DEBUG
      if let sampleCode { return sampleCode }
    #endif
    return try? await teams.run { [team] (sync) async throws(TeamObstacle) in await sync.scanCode(in: team) }
  }

  func withdraw(_ device: TeamWaitingDevice) async {
    await perform { [team] (sync) async throws(TeamObstacle) in try await sync.withdraw(device, in: team) }
    guard obstacle == nil else { return }
    waiting?.removeAll { $0.id == device.id }
  }

  func loadWaiting() async {
    await perform { [team] (sync) async throws(TeamObstacle) in try await sync.ownRequests(in: team) }.map {
      waiting = $0
    }
  }

  @discardableResult
  func perform<Outcome>(_ work: (TeamSync) async throws(TeamObstacle) -> Outcome) async -> Outcome? {
    guard !isBusy else { return nil }
    (isBusy, obstacle) = (true, nil)
    defer { isBusy = false }
    do { return try await teams.run(work) } catch { obstacle = error }
    return nil
  }

  private func ask() async {
    await perform { [team] (sync) async throws(TeamObstacle) in
      try await sync.ask(team, model: UIDevice.modelName)
    }
    if obstacle != .unreached { asksAgain = false }
  }

  private var isUnasked: Bool {
    guard !isBusy, obstacle == nil || obstacle == .unreached, let team = teams.team(team) else { return false }
    guard team.phone == .unapproved, team.ending == nil else { return false }
    if asksAgain { return true }
    return team.joining == nil && !hasNoDevices && [.ownPhone, .ownComputer, .others].contains(team.wayIn)
  }

  /// Whether somebody is at it on the other side.
  private var isClose: Bool {
    switch teams.team(team)?.joining?.step {
    case .offered, .revealing, .comparing: true
    default: false
    }
  }
}

struct TeamJoinPages: View {
  @Bindable var join: TeamJoin
  let go: (TeamFlow?) -> Void
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase
  /// The team as it was before this phone was in it, for the page to stay as it is while its mark says so.
  @State private var before: TeamDetail?
  @State private var question: TeamQuestion?

  var body: some View {
    let now = app.teams.team(join.team)
    let isIn = now?.phone == .approved
    let isOver = now == nil || now?.ending != nil
    ZStack {
      Palette.app.ignoresSafeArea()
      if let team = isIn ? before : now { page(of: team, isIn: isIn).disabled(isIn) }
    }
    .teamQuestion($question)
    .onChange(of: now, initial: true) { if !isIn { before = now } }
    .onChange(of: isOver, initial: true) { if isOver { go(nil) } }
    .task(id: phase == .active && !isIn) { if phase == .active, !isIn { await join.follow() } }
    .task(id: isIn) {
      guard isIn else { return }
      AccessibilityNotification.Announcement(yuyuText("This phone is approved")).post()
      if (try? await Task.sleep(for: .seconds(0.5))) != nil { go(nil) }
    }
  }

  @ViewBuilder private func page(of team: TeamDetail, isIn: Bool) -> some View {
    let step = team.joining?.step
    let request = team.joining?.request
    let isAnswered =
      switch step {
      case .comparing(_, _, let isConfirmed), .reviewing(_, let isConfirmed): isConfirmed
      default: true
      }
    // Without a device of the user's own that can let this phone in, and nobody else at it.
    let isStuck =
      join.hasNoDevices
      || [.lostDevices, .recoveryCode].contains(team.wayIn) && (step == nil || step == .waiting)
    if let waiting = join.waiting {
      TeamOwnRequests(join: join, team: team, waiting: waiting, close: later)
    } else if let obstacle = join.obstacle, obstacle != .unreached, obstacle != .signInNeeded {
      trouble(obstacle, in: team)
    } else if team.reach == .signInNeeded || join.obstacle == .signInNeeded, isAnswered {
      TeamStep(reach: .cut, other: .serverStack, title: app.words(for: .expired).title) {
        TeamSignInButton { join.forget() }
        SteadyButton(title: String(localized: "Not now"), action: later)
      }
    } else if isStuck {
      if team.role == .owner {
        recoveryCode(in: team)
      } else {
        TeamLostDevices(join: join, team: team, later: later)
      }
    } else if case .over(let end) = step {
      TeamJoinEnd(join: join, team: team, end: end, close: later)
    } else {
      switch step {
      case .offered(let checkers):
        if let checker = checkers.count == 1 ? checkers.first : checkers.first(where: { $0.id == join.picked }) {
          TeamCheckerPage(
            join: join, team: team, checker: checker, isBusy: join.isBusy, note: away(team), later: later,
            back: checkers.count > 1 ? { join.picked = nil } : nil)
        } else {
          choice(of: checkers, in: team)
        }
      case .revealing(let checker):
        TeamCheckerPage(
          join: join, team: team, checker: checker, isBusy: true, note: away(team), later: later, back: nil)
      case .comparing(let checker, let digits, let isConfirmed):
        TeamDigitsPage(
          join: join, team: team, checker: checker, digits: digits, isConfirmed: isConfirmed, isIn: isIn,
          note: away(team), later: later)
      case .reviewing(let facts, let isConfirmed):
        TeamReviewPage(
          join: join, team: team, facts: facts, isBusy: isConfirmed || join.isBusy, note: away(team),
          question: $question, later: later)
      default:
        if team.wayIn == .others {
          TeamWaitPage(join: join, team: team, request: request, isIn: isIn, isAway: isAway(team), later: later)
        } else if team.wayIn == .ownPhone, !join.usesDigits, !team.takesDigits, request?.isScannable != false {
          TeamCodePage(join: join, team: team, request: request, isIn: isIn, note: away(team), later: later)
        } else {
          start(in: team, request: request)
        }
      }
    }
  }

  private func later() { go(nil) }

  private func isAway(_ team: TeamDetail) -> Bool { team.reach == .unreached || join.obstacle == .unreached }

  private func away(_ team: TeamDetail) -> String? {
    isAway(team)
      ? yuyuText("Can’t reach \(app.activeInstance.nameInText). This picks up once you’re back.") : nil
  }

  // MARK: - Shorter pages

  /// The first step of comparing digits with a device of the user's own, which begins over there.
  private func start(in team: TeamDetail, request: TeamJoining.Request?) -> some View {
    let isPhone = team.wayIn == .ownPhone
    let isScannable = isPhone && !team.takesDigits && request?.isScannable != false
    return TeamStep(
      reach: .connecting, other: isPhone ? .phone : .computer,
      title: isPhone ? yuyuText("Start the check on your other phone") : yuyuText("Start the check on your computer"),
      text: isPhone
        ? yuyuText("On that phone, open \(team.title), tap Scan at the top, then Use a security code instead.")
        : yuyuText("Open Members & approvals in \(team.title), find this phone and choose Start security check."),
      note: away(team), back: isScannable ? { join.usesDigits = false } : nil
    ) {
      if let request {
        if request.followsDecline {
          TeamStepNote(text: yuyuText("Your last request was declined. Check the digits this time."))
        }
        TeamFacts(facts: [TeamFact(yuyuText("This phone’s fingerprint"), fingerprint: request.fingerprint)])
      }
      TeamWaitLine(text: isPhone ? yuyuText("Waiting for your other phone…") : yuyuText("Waiting for your computer…"))
    } actions: {
      SteadyButton(title: String(localized: "Not now"), action: later)
      SteadyTextButton(title: yuyuText("Don’t have any of them?")) { join.hasNoDevices = true }
    }
  }

  private func choice(of checkers: [TeamChecker], in team: TeamDetail) -> some View {
    TeamStep(reach: .connecting, title: yuyuText("Choose who you’re checking with"), note: away(team)) {
      TeamChoices(items: checkers, pick: { join.picked = $0.id }) { checker in
        TeamAvatar(account: checker.account, name: team.name(of: checker.account), device: checker.kind)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: team.approverName(checker.account, startsLine: true))
            .font(Typography.body)
            .fontWeight(.medium)
            .foregroundStyle(Palette.ink)
          Text(verbatim: "\(checker.kind.name) · \(checker.fingerprint.fingerprintStart)")
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
        }
      }
    } actions: {
      SteadyButton(title: String(localized: "Not now"), action: later)
    }
  }

  private func recoveryCode(in team: TeamDetail) -> some View {
    let words = team.recoveryWords
    return TeamStep(reach: .asking, other: .computer, title: words.title, text: words.text) {
      if !app.activeInstance.isOfficial {
        PairingNote(
          text: Text(
            "If only members can decrypt this team, nobody can recover it. If your company can, ask your IT.",
            tableName: "Yuyu"))
      }
    } actions: {
      SteadyButton(title: String(localized: "Got it"), kind: .primary, action: later)
    }
  }

  private func trouble(_ obstacle: TeamObstacle, in team: TeamDetail) -> some View {
    let trouble =
      obstacle == .tooManyWaiting
      ? TeamTrouble(
        title: yuyuText("5 of your devices are already waiting"),
        text: yuyuText("Withdraw the ones you don’t need, then request again."))
      : obstacle.trouble(in: team.title, hosted: app.activeInstance.isOfficial)
    return TeamStep(reach: .cut, title: trouble.title, text: trouble.text, note: nil) {
      switch obstacle {
      case .tooManyWaiting:
        SteadyButton(title: yuyuText("View requests"), kind: .primary) { Task { await join.loadWaiting() } }
          .disabled(join.isBusy)
      case .signInAgain: TeamSignInButton { join.forget() }
      case .tooManyDevices, .paused, .restoring, .gone:
        SteadyButton(title: String(localized: "Got it"), kind: .primary, action: later)
      default: SteadyButton(title: yuyuText("Try again"), kind: .primary) { join.forget() }
      }
      if ![.tooManyDevices, .paused, .restoring, .gone].contains(obstacle) {
        SteadyButton(title: String(localized: "Not now"), action: later)
      }
    }
  }
}

// MARK: - Waiting to be let in

/// The code for the user's other phone.
private struct TeamCodePage: View {
  let join: TeamJoin
  let team: TeamDetail
  let request: TeamJoining.Request?
  let isIn: Bool
  let note: String?
  let later: () -> Void
  @State private var code: String?

  var body: some View {
    TeamStep(
      reach: isIn ? .joined : .connecting, title: yuyuText("Scan this with your other phone"),
      text: yuyuText("On that phone, open \(team.title) and tap Scan at the top."),
      note: note ?? yuyuText("Good for 48 hours. You can leave this page.")
    ) {
      TeamCode(code: code)
      if let request {
        VStack(spacing: 6) {
          Text("This phone’s fingerprint", tableName: "Yuyu").font(Typography.facts).foregroundStyle(Palette.ink3)
          TeamFingerprint(text: request.fingerprint, alignment: .center)
        }
        .padding(.top, 18)
      }
    } actions: {
      SteadyButton(title: yuyuText("Use a security code instead")) { join.usesDigits = true }
      SteadyTextButton(title: String(localized: "Not now"), action: later)
    }
    .task(id: request) { code = await join.code() }
  }
}

/// Waiting for the owner or an admin.
private struct TeamWaitPage: View {
  let join: TeamJoin
  let team: TeamDetail
  let request: TeamJoining.Request?
  let isIn: Bool
  let isAway: Bool
  let later: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let name = team.approverName(team.approver)
    let isByInvite = request?.isByInvite == true
    TimelineView(.periodic(from: .now, by: 30)) { context in
      TeamStep(
        reach: isIn ? .joined : .connecting, title: yuyuText("Waiting for \(name) to approve this phone"),
        text: isByInvite
          ? yuyuText(
            "\(team.approverName(team.approver, startsLine: true)) only needs to tap once. There’s no code to check. You can leave, and this page updates when it’s done."
          )
          : yuyuText(
            "You’ll check 3 groups of digits together, on a call or in person. Agree on a time first."),
        note: isAway
          ? yuyuText(
            "Can’t reach \(app.activeInstance.nameInText). Your request is still there and picks up once you’re back.")
          : request?.expiresAt?.timeLeft(from: context.date)
      ) {
        if request?.followsDecline == true {
          TeamStepNote(text: yuyuText("Your last request was declined. Check the digits this time."))
        }
        TeamFacts(facts: facts(isByInvite: isByInvite))
      } actions: {
        if let request {
          TeamRemindButton(
            name: name,
            message: yuyuText(
              "I’ve asked to join \(team.title). Please approve my phone in Yuyu Code, under Members & approvals.")
          ) {
            app.teams.reminders[request.id] = .now
          }
          if let at = app.teams.reminders[request.id] {
            TeamStepNote(
              text: yuyuText("Reminded \(PickUpList.ago(at.timeIntervalSince1970 * 1000, now: context.date))"))
          }
        }
        SteadyButton(title: String(localized: "Not now"), action: later)
      }
    }
  }

  private func facts(isByInvite: Bool) -> [TeamFact] {
    var facts = [
      TeamFact(yuyuText("Team"), team.title), TeamFact(yuyuText("Server"), app.activeInstance.displayTitle),
    ]
    if isByInvite {
      facts.append(TeamFact(yuyuText("Joined with"), yuyuText("Invite link in the app")))
    } else if team.joining?.inviter != nil, request?.followsDecline != true {
      facts.append(TeamFact(yuyuText("Joined with"), yuyuText("Web link")))
    }
    return facts
  }
}

// MARK: - Comparing digits

/// Somebody is ready to compare digits, which show only to the one the user goes on with.
private struct TeamCheckerPage: View {
  let join: TeamJoin
  let team: TeamDetail
  let checker: TeamChecker
  let isBusy: Bool
  let note: String?
  let later: () -> Void
  let back: (() -> Void)?

  var body: some View {
    TeamCountdown(until: checker.expiresAt) { now in
      TeamStep(
        reach: .connecting, other: checker.kind.icon, title: team.title(of: checker), text: text,
        note: note ?? checker.expiresAt.timeLeft(from: now), back: back
      ) {
        TeamFacts(facts: facts)
      } actions: {
        SteadyButton(title: yuyuText("Show 3-group security code"), kind: .primary) {
          Task {
            await join.perform { (sync) async throws(TeamObstacle) in
              try await sync.reveal(to: checker.id, in: team.id)
            }
          }
        }
        .disabled(isBusy)
        SteadyButton(title: String(localized: "Not now"), action: later)
      }
    }
  }

  private var text: String {
    checker.isMine
      ? yuyuText(
        "Make sure it’s the one in front of you. Once the code shows, you can’t switch to another device.")
      : yuyuText(
        "Call or meet first and make sure it’s \(team.approverName(checker.account)). Once the code shows, you can’t switch to someone else."
      )
  }

  private var facts: [TeamFact] {
    let device = TeamFact(checker.isMine ? String(localized: "Kind") : yuyuText("Their device"), checker.kind.name)
    let fingerprint = TeamFact(yuyuText("Device fingerprint"), fingerprint: checker.fingerprint)
    guard !checker.isMine else {
      return [TeamFact(yuyuText("Team"), team.title), fingerprint]
    }
    let name = team.approverName(checker.account, startsLine: true)
    let role = team.person(checker.account)?.role.badge
    let person =
      team.name(of: checker.account) == nil ? name : role.map { yuyuText("team.person.role \(name) \($0)") } ?? name
    return [TeamFact(yuyuText("Team"), team.title), TeamFact(yuyuText("Checking with"), person), device, fingerprint]
  }
}

/// The digits, with the two answers that show from the start and stay.
private struct TeamDigitsPage: View {
  let join: TeamJoin
  let team: TeamDetail
  let checker: TeamChecker
  let digits: TeamDigits
  let isConfirmed: Bool
  let isIn: Bool
  let note: String?
  let later: () -> Void

  var body: some View {
    TeamCountdown(until: checker.expiresAt) { now in
      TeamStep(
        reach: isIn ? .joined : .connecting, other: checker.kind.icon, title: words.title, text: words.text, note: note,
        back: later
      ) {
        TeamDigitsCard(digits: digits)
        TeamWaitLine(text: line(now: now))
      } actions: {
        SteadyButton(title: isConfirmed ? words.confirmed : yuyuText("team.digits.match"), kind: .primary) {
          answer(true)
        }
        .disabled(isConfirmed)
        SteadyButton(title: yuyuText("team.digits.differ")) { answer(false) }
      }
    }
  }

  private func answer(_ isSame: Bool) {
    guard let request = team.joining?.request?.id else { return }
    Task {
      await join.perform { (sync) async throws(TeamObstacle) in try await sync.answer(isSame, to: request, in: team.id)
      }
    }
  }

  private var name: String { team.approverName(checker.account) }

  /// It never says what the other side has done, which is not for the server to tell.
  private func line(now: Date) -> String {
    let left = checker.expiresAt.minutesLeft(from: now)
    let isLate = now > checker.expiresAt
    switch (checker.isMine, checker.kind) {
    case (true, .computer):
      if isConfirmed { return isLate ? words.confirmed : yuyuText("team.digits.computer.confirmed \(left)") }
      return isLate
        ? yuyuText("It’s been a while. Check that your computer says it’s approved before you tap.")
        : yuyuText("Waiting for your computer… \(left)")
    case (true, .phone):
      if isConfirmed { return isLate ? words.confirmed : yuyuText("team.digits.phone.confirmed \(left)") }
      return isLate
        ? yuyuText("It’s been a while. Check that your other phone says it’s approved before you tap.")
        : yuyuText("Waiting for your other phone… \(left)")
    case (false, _):
      if isConfirmed {
        return isLate ? words.confirmed : yuyuText("This page moves on once \(name) approves. \(left).")
      }
      return isLate
        ? yuyuText("It’s been a while. Check with \(name) before you tap.") : yuyuText("Waiting for \(name)… \(left)")
    }
  }

  private var words: (title: String, text: String, confirmed: String) {
    switch (checker.isMine, checker.kind) {
    case (true, .computer):
      (
        yuyuText("Enter these 3 groups on your computer"),
        yuyuText("Enter them in order. When your computer says it’s approved, come back and tap “They match”."),
        yuyuText("Waiting for your computer to approve…")
      )
    case (true, .phone):
      (
        yuyuText("Enter these 3 groups on your other phone"),
        yuyuText("Enter them in order. When that phone says it’s approved, come back and tap “They match”."),
        yuyuText("Waiting for your other phone to approve…")
      )
    case (false, _):
      (
        yuyuText("Read these 3 groups to \(name)"),
        yuyuText(
          "Read them on a call or in person. Don’t send a screenshot. Once \(name) says they all match, tap “They match”."
        ),
        yuyuText("Waiting for \(name) to approve…")
      )
    }
  }
}

// MARK: - One more look

/// What the team is by its record, for somebody who could not check that before.
private struct TeamReviewPage: View {
  let join: TeamJoin
  let team: TeamDetail
  let facts: YuyuKit.TeamFacts
  let isBusy: Bool
  let note: String?
  @Binding var question: TeamQuestion?
  let later: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    TeamStep(
      reach: .joined, other: .users, title: yuyuText("Confirm this team"), text: facts.why, note: note, back: later
    ) {
      TeamFacts(facts: rows)
    } actions: {
      SteadyButton(title: yuyuText("Confirm and keep access"), kind: .primary) { answer(true) }.disabled(isBusy)
      SteadyButton(title: yuyuText("Not my team")) {
        question = TeamQuestion(
          title: yuyuText("Leave \(team.title)?"),
          text: yuyuText(
            "This phone’s team keys are cleared. Your own computers and sessions aren’t affected."),
          action: yuyuText("Leave and clear")
        ) { answer(false) }
      }
      .disabled(isBusy)
    }
  }

  private var rows: [TeamFact] {
    var rows = [
      TeamFact(yuyuText("Team"), team.title), TeamFact(yuyuText("Server"), app.activeInstance.displayTitle),
      TeamFact(yuyuText("Owner"), team.listedName(of: facts.owner, hosted: app.activeInstance.isOfficial)),
      TeamFact(yuyuText("Approved by"), team.listedName(of: facts.approver, hosted: app.activeInstance.isOfficial)),
    ]
    guard !app.activeInstance.isOfficial else { return rows }
    rows.append(TeamFact(yuyuText("Who can decrypt"), facts.recovery.words))
    if facts.recovery.isByCompany, let fingerprint = facts.recovery.fingerprint {
      rows.append(
        TeamFact(
          yuyuText("Company recovery key fingerprint"), fingerprint: fingerprint,
          note: yuyuText("It should match the one your IT published.")))
    }
    return rows
  }

  private func answer(_ isRight: Bool) {
    guard let request = team.joining?.request?.id else { return }
    Task {
      await join.perform { (sync) async throws(TeamObstacle) in
        try await sync.confirm(isRight, request: request, in: team.id)
      }
      if !isRight, join.obstacle == nil { later() }
    }
  }
}

extension YuyuKit.TeamFacts {
  /// Why there is one more look.
  var why: String {
    wasPreviewed
      ? yuyuText(
        "You joined with a web link, so these couldn’t be checked at first. Now they have been. Take a look.")
      : yuyuText("These couldn’t be checked before the approval. Now they have been. Take a look.")
  }
}

extension TeamRecovery {
  fileprivate var words: String {
    isByCompany
      ? yuyuText("Your company can recover it. Two people must approve.") : yuyuText("Only members’ devices")
  }
}

// MARK: - When it did not work out

private struct TeamJoinEnd: View {
  let join: TeamJoin
  let team: TeamDetail
  let end: TeamJoining.End
  let close: () -> Void
  @Environment(AppModel.self) private var app

  var body: some View {
    let words = team.words(on: end, hosted: app.activeInstance.isOfficial)
    TeamStep(reach: end == .expired || end == .timedOut ? .late : .cut, title: words.title, text: words.text) {
      if !app.activeInstance.isOfficial, case .changed(let before, let now) = end {
        TeamFacts(facts: [
          TeamFact(yuyuText("Who can decrypt, before you joined"), before.words),
          TeamFact(yuyuText("Who can decrypt, now"), now.words),
        ])
      }
    } actions: {
      switch end {
      case .changed: SteadyButton(title: String(localized: "Got it"), kind: .primary, action: close)
      case .inviteGone:
        if app.canLeaveTeam {
          backToComputers(kind: .primary)
        } else {
          SteadyButton(title: String(localized: "Got it"), action: close)
        }
      default:
        SteadyButton(title: yuyuText("Request again"), kind: .primary) { join.askAgain() }.disabled(join.isBusy)
        if case .declined(let by) = end, by != me, app.canLeaveTeam {
          backToComputers(kind: .secondary)
        } else {
          SteadyButton(title: String(localized: "Not now"), action: close)
        }
      }
    }
  }

  private var me: String? { team.people.first(where: \.isMe)?.id }

  private func backToComputers(kind: YuyuButtonStyle.Kind) -> some View {
    SteadyButton(title: yuyuText("Back to my computer"), kind: kind) {
      close()
      app.leaveTeam()
    }
  }
}

extension TeamJoining.End {
  /// Whether another request can turn out better.
  var isWorthAnother: Bool {
    switch self {
    case .inviteGone, .changed: false
    default: true
    }
  }
}

extension TeamDetail {
  /// How a request ended, for its page and for the card on the team's home.
  func words(on end: TeamJoining.End, hosted: Bool) -> TeamTrouble {
    switch end {
    case .expired:
      TeamTrouble(
        title: yuyuText("This request expired"),
        text: yuyuText(
          "Nobody approved it within 48 hours. You don’t need to join again. Just request once more."))
    case .timedOut:
      TeamTrouble(
        title: yuyuText("This check timed out"),
        text: yuyuText("The code works for 10 minutes. Agree on a time, then request again."))
    case .declined(let by):
      if let by, person(by)?.isMe == true {
        TeamTrouble(title: yuyuText("You declined this phone on another device"))
      } else {
        TeamTrouble(
          title: yuyuText("\(approverName(by, startsLine: true)) didn’t approve this phone"),
          text: yuyuText("Check with them first. You can request again if you need to."))
      }
    case .inviteGone:
      TeamTrouble(
        title: yuyuText("This invite is no longer valid"),
        text: yuyuText("It expired or was withdrawn. Ask whoever invited you for a new one."))
    case .mismatch:
      TeamTrouble(
        title: yuyuText("Stopped. This phone didn’t join."),
        text: hosted
          ? HostedTeamWords.joinMismatch
          : yuyuText(
            "These numbers no longer work, and this phone got nothing. Request again and check once more. If they still don’t match, tell your company’s IT."
          ))
    case .unproven:
      TeamTrouble(
        title: yuyuText("Couldn’t confirm which device approved this phone"),
        text: hosted
          ? HostedTeamWords.unproven
          : yuyuText(
            "So the approval wasn’t accepted, and the keys of this request were deleted from this phone. Request again and check a security code. If it happens again, contact your company’s IT."
          ))
    case .changed:
      TeamTrouble(
        title: yuyuText("Team details changed since you joined"),
        text: hosted
          ? HostedTeamWords.changed
          : yuyuText(
            "We stopped and cleared this phone’s team keys. Don’t use this invite again. Tell whoever invited you and your company’s IT."
          ))
    }
  }

  /// The step at which one of these devices is ready.
  func title(of checker: TeamChecker) -> String {
    guard checker.isMine else {
      return yuyuText("\(approverName(checker.account, startsLine: true)) is ready to check")
    }
    return checker.kind == .computer ? yuyuText("Check with your computer") : yuyuText("Check with your other phone")
  }

  /// What is left for an owner without any of their devices.
  var recoveryWords: TeamTrouble {
    TeamTrouble(
      title: yuyuText("Use your team recovery code"),
      text: yuyuText(
        "Install Yuyu Code on a computer, open Devices & security in \(title) and choose Recover team with recovery code. Then approve this phone from that computer."
      ))
  }

  /// Who is asked to let this phone in: whoever sent the invite, where that is up to them, or else the owner.
  var approver: String? {
    if let inviter = joining?.inviter, person(inviter)?.role.approvesOthers != false { return inviter }
    return people.first { $0.role == .owner }?.id
  }

  /// What to call somebody who lets others in. Without a name that is what they are in the team.
  func approverName(_ account: String?, startsLine: Bool = false) -> String {
    if let account, let name = name(of: account) { return name }
    if let account, person(account)?.role == .admin {
      return startsLine ? yuyuText("team.start.admin") : yuyuText("an admin")
    }
    return startsLine ? yuyuText("team.start.owner") : yuyuText("the team owner")
  }
}

// MARK: - Without the old devices

/// The user's devices in the team, to take all of them out and begin anew.
private struct TeamLostDevices: View {
  let join: TeamJoin
  let team: TeamDetail
  let later: () -> Void
  @Environment(AppModel.self) private var app
  @State private var removal = TeamRemoval()

  var body: some View {
    let devices = team.devices.filter { !$0.isThis && $0.standing != .leaving }
    TeamStep(
      reach: .cut, other: devices.first?.kind.icon ?? .computer, title: yuyuText("Don’t have your old devices?"),
      text: yuyuText("Revoke them first, then check a security code with the owner or an admin."),
      note: removal.note(server: app.activeInstance.nameInText, hosted: app.activeInstance.isOfficial),
      isAsking: removal.isAsking
    ) {
      TeamFacts(facts: devices.map { TeamFact($0.model ?? $0.kind.name, $0.approved, icon: $0.kind.icon) })
    } actions: {
      if removal.obstacle == .signInAgain {
        TeamSignInButton { removal.forget() }
      } else {
        SteadyButton(title: yuyuText("Revoke these \(devices.count) and request again"), kind: .danger) {
          Task {
            guard await removal.revoke(Set(devices.map(\.id)), in: team.id, teams: app.teams) else { return }
            join.askAgain()
          }
        }
        .disabled(removal.isBusy || devices.isEmpty)
      }
      SteadyButton(title: yuyuText("Keep looking")) {
        if join.hasNoDevices { join.hasNoDevices = false } else { later() }
      }
    }
  }
}

/// The user's devices that wait, to take back the ones that are not needed.
private struct TeamOwnRequests: View {
  let join: TeamJoin
  let team: TeamDetail
  let waiting: [TeamWaitingDevice]
  let close: () -> Void

  var body: some View {
    TeamStep(
      reach: .asking, title: yuyuText("Your devices that are waiting"),
      text: yuyuText("Withdraw the ones you don’t need, then request again.")
    ) {
      VStack(spacing: 0) {
        ForEach(Array(waiting.enumerated()), id: \.element.id) { index, device in
          if index > 0 { Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 16) }
          TeamLine {
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: device.model ?? device.kind.name).font(Typography.body).foregroundStyle(Palette.ink)
              Text(verbatim: team.note(on: device, now: .now)).font(Typography.facts).foregroundStyle(Palette.ink3)
            }
          } trail: {
            Button {
              Task { await join.withdraw(device) }
            } label: {
              Text("Withdraw request", tableName: "Yuyu")
            }
            .buttonStyle(.secondary(.small))
            .disabled(join.isBusy)
          }
          .padding(16)
        }
      }
      .background(PairingBlock.color, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    } actions: {
      SteadyButton(title: yuyuText("Approve this phone"), kind: .primary) { join.askAgain() }
        .disabled(join.isBusy)
      SteadyButton(title: String(localized: "Not now"), action: close)
    }
  }
}
