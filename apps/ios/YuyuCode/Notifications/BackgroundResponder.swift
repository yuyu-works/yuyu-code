import Foundation
import Synchronization
import UIKit
import YuyuKit

/// Executes a host RPC for interactive Live Activity and notification actions without waiting for
/// SwiftUI's `WindowGroup` scene or `AppModel` to mount.
///
/// When iOS wakes a terminated app in the background to perform a `LiveActivityIntent` or
/// `UNNotificationResponse`, no SwiftUI scene is created, so awaiting `attachedApp()` would hang
/// indefinitely. This responder reuses an already-connected live `HostModel` when available and
/// otherwise dials a lightweight standalone `RemoteChannel` from the persisted `KnownHostStore`,
/// `DeviceKeyStore` and account of the server this device uses, under that server's rules.
enum BackgroundResponder {
  enum ConnectionError: Error {
    case unknownHost
  }

  /// Runs `operation` against the host identified by `signingHostId`, preferring an already
  /// connected live host and falling back to an ephemeral standalone `RemoteChannel` on cold wake.
  @MainActor
  static func withHostClient<T: Sendable>(
    signingHostId: String,
    app: AppModel?,
    timeout: Duration,
    operation: @escaping @Sendable (HostClient, RemoteChannel?) async throws -> T
  ) async throws -> T {
    if let app,
      let liveHost = app.hosts.first(where: { host in
        app.knownHosts.hosts.first(where: { $0.id == host.id })?.signingId == signingHostId
      }), liveHost.state == .connected
    {
      let client = liveHost.client
      let remote = liveHost.remote
      return try await withTimeout(timeout) {
        try await operation(client, remote)
      }
    }

    let channel: RemoteChannel
    var account: AccountModel?
    if let app {
      guard let known = app.knownHosts.hosts.first(where: { $0.signingId == signingHostId }) else {
        throw ConnectionError.unknownHost
      }
      channel = app.channel(to: known)
    } else {
      let services = CloudServices.current
      let servers = InstanceStore(officialOrigin: services.account.absoluteString)
      let server =
        YuyuBrand.TEAM_INSTANCES
        ? servers.activeInstance : ServerInstance.official(origin: services.account.absoluteString)
      let store = KnownHostStore(file: server.storageScope.knownHostsFile())
      guard let known = store.hosts.first(where: { $0.signingId == signingHostId }) else {
        throw ConnectionError.unknownHost
      }
      let standalone = AccountModel(
        services: services, instance: server, policy: AppModel.policy(of: server, in: servers),
        managedLockedSHA256: YuyuBrand.TEAM_INSTANCES ? servers.managedConfig?.lockedCertificateSHA256 : nil)
      account = standalone
      channel = makeStandaloneChannel(to: known, account: standalone)
    }

    let messages = channel.messages()
    let draining = Task { for await _ in messages {} }
    defer {
      draining.cancel()
      account?.stop()
      Task { await channel.stop() }
    }
    let client = HostClient(channel: channel)
    return try await withTimeout(timeout) {
      try await operation(client, channel)
    }
  }

  /// `withHostClient` for a message, whose `operation` takes the id it goes with. Running out of
  /// time throws `TimedOut` while the host was not reached, so nothing went out, and the host's
  /// `timeout` once the message was on its way, when it may have arrived.
  @MainActor
  static func sendMessage<T: Sendable>(
    signingHostId: String, app: AppModel?, timeout: Duration, to scope: String,
    operation: @escaping @Sendable (HostClient, _ requestId: String) async throws -> T
  ) async throws -> T {
    let requestId = UUID().uuidString.lowercased()
    let went = WentOut()
    do {
      return try await withHostClient(signingHostId: signingHostId, app: app, timeout: timeout) { client, _ in
        // Any answer, a refusal too, says the host is reached.
        _ = try? await client.checkSend(requestId, to: scope)
        try Task.checkCancellation()
        try await AppLock.checkExternal()
        went.mark()
        return try await operation(client, requestId)
      }
    } catch is TimedOut where went.isMarked {
      throw HostRequestError(code: "timeout", message: "")
    }
  }

  private nonisolated final class WentOut: Sendable {
    private let value = Mutex(false)
    var isMarked: Bool { value.withLock { $0 } }
    func mark() { value.withLock { $0 = true } }
  }

  /// Builds a lightweight standalone `RemoteChannel` for cold background intent execution.
  @MainActor
  private static func makeStandaloneChannel(to host: KnownHost, account: AccountModel) -> RemoteChannel {
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    let client = ClientInfo(version: version ?? "0.0.0", platform: UIDevice.current.canonicalPlatform)
    let deviceKeys = DeviceKeyStore.shared
    return RemoteChannel(
      host: host, client: client, deviceKey: { try deviceKeys.key() }, relay: account.relayAccess,
      account: account.signedInId.read)
  }
}
