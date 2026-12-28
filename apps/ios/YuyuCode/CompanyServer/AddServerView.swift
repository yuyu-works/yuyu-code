import AuthenticationServices
import SwiftUI
import YuyuKit

/// A page of adding a company server.
struct AddServerView: View {
  let page: AddServerPage

  var body: some View {
    switch page.step {
    case .address: AddressStep(page: page, flow: page.flow)
    case .certificate(let certificate, let previous):
      CertificateStep(page: page, flow: page.flow, certificate: certificate, previous: previous)
    case .install(let certificate): InstallStep(page: page, flow: page.flow, certificate: certificate)
    case .stopped(let trouble): TroubleStep(page: page, flow: page.flow, trouble: trouble, signsIn: false)
    case .review(let candidate): ReviewStep(page: page, flow: page.flow, candidate: candidate)
    case .signIn(let trouble): TroubleStep(page: page, flow: page.flow, trouble: trouble, signsIn: true)
    }
  }
}

extension AddServerFlow {
  fileprivate var title: String {
    isSetByCompany ? yuyuText("Connect to your company server") : yuyuText("Add company server")
  }

  /// Cancel, at the bottom of every page: it leaves them all, where the bar's back goes one step.
  fileprivate func cancel() -> StepButton {
    .init(title: String(localized: "Cancel")) { self.leave() }
  }
}

/// What went wrong with a try, over a page that has no field to say it under.
private struct ProblemBanner: View {
  let problem: AddServerProblem?

  var body: some View {
    if let problem {
      Section {
        Banner(tone: .bad, icon: .alert) {
          Text(verbatim: problem.text).fixedSize(horizontal: false, vertical: true)
        }
        .formBareRow()
      }
    }
  }
}

// MARK: - The address

private struct AddressStep: View {
  let page: AddServerPage
  @Bindable var flow: AddServerFlow
  @Environment(AppModel.self) private var app
  @FocusState private var focused: Bool
  @State private var scanning = false

  var body: some View {
    let busy = flow.isBusy(page)
    let problem = flow.problem(on: page)
    // The bar has no title over a page that opens on its own.
    CompanyStepPage(
      title: "", lines: [yuyuText("This only reads what the server shows everyone. Your account isn’t sent.")],
      cancel: flow.cancel(), next: next(busy: busy, problem: problem)
    ) {
      Section {
        StartCenterHead(
          title: Text(verbatim: flow.title),
          detail: flow.isSetByCompany ? Text(verbatim: yuyuText("Your company filled this in for you.")) : nil
        ) {
          Tile(icon: .serverStack, tone: .neutral, size: .large)
        }
        .padding(.top, 8)
        .formBareRow(inset: 0)
        Pill(Text("Not connected", tableName: "Yuyu"), tone: .neutral)
          .padding(.top, 10)
          .formBareRow()
      }

      Section {
        if flow.isSetByCompany {
          Text(verbatim: flow.address)
            .font(Typography.mono(15, relativeTo: .callout))
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
        } else {
          field(busy: busy)
        }
      } header: {
        Text("Address", tableName: "Yuyu")
      } footer: {
        FormFootnoteMark {
          if let problem {
            Text(verbatim: problem.text).foregroundStyle(problem.isWrong ? Palette.danger : Palette.ink2)
          } else if !flow.isSetByCompany {
            Text("The address from your company’s IT.", tableName: "Yuyu")
          }
        }
      }

      if busy { waiting }
    }
    .onAppear {
      if flow.address.isEmpty { focused = true }
    }
    .onChange(of: flow.address) { _, text in
      flow.clearProblem()
      // The whole text from IT, pasted: only its address goes here.
      if text.contains(where: \.isWhitespace) || text.hasPrefix("{") { read(text) }
    }
    .onChange(of: problem?.text) { _, text in
      if let text { AccessibilityNotification.Announcement(text).post() }
    }
    .sheet(isPresented: $scanning) {
      SetupScannerSheet(found: { read($0, scanned: true) }) { read($0) }
    }
  }

  private func next(busy: Bool, problem: AddServerProblem?) -> StepButton {
    if busy { return .init(title: yuyuText("Connecting…"), enabled: false) {} }
    if case .added(let server) = problem {
      return .init(title: yuyuText("Open \(server.name)")) { app.useServer(server.id) }
    }
    return .init(
      title: problem?.triesAgain == true ? yuyuText("Try again") : yuyuText("Next"),
      enabled: !flow.address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: connect)
  }

  private func connect() {
    focused = false
    flow.connect(from: page)
  }

  private func field(busy: Bool) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      TextField(text: $flow.address, prompt: Text(verbatim: "https://yuyu.example.com")) {
        Text("Address", tableName: "Yuyu")
      }
      .font(Typography.mono(15, relativeTo: .callout))
      .focused($focused)
      .keyboardType(.URL)
      .textContentType(.URL)
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .submitLabel(.next)
      .onSubmit { if !flow.address.isEmpty { connect() } }

      SetupInputButtons(isEmpty: flow.address.isEmpty, paste: { read($0) }, scan: { scanning = true }) {
        flow.address = ""
        focused = true
      }
    }
    .padding(.vertical, 4)
    .disabled(busy)
    .keptInSight(id: "address", while: focused)
  }

  /// Takes the address in a text from IT; false when there is none. What was pasted shows anyway, to be put right.
  @discardableResult
  private func read(_ text: String, scanned: Bool = false) -> Bool {
    let origin = CertificateVerifier.extractSetupInput(text).origin
    let next = origin ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
    if origin != nil || !scanned, flow.address != next { flow.address = next }
    return origin != nil
  }

  /// The next page in gray while the server is asked.
  private var waiting: some View {
    Section {
      VStack(alignment: .leading, spacing: 12) {
        Group {
          if flow.slow {
            Text("\(flow.host) hasn’t answered yet…", tableName: "Yuyu")
          } else {
            Text("Connecting to \(flow.host)…", tableName: "Yuyu")
          }
        }
        .font(Typography.scaled(14, .medium, relativeTo: .footnote))
        .foregroundStyle(Palette.ink2)
        VStack(alignment: .leading, spacing: 12) {
          ForEach(0..<3, id: \.self) { row in
            HStack {
              Text(verbatim: "Company server".prefix(row == 0 ? 7 : 14).description)
              Spacer()
              Text(verbatim: "yuyu.example.com".prefix(row == 1 ? 9 : 16).description)
            }
          }
        }
        .font(Typography.scaled(15, relativeTo: .subheadline))
        .redacted(reason: .placeholder)
        .accessibilityHidden(true)
      }
      .padding(.vertical, 4)
    } header: {
      Text("Server", tableName: "Yuyu")
    }
  }
}

extension AddServerProblem {
  /// A mistake or a failure, unlike a server that is there already.
  fileprivate var isWrong: Bool {
    if case .added = self { false } else { true }
  }
}

// MARK: - The certificate

private struct CertificateStep: View {
  let page: AddServerPage
  @Bindable var flow: AddServerFlow
  let certificate: X509CertificateInfo
  let previous: PinnedCertificate?

  var body: some View {
    let busy = flow.isBusy(page)
    let matched =
      CertificateVerifier.compareFingerprints(
        serverHex: certificate.sha256Fingerprint, userInput: flow.fingerprint) == .matched
    CompanyStepPage(
      title: previous == nil ? yuyuText("Check the certificate") : yuyuText("Certificate changed"),
      lines: [yuyuText("Nothing about your account is sent until you confirm.")],
      cancel: flow.cancel(),
      next: .init(title: busy ? yuyuText("Connecting…") : yuyuText("Next"), enabled: matched && !busy) {
        flow.trust(certificate, from: page)
      }
    ) {
      ProblemBanner(problem: flow.problem(on: page))
      CertificateCheck(
        certificate: certificate, previous: previous, server: flow.server, origin: flow.origin,
        fingerprint: $flow.fingerprint, changeAddress: flow.isSetByCompany ? nil : { flow.changeAddress() }
      ) {
        flow.trust(certificate, from: page)
      }
    }
  }
}

private struct InstallStep: View {
  let page: AddServerPage
  let flow: AddServerFlow
  let certificate: X509CertificateInfo
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let busy = flow.isBusy(page)
    let stillUnknown = flow.unchanged == page.id
    CompanyStepPage(
      title: flow.title, cancel: flow.cancel(),
      next: .init(
        title: busy ? yuyuText("Connecting…") : yuyuText("I’ve installed it, try again"), enabled: !busy
      ) { flow.probe(from: page) }
    ) {
      ProblemBanner(problem: flow.problem(on: page))
      InstallCertificate(certificate: certificate, origin: flow.origin, stillUnknown: stillUnknown)
    }
    .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: stillUnknown)
  }
}

// MARK: - What stops it

/// One thing keeps the server from being added, or signed in to: what it is, and the way on. It stays while the
/// user tries again.
private struct TroubleStep: View {
  let page: AddServerPage
  let flow: AddServerFlow
  let trouble: CompanyTrouble
  /// Whether the server is saved, and trying again opens the browser.
  let signsIn: Bool
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession
  @State private var removing = false
  @State private var updatesElsewhere = false

  var body: some View {
    let words = app.words(for: trouble, server: flow.server, host: flow.host, updatesElsewhere: updatesElsewhere)
    CompanyStepPage(title: flow.title, cancel: cancel, next: next) {
      ProblemBanner(problem: flow.problem(on: page))
      Section {
        VStack(spacing: 14) {
          CompanyMessageHead(words: words)
          // Where updates come from. Nothing here tries again on its own, as the server's own page says.
          if trouble.needsUpdate, let note = words.note {
            Text(verbatim: note)
              .font(Typography.facts)
              .foregroundStyle(Palette.ink3)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, 24)
          }
        }
        .padding(.vertical, 28)
        .formBareRow(inset: 0)
      }
      if let certificate = trouble.certificate {
        Section {
          CopyRow(title: Text("Copy details", tableName: "Yuyu")) {
            certificate.details(origin: flow.origin, checked: false)
          }
        }
      }
    }
    .removesServer(flow.known, isPresented: $removing) { flow.removeReplaced(from: page) }
  }

  private var cancel: StepButton {
    signsIn ? .init(title: yuyuText("company.signIn.notNow")) { flow.leave() } : flow.cancel()
  }

  private var next: StepButton? {
    let busy = flow.isBusy(page)
    let probe = { flow.probe(from: page) }
    let signIn = { flow.signIn(from: page, using: webAuthenticationSession) }
    switch trouble {
    case .certificateRejected(.hostnameMismatch, _), .certificateRejected(.originHostMismatch, _):
      guard !flow.isSetByCompany else { break }
      return .init(title: yuyuText("Change address")) { flow.changeAddress() }
    case .updateRequired, .missingFeature:
      guard !app.companyManagesDevice else { return nil }
      return .init(title: CompanyAction.checkForUpdates.title) {
        openURL(.updates) { opened in updatesElsewhere = !opened }
      }
    case .settingsOutdated:
      return .init(title: busy ? yuyuText("Connecting…") : yuyuText("Check again"), enabled: !busy, action: probe)
    case .replaced:
      return .init(title: CompanyAction.remove.title, enabled: !busy, kind: .danger) { removing = true }
    case .signIn(.certificateChanged), .signIn(.certificateUntrusted):
      return .init(
        title: busy ? yuyuText("Connecting…") : CompanyAction.certificate.title, enabled: !busy, action: probe)
    case .disabled:
      // Nowhere to go back to among the welcome pages, whose Not now says it already.
      guard !flow.onboarding else { return nil }
      return .init(title: CompanyAction.personal.title) { flow.giveUp() }
    default: break
    }
    if signsIn { return .init(title: yuyuText("Try again"), enabled: !busy, action: signIn) }
    return .init(title: busy ? yuyuText("Connecting…") : yuyuText("Try again"), enabled: !busy, action: probe)
  }
}

// MARK: - The server

/// What the server says of itself and what using it means, before the user trusts it with a sign-in.
private struct ReviewStep: View {
  let page: AddServerPage
  let flow: AddServerFlow
  let candidate: AddServerFlow.Candidate
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.webAuthenticationSession) private var webAuthenticationSession

  private var discovery: InstanceDiscovery { candidate.discovery }
  private var signInHost: String? {
    discovery.identityProviders.first { $0.type == "oidc" }?.issuer.flatMap(CanonicalOrigin.host)
  }

  var body: some View {
    CompanyStepPage(
      title: flow.title, lines: lines, cancel: flow.cancel(),
      next: .init(title: yuyuText("Trust and sign in"), enabled: !flow.isBusy(page)) {
        flow.signIn(to: candidate, from: page, using: webAuthenticationSession)
      }
    ) {
      ProblemBanner(problem: flow.problem(on: page))
      facts
      ServerPromises(recovery: discovery.recovery)
      details
      if flow.keepsOwnComputers {
        Section {
          Text(
            verbatim: yuyuText(
              "Signing in switches you to \(discovery.name). Your own computers keep running, and you can switch back any time."
            )
          )
          .font(Typography.scaled(13, relativeTo: .footnote))
          .foregroundStyle(Palette.ink3)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
          .formBareRow()
        }
      }
    }
  }

  private var lines: [String] {
    var lines = [
      yuyuText("Next, you’ll be asked if Yuyu Code can use your company’s site to sign in. Choose Continue.")
    ]
    // The browser knows nothing of a certificate checked here.
    if !candidate.systemTrusted {
      lines.append(
        yuyuText(
          "If your browser says the site isn’t private, this device doesn’t have your company’s certificate yet. Don’t continue there. Ask IT to install it, then try again."
        ))
    }
    return lines
  }

  private var facts: some View {
    Section {
      CompanyFact(title: Text("Address", tableName: "Yuyu")) {
        VStack(alignment: textSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
          Text(verbatim: candidate.origin)
            .font(Typography.mono(13, relativeTo: .footnote))
            .foregroundStyle(Palette.ink)
          if !flow.isSetByCompany { ChangeAddressButton { flow.changeAddress() } }
        }
      }
      // A checked fingerprint is of this very server; the system's trust says only that the address is its own.
      CompanyFact(
        Text("Company", tableName: "Yuyu"), discovery.name,
        note: candidate.systemTrusted ? yuyuText("The server chose this name. Go by the address above.") : nil)
      CompanyFact(
        title: Text("How you sign in", tableName: "Yuyu"), note: yuyuText("Separate from your Yuyu Code account.")
      ) {
        VStack(alignment: textSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
          Text("Company account, in your browser", tableName: "Yuyu")
          if let signInHost {
            Text(verbatim: signInHost)
              .font(Typography.mono(12.5, relativeTo: .caption))
              .foregroundStyle(Palette.ink3)
          }
        }
      }
      CompanyFact(title: Text("Certificate", tableName: "Yuyu"), note: certificateNote) {
        if candidate.systemTrusted {
          Pill(Text("Trusted", tableName: "Yuyu"), tone: .ok)
        } else {
          Pill(Text("Checked", tableName: "Yuyu"), tone: .ok)
        }
      }
    } header: {
      CompanyFactHeader(
        Text("Server", tableName: "Yuyu"), Pill(Text("Not signed in", tableName: "Yuyu"), tone: .neutral))
    }
  }

  private var certificateNote: String? {
    guard let end = candidate.certificate.notAfter?.companyDay else { return nil }
    return candidate.systemTrusted
      ? yuyuText("Issued by \(candidate.certificate.issuerSummary), valid until \(end).")
      : yuyuText("Issued to \(flow.host), valid until \(end).")
  }

  private var details: some View {
    Section {
      DisclosureGroup {
        CompanyFact(Text("Server ID", tableName: "Yuyu"), code: discovery.instanceId)
        CertificateFacts(candidate.certificate, checked: true)
        if let signInHost { CompanyFact(Text("Sign-in service", tableName: "Yuyu"), code: signInHost) }
        CompanyFact(
          Text("Minimum version", tableName: "Yuyu"), code: discovery.minimumClientVersion.description)
      } label: {
        Text("Details", tableName: "Yuyu").foregroundStyle(Palette.ink)
      }
    }
  }
}

/// What a company server means for the user: where the app connects to, and who can open a team's content.
private struct ServerPromises: View {
  let recovery: InstanceRecovery

  var body: some View {
    Section {
      promise(
        .globe, tone: .neutral, yuyuText("No official service, public relays, marketplace or public updates"),
        note: yuyuText("Everything goes through your company’s network"))
    } header: {
      CompanyFactHeader(Text("Internet use", tableName: "Yuyu"), Pill(Text("Off", tableName: "Yuyu"), tone: .neutral))
    }
    Section {
      if recovery == .companyOptional {
        // The company's choice, not a warning.
        promise(
          .users, tone: .neutral, yuyuText("Teams can choose to let your company recover content"),
          note: yuyuText(
            "It takes two people to approve, goes to one chosen device, and is always on record. Before you join a team, you’ll see what it chose."
          ))
      } else {
        promise(
          .lock, tone: .ok, yuyuText("Only members’ devices can open team content"),
          note: yuyuText("Not your company, not the server’s admins."))
      }
      promise(
        .checkCircle, tone: .ok, yuyuText("Your own content isn’t included"),
        note: yuyuText("Your skills, prompts, memory and sessions never go up."))
    } header: {
      CompanyFactHeader(
        Text("Who can recover team content", tableName: "Yuyu"),
        recovery == .companyOptional
          ? Pill(Text("Each team decides", tableName: "Yuyu"), tone: .neutral)
          : Pill(Text("Members only", tableName: "Yuyu"), tone: .ok))
    }
  }

  private func promise(_ icon: ImageResource, tone: Tone, _ title: String, note: String) -> some View {
    HStack(alignment: .top, spacing: 12) {
      Image(icon: icon)
        .font(Typography.icon(17))
        .foregroundStyle(tone == .neutral ? Palette.ink2 : tone.ink)
        .frame(width: 22, height: 22)
        .padding(.top, 1)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: title)
          .font(Typography.scaled(15, .medium, relativeTo: .subheadline))
          .foregroundStyle(Palette.ink)
        Text(verbatim: note).font(Typography.facts).foregroundStyle(Palette.ink3)
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.vertical, 3)
    .accessibilityElement(children: .combine)
  }
}
