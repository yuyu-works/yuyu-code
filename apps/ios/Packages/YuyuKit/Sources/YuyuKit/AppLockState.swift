import Foundation

/// Pure state machine for App Lock's cover window, background lock delay, and automatic unlock
/// eligibility.
public struct AppLockState: Equatable, Sendable {
  /// Scene lifecycle phase mirrored from SwiftUI's `ScenePhase`.
  public enum ScenePhase: Equatable, Sendable {
    case active
    case inactive
    case background
  }

  /// What covers Kettu's main pages.
  public enum Cover: Equatable, Sendable {
    case clear
    case blurred
    case locked
  }

  /// Side effects the app should apply after a state transition.
  public struct Effect: Equatable, Sendable {
    /// Target cover state to display.
    public var cover: Cover
    /// Whether the cover transition should animate.
    public var animated: Bool
    /// Whether the app should start an automatic biometric unlock attempt.
    public var shouldAutoUnlock: Bool

    public init(cover: Cover, animated: Bool, shouldAutoUnlock: Bool = false) {
      self.cover = cover
      self.animated = animated
      self.shouldAutoUnlock = shouldAutoUnlock
    }
  }

  public private(set) var locked: Bool
  /// When Kettu entered `.background` while waiting out a positive lock delay.
  public private(set) var leftAt: Date?
  /// Biometric unlock was cancelled or failed: wait for an explicit tap until Kettu goes to the
  /// background again.
  public private(set) var declined = false
  public private(set) var phase: ScenePhase = .active
  /// Whether Kettu's main pages show, the only ones the lock covers.
  public private(set) var guardsMain = false
  /// Whether App Lock is currently turned on.
  public private(set) var isEnabled: Bool

  public init(isEnabled: Bool, locked: Bool? = nil) {
    self.isEnabled = isEnabled
    self.locked = locked ?? isEnabled
  }

  /// What covers Kettu's main pages: the locked page while locked; when App Lock is on, a blur
  /// only in `.background` so the App Switcher snapshot stays private while transient `.inactive`
  /// overlays (Control Center, Notification Center, system sheets, Face ID prompts) never flash a
  /// white cover.
  public var cover: Cover {
    guard guardsMain, isEnabled else { return .clear }
    if locked { return .locked }
    return phase == .background ? .blurred : .clear
  }

  /// A pending background delay is settled only when the scene comes back to active.
  public var canProcessShares: Bool {
    !locked && (!isEnabled || (phase != .background && leftAt == nil))
  }

  /// Whether an unlock attempt may start right now.
  public func canUnlock(automatic: Bool, unlocking: Bool) -> Bool {
    guard isEnabled, locked, !unlocking else { return false }
    if automatic && (declined || phase != .active) { return false }
    return true
  }

  /// Whether transitioning from `previous` to `next` should animate when animation is allowed.
  ///
  /// Only unlocking from `.locked` to `.clear` fades smoothly. Covering on `.background` or
  /// locking applies immediately so content never leaks, and clearing `.blurred` on return to
  /// foreground applies immediately so no white veil lingers.
  public static func shouldAnimateCoverChange(from previous: Cover, to next: Cover, allowAnimation: Bool) -> Bool {
    allowAnimation && previous == .locked && next == .clear
  }

  /// Updates whether Kettu's main pages are shown.
  @discardableResult
  public mutating func setGuardsMain(_ shows: Bool) -> Effect {
    guardsMain = shows
    return Effect(cover: cover, animated: false)
  }

  /// Synchronizes the user's App Lock setting. Turning App Lock off clears any lock and cover.
  @discardableResult
  public mutating func setEnabled(_ enabled: Bool) -> Effect {
    let previous = cover
    isEnabled = enabled
    if !enabled {
      locked = false
      leftAt = nil
      declined = false
    }
    let next = cover
    return Effect(
      cover: next,
      animated: Self.shouldAnimateCoverChange(from: previous, to: next, allowAnimation: false)
    )
  }

  /// Applies a scene phase change at `now` with the current `isEnabled` and `delaySeconds`.
  @discardableResult
  public mutating func sceneChanged(
    from old: ScenePhase,
    to new: ScenePhase,
    isEnabled: Bool,
    delaySeconds: Int,
    now: Date = .now
  ) -> Effect {
    let previousCover = cover
    self.isEnabled = isEnabled
    if !isEnabled {
      locked = false
      leftAt = nil
      declined = false
    }
    phase = new
    let moved = old != new
    if moved {
      switch new {
      case .background:
        leave(delaySeconds: delaySeconds, now: now)
      case .inactive:
        // Lock before returning from `.background` becomes visible if the grace period elapsed,
        // preventing a brief clear frame during the `.background -> .inactive -> .active` resume.
        if old == .background {
          lockIfTimedOut(delaySeconds: delaySeconds, now: now)
        }
      case .active:
        back(delaySeconds: delaySeconds, now: now)
      }
    }
    let nextCover = cover
    let shouldAutoUnlock = moved && new == .active && canUnlock(automatic: true, unlocking: false)
    return Effect(
      cover: nextCover,
      animated: Self.shouldAnimateCoverChange(
        from: previousCover, to: nextCover, allowAnimation: new != .background),
      shouldAutoUnlock: shouldAutoUnlock
    )
  }

  /// Records a successful unlock.
  @discardableResult
  public mutating func didUnlock() -> Effect {
    let previousCover = cover
    locked = false
    leftAt = nil
    declined = false
    let nextCover = cover
    return Effect(
      cover: nextCover,
      animated: Self.shouldAnimateCoverChange(
        from: previousCover, to: nextCover, allowAnimation: phase != .background)
    )
  }

  /// Records a cancelled or failed unlock attempt.
  public mutating func didDeclineUnlock() {
    declined = true
  }

  /// Which biometric/passcode gate applies when an action allows a request and/or grants Full
  /// access, collapsing both settings into a single prompt when both apply.
  public enum ApprovalGate: Equatable, Sendable {
    case none
    case allow
    case fullAccess

    @MainActor public func authorize(allow: () async -> Bool, fullAccess: () async -> Bool) async -> Bool {
      switch self {
      case .none: true
      case .allow: await allow()
      case .fullAccess: await fullAccess()
      }
    }
  }

  public static func requiredApprovalGate(
    allows: Bool,
    choosesFullAccess: Bool,
    requireBeforeAllowing: Bool,
    requireBeforeFullAccess: Bool
  ) -> ApprovalGate {
    if choosesFullAccess && requireBeforeFullAccess { return .fullAccess }
    if allows && requireBeforeAllowing { return .allow }
    return .none
  }

  /// Whether an out-of-app permission allow (notification, Live Activity, or widget) must be
  /// blocked because App Lock or approval lock is enabled. Deny (`allow == false`) is never blocked.
  public static func blocksExternalPermissionAnswer(
    allow: Bool,
    appLockEnabled: Bool,
    requireBeforeAllowing: Bool
  ) -> Bool {
    allow && (appLockEnabled || requireBeforeAllowing)
  }

  /// Whether an out-of-app question choice tap must be blocked because App Lock is enabled.
  public static func blocksExternalQuestionOption(appLockEnabled: Bool) -> Bool {
    appLockEnabled
  }

  /// Whether an out-of-app custom text reply to a waiting question must be blocked because
  /// App Lock or approval lock is enabled.
  public static func blocksExternalQuestionTextReply(
    appLockEnabled: Bool,
    requireBeforeAllowing: Bool
  ) -> Bool {
    appLockEnabled || requireBeforeAllowing
  }

  /// Whether read-only out-of-app shortcuts (`ProjectSessionsIntent`, `WhatNeedsMeIntent`) must
  /// hide session titles and request details. Only App Lock enables redaction; requiring
  /// verification before allowing does not affect read-only summaries.
  public static func hidesExternalShortcutDetails(
    appLockEnabled: Bool,
    requireBeforeAllowing: Bool
  ) -> Bool {
    appLockEnabled
  }

  /// Counts-only spoken summary for read-only shortcuts when App Lock is enabled, reporting only
  /// waiting and running counts without session titles, project names, or request details.
  public static func lockedShortcutDialog(needs: Int, running: Int) -> String {
    let needs = max(0, needs)
    let running = max(0, running)
    if needs == 1 {
      return running > 0
        ? ty("1 needs you, and \(running) working. Unlock Yuyu Code to see details.")
        : ty("1 needs you. Unlock Yuyu Code to see details.")
    }
    if needs > 1 {
      return running > 0
        ? ty("\(needs) need you, and \(running) working. Unlock Yuyu Code to see details.")
        : ty("\(needs) need you. Unlock Yuyu Code to see details.")
    }
    if running > 0 {
      return ty("\(running) working. Nothing needs you.")
    }
    return ty("Nothing needs you and nothing is working.")
  }

  /// Whether changing a boolean host/security setting moves it in a more permissive direction and
  /// therefore requires Full access verification.
  public static func requiresFullAccessVerificationForToggle(
    current: Bool,
    requested: Bool,
    permissiveValue: Bool
  ) -> Bool {
    requested != current && requested == permissiveValue
  }

  /// Resolves a toggle change for a setting that requires authentication before turning off.
  /// Turning the setting on succeeds without authenticating; turning it off calls `authenticate`
  /// and keeps the setting enabled when authentication fails or is cancelled.
  public static func resolveProtectedToggleChange(
    current: Bool,
    requested: Bool,
    isolation: isolated (any Actor)? = #isolation,
    authenticate: () async -> Bool
  ) async -> Bool {
    guard requested != current else { return current }
    if requested { return true }
    return await authenticate() ? false : true
  }

  /// Resolves a change to App Lock's background lock delay. Shortening or keeping the same delay
  /// succeeds immediately; increasing the delay (weakening App Lock) calls `authenticate` and
  /// keeps the current delay when authentication fails or is cancelled.
  public static func resolveProtectedDelayChange(
    current: Int,
    requested: Int,
    isolation: isolated (any Actor)? = #isolation,
    authenticate: () async -> Bool
  ) async -> Int {
    guard requested != current else { return current }
    if requested < current { return requested }
    return await authenticate() ? requested : current
  }

  private mutating func leave(delaySeconds: Int, now: Date) {
    declined = false
    guard isEnabled, !locked else { return }
    if delaySeconds <= 0 {
      locked = true
      leftAt = nil
    } else if leftAt == nil {
      leftAt = now
    }
  }

  private mutating func lockIfTimedOut(delaySeconds: Int, now: Date) {
    guard isEnabled, let leftAt else { return }
    if now.timeIntervalSince(leftAt) >= Double(delaySeconds) {
      locked = true
      self.leftAt = nil
    }
  }

  private mutating func back(delaySeconds: Int, now: Date) {
    defer { leftAt = nil }
    lockIfTimedOut(delaySeconds: delaySeconds, now: now)
  }
}
