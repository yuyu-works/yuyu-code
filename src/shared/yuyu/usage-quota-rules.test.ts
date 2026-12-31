import { describe, expect, it } from 'vitest'
import type { PlanLimit } from '../agent-host'
import { limitLevel } from '../plan-limits'
import {
  analyzeQuotaWindow,
  QUOTA_SORT_MODES,
  sortQuotaCards,
  type SortableQuotaCard,
} from '../plan-quota'
import cases from './quota-rules-cases.json'

function measure(limit: PlanLimit, cover: { credits?: boolean; pack?: boolean } = {}) {
  const stale = limit.resetsAt !== null && limit.resetsAt <= cases.now
  const percent = stale ? 0 : Math.round(limit.usedPercent ?? 0)
  const analysis = analyzeQuotaWindow(
    {
      limit,
      percent,
      level: stale ? 'ok' : limitLevel(limit),
      reached: !stale && (limit.state === 'reached' || percent >= 100),
      coveredByCredits: cover.credits,
      coveredByResourcePack: cover.pack,
    },
    cases.now,
  )
  return { analysis, percent, resetsAt: limit.resetsAt }
}

describe('shared quota window rules', () => {
  for (const sample of cases.windows) {
    it(sample.name, () => {
      const { analysis, percent } = measure(sample.limit as PlanLimit, {
        credits: 'credits' in sample && sample.credits,
        pack: 'pack' in sample && sample.pack,
      })
      const { status, passed } = analysis
      expect({
        percent,
        reached: analysis.reached,
        covered: analysis.covered,
        tone: analysis.tone,
        status: status.kind,
        at: 'outAt' in status ? status.outAt : 'resetsAt' in status ? status.resetsAt : null,
        passed: passed === null ? null : Number(passed.toFixed(4)),
        timeMark: analysis.showTimeGone,
      }).toEqual(sample.want)
    })
  }
})

describe('shared quota account order', () => {
  for (const { name, accounts, saved, want } of cases.sorts) {
    it(name, () => {
      const cards: SortableQuotaCard[] = accounts.map((account) => {
        const windows = account.windows.map(({ limit, main }) => ({
          ...measure(limit as PlanLimit),
          main,
        }))
        return {
          ...account,
          attention: (account.attention ?? undefined) as SortableQuotaCard['attention'],
          expiresOn: account.expiresOn ?? undefined,
          state: account.state as SortableQuotaCard['state'],
          windows,
          main: windows.filter((window) => window.main),
        }
      })
      for (const mode of QUOTA_SORT_MODES) {
        const ordered = sortQuotaCards(cards, mode, cases.now, saved)
        expect(
          ordered.map((card) => card.key),
          mode,
        ).toEqual(want[mode])
      }
    })
  }
})
