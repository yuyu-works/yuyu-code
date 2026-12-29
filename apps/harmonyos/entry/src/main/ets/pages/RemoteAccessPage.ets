// Remote access of a connected computer. The computer lets a paired phone change its name, port
// tunnels and the file inbox, test its relays, and remove the phone itself; everything else is shown
// as the computer has it.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  ActiveUserForwardTunnel,
  AddOwnRelayInput,
  buildRelayChainEntries,
  buildRoutePreview,
  DEFAULT_RELAY_ORDER,
  DiscoveredLoopbackPort,
  evaluateMultiRelayDisableWarning,
  evaluateRelayDisableWarning,
  evaluateRemoteDisconnectGuard,
  HostDiscoverableStatus,
  HostInboxStatus,
  HostSettings,
  HostSettingsRemote,
  HostSettingsRemotePatch,
  HostSummary,
  InboxRecentItem,
  MAX_ENABLED_OWN_RELAYS,
  MAX_SAVED_OWN_RELAYS,
  moveRelaySlotByDelta,
  MultiRelayDisableWarning,
  normalizeRelayOrder,
  OwnRelayConfig,
  ownRelayDisplayName,
  parseOwnRelayLink,
  PRO_RELAY,
  RelayChainEntry,
  RelayDisableTarget,
  RelayDisableWarning,
  RelayRoutingMode,
  RemoteAccessSettingsData,
  RemoteAccessStatusData,
  RemoteDisconnectAction,
  RemoteDisconnectContext,
  RemoteDisconnectGuard,
  RemoteOfficialRegionItem,
  RemotePairedDevice,
  RemoteSettingsPatch,
  resolveHostDiscoverableStatus,
  RoutePreview,
  RoutePreviewStep,
  UpdateOwnRelayInput,
  UserForwardsStatus,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { formatBytes } from '../state/DeviceCache';
import { HostCallError } from '../state/HostSessions';
import type { HostWireEvent } from '../state/LiveSessions';
import {
  parseDiscoveredPorts,
  parseForwardsChangedEvent,
  parseHostInboxStatus,
  parseInboxChangedEvent,
  parseUserForwardsStatus,
} from '../state/RemoteFilesSyncProtocol';
import { YuyuPairedDeviceSheet } from '../yuyu/YuyuPairedDeviceSheet';
import {
  directPortLabel,
  phoneMayChangeRemote,
  preventSleepText,
  remoteOnComputerNote,
} from '../yuyu/YuyuRemoteAccess';
import {
  accountUnreachableText,
  remoteActiveTunnelsLabel,
  remoteInboxActiveTransfersText,
  remoteInboxCustomBadge,
  remoteInboxDefaultBadge,
  remoteInboxFolderLabel,
  remoteInboxFreeSpaceLabel,
  remoteInboxRecentLabel,
  remoteTunnelViaLabel,
} from '../yuyu/YuyuRemoteText';
import { showAppToast } from '../components/ToastOverlay';
import { hostRenamedText } from '../yuyu/YuyuHostText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { ownRelayProblemText, yuyuAppText } from '../yuyu/YuyuAppText';
import { relayComboStrings } from '../theme/RelayComboStrings';
import type { YuyuStrings } from '../theme/Strings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostMarkTile, platformDisplayName } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from '../components/Scrim';

function friendlyDeviceOs(platform: string, kind: string): string {
  const clean = platformDisplayName(platform);
  if (clean.length > 0) {
    return clean;
  }
  const lower = kind.trim().toLowerCase();
  if (lower === 'ios') return 'iOS';
  if (lower === 'android') return 'Android';
  if (lower === 'harmonyos') return 'HarmonyOS';
  if (lower === 'desktop') return 'Desktop';
  return platform.trim() || kind.trim();
}

function isPolicyReadOnlyError(error: Object): boolean {
  if (error instanceof HostCallError) {
    const code = error.code.toLowerCase();
    const msg = error.hostText.toLowerCase();
    return code === 'forbidden' || code === 'read_only' || msg.includes('read-only') || msg.includes('read only') ||
      msg.includes('forbidden') || msg.includes('cannot be changed remotely');
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return msg.includes('read-only') || msg.includes('read only') || msg.includes('forbidden');
  }
  return false;
}

@Component
export struct RemoteAccessPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State loading: boolean = false;
  @State probing: boolean = false;
  @State retryingOwn: boolean = false;
  @State @Watch('changeEnded') savingToggle: boolean = false;
  private changeWaits: (() => void)[] = [];
  @State regionsExpanded: boolean = false;
  @State errorNotice: string = '';
  @State infoNotice: string = '';
  @State editingHostName: boolean = false;
  @State hostNameDraft: string = '';
  @State savingHostName: boolean = false;
  @State hostNameError: string = '';
  @State @Watch('changeEnded') pendingDisableWarning: RelayDisableWarning | null = null;
  @State @Watch('changeEnded') pendingDisconnectGuard: RemoteDisconnectGuard | null = null;
  @State pendingDisconnectAction: RemoteDisconnectAction | null = null;
  @State pendingPortValue: number | null = null;
  @State directPortDraft: string = '';
  @State directPortError: string = '';
  @State forwardsStatus: UserForwardsStatus | null = null;
  @State inboxStatus: HostInboxStatus | null = null;
  @State scannedPorts: DiscoveredLoopbackPort[] = [];
  @State scanningPorts: boolean = false;
  private revokeHostId: string = '';
  private revokeGeneration: number = -1;
  @State revokeTarget: RemotePairedDevice | null = null;
  @State revoking: boolean = false;
  @State openedDevice: RemotePairedDevice | null = null;
  @State deviceSheetOpen: boolean = false;
  // Multi-relay combination & Add/Edit Self-Hosted Relay sheet state
  @State expandedPoolSlot: string = '';
  @State @Watch('changeEnded') pendingMultiWarning: MultiRelayDisableWarning | null = null;
  @State ownSheetOpen: boolean = false;
  @State editingOwnId: string = '';
  @State ownNameDraft: string = '';
  @State ownUrlDraft: string = '';
  @State ownKeyDraft: string = '';
  @State ownPinDraft: string = '';
  @State ownSheetBusy: boolean = false;
  @State ownSheetError: string = '';
  private unsubHostEvents: HostEventUnsubscribe | null = null;

  aboutToAppear(): void {
    const cachedForwards = this.store.hostForwardsStatus(this.hostId);
    if (cachedForwards !== undefined) this.forwardsStatus = cachedForwards;
    const cachedInbox = this.store.hostInboxStatus(this.hostId);
    if (cachedInbox !== undefined) this.inboxStatus = cachedInbox;
    this.unsubHostEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      if (ev.type === 'forwards.changed') {
        const parsed = parseForwardsChangedEvent(ev.raw);
        if (parsed !== undefined) this.forwardsStatus = parsed;
      } else if (ev.type === 'inbox.changed') {
        const parsed = parseInboxChangedEvent(ev.raw);
        if (parsed !== undefined) this.inboxStatus = parsed;
      }
    });
    void this.refresh();
  }

  aboutToDisappear(): void {
    this.revokeHostId = '';
    if (this.unsubHostEvents !== null) {
      this.unsubHostEvents();
      this.unsubHostEvents = null;
    }
  }

  private host(): HostSummary | undefined {
    return this.store.hosts.find((row: HostSummary): boolean => row.id === this.hostId);
  }

  private status(): RemoteAccessStatusData | undefined {
    // Reference remoteAccessRevision so ArkUI V1 tracks push updates cleanly.
    const _rev = this.store.remoteAccessRevision;
    void _rev;
    return this.store.remoteStatusForHost(this.hostId);
  }

  private settings(): RemoteAccessSettingsData | undefined {
    const _rev = this.store.remoteAccessRevision;
    void _rev;
    return this.store.remoteSettingsForHost(this.hostId);
  }

  /** The computer refuses the other settings from a phone, so the page only shows them. */
  private canChange(key: string): boolean {
    return phoneMayChangeRemote(key);
  }

  private canChangeSlot(entry: RelayChainEntry): boolean {
    if (entry.kind === 'own') return this.canChange('ownRelays');
    return entry.kind === 'official' ? this.canChange('officialRelay') : this.canChange('communityRelay');
  }

  /** A dash until the computer has told the setting. */
  private onOff(on: boolean | undefined): string {
    if (on === undefined) return '—';
    return on ? this.strings.raDiscoverableOn : this.strings.raDiscoverableOff;
  }

  private displayHostName(): string {
    const settingsName = this.settings()?.name ?? '';
    if (settingsName.length > 0) return settingsName;
    const statusName = this.status()?.hostName ?? '';
    if (statusName.length > 0) return statusName;
    return this.host()?.name ?? this.strings.raTitle;
  }

  private isRemoteEnabled(): boolean {
    const cfg = this.settings();
    if (cfg !== undefined) return cfg.enabled;
    const st = this.status()?.state ?? 'running';
    return st !== 'stopped' && st !== 'off';
  }

  private isOfficialEnabled(): boolean {
    const cfg = this.settings();
    if (cfg !== undefined) return cfg.officialRelay;
    const st = this.status()?.officialState ?? 'off';
    return st.length > 0 && st !== 'off' && st !== 'disabled';
  }

  private visibleRegions(): RemoteOfficialRegionItem[] {
    const regions = this.status()?.officialRegions ?? [];
    return PRO_RELAY ? regions : regions.filter((region: RemoteOfficialRegionItem): boolean => region.group !== 'official');
  }

  private isOwnConfigured(): boolean {
    const cfg = this.settings();
    if (cfg !== undefined && cfg.ownRelayConfigured) return true;
    return this.status()?.ownRelay.configured === true;
  }

  private isOwnEnabled(): boolean {
    const cfg = this.settings();
    if (cfg !== undefined) return cfg.ownRelayEnabled;
    return this.status()?.ownRelay.enabled === true;
  }

  private isMultiRelayHost(): boolean {
    const _rev = this.store.remoteAccessRevision;
    const _adminRev = this.store.hostAdminRevision;
    void _rev;
    void _adminRev;
    return this.store.hostMultiRelaySupported(this.hostId);
  }

  private multiRelayMode(): RelayRoutingMode {
    return this.settings()?.relayMode ?? this.status()?.mode ?? 'priority';
  }

  private multiOwnRelays(): OwnRelayConfig[] {
    const fromSettings = this.settings()?.ownRelays;
    if (fromSettings !== undefined) return fromSettings;
    const fromFull = this.remoteSettingsFull()?.ownRelays;
    if (fromFull !== undefined) return fromFull;
    const fromStatus = this.status()?.ownRelays;
    if (fromStatus !== undefined && fromStatus.length > 0) {
      const out: OwnRelayConfig[] = [];
      for (let i = 0; i < fromStatus.length; i++) {
        const rep = fromStatus[i];
        if (rep.id !== undefined && rep.url !== undefined) {
          out.push({
            id: rep.id,
            name: rep.name ?? null,
            url: rep.url,
            pin: rep.pinned ? 'pinned' : null,
            enabled: rep.enabled,
          });
        }
      }
      return out;
    }
    return [];
  }

  private multiRelayOrder(): string[] {
    const ownRelays = this.multiOwnRelays();
    const raw = this.settings()?.relayOrder ?? this.remoteSettingsFull()?.relayOrder ?? this.status()?.order ?? DEFAULT_RELAY_ORDER;
    return normalizeRelayOrder(raw, ownRelays);
  }

  private multiOfficialEnabled(): boolean {
    const cfg = this.settings();
    if (cfg?.officialRelayPool !== undefined) return cfg.officialRelayPool;
    const st = this.status();
    if (st?.officialEnabled !== undefined) return st.officialEnabled;
    return false;
  }

  private multiCommunityEnabled(): boolean {
    const cfg = this.settings();
    if (cfg?.communityRelayPool !== undefined) return cfg.communityRelayPool;
    const st = this.status();
    if (st?.communityEnabled !== undefined) return st.communityEnabled;
    return this.isOfficialEnabled();
  }

  private relayChainEntries(): RelayChainEntry[] {
    const st = this.status() ?? null;
    const cloudOff = this.hostSettings()?.cloud?.enabled === false || this.host()?.cloudEnabled === false;
    const signedIn = st !== null ? st.accountSignedIn : true;
    return buildRelayChainEntries({
      relayOrder: this.multiRelayOrder(),
      relayMode: this.multiRelayMode(),
      officialRelay: this.multiOfficialEnabled(),
      communityRelay: this.multiCommunityEnabled(),
      ownRelays: this.multiOwnRelays(),
      status: st,
      cloudOff,
      signedIn,
      accountRelayGroups: this.store.accountRelayGroups().length > 0 ? this.store.accountRelayGroups() : null,
    });
  }

  private routePreview(): RoutePreview {
    return buildRoutePreview(this.relayChainEntries(), this.multiRelayMode());
  }

  private enabledSlots(): string[] {
    const entries = this.relayChainEntries();
    const slots: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].enabled) slots.push(entries[i].slot);
    }
    return slots;
  }

  private enabledOwnCount(): number {
    const list = this.multiOwnRelays();
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i].enabled) count++;
    }
    return count;
  }

  private async handleSetRelayMode(mode: RelayRoutingMode): Promise<void> {
    if (this.savingToggle || mode === this.multiRelayMode()) return;
    this.savingToggle = true;
    this.errorNotice = '';
    this.infoNotice = '';
    try {
      await this.store.setHostRelayMode(this.hostId, mode);
    } catch (error) {
      if (isPolicyReadOnlyError(error as Object)) {
        this.infoNotice = this.strings.raHostReadOnlyNote;
      } else {
        this.errorNotice = error instanceof Error && error.message.length > 0
          ? error.message : this.strings.raActionFailed;
      }
      await this.store.loadHostRemoteAccess(this.hostId).catch((): void => {});
    } finally {
      this.savingToggle = false;
    }
  }

  private async handleReorderSlot(slot: string, delta: number): Promise<void> {
    if (this.savingToggle) return;
    const nextOrder = moveRelaySlotByDelta(this.multiRelayOrder(), slot, delta);
    if (nextOrder === null) return;
    this.savingToggle = true;
    this.errorNotice = '';
    this.infoNotice = '';
    try {
      await this.store.reorderHostRelays(this.hostId, nextOrder);
    } catch (error) {
      if (isPolicyReadOnlyError(error as Object)) {
        this.infoNotice = this.strings.raHostReadOnlyNote;
      } else {
        this.errorNotice = error instanceof Error && error.message.length > 0
          ? error.message : this.strings.raActionFailed;
      }
      await this.store.loadHostRemoteAccess(this.hostId).catch((): void => {});
    } finally {
      this.savingToggle = false;
    }
  }

  private handleMultiSlotToggle(entry: RelayChainEntry, nextOn: boolean): void {
    if (this.savingToggle || entry.lockedReason !== null) return;
    if (nextOn) {
      if (entry.kind === 'own' && this.enabledOwnCount() >= MAX_ENABLED_OWN_RELAYS) {
        this.errorNotice = yuyuAppText(this.strings.language).ownMaxEnabledReached;
        return;
      }
      void this.applyMultiSlotChange(entry.slot, true);
      return;
    }
    const warning = evaluateMultiRelayDisableWarning({
      targetSlot: entry.slot,
      action: 'disable',
      enabledSlots: this.enabledSlots(),
      devices: this.status()?.devices ?? [],
      onlineIds: this.status()?.onlineIds ?? [],
    });
    if (warning !== null) {
      this.pendingMultiWarning = warning;
      return;
    }
    void this.applyMultiSlotChange(entry.slot, false);
  }

  private async applyMultiSlotChange(slot: string, nextOn: boolean): Promise<void> {
    if (slot === 'official') {
      const patch: RemoteSettingsPatch = { officialRelay: nextOn };
      await this.applyRemotePatch(patch);
      return;
    }
    if (slot === 'community') {
      const patch: RemoteSettingsPatch = { communityRelay: nextOn };
      await this.applyRemotePatch(patch);
      return;
    }
    if (slot.startsWith('own:')) {
      const id = slot.slice('own:'.length);
      this.savingToggle = true;
      this.errorNotice = '';
      this.infoNotice = '';
      try {
        const input: UpdateOwnRelayInput = { id, enabled: nextOn };
        const res = await this.store.updateHostOwnRelay(this.hostId, input);
        if (!res.ok) {
          this.errorNotice = ownRelayProblemText(res.problem ?? res.error, this.strings.language);
          showAppToast(this.errorNotice);
        }
      } catch (error) {
        this.showRefusal(error as Object);
      } finally {
        this.savingToggle = false;
      }
    }
  }

  private confirmMultiWarningAction(): void {
    const warning = this.pendingMultiWarning;
    this.pendingMultiWarning = null;
    if (warning === null) return;
    if (warning.action === 'remove' && warning.targetSlot.startsWith('own:')) {
      void this.executeRemoveOwnRelay(warning.targetSlot.slice('own:'.length));
      return;
    }
    void this.applyMultiSlotChange(warning.targetSlot, false);
  }

  private openAddOwnSheet(): void {
    this.editingOwnId = '';
    this.ownNameDraft = '';
    this.ownUrlDraft = '';
    this.ownKeyDraft = '';
    this.ownPinDraft = '';
    this.ownSheetError = '';
    this.ownSheetBusy = false;
    this.ownSheetOpen = true;
  }

  private openEditOwnSheet(config: OwnRelayConfig): void {
    this.editingOwnId = config.id;
    this.ownNameDraft = config.name ?? '';
    this.ownUrlDraft = config.url;
    this.ownKeyDraft = '';
    this.ownPinDraft = config.pin ?? '';
    this.ownSheetError = '';
    this.ownSheetBusy = false;
    this.ownSheetOpen = true;
  }

  private async pasteOwnRelayLink(): Promise<void> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      const text = data.getPrimaryText();
      if (text !== undefined && text !== null && text.trim().length > 0) {
        this.applyOwnUrlOrLinkInput(text.trim());
      }
    } catch {
      // Clipboard unavailable.
    }
  }

  private applyOwnUrlOrLinkInput(raw: string): void {
    const parsed = parseOwnRelayLink(raw);
    if (parsed !== undefined) {
      this.ownUrlDraft = parsed.url;
      if (parsed.accessKey !== undefined) {
        this.ownKeyDraft = parsed.accessKey;
      }
      if (parsed.pin !== undefined) {
        this.ownPinDraft = parsed.pin;
      }
      this.ownSheetError = '';
      return;
    }
    this.ownUrlDraft = raw;
    this.ownSheetError = '';
  }

  private async submitOwnRelaySheet(): Promise<void> {
    if (this.ownSheetBusy) return;
    const rawUrl = this.ownUrlDraft.trim();
    if (rawUrl.length === 0) {
      this.ownSheetError = yuyuAppText(this.strings.language).problemAddress;
      return;
    }
    let url = rawUrl;
    let keyStr = this.ownKeyDraft.trim();
    let pinStr = this.ownPinDraft.trim();
    const parsedLink = parseOwnRelayLink(rawUrl);
    if (parsedLink !== undefined) {
      url = parsedLink.url;
      if (keyStr.length === 0 && parsedLink.accessKey !== undefined) {
        keyStr = parsedLink.accessKey;
      }
      if (pinStr.length === 0 && parsedLink.pin !== undefined) {
        pinStr = parsedLink.pin;
      }
    }
    const nameTrimmed = this.ownNameDraft.trim();
    const nameVal: string | null = nameTrimmed.length > 0 ? nameTrimmed : null;
    const pinVal: string | null = pinStr.length > 0 ? pinStr : null;
    this.ownSheetBusy = true;
    this.ownSheetError = '';
    try {
      if (this.editingOwnId.length === 0) {
        const input: AddOwnRelayInput = {
          url,
          key: keyStr.length > 0 ? keyStr : null,
          pin: pinVal,
          name: nameVal,
        };
        const res = await this.store.addHostOwnRelay(this.hostId, input);
        if (res.ok) {
          this.ownKeyDraft = '';
          this.ownSheetOpen = false;
        } else {
          this.ownSheetError = ownRelayProblemText(res.problem ?? res.error, this.strings.language);
        }
      } else {
        const input: UpdateOwnRelayInput = {
          id: this.editingOwnId,
          name: nameVal,
          url,
          pin: pinVal,
        };
        if (keyStr.length > 0) {
          input.key = keyStr;
        }
        const res = await this.store.updateHostOwnRelay(this.hostId, input);
        if (res.ok) {
          this.ownKeyDraft = '';
          this.ownSheetOpen = false;
        } else {
          this.ownSheetError = ownRelayProblemText(res.problem ?? res.error, this.strings.language);
        }
      }
    } catch (error) {
      if (isPolicyReadOnlyError(error as Object)) {
        this.ownSheetError = this.strings.raHostReadOnlyNote;
      } else {
        this.ownSheetError = error instanceof Error && error.message.length > 0
          ? error.message : this.strings.raActionFailed;
      }
    } finally {
      this.ownSheetBusy = false;
    }
  }

  private requestRemoveOwnRelay(id: string): void {
    const slot = `own:${id}`;
    this.ownSheetOpen = false;
    const warning = evaluateMultiRelayDisableWarning({
      targetSlot: slot,
      action: 'remove',
      enabledSlots: this.enabledSlots(),
      devices: this.status()?.devices ?? [],
      onlineIds: this.status()?.onlineIds ?? [],
    });
    if (warning !== null) {
      this.pendingMultiWarning = warning;
      return;
    }
    void this.executeRemoveOwnRelay(id);
  }

  private async executeRemoveOwnRelay(id: string): Promise<void> {
    this.savingToggle = true;
    this.errorNotice = '';
    this.infoNotice = '';
    try {
      await this.store.removeHostOwnRelay(this.hostId, id);
    } catch (error) {
      if (isPolicyReadOnlyError(error as Object)) {
        this.infoNotice = this.strings.raHostReadOnlyNote;
      } else {
        this.errorNotice = error instanceof Error && error.message.length > 0
          ? error.message : this.strings.raActionFailed;
      }
    } finally {
      this.savingToggle = false;
    }
  }

  private entryDisplayTitle(entry: RelayChainEntry): string {
    const c = relayComboStrings(this.strings.language);
    if (entry.kind === 'official') return c.officialTitle;
    if (entry.kind === 'community') return c.communityTitle;
    if (entry.name !== null && entry.name.length > 0) return entry.name;
    if (entry.url !== null && entry.url.length > 0) return ownRelayDisplayName(entry.url);
    return c.ownDefaultName;
  }

  private stepLabel(step: RoutePreviewStep): string {
    const c = relayComboStrings(this.strings.language);
    const base = step.kind === 'official'
      ? c.officialTitle
      : (step.kind === 'community'
        ? c.communityTitle
        : (step.name !== null && step.name.length > 0
          ? step.name
          : (step.url !== null ? ownRelayDisplayName(step.url) : c.ownDefaultName)));
    if (this.multiRelayMode() === 'priority' && step.rank !== null) {
      return `#${step.rank} ${base}`;
    }
    if (step.bestRtt !== null) {
      return `${base} ${step.bestRtt}ms`;
    }
    return base;
  }

  private entryStateLabel(entry: RelayChainEntry): string {
    const c = relayComboStrings(this.strings.language);
    if (entry.connected) return c.ownConnected;
    if (entry.connecting) return c.ownConnecting;
    if (entry.kind === 'own' && !entry.ownReport?.state) return '—';
    if (entry.failed) return entry.kind === 'own' ? c.ownDisconnected : this.officialFailureLabel(c.ownDisconnected);
    const status = this.status();
    if (status === undefined) return '—';
    if (entry.kind === 'community' && !status.communityRelays?.length && !entry.regions.length) return '—';
    if (entry.kind === 'official' && !status.officialRelays?.length && !entry.regions.length) return '—';
    return c.ownDisconnected;
  }

  private entrySubtitle(entry: RelayChainEntry): string {
    const c = relayComboStrings(this.strings.language);
    if (PRO_RELAY && entry.kind === 'official') {
      if (entry.lockedReason === 'pro_required') return yuyuAppText(this.strings.language).officialDescFreeLocked;
      if (entry.lockedReason === 'signed_out') return c.officialDescSignedOut;
      if (entry.lockedReason === 'local') return c.officialDescLocal;
      if (entry.connected && entry.connectedRegionCount > 0) {
        const onlineText = c.officialRegionsOnline.replace('%d', String(entry.connectedRegionCount));
        return entry.bestRtt !== null ? `${onlineText} · ${entry.bestRtt} ms` : onlineText;
      }
      if (entry.enabled) {
        const stateLabel = this.entryStateLabel(entry);
        return `${c.officialDescPro} · ${stateLabel}`;
      }
      return c.officialDescPro;
    }
    if (entry.kind === 'community') {
      if (entry.lockedReason === 'signed_out') return c.officialDescSignedOut;
      if (entry.lockedReason === 'local') return c.officialDescLocal;
      if (entry.connected && entry.connectedRegionCount > 0) {
        const onlineText = c.communityRegionsOnline.replace('%d', String(entry.connectedRegionCount));
        return entry.bestRtt !== null ? `${onlineText} · ${entry.bestRtt} ms` : onlineText;
      }
      if (entry.enabled) {
        const stateLabel = this.entryStateLabel(entry);
        return `${c.communityDesc} · ${stateLabel}`;
      }
      return c.communityDesc;
    }
    const hostLabel = entry.url !== null ? ownRelayDisplayName(entry.url) : '';
    const stateLabel = !entry.enabled
      ? c.ownDisabled
      : this.entryStateLabel(entry);
    const rttSuffix = entry.bestRtt !== null ? ` · ${entry.bestRtt} ms` : '';
    const keyTail = entry.ownReport?.keyTail ?? '';
    const tailSuffix = keyTail.length > 0 ? ` · ••••${keyTail}` : '';
    return hostLabel.length > 0 ? `${hostLabel} · ${stateLabel}${rttSuffix}${tailSuffix}` : `${stateLabel}${rttSuffix}`;
  }

  private multiWarningBody(warning: MultiRelayDisableWarning): string {
    if (warning.leavesNone) {
      return yuyuAppText(this.strings.language).warnLastRelayBody.replace('{count}', String(warning.affectedCount));
    }
    const sep = this.strings.language === 'zh-CN' ? '、' : ', ';
    const names = warning.offlineNames.slice(0, 3).join(sep);
    return yuyuAppText(this.strings.language).warnOfflineDevicesBody
      .replace('{count}', String(warning.affectedCount))
      .replace('{names}', names);
  }

  private discoverableStatus(): HostDiscoverableStatus {
    const cloudOn = this.isMultiRelayHost()
      ? ((PRO_RELAY && this.multiOfficialEnabled()) || this.multiCommunityEnabled())
      : this.isOfficialEnabled();
    const ownConfigured = this.isMultiRelayHost()
      ? this.multiOwnRelays().length > 0
      : this.isOwnConfigured();
    const ownOn = this.isMultiRelayHost()
      ? this.enabledOwnCount() > 0
      : this.isOwnEnabled();
    return resolveHostDiscoverableStatus(
      this.isRemoteEnabled(),
      this.settings()?.discoverable ?? true,
      cloudOn,
      ownConfigured,
      ownOn,
    );
  }

  private discoverableValueLabel(): string {
    const st = this.discoverableStatus();
    if (!st.active) return this.strings.raDiscoverableInactive;
    return st.enabled ? this.strings.raDiscoverableOn : this.strings.raDiscoverableOff;
  }

  private discoverableValueColor(): string {
    const st = this.discoverableStatus();
    return st.active && st.enabled ? this.palette.success : this.palette.ink3;
  }

  private discoverableNote(): string {
    const st = this.discoverableStatus();
    if (st.mode === 'both') return this.strings.raDiscoverableBothNote;
    if (st.mode === 'official') return this.strings.raDiscoverableOfficialNote;
    if (st.mode === 'own') return this.strings.raDiscoverableOwnNote;
    if (st.mode === 'off') return this.strings.raDiscoverableOffNote;
    return this.strings.raDiscoverableDisabledNote;
  }

  private hostSettings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  private remoteSettingsFull(): HostSettingsRemote | undefined {
    return this.hostSettings()?.remote;
  }

  private activeRouteKind(): string {
    const h = this.host();
    if (h === undefined) return 'unknown';
    if (h.connection === 'direct') return 'direct';
    if (h.connection === 'relay') {
      return h.relayIsOwn === true ? 'own-relay' : 'relay';
    }
    return 'unknown';
  }

  private disconnectContext(): RemoteDisconnectContext {
    return {
      activeRoute: this.activeRouteKind(),
      relayEnabled: this.isOfficialEnabled(),
      ownRelayEnabled: this.isOwnConfigured() && this.isOwnEnabled(),
      directEnabled: this.remoteSettingsFull()?.direct ?? true,
    };
  }

  private guardReasonBody(guard: RemoteDisconnectGuard): string {
    const copy = yuyuAppText(this.strings.language);
    switch (guard.reasonKey) {
      case 'disable_remote': return copy.remoteGuardDisableRemote;
      case 'disable_active_relay': return copy.remoteGuardDisableRelay;
      case 'disable_active_own_relay': return copy.remoteGuardDisableOwnRelay;
      case 'disable_active_direct': return copy.remoteGuardDisableDirect;
      case 'change_active_port': return copy.remoteGuardChangePort;
      case 'reset_remote': return copy.remoteGuardReset;
      case 'remove_this_device': return copy.remoteGuardRemoveThisDevice;
      default: return copy.remoteGuardTitle;
    }
  }

  /** Why a switch went back. The notice is at the top of the page, which may be out of sight, so it is also a toast. */
  private showRefusal(error: Object): void {
    if (isPolicyReadOnlyError(error)) {
      this.infoNotice = this.strings.raHostReadOnlyNote;
      showAppToast(this.infoNotice);
      return;
    }
    this.errorNotice = rpcFailureWords(error, this.strings.language, this.strings.raActionFailed);
    showAppToast(this.errorNotice);
  }

  /** Runs what a switch asks for, and is done once it was answered or its warning turned down. */
  private afterChange(run: () => void): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      this.changeWaits.push(resolve);
      run();
      this.changeEnded();
    });
  }

  private changeEnded(): void {
    // Closing a warning and starting to save happen one after the other in one press.
    setTimeout((): void => {
      if (this.savingToggle || this.pendingDisableWarning !== null || this.pendingMultiWarning !== null ||
        this.pendingDisconnectGuard !== null) return;
      const waits = this.changeWaits;
      this.changeWaits = [];
      for (const done of waits) done();
    }, 0);
  }

  private requestGuardedAction(action: RemoteDisconnectAction, portValue: number | null = null): void {
    const guard = evaluateRemoteDisconnectGuard(action, this.disconnectContext());
    if (guard.requiresConfirm) {
      this.pendingDisconnectGuard = guard;
      this.pendingDisconnectAction = action;
      this.pendingPortValue = portValue;
      return;
    }
    void this.executeGuardedAction(action, portValue);
  }

  private async executeGuardedAction(action: RemoteDisconnectAction, portValue: number | null): Promise<void> {
    if (action === 'disable_remote') {
      const p: RemoteSettingsPatch = { enabled: false };
      await this.applyRemotePatch(p);
      return;
    }
    if (action === 'disable_official_relay') {
      const p: RemoteSettingsPatch = { relay: false };
      await this.applyRemotePatch(p);
      return;
    }
    if (action === 'disable_own_relay') {
      const p: RemoteSettingsPatch = { ownRelayEnabled: false };
      await this.applyRemotePatch(p);
      return;
    }
    if (action === 'disable_direct') {
      await this.applyHostRemotePatch({ direct: false });
      return;
    }
    if (action === 'change_direct_port' && portValue !== null) {
      await this.applyHostRemotePatch({ directPort: portValue });
      return;
    }
  }

  private async applyHostRemotePatch(patch: HostSettingsRemotePatch): Promise<void> {
    this.savingToggle = true;
    this.errorNotice = '';
    this.infoNotice = '';
    try {
      await this.store.updateHostSettingsPatch(this.hostId, { remote: patch });
      await this.refresh();
    } catch (error) {
      this.showRefusal(error as Object);
    } finally {
      this.savingToggle = false;
    }
  }

  private async scanLoopbackPorts(): Promise<void> {
    if (this.scanningPorts) return;
    this.scanningPorts = true;
    try {
      const raw = await this.store.requestHost(this.hostId, 'forwards.listPorts', null);
      this.scannedPorts = parseDiscoveredPorts(raw);
    } catch {
      this.scannedPorts = [];
    } finally {
      this.scanningPorts = false;
    }
  }

  private async disconnectAllForwards(): Promise<void> {
    try {
      const res = await this.store.requestHost(this.hostId, 'forwards.disconnectAll', null);
      if (res !== null && typeof res === 'object') {
        this.forwardsStatus = parseUserForwardsStatus(res);
      }
      await this.refresh();
    } catch {
      this.errorNotice = this.strings.raActionFailed;
    }
  }

  private isForwardsEnabled(): boolean {
    if (this.forwardsStatus !== null) return this.forwardsStatus.enabled;
    return this.remoteSettingsFull()?.allowUserForwards === true;
  }

  private isLanForwardsEnabled(): boolean {
    return this.remoteSettingsFull()?.allowLanForwards ?? this.forwardsStatus?.allowLanForwards ?? false;
  }

  private isInboxRequireConfirm(): boolean {
    if (this.inboxStatus !== null) return this.inboxStatus.requireConfirm;
    return this.remoteSettingsFull()?.inbox?.requireConfirm === true;
  }

  private tunnelSubtitle(tunnel: ActiveUserForwardTunnel): string {
    const parts: string[] = [];
    if (tunnel.deviceName.length > 0) parts.push(tunnel.deviceName);
    const viaText = remoteTunnelViaLabel(this.strings.language, tunnel.via, tunnel.relayLabel);
    if (viaText.length > 0) parts.push(viaText);
    return parts.join(' · ');
  }

  private portBadgeText(port: DiscoveredLoopbackPort): string {
    const detail = port.process ?? port.label ?? '';
    return detail.length > 0 ? `${port.host}:${port.port} (${detail})` : `${port.host}:${port.port}`;
  }

  private activeForwardsTunnels(): ActiveUserForwardTunnel[] {
    return this.forwardsStatus?.activeTunnels ?? [];
  }

  private inboxResolvedDir(): string {
    return this.inboxStatus?.resolvedDir ?? '';
  }

  private inboxIsCustomDir(): boolean {
    return this.inboxStatus?.isCustomDir === true;
  }

  private inboxFreeSpaceText(): string {
    const free = this.inboxStatus?.freeBytes;
    return free !== undefined && free !== null ? formatBytes(free) : '';
  }

  private inboxActiveTransferCount(): number {
    return this.inboxStatus?.activeTransfers ?? 0;
  }

  private recentInboxItems(): InboxRecentItem[] {
    return (this.inboxStatus?.recent ?? []).slice(0, 5);
  }

  private async refresh(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.errorNotice = '';
    try {
      await this.store.loadHostRemoteAccess(this.hostId);
      await this.store.loadHostAdminCore(this.hostId).catch((): void => {});
      const portVal = this.remoteSettingsFull()?.directPort ?? 0;
      this.directPortDraft = portVal > 0 ? String(portVal) : '';
      try {
        const fwdRaw = await this.store.requestHost(this.hostId, 'forwards.status', null);
        if (fwdRaw !== null && typeof fwdRaw === 'object') {
          this.forwardsStatus = parseUserForwardsStatus(fwdRaw);
        }
      } catch {
        // Optional RPC on older hosts.
      }
      try {
        const inboxRaw = await this.store.requestHost(this.hostId, 'inbox.status', null);
        if (inboxRaw !== null && typeof inboxRaw === 'object') {
          this.inboxStatus = parseHostInboxStatus(inboxRaw);
        }
      } catch {
        // Optional RPC on older hosts.
      }
    } catch {
      this.errorNotice = this.strings.raLoadFailed;
    } finally {
      this.loading = false;
    }
  }

  private async applyRemotePatch(patch: RemoteSettingsPatch): Promise<void> {
    this.savingToggle = true;
    this.errorNotice = '';
    this.infoNotice = '';
    try {
      await this.store.updateHostRemoteSettings(this.hostId, patch);
    } catch (error) {
      this.showRefusal(error as Object);
      await this.store.loadHostRemoteAccess(this.hostId).catch((): void => {});
    } finally {
      this.savingToggle = false;
    }
  }

  private handleRelayToggle(target: RelayDisableTarget, nextOn: boolean): void {
    if (this.savingToggle) return;
    if (nextOn) {
      const patch: RemoteSettingsPatch = target === 'official'
        ? { relay: true }
        : { ownRelayEnabled: true };
      void this.applyRemotePatch(patch);
      return;
    }
    const warning = evaluateRelayDisableWarning({
      officialEnabled: this.isOfficialEnabled(),
      ownEnabled: this.isOwnEnabled(),
      target,
      devices: this.status()?.devices ?? [],
    });
    if (warning.kind !== 'none') {
      this.pendingDisableWarning = warning;
      return;
    }
    const guardAction: RemoteDisconnectAction = target === 'official'
      ? 'disable_official_relay'
      : 'disable_own_relay';
    this.requestGuardedAction(guardAction);
  }

  private confirmRelayDisable(): void {
    const warning = this.pendingDisableWarning;
    this.pendingDisableWarning = null;
    if (warning === null || warning.target === undefined) {
      return;
    }
    const patch: RemoteSettingsPatch = warning.target === 'official'
      ? { relay: false }
      : { ownRelayEnabled: false };
    void this.applyRemotePatch(patch);
  }

  private async handleProbeOfficial(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    this.errorNotice = '';
    try {
      await this.store.measureHostRemoteRelays(this.hostId);
    } catch (error) {
      this.errorNotice = formatAppActionFailure('host_measure_relays', error as BotActionError, this.strings.language);
    } finally {
      this.probing = false;
    }
  }

  private async handleRetryOwn(): Promise<void> {
    if (this.retryingOwn) return;
    this.retryingOwn = true;
    this.errorNotice = '';
    try {
      await this.store.retryHostRemoteRelay(this.hostId);
    } catch {
      this.errorNotice = this.strings.raActionFailed;
    } finally {
      this.retryingOwn = false;
    }
  }

  private async saveHostName(): Promise<void> {
    const trimmed = this.hostNameDraft.trim();
    if (trimmed.length === 0 || this.savingHostName) return;
    this.savingHostName = true;
    this.hostNameError = '';
    try {
      const tookIt = await this.store.renameHost(this.hostId, trimmed);
      await this.store.loadHostRemoteAccess(this.hostId).catch((): void => {});
      this.editingHostName = false;
      showAppToast(hostRenamedText(tookIt, this.strings.language), '', undefined, 'check-circle');
    } catch (error) {
      this.hostNameError = rpcFailureWords(error, this.strings.language, this.strings.raActionFailed);
    } finally {
      this.savingHostName = false;
    }
  }

  private async confirmRevokeDevice(): Promise<void> {
    const target = this.revokeTarget;
    if (target === null || this.revoking) return;
    const hostId = this.revokeHostId;
    const generation = this.revokeGeneration;
    if (this.hostId !== hostId || !this.store.hasPairedHost(hostId) || !target.isCurrent ||
      !target.id || target.id !== this.store.deviceIdForHost(hostId) ||
      !this.status()?.devices.some((device: RemotePairedDevice): boolean =>
        device.isCurrent && device.id === target.id) || !this.store.isHostConnected(hostId) ||
      generation !== this.store.hostConnectionGeneration(hostId)) {
      this.revokeTarget = null;
      this.errorNotice = this.strings.raActionFailed;
      return;
    }
    this.revoking = true;
    this.errorNotice = '';
    try {
      const removedSelf = await this.store.removeHostPairedDevice(hostId, target.id);
      if (this.hostId !== hostId || generation !== this.store.hostConnectionGeneration(hostId)) return;
      this.revokeTarget = null;
      if (removedSelf) {
        await this.store.removeHost(hostId);
        if (this.hostId === hostId) this.onBack();
      }
    } catch (error) {
      this.revokeTarget = null;
      this.errorNotice = rpcFailureWords(error, this.strings.language, this.strings.raActionFailed);
    } finally {
      this.revoking = false;
    }
  }

  private warningTitle(warning: RelayDisableWarning): string {
    return warning.kind === 'offline_dual_relay'
      ? yuyuAppText(this.strings.language).raOfflineWarnTitle
      : yuyuAppText(this.strings.language).raNoRelayWarnTitle;
  }

  private warningBody(warning: RelayDisableWarning): string {
    if (warning.kind === 'offline_dual_relay') {
      const sep = this.strings.language === 'zh-CN' ? '、' : ', ';
      const names = warning.offlineDevices.slice(0, 3).map((d: RemotePairedDevice): string => d.name).join(sep);
      const template = warning.target === 'own'
        ? yuyuAppText(this.strings.language).raOfflineWarnOwnBody
        : yuyuAppText(this.strings.language).raOfflineWarnOfficialBody;
      return template
        .replace('{count}', String(warning.offlineDevices.length))
        .replace('{names}', names);
    }
    return yuyuAppText(this.strings.language).raNoRelayWarnBody.replace('{count}', String(warning.deviceCount));
  }

  private officialFailureLabel(fallback: string): string {
    const host = this.host();
    return host?.signal === 'unreachable' && host.connectionReason === 'account_unreachable'
      ? accountUnreachableText(this.strings.language) : fallback;
  }

  private relayStateLabel(enabled: boolean, state: string | undefined, hasError: boolean = false,
    official: boolean = false): string {
    const c = relayComboStrings(this.strings.language);
    if (!state) return '—';
    if (!enabled) return c.ownDisconnected;
    if (state === 'connected' || state === 'ready' || state === 'running') {
      return this.strings.connStatusConnected;
    }
    if (hasError || state === 'error' || state === 'unreachable' || state === 'failed' ||
      state === 'refused' || state === 'retrying') {
      return official ? this.officialFailureLabel(this.strings.connStatusUnreachable) : this.strings.connStatusUnreachable;
    }
    if (state === 'connecting' || state === 'starting' || state === 'conflict') {
      return this.strings.connReconnecting;
    }
    return c.ownDisconnected;
  }

  private officialStatusLabel(): string {
    return this.relayStateLabel(this.isOfficialEnabled(), this.status()?.officialState, false, true);
  }

  private officialStatusInk(): string {
    const st = this.status()?.officialState ?? 'off';
    if (!this.isOfficialEnabled()) return this.palette.ink3;
    if (st === 'connected' || st === 'ready' || st === 'running') return this.palette.success;
    if (st === 'error' || st === 'unreachable' || st === 'failed' || st === 'refused' || st === 'retrying') {
      return this.palette.danger;
    }
    if (st === 'conflict') return this.palette.warning;
    return this.palette.ink3;
  }

  private officialStatusTint(): string {
    const st = this.status()?.officialState ?? 'off';
    if (!this.isOfficialEnabled()) return this.palette.subtle;
    if (st === 'connected' || st === 'ready' || st === 'running') return this.palette.successTint;
    if (st === 'error' || st === 'unreachable' || st === 'failed' || st === 'refused' || st === 'retrying') {
      return this.palette.dangerTint;
    }
    if (st === 'conflict') return this.palette.warningTint;
    return this.palette.subtle;
  }

  private ownStatusLabel(): string {
    const own = this.status()?.ownRelay;
    const hasError = own?.error !== undefined && own.error.length > 0;
    return this.relayStateLabel(this.isOwnConfigured() && this.isOwnEnabled(), own?.state, hasError);
  }

  private ownStatusInk(): string {
    const own = this.status()?.ownRelay;
    if (!this.isOwnConfigured() || !this.isOwnEnabled()) return this.palette.ink3;
    if (own?.state === 'connected' || own?.state === 'ready' || own?.state === 'running') return this.palette.success;
    if (own?.state === 'error' || own?.state === 'unreachable' || own?.state === 'failed' ||
      own?.state === 'refused' || own?.state === 'retrying' ||
      (own?.error !== undefined && own.error.length > 0)) {
      return this.palette.danger;
    }
    if (own?.state === 'conflict') {
      return this.palette.warning;
    }
    return this.palette.ink3;
  }

  private ownStatusTint(): string {
    const own = this.status()?.ownRelay;
    if (!this.isOwnConfigured() || !this.isOwnEnabled()) return this.palette.subtle;
    if (own?.state === 'connected' || own?.state === 'ready' || own?.state === 'running') return this.palette.successTint;
    if (own?.state === 'error' || own?.state === 'unreachable' || own?.state === 'failed' ||
      own?.state === 'refused' || own?.state === 'retrying' ||
      (own?.error !== undefined && own.error.length > 0)) {
      return this.palette.dangerTint;
    }
    if (own?.state === 'conflict') {
      return this.palette.warningTint;
    }
    return this.palette.subtle;
  }

  private regionStatusInk(region: RemoteOfficialRegionItem): string {
    if (region.active) return this.palette.success;
    if (region.state === 'conflict') return this.palette.warning;
    if (region.state === 'retrying' || region.state === 'refused' ||
      region.state === 'error' || region.state === 'unreachable' || region.state === 'failed') {
      return this.palette.danger;
    }
    return this.palette.ink3;
  }

  private regionStatusTint(region: RemoteOfficialRegionItem): string {
    if (region.active) return this.palette.successTint;
    if (region.state === 'conflict') return this.palette.warningTint;
    if (region.state === 'retrying' || region.state === 'refused' ||
      region.state === 'error' || region.state === 'unreachable' || region.state === 'failed') {
      return this.palette.dangerTint;
    }
    return this.palette.subtle;
  }

  private regionStatusLabel(region: RemoteOfficialRegionItem): string {
    let base = this.strings.raRegionStandby;
    if (region.active) {
      base = this.strings.raRegionOnline;
    } else if (region.state === 'connecting' || region.state === 'conflict') {
      base = this.strings.connReconnecting;
    } else if (region.state === 'retrying' || region.state === 'refused' ||
      region.state === 'error' || region.state === 'unreachable' || region.state === 'failed') {
      base = this.officialFailureLabel(this.strings.connStatusUnreachable);
    }
    return region.rtt !== null ? `${base} · ${region.rtt} ms` : base;
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }

  @Builder
  private SectionTitle(label: string) {
    Text(label)
      .fontSize(scaledFont(YuyuType.section.size, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink3)
      .padding({ left: 10, right: 10, bottom: 6 })
      .width('100%');
  }

  build() {
    Stack() {
      Column({ space: 0 }) {
        PageTitleBar({
          title: this.strings.raTitle,
          backLabel: this.strings.back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.store.textSizeIndex,
          menu: {
            value: [{
              content: {
                icon: $r('sys.symbol.arrow_clockwise'),
                label: this.strings.acctRefresh,
                action: () => {
                  void this.refresh();
                },
              },
            }],
          },
          onBack: () => this.onBack(),
        });

        Scroll() {
          Column({ space: 18 }) {
            // Host header summary card
            if (this.host() !== undefined) {
              Row({ space: 12 }) {
                HostMarkTile({
                  platform: this.host()?.platform ?? '',
                  palette: this.palette,
                  tileSize: 44,
                  tileRadius: 12,
                  iconSize: 22,
                  raised: true,
                });
                Column({ space: 2 }) {
                  Text(this.displayHostName())
                    .fontSize(scaledFont(17, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                  Text(this.status()?.isDaemon === true ? this.strings.raAlwaysOn :
                    (this.isRemoteEnabled() ? this.strings.raStatusRunning : this.strings.raStatusStopped))
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.isRemoteEnabled() ? this.palette.success : this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (this.loading || this.savingToggle) {
                  TurnDots({
                    color: this.palette.ink3,
                    dotGridSize: 16,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .groupCard();
            }

            if (this.infoNotice.length > 0) {
              Row({ space: 9 }) {
                YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.ink3 });
                Text(this.infoNotice)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top)
              .padding({ left: 14, right: 14, top: 11, bottom: 11 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);
            }

            if (this.errorNotice.length > 0) {
              Row({ space: 9 }) {
                YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong });
                Text(this.errorNotice)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .lineHeight(scaledFont(18.5, this.store.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top)
              .padding({ left: 14, right: 14, top: 11, bottom: 11 })
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(14)
              .border({ width: 0.5, color: this.palette.dangerBorder });
            }

            // Host status & name section
            Column({ space: 0 }) {
              this.SectionTitle(this.strings.raStatusSection);
              Column() {
                Row({ space: 12 }) {
                  Text(this.strings.raEnabledTitle)
                    .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  if (this.status()?.isDaemon === true) {
                    Text(this.strings.raAlwaysOn)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  } else if (!this.canChange('enabled')) {
                    Text(this.onOff(this.isRemoteEnabled()))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  } else {
                    HostSwitch({
                      on: this.isRemoteEnabled(),
                      usable: !this.savingToggle,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.isRemoteEnabled(),
                      change: (on: boolean): Promise<void> => this.afterChange((): void => {
                        if (!on) {
                          this.requestGuardedAction('disable_remote');
                        } else {
                          const enabledPatch: RemoteSettingsPatch = { enabled: true };
                          void this.applyRemotePatch(enabledPatch);
                        }
                      }),
                    });
                  }
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 });

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

                Row({ space: 12 }) {
                  Text(this.strings.raHostNameLabel)
                    .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .flexShrink(0);
                  Text(this.displayHostName())
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .textAlign(TextAlign.End)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint })
                    .flexShrink(0);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                .stateStyles({
                  pressed: { .backgroundColor(this.palette.hover) },
                  normal: { .backgroundColor(Color.Transparent) },
                })
                .onClick(() => {
                  this.hostNameDraft = this.displayHostName();
                  this.hostNameError = '';
                  this.editingHostName = true;
                });
              }
              .groupCard();

              Text(remoteOnComputerNote(this.strings.language))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .lineHeight(scaledFont(17, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding({ left: 12, right: 12, top: 8 })
                .width('100%');
            }
            .width('100%');

            // Relays section: Three-tier Relay Combination & Failover (multiRelay hosts) or legacy dual-relay fallback
            Column({ space: 0 }) {
              this.SectionTitle(this.isMultiRelayHost()
                ? relayComboStrings(this.strings.language).sectionTitle
                : this.strings.raRelaysSection);
              Column({ space: 0 }) {
                if (this.isMultiRelayHost()) {
                  this.MultiRelayCombinationBlock();
                } else {
                // Official relay row
                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(this.strings.raOfficialRelayTitle)
                        .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(this.officialStatusLabel())
                        .fontSize(scaledFont(11, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.officialStatusInk())
                        .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
                        .backgroundColor(this.officialStatusTint())
                        .borderRadius(999);
                      if (this.activeRouteKind() === 'relay') {
                        Text(providersThemesStrings(this.strings.language).remoteUsedByThisDevice)
                          .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.success)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.successTint);
                      }
                    }
                    Text(this.strings.raOfficialAutoNote)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(2);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  if (this.canChange('relay')) {
                    HostSwitch({
                      on: this.isOfficialEnabled(),
                      usable: !this.savingToggle,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.isOfficialEnabled(),
                      change: (on: boolean): Promise<void> => this.afterChange((): void => {
                        this.handleRelayToggle('official', on);
                      }),
                    });
                  } else {
                    Text(this.onOff(this.settings()?.officialRelay))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 10 });

                // Read-only automatic official regions toolbar: expand toggle + Probe action (TurnDots)
                if (this.isOfficialEnabled()) {
                  Row({ space: 10 }) {
                    Row({ space: 5 }) {
                      Text(this.regionsExpanded
                        ? this.strings.raRegionsCollapse
                        : this.strings.raRegionsExpand.replace('%d', String(this.visibleRegions().length)))
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2);
                      YuyuIcon({
                        icon: this.regionsExpanded ? 'chevron-up' : 'chevron-down',
                        iconSize: 13,
                        tint: this.palette.ink3,
                      });
                    }
                    .padding({ top: 4, bottom: 4 })
                    .onClick(() => {
                      this.regionsExpanded = !this.regionsExpanded;
                    });

                    Blank();

                    Row({ space: 5 }) {
                      if (this.probing) {
                        TurnDots({
                          color: this.palette.control,
                          dotGridSize: 12,
                          reduceMotion: this.store.reduceMotion,
                        });
                      } else {
                        YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.control });
                      }
                      Text(this.probing ? this.strings.raProbing : this.strings.raProbeSpeed)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.probing ? this.palette.disabled : this.palette.control);
                    }
                    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(999)
                    .enabled(!this.probing)
                    .onClick(() => {
                      void this.handleProbeOfficial();
                    });
                  }
                  .width('100%')
                  .padding({ left: 34, right: 14, top: 2, bottom: 12 });

                  if (this.regionsExpanded) {
                    Column({ space: 0 }) {
                      if (this.visibleRegions().length === 0) {
                        Text(this.strings.raNoRegions)
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .padding({ left: 34, right: 14, top: 4, bottom: 12 })
                          .width('100%');
                      } else {
                        ForEach(this.visibleRegions(), (region: RemoteOfficialRegionItem) => {
                          Row({ space: 10 }) {
                            Text(region.label)
                              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .layoutWeight(1);
                            Text(this.regionStatusLabel(region))
                              .fontSize(scaledFont(12, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontFamily(region.rtt !== null ? MONO_FONT_FAMILY : '')
                              .fontColor(this.regionStatusInk(region))
                              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                              .backgroundColor(this.regionStatusTint(region))
                              .borderRadius(999);
                          }
                          .width('100%')
                          .padding({ left: 34, right: 14, top: 6, bottom: 6 });
                        }, (region: RemoteOfficialRegionItem) => `${region.id}/${region.label}/${region.state}/${this.regionStatusLabel(region)}`);
                      }
                    }
                    .width('100%')
                    .padding({ bottom: 6 });
                  }
                }

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

                // Own relay row
                Column({ space: 8 }) {
                  Row({ space: 12 }) {
                    Column({ space: 2 }) {
                      Row({ space: 6 }) {
                        Text(this.strings.raOwnRelayTitle)
                          .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        if (this.isOwnConfigured()) {
                          Text(this.ownStatusLabel())
                            .fontSize(scaledFont(11, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.ownStatusInk())
                            .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
                            .backgroundColor(this.ownStatusTint())
                            .borderRadius(999);
                        }
                        if (this.activeRouteKind() === 'own-relay') {
                          Text(providersThemesStrings(this.strings.language).remoteUsedByThisDevice)
                            .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.success)
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(999)
                            .backgroundColor(this.palette.successTint);
                        }
                        if (this.status()?.ownRelay.pinned === true) {
                          Text(this.strings.raOwnCertPinned)
                            .fontSize(scaledFont(11, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.success)
                            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .backgroundColor(this.palette.successTint)
                            .borderRadius(999);
                        }
                      }
                      .alignItems(VerticalAlign.Center);

                      Text(this.isOwnConfigured()
                        ? ((this.status()?.ownRelay.label ?? '') +
                          (this.status()?.ownRelay.rtt !== null && this.status()?.ownRelay.rtt !== undefined
                            ? ` · ${this.status()!.ownRelay.rtt} ms` : ''))
                        : this.strings.raOwnNotConfigured)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontFamily(this.isOwnConfigured() ? MONO_FONT_FAMILY : '')
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    if (this.isOwnConfigured() && !this.canChange('ownRelayEnabled')) {
                      Text(this.onOff(this.isOwnEnabled()))
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    } else if (this.isOwnConfigured()) {
                      HostSwitch({
                        on: this.isOwnEnabled(),
                        usable: !this.savingToggle,
                        palette: this.palette,
                        language: this.strings.language,
                        current: (): boolean => this.isOwnEnabled(),
                        change: (on: boolean): Promise<void> => this.afterChange((): void => {
                          this.handleRelayToggle('own', on);
                        }),
                      });
                    }
                  }
                  .width('100%');

                  if (this.isOwnConfigured() && (this.status()?.ownRelay.keyTail.length ?? 0) > 0) {
                    Row({ space: 8 }) {
                      Text(this.strings.raOwnKeyLabel)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                      Text(`krk_••••${this.status()!.ownRelay.keyTail}`)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2);
                      Blank();
                      if (this.isOwnEnabled()) {
                        Row({ space: 5 }) {
                          if (this.retryingOwn) {
                            TurnDots({
                              color: this.palette.control,
                              dotGridSize: 11,
                              reduceMotion: this.store.reduceMotion,
                            });
                          }
                          Text(this.strings.raRetryRelay)
                            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.retryingOwn ? this.palette.disabled : this.palette.control);
                        }
                        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                        .backgroundColor(this.palette.subtle)
                        .borderRadius(8)
                        .enabled(!this.retryingOwn)
                        .onClick(() => {
                          void this.handleRetryOwn();
                        });
                      }
                    }
                    .width('100%')
                    .padding({ left: 20 });
                  }
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 });
                }

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

                // Read-only discoverable indicator (can only be changed locally on the host computer)
                Column({ space: 4 }) {
                  Row({ space: 12 }) {
                    Text(this.strings.raDiscoverableLabel)
                      .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    Text(this.discoverableValueLabel())
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.discoverableValueColor())
                      .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                      .backgroundColor(
                        this.discoverableStatus().active && this.discoverableStatus().enabled
                          ? this.palette.successTint
                          : this.palette.subtle,
                      )
                      .borderRadius(999);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  Text(this.discoverableNote())
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .lineHeight(scaledFont(18, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 13, bottom: 13 });

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Text(yuyuAppText(this.strings.language).remoteAllowTerminal)
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontColor(this.palette.ink);
                    Text(yuyuAppText(this.strings.language).remoteAllowTerminalSub)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                  if (this.canChange('terminal')) {
                    HostSwitch({
                      on: this.remoteSettingsFull()?.terminal !== false,
                      usable: !this.savingToggle,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.remoteSettingsFull()?.terminal !== false,
                      change: (on: boolean): Promise<void> => this.afterChange((): void => {
                        void this.applyHostRemotePatch({ terminal: on });
                      }),
                    });
                  } else {
                    Text(this.onOff(this.remoteSettingsFull()?.terminal))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 });

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Text(providersThemesStrings(this.strings.language).remotePreventSleep)
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontColor(this.palette.ink);
                    Text(providersThemesStrings(this.strings.language).remotePreventSleepSub)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                  Text(preventSleepText(this.remoteSettingsFull()?.preventSleep ?? '—', this.strings.language))
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 12, bottom: 12 });
              }
              .groupCard();
            }
            .width('100%');

            // Direct connections, as the computer has them
            Column({ space: 0 }) {
              this.SectionTitle(providersThemesStrings(this.strings.language).remoteDirectSection);
              Column({ space: 10 }) {
                Row({ space: 10 }) {
                  Row({ space: 6 }) {
                    Text(providersThemesStrings(this.strings.language).remoteDirectToggle)
                      .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink);
                    if (this.activeRouteKind() === 'direct') {
                      Text(providersThemesStrings(this.strings.language).remoteUsedByThisDevice)
                        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.success)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(999)
                        .backgroundColor(this.palette.successTint);
                    }
                  }
                  .layoutWeight(1);

                  if (this.canChange('direct')) {
                    HostSwitch({
                      on: this.remoteSettingsFull()?.direct !== false,
                      usable: !this.savingToggle,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.remoteSettingsFull()?.direct !== false,
                      change: (on: boolean): Promise<void> => this.afterChange((): void => {
                        if (!on) this.requestGuardedAction('disable_direct');
                        else void this.applyHostRemotePatch({ direct: true });
                      }),
                    });
                  } else {
                    Text(this.onOff(this.remoteSettingsFull()?.direct))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%');

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                Row({ space: 10 }) {
                  Text(providersThemesStrings(this.strings.language).remoteLanWebToggle)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  if (this.canChange('direct')) {
                    HostSwitch({
                      on: this.remoteSettingsFull()?.lan === true,
                      usable: !this.savingToggle,
                      palette: this.palette,
                      language: this.strings.language,
                      current: (): boolean => this.remoteSettingsFull()?.lan === true,
                      change: (on: boolean): Promise<void> => this.afterChange((): void => {
                        void this.applyHostRemotePatch({ lan: on });
                      }),
                    });
                  } else {
                    Text(this.onOff(this.remoteSettingsFull()?.lan))
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%');

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                // Editable TCP Port (1024-65535 or 0 auto) with disconnect guard when direct
                if (this.canChange('direct')) {
                  Column({ space: 6 }) {
                    Text(providersThemesStrings(this.strings.language).remoteDirectPortLabel)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                    Row({ space: 8 }) {
                      TextInput({
                        text: this.directPortDraft,
                        placeholder: this.strings.language === 'zh-CN' ? '0（自动）' : '0 (auto)',
                      })
                        .placeholderColor(this.palette.faint)
                        .type(InputType.Number)
                        .constraintSize({ minHeight: 40 })
                        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                        .layoutWeight(1)
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .backgroundColor(this.palette.subtle)
                        .borderRadius(10)
                        .onChange((v: string) => {
                          this.directPortDraft = v;
                          this.directPortError = '';
                        });
                      Button(providersThemesStrings(this.strings.language).save)
                        .constraintSize({ minHeight: 40 })
                        .padding({ left: 14, right: 14, top: 8, bottom: 8 })
                        .responseRegion({ x: 0, y: -4, width: '100%', height: 48 })
                        .borderRadius(10)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.onFill)
                        .backgroundColor(this.palette.control)
                        .onClick(() => {
                          const raw = this.directPortDraft.trim();
                          const numVal = raw.length === 0 ? 0 : Number(raw);
                          if (!Number.isFinite(numVal) || (numVal !== 0 && (numVal < 1024 || numVal > 65535))) {
                            this.directPortError = yuyuAppText(this.strings.language).remoteDirectPortInvalid;
                            return;
                          }
                          this.directPortError = '';
                          this.requestGuardedAction('change_direct_port', Math.round(numVal));
                        });
                    }
                    .width('100%');
                    if (this.directPortError.length > 0) {
                      Text(this.directPortError)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.danger)
                        .width('100%');
                    }
                  }
                  .width('100%');
                } else {
                  Row({ space: 10 }) {
                    Text(directPortLabel(this.strings.language))
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    Text((this.remoteSettingsFull()?.directPort ?? 0) > 0 ? String(this.remoteSettingsFull()!.directPort) : '—')
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%');
                }

                if ((this.status()?.directAddresses.length ?? 0) > 0) {
                  Text(this.status()!.directAddresses.join(' · '))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .groupCard();
            }
            .width('100%');

            // Port tunnels and the file inbox, which a paired phone may change
            Column({ space: 0 }) {
              this.SectionTitle(providersThemesStrings(this.strings.language).remoteForwardsSection);
              Column({ space: 10 }) {
                Row() {
                  Text(providersThemesStrings(this.strings.language).remoteAllowForwards)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  HostSwitch({
                    on: this.isForwardsEnabled(),
                    usable: !this.savingToggle,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.isForwardsEnabled(),
                    change: (on: boolean): Promise<void> => this.afterChange((): void => {
                      void this.applyHostRemotePatch({ allowUserForwards: on });
                    }),
                  });
                }
                .width('100%');

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                Row() {
                  Text(providersThemesStrings(this.strings.language).remoteAllowLanForwards)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  HostSwitch({
                    on: this.isLanForwardsEnabled(),
                    usable: !this.savingToggle && this.isForwardsEnabled(),
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.isLanForwardsEnabled(),
                    change: (on: boolean): Promise<void> => this.afterChange((): void => {
                      void this.applyHostRemotePatch({ allowLanForwards: on });
                    }),
                  });
                }
                .width('100%');

                if (this.forwardsStatus !== null) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                  Row() {
                    Text(remoteActiveTunnelsLabel(this.strings.language))
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .layoutWeight(1);
                    Text(String(this.activeForwardsTunnels().length))
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.activeForwardsTunnels().length > 0 ? this.palette.ink : this.palette.ink3);
                  }
                  .width('100%');

                  if (this.activeForwardsTunnels().length > 0) {
                    Column({ space: 6 }) {
                      ForEach(this.activeForwardsTunnels(), (tunnel: ActiveUserForwardTunnel) => {
                        Row({ space: 8 }) {
                          Text(`${tunnel.host}:${tunnel.port}`)
                            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                          if (this.tunnelSubtitle(tunnel).length > 0) {
                            Text(this.tunnelSubtitle(tunnel))
                              .fontSize(scaledFont(12, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .textAlign(TextAlign.End)
                              .layoutWeight(1);
                          }
                        }
                        .width('100%')
                        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                        .borderRadius(8)
                        .backgroundColor(this.palette.subtle);
                      }, (tunnel: ActiveUserForwardTunnel): string =>
                        `${tunnel.id}:${tunnel.host}:${tunnel.port}:${tunnel.via ?? ''}:${tunnel.relayLabel ?? ''}`);
                    }
                    .width('100%');
                  }
                }

                Row({ space: 8 }) {
                  Button() {
                    if (this.scanningPorts) {
                      TurnDots({ phase: 'search', color: this.palette.control, dotGridSize: 13 });
                    } else {
                      Text(providersThemesStrings(this.strings.language).remoteScanPorts)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.palette.control);
                    }
                  }
                  .constraintSize({ minHeight: 36 })
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(999)
                  .backgroundColor(this.palette.primaryBg)
                  .responseRegion({ x: 0, y: -6, width: '100%', height: 48 })
                  .enabled(!this.scanningPorts && this.isForwardsEnabled())
                  .onClick(() => { void this.scanLoopbackPorts(); });

                  if (this.activeForwardsTunnels().length > 0) {
                    Button(providersThemesStrings(this.strings.language).remoteDisconnectAll)
                      .constraintSize({ minHeight: 36 })
                      .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                      .responseRegion({ x: 0, y: -6, width: '100%', height: 48 })
                      .borderRadius(999)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.danger)
                      .backgroundColor(this.palette.dangerTint)
                      .onClick(() => { void this.disconnectAllForwards(); });
                  }
                }
                .width('100%');

                if (this.scannedPorts.length > 0) {
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.scannedPorts, (p: DiscoveredLoopbackPort) => {
                      Text(this.portBadgeText(p))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2)
                        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                        .borderRadius(8)
                        .backgroundColor(this.palette.subtle)
                        .margin({ right: 6, bottom: 6 });
                    }, (p: DiscoveredLoopbackPort) => `${p.host}:${p.port}:${p.process ?? p.label ?? ''}`);
                  }
                  .width('100%');
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .groupCard();
            }
            .width('100%');

            // File Inbox section
            Column({ space: 0 }) {
              this.SectionTitle(providersThemesStrings(this.strings.language).remoteInboxSection);
              Column({ space: 10 }) {
                if (this.inboxResolvedDir().length > 0) {
                  Column({ space: 4 }) {
                    Row({ space: 6 }) {
                      Text(remoteInboxFolderLabel(this.strings.language))
                        .fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .layoutWeight(1);
                      Text(this.inboxIsCustomDir()
                        ? remoteInboxCustomBadge(this.strings.language)
                        : remoteInboxDefaultBadge(this.strings.language))
                        .fontSize(scaledFont(11, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink3)
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .borderRadius(999)
                        .backgroundColor(this.palette.subtle);
                    }
                    .width('100%');

                    Text(this.inboxResolvedDir())
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .width('100%');
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);

                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                }

                if (this.inboxFreeSpaceText().length > 0) {
                  Row() {
                    Text(remoteInboxFreeSpaceLabel(this.strings.language))
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .layoutWeight(1);
                    Text(this.inboxFreeSpaceText())
                      .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%');

                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                }

                if (this.inboxActiveTransferCount() > 0) {
                  Text(remoteInboxActiveTransfersText(this.strings.language, this.inboxActiveTransferCount()))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2)
                    .width('100%');

                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                }

                Row() {
                  Text(providersThemesStrings(this.strings.language).remoteInboxRequireConfirm)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  HostSwitch({
                    on: this.isInboxRequireConfirm(),
                    usable: !this.savingToggle,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.isInboxRequireConfirm(),
                    change: (on: boolean): Promise<void> => this.afterChange((): void => {
                      void this.applyHostRemotePatch({ inboxRequireConfirm: on });
                    }),
                  });
                }
                .width('100%');

                if (this.recentInboxItems().length > 0) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

                  Column({ space: 6 }) {
                    Text(remoteInboxRecentLabel(this.strings.language))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');

                    ForEach(this.recentInboxItems(), (item: InboxRecentItem, idx: number) => {
                      Row({ space: 8 }) {
                        Column({ space: 2 }) {
                          Text(item.filename.length > 0 ? item.filename : item.savedPath)
                            .fontSize(scaledFont(13, this.store.textSizeIndex))
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                          if (item.deviceName.length > 0) {
                            Text(item.deviceName)
                              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);

                        Text(formatBytes(item.sizeBytes))
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3);
                      }
                      .width('100%')
                      .alignItems(VerticalAlign.Center);
                    }, (item: InboxRecentItem, idx: number): string =>
                      `${item.transferId.length > 0 ? item.transferId : String(idx)}:${item.filename}:${item.receivedAt}`);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 13, bottom: 13 })
              .groupCard();
            }
            .width('100%');

            // Paired devices section
            Column({ space: 0 }) {
              this.SectionTitle(this.strings.raDevicesSection);
              Column() {
                if ((this.status()?.devices.length ?? 0) === 0) {
                  Text(this.strings.raNoDevices)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .padding({ left: 14, right: 14, top: 14, bottom: 14 })
                    .width('100%');
                } else {
                  ForEach(this.status()?.devices ?? [], (device: RemotePairedDevice, index: number) => {
                    if (index > 0) {
                      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 48 });
                    }
                    Row({ space: 12 }) {
                      Stack() {
                        YuyuIcon({
                          icon: device.kind === 'desktop' ? 'computer' : 'phone',
                          iconSize: 19,
                          tint: device.online ? this.palette.iconInk : this.palette.faint,
                        });
                      }
                      .width(24);

                      Column({ space: 4 }) {
                        Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
                          Text(device.name)
                            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .margin({ right: 6, bottom: 2 });
                          if (device.isCurrent) {
                            Text(this.strings.raDeviceThis)
                              .fontSize(scaledFont(11, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink2)
                              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                              .backgroundColor(this.palette.subtle)
                              .borderRadius(999)
                              .margin({ bottom: 2 });
                          }
                        }
                        .width('100%');

                        Row({ space: 6 }) {
                          Text(device.online ? this.strings.raDeviceOnline : this.strings.raDeviceOffline)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(device.online ? this.palette.success : this.palette.ink3)
                            .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
                            .backgroundColor(device.online ? this.palette.successTint : this.palette.subtle)
                            .borderRadius(999)
                            .maxLines(1);
                          if (friendlyDeviceOs(device.platform, device.kind).length > 0) {
                            Text(friendlyDeviceOs(device.platform, device.kind))
                              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .layoutWeight(1);
                          }
                        }
                        .width('100%')
                        .alignItems(VerticalAlign.Top);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);

                      if (device.isCurrent) {
                        Text(this.strings.raDeviceRevoke)
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.dangerStrong)
                          .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                          .backgroundColor(this.palette.dangerTint)
                          .borderRadius(8)
                          .flexShrink(0)
                          .onClick(() => {
                            this.revokeHostId = this.hostId;
                            this.revokeGeneration = this.store.hostConnectionGeneration(this.hostId);
                            this.revokeTarget = device;
                          });
                      }
                      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
                    }
                    .width('100%')
                    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                    .stateStyles({
                      pressed: { .backgroundColor(this.palette.hover) },
                      normal: { .backgroundColor(Color.Transparent) },
                    })
                    .onClick(() => {
                      this.openedDevice = device;
                      this.deviceSheetOpen = true;
                    });
                  }, (device: RemotePairedDevice) => `${device.id}/${device.name}/${device.online}/${device.isCurrent}`);
                }
              }
              .groupCard();

              Text(this.strings.hostOneWayNote.replace(/\{host\}/g, this.displayHostName()))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .lineHeight(scaledFont(17, this.store.textSizeIndex))
                .fontColor(this.palette.faint)
                .textAlign(TextAlign.Center)
                .padding({ left: 12, right: 12, top: 10 })
                .width('100%');
            }
            .width('100%');
          }
          .width('100%')
          .constraintSize({ maxWidth: 760 })
          .padding({ left: 16, right: 16, top: 14, bottom: 36 + this.bottomInset });
        }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%');

      if (this.pendingDisableWarning !== null) {
        this.RelayDisableWarningDialog(this.pendingDisableWarning);
      }

      if (this.pendingMultiWarning !== null) {
        this.MultiRelayWarningDialog(this.pendingMultiWarning);
      }

      if (this.pendingDisconnectGuard !== null && this.pendingDisconnectAction !== null) {
        this.DisconnectGuardDialog(this.pendingDisconnectGuard, this.pendingDisconnectAction);
      }

      if (this.revokeTarget !== null) {
        this.RevokeConfirmDialog(this.revokeTarget);
      }

      if (this.editingHostName) {
        this.RenameHostDialog();
      }

      Column()
        .width(0)
        .height(0)
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.deviceSheetOpen, this.PairedDeviceSheet, {
          detents: [SheetSize.MEDIUM, SheetSize.LARGE],
          dragBar: true,
          showClose: false,
          scrollSizeMode: ScrollSizeMode.CONTINUOUS,
          backgroundColor: this.palette.desk,
          onDisappear: () => {
            this.deviceSheetOpen = false;
          },
        });

      // Add / Edit Self-Hosted Relay sheet anchor
      Column()
        .width(0)
        .height(0)
        .hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.ownSheetOpen, this.OwnRelayEditorSheet, {
          detents: [SheetSize.MEDIUM, SheetSize.LARGE],
          dragBar: true,
          showClose: false,
          scrollSizeMode: ScrollSizeMode.CONTINUOUS,
          backgroundColor: this.palette.desk,
          onDisappear: () => {
            this.ownSheetOpen = false;
            this.ownKeyDraft = '';
          },
        });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private PairedDeviceSheet() {
    if (this.openedDevice !== null) {
      YuyuPairedDeviceSheet({
        store: this.store,
        hostId: this.hostId,
        deviceId: this.openedDevice.id,
        deviceName: this.openedDevice.name,
        palette: this.palette,
        strings: this.strings,
        onClose: (): void => {
          this.deviceSheetOpen = false;
        },
      });
    }
  }

  @Builder
  private MultiRelayCombinationBlock() {
    Column({ space: 0 }) {
      // Routing mode selector: Priority vs Auto
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Text(relayComboStrings(this.strings.language).modeLabel)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);

          if (this.canChange('relayMode')) {
            Row({ space: 2 }) {
              Text(relayComboStrings(this.strings.language).modePriority)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.multiRelayMode() === 'priority' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.multiRelayMode() === 'priority' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .borderRadius(8)
                .backgroundColor(this.multiRelayMode() === 'priority' ? this.palette.card : Color.Transparent)
                .onClick(() => {
                  void this.handleSetRelayMode('priority');
                });
              Text(relayComboStrings(this.strings.language).modeAuto)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.multiRelayMode() === 'auto' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.multiRelayMode() === 'auto' ? this.palette.ink : this.palette.ink3)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                .borderRadius(8)
                .backgroundColor(this.multiRelayMode() === 'auto' ? this.palette.card : Color.Transparent)
                .onClick(() => {
                  void this.handleSetRelayMode('auto');
                });
            }
            .padding(2)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10);
          } else {
            Text(this.multiRelayMode() === 'priority'
              ? relayComboStrings(this.strings.language).modePriority
              : relayComboStrings(this.strings.language).modeAuto)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.multiRelayMode() === 'priority'
          ? relayComboStrings(this.strings.language).modePriorityHint
          : relayComboStrings(this.strings.language).modeAutoHint)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .lineHeight(scaledFont(17, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');

        // Live Normal + Remote Desktop route preview strip
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            Text(relayComboStrings(this.strings.language).previewNormalLabel)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .width(68);
            Text(this.routePreview().normal.length > 0
              ? `${relayComboStrings(this.strings.language).previewDirectP2pFirst} → ${this.routePreview().normal.map((s: RoutePreviewStep): string => this.stepLabel(s)).join(' → ')}`
              : relayComboStrings(this.strings.language).previewNoRelay)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);

          Row({ space: 6 }) {
            Text(relayComboStrings(this.strings.language).previewRdLabel)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .width(68);
            Text(this.routePreview().remoteDesktop.length > 0
              ? `${relayComboStrings(this.strings.language).previewDirectP2pFirst} → ${this.routePreview().remoteDesktop.map((s: RoutePreviewStep): string => this.stepLabel(s)).join(' → ')}${this.routePreview().skippedCommunityForRd ? ` (${relayComboStrings(this.strings.language).previewRdSkipsCommunity})` : ''}`
              : `${relayComboStrings(this.strings.language).previewDirectP2pOnly}${this.routePreview().skippedCommunityForRd ? ` (${relayComboStrings(this.strings.language).previewRdSkipsCommunity})` : ''}`)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.routePreview().remoteDesktop.length > 0 ? this.palette.ink2 : this.palette.warning)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 9, bottom: 9 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(10);
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 13, bottom: 12 });

      // Sortable unified relay combination rows
      ForEach(this.relayChainEntries(), (entry: RelayChainEntry, index: number) => {
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
        this.MultiRelaySlotRow(entry, index, this.relayChainEntries().length);
      }, (entry: RelayChainEntry) => `${entry.slot}/${entry.enabled}/${entry.rank ?? 'auto'}/${entry.connected}/${entry.connecting}/${entry.connectedRegionCount}/${this.entryStateLabel(entry)}/${entry.bestRtt ?? ''}/${entry.name ?? ''}/${entry.lockedReason ?? ''}`);

      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });

      // Footer: saved/enabled own counter + Add self-hosted relay button + Probe speeds
      Row({ space: 8 }) {
        if (this.canChange('ownRelays')) {
          Row({ space: 6 }) {
            YuyuIcon({
              icon: 'plus',
              iconSize: 14,
              tint: this.multiOwnRelays().length < MAX_SAVED_OWN_RELAYS ? this.palette.control : this.palette.disabled,
            });
            Text(yuyuAppText(this.strings.language).ownAddButton)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.multiOwnRelays().length < MAX_SAVED_OWN_RELAYS ? this.palette.control : this.palette.disabled);
          }
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(999)
          .enabled(this.multiOwnRelays().length < MAX_SAVED_OWN_RELAYS && !this.savingToggle)
          .onClick(() => {
            this.openAddOwnSheet();
          });
        }

        Blank();

        Row({ space: 5 }) {
          if (this.probing) {
            TurnDots({
              color: this.palette.control,
              dotGridSize: 12,
              reduceMotion: this.store.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.control });
          }
          Text(this.probing ? this.strings.raProbing : this.strings.raProbeSpeed)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.probing ? this.palette.disabled : this.palette.control);
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(999)
        .enabled(!this.probing)
        .onClick(() => {
          void this.handleProbeOfficial();
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 11, bottom: 6 })
      .alignItems(VerticalAlign.Center);

      if (this.canChange('ownRelays')) {
        Text(relayComboStrings(this.strings.language).ownLimitCounter
          .replace('%d', String(this.multiOwnRelays().length))
          .replace('%d', String(this.enabledOwnCount())))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.faint)
          .padding({ left: 14, right: 14, bottom: 11 })
          .width('100%');
      }
    }
    .width('100%');
  }

  @Builder
  private MultiRelaySlotRow(entry: RelayChainEntry, index: number, total: number) {
    Column({ space: 6 }) {
      Row({ space: 10 }) {
        // Priority rank badge (enabled slots show rank; disabled/unranked slots show no dot)
        if (entry.rank !== null) {
          Column({ space: 4 }) {
            Text(`#${entry.rank}`)
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(entry.rank === 1 ? this.palette.control : this.palette.ink2)
              .maxLines(1)
              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
              .backgroundColor(entry.rank === 1 ? this.palette.controlTint : this.palette.subtle)
              .borderRadius(6);
          }
          .alignItems(HorizontalAlign.Center)
          .constraintSize({ minWidth: 26 })
          .flexShrink(0);
        }

        // Title, tier badge, and subtitle
        Column({ space: 3 }) {
          Row({ space: 6 }) {
            Text(this.entryDisplayTitle(entry))
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(entry.lockedReason !== null ? this.palette.ink3 : this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);

            if (PRO_RELAY && entry.kind === 'official') {
              Text(yuyuAppText(this.strings.language).officialBadgePro)
                .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(entry.lockedReason !== null ? this.palette.ink3 : this.palette.ink2)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            } else if (entry.kind === 'community') {
              Text(relayComboStrings(this.strings.language).communityBadgeFree)
                .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            } else if (entry.kind === 'own') {
              Text(relayComboStrings(this.strings.language).ownBadge)
                .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
              if (entry.ownConfig?.pin !== null && entry.ownConfig?.pin !== undefined) {
                Text(this.strings.raOwnCertPinned)
                  .fontSize(scaledFont(10, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.success)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .backgroundColor(this.palette.successTint)
                  .borderRadius(999);
              }
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Text(this.entrySubtitle(entry))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .lineHeight(scaledFont(16.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          if (entry.kind === 'community' && entry.enabled) {
            Text(relayComboStrings(this.strings.language).communityNoRdNote)
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(2);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        .onClick(() => {
          if (entry.kind === 'own' && entry.ownConfig !== undefined && this.canChangeSlot(entry)) {
            this.openEditOwnSheet(entry.ownConfig);
          } else if (entry.regions.length > 0 && entry.enabled) {
            this.expandedPoolSlot = this.expandedPoolSlot === entry.slot ? '' : entry.slot;
          }
        });

        // Reorder arrows (up/down)
        if (this.canChange('relayOrder')) {
          Column({ space: 2 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({
                icon: 'chevron-up',
                iconSize: 13,
                tint: index > 0 ? this.palette.ink2 : this.palette.disabled,
              }).accessibilityLevel('no-hide-descendants');
            }
            .width(32)
            .height(26)
            .borderRadius(6)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -8, y: -22, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(yuyuAppText(this.strings.language).ownMoveUp)
            .enabled(index > 0 && !this.savingToggle)
            .onClick(() => {
              void this.handleReorderSlot(entry.slot, -1);
            });

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({
                icon: 'chevron-down',
                iconSize: 13,
                tint: index < total - 1 ? this.palette.ink2 : this.palette.disabled,
              }).accessibilityLevel('no-hide-descendants');
            }
            .width(32)
            .height(26)
            .borderRadius(6)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -8, y: 0, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(yuyuAppText(this.strings.language).ownMoveDown)
            .enabled(index < total - 1 && !this.savingToggle)
            .onClick(() => {
              void this.handleReorderSlot(entry.slot, 1);
            });
          }
        }

        // Enable / Disable switch or lock icon
        if (entry.lockedReason !== null) {
          YuyuIcon({ icon: 'lock', iconSize: 16, tint: this.palette.faint });
        } else if (!this.canChangeSlot(entry)) {
          Text(this.onOff(entry.settingEnabled))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        } else {
          HostSwitch({
            on: entry.settingEnabled,
            usable: !this.savingToggle,
            palette: this.palette,
            language: this.strings.language,
            current: (): boolean => this.relayChainEntries().find(
              (now: RelayChainEntry): boolean => now.slot === entry.slot)?.settingEnabled ?? entry.settingEnabled,
            change: (on: boolean): Promise<void> => this.afterChange((): void => {
              this.handleMultiSlotToggle(entry, on);
            }),
          });
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      // Expandable read-only region list for Official / Community pools
      if (this.expandedPoolSlot === entry.slot && entry.regions.length > 0) {
        Column({ space: 0 }) {
          ForEach(entry.regions, (region: RemoteOfficialRegionItem) => {
            Row({ space: 8 }) {
              Text(region.label)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(this.regionStatusLabel(region))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontFamily(region.rtt !== null ? MONO_FONT_FAMILY : '')
                .fontColor(this.regionStatusInk(region))
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.regionStatusTint(region))
                .borderRadius(999);
            }
            .width('100%')
            .padding({ left: 36, right: 4, top: 4, bottom: 4 });
          }, (region: RemoteOfficialRegionItem) => `${entry.slot}/${region.id}/${region.state}/${this.regionStatusLabel(region)}`);
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 11, bottom: 11 });
  }

  @Builder
  private MultiRelayWarningDialog(warning: MultiRelayDisableWarning) {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.pendingMultiWarning = null;
        } });

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 20, tint: this.palette.warning });
          Text(warning.action === 'remove'
            ? yuyuAppText(this.strings.language).warnRemoveTitle
            : yuyuAppText(this.strings.language).warnDisableTitle)
            .fontSize(scaledFont(17.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.multiWarningBody(warning))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        Row({ space: 6 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              this.pendingMultiWarning = null;
            });
          Text(warning.action === 'remove'
            ? yuyuAppText(this.strings.language).warnContinueRemove
            : yuyuAppText(this.strings.language).warnContinueDisable)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 14, right: 10, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              this.confirmMultiWarningAction();
            });
        }
        .width('100%');
      }
      .width('88%')
      .constraintSize({ maxWidth: 360 })
      .padding({ left: 20, right: 20, top: 20, bottom: 14 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {});
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private OwnRelayEditorSheet() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.editingOwnId.length > 0
          ? yuyuAppText(this.strings.language).ownEditTitle
          : yuyuAppText(this.strings.language).ownAddTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);

        PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.subtle)
          .borderRadius(8)
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
            if (result === PasteButtonOnClickResult.SUCCESS) {
              void this.pasteOwnRelayLink();
            }
          });

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.nsClose)
        .onClick(() => {
          this.ownSheetOpen = false;
        });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: 20, right: 16, top: 14, bottom: 12 });

      Scroll() {
        Column({ space: 12 }) {
          Column({ space: 5 }) {
            Text(yuyuAppText(this.strings.language).ownNameLabel)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            TextInput({
              text: this.ownNameDraft,
              placeholder: yuyuAppText(this.strings.language).ownNamePlaceholder,
            })
              .height(42)
              .maxLength(64)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .padding({ left: 12, right: 12 })
              .enabled(!this.ownSheetBusy)
              .onChange((val: string) => {
                this.ownNameDraft = val;
              });
          }
          .width('100%');

          Column({ space: 5 }) {
            Text(yuyuAppText(this.strings.language).ownUrlLabel)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            TextInput({
              text: this.ownUrlDraft,
              placeholder: yuyuAppText(this.strings.language).ownUrlPlaceholder,
            })
              .height(42)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .padding({ left: 12, right: 12 })
              .enabled(!this.ownSheetBusy)
              .onChange((val: string) => {
                this.applyOwnUrlOrLinkInput(val);
              });
          }
          .width('100%');

          Column({ space: 5 }) {
            Text(yuyuAppText(this.strings.language).ownKeyLabel)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            TextInput({
              text: this.ownKeyDraft,
              placeholder: this.editingOwnId.length > 0
                ? yuyuAppText(this.strings.language).ownKeyKeepPlaceholder
                : yuyuAppText(this.strings.language).ownKeyPlaceholder,
            })
              .height(42)
              .type(InputType.Password)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .padding({ left: 12, right: 12 })
              .enabled(!this.ownSheetBusy)
              .onChange((val: string) => {
                this.ownKeyDraft = val;
                this.ownSheetError = '';
              });
          }
          .width('100%');

          Column({ space: 5 }) {
            Text(yuyuAppText(this.strings.language).ownPinLabel)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
            TextInput({
              text: this.ownPinDraft,
              placeholder: yuyuAppText(this.strings.language).ownPinPlaceholder,
            })
              .height(42)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .padding({ left: 12, right: 12 })
              .enabled(!this.ownSheetBusy)
              .onChange((val: string) => {
                this.ownPinDraft = val;
                this.ownSheetError = '';
              });
          }
          .width('100%');

          if (this.ownSheetError.length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
              Text(this.ownSheetError)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(17.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(12)
            .border({ width: 0.5, color: this.palette.dangerBorder });
          }

          Button() {
            Row({ space: 8 }) {
              if (this.ownSheetBusy) {
                TurnDots({
                  color: this.palette.primaryInk,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              Text(this.ownSheetBusy
                ? yuyuAppText(this.strings.language).ownChecking
                : (this.editingOwnId.length > 0
                  ? yuyuAppText(this.strings.language).ownSaveChanges
                  : yuyuAppText(this.strings.language).ownSaveAndConnect))
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk);
            }
          }
          .width('100%')
          .height(44)
          .borderRadius(12)
          .backgroundColor(this.ownUrlDraft.trim().length > 0 ? this.palette.primaryBg : this.palette.disabled)
          .enabled(this.ownUrlDraft.trim().length > 0 && !this.ownSheetBusy)
          .onClick(() => {
            void this.submitOwnRelaySheet();
          });

          if (this.editingOwnId.length > 0) {
            Button(yuyuAppText(this.strings.language).ownRemoveButton)
              .width('100%')
              .height(42)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .borderRadius(12)
              .enabled(!this.ownSheetBusy)
              .onClick(() => {
                this.requestRemoveOwnRelay(this.editingOwnId);
              });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 32 });
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private DisconnectGuardDialog(guard: RemoteDisconnectGuard, action: RemoteDisconnectAction) {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.pendingDisconnectGuard = null;
          this.pendingDisconnectAction = null;
          this.pendingPortValue = null;
        } });

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 20, tint: guard.severe ? this.palette.dangerStrong : this.palette.warning });
          Text(yuyuAppText(this.strings.language).remoteGuardTitle)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.guardReasonBody(guard))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        Row({ space: 6 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              this.pendingDisconnectGuard = null;
              this.pendingDisconnectAction = null;
              this.pendingPortValue = null;
            });
          Text(yuyuAppText(this.strings.language).remoteGuardConfirmBtn)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 14, right: 10, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              const chosen = action;
              const portVal = this.pendingPortValue;
              this.pendingDisconnectGuard = null;
              this.pendingDisconnectAction = null;
              this.pendingPortValue = null;
              void this.executeGuardedAction(chosen, portVal);
            });
        }
        .width('100%');
      }
      .width('88%')
      .constraintSize({ maxWidth: 360 })
      .padding({ left: 20, right: 20, top: 20, bottom: 14 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {});
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RelayDisableWarningDialog(warning: RelayDisableWarning) {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.pendingDisableWarning = null;
        } });

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 20, tint: this.palette.warning });
          Text(this.warningTitle(warning))
            .fontSize(scaledFont(17.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.warningBody(warning))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        Row({ space: 6 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              this.pendingDisableWarning = null;
            });
          Text(yuyuAppText(this.strings.language).raWarnContinue)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 14, right: 10, top: 9, bottom: 9 })
            .borderRadius(10)
            .onClick(() => {
              this.confirmRelayDisable();
            });
        }
        .width('100%');
      }
      .width('88%')
      .constraintSize({ maxWidth: 360 })
      .padding({ left: 20, right: 20, top: 20, bottom: 14 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {});
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RevokeConfirmDialog(device: RemotePairedDevice) {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          if (!this.revoking) this.revokeTarget = null;
        } });

      Column({ space: 10 }) {
        Text(this.strings.raRevokeConfirmTitle.replace('%s', device.name))
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .width('100%');
        Text(device.isCurrent ? this.strings.raRevokeSelfBody : this.strings.raRevokeConfirmBody)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        Row({ space: 6 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
            .enabled(!this.revoking)
            .onClick(() => {
              this.revokeTarget = null;
            });
          Row({ space: 6 }) {
            if (this.revoking) {
              TurnDots({
                color: this.palette.dangerStrong,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.strings.raDeviceRevoke)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong);
          }
          .padding({ left: 14, right: 10, top: 9, bottom: 9 })
          .enabled(!this.revoking)
          .onClick(() => {
            void this.confirmRevokeDevice();
          });
        }
        .width('100%');
      }
      .width('86%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 20, right: 20, top: 20, bottom: 14 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {});
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RenameHostDialog() {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          if (!this.savingHostName) this.editingHostName = false;
        } });

      Column({ space: 12 }) {
        Text(this.strings.raHostNameEditTitle)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .width('100%');
        TextInput({ text: this.hostNameDraft })
          .height(44)
          .maxLength(64)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .padding({ left: 12, right: 12 })
          .enabled(!this.savingHostName)
          .onChange((val: string) => {
            this.hostNameDraft = val;
          });
        if (this.hostNameError.length > 0) {
          Text(this.hostNameError)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }
        Row({ space: 6 }) {
          Blank();
          Text(this.strings.actionCancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
            .enabled(!this.savingHostName)
            .onClick(() => {
              this.editingHostName = false;
            });
          Row({ space: 6 }) {
            if (this.savingHostName) {
              TurnDots({
                color: this.palette.control,
                dotGridSize: 12,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.strings.actionSave)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.hostNameDraft.trim().length > 0 ? this.palette.control : this.palette.disabled);
          }
          .padding({ left: 14, right: 10, top: 9, bottom: 9 })
          .enabled(!this.savingHostName && this.hostNameDraft.trim().length > 0)
          .onClick(() => {
            void this.saveHostName();
          });
        }
        .width('100%');
      }
      .width('86%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 20, right: 20, top: 20, bottom: 14 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {});
    }
    .width('100%')
    .height('100%');
  }
}
