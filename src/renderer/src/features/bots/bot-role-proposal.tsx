import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BotView } from '@shared/bots'
import { Button } from '@renderer/components/ui/button'
import { ProtectedSurface } from '@renderer/components/ui/protected-surface'
import { Diff } from '@renderer/features/session/markdown'
import { markHiddenLines } from '@renderer/features/session/entries/approval-text'
import { errorMessage, host } from '@renderer/lib/host'

export function RoleProposalCard({
  bot,
  proposal,
  local,
}: {
  bot: BotView
  proposal: NonNullable<BotView['roleProposal']>
  local: boolean
}) {
  const { t } = useTranslation('bots')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function answer(accept: boolean) {
    if (!local || busy) return
    setBusy(true)
    setError('')
    try {
      await host('bots.answerRoleProposal', { botId: bot.id, proposalId: proposal.id, accept })
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="app-region-no-drag mx-3 my-2 shrink-0 overflow-hidden rounded-lg border border-subtle bg-card p-3 text-sm">
      <ProtectedSurface surface="permission" scope="plain">
        <h3 className="font-medium">{t('roleReview.title')}</h3>
        <p className="my-2 text-muted-foreground">
          {t(local ? 'roleReview.description' : 'roleReview.desktop')}
        </p>
        {local && (
          <>
            <Diff
              path="ROLE.md"
              oldText={markHiddenLines(bot.roleMarkdown)}
              newText={markHiddenLines(proposal.markdown)}
            />
            <details className="mt-2">
              <summary className="cursor-pointer">{t('roleReview.full')}</summary>
              <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                {markHiddenLines(proposal.markdown) || t('roleReview.empty')}
              </pre>
            </details>
            {error && (
              <p role="alert" className="my-2 text-destructive">
                {error}
              </p>
            )}
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void answer(false)}
              >
                {t('roleReview.reject')}
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => void answer(true)}>
                {t('roleReview.accept')}
              </Button>
            </div>
          </>
        )}
      </ProtectedSurface>
    </section>
  )
}
