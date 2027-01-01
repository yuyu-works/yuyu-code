import { expect, it } from 'vitest'
import { formatTeamError, teamWorkspaceText } from '@renderer/features/team/team-i18n'
import { applyLanguage } from '@renderer/lib/i18n'

it.each(['en', 'zh-CN'] as const)('shows the team limit only when known in %s', async (lang) => {
  await applyLanguage(lang)
  expect(formatTeamError(teamWorkspaceText, { code: 'team_limit', limit: 17 })).toContain('17')
  const fallback = formatTeamError(teamWorkspaceText, 'team_limit')
  expect(fallback).not.toMatch(/\d/)
  expect(fallback).toMatch(/transfer|转让/i)
})

it.each(['en', 'zh-CN'] as const)('explains the shared project limit in %s', async (lang) => {
  await applyLanguage(lang)
  const message = formatTeamError(teamWorkspaceText, 'project_limit')
  expect(message).toContain('20')
  expect(message).toMatch(/transfer|转让/i)
  expect(message).not.toMatch(/archive|delete|归档|删除/i)
})
