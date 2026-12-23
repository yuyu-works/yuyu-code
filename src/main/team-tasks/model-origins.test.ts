import { evaluateEffectivePolicy } from '@shared/instances'
import { describe, expect, it } from 'vitest'
import { allowedModelOrigins } from './model-origins'

const origins = (listed: unknown[], narrowed?: string[]) =>
  allowedModelOrigins(listed as never, narrowed).map(({ origin }) => origin)
const cidrsOf = (...cidrs: unknown[]) =>
  allowedModelOrigins([{ origin: 'https://ai.example', cidrs: cidrs as string[] }])[0]?.cidrs

describe('the model services that a team allows', () => {
  it.each([
    'http://ai.example',
    'https://ai.example/v1',
    'https://AI.example',
    'https://localhost',
    'https://localhost.',
    'https://ai.localhost:8443',
    'https://127.0.0.1',
    'https://127.9.9.9:8443',
    'https://0.0.0.0',
    'https://169.254.169.254',
    'https://[::1]',
    'https://[::]',
    'https://[fe80::1]',
    'https://[::ffff:7f00:1]',
    'https://[::7f00:1]',
    'https://[64:ff9b::1]',
    'https://[64:ff9b::7f00:1]',
    'https://[64:ff9b::a9fe:a9fe]',
    'https://[2002:1::1]',
    'https://[2002:7f00:1::1]',
    'https://[2002:a9fe:a9fe::1]',
    'ai.example',
    null,
  ])('never have %s among them', (origin) => {
    expect(origins([{ origin, cidrs: ['10.0.0.0/8'] }])).toEqual([])
  })

  it('are taken as they are named, on public addresses unless they have ranges', () => {
    const listed = ['https://ai.example', 'https://10.1.2.3:8443', 'https://[fd00::1]']
    expect(origins(listed.map((origin) => ({ origin })))).toEqual(listed)
    expect(allowedModelOrigins([{ origin: listed[0]! }])[0]!.cidrs).toEqual([])
    expect(cidrsOf('10.1.0.0/16', 'fd00::/8')).toEqual(['10.1.0.0/16', 'fd00::/8'])
    const wrapped = ['64:ff9b::a01:0/112', '2002:a01::/32', '64:ff9b::5db8:d822/128']
    expect(cidrsOf(...wrapped)).toEqual(wrapped)
  })

  it.each([
    ['127.0.0.0/8'],
    ['127.0.0.1/32'],
    ['0.0.0.0/0'],
    ['126.0.0.0/7'],
    ['169.254.169.254/32'],
    ['::/0'],
    ['::1/128'],
    ['fe80::/10'],
    ['fe80::1/128'],
    ['::ffff:127.0.0.1/128'],
    ['::a00:0/104'],
    ['64:ff9b::/96'],
    ['64:ff9b::7f00:1/128'],
    ['64:ff9b::a9fe:0/112'],
    ['2002::/16'],
    ['2002:7f00:1::/48'],
    ['2002:a9fe:a9fe::/48'],
    ['10.0.0.0'],
    ['10.0.0.0/33'],
    ['10.0.0.0/8/8'],
    [7],
  ])('lose the range %s, and with no other left the service too', (cidr) => {
    expect(cidrsOf(cidr, '10.0.0.0/8')).toEqual(['10.0.0.0/8'])
    expect(cidrsOf(cidr)).toBeUndefined()
  })

  it('are narrowed by what the company set on the computer, and never added to', () => {
    const listed = [{ origin: 'https://ai.example' }, { origin: 'https://b.example' }]
    expect(origins(listed, ['AI.example', 'https://c.example'])).toEqual(['https://ai.example'])
    expect(origins(listed, ['http://ai.example'])).toEqual([])
  })

  const [a, b, c] = ['a.example', 'b.example', 'c.example']

  it.each([
    ['all when neither side has a list', undefined, undefined, [a, b, c]],
    ['those of the computer when only that has a list', [a, b], undefined, [a, b]],
    ['those of the server when only that has a list', undefined, [b, c], [b, c]],
    ['those that both lists name', [a, b], [b, c], [b]],
    ['those that both lists name in their own way', ['https://A.example/v1', b], [a, c], [a]],
    ['none when the lists have none in common', [a], [c], []],
    ['none when the computer has the only list and it is empty', [], undefined, []],
    ['none when the server has the only list and it is empty', undefined, [], []],
  ])('are %s', (_, computer, server, expected) => {
    const { allowedModelEndpoints } = evaluateEffectivePolicy({
      activeInstance: {
        id: '00000000-0000-4000-8000-000000000010',
        origin: 'https://yuyu.company.example',
        mode: 'self-hosted',
        egress: 'internal',
        minimumClientVersion: '0.2.0',
        policy: { policyVersion: 1, allowedModelEndpoints: server },
        lastPolicyVersion: 0,
      },
      managedPolicy: { schemaVersion: 1, policyVersion: 1, allowedModelEndpoints: computer },
      clientVersion: '0.2.5',
    })
    const listed = [a, b, c].map((host) => ({ origin: `https://${host}` }))
    expect(origins(listed, allowedModelEndpoints ?? undefined)).toEqual(
      expected.map((host) => `https://${host}`),
    )
  })
})
