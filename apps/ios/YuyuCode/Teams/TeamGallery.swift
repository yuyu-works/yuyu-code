#if DEBUG
  import Foundation
  import YuyuKit

  // The teams on the made-up company server, for what a test server cannot make at once: a Debug build launched with
  // `-KettuGallery you` opens the page `-KettuGalleryPage` names. `teams-home` is the home of a team, `teams-picker`
  // the list of computers and teams, `teams-inbox` and `teams-done` the inbox, and `teams-project`, `teams-members`,
  // `teams-resources`, `teams-text`, `teams-devices` and `teams-device` the pages under a home. The other names are
  // states of these: `teams-new` is the home on a phone that was not approved, `teams-away` without the server. The
  // pages that cover the screen are in TeamFlowGallery.swift.
  extension YouGallery {
    /// The inbox starts at what is done.
    static var startsInDone: Bool { UserDefaults.standard.string(forKey: "KettuGalleryPage") == "teams-done" }

    /// Opens one of these pages; false for a name that is not here.
    static func stageTeams(_ app: AppModel, page: String) -> Bool {
      guard page.hasPrefix("teams-") else { return false }
      let state = String(page.dropFirst("teams-".count))
      let sample = SampleTeams(isNew: state.hasPrefix("new-"))
      var team = sample.payments
      var other = sample.membership
      var opened: [TeamRoute.Page] = []
      var trouble: CompanyTrouble?
      // What is left of another page would start anew.
      app.teams.flow = nil
      app.teams.stage([])
      let flow = stageFlow(state, in: &team, sample, app)
      switch state {
      // The home
      case "quiet": team.waiting = []
      case "new", "new-home": team = sample.unapproved(team)
      case "new-phone":
        team = sample.unapproved(team, hasDevices: true)
        team.wasApproved = true
      case "new-waiting": team = sample.unapproved(team, joining: sample.joining(.waiting))
      case "new-same":
        let checker = sample.checker(sample.lin, .computer)
        team = sample.unapproved(
          team, joining: sample.joining(.comparing(checker, sample.digits, isConfirmed: true)))
      case "new-over": team = sample.unapproved(team, joining: sample.joining(.over(.expired)))
      case "alone": team = sample.unapproved(team)
      case "away", "away-long":
        trouble = .unreachable
        team.reach = .unreached
        team.readAt =
          state == "away"
          ? Calendar.current.date(bySettingHour: 9, minute: 12, second: 0, of: .now)
          : .now.addingTimeInterval(-3 * 86_400)
      case "empty": (team.projects, team.projectCount, team.waiting) = ([], 0, [])
      case "loading", "slow": team = TeamDetail(id: team.id, name: team.name)
      case "paused": team.pause = sample.pause("invalid_signature")
      case "stopped": team.pause = sample.pause("chain_conflict", isConflict: true)
      case "restoring": team.isRestoring = true
      case "notices":
        team.waiting = []
        team.notices = sample.notices
      case "keys":
        team.waiting = []
        (team.projects[1].name, team.projects[1].key) = (nil, .awaited)
        (team.projects[2].name, team.projects[2].key) = (nil, .damaged)
      case "updating", "updating-long":
        team.waiting = []
        team.updatingSince = .now.addingTimeInterval(state == "updating" ? -300 : -2 * 3600)
        team.lacksOlderContent = true
        team.unverified = state == "updating" ? 1 : 2
      case "removed": team = sample.ended(team, "removed")
      case "suspended": team = sample.ended(team, "suspended")
      case "revoked": team = sample.ended(team, "revoked")
      // The list of computers and teams
      case "picker":
        team = sample.unapproved(team)
        other.waiting = [sample.waiting(sample.tang, .phone, minutes: 2, .web)]
      case "picker-paused":
        team = sample.ended(team, "removed")
        other.pause = sample.pause("invalid_signature")
      case "picker-quiet": (team.waiting, other.waiting) = ([], [])
      // The pages under a home
      case "project": opened = [.project(team.projects[0].id)]
      case "project-lead": opened = [.project(team.projects[1].id)]
      case "project-bare":
        let lin = sample.member(sample.lin)
        (team.projects[2].members, team.projects[2].isLead, team.projects[2].uses) = ([lin], false, [])
        team.projects[2].repository = nil
        opened = [.project(team.projects[2].id)]
      case "project-paused":
        team.projects[0].pause = sample.pause("invalid_object")
        opened = [.project(team.projects[0].id)]
      case "project-gone": opened = [.project("gone")]
      case "key", "key-damaged":
        let key: TeamProject.Key = state == "key" ? .awaited : .damaged
        (team.projects[1].name, team.projects[1].key) = (nil, key)
        opened = [.key(key)]
      case "members": opened = [.members]
      case "resources": opened = [.resources]
      case "resources-none":
        team.resources = []
        opened = [.resources]
      case "text", "text-gone": opened = [.resources, .resource(team.resources[state == "text" ? 0 : 1].id)]
      case "devices": opened = [.devices]
      case "devices-one":
        team.devices.removeAll { !$0.isThis }
        team.notices = sample.notices.map {
          var notice = $0
          notice.isRead = true
          return notice
        }
        opened = [.devices]
      case "device": opened = [.devices, .device(team.devices[0].id)]
      default: break
      }

      let isPicker = state.hasPrefix("picker")
      app.stageGalleryInstances([.official(), server], activeId: server.id, ownComputers: ownComputers)
      app.account.showGallery(account(on: server), clients: [])
      app.companyWatch.stage(trouble)
      app.teams.stage(
        isPicker ? [other, team] : [team, other], open: isPicker ? other.id : team.id, isSlow: state == "slow"
      ) {
        $0.resource == sample.payments.resources[0].id.resource ? sample.text : nil
      }
      app.teams.flow = flow
      for page in opened { app.open(.team(TeamRoute(team: team.id, page: page))) }
      if isPicker { app.pickingComputer = true }
      if state == "inbox" || state == "done" { app.showOverview(.inbox) }
      showsEndIfAsked()
      return true
    }
  }

  /// Two made-up teams of a made-up company, as Lin Xiao sees them, who owns both, or Tang Tang, who is new.
  struct SampleTeams {
    private let isChinese = Bundle.main.preferredLocalizations.first?.hasPrefix("zh") == true
    let lin = Self.id(0)
    let tang = Self.id(1)
    let chen = Self.id(5)
    private let he = Self.id(2)
    private let zhou = Self.id(3)
    private let me: String

    init(isNew: Bool) { me = isNew ? tang : lin }

    private static func id(_ number: Int) -> String {
      "5b0c1f6e-2a47-4d1b-9e30-" + String(format: "%012d", number)
    }

    private func words(_ chinese: String, _ english: String) -> String { isChinese ? chinese : english }

    /// The kit makes these from what it has checked, and only reads them back otherwise.
    private func made<Value: Decodable>(_ fields: [String: Any?]) -> Value {
      let data = try! JSONSerialization.data(withJSONObject: fields.compactMapValues(\.self))
      return try! JSONDecoder().decode(Value.self, from: data)
    }

    private func time(_ ago: TimeInterval) -> Double { Date.now.timeIntervalSinceReferenceDate - ago }

    // MARK: The teams

    var payments: TeamDetail {
      var team = TeamDetail(id: Self.id(10), name: words("支付组", "Payments"))
      team.role = me == lin ? .owner : .member
      team.phone = .approved
      team.readAt = .now
      team.names = [
        lin: words("林晓", "Lin Xiao"), chen: words("陈默", "Chen Mo"), he: words("何佳", "He Jia"),
        zhou: words("周宁", "Zhou Ning"), tang: words("唐棠", "Tang Tang"),
      ]
      team.people = [
        person(lin, .owner, devices: 2), person(chen, .admin, devices: 2), person(he, .member),
        person(zhou, .member, .suspended), person(tang, .member, .withoutDevice, devices: 0),
      ]
      team.resources = [
        resource(
          0, .skill, words("结算口径说明", "Settlement rules"), version: 4, in: Self.id(20),
          summary: words("补上跨月退款的算法。", "Adds how refunds across months are counted.")),
        resource(1, .prompt, words("对账日报", "Daily reconciliation"), version: 2, in: Self.id(20)),
        resource(2, .skill, words("评审清单", "Review checklist"), version: 7),
        resource(3, .skill, words("发布前检查", "Before a release"), version: 3),
        resource(4, .prompt, words("事故复盘", "Incident review"), version: 1),
      ]
      let uses = team.resources.map(\.id)
      team.projects = [
        project(20, words("结算服务", "Settlement"), lead: chen, [chen, lin, he, zhou], uses: Array(uses[0...2])),
        project(21, words("收银台", "Checkout"), lead: lin, [lin, chen, he, zhou, tang], uses: [uses[2]]),
        project(22, words("对账", "Reconciliation"), lead: lin, [lin, he, zhou], uses: [uses[2]]),
      ]
      team.projectCount = 3
      team.waiting = [waiting(tang, .phone, minutes: 2, .web), waiting(lin, .computer, minutes: 10)]
      team.handled = [handled(he, .phone, hours: 3), handled(zhou, .computer, hours: 5, by: chen)]
      team.devices = [
        device(30, .phone, "iPhone 17 Pro", days: 5, isThis: true, ownFingerprint),
        device(31, .computer, "MacBook Pro", days: 20, "71350 22864 09517 63382 48106 95273"),
        device(32, .phone, "iPhone 15", days: 48, "58102 33947 70265 18854 92630 41177"),
      ]
      return team
    }

    var membership: TeamDetail {
      var team = payments
      (team.id, team.name) = (Self.id(11), words("会员组", "Membership"))
      (team.waiting, team.handled) = ([], [])
      return team
    }

    /// The team on a phone that was not approved, with the user's other devices in it or without any.
    func unapproved(_ team: TeamDetail, hasDevices: Bool = false, joining: TeamJoining? = nil) -> TeamDetail {
      var team = team
      team.phone = .unapproved
      team.joining = joining
      (team.projects, team.resources, team.waiting, team.handled) = ([], [], [], [])
      team.devices = hasDevices ? team.devices.filter { !$0.isThis } : []
      return team
    }

    func ended(_ team: TeamDetail, _ why: String) -> TeamDetail {
      var ended = TeamDetail(id: team.id, name: team.name)
      ended.ending = made(["why": why, "at": time(60)])
      return ended
    }

    // MARK: A device on its way in

    let digits = TeamDigits("48213 07956 63140")
    private let ownFingerprint = "30718 55246 91083 47720 16395 82641"
    private let theirFingerprint = "71350 22864 09517 63382 48106 95273"
    private let otherFingerprint = "26094 81573 60238 15947 73061 42885"

    func joining(_ step: TeamJoining.Step, isByInvite: Bool = false) -> TeamJoining {
      let isOver = if case .over = step { true } else { false }
      let request = TeamJoining.Request(
        id: "request", fingerprint: ownFingerprint, expiresAt: .now.addingTimeInterval(47.6 * 3600),
        isScannable: me == lin, isByInvite: isByInvite)
      return TeamJoining(step: step, request: isOver ? nil : request, inviter: me == lin ? nil : lin)
    }

    func checker(_ account: String, _ kind: TeamDeviceKind, minutes: Double = 7.5) -> TeamChecker {
      TeamChecker(
        id: "\(account)-\(kind)", account: account, isMine: account == me, kind: kind,
        fingerprint: kind == .computer ? theirFingerprint : otherFingerprint,
        expiresAt: .now.addingTimeInterval(minutes * 60))
    }

    // MARK: What is in them

    var notices: [TeamNotice] {
      [
        made(["id": "devices-9", "what": ["replacedDevices": ["account": tang]], "isRead": false]),
        made(["id": "owner-7", "what": ["recoveredOwner": ["from": chen, "to": lin]], "isRead": false]),
      ]
    }

    /// What a text says, longer than a screen.
    var text: String {
      let part = words(
        """
        # 结算口径

        每天 0 点结前一天的账，按支付成功的时间算，不按下单时间算。

        ## 退款

        - 当天的退款从当天的收入里扣。
        - 跨月的退款记在退款发生的那个月，原来那个月的账不动。
        - 部分退款按实际退回的金额算，手续费不退。

        ## 对不上的时候

        先看有没有晚到的回调。超过两小时还没有到，按渠道的账单补一笔，再记下是谁补的、为什么。
        """,
        """
        # How we settle

        Each day is settled at midnight, by the time a payment went through and not by the time of the order.

        ## Refunds

        - A refund on the same day comes off that day's income.
        - A refund in a later month counts in the month it was made. The earlier month stays closed.
        - A partial refund counts what was paid back. Fees are not returned.

        ## When it does not add up

        Look for a callback that came late first. After two hours, enter the payment from the channel's statement, and \
        note who entered it and why.
        """)
      return Array(repeating: part, count: 3).joined(separator: "\n\n")
    }

    func pause(_ reason: String, isConflict: Bool = false) -> TeamPause {
      made(["reason": reason, "since": time(600), "isConflict": isConflict])
    }

    func member(_ account: String, isLead: Bool = false) -> TeamProject.Member {
      made(["account": account, "isLead": isLead])
    }

    func waiting(
      _ account: String, _ kind: TeamDeviceKind, minutes: Double, _ invite: TeamWaitingDevice.Invite? = nil,
      isReturning: Bool = false
    ) -> TeamWaitingDevice {
      made([
        "id": "\(account)-\(minutes)", "account": account, "isMine": account == me, "kind": kind.rawValue,
        "invite": invite?.rawValue, "isReturning": isReturning, "fingerprint": theirFingerprint,
        "askedAt": time(minutes * 60), "expiresAt": time(minutes * 60 - 48 * 3600),
      ])
    }

    private func handled(_ account: String, _ kind: TeamDeviceKind, hours: Double, by: String? = nil)
      -> TeamHandledDevice
    {
      made([
        "id": "\(account)-\(hours)", "account": account, "isMine": false, "kind": kind.rawValue, "isApproved": true,
        "by": by, "at": time(hours * 3600),
      ])
    }

    private func person(
      _ account: String, _ role: TeamRole, _ standing: TeamPerson.Standing = .active, devices: Int = 1
    ) -> TeamPerson {
      made([
        "id": account, "role": role.rawValue, "standing": standing.rawValue, "devices": devices, "isMe": account == me,
      ])
    }

    private func project(
      _ number: Int, _ name: String, lead: String, _ members: [String], uses: [TeamResource.ID]
    ) -> TeamProject {
      var project = TeamProject(id: Self.id(number))
      project.name = name
      project.members = members.map { member($0, isLead: $0 == lead) }
      project.isLead = lead == me
      project.knowsRepository = true
      project.repository = made(["url": "https://git.shanque.example/pay/settlement.git", "branch": "main"])
      project.uses = uses
      return project
    }

    private func device(
      _ number: Int, _ kind: TeamDeviceKind, _ model: String, days: Double, isThis: Bool = false, _ fingerprint: String
    ) -> TeamOwnDevice {
      made([
        "id": Self.id(number), "kind": kind.rawValue, "model": model, "fingerprint": fingerprint,
        "approvedAt": time(days * 86_400), "isThis": isThis, "standing": TeamOwnDevice.Standing.active.rawValue,
      ])
    }

    private func resource(
      _ number: Int, _ kind: TeamResource.Kind, _ name: String, version: Int, in project: String? = nil,
      summary: String? = nil
    ) -> TeamResource {
      let id: [String: Any?] = [
        "resource": Self.id(40 + number), "project": project, "version": version, "digest": "",
      ]
      return made([
        "id": id.compactMapValues(\.self), "kind": kind.rawValue, "name": name, "summary": summary,
        "isWithdrawn": false,
      ])
    }
  }
#endif
