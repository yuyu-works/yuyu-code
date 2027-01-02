import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  TeamFormFields,
  TeamFormRequest,
  TeamRole,
  TeamsApi,
  TeamsSnapshot,
} from '@shared/teams'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { inboxUndoQueue } from '@renderer/features/inbox/inbox-store'
import TeamProjectPage from '@renderer/features/team/team-project-page'
import TeamResourcesPage from '@renderer/features/team/team-resources-page'
import { applyLanguage } from '@renderer/lib/i18n'
import { useTeamsStore } from '@renderer/stores/teams'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

vi.mock('@renderer/lib/platform', async (original) => ({
  ...(await original<typeof import('@renderer/lib/platform')>()),
  isWeb: false,
}))
vi.mock('@renderer/lib/use-app-info', () => ({ useAppInfo: () => null }))

const { kettu } = window
const initial = useTeamsStore.getState()
const info = { teamId: 'team', projectId: 'project', name: 'Atlas', description: 'Map editor' }

afterEach(() => {
  cleanup()
  inboxUndoQueue.clearForTest()
  useTeamsStore.setState(initial)
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

async function openPage(
  teams: Partial<TeamsApi>,
  scope?: string | null,
  role = 'lead',
  missingPreJoinKeys = false,
  app = kettu?.app,
) {
  await applyLanguage('en')
  seedStores()
  Object.defineProperty(window, 'kettu', { configurable: true, value: { ...kettu, teams, app } })
  const lockState = { level: 'none' }
  const team = {
    summary: {
      teamId: 'team',
      instanceId: 'company',
      myAccountId: 'editor',
      name: 'Example',
      myRole: 'admin',
      myDeviceStatus: 'approved',
      connection: 'online',
      lockState,
    },
    members: [],
    projects: [
      { ...info, missingPreJoinKeys, myRole: role, lockState, members: [], writesPaused: false },
    ],
    resources: [
      {
        resourceId: 'guide',
        scope: 'team',
        name: 'Guide',
        kind: 'skill',
        version: 1,
        createdAt: '2026-01-01T00:00:00Z',
        withdrawn: { reason: 'policy', mode: 'block-new' },
      },
    ],
    restoredLists: [
      { projectId: null, kind: 'withdrawals' },
      { projectId: 'project', kind: 'activations', publishedVersion: 3 },
    ],
  }
  useTeamsStore.setState({
    loaded: true,
    snapshot: { byTeamId: { team } } as unknown as TeamsSnapshot,
  })
  return render(
    <TooltipProvider>
      {scope === undefined ? (
        <TeamProjectPage teamId="team" projectId="project" />
      ) : (
        <TeamResourcesPage teamId="team" initialProjectId={scope} />
      )}
    </TooltipProvider>,
  )
}

function showSharedResource(myRole: TeamRole, deviceNotAllowed = false) {
  const snapshot = useTeamsStore.getState().snapshot!
  const team = snapshot.byTeamId.team!
  const resource = {
    ...team.resources[0]!,
    withdrawn: null,
    body: 'Original',
    digestHex: 'a'.repeat(64),
  }
  const summary = {
    ...team.summary,
    myRole,
    deviceNotAllowed,
    connection: deviceNotAllowed ? ('partial' as const) : team.summary.connection,
  }
  act(() => {
    useTeamsStore.setState({
      snapshot: { ...snapshot, byTeamId: { team: { ...team, summary, resources: [resource] } } },
    })
  })
}

it.each(['member', 'lead'])('hides team edits from an ordinary project %s', async (role) => {
  const view = await openPage({}, 'project', role)
  showSharedResource('member')
  expect(view.getByRole('button', { name: 'Preview' })).toBeTruthy()
  expect(view.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(view.queryByRole('button', { name: 'Withdraw…' })).toBeNull()
})

it('hides resource editing when the server refuses the device', async () => {
  const view = await openPage({}, 'project', 'lead')
  showSharedResource('owner', true)
  expect(view.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(view.queryByRole('button', { name: 'Publish…' })).toBeNull()
})

it('closes a team withdrawal when an admin becomes a regular team member', async () => {
  const view = await openPage({}, 'project', 'lead')
  showSharedResource('admin')
  fireEvent.click(view.getByRole('button', { name: 'Withdraw…' }))
  expect(view.getByRole('button', { name: 'Withdraw version' })).toBeTruthy()
  showSharedResource('member')
  expect(view.queryByRole('button', { name: 'Withdraw version' })).toBeNull()
})

it.each([
  ['admin', 'member'],
  ['admin', 'lead'],
  ['owner', 'member'],
  ['owner', 'lead'],
] as const)(
  'keeps a shared resource in team scope for a team %s and project %s',
  async (teamRole, role) => {
    const formDraft = vi.fn(resourceDraftApi().formDraft)
    const publishResourceVersion = vi.fn().mockResolvedValue({ ok: false, code: 'network' })
    const view = await openPage({ formDraft, publishResourceVersion }, 'project', role)
    showSharedResource(teamRole)
    fireEvent.click(view.getByRole('button', { name: 'Edit' }))
    await settle()
    expect(formDraft.mock.calls[0]?.[0].resourceId).toBe('guide')
    expect(formDraft.mock.calls[0]?.[0].projectId).toBeUndefined()
    fireEvent.change(view.getByRole('textbox', { name: 'Content' }), {
      target: { value: 'Updated' },
    })
    fireEvent.click(view.getByRole('button', { name: 'Publish' }))
    await settle()
    expect(publishResourceVersion).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'team', resourceId: 'guide', body: 'Updated' }),
    )
    const check = formDraft.mock.lastCall?.[0].preflight
    expect(check?.values.body).toBe('Updated')
    expect(publishResourceVersion.mock.calls[0]![0].checkId).toBe(check!.id)
  },
)

function resourceDraftApi(initialDraft: TeamFormFields | null = null) {
  let saved = initialDraft
  const formDraft = async ({ values, changed, discard }: TeamFormRequest) => {
    if (!values) return saved
    if (discard) {
      if (JSON.stringify(saved) === JSON.stringify(values)) saved = null
      return values
    }
    if (saved && changed) {
      for (const key of Object.keys(changed) as (keyof TeamFormFields)[])
        saved = { ...saved, [key]: values[key] }
    } else saved = { ...values }
    return saved
  }
  return {
    formDraft,
    publishResourceVersion: vi.fn().mockResolvedValue({ ok: false, code: 'network' }),
    get saved() {
      return saved
    },
  }
}

it.each(['older', 'other digest', 'legacy'])(
  'shows the difference and requires confirmation for a reopened %s draft',
  async (mode) => {
    const current = { version: 2, digestHex: 'b'.repeat(64) }
    const saved = {
      kind: 'skill' as const,
      name: 'Revised name',
      body: 'Earlier text',
      ...(mode === 'legacy'
        ? {}
        : {
            base: { version: mode === 'older' ? 1 : 2, digestHex: 'a'.repeat(64) },
          }),
    }
    const api = { ...resourceDraftApi(), formDraft: vi.fn(async () => saved) }
    const view = await openPage(api, null)
    showSharedResource('admin')
    const snapshot = useTeamsStore.getState().snapshot!
    const team = snapshot.byTeamId.team!
    const resource = { ...team.resources[0]!, ...current, body: 'Current text' }
    act(() => {
      useTeamsStore.setState({
        snapshot: { ...snapshot, byTeamId: { team: { ...team, resources: [resource] } } },
      })
    })
    fireEvent.click(view.getByRole('button', { name: 'Edit' }))
    await settle()
    const publish = view.getByRole('button', { name: 'Publish' })
    fireEvent.click(publish)
    await settle()
    expect(api.publishResourceVersion).not.toHaveBeenCalled()
    const diff = view.getByRole('tabpanel')
    expect(diff.textContent).toContain('Current text')
    expect(diff.textContent).toContain('Earlier text')
    fireEvent.click(view.getByRole('button', { name: 'I reviewed the changes' }))
    fireEvent.click(publish)
    await settle()
    expect(api.publishResourceVersion).toHaveBeenCalledWith(
      expect.objectContaining({ reviewed: current, body: 'Earlier text' }),
    )
  },
)

it.each(['resource', 'project'] as const)(
  'cancels the confirmed %s draft before autosave and retries a failed deletion',
  async (form) => {
    const before: TeamFormFields =
      form === 'project'
        ? { name: 'Studio', attemptId: 'attempt' }
        : { name: 'Guide', kind: 'skill', body: 'Earlier' }
    let saved: TeamFormFields | null = before
    let denied = true
    const formDraft = vi.fn(async ({ values, discard }: TeamFormRequest) => {
      if (!values) return saved
      if (!discard) throw new Error('unexpected write')
      if (denied) {
        if (form === 'project') return null
        throw new Error('unavailable')
      }
      if (values.name === before.name) saved = null
      return values
    })
    const view = await openPage({ formDraft }, null)
    if (form === 'project') {
      view.rerender(
        <TooltipProvider>
          <TeamProjectPage teamId="team" projectId={null} />
        </TooltipProvider>,
      )
    } else fireEvent.click(view.getByText('Publish…'))
    await settle()
    fireEvent.change(view.getByDisplayValue(before.name), { target: { value: 'Unsent' } })
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(formDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ values: before, discard: true }),
    )
    expect(view.getByRole('alert').textContent).toMatch(/delete/i)
    denied = false
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(formDraft).toHaveBeenCalledTimes(3)
    expect(saved).toBeNull()
    view.unmount()
    const reopened = await openPage({ formDraft }, null)
    if (form === 'project') {
      reopened.rerender(
        <TooltipProvider>
          <TeamProjectPage teamId="team" projectId={null} />
        </TooltipProvider>,
      )
    } else fireEvent.click(reopened.getByText('Publish…'))
    await settle()
    expect(reopened.queryByDisplayValue(before.name)).toBeNull()
    expect(reopened.queryByDisplayValue('Unsent')).toBeNull()
  },
)

it.each(['resource', 'project'] as const)(
  'keeps the unseen merged %s draft when cancelling after autosave',
  async (form) => {
    const project = form === 'project'
    const field = project ? 'description' : 'body'
    const api = resourceDraftApi(
      project
        ? { name: 'Guide', description: 'Original', attemptId: 'attempt' }
        : { name: 'Guide', kind: 'skill', body: 'Original' },
    )
    const page = (
      <TooltipProvider>
        {project ? (
          <TeamProjectPage teamId="team" projectId={null} />
        ) : (
          <TeamResourcesPage teamId="team" initialProjectId={null} />
        )}
      </TooltipProvider>
    )
    const first = await openPage(api, null)
    if (project) first.rerender(page)
    const second = render(page)
    const editor = within(first.container)
    const writer = within(second.container)
    if (!project) {
      fireEvent.click(editor.getByText('Publish…'))
      fireEvent.click(writer.getByText('Publish…'))
    }
    await settle()
    fireEvent.change(writer.getByDisplayValue('Original'), {
      target: { value: 'Other saved this' },
    })
    await vi.waitFor(() => expect(api.saved?.[field]).toBe('Other saved this'), { timeout: 5000 })
    fireEvent.change(editor.getByDisplayValue('Guide'), { target: { value: 'Renamed' } })
    const merged = { name: 'Renamed', [field]: 'Other saved this' }
    await vi.waitFor(() => expect(api.saved).toMatchObject(merged), { timeout: 5000 })
    expect(editor.getByDisplayValue('Original')).toBeTruthy()

    const previous = useViewStore.getState()
    fireEvent.click(editor.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(api.saved).toMatchObject(merged)
    if (project) {
      expect(useViewStore.getState().main).not.toBe(previous.main)
      useViewStore.setState(previous)
    } else expect(editor.queryByDisplayValue('Renamed')).toBeNull()
    first.unmount()
    second.unmount()
    const reopened = render(page)
    if (!project) fireEvent.click(reopened.getByText('Publish…'))
    await settle()
    expect(reopened.getByDisplayValue('Renamed')).toBeTruthy()
    expect(reopened.getByDisplayValue('Other saved this')).toBeTruthy()
  },
)

it('waits for the in-flight save on cancel without deleting later edits', async () => {
  const write = Promise.withResolvers<TeamFormFields>()
  const first = { name: 'Guide', kind: 'skill' as const, body: 'First' }
  const stored = { ...first, name: 'Saved' }
  const other = { ...stored, body: 'From another window' }
  let disk: TeamFormFields | null = first
  const formDraft = vi.fn(async ({ values, discard }: TeamFormRequest) => {
    if (!values) return disk
    if (!discard) return write.promise
    if (disk && values.body === disk.body && values.name === disk.name) disk = null
    return values
  })
  const view = await openPage({ formDraft }, null)
  fireEvent.click(view.getByText('Publish…'))
  await settle()
  const name = view.getByDisplayValue('Guide')
  fireEvent.change(name, { target: { value: 'Saved' } })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  fireEvent.change(name, { target: { value: 'Unsent' } })
  fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
  await settle()
  expect(formDraft).toHaveBeenCalledTimes(2)
  disk = other
  write.resolve(stored)
  await settle()
  expect(formDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ values: stored, discard: true }),
  )
  expect(disk).toEqual(other)
})

it('distinguishes a failed draft reread from a known change', async () => {
  const api = {
    ...resourceDraftApi(),
    formDraft: vi.fn().mockResolvedValueOnce(null).mockRejectedValue(new Error('read')),
  }
  const view = await openPage(api, null)
  showSharedResource('admin')
  fireEvent.click(view.getByRole('button', { name: 'Edit' }))
  await settle()
  fireEvent.click(view.getByRole('button', { name: 'Publish' }))
  await settle()
  expect(api.publishResourceVersion).not.toHaveBeenCalled()
  expect(view.getByRole('alert').textContent).toMatch(/couldn.t (read|verify)/i)
})

it('keeps a deleted draft on screen and asks for a refresh instead of publishing', async () => {
  const saved = { name: 'Guide', kind: 'skill' as const, body: 'Original' }
  const api = {
    ...resourceDraftApi(),
    formDraft: vi.fn().mockResolvedValueOnce(saved).mockResolvedValue(null),
  }
  const view = await openPage(api, null)
  showSharedResource('admin')
  fireEvent.click(view.getByRole('button', { name: 'Edit' }))
  await settle()
  fireEvent.click(view.getByRole('button', { name: 'Publish' }))
  await settle()
  expect(api.publishResourceVersion).not.toHaveBeenCalled()
  expect(view.getByRole('alert').textContent).toMatch(/refresh/i)
  expect(view.getByDisplayValue('Original')).toBeTruthy()
})

it('requires review when a newer resource version arrives while editing', async () => {
  const api = resourceDraftApi()
  const view = await openPage(api, null)
  showSharedResource('admin')
  fireEvent.click(view.getByRole('button', { name: 'Edit' }))
  await settle()
  expect(view.getByDisplayValue('Original')).toBeTruthy()
  fireEvent.change(view.getByLabelText('Resource name'), { target: { value: 'Revised' } })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  const snapshot = useTeamsStore.getState().snapshot!
  const team = snapshot.byTeamId.team!
  const updated = { ...team.resources[0]!, version: 2, body: 'Newly published content' }
  act(() => {
    useTeamsStore.setState({
      snapshot: { ...snapshot, byTeamId: { team: { ...team, resources: [updated] } } },
    })
  })
  fireEvent.click(view.getByRole('button', { name: 'Publish' }))
  await settle()
  expect(api.publishResourceVersion).not.toHaveBeenCalled()
  expect(api.saved).toMatchObject({
    name: 'Revised',
    base: { version: 1, digestHex: 'a'.repeat(64) },
  })
  expect(view.getByDisplayValue('Newly published content')).toBeTruthy()
  expect(view.getByRole('alert').textContent).toMatch(/review|refresh|reopen|check|compare/i)
})

it('requires review before publishing a draft with content saved in another window', async () => {
  const api = resourceDraftApi()
  const first = await openPage(api, null)
  showSharedResource('admin')
  const second = render(
    <TooltipProvider>
      <TeamResourcesPage teamId="team" initialProjectId={null} />
    </TooltipProvider>,
  )
  const writer = within(first.container)
  const editor = within(second.container)
  fireEvent.click(writer.getByRole('button', { name: 'Edit' }))
  fireEvent.click(editor.getByRole('button', { name: 'Edit' }))
  await settle()
  fireEvent.change(editor.getByLabelText('Resource name'), { target: { value: 'Revised' } })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  fireEvent.change(writer.getByRole('textbox', { name: 'Content' }), {
    target: { value: 'New content' },
  })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  const merged = { name: 'Revised', body: 'New content' }
  expect(api.saved).toMatchObject(merged)
  fireEvent.click(editor.getByRole('button', { name: 'Publish' }))
  await settle()
  expect(api.publishResourceVersion).not.toHaveBeenCalled()
  expect(api.saved).toMatchObject(merged)
  expect(editor.getByDisplayValue('New content')).toBeTruthy()
  expect(editor.getByRole('alert').textContent).toMatch(/review|refresh|reopen|check|compare/i)
})

it.each(['Use saved draft', 'Keep my edits'])(
  'resolves a conflict without reapplying a reverted name (%s)',
  async (choice) => {
    const before = { name: 'Draft', body: 'Before', kind: 'skill' as const }
    const latest = { ...before, name: 'Renamed elsewhere', body: 'Other text' }
    const formDraft = vi
      .fn<NonNullable<TeamsApi['formDraft']>>()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(latest)
      .mockImplementation(async ({ values }) => values ?? latest)
    const view = await openPage({ formDraft }, null)
    fireEvent.click(view.getByText('Publish…'))
    await settle()
    const name = view.getByLabelText('Resource name')
    fireEvent.change(name, { target: { value: 'Temporary' } })
    fireEvent.change(name, { target: { value: before.name } })
    fireEvent.change(view.getByRole('textbox', { name: 'Content' }), {
      target: { value: 'My text' },
    })
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(view.getByRole('alert').textContent).toContain(latest.body)
    fireEvent.click(view.getByRole('button', { name: choice }))
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(view.getByDisplayValue(latest.name)).toBeTruthy()
    expect(view.queryByRole('alert')).toBeNull()
    if (choice === 'Keep my edits') {
      expect(view.getByDisplayValue('My text')).toBeTruthy()
      expect(formDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({ changed: { body: latest.body } }),
      )
    } else {
      expect(view.getByDisplayValue(latest.body)).toBeTruthy()
      expect(formDraft).toHaveBeenCalledTimes(2)
    }
  },
)

it.each(['skip', 'error'])(
  'keeps unwritten fields and warns on exit after an automatic save (%s)',
  async (failure) => {
    const initial: TeamFormFields = { name: 'Guide', kind: 'skill', body: 'Before' }
    let saved = initial
    let failing = true
    const formDraft = vi.fn(async ({ values, changed }: TeamFormRequest) => {
      if (!values) return saved
      if (failing) {
        if (failure === 'skip') return null
        throw new Error('disk full')
      }
      for (const key of Object.keys(changed ?? {}) as (keyof TeamFormFields)[]) {
        saved = { ...saved, [key]: values[key] }
      }
      return saved
    })
    const setPendingFlush = vi.fn()
    const onBeforeQuitFlush = vi.fn<NonNullable<typeof kettu.app.onBeforeQuitFlush>>(() => () => {})
    const view = await openPage({ formDraft }, null, 'lead', false, {
      ...kettu.app,
      setPendingFlush,
      onBeforeQuitFlush,
    })
    fireEvent.click(view.getByText('Publish…'))
    await settle()
    fireEvent.change(view.getByLabelText('Resource name'), { target: { value: 'Handbook' } })
    const body = view.getByRole('textbox', { name: 'Content' })
    fireEvent.change(body, { target: { value: 'x'.repeat(43) } })
    const warning = await view.findByRole('alert')
    expect(setPendingFlush).toHaveBeenLastCalledWith(true)
    expect(warning.textContent).toMatch(/save|draft/i)
    const flush = onBeforeQuitFlush.mock.calls[0]![0]
    await act(async () => {
      expect(await flush()).toBe(false)
    })
    expect(saved).toEqual(initial)
    failing = false
    fireEvent.change(body, { target: { value: 'Safe text' } })
    await act(async () => {
      expect(await flush()).toBe(true)
    })
    expect(saved).toMatchObject({ name: 'Handbook', body: 'Safe text' })
    expect(setPendingFlush).toHaveBeenLastCalledWith(false)
    expect(view.queryByRole('alert')).toBeNull()
  },
)

it.each(['delayed', 'retried'])('asks before replacing unseen edits on a %s read', async (mode) => {
  const read = Promise.withResolvers<TeamFormFields>()
  const saved = { name: 'From another window', kind: 'skill' as const, body: 'Their text' }
  const formDraft = vi.fn(({ values }: TeamFormRequest) =>
    values ? Promise.resolve(values) : read.promise,
  )
  if (mode === 'retried') formDraft.mockRejectedValueOnce(new Error('offline'))
  const view = await openPage({ formDraft }, null)
  showSharedResource('admin')
  fireEvent.click(view.getByRole('button', { name: 'Edit' }))
  await settle()
  const body = view.getByRole('textbox', { name: 'Content' })
  expect(view.getByDisplayValue('Original')).toBeTruthy()
  fireEvent.change(body, { target: { value: 'My' } })
  fireEvent.change(body, { target: { value: 'My text' } })
  window.dispatchEvent(new Event('pagehide'))
  read.resolve(saved)
  await settle()
  expect(view.getByDisplayValue(saved.name)).toBeTruthy()
  expect(view.getByDisplayValue('My text')).toBeTruthy()
  expect(formDraft.mock.calls.some(([request]) => request.values)).toBe(false)
  expect(view.getByRole('alert').textContent).toContain(saved.body)
  fireEvent.click(view.getByRole('button', { name: 'Keep my edits' }))
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  expect(formDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      changed: { body: saved.body },
      values: { ...saved, body: 'My text' },
    }),
  )
})

it('retries a failed read before writing and omits edits undone before saving', async () => {
  const saved = { name: '', kind: 'skill' as const, body: '' }
  const formDraft = vi
    .fn<NonNullable<TeamsApi['formDraft']>>()
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockImplementation(async ({ values }) => values ?? saved)
  const view = await openPage({ formDraft }, null)
  fireEvent.click(view.getByText('Publish…'))
  await settle()
  fireEvent.change(view.getByLabelText('Resource name'), { target: { value: 'Guide' } })
  fireEvent.change(view.getByLabelText('Resource name'), { target: { value: '' } })
  fireEvent.change(view.getByRole('textbox', { name: 'Content' }), {
    target: { value: 'New text' },
  })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  expect(formDraft).toHaveBeenCalledTimes(3)
  expect(formDraft).toHaveBeenLastCalledWith(expect.objectContaining({ changed: { body: '' } }))
})

it('ignores a late read when moving from a new draft to an existing resource', async () => {
  const read = Promise.withResolvers<TeamFormFields>()
  const formDraft = vi.fn(({ resourceId }: TeamFormRequest) =>
    resourceId ? Promise.resolve(null) : read.promise,
  )
  const view = await openPage({ formDraft }, null)
  showSharedResource('admin')
  fireEvent.click(view.getByText('Publish…'))
  fireEvent.click(view.getAllByRole('button', { name: 'Edit' }).at(-1)!)
  await settle()
  expect(view.getByDisplayValue('Original')).toBeTruthy()
  read.resolve({ name: 'Another draft', body: 'Unrelated text', kind: 'skill' })
  await settle()
  expect(view.getByDisplayValue('Original')).toBeTruthy()
  expect(view.queryByDisplayValue('Unrelated text')).toBeNull()
})

it('restores unsaved edits after leaving and reopening the same form', async () => {
  let failed = true
  const formDraft = vi.fn(async ({ values }: TeamFormRequest) => {
    if (!values) return null
    if (failed) throw new Error('disk full')
    return values
  })
  const first = await openPage({ formDraft }, null)
  fireEvent.click(first.getByText('Publish…'))
  await settle()
  fireEvent.change(first.getByLabelText('Resource name'), { target: { value: 'Still here' } })
  first.unmount()
  await settle()
  const second = await openPage({ formDraft }, null)
  fireEvent.click(second.getByText('Publish…'))
  await settle()
  expect(second.getByDisplayValue('Still here')).toBeTruthy()
  failed = false
  fireEvent.click(second.getByRole('button', { name: 'Retry' }))
  await settle()
  expect(formDraft).toHaveBeenCalledTimes(3)
  expect(second.queryByRole('alert')).toBeNull()
})

it('keeps saved fields when typing before the draft arrives and leaving', async () => {
  const read = Promise.withResolvers<TeamFormFields>()
  const formDraft = vi.fn((input: TeamFormRequest) =>
    input.values ? Promise.resolve(input.values) : read.promise,
  )
  const view = await openPage({ formDraft }, null)
  fireEvent.click(view.getByText('Publish…'))
  fireEvent.change(view.getByLabelText('Resource name'), { target: { value: 'New name' } })
  view.unmount()
  const saved = { name: '', kind: 'prompt' as const, body: 'Saved work', summary: 'Outline' }
  read.resolve(saved)
  await settle()
  expect(formDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ values: { ...saved, name: 'New name' }, changed: { name: '' } }),
  )
})

it('only sends the fields edited since the previous draft save as changes', async () => {
  const formDraft = vi.fn(resourceDraftApi().formDraft)
  const view = await openPage({ formDraft }, null)
  fireEvent.click(view.getByText('Publish…'))
  await settle()
  fireEvent.change(view.getByRole('textbox', { name: 'Content' }), {
    target: { value: 'My draft' },
  })
  window.dispatchEvent(new Event('pagehide'))
  await settle()
  expect(formDraft).toHaveBeenLastCalledWith(expect.objectContaining({ changed: { body: '' } }))
  fireEvent.change(view.getByLabelText('Resource name'), { target: { value: 'Revised' } })
  view.unmount()
  await settle()
  expect(formDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      values: expect.objectContaining({ body: 'My draft', name: 'Revised' }),
      changed: { name: '' },
    }),
  )
})

it.each(['after read', 'before read', 'replaced'] as const)(
  'checks the saved project attempt when reopening during the first write (%s)',
  async (mode) => {
    const read = Promise.withResolvers<null>()
    const write = Promise.withResolvers<void>()
    let saved: TeamFormFields | null = null
    const formDraft = vi.fn(async ({ values }: TeamFormRequest) => {
      if (!values) return saved ?? read.promise
      await write.promise
      return (saved = values)
    })
    const createProject = vi
      .fn()
      .mockResolvedValue({ ok: false, code: 'validation', message: 'project_draft_changed' })
    const open = async () => {
      const view = await openPage({ formDraft, createProject }, null)
      view.rerender(
        <TooltipProvider>
          <TeamProjectPage teamId="team" projectId={null} />
        </TooltipProvider>,
      )
      await settle()
      return view
    }
    if (mode !== 'before read') read.resolve(null)
    const first = await open()
    fireEvent.change(first.getByLabelText('Project name'), { target: { value: 'Studio' } })
    first.unmount()
    const second = await open()
    read.resolve(null)
    await settle()
    const attemptId = formDraft.mock.calls.find(([call]) => call.values)?.[0].values?.attemptId
    expect(attemptId).toEqual(expect.any(String))
    write.resolve()
    await settle()
    if (mode === 'replaced') saved = { name: 'New draft', attemptId: 'different' }
    fireEvent.click(second.getByRole('switch', { name: 'Project recovery code' }))
    fireEvent.click(second.getByRole('button', { name: 'Create project' }))
    await settle()
    if (mode === 'replaced') {
      expect(createProject).not.toHaveBeenCalled()
      expect(second.getByDisplayValue('New draft')).toBeTruthy()
      expect(second.getByRole('alert').textContent).toMatch(/reopen/i)
    } else {
      expect(createProject).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Studio',
          attemptId,
          teamId: 'team',
          myAccountId: 'editor',
          instanceId: 'company',
        }),
      )
      expect(second.getByRole('alert').textContent).toMatch(/reopen/i)
    }
  },
)

it('reads a reopened form only after its previous save has settled', async () => {
  const write = Promise.withResolvers<null>()
  let saved: TeamFormFields | null = null
  const formDraft = vi.fn(async ({ values }: TeamFormRequest) => {
    if (!values) return saved
    await write.promise
    saved = values
    return saved
  })
  const first = await openPage({ formDraft }, null)
  fireEvent.click(first.getByText('Publish…'))
  await settle()
  fireEvent.change(first.getByLabelText('Resource name'), { target: { value: 'My draft' } })
  first.unmount()
  const second = await openPage({ formDraft }, null)
  fireEvent.click(second.getByText('Publish…'))
  await settle()
  expect(formDraft).toHaveBeenCalledTimes(2)
  write.resolve(null)
  await settle()
  expect(second.getByDisplayValue('My draft')).toBeTruthy()
})

it('flushes team edits before shutdown and waits until the write settles', async () => {
  const write = Promise.withResolvers<null>()
  const formDraft = vi.fn((input: TeamFormRequest) =>
    input.values ? write.promise.then(() => input.values!) : Promise.resolve(null),
  )
  const setPendingFlush = vi.fn()
  const onBeforeQuitFlush = vi.fn<NonNullable<typeof kettu.app.onBeforeQuitFlush>>(() => () => {})
  const view = await openPage({ formDraft }, null, 'lead', false, {
    ...kettu.app,
    setPendingFlush,
    onBeforeQuitFlush,
  })
  fireEvent.click(view.getByText('Publish…'))
  await settle()
  fireEvent.change(view.getByRole('textbox', { name: 'Content' }), {
    target: { value: 'Last edit' },
  })
  expect(setPendingFlush).toHaveBeenLastCalledWith(true)
  inboxUndoQueue.schedule({
    id: 'reply',
    meta: { commitId: 'reply', senderKey: 'sender', kind: 'done', label: 'Reply' },
    onUndo: vi.fn(),
    onError: vi.fn(),
    commit: async () => {},
  })
  expect(onBeforeQuitFlush).toHaveBeenCalledTimes(2)
  const finished = vi.fn()
  const closing = Promise.all(onBeforeQuitFlush.mock.calls.map(([flush]) => flush())).then(finished)
  await settle()
  expect(inboxUndoQueue.hasPendingWork).toBe(false)
  expect(setPendingFlush.mock.calls).toEqual([[true], [true]])
  expect(formDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ values: expect.objectContaining({ body: 'Last edit' }) }),
  )
  expect(finished).not.toHaveBeenCalled()
  write.resolve(null)
  await closing
  expect(setPendingFlush).toHaveBeenLastCalledWith(false)
})

it.each([true, false])(
  'explains which earlier project content the new code can open (joined later: %s)',
  async (missing) => {
    const { getByText, queryByText } = await openPage(
      {
        prepareRecoveryCode: vi.fn().mockResolvedValue({
          ok: true,
          data: { code: 'sample', draftToken: 'token', verifyGroups: [], fingerprint: 'sample' },
        }),
      },
      undefined,
      'lead',
      missing,
    )
    fireEvent.click(getByText('Rotate project recovery code'))
    await settle()
    expect(getByText('sample')).toBeTruthy()
    expect(!!queryByText(/This computer has no keys for content from before you joined/)).toBe(
      missing,
    )
  },
)

it('lets a lead add an accepted invitee directly from the project notice', async () => {
  const setProjectMemberRole = vi.fn().mockResolvedValue({ ok: true })
  const page = await openPage({ setProjectMemberRole })
  const team = useTeamsStore.getState().snapshot!.byTeamId.team!
  const update = (pendingInvitees: string[]) => {
    const members = [{ accountId: 'guest', displayName: 'Robin', status: 'active', role: 'member' }]
    const projects = [{ ...team.projects[0], pendingInvitees }]
    act(() =>
      useTeamsStore.setState({
        snapshot: {
          byTeamId: { team: { ...team, members, projects } },
        } as unknown as TeamsSnapshot,
      }),
    )
  }
  update(['guest'])
  const notice = /Robin accepted the invitation/
  expect(page.getByText(notice)).toBeTruthy()
  const add = page
    .getAllByRole('button', { name: 'Add to project' })
    .find((button) => !button.hasAttribute('disabled'))
  fireEvent.click(add!)
  await settle()
  expect(setProjectMemberRole).toHaveBeenCalledExactlyOnceWith({
    teamId: 'team',
    projectId: 'project',
    accountId: 'guest',
    role: 'member',
  })
  update([])
  expect(page.queryByText(notice)).toBeNull()
})

it.each([
  { known: [], text: 'Couldn’t check who is waiting to join this project.' },
  { known: ['guest'], text: /This list may be incomplete/ },
])('says when who waits to join could not be read, and reads it again', async ({ known, text }) => {
  const syncTeam = vi.fn().mockResolvedValue({ ok: false, code: 'network' })
  const page = await openPage({ syncTeam })
  const team = useTeamsStore.getState().snapshot!.byTeamId.team!
  const members = [{ accountId: 'guest', displayName: 'Robin', status: 'active', role: 'member' }]
  const pending = { pendingInvitees: known, pendingInviteesUnread: true }
  act(() =>
    useTeamsStore.setState({
      snapshot: {
        byTeamId: {
          team: { ...team, members, projects: [{ ...team.projects[0], ...pending }] },
        },
      } as unknown as TeamsSnapshot,
    }),
  )
  expect(page.getByText(text)).toBeTruthy()
  expect(page.queryAllByText(/Robin accepted the invitation/)).toHaveLength(known.length)
  fireEvent.click(page.getByRole('button', { name: 'Try again' }))
  await settle()
  expect(syncTeam).toHaveBeenCalledOnce()
})

it('lets a project lead republish the displayed name and description unchanged', async () => {
  const updateProjectMetadata = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const { getByText, getByDisplayValue } = await openPage({ updateProjectMetadata })
  expect(getByText(info.name)).toBeTruthy()
  expect(getByText(info.description)).toBeTruthy()
  fireEvent.click(getByText('Name and description'))
  expect(getByDisplayValue(info.name)).toBeTruthy()
  expect(getByDisplayValue(info.description)).toBeTruthy()
  fireEvent.click(getByText('Save'))
  await settle()
  expect(updateProjectMetadata).toHaveBeenCalledExactlyOnceWith(info)
})

it('keeps the project readable without an edit action on an older desktop', async () => {
  const { getByText, queryByText } = await openPage({})
  expect(getByText(info.name)).toBeTruthy()
  expect(queryByText('Name and description')).toBeNull()
})

it.each([
  { projectId: null, kind: 'withdrawals', label: 'List of withdrawn versions' },
  { projectId: 'project', kind: 'activations', label: 'Active skills and prompts' },
])('only saves the restored $kind list on request when all items are withdrawn', async (list) => {
  const republishRestoredList = vi.fn(async () => ({ ok: true as const, data: undefined }))
  const { getByText } = await openPage({ republishRestoredList }, list.projectId)
  expect(getByText('Withdrawn')).toBeTruthy()
  expect(getByText(list.label)).toBeTruthy()
  expect(republishRestoredList).not.toHaveBeenCalled()
  fireEvent.click(getByText('Republish'))
  await settle()
  expect(republishRestoredList).toHaveBeenCalledExactlyOnceWith('team', list.projectId, list.kind)
})

it('hides the restored project list from a team admin who is not a lead', async () => {
  const { queryByText } = await openPage({ republishRestoredList: vi.fn() }, 'project', 'member')
  expect(queryByText('Republish')).toBeNull()
})

const originalNeeded = { ok: false, code: 'list_original_needed' } as const

it('requires a separate confirmation to rebuild a list and names the exact version', async () => {
  const republishRestoredList = vi.fn().mockResolvedValue(originalNeeded)
  const rebuildRestoredList = vi.fn().mockResolvedValue({ ok: true })
  const { getByText, queryByText } = await openPage(
    { republishRestoredList, rebuildRestoredList },
    'project',
  )
  expect(queryByText('Rebuild list')).toBeNull()
  fireEvent.click(getByText('Republish'))
  await settle()
  expect(republishRestoredList).toHaveBeenCalledExactlyOnceWith('team', 'project', 'activations')
  expect(getByText(/computer that read the latest version/i)).toBeTruthy()
  fireEvent.click(getByText('Rebuild list'))
  expect(getByText(/stay off/i)).toBeTruthy()
  expect(rebuildRestoredList).not.toHaveBeenCalled()
  fireEvent.click(getByText('Cancel'))
  expect(queryByText('Rebuild and publish')).toBeNull()
  fireEvent.click(getByText('Rebuild list'))
  fireEvent.click(getByText('Rebuild and publish'))
  await settle()
  expect(rebuildRestoredList).toHaveBeenCalledExactlyOnceWith('team', 'project', 'activations', 3)
})

it.each(['account', 'server', 'version'])('drops rebuild on %s change', async (what) => {
  const republishRestoredList = vi.fn().mockResolvedValue(originalNeeded)
  const rebuildRestoredList = vi.fn()
  const { getByText, queryByText } = await openPage(
    { republishRestoredList, rebuildRestoredList },
    'project',
  )
  fireEvent.click(getByText('Republish'))
  await settle()
  fireEvent.click(getByText('Rebuild list'))
  const snapshot = useTeamsStore.getState().snapshot!
  const team = snapshot.byTeamId.team!
  const changed = {
    ...team,
    summary: {
      ...team.summary,
      ...(what === 'account' ? { myAccountId: 'another' } : {}),
      ...(what === 'server' ? { instanceId: 'another' } : {}),
    },
    restoredLists: team.restoredLists?.map((list) =>
      what === 'version' ? { ...list, publishedVersion: 4 } : list,
    ),
  }
  act(() => useTeamsStore.setState({ snapshot: { ...snapshot, byTeamId: { team: changed } } }))
  expect(queryByText('Rebuild and publish')).toBeNull()
  expect(queryByText('Rebuild list')).toBeNull()
  expect(rebuildRestoredList).not.toHaveBeenCalled()
})

it.each(['missing API', 'no version', 'incomplete history'])(
  'does not offer a rebuild with %s',
  async (why) => {
    const incomplete = why === 'incomplete history'
    const failure = incomplete ? { ok: false, code: 'list_withdrawals_incomplete' } : originalNeeded
    const republishRestoredList = vi.fn().mockResolvedValue(failure)
    const api = why === 'missing API' ? {} : { rebuildRestoredList: vi.fn() }
    const { getByText, queryByText } = await openPage(
      { republishRestoredList, ...api },
      why === 'no version' ? null : 'project',
    )
    fireEvent.click(getByText('Republish'))
    await settle()
    expect(queryByText('Rebuild list')).toBeNull()
    expect(getByText(incomplete ? /complete withdrawal history/i : /latest version/i)).toBeTruthy()
  },
)

it('submits a project recovery replacement only once while the answer is pending', async () => {
  const verifyGroups = [1, 2, 3, 4].map((index) => ({ index, expected: 'EX0' + index }))
  const pending = Promise.withResolvers<{ ok: true; data: undefined }>()
  const rotateProjectRecoveryCode = vi.fn(() => pending.promise)
  const { getByText, container } = await openPage({
    prepareRecoveryCode: vi.fn().mockResolvedValue({
      ok: true,
      data: { code: 'sample', draftToken: 'token', verifyGroups, fingerprint: 'sample' },
    }),
    rotateProjectRecoveryCode,
  })
  fireEvent.click(getByText('Rotate project recovery code'))
  await settle()
  for (const { index, expected } of verifyGroups) {
    fireEvent.change(container.querySelector('#rc-group-token-' + index)!, {
      target: { value: expected },
    })
  }
  const last = container.querySelector('#rc-group-token-4')!
  fireEvent.keyDown(last, { key: 'Enter' })
  fireEvent.keyDown(last, { key: 'Enter' })
  await act(async () => pending.resolve({ ok: true, data: undefined }))
  expect(rotateProjectRecoveryCode).toHaveBeenCalledTimes(1)
})
