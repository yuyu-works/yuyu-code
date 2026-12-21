import SwiftUI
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

/// A preset Bot's figure in its set as the desktop draws it, with per-set state transitions,
/// continuous state loops, periodic ambient fidgets (>= 38 pt on hero surfaces), and direct touch
/// reactions (tap poke, triple-tap dizzy spin, hold pet with hearts). All motion uses GPU-composited
/// transforms and opacity, pauses off-screen or in the background, and stays static under Reduce Motion.
struct BotFigureView: View {
  let preset: BotAvatarPreset
  let palette: BotAvatarPalette
  var set: BotAvatarSet = .geo
  var outfit: BotAvatarOutfit = .none
  let size: CGFloat
  var status: BotStatus?
  var unread = false
  var botId: String? = nil
  var surface: BotFigureSurface = .list
  var interactive = false
  var quiet = false
  var onEmitParticles: ((BotFigureParticleKind) -> Void)? = nil
  var onClearParticles: (() -> Void)? = nil

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.scenePhase) private var scenePhase

  @State private var isVisible = false
  @State private var done = false
  @State private var seenBotId: String?
  @State private var engine = BotAvatarReactionEngine()
  @State private var previousFigureState: BotFigureState?
  @State private var deadlineVersion: UInt64 = 0
  @State private var gazeFrom = CGPoint.zero
  @State private var gazeTo = CGPoint.zero
  @State private var gazeTransitionStartedAtMs: Double = 0
  @State private var doubleBlinkStartedAtMs: Double?
  @State private var ambientStepTask: Task<Void, Never>?
  @State private var phaseOffsetMs = Double.random(in: 0...1400)

  private var effectiveSurface: BotFigureSurface { quiet ? .still : surface }

  /// Only finishing work plays the flourish; an unread result keeps the smile after it.
  private var state: BotFigureState {
    BotFigureState.resolve(status: status, unread: unread, doneFlourish: done)
  }

  private var policy: BotAvatarMotionPolicy {
    BotAvatarMotionPolicy(
      size: Double(size),
      surface: effectiveSurface,
      interactive: interactive,
      reduceMotion: reduceMotion,
      isVisible: isVisible,
      isAppActive: scenePhase == .active)
  }

  private var needsFrameDriver: Bool {
    guard policy.isMotionAllowed else { return false }
    if engine.activeMove != nil || doubleBlinkStartedAtMs != nil || ambientStepTask != nil { return true }
    if policy.allowsContinuousLoop(for: state) {
      if state == .paused && set == .geo && BotFigures.isCompact(size) { return false }
      return true
    }
    return false
  }

  private var ambientTaskKey: String {
    "\(policy.allowsAmbientBehavior(for: state))/\(state.rawValue)/\(set.rawValue)"
  }

  private var deadlineTaskKey: String {
    "\(deadlineVersion)/\(policy.isMotionAllowed)/\(engine.nextDeadlineMs() ?? -1)"
  }

  var body: some View {
    let resolvedState = BotFigures.figureState(for: state, mood: engine.mood, set: set)
    let figure = BotFigures.figure(set: set, preset: preset, state: resolvedState, outfit: outfit, size: size)
    let dark = colorScheme == .dark
    let showBeside = engine.mood == nil

    TimelineView(.animation(paused: !needsFrameDriver)) { timeline in
      let nowMs = timeline.date.timeIntervalSinceReferenceDate * 1000.0
      let loop = sampledLoopTransform(at: nowMs)
      let reaction = sampledReactionTransform(at: nowMs)
      let beside = sampledBesideTransform(at: nowMs)
      let expression = sampledExpression(at: nowMs)

      ZStack {
        if let figure {
          BotFigureCanvas(
            figure: figure,
            part: .body,
            set: set,
            state: resolvedState,
            expression: expression,
            palette: palette,
            preset: preset,
            dark: dark
          )
          .equatable()
          .opacity(engine.mood == nil ? (figure.fade ?? 1) : 1)
          .rotationEffect(.degrees(loop.rotationDegrees), anchor: UnitPoint(x: 0.5, y: 0.52))
          .scaleEffect(x: loop.scaleX, y: loop.scaleY, anchor: UnitPoint(x: 0.5, y: 0.92))
          .offset(y: loop.offsetYFraction * size)

          if showBeside && !figure.beside.isEmpty {
            BotFigureCanvas(
              figure: figure,
              part: .beside,
              set: set,
              state: resolvedState,
              expression: .neutral,
              palette: palette,
              preset: preset,
              dark: dark
            )
            .equatable()
            .opacity(beside.opacity)
            .scaleEffect(beside.scale, anchor: UnitPoint(x: 0.82, y: 0.18))
            .rotationEffect(.degrees(beside.rotationDegrees), anchor: UnitPoint(x: 0.82, y: 0.18))
            .offset(x: beside.offsetXFraction * size, y: beside.offsetYFraction * size)
          }
        }
      }
      .rotationEffect(.degrees(reaction.rotationDegrees), anchor: UnitPoint(x: 0.5, y: 0.52))
      .scaleEffect(x: reaction.scaleX, y: reaction.scaleY, anchor: UnitPoint(x: 0.5, y: 0.92))
      .offset(y: reaction.offsetYFraction * size)
    }
    .frame(width: size, height: size)
    .overlay {
      if policy.allowsInteraction {
        BotAvatarTouchOverlay(
          onDown: handlePointerDown,
          onUp: handlePointerUp,
          onCancel: handlePointerCancel)
      }
    }
    .allowsHitTesting(policy.allowsInteraction)
    .onAppear {
      isVisible = true
      seenBotId = botId
      if previousFigureState == nil {
        previousFigureState = state
      }
    }
    .onDisappear {
      isVisible = false
      stopAllMotion(preserveHoldFlag: false)
    }
    .onChange(of: botId) { _, nextId in
      guard nextId != seenBotId else { return }
      seenBotId = nextId
      done = false
      previousFigureState = state
      stopAllMotion(preserveHoldFlag: false)
    }
    .onChange(of: status) { old, new in
      done = BotFigureState.shouldStartDoneFlourish(
        from: old, to: new, fromBotId: seenBotId, toBotId: botId)
      seenBotId = botId
    }
    .onChange(of: state) { _, next in
      let prior = previousFigureState ?? next
      previousFigureState = next
      guard prior != next else { return }
      cancelAmbientSteps()
      let effects = engine.transitionState(from: prior, to: next, set: set, policy: policy, nowMs: currentNowMs())
      handle(effects)
    }
    .onChange(of: scenePhase) { _, phase in
      if phase != .active {
        stopAllMotion(preserveHoldFlag: isVisible)
      }
    }
    .onChange(of: reduceMotion) { _, reduced in
      if reduced {
        stopAllMotion(preserveHoldFlag: false)
      }
    }
    .onChange(of: effectiveSurface) { _, next in
      if next == .still {
        stopAllMotion(preserveHoldFlag: false)
      }
    }
    .task(id: done) {
      guard done else { return }
      try? await Task.sleep(for: .milliseconds(BotAvatarReactionEngine.doneFlourishDurationMs))
      if !Task.isCancelled { done = false }
    }
    .task(id: deadlineTaskKey) {
      await runDeadlines()
    }
    .task(id: ambientTaskKey) {
      await runAmbientScheduler()
    }
  }

  // MARK: - Frame sampling

  private func sampledLoopTransform(at nowMs: Double) -> BotAvatarMotionTransform {
    guard policy.allowsContinuousLoop(for: state) else { return .identity }
    return BotAvatarMotionCurve.sampleLoop(state: state, set: set, elapsedMs: nowMs + phaseOffsetMs)
  }

  private func sampledReactionTransform(at nowMs: Double) -> BotAvatarMotionTransform {
    guard policy.isMotionAllowed, let active = engine.activeMove else { return .identity }
    let elapsed = max(0, nowMs - Double(active.startedAtMs))
    return BotAvatarMotionCurve.sample(move: active.move, set: set, elapsedMs: elapsed)
  }

  private func sampledBesideTransform(at nowMs: Double) -> BotAvatarBesideTransform {
    guard policy.allowsContinuousLoop(for: state), engine.mood == nil else { return .identity }
    return BotAvatarMotionCurve.sampleBeside(state: state, set: set, elapsedMs: nowMs + phaseOffsetMs)
  }

  private func sampledExpression(at nowMs: Double) -> BotFigureFaceExpression {
    if let mood = engine.mood {
      return BotFigureFaceExpression(mood: mood)
    }
    guard policy.isMotionAllowed else { return .neutral }
    let eyeScale: Double
    if let blinkStart = doubleBlinkStartedAtMs {
      let elapsed = nowMs - blinkStart
      eyeScale = elapsed < 600 ? BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: elapsed, doubleBlink: true) : 1.0
    } else if state == .idle && policy.allowsContinuousLoop(for: .idle) {
      eyeScale = BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: nowMs + phaseOffsetMs, doubleBlink: false)
    } else {
      eyeScale = 1.0
    }
    // Quantize near-open frames to 1.0 so Equatable skips Canvas redraws for ~93% of idle time.
    let snappedEyeScale = abs(eyeScale - 1.0) < 0.005 ? 1.0 : (eyeScale * 100).rounded() / 100
    let gaze = sampledGaze(at: nowMs)
    let gx = abs(gaze.x) < 0.005 ? 0 : (Double(gaze.x) * 100).rounded() / 100
    let gy = abs(gaze.y) < 0.005 ? 0 : (Double(gaze.y) * 100).rounded() / 100
    if snappedEyeScale == 1.0 && gx == 0 && gy == 0 {
      return .neutral
    }
    return BotFigureFaceExpression(mood: nil, gazeX: gx, gazeY: gy, eyeScaleY: snappedEyeScale)
  }

  private func sampledGaze(at nowMs: Double) -> CGPoint {
    if gazeFrom == gazeTo { return gazeTo }
    let elapsed = nowMs - gazeTransitionStartedAtMs
    if elapsed >= 160 { return gazeTo }
    let t = max(0, elapsed / 160.0)
    let k = BotAvatarMotionCurve.cubicBezier(t, x1: 0, y1: 0, x2: 0.58, y2: 1)
    return CGPoint(
      x: gazeFrom.x + (gazeTo.x - gazeFrom.x) * k,
      y: gazeFrom.y + (gazeTo.y - gazeFrom.y) * k)
  }

  private func setGazeTarget(_ target: CGPoint) {
    let nowMs = Date.now.timeIntervalSinceReferenceDate * 1000.0
    gazeFrom = sampledGaze(at: nowMs)
    gazeTo = target
    gazeTransitionStartedAtMs = nowMs
  }

  // MARK: - Touch handlers & engine orchestration

  private func currentNowMs() -> Int {
    Int((Date.now.timeIntervalSinceReferenceDate * 1000.0).rounded())
  }

  private func handlePointerDown() {
    cancelAmbientSteps()
    let effects = engine.pointerDown(policy: policy, nowMs: currentNowMs())
    handle(effects)
    bumpDeadlines()
  }

  private func handlePointerUp() {
    let (_, effects) = engine.pointerUp(set: set, policy: policy, nowMs: currentNowMs())
    handle(effects)
    bumpDeadlines()
  }

  private func handlePointerCancel() {
    let effects = engine.cancelPress()
    handle(effects)
    bumpDeadlines()
  }

  private func stopAllMotion(preserveHoldFlag: Bool) {
    cancelAmbientSteps()
    let effects = engine.pauseForInactivity(preserveHoldFlag: preserveHoldFlag)
    handle(effects)
    onClearParticles?()
    bumpDeadlines()
  }

  private func bumpDeadlines() {
    deadlineVersion &+= 1
  }

  private func handle(_ effects: [BotAvatarReactionEffect]) {
    guard !effects.isEmpty else { return }
    for effect in effects {
      switch effect {
      case .playMove:
        cancelAmbientSteps()
      case .stopMove, .setMood:
        break
      case .performAmbient(let behavior):
        runAmbientEyeBehavior(behavior)
      case .emitHearts:
        if policy.allowsParticles {
          onEmitParticles?(.heart)
        }
      case .emitConfetti:
        if policy.allowsParticles {
          onEmitParticles?(.confetti)
        }
      }
    }
    bumpDeadlines()
  }

  private func runDeadlines() async {
    while !Task.isCancelled {
      guard let next = engine.nextDeadlineMs() else { return }
      let waitMs = next - currentNowMs()
      if waitMs > 0 {
        do {
          try await Task.sleep(for: .milliseconds(waitMs))
        } catch {
          return
        }
      }
      guard !Task.isCancelled else { return }
      let effects = engine.tick(set: set, policy: policy, nowMs: currentNowMs())
      handle(effects)
    }
  }

  private func runAmbientScheduler() async {
    guard policy.allowsAmbientBehavior(for: state) else { return }
    while !Task.isCancelled {
      let delay = Int.random(in: BotAvatarMotionPolicy.ambientIntervalRangeMs)
      do {
        try await Task.sleep(for: .milliseconds(delay))
      } catch {
        return
      }
      guard !Task.isCancelled, policy.allowsAmbientBehavior(for: state) else { return }
      let pool = BotFigureAmbientBehavior.pool(for: state)
      guard !engine.isBusy, ambientStepTask == nil, doubleBlinkStartedAtMs == nil,
        let picked = pool.randomElement()
      else { continue }
      let effects = engine.triggerAmbient(picked, state: state, set: set, policy: policy, nowMs: currentNowMs())
      handle(effects)
    }
  }

  private func runAmbientEyeBehavior(_ behavior: BotFigureAmbientBehavior) {
    cancelAmbientSteps()
    ambientStepTask = Task {
      defer { ambientStepTask = nil }
      do {
        switch behavior {
        case .glance:
          let angle = Double.random(in: 0..<(2 * .pi))
          setGazeTarget(CGPoint(x: cos(angle) * 0.9, y: sin(angle) * 0.6))
          try await Task.sleep(for: .milliseconds(Int.random(in: 900...1600)))
          setGazeTarget(.zero)
          try await Task.sleep(for: .milliseconds(180))
        case .look:
          setGazeTarget(CGPoint(x: -0.9, y: 0.1))
          try await Task.sleep(for: .milliseconds(520))
          setGazeTarget(CGPoint(x: 0.9, y: 0.1))
          try await Task.sleep(for: .milliseconds(680))
          setGazeTarget(.zero)
          try await Task.sleep(for: .milliseconds(180))
        case .blink:
          doubleBlinkStartedAtMs = Date.now.timeIntervalSinceReferenceDate * 1000.0
          try await Task.sleep(for: .milliseconds(650))
          doubleBlinkStartedAtMs = nil
        case .wiggle, .stretch, .hop:
          break
        }
      } catch {
        gazeFrom = .zero
        gazeTo = .zero
        doubleBlinkStartedAtMs = nil
      }
    }
  }

  private func cancelAmbientSteps() {
    ambientStepTask?.cancel()
    ambientStepTask = nil
    if gazeFrom != .zero || gazeTo != .zero {
      gazeFrom = .zero
      gazeTo = .zero
    }
    if doubleBlinkStartedAtMs != nil { doubleBlinkStartedAtMs = nil }
  }
}

/// One part of a figure. It draws again only when the figure, expression, palette, or theme
/// changes; transform-only moves leave the Canvas untouched.
private struct BotFigureCanvas: View, Equatable {
  enum Part { case body, beside }

  let figure: BotFigures.Figure
  let part: Part
  let set: BotAvatarSet
  let state: BotFigureState
  let expression: BotFigureFaceExpression
  let palette: BotAvatarPalette
  let preset: BotAvatarPreset
  let dark: Bool

  static func == (a: Self, b: Self) -> Bool {
    a.figure.key == b.figure.key && a.part == b.part && a.set == b.set && a.state == b.state
      && a.expression == b.expression && a.palette == b.palette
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
      if part == .body {
        painter.drawBody(layers, set: set, state: state, expression: expression, in: context)
      } else {
        painter.draw(layers, in: context)
      }
    }
  }
}
