// A model's details come from its preset and from the provider's listing. Where the two disagree,
// each start and each test would change the stored provider, which sync takes for a change.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { knownContextWindow } from '@shared/yuyu/model-contexts'
import { ProviderLibrary } from './library'
import { loadBundledProviderManifest, presetModelsToProviderModels } from './manifest'

const folders: string[] = []

afterEach(async () => {
  for (const dir of folders.splice(0)) await rm(dir, { recursive: true, force: true })
})

const { presets } = loadBundledProviderManifest()

it('has one context length for a model in the presets and in the known ones', () => {
  const compared: string[] = []
  const different: string[] = []
  for (const preset of presets) {
    for (const { id, contextWindow } of preset.models) {
      const known = knownContextWindow(id)
      if (known === null) continue
      compared.push(`${preset.id} ${id}`)
      if (contextWindow !== known) different.push(`${preset.id} ${id}: ${contextWindow}, ${known}`)
    }
  }
  expect(compared).toContain('yuyu deepseek-v4-pro')
  expect(different).toEqual([])
})

it('keeps the models of a preset the same over tests and starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yuyu-preset-details-'))
  folders.push(dir)
  const preset = presets.find(({ id }) => id === 'yuyu')!
  // A listing that says more than the preset, and something else.
  const listing = preset.models.map(({ id }) => ({
    id,
    display_name: `Listed ${id}`,
    context_length: 123_456,
    max_output_tokens: 9_999,
    reasoning: true,
  }))
  const open = async (): Promise<ProviderLibrary> => {
    const library = new ProviderLibrary({
      userDataPath: dir,
      saveSecretKey: async () => {},
      fetch: async () =>
        new Response(JSON.stringify({ data: listing }), {
          headers: { 'content-type': 'application/json' },
        }),
    })
    await library.load()
    return library
  }
  let library = await open()
  const { id } = await library.create({
    name: 'Yuyu',
    presetId: 'yuyu',
    endpoints: preset.endpoints,
    apiKey: 'sk-fake-relay-key-1',
    models: presetModelsToProviderModels(preset.models),
  })

  expect((await library.test({ providerId: id })).outcome).toBe('ok')
  const tested = library.get(id)!.models
  library = await open()
  expect(library.get(id)!.models).toEqual(tested)
  await library.test({ providerId: id })
  expect(library.get(id)!.models).toEqual(tested)

  const model = tested.find((entry) => entry.id === 'deepseek-v4-pro')!
  expect(model).toMatchObject({ contextWindow: 1_048_576, name: 'Listed deepseek-v4-pro' })
})
