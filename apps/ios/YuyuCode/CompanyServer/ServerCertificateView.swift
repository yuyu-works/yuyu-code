import SwiftUI
import YuyuKit
import os

/// A saved company server's certificate, compared with the one it answers with now. Looking changes nothing: the
/// app stays connected and signed in. A new certificate counts once it was checked with IT.
struct ServerCertificateView: View {
  let id: String
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var answer: Answer?
  @State private var asking = false
  @State private var fingerprint = ""
  /// The new certificate the user checked here, which this device may still not know.
  @State private var trusted: PinnedCertificate?
  /// It was installed, says the user, and iOS still does not know it.
  @State private var stillUnknown = false
  @State private var removing = false

  private enum Answer {
    case trusted(X509CertificateInfo)
    case trouble(CompanyTrouble)
    case superseded
  }

  private var server: ServerInstance? { app.instances.first { $0.id == id } }

  var body: some View {
    if let server {
      CompanyStepPage(title: yuyuText("Check certificate"), cancel: cancel, next: next(server)) {
        switch answer {
        case nil: connecting(server)
        case .superseded:
          Section {
            CompanyFact(Text("Address", tableName: "Yuyu"), code: server.origin)
          }
        case .trusted(let certificate): good(certificate, of: server)
        case .trouble(.certificateChanged(let previous, let presented)):
          CertificateCheck(
            certificate: presented, previous: previous, server: server.displayTitle, origin: server.origin,
            fingerprint: $fingerprint
          ) { trust(presented, of: server) }
        case .trouble(.certificateNotInstalled(let certificate)):
          InstallCertificate(certificate: certificate, origin: server.origin, stillUnknown: stillUnknown)
        case .trouble(let trouble): message(trouble, server: server)
        }
      }
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: stillUnknown)
      .removesServer(server, isPresented: $removing) { dismiss() }
      .onAppear(perform: start)
      .task { if answer == nil { await check() } }
    }
  }

  // MARK: Buttons

  private var cancel: StepButton? {
    switch answer {
    case .trouble, .superseded: .init(title: yuyuText("Not now")) { dismiss() }
    default: nil
    }
  }

  private func next(_ server: ServerInstance) -> StepButton {
    let retry = { (title: String) in
      StepButton(title: asking ? yuyuText("Connecting…") : title, enabled: !asking) { Task { await check() } }
    }
    switch answer {
    case nil: return retry(yuyuText("Connecting…"))
    case .superseded: return retry(yuyuText("Check again"))
    case .trusted: return .init(title: yuyuText("Done")) { dismiss() }
    case .trouble(.certificateChanged(_, let presented)):
      let matched =
        CertificateVerifier.compareFingerprints(serverHex: presented.sha256Fingerprint, userInput: fingerprint)
        == .matched
      return .init(
        title: asking ? yuyuText("Connecting…") : yuyuText("Trust new certificate"), enabled: matched && !asking
      ) { trust(presented, of: server) }
    case .trouble(.certificateNotInstalled): return retry(yuyuText("I’ve installed it, try again"))
    case .trouble(.replaced): return .init(title: CompanyAction.remove.title, kind: .danger) { removing = true }
    case .trouble(.settingsOutdated): return retry(yuyuText("Check again"))
    case .trouble: return retry(yuyuText("Try again"))
    }
  }

  // MARK: What it found

  private func good(_ certificate: X509CertificateInfo, of server: ServerInstance) -> some View {
    // One this device knows by itself may be new, which is nothing to check.
    let pin = server.pinnedCertificate
    let same = pin?.sha256Fingerprint == certificate.sha256Fingerprint ? pin : nil
    let end = certificate.notAfter?.companyDay ?? ""
    return Group {
      Section {
        CompanyMessageHead(
          words: same.map {
            CompanyWords(
              icon: .shieldCheck, tone: .ok, title: yuyuText("Certificate unchanged"),
              text: yuyuText("Checked on \($0.trustedAt.companyDay). Valid until \(end)."))
          }
            ?? CompanyWords(
              icon: .shieldCheck, tone: .ok, title: yuyuText("Trusted by this device"),
              text: yuyuText("Issued by \(certificate.issuerSummary), valid until \(end)."))
        )
        .padding(.vertical, 28)
        .formBareRow(inset: 0)
      }
      Section {
        CompanyFact(Text("Address", tableName: "Yuyu"), code: server.origin)
        DisclosureGroup {
          CertificateFacts(certificate, checked: true)
        } label: {
          Text("Details", tableName: "Yuyu").foregroundStyle(Palette.ink)
        }
      }
    }
  }

  private func message(_ trouble: CompanyTrouble, server: ServerInstance) -> some View {
    Group {
      Section {
        CompanyMessageHead(
          words: app.words(
            for: trouble, server: server.displayTitle, host: server.displayHost, lastSeen: server.lastVerifiedAt)
        )
        .padding(.vertical, 28)
        .formBareRow(inset: 0)
      }
      if let certificate = trouble.certificate {
        Section {
          CopyRow(title: Text("Copy details", tableName: "Yuyu")) {
            certificate.details(origin: server.origin, checked: false)
          }
        }
      }
    }
  }

  /// The page in gray until the server answers.
  private func connecting(_ server: ServerInstance) -> some View {
    Group {
      Section {
        CompanyMessageHead(
          words: CompanyWords(
            icon: .shieldCheck, tone: .neutral, title: yuyuText("Certificate unchanged"),
            text: yuyuText("Checked on \(Date.now.companyDay). Valid until \(Date.now.companyDay)."))
        )
        .redacted(reason: .placeholder)
        .padding(.vertical, 28)
        .formBareRow(inset: 0)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Connecting to \(server.displayHost)…", tableName: "Yuyu"))
      }
      Section {
        CompanyFact(Text("Address", tableName: "Yuyu"), code: server.origin)
      }
    }
  }

  // MARK: Asking the server

  /// Begins with what is known of the certificate already, such as from Home.
  private func start() {
    guard answer == nil, id == app.activeInstance.id else { return }
    if let known = app.companyWatch.trouble, known.isCertificate { answer = .trouble(known) }
    #if DEBUG
      if answer == nil, app.companyWatch.staged, let certificate = YouGallery.certificate(of: server) {
        answer = .trusted(certificate)
      }
    #endif
  }

  private func trust(_ certificate: X509CertificateInfo, of server: ServerInstance) {
    guard !asking else { return }
    trusted = certificate.pinned(forOrigin: server.origin, host: server.displayHost)
    Task { await check() }
  }

  private func check() async {
    guard !asking, var asked = server else { return }
    asking = true
    defer { asking = false }
    let began = ContinuousClock.now
    if let trusted { asked.pinnedCertificate = trusted }
    let request = app.beginCompanyRead(asked.origin)
    let result: Result<InstanceProbeResult, any Error>
    do { result = .success(try await app.probe(asked)) } catch { result = .failure(error) }
    guard !Task.isCancelled else { return }
    // A newer check supersedes both a certificate and an error. Let the user check the current server afresh.
    guard app.companyReads.isCurrent(request) else {
      trusted = nil
      fingerprint = ""
      stillUnknown = false
      answer = .superseded
      return
    }
    let found: Answer?
    switch result {
    case .success(let reply): found = take(reply, request: request)
    case .failure(let error): found = .trouble(CompanyTrouble(error))
    }
    guard let found else { return dismiss() }
    if case .trouble(.certificateNotInstalled) = answer, case .trouble(.certificateNotInstalled) = found {
      stillUnknown = true
    }
    if case .trouble(.certificateChanged(_, let presented)) = found, let trusted,
      trusted.sha256Fingerprint != presented.sha256Fingerprint
    {
      // Yet another certificate than the one just checked.
      self.trusted = nil
      fingerprint = ""
    }
    answer = found
    // Keep the retry button busy briefly without delaying the application of a current result.
    try? await Task.sleep(until: began + .seconds(0.6))
  }

  /// Takes what the server answered; nil when it is the certificate just checked, which ends the page.
  private func take(_ result: InstanceProbeResult, request: CompanyDiscoveryOrder.Request) -> Answer? {
    var checked = false
    if case .verified(let certificate, _, _) = result, let trusted,
      trusted.sha256Fingerprint == certificate.sha256Fingerprint
    {
      do {
        try app.updateCompanyServerPin(trusted, for: id)
        checked = true
      } catch {
        Logger.server.error("Could not keep the new certificate: \(error.localizedDescription)")
        app.toast = Toast(message: AddServerProblem.notSaved.text, action: String(localized: "OK")) {}
        return answer
      }
    }
    guard let server else { return nil }
    let trouble = app.take(result, from: server, request: request)
    if server.id == app.activeInstance.id { app.companyWatch.learn(trouble) }
    if let trouble { return .trouble(trouble) }
    guard !checked, case .verified(let certificate, _, _) = result else { return nil }
    return .trusted(certificate)
  }
}
