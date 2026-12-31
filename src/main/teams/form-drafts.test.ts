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
  const values = { name, description: 'Map editor' }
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
  await draft({ ...team, values: { name }, discard: true })
  expect(await draft(team)).toBeNull()
  accounts[0] = { ...owner, accountId: generateUuidV4() }
  expect(await draft(resource)).toBeNull()
  expect(await draft({ ...resource, myAccountId: accounts[0].accountId })).toBeNull()
  accounts[0] = owner
  await wipeTeamSecretsAndCache(...path, null)
  expect(await draft(resource)).toBeNull()
  expect(requests).toHaveLength(before)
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
    draft({ ...scope, values: first, changed: ['body'] }),
    draft({ ...scope, values: second, changed: ['name'] }),
  ])
  expect(await draft(scope)).toEqual({ ...first, name: second.name })
  await draft({ ...scope, values: { ...first, summary: '' }, changed: ['summary'] })
  await draft({ ...scope, values: second, discard: true })
  expect(await draft(scope)).toEqual({ ...first, name: second.name, summary: '' })
  await draft({ ...scope, values: { ...first, body: 'YPRK-TEST' }, changed: ['body'] })
  expect(await draft(scope)).toEqual({ ...first, name: second.name, summary: '' })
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
  for (const changed of ['body', [], ['description'], ['recoveryDraftToken'], ['__proto__']]) {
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
