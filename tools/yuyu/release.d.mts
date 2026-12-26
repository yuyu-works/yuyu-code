import type { Identity } from './mac-sign.mjs'

export interface Source {
  run: string
  commit: string
  version: string
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- GitHub's JSON, checked where it is read
type Json = any
type Api = (route: string, file?: string) => Promise<Json>
interface Apple {
  submit: (zip: string) => Promise<string>
  notarized: (id: string) => Promise<{ status: string; log: string }>
}
export interface Outside extends Apple {
  api: Api
  send: (method: string, route: string, body: object | null) => Promise<Json>
  upload: (tag: string, files: string[]) => Promise<void>
}

export function makeRelease(
  request: {
    run: string
    folder: string
    pem: string
    notes: string
    identity: Identity
    nodePem?: string
    allowLegacyUnkeyedMarket?: boolean
  },
  outside: Outside,
): Promise<void>
export function appleFailure(message: string): 'timestamp' | 'notary' | 'refused' | undefined
export function retryAppleSign(
  work: string,
  sign: () => Promise<void>,
  options: {
    setExitCode: (code: number) => void
    now?: () => number
    sleep?: (ms: number) => Promise<void>
    log?: (line: string) => void
  },
): Promise<void>
export function signForApple(
  request: { run: string; folder: string; identity: Identity },
  outside: Outside,
): Promise<void>
export function checkSigned(
  request: { run: string; folder: string },
  outside: Outside,
): Promise<void>
export function publishRelease(folder: string, outside: Outside): Promise<void>
export function promoteRelease(folder: string, outside: Outside): Promise<void>
export function treeHash(folder: string): Promise<string>
export function signPrograms(folder: string, identity: Identity): Promise<void>
export function checkKeys(pem: string, keys: Record<string, Record<string, string>>): string
export function takeRun(id: string, commit: string, api: Api): Promise<Source>
export function takeBuild(folder: string, source: Source, api: Api): Promise<string>
export function checkFeed(
  folder: string,
  name: string,
  version: string,
  info: unknown,
): Promise<void>
export function once(
  work: string,
  name: string,
  make: (folder: string) => Promise<void>,
): Promise<string>
export function appleAnswer(
  id: string,
  notarytool: (...args: string[]) => Promise<string>,
): Promise<{ status: string; log: string }>
export function notarize(work: string, name: string, zip: string, outside: Apple): Promise<void>
