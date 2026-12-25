// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoutineDelivery } from '@shared/routine-delivery'
import type { RoutineView, RunView } from '@shared/routines'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { applyLanguage } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { openRoutine, openRoutines, useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from '@renderer/smoke/fixtures'

const hostMock = vi.hoisted(() => vi.fn())
const hostAtMock = vi.hoisted(() => vi.fn())

vi.mock('@renderer/lib/host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/lib/host')>()
  return {
    ...actual,
    host: hostMock,
    hostAt: hostAtMock,
  }
})

import RoutineDetail from '@renderer/features/routines/routine-detail'
import RoutineRowsPage from '@renderer/features/routines/rows-page'
import { getNewRoutineDraft, setNewRoutineDraft } from '@renderer/stores/routines'
import { newRoutineDraftKey } from '@shared/routine-new-draft'

const ROUTINE_ID = 'r-000000000001'
const BOT_ID = 'release-bot'

const TARGET: RoutineDelivery = {
  botId: BOT_ID,
  channelKey: 'telegram',
  chatId: 'chat-1',
  direct: true,
  channelTitle: 'Telegram',
  chatTitle: 'Alice',
}

beforeEach(() => {
  applyLanguage('en')
  seedStores()
  hostMock.mockReset()
  hostAtMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('RoutineDetail delivery, hold text and run delivery', () => {
  it('shows hold notice, renders runDelivery lines, and updates delivery chat via setDelivery', async () => {
    const sentRun: RunView = {
      id: 'run-sent',
      routineId: ROUTINE_ID,
      trigger: 'schedule',
      count: 1,
      status: 'succeeded',
      reason: null,
      scheduledFor: Date.now() - 120_000,
      startedAt: Date.now() - 120_000,
      endedAt: Date.now() - 100_000,
      workingMs: 20_000,
      stopReason: 'end_turn',
      error: null,
      sessionId: null,
      session: null,
      output: 'All green',
      usage: null,
      changedFiles: [],
      seen: true,
      delivery: {
        direct: true,
        channelTitle: 'Telegram',
        chatTitle: 'Alice',
        state: 'sent',
        at: Date.now() - 99_000,
      },
    }
    const failedRun: RunView = {
      ...sentRun,
      id: 'run-failed',
      scheduledFor: Date.now() - 240_000,
      startedAt: Date.now() - 240_000,
      endedAt: Date.now() - 220_000,
      output: 'Checked build',
      delivery: {
        direct: false,
        channelTitle: 'Telegram',
        chatTitle: 'Release group',
        state: 'failed',
        error: 'Bot was kicked',
        at: Date.now() - 219_000,
      },
    }

    hostAtMock.mockImplementation((_hostId: string | null, method: string) => {
      if (method === 'routines.deliveryTargets') {
        return Promise.resolve({ targets: [TARGET], blocked: [] })
      }
      return Promise.resolve(undefined)
    })
    hostMock.mockImplementation((method: string, params: Record<string, unknown>) => {
      if (method === 'routines.setDelivery') {
        const current = useRoutinesStore.getState().byId[ROUTINE_ID]!
        return Promise.resolve({
          ...current,
          deliverTo: params.to ? TARGET : undefined,
        } satisfies RoutineView)
      }
      if (method === 'routines.runs') {
        return Promise.resolve({ runs: [sentRun, failedRun], total: 2, older: null })
      }
      return Promise.resolve(undefined)
    })

    act(() => {
      useRoutinesStore.setState((s) => ({
        byId: {
          ...s.byId,
          [ROUTINE_ID]: {
            ...s.byId[ROUTINE_ID]!,
            botId: BOT_ID,
            hold: { level: 'read', outside: true },
          },
        },
        runs: {
          ...s.runs,
          [ROUTINE_ID]: {
            items: [sentRun, failedRun],
            older: null,
            loading: false,
            error: null,
          },
        },
      }))
      openRoutine(ROUTINE_ID)
    })

    render(
      <TooltipProvider>
        <RoutineDetail routineId={ROUTINE_ID} />
      </TooltipProvider>,
    )
    await settle()

    expect(document.body.textContent).toContain(
      'Someone outside Yuyu Code asked for this routine or for a change to it.',
    )

    const deliveries = [...document.querySelectorAll<HTMLElement>('[data-delivery]')]
    expect(deliveries.map((el) => el.dataset.delivery)).toEqual(['sent', 'failed'])
    expect(deliveries[0]!.textContent).toContain('Sent to Telegram · Private chat.')
    expect(deliveries[1]!.textContent).toContain(
      'Not sent to Telegram · Release group. Bot was kicked',
    )

    const deliveryLine = [...document.querySelectorAll<HTMLElement>('.k-set__line')].find(
      (item) => item.querySelector('span')?.textContent === 'When a run ends, send to',
    )!
    expect(deliveryLine).toBeTruthy()
    fireEvent.click(deliveryLine)
    await settle()
    fireEvent.click(
      screen.getByRole('menuitemradio', { name: /Telegram · Private chat with Alice/ }),
    )
    await settle()

    expect(hostMock).toHaveBeenCalledWith('routines.setDelivery', {
      routineId: ROUTINE_ID,
      to: { botId: BOT_ID, channelKey: 'telegram', chatId: 'chat-1' },
    })
  })

  it('keeps an existing new-routine draft when clicking New and resets example drafts via openFilledRoutine', async () => {
    const plainKey = newRoutineDraftKey({ fixedHost: undefined })
    const exampleKey = newRoutineDraftKey({ fixedHost: undefined, example: 'triage' })
    const baseDraft = {
      hostScope: 'all' as const,
      hostId: null,
      name: 'Kept draft',
      prompt: 'Check status',
      projectPath: null,
      projectChosen: false,
      agentId: null,
      userPickedAgent: false,
      values: {},
      timeLimit: 15 as const,
      kept: 25 as const,
      scope: { level: 'read' as const, web: false },
      readRoots: [],
      permissionMode: null,
      allowSubsessions: false,
      botId: null,
      schedule: { kind: 'weekly' as const, days: [1, 2, 3, 4, 5], time: '09:00' },
    }
    setNewRoutineDraft({ ...baseDraft, key: plainKey })
    setNewRoutineDraft({ ...baseDraft, key: exampleKey, name: 'Stale example draft' })

    act(() => {
      useRoutinesStore.setState({ byId: {}, order: [], loaded: true })
      openRoutines({ toList: true })
    })

    render(
      <TooltipProvider>
        <RoutineRowsPage />
      </TooltipProvider>,
    )
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'New routine' }))
    expect(getNewRoutineDraft(plainKey, undefined)?.name).toBe('Kept draft')
    expect(useViewStore.getState().main).toMatchObject({ kind: 'routine', routineId: null })

    fireEvent.click(document.querySelector('[data-example] [data-routine-row]')!)
    expect(getNewRoutineDraft(exampleKey, undefined)).toBeNull()
    expect(useViewStore.getState().main).toMatchObject({
      kind: 'routine',
      routineId: null,
      example: 'triage',
    })
  })
})
