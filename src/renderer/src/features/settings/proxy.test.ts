import { Children, isValidElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProxyTestResult } from '@shared/ipc'
import { SetButton, SetInput } from './controls'
import { Proxy } from './proxy-control'

let proxy = { mode: 'custom', url: 'http://localhost:7890', noProxy: '' }
const testProxy = vi.fn<(url: string) => Promise<ProxyTestResult>>()
vi.mock('@renderer/lib/platform', () => ({
  isMac: false,
  isWeb: false,
  platform: 'linux',
  TITLE_ROW: 44,
}))
vi.mock('@renderer/stores/host-scope', () => ({
  useHostScope: () => ({ hostId: null, useSettingsStore: () => ({ proxy }) }),
  useSettingsHostStore: { subscribe: vi.fn() },
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('./use-apply', () => ({ useApply: () => [vi.fn(), null] }))

// Keep the component's hook slots across explicit renders so two clicks can share one frame.
let cursor = 0
let slots: unknown[] = []
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useId: () => 'id',
  useLayoutEffect(create: () => () => void, deps: unknown[]) {
    const index = cursor++
    const prev = slots[index] as { deps: unknown[]; cleanup(): void } | undefined
    if (!prev || deps.some((dep, i) => dep !== prev.deps[i])) {
      prev?.cleanup()
      slots[index] = { deps, cleanup: create() }
    }
  },
  useRef: (current: unknown) => (slots[cursor++] ??= { current }),
  useState(initial: unknown) {
    const state = slots
    const index = cursor++
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
    return [
      state[index],
      (value: unknown) => {
        state[index] = typeof value === 'function' ? value(state[index]) : value
      },
    ]
  },
}))

function render() {
  cursor = 0
  const tree = Proxy({ label: 'Proxy' })
  let button!: { onClick(): void; disabled: boolean; loading: boolean }
  let input!: { onChange(event: { target: { value: string } }): void }
  const status: ReactNode[] = []
  function visit(children: ReactNode) {
    Children.forEach(children, (child) => {
      if (!isValidElement<{ children?: ReactNode; role?: string; id?: string }>(child)) return
      if (child.type === SetButton) button = child.props as typeof button
      if (child.type === SetInput && child.props.id) input = child.props as typeof input
      if (child.props.role === 'status') status.push(child.props.children)
      visit(child.props.children)
    })
  }
  visit(tree)
  return {
    button,
    paste: (value: string) => input.onChange({ target: { value } }),
    status,
  }
}

describe('desktop proxy test IPC', () => {
  beforeEach(() => {
    slots = []
    proxy = { mode: 'custom', url: 'http://localhost:7890', noProxy: '' }
    testProxy.mockReset()
    vi.stubGlobal('window', { kettu: { settings: { testProxy } } })
    return () => vi.unstubAllGlobals()
  })

  it('accepts a pasted address with a trailing ideographic space', () => {
    testProxy.mockResolvedValue('reachable')
    render().paste('http://127.0.0.1:7890\u3000')
    const { button } = render()
    expect(button.disabled).toBe(false)
    button.onClick()
    expect(testProxy).toHaveBeenCalledWith('http://127.0.0.1:7890')
  })

  it('sends only one request for two clicks in the same frame', () => {
    testProxy.mockResolvedValue('reachable')
    const { button } = render()
    button.onClick()
    button.onClick()
    expect(testProxy).toHaveBeenCalledOnce()
  })

  it('silently clears the busy state when another window takes over', async () => {
    testProxy.mockResolvedValueOnce('cancelled')
    render().button.onClick()
    await vi.waitFor(() => expect(render().button.loading).toBe(false))
    expect(render().status.filter(Boolean)).toEqual([])
  })

  it('allows a remounted form to retry the same draft', async () => {
    const first = Promise.withResolvers<ProxyTestResult>()
    testProxy.mockReturnValueOnce(first.promise).mockResolvedValueOnce('reachable')
    render().button.onClick()
    slots = []
    render().button.onClick()
    expect(testProxy.mock.calls).toEqual([[proxy.url], [proxy.url]])
    await vi.waitFor(() => expect(render().status).toContain('advanced.proxy.test.reachable'))
    first.resolve('cancelled')
    await first.promise
    expect(render().status).toContain('advanced.proxy.test.reachable')
  })

  it('drops a pending result when the saved proxy changes elsewhere', async () => {
    const first = Promise.withResolvers<ProxyTestResult>()
    testProxy.mockReturnValueOnce(first.promise).mockResolvedValueOnce('reachable')
    render().button.onClick()
    proxy = { ...proxy, url: 'http://localhost:7892' }
    render()
    expect(render().button.loading).toBe(false)
    render().button.onClick()
    expect(testProxy).toHaveBeenLastCalledWith(proxy.url)
    await vi.waitFor(() => expect(render().status).toContain('advanced.proxy.test.reachable'))
    first.resolve('unreachable')
    await first.promise
    expect(render().status).toContain('advanced.proxy.test.reachable')
  })

  it('lets a new draft start immediately and ignores the old completion', async () => {
    const first = Promise.withResolvers<ProxyTestResult>()
    const second = Promise.withResolvers<ProxyTestResult>()
    testProxy.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render().button.onClick()
    expect(render().button.loading).toBe(true)
    render().paste('http://localhost:7891')
    expect(render().button.loading).toBe(false)
    render().button.onClick()
    expect(testProxy).toHaveBeenLastCalledWith('http://localhost:7891')
    first.resolve('unreachable')
    await first.promise
    await Promise.resolve()
    expect(render().button.loading).toBe(true)
    expect(render().status).toContain('advanced.proxy.test.testing')
    second.resolve('reachable')
    await vi.waitFor(() => expect(render().button.loading).toBe(false))
    expect(render().status).toContain('advanced.proxy.test.reachable')
  })
})
