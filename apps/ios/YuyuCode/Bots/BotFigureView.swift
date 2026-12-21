import SwiftUI
import UIKit
import YuyuKit

extension BotAvatarPreset {
  /// The character's name in a set: each set fills the twelve presets with its own cast.
  func displayLabel(in set: BotAvatarSet) -> String {
    ShownLanguage.resources(of: .main)
      .localizedString(forKey: labelKey(in: set), value: nil, table: "Yuyu")
  }
}

extension BotAvatarPalette {
  /// The palette's localized name, matching the desktop catalog.
  var displayLabel: String {
    ShownLanguage.resources(of: .main)
      .localizedString(forKey: labelKey, value: nil, table: "Yuyu")
  }
}

/// A preset Bot's figure in its set as the desktop draws it: base loops per state, entrance
/// transitions when status changes, occasional idle micro-actions at >= 38 pt, and—when opted in
/// on large hero surfaces—tap poke, rapid 3-tap dizzy spin, and long-press petting with hearts.
/// Under Reduce Motion every displacement animation and idle fidget stops while state poses stay
/// accurate.
struct BotFigureView: View {
  let preset: BotAvatarPreset
  let palette: BotAvatarPalette
  var set: BotAvatarSet = .geo
  var outfit: BotAvatarOutfit = .none
  let size: CGFloat
  var status: BotStatus?
  var unread = false
  var quiet = false
  var interactive = false
  /// Incrementing counter from `BotAvatarView`'s VoiceOver "Poke" action.
  var voiceOverPokeToken: Int = 0
  /// Emits heart or confetti bursts to render outside the clipped avatar squircle.
  var onBurst: ((BotFigureParticleKind) -> Void)? = nil

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.scenePhase) private var scenePhase

  @State private var done = false
  @State private var machine: BotFigureReactionMachine
  @State private var confettiTask: Task<Void, Never>?

  // Base loop transform layer (breathe, bob, attentive hop, soft sleep).
  @State private var loopOffsetY: CGFloat = 0
  @State private var loopScaleX: CGFloat = 1
  @State private var loopScaleY: CGFloat = 1

  // One-shot reaction / transition / idle-fidget layer (replaces any running move).
  @State private var rxOffsetX: CGFloat = 0
  @State private var rxOffsetY: CGFloat = 0
  @State private var rxScaleX: CGFloat = 1
  @State private var rxScaleY: CGFloat = 1
  @State private var rxRotation: Double = 0

  init(
    preset: BotAvatarPreset,
    palette: BotAvatarPalette,
    set: BotAvatarSet = .geo,
    outfit: BotAvatarOutfit = .none,
    size: CGFloat,
    status: BotStatus? = nil,
    unread: Bool = false,
    quiet: Bool = false,
    interactive: Bool = false,
    voiceOverPokeToken: Int = 0,
    onBurst: ((BotFigureParticleKind) -> Void)? = nil
  ) {
    self.preset = preset
    self.palette = palette
    self.set = set
    self.outfit = outfit
    self.size = size
    self.status = status
    self.unread = unread
    self.quiet = quiet
    self.interactive = interactive
    self.voiceOverPokeToken = voiceOverPokeToken
    self.onBurst = onBurst
    let initialPose = BotFigurePose.resolve(status: status, unread: unread, doneFlourish: false)
    let initialPolicy = BotFigureMotionPolicy(
      size: Double(size),
      quiet: quiet,
      interactive: interactive,
      reduceMotion: false,
      sceneActive: true
    )
    _machine = State(initialValue: BotFigureReactionMachine(policy: initialPolicy, pose: initialPose))
  }

  private var resolvedPose: BotFigurePose {
    BotFigurePose.resolve(status: status, unread: unread, doneFlourish: done)
  }

  private var policy: BotFigureMotionPolicy {
    BotFigureMotionPolicy(
      size: Double(size),
      quiet: quiet,
      interactive: interactive,
      reduceMotion: reduceMotion,
      sceneActive: scenePhase == .active
    )
  }

  private var renderedFigure: (figure: BotFigures.Figure?, showBeside: Bool) {
    let lookupState: BotFigures.State
    let showBeside: Bool
    switch machine.activeMood {
    case .surprised:
      lookupState = .needs
      showBeside = false
    case .happy:
      lookupState = .unread
      showBeside = false
    case .dizzy:
      lookupState = .idle
      showBeside = false
    case nil:
      lookupState = BotFigures.State(rawValue: resolvedPose.rawValue) ?? .idle
      showBeside = true
    }
    let figure = BotFigures.figure(
      set: set, preset: preset, state: lookupState, outfit: outfit, size: size
    )
    return (figure, showBeside)
  }

  private var baseLoopKey: String {
    "\(policy.allowsMotion)-\(set.rawValue)-\(resolvedPose.rawValue)"
  }

  private var idleTaskKey: String {
    "\(policy.allowsIdleFidgets)-\(set.rawValue)-\(resolvedPose.rawValue)"
  }

  private var moodExpiryKey: String {
    "\(machine.activeMood?.rawValue ?? "none")-\(machine.activeMoodEndsAtMs ?? -1)"
  }

  var body: some View {
    let rendered = renderedFigure
    let dark = colorScheme == .dark
    let footAnchor = UnitPoint(x: 0.5, y: 0.92)
    let centerAnchor = UnitPoint(x: 0.5, y: 0.52)

    ZStack {
      if let figure = rendered.figure {
        BotFigureCanvas(figure: figure, part: .body, palette: palette, preset: preset, dark: dark)
          .equatable()
          .opacity(figure.fade ?? 1)
          .scaleEffect(x: loopScaleX, y: loopScaleY, anchor: footAnchor)
          .offset(y: loopOffsetY * size)
          .scaleEffect(x: rxScaleX, y: rxScaleY, anchor: footAnchor)
          .rotationEffect(.degrees(rxRotation), anchor: centerAnchor)
          .offset(x: rxOffsetX * size, y: rxOffsetY * size)
        if rendered.showBeside && !figure.beside.isEmpty {
          BotFigureCanvas(figure: figure, part: .beside, palette: palette, preset: preset, dark: dark)
            .equatable()
        }
        if machine.activeMood == .dizzy && policy.allowsMotion {
          BotFigureDizzyHalo(size: size)
        }
      }
    }
    .frame(width: size, height: size)
    .modifier(
      BotFigureInteractionModifier(
        enabled: policy.allowsReactions,
        size: size,
        onTap: { handleTap() },
        onPettingChanged: { active in handlePettingChanged(active) }
      )
    )
    .onAppear {
      machine.updatePolicy(policy)
      if machine.pose != resolvedPose {
        _ = machine.transition(to: resolvedPose, set: set, at: Self.nowMs())
      }
    }
    .onChange(of: policy) { _, next in
      machine.updatePolicy(next)
      if !next.allowsMotion {
        confettiTask?.cancel()
        confettiTask = nil
        resetLoopTransforms()
        resetReactionTransforms()
      }
    }
    .onChange(of: status) { (old: BotStatus?, new: BotStatus?) in
      done = old == .running && new == .idle
    }
    .onChange(of: resolvedPose) { _, nextPose in
      machine.updatePolicy(policy)
      let effect = machine.transition(to: nextPose, set: set, at: Self.nowMs())
      handleBurstEffect(effect)
    }
    .onChange(of: voiceOverPokeToken) { oldValue, newValue in
      guard newValue != oldValue else { return }
      handleTap()
    }
    .onDisappear {
      confettiTask?.cancel()
      confettiTask = nil
      machine.cancelPress()
    }
    .task(id: done) { await endFlourish() }
    .task(id: baseLoopKey) { await runBaseLoop() }
    .task(id: idleTaskKey) { await runIdleFidgetLoop() }
    .task(id: moodExpiryKey) { await runMoodExpiry() }
    .task(id: machine.reactionGeneration) { await runActiveMove() }
    .task(id: machine.isPetting) { await runPetHeartLoop() }
  }

  private static func nowMs() -> Int {
    Int((ProcessInfo.processInfo.systemUptime * 1000).rounded())
  }

  private func handleTap() {
    machine.updatePolicy(policy)
    let effect = machine.tap(set: set, at: Self.nowMs())
    if effect.move == .poke {
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
    } else if effect.move == .dizzy {
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    }
  }

  private func handlePettingChanged(_ active: Bool) {
    let now = Self.nowMs()
    machine.updatePolicy(policy)
    if active {
      let pressStart = now - BotFigureMotionPolicy.holdToPetMs
      if machine.beginPress(at: pressStart) {
        let effect = machine.advancePress(at: now)
        if effect.move == .pet {
          UIImpactFeedbackGenerator(style: .soft).impactOccurred()
        }
        handleBurstEffect(effect)
      }
    } else if machine.isPressing || machine.isPetting {
      _ = machine.endPress(at: now)
      resetReactionTransforms()
    }
  }

  private func handleBurstEffect(_ effect: BotFigureMotionEffect) {
    guard let burst = effect.burst else { return }
    if effect.burstDelayMs <= 0 {
      onBurst?(burst)
      return
    }
    confettiTask?.cancel()
    let delay = effect.burstDelayMs
    confettiTask = Task {
      try? await Task.sleep(for: .milliseconds(delay))
      guard !Task.isCancelled, policy.allowsBursts else { return }
      onBurst?(burst)
    }
  }

  private func endFlourish() async {
    guard done else { return }
    try? await Task.sleep(for: .milliseconds(BotFigureMotionPolicy.doneFlourishMs))
    if !Task.isCancelled { done = false }
  }

  private func runMoodExpiry() async {
    guard let endsAt = machine.activeMoodEndsAtMs else { return }
    let remaining = max(0, endsAt - Self.nowMs())
    if remaining > 0 {
      try? await Task.sleep(for: .milliseconds(remaining))
    }
    if !Task.isCancelled {
      machine.expire(at: Self.nowMs())
    }
  }

  private func runPetHeartLoop() async {
    guard machine.isPetting else { return }
    while !Task.isCancelled && machine.isPetting {
      try? await Task.sleep(for: .milliseconds(BotFigureMotionPolicy.heartBeatIntervalMs))
      guard !Task.isCancelled, machine.isPetting else { break }
      machine.updatePolicy(policy)
      let effect = machine.advancePress(at: Self.nowMs())
      if let burst = effect.burst {
        UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.65)
        onBurst?(burst)
      }
    }
  }

  private func runIdleFidgetLoop() async {
    guard policy.allowsIdleFidgets else { return }
    let minDelay = BotFigureMotionPolicy.idleFidgetMinIntervalMs
    let maxDelay = BotFigureMotionPolicy.idleFidgetMaxIntervalMs
    while !Task.isCancelled && policy.allowsIdleFidgets {
      let delay = Int.random(in: minDelay...maxDelay)
      try? await Task.sleep(for: .milliseconds(delay))
      guard !Task.isCancelled else { break }
      machine.updatePolicy(policy)
      _ = machine.triggerIdleFidget(set: set, at: Self.nowMs()) { count in
        Int.random(in: 0..<count)
      }
    }
  }

  private func resetLoopTransforms() {
    loopOffsetY = 0
    loopScaleX = 1
    loopScaleY = 1
  }

  private func resetReactionTransforms() {
    rxOffsetX = 0
    rxOffsetY = 0
    rxScaleX = 1
    rxScaleY = 1
    rxRotation = 0
  }

  /// Gentle resting loops matching desktop `monster.css` (`ym-breathe`, `ym-bob`, `ym-ask`, `ym-sleep`, `ym-float`).
  private func runBaseLoop() async {
    resetLoopTransforms()
    guard policy.allowsMotion else { return }
    do {
      switch (set, resolvedPose) {
      case (.geo, .idle), (.geo, .unread):
        try await Task.sleep(for: .milliseconds(Int.random(in: 0...900)))
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 1.9)) {
            loopScaleX = 1.014
            loopScaleY = 0.986
          }
          try await Task.sleep(for: .milliseconds(1900))
          withAnimation(.easeInOut(duration: 1.9)) {
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(1900))
        }
      case (.blob, .idle), (.blob, .unread):
        try await Task.sleep(for: .milliseconds(Int.random(in: 0...900)))
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 1.7)) {
            loopScaleX = 1.032
            loopScaleY = 0.968
          }
          try await Task.sleep(for: .milliseconds(1700))
          withAnimation(.easeInOut(duration: 1.7)) {
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(1700))
        }
      case (.geo, .working):
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 0.34)) { loopOffsetY = -0.016 }
          try await Task.sleep(for: .milliseconds(340))
          withAnimation(.easeInOut(duration: 0.34)) { loopOffsetY = 0 }
          try await Task.sleep(for: .milliseconds(340))
        }
      case (.blob, .working):
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 0.45)) {
            loopOffsetY = -0.013
            loopScaleX = 1.018
            loopScaleY = 0.982
          }
          try await Task.sleep(for: .milliseconds(450))
          withAnimation(.easeInOut(duration: 0.45)) {
            loopOffsetY = 0
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(450))
        }
      case (.geo, .needs):
        while !Task.isCancelled {
          withAnimation(.easeOut(duration: 0.12)) {
            loopOffsetY = -0.04
            loopScaleX = 0.98
            loopScaleY = 1.03
          }
          try await Task.sleep(for: .milliseconds(120))
          withAnimation(.easeInOut(duration: 0.12)) {
            loopOffsetY = 0
            loopScaleX = 1.03
            loopScaleY = 0.97
          }
          try await Task.sleep(for: .milliseconds(120))
          withAnimation(.easeOut(duration: 0.09)) {
            loopOffsetY = -0.02
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(90))
          withAnimation(.easeIn(duration: 0.09)) { loopOffsetY = 0 }
          try await Task.sleep(for: .milliseconds(2580))
        }
      case (.blob, .needs):
        while !Task.isCancelled {
          withAnimation(.easeOut(duration: 0.15)) {
            loopOffsetY = -0.036
            loopScaleX = 0.96
            loopScaleY = 1.05
          }
          try await Task.sleep(for: .milliseconds(150))
          withAnimation(.easeInOut(duration: 0.15)) {
            loopOffsetY = 0
            loopScaleX = 1.07
            loopScaleY = 0.93
          }
          try await Task.sleep(for: .milliseconds(150))
          withAnimation(.easeOut(duration: 0.12)) {
            loopScaleX = 0.98
            loopScaleY = 1.02
          }
          try await Task.sleep(for: .milliseconds(120))
          withAnimation(.easeIn(duration: 0.12)) {
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(2460))
        }
      case (.blob, .paused):
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 2.4)) {
            loopScaleX = 1.028
            loopScaleY = 0.972
          }
          try await Task.sleep(for: .milliseconds(2400))
          withAnimation(.easeInOut(duration: 2.4)) {
            loopScaleX = 1
            loopScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(2400))
        }
      case (.blob, .done):
        while !Task.isCancelled {
          withAnimation(.easeInOut(duration: 1.2)) { loopOffsetY = -0.01 }
          try await Task.sleep(for: .milliseconds(1200))
          withAnimation(.easeInOut(duration: 1.2)) { loopOffsetY = 0 }
          try await Task.sleep(for: .milliseconds(1200))
        }
      case (.geo, .paused), (.geo, .done):
        break
      }
    } catch {}
  }

  /// Plays the active one-shot reaction, idle fidget, state transition, or continuous pet throb.
  private func runActiveMove() async {
    resetReactionTransforms()
    guard policy.allowsMotion, let move = machine.activeMove else { return }
    let physics = BotFigurePhysics.forSet(set)
    let dur = Double(BotFigurePhysics.durationMs(for: move, set: set)) / 1000.0
    let sq = CGFloat(physics.squash)
    let up = CGFloat(physics.jumpScale)

    do {
      switch move {
      case .poke:
        try await playJump(height: 0.06 * up, r1: 0, r2: 0, r3: 0, squash: sq, duration: dur)
      case .hop:
        try await playJump(height: 0.035 * up, r1: 0, r2: 0, r3: 0, squash: sq, duration: dur)
      case .enterWorking:
        try await playJump(height: 0.03 * up, r1: -4, r2: 2, r3: 0, squash: sq, duration: dur)
      case .enterNeeds:
        try await playJump(height: 0.09 * up, r1: 0, r2: 0, r3: 0, squash: sq, duration: dur)
      case .enterDone:
        if set == .blob {
          try await playJump(height: 0.13 * up, r1: -180, r2: -360, r3: -360, squash: sq, duration: dur)
          rxRotation = 0
        } else {
          try await playJump(height: 0.13 * up, r1: -8, r2: 4, r3: 0, squash: sq, duration: dur)
        }
      case .wiggle:
        try await playWiggle(angles: [5, -4, 3, -2, 0], duration: dur)
      case .enterIdle:
        try await playWiggle(angles: [5, -4.3, 3.6, -2.9, 2.1, -1.4, 0], duration: dur)
      case .stretch:
        withAnimation(.easeInOut(duration: dur * 0.35)) {
          rxScaleX = 0.95 - 0.3 * sq
          rxScaleY = 1.08 + 0.5 * sq
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 620).rounded())))
        withAnimation(.easeInOut(duration: dur * 0.2)) {
          rxScaleX = 1 + 0.5 * sq
          rxScaleY = 1 - 0.5 * sq
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 200).rounded())))
        withAnimation(.easeOut(duration: dur * 0.18)) {
          rxScaleX = 1
          rxScaleY = 1
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 180).rounded())))
      case .glance:
        let dir: Double = Bool.random() ? 1 : -1
        withAnimation(.easeOut(duration: 0.18)) {
          rxOffsetX = CGFloat(dir * 0.028)
          rxRotation = dir * 3.0
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 1000).rounded())))
        withAnimation(.easeInOut(duration: 0.2)) {
          rxOffsetX = 0
          rxRotation = 0
        }
      case .enterPaused:
        withAnimation(.easeInOut(duration: dur * 0.45)) {
          rxOffsetY = 0.03
          rxScaleX = 1.05 + 0.6 * sq
          rxScaleY = 0.92 - 0.6 * sq
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 450).rounded())))
        withAnimation(.easeOut(duration: dur * 0.55)) {
          rxOffsetY = 0
          rxScaleX = 1
          rxScaleY = 1
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 550).rounded())))
      case .dizzy:
        withAnimation(.timingCurve(0.5, 0, 0.3, 1, duration: dur)) {
          rxRotation = 360
        }
        try await Task.sleep(for: .milliseconds(Int((dur * 1000).rounded())))
        rxRotation = 0
      case .pet:
        let halfMs = Int((dur * 500).rounded())
        while !Task.isCancelled && machine.isPetting {
          withAnimation(.easeInOut(duration: dur * 0.5)) {
            rxScaleX = 1.04 + 0.3 * sq
            rxScaleY = 0.96 - 0.3 * sq
          }
          try await Task.sleep(for: .milliseconds(halfMs))
          withAnimation(.easeInOut(duration: dur * 0.5)) {
            rxScaleX = 1
            rxScaleY = 1
          }
          try await Task.sleep(for: .milliseconds(halfMs))
        }
        return
      }
      if !Task.isCancelled {
        machine.expire(at: Self.nowMs())
      }
    } catch {
      resetReactionTransforms()
    }
  }

  /// Keyframed jump matching desktop `ym-jump` (crouch -> leap -> descent -> land squash -> settle).
  private func playJump(
    height: CGFloat,
    r1: Double,
    r2: Double,
    r3: Double,
    squash sq: CGFloat,
    duration dur: Double
  ) async throws {
    withAnimation(.easeOut(duration: dur * 0.14)) {
      rxOffsetY = 0
      rxRotation = 0
      rxScaleX = 1 + sq
      rxScaleY = 1 - sq
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 140).rounded())))

    withAnimation(.easeOut(duration: dur * 0.28)) {
      rxOffsetY = -height
      rxRotation = r1
      rxScaleX = 1 - 0.45 * sq
      rxScaleY = 1 + 0.55 * sq
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 280).rounded())))

    withAnimation(.easeInOut(duration: dur * 0.20)) {
      rxOffsetY = -height * 0.3
      rxRotation = r2
      rxScaleX = 1 - 0.2 * sq
      rxScaleY = 1 + 0.2 * sq
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 200).rounded())))

    withAnimation(.easeIn(duration: dur * 0.12)) {
      rxOffsetY = 0
      rxRotation = r3
      rxScaleX = 1 + 0.7 * sq
      rxScaleY = 1 - 0.7 * sq
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 120).rounded())))

    withAnimation(.easeOut(duration: dur * 0.14)) {
      rxScaleX = 1 - 0.15 * sq
      rxScaleY = 1 + 0.15 * sq
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 140).rounded())))

    withAnimation(.easeOut(duration: dur * 0.12)) {
      rxScaleX = 1
      rxScaleY = 1
    }
    try await Task.sleep(for: .milliseconds(Int((dur * 120).rounded())))
  }

  private func playWiggle(angles: [Double], duration dur: Double) async throws {
    let step = dur / Double(max(1, angles.count))
    let stepMs = Int((step * 1000).rounded())
    for angle in angles {
      withAnimation(.easeInOut(duration: step)) {
        rxRotation = angle
      }
      try await Task.sleep(for: .milliseconds(stepMs))
    }
  }
}

/// Attaches tap and press-and-hold gestures only when interactive reactions are allowed, keeping
/// non-interactive and list avatars completely hit-test transparent.
private struct BotFigureInteractionModifier: ViewModifier {
  let enabled: Bool
  let size: CGFloat
  let onTap: () -> Void
  let onPettingChanged: (Bool) -> Void

  @GestureState private var isHoldingPet = false

  func body(content: Content) -> some View {
    if enabled {
      let maxDragDistance = max(size, 44)
      let hold = LongPressGesture(
        minimumDuration: Double(BotFigureMotionPolicy.holdToPetMs) / 1000.0,
        maximumDistance: 12
      )
      .sequenced(before: DragGesture(minimumDistance: 0))
      .updating($isHoldingPet) { value, state, _ in
        switch value {
        case .second(true, let drag):
          if let drag {
            let dist = hypot(drag.translation.width, drag.translation.height)
            state = dist <= maxDragDistance
          } else {
            state = true
          }
        default:
          state = false
        }
      }

      content
        .contentShape(Rectangle())
        .gesture(TapGesture().onEnded(onTap))
        .simultaneousGesture(hold)
        .onChange(of: isHoldingPet) { _, newValue in
          onPettingChanged(newValue)
        }
        .onDisappear {
          onPettingChanged(false)
        }
    } else {
      content
        .allowsHitTesting(false)
    }
  }
}

/// Orbiting golden stars shown briefly during the dizzy mood after three rapid taps.
private struct BotFigureDizzyHalo: View {
  let size: CGFloat
  @State private var angle: Double = 0

  private static let gold = Color(red: 0xF5 / 255, green: 0xB3 / 255, blue: 0x21 / 255)

  var body: some View {
    let radiusX = size * 0.28
    let radiusY = size * 0.08
    let starSize = max(5, size * 0.12)
    ZStack {
      ForEach(0..<3, id: \.self) { index in
        let theta = (angle + Double(index) * 120) * .pi / 180
        Image(systemName: "sparkle")
          .font(.system(size: starSize, weight: .bold))
          .foregroundStyle(Self.gold)
          .offset(
            x: CGFloat(cos(theta)) * radiusX,
            y: -size * 0.34 + CGFloat(sin(theta)) * radiusY
          )
          .opacity(0.65 + 0.35 * sin(theta))
      }
    }
    .allowsHitTesting(false)
    .onAppear {
      withAnimation(.linear(duration: 0.9).repeatForever(autoreverses: false)) {
        angle = 360
      }
    }
  }
}

// MARK: - Burst Particles (Hearts & Confetti)

struct BotFigureParticleBatch: Identifiable {
  let id = UUID()
  let kind: BotFigureParticleKind
  let items: [BotFigureParticleItem]

  static func make(kind: BotFigureParticleKind, size: CGFloat) -> BotFigureParticleBatch {
    let u = size / 100
    switch kind {
    case .heart:
      let blush = Color(red: 0xFF / 255, green: 0x8F / 255, blue: 0xA3 / 255)
      let items = (0..<BotFigureMotionPolicy.heartBatchCount).map { i in
        let spread = CGFloat(i - 1) * 0.16 + CGFloat.random(in: -0.03...0.03)
        return BotFigureParticleItem(
          kind: .heart,
          startX: spread * size,
          startY: -size * 0.18,
          dx: CGFloat.random(in: -9...9) * u,
          dy: -54 * u,
          width: 16 * u,
          height: 15 * u,
          fromScale: 0.4,
          toScale: 1.1,
          spin: 0,
          duration: Double(1300 + i * 150) / 1000.0,
          color: blush,
          isCircle: false
        )
      }
      return BotFigureParticleBatch(kind: .heart, items: items)
    case .confetti:
      let colors: [Color] = [
        BotAvatarPalette.fox.swatchColor,
        BotAvatarPalette.amber.swatchColor,
        BotAvatarPalette.cyan.swatchColor,
        BotAvatarPalette.rose.swatchColor,
        BotAvatarPalette.indigo.swatchColor,
        BotAvatarPalette.sage.swatchColor,
      ]
      let items = (0..<BotFigureMotionPolicy.confettiBatchCount).map { i in
        let angle = -Double.pi / 2 + Double.random(in: -1.3...1.3)
        let dist = CGFloat.random(in: 34...64)
        let round = i % 3 == 0
        return BotFigureParticleItem(
          kind: .confetti,
          startX: 0,
          startY: -size * 0.08,
          dx: CGFloat(cos(angle)) * dist * u,
          dy: (CGFloat(sin(angle)) * dist + 26) * u,
          width: (round ? 5.2 : 4.0) * u,
          height: (round ? 5.2 : 8.0) * u,
          fromScale: 0.6,
          toScale: 1.0,
          spin: Double.random(in: -360...360),
          duration: Double.random(in: 1.1...1.5),
          color: colors[i % colors.count],
          isCircle: round
        )
      }
      return BotFigureParticleBatch(kind: .confetti, items: items)
    }
  }
}

struct BotFigureParticleItem: Identifiable {
  let id = UUID()
  let kind: BotFigureParticleKind
  let startX: CGFloat
  let startY: CGFloat
  let dx: CGFloat
  let dy: CGFloat
  let width: CGFloat
  let height: CGFloat
  let fromScale: CGFloat
  let toScale: CGFloat
  let spin: Double
  let duration: Double
  let color: Color
  let isCircle: Bool
}

/// Renders active heart and confetti bursts outside the clipped avatar squircle.
struct BotFigureParticlesView: View {
  let batches: [BotFigureParticleBatch]

  var body: some View {
    ZStack {
      ForEach(batches) { batch in
        ForEach(batch.items) { item in
          BotFigureParticleSprite(item: item)
        }
      }
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

private struct BotFigureParticleSprite: View {
  let item: BotFigureParticleItem
  @State private var launched = false

  var body: some View {
    Group {
      switch item.kind {
      case .heart:
        BotFigureHeartShape()
          .fill(item.color)
          .frame(width: item.width, height: item.height)
      case .confetti:
        if item.isCircle {
          Circle()
            .fill(item.color)
            .frame(width: item.width, height: item.height)
        } else {
          RoundedRectangle(cornerRadius: max(1, item.width * 0.25), style: .continuous)
            .fill(item.color)
            .frame(width: item.width, height: item.height)
        }
      }
    }
    .scaleEffect(launched ? item.toScale : item.fromScale)
    .rotationEffect(.degrees(launched ? item.spin : 0))
    .offset(
      x: item.startX + (launched ? item.dx : 0),
      y: item.startY + (launched ? item.dy : 0)
    )
    .opacity(launched ? 0 : 1)
    .onAppear {
      let animation: Animation =
        item.kind == .heart
        ? .easeOut(duration: item.duration)
        : .timingCurve(0.15, 0.7, 0.4, 1, duration: item.duration)
      withAnimation(animation) {
        launched = true
      }
    }
  }
}

/// Heart path matching desktop `bot-avatar.tsx` (`viewBox="-8.5 -1.5 17 16"`).
private nonisolated struct BotFigureHeartShape: Shape {
  func path(in rect: CGRect) -> Path {
    let sx = rect.width / 17.0
    let sy = rect.height / 16.0
    func pt(_ x: Double, _ y: Double) -> CGPoint {
      CGPoint(x: rect.minX + (x + 8.5) * sx, y: rect.minY + (y + 1.5) * sy)
    }
    var path = Path()
    path.move(to: pt(0, 3))
    path.addCurve(to: pt(-8, 4), control1: pt(-3, -1), control2: pt(-8, 0))
    path.addCurve(to: pt(0, 14), control1: pt(-8, 8), control2: pt(-3, 11))
    path.addCurve(to: pt(8, 4), control1: pt(3, 11), control2: pt(8, 8))
    path.addCurve(to: pt(0, 3), control1: pt(8, 0), control2: pt(3, -1))
    path.closeSubpath()
    return path
  }
}

/// One part of a figure. It draws again only for another figure, palette or theme; the motion
/// moves the drawing as it is.
private struct BotFigureCanvas: View, Equatable {
  enum Part { case body, beside }

  let figure: BotFigures.Figure
  let part: Part
  let palette: BotAvatarPalette
  let preset: BotAvatarPreset
  let dark: Bool

  static func == (a: Self, b: Self) -> Bool {
    a.figure.key == b.figure.key && a.part == b.part && a.palette == b.palette
      && a.preset.resolvedAnimal == b.preset.resolvedAnimal && a.dark == b.dark
  }

  var body: some View {
    let layers = part == .body ? figure.body : figure.beside
    let view = figure.view
    let painter = BotFigures.library.map {
      BotFigurePainter(library: $0, palette: palette, preset: preset, text: Palette.ink3)
    }
    Canvas { context, size in
      guard let painter else { return }
      let scale = size.width / view.width
      context.scaleBy(x: scale, y: scale)
      context.translateBy(x: -view.minX, y: -view.minY)
      painter.draw(layers, in: context)
    }
  }
}
