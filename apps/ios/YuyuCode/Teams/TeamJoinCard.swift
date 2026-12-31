import SwiftUI
import YuyuKit

/// This phone's way into a team, on the team's home: what lets it in, or how far that is.
struct TeamJoinCard: View {
  let team: TeamDetail
  @Environment(AppModel.self) private var app
  @Environment(\.scenePhase) private var phase
  @State private var isBusy = false
  /// Why the request was not taken back.
  @State private var obstacle: TeamObstacle?

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let words = words(now: context.date)
      TeamCard(icon: .phone, title: words.title, text: words.text) { actions }
    }
    // Somebody may be on the phone with the user and start any moment.
    .task(id: phase == .active && isWaiting) {
      guard phase == .active, isWaiting else { return }
      while (try? await Task.sleep(for: .seconds(10))) != nil {
        try? await app.teams.run { [team = team.id] in await $0.checkRequest(in: team) }
      }
    }
  }

  private var step: TeamJoining.Step? { team.joining?.step }
  private var isWaiting: Bool { step != nil && !isOver }
  private var isOver: Bool { if case .over = step { true } else { false } }

  // MARK: - What to do

  @ViewBuilder private var actions: some View {
    switch step {
    case nil:
      if team.wayIn != .recoveryCode {
        WideButton(title: yuyuText("Approve this phone"), kind: .primary) { app.join(team.id) }
          .disabled(team.isRestoring)
      }
    case .over(.inviteGone):
      if app.canLeaveTeam {
        WideButton(title: yuyuText("Back to my computer"), kind: .primary) { app.leaveTeam() }
      }
      WideButton(title: yuyuText("Remove from list")) { app.teams.remove(team.id) }
    case .over(let end):
      // How the team differs is for somebody to look into first.
      WideButton(title: yuyuText("Request again"), kind: end.isWorthAnother ? .primary : .secondary) {
        app.join(team.id, again: true)
      }
      .disabled(team.isRestoring)
    default:
      WideButton(title: String(localized: "Continue"), kind: .primary) { app.join(team.id) }
      if step == .waiting {
        WideButton(title: yuyuText("Withdraw request")) { withdraw() }.disabled(isBusy)
      }
    }
  }

  private func withdraw() {
    (isBusy, obstacle) = (true, nil)
    Task {
      do throws(TeamObstacle) {
        try await app.teams.run { [team = team.id] (sync) async throws(TeamObstacle) in try await sync.withdraw(team) }
      } catch { obstacle = error }
      isBusy = false
    }
  }

  // MARK: - What it says

  private func words(now: Date) -> TeamTrouble {
    switch step {
    case nil: first
    case .waiting:
      TeamTrouble(
        title: [yuyuText("Waiting for approval"), team.joining?.request?.expiresAt?.timeLeft(from: now)]
          .compactMap(\.self).joined(separator: " · "), text: holdup)
    case .offered(let checkers):
      TeamTrouble(
        title: checkers.count == 1 ? team.title(of: checkers[0]) : yuyuText("Choose who you’re checking with"))
    case .revealing(let checker): TeamTrouble(title: team.title(of: checker))
    case .comparing(let checker, _, let isConfirmed):
      if !isConfirmed {
        TeamTrouble(title: yuyuText("Did the numbers match?"))
      } else if now < checker.expiresAt {
        TeamTrouble(
          title: yuyuText("Waiting for \(name(of: checker)) · \(checker.expiresAt.minutesLeft(from: now))"))
      } else {
        TeamTrouble(title: yuyuText("Waiting for \(name(of: checker)) to approve…"))
      }
    case .reviewing(let facts, _): TeamTrouble(title: yuyuText("Confirm this team"), text: facts.why)
    case .over(let end): team.words(on: end, hosted: app.activeInstance.isOfficial)
    }
  }

  private var holdup: String? {
    if team.reach == .unreached {
      return yuyuText(
        "Can’t reach \(app.activeInstance.nameInText). Your request is still there and picks up once you’re back.")
    }
    return obstacle?.note(
      server: app.activeInstance.nameInText, whileUpdating: "", hosted: app.activeInstance.isOfficial)
  }

  private func name(of checker: TeamChecker) -> String {
    guard checker.isMine else { return team.approverName(checker.account) }
    return checker.kind == .computer ? yuyuText("your computer") : yuyuText("your other phone")
  }

  /// Before anybody was asked.
  private var first: TeamTrouble {
    if team.wayIn == .recoveryCode { return team.recoveryWords }
    let hasDevices = team.wayIn == .ownPhone || team.wayIn == .ownComputer
    let text =
      switch team.wayIn {
      case .ownPhone where team.wasApproved, .ownComputer where team.wasApproved:
        yuyuText(
          "Team keys don’t move with a backup. Scan it with your old phone, or check 3 groups of digits on a computer.")
      case .ownPhone: yuyuText("Scan it with a phone you’ve already approved.")
      case .ownComputer: yuyuText("Check 3 groups of digits on a computer you’ve already approved.")
      case .others, .lostDevices, .recoveryCode:
        yuyuText("Check 3 groups of digits with the owner or an admin.")
      }
    return TeamTrouble(
      title: team.wasApproved && hasDevices
        ? yuyuText("New phone? Approve it once more") : yuyuText("Approve this phone to see your projects"),
      text: text)
  }
}
