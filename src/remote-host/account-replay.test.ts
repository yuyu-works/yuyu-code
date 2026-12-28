import { it, expect } from 'vitest'
import { currentPrimitives } from '@shared/remote/primitives'
import { type DevicePush, DEFAULT_CHOICES, LIVE_ACTIVITY_V4 } from '@shared/remote/push'
import { importRelayKey, newRelaySeed, relayHostId } from '@shared/remote/relay'
import { PushSender } from './push-sender'

it.each([200, 503])(
  'discards queued and retryable ends across logins after a slow %i response',
  async (status) => {
    const key = await importRelayKey(await newRelaySeed())
    const hostId = await relayHostId(key.publicKey)
    const pair = await currentPrimitives().generateKeyPair(false)
    const follow = { kind: 'session', sessionId: 's-1' } as const
    const tag = 'f3'.repeat(32)
    const push: DevicePush = {
      target: {
        apns: { token: 'a1'.repeat(32), environment: 'sandbox' },
        activity: {
          update: 'c3'.repeat(32),
          version: LIVE_ACTIVITY_V4,
          follows: [{ token: tag, subject: follow }],
        },
      },
      choices: DEFAULT_CHOICES,
    }
    let token: string | null = null
    const gate = Promise.withResolvers<void>()
    const sent: string[] = []
    const sender = new PushSender({
      key,
      hostId,
      url: 'https://example.invalid',
      hostName: () => 'fixture',
      token: () => token,
      signedOut: () => false,
      device: () => ({ publicKey: Buffer.from(pair.publicKey).toString('base64'), push }),
      shouldSend: () => true,
      retry: { attempts: 2, firstMs: 5, maxMs: 10 },
      log: () => {},
      unregistered: () => {},
      fetch: async (_, init) => {
        sent.push(new Headers(init?.headers).get('authorization') ?? '')
        await gate.promise
        return new Response(null, { status })
      },
    })
    try {
      expect(
        sender.send({
          type: 'follow',
          action: 'end',
          deviceId: 'phone',
          subject: 'follow:session:s-1',
          follow,
          token: tag,
          endPhase: 'done',
        }),
      ).toBe('deferred')
      expect(
        sender.send({
          type: 'activity',
          action: 'end',
          deviceId: 'phone',
          subject: 'activity',
          count: 0,
          sessionId: null,
          title: null,
        }),
      ).toBe('deferred')
      token = 'fixture-A'
      sender.tokenChanged()
      await expect.poll(() => sent.length).toBe(1)
      token = null
      sender.accountChanged()
      token = 'fixture-B'
      sender.accountChanged()
      sender.tokenChanged()
      gate.resolve()
      await expect.poll(() => (sender as unknown as { running: Set<string> }).running.size).toBe(0)
      expect(sent).toEqual(['Bearer fixture-A'])
    } finally {
      gate.resolve()
      sender.stop()
    }
  },
)
