import type { DataLaneRouteKind } from './data-lane'

export function mediaRoute(route: DataLaneRouteKind | undefined): boolean {
  return route === 'direct' || route === 'lan-direct' || route === 'p2p'
}

export function mediaDevice(kind: string): boolean {
  return kind === 'desktop' || kind === 'ios' || kind === 'android' || kind === 'harmonyos'
}
