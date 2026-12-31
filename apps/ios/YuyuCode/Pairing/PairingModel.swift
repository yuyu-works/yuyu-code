import AuthenticationServices
import Observation
import SwiftUI
import YuyuKit

/// One pairing, from a scanned or pasted code to the host's answer. The connection it makes is
/// the host's channel once the host adds this device.
@Observable
final class PairingModel {
  enum Step {
    case scanning
    case review(PairingStart)
    case resolving
    case renewal(UUID, PairingStart, DaemonRenewal)
    /// A code was read, and the device is reaching the host at the code's addresses.
    case connecting
    /// The handshake is done, and the host is asking its owner to verify the 6-digit code.
    case confirming(code: String)
    case failed(PairingError)
    case added(HostModel)
  }

  private(set) var step = Step.scanning
  /// The last text read was no pairing code.
  private(set) var notACode = false
  /// The local network note, shown once before the first direct connection.
  var showsLocalNetworkNote = false
  /// Goes up whenever scanning starts over, so a code still in view is read again.
  private(set) var scans = 0

  @ObservationIgnored let app: AppModel
  /// What the pairing under way, or the one that failed, is with.
  var preview: PairingStart.Preview? {
    if case .review(let preview) = link?.action { preview } else { nil }
  }

  /// The target of the current pairing.
  private(set) var code: PairingCode?
  @ObservationIgnored private var task: Task<Void, Never>?

  @ObservationIgnored private var renewal: AsyncStream<Bool>.Continuation?
  @ObservationIgnored private var pairingAccount: PairingAccount?
  @ObservationIgnored private var reviewedAttempt: PairingStart?
  private var link: PairingStart?
  @ObservationIgnored private var paste: PairingInput?
  @ObservationIgnored private var closed = false

  init(app: AppModel, start: PairingStart) {
    self.app = app
    switch start.action {
    case .review:
      link = start
      step = .review(start)
    case .invalid: notACode = true
    case .read(let input): paste = input
    case .scan: break
    }
  }

  private func allows(_ input: PairingInput) -> Bool {
    guard !closed, let link else { return false }
    return app.pairingLinks.allows(input, for: link)
  }

  func confirm(_ request: PairingStart) {
    guard case .review(let shown) = step, shown.id == request.id else { return }
    guard
      let decision = app.pairingLinks.confirm(
        request, owner: app.account.pairingAccount,
        onCancel: { [weak self] in self?.cancelWork() },
        confirmReplacement: { [weak self] reason in
          await self?.reviewReplacement(request, reason) ?? false
        })
    else { return }
    step = .connecting
    start(decision.input, reviewed: decision.attempt)
  }

  private func reviewReplacement(_ request: PairingStart, _ reason: DaemonRenewal) async -> Bool {
    guard let code, allows(.code(code)), !Task.isCancelled, renewal == nil else { return false }
    let (answers, reply) = AsyncStream<Bool>.makeStream()
    let id = UUID()
    renewal = reply
    step = .renewal(id, request, reason)
    let timeout = Task {
      try await Task.sleep(for: .seconds(60))
      reply.finish()
    }
    defer {
      timeout.cancel()
      renewal = nil
    }
    for await answer in answers {
      guard answer, !Task.isCancelled, allows(.code(code)) else { return false }
      return true
    }
    return false
  }

  func approveReplacement(_ id: UUID) {
    guard case .renewal(let shown, _, _) = step, shown == id, let code, allows(.code(code)) else { return }
    step = .connecting
    renewal?.yield(true)
    renewal?.finish()
  }

  #if DEBUG
    /// A gallery's step, in place of a pairing.
    func showGallery(_ step: Step) { self.step = step }
  #endif

  /// Ignore repeated frames until the user explicitly returns to scanning.
  var takesCodes: Bool {
    guard !showsLocalNetworkNote else { return false }
    switch step {
    case .scanning: return !closed && app.teams.flow == nil
    case .review, .renewal, .failed, .resolving, .connecting, .confirming, .added: return false
    }
  }

  /// A text a scan, paste, or manual entry gave: either a full pairing link or an 8-character code.
  func read(_ text: String) {
    guard takesCodes else { return }
    // Or the code of a device that waits to be let into a team, whose pages take the place of these.
    if app.teamInstancesEnabled, TeamSync.isApprovalCode(text) {
      app.teams.flow = .approve(TeamApproval(code: text, teams: app.teams))
      return
    }
    if !app.isSample, HostedTeamGate.acceptsInvite(signedIn: app.account.isSignedIn),
      text.contains("/invite"), TeamInvitation(text) != nil {
      app.openInvite(text)
      return
    }
    guard let input = PairingInput(text) else {
      notACode = true
      return
    }
    review(input)
  }

  func readPaste() {
    guard let paste, takesCodes else { return }
    self.paste = nil
    review(paste)
  }

  private func review(_ input: PairingInput) {
    guard !closed, !app.pairingLinks.suspended, !app.lock.locked,
      link != nil || !app.pairingLinks.hasTarget
    else { return }
    let request = app.pairingLinks.review(input)
    link = request
    notACode = false
    step = .review(request)
  }

  private func start(_ input: PairingInput, reviewed: PairingStart) {
    guard allows(input) else { return }
    reviewedAttempt = reviewed
    pairingAccount = app.account.pairingAccount
    switch input {
    case .code(let code):
      start(code: code)
    case .shortCode(let shortCode):
      notACode = false
      code = nil
      redeemShortCode(shortCode)
    }
  }

  private func start(code: PairingCode) {
    notACode = false
    self.code = code
    // A code with relays alone never connects on the local network.
    if app.localNetworkNoteShown || code.addresses.isEmpty {
      connect()
    } else {
      showsLocalNetworkNote = true
    }
  }

  private func redeemShortCode(_ shortCode: String) {
    guard allows(.shortCode(shortCode)) else { return }
    guard app.instancePolicy.allowsShortPairingCodes else {
      step = .failed(.unreachable)
      return
    }
    task?.cancel()
    step = .resolving
    let base = app.account.services.account
    task = Task { [weak self] in
      do {
        guard !Task.isCancelled, self?.allows(.shortCode(shortCode)) == true else { return }
        let resolved = try await ShortPairingCode.redeem(shortCode, base: base)
        guard let self, !Task.isCancelled, allows(.shortCode(shortCode)) else { return }
        guard let link, let target = app.pairingLinks.resolved(resolved, for: link) else { return }
        self.link = target
        step = .review(target)
      } catch is CancellationError {
        // Cancelled while looking up the short code.
      } catch let error as ShortPairingCode.RedeemError {
        guard let self, !Task.isCancelled, allows(.shortCode(shortCode)) else { return }
        switch error {
        case .invalid:
          scanAgain()
          notACode = true
        case .notFound:
          self.step = .failed(.codeNotValid)
        case .rateLimited, .unreachable:
          self.step = .failed(.unreachable)
        }
      } catch {
        guard let self, !Task.isCancelled, allows(.shortCode(shortCode)) else { return }
        self.step = .failed(.unreachable)
      }
    }
  }

  func continueAfterLocalNetworkNote() {
    guard showsLocalNetworkNote, let code, allows(.code(code)) else { return }
    app.markLocalNetworkNoteShown()
    showsLocalNetworkNote = false
    connect()
  }

  func retry() {
    guard case .failed(let error) = step, !closed, let link else { return }
    guard let next = app.pairingLinks.retry(link, after: error) else { return scanAgain() }
    self.link = next
    step = .review(next)
  }

  /// Login ends this attempt. A new scan or link needs its own review.
  func signIn(using session: WebAuthenticationSession, switchAccount: Bool = false) {
    guard case .failed = step, let code, allows(.code(code)) else { return }
    cancel()
    let account = app.account
    Task {
      if switchAccount { await account.signOut() }
      _ = await account.signIn(using: session)
    }
    app.interruptPairing()
  }

  func scanAgain() {
    guard !closed else { return }
    cancel()
    closed = false
    link = nil
    code = nil
    notACode = false
    step = .scanning
    scans += 1
  }

  /// Closes a pairing in progress, which frees the code on the host for another try.
  func cancel() {
    closed = true
    if let link { app.pairingLinks.cancel(link) }
    cancelWork()
  }

  private func cancelWork() {
    reviewedAttempt = nil
    renewal?.finish()
    renewal = nil
    showsLocalNetworkNote = false
    task?.cancel()
    task = nil
  }

  private func confirming(code: String) {
    if case .connecting = step { step = .confirming(code: code) }
  }

  private func connect() {
    guard let attempt = reviewedAttempt, let request = link else { return }
    reviewedAttempt = nil
    guard let code, allows(.code(code)) else { return }
    task?.cancel()
    guard let owner = pairingAccount, owner.isCurrent else {
      step = .failed(.codeNotValid)
      return
    }
    step = .connecting
    let expectedHostId = KnownHost(name: "", publicKey: code.hostKey, addresses: []).id
    let alreadyKnown = app.knownHosts.hosts.contains { $0.id == expectedHostId }
    let links = app.pairingLinks
    let channel = app.pairingChannel(code, link: attempt)
    links.track(channel, for: request)
    let confirming: @Sendable (String) -> Void = { [weak self, weak channel] verificationCode in
      guard let self else { return }
      Task { @MainActor in
        guard let channel, self.allows(.code(code)), links.isPending(channel) else { return }
        self.confirming(code: verificationCode)
      }
    }
    task = Task { [weak self] in
      func rollback() async {
        await links.discard(channel)
      }

      do {
        guard !Task.isCancelled, self?.allows(.code(code)) == true else { return await rollback() }
        _ = try await channel.pair(confirming: confirming)
        guard let self, !Task.isCancelled, allows(.code(code)) else { return await rollback() }
        let snapshot = await channel.latestAttachSnapshot
        guard !Task.isCancelled, allows(.code(code)) else { return await rollback() }

        guard owner.isCurrent else { throw CancellationError() }
        @MainActor func commitPairing() throws -> Bool {
          do {
            guard let saved = try links.accept(channel, for: request) else { return false }
            step = .added(app.added(saved, on: channel))
          } catch {
            throw PairingError.storage
          }
          return true
        }

        if let snapshot, app.needsDaemonAccountAttach(snapshot) {
          let mode: DaemonDelegationMode = alreadyKnown ? .existing : .new
          let outcome = await app.attachDaemonAccount(
            on: channel, owner: owner, snapshot: snapshot, mode: mode,
            isAuthorized: {
              !Task.isCancelled && owner.isCurrent && self.allows(.code(code))
                && links.isPending(channel)
            },
            commit: commitPairing)
          // A successful attachment already committed this exact pairing.
          if case .attached = outcome { return }
          guard !Task.isCancelled, allows(.code(code)) else { return await rollback() }
          guard owner.isCurrent else { throw CancellationError() }
          switch outcome {
          case .deviceLimit(let devices, let maxDevices):
            await rollback()
            step = .failed(.deviceLimit(devices: devices, maxDevices: maxDevices))
            return
          case .issue(let issue):
            await rollback()
            step = .failed(issue)
            return
          case .otherAccount:
            await rollback()
            step = .failed(.closing(.otherAccount))
            return
          case .failed:
            // Do not hand a failed attempt to a new HostModel for automatic backfill.
            await rollback()
            step = .failed(.checkDevices)
            return
          case .attached, .notNeeded:
            break
          }
        }
        if try !commitPairing() {
          await rollback()
          if !Task.isCancelled { step = .failed(.codeNotValid) }
        }
      } catch let error as PairingError {
        await rollback()
        guard !Task.isCancelled else { return }
        self?.step = .failed(error)
      } catch {
        await rollback()
        if !Task.isCancelled { self?.step = .failed(.codeNotValid) }
      }
    }
  }
}
