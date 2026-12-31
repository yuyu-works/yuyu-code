import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newRoutineDraftKey } from '@shared/routine-new-draft'
import { ROUTINE_NAME_CHARS, type Routine, type Schedule } from '@shared/routines'
import { nextRuns } from '@shared/schedule'
import type { AgentId } from '@shared/thread'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import RoutinePage from '@renderer/features/routines/routine-page'
import { duplicateRoutineDraft, duplicateRoutineName } from '@renderer/features/routines/model'
import { ScheduleField } from '@renderer/features/routines/schedule-field'
import { applyLanguage } from '@renderer/lib/i18n'
import { dropFormDrafts } from '@renderer/stores/form-drafts'
import { getNewRoutineDraft, useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { mountGuard, seedStores, settle } from './fixtures'

MotionGlobalConfig.skipAnimations = true

let guard: ReturnType<typeof mountGuard>

beforeEach(async () => {
  applyLanguage('en')
  seedStores()
  dropFormDrafts()
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      general: { ...s.settings.general, defaultAgent: 'claude-code' as AgentId },
    },
  }))
  await settle()
  guard = mountGuard()
})

afterEach(() => {
  cleanup()
  dropFormDrafts()
  guard.restore()
  vi.restoreAllMocks()
})

describe('new routine title Escape cancellation (#11484)', () => {
  const draftKey = newRoutineDraftKey({ fixedHost: undefined, projectPath: '/Users/me/code/app' })

  it('restores the previous name in the input, draft and create request on Escape', async () => {
    const created = useRoutinesStore.getState().byId['r-000000000001']!
    const create = vi.fn().mockResolvedValue(created)
    useRoutinesStore.setState({ create })

    render(
      <TooltipProvider>
        <RoutinePage example={null} projectPath="/Users/me/code/app" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()
    guard.expectNoCrash('new routine page')

    const promptInput = screen.getByPlaceholderText('What should the agent do each time?')
    fireEvent.change(promptInput, { target: { value: 'Check build status' } })

    const renameButton = screen.getByRole('button', { name: 'Rename' })
    const nameInput = screen.getByLabelText<HTMLInputElement>('Routine name')

    fireEvent.click(renameButton)
    expect(document.activeElement).toBe(nameInput)
    fireEvent.change(nameInput, { target: { value: 'Original' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await settle()

    expect(nameInput.value).toBe('Original')
    expect(getNewRoutineDraft(draftKey, undefined)?.name).toBe('Original')

    // Start a second rename and cancel it with Escape.
    fireEvent.click(renameButton)
    expect(document.activeElement).toBe(nameInput)
    fireEvent.change(nameInput, { target: { value: 'Discard me' } })
    expect(nameInput.value).toBe('Discard me')
    fireEvent.keyDown(nameInput, { key: 'Escape' })
    await settle()

    expect(document.activeElement).not.toBe(nameInput)
    expect(nameInput.value).toBe('Original')
    expect(getNewRoutineDraft(draftKey, undefined)?.name).toBe('Original')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create routine' }))
    })
    await settle()

    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ name: 'Original' })
  })

  it('keeps the edited name on blur and uses it as the baseline for a later Escape', async () => {
    render(
      <TooltipProvider>
        <RoutinePage example={null} projectPath="/Users/me/code/app" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const renameButton = screen.getByRole('button', { name: 'Rename' })
    const nameInput = screen.getByLabelText<HTMLInputElement>('Routine name')

    fireEvent.click(renameButton)
    fireEvent.change(nameInput, { target: { value: 'Saved on blur' } })
    fireEvent.blur(nameInput)
    await settle()

    expect(nameInput.value).toBe('Saved on blur')
    expect(getNewRoutineDraft(draftKey, undefined)?.name).toBe('Saved on blur')

    fireEvent.click(renameButton)
    fireEvent.change(nameInput, { target: { value: 'Cancelled edit' } })
    fireEvent.keyDown(nameInput, { key: 'Escape' })
    await settle()

    expect(nameInput.value).toBe('Saved on blur')
    expect(getNewRoutineDraft(draftKey, undefined)?.name).toBe('Saved on blur')
  })

  it('ignores Escape during IME composition', async () => {
    render(
      <TooltipProvider>
        <RoutinePage example={null} projectPath="/Users/me/code/app" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const renameButton = screen.getByRole('button', { name: 'Rename' })
    const nameInput = screen.getByLabelText<HTMLInputElement>('Routine name')

    fireEvent.click(renameButton)
    fireEvent.change(nameInput, { target: { value: 'Original' } })
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await settle()

    fireEvent.click(renameButton)
    fireEvent.change(nameInput, { target: { value: 'Composing' } })
    fireEvent.keyDown(nameInput, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(nameInput, { key: 'Escape', keyCode: 229 })
    await settle()

    expect(document.activeElement).toBe(nameInput)
    expect(nameInput.value).toBe('Composing')
  })

  it('does not leave a dirty draft when cancelling the first edit on an untouched form', async () => {
    render(
      <TooltipProvider>
        <RoutinePage example={null} projectPath="/Users/me/code/app" />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const renameButton = screen.getByRole('button', { name: 'Rename' })
    const nameInput = screen.getByLabelText<HTMLInputElement>('Routine name')

    fireEvent.click(renameButton)
    fireEvent.change(nameInput, { target: { value: 'Temporary' } })
    await settle()
    expect(getNewRoutineDraft(draftKey, undefined)?.name).toBe('Temporary')

    fireEvent.keyDown(nameInput, { key: 'Escape' })
    await settle()

    expect(nameInput.value).toBe('')
    expect(getNewRoutineDraft(draftKey, undefined)).toBeNull()
  })
})

describe('schedule field Escape after invalid time (#11483)', () => {
  it('saves pending weekday changes when Escape restores a valid clock and keeps preview aligned', async () => {
    // Friday 2026-12-25 10:00 UTC: Monday-only next run is Dec 28, adding Saturday moves it to Dec 26.
    const fixedNow = Date.UTC(2026, 11, 25, 10, 0, 0)
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)

    const initial: Schedule = { kind: 'weekly', days: [1], time: '09:00', timeZone: 'UTC' }
    let saved: Schedule = initial
    const onSchedule = vi.fn((next: Schedule) => {
      saved = next
    })

    const { rerender } = render(
      <TooltipProvider>
        <ScheduleField schedule={saved} saved={saved} timeZone="UTC" onSchedule={onSchedule} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const timeInput = screen.getByLabelText<HTMLInputElement>('Time')
    fireEvent.change(timeInput, { target: { value: '24:00' } })
    fireEvent.keyDown(timeInput, { key: 'Enter' })
    await settle()
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(onSchedule).toHaveBeenCalledTimes(0)

    // Select Saturday while time is invalid; save must wait until time is valid again.
    fireEvent.click(screen.getByRole('button', { name: 'Saturday' }))
    await settle()
    expect(onSchedule).toHaveBeenCalledTimes(0)

    // Refocus the time field and press Escape: time reverts to 09:00 and Saturday is saved once.
    fireEvent.focus(timeInput)
    fireEvent.keyDown(timeInput, { key: 'Escape' })
    await settle()

    expect(timeInput.value).toBe('09:00')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onSchedule).toHaveBeenCalledTimes(1)
    expect(onSchedule).toHaveBeenCalledWith({
      kind: 'weekly',
      days: [1, 6],
      time: '09:00',
      timeZone: 'UTC',
    })

    rerender(
      <TooltipProvider>
        <ScheduleField schedule={saved} saved={saved} timeZone="UTC" onSchedule={onSchedule} />
      </TooltipProvider>,
    )
    await settle()

    const savedNext = nextRuns(saved, fixedNow, { count: 1, timeZone: 'UTC' })[0]!.at
    expect(new Date(savedNext).toISOString()).toBe('2026-12-26T09:00:00.000Z')
    expect(screen.getByRole('button', { name: 'Saturday' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it('does not trigger an extra save when Escape cancels an invalid time without other edits', async () => {
    const fixedNow = Date.UTC(2026, 11, 25, 10, 0, 0)
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)

    const saved: Schedule = { kind: 'weekly', days: [1], time: '09:00', timeZone: 'UTC' }
    const onSchedule = vi.fn()

    render(
      <TooltipProvider>
        <ScheduleField schedule={saved} saved={saved} timeZone="UTC" onSchedule={onSchedule} />
      </TooltipProvider>,
      guard.rootOptions,
    )
    await settle()

    const timeInput = screen.getByLabelText<HTMLInputElement>('Time')
    fireEvent.change(timeInput, { target: { value: '24:00' } })
    fireEvent.keyDown(timeInput, { key: 'Enter' })
    await settle()
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.focus(timeInput)
    fireEvent.keyDown(timeInput, { key: 'Escape' })
    await settle()

    expect(timeInput.value).toBe('09:00')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onSchedule).toHaveBeenCalledTimes(0)
  })

  it('duplicateRoutineDraft keeps standalone unheld full-access, drops Bot/held full-access, and narrows holds', () => {
    const base: Routine = {
      id: 'r-0123456789ab',
      name: 'a'.repeat(ROUTINE_NAME_CHARS),
      prompt: 'Check status',
      agentId: 'claude-code',
      projectPath: '/repo',
      readRoots: ['/docs'],
      botId: 'bot-1',
      inheritBotAgent: true,
      options: [{ id: 'model', value: 'opus' }],
      trigger: {
        kind: 'schedule',
        schedule: { kind: 'weekly', days: [1, 3], time: '09:00', timeZone: 'Asia/Tokyo' },
      },
      scope: { level: 'commands', web: true },
      botFullAccess: true,
      permissionMode: 'auto',
      allowSubsessions: true,
      reportPolicy: 'on_error',
      timeLimitMinutes: 120,
      keptRunSessions: 25,
      enabled: true,
      createdAt: 1,
      updatedAt: 2,
      checkedThrough: 2,
    }

    const copied = duplicateRoutineDraft(base)
    expect(copied.name.length).toBeLessThanOrEqual(ROUTINE_NAME_CHARS)
    expect(copied.name.endsWith('(Copy)')).toBe(true)
    expect(copied.botId).toBe('bot-1')
    expect(copied.inheritBotAgent).toBe(true)
    expect(copied.readRoots).toEqual(['/docs'])
    expect(copied.trigger.schedule).toEqual({
      kind: 'weekly',
      days: [1, 3],
      time: '09:00',
      timeZone: 'Asia/Tokyo',
    })
    expect(copied.permissionMode).toBe('auto')
    expect(copied.allowSubsessions).toBe(true)
    expect(copied.reportPolicy).toBe('on_error')
    expect(copied.keptRunSessions).toBe(25)
    expect(copied.botFullAccess).toBeUndefined()

    const standaloneFull = duplicateRoutineDraft({
      ...base,
      botId: undefined,
      inheritBotAgent: true,
      botFullAccess: undefined,
      permissionMode: 'full-access',
    })
    expect(standaloneFull.botId).toBeUndefined()
    expect(standaloneFull.inheritBotAgent).toBeUndefined()
    expect(standaloneFull.permissionMode).toBe('full-access')
    expect(standaloneFull.botFullAccess).toBeUndefined()

    const heldCommandsFull = duplicateRoutineDraft({
      ...base,
      botId: undefined,
      botFullAccess: undefined,
      permissionMode: 'full-access',
      hold: { outside: false, level: 'commands' },
    })
    expect(heldCommandsFull.permissionMode).toBe('auto')
    expect(heldCommandsFull.permissionMode).not.toBe('full-access')

    const heldOutsideFull = duplicateRoutineDraft({
      ...base,
      botId: undefined,
      botFullAccess: undefined,
      permissionMode: 'full-access',
      hold: { outside: true, level: 'full' },
    })
    expect(heldOutsideFull.permissionMode).toBeUndefined()

    const botFullPreset = duplicateRoutineDraft({
      ...base,
      botId: 'bot-1',
      botFullAccess: true,
      permissionMode: 'full-access',
    })
    expect(botFullPreset.permissionMode).toBeUndefined()
    expect(botFullPreset.botFullAccess).toBeUndefined()

    const unknownPreset = duplicateRoutineDraft({
      ...base,
      botId: undefined,
      inheritBotAgent: undefined,
      botFullAccess: undefined,
      permissionMode: 'future-preset' as unknown as Routine['permissionMode'],
    })
    expect(unknownPreset.permissionMode).toBe('ask')

    const heldOutside = duplicateRoutineDraft({
      ...base,
      hold: { outside: true, level: 'read' },
    })
    expect(heldOutside.scope).toEqual({ level: 'read', web: false })
    expect(heldOutside.permissionMode).toBe('ask')
    expect(heldOutside.allowSubsessions).toBeUndefined()
    expect(heldOutside.botFullAccess).toBeUndefined()

    const heldWrite = duplicateRoutineDraft({
      ...base,
      hold: { outside: false, level: 'write' },
    })
    expect(heldWrite.scope).toEqual({ level: 'edit', web: true })
    expect(heldWrite.permissionMode).toBe('accept-edits')
    expect(heldWrite.allowSubsessions).toBeUndefined()

    const heldUnread = duplicateRoutineDraft({
      ...base,
      hold: { outside: false, level: 'future-tier' } as unknown as Routine['hold'],
    })
    expect(heldUnread.scope).toEqual({ level: 'read', web: false })
    expect(heldUnread.permissionMode).toBe('ask')
    expect(heldUnread.allowSubsessions).toBeUndefined()
    expect(heldUnread.readRoots).toBeUndefined()

    const clamped = duplicateRoutineName('x'.repeat(ROUTINE_NAME_CHARS))
    expect(clamped.length).toBe(ROUTINE_NAME_CHARS)
    expect(clamped.endsWith('(Copy)')).toBe(true)
    const emojiClamped = duplicateRoutineName('\uD83D\uDE80'.repeat(65))
    expect(emojiClamped.length).toBeLessThanOrEqual(ROUTINE_NAME_CHARS)
    expect(emojiClamped.endsWith('(Copy)')).toBe(true)
    expect(emojiClamped.isWellFormed()).toBe(true)
  })
})
