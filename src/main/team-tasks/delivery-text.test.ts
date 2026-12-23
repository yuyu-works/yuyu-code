import { expect, it } from 'vitest'
import { deliveryProblems } from './delivery-text'

const repository = 'https://git.example.com/mobile/app'
const inSummary = (summary: string) =>
  deliveryProblems({ summary }, repository, '/srv/people/ann').map(
    ({ kind, start, end }) => `${kind} ${summary.slice(start, end)}`,
  )

it.each([
  ['Logs are in /Users/ann/work/app.log.', ['local_path /Users/ann/work/app.log']],
  [
    'See /home/ann/app, then ~/app/README.md',
    ['local_path /home/ann/app', 'local_path ~/app/README.md'],
  ],
  ['\u770b/tmp/run-1/out.txt\u3002', ['local_path /tmp/run-1/out.txt']],
  [
    'C:\\Users\\ann\\app and D:/work/app',
    ['local_path C:\\Users\\ann\\app', 'local_path D:/work/app'],
  ],
  ['On \\\\nas\\team\\app', ['local_path \\\\nas\\team\\app']],
  ['file:///opt/app/index.html', ['local_path file:///opt/app/index.html']],
  ['Built in /srv/people/ann/app', ['local_path /srv/people/ann']],
  ['token = "abcd1234efgh5678"', ['credential abcd1234efgh5678']],
  ['Authorization: Bearer abc123abc123abc123', ['credential abc123abc123abc123']],
  ['Pushed to https://ann:hunter2@git.example.com/app', ['credential hunter2']],
  [`Used ghp_${'a1'.repeat(18)} for it`, [`credential ghp_${'a1'.repeat(18)}`]],
  [`Key AKIA${'A1'.repeat(8)}`, [`credential AKIA${'A1'.repeat(8)}`]],
])('finds what stays here in %j', (summary, found) => {
  expect(inSummary(summary)).toEqual(found)
})

it.each([
  'GET /api/home/settings answers now, and src/main/tmp/a.ts is gone.',
  'Raised the token limit: 200000 tokens, password: required',
  'Ratio 3:2, at 10:30, see https://git.example.com/mobile/app/pull/12',
  'Changed src/users/list.ts and ./home/page.tsx',
])('leaves %j alone', (summary) => {
  expect(inSummary(summary)).toEqual([])
})

it('takes only a plain link to the server of the project', () => {
  const kinds = (pullRequestUrl: string, registered: string | null = repository) =>
    deliveryProblems(
      {
        summary: 'Done',
        repositories: [
          { repoId: 'r', branch: 'fix', commit: 'c', pullRequestUrl: null },
          { repoId: 'r', branch: 'fix', commit: 'c', pullRequestUrl },
        ],
      },
      registered,
    )
  const link = { field: 'repositories', kind: 'link', index: 1, start: 0 }
  expect(kinds('https://git.example.com/mobile/app/pull/12')).toEqual([])
  for (const wrong of [
    'https://git.example.org/mobile/app/pull/12',
    'https://ann:secret@git.example.com/mobile/app/pull/12',
    'https://:secret@git.example.com/mobile/app/pull/12',
    'https://git.example.com/mobile/app/pull/12?token=abc',
    'file:///Users/ann/app',
    'javascript:alert(1)',
    'pull/12',
  ]) {
    expect(kinds(wrong), wrong).toEqual([{ ...link, end: wrong.length }])
  }
  expect(kinds('https://git.example.com/mobile/app/pull/12', null)).toHaveLength(1)
})
