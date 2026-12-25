import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelProvider } from '@shared/providers'
import { providerTrouble } from '@renderer/features/agents/provider-menu-rows'
import { ProviderProblemLabel } from '@renderer/features/settings/providers/provider-problem'
import {
  providerFixLabelKey,
  providerProblemLabelKey,
  providerProblemOf,
} from '@renderer/features/settings/providers/provider-problem-kind'
import { applyLanguage, i18n } from '@renderer/lib/i18n'

function makeProvider(over: Partial<ModelProvider> = {}): ModelProvider {
  return {
    id: 'p1',
    name: 'Relay',
    icon: '',
    kind: 'custom',
    presetId: null,
    followPresetUpdates: false,
    isLocal: false,
    authKind: 'x-api-key',
    endpoints: {},
    headers: {},
    currency: null,
    balanceSpec: null,
    balance: null,
    budget: null,
    models: [{ id: 'gpt-5', contextWindow: 128_000, price: null, enabled: true, source: 'synced' }],
    key: { set: true, last4: '1234' },
    status: { state: 'connected', checkedAt: 1, latencyMs: 50, error: null },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }
}

afterEach(() => {
  cleanup()
})

describe('providerProblemOf held key and held headers', () => {
  it('detects held keys and ignores held flag for no-auth local providers', () => {
    expect(
      providerProblemOf(makeProvider({ key: { set: false, last4: null, held: true } })),
    ).toEqual({ kind: 'keyHeld', fix: 'setKey' })

    expect(
      providerProblemOf(
        makeProvider({
          isLocal: true,
          authKind: 'x-api-key',
          key: { set: false, last4: null, held: true },
        }),
      ),
    ).toEqual({ kind: 'keyHeld', fix: 'setKey' })

    expect(
      providerProblemOf(
        makeProvider({
          isLocal: true,
          authKind: 'none',
          key: { set: false, last4: null, held: true },
        }),
      ),
    ).toBeNull()
  })

  it('detects withheld headers and prioritizes held key over held headers and unconfirmed key', () => {
    expect(
      providerProblemOf(makeProvider({ key: { set: true, last4: '1234', headersHeld: true } })),
    ).toEqual({ kind: 'headersHeld', fix: 'editEndpoints' })

    expect(
      providerProblemOf(
        makeProvider({
          key: {
            set: false,
            last4: null,
            held: true,
            headersHeld: true,
            unconfirmed: true,
          },
        }),
      ),
    ).toEqual({ kind: 'keyHeld', fix: 'setKey' })

    expect(
      providerProblemOf(
        makeProvider({
          key: { set: true, last4: '1234', headersHeld: true, unconfirmed: true },
        }),
      ),
    ).toEqual({ kind: 'headersHeld', fix: 'editEndpoints' })
  })

  it('maps held key and held headers to existing labels, blocking menu trouble, and warning pills', () => {
    applyLanguage('en')
    const t = i18n.getFixedT('en', 'settings')

    const keyHeld = makeProvider({ key: { set: false, last4: null, held: true } })
    expect(providerTrouble(t, keyHeld)).toEqual({
      label: t(providerProblemLabelKey('keyHeld')),
      fixLabel: t(providerFixLabelKey('setKey')),
      retry: false,
      blocks: true,
    })

    const headersHeld = makeProvider({
      key: { set: true, last4: '1234', headersHeld: true },
    })
    expect(providerTrouble(t, headersHeld)).toEqual({
      label: t(providerProblemLabelKey('headersHeld')),
      fixLabel: t(providerFixLabelKey('editEndpoints')),
      retry: false,
      blocks: true,
    })

    const keyRender = render(<ProviderProblemLabel problem={{ kind: 'keyHeld', fix: 'setKey' }} />)
    expect(keyRender.container.querySelector('.kmp-st')?.getAttribute('data-tone')).toBe('warn')
    expect(keyRender.container.textContent).toBe('Key needed')
    cleanup()

    const hdrRender = render(
      <ProviderProblemLabel problem={{ kind: 'headersHeld', fix: 'editEndpoints' }} />,
    )
    expect(hdrRender.container.querySelector('.kmp-st')?.getAttribute('data-tone')).toBe('warn')
    expect(hdrRender.container.textContent).toBe('Saved headers withheld')
  })
})
