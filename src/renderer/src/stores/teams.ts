// Renderer store for teams, device approvals, recovery, local repo bindings, and resources.

import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { OFFICIAL_INSTANCE_ID } from '@shared/instances'
import type {
  TeamActionResult,
  TeamDetailSnapshot,
  TeamsSnapshot,
  TeamSummary,
} from '@shared/teams'
import { toast } from '@renderer/components/ui/toast'
import { teamWorkspaceText } from '@renderer/features/team/team-i18n'
import { errorMessage } from '@renderer/lib/host'
import { isPageHidden } from '@renderer/lib/page-visibility'
import { useAccountStore } from './account'
import { retryInstanceAccess, useInstancesStore } from './instances'
import { placeNewSession, useViewStore } from './view'

const EMPTY_TEAMS: TeamSummary[] = []

type ChosenTeam = Pick<TeamSummary, 'teamId' | 'instanceId' | 'name'>
type TeamFailure = Pick<Extract<TeamActionResult, { ok: false }>, 'code' | 'retryAfterMs'>

interface TeamsStore {
  snapshot: TeamsSnapshot | null
  loaded: boolean
  syncing: boolean
  error: string | null
  /** Increments on each active team change so sidebar and pages fade cleanly. */
  switchEpoch: number
  /** The chosen team while nothing of it was ever read; `failure` is null during a read. */
  opening: (ChosenTeam & { failure: TeamFailure | null }) | null
}

export const useTeamsStore = create<TeamsStore>()(() => ({
  snapshot: null,
  loaded: false,
  syncing: false,
  error: null,
  switchEpoch: 0,
  opening: null,
}))

let unsubscribe: (() => void) | undefined
let generation = 0
let hostedAccount: string | undefined
let selection = 0
/** The team main last named as the active one. */
let confirmed: string | null = null
/** The team shown as the active one before main has answered; undefined while none is. */
let wanted: string | null | undefined
/** What the user chose last, null for no team, while the history shows another; else undefined. */
let chosen: string | null | undefined

export function resetTeams(id?: string): void {
  generation++
  selection++
  confirmed = null
  wanted = undefined
  chosen = undefined
  hostedAccount = id
  unsubscribe?.()
  unsubscribe = undefined
  useTeamsStore.setState(useTeamsStore.getInitialState())
}

/** Whether anything of a team can show: what was read or saved of it, or this computer's request. */
export function isTeamRead(detail: TeamDetailSnapshot | undefined): detail is TeamDetailSnapshot {
  if (!detail) return false
  const { summary, members, projects, invites, devices } = detail
  // A browser shows the lists that came even when another did not.
  if (members.length || projects.length || invites.length || devices.length) return true
  return !(
    summary.connection === 'offline' &&
    summary.syncedAt === null &&
    (summary.myDeviceStatus === 'pending-enroll' || summary.myDeviceStatus === 'browser') &&
    summary.lockState.level === 'none' &&
    !summary.updateRequired &&
    !summary.pendingRecovery
  )
}

/** Whether the main area is still on a page of this team. */
function isOnTeam(teamId: string): boolean {
  const { main } = useViewStore.getState()
  return 'teamId' in main && main.teamId === teamId
}

function isSignedOut(instanceId: string): boolean {
  const session =
    instanceId === OFFICIAL_INSTANCE_ID
      ? useAccountStore.getState().status
      : useInstancesStore.getState().snapshot?.accounts[instanceId]
  return session?.state === 'signed-out'
}

/** Gives up a team that can no longer be read, for this computer. Settings stays open over it. */
function leaveOpening(teamId: string, gone: boolean): void {
  const shown = isOnTeam(teamId)
  void selectActiveTeam(null, true)
  if (!shown) return
  placeNewSession(null, null)
  if (gone) {
    toast(teamWorkspaceText('teamWorkspace.errors.not_found'), undefined, { tone: 'warning' })
  }
}

/** Shows `teamId` as the active team ahead of main's answer. */
function showActive(teamId: string | null): Partial<TeamsStore> {
  const { snapshot, switchEpoch } = useTeamsStore.getState()
  if (!snapshot || snapshot.activeTeamId === teamId) return {}
  return { snapshot: { ...snapshot, activeTeamId: teamId }, switchEpoch: switchEpoch + 1 }
}

export function applyTeamsSnapshot(snapshot: TeamsSnapshot): void {
  if (
    generation &&
    (!hostedAccount || snapshot.teams.some((team) => team.myAccountId !== hostedAccount))
  )
    return
  confirmed = snapshot.activeTeamId
  const { opening: asked, snapshot: before } = useTeamsStore.getState()
  // Never bring the user back to a team that main has not selected once they went elsewhere.
  const opening = asked && (confirmed === asked.teamId || isOnTeam(asked.teamId)) ? asked : null
  const read = opening !== null && isTeamRead(snapshot.byTeamId[opening.teamId])
  const activeTeamId = opening ? opening.teamId : wanted === undefined ? confirmed : wanted
  useTeamsStore.setState((prev) => ({
    snapshot: activeTeamId === confirmed ? snapshot : { ...snapshot, activeTeamId },
    opening: read ? null : opening,
    loaded: true,
    error: null,
    switchEpoch:
      prev.snapshot && prev.snapshot.activeTeamId !== activeTeamId
        ? prev.switchEpoch + 1
        : prev.switchEpoch,
  }))
  if (opening) {
    const { teamId, instanceId } = opening
    const listed = (from: TeamsSnapshot | null) => from?.teams.some((t) => t.teamId === teamId)
    const gone = Boolean(listed(before) && !listed(snapshot))
    if (gone || isSignedOut(instanceId)) return leaveOpening(teamId, gone)
  }
  // Main could not select the team while it had nothing of it.
  if (read && confirmed !== opening.teamId) void selectActiveTeam(opening.teamId, true)
  if (chosen === undefined || opening || wanted !== undefined) return
  const shown = before?.activeTeamId ?? null
  if (confirmed !== null) {
    // Another window chose a team.
    if (confirmed !== shown) chosen = undefined
  } else if (shown !== null && chosen !== null && snapshot.byTeamId[chosen]) {
    // The history's team is gone.
    void selectActiveTeam(chosen, true)
  }
}

/** Loads initial team snapshot and subscribes to main/web updates. */
export async function initTeams(): Promise<void> {
  const api = window.kettu?.teams
  if (!api) {
    useTeamsStore.setState({ loaded: true })
    return
  }
  const started = generation
  if (!unsubscribe) {
    const off = api.onChanged((snapshot) => {
      if (started !== generation) return
      applyTeamsSnapshot(snapshot)
    })
    const refresh = () => {
      if (useTeamsStore.getState().snapshot?.teams.length) {
        void syncAllTeams()
      }
    }
    const followSignOut = () => {
      const { opening } = useTeamsStore.getState()
      if (opening && isSignedOut(opening.instanceId)) leaveOpening(opening.teamId, false)
    }
    const offAccount = useAccountStore.subscribe(followSignOut)
    const offInstances = useInstancesStore.subscribe(followSignOut)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    unsubscribe = () => {
      off()
      offAccount()
      offInstances()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
    }
  }
  try {
    const snap = await api.snapshot()
    if (started === generation) applyTeamsSnapshot(snap)
  } catch (error) {
    if (started !== generation) return
    console.warn('Could not read teams snapshot', error)
    useTeamsStore.setState({ loaded: true })
  }
}

export async function syncAllTeams(): Promise<TeamsSnapshot | null> {
  const started = generation
  const api = window.kettu?.teams
  if (!api) return null
  useTeamsStore.setState({ syncing: true, error: null })
  try {
    const snap = await api.syncAll()
    if (started === generation) applyTeamsSnapshot(snap)
    return snap
  } catch (error) {
    const msg = errorMessage(error)
    if (started === generation) useTeamsStore.setState({ error: msg })
    return null
  } finally {
    if (started === generation) useTeamsStore.setState({ syncing: false })
  }
}

export async function syncSingleTeam(instanceId: string, teamId: string): Promise<boolean> {
  const started = generation
  const api = window.kettu?.teams
  if (!api) return false
  useTeamsStore.setState({ syncing: true, error: null })
  try {
    await retryInstanceAccess(instanceId)
    const res = await api.syncTeam(instanceId, teamId)
    if (!res.ok && res.code !== 'client_upgrade_required') {
      if (started === generation) useTeamsStore.setState({ error: res.message ?? res.code })
      return false
    }
    const snap = await api.snapshot()
    if (started === generation) applyTeamsSnapshot(snap)
    return res.ok
  } catch (error) {
    if (started === generation) useTeamsStore.setState({ error: errorMessage(error) })
    return false
  } finally {
    if (started === generation) useTeamsStore.setState({ syncing: false })
  }
}

/**
 * Asks the server about a team every `ms` while a page that waits for someone is in view, since
 * nothing tells when they are done. Null asks nothing.
 */
export function useTeamPolling(summary: TeamSummary | undefined, ms: number | null): void {
  const { instanceId, teamId, updateRequired } = summary ?? {}
  useEffect(() => {
    if (ms === null || !instanceId || !teamId || updateRequired) return
    let timer: number | undefined
    let over = false
    const next = () => {
      timer = window.setTimeout(() => void ask(), ms)
    }
    const ask = async () => {
      if (!isPageHidden()) await window.kettu?.teams?.syncTeam(instanceId, teamId).catch(() => null)
      if (!over) next()
    }
    next()
    return () => {
      over = true
      window.clearTimeout(timer)
    }
  }, [instanceId, teamId, ms, updateRequired])
}

/** With `now`, the team shows as the active one at once, whatever main still says of earlier ones. */
export async function selectActiveTeam(
  teamId: string | null,
  now = false,
): Promise<TeamsSnapshot | null> {
  const started = generation
  const turn = ++selection
  chosen = undefined
  const api = window.kettu?.teams
  if (!api) return null
  wanted = now ? teamId : undefined
  useTeamsStore.setState({ opening: null, ...(now && showActive(teamId)) })
  try {
    const snap = await api.setActiveTeam(teamId)
    if (turn === selection) wanted = undefined
    if (started === generation) applyTeamsSnapshot(snap)
    return snap
  } catch (error) {
    console.warn('Could not switch active team', error)
    if (turn === selection) {
      wanted = undefined
      useTeamsStore.setState(showActive(confirmed))
    }
    return null
  }
}

/**
 * Selects the team of a page that Back or Forward shows. A page of no team brings back what the user
 * had chosen before the history selected another. Of several steps in a row only the last one
 * counts. False when the team could not be selected and `undo` took the step back.
 */
export async function selectTeamOfStep(page: string | null, undo: () => boolean): Promise<boolean> {
  const { snapshot } = useTeamsStore.getState()
  if (!snapshot || (page === null && chosen === undefined)) return true
  const active = snapshot.activeTeamId
  const earlier = chosen
  const own = chosen === undefined ? active : chosen
  const teamId = page ?? (own !== null && snapshot.byTeamId[own] ? own : null)
  const kept = page === null || page === own ? undefined : own
  if (teamId === active) {
    chosen = kept
    return true
  }
  const asked = selectActiveTeam(teamId, true)
  chosen = kept
  const answer = await asked
  if (answer?.activeTeamId === teamId || !undo()) return true
  const restored = answer && selectActiveTeam(active, true)
  chosen = earlier
  await restored
  return false
}

/** Shows a chosen team of which nothing was read yet, and reads it. Also tries again. */
export async function readChosenTeam({ teamId, instanceId, name }: ChosenTeam): Promise<void> {
  const api = window.kettu?.teams
  if (!api) return
  const opening = { teamId, instanceId, name, failure: null }
  const current = () => useTeamsStore.getState().opening === opening
  useTeamsStore.setState({ opening, ...showActive(teamId) })
  let failure: TeamFailure = { code: 'service' }
  try {
    await retryInstanceAccess(instanceId)
    const read = await api.syncTeam(instanceId, teamId)
    if (!read.ok) failure = read
    if (!current()) return
    if (confirmed !== teamId && !isOnTeam(teamId)) {
      useTeamsStore.setState({ opening: null, ...showActive(confirmed) })
      return
    }
    const snapshot = await api.setActiveTeam(teamId)
    if (!current()) return
    applyTeamsSnapshot(snapshot)
    if (current() && failure.code === 'not_found' && !snapshot.byTeamId[teamId]) {
      return leaveOpening(teamId, true)
    }
  } catch (error) {
    console.warn('Could not read the chosen team', error)
  }
  if (current()) useTeamsStore.setState({ opening: { ...opening, failure } })
}

export function selectActiveTeamDetail(snapshot: TeamsSnapshot | null): TeamDetailSnapshot | null {
  if (!snapshot?.activeTeamId) return null
  return snapshot.byTeamId[snapshot.activeTeamId] ?? null
}

export function useTeamsSnapshot(): TeamsSnapshot | null {
  return useTeamsStore((s) => s.snapshot)
}

export function useActiveTeamId(): string | null {
  return useTeamsStore((s) => s.snapshot?.activeTeamId ?? null)
}

export function useActiveTeamDetail(): TeamDetailSnapshot | null {
  return useTeamsStore((s) => selectActiveTeamDetail(s.snapshot))
}

/** How reading the team goes while nothing of it was ever read; null for any other team. */
export function useTeamOpening(teamId: string | null | undefined): 'reading' | 'failed' | null {
  return useTeamsStore(({ opening }) => {
    if (!opening || opening.teamId !== teamId) return null
    return opening.failure ? 'failed' : 'reading'
  })
}

export function useTeamDetail(teamId: string | null | undefined): TeamDetailSnapshot | null {
  return useTeamsStore((s) => (teamId ? (s.snapshot?.byTeamId[teamId] ?? null) : null))
}

export function useTeamsForInstance(instanceId: string | null | undefined): TeamSummary[] {
  const teams = useTeamsStore((s) => s.snapshot?.teams ?? EMPTY_TEAMS)
  return useMemo(
    () => (instanceId ? teams.filter((team) => team.instanceId === instanceId) : teams),
    [teams, instanceId],
  )
}

/** Whether the list of the account's teams on a server came; undefined until it was asked for. */
export function useTeamListState(
  instanceId: string | null | undefined,
): TeamsSnapshot['teamLists'][string] | undefined {
  return useTeamsStore((s) => (instanceId ? s.snapshot?.teamLists[instanceId] : undefined))
}

export function useIsWebShrinkOnly(): boolean {
  return useTeamsStore((s) => s.snapshot?.isWebShrinkOnly ?? false)
}
