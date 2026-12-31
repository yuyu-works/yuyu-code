import { asksForAccess, permissionRiskOf } from '../../../../../yuyu_kit/src/main/ets/index';
import type { PermissionOption, PermissionRequest } from '../../../../../yuyu_kit/src/main/ets/index';

export interface NotificationApprovalPolicy {
  showDetails: boolean;
  requireAuthBeforeAllow: boolean;
}

// The notification advertises a single decision. A button's color alone
// cannot distinguish a one-time decision from a persistent grant.
export function notificationPermissionOption(
  permission: PermissionRequest,
  action: 'allow' | 'deny',
  prefs: NotificationApprovalPolicy,
): PermissionOption | undefined {
  if (permission.resolvedOptionId !== undefined || !permission.requestId?.trim()) return undefined;
  if (action === 'allow' && (!prefs.showDetails || prefs.requireAuthBeforeAllow ||
    permission.mustAsk || permission.risky || (permission.clippedDetails?.length ?? 0) > 0 ||
    permissionRiskOf(permission) !== 'safe' || asksForAccess(permission))) return undefined;
  return permission.options.find((option: PermissionOption): boolean => {
    if (option.takesNote === true) return false;
    const kind = option.kind;
    return action === 'allow' ? kind === 'allow_once' || kind === 'allow'
      : kind === 'reject_once' || kind === 'deny' || kind === 'reject';
  });
}
