// Host-authoritative state for platform 2 managed plugin jobs and their dedicated cost
// confirmation cards. Strictly local desktop host only: paired devices and web clients never
// receive or answer cost confirmation cards.

import { create } from 'zustand'
import type { AttachmentBytes, HostEvent } from '@shared/agent-host'
import type { PluginJobCardView, PluginJobConsentAsk } from '@shared/plugin-jobs'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'

interface PluginJobsState {
  consents: PluginJobConsentAsk[]
  jobsById: Record<string, PluginJobCardView>
  loadingByJob: Record<string, boolean>
  errorByJob: Record<string, string | null>
}

export const usePluginJobs = create<PluginJobsState>()(() => ({
  consents: [],
  jobsById: {},
  loadingByJob: {},
  errorByJob: {},
}))

const inFlightLoads = new Set<string>()

/** Applies local-host job consent and job status events. */
export function receivePluginJobEvent(
  event: HostEvent,
  hostId: string | null,
  isWebClient: boolean,
): boolean {
  if (event.type === 'plugins.jobConsentAsked') {
    if (hostId !== null || isWebClient) return true
    usePluginJobs.setState((state) => {
      const idx = state.consents.findIndex((item) => item.job === event.ask.job)
      if (idx < 0) return { consents: [...state.consents, event.ask] }
      return {
        consents: state.consents.map((item, i) => (i === idx ? event.ask : item)),
      }
    })
    return true
  }
  if (event.type === 'plugins.jobConsentSettled') {
    if (hostId !== null) return true
    usePluginJobs.setState((state) => {
      const consents = state.consents.filter((item) => item.job !== event.job)
      return consents.length === state.consents.length ? state : { consents }
    })
    return true
  }
  if (event.type === 'plugins.jobChanged') {
    if (hostId !== null) return true
    usePluginJobs.setState((state) => {
      const prev = state.jobsById[event.job.job]
      if (prev && prev.sequence > event.job.sequence) return state
      return {
        jobsById: { ...state.jobsById, [event.job.job]: event.job },
        loadingByJob: { ...state.loadingByJob, [event.job.job]: false },
        errorByJob: { ...state.errorByJob, [event.job.job]: null },
      }
    })
    return true
  }
  return false
}

/** Loads any pending cost confirmation cards after local desktop connect or reconnect. */
export async function loadPendingPluginJobConsents(): Promise<void> {
  try {
    const { asks } = await hostAt(null, 'plugins.pendingJobConsents', undefined)
    usePluginJobs.setState({ consents: asks })
  } catch {
    // Older hosts without `plugins.pendingJobConsents` simply have no pending cost cards.
  }
}

/** Drops stale pending cost cards when the local agent host disconnects. */
export function clearLocalPluginJobs(): void {
  usePluginJobs.setState((state) => (state.consents.length ? { consents: [] } : state))
}

/** Removes one cost confirmation card locally after answering or expiry. */
export function dismissPluginJobConsent(job: string): void {
  usePluginJobs.setState((state) => {
    const consents = state.consents.filter((item) => item.job !== job)
    return consents.length === state.consents.length ? state : { consents }
  })
}

/** Hydrates a single host-authoritative job card snapshot. */
export async function loadPluginJob(pluginId: string, job: string, force = false): Promise<void> {
  const state = usePluginJobs.getState()
  if (!force && (state.jobsById[job] || inFlightLoads.has(job))) return
  inFlightLoads.add(job)
  usePluginJobs.setState((current) => ({
    loadingByJob: { ...current.loadingByJob, [job]: true },
    errorByJob: { ...current.errorByJob, [job]: null },
  }))
  try {
    const { job: view } = await hostAt(null, 'plugins.jobGet', { pluginId, job })
    usePluginJobs.setState((current) => ({
      jobsById: view ? { ...current.jobsById, [job]: view } : current.jobsById,
      loadingByJob: { ...current.loadingByJob, [job]: false },
      errorByJob: { ...current.errorByJob, [job]: null },
    }))
  } catch (error) {
    usePluginJobs.setState((current) => ({
      loadingByJob: { ...current.loadingByJob, [job]: false },
      errorByJob: { ...current.errorByJob, [job]: errorMessage(error) },
    }))
  } finally {
    inFlightLoads.delete(job)
  }
}

/** Reads the jobs shown again: what a host changes as it starts reaches no window. */
export async function reloadPluginJobs(): Promise<void> {
  const shown = Object.values(usePluginJobs.getState().jobsById)
  await Promise.all(shown.map(({ pluginId, job }) => loadPluginJob(pluginId, job, true)))
}

export async function cancelPluginJob(pluginId: string, job: string): Promise<void> {
  const { job: updated } = await hostAt(null, 'plugins.jobCancel', { pluginId, job })
  if (updated) {
    usePluginJobs.setState((current) => ({
      jobsById: { ...current.jobsById, [job]: updated },
    }))
  }
}

export async function retryPluginJobDownload(
  pluginId: string,
  job: string,
  index?: number,
): Promise<void> {
  const { job: updated } = await hostAt(null, 'plugins.jobRetryDownload', {
    pluginId,
    job,
    ...(index !== undefined ? { index } : {}),
  })
  if (updated) {
    usePluginJobs.setState((current) => ({
      jobsById: { ...current.jobsById, [job]: updated },
    }))
  }
}

export async function checkPluginJobStatus(pluginId: string, job: string): Promise<void> {
  const { job: updated } = await hostAt(null, 'plugins.jobCheckStatus', { pluginId, job })
  if (updated) {
    usePluginJobs.setState((current) => ({
      jobsById: { ...current.jobsById, [job]: updated },
    }))
  }
}

/** The full picture of one output. The host drops it a while after the job settles. */
export async function readPluginJobImage(
  pluginId: string,
  job: string,
  index: number,
): Promise<AttachmentBytes> {
  const image = await hostAt(null, 'plugins.jobImage', { pluginId, job, index })
  if (!image) throw new Error(i18n.t('yuyu:pluginJobs.image.gone'))
  return image
}
