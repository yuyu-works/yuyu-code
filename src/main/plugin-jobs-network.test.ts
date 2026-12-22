import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { LookupFunction } from 'node:net'
import {
  executeManagedDownload,
  executeManagedSend,
  isUrlProxyRestricted,
} from './plugin-job-network'

let certPem = ''
let keyPem = ''
let certDir = ''
const tempDirs: string[] = []

beforeAll(async () => {
  certDir = await mkdtemp(path.join(tmpdir(), 'yuyu-job-tls-'))
  const keyPath = path.join(certDir, 'key.pem')
  const certPath = path.join(certDir, 'cert.pem')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=api.example.com',
    '-addext',
    'subjectAltName=DNS:api.example.com,DNS:images.example.com',
  ])
  keyPem = await readFile(keyPath, 'utf8')
  certPem = await readFile(certPath, 'utf8')
})

afterAll(async () => {
  if (certDir) await rm(certDir, { recursive: true, force: true })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'yuyu-job-net-'))
  tempDirs.push(dir)
  return dir
}

const loopbackLookup: LookupFunction = (_hostname, options, cb) => {
  if (options && typeof options === 'object' && options.all) {
    cb(null, [{ address: '127.0.0.1', family: 4 }])
  } else {
    cb(null, '127.0.0.1', 4)
  }
}

const privateLookup: LookupFunction = (_hostname, options, cb) => {
  if (options && typeof options === 'object' && options.all) {
    cb(null, [{ address: '10.0.0.9', family: 4 }])
  } else {
    cb(null, '10.0.0.9', 4)
  }
}

const fakeIpLookup: LookupFunction = (_hostname, options, cb) => {
  if (options && typeof options === 'object' && options.all) {
    cb(null, [{ address: '198.18.0.5', family: 4 }])
  } else {
    cb(null, '198.18.0.5', 4)
  }
}

describe('managed plugin job direct public HTTPS network', () => {
  it('blocks requests when env proxy, settings proxy, or OS system proxy applies', async () => {
    const dir = await makeDir()
    expect(
      await isUrlProxyRestricted('https://api.example.com/v1/images', {
        env: () => ({ HTTPS_PROXY: 'http://127.0.0.1:8080' }),
      }),
    ).toBe(true)

    expect(
      await isUrlProxyRestricted('https://api.example.com/v1/images', {
        resolveSystemProxy: async () => 'PROXY 127.0.0.1:7890',
      }),
    ).toBe(true)

    expect(
      await isUrlProxyRestricted('https://api.example.com/v1/images', {
        env: () => ({}),
        resolveSystemProxy: async () => 'DIRECT',
      }),
    ).toBe(false)

    const result = await executeManagedSend(
      {
        target: 'https://api.example.com/v1/images/generations',
        auth: 'bearer',
        secret: 'sk-test-secret-marker',
        bodySpec: {
          body: 'json',
          parameters: { prompt: { from: 'request.prompt' } },
          model: 'm1',
          request: { prompt: 'hello' },
        },
        inputs: [],
        responseFile: path.join(dir, 'resp.bin'),
        timeoutMs: 10_000,
        signal: new AbortController().signal,
      },
      {
        env: () => ({ HTTPS_PROXY: 'http://127.0.0.1:8080' }),
      },
    )
    expect(result).toEqual({ ok: false, failureCode: 'address_restricted', sent: false })
  })

  it('counts a system proxy that cannot be looked up as one, where the lookup decides', async () => {
    const url = 'https://api.example.com/v1/images'
    const failed = [
      // Chromium's word for a lookup that failed; no proxy is DIRECT.
      async () => '',
      () => Promise.reject(new Error('no answer')),
    ]
    for (const resolveSystemProxy of failed) {
      expect(await isUrlProxyRestricted(url, { resolveSystemProxy })).toBe(true)
      expect(
        await isUrlProxyRestricted(url, {
          env: () => ({ HTTPS_PROXY: 'http://127.0.0.1:8080', NO_PROXY: 'api.example.com' }),
          resolveSystemProxy,
        }),
      ).toBe(false)
    }
  })

  it('blocks HTTP, private DNS resolution, and 198.18.x.x fake-IP resolution without sending', async () => {
    const dir = await makeDir()
    const base = {
      auth: 'bearer' as const,
      secret: 'sk-test-secret-marker',
      bodySpec: {
        body: 'json' as const,
        parameters: { prompt: { from: 'request.prompt' } },
        model: 'm1',
        request: { prompt: 'hello' },
      },
      inputs: [],
      responseFile: path.join(dir, 'resp.bin'),
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    }

    expect(
      await executeManagedSend({ ...base, target: 'http://api.example.com/v1/images' }),
    ).toEqual({ ok: false, failureCode: 'address_restricted', sent: false })

    expect(
      await executeManagedSend(
        { ...base, target: 'https://api.example.com/v1/images' },
        { lookup: privateLookup },
      ),
    ).toEqual({ ok: false, failureCode: 'address_restricted', sent: false })

    expect(
      await executeManagedSend(
        { ...base, target: 'https://api.example.com/v1/images' },
        { lookup: fakeIpLookup },
      ),
    ).toEqual({ ok: false, failureCode: 'address_restricted', sent: false })
  })

  it('streams two 3 MiB multipart inputs, injects only the declared auth header, and receives a 12 MiB response', async () => {
    const dir = await makeDir()
    const ref1 = path.join(dir, 'ref1.png')
    const ref2 = path.join(dir, 'ref2.png')
    const threeMiB = Buffer.alloc(3 * 1024 * 1024, 0x41)
    const threeMiB2 = Buffer.alloc(3 * 1024 * 1024, 0x42)
    await writeFile(ref1, threeMiB)
    await writeFile(ref2, threeMiB2)

    const twelveMiB = Buffer.alloc(12 * 1024 * 1024, 0x5a)
    let seenAuth = ''
    let receivedBytes = 0
    let seenContentType = ''

    const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      seenAuth = String(req.headers['authorization'] ?? '')
      seenContentType = String(req.headers['content-type'] ?? '')
      req.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.byteLength
      })
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(twelveMiB)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }

    try {
      let sentNotified = false
      const respFile = path.join(dir, 'resp.bin')
      const result = await executeManagedSend(
        {
          target: `https://api.example.com:${addr.port}/images/edits`,
          auth: 'bearer',
          secret: 'YUYU_KEY_LIVE_TEST',
          bodySpec: {
            body: 'multipart',
            parameters: [
              { name: 'model', from: 'profile.model' },
              { name: 'prompt', from: 'request.prompt' },
              { name: 'image[]', each: 'refs', as: 'part', minItems: 1 },
            ],
            model: 'gpt-image-1',
            request: { prompt: 'blend two refs' },
          },
          inputs: [
            { path: ref1, mime: 'image/png', bytes: threeMiB.byteLength },
            { path: ref2, mime: 'image/png', bytes: threeMiB2.byteLength },
          ],
          responseFile: respFile,
          timeoutMs: 60_000,
          signal: new AbortController().signal,
          onSent: () => {
            sentNotified = true
          },
        },
        {
          lookup: loopbackLookup,
          allowTestLoopback: true,
          ca: certPem,
        },
      )
      expect(sentNotified).toBe(true)
      expect(result).toMatchObject({
        ok: true,
        status: 200,
        bytes: twelveMiB.byteLength,
        sent: true,
      })
      expect(seenAuth).toBe('Bearer YUYU_KEY_LIVE_TEST')
      expect(seenContentType).toContain('multipart/form-data; boundary=')
      expect(receivedBytes).toBeGreaterThan(6 * 1024 * 1024)
      expect((await readFile(respFile)).byteLength).toBe(twelveMiB.byteLength)
    } finally {
      server.close()
    }
  }, 30_000)

  it('refuses redirects and unlisted downloadDomains and sends credential-free GET on approved domains', async () => {
    const dir = await makeDir()
    let capturedHeaders: Record<string, string | string[] | undefined> = {}
    const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      capturedHeaders = req.headers
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'https://images.example.com/ok.png' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }

    try {
      const blocked = await executeManagedDownload(
        {
          url: `https://evil.example.net:${addr.port}/a.png`,
          downloadDomains: ['images.example.com'],
          outputFile: path.join(dir, 'bad.png'),
          timeoutMs: 10_000,
          signal: new AbortController().signal,
        },
        { lookup: loopbackLookup, allowTestLoopback: true, ca: certPem },
      )
      expect(blocked).toEqual({ ok: false, failureCode: 'download_domain_blocked' })

      const redirected = await executeManagedDownload(
        {
          url: `https://images.example.com:${addr.port}/redirect`,
          downloadDomains: ['images.example.com'],
          outputFile: path.join(dir, 'redir.png'),
          timeoutMs: 10_000,
          signal: new AbortController().signal,
        },
        { lookup: loopbackLookup, allowTestLoopback: true, ca: certPem },
      )
      expect(redirected).toEqual({ ok: false, failureCode: 'address_restricted', httpStatus: 302 })

      const ok = await executeManagedDownload(
        {
          url: `https://images.example.com:${addr.port}/ok.png?sig=abc`,
          downloadDomains: ['images.example.com'],
          outputFile: path.join(dir, 'ok.png'),
          timeoutMs: 10_000,
          signal: new AbortController().signal,
        },
        { lookup: loopbackLookup, allowTestLoopback: true, ca: certPem },
      )
      expect(ok).toMatchObject({ ok: true, status: 200, bytes: 4 })
      expect(capturedHeaders['authorization']).toBeUndefined()
      expect(capturedHeaders['x-goog-api-key']).toBeUndefined()
      expect(capturedHeaders['cookie']).toBeUndefined()
      expect(capturedHeaders['referer']).toBeUndefined()
      // The file is decoded as it was received.
      expect(capturedHeaders['accept-encoding']).toBe('identity')
    } finally {
      server.close()
    }
  })

  it('sends no key to a server without a trusted certificate, whatever the environment says', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
    const dir = await makeDir()
    let requests = 0
    const server = https.createServer({ key: keyPem, cert: certPem }, (_req, res) => {
      requests++
      res.end('{}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    try {
      const result = await executeManagedSend(
        {
          target: `https://api.example.com:${port}/images/generations`,
          auth: 'bearer',
          secret: 'sk-test',
          bodySpec: { body: 'json', parameters: { n: 1 }, model: 'm1', request: {} },
          inputs: [],
          responseFile: path.join(dir, 'untrusted.bin'),
          timeoutMs: 5_000,
          signal: new AbortController().signal,
        },
        { lookup: loopbackLookup, allowTestLoopback: true },
      )
      expect(result).toEqual({ ok: false, failureCode: 'connection_failed', sent: false })
      expect(requests).toBe(0)
    } finally {
      server.close()
    }
  })

  it('writes a reference image wherever the template places it', async () => {
    const dir = await makeDir()
    const file = path.join(dir, 'ref.png')
    await writeFile(file, 'picture')
    const picture = Buffer.from('picture').toString('base64')
    let body = ''
    const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
      req.on('end', () => res.end('{}'))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    try {
      await executeManagedSend(
        {
          target: `https://api.example.com:${port}/images/generations`,
          auth: 'bearer',
          secret: 'sk-test',
          bodySpec: {
            body: 'json',
            parameters: {
              first: { from: 'refs[0]' },
              list: [
                { from: 'refs[0]', as: 'dataUrl' },
                { from: 'refs[1]', optional: true },
              ],
              each: { each: 'refs', map: { type: { as: 'mime' }, data: { from: 'ref.base64' } } },
              style: { from: 'request.style', optional: true },
            },
            model: 'm1',
            request: {},
          },
          inputs: [{ path: file, mime: 'image/png', bytes: 7 }],
          responseFile: path.join(dir, 'refs.bin'),
          timeoutMs: 5_000,
          signal: new AbortController().signal,
        },
        { lookup: loopbackLookup, allowTestLoopback: true, ca: certPem },
      )
      expect(JSON.parse(body)).toEqual({
        first: picture,
        list: [`data:image/png;base64,${picture}`],
        each: [{ type: 'image/png', data: picture }],
      })
    } finally {
      server.close()
    }
  })

  it('reports connection_failed with sent: false when connect is refused', async () => {
    const dir = await makeDir()
    const result = await executeManagedSend(
      {
        target: 'https://api.example.com:1/images/generations',
        auth: 'bearer',
        secret: 'sk-test',
        bodySpec: {
          body: 'json',
          parameters: { prompt: { from: 'request.prompt' } },
          model: 'm1',
          request: { prompt: 'hi' },
        },
        inputs: [],
        responseFile: path.join(dir, 'fail.bin'),
        timeoutMs: 5_000,
        signal: new AbortController().signal,
      },
      { lookup: loopbackLookup, allowTestLoopback: true, ca: certPem },
    )
    expect(result).toEqual({ ok: false, failureCode: 'connection_failed', sent: false })
  })
})
