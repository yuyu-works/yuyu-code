// Renderer store for teams, device approvals, recovery, local repo bindings, and resources.

import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { TeamDetailSnapshot, TeamsSnapshot, TeamSummary } from '@shared/teams'
import { errorMessage } from '@renderer/lib/host'
import { isPageHidden } from '@renderer/lib/page-visibility'
import { retryInstanceAccess } from './instances'

const EMPTY_TEAMS: TeamSummary[] = []

interface TeamsStore {
  snapshot: TeamsSnapshot | null
  loaded: boolean
  syncing: boolean
  error: string | null
  /** Increments on each active team change so sidebar and pages fade cleanly. */
  switchEpoch: number
  opening: {
    teamId: string
    name: string
    instanceId: string
    failed: boolean
    rateLimitMs?: number
  } | null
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
let selection = 0
let hostedAccount: string | undefined

export function resetTeams(id?: string): void {
  generation++
  hostedAccount = id
  unsubscribe?.()
  unsubscribe = undefined
  useTeamsStore.setState(useTeamsStore.getInitialState())
}

export function applyTeamsSnapshot(snapshot: TeamsSnapshot): void {
  const { opening } = useTeamsStore.getState()
  if (opening && opening.teamId !== snapshot.activeTeamId) return
  if (
    generation &&
    (!hostedAccount || snapshot.teams.some((team) => team.myAccountId !== hostedAccount))
  )
    return
  useTeamsStore.setState((prev) => {
    const changed = prev.snapshot && prev.snapshot.activeTeamId !== snapshot.activeTeamId
    return {
      snapshot,
      loaded: true,
      error: null,
      syncing: changed ? false : prev.syncing,
      switchEpoch: changed ? prev.switchEpoch + 1 : prev.switchEpoch,
    }
  })
}

// A round trip can return to the same team before an older read finishes.
function readingCurrentTeam() {
  const started = generation
  const epoch = useTeamsStore.getState().switchEpoch
  return () => started === generation && epoch === useTeamsStore.getState().switchEpoch
}

/** Loads initial team snapshot and subscribes to main/web updates. */
export async function initTeams(): Promise<void> {
  const api = window.kettu?.teams
  if (!api) {
    useTeamsStore.setState({ loaded: true })
    return
  }
  const started = generation
  const current = readingCurrentTeam()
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
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    unsubscribe = () => {
      off()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
    }
  }
  try {
    const snap = await api.snapshot()
    if (current()) applyTeamsSnapshot(snap)
  } catch (error) {
    if (started !== generation) return
    console.warn('Could not read teams snapshot', error)
    useTeamsStore.setState({ loaded: true })
  }
}

export async function syncAllTeams(): Promise<TeamsSnapshot | null> {
  const current = readingCurrentTeam()
  const api = window.kettu?.teams
  if (!api) return null
  useTeamsStore.setState({ syncing: true, error: null })
  try {
    const snap = await api.syncAll()
    if (current()) applyTeamsSnapshot(snap)
    return snap
  } catch (error) {
    const msg = errorMessage(error)
    if (current()) useTeamsStore.setState({ error: msg })
    return null
  } finally {
    if (current()) useTeamsStore.setState({ syncing: false })
  }
}

export async function syncSingleTeam(instanceId: string, teamId: string): Promise<boolean> {
  const current = readingCurrentTeam()
  const api = window.kettu?.teams
  if (!api) return false
  useTeamsStore.setState({ syncing: true, error: null })
  try {
    await retryInstanceAccess(instanceId)
    const res = await api.syncTeam(instanceId, teamId)
    if (!res.ok && res.code !== 'client_upgrade_required') {
      if (current()) useTeamsStore.setState({ error: res.message ?? res.code })
      return false
    }
    const snap = await api.snapshot()
    if (current()) applyTeamsSnapshot(snap)
    return res.ok
  } catch (error) {
    if (current()) useTeamsStore.setState({ error: errorMessage(error) })
    return false
  } finally {
    if (current()) useTeamsStore.setState({ syncing: false })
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

function needsRead(summary: TeamSummary | undefined) {
  return !summary || summary.connection === 'partial' || summary.connection === 'offline'
}

export async function selectActiveTeam(
  teamId: string | null,
  showProgress = false,
): Promise<TeamsSnapshot | null> {
  const started = generation
  const turn = ++selection
  const current = () => started === generation && turn === selection
  const api = window.kettu?.teams
  const { snapshot, switchEpoch, opening: previous } = useTeamsStore.getState()
  const target =
    snapshot?.teams.find((t) => t.teamId === teamId) ??
    (previous?.teamId === teamId ? previous : null)
  const opening =
    showProgress && target
      ? { teamId: target.teamId, name: target.name, instanceId: target.instanceId, failed: false }
      : null
  if (opening && snapshot) {
    useTeamsStore.setState({
      opening,
      syncing: false,
      error: null,
      snapshot: { ...snapshot, activeTeamId: teamId },
      switchEpoch: switchEpoch + 1,
    })
  } else if (previous) useTeamsStore.setState({ opening: null })
  let rateLimitMs: number | undefined
  try {
    if (!api) return null
    let snap = await api.setActiveTeam(teamId)
    if (!current()) return null
    if (opening) {
      // Selecting a team only reads the local snapshot. Ask for this team alone if incomplete.
      const { teamId: id, instanceId } = opening
      if (needsRead(snap.byTeamId[id]?.summary)) {
        const read = await api.syncTeam(instanceId, id)
        if (!read.ok && read.code === 'rate_limited') rateLimitMs = read.retryAfterMs ?? 0
        if (!current() || !read.ok || read.data.summary.teamId !== id) return null
        // The host cannot select a team before it has a detail for it.
        snap = snap.activeTeamId === id ? await api.snapshot() : await api.setActiveTeam(id)
        if (!current()) return null
      }
      const summary = snap.byTeamId[id]?.summary
      if (snap.activeTeamId !== id || summary?.teamId !== id || needsRead(summary)) return null
    }
    applyTeamsSnapshot(snap)
    if (opening) useTeamsStore.setState({ opening: null })
    return snap
  } catch (error) {
    console.warn('Could not switch active team', error)
    return null
  } finally {
    if (opening && current() && useTeamsStore.getState().opening === opening)
      useTeamsStore.setState({ opening: { ...opening, failed: true, rateLimitMs } })
  }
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
