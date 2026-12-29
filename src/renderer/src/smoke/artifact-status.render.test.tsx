import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import ArtifactViewer from '@renderer/features/artifacts/artifact-viewer'
import { ViewerBar, type BarProps } from '@renderer/features/artifacts/viewer-bar'
import { NO_SHELL, ShellContext } from '@renderer/features/artifacts/viewer-shell-context'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores } from './fixtures'

const id = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D6'
const bar: BarProps = {
  where: 'panel',
  kind: 'document',
  title: 'Report',
  switcher: null,
  onBack: null,
  place: null,
  version: { number: 3, at: null, of: null, unseen: null },
  historyOpen: false,
  onVersion() {},
  mode: 'edit',
  onMode() {},
  comments: { count: 0, waiting: false },
  onComments: null,
  commentsOpen: false,
  modesOff: null,
  editOff: null,
  problems: 0,
  presence: null,
  onChat: null,
  onPresent: null,
  onOpenMain: null,
  share: null,
  exporting: null,
  menu: null,
  slot: { hostId: null, facts: null, subject: () => ({ kind: 'artifact', id }) },
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each(['wide', 'narrow'] as const)(
  'marks saving only when the %s bar omits its words',
  (tier) => {
    const width = tier === 'wide' ? 1200 : 520
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
    const barSave = { save: { state: 'pending' as const }, onRetry() {} }
    const { container } = render(
      <TooltipProvider>
        <ShellContext.Provider value={{ ...NO_SHELL, tier, width, barSave }}>
          <ViewerBar {...bar} />
        </ShellContext.Provider>
      </TooltipProvider>,
    )
    const chip = container.querySelector('.avs-ver[data-save="pending"]')
    expect(chip?.getAttribute('aria-label')).toContain('Saving')
    expect(chip?.textContent).toContain(tier === 'wide' ? 'Saving' : 'v3')
    expect(Boolean(chip?.querySelector('.avs-ver__dot'))).toBe(tier === 'narrow')
  },
)

it('keeps the offline and reconnecting words together without a leading pulse', () => {
  const { container } = render(
    <TooltipProvider>
      <ArtifactViewer
        where="panel"
        panel="running"
        id={id}
        projectPath={null}
        maximized={false}
        proxy={{ viaHostId: 'build', hostId: 'studio' }}
      />
    </TooltipProvider>,
  )
  const notice = container.querySelector('.avs-pill__in')
  expect(notice?.textContent).toContain('Build box is offline')
  expect(notice?.textContent).toContain('Reconnecting')
  expect(notice?.querySelector('.k-vs-pulse')).toBeNull()
})
