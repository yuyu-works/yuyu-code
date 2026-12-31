import { Children, isValidElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProxyTestResult } from '@shared/ipc'
import type { BrowserProxySettings, ProxySettings } from '@shared/settings'
import { Trans } from '@renderer/components/trans'
import { agentProxyStatusNotice, createAgentProxyDraft } from '@renderer/stores/agent-proxy-state'
import {
  browserProxyStatusNotice,
  createBrowserProxyDraft,
} from '@renderer/stores/browser-proxy-state'
import { Segmented, SetButton, SetInput } from './controls'
import { ProxyTestRow } from './proxy-test-row'
import { Proxy } from './proxy-control'

let proxy: ProxySettings = { mode: 'custom', url: 'http://localhost:7890', noProxy: '' }
let browserProxy: BrowserProxySettings = { mode: 'follow' }
let hostId: string | null = null
const apply = vi.fn()
const testProxy = vi.fn<(url: string) => Promise<ProxyTestResult>>()
vi.mock('@renderer/lib/platform', () => ({
  isMac: false,
  isWeb: false,
  platform: 'linux',
  TITLE_ROW: 44,
}))
vi.mock('@renderer/stores/host-scope', () => ({
  useHostScope: () => ({
    hostId,
    useSettingsStore: () => ({ proxy, browser: { proxy: browserProxy } }),
  }),
  useSettingsHostStore: { subscribe: vi.fn() },
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('./use-apply', () => ({ useApply: () => [apply, null] }))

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
  let segmented!: {
    value: string
    options: Array<{ value: string; label: string }>
    onChange(mode: string): void
  }
  let hasProxyTestRow = false
  const status: ReactNode[] = []
  const notes: string[] = []
  const transKeys: string[] = []
  function visit(children: ReactNode) {
    Children.forEach(children, (child) => {
      if (
        !isValidElement<{
          children?: ReactNode
          role?: string
          id?: string
          className?: string
          i18nKey?: string
        }>(child)
      )
        return
      if (child.type === SetButton) button = child.props as typeof button
      if (child.type === SetInput && child.props.id) input = child.props as typeof input
      if (child.type === Segmented) segmented = child.props as typeof segmented
      if (child.type === ProxyTestRow) hasProxyTestRow = true
      if (child.type === Trans && child.props.i18nKey) transKeys.push(child.props.i18nKey)
      if (child.props.role === 'status') status.push(child.props.children)
      if (child.props.className === 'k-block-note' && typeof child.props.children === 'string') {
        notes.push(child.props.children)
      }
      visit(child.props.children)
    })
  }
  visit(tree)
  return {
    button,
    segmented,
    hasProxyTestRow,
    notes,
    transKeys,
    paste: (value: string) => input.onChange({ target: { value } }),
    status,
  }
}

describe('desktop proxy test IPC', () => {
  beforeEach(() => {
    slots = []
    proxy = { mode: 'custom', url: 'http://localhost:7890', noProxy: '' }
    browserProxy = { mode: 'follow' }
    hostId = null
    apply.mockReset()
    testProxy.mockReset()
    vi.stubGlobal('window', { kettu: { settings: { testProxy } } })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 0
    })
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
    expect(testProxy.mock.calls).toEqual([['http://localhost:7890'], ['http://localhost:7890']])
    await vi.waitFor(() => expect(render().status).toContain('advanced.proxy.test.reachable'))
    first.resolve('cancelled')
    await first.promise
    expect(render().status).toContain('advanced.proxy.test.reachable')
  })

  it('drops a pending result when the saved proxy changes elsewhere', async () => {
    const first = Promise.withResolvers<ProxyTestResult>()
    testProxy.mockReturnValueOnce(first.promise).mockResolvedValueOnce('reachable')
    render().button.onClick()
    proxy = { mode: 'custom', url: 'http://localhost:7892', noProxy: '' }
    render()
    expect(render().button.loading).toBe(false)
    render().button.onClick()
    expect(testProxy).toHaveBeenLastCalledWith('http://localhost:7892')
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

describe('desktop proxy three-mode segmented control (#2529)', () => {
  beforeEach(() => {
    slots = []
    proxy = { mode: 'environment' }
    browserProxy = { mode: 'follow' }
    hostId = null
    apply.mockReset()
    testProxy.mockReset()
    vi.stubGlobal('window', { kettu: { settings: { testProxy } } })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 0
    })
    return () => vi.unstubAllGlobals()
  })

  it('selects off in the middle slot and shows off notes without the environment test row', () => {
    proxy = { mode: 'off' }
    const view = render()
    expect(view.segmented.options.map((o) => o.value)).toEqual(['environment', 'off', 'custom'])
    expect(view.segmented.value).toBe('off')
    expect(view.hasProxyTestRow).toBe(false)
    expect(view.notes).toContain('advanced.proxy.offNote')
    expect(view.transKeys).toContain('advanced.proxy.offBrowserNote')
    expect(view.transKeys).not.toContain('advanced.proxy.browserFollowNote')
    expect(view.status).not.toContain('advanced.proxy.environmentNote')

    // On a remote host, offNote still shows while local browser linkage stays hidden.
    slots = []
    hostId = 'remote-host'
    const remote = render()
    expect(remote.notes).toContain('advanced.proxy.offNote')
    expect(remote.transKeys).toEqual([])
    expect(remote.hasProxyTestRow).toBe(false)
  })

  it('shows offNote under the draft URL input when switching from off to custom before saving', () => {
    proxy = { mode: 'off' }
    render().segmented.onChange('custom')
    const draft = render()
    expect(draft.segmented.value).toBe('custom')
    expect(draft.status).toContain('advanced.proxy.offNote')
    expect(draft.status).not.toContain('advanced.proxy.environmentNote')
    expect(apply).not.toHaveBeenCalled()
  })

  it('sends the expected patch when switching between modes and skips no-op re-selection', () => {
    // Already environment -> clicking environment does nothing.
    proxy = { mode: 'environment' }
    render().segmented.onChange('environment')
    expect(apply).not.toHaveBeenCalled()

    // environment -> off
    render().segmented.onChange('off')
    expect(apply).toHaveBeenLastCalledWith({ proxy: { mode: 'off' } })

    // Already off -> clicking off does nothing.
    apply.mockClear()
    proxy = { mode: 'off' }
    slots = []
    render().segmented.onChange('off')
    expect(apply).not.toHaveBeenCalled()

    // off -> environment
    render().segmented.onChange('environment')
    expect(apply).toHaveBeenLastCalledWith({ proxy: { mode: 'environment' } })

    // custom -> custom (unchanged) does nothing; custom -> off / environment sends the target mode.
    apply.mockClear()
    proxy = { mode: 'custom', url: 'http://127.0.0.1:7890', noProxy: '' }
    slots = []
    render().segmented.onChange('custom')
    expect(apply).not.toHaveBeenCalled()

    render().segmented.onChange('off')
    expect(apply).toHaveBeenLastCalledWith({ proxy: { mode: 'off' } })

    apply.mockClear()
    slots = []
    render().segmented.onChange('environment')
    expect(apply).toHaveBeenLastCalledWith({ proxy: { mode: 'environment' } })

    // off -> custom with a valid URL saves custom proxy.
    apply.mockClear()
    proxy = { mode: 'off' }
    slots = []
    render().segmented.onChange('custom')
    render().paste('http://127.0.0.1:8899')
    render().segmented.onChange('custom')
    expect(apply).toHaveBeenLastCalledWith({
      proxy: { mode: 'custom', url: 'http://127.0.0.1:8899', noProxy: '' },
    })
  })

  it('reports follow-off notice for agent and browser proxies when global proxy is off', () => {
    const off: ProxySettings = { mode: 'off' }
    expect(
      agentProxyStatusNotice(off, { mode: 'follow' }, createAgentProxyDraft({ mode: 'follow' })),
    ).toEqual({ kind: 'follow-off' })
    expect(
      browserProxyStatusNotice(
        off,
        { mode: 'follow' },
        createBrowserProxyDraft({ mode: 'follow' }),
      ),
    ).toEqual({ kind: 'follow-off' })
  })
})
