import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { sshLoginUsage, type ManagedSshServer, type SshCredentialMeta } from '@shared/ssh-vault'
import { SshEditDialog } from '@renderer/features/settings/ssh-servers/ssh-edit-dialog'
import { SavedLoginMenu } from '@renderer/features/settings/ssh-servers/ssh-login-fields'
import { applyLanguage } from '@renderer/lib/i18n'
import { HostScopeContext, LOCAL_SCOPE } from '@renderer/stores/host-scope'

const login: SshCredentialMeta = {
  id: 'original',
  name: 'Build login',
  authType: 'managed_password',
  updatedAt: 1,
}
const agent = { authType: 'ssh_agent', agentProvider: 'system' } as const
const server: ManagedSshServer = {
  id: 'build',
  alias: 'build',
  name: 'Build server',
  host: '192.0.2.10',
  port: 22,
  username: 'worker',
  groups: [],
  tier: 'standard',
  note: '',
  credentialId: login.id,
  updatedAt: 1,
}

afterEach(cleanup)

it('shows a failed saved login deletion in the menu and clears it on retry', async () => {
  await applyLanguage('en')
  const onDelete = vi
    .fn<(id: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error('Secret write failed, password=private'))
    .mockResolvedValueOnce(undefined)
  const onPick = vi.fn()
  render(
    <SavedLoginMenu options={[{ cred: login, users: [] }]} onDelete={onDelete} onPick={onPick} />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Use a saved one' }))
  const remove = await screen.findByRole('button', { name: 'Delete Build login' })
  fireEvent.click(remove)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Couldn’t delete this login')
  expect(alert.textContent).toContain('Secret write failed')
  expect(alert.textContent).not.toContain('private')
  fireEvent.click(remove)
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(onDelete.mock.calls).toEqual([[login.id], [login.id]])
  expect(onPick).not.toHaveBeenCalled()
})

async function edit(original: SshCredentialMeta) {
  await applyLanguage('en')
  const upsertCredential = vi.fn<typeof LOCAL_SCOPE.api.sshVault.upsertCredential>()
  upsertCredential.mockImplementation(async ({ id }) => ({ ...login, ...agent, id: id ?? 'new' }))
  const upsertServer = vi.fn<typeof LOCAL_SCOPE.api.sshVault.upsertServer>()
  upsertServer.mockResolvedValue(server)
  const sshVault = { ...LOCAL_SCOPE.api.sshVault, upsertCredential, upsertServer }
  const scope = { ...LOCAL_SCOPE, hostId: 'paired', api: { ...LOCAL_SCOPE.api, sshVault } }
  const onSaved = vi.fn()
  const dialog = (current: SshCredentialMeta, keepOriginal = false) => {
    const servers = [{ ...server, credentialId: current.id }]
    const credentials = keepOriginal ? [current, original] : [current]
    return (
      <HostScopeContext.Provider value={scope}>
        <SshEditDialog
          server={server}
          servers={servers}
          credentials={credentials}
          usage={sshLoginUsage(servers, credentials)}
          allGroups={[]}
          onSaved={onSaved}
          onOpenChange={vi.fn()}
          onDelete={vi.fn()}
          onDeleteSavedLogin={vi.fn()}
        />
      </HostScopeContext.Provider>
    )
  }
  const { rerender } = render(dialog(original))
  const save = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
    expect(upsertServer).toHaveBeenCalledOnce()
    return upsertServer.mock.calls[0]![0]
  }
  const refresh = (current: SshCredentialMeta, keepOriginal = false) =>
    rerender(dialog(current, keepOriginal))
  return { upsertCredential, save, refresh }
}

it('sends the original login ID once when switching methods on an older host', async () => {
  const { upsertCredential, save } = await edit(login)
  fireEvent.click(await screen.findByRole('radio', { name: 'SSH agent' }))
  const saved = await save()
  expect(upsertCredential).toHaveBeenCalledExactlyOnceWith({
    id: login.id,
    name: login.name,
    ...agent,
  })
  expect(saved).toMatchObject({ id: server.id, credentialId: login.id, signIn: 'credential' })
})

it('keeps a replacement login when renaming after the original login disappeared', async () => {
  const { upsertCredential, save, refresh } = await edit({ ...login, ...agent })
  fireEvent.change(await screen.findByDisplayValue('Build server'), { target: { value: 'CI' } })
  refresh({ ...login, id: 'replacement' })
  const saved = await save()
  expect(upsertCredential).not.toHaveBeenCalled()
  expect(saved).toMatchObject({ id: server.id, name: 'CI' })
  expect(saved).not.toHaveProperty('credentialId')
  expect(saved).not.toHaveProperty('signIn')
})

it('leaves an unbound login alone when another window switched logins first', async () => {
  const { upsertCredential, save, refresh } = await edit(login)
  fireEvent.click(await screen.findByRole('radio', { name: 'SSH agent' }))
  refresh({ ...login, id: 'replacement' }, true)
  const saved = await save()
  expect(upsertCredential.mock.calls[0]![0]).not.toHaveProperty('id')
  expect(saved.credentialId).toBe('new')
})
