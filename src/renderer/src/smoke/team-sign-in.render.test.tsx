import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { InstanceAccountSession } from '@shared/instances'
import { failedSignInText } from '@renderer/features/team/server-sign-in'
import { TeamConnectionNotice } from '@renderer/features/team/team-connection'
import { teamText } from '@renderer/features/team/team-i18n'
import { applyLanguage } from '@renderer/lib/i18n'
import { useInstancesStore } from '@renderer/stores/instances'
import { seedStores } from './fixtures'

const initial = useInstancesStore.getState()

afterEach(() => {
  cleanup()
  useInstancesStore.setState(initial)
})

it.each(['en', 'zh-CN'] as const)(
  'handles browser cancellation on the page and when renewing an existing sign-in (%s)',
  async (locale) => {
    await applyLanguage(locale)
    seedStores()
    const instance = { name: 'Example', origin: 'https://company.example.com' }
    const session: InstanceAccountSession = {
      instanceId: 'company',
      state: 'signed-out',
      account: null,
      expiresAt: null,
      failure: 'cancelled',
    }
    useInstancesStore.setState({ snapshot: { accounts: { company: session } } as never })
    const summary = {
      instanceId: session.instanceId,
      instanceName: instance.name,
      instanceOrigin: instance.origin,
      connection: 'signed-out',
      syncedAt: null,
    }
    const notice = render(<TeamConnectionNotice summary={summary as never} />)
    const body = teamText('teamInstances.browserSignIn.cancelledBody')
    expect(notice.getByRole('status').textContent).toContain(body)
    const retry = { ...session, state: 'signed-in' as const }
    expect(failedSignInText(teamText, instance, retry, '')?.body).toBe(body)
  },
)
