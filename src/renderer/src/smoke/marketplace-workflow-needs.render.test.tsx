import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarketListing } from '@shared/market-publish'
import type { HostStatus } from '@shared/remote/hosts'
import type { WireWorkflowEntry, Workflow } from '@shared/workflow'
import { workflowYamlMinKettuVersion } from '@shared/workflow-parallel'
import { Toaster } from '@renderer/components/ui/toast'
import { ComputerRail } from '@renderer/features/marketplace/computer-rail'
import {
  MarketplaceScopeContext,
  useResolvedMarketplaceScope,
} from '@renderer/features/marketplace/multi-host'
import { workflowListingKey } from '@renderer/features/marketplace/computer-things'
import { queryProtectedOverlayLayers } from '@renderer/lib/protected-surface'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ListedFlowPage } from '@renderer/features/marketplace/market-listing-flow'
import { removeWorkflow } from '@renderer/features/marketplace/workflow-actions'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  scopeOfHost,
  HostScopeContext,
  LOCAL_SCOPE,
  type HostScope,
} from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWorkflowsStore } from '@renderer/stores/workflows'
import { seedStores, settle } from './fixtures'

const PARALLEL_YAML = `format: 2
name: Parallel Flow
description: Runs five steps at once.
limits:
  parallel: 5
steps:
  - id: run
    name: Run
    prompt: Work.
    next: done
`

const PARALLEL_WORKFLOW: Workflow = {
  format: 2,
  name: 'Parallel Flow',
  description: 'Runs five steps at once.',
  locales: {},
  sendBackLimit: 3,
  parallel: 5,
  steps: [
    {
      id: 'run',
      name: 'Run',
      prompt: 'Work.',
      by: 'agent',
      handIn: 'note',
      outcomes: [{ name: 'done', to: [], end: 'done', limit: null }],
      youReview: false,
      hint: null,
      reviewOf: [],
      tools: { mcp: [], skills: [] },
    },
  ],
}

function makeHost(id: string, name: string, version: string): HostStatus {
  return {
    id,
    publicKey: `key-${id}`,
    name,
    platform: 'darwin',
    version,
    addresses: [],
    deviceName: name,
    addedAt: 1,
    lastOnlineAt: 1,
    removed: false,
    connection: { state: 'online', peer: true, rtt: 5 },
  }
}

function makeWorkflowListing(minKettuVersion?: string): MarketListing {
  return {
    id: 'wflowpar23',
    handle: 'yuyu',
    slug: 'parallel-flow',
    name: 'Parallel Flow',
    kind: 'workflow',
    description: 'Runs five steps at once.',
    visibility: 'public',
    official: true,
    version: '1.0.0',
    versions: ['1.0.0'],
    installs: 12,
    updatedAt: '2026-12-20T00:00:00.000Z',
    mine: false,
    ...(minKettuVersion ? { minKettuVersion } : {}),
  }
}

function remoteScope(hostId: string, workflow: Workflow | null, hostVersion: string): HostScope {
  const request = vi.fn(async (method: string) => {
    if (method === 'market.communityWorkflow') {
      return workflow
        ? { version: '1.0.0', workflow, problem: null }
        : { version: '1.0.0', workflow: null, problem: 'unknown key limits.parallel' }
    }
    if (method === 'market.communityNeeds') {
      // Simulate a 0.2.17 host that predates limits.parallel checks.
      return { kettu: null, current: hostVersion }
    }
    return new Promise(() => {})
  }) as unknown as HostScope['request']
  return {
    ...LOCAL_SCOPE,
    hostId,
    request,
  }
}

afterEach(() => {
  cleanup()
  useHostsStore.setState({ status: null, kept: [] })
  useWorkflowsStore.setState({ byHost: {} })
  vi.restoreAllMocks()
})

it('refreshes without falling back to a whole uninstall on an older host', async () => {
  await applyLanguage('en')
  const scope = remoteScope('studio', null, '0.2.18')
  const load = vi.spyOn(useWorkflowsStore.getState(), 'load').mockResolvedValue()
  vi.spyOn(scope.useMarketplaceStore.getState(), 'loadCommunityInstalled').mockResolvedValue()
  const request = vi.mocked(scope.request)
  request.mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'unknown_method' }))
  const broken = { file: '/flows/pair.yaml', hash: 'a'.repeat(64) }
  await expect(removeWorkflow(scope, { workflowId: 'pair', broken })).rejects.toThrow()
  expect(request.mock.calls).toEqual([
    ['workflows.removeBroken', { workflowId: 'pair', ...broken }],
  ])
  await expect(
    removeWorkflow(scope, { workflowId: 'pair', broken: { ...broken, hash: '' } }),
  ).rejects.toThrow()
  expect(request).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenCalledWith('studio')
})

describe.each([
  [
    'en',
    'Update Yuyu Code',
    'Needs Yuyu Code 0.2.18 or later. This is 0.2.17.',
    'Install and approve',
  ],
  ['zh-CN', '更新鱼鱼 Code', '需要鱼鱼 Code 0.2.18 或更高版本，现在是 0.2.17。', '安装并批准'],
] as const)(
  '0.2.18 desktop paired with a 0.2.17 computer opening a limits.parallel workflow (%s)',
  (locale, updateLabel, needsLine, installLabel) => {
    function setupHosts() {
      applyLanguage(locale)
      seedStores()
      useHostsStore.setState({
        status: {
          self: { name: 'This Mac', platform: 'darwin', version: '0.2.18', model: 'Mac' },
          hosts: [
            makeHost('host-0217', 'Old Mac', '0.2.17'),
            makeHost('host-0218', 'New Mac', '0.2.18'),
          ],
          plainTextKey: false,
          keyFailed: false,
        },
      })
      useWorkflowsStore.setState({ byHost: {} })
    }

    it('shows the update notice and Update primary button when published with workflowYamlMinKettuVersion', async () => {
      setupHosts()
      const listing = makeWorkflowListing(workflowYamlMinKettuVersion(PARALLEL_YAML) ?? undefined)
      const scope = remoteScope('host-0217', null, '0.2.17')
      render(
        <TooltipProvider>
          <HostScopeContext value={scope}>
            <ListedFlowPage
              listing={listing}
              server={null}
              bundle={null}
              icon={null}
              tab="all"
              back={{ label: 'Back', onBack: () => {} }}
            />
          </HostScopeContext>
        </TooltipProvider>,
      )
      await settle()
      expect(screen.getByText(needsLine)).toBeTruthy()
      expect(screen.getByRole('button', { name: updateLabel })).toBeTruthy()
      expect(screen.queryByRole('button', { name: installLabel })).toBeNull()
    })

    it('shows the update notice and Update primary button from workflow limits.parallel even without listing.minKettuVersion', async () => {
      setupHosts()
      const listing = makeWorkflowListing()
      const scope = remoteScope('host-0217', PARALLEL_WORKFLOW, '0.2.17')
      render(
        <TooltipProvider>
          <HostScopeContext value={scope}>
            <ListedFlowPage
              listing={listing}
              server={null}
              bundle={null}
              icon={null}
              tab="all"
              back={{ label: 'Back', onBack: () => {} }}
            />
          </HostScopeContext>
        </TooltipProvider>,
      )
      await settle()
      expect(screen.getByText(needsLine)).toBeTruthy()
      expect(screen.getByRole('button', { name: updateLabel })).toBeTruthy()
      expect(screen.queryByRole('button', { name: installLabel })).toBeNull()
    })

    it('offers Install and approve when targeting a 0.2.18 computer', async () => {
      setupHosts()
      const listing = makeWorkflowListing(workflowYamlMinKettuVersion(PARALLEL_YAML) ?? undefined)
      const scope = remoteScope('host-0218', PARALLEL_WORKFLOW, '0.2.18')
      render(
        <TooltipProvider>
          <HostScopeContext value={scope}>
            <ListedFlowPage
              listing={listing}
              server={null}
              bundle={null}
              icon={null}
              tab="all"
              back={{ label: 'Back', onBack: () => {} }}
            />
          </HostScopeContext>
        </TooltipProvider>,
      )
      await settle()
      expect(screen.queryByText(needsLine)).toBeNull()
      expect(screen.getByRole('button', { name: installLabel })).toBeTruthy()
      expect(screen.queryByRole('button', { name: updateLabel })).toBeNull()
    })
  },
)

const railScenarios = [
  'remaining',
  'unsupported',
  'missing',
  'changed source',
  'repaired',
  'failed once',
  'failed again',
  'newer host',
  'cancelled',
  'left page',
  'refreshed',
  'refresh failed',
]
it.each(railScenarios)(
  'chooses the current workflow in the computer rail before confirming (%s)',
  async (scenario) => {
    applyLanguage('en')
    seedStores()
    const id = 'host-rail'
    const nextId = 'host-next'
    const slow = ['newer host', 'cancelled', 'left page'].includes(scenario)
    const overlapped = scenario === 'refreshed' || scenario === 'refresh failed'
    const read = Promise.withResolvers<void>()
    const key = workflowListingKey('flow')
    const scope = scopeOfHost(id)
    useHostsStore.setState({
      status: {
        self: { name: 'This Mac', platform: 'darwin', version: '0.2.20', model: 'Mac' },
        hosts: [makeHost(id, 'Other Mac', '0.2.17'), makeHost(nextId, 'Office Mac', '0.2.20')],
        plainTextKey: false,
        keyFailed: false,
      },
    })
    const first: WireWorkflowEntry = {
      id: 'flow',
      name: 'flow',
      workflow: null,
      source: 'community',
      file: '/flows/flow.yaml',
      hash: 'a'.repeat(64),
      problems: [],
      approval: 'changed',
      origin: {
        kind: 'community',
        listingId: 'flow',
        handle: 'owner',
        slug: 'flow',
        version: '1.0.0',
        official: false,
      },
      pins: {},
      addedAt: null,
    }
    const second = { ...first, file: '/flows/flow.yml', hash: 'b'.repeat(64) }
    const readable = { ...first, workflow: { ...PARALLEL_WORKFLOW, name: 'flow' } }
    const library = (...entries: WireWorkflowEntry[]) => {
      useWorkflowsStore.setState({
        byHost: {
          '': { entries: [readable], settings: null, loaded: true, error: null },
          [id]: { entries, settings: null, loaded: true, error: null },
          [nextId]: { entries: [second], settings: null, loaded: true, error: null },
        },
      })
    }
    const failRead = (error: string | null, loading = false) => {
      useWorkflowsStore.setState(({ byHost }) => ({
        byHost: { ...byHost, [id]: { ...byHost[id]!, error, loading } },
      }))
    }
    library(scenario === 'unsupported' ? readable : first)
    vi.spyOn(useWorkflowsStore.getState(), 'load').mockImplementation(async (host) => {
      if (host !== id) return
      // A refresh took the place of this read and is still under way.
      if (overlapped) failRead(null, true)
      if (slow) {
        await read.promise
        if (scenario === 'left page') failRead('late failure')
        else library(first)
      }
      if (scenario === 'remaining' || scenario === 'failed once') library(second)
      if (scenario === 'failed again') failRead('still offline')
    })
    const request = vi.spyOn(scope, 'request')
    if (scenario === 'unsupported') request.mockRejectedValue({ code: 'unknown_method' })
    else if (scenario === 'repaired') request.mockRejectedValue(new Error('File changed'))
    else request.mockResolvedValue({ remaining: true })
    function Rail() {
      const value = useResolvedMarketplaceScope(null)
      return (
        <MarketplaceScopeContext value={value}>
          <ComputerRail
            itemKey={key}
            facts={{}}
            installedKey={(host) => (host === id || host === nextId ? key : null)}
            isBusy={() => false}
            onInstall={vi.fn()}
            onManage={vi.fn()}
          />
        </MarketplaceScopeContext>
      )
    }
    const view = render(
      <TooltipProvider>
        <Rail />
        <Toaster />
      </TooltipProvider>,
    )
    await settle()
    const open = async (name = 'Other Mac') => {
      fireEvent.click(screen.getByRole('button', { name: `More for ${name}` }))
      fireEvent.click(await screen.findByText(`Delete from ${name}`))
      await settle()
    }
    const confirm = async (entry: WireWorkflowEntry) => {
      const dialog = within(queryProtectedOverlayLayers('[role="dialog"]')[0] as HTMLElement)
      expect(dialog.getByText(/Only the damaged file/).textContent).toContain(entry.file)
      if (scenario === 'repaired') act(() => library(readable))
      fireEvent.click(dialog.getByRole('button', { name: 'Delete' }))
      await settle()
      expect(request).toHaveBeenLastCalledWith('workflows.removeBroken', {
        workflowId: entry.id,
        file: entry.file,
        hash: entry.hash,
      })
    }
    act(() => {
      if (scenario === 'missing') library({ ...first, id: 'other' })
      if (scenario === 'changed source') library({ ...first, origin: null, source: 'file' })
      if (scenario === 'unsupported') library(first)
      if (slow || overlapped || scenario.startsWith('failed')) failRead('offline')
    })
    await open()
    if (slow) {
      const office = vi.spyOn(scopeOfHost(nextId), 'request').mockResolvedValue({ remaining: true })
      const dialogs = () => queryProtectedOverlayLayers('[role="dialog"]')
      expect(dialogs()).toHaveLength(0)
      if (scenario === 'left page') {
        view.rerender(
          <TooltipProvider>
            <Toaster />
          </TooltipProvider>,
        )
      } else {
        await open('Office Mac')
        const dialog = within(dialogs()[0] as HTMLElement)
        expect(dialog.getByRole('heading').textContent).toBe('Delete flow from Office Mac?')
        if (scenario === 'cancelled') {
          fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
          await settle()
          expect(dialogs()).toHaveLength(0)
        }
      }
      await act(async () => read.resolve())
      await settle()
      if (scenario === 'newer host') {
        expect(dialogs()).toHaveLength(1)
        const dialog = within(dialogs()[0] as HTMLElement)
        expect(dialog.getByRole('heading').textContent).toBe('Delete flow from Office Mac?')
        fireEvent.click(dialog.getByRole('button', { name: 'Delete' }))
        await settle()
        expect(office).toHaveBeenCalledWith('workflows.removeBroken', {
          workflowId: second.id,
          file: second.file,
          hash: second.hash,
        })
      } else {
        expect(dialogs()).toHaveLength(0)
        expect(office).not.toHaveBeenCalled()
        expect(screen.queryAllByText(/late failure/)).toHaveLength(0)
      }
      expect(request).not.toHaveBeenCalled()
      return
    }
    if (overlapped) {
      expect(queryProtectedOverlayLayers('[role="dialog"]')).toHaveLength(0)
      act(() => (scenario === 'refreshed' ? library(second) : failRead('link lost')))
      await settle()
    }
    const failed = scenario === 'failed again' || scenario === 'refresh failed'
    if (scenario === 'missing' || scenario === 'changed source' || failed) {
      expect(queryProtectedOverlayLayers('[role="dialog"]')).toHaveLength(0)
      expect(request).not.toHaveBeenCalled()
      const selector = '.ui-ts__title'
      if (failed) {
        const why = overlapped ? 'link lost' : 'still offline'
        const warning = screen.getByText(`Couldn’t read the workflows: ${why}`, { selector })
        expect(warning.parentElement!.textContent).toContain('On Other Mac')
      } else expect(screen.queryByText(/Couldn’t read the workflows/, { selector })).toBeNull()
      return
    }
    expect(queryProtectedOverlayLayers('[role="dialog"]')).toHaveLength(1)
    expect(request).not.toHaveBeenCalled()
    await confirm(scenario === 'failed once' || scenario === 'refreshed' ? second : first)
    if (scenario === 'remaining') {
      await open()
      await confirm(second)
    }
    if (scenario === 'unsupported')
      expect(await screen.findByText(/Update Yuyu Code on that computer/)).toBeTruthy()
    if (scenario === 'repaired') expect(await screen.findByText(/File changed/)).toBeTruthy()
    expect(request).toHaveBeenCalledTimes(scenario === 'remaining' ? 2 : 1)
  },
)
