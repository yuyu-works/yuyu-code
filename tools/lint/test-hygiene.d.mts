export type ClockKind = 'date' | 'performance' | 'hrtime'

export interface RealTimeAssertion {
  line: number
  column: number
  clock: ClockKind
  message: string
}

export const LEGACY_REAL_TIME_ASSERTIONS: ReadonlyMap<string, number>

export function findRealTimeAssertions(text: string, filePath?: string): RealTimeAssertion[]

export function checkRealTimeAssertionBudget(
  rel: string,
  violations: readonly RealTimeAssertion[],
  legacy?: ReadonlyMap<string, number>,
): { errors: string[]; stale: string | null }

export function runTestHygiene(root?: string): { errors: string[]; staleLegacy: string[] }
