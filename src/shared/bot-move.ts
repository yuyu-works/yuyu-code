// Wire types and version gates for moving a Bot's files, avatars and disk read-back verification.

import { hostKnownSince, SINCE_KETTU_0_1_109 } from './yuyu/kettu-version'

/** First Yuyu Code version whose `bots.moveIn` preserves links, permissions, empty dirs and pack avatars. */
export const BOT_MOVE_VERIFIED_SINCE = SINCE_KETTU_0_1_109

/** Whether a host reporting `version` supports verified Bot moves. */
export function hostSupportsVerifiedBotMove(version: string | null | undefined): boolean {
  return hostKnownSince(version, BOT_MOVE_VERIFIED_SINCE)
}

/** One file of a Bot's avatar (main image, expression state, motion rig or rig asset). */
export interface BotMoveAvatarFile {
  fileName: string
  data: string
}

/** One entry read back from disk by the receiving computer to verify a Bot move. */
export interface BotMoveEntryCheck {
  path: string
  kind: 'file' | 'symlink' | 'dir'
  /** Byte size on disk for regular files. */
  size?: number
  /** Whether any POSIX execute bit (`0o111`) is set on disk when `preservesExecutable` is true. */
  executable?: boolean
  /** Raw symlink target read back from disk for symlinks. */
  linkTarget?: string
}

/** Disk read-back returned by `bots.moveIn` so the sender verifies every file before deleting. */
export interface BotMoveVerification {
  workspace: BotMoveEntryCheck[]
  memory: BotMoveEntryCheck[]
  avatars: { fileName: string; size: number }[]
  /** False on platforms such as Windows that do not preserve POSIX execute bits. */
  preservesExecutable: boolean
}

/** A withdrawal can retire the received copy only with an explicit choice of home. */
export interface BotMoveWithdrawal {
  retire?: boolean
  /** The original transfer when the attempted return also lost its reply. */
  returnOf?: string
  /** A further move that the user has seen and explicitly chosen to withdraw. */
  onward?: string
  homeName?: string
}

/** With moveId, withdraw exactly that transfer, optionally after confirmation. */
export interface BotPresenceCall {
  kind: 'has_bot'
  hostId: string
  botId: string
  moveId?: string
  withdraw?: BotMoveWithdrawal
}
