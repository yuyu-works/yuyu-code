import type { AccountStatus } from '@shared/account'
import { HostedTeamGate, requestHostedTeams } from '@shared/hosted-team-gate'
import { OFFICIAL_INSTANCE_ID, parseNativeTeamInviteDeepLink } from '@shared/instances'
import type { YuyuApi } from '@shared/ipc'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import { WebInstanceManager } from '../instances'
import { webTeamApi, WebTeamManager } from '../teams'
import type { HostedAccount } from './account'

/** The browser uses its own account, never that of a paired computer. */
export function hostedWebTeams(
  account: Pick<HostedAccount, 'status' | 'onChanged' | 'accessToken'>,
  api: YuyuApi['account'],
  base: string,
  page: Partial<YuyuApi> = window.kettu,
  send: typeof fetch = fetch,
  onFocus: (listener: () => Promise<void>) => void = (fn) => window.addEventListener('focus', fn),
) {
  const origin = new URL(base).origin
  const key = (id: string) => `hosted-teams/${origin}/${id}`
  const listeners = new Set<(status: AccountStatus) => void>()
  const idOf = (status: AccountStatus) => (status.state === 'signed-in' ? status.account.id : null)
  const tokenFor = async (id: string) => {
    const token = await account.accessToken()
    if (!token || idOf(account.status()) !== id) throw new Error('Account unavailable')
    return token
  }
  const notify = () => {
    const status = gate.status(account.status())
    for (const listener of listeners) listener(status)
  }
  let current: WebTeamManager | undefined
  const gate: HostedTeamGate = new HostedTeamGate({
    request: async (id) => requestHostedTeams(origin, await tokenFor(id), send),
    read: (id) => {
      try {
        const value = localStorage.getItem(key(id))
        return value === 'true' ? true : value === 'false' ? false : undefined
      } catch {
        return undefined
      }
    },
    write: (id, value) => {
      try {
        if (value === undefined) localStorage.removeItem(key(id))
        else localStorage.setItem(key(id), String(value))
      } catch {
        /* A restricted browser can still use the current reply. */
      }
    },
    changed: (access, list) => {
      if (!access) {
        current = undefined
        delete page.teams
      } else if (!current) {
        const { accountId } = access
        const manager: WebTeamManager = new WebTeamManager({
          resolveServer: () =>
            current !== manager
              ? null
              : {
                  instanceId: OFFICIAL_INSTANCE_ID,
                  instanceName: PRODUCT_NAME,
                  origin,
                  company: false,
                  accountId,
                  bearer: '',
                  fetcher: async (url, init) => {
                    const token = await tokenFor(accountId)
                    if (current !== manager) throw new Error('Account changed')
                    const headers = new Headers(init?.headers)
                    headers.set('authorization', `Bearer ${token}`)
                    return send(url, { ...init, headers, redirect: 'error' })
                  },
                },
        })
        current = manager
        page.teams = webTeamApi(manager)
        if (list) void manager.syncAll(list)
      }
      notify()
    },
  })
  account.onChanged((status) => {
    void gate.account(idOf(status))
    notify()
  })
  void gate.account(idOf(account.status()))
  onFocus(() => gate.focus())
  const wrapped: YuyuApi['account'] = {
    ...api,
    status: async () => gate.status(account.status()),
    check: async () => gate.status(await api.check()),
    cancelSignIn: async () => gate.status(await api.cancelSignIn()),
    signIn: async () => gate.status(await api.signIn()),
    onChanged: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  // Build a storage-free client only for an explicit invitation. A browser never enrolls keys.
  const invitations = () =>
    new WebInstanceManager({
      clientVersion: typeof __KETTU_VERSION__ === 'string' ? __KETTU_VERSION__ : '0.0.0',
      officialAccountOrigin: origin,
      officialAccessToken: () => account.accessToken(),
      storage: null,
      sessionStorage: null,
      fetcher: send,
    })
  const hostedInvites = {
    previewInvite: async (link: string) => {
      const native = parseNativeTeamInviteDeepLink(link)
      if (native) {
        const res = await send(origin + '/api/v1/instance', {
          redirect: 'error',
          credentials: 'omit',
        })
        if (!res.ok) return { ok: false, code: 'network' } as const
        const info: unknown = await res.json()
        if (!info || typeof info !== 'object' || !('instanceId' in info))
          return { ok: false, code: 'network' } as const
        if (info.instanceId !== native.instanceId)
          return { ok: false, code: 'needs-server' } as const
        link = origin + '/team/invite#' + native.token
      }
      return invitations().previewInvite(link)
    },
    declineInvite: (link: string) => invitations().declineInvite(link),
  }
  return { account: wrapped, hostedInvites }
}
