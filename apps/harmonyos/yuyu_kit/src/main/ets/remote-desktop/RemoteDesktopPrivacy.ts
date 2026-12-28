type PrivacyState = 'off' | 'on' | 'failed';

/** The last report belongs to this desktop, but a request belongs to just one control channel. */
export class RemoteDesktopPrivacy {
  readonly visible: boolean;
  readonly removable: boolean;
  readonly selected: boolean;
  readonly enabled: boolean;
  readonly removalRestricted: boolean;
  readonly warns: boolean;
  private readonly state: PrivacyState;
  private readonly connected: boolean;

  constructor(visible = false, connected = false, state: PrivacyState = 'off', removable = false, pending?: boolean) {
    this.visible = visible;
    this.connected = connected;
    this.state = state;
    this.removable = removable;
    this.selected = pending ?? (state === 'on');
    this.enabled = connected && pending === undefined && (state !== 'on' || removable);
    this.removalRestricted = connected && pending === undefined && state === 'on' && !removable;
    this.warns = connected && state === 'failed';
  }

  ready(supported: boolean): RemoteDesktopPrivacy {
    return supported ? new RemoteDesktopPrivacy(true, true, this.state, this.removable) : this.end();
  }

  changed(state: PrivacyState, removable: boolean): RemoteDesktopPrivacy {
    return this.visible ? new RemoteDesktopPrivacy(true, this.connected, state, removable) : this;
  }

  press(): RemoteDesktopPrivacy | undefined {
    if (!this.enabled) return undefined;
    return new RemoteDesktopPrivacy(true, true, this.state, this.removable, this.state !== 'on');
  }

  timeout(): RemoteDesktopPrivacy {
    return new RemoteDesktopPrivacy(this.visible, this.connected, this.state, this.removable);
  }

  reconnecting(): RemoteDesktopPrivacy {
    return new RemoteDesktopPrivacy(this.visible, false, this.state, this.removable);
  }

  end(): RemoteDesktopPrivacy { return new RemoteDesktopPrivacy(); }
}
