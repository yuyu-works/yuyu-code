// The Runs card New routine shows before there are any, and what the pages of routines say aloud
// when a run ends.

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useRoutinesStore } from '@renderer/stores/routines'
import { runStatus } from './model'

/** The Runs card: its head, then why there are none. */
export function RunsCard({ children }: { children: ReactNode }) {
  const { t } = useTranslation('routines')
  return (
    <aside className="ui-sg-card k-runs" aria-label={t('routine.runs')}>
      <header className="k-runs__head">
        <b>{t('routine.runs')}</b>
        <span className="ui-as-section-head__count">0</span>
      </header>
      {children}
    </aside>
  )
}

/** No runs yet, and what starts the first. */
export function RunsEmpty({ hint }: { hint: string }) {
  const { t } = useTranslation('routines')
  return (
    <div className="k-runs__empty">
      <b>{t('routine.noRunsTitle')}</b>
      <span>{hint}</span>
    </div>
  )
}

/** A run's end, said to the page's live region while the page is shown. */
export function RunAnnouncements() {
  const { t } = useTranslation('routines')
  const ending = useRoutinesStore((s) => s.ending)
  return (
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {ending ? t('run.announce', { name: ending.name, status: runStatus(ending.run) }) : ''}
    </span>
  )
}
