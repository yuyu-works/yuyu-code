// Older windows treat unknown lists as Bot jobs. Older hosts reject nonempty parameters.
export const DAMAGED_LISTS = [
  'projects',
  'routines',
  'returned',
  'agent-inbox',
  'workflow-suggestions',
  'devices',
  'hosts',
] as const

/** yuyu: a file of the host that did not all read, and where it is kept as it was. */
export interface DamagedRecordsNotice {
  kind: 'sessions' | 'bot-requests' | 'bot-handoffs' | (typeof DAMAGED_LISTS)[number]
  /** How many records did not read, or null when the file gave nothing at all. */
  count: number | null
  /** The copy's path on the host's computer. */
  backup: string
}
