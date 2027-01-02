import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SIGNED_OUT } from '@shared/account'
import { ONBOARDING_STEPS } from '@shared/settings'
import Onboarding from '@renderer/features/onboarding/onboarding'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useAgentsStore } from '@renderer/stores/agents'
import { useSettingsStore } from '@renderer/stores/settings'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => cleanup())

describe.each(['en', 'zh-CN'] as const)('Onboarding mounts every step (%s)', (locale) => {
  it.each(ONBOARDING_STEPS)('mounts the %s step without a crash', async (step) => {
    applyLanguage(locale)
    seedStores()
    // An onboarding resumed at a step, with the choice that leads there.
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        onboarding: { ...s.settings.onboarding, done: false, step },
        cloud: { ...s.settings.cloud, enabled: step === 'sign-in' },
      },
    }))

    const guard = mountGuard()
    try {
      render(<Onboarding />, guard.rootOptions)
      await settle()
      guard.expectNoCrash(`Onboarding › ${step}`)
    } finally {
      guard.restore()
    }
  })
})

describe('Onboarding artwork', () => {
  it.each([
    ['welcome', 'start', ['arrive']],
    ['choose', 'choices', ['scene-account', 'scene-self-hosted']],
    ['sign-in', 'browser', ['calm']],
    ['sign-in', 'connected', ['calm']],
    ['agents', 'found', ['calm']],
    ['agents', 'empty', ['fleet']],
  ] as const)('loads only the day and night scenes for %s (%s)', async (step, state, scenes) => {
    seedStores()
    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        onboarding: { ...s.settings.onboarding, done: false, step },
        cloud: { ...s.settings.cloud, enabled: true },
      },
    }))
    if (state === 'empty') useAgentsStore.setState({ byId: {}, order: [] })
    useAccountStore.setState({
      status:
        state === 'connected'
          ? {
              state: 'signed-in',
              account: { id: 'one', email: 'one@example.com', name: 'One', avatar: null },
              subscription: 'none',
              plan: null,
              usage: null,
              points: null,
              manageUrl: 'https://example.com/',
              pointsUrl: 'https://example.com/points',
              plainText: false,
            }
          : SIGNED_OUT,
    })
    const { container } = render(<Onboarding />)
    await settle()
    const pictures = Array.from(
      container.querySelectorAll<HTMLImageElement>('img[src*="/onboarding/"]'),
      (image) => image.src.split('/').pop(),
    )
    expect(pictures).toEqual(
      scenes.flatMap((scene) => [`${scene}-day.webp`, `${scene}-night.webp`]),
    )
  })
})
