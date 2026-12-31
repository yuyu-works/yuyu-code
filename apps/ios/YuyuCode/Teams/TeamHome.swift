import SwiftUI
import YuyuKit

/// The home of a team in place of the computers', on the same stack of pages. The tabs, New session and Search are
/// about computers and stay away.
struct TeamMain: View {
  let team: TeamDetail
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The team as it was when something came to cover it. What changed meanwhile shows once that is gone.
  @State private var before: TeamDetail?

  var body: some View {
    let isCovered = app.teams.flow != nil
    SectionStack(section: .home) {
      TeamHome(team: before.flatMap { $0.id == team.id ? $0 : nil } ?? team).id(team.id)
    }
    .task(id: isCovered) {
      if isCovered { return before = team }
      guard before != nil, (try? await Task.sleep(for: .seconds(0.35))) != nil else { return }
      withAnimation(reduceMotion ? nil : .easeOut(duration: 0.24)) { before = nil }
    }
    // A notification, a widget or a shortcut leads to something on a computer.
    .onChange(of: app.selection) { if app.selection != nil { app.teams.close() } }
    .onChange(of: app.section) { app.teams.close() }
  }
}

/// What waits for the user in a team, its projects, and the way to its people, its skills and prompts and the
/// user's devices in it. It is drawn from what this phone keeps, so all of it is there without the server too.
private struct TeamHome: View {
  let team: TeamDetail
  @Environment(AppModel.self) private var app

  var body: some View {
    Group {
      if let ending = team.ending {
        TeamEnded(team: team, ending: ending)
      } else if let pause = team.pause, app.teams.stops(at: team) {
        TeamStopped(team: team, pause: pause)
      } else {
        list
      }
    }
    .tabTopBar(search: .hidden, overview: true)
  }

  private var list: some View {
    List {
      Group {
        if let trouble, team.people.isEmpty, !team.requiresUpdate {
          CompanyTroubleView(trouble: trouble)
        } else {
          if let trouble { CompanyTroubleBanner(trouble: trouble) } else { signIn }
          if let ends = app.companySignInEnds { CompanySignInEnds(ends: ends) }
          VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: Self.greeting(at: .now, name: app.account.account?.profile.name))
              .font(Typography.hello).foregroundStyle(Palette.ink).lineLimit(2)
            Text(verbatim: line)
              .font(Typography.scaled(15.5, relativeTo: .callout)).foregroundStyle(Palette.ink2)
              .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 20)
          .padding(.top, 14)
          .padding(.bottom, 4)
          cards
          if !team.people.isEmpty {
            if !team.requiresUpdate { waiting }
            projects
            remarks
            if team.phone == .approved { pages }
          } else if !team.requiresUpdate, team.pause == nil, team.joining == nil, !isAway {
            ForEach(0..<3, id: \.self) { TeamGrayRow(index: $0) }.padding(.top, 8)
          }
        }
      }
      .frame(maxWidth: 680, alignment: .leading)
      .frame(maxWidth: .infinity)
      .plainRow()
    }
    .environment(\.defaultMinListRowHeight, 0)
    .plainList()
    .contentMargins(.bottom, 24, for: .scrollContent)
    .refreshable {
      app.companyWatch.restart(refreshingTeams: true)
      await app.teams.refresh()
    }
  }

  private static func greeting(at date: Date, name: String? = nil) -> String {
    let hour = Calendar.current.component(.hour, from: date)
    let hello =
      switch hour {
      case 5..<12: String(localized: "Good morning")
      case 12..<18: String(localized: "Good afternoon")
      case 18..<23: String(localized: "Good evening")
      default: String(localized: "Up late")
      }
    guard let name = name?.trimmingCharacters(in: .whitespaces), !name.isEmpty else { return hello }
    return String(localized: "\(hello), \(name)")
  }

  // MARK: - How things stand

  /// The company server cannot be used, for another reason than that it is out of reach.
  private var trouble: CompanyTrouble? { app.companyTrouble.flatMap { $0.isAway ? nil : $0 } }

  private var isAway: Bool { app.companyTrouble?.isAway == true || team.reach == .unreached }

  private var line: String {
    if team.requiresUpdate { return yuyuText("Read-only for now") }
    if isAway { return team.awayLine(server: app.activeInstance.nameInText) }
    if team.pause != nil || team.isRestoring { return yuyuText("Read-only for now") }
    // Nothing of its record is read before somebody new is let in.
    guard !team.people.isEmpty || team.joining != nil else {
      return app.teams.isSlow ? yuyuText("Still connecting to \(app.activeInstance.nameInText)…") : " "
    }
    if team.phone == .unapproved { return yuyuText("This phone isn’t approved yet") }
    return team.waiting.isEmpty
      ? String(localized: "Nothing needs you here")
      : yuyuText("\(team.waiting.count) devices are waiting for your approval")
  }

  /// The official service has no page of its own for this, as a company server does.
  @ViewBuilder private var signIn: some View {
    if app.activeInstance.isOfficial, team.reach == .signInNeeded {
      Button {
        app.open(.settings)
      } label: {
        Banner(tone: .warn, icon: .user) {
          HStack(spacing: 8) {
            Text(verbatim: yuyuText("Sign in again")).fontWeight(.medium)
              .frame(maxWidth: .infinity, alignment: .leading)
            Image(icon: .chevronRight).font(Typography.icon(14, .semibold))
          }
        }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 16)
      .padding(.top, 8)
    }
  }

  // MARK: - What happened

  @ViewBuilder private var cards: some View {
    Group {
      if team.requiresUpdate { TeamAppUpdate(team: team) }
      ForEach(team.notices.filter { !$0.isRead }) { notice in
        TeamCard(icon: notice.icon, tone: .warn, title: notice.title(in: team, hosted: app.activeInstance.isOfficial), text: notice.text(in: team, hosted: app.activeInstance.isOfficial)) {
          WideButton(title: String(localized: "Got it")) { app.teams.dismiss(notice, in: team.id) }
        }
      }
      if let pause = team.pause {
        TeamPauseCard(team: team, pause: pause)
      } else if !team.requiresUpdate {
        if team.isRestoring {
          TeamCard(
            icon: .serverStack, title: app.activeInstance.isOfficial ? yuyuText("The team is being restored") : yuyuText("Your company is restoring the server"),
            text: yuyuText("You can read, but not change anything for now. It picks up on its own."))
        }
        if team.phone == .unapproved, !team.people.isEmpty || team.joining != nil { TeamJoinCard(team: team) }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
  }

  @ViewBuilder private var remarks: some View {
    Group {
      if let since = team.updatingSince {
        TeamUpdateRemark(since: since, isTheirs: team.role == .owner || team.projects.contains(where: \.isLead))
      }
      if team.lacksOlderContent {
        TeamRemark(
          icon: .clock, title: yuyuText("Older content is still filling in"),
          text: yuyuText("It continues while your computer or a teammate’s device is online."))
      }
      if team.unverified > 0 {
        TeamRemark(
          icon: .alert, title: yuyuText("\(team.unverified) items couldn’t be verified"),
          text: team.unverified == 1
            ? yuyuText("We didn’t open it. Everything else is fine.")
            : yuyuText("We didn’t open them. Everything else is fine."))
      }
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 9)
  }

  // MARK: - What waits

  @ViewBuilder private var waiting: some View {
    if !team.waiting.isEmpty {
      HStack(spacing: 7) {
        Text("Needs your approval", tableName: "Yuyu")
        Text(team.waiting.count, format: .number).fontWeight(.regular).foregroundStyle(Palette.faint)
      }
      .font(Typography.section)
      .foregroundStyle(Palette.ink3)
      .padding(.horizontal, 20)
      .padding(.top, 22)
      .padding(.bottom, 6)
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      ForEach(team.waiting) { device in
        TimelineView(.periodic(from: .now, by: 30)) { context in
          TeamRow(title: team.title(of: device), note: team.note(on: device, now: context.date)) {
            TeamDeviceMark(team: team, device: device)
          } trail: {
            TeamApproveButton(team: team, device: device)
          }
        }
      }
    }
  }

  // MARK: - Projects

  @ViewBuilder private var projects: some View {
    let count = max(team.projectCount, team.projects.count)
    if team.phone == .unapproved {
      SectionTitle("Projects")
      if count > 0 {
        Text(verbatim: yuyuText("\(count) projects. Names show after approval."))
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .padding(.horizontal, 20)
          .padding(.bottom, 4)
      }
    } else {
      SectionTitle("Projects", count: count > 0 ? count : nil)
      // One whose key is not here has no name to go by. All of those are one row.
      let known = team.projects.filter { $0.name != nil || $0.key == .here }
      ForEach(known) { project in
        opening(.project(project.id)) {
          TeamRow(title: project.title, note: team.line(on: project), opens: true) {
            TeamTile(icon: .folder, ink: Palette.folder)
          }
        }
      }
      ForEach([TeamProject.Key.awaited, .damaged], id: \.self) { key in
        let nameless = team.projects.count { $0.name == nil && $0.key == key }
        if nameless > 0, let trouble = key.trouble {
          opening(.key(key)) {
            TeamRow(title: trouble, note: String(localized: "\(nameless) projects"), opens: true) {
              TeamTile(icon: .key)
            }
          }
        }
      }
    }
    if count == 0 {
      VStack(alignment: .leading, spacing: 2) {
        Text("No projects yet").font(Typography.body).fontWeight(.medium).foregroundStyle(Palette.ink)
        Text("Projects show up here once a lead adds you.", tableName: "Yuyu")
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
      }
      .padding(.horizontal, 20)
      .padding(.vertical, 6)
      .accessibilityElement(children: .combine)
    }
    ForEach(0..<min(count - team.projects.count, 3), id: \.self) { TeamGrayRow(index: $0) }
  }

  // MARK: - Its pages

  private var pages: some View {
    VStack(spacing: 0) {
      SectionTitle(text: Text("Team", tableName: "Yuyu"), count: nil) { EmptyView() }
      VStack(spacing: 0) {
        page(
          .members, icon: .users, yuyuText("Members & approvals"), value: yuyuText("\(team.people.count) people"))
        divider
        page(
          .resources, icon: .book, yuyuText("Team resources"),
          value: team.readAt == nil ? nil : String(localized: "\(team.newestResources.count) items"))
        divider
        page(.devices, icon: .shieldCheck, yuyuText("Devices & security"), note: yuyuText("This phone is approved"))
      }
      .hairlineCard()
      .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
      .padding(.horizontal, 16)
    }
  }

  private var divider: some View {
    Rectangle().fill(Palette.line).frame(height: 0.5).padding(.leading, 52)
  }

  private func page(
    _ page: TeamRoute.Page, icon: ImageResource, _ title: String, note: String? = nil, value: String? = nil
  ) -> some View {
    opening(page) {
      HStack(spacing: 12) {
        Image(icon: icon).font(Typography.icon(19)).foregroundStyle(Palette.iconInk).frame(width: 22)
          .accessibilityHidden(true)
        TeamLine {
          VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: title).font(Typography.body).fontWeight(.medium).foregroundStyle(Palette.ink)
            if let note { Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3) }
          }
        } trail: {
          if let value {
            Text(verbatim: value).font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.ink3)
          }
        }
        Image(icon: .chevronRight).font(Typography.icon(14, .semibold)).foregroundStyle(Palette.faint)
          .accessibilityHidden(true)
      }
      .padding(.leading, 18)
      .padding(.trailing, 16)
      .padding(.vertical, 9)
      .frame(minHeight: 52)
      .contentShape(Rectangle())
    }
  }

  private func opening<Label: View>(_ page: TeamRoute.Page, @ViewBuilder label: () -> Label) -> some View {
    Button {
      app.open(.team(TeamRoute(team: team.id, page: page)))
    } label: {
      label()
    }
    .buttonStyle(RowPressStyle())
  }
}

extension CompanyTrouble {
  /// The server does not answer as it should, which passes, and what is saved shows meanwhile.
  fileprivate var isAway: Bool {
    switch self {
    case .offline, .unreachable, .serverError: true
    default: false
    }
  }
}
