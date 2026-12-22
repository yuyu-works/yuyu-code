// Generation batches (flow layout) and job progress cards (split layout), hydrated from the
// host-authoritative job runtime (`yuyu.jobs@1`) with distinct address-restricted / connection /
// download-domain failure cards, loading / empty / error states, and separated safe recovery vs.
// billed regenerate actions.

import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PLUGIN_JOB_LIMITS,
  type PluginJobCardView,
  type PluginJobFailureCode,
  type PluginJobItem,
} from '@shared/plugin-jobs'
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
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Spinner } from '@renderer/components/ui/spinner'
import { toast } from '@renderer/components/ui/toast'
import { Glyph } from '@renderer/features/shell/glyph'
import { clockTime, longAgo } from '@renderer/lib/format'
import { isWeb } from '@renderer/lib/platform'
import { useNow } from '@renderer/lib/use-now'
import {
  cancelPluginJob,
  checkPluginJobStatus,
  loadPluginJob,
  retryPluginJobDownload,
  usePluginJobs,
} from '@renderer/stores/plugin-jobs'
import { openPluginProfiles } from '@renderer/stores/plugin-profiles'
import { JobPicture } from './job-picture'
import { jobPictures, type JobPictureItem } from './job-pictures'
import { useActionState, usePage } from './page-context'
import { PAGE_ICONS } from './page-icons'
import { MediaThumb } from './page-media'

const JOB_ID_RE = /^job_[A-Za-z0-9_-]{8,64}$/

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

function useManagedJob(pluginId: string, jobId: string) {
  const managed = !isWeb && JOB_ID_RE.test(jobId)
  const liveJob = usePluginJobs((state) => (managed ? state.jobsById[jobId] : undefined))
  const loading = usePluginJobs((state) => (managed ? Boolean(state.loadingByJob[jobId]) : false))
  const loadError = usePluginJobs((state) => (managed ? (state.errorByJob[jobId] ?? null) : null))

  useEffect(() => {
    if (managed) void loadPluginJob(pluginId, jobId)
  }, [managed, pluginId, jobId])

  return { managed, liveJob, loading, loadError }
}

function JobAction({ button, job }: { button: PageButton; job: string }) {
  const { t } = useTranslation(['plugin-pages', 'yuyu'])
  const action = useActionState(button.action, button.disabled, job)
  const variant =
    button.variant === 'primary'
      ? 'default'
      : button.variant === 'danger'
        ? 'destructive-outline'
        : button.variant === 'quiet'
          ? 'quiet'
          : 'outline'
  const note =
    button.hint ??
    (button.cost === 'maybe' ? t('yuyu:pluginJobs.card.actions.mayChargeAgain') : undefined)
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

function focusServicePicker(): boolean {
  const picker = document.querySelector<HTMLElement>('.kpp-service')
  if (!picker) return false
  picker.focus()
  picker.scrollIntoView({ block: 'nearest' })
  return true
}

export interface JobFailureNoticeProps {
  failureCode?: PluginJobFailureCode
  state: PageJobState
  sent: boolean
  pluginId: string
  profileLabel?: string
  model?: string
  busyAction?: string | null
  canCheckStatus?: boolean
  canRetryDownload?: boolean
  onOpenSettings?: () => void
  onSwitchService?: () => void
  onCheckStatus?: () => void
  onRetryDownload?: () => void
}

/**
 * Host-controlled failure and status explanation card distinguishing address restriction,
 * unapproved download domains, connection failure (sent vs. unsent), and unconfirmed results.
 */
export function JobFailureNotice({
  failureCode,
  state,
  sent,
  pluginId,
  profileLabel,
  model,
  busyAction,
  canCheckStatus,
  canRetryDownload,
  onOpenSettings,
  onSwitchService,
  onCheckStatus,
  onRetryDownload,
}: JobFailureNoticeProps) {
  const { t } = useTranslation('yuyu')
  const tone: 'danger' | 'warning' | 'neutral' =
    state === 'unknown' || state === 'partial' || failureCode === 'download_domain_blocked'
      ? 'warning'
      : state === 'declined' || state === 'expired' || state === 'cancelled'
        ? 'neutral'
        : 'danger'

  let title: string
  let body: string
  if (state === 'unknown' && !failureCode) {
    title = t('pluginJobs.card.unknownTitle')
    body = t('pluginJobs.card.unknownExplain')
  } else if (failureCode === 'connection_failed' || failureCode === 'expired') {
    title = t(`pluginJobs.card.failure.${failureCode}.title`)
    body = sent
      ? t(`pluginJobs.card.failure.${failureCode}.bodySent`)
      : t(`pluginJobs.card.failure.${failureCode}.bodyNotSent`)
  } else if (failureCode) {
    title = t(`pluginJobs.card.failure.${failureCode}.title`)
    body = t(`pluginJobs.card.failure.${failureCode}.body`)
  } else {
    return null
  }

  const handleOpenSettings = () => {
    if (onOpenSettings) onOpenSettings()
    else openPluginProfiles({ pluginId })
  }

  const handleSwitchService = () => {
    if (onSwitchService) onSwitchService()
    else if (!focusServicePicker()) openPluginProfiles({ pluginId })
  }

  const showAddressActions = failureCode === 'address_restricted'
  // The texts for a lost connection and for an unknown outcome without a cause say it already.
  const showChargeNote =
    sent &&
    state !== 'succeeded' &&
    failureCode !== 'connection_failed' &&
    !(state === 'unknown' && !failureCode)
  const showNotSentNote =
    !sent &&
    state === 'failed' &&
    failureCode !== 'address_restricted' &&
    failureCode !== 'connection_failed' &&
    failureCode !== 'declined' &&
    failureCode !== 'expired'

  return (
    <div className="kpp-job-failure" data-tone={tone} role="status">
      <span className="kpp-job-failure__icon" aria-hidden="true">
        <Glyph
          icon={failureCode === 'address_restricted' ? PAGE_ICONS.lock : PAGE_ICONS.alert}
          size={15}
        />
      </span>
      <div className="kpp-job-failure__body">
        <div className="kpp-job-failure__head">
          <b className="kpp-job-failure__title">{title}</b>
          {profileLabel && (
            <span className="kpp-job-failure__service">
              <bdi>{profileLabel}</bdi>
              {model ? ` · ${model}` : ''}
            </span>
          )}
        </div>
        <p className="kpp-job-failure__text">{body}</p>
        {showChargeNote && (
          <p className="kpp-job-failure__charge">{t('pluginJobs.card.sentMayBeCharged')}</p>
        )}
        {showNotSentNote && (
          <p className="kpp-job-failure__safe">{t('pluginJobs.card.notSentSafe')}</p>
        )}
        {(showAddressActions || canCheckStatus || canRetryDownload) && (
          <div className="kpp-job-failure__actions">
            {showAddressActions && (
              <>
                <Button size="xs" variant="outline" onClick={handleOpenSettings}>
                  <Glyph icon={PAGE_ICONS.settings} size={13} data-icon="inline-start" />
                  {t('pluginJobs.card.actions.openSettings')}
                </Button>
                <Button size="xs" variant="quiet" onClick={handleSwitchService}>
                  {t('pluginJobs.card.actions.switchService')}
                </Button>
              </>
            )}
            {canCheckStatus && onCheckStatus && (
              <Button
                size="xs"
                variant="outline"
                disabled={busyAction !== null && busyAction !== undefined}
                onClick={onCheckStatus}
              >
                {busyAction === 'check' ? (
                  <Spinner className="size-3" />
                ) : (
                  <Glyph icon={PAGE_ICONS.reload} size={13} data-icon="inline-start" />
                )}
                {t('pluginJobs.card.actions.checkStatus')}
              </Button>
            )}
            {canRetryDownload && onRetryDownload && (
              <Button
                size="xs"
                variant="outline"
                disabled={busyAction !== null && busyAction !== undefined}
                onClick={onRetryDownload}
              >
                {busyAction === 'retryDownload' ? (
                  <Spinner className="size-3" />
                ) : (
                  <Glyph icon={PAGE_ICONS.reload} size={13} data-icon="inline-start" />
                )}
                {t('pluginJobs.card.actions.retryDownload')}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function hasVisibleHostControls(liveJob?: PluginJobCardView): boolean {
  if (!liveJob) return false
  return Boolean(
    liveJob.canCancel ||
    liveJob.canStop ||
    (liveJob.canCheckStatus && liveJob.state !== 'unknown') ||
    (liveJob.canRetryDownload && !liveJob.failureCode),
  )
}

function HostJobControls({
  liveJob,
  pluginId,
  busyAction,
  onCancel,
  onCheckStatus,
  onRetryDownload,
}: {
  liveJob: PluginJobCardView
  pluginId: string
  busyAction: string | null
  onCancel: () => void
  onCheckStatus: () => void
  onRetryDownload: () => void
}) {
  const { t } = useTranslation('yuyu')
  if (!hasVisibleHostControls(liveJob)) return null
  return (
    <span className="kpp-job-safe-acts" data-plugin={pluginId}>
      {(liveJob.canCancel || liveJob.canStop) && (
        <Button size="xs" variant="outline" disabled={busyAction !== null} onClick={onCancel}>
          {busyAction === 'cancel' && <Spinner className="size-3" />}
          {liveJob.canStop
            ? t('pluginJobs.card.actions.stop')
            : t('pluginJobs.card.actions.cancel')}
        </Button>
      )}
      {liveJob.canCheckStatus && liveJob.state !== 'unknown' && (
        <Button size="xs" variant="outline" disabled={busyAction !== null} onClick={onCheckStatus}>
          {busyAction === 'check' && <Spinner className="size-3" />}
          {t('pluginJobs.card.actions.checkStatus')}
        </Button>
      )}
      {liveJob.canRetryDownload && !liveJob.failureCode && (
        <Button
          size="xs"
          variant="outline"
          disabled={busyAction !== null}
          onClick={onRetryDownload}
        >
          {busyAction === 'retryDownload' && <Spinner className="size-3" />}
          {t('pluginJobs.card.actions.retryDownload')}
        </Button>
      )}
    </span>
  )
}

function BatchCellView({
  cell,
  liveItem,
  active,
  pictures,
  progress,
  canRetryItem,
  retrying,
  onRetryItem,
}: {
  cell: PageBatchCell
  liveItem?: PluginJobItem
  active: boolean
  pictures: JobPictureItem[]
  progress?: number
  canRetryItem?: boolean
  retrying?: boolean
  onRetryItem?: () => void
}) {
  const { t } = useTranslation(['plugin-pages', 'yuyu'])
  const effectiveRef = liveItem?.ref ?? cell.ref
  const effectiveWidth = liveItem?.width ?? cell.width
  const effectiveHeight = liveItem?.height ?? cell.height
  const ratio = effectiveHeight > 0 ? effectiveWidth / effectiveHeight : 1
  const cellStyle = { '--kpp-cell-ar': String(ratio) } as CSSProperties
  const state: PageBatchCell['state'] = liveItem
    ? liveItem.state === 'pending' || liveItem.state === 'downloading'
      ? // A stopped job leaves the items it had not fetched as they were.
        !active
        ? 'stopped'
        : liveItem.state === 'pending'
          ? 'queued'
          : 'running'
      : liveItem.state
    : (cell.state ?? (effectiveRef ? 'ready' : 'waiting'))

  if (effectiveRef && state === 'ready') {
    const media = { ref: effectiveRef, width: effectiveWidth, height: effectiveHeight }
    const picture = liveItem && pictures.find((item) => item.source.index === liveItem.index)
    return (
      <div className="kpp-cell" data-state="ready" style={cellStyle}>
        {picture ? (
          <JobPicture item={picture} batch={pictures} media={media} />
        ) : (
          <MediaThumb media={media} />
        )}
      </div>
    )
  }
  const label =
    liveItem?.errorCode === 'download_domain_blocked'
      ? t('yuyu:pluginJobs.card.failure.download_domain_blocked.title')
      : (cell.label ??
        (state === 'running' && progress !== undefined ? `${progress}%` : t(`cell.${state}`)))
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
        <div className="kpp-cell__stack">
          <span className="kpp-cell__label">{label}</span>
          {canRetryItem && onRetryItem && (
            <Button
              size="xs"
              variant="outline"
              disabled={retrying}
              onClick={onRetryItem}
              className="kpp-cell__retry"
            >
              {retrying && <Spinner className="size-3" />}
              {t('yuyu:pluginJobs.card.actions.retryDownload')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function splitActions(actions?: readonly PageButton[]) {
  const safe: PageButton[] = []
  const billed: PageButton[] = []
  for (const button of actions ?? []) {
    if (button.cost === 'maybe') billed.push(button)
    else safe.push(button)
  }
  return { safe, billed }
}

export function BatchRow({ node }: { node: PageBatchRow }) {
  const { t } = useTranslation(['plugin-pages', 'yuyu'])
  const page = usePage()
  const now = useNow()
  const narrow = page.widthClass === 'narrow'
  const pluginId = page.surface.pluginId
  const { managed, liveJob, loading, loadError } = useManagedJob(pluginId, node.job)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const state: PageJobState = liveJob?.state ?? node.state
  const progress = liveJob?.progress ?? node.progress
  const active = ACTIVE_STATES.has(state)
  const showFailure = Boolean(
    liveJob && (liveJob.failureCode || liveJob.state === 'unknown' || liveJob.state === 'partial'),
  )
  const { safe: safePluginActions, billed: billedPluginActions } = splitActions(node.actions)
  const pictures = useMemo(
    () => (liveJob ? jobPictures(liveJob, node.prompt) : []),
    [liveJob, node.prompt],
  )
  // Results past their time go without an error; a download that failed carries one.
  const cleared =
    pictures.length === 0 &&
    Boolean(liveJob?.items.some((item) => item.state === 'missing' && !item.errorCode))

  const runHostAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction !== null) return
    setBusyAction(key)
    try {
      await fn()
    } catch {
      toast(t('yuyu:pluginJobs.card.actions.actionFailed'), undefined, { tone: 'warning' })
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <article
      className="kpp-batch"
      data-state={state}
      data-narrow={narrow || undefined}
      data-kpp-focus={node.job}
    >
      <header className="kpp-batch__head">
        <div className="kpp-batch__title-row">
          <p className="kpp-batch__prompt">{node.prompt}</p>
          <span className="kpp-batch__meta">
            {[
              node.meta ?? (liveJob ? `${liveJob.profileLabel} · ${liveJob.model}` : null),
              node.time !== undefined ? longAgo(node.time, now) : null,
            ]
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
          <Badge variant={JOB_TONE[state]}>
            {active && <Spinner className="size-2.5" />}
            {t(`job.${state}`)}
            {state === 'running' && progress !== undefined ? ` ${progress}%` : ''}
          </Badge>
          {!showFailure && node.reason && <span className="kpp-batch__reason">{node.reason}</span>}
          <span className="kpp-batch__actions">
            {liveJob && (
              <HostJobControls
                liveJob={liveJob}
                pluginId={pluginId}
                busyAction={busyAction}
                onCancel={() =>
                  void runHostAction('cancel', () => cancelPluginJob(pluginId, node.job))
                }
                onCheckStatus={() =>
                  void runHostAction('check', () => checkPluginJobStatus(pluginId, node.job))
                }
                onRetryDownload={() =>
                  void runHostAction('retryDownload', () =>
                    retryPluginJobDownload(pluginId, node.job),
                  )
                }
              />
            )}
            {safePluginActions.map((button) => (
              <JobAction key={button.action} button={button} job={node.job} />
            ))}
            {billedPluginActions.length > 0 && (
              <span
                className="kpp-job-split"
                data-separated={
                  Boolean(hasVisibleHostControls(liveJob) || safePluginActions.length) || undefined
                }
              >
                {billedPluginActions.map((button) => (
                  <JobAction key={button.action} button={button} job={node.job} />
                ))}
              </span>
            )}
          </span>
        </div>
      </header>
      {managed && loading && !liveJob && (
        <div
          className="kpp-job-skel"
          aria-busy="true"
          aria-label={t('yuyu:pluginJobs.card.loading')}
        >
          <Skeleton className="kpp-skel-line" />
          <Skeleton className="kpp-skel-line" data-short="" />
        </div>
      )}

      {managed && loadError && !liveJob && (
        <div className="kpp-job-load-err" role="alert">
          <span>{t('yuyu:pluginJobs.card.loadError')}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void loadPluginJob(pluginId, node.job, true)}
          >
            {t('yuyu:pluginJobs.card.retryLoad')}
          </Button>
        </div>
      )}

      {showFailure && liveJob && (
        <JobFailureNotice
          failureCode={liveJob.failureCode}
          state={liveJob.state}
          sent={liveJob.sent}
          pluginId={pluginId}
          profileLabel={liveJob.profileLabel}
          model={liveJob.model}
          busyAction={busyAction}
          canCheckStatus={liveJob.canCheckStatus}
          canRetryDownload={liveJob.canRetryDownload}
          onCheckStatus={() =>
            void runHostAction('check', () => checkPluginJobStatus(pluginId, node.job))
          }
          onRetryDownload={() =>
            void runHostAction('retryDownload', () => retryPluginJobDownload(pluginId, node.job))
          }
        />
      )}

      {cleared ? (
        <div className="kpp-job-empty">
          {t('yuyu:pluginJobs.image.cleared', {
            minutes: PLUGIN_JOB_LIMITS.tempResultMs / 60_000,
          })}
        </div>
      ) : node.cells.length > 0 ? (
        <div
          className="kpp-batch__cells"
          data-count={node.cells.length}
          style={{ '--kpp-cols': String(Math.min(node.cells.length, 4)) } as CSSProperties}
        >
          {node.cells.map((cell, i) => {
            const liveItem = liveJob?.items.find((item) => item.index === i)
            const retryableError = liveJob?.errors.some(
              (err) => err.index === i && err.retryableDownload,
            )
            return (
              <BatchCellView
                key={liveItem?.ref ?? cell.ref ?? i}
                cell={cell}
                liveItem={liveItem}
                active={active}
                pictures={pictures}
                progress={progress}
                canRetryItem={Boolean(retryableError && liveJob?.canRetryDownload)}
                retrying={busyAction === `retryItem:${i}`}
                onRetryItem={() =>
                  void runHostAction(`retryItem:${i}`, () =>
                    retryPluginJobDownload(pluginId, node.job, i),
                  )
                }
              />
            )
          })}
        </div>
      ) : (
        !active &&
        !showFailure &&
        !loading &&
        !loadError && (
          <div className="kpp-job-empty">
            <span>{t('yuyu:pluginJobs.card.empty')}</span>
          </div>
        )
      )}
      {pictures.length > 0 && liveJob?.resultsExpireAt !== undefined && (
        <p className="kpp-batch__kept">
          {t('yuyu:pluginJobs.image.keptUntil', { time: clockTime(liveJob.resultsExpireAt) })}
        </p>
      )}
    </article>
  )
}

export function ProgressCard({ node }: { node: PageProgress }) {
  const { t } = useTranslation(['plugin-pages', 'yuyu'])
  const page = usePage()
  const pluginId = page.surface.pluginId
  const { managed, liveJob, loading, loadError } = useManagedJob(pluginId, node.job)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const state: PageJobState = liveJob?.state ?? node.state
  const progress = liveJob?.progress ?? node.progress
  const active = ACTIVE_STATES.has(state)
  const showFailure = Boolean(
    liveJob && (liveJob.failureCode || liveJob.state === 'unknown' || liveJob.state === 'partial'),
  )
  const { safe: safePluginActions, billed: billedPluginActions } = splitActions(node.actions)

  const runHostAction = async (key: string, fn: () => Promise<void>) => {
    if (busyAction !== null) return
    setBusyAction(key)
    try {
      await fn()
    } catch {
      toast(t('yuyu:pluginJobs.card.actions.actionFailed'), undefined, { tone: 'warning' })
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div
      className="kpp-progress"
      data-state={state}
      data-narrow={page.widthClass === 'narrow' || undefined}
      data-kpp-focus={node.job}
    >
      <div className="kpp-progress__top">
        <div className="kpp-progress__title">
          {(node.title || liveJob?.profileLabel) && (
            <b>{node.title ?? `${liveJob?.profileLabel} · ${liveJob?.model}`}</b>
          )}
          <Badge variant={JOB_TONE[state]}>
            {active && <Spinner className="size-2.5" />}
            {t(`job.${state}`)}
          </Badge>
        </div>
        {!showFailure && node.reason && <p className="kpp-progress__reason">{node.reason}</p>}
      </div>

      {managed && loading && !liveJob && (
        <div
          className="kpp-job-skel"
          aria-busy="true"
          aria-label={t('yuyu:pluginJobs.card.loading')}
        >
          <Skeleton className="kpp-skel-line" />
          <Skeleton className="kpp-skel-line" data-short="" />
        </div>
      )}

      {managed && loadError && !liveJob && (
        <div className="kpp-job-load-err" role="alert">
          <span>{t('yuyu:pluginJobs.card.loadError')}</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void loadPluginJob(pluginId, node.job, true)}
          >
            {t('yuyu:pluginJobs.card.retryLoad')}
          </Button>
        </div>
      )}

      {active && (
        <Progress
          value={progress ?? null}
          className="kpp-progress__bar"
          aria-label={t(`job.${state}`)}
        />
      )}

      {showFailure && liveJob && (
        <JobFailureNotice
          failureCode={liveJob.failureCode}
          state={liveJob.state}
          sent={liveJob.sent}
          pluginId={pluginId}
          profileLabel={liveJob.profileLabel}
          model={liveJob.model}
          busyAction={busyAction}
          canCheckStatus={liveJob.canCheckStatus}
          canRetryDownload={liveJob.canRetryDownload}
          onCheckStatus={() =>
            void runHostAction('check', () => checkPluginJobStatus(pluginId, node.job))
          }
          onRetryDownload={() =>
            void runHostAction('retryDownload', () => retryPluginJobDownload(pluginId, node.job))
          }
        />
      )}

      {(liveJob || (node.actions && node.actions.length > 0)) && (
        <div className="kpp-progress__actions">
          {liveJob && (
            <HostJobControls
              liveJob={liveJob}
              pluginId={pluginId}
              busyAction={busyAction}
              onCancel={() =>
                void runHostAction('cancel', () => cancelPluginJob(pluginId, node.job))
              }
              onCheckStatus={() =>
                void runHostAction('check', () => checkPluginJobStatus(pluginId, node.job))
              }
              onRetryDownload={() =>
                void runHostAction('retryDownload', () =>
                  retryPluginJobDownload(pluginId, node.job),
                )
              }
            />
          )}
          {safePluginActions.map((button) => (
            <JobAction key={button.action} button={button} job={node.job} />
          ))}
          {billedPluginActions.length > 0 && (
            <span
              className="kpp-job-split"
              data-separated={
                Boolean(hasVisibleHostControls(liveJob) || safePluginActions.length) || undefined
              }
            >
              {billedPluginActions.map((button) => (
                <JobAction key={button.action} button={button} job={node.job} />
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
