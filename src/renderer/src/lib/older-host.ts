import { errorCode } from './host'
import { i18n } from './i18n'

/** The error in words when the task's computer runs a Kettu too old to know the request. */
export function tooOldForTask(error: unknown): unknown {
  if (errorCode(error) !== 'unknown_method') return error
  return Object.assign(new Error(i18n.t('tasks:hostTooOld')), {
    code: 'unknown_method',
    localized: true,
  })
}

/** Localized update prompt shared across desktop surfaces when a host is too old for a feature. */
export function olderHostMessage(hostName?: string | null): string {
  const name = hostName?.trim()
  return name
    ? i18n.t('common:errors.hostTooOld', { host: name })
    : i18n.t('common:errors.hostTooOldGeneric')
}
