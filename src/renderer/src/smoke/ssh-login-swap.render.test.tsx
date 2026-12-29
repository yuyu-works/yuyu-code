import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { sshLoginUsage, type ManagedSshServer, type SshCredentialMeta } from '@shared/ssh-vault'
import { SshEditDialog } from '@renderer/features/settings/ssh-servers/ssh-edit-dialog'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { receiveSshVault, useSshVaultStore } from '@renderer/stores/ssh-vault'

const login: SshCredentialMeta = {
  id: 'original',
  name: 'Build login',
  authType: 'managed_password',
  updatedAt: 1,
}
const server: ManagedSshServer = {
  id: 'build',
  alias: 'build',
  host: '192.0.2.10',
  port: 22,
  username: 'worker',
  groups: [],
  tier: 'standard',
  note: '',
  credentialId: login.id,
  updatedAt: 1,
}

afterEach(() => {
  cleanup()
  useSshVaultStore.setState({ byHost: {} })
})

it.each([true, false])('switches to the system SSH agent (host swap: %s)', async (swap) => {
  await applyLanguage('en')
  const hostId = 'paired'
  const snapshot = {
    enabled: true,
    servers: [server],
    credentials: [login],
    plainTextSecrets: false,
  }
  // The local computer and the paired host run different versions.
  receiveSshVault(null, { ...snapshot, ...(swap ? {} : { supportsLoginSwap: true }) })
  receiveSshVault(hostId, { ...snapshot, ...(swap ? { supportsLoginSwap: true } : {}) })
  const input = { authType: 'ssh_agent', agentProvider: 'system' } as const
  const upsertCredential = vi.fn<typeof LOCAL_SCOPE.api.sshVault.upsertCredential>()
  upsertCredential.mockResolvedValue({ ...login, ...input, id: 'new' })
  const upsertServer = vi.fn<typeof LOCAL_SCOPE.api.sshVault.upsertServer>()
  upsertServer.mockResolvedValue({ ...server, credentialId: 'new' })
  const sshVault = { ...LOCAL_SCOPE.api.sshVault, upsertCredential, upsertServer }
  const scope = { ...LOCAL_SCOPE, hostId, api: { ...LOCAL_SCOPE.api, sshVault } }
  const onSaved = vi.fn()
  render(
    <HostScopeContext.Provider value={scope}>
      <SshEditDialog
        server={server}
        servers={snapshot.servers}
        credentials={snapshot.credentials}
        usage={sshLoginUsage(snapshot.servers, snapshot.credentials)}
        allGroups={[]}
        onSaved={onSaved}
        onOpenChange={vi.fn()}
        onDelete={vi.fn()}
        onDeleteSavedLogin={vi.fn()}
      />
    </HostScopeContext.Provider>,
  )

  fireEvent.click(await screen.findByRole('radio', { name: 'SSH agent' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith([server.id]))
  expect(upsertServer).toHaveBeenCalledTimes(1)
  const edit = upsertServer.mock.calls[0]?.[0]
  expect(edit).toMatchObject({ id: server.id, signIn: 'credential' })
  if (swap) {
    expect(upsertCredential).not.toHaveBeenCalled()
    expect(edit?.replaceLogin).toEqual({ credentialId: login.id, name: login.name, input })
    expect(edit).not.toHaveProperty('credentialId')
  } else {
    expect(upsertCredential).toHaveBeenCalledExactlyOnceWith({ name: login.name, ...input })
    expect(edit?.credentialId).toBe('new')
    expect(edit).not.toHaveProperty('replaceLogin')
  }
})
