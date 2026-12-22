// Offline test inputs only. These are never available to a watched script as grants.
export interface TestFixtures {
  /** Fixed Date.now() in the sandbox. Execution deadlines still use real time. */
  now?: number
  locale?: string
  colorMode?: 'light' | 'dark'
  settings?: Record<string, string | boolean>
  secrets?: Record<string, string>
  network?: { url: string; method: string; status: number; body: string }[]
  media?: { url: string; base64: string }[]
  offline?: boolean
  agent?: boolean
  /** Simulate a host without yuyu.api.info. */
  legacy?: boolean
}

/** Each entry of tests.json runs in a new sandbox with empty storage. */
export interface TestScenario {
  fixtures?: TestFixtures
  steps: {
    event: string
    payload: unknown
    /** Exact top-level fields visible to the consumer. */
    keys: string[]
    /** A subset of those fields and their expected JSON values. */
    expect: Record<string, unknown>
    permission?: { name: string; allow: boolean }
  }[]
  posts: number
  requests: number
}
