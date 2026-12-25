import { isDeepStrictEqual } from 'node:util'
import type { TestScenario } from '../../../packages/plugin-api/testing-fixtures'
import { isPluginViewIcon } from '@shared/plugin-views'
import { InvalidReply, PluginTestHost, type TestFixtures } from '../../plugin-host/testing/host'
import { checkToolArguments } from '../plugin-runtime/tools'
import { pickHookAnswer } from '../plugin-runtime/views'
import type { PluginManifest } from '../plugins/manifest'
import { isRecord } from '../plugins/platform-fields'
import { KitError } from './compiler'
import { readInput } from './package'

interface Script {
  manifest: PluginManifest
  source: string
}

export function checkAppearance(value: unknown, depth = 0) {
  if (depth > 8) throw new KitError('view.data: flatten deeply nested content.')
  if (Array.isArray(value)) {
    for (const item of value) checkAppearance(item, depth + 1)
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (
        [
          'style',
          'css',
          'className',
          'color',
          'font',
          'fontSize',
          'html',
          'svg',
          'component',
        ].includes(key)
      )
        throw new KitError('view.data: use host fields and semantic tones.')
      if (key === 'icon' && !isPluginViewIcon(child))
        throw new KitError('view.data: use a supported icon.')
      if (key === 'image' && (typeof value.alt !== 'string' || !value.alt.trim()))
        throw new KitError('view.data: supply alternative text.')
      checkAppearance(child, depth + 1)
    }
  }
}

export async function preview(host: PluginTestHost, script: Script, fixtures: TestFixtures) {
  await host.reload(script.manifest, script.source, fixtures)
  const views = script.manifest.kettu?.views ?? []
  for (const { id: view } of views) {
    const reply = await host
      .hook('view.data', {
        view,
        params: {},
        locale: fixtures.locale ?? 'en',
      })
      .catch(() => {
        throw new KitError('view.data: check the declared kind, labels and host limits.')
      })
    if (reply.errors.length) throw new KitError('view.data failed. Check the view handler.')
    const picked = pickHookAnswer('view.data', reply.answers)
    if (!picked.ok) throw new KitError('view.data failed. Check the view handler.')
    checkAppearance(picked.value)
  }
  const pages = (script.manifest.platform?.pages ?? []).map(({ id }) => id)
  for (const page of pages) {
    const reply = await host.hook('yuyu.page.data', { page }).catch((error: unknown) => {
      if (error instanceof InvalidReply) throw new KitError(error.message)
    })
    if (!reply || reply.errors.length || !pickHookAnswer('yuyu.page.data', reply.answers).ok)
      throw new KitError('yuyu.page.data failed. Check the page handler.')
  }
  return { views: views.map(({ id, kind }) => ({ id, kind })), pages, ...host.stats() }
}

/** What a step gets: a hook's answer, or a tool's as an agent calls it, with a text one as `text`. */
async function answer(
  host: PluginTestHost,
  { kettu }: PluginManifest,
  { event, tool, payload }: TestScenario['steps'][number],
) {
  if (tool === undefined) {
    const { answers, errors } = await host.hook(event, payload)
    // Told only: the app reads nothing of what its listeners return.
    if (event === 'yuyu.page.closed' && answers.length && !errors.length) return {}
    const picked = pickHookAnswer(event, answers)
    if (errors.length || !picked.ok) throw new KitError('Unexpected result fields.')
    return picked.value ?? {}
  }
  const declared = kettu?.tools.find(({ name }) => name === tool)
  if (!declared) throw new KitError('Name a tool of the manifest.')
  const input = checkToolArguments(declared.inputSchema, payload)
  if ('error' in input) throw new KitError(input.error)
  const value = await host.call(tool, [input.value])
  return typeof value === 'string' ? { text: value } : value
}

/** Only test mode reads fixtures. A watched project cannot answer a permission question. */
export async function replay(
  dir: string,
  script: Script,
  wasm: Uint8Array<ArrayBuffer>,
  validate: boolean,
) {
  const cases: TestScenario[] = JSON.parse((await readInput(dir, 'tests.json')).toString('utf8'))
  if (!Array.isArray(cases) || !cases.length)
    throw new KitError('tests.json: expected a non-empty list.')
  for (const [i, scenario] of cases.entries()) {
    const host = new PluginTestHost({ host: validate, wasm })
    try {
      await host.reload(script.manifest, script.source, scenario.fixtures)
      if (!Array.isArray(scenario.steps) || !scenario.steps.length)
        throw new KitError('Missing steps.')
      for (const step of scenario.steps) {
        if (step.restart) await host.reload(script.manifest, script.source, scenario.fixtures)
        if (step.permission)
          host.answerPermission(step.permission.name, step.permission.allow === true)
        const value = await answer(host, script.manifest, step)
        if (
          !isRecord(value) ||
          !Array.isArray(step.keys) ||
          !isRecord(step.expect) ||
          !isDeepStrictEqual(Object.keys(value).sort(), [...step.keys].sort()) ||
          Object.entries(step.expect).some(
            ([key, expected]) =>
              !Object.hasOwn(value, key) || !isDeepStrictEqual(value[key], expected),
          )
        )
          throw new KitError('Unexpected result fields.')
        if (step.event === 'view.data') checkAppearance(value)
      }
      const stats = host.stats()
      if (stats.posts !== scenario.posts || stats.requests !== scenario.requests)
        throw new KitError('Unexpected request count.')
      console.log(JSON.stringify({ scenario: i + 1, ...stats }))
    } catch (error) {
      throw new KitError(
        'tests.json case ' +
          (i + 1) +
          ': ' +
          (error instanceof KitError || error instanceof InvalidReply
            ? error.message
            : 'Check fixtures and listeners.'),
      )
    } finally {
      await host.close()
    }
  }
}
