import { harnessOf } from '@shared/agents'
import type { RemoteSessionInspect } from '@shared/host-dispatch'
import type { ConfigOption } from '@shared/thread'
import type { MessageMode, ToolMode } from '../session-tools/types'
import type { SessionManager } from '../sessions'
import { isRanked, modeLabel } from '../started-mode'
import type { SessionRecord } from '../storage'
import { isSyntheticOnlyConfig, modeOptionId } from './config-values'
import type { Live } from './live'

/** A paired computer can send a step with a ceiling only to a host that announces it. */
export async function inspectSession(
  sessions: SessionManager,
  record: SessionRecord,
  live: () => Live | undefined,
): Promise<RemoteSessionInspect> {
  const { id } = record
  const [lastReply, mode, choices, workLevel] = await Promise.all([
    sessions.lastReply(id),
    sessions.toolMode(id),
    sessions.toolChoices(id),
    sessions.workLevel(id),
  ])
  const permission = sessions.toolPermission(id)
  const summary = sessions.summary(id)
  const runningWork = sessions.runningWork([id])
  const current = live()
  const pendingMode =
    record.remoteStartedBy &&
    current?.thread.session.config.find((o) => o.category === 'mode')?.pending?.value
  const lastActivityAt =
    current?.turn && !current.turn.ended ? current.turn.lastActivityAt : undefined
  return {
    summary,
    lastReply,
    mode,
    stepCeiling: true,
    ...(pendingMode ? { pendingMode } : {}),
    ...(permission ? { permission } : {}),
    workLevel,
    choices,
    held: sessions.firstHeld(id),
    outside: sessions.turnOrigin(id) === 'outside',
    remoteStartedBy: record.remoteStartedBy ?? null,
    ...(runningWork.length > 0 ? { runningWork } : {}),
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
  }
}

function modeOption(record: SessionRecord, config: readonly ConfigOption[]) {
  const id = modeOptionId(record.agentId)
  const option = config.find((candidate) =>
    id === null
      ? candidate.category === 'mode' && candidate.type === 'select'
      : candidate.id === id,
  )
  return { id, option }
}

export function toolMode(record: SessionRecord, config: readonly ConfigOption[]): ToolMode | null {
  const { option } = modeOption(record, config)
  if (typeof option?.value !== 'string') return null
  const harness = harnessOf(record.agentId)
  if (isRanked(harness)) return { id: option.value, name: modeLabel(harness, option.value).name }
  const name = option.choices?.find((choice) => choice.value === option.value)?.name
  return { id: option.value, name: name ?? option.value }
}

export function messageMode(record: SessionRecord, config: ConfigOption[]): MessageMode {
  const known = config.length > 0 && !isSyntheticOnlyConfig(config)
  const { id, option } = modeOption(record, config)
  const saved = id === null ? undefined : record.config?.[id]
  const now =
    typeof option?.value === 'string'
      ? option.value
      : known && !option
        ? ''
        : typeof saved === 'string'
          ? saved
          : null
  const next = [option?.pending?.value, record.botTurnRestore?.value]
  return { now, next: next.filter((value) => value !== undefined) }
}
