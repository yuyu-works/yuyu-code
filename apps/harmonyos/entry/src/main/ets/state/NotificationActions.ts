import { asksForAccess, parseExternalDeepLink, permissionRiskOf } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  ExternalDeepLink,
  NotificationDeepLinkParams,
  OpenRequest,
  PermissionOption,
  PermissionRequest,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { NeedItem } from './RequestStore';

export interface NotificationApprovalPolicy {
  showDetails: boolean;
  requireAuthBeforeAllow: boolean;
}

// EntryAbility is exported. Even a parameter-only Want must match a button
// issued by this process. After a restart, stale buttons just open the session.
export class NotificationButtons {
  private readonly issued: Map<string, NotificationDeepLinkParams> = new Map();

  register(id: string, button: NotificationDeepLinkParams): Record<string, string> {
    // Dismissing a turn notification in the system UI need not call back into the app.
    if (this.issued.size >= 512) {
      const oldest = Array.from(this.issued.keys())[0];
      this.issued.delete(oldest);
    }
    this.issued.set(id, button);
    const extras: Record<string, string> = {
      kettuButtonId: id,
      kettuNotifAction: button.action ?? 'open',
      kettuHostId: button.hostId ?? '',
      kettuSessionId: button.sessionId ?? '',
    };
    if (button.requestId !== undefined) extras['kettuRequestId'] = button.requestId;
    return extras;
  }

  receive(uri: string | undefined, extras: Record<string, string>): ExternalDeepLink | null {
    if (uri !== undefined && uri.length > 0) return parseExternalDeepLink(uri);
    const id = extras['kettuButtonId'];
    const button = this.issued.get(id);
    if (button === undefined || button.action !== extras['kettuNotifAction'] ||
      button.hostId !== extras['kettuHostId'] || button.sessionId !== extras['kettuSessionId'] ||
      button.requestId !== extras['kettuRequestId']) {
      const sessionId = extras['kettuSessionId'];
      if (!sessionId) return null;
      return { kind: 'session', hostId: extras['kettuHostId'], sessionId };
    }

    this.issued.delete(id);
    return {
      kind: 'notification_action',
      action: button.action,
      hostId: button.hostId,
      sessionId: button.sessionId,
      requestId: button.requestId,
      notificationId: button.notificationId,
      optionIndex: button.optionIndex,
      replyText: button.action === 'reply' ? extras['kettuReplyText'] : undefined,
    };
  }

  cancel(notificationId: number): void {
    this.issued.forEach((button: NotificationDeepLinkParams, id: string): void => {
      if (button.notificationId === notificationId) this.issued.delete(id);
    });
  }

  clear(): void {
    this.issued.clear();
  }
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
    permissionRiskOf(permission) === 'destructive' || asksForAccess(permission))) return undefined;
  return permission.options.find((option: PermissionOption): boolean => {
    if (option.takesNote === true) return false;
    const kind = option.kind;
    return action === 'allow' ? kind === 'allow_once' || kind === 'allow'
      : kind === 'reject_once' || kind === 'deny' || kind === 'reject';
  });
}

export async function resolveNotificationPermission(
  link: ExternalDeepLink,
  items: NeedItem[],
  prefs: NotificationApprovalPolicy,
  resolvePermission: (sessionId: string, requestId: string, optionId: string) => Promise<void>,
): Promise<boolean> {
  if (link.kind !== 'notification_action' || link.rawUri !== undefined ||
    (link.action !== 'allow' && link.action !== 'deny') ||
    !link.hostId || !link.sessionId || !link.requestId?.trim()) return false;
  const asked = items
    .filter((it: NeedItem): boolean => it.hostId === link.hostId && it.sessionId === link.sessionId)
    .map((it: NeedItem): OpenRequest | undefined => it.request?.asks ?? it.request)
    .find((req: OpenRequest | undefined): boolean =>
      req?.kind === 'permission' && req.entry?.permission?.requestId === link.requestId);
  const permission = asked?.entry?.permission;
  if (permission === undefined) return false;
  const option = notificationPermissionOption(permission, link.action, prefs);
  if (option === undefined) return false;
  await resolvePermission(link.sessionId, permission.requestId, option.optionId);
  return true;
}
