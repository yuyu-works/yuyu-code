import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { createRedactor } from '@shared/log/redact'
import { buildReportFiles, zipReport, type ReportParts } from '@shared/log/report-bundle'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { SensitiveDumpGuard } from './sensitive-dumps'

const SECRET_MARKER = 'YUYU_TEST_SECRET_KEY_9f8a7b6c5d4e'
const AUTH_HEADER_MARKER = 'Bearer YUYU_TEST_AUTH_HEADER_1a2b3c4d'
const SIGNED_URL_MARKER =
  'https://images.example.com/out/12mb.png?X-Amz-Signature=YUYU_TEST_SIGNED_URL_5e6f7a8b&Expires=9999999999'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'yuyu-job-crash-'))
  dirs.push(dir)
  return dir
}

describe('managed plugin job crash reports and dump exclusion (Section 10)', () => {
  it('excludes raw memory dumps from main decrypt, request send, and download crash windows and redacts all three markers from report text and attachments', async () => {
    const dir = await makeTempDir()
    const logDir = path.join(dir, 'logs')
    const crashDir = path.join(dir, 'crashDumps')
    const guardFile = path.join(dir, 'sensitive-dump-windows.json')
    await import('node:fs/promises').then(async (fs) => {
      await fs.mkdir(logDir, { recursive: true })
      await fs.mkdir(crashDir, { recursive: true })
    })

    const baseNow = Date.parse('2026-12-22T10:00:00.000Z')
    let clock = baseNow
    const guard = new SensitiveDumpGuard(guardFile, () => clock)

    // 1. Simulate crash during main-process profile secret decryption (window never closes!).
    clock = baseNow + 10_000
    await guard.enter()
    const decryptDump = path.join(crashDir, 'main-decrypt-crash.dmp')
    await writeFile(decryptDump, Buffer.from(`MDMP ${SECRET_MARKER}`))
    await utimes(decryptDump, new Date(clock + 200), new Date(clock + 200))

    // 2. Simulate crash during request process POST send.
    clock = baseNow + 120_000
    const exitSend = await guard.enter()
    const sendDump = path.join(crashDir, 'request-send-crash.dmp')
    await writeFile(sendDump, Buffer.from(`MDMP ${AUTH_HEADER_MARKER}`))
    await utimes(sendDump, new Date(clock + 500), new Date(clock + 500))
    clock += 1_000
    await exitSend()

    // 3. Simulate crash during request process image download.
    clock = baseNow + 240_000
    const exitDownload = await guard.enter()
    const downloadDump = path.join(crashDir, 'request-download-crash.dmp')
    await writeFile(downloadDump, Buffer.from(`MDMP ${SIGNED_URL_MARKER}`))
    await utimes(downloadDump, new Date(clock + 300), new Date(clock + 300))
    clock += 1_000
    await exitDownload()

    // Unrelated dump far outside any sensitive window.
    const safeDump = path.join(crashDir, 'unrelated-ui-crash.dmp')
    await writeFile(safeDump, Buffer.from('MDMP safe-unrelated-dump'))
    await utimes(safeDump, new Date(baseNow - 600_000), new Date(baseNow - 600_000))

    // Log lines accidentally containing all three markers must be redacted.
    const logTime = new Date(baseNow + 150_000).toISOString()
    await writeFile(
      path.join(logDir, 'main.log'),
      [
        JSON.stringify({
          time: logTime,
          level: 'error',
          process: 'main',
          source: 'plugin-jobs',
          message: `decrypt error api_key=${SECRET_MARKER}`,
        }),
        JSON.stringify({
          time: logTime,
          level: 'error',
          process: 'main',
          source: 'plugin-jobs',
          message: `request failed Authorization: ${AUTH_HEADER_MARKER}`,
        }),
        JSON.stringify({
          time: logTime,
          level: 'error',
          process: 'main',
          source: 'plugin-jobs',
          message: `download failed ${SIGNED_URL_MARKER}`,
        }),
      ].join('\n') + '\n',
    )

    const windows = await guard.windows()
    const parts: ReportParts = {
      request: {
        description: `Crash report ${SECRET_MARKER} ${AUTH_HEADER_MARKER} ${SIGNED_URL_MARKER}`,
        range: { kind: 'hour' },
        extras: ['titles', 'messages', 'verbose', 'dumps'],
        context: null,
      },
      now: baseNow + 300_000,
      parent: { appVersion: '0.2.5' },
      settings: DEFAULT_SETTINGS,
      host: null,
      logDir,
      crashDir,
      screenshot: null,
      sensitiveDumpWindows: windows,
      redact: createRedactor({ secrets: () => [SECRET_MARKER] }),
    }

    const files = await buildReportFiles(parts)
    expect(files.has('crash/main-decrypt-crash.dmp')).toBe(false)
    expect(files.has('crash/request-send-crash.dmp')).toBe(false)
    expect(files.has('crash/request-download-crash.dmp')).toBe(false)
    expect(files.has('crash/unrelated-ui-crash.dmp')).toBe(true)

    const zipBytes = await zipReport(files)
    const zip = await JSZip.loadAsync(zipBytes)
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue
      const buf = Buffer.from(await entry.async('uint8array'))
      const text = buf.toString('utf8')
      expect(text, `file ${name} leaked secret marker`).not.toContain(SECRET_MARKER)
      expect(text, `file ${name} leaked auth marker`).not.toContain(AUTH_HEADER_MARKER)
      expect(text, `file ${name} leaked signed url marker`).not.toContain(
        'YUYU_TEST_SIGNED_URL_5e6f7a8b',
      )
    }
  })
})
