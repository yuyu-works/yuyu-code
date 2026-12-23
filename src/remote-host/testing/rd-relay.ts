import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPair } from '@shared/remote/noise'
import { relayHostId } from '@shared/remote/relay'
import type { Transport } from '@shared/remote/transport'
import { ActivityLog } from '../activity'
import { HostClient, type HostClientOptions } from '../client'
import type { OpenRemoteDesktopLanePort } from '../device-remote-desktop'
import { DeviceStore } from '../devices'
import { HostStore } from '../hosts'
import { PairingCodes } from '../pairing'
import { RemoteServer, type RemoteServerOptions } from '../server'
import { hangingTransports, memoryPorts, type HangingTransports } from './memory'

const log = (): void => {}
const publicKey = (key: Uint8Array): string => Buffer.from(key).toString('base64')

/** A real paired Noise host with an in-memory desktop plugin and no network listeners. */
export async function setupRdRelayServer(options: Partial<RemoteServerOptions> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rd-relay-'))
  const [devices, activity, hostKey, deviceKey] = await Promise.all([
    DeviceStore.load(dir, log),
    ActivityLog.load(dir, log),
    generateKeyPair(),
    generateKeyPair(),
  ])
  const account = 'test-account'
  const device = await devices.add({
    publicKey: publicKey(deviceKey.publicKey),
    name: 'Viewer',
    kind: 'desktop',
    platform: 'macOS',
    model: 'Laptop',
    account,
  })
  if (!device) throw new Error('Could not create paired test device')
  const relay = { id: await relayHostId(hostKey.publicKey), urls: ['https://relay.example.test'] }
  const opens: Parameters<OpenRemoteDesktopLanePort>[0][] = []
  const server = new RemoteServer({
    staticKey: hostKey,
    devices,
    activity,
    pairing: new PairingCodes({
      hostKey: hostKey.publicKey,
      addresses: () => [],
      send: () => {},
    }),
    host: { name: 'Workstation', platform: process.platform, version: '1.0.0-test' },
    uploads: path.join(dir, 'uploads'),
    relay: () => relay,
    account: () => account,
    prepareRdRelay: async () => null,
    openRemoteDesktopLanePort: async (params) => {
      opens.push(params)
      const [remote, main] = memoryPorts()
      main.send({ type: 'lane.ack', ok: true })
      return remote
    },
    openAgentPort: async () => memoryPorts()[0],
    changed: () => {},
    log,
    ...options,
  })
  const close = async (): Promise<void> => {
    await server.stop('stopping')
    await rm(dir, { recursive: true, force: true })
  }
  return { server, hostKey, deviceKey, device, account, dir, opens, close }
}

/** Only the dials of the session itself reach the host, the first one and those after `move`. */
export async function setupRdRelayClient(
  env: Awaited<ReturnType<typeof setupRdRelayServer>>,
  overrides: Partial<HostClientOptions>,
  missed: () => Transport = () => {
    throw new Error('Direct path unavailable')
  },
) {
  const hosts = await HostStore.load(path.join(env.dir, 'client'), log)
  const addresses = [{ host: '192.0.2.1', port: 12345 }]
  env.server.setAddresses(addresses)
  const host = await hosts.add({
    ...env.server.options.host,
    publicKey: publicKey(env.hostKey.publicKey),
    deviceName: env.device.name,
    addresses,
    ...env.server.relay(),
  })
  if (!host) throw new Error('Could not create paired test host')
  let reaches = true
  let line: HangingTransports | null = null
  const client = new HostClient({
    key: env.deviceKey,
    hosts,
    account: () => env.account,
    name: () => env.device.name,
    client: { kind: 'desktop', version: '1.0.0-test', platform: 'macOS' },
    networkCheckMs: null,
    changed: () => {},
    pairing: () => {},
    log,
    connect: async () => {
      if (!reaches) return missed()
      reaches = false
      line = hangingTransports()
      env.server.accept(line.host)
      return line.device
    },
    ...overrides,
  })
  client.start()
  /** Breaks the session's connection, which it makes again. */
  const move = (): void => {
    reaches = true
    line?.device.close()
  }
  /** Has the host answer the session no more, while its connection stays. */
  const hang = (): void => line?.hang()
  return { client, hosts, hostId: host.id, move, hang }
}
