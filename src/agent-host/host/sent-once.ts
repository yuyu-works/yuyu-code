// Parts of the host's handlers of the requests that a retry must not run twice.

import type { HostParams } from '@shared/agent-host'
import type { PortDevice } from '@shared/remote/device'
import type { FromSession } from '@shared/thread'
import { ROUTINE_CREATE_SCOPE, TASK_START_SCOPE } from '@shared/pending-send'
import { HostError } from '../errors'
import { t } from '../i18n'
import type { RoutinesManager } from '../routines/manager'
import type { Sends } from '../sends'
import type { SideQuestionOverrides } from '../connection'
import type { TaskEngine } from '../workflow/engine'

/** The sender as a paired computer names it, with that computer as its home. */
export function fromThere(from: FromSession, device: PortDevice | null | undefined): FromSession {
  return device ? { ...from, hostId: device.id, hostName: from.hostName || device.name } : from
}

/** What a side question sets apart from its session, or undefined for nothing. */
export function sideOverrides({
  model,
  effort,
  fast,
}: SideQuestionOverrides): SideQuestionOverrides | undefined {
  if (model === undefined && effort === undefined && fast === undefined) return undefined
  return {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(fast !== undefined ? { fast } : {}),
  }
}

// Keep the request id in the receipt only, out of the stored and synced routine.
export function createRoutineOnce(
  sends: Sends,
  routines: Pick<RoutinesManager, 'create' | 'list' | 'reportPolicyOf'>,
  { requestId, ...draft }: HostParams<'routines.create'>,
): ReturnType<RoutinesManager['create']> {
  return sends.onceFor(
    ROUTINE_CREATE_SCOPE,
    requestId,
    () => routines.create(draft),
    async (id) => {
      const routine = (await routines.list()).routines.find((item) => item.id === id)
      if (!routine) throw new HostError('not_found', t('routines.notFound'))
      return routine
    },
    ({ id }) => id,
    (id) => id !== null && routines.reportPolicyOf(id) !== null,
  )
}

/** Starts a task once: a repeat gets the task as it is now, unless it was deleted since. */
export function startTaskOnce(
  sends: Sends,
  tasks: Pick<TaskEngine, 'get' | 'list'>,
  requestId: string | undefined,
  start: () => ReturnType<TaskEngine['start']>,
): ReturnType<TaskEngine['start']> {
  return sends.onceFor(
    TASK_START_SCOPE,
    requestId,
    start,
    (id) => tasks.get(id!),
    ({ id }) => id,
    (id) => tasks.list().some((task) => task.id === id),
  )
}
