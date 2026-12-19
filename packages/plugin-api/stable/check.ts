// Fails to compile when `../index.d.ts` no longer fits a plugin written against `v1.d.ts`. The
// error names what changed: `Type '"sessions.list result"' does not satisfy the constraint 'never'`.

import type * as Now from '../index'
import type * as V1 from './v1'

/**
 * The names of every key in `T`, at any depth. A type that lost an optional key still accepts a
 * value that has it, so the keys are compared on their own.
 */
type Keys<T> = T extends readonly (infer Item)[]
  ? Keys<Item>
  : T extends object
    ? { [K in keyof T & string]-?: K | `${K}.${Keys<NonNullable<T[K]>>}` }[keyof T & string]
    : never

/** Names `Name` unless what a plugin gives, `Old`, is still taken whole by `New`. */
type Taken<Name extends string, Old, New> = [Old] extends [New]
  ? [Keys<Old>] extends [Keys<New>]
    ? never
    : `${Name} lost a key`
  : Name

/** Names `Name` unless what a plugin gets, `New`, still has all that `Old` had. */
type Given<Name extends string, Old, New> = [New] extends [Old]
  ? [Keys<Old>] extends [Keys<New>]
    ? never
    : `${Name} lost a key`
  : Name

type Calls = {
  [N in keyof V1.KettuCalls]: N extends keyof Now.KettuCalls
    ? | Taken<`${N} arguments`, V1.KettuCalls[N]['args'], Now.KettuCalls[N]['args']>
      | Given<`${N} result`, V1.KettuCalls[N]['result'], Now.KettuCalls[N]['result']>
    : `${N} is gone`
}[keyof V1.KettuCalls]

type Events = {
  [N in keyof V1.KettuEvents]: N extends keyof Now.KettuEvents
    ? Given<`${N} payload`, V1.KettuEvents[N], Now.KettuEvents[N]>
    : `${N} is gone`
}[keyof V1.KettuEvents]

type Answers = {
  [N in keyof V1.KettuHookResults]: N extends keyof Now.KettuHookResults
    ? Taken<`${N} answer`, V1.KettuHookResults[N], Now.KettuHookResults[N]>
    : `${N} takes no answer`
}[keyof V1.KettuHookResults]

type Manifest =
  | Taken<'plugin.json', V1.PluginManifest, Now.PluginManifest>
  | Taken<'sh.kettu', V1.KettuPluginExtension, Now.KettuPluginExtension>

type Unbroken<T extends never> = T

export type Check = Unbroken<Calls> | Unbroken<Events> | Unbroken<Answers> | Unbroken<Manifest>
