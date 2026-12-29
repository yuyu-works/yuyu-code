import type { KeptRunSessions, Routine, RoutinesProblem } from '@shared/routines'
import type { JsonFile, RoutinesFile } from '../storage'

export async function loadRoutines(
  file: JsonFile<RoutinesFile>,
  blockedSnapshot?: string | null,
): Promise<{ routines: Routine[]; problem: RoutinesProblem | null }> {
  if (blockedSnapshot) {
    // The current list may contain outside edits. Do not run, migrate or replace it.
    file.readOnly = true
    return { routines: [], problem: { reason: 'corrupt', backup: blockedSnapshot } }
  }
  const saved = await file.load()
  const routines = saved.routines.map((routine) => {
    const legacy = routine as Routine & { waitingKeptRunSessions?: KeptRunSessions }
    if (legacy.waitingKeptRunSessions === undefined || routine.syncedKeptRunSessions !== undefined)
      return routine
    const normalized = { ...legacy, syncedKeptRunSessions: legacy.waitingKeptRunSessions }
    delete normalized.waitingKeptRunSessions
    return normalized
  })
  let problem: RoutinesProblem | null = null
  if (file.status === 'corrupt' && routines.length === 0) {
    problem = { reason: 'corrupt', backup: file.backupPath }
  } else if (file.status === 'newer') {
    problem = { reason: 'newer', backup: null }
  }
  return { routines, problem }
}
