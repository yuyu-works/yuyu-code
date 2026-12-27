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

  @MainActor
  private static func standaloneHost(_ signingHostId: String) throws -> (KnownHost, KnownHostStore, AccountModel) {
    let services = CloudServices.current
    let servers = InstanceStore(officialOrigin: services.account.absoluteString)
    let server =
      YuyuBrand.TEAM_INSTANCES
      ? servers.activeInstance : ServerInstance.official(origin: services.account.absoluteString)
    let store = KnownHostStore(file: server.storageScope.knownHostsFile())
    guard let known = store.hosts.first(where: { $0.signingId == signingHostId }) else {
      throw ConnectionError.unknownHost
    }
    let account = AccountModel(
      services: services, instance: server, policy: AppModel.policy(of: server, in: servers),
      managedLockedSHA256: YuyuBrand.TEAM_INSTANCES ? servers.managedConfig?.lockedCertificateSHA256 : nil)
    return (known, store, account)
  }

  /// Resolve the recipient before the first suspension, including when there is no scene yet.
  @MainActor
  struct Answer {
    fileprivate let scope: NotificationAnswerScope
    fileprivate let app: AppModel?
    fileprivate let known: KnownHost
    fileprivate let account: AccountModel

    init(_ signingHostId: String, in model: NotificationsModel, action: NotificationAnswerScope.Action) throws {
      let store: KnownHostStore
      let app = model.app
      self.app = app
      if let app {
        store = app.knownHosts
        guard let host = store.notificationHosts?.first(where: { $0.signingId == signingHostId }) else {
          throw ConnectionError.unknownHost
        }
        known = host
        account = app.account
      } else {
        (known, store, account) = try BackgroundResponder.standaloneHost(signingHostId)
      }
      let unlockKey = AppLock.unlockKey
      let allowKey = AppLock.allowKey
      let scope = NotificationAnswerScope(
        owner: account.pairingAccount, host: known, store: store, action: action,
        isActive: model.answerIsCurrent(),
        locks: { (UserDefaults.standard.bool(forKey: unlockKey), UserDefaults.standard.bool(forKey: allowKey)) })
      guard scope.isCurrent(signedIn: account.signedInId.value) else {
        if app == nil { account.stop() }
        throw CancellationError()
      }
      self.scope = scope
    }
  }

  @MainActor
  static func withHostClient(
    for answer: Answer, timeout: Duration,
    operation: @escaping @Sendable (HostClient, RemoteChannel?) async throws -> Void
  ) async throws {
    let app = answer.app
    defer { if app == nil { answer.account.stop() } }
    guard let signingHostId = answer.known.signingId, app == nil || app?.account === answer.account,
      answer.scope.isCurrent(signedIn: answer.account.signedInId.value)
    else { throw CancellationError() }
    try await NotificationAnswerScope.$current.withValue(answer.scope) {
      try await withHostClient(
        signingHostId: signingHostId, app: app, timeout: timeout, answer: answer, operation: operation)
    }
  }

  /// Runs `operation` against the host identified by `signingHostId`, preferring an already
  /// connected live host and falling back to an ephemeral standalone `RemoteChannel` on cold wake.
  @MainActor
  static func withHostClient<T: Sendable>(
    signingHostId: String,
    app: AppModel?,
    timeout: Duration,
    answer: Answer? = nil,
    operation: @escaping @Sendable (HostClient, RemoteChannel?) async throws -> T
  ) async throws -> T {
    if let app,
      let liveHost = app.hosts.first(where: { host in
        app.knownHosts.hosts.first(where: { $0.id == host.id })?.signingId == signingHostId
      }), liveHost.state == .connected
    {
      let client = liveHost.client
      let remote = liveHost.remote
      if let answer, remote == nil || liveHost.id != answer.known.id { throw ConnectionError.unknownHost }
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
      if let answer, known.id != answer.known.id { throw ConnectionError.unknownHost }
      channel = app.channel(to: known)
    } else if let answer {
      channel = makeStandaloneChannel(to: answer.known, account: answer.account)
    } else {
      let (known, _, standalone) = try standaloneHost(signingHostId)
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
