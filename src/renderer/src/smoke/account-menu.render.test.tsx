import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SIGNED_OUT, type AccountStatus } from '@shared/account'
import { AccountMenu } from '@renderer/features/account/account-menu'
import { identityOf } from '@renderer/features/account/model'
import { applyLanguage } from '@renderer/lib/i18n'
import { useAccountStore } from '@renderer/stores/account'
import { useSettingsStore } from '@renderer/stores/settings'
import { useViewStore } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(cleanup)

const SIGNED_IN: Extract<AccountStatus, { state: 'signed-in' }> = {
  state: 'signed-in',
  account: { id: 'demo', email: 'mika@example.com', name: 'Mika Laine', avatar: null },
  subscription: 'none',
  plan: { id: 'free', name: 'Free', maxDevices: 5, storageBytes: 1024 ** 3 },
  usage: { devices: 3, storageBytes: 312 * 1024 ** 2 },
  points: 36,
  manageUrl: 'https://account.example',
  pointsUrl: 'https://account.example/points',
  plainText: false,
}

// Each state with how many rows the arrow keys walk.
const STATES: [string, AccountStatus, boolean, number][] = [
  ['signed in', SIGNED_IN, true, 8],
  ['signed in, zero points', { ...SIGNED_IN, points: 0 }, true, 8],
  ['signed in, no points', { ...SIGNED_IN, points: null }, true, 7],
  ['signed in, not read yet', { ...SIGNED_IN, plan: null, usage: null, points: null }, true, 8],
  ['signed out', SIGNED_OUT, true, 5],
  ['signing in', { state: 'signing-in' }, true, 5],
  ['Local mode', SIGNED_IN, false, 4],
]

async function open(status: AccountStatus, cloud: boolean) {
  seedStores()
  useAccountStore.setState({ status })
  useSettingsStore.setState((s) => ({
    settings: { ...s.settings, cloud: { ...s.settings.cloud, enabled: cloud } },
  }))
  const guard = mountGuard()
  const close = vi.fn()
  render(<AccountMenu identity={identityOf(status)} close={close} />, guard.rootOptions)
  await settle()
  return { guard, close }
}

describe.each(['en', 'zh-CN'] as const)('Account menu (%s)', (locale) => {
  it.each(STATES)('mounts and walks its rows: %s', async (name, status, cloud, count) => {
    applyLanguage(locale)
    const { guard } = await open(status, cloud)
    try {
      guard.expectNoCrash(`Account menu › ${name}`)
      const rows = screen.getAllByRole('menuitem')
      expect(rows).toHaveLength(count)
      act(() => rows[0]!.focus())
      for (const row of [...rows.slice(1), rows[0]!]) {
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(row)
      }
      fireEvent.keyDown(document.activeElement!, { key: 'End' })
      expect(document.activeElement).toBe(rows.at(-1))
      fireEvent.keyDown(document.activeElement!, { key: 'Home' })
      expect(document.activeElement).toBe(rows[0])
    } finally {
      guard.restore()
    }
  })
})

describe('Account menu rows', () => {
  it('say their value and open Settings › Account at the matching row', async () => {
    applyLanguage('en')
    const { guard, close } = await open(SIGNED_IN, true)
    try {
      for (const [label, row] of [
        ['Devices, 3 of 5', 'devices'],
        ['Cloud storage, 312 MB of 1 GB', 'storage'],
        ['Points, 36', 'points'],
      ] as const) {
        close.mockClear()
        fireEvent.click(screen.getByRole('menuitem', { name: label }))
        expect(close).toHaveBeenCalledOnce()
        expect(useViewStore.getState().settings).toMatchObject({
          open: true,
          section: 'account',
          row,
        })
      }
      guard.expectNoCrash('Account menu › rows')
    } finally {
      guard.restore()
    }
  })

  it.each([
    ['en', 'Points, 36', 'Points, 0', 'Points'],
    ['zh-CN', '积分，36 分', '积分，0 分', '积分'],
  ] as const)(
    'shows points for positive and zero balances, a dash while unread, and hides the row when omitted or signed out (%s)',
    async (locale, positiveName, zeroName, label) => {
      applyLanguage(locale)

      const positive = await open(SIGNED_IN, true)
      try {
        expect(screen.getByRole('menuitem', { name: positiveName })).toBeTruthy()
        positive.guard.expectNoCrash(`Account menu › points 36 (${locale})`)
      } finally {
        positive.guard.restore()
        cleanup()
      }

      const zero = await open({ ...SIGNED_IN, points: 0 }, true)
      try {
        const item = screen.getByRole('menuitem', { name: zeroName })
        expect(item.querySelector('[data-unread]')).toBeNull()
        zero.guard.expectNoCrash(`Account menu › points 0 (${locale})`)
      } finally {
        zero.guard.restore()
        cleanup()
      }

      const unread = await open({ ...SIGNED_IN, plan: null, usage: null, points: null }, true)
      try {
        const item = screen.getByRole('menuitem', { name: new RegExp(`^${label}`) })
        expect(item.querySelector('[data-unread]')?.textContent).toBe('—')
        unread.guard.expectNoCrash(`Account menu › points unread (${locale})`)
      } finally {
        unread.guard.restore()
        cleanup()
      }

      const omitted = await open({ ...SIGNED_IN, points: null }, true)
      try {
        expect(screen.queryByRole('menuitem', { name: new RegExp(`^${label}`) })).toBeNull()
        omitted.guard.expectNoCrash(`Account menu › points omitted (${locale})`)
      } finally {
        omitted.guard.restore()
        cleanup()
      }

      const signedOut = await open(SIGNED_OUT, true)
      try {
        expect(screen.queryByRole('menuitem', { name: new RegExp(`^${label}`) })).toBeNull()
        signedOut.guard.expectNoCrash(`Account menu › signed out (${locale})`)
      } finally {
        signedOut.guard.restore()
      }
    },
  )
})
