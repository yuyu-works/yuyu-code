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

/// The long press on the computer scope: All and every computer with how it is reached,
/// the chosen one checked by the system, then Add a computer and Manage computers. Its own view, so the counts it
/// reads redraw only the menu.
struct ComputerMenuItems: View {
  @Environment(AppModel.self) private var app
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let hosts = app.hosts
    let ink = UIColor(Palette.ink).resolvedColor(
      with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light))
    if !hosts.isEmpty {
      // No computer is the chosen one while a team shows.
      let picked = app.teams.shown == nil ? app.pickedComputer : ""
      Picker("Computers", selection: Binding(get: { picked }, set: { app.pickComputer($0) })) {
        let needs = hosts.reduce(0) { $0 + $1.homeCounts.needs }
        Label {
          Text("All")
          Text(verbatim: ComputerLines.all(hosts, needs: needs))
        } icon: {
          Image(icon: .layers, tint: ink)
        }
        .tag(String?.none)
        ForEach(hosts) { host in
          let counts = host.homeCounts
          Label {
            Text(verbatim: host.displayName)
            Text(verbatim: ComputerLines.host(host, running: counts.running, needs: counts.needs))
          } icon: {
            Image(host: host.info, tint: ink)
          }
          .tag(String?.some(host.id))
        }
      }
      .pickerStyle(.inline)
    }
    if app.teamInstancesEnabled {
      if !app.ownComputers.isEmpty {
        Section {
          ForEach(app.ownComputers) { computer in
            Button {
              app.useServer(ServerInstance.officialId, computer: computer.id)
            } label: {
              Label {
                Text(verbatim: computer.name)
                Text(verbatim: app.ownComputersNote)
              } icon: {
                Image(host: computer.info, tint: ink)
              }
            }
            .disabled(!app.canUseOwnComputers)
          }
        }
      }
      Section {
        ForEach(app.instances) { server in
          let teams = app.teams.on(server)
          if teams.isEmpty && !server.isOfficial {
            Toggle(isOn: Binding(get: { server.id == app.activeInstance.id }, set: { _ in app.useServer(server.id) })) {
              Label {
                Text(verbatim: server.name)
                Text(verbatim: app.serverStatus(server))
              } icon: {
                Image(icon: .serverStack, tint: ink)
              }
            }
          }
          ForEach(teams) { team in
            Toggle(
              isOn: Binding(
                get: { app.teams.isShown(team, on: server) }, set: { _ in app.teams.open(team.id, on: server) })
            ) {
              Label {
                Text(verbatim: team.title)
                Text(verbatim: TeamPickerLabel.line(team, on: server))
              } icon: {
                Image(icon: .users, tint: ink)
              }
            }
          }
        }
        Button {
          app.openInvite()
        } label: {
          Label {
            Text("Join with invite link…", tableName: "Yuyu")
          } icon: {
            Image(icon: .link, tint: ink)
          }
        }
        Button {
          AddServerFlow.open(in: app)
        } label: {
          Label {
            Text(LocalizedStringResource("Add company server menu", defaultValue: "Add company server…", table: "Yuyu"))
            if let reason = app.addServerNote { Text(verbatim: reason) }
          } icon: {
            Image(icon: .plus, tint: ink)
          }
        }
        .disabled(app.addServerNote != nil)
      } header: {
        Text("Teams", tableName: "Yuyu")
      }
    }
    Section {
      Button {
        app.open(.addComputer)
      } label: {
        Label {
          Text("Add a computer…")
          if let reason = app.addComputerNote { Text(verbatim: reason) }
        } icon: {
          Image(icon: .plus, tint: ink)
        }
      }
      .disabled(app.addComputerNote != nil)
      Button {
        app.open(.hosts)
      } label: {
        Label {
          Text("Manage computers…")
        } icon: {
          Image(icon: .computer, tint: ink)
        }
      }
    }
  }
}

/// The second lines the picker writes under each choice.
enum ComputerLines {
  /// "2 of 3 online · 1 needs you".
  static func all(_ hosts: [HostModel], needs: Int) -> String {
    var parts = [String(localized: "\(hosts.count { $0.signal == .online }) of \(hosts.count) online")]
    if needs > 0 { parts.append(String(localized: "\(needs) needs you")) }
    return parts.joined(separator: " · ")
  }

  /// "Kettu relay · Tokyo · 2 running · 1 needs you".
  static func host(_ host: HostModel, running: Int, needs: Int, at now: Date = .now) -> String {
    var parts = [host.pickerConnection(at: now)]
    if running > 0 { parts.append(String(localized: "\(running) running")) }
    if needs > 0 { parts.append(String(localized: "\(needs) needs you")) }
    return parts.joined(separator: " · ")
  }
}

/// The computer scope's tap: a sheet with All, each computer with how it is reached and
/// what runs and waits there, the chosen one checked, then Manage computers. Picking a row switches
/// every tab and closes the sheet.
struct ComputerPickerSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let hosts = app.hosts
    let picked = app.pickedComputer
    let inTeam = app.teams.shown != nil
    NavigationStack {
      Form {
        if !hosts.isEmpty {
          Section {
            let needs = hosts.reduce(0) { $0 + $1.homeCounts.needs }
            row(nil, on: picked == nil && !inTeam, needs: needs) {
              Label {
                VStack(alignment: .leading, spacing: 1) {
                  Text("All").foregroundStyle(Palette.ink)
                  Text("\(hosts.count { $0.signal == .online }) of \(hosts.count) online")
                    .font(Typography.facts).foregroundStyle(Palette.ink3)
                }
              } icon: {
                Image(icon: .layers).foregroundStyle(Palette.ink)
              }
            }
          } header: {
            if app.teamInstancesEnabled { Text("Computers") }
          }
        }
        if !hosts.isEmpty {
          Section {
            ForEach(hosts) { host in
              let counts = host.homeCounts
              row(host.id, on: picked == host.id && !inTeam, needs: counts.needs) {
                ComputerPickerLabel(host: host, running: counts.running)
              }
              .opacity(host.signal == .offline ? 0.5 : 1)
            }
            .onMove { from, to in
              withAnimation(.snappy) { app.moveHosts(from: from, to: to) }
            }
          } footer: {
            FormFootnoteMark {
              if hosts.count > 1 {
                Text("Sessions, Artifacts, Routines and Usage show the computer you pick.")
              } else {
                Text("Add another computer to see its sessions here too.")
              }
            }
          }
        }
        if app.teamInstancesEnabled {
          if app.activeInstance.isPrivate { ownComputers(titled: hosts.isEmpty) }
          teams
        }
        Section {
          if hosts.count < 2 {
            Button {
              close(then: .addComputer)
            } label: {
              Label("Add a computer", image: .plus).fontWeight(.medium)
            }
            .labelStyle(TintedLabelStyle())
            .disabled(app.addComputerNote != nil)
          }
          Button {
            close(then: .hosts)
          } label: {
            ChevronRow { Label("Manage computers", image: .computer) }
          }
          .foregroundStyle(Palette.ink)
        }
      }
      .formPage(
        app.teamInstancesEnabled ? Text("Computers & teams", tableName: "Yuyu") : Text("Computers"), wideIcons: true
      )
      .onAppear { app.teams.restart() }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if #available(iOS 26.0, *) {
            Button(role: .close) { dismiss() }
          } else {
            SheetCloseButton()
          }
        }
        ToolbarItem(placement: .primaryAction) {
          Button {
            close(then: .addComputer)
          } label: {
            Image(icon: .plus)
          }
          .accessibilityLabel("Add a computer")
          .disabled(app.addComputerNote != nil)
        }
      }
    }
    .presentationDetents([.medium, .large])
    .yuyuSheet(desk: true)
  }

  /// The user's own computers while a company server is in use: a tap goes back to one.
  private func ownComputers(titled: Bool) -> some View {
    Section {
      ForEach(app.ownComputers) { computer in
        Button {
          dismiss()
          app.useServer(ServerInstance.officialId, computer: computer.id)
        } label: {
          Label {
            PickerLines(title: computer.name, note: app.ownComputersNote)
          } icon: {
            HostIcon(computer.info, size: 20, relativeTo: .callout).foregroundStyle(Palette.ink)
          }
        }
      }
      if app.ownComputers.isEmpty {
        Button {
          dismiss()
          app.useOwnComputers()
        } label: {
          Label {
            PickerLines(
              title: CompanyAction.personal.title, note: app.canUseOwnComputers ? nil : app.ownComputersNote)
          } icon: {
            Image(icon: .computer).foregroundStyle(Palette.ink)
          }
        }
      }
    } header: {
      if titled { Text("Computers") }
    }
    .disabled(!app.canUseOwnComputers)
  }

  /// The teams of every server, each a tap away, whatever state it is in: its home says what that is. A server
  /// without teams stands for itself.
  private var teams: some View {
    Section {
      ForEach(app.instances) { server in
        let teams = app.teams.on(server)
        if teams.isEmpty && !server.isOfficial {
          place(on: server.id == app.activeInstance.id) {
            app.useServer(server.id)
          } label: {
            Label {
              PickerLines(title: server.name, note: app.serverStatus(server))
            } icon: {
              Image(icon: .serverStack).foregroundStyle(Palette.ink)
            }
          }
        }
        ForEach(teams) { team in
          place(on: app.teams.isShown(team, on: server)) {
            app.teams.open(team.id, on: server)
          } label: {
            TeamPickerLabel(team: team, server: server)
          }
        }
      }
      Button {
        dismiss()
        app.openInvite()
      } label: {
        Label {
          Text("Join with invite link…", tableName: "Yuyu")
        } icon: {
          Image(icon: .link)
        }
        .fontWeight(.medium)
      }
      .labelStyle(TintedLabelStyle())
      Button {
        dismiss()
        AddServerFlow.open(in: app)
      } label: {
        Label {
          Text(LocalizedStringResource("Add company server menu", defaultValue: "Add company server…", table: "Yuyu"))
        } icon: {
          Image(icon: .plus)
        }
        .fontWeight(.medium)
      }
      .labelStyle(TintedLabelStyle())
      .disabled(app.addServerNote != nil)
    } header: {
      Text("Teams", tableName: "Yuyu")
    } footer: {
      if let note = app.addServerNote ?? app.addComputerNote {
        FormFootnoteMark { Text(verbatim: note) }
      }
    }
  }

  /// A team or a server to go to, with the check on the one that shows.
  private func place<Content: View>(
    on: Bool, action: @escaping () -> Void, @ViewBuilder label: () -> Content
  ) -> some View {
    Button {
      dismiss()
      action()
    } label: {
      HStack(spacing: 10) {
        label().frame(maxWidth: .infinity, alignment: .leading)
        Image(icon: .check)
          .font(Typography.icon(17, .semibold))
          .foregroundStyle(Palette.control)
          .opacity(on ? 1 : 0)
      }
      .contentShape(Rectangle())
    }
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// A choice: its label, the requests waiting there in fox orange, and the check on the chosen one.
  private func row<Content: View>(_ id: String?, on: Bool, needs: Int, @ViewBuilder label: () -> Content)
    -> some View
  {
    Button {
      dismiss()
      app.pickComputer(id)
    } label: {
      HStack(spacing: 10) {
        label().frame(maxWidth: .infinity, alignment: .leading)
        if needs > 0 {
          Text("\(needs) needs you").foregroundStyle(Palette.att).lineLimit(1).fixedSize()
        }
        Image(icon: .check)
          .font(Typography.icon(17, .semibold))
          .foregroundStyle(Palette.control)
          .opacity(on ? 1 : 0)
      }
      .contentShape(Rectangle())
    }
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func close(then route: AppRoute) {
    dismiss()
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

/// A team in the sheet: its name, then its server and the most pressing thing about it, with a dot for what waits
/// for the user or stopped.
struct TeamPickerLabel: View {
  let team: TeamDetail
  let server: ServerInstance

  var body: some View {
    Label {
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: team.title).foregroundStyle(Palette.ink).lineLimit(1)
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          if let dot = team.status?.dot {
            Circle().fill(dot).frame(width: 7, height: 7).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 1.5 }
              .accessibilityHidden(true)
          }
          Text(verbatim: Self.line(team, on: server)).foregroundStyle(Palette.ink3).lineLimit(2)
        }
        .font(Typography.facts)
      }
    } icon: {
      Image(icon: .users).foregroundStyle(Palette.ink)
    }
  }

  /// "Shanque · 3 projects".
  static func line(_ team: TeamDetail, on server: ServerInstance) -> String {
    [server.displayTitle, team.status?.text].compactMap(\.self).joined(separator: " · ")
  }
}

/// A computer in the sheet: its system's mark, its name, and a line with its state's dot, how it
/// is reached and what runs there; the minutes count on while it reconnects.
private struct ComputerPickerLabel: View {
  let host: HostModel
  let running: Int

  var body: some View {
    Label {
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: host.displayName).foregroundStyle(Palette.ink).lineLimit(1)
        Group {
          if host.signal == .reconnecting {
            TimelineView(.periodic(from: .now, by: 30)) { context in line(at: context.date) }
          } else {
            line(at: .now)
          }
        }
        .font(Typography.facts)
      }
    } icon: {
      HostIcon(host.info, size: 20, relativeTo: .callout).foregroundStyle(Palette.ink)
    }
  }

  private func line(at now: Date) -> some View {
    HStack(spacing: 6) {
      ComputerDot(host: host)
      Text(verbatim: ComputerLines.host(host, running: running, needs: 0, at: now))
        .foregroundStyle(host.needsKettuUpdate ? Palette.warning : Palette.ink3)
        .lineLimit(1)
    }
  }
}
