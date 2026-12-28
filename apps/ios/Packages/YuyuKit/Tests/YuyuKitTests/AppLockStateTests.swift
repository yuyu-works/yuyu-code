import Foundation
import Testing
import YuyuKit

@Suite("AppLockState")
struct AppLockStateTests {
  @Test @MainActor func sessionGrantPromptsOnceAndCancellationStopsTheAnswer() async {
    typealias Option = PendingPermission.Option
    for requireAllow in [false, true] {
      for requireFull in [false, true] {
        func gate(_ option: Option) -> AppLockState.ApprovalGate {
          AppLockState.requiredApprovalGate(
            allows: option.kind.allows, choosesFullAccess: option.choosesFullAccess,
            requireBeforeAllowing: requireAllow, requireBeforeFullAccess: requireFull)
        }
        for kind in [PermissionKind.allowOnce, .allowAlways] {
          let session = Option(id: kettuAllowSessionOptionId, name: "Allow", kind: kind)
          let expected: AppLockState.ApprovalGate = requireFull ? .fullAccess : (requireAllow ? .allow : .none)
          let required = gate(session)
          #expect(required == expected)
          var prompts = 0
          var sends = 0
          func cancel() async -> Bool {
            prompts += 1
            return false
          }
          if await required.authorize(allow: cancel, fullAccess: cancel) { sends += 1 }
          #expect(prompts == (expected == .none ? 0 : 1))
          #expect(sends == (expected == .none ? 1 : 0))
        }
        let once = Option(id: "once", name: "Always allow in this session", kind: .allowOnce)
        #expect(gate(once) == (requireAllow ? .allow : .none))
        #expect(gate(Option(id: "deny", name: "Deny", kind: .rejectOnce)) == .none)
      }
    }
  }

  @Test func transientInactiveDoesNotBlurCover() {
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)
    #expect(state.cover == .clear)

    // Pulling down Control Center or Notification Center transitions active -> inactive -> active.
    let toInactive = state.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 60)
    #expect(toInactive.cover == .clear)
    #expect(!toInactive.animated)
    #expect(!toInactive.shouldAutoUnlock)
    #expect(!state.locked)

    let backToActive = state.sceneChanged(from: .inactive, to: .active, isEnabled: true, delaySeconds: 60)
    #expect(backToActive.cover == .clear)
    #expect(!backToActive.animated)
    #expect(!backToActive.shouldAutoUnlock)
    #expect(!state.locked)
  }

  @Test func transientInactiveWithZeroDelayDoesNotBlurOrLock() {
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    let toInactive = state.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 0)
    #expect(toInactive.cover == .clear)
    #expect(!state.locked)

    let backToActive = state.sceneChanged(from: .inactive, to: .active, isEnabled: true, delaySeconds: 0)
    #expect(backToActive.cover == .clear)
    #expect(!state.locked)
  }

  @Test func enteringBackgroundBlursImmediatelyAndReturningWithinTimeoutClearsImmediately() {
    let start = Date(timeIntervalSinceReferenceDate: 1_000)
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    // Transitioning active -> inactive -> background only covers on background.
    let inactive = state.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 60, now: start)
    #expect(inactive.cover == .clear)

    let background = state.sceneChanged(
      from: .inactive, to: .background, isEnabled: true, delaySeconds: 60, now: start)
    #expect(background.cover == .blurred)
    #expect(!background.animated)
    #expect(!state.locked)
    #expect(state.leftAt == start)

    // Returning within timeout clears the blur immediately with no lingering fade-out animation.
    let resumeInactive = state.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(15))
    #expect(resumeInactive.cover == .clear)
    #expect(!resumeInactive.animated)
    #expect(!state.locked)

    let resumeActive = state.sceneChanged(
      from: .inactive, to: .active, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(15.2))
    #expect(resumeActive.cover == .clear)
    #expect(!resumeActive.animated)
    #expect(!resumeActive.shouldAutoUnlock)
    #expect(state.leftAt == nil)
  }

  @Test func directBackgroundToActiveWithinTimeoutClearsImmediately() {
    let start = Date(timeIntervalSinceReferenceDate: 2_000)
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    let background = state.sceneChanged(
      from: .active, to: .background, isEnabled: true, delaySeconds: 60, now: start)
    #expect(background.cover == .blurred)
    #expect(!background.animated)

    let active = state.sceneChanged(
      from: .background, to: .active, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(10))
    #expect(active.cover == .clear)
    #expect(!active.animated)
    #expect(!active.shouldAutoUnlock)
    #expect(!state.locked)
    #expect(state.leftAt == nil)
  }

  @Test func returningPastTimeoutLocksBeforeBecomingVisibleAndAutoUnlocksOnActive() {
    let start = Date(timeIntervalSinceReferenceDate: 3_000)
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    let background = state.sceneChanged(
      from: .active, to: .background, isEnabled: true, delaySeconds: 60, now: start)
    #expect(background.cover == .blurred)

    // Returning past timeout must lock on .background -> .inactive so no clear frame leaks.
    let resumeInactive = state.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(60))
    #expect(state.locked)
    #expect(resumeInactive.cover == .locked)
    #expect(!resumeInactive.animated)
    #expect(!resumeInactive.shouldAutoUnlock)

    let resumeActive = state.sceneChanged(
      from: .inactive, to: .active, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(60.2))
    #expect(state.locked)
    #expect(resumeActive.cover == .locked)
    #expect(!resumeActive.animated)
    #expect(resumeActive.shouldAutoUnlock)
  }

  @Test func returningPastTimeoutBetweenInactiveAndActiveStillLocks() {
    let start = Date(timeIntervalSinceReferenceDate: 4_000)
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    _ = state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 60, now: start)

    // Not yet timed out during .inactive; leftAt is preserved until .active.
    let resumeInactive = state.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(59))
    #expect(!state.locked)
    #expect(resumeInactive.cover == .clear)
    #expect(state.leftAt == start)

    // Timed out by the time the scene reaches .active.
    let resumeActive = state.sceneChanged(
      from: .inactive, to: .active, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(61))
    #expect(state.locked)
    #expect(resumeActive.cover == .locked)
    #expect(!resumeActive.animated)
    #expect(resumeActive.shouldAutoUnlock)
    #expect(state.leftAt == nil)
  }

  @Test func abortedResumeBackToBackgroundPreservesOriginalLeftAt() {
    let start = Date(timeIntervalSinceReferenceDate: 5_000)
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    _ = state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 60, now: start)
    _ = state.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(40))
    let backToBg = state.sceneChanged(
      from: .inactive, to: .background, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(45))
    #expect(backToBg.cover == .blurred)
    #expect(state.leftAt == start)

    let resume = state.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 60, now: start.addingTimeInterval(65))
    #expect(state.locked)
    #expect(resume.cover == .locked)
  }

  @Test func zeroDelayLocksImmediatelyOnBackgroundAndStaysLockedThroughResume() {
    var state = AppLockState(isEnabled: true, locked: false)
    _ = state.setGuardsMain(true)

    let background = state.sceneChanged(from: .inactive, to: .background, isEnabled: true, delaySeconds: 0)
    #expect(state.locked)
    #expect(background.cover == .locked)
    #expect(!background.animated)

    let inactive = state.sceneChanged(from: .background, to: .inactive, isEnabled: true, delaySeconds: 0)
    #expect(inactive.cover == .locked)
    #expect(!inactive.shouldAutoUnlock)

    let active = state.sceneChanged(from: .inactive, to: .active, isEnabled: true, delaySeconds: 0)
    #expect(active.cover == .locked)
    #expect(active.shouldAutoUnlock)
  }

  @Test func coldLaunchLocksAndUnlocksSmoothlyEvenWhileFaceIDSheetCloses() {
    var state = AppLockState(isEnabled: true)
    #expect(state.locked)
    #expect(state.cover == .clear)

    let mounted = state.setGuardsMain(true)
    #expect(mounted.cover == .locked)
    #expect(!mounted.animated)

    // Face ID prompt makes the scene inactive while locked; cover must stay locked.
    let faceIDSheet = state.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 0)
    #expect(faceIDSheet.cover == .locked)

    // Face ID passes while the system sheet is still dismissing (scene still inactive):
    // unlocks immediately with a smooth fade-out and never flashes blurred.
    let unlocked = state.didUnlock()
    #expect(!state.locked)
    #expect(unlocked.cover == .clear)
    #expect(unlocked.animated)

    let afterSheet = state.sceneChanged(from: .inactive, to: .active, isEnabled: true, delaySeconds: 0)
    #expect(afterSheet.cover == .clear)
    #expect(!afterSheet.animated)
  }

  @Test func declinedUnlockSuppressesAutoPromptUntilNextBackground() {
    var state = AppLockState(isEnabled: true)
    _ = state.setGuardsMain(true)

    state.didDeclineUnlock()
    #expect(!state.canUnlock(automatic: true, unlocking: false))
    #expect(state.canUnlock(automatic: false, unlocking: false))

    // Returning from Control Center while declined must not re-prompt automatically.
    _ = state.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 0)
    let active = state.sceneChanged(from: .inactive, to: .active, isEnabled: true, delaySeconds: 0)
    #expect(active.cover == .locked)
    #expect(!active.shouldAutoUnlock)

    // Leaving to background resets declined so returning prompts again.
    _ = state.sceneChanged(from: .active, to: .background, isEnabled: true, delaySeconds: 0)
    let afterBg = state.sceneChanged(from: .background, to: .active, isEnabled: true, delaySeconds: 0)
    #expect(afterBg.cover == .locked)
    #expect(afterBg.shouldAutoUnlock)
  }

  @Test func disablingAppLockClearsCoverAndLockState() {
    var state = AppLockState(isEnabled: true)
    _ = state.setGuardsMain(true)
    #expect(state.cover == .locked)

    let disabled = state.setEnabled(false)
    #expect(!state.locked)
    #expect(disabled.cover == .clear)
    #expect(!disabled.animated)

    let background = state.sceneChanged(from: .active, to: .background, isEnabled: false, delaySeconds: 0)
    #expect(background.cover == .clear)
    #expect(!state.locked)
  }

  @Test func coverAnimationPolicyOnlyAnimatesUnlocking() {
    #expect(AppLockState.shouldAnimateCoverChange(from: .locked, to: .clear, allowAnimation: true))
    #expect(!AppLockState.shouldAnimateCoverChange(from: .locked, to: .clear, allowAnimation: false))
    #expect(!AppLockState.shouldAnimateCoverChange(from: .blurred, to: .clear, allowAnimation: true))
    #expect(!AppLockState.shouldAnimateCoverChange(from: .clear, to: .blurred, allowAnimation: true))
    #expect(!AppLockState.shouldAnimateCoverChange(from: .clear, to: .locked, allowAnimation: true))
    #expect(!AppLockState.shouldAnimateCoverChange(from: .blurred, to: .locked, allowAnimation: true))
  }

  @Test func disablingProtectedFullAccessToggleRequiresAuthentication() async {
    var authCalls = 0

    // Turning on does not require authentication.
    let turnedOn = await AppLockState.resolveProtectedToggleChange(current: false, requested: true) {
      authCalls += 1
      return false
    }
    #expect(turnedOn)
    #expect(authCalls == 0)

    // Turning off requires authentication; cancellation or failure keeps the setting enabled.
    let cancelled = await AppLockState.resolveProtectedToggleChange(current: true, requested: false) {
      authCalls += 1
      return false
    }
    #expect(cancelled)
    #expect(authCalls == 1)

    // Turning off succeeds once authentication confirms.
    let confirmed = await AppLockState.resolveProtectedToggleChange(current: true, requested: false) {
      authCalls += 1
      return true
    }
    #expect(!confirmed)
    #expect(authCalls == 2)

    // No-op transitions do not prompt.
    let unchangedOn = await AppLockState.resolveProtectedToggleChange(current: true, requested: true) {
      authCalls += 1
      return false
    }
    #expect(unchangedOn)
    #expect(authCalls == 2)
  }

  @Test func approvalGateCollapsesAllowAndFullAccessIntoSinglePrompt() {
    // Neither setting enabled -> never prompts.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: false, requireBeforeFullAccess: false
      ) == .none)

    // Decline/cancel never prompts even when both settings are enabled.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: false, choosesFullAccess: false, requireBeforeAllowing: true, requireBeforeFullAccess: true
      ) == .none)

    // Only full-access lock enabled -> still gates actions choosing Full access.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: false, requireBeforeFullAccess: true
      ) == .fullAccess)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: false, choosesFullAccess: true, requireBeforeAllowing: false, requireBeforeFullAccess: true
      ) == .fullAccess)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: false, requireBeforeAllowing: false, requireBeforeFullAccess: true
      ) == .none)

    // Only allow lock enabled -> gates allowing actions.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: true, requireBeforeFullAccess: false
      ) == .allow)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: false, choosesFullAccess: true, requireBeforeAllowing: true, requireBeforeFullAccess: false
      ) == .none)

    // Both locks enabled -> collapses to a single `.fullAccess` prompt (never prompts twice).
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: true, requireBeforeFullAccess: true
      ) == .fullAccess)
  }

  @Test func detectsFullAccessOnBotAndRoutineChangeEntries() {
    let fullBot = BotChangeEntry(
      id: "bc1",
      action: .create,
      bot: .init(
        name: "Dev", handle: "dev",
        grants: [.project(hostId: nil, hostName: "Mac", path: "/repo", name: "repo", level: .full)]))
    #expect(fullBot.grantsFullAccess)

    let commandsBot = BotChangeEntry(
      id: "bc2",
      action: .update,
      bot: .init(
        name: "Dev", handle: "dev",
        grants: [.project(hostId: nil, hostName: "Mac", path: "/repo", name: "repo", level: .commands)]))
    #expect(!commandsBot.grantsFullAccess)

    let deletingFullBot = BotChangeEntry(
      id: "bc3",
      action: .delete,
      bot: fullBot.bot)
    #expect(!deletingFullBot.grantsFullAccess)

    let sshExecGrant = BotGrant.ssh(serverId: "srv-prod", name: "prod", level: .exec)
    let sshReadGrant = BotGrant.ssh(serverId: "srv-prod", name: "prod", level: .read)
    #expect(sshExecGrant.isFullAccess)
    #expect(!sshReadGrant.isFullAccess)

    let sshExecBot = BotChangeEntry(
      id: "bc-ssh-exec",
      action: .update,
      bot: .init(name: "Ops", handle: "ops", grants: [sshExecGrant]))
    #expect(sshExecBot.grantsFullAccess)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: sshExecBot.grantsFullAccess,
        requireBeforeAllowing: false, requireBeforeFullAccess: true
      ) == .fullAccess)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: sshExecBot.grantsFullAccess,
        requireBeforeAllowing: false, requireBeforeFullAccess: false
      ) == .none)

    let sshReadBot = BotChangeEntry(
      id: "bc-ssh-read",
      action: .update,
      bot: .init(name: "Ops", handle: "ops", grants: [sshReadGrant]))
    #expect(!sshReadBot.grantsFullAccess)

    let deletingSshExecBot = BotChangeEntry(
      id: "bc-ssh-del",
      action: .delete,
      bot: sshExecBot.bot)
    #expect(!deletingSshExecBot.grantsFullAccess)

    let fullRoutine = RoutineChangeEntry(
      id: "rc1",
      action: .create,
      routine: .init(name: "Nightly", permissionMode: .fullAccess))
    #expect(fullRoutine.grantsFullAccess)

    let askRoutine = RoutineChangeEntry(
      id: "rc2",
      action: .update,
      routine: .init(name: "Nightly", permissionMode: .ask))
    #expect(!askRoutine.grantsFullAccess)

    let deletingFullRoutine = RoutineChangeEntry(
      id: "rc3",
      action: .delete,
      routine: fullRoutine.routine)
    #expect(!deletingFullRoutine.grantsFullAccess)
  }

  @Test func blocksExternalQuestionTextReplyWhenAppLockOrAllowLockIsEnabled() {
    #expect(!AppLockState.blocksExternalQuestionTextReply(appLockEnabled: false, requireBeforeAllowing: false))
    #expect(AppLockState.blocksExternalQuestionTextReply(appLockEnabled: true, requireBeforeAllowing: false))
    #expect(AppLockState.blocksExternalQuestionTextReply(appLockEnabled: false, requireBeforeAllowing: true))
    #expect(AppLockState.blocksExternalQuestionTextReply(appLockEnabled: true, requireBeforeAllowing: true))
  }

  @Test func increasingAppLockDelayRequiresAuthentication() async {
    var authCalls = 0

    // Loosening the delay (0s -> 15m) prompts; failure or cancel keeps the tighter delay.
    let rejected = await AppLockState.resolveProtectedDelayChange(current: 0, requested: 900) {
      authCalls += 1
      return false
    }
    #expect(rejected == 0)
    #expect(authCalls == 1)

    // Loosening succeeds once authentication confirms.
    let confirmed = await AppLockState.resolveProtectedDelayChange(current: 0, requested: 900) {
      authCalls += 1
      return true
    }
    #expect(confirmed == 900)
    #expect(authCalls == 2)

    // Tightening the delay (15m -> 1m -> immediately) never prompts.
    let tightened = await AppLockState.resolveProtectedDelayChange(current: 900, requested: 60) {
      authCalls += 1
      return false
    }
    #expect(tightened == 60)
    #expect(authCalls == 2)

    let immediate = await AppLockState.resolveProtectedDelayChange(current: 60, requested: 0) {
      authCalls += 1
      return false
    }
    #expect(immediate == 0)
    #expect(authCalls == 2)

    // Choosing the current delay does not prompt.
    let unchanged = await AppLockState.resolveProtectedDelayChange(current: 60, requested: 60) {
      authCalls += 1
      return false
    }
    #expect(unchanged == 60)
    #expect(authCalls == 2)
  }

  @Test func hidesExternalShortcutDetailsOnlyWhenAppLockIsEnabled() {
    #expect(!AppLockState.hidesExternalShortcutDetails(appLockEnabled: false, requireBeforeAllowing: false))
    #expect(!AppLockState.hidesExternalShortcutDetails(appLockEnabled: false, requireBeforeAllowing: true))
    #expect(AppLockState.hidesExternalShortcutDetails(appLockEnabled: true, requireBeforeAllowing: false))
    #expect(AppLockState.hidesExternalShortcutDetails(appLockEnabled: true, requireBeforeAllowing: true))
  }

  @Test func lockedShortcutDialogReportsOnlyCountsInEnglishAndChinese() async {
    await ShownLanguageTestGate.withLanguage("en") {
      let oneBoth = AppLockState.lockedShortcutDialog(needs: 1, running: 2)
      #expect(oneBoth == "1 needs you, and 2 working. Unlock Yuyu Code to see details.")
      #expect(!oneBoth.contains("Kettu"))

      let manyBoth = AppLockState.lockedShortcutDialog(needs: 3, running: 4)
      #expect(manyBoth == "3 need you, and 4 working. Unlock Yuyu Code to see details.")

      let oneOnly = AppLockState.lockedShortcutDialog(needs: 1, running: 0)
      #expect(oneOnly == "1 needs you. Unlock Yuyu Code to see details.")

      let manyOnly = AppLockState.lockedShortcutDialog(needs: 2, running: 0)
      #expect(manyOnly == "2 need you. Unlock Yuyu Code to see details.")

      let workingOnly = AppLockState.lockedShortcutDialog(needs: 0, running: 3)
      #expect(workingOnly == "3 working. Nothing needs you.")

      let quiet = AppLockState.lockedShortcutDialog(needs: 0, running: 0)
      #expect(quiet == "Nothing needs you and nothing is working.")
    }

    await ShownLanguageTestGate.withLanguage("zh-Hans") {
      let oneBoth = AppLockState.lockedShortcutDialog(needs: 1, running: 2)
      #expect(oneBoth.contains("1"))
      #expect(oneBoth.contains("2"))
      #expect(oneBoth.contains("鱼鱼 Code"))
      #expect(!oneBoth.contains("Kettu"))

      let manyBoth = AppLockState.lockedShortcutDialog(needs: 3, running: 4)
      #expect(manyBoth.contains("3"))
      #expect(manyBoth.contains("4"))
      #expect(manyBoth.contains("鱼鱼 Code"))

      let oneOnly = AppLockState.lockedShortcutDialog(needs: 1, running: 0)
      #expect(oneOnly.contains("1"))
      #expect(oneOnly.contains("鱼鱼 Code"))

      let manyOnly = AppLockState.lockedShortcutDialog(needs: 2, running: 0)
      #expect(manyOnly.contains("2"))
      #expect(manyOnly.contains("鱼鱼 Code"))

      let workingOnly = AppLockState.lockedShortcutDialog(needs: 0, running: 3)
      #expect(workingOnly.contains("3"))

      let quiet = AppLockState.lockedShortcutDialog(needs: 0, running: 0)
      #expect(!quiet.isEmpty)
    }
  }

  @Test func looseningHostToggleRequiresFullAccessVerificationOnlyInPermissiveDirection() {
    // Strict permissions: turning off loosens (requires verification), turning on tightens.
    #expect(
      AppLockState.requiresFullAccessVerificationForToggle(current: true, requested: false, permissiveValue: false))
    #expect(
      !AppLockState.requiresFullAccessVerificationForToggle(current: false, requested: true, permissiveValue: false))
    #expect(
      !AppLockState.requiresFullAccessVerificationForToggle(current: false, requested: false, permissiveValue: false))

    // Computer use and agent password typing: turning on loosens, turning off tightens.
    #expect(
      AppLockState.requiresFullAccessVerificationForToggle(current: false, requested: true, permissiveValue: true))
    #expect(
      !AppLockState.requiresFullAccessVerificationForToggle(current: true, requested: false, permissiveValue: true))
    #expect(
      !AppLockState.requiresFullAccessVerificationForToggle(current: true, requested: true, permissiveValue: true))
  }

  @Test func sshExecApprovalUsesFullAccessGateWhileReadAndDeclineSkipIt() {
    // Only full-access lock enabled: exec triggers .fullAccess, read and decline stay .none.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: false, requireBeforeFullAccess: true)
        == .fullAccess)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: false, requireBeforeAllowing: false, requireBeforeFullAccess: true)
        == .none)
    #expect(
      AppLockState.requiredApprovalGate(
        allows: false, choosesFullAccess: false, requireBeforeAllowing: true, requireBeforeFullAccess: true)
        == .none)
    // Neither setting enabled: no extra prompt even for exec.
    #expect(
      AppLockState.requiredApprovalGate(
        allows: true, choosesFullAccess: true, requireBeforeAllowing: false, requireBeforeFullAccess: false)
        == .none)
  }

  @Test func disablingAppLockRequiresConfirmedBiometricOutcome() {
    #expect(AppLockState.canDisable(confirmation: .confirmed))
    #expect(!AppLockState.canDisable(confirmation: .cancelled))
    #expect(!AppLockState.canDisable(confirmation: .failed("Biometry failed")))
  }

  @Test func multiSceneLocksAndCoversEveryConnectedWindowAndNewlyConnectedWindow() {
    var coordinator = MultiSceneAppLockState<String>(isEnabled: true, locked: false)
    _ = coordinator.setGuardsMain(true)
    _ = coordinator.connect(scene: "w1", phase: .active, isEnabled: true, delaySeconds: 0)
    _ = coordinator.connect(scene: "w2", phase: .active, isEnabled: true, delaySeconds: 0)
    #expect(coordinator.coversByScene == ["w1": .clear, "w2": .clear])

    // Both Split View windows leave for the background: w1 blurs first so its App Switcher
    // snapshot stays private, then once both are backgrounded the app locks and covers both.
    _ = coordinator.scenePhaseChanged(scene: "w1", to: .inactive, isEnabled: true, delaySeconds: 0)
    _ = coordinator.scenePhaseChanged(scene: "w2", to: .inactive, isEnabled: true, delaySeconds: 0)
    let firstBackground = coordinator.scenePhaseChanged(scene: "w1", to: .background, isEnabled: true, delaySeconds: 0)
    #expect(firstBackground.coversByScene == ["w1": .blurred, "w2": .clear])
    #expect(!coordinator.lock.locked)

    let bothBackground = coordinator.scenePhaseChanged(scene: "w2", to: .background, isEnabled: true, delaySeconds: 0)
    #expect(coordinator.lock.locked)
    #expect(bothBackground.coversByScene == ["w1": .locked, "w2": .locked])
    #expect(!bothBackground.animated)

    // Returning both windows keeps both locked and triggers auto-unlock once on the first active
    // scene without letting the second scene cancel or suppress the prompt.
    _ = coordinator.scenePhaseChanged(scene: "w1", to: .inactive, isEnabled: true, delaySeconds: 0)
    _ = coordinator.scenePhaseChanged(scene: "w2", to: .inactive, isEnabled: true, delaySeconds: 0)
    let firstActive = coordinator.scenePhaseChanged(scene: "w1", to: .active, isEnabled: true, delaySeconds: 0)
    #expect(firstActive.coversByScene == ["w1": .locked, "w2": .locked])
    #expect(firstActive.shouldAutoUnlock)

    let secondActive = coordinator.scenePhaseChanged(scene: "w2", to: .active, isEnabled: true, delaySeconds: 0)
    #expect(secondActive.coversByScene == ["w1": .locked, "w2": .locked])
    #expect(!secondActive.shouldAutoUnlock)

    // Opening a third window while locked immediately attaches a locked cover to it too.
    let thirdConnected = coordinator.connect(scene: "w3", phase: .inactive, isEnabled: true, delaySeconds: 0)
    #expect(thirdConnected.coversByScene == ["w1": .locked, "w2": .locked, "w3": .locked])
    #expect(!thirdConnected.animated)

    // Unlocking clears all connected scenes smoothly together.
    let unlocked = coordinator.didUnlock()
    #expect(!coordinator.lock.locked)
    #expect(unlocked.coversByScene == ["w1": .clear, "w2": .clear, "w3": .clear])
    #expect(unlocked.animated)
  }

  @Test func closingOneCoveredSceneKeepsRemainingSceneCoveredAndResponsive() {
    var coordinator = MultiSceneAppLockState<String>(isEnabled: true, locked: true)
    _ = coordinator.connect(scene: "w1", phase: .active, isEnabled: true, delaySeconds: 0)
    _ = coordinator.connect(scene: "w2", phase: .active, isEnabled: true, delaySeconds: 0)
    let mounted = coordinator.setGuardsMain(true)
    #expect(mounted.coversByScene == ["w1": .locked, "w2": .locked])

    // Closing w1 removes only w1; w2 remains tracked and covered.
    let closedFirst = coordinator.disconnect(scene: "w1", isEnabled: true, delaySeconds: 0)
    #expect(closedFirst.removedScenes == ["w1"])
    #expect(closedFirst.coversByScene == ["w2": .locked])
    #expect(coordinator.lock.locked)

    // Subsequent unlock, background, and foreground events continue covering w2 cleanly.
    let unlocked = coordinator.didUnlock()
    #expect(unlocked.coversByScene == ["w2": .clear])
    #expect(unlocked.animated)

    let reBackground = coordinator.scenePhaseChanged(scene: "w2", to: .background, isEnabled: true, delaySeconds: 0)
    #expect(coordinator.lock.locked)
    #expect(reBackground.coversByScene == ["w2": .locked])

    let reForeground = coordinator.scenePhaseChanged(scene: "w2", to: .active, isEnabled: true, delaySeconds: 0)
    #expect(reForeground.coversByScene == ["w2": .locked])
    #expect(reForeground.shouldAutoUnlock)
  }

  @Test func closingActiveSceneWhileAnotherRemainsActiveDoesNotLockRemainingWindow() {
    var coordinator = MultiSceneAppLockState<String>(isEnabled: true, locked: false)
    _ = coordinator.setGuardsMain(true)
    _ = coordinator.connect(scene: "w1", phase: .active, isEnabled: true, delaySeconds: 0)
    _ = coordinator.connect(scene: "w2", phase: .active, isEnabled: true, delaySeconds: 0)

    // User closes w1 while still working in w2: w1 blurs on background then disconnects, while w2
    // stays clear and unlocked.
    let w1Bg = coordinator.scenePhaseChanged(scene: "w1", to: .background, isEnabled: true, delaySeconds: 0)
    #expect(!coordinator.lock.locked)
    #expect(w1Bg.coversByScene == ["w1": .blurred, "w2": .clear])

    let w1Closed = coordinator.disconnect(scene: "w1", isEnabled: true, delaySeconds: 0)
    #expect(!coordinator.lock.locked)
    #expect(w1Closed.removedScenes == ["w1"])
    #expect(w1Closed.coversByScene == ["w2": .clear])
    #expect(coordinator.aggregatePhase == .active)
  }

  @Test func closingLastActiveSceneWhileSecondIsBackgroundedEngagesAppLock() {
    var coordinator = MultiSceneAppLockState<String>(isEnabled: true, locked: false)
    _ = coordinator.setGuardsMain(true)
    _ = coordinator.connect(scene: "w1", phase: .active, isEnabled: true, delaySeconds: 0)
    _ = coordinator.connect(scene: "w2", phase: .background, isEnabled: true, delaySeconds: 0)
    #expect(coordinator.coversByScene == ["w1": .clear, "w2": .blurred])

    // Closing the only active scene drops the aggregate phase to .background and locks w2.
    let w1Closed = coordinator.disconnect(scene: "w1", isEnabled: true, delaySeconds: 0)
    #expect(coordinator.lock.locked)
    #expect(w1Closed.removedScenes == ["w1"])
    #expect(w1Closed.coversByScene == ["w2": .locked])
    #expect(coordinator.aggregatePhase == .background)
  }

  @Test func reconcileRegistersNewScenesAndPrunesVanishedScenes() {
    var coordinator = MultiSceneAppLockState<String>(isEnabled: true, locked: true)
    _ = coordinator.setGuardsMain(true)

    let initial = coordinator.reconcile(
      connectedScenes: ["w1": .inactive, "w2": .inactive],
      isEnabled: true,
      delaySeconds: 0
    )
    #expect(initial.coversByScene == ["w1": .locked, "w2": .locked])
    #expect(initial.removedScenes.isEmpty)

    // If w1 vanished without a disconnect notification and w3 appeared, reconcile updates both.
    let synced = coordinator.reconcile(
      connectedScenes: ["w2": .active, "w3": .inactive],
      isEnabled: true,
      delaySeconds: 0
    )
    #expect(synced.removedScenes == ["w1"])
    #expect(synced.coversByScene == ["w2": .locked, "w3": .locked])
  }

  @Test func backgroundIntentGatingRequiresConfirmationUnlessUnlockedInForeground() {
    // Disabled App Lock never requires extra confirmation.
    #expect(!AppLockState.backgroundIntentRequiresConfirmation(isEnabled: false, state: nil))
    let lockedState = AppLockState(isEnabled: true, locked: true)
    #expect(!AppLockState.backgroundIntentRequiresConfirmation(isEnabled: false, state: lockedState))

    // Cold background wake (app == nil) with App Lock enabled must require confirmation.
    #expect(AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: nil))

    // Welcome/unmounted main UI with App Lock enabled must require confirmation.
    let unmountedUnlocked = AppLockState(isEnabled: true, locked: false)
    #expect(AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: unmountedUnlocked))

    // Locked foreground or background state must require confirmation.
    var lockedMain = AppLockState(isEnabled: true, locked: true)
    _ = lockedMain.setGuardsMain(true)
    #expect(AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: lockedMain))

    // Unlocked but backgrounded (even within a positive lock delay) must require confirmation.
    let start = Date(timeIntervalSinceReferenceDate: 10_000)
    var backgroundedWithDelay = AppLockState(isEnabled: true, locked: false)
    _ = backgroundedWithDelay.setGuardsMain(true)
    _ = backgroundedWithDelay.sceneChanged(
      from: .active, to: .background, isEnabled: true, delaySeconds: 300, now: start)
    #expect(!backgroundedWithDelay.locked)
    #expect(AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: backgroundedWithDelay))

    // Mid-resume with pending leftAt must still require confirmation.
    _ = backgroundedWithDelay.sceneChanged(
      from: .background, to: .inactive, isEnabled: true, delaySeconds: 300, now: start.addingTimeInterval(10))
    #expect(backgroundedWithDelay.leftAt != nil)
    #expect(AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: backgroundedWithDelay))

    // Actively unlocked in foreground (or transient Siri .inactive overlay with no pending leave)
    // does not double-prompt.
    var unlockedActive = AppLockState(isEnabled: true, locked: false)
    _ = unlockedActive.setGuardsMain(true)
    #expect(!AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: unlockedActive))

    _ = unlockedActive.sceneChanged(from: .active, to: .inactive, isEnabled: true, delaySeconds: 0)
    #expect(!AppLockState.backgroundIntentRequiresConfirmation(isEnabled: true, state: unlockedActive))
  }

  @Test func performBackgroundIntentBlocksActionWhenCancelledOrFailedAndRunsWhenConfirmed() async throws {
    // Cold wake (state == nil), App Lock enabled, cancelled -> throws .locked and never runs action.
    var ranOnCancel = false
    var confirmCalls = 0
    await #expect(throws: AppLockState.IntentError.locked) {
      try await AppLockState.performBackgroundIntent(
        isEnabled: true,
        state: nil,
        confirm: {
          confirmCalls += 1
          return .cancelled
        },
        action: {
          ranOnCancel = true
          return "secret"
        }
      )
    }
    #expect(confirmCalls == 1)
    #expect(!ranOnCancel)

    // Cold wake, App Lock enabled, biometric failure (e.g. non-interactive automation) -> fails closed.
    var ranOnFailure = false
    await #expect(throws: AppLockState.IntentError.locked) {
      try await AppLockState.performBackgroundIntent(
        isEnabled: true,
        state: nil,
        confirm: { .failed("Interaction is not allowed.") },
        action: {
          ranOnFailure = true
          return "secret"
        }
      )
    }
    #expect(!ranOnFailure)

    // Cold wake, App Lock enabled, confirmed -> executes action and returns its result.
    var ranOnConfirm = false
    let result = try await AppLockState.performBackgroundIntent(
      isEnabled: true,
      state: nil,
      confirm: { .confirmed },
      action: {
        ranOnConfirm = true
        return "allowed"
      }
    )
    #expect(ranOnConfirm)
    #expect(result == "allowed")

    // App Lock disabled -> executes directly without invoking confirm.
    var confirmedWhenDisabled = false
    let directResult = try await AppLockState.performBackgroundIntent(
      isEnabled: false,
      state: nil,
      confirm: {
        confirmedWhenDisabled = true
        return .cancelled
      },
      action: { "open" }
    )
    #expect(!confirmedWhenDisabled)
    #expect(directResult == "open")
  }
}
