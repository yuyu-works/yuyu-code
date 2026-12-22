import AuthenticationServices
import SwiftUI
import UIKit
import YuyuKit

/// Full-page flow for adding a company server (one step per screen):
/// 1. Enter HTTPS address (or scan QR / paste IT setup text) — reads only public server info.
/// 2. Verify leaf TLS certificate when unrecognized or changed — exact IT fingerprint match required.
/// 3. Review company info, internet-off guarantee, and team recovery policy before saving & signing in.
struct AddCompanyServerView: View {
  enum Stage {
    case enterAddress
    case verifyCertificate(
      origin: String,
      host: String,
      certificate: X509CertificateInfo,
      previousPin: PinnedCertificate?,
      isChanged: Bool
    )
    case rejectedCertificate(
      origin: String,
      host: String,
      reason: CertificateRejectionReason,
      certificate: X509CertificateInfo?
    )
    case reviewServer(
      origin: String,
      certificate: X509CertificateInfo?,
      pinnedCertificate: PinnedCertificate?,
      systemTrusted: Bool,
      discovery: InstanceDiscovery
    )
  }

  /// Called when the server was added (and optionally signed in); default dismisses the screen.
  var onFinished: ((ServerInstance) -> Void)?
  var initialStage: Stage = .enterAddress

  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  @State private var stage: Stage
  @State private var addressInput = ""
  @FocusState private var addressFocused: Bool
  @State private var loading = false
  @State private var loadingHost = ""
  @State private var slowConnection = false
  @State private var errorMessage: String?
  @State private var existingServerMatch: ServerInstance?
  @State private var scanningQR = false
  @State private var cameraAccess: CameraAccess = .checking
  @State private var scanCount = 0
  @State private var showDetails = false
  @State private var inspectingCertificate: (ServerInstance, X509CertificateInfo?)?
  @State private var slowTimerTask: Task<Void, Never>?

  init(initialStage: Stage = .enterAddress, onFinished: ((ServerInstance) -> Void)? = nil) {
    self.initialStage = initialStage
    self.onFinished = onFinished
    _stage = State(initialValue: initialStage)
  }

  var body: some View {
    Group {
      switch stage {
      case .enterAddress:
        addressForm
      case .verifyCertificate(let origin, let host, let cert, let previousPin, let isChanged):
        if isChanged, let previousPin {
          CertificateVerifyView(
            mode: .changedPin(
              origin: origin,
              host: host,
              serverName: app.instanceStore.instance(forOrigin: origin)?.name ?? host,
              previous: previousPin,
              presented: cert,
              initialExpectedFingerprint: "",
              onTrust: { pin in
                fetchDiscoveryAfterTrust(origin: origin, cert: cert, pin: pin)
              },
              onCancel: {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                  stage = .enterAddress
                }
              }))
        } else {
          CertificateVerifyView(
            mode: .firstTrust(
              origin: origin,
              host: host,
              serverName: nil,
              certificate: cert,
              initialExpectedFingerprint: "",
              onTrust: { pin in
                fetchDiscoveryAfterTrust(origin: origin, cert: cert, pin: pin)
              },
              onCancel: {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                  stage = .enterAddress
                }
              }))
        }
      case .rejectedCertificate(let origin, let host, let reason, let cert):
        CertificateVerifyView(
          mode: .rejected(
            origin: origin,
            host: host,
            serverName: nil,
            reason: reason,
            certificate: cert,
            onRetry: {
              withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                stage = .enterAddress
              }
              probeAddress()
            },
            onClose: {
              withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                stage = .enterAddress
              }
            }))
      case .reviewServer(let origin, let cert, let pin, let systemTrusted, let discovery):
        reviewForm(
          origin: origin,
          certificate: cert,
          pinnedCertificate: pin,
          systemTrusted: systemTrusted,
          discovery: discovery)
      }
    }
    .yuyuProtectedSurface()
    .interactiveDismissDisabled(true)
    .onDisappear { slowTimerTask?.cancel() }
    .sheet(isPresented: $scanningQR) {
      qrScannerSheet
    }
    .sheet(
      isPresented: Binding(
        get: { inspectingCertificate != nil },
        set: { if !$0 { inspectingCertificate = nil } })
    ) {
      if let target = inspectingCertificate {
        NavigationStack {
          CertificateVerifyView(mode: .inspect(instance: target.0, certificate: target.1, onReverify: nil))
            .toolbar {
              ToolbarItem(placement: .confirmationAction) {
                Button("Done") { inspectingCertificate = nil }
              }
            }
        }
      }
    }
  }

  // MARK: - Stage 1: Enter Address

  private var addressForm: some View {
    Form {
      Section {
        VStack(spacing: 10) {
          Tile(icon: .serverStack, tone: .blue, size: .large)
            .accessibilityHidden(true)
          Text("Add company server", tableName: "Yuyu")
            .font(Typography.scaled(22, .semibold, relativeTo: .title3))
            .tracking(-0.4)
            .foregroundStyle(Palette.ink)
            .multilineTextAlignment(.center)
          Pill(Text("Not connected", tableName: "Yuyu"), tone: .neutral)
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 12)
        .formBareRow()
      }

      if let existing = existingServerMatch {
        Section {
          Banner(tone: .blue, icon: .serverStack) {
            VStack(alignment: .leading, spacing: 6) {
              Text("You’ve already added \(existing.name).", tableName: "Yuyu")
                .fontWeight(.semibold)
              Button {
                _ = try? app.switchInstance(to: existing.id)
                if let onFinished { onFinished(existing) } else { dismiss() }
              } label: {
                Text("Open \(existing.name)", tableName: "Yuyu")
              }
              .buttonStyle(.secondary(.small))
            }
          }
          .formBareRow()
        }
      } else if let errorMessage {
        Section {
          Banner(tone: .bad, icon: .alert) {
            Text(verbatim: errorMessage)
              .fixedSize(horizontal: false, vertical: true)
          }
          .formBareRow()
        }
      }

      Section {
        VStack(alignment: .leading, spacing: 10) {
          TextField(
            String(localized: "https://yuyu.example.com", table: "Yuyu"),
            text: $addressInput
          )
          .font(Typography.mono(15, relativeTo: .callout))
          .focused($addressFocused)
          .keyboardType(.URL)
          .textContentType(.URL)
          .autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .submitLabel(.next)
          .disabled(loading)
          .onSubmit(probeAddress)

          HStack(spacing: 8) {
            Button {
              pasteFromClipboard()
            } label: {
              Label {
                Text("Paste", tableName: "Yuyu")
              } icon: {
                Image(icon: .copy)
              }
            }
            .buttonStyle(.secondary(.small))
            .disabled(loading)

            Button {
              openScanner()
            } label: {
              Label {
                Text("Scan QR", tableName: "Yuyu")
              } icon: {
                Image(icon: .scan)
              }
            }
            .buttonStyle(.secondary(.small))
            .disabled(loading)

            if !addressInput.isEmpty {
              Button {
                addressInput = ""
                errorMessage = nil
                existingServerMatch = nil
              } label: {
                Text("Clear", tableName: "Yuyu")
              }
              .buttonStyle(.ghost(.small))
              .disabled(loading)
            }
          }
        }
        .padding(.vertical, 4)
      } header: {
        Text("Address", tableName: "Yuyu")
      } footer: {
        FormFootnoteMark {
          Text("The address from your company’s IT.", tableName: "Yuyu")
        }
      }

      if loading {
        Section {
          VStack(alignment: .leading, spacing: 10) {
            if slowConnection {
              Text("\(loadingHost) hasn’t answered yet…", tableName: "Yuyu")
                .font(Typography.scaled(14, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            } else {
              Text("Connecting to \(loadingHost)…", tableName: "Yuyu")
                .font(Typography.scaled(14, .medium, relativeTo: .footnote))
                .foregroundStyle(Palette.ink2)
            }
            VStack(alignment: .leading, spacing: 8) {
              HStack {
                Text(verbatim: "Company server")
                Spacer()
                Text(verbatim: "Verified")
              }
              .font(Typography.scaled(15, relativeTo: .subheadline))
              Text(verbatim: "https://yuyu.example.com · Internet off")
                .font(Typography.facts)
            }
            .redacted(reason: .placeholder)
            .accessibilityHidden(true)
          }
          .padding(.vertical, 4)
        } header: {
          Text("Server", tableName: "Yuyu")
        }
      }
    }
    .formPage(Text("Add company server", tableName: "Yuyu"))
    .scrollDismissesKeyboard(.interactively)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 8) {
        Text(
          "This only reads what the server shows everyone. Your account isn’t sent.",
          tableName: "Yuyu"
        )
        .font(Typography.scaled(12.5, relativeTo: .caption))
        .foregroundStyle(Palette.ink3)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)

        Button(action: probeAddress) {
          Group {
            if loading {
              Text("Connecting…", tableName: "Yuyu")
            } else if errorMessage != nil {
              Text("Try again")
            } else {
              Text("Next", tableName: "Yuyu")
            }
          }
          .lineLimit(nil)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(.primary(.large, fill: true))
        .disabled(loading || addressInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .padding(.bottom, 12)
      .background(.ultraThinMaterial)
      .overlay(alignment: .top) { Palette.line.frame(height: 0.5) }
    }
  }

  // MARK: - Stage 3: Review Server & Settings

  private func reviewForm(
    origin: String,
    certificate: X509CertificateInfo?,
    pinnedCertificate: PinnedCertificate?,
    systemTrusted: Bool,
    discovery: InstanceDiscovery
  ) -> some View {
    let previewInstance = ServerInstance.company(
      from: discovery,
      origin: origin,
      pinnedCertificate: pinnedCertificate)
    let appVersion = AboutView.version.isEmpty ? "1.0.0" : AboutView.version
    let policy = InstancePolicy.evaluate(
      instance: previewInstance,
      appVersion: appVersion,
      managed: app.instanceStore.managedConfig)
    let oidcHost = discovery.identityProviders.first(where: { $0.type == "oidc" })?.issuer
      .flatMap { CanonicalOrigin.host(of: $0) }
    let certExpiry = (certificate?.notAfter ?? pinnedCertificate?.notAfter)?
      .formatted(date: .abbreviated, time: .omitted)
    let certIssuer = certificate?.issuerSummary ?? pinnedCertificate?.issuerSummary
    let certHex = certificate?.sha256Fingerprint ?? pinnedCertificate?.sha256Fingerprint

    return Form {
      if !policy.canSignIn {
        Section {
          Banner(tone: .bad, icon: .alert) {
            VStack(alignment: .leading, spacing: 4) {
              if policy.requiresUpgrade {
                Text("Update Yuyu Code first", tableName: "Yuyu").fontWeight(.semibold)
              } else {
                Text("\(discovery.name)’s settings need an update", tableName: "Yuyu").fontWeight(.semibold)
              }
              ForEach(policyBlockMessages(policy, serverName: discovery.name, currentVersion: appVersion), id: \.self) {
                msg in
                Text(verbatim: msg).fixedSize(horizontal: false, vertical: true)
              }
              Text("Your own computers and sessions aren’t affected.", tableName: "Yuyu")
                .padding(.top, 2)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .padding(.top, 8)
          .formBareRow()
        }
      }

      if let errorMessage {
        Section {
          Banner(tone: .bad, icon: .alert) {
            Text(verbatim: errorMessage).fixedSize(horizontal: false, vertical: true)
          }
          .formBareRow()
        }
      }

      // Card 1: Server identity & certificate status
      Section {
        reviewLine(
          title: Text("Address", tableName: "Yuyu"),
          note: nil
        ) {
          VStack(alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
            Text(verbatim: origin)
              .font(Typography.mono(13.5, relativeTo: .footnote))
              .foregroundStyle(Palette.ink)
              .lineLimit(1)
              .minimumScaleFactor(0.8)
            Button {
              withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                stage = .enterAddress
              }
            } label: {
              Text("Change", tableName: "Yuyu")
                .font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
            }
            .buttonStyle(.plain)
            .foregroundStyle(Palette.control)
          }
        }

        reviewLine(
          title: Text("Company", tableName: "Yuyu"),
          note: nil
        ) {
          Text(verbatim: discovery.name)
            .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
        }

        reviewLine(
          title: Text("Sign-in method", tableName: "Yuyu"),
          note: Text("Separate from your Yuyu Code account.", tableName: "Yuyu")
        ) {
          VStack(alignment: dynamicTypeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
            Text("Company account, in your browser", tableName: "Yuyu")
              .font(Typography.scaled(14.5, relativeTo: .subheadline))
              .foregroundStyle(Palette.ink)
              .multilineTextAlignment(dynamicTypeSize.isAccessibilitySize ? .leading : .trailing)
            if let oidcHost {
              Text(verbatim: oidcHost)
                .font(Typography.mono(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            }
          }
        }

        Button {
          inspectingCertificate = (previewInstance, certificate)
        } label: {
          HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
              Text("Certificate", tableName: "Yuyu")
                .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
                .foregroundStyle(Palette.ink)
              if systemTrusted {
                if let certIssuer, let certExpiry {
                  Text("Issued by \(certIssuer), valid until \(certExpiry).", tableName: "Yuyu")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                } else {
                  Text("Trusted by this phone", tableName: "Yuyu")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                }
              } else {
                if let certExpiry {
                  Text("Issued to \(previewInstance.displayHost), valid until \(certExpiry).", tableName: "Yuyu")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                } else {
                  Text("Fingerprint checked for this server", tableName: "Yuyu")
                    .font(Typography.facts)
                    .foregroundStyle(Palette.ink3)
                }
              }
            }
            Spacer(minLength: 8)
            if systemTrusted {
              Pill(Text("Trusted", tableName: "Yuyu"), tone: .ok)
            } else {
              Pill(Text("Checked", tableName: "Yuyu"), tone: .ok)
            }
            Image(icon: .chevronRight).font(Typography.icon(13, .semibold)).foregroundStyle(Palette.faint)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      } header: {
        HStack {
          Text("Server", tableName: "Yuyu")
          Spacer()
          Pill(Text("Not signed in", tableName: "Yuyu"), tone: .neutral)
        }
      }

      // Card 2: Internet use
      Section {
        policyMarkRow(
          icon: .globe,
          tone: .neutral,
          title: Text("No official service, public relays, marketplace or public updates", tableName: "Yuyu"),
          note: Text("Everything goes through your company’s network", tableName: "Yuyu")
        )
      } header: {
        HStack {
          Text("Internet use", tableName: "Yuyu")
          Spacer()
          Pill(Text("Off", tableName: "Yuyu"), tone: .neutral)
        }
      }

      // Card 3: Who can recover team content
      Section {
        if discovery.recovery == .companyOptional {
          policyMarkRow(
            icon: .alert,
            tone: .warn,
            title: Text("Teams can choose to let your company recover content", tableName: "Yuyu"),
            note: Text(
              "It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose.",
              tableName: "Yuyu")
          )
        } else {
          policyMarkRow(
            icon: .lock,
            tone: .ok,
            title: Text("Only members’ devices can open team content", tableName: "Yuyu"),
            note: Text("Not your company, not the server’s admins.", tableName: "Yuyu")
          )
        }
        policyMarkRow(
          icon: .checkCircle,
          tone: .ok,
          title: Text("Your own content isn’t included", tableName: "Yuyu"),
          note: Text("Your skills, prompts, memory and sessions never go up.", tableName: "Yuyu")
        )
      } header: {
        HStack {
          Text("Who can recover team content", tableName: "Yuyu")
          Spacer()
          if discovery.recovery == .companyOptional {
            Pill(Text("Each team decides", tableName: "Yuyu"), tone: .warn)
          } else {
            Pill(Text("Members only", tableName: "Yuyu"), tone: .ok)
          }
        }
      }

      // Collapsed Details (Section 3: Server ID, Issuer, Valid, Full fingerprint, Sign-in service, Minimum version)
      Section {
        DisclosureGroup(isExpanded: $showDetails) {
          LabeledContent {
            Text(verbatim: discovery.instanceId)
              .font(Typography.mono(12, relativeTo: .caption))
              .foregroundStyle(Palette.ink2)
              .lineLimit(1)
              .truncationMode(.middle)
          } label: {
            Text("Server ID", tableName: "Yuyu")
          }
          if let certIssuer {
            LabeledContent {
              Text(verbatim: certIssuer)
                .foregroundStyle(Palette.ink2)
                .multilineTextAlignment(.trailing)
            } label: {
              Text("Issuer", tableName: "Yuyu")
            }
          }
          if let start = certificate?.notBefore ?? pinnedCertificate?.notBefore,
            let end = certificate?.notAfter ?? pinnedCertificate?.notAfter
          {
            let range =
              "\(start.formatted(date: .abbreviated, time: .omitted)) – \(end.formatted(date: .abbreviated, time: .omitted))"
            LabeledContent {
              Text(verbatim: range).foregroundStyle(Palette.ink2)
            } label: {
              Text("Valid", tableName: "Yuyu")
            }
          }
          if let certHex {
            VStack(alignment: .leading, spacing: 4) {
              Text("Full fingerprint (SHA-256)", tableName: "Yuyu")
                .font(Typography.facts)
                .foregroundStyle(Palette.ink3)
              Text(verbatim: CertificateVerifier.formatFingerprintPhoneLines(certHex).joined(separator: "\n"))
                .font(Typography.mono(12.5, relativeTo: .caption))
                .foregroundStyle(Palette.ink2)
                .textSelection(.enabled)
            }
            .padding(.vertical, 2)
          }
          if let oidcHost {
            LabeledContent {
              Text(verbatim: oidcHost).font(Typography.mono(12.5, relativeTo: .caption)).foregroundStyle(Palette.ink2)
            } label: {
              Text("Sign-in service", tableName: "Yuyu")
            }
          }
          LabeledContent {
            Text(verbatim: discovery.minimumClientVersion.description)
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
    .formPage(Text("Add company server", tableName: "Yuyu"))
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 8) {
        if let signInDomain = oidcHost ?? CanonicalOrigin.host(of: origin), policy.canSignIn {
          Text(
            "Signing in switches you to \(discovery.name). Your own computers keep running, and you can switch back any time.",
            tableName: "Yuyu"
          )
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          Text(
            "Next, your phone asks to use \(signInDomain) to sign in. Choose Continue.",
            tableName: "Yuyu"
          )
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink2)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
        } else {
          Text(
            "Nothing about your account is sent until you confirm.",
            tableName: "Yuyu"
          )
          .font(Typography.scaled(12.5, relativeTo: .caption))
          .foregroundStyle(Palette.ink3)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
        }

        let stacked = dynamicTypeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
          Button {
            dismiss()
          } label: {
            Text("Cancel")
              .lineLimit(nil)
              .fixedSize(horizontal: false, vertical: true)
          }
          .buttonStyle(.secondary(.large, fill: true))
          .disabled(loading)

          Button {
            confirmAndSignIn(origin: origin, discovery: discovery, pin: pinnedCertificate, signInNow: true)
          } label: {
            Text("Trust and sign in", tableName: "Yuyu")
              .lineLimit(nil)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
          }
          .buttonStyle(.primary(.large, fill: true))
          .disabled(loading || !policy.canSignIn)
        }

        Button {
          confirmAndSignIn(origin: origin, discovery: discovery, pin: pinnedCertificate, signInNow: false)
        } label: {
          Text("Save and sign in later", tableName: "Yuyu")
            .font(Typography.scaled(13.5, .medium, relativeTo: .footnote))
        }
        .buttonStyle(.ghost(.small))
        .disabled(loading || policy.blockingReasons.contains(.blockedByManagedPolicy))
      }
      .padding(.horizontal, 16)
      .padding(.top, 10)
      .padding(.bottom, 12)
      .background(.ultraThinMaterial)
      .overlay(alignment: .top) { Palette.line.frame(height: 0.5) }
    }
  }

  // MARK: - Actions

  private func pasteFromClipboard() {
    guard let pasted = UIPasteboard.general.string else { return }
    let trimmed = pasted.trimmingCharacters(in: .whitespacesAndNewlines)
    let extracted = CertificateVerifier.extractSetupInput(trimmed)
    if let origin = extracted.origin {
      addressInput = origin
      errorMessage = nil
      existingServerMatch = nil
    } else {
      addressInput = trimmed
      errorMessage = nil
      existingServerMatch = nil
    }
  }

  private func probeAddress() {
    errorMessage = nil
    existingServerMatch = nil
    let raw = addressInput.trimmingCharacters(in: .whitespacesAndNewlines)
    let extracted = CertificateVerifier.extractSetupInput(raw)
    let candidateRaw = extracted.origin ?? raw
    if candidateRaw.lowercased().hasPrefix("http://") {
      errorMessage = String(localized: "Company server addresses start with https://.", table: "Yuyu")
      return
    }
    guard let origin = CanonicalOrigin.normalize(candidateRaw) else {
      errorMessage = String(
        localized: "That’s not an address. Start with https://, like https://yuyu.example.com",
        table: "Yuyu")
      return
    }
    if let host = CanonicalOrigin.host(of: origin), InstanceEgressGuard.isOfficialHost(host) {
      errorMessage = String(
        localized: "This is the official Yuyu Code service. Choose Official service in the server list instead.",
        table: "Yuyu")
      return
    }
    if let managed = app.instanceStore.managedConfig, let locked = managed.lockedOrigin, origin != locked {
      errorMessage = String(
        localized: "This phone can only use \(managed.lockedName ?? locked).",
        table: "Yuyu")
      return
    }
    if let existing = app.instanceStore.instance(forOrigin: origin), !existing.isOfficial {
      existingServerMatch = existing
      return
    }

    let host = CanonicalOrigin.host(of: origin) ?? origin
    let previousPin = app.instanceStore.instance(forOrigin: origin)?.pinnedCertificate
    loading = true
    loadingHost = host
    slowConnection = false
    slowTimerTask?.cancel()
    slowTimerTask = Task {
      try? await Task.sleep(for: .seconds(10))
      if !Task.isCancelled && loading { slowConnection = true }
    }

    Task {
      defer {
        loading = false
        slowConnection = false
        slowTimerTask?.cancel()
      }
      do {
        let result = try await InstanceTransport.probe(
          origin: origin,
          previousPin: previousPin,
          managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
          switch result {
          case .verified(let cert, let discovery, let systemTrusted):
            let keptPin = CertificateVerifier.certificateToKeep(
              presented: cert, origin: origin, host: host, systemTrusted: systemTrusted, previousPin: previousPin,
              managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
            stage = .reviewServer(
              origin: origin,
              certificate: cert,
              pinnedCertificate: keptPin,
              systemTrusted: systemTrusted,
              discovery: discovery)
          case .needsTrust(let cert, let prev, let isChanged):
            stage = .verifyCertificate(
              origin: origin,
              host: host,
              certificate: cert,
              previousPin: prev,
              isChanged: isChanged)
          case .needsSystemTrust:
            break
          case .rejected(let reason, let cert):
            stage = .rejectedCertificate(origin: origin, host: host, reason: reason, certificate: cert)
          }
        }
      } catch {
        errorMessage = friendlyProbeError(error, host: host)
      }
    }
  }

  private func fetchDiscoveryAfterTrust(origin: String, cert: X509CertificateInfo, pin: PinnedCertificate) {
    errorMessage = nil
    let host = CanonicalOrigin.host(of: origin) ?? origin
    loading = true
    loadingHost = host
    Task {
      defer { loading = false }
      do {
        let discovery = try await InstanceTransport.fetchDiscovery(
          origin: origin,
          pinnedCertificate: pin,
          managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
          stage = .reviewServer(
            origin: origin,
            certificate: cert,
            pinnedCertificate: pin,
            systemTrusted: false,
            discovery: discovery)
        }
      } catch let error as InstanceCertificateChangedError {
        stage = .verifyCertificate(
          origin: origin,
          host: host,
          certificate: error.presented,
          previousPin: error.previous,
          isChanged: true)
      } catch {
        errorMessage = friendlyProbeError(error, host: host)
        stage = .enterAddress
      }
    }
  }

  private func confirmAndSignIn(
    origin: String,
    discovery: InstanceDiscovery,
    pin: PinnedCertificate?,
    signInNow: Bool
  ) {
    errorMessage = nil
    loading = true
    Task {
      defer { loading = false }
      do {
        let saved = try app.addAndActivateCompanyServer(
          discovery: discovery,
          origin: origin,
          pinnedCertificate: pin)
        if signInNow {
          let result = await app.account.signIn(using: webAuthenticationSession)
          if case .signedOut(_, let failure?) = result {
            errorMessage = failure.notice
            return
          }
        }
        if let onFinished {
          onFinished(saved)
        } else {
          dismiss()
        }
      } catch let error as InstanceStoreError {
        switch error {
        case .instanceIdChanged:
          let host = CanonicalOrigin.host(of: origin) ?? origin
          errorMessage = String(
            localized:
              "\(host) is now a different server. It isn’t the one you trusted, so Yuyu Code stopped and sent nothing.",
            table: "Yuyu")
        case .blockedByManagedPolicy:
          errorMessage = String(localized: "This server isn’t allowed by your company’s settings.", table: "Yuyu")
        default:
          errorMessage = String(
            localized:
              "Something went wrong on \(discovery.name). Try again in a bit, and tell IT if it keeps happening.",
            table: "Yuyu")
        }
      } catch {
        errorMessage = error.localizedDescription
      }
    }
  }

  private func friendlyProbeError(_ error: any Error, host: String) -> String {
    if let serviceErr = error as? AccountServiceError {
      if serviceErr.code == "redirect_refused" {
        return String(
          localized:
            "This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address.",
          table: "Yuyu")
      }
      if serviceErr.status >= 500 {
        return String(
          localized: "Something went wrong on \(host). Try again in a bit, and tell IT if it keeps happening.",
          table: "Yuyu")
      }
      return String(
        localized: "This isn’t a Yuyu Code company server. Check the address or ask IT.",
        table: "Yuyu")
    }
    if let discoveryErr = error as? InstanceDiscoveryError {
      switch discoveryErr {
      case .originMismatch:
        return String(
          localized:
            "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address.",
          table: "Yuyu")
      default:
        return String(
          localized: "This isn’t a Yuyu Code company server. Check the address or ask IT.",
          table: "Yuyu")
      }
    }
    if let urlErr = error as? URLError, urlErr.code == .notConnectedToInternet {
      return String(localized: "This phone is offline. Connect, then try again.", table: "Yuyu")
    }
    if let urlErr = error as? URLError, urlErr.code == .timedOut {
      return String(
        localized: "\(host) didn’t answer. Check that you’re on your company’s network or VPN.",
        table: "Yuyu")
    }
    return String(
      localized:
        "Can’t reach \(host). Check that you’re on your company’s network or VPN, and that the address is right.",
      table: "Yuyu")
  }

  // MARK: - QR Scanner

  private func openScanner() {
    scanningQR = true
    cameraAccess = .checking
    Task { cameraAccess = await CameraAccess.request() }
  }

  private var qrScannerSheet: some View {
    NavigationStack {
      Group {
        switch cameraAccess {
        case .checking:
          ProgressView()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .ready:
          QRScanner(scans: scanCount) { payload in
            let extracted = CertificateVerifier.extractSetupInput(payload)
            if let origin = extracted.origin {
              addressInput = origin
              errorMessage = nil
              existingServerMatch = nil
              scanningQR = false
            } else {
              scanCount += 1
            }
          }
          .ignoresSafeArea()
        case .denied, .unsupported:
          VStack(spacing: 16) {
            ContentUnavailableView(
              verbatim: String(localized: "No camera access", table: "Yuyu"),
              image: .scan,
              description: Text(
                "No camera access. You can paste the setup text from IT instead.",
                tableName: "Yuyu"))
            Button {
              pasteFromClipboard()
              scanningQR = false
            } label: {
              Text("Paste", tableName: "Yuyu")
            }
            .buttonStyle(.primary(.regular))
          }
          .padding()
        }
      }
      .navigationTitle(Text("Scan QR", tableName: "Yuyu"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { scanningQR = false }
        }
      }
    }
  }

  // MARK: - Row Builders

  private func reviewLine<Value: View>(
    title: Text,
    note: Text?,
    @ViewBuilder value: () -> Value
  ) -> some View {
    let stacked = dynamicTypeSize.isAccessibilitySize
    let layout =
      stacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
    return layout {
      VStack(alignment: .leading, spacing: 2) {
        title
          .font(Typography.scaled(15.5, .medium, relativeTo: .callout))
          .foregroundStyle(Palette.ink)
        if let note {
          note
            .font(Typography.facts)
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      if !stacked { Spacer(minLength: 8) }
      value()
    }
    .padding(.vertical, 3)
    .accessibilityElement(children: .combine)
  }

  private func policyMarkRow(icon: ImageResource, tone: Tone, title: Text, note: Text) -> some View {
    HStack(alignment: .top, spacing: 12) {
      Image(icon: icon)
        .font(Typography.icon(17))
        .foregroundStyle(tone == .neutral ? Palette.ink2 : tone.ink)
        .frame(width: 22, height: 22)
        .padding(.top, 1)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        title
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
          .fixedSize(horizontal: false, vertical: true)
        note
          .font(Typography.facts)
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(.vertical, 3)
    .accessibilityElement(children: .combine)
  }

  private func policyBlockMessages(_ policy: InstancePolicy, serverName: String, currentVersion: String) -> [String] {
    policy.blockingReasons.map { reason in
      switch reason {
      case .clientUpgradeRequired(_, let minimum):
        return String(
          localized: "\(serverName) needs version \(minimum) or later. This phone has \(currentVersion).",
          table: "Yuyu")
      case .unsupportedCapabilities:
        return String(
          localized:
            "This version is missing a safety feature your company requires. Update Yuyu Code, then try again.",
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
}
