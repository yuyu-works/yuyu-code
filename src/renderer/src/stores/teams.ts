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
}

export const useTeamsStore = create<TeamsStore>()(() => ({
  snapshot: null,
  loaded: false,
  syncing: false,
  error: null,
  switchEpoch: 0,
}))

let unsubscribe: (() => void) | undefined
let generation = 0
let hostedAccount: string | undefined

export function resetTeams(id?: string): void {
  generation++
  hostedAccount = id
  unsubscribe?.()
  unsubscribe = undefined
  useTeamsStore.setState(useTeamsStore.getInitialState())
}

export function applyTeamsSnapshot(snapshot: TeamsSnapshot): void {
  if (
    generation &&
    (!hostedAccount || snapshot.teams.some((team) => team.myAccountId !== hostedAccount))
  )
    return
  useTeamsStore.setState((prev) => ({
    snapshot,
    loaded: true,
    error: null,
    switchEpoch:
      prev.snapshot && prev.snapshot.activeTeamId !== snapshot.activeTeamId
        ? prev.switchEpoch + 1
        : prev.switchEpoch,
  }))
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

export async function selectActiveTeam(teamId: string | null): Promise<TeamsSnapshot | null> {
  const started = generation
  const api = window.kettu?.teams
  if (!api) return null
  try {
    const snap = await api.setActiveTeam(teamId)
    if (started === generation) applyTeamsSnapshot(snap)
    return snap
  } catch (error) {
    console.warn('Could not switch active team', error)
    return null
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
