export type PermissionSpec = string | readonly string[] | null

export interface Entry {
  since: string
  stability: string
  permission?: PermissionSpec
  risk?: string
  [key: string]: unknown
}

export type Direction = 'maximum' | 'minimum' | 'fixed'

export interface Limit {
  since?: string
  stability: string
  direction?: Direction
  values: Record<string, number>
}

export interface BreakingNotice {
  entry: string
  reason: string
}

export interface Contract {
  api: number
  format: number
  platforms?: Record<string, Entry>
  capabilities?: Record<string, Entry>
  components?: Record<string, Entry>
  policies?: Record<string, Entry>
  permissions: Record<string, Entry>
  calls: Record<string, Entry>
  events: Record<string, Entry>
  fields: Record<string, Record<string, Entry>>
  values: Record<string, Record<string, string>>
  limits: Record<string, Limit>
  breaking: BreakingNotice[]
}

export interface CheckContractOptions {
  before: Contract
  now: Contract
  docs: readonly string[]
  frozenRemovedFiles?: readonly string[]
  keptChangedFiles?: readonly string[]
}

export interface CheckContractResult {
  problems: Map<string, string>
  added: { name: string; entry: Entry }[]
  excused: { name: string; problem: string; reason: string }[]
  refused: { name: string; problem: string }[]
}

export declare function isPermissionCompatible(before: unknown, after: unknown): boolean
export declare function isDocumented(docs: readonly string[], short: string): boolean
export declare function readPluginDocs(rootDir: string): string[]
export declare function checkContract(options: CheckContractOptions): CheckContractResult

export interface ReleaseOptions {
  rootDir: string
  mode: 'preview' | 'write' | 'check'
  previous: string
  commit: string
  version: string
}

export interface ReleaseResult {
  available: { path: string; since: string }[]
  reserved: { path: string; reason: string }[]
  unknown: { path: string; reason: string }[]
}

export declare function releaseContract(options: ReleaseOptions): Promise<ReleaseResult>
