// Native Messaging host helper constants shared between main process and packaging scripts.

import type { Platform } from './platform'
import { NATIVE_MESSAGING_HOST } from '@shared/yuyu/brand'

export const BROWSER_HOST_NAME = 'kettu-browser-host'
export const NATIVE_MESSAGING_HOST_NAME = NATIVE_MESSAGING_HOST

// Deterministic unpacked dev extension ID derived from browser-extension's public dev SPKI key.
export const DEV_BROWSER_EXTENSION_ID = 'nelbkkdgehbchfekkgjeclholjdkanop'

// Official published store extension IDs (Chrome Web Store + Microsoft Edge Add-ons).
export const OFFICIAL_BROWSER_EXTENSION_IDS: readonly string[] = [DEV_BROWSER_EXTENSION_ID]

export function browserHostFile(platform: Platform): string {
  return platform === 'win32' ? `${BROWSER_HOST_NAME}.exe` : BROWSER_HOST_NAME
}
