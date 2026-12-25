import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { RemoteStatus } from '@shared/remote/status'
import { RemoteStatusRow } from '@renderer/features/settings/remote-section'
import { applyLanguage } from '@renderer/lib/i18n'
import { mountGuard, seedStores, settle } from './fixtures'

const ONLINE_STATUS: RemoteStatus = {
  state: 'on',
  hostName: 'walk-host',
  systemName: 'walk-host',
  devices: [],
  online: [],
  plainTextKey: false,
  direct: { state: 'off' },
}

afterEach(async () => {
  cleanup()
  await applyLanguage('en')
})

describe('RemoteStatusRow status tag', () => {
  it('renders the online status as a tinted text tag without a leading dot', async () => {
    seedStores()
    await applyLanguage('zh-CN')
    const guard = mountGuard()
    try {
      const { container } = render(<RemoteStatusRow status={ONLINE_STATUS} />, guard.rootOptions)
      await settle()
      const tag = container.querySelector('.k-status-tag[data-tone="ok"]')
      expect(tag).toBeTruthy()
      expect(container.querySelectorAll('.k-dot')).toHaveLength(0)
      expect(screen.getByText('已打开')).toBeTruthy()
      guard.expectNoCrash('remote-status-tag')
    } finally {
      guard.restore()
    }
  })
})
