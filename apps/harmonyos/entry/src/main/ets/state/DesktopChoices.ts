import { reconnectsAfter, RemoteDesktopPrivacy } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DataLaneRoute, RdNode, RdSwitch, RemoteDesktopQuality } from '../../../../../yuyu_kit/src/main/ets/index';
import type { DesktopView } from './RemoteDesktopGestures';

export interface DesktopNodeChange {
  target: RdSwitch;
  previous: RdNode;
  save: () => void;
  sameSession: () => boolean;
}

/** What the user chose on a desktop, for the one that replaces it. */
export class DesktopChoices {
  scope = '';
  privacy = new RemoteDesktopPrivacy();
  privacyHost = '';
  muteOffHost = '';
  quality?: RemoteDesktopQuality;
  smoothOnce = false;
  qualityCurrent?: (hostId: string) => boolean;
  saveQuality?: (quality: RemoteDesktopQuality) => void;
  jpeg = false;
  viewOnly = false;
  screen?: number;
  listed = false;
  displayId?: number;
  view?: DesktopView;
  /** The desktop that was in control when its connection failed. */
  lostId = '';
  replaces?: string;
  lastRoute?: DataLaneRoute;
  node?: RdNode;
  change?: DesktopNodeChange;
  declined = false;
  allowed?: () => boolean;
  reopen?: () => void;
  refusal = '';

  // A later welcome must not revive a rejected desktop, even across a lock.
  refused(reason?: string): boolean {
    if (reason && !reconnectsAfter(reason)) this.refusal = reason;
    return !!this.refusal;
  }

  openedByUser(): void {
    this.refusal = '';
    this.privacy = this.privacy.end();
    this.privacyHost = '';
    this.muteOffHost = '';
    this.lostId = '';
    this.replaces = undefined;
    this.lastRoute = undefined;
    this.node = undefined;
    this.change = undefined;
    this.declined = false;
    this.allowed = undefined;
  }
}
