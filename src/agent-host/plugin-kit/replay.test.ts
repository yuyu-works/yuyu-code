import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PluginTestHost } from '../../plugin-host/testing/host'
import { prepare } from './package'
import { preview, replay } from './replay'

const api = resolve('packages/plugin-api')
const wasmPath = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
const wasmPromise = readFile(wasmPath).then((bytes) => new Uint8Array(bytes))

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeProject(source: string, tests: unknown) {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-replay-'))
  dirs.push(dir)
  const manifest = {
    $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
    name: 'replay-fixture',
    version: '1.0.0',
    extensions: {
      'sh.kettu': {
        format: 1,
        script: './sh.kettu/main.js',
        api: 1,
        views: [{ id: 'items', kind: 'list', title: 'Items' }],
      },
      'com.anzhiyu.yuyucode': { platform: 2, requires: ['yuyu.manifest@1'], app: '>=0.3.0' },
    },
  }
  await writeFile(join(dir, 'plugin.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'LICENSE'), 'MIT')
  await writeFile(join(dir, 'main.ts'), source)
  await writeFile(join(dir, 'tests.json'), JSON.stringify(tests))
  await mkdir(join(dir, 'sh.kettu'))
  const prepared = await prepare(dir, api, '0.3.0')
  return { dir, prepared }
}

const actionPayload = { view: 'items', params: {}, action: 'save', locale: 'en' }
const dataPayload = { view: 'items', params: {}, locale: 'en' }

describe('plugin kit replay', () => {
  it.each([false, true])(
    'allows a void view.action handler when expecting empty fields (host %s)',
    async (validate) => {
      const wasm = await wasmPromise
      const { dir, prepared } = await makeProject("kettu.on('view.action', () => {})", [
        {
          steps: [{ event: 'view.action', payload: actionPayload, keys: [], expect: {} }],
          posts: 0,
          requests: 0,
        },
      ])
      await expect(replay(dir, prepared, wasm, validate)).resolves.toBeUndefined()
    },
  )

  it.each([false, true])(
    'uses the first non-nullish reply when earlier listeners return undefined (host %s)',
    async (validate) => {
      const wasm = await wasmPromise
      const { dir, prepared } = await makeProject(
        `
          kettu.on('view.action', () => undefined)
          kettu.on('view.action', () => ({ notice: 'Saved' }))
          kettu.on('view.action', () => ({ notice: 'Later' }))
          kettu.on('view.data', () => undefined)
          kettu.on('view.data', () => ({ rows: [{ id: 'a', title: 'Alpha' }] }))
        `,
        [
          {
            steps: [
              {
                event: 'view.action',
                payload: actionPayload,
                keys: ['notice'],
                expect: { notice: 'Saved' },
              },
              {
                event: 'view.data',
                payload: dataPayload,
                keys: ['rows'],
                expect: { rows: [{ id: 'a', title: 'Alpha' }] },
              },
            ],
            posts: 0,
            requests: 0,
          },
        ],
      )
      await expect(replay(dir, prepared, wasm, validate)).resolves.toBeUndefined()
    },
  )

  it('still rejects unexpected fields, empty view.data, non-objects and unhandled actions', async () => {
    const wasm = await wasmPromise
    const extra = await makeProject(
      "kettu.on('view.action', () => ({ notice: 'Saved', extra: true } as any))",
      [
        {
          steps: [
            {
              event: 'view.action',
              payload: actionPayload,
              keys: ['notice'],
              expect: { notice: 'Saved' },
            },
          ],
          posts: 0,
          requests: 0,
        },
      ],
    )
    await expect(replay(extra.dir, extra.prepared, wasm, false)).rejects.toThrow(
      'Unexpected result fields.',
    )

    const missing = await makeProject("kettu.on('view.action', () => {})", [
      {
        steps: [
          {
            event: 'view.action',
            payload: actionPayload,
            keys: ['notice'],
            expect: { notice: 'Saved' },
          },
        ],
        posts: 0,
        requests: 0,
      },
    ])
    await expect(replay(missing.dir, missing.prepared, wasm, false)).rejects.toThrow(
      'Unexpected result fields.',
    )

    const nonObject = await makeProject("kettu.on('view.action', () => 'bad' as any)", [
      {
        steps: [{ event: 'view.action', payload: actionPayload, keys: [], expect: {} }],
        posts: 0,
        requests: 0,
      },
    ])
    await expect(replay(nonObject.dir, nonObject.prepared, wasm, false)).rejects.toThrow(
      'Unexpected result fields.',
    )
    await expect(replay(nonObject.dir, nonObject.prepared, wasm, true)).rejects.toThrow(
      'tests.json case 1:',
    )

    const emptyData = await makeProject("kettu.on('view.data', () => {})", [
      {
        steps: [{ event: 'view.data', payload: dataPayload, keys: [], expect: {} }],
        posts: 0,
        requests: 0,
      },
    ])
    await expect(replay(emptyData.dir, emptyData.prepared, wasm, false)).rejects.toThrow(
      'Unexpected result fields.',
    )

    const noListener = await makeProject('const ready = true; void ready', [
      {
        steps: [{ event: 'view.action', payload: actionPayload, keys: [], expect: {} }],
        posts: 0,
        requests: 0,
      },
    ])
    await expect(replay(noListener.dir, noListener.prepared, wasm, false)).rejects.toThrow(
      'Unexpected result fields.',
    )
    await expect(replay(noListener.dir, noListener.prepared, wasm, true)).rejects.toThrow(
      'tests.json case 1:',
    )
  })

  it('checks appearance on the first non-nullish view.data answer in preview', async () => {
    const wasm = await wasmPromise
    const { prepared } = await makeProject(
      `
        kettu.on('view.data', () => undefined)
        kettu.on('view.data', () => ({ rows: [{ id: 'a', title: 'Alpha', style: {} }] } as any))
      `,
      [],
    )
    const host = new PluginTestHost({ host: true, wasm })
    try {
      await expect(preview(host, prepared, {})).rejects.toThrow(
        'view.data: use host fields and semantic tones.',
      )
    } finally {
      await host.close()
    }
  })
})
