import { describe, expect, it, onTestFinished } from 'vitest'
import { pluginCapabilities } from '@shared/plugin-platform'
import { PLUGIN_STORAGE_LIMITS, YUYU_PLUGIN_NAMESPACE } from '@shared/plugins'
import { parseManifest } from '../../agent-host/plugins/manifest'
import { PluginTestHost } from './host'

const url = 'https://images.example.com/mock'
const permission = 'network:images.example.com'
const response = { method: 'POST', url, status: 200, body: 'created' }
const fetchArgs = ['network.fetch', url, { method: 'POST', body: 'test' }]
const source = `
  exports.probe = () => [typeof process, typeof require, typeof fetch, Date.now()]
  exports.run = (...args) => kettu.call(...args).catch(error => error.code)
`

function manifest(permissions: string[] = [], optionalPermissions: string[] = []) {
  return parseManifest(
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name: 'offline',
      extensions: {
        'sh.kettu': {
          format: 1,
          api: 1,
          script: './sh.kettu/main.js',
          permissions,
          settings: [
            { key: 'key', title: 'Key', type: 'secret' },
            { key: 'origin', title: 'Origin', type: 'url', default: url },
          ],
          views: [{ id: 'items', kind: 'list', title: 'Items' }],
        },
        [YUYU_PLUGIN_NAMESPACE]: {
          app: '>=0.3.0',
          platform: 2,
          requires: ['yuyu.manifest@1'],
          optionalPermissions,
          settings: [
            { key: 'private', title: 'Private', type: 'secret', access: 'inject', sync: false },
          ],
        },
      },
    }),
    { kettu: '0.1.83', app: '0.3.0' },
  )
}

function makeSandbox(host = true) {
  const sandbox = new PluginTestHost({ host })
  onTestFinished(() => sandbox.close())
  return sandbox
}

describe('isolated script testing', () => {
  it('can replay a legacy host without advertising new capabilities', async () => {
    const sandbox = makeSandbox()
    await sandbox.reload(manifest(), source, { legacy: true })
    expect(await sandbox.call('run', ['yuyu.api.info'])).toBe('unknown_function')
    expect(await sandbox.call('run', ['api.version'])).toBe(1)
  })

  it('refuses an undeclared view before running its handler', async () => {
    const sandbox = makeSandbox()
    await sandbox.reload(
      manifest(),
      source +
        `
        let calls = 0
        kettu.on('view.action', () => {calls++})
        exports.count = () => calls
      `,
    )
    await expect(sandbox.hook('view.action', { view: 'unlisted' })).rejects.toThrow(
      'Undeclared view',
    )
    expect(await sandbox.call('count')).toBe(0)
  })

  it('keeps the script in strict mode with an injected clock', async () => {
    const sandbox = makeSandbox()
    await sandbox.reload(
      manifest(),
      "'use strict'; exports.strict = function () {return this === undefined}",
      { now: 1234 },
    )
    expect(await sandbox.call('strict')).toBe(true)
  })

  it.each([false, true])('does not fall through to a real service (host %s)', async (host) => {
    const sandbox = makeSandbox(host)
    const entry = manifest([permission, 'sessions.start'])
    const options = { now: 1234, network: [response] }
    await sandbox.reload(entry, source, options)
    expect(await sandbox.call('probe')).toEqual(['undefined', 'undefined', 'undefined', 1234])
    expect(await sandbox.call('run', ['network.fetch', url])).toBe('network_error')
    expect(await sandbox.call('run', ['network.fetch', 'https://another.example.com/mock'])).toBe(
      'permission_denied',
    )
    expect(await sandbox.call('run', ['sessions.start', { prompt: 'test' }])).toBe('unavailable')
    expect(await sandbox.call('run', fetchArgs)).toMatchObject({ status: 200, body: 'created' })
    expect(sandbox.stats()).toMatchObject({ requests: 1, posts: 1, denied: 3 })
    await sandbox.reload(entry, source, { ...options, offline: true, agent: true })
    expect(await sandbox.call('run', fetchArgs)).toBe('network_error')
    expect(await sandbox.call('run', ['sessions.start', { prompt: 'test' }])).toMatchObject({
      agent: 'fake-agent',
      state: 'ready',
    })
  })

  it('validates sessions.start options with host rules and returns a valid session state', async () => {
    const sandbox = makeSandbox()
    await sandbox.reload(manifest(['sessions.start']), source, { agent: true })
    for (const bad of [
      { prompt: 'test', title: 'a'.repeat(121) },
      { prompt: 'test', title: '   ' },
      { prompt: 'test', unknown: true },
      { prompt: 'test', agent: 'not-an-agent' },
      { prompt: 'test', mode: 'bypassPermissions' },
      { prompt: 'test', mode: 'plan' },
      { prompt: 'test', mode: 'agent-full-access' },
      { prompt: 'test', mode: 'nonsense' },
      { prompt: 'test', agent: 'claude-code', mode: 'agent' },
    ]) {
      expect(await sandbox.call('run', ['sessions.start', bad]), JSON.stringify(bad)).toBe(
        'invalid_params',
      )
    }
    const maxTitle = 'a'.repeat(120)
    expect(
      await sandbox.call('run', [
        'sessions.start',
        { prompt: 'test', title: maxTitle, mode: 'auto' },
      ]),
    ).toMatchObject({
      agent: 'fake-agent',
      title: maxTitle,
      state: 'ready',
      doing: null,
    })
    expect(
      await sandbox.call('run', [
        'sessions.start',
        { prompt: 'test', agent: 'claude-code', mode: 'auto' },
      ]),
    ).toMatchObject({
      agent: 'claude-code',
      state: 'ready',
      doing: null,
    })
  })

  it('never expands access or replays an answer across reloads', async () => {
    const sandbox = makeSandbox()
    const initial = manifest([], [permission])
    const options = { network: [response] }
    await sandbox.reload(initial, source, options)
    await expect(sandbox.reload(manifest([permission]), source, options)).rejects.toThrow(/review/)
    await expect(
      sandbox.reload(manifest([], [permission, 'sessions.start']), source),
    ).rejects.toThrow(/review/)
    expect(await sandbox.call('run', fetchArgs)).toBe('permission_denied')
    sandbox.answerPermission(permission, true)
    expect(await sandbox.call('run', fetchArgs)).toMatchObject({ status: 200 })
    expect(await sandbox.call('run', ['yuyu.api.info'])).toMatchObject({ granted: [permission] })
    await sandbox.reload(initial, source, options)
    expect(await sandbox.call('run', fetchArgs)).toBe('permission_denied')
    sandbox.answerPermission(permission, true)
    await sandbox.reload(initial, source, options)
    expect(await sandbox.call('run', fetchArgs)).toBe('permission_denied')
  })

  it('requires an explicit custom origin even when a fixture matches the manifest default', async () => {
    const sandbox = makeSandbox()
    const entry = manifest(['network.custom'])
    const options = { network: [response] }
    await sandbox.reload(entry, source, options)
    expect(await sandbox.call('run', fetchArgs)).toBe('permission_denied')
    await sandbox.reload(entry, source, { ...options, settings: { origin: url } })
    expect(await sandbox.call('run', fetchArgs)).toMatchObject({ status: 200 })
    expect(sandbox.stats()).toMatchObject({ requests: 1, posts: 1 })
  })

  it('only decodes bounded Base64 text from a media fixture', async () => {
    const sandbox = makeSandbox()
    const malformed = JSON.parse('{"type":"Buffer","data":[1]}')
    await sandbox.reload(manifest([permission]), source, { media: [{ url, base64: malformed }] })
    expect(await sandbox.call('run', ['network.download', url])).toBe('invalid_params')
  })

  it('keeps the previous script and bounded storage if activation fails', async () => {
    const sandbox = makeSandbox()
    const entry = manifest()
    await sandbox.reload(entry, source)
    expect(await sandbox.call('run', ['storage.set', 'old', 1])).toBeNull()
    await expect(
      sandbox.reload(entry, "kettu.call('storage.delete', 'old'); throw Error('marker')"),
    ).rejects.toThrow('Script activation failed')
    expect(await sandbox.call('run', ['storage.get', 'old'])).toBe(1)
    expect(
      await sandbox.call('run', ['storage.set', 'huge', 'x'.repeat(PLUGIN_STORAGE_LIMITS.bytes)]),
    ).toBe('too_large')
    await sandbox.reload(entry, source)
    expect(await sandbox.call('run', ['storage.keys'])).toEqual(['old'])
  })

  it('isolates candidate writes and answers while retaining the previous storage snapshot', async () => {
    const sandbox = makeSandbox()
    const entry = manifest([], [permission])
    await sandbox.reload(entry, source)
    await sandbox.call('run', ['storage.set', 'saved', 1])
    sandbox.answerPermission(permission, true)
    const candidate = await sandbox.fork()
    try {
      await expect(candidate.reload(manifest([permission]), source)).rejects.toThrow(/review/)
      await candidate.reload(entry, source, { network: [response] })
      expect(await candidate.call('run', fetchArgs)).toBe('permission_denied')
      expect(await candidate.call('run', ['storage.get', 'saved'])).toBe(1)
      await candidate.call('run', ['storage.set', 'saved', 2])
    } finally {
      await candidate.close()
    }
    expect(await sandbox.call('run', ['storage.get', 'saved'])).toBe(1)
  })

  it('exposes fixture data only through declared calls and keeps diagnostics free of guest text', async () => {
    const sandbox = makeSandbox()
    const value = 'synthetic-marker'
    await sandbox.reload(
      manifest([permission]),
      source +
        `
        exports.leak = async () => {
          const data = await kettu.call('settings.secret', 'key')
          console.log(data)
          throw Error(data)
        }
        kettu.on('view.data', () => ({rows:[{id:'a'}]}))
      `,
      { secrets: { key: value, private: value }, media: [{ url, base64: 'YWJj' }] },
    )
    expect(await sandbox.call('run', ['settings.secret', 'key'])).toBe(value)
    expect(await sandbox.call('run', ['settings.secret', 'private'])).toBe('not_found')
    expect(await sandbox.call('run', ['settings.get', 'key'])).toBe('not_found')
    expect(await sandbox.call('run', ['network.download', url])).toEqual({
      status: 200,
      headers: {},
      body: '',
      file: { handle: expect.any(String), size: 3 },
    })
    await expect(sandbox.call('leak')).rejects.toThrow('Script call failed')
    await expect(sandbox.hook('view.data', { view: 'items' })).rejects.toThrow('Invalid view')
    expect(JSON.stringify(sandbox.stats())).not.toContain(value)
  })

  it('advertises only offline-supported capabilities via yuyu.api.info', async () => {
    const sandbox = makeSandbox()
    await sandbox.reload(manifest(), source)
    const info = (await sandbox.call('run', ['yuyu.api.info'])) as { capabilities: string[] }
    expect(info.capabilities).toEqual(pluginCapabilities(false))
    expect(info.capabilities).not.toContain('yuyu.profiles@1')
  })
})
