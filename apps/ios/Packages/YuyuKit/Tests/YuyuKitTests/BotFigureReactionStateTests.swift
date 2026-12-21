import Foundation
import Testing

@testable import YuyuKit

@Suite("BotFigureReactionState")
struct BotFigureReactionStateTests {
  @Test func motionPolicyGatesBySizeQuietInteractiveSceneAndReduceMotion() {
    let tiny = BotFigureMotionPolicy(size: 18, interactive: true)
    #expect(!tiny.allowsMotion)
    #expect(!tiny.allowsBursts)
    #expect(!tiny.allowsIdleFidgets)
    #expect(!tiny.allowsReactions)
    #expect(!tiny.allowsVoiceOverPoke)

    let listSmall = BotFigureMotionPolicy(size: 28, interactive: false)
    #expect(listSmall.allowsMotion)
    #expect(!listSmall.allowsBursts)
    #expect(!listSmall.allowsIdleFidgets)
    #expect(!listSmall.allowsReactions)

    let mediumNonInteractive = BotFigureMotionPolicy(size: 36, interactive: false)
    #expect(mediumNonInteractive.allowsMotion)
    #expect(mediumNonInteractive.allowsBursts)
    #expect(!mediumNonInteractive.allowsIdleFidgets)
    #expect(!mediumNonInteractive.allowsReactions)

    let largeListAvatar = BotFigureMotionPolicy(size: 44, interactive: false)
    #expect(largeListAvatar.allowsMotion)
    #expect(largeListAvatar.allowsBursts)
    #expect(largeListAvatar.allowsIdleFidgets)
    #expect(!largeListAvatar.allowsReactions)
    #expect(!largeListAvatar.allowsVoiceOverPoke)

    let detailAvatar = BotFigureMotionPolicy(size: 64, interactive: true)
    #expect(detailAvatar.allowsMotion)
    #expect(detailAvatar.allowsBursts)
    #expect(detailAvatar.allowsIdleFidgets)
    #expect(detailAvatar.allowsReactions)
    #expect(detailAvatar.allowsVoiceOverPoke)

    let quietDetail = BotFigureMotionPolicy(size: 64, quiet: true, interactive: true)
    #expect(!quietDetail.allowsMotion)
    #expect(!quietDetail.allowsReactions)

    let reducedDetail = BotFigureMotionPolicy(size: 64, interactive: true, reduceMotion: true)
    #expect(!reducedDetail.allowsMotion)
    #expect(!reducedDetail.allowsBursts)
    #expect(!reducedDetail.allowsIdleFidgets)
    #expect(!reducedDetail.allowsReactions)
    #expect(!reducedDetail.allowsVoiceOverPoke)

    let backgroundDetail = BotFigureMotionPolicy(size: 64, interactive: true, sceneActive: false)
    #expect(!backgroundDetail.allowsMotion)
    #expect(!backgroundDetail.allowsReactions)
  }

  @Test func singleTapPokesAndThreeRapidTapsWithin900msTriggerDizzy() {
    let policy = BotFigureMotionPolicy(size: 64, interactive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    let first = machine.tap(set: .geo, at: 1_000)
    #expect(first.move == .poke)
    #expect(first.mood == .surprised)
    #expect(machine.activeMoodEndsAtMs == 1_520)
    #expect(machine.activeMoveEndsAtMs == 1_560)
    #expect(machine.tapTimestampsMs == [1_000])

    let second = machine.tap(set: .geo, at: 1_300)
    #expect(second.move == .poke)
    #expect(second.mood == .surprised)
    #expect(machine.tapTimestampsMs == [1_000, 1_300])

    // Third tap inside the 900 ms window triggers dizzy and resets the tap count.
    let third = machine.tap(set: .geo, at: 1_850)
    #expect(third.move == .dizzy)
    #expect(third.mood == .dizzy)
    #expect(machine.activeMoodEndsAtMs == 3_350)
    #expect(machine.activeMoveEndsAtMs == 2_570)
    #expect(machine.tapTimestampsMs.isEmpty)

    // Fourth tap starts a fresh count and pokes rather than re-triggering dizzy immediately.
    let fourth = machine.tap(set: .geo, at: 2_000)
    #expect(fourth.move == .poke)
    #expect(fourth.mood == .surprised)
    #expect(machine.tapTimestampsMs == [2_000])
  }

  @Test func slowTapsOutside900msWindowExpireAndNeverTriggerDizzy() {
    let policy = BotFigureMotionPolicy(size: 64, interactive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    let first = machine.tap(set: .geo, at: 0)
    #expect(first.move == .poke)
    let second = machine.tap(set: .geo, at: 500)
    #expect(second.move == .poke)
    // 1000 - 0 = 1000 > 900 ms, so the first tap expired; only 2 taps remain in window.
    let thirdSlow = machine.tap(set: .geo, at: 1_000)
    #expect(thirdSlow.move == .poke)
    #expect(thirdSlow.mood == .surprised)
    #expect(machine.tapTimestampsMs == [500, 1_000])
  }

  @Test func longPressRequires480msThrottlesHeartsAt1100msAndSwallowsTrailingTap() {
    let policy = BotFigureMotionPolicy(size: 64, interactive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    // Short press released before 480 ms does not pet and does not swallow the tap.
    let shortStarted = machine.beginPress(at: 100)
    #expect(shortStarted)
    let shortAdvance = machine.advancePress(at: 480)
    #expect(shortAdvance == .none)
    #expect(!machine.isPetting)
    let shortWasLong = machine.endPress(at: 485)
    #expect(!shortWasLong)
    let tapAfterShort = machine.tap(set: .geo, at: 490)
    #expect(tapAfterShort.move == .poke)

    // Long press held >= 480 ms enters petting and emits the initial heart burst.
    let longStarted = machine.beginPress(at: 1_000)
    #expect(longStarted)
    // Second finger while already pressing is ignored.
    let secondFinger = machine.beginPress(at: 1_200)
    #expect(!secondFinger)

    let startPet = machine.advancePress(at: 1_480)
    #expect(startPet.move == .pet)
    #expect(startPet.mood == .happy)
    #expect(startPet.burst == .heart)
    #expect(machine.isPetting)

    // Heart beat is throttled until 1100 ms have elapsed since the last burst.
    let tooEarlyBeat = machine.advancePress(at: 2_579)
    #expect(tooEarlyBeat == .none)
    let secondBeat = machine.advancePress(at: 2_580)
    #expect(secondBeat.burst == .heart)
    #expect(secondBeat.move == nil)

    // Releasing ends petting and swallows an immediate trailing tap.
    let longWasLong = machine.endPress(at: 2_590)
    #expect(longWasLong)
    #expect(!machine.isPetting)
    #expect(machine.activeMove == nil)
    #expect(machine.activeMood == nil)

    let trailing = machine.tap(set: .geo, at: 2_600)
    #expect(trailing.swallowedTap)
    #expect(trailing.move == nil)

    // Subsequent intentional tap works again.
    let nextTap = machine.tap(set: .geo, at: 2_700)
    #expect(nextTap.move == .poke)

    // If no synthetic trailing tap fires, a later intentional tap after the window still pokes.
    let laterStarted = machine.beginPress(at: 4_000)
    #expect(laterStarted)
    let laterPet = machine.advancePress(at: 4_500)
    #expect(laterPet.move == .pet)
    let laterEnded = machine.endPress(at: 4_600)
    #expect(laterEnded)
    let laterTap = machine.tap(set: .geo, at: 5_000)
    #expect(laterTap.move == .poke)
  }

  @Test func goingInactiveMidPetCancelsHeartsAndStillMarksLongPress() {
    var policy = BotFigureMotionPolicy(size: 64, interactive: true, sceneActive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    let started = machine.beginPress(at: 0)
    #expect(started)
    let petStart = machine.advancePress(at: 500)
    #expect(petStart.burst == .heart)
    #expect(machine.isPetting)

    // Scene goes background mid-press: petting stops immediately and emits no more hearts.
    policy.sceneActive = false
    machine.updatePolicy(policy)
    #expect(!machine.isPetting)
    #expect(machine.activeMove == nil)
    #expect(machine.activeMood == nil)
    let whileBackground = machine.advancePress(at: 2_000)
    #expect(whileBackground == .none)

    // When the finger finally lifts after returning, it still reports a completed long press.
    policy.sceneActive = true
    machine.updatePolicy(policy)
    let ended = machine.endPress(at: 2_050)
    #expect(ended)
    let trailing = machine.tap(set: .geo, at: 2_100)
    #expect(trailing.swallowedTap)
  }

  @Test func idleFidgetsRespectThrottleBusyGateSizeAndPosePool() {
    let policy = BotFigureMotionPolicy(size: 64, interactive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    let first = machine.triggerIdleFidget(set: .geo, at: 3_000, pick: { _ in 2 })
    #expect(first.move == .wiggle)
    #expect(machine.activeMoveEndsAtMs == 3_620)

    // Busy while wiggle is still running.
    let whileBusy = machine.triggerIdleFidget(set: .geo, at: 3_200)
    #expect(whileBusy == .none)
    // Throttled even after wiggle finishes until 2600 ms since 3000 ms have passed.
    let whileThrottled = machine.triggerIdleFidget(set: .geo, at: 5_599)
    #expect(whileThrottled == .none)
    // Allowed once 2600 ms elapsed.
    let second = machine.triggerIdleFidget(set: .geo, at: 5_600, pick: { _ in 4 })
    #expect(second.move == .hop)

    // Paused and needs poses hold still with no idle fidgets.
    machine.transition(to: .paused, set: .geo, at: 9_000)
    let pausedFidget = machine.triggerIdleFidget(set: .geo, at: 15_000)
    #expect(pausedFidget == .none)
    machine.transition(to: .needs, set: .geo, at: 16_000)
    let needsFidget = machine.triggerIdleFidget(set: .geo, at: 22_000)
    #expect(needsFidget == .none)

    // Small avatars (< 38 pt) never run idle fidgets.
    var smallMachine = BotFigureReactionMachine(
      policy: BotFigureMotionPolicy(size: 32, interactive: false),
      pose: .idle
    )
    let smallFidget = smallMachine.triggerIdleFidget(set: .geo, at: 10_000)
    #expect(smallFidget == .none)
  }

  @Test func stateTransitionsEmitEntranceMovesConfettiAndClearActiveMood() {
    let policy = BotFigureMotionPolicy(size: 64, interactive: true)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    // Trigger a surprised mood first; changing state clears it.
    let initialPoke = machine.tap(set: .geo, at: 100)
    #expect(initialPoke.mood == .surprised)
    let toWorking = machine.transition(to: .working, set: .geo, at: 200)
    #expect(toWorking.move == .enterWorking)
    #expect(machine.activeMood == nil)
    #expect(machine.pose == .working)

    // Finishing work into .done plays enterDone and schedules confetti after 160 ms.
    let toDone = machine.transition(to: .done, set: .blob, at: 1_000)
    #expect(toDone.move == .enterDone)
    #expect(toDone.burst == .confetti)
    #expect(toDone.burstDelayMs == 160)
    // Plush duration is 1.35x: 980 * 1.35 = 1323 ms.
    #expect(machine.activeMoveEndsAtMs == 2_323)

    // Small avatars (< 32 pt) play transition moves without confetti.
    var compact = BotFigureReactionMachine(
      policy: BotFigureMotionPolicy(size: 24, interactive: false),
      pose: .working
    )
    let compactDone = compact.transition(to: .done, set: .geo, at: 500)
    #expect(compactDone.move == .enterDone)
    #expect(compactDone.burst == nil)
  }

  @Test func reduceMotionBlocksAllDisplacementAndIdleActionsWhilePreservingStateChanges() {
    var policy = BotFigureMotionPolicy(size: 64, interactive: true, reduceMotion: false)
    var machine = BotFigureReactionMachine(policy: policy, pose: .idle)

    // Start a poke, then enable Reduce Motion: active reaction clears immediately.
    let initialPoke = machine.tap(set: .geo, at: 100)
    #expect(initialPoke.move == .poke)
    policy.reduceMotion = true
    machine.updatePolicy(policy)
    #expect(machine.activeMove == nil)
    #expect(machine.activeMood == nil)

    // Taps, long presses, and idle fidgets produce no motion under Reduce Motion.
    let reducedTap = machine.tap(set: .geo, at: 200)
    #expect(reducedTap == .none)
    let reducedPress = machine.beginPress(at: 300)
    #expect(!reducedPress)
    let reducedFidget = machine.triggerIdleFidget(set: .geo, at: 10_000)
    #expect(reducedFidget == .none)

    // Necessary state changes still update the resting pose without displacement or confetti.
    let working = machine.transition(to: .working, set: .geo, at: 11_000)
    #expect(machine.pose == .working)
    #expect(working == .none)

    let done = machine.transition(to: .done, set: .geo, at: 12_000)
    #expect(machine.pose == .done)
    #expect(done == .none)
  }

  @Test func poseResolutionMatchesDesktopFlourishAndUnreadSemantics() {
    #expect(BotFigurePose.resolve(status: .idle, unread: false, doneFlourish: false) == .idle)
    #expect(BotFigurePose.resolve(status: .idle, unread: true, doneFlourish: false) == .unread)
    #expect(BotFigurePose.resolve(status: .idle, unread: true, doneFlourish: true) == .done)
    #expect(BotFigurePose.resolve(status: .running, unread: true, doneFlourish: false) == .working)
    #expect(BotFigurePose.resolve(status: .needsYou, unread: false, doneFlourish: false) == .needs)
    #expect(BotFigurePose.resolve(status: .paused, unread: true, doneFlourish: false) == .paused)
  }
}
