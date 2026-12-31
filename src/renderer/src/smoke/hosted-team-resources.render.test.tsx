import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TeamsSnapshot } from '@shared/teams'
import { currentNewSessionDraft } from '@renderer/app/actions'
import { onAppEvent } from '@renderer/app/events'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import * as attachments from '@renderer/features/session/composer/attachments'
import TeamResourcesPage from '@renderer/features/team/team-resources-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useProjectsStore } from '@renderer/stores/projects'
import { useTeamsStore } from '@renderer/stores/teams'
import { openNewSession, openTeamResources, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const original = useTeamsStore.getState()
const { kettu } = window
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const copy = vi.fn<(text: string) => Promise<void>>(async () => {})
const text = '  Example\n\nKeep spacing.  \n'
beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true })
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: Object.create(kettu, {
      teams: {
        value: {
          setActiveTeam: async () => ({ ...useTeamsStore.getState().snapshot, activeTeamId: null }),
        },
      },
    }),
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  copy.mockClear()
  useTeamsStore.setState(original)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

function show(
  options: { path?: string; withdrawn?: string; locked?: boolean; body?: string } = {},
) {
  const detail = {
    summary: {
      teamId: 't',
      name: 'Team',
      myRole: 'member',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState: { level: options.locked ? 'team' : 'none' },
    },
    projects: [
      {
        projectId: 'p',
        myRole: 'member',
        code: 'P',
        name: 'Project',
        lockState: { level: 'none' },
        localBinding: options.path ? { status: 'bound', localPath: options.path } : null,
      },
    ],
    resources: [
      {
        resourceId: 'r',
        digestHex: '0123456789',
        version: 1,
        name: 'Review',
        kind: 'prompt',
        scope: 'project',
        projectId: 'p',
        body: options.body ?? text,
        createdAt: '2026-01-01T00:00:00Z',
        withdrawn: options.withdrawn ? { reason: 'security', mode: options.withdrawn } : null,
      },
    ],
  }
  const snapshot = {
    activeTeamId: 't',
    teams: [detail.summary],
    byTeamId: { t: detail },
  } as unknown as TeamsSnapshot
  useTeamsStore.setState({ loaded: true, snapshot })
  openTeamResources('t', 'p')
  render(
    <TooltipProvider>
      <TeamResourcesPage teamId="t" initialProjectId="p" />
    </TooltipProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
}
it.each(['block-new', 'security-stop', 'locked'])('offers no resource actions for %s', (mode) => {
  show(mode === 'locked' ? { locked: true } : { withdrawn: mode })
  expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add to new session' })).toBeNull()
})
it('copies the exact version and removes both actions on leaving', async () => {
  show()
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  await settle()
  expect(copy).toHaveBeenCalledExactlyOnceWith(text)
  act(() => useTeamsStore.setState({ snapshot: null }))
  expect(screen.queryByRole('button', { name: /Copy|Copied|Add to new session/ })).toBeNull()
})
it.each(['bound', 'unknown', 'none'])(
  'appends to the draft without sending or registering a project (%s)',
  async (mode) => {
    const projects = useProjectsStore.getState().projects
    const bound = projects[1]!.path
    openNewSession(mode === 'bound' ? bound : null, null, false, null)
    const key = currentNewSessionDraft()
    writeDraft(key, 'Existing  ')
    show({ path: mode === 'bound' ? bound : mode === 'unknown' ? '/not-registered' : undefined })
    const events: string[] = []
    const stop = onAppEvent((e) => events.push(e.kind))
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Add to new session' }))
      await waitFor(() => expect(readDraft(key)).toBe('Existing  \n\n' + text))
      expect(useViewStore.getState().main.kind).toBe('new')
      expect(useTeamsStore.getState().snapshot?.activeTeamId).toBeNull()
      expect(events).toContain('draft-written')
      expect(events.some((k) => k.includes('send'))).toBe(false)
      expect(useProjectsStore.getState().projects).toEqual(projects)
      if (mode === 'bound') expect(useViewStore.getState().projectPath).toBe(bound)
      else expect(useViewStore.getState().projectPath).not.toBe('/not-registered')
    } finally {
      stop()
      writeDraft(key, '')
    }
  },
)
it('uses the normal pasted text attachment for a 256 KiB version', async () => {
  const attach = vi.spyOn(attachments, 'attachPastedText').mockReturnValue(0)
  const body = 'x'.repeat(256 * 1024)
  show({ body })
  fireEvent.click(screen.getByRole('button', { name: 'Add to new session' }))
  await waitFor(() => expect(attach).toHaveBeenCalledOnce())
  expect(attach.mock.calls[0]).toEqual([currentNewSessionDraft(), body, null])
})
