/** The files of Kettu's own that are there but could not be read, by name. */
export interface UnreadFilesInvokes {
  'unread-files:list': { args: []; result: string[] }
  'unread-files:take-remote-desktop-notice': { args: []; result: boolean }
  /** Tries to read them again, and answers those that still cannot be. */
  'unread-files:retry': { args: []; result: string[] }
}

export interface UnreadFilesEvents {
  'unread-files:changed': string[]
}

export interface UnreadFilesPart {
  /** Kettu saves nothing to these until they read. Only the desktop app has them. */
  unreadFiles?: {
    list(): Promise<string[]>
    takeRemoteDesktopNotice(): Promise<boolean>
    retry(): Promise<string[]>
    onChanged(listener: (names: string[]) => void): () => void
  }
}

/** The one that holds the settings, which the user is told of in words of its own. */
export const SETTINGS_FILE_NAME = 'settings.json'
