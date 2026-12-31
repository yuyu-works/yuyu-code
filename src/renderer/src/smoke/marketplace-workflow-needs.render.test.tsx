import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarketListing } from '@shared/market-publish'
import type { HostStatus } from '@shared/remote/hosts'
import type { Workflow } from '@shared/workflow'
import { workflowYamlMinKettuVersion } from '@shared/workflow-parallel'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ListedFlowPage } from '@renderer/features/marketplace/market-listing-flow'
import { removeBrokenWorkflow } from '@renderer/features/marketplace/workflow-actions'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE, type HostScope } from '@renderer/stores/host-scope'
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
  await expect(removeBrokenWorkflow(scope, 'pair', broken)).rejects.toThrow()
  expect(request.mock.calls).toEqual([
    ['workflows.removeBroken', { workflowId: 'pair', ...broken }],
  ])
  await expect(removeBrokenWorkflow(scope, 'pair', { ...broken, hash: '' })).rejects.toThrow()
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
