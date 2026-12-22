import Foundation

// Pure motion policy, per-set personality curves, and timestamp-driven reaction state machine for
// preset Bot avatars. Mirrors the desktop's motion.ts, press.ts, and monster.css while staying
// framework-free so every timing window, interruption rule, size threshold, and Reduce Motion
// guard can be verified with unit tests.

/// What a preset Bot figure depicts, matching the desktop's `FigureState`.
public enum BotFigureState: String, Hashable, Sendable, CaseIterable {
  case idle
  case working
  case needs
  case paused
  case done
  case unread

  /// Resolves the displayed figure state from a Bot's live status, unread flag, and temporary
  /// post-work flourish.
  public static func resolve(status: BotStatus?, unread: Bool, doneFlourish: Bool) -> Self {
    if doneFlourish { return .done }
    switch status {
    case .running: return .working
    case .needsYou: return .needs
    case .paused: return .paused
    case .idle, nil: return unread ? .unread : .idle
    }
  }

  /// Only finishing active work (`running -> idle`) on the same Bot triggers the celebratory done flourish.
  public static func shouldStartDoneFlourish(
    from old: BotStatus?,
    to new: BotStatus?,
    fromBotId: String? = nil,
    toBotId: String? = nil
  ) -> Bool {
    guard fromBotId == toBotId else { return false }
    return old == .running && new == .idle
  }
}

/// A temporary facial expression caused by direct touch interaction.
public enum BotFigureMood: String, Hashable, Sendable, CaseIterable {
  case surprised
  case dizzy
  case happy
}

/// One-shot or held body moves layered over a figure's resting or looping pose.
public enum BotFigureMove: String, Hashable, Sendable, CaseIterable {
  case poke
  case hop
  case wiggle
  case stretch
  case dizzy
  case pet
  case enterIdle
  case enterWorking
  case enterNeeds
  case enterPaused
  case enterDone

  /// Entrance transition played when entering `state`, or `nil` when no entrance plays.
  public static func entrance(for state: BotFigureState) -> Self? {
    switch state {
    case .idle: .enterIdle
    case .working: .enterWorking
    case .needs: .enterNeeds
    case .paused: .enterPaused
    case .done: .enterDone
    case .unread: nil
    }
  }

  /// Base duration in milliseconds at `durationScale == 1.0` (matching desktop `monster.css`).
  public var baseDurationMs: Int {
    switch self {
    case .poke: 560
    case .hop: 520
    case .enterWorking: 620
    case .enterNeeds: 700
    case .enterDone: 980
    case .wiggle: 620
    case .enterIdle: 640
    case .stretch: 1100
    case .dizzy: 720
    case .pet: 720
    case .enterPaused: 820
    }
  }

  /// Whether this move repeats continuously while active rather than ending after one cycle.
  public var isRepeating: Bool { self == .pet }

  /// Effective single-cycle duration in milliseconds scaled by `set`'s personality.
  public func durationMs(for set: BotAvatarSet) -> Int {
    Int((Double(baseDurationMs) * set.motionPersonality.durationScale).rounded())
  }
}

/// Small ambient moves played occasionally while an avatar is large enough and not busy.
public enum BotFigureAmbientBehavior: String, Hashable, Sendable, CaseIterable {
  case glance
  case look
  case blink
  case wiggle
  case stretch
  case hop

  /// Weighted pool of ambient behaviors allowed in `state`. Needing you and paused stay still.
  public static func pool(for state: BotFigureState) -> [Self] {
    switch state {
    case .idle: [.glance, .glance, .look, .blink, .wiggle, .stretch, .hop]
    case .working: [.glance, .stretch]
    case .done, .unread: [.hop, .glance]
    case .needs, .paused: []
    }
  }

  /// Body move paired with this ambient behavior, or `nil` for eye-only behaviors.
  public var bodyMove: BotFigureMove? {
    switch self {
    case .wiggle: .wiggle
    case .stretch: .stretch
    case .hop: .hop
    case .glance, .look, .blink: nil
    }
  }
}

/// Placement surface governing motion restraint on mobile screens.
public enum BotFigureSurface: String, Hashable, Sendable, CaseIterable {
  /// Standalone subject (Bot profile header, empty chat hero, avatar picker preview, chat header).
  case hero
  /// Repeated rows, strips, badges, or cards: desktop sidebar quiet mode (plays one cycle per state
  /// change with no idle fidgets, no bursts, and no touch reactions).
  case list
  /// Always static (picker grid, offline host, quiet preview, widgets).
  case still
}

/// How many cycles a state's resting loop plays on a given surface.
public enum BotFigureLoopMode: Hashable, Sendable {
  case none
  /// Desktop `data-quiet` (`--ym-repeat: 1`): plays one cycle per state, then rests still.
  case once
  /// Continuous looping on standalone hero surfaces (`--ym-repeat: infinite`).
  case continuous
}

/// Per-set physics tuning matching desktop `monster.css` (`--sq`, `--up`, `--dur`, `--ease`).
public struct BotAvatarMotionPersonality: Hashable, Sendable {
  /// Squash-and-stretch amplitude (`--sq`).
  public let squash: Double
  /// Jump height multiplier (`--up`).
  public let jumpHeightScale: Double
  /// Duration multiplier (`--dur`).
  public let durationScale: Double
  /// Whether the figure flips 360 degrees during `enterDone`.
  public let flipsOnDone: Bool
  /// Cubic-bezier control points `(x1, y1, x2, y2)` for move segments.
  public let easeX1: Double
  public let easeY1: Double
  public let easeX2: Double
  public let easeY2: Double

  /// Geometric monsters: crisp springy settle.
  public static let spring = Self(
    squash: 0.10, jumpHeightScale: 1.0, durationScale: 1.0, flipsOnDone: false,
    easeX1: 0.30, easeY1: 0.70, easeX2: 0.40, easeY2: 1.0)

  /// Plush blobs: deeper squash, lower jump, slower soft rebound, celebratory flip on done.
  public static let plush = Self(
    squash: 0.17, jumpHeightScale: 0.85, durationScale: 1.35, flipsOnDone: true,
    easeX1: 0.25, easeY1: 0.80, easeX2: 0.35, easeY2: 1.0)
}

extension BotAvatarSet {
  /// Motion curve personality for this avatar set.
  public var motionPersonality: BotAvatarMotionPersonality {
    switch self {
    case .geo: .spring
    case .blob: .plush
    }
  }
}

/// Size, visibility, surface, and accessibility policy deciding which avatar animations may run.
public struct BotAvatarMotionPolicy: Hashable, Sendable {
  /// Avatars smaller than 20 pt never animate.
  public static let minimumMotionSize: Double = 20
  /// Avatars smaller than 32 pt never emit confetti or hearts (matching desktop `size >= 32`).
  public static let minimumParticleSize: Double = 32
  /// Ambient idle behaviors run only at 38 pt and above (matching desktop `size >= 38`).
  public static let minimumAmbientSize: Double = 38
  /// Delay range (milliseconds) between idle ambient behaviors (matching desktop `2.6–7.2 s`).
  public static let ambientIntervalRangeMs: ClosedRange<Int> = 2600...7200

  public var size: Double
  public var surface: BotFigureSurface
  public var interactive: Bool
  public var reduceMotion: Bool
  public var isVisible: Bool
  public var isAppActive: Bool

  public init(
    size: Double,
    surface: BotFigureSurface,
    interactive: Bool = false,
    reduceMotion: Bool = false,
    isVisible: Bool = true,
    isAppActive: Bool = true
  ) {
    self.size = size
    self.surface = surface
    self.interactive = interactive
    self.reduceMotion = reduceMotion
    self.isVisible = isVisible
    self.isAppActive = isAppActive
  }

  /// Master gate for any animated motion.
  public var isMotionAllowed: Bool {
    size >= Self.minimumMotionSize && surface != .still && !reduceMotion && isVisible && isAppActive
  }

  /// Loop playback mode for `state`: hero surfaces loop continuously, list surfaces play one cycle
  /// (matching desktop sidebar `--ym-repeat: 1`), and still/hidden/reduced surfaces stay static.
  public func loopMode(for state: BotFigureState) -> BotFigureLoopMode {
    guard isMotionAllowed else { return .none }
    switch surface {
    case .still:
      return .none
    case .list:
      return .once
    case .hero:
      return .continuous
    }
  }

  /// Whether the avatar may run its state loop continuously in `state`.
  public func allowsContinuousLoop(for state: BotFigureState) -> Bool {
    loopMode(for: state) == .continuous
  }

  /// Whether entering `state` may play a one-shot entrance transition.
  /// Both `.hero` and `.list` play state-change entrances once (matching desktop `motion.ts`);
  /// lists omit ambient fidgets and particle bursts.
  public func allowsStateTransition(to state: BotFigureState) -> Bool {
    guard isMotionAllowed, BotFigureMove.entrance(for: state) != nil else { return false }
    return surface != .still
  }

  /// Whether periodic ambient behaviors may run in `state`.
  public func allowsAmbientBehavior(for state: BotFigureState) -> Bool {
    isMotionAllowed && surface == .hero && size >= Self.minimumAmbientSize
      && !BotFigureAmbientBehavior.pool(for: state).isEmpty
  }

  /// Whether confetti and hearts may spawn around the avatar.
  public var allowsParticles: Bool {
    isMotionAllowed && surface == .hero && size >= Self.minimumParticleSize
  }

  /// Whether tap, triple-tap, and hold reactions are active on this avatar.
  public var allowsInteraction: Bool {
    interactive && surface == .hero && isMotionAllowed
  }
}

/// Output effects produced by `BotAvatarReactionEngine` transitions.
public enum BotAvatarReactionEffect: Equatable, Sendable {
  case playMove(id: UInt64, move: BotFigureMove, durationMs: Int?)
  case stopMove
  case setMood(BotFigureMood?)
  case performAmbient(BotFigureAmbientBehavior)
  case emitHearts
  case emitConfetti
}

/// Pure timestamp-driven state machine for Bot avatar state transitions, ambient triggers, and
/// touch reactions (single tap poke, triple tap dizzy within 900 ms, long-press pet at 480 ms with
/// repeating hearts every 1100 ms). Every new one-shot move interrupts the prior one without
/// queuing.
public struct BotAvatarReactionEngine: Equatable, Sendable {
  public static let tripleTapWindowMs = 900
  public static let tripleTapCount = 3
  public static let longPressHoldMs = 480
  public static let heartBeatIntervalMs = 1100
  public static let surprisedMoodDurationMs = 520
  public static let dizzyMoodDurationMs = 1500
  public static let doneConfettiDelayMs = 160
  public static let doneFlourishDurationMs = 1800

  public struct ActiveMove: Equatable, Sendable {
    public let id: UInt64
    public let move: BotFigureMove
    public let startedAtMs: Int
    /// `nil` for repeating moves (`.pet`); positive duration in ms for one-shot moves.
    public let durationMs: Int?

    public var endsAtMs: Int? { durationMs.map { startedAtMs + $0 } }
  }

  public struct ActiveMood: Equatable, Sendable {
    public let mood: BotFigureMood
    /// `nil` while held (`.happy` during `.pet`).
    public let expiresAtMs: Int?
  }

  public private(set) var activeMove: ActiveMove?
  public private(set) var activeMood: ActiveMood?
  public private(set) var isPressing = false
  public private(set) var isPetting = false
  public private(set) var moveSequence: UInt64 = 0

  private var pressStartedAtMs: Int?
  private var didReachHold = false
  private var nextHeartBeatAtMs: Int?
  private var pendingConfettiAtMs: Int?
  private var recentTapTimestampsMs: [Int] = []

  public init() {}

  /// Current temporary facial mood, or `nil` when showing the base state's face.
  public var mood: BotFigureMood? { activeMood?.mood }

  /// Whether the avatar is currently running a move, mood, or press that blocks ambient fidgets.
  public var isBusy: Bool {
    activeMove != nil || activeMood != nil || isPressing || isPetting
  }

  /// Earliest upcoming timestamp (in ms) when `tick` has work to perform, or `nil` when idle.
  public func nextDeadlineMs() -> Int? {
    var earliest: Int?
    func consider(_ candidate: Int?) {
      guard let candidate else { return }
      if let current = earliest {
        if candidate < current { earliest = candidate }
      } else {
        earliest = candidate
      }
    }
    if isPressing && !didReachHold, let pressStartedAtMs {
      consider(pressStartedAtMs + Self.longPressHoldMs)
    }
    if isPetting {
      consider(nextHeartBeatAtMs)
    }
    consider(pendingConfettiAtMs)
    consider(activeMove?.endsAtMs)
    consider(activeMood?.expiresAtMs)
    return earliest
  }

  /// Handles a change in the Bot's displayed figure state. Ends any active reaction face/pet,
  /// interrupts any playing move without queuing, starts the entrance transition when permitted,
  /// and schedules confetti on `.done` when particles are allowed.
  @discardableResult
  public mutating func transitionState(
    from old: BotFigureState,
    to new: BotFigureState,
    set: BotAvatarSet,
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> [BotAvatarReactionEffect] {
    guard old != new else { return [] }
    var effects: [BotAvatarReactionEffect] = []

    // State changes always clear reaction moods, pending confetti, and any active pet.
    pendingConfettiAtMs = nil
    if isPetting {
      isPetting = false
      nextHeartBeatAtMs = nil
    }
    if activeMood != nil {
      activeMood = nil
      effects.append(.setMood(nil))
    }

    guard policy.allowsStateTransition(to: new), let move = BotFigureMove.entrance(for: new) else {
      if activeMove != nil {
        activeMove = nil
        effects.append(.stopMove)
      }
      return effects
    }

    effects.append(startMove(move, set: set, nowMs: nowMs))
    if new == .done && policy.allowsParticles {
      pendingConfettiAtMs = nowMs + Self.doneConfettiDelayMs
    }
    return effects
  }

  /// Records touch down. Ignores a second finger while a press is already tracked.
  @discardableResult
  public mutating func pointerDown(
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> [BotAvatarReactionEffect] {
    guard policy.allowsInteraction, !isPressing else { return [] }
    isPressing = true
    pressStartedAtMs = nowMs
    didReachHold = false
    return []
  }

  /// Records touch release. If the press reached the long-press threshold (even if cut short by
  /// backgrounding), ends petting and returns `wasLongPress == true` so no tap fires. Otherwise
  /// dispatches a tap reaction.
  @discardableResult
  public mutating func pointerUp(
    set: BotAvatarSet,
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> (wasLongPress: Bool, effects: [BotAvatarReactionEffect]) {
    var effects: [BotAvatarReactionEffect] = []
    let hadPress = isPressing
    if isPressing && !didReachHold, let start = pressStartedAtMs, nowMs - start >= Self.longPressHoldMs {
      didReachHold = true
    }
    let wasLong = didReachHold || isPetting
    isPressing = false
    pressStartedAtMs = nil
    didReachHold = false

    if isPetting {
      isPetting = false
      nextHeartBeatAtMs = nil
      if activeMove?.move == .pet {
        activeMove = nil
        effects.append(.stopMove)
      }
      if activeMood?.mood == .happy {
        activeMood = nil
        effects.append(.setMood(nil))
      }
    }

    if wasLong {
      return (true, effects)
    }
    guard hadPress else {
      return (false, effects)
    }
    effects.append(contentsOf: tap(set: set, policy: policy, nowMs: nowMs))
    return (false, effects)
  }

  /// Cancels an in-flight press (scroll began, finger dragged away, gesture cancelled).
  @discardableResult
  public mutating func cancelPress() -> [BotAvatarReactionEffect] {
    var effects: [BotAvatarReactionEffect] = []
    isPressing = false
    pressStartedAtMs = nil
    // Keep `didReachHold` cleared only on cancel when no trailing pointerUp can arrive; if a
    // caller cancels due to backgrounding while touch is still down, `stopPetForQuiet` preserves
    // `didReachHold`.
    didReachHold = false
    if isPetting {
      isPetting = false
      nextHeartBeatAtMs = nil
      if activeMove?.move == .pet {
        activeMove = nil
        effects.append(.stopMove)
      }
      if activeMood?.mood == .happy {
        activeMood = nil
        effects.append(.setMood(nil))
      }
    }
    return effects
  }

  /// Handles a tap: single/double taps poke with surprised eyes; a third tap within 900 ms triggers
  /// dizzy spin with spiral eyes and resets the tap history. Always interrupts any active move.
  @discardableResult
  public mutating func tap(
    set: BotAvatarSet,
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> [BotAvatarReactionEffect] {
    guard policy.allowsInteraction, !isPetting else { return [] }
    recentTapTimestampsMs = recentTapTimestampsMs.filter { nowMs - $0 <= Self.tripleTapWindowMs }
    recentTapTimestampsMs.append(nowMs)

    if recentTapTimestampsMs.count >= Self.tripleTapCount {
      recentTapTimestampsMs.removeAll(keepingCapacity: true)
      return [
        setMood(.dizzy, expiresAtMs: nowMs + Self.dizzyMoodDurationMs),
        startMove(.dizzy, set: set, nowMs: nowMs),
      ]
    }

    return [
      setMood(.surprised, expiresAtMs: nowMs + Self.surprisedMoodDurationMs),
      startMove(.poke, set: set, nowMs: nowMs),
    ]
  }

  /// Attempts to start an ambient behavior. Ignored when disallowed by policy, state, or while busy.
  @discardableResult
  public mutating func triggerAmbient(
    _ behavior: BotFigureAmbientBehavior,
    state: BotFigureState,
    set: BotAvatarSet,
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> [BotAvatarReactionEffect] {
    guard policy.allowsAmbientBehavior(for: state), !isBusy else { return [] }
    guard BotFigureAmbientBehavior.pool(for: state).contains(behavior) else { return [] }
    if let move = behavior.bodyMove {
      return [startMove(move, set: set, nowMs: nowMs)]
    }
    return [.performAmbient(behavior)]
  }

  /// Advances scheduled deadlines at `nowMs`: hold onset, pet heart beats, delayed done confetti,
  /// one-shot move completion, and mood expiry.
  @discardableResult
  public mutating func tick(
    set: BotAvatarSet,
    policy: BotAvatarMotionPolicy,
    nowMs: Int
  ) -> [BotAvatarReactionEffect] {
    if !policy.isMotionAllowed {
      return pauseForInactivity(preserveHoldFlag: isPressing)
    }

    var effects: [BotAvatarReactionEffect] = []

    if isPressing && !isPetting && !didReachHold,
      let start = pressStartedAtMs,
      nowMs - start >= Self.longPressHoldMs
    {
      didReachHold = true
      if !policy.allowsInteraction {
        isPressing = false
        pressStartedAtMs = nil
      } else {
        isPetting = true
        effects.append(setMood(.happy, expiresAtMs: nil))
        effects.append(startMove(.pet, set: set, nowMs: nowMs))
        if policy.allowsParticles {
          effects.append(.emitHearts)
          nextHeartBeatAtMs = nowMs + Self.heartBeatIntervalMs
        } else {
          nextHeartBeatAtMs = nil
        }
      }
    }

    if isPetting {
      if !policy.allowsInteraction {
        isPetting = false
        nextHeartBeatAtMs = nil
        if activeMove?.move == .pet {
          activeMove = nil
          effects.append(.stopMove)
        }
        if activeMood?.mood == .happy {
          activeMood = nil
          effects.append(.setMood(nil))
        }
      } else if let beatAt = nextHeartBeatAtMs, nowMs >= beatAt {
        if policy.allowsParticles {
          effects.append(.emitHearts)
          nextHeartBeatAtMs = nowMs + Self.heartBeatIntervalMs
        } else {
          nextHeartBeatAtMs = nil
        }
      }
    }

    if let confettiAt = pendingConfettiAtMs, nowMs >= confettiAt {
      pendingConfettiAtMs = nil
      if policy.allowsParticles {
        effects.append(.emitConfetti)
      }
    }

    if let active = activeMove, let end = active.endsAtMs, nowMs >= end {
      activeMove = nil
      effects.append(.stopMove)
    }

    if let currentMood = activeMood, let exp = currentMood.expiresAtMs, nowMs >= exp {
      activeMood = nil
      effects.append(.setMood(nil))
    }

    return effects
  }

  /// Stops all running moves, moods, pending bursts, and active petting when the view disappears,
  /// the app leaves the foreground, or Reduce Motion turns on.
  @discardableResult
  public mutating func pauseForInactivity(preserveHoldFlag: Bool = false) -> [BotAvatarReactionEffect] {
    var effects: [BotAvatarReactionEffect] = []
    pendingConfettiAtMs = nil
    nextHeartBeatAtMs = nil
    recentTapTimestampsMs.removeAll(keepingCapacity: true)
    let reachedHold = isPetting || didReachHold
    isPressing = false
    pressStartedAtMs = nil
    didReachHold = preserveHoldFlag && reachedHold
    if isPetting {
      isPetting = false
    }
    if activeMove != nil {
      activeMove = nil
      effects.append(.stopMove)
    }
    if activeMood != nil {
      activeMood = nil
      effects.append(.setMood(nil))
    }
    return effects
  }

  private mutating func startMove(
    _ move: BotFigureMove,
    set: BotAvatarSet,
    nowMs: Int
  ) -> BotAvatarReactionEffect {
    moveSequence &+= 1
    let duration: Int? = move.isRepeating ? nil : move.durationMs(for: set)
    activeMove = ActiveMove(id: moveSequence, move: move, startedAtMs: nowMs, durationMs: duration)
    return .playMove(id: moveSequence, move: move, durationMs: duration)
  }

  private mutating func setMood(_ mood: BotFigureMood, expiresAtMs: Int?) -> BotAvatarReactionEffect {
    activeMood = ActiveMood(mood: mood, expiresAtMs: expiresAtMs)
    return .setMood(mood)
  }
}

// MARK: - Keyframe Curves & Transform Sampling

/// GPU-composited transform sample for a Bot figure layer (offset as fraction of tile size,
/// squash/stretch scale anchored at feet, rotation anchored at middle).
public struct BotAvatarMotionTransform: Equatable, Sendable {
  public var offsetYFraction: Double
  public var scaleX: Double
  public var scaleY: Double
  public var rotationDegrees: Double

  public static let identity = Self(offsetYFraction: 0, scaleX: 1, scaleY: 1, rotationDegrees: 0)

  public init(
    offsetYFraction: Double = 0,
    scaleX: Double = 1,
    scaleY: Double = 1,
    rotationDegrees: Double = 0
  ) {
    self.offsetYFraction = offsetYFraction
    self.scaleX = scaleX
    self.scaleY = scaleY
    self.rotationDegrees = rotationDegrees
  }
}

/// Transform and opacity sample for floating beside-props (`!`, `z`, stars, dots).
public struct BotAvatarBesideTransform: Equatable, Sendable {
  public var offsetXFraction: Double
  public var offsetYFraction: Double
  public var scale: Double
  public var rotationDegrees: Double
  public var opacity: Double

  public static let identity = Self(
    offsetXFraction: 0, offsetYFraction: 0, scale: 1, rotationDegrees: 0, opacity: 1)

  public init(
    offsetXFraction: Double = 0,
    offsetYFraction: Double = 0,
    scale: Double = 1,
    rotationDegrees: Double = 0,
    opacity: Double = 1
  ) {
    self.offsetXFraction = offsetXFraction
    self.offsetYFraction = offsetYFraction
    self.scale = scale
    self.rotationDegrees = rotationDegrees
    self.opacity = opacity
  }
}

/// Deterministic keyframe evaluator matching desktop `monster.css` curves per avatar set.
public enum BotAvatarMotionCurve {
  private struct Keyframe {
    let t: Double
    let y: Double
    let sx: Double
    let sy: Double
    let rot: Double
  }

  /// Evaluates a one-shot or repeating move at `elapsedMs` since its start.
  public static func sample(
    move: BotFigureMove,
    set: BotAvatarSet,
    elapsedMs: Double
  ) -> BotAvatarMotionTransform {
    let p = set.motionPersonality
    let duration = Double(move.durationMs(for: set))
    guard duration > 0 else { return .identity }

    let rawT: Double
    if move.isRepeating {
      let wrapped = elapsedMs.truncatingRemainder(dividingBy: duration)
      rawT = (wrapped < 0 ? wrapped + duration : wrapped) / duration
    } else {
      if elapsedMs <= 0 { return .identity }
      if elapsedMs >= duration { return .identity }
      rawT = elapsedMs / duration
    }

    switch move {
    case .poke:
      return evaluateJump(progress: rawT, height: 6, r1: 0, r2: 0, r3: 0, personality: p)
    case .hop:
      return evaluateJump(progress: rawT, height: 3.5, r1: 0, r2: 0, r3: 0, personality: p)
    case .enterWorking:
      return evaluateJump(progress: rawT, height: 3, r1: -4, r2: 2, r3: 0, personality: p)
    case .enterNeeds:
      return evaluateJump(progress: rawT, height: 9, r1: 0, r2: 0, r3: 0, personality: p)
    case .enterDone:
      if p.flipsOnDone {
        return evaluateJump(progress: rawT, height: 13, r1: -180, r2: -360, r3: -360, personality: p)
      }
      return evaluateJump(progress: rawT, height: 13, r1: -8, r2: 4, r3: 0, personality: p)
    case .wiggle:
      return evaluateKeyframes(
        [
          Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.20, y: 0, sx: 1, sy: 1, rot: 5),
          Keyframe(t: 0.40, y: 0, sx: 1, sy: 1, rot: -4),
          Keyframe(t: 0.60, y: 0, sx: 1, sy: 1, rot: 3),
          Keyframe(t: 0.80, y: 0, sx: 1, sy: 1, rot: -2),
          Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: rawT,
        ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
    case .enterIdle:
      return evaluateKeyframes(
        [
          Keyframe(t: 0.000, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.143, y: 0, sx: 1, sy: 1, rot: 5),
          Keyframe(t: 0.286, y: 0, sx: 1, sy: 1, rot: -4.3),
          Keyframe(t: 0.429, y: 0, sx: 1, sy: 1, rot: 3.6),
          Keyframe(t: 0.571, y: 0, sx: 1, sy: 1, rot: -2.9),
          Keyframe(t: 0.714, y: 0, sx: 1, sy: 1, rot: 2.1),
          Keyframe(t: 0.857, y: 0, sx: 1, sy: 1, rot: -1.4),
          Keyframe(t: 1.000, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: rawT,
        ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
    case .stretch:
      let sq = p.squash
      return evaluateKeyframes(
        [
          Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.35, y: 0, sx: 0.95 - 0.3 * sq, sy: 1.08 + 0.5 * sq, rot: 0),
          Keyframe(t: 0.62, y: 0, sx: 0.95 - 0.3 * sq, sy: 1.08 + 0.5 * sq, rot: 0),
          Keyframe(t: 0.82, y: 0, sx: 1 + 0.5 * sq, sy: 1 - 0.5 * sq, rot: 0),
          Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: rawT,
        ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
    case .dizzy:
      let eased = cubicBezier(rawT, x1: 0.5, y1: 0.0, x2: 0.3, y2: 1.0)
      return BotAvatarMotionTransform(rotationDegrees: 360 * eased)
    case .pet:
      let sq = p.squash
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: 0, sx: 1.04 + 0.3 * sq, sy: 0.96 - 0.3 * sq, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: rawT,
        ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
    case .enterPaused:
      let sq = p.squash
      return evaluateKeyframes(
        [
          Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.45, y: 0.03, sx: 1.05 + 0.6 * sq, sy: 0.92 - 0.6 * sq, rot: 0),
          Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: rawT,
        ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
    }
  }

  /// Single-cycle duration (ms) of the body state loop for `state` and `set`, or `0` when static.
  public static func loopDurationMs(state: BotFigureState, set: BotAvatarSet) -> Double {
    switch (set, state) {
    case (.geo, .idle), (.geo, .unread): 3800
    case (.geo, .working): 680
    case (.geo, .needs): 3000
    case (.geo, .paused), (.geo, .done): 0
    case (.blob, .idle), (.blob, .unread): 3400
    case (.blob, .working): 900
    case (.blob, .needs): 3000
    case (.blob, .paused): 4800
    case (.blob, .done): 2400
    }
  }

  /// Single-cycle duration (ms) of the beside-prop loop for `state` and `set`, or `0` when static.
  public static func besideDurationMs(state: BotFigureState, set: BotAvatarSet) -> Double {
    switch state {
    case .needs: set == .geo ? 3000 : 1600
    case .paused: 2600
    case .done: 1400
    case .working where set == .blob: 1100
    default: 0
    }
  }

  /// Total duration (ms) needed to finish one cycle of body, beside-prop, and idle-blink loops
  /// in quiet list mode (`--ym-repeat: 1`).
  public static func onceCycleDurationMs(
    state: BotFigureState,
    set: BotAvatarSet,
    includeBeside: Bool = true
  ) -> Double {
    let body = loopDurationMs(state: state, set: set)
    let beside = includeBeside ? besideDurationMs(state: state, set: set) : 0
    let blink = state == .idle ? 5200.0 : 0.0
    return max(body, beside, blink)
  }

  /// Evaluates the state loop (`.ym-fig` in desktop `monster.css`) for `state` and `set`.
  /// When `repeatOnce` is `true` (quiet list mode), plays one cycle for `0 < elapsedMs < period`
  /// and returns `.identity` afterward.
  public static func sampleLoop(
    state: BotFigureState,
    set: BotAvatarSet,
    elapsedMs: Double,
    repeatOnce: Bool = false
  ) -> BotAvatarMotionTransform {
    let period = loopDurationMs(state: state, set: set)
    guard period > 0 else { return .identity }

    let progress: Double
    if repeatOnce {
      guard elapsedMs > 0, elapsedMs < period else { return .identity }
      progress = elapsedMs / period
    } else {
      let wrapped = elapsedMs.truncatingRemainder(dividingBy: period)
      progress = (wrapped < 0 ? wrapped + period : wrapped) / period
    }

    switch (set, state) {
    case (.geo, .idle), (.geo, .unread):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: 0, sx: 1.014, sy: 0.986, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    case (.geo, .working):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: -0.016, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    case (.geo, .needs):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.04, y: -0.04, sx: 0.98, sy: 1.03, rot: 0),
          Keyframe(t: 0.08, y: 0, sx: 1.03, sy: 0.97, rot: 0),
          Keyframe(t: 0.11, y: -0.02, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.14, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0, 0, 0.58, 1))
    case (.geo, .paused), (.geo, .done):
      return .identity

    case (.blob, .idle), (.blob, .unread):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: 0, sx: 1.032, sy: 0.968, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    case (.blob, .working):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: -0.013, sx: 1.018, sy: 0.982, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    case (.blob, .needs):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.05, y: -0.036, sx: 0.96, sy: 1.05, rot: 0),
          Keyframe(t: 0.10, y: 0, sx: 1.07, sy: 0.93, rot: 0),
          Keyframe(t: 0.14, y: 0, sx: 0.98, sy: 1.02, rot: 0),
          Keyframe(t: 0.18, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0, 0, 0.58, 1))
    case (.blob, .paused):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: 0, sx: 1.028, sy: 0.972, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    case (.blob, .done):
      return evaluateKeyframes(
        [
          Keyframe(t: 0.0, y: 0, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 0.5, y: -0.01, sx: 1, sy: 1, rot: 0),
          Keyframe(t: 1.0, y: 0, sx: 1, sy: 1, rot: 0),
        ],
        progress: progress,
        ease: (0.42, 0, 0.58, 1))
    }
  }

  /// Whether `state` and `set` have any continuous visual loop (body, eyes, or beside props).
  public static func hasContinuousAnimation(state: BotFigureState, set: BotAvatarSet) -> Bool {
    onceCycleDurationMs(state: state, set: set) > 0
  }

  /// Evaluates vertical eye scale (`1.0` open down to `0.08` shut) for either the periodic idle
  /// blink (`5.2s`) or the one-shot ambient double-blink (`0.6s`).
  public static func eyeBlinkScaleY(
    elapsedMs: Double,
    doubleBlink: Bool,
    repeatOnce: Bool = false
  ) -> Double {
    if doubleBlink {
      let duration = 600.0
      guard elapsedMs > 0, elapsedMs < duration else { return 1 }
      let t = elapsedMs / duration
      return interpolateScalar(
        [(0.0, 1.0), (0.2, 0.08), (0.4, 1.0), (0.6, 0.08), (0.8, 1.0), (1.0, 1.0)],
        progress: t)
    }
    let period = 5200.0
    let t: Double
    if repeatOnce {
      guard elapsedMs > 0, elapsedMs < period else { return 1 }
      t = elapsedMs / period
    } else {
      let wrapped = elapsedMs.truncatingRemainder(dividingBy: period)
      t = (wrapped < 0 ? wrapped + period : wrapped) / period
    }
    return interpolateScalar(
      [(0.0, 1.0), (0.93, 1.0), (0.96, 0.08), (1.0, 1.0)],
      progress: t)
  }

  /// Evaluates the subtle beside-prop loop (`!` pop, `z` drift, star twinkle, working dot bounce).
  public static func sampleBeside(
    state: BotFigureState,
    set: BotAvatarSet,
    elapsedMs: Double,
    repeatOnce: Bool = false
  ) -> BotAvatarBesideTransform {
    let period = besideDurationMs(state: state, set: set)
    guard period > 0 else { return .identity }

    let p: Double
    if repeatOnce {
      guard elapsedMs > 0, elapsedMs < period else { return .identity }
      p = elapsedMs / period
    } else {
      let wrapped = elapsedMs.truncatingRemainder(dividingBy: period)
      p = (wrapped < 0 ? wrapped + period : wrapped) / period
    }

    switch state {
    case .needs:
      if set == .geo {
        let s = interpolateScalar([(0, 1), (0.05, 1.18), (0.10, 0.94), (0.16, 1), (1, 1)], progress: p)
        let r = interpolateScalar([(0, 0), (0.05, -8), (0.10, 4), (0.16, 0), (1, 0)], progress: p)
        return BotAvatarBesideTransform(scale: s, rotationDegrees: r)
      }
      let pulse = 1.0 + 0.14 * sin(p * .pi)
      return BotAvatarBesideTransform(scale: pulse)
    case .paused:
      let wave = 0.5 - 0.5 * cos(p * 2 * .pi)
      return BotAvatarBesideTransform(
        offsetXFraction: 0.015 * wave,
        offsetYFraction: -0.025 * wave,
        opacity: 0.45 + 0.40 * wave)
    case .done:
      let wave = 0.5 - 0.5 * cos(p * 2 * .pi)
      return BotAvatarBesideTransform(
        scale: 0.72 + 0.32 * wave,
        rotationDegrees: 14 * wave,
        opacity: 0.55 + 0.45 * wave)
    case .working where set == .blob:
      let y = interpolateScalar([(0, 0), (0.3, -0.018), (0.6, 0), (1, 0)], progress: p)
      return BotAvatarBesideTransform(offsetYFraction: y)
    default:
      return .identity
    }
  }

  private static func evaluateJump(
    progress: Double,
    height: Double,
    r1: Double,
    r2: Double,
    r3: Double,
    personality p: BotAvatarMotionPersonality
  ) -> BotAvatarMotionTransform {
    let sq = p.squash
    let peakY = -(height * p.jumpHeightScale) / 100.0
    return evaluateKeyframes(
      [
        Keyframe(t: 0.00, y: 0, sx: 1, sy: 1, rot: 0),
        Keyframe(t: 0.14, y: 0, sx: 1 + sq, sy: 1 - sq, rot: 0),
        Keyframe(t: 0.42, y: peakY, sx: 1 - 0.45 * sq, sy: 1 + 0.55 * sq, rot: r1),
        Keyframe(t: 0.62, y: peakY * 0.3, sx: 1 - 0.2 * sq, sy: 1 + 0.2 * sq, rot: r2),
        Keyframe(t: 0.74, y: 0, sx: 1 + 0.7 * sq, sy: 1 - 0.7 * sq, rot: r3),
        Keyframe(t: 0.88, y: 0, sx: 1 - 0.15 * sq, sy: 1 + 0.15 * sq, rot: r3),
        Keyframe(t: 1.00, y: 0, sx: 1, sy: 1, rot: r3),
      ],
      progress: progress,
      ease: (p.easeX1, p.easeY1, p.easeX2, p.easeY2))
  }

  private static func evaluateKeyframes(
    _ frames: [Keyframe],
    progress: Double,
    ease: (Double, Double, Double, Double)
  ) -> BotAvatarMotionTransform {
    let t = min(max(progress, 0), 1)
    guard frames.count >= 2 else { return .identity }
    for index in 0..<(frames.count - 1) {
      let a = frames[index]
      let b = frames[index + 1]
      if t <= b.t || index == frames.count - 2 {
        let span = b.t - a.t
        let local = span > 0 ? min(max((t - a.t) / span, 0), 1) : 1
        let k = cubicBezier(local, x1: ease.0, y1: ease.1, x2: ease.2, y2: ease.3)
        return BotAvatarMotionTransform(
          offsetYFraction: a.y + (b.y - a.y) * k,
          scaleX: a.sx + (b.sx - a.sx) * k,
          scaleY: a.sy + (b.sy - a.sy) * k,
          rotationDegrees: a.rot + (b.rot - a.rot) * k)
      }
    }
    return .identity
  }

  private static func interpolateScalar(_ stops: [(Double, Double)], progress: Double) -> Double {
    let t = min(max(progress, 0), 1)
    guard stops.count >= 2 else { return stops.first?.1 ?? 0 }
    for index in 0..<(stops.count - 1) {
      let a = stops[index]
      let b = stops[index + 1]
      if t <= b.0 || index == stops.count - 2 {
        let span = b.0 - a.0
        let local = span > 0 ? min(max((t - a.0) / span, 0), 1) : 1
        return a.1 + (b.1 - a.1) * local
      }
    }
    return stops.last?.1 ?? 0
  }

  /// Solves CSS `cubic-bezier(x1, y1, x2, y2)` at normalized input `x` in `0...1`.
  public static func cubicBezier(
    _ x: Double,
    x1: Double,
    y1: Double,
    x2: Double,
    y2: Double
  ) -> Double {
    if x <= 0 { return 0 }
    if x >= 1 { return 1 }

    func sampleX(_ u: Double) -> Double {
      let inv = 1 - u
      return 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u
    }
    func slopeX(_ u: Double) -> Double {
      let inv = 1 - u
      return 3 * inv * inv * x1 + 6 * inv * u * (x2 - x1) + 3 * u * u * (1 - x2)
    }
    func sampleY(_ u: Double) -> Double {
      let inv = 1 - u
      return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u
    }

    var u = x
    for _ in 0..<6 {
      let err = sampleX(u) - x
      let d = slopeX(u)
      if abs(err) < 1e-6 || abs(d) < 1e-6 { break }
      u = min(max(u - err / d, 0), 1)
    }
    if abs(sampleX(u) - x) > 1e-4 {
      var lo = 0.0
      var hi = 1.0
      for _ in 0..<12 {
        let mid = (lo + hi) * 0.5
        if sampleX(mid) < x { lo = mid } else { hi = mid }
      }
      u = (lo + hi) * 0.5
    }
    return sampleY(u)
  }
}

// MARK: - Burst Particle Buffer

/// Particle kind emitted beside a preset Bot avatar (never clipped by the avatar squircle).
public enum BotFigureParticleKind: String, Hashable, Sendable {
  case confetti
  case heart
}

/// One confetti piece or floating heart with precomputed deterministic trajectory matching desktop
/// `motion.ts` (`particles(kind, size)`).
public struct BotFigureParticle: Identifiable, Hashable, Sendable {
  public let id: UInt64
  public let kind: BotFigureParticleKind
  public let startedAt: TimeInterval
  public let duration: TimeInterval
  /// Starting origin as fraction of avatar `size` (`0...1`).
  public let originX: Double
  public let originY: Double
  /// Displacement in points over `duration`.
  public let dx: Double
  public let dy: Double
  public let width: Double
  public let height: Double
  public let isRound: Bool
  public let spinDegrees: Double
  public let fromScale: Double
  public let toScale: Double
  public let palette: BotAvatarPalette

  public var endsAt: TimeInterval { startedAt + duration }
}

/// Bounded particle buffer that prunes expired entries on every emission and tracks the earliest
/// upcoming expiry so sustained petting never accumulates dead particles until release.
public struct BotFigureParticleBuffer: Equatable, Sendable {
  public private(set) var particles: [BotFigureParticle] = []
  private var nextId: UInt64 = 0

  private static let confettiPalettes: [BotAvatarPalette] = [.fox, .amber, .cyan, .rose, .indigo, .sage]

  public init() {}

  /// Earliest expiry timestamp across live particles, or `nil` when empty.
  public var nextExpiry: TimeInterval? {
    particles.map(\.endsAt).min()
  }

  /// Removes every particle whose lifetime has elapsed at `now`.
  @discardableResult
  public mutating func prune(at now: TimeInterval) -> Int {
    let before = particles.count
    particles.removeAll { now >= $0.endsAt }
    return before - particles.count
  }

  /// Prunes expired particles first, then appends one heart beat (3) or confetti burst (16).
  public mutating func emit(_ kind: BotFigureParticleKind, size: Double, now: TimeInterval) {
    prune(at: now)
    let u = size / 100.0
    switch kind {
    case .heart:
      for i in 0..<3 {
        nextId &+= 1
        particles.append(
          BotFigureParticle(
            id: nextId,
            kind: .heart,
            startedAt: now,
            duration: (1300.0 + Double(i) * 150.0) / 1000.0,
            originX: 0.50 + Double(i - 1) * 0.16 + Double.random(in: -0.03...0.03),
            originY: 0.34,
            dx: Double.random(in: -9.0...9.0) * u,
            dy: -48.0 * u,
            width: 16.0 * u,
            height: 15.0 * u,
            isRound: false,
            spinDegrees: 0,
            fromScale: 0.4,
            toScale: 1.1,
            palette: .rose))
      }
    case .confetti:
      for i in 0..<16 {
        nextId &+= 1
        let angle = -Double.pi / 2 + Double.random(in: -1.3...1.3)
        let distance = Double.random(in: 34.0...64.0)
        let round = i.isMultiple(of: 3)
        particles.append(
          BotFigureParticle(
            id: nextId,
            kind: .confetti,
            startedAt: now,
            duration: Double.random(in: 1.1...1.5),
            originX: 0.50,
            originY: 0.42,
            dx: cos(angle) * distance * u,
            dy: (sin(angle) * distance + 26.0) * u,
            width: (round ? 5.2 : 4.0) * u,
            height: (round ? 5.2 : 8.0) * u,
            isRound: round,
            spinDegrees: Double.random(in: -360.0...360.0),
            fromScale: 0.6,
            toScale: 1.0,
            palette: Self.confettiPalettes[i % Self.confettiPalettes.count]))
      }
    }
  }

  public mutating func clear() {
    particles.removeAll()
  }
}
