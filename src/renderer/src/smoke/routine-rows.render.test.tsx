// The Routines pages that ROUTINE_ROWS keeps off, which app.render.test.tsx mounts only once it is on.

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as features from '@shared/yuyu/features'
import { Root } from '@renderer/app/root'
import { applyLanguage } from '@renderer/lib/i18n'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useSettingsStore } from '@renderer/stores/settings'
import { openRoutine, openRoutines } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

beforeEach(() => {
  vi.spyOn(features, 'ROUTINE_ROWS', 'get').mockReturnValue(true)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe.each(['en', 'zh-CN'] as const)('Routines as rows mount (%s)', (locale) => {
  it('opens the list, each routine and the empty list without a crash', async () => {
    applyLanguage(locale)
    seedStores()
    useSettingsStore.setState((s) => ({
      settings: { ...s.settings, onboarding: { ...s.settings.onboarding, done: true } },
    }))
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
