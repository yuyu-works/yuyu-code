import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { encodeProviderModelChoice } from '@shared/agent-providers'
import { formatModelAndEffortLabels } from '@shared/model-choice-label'
import { isThreadEntry, type SettingChangeItem } from '@shared/thread'
import { tSettings } from '../i18n'
import { gateFor } from '../permission-gates'
import { WorkflowLibrary, workflowsFile } from '../workflow/library'
import type { WorkflowAgent } from '../workflow/picks'
import { SettingsTools, StaleUndo, type SettingsToolsDeps } from './tools'

const yaml = `format: 2
name: Delivery
steps:
  - id: design
    name: Design
    mode: input
    prompt: Choose a design.
    next: web
  - id: web
    name: Frontend
    prompt: Implement the UI.
    next: api
  - id: api
    name: Backend
    prompt: Implement the API.
    next: review
  - id: review
    name: Review
    prompt: Review the UI.
    options:
      review_of: [web]
    next: done
`

const caller = { sessionId: 's1', project: '/repo' }
const name = 'assign_workflow_steps'
const pin = { agent: 'codex', model: 'a', effort: 'high' }
const saved = { agentId: 'codex' as const, model: 'a', effort: 'high' }
const other = { ...saved, model: 'b', effort: null }
const web = { workflow_id: 'one', step_id: 'web', pin }
const api = { ...web, step_id: 'api', pin: { ...pin, model: 'b', effort: null } }
const review = { ...api, step_id: 'review' }

async function setup(source = yaml) {
  const root = await mkdtemp(path.join(tmpdir(), 'step-pins-'))
  const dir = path.join(root, 'workflows')
  await mkdir(dir)
  const file = workflowsFile(root, () => {})
  const changed = vi.fn()
  const library = new WorkflowLibrary({
    dir,
    file,
    log: () => {},
    knownTools: () => ({ mcp: new Set(), skills: new Set() }),
    changed,
  })
  onTestFinished(async () => {
    await library.flush()
    await rm(root, { recursive: true, force: true })
  })
  await library.load()
  for (const id of ['one', 'two']) {
    await writeFile(path.join(dir, id + '.yaml'), source)
    await library.approve(id, (await library.read(id)).entry.hash)
  }
  await library.flush()
  changed.mockClear()
  const agent: WorkflowAgent = {
    id: 'codex',
    harness: 'codex',
    name: 'Codex',
    disabled: false,
    missing: false,
    account: null,
    apiKey: false,
    kettu: true,
    defaultModel: 'a',
    models: [
      { value: 'a', name: 'A', note: null, efforts: ['high'] },
      { value: 'b', name: 'B', note: null, efforts: [] },
    ],
    efforts: null,
    limits: () => [],
    skills: new Set(),
    mcp: new Set(),
  }
  const access = { owner: true, direct: false, full: false, botWork: false }
  const host = { id: 'this-id', name: 'My computer' }
  const recheck = vi.fn()
  const cards: SettingChangeItem[][] = []
  const lines: SettingChangeItem[][] = []
  const settle = vi.fn()
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected settings file access')
  }
  const deps: SettingsToolsDeps = {
    platform: 'darwin',
    read: unexpected,
    local: unexpected,
    apply: unexpected,
    setPluginSetting: unexpected,
    workflowSteps: {
      library: () => library,
      owner: () => access.owner,
      agents: () => [agent],
      selfHost: () => host,
      recheck,
    },
    directAccess: () => access.direct,
    gate: (_, action) => gateFor(access.full ? 'full' : 'ask', action),
    isBotWork: () => access.botWork,
    ask: (_, ask) => {
      cards.push(ask.items)
      return { entryId: 'ask', answer: Promise.resolve({ decision: 'change' }) }
    },
    recorded: (_, items) => {
      lines.push(items)
      return 'line'
    },
    settle,
    open: () => false,
    words: tSettings,
    english: tSettings,
  }
  const tools = new SettingsTools(deps)
  const run = (...changes: unknown[]) => tools.call(caller, name, { changes })
  return {
    tools,
    host,
    deps,
    run,
    library,
    file,
    dir,
    agent,
    access,
    cards,
    lines,
    settle,
    changed,
    recheck,
  }
}

it('confirms a cross-workflow batch once, skips input, persists it and undoes just its pins', async () => {
  const h = await setup()
  const original = { ...other, permissionMode: 'ask' as const, fast: true }
  await h.library.setPin('one', 'web', original)
  await h.library.setPin('two', 'api', saved)
  await h.library.setPin('two', 'web', other)
  expect((await h.run({ ...web, pin: null })).isError).toBe(true)
  h.changed.mockClear()
  const result = await h.run({ ...web, step_id: 'design' }, web, api, review, {
    ...api,
    workflow_id: 'two',
    pin: null,
  })
  expect(result.structuredContent).toMatchObject({
    changed: true,
    assignments: [web, api, review, { ...api, workflow_id: 'two', pin: null }],
  })
  expect(h.cards).toHaveLength(1)
  const items = h.cards[0] ?? []
  expect(items).toHaveLength(4)
  expect(items[0]?.name).toContain('Frontend')
  expect(items[0]?.from.text).toContain('B')
  expect(items[0]?.to.text).toContain('High')
  expect(items.at(-1)?.warning).toMatch(/running/i)
  expect(items[3]?.to.text).toBe('Auto')
  expect(
    isThreadEntry({
      kind: 'settings_change',
      id: 'ask',
      items,
      asked: true,
      expiresAt: 100,
      outcome: null,
      after: null,
    }),
  ).toBe(true)
  expect(h.settle).toHaveBeenCalledWith('s1', 'ask', { kind: 'changed' })
  expect(h.changed).toHaveBeenCalledTimes(1)
  expect(h.recheck).toHaveBeenCalledTimes(1)
  expect(h.lines).toHaveLength(0)
  await h.library.load()
  expect(h.library.pins('one')).toEqual({
    web: { ...original, ...saved },
    api: other,
    review: other,
  })
  expect(h.library.pins('two')).toEqual({ web: other })
  expect(await readFile(path.join(h.dir, 'one.yaml'), 'utf8')).toBe(yaml)
  await h.library.setPin('two', 'web', saved)
  await h.tools.undo(structuredClone(items))
  await h.library.load()
  expect(h.library.pins('one')).toEqual({ web: original })
  expect(h.library.pins('two')).toEqual({ web: saved, api: saved })
  expect(h.recheck).toHaveBeenCalledTimes(2)
})

it.each(['full', 'direct'] as const)(
  'records one reversible %s change without asking',
  async (mode) => {
    const h = await setup()
    h.access[mode] = true
    await h.run(web, review)
    expect(h.cards).toHaveLength(0)
    expect(h.lines).toHaveLength(1)
    expect((await h.run(review, web)).structuredContent).toMatchObject({ changed: false })
    await h.library.setPin('one', 'review', null)
    await expect(h.tools.undo(h.lines[0] ?? [])).rejects.toThrow(StaleUndo)
    expect(h.library.pins('one')).toEqual({ web: saved })
  },
)

it('rejects delegated, outside, plugin and Bot work calls even with a passing gate', async () => {
  const h = await setup()
  h.access.full = true
  const external = { starterId: 'p', label: 'Plugin', transport: 'plugin' as const }
  for (const extra of [{ subagent: true }, { external }]) {
    expect((await h.tools.call({ ...caller, ...extra }, name, { changes: [web] })).isError).toBe(
      true,
    )
  }
  h.access.botWork = true
  expect((await h.run(web)).isError).toBe(true)
  h.access.botWork = false
  h.access.owner = false
  expect((await h.run(web)).isError).toBe(true)
  expect(h.changed).not.toHaveBeenCalled()
  expect(h.cards).toHaveLength(0)
})

it('identifies the invalid step and writes none of the batch', async () => {
  const h = await setup()
  for (const invalid of [
    { ...web, pin: { ...pin, agent: 'other' } },
    { ...web, pin: { ...pin, model: 'unknown' } },
    { ...web, pin: { ...pin, model: 'b' } },
    { ...web, pin: { ...pin, permissionMode: 'full-access' } },
    { ...web, workflow_id: '../one' },
    { ...web, step_id: 'gone' },
    { ...web, pin: undefined },
  ]) {
    const result = await h.run(api, invalid)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(invalid.step_id)
  }
  expect((await h.run(web, web)).isError).toBe(true)
  h.agent.disabled = true
  expect((await h.run(api, web)).isError).toBe(true)
  expect(h.cards).toHaveLength(0)
  expect(h.changed).not.toHaveBeenCalled()
  expect(h.library.pins('one')).toEqual({})
})

it('checks review_of against the final pins including a reviewer outside the batch', async () => {
  const h = await setup()
  await h.library.setPin('one', 'review', saved)
  for (const model of ['a', null]) {
    const result = await h.run(api, { ...web, pin: { ...pin, model } })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/review.*web/)
  }
  expect(h.library.pins('one')).toEqual({ review: saved })
  expect(h.cards).toHaveLength(0)
  expect((await h.run(web, review)).isError).toBeFalsy()
})

it('compares review aliases by model ID both before and after confirmation', async () => {
  const h = await setup()
  const id = 'claude-fable-5-2'
  const alias = { value: 'fable', modelId: id, name: 'Fable', note: null, efforts: null }
  h.agent.id = 'claude-code'
  h.agent.harness = 'claude-code'
  h.agent.models = [alias, { value: id, name: 'Fable 5.2', note: null, efforts: null }]
  const work = { ...web, pin: { agent: h.agent.id, model: alias.value, effort: null } }
  const check = { ...review, pin: { ...work.pin, model: id } }
  expect((await h.run(work, check)).isError).toBe(true)
  expect(h.cards).toHaveLength(0)

  const ask = h.deps.ask
  alias.modelId = 'claude-fable-5-1'
  h.deps.ask = (...args) => {
    alias.modelId = id
    return ask(...args)
  }
  expect((await h.run(work, check)).isError).toBe(true)
  expect(h.cards).toHaveLength(1)
  expect(h.library.pins('one')).toEqual({})
  h.deps.ask = ask
  alias.modelId = 'claude-fable-5-1'
  expect((await h.run(work, check)).structuredContent).toMatchObject({ changed: true })
})

it('shows both providers when switching between identically named models', async () => {
  const h = await setup()
  const providers = ['A', 'B'].map((id) => ({
    id,
    name: `Provider ${id}`,
    models: [{ id: 'gw-pro', name: 'Gateway/Pro' }],
  }))
  const model = (id: string) => encodeProviderModelChoice(id, 'gw-pro')
  h.agent.models = providers.map(({ id }) => ({
    value: model(id),
    name: 'Gateway/Pro',
    note: null,
    efforts: null,
  }))
  if (!h.deps.workflowSteps) throw new Error('Missing workflow library')
  h.deps.workflowSteps.choiceNames = (pick, includeProvider = false) =>
    formatModelAndEffortLabels({ ...pick, providers, includeProvider })
  await h.library.setPin('one', 'web', { ...other, model: model('A') })
  await h.run({ ...web, pin: { ...api.pin, model: model('B') } })
  const row = h.cards[0]?.[0]
  expect(row?.from.text).not.toBe(row?.to.text)
  expect(row?.from.text).toContain('Provider A')
  expect(row?.to.text).toContain('Provider B')
})

it('shows colliding model names in full even when effort changes, but keeps effort-only edits short', async () => {
  const h = await setup()
  const models = [{ id: 'alpha/Pro' }, { id: 'beta/Pro' }]
  const providers = [{ id: 'a', name: 'Provider A', models }]
  const model = (id: string) => encodeProviderModelChoice('a', id)
  h.agent.models = models.map(({ id }) => ({
    value: model(id),
    name: id,
    note: null,
    efforts: ['low', 'high'],
  }))
  if (!h.deps.workflowSteps) throw new Error('Missing workflow library')
  h.deps.workflowSteps.choiceNames = (pick, includeProvider) =>
    formatModelAndEffortLabels({ ...pick, providers, includeProvider })
  const original = { ...saved, model: model('alpha/Pro'), effort: 'low' }
  await h.library.setPin('one', 'web', original)
  await h.library.setPin('one', 'api', original)
  await h.run(
    { ...web, pin: { ...pin, model: model('beta/Pro') } },
    { ...api, pin: { ...pin, model: model('alpha/Pro') } },
  )
  const [switched, effortOnly] = h.cards[0] ?? []
  expect(effortOnly?.from.text).toBe('Codex · Pro · Low')
  expect(effortOnly?.to.text).toBe('Codex · Pro · High')
  expect(switched?.from.text).toBe('Codex · Provider A · alpha/Pro · Low')
  expect(switched?.to.text).toBe('Codex · Provider A · beta/Pro · High')
})

it('distinguishes repeated workflow and step names across the entire card', async () => {
  const h = await setup(yaml.replace('name: Backend', 'name: Frontend'))
  await h.run(web, api, { ...web, workflow_id: 'two' }, { ...api, workflow_id: 'two' })
  const rows = h.cards[0] ?? []
  expect(new Set(rows.map((row) => row.place)).size).toBe(2)
  expect(rows.map((row) => `${row.place} › ${row.name}`)).toEqual([
    'Delivery (one.yaml) › 02 Frontend',
    'Delivery (one.yaml) › 03 Frontend',
    'Delivery (two.yaml) › 02 Frontend',
    'Delivery (two.yaml) › 03 Frontend',
  ])
})

it('rechecks the caller, workflow, agent and original picks after confirmation', async () => {
  const h = await setup()
  for (const change of ['owner', 'agent', 'pin', 'file']) {
    h.deps.ask = () => ({
      entryId: 'ask',
      answer: (async () => {
        if (change === 'owner') h.access.owner = false
        if (change === 'agent') h.agent.missing = true
        if (change === 'pin') await h.library.setPin('one', 'web', other)
        if (change === 'file') await writeFile(path.join(h.dir, 'one.yaml'), yaml + '\n')
        return { decision: 'change' as const }
      })(),
    })
    expect((await h.run(web, api)).isError).toBe(true)
    expect(h.library.pins('one').api).toBeUndefined()
    h.agent.missing = false
    h.access.owner = true
  }
  expect(h.settle).toHaveBeenCalledTimes(4)
  expect(h.library.pins('one').web).toEqual(other)
  expect(h.recheck).not.toHaveBeenCalled()
})

it('does not apply a declined card or report a failed write as saved', async () => {
  const h = await setup()
  h.deps.ask = () => ({ entryId: 'ask', answer: Promise.resolve({ decision: 'keep' }) })
  expect((await h.run(web)).structuredContent).toMatchObject({ changed: false })
  h.access.direct = true
  vi.spyOn(h.file, 'flushWritten').mockResolvedValueOnce(false)
  expect((await h.run(web, api)).isError).toBe(true)
  expect(h.lines).toHaveLength(0)
  expect(h.changed).not.toHaveBeenCalled()
  expect(h.library.pins('one')).toEqual({})
  await h.library.flush()
  await h.library.load()
  expect(h.library.pins('one')).toEqual({})
})

it('keeps one outstanding card when the same batch is repeated in another order', async () => {
  const h = await setup()
  const opened = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<{ decision: 'change' }>()
  h.deps.ask = (_, ask) => {
    h.cards.push(ask.items)
    opened.resolve()
    return { entryId: 'ask', answer: answer.promise }
  }
  const original = h.run(web, review)
  await Promise.race([opened.promise, original])
  const repeated = h.run(review, web)
  answer.resolve({ decision: 'change' })
  expect(await repeated).toEqual(await original)
  expect(h.cards).toHaveLength(1)
  expect(h.changed).toHaveBeenCalledTimes(1)
})

it('rechecks direct access even after the batch has entered the write queue', async () => {
  const h = await setup()
  h.access.direct = true
  const edit = h.library.editPins
  vi.spyOn(h.library, 'editPins').mockImplementationOnce((ids, apply) => {
    h.access.direct = false
    return edit.call(h.library, ids, apply)
  })
  expect((await h.run(web)).isError).toBe(true)
  expect(h.lines).toHaveLength(0)
  expect(h.changed).not.toHaveBeenCalled()
})

it('rejects stale or unapproved workflows before offering the batch', async () => {
  const h = await setup()
  await writeFile(path.join(h.dir, 'one.yaml'), yaml + '\n')
  const result = await h.run({ ...api, workflow_id: 'two' }, web)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).toContain('one/web')
  expect(h.cards).toHaveLength(0)
  expect(h.library.pins('two')).toEqual({})
})

it('does not expose uncommitted pins to a running task while the save can still fail', async () => {
  const h = await setup()
  h.access.direct = true
  let seen
  vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(async () => {
    seen = h.library.pins('one')
    return false
  })
  expect((await h.run(web)).isError).toBe(true)
  expect(seen).toEqual({})
})

it('rejects the whole batch when a permission, host or project changes before apply or undo', async () => {
  const h = await setup()
  await h.library.setPin('one', 'web', other)
  h.deps.ask = (_, ask) => ({
    entryId: 'ask',
    answer: (async () => {
      expect(JSON.stringify(ask.items)).not.toContain('private-project')
      await h.library.setPin('one', 'web', { ...other, project: 'private-project' })
      return { decision: 'change' as const }
    })(),
  })
  const result = await h.run(api, web)
  expect(h.library.pins('one').web).toEqual({ ...other, project: 'private-project' })
  expect(JSON.stringify(result.content)).toContain('one/web has changed')
  expect(h.library.pins('one').api).toBeUndefined()

  h.access.direct = true
  await h.run(api, web)
  const items = h.lines[0] ?? []
  expect(items).toHaveLength(2)
  expect(JSON.stringify(items)).not.toContain('private-project')
  for (const override of [{ permissionMode: 'full-access' as const }, { host: 'local' }]) {
    const updated = { ...saved, project: 'private-project', ...override }
    await h.library.setPin('one', 'web', updated)
    await expect(h.tools.undo(items)).rejects.toThrow(StaleUndo)
    expect(h.library.pins('one')).toEqual({ web: updated, api: other })
  }
})

it('requires explicit distinct models on both sides of a same-agent review', async () => {
  const h = await setup()
  const implicit = { agent: 'codex', model: null, effort: null }
  for (const pair of [
    [{ ...web, pin: implicit }, review],
    [
      { ...web, pin: api.pin },
      { ...review, pin: implicit },
    ],
  ]) {
    const result = await h.run(...pair)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/one\/review.*one\/web.*different models/i)
    expect(h.library.pins('one')).toEqual({})
  }
  expect(h.cards).toHaveLength(0)
})

it('refuses remote targets from the workflow and pins, including a change after preview', async () => {
  const h = await setup()
  const text = yaml.replace(
    'name: Frontend',
    'name: Frontend\n    options:\n      host: build-host',
  )
  await writeFile(path.join(h.dir, 'one.yaml'), text)
  await h.library.approve('one', (await h.library.read('one')).entry.hash)
  const remote = /one\/web.*another computer/i
  const result = await h.run(api, web)
  expect(h.cards).toHaveLength(0)
  expect(JSON.stringify(result.content)).toMatch(remote)
  await h.library.setPin('one', 'web', { ...other, host: 'elsewhere' })
  expect(JSON.stringify((await h.run(api, web)).content)).toMatch(remote)
  expect(h.cards).toHaveLength(0)
  await h.library.setPin('one', 'web', { ...other, host: 'My computer' })
  h.deps.ask = () => {
    h.host.name = 'Renamed'
    return { entryId: 'ask', answer: Promise.resolve({ decision: 'change' }) }
  }
  expect(JSON.stringify((await h.run(api, web)).content)).toMatch(remote)
  expect(h.library.pins('one')).toEqual({ web: { ...other, host: 'My computer' } })
  expect(h.settle).toHaveBeenCalledTimes(1)
})

it('restores the exact original pins without requiring current models, reviews or an enabled workflow', async () => {
  const h = await setup()
  const original = { ...other, permissionMode: 'ask' as const, project: 'private-project' }
  await h.library.setPin('one', 'web', original)
  await h.library.setPin('one', 'review', other)
  await h.run(web, { ...api, workflow_id: 'two' })
  const items = h.cards[0] ?? []
  expect(items).toHaveLength(2)
  h.agent.models = null
  await h.library.setEnabled('two', false)
  await h.tools.undo(structuredClone(items))
  await h.library.load()
  expect(h.library.pins('one')).toEqual({ web: original, review: other })
  expect(h.library.pins('two')).toEqual({})
})

it('does not restore the pins of a workflow deleted by sync during another batch write', async () => {
  const h = await setup()
  await h.library.setPin('two', 'web', other)
  await h.library.flush()
  const flush = h.file.flushWritten.bind(h.file)
  let deletion: Promise<void> | undefined
  vi.spyOn(h.file, 'flushWritten').mockImplementationOnce(async () => {
    await rm(path.join(h.dir, 'two.yaml'))
    deletion = h.library.syncRefresh(['two'])
    // Give an unqueued refresh time to finish, without waiting on our own write queue.
    await Promise.race([deletion, new Promise((resolve) => setTimeout(resolve, 200))])
    return flush()
  })
  await h.run(web)
  expect(deletion).toBeDefined()
  await deletion
  await h.library.flush()
  await h.library.load()
  expect(h.library.pins('one')).toEqual({ web: saved })
  expect(h.library.pins('two')).toEqual({})
})
