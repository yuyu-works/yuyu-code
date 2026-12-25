import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { SharePanel } from '@renderer/features/artifacts/share-panel'
import type { Share } from '@renderer/features/artifacts/use-share'
import { applyLanguage } from '@renderer/lib/i18n'
import { seedStores, settle } from './fixtures'

function makeShare(over: Partial<Share> = {}): Share {
  return {
    loaded: true,
    page: {
      id: 'art-1',
      artifactId: 'art-1',
      title: 'Report',
      version: 1,
      target: 'kettu',
      url: 'https://share.example/art-1',
      access: 'private',
      code: null,
      publishedAt: Date.now() - 60_000,
      accountEmail: 'other@example.com',
    } as unknown as NonNullable<Share['page']>,
    pending: null,
    canManage: false,
    hosted: false,
    serviceClosed: true,
    target: 'kettu',
    targets: false,
    chooseTarget: vi.fn(),
    cloudflare: null,
    cloudOff: false,
    signedIn: true,
    access: 'private',
    unsure: false,
    unreached: false,
    setAccess: vi.fn(),
    code: null,
    typed: '',
    type: vi.fn(),
    resetCode: vi.fn(),
    codeInvalid: false,
    codeDirty: false,
    saveCode: vi.fn(),
    newCode: vi.fn(),
    full: null,
    skipped: null,
    follows: false,
    behind: false,
    head: 1,
    showsNote: false,
    doing: null,
    checking: false,
    check: vi.fn(),
    failure: null,
    stopped: null,
    asking: false,
    ask: vi.fn(),
    publish: vi.fn(),
    update: vi.fn(),
    stop: vi.fn(),
    retry: vi.fn(),
    signIn: null,
    signingIn: false,
    openLink: vi.fn(),
    toSettings: vi.fn(),
    closed: vi.fn(),
    workers: 100,
    ...over,
  } as Share
}

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
  await settle()
})

afterEach(() => {
  cleanup()
})

describe('SharePanel when sharing service is closed', () => {
  it('does not claim a published page belongs to another account when serviceClosed is true', async () => {
    const { container } = render(
      <TooltipProvider>
        <SharePanel share={makeShare({ serviceClosed: true })} onSettings={() => {}} />
      </TooltipProvider>,
    )
    await settle()

    expect(container.textContent).not.toContain('other@example.com')
    expect(container.textContent).not.toContain('another')
  })

  it('still reports another account when serviceClosed is false', async () => {
    const { container } = render(
      <TooltipProvider>
        <SharePanel share={makeShare({ serviceClosed: false })} onSettings={() => {}} />
      </TooltipProvider>,
    )
    await settle()

    expect(container.textContent).toContain('other@example.com')
  })
})
