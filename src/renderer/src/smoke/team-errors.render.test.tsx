import { expect, it } from 'vitest'
import { failureText, taskText } from '@renderer/features/team/tasks/text'
import { formatTeamError, teamWorkspaceText } from '@renderer/features/team/team-i18n'
import { applyLanguage } from '@renderer/lib/i18n'

it.each(['en', 'zh-CN'] as const)('shows the wait supplied by the server in %s', async (lang) => {
  await applyLanguage(lang)
  const wait = (retryAfterMs?: number) =>
    formatTeamError(teamWorkspaceText, { code: 'rate_limited', retryAfterMs })
  expect(wait(1_000)).toMatch(/1 second\.|1 秒/)
  expect(wait(61_000)).toMatch(/2 minutes|2 分钟/)
  expect(wait(120_000)).toMatch(/2 minutes|2 分钟/)
  expect(failureText(taskText, { code: 'too_many_requests', retryAfterMs: 120_000 })).toEqual(
    wait(120_000),
  )
  expect(wait()).toEqual(teamWorkspaceText('teamWorkspace.errors.rate_limited'))
})
