import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { applyLanguage } from '@renderer/lib/i18n'
import {
  teamWorkspaceText,
  teamText,
  useTeamText,
  useTeamWorkspaceText,
} from '@renderer/features/team/team-i18n'
import { seedStores } from './fixtures'

afterEach(cleanup)

it.each(['en', 'zh-CN'] as const)(
  'distinguishes hosted and company instructions and lists readable fields (%s)',
  async (locale) => {
    await applyLanguage(locale)
    seedStores()
    const { result, rerender } = renderHook(
      (official: boolean) => ({
        team: useTeamWorkspaceText(official).t,
        invite: useTeamText(official).t,
      }),
      { initialProps: true },
    )
    const { team, invite } = result.current
    const text = [
      invite('teamInstances.invite.errWrongAccountBody'),
      invite('teamInstances.invite.errPolicyBody'),
      team('teamWorkspace.errors.restore_replay_mode'),
      team('teamWorkspace.restore.title'),
      team('teamWorkspace.devices.lockedAlarmBody'),
      team('teamWorkspace.devices.copyCodeNote'),
      team('teamWorkspace.project.bindStatusHostDisallowed'),
      team('teamWorkspace.models.private'),
      team('teamWorkspace.leave.empty'),
      team('teamWorkspace.members.inviteEmailHint'),
      team('teamWorkspace.inviteExtra.errChainConflictBody'),
    ].join(' ')
    expect(text).not.toMatch(/公司|内网|VPN|\bIT\b|company|intranet|服务器信息页|server info/)
    expect(text).toMatch(/鱼鱼 Code 账号|Yuyu Code account/)
    expect(text).toMatch(/报告问题|Report a bug/)
    expect(team('teamWorkspace.create.nameHint')).toMatch(/服务器|server/)
    expect(team('teamWorkspace.create.asideServerSees1')).toMatch(/团队名称|team name/i)
    expect(team('teamWorkspace.create.asideServerSees3')).toMatch(/设备.*型号|device.*model/i)
    expect(team('teamWorkspace.models.intro')).toMatch(/服务器|server/)
    rerender(false)
    expect(result.current.team('teamWorkspace.restore.title')).toBe(
      teamWorkspaceText('teamWorkspace.restore.title'),
    )
    expect(result.current.invite('teamInstances.invite.errWrongAccountBody')).toBe(
      teamText('teamInstances.invite.errWrongAccountBody'),
    )
  },
)
