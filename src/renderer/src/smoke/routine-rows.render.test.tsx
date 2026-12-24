// The Routines pages behind the list that app.render.test.tsx opens: each routine and the empty list.

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Root } from '@renderer/app/root'
import { applyLanguage } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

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
