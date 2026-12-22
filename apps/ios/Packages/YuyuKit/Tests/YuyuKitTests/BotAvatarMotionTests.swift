import Testing

@testable import YuyuKit

@Suite("BotAvatarMotion")
struct BotAvatarMotionTests {
  private let hero = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true)

  // MARK: - Policy thresholds, surfaces, visibility, and Reduce Motion

  @Test func sizeThresholdsEnforceMotionParticlesAndAmbientCutoffs() {
    let tiny = BotAvatarMotionPolicy(size: 18, surface: .hero, interactive: true)
    #expect(!tiny.isMotionAllowed)
    #expect(!tiny.allowsContinuousLoop(for: .working))
    #expect(!tiny.allowsParticles)
    #expect(!tiny.allowsAmbientBehavior(for: .idle))
    #expect(!tiny.allowsInteraction)

    let small = BotAvatarMotionPolicy(size: 28, surface: .hero, interactive: true)
    #expect(small.isMotionAllowed)
    #expect(!small.allowsParticles)
    #expect(!small.allowsAmbientBehavior(for: .idle))
    #expect(small.allowsInteraction)

    let belowBurst = BotAvatarMotionPolicy(size: 31.5, surface: .hero, interactive: true)
    #expect(belowBurst.isMotionAllowed)
    #expect(!belowBurst.allowsParticles)
    #expect(!belowBurst.allowsAmbientBehavior(for: .idle))

    let medium = BotAvatarMotionPolicy(size: 32, surface: .hero, interactive: true)
    #expect(medium.isMotionAllowed)
    #expect(medium.allowsParticles)
    #expect(!medium.allowsAmbientBehavior(for: .idle))

    let belowAmbient = BotAvatarMotionPolicy(size: 37.5, surface: .hero, interactive: true)
    #expect(belowAmbient.allowsParticles)
    #expect(!belowAmbient.allowsAmbientBehavior(for: .idle))

    #expect(BotAvatarMotionPolicy.minimumMotionSize == 20)
    #expect(BotAvatarMotionPolicy.minimumParticleSize == 32)
    #expect(BotAvatarMotionPolicy.minimumAmbientSize == 38)
    #expect(BotAvatarMotionPolicy.ambientIntervalRangeMs == 2600...7200)

    let large = BotAvatarMotionPolicy(size: 38, surface: .hero, interactive: true)
    #expect(large.allowsParticles)
    #expect(large.allowsAmbientBehavior(for: .idle))
    #expect(large.allowsAmbientBehavior(for: .working))
    #expect(large.allowsAmbientBehavior(for: .done))
    #expect(large.allowsAmbientBehavior(for: .unread))
    #expect(!large.allowsAmbientBehavior(for: .needs))
    #expect(!large.allowsAmbientBehavior(for: .paused))
  }

  @Test func listSurfacePlaysOneCyclePerStateWithNoFidgetsBurstsOrInteraction() {
    let list = BotAvatarMotionPolicy(size: 54, surface: .list, interactive: true)
    for state in BotFigureState.allCases {
      #expect(list.loopMode(for: state) == .once)
      #expect(!list.allowsContinuousLoop(for: state))
      #expect(!list.allowsAmbientBehavior(for: state))
    }

    #expect(list.allowsStateTransition(to: .working))
    #expect(list.allowsStateTransition(to: .needs))
    #expect(list.allowsStateTransition(to: .idle))
    #expect(list.allowsStateTransition(to: .paused))
    #expect(list.allowsStateTransition(to: .done))
    #expect(!list.allowsStateTransition(to: .unread))
    #expect(!list.allowsParticles)
    #expect(!list.allowsInteraction)

    // Finishing work on a list avatar plays the entrance move without throwing confetti.
    var engine = BotAvatarReactionEngine()
    let doneEffects = engine.transitionState(from: .working, to: .done, set: .geo, policy: list, nowMs: 100)
    #expect(doneEffects == [.playMove(id: 1, move: .enterDone, durationMs: 980)])
    let atConfettiWindow = engine.tick(set: .geo, policy: list, nowMs: 300)
    #expect(atConfettiWindow.isEmpty)
  }

  @Test func onceModeLoopsPlayOneCycleAndStopAtIdentity() {
    // Working bob plays for 680 ms on geo, then rests at identity.
    let midBob = BotAvatarMotionCurve.sampleLoop(state: .working, set: .geo, elapsedMs: 340, repeatOnce: true)
    #expect(midBob.offsetYFraction < -0.01)
    let afterBob = BotAvatarMotionCurve.sampleLoop(state: .working, set: .geo, elapsedMs: 680, repeatOnce: true)
    #expect(afterBob == .identity)
    let laterBob = BotAvatarMotionCurve.sampleLoop(state: .working, set: .geo, elapsedMs: 1020, repeatOnce: true)
    #expect(laterBob == .identity)

    // Idle blink plays once in 5200 ms, then stays open.
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 5200 * 0.96, doubleBlink: false, repeatOnce: true) < 0.15)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 5200 * 1.96, doubleBlink: false, repeatOnce: true) == 1.0)
  }

  @Test func reduceMotionInvisibleAndBackgroundFreezeAllAnimation() {
    let reduced = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, reduceMotion: true)
    let hidden = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, isVisible: false)
    let background = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, isAppActive: false)
    let still = BotAvatarMotionPolicy(size: 64, surface: .still, interactive: true)

    for policy in [reduced, hidden, background, still] {
      #expect(!policy.isMotionAllowed)
      for state in BotFigureState.allCases {
        #expect(policy.loopMode(for: state) == .none)
        #expect(!policy.allowsContinuousLoop(for: state))
        #expect(!policy.allowsStateTransition(to: state))
        #expect(!policy.allowsAmbientBehavior(for: state))
      }
      #expect(!policy.allowsParticles)
      #expect(!policy.allowsInteraction)
    }
  }

  @Test func figureStateResolutionAndDoneFlourishTrigger() {
    #expect(BotFigureState.resolve(status: .running, unread: false, doneFlourish: false) == .working)
    #expect(BotFigureState.resolve(status: .needsYou, unread: true, doneFlourish: false) == .needs)
    #expect(BotFigureState.resolve(status: .paused, unread: true, doneFlourish: false) == .paused)
    #expect(BotFigureState.resolve(status: .idle, unread: true, doneFlourish: false) == .unread)
    #expect(BotFigureState.resolve(status: .idle, unread: false, doneFlourish: false) == .idle)
    #expect(BotFigureState.resolve(status: .idle, unread: true, doneFlourish: true) == .done)

    #expect(BotFigureState.shouldStartDoneFlourish(from: .running, to: .idle))
    #expect(BotFigureState.shouldStartDoneFlourish(from: .running, to: .idle, fromBotId: "a", toBotId: "a"))
    #expect(!BotFigureState.shouldStartDoneFlourish(from: .running, to: .idle, fromBotId: "a", toBotId: "b"))
    #expect(!BotFigureState.shouldStartDoneFlourish(from: .needsYou, to: .idle))
    #expect(!BotFigureState.shouldStartDoneFlourish(from: .paused, to: .idle))
    #expect(!BotFigureState.shouldStartDoneFlourish(from: .running, to: .needsYou))
  }

  // MARK: - Single tap & triple tap windows

  @Test func singleTapPokesAndExpiresSurprisedMoodAndMove() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 100)
    let (wasLong, effects) = engine.pointerUp(set: .geo, policy: hero, nowMs: 180)

    #expect(!wasLong)
    #expect(effects == [.setMood(.surprised), .playMove(id: 1, move: .poke, durationMs: 560)])
    #expect(engine.mood == .surprised)
    #expect(engine.activeMove?.move == .poke)
    #expect(engine.nextDeadlineMs() == 180 + BotAvatarReactionEngine.surprisedMoodDurationMs)

    let atMoodEnd = engine.tick(set: .geo, policy: hero, nowMs: 180 + 520)
    #expect(atMoodEnd == [.setMood(nil)])
    #expect(engine.mood == nil)
    #expect(engine.activeMove?.move == .poke)

    let atMoveEnd = engine.tick(set: .geo, policy: hero, nowMs: 180 + 560)
    #expect(atMoveEnd == [.stopMove])
    #expect(engine.activeMove == nil)
    #expect(engine.nextDeadlineMs() == nil)
  }

  @Test func tripleTapWithinWindowTriggersDizzyAndResetsCounter() {
    var engine = BotAvatarReactionEngine()

    let tap1 = engine.tap(set: .geo, policy: hero, nowMs: 0)
    #expect(tap1 == [.setMood(.surprised), .playMove(id: 1, move: .poke, durationMs: 560)])

    // Second tap interrupts the first immediately (new sequence id, no queue).
    let tap2 = engine.tap(set: .geo, policy: hero, nowMs: 300)
    #expect(tap2 == [.setMood(.surprised), .playMove(id: 2, move: .poke, durationMs: 560)])
    #expect(engine.activeMove?.id == 2)

    // Third tap at 900 ms (inclusive boundary of tripleTapWindowMs) triggers dizzy.
    let tap3 = engine.tap(set: .geo, policy: hero, nowMs: 900)
    #expect(tap3 == [.setMood(.dizzy), .playMove(id: 3, move: .dizzy, durationMs: 720)])
    #expect(engine.mood == .dizzy)
    #expect(engine.activeMove?.move == .dizzy)

    // Fourth tap immediately after resets to single poke because dizzy cleared the tap buffer.
    let tap4 = engine.tap(set: .geo, policy: hero, nowMs: 1000)
    #expect(tap4 == [.setMood(.surprised), .playMove(id: 4, move: .poke, durationMs: 560)])
  }

  @Test func tapsOutsideTripleTapWindowDoNotTriggerDizzy() {
    var engine = BotAvatarReactionEngine()
    _ = engine.tap(set: .geo, policy: hero, nowMs: 0)
    _ = engine.tap(set: .geo, policy: hero, nowMs: 450)
    // 901 ms after first tap: first tap expired, only 2 taps remain in window.
    let third = engine.tap(set: .geo, policy: hero, nowMs: 901)
    #expect(third == [.setMood(.surprised), .playMove(id: 3, move: .poke, durationMs: 560)])
    #expect(engine.mood == .surprised)
  }

  // MARK: - Long press petting, heart beats, multi-touch, and interruption

  @Test func longPressStartsPetAtHoldThresholdEmitsHeartsOnBeatAndStopsOnRelease() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 1000)
    #expect(engine.nextDeadlineMs() == 1000 + BotAvatarReactionEngine.longPressHoldMs)

    // Just before 480 ms: not petting yet.
    let early = engine.tick(set: .blob, policy: hero, nowMs: 1479)
    #expect(early.isEmpty)
    #expect(!engine.isPetting)

    // At 480 ms: pet starts, happy mood sets, first heart burst fires immediately.
    let onset = engine.tick(set: .blob, policy: hero, nowMs: 1480)
    #expect(onset == [.setMood(.happy), .playMove(id: 1, move: .pet, durationMs: nil), .emitHearts])
    #expect(engine.isPetting)
    #expect(engine.mood == .happy)
    #expect(engine.nextDeadlineMs() == 1480 + BotAvatarReactionEngine.heartBeatIntervalMs)

    // Second heart beat at +1100 ms.
    let beat2 = engine.tick(set: .blob, policy: hero, nowMs: 2580)
    #expect(beat2 == [.emitHearts])

    // Second finger pressing while already petting is ignored; no duplicate beat or pet starts.
    let secondFinger = engine.pointerDown(policy: hero, nowMs: 2600)
    #expect(secondFinger.isEmpty)

    // Direct tap calls while petting are also ignored.
    let tapDuringPet = engine.tap(set: .blob, policy: hero, nowMs: 2620)
    #expect(tapDuringPet.isEmpty)
    #expect(engine.isPetting)
    #expect(engine.mood == .happy)

    // Release stops petting and mood immediately, and suppresses trailing tap.
    let (wasLong, releaseEffects) = engine.pointerUp(set: .blob, policy: hero, nowMs: 2700)
    #expect(wasLong)
    #expect(releaseEffects == [.stopMove, .setMood(nil)])
    #expect(!engine.isPetting)
    #expect(engine.mood == nil)
    #expect(engine.activeMove == nil)
    #expect(engine.nextDeadlineMs() == nil)

    // A second finger lifting afterward does not fire a stray poke.
    let (secondUpLong, secondUpEffects) = engine.pointerUp(set: .blob, policy: hero, nowMs: 2720)
    #expect(!secondUpLong)
    #expect(secondUpEffects.isEmpty)
  }

  @Test func longPressBelow32PtPetsWithoutEmittingHearts() {
    let compactHero = BotAvatarMotionPolicy(size: 30, surface: .hero, interactive: true)
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: compactHero, nowMs: 0)
    let onset = engine.tick(set: .geo, policy: compactHero, nowMs: 480)
    #expect(onset == [.setMood(.happy), .playMove(id: 1, move: .pet, durationMs: nil)])
    #expect(engine.isPetting)
    #expect(engine.nextDeadlineMs() == nil)
  }

  @Test func backgroundMidPetStopsHeartsAndStillSwallowsReleaseTap() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 0)
    _ = engine.tick(set: .geo, policy: hero, nowMs: 500)
    #expect(engine.isPetting)

    // App goes background mid-press: pet and hearts stop cleanly.
    let bgPolicy = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, isAppActive: false)
    let bgEffects = engine.tick(set: .geo, policy: bgPolicy, nowMs: 900)
    #expect(bgEffects == [.stopMove, .setMood(nil)])
    #expect(!engine.isPetting)
    #expect(engine.nextDeadlineMs() == nil)

    // Finger eventually lifts after returning: still treated as long press, not a tap.
    let (wasLong, upEffects) = engine.pointerUp(set: .geo, policy: hero, nowMs: 1200)
    #expect(wasLong)
    #expect(upEffects.isEmpty)
    #expect(engine.activeMove == nil)
  }

  @Test func cancellingPressOnScrollDoesNotFireTapOnSubsequentUp() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 0)
    let cancelEffects = engine.cancelPress()
    #expect(cancelEffects.isEmpty)

    let (wasLong, upEffects) = engine.pointerUp(set: .geo, policy: hero, nowMs: 120)
    #expect(!wasLong)
    #expect(upEffects.isEmpty)
    #expect(engine.activeMove == nil)
  }

  // MARK: - State transitions, confetti, interruption, and ambient behaviors

  @Test func stateTransitionInterruptsActiveReactionClearsMoodAndSchedulesDoneConfetti() {
    var engine = BotAvatarReactionEngine()
    _ = engine.tap(set: .geo, policy: hero, nowMs: 100)
    #expect(engine.mood == .surprised)
    #expect(engine.activeMove?.move == .poke)

    // Entering `.done` interrupts `.poke`, clears `.surprised`, starts `.enterDone`, and schedules confetti.
    let doneEffects = engine.transitionState(from: .working, to: .done, set: .blob, policy: hero, nowMs: 200)
    #expect(
      doneEffects == [
        .setMood(nil),
        .playMove(id: 2, move: .enterDone, durationMs: BotFigureMove.enterDone.durationMs(for: .blob)),
      ])
    #expect(engine.mood == nil)
    #expect(engine.activeMove?.move == .enterDone)
    #expect(engine.nextDeadlineMs() == 200 + BotAvatarReactionEngine.doneConfettiDelayMs)

    let confetti = engine.tick(set: .blob, policy: hero, nowMs: 360)
    #expect(confetti == [.emitConfetti])

    // Transitioning below 32 pt skips confetti even on hero.
    let smallHero = BotAvatarMotionPolicy(size: 30, surface: .hero, interactive: true)
    _ = engine.transitionState(from: .working, to: .done, set: .geo, policy: smallHero, nowMs: 500)
    let noConfetti = engine.tick(set: .geo, policy: smallHero, nowMs: 700)
    #expect(noConfetti.isEmpty)
  }

  @Test func stateTransitionWhilePettingEndsPetClearsHappyMoodStopsHeartsAndSuppressesReleaseTap() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 0)
    _ = engine.tick(set: .blob, policy: hero, nowMs: 480)
    #expect(engine.isPetting)
    #expect(engine.mood == .happy)

    let effects = engine.transitionState(from: .idle, to: .needs, set: .blob, policy: hero, nowMs: 600)
    #expect(
      effects == [
        .setMood(nil),
        .playMove(id: 2, move: .enterNeeds, durationMs: BotFigureMove.enterNeeds.durationMs(for: .blob)),
      ])
    #expect(!engine.isPetting)
    #expect(engine.mood == nil)

    // Lifting the finger after the interrupted pet does not trigger a stray poke.
    let (wasLong, upEffects) = engine.pointerUp(set: .blob, policy: hero, nowMs: 700)
    #expect(wasLong)
    #expect(upEffects.isEmpty)

    // No further hearts fire past the old 1100 ms beat window.
    let later = engine.tick(set: .blob, policy: hero, nowMs: 2000)
    #expect(!later.contains(.emitHearts))
  }

  @Test func reduceMotionMidPetStopsImmediatelyAndSuppressesReleasePoke() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 0)
    _ = engine.tick(set: .blob, policy: hero, nowMs: 480)
    #expect(engine.isPetting)
    #expect(engine.mood == .happy)

    let reduced = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, reduceMotion: true)
    let stopEffects = engine.tick(set: .blob, policy: reduced, nowMs: 600)
    #expect(stopEffects == [.stopMove, .setMood(nil)])
    #expect(!engine.isPetting)
    #expect(engine.activeMove == nil)
    #expect(engine.mood == nil)

    let (wasLong, upEffects) = engine.pointerUp(set: .blob, policy: hero, nowMs: 700)
    #expect(wasLong)
    #expect(upEffects.isEmpty)
  }

  @Test func ambientBehaviorsRespectStateSizeAndBusyGuards() {
    var engine = BotAvatarReactionEngine()

    // Disallowed in needs / paused.
    #expect(engine.triggerAmbient(.glance, state: .needs, set: .geo, policy: hero, nowMs: 0).isEmpty)
    #expect(engine.triggerAmbient(.blink, state: .paused, set: .geo, policy: hero, nowMs: 0).isEmpty)

    // Allowed in idle at >= 38 pt.
    let glance = engine.triggerAmbient(.glance, state: .idle, set: .geo, policy: hero, nowMs: 100)
    #expect(glance == [.performAmbient(.glance)])

    // Body ambient move starts cleanly when idle and not busy.
    let stretch = engine.triggerAmbient(.stretch, state: .idle, set: .geo, policy: hero, nowMs: 200)
    #expect(stretch == [.playMove(id: 1, move: .stretch, durationMs: 1100)])

    // While stretch is running, another ambient trigger is skipped (does not interrupt).
    #expect(engine.triggerAmbient(.hop, state: .idle, set: .geo, policy: hero, nowMs: 400).isEmpty)

    // A user tap interrupts the ambient stretch immediately.
    let poke = engine.tap(set: .geo, policy: hero, nowMs: 450)
    #expect(poke == [.setMood(.surprised), .playMove(id: 2, move: .poke, durationMs: 560)])
    #expect(engine.activeMove?.id == 2)
  }

  @Test func reduceMotionBlocksAllReactionsAndTransitions() {
    let reduced = BotAvatarMotionPolicy(size: 64, surface: .hero, interactive: true, reduceMotion: true)
    var engine = BotAvatarReactionEngine()
    #expect(engine.tap(set: .geo, policy: reduced, nowMs: 0).isEmpty)
    #expect(engine.transitionState(from: .idle, to: .working, set: .geo, policy: reduced, nowMs: 100).isEmpty)
    engine.pointerDown(policy: reduced, nowMs: 200)
    #expect(engine.tick(set: .geo, policy: reduced, nowMs: 800).isEmpty)
    #expect(!engine.isPetting)
    #expect(engine.activeMove == nil)
    #expect(engine.mood == nil)
  }

  // MARK: - Per-set personality curves

  @Test func setPersonalitiesProduceDistinctCurvesAndDoneFlipForPlush() {
    #expect(BotAvatarSet.geo.motionPersonality.durationScale < BotAvatarSet.blob.motionPersonality.durationScale)
    #expect(BotAvatarSet.geo.motionPersonality.squash < BotAvatarSet.blob.motionPersonality.squash)
    #expect(BotAvatarSet.geo.motionPersonality.jumpHeightScale > BotAvatarSet.blob.motionPersonality.jumpHeightScale)
    #expect(!BotAvatarSet.geo.motionPersonality.flipsOnDone)
    #expect(BotAvatarSet.blob.motionPersonality.flipsOnDone)

    // enterWorking hops upward and leans forward at peak (42%).
    let geoWorkPeak = BotAvatarMotionCurve.sample(move: .enterWorking, set: .geo, elapsedMs: 620 * 0.42)
    #expect(geoWorkPeak.offsetYFraction < -0.02)
    #expect(geoWorkPeak.rotationDegrees < -2)

    // enterNeeds jumps higher and squashes on landing (74%).
    let geoNeedsPeak = BotAvatarMotionCurve.sample(move: .enterNeeds, set: .geo, elapsedMs: 700 * 0.42)
    let blobNeedsPeak = BotAvatarMotionCurve.sample(move: .enterNeeds, set: .blob, elapsedMs: 700 * 1.35 * 0.42)
    #expect(geoNeedsPeak.offsetYFraction < blobNeedsPeak.offsetYFraction)  // geo jumps higher (more negative Y)

    let geoNeedsLand = BotAvatarMotionCurve.sample(move: .enterNeeds, set: .geo, elapsedMs: 700 * 0.74)
    let blobNeedsLand = BotAvatarMotionCurve.sample(move: .enterNeeds, set: .blob, elapsedMs: 700 * 1.35 * 0.74)
    #expect(geoNeedsLand.scaleX > 1.0 && geoNeedsLand.scaleY < 1.0)
    #expect(blobNeedsLand.scaleX > geoNeedsLand.scaleX)  // plush squashes deeper

    // enterPaused sinks down and flattens at 45%.
    let pausedSink = BotAvatarMotionCurve.sample(move: .enterPaused, set: .geo, elapsedMs: 820 * 0.45)
    #expect(pausedSink.offsetYFraction > 0.02)
    #expect(pausedSink.scaleX > 1.05 && pausedSink.scaleY < 0.92)

    // enterDone flips 360 degrees for plush blobs and tilts lightly for geo monsters.
    let geoDoneMid = BotAvatarMotionCurve.sample(move: .enterDone, set: .geo, elapsedMs: 980 * 0.42)
    let blobDoneMid = BotAvatarMotionCurve.sample(move: .enterDone, set: .blob, elapsedMs: 980 * 1.35 * 0.42)
    #expect(abs(geoDoneMid.rotationDegrees) < 20)
    #expect(blobDoneMid.rotationDegrees < -120)

    // enterIdle wiggles and returns to identity at completion.
    let idleWiggle = BotAvatarMotionCurve.sample(move: .enterIdle, set: .geo, elapsedMs: 640 * 0.143)
    #expect(idleWiggle.rotationDegrees > 3)
    #expect(BotAvatarMotionCurve.sample(move: .enterIdle, set: .geo, elapsedMs: 640) == .identity)

    // dizzy spins through 360 degrees.
    let dizzyMid = BotAvatarMotionCurve.sample(move: .dizzy, set: .geo, elapsedMs: 360)
    #expect(dizzyMid.rotationDegrees > 120 && dizzyMid.rotationDegrees < 360)

    // pet throbs smoothly and repeats past one cycle.
    let petHalf = BotAvatarMotionCurve.sample(move: .pet, set: .blob, elapsedMs: 720 * 1.35 * 0.5)
    #expect(petHalf.scaleX > 1.05 && petHalf.scaleY < 0.95)
    let petNextCycle = BotAvatarMotionCurve.sample(move: .pet, set: .blob, elapsedMs: 720 * 1.35 * 1.5)
    #expect(abs(petNextCycle.scaleX - petHalf.scaleX) < 1e-6)
  }

  @Test func eyeBlinkDropsAtBlinkWindowAndRecovers() {
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 1000, doubleBlink: false) == 1.0)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 5200 * 0.96, doubleBlink: false) < 0.15)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 120, doubleBlink: true) < 0.15)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 240, doubleBlink: true) > 0.9)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 360, doubleBlink: true) < 0.15)
    #expect(BotAvatarMotionCurve.eyeBlinkScaleY(elapsedMs: 600, doubleBlink: true) == 1.0)
  }

  // MARK: - Off-screen scroll visibility & bounded particle pruning

  @Test func scrollingOffScreenCancelsMotionAndResumesOnlyWhenVisibleAndActive() {
    var engine = BotAvatarReactionEngine()
    engine.pointerDown(policy: hero, nowMs: 0)
    _ = engine.tick(set: .blob, policy: hero, nowMs: 480)
    #expect(engine.isPetting)
    #expect(engine.mood == .happy)

    // Scrolled out of a ScrollView viewport while still mounted and app active.
    let scrolledOut = BotAvatarMotionPolicy(
      size: 84, surface: .hero, interactive: true, reduceMotion: false, isVisible: false, isAppActive: true)
    #expect(!scrolledOut.isMotionAllowed)
    #expect(!scrolledOut.allowsAmbientBehavior(for: .idle))
    #expect(!scrolledOut.allowsParticles)

    let exitEffects = engine.tick(set: .blob, policy: scrolledOut, nowMs: 600)
    #expect(exitEffects == [.stopMove, .setMood(nil)])
    #expect(!engine.isPetting)
    #expect(engine.activeMove == nil)
    #expect(engine.mood == nil)

    // State transitions while scrolled off-screen skip entrance moves and confetti.
    let hiddenTransition = engine.transitionState(
      from: .working, to: .done, set: .blob, policy: scrolledOut, nowMs: 700)
    #expect(hiddenTransition.isEmpty)
    #expect(engine.nextDeadlineMs() == nil)

    // Scrolled back into view while app is backgrounded: still paused.
    let visibleButBackground = BotAvatarMotionPolicy(
      size: 84, surface: .hero, interactive: true, reduceMotion: false, isVisible: true, isAppActive: false)
    #expect(!visibleButBackground.isMotionAllowed)
    #expect(!visibleButBackground.allowsAmbientBehavior(for: .idle))
    #expect(engine.tap(set: .blob, policy: visibleButBackground, nowMs: 800).isEmpty)

    // Resumes only when both visible and active.
    let visibleAndActive = BotAvatarMotionPolicy(
      size: 84, surface: .hero, interactive: true, reduceMotion: false, isVisible: true, isAppActive: true)
    #expect(visibleAndActive.isMotionAllowed)
    #expect(visibleAndActive.allowsAmbientBehavior(for: .idle))
    let resumedTap = engine.tap(set: .blob, policy: visibleAndActive, nowMs: 900)
    #expect(resumedTap == [.setMood(.surprised), .playMove(id: 2, move: .poke, durationMs: 756)])
  }

  @Test func sustainedPettingPrunesExpiredHeartsEveryBeatAndTracksEarliestExpiry() {
    var buffer = BotFigureParticleBuffer()
    let beats: [Double] = [0.0, 1.1, 2.2, 3.3, 4.4, 5.5]

    for (index, now) in beats.enumerated() {
      buffer.emit(.heart, size: 64, now: now)
      let expectedCount = index == 0 ? 3 : 6
      #expect(buffer.particles.count == expectedCount)
      #expect(buffer.particles.allSatisfy { $0.endsAt > now })
      if index == 0 || index == 1 {
        // Beat 1's earliest heart expires at 1.3 s (not the latest 1.6 s or Beat 2's 2.7 s).
        #expect(abs((buffer.nextExpiry ?? 0) - 1.3) < 1e-6)
      }
    }

    // Pruning mid-flight removes Beat 5's expired hearts while keeping Beat 6 live.
    let removedMid = buffer.prune(at: 6.05)
    #expect(removedMid == 3)
    #expect(buffer.particles.count == 3)
    #expect(abs((buffer.nextExpiry ?? 0) - 6.8) < 1e-6)

    // Once Beat 6 finishes, all particles clear cleanly.
    let removedFinal = buffer.prune(at: 7.2)
    #expect(removedFinal == 3)
    #expect(buffer.particles.isEmpty)
    #expect(buffer.nextExpiry == nil)
  }
}
