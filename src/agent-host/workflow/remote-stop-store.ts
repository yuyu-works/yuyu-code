// A deleted task leaves only the identity needed to verify its original remote session.
import path from 'node:path'
import { isPendingRemoteStop } from '@shared/workflow'
import { readable } from '../damaged-lists'
import { JsonFile, type LogFn } from '../storage'
import type { TaskRecord } from './model'

export type StopOwner = Pick<TaskRecord, 'id' | 'from' | 'pendingRemoteStops'>
interface WorkflowStops {
  version: 1
  stops: StopOwner[]
}

export type WorkflowStopsFile = Pick<
  JsonFile<WorkflowStops>,
  'load' | 'save' | 'flushWritten' | 'readOnly'
>

function isOwner(value: unknown): value is StopOwner {
  if (!value || typeof value !== 'object') return false
  const owner = value as Partial<StopOwner>
  return (
    typeof owner.id === 'string' &&
    owner.id.length > 0 &&
    (owner.from === null ||
      (typeof owner.from?.sessionId === 'string' && owner.from.sessionId.length > 0)) &&
    Array.isArray(owner.pendingRemoteStops) &&
    owner.pendingRemoteStops.length > 0 &&
    owner.pendingRemoteStops.every(isPendingRemoteStop)
  )
}

export function workflowStopsFile(userDataPath: string, log: LogFn): WorkflowStopsFile {
  const file = new JsonFile<WorkflowStops>({
    file: path.join(userDataPath, 'state', 'workflow-stops.json'),
    version: 1,
    migrations: {},
    parse(data, damaged) {
      if (!Array.isArray(data.stops)) return 'Missing workflow stops'
      return { version: 1, stops: readable(data.stops, isOwner, damaged) }
    },
    // Never replace unreadable stop identities with an empty or partial list.
    onDamaged: async () => {
      file.readOnly = true
      return false
    },
    empty: () => ({ version: 1, stops: [] }),
    log,
  })
  return file
}
