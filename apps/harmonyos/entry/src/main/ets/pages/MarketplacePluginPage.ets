// Installed Plugin management page:
// Hero + Turned on switch, Held update approval banner, D4 Commands & Roles section,
// What it adds, Plugin settings (boolean / select / secret / text), Permissions, Details, and Uninstall.

import { PluginRiskLabel } from '../components/PluginRiskLabel';
import {
  PLUGIN_NOTICE_KINDS,
  formatMemoryLayerList,
  groupPluginAllowances,
  listPluginPermissions,
  pluginUpdateNeedsComputer,
  pickMemoryBackendText,
  pickPluginText,
  pluginSettingDescription,
  pluginSettingOptionTitle,
  pluginSettingTitle,
} from '@yuyu/kit';
import type {
  InstalledYuyuPlugin,
  MemoryLayer,
  PluginChannelDecl,
  PluginAllowanceRow,
  PluginItem,
  PluginMemoryBackendDecl,
  PluginPermission,
  PluginServer,
  PluginSetting,
  PluginSettingOption,
} from '@yuyu/kit';
import { HostCallError } from '../state/HostSessions';
import { parseInstalledPlugin } from '../state/HostAdminProtocol';
import { marketNotices, noticeKindTitle } from '../yuyu/YuyuMarketText';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarketItemTile, MarketStatusPill, MarketWarnTag } from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import {
  yuyuPluginAllowsFrom,
  yuyuPluginAllowsHeading,
  yuyuPluginAllowsUnknown,
  yuyuPluginHighRisk,
  yuyuPluginUpdateOnComputer,
  yuyuPluginNativeHeading,
  yuyuPluginNativeNote,
} from '../yuyu/YuyuMarketText';
import { HostSwitch } from '../components/HostSwitch';
import { toastFailure } from '../components/ToastOverlay';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { BackArrow } from '../components/BackStep';

function setDraftMap(src: Record<string, string>, key: string, val: string): Record<string, string> {
  const next: Record<string, string> = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    next[keys[i]] = src[keys[i]];
  }
  next[key] = val;
  return next;
}

interface NoticeWrite {
  confirmed: string[];
  desired: string[];
}

interface ChannelKindsParams {
  pluginId: string;
  channel: string;
  kinds: string[];
}

@Component
export struct MarketplacePluginPage {
  @State private noticeRevision: number = 0;
  private noticeWrites: Map<string, NoticeWrite> = new Map();
  private unconfirmedNotices: Set<string> = new Set();
  private unsupportedNotices: Set<string> = new Set();
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  private checkGeneration: number = 0;
  @Prop @Watch('invalidateCheck') hostId: string = '';
  @Prop hostName: string = '';
  @Prop @Watch('invalidateCheck') pluginId: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onChanged: () => void = () => {};
  onOpenHostMemory: (hostId: string) => void = () => {};

  @State private loading: boolean = true;
  @State private busyAction: boolean = false;
  @State private confirmUninstall: boolean = false;
  @State private secretDrafts: Record<string, string> = {};
  @State private textDrafts: Record<string, string> = {};

  aboutToAppear(): void {
    void this.loadPlugin();
  }

  aboutToDisappear(): void {
    this.invalidateCheck();
  }

  private invalidateCheck(): void {
    this.checkGeneration++;
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private async loadPlugin(): Promise<void> {
    this.loading = true;
    try {
      await this.store.refreshHostPlugins(this.hostId);
    } catch {
      // Ignore refresh error on older hosts.
    } finally {
      this.loading = false;
    }
  }

  private currentPlugin(): InstalledYuyuPlugin | null {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const list = this.store.hostPluginsByHost[this.hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === this.pluginId) return list[i];
    }
    return null;
  }

  private noticeKey(id: string): string {
    return JSON.stringify([this.hostId, this.pluginId, id]);
  }

  private noticeChannels(): PluginChannelDecl[] {
    const revision = this.noticeRevision;
    void revision;
    if (this.unsupportedNotices.has(this.hostId)) return [];
    return this.currentPlugin()?.contents.channels ?? [];
  }

  private channelKinds(id: string): string[] {
    const revision = this.noticeRevision;
    void revision;
    return this.noticeWrites.get(this.noticeKey(id))?.desired ?? this.currentPlugin()?.channelKinds[id] ?? [];
  }

  private async setChannelKind(channel: string, kind: string, on: boolean): Promise<void> {
    if (!this.noticeChannels().some((c: PluginChannelDecl): boolean => c.id === channel)) return;
    const key = this.noticeKey(channel);
    const host = this.hostId;
    const pluginId = this.pluginId;
    const previous = this.noticeWrites.get(key);
    const stored = this.channelKinds(channel);
    const desired = PLUGIN_NOTICE_KINDS.filter((k: string): boolean => k === kind ? on : stored.includes(k));
    if (desired.join() === stored.join()) return;
    if (previous !== undefined) {
      previous.desired = desired;
      this.noticeRevision++;
      return;
    }
    if (this.unconfirmedNotices.has(key)) {
      // Never send a full selection based on an uncertain previous write.
      await this.readNoticeChoice(host, pluginId, channel, key);
      this.noticeRevision++;
      return;
    }
    const write: NoticeWrite = { confirmed: stored, desired };
    this.noticeWrites.set(key, write);
    this.noticeRevision++;
    while (true) {
      const kinds = write.desired;
      try {
        const before = this.currentPlugin();
        const params: ChannelKindsParams = { pluginId, channel, kinds };
        const updated = parseInstalledPlugin(await this.store.requestHost(host, 'plugins.setChannelKinds', params));
        if (!updated || updated.id !== pluginId || !Array.isArray(updated.channelKinds[channel])) {
          throw new Error('Invalid channel selection');
        }
        // A full plugin from another channel's earlier request may arrive last.
        write.confirmed = updated.channelKinds[channel];
        if (key !== this.noticeKey(channel)) break;
        if (before === null || before !== this.currentPlugin()) {
          const actual = await this.readNoticeChoice(host, pluginId, channel, key);
          if (actual === null || key !== this.noticeKey(channel) || kinds === write.desired) break;
          // Replay only edits made since the request, keeping other changes from the refreshed list.
          const pending = write.desired;
          write.confirmed = actual;
          write.desired = PLUGIN_NOTICE_KINDS.filter((k: string): boolean =>
            kinds.includes(k) === pending.includes(k) ? actual.includes(k) : pending.includes(k));
        } else {
          before.channelKinds[channel] = write.confirmed;
        }
      } catch (err) {
        if (err instanceof HostCallError && err.code === 'unknown_method') {
          this.unsupportedNotices.add(host);
          break;
        }
        if (key !== this.noticeKey(channel)) break;
        const actual = await this.readNoticeChoice(host, pluginId, channel, key);
        if (actual !== null && key === this.noticeKey(channel) && actual.join() !== write.desired.join()) {
          this.store.showToast(marketNotices(this.strings.language).failed, '', undefined, 'alert');
        }
        break;
      }
      if (kinds === write.desired || write.desired.join() === write.confirmed.join()) break;
    }
    this.noticeWrites.delete(key);
    this.noticeRevision++;
  }

  private async readNoticeChoice(host: string, pluginId: string, channel: string, key: string): Promise<string[] | null> {
    try {
      const list = await this.store.refreshHostPlugins(host, true);
      const plugin = list.find((p: InstalledYuyuPlugin): boolean => p.id === pluginId);
      const actual = plugin?.channelKinds[channel];
      if (actual !== undefined) {
        this.unconfirmedNotices.delete(key);
        return actual;
      }
    } catch {
      // No reply and no fresh list. Keep the channel out of further writes until a read succeeds.
    }
    this.unconfirmedNotices.add(key);
    if (key === this.noticeKey(channel)) {
      this.store.showToast(marketNotices(this.strings.language).unconfirmed, '', undefined, 'alert');
    }
    return null;
  }

  private pluginTitle(p: InstalledYuyuPlugin): string {
    return pickPluginText(p.contents.titles, p.contents.title || p.contents.name, this.strings.language);
  }

  private pluginDesc(p: InstalledYuyuPlugin): string {
    return pickPluginText(p.contents.descriptions, p.contents.description, this.strings.language);
  }

  private formatLayers(layers: ReadonlyArray<MemoryLayer>): string {
    const ms = this.ms();
    return formatMemoryLayerList(
      layers,
      ms.memoryLayerGlobal,
      ms.memoryLayerProject,
      ms.memoryLayerBot,
      this.strings.language,
    );
  }

  private memoryBackendSummary(mb: PluginMemoryBackendDecl): string {
    const title = pickMemoryBackendText(mb.title, mb.id, this.strings.language);
    return this.ms().pluginWhereMemoryProviderNote
      .replace('{title}', title)
      .replace('{layers}', this.formatLayers(mb.layers));
  }

  private uninstallMemoryGuardText(): string {
    const p = this.currentPlugin();
    if (p === null || p.activeMemoryLayers === undefined || p.activeMemoryLayers.length === 0) {
      return '';
    }
    return this.ms().pluginUninstallMemoryGuard.replace('{layers}', this.formatLayers(p.activeMemoryLayers));
  }

  private statusLabel(p: InstalledYuyuPlugin): string {
    const ms = this.ms();
    if (!p.enabled) return ms.installedStatusOff;
    if (p.scriptState === 'disabled' || (p.updateError !== undefined && p.updateError.length > 0)) {
      return ms.installedStatusError;
    }
    if (p.held !== undefined || p.availableUpdate !== undefined) return ms.installedStatusUpdateAvailable;
    if (p.scriptState === 'active') return ms.installedStatusRunning;
    return ms.installedStatusReady;
  }

  private statusFg(p: InstalledYuyuPlugin): string {
    if (!p.enabled) return this.palette.ink3;
    if (p.scriptState === 'disabled' || (p.updateError !== undefined && p.updateError.length > 0)) {
      return this.palette.danger;
    }
    if (p.held !== undefined || p.availableUpdate !== undefined) return this.palette.control;
    return this.palette.success;
  }

  private statusBg(p: InstalledYuyuPlugin): string {
    if (!p.enabled) return this.palette.subtle;
    if (p.scriptState === 'disabled' || (p.updateError !== undefined && p.updateError.length > 0)) {
      return this.palette.dangerTint;
    }
    if (p.held !== undefined || p.availableUpdate !== undefined) return this.palette.controlTint;
    return this.palette.successTint;
  }

  private permRiskColor(perm: PluginPermission): string {
    if (perm.risk === 'high') return this.palette.dangerStrong;
    if (perm.risk === 'caution') return this.palette.warning;
    return this.palette.ink2;
  }

  private async runToggle(p: InstalledYuyuPlugin, isOn: boolean): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.setHostPluginEnabled(this.hostId, p.id, isOn);
      this.onChanged();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runApproveUpdate(p: InstalledYuyuPlugin): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.applyHostPluginUpdate(this.hostId, p);
      this.onChanged();
      this.store.showToast(this.ms().installedUpdatedToast);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runDeclineUpdate(p: InstalledYuyuPlugin): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.declineHostPluginUpdate(this.hostId, p.id);
      this.onChanged();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runReload(p: InstalledYuyuPlugin): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.reloadHostPlugin(this.hostId, p.id);
      this.onChanged();
      this.store.showToast(hostAdminStrings(this.strings.language).done);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runCheckUpdates(): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    const host = this.hostId;
    const id = this.pluginId;
    const generation = ++this.checkGeneration;
    const current = (): boolean => generation === this.checkGeneration && host === this.hostId && id === this.pluginId;
    const before = this.currentPlugin();
    try {
      const plugins = await this.store.checkHostPluginUpdates(host);
      if (!current()) return;
      this.onChanged();
      const after = plugins.find((p: InstalledYuyuPlugin): boolean => p.id === id);
      const ms = this.ms();
      if (!after || after.updateError) {
        this.store.showToast(after?.updateError || ms.installedUpdateCheckFailedToast, '', undefined, 'alert');
      } else if (after.held) {
        const text = pluginUpdateNeedsComputer(after) ? yuyuPluginUpdateOnComputer(this.strings.language) : ms.pluginHeldUpdateTitle;
        this.store.showToast(text, '', undefined, 'alert');
      } else if (after.availableUpdate) {
        const version = after.availableUpdate.version;
        this.store.showToast(version ? ms.installedUpdateFoundToast.replace('{version}', version) :
          ms.installedStatusUpdateAvailable, '', undefined, 'sparkles');
      } else if ((before?.revision && after.revision && before.revision !== after.revision) ||
        (before?.contents.version && after.contents.version && before.contents.version !== after.contents.version)) {
        this.store.showToast(ms.installedUpdatedToast, '', undefined, 'check');
      } else {
        this.store.showToast(ms.installedUpToDateToast, '', undefined, 'check');
      }
    } catch {
      if (current()) this.store.showToast(this.ms().installedUpdateCheckFailedToast, '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runRollBack(p: InstalledYuyuPlugin): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.rollBackHostPlugin(this.hostId, p.id);
      this.onChanged();
      this.store.showToast(hostAdminStrings(this.strings.language).done);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  private async runUninstall(p: InstalledYuyuPlugin): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      await this.store.uninstallHostPlugin(this.hostId, p.id);
      this.confirmUninstall = false;
      this.onChanged();
      this.onBack();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.busyAction = false;
    }
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      MenuItem({ content: this.ms().pluginCheckUpdates })
        .onClick((): void => {
          void this.runCheckUpdates();
        });
      if (this.currentPlugin() !== null) {
        MenuItem({ content: this.ms().pluginReload })
          .onClick((): void => {
            const p = this.currentPlugin();
            if (p !== null) void this.runReload(p);
          });
      }
      if (this.currentPlugin() !== null && (this.currentPlugin()?.previousVersion ?? '').length > 0) {
        MenuItem({ content: this.ms().pluginRollBack })
          .onClick((): void => {
            const p = this.currentPlugin();
            if (p !== null) void this.runRollBack(p);
          });
      }
    }
  }

  private async writeSecret(pluginId: string, key: string, value: string | null): Promise<void> {
    if (value === '') return;
    try {
      await this.store.setHostPluginSecret(this.hostId, pluginId, key, value);
      if (value !== null && this.secretDrafts[key]?.trim() === value) {
        this.secretDrafts = setDraftMap(this.secretDrafts, key, '');
      }
      this.store.showToast(hostAdminStrings(this.strings.language).done);
    } catch (err) {
      const reason = rpcFailureWords(err, this.strings.language);
      this.store.showToast(value === null ? reason : reason.split(value).join('••••'), '', undefined, 'alert');
    }
  }

  @Builder
  private SettingControl(p: InstalledYuyuPlugin, setting: PluginSetting) {
    Column({ space: 6 }) {
      if (setting.type === 'boolean') {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(pluginSettingTitle(setting, this.strings.language))
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (pluginSettingDescription(setting, this.strings.language) !== null) {
              Text(pluginSettingDescription(setting, this.strings.language)!)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          HostSwitch({
            on: p.values[setting.key]?.boolValue ?? setting.defaultBool ?? false,
            palette: this.palette,
            language: this.strings.language,
            current: (): boolean =>
              this.currentPlugin()?.values[setting.key]?.boolValue ?? setting.defaultBool ?? false,
            change: async (isOn: boolean): Promise<void> => {
              await this.store.setHostPluginSetting(this.hostId, p.id, setting.key, isOn);
            },
          });
        }
        .width('100%');
      } else if (setting.type === 'select' && setting.options !== undefined) {
        Text(pluginSettingTitle(setting, this.strings.language))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (pluginSettingDescription(setting, this.strings.language) !== null) {
          Text(pluginSettingDescription(setting, this.strings.language)!)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        Scroll() {
          Row({ space: 8 }) {
            ForEach(setting.options, (opt: PluginSettingOption) => {
              Button(pluginSettingOptionTitle(opt, this.strings.language))
                .type(ButtonType.Capsule)
                .height(30)
                .padding({ left: 12, right: 12 })
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor((p.values[setting.key]?.textValue ?? setting.defaultText) === opt.value
                  ? this.palette.onFill : this.palette.ink2)
                .backgroundColor((p.values[setting.key]?.textValue ?? setting.defaultText) === opt.value
                  ? this.palette.control : this.palette.subtle)
                .onClick((): void => toastFailure(
                  this.store.setHostPluginSetting(this.hostId, p.id, setting.key, opt.value),
                  this.strings.language));
            }, (opt: PluginSettingOption): string => opt.value);
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      } else if (setting.type === 'secret') {
        Row({ space: 8 }) {
          Text(pluginSettingTitle(setting, this.strings.language))
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (p.secretsSet.includes(setting.key)) {
            Text(hostAdminStrings(this.strings.language).pluginsSecretSet)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontColor(this.palette.success);
            Button(hostAdminStrings(this.strings.language).agentClearApiKey)
              .height(34)
              .padding({ left: 12, right: 12 })
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .backgroundColor(this.palette.dangerTint)
              .onClick((): void => { void this.writeSecret(p.id, setting.key, null); });
          }
        }
        .width('100%');
        if (pluginSettingDescription(setting, this.strings.language) !== null) {
          Text(pluginSettingDescription(setting, this.strings.language)!)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        Row({ space: 8 }) {
          TextInput({
            text: this.secretDrafts[setting.key] ?? '',
            placeholder: hostAdminStrings(this.strings.language).pluginsSecretPlaceholder,
          })
            .placeholderColor(this.palette.faint)
            .type(InputType.Password)
            .height(38)
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .padding({ left: 12, right: 12 })
            .onChange((v: string): void => {
              this.secretDrafts = setDraftMap(this.secretDrafts, setting.key, v);
            });
          Button(this.ms().actionSave)
            .type(ButtonType.Capsule)
            .height(34)
            .padding({ left: 14, right: 14 })
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              void this.writeSecret(p.id, setting.key, (this.secretDrafts[setting.key] ?? '').trim());
            });
        }
        .width('100%');
      } else {
        Text(pluginSettingTitle(setting, this.strings.language))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (pluginSettingDescription(setting, this.strings.language) !== null) {
          Text(pluginSettingDescription(setting, this.strings.language)!)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        Row({ space: 8 }) {
          TextInput({
            text: this.textDrafts[setting.key] ?? p.values[setting.key]?.textValue ?? setting.defaultText ?? '',
            placeholder: setting.defaultText ?? '',
          })
            .placeholderColor(this.palette.faint)
            .height(38)
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .padding({ left: 12, right: 12 })
            .onChange((v: string): void => {
              this.textDrafts = setDraftMap(this.textDrafts, setting.key, v);
            });
          Button(this.ms().actionSave)
            .type(ButtonType.Capsule)
            .height(34)
            .padding({ left: 14, right: 14 })
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              const v = (this.textDrafts[setting.key] ?? p.values[setting.key]?.textValue ?? '').trim();
              toastFailure(this.store.setHostPluginSetting(this.hostId, p.id, setting.key, v).then((): void => {
                this.store.showToast(hostAdminStrings(this.strings.language).done);
              }), this.strings.language);
            });
        }
        .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private UninstallConfirmSheet() {
    Column({ space: 14 }) {
      Text(this.ms().installedUninstallConfirmTitle.replace('{name}',
        this.currentPlugin() !== null ? this.pluginTitle(this.currentPlugin() as InstalledYuyuPlugin) : ''))
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);
      Text(this.ms().installedUninstallConfirmBody
        .replace('{name}', this.currentPlugin() !== null ? this.pluginTitle(this.currentPlugin() as InstalledYuyuPlugin) : '')
        .replace('{host}', this.hostName))
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .lineHeight(20);
      if (this.uninstallMemoryGuardText().length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
          Text(this.uninstallMemoryGuardText())
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .lineHeight(19)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.palette.warningTint)
        .border({ width: 0.5, color: this.palette.line });
      }
      Column({ space: 10 }) {
        Button(this.ms().installedUninstall)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.danger)
          .enabled(!this.busyAction)
          .onClick((): void => {
            const p = this.currentPlugin();
            if (p !== null) void this.runUninstall(p);
          });
        Button(this.ms().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            this.confirmUninstall = false;
          });
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: 28 })
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.desk);
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .onClick((): void => this.onBack());

        Blank();

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
        }
        .width(40)
        .height(40)
        .backgroundColor(this.palette.card)
        .bindMenu(this.OverflowMenu);
      }
      .width('100%')
      .height(56)
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center);

      if (this.loading && this.currentPlugin() === null) {
        Column() {
          TurnDots({ color: this.palette.ink3 });
        }
        .width('100%')
        .padding({ top: 72 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else if (this.currentPlugin() !== null) {
        Scroll() {
          Column({ space: 16 }) {
            ForEach([this.currentPlugin() as InstalledYuyuPlugin], (plugin: InstalledYuyuPlugin) => {
              this.PluginDetailBody(plugin);
            }, (plugin: InstalledYuyuPlugin): string => JSON.stringify([
              this.hostId, plugin.id, plugin.updatedAt, plugin.enabled, plugin.held, plugin.contents.permissions,
              plugin.revision, plugin.contents.version, plugin.availableUpdate, plugin.updateError, pluginUpdateNeedsComputer(plugin),
            ]));
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }

      Column().width(0).height(0).bindSheet($$this.confirmUninstall, this.UninstallConfirmSheet, {
        height: SheetSize.FIT_CONTENT,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private NoticeChannels() {
    ForEach(this.noticeChannels(), (channel: PluginChannelDecl) => {
      Column({ space: 10 }) {
        Text(pickPluginText(channel.title, channel.id, this.strings.language))
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(pickPluginText(channel.description, marketNotices(this.strings.language).description, this.strings.language))
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2);
        ForEach(PLUGIN_NOTICE_KINDS, (kind: string) => {
          Row({ space: 10 }) {
            Text(noticeKindTitle(kind, this.strings.language))
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.channelKinds(channel.id).includes(kind) })
              .selectedColor(this.palette.control)
              .accessibilityText(noticeKindTitle(kind, this.strings.language))
              .onChange((on: boolean): void => { void this.setChannelKind(channel.id, kind, on); });
          }.width('100%');
        }, (kind: string): string => kind);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);
    }, (channel: PluginChannelDecl): string => JSON.stringify([this.noticeKey(channel.id), channel, this.strings.language]));
  }

  @Builder
  private PluginDetailBody(p: InstalledYuyuPlugin) {
    // 1. Hero card
    Column({ space: 12 }) {
      Row({ space: 14 }) {
        MarketItemTile({
          kind: 'plugin',
          iconDataUrl: p.contents.icon ?? '',
          title: this.pluginTitle(p),
          tileSize: 64,
          palette: this.palette,
        });
        Column({ space: 5 }) {
          Text(this.pluginTitle(p))
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .maxLines(2);
          Row({ space: 8 }) {
            MarketStatusPill({
              label: this.statusLabel(p),
              fgColor: this.statusFg(p),
              bgColor: this.statusBg(p),
              textSizeIndex: this.textSizeIndex,
            });
            if ((p.contents.version ?? '').length > 0) {
              Text(`v${p.contents.version}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%');

      if (this.pluginDesc(p).length > 0) {
        Text(this.pluginDesc(p))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .lineHeight(20);
      }

      if (p.updateError !== undefined && p.updateError.length > 0) {
        MarketWarnTag({ text: p.updateError, palette: this.palette, textSizeIndex: this.textSizeIndex });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(16)
    .borderRadius(20)
    .backgroundColor(this.palette.card);

    // 2. Held update review card (no left accent stripe)
    if (p.held !== undefined) {
      Column({ space: 10 }) {
        MarketWarnTag({
          waits: true,
          text: `${this.ms().pluginHeldUpdateTitle}${p.held.version !== undefined ? ` (v${p.held.version})` : ''}`,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
        });
        if (p.held.permissions.length > 0) {
          Column({ space: 6 }) {
            Text(this.ms().pluginPermissionsSection)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            ForEach(listPluginPermissions(p.held.permissions), (perm: PluginPermission) => {
              Row({ space: 8 }) {
                Text(perm.raw)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.permRiskColor(perm))
                  .layoutWeight(1);
                PluginRiskLabel({
                  risk: perm.risk, language: this.strings.language,
                  palette: this.palette, textSizeIndex: this.textSizeIndex,
                });
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }, (perm: PluginPermission, idx: number): string => `held-${perm.raw}-${idx}`);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        if (p.held.allows !== undefined && p.held.allows.length > 0) {
          Column({ space: 4 }) {
            Text(yuyuPluginAllowsHeading(this.strings.language))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            ForEach(groupPluginAllowances(p.held.allows), (row: PluginAllowanceRow) => {
              Column({ space: 2 }) {
                Row({ space: 8 }) {
                  Text(row.kind === 'unknown' ? yuyuPluginAllowsUnknown(this.strings.language) : row.what)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontFamily(row.kind === 'unknown' ? '' : MONO_FONT_FAMILY)
                    .fontColor(row.high ? this.palette.dangerStrong : this.palette.ink2)
                    .layoutWeight(1);
                  if (row.high) {
                    Text(yuyuPluginHighRisk(this.strings.language))
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.dangerStrong)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(6)
                      .backgroundColor(this.palette.dangerTint);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
                if (row.items.length > 0) {
                  Text(yuyuPluginAllowsFrom(row.items.join(', '), this.strings.language))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (row: PluginAllowanceRow, idx: number): string => `held-allow-${row.kind}-${row.what}-${idx}`);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        if (p.held.native === true) {
          Column({ space: 4 }) {
            Row({ space: 8 }) {
              Text(yuyuPluginNativeHeading(this.strings.language))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              Text(yuyuPluginHighRisk(this.strings.language))
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.dangerStrong)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(this.palette.dangerTint);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
            Text(yuyuPluginNativeNote(this.strings.language))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.dangerStrong);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        Row({ space: 10 }) {
          if (pluginUpdateNeedsComputer(p)) {
            Text(yuyuPluginUpdateOnComputer(this.strings.language))
              .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2)
              .layoutWeight(1);
          } else {
            Button(this.ms().pluginApproveUpdate)
              .type(ButtonType.Capsule)
              .height(36)
              .layoutWeight(1)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .enabled(!this.busyAction)
              .onClick((): void => {
                void this.runApproveUpdate(p);
              });
          }
          Button(this.ms().pluginDeclineUpdate)
            .type(ButtonType.Capsule)
            .height(36)
            .layoutWeight(1)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .backgroundColor(this.palette.subtle)
            .enabled(!this.busyAction)
            .onClick((): void => {
              void this.runDeclineUpdate(p);
            });
        }
        .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(16)
      .borderRadius(20)
      .backgroundColor(this.palette.card);
    }

    // 3. D4 Commands and roles card
    if (p.contents.commands.length > 0 || p.contents.roles.length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().itemCommandsAndRoles)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 12 }) {
          if (p.contents.commands.length > 0) {
            Column({ space: 6 }) {
              Text(yuyuUiCopy(this.strings.language).pluginCommandsCount.replace('{n}', String(p.contents.commands.length)))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              ForEach(p.contents.commands, (cmd: PluginItem) => {
                Column({ space: 2 }) {
                  Text(`/${cmd.name}`)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (cmd.description.length > 0) {
                    Text(cmd.description)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }, (cmd: PluginItem): string => `cmd-${cmd.name}`);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (p.contents.roles.length > 0) {
            Column({ space: 6 }) {
              Text(yuyuUiCopy(this.strings.language).pluginRolesCount.replace('{n}', String(p.contents.roles.length)))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              ForEach(p.contents.roles, (role: PluginItem) => {
                Column({ space: 2 }) {
                  Text(role.title ?? role.name)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (role.description.length > 0) {
                    Text(role.description)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }, (role: PluginItem): string => `role-${role.name}`);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    // 4. What else it adds (skills, workflows, servers, themes, templates)
    if (p.contents.skills.length > 0 || p.contents.workflows.length > 0 || p.contents.servers.length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().itemWhatItAdds)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Column({ space: 8 }) {
          if (p.contents.skills.length > 0) {
            Text(`${yuyuUiCopy(this.strings.language).pluginSkillsPrefix}${p.contents.skills.map((s: PluginItem): string => s.title ?? s.name).join(', ')}`)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
          if (p.contents.workflows.length > 0) {
            Text(`${yuyuUiCopy(this.strings.language).pluginWorkflowsPrefix}${p.contents.workflows.map((w: PluginItem): string => w.title ?? w.name).join(', ')}`)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
          if (p.contents.servers.length > 0) {
            Text(`${yuyuUiCopy(this.strings.language).pluginMcpServersPrefix}${p.contents.servers.map((s: PluginServer): string => s.name).join(', ')}`)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    // 4b. Where it shows up (Memory provider -> Settings › Memory)
    if (p.contents.memoryBackend !== undefined && p.contents.memoryBackend !== null) {
      Column({ space: 6 }) {
        Text(this.ms().pluginWhereItShowsUpSection)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Row({ space: 12 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'database', iconSize: 16, tint: this.palette.iconInk });
          }
          .width(34)
          .height(34)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);

          Column({ space: 2 }) {
            Text(this.ms().pluginWhereMemoryProvider)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.memoryBackendSummary(p.contents.memoryBackend))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Row({ space: 4 }) {
            Text(this.ms().pluginWhereOpenMemory)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.control });
          }
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .padding(14)
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .onClick((): void => this.onOpenHostMemory(this.hostId));
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    // 5. Plugin settings card
    if (p.contents.settings.length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().pluginSettingsSection)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Column({ space: 14 }) {
          ForEach(p.contents.settings, (setting: PluginSetting) => {
            this.SettingControl(p, setting);
          }, (setting: PluginSetting): string => setting.key);
        }
        .width('100%')
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    this.NoticeChannels();

    // 6. Permissions card
    if (p.contents.permissions.length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().pluginPermissionsSection)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Column({ space: 6 }) {
          ForEach(listPluginPermissions(p.contents.permissions), (perm: PluginPermission) => {
            Row({ space: 8 }) {
              Text(perm.raw)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.permRiskColor(perm))
                .layoutWeight(1);
              PluginRiskLabel({
                risk: perm.risk, language: this.strings.language,
                palette: this.palette, textSizeIndex: this.textSizeIndex,
              });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }, (perm: PluginPermission): string => perm.raw);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    // 7. Details & Turned on card
    Column({ space: 6 }) {
      Text(this.ms().installedDetailsSection)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Text(this.ms().installedTurnedOn)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: p.enabled })
            .selectedColor(this.palette.switchOn)
            .enabled(!this.busyAction)
            .onChange((isOn: boolean): void => {
              if (isOn !== p.enabled) void this.runToggle(p, isOn);
            });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 12 });

        if ((p.contents.version ?? '').length > 0) {
          Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
          Row() {
            Text(this.ms().pluginVersionLabel)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
            Text(p.contents.version ?? '')
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 13, bottom: 13 });
        }
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .clip(true);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);

    // 8. Uninstall card
    Row() {
      Text(this.ms().installedUninstall)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.danger)
        .textAlign(TextAlign.Center)
        .width('100%');
    }
    .width('100%')
    .padding({ top: 14, bottom: 14 })
    .borderRadius(20)
    .backgroundColor(this.palette.card)
    .onClick((): void => {
      this.confirmUninstall = true;
    });
  }
}
