import { expect, it } from 'vitest'
import type { SessionBrowserTab } from '@shared/browser'
import { TabStrip } from './tabs'
import { BrowserTabsReporter } from './tabs-reporter'

it('follows only current selections from the host that owns the reported tabs', () => {
  const strip = new TabStrip()
  strip.add('a', { select: true, agent: true })
  strip.add('b', { select: false, agent: false })
  strip.add('c', { select: false, agent: false })
  let reported: SessionBrowserTab[] = []
  const reporter = new BrowserTabsReporter({
    hostOf: () => 'owner',
    reportLocal: () => {},
    syncLocal: () => {},
    reportRemote: (_hostId, _sessionId, tabs) => {
      reported = tabs
      return true
    },
    selectTab: (sessionId, tabId) => {
      expect(sessionId).toBe('s')
      if (strip.select(tabId)) update()
    },
    debounceMs: 0,
  })
  function update(): void {
    reporter.update(
      's',
      strip.tabs.map(({ id, by }) => ({
        id,
        by,
        url: null,
        title: null,
        active: strip.selected === id,
        allowed: strip.isAllowed(id),
      })),
    )
  }
  update()
  const first = { sessionId: 's', tabId: 'a', revision: reported[0]!.selectionRevision, order: 1 }
  const next = { ...first, tabId: 'b', order: 2 }
  reporter.selectTab('other', next)
  reporter.selectTab(null, next)
  reporter.selectTab('owner', { ...next, sessionId: 'other' })
  expect(strip.selected).toBe('a')
  reporter.selectTab('owner', next)
  expect(strip.selected).toBe('b')
  const picked = reported.find((tab) => tab.active)!.selectionRevision!
  expect(picked).toBeGreaterThan(first.revision!)
  expect(strip.agent).toBe('a')
  expect(strip.usable('b')).toBe(false)
  reporter.selectTab('owner', first)
  expect(strip.selected).toBe('b')
  strip.remove('a')
  update()
  expect(reported.find((tab) => tab.active)?.selectionRevision).toBeGreaterThan(picked)
  reporter.selectTab('owner', { ...first, order: 3 })
  expect(strip.selected).toBe('b')
  expect(strip.size).toBe(2)
  strip.select('c')
  update()
  reporter.selectTab('owner', { ...next, order: 4 })
  expect(strip.selected).toBe('c')
  expect(reported.find((tab) => tab.active)?.id).toBe('c')
  const beforeDisconnect = { ...next, revision: reported[1]!.selectionRevision, order: 5 }
  reporter.hostClosed('owner')
  reporter.hostOpened('owner')
  reporter.selectTab('owner', beforeDisconnect)
  expect(strip.selected).toBe('c')
  reporter.selectTab('owner', { ...next, revision: reported[1]!.selectionRevision, order: 1 })
  expect(strip.selected).toBe('b')
})

it('orders local tab picks from one snapshot and forgets them when the window closes', () => {
  const picks: string[] = []
  const reporter = new BrowserTabsReporter({
    hostOf: () => null,
    reportLocal: () => {},
    syncLocal: () => {},
    reportRemote: () => false,
    selectTab: (_, tabId) => {
      picks.push(tabId)
      update(tabId)
    },
  })
  function update(selected: string): void {
    reporter.update(
      's',
      ['a', 'b', 'c'].map((id) => ({
        id,
        by: 'user',
        url: null,
        title: null,
        active: selected === id,
        allowed: false,
      })),
    )
  }
  update('a')
  const { browserTabs, selectBrowserTab } = reporter.localHostHandlers()
  const revision = browserTabs().s![0]!.selectionRevision
  const first = { sessionId: 's', tabId: 'b', revision, order: 1 }
  selectBrowserTab(first)
  selectBrowserTab({ ...first, tabId: 'c', order: 2 })
  selectBrowserTab(first)
  expect(picks).toEqual(['b', 'c'])

  const restarted = browserTabs().s![2]!.selectionRevision
  selectBrowserTab({ ...first, order: 3 })
  expect(picks).toEqual(['b', 'c'])
  selectBrowserTab({ ...first, revision: restarted })
  reporter.windowDetached()
  selectBrowserTab({ ...first, revision: restarted, order: 2 })
  expect(picks).toEqual(['b', 'c', 'b'])
})
