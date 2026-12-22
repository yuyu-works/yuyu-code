// Generation batches (flow layout) and job progress cards (split layout), drawn with the app's
// status colors, progress bar, placeholders and separated retry / regenerate actions.

import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  PageBatchCell,
  PageBatchRow,
  PageButton,
  PageJobState,
  PageProgress,
} from '@shared/plugin-pages'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Progress } from '@renderer/components/ui/progress'
import { Spinner } from '@renderer/components/ui/spinner'
import { Glyph } from '@renderer/features/shell/glyph'
import { longAgo } from '@renderer/lib/format'
import { useNow } from '@renderer/lib/use-now'
import { useActionState, usePage } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { MediaThumb } from './page-media'

const JOB_TONE: Record<PageJobState, 'neutral' | 'info' | 'success' | 'warning' | 'error'> = {
  awaitingConsent: 'warning',
  declined: 'neutral',
  expired: 'neutral',
  queued: 'info',
  submitting: 'info',
  running: 'info',
  downloading: 'info',
  succeeded: 'success',
  partial: 'warning',
  failed: 'error',
  cancelled: 'neutral',
  unknown: 'warning',
}

const ACTIVE_STATES: ReadonlySet<PageJobState> = new Set([
  'queued',
  'submitting',
  'running',
  'downloading',
])

function JobAction({ button, job }: { button: PageButton; job: string }) {
  const { t } = useTranslation('plugin-pages')
  const action = useActionState(button.action, button.disabled, job)
  const variant =
    button.variant === 'primary'
      ? 'default'
      : button.variant === 'danger'
        ? 'destructive-outline'
        : button.variant === 'quiet'
          ? 'quiet'
          : 'outline'
  const note = button.hint ?? (button.cost === 'maybe' ? t('summary.maybeCost') : undefined)
  return (
    <span className="kpp-job-act">
      <Button size="xs" variant={variant} disabled={action.disabled} onClick={action.press}>
        {action.running ? (
          <Spinner className="size-3" />
        ) : (
          button.icon && <Glyph icon={PAGE_ICONS[button.icon]} size={13} data-icon="inline-start" />
        )}
        {button.label}
      </Button>
      {note && (
        <span className="kpp-job-act__hint" data-cost={button.cost === 'maybe' || undefined}>
          {note}
        </span>
      )}
    </span>
  )
}

function BatchCellView({ cell, progress }: { cell: PageBatchCell; progress?: number }) {
  const { t } = useTranslation('plugin-pages')
  const state = cell.state ?? (cell.ref ? 'ready' : 'waiting')
  const ratio = cell.height > 0 ? cell.width / cell.height : 1
  const cellStyle = { '--kpp-cell-ar': String(ratio) } as CSSProperties
  if (cell.ref && state === 'ready') {
    return (
      <div className="kpp-cell" data-state="ready" style={cellStyle}>
        <MediaThumb media={{ ref: cell.ref, width: cell.width, height: cell.height }} />
      </div>
    )
  }
  const label =
    cell.label ??
    (state === 'running' && progress !== undefined ? `${progress}%` : t(`cell.${state}`))
  return (
    <div
      className="kpp-cell kpp-cell--placeholder"
      data-state={state}
      style={{ ...cellStyle, aspectRatio: `${cell.width} / ${cell.height}` }}
    >
      {(state === 'running' || state === 'queued') && (
        <span className="kpp-cell__pill">
          {state === 'running' && <Spinner className="size-3" />}
          <span>{label}</span>
        </span>
      )}
      {state !== 'running' && state !== 'queued' && (
        <span className="kpp-cell__label">{label}</span>
      )}
    </div>
  )
}

export function BatchRow({ node }: { node: PageBatchRow }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const now = useNow()
  const narrow = page.widthClass === 'narrow'
  const active = ACTIVE_STATES.has(node.state)
  return (
    <article
      className="kpp-batch"
      data-state={node.state}
      data-narrow={narrow || undefined}
      data-kpp-focus={node.job}
    >
      <header className="kpp-batch__head">
        <div className="kpp-batch__title-row">
          <p className="kpp-batch__prompt">{node.prompt}</p>
          <span className="kpp-batch__meta">
            {[node.meta, node.time !== undefined ? longAgo(node.time, now) : null]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {node.refs && node.refs.length > 0 && (
            <span
              className="kpp-batch__refs"
              aria-label={t('summary.refs', { count: node.refs.length })}
            >
              {node.refs.slice(0, 4).map((ref) => (
                <MediaThumb key={ref.ref} media={ref} className="kpp-batch__ref" />
              ))}
            </span>
          )}
        </div>
        <div className="kpp-batch__status">
          <Badge variant={JOB_TONE[node.state]}>
            {active && <Spinner className="size-2.5" />}
            {t(`job.${node.state}`)}
            {node.state === 'running' && node.progress !== undefined ? ` ${node.progress}%` : ''}
          </Badge>
          {node.reason && <span className="kpp-batch__reason">{node.reason}</span>}
          {node.actions && node.actions.length > 0 && (
            <span className="kpp-batch__actions">
              {node.actions.map((button) => (
                <JobAction key={button.action} button={button} job={node.job} />
              ))}
            </span>
          )}
        </div>
      </header>
      {node.cells.length > 0 && (
        <div
          className="kpp-batch__cells"
          data-count={node.cells.length}
          style={{ '--kpp-cols': String(Math.min(node.cells.length, 4)) } as CSSProperties}
        >
          {node.cells.map((cell, i) => (
            <BatchCellView key={cell.ref ?? i} cell={cell} progress={node.progress} />
          ))}
        </div>
      )}
    </article>
  )
}

export function ProgressCard({ node }: { node: PageProgress }) {
  const { t } = useTranslation('plugin-pages')
  const page = usePage()
  const active = ACTIVE_STATES.has(node.state)
  return (
    <div
      className="kpp-progress"
      data-state={node.state}
      data-narrow={page.widthClass === 'narrow' || undefined}
      data-kpp-focus={node.job}
    >
      <div className="kpp-progress__top">
        <div className="kpp-progress__title">
          {node.title && <b>{node.title}</b>}
          <Badge variant={JOB_TONE[node.state]}>
            {active && <Spinner className="size-2.5" />}
            {t(`job.${node.state}`)}
          </Badge>
        </div>
        {node.reason && <p className="kpp-progress__reason">{node.reason}</p>}
      </div>
      {active && (
        <Progress
          value={node.progress ?? null}
          className="kpp-progress__bar"
          aria-label={t(`job.${node.state}`)}
        />
      )}
      {node.actions && node.actions.length > 0 && (
        <div className="kpp-progress__actions">
          {node.actions.map((button) => (
            <JobAction key={button.action} button={button} job={node.job} />
          ))}
        </div>
      )}
    </div>
  )
}
