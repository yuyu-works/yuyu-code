import { expect, it } from 'vitest'
import { teamText, teamWorkspaceText } from '@renderer/features/team/team-i18n'
import { applyLanguage } from '@renderer/lib/i18n'

it('spaces Latin server names against Chinese characters only', async () => {
  await applyLanguage('zh-CN')
  const server = 'Yuyu Code'
  expect(teamText('teamInstances.home.unreachableTitle', { server })).toBe('连不上 Yuyu Code')
  expect(teamText('teamInstances.home.signInTitle', { server: '内网' })).toBe('登录内网')
  expect(teamText('teamInstances.home.expiredTitle', { server })).toBe('Yuyu Code 的登录过期了')
  for (const key of ['away', 'awaySavedAt', 'awaySavedOn', 'awayWaiting'] as const) {
    expect(teamWorkspaceText(`teamWorkspace.common.${key}`, { server, time: '12:00' })).toMatch(
      /^连不上 Yuyu Code[，。]/,
    )
  }
})
