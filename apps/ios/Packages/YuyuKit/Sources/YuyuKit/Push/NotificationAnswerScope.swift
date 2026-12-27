import Foundation
import Synchronization

/// The sign-in and paired computer at the tap, before feedback or a request refresh can suspend.
public final class NotificationAnswerScope: Sendable {
  /// The timeout starts when the host operation begins, after the tap's feedback.
  public typealias Pending = (scope: NotificationAnswerScope, deadline: ContinuousClock.Instant)
  @TaskLocal public static var current: Pending?

  public enum Action: Sendable {
    case permission(allow: Bool)
    case choice
    case text

    func blocked(appLock: Bool, approvalLock: Bool) -> Bool {
      switch self {
      case .permission(let allow):
        AppLockState.blocksExternalPermissionAnswer(
          allow: allow, appLockEnabled: appLock, requireBeforeAllowing: approvalLock)
      case .choice:
        AppLockState.blocksExternalQuestionOption(appLockEnabled: appLock)
      case .text:
        AppLockState.blocksExternalQuestionTextReply(appLockEnabled: appLock, requireBeforeAllowing: approvalLock)
      }
    }
  }

  private let owner: PairingAccount
  private let target: KnownHost
  private let store: KnownHostStore
  private let pairing: UUID?
  private let action: Action
  private let isActive: @Sendable () -> Bool
  private let locks: @Sendable () -> (Bool, Bool)
  private let cancelled = Mutex(false)

  public init(
    owner: PairingAccount, host: KnownHost, store: KnownHostStore, action: Action,
    isActive: @escaping @Sendable () -> Bool, locks: @escaping @Sendable () -> (Bool, Bool)
  ) {
    self.owner = owner
    target = host
    self.store = store
    pairing = store.pairingID(for: host.publicKey)
    self.action = action
    self.isActive = isActive
    self.locks = locks
  }

  static func forRequest(_ method: String) -> Pending? {
    method == "permissions.respond" ? current : nil
  }

  private func matches(_ candidate: KnownHost) -> Bool {
    candidate.publicKey == target.publicKey && candidate.signingKey == target.signingKey
      && candidate.account == owner.id && !candidate.wasRemoved && !candidate.belongsElsewhere(signedIn: owner.id)
  }

  /// Avoid even refreshing a pending request after the tap loses its owner.
  public func isCurrent(signedIn: String?) -> Bool {
    guard let id = owner.id, isAccountId(id), signedIn == id, target.signingKey != nil, matches(target),
      let pairing, store.pairingID(for: target.publicKey) == pairing,
      store.notificationHosts?.contains(where: matches) == true
    else { return false }
    let (appLock, approvalLock) = locks()
    return !action.blocked(appLock: appLock, approvalLock: approvalLock) && isActive() && owner.isCurrent
  }

  // The channel can drain the queue before the actor receives its cancellation message.
  func cancel() {
    cancelled.withLock { $0 = true }
  }

  var isCancelled: Bool { cancelled.withLock { $0 } }

  func permits(host: KnownHost, signedIn: String?, connectionAccount: String?) -> Bool {
    connectionAccount == signedIn && matches(host) && isCurrent(signedIn: signedIn) && !isCancelled
  }
}
