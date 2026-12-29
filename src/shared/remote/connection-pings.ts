// Plain pongs carry no id. Keep their order on the channel even across a move to standby and
// back, and across uploads that start or go idle with a keepalive still on the way.
import type { DeviceChannel } from './device-channel'
import { behindOf, keepaliveMessage } from './keepalive'
import type { PathPings } from './paths'
import type { RelayPace } from './relay-pace'
import { isPadded } from './trial'
import type { UploadQueue } from './upload-queue'

interface Probe {
  path?: PathPings | null
  pace?: RelayPace | null
}

const pending = new WeakMap<DeviceChannel, Probe[]>()

export function pinged(
  channel: DeviceChannel,
  path?: PathPings | null,
  uploads?: UploadQueue,
): void {
  let queue = pending.get(channel)
  if (!queue) pending.set(channel, (queue = []))
  if (uploads?.pacing) path?.hold()
  queue.push({ path, pace: uploads?.pinged() })
}

export function takePong(channel: DeviceChannel, value: unknown, path?: PathPings | null): boolean {
  if (keepaliveMessage(value) !== 'pong' || isPadded(value)) return false
  const probe = pending.get(channel)?.shift()
  if (!probe || probe.path !== path) return false
  probe.pace?.answered()
  path?.pong(behindOf(value))
  return true
}
