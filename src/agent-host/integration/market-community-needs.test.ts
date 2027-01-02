import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { MarketCall, MarketListing } from '@shared/market-publish'
import { nextMinor, nextPatch } from '@shared/version'
import { KETTU_VERSION } from '@shared/yuyu/kettu-version'
import { startTestHost, type TestHost } from '../testing/harness'

const sha = (data: string) => createHash('sha256').update(data).digest('hex')

function makeListing(over: Partial<MarketListing> & { id: string }): MarketListing {
  return {
    handle: 'yuyu',
    slug: over.id,
    name: over.id,
    kind: 'agent-plugin',
    description: 'Synthetic test listing.',
    visibility: 'public',
    official: false,
    version: '1.0.0',
    versions: ['1.0.0'],
    installs: 1,
    updatedAt: '2026-12-20T00:00:00.000Z',
    mine: false,
    ...over,
  }
}

const PARALLEL_WORKFLOW = `format: 2
name: Parallel Check
description: Runs five steps at once.
limits:
  parallel: 5
steps:
  - id: run
    name: Run
    prompt: Work.
    next: done
`

describe('AgentHost Marketplace queries', () => {
  const hosts: TestHost[] = []

  afterEach(async () => {
    while (hosts.length > 0) {
      await hosts.pop()!.stop()
    }
  })

  async function bootHost(
    appVersion: string,
    listings: Record<string, MarketListing>,
    filesById: Record<string, Record<string, string>>,
  ): Promise<TestHost> {
    let ref: TestHost | null = null
    const answerCall = (call: MarketCall): unknown => {
      if (call.kind === 'install') return null
      if (call.kind === 'standings') {
        return Object.fromEntries(
          call.ids.map((id) => [
            id,
            { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
          ]),
        )
      }
      if (call.kind === 'listing') {
        const found = listings[call.id]
        if (!found) throw new Error(`missing listing ${call.id}`)
        return found
      }
      if (call.kind === 'version') {
        const files = filesById[call.id] ?? {}
        return {
          files: Object.entries(files).map(([filePath, text]) => ({
            path: filePath,
            size: Buffer.byteLength(text),
            sha256: sha(text),
          })),
        }
      }
      if (call.kind === 'file') {
        const text = filesById[call.id]?.[call.path] ?? ''
        return {
          data: Buffer.from(text).toString('base64'),
          sha256: sha(text),
        }
      }
      throw new Error(`unexpected market call ${call.kind}`)
    }

    const started = await startTestHost({
      appVersion,
      onSent: (message) => {
        if (message.type !== 'host:market-call' || message.call.kind === 'recalls') return
        const { callId, call } = message
        const deliver = () => {
          if (!ref) {
            queueMicrotask(deliver)
            return
          }
          ref.host.marketResult(callId, { result: answerCall(call) as never })
        }
        queueMicrotask(deliver)
      },
    })
    ref = started
    hosts.push(started)
    return started
  }

  it('queries standings for an installed Marketplace plugin with no other installed items', async () => {
    const id = 'abcdefgh23'
    const files = {
      'plugin.json': JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'ship',
        version: '1.0.0',
        extensions: { 'sh.kettu': { format: 1 } },
      }),
      'sh.kettu/commands/ship.md': '---\ndescription: Ships it.\n---\nShip.',
    }
    const started = await bootHost(KETTU_VERSION, { [id]: makeListing({ id }) }, { [id]: files })
    const port = started.connect()
    const { token } = await port.request('plugins.inspect', { source: { kind: 'kettu', id } })
    await port.request('plugins.install', { token })
    const { standings } = await port.request('market.communityInstalled', { refresh: true })
    expect(standings).toEqual({
      [id]: { state: 'listed', current: '1.1.0', versions: ['1.0.0', '1.1.0'] },
    })
  })

  it('compares plugin extensions["sh.kettu"].kettu against KETTU_VERSION rather than appVersion', async () => {
    // The app would satisfy the first range, but its bundled Kettu must not.
    const required = nextPatch([KETTU_VERSION])
    const appVersion = nextMinor([KETTU_VERSION])
    const pluginTooNew = JSON.stringify({
      name: 'future-plugin',
      version: '1.0.0',
      extensions: { 'sh.kettu': { format: 1, kettu: `>=${required}` } },
    })
    const pluginFits = JSON.stringify({
      name: 'current-plugin',
      version: '1.0.0',
      extensions: { 'sh.kettu': { format: 1, kettu: `^${KETTU_VERSION}` } },
    })
    const started = await bootHost(
      appVersion,
      {
        abcdefgh23: makeListing({ id: 'abcdefgh23', kind: 'agent-plugin' }),
        abcdefgh24: makeListing({ id: 'abcdefgh24', kind: 'agent-plugin' }),
      },
      {
        abcdefgh23: { 'plugin.json': pluginTooNew },
        abcdefgh24: { 'plugin.json': pluginFits },
      },
    )
    const port = started.connect()
    expect(await port.request('market.communityNeeds', { id: 'abcdefgh23' })).toEqual({
      kettu: required,
      current: KETTU_VERSION,
    })
    expect(await port.request('market.communityNeeds', { id: 'abcdefgh24' })).toEqual({
      kettu: null,
      current: appVersion,
    })
  })

  it('requires Yuyu Code 0.2.18 when a 0.2.17 host checks a workflow with limits.parallel', async () => {
    const started = await bootHost(
      '0.2.17',
      {
        wflowpar23: makeListing({ id: 'wflowpar23', kind: 'workflow' }),
      },
      {
        wflowpar23: { 'workflow.yaml': PARALLEL_WORKFLOW },
      },
    )
    const port = started.connect()
    expect(await port.request('market.communityNeeds', { id: 'wflowpar23' })).toEqual({
      kettu: '0.2.18',
      current: '0.2.17',
    })
  })
})
