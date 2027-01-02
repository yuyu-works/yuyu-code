import SwiftUI
import YuyuKit

// What the pages say of a team: who somebody is, whose device it is, how the team stands and when something was.
// What people are called is the server's word. Without one they are called by what the record says they are, and
// nobody's account ID is ever shown.

/// What a list says of a team in one line, and the pill tone when it needs attention or stopped.
struct TeamStatus: Equatable {
  let text: String
  var tone: Tone?
}

extension TeamDetail {
  var title: String { name ?? yuyuText("Unnamed team") }

  /// What the server calls somebody.
  func name(of account: String) -> String? {
    names[account].flatMap { $0.isEmpty ? nil : $0 }
  }

  /// Somebody in a list of people.
  func listedName(of account: String, hosted: Bool) -> String {
    name(of: account) ?? (hosted ? yuyuText("Yuyu Code account") : yuyuText("Company account"))
  }

  /// The most pressing thing about it. Nil while nothing is known yet.
  var status: TeamStatus? {
    switch standing {
    case .updateRequired: return TeamStatus(text: yuyuText("company.status.update"), tone: .warn)
    case .unreached: return TeamStatus(text: yuyuText("Can’t connect"))
    case .signInNeeded: return TeamStatus(text: yuyuText("company.status.signInAgain"))
    case .ended:
      switch ending?.why {
      case .suspended: return TeamStatus(text: yuyuText("Suspended"), tone: .bad)
      case .revoked: return TeamStatus(text: yuyuText("Phone not approved yet"), tone: .fox)
      case .removed, nil: return TeamStatus(text: yuyuText("Removed"), tone: .bad)
      }
    case .paused: return TeamStatus(text: yuyuText("Paused for safety"), tone: .bad)
    case .unapproved where joining?.request != nil:
      // Nothing is asked of the user as long as nobody sees to it.
      return TeamStatus(
        text: yuyuText("Waiting for approval"), tone: joining?.step == .waiting ? nil : .fox)
    case _ where people.isEmpty: return nil
    case .unapproved: return TeamStatus(text: yuyuText("Phone not approved yet"), tone: .fox)
    case .devicesWaiting(let count): return TeamStatus(text: yuyuText("\(count) waiting"), tone: .fox)
    case .normal: return TeamStatus(text: String(localized: "\(projectCount) projects"))
    }
  }

  // MARK: Devices

  /// "Tang Tang’s phone", "Your new computer".
  func title(of device: TeamWaitingDevice) -> String {
    title(of: device.kind, account: device.account, isMine: device.isMine)
  }

  func title(of device: TeamHandledDevice) -> String {
    title(of: device.kind, account: device.account, isMine: device.isMine)
  }

  private func title(of kind: TeamDeviceKind, account: String, isMine: Bool) -> String {
    let name = name(of: account)
    return switch (isMine, kind) {
    case (true, .computer): yuyuText("Your new computer")
    case (true, .phone): yuyuText("Your new phone")
    case (false, .computer): name.map { yuyuText("\($0)’s computer") } ?? yuyuText("New member’s computer")
    case (false, .phone): name.map { yuyuText("\($0)’s phone") } ?? yuyuText("New member’s phone")
    }
  }

  /// "Joined with a web link · 2 min ago", "Requested 10 min ago".
  func note(on device: TeamWaitingDevice, now: Date) -> String {
    let ago = PickUpList.ago(device.askedAt.timeIntervalSince1970 * 1000, now: now)
    return switch device.invite {
    case .web? where !device.isMine: "\(yuyuText("Joined with a web link")) · \(ago)"
    case .app? where !device.isMine: "\(yuyuText("Joined with an in-app invite link")) · \(ago)"
    default: yuyuText("Requested \(ago)")
    }
  }

  /// What is to be done about it, for a list that holds other things too: "Approve Tang Tang’s phone".
  func task(for device: TeamWaitingDevice) -> String {
    let name = name(of: device.account) ?? yuyuText("the new member")
    return switch (device.isMine, device.kind) {
    case (true, .computer): yuyuText("Approve your new computer")
    case (true, .phone): yuyuText("Approve your new phone")
    case (false, .computer): yuyuText("Approve \(name)’s computer")
    case (false, .phone): yuyuText("Approve \(name)’s phone")
    }
  }

  /// What came of a request: "Approved Tang Tang’s phone", or "Lin Xiao already approved it".
  func outcome(of device: TeamHandledDevice) -> String {
    if device.isApproved, let by = device.by {
      if let name = name(of: by) { return yuyuText("\(name) already approved it") }
      return person(by)?.role == .owner
        ? yuyuText("The team owner already approved it") : yuyuText("An admin already approved it")
    }
    let name = name(of: device.account) ?? yuyuText("the new member")
    return switch (device.isApproved, device.isMine, device.kind) {
    case (true, true, .computer): yuyuText("Approved your new computer")
    case (true, true, .phone): yuyuText("Approved your new phone")
    case (true, false, .computer): yuyuText("Approved \(name)’s computer")
    case (true, false, .phone): yuyuText("Approved \(name)’s phone")
    case (false, true, .computer): yuyuText("Didn’t approve your new computer")
    case (false, true, .phone): yuyuText("Didn’t approve your new phone")
    case (false, false, .computer): yuyuText("Didn’t approve \(name)’s computer")
    case (false, false, .phone): yuyuText("Didn’t approve \(name)’s phone")
    }
  }

  // MARK: Projects

  /// "Led by Lin Xiao · 5 people", or what is the matter with it.
  func line(on project: TeamProject) -> String {
    // A key that does not open pauses the project too, and says more.
    if project.key == .damaged, let trouble = project.key.trouble { return trouble }
    if project.pause != nil { return yuyuText("Paused for safety") }
    if let trouble = project.key.trouble { return trouble }
    let lead =
      project.isLead
      ? yuyuText("You’re the lead")
      : project.members.lazy.filter(\.isLead).compactMap { self.name(of: $0.account) }.first
        .map { yuyuText("Led by \($0)") }
    return [lead, yuyuText("\(project.members.count) people")].compactMap(\.self).joined(separator: " · ")
  }

  // MARK: Away

  /// That the server cannot be reached, and from when what is shown is.
  func awayLine(server: String) -> String {
    guard let readAt else { return yuyuText("Can’t reach \(server). It keeps trying on its own.") }
    guard Calendar.current.isDateInToday(readAt) else {
      return yuyuText("Can’t reach \(server). This is what was saved on \(readAt.teamDay).")
    }
    let time = readAt.formatted(date: .omitted, time: .shortened)
    return yuyuText("Can’t reach \(server). This is what was saved at \(time).")
  }
}

extension TeamProject {
  var title: String { name ?? String(localized: "Project") }
}

extension TeamProject.Key {
  /// Why the project cannot be opened.
  var trouble: String? {
    switch self {
    case .here: nil
    case .awaited: yuyuText("Waiting for its key")
    case .damaged: yuyuText("The key we received doesn’t work")
    }
  }
}

extension TeamResource {
  var title: String { name.isEmpty ? kindName : name }
  var kindName: String { kind == .skill ? yuyuText("Skill") : String(localized: "Prompt") }
  var icon: ImageResource { kind == .skill ? .magic : .text }

  /// "Skill · v4".
  var facts: String { "\(kindName) · v\(id.version)" }
  var scope: String { id.project == nil ? yuyuText("Team shared") : yuyuText("Project only") }
}

extension TeamDeviceKind {
  var name: String { self == .computer ? String(localized: "Computer") : String(localized: "Phone") }
  var icon: ImageResource { self == .computer ? .computer : .phone }
}

extension TeamRole {
  /// What a badge says of it.
  var badge: String? {
    switch self {
    case .owner: yuyuText("Owner")
    case .admin: yuyuText("Admin")
    case .member: nil
    }
  }
}

extension ServerInstance {
  /// What it is called within a sentence.
  var nameInText: String { isOfficial ? yuyuText("the official service") : displayTitle }
}

extension Date {
  /// "Dec 18", with the year when it is another one.
  var teamDay: String {
    let day = Date.FormatStyle.dateTime.month(.abbreviated).day()
    let isThisYear = Calendar.current.isDate(self, equalTo: .now, toGranularity: .year)
    return formatted(isThisYear ? day : day.year()).cjkSpaced
  }
}

/// Guidance for teams on the official service.
nonisolated enum HostedTeamWords {
  static var retry: String {
    yuyuText(
      "Try again later. Ask the team owner if it persists. If that doesn’t help, use “Report a problem”."
    )
  }
  static var mismatch: String {
    yuyuText(
      "Nothing was sent. Choose “They don’t match” on the new device, request again and compare the numbers. If they still differ, ask the team owner, then use “Report a problem” if needed."
    )
  }
  static var joinMismatch: String {
    yuyuText(
      "This code no longer works. Request again and compare the numbers. If they still differ, ask whoever invited you, then use “Report a problem” if needed."
    )
  }
  static var unproven: String {
    yuyuText(
      "The request keys were deleted. Request again and check the security code. If this happens again, ask the team owner, then use “Report a problem” if needed."
    )
  }
  static var changed: String {
    yuyuText(
      "Team keys were removed from this phone. Don’t reuse this invite. Ask whoever invited you. If that doesn’t help, use “Report a problem”."
    )
  }
  static var badLink: String {
    yuyuText(
      "You haven’t joined. Don’t reuse this link. Ask whoever invited you. If that doesn’t help, use “Report a problem”."
    )
  }
  static var badRecord: String {
    yuyuText(
      "You haven’t joined. Ask whoever invited you. If that doesn’t help, use “Report a problem”."
    )
  }
  static var stopped: String {
    yuyuText(
      "The server record differs from the one this phone checked. Contact the team owner. If that doesn’t help, use “Report a problem”."
    )
  }
  static var paused: String {
    yuyuText(
      "Don’t approve devices for now. Send the details to the team owner. If that doesn’t help, use “Report a problem”."
    )
  }
  static var differs: String {
    yuyuText(
      "Not approved. Team actions are paused. Don’t retry. Send the details to the team owner. If that doesn’t help, use “Report a problem”."
    )
  }
  static var notMine: String {
    yuyuText(
      "Someone used your Yuyu Code account to add a device. Secure your account and contact the team owner. If you still need help, use “Report a problem”."
    )
  }
  static var ownerHelp: String {
    yuyuText(
      "If you didn’t expect this change, contact the team owner. If that doesn’t help, use “Report a problem”."
    )
  }
  static var empty: String {
    yuyuText(
      "You’re the only member of these projects. After you leave, only a project recovery code can reopen them."
    )
  }
}
