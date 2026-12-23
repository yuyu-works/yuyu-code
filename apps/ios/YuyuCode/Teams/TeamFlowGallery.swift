#if DEBUG
  import Foundation
  import YuyuKit

  // The pages that cover the screen while a device comes to a team, by what follows `teams-` in their names. `own-`
  // is this phone, let in by another device of the user's, and `new-` the phone of somebody new. `let-own-` and
  // `let-new-` are the other side of these, `code-` is what a code turned out to be, and `invite-` an invite.
  extension YouGallery {
    /// Makes the team as it has to be for one of these pages. Nil for a name that is not here.
    static func stageFlow(_ name: String, in team: inout TeamDetail, _ sample: SampleTeams, _ app: AppModel)
      -> TeamFlow?
    {
      if name.hasPrefix("own-") || name.hasPrefix("new-") {
        return joining(String(name.dropFirst(4)), isNew: name.hasPrefix("new-"), &team, sample, app)
      }
      if name.hasPrefix("let-own-") || name.hasPrefix("let-new-") {
        return approval(String(name.dropFirst(8)), isNew: name.hasPrefix("let-new-"), &team, sample, app)
      }
      if name.hasPrefix("code-") { return code(String(name.dropFirst(5)), &team, sample, app) }
      return name.hasPrefix("invite-") ? invite(String(name.dropFirst(7)), team, sample, app) : nil
    }

    // MARK: This phone

    private static func joining(
      _ name: String, isNew: Bool, _ team: inout TeamDetail, _ sample: SampleTeams, _ app: AppModel
    ) -> TeamFlow? {
      let join = TeamJoin(team.id, again: false, teams: app.teams)
      let checker = sample.checker(sample.lin, .computer)
      let late = sample.checker(sample.lin, .computer, minutes: -4)
      let recovery = TeamRecovery(isByCompany: true, fingerprint: "40185 77302 61946 20853 39417 86520")
      var isByInvite = false
      let step: TeamJoining.Step
      switch name {
      case "code", "wait": step = .waiting
      case "start", "start-computer":
        join.usesDigits = true
        step = .waiting
      case "wait-app": (step, isByInvite) = (.waiting, true)
      case "offer": step = .offered([checker])
      case "choose": step = .offered([checker, sample.checker(isNew ? sample.chen : sample.lin, .phone)])
      case "digits": step = .comparing(checker, sample.digits, isConfirmed: false)
      case "digits-same": step = .comparing(checker, sample.digits, isConfirmed: true)
      case "digits-late": step = .comparing(late, sample.digits, isConfirmed: false)
      case "review", "review-company":
        step = .reviewing(
          YuyuKit.TeamFacts(
            owner: sample.lin, approver: sample.lin,
            recovery: name == "review" ? TeamRecovery(isByCompany: false) : recovery, wasPreviewed: true),
          isConfirmed: false)
      case "differs": step = .over(.mismatch)
      case "late": step = .over(.timedOut)
      case "expired": step = .over(.expired)
      case "declined": step = .over(.declined(by: sample.lin))
      case "unproven": step = .over(.unproven)
      case "gone": step = .over(.inviteGone)
      case "changed": step = .over(.changed(from: TeamRecovery(isByCompany: false), to: recovery))
      case "lost":
        (join.hasNoDevices, team.role) = (true, .admin)
        step = .waiting
      case "recovery":
        join.hasNoDevices = true
        step = .waiting
      default: return nil
      }
      let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
      join.sampleCode =
        "yuyu-team-enroll:\(String((0..<240).map { letters[($0 * $0 + 11) % 64] })).c2FtcGxlIGNvZGUgb25seQ"
      team = sample.unapproved(
        team, hasDevices: !isNew, joining: sample.joining(step, isByInvite: isByInvite))
      if name == "start-computer" { team.devices.removeAll { $0.kind == .phone } }
      return .join(join)
    }

    // MARK: Letting one in

    private static func approval(
      _ name: String, isNew: Bool, _ team: inout TeamDetail, _ sample: SampleTeams, _ app: AppModel
    ) -> TeamFlow? {
      let until = Date.now.addingTimeInterval(name == "fill-hurry" ? 130 : 7.5 * 60)
      let digits = TeamExpectedDigits(code: sample.digits.groups.joined(separator: " "))
      let groups = sample.digits.groups
      var device =
        isNew
        ? sample.waiting(sample.tang, .phone, minutes: 2, .web) : sample.waiting(sample.lin, .phone, minutes: 2)
      var page = TeamApproval.Page.device
      var entry: [String] = []
      var isByCode = false
      switch name {
      case "scan": page = .scan
      case "ask": break
      case "ask-code": isByCode = true
      case "ask-returning": device = sample.waiting(sample.tang, .computer, minutes: 2, .web, isReturning: true)
      case "wait": device.check = .started(until: until)
      case "fill": (device.check, entry) = (.ready(digits, until: until), [groups[0], "079"])
      case "fill-hurry": (device.check, entry) = (.ready(digits, until: until), [groups[0], "079"])
      case "fill-wrong": (device.check, entry) = (.ready(digits, until: until), [groups[0], "07965"])
      case "fill-right": (device.check, entry) = (.ready(digits, until: until), groups)
      case "done": page = .over(.approved)
      case "done-code": (page, isByCode) = (.over(.approved), true)
      case "not-mine": page = .over(.notMine)
      case "differs": page = .over(.mismatch)
      case "late": page = .over(.timedOut)
      case "by-chen": page = .over(.approvedAlready(by: sample.chen))
      case "again": page = .over(.askedAgain(device))
      case "gone": page = .over(.gone)
      case "lead": page = .over(.needsLead(by: sample.chen))
      case "with-chen": page = .over(.checkedElsewhere(by: sample.chen))
      case "no-lock": page = .over(.noPasscode)
      default: return nil
      }
      team.waiting = team.waiting.filter { $0.account != device.account }
      if case .over(.approved) = page {} else { team.waiting.append(device) }
      let approval = TeamApproval(device, in: team.id, teams: app.teams)
      approval.stage(page, entry: entry, isByCode: isByCode)
      return .approve(approval)
    }

    private static func code(
      _ name: String, _ team: inout TeamDetail, _ sample: SampleTeams, _ app: AppModel
    ) -> TeamFlow? {
      let outcome: TeamApproval.Outcome
      switch name {
      case "other": outcome = .notACode
      case "old": outcome = .expiredCode
      case "used": outcome = .approvedCode
      case "theirs": outcome = .someoneElses(sample.waiting(sample.tang, .phone, minutes: 2, .web))
      case "team": outcome = .anotherTeam(nil, nil)
      case "wrong":
        team.pause = sample.pause("invalid_signature")
        outcome = .differs
      default: return nil
      }
      let approval = TeamApproval(nil, in: team.id, teams: app.teams)
      approval.stage(.over(outcome))
      return .approve(approval)
    }

    // MARK: An invite

    private static func invite(_ name: String, _ team: TeamDetail, _ sample: SampleTeams, _ app: AppModel)
      -> TeamFlow?
    {
      let link = "https://yuyu.shanque.example/team/invite#yT4mWc0Rk1vQe8sN2bLz7Hf5"
      var preview = TeamPreview(
        team: team.id, name: team.name, inviter: sample.lin, inviterName: team.name(of: sample.lin),
        inviterRole: .owner,
        recovery: TeamRecovery(isByCompany: false), isChecked: true, expiresAt: .now.addingTimeInterval(47.6 * 3600))
      let page: TeamInvite.Page
      switch name {
      case "paste": page = .paste
      case "unread": page = .unread(isLink: true)
      case "code": page = .unread(isLink: false)
      case "which": page = .whichServer
      case "server": page = .newServer(origin: "https://yuyu.shanque.example", official: nil)
      case "server-unknown": page = .newServer(origin: nil, official: .switchBack)
      case "elsewhere": page = .elsewhere
      case "blocked": page = .blocked
      case "sign-in": page = .signIn(server)
      case "loading": page = .loading
      case "app": page = .preview(preview)
      case "web":
        (preview.isChecked, preview.recovery) = (false, TeamRecovery(isByCompany: true))
        page = .preview(preview)
      case "member": page = .member(team)
      case "declined": page = .declined(team: team.title)
      case "gone": page = .stopped(.gone)
      case "down": page = .stopped(.unreached)
      case "wrong": page = .stopped(.anotherTeam)
      default: return nil
      }
      let invite = TeamInvite("", app: app)
      invite.stage(page, text: name == "paste" ? link : "")
      return .invite(invite)
    }
  }
#endif
