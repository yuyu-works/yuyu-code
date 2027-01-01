import { useMemo, useRef, type KeyboardEvent, type RefObject } from 'react'

export function useFileConfirmation(input: RefObject<HTMLTextAreaElement | null>) {
  const root = useRef<HTMLDivElement | null>(null)
  return useMemo(() => {
    const held = new Set<string>()
    const focus = () => input.current?.focus({ preventScroll: true })
    return {
      focus,
      bind(next: HTMLDivElement | null) {
        if (!next && root.current?.contains(document.activeElement)) focus()
        root.current = next
      },
      contains: (node: Node | null) => !!root.current?.contains(node),
      local(event: KeyboardEvent<HTMLDivElement>) {
        const { key, code, repeat, target } = event
        if (event.type === 'keyup') return held.delete(code)
        if (!repeat) held.delete(code)
        if (event.nativeEvent.isComposing || event.keyCode === 229) return false
        const bar = root.current
        const onBar = bar?.contains(target as Node)
        const active = onBar || bar?.hasAttribute('data-confirm-send')
        const navigate = active && (key === 'Tab' || key === 'Escape')
        const activate = onBar && (key === 'Enter' || key === ' ')
        if (!held.has(code) && !navigate && !activate) return false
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
          action?.click()
        }
        return true
      },
    }
  }, [input])
}
