import Foundation

/// What a Bot figure shows the Bot doing, matching desktop's `FigureState`.
public enum BotFigurePose: String, Equatable, Hashable, Sendable {
  case idle
  case working
  case needs
  case paused
  case done
  case unread

  /// Resolves the resting pose for a Bot's status, unread state, and post-work flourish.
  /// Only finishing work (`running -> idle`) enters `.done`; unread results keep `.unread`.
  public static func resolve(status: BotStatus?, unread: Bool, doneFlourish: Bool) -> BotFigurePose {
    if doneFlourish { return .done }
    switch status {
    case .running: return .working
    case .needsYou: return .needs
    case .paused: return .paused
    case .idle, nil: return unread ? .unread : .idle
    }
  }
}

/// A short reaction expression played over the figure's base pose.
public enum BotFigureMood: String, Equatable, Hashable, Sendable {
  case surprised
  case dizzy
  case happy
}

/// One-shot or held figure motion matching desktop's `Move` and idle behaviors.
public enum BotFigureMove: String, Equatable, Hashable, Sendable {
  case poke
  case dizzy
  case pet
  case hop
  case wiggle
  case stretch
  case glance
  case enterIdle
  case enterWorking
  case enterNeeds
  case enterPaused
  case enterDone
}

/// Particle bursts emitted beside the avatar tile.
public enum BotFigureParticleKind: String, Equatable, Hashable, Sendable {
  case heart
  case confetti
}

/// Per-set squash, jump height, and settle-duration factors matching desktop `monster.css`.
public struct BotFigurePhysics: Equatable, Hashable, Sendable {
  public let durationScale: Double
  public let squash: Double
  public let jumpScale: Double

  public init(durationScale: Double, squash: Double, jumpScale: Double) {
    self.durationScale = durationScale
    self.squash = squash
    self.jumpScale = jumpScale
  }

  /// Geometric monsters are springy; plush blobs squash more, jump less, and settle slower.
  public static func forSet(_ set: BotAvatarSet) -> BotFigurePhysics {
    switch set {
    case .geo:
      return BotFigurePhysics(durationScale: 1.0, squash: 0.10, jumpScale: 1.0)
    case .blob:
      return BotFigurePhysics(durationScale: 1.35, squash: 0.17, jumpScale: 0.85)
    }
  }

  /// Move duration in milliseconds, scaled by the avatar set's duration factor.
  public static func durationMs(for move: BotFigureMove, set: BotAvatarSet) -> Int {
    let base: Double
    switch move {
    case .poke: base = 560
    case .hop: base = 520
    case .wiggle: base = 620
    case .stretch: base = 1100
    case .glance: base = 900
    case .dizzy: base = 720
    case .pet: base = 720
    case .enterIdle: base = 640
    case .enterWorking: base = 620
    case .enterNeeds: base = 700
    case .enterPaused: base = 820
    case .enterDone: base = 980
    }
    return Int((base * forSet(set).durationScale).rounded())
  }
}

/// Size, quiet-surface, scene-activity, and Reduce Motion gates matching desktop `motion.ts` and `press.ts`.
public struct BotFigureMotionPolicy: Equatable, Hashable, Sendable {
  /// Minimum avatar size (pt) for base state loops and transition moves.
  public static let minMotionSize: Double = 20
  /// Minimum avatar size (pt) for heart and confetti bursts.
  public static let minBurstSize: Double = 32
  /// Minimum avatar size (pt) for idle micro-actions.
  public static let minIdleFidgetSize: Double = 38
  /// Minimum avatar size (pt) for interactive tap/long-press reactions.
  public static let minInteractiveSize: Double = 38

  /// Window (ms) in which `rapidTapThreshold` taps trigger the dizzy reaction.
  public static let rapidTapWindowMs: Int = 900
  /// Number of taps within `rapidTapWindowMs` required to trigger dizzy.
  public static let rapidTapThreshold: Int = 3
  /// Duration (ms) of the surprised expression after a poke.
  public static let pokeMoodDurationMs: Int = 520
  /// Duration (ms) of the dizzy expression after rapid taps.
  public static let dizzyMoodDurationMs: Int = 1500
  /// Hold duration (ms) before a press begins petting (`HOLD_MS` in desktop `press.ts`).
  public static let holdToPetMs: Int = 480
  /// Minimum interval (ms) between heart bursts while petting (`BEAT_MS` in desktop `press.ts`).
  public static let heartBeatIntervalMs: Int = 1100
  /// Window (ms) after releasing a completed long press in which a trailing tap is swallowed.
  public static let trailingTapSwallowWindowMs: Int = 150
  /// Lifetime (ms) before burst particles are removed.
  public static let particleLifetimeMs: Int = 1800
  /// Duration (ms) of the post-work `.done` flourish before resting.
  public static let doneFlourishMs: Int = 1800
  /// Delay (ms) before throwing confetti when entering `.done`.
  public static let doneConfettiDelayMs: Int = 160
  /// Minimum interval (ms) between spontaneous idle fidgets.
  public static let idleFidgetMinIntervalMs: Int = 2600
  /// Maximum interval (ms) between spontaneous idle fidgets.
  public static let idleFidgetMaxIntervalMs: Int = 7200
  /// Number of hearts emitted per petting beat.
  public static let heartBatchCount: Int = 3
  /// Number of confetti pieces emitted when work finishes.
  public static let confettiBatchCount: Int = 16

  public var size: Double
  public var quiet: Bool
  public var interactive: Bool
  public var reduceMotion: Bool
  public var sceneActive: Bool

  public init(
    size: Double,
    quiet: Bool = false,
    interactive: Bool = false,
    reduceMotion: Bool = false,
    sceneActive: Bool = true
  ) {
    self.size = size
    self.quiet = quiet
    self.interactive = interactive
    self.reduceMotion = reduceMotion
    self.sceneActive = sceneActive
  }

  /// Whether any displacement motion (state loops or transitions) may play.
  public var allowsMotion: Bool {
    size >= Self.minMotionSize && !quiet && !reduceMotion && sceneActive
  }

  /// Whether heart or confetti bursts may be emitted.
  public var allowsBursts: Bool {
    allowsMotion && size >= Self.minBurstSize
  }

  /// Whether spontaneous idle micro-actions may run.
  public var allowsIdleFidgets: Bool {
    allowsMotion && size >= Self.minIdleFidgetSize
  }

  /// Whether interactive tap and long-press reactions are enabled.
  public var allowsReactions: Bool {
    interactive && allowsMotion && size >= Self.minInteractiveSize
  }

  /// Whether VoiceOver should expose the custom "Poke" action on this avatar.
  public var allowsVoiceOverPoke: Bool {
    allowsReactions
  }
}

/// Output produced by one event in `BotFigureReactionMachine`.
public struct BotFigureMotionEffect: Equatable, Hashable, Sendable {
  public static let none = BotFigureMotionEffect()

  public let move: BotFigureMove?
  public let mood: BotFigureMood?
  public let burst: BotFigureParticleKind?
  public let burstDelayMs: Int
  public let swallowedTap: Bool

  public init(
    move: BotFigureMove? = nil,
    mood: BotFigureMood? = nil,
    burst: BotFigureParticleKind? = nil,
    burstDelayMs: Int = 0,
    swallowedTap: Bool = false
  ) {
    self.move = move
    self.mood = mood
    self.burst = burst
    self.burstDelayMs = burstDelayMs
    self.swallowedTap = swallowedTap
  }
}

/// Deterministic state machine for Bot figure transitions, idle fidgets, pokes, rapid-tap dizzy
/// reactions, and throttled long-press petting. Uses explicit millisecond timestamps so tests can
/// exercise every timing and throttling rule without wall-clock sleeps.
public struct BotFigureReactionMachine: Equatable, Sendable {
  public private(set) var policy: BotFigureMotionPolicy
  public private(set) var pose: BotFigurePose
  public private(set) var activeMove: BotFigureMove?
  public private(set) var activeMoveEndsAtMs: Int?
  public private(set) var activeMood: BotFigureMood?
  public private(set) var activeMoodEndsAtMs: Int?
  public private(set) var tapTimestampsMs: [Int] = []
  public private(set) var isPressing: Bool = false
  public private(set) var pressHeldPastThreshold: Bool = false
  public private(set) var isPetting: Bool = false
  public private(set) var pressStartedAtMs: Int?
  public private(set) var lastHeartBeatAtMs: Int?
  public private(set) var lastIdleFidgetAtMs: Int?
  public private(set) var swallowTapUntilMs: Int?
  public private(set) var reactionGeneration: Int = 0

  public init(policy: BotFigureMotionPolicy, pose: BotFigurePose = .idle) {
    self.policy = policy
    self.pose = pose
  }

  /// Idle micro-actions allowed for a given pose; `.needs` and `.paused` stay still.
  public static func idleBehaviors(for pose: BotFigurePose) -> [BotFigureMove] {
    switch pose {
    case .idle:
      return [.glance, .glance, .wiggle, .stretch, .hop]
    case .working:
      return [.glance, .stretch]
    case .done, .unread:
      return [.hop, .glance]
    case .needs, .paused:
      return []
    }
  }

  /// Entrance transition move played when switching into `pose`.
  public static func enterMove(for pose: BotFigurePose) -> BotFigureMove? {
    switch pose {
    case .idle: return .enterIdle
    case .working: return .enterWorking
    case .needs: return .enterNeeds
    case .paused: return .enterPaused
    case .done: return .enterDone
    case .unread: return nil
    }
  }

  /// Clears any finished one-shot move or mood at `nowMs`. Active petting stays until ended.
  public mutating func expire(at nowMs: Int) {
    if let endsAt = activeMoveEndsAtMs, nowMs >= endsAt {
      activeMove = nil
      activeMoveEndsAtMs = nil
    }
    if let moodEndsAt = activeMoodEndsAtMs, nowMs >= moodEndsAt {
      activeMood = nil
      activeMoodEndsAtMs = nil
    }
  }

  /// Applies updated policy (size, quiet, interactive, Reduce Motion, or scene activity).
  /// Disabling motion or going inactive stops active reactions, petting, and heart beats cleanly.
  public mutating func updatePolicy(_ next: BotFigureMotionPolicy) {
    policy = next
    if !next.allowsMotion {
      cancelPress()
      activeMove = nil
      activeMoveEndsAtMs = nil
      activeMood = nil
      activeMoodEndsAtMs = nil
      tapTimestampsMs.removeAll()
      swallowTapUntilMs = nil
    } else if !next.allowsReactions {
      cancelPress()
      tapTimestampsMs.removeAll()
      swallowTapUntilMs = nil
    }
  }

  /// Updates the Bot's pose. Under Reduce Motion, the pose still updates with no move or burst.
  @discardableResult
  public mutating func transition(
    to nextPose: BotFigurePose,
    set: BotAvatarSet,
    at nowMs: Int
  ) -> BotFigureMotionEffect {
    expire(at: nowMs)
    guard nextPose != pose else { return .none }
    pose = nextPose
    // A change of state ends any active reaction expression, matching desktop `motion.ts`.
    if !isPetting {
      activeMood = nil
      activeMoodEndsAtMs = nil
    }
    guard policy.allowsMotion else {
      activeMove = nil
      activeMoveEndsAtMs = nil
      activeMood = nil
      activeMoodEndsAtMs = nil
      return .none
    }
    let move = Self.enterMove(for: nextPose)
    if let move {
      startOneShotMove(move, set: set, at: nowMs)
    }
    if nextPose == .done && policy.allowsBursts {
      return BotFigureMotionEffect(
        move: move,
        mood: nil,
        burst: .confetti,
        burstDelayMs: BotFigureMotionPolicy.doneConfettiDelayMs
      )
    }
    return BotFigureMotionEffect(move: move)
  }

  /// Handles a tap or VoiceOver Poke action: single tap pokes, three taps within 900 ms make the
  /// figure dizzy and reset the tap counter.
  @discardableResult
  public mutating func tap(set: BotAvatarSet, at nowMs: Int) -> BotFigureMotionEffect {
    expire(at: nowMs)
    if let swallowUntil = swallowTapUntilMs {
      swallowTapUntilMs = nil
      if nowMs <= swallowUntil {
        return BotFigureMotionEffect(swallowedTap: true)
      }
    }
    guard policy.allowsReactions else { return .none }

    tapTimestampsMs = tapTimestampsMs.filter { ts in
      ts <= nowMs && (nowMs - ts) <= BotFigureMotionPolicy.rapidTapWindowMs
    }
    tapTimestampsMs.append(nowMs)

    if tapTimestampsMs.count >= BotFigureMotionPolicy.rapidTapThreshold {
      tapTimestampsMs.removeAll()
      activeMood = .dizzy
      activeMoodEndsAtMs = nowMs + BotFigureMotionPolicy.dizzyMoodDurationMs
      startOneShotMove(.dizzy, set: set, at: nowMs)
      return BotFigureMotionEffect(move: .dizzy, mood: .dizzy)
    }

    activeMood = .surprised
    activeMoodEndsAtMs = nowMs + BotFigureMotionPolicy.pokeMoodDurationMs
    startOneShotMove(.poke, set: set, at: nowMs)
    return BotFigureMotionEffect(move: .poke, mood: .surprised)
  }

  /// Begins tracking a press. Only one press is active at a time so a second finger cannot start
  /// a duplicate heart beat.
  @discardableResult
  public mutating func beginPress(at nowMs: Int) -> Bool {
    guard policy.allowsReactions, !isPressing else { return false }
    isPressing = true
    pressHeldPastThreshold = false
    pressStartedAtMs = nowMs
    swallowTapUntilMs = nil
    return true
  }

  /// Evaluates an in-flight press at `nowMs`: starts petting at `holdToPetMs` (480 ms) and emits
  /// throttled heart bursts every `heartBeatIntervalMs` (1100 ms) while held.
  @discardableResult
  public mutating func advancePress(at nowMs: Int) -> BotFigureMotionEffect {
    guard isPressing, let startedAt = pressStartedAtMs else { return .none }
    guard policy.allowsReactions else {
      cancelPress()
      return .none
    }

    if !isPetting {
      guard nowMs - startedAt >= BotFigureMotionPolicy.holdToPetMs else { return .none }
      pressHeldPastThreshold = true
      isPetting = true
      activeMood = .happy
      activeMoodEndsAtMs = nil
      activeMove = .pet
      activeMoveEndsAtMs = nil
      reactionGeneration += 1
      if policy.allowsBursts {
        lastHeartBeatAtMs = nowMs
        return BotFigureMotionEffect(move: .pet, mood: .happy, burst: .heart)
      }
      return BotFigureMotionEffect(move: .pet, mood: .happy, burst: nil)
    }

    guard policy.allowsBursts else { return .none }
    if let lastBeat = lastHeartBeatAtMs, nowMs - lastBeat < BotFigureMotionPolicy.heartBeatIntervalMs {
      return .none
    }
    lastHeartBeatAtMs = nowMs
    return BotFigureMotionEffect(burst: .heart)
  }

  /// Ends the active press. Returns `true` if the press reached the long-press threshold (even if
  /// petting was cancelled early by going inactive) and swallows any trailing tap within
  /// `trailingTapSwallowWindowMs` without eating a later intentional tap.
  @discardableResult
  public mutating func endPress(at nowMs: Int, swallowTrailingTap: Bool = true) -> Bool {
    let wasLongPress = pressHeldPastThreshold
    cancelPress()
    pressHeldPastThreshold = false
    if wasLongPress && swallowTrailingTap {
      swallowTapUntilMs = nowMs + BotFigureMotionPolicy.trailingTapSwallowWindowMs
    }
    return wasLongPress
  }

  /// Cancels an active press and stops petting immediately (e.g., finger left bounds or scene
  /// went inactive). Preserves `pressHeldPastThreshold` until `endPress()` runs.
  public mutating func cancelPress() {
    isPressing = false
    pressStartedAtMs = nil
    lastHeartBeatAtMs = nil
    guard isPetting else { return }
    isPetting = false
    if activeMove == .pet {
      activeMove = nil
      activeMoveEndsAtMs = nil
    }
    if activeMood == .happy {
      activeMood = nil
      activeMoodEndsAtMs = nil
    }
  }

  /// Attempts a spontaneous idle micro-action at `nowMs`. Respects size >= 38, Reduce Motion,
  /// busy state (active reaction/mood/petting), per-pose behavior pools, and the 2600 ms throttle.
  @discardableResult
  public mutating func triggerIdleFidget(
    set: BotAvatarSet,
    at nowMs: Int,
    pick: (Int) -> Int = { _ in 0 }
  ) -> BotFigureMotionEffect {
    expire(at: nowMs)
    guard policy.allowsIdleFidgets else { return .none }
    guard !isPetting, activeMove == nil, activeMood == nil else { return .none }
    if let last = lastIdleFidgetAtMs,
      nowMs - last < BotFigureMotionPolicy.idleFidgetMinIntervalMs
    {
      return .none
    }
    let pool = Self.idleBehaviors(for: pose)
    guard !pool.isEmpty else { return .none }
    let index = abs(pick(pool.count)) % pool.count
    let move = pool[index]
    lastIdleFidgetAtMs = nowMs
    startOneShotMove(move, set: set, at: nowMs)
    return BotFigureMotionEffect(move: move)
  }

  private mutating func startOneShotMove(_ move: BotFigureMove, set: BotAvatarSet, at nowMs: Int) {
    activeMove = move
    activeMoveEndsAtMs = nowMs + BotFigurePhysics.durationMs(for: move, set: set)
    reactionGeneration += 1
  }
}
