import { CLOUD_SHARING } from '@shared/yuyu/features'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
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

export interface SharingStore {
  /** What main has: the accounts and every published page; null until the first read. */
  status: SharingStatus | null
  /** Older hosts update existing pages even when asked for a different target. */
  hostedIds: ReadonlySet<string>
}

/** A host's sharing: what it has, and the calls that change it. */
export interface Sharing {
  setStatus(status: SharingStatus): void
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
export function createSharing(api: () => YuyuApi['sharing']): Sharing {
  const useSharingStore = create<SharingStore>()(() => ({
    status: null,
    hostedIds: new Set<string>(),
  }))
  // An older paired host can still advertise hosted pages, visitors and auto-publishing.
  const setStatus = (status: SharingStatus): void => {
    const rest: SharingStatus = { ...status }
    delete rest.unanswered
    delete rest.unlinked
    useSharingStore.setState({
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
  const take = (result: SharingResult): SharingResult => {
    if ('status' in result) setStatus(result.status)
    return result
  }
  const call = async (run: () => Promise<SharingResult>): Promise<SharingResult> => {
    try {
      return take(await run())
    } catch (error) {
      return failure(error)
    }
  }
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
    connect: async (token, accountId) => {
      try {
        const result = await api().connect(token, accountId)
        return 'status' in result ? take(result) : result
      } catch (error) {
        return failure(error)
      }
    },
    remove: () => call(async () => ({ status: await api().remove() })),
    refresh: () => call(async () => ({ status: await api().refresh() })),
    publish: (id, version, target, access, code) =>
      (!CLOUD_SHARING && target === 'kettu') || useSharingStore.getState().hostedIds.has(id)
        ? Promise.resolve<SharingResult>({ failed: 'not_found', message: null })
        : call(() => api().publish(id, version, target, access, code)),
    update: (id, version) => call(() => api().update(id, version)),
    setAccess: (id, access, code) => call(() => api().setAccess(id, access, code)),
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
    setAuto: (enabled) => call(() => api().setAuto(enabled)),
  }
}

/** This computer's sharing, or the web client's host's. */
export const localSharing = createSharing(() => window.kettu.sharing)

export const useSharingStore = localSharing.useSharingStore

/** Reads the status and follows main's changes; called once at bootstrap. */
export async function initSharing(): Promise<void> {
  window.kettu.sharing.onChanged(localSharing.setStatus)
  try {
    localSharing.setStatus(await window.kettu.sharing.status())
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
