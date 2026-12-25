// Fails to compile when `../index.d.ts` no longer fits a plugin written against `v1.d.ts`. The
// error names what changed: `Type '"sessions.list result"' does not satisfy the constraint 'never'`.

import type * as Now from '../index'
import type * as V1 from './v1'

/**
 * The names of every key in `T`, at any depth. A type that lost an optional key still accepts a
 * value that has it, so the keys are compared on their own.
 */
type Keys<T, Depth extends readonly unknown[] = []> = Depth['length'] extends 5
  ? never
  : T extends readonly (infer Item)[]
    ? Keys<Item, Depth>
    : T extends object
      ? {
          [K in keyof T & string]-?: K | `${K}.${Keys<NonNullable<T[K]>, [...Depth, unknown]>}`
        }[keyof T & string]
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

// `page` views widened `ViewActionRequest.values` to `FormValue` (adding `number | null | string[]`);
// v1 `form` views still receive only `string | boolean`, so narrow `values` after verifying v1 fits.
type NowEvent<N extends keyof V1.KettuEvents & keyof Now.KettuEvents> = N extends 'view.action'
  ? [V1.ViewActionRequest['values']] extends [Now.KettuEvents[N]['values']]
    ? Omit<Now.KettuEvents[N], 'values'> & {
        values?: Record<string, Extract<Now.FormValue, string | boolean>>
      }
    : Now.KettuEvents[N]
  : Now.KettuEvents[N]

type Events = {
  [N in keyof V1.KettuEvents]: N extends keyof Now.KettuEvents
    ? Given<`${N} payload`, V1.KettuEvents[N], NowEvent<N>>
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
