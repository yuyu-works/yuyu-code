import { notificationManager } from '@kit.NotificationKit';
import { initialAccountState, OFFICIAL_INSTANCE_ID } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import { DeviceNameDialog } from '../../components/DeviceNameDialog';
import { ACCOUNT_STATE_KEY, accountSession, signInAccount } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import {
  accountAvatarCacheRoot, artifactCacheRoot, botAvatarCacheRoot, deviceCache, folderSize, linkIconCacheRoot,
} from '../../state/DeviceCacheStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, instanceStore, InstanceViewSnapshot } from '../../state/InstanceStore';
import { emptyNotificationSnapshot, NOTIFICATION_STATE_KEY, NotificationSnapshot } from '../../state/NotificationController';
import { securityLock } from '../../state/SecurityLockStore';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { YouActions } from './YuyuYouActions';
import { accountMatchesInstance, canManageDevices, youConnections, youProfile, youStarAllowed } from './YuyuYouModel';
import type { YouDestination, YouTarget } from './YuyuYouModel';
import { YouAccountAction, YuyuYouPage } from './YuyuYouPage';

@Component
export struct YuyuYouRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('sync') selected: string = '';
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @StorageProp(INSTANCE_STATE_KEY) @Watch('sync') instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(NOTIFICATION_STATE_KEY) @Watch('permissionChanged') notifications: NotificationSnapshot = emptyNotificationSnapshot();
  onBack: () => void = () => {};
  onOpen: (target: YouDestination) => void = () => {};

  @State private editingName: boolean = false;
  private actions: YouActions = new YouActions();
  @State private storageBytes: number = -1;
  @State private storageFailed: boolean = false;
  @State private access: 'unknown' | 'on' | 'off' | 'failed' | 'unsupported' = 'unknown';
  private stopConnections?: () => void;
  @State private ownerKey: string = '';
  private targetKey: string = '';
  private attempt: number = 0;
  private permissionRevision: number = 0;

  aboutToAppear(): void {
    this.stopConnections = this.store.onHostConnectionChange((): void => this.sync());
    this.sync();
  }

  aboutToDisappear(): void {
    this.stopConnections?.();
    this.stopConnections = undefined;
    this.editingName = false;
    this.attempt++;
    this.targetKey = '';
    this.ownerKey = '';
  }

  private owner(): string {
    return JSON.stringify([accountSession.sessionGeneration, this.instance.activeId]);
  }

  private target(): string {
    return JSON.stringify([this.owner(), this.instance.policy.allowVendorPush,
      this.selected, this.store.selectedHostId, this.store.hosts.map(host =>
        [host.id, this.store.hostConnectionGeneration(host.id)])]);
  }

  private sync(): void {
    if (this.stopConnections && this.targetKey !== this.target()) this.refresh();
  }

  private refresh(): void {
    if (!this.stopConnections) return;
    const owner = this.owner();
    if (this.ownerKey !== owner) {
      this.editingName = false;
      this.actions = new YouActions();
      this.ownerKey = owner;
    }
    this.targetKey = this.target();
    const attempt = ++this.attempt;
    this.storageBytes = -1;
    this.storageFailed = false;
    this.access = 'unknown';
    void this.measure(attempt);
    void this.permission(attempt, ++this.permissionRevision);
  }

  private current(attempt: number): boolean {
    return this.attempt === attempt && this.targetKey === this.target();
  }

  private permissionChanged(): void {
    if (!this.stopConnections || !this.notifications.loaded || !this.instance.policy.allowVendorPush ||
      this.access === 'unsupported') return;
    this.permissionRevision++;
    this.access = this.notifications.enabled ? 'on' : 'off';
  }

  private async permission(attempt: number, revision: number): Promise<void> {
    if (!this.instance.policy.allowVendorPush || !canIUse('SystemCapability.Notification.Notification')) {
      this.access = 'unsupported';
      return;
    }
    try {
      const enabled = await notificationManager.isNotificationEnabled();
      if (this.current(attempt) && this.permissionRevision === revision) this.access = enabled ? 'on' : 'off';
    } catch {
      if (this.current(attempt) && this.permissionRevision === revision) this.access = 'failed';
    }
  }

  private async measure(attempt: number): Promise<void> {
    try {
      const cache = deviceCache();
      if (!cache) throw new Error('Cache unavailable');
      const pictures = await cache.pictures?.size() ?? 0;
      if (!this.current(attempt)) return;
      const sizes = [pictures, cache.size(), folderSize(artifactCacheRoot()), folderSize(linkIconCacheRoot()),
        folderSize(accountAvatarCacheRoot()), folderSize(botAvatarCacheRoot())];
      if (sizes.some(size => !Number.isFinite(size) || size < 0)) throw new Error('Incomplete size');
      this.storageBytes = sizes.reduce((total: number, size: number): number => total + size, 0);
    } catch {
      if (this.current(attempt)) this.storageFailed = true;
    }
  }

  private active(): boolean {
    return this.stopConnections !== undefined && this.ownerKey === this.owner();
  }

  private guard(): () => boolean {
    const actions = this.actions;
    return (): boolean => this.active() && this.actions === actions;
  }

  private open(target: YouTarget): void {
    if (!this.active()) return;
    if (target === 'name') this.editingName = true;
    else this.onOpen(target);
  }

  private nameGuard(): () => boolean {
    const active = this.guard();
    return (): boolean => this.editingName && active();
  }

  private accountAction(action: YouAccountAction): void {
    const server = this.instance.activeId;
    if (!this.active() || securityLock.isLocked || this.instance.leavingId || server !== instanceStore.activeInstance().id) return;
    if (this.instance.policy.isPrivateInstance) {
      this.open('account');
      return;
    }
    const policy = instanceStore.activePolicy();
    const live = accountSession.state;
    if (server !== OFFICIAL_INSTANCE_ID || policy.isPrivateInstance || instanceStore.gate() ||
      !accountMatchesInstance(live, server, false) || !accountMatchesInstance(this.account, server, false) ||
      this.account.status !== live.status || this.account.reading?.account.id !== live.reading?.account.id ||
      this.account.error !== live.error) return;
    if (action === 'cancel') {
      if (live.status === 'signingIn') accountSession.cancel();
      return;
    }
    if (live.busy || this.account.busy) return;
    if (action === 'signOut') {
      if (live.status === 'signedIn' && live.reading?.account.id) {
        this.actions.signOut(this.store, this.getUIContext(), this.strings.language, this.guard());
      }
      return;
    }
    if (live.status !== 'signedOut') return;
    if (action === 'clearSignIn') {
      if (live.error === 'storage') void accountSession.signOut();
      return;
    }
    const view = youProfile(live, server, '', policy, this.strings.language);
    if (!view.canSignIn || !this.instance.policy.allowOfficialAccount || this.instance.policy.policyBlocked ||
      this.instance.policy.clientUpgradeRequired || (view.state === 'empty' ? 'signIn' : 'retry') !== action) return;
    void signInAccount(this.getUIContext().getHostContext(), this.strings.language, this.store.chosenDeviceName);
  }

  private manage(): void {
    const active = this.guard();
    this.actions.manage(this.store, this.getUIContext().getHostContext(), this.strings.language, (): boolean =>
      active() && canManageDevices(this.account, this.instance.activeId, this.instance.policy));
  }

  private starKey(id: string): string {
    return id ? JSON.stringify([this.ownerKey, this.store.hostPairingKey(id), this.store.hostConnectionGeneration(id)]) :
      this.ownerKey;
  }

  private actionKey(): string {
    return this.starKey(youConnections(this.store.hosts, this.store.starStateByHost, this.store.selectedHostId).via);
  }

  private star(hostId?: string): void {
    const policy = this.instance.policy;
    if (!youStarAllowed(policy, this.store.shouldShowStarPrompt()) ||
      youProfile(this.account, this.instance.activeId, this.instance.activeInstance.name, policy,
        this.strings.language).state === 'reading') return;
    const active = this.guard();
    if (hostId === undefined) {
      this.actions.dismiss(this.store, this.strings.language, active);
      return;
    }
    const via = youConnections(this.store.hosts, this.store.starStateByHost, this.store.selectedHostId);
    if (via.via !== hostId) return;
    const key = this.starKey(hostId);
    const current = (): boolean => {
      if (!active() || !youStarAllowed(this.instance.policy, true)) return false;
      if (!hostId) return true;
      if (!this.store.hostOnline(hostId) || this.starKey(hostId) !== key) return false;
      const live = youConnections(this.store.hosts, this.store.starStateByHost, hostId);
      return live.via === hostId && live.account === via.account;
    };
    this.actions.star(this.store, this.getUIContext().getHostContext(), this.strings, hostId, current);
  }

  build() {
    Stack() {
      YuyuYouPage({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark, selected: this.selected,
        topInset: this.topInset, bottomInset: this.bottomInset, storageBytes: this.storageBytes,
        storageFailed: this.storageFailed, notificationAccess: this.access, actionKey: this.actionKey(),
        onRefresh: (): void => this.refresh(), onBack: this.onBack, onOpen: (target: YouTarget): void => this.open(target),
        onAccount: (action: YouAccountAction): void => this.accountAction(action),
        onManageDevices: (): void => this.manage(),
        onStar: (id: string): void => this.star(id), onDismissStar: (): void => this.star(),
      });
      if (this.editingName) {
        DeviceNameDialog({ store: this.store, palette: this.palette, strings: this.strings, current: this.nameGuard(),
          onClose: (): void => { this.editingName = false; },
          onSaved: (): void => this.store.showToast(this.strings.deviceNameUpdated) });
      }
    }.width('100%').height('100%');
  }
}
