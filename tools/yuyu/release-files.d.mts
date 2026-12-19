export interface Versions {
  app: string
  bridge: string
  extension: string
}
export interface BuildRecord {
  version: string
  commit: string
  files: Record<string, { size: number; sha256: string }>
}

export const SUMS: string
export const DAEMON_SUMS: string
export const WEB: string
export const WEB_SUMS: string
export const PLUGINS: string
export const DAEMON_TARGETS: string[]
export const HIGHLIGHTS: string[]
export const RECORD: string
export function artifactName(part: string): string
export function checkVersion(version: string): void
export function dmgName(version: string, arch: string): string
export function macZipName(version: string, arch: string): string
export function setupName(version: string, arch: string): string
export function appImageName(arch: string): string
export function daemonName(target: string): string
export function relayNames(version: string): string[]
export function bridgeNames(version: string): string[]
export function FEEDS(version: string): Record<string, string[]>
export function signedFiles(version: string): string[]
export function hashOf(
  file: string,
  algorithm?: 'sha256' | 'sha512',
  encoding?: 'hex' | 'base64',
): Promise<string>
export function checkNames(folder: string, names: string[]): Promise<void>
export function versionsOf(app: string, root?: string): Versions
export function buildParts(versions: Versions): Record<string, string[]>
export function releaseFiles(versions: Versions): string[]
export function highlightsFolder(version: string, root?: string): string
export function highlightsOf(version: string, root?: string): Promise<string[]>
export function filesOf(folder: string, versions: Versions): Promise<string[]>
export function extensionNames(version: string): string[]
export function sumsOf(folder: string, names: string[]): Promise<string>
export function joinParts(version: string, commit: string, folder: string): Promise<BuildRecord>
