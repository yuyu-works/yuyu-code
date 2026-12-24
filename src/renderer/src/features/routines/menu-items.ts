// The actions a routine's menus offer; one left out has no item there.

export interface MenuActions {
  /** The list's; the routine's page is already open. */
  onOpen?: () => void
  /** Opens the currently running session when activeRun.sessionId is present. */
  onViewRun?: () => void
  /** Opens the last run session when no run is active and lastRun.sessionId is present. */
  onViewLastRun?: () => void
  /** Marks unseen run results on this routine as read. */
  onMarkRead?: () => void
  /** Cancels the currently active run. */
  onStopRun?: () => void
  /** The list's; the page has Run now and its switch as buttons of their own. */
  onRunNow?: () => void
  /** Opens New routine prefilled with a copy of this routine. */
  onDuplicate?: () => void
  onToggle?: (enabled: boolean) => void
  onDelete: () => void
}
