// A command the run wants to run now, on the app's own permission card. There is no answer that
// lasts, and none at all counts as a refusal.

import { useState } from 'react'
import { Cancel01Icon, ComputerTerminal01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { TeamToolConfirmationRequest } from '@shared/team-isolation'
import { previewsCommand, type AgentId, type HarnessId } from '@shared/thread'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Icon } from '@renderer/components/affect/app-shell'
import { PermissionRequest } from '@renderer/components/affect/permission-request'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Spinner } from '@renderer/components/ui/spinner'
import { Trans } from '@renderer/components/trans'
import { countdown } from '@renderer/lib/format'
import { useSeconds } from '@renderer/lib/use-now'
import { agentName } from '@renderer/stores/agents'
import { ask } from './client'
import { commandText } from './model'
import { useSending } from './store'
import { failureText, useTaskText, type TaskTranslate } from './text'

const CHANGES_TEXT = {
  read_only: 'run.askReadOnly',
  isolated_worktree: 'run.askInCopy',
  outside_workspace: 'run.askOutside',
  unknown: 'run.askUnknown',
} as const

const ACTION_KEY = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'execute',
  think: 'other',
  fetch: 'fetch',
  switch_mode: 'switchMode',
  other: 'other',
} as const satisfies Record<TeamToolConfirmationRequest['toolKind'], string>

const NETWORK_TEXT = {
  none: 'run.askNoNetwork',
  allowlisted_api_only: 'run.askModelOnly',
} as const satisfies Record<TeamToolConfirmationRequest['networkCapability'], string>

/**
 * What makes it risky, where the card does not say so already. The host words that in the
 * reader's language for commands alone. A file it asks about is one that may hold secrets.
 */
function riskText(t: TaskTranslate, { toolKind, risk, reason }: TeamToolConfirmationRequest) {
  if (risk === 'safe' || toolKind === 'delete') return undefined
  return toolKind === 'execute' ? reason : t('run.askSecrets')
}

export function ConfirmCard({
  question,
  harnessId,
  isHeld,
  more,
}: {
  question: TeamToolConfirmationRequest
  harnessId: HarnessId | undefined
  /** Nothing can be allowed for now. The page says why. */
  isHeld: boolean
  /** How many wait behind this one. */
  more: number
}) {
  const t = useTaskText()
  const { t: ts } = useTranslation('session')
  const now = useSeconds()
  const { sending, failure, send } = useSending()
  const [answered, setAnswered] = useState(false)
  const command = commandText(question)
  const isLocked = isHeld || answered || sending !== null || question.expiresAt <= now

  const answer = async (decision: 'allow_once' | 'reject_once') => {
    if (isLocked) return
    const result = await send(decision, () =>
      ask((client) =>
        client.answerConfirmation({
          runId: question.runId,
          confirmationId: question.requestId,
          decision,
        }),
      ),
    )
    // The run drops the question itself; until then it cannot be answered twice.
    if (result.ok) setAnswered(true)
  }
  const mark = (decision: string, icon: typeof Tick02Icon) =>
    sending === decision ? (
      <Spinner aria-hidden className="size-3.5" />
    ) : (
      <Icon icon={icon} size={14} />
    )

  return (
    <div className="yy-task-ask">
      <ProtectedSurface surface="permission" scope="thread" elevated>
        <PermissionRequest
          className="ks-permission yy-task-question"
          agent={{
            name: harnessId ? agentName(harnessId as AgentId) : t('run.agent'),
            avatar: harnessId ? <AgentMark agent={harnessId as AgentId} size={14} /> : undefined,
          }}
          action={ts(`permission.card.action.${ACTION_KEY[question.toolKind]}`)}
          target={command.trimStart().split('\n')[0]}
          toolIcon={<Icon icon={ComputerTerminal01Icon} size={12} />}
          risk={question.risk}
          reason={riskText(t, question)}
          scopes={['once']}
          decision={null}
          onDecisionChange={(next) => {
            if (next) void answer(next.allow ? 'allow_once' : 'reject_once')
          }}
          revocable={false}
          disabled={isLocked}
          labels={{
            title: (name, action) => (
              <Trans
                t={ts}
                i18nKey="permission.card.title"
                values={{ agent: name, action }}
                components={{ b: <b dir="auto" /> }}
              />
            ),
            risk: (risk) => ts(`permission.card.${risk}`),
            allow: () => (
              <>
                {mark('allow_once', Tick02Icon)}
                {t('run.allow')}
              </>
            ),
            deny: (
              <>
                {mark('reject_once', Cancel01Icon)}
                {t('run.refuse')}
              </>
            ),
          }}
        >
          <div className="grid gap-2">
            {previewsCommand(command) && (
              <div data-selectable="" className="ks-permission__command">
                <pre>
                  {question.executable && (
                    <span aria-hidden className="select-none">
                      ${' '}
                    </span>
                  )}
                  {command}
                </pre>
              </div>
            )}
            <p className="ks-permission__note m-0">
              {t(CHANGES_TEXT[question.changeScope])} ·{' '}
              {t(NETWORK_TEXT[question.networkCapability])}
            </p>
            <p className="ks-permission__note m-0 tabular-nums">
              {t('run.left', { time: countdown(question.expiresAt - now) })}
            </p>
          </div>
        </PermissionRequest>
        {failure && (
          <p role="alert" className="ks-card-error">
            {failureText(t, failure)}
          </p>
        )}
      </ProtectedSurface>
      {more > 0 && <p className="yy-team-inline-hint">{t('run.more', { count: more })}</p>}
    </div>
  )
}
