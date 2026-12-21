import type { Namespace } from 'i18next'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import type { ThreadEntry } from '@shared/thread'
import { AlertTitle } from '@renderer/components/ui/alert'
import { applyLanguage, currentLocale, i18n } from '@renderer/lib/i18n'
import { NoticeEntry } from './basic'
import { FailedTurnActions } from './failed-turn'

type NoticeData = Extract<ThreadEntry, { kind: 'notice' }>

let currentNotice: NoticeData | undefined

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  function bind<T>(init: StateCreator<T>) {
    const store = createStore(init)
    return Object.assign(<U>(select: (state: T) => U) => select(store.getState()), store)
  }
  return { create: <T>(init?: StateCreator<T>) => (init ? bind(init) : bind) }
})
vi.mock('zustand/react/shallow', () => ({ useShallow: <T>(selector: T) => selector }))
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  const { default: i18next } = await import('i18next')
  return {
    ...actual,
    useTranslation: (ns?: Namespace) => ({
      t: i18next.getFixedT(null, ns ?? null),
      i18n: i18next,
      ready: true,
    }),
  }
})
vi.mock('@renderer/lib/platform', () => ({
  isWeb: false,
  isMac: true,
  isWindows: false,
  isHosted: false,
  isRelayPage: false,
  platform: 'darwin',
  windowFrame: 'mac',
  hasBand: false,
  modLabel: '⌘',
  hostPlatform: () => 'darwin',
  formatShortcut: (shortcut: string) => shortcut,
}))
vi.mock('../markdown', () => ({ Markdown: () => null }))
vi.mock('../turn-dots', () => ({ TurnDots: () => null }))
vi.mock('../use-thread', () => ({
  useEntry: () => currentNotice,
  useEntryAnimation: () => '',
}))

function findElement(
  node: ReactNode,
  match: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match)
      if (found) return found
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null
  if (match(node)) return node
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const found = findElement(child, match)
    if (found) return found
  }
  return null
}

function renderNotice(entry: NoticeData): ReactNode {
  currentNotice = entry
  const fn = (
    NoticeEntry as unknown as { type: (props: { sessionId: string; entryId: string }) => ReactNode }
  ).type
  return fn({ sessionId: 's1', entryId: entry.id })
}

describe('NoticeEntry report-problem error localization', () => {
  const initialLocale = currentLocale()
  const english = i18n.t('yuyu:turnFailure.generic', { lng: 'en' })
  const chinese = i18n.t('yuyu:turnFailure.generic', { lng: 'zh-CN' })

  afterEach(() => {
    currentNotice = undefined
    applyLanguage(initialLocale)
  })

  it('passes the localized default heading to FailedTurnActions while keeping raw description', () => {
    const storedChinese: NoticeData = {
      kind: 'notice',
      id: 'e:fail-zh',
      severity: 'error',
      cause: 'turn_failed',
      title: chinese,
      description: 'Upstream HTTP 502',
      after: null,
    }
    applyLanguage('en')
    const enTree = renderNotice(storedChinese)
    const enTitleEl = findElement(enTree, (el) => el.type === AlertTitle)
    const enActionsEl = findElement(enTree, (el) => el.type === FailedTurnActions)
    expect(enTitleEl?.props.children).toBe(english)
    expect(enActionsEl?.props.error).toBe(`${english}\nUpstream HTTP 502`)

    const storedEnglish: NoticeData = {
      kind: 'notice',
      id: 'e:fail-en',
      severity: 'error',
      cause: 'turn_failed',
      title: english,
      description: 'Connection reset',
      after: 'e:1',
    }
    applyLanguage('zh-CN')
    const zhTree = renderNotice(storedEnglish)
    const zhTitleEl = findElement(zhTree, (el) => el.type === AlertTitle)
    const zhActionsEl = findElement(zhTree, (el) => el.type === FailedTurnActions)
    expect(zhTitleEl?.props.children).toBe(chinese)
    expect(zhActionsEl?.props.error).toBe(`${chinese}\nConnection reset`)
  })

  it('passes only the localized heading when description is absent and preserves provider titles', () => {
    applyLanguage('en')
    const noDescriptionTree = renderNotice({
      kind: 'notice',
      id: 'e:no-desc',
      severity: 'error',
      cause: 'turn_failed',
      title: chinese,
      after: null,
    })
    expect(findElement(noDescriptionTree, (el) => el.type === FailedTurnActions)?.props.error).toBe(
      english,
    )

    applyLanguage('zh-CN')
    const providerTree = renderNotice({
      kind: 'notice',
      id: 'e:provider',
      severity: 'error',
      cause: 'turn_failed',
      title: 'Example API is out of balance',
      description: 'Top up, then choose Retry.',
      after: null,
    })
    expect(findElement(providerTree, (el) => el.type === FailedTurnActions)?.props.error).toBe(
      'Example API is out of balance\nTop up, then choose Retry.',
    )
  })
})
