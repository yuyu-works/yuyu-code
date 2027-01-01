import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { layerOpen } from '@renderer/lib/overlay-layers'

export function ReadOnlyTag({
  canvas,
  watching,
  visible,
  blocked: covered,
  unavailable,
  switching,
  onControl,
}: {
  canvas: RefObject<HTMLCanvasElement | null>
  watching: boolean
  visible: boolean
  blocked: boolean
  unavailable: boolean
  switching: boolean
  onControl: () => void
}) {
  const { t } = useTranslation(['remoteDesktop', 'yuyu'])
  const blocked = covered || !visible
  // Keep the one-time prompt across a reconnect or a display waiting for its first frame.
  const prompted = useRef(false)
  const description = useId()
  const [side, setSide] = useState<'top' | 'bottom' | null>(null)
  const [focused, setFocused] = useState(false)
  const [guard, setGuard] = useState<Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> | null>(
    null,
  )
  const available = !blocked && !unavailable
  const expanded = available && side !== null
  if (!available && (side !== null || focused)) {
    setSide(null)
    setFocused(false)
  }
  useLayoutEffect(() => {
    if (!watching) prompted.current = false
  }, [watching])
  useLayoutEffect(() => {
    if (!expanded || focused) return
    const dismiss = setTimeout(() => setSide(null), 5000)
    return () => clearTimeout(dismiss)
  }, [expanded, focused, side])
  useLayoutEffect(() => {
    if (!guard) return
    const release = setTimeout(() => setGuard(null), 1000)
    return () => clearTimeout(release)
  }, [guard])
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
    if (!el || !available) return
    const suggest = (event: Event) => {
      if ((event.type !== 'click' && prompted.current) || layerOpen()) return
      prompted.current = true
      // The next press in a double click must still hit the picture.
      const bounds = el.getBoundingClientRect()
      setSide(
        event instanceof MouseEvent && event.clientY < bounds.top + bounds.height / 2
          ? 'bottom'
          : 'top',
      )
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
      el.removeEventListener('click', suggest)
      el.removeEventListener('wheel', suggest)
      window.removeEventListener('keydown', key)
    }
  }, [canvas, available])

  return (
    <>
      {guard && (
        <span
          aria-hidden
          className="k-rd-click-guard"
          style={guard}
          onPointerDown={() => setGuard({ ...guard })}
          onPointerLeave={() => setGuard(null)}
        />
      )}
      {visible && (
        <span className="k-rd-tag" data-side={expanded ? side : undefined}>
          {available ? (
            <button
              type="button"
              className="k-rd-tag-toggle"
              aria-expanded={expanded}
              aria-controls={description}
              onClick={() => {
                prompted.current = true
                setSide(expanded ? null : 'top')
              }}
            >
              {t('viewer.readOnly')}
            </button>
          ) : (
            t('viewer.readOnly')
          )}
          <span id={description} role="status" aria-atomic="true">
            {expanded ? t('yuyu:remoteDesktop.watchHint') : null}
          </span>
          {expanded && (
            <button
              type="button"
              className="k-rd-btn"
              data-v="primary"
              aria-describedby={description}
              disabled={switching}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onClick={(event) => {
                // Keep subsequent downs off the remote screen even if the grant is immediate.
                if (event.detail && canvas.current) {
                  const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
                  const origin = canvas.current.getBoundingClientRect()
                  setGuard({ left: left - origin.left, top: top - origin.top, width, height })
                }
                setSide(null)
                setFocused(false)
                onControl()
              }}
            >
              {t('yuyu:remoteDesktop.requestControl')}
            </button>
          )}
        </span>
      )}
    </>
  )
}
