// Renderer store for company server instances, per-instance account sessions, and active policy.

import { create } from 'zustand'
import {
  OFFICIAL_INSTANCE_ID,
  type EffectiveInstancePolicy,
  type InstanceAccountSession,
  type InstancesSnapshot,
  type SavedInstanceRecord,
  type SwitchInstanceResult,
} from '@shared/instances'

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
  allowedModelEndpoints: [],
  allowedGitHosts: [],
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
  useInstancesStore.setState((prev) => ({
    snapshot,
    loaded: true,
    switchEpoch:
      prev.snapshot && prev.snapshot.activeInstanceId !== snapshot.activeInstanceId
        ? prev.switchEpoch + 1
        : prev.switchEpoch,
  }))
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
    const recheckActive = () => {
      const snap = useInstancesStore.getState().snapshot
      if (!snap || snap.activeInstanceId === OFFICIAL_INSTANCE_ID) return
      const session = snap.accounts[snap.activeInstanceId]
      if (session?.state === 'signed-in') {
        void checkInstanceSession(snap.activeInstanceId)
      }
    }
    window.addEventListener('focus', recheckActive)
    window.addEventListener('online', recheckActive)
  }
  try {
    const snapshot = await api.snapshot()
    applyInstancesSnapshot(snapshot)
  } catch (error) {
    console.warn('Could not read server instances snapshot', error)
    useInstancesStore.setState({ loaded: true })
  }
}

/** Switches active space between official/personal and a saved company server. */
export async function switchActiveInstance(targetId: string): Promise<SwitchInstanceResult> {
  const api = window.kettu?.instances
  if (!api) return { ok: false, code: 'not-found' }
  try {
    const result = await api.switchInstance(targetId)
    if (result.ok) {
      applyInstancesSnapshot(result.snapshot)
    }
    return result
  } catch {
    return { ok: false, code: 'policy-blocked' }
  }
}

export async function checkInstanceSession(instanceId: string): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  useInstancesStore.setState({ checkingInstanceId: instanceId })
  try {
    const snap = await api.checkSession(instanceId)
    applyInstancesSnapshot(snap)
  } catch (error) {
    console.warn('Could not check server session', error)
  } finally {
    useInstancesStore.setState((s) =>
      s.checkingInstanceId === instanceId ? { checkingInstanceId: null } : s,
    )
  }
}

export async function signInInstance(instanceId: string): Promise<void> {
  const api = window.kettu?.instances
  if (!api) return
  try {
    const snap = await api.signIn(instanceId)
    applyInstancesSnapshot(snap)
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

export async function removeSavedInstance(instanceId: string): Promise<boolean> {
  const api = window.kettu?.instances
  if (!api) return false
  try {
    const res = await api.removeInstance(instanceId)
    applyInstancesSnapshot(res.snapshot)
    return res.ok
  } catch (error) {
    console.warn('Could not remove server', error)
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
