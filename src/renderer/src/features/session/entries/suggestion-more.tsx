import type { ReactNode } from 'react'
import { CancelCircleIcon, File01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { workflowText, type WorkflowSuggestion } from '@shared/workflow'
import { GlideList } from '@renderer/components/glide-list'
import { Button } from '@renderer/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Glyph } from '@renderer/features/shell/glyph'
import { count } from '@renderer/lib/format'
import { listOf, WORKFLOW_ICON } from '../new-session/workflow-picks'

/** Behind the card's own button: how its steps run, where the workflow is from, and what else can be done with it. */
export function SuggestionMore({
  card,
  agent,
  open,
  onOpenChange,
  settings,
  usesWorktree,
  onFile,
  onAnother,
  onRevoke,
}: {
  card: WorkflowSuggestion
  agent: string
  open: boolean
  onOpenChange: (open: boolean) => void
  settings?: ReactNode
  usesWorktree: boolean
  onFile: () => void
  onAnother?: () => void
  onRevoke?: () => void
}) {
  const { t, i18n } = useTranslation(['session', 'tasks'])
  const source = card.source
  const { name } = workflowText(card.workflow, i18n.language)
  const from =
    card.purpose === 'save'
      ? t('workflow.card.source.save', { name })
      : source.kind === 'library'
        ? t('workflow.card.source.library', { name })
        : source.kind === 'marketplace'
          ? card.approves
            ? t('workflow.card.source.marketplaceAdd', { name, handle: source.handle })
            : t('workflow.card.source.marketplace', { name, handle: source.handle })
          : t('workflow.card.source.draft', { agent })
  const publisher =
    source.kind === 'marketplace' &&
    [
      `@${source.handle}`,
      source.official ? t('workflow.card.official') : null,
      source.installs !== null
        ? t('workflow.card.installs', { count: source.installs, value: count(source.installs) })
        : null,
      t('workflow.card.version', { version: source.version }),
    ]
      .filter(Boolean)
      .join(' · ')
  const where = usesWorktree ? t('workflow.card.may.worktree') : t('workflow.card.may.folder')
  const may = card.tools.length
    ? t('workflow.card.may.withTools', {
        where,
        tools: listOf(card.tools.map((tool) => tool.title)),
      })
    : where
  const act = (run: () => void) => () => {
    onOpenChange(false)
    run()
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={t('tasks:page.more')}
            title={t('tasks:page.more')}
          />
        }
      >
        <Glyph icon={MoreHorizontalIcon} size={14} />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        aria-label={t('tasks:page.more')}
        className="k-sgm"
      >
        {settings && (
          <section>
            <h6>{t('newSession.workflow.executionSettingsTitle')}</h6>
            <div className="k-sgm__picks">{settings}</div>
          </section>
        )}
        <section>
          <h6>{t('workflow.card.details')}</h6>
          <p>{from}</p>
          <dl>
            {publisher && (
              <>
                <dt>{t('workflow.card.publisher')}</dt>
                <dd>{publisher}</dd>
              </>
            )}
            <dt>{t('workflow.card.mayLabel')}</dt>
            <dd>{may}</dd>
          </dl>
          {card.approves && card.purpose !== 'save' && (
            <p>
              {source.kind === 'draft'
                ? t('workflow.card.approvesWritten')
                : t('workflow.card.approvesVersion')}
            </p>
          )}
        </section>
        <GlideList rows=".k-sgm__row" glideClassName="rounded-lg bg-(--thread-hover)">
          <button type="button" className="k-sgm__row" onClick={act(onFile)}>
            <Glyph icon={File01Icon} size={15} />
            {t('workflow.card.viewFile')}
          </button>
          {onAnother && (
            <button type="button" className="k-sgm__row" onClick={act(onAnother)}>
              <Glyph icon={WORKFLOW_ICON} size={15} />
              {t('workflow.card.another')}
            </button>
          )}
          {onRevoke && (
            <button
              type="button"
              className="k-sgm__row"
              title={t('workflow.card.revokeHint')}
              onClick={act(onRevoke)}
            >
              <Glyph icon={CancelCircleIcon} size={15} />
              {t('workflow.card.revoke')}
            </button>
          )}
        </GlideList>
      </PopoverContent>
    </Popover>
  )
}
