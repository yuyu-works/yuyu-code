import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import {
  ArrowUp02Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  DragDropVerticalIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import type { PermissionPanelApi, PermissionPanelState } from '@shared/computer-overlay'
import { macPanel as en } from '@shared/locales/en/mac-permissions.json'
import { macPanel as zh } from '@shared/locales/zh-CN/mac-permissions.json'
import { productName } from '@shared/yuyu/brand'
import {
  macControlPermission,
  macScreenPermission,
  macPermissionGuide,
  type MacPermission,
} from '@shared/yuyu/mac-permissions'
import icon from '@renderer/assets/yuyu-icon.svg'
import { overlayI18n } from '@renderer/components/control/overlay-i18n'

overlayI18n.addResourceBundle('en', 'mac-permissions', { macPanel: en })
overlayI18n.addResourceBundle('zh-CN', 'mac-permissions', { macPanel: zh })

export function PermissionPanel({ api }: { api: PermissionPanelApi }) {
  const [state, setState] = useState<PermissionPanelState>()
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing) api.close()
    }
    document.addEventListener('keydown', escape)
    const off = api.onState(setState)
    return () => {
      off()
      document.removeEventListener('keydown', escape)
    }
  }, [api])
  if (!state) return null
  return <Instructions api={api} state={state} />
}

function Instructions({ api, state }: { api: PermissionPanelApi; state: PermissionPanelState }) {
  const { locale, version, permission, stage, index, count, next } = state
  const { t } = useTranslation('mac-permissions', {
    i18n: overlayI18n,
    lng: locale,
    keyPrefix: 'macPanel',
  })
  const guide = macPermissionGuide(permission, locale, version)
  const name = productName(locale)
  const panel = useRef<HTMLElement>(null)
  const [dragging, setDragging] = useState(false)
  const pane = (kind: MacPermission) =>
    kind === 'accessibility'
      ? macControlPermission(locale, version)
      : kind === 'screen-recording'
        ? macScreenPermission(locale, version)
        : t('disk')
  const title =
    stage === 'guide'
      ? guide.title
      : stage === 'granted'
        ? t('granted', { permission: pane(permission) })
        : t(stage)
  const note =
    stage === 'granted' && next
      ? t('next', { permission: pane(next) })
      : stage === 'done' && state.remoteDesktop
        ? t('remote')
        : null
  useLayoutEffect(() => {
    document.title = title
    document.documentElement.lang = locale
    document.documentElement.dataset.theme = state.dark ? 'dark' : 'light'
    document.documentElement.dataset.reduceMotion = state.reduceMotion ? 'always' : 'system'
  }, [locale, title, state.dark, state.reduceMotion])
  useLayoutEffect(() => {
    const element = panel.current!
    const observer = new ResizeObserver(() => api.height(element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [api])
  const drag = (event: DragEvent) => {
    event.preventDefault()
    if (dragging) return
    setDragging(true)
    void api
      .drag()
      .catch(() => false)
      .finally(() => setDragging(false))
  }
  const tile = guide.kind === 'drag'
  const handle = (
    <div
      className={tile ? 'kcp-tile' : 'kcp-icon'}
      draggable
      onDragStart={drag}
      data-dragging={dragging || undefined}
      role="img"
      aria-label={t('drag', { name })}
    >
      {tile && (
        <HugeiconsIcon icon={DragDropVerticalIcon} size={16} strokeWidth={1.9} aria-hidden />
      )}
      <img src={icon} alt="" draggable={false} width={tile ? 30 : 40} height={tile ? 30 : 40} />
      {tile && <b>{name}</b>}
    </div>
  )
  return (
    <main
      ref={panel}
      className="kcp"
      aria-live="polite"
      aria-atomic="true"
      aria-labelledby="permission-title"
    >
      {stage === 'guide' ? (
        <>
          <header>
            <HugeiconsIcon
              icon={ArrowUp02Icon}
              size={16}
              strokeWidth={1.9}
              className="kcp-up"
              aria-hidden
            />
            <h1 id="permission-title">{title}</h1>
            {count > 1 && (
              <span>
                {index} / {count}
              </span>
            )}
            <button type="button" aria-label={t('close')} onClick={() => api.close()}>
              <HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.9} aria-hidden />
            </button>
          </header>
          {tile || guide.kind === 'screen' ? (
            <div className={tile ? 'kcp-drag' : 'kcp-screen'}>
              {handle}
              <p>
                {guide.steps.join(locale === 'en' ? ' ' : '')}
                {guide.hint && (
                  <>
                    <br />
                    {guide.hint}
                  </>
                )}
              </p>
            </div>
          ) : (
            <>
              {guide.steps.length > 0 && (
                <ol>
                  {guide.steps.map((step, i) => (
                    <li key={step}>
                      <span aria-hidden>{i + 1}</span>
                      {step}
                    </li>
                  ))}
                </ol>
              )}
              {guide.hint && <p>{guide.hint}</p>}
            </>
          )}
        </>
      ) : (
        <div className="kcp-status">
          {stage === 'opening' ? (
            <span className="kcp-spin" aria-hidden />
          ) : (
            <HugeiconsIcon icon={CheckmarkCircle02Icon} size={20} strokeWidth={1.9} aria-hidden />
          )}
          <div>
            <h1 id="permission-title">{title}</h1>
            {note && <p>{note}</p>}
          </div>
        </div>
      )}
    </main>
  )
}
