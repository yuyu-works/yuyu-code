import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtifactSummary } from '@shared/artifacts'
import type { AppCommand } from '@shared/ipc'
import { useAppCommands } from '@renderer/app/commands'
import { Toaster } from '@renderer/components/ui/toast'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ArtifactViewer from '@renderer/features/artifacts/artifact-viewer'
import { BotArtifactDrawer } from '@renderer/features/bots/bot-artifact-drawer'
import { Markdown } from '@renderer/features/session/markdown'
import { hintArtifactHost } from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { useArtifactWalk } from '@renderer/stores/artifact-walk'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { useHostsStore } from '@renderer/stores/hosts'
import { useSessionsStore } from '@renderer/stores/sessions'
import { MAIN_ARTIFACT_PANEL, openOverview, useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

const REPORT = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
const UNLISTED = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D4'
const AWAY = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D5'

const report: ArtifactSummary = {
  id: REPORT,
  title: 'Q3 report',
  project: '/Users/me/code/app',
  scratch: false,
  sessionId: 'running',
  version: 2,
  pages: 2,
  canvas: true,
  files: 3,
  size: 1024,
  createdAt: 1,
  updatedAt: 2,
  deletedAt: null,
  editing: [],
  type: null,
}

let guard: ReturnType<typeof mountGuard>
const bridge = window.kettu

/** Gives some calls of the preload bridge, none of which answer in these tests, an answer. */
function answering(name: 'app' | 'artifacts' | 'hosts', calls: Record<string, unknown>): void {
  const over = <T extends object>(target: T, own: Record<string, unknown>): T =>
    new Proxy(target, {
      get: (known, key) => (key in own ? own[key as string] : Reflect.get(known, key)),
    })
  const current = window.kettu
  const value = over(current, { [name]: over(current[name], calls) })
  Object.defineProperty(window, 'kettu', { value, configurable: true })
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  // Only one of the lists was read, so nothing says yet that the other artifact is gone.
  useArtifactsStore.setState({ list: [report], deleted: null, hostsRead: [], awayLists: {} })
  await settle()
  act(() => openOverview())
  guard = mountGuard()
})

afterEach(async () => {
  cleanup()
  guard.restore()
  await applyLanguage('en')
  Object.defineProperty(window, 'kettu', { value: bridge, configurable: true })
  vi.restoreAllMocks()
})

async function reply(markdown: string): Promise<HTMLElement> {
  const { container } = render(
    <TooltipProvider>
      <Markdown markdown={markdown} />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await waitFor(() => expect(container.querySelector('.markdown-chunk')).not.toBeNull(), {
    timeout: 20_000,
  })
  return container
}

const links = (root: Element) => [...root.querySelectorAll('[data-artifact-ref]')]

/** What the main area was asked to show: the artifact, and the place to land on. */
function opened() {
  const { main } = useViewStore.getState()
  const landing = useArtifactWalk.getState().landings[MAIN_ARTIFACT_PANEL]
  return { shown: main.kind === 'artifact' ? main.id : null, place: landing?.place }
}

describe.each(['kettu', 'yuyu'])('a %s:// link to an artifact in a reply', (scheme) => {
  const address = `${scheme}://artifact/${REPORT}`

  it('shows the title where only the address is written, and opens the place', async () => {
    const root = await reply(
      `Done: ${address}\n\nSee ${address}/frame/p_ab12\u3002\n\n<${address}>\n\n` +
        `[${address}/frame/p_ab12](${address}/frame/p_ab12)`,
    )
    expect([...root.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'Done: Q3 report',
      'See Q3 report\u3002',
      'Q3 report',
      'Q3 report',
    ])
    expect(links(root).every((link) => link.querySelector('svg'))).toBe(true)

    const frame = { kind: 'frame', id: 'p_ab12' }
    for (const [i, place] of [null, frame, null, frame].entries()) {
      act(() => openOverview())
      fireEvent.click(links(root)[i]!)
      expect(opened()).toEqual({ shown: REPORT, place })
    }
  })

  it('keeps a name of its own', async () => {
    const root = await reply(`[The \\[draft\\] plan](${address})`)
    expect(root.textContent).toContain('The [draft] plan')
    fireEvent.click(links(root)[0]!)
    expect(opened()).toEqual({ shown: REPORT, place: null })
  })

  it('leaves code as it is written', async () => {
    const root = await reply(`Run \`${address}\` first.\n\n\`\`\`text\n${address}\n\`\`\``)
    expect(links(root)).toEqual([])
    expect(root.querySelector('p')?.textContent).toBe(`Run ${address} first.`)
    expect(root.querySelector('pre')?.textContent).toContain(address)
  })

  it('has a word for an artifact it does not know, in either language', async () => {
    const unknown = `${scheme}://artifact/${UNLISTED}/slide/2`
    const root = await reply(`${unknown}\n\n<${unknown}>`)
    const names = () => links(root).map((link) => link.textContent)
    expect(names()).toEqual(['Artifact', 'Artifact'])
    await act(() => applyLanguage('zh-CN'))
    expect(names()).toEqual(['\u4ea7\u7269', '\u4ea7\u7269'])
  })
})

it('says on a click that an artifact is gone for good', async () => {
  useArtifactsStore.setState({ list: [], deleted: [] })
  const root = await reply(`See kettu://artifact/${UNLISTED}`)
  fireEvent.click(links(root)[0]!)
  await settle()
  expect(document.body.textContent).toContain('This artifact no longer exists.')
  expect(opened().shown).toBeNull()
})

it('keeps the title while the computer of the artifact is away, and says so on a click', async () => {
  useArtifactsStore.setState({
    list: [],
    deleted: [],
    awayLists: { build: [{ ...report, id: AWAY }] },
  })
  hintArtifactHost(AWAY, 'build')
  answering('artifacts', { open: () => Promise.resolve({ failed: 'unavailable' }) })
  const root = await reply(`See kettu://artifact/${AWAY}`)
  expect(links(root).map((link) => link.textContent)).toEqual(['Q3 report'])
  fireEvent.click(links(root)[0]!)
  expect(opened().shown).toBe(AWAY)

  const { container } = render(
    <TooltipProvider>
      <ArtifactViewer where="main" id={AWAY} />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await settle()
  expect(container.textContent).toContain('Build box is offline')
})

it('names the computers that may still have an artifact found on none of the others', async () => {
  useArtifactsStore.setState({ list: [], deleted: [], hostsRead: ['studio'] })
  const { container } = render(
    <TooltipProvider>
      <ArtifactViewer where="main" id={UNLISTED} />
    </TooltipProvider>,
    guard.rootOptions,
  )
  await settle()
  expect(container.textContent).toContain('It may be on a computer')
  expect(container.textContent).toContain('Build box')
  expect(container.textContent).not.toContain('Studio')
  act(() => useArtifactsStore.setState({ hostsRead: ['studio', 'build'] }))
  expect(container.textContent).toContain('It is no longer in Yuyu Code.')
})

it('keeps the docked Bot artifact resize handle out of the window drag region', () => {
  const sheet = document.createElement('div')
  Object.defineProperty(sheet, 'clientWidth', { value: 1400 })
  const { getByRole, container } = render(
    <TooltipProvider>
      <BotArtifactDrawer
        target={{ botId: 'release-bot', artifactId: REPORT }}
        panel="preview"
        containerRef={{ current: sheet }}
        onClose={vi.fn()}
      />
    </TooltipProvider>,
    guard.rootOptions,
  )
  const handle = getByRole('separator')
  const width = Number(handle.getAttribute('aria-valuenow'))
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  expect(Number(handle.getAttribute('aria-valuenow'))).toBeLessThan(width)
  fireEvent.doubleClick(handle)
  expect(Number(handle.getAttribute('aria-valuenow'))).toBe(width)
  // Electron applies the overlapping regions in order, so the resize hit area must come last.
  expect(handle.classList.contains('app-region-no-drag')).toBe(true)
  expect(container.querySelector('.kbp-browser__head ~ [role="separator"]')).toBe(handle)
})

it('opens an artifact from outside the app at the place its link names', async () => {
  useArtifactsStore.setState({ list: [{ ...report, id: UNLISTED }] })
  let send: ((command: AppCommand) => void) | undefined
  answering('app', {
    onCommand: (listener: typeof send) => {
      send = listener
      return () => {}
    },
  })
  const Window = () => {
    useAppCommands()
    return null
  }
  render(<Window />, guard.rootOptions)
  const place = { kind: 'frame', id: 'p_ab12' } as const
  act(() => send!({ kind: 'open-artifact', artifactId: UNLISTED, place }))
  await waitFor(() => expect(opened()).toEqual({ shown: UNLISTED, place }))
})

it('fails immediately with Retry when a deep link arrives while hostsReadFailed is set', async () => {
  const HOST_A = 'a'.repeat(32)
  const baseStatus = useHostsStore.getState().status!
  const recoveredStatus = {
    ...baseStatus,
    hosts: [
      {
        id: HOST_A,
        name: 'Studio',
        platform: 'darwin' as const,
        connection: { state: 'online' as const, relay: 'self' as const },
        lastOnlineAt: Date.now(),
      },
    ],
    hostsReadFailed: false,
  }
  const running = useSessionsStore.getState().byId.running!
  const remoteSession = {
    ...running,
    id: `kettu-host:${HOST_A}:remote-job`,
    projectPath: `kettu-host:${HOST_A}:/srv/app`,
  }
  useHostsStore.setState({
    status: { ...baseStatus, hosts: null, hostsReadFailed: true, keyFailed: false },
  })
  let send: ((command: AppCommand) => void) | undefined
  let recovered = false
  const retry = vi.fn(async () => {
    recovered = true
    useSessionsStore
      .getState()
      .setAll([...Object.values(useSessionsStore.getState().byId), remoteSession])
  })
  const status = vi.fn(async () =>
    recovered ? recoveredStatus : { ...baseStatus, hosts: null, hostsReadFailed: true },
  )
  answering('app', {
    onCommand: (listener: typeof send) => {
      send = listener
      return () => {}
    },
  })
  answering('hosts', { retry, status })

  const Window = () => {
    useAppCommands()
    return <Toaster />
  }
  render(<Window />, guard.rootOptions)

  act(() =>
    send!({
      kind: 'open-session',
      sessionId: 'remote-job',
      hostId: HOST_A,
      fromDeepLink: true,
    }),
  )

  const retryButton = await screen.findByRole('button', { name: 'Retry' })
  expect(screen.getAllByText('Couldn’t read the connected computers list.').length).toBeGreaterThan(
    0,
  )
  fireEvent.click(retryButton)
  await waitFor(() => {
    expect(retry).toHaveBeenCalledOnce()
    expect(useViewStore.getState().main).toEqual({
      kind: 'session',
      sessionId: remoteSession.id,
    })
  })
})
