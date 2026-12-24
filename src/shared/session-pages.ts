// The latest page of other hosts' sessions, kept on this computer so that opening one shows it at
// once. Main keeps the files and knows nothing of what is in them; the window writes and reads
// their text.

/** A Kettu session id: a UUID, held to what a file name may carry once encoded. */
export const PAGE_SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/

/** The longest page kept, in UTF-16 units. */
export const MAX_PAGE_CHARS = 16 * 1024 * 1024

export interface PageReadState {
  /** The host said its session was running when this page was saved. */
  running: boolean
  /** The host said its session was waiting for the user when this page was saved. */
  waiting: boolean
}

export interface KeptPageInfo extends PageReadState {
  sessionId: string
  /** The session's `updatedAt` in the page, by its host's clock. */
  updatedAt: number
}

export interface PageToKeep extends KeptPageInfo {
  /** The user had the session open; false for a page read ahead. */
  viewed: boolean
  text: string
}

export interface SessionPagesApi {
  list(hostId: string): Promise<KeptPageInfo[]>
  /** A session's page, which counts as looking at it; null for none that can be read. */
  read(hostId: string, sessionId: string): Promise<string | null>
  /** False when it was not kept. */
  save(hostId: string, page: PageToKeep): Promise<boolean>
  remove(hostId: string, sessionIds: string[]): Promise<void>
}
