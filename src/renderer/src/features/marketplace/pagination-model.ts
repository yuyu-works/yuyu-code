// Pagination token builder and cursor-buffering hook for Marketplace Discover kind pages.

import { useEffect, useRef, type RefObject } from 'react'
import { useHostScope } from '@renderer/stores/host-scope'
import { communityScopeKey, type CommunityScope } from '@renderer/stores/marketplace'
import { useListMemory } from './list-memory'

export interface MarketPaginationCalcInput<T> {
  rawPage: number
  entries: readonly T[]
  totalCount: number
  totalIsOpen: boolean
  hasMorePages: boolean
  needsFullBuffer?: boolean
  /**
   * Prefix length of `entries` whose relative order is finalized before further server pages load
   * (used by `'recent'` when untimed or older local entries follow server-sorted timed items).
   */
  readyCount?: number
  loadingMore: boolean
  moreError: string | null
  pageSize: number
  localCount: number
  loadedCommunityCount: number
}

export interface MarketPaginationCalcResult<T> {
  page: number
  totalPages: number
  totalCount: number
  maxNavigablePage: number
  shown: readonly T[]
  needsMore: boolean
  neededCommunity: number
  pageLoading: boolean
  pendingSlots: number
  rangeStart: number
  rangeEnd: number
  isLastPage: boolean
}

/** Pure pagination slice and cursor-buffer target calculation for Discover kind pages. */
export function computeMarketPagination<T>({
  rawPage,
  entries,
  totalCount,
  totalIsOpen,
  hasMorePages,
  needsFullBuffer = false,
  readyCount,
  loadingMore,
  moreError,
  pageSize,
  localCount,
  loadedCommunityCount,
}: MarketPaginationCalcInput<T>): MarketPaginationCalcResult<T> {
  const knownTotal = Math.max(totalCount, entries.length)
  const totalPages = Math.max(1, Math.ceil(knownTotal / pageSize))
  const maxNavigablePage = totalIsOpen && hasMorePages ? totalPages + 1 : totalPages
  const page = Math.min(Math.max(1, rawPage), maxNavigablePage)

  const start = (page - 1) * pageSize
  const end = start + pageSize
  const finalizedCount =
    hasMorePages && readyCount !== undefined
      ? Math.min(entries.length, Math.max(0, readyCount))
      : entries.length
  const drainingFull = Boolean(needsFullBuffer && hasMorePages)
  const needsMore = drainingFull || (finalizedCount < end && hasMorePages)
  const pageLoading = loadingMore || (needsMore && !moreError)
  // While draining all pages for client-filtered or A-Z views, hold partial slices behind skeletons
  // so viewed pages never reshuffle as remaining cursor pages arrive (unless an error requires Retry).
  const shown =
    drainingFull && !moreError
      ? []
      : hasMorePages && !moreError && readyCount !== undefined
        ? entries.slice(start, Math.min(end, finalizedCount))
        : entries.slice(start, end)
  const neededCommunity = needsFullBuffer
    ? Number.POSITIVE_INFINITY
    : readyCount !== undefined
      ? Math.max(loadedCommunityCount + 1, loadedCommunityCount + Math.max(0, end - finalizedCount))
      : Math.max(loadedCommunityCount + 1, end - localCount)

  const expectedOnPage =
    totalIsOpen || drainingFull ? pageSize : Math.min(pageSize, Math.max(0, knownTotal - start))
  const pendingSlots = pageLoading ? Math.max(0, expectedOnPage - shown.length) : 0
  const rangeStart = shown.length > 0 ? start + 1 : 0
  const rangeEnd = shown.length > 0 ? start + shown.length : 0
  const isLastPage = !hasMorePages && page >= totalPages

  return {
    page,
    totalPages,
    totalCount: knownTotal,
    maxNavigablePage,
    shown,
    needsMore,
    neededCommunity,
    pageLoading,
    pendingSlots,
    rangeStart,
    rangeEnd,
    isLastPage,
  }
}

export type PaginationToken = number | 'ellipsis-left' | 'ellipsis-right'

/**
 * Builds a compact, fixed-budget (at most 7 slots) sequence of page numbers and ellipses.
 */
export function buildPaginationTokens(currentPage: number, totalPages: number): PaginationToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages))
  const safeCurrent = Math.min(Math.max(1, Math.floor(currentPage)), safeTotal)
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, idx) => idx + 1)
  }
  if (safeCurrent <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis-right', safeTotal]
  }
  if (safeCurrent >= safeTotal - 3) {
    return [
      1,
      'ellipsis-left',
      safeTotal - 4,
      safeTotal - 3,
      safeTotal - 2,
      safeTotal - 1,
      safeTotal,
    ]
  }
  return [
    1,
    'ellipsis-left',
    safeCurrent - 1,
    safeCurrent,
    safeCurrent + 1,
    'ellipsis-right',
    safeTotal,
  ]
}

export interface MarketPaginationState<T> {
  page: number
  totalPages: number
  totalCount: number
  totalIsOpen: boolean
  hasMorePages: boolean
  shown: readonly T[]
  rangeStart: number
  rangeEnd: number
  isLastPage: boolean
  pageLoading: boolean
  pendingSlots: number
  moreError: string | null
  goToPage: (nextPage: number) => void
  retryLoad: () => void
}

/**
 * Paginates a Discover kind list and automatically fetches further cursor pages whenever
 * the selected page extends past the buffered server slice (or when client-side filtering/A-Z
 * sorting needs the full scope buffered before slicing). `list` names the list whose page is
 * remembered while an item page is open; a page that is gone by then shows the last one.
 */
export function useMarketPagination<T>({
  list,
  scopeKey,
  entries,
  totalCount,
  totalIsOpen,
  hasMorePages,
  nextCursor = null,
  needsFullBuffer = false,
  readyCount,
  loadingMore,
  moreError,
  pageSize,
  localCount,
  loadedCommunityCount,
  communityScope,
  sectionRef,
}: {
  list: string
  scopeKey: string
  entries: readonly T[]
  totalCount: number
  totalIsOpen: boolean
  hasMorePages: boolean
  nextCursor?: string | null
  needsFullBuffer?: boolean
  readyCount?: number
  loadingMore: boolean
  moreError: string | null
  pageSize: number
  localCount: number
  loadedCommunityCount: number
  communityScope: CommunityScope
  sectionRef: RefObject<HTMLElement | null>
}): MarketPaginationState<T> {
  const { useMarketplaceStore } = useHostScope()
  const [state, setState] = useListMemory<{ key: string; page: number }>(`${list}.page`, {
    key: scopeKey,
    page: 1,
  })
  const scopeRef = useRef(communityScope)
  const communityKey = communityScopeKey(communityScope)
  useEffect(() => {
    scopeRef.current = communityScope
  }, [communityKey, communityScope])

  const rawPage = state.key === scopeKey ? state.page : 1
  const calc = computeMarketPagination({
    rawPage,
    entries,
    totalCount,
    totalIsOpen,
    hasMorePages,
    needsFullBuffer,
    readyCount,
    loadingMore,
    moreError,
    pageSize,
    localCount,
    loadedCommunityCount,
  })

  useEffect(() => {
    if (!calc.needsMore || moreError) return
    void useMarketplaceStore.getState().ensureCommunityCount(scopeRef.current, calc.neededCommunity)
  }, [
    calc.needsMore,
    calc.neededCommunity,
    moreError,
    loadedCommunityCount,
    nextCursor,
    communityKey,
    useMarketplaceStore,
  ])

  const goToPage = (nextPage: number) => {
    const target = Math.min(Math.max(1, Math.floor(nextPage)), calc.maxNavigablePage)
    if (target === calc.page) return
    setState({ key: scopeKey, page: target })
    const el = sectionRef.current
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.top < 72) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }
  }

  const retryLoad = () => {
    void useMarketplaceStore.getState().loadMoreCommunity(scopeRef.current)
  }

  return {
    page: calc.page,
    totalPages: calc.totalPages,
    totalCount: calc.totalCount,
    totalIsOpen,
    hasMorePages,
    shown: calc.shown,
    rangeStart: calc.rangeStart,
    rangeEnd: calc.rangeEnd,
    isLastPage: calc.isLastPage,
    pageLoading: calc.pageLoading,
    pendingSlots: calc.pendingSlots,
    moreError,
    goToPage,
    retryLoad,
  }
}
