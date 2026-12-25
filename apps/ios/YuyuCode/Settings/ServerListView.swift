import SwiftUI
import YuyuKit

/// The server in use and the others on this device: how the one in use is doing, its certificate and its facts, a
/// tap to change to another, and the ways to add and remove one.
struct ServerListView: View {
  @Environment(AppModel.self) private var app
  @State private var removing: ServerInstance?
  @State private var confirmingRemoval = false

  private var active: ServerInstance { app.activeInstance }
  /// The server in use is saved, unlike the one named while none is there to use.
  private var isSaved: Bool { app.instances.contains { $0.id == active.id } }

  var body: some View {
    Form {
      current
      if app.companyManagesDevice {
        Section {
          Banner(tone: .neutral, icon: .lock) {
            VStack(alignment: .leading, spacing: 3) {
              Text("Managed by your company", tableName: "Yuyu").fontWeight(.semibold)
              if let note = app.addServerNote { Text(verbatim: note) }
            }
            .fixedSize(horizontal: false, vertical: true)
          }
          .formBareRow()
        }
      }

      Section {
        ForEach(app.instances) { row($0) }
      } header: {
        Text("Switch server", tableName: "Yuyu")
      } footer: {
        if app.companyServers.isEmpty {
          FormFootnoteMark {
            Text("No company servers added yet", tableName: "Yuyu")
            Text("Add one using the address or QR code from your company’s IT.", tableName: "Yuyu")
          }
        }
      }

      Section {
        Button {
          AddServerFlow.open(in: app)
        } label: {
          Label {
            Text(LocalizedStringResource("Add company server menu", defaultValue: "Add company server…", table: "Yuyu").shown)
          } icon: {
            Image(icon: .plus)
          }
        }
        .labelStyle(TintedLabelStyle())
        .disabled(app.addServerNote != nil)
      }

      if active.isPrivate && isSaved {
        details
        Section {
          DestructiveRow(title: Text("Remove this server…", tableName: "Yuyu")) { remove(active) }
        }
      }
    }
    .formPage(Text("Server", tableName: "Yuyu"))
    .yuyuProtectedSurface()
    .removesServer(removing, isPresented: $confirmingRemoval)
  }

  // MARK: The one in use

  private var current: some View {
    Section {
      HStack(spacing: 12) {
        Tile(icon: active.isOfficial ? .cloud : .serverStack, tone: active.isOfficial ? .blue : .neutral)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: active.displayTitle)
            .font(Typography.scaled(17, .semibold, relativeTo: .headline))
            .foregroundStyle(Palette.ink)
          if active.hasAddress {
            Text(verbatim: active.displayHost).font(Typography.facts).foregroundStyle(Palette.ink3)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .padding(.vertical, 4)
      .accessibilityElement(children: .combine)

      if active.isPrivate { state }
      if active.isPrivate && isSaved {
        Button {
          app.open(.you(.serverCertificate(active.id)))
        } label: {
          ChevronRow {
            TwoLineLabel(
              title: Text("Check certificate", tableName: "Yuyu"), note: Text(verbatim: certificate), icon: .shieldCheck
            )
          }
        }
        .foregroundStyle(Palette.ink)
      }
    } header: {
      Text("Current server", tableName: "Yuyu")
    }
  }

  /// How it is doing: a trouble opens the page that says what to do.
  @ViewBuilder private var state: some View {
    if let trouble = app.companyTrouble {
      let words = app.words(for: trouble)
      Button {
        app.open(.you(.serverState))
      } label: {
        ChevronRow {
          Label {
            Text(verbatim: app.serverStatus(active)).foregroundStyle(words.tone.ink)
          } icon: {
            Image(icon: words.icon).foregroundStyle(words.tone.ink)
          }
        }
      }
    } else {
      Label {
        Text(verbatim: app.serverStatus(active)).foregroundStyle(Palette.ink2)
      } icon: {
        Image(icon: .lock)
      }
    }
  }

  private var certificate: String {
    active.pinnedCertificate.map { yuyuText("Checked · \($0.trustedAt.companyDay)") }
      ?? yuyuText("Trusted by this device")
  }

  private var details: some View {
    Section {
      DisclosureGroup {
        if case .settingsOutdated(let code)? = app.companyTrouble {
          CompanyFact(Text("Reason", tableName: "Yuyu"), code: code)
        }
        if let instanceId = active.instanceId {
          CompanyFact(Text("Server ID", tableName: "Yuyu"), code: instanceId)
        }
        if let pin = active.pinnedCertificate { CertificateFacts(pin) }
        if let host = active.oidcProvider?.issuer.flatMap(CanonicalOrigin.host) {
          CompanyFact(Text("Sign-in service", tableName: "Yuyu"), code: host)
        }
        CompanyFact(Text("Minimum version", tableName: "Yuyu"), code: active.minimumClientVersion)
      } label: {
        Text("Details", tableName: "Yuyu").foregroundStyle(Palette.ink)
      }
    }
  }

  // MARK: The others

  private func row(_ server: ServerInstance) -> some View {
    let isCurrent = server.id == active.id
    let opens = !server.isOfficial || app.canUseOwnComputers
    return Button {
      app.useServer(server.id)
    } label: {
      HStack(spacing: 10) {
        Label {
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: server.displayTitle).foregroundStyle(Palette.ink)
            Text(verbatim: note(on: server, opens: opens)).font(Typography.facts).foregroundStyle(Palette.ink3)
          }
          .fixedSize(horizontal: false, vertical: true)
        } icon: {
          Image(icon: server.isOfficial ? .cloud : .serverStack)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(icon: .check)
          .font(Typography.icon(17, .semibold))
          .foregroundStyle(Palette.control)
          .opacity(isCurrent ? 1 : 0)
      }
      .contentShape(Rectangle())
    }
    .disabled(!opens)
    .accessibilityAddTraits(isCurrent ? .isSelected : [])
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if !server.isOfficial { removeButton(server) }
    }
    .contextMenu {
      if !server.isOfficial {
        Button {
          app.open(.you(.serverCertificate(server.id)))
        } label: {
          Label {
            Text("Check certificate", tableName: "Yuyu")
          } icon: {
            Image(icon: .shieldCheck)
          }
        }
        removeButton(server)
      }
    }
  }

  private func note(on server: ServerInstance, opens: Bool) -> String {
    if !server.isOfficial { return app.serverStatus(server) }
    return opens ? server.displayHost : app.ownComputersNote
  }

  private func removeButton(_ server: ServerInstance) -> some View {
    Button(role: .destructive) {
      remove(server)
    } label: {
      Label {
        Text("Remove this server…", tableName: "Yuyu")
      } icon: {
        Image(icon: .trash)
      }
    }
  }

  private func remove(_ server: ServerInstance) {
    removing = server
    confirmingRemoval = true
  }
}

extension ServerInstance {
  /// "Official service" for the built-in server, else the name the company gave its own.
  var displayTitle: String {
    if isOfficial { return yuyuText("Official service") }
    // The names the store gives while there is no server to name.
    let unnamed = id == InstanceStore.unconfiguredId || id == InstanceStore.recoveryBlockedId
    return unnamed && name == "Company Server" ? yuyuText("Company server") : name
  }

  /// Whether there is an address to show; none is known while no server was set up.
  var hasAddress: Bool { displayHost != "unconfigured.invalid" }
}
