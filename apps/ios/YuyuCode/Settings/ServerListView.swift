import AuthenticationServices
import SwiftUI
import YuyuKit

/// Server switcher and company server info page: lists Official service and saved company servers,
/// shows status and plain-language problem guidance, supports switching, inspecting/re-checking
/// certificates, and removing a company server.
struct ServerListView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  @State private var switchingTarget: ServerInstance?
  @State private var removingTarget: ServerInstance?
  @State private var refreshingPolicy = false
  @State private var policyError: String?
  @State private var certUnchangedNotice: String?
  @State private var inspectingCert: ServerInstance?
  @State private var changedCertChallenge:
    (instance: ServerInstance, previous: PinnedCertificate, presented: X509CertificateInfo)?
  @State private var showingAddServer = false
  @State private var showDetails = false

  private var active: ServerInstance { app.activeInstance }
  private var policy: InstancePolicy { app.instancePolicy }
  private var companyServers: [ServerInstance] { app.instances.filter { !$0.isOfficial } }

  var body: some View {
    Form {
      activeServerSection

      if !policy.canSignIn {
        policyWarningSection
      }

      if let certUnchangedNotice {
        Section {
          Banner(tone: .ok, icon: .shieldCheck) {
            VStack(alignment: .leading, spacing: 4) {
              Text("Certificate unchanged", tableName: "Yuyu").fontWeight(.semibold)
              Text(verbatim: certUnchangedNotice).fixedSize(horizontal: false, vertical: true)
            }
          }
          .formBareRow()
        }
      }

      if let policyError {
        Section {
          Banner(tone: .bad, icon: .alert) {
            VStack(alignment: .leading, spacing: 6) {
              Text("Can’t connect to \(active.name)", tableName: "Yuyu").fontWeight(.semibold)
              Text(verbatim: policyError).fixedSize(horizontal: false, vertical: true)
              Button {
                refreshActiveCompanyPolicy()
              } label: {
                Text("Try again")
              }
              .buttonStyle(.secondary(.small))
              .padding(.top, 2)
            }
          }
          .formBareRow()
        }
      }

      if case .signedOut(let reason?, _) = app.account.status, !active.isOfficial {
        Section {
          Banner(tone: reason == .disabled ? .bad : .warn, icon: .alert) {
            VStack(alignment: .leading, spacing: 6) {
              if reason == .disabled {
                Text("Your \(active.name) account is turned off", tableName: "Yuyu")
                  .fontWeight(.semibold)
                Text(
                  "Ask your company’s IT. Your own computers and sessions aren’t affected.",
                  tableName: "Yuyu"
                )
                .fixedSize(horizontal: false, vertical: true)
              } else {
                Text("Your \(active.name) sign-in expired", tableName: "Yuyu")
                  .fontWeight(.semibold)
                Text(
                  "Your company asks you to sign in again from time to time. Choose Sign in and confirm in your browser.",
                  tableName: "Yuyu"
                )
                .fixedSize(horizontal: false, vertical: true)
                if policy.canSignIn {
                  Button {
                    Task { _ = await app.account.signIn(using: webAuthenticationSession) }
                  } label: {
                    Text("Sign in", tableName: "Yuyu")
                  }
                  .buttonStyle(.secondary(.small))
                  .padding(.top, 2)
                }
              }
            }
          }
          .formBareRow()
        }
      }

      if let managed = app.instanceStore.managedConfig, !managed.allowOfficial {
        Section {
          Banner(tone: .neutral, icon: .lock) {
            VStack(alignment: .leading, spacing: 3) {
              Text("Managed by your company", tableName: "Yuyu").fontWeight(.semibold)
              Text(
                "This phone can only use \(managed.lockedName ?? active.name).",
                tableName: "Yuyu"
              )
              .fixedSize(horizontal: false, vertical: true)
            }
          }
          .formBareRow()
        }
      }

      Section {
        ForEach(app.instances) { instance in
          serverRow(instance)
        }
      } header: {
        Text("Switch server", tableName: "Yuyu")
      }

      if companyServers.isEmpty {
        Section {
          VStack(alignment: .leading, spacing: 6) {
            Text("No company servers added yet", tableName: "Yuyu")
              .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
              .foregroundStyle(Palette.ink)
            Text(
              "Add your company’s server to sign in with your company account while staying off the public internet.",
              tableName: "Yuyu"
            )
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.vertical, 4)
        } header: {
          Text("Company servers", tableName: "Yuyu")
        }
      }

      if !active.isOfficial {
        activeServerDetailsSection
      }

      Section {
        Button {
          showingAddServer = true
        } label: {
          Label {
            Text(LocalizedStringResource("Add company server menu", defaultValue: "Add company server…", table: "Yuyu"))
          } icon: {
            Image(icon: .serverStack)
          }
        }
        .labelStyle(TintedLabelStyle())
        .disabled(app.instanceStore.managedConfig?.lockedOrigin != nil)
      }

      if !active.isOfficial {
        Section {
          DestructiveRow(title: Text("Remove this server…", tableName: "Yuyu")) {
            removingTarget = active
          }
        }
      }
    }
    .formPage(Text("Server", tableName: "Yuyu"))
    .yuyuProtectedSurface()
    .sheet(isPresented: $showingAddServer) {
      NavigationStack {
        AddCompanyServerView { _ in
          showingAddServer = false
        }
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { showingAddServer = false }
          }
        }
      }
    }
    .sheet(item: $inspectingCert) { instance in
      NavigationStack {
        CertificateVerifyView(
          mode: .inspect(
            instance: instance,
            certificate: nil,
            onReverify: {
              inspectingCert = nil
              refreshActiveCompanyPolicy()
            })
        )
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button("Done") { inspectingCert = nil }
          }
        }
      }
    }
    .sheet(
      isPresented: Binding(
        get: { changedCertChallenge != nil },
        set: { if !$0 { changedCertChallenge = nil } })
    ) {
      if let challenge = changedCertChallenge {
        NavigationStack {
          CertificateVerifyView(
            mode: .changedPin(
              origin: challenge.instance.origin,
              host: challenge.instance.displayHost,
              serverName: challenge.instance.name,
              previous: challenge.previous,
              presented: challenge.presented,
              onTrust: { newPin in
                _ = try? app.updateCompanyServerPin(newPin, for: challenge.instance.id)
                changedCertChallenge = nil
              },
              onCancel: {
                changedCertChallenge = nil
              }))
        }
      }
    }
    .alert(
      switchingTarget.map { String(localized: "Switch to \($0.displayTitle)?", table: "Yuyu") } ?? "",
      isPresented: Binding(get: { switchingTarget != nil }, set: { if !$0 { switchingTarget = nil } }),
      presenting: switchingTarget
    ) { target in
      Button("Cancel", role: .cancel) {}
      Button(String(localized: "Switch server", table: "Yuyu")) {
        do {
          _ = try app.switchInstance(to: target.id)
        } catch {
          policyError = error.localizedDescription
        }
      }
    } message: { target in
      Text(
        "Current connections on \(active.displayTitle) will stop. \(target.displayTitle) keeps its own sign-in and computers separate.",
        tableName: "Yuyu")
    }
    .alert(
      removingTarget.map { String(localized: "Remove \($0.name)?", table: "Yuyu") } ?? "",
      isPresented: Binding(get: { removingTarget != nil }, set: { if !$0 { removingTarget = nil } }),
      presenting: removingTarget
    ) { target in
      Button("Cancel", role: .cancel) {}
      Button(String(localized: "Remove", table: "Yuyu"), role: .destructive) {
        do {
          try app.removeCompanyServer(id: target.id)
        } catch {
          policyError = error.localizedDescription
        }
      }
    } message: { _ in
      Text(
        "This phone forgets its certificate and your sign-in there. Nothing on the server is deleted. To use it again, you’ll add, check and sign in again.",
        tableName: "Yuyu")
    }
  }

  // MARK: - Sections

  private var activeServerSection: some View {
    Section {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 12) {
          Tile(
            icon: active.isOfficial ? .cloud : .serverStack,
            tone: active.isOfficial ? .blue : .neutral,
            size: .regular)
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: active.displayTitle)
              .font(Typography.scaled(17, .semibold, relativeTo: .headline))
              .foregroundStyle(Palette.ink)
            Text(verbatim: active.displayHost)
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
          }
          Spacer(minLength: 4)
        }

        HStack(spacing: 6) {
          if active.isPrivate {
            Pill(Text("Internet off", tableName: "Yuyu"), tone: .neutral, icon: .lock)
            if active.recovery == .companyOptional {
              Pill(Text("Each team decides", tableName: "Yuyu"), tone: .warn)
            } else {
              Pill(Text("Members only", tableName: "Yuyu"), tone: .ok)
            }
          } else {
            Pill(Text("Official service", tableName: "Yuyu"), tone: .blue, icon: .globe)
          }
        }
      }
      .padding(.vertical, 4)
      .redacted(reason: refreshingPolicy ? .placeholder : [])
      .accessibilityElement(children: .combine)

      if !active.isOfficial {
        Button {
          inspectingCert = active
        } label: {
          LabeledContent {
            HStack(spacing: 6) {
              if let pin = active.pinnedCertificate {
                let checkedDate = pin.trustedAt.formatted(date: .abbreviated, time: .omitted)
                Text("Checked · \(checkedDate)", tableName: "Yuyu")
              } else {
                Text("Trusted by this phone", tableName: "Yuyu")
              }
              Image(icon: .chevronRight).font(Typography.icon(13, .semibold)).foregroundStyle(Palette.faint)
            }
          } label: {
            Label {
              Text("Certificate", tableName: "Yuyu")
            } icon: {
              Image(icon: .shieldCheck)
            }
          }
        }
        .foregroundStyle(Palette.ink)

        Button {
          refreshActiveCompanyPolicy()
        } label: {
          HStack {
            Label {
              Text("Check again", tableName: "Yuyu")
            } icon: {
              Image(icon: .refresh)
            }
            Spacer()
            if refreshingPolicy {
              ProgressView().controlSize(.small)
            }
          }
        }
        .foregroundStyle(Palette.ink)
        .disabled(refreshingPolicy)
      }
    } header: {
      Text("Current server", tableName: "Yuyu")
    }
  }

  private var activeServerDetailsSection: some View {
    Section {
      DisclosureGroup(isExpanded: $showDetails) {
        if let serverId = active.instanceId {
          LabeledContent {
            Text(verbatim: serverId)
              .font(Typography.mono(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink2)
              .lineLimit(1)
              .truncationMode(.middle)
          } label: {
            Text("Server ID", tableName: "Yuyu")
          }
        }
        if let pin = active.pinnedCertificate {
          LabeledContent {
            Text(verbatim: pin.issuerSummary)
              .foregroundStyle(Palette.ink2)
              .multilineTextAlignment(.trailing)
          } label: {
            Text("Issuer", tableName: "Yuyu")
          }
          let range =
            "\(pin.notBefore.formatted(date: .abbreviated, time: .omitted)) – \(pin.notAfter.formatted(date: .abbreviated, time: .omitted))"
          LabeledContent {
            Text(verbatim: range).foregroundStyle(Palette.ink2)
          } label: {
            Text("Valid", tableName: "Yuyu")
          }
          VStack(alignment: .leading, spacing: 4) {
            Text("Full fingerprint (SHA-256)", tableName: "Yuyu")
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
            Text(
              verbatim: CertificateVerifier.formatFingerprintPhoneLines(pin.sha256Fingerprint).joined(separator: "\n")
            )
            .font(Typography.mono(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
            .textSelection(.enabled)
          }
          .padding(.vertical, 2)
        }
        if let oidcHost = active.oidcProvider?.issuer.flatMap({ CanonicalOrigin.host(of: $0) }) {
          LabeledContent {
            Text(verbatim: oidcHost)
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink2)
          } label: {
            Text("Sign-in service", tableName: "Yuyu")
          }
        }
        LabeledContent {
          Text(verbatim: active.minimumClientVersion)
            .font(Typography.mono(12.5, relativeTo: .caption))
            .foregroundStyle(Palette.ink2)
        } label: {
          Text("Minimum version", tableName: "Yuyu")
        }
      } label: {
        Text("Details", tableName: "Yuyu").foregroundStyle(Palette.ink)
      }
    }
  }

  private var policyWarningSection: some View {
    let appVersion = AboutView.version.isEmpty ? "1.0.0" : AboutView.version
    return Section {
      Banner(tone: .bad, icon: .alert) {
        VStack(alignment: .leading, spacing: 4) {
          if policy.requiresUpgrade {
            Text("Update Yuyu Code first", tableName: "Yuyu").fontWeight(.semibold)
          } else {
            Text("\(active.name)’s settings need an update", tableName: "Yuyu").fontWeight(.semibold)
          }
          ForEach(policy.blockingReasons, id: \.self) { reason in
            Text(verbatim: policyReasonText(reason, currentVersion: appVersion))
              .fixedSize(horizontal: false, vertical: true)
          }
          Text("Your own computers and sessions aren’t affected.", tableName: "Yuyu")
            .padding(.top, 2)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .formBareRow()
    }
  }

  private func serverRow(_ instance: ServerInstance) -> some View {
    let isCurrent = instance.id == active.id
    return Button {
      guard !isCurrent else { return }
      switchingTarget = instance
    } label: {
      HStack(spacing: 12) {
        Image(icon: instance.isOfficial ? .cloud : .serverStack)
          .font(Typography.icon(19))
          .foregroundStyle(isCurrent ? Palette.control : Palette.iconInk)
          .frame(width: 24)
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: instance.displayTitle)
            .foregroundStyle(Palette.ink)
            .lineLimit(1)
          Text(verbatim: serverRowSubtitle(instance, isCurrent: isCurrent))
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .lineLimit(1)
        }
        Spacer(minLength: 8)
        if isCurrent {
          Image(icon: .check)
            .font(Typography.icon(17, .semibold))
            .foregroundStyle(Palette.control)
        }
      }
      .contentShape(Rectangle())
    }
    .accessibilityAddTraits(isCurrent ? .isSelected : [])
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if !instance.isOfficial {
        Button(role: .destructive) {
          removingTarget = instance
        } label: {
          Label {
            Text("Remove", tableName: "Yuyu")
          } icon: {
            Image(icon: .trash)
          }
        }
      }
    }
    .contextMenu {
      if !instance.isOfficial {
        Button {
          inspectingCert = instance
        } label: {
          Label {
            Text("Certificate", tableName: "Yuyu")
          } icon: {
            Image(icon: .shieldCheck)
          }
        }
        Button(role: .destructive) {
          removingTarget = instance
        } label: {
          Label {
            Text("Remove this server…", tableName: "Yuyu")
          } icon: {
            Image(icon: .trash)
          }
        }
      }
    }
  }

  private func serverRowSubtitle(_ instance: ServerInstance, isCurrent: Bool) -> String {
    if instance.isOfficial {
      return instance.displayHost
    }
    if isCurrent {
      if app.account.isSignedIn {
        return String(localized: "Company server · Signed in", table: "Yuyu")
      }
      if case .signedOut(let reason?, _) = app.account.status {
        return reason == .disabled
          ? String(localized: "Account turned off", table: "Yuyu")
          : String(localized: "Sign in again", table: "Yuyu")
      }
      return String(localized: "Company server · Not signed in", table: "Yuyu")
    }
    return instance.displayHost
  }

  // MARK: - Actions

  private func refreshActiveCompanyPolicy() {
    guard !active.isOfficial else { return }
    let target = active
    policyError = nil
    certUnchangedNotice = nil
    refreshingPolicy = true
    Task {
      defer { refreshingPolicy = false }
      do {
        let result = try await InstanceTransport.probe(
          origin: target.origin,
          previousPin: target.pinnedCertificate,
          managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
        switch result {
        case .verified(let cert, let discovery, _):
          let updated = try app.addAndActivateCompanyServer(
            discovery: discovery,
            origin: target.origin,
            pinnedCertificate: target.pinnedCertificate)
          let checkedDate = (updated.pinnedCertificate?.trustedAt ?? .now)
            .formatted(date: .abbreviated, time: .omitted)
          let validUntil = (cert.notAfter ?? updated.pinnedCertificate?.notAfter ?? .now)
            .formatted(date: .abbreviated, time: .omitted)
          certUnchangedNotice = String(
            localized: "Checked on \(checkedDate). Valid until \(validUntil).",
            table: "Yuyu")
        case .needsTrust(let presented, let previousPin, let isChanged):
          if isChanged, let previousPin {
            changedCertChallenge = (target, previousPin, presented)
          } else {
            policyError = String(
              localized: "This server’s certificate needs to be checked before continuing.",
              table: "Yuyu")
          }
        case .needsSystemTrust:
          break
        case .rejected(let reason, _):
          policyError = InstanceCertificateRejectedError(reason: reason, certificate: nil).localizedDescription
        }
      } catch {
        policyError = String(
          localized:
            "Check that you’re on your company’s network or VPN. Yuyu Code won’t switch to the public internet meanwhile.",
          table: "Yuyu")
      }
    }
  }

  private func policyReasonText(_ reason: PolicyBlockReason, currentVersion: String) -> String {
    switch reason {
    case .clientUpgradeRequired(_, let minimum):
      return String(
        localized: "\(active.name) needs version \(minimum) or later. This phone has \(currentVersion).",
        table: "Yuyu")
    case .unsupportedCapabilities:
      return String(
        localized: "This version is missing a safety feature your company requires. Update Yuyu Code, then try again.",
        table: "Yuyu")
    case .policyExpired, .missingAccountModule:
      return String(
        localized: "To stay safe, team actions are paused. Ask IT to fix it.",
        table: "Yuyu")
    case .blockedByManagedPolicy:
      return String(localized: "This phone can only use the server set by your company.", table: "Yuyu")
    case .certificateChanged:
      return String(localized: "The server’s certificate changed and needs to be checked again.", table: "Yuyu")
    }
  }
}

extension ServerInstance {
  /// Localized human-readable title ("Official service" for the built-in server, or the company's display name).
  var displayTitle: String {
    isOfficial ? String(localized: "Official service", table: "Yuyu") : name
  }
}
