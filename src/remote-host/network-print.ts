import os, { type NetworkInterfaceInfo } from 'node:os'

/** Transient macOS peer-to-peer and internal virtual interfaces that do not carry host routes. */
const IGNORED_NETWORK_INTERFACE = /^(?:awdl|llw|anpi)/i

/** True when `address` is non-routable link-local (IPv6 `fe80::/10` or IPv4 `169.254.0.0/16`). */
function isLinkLocalAddress(address: string): boolean {
  return (
    /^fe[89ab][0-9a-f]:/i.test(address) ||
    address.startsWith('169.254.') ||
    /^::ffff:169\.254\./i.test(address)
  )
}

/**
 * The routable addresses of this computer's interfaces, which change with the network it is on.
 * Excludes loopback/internal entries, link-local addresses (`fe80::/10`, `169.254.0.0/16`), and
 * volatile macOS peer-to-peer / internal interfaces (`awdl*`, `llw*`, `anpi*`) while preserving
 * routable VPN addresses on `utun*` interfaces.
 */
export function networkPrint(interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  try {
    return Object.entries(interfaces ?? os.networkInterfaces())
      .filter(([name]) => !IGNORED_NETWORK_INTERFACE.test(name))
      .flatMap(([name, entries]) =>
        (entries ?? [])
          .filter((entry) => !entry.internal && !isLinkLocalAddress(entry.address))
          .map((entry) => `${name} ${entry.address}`),
      )
      .sort()
      .join('\n')
  } catch {
    return ''
  }
}

export interface NetworkSnapshot {
  readonly print: string
}

// A return to the same addresses starts a new snapshot. Both ends of a relay
// lane share the observations already made by the client and direct listener.
let current: NetworkSnapshot | undefined
const listeners = new Set<() => void>()

/** Share the client's and listener's existing observations, without another polling timer. */
export function onNetworkChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function observeNetwork(interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): NetworkSnapshot {
  const print = networkPrint(interfaces)
  if (!current || current.print !== print) {
    const previous = current
    current = { print }
    if (previous && print) {
      for (const notify of listeners) notify()
    }
  }
  return current
}

/** Check more often while somebody is watching a desktop. Keep a single timer across windows. */
export function pollNetwork(
  every: number | undefined,
  watching: () => boolean,
  check: () => void,
): () => void {
  const schedule = (): ReturnType<typeof setTimeout> => {
    const timer = setTimeout(
      () => {
        next = schedule()
        check()
      },
      every ?? (watching() ? 2_000 : 5_000),
    )
    timer.unref?.()
    return timer
  }
  let next = schedule()
  return () => clearTimeout(next)
}
