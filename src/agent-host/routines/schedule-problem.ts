// Why a schedule cannot be taken, in the interface language.

import type { Schedule } from '@shared/routines'
import { HostError } from '../errors'
import { validateSchedule, type ScheduleProblem } from '@shared/schedule'
import { t } from '../i18n'

export function scheduleProblemMessage(problem: ScheduleProblem): string {
  switch (problem.reason) {
    case 'past':
      return t('routines.schedulePast')
    case 'never':
      return t('routines.scheduleNever')
    case 'frequent':
      return t('routines.scheduleFrequent')
    case 'format':
      return t('routines.scheduleInvalid', { detail: `${problem.field}: ${problem.detail}` })
    case 'range':
      return t('routines.scheduleInvalid', {
        detail: `${problem.field}: ${problem.detail} (${problem.min}-${problem.max})`,
      })
    case 'empty':
      return t('routines.scheduleInvalid', { detail: problem.field })
  }
}

export function assertValidSchedule(schedule: Schedule, now: number, zone: string): void {
  const problem = validateSchedule(schedule, now, zone)
  if (problem) throw new HostError('invalid_params', scheduleProblemMessage(problem))
}
