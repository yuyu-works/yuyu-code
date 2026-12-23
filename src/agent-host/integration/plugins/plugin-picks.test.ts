// Choosing images for a plugin's page in a whole agent host with real scripts, from the press of a
// button to the thumbnail. The test answers in main's place, which has the picker and the decoder.

import { cp, mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginPageResultEvent, PluginPickAnswer } from '@shared/plugin-files'
import { MEDIA_LIMITS, type MediaRef } from '@shared/plugin-media'
import type { PageMediaPicker, PluginPageResult } from '@shared/plugin-pages'
import { startTestHost, TestPort, type TestHost } from '../../testing/harness'
import { tempFolder } from '../../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const SAMPLE = path.resolve('packages/plugin-api/compat/trial/reference-images')
const WINDOW = 7
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const THUMBNAIL = Buffer.from('a thumbnail')
const FILE_NAME = 'our-holiday'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

/** A plugin whose page runs any call it is told to, and which logs all that its script hears. */
async function probe(name: string): Promise<string> {
  const folder = path.join(await tempFolder('kettu-picks-probe-'), name)
  await mkdir(path.join(folder, 'sh.kettu'), { recursive: true })
  await writeFile(
    path.join(folder, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name,
      extensions: {
        'sh.kettu': {
          format: 1,
          script: './sh.kettu/main.js',
          api: 1,
          actions: [{ id: 'look', title: 'Look' }],
        },
        'com.anzhiyu.yuyucode': {
          app: '*',
          platform: 2,
          requires: ['yuyu.pages@1'],
          optional: ['yuyu.files@1', 'yuyu.media@1'],
          permissions: ['yuyu.pages'],
          optionalPermissions: ['yuyu.files.pick'],
          pages: [{ id: 'probe', title: 'Probe' }],
        },
      },
    }),
  )
  await writeFile(
    path.join(folder, 'sh.kettu/main.js'),
    `
      const heard = (what, value) => console.log(JSON.stringify([what, value]))
      const run = (what, call, input) =>
        kettu.call(call, input).then(
          (value) => heard(what, value),
          (error) => heard(what, error.code),
        )
      const look = async () => {
        heard('capabilities', (await kettu.call('yuyu.api.info')).capabilities)
        await run('outside a press', 'yuyu.files.pick')
      }
      kettu.on('action.run', look)
      kettu.on('yuyu.page.data', async () => {
        await look()
        return {
          body: [
            {
              type: 'form',
              children: [{ type: 'textArea', id: 'call', label: 'Call' }],
              submit: { type: 'button', action: 'run', label: 'Run' },
            },
          ],
        }
      })
      const closed = new Set()
      kettu.on('yuyu.page.closed', ({ instance }) => closed.add(instance))
      kettu.on('yuyu.page.action', async ({ instance, values }) => {
        const [call, input, late] = JSON.parse(values.call)
        // What follows a call of the host is still part of the action, and after a timer it is not.
        while (late && !closed.has(instance)) await kettu.call('yuyu.api.info')
        await run(call, call, input)
        setTimeout(() => run('in a timer', 'yuyu.files.pick'), 0)
      })
      kettu.on('yuyu.page.result', async (result) => {
        await new Promise((done) => setTimeout(done, 50))
        heard('result', result)
      })
    `,
  )
  return folder
}

async function start(isDesktopApp = true) {
  const host = await startTestHost({ isDesktopApp, appVersion: '999.0.0', pluginHost: true })
  hosts.push(host)
  const connect = (windowId: number) => {
    const port = new TestPort()
    host.host.connect(port, null, null, windowId)
    return port
  }
  const window = connect(WINDOW)

  // The images the user may choose, as many as a plugin may hold.
  const pictures = await realpath(await tempFolder('kettu-picks-'))
  const images = Array.from({ length: MEDIA_LIMITS.items }, (_, index) =>
    path.join(pictures, `${FILE_NAME}-${index}.png`),
  )
  await Promise.all(images.map((file) => writeFile(file, PIXEL)))

  const sent = <T extends (typeof host.sent)[number]['type']>(type: T) =>
    host.sent.filter((m): m is Extract<typeof m, { type: T }> => m.type === type)
  // Main's decoder, which takes every image here.
  let decoded = 0
  const decoder = setInterval(() => {
    for (const { id, bytes: data } of sent('host:plugin-media-parse').slice(decoded)) {
      decoded++
      const image = { mime: 'image/png' as const, width: 1, height: 1 }
      host.host.mediaParser.finish(id, { ...image, data, thumbnail: new Uint8Array(THUMBNAIL) })
    }
  }, 5)
  const { stop } = host
  host.stop = () => {
    clearInterval(decoder)
    return stop()
  }

  const install = async (folder: string): Promise<string> => {
    const source = { kind: 'local' as const, path: folder }
    const plan = await window.request('plugins.inspect', { source, platform: 2 })
    expect(plan.blocked).toBeNull()
    return (await window.request('plugins.install', { token: plan.token })).id
  }

  const open = async (pluginId: string, pageId = 'probe') => {
    const page = { pluginId, pageId, widthClass: 'wide' as const }
    let drawn = await window.request('plugins.pageData', page)
    const { instance } = drawn
    const read = async () => {
      drawn = await window.request('plugins.pageData', { ...page, instance })
      return drawn.result
    }
    const press = async (action: string, values: Record<string, unknown> = {}) => {
      const { revision } = drawn
      const input = { pluginId, instance, revision, action, values }
      return (await window.request('plugins.pageAction', input)).result
    }
    return {
      instance,
      first: drawn.result,
      read,
      press,
      /** Presses the probe's button, for one call in that action, or `late` once the page closed. */
      run: (call: string, input: Record<string, unknown> = {}, late = false) =>
        press('run', { call: JSON.stringify([call, input, late]) }),
      shown: (ref: string, port = window) =>
        port.request('plugins.pageMedia', { pluginId, instance, ref }),
      /** The user takes images off the page. */
      remove: (refs: string[], port = window) =>
        port.request('plugins.pageMediaRelease', { pluginId, instance, refs }),
      close: () => window.request('plugins.pageClose', { pluginId, instance }),
    }
  }

  const asks = () =>
    window.events.flatMap((event) => (event.type === 'plugins.permissionAsked' ? [event.ask] : []))
  let decided = 0
  /** The user's answer to the next prompt. */
  const decide = async (allow: boolean) => {
    await window.until(() => asks().length > decided)
    const { requestId, permission } = asks()[decided++]!
    await window.request('plugins.answerPermission', { requestId, allow })
    return permission
  }

  const pickers = () => sent('host:plugin-files-pick')
  let opened = 0
  /** Main's part for the next picker: it opens, and waits for the user. */
  const picker = async () => {
    await vi.waitFor(() => expect(pickers().length).toBeGreaterThan(opened), 5_000)
    const request = pickers()[opened++]!
    const answer = (value: PluginPickAnswer) => host.host.pluginFilePicks.answer(request.id, value)
    answer({ state: 'opened' })
    return {
      request,
      cancel: () => answer({ state: 'cancelled' }),
      choose: (...paths: string[]) => answer({ state: 'chosen', paths }),
    }
  }

  /** What the script of a plugin heard under a name, oldest first. */
  const heard = (pluginId: string, what: string): unknown[] =>
    host.pluginLogs.flatMap((line) => {
      const text = line.startsWith(`${pluginId} `) ? line.slice(line.indexOf('[')) : ''
      if (!text.startsWith('["')) return []
      const [name, value] = JSON.parse(text) as [string, unknown]
      return name === what ? [value] : []
    })
  const next = async <T>(pluginId: string, what: string, count: number): Promise<T> => {
    await vi.waitFor(() => expect(heard(pluginId, what)).toHaveLength(count), 5_000)
    return heard(pluginId, what).at(-1) as T
  }
  return {
    host,
    window,
    images,
    /** From here on main's decoder answers nothing, so an import does not get to its end. */
    hold: () => clearInterval(decoder),
    connect,
    sent,
    install,
    open,
    asks,
    decide,
    pickers,
    picker,
    heard,
    next,
  }
}

interface Items {
  items: MediaRef[]
}
type Accepted = Extract<PluginPageResultEvent, { outcome: 'accepted' }>

it('puts the images the user chose on the page of the sample plugin', async () => {
  // The kit has the script beside the manifest, where an installed plugin has it in its folder.
  const folder = path.join(await tempFolder('kettu-picks-sample-'), 'sample')
  await cp(SAMPLE, folder, { recursive: true })
  await mkdir(path.join(folder, 'sh.kettu'))
  await rename(path.join(folder, 'main.js'), path.join(folder, 'sh.kettu/main.js'))

  const host = await start()
  const { window, images } = host
  const elsewhere = host.connect(8)
  const page = await host.open(await host.install(folder), 'references')
  const strip = (result: PluginPageResult): PageMediaPicker => {
    const [form] = result.ok ? result.data.body : []
    const [node] = form?.type === 'form' ? form.children : []
    if (node?.type !== 'mediaPicker') throw new Error('The page has no picker')
    return node
  }
  expect(strip(page.first).items).toEqual([])

  const adding = page.press('add')
  expect(await host.decide(true)).toBe('yuyu.files.pick')
  const picker = await host.picker()
  expect(await adding).toEqual({ ok: true, value: {} })
  picker.choose(images[0]!, images[1]!)
  // The page is told once its script can name the images, and only then has to be read.
  const progress = (port = window) =>
    port.events.filter((event) => event.type === 'plugins.pagePick')
  await window.until(() => progress().length === 2)
  const { instance } = page
  const from = { type: 'plugins.pagePick', pluginId: expect.any(String), instance, action: 'add' }
  expect(progress()).toEqual([
    { ...from, state: 'importing', count: 2 },
    { ...from, state: 'done' },
  ])
  expect(progress(elsewhere)).toEqual([])
  const { items } = strip(await page.read())
  expect(items).toMatchObject([
    { width: 1, height: 1, alt: 'Reference 1' },
    { width: 1, height: 1, alt: 'Reference 2' },
  ])
  expect(await page.shown(items[0]!.ref)).toEqual({
    dataUrl: `data:image/webp;base64,${THUMBNAIL.toString('base64')}`,
  })
  // One the user takes off the page goes at once, and the script draws the page without it.
  expect(await page.remove([items[0]!.ref, 'pm_0123456789abcdef'])).toEqual({ released: 1 })
  expect(await page.shown(items[0]!.ref)).toBeNull()
  expect(strip(await page.read()).items).toEqual([{ ...items[1], alt: 'Reference 1' }])
  expect(await page.press('use', { images: [items[1]!.ref] })).toMatchObject({
    ok: true,
    value: { notice: `Images: 1, bytes: ${PIXEL.length}` },
  })
})

it('asks only for a press on a page, and tells the script no path, name or image', async () => {
  const { window, images, install, open, asks, decide, pickers, picker, heard, next } =
    await start()
  const plugin = await install(await probe('one'))
  const page = await open(plugin)
  expect(heard(plugin, 'capabilities')).toEqual([
    expect.arrayContaining(['yuyu.files@1', 'yuyu.media@1']),
  ])
  expect(heard(plugin, 'outside a press')).toEqual(['permission_denied'])

  // The user says no, and nothing opens.
  void page.run('yuyu.files.pick')
  await decide(false)
  expect(await next(plugin, 'yuyu.files.pick', 1)).toBe('permission_denied')
  expect(await next(plugin, 'in a timer', 1)).toBe('permission_denied')
  expect(asks()).toHaveLength(1)
  expect(pickers()).toEqual([])

  void page.run('yuyu.files.pick', { accept: ['image/png'] })
  await decide(true)
  const first = await picker()
  expect(first.request).toEqual({
    type: 'host:plugin-files-pick',
    id: expect.any(String),
    windowId: WINDOW,
    title: 'one',
    accept: ['image/png'],
    maxItems: 1,
  })
  const { pending } = await next<{ pending: string }>(plugin, 'yuyu.files.pick', 2)
  // Allowed by now, and still not outside a press.
  expect(await next(plugin, 'in a timer', 2)).toBe('permission_denied')
  first.choose(images[0]!)
  // The window hears that it is over once the script is done with the images, and not before.
  await window.until(() =>
    window.events.some((event) => event.type === 'plugins.pagePick' && event.state === 'done'),
  )
  expect(heard(plugin, 'result')).toHaveLength(1)
  const { instance } = page
  expect(await next(plugin, 'result', 1)).toEqual({
    instance,
    pending,
    outcome: 'accepted',
    value: {
      items: [
        {
          ref: expect.stringMatching(/^pm_/),
          mime: 'image/png',
          width: 1,
          height: 1,
          bytes: PIXEL.length,
          expiresAt: expect.any(Number),
        },
      ],
    },
  })

  void page.run('yuyu.files.pick')
  const second = await picker()
  second.cancel()
  const cancelled = { instance, pending: second.request.id, outcome: 'declined' }
  expect(await next(plugin, 'result', 2)).toEqual(cancelled)

  const all = hosts[0]!.pluginLogs.join('\n')
  for (const secret of [FILE_NAME, path.dirname(images[0]!), PIXEL.toString('base64')])
    expect(all).not.toContain(secret)
})

it('gives images to no other plugin, page or window, and to no one once the page closed', async () => {
  const { images, connect, sent, install, open, decide, picker, heard, next } = await start()
  const one = await install(await probe('one'))
  const two = await install(await probe('two'))
  const page = await open(one)
  const beside = await open(one)
  const other = await open(two)
  // Both plugins may have images chosen, so that only whose the image is decides below.
  void other.run('yuyu.files.pick')
  await decide(true)
  ;(await picker()).cancel()
  void page.run('yuyu.files.pick')
  await decide(true)
  ;(await picker()).choose(images[0]!)
  const { ref } = (await next<Accepted>(one, 'result', 1)).value.items[0]!

  await other.run('yuyu.media.describe', { refs: [ref] })
  await other.run('yuyu.media.release', { refs: [ref] })
  expect(heard(two, 'yuyu.media.describe')).toEqual([{ items: [] }])
  expect(heard(two, 'yuyu.media.release')).toEqual([{ released: 0 }])
  await beside.run('yuyu.media.describe', { refs: [ref] })
  expect(heard(one, 'yuyu.media.describe')).toEqual([{ items: [] }])
  const elsewhere = connect(8)
  for (const shown of [other.shown(ref), beside.shown(ref), page.shown(ref, elsewhere)])
    expect(await shown).toBeNull()
  for (const removed of [other.remove([ref]), beside.remove([ref]), page.remove([ref], elsewhere)])
    expect(await removed).toEqual({ released: 0 })
  await page.run('yuyu.media.describe', { refs: [ref] })
  expect(heard(one, 'yuyu.media.describe').at(-1)).toMatchObject({ items: [{ ref }] })

  // The page closes with a picker open, which only the user can close.
  void page.run('yuyu.files.pick')
  const late = await picker()
  await next(one, 'yuyu.files.pick', 2)
  await page.close()
  late.choose(images[1]!, images[2]!)
  expect(await page.shown(ref)).toBeNull()
  // The next choice in this window ends after what came of the late one would have.
  void other.run('yuyu.files.pick')
  ;(await picker()).choose(images[0]!)
  await next(two, 'result', 2)
  expect(sent('host:plugin-media-parse')).toHaveLength(2)
  expect(heard(one, 'result')).toHaveLength(1)
})

it('asks nothing for an action whose page has closed, though another page is open', async () => {
  const { install, open, asks, decide, pickers, picker, next } = await start()
  const plugin = await install(await probe('one'))
  const beside = await open(plugin)
  const closing = async () => {
    const page = await open(plugin)
    void page.run('yuyu.files.pick', {}, true)
    await page.close()
  }
  await closing()
  expect(await next(plugin, 'yuyu.files.pick', 1)).toBe('permission_denied')
  expect(asks()).toEqual([])

  // The permission is held from here on, so that a picker is all there is to ask for.
  void beside.run('yuyu.files.pick')
  await decide(true)
  ;(await picker()).cancel()
  await next(plugin, 'result', 1)
  await closing()
  expect(await next(plugin, 'yuyu.files.pick', 3)).toBe('permission_denied')
  expect(pickers()).toHaveLength(1)
})

it('opens no picker when the page closed before its user allowed the permission', async () => {
  const { window, install, open, asks, decide, pickers, next } = await start()
  const plugin = await install(await probe('one'))
  await open(plugin)
  const page = await open(plugin)
  void page.run('yuyu.files.pick')
  await window.until(() => asks().length === 1)
  await page.close()
  await decide(true)
  expect(await next(plugin, 'yuyu.files.pick', 1)).toBe('permission_denied')
  expect(pickers()).toEqual([])
})

it('lets go of all images when a plugin is loaded again', async () => {
  const { window, images, install, open, decide, picker, next } = await start()
  const plugin = await install(await probe('one'))
  const choose = async (count: number) => {
    const page = await open(plugin)
    void page.run('yuyu.files.pick', { multiple: true })
    await decide(true)
    ;(await picker()).choose(...images)
    const { outcome, ...rest } = await next<Accepted>(plugin, 'result', count)
    expect(outcome).toBe('accepted')
    expect(rest.value.items).toHaveLength(MEDIA_LIMITS.items)
    return { page, refs: rest.value.items.map((item) => item.ref) }
  }
  const { page, refs } = await choose(1)
  // As many as a plugin may hold: no picker opens for one more.
  await page.run('yuyu.files.pick')
  expect(await next(plugin, 'yuyu.files.pick', 2)).toBe('busy')

  await window.request('plugins.reload', { pluginId: plugin })
  const again = await choose(2)
  await again.page.run('yuyu.media.describe', { refs })
  expect(await next<Items>(plugin, 'yuyu.media.describe', 1)).toEqual({ items: [] })
})

it('tells a window of no failure when it turns a plugin off with images on their way', async () => {
  const { window, images, hold, sent, install, open, decide, picker } = await start()
  const plugin = await install(await probe('one'))
  const page = await open(plugin)
  const states = () =>
    window.events.flatMap((event) => (event.type === 'plugins.pagePick' ? [event.state] : []))
  hold()
  void page.run('yuyu.files.pick')
  await decide(true)
  ;(await picker()).choose(images[0]!)
  await vi.waitFor(() => expect(sent('host:plugin-media-parse')).toHaveLength(1), 5_000)
  await window.request('plugins.setEnabled', { pluginId: plugin, enabled: false })
  await window.until(() => states().includes('done'))
  expect(states()).toEqual(['importing', 'done'])
})

it('names no capability and asks nothing on a host without the desktop app', async () => {
  const { window, install, asks, pickers, heard } = await start(false)
  const plugin = await install(await probe('one'))
  await window.request('plugins.actionRun', { pluginId: plugin, actionId: 'look' })
  const [capabilities] = heard(plugin, 'capabilities')
  expect(capabilities).toContain('yuyu.manifest@1')
  expect(capabilities).not.toContain('yuyu.files@1')
  expect(capabilities).not.toContain('yuyu.media@1')
  expect(heard(plugin, 'outside a press')).toEqual(['permission_denied'])
  expect(asks()).toEqual([])
  expect(pickers()).toEqual([])
})
