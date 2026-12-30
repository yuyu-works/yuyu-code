import { afterEach, expect, it, vi } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import { parseMarketKeys, serverCommand } from '../../agent-host/marketplace/servers'
import { NO_SYSTEM_ENCRYPTION } from '../../daemon/key'
import { createLogger } from '../log'
import { MarketKeys, marketKeysFile } from '../market-keys'
import { SettingsStore } from '../settings'
import { decryptSyncJson, encryptSyncJson } from './crypto'
import { FakeSyncGateway } from './fake-gateway'
import { DesktopLocalSyncAdapter } from './local-adapter'
import { device, manager, removeDevices, type TestDevice } from './test-devices'

afterEach(removeDevices)
const ID = 'manual:11111111-3c1e-4d7a-9b52-0d7f6f0a4c11'
const current = { manager, SettingsStore, MarketKeys, DesktopLocalSyncAdapter }
// The mixed-version run substitutes the released sync, settings and vault
// modules here. In a single checkout, simulate the older writer's missing receipt.
const peer = current

async function boot(gateway: FakeSyncGateway, disk: TestDevice, id: string, version = current) {
  const settings = await version.SettingsStore.load(disk.dir)
  const servers = () => settings.get().marketplace.mcp
  const keys = await version.MarketKeys.load({
    file: marketKeysFile(disk.dir),
    cipher: NO_SYSTEM_ENCRYPTION,
    plainTextAllowed: true,
    servers,
    changed: () => {},
    log: createLogger('shared-inputs'),
  })
  settings.onChange((_, changed, removed) => {
    if (changed.has('marketplace')) keys.prune(removed)
  })
  const adapter = new version.DesktopLocalSyncAdapter({
    userDataPath: disk.dir,
    settings,
    marketKeys: keys,
  })
  const sync = version.manager({ ...disk, settings, adapter }, gateway, id, {
    enabledDomains: ['mcp', 'secrets'],
    requireExecutableGate: true,
  })
  const server = () => servers()[0]!
  const edit = (label: string, alt: boolean) => {
    const value: MarketServer = {
      id: ID,
      name: 'notes',
      title: 'Notes',
      source: 'manual',
      version: null,
      agents: 'all',
      on: true,
      spec: {
        type: 'stdio',
        command: 'notes',
        args: [label],
        env: (alt ? ['NOTES_KEY', 'ALT'] : ['NOTES_KEY']).map((name) => ({
          name,
          input: true,
          secret: true,
          required: name === 'NOTES_KEY',
        })),
      },
    }
    settings.update({ marketplace: { mcp: [value] } })
  }
  const approve = async (accept = true) => {
    const cards = await sync.listPendingApprovals()
    expect(cards).toHaveLength(1)
    const ids = cards.map((c) => c.id)
    return accept ? sync.approveExecutables(ids) : sync.rejectExecutables(ids)
  }
  const run = () => {
    const { values, keyTargets } = keys.contentsForHost()
    const assembled = serverCommand(server(), parseMarketKeys(values, keyTargets)!, {}, undefined)
    return typeof assembled === 'string' ? null : assembled
  }
  return {
    id,
    disk,
    version,
    settings,
    server,
    sync,
    approve,
    gateway,
    keys,
    edit,
    run,
    values: () => keys.values()[ID] ?? {},
    set: (values: Record<string, string | null>) => keys.set({ serverId: ID, values }),
  }
}
type Computer = Awaited<ReturnType<typeof boot>>

async function restart(on: Computer, next = on.version) {
  await on.settings.flush()
  await on.keys.flush()
  return boot(on.gateway, on.disk, on.id, next)
}

async function pair(alt: boolean, filled: boolean, aVersion = peer, bVersion = current) {
  const gateway = new FakeSyncGateway()
  const a = await boot(gateway, await device(), 'dev-a', aVersion)
  await a.sync.initializeNewKey()
  const { masterKey } = (await a.disk.keys.loadKey('acc'))!
  const disk = await device()
  await disk.keys.saveKey('acc', masterKey)
  const b = await boot(gateway, disk, 'dev-b', bVersion)
  a.edit('initial', alt)
  await a.set(filled ? { NOTES_KEY: 'one', ALT: 'extra' } : { NOTES_KEY: 'one' })
  await a.sync.sync()
  await b.sync.sync()
  await b.approve()
  await b.sync.sync()
  return { a, b, gateway, masterKey }
}

it.each(['missing', 'new', 'clear'])(
  'shares only the remote inputs after rejection (%s)',
  async (mode) => {
    const filled = mode !== 'new'
    const pairOfHosts = await pair(true, filled)
    const { gateway, masterKey } = pairOfHosts
    let { a, b } = pairOfHosts
    if (filled && peer === current) await a.set({ ALT: null })
    a.edit('remote', false)
    gateway.fault = (r) =>
      r.step === 'put' && r.path.includes('/secrets/') ? { status: 500 } : null
    await a.sync.sync()
    gateway.fault = null
    if (filled) {
      expect(a.values().ALT).toBeUndefined()
      expect(gateway.writes('acc', 'secrets').length).toBeGreaterThan(1)
    }
    await b.sync.sync()
    await b.approve(false)
    b = await restart(b)
    if (!filled) await b.set({ ALT: 'extra' })
    expect(b.values().ALT).toBe('extra')
    gateway.requests.length = 0
    await a.sync.sync()
    if (filled) {
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
      // A legacy writer dropped fields on changing the command without a clear receipt.
      const item = gateway.item('acc', 'mcp-values')
      const params = {
        domain: 'secrets' as const,
        itemId: item.itemId,
        schemaVersion: item.schemaVersion,
        vaultGeneration: gateway.vault('acc').generation,
        masterKey,
        accountId: 'acc',
      }
      const payload = decryptSyncJson<{ mcpClears?: string[] }>({
        ...params,
        ciphertext: item.blob,
      })
      if (mode === 'clear') payload.mcpClears = ['ALT']
      else delete payload.mcpClears
      item.blob = encryptSyncJson({ ...params, payload }).ciphertext
    }
    gateway.requests.length = 0
    await b.sync.sync()
    a = await restart(a)
    await a.sync.sync()
    await b.sync.sync()
    expect(await b.sync.listConflicts()).toEqual([])
    expect(b.run()?.env.ALT).toBe(mode === 'clear' ? undefined : 'extra')
    expect(b.values().ALT).toBe(mode === 'clear' ? undefined : 'extra')
    expect(a.values().ALT).toBeUndefined()
    expect(gateway.writes('acc', 'secrets')).toHaveLength(0)
    expect(await b.sync.pendingLocalChanges()).toBeNull()
    if (mode === 'clear') return
    b.edit('published', true)
    await b.sync.sync()
    await a.sync.sync()
    expect(a.values().ALT).toBe('extra')
  },
)

it.each([true, false])(
  'only shares inputs of the chosen command (keys first: %s)',
  async (keysFirst) => {
    const { a: first, b, gateway } = await pair(false, false)
    let a = first
    a.edit('remote', false)
    await a.set({ NOTES_KEY: 'remote' })
    b.edit('local', true)
    await b.set({ NOTES_KEY: 'local', ALT: 'extra' })
    await a.sync.sync()
    const { conflicts } = await b.sync.sync()
    expect(conflicts).toHaveLength(2)
    gateway.requests.length = 0
    for (const domain of keysFirst ? ['secrets', 'mcp'] : ['mcp', 'secrets']) {
      const clash = conflicts.find((c) => c.domain === domain)!
      await b.sync.resolveConflict(clash.id, domain === 'mcp' ? 'remote' : 'local')
      if (domain === 'mcp') await b.approve()
      await b.sync.sync()
    }
    for (let i = 0; i < 3; i++) {
      await a.sync.sync()
      a = await restart(a)
      await a.sync.sync()
      await b.sync.sync()
      expect(await b.sync.listConflicts()).toEqual([])
      expect(a.values()).toEqual({ NOTES_KEY: 'local' })
      expect(b.values()).toEqual({ NOTES_KEY: 'local', ALT: 'extra' })
      expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
    }
  },
)

it('settles a local choice with no names in common', async () => {
  const { a, b, gateway } = await pair(true, false, current)
  await a.set({ NOTES_KEY: null })
  await a.sync.sync()
  await b.sync.sync()
  await a.set({ ALT: 'mine' })
  await b.set({ NOTES_KEY: 'theirs' })
  await b.sync.sync()
  await a.sync.sync()
  const conflicts = await a.sync.listConflicts()
  expect(conflicts.map((c) => c.domain)).toEqual(['secrets'])
  await a.sync.resolveConflict(conflicts[0]!.id, 'local')
  const again = await restart(a)
  gateway.requests.length = 0
  for (const on of [again, b, again, b]) {
    const result = await on.sync.sync()
    expect(result.conflicts).toEqual([])
    expect(await on.sync.listConflicts()).toEqual([])
    expect(on.values()).toEqual({ ALT: 'mine' })
  }
  expect(gateway.writes('acc', 'secrets')).toHaveLength(1)
})

// The mixed run also checks for older behavior against the same seeds before
// the change. A legacy trim can trigger a conflict notice (24), another prompt
// (93) or a write when a peer still uses the name (1550). A skipped command
// change can leave a declared input missing (946). Keep these failures visible.
// Track published clears separately from offline edits (472), and count a
// remote choice and its completed approval as one decision (6, 13).
// Choose the next user action from a reproducible stream. Names and values are
// unique to each edit so a repeated question can be distinguished from a new one.
async function walk(seed: number) {
  let state = Math.imul(seed, 0x9e3779b1)
  const pick = (n: number) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
  const layout = seed % 4
  const { a, b, gateway, masterKey } = await pair(
    true,
    Boolean(pick(2)),
    layout >= 2 ? peer : current,
    layout % 2 ? peer : current,
  )
  const hosts = [a, b]
  if (layout === 3) {
    const disk = await device()
    await disk.keys.saveKey('acc', masterKey)
    const c = await boot(gateway, disk, 'dev-c', peer)
    await c.sync.sync()
    await c.approve()
    await c.sync.sync()
    hosts.push(c)
  }
  const log = [hosts.map((h) => (h.version === current ? 'new' : 'old')).join('/')]
  const allowed = hosts.map(() => new Set(['initial']))
  const answered = hosts.map(() => new Set<string>())
  // A refill on an offline machine cannot undo a clear another computer
  // is about to receive. Track the intent on each computer and what was published.
  const removals = hosts.map(() => new Set<string>())
  const published = new Set<string>()
  let revision = gateway.item('acc', 'mcp-values').revision
  const choosing = new Map<number, string>()
  let trimmed = false
  const names = (h: Computer) => {
    const spec = h.server().spec
    return spec.type === 'stdio' ? spec.env.map((v) => v.name) : []
  }
  const check = (index: number, prior: string[]) => {
    const h = hosts[index]!
    const run = h.run()
    if (run && !allowed[index]!.has(run.args[0]!)) throw new Error('unapproved command')
    if (h.version === current)
      for (const name of prior) {
        if (!h.values()[name] && !removals[index]!.has(name) && !published.has(name))
          throw new Error('lost ' + name)
      }
  }
  async function step(index: number, action: number, turn: number, quiet = false) {
    let h = hosts[index]!
    const cleared = removals[index]!
    const before = names(h).filter((name) => h.values()[name])
    const label = h.id + '-' + turn
    const record = (event: string) => log.push(h.id + ' ' + event)
    const [card] = await h.sync.listPendingApprovals()
    const conflicts = await h.sync.listConflicts()
    const choice = conflicts[pick(conflicts.length)]
    const decide = action >= 8 && (card || choice)
    if (decide && !quiet) {
      if (card) {
        const accept = action !== 9
        record((accept ? 'approve ' : 'reject ') + card.args?.[0])
        // A concurrent edit can turn the pending command into a conflict
        // instead of accepting the approval. Only count completed decisions.
        const decided = await h.approve(accept)
        if (decided.length) {
          if (accept && card.args?.[0]) allowed[index]!.add(card.args[0])
          // Choosing the remote command and approving it are one decision.
          // Rejection returns to the conflict. A fresh choice needs its own approval.
          const conflict = choosing.get(index)
          if (accept || !conflict) answered[index]!.add('approval ' + card.checksum)
          if (accept && conflict) answered[index]!.add(conflict)
          choosing.delete(index)
        }
      } else if (choice) {
        const side = action === 9 ? 'local' : 'remote'
        record(choice.domain + ' ' + side)
        if (choice.domain === 'secrets' && side === 'remote') {
          const remote = choice.remoteValue as { values?: Record<string, string> } | null
          for (const name of before) if (!remote?.values?.[name]) cleared.add(name)
        }
        const result = await h.sync.resolveConflict(choice.id, side)
        const key = choice.domain + ' ' + choice.localChecksum + ' ' + choice.remoteChecksum
        if (result.resolved) answered[index]!.add(key)
        else if (choice.domain === 'mcp' && side === 'remote') {
          choosing.set(index, key)
          for (const next of await h.sync.listPendingApprovals())
            answered[index]!.delete('approval ' + next.checksum)
        }
      }
    } else if (action === 0) {
      const alt = !names(h).includes('ALT')
      record('command ' + label + (alt ? ' +ALT' : ' -ALT'))
      allowed[index]!.add(label)
      h.edit(label, alt)
    } else if (action === 1 || action === 2 || action === 3) {
      const options = action === 3 && before.length ? before : names(h)
      const name = options[pick(options.length)]!
      const clear = action === 3 && !!h.values()[name]
      record((clear ? 'clear ' : 'fill ' + label + ' ') + name)
      if (clear) cleared.add(name)
      else cleared.delete(name)
      await h.set({ [name]: clear ? null : label })
    } else if (action === 4 || action === 5) {
      // Keep one eighth of the long run on current clients throughout.
      const next =
        action === 4 || seed % 8 === 4 ? h.version : h.version === current ? peer : current
      record(next === h.version ? 'restart' : next === current ? 'upgrade' : 'downgrade')
      h = hosts[index] = await restart(h, next)
    } else {
      const offline = action === 6
      let fail = action === 7
      record(quiet ? 'cold sync' : offline ? 'offline' : fail ? 'sync 500' : 'sync')
      const previous = Object.keys(h.values())
      if (quiet) h = hosts[index] = await restart(h)
      const pruned = previous.filter((name) => !h.values()[name])
      const spy = quiet
        ? vi.spyOn(h.settings as unknown as { save: () => void }, 'save')
        : undefined
      gateway.offline = offline
      gateway.fault = (req) => {
        if (fail && req.step === 'put') {
          fail = false
          return { status: 500 }
        }
        return null
      }
      const writes = gateway.requests.length
      const result = await h.sync.sync()
      gateway.offline = false
      gateway.fault = null
      if (quiet) {
        if (result.status !== 'ok') throw new Error('sync ' + result.status)
        if (spy?.mock.calls.length) throw new Error('settings saved')
        const sent = gateway.requests
          .slice(writes)
          .filter((r) => r.step === 'put' || r.step === 'delete')
        // 0.2.17 prunes unused fields on load. It can publish that trim once,
        // only on the first restart, and only if no installed command needs them.
        if (sent.length) {
          if (
            turn !== 0 ||
            trimmed ||
            h.version === current ||
            sent.length !== 1 ||
            !sent[0]!.path.includes('/secrets/') ||
            !pruned.length ||
            hosts.some((other) => names(other).some((name) => pruned.includes(name)))
          )
            throw new Error(
              'uploaded again ' + sent.map((r) => r.step + ' ' + r.path.split('/')[2]).join(','),
            )
          trimmed = true
        }
        spy?.mockRestore()
      }
    }
    const item = gateway.item('acc', 'mcp-values')
    if (item.revision !== revision) {
      revision = item.revision
      const fields: Record<string, string> = item.deleted
        ? {}
        : decryptSyncJson<{ value: { values: Record<string, string> } }>({
            domain: 'secrets',
            itemId: item.itemId,
            schemaVersion: item.schemaVersion,
            masterKey,
            accountId: 'acc',
            ciphertext: item.blob,
          }).value.values
      for (const name of cleared) if (!fields[name]) published.add(name)
      for (const name of Object.keys(fields)) published.delete(name)
    }
    check(index, before)
    for (const name of Object.keys(h.values())) cleared.delete(name)
    const pending = await h.sync.listPendingApprovals()
    const open = await h.sync.listConflicts()
    if (pending.length || open.length)
      record(
        'waiting ' +
          pending.map((c) => c.args?.[0]).join(',') +
          ' ' +
          open.map((c) => c.domain).join(','),
      )
    const questions = [
      ...pending.map((c) => 'approval ' + c.checksum),
      ...open.map((c) => c.domain + ' ' + c.localChecksum + ' ' + c.remoteChecksum),
    ]
    if (quiet && questions.length) throw new Error('pending question')
    for (const q of questions)
      if (answered[index]!.has(q)) throw new Error('repeated ' + q.split(' ')[0])
    return pending.length + open.length + Number(Boolean(decide))
  }
  try {
    const count = 12 + pick(9)
    for (let i = 0; i < count; i++) {
      if (layout === 3 && i === 0) await step(2, 5, i)
      else await step(pick(hosts.length), pick(13), i)
    }
    let stable = 0
    for (let pass = 0; pass < 12 && stable < 2; pass++) {
      const start = gateway.vault('acc').revision
      let questions = 0
      for (let i = 0; i < hosts.length; i++) questions += await step(i, 10, pass)
      stable = questions || gateway.vault('acc').revision !== start ? 0 : stable + 1
    }
    if (stable < 2) throw new Error('did not settle')
    for (let pass = 0; pass < 2; pass++)
      for (let i = 0; i < hosts.length; i++) await step(i, 10, pass, true)
  } catch (error) {
    throw new Error('seed ' + seed + ' ' + String(error) + '\n' + log.join('\n'), { cause: error })
  }
}

it.each([6, 13, 24])('settles after MCP edits, seed %i', walk)
