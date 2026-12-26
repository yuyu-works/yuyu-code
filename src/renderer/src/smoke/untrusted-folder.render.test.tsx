// A session on Kiro CLI whose folder the user did not trust: when its requests offer to trust it,
// and that doing so leaves other agents' sessions there as they are.

import { cleanup, fireEvent, render } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ProjectConfigSkippedView } from '@shared/project-config-consent'
import type { AgentId, ToolEntry } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PermissionEntry } from '@renderer/features/session/entries/permission-card'
import { ProjectConfigSkippedBanner } from '@renderer/features/session/project-config-banner'
import { applyLanguage } from '@renderer/lib/i18n'
import { getProtectedOverlayRoots } from '@renderer/lib/protected-surface'
import { notifyProjectConfigConsentsChanged } from '@renderer/stores/project-config-events'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

const SESSION = 'waiting'
const FOLDER = '/Users/me/code/app'

const entry: ToolEntry = {
  kind: 'tool',
  id: 'tool-1',
  title: 'Run shell command',
  toolKind: 'execute',
  status: 'pending',
  locations: [],
  content: [],
  rawInput: 'ls -la',
  permission: {
    requestId: 'req-1',
    risk: 'risky',
    options: [
      { id: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { id: 'reject-once', name: 'Deny', kind: 'reject_once' },
    ],
  },
  permissionResult: null,
}

/** What this window holds of a session in the folder, with what its agent does not load there. */
const replica = (id: string, agentId: string, skipped: ProjectConfigSkippedView | null) => ({
  status: 'ready',
  error: null,
  older: null,
  loadingOlder: false,
  olderFailure: null,
  gap: null,
  plan: null,
  state: {
    order: [entry.id],
    byId: { [entry.id]: entry },
    session: { id, agentId, projectPath: FOLDER, projectConfigSkipped: skipped },
  },
})

async function renderRequest(skipped: ProjectConfigSkippedView | null): Promise<void> {
  useThreadsStore.setState({
    replicas: { [SESSION]: replica(SESSION, 'kiro', skipped) } as never,
  })
  render(
    <TooltipProvider>
      <PermissionEntry
        ref={() => {}}
        sessionId={SESSION}
        entry={entry}
        projectPath={FOLDER}
        agentName="Kiro CLI"
        media={[]}
        agentIdOverride={'kiro' as AgentId}
      />
    </TooltipProvider>,
  )
  await settle()
}

// The card waits for an answer in a layer of its own, over the page.
function cardText(): string {
  return getProtectedOverlayRoots()
    .map((root) => root.textContent)
    .join('\n')
}

async function requestText(skipped: ProjectConfigSkippedView | null): Promise<string> {
  await renderRequest(skipped)
  const text = cardText()
  expect(text).toContain('ls -la')
  cleanup()
  return text
}

async function offersTrust(skipped: ProjectConfigSkippedView | null): Promise<boolean> {
  return (await requestText(skipped)).includes('Trust folder')
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
  useThreadsStore.setState({ replicas: {} })
})

it('explains a refused Kiro server without offering to trust the folder', async () => {
  const skipped = { folder: FOLDER, settings: false, mcpCount: 1, kiroSkippedServers: ['a\u200bb'] }
  const text = await requestText(skipped)
  expect(text).toContain('a[U+200B]b')
  expect(text).toContain('Allow & reload')
  expect(text).not.toContain('Trust folder')
  await applyLanguage('zh-CN')
  const chinese = await requestText(skipped)
  expect(chinese).toContain('a[U+200B]b')
  expect(chinese).toContain('允许并重新加载')
  expect(chinese).not.toContain('信任文件夹')
})

it('offers to trust the folder after a no to that, and not after a no to a server alone', async () => {
  const skipped = { folder: FOLDER, settings: true, mcpCount: 0 }
  expect(await offersTrust({ ...skipped, folderTrust: true })).toBe(true)
  expect(await offersTrust({ ...skipped, folderTrust: true, mcpCount: 1 })).toBe(true)
  expect(await offersTrust({ ...skipped, settings: false, mcpCount: 1 })).toBe(false)
  expect(await offersTrust(null)).toBe(false)
})

it('summarizes long Kiro lists and stops pointing to a dismissed banner', async () => {
  const names = Array.from({ length: 200 }, (_, i) => 'docs-' + i)
  const skipped = { folder: FOLDER, settings: false, mcpCount: 200, kiroSkippedServers: names }
  const banner = render(<ProjectConfigSkippedBanner sessionId={SESSION} skipped={skipped} />)
  await renderRequest(skipped)
  expect(cardText()).toContain('docs-0')
  expect(cardText()).toContain('200')
  expect(cardText()).not.toContain('docs-199')
  expect(cardText()).toContain('Allow & reload')
  fireEvent.click(banner.container.querySelector('.ks-project-config-banner__close')!)
  await settle()
  expect(cardText()).toContain('docs-0')
  expect(cardText()).not.toContain('Allow & reload')
  expect(cardText()).not.toContain('Trust folder')
  await applyLanguage('zh-CN')
  await settle()
  expect(cardText()).toContain('共 200 个')
  expect(cardText()).not.toContain('允许并重新加载')
  banner.rerender(<ProjectConfigSkippedBanner sessionId={SESSION} skipped={null} />)
})

it("keeps the notice of other agents' sessions once the folder is trusted for Kiro CLI", () => {
  const skipped = { folder: FOLDER, settings: true, mcpCount: 0 }
  useThreadsStore.setState({
    replicas: {
      waiting: replica('waiting', 'kiro~work', { ...skipped, folderTrust: true }),
      finished: replica('finished', 'claude-code', skipped),
    } as never,
  })
  const left = () =>
    Object.values(useThreadsStore.getState().replicas).map(
      (kept) => kept?.state?.session.projectConfigSkipped ?? null,
    )
  notifyProjectConfigConsentsChanged(null, { folder: FOLDER, action: 'allow', harness: 'kiro' })
  expect(left()).toEqual([null, skipped])
  notifyProjectConfigConsentsChanged(null, { folder: FOLDER, action: 'allow' })
  expect(left()).toEqual([null, null])
})
