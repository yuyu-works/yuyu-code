// The rows of Settings › Agents › Sessions agents start.

import { STARTED_LIMIT_NUMBER_FIELDS } from '@shared/number-field'
import type { StartedLimitKey } from '@shared/started-sessions'
import { useHostScope } from '@renderer/stores/host-scope'
<<<<<<< HEAD
import { ControlError, SetInput, SettingSwitch } from './controls'
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { ControlError, SetInput } from './controls'
=======
import { ControlError } from './controls'
import { NumberField } from './number-field'
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
import { useApply } from './use-apply'

<<<<<<< HEAD
/** Whether the sessions agents start from now on show at the top level. */
export function TopLevelSwitch({ label }: { label: string }) {
  const { useSettingsStore } = useHostScope()
  const checked = useSettingsStore((s) => s.settings.startedSessions.topLevel)
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <SettingSwitch
        label={label}
        checked={checked}
        onChange={(topLevel) => apply({ startedSessions: { topLevel } })}
      />
    </>
  )
}

/** One optional limit as a number field (empty = unlimited): applies on Enter or blur, Esc reverts. */
||||||| parent of c19b7b9b8 (chore(sync): map Kettu paths and symbols)
/** One optional limit as a number field (empty = unlimited): applies on Enter or blur, Esc reverts. */
=======
/** One optional limit as a select-or-type number field (empty / No limit = unlimited). */
>>>>>>> c19b7b9b8 (chore(sync): map Kettu paths and symbols)
export function LimitField({ limit, label }: { limit: StartedLimitKey; label: string }) {
  const { useSettingsStore } = useHostScope()
  const value = useSettingsStore((s) => s.settings.startedSessions[limit])
  const [apply, error] = useApply()
  return (
    <>
      <ControlError error={error} />
      <NumberField
        label={label}
        value={value}
        spec={STARTED_LIMIT_NUMBER_FIELDS[limit]}
        data-number-field={`started-${limit}`}
        onChange={(next) => apply({ startedSessions: { [limit]: next } })}
      />
    </>
  )
}
