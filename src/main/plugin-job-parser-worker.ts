// Low-privilege parser worker for platform 2 managed job responses.
// Runs in an isolated utility process with empty environment, no secrets, no network access, and
// bounded memory. Streams decompression (<= 96 MiB) and incremental JSON/base64 extraction directly
// to per-item temp files inside the job's output directory.

import { closeSync, createReadStream, openSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import {
  StreamingJobJsonExtractor,
  type ExtractedItemSummary,
  type JsonResultRule,
} from '@shared/plugin-job-json'
import { PLUGIN_JOB_LIMITS, type PluginJobFailureCode } from '@shared/plugin-jobs'

export interface ParserWorkerTask {
  responseFile: string
  contentEncoding: string
  resultSpec: { kind: 'binary' } | JsonResultRule
  pollIdField?: string
  statusField?: string
  outputDir: string
  maxResponseBytes?: number
  maxOutputs?: number
  maxOutputFileBytes?: number
  maxOutputTotalBytes?: number
}

export interface ParserWorkerOutput {
  ok: boolean
  items: (ExtractedItemSummary & { filePath?: string })[]
  pollId?: string
  pollStatus?: string
  errorCode?: PluginJobFailureCode
}

function createDecompressor(encoding: string): Transform | null {
  const norm = encoding.trim().toLowerCase()
  if (!norm || norm === 'identity') return null
  if (norm === 'gzip' || norm === 'x-gzip') return createGunzip()
  if (norm === 'deflate') return createInflate()
  if (norm === 'br') return createBrotliDecompress()
  return null
}

/** Runs the bounded streaming decompression + JSON/base64 extraction into temp files. */
export async function runParserTask(task: ParserWorkerTask): Promise<ParserWorkerOutput> {
  const maxResponseBytes = task.maxResponseBytes ?? PLUGIN_JOB_LIMITS.maxResponseBytes
  const maxFileBytes = task.maxOutputFileBytes ?? PLUGIN_JOB_LIMITS.maxOutputFileBytes
  const encoding = task.contentEncoding.trim().toLowerCase()
  if (
    encoding &&
    encoding !== 'identity' &&
    encoding !== 'gzip' &&
    encoding !== 'x-gzip' &&
    encoding !== 'deflate' &&
    encoding !== 'br'
  ) {
    return { ok: false, items: [], errorCode: 'parse_failed' }
  }

  const decompressor = createDecompressor(encoding)

  if (task.resultSpec.kind === 'binary') {
    const outFile = path.join(task.outputDir, 'raw-0.bin')
    const fd = openSync(outFile, 'w', 0o600)
    let bytes = 0
    try {
      const writer = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          bytes += chunk.byteLength
          if (bytes > maxFileBytes) {
            cb(Object.assign(new Error('Output image too large'), { code: 'YUYU_TOO_LARGE' }))
            return
          }
          writeSync(fd, chunk)
          cb()
        },
      })
      const src = createReadStream(task.responseFile, { highWaterMark: 64 * 1024 })
      if (decompressor) await pipeline(src, decompressor, writer)
      else await pipeline(src, writer)
      closeSync(fd)
      if (bytes === 0) {
        try {
          unlinkSync(outFile)
        } catch {
          // Ignore temp cleanup errors.
        }
        return { ok: false, items: [], errorCode: 'parse_failed' }
      }
      return {
        ok: true,
        items: [{ index: 0, kind: 'binary', bytes, filePath: outFile }],
      }
    } catch (error) {
      try {
        closeSync(fd)
      } catch {
        // Ignore already-closed fd.
      }
      try {
        unlinkSync(outFile)
      } catch {
        // Ignore missing temp file.
      }
      const code = (error as NodeJS.ErrnoException)?.code
      return {
        ok: false,
        items: [],
        errorCode: code === 'YUYU_TOO_LARGE' ? 'too_large' : 'parse_failed',
      }
    }
  }

  const openFds = new Map<number, { fd: number; filePath: string }>()
  const finishedFiles = new Map<number, string>()

  const closeAndDelete = (index: number) => {
    const entry = openFds.get(index)
    if (entry) {
      openFds.delete(index)
      try {
        closeSync(entry.fd)
      } catch {
        // Ignore already-closed fd.
      }
      try {
        unlinkSync(entry.filePath)
      } catch {
        // Ignore missing temp file.
      }
    }
    const done = finishedFiles.get(index)
    if (done) {
      finishedFiles.delete(index)
      try {
        unlinkSync(done)
      } catch {
        // Ignore missing temp file.
      }
    }
  }

  const extractor = new StreamingJobJsonExtractor({
    rule: task.resultSpec,
    pollIdField: task.pollIdField,
    statusField: task.statusField,
    maxResponseBytes,
    maxOutputs: task.maxOutputs ?? PLUGIN_JOB_LIMITS.maxOutputs,
    maxOutputFileBytes: maxFileBytes,
    maxOutputTotalBytes: task.maxOutputTotalBytes ?? PLUGIN_JOB_LIMITS.maxOutputTotalBytes,
    sink: {
      onBinaryStart(index) {
        closeAndDelete(index)
        const filePath = path.join(task.outputDir, `raw-${index}.bin`)
        const fd = openSync(filePath, 'w', 0o600)
        openFds.set(index, { fd, filePath })
      },
      onBinaryChunk(index, chunk) {
        const entry = openFds.get(index)
        if (entry) writeSync(entry.fd, chunk)
      },
      onBinaryDiscard(index) {
        closeAndDelete(index)
      },
      onBinaryFinish(index) {
        const entry = openFds.get(index)
        if (!entry) return
        openFds.delete(index)
        closeSync(entry.fd)
        finishedFiles.set(index, entry.filePath)
      },
    },
  })

  let decompressedBytes = 0
  try {
    const feed = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        decompressedBytes += chunk.byteLength
        if (decompressedBytes > maxResponseBytes) {
          cb(
            Object.assign(new Error('Decompressed response too large'), { code: 'YUYU_TOO_LARGE' }),
          )
          return
        }
        extractor.push(chunk)
        cb()
      },
    })
    const src = createReadStream(task.responseFile, { highWaterMark: 64 * 1024 })
    if (decompressor) await pipeline(src, decompressor, feed)
    else await pipeline(src, feed)
  } catch (error) {
    for (const index of [...openFds.keys(), ...finishedFiles.keys()]) closeAndDelete(index)
    const code = (error as NodeJS.ErrnoException)?.code
    return {
      ok: false,
      items: [],
      errorCode: code === 'YUYU_TOO_LARGE' ? 'too_large' : 'parse_failed',
    }
  }

  for (const index of [...openFds.keys()]) closeAndDelete(index)
  const parsed = extractor.finish()
  if (parsed.errorCode) {
    for (const index of [...finishedFiles.keys()]) closeAndDelete(index)
    return { ok: false, items: [], errorCode: parsed.errorCode }
  }

  return {
    ok: true,
    items: parsed.items.map((item) => ({
      ...item,
      ...(item.kind === 'binary' && finishedFiles.has(item.index)
        ? { filePath: finishedFiles.get(item.index) }
        : {}),
    })),
    ...(parsed.pollId !== undefined ? { pollId: parsed.pollId } : {}),
    ...(parsed.pollStatus !== undefined ? { pollStatus: parsed.pollStatus } : {}),
  }
}

// Entry point when forked as an Electron utilityProcess.
const parentPort = (
  process as NodeJS.Process & {
    parentPort?: {
      once(event: 'message', listener: (ev: { data: unknown }) => void): void
      postMessage(message: unknown): void
    }
  }
).parentPort

if (parentPort) {
  parentPort.once('message', (event) => {
    void runParserTask(event.data as ParserWorkerTask)
      .catch<ParserWorkerOutput>(() => ({ ok: false, items: [], errorCode: 'parse_failed' }))
      .then((output) => {
        parentPort.postMessage(output)
        process.exit(0)
      })
  })
}
