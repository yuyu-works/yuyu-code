import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

const jobPlatform = {
  platform: 2,
  requires: ['yuyu.pages@1', 'yuyu.profiles@1', 'yuyu.jobs@1'],
  app: '>=0.3.0',
  permissions: ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit'],
  pages: [{ id: 'studio', title: 'Studio' }],
  profiles: [
    {
      id: 'images',
      kind: 'endpoint',
      auth: 'bearer',
      secret: { key: 'key', type: 'secret', title: 'Key', access: 'inject', sync: false },
      operations: [
        {
          id: 'create',
          method: 'POST',
          path: 'images',
          body: 'json',
          parameters: {
            prompt: { from: 'request.prompt' },
            n: { from: 'request.count', minimum: 1, maximum: 4, default: 1 },
          },
          result: { kind: 'json', each: 'data[]', firstOf: [{ field: 'b64', as: 'base64' }] },
        },
      ],
    },
  ],
}

async function makeProject(
  source: string,
  tests: unknown,
  platform: object = {},
  kettu: object = {},
) {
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
        ...kettu,
      },
      'com.anzhiyu.yuyucode': {
        platform: 2,
        requires: ['yuyu.manifest@1'],
        app: '>=0.3.0',
        ...platform,
      },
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

  it('sends a paid job once, from a page action the user confirmed', async () => {
    const wasm = await wasmPromise
    const submit = (values: object, notice: string, restart = false) => ({
      event: 'yuyu.page.action',
      payload: { page: 'studio', action: 'draw', values },
      keys: ['notice'],
      expect: { notice },
      restart,
    })
    const shown = (text: string, restart = false) => ({
      event: 'yuyu.page.data',
      payload: { page: 'studio' },
      keys: ['body'],
      expect: { body: [{ type: 'text', text }] },
      restart,
    })
    const { dir, prepared } = await makeProject(
      `
        const submit = (request: Record<string, unknown>) =>
          kettu
            .call('yuyu.jobs.submit', { profile: 'mine', revision: 1, operation: 'create', request })
            .then(({ state }) => state, ({ code }) => code)
        kettu.on('yuyu.page.action', async ({ values }) => ({ notice: await submit(values) }))
        kettu.on('yuyu.page.data', async () => {
          const early = await submit({ prompt: 'A cat' })
          const { jobs } = await kettu.call('yuyu.jobs.list')
          const text = [early, ...jobs.map((job) => job.state + ' ' + job.items.length)].join(', ')
          return { body: [{ type: 'text', text }] }
        })
      `,
      [
        {
          fixtures: {
            now: 1_700_000_000_000,
            profiles: [{ id: 'mine', label: 'Mine', model: 'image-1' }],
            jobs: [
              { consent: 'confirm' },
              { consent: 'decline' },
              { consent: 'confirm', pending: true },
              {},
            ],
          },
          steps: [
            submit({ prompt: 'A cat', style: 'oil' }, 'invalid_params'),
            submit({ prompt: 'A cat', count: 2 }, 'awaitingConsent'),
            shown('permission_denied, succeeded 2'),
            submit({ prompt: 'A dog' }, 'awaitingConsent'),
            submit({ prompt: 'A fox' }, 'awaitingConsent'),
            shown('permission_denied, submitting 0, declined 0, succeeded 2'),
            submit({ prompt: 'A hen' }, 'awaitingConsent', true),
            submit({ prompt: 'A hen' }, 'busy'),
            shown('permission_denied, awaitingConsent 0, unknown 0, declined 0, succeeded 2'),
          ],
          posts: 2,
          requests: 2,
        },
      ],
      jobPlatform,
    )
    await expect(replay(dir, prepared, wasm, true)).resolves.toBeUndefined()
  })

  it.each([false, true])('plays the sample that asks for images (host %s)', async (validate) => {
    const dir = await mkdtemp(join(tmpdir(), 'plugin-replay-'))
    dirs.push(dir)
    await cp(join(api, 'compat/trial/reference-images'), dir, { recursive: true })
    await writeFile(join(dir, 'LICENSE'), 'MIT')
    const prepared = await prepare(dir, api)
    await expect(replay(dir, prepared, await wasmPromise, validate)).resolves.toBeUndefined()
  })

  it('gives the reasons the app does for images it does not take', async () => {
    const wasm = await wasmPromise
    const pick = {
      event: 'yuyu.page.action',
      payload: { page: 'studio', action: 'add' },
      keys: [],
      expect: {},
    }
    const { dir, prepared } = await makeProject(
      `
        const reasons: string[] = []
        kettu.on('yuyu.page.action', async () => {
          await kettu.call('yuyu.files.pick', { accept: ['image/png'] })
          return {}
        })
        kettu.on('yuyu.page.result', (result) => {
          reasons.push(result.outcome === 'failed' ? result.failureCode : result.outcome)
        })
        kettu.on('yuyu.page.data', () => ({ body: [{ type: 'text', text: reasons.join() }] }))
      `,
      [
        {
          fixtures: {
            picks: [
              { images: [{ width: 8064, height: 6048 }] },
              { images: [{ bytes: 21 * 1024 * 1024 }] },
              { images: [{ mime: 'image/webp' }] },
            ],
          },
          steps: [
            pick,
            pick,
            pick,
            {
              event: 'yuyu.page.data',
              payload: { page: 'studio' },
              keys: ['body'],
              expect: { body: [{ type: 'text', text: 'too_large,too_large,unsupported_type' }] },
            },
          ],
          posts: 0,
          requests: 0,
        },
      ],
      {
        requires: ['yuyu.pages@1', 'yuyu.files@1'],
        permissions: ['yuyu.pages', 'yuyu.files.pick'],
        pages: [{ id: 'studio', title: 'Studio' }],
      },
    )
    await expect(replay(dir, prepared, wasm, true)).resolves.toBeUndefined()
  })

  it('calls a tool with the arguments it declares', async () => {
    const wasm = await wasmPromise
    const add = (payload: object, expect: object) => ({
      posts: 0,
      requests: 0,
      steps: [{ tool: 'add_idea', payload, keys: Object.keys(expect), expect }],
    })
    const { dir, prepared } = await makeProject(
      `
        exports.add_idea = ({ text, tidy }: { text: string; tidy?: boolean }) =>
          tidy ? { kept: text.trim() } : 'Kept ' + text
      `,
      [
        add({ text: 'a cat' }, { text: 'Kept a cat' }),
        add({ text: ' a cat ', tidy: true }, { kept: 'a cat' }),
      ],
      {},
      {
        permissions: ['tools'],
        tools: [
          {
            name: 'add_idea',
            description: 'Keeps an idea.',
            inputSchema: {
              type: 'object',
              properties: { text: { type: 'string' }, tidy: { type: 'boolean' } },
              required: ['text'],
            },
          },
        ],
      },
    )
    await expect(replay(dir, prepared, wasm, true)).resolves.toBeUndefined()

    await writeFile(join(dir, 'tests.json'), JSON.stringify([add({ words: 'a cat' }, {})]))
    await expect(replay(dir, prepared, wasm, true)).rejects.toThrow(
      'tests.json case 1: Unknown argument "words".',
    )
  })

  it('names what is wrong with a page before it is packed', async () => {
    const wasm = await wasmPromise
    const { prepared } = await makeProject(
      `
        kettu.on('view.data', () => ({ rows: [] }))
        kettu.on('yuyu.page.data', () => ({ body: [{ type: 'text', style: {} }] } as any))
      `,
      [],
      jobPlatform,
    )
    const host = new PluginTestHost({ host: true, wasm })
    try {
      await expect(preview(host, prepared, {})).rejects.toThrow(
        'yuyu.page.data: body[0].style is not allowed.',
      )
    } finally {
      await host.close()
    }
  })
})
