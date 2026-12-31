// Renderer store for company server instances, per-instance account sessions, and active policy.

import { create } from 'zustand'
import {
  allowsPagePublishing,
  OFFICIAL_INSTANCE_ID,
  type EffectiveInstancePolicy,
  type FailedSignIn,
  type InstanceAccountSession,
  type InstancesSnapshot,
  type SavedInstanceRecord,
} from '@shared/instances'
import type { ToastId } from '@renderer/components/affect/toaster'
import { dismissToast, showToast } from '@renderer/components/ui/toast'
import { failedSignInText } from '@renderer/features/team/server-sign-in'
import { teamText, type TeamTextKey } from '@renderer/features/team/team-i18n'

interface InstancesStore {
  snapshot: InstancesSnapshot | null
  loaded: boolean
  checkingInstanceId: string | null
  /** Increments on each active server switch so sidebar content can gently fade in. */
  switchEpoch: number
}

const DEFAULT_POLICY: EffectiveInstancePolicy = {
  allowPersonalSpace: true,
  allowPublicEgress: true,
  allowPublicUpdates: true,
  allowOfficialMarketplace: true,
  allowOfficialRelay: true,
  allowCloudSync: true,
  allowPublicSharing: true,
  allowExternalAvatars: true,
  allowSiteIcons: true,
  allowNativePluginDownloads: true,
  minimumClientVersion: '0.0.0',
  allowedModelEndpoints: null,
  allowedGitHosts: null,
  retentionDays: null,
  managedLocked: false,
  lockedInstanceOrigin: null,
  lockedInstanceId: null,
  blockedReason: null,
  unsupportedCapabilities: [],
  requiredMinimumVersion: null,
}

export const useInstancesStore = create<InstancesStore>()(() => ({
  snapshot: null,
  loaded: false,
  checkingInstanceId: null,
  switchEpoch: 0,
}))

let initialized = false

export function applyInstancesSnapshot(snapshot: InstancesSnapshot): void {
  // Both direct removal and removal with a choice of task copies publish this snapshot.
  const before = useInstancesStore.getState().snapshot?.pendingServerCleanups ?? 0
  if ((snapshot.pendingServerCleanups ?? 0) > before) {
    showFailure('teamInstances.info.cleanupPending')
  }
  useInstancesStore.setState((prev) => ({
    snapshot,
    loaded: true,
    switchEpoch:
      prev.snapshot && prev.snapshot.activeInstanceId !== snapshot.activeInstanceId
        ? prev.switchEpoch + 1
        : prev.switchEpoch,
  }))
}

/** Whether a sign-in the app keeps going has no access for now, whatever its page says. */
function isWaiting(session: InstanceAccountSession | undefined): boolean {
  return session?.sessionEndsAt != null && session.failure !== null
}

/** Loads initial instances snapshot and subscribes to main/web updates. */
export async function initInstances(): Promise<void> {
  const api = window.kettu?.instances
  if (!api) {
    useInstancesStore.setState({ loaded: true })
    return
  }
  if (!initialized) {
    initialized = true
    api.onChanged((snapshot) => {
      applyInstancesSnapshot(snapshot)
    })
    api.onSignInFailed?.((failed) => {
      // The browser said to come back here for the reason, and until then nobody is looking.
      if (document.hasFocus()) showFailedSignIn(failed)
      else window.addEventListener('focus', () => showFailedSignIn(failed), { once: true })
    })
    const recheck = () => {
      const snap = useInstancesStore.getState().snapshot
      for (const session of Object.values(snap?.accounts ?? {})) {
        const { instanceId } = session
        const isActive = instanceId === snap?.activeInstanceId && session.state === 'signed-in'
        if (isActive || isWaiting(session)) void checkInstanceSession(instanceId, { quiet: true })
      }
    }
    window.addEventListener('focus', recheck)
    window.addEventListener('online', recheck)
  }
  try {
    const snapshot = await api.snapshot()
    applyInstancesSnapshot(snapshot)
  } catch (error) {
    console.warn('Could not read server instances snapshot', error)
    useInstancesStore.setState({ loaded: true })
  }
}

let failureToast: ToastId | null = null

function clearFailure(): void {
  if (failureToast !== null) dismissToast(failureToast)
  failureToast = null
}

function showFailure(title: TeamTextKey, body?: TeamTextKey): void {
  failureToast = showToast(teamText(title), undefined, {
    tone: 'warning',
    ...(body && { description: teamText(body) }),
  })
}

function showFailedSignIn({ instanceId, ...failed }: FailedSignIn): void {
  const { snapshot } = useInstancesStore.getState()
  const instance = snapshot?.instances.find((item) => item.id === instanceId)
  const session = snapshot?.accounts[instanceId]
  if (!snapshot || !instance || !session) return
  const tried = { ...session, ...failed }
  const problem = failedSignInText(teamText, instance, tried, snapshot.clientVersion)
  if (!problem) return
  // The user may have waited for the server and looked away.
  failureToast = showToast(problem.title, undefined, {
    tone: 'warning',
    description: problem.body,
    duration: 8000,
  })
}

/**
 * Switches active space between official/personal and a saved company server. Returns whether it
 * did, and tells the user when it did not. The main process rejects the call, and changes nothing,
 * when this computer cannot save the switch.
 */
export async function switchActiveInstance(targetId: string): Promise<boolean> {
  const api = window.kettu?.instances
  if (!api) return false
  clearFailure()
  try {
    const result = await api.switchInstance(targetId)
    if (result.ok) applyInstancesSnapshot(result.snapshot)
    else showFailure('teamInstances.switcher.switchFailed')
    return result.ok
  } catch (error) {
    console.warn('Could not switch servers', error)
    showFailure('teamInstances.switcher.switchFailed', 'teamInstances.common.notSaved')
    return false
  }
}

/** `quiet` keeps the page as it is until there is an answer, for a check nobody asked for. */
export async function checkInstanceSession(
  instanceId: string,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  if (!quiet) useInstancesStore.setState({ checkingInstanceId: instanceId })
  try {
    const snap = await api.checkSession(instanceId)
    applyInstancesSnapshot(snap)
  } catch (error) {
    console.warn('Could not check server session', error)
  } finally {
    if (!quiet) {
      useInstancesStore.setState((s) =>
        s.checkingInstanceId === instanceId ? { checkingInstanceId: null } : s,
      )
    }
  }
}

/** For a user who asks again: a sign-in that waits between two tries does not make them wait too. */
export async function retryInstanceAccess(instanceId: string): Promise<void> {
  const session = useInstancesStore.getState().snapshot?.accounts[instanceId]
  if (isWaiting(session)) await checkInstanceSession(instanceId, { quiet: true })
}

/**
 * Opens the browser. When it was not opened, a page says why from the session, which it cannot while
 * a sign-in from before still holds: a toast does then, as when the browser brings nothing back.
 * `toast`: also otherwise, for a place that shows nothing of it.
 */
export async function signInInstance(
  instanceId: string,
  { toast = false }: { toast?: boolean } = {},
): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  clearFailure()
  try {
    const { snapshot, notStarted } = await api.signIn(instanceId)
    applyInstancesSnapshot(snapshot)
    const shown = snapshot.accounts[instanceId]?.failure === notStarted
    if (notStarted && (toast || !shown)) showFailedSignIn({ instanceId, failure: notStarted })
  } catch (error) {
    console.warn('Could not start server sign-in', error)
  }
}

export async function cancelInstanceSignIn(instanceId: string): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  try {
    const snap = await api.cancelSignIn(instanceId)
    applyInstancesSnapshot(snap)
  } catch (error) {
    console.warn('Could not cancel server sign-in', error)
  }
}

export async function signOutInstance(instanceId: string): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  try {
    const snap = await api.signOut(instanceId)
    applyInstancesSnapshot(snap)
  } catch (error) {
    console.warn('Could not sign out of server', error)
  }
}

export async function removeSavedInstance(
  instanceId: string,
  myAccountId: string | null,
): Promise<boolean> {
  const api = window.kettu?.instances
  if (!api) return false
  clearFailure()
  try {
    const res = await api.removeInstance(instanceId, myAccountId)
    applyInstancesSnapshot(res.snapshot)
    if (res.code === 'account-changed') showFailure('teamInstances.info.removeAccountChanged')
    else if (!res.ok) showFailure('teamInstances.info.removeFailed')
    return res.ok
  } catch (error) {
    console.warn('Could not remove server', error)
    showFailure('teamInstances.info.removeFailed', 'teamInstances.common.notSaved')
    return false
  }
}

export function selectActiveCompanyInstance(
  snapshot: InstancesSnapshot | null,
): SavedInstanceRecord | null {
  if (!snapshot || snapshot.activeInstanceId === OFFICIAL_INSTANCE_ID) return null
  return snapshot.instances.find((item) => item.id === snapshot.activeInstanceId) ?? null
}

export function useActiveCompanyInstance(): SavedInstanceRecord | null {
  return useInstancesStore((s) => selectActiveCompanyInstance(s.snapshot))
}

export function useActiveInstanceSession(): InstanceAccountSession | null {
  return useInstancesStore((s) => {
    const snap = s.snapshot
    if (!snap || snap.activeInstanceId === OFFICIAL_INSTANCE_ID) return null
    return snap.accounts[snap.activeInstanceId] ?? null
  })
}

export function useEffectiveInstancePolicy(): EffectiveInstancePolicy {
  return useInstancesStore((s) => s.snapshot?.effectivePolicy ?? DEFAULT_POLICY)
}

export function useIsPrivateInstance(): boolean {
  return useInstancesStore((s) => !(s.snapshot?.effectivePolicy.allowPublicEgress ?? true))
}

export function usePagePublishing(): boolean {
  return useInstancesStore((s) => allowsPagePublishing(s.snapshot))
}
