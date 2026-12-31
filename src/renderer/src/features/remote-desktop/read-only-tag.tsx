import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { layerOpen } from '@renderer/lib/overlay-layers'

export function ReadOnlyTag({
  canvas,
  visible,
  blocked: covered,
  occupied,
  switching,
  onControl,
}: {
  canvas: RefObject<HTMLCanvasElement | null>
  visible: boolean
  blocked: boolean
  occupied: boolean
  switching: boolean
  onControl: () => void
}) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const blocked = covered || !visible
  // Keep the one-time prompt across a reconnect or a display waiting for its first frame.
  const prompted = useRef(false)
  const [hint, setHint] = useState(false)
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || blocked) return
    let idle: ReturnType<typeof setTimeout> | undefined
    const restore = () => {
      clearTimeout(idle)
      el.removeAttribute('data-idle')
    }
    const move = () => {
      restore()
      idle = setTimeout(() => {
        if (!layerOpen()) el.setAttribute('data-idle', '')
      }, 2000)
    }
    const focus = () => {
      if (layerOpen()) restore()
    }
    const resume = () => {
      if (el.matches(':hover') && !layerOpen()) move()
    }
    resume()
    el.addEventListener('pointerenter', move)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', restore)
    el.addEventListener('pointercancel', restore)
    window.addEventListener('blur', restore)
    window.addEventListener('focus', resume)
    window.addEventListener('focusin', focus)
    return () => {
      restore()
      el.removeEventListener('pointerenter', move)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', restore)
      el.removeEventListener('pointercancel', restore)
      window.removeEventListener('blur', restore)
      window.removeEventListener('focus', resume)
      window.removeEventListener('focusin', focus)
    }
  }, [canvas, blocked])

  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || blocked || occupied) return
    let dismiss: ReturnType<typeof setTimeout> | undefined
    const suggest = (event: Event) => {
      if ((event.type !== 'click' && prompted.current) || layerOpen()) return
      prompted.current = true
      setHint(true)
      clearTimeout(dismiss)
      dismiss = setTimeout(() => setHint(false), 5000)
    }
    const key = (event: KeyboardEvent) => {
      const target = event.target
      if (event.defaultPrevented || event.repeat || event.key === 'Tab' || event.key === 'Escape')
        return
      if (
        target === document.body ||
        target === el ||
        target === window ||
        (target instanceof Element && target.matches('.k-rd-stage, .k-rd-ime-sink'))
      )
        suggest(event)
    }
    el.addEventListener('click', suggest)
    el.addEventListener('wheel', suggest, { passive: true })
    window.addEventListener('keydown', key)
    return () => {
      clearTimeout(dismiss)
      setHint(false)
      el.removeEventListener('click', suggest)
      el.removeEventListener('wheel', suggest)
      window.removeEventListener('keydown', key)
    }
  }, [canvas, blocked, occupied])

  if (!visible) return null
  return (
    <span className="k-rd-tag">
      {t('viewer.readOnly')}
      {hint && !occupied && !blocked && (
        <>
          <span role="status">{t('yuyu:remoteDesktop.watchHint')}</span>
          <button
            type="button"
            className="k-rd-btn"
            data-v="primary"
            disabled={switching}
            onClick={() => {
              setHint(false)
              onControl()
            }}
          >
            {t('yuyu:remoteDesktop.requestControl')}
          </button>
        </>
      )}
    </span>
  )
}
