// What a routine's own page says: how its last runs went, in a sentence under its name, its results
// by day, and what its settings come to.

import { harnessOf } from '@shared/agents'
import { markdownFirstLine } from '@shared/markdown-line'
import { isActiveRun, isEndedRun, type RoutineView, type RunDigest } from '@shared/routines'
import type { AgentId } from '@shared/thread'
import { i18n } from '@renderer/lib/i18n'
import {
  dayWord,
  runAt,
  spanWords,
  stripRuns,
  stripVerdict,
  type RunEntry,
  type StripVerdict,
} from './model'
import { roughDuration, sentence } from './rows-model'

/** What became of the one run there is to tell of. */
function onceWords({ succeeded, failed, skipped }: StripVerdict, tookMs: number): string {
  if (succeeded > 0) {
    return i18n.t('routines:detail.tally.once.worked', { duration: roughDuration(tookMs) })
  }
  if (failed > 0) return i18n.t('routines:detail.tally.once.failed')
  return i18n.t(
    skipped > 0 ? 'routines:detail.tally.once.skipped' : 'routines:detail.tally.once.cut',
  )
}

/** "The last 24 runs (past 12 hours) all worked, 8 min on average.", with a streak of failures first. */
export function tallySentences(routine: RoutineView, now: number): string[] {
  const runs = stripRuns(routine).filter((run) => !isActiveRun(run.status))
  const worked = runs.filter((run) => run.status !== 'skipped')
  const verdict = stripVerdict(runs)
  const { total, succeeded, failed, skipped, streak } = verdict
  if (total === 0) return []
  if (total === 1) return [sentence([onceWords(verdict, runs[0]!.workingMs)])]

  // How far back the last runs of a routine that is off go says nothing of how often it runs.
  const last = routine.enabled
    ? i18n.t('routines:detail.tally.lastIn', { count: total, span: spanWords(runs, now) })
    : i18n.t('routines:detail.tally.last', { count: total })
  const cut = total - succeeded - failed - skipped
  const parts = [
    succeeded > 0 ? i18n.t('routines:detail.tally.worked', { count: succeeded }) : null,
    failed > 0 ? i18n.t('routines:detail.tally.failed', { count: failed }) : null,
    cut > 0 ? i18n.t('routines:detail.tally.cut', { count: cut }) : null,
    skipped > 0 ? i18n.t('routines:detail.tally.skipped', { count: skipped }) : null,
  ].filter((part) => part !== null)
  const went =
    succeeded === total
      ? i18n.t('routines:detail.tally.all', { last })
      : failed === total
        ? i18n.t('routines:detail.tally.none', { last })
        : i18n.t('routines:detail.tally.of', {
            last,
            parts: parts.reduce((a, b) => i18n.t('routines:plain.list', { a, b })),
          })
  const average =
    worked.length === 0
      ? null
      : i18n.t('routines:detail.tally.average', {
          duration: roughDuration(
            worked.reduce((sum, run) => sum + run.workingMs, 0) / worked.length,
          ),
        })
  return [
    ...(streak !== null && failed < total
      ? [sentence([i18n.t('routines:detail.tally.streak', { count: streak.count })])]
      : []),
    sentence([went, average]),
  ]
}

/** A run nobody has looked at since it ended; a skipped one leaves nothing to look at. */
export function isUnseenRun(run: RunDigest): boolean {
  return !run.seen && isEndedRun(run.status)
}

export interface ResultDay {
  day: string
  entries: RunEntry[]
}

/** Up to this many results a day on average, a day is said in each row and takes no heading. */
const ROWS_A_DAY = 1.5

/** The results by day, newest first; `flat` where that would be little more than one to a day. */
export function resultDays(
  entries: readonly RunEntry[],
  now: number,
): { days: ResultDay[]; flat: boolean } {
  const days: ResultDay[] = []
  for (const entry of entries) {
    const at = runAt(entry.run)
    const last = days.at(-1)
    const day = at === null && last ? last.day : dayWord(at ?? now, now)
    if (last?.day === day) last.entries.push(entry)
    else days.push({ day, entries: [entry] })
  }
  return { days, flat: entries.length < days.length * ROWS_A_DAY }
}

const PREVIEW_LINES = 8

/** A prompt's first lines as plain text, for the card that shows the start of it. */
export function promptPreview(prompt: string): string {
  const lines: string[] = []
  for (const line of prompt.split(/\r\n|\r|\n/)) {
    const text = markdownFirstLine(line)
    if (text) lines.push(text)
    if (lines.length === PREVIEW_LINES) break
  }
  return lines.join('\n')
}

/** How the agent is held to a routine's permissions: the catalog's words on it, or on any other. */
export function permissionCaption(agentId: AgentId): string {
  const other = 'routines:permission.caption.other'
  const own = `routines:permission.caption.${harnessOf(agentId)}` as typeof other
  return i18n.t(i18n.exists(own) ? own : other)
}
