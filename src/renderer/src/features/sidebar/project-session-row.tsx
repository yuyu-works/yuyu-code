import {
  useCallback,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { sessionPinScope } from '@shared/session-pin'
import { sessionTitle } from '@renderer/stores/sessions'
import { useViewStore } from '@renderer/stores/view'
import { SessionRow } from './session-row'
import { useIsSessionTabStop } from './tab-stop-store'

const listeners = new Map<Element, (near: boolean) => void>()
let observer: IntersectionObserver | undefined

function observeRow(element: HTMLElement, setNear: (near: boolean) => void) {
  // Include nested scrollers in both sidebar layouts, not just the window's edges.
  const options = { rootMargin: '480px 0px', scrollMargin: '480px 0px' }
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting && target.contains(document.activeElement)) continue
      listeners.get(target)?.(isIntersecting)
    }
  }, options)
  listeners.set(element, setNear)
  observer.observe(element)
  return () => {
    listeners.delete(element)
    observer?.unobserve(element)
    if (!listeners.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}

type Props = Pick<
  ComponentProps<typeof SessionRow>,
  'node' | 'indent' | 'tabStopDisabled' | 'showHost' | 'sortGroupKey' | 'pastLimit'
> & { defer: boolean }

/** Keep the DOM order for reveal, keyboard navigation, range selection and drag measurements. */
export function ProjectSessionRow({ defer, ...props }: Props) {
  const { node, sortGroupKey, pastLimit } = props
  const { summary } = node
  const id = summary.id
  const eligible =
    defer &&
    typeof IntersectionObserver !== 'undefined' &&
    !node.children.length &&
    !node.subagents.length &&
    !node.running &&
    !node.permissionCount &&
    !summary.swarm &&
    !summary.bot &&
    !summary.task
  const [near, setNear] = useState(!eligible)
  const active = useViewStore((s) => s.main.kind === 'session' && s.main.sessionId === id)
  const tabStop = useIsSessionTabStop(id, !props.tabStopDisabled)
  const observe = useCallback((row: HTMLElement | null) => {
    if (row) return observeRow(row, setNear)
  }, [])
  if (!near && (!eligible || active || tabStop)) setNear(true)
  if (near) return <SessionRow {...props} observe={eligible ? observe : undefined} />

  // A keyboard jump or an assistive click can reach a row before the observer fires.
  function mount(button: HTMLElement) {
    const list = button.closest('ul')
    flushSync(() => setNear(true))
    return list?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"]`)
  }
  function forward(event: ReactMouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    const button = mount(event.currentTarget)
    button?.dispatchEvent(new MouseEvent(event.type, event.nativeEvent))
    event.preventDefault()
  }

  return (
    <li
      ref={observe}
      className="relative flex shrink-0 flex-col"
      data-sort-row-id={sortGroupKey ? id : undefined}
      data-sort-section={
        sortGroupKey && sessionPinScope(summary) === 'project' ? 'project-pinned' : undefined
      }
      data-sort-past-limit={sortGroupKey && pastLimit ? '' : undefined}
    >
      <div
        data-kettu-slot="session-row"
        data-pick-id={id}
        className="ui-as-chat-row"
        data-indent={props.indent || undefined}
      >
        <button
          type="button"
          className="ui-as-side__item ui-as-chat-row__link select-none"
          data-kettu-slot="sidebar-item"
          data-sidebar-row=""
          data-session-id={id}
          data-row-stop={props.tabStopDisabled ? undefined : id}
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onFocus={(event) => mount(event.currentTarget)?.focus()}
          onClick={forward}
          onContextMenu={forward}
        >
          <span className="truncate">{sessionTitle(summary)}</span>
        </button>
      </div>
    </li>
  )
}
