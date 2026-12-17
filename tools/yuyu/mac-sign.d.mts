export interface Identity {
  name: string
  hash?: string
}

export interface AppConfig {
  appId: string
  productName: string
}

/** What a build is signed with: electron-builder's config, as it reads it, and the identity. */
export interface Signing {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- electron-builder's own type is not exported to a script
  config: any
  version: string
  identity: Identity
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- GitHub's JSON, checked where it is read
type Api = (route: string, file?: string) => Promise<any>

export const REPO: string
export const RELEASE_WORKFLOW: string
export const github: Api
export function git(...args: string[]): Promise<string>
export function run(command: string, args: string[]): Promise<{ stdout: string; stderr: string }>
export function runLong(
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; file?: string },
): Promise<void>
export function runSigning(script: () => Promise<void>): void
export function temporaryFolder(prefix: string): string
export function withDmg<T>(
  dmg: string,
  mount: string,
  use: (mount: string) => Promise<T>,
): Promise<T>
export function checkRun(
  id: string,
  expected: { commit: string; workflow: string },
  api?: Api,
): ReturnType<Api>
export function downloadArtifact(
  id: string,
  artifact: { id: number; digest: string },
  folder: string,
  api?: Api,
): Promise<void>
export function requiredParts(arch: string): { programs: string[]; files: string[] }
export function checkNotarized(app: string): Promise<void>
export function signingConfig(signed: boolean): Promise<Signing['config']>
export function takeApp(
  dmg: string,
  folder: string,
  build: { config: Signing['config']; version: string },
): Promise<{ app: string; arch: string }>
export function signBuild(app: string, arch: string, signing: Signing): Promise<void>
export function packageBuild(
  app: string,
  arch: string,
  work: string,
  signing: Signing,
): Promise<string>
export function redact(text: string): string
export function downloadBuild(
  id: string,
  build: { commit: string; version: string; folder: string },
  api?: (route: string, file?: string) => Promise<unknown>,
): Promise<string>
export function buildDifferences(
  app: string,
  expected: { version: string; commit: string; updateMode: string },
): Promise<string[]>
export function programsIn(app: string): Promise<Set<string>>
export function checkApp(
  app: string,
  config: AppConfig,
  version: string,
): Promise<{ arch: string; programs: Set<string> }>
export function identityFor(qualifier: string, list?: () => Promise<string>): Promise<Identity>
export function checkSignatures(
  app: string,
  programs: Set<string>,
  identity: Identity,
): Promise<void>
export function checkCredentials(env: Record<string, string | undefined>): void
export function checkManifest(folder: string, version: string, arches: string[]): Promise<void>
export function gatherRelease(
  folders: Record<string, string>,
  release: string,
  version: string,
  updates?: boolean,
): Promise<string>
