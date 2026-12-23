// Who ended a device's connection and why, as the log says it. Only these words and a close code
// go in, so no address, token or account can.

import type { ClosingReason } from '@shared/remote/protocol'

type Here =
  | 'authorization withdrawn'
  | 'canceled here'
  | 'device stopped answering'
  | 'invalid data'
  | 'node stopped answering'
  | 'replaced by a newer picture'
  | 'session did not come back'
  | 'session ended'

export type ConnectionEnd =
  | 'by the device (canceled)'
  | 'by the device (stream closed)'
  | 'by the device (node code 1000)'
  | `by the node (code ${number})`
  | 'by a broken line (code 1006)'
  | `by this computer (${Here | ClosingReason})`
  | 'with its connection'
  | 'with its window'
  | 'without a close code'

/**
 * What the close code of a socket to a relay's node says; other connections of a device report
 * none. The node passes on with 1000 that the device's end went and gives its own reasons other
 * codes; 1006 is a connection that broke without a close.
 */
export function closedWith(code: number | undefined): ConnectionEnd {
  if (code === undefined) return 'without a close code'
  if (code === 1000) return 'by the device (node code 1000)'
  if (code === 1006) return 'by a broken line (code 1006)'
  return `by the node (code ${code})`
}
