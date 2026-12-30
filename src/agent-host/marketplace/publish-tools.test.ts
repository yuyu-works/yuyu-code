import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gateFor, type AccessTier } from '../permission-gates'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LISTING_LINE_CHARS,
  PUBLISH_LIMITS,
  type MarketCall,
  type MarketFailure,
  type MarketMine,
  type MarketResults,
  type MineListing,
} from '@shared/market-publish'
import type { MarketPublishOutcome } from '@shared/thread'
import { SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import type { Caller } from '../artifacts/tools'
import { MarketApi } from '../../main/market-api'
import { WorkflowLibrary, workflowsFile } from '../workflow/library'
import { PublishDrafts } from './publish-drafts'
import {
  MARKET_CHECK,
  MARKET_DELETE,
  MARKET_MINE,
  MARKET_PUBLISH,
  MARKET_UNLIST,
  MarketCallError,
  MarketTools,
  type MarketAnswer,
  type MarketAsk,
  type MarketToolsDeps,
} from './publish-tools'

const CALLER: Caller = {
  sessionId: 'sess-1',
  project: '/tmp',
  folder: '/tmp',
}

function makeListing(overrides: Partial<MineListing> = {}): MineListing {
  return {
    id: 'abcdefgh23',
    handle: 'ada',
    slug: 'personal-kit',
    name: 'Personal kit',
    kind: 'skill',
    description: 'My private skill.',
    visibility: 'private',
    official: false,
    current: '1.0.0',
    icon: null,
    versions: [
      {
        version: '1.0.0',
        notes: '',
        status: 'live',
        bytes: 120,
        files: 1,
        checks: [],
        publishedAt: '2026-12-09T00:00:00.000Z',
      },
    ],
    installs: { total: 0, week: 0, days: [] },
    takenDown: null,
    createdAt: '2026-12-09T00:00:00.000Z',
    updatedAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  }
}

const UNREAD: MarketFailure = { code: 'network', status: null, message: 'Offline' }

function createHarness(options: {
  mine: MarketMine
  publishResult?: MarketResults['publish']
  answer?: MarketAnswer
  /** The calling session's access tier when the tool is called; Ask by default. */
  tier?: AccessTier
  drafts?: MarketToolsDeps['drafts']
  /** Why the service refuses a publish. */
  refusal?: MarketFailure
}) {
  const calls: MarketCall[] = []
  const asks: MarketAsk[] = []
  const records: MarketAsk[] = []
  const settled: MarketPublishOutcome[] = []
  const forgotten: string[] = []
  let changedCount = 0

  const deps: MarketToolsDeps = {
    account: () => ({ name: 'Ada', email: 'ada@example.com' }),
    call: async <K extends MarketCall['kind']>(
      call: Extract<MarketCall, { kind: K }>,
    ): Promise<MarketResults[K]> => {
      calls.push(call)
      if (call.kind === 'mine') return options.mine as MarketResults[K]
      if (call.kind === 'version') {
        const previous: MarketResults['version'] = { files: [] }
        return previous as MarketResults[K]
      }
      if (call.kind === 'publish') {
        if (options.refusal) throw new MarketCallError(options.refusal)
        return (options.publishResult ?? options.mine.listings[0]!) as MarketResults[K]
      }
      if (call.kind === 'delete') return null as MarketResults[K]
      if (call.kind === 'update') return options.mine.listings[0]! as MarketResults[K]
      if (call.kind === 'set-publisher') {
        return {
          handle: (call as { handle: string }).handle,
          since: '2026-12-21',
        } as MarketResults[K]
      }
      // The current version's files, which a card compares with; one without them compares nothing.
      if (call.kind === 'version') throw new MarketCallError(UNREAD)
      throw new Error(`Unexpected call ${call.kind}`)
    },
    ask: (_sessionId, ask) => {
      asks.push(ask)
      return {
        entryId: 'entry-1',
        answer: Promise.resolve(
          options.answer ?? { decision: 'confirm', visibility: null, notes: null },
        ),
      }
    },
    gate: (_sessionId, action) => gateFor(options.tier ?? 'ask', action),
    record: (_sessionId, ask) => {
      records.push(ask)
      return 'record-1'
    },
    settle: (_sessionId, _entryId, outcome) => {
      settled.push(outcome)
    },
    tell: vi.fn(),
    drafts: options.drafts ?? {
      put: vi.fn(async () => {
        throw new Error('unexpected draft put')
      }),
      published: vi.fn(async () => {}),
      list: () => [],
      origins: () => ({}),
      forget: async (id) => {
        forgotten.push(id)
      },
    },
    changed: () => {
      changedCount++
    },
    agentOf: () => 'claude-code',
    sessionTitle: () => 'Test session',
    converter: {
      folder: vi.fn(),
      conversionOf: () => null,
    },
    appVersion: '0.1.61',
    home: os.homedir(),
  }

  return {
    tools: new MarketTools(deps),
    calls,
    asks,
    records,
    settled,
    forgotten,
    get changedCount() {
      return changedCount
    },
  }
}

const tempDirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function pluginFolder(extension: Record<string, unknown>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plugin-review-'))
  tempDirs.push(dir)
  await writeFile(path.join(dir, 'main.js'), 'exports.activate = () => {}')
  await writeFile(
    path.join(dir, 'plugin.json'),
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
      name: 'personal-kit',
      version: '1.1.0',
      description: 'Test package.',
      extensions: {
        'sh.kettu': { format: 1, script: './main.js', api: 1, permissions: ['tools'] },
        'com.anzhiyu.yuyucode': {
          platform: 2,
          app: '>=0.1.0',
          requires: ['yuyu.manifest@1'],
          ...extension,
        },
      },
    }),
  )
  return dir
}

describe('Marketplace plugin review', () => {
  it('still accepts a classic manifest with only an app range', async () => {
    const dir = await pluginFolder({ platform: undefined, requires: undefined })
    const { tools } = createHarness({
      mine: { publisher: null, listings: [], storage: { bytes: 0, limit: 10_000 } },
    })
    const plan = await tools.checkFolder(dir, null)
    expect(plan.problems).toEqual([])
    expect(plan.ask?.adds).toEqual([{ label: 'script', items: ['tools'] }])
  })

  it.each([false, true])(
    'blocks platform uploads through the dialog and the agent without per-version review (official update: %s)',
    async (official) => {
      const dir = await pluginFolder({})
      const listing = makeListing({ kind: 'agent-plugin', official, visibility: 'public' })
      const { tools, calls, asks } = createHarness({
        mine: {
          publisher: { handle: 'ada', since: '2026-11-01' },
          listings: official ? [listing] : [],
          storage: { bytes: 0, limit: 10_000 },
        },
        publishResult: listing,
      })
      const result = await tools.call(CALLER, MARKET_PUBLISH, { path: dir, visibility: 'private' })
      expect.soft(result).toMatchObject({ isError: true, structuredContent: { code: 'not_ready' } })
      await expect(
        tools.publishFolder(dir, { draftId: null, visibility: 'public', notes: null }),
      ).rejects.toMatchObject({ code: 'invalid_params' })
      expect(asks).toEqual([])
      expect(calls.some((call) => call.kind === 'publish')).toBe(false)
    },
  )

  it('keeps both permission sets and profile policies visible while platform uploads are blocked', async () => {
    const dir = await pluginFolder({
      requires: ['yuyu.profiles@1', 'yuyu.tools@1'],
      optional: ['yuyu.files@1'],
      permissions: ['yuyu.profiles.use'],
      optionalPermissions: ['yuyu.files.pick', 'network:example.org'],
      profiles: [
        {
          id: 'images',
          kind: 'endpoint',
          auth: 'bearer',
          secret: { key: 'token', type: 'secret', title: 'Token', access: 'inject', sync: false },
          downloadDomains: ['images.example.org'],
          operations: [
            {
              id: 'create',
              method: 'POST',
              path: 'images/create',
              body: 'json',
              parameters: { prompt: { from: 'request.prompt' } },
              result: { kind: 'binary' },
            },
          ],
        },
      ],
      tools: [{ name: 'draw', description: 'Untrusted tool description.', input: {} }],
    })
    const { tools } = createHarness({
      mine: { publisher: null, listings: [], storage: { bytes: 0, limit: 10_000 } },
    })
    const plan = await tools.checkFolder(dir, null)
    expect(plan.problems).toContainEqual(
      expect.objectContaining({
        path: 'plugin.json',
        message: expect.stringMatching(/per-version review/),
      }),
    )
    expect(plan.ask?.plugin?.permissions).toEqual(['tools', 'yuyu.profiles.use'])
    expect(plan.ask?.adds).toEqual(
      expect.arrayContaining([
        { label: 'script', items: ['tools', 'yuyu.profiles.use'] },
        { label: 'Required platform permissions', items: ['yuyu.profiles.use'] },
        { label: 'Optional permissions', items: ['yuyu.files.pick', 'network:example.org'] },
        { label: 'Download domains', items: ['images (images.example.org)'] },
        { label: 'Profile operations', items: ['images.create POST images/create (json)'] },
        { label: 'Secret policies', items: ['images.token (inject, local only)'] },
        { label: 'Tools', items: ['draw - Untrusted tool description.'] },
      ]),
    )
    const check = await tools.call(CALLER, MARKET_CHECK, { path: dir })
    expect(check.structuredContent).toMatchObject({
      ready: false,
      permissions: ['tools', 'yuyu.profiles.use'],
      adds: expect.arrayContaining([{ label: 'Tools', items: ['draw'] }]),
    })
    expect(JSON.stringify(check)).not.toContain('Untrusted tool description.')
  })
})

describe('MarketTools (#4609)', () => {
  it('includes matched review findings in marketplace_mine text and structuredContent', async () => {
    const heldListing = makeListing({
      id: 'heldlist23',
      slug: 'public-skill',
      name: 'Public skill',
      visibility: 'public',
      current: null,
      versions: [
        {
          version: '1.0.0',
          notes: '',
          status: 'held',
          bytes: 200,
          files: 2,
          checks: [],
          holdReason: 'scan_review',
          findings: [
            {
              source: 'rules',
              rule: 'download-and-run',
              path: 'skills/helper/SKILL.md',
              line: 12,
              reason: 'Downloads code and runs it in one step.',
            },
          ],
          publishedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
    })
    const privateWithHints = makeListing({
      id: 'privlist23',
      slug: 'priv-skill',
      name: 'Private skill',
      visibility: 'private',
      current: '1.0.0',
      versions: [
        {
          version: '1.0.0',
          notes: '',
          status: 'live',
          bytes: 180,
          files: 1,
          checks: [],
          findings: [
            {
              source: 'rules',
              rule: 'conceal-from-user',
              path: 'SKILL.md',
              line: 4,
              reason: 'Tells the agent to hide what it does from the user.',
            },
          ],
          publishedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
    })
    const harness = createHarness({
      mine: {
        publisher: { handle: 'ada', since: '2026-11-01' },
        listings: [heldListing, privateWithHints],
        storage: { bytes: 180, limit: 10_000 },
      },
    })

    const res = await harness.tools.call(CALLER, MARKET_MINE, {})
    expect(res.isError).toBeUndefined()
    const text = (res.content[0] as { type: 'text'; text: string }).text
    expect(text).toContain('[download-and-run] skills/helper/SKILL.md:12:')
    expect(text).toContain('[conceal-from-user] SKILL.md:4:')
    expect(text).toContain('private live; public review trigger')
    const structured = res.structuredContent as {
      listings: Array<{ versions: Array<{ holdReason?: string; findings?: unknown[] }> }>
    }
    expect(structured.listings[0]!.versions[0]!.holdReason).toBe('scan_review')
    expect(structured.listings[0]!.versions[0]!.findings).toHaveLength(1)
    expect(structured.listings[1]!.versions[0]!.findings).toHaveLength(1)
  })

  it('deletes a private listing via marketplace_delete after card confirmation, and refuses non-private ones', async () => {
    const priv = makeListing({ id: 'priv234567', slug: 'old-draft', visibility: 'private' })
    const pub = makeListing({ id: 'publ234567', slug: 'public-one', visibility: 'public' })
    const mine: MarketMine = {
      publisher: { handle: 'ada', since: '2026-11-01' },
      listings: [priv, pub],
      storage: { bytes: 120, limit: 10_000 },
    }

    // 1. 删除私有条目成功。
    const okHarness = createHarness({ mine })
    const ok = await okHarness.tools.call(CALLER, MARKET_DELETE, { listing: '@ada/old-draft' })
    expect(ok.isError).toBeUndefined()
    expect(okHarness.asks[0]?.action).toBe('delete')
    expect(okHarness.calls.some((c) => c.kind === 'delete' && c.id === 'priv234567')).toBe(true)
    expect(okHarness.forgotten).toEqual(['priv234567'])
    expect(okHarness.settled).toEqual([{ kind: 'deleted' }])
    expect(okHarness.changedCount).toBe(1)
    expect(ok.structuredContent).toEqual({
      deleted: true,
      listing: '@ada/old-draft',
      id: 'priv234567',
    })

    // 2. 用户拒绝确认时不调用删除接口。
    const cancelHarness = createHarness({ mine, answer: { decision: 'later' } })
    const cancelled = await cancelHarness.tools.call(CALLER, MARKET_DELETE, {
      listing: 'priv234567',
    })
    expect(cancelled.isError).toBeUndefined()
    expect(cancelHarness.calls.some((c) => c.kind === 'delete')).toBe(false)
    expect(cancelled.structuredContent).toEqual({ deleted: false })

    // 3. 对公开条目调用 marketplace_delete 被拒绝，不弹卡。
    const pubHarness = createHarness({ mine })
    const refusedPub = await pubHarness.tools.call(CALLER, MARKET_DELETE, {
      listing: '@ada/public-one',
    })
    expect(refusedPub.isError).toBe(true)
    expect((refusedPub.content[0] as { type: 'text'; text: string }).text).toContain(
      'marketplace_unlist',
    )
    expect(pubHarness.asks).toHaveLength(0)

    // 4. 对私有条目误调 marketplace_unlist 时在弹卡前提示改用 marketplace_delete。
    const unlistPriv = await pubHarness.tools.call(CALLER, MARKET_UNLIST, {
      listing: '@ada/old-draft',
    })
    expect(unlistPriv.isError).toBe(true)
    expect((unlistPriv.content[0] as { type: 'text'; text: string }).text).toContain(
      'marketplace_delete',
    )
    expect(pubHarness.asks).toHaveLength(0)
  })

  it('reports package limits in marketplace_check and surfaces held findings in marketplace_publish', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-check-'))
    tempDirs.push(dir)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: sample-skill\ndescription: A sample skill.\n---\n\nRun checks.\n',
    )
    const heldResult = {
      ...makeListing({
        id: 'heldpub234',
        slug: 'sample-skill',
        name: 'Sample Skill',
        visibility: 'public',
        current: null,
        versions: [
          {
            version: '1.0.0',
            notes: '',
            status: 'held',
            bytes: 80,
            files: 1,
            checks: [],
            holdReason: 'scan_review',
            findings: [
              {
                source: 'rules',
                rule: 'download-and-run',
                path: 'SKILL.md',
                line: 6,
                reason: 'Downloads code and runs it in one step.',
              },
            ],
            publishedAt: '2026-12-09T00:00:00.000Z',
          },
        ],
      }),
      held: '1.0.0',
      holdReason: 'scan_review' as const,
    }
    const harness = createHarness({
      mine: {
        publisher: { handle: 'ada', since: '2026-11-01' },
        listings: [],
        storage: { bytes: 0, limit: 10_000 },
      },
      publishResult: heldResult,
    })

    const checked = await harness.tools.call(CALLER, MARKET_CHECK, { path: dir })
    expect(checked.isError).toBeUndefined()
    const checkText = (checked.content[0] as { type: 'text'; text: string }).text
    expect(checkText).toContain(`1/${PUBLISH_LIMITS.files} files`)
    expect(checkText).toContain('10.0 MB')
    expect((checked.structuredContent as { limits: unknown }).limits).toEqual({
      files: PUBLISH_LIMITS.files,
      bytes: PUBLISH_LIMITS.bytes,
    })

    const published = await harness.tools.call(CALLER, MARKET_PUBLISH, {
      path: dir,
      visibility: 'public',
    })
    expect(published.isError).toBeUndefined()
    const pubText = (published.content[0] as { type: 'text'; text: string }).text
    expect(pubText).toContain('[download-and-run] SKILL.md:6:')
    expect(harness.settled[0]).toMatchObject({
      kind: 'published',
      held: true,
      holdReason: 'scan_review',
      findings: [expect.objectContaining({ rule: 'download-and-run', path: 'SKILL.md', line: 6 })],
    })
  })

  it('suggests no publisher name on a first publish, so no part of the email goes public', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'market-first-'))
    tempDirs.push(dir)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: first-skill\ndescription: A first skill.\n---\nBody.\n',
    )
    const harness = createHarness({
      mine: { publisher: null, listings: [], storage: { bytes: 0, limit: 10_000 } },
      publishResult: makeListing(),
    })

    await harness.tools.call(CALLER, MARKET_PUBLISH, { path: dir })

    expect(harness.asks[0]?.publisher).toEqual({ suggested: '' })
  })
})

describe('a refused publish', () => {
  const MINE: MarketMine = {
    publisher: { handle: 'ada', since: '2026-11-01' },
    listings: [],
    storage: { bytes: 0, limit: 10_000 },
  }
  const problems = [
    { path: 'plugin.json', message: 'background is not a permission a plugin may ask for.' },
    { path: 'plugin.json', message: 'network.listen is not a permission a plugin may ask for.' },
    { path: 'manifest', message: 'description is missing.' },
  ]
  const refusal: MarketFailure = {
    code: 'check_failed',
    status: 422,
    message: 'The version did not pass its checks',
    problems,
  }

  async function setup() {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-refused-'))
    const data = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-drafts-'))
    tempDirs.push(dir, data)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: sample-skill\ndescription: A sample skill.\n---\n\nRun checks.\n',
    )
    let drafts = new PublishDrafts(data, () => {})
    return {
      dir,
      /** The tools as after a restart, which know only what was saved. */
      async restarted(more: Partial<Parameters<typeof createHarness>[0]> = {}) {
        await drafts.flush()
        drafts = new PublishDrafts(data, () => {})
        await drafts.ready
        return createHarness({ mine: MINE, ...more, drafts }).tools
      },
    }
  }
  const page = async (tools: MarketTools) =>
    (await tools.published()).drafts.map((draft) => draft.problems)
  const mineOf = async (tools: MarketTools) => {
    const answer = await tools.call(CALLER, MARKET_MINE, {})
    const { drafts } = answer.structuredContent as { drafts: { problems?: unknown }[] }
    return { text: (answer.content[0] as { text: string }).text, drafts }
  }
  const byHand = { draftId: null, visibility: null, notes: null } as const

  it('keeps every problem over a restart, on the page and in marketplace_mine', async () => {
    const { dir, restarted } = await setup()
    const asked = await (await restarted({ refusal })).call(CALLER, MARKET_PUBLISH, { path: dir })
    expect(asked.isError).toBe(true)

    const tools = await restarted()
    expect(await page(tools)).toEqual([problems])
    const mine = await mineOf(tools)
    expect(mine.drafts).toEqual([expect.objectContaining({ problems })])
    for (const { path: file, message } of problems) {
      expect(mine.text).toContain(`${file}: ${message}`)
    }
  })

  it('keeps them until a version passes, not when one is put off or never arrives', async () => {
    const { dir, restarted } = await setup()
    await expect((await restarted({ refusal })).publishFolder(dir, byHand)).rejects.toThrow()

    const network: MarketFailure = { code: 'network', status: null, message: 'Offline' }
    const offline = await restarted({ refusal: network })
    await expect(offline.publishFolder(dir, byHand)).rejects.toThrow()
    expect(await page(await restarted())).toEqual([problems])

    const later: MarketAnswer = { decision: 'later' }
    await (await restarted({ answer: later })).call(CALLER, MARKET_PUBLISH, { path: dir })
    expect(await page(await restarted())).toEqual([problems])

    await (await restarted({ publishResult: makeListing() })).publishFolder(dir, byHand)
    const passed = await restarted()
    expect(await page(passed)).toEqual([])
    expect((await mineOf(passed)).drafts).toEqual([])
  })
})

describe('a first publish’s listing text', () => {
  const MINE: MarketMine = {
    publisher: { handle: 'ada', since: '2026-11-01' },
    listings: [],
    storage: { bytes: 0, limit: 10_000 },
  }
  const LONG =
    'Writes the changelog from merged pull requests. One line each, newest first, grouped by type.'

  async function skill(description = LONG): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-text-'))
    tempDirs.push(dir)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      `---\nname: sample-skill\ndescription: ${description}\n---\n\nRun checks.\n`,
    )
    return dir
  }

  const answer = { draftId: null, visibility: null, notes: null } as const
  const published = (calls: MarketCall[]) => {
    const call = calls.find((c) => c.kind === 'publish')
    return call?.kind === 'publish' ? call.manifest : null
  }

  it('offers the one line within the limit and the whole text as the about text', async () => {
    const dir = await skill()
    const harness = createHarness({ mine: MINE })
    const plan = await harness.tools.checkFolder(dir, null)
    expect(plan.problems).toEqual([])
    expect(Array.from(plan.ask!.item.description).length).toBeLessThanOrEqual(LISTING_LINE_CHARS)
    expect(plan.about).toBe(LONG)
  })

  it('lists it as the files gave it when the publisher changed nothing', async () => {
    const dir = await skill()
    const harness = createHarness({ mine: MINE, publishResult: makeListing() })
    const plan = await harness.tools.checkFolder(dir, null)
    await harness.tools.publishFolder(dir, answer)
    expect(published(harness.calls)).toMatchObject({
      name: 'Sample skill',
      description: plan.ask!.item.description,
      about: LONG,
    })
  })

  it('sends the folder’s screenshots the page kept, and says why one is missing', async () => {
    const dir = await skill()
    const harness = createHarness({ mine: MINE, publishResult: makeListing() })
    const screenshots = [{ path: 'SKILL.md' }, { type: 'image/png' as const, data: 'AAAA' }]
    const sent = await harness.tools.publishFolder(dir, { ...answer, listing: { screenshots } })
    expect(published(harness.calls)?.screenshots).toEqual(['SKILL.md'])
    expect(sent.screenshotsError).toContain('is not a PNG')
    expect(harness.calls.map((call) => call.kind)).not.toContain('screenshot')
  })

  it('lists it with the text the publisher wrote, and leaves out an emptied about text', async () => {
    const dir = await skill()
    const harness = createHarness({ mine: MINE, publishResult: makeListing() })
    await harness.tools.publishFolder(dir, {
      ...answer,
      listing: { name: 'Changelog writer', description: 'Writes your changelog.', about: '' },
    })
    const manifest = published(harness.calls)
    expect(manifest).toMatchObject({
      name: 'Changelog writer',
      description: 'Writes your changelog.',
    })
    expect(manifest).not.toHaveProperty('about')
  })

  it('holds a first publish whose one line is too long until the publisher shortens it', async () => {
    const line = 'Writes the changelog from merged pull requests, one line each, newest first.'
    const dir = await skill(line)
    const harness = createHarness({ mine: MINE, publishResult: makeListing() })
    const plan = await harness.tools.checkFolder(dir, null)
    expect(plan.ask!.item.description).toBe(line)
    expect(plan.listing?.issues).toEqual([
      {
        path: 'description',
        field: 'description',
        language: 'en',
        problem: 'long',
        over: 16,
        wide: false,
      },
    ])
    await expect(harness.tools.publishFolder(dir, answer)).rejects.toMatchObject({
      data: { problems: [expect.objectContaining({ path: 'SKILL.md' })] },
    })
    expect(published(harness.calls)).toBeNull()
    await harness.tools.publishFolder(dir, {
      ...answer,
      listing: { description: 'Writes your changelog.' },
    })
    expect(published(harness.calls)).toMatchObject({ description: 'Writes your changelog.' })
  })

  it('names only what the service takes with a version, and asks for no English', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'market-text-'))
    tempDirs.push(dir)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: changelog\ndescription: 整理更新日志。\n---\n\nRun checks.\n',
    )
    await mkdir(path.join(dir, '.kettu'))
    await writeFile(
      path.join(dir, '.kettu', 'listing.json'),
      JSON.stringify({
        name: '更新日志',
        category: 'dev',
        tags: ['changelog'],
        examples: { 'zh-CN': ['写更新日志'] },
        homepage: 'https://example.com',
        license: 'MIT',
      }),
    )
    const harness = createHarness({ mine: MINE, publishResult: makeListing() })
    const plan = await harness.tools.checkFolder(dir, null)
    expect(plan.problems).toEqual([])
    await harness.tools.publishFolder(dir, {
      ...answer,
      listing: { categories: ['dev'], locales: { en: { name: 'Changelog' } }, license: 'MIT' },
    })
    const taken = ['slug', 'name', 'kind', 'description', 'about', 'version', 'visibility', 'adds']
    expect(Object.keys(published(harness.calls)!).filter((key) => !taken.includes(key))).toEqual([])
  })

  it('sends the listing text its files give with a first publish only', async () => {
    vi.spyOn(await import('@shared/yuyu/features'), 'LISTING_TEXT', 'get').mockReturnValue(true)
    const dir = await skill()
    await mkdir(path.join(dir, '.kettu'))
    await writeFile(
      path.join(dir, '.kettu', 'listing.json'),
      JSON.stringify({
        category: 'dev',
        examples: { en: ['Write the changelog'] },
        locales: { 'zh-CN': { name: '更新日志', description: '整理更新日志。' } },
      }),
    )
    const first = createHarness({ mine: MINE, publishResult: makeListing() })
    const plan = await first.tools.checkFolder(dir, null)
    expect(plan.listing).toMatchObject({ missingLanguages: [], issues: [] })
    await first.tools.publishFolder(dir, answer)
    expect(published(first.calls)).toMatchObject({
      category: 'dev',
      language: 'en',
      examples: { en: ['Write the changelog'] },
      locales: { 'zh-CN': { name: '更新日志', description: '整理更新日志。' } },
    })
    const existing = makeListing({ slug: 'sample-skill' })
    const next = createHarness({ mine: { ...MINE, listings: [existing] }, publishResult: existing })
    await next.tools.publishFolder(dir, answer)
    const manifest = published(next.calls)
    expect(manifest).not.toHaveProperty('locales')
    expect(manifest).not.toHaveProperty('category')
  })

  it('keeps a listing’s own text when a new version is published', async () => {
    const dir = await skill()
    const existing = makeListing({
      slug: 'sample-skill',
      name: 'Old name',
      description: 'Old line.',
    })
    const harness = createHarness({
      mine: { ...MINE, listings: [existing] },
      publishResult: existing,
    })
    await harness.tools.publishFolder(dir, {
      ...answer,
      listing: { name: 'New name', description: 'New line.', about: 'New about.' },
    })
    const manifest = published(harness.calls)
    expect(manifest).toMatchObject({ version: '1.0.1', name: 'Sample skill' })
    expect(manifest?.description).not.toBe('New line.')
    expect(manifest?.about).toBe(LONG)
  })

  it('omits unsupported feedback from new versions and first publishes', async () => {
    const dir = await skill()
    const existing = makeListing({ slug: 'sample-skill' })
    const listed = { mine: { ...MINE, listings: [existing] }, publishResult: existing }

    const page = createHarness(listed)
    await page.tools.publishFolder(dir, { ...answer, version: '1.1.0', fixes: ['fb1', 'fb2'] })
    expect(published(page.calls)).toMatchObject({ version: '1.1.0' })
    expect(published(page.calls)).not.toHaveProperty('fixes')

    // Neither the request nor a client answer may opt into an unsupported service.
    const card = createHarness({
      ...listed,
      answer: { decision: 'confirm', visibility: null, notes: null, fixes: ['fb2'] },
    })
    await card.tools.call(CALLER, MARKET_PUBLISH, { path: dir, fixes: ['fb1', 'fb2'] })
    expect(card.asks[0]).toBeDefined()
    expect(card.asks[0]).not.toHaveProperty('fixes')
    expect(published(card.calls)).not.toHaveProperty('fixes')

    const first = createHarness({ mine: MINE, publishResult: existing })
    await first.tools.publishFolder(dir, { ...answer, fixes: ['fb1'] })
    expect(published(first.calls)).not.toHaveProperty('fixes')
  })
})

describe('an avatar pack that misses states', () => {
  it('uploads nothing, as a new listing or a new version, from the page or an agent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-avatars-'))
    tempDirs.push(dir)
    await mkdir(path.join(dir, 'assets'))
    await writeFile(
      path.join(dir, 'assets', 'owl.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><circle cx="4" cy="4" r="3"/></svg>',
    )
    const states = { idle: 'assets/owl.svg', done: 'assets/owl.svg' }
    await writeFile(
      path.join(dir, 'avatars.json'),
      JSON.stringify({
        format: 1,
        id: 'paper-pals',
        version: '1.1.0',
        name: 'Paper Pals',
        description: 'Paper friends.',
        avatars: [{ id: 'owl', name: 'Owl', mode: 'tinted', states }],
      }),
    )
    const problem = {
      path: 'avatars.json',
      message: expect.stringContaining('Owl (owl) is missing working, needs, paused.'),
    }
    const listed = makeListing({ slug: 'paper-pals', kind: 'avatar-pack' })
    for (const listings of [[], [listed]]) {
      const harness = createHarness({
        mine: {
          publisher: { handle: 'ada', since: '2026-11-01' },
          listings,
          storage: { bytes: 0, limit: 10_000 },
        },
        tier: 'full',
      })
      await expect(
        harness.tools.publishFolder(dir, { draftId: null, visibility: null, notes: null }),
      ).rejects.toMatchObject({ data: { problems: [expect.objectContaining(problem)] } })
      const answer = await harness.tools.call(CALLER, MARKET_PUBLISH, { path: dir })
      expect(answer).toMatchObject({ isError: true, structuredContent: { problems: [problem] } })
      expect(harness.calls.map((call) => call.kind)).not.toContain('publish')
    }
  })
})

describe.each(['full', 'ask'] as const)('Marketplace cards in the %s tier', (tier) => {
  const MINE: MarketMine = {
    publisher: { handle: 'ada', since: '2026-11-01' },
    listings: [],
    storage: { bytes: 0, limit: 10_000 },
  }

  /** Calls a tool whose card is answered Not now, so only an action done without asking happens. */
  async function put(name: string, args: Record<string, unknown>, mine: MarketMine = MINE) {
    const harness = createHarness({
      mine,
      publishResult: makeListing(),
      tier,
      answer: { decision: 'later' },
    })
    // Not now keeps a publish as a draft, which this harness refuses to store.
    await harness.tools.call(CALLER, name, args).catch(() => null)
    return harness
  }

  async function skill(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-mkt-tier-'))
    tempDirs.push(dir)
    await writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: sample-skill\ndescription: Writes the changelog.\n---\n\nRun checks.\n',
    )
    return dir
  }

  it.each([{}, { visibility: 'public' }, { visibility: 'private' }])(
    'uploads nothing until the user answers: %o',
    async (args) => {
      const dir = await skill()
      const harness = await put(MARKET_PUBLISH, { path: dir, ...args })
      expect(harness.asks).toHaveLength(1)
      expect(harness.asks[0]).toMatchObject({ action: 'publish', path: dir })
      expect(harness.records).toHaveLength(0)
      expect(harness.calls.some((call) => call.kind === 'publish')).toBe(false)
    },
  )

  it('leaves a first publish’s publisher name to the user', async () => {
    const harness = await put(MARKET_PUBLISH, { path: await skill() }, { ...MINE, publisher: null })
    expect(harness.asks[0]?.publisher).toEqual({ suggested: '' })
    expect(harness.calls.some((call) => call.kind === 'set-publisher')).toBe(false)
  })

  it('unlists and deletes nothing until the user answers', async () => {
    const mine: MarketMine = {
      ...MINE,
      listings: [
        makeListing({ id: 'publ234567', slug: 'public-one', visibility: 'public' }),
        makeListing({ id: 'priv234567', slug: 'private-one', visibility: 'private' }),
      ],
    }
    for (const [tool, listing, kind] of [
      [MARKET_UNLIST, '@ada/public-one', 'update'],
      [MARKET_DELETE, '@ada/private-one', 'delete'],
    ] as const) {
      const harness = await put(tool, { listing }, mine)
      expect(harness.asks, tool).toHaveLength(1)
      expect(harness.records, tool).toHaveLength(0)
      expect(harness.calls.some((call) => call.kind === kind)).toBe(false)
    }
  })

  it('carries minKettuVersion 0.2.18 in check, ask, and published manifest when workflow sets limits.parallel', async () => {
    const parallelDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-publish-parallel-'))
    const defaultDir = await mkdtemp(path.join(os.tmpdir(), 'kettu-publish-default-'))
    try {
      await writeFile(
        path.join(parallelDir, 'workflow.yaml'),
        `format: 2
name: Parallel Pipeline
description: Runs five steps concurrently.
limits:
  parallel: 5
steps:
  - id: run
    name: Run
    prompt: Execute work.
    next: done
`,
      )
      await writeFile(
        path.join(defaultDir, 'workflow.yaml'),
        `format: 2
name: Default Pipeline
description: Runs with default concurrency.
steps:
  - id: run
    name: Run
    prompt: Execute work.
    next: done
`,
      )

      const workflowListing = makeListing({
        slug: 'parallel-pipeline',
        name: 'Parallel Pipeline',
        kind: 'workflow',
        minKettuVersion: SINCE_KETTU_0_1_109,
      })
      const harness = createHarness({
        tier,
        mine: MINE,
        publishResult: workflowListing,
        answer: { decision: 'confirm', visibility: 'public', notes: null },
      })

      const checked = await harness.tools.call(CALLER, MARKET_CHECK, { path: parallelDir })
      expect(checked.structuredContent).toMatchObject({
        ready: true,
        minKettuVersion: SINCE_KETTU_0_1_109,
      })
      expect((checked.content[0] as { text: string }).text).toContain(SINCE_KETTU_0_1_109)

      await harness.tools.call(CALLER, MARKET_PUBLISH, { path: parallelDir })
      expect(harness.asks[0]).toMatchObject({ minKettuVersion: SINCE_KETTU_0_1_109 })
      const publishCall = harness.calls.find((c) => c.kind === 'publish')
      expect(publishCall).toBeDefined()
      expect(
        (publishCall as Extract<MarketCall, { kind: 'publish' }>).manifest.minKettuVersion,
      ).toBe(SINCE_KETTU_0_1_109)

      // A workflow without limits.parallel omits minKettuVersion from check, ask, and manifest.
      const defaultHarness = createHarness({
        tier,
        mine: MINE,
        publishResult: makeListing({
          slug: 'default-pipeline',
          name: 'Default Pipeline',
          kind: 'workflow',
        }),
        answer: { decision: 'confirm', visibility: 'public', notes: null },
      })
      const defaultChecked = await defaultHarness.tools.call(CALLER, MARKET_CHECK, {
        path: defaultDir,
      })
      expect(defaultChecked.structuredContent).not.toHaveProperty('minKettuVersion')
      await defaultHarness.tools.call(CALLER, MARKET_PUBLISH, { path: defaultDir })
      expect(defaultHarness.asks[0]?.minKettuVersion).toBeUndefined()
      const defaultPublishCall = defaultHarness.calls.find((c) => c.kind === 'publish')
      expect(
        (defaultPublishCall as Extract<MarketCall, { kind: 'publish' }>).manifest.minKettuVersion,
      ).toBeUndefined()
    } finally {
      await rm(parallelDir, { recursive: true, force: true })
      await rm(defaultDir, { recursive: true, force: true })
    }
  })
})

describe('Standalone workflow publishing (#2437)', () => {
  it('checks and packs only the chosen own workflow file from <userData>/workflows/<id>.yaml', async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'kettu-own-wf-publish-'))
    const wfDir = path.join(userData, 'workflows')
    const makeYaml = (name: string, prompt: string) => `format: 1
name: ${name}
description: Runs ${name}.
steps:
  - id: run
    name: Run
    prompt: ${prompt}
    outcomes:
      - name: Done
        end: done
`
    try {
      const library = new WorkflowLibrary({
        dir: wfDir,
        file: workflowsFile(userData, () => {}),
        knownTools: () => ({ mcp: new Set(), skills: new Set() }),
        log: () => {},
      })
      await library.load()
      const selectedYaml = makeYaml('Ship Checklist', 'SELECTED_WORKFLOW_BODY_MARKER')
      const selected = await library.add({
        kind: 'file',
        name: 'ship-checklist.yaml',
        text: selectedYaml,
      })
      await library.approve(selected.id, selected.hash!)
      await library.add({
        kind: 'file',
        name: 'other-alpha.yaml',
        text: makeYaml('Other Alpha', 'OTHER_ALPHA_MARKER'),
      })
      await library.add({
        kind: 'file',
        name: 'other-beta.yaml',
        text: makeYaml('Other Beta', 'OTHER_BETA_MARKER'),
      })
      // A sibling literally named workflow.yaml plus pending/ must never leak into the bundle.
      await writeFile(
        path.join(wfDir, 'workflow.yaml'),
        makeYaml('Decoy Root Workflow', 'DECOY_WORKFLOW_YAML_MARKER'),
      )
      await mkdir(path.join(wfDir, 'pending'), { recursive: true })
      await writeFile(
        path.join(wfDir, 'pending', `${selected.id}.yaml`),
        makeYaml('Pending Copy', 'PENDING_COPY_MARKER'),
      )
      await library.flush()

      const targetFile = selected.file!
      expect(path.dirname(targetFile)).toBe(wfDir)

      const listing = makeListing({
        id: 'wfpub23456',
        slug: 'ship-checklist',
        name: 'Ship Checklist',
        kind: 'workflow',
        description: 'Runs Ship Checklist.',
      })
      const drafts = new PublishDrafts(userData, () => {})
      await drafts.ready
      const harness = createHarness({
        mine: {
          publisher: { handle: 'ada', since: '2026-12-01' },
          listings: [],
          storage: { bytes: 0, limit: 10_000 },
        },
        publishResult: listing,
        drafts,
      })

      const plan = await harness.tools.checkFolder(targetFile, null)
      expect(plan.problems).toEqual([])
      expect(plan.ask).toMatchObject({
        manifest: 'workflow.yaml',
        path: targetFile,
        item: { kind: 'workflow', slug: 'ship-checklist', name: 'Ship Checklist' },
        files: [{ path: 'workflow.yaml', size: Buffer.byteLength(selectedYaml) }],
      })

      await harness.tools.publishFolder(targetFile, {
        draftId: null,
        visibility: 'private',
        notes: null,
      })
      const publishCall = harness.calls.find(
        (call): call is Extract<MarketCall, { kind: 'publish' }> => call.kind === 'publish',
      )
      expect(publishCall).toBeDefined()
      expect(publishCall!.files).toHaveLength(1)
      expect(publishCall!.files[0]!.path).toBe('workflow.yaml')
      const uploadedText = Buffer.from(publishCall!.files[0]!.data, 'base64').toString('utf8')
      expect(uploadedText).toBe(selectedYaml)
      expect(drafts.origins()[listing.id]?.path).toBe(targetFile)

      // Verify the multipart FormData body MarketApi.publish sends contains only manifest + workflow.yaml.
      let multipartBody = ''
      const stubFetch: typeof fetch = async (_url, init) => {
        multipartBody = Buffer.from(init?.body as Uint8Array).toString('utf8')
        return new Response(JSON.stringify({ listing }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      const api = new MarketApi({ base: 'https://market.example', token: 't1', fetch: stubFetch })
      await api.publish(
        publishCall!.manifest,
        publishCall!.files.map((file) => ({
          path: file.path,
          bytes: new Uint8Array(Buffer.from(file.data, 'base64')),
        })),
      )
      expect(multipartBody).toContain('name="workflow.yaml"; filename="workflow.yaml"')
      expect(multipartBody).toContain('SELECTED_WORKFLOW_BODY_MARKER')
      expect(multipartBody).not.toContain('DECOY_WORKFLOW_YAML_MARKER')
      expect(multipartBody).not.toContain('OTHER_ALPHA_MARKER')
      expect(multipartBody).not.toContain('OTHER_BETA_MARKER')
      expect(multipartBody).not.toContain('PENDING_COPY_MARKER')
      expect(multipartBody).not.toContain('approved/')
      expect(multipartBody).not.toContain('pending/')
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })
})
