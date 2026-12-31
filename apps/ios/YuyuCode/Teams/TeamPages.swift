import SwiftUI
import UIKit
import YuyuKit

// The pages of a team under its home: a project, its people, its skills and prompts, and the user's devices. They
// say what needs a computer in a line at the end.

struct TeamPage: View {
  let route: TeamRoute
  @Environment(AppModel.self) private var app

  var body: some View {
    let team = app.teams.team(route.team)
    let isOver = team == nil || team?.ending != nil
    Group {
      if let team, !isOver { page(of: team) } else { Palette.app.ignoresSafeArea() }
    }
    .safeAreaInset(edge: .bottom) {
      if team?.requiresUpdate == true, !isOver { TeamAppUpdate().padding(.horizontal, 16) }
    }
    // The team's home, or the list of teams, says what became of it.
    .onChange(of: isOver, initial: true) { if isOver { app.teams.closePages(in: route.team) } }
  }

  @ViewBuilder private func page(of team: TeamDetail) -> some View {
    switch route.page {
    case .project(let id):
      if let project = team.projects.first(where: { $0.id == id }) {
        TeamProjectPage(team: team, project: project)
      } else {
        TeamProjectGone(team: team)
      }
    case .key(let key): TeamKeyPage(team: team, key: key)
    case .members: TeamMembersPage(team: team)
    case .resources: TeamResourcesPage(team: team)
    case .resource:
      TeamResourcePage(route: route).id(route)
    case .devices: TeamDevicesPage(team: team)
    case .device(let id):
      if let device = team.devices.first(where: { $0.id == id }) {
        TeamDevicePage(team: team, device: device)
      } else {
        TeamDevicesPage(team: team)
      }
    }
  }
}

/// What stands in a card that has nothing in it.
private struct EmptyLine: View {
  let text: String

  var body: some View {
    Text(verbatim: text).foregroundStyle(Palette.ink3).fixedSize(horizontal: false, vertical: true)
  }
}

/// Somebody in a list: their mark, what they are called, and a line on them.
private struct PersonRow<Trail: View>: View {
  @Environment(AppModel.self) private var app
  let team: TeamDetail
  let account: String
  let note: String?
  @ViewBuilder var trail: Trail

  var body: some View {
    HStack(spacing: 12) {
      TeamAvatar(account: account, name: team.name(of: account), size: 30)
      TeamLine {
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: team.listedName(of: account, hosted: app.activeInstance.isOfficial)).foregroundStyle(
            Palette.ink
          )
          .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
          if let note { Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3) }
        }
      } trail: {
        trail
      }
    }
    .accessibilityElement(children: .combine)
  }
}

// MARK: - A project

private struct TeamProjectPage: View {
  let team: TeamDetail
  let project: TeamProject

  var body: some View {
    Form {
      cards
      // Whoever sees a project is in it, so nobody means that its record was not read.
      if !project.members.isEmpty { members }
      if showsRepository { repository }
      if showsResources { resources }
      TeamLeaveSection(team: team, project: project)
    }
    .formPage(
      Text(verbatim: project.title),
      subtitle: Text(verbatim: project.isLead ? "\(team.title) · \(yuyuText("You’re the lead"))" : team.title))
  }

  /// Whether what is not here yet is on its way.
  private var isComing: Bool { team.isComing && project.pause == nil && project.key == .here }
  private var showsRepository: Bool { project.knowsRepository || isComing }
  private var showsResources: Bool { project.uses != nil || isComing }

  /// Stands below the last card.
  private var toChange: some View {
    Text("Change members, the repository or resources on a computer.", tableName: "Yuyu")
  }

  @ViewBuilder private var cards: some View {
    if project.key != .here {
      Section { TeamKeyCard(team: team, project: project).formBareRow() }
    } else if let pause = team.pause {
      Section { TeamPauseCard(team: team, pause: pause).formBareRow() }
    } else if let pause = project.pause {
      Section { TeamPauseCard(team: team, pause: pause, project: project).formBareRow() }
    }
    if let since = project.updatingSince ?? team.updatingSince {
      Section { TeamUpdateRemark(since: since, isTheirs: team.role == .owner || project.isLead) }
    }
  }

  private var members: some View {
    Section {
      ForEach(project.members, id: \.account) { member in
        PersonRow(
          team: team, account: member.account,
          note: team.person(member.account)?.isMe == true ? String(localized: "You") : nil
        ) {
          if member.isLead { Pill(Text("Lead", tableName: "Yuyu")) }
        }
      }
    } header: {
      CountedHeader(title: Text("Project members", tableName: "Yuyu"), count: project.members.count)
    } footer: {
      if !project.members.contains(where: \.isLead) {
        FormFootnoteMark {
          Text(
            "This project has no lead right now, so it’s read-only. The team owner can choose one.", tableName: "Yuyu")
        }
      }
      if !showsRepository && !showsResources { FormFootnoteMark { toChange } }
    }
  }

  private var repository: some View {
    Section {
      if let repository = project.repository {
        TwoLineLabel(
          title: Text(verbatim: repository.title),
          note: repository.branch.map { Text(verbatim: yuyuText("Main branch \($0)")) }, icon: .branch
        )
        .accessibilityElement(children: .combine)
      } else if project.knowsRepository {
        EmptyLine(text: yuyuText("No repository registered yet."))
      } else {
        FormLoadingRow()
      }
    } header: {
      Text("Project repository", tableName: "Yuyu")
    } footer: {
      if !showsResources { FormFootnoteMark { toChange } }
    }
  }

  private var resources: some View {
    let inUse = project.uses?.count ?? 0
    let here = team.resources(in: project)
    return Section {
      if let here {
        ForEach(here) { TeamResourceLink(team: team, resource: $0, note: $0.facts, from: project.id) }
        if inUse == 0 {
          EmptyLine(text: yuyuText("No active skills or prompts on this project yet."))
        } else if here.count < inUse {
          EmptyLine(text: yuyuText("This text isn’t on this phone yet."))
        }
      } else {
        FormLoadingRow()
      }
    } header: {
      let title = Text("Active project resources", tableName: "Yuyu")
      if inUse > 0 { CountedHeader(title: title, count: inUse) } else { title }
    } footer: {
      FormFootnoteMark { toChange }
    }
  }
}

extension TeamProject.Repository {
  /// What it is called, or the end of its address.
  fileprivate var title: String {
    if let name { return name }
    var path = url.hasSuffix(".git") ? String(url.dropLast(4)) : url
    if let scheme = path.range(of: "://") { path = String(path[scheme.upperBound...]) }
    let parts = path.split { $0 == "/" || $0 == ":" }.suffix(2)
    return parts.isEmpty ? url : parts.joined(separator: " / ")
  }
}

/// That this account is not in the project any more.
private struct TeamProjectGone: View {
  let team: TeamDetail
  @Environment(AppModel.self) private var app

  var body: some View {
    StartPage(floating: true) {
      StartCenterHead(
        title: Text("You’re no longer in this project", tableName: "Yuyu"),
        detail: Text("Its content was cleared from this phone.", tableName: "Yuyu")
      ) {
        Tile(icon: .folder, size: .large)
      }
    } actions: {
      WideButton(title: yuyuText("Back to \(team.title)"), kind: .primary) {
        app.teams.open(team.id, on: app.activeInstance)
      }
    }
    .navigationBarTitleDisplayMode(.inline)
  }
}

// MARK: - A key that is not here

extension TeamDetail {
  /// What to say of a key that cannot be used, and what helps.
  fileprivate func words(for key: TeamProject.Key) -> TeamTrouble {
    key == .damaged
      ? .damagedKey : TeamTrouble(title: yuyuText("This project’s key hasn’t arrived"), text: waysToKeys)
  }
}

private struct TryAgainButton: View {
  @Environment(AppModel.self) private var app
  @State private var isTrying = false

  var body: some View {
    WideButton(title: yuyuText("Try again"), icon: .refresh) {
      isTrying = true
      Task {
        await app.teams.refresh()
        isTrying = false
      }
    }
    .disabled(isTrying)
  }
}

/// Has another key made in place of one that does not open.
struct NewKeyButton: View {
  let team: TeamDetail
  /// The projects whose key it is, or nil for the key of the team itself.
  let projects: [String?]
  @Environment(AppModel.self) private var app
  @State private var isBusy = false
  @State private var obstacle: TeamObstacle?

  var body: some View {
    WideButton(title: yuyuText("Update team keys"), icon: .refresh, kind: .primary) {
      (isBusy, obstacle) = (true, nil)
      Task {
        for project in projects where obstacle == nil {
          do throws(TeamObstacle) {
            try await app.teams.run { [team = team.id] (sync) async throws(TeamObstacle) in
              try await sync.replaceKey(of: project, in: team)
            }
          } catch { obstacle = error }
        }
        isBusy = false
      }
    }
    .disabled(isBusy || team.isRestoring || team.requiresUpdate)
    if let obstacle, obstacle != .updateRequired { TeamStepNote(text: note(on: obstacle), ink: Palette.danger) }
  }

  private func note(on obstacle: TeamObstacle) -> String {
    obstacle == .tooOften
      ? yuyuText("Updated too often. Try again later.")
      : obstacle.note(
        server: app.activeInstance.nameInText,
        whileUpdating: yuyuText("You can read, but not change anything yet. It usually takes a few minutes."),
        hosted: app.activeInstance.isOfficial)
  }
}

private struct TeamKeyCard: View {
  let team: TeamDetail
  let project: TeamProject

  var body: some View {
    let words = team.words(for: project.key)
    TeamCard(icon: .key, title: words.title, text: words.text) {
      if project.key == .damaged {
        NewKeyButton(team: team, projects: [project.id])
      } else if !team.requiresUpdate { TryAgainButton() }
    }
  }
}

/// The projects nothing is known of but that they wait for their key.
private struct TeamKeyPage: View {
  let team: TeamDetail
  let key: TeamProject.Key
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let words = team.words(for: key)
    let projects = team.projects.filter { $0.name == nil && $0.key == key }
    StartPage(floating: true) {
      StartCenterHead(title: Text(verbatim: words.title), detail: words.text.map { Text(verbatim: $0) }) {
        Tile(icon: .key, size: .large)
      }
    } actions: {
      if key == .damaged {
        NewKeyButton(team: team, projects: projects.map(\.id))
      } else if !team.requiresUpdate { TryAgainButton() }
    }
    .navigationBarTitleDisplayMode(.inline)
    .onChange(of: projects.isEmpty) { if projects.isEmpty { dismiss() } }
  }
}

// MARK: - Its people

private struct TeamMembersPage: View {
  let team: TeamDetail

  var body: some View {
    Form {
      TeamHoldup(team: team)
      if !team.requiresUpdate, !team.waiting.isEmpty {
        Section {
          ForEach(team.waiting) { device in
            TimelineView(.periodic(from: .now, by: 30)) { context in
              HStack(spacing: 12) {
                TeamDeviceMark(team: team, device: device, size: 30)
                TeamLine {
                  VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: team.title(of: device)).foregroundStyle(Palette.ink)
                    Text(verbatim: team.note(on: device, now: context.date))
                      .font(Typography.facts)
                      .foregroundStyle(Palette.ink3)
                  }
                } trail: {
                  TeamApproveButton(team: team, device: device)
                }
              }
              .accessibilityElement(children: .combine)
            }
          }
        } header: {
          CountedHeader(title: Text("Waiting for device approval", tableName: "Yuyu"), count: team.waiting.count)
        }
      }
      Section {
        ForEach(team.people) { person in
          PersonRow(team: team, account: person.id, note: note(on: person)) {
            if let badge = person.role.badge { Pill(Text(verbatim: badge)) }
          }
        }
      } header: {
        CountedHeader(title: Text("Team members", tableName: "Yuyu"), count: team.people.count)
      } footer: {
        FormFootnoteMark {
          Text("Invite people, change roles, suspend or remove on a computer or on the web.", tableName: "Yuyu")
        }
      }
      TeamLeaveSection(team: team)
    }
    .formPage(Text("Members & approvals", tableName: "Yuyu"), subtitle: Text(verbatim: team.title))
  }

  private func note(on person: TeamPerson) -> String {
    let standing =
      switch person.standing {
      case .active: yuyuText("\(person.devices) devices")
      case .withoutDevice: yuyuText("Needs device check")
      case .suspended: yuyuText("Suspended")
      }
    return person.isMe ? "\(String(localized: "You")) · \(standing)" : standing
  }
}

// MARK: - Its skills and prompts

private struct TeamResourceLink: View {
  let team: TeamDetail
  let resource: TeamResource
  let note: String
  var from: String?

  var body: some View {
    NavigationLink(value: AppRoute.team(TeamRoute(team: team.id, page: .resource(resource.id, from: from)))) {
      TwoLineLabel(title: Text(verbatim: resource.title), note: Text(verbatim: note), icon: resource.icon)
    }
  }
}

private struct TeamResourcesPage: View {
  let team: TeamDetail

  var body: some View {
    let resources = team.newestResources
    Form {
      Section {
        ForEach(resources) {
          TeamResourceLink(team: team, resource: $0, note: "\($0.facts) · \($0.scope)")
        }
        if resources.isEmpty {
          if team.readAt != nil, !team.lacksOlderContent {
            EmptyLine(text: yuyuText("No resources published in this scope yet."))
          } else if team.isComing, !team.lacksOlderContent {
            FormLoadingRow()
          }
        }
        if team.lacksOlderContent {
          TeamRemark(
            icon: .clock, title: yuyuText("Older content is still filling in"),
            text: yuyuText("It continues while your computer or a teammate’s device is online."))
        }
      }
    }
    .formPage(Text("Team resources", tableName: "Yuyu"), subtitle: Text(verbatim: team.title))
  }
}

/// The text of a skill or a prompt and what was said of its version, to read and to copy.
private struct TeamResourcePage: View {
  private struct ReadKey: Equatable {
    let readAt: Date?
    let retry: Int
  }

  let route: TeamRoute
  @Environment(AppModel.self) private var app
  @State private var shown: TeamResourceRead?

  private var current: TeamDetail? {
    guard app.paths[.home]?.contains(.team(route)) == true else { return nil }
    return app.teams.team(route.team)
  }

  var body: some View {
    let team = current
    let resource = route.resource(in: team)
    let text = shown?.text(in: team)
    Group {
      if let text {
        ReadingText(summary: resource?.summary, text: text).ignoresSafeArea(edges: .bottom)
      } else if shown == nil, resource != nil {
        DotMatrix(phase: .chase, size: 18, tint: Palette.ink3).accessibilityLabel(Text("Loading"))
      } else {
        ContentUnavailableView(
          verbatim: yuyuText("This text isn’t on this phone yet."), image: resource?.icon ?? .text)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Palette.app.ignoresSafeArea())
    .yuyuNavigationTitle(
      Text(verbatim: resource?.title ?? team?.title ?? ""),
      subtitle: resource.map { Text(verbatim: "\($0.facts) · \($0.scope)") }
    )
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if shown?.copyableText(in: team) != nil {
        ToolbarItem(placement: .topBarTrailing) { CopyTextButton { shown?.copyableText(in: current) } }
      }
    }
    // Another look at the team may bring a text that was not here.
    .task(id: resource == nil ? nil : ReadKey(readAt: team?.readAt, retry: app.teams.resourceRetry)) {
      guard text == nil, let resource else { return }
      let result = await app.teams.text(of: resource.id, in: route.team)
      guard !Task.isCancelled else { return }
      shown = TeamResourceRead(route, text: result, in: current)
    }
    .onChange(of: resource == nil) { if resource == nil { shown = nil } }
    .onDisappear { shown = nil }
  }
}

private struct CopyTextButton: View {
  let text: () -> String?
  @State private var copied = false
  @State private var revision = 0

  var body: some View {
    Button {
      guard let text = text() else { return }
      UIPasteboard.general.string = text
      copied = true
      revision += 1
      Task { [revision] in
        try? await Task.sleep(for: .seconds(2))
        if self.revision == revision { copied = false }
      }
    } label: {
      Label(copied ? "Copied" : "Copy", image: copied ? .check : .copy)
    }
  }
}

/// A text of any length as it was written, which scrolls and can be selected.
private struct ReadingText: UIViewRepresentable {
  let summary: String?
  let text: String

  func makeUIView(context: Context) -> UITextView {
    let view = UITextView()
    view.isEditable = false
    view.backgroundColor = .clear
    view.alwaysBounceVertical = true
    view.textContainer.lineFragmentPadding = 0
    view.textContainerInset = UIEdgeInsets(top: 12, left: 20, bottom: 32, right: 20)
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let written = written
    if view.attributedText != written { view.attributedText = written }
  }

  static func dismantleUIView(_ view: UITextView, coordinator: ()) {
    view.isSelectable = false
    view.text = nil
  }

  private var written: NSAttributedString {
    let whole = NSMutableAttributedString()
    func add(_ text: String, _ style: UIFont.TextStyle, _ ink: Color, after: CGFloat, isBold: Bool = false) {
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = 3
      var font = Typography.preferred(style)
      if isBold, let bold = font.fontDescriptor.withSymbolicTraits(.traitBold) {
        font = UIFont(descriptor: bold, size: 0)
      }
      let part = NSMutableAttributedString(
        string: text + "\n", attributes: [.font: font, .foregroundColor: UIColor(ink), .paragraphStyle: paragraph])
      let end = paragraph.mutableCopy() as! NSMutableParagraphStyle
      end.paragraphSpacing = after
      part.addAttribute(
        .paragraphStyle, value: end,
        range: (part.string as NSString).paragraphRange(for: NSRange(location: part.length - 1, length: 0)))
      whole.append(part)
    }
    if let summary, !summary.isEmpty {
      add(yuyuText("Summary"), .footnote, Palette.ink3, after: 4, isBold: true)
      add(summary, .callout, Palette.ink, after: 18)
      add(yuyuText("Content"), .footnote, Palette.ink3, after: 4, isBold: true)
    }
    add(text, .callout, Palette.ink, after: 0)
    return whole
  }
}

// MARK: - The user's devices

/// Why nothing can be let in or taken out for now, over the buttons for that.
private struct TeamHoldup: View {
  @Environment(AppModel.self) private var app
  let team: TeamDetail

  var body: some View {
    if team.standing != .updateRequired, let holdup = team.holdup(hosted: app.activeInstance.isOfficial) {
      Section {
        TeamRemark(icon: team.pause == nil ? .serverStack : .alert, title: holdup.title, text: holdup.text ?? "")
      }
    }
  }
}

private struct TeamDevicesPage: View {
  let team: TeamDetail
  @Environment(AppModel.self) private var app
  @State private var removal = TeamRemoval()
  @State private var question: TeamQuestion?

  var body: some View {
    let others = team.devices.filter { !$0.isThis }
    let read = team.notices.filter(\.isRead)
    Form {
      TeamHoldup(team: team)
      if let this = team.devices.first(where: \.isThis) {
        Section {
          TeamLine {
            TwoLineLabel(
              title: Text("This phone", tableName: "Yuyu"), note: Text(verbatim: this.approved), icon: .phone)
          } trail: {
            Pill(Text("Approved device", tableName: "Yuyu"), tone: .ok)
          }
          .accessibilityElement(children: .combine)
          link(.device(this.id)) {
            Label {
              VStack(alignment: .leading, spacing: 1) {
                Text("Device fingerprint", tableName: "Yuyu")
                Text(verbatim: this.fingerprintStart).font(Typography.mono(13, relativeTo: .footnote))
                  .foregroundStyle(Palette.ink3)
                  .accessibilityHidden(true)
              }
            } icon: {
              Image(icon: .fingerprint)
            }
          }
          if let since = team.updatingSince {
            TeamUpdateRemark(since: since, isTheirs: team.role == .owner)
          } else if team.isComing {
            Label {
              Text("All device keys are up to date.", tableName: "Yuyu")
            } icon: {
              Image(icon: .key)
            }
          }
        } header: {
          Text("This phone", tableName: "Yuyu")
        }
        Section {
          Button {
            app.approve(nil, in: team.id)
          } label: {
            ChevronRow {
              Label {
                Text("Scan to approve a device", tableName: "Yuyu").fontWeight(.medium)
              } icon: {
                Image(icon: .scan)
              }
              .labelStyle(TintedLabelStyle())
            }
          }
          .disabled(team.holdup(hosted: app.activeInstance.isOfficial) != nil)
        }
      }
      Section {
        ForEach(others) { row(for: $0) }
        if others.isEmpty {
          VStack(alignment: .leading, spacing: 1) {
            Text("No other devices", tableName: "Yuyu").foregroundStyle(Palette.ink)
            Text("Approve one more, so losing this phone won’t lock you out.", tableName: "Yuyu")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
          }
          .accessibilityElement(children: .combine)
        }
      } header: {
        let title = Text("My other devices", tableName: "Yuyu")
        if others.isEmpty { title } else { CountedHeader(title: title, count: others.count) }
      } footer: {
        if let note = removal.note(server: app.activeInstance.nameInText, hosted: app.activeInstance.isOfficial) {
          FormFootnoteMark { TeamStepNote(text: note, ink: Palette.danger) }
        }
        if !others.isEmpty {
          FormFootnoteMark { Text("Lost a phone? Revoke it here and it gets nothing new.", tableName: "Yuyu") }
        }
        FormFootnoteMark { Text("Use a computer for recovery codes and ownership transfer.", tableName: "Yuyu") }
      }
      if !read.isEmpty {
        Section {
          ForEach(read) { notice in
            TwoLineLabel(
              title: Text(verbatim: notice.title(in: team, hosted: app.activeInstance.isOfficial)),
              note: Text(verbatim: notice.text(in: team, hosted: app.activeInstance.isOfficial)),
              icon: notice.icon
            )
            .accessibilityElement(children: .combine)
          }
        } header: {
          Text("Earlier notices", tableName: "Yuyu")
        }
      }
    }
    .formPage(Text("Devices & security", tableName: "Yuyu"), subtitle: Text(verbatim: team.title))
    .teamQuestion($question)
    .onDisappear { removal.close() }
  }

  private func row(for device: TeamOwnDevice) -> some View {
    TeamLine {
      TwoLineLabel(title: Text(verbatim: device.kind.name), note: Text(verbatim: device.line), icon: device.kind.icon)
        .contentShape(Rectangle())
        .onTapGesture { app.open(.team(TeamRoute(team: team.id, page: .device(device.id)))) }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    } trail: {
      if device.standing != .leaving {
        Button {
          ask(about: device)
        } label: {
          Text("Revoke", tableName: "Yuyu")
        }
        .buttonStyle(.danger(.small, pill: true))
        .disabled(removal.isBusy || team.holdup(hosted: app.activeInstance.isOfficial) != nil)
      }
    }
  }

  private func ask(about device: TeamOwnDevice) {
    question = TeamQuestion(
      title: device.kind == .phone ? yuyuText("team.revoke.title.phone") : yuyuText("team.revoke.title.computer"),
      text: yuyuText(
        "It gets nothing new, and clears what it saved as soon as it’s online. Team keys update on their own. If you find it, approve it again."
      ),
      action: yuyuText("Revoke")
    ) {
      Task {
        guard await removal.revoke([device.id], in: team.id, teams: app.teams),
          let other = app.teams.alsoIn(device.kind, besides: team.id)
        else { return }
        question = TeamQuestion(
          title: yuyuText("Revoked"),
          text: device.kind == .phone
            ? yuyuText("You’re also in \(other.title). Revoke this phone there too.")
            : yuyuText("You’re also in \(other.title). Revoke this computer there too."),
          action: yuyuText("Go to \(other.title)"), kind: .primary, cancel: yuyuText("Done")
        ) { app.openTeamDevices(other.id) }
      }
    }
  }

  private func link<Label: View>(_ page: TeamRoute.Page, @ViewBuilder label: () -> Label) -> some View {
    NavigationLink(value: AppRoute.team(TeamRoute(team: team.id, page: page)), label: label)
  }
}

/// A device of the user's: its whole fingerprint, and who let it in when. This phone can be taken out here.
private struct TeamDevicePage: View {
  let team: TeamDetail
  let device: TeamOwnDevice
  @Environment(AppModel.self) private var app
  @State private var removal = TeamRemoval()
  @State private var question: TeamQuestion?

  var body: some View {
    Form {
      Section {
        TeamFingerprint(text: device.fingerprint, size: 17).padding(.vertical, 4)
      } header: {
        Text("Device fingerprint", tableName: "Yuyu")
      } footer: {
        FormFootnoteMark { Text(verbatim: approval) }
      }
      if device.isThis {
        TeamHoldup(team: team)
        Section {
          DestructiveRow(title: Text("Revoke this phone", tableName: "Yuyu")) { ask() }
            .disabled(removal.isBusy || team.holdup(hosted: app.activeInstance.isOfficial) != nil)
        } footer: {
          if let note = removal.note(server: app.activeInstance.nameInText, hosted: app.activeInstance.isOfficial) {
            FormFootnoteMark { TeamStepNote(text: note, ink: Palette.danger) }
          }
        }
      }
    }
    .formPage(
      device.isThis ? Text("This phone", tableName: "Yuyu") : Text(verbatim: device.model ?? device.kind.name),
      subtitle: Text(verbatim: team.title)
    )
    .teamQuestion($question)
    .onDisappear { removal.close() }
  }

  /// The page is gone once this phone is out, and the team's home says what became of it.
  private func ask() {
    let isLast = !team.devices.contains { !$0.isThis && $0.standing == .active }
    question = TeamQuestion(
      title: isLast ? yuyuText("This is your last approved device") : yuyuText("team.revoke.title.phone"),
      text: isLast ? lastWords : ownWords,
      action: isLast ? yuyuText("Revoke anyway") : yuyuText("Revoke")
    ) {
      Task { _ = await removal.revoke([device.id], in: team.id, teams: app.teams) }
    }
  }

  private var ownWords: String {
    yuyuText(
      "The team keys and what it saved are cleared from this phone, and team keys update on their own. To use it again, approve it once more."
    )
  }

  private var lastWords: String {
    team.role == .owner
      ? yuyuText(
        "After this, you’ll need the team recovery code to get back in. Make sure you have it.")
      : yuyuText("After this, you’ll need the owner or an admin to check a security code with you.")
  }

  private var approval: String {
    guard let by = device.approvedBy else { return device.approved }
    return
      "\(device.approved) · \(yuyuText("Approved by \(team.listedName(of: by, hosted: app.activeInstance.isOfficial))"))"
  }
}

extension TeamOwnDevice {
  /// "Approved Dec 18".
  var approved: String { yuyuText("Approved \(approvedAt.teamDay)") }

  /// "MacBook Pro · Approved Dec 3".
  fileprivate var line: String {
    [model, standing == .leaving ? yuyuText("Revoking…") : approved].compactMap(\.self).joined(separator: " · ")
  }

  fileprivate var fingerprintStart: String { fingerprint.split(separator: " ").prefix(3).joined(separator: " ") + "…" }
}
