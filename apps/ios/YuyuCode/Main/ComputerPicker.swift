import SwiftUI
import YuyuKit

extension AppModel {
  /// Shows one computer's lists in every tab, or every computer's with nil, which is remembered as
  /// a choice of its own. A computer that needs a Kettu update also opens its page, where the
  /// update is.
  func pickComputer(_ id: String?) {
    teams.close()
    if hostFilter != id { withAnimation(.snappy) { hostFilter = id } }
    if let id, host(id)?.needsKettuUpdate == true { open(.host(id)) }
  }

  /// How many things wait for you on each computer, as the bar over the tabs counts them.
  var waitingByComputer: [String: Int] { requests.digest(in: self).byComputer }

  /// The chosen computer as the picker checks it, nil for All.
  var pickedComputer: String? {
    hostFilter.flatMap { id in hosts.contains { $0.id == id } ? id : nil }
  }
}

extension HostModel {
  /// The computer closed the connection because its Kettu is older than this iPhone speaks.
  var needsKettuUpdate: Bool { closing == .updateHost && state != .connected }

  /// How this iPhone reaches the computer, as the computer picker says it: "Local network",
  /// "Official relay · Tokyo", "Your relay", "Reconnecting · 2 min", "Offline since yesterday, 22:14".
  func pickerConnection(at now: Date = .now) -> String {
    if needsKettuUpdate { return String(localized: "Update Kettu to connect") }
    if state != .connected && isRestartingForUpdate { return String(localized: "Restarting to install update…") }
    switch signal {
    case .online:
      switch reach {
      case .direct?: return String(localized: "Local network")
      case .relay(_, _, _, true)?:
        return String(localized: "Your relay")
      case .relay(let origin, let region, let regionNames, false)?:
        if let main = app?.account.services.relay,
          let sponsor = app?.account.regionStatus.sponsorLabel(origin, main: main, region: region, names: regionNames)
        {
          return sponsor
        }
        if let label = officialRelayRegionLabel(for: origin, region: region, regionNames: regionNames) {
          return String(localized: "Official relay · \(label)")
        }
        return String(localized: "Official relay")
      default: return HostSignal.online.name
      }
    case .connecting: return String(localized: "Connecting…")
    case .reconnecting:
      // `cachedAt` is when the connection dropped while the lists are not live.
      guard let since = cachedAt, now.timeIntervalSince(since) >= 60 else { return String(localized: "Reconnecting") }
      let minutes = Int(now.timeIntervalSince(since) / 60)
      return [String(localized: "Reconnecting"), String(localized: "\(minutes) min")].joined(separator: " · ")
    case .failed: return closing?.notice ?? String(localized: "Can't connect")
    case .offline:
      let since: Date? = if case .hostOffline(let date?) = state { date } else { cachedAt }
      guard let since else { return String(localized: "Offline") }
      return String(localized: "Offline since \(Self.seen(since))")
    }
  }
}

/// A computer's state as the picker marks it: its connection mark, or a still amber dot while it
/// needs a Kettu update before this iPhone can connect.
struct ComputerDot: View {
  let host: HostModel
  var size: CGFloat = 7

  var body: some View {
    if host.needsKettuUpdate {
      Circle().fill(Palette.limitWarn).frame(width: size, height: size).accessibilityHidden(true)
    } else {
      ConnectionMark(signal: host.signal, size: size)
    }
  }
}

/// The computer switcher beside the account: a capsule that says All, or the chosen computer's
/// mark, name and state. A tap brings up the drawer with how busy each computer is; a long press
/// opens a short menu of them.
struct ComputerScope: View {
  private enum Face { case full, name, truncated, icon }
  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var textSize

  /// Not grown with the largest text sizes, where nothing but an ellipsis would be left of a name.
  private var nameFont: Font {
    textSize.isAccessibilitySize
      ? .system(size: 16, weight: .medium)
      : Typography.scaled(16, .medium, relativeTo: .callout)
  }

  var body: some View {
    let host = app.hostFilter.flatMap(app.host) ?? (app.hosts.count == 1 ? app.hosts.first : nil)
    let server = app.activeInstance.isPrivate ? app.activeInstance.displayTitle : nil
    PopButton(items: menu, primary: { app.pickingComputer = true }) {
      ViewThatFits(in: .horizontal) {
        label(.full, host: host, server: server)
        label(.name, host: host, server: server)
        label(.truncated, host: host, server: server)
        label(.icon, host: host, server: server)
      }
      .contentShape(Capsule())
      .yuyuGlass(in: Capsule(), interactive: true)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(app.teamInstancesEnabled ? Text("Computers & teams", tableName: "Yuyu") : Text("Computers"))
    .accessibilityValue(
      (app.teams.shown?.title ?? host?.displayName ?? server).map { Text(verbatim: $0) } ?? Text("All computers"))
  }

  private func name(_ title: String, face: Face) -> some View {
    // ViewThatFits measures the ideal width. Reserve a readable prefix before falling back to the icon.
    let minimum: CGFloat? = face == .truncated ? 44 : nil
    return Text(verbatim: title).font(nameFont).lineLimit(1).truncationMode(.tail)
      .frame(minWidth: minimum, idealWidth: minimum, alignment: .leading)
  }

  private func label(_ face: Face, host: HostModel?, server: String?) -> some View {
    let compact = face == .icon
    return HStack(spacing: 7) {
      if compact {
        if app.teams.shown != nil {
          Image(icon: .users).font(Typography.icon(18))
        } else if let host {
          HostIcon(host.info, size: 18, relativeTo: .subheadline)
        } else {
          Image(icon: server == nil ? .layers : .serverStack).font(Typography.icon(18))
        }
      } else if let team = app.teams.shown {
        Image(icon: .users).font(Typography.icon(17)).fixedSize()
        name(team.title, face: face)
        if face != .truncated {
          Text(verbatim: app.activeInstance.displayTitle)
            .font(textSize.isAccessibilitySize ? .system(size: 12) : Typography.scaled(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
            .truncationMode(.tail)
        }
      } else if let host {
        HostIcon(host.info, size: 16, relativeTo: .subheadline)
          .opacity(host.signal == .offline ? 0.45 : 1)
          .fixedSize()
        name(host.displayName, face: face)
        ComputerDot(host: host, size: 7).fixedSize()
      } else if let server {
        Image(icon: .serverStack).font(Typography.icon(17)).fixedSize()
        name(server, face: face)
      } else {
        Image(icon: .layers).font(Typography.icon(18)).fixedSize()
        Text("All").lineLimit(1).fixedSize()
      }
      if face == .full {
        Image(icon: .unfoldMore).font(Typography.icon(14)).foregroundStyle(Palette.ink3).fixedSize()
      }
    }
    .font(Typography.scaled(16, .medium, relativeTo: .callout))
    .foregroundStyle(Palette.ink)
    .padding(.leading, compact ? 0 : 13)
    .padding(.trailing, compact ? 0 : 11)
    .frame(width: compact ? 44 : nil, height: 44)
  }

  private func menu() -> [PopItem] {
    let inTeam = app.teams.shown != nil
    let picked = inTeam ? "" : app.pickedComputer
    let waiting = app.waitingByComputer
    var items: [PopItem] = []
    if app.hosts.count > 1 {
      items.append(
        .row(String(localized: "All computers"), icon: .layers, on: !inTeam && picked == nil) {
          app.pickComputer(nil)
        })
      items.append(.line)
    }
    for host in app.hosts {
      let needs = waiting[host.id] ?? 0
      items.append(
        .row(
          host.displayName, art: HostIcon(host.info, size: 17, relativeTo: .callout),
          value: host.signal == .offline
            ? String(localized: "Offline") : needs > 0 ? String(localized: "\(needs) need you") : nil,
          tone: host.signal != .offline && needs > 0 ? Palette.att : Palette.ink3, on: picked == host.id
        ) { app.pickComputer(host.id) })
    }
    if app.teamInstancesEnabled {
      if !app.ownComputers.isEmpty {
        if !items.isEmpty { items.append(.line) }
        for computer in app.ownComputers {
          items.append(
            .row(
              computer.name, art: HostIcon(computer.info, size: 17, relativeTo: .callout),
              value: app.ownComputersNote, disabled: !app.canUseOwnComputers
            ) {
              app.useServer(ServerInstance.officialId, computer: computer.id)
            })
        }
      }
      if !items.isEmpty { items.append(.line) }
      items.append(.head(String(localized: "Teams", table: "Yuyu")))
      for server in app.instances {
        let teams = app.teams.on(server)
        if teams.isEmpty && !server.isOfficial {
          items.append(
            .row(
              server.name, icon: .serverStack, value: app.serverStatus(server),
              on: !inTeam && server.id == app.activeInstance.id
            ) {
              app.useServer(server.id)
            })
        }
        for team in teams {
          items.append(
            .row(
              team.title, icon: .users, value: TeamPickerLabel.line(team, on: server),
              on: app.teams.isShown(team, on: server)
            ) {
              app.teams.open(team.id, on: server)
            })
        }
      }
      items.append(
        .row(String(localized: "Join with invite link…", table: "Yuyu"), icon: .link) {
          app.openInvite()
        })
      if app.companyServersEnabled {
        items.append(
          .row(
            String(localized: "Add company server menu", defaultValue: "Add company server…", table: "Yuyu"),
            icon: .plus, value: app.addServerNote, disabled: app.addServerNote != nil
          ) {
            AddServerFlow.open(in: app)
          })
      }
    }
    if !items.isEmpty { items.append(.line) }
    items.append(
      .row(
        String(localized: "Add a computer…"), icon: .plus, value: app.addComputerNote,
        disabled: app.addComputerNote != nil
      ) {
        app.open(.addComputer)
      })
    return items
  }
}

/// Every computer with how it is reached, what runs and waits there and how busy it is; pulled up
/// it says more. A tap shows that computer's lists in every tab. What the list on Home shows and
/// adding a computer stand at the top.
struct ComputerDrawer: View {
  @Environment(AppModel.self) private var app
  @Environment(\.putAway) private var putAway
  @State private var pulledUp = false
  @State private var draggingHost: String?
  @State private var pressedHost: String?

  private var several: Bool { app.hosts.count > 1 }

  var body: some View {
    let hosts = app.hosts
    let picked = app.pickedComputer
    let inTeam = app.teams.shown != nil
    let waiting = app.waitingByComputer
    let full = pulledUp || !several
    VStack(spacing: 0) {
      DrawerBar(
        title: app.teamInstancesEnabled ? Text("Computers & teams", tableName: "Yuyu") : Text("Computers")
      ) {
        GlassGroup {
          PopButton(items: { HomeViewMenu.items(app, leave: putAway) }) { GlassGroupIcon(.sliders) }
            .accessibilityLabel("View options")
          Button {
            go(to: .addComputer)
          } label: {
            GlassGroupIcon(.plus)
          }
          .accessibilityLabel("Add a computer")
          .disabled(app.addComputerNote != nil)
        }
      }
      DrawerScroll {
        VStack(spacing: 10) {
          if several {
            card {
              choice(nil, on: picked == nil && !inTeam) {
                all(hosts, needs: waiting.values.reduce(0, +), on: picked == nil && !inTeam)
              }
            }
          }
          if !hosts.isEmpty {
            card {
              ForEach(hosts) { host in
                if host.id != hosts.first?.id {
                  Palette.line.frame(height: 0.5).padding(.leading, 48)
                }
                if several {
                  ComputerDrawerRow(
                    host: host, needs: waiting[host.id] ?? 0, on: picked == host.id && !inTeam, full: full
                  )
                  .background(pressedHost == host.id ? Palette.hover : .clear)
                  .opacity(draggingHost == host.id ? 0.5 : 1)
                  .contentShape(Rectangle())
                  .overlay {
                    DirectDragReorder(
                      scope: "drawer.computer",
                      id: host.id,
                      enabled: true,
                      cornerRadius: 16,
                      onPressChange: { pressed in
                        if pressed {
                          pressedHost = host.id
                        } else if pressedHost == host.id {
                          pressedHost = nil
                        }
                      },
                      onDragging: { active in
                        withAnimation(.snappy(duration: 0.2)) {
                          if active {
                            draggingHost = host.id
                          } else if draggingHost == host.id {
                            draggingHost = nil
                          }
                        }
                      },
                      onTap: {
                        putAway()
                        app.pickComputer(host.id)
                      },
                      contextMenu: { drawerOrderMenu(host) }
                    ) { source in
                      withAnimation(.snappy(duration: 0.2)) {
                        app.moveHost(source, to: host.id)
                      }
                    }
                  }
                  .accessibilityAddTraits(picked == host.id && !inTeam ? [.isButton, .isSelected] : .isButton)
                  .accessibilityAction {
                    putAway()
                    app.pickComputer(host.id)
                  }
                  .accessibilityActions {
                    if let index = app.hosts.firstIndex(where: { $0.id == host.id }) {
                      if index > 0 {
                        Button("Move up") {
                          withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index - 1) }
                        }
                      }
                      if index < app.hosts.count - 1 {
                        Button("Move down") {
                          withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index + 2) }
                        }
                      }
                    }
                  }
                } else {
                  choice(host.id, on: false) {
                    ComputerDrawerRow(
                      host: host, needs: waiting[host.id] ?? 0, on: false, full: full)
                  }
                  .contextMenu { order(host) }
                }
              }
            }
          }
          if app.teamInstancesEnabled {
            if app.activeInstance.isPrivate { ownComputersCard }
            teamsSection
          }
          if several {
            Text("Hold and drag to set the order they appear in.")
              .font(Typography.facts).foregroundStyle(Palette.ink3)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 16)
          } else {
            if !hosts.isEmpty {
              Text("Add another computer to see its sessions here too.")
                .font(Typography.facts).foregroundStyle(Palette.ink3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
            }
            card {
              Button {
                go(to: .addComputer)
              } label: {
                HStack(spacing: 12) {
                  Image(icon: .plus).font(Typography.icon(18)).frame(width: 20)
                  Text("Add a computer").font(Typography.scaled(16, relativeTo: .callout))
                  Spacer(minLength: 0)
                }
                .foregroundStyle(Palette.control)
                .padding(.horizontal, 16)
                .frame(minHeight: 48)
                .contentShape(Rectangle())
              }
              .buttonStyle(RowPressStyle())
              .disabled(app.addComputerNote != nil)
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
      }
    }
    .onAppear { if app.teamInstancesEnabled { app.teams.restart() } }
    .animation(.snappy, value: full)
    .drawerHeight(size(hosts), pulledUp: $pulledUp, dragLocked: draggingHost != nil)
  }

  /// Half shows every computer's meters, or as many as fit; pulled up it says more about each.
  private func size(_ hosts: [HostModel]) -> DrawerHeight {
    guard several else { return .fit }
    let bottom: CGFloat = 70
    let measured = hosts.count { $0.state.isConnected && $0.load.offered }
    let plain = CGFloat(hosts.count - measured) * 59
    let teamsExtra: CGFloat = app.teamInstancesEnabled ? 220 : 0
    let half = 72 + 66 + CGFloat(measured) * 93 + plain + bottom + teamsExtra
    let tall = 72 + 66 + CGFloat(measured) * 133 + plain + bottom + teamsExtra
    return .half(min(half, 520), tall: tall)
  }

  private func card<C: View>(@ViewBuilder _ content: () -> C) -> some View {
    VStack(spacing: 0) { content() }
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
      .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
  }

  /// The user's own computers while a company server is in use: a tap goes back to one.
  private var ownComputersCard: some View {
    card {
      ForEach(app.ownComputers) { computer in
        if computer.id != app.ownComputers.first?.id {
          Palette.line.frame(height: 0.5).padding(.leading, 48)
        }
        Button {
          putAway()
          app.useServer(ServerInstance.officialId, computer: computer.id)
        } label: {
          HStack(spacing: 12) {
            HostIcon(computer.info, size: 20, relativeTo: .callout).foregroundStyle(Palette.ink).frame(width: 20)
            PickerLines(title: computer.name, note: app.ownComputersNote)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .frame(minHeight: 48)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .disabled(!app.canUseOwnComputers)
      }
      if app.ownComputers.isEmpty {
        Button {
          putAway()
          app.useOwnComputers()
        } label: {
          HStack(spacing: 12) {
            Image(icon: .computer).font(Typography.icon(19)).foregroundStyle(Palette.ink).frame(width: 20)
            PickerLines(
              title: CompanyAction.personal.title, note: app.canUseOwnComputers ? nil : app.ownComputersNote)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 10)
          .frame(minHeight: 48)
          .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .disabled(!app.canUseOwnComputers)
      }
    }
  }

  /// The teams of every server, each a tap away, whatever state it is in: its home says what that is. A server
  /// without teams stands for itself.
  private var teamsSection: some View {
    let inTeam = app.teams.shown != nil
    return VStack(alignment: .leading, spacing: 6) {
      Text("Teams", tableName: "Yuyu")
        .font(Typography.section)
        .foregroundStyle(Palette.ink3)
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .accessibilityAddTraits(.isHeader)
      card {
        VStack(spacing: 0) {
          ForEach(app.instances) { server in
            let teams = app.teams.on(server)
            if teams.isEmpty && !server.isOfficial {
              place(on: !inTeam && server.id == app.activeInstance.id) {
                app.useServer(server.id)
              } label: {
                HStack(spacing: 12) {
                  Image(icon: .serverStack).font(Typography.icon(19)).foregroundStyle(Palette.ink).frame(width: 20)
                  PickerLines(title: server.name, note: app.serverStatus(server))
                }
              }
              Palette.line.frame(height: 0.5).padding(.leading, 48)
            }
            ForEach(teams) { team in
              place(on: app.teams.isShown(team, on: server)) {
                app.teams.open(team.id, on: server)
              } label: {
                TeamPickerLabel(team: team, server: server)
              }
              Palette.line.frame(height: 0.5).padding(.leading, 48)
            }
          }
          Button {
            putAway()
            app.openInvite()
          } label: {
            HStack(spacing: 12) {
              Image(icon: .link).font(Typography.icon(18)).frame(width: 20)
              Text("Join with invite link…", tableName: "Yuyu")
                .font(Typography.scaled(16, .medium, relativeTo: .callout))
              Spacer(minLength: 0)
            }
            .foregroundStyle(Palette.control)
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
          }
          .buttonStyle(RowPressStyle())
          if app.companyServersEnabled {
            Palette.line.frame(height: 0.5).padding(.leading, 48)
            Button {
              putAway()
              AddServerFlow.open(in: app)
            } label: {
              HStack(spacing: 12) {
                Image(icon: .plus).font(Typography.icon(18)).frame(width: 20)
                Text(
                  LocalizedStringResource("Add company server menu", defaultValue: "Add company server…", table: "Yuyu")
                    .shown
                )
                .font(Typography.scaled(16, .medium, relativeTo: .callout))
                Spacer(minLength: 0)
              }
              .foregroundStyle(Palette.control)
              .padding(.horizontal, 16)
              .frame(minHeight: 48)
              .contentShape(Rectangle())
            }
            .buttonStyle(RowPressStyle())
            .disabled(app.addServerNote != nil)
          }
        }
      }
      if let note = (app.companyServersEnabled ? app.addServerNote : nil) ?? app.addComputerNote {
        Text(verbatim: note)
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
      }
    }
  }

  /// A team or a server to go to, with the check on the one that shows.
  private func place<Content: View>(
    on: Bool, action: @escaping () -> Void, @ViewBuilder label: () -> Content
  ) -> some View {
    Button {
      putAway()
      action()
    } label: {
      HStack(spacing: 10) {
        label().frame(maxWidth: .infinity, alignment: .leading)
        if on {
          Image(icon: .check)
            .font(Typography.icon(17, .semibold))
            .foregroundStyle(Palette.control)
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
    }
    .buttonStyle(RowPressStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func choice<L: View>(_ id: String?, on: Bool, @ViewBuilder label: () -> L) -> some View {
    Button {
      putAway()
      app.pickComputer(id)
    } label: {
      label().contentShape(Rectangle())
    }
    .buttonStyle(RowPressStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func all(_ hosts: [HostModel], needs: Int, on: Bool) -> some View {
    HStack(spacing: 12) {
      Image(icon: .layers).font(Typography.icon(19)).foregroundStyle(Palette.ink).frame(width: 20)
      VStack(alignment: .leading, spacing: 1) {
        Text("All computers").font(Typography.scaled(16, .medium, relativeTo: .callout)).foregroundStyle(Palette.ink)
        Text("\(hosts.count { $0.signal == .online }) of \(hosts.count) online")
          .font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      Spacer(minLength: 8)
      ComputerNeeds(count: needs, on: on)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 9)
  }

  @ViewBuilder private func order(_ host: HostModel) -> some View {
    if let index = app.hosts.firstIndex(where: { $0.id == host.id }) {
      if index > 0 {
        Button {
          withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index - 1) }
        } label: {
          Label("Move up", image: .arrowUp)
        }
      }
      if index < app.hosts.count - 1 {
        Button {
          withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index + 2) }
        } label: {
          Label("Move down", image: .arrowDown)
        }
      }
    }
    Button {
      go(to: .host(host.id))
    } label: {
      Label("Open \(host.displayName)", image: .laptop)
    }
  }

  private func drawerOrderMenu(_ host: HostModel) -> UIMenu {
    var actions: [UIMenuElement] = []
    if let index = app.hosts.firstIndex(where: { $0.id == host.id }) {
      var orderActions: [UIAction] = []
      if index > 0 {
        orderActions.append(
          UIAction(title: String(localized: "Move up"), image: UIImage(resource: .arrowUp)) { _ in
            withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index - 1) }
          })
      }
      if index < app.hosts.count - 1 {
        orderActions.append(
          UIAction(title: String(localized: "Move down"), image: UIImage(resource: .arrowDown)) { _ in
            withAnimation(.snappy) { app.moveHosts(from: IndexSet(integer: index), to: index + 2) }
          })
      }
      if !orderActions.isEmpty {
        actions.append(UIMenu(options: .displayInline, children: orderActions))
      }
    }
    actions.append(
      UIAction(title: String(localized: "Open \(host.displayName)"), image: UIImage(resource: .laptop)) { _ in
        go(to: .host(host.id))
      })
    return UIMenu(children: actions)
  }

  private func go(to route: AppRoute) {
    putAway()
    app.open(route)
  }
}

/// A choice's name with the small line under it.
private struct PickerLines: View {
  let title: String
  var note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(verbatim: title).foregroundStyle(Palette.ink).lineLimit(1)
      if let note { Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(2) }
    }
  }
}

/// A team in the drawer: its name, then its server and a tinted pill when something waits or stopped.
struct TeamPickerLabel: View {
  let team: TeamDetail
  let server: ServerInstance

  var body: some View {
    HStack(spacing: 12) {
      Image(icon: .users).font(Typography.icon(19)).foregroundStyle(Palette.ink).frame(width: 20)
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: team.title).foregroundStyle(Palette.ink).lineLimit(1)
        if let status = team.status, let tone = status.tone {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
              Text(verbatim: server.displayTitle).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
              Pill(Text(verbatim: status.text), tone: tone, fixed: false)
            }
            VStack(alignment: .leading, spacing: 3) {
              Text(verbatim: server.displayTitle).font(Typography.facts).foregroundStyle(Palette.ink3).lineLimit(1)
              Pill(Text(verbatim: status.text), tone: tone, lineLimit: 2, fixed: false)
            }
          }
        } else {
          Text(verbatim: Self.line(team, on: server))
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .lineLimit(2)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }

  /// "Shanque · 3 projects".
  static func line(_ team: TeamDetail, on server: ServerInstance) -> String {
    [server.displayTitle, team.status?.text].compactMap(\.self).joined(separator: " · ")
  }
}

/// A drawer's list, which scrolls once the drawer stands at its tallest.
struct DrawerScroll<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.drawerPulledUp) private var pulledUp

  var body: some View {
    ScrollView { content }
      .scrollDisabled(!pulledUp)
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.hidden)
  }
}

/// How many wait there, and the check on the chosen one.
private struct ComputerNeeds: View {
  let count: Int
  let on: Bool

  var body: some View {
    HStack(spacing: 8) {
      if count > 0 {
        Text("\(count) need you").font(Typography.scaled(15, relativeTo: .subheadline)).foregroundStyle(Palette.att)
          .lineLimit(1).fixedSize()
      }
      if on { Image(icon: .check).font(Typography.icon(17, .semibold)).foregroundStyle(Palette.control) }
    }
  }
}

/// One computer in the drawer: its name, how it is reached and what runs there, then its CPU,
/// memory and disk while it is connected.
private struct ComputerDrawerRow: View {
  let host: HostModel
  let needs: Int
  let on: Bool
  let full: Bool

  var body: some View {
    let load = host.load.shownLive?.load
    HStack(alignment: .top, spacing: 12) {
      HostIcon(host.info, size: 20, relativeTo: .callout).foregroundStyle(Palette.ink).frame(width: 20).padding(.top, 1)
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 8) {
          Text(verbatim: host.displayName).font(Typography.scaled(16, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink).lineLimit(1)
          Spacer(minLength: 8)
          ComputerNeeds(count: needs, on: on)
        }
        HStack(spacing: 6) {
          ComputerDrawerStatus(host: host)
          Spacer(minLength: 8)
          if let battery = load?.battery {
            BatteryMark(battery: battery, text: charge(battery))
          }
        }
        .font(Typography.facts)
        if host.state.isConnected && host.load.offered { meters(load) }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .opacity(host.signal == .offline ? 0.5 : 1)
    .followsLoad(host)
    .accessibilityElement(children: .combine)
  }

  private func charge(_ battery: HostBattery) -> String {
    let left = full && battery.onBattery ? battery.minutesLeft : nil
    return [LoadText.charge(battery), left.map { String(localized: "\(LoadText.minutes($0)) left") }]
      .compactMap { $0 }.joined(separator: " · ")
  }

  @ViewBuilder private func meters(_ load: HostLoad?) -> some View {
    HStack(alignment: .top, spacing: 14) {
      LoadMeter(
        name: Text("CPU"), value: load.map { LoadText.percent($0.cpu.percent) }, share: (load?.cpu.percent ?? 0) / 100,
        note: full ? load.map(LoadText.cores) : nil)
      LoadMeter(
        name: Text(LocalizedStringResource("Computer memory", defaultValue: "Memory").shown),
        value: load.map { LoadText.percent($0.memory.percent) },
        share: (load?.memory.percent ?? 0) / 100, level: load?.memory.level ?? .ok,
        note: full ? load.map { LoadText.memoryOf($0.memory) } : nil)
      LoadMeter(
        name: Text("Disk"), value: load.map { $0.disk.map { LoadText.diskBytes($0.free) } ?? "–" },
        share: load?.disk?.usedShare ?? 0, level: load?.disk?.level ?? .ok,
        note: full ? load?.disk.map { String(localized: "free of \(LoadText.diskBytes($0.total))") } : nil)
    }
    .padding(.top, 9)
    if full, let load, load.network != nil || load.power?.primaryReading != nil {
      HStack(spacing: 14) {
        if let network = load.network {
          HStack(spacing: 8) {
            Text("Network").foregroundStyle(Palette.ink3)
            Text(verbatim: "↓ \(LoadText.rate(network.receivePerSecond))")
            Text(verbatim: "↑ \(LoadText.rate(network.sendPerSecond))")
          }
        }
        Spacer(minLength: 0)
        if let power = load.power?.primaryReading {
          HStack(spacing: 6) {
            Text("Power").foregroundStyle(Palette.ink3)
            Text(verbatim: LoadText.watts(power.watts)).fontWeight(.medium)
          }
        }
      }
      .font(Typography.scaled(12, relativeTo: .caption)).monospacedDigit().foregroundStyle(Palette.ink)
      .lineLimit(1)
      .padding(.top, 9)
      .transition(.opacity)
    }
  }
}

private struct ComputerDrawerStatus: View {
  let host: HostModel

  var body: some View {
    let running = host.homeCounts.running
    if host.signal == .reconnecting {
      TimelineView(.periodic(from: .now, by: 30)) { context in way(running, at: context.date) }
    } else {
      way(running, at: .now)
    }
  }

  private func way(_ running: Int, at now: Date) -> some View {
    Pill(Text(verbatim: ComputerLines.host(host, running: running, at: now)), tone: host.statusTone, fixed: false)
  }
}

/// A share as a short bar under its name and value.
struct LoadMeter: View {
  let name: Text
  /// Nil until the first reading comes in.
  let value: String?
  let share: Double
  var level = LoadLevel.ok
  var note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 4) {
        name.foregroundStyle(Palette.ink3)
        Spacer(minLength: 0)
        Text(verbatim: value ?? "00%").fontWeight(.medium).monospacedDigit().foregroundStyle(ink)
          .redacted(reason: value == nil ? .placeholder : [])
      }
      .font(Typography.scaled(12, relativeTo: .caption))
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      Capsule().fill(Palette.ringTrack).frame(height: 4)
        .overlay(alignment: .leading) {
          GeometryReader { proxy in
            Capsule().fill(level.fill(Palette.limitOk))
              .frame(width: value == nil ? 0 : max(4, proxy.size.width * min(1, max(0, share))))
          }
        }
        .animation(.snappy, value: share)
      if let note {
        Text(verbatim: note).font(Typography.scaled(11, relativeTo: .caption2)).monospacedDigit()
          .foregroundStyle(Palette.ink3).lineLimit(1).minimumScaleFactor(0.8)
          .transition(.opacity)
      }
    }
  }

  private var ink: Color {
    switch level {
    case .ok: Palette.ink
    case .warn: Palette.warning
    case .critical: Palette.danger
    }
  }
}

/// The second line of a computer: "Official relay · Tokyo · 2 running".
enum ComputerLines {
  static func host(_ host: HostModel, running: Int, at now: Date = .now) -> String {
    var parts = [host.pickerConnection(at: now)]
    if running > 0 { parts.append(String(localized: "\(running) running")) }
    return parts.joined(separator: " · ")
  }
}

/// What Home's list shows and how: by computer or flat, its order, what it is narrowed to, and
/// what acts on many sessions at once.
enum HomeViewMenu {
  @MainActor static func items(_ app: AppModel, leave: @escaping @MainActor () -> Void) -> [PopItem] {
    var items: [PopItem] = []
    if app.hosts.count > 1 {
      items.append(
        .row(String(localized: "By computer"), icon: .laptop, on: app.homeProjectLayout == .computer) {
          withAnimation(.snappy) { app.homeProjectLayout = .computer }
        })
      items.append(
        .row(String(localized: "Flat"), icon: .list, on: app.homeProjectLayout == .flat) {
          withAnimation(.snappy) { app.homeProjectLayout = .flat }
        })
      items.append(.line)
    }
    items.append(
      .more(
        String(localized: "Sort"), icon: .sort, value: sortName(app.homeProjectSort),
        HomeProjectSort.allCases.map { sort in
          .row(sortName(sort), on: app.homeProjectSort == sort) {
            withAnimation(.snappy) { app.homeProjectSort = sort }
          }
        }))
    var only: [PopItem] = HomeOnly.allCases.map { choice in
      .row(choice.name, on: app.homeOnly == choice) { withAnimation(.snappy) { app.homeOnly = choice } }
    }
    only.append(.line)
    only.append(
      .row(String(localized: "Projects without sessions"), on: app.homeShowEmptyProjects, stays: true) {
        withAnimation(.snappy) { app.homeShowEmptyProjects.toggle() }
      })
    items.append(.more(String(localized: "Only show"), icon: .filter, value: app.homeOnly.name, only))
    let folded = allFolded(app)
    items.append(
      .row(
        folded ? String(localized: "Expand all") : String(localized: "Collapse all"), icon: folded ? .expand : .shrink
      ) { foldAll(app, open: folded) })
    items.append(.line)
    let waiting = app.requests.items(in: app).count + app.teams.waiting.count
    items.append(
      .row(
        String(localized: "Overview"), icon: .overview,
        value: waiting > 0 ? String(localized: "\(waiting) need you") : nil,
        tone: waiting > 0 ? Palette.att : Palette.ink3
      ) {
        leave()
        app.open(.overview)
      })
    items.append(
      .row(String(localized: "Select sessions"), icon: .checkCircle) {
        leave()
        app.selectingSessions = true
      })
    let hosts = app.hostFilter.flatMap(app.host).map { [$0] } ?? app.hosts
    if hosts.count == 1, let host = hosts.first {
      items.append(
        .row(String(localized: "Archived sessions"), icon: .archiveBox) {
          leave()
          app.open(.archivedSessions(host.id))
        })
    } else if hosts.count > 1 {
      items.append(
        .more(
          String(localized: "Archived sessions"), icon: .archiveBox,
          hosts.map { host in
            .row(host.displayName, art: HostIcon(host.info, size: 17, relativeTo: .callout)) {
              leave()
              app.open(.archivedSessions(host.id))
            }
          }))
    }
    if !HostBot.idle(on: hosts, routines: app.requests.routines).isEmpty {
      items.append(
        .row(String(localized: "Clean up unused Bots…"), icon: .bot) {
          leave()
          app.cleaningBots = true
        })
    }
    return items
  }

  static func sortName(_ sort: HomeProjectSort) -> String {
    switch sort {
    case .custom: String(localized: "Custom order")
    case .recent: String(localized: "Recent")
    case .name: String(localized: "Name")
    }
  }

  /// Every project's and computer's fold, by key.
  @MainActor private static func keys(_ app: AppModel) -> [String] {
    let hosts = app.hostFilter.flatMap(app.host).map { [$0] } ?? app.hosts
    return HomeProject.rows(hosts, shownBotIds: app.shownProjectBotIds).filter { !$0.nodes.isEmpty }.map(\.foldKey)
  }

  @MainActor private static func allFolded(_ app: AppModel) -> Bool {
    let saved = app.folds.savedStates
    return keys(app).allSatisfy { saved[$0] == false }
  }

  @MainActor private static func foldAll(_ app: AppModel, open: Bool) {
    withAnimation(.snappy(duration: 0.22)) { app.folds.setMany(keys(app).map { ($0, open) }) }
  }
}
