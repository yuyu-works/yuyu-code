import { CLOUD_SHARING, TEAM_INSTANCES } from '@shared/yuyu/features'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { allowsPagePublishing } from '@shared/instances'
import type { YuyuApi } from '@shared/ipc'
import type {
  PublishedArtifact,
  ShareAccess,
  SharingConnectResult,
  SharingOpenResult,
  SharingResult,
  SharingStatus,
  SharingTarget,
} from '@shared/sharing'
import { errorMessage } from '@renderer/lib/host'
import { useInstancesStore, usePagePublishing } from './instances'

export interface SharingStore {
  /** What main has: the accounts and every published page; null until the first read. */
  status: SharingStatus | null
  /** Some paired hosts signal a policy only while they block publishing. */
  checksPolicy: boolean
  /** A previous connection's pages can still be stopped, but cannot authorize a publish. */
  statusRead: 'waiting' | 'failed' | 'retrying' | 'ready'
  /** Older hosts update existing pages even when asked for a different target. */
  hostedIds: ReadonlySet<string>
}

/** A host's sharing: what it has, and the calls that change it. */
export interface Sharing {
  setStatus(status: SharingStatus): void
  invalidateStatus(): void
  loadStatus(): Promise<void>
  retryStatus(): void
  useSharingStore: UseBoundStore<StoreApi<SharingStore>>
  connect(token: string, accountId: string | null): Promise<SharingConnectResult>
  remove(): Promise<SharingResult>
  /** Reads the Kettu account's pages and storage again, as a view that shows them opens. */
  refresh(): Promise<SharingResult>
  publish(
    id: string,
    version: number,
    target: SharingTarget,
    access: ShareAccess,
    code?: string | null,
  ): Promise<SharingResult>
  update(id: string, version: number): Promise<SharingResult>
  setAccess(id: string, access: ShareAccess, code?: string | null): Promise<SharingResult>
  setCode(id: string, code: string): Promise<SharingResult>
  newCode(id: string): Promise<SharingResult>
  openLink(id: string): Promise<SharingOpenResult>
  /** How many people look at the artifact's page on Kettu now; null when nobody can say. */
  visitors(id: string): Promise<number | null>
  unpublish(id: string): Promise<SharingResult>
  /** A page no artifact is known to have, by the page's own id. */
  openPage(ref: string): Promise<SharingOpenResult>
  stopPage(ref: string): Promise<SharingResult>
  setAuto(enabled: boolean): Promise<SharingResult>
}

function failure(error: unknown): SharingResult {
  console.error('A sharing request failed', error)
  return { failed: 'failed', message: errorMessage(error) }
}

/** The sharing of the host `api` reaches: this computer's main, or another host's parent. */
export function createSharing(api: () => YuyuApi['sharing'], paired = false): Sharing {
  const useSharingStore = create<SharingStore>()(() => ({
    status: null,
    checksPolicy: false,
    statusRead: 'ready',
    hostedIds: new Set<string>(),
  }))
  let sequence = 0
  let latest = 0
  let firstOnConnection = 0
  // An older paired host can still advertise hosted pages, visitors and auto-publishing.
  const setStatus = (status: SharingStatus, order = ++sequence): void => {
    // Even a reply with the same policy may belong to a different account on the old link.
    if (order < firstOnConnection) return
    // A response sent before a company sign-in or sign-out can arrive after its event.
    if (
      order < latest &&
      status.publishingBlocked !== useSharingStore.getState().status?.publishingBlocked
    )
      return
    latest = Math.max(latest, order)
    const rest: SharingStatus = { ...status }
    delete rest.unanswered
    delete rest.unlinked
    useSharingStore.setState({
      // Keep this per host, across an unblock. A missing field alone says nothing about support.
      checksPolicy:
        paired &&
        TEAM_INSTANCES &&
        (status.publishingBlocked === true || useSharingStore.getState().checksPolicy),
      statusRead: 'ready',
      hostedIds: new Set(
        status.published
          .filter((page) => !CLOUD_SHARING && page.target === 'kettu')
          .map((page) => page.id),
      ),
      status: CLOUD_SHARING
        ? status
        : {
            ...rest,
            kettu: { account: null, storage: null },
            auto: { enabled: false, notice: false, blocked: [] },
            published: status.published.filter((page) => page.target === 'cloudflare'),
          },
    })
  }
  const loadStatus = async (): Promise<void> => {
    const order = ++sequence
    try {
      setStatus(await api().status(), order)
    } catch (error) {
      // A change event can already have answered this read, or another connection replaced it.
      if (order > latest && useSharingStore.getState().statusRead !== 'ready') {
        useSharingStore.setState({ statusRead: 'failed' })
      }
      throw error
    }
  }
  const take = (result: SharingResult, order: number): SharingResult => {
    if ('status' in result) setStatus(result.status, order)
    return result
  }
  const call = async (run: () => Promise<SharingResult>): Promise<SharingResult> => {
    const order = ++sequence
    try {
      return take(await run(), order)
    } catch (error) {
      return failure(error)
    }
  }
  // Check both computers after any pending save, even if the popover has since closed.
  const publish = (run: () => Promise<SharingResult>): Promise<SharingResult> =>
    useSharingStore.getState().statusRead !== 'ready' ||
    useSharingStore.getState().status?.publishingBlocked ||
    !allowsPagePublishing(useInstancesStore.getState().snapshot)
      ? Promise.resolve<SharingResult>({ failed: 'sharing_disabled', message: null })
      : call(run)
  const open = async (run: () => Promise<SharingOpenResult>): Promise<SharingOpenResult> => {
    try {
      return await run()
    } catch (error) {
      console.error('A sharing request failed', error)
      return { failed: 'failed', message: errorMessage(error) }
    }
  }
  return {
    useSharingStore,
    setStatus,
    invalidateStatus: () => {
      firstOnConnection = ++sequence
      latest = firstOnConnection
      useSharingStore.setState({ statusRead: 'waiting' })
    },
    loadStatus,
    retryStatus: () => {
      if (useSharingStore.getState().statusRead !== 'failed') return
      useSharingStore.setState({ statusRead: 'retrying' })
      // The panel shows the failed state and lets the user try again.
      void loadStatus().catch(() => {})
    },
    connect: async (token, accountId) => {
      const order = ++sequence
      try {
        const result = await api().connect(token, accountId)
        return 'status' in result ? take(result, order) : result
      } catch (error) {
        return failure(error)
      }
    },
    remove: () => call(async () => ({ status: await api().remove() })),
    refresh: () => call(async () => ({ status: await api().refresh() })),
    publish: (id, version, target, access, code) =>
      (!CLOUD_SHARING && target === 'kettu') || useSharingStore.getState().hostedIds.has(id)
        ? Promise.resolve<SharingResult>({ failed: 'not_found', message: null })
        : publish(() => api().publish(id, version, target, access, code)),
    update: (id, version) => publish(() => api().update(id, version)),
    setAccess: (id, access, code) => {
      const page = useSharingStore.getState().status?.published.find((entry) => entry.id === id)
      const widens = access === 'public' || (access === 'code' && page?.access === 'private')
      return (widens ? publish : call)(() => api().setAccess(id, access, code))
    },
    setCode: (id, code) => call(() => api().setCode(id, code)),
    newCode: (id) => call(() => api().newCode(id)),
    openLink: (id) => open(() => api().openLink(id)),
    visitors: async (id) => {
      try {
        return await api().visitors(id)
      } catch (error) {
        console.error('A sharing request failed', error)
        return null
      }
    },
    unpublish: (id) => call(() => api().unpublish(id)),
    openPage: (ref) =>
      !CLOUD_SHARING
        ? Promise.resolve<SharingOpenResult>({ failed: 'not_found', message: null })
        : open(() => api().openPage(ref)),
    stopPage: (ref) =>
      !CLOUD_SHARING
        ? Promise.resolve<SharingResult>({ failed: 'not_found', message: null })
        : call(() => api().stopPage(ref)),
    setAuto: (enabled) => (enabled ? publish : call)(() => api().setAuto(enabled)),
  }
}

/** This computer's sharing, or the web client's host's. */
export const localSharing = createSharing(() => window.kettu.sharing)

export const useSharingStore = localSharing.useSharingStore

/** Both the viewer's current space and the computer that owns the artifact must allow it. */
export function useHostPublishing(sharing: Sharing): boolean {
  const allowed = sharing.useSharingStore(
    (s) => s.statusRead === 'ready' && !s.status?.publishingBlocked,
  )
  return usePagePublishing() && allowed
}

/** Leave a way to retry a failed read or stop a published page on a paired computer. */
export function useSharePanel(sharing: Sharing, id: string): boolean {
  const allowed = usePagePublishing()
  return sharing.useSharingStore(({ statusRead, status }) => {
    if (allowed) {
      if (statusRead === 'ready' && !status?.publishingBlocked) return true
      if (statusRead === 'failed' || statusRead === 'retrying') return true
    }
    if (sharing === localSharing || !status) return false
    return (
      status.published.some((page) => page.id === id && canChange(page, status)) ||
      status.unanswered?.some((page) => page.id === id && !page.otherAccount) === true
    )
  })
}

/** Reads the status and follows main's changes; called once at bootstrap. */
export async function initSharing(): Promise<void> {
  window.kettu.sharing.onChanged(localSharing.setStatus)
  try {
    await localSharing.loadStatus()
  } catch (error) {
    console.error('Could not read the sharing status', error)
  }
}

export const connectSharing = localSharing.connect
export const removeSharing = localSharing.remove
export const refreshSharing = localSharing.refresh
export const publishArtifact = localSharing.publish
export const updateSharedArtifact = localSharing.update
export const setSharedAccess = localSharing.setAccess
export const setSharedCode = localSharing.setCode
export const newSharedCode = localSharing.newCode
export const sharedPageLink = localSharing.openLink
export const sharedPageVisitors = localSharing.visitors
export const unpublishArtifact = localSharing.unpublish
export const setAutoPublish = localSharing.setAuto

/** The page an artifact is published at, from any component that may change. */
export function publishedPage(id: string): PublishedArtifact | null {
  return useSharingStore.getState().status?.published.find((page) => page.id === id) ?? null
}

/** Whether a published page exists for the artifact right now, for the menus. */
export function isPublished(id: string): boolean {
  return publishedPage(id) !== null
}

/** Whether the host's account for the page's target is the one it was published with. */
export function canChange(page: PublishedArtifact, status: SharingStatus): boolean {
  const owner = page.target === 'kettu' ? status.kettu.account : status.cloudflare
  return owner !== null && !page.otherAccount
}
