// Who may let a saved provider key go to an address it was not entered for.

import { afterEach, expect, it, vi } from 'vitest'
import type { PortDevice } from '@shared/remote/device'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const phone: PortDevice = { id: 'phone', name: 'Phone' }
const OLD = { chat: 'https://old.example.com/v1' }
const NEW = { chat: 'https://new.example.com/v1' }

it('confirms a saved key for a new address from its own window alone', async () => {
  const host = await startTestHost()
  hosts.push(host)
  const window = host.connect()
  const device = host.connect(phone)
  const created = await window.request('providers.create', {
    name: 'Relay',
    endpoints: OLD,
    apiKey: 'sk-test-fixture-000000',
  })
  const providerId = created.id
  const key = async () => (await window.request('providers.get', { providerId }))?.key
  await device.request('providers.update', { providerId, patch: { endpoints: NEW } })
  expect(await key()).toMatchObject({ set: false, unconfirmed: true })

  const shown = { providerId, endpoints: NEW }
  await expect(device.request('providers.confirmKey', shown)).rejects.toMatchObject({
    code: 'forbidden',
  })
  expect(await key()).toMatchObject({ set: false, unconfirmed: true })

  await window.request('providers.confirmKey', shown)
  expect(await key()).toMatchObject({ set: true })
  expect((await key())?.unconfirmed).toBeUndefined()

  // Entering a key for the address works from anywhere.
  const third = { chat: 'https://third.example.com/v1' }
  await window.request('providers.update', { providerId, patch: { endpoints: third } })
  expect(await key()).toMatchObject({ set: false, unconfirmed: true })
  await device.request('providers.setKey', { providerId, apiKey: 'sk-test-fixture-111111' })
  expect(await key()).toMatchObject({ set: true })
})
