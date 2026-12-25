// Reassigning a job of the Personal Agent from its receipt: the call, what the host answers, and Undo.

import { useState } from 'react'
import { Undo02Icon } from '@hugeicons/core-free-icons'
import { BOT_REASSIGN_RULE_NOTE_CHARS, type BotReassignTarget } from '@shared/bots'
import { toast } from '@renderer/components/ui/toast'
import { botHost, hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { useBotsStore } from '@renderer/stores/bots'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import {
  classifyReassignError,
  normalizeReassignProjectPath,
  scheduleFocusAfterPersonalReassign,
  undoPersonalReassignment,
} from './personal-agent'

export interface PersonalReassignContext {
  originBotId: string
  requestId?: string
  handoffId?: string
  title: string
  /** The job's own words, given back to a host that lost them in a restart. */
  prompt?: string
  currentTargetBotId: string
  currentTargetKind: 'bot' | 'self'
  currentHostId?: string | null
  currentProjectPath?: string | null
  /** False when reassigning an already finished, failed, or expired job. */
  isOriginalActive?: boolean
}

function warn(title: string, error: unknown, home: string | null): void {
  const { kind, code, detail } = classifyReassignError(error)
  const moved = kind === 'already_reassigned'
  toast(moved ? i18n.t('yuyu:personalAgent.reassign.conflictAlready') : title, undefined, {
    tone: 'warning',
    ...(detail && !moved ? { description: detail } : {}),
  })
  if (code === 'conflict') {
    void useBotsStore
      .getState()
      .load(home)
      .catch(() => {})
  }
}

/** Moves a job to `target` and offers Undo; what the host refuses is said and changes nothing. */
async function reassignJob(
  context: PersonalReassignContext,
  target: BotReassignTarget,
  rule: string | null,
): Promise<void> {
  const { byId, homes, reassign } = useBotsStore.getState()
  const { originBotId, requestId, handoffId, prompt } = context
  const home = homes[originBotId] ?? botHost(originBotId)
  try {
    const result = await reassign({
      ...(requestId ? { requestId } : {}),
      ...(handoffId ? { handoffId } : {}),
      ...(prompt ? { prompt } : {}),
      target,
      rememberRule: rule !== null,
      ...(rule ? { ruleNote: rule.slice(0, BOT_REASSIGN_RULE_NOTE_CHARS) } : {}),
      homeHostId: home,
    })
    const next = { nextRequestId: result.request?.id, nextHandoffId: result.handoff?.id }
    scheduleFocusAfterPersonalReassign(next)
    const undo = () =>
      undoPersonalReassignment({
        homeHostId: home,
        originBotId,
        ...next,
        previousTarget:
          context.currentTargetKind === 'bot'
            ? { kind: 'bot', botId: context.currentTargetBotId }
            : {
                kind: 'self',
                hostId: context.currentHostId ?? null,
                projectPath: normalizeReassignProjectPath(context.currentProjectPath),
              },
        rememberedMemoryId: result.rememberedMemoryId,
        reassign,
        removeMemory: (homeId, botId, id) =>
          hostAt(homeId, 'memory.remove', { scope: { layer: 'bot', botId }, id }),
      }).then(
        () => toast(i18n.t('yuyu:personalAgent.reassign.undoneToast')),
        (error: unknown) => warn(i18n.t('yuyu:personalAgent.reassign.undoFailed'), error, home),
      )
    toast(
      i18n.t('yuyu:personalAgent.reassign.doneToast', {
        name: byId[target.kind === 'bot' ? target.botId : originBotId]?.name ?? '',
      }),
      next.nextRequestId || next.nextHandoffId
        ? {
            label: i18n.t('yuyu:personalAgent.reassign.undo'),
            icon: Undo02Icon,
            onClick: () => void undo(),
          }
        : undefined,
      rule && result.rememberedMemoryId ? { description: rule } : {},
    )
  } catch (error) {
    warn(
      context.isOriginalActive === false
        ? i18n.t('yuyu:personalAgent.reassign.rejectedUnchanged')
        : i18n.t('yuyu:personalAgent.reassign.rejectedKeepRunning'),
      error,
      home,
    )
  }
}

export interface Reassign {
  busy: boolean
  disabled?: boolean
  move: (target: BotReassignTarget, rule: string | null) => void
}

/** Reassigns one job at a time; kept by the receipt, as the menu goes away with the click. */
export function useReassign(context: PersonalReassignContext | null, sessionId?: string): Reassign {
  const kept = useKeptPage(sessionId ?? '')
  const [busy, setBusy] = useState(false)
  return {
    busy,
    disabled: busy || kept,
    move: (target, rule) => {
      if (!context || busy || (sessionId && pageIsKept(sessionId))) return
      setBusy(true)
      void reassignJob(context, target, rule).finally(() => setBusy(false))
    },
  }
}
