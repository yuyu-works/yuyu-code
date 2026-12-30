import Foundation
import Synchronization
import UIKit
import YuyuKit

/// Executes a host RPC for interactive Live Activity and notification actions without waiting for
/// SwiftUI's `WindowGroup` scene or `AppModel` to mount.
///
/// When iOS wakes a terminated app in the background to perform a `LiveActivityIntent` or
/// `UNNotificationResponse`, no SwiftUI scene is created, so awaiting `attachedApp()` would hang
/// indefinitely. This responder reuses the connection of the app in front when there is one and
/// otherwise dials a lightweight standalone `RemoteChannel` from the persisted `KnownHostStore`,
/// `DeviceKeyStore` and account of the server this device uses, under that server's rules.
enum BackgroundResponder {
  enum ConnectionError: Error {
    case unknownHost
  }

  typealias CheckHost = @MainActor @Sendable () throws -> Void

  /// Cold notification actions, shortcuts and silent withdrawals share the active server's pairings.
  @MainActor
  struct StandaloneContext {
    let services: CloudServices
    let servers: InstanceStore
    let server: ServerInstance
    let store: KnownHostStore

    init() {
      services = CloudServices.current
      servers = InstanceStore(officialOrigin: services.account.absoluteString)
      server =
        YuyuBrand.TEAM_INSTANCES
        ? servers.activeInstance : ServerInstance.official(origin: services.account.absoluteString)
      store = KnownHostStore(file: server.storageScope.knownHostsFile())
    }
  }

  @MainActor
  private static func standaloneHost(_ signingHostId: String) throws -> (KnownHost, KnownHostStore, AccountModel) {
    let context = StandaloneContext()
    let store = context.store
    let (server, servers) = (context.server, context.servers)
    guard let known = store.hosts.first(where: { $0.signingId == signingHostId }) else {
      throw ConnectionError.unknownHost
    }
    let account = AccountModel(
      services: context.services, instance: server, policy: AppModel.policy(of: server, in: servers),
      managedLockedSHA256: YuyuBrand.TEAM_INSTANCES ? servers.managedConfig?.lockedCertificateSHA256 : nil,
      standalone: true)
    return (known, store, account)
  }

  @MainActor
  static func replyOwner(_ host: KnownHost, account: AccountModel) -> PushNotice.ReplyOwner? {
    let id = account.signedInId.value
    guard !host.wasRemoved, !host.belongsElsewhere(signedIn: id) else { return nil }
    return PushNotice.ReplyOwner(account: id, instance: account.instance.id, host: host.id)
  }

  /// Resolve the recipient before the first suspension, including when there is no scene yet.
  @MainActor
  struct Answer {
    fileprivate let scope: NotificationAnswerScope
    fileprivate let app: AppModel?
    fileprivate let known: KnownHost
    fileprivate let account: AccountModel

    init(
      _ signingHostId: String, in model: NotificationsModel, action: NotificationAnswerScope.Action,
      captureOwner: (PushNotice.ReplyOwner?) -> Void = { _ in }
    ) throws {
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
      captureOwner(BackgroundResponder.replyOwner(known, account: account))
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
    operation: @escaping @Sendable (HostClient, RemoteChannel?, CheckHost) async throws -> Void
  ) async throws {
    let app = answer.app
    defer { if app == nil { answer.account.stop() } }
    guard let signingHostId = answer.known.signingId, app == nil || app?.account === answer.account,
      answer.scope.isCurrent(signedIn: answer.account.signedInId.value)
    else { throw CancellationError() }
    try await withHostClient(
      signingHostId: signingHostId, app: app, timeout: timeout, answer: answer, operation: operation)
  }

  /// Runs `operation` against the host identified by `signingHostId`, preferring an already
  /// connected live host and falling back to an ephemeral standalone `RemoteChannel` on cold wake.
  @MainActor
  static func withHostClient<T: Sendable>(
    signingHostId: String,
    app: AppModel?,
    timeout: Duration,
    answer: Answer? = nil,
    captureStandaloneOwner: (PushNotice.ReplyOwner?) -> Void = { _ in },
    operation: @escaping @Sendable (HostClient, RemoteChannel?, CheckHost) async throws -> T
  ) async throws -> T {
    let channel: RemoteChannel
    var account: AccountModel?
    defer { account?.stop() }
    let checkHost: CheckHost
    if let app {
      let store = app.knownHosts
      let signedIn = app.account.signedInId.value
      guard let known = store.hosts.first(where: { $0.signingId == signingHostId }),
        let host = app.host(known.id)
      else { throw ConnectionError.unknownHost }
      // A fresh channel must not bypass a removal, account change or instance switch.
      checkHost = {
        try Task.checkCancellation()
        guard app.knownHosts === store, store.readout.opened, app.account.signedInId.value == signedIn,
          app.host(known.id) === host, !host.wasRemoved,
          let current = store.hosts.first(where: { $0.publicKey == known.publicKey }),
          current.signingId == signingHostId, !current.wasRemoved,
          !current.belongsElsewhere(signedIn: signedIn)
        else { throw ConnectionError.unknownHost }
      }
      try checkHost()
      if let answer, known.id != answer.known.id { throw ConnectionError.unknownHost }
      if app.foreground, host.state == .connected {
        if answer != nil, host.remote == nil { throw ConnectionError.unknownHost }
        let client = host.client
        let remote = host.remote
        return try await withTimeout(timeout, answer: answer?.scope) {
          try await operation(client, remote, checkHost)
        }
      }
      channel = app.channel(to: known)
    } else if let answer {
      checkHost = {
        try Task.checkCancellation()
        guard answer.scope.isCurrent(signedIn: answer.account.signedInId.value) else { throw CancellationError() }
      }
      try checkHost()
      channel = makeStandaloneChannel(to: answer.known, account: answer.account)
    } else {
      let (known, store, standalone) = try standaloneHost(signingHostId)
      account = standalone
      captureStandaloneOwner(replyOwner(known, account: standalone))
      let servers = InstanceStore(officialOrigin: CloudServices.current.account.absoluteString)
      let server = servers.activeInstance
      let signedIn = standalone.signedInId.value
      checkHost = {
        try Task.checkCancellation()
        guard !YuyuBrand.TEAM_INSTANCES || servers.activeInstance.id == server.id,
          standalone.signedInId.value == signedIn, store.open(),
          let current = store.hosts.first(where: { $0.publicKey == known.publicKey }),
          current.signingId == signingHostId, !current.wasRemoved,
          !current.belongsElsewhere(signedIn: signedIn)
        else { throw ConnectionError.unknownHost }
      }
      try checkHost()
      channel = makeStandaloneChannel(to: known, account: standalone)
    }

    let messages = channel.messages()
    let draining = Task { for await _ in messages {} }
    defer {
      draining.cancel()
      Task { await channel.stop() }
    }
    let client = HostClient(channel: channel)
    return try await withTimeout(timeout, answer: answer?.scope) {
      try await operation(client, channel, checkHost)
    }
  }

  /// `withHostClient` for a message, whose `operation` takes the id it goes with. Running out of
  /// time throws `TimedOut` while the host was not reached, so nothing went out, and the host's
  /// `timeout` once the message was on its way, when it may have arrived.
  @MainActor
  static func sendMessage<T: Sendable>(
    signingHostId: String, app: AppModel?, timeout: Duration, to scope: String,
    captureStandaloneOwner: (PushNotice.ReplyOwner?) -> Void = { _ in },
    operation: @escaping @Sendable (HostClient, _ requestId: String) async throws -> T
  ) async throws -> T {
    let requestId = UUID().uuidString.lowercased()
    let went = SendFlag()
    do {
      return try await withHostClient(
        signingHostId: signingHostId, app: app, timeout: timeout, captureStandaloneOwner: captureStandaloneOwner
      ) {
        client, _, checkHost in
        do {
          _ = try await client.checkSend(requestId, to: scope)
        } catch where BackgroundSendProbe.indicatesHostReached(error) {
          // A host-level refusal (such as `unknown_method` on older hosts) still proves the host answered.
        }
        try await checkHost()
        try await AppLock.checkExternal()
        try Task.checkCancellation()
        went.mark()
        return try await operation(client, requestId)
      }
    } catch is TimedOut where went.isMarked {
      throw HostRequestError(code: "timeout", message: "")
    } catch {
      if !went.isMarked {
        throw BackgroundSendProbe.preSendFailure(error)
      }
      throw error
    }
  }

  nonisolated final class SendFlag: Sendable {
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
