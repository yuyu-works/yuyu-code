// Strongly typed translator for `yuyu:teamTasks.*` keys, as `../team-i18n` has one for each of its
// blocks. The section and the key alone name a text here: `board.title`.

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type enYuyu from '@shared/locales/en/yuyu.json'
import type { TeamTaskFailure, TeamTaskQuota } from '@shared/teams'
import { i18n as appI18n } from '@renderer/lib/i18n'
import { formatTeamError, teamWorkspaceText } from '../team-i18n'

type Tree = (typeof enYuyu)['teamTasks']

type StripPlural<K extends string> = K extends `${infer Base}_one` | `${infer Base}_other`
  ? Base
  : K

export type TaskTextKey = {
  [Section in keyof Tree]: {
    [Leaf in keyof Tree[Section]]: `${Section & string}.${StripPlural<Leaf & string>}`
  }[keyof Tree[Section]]
}[keyof Tree]

export type TaskTranslate = (key: TaskTextKey, values?: Record<string, string | number>) => string

type Translate = (key: string, values?: Record<string, string | number>) => string

export function taskText(key: TaskTextKey, values?: Record<string, string | number>): string {
  return (appI18n.getFixedT(null, 'yuyu') as unknown as Translate)(`teamTasks.${key}`, values)
}

export function useTaskText(): TaskTranslate {
  const { t } = useTranslation('yuyu')
  return useCallback<TaskTranslate>(
    (key, values) => (t as unknown as Translate)(`teamTasks.${key}`, values),
    [t],
  )
}

const QUOTA_TEXT = {
  open_tasks_per_person: 'errors.quota_person',
  open_tasks_per_project: 'errors.quota_project',
  open_tasks_per_team: 'errors.quota_team',
  // These count what was done with one task. Closing others changes nothing.
  events_per_task: 'errors.quota_task',
  attempts_per_task: 'errors.quota_task',
  deliveries_per_task: 'errors.quota_task',
} as const satisfies Record<TeamTaskQuota, TaskTextKey>

/** What a member reads when something did not work. Never the server's own words. */
export function failureText(
  t: TaskTranslate,
  { code, quota, retryAfterMs }: Pick<TeamTaskFailure, 'code' | 'quota' | 'retryAfterMs'>,
): string {
  if (code === 'too_many_requests' && retryAfterMs) {
    return formatTeamError(teamWorkspaceText, { code: 'rate_limited', retryAfterMs })
  }
  if (code === 'quota_exceeded' && quota) return t(QUOTA_TEXT[quota.name], { limit: quota.limit })
  return t(`errors.${code}`)
}
