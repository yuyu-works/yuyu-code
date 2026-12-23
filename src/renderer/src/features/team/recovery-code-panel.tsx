// Reusable mandatory 4-group recovery code display & verification panel (YTRK / YPRK).
// Never offers a skip option: callers keep their primary action disabled until all 4 groups match.

import { useState } from 'react'
import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { PreparedRecoveryCode } from '@shared/teams'
import { useTeamWorkspaceText } from './team-i18n'
import { Button, Pill, TeamCard, TeamIcon, TeamLine } from './team-parts'
import { recoveryAnswersMatch } from './team-ui-model'

export interface RecoveryCodeConfirmPanelProps {
  prepared: PreparedRecoveryCode
  answers: Record<number, string>
  onAnswerChange: (index: number, value: string) => void
  onSubmitReady?: () => void
  /** Drawn without a card, inside the one it is part of. */
  inCard?: boolean
}

export function RecoveryCodeConfirmPanel({
  prepared,
  answers,
  onAnswerChange,
  onSubmitReady,
  inCard = false,
}: RecoveryCodeConfirmPanelProps) {
  const { t } = useTeamWorkspaceText()
  const [copiedToken, setCopiedToken] = useState<string | null>(null)
  const copied = copiedToken === prepared.draftToken
  const [prefix] = prepared.code.split('-')
  const forProject = prefix === 'YPRK'
  const allFilled = prepared.verifyGroups.every((g) => (answers[g.index] ?? '').trim().length >= 4)
  const allMatched = recoveryAnswersMatch(prepared, answers)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(prepared.code)
      const token = prepared.draftToken
      setCopiedToken(token)
      window.setTimeout(() => setCopiedToken((prev) => (prev === token ? null : prev)), 1800)
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  }

  const content = (
    <>
      <TeamLine
        title={
          forProject
            ? t('teamWorkspace.project.recoveryCodeTitle')
            : t('teamWorkspace.create.recoveryCodeTitle')
        }
        note={
          forProject
            ? t('teamWorkspace.project.recoveryCodeBody')
            : t('teamWorkspace.create.recoveryCodeBody')
        }
      />
      <div className="yy-team-code-box">
        <code className="yy-team-code-box__text">{prepared.code}</code>
        <Button
          size="sm"
          variant="secondary"
          icon={<TeamIcon icon={copied ? Tick02Icon : Copy01Icon} size={14} />}
          onClick={() => void handleCopy()}
        >
          {copied ? t('teamWorkspace.common.copied') : t('teamWorkspace.common.copy')}
        </Button>
      </div>
      <TeamLine
        title={t('teamWorkspace.create.verifyTitle')}
        note={t('teamWorkspace.create.verifyHint', { prefix })}
      >
        {allMatched && <Pill tone="success">{t('teamWorkspace.members.checklistDone')}</Pill>}
      </TeamLine>
      <div className="yy-team-verify-grid">
        {prepared.verifyGroups.map((group) => (
          <div key={group.index} className="yy-team-verify-cell">
            <label htmlFor={`rc-group-${prepared.draftToken}-${group.index}`}>
              {t('teamWorkspace.create.verifyGroupLabel', { num: group.index })}
            </label>
            <input
              id={`rc-group-${prepared.draftToken}-${group.index}`}
              type="text"
              maxLength={4}
              spellCheck={false}
              autoComplete="off"
              value={answers[group.index] ?? ''}
              onChange={(e) => onAnswerChange(group.index, e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && allMatched && onSubmitReady) {
                  e.preventDefault()
                  onSubmitReady()
                }
              }}
            />
          </div>
        ))}
      </div>
      {allFilled && !allMatched && (
        <div className="yy-team-inline-error" role="alert">
          {t('teamWorkspace.create.verifyMismatch')}
        </div>
      )}
    </>
  )
  return inCard ? content : <TeamCard className="mt-4">{content}</TeamCard>
}
