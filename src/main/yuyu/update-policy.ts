import type { Platform } from '@shared/platform'

/** Only the local Mac app may opt out of its own releases at build time. */
export function appUpdatesDisabled(platform: Platform = process.platform): boolean {
  return platform === 'darwin' && import.meta.env.MAIN_VITE_UPDATE_MODE === 'off'
}
