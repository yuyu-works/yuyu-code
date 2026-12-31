import AuthenticationServices
import Observation
import SwiftUI
import YuyuKit
import os

/// A page of adding a company server, on the stack that opened it, so the system's own back works at every step.
struct AddServerPage: Hashable, Identifiable {
  enum Step {
    case address
    /// Comparing the certificate with IT's fingerprint; `previous` is the one trusted before.
    case certificate(X509CertificateInfo, previous: PinnedCertificate?)
    /// How to put the certificate on this device, without which iOS refuses it.
    case install(X509CertificateInfo)
    /// The server cannot be added as it is now.
    case stopped(CompanyTrouble)
    case review(AddServerFlow.Candidate)
    /// The sign-in did not finish.
    case signIn(CompanyTrouble)
  }

  let id = UUID()
  let flow: AddServerFlow
  let step: Step

  static func == (one: Self, other: Self) -> Bool { one.id == other.id }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

/// Adds a company server: its address, its certificate where this device does not know it, what the server says of
/// itself, then the sign-in there. Going back keeps what was filled in. Nothing is saved before the user trusts the
/// server, and the app changes to it only once they are signed in.
@Observable
final class AddServerFlow {
  /// A server that answered and can be used, for the user to look over.
  struct Candidate {
    let origin: String
    let discovery: InstanceDiscovery
    let certificate: X509CertificateInfo
    /// What this device will expect of the server from now on; nil where the system's trust is enough.
    let pin: PinnedCertificate?
    let systemTrusted: Bool
    let request: CompanyDiscoveryOrder.Request
  }

  /// As typed, pasted or scanned.
  var address = ""
  /// The fingerprint from IT.
  var fingerprint = ""
  /// Among the welcome pages, where there is no server to go back to yet.
  let onboarding: Bool
  /// The address the pages are about.
  private(set) var origin = ""
  /// What the server calls itself, once its certificate is trusted.
  private(set) var name: String?
  /// The request in progress has gone on for ten seconds.
  private(set) var slow = false
  /// The page whose last try found just what it already says.
  private(set) var unchanged: AddServerPage.ID?

  private var asking: AddServerPage.ID?
  private var problem: (page: AddServerPage.ID, what: AddServerProblem)?
  @ObservationIgnored let app: AppModel
  @ObservationIgnored private let path: Binding<[AppRoute]>
  @ObservationIgnored private let finished: () -> Void
  @ObservationIgnored private var task: Task<Void, Never>?
  /// The certificate confirmed on these pages, which the server has to answer with from then on.
  @ObservationIgnored private var trusted: PinnedCertificate?
  /// The certificate `fingerprint` was filled in for.
  @ObservationIgnored private var compared: String?
  /// The server as saved here, which can be signed in to again.
  @ObservationIgnored private(set) var saved: ServerInstance?

  /// - Parameters:
  ///   - address: what is known of it already.
  ///   - finished: runs once the app uses the new server.
  init(
    app: AppModel, path: Binding<[AppRoute]>, onboarding: Bool = false, address: String = "",
    finished: @escaping () -> Void = {}
  ) {
    self.app = app
    self.path = path
    self.onboarding = onboarding
    self.finished = finished
    self.address = app.instanceStore.managedConfig?.lockedOrigin ?? address
  }

  /// Opens the pages on the stack in front.
  static func open(in app: AppModel, address: String = "", finished: @escaping () -> Void = {}) {
    let flow = AddServerFlow(app: app, path: app.stackPath, address: address, finished: finished)
    app.open(.addServer(flow.firstPage))
  }

  var firstPage: AddServerPage {
    let page = AddServerPage(flow: self, step: .address)
    // Said before anything is typed.
    if !onboarding && !app.instanceStore.hasRoom(forOrigin: address) { problem = (page.id, .full) }
    return page
  }

  /// Leaves all of the pages at once.
  func leave() {
    task?.cancel()
    asking = nil
    path.wrappedValue.removeAll { route in
      if case .addServer(let page) = route { page.flow === self } else { false }
    }
  }

  // MARK: What the pages show

  var host: String { CanonicalOrigin.host(of: origin) ?? origin }

  /// How the pages call the server.
  var server: String { name ?? host }

  /// The company set the address through device management, so it is not typed.
  var isSetByCompany: Bool { app.instanceStore.managedConfig?.lockedOrigin != nil }

  /// Whether the page waits for an answer.
  func isBusy(_ page: AddServerPage) -> Bool { asking == page.id }

  func problem(on page: AddServerPage) -> AddServerProblem? { problem?.page == page.id ? problem?.what : nil }

  func clearProblem() { problem = nil }

  /// Whether the user's own computers are there to switch back to.
  var keepsOwnComputers: Bool { !onboarding && app.canUseOwnComputers }

  // MARK: What they do

  /// Reads the address and asks its server who it is.
  func connect(from page: AddServerPage) {
    guard asking != page.id else { return }
    do {
      let next = try readAddress()
      if next != origin {
        origin = next
        name = nil
        trusted = nil
        compared = nil
        fingerprint = ""
        if saved?.origin != next { saved = nil }
      }
      probe(from: page)
    } catch {
      problem = (page.id, error)
    }
  }

  /// Goes on from the comparison, once the fingerprint is IT's.
  func trust(_ certificate: X509CertificateInfo, from page: AddServerPage) {
    guard
      CertificateVerifier.compareFingerprints(serverHex: certificate.sha256Fingerprint, userInput: fingerprint)
        == .matched
    else { return }
    trusted = certificate.pinned(forOrigin: origin, host: host)
    probe(from: page)
  }

  /// Asks the server who it is, and opens the page its answer calls for.
  func probe(from page: AddServerPage) {
    ask(from: page) { [self] in
      let began = ContinuousClock.now
      do {
        let request = app.beginCompanyRead(origin)
        let answer = try await InstanceTransport.probe(
          origin: origin, previousPin: trusted ?? saved?.pinnedCertificate,
          managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
        let next = step(after: answer, request: request)
        guard isInFront(page) else { return }
        if page.step.says(the: next) {
          // The page stays, so its button is seen to have tried.
          try? await Task.sleep(until: began + .seconds(0.6))
          if isInFront(page) { unchanged = page.id }
        } else {
          show(next, from: page)
        }
      } catch {
        if case .address = page.step {} else { try? await Task.sleep(until: began + .seconds(0.6)) }
        if isInFront(page) { problem = (page.id, AddServerProblem(error, host: host)) }
      }
    }
  }

  /// Keeps the server the user trusts and signs in to it.
  func signIn(to candidate: Candidate, from page: AddServerPage, using session: WebAuthenticationSession) {
    guard asking != page.id else { return }
    do {
      saved = try app.saveCompanyServer(
        discovery: candidate.discovery, origin: candidate.origin, pinnedCertificate: candidate.pin,
        request: candidate.request)
      signIn(from: page, using: session)
    } catch InstanceStoreError.instanceIdChanged {
      show(.stopped(.replaced), from: page)
    } catch InstanceStoreError.policyVersionRollback {
      show(.stopped(.settingsOutdated(code: "policy_rollback")), from: page)
    } catch InstanceStoreError.blockedByManagedPolicy {
      show(.stopped(.settingsOutdated(code: "blocked_by_device_management")), from: page)
    } catch InstanceStoreError.tooManyCompanies {
      problem = (page.id, .full)
    } catch {
      Logger.server.error("Could not save a server: \(error.localizedDescription)")
      problem = (page.id, .notSaved)
    }
  }

  /// Signs in to the server saved here. Closing the browser says nothing: the page is still there.
  func signIn(from page: AddServerPage, using session: WebAuthenticationSession) {
    guard let server = saved else { return }
    ask(from: page) { [self] in
      let account = app.account(of: server)
      defer { account.stop() }
      let status = await account.signIn(using: session) { self.isInFront(page) }
      guard isInFront(page) else {
        // Left in the meantime, so nothing is to change here any more. The server in use shares its sign-in with this
        // one, and goes on with the new one.
        if case .signedIn = status, server.id != app.activeInstance.id {
          // In a task of its own, since this one is cancelled by then, and the server would not hear of it.
          await Task { await account.signOut() }.value
        }
        return
      }
      switch status {
      case .signedIn:
        do {
          try app.useSignedInServer(server.id)
          finished()
        } catch {
          Logger.server.error("Could not use a server: \(error.localizedDescription)")
          problem = (page.id, .notSaved)
        }
      case .signedOut(_, let failure?):
        let trouble = CompanyTrouble(failure, policy: policy(of: server))
        if !page.step.says(the: .signIn(trouble)) { show(.signIn(trouble), from: page) }
      default: break
      }
    }
  }

  /// Back to the page with the address, with all of it still there.
  func changeAddress() {
    task?.cancel()
    asking = nil
    var pages = path.wrappedValue
    while case .addServer(let page)? = pages.last, page.flow === self {
      if case .address = page.step { break }
      pages.removeLast()
    }
    path.wrappedValue = pages
  }

  /// Forgets a server that is no longer the one at its address, then asks who is there now.
  func removeReplaced(from page: AddServerPage) {
    trusted = nil
    saved = nil
    name = nil
    probe(from: page)
  }

  /// The server saved for the address, which `replaced` is about.
  var known: ServerInstance? { app.instanceStore.companyInstances.first { $0.origin == origin } }

  /// Back to the user's own computers, or to the page that opened these while there are none yet.
  func giveUp() {
    leave()
    guard !onboarding else { return }
    app.popToRoot()
    if app.activeInstance.isPrivate { app.useOwnComputers() }
  }

  // MARK: Steps

  /// Runs a request for a page; one the user went back from is stopped.
  private func ask(from page: AddServerPage, _ request: @escaping () async -> Void) {
    guard asking != page.id else { return }
    task?.cancel()
    asking = page.id
    slow = false
    problem = nil
    task = Task {
      let late = Task { if (try? await Task.sleep(for: .seconds(10))) != nil { slow = true } }
      await request()
      late.cancel()
      guard !Task.isCancelled else { return }
      asking = nil
      slow = false
    }
  }

  private func isInFront(_ page: AddServerPage) -> Bool {
    !Task.isCancelled && path.wrappedValue.last == .addServer(page)
  }

  /// Puts the next step on top of what the user filled in, and in place of a page that only said what was wrong.
  private func show(_ step: AddServerPage.Step, from page: AddServerPage) {
    if case .certificate(let certificate, _) = step, certificate.sha256Fingerprint != compared {
      compared = certificate.sha256Fingerprint
      fingerprint = ""
    }
    var pages = path.wrappedValue
    if !page.step.isFilledIn(before: step) { pages.removeLast() }
    pages.append(.addServer(AddServerPage(flow: self, step: step)))
    path.wrappedValue = pages
  }

  private func step(after answer: InstanceProbeResult, request: CompanyDiscoveryOrder.Request) -> AddServerPage.Step {
    switch answer {
    case .needsTrust(let certificate, let previous, _): return .certificate(certificate, previous: previous)
    case .needsSystemTrust(let certificate): return .install(certificate)
    case .rejected(let reason, let certificate): return .stopped(.certificateRejected(reason, certificate))
    case .verified(let certificate, let discovery, let systemTrusted):
      name = discovery.name
      let pin = CertificateVerifier.certificateToKeep(
        presented: certificate, origin: origin, host: host, systemTrusted: systemTrusted,
        previousPin: trusted ?? saved?.pinnedCertificate,
        managedLockedSHA256: app.instanceStore.managedConfig?.lockedCertificateSHA256)
      let server = ServerInstance.company(from: discovery, origin: origin, pinnedCertificate: pin)
      if let trouble = CompanyTrouble(policy(of: server)) { return .stopped(trouble) }
      return .review(
        Candidate(
          origin: origin, discovery: discovery, certificate: certificate, pin: pin, systemTrusted: systemTrusted,
          request: request))
    }
  }

  private func policy(of server: ServerInstance) -> InstancePolicy {
    InstancePolicy.evaluate(
      instance: server, appVersion: AboutView.version.isEmpty ? "1.0.0" : AboutView.version,
      managed: app.instanceStore.managedConfig)
  }

  /// The address of the server in what was filled in.
  private func readAddress() throws(AddServerProblem) -> String {
    let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let found = CertificateVerifier.extractSetupInput(text).origin else {
      if text.lowercased().hasPrefix("http://") { throw .needsHTTPS }
      if text.contains(where: \.isWhitespace) || text.hasPrefix("{") { throw .unreadableSetup }
      if let url = URL(string: text), CanonicalOrigin.origin(of: url) != nil { throw .hasPath }
      throw .notAnAddress
    }
    if CanonicalOrigin.host(of: found).map(InstanceEgressGuard.isOfficialHost) == true { throw .official }
    let store = app.instanceStore
    if let managed = store.managedConfig, let locked = managed.lockedOrigin, found != locked {
      throw .managed(managed.lockedName ?? CanonicalOrigin.host(of: locked) ?? locked)
    }
    if let known = store.companyInstances.first(where: { $0.origin == found }), known.id != saved?.id {
      // Saved in an earlier try, before the welcome pages were left without a sign-in.
      guard onboarding else { throw .added(known) }
      saved = known
    }
    guard store.hasRoom(forOrigin: found) else { throw .full }
    return found
  }

  #if DEBUG
    /// Fills the pages for the gallery; nothing is asked of a server.
    func stage(
      _ step: AddServerPage.Step, origin: String, name: String? = nil, address: String? = nil,
      fingerprint: String = "", busy: Bool = false, slow: Bool = false, unchanged: Bool = false,
      problem: AddServerProblem? = nil
    ) -> AddServerPage {
      let page = AddServerPage(flow: self, step: step)
      self.origin = origin
      self.name = name
      self.address = address ?? origin
      self.fingerprint = fingerprint
      self.slow = slow
      asking = busy ? page.id : nil
      self.unchanged = unchanged ? page.id : nil
      self.problem = problem.map { (page.id, $0) }
      return page
    }
  #endif
}

extension AddServerPage.Step {
  /// Whether the page already says what a new try found.
  fileprivate func says(the next: Self) -> Bool {
    switch (self, next) {
    case (.install, .install): true
    case (.stopped(let old), .stopped(let new)), (.signIn(let old), .signIn(let new)): old == new
    default: false
    }
  }

  /// Whether the page has something to go back to from `next`: what was typed there, or the server to look over.
  fileprivate func isFilledIn(before next: Self) -> Bool {
    switch (self, next) {
    // The server sent another certificate than the one just compared.
    case (.certificate, .certificate): false
    case (.address, _), (.certificate, _), (.review, _): true
    default: false
    }
  }
}

/// Why an address, or the server there, cannot be used yet, as the page says it.
enum AddServerProblem: Error {
  case unreadableSetup, notAnAddress, needsHTTPS, hasPath, official, full, offline, redirected, otherAddress,
    notAServer, notSaved
  /// Device management names another server.
  case managed(String)
  case added(ServerInstance)
  case unreachable(String)
  case timedOut(String)
  case serverError(String)

  init(_ error: any Error, host: String) {
    switch error {
    case let error as AccountServiceError where error.code == "redirect_refused": self = .redirected
    case let error as AccountServiceError where error.status >= 500: self = .serverError(host)
    case InstanceDiscoveryError.originMismatch: self = .otherAddress
    case let error as AccountNetworkError:
      self =
        switch error.code {
        case .notConnectedToInternet: .offline
        case .timedOut: .timedOut(host)
        default: .unreachable(host)
        }
    default: self = .notAServer
    }
  }

  /// Whether the same address may work in a moment.
  var triesAgain: Bool {
    switch self {
    case .offline, .unreachable, .timedOut, .serverError, .notSaved: true
    default: false
    }
  }

  var text: String {
    switch self {
    case .unreadableSetup:
      yuyuText("Yuyu Code can’t read this setup text. Paste all of it, exactly as IT sent it.")
    case .notAnAddress: yuyuText("That’s not an address. Start with https://, like https://yuyu.example.com")
    case .needsHTTPS: yuyuText("Company server addresses start with https://.")
    case .hasPath: yuyuText("Enter only the server address without a path, like https://yuyu.example.com")
    case .official:
      yuyuText("That’s the official service address, so you don’t need to add it as a company server.")
    case .managed(let server): yuyuText("This device can only use \(server).")
    case .full: yuyuText("You can add up to 31 company servers. Remove one you don’t use, then try again.")
    case .added(let server): yuyuText("You’ve already added \(server.name).")
    case .offline: yuyuText("This device is offline. Connect, then try again.")
    case .unreachable(let host):
      yuyuText(
        "Can’t reach \(host). Check that you’re on your company’s network or VPN, and that the address is right.")
    case .timedOut(let host):
      yuyuText("\(host) didn’t answer. Check that you’re on your company’s network or VPN.")
    case .redirected:
      yuyuText("This address sends you somewhere else, so Yuyu Code stopped. Ask IT for the server’s exact address.")
    case .serverError(let host):
      yuyuText(
        "Something went wrong on \(host). It’s not on your side. Try again in a bit, and tell IT if it keeps happening."
      )
    case .notAServer: yuyuText("This isn’t a Yuyu Code company server. Check the address or ask IT.")
    case .otherAddress:
      yuyuText(
        "The server reports a different address from the one you entered, so Yuyu Code stopped. Ask IT for the exact address."
      )
    case .notSaved: yuyuText("Couldn’t save this server. Try again.")
    }
  }
}
