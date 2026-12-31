import { useEffect, useMemo, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { storageBytes } from '@renderer/lib/format'
import { Icon } from '@renderer/components/affect/app-shell'
import {
  copyRemoteDesktopText,
  dismissRemoteDesktopClipboardNotice,
  ownsClipboard,
  remoteDesktopSessionKey,
  useRemoteDesktopSessionsStore,
} from '@renderer/stores/remote-desktop-sessions'
import './remote-desktop-viewer.css'

const LONG_SHOWN_MS = 8_000

export function useFileConfirmation(input: RefObject<HTMLTextAreaElement | null>) {
  return useMemo(() => {
    let bar: HTMLDivElement | null = null
    const held = new Set<string>()
    const focus = () => input.current?.focus({ preventScroll: true })
    return {
      bind(next: HTMLDivElement | null) {
        if (!next && bar?.contains(document.activeElement)) focus()
        bar = next
      },
      contains: (node: Node | null) => !!bar?.contains(node),
      local(event: KeyboardEvent<HTMLDivElement>) {
        const { key, code, repeat, target } = event
        if (event.type === 'keyup') return held.delete(code)
        if (!repeat) held.delete(code)
        const onBar = bar?.contains(target as Node)
        const activate = onBar && (key === 'Enter' || key === ' ')
        if (!held.has(code) && !(bar && (key === 'Tab' || key === 'Escape' || activate)))
          return false
        event.preventDefault()
        event.stopPropagation()
        if (repeat || !bar) return true
        held.add(code)
        const [accept, cancel] = bar.querySelectorAll('button')
        if (key === 'Tab') {
          const toCancel = onBar ? target === accept : event.shiftKey
          const next = toCancel ? cancel : accept
          next?.focus()
        } else {
          const action = key === 'Escape' ? cancel : (target as HTMLButtonElement)
          focus()
          action?.click()
        }
        return true
      },
    }
  }, [input])
}

/** Only the canvas controlling this computer can act on its clipboard. */
export function ClipboardBanner({
  canvas,
  hostId,
  host,
  confirmationRef,
  capturing,
}: {
  capturing?: boolean
  confirmationRef?: Ref<HTMLDivElement>
  canvas: RefObject<HTMLCanvasElement | null>
  hostId: string | null
  host: string
}) {
  const { t } = useTranslation(['remoteDesktop', 'common', 'yuyu'])
  const current = () => ownsClipboard(hostId, canvas.current)
  const notice = useRemoteDesktopSessionsStore((state) =>
    current() ? state.byKey[remoteDesktopSessionKey(hostId)]?.clipboardNotice : null,
  )
  useEffect(() => {
    if (!notice) return
    if (
      ![
        'long',
        'large',
        'stored',
        'imageUnavailable',
        'folder',
        'fileFailed',
        'fileStored',
        'pasteAgain',
        'downloaded',
        'unsupportedFiles',
        'dropped',
      ].includes(notice.kind)
    )
      return
    const timer = setTimeout(() => dismissRemoteDesktopClipboardNotice(hostId), LONG_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [hostId, notice])

  if (!notice) return null
  // Keep the stage focused. Blurring it cancels the paste before the button click.
  return (
    <div
      ref={'accept' in notice ? confirmationRef : undefined}
      data-captures-keys={('accept' in notice && capturing) || undefined}
      className="k-rd-banner"
      role="status"
      onMouseDown={(event) => event.preventDefault()}
      onClickCapture={(event) => {
        if (!current()) event.stopPropagation()
      }}
    >
      <span className="k-rd-banner__lead">
        <Icon icon={InformationCircleIcon} size={15} />
        <span>
          {notice.kind === 'fileRetry' || (notice.kind === 'fileFailed' && notice.failure)
            ? t('viewer.clipboard.fileFailure', {
                reason: t(`yuyu:transfers.failure.${notice.failure!}`),
              })
            : notice.kind === 'progress'
              ? t('viewer.clipboard.progress', { percent: notice.percent })
              : 'count' in notice
                ? t(`viewer.clipboard.${notice.kind}`, {
                    count: notice.count,
                    size: storageBytes(notice.total),
                  })
                : t(`viewer.clipboard.${notice.kind}`, { host })}
        </span>
      </span>
      {notice.kind === 'fileRetry' && (
        <button type="button" className="k-rd-btn" data-v="primary" onClick={notice.retry}>
          {t('yuyu:transfers.retry')}
        </button>
      )}
      {notice.kind === 'dropped' && (
        <button type="button" className="k-rd-btn" data-v="primary" onClick={notice.show}>
          {t('viewer.clipboard.show')}
        </button>
      )}
      {'accept' in notice && (
        <button type="button" className="k-rd-btn" data-v="primary" onClick={notice.accept}>
          {t(notice.kind === 'files' ? 'viewer.clipboard.take' : 'viewer.clipboard.send')}
        </button>
      )}
      {'cancel' in notice && (
        <button type="button" className="k-rd-btn" onClick={notice.cancel}>
          {t('common:actions.cancel')}
        </button>
      )}
      {(notice.kind === 'blocked' || notice.kind === 'imageBlocked') && (
        <button
          type="button"
          className="k-rd-btn"
          data-v="primary"
          onClick={() =>
            notice.kind === 'blocked'
              ? copyRemoteDesktopText(hostId, notice.text)
              : void notice.retry()
          }
        >
          {t('viewer.clipboard.copy')}
        </button>
      )}
    </div>
  )
}
