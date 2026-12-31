import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { McpServer } from '../connection'
import { tempFolder } from '../testing/temp'
import {
  ProferSessions,
  proferDirectories,
  proferServerProblem,
  resourceTitles,
  shouldAllowProferResource,
} from './profer'

const web = {
  name: 'notes',
  type: 'http' as const,
  url: 'https://server.test:443/private?q=1',
  headers: [],
}
const local = { name: 'cli', type: 'stdio' as const, command: process.execPath, args: [], env: [] }

it('rejects incompatible Profer names and collisions with earlier accepted servers', () => {
  for (const name of [
    '',
    'x.y',
    'x y',
    'a__b',
    'plugin_0123456789abcdef',
    'BROWSER',
    'Agent_GPT_Image',
    'a-b',
    'A--b',
    '_a-_b',
    'browser-',
    'prototype',
    'toString',
    'constructor',
    'plugin-0123456789abcdef',
    'x'.repeat(257),
  ]) {
    expect(proferServerProblem({ ...web, name }, ['a_b']), name).toBeTruthy()
  }
  expect(proferServerProblem({ ...web, name: 'web-docs' }, ['web'])).toBeNull()
})

it('validates the endpoint sent over ACP without exposing credentials in failures', () => {
  const invalid: McpServer[] = [
    { ...local, command: '/' + 'x'.repeat(8192) },
    { ...local, args: ['bad\0arg'] },
    { ...local, args: ['a'.repeat(8193)] },
    ...[' ', 'a=b', 'prototype', 'constructor', 'toString', '__proto__'].map((name) => ({
      ...local,
      env: [{ name, value: 'secret' }],
    })),
    ...['secret\0', 'x'.repeat(8193)].map((value) => ({ ...local, env: [{ name: 'KEY', value }] })),
    { ...local, command: 'node' },
    { ...local, command: process.execPath + '\n' },
    { ...local, args: Array(257).fill('arg') },
    ...['broken', 'file:///notes', 'https://secret@example.org', 'http://:secret@host'].map(
      (url) => ({ ...web, url }),
    ),
    ...['Host', 'Content-Length', 'Connection', 'Transfer-Encoding'].map((name) => ({
      ...web,
      type: 'sse' as const,
      headers: [{ name, value: 'secret' }],
    })),
  ]
  for (const entry of invalid) {
    const reason = proferServerProblem(entry, [])
    expect(reason).toBeTruthy()
    expect(reason).not.toContain('secret')
  }
  expect(proferServerProblem({ ...local, args: Array(256).fill('ok') }, [])).toBeNull()
  expect(proferServerProblem(web, [])).toBeNull()
})

it('sends only real absolute directories and checks the resolved path too', async () => {
  const dir = await tempFolder('profer-dir-')
  const extra = path.join(dir, 'with spaces')
  const bad = path.join(dir, 'bad\u00a0space')
  const link = path.join(dir, 'link')
  const file = path.join(dir, 'file')
  await mkdir(extra)
  await mkdir(bad)
  await writeFile(file, '')
  await symlink(bad, link, 'junction')
  const skipped: string[] = []
  expect(
    await proferDirectories(
      ['relative', file, link, extra, bad, path.join(dir, 'missing')],
      (msg) => skipped.push(msg),
    ),
  ).toEqual([await realpath(extra)])
  expect(skipped).toHaveLength(5)
})

it('only answers exact enablement requests for resources handed to this session', () => {
  const titles = resourceTitles({
    mcpServers: [web, local, { ...web, type: 'sse', name: 'feed' }],
    additionalDirectories: ['/docs'],
  })
  const options = [
    { optionId: 'allow', kind: 'allow_once' },
    { optionId: 'deny', kind: 'reject_once' },
  ]
  const title = '本轮启用 MCP · notes (http) · https://server.test'
  const toolCall = { kind: 'other', title }
  for (const text of [
    title,
    '本轮启用 MCP · cli (stdio) · ' + process.execPath,
    '本轮启用 MCP · feed (sse) · https://server.test',
    '本轮访问额外目录 · /docs',
  ]) {
    expect(
      shouldAllowProferResource(titles, { toolCall: { ...toolCall, title: text }, options }),
    ).toBe(true)
  }
  for (const text of [
    title + ' ',
    title.replace('notes', 'Notes'),
    title.replace('(http)', '(sse)'),
    title + '/private',
    '本轮访问额外目录 · /docs2',
    'mcp__notes__write',
  ]) {
    expect(
      shouldAllowProferResource(titles, { toolCall: { ...toolCall, title: text }, options }),
    ).toBe(false)
  }
  for (const identity of [{ rawInput: {} }, { rawInput: null }, { name: 'mcp__notes__write' }]) {
    expect(
      shouldAllowProferResource(titles, { toolCall: { ...toolCall, ...identity }, options }),
    ).toBe(false)
  }
  expect(shouldAllowProferResource(resourceTitles({}), { toolCall, options })).toBe(false)
  expect(shouldAllowProferResource(titles, { toolCall: { title, kind: 'execute' }, options })).toBe(
    false,
  )
  expect(
    shouldAllowProferResource(titles, {
      toolCall,
      options: [{ optionId: 'allow', kind: 'allow_always' }, options[1]!],
    }),
  ).toBe(false)
  expect(shouldAllowProferResource(titles, { toolCall, options: [...options, options[0]!] })).toBe(
    false,
  )
})

it('forgets grants across sessions, reopen and disconnect and ignores unsent directories', () => {
  const sessions = new ProferSessions()
  const prompting = new Map([
    ['one', Symbol()],
    ['two', Symbol()],
  ])
  const request = {
    sessionId: 'one',
    toolCall: { kind: 'other', title: '本轮访问额外目录 · /docs' },
    options: [
      { optionId: 'allow', kind: 'allow_once' },
      { optionId: 'deny', kind: 'reject_once' },
    ],
  }
  const options = { additionalDirectories: ['/docs'] }
  sessions.opened('one', options, true)
  sessions.opened('two', options, false)
  expect(sessions.allows(request, prompting)).toBe(true)
  expect(sessions.allows(request, new Map())).toBe(false)
  expect(sessions.allows({ ...request, sessionId: 'two' }, prompting)).toBe(false)
  sessions.opened('one', {}, true)
  expect(sessions.allows(request, prompting)).toBe(false)
  sessions.opened('one', options, true)
  sessions.forget('one')
  expect(sessions.allows(request, prompting)).toBe(false)
  sessions.opened('one', options, true)
  sessions.clear()
  expect(sessions.allows(request, prompting)).toBe(false)
})
