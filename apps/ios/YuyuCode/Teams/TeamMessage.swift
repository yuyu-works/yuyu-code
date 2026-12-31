import SwiftUI
import UIKit
import YuyuKit

/// The server needs a newer client. Saved pages stay readable, while a blocked operation can be closed.
struct TeamAppUpdate: View {
  var close: (() -> Void)?
  var team: TeamDetail?
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @State private var updatesElsewhere = false

  nonisolated static var title: String {
    yuyuText("This team uses a newer feature. Update Yuyu Code to open it again.")
  }

  private var result: TeamTrouble? {
    guard let team, case .over(let end) = team.joining?.step else { return nil }
    return team.words(on: end, hosted: app.activeInstance.isOfficial)
  }

  var body: some View {
    let note = app.words(for: .updateRequired(minimum: nil), updatesElsewhere: updatesElsewhere).note
    if let close {
      let text = result.map { [$0.title, $0.text].compactMap { $0 }.joined(separator: "\n") }
      TeamStep(reach: .cut, other: .users, title: Self.title, text: text, note: note) {
        update
        SteadyButton(title: String(localized: "Not now"), action: close)
      }
    } else {
      if let result { TeamCard(icon: .phone, title: result.title, text: result.text) }
      TeamCard(icon: .refresh, title: Self.title, text: note) { update }
    }
  }

  @ViewBuilder private var update: some View {
    if !app.companyManagesDevice {
      SteadyButton(title: CompanyAction.checkForUpdates.title, kind: .primary) {
        openURL(.updates) { opened in updatesElsewhere = !opened }
      }
    }
  }
}

// What a team says of itself: that this phone is out of it, that its record does not match, that it is paused or
// restored, and what everybody in it should know of.

/// The whole page once this phone is out of a team. Nothing of the team is left here by then.
struct TeamEnded: View {
  let team: TeamDetail
  let ending: TeamEnding
  @Environment(AppModel.self) private var app

  var body: some View {
    let canLeave = app.canLeaveTeam
    StartPage(floating: true) {
      StartCenterHead(title: Text(verbatim: title), detail: Text(verbatim: text)) {
        Image(icon: .lock)
          .font(.system(size: 26))
          .foregroundStyle(Palette.ink2)
          .frame(width: 60, height: 60)
          .background(Palette.subtle, in: Circle())
      }
    } actions: {
      if team.requiresUpdate {
        TeamAppUpdate()
      } else if ending.why == .revoked {
        WideButton(title: yuyuText("Approve this phone again"), kind: .primary) { app.teams.startOver(team.id) }
      }
      if canLeave {
        WideButton(title: yuyuText("Back to my computer"), kind: ending.why == .revoked ? .secondary : .primary) {
          app.leaveTeam()
        }
      }
      if ending.why == .removed {
        WideButton(title: yuyuText("Remove from list")) { app.teams.remove(team.id) }
      }
    }
  }

  private var title: String {
    switch ending.why {
    case .removed: yuyuText("You were removed from \(team.title)")
    case .suspended: yuyuText("Your access to \(team.title) is suspended")
    case .revoked: yuyuText("This phone was revoked")
    }
  }

  private var text: String {
    switch ending.why {
    case .removed:
      yuyuText(
        "This phone’s team keys and saved content were cleared. Your own computers, sessions and skills weren’t touched."
      )
    case .suspended:
      yuyuText(
        "This phone’s team keys were cleared. Ask the owner or an admin. Once you’re back, approve this phone again.")
    case .revoked: yuyuText("Its team keys were cleared. To use it again, approve it once more.")
    }
  }
}

/// The whole page before anything else when the server gives another record than this phone has checked before.
struct TeamStopped: View {
  let team: TeamDetail
  let pause: TeamPause
  @Environment(AppModel.self) private var app

  var body: some View {
    StartPage(floating: true) {
      StartCenterHead(
        title: Text("The team record doesn’t match, so we stopped", tableName: "Yuyu"),
        detail: app.activeInstance.isOfficial ? Text(verbatim: HostedTeamWords.stopped) : Text(
          "The server’s record differs from what this phone checked before. It may have been restored from a backup, or someone may have changed it. Contact your company’s IT.",
          tableName: "Yuyu")
      ) {
        Tile(icon: .alert, tone: .bad, size: .large)
      }
    } actions: {
      if team.requiresUpdate { TeamAppUpdate() }
      CopyDetailsButton(details: team.details(of: pause), kind: .primary)
      WideButton(title: yuyuText("View saved content")) { app.teams.pass(pause) }
    }
  }
}

/// Copies what IT needs to look into a pause, and says so on the button.
struct CopyDetailsButton: View {
  let details: String
  var kind = YuyuButtonStyle.Kind.secondary
  @State private var copied = false

  var body: some View {
    WideButton(title: copied ? yuyuText("Copied") : yuyuText("Copy details"), kind: kind) {
      UIPasteboard.general.string = details
      copied = true
      Task {
        try? await Task.sleep(for: .seconds(2))
        copied = false
      }
    }
  }
}

/// That a team, or one project of it, can only be read for now, with the way out of it.
struct TeamPauseCard: View {
  let team: TeamDetail
  let pause: TeamPause
  /// Nil when the whole team is paused.
  var project: TeamProject?
  @Environment(AppModel.self) private var app
  @State private var isChecking = false
  @State private var stillPaused = false

  var body: some View {
    if project == nil, pause.isDamagedKey {
      let words = TeamTrouble.damagedKey
      TeamCard(icon: .key, tone: .bad, title: words.title, text: words.text) {
        NewKeyButton(team: team, projects: [nil])
      }
    } else {
      TeamCard(icon: .alert, tone: .bad, title: title, text: text) {
        if stillPaused { CopyDetailsButton(details: team.details(of: pause)) }
        WideButton(title: action, icon: .refresh) { check() }.disabled(isChecking || team.requiresUpdate)
      }
    }
  }

  private var title: String {
    if stillPaused { return yuyuText("It still doesn’t match") }
    return project == nil
      ? yuyuText("Team actions are paused for safety") : yuyuText("This project is paused for safety")
  }

  private var text: String {
    if stillPaused {
      return app.activeInstance.isOfficial ? HostedTeamWords.paused : yuyuText("Don’t approve devices on this phone for now. Send the details to your company’s IT.")
    }
    return project == nil
      ? yuyuText("The team record didn’t pass this phone’s safety check. You can still read what’s saved.")
      : yuyuText("The project record didn’t pass this phone’s safety check. You can still read what’s saved.")
  }

  private var action: String {
    if isChecking { return yuyuText("Checking again…") }
    return stillPaused ? yuyuText("Try again") : yuyuText("Resync now")
  }

  private func check() {
    isChecking = true
    Task {
      switch await app.teams.check(again: team.id) {
      case .passed: stillPaused = false
      case .stillPaused: stillPaused = true
      // It says nothing of the record.
      case .unreached, .updateRequired: break
      }
      isChecking = false
    }
  }
}

extension TeamNotice {
  func title(in team: TeamDetail, hosted: Bool) -> String {
    switch what {
    case .replacedDevices(let account):
      yuyuText("All devices were replaced for \(team.listedName(of: account, hosted: hosted))")
    case .recoveredOwner: hosted ? yuyuText("Team ownership changed") : yuyuText("Ownership was transferred using company recovery")
    }
  }

  func text(in team: TeamDetail, hosted: Bool) -> String {
    switch what {
    case .replacedDevices:
      yuyuText("Before you share anything important, call or meet to make sure it’s them.")
    case .recoveredOwner(let from, let to):
      hosted
        ? yuyuText("The owner changed from \(team.listedName(of: from, hosted: hosted)) to \(team.listedName(of: to, hosted: hosted)).") + " " + HostedTeamWords.ownerHelp
        : yuyuText(
        "The owner changed from \(team.listedName(of: from, hosted: hosted)) to \(team.listedName(of: to, hosted: hosted)). If this is news to you, ask your company’s IT."
      )
    }
  }

  var icon: ImageResource {
    switch what {
    case .replacedDevices: .phone
    case .recoveredOwner: .key
    }
  }
}
