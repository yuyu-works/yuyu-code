// Spawns the low-privilege streaming parser utility process with zero secrets, a minimal env,
// bounded memory, and timeout/abort enforcement.

import { readFile, unlink } from 'node:fs/promises'
import { utilityProcess } from 'electron'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import type { ProcessedImage } from '@shared/plugin-media'
import type { PluginJobFailureCode } from '@shared/plugin-jobs'
import parserWorkerPath from './plugin-job-parser-worker?modulePath'
import type { ParserWorkerOutput, ParserWorkerTask } from './plugin-job-parser-worker'
import { workerEnv } from './worker-env'

const PARSER_TIMEOUT_MS = 60_000

export function parseJobResponseInWorker(
  task: ParserWorkerTask,
  signal: AbortSignal,
): Promise<ParserWorkerOutput> {
  if (signal.aborted) {
    return Promise.resolve({ ok: false, items: [], errorCode: 'cancelled' })
  }
  return new Promise((resolve) => {
    let settled = false
    const child = utilityProcess.fork(parserWorkerPath, [], {
      serviceName: `${PRODUCT_NAME} Plugin Response Parser`,
      execArgv: ['--max-old-space-size=128'],
      // None of the user's environment variables cross into the parser process.
      env: workerEnv(),
    })

    const finish = (output: ParserWorkerOutput) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      try {
        child.kill()
      } catch {
        // Worker already exited.
      }
      resolve(output)
    }

    const onAbort = () => finish({ ok: false, items: [], errorCode: 'cancelled' })
    signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      finish({ ok: false, items: [], errorCode: 'timeout' })
    }, PARSER_TIMEOUT_MS)
    timer.unref?.()

    child.once('message', (data) => {
      const output = data as ParserWorkerOutput
      if (output && typeof output === 'object' && Array.isArray(output.items)) {
        finish(output)
      } else {
        finish({ ok: false, items: [], errorCode: 'parse_failed' })
      }
    })

    child.once('exit', () => {
      finish({ ok: false, items: [], errorCode: 'parse_failed' })
    })

    child.postMessage(task)
  })
}

/**
 * Decodes, strips metadata, re-encodes, and thumbnails one extracted raw image file via Step D's
 * isolated sandbox (`parsePluginImage`), then removes the temporary raw file.
 */
export async function verifyExtractedImageFile(
  filePath: string,
  decodeImage: (bytes: Uint8Array) => Promise<ProcessedImage | null>,
): Promise<{ ok: true; image: ProcessedImage } | { ok: false; errorCode: PluginJobFailureCode }> {
  try {
    const raw = await readFile(filePath)
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
    const processed = await decodeImage(bytes)
    if (!processed) return { ok: false, errorCode: 'parse_failed' }
    return { ok: true, image: processed }
  } catch {
    return { ok: false, errorCode: 'parse_failed' }
  } finally {
    await unlink(filePath).catch(() => {})
  }
}
