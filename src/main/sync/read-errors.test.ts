import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { USER_ROLES_DIR } from '../../agent-host/roles/service'
import { FakeSyncGateway } from './fake-gateway'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)

function folders(d: TestDevice) {
  return {
    commandsDir: d.commands,
    rolesDir: join(d.dir, USER_ROLES_DIR),
    workflowsDir: join(d.dir, 'workflows'),
  }
}

describe('dot-prefixed commands, roles, and workflows', () => {
  it('ignores dot-prefixed filenames while keeping normal names', async () => {
    const d = await device()
    const { commandsDir: cmdDir, rolesDir: roleDir, workflowsDir: wfDir } = folders(d)
    await mkdir(cmdDir, { recursive: true })
    await mkdir(roleDir, { recursive: true })
    await mkdir(wfDir, { recursive: true })

    await writeFile(join(cmdDir, '.ship.md'), 'hidden cmd', 'utf8')
    await writeFile(join(cmdDir, '..double.md'), 'double dot cmd', 'utf8')
    await writeFile(join(cmdDir, '.md'), 'bare dot md', 'utf8')
    await writeFile(join(cmdDir, 'ship.v2.md'), 'normal cmd', 'utf8')
    await writeFile(join(roleDir, '.reviewer.md'), 'hidden role', 'utf8')
    await writeFile(join(roleDir, 'reviewer.md'), 'normal role', 'utf8')
    await writeFile(join(wfDir, '.deploy.yaml'), 'name: hidden\n', 'utf8')
    await writeFile(join(wfDir, '.deploy.yml'), 'name: hidden-yml\n', 'utf8')
    await writeFile(join(wfDir, '.deploy.md'), '# hidden md\n', 'utf8')
    await writeFile(join(wfDir, '.yaml'), 'name: bare\n', 'utf8')
    await writeFile(join(wfDir, 'deploy.v2.yaml'), 'name: deploy-v2\n', 'utf8')

    const input = await d.adapter.readLocalInput()
    expect(input.commandsRoles).toEqual([
      { id: 'ship.v2', kind: 'command', name: 'ship.v2', content: 'normal cmd' },
      { id: 'reviewer', kind: 'role', name: 'reviewer', content: 'normal role' },
    ])
    expect(input.workflows).toEqual([
      {
        id: 'deploy.v2',
        name: 'deploy.v2',
        content: 'name: deploy-v2\n',
        source: { kind: 'custom' },
      },
    ])
  })

  it('never exports, renames, or resurrects dot-prefixed files across devices', async () => {
    const gateway = new FakeSyncGateway()
    const make = async (id: string) => {
      const d = await device()
      return {
        ...folders(d),
        keys: d.keys,
        manager: manager(d, gateway, id, { enabledDomains: ['commands-roles', 'workflows'] }),
      }
    }
    const a = await make('a')
    const b = await make('b')
    await a.manager.initializeNewKey()
    await b.keys.saveKey('acc', (await a.keys.loadKey('acc'))!.masterKey)
    const settle = async () => {
      for (const d of [a, b, a, b]) expect((await d.manager.sync()).status).toBe('ok')
    }
    const fileExists = (path: string) =>
      readFile(path).then(
        () => true,
        () => false,
      )

    await mkdir(a.commandsDir, { recursive: true })
    await mkdir(a.rolesDir, { recursive: true })
    await mkdir(a.workflowsDir, { recursive: true })
    await mkdir(b.commandsDir, { recursive: true })

    // Device A has only dot-prefixed files; syncing must not export or rename them on Device B.
    await writeFile(join(a.commandsDir, '.ship.md'), '# hidden ship\n', 'utf8')
    await writeFile(join(a.rolesDir, '.reviewer.md'), '# hidden role\n', 'utf8')
    await writeFile(join(a.workflowsDir, '.deploy.yaml'), 'name: hidden\n', 'utf8')
    await settle()

    expect(
      [...gateway.vault('acc').items.values()].filter(
        (entry) => entry.domain === 'commands-roles' || entry.domain === 'workflows',
      ),
    ).toEqual([])
    expect(await readdir(b.commandsDir)).toEqual([])
    expect(await fileExists(join(b.commandsDir, 'ship.md'))).toBe(false)
    expect(await fileExists(join(b.rolesDir, 'reviewer.md'))).toBe(false)
    expect(await fileExists(join(b.workflowsDir, 'deploy.yaml'))).toBe(false)

    // When both devices have local .ship.md and Device A removes it, Device B never pushes or resurrects it.
    await writeFile(join(b.commandsDir, '.ship.md'), '# hidden ship on b\n', 'utf8')
    await settle()
    await rm(join(a.commandsDir, '.ship.md'))
    const afterDeleteA = await a.manager.sync()
    const afterDeleteB = await b.manager.sync()
    expect(afterDeleteA).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
    expect(afterDeleteB).toMatchObject({ status: 'ok', pushed: 0, deleted: 0 })
    expect(
      [...gateway.vault('acc').items.values()].filter(
        (entry) => entry.domain === 'commands-roles' || entry.domain === 'workflows',
      ),
    ).toEqual([])
  })
})
