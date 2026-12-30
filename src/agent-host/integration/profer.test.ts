import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { MarketServer } from '@shared/marketplace'
import type { HostSettings } from '@shared/settings'
import { spawnAgent } from '../agent-process'
import { protocolOf } from '../catalog'
import { inProcessLauncher, loadFakeAgent, startTestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

async function startProfer(dir: string, mode?: 'resume' | 'load') {
  const other = inProcessLauncher(await loadFakeAgent())
  return startTestHost({
    mcpBridgePath: process.execPath,
    userDataPath: dir,
    fakeAs: ['profer'],
    programVersions: { profer: '0.1.5' },
    launcher: {
      launch(def, spec, env, output) {
        if (def.id !== 'profer') return other.launch(def, spec, env, output)
        expect(protocolOf(def)).toBe('acp')
        if (def.launch.kind !== 'binary') throw new Error('Expected the standalone CLI')
        const script = path.resolve('src/agent-host/integration/fixtures/profer.mjs')
        return spawnAgent(
          {
            ...spec,
            command: process.execPath,
            args: [script, ...def.launch.args],
            shell: false,
          },
          {
            platform: process.platform,
            cwd: dir,
            env: mode ? { PROFER_FIXTURE: mode } : {},
            onStderr: output.stderr,
          },
        )
      },
    },
  })
}

it('opens Profer once with user MCP enabled and sends images as links alongside text', async () => {
  const dir = await tempFolder('profer-mcp-')
  const host = await startProfer(dir)
  try {
    const { settings } = host.host as unknown as { settings: HostSettings }
    await host.host.updateSettings({
      ...settings,
      marketplace: {
        skills: [],
        mcp: [
          {
            id: 'manual:notes',
            name: 'notes',
            title: 'Notes',
            source: 'manual',
            version: null,
            spec: { type: 'stdio', command: process.execPath, args: ['--version'], env: [] },
            agents: ['profer'],
            on: true,
          },
        ],
      },
    })
    const port = host.connect()
    const { id: sessionId } = await port.request('sessions.create', {
      agentId: 'profer',
      projectPath: host.project,
    })
    await port.open(sessionId)
    await port.untilStatus(sessionId, 'ready')
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    const attachment = await port.request('attachments.add', {
      source: { bytes: Uint8Array.from(png).buffer, mimeType: 'image/png', name: 'pixel.png' },
      thumb: null,
    })
    await port.request('sessions.prompt', {
      sessionId,
      content: [
        { type: 'text', text: 'Read the pixel' },
        { type: 'ref', ref: { kind: 'attachment', attachment } },
      ],
    })
    await port.untilStatus(sessionId, 'awaiting_permission')
    const log = await readFile(path.join(dir, 'events'), 'utf8')
    expect(log.match(/^session\/new$/gm)).toHaveLength(1)
    expect(log).toContain('Read the pixel')
    expect(log).toContain('resource_link')
    expect(log).toContain('unavailable in this session')
    expect(log).toContain('Profer')
    expect(log).toContain('Yuyu Code')
  } finally {
    await host.stop()
  }
}, 60_000)

it('streams Profer over stdio, cancels pending approvals and refuses unsupported resume', async () => {
  const dir = await tempFolder('profer-')
  const events = () => readFile(path.join(dir, 'events'), 'utf8')
  const start = () => startProfer(dir)
  let host = await start()
  try {
    const port = host.connect()
    const { id: sessionId } = await port.request('sessions.create', {
      agentId: 'profer',
      projectPath: host.project,
    })
    await port.open(sessionId)
    await port.untilStatus(sessionId, 'ready')
    expect(port.thread(sessionId).session.config.some((c) => c.category === 'model')).toBe(false)
    await expect(
      port.request('sessions.setConfigOption', { sessionId, optionId: 'model', value: 'other' }),
    ).rejects.toMatchObject({ code: 'invalid_params' })
    expect((await events()).match(/^session\/new$/gm)).toHaveLength(1)
    const prompt = { sessionId, content: [{ type: 'text' as const, text: 'edit' }] }
    const request = async () => {
      await port.request('sessions.prompt', prompt)
      await port.untilStatus(sessionId, 'awaiting_permission')
      const { entries } = await port.request('sessions.requests', { sessionId })
      const entry = entries[0]
      if (entry?.kind !== 'tool' || !entry.permission) throw new Error('Missing approval')
      return { sessionId, requestId: entry.permission.requestId, optionId: 'yes' }
    }
    const first = await request()
    await port.untilEntry(sessionId, (e) => e.kind === 'agent' && e.markdown === 'Part two')
    await port.request('permissions.respond', first)
    await port.untilStatus(sessionId, 'ready')
    expect(await events()).toContain('1=yes')
    const second = await request()
    await port.request('sessions.cancel', { sessionId })
    await port.until(() => port.summary(sessionId)?.lastTurn?.reason === 'cancelled')
    await expect(port.request('permissions.respond', second)).rejects.toMatchObject({
      code: 'not_found',
    })
    await vi.waitFor(async () => expect(await events()).toContain('2=cancelled'))
    await vi.waitFor(async () => expect(await events()).toContain('late=cancelled'))
    expect(port.summary(sessionId)?.permissionCount).toBe(0)
    expect(
      port.entries(sessionId).some((e) => e.kind === 'agent' && e.markdown.includes('late')),
    ).toBe(false)

    const third = await request()
    await port.request('permissions.respond', { ...third, optionId: 'no' })
    await port.untilStatus(sessionId, 'ready')
    expect(await events()).toContain('3=no')

    await host.stop()
    host = await start()
    const reopened = host.connect()
    await reopened.open(sessionId)
    expect(
      reopened
        .entries(sessionId)
        .some((e) => e.kind === 'agent' && e.markdown.includes('Part two')),
    ).toBe(true)
    await reopened.request('sessions.prompt', prompt)
    await reopened.untilStatus(sessionId, 'failed')
    expect(reopened.thread(sessionId).session.error?.message).toContain('neither load nor resume')
    const log = await events()
    expect(log.match(/initialize/g)).toHaveLength(2)
    expect(log.match(/session\/new/g)).toHaveLength(1)
    expect(log).not.toMatch(/session\/(load|resume|set_model|set_config_option)/)
  } finally {
    await host.stop()
  }
}, 60_000)

it.each(['resume', 'load'] as const)(
  'hands Profer only valid resources on new and %s',
  async (mode) => {
    const dir = await tempFolder('profer-resources-')
    const extra = await tempFolder('profer-extra-')
    const events = () => readFile(path.join(dir, 'events'), 'utf8')
    const start = async () => {
      const host = await startProfer(dir, mode)
      const { settings } = host.host as unknown as { settings: HostSettings }
      const mcp = ['docs-api', 'lark-mcp', 'docs--api'].map((name): MarketServer => ({
        id: 'manual:' + name,
        name,
        title: name,
        source: 'manual',
        version: null,
        spec: {
          type: 'http',
          transport: 'streamable-http',
          url: 'https://example.org/mcp',
          headers: [],
        },
        agents: ['profer'],
        on: true,
      }))
      mcp.push({
        ...mcp[0]!,
        id: 'manual:bad-env',
        name: 'bad-env',
        run: { mode: 'agent' },
        spec: {
          type: 'stdio',
          command: process.execPath,
          args: [],
          env: [{ name: 'prototype', value: 'private-value' }],
        },
      })
      await host.host.updateSettings({ ...settings, marketplace: { skills: [], mcp } })
      return host
    }
    let host = await start()
    try {
      let port = host.connect()
      const { path: project } = await port.request('projects.add', { path: host.project })
      await port.request('projects.update', { path: project, folders: [project, extra] })
      const { id: sessionId } = await port.request('sessions.create', {
        agentId: 'profer',
        projectPath: project,
      })
      await port.open(sessionId)
      await port.untilStatus(sessionId, 'ready')
      const run = async (count: number) => {
        await port.request('sessions.prompt', {
          sessionId,
          content: [{ type: 'text', text: 'write' }],
        })
        await port.untilStatus(sessionId, 'awaiting_permission')
        const log = await events()
        for (const key of [
          'enable-kettu',
          'enable-docs-api',
          'enable-lark-mcp-kettu',
          'enable-docs--api-2',
          'directory',
        ]) {
          expect(log.split('-' + key + '=allow').length - 1).toBe(count)
        }
        expect(log).not.toContain('unavailable in this session')
        expect(log).toContain('own tools are on the kettu MCP server')
        for (const key of ['near', 'input', 'tool']) {
          await vi.waitFor(async () => {
            const { entries } = await port.request('sessions.requests', { sessionId })
            const entry = entries[0]
            expect(entry?.kind === 'tool' && entry.permission && entry.title).toContain(
              key !== 'tool' ? '本轮启用 MCP' : 'write',
            )
          })
          const { entries } = await port.request('sessions.requests', { sessionId })
          const entry = entries[0]
          if (entry?.kind !== 'tool' || !entry.permission) throw new Error('Missing approval')
          await port.request('permissions.respond', {
            sessionId,
            requestId: entry.permission.requestId,
            optionId: 'deny',
          })
        }
        await port.untilStatus(sessionId, 'ready')
        expect((await events()).split('-tool=deny').length - 1).toBe(count)
        expect((await events()).split('-input=deny').length - 1).toBe(count)
        expect((await events()).split('-near=deny').length - 1).toBe(count)
      }
      await run(1)
      expect(port.entries(sessionId)).toContainEqual(
        expect.objectContaining({
          mcpServer: { id: 'manual:bad-env', why: 'failed' },
          description: expect.stringMatching(/Profer.*(environment variable|环境变量)/),
        }),
      )
      expect(JSON.stringify(port.entries(sessionId))).not.toContain('private-value')
      await run(2)
      await host.stop()
      host = await start()
      port = host.connect()
      await port.open(sessionId)
      await run(3)
      const log = await events()
      expect(log).toContain('session/' + mode)
      expect(
        log.split(
          '["enable-kettu","enable-docs-api","enable-lark-mcp-kettu","enable-docs--api-2","directory"]',
        ).length - 1,
      ).toBe(2)
    } finally {
      await host.stop()
    }
  },
  60_000,
)
