import {
  enabledNotificationKinds, isNotificationKindEnabled, offeredNotificationKinds,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { HostNotificationChoices, NotificationKindKey } from '../../../../../yuyu_kit/src/main/ets/index';

// A connection that survived an account change must not inherit the permissive
// fallback used for older computers that never offered notification choices.
export function allowsNotificationKind(
  choices: HostNotificationChoices | undefined, kind: NotificationKindKey, includeExpiry: boolean,
  needsConfirmation: boolean,
): boolean {
  if (kind === 'subscriptionExpiry') return includeExpiry && choices?.subscriptionExpiry === true;
  if (kind === 'planLimits') return choices?.planLimits === true;
  if (choices === undefined) return !needsConfirmation;
  const offered = offeredNotificationKinds(choices, includeExpiry);
  if (offered.length === 0) return !needsConfirmation;
  if (offered.includes(kind)) return isNotificationKindEnabled(choices, kind);
  // Older computers may not offer every category. Only a known all-off state silences those.
  return enabledNotificationKinds(choices, includeExpiry).length > 0;
}
