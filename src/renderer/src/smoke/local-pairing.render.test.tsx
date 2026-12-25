import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { applyLanguage } from '@renderer/lib/i18n'
import { AddHostBody } from '@renderer/features/settings/host-add'
import { CodeBody } from '@renderer/features/settings/remote-pairing'
import { Dialog } from '@renderer/components/ui/dialog'
import { SettingsDialogContent } from '@renderer/features/settings/settings-dialog'
import { useSettingsStore } from '@renderer/stores/settings'
import { seedStores } from './fixtures'

afterEach(() => cleanup())

const SHORT_CODE_RE = /8-character|8\s*位|K7M9-P4X2/i

function setCloudEnabled(enabled: boolean): void {
  useSettingsStore.setState((s) => ({
    settings: {
      ...s.settings,
      cloud: { ...s.settings.cloud, enabled },
    },
  }))
}

describe.each(['en', 'zh-CN'] as const)('Local mode pairing dialogs (%s)', (locale) => {
  it('omits 8-character code copy in Add device when cloud is off and keeps it when on', () => {
    applyLanguage(locale)
    seedStores()
    const link = 'https://code.anzhiyu.com/pair#test-local-link'
    const waiting = {
      kind: 'pairing' as const,
      pairing: {
        state: 'waiting' as const,
        link,
        expiresAt: Date.now() + 60_000,
      },
    }

    setCloudEnabled(false)
    const localDevice = render(<CodeBody shown={waiting} link={link} />)
    expect(localDevice.container.textContent).not.toMatch(SHORT_CODE_RE)
    localDevice.unmount()

    setCloudEnabled(true)
    const cloudDevice = render(<CodeBody shown={waiting} link={link} />)
    expect(cloudDevice.container.textContent).toMatch(SHORT_CODE_RE)
    cloudDevice.unmount()
  })

  it('omits 8-character code copy and disables short-code submit in Add computer when cloud is off', () => {
    applyLanguage(locale)
    seedStores()

    setCloudEnabled(false)
    const localComputer = render(
      <Dialog open onOpenChange={() => {}}>
        <SettingsDialogContent>
          <AddHostBody
            step={{ kind: 'form', problem: 'invalid' }}
            draft="K7M9-P4X2"
            onDraft={() => {}}
            onSubmit={() => {}}
            onDone={() => {}}
          />
        </SettingsDialogContent>
      </Dialog>,
    )
    const localInput = document.body.querySelector('input')
    const localButtons = [...document.body.querySelectorAll('button')]
    const localSubmit = localButtons.at(-1)
    expect(localInput).not.toBeNull()
    expect(document.body.textContent).not.toMatch(SHORT_CODE_RE)
    expect(localInput?.getAttribute('aria-label') ?? '').not.toMatch(SHORT_CODE_RE)
    expect(localInput?.getAttribute('placeholder') ?? '').not.toMatch(SHORT_CODE_RE)
    expect(localSubmit?.disabled).toBe(true)
    localComputer.unmount()

    setCloudEnabled(true)
    const cloudComputer = render(
      <Dialog open onOpenChange={() => {}}>
        <SettingsDialogContent>
          <AddHostBody
            step={{ kind: 'form', problem: 'invalid' }}
            draft="K7M9-P4X2"
            onDraft={() => {}}
            onSubmit={() => {}}
            onDone={() => {}}
          />
        </SettingsDialogContent>
      </Dialog>,
    )
    const cloudInput = document.body.querySelector('input')
    const cloudButtons = [...document.body.querySelectorAll('button')]
    const cloudSubmit = cloudButtons.at(-1)
    expect(cloudInput).not.toBeNull()
    expect(document.body.textContent).toMatch(SHORT_CODE_RE)
    expect(cloudInput?.getAttribute('aria-label') ?? '').toMatch(SHORT_CODE_RE)
    expect(cloudInput?.getAttribute('placeholder') ?? '').toMatch(SHORT_CODE_RE)
    expect(cloudSubmit?.disabled).toBe(false)
    cloudComputer.unmount()
  })
})
