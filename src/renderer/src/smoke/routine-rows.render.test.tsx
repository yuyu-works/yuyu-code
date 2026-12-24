// The Routines pages behind the list that app.render.test.tsx opens: each routine, the empty list,
// and the two settings that hold one permission between them.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RoutineChanges, RoutineView } from '@shared/routines'
import { Root } from '@renderer/app/root'
import { applyLanguage } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

// happy-dom rejects a promise nobody waits for when an animation is cancelled.
MotionGlobalConfig.skipAnimations = true

function seed(locale: 'en' | 'zh-CN'): void {
  applyLanguage(locale)
  seedStores()
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
  }))
}

afterEach(cleanup)

describe.each(['en', 'zh-CN'] as const)('Routines mount (%s)', (locale) => {
  it('opens the list, each routine and the empty list without a crash', async () => {
    seed(locale)
    const guard = mountGuard()
    const shows = async (where: string, selector: string) => {
      await settle()
      guard.expectNoCrash(where)
      expect(document.querySelector(selector), where).not.toBeNull()
    }
    try {
      act(() => openRoutines())
      render(<Root />, guard.rootOptions)
      await shows('Routines', '[data-routine-row]')
      for (const id of useRoutinesStore.getState().order) {
        act(() => openRoutine(id))
        await shows(`Routines › ${id}`, '.k-ro__grid')
      }
      act(() => {
        useRoutinesStore.setState({ byId: {}, order: [] })
        openRoutines({ toList: true })
      })
      await shows('Routines › none', '[data-example]')
    } finally {
      guard.restore()
    }
  })
})

describe.each([
  {
    locale: 'en',
    permissions: 'Permissions',
    mode: 'Session permission mode',
    full: 'Full access',
    read: 'Read only',
    follow: 'Follow the permissions',
    also: 'Choosing another level also sets Session permission mode back to Follow the permissions.',
  },
  {
    locale: 'zh-CN',
    permissions: '权限',
    mode: '会话权限模式',
    full: '完全访问',
    read: '只读',
    follow: '遵循权限范围',
    also: '换成别的档，「会话权限模式」也会一起改回「遵循权限范围」。',
  },
] as const)('Full access of a routine without a Bot ($locale)', (text) => {
  const id = 'r-000000000003'
  let updates: { routineId: string; changes: RoutineChanges }[] = []
  let answer: (routine: RoutineView) => void = () => {}

  beforeEach(() => {
    updates = []
    const api = window.kettu as unknown as Record<string, unknown>
    const request = (method: string, params: (typeof updates)[number]) =>
      new Promise<unknown>((resolve) => {
        if (method !== 'routines.update') return
        updates.push(params)
        answer = resolve
      })
    api.agents = new Proxy({} as Record<PropertyKey, unknown>, {
      get: (_target, key) => (key === 'request' ? request : () => () => {}),
    })
    seed(text.locale)
  })

  const line = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('.k-set__line')].find(
      (item) => item.querySelector('span')?.textContent === title,
    )!
  const shown = () =>
    [text.permissions, text.mode].map((title) => line(title).querySelector('b')?.textContent)

  it('shows in both settings, and leaves both with another level (#897)', async () => {
    const before: RoutineView = {
      ...useRoutinesStore.getState().byId[id]!,
      // Its sessions start with Full access, whatever its scope says.
      scope: { level: 'read', web: false },
      permissionMode: 'full-access',
    }
    act(() => {
      useRoutinesStore.setState((s) => ({ byId: { ...s.byId, [id]: before } }))
      openRoutine(id)
    })
    render(<Root />)
    await settle()
    expect(shown()).toEqual([text.full, text.full])

    fireEvent.click(line(text.permissions))
    await settle()
    expect(screen.getByRole('menu').textContent).toContain(text.also)
    fireEvent.click(screen.getByRole('menuitemradio', { name: new RegExp(`^${text.read}`) }))
    await settle()
    const scope = { level: 'read', web: false } as const
    expect(updates).toEqual([{ routineId: id, changes: { scope, permissionMode: null } }])
    expect(shown()).toEqual([text.full, text.full])

    const after = { ...before, scope, updatedAt: before.updatedAt + 1 }
    delete after.permissionMode
    await act(async () => answer(after))
    expect(shown()).toEqual([text.read, text.follow])
  })
})
