import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import type { Platform } from '@shared/platform'
import { stdioEnv } from './stdio-env'

it('keeps host secrets out of a Codex MCP child', async () => {
  const env = stdioEnv(
    { HOST_KEY: 'fake-host-secret', PICK: 'allowed', PATH: process.env.PATH },
    { CONFIG: 'explicit', NODE_REPL_AUTH_TOKEN: 'reserved' },
    ['PICK'],
    process.platform as Platform,
  )
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['-e', 'console.log(JSON.stringify(process.env))'],
    { env },
  )
  expect(stdout).not.toContain('fake-host-secret')
  expect(stdout).not.toContain('reserved')
  expect(JSON.parse(stdout)).toMatchObject({ CONFIG: 'explicit', PICK: 'allowed' })
})

it('matches Windows core names, explicit overrides and non-inheritable keys', () => {
  const env = stdioEnv(
    { Path: 'source', SystemRoot: 'system', USER: 'unix', HOME: 'unix', TMP: 'tmp' },
    { Path: 'override', openai_identity_token_file: 'blocked' },
    ['USER', 'missing'],
    'win32',
  )
  expect(env).toEqual({ Path: 'override', SYSTEMROOT: 'system', TMP: 'tmp', USER: 'unix' })
})

it('resolves inherited certificates and honors explicit replacements on Unix', () => {
  const env = stdioEnv(
    { LANG: 'C', SSL_CERT_FILE: 'cert.pem', NODE_EXTRA_CA_CERTS: 'extra', SECRET: 'private' },
    { node_extra_ca_certs: 'override' },
    [],
    'linux',
  )
  expect(env).toEqual({
    LANG: 'C',
    SSL_CERT_FILE: expect.stringMatching(/\/cert\.pem$/),
    node_extra_ca_certs: 'override',
  })
})
