import {
  applyPatchInPlace,
  threadEntries,
  threadFromSnapshot,
  type ThreadEntry,
} from '@shared/thread'
import type { SessionTarget } from '../connection'
import { HostError } from '../errors'
import { t } from '../i18n'
import { samePath } from '../paths'
import { newTurnScope, type MapperEffect } from '../session-updates'
import type { SessionRecord } from '../storage'
import type { StoredOrigin } from '../threads/origins'
import type { SessionManagerDeps } from './deps'
import { carriedBoundaryIndex } from './fork'
import { fillHistory, preservesHistory } from './history-gaps'
import type { Live } from './live'
import { workDir } from './worktree-records'

const busy = (): HostError => new HostError('busy', t('session.reloadBusy'))
const unavailable = (): HostError => new HostError('unavailable', t('session.reloadFailed'))
const held = (): HostError => new HostError('busy', t('session.reloadHeld'))

export function checkHistoryQueue(record: SessionRecord, live?: Live): void {
  if (
    (live?.thread.session.queue ?? record.queue)?.length ||
    (live?.pendingInterSession ?? record.pendingInterSession)?.length
  ) {
    throw new HostError('busy', t('session.reloadQueued'))
  }
}

type Image = Extract<MapperEffect, { kind: 'replayImage' }>

interface HistoryHost {
  deps: SessionManagerDeps
  idle(): boolean
  commit(entries: ThreadEntry[], images: Image[]): Promise<boolean>
}

/** Only publish a complete, nonempty read of the same idle session and transcript. */
export async function rereadHistory(
  live: Live,
  host: HistoryHost,
  origins: readonly StoredOrigin[],
): Promise<boolean> {
  const { record } = live
  const { agentId, acpSessionId, configDir } = record
  const { outside, agents, platform } = host.deps
  if (!outside || !host.deps.threads || record.origin !== 'user' || !acpSessionId) {
    throw new HostError('restricted', t('session.reloadUnsupported'))
  }
  const cwd = workDir(record)
  const check = (): void => {
    checkHistoryQueue(record, live)
    if (live.thread.session.heldOutside) throw held()
    if (
      !host.idle() ||
      !live.saved ||
      live.partial ||
      live.prepared ||
      live.applyingPendingSwitch ||
      record.rewound ||
      record.agentId !== agentId ||
      record.acpSessionId !== acpSessionId ||
      record.configDir !== configDir ||
      workDir(record) !== cwd
    )
      throw busy()
  }
  const inspect = async () => {
    check()
    const holder = await outside.holder(agentId, acpSessionId, configDir ?? null)
    if (holder) throw held()
    return outside.tail(agentId, cwd, acpSessionId, configDir ?? null)
  }

  // A normal load can renew a missing session or change its provider. A read must do neither.
  let thread = threadFromSnapshot({ session: live.thread.session, entries: [], seq: 0 })
  const images: Image[] = []
  const scope = newTurnScope()
  let counter = live.counter
  const target: Pick<SessionTarget, 'context' | 'apply'> = {
    context: () => ({
      ...live.target.context(),
      thread,
      scope,
      nextId: () => 'e:' + ++counter,
      hasEntry: (id) => id in thread.byId,
      replaying: true,
    }),
    apply: ({ patches, effects }) => {
      for (const patch of patches) thread = applyPatchInPlace(thread, patch)
      for (const effect of effects) if (effect.kind === 'replayImage') images.push(effect)
    },
  }
  try {
    const before = await inspect()
    const { connection, init } = await agents.ensureReady(agentId)
    if (!init.capabilities.loadSession || !connection.replayHistory) {
      throw new HostError('restricted', t('session.reloadUnsupported'))
    }
    const running = agents.runningConfig(agentId)
    const folder = configDir ?? agents.environmentConfig(agentId)
    if (running && folder && !samePath(folder, running.folder, platform)) {
      throw new HostError('restricted', t('session.otherConfigFolder', { path: folder }))
    }
    check()
    const aliases = new Map<string, string>()
    await connection.replayHistory(acpSessionId, cwd, target, {
      promptAlias: (ref, alias) => aliases.set(ref, alias),
      ...(record.imported && record.scratch ? { searchAllProjects: true } : {}),
      ...(record.branchLeafId !== undefined ? { branchLeafId: record.branchLeafId } : {}),
    })
    const tail = await inspect()
    if (!before || !tail || before.uuid !== tail.uuid || before.updatedAt !== tail.updatedAt)
      throw held()
    check()
    if (connection.isClosed || agents.runtime(agentId)?.connection !== connection) throw busy()
    const native = threadEntries(thread)
    if (!native.some((entry) => entry.kind === 'user' || entry.kind === 'agent'))
      throw unavailable()
    const saved = threadEntries(live.thread)
    const start = carriedBoundaryIndex(live.thread, live.record) + 1
    const entries = fillHistory(saved, native, start, origins, aliases)
    if (!preservesHistory(saved, entries))
      throw new HostError('unavailable', t('session.reloadUnchanged'))
    if (saved.length === entries.length) return false
    if (!(await host.commit(entries, images))) {
      throw new HostError('unavailable', t('session.reloadSaveFailed'))
    }
    record.outsideTail = tail.uuid
    return true
  } catch (error) {
    if (error instanceof HostError) throw error
    if (error instanceof Error && error.message === t('codex.heldElsewhere')) throw held()
    throw unavailable()
  }
}
