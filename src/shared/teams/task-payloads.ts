// The encrypted texts of a team task: what it asks for, why it was turned down, what was delivered
// and what the reviewer said. The numbers are the protocol's, object types 16 to 19.

import { check, decode, encode, fields, list, map, uint, type Value } from '../team-crypto/cbor'
import { pad7816 } from '../team-crypto/object'
import { uuid } from '../team-crypto/suite'
import { bytesToUuid, uuidToBytes } from './commits'
import {
  TEAM_TASK_LIMITS,
  TEAM_TASK_REASON_CODES,
  type TeamTaskContent,
  type TeamTaskDeliveryContent,
  type TeamTaskPermission,
  type TeamTaskReason,
} from './tasks'

export interface TaskDeliveryPayload extends TeamTaskDeliveryContent {
  attemptNo: number
  manual: boolean
}
export interface TaskReviewPayload {
  deliveryId: string
  verdict: 'accepted' | 'returned'
  comment: string | null
}
export interface TaskPayloads {
  16: TeamTaskContent
  17: TeamTaskReason
  18: TaskDeliveryPayload
  19: TaskReviewPayload
}
export type TaskPayloadType = keyof TaskPayloads

/** In the order of their numbers, from 1. */
export const TASK_PERMISSIONS: readonly TeamTaskPermission[] = ['read', 'write', 'commands']
const verdicts = ['accepted', 'returned'] as const
const encoder = new TextEncoder()

function text(value: Value | undefined, min: number, max: number) {
  check(typeof value === 'string')
  const size = encoder.encode(value).length
  check(size >= min && size <= max)
  return value
}
function optional(value: Value | undefined, max: number) {
  return value === undefined ? null : text(value, 0, max) || null
}
const some = (value: string | null) => (value?.trim() ? value : undefined)

const decoders: { [T in TaskPayloadType]: (v: Value) => TaskPayloads[T] } = {
  16(v) {
    const m = map(v, [0, 1, 3, 5], [2, 4, 6])
    return {
      title: text(m.get(0), 1, TEAM_TASK_LIMITS.title),
      description: text(m.get(1), 0, TEAM_TASK_LIMITS.description),
      acceptance: optional(m.get(2), TEAM_TASK_LIMITS.acceptance),
      repositories: list(m.get(3)).map((row) => {
        const [repo, branch, commit] = list(row, 3, 3)
        return {
          repoId: bytesToUuid(uuid(repo)),
          branch: text(branch, 1, 256),
          baseCommit: text(commit, 40, 64),
        }
      }),
      permission: TASK_PERMISSIONS[uint(m.get(5), 1, 3) - 1],
      resourcesVersion: m.has(4) ? uint(m.get(4)) : null,
      relatedTaskId: m.has(6) ? bytesToUuid(uuid(m.get(6))) : null,
    }
  },
  17(v) {
    const m = map(v, [0], [1])
    return {
      code: TEAM_TASK_REASON_CODES[uint(m.get(0), 1, TEAM_TASK_REASON_CODES.length) - 1],
      note: optional(m.get(1), TEAM_TASK_LIMITS.reasonNote),
    }
  },
  18(v) {
    const m = map(v, [0, 1, 5], [2, 3, 4])
    return {
      attemptNo: uint(m.get(0), 1),
      summary: text(m.get(1), 1, TEAM_TASK_LIMITS.summary),
      tests: optional(m.get(2), TEAM_TASK_LIMITS.tests),
      unfinished: optional(m.get(3), TEAM_TASK_LIMITS.unfinished),
      repositories: (m.has(4) ? list(m.get(4)) : []).map((row) => {
        const [repo, branch, commit, link] = list(row, 3, 4)
        return {
          repoId: bytesToUuid(uuid(repo)),
          branch: text(branch, 1, 256),
          commit: text(commit, 40, 64),
          pullRequestUrl: optional(link, 32 << 10),
        }
      }),
      manual: uint(m.get(5), 0, 1) === 1,
    }
  },
  19(v) {
    const m = map(v, [0, 1], [2])
    return {
      deliveryId: bytesToUuid(uuid(m.get(0))),
      verdict: verdicts[uint(m.get(1), 1, 2) - 1],
      comment: optional(m.get(2), TEAM_TASK_LIMITS.reviewComment),
    }
  },
}
const encoders: { [T in TaskPayloadType]: (v: TaskPayloads[T]) => Value } = {
  16: (v) =>
    fields(
      v.title.trim(),
      v.description,
      some(v.acceptance),
      v.repositories.map((r) => [uuidToBytes(r.repoId), r.branch, r.baseCommit]),
      v.resourcesVersion ?? undefined,
      TASK_PERMISSIONS.indexOf(v.permission) + 1,
      v.relatedTaskId ? uuidToBytes(v.relatedTaskId) : undefined,
    ),
  17: (v) => fields(TEAM_TASK_REASON_CODES.indexOf(v.code) + 1, some(v.note)),
  18: (v) =>
    fields(
      v.attemptNo,
      v.summary,
      some(v.tests),
      some(v.unfinished),
      v.repositories.length
        ? v.repositories.map((r) => [
            uuidToBytes(r.repoId),
            r.branch,
            r.commit,
            ...(r.pullRequestUrl ? [r.pullRequestUrl] : []),
          ])
        : undefined,
      v.manual ? 1 : 0,
    ),
  19: (v) => fields(uuidToBytes(v.deliveryId), verdicts.indexOf(v.verdict) + 1, some(v.comment)),
}

export function decodeTaskPayload<T extends TaskPayloadType>(
  type: T,
  raw: Uint8Array,
): TaskPayloads[T] {
  return decoders[type](decode(raw, true))
}

/** Refuses what would not fit or what a reader would refuse. */
export function encodeTaskPayload<T extends TaskPayloadType>(
  type: T,
  value: TaskPayloads[T],
): Uint8Array {
  const raw = encode(encoders[type](value), true)
  decodeTaskPayload(type, raw)
  pad7816(raw, type)
  return raw
}
