import { isWeb } from './platform'

export const updatesDisabledByBuild =
  !isWeb && import.meta.env.YUYU_UPDATES_DISABLED_BY_BUILD === true
