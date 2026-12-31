import { expect, it, vi } from 'vitest'
import type { AccountStatus } from '@shared/account'
import type { YuyuApi } from '@shared/ipc'
import { hostedWebTeams } from './team-access'

it.each([404, 200])(
  'uses the browser account and a single list to gate hosted web (%s)',
  async (status) => {
    const current = { state: 'signed-in', account: { id: 'A' } } as AccountStatus
    const send = vi.fn(async () => Response.json({ teams: [], canCreate: false }, { status }))
    const listen = vi.fn()
    const page: Partial<YuyuApi> = {}
    let focus = () => {}
    const { account, hostedInvites } = hostedWebTeams(
      {
        status: () => current,
        accessToken: async () => 'browser',
        onChanged: () => () => {},
      },
      { check: async () => current } as YuyuApi['account'],
      'https://test.example',
      page,
      send,
      (fn) => {
        focus = fn
      },
    )
    account.onChanged(listen)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await focus()
    expect(send).toHaveBeenCalledOnce()
    expect(page.instances).toBeUndefined()
    if (status === 404) {
      expect(await account.status()).toEqual(current)
      expect(page.teams).toBeUndefined()
      expect(listen).not.toHaveBeenCalled()
    } else {
      expect(await account.check()).toMatchObject({ canCreateTeam: false })
      expect((await page.teams?.snapshot())?.isWebShrinkOnly).toBe(true)
    }
    const result = await hostedInvites.previewInvite(
      'https://company.example/team/invite#1234567890123456',
    )
    expect(result).toMatchObject({ ok: false, code: 'needs-server' })
    expect(send).toHaveBeenCalledOnce()
  },
)
