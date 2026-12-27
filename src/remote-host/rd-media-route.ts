import type { DataLaneRouteKind } from './data-lane'

export function mediaRoute(route: DataLaneRouteKind | undefined): boolean {
  return route === 'direct' || route === 'lan-direct' || route === 'p2p'
}
