import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { generateUuidV4 } from '@shared/teams'
import { parseTeamFormRequest } from './ipc-validate'
import { teamDirPath, wipeTeamSecretsAndCache } from './storage'
import { approvedDesktop } from './testing-member'

it('keeps creation and publishing drafts private to the account and clears only matching edits', async () => {
  const { owner, teams, teamId, dir, requests, accounts } = await approvedDesktop()
  const draft = (input: unknown) => teams.formDraft(parseTeamFormRequest(input))
  const before = requests.length
  const account = { instanceId: owner.instanceId, myAccountId: owner.accountId }
  const team = { ...account, form: 'team' as const }
  const project = { ...account, teamId, form: 'project' as const }
  const resource = { ...account, teamId, form: 'resource' as const }
  const name = 'A private name'
  const values = { name, description: 'Map editor', attemptId: generateUuidV4() }
  const share = { name, summary: 'Overview', kind: 'skill' as const, body: 'Unpublished text' }
  const input = { ...team, values: { ...values, recoveryDraftToken: 'unused' } }
  await draft(input)
  await draft({ ...project, values })
  await draft({ ...resource, values: share })
  expect(await draft(team)).toEqual({ name })
  expect(await draft(project)).toEqual(values)
  expect(await draft(resource)).toEqual(share)
  expect(await draft({ ...resource, resourceId: generateUuidV4() })).toBeNull()
  const path = [dir, owner.storageKey, owner.accountId, teamId] as const
  const root = teamDirPath(...path)
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    const raw = await readFile(join(file.parentPath, file.name), 'utf8')
    expect(raw).not.toContain(name)
    expect(raw).not.toContain(share.body)
  }
  await draft({ ...project, values: { ...values, name: 'Later' } })
  await draft({ ...project, values, discard: true })
  expect(await draft(project)).toEqual({ ...values, name: 'Later' })
  expect(await draft({ ...team, values: { name }, discard: true })).toEqual({ name })
  expect(await draft(team)).toBeNull()
  accounts[0] = { ...owner, accountId: generateUuidV4() }
  expect(await draft(resource)).toBeNull()
  expect(await draft({ ...resource, myAccountId: accounts[0].accountId })).toBeNull()
  accounts[0] = owner
  await wipeTeamSecretsAndCache(...path, null)
  expect(await draft(resource)).toBeNull()
  expect(requests).toHaveLength(before)
})

it('shares a creation attempt across windows and protects another attempt with identical text', async () => {
  const { owner, teams, teamId } = await approvedDesktop()
  const scope = {
    form: 'project',
    instanceId: owner.instanceId,
    myAccountId: owner.accountId,
    teamId,
  }
  const draft = (patch: object = {}) =>
    teams.formDraft(parseTeamFormRequest({ ...scope, ...patch }), {})
  // Legacy project drafts have no identifier.
  await draft({ values: { name: 'Studio' } })
  const [a, b] = await Promise.all([draft(), draft()])
  expect(a?.attemptId).toEqual(expect.any(String))
  expect(b).toEqual(a)
  const next = { name: 'Studio', attemptId: generateUuidV4() }
  await draft({ values: next, changed: { attemptId: a!.attemptId } })
  await draft({ values: b, discard: true })
  expect(await draft()).toEqual(next)
  expect(await draft({ values: { ...b, name: 'Old' }, changed: { name: 'Studio' } })).toEqual(next)
  expect(await draft()).toEqual(next)
})

it('keeps independent edits from windows that opened the same draft', async () => {
  const { owner, teams, teamId } = await approvedDesktop()
  const draft = (input: unknown) => teams.formDraft(parseTeamFormRequest(input))
  const scope = {
    form: 'resource',
    instanceId: owner.instanceId,
    myAccountId: owner.accountId,
    teamId,
  }
  const initial = { name: 'Guide', kind: 'prompt', body: 'Before', summary: 'First' }
  const first = { ...initial, body: 'New text' }
  const second = { ...initial, name: 'Handbook' }
  // Both editors started with the published version, before there was a draft.
  await Promise.all([
    draft({ ...scope, values: first, changed: { body: initial.body } }),
    draft({ ...scope, values: second, changed: { name: initial.name } }),
  ])
  expect(await draft(scope)).toEqual({ ...first, name: second.name })
  await draft({
    ...scope,
    values: { ...first, summary: '' },
    changed: { summary: initial.summary },
  })
  await draft({ ...scope, values: second, discard: true })
  expect(await draft(scope)).toEqual({ ...first, name: second.name, summary: '' })
  await draft({ ...scope, values: { ...first, body: 'YPRK-TEST' }, changed: { body: first.body } })
  expect(await draft(scope)).toEqual({ ...first, name: second.name, summary: '' })
})

it('distinguishes stored and filtered drafts and preserves a conflicting edit', async () => {
  const { owner, teams, teamId } = await approvedDesktop()
  const scope = {
    form: 'resource',
    instanceId: owner.instanceId,
    myAccountId: owner.accountId,
    teamId,
  }
  const draft = (patch: object = {}) =>
    teams.formDraft(parseTeamFormRequest({ ...scope, ...patch }))
  const before = { name: 'Guide', kind: 'prompt', body: 'Text' }
  const first = { ...before, body: 'Intro. Text' }
  const second = { ...before, body: 'Text. Outro' }
  expect(await draft({ values: before })).toEqual(before)
  expect(await draft({ values: { ...before, body: 'x'.repeat(43) } })).toBeNull()
  expect(await draft()).toEqual(before)
  expect(await draft({ values: first, changed: { body: 'Text' } })).toEqual(first)
  expect(await draft({ values: second, changed: { body: 'Text' } })).toEqual(first)
  expect(await draft()).toEqual(first)
  const merged = { ...first, name: 'Handbook' }
  expect(
    await draft({ values: { ...before, name: 'Handbook' }, changed: { name: 'Guide' } }),
  ).toEqual(merged)
  expect(await draft()).toEqual(merged)
})

it('round trips the base of a resource draft through the encrypted file and field merges', async () => {
  const { owner, teams, teamId } = await approvedDesktop()
  const scope = {
    form: 'resource',
    instanceId: owner.instanceId,
    myAccountId: owner.accountId,
    teamId,
    resourceId: generateUuidV4(),
  }
  const draft = (patch: object = {}) =>
    teams.formDraft(parseTeamFormRequest({ ...scope, ...patch }))
  const base = { version: 1, digestHex: 'a'.repeat(64) }
  const values = { name: 'Guide', kind: 'prompt', body: 'Original', base }
  await draft({ values })
  expect(await draft()).toMatchObject({ base })
  const edited = { ...values, name: 'Renamed' }
  await draft({ values: { ...edited, base: { ...base, version: 2 } }, changed: { name: 'Guide' } })
  expect(await draft()).toMatchObject(edited)
  expect(() => parseTeamFormRequest({ ...scope, values, changed: { base } })).toThrow()
  await draft({ values: edited, discard: true })
  expect(await draft()).toBeNull()
})

it('rejects malformed scope IDs and never stores credentials pasted into a normal field', async () => {
  const { teams, owner, teamId } = await approvedDesktop()
  const draft = (input: unknown) => teams.formDraft(parseTeamFormRequest(input))
  const scope = {
    form: 'resource' as const,
    instanceId: owner.instanceId,
    myAccountId: owner.accountId,
    teamId,
  }
  expect(() => parseTeamFormRequest({ ...scope, resourceId: '../x' })).toThrow()
  const values = { kind: 'skill', name: 'Text', body: 'Example' }
  for (const changed of [
    'body',
    [],
    {},
    { description: '' },
    { body: 1 },
    { recoveryDraftToken: '' },
    { ['__proto__']: '' },
  ]) {
    expect(() => parseTeamFormRequest({ ...scope, values, changed })).toThrow()
  }
  for (const body of [
    'YTRK-TEST',
    'YPRK-TEST',
    'password=sample',
    'https://example.com/team/invite#sample',
    'https://example.com/join#abcdefghijklmnop',
    'a'.repeat(43),
  ]) {
    await draft({ ...scope, values: { ...values, body } })
    expect(await draft(scope)).toBeNull()
  }
})
