import AuthenticationServices
import Observation
import SwiftUI
import YuyuKit
import os

/// Keeps an eye on the company server in use while the app is in front: whether it answers, still with the
/// certificate the user trusted, and what its rules are now. It asks only for what the server tells everyone, and
/// sends no account.
@Observable
final class CompanyServerWatch {
  /// What the last check found wrong.
  private(set) var trouble: CompanyTrouble?
  /// Whether a check has ended since the server came into use; until then nothing is known of it.
  private(set) var answered = false
  /// The user asked for the check in progress. The ones in between are quiet.
  private(set) var asked = false
  /// The check in progress has gone on for ten seconds.
  private(set) var slow = false
  /// What the pages keep saying while the browser is open for a sign-in.
  var whileSigningIn: CompanyTrouble?

  @ObservationIgnored weak var app: AppModel?
  @ObservationIgnored private var loop: Task<Void, Never>?
  @ObservationIgnored private var late: Task<Void, Never>?
  @ObservationIgnored private var failures = 0

  /// Another server is in use, or the same one runs with something new. `answered` when it just did.
  func follow(answered: Bool) {
    trouble = nil
    self.answered = answered
    failures = 0
    restart()
  }

  /// Checks now, then again: each minute while all is well, sooner after a failure.
  func restart(asked: Bool = false, refreshingTeams: Bool = false) {
    #if DEBUG
      if staged { return }
    #endif
    stop()
    guard app?.watchesCompanyServer == true else { return }
    guard app?.online == true else { return learn(.offline) }
    self.asked = asked
    loop = Task { [weak self] in
      // The initial check may share its trigger with a team refresh. Later recoveries are independent.
      var refreshOnRecovery = !refreshingTeams
      while !Task.isCancelled, let wait = await self?.check(refreshOnRecovery: refreshOnRecovery) {
        refreshOnRecovery = true
        try? await Task.sleep(for: .seconds(wait))
      }
    }
  }

  func stop() {
    loop?.cancel()
    loop = nil
    late?.cancel()
    asked = false
    slow = false
  }

  /// Takes what a page found by asking the server itself.
  func learn(_ found: CompanyTrouble?) {
    trouble = found
    answered = true
  }

  /// One check; how long to wait for the next, or nil when another took its place.
  private func check(refreshOnRecovery: Bool) async -> Double? {
    guard let app else { return nil }
    let began = ContinuousClock.now
    let late = Task { [weak self] in
      if (try? await Task.sleep(for: .seconds(10))) != nil { self?.slow = true }
    }
    self.late = late
    let found = await app.checkCompanyServer()
    guard !Task.isCancelled, app.online else {
      late.cancel()
      return nil
    }
    // A renewal waits longer after each failure, but not once the server answers again or the user asks.
    if found == nil, asked || app.account.renewal.trouble == .unreachable { await app.account.wake() }
    late.cancel()
    // One the user asked for is seen to happen, however fast it fails.
    if asked { try? await Task.sleep(until: began + .seconds(0.6)) }
    guard !Task.isCancelled else { return nil }
    if refreshOnRecovery && trouble != nil && found == nil { app.teams.restart() }
    trouble = found
    answered = true
    asked = false
    slow = false
    failures = found == nil ? 0 : failures + 1
    guard found == nil else { return [5, 15, 30, 60][min(failures, 4) - 1] }
    switch app.account.status {
    // The sign-in may have ended there, or run out here.
    case .signedIn: await app.account.refresh()
    // One could not begin while the server did not answer. It can now, so nothing is left to say of that.
    case .signedOut(_, .network?), .signedOut(_, .serverError?): await app.account.forgetFailure()
    default: break
    }
    return 60
  }

  #if DEBUG
    private(set) var staged = false

    /// Shows a state in the gallery; nothing is asked of a server.
    func stage(_ trouble: CompanyTrouble?, answered: Bool = true, slow: Bool = false, asked: Bool = false) {
      stop()
      staged = true
      self.trouble = trouble
      self.answered = answered
      self.slow = slow
      self.asked = asked
    }
  #endif
}

// MARK: - The company server in use

extension AppModel {
  /// What keeps the company server in use from being used now; nil on the official service, while all is well, and
  /// while nothing is known of the server yet.
  var companyTrouble: CompanyTrouble? {
    let server = activeInstance
    guard server.isPrivate, !isSample else { return nil }
    if instanceStore.managedConfig?.isMalformed == true { return .managedUnreadable }
    if server.id == InstanceStore.recoveryBlockedId { return .lost }
    if server.id == InstanceStore.unconfiguredId { return .notAdded }
    let found = companyWatch.trouble
    if let found, found.isCertificate || found == .replaced { return found }
    if let blocked = CompanyTrouble(instancePolicy) { return blocked }
    if let found { return found }
    if case .signedOut(_, let failure?) = account.status { return CompanyTrouble(failure, policy: instancePolicy) }
    guard companyWatch.answered else { return nil }
    switch account.status {
    case .signedIn: return account.renewal.trouble.map(CompanyTrouble.init)
    case .signingIn: return companyWatch.whileSigningIn ?? .signedOut
    case .signedOut(let reason, _): return reason.map(CompanyTrouble.init) ?? .signedOut
    }
  }

  /// When the company server in use asks for the browser again, once that is near and nothing else is wrong.
  var companySignInEnds: Date? {
    guard activeInstance.isPrivate, companyTrouble == nil, account.isSignedIn else { return nil }
    return account.renewal.endsSoon
  }

  /// The company server in use and the ones that are not, as a list says them.
  func serverStatus(_ server: ServerInstance) -> String {
    let count = teams.on(server).count
    guard server.id == activeInstance.id else {
      return count > 0 ? yuyuText("Company server · \(count) teams") : yuyuText("Company server · Not signed in")
    }
    if let trouble = companyTrouble { return trouble.status(lastSeen: server.lastVerifiedAt) }
    if teams.listNeedsUpdate { return yuyuText("company.status.update") }
    if count > 0 { return yuyuText("Company server · \(count) teams") }
    if !companyWatch.answered || !teams.isSettled { return yuyuText("Connecting…") }
    return yuyuText("Company server · No teams yet")
  }

  /// Whether Home is the company server's own, while it has no computers of its own.
  var showsCompanyHome: Bool { activeInstance.isPrivate && hosts.isEmpty }

  var companyServers: [ServerInstance] { instances.filter { !$0.isOfficial } }

  /// Under each of the user's own computers while a company server is in use.
  var ownComputersNote: String {
    canUseOwnComputers
      ? yuyuText("Switch back to use it") : yuyuText("Managed by your company · \(activeInstance.displayTitle) only")
  }

  /// Why no other company server can be added; nil when one can.
  var addServerNote: String? {
    guard let managed = instanceStore.managedConfig, let locked = managed.lockedOrigin,
      companyServers.contains(where: { $0.origin == locked })
    else { return nil }
    return yuyuText("This device can only use \(managed.lockedName ?? activeInstance.displayTitle).")
  }

  /// Why no computer can be added; nil when one can.
  var addComputerNote: String? {
    activeInstance.isPrivate && !canUseOwnComputers
      ? yuyuText("Your company doesn’t allow adding computers here") : nil
  }

  /// What a page says of a trouble with a server, and where updates come from on this device.
  func words(
    for trouble: CompanyTrouble, server: String, host: String, lastSeen: Date? = nil, updatesElsewhere: Bool = false
  ) -> CompanyWords {
    var words = trouble.words(server: server, host: host, lastSeen: lastSeen)
    if trouble.needsUpdate && companyManagesDevice {
      words.note = yuyuText("Your company manages updates on this device. Ask IT for the new version.")
    } else if updatesElsewhere {
      words.note = yuyuText("TestFlight didn’t open. Update Yuyu Code where you installed it.")
    }
    return words
  }

  /// The same for the company server in use.
  func words(for trouble: CompanyTrouble, updatesElsewhere: Bool = false) -> CompanyWords {
    let server = activeInstance
    return words(
      for: trouble, server: server.displayTitle, host: server.displayHost, lastSeen: server.lastVerifiedAt,
      updatesElsewhere: updatesElsewhere)
  }

  /// Whether the company manages this device, and so its updates.
  var companyManagesDevice: Bool { companyServersEnabled && instanceStore.managedConfig != nil }

  /// Whether the user may go back to their own computers.
  var canUseOwnComputers: Bool {
    instancePolicy.allowsPersonalSpace && instanceStore.managedConfig?.allowOfficial != false
  }

  /// Switches from a tap on a server, or on one of the user's own computers, which is then the one shown.
  func useServer(_ id: String, computer: String? = nil) {
    do {
      try switchInstance(to: id)
      if let computer {
        hostFilter = computer
        teams.close()
      }
    } catch {
      Logger.server.error("Could not switch servers: \(error.localizedDescription)")
      toast = Toast(message: yuyuText("Couldn’t switch. Try again."), action: String(localized: "OK")) {}
    }
  }

  func useOwnComputers() {
    useServer(ServerInstance.officialId)
    teams.close()
  }

  /// Signs in to the company server in use. The pages keep what they say until the browser closes.
  @discardableResult
  func signInToCompany(using session: WebAuthenticationSession) async -> AccountStatus {
    companyWatch.whileSigningIn = companyTrouble
    let outcome = await account.signIn(using: session)
    // While the last sign-in is still good, no page says that a new one did not finish.
    if account.isSignedIn, case .signedOut(_, let failure?) = outcome {
      let trouble = CompanyTrouble(failure, policy: instancePolicy)
      let server = activeInstance.displayTitle
      let message =
        switch trouble {
        case .unreachable:
          yuyuText(
            "Can’t connect to \(server). Check that you’re on your company’s network or VPN, then try again in a bit.")
        case .serverError:
          yuyuText(
            "Something went wrong on \(server). It’s not on your side. Try again in a bit, and tell IT if it keeps happening."
          )
        case .signIn(.wrongServer): yuyuText("Couldn’t sign in. Try again.")
        default: words(for: trouble).title
        }
      toast = Toast(message: message, action: String(localized: "OK"), seconds: 8) {}
    }
    return outcome
  }

  /// Whether the server in use can be asked now.
  var watchesCompanyServer: Bool {
    isInFront && companyServersEnabled && !isSample && phase == .main && activeInstance.isPrivate
      && activeInstance.instanceId != nil
  }

  /// Asks the company server in use who it is, and takes what it says of itself now.
  func checkCompanyServer() async -> CompanyTrouble? {
    let server = activeInstance
    if offline { return .offline }
    do {
      let request = beginCompanyRead(server.origin)
      let answer = try await probe(server)
      // Another server took its place meanwhile, or another check.
      guard !Task.isCancelled, activeInstance.id == server.id else { return nil }
      return take(answer, from: server, request: request)
    } catch {
      return CompanyTrouble(error)
    }
  }

  /// Asks a saved company server who it is, expecting the certificate the user trusted.
  func probe(_ server: ServerInstance) async throws -> InstanceProbeResult {
    try await InstanceTransport.probe(
      origin: server.origin, previousPin: server.pinnedCertificate,
      managedLockedSHA256: instanceStore.managedConfig?.lockedCertificateSHA256)
  }

  /// Keeps what a saved company server said of itself, or keeps this device from it. Returns what is wrong.
  func take(
    _ answer: InstanceProbeResult, from server: ServerInstance, request: CompanyDiscoveryOrder.Request
  ) -> CompanyTrouble? {
    guard companyReads.isCurrent(request) else { return nil }
    switch answer {
    case .needsTrust(let certificate, let previous, _):
      return distrust(server, .certificateChanged(previous: previous, presented: certificate))
    case .needsSystemTrust(let certificate): return distrust(server, .certificateNotInstalled(certificate))
    case .rejected(let reason, let certificate): return distrust(server, .certificateRejected(reason, certificate))
    case .verified(let certificate, let discovery, let systemTrusted):
      let kept = CertificateVerifier.certificateToKeep(
        presented: certificate, origin: server.origin, host: server.displayHost, systemTrusted: systemTrusted,
        previousPin: server.pinnedCertificate,
        managedLockedSHA256: instanceStore.managedConfig?.lockedCertificateSHA256)
      let same = kept?.sha256Fingerprint == server.pinnedCertificate?.sha256Fingerprint
      do {
        if let saved = try companyReads.accept(request, save: {
          try instanceStore.upsertCompany(
            discovery: discovery, origin: server.origin, pinnedCertificate: same ? server.pinnedCertificate : kept)
        }) {
          companyServerRead(saved)
        }
        return nil
      } catch InstanceStoreError.instanceIdChanged {
        return distrust(server, .replaced)
      } catch InstanceStoreError.policyVersionRollback {
        return distrust(server, .settingsOutdated(code: "policy_rollback"))
      } catch InstanceStoreError.blockedByManagedPolicy {
        return distrust(server, .settingsOutdated(code: "blocked_by_device_management"))
      } catch {
        Logger.server.error("Could not keep the server's settings: \(error.localizedDescription)")
        return nil
      }
    }
  }

  /// Sends the server nothing more until it is checked.
  private func distrust(_ server: ServerInstance, _ trouble: CompanyTrouble) -> CompanyTrouble {
    instanceStore.distrust(id: server.id)
    refreshInstancePolicy()
    return trouble
  }
}

extension Logger {
  static let server = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "server")
}
