import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIGRATION_SOURCE_IDS, type MigrationApplyResult } from '@shared/migration-contract'
import * as features from '@shared/yuyu/features'
import Onboarding from '@renderer/features/onboarding/onboarding'
import { ImportBotDialog } from '@renderer/features/migration/import-bot-dialog'
import { MigrationWizardHost } from '@renderer/features/migration/migration-wizard'
import { SettingsContent } from '@renderer/features/settings/settings-page'
import * as hostApi from '@renderer/lib/host'
import { applyLanguage, i18n } from '@renderer/lib/i18n'
import {
  closeMigrationWizard,
  openMigrationWizard,
  useMigrationStore,
} from '@renderer/stores/migration'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings } from '@renderer/stores/view'
import { mountGuard, seedStores, settle } from './fixtures'

afterEach(() => {
  closeMigrationWizard()
  cleanup()
  vi.restoreAllMocks()
})

describe.each([
  ['en', true],
  ['en', false],
  ['zh-CN', true],
  ['zh-CN', false],
] as const)('External migration UI mounts (%s, can migrate: %s)', (locale, canMigrate) => {
  beforeEach(() => {
    // yuyu: workbench migration is gated off until releases carry our own migrator helper.
    vi.spyOn(features, 'WORKBENCH_MIGRATION', 'get').mockReturnValue(true)
  })

  it('mounts every place that offers a migration, which only a host that can migrate gets', async () => {
    await applyLanguage(locale)
    seedStores()
    useMigrationStore.setState({
      byHost: {
        local: {
          loaded: true,
          loading: false,
          sources: [
            {
              source: 'orca',
              label: 'Orca',
              detected: true,
              inspectedPaths: ['/Users/me/.orca/bots'],
              foundPaths: ['/Users/me/.orca/bots'],
            },
            {
              source: 't3',
              label: 'T3 Code',
              detected: true,
              inspectedPaths: ['/Users/me/.t3/userdata'],
              foundPaths: ['/Users/me/.t3/userdata'],
            },
            {
              source: 'paseo',
              label: 'Paseo',
              detected: false,
              inspectedPaths: ['/Users/me/.paseo/projects'],
              foundPaths: [],
            },
          ],
          cache: {
            cached: true,
            version: '0.1.0',
            sizeBytes: 31_120,
            sha256: 'a'.repeat(64),
            verified: true,
            updatedAt: '2026-12-21T00:00:00.000Z',
          },
          canMigrate,
          error: null,
        },
      },
      onboardingDismissed: false,
      wizard: null,
    })

    const guard = mountGuard()
    try {
      // 1. Settings › Import & Migration
      openSettings('migration')
      const settingsView = render(<SettingsContent />, guard.rootOptions)
      await settle()
      guard.expectNoCrash('Settings › migration')
      const offers = (row: string): number =>
        settingsView.container.querySelectorAll(`[data-setting-row="${row}"] .ui-sg-control button`)
          .length
      for (const source of MIGRATION_SOURCE_IDS) {
        expect(offers(`migration-${source}`)).toBe(canMigrate ? 1 : 0)
      }
      expect(offers('migration-offline')).toBe(1)
      settingsView.unmount()

      // 2. Migration Wizard Dialog (Stage 1 scanning state)
      act(() => openMigrationWizard(null, { kind: 'source', source: 'orca' }))
      const wizardView = render(<MigrationWizardHost />, guard.rootOptions)
      await settle()
      guard.expectNoCrash('MigrationWizardHost')
      wizardView.unmount()
      closeMigrationWizard()

      // 3. First-run Onboarding Welcome screen with detected workbenches banner
      useSettingsStore.setState((s) => ({
        settings: {
          ...s.settings,
          onboarding: { ...s.settings.onboarding, done: false, step: 'welcome' },
        },
      }))
      const onboardingView = render(<Onboarding />, guard.rootOptions)
      await settle()
      guard.expectNoCrash('Onboarding › welcome (migration strip)')
      const start = onboardingView.queryByTestId('onboarding-migration-start')
      expect(start !== null).toBe(canMigrate)
      expect(onboardingView.queryByTestId('onboarding-import-options') !== null).toBe(!canMigrate)
      onboardingView.unmount()

      // 4. Import Bot, which scans Orca by itself where it can
      const botView = render(
        <ImportBotDialog open hostId={null} onClose={() => {}} />,
        guard.rootOptions,
      )
      await settle()
      guard.expectNoCrash('ImportBotDialog (Orca detected)')
      const texts = botView.baseElement.textContent ?? ''
      expect(texts.includes(i18n.t('bots:importDialog.scanningDetected'))).toBe(canMigrate)
      expect(texts.includes(i18n.t('bots:importDialog.orcaUnavailable'))).toBe(!canMigrate)
      botView.unmount()
    } finally {
      guard.restore()
    }
  })
})

it('hides workbench migration entries while WORKBENCH_MIGRATION is off', async () => {
  await applyLanguage('en')
  seedStores()
  useMigrationStore.setState({
    byHost: {
      local: {
        loaded: true,
        loading: false,
        sources: [
          {
            source: 'orca',
            label: 'Orca',
            detected: true,
            inspectedPaths: ['/Users/me/.orca/bots'],
            foundPaths: ['/Users/me/.orca/bots'],
          },
        ],
        cache: null,
        canMigrate: true,
        error: null,
      },
    },
    onboardingDismissed: false,
    wizard: null,
  })
  const guard = mountGuard()
  try {
    openSettings('migration')
    const settingsView = render(<SettingsContent />, guard.rootOptions)
    await settle()
    guard.expectNoCrash('Settings › migration (disabled)')
    for (const source of MIGRATION_SOURCE_IDS) {
      expect(
        settingsView.container.querySelector(`[data-setting-row="migration-${source}"]`),
      ).toBeNull()
    }
    expect(
      settingsView.container.querySelectorAll(
        '[data-setting-row="migration-offline"] .ui-sg-control button',
      ).length,
    ).toBe(1)
    settingsView.unmount()

    useSettingsStore.setState((s) => ({
      settings: {
        ...s.settings,
        onboarding: { ...s.settings.onboarding, done: false, step: 'welcome' },
      },
    }))
    const onboardingView = render(<Onboarding />, guard.rootOptions)
    await settle()
    guard.expectNoCrash('Onboarding › welcome (disabled)')
    expect(onboardingView.queryByTestId('onboarding-migration-start')).toBeNull()
    expect(onboardingView.queryByTestId('onboarding-import-options')).toBeNull()
    onboardingView.unmount()
  } finally {
    guard.restore()
  }
})

it.each([
  ['cannot stop', true],
  ['can stop', false],
])('cancels an offline migration on a computer that %s it', async (_name, older) => {
  await applyLanguage('en')
  seedStores()
  const plan = {
    projects: [{ path: '/work/app', name: 'app' }],
    sessions: [],
    bots: [],
    repoInitScripts: [],
    skipped: [],
    warnings: [],
    sources: [],
  }
  const summary = {
    projectsTotal: 1,
    projectsNew: 1,
    projectsAlreadyAdded: 0,
    projectNames: ['app'],
    sessionsTotal: 0,
    botsTotal: 0,
    botNames: [],
    repoInitScriptsCount: 0,
    repoInitScriptFilenames: [],
    repoInitScriptPreviews: [],
    skippedCount: 0,
    skippedItems: [],
  }
  const applied = Promise.withResolvers<MigrationApplyResult>()
  const cancels = vi.fn()
  vi.spyOn(hostApi, 'hostAt').mockImplementation((async (_host: string, method: string) => {
    if (method === 'migration.inspectOffline')
      return { plan, summary, migrator: null, sourceKind: 'offline', sourceLabel: 'Package' }
    if (method === 'migration.apply') return applied.promise
    if (method === 'migration.cancelApply') {
      cancels()
      if (older)
        throw Object.assign(new Error('Unknown method: migration.cancelApply'), {
          code: 'unknown_method',
        })
      return { cancelled: true }
    }
    throw new Error('Not available')
  }) as never)
  const guard = mountGuard()
  try {
    act(() => openMigrationWizard('b'.repeat(32), { kind: 'offline', targetPath: '/tmp/package' }))
    const wizard = render(<MigrationWizardHost />, guard.rootOptions)
    await settle()
    fireEvent.click(wizard.getByTestId('migration-confirm'))
    await settle()
    fireEvent.click(wizard.getByTestId('migration-cancel-apply'))
    await settle()
    const button = wizard.getByTestId('migration-cancel-apply') as HTMLButtonElement
    const note = i18n.t('settings:migration.wizard.keepsGoing')
    expect(wizard.baseElement.textContent?.includes(note)).toBe(older)
    expect(button.disabled).toBe(!older)
    if (older) {
      fireEvent.click(button)
      await settle()
      expect(useMigrationStore.getState().wizard?.open ?? false).toBe(false)
    }
    expect(cancels).toHaveBeenCalledTimes(1)
    guard.expectNoCrash('MigrationWizardHost (cancel)')
    wizard.unmount()
  } finally {
    guard.restore()
  }
})
