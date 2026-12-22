// Direct public HTTPS network execution for platform 2 managed plugin jobs.
// Enforces no-proxy direct public HTTPS, DNS + socket IP verification, streaming request/response
// bodies up to 96 MiB, exact downloadDomains checks, and credential-free downloads.

import { randomBytes } from 'node:crypto'
import dns from 'node:dns'
import { createReadStream, createWriteStream } from 'node:fs'
import { unlink } from 'node:fs/promises'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import type { Writable } from 'node:stream'
import type { Platform } from '@shared/platform'
import {
  isAllowedDownloadUrl,
  isDirectPublicHttpsUrl,
  isDirectPublicIp,
  PLUGIN_JOB_LIMITS,
  type ManagedRequestBodySpec,
  type PluginJobFailureCode,
} from '@shared/plugin-jobs'
import type { PlatformProfile } from '@shared/plugin-platform'
import type { Env } from '../agent-host/find-command'
import { resolveProxyForUrl, type SystemProxyResolver } from '../agent-host/proxy-resolve'

export interface ManagedNetworkOptions {
  env?: () => Env
  resolveSystemProxy?: SystemProxyResolver
  platform?: Platform
  lookup?: LookupFunction
  /** Test-only override to allow connecting to a local TLS fixture while validating policy. */
  allowTestLoopback?: boolean
  ca?: string | Buffer | Array<string | Buffer>
  maxRequestBytes?: number
  maxResponseBytes?: number
  maxDownloadBytes?: number
}

export interface ManagedInputFile {
  path: string
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  bytes: number
}

export interface ManagedSendParams {
  target: string
  auth: PlatformProfile['auth']
  secret: string
  bodySpec: ManagedRequestBodySpec
  inputs: readonly ManagedInputFile[]
  responseFile: string
  timeoutMs: number
  signal: AbortSignal
  onSent?: () => void
}

export type ManagedSendResult =
  | {
      ok: true
      status: number
      contentType: string
      contentEncoding: string
      bytes: number
      sent: true
    }
  | {
      ok: false
      failureCode: PluginJobFailureCode
      httpStatus?: number
      sent: boolean
    }

export interface ManagedDownloadParams {
  url: string
  downloadDomains: readonly string[]
  outputFile: string
  timeoutMs: number
  signal: AbortSignal
}

export type ManagedDownloadResult =
  | { ok: true; status: number; contentType: string; contentEncoding: string; bytes: number }
  | { ok: false; failureCode: PluginJobFailureCode; httpStatus?: number }

export interface ManagedPollParams {
  target: string
  auth: PlatformProfile['auth']
  secret: string
  responseFile: string
  timeoutMs: number
  signal: AbortSignal
}

const REQUEST_FROM = /^request\.([A-Za-z_][A-Za-z0-9_-]{0,63})$/
const REF_INDEX_FROM = /^refs\[(\d+)\]$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extensionForMime(mime: ManagedInputFile['mime']): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  return 'png'
}

/**
 * Checks without sending anything whether a URL would go through a proxy under current settings.
 * It counts as if it would when that depends on a system proxy which could not be looked up.
 */
export async function isUrlProxyRestricted(
  rawUrl: string,
  options: Pick<ManagedNetworkOptions, 'env' | 'resolveSystemProxy' | 'platform'> = {},
): Promise<boolean> {
  const url = isDirectPublicHttpsUrl(rawUrl)
  if (!url) return true
  const env = options.env ? options.env() : {}
  const platform = options.platform ?? (process.platform as Platform)
  const { resolveSystemProxy } = options
  let unknown = false
  const resolved = await resolveProxyForUrl(
    url,
    env,
    platform,
    resolveSystemProxy &&
      (async (target) => {
        unknown = true
        const answer = await resolveSystemProxy(target)
        unknown = answer === ''
        return answer
      }),
  )
  return unknown || resolved.url !== null
}

function checkResolvedIp(ip: string, allowTestLoopback: boolean): boolean {
  if (!ip) return false
  if (allowTestLoopback && (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1')) {
    return true
  }
  return isDirectPublicIp(ip)
}

async function resolveVerifiedDirectIp(
  hostname: string,
  options: ManagedNetworkOptions,
): Promise<{ address: string; family: 4 | 6 } | null> {
  const allowLoopback = options.allowTestLoopback === true
  if (isIP(hostname) !== 0) {
    if (!checkResolvedIp(hostname, allowLoopback)) return null
    return { address: hostname, family: isIP(hostname) === 6 ? 6 : 4 }
  }
  const lookup = options.lookup ?? dns.lookup
  return new Promise((resolve) => {
    lookup(hostname, { all: true }, (error, addresses) => {
      if (error || !Array.isArray(addresses) || !addresses.length) {
        resolve(null)
        return
      }
      // The connection goes to this one address, whatever else the name resolves to.
      const allowed = addresses.find((item) => checkResolvedIp(item.address, allowLoopback))
      if (!allowed) {
        resolve(null)
        return
      }
      resolve({ address: allowed.address, family: allowed.family === 6 ? 6 : 4 })
    })
  })
}

class BoundedWriter {
  bytes = 0

  constructor(
    private readonly dest: Writable,
    private readonly maxBytes: number,
  ) {}

  async writeString(text: string): Promise<void> {
    await this.writeBuffer(Buffer.from(text, 'utf8'))
  }

  async writeBuffer(buf: Buffer): Promise<void> {
    if (buf.byteLength === 0) return
    this.bytes += buf.byteLength
    if (this.bytes > this.maxBytes) {
      throw Object.assign(new Error('Request exceeds size limit'), { code: 'YUYU_TOO_LARGE' })
    }
    if (!this.dest.write(buf)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          cleanup()
          resolve()
        }
        const onError = (err: Error) => {
          cleanup()
          reject(err)
        }
        const onClose = () => {
          cleanup()
          reject(new Error('Stream closed'))
        }
        const cleanup = () => {
          this.dest.off('drain', onDrain)
          this.dest.off('error', onError)
          this.dest.off('close', onClose)
        }
        this.dest.once('drain', onDrain)
        this.dest.once('error', onError)
        this.dest.once('close', onClose)
      })
    }
  }

  async writeFileRaw(filePath: string): Promise<void> {
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 })
    for await (const chunk of stream) {
      await this.writeBuffer(chunk as Buffer)
    }
  }

  /** Streams a binary file as base64 chunks (multiples of 3 bytes) without allocating the whole string. */
  async writeFileBase64(filePath: string): Promise<void> {
    // 48 KiB is divisible by 3 so every intermediate chunk produces pad-free base64.
    const stream = createReadStream(filePath, { highWaterMark: 48 * 1024 })
    let leftover: Buffer = Buffer.alloc(0)
    for await (const rawChunk of stream) {
      const chunk = rawChunk as Buffer
      const combined = leftover.byteLength ? Buffer.concat([leftover, chunk]) : chunk
      const usable = combined.byteLength - (combined.byteLength % 3)
      if (usable > 0) {
        await this.writeString(combined.subarray(0, usable).toString('base64'))
      }
      leftover = combined.subarray(usable)
    }
    if (leftover.byteLength > 0) {
      await this.writeString(leftover.toString('base64'))
    }
  }
}

async function writeRefValue(
  writer: BoundedWriter,
  input: ManagedInputFile,
  as: string,
): Promise<void> {
  if (as === 'mime') {
    await writer.writeString(JSON.stringify(input.mime))
    return
  }
  if (as === 'dataUrl') {
    await writer.writeString(`"data:${input.mime};base64,`)
    await writer.writeFileBase64(input.path)
    await writer.writeString('"')
    return
  }
  await writer.writeString('"')
  await writer.writeFileBase64(input.path)
  await writer.writeString('"')
}

async function streamJsonNode(
  writer: BoundedWriter,
  node: unknown,
  spec: ManagedRequestBodySpec,
  inputs: readonly ManagedInputFile[],
  currentRef?: ManagedInputFile,
): Promise<void> {
  if (node === null || typeof node !== 'object') {
    await writer.writeString(JSON.stringify(node))
    return
  }

  if (Array.isArray(node)) {
    await writer.writeString('[')
    let first = true
    for (const element of node) {
      if (isPlainRecord(element) && element.each === 'refs') {
        const as = typeof element.as === 'string' ? element.as : 'base64'
        for (const ref of inputs) {
          if (!first) await writer.writeString(',')
          first = false
          if (element.map !== undefined) {
            await streamJsonNode(writer, element.map, spec, inputs, ref)
          } else {
            await writeRefValue(writer, ref, as)
          }
        }
        continue
      }
      if (isPlainRecord(element) && typeof element.from === 'string') {
        const resolved = resolveSimpleFrom(element.from, spec)
        if (resolved.omitted) continue
      }
      if (!first) await writer.writeString(',')
      first = false
      await streamJsonNode(writer, element, spec, inputs, currentRef)
    }
    await writer.writeString(']')
    return
  }

  const record = node as Record<string, unknown>

  // Ref map placeholder: `{ as: 'mime' | 'base64' | 'dataUrl' }` or `{ from: 'ref.base64' }`
  if (currentRef && typeof record.as === 'string' && Object.keys(record).length === 1) {
    await writeRefValue(writer, currentRef, record.as)
    return
  }
  if (currentRef && typeof record.from === 'string' && record.from.startsWith('ref.')) {
    await writeRefValue(writer, currentRef, record.from.slice(4))
    return
  }

  // `each: 'refs'` as a JSON property value produces a JSON array
  if (record.each === 'refs') {
    const as = typeof record.as === 'string' ? record.as : 'base64'
    await writer.writeString('[')
    for (let i = 0; i < inputs.length; i++) {
      if (i > 0) await writer.writeString(',')
      const ref = inputs[i]!
      if (record.map !== undefined) {
        await streamJsonNode(writer, record.map, spec, inputs, ref)
      } else {
        await writeRefValue(writer, ref, as)
      }
    }
    await writer.writeString(']')
    return
  }

  // `from` binding
  if (typeof record.from === 'string') {
    const refMatch = REF_INDEX_FROM.exec(record.from)
    if (refMatch) {
      const ref = inputs[Number(refMatch[1])]
      if (!ref) {
        await writer.writeString('null')
        return
      }
      const as = typeof record.as === 'string' ? record.as : 'base64'
      await writeRefValue(writer, ref, as)
      return
    }
    const resolved = resolveSimpleFrom(record.from, spec)
    await writer.writeString(JSON.stringify(resolved.value ?? null))
    return
  }

  // Regular JSON object
  await writer.writeString('{')
  let first = true
  for (const [key, val] of Object.entries(record)) {
    if (isPlainRecord(val) && typeof val.from === 'string') {
      const refMatch = REF_INDEX_FROM.exec(val.from)
      if (refMatch) {
        if (!inputs[Number(refMatch[1])]) continue
      } else {
        const resolved = resolveSimpleFrom(val.from, spec)
        if (resolved.omitted) continue
      }
    }
    if (!first) await writer.writeString(',')
    first = false
    await writer.writeString(JSON.stringify(key) + ':')
    await streamJsonNode(writer, val, spec, inputs, currentRef)
  }
  await writer.writeString('}')
}

function resolveSimpleFrom(
  from: string,
  spec: ManagedRequestBodySpec,
): { omitted: boolean; value?: unknown } {
  if (from === 'profile.model') return { omitted: false, value: spec.model }
  const match = REQUEST_FROM.exec(from)
  if (match) {
    const key = match[1]!
    if (!Object.hasOwn(spec.request, key) || spec.request[key] === undefined) {
      return { omitted: true }
    }
    return { omitted: false, value: spec.request[key] }
  }
  return { omitted: true }
}

async function streamMultipartBody(
  writer: BoundedWriter,
  boundary: string,
  spec: ManagedRequestBodySpec,
  inputs: readonly ManagedInputFile[],
): Promise<void> {
  const fields = Array.isArray(spec.parameters) ? spec.parameters : []
  let fileSeq = 1
  for (const raw of fields) {
    if (!isPlainRecord(raw) || typeof raw.name !== 'string') continue
    const name = raw.name.replace(/["\r\n]/g, '')
    if (raw.each === 'refs') {
      for (const ref of inputs) {
        const ext = extensionForMime(ref.mime)
        const filename = `ref-${fileSeq++}.${ext}`
        await writer.writeString(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${ref.mime}\r\n\r\n`,
        )
        await writer.writeFileRaw(ref.path)
        await writer.writeString('\r\n')
      }
      continue
    }
    if (typeof raw.from === 'string') {
      const refMatch = REF_INDEX_FROM.exec(raw.from)
      if (refMatch) {
        const ref = inputs[Number(refMatch[1])]
        if (!ref) continue
        const ext = extensionForMime(ref.mime)
        const filename = `ref-${fileSeq++}.${ext}`
        await writer.writeString(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${ref.mime}\r\n\r\n`,
        )
        await writer.writeFileRaw(ref.path)
        await writer.writeString('\r\n')
        continue
      }
      const resolved = resolveSimpleFrom(raw.from, spec)
      if (resolved.omitted) continue
      await writer.writeString(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(resolved.value)}\r\n`,
      )
      continue
    }
    if (raw.value !== undefined) {
      await writer.writeString(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(raw.value)}\r\n`,
      )
    }
  }
  await writer.writeString(`--${boundary}--\r\n`)
}

function buildAuthHeader(auth: PlatformProfile['auth'], secret: string): Record<string, string> {
  if (auth === 'x-goog-api-key') return { 'x-goog-api-key': secret }
  return { authorization: `Bearer ${secret}` }
}

async function runDirectHttps(params: {
  url: URL
  method: 'POST' | 'GET'
  headers: Record<string, string>
  writeBody?: (req: Writable, maxBytes: number) => Promise<void>
  outputFile: string
  maxRequestBytes: number
  maxResponseBytes: number
  timeoutMs: number
  signal: AbortSignal
  options: ManagedNetworkOptions
  onSent?: () => void
}): Promise<ManagedSendResult> {
  const {
    url,
    method,
    headers,
    writeBody,
    outputFile,
    maxRequestBytes,
    maxResponseBytes,
    timeoutMs,
    signal,
    options,
    onSent,
  } = params
  if (signal.aborted) return { ok: false, failureCode: 'cancelled', sent: false }

  // 1. Refuse if any proxy (settings, env, or OS PAC) would handle this URL.
  if (await isUrlProxyRestricted(url.href, options)) {
    return { ok: false, failureCode: 'address_restricted', sent: false }
  }
  if (signal.aborted) return { ok: false, failureCode: 'cancelled', sent: false }

  // 2. Resolve DNS and verify direct public IP (no private, loopback, or 198.18/15 fake-IP).
  const resolved = await resolveVerifiedDirectIp(url.hostname, options)
  if (!resolved) {
    return { ok: false, failureCode: 'address_restricted', sent: false }
  }
  if (signal.aborted) return { ok: false, failureCode: 'cancelled', sent: false }

  const pinnedLookup: LookupFunction = (_host, opts, cb) => {
    if (opts && typeof opts === 'object' && opts.all) {
      cb(null, [{ address: resolved.address, family: resolved.family }])
    } else {
      cb(null, resolved.address, resolved.family)
    }
  }

  let sent = false
  let settled = false
  const allowLoopback = options.allowTestLoopback === true

  return new Promise<ManagedSendResult>((resolve) => {
    let outStream: ReturnType<typeof createWriteStream> | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const finish = (result: ManagedSendResult) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (!result.ok) {
        outStream?.destroy()
        void unlink(outputFile).catch(() => {})
      }
      resolve(result)
    }

    const req = https.request(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: false,
        lookup: pinnedLookup,
        servername: url.hostname,
        // Holds even where NODE_TLS_REJECT_UNAUTHORIZED turns the check off for the process.
        rejectUnauthorized: true,
        ...(options.ca !== undefined ? { ca: options.ca } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0
        // Redirects are strictly prohibited on managed requests and downloads.
        if (status >= 300 && status < 400) {
          res.resume()
          res.destroy()
          finish({ ok: false, failureCode: 'address_restricted', httpStatus: status, sent })
          return
        }
        const declaredLen = Number(res.headers['content-length'])
        if (Number.isFinite(declaredLen) && declaredLen > maxResponseBytes) {
          res.destroy()
          finish({ ok: false, failureCode: 'too_large', httpStatus: status, sent })
          return
        }

        const contentType = String(res.headers['content-type'] ?? '')
        const contentEncoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase()
        if (status < 200 || status >= 300) {
          // Never forward provider error bodies or headers back to scripts or logs.
          res.resume()
          res.destroy()
          finish({ ok: false, failureCode: 'service_error', httpStatus: status, sent })
          return
        }

        outStream = createWriteStream(outputFile, { mode: 0o600 })
        let received = 0

        outStream.on('error', () => {
          res.destroy()
          finish({ ok: false, failureCode: 'unavailable', sent })
        })

        res.on('data', (chunk: Buffer) => {
          received += chunk.byteLength
          if (received > maxResponseBytes) {
            res.destroy()
            finish({ ok: false, failureCode: 'too_large', httpStatus: status, sent })
            return
          }
          if (outStream && !outStream.write(chunk)) {
            res.pause()
            outStream.once('drain', () => res.resume())
          }
        })

        res.on('error', () => {
          finish({ ok: false, failureCode: 'connection_failed', sent })
        })

        res.on('aborted', () => {
          finish({ ok: false, failureCode: 'connection_failed', sent })
        })

        res.on('end', () => {
          if (settled || !outStream) return
          outStream.end(() => {
            finish({
              ok: true,
              status,
              contentType,
              contentEncoding,
              bytes: received,
              sent: true,
            })
          })
        })
      },
    )

    const onAbort = () => {
      req.destroy()
      finish({ ok: false, failureCode: 'cancelled', sent })
    }
    signal.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      req.destroy()
      finish({ ok: false, failureCode: 'timeout', sent })
    }, timeoutMs)
    timer.unref?.()

    req.on('error', (error: NodeJS.ErrnoException) => {
      if (signal.aborted) {
        finish({ ok: false, failureCode: 'cancelled', sent })
        return
      }
      if (error.code === 'YUYU_TOO_LARGE') {
        finish({ ok: false, failureCode: 'too_large', sent })
        return
      }
      if (error.code === 'YUYU_RESTRICTED') {
        finish({ ok: false, failureCode: 'address_restricted', sent })
        return
      }
      finish({ ok: false, failureCode: 'connection_failed', sent })
    })

    // Re-verify the connected socket's remoteAddress before flushing any bytes.
    req.on('socket', (socket) => {
      const verifyAndSend = () => {
        const remoteIp = socket.remoteAddress ?? ''
        if (!checkResolvedIp(remoteIp, allowLoopback)) {
          req.destroy(
            Object.assign(new Error('Restricted destination'), { code: 'YUYU_RESTRICTED' }),
          )
          return
        }
        if (settled || signal.aborted) return
        sent = true
        onSent?.()
        if (!writeBody) {
          req.end()
          return
        }
        void writeBody(req, maxRequestBytes)
          .then(() => {
            if (!settled && !req.destroyed) req.end()
          })
          .catch((error: unknown) => {
            const err = error instanceof Error ? error : new Error('Body write failed')
            req.destroy(err)
          })
      }

      if (socket.connecting) {
        socket.once('secureConnect', verifyAndSend)
      } else {
        verifyAndSend()
      }
    })
  })
}

export async function executeManagedSend(
  params: ManagedSendParams,
  options: ManagedNetworkOptions = {},
): Promise<ManagedSendResult> {
  const url = isDirectPublicHttpsUrl(params.target)
  if (!url) return { ok: false, failureCode: 'address_restricted', sent: false }

  const maxRequestBytes = options.maxRequestBytes ?? PLUGIN_JOB_LIMITS.maxRequestBytes
  const maxResponseBytes = options.maxResponseBytes ?? PLUGIN_JOB_LIMITS.maxResponseBytes

  const headers: Record<string, string> = {
    ...buildAuthHeader(params.auth, params.secret),
    accept: 'application/json, image/png, image/jpeg, image/webp',
    'accept-encoding': 'gzip, deflate, br',
  }

  let writeBody: (req: Writable, limit: number) => Promise<void>
  if (params.bodySpec.body === 'multipart') {
    const boundary = `----YuyuBoundary${randomBytes(12).toString('hex')}`
    headers['content-type'] = `multipart/form-data; boundary=${boundary}`
    writeBody = async (req, limit) => {
      const writer = new BoundedWriter(req, limit)
      await streamMultipartBody(writer, boundary, params.bodySpec, params.inputs)
    }
  } else {
    headers['content-type'] = 'application/json'
    writeBody = async (req, limit) => {
      const writer = new BoundedWriter(req, limit)
      await streamJsonNode(writer, params.bodySpec.parameters, params.bodySpec, params.inputs)
    }
  }

  return runDirectHttps({
    url,
    method: 'POST',
    headers,
    writeBody,
    outputFile: params.responseFile,
    maxRequestBytes,
    maxResponseBytes,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    options,
    onSent: params.onSent,
  })
}

export async function executeManagedPoll(
  params: ManagedPollParams,
  options: ManagedNetworkOptions = {},
): Promise<ManagedSendResult> {
  const url = isDirectPublicHttpsUrl(params.target)
  if (!url) return { ok: false, failureCode: 'address_restricted', sent: false }

  return runDirectHttps({
    url,
    method: 'GET',
    headers: {
      ...buildAuthHeader(params.auth, params.secret),
      accept: 'application/json, image/png, image/jpeg, image/webp',
      'accept-encoding': 'gzip, deflate, br',
    },
    outputFile: params.responseFile,
    maxRequestBytes: 0,
    maxResponseBytes: options.maxResponseBytes ?? PLUGIN_JOB_LIMITS.maxResponseBytes,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    options,
  })
}

export async function executeManagedDownload(
  params: ManagedDownloadParams,
  options: ManagedNetworkOptions = {},
): Promise<ManagedDownloadResult> {
  const url = isAllowedDownloadUrl(params.url, params.downloadDomains)
  if (!url) {
    // Distinguish unlisted download domain vs restricted address (HTTP / private / bad URL).
    const publicHttps = isDirectPublicHttpsUrl(params.url)
    return {
      ok: false,
      failureCode: publicHttps ? 'download_domain_blocked' : 'address_restricted',
    }
  }

  const maxDownloadBytes = options.maxDownloadBytes ?? PLUGIN_JOB_LIMITS.maxOutputFileBytes
  // Strictly credential-free GET: no Authorization, no API key, no Cookie, no Referer.
  const res = await runDirectHttps({
    url,
    method: 'GET',
    headers: {
      accept: 'image/png, image/jpeg, image/webp, application/octet-stream',
      // The picture is decoded as it was received, so it must not arrive compressed.
      'accept-encoding': 'identity',
    },
    outputFile: params.outputFile,
    maxRequestBytes: 0,
    maxResponseBytes: maxDownloadBytes,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    options,
  })

  if (!res.ok) {
    return {
      ok: false,
      failureCode: res.failureCode,
      ...(res.httpStatus !== undefined ? { httpStatus: res.httpStatus } : {}),
    }
  }
  return {
    ok: true,
    status: res.status,
    contentType: res.contentType,
    contentEncoding: res.contentEncoding,
    bytes: res.bytes,
  }
}
