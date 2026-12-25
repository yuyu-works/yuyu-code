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
  /** `false` plays a computer without the desktop app: no image services and no paid jobs. */
  desktop?: boolean
  /** The services the user set up, as `yuyu.profiles.list` gives them. */
  profiles?: TestProfile[]
  /** What becomes of each job the script submits, in order. */
  jobs?: TestJob[]
  /** What becomes of each file picker the script opens, in order. */
  picks?: TestPick[]
}

export interface TestProfile {
  id: string
  label: string
  model: string
  /** The template it is of. Left out, the first the manifest declares. */
  template?: string
  /** Left out, it is on. */
  enabled?: boolean
  isDefault?: boolean
  /** Left out, 1. The user changing the service raises it. */
  revision?: number
  /** Left out, its key is set. */
  secretState?: 'missing' | 'set' | 'reenter' | 'locked'
}

/** The user's side of a paid job, then the service's. No request leaves the computer. */
export interface TestJob {
  /** What the user does at the cost card. Left out, the card stays open. */
  consent?: 'confirm' | 'decline' | 'expire'
  /** How many pictures a confirmed job brings. Left out, as many as it asked for. */
  images?: number
  /** How many more come back damaged. */
  broken?: number
  /** Why it brings none. A `timeout` or `connection_failed` leaves the job `unknown`. */
  failure?: 'service_error' | 'timeout' | 'connection_failed' | 'parse_failed' | 'too_large'
  /** The service never answers, so the job stays under way until a restart or a cancellation. */
  pending?: boolean
}

/**
 * The user's side of `yuyu.files.pick`. No file is read: the app's own checks run on what this says
 * of each image, and give those they take the references `pm_offline-1`, `pm_offline-2` and so on.
 */
export interface TestPick {
  /** The images the user chooses. */
  images?: TestImage[]
  /**
   * The user closes the picker without a choice, or leaves it open until its time is over. With no
   * images either, it stays open.
   */
  close?: 'cancel' | 'expire'
  /** Why the app takes none of the chosen images, for a reason this cannot show otherwise. */
  failure?: 'unsupported_type' | 'too_large' | 'busy' | 'unavailable' | 'failed'
}

/** One chosen image. What is left out makes it a small PNG of 1024 by 1024 pixels. */
export interface TestImage {
  mime?: 'image/png' | 'image/jpeg' | 'image/webp'
  width?: number
  height?: number
  bytes?: number
}

/** Each entry of tests.json runs in a new sandbox with empty storage. */
export interface TestScenario {
  fixtures?: TestFixtures
  /** Each names an event the script listens to, or one of its tools to call as an agent does. */
  steps: (({ event: string; tool?: never } | { event?: never; tool: string }) & {
    /** The fields a page event leaves out are filled in as a wide window gives them. */
    payload: unknown
    /** Start the script again first, keeping its storage and its jobs. */
    restart?: boolean
    /** Exact top-level fields visible to the consumer. A tool's text answer has one, `text`. */
    keys: string[]
    /** A subset of those fields and their expected JSON values. */
    expect: Record<string, unknown>
    permission?: { name: string; allow: boolean }
  })[]
  /** Requests sent, where each confirmed job is one POST. */
  posts: number
  requests: number
}
