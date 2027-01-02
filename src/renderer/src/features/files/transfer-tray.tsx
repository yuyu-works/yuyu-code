// Floating bottom-right tray showing active and recent remote file downloads & uploads.

import { useEffect } from 'react'
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Download01Icon,
  FileUploadIcon,
  FolderOpenIcon,
  RefreshIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { CLIP_JOB_PREFIX } from '@shared/remote-desktop-files'
import type { RemoteTransferItem } from '@shared/remote/transfers'
import { Bar } from '@renderer/components/ui/bar'
import { hostRouteBadge } from '@renderer/features/settings/host-text'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from '@renderer/stores/hosts'
import { formatStorageBytes } from '@renderer/stores/remote-data-services'
import {
  cancelTransfer,
  clearCompletedTransfers,
  clearFailedTransfers,
  dismissTransfer,
  retryTransfer,
  startTransferListener,
  toggleTransferTray,
  useTransfersStore,
} from '@renderer/stores/transfers'

/** 28 high to press, without making the row any higher. */
const ICON_BUTTON =
  '-my-1 grid size-7 shrink-0 place-items-center rounded-md text-tertiary transition-colors hover:bg-muted hover:text-foreground'

function progressPercent(item: RemoteTransferItem): number | null {
  if (item.state === 'done') return 100
  if (item.bytesTotal === null || item.bytesTotal <= 0) return null
  return Math.max(0, Math.min(100, Math.round((item.bytesDone / item.bytesTotal) * 100)))
}

function progressSummary(item: RemoteTransferItem, t: TFunction<['files', 'yuyu']>): string {
  if (item.state === 'error') {
    if (item.failure) return t(`yuyu:transfers.failure.${item.failure}`)
    return item.error || t('transfer.error')
  }
  if (item.state === 'unconfirmed') return t('yuyu:transfers.unconfirmed')
  if (item.phase) return t(`yuyu:transfers.${item.phase}`)
  if (item.state === 'cancelled') return t('transfer.cancelled')
  if (item.state === 'done') {
    if (item.savedPath && item.id.startsWith(CLIP_JOB_PREFIX)) return t('yuyu:transfers.saved')
    const size = item.bytesTotal ?? item.bytesDone
    return size > 0
      ? t('transfer.doneWithSize', { size: formatStorageBytes(size) })
      : t('transfer.done')
  }
  if (item.bytesTotal !== null && item.bytesTotal > 0) {
    return `${formatStorageBytes(item.bytesDone)} / ${formatStorageBytes(item.bytesTotal)}`
  }
  return item.bytesDone > 0 ? formatStorageBytes(item.bytesDone) : t('transfer.starting')
}

/** The way the bytes go, which can be another than the host's session takes. */
function TransferRoute({ item }: { item: RemoteTransferItem }) {
  const { t } = useTranslation('settings')
  const host = useHostsStore((s) => s.status?.hosts?.find(({ id }) => id === item.hostId))
  const relayNodes = useHostsStore((s) => s.status?.relayNodes)
  if (!item.route) return null
  const { connection, ssh } = item.route
  const badge = hostRouteBadge(
    t,
    { relay: host?.relay, relayRoute: host?.relayRoute, connection, ssh: ssh && host?.ssh },
    relayNodes,
  )
  return badge && <span className="shrink-0">{badge.label}</span>
}

export function TransferTray() {
  const { t } = useTranslation(['files', 'yuyu'])
  const items = useTransfersStore((s) => s.items)
  const collapsed = useTransfersStore((s) => s.collapsed)

  useEffect(() => startTransferListener(), [])

  if (items.length === 0) return null

  const activeCount = items.filter((item) => item.state === 'running').length
  const hasClearable = items.some((item) => item.state !== 'running' && item.state !== 'error')
  const failedCount = items.filter((item) => item.state === 'error').length

  return (
    <aside
      aria-label={t('transfer.trayTitle')}
      className="fixed right-4 bottom-4 z-40 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-medium text-foreground"
          onClick={toggleTransferTray}
        >
          <HugeiconsIcon
            icon={collapsed ? ArrowUp01Icon : ArrowDown01Icon}
            size={14}
            strokeWidth={2}
            className="shrink-0 text-tertiary"
            aria-hidden
          />
          <span className="truncate">
            {activeCount > 0
              ? t('transfer.activeCount', { count: activeCount })
              : t('transfer.trayTitle')}
          </span>
        </button>
        {hasClearable ? (
          <button
            type="button"
            className="shrink-0 rounded px-1.5 py-0.5 text-xs text-tertiary transition-colors hover:bg-muted hover:text-foreground"
            onClick={clearCompletedTransfers}
          >
            {t('transfer.clearDone')}
          </button>
        ) : (
          failedCount >= 2 && (
            <button
              type="button"
              className="shrink-0 rounded px-1.5 py-0.5 text-xs text-tertiary transition-colors hover:bg-muted hover:text-foreground"
              onClick={clearFailedTransfers}
            >
              {t('transfer.clearFailed')}
            </button>
          )
        )}
      </div>
      {!collapsed && (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto">
          {items.map((item) => {
            const pct = progressPercent(item)
            const summaryClass =
              item.state === 'unconfirmed' ? 'min-w-0 flex-1' : 'min-w-0 flex-1 truncate'
            const canReveal =
              !isWeb &&
              item.direction === 'download' &&
              item.state === 'done' &&
              Boolean(item.savedPath)
            // Files copied together stop together, and one that can be tried again holds the rest.
            const cancelBatch =
              item.id.startsWith(CLIP_JOB_PREFIX) &&
              (item.state === 'running' || (item.state === 'error' && item.retryable))
                ? t('yuyu:transfers.cancelBatch', { name: item.name })
                : null
            return (
              <li key={item.id} className="flex flex-col gap-1.5 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <HugeiconsIcon
                    icon={
                      item.state === 'done'
                        ? CheckmarkCircle02Icon
                        : item.direction === 'upload'
                          ? FileUploadIcon
                          : Download01Icon
                    }
                    size={15}
                    strokeWidth={1.9}
                    className={
                      item.state === 'done'
                        ? 'shrink-0 text-success'
                        : item.state === 'error'
                          ? 'shrink-0 text-danger'
                          : 'shrink-0 text-tertiary'
                    }
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium" title={item.name}>
                    {item.name}
                  </span>
                  {canReveal && (
                    <button
                      type="button"
                      className={ICON_BUTTON}
                      title={t('transfer.reveal')}
                      aria-label={`${t('transfer.reveal')} ${item.name}`}
                      onClick={() => {
                        if (item.savedPath) void window.kettu.shell.showItem(item.savedPath)
                      }}
                    >
                      <HugeiconsIcon
                        icon={FolderOpenIcon}
                        size={13}
                        strokeWidth={1.9}
                        aria-hidden
                      />
                    </button>
                  )}
                  {item.state === 'error' && item.retryable !== false && !isWeb && (
                    <button
                      type="button"
                      className={ICON_BUTTON}
                      title={t('yuyu:transfers.retry')}
                      aria-label={`${t('yuyu:transfers.retry')} ${item.name}`}
                      onMouseDown={(event) => {
                        if (item.retryable) event.preventDefault()
                      }}
                      onClick={() => void retryTransfer(item.id)}
                    >
                      <HugeiconsIcon icon={RefreshIcon} size={13} strokeWidth={1.9} aria-hidden />
                    </button>
                  )}
                  {item.state === 'running' && item.cancelable === false ? null : item.state ===
                    'running' ? (
                    <button
                      type="button"
                      className={ICON_BUTTON}
                      title={cancelBatch ?? t('transfer.cancel')}
                      aria-label={cancelBatch ?? `${t('transfer.cancel')} ${item.name}`}
                      onClick={() => void cancelTransfer(item.id)}
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.9} aria-hidden />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={ICON_BUTTON}
                      title={cancelBatch ?? t('transfer.dismiss')}
                      aria-label={cancelBatch ?? `${t('transfer.dismiss')} ${item.name}`}
                      onClick={() => dismissTransfer(item.id)}
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.9} aria-hidden />
                    </button>
                  )}
                </div>
                {item.state === 'running' && (
                  <Bar
                    className="[--bar-fill:var(--primary)] [--bar-height:--spacing(1)]"
                    value={pct}
                  />
                )}
                <div className="flex items-center justify-between gap-2 text-caption text-tertiary tabular">
                  <span className={item.state === 'error' ? 'text-danger' : summaryClass}>
                    {progressSummary(item, t)}
                  </span>
                  {item.state !== 'error' && <TransferRoute item={item} />}
                  {item.state === 'running' && pct !== null && (
                    <span className="shrink-0">{pct}%</span>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
