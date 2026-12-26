import { notificationManager } from '@kit.NotificationKit';
import { initialAccountState } from '@yuyu/kit';
import type { AccountViewState } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import {
  accountAvatarCacheRoot, artifactCacheRoot, botAvatarCacheRoot, deviceCache, folderSize, linkIconCacheRoot,
} from '../../state/DeviceCacheStore';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { emptyNotificationSnapshot, NOTIFICATION_STATE_KEY, NotificationSnapshot } from '../../state/NotificationController';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import type { YouTarget } from './YuyuYouModel';
import { YuyuYouPage } from './YuyuYouPage';
import type { YouAccountAction } from './YuyuYouPage';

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
  onOpen: (target: YouTarget) => void = () => {};
  onAccount: (action: YouAccountAction) => void = () => {};
  onStar: (hostId: string) => void = () => {};
  onDismissStar: () => void = () => {};

  @State private storageBytes: number = -1;
  @State private storageFailed: boolean = false;
  @State private access: 'unknown' | 'on' | 'off' | 'failed' | 'unsupported' = 'unknown';
  private stopConnections?: () => void;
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
    this.attempt++;
    this.targetKey = '';
  }

  private target(): string {
    return JSON.stringify([accountSession.sessionGeneration, this.instance.activeId, this.instance.policy.allowVendorPush,
      this.selected, this.store.selectedHostId, this.store.hosts.map(host =>
        [host.id, this.store.hostConnectionGeneration(host.id)])]);
  }

  private sync(): void {
    if (this.stopConnections && this.targetKey !== this.target()) this.refresh();
  }

  private refresh(): void {
    if (!this.stopConnections) return;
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

  build() {
    YuyuYouPage({
      store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark, selected: this.selected,
      topInset: this.topInset, bottomInset: this.bottomInset, storageBytes: this.storageBytes,
      storageFailed: this.storageFailed, notificationAccess: this.access,
      onRefresh: (): void => this.refresh(), onBack: this.onBack, onOpen: this.onOpen, onAccount: this.onAccount,
      onStar: this.onStar, onDismissStar: this.onDismissStar,
    });
  }
}
