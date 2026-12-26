import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readClaudeProfile } from './plan-tier'
import { tempFolder } from './testing/temp'

it('says that .claude.json does not parse without quoting it (#1484)', async () => {
  const file = path.join(await tempFolder('kettu-claude-json-'), '.claude.json')
  const log: string[] = []
  const read = async (text: string): Promise<unknown> => {
    await writeFile(file, text)
    return readClaudeProfile(file, (_level, message) => log.push(message))
  }
  // The parser names what it did not expect, with the text around it.
  const damaged =
    '{"oauthAccount":{"emailAddress":ada@example.com","subscriptionCreatedAt":"2031-05-17"}}'
  expect(await read(damaged)).toBeNull()
  expect(log).toEqual([`Could not parse ${file}`])
  expect(await read(damaged.replace(':ada', ':"ada'))).toEqual({
    tier: null,
    plan: null,
    email: 'ada@example.com',
    began: Date.parse('2031-05-17'),
  })
  expect(log).toHaveLength(1)
})

it('keeps the profile without an out-of-range subscription start', async () => {
  const file = path.join(await tempFolder('kettu-claude-json-'), '.claude.json')
  const oauthAccount = { planDisplayName: 'Claude Pro', subscriptionCreatedAt: 1e20 }
  await writeFile(file, JSON.stringify({ oauthAccount }))
  expect(await readClaudeProfile(file, () => {})).toMatchObject({ plan: 'Claude Pro', began: null })
})
