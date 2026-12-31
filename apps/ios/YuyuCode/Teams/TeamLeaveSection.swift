import SwiftUI
import YuyuKit

/// Membership changes affect every device. Only the computer that holds a worktree can manage its files.
struct TeamLeaveSection: View {
  let team: TeamDetail
  var project: TeamProject?
  @Environment(AppModel.self) private var app

  var body: some View {
    if let sync = app.teams.leaveSync {
      LeaveRow(team: team, project: project, sync: sync)
        .id(ObjectIdentifier(sync))
        .id(team.id)
    }
  }
}

private struct LeaveRow: View {
  let team: TeamDetail
  let project: TeamProject?
  let sync: TeamSync
  @Environment(AppModel.self) private var app
  @State private var question: TeamQuestion?
  @State private var pending: TeamLeaveReview?
  @State private var checking: Task<Void, Never>?
  @State private var leaving = false
  @State private var failure: TeamLeaveError?

  private var action: String { project == nil ? yuyuText("Leave team") : yuyuText("Leave project") }

  var body: some View {
    Section {
      DestructiveRow(title: Text(verbatim: action)) { ask() }
        .disabled(checking != nil || leaving || team.holdup(hosted: app.activeInstance.isOfficial) != nil || project?.pause != nil)
        .teamQuestion($question)
        .onChange(of: question == nil) {
          if question == nil, let pending {
            sync.discardLeave(pending)
            self.pending = nil
          }
        }
        .onChange(of: app.teams.shown?.id) {
          guard project == nil else { return }
          checking?.cancel()
          question = nil
        }
        .onDisappear { checking?.cancel() }
    } footer: {
      FormFootnoteMark {
        if checking != nil {
          TeamStepNote(text: yuyuText("Checking project members…"))
        } else if leaving {
          TeamStepNote(text: yuyuText("Leaving…"))
        } else if let failure {
          VStack(alignment: .leading, spacing: 8) {
            TeamStepNote(text: explanation(failure), ink: Palette.danger)
            if case .owner = failure, project == nil, app.activeInstance.isOfficial,
              let url = URL(string: YuyuBrand.site + "/account/teams/")
            {
              Link(destination: url) { Text(verbatim: yuyuText("Dissolve on the website")) }
            }
          }
        } else if let trouble = team.holdup(hosted: app.activeInstance.isOfficial) {
          TeamStepNote(text: trouble.title)
        }
      }
    }
  }

  private var canAct: Bool {
    sync === app.teams.leaveSync && app.isInFront && !app.lock.locked && app.teams.flow == nil
  }

  private func ask() {
    guard canAct, checking == nil, !leaving else { return }
    failure = nil
    checking = Task {
      defer { checking = nil }
      do throws(TeamLeaveError) {
        let review = try await sync.reviewLeave(team.id, project: project?.id)
        guard !Task.isCancelled, canAct else {
          sync.discardLeave(review)
          return
        }
        if project == nil { pending = review }
        question = TeamQuestion(
          title: project.map { yuyuText("Leave project “\($0.title)”?") } ?? yuyuText("Leave team “\(team.title)”?"),
          text: consequences(review), action: yuyuText("Leave and keep code")
        ) { confirm(review) }
      } catch {
        if !Task.isCancelled, sync === app.teams.leaveSync { failure = error }
      }
    }
  }

  private func confirm(_ review: TeamLeaveReview) {
    guard canAct, !leaving else { return }
    pending = nil
    leaving = true
    Task {
      defer { leaving = false }
      let message: String
      do throws(TeamLeaveError) {
        let result = try await sync.leave(review)
        message =
          result == .cleanupPending
          ? yuyuText("You’ve left. This device will retry local cleanup.")
          : project == nil ? yuyuText("You left the team.") : yuyuText("You left the project.")
      } catch {
        guard sync === app.teams.leaveSync else { return }
        guard error == .unconfirmed else {
          app.teams.retryResourceRead(in: team.id, project: project?.id, from: sync)
          failure = error
          return
        }
        message = explanation(error)
      }
      await app.teams.finishLeaving(team.id, project: project?.id, from: sync, message: message)
    }
  }

  private func consequences(_ review: TeamLeaveReview) -> String {
    let scope =
      project == nil
      ? yuyuText(
        "You’ll leave all its projects. This device will clear the team and project keys and saved content. You’ll need a new invitation to return."
      )
      : yuyuText(
        "You’ll stay in the team and your other projects. This device will clear this project’s keys and saved content. A lead can add you back."
      )
    let work = yuyuText(
      "Your running tasks here will stop. Code on your computers, including undelivered changes, will stay there. Cancel to review or deliver your work on a computer first."
    )
    var lines = [scope, work]
    if project == nil {
      let empty = review.projects.filter(\.willEmpty)
      let others = review.projects.filter { !$0.willEmpty }
      if review.projects.isEmpty {
        lines.append(yuyuText("You’re not in any projects in this team."))
      }
      if !empty.isEmpty {
        lines.append(
          app.activeInstance.isOfficial ? HostedTeamWords.empty : yuyuText(
            "You’re the only member of these projects. After you leave, only a project recovery code or company recovery key can reopen them."
          ))
        lines.append(projectLines(empty))
      }
      if !others.isEmpty {
        lines.append(yuyuText("These projects will still have members. Counts include you."))
        lines.append(projectLines(others))
      }
    }
    return lines.joined(separator: "\n\n")
  }

  private func projectLines(_ projects: [TeamLeaveReview.Project]) -> String {
    projects.map { item in
      let role = item.role == .lead ? yuyuText("Lead") : yuyuText("Member")
      return [item.code, role, yuyuText("\(item.memberCount) people")].joined(separator: " · ")
    }.joined(separator: "\n")
  }

  private func explanation(_ failure: TeamLeaveError) -> String {
    switch failure {
    case .owner:
      team.onlyMemberIsMe
        ? yuyuText("You’re the only member of this team. You can dissolve it under My account › Teams on the website without transferring ownership.")
        : yuyuText("You own this team. Transfer ownership to another member first. To dissolve the team, remove all other members, then go to My account › Teams on the website.")
    case .lastMember:
      yuyuText("You’re the only member. Add someone and make them a lead before leaving this project.")
    case .lastLead(let names):
      ([yuyuText("You’re the only lead. Make another member a lead before leaving.")] + names).joined(separator: "\n")
    case .changed:
      project == nil
        ? yuyuText("Membership changed or the preview expired. Tap Leave team to review the projects again.")
        : yuyuText("Membership changed. Refresh and check who will be affected before leaving.")
    case .scopeUnavailable:
      yuyuText("The server can’t verify which projects you’d leave. You’re still in the team.")
    case .rateLimited:
      yuyuText("Too many requests. Wait before reviewing the projects again.")
    case .paused: TeamObstacle.paused.trouble(in: team.title, hosted: app.activeInstance.isOfficial).title
    case .restoring: TeamObstacle.restoring.trouble(in: team.title, hosted: app.activeInstance.isOfficial).title
    case .signIn:
      yuyuText("Sign in again or use another approved device to leave.")
    case .storage:
      yuyuText("This device couldn’t save the request. Nothing was sent. Try again.")
    case .unsupported:
      yuyuText(
        "This server doesn’t support leaving a team from your phone yet. Leave from your computer, or ask an admin to update the server."
      )
    case .unavailable:
      yuyuText("Couldn’t leave. Check your connection and try again.")
    case .unconfirmed:
      yuyuText("Couldn’t confirm whether you left. Saved content is hidden until membership is verified.")
    }
  }
}
