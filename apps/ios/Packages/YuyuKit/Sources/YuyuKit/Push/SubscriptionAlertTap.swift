import Foundation
import Observation
import Synchronization

/// One tap, invalidated by a later notification or a change of page, even if the user goes back.
public final class SubscriptionAlertTap: Sendable {
  public typealias Profiles = (agents: [AgentStatus], providers: [String: AgentProvidersConfig])
  private let cancelled = Mutex(false)

  public init() {}

  public func cancel() {
    cancelled.withLock { $0 = true }
  }

  public static func profiles(from client: HostClient) async throws -> Profiles {
    async let agents = client.agents()
    async let providers = client.listAllAgentProviders(requireSupport: true)
    return try await (agents, providers)
  }

  /// The host client enforces the timeout even if a disconnected request never returns.
  /// Reject a late success too, including time spent waiting to return to the main actor.
  @MainActor
  public func destination(
    for notice: PushNotice, store: KnownHostStore, owner: PairingAccount,
    now: () -> Date = Date.init, instant: () -> ContinuousClock.Instant = { .now },
    observeNavigation: () -> Void = {}, read: @MainActor (Duration) async throws -> Profiles
  ) async -> SubscriptionAlert.Destination? {
    func currentHost() -> KnownHost? {
      guard !Task.isCancelled, !cancelled.withLock({ $0 }), owner.isCurrent,
        let matches = store.notificationHosts?.filter({ $0.signingId == notice.host }),
        matches.count == 1, let host = matches.first, !host.wasRemoved,
        !host.belongsElsewhere(signedIn: owner.id)
      else { return nil }
      return host
    }

    guard let alert = SubscriptionAlert(notice: notice), let host = currentHost(),
      let pairing = store.pairingID(for: host.publicKey)
    else { return nil }

    withObservationTracking(observeNavigation) { [weak self] in self?.cancel() }
    let limit = Duration.seconds(3)
    let deadline = instant() + limit
    let profiles = try? await read(limit)
    let readAt = now()
    guard let current = currentHost(), current.publicKey == host.publicKey,
      store.pairingID(for: current.publicKey) == pairing
    else { return nil }
    let snapshot = instant() < deadline ? profiles.map { (host.id, readAt, $0.agents, $0.providers) } : nil
    return alert.destination(pairedHost: current, snapshot: snapshot, now: now())
  }
}
