// Host Installed Plugins Settings Page (1:1 port of PluginSettingsPage.swift):
// - Installed plugins list with localized titles/descriptions, enable toggle, script runtime badge
// - Held update banner with permission risk review + Approve / Decline
// - Expandable plugin settings (boolean / string / select / secret)
// - Rollback & Uninstall controls + Check updates action

import { PluginRiskLabel } from '../components/PluginRiskLabel';
import {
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
  PluginAllowanceRow,
  PluginPermission,
  PluginSetting,
  PluginSettingOption,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { classifyHostLoadFailure, hostLoadFailureReason, hostSettingsLoadFailedTitle } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';
import {
  yuyuPluginAllowsFrom,
  yuyuPluginAllowsHeading,
  yuyuPluginAllowsUnknown,
  yuyuPluginHighRisk,
  yuyuPluginNotInstalled,
  yuyuPluginUpdateOnComputer,
  yuyuPluginNativeHeading,
  yuyuPluginNativeNote,
} from '../yuyu/YuyuMarketText';
import { minTouchRegion } from '../theme/TouchRegion';

@Component
export struct HostPluginsSettingsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop pluginId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onOpenHostMemory: (hostId: string) => void = () => {};

  @State loading: boolean = true;
  @State loadFailure: HostLoadFailure | null = null;
  @State checking: boolean = false;
  @State expandedPluginId: string = '';
  @State confirmUninstallId: string = '';
  @State secretDrafts: Record<string, string> = {};
  @State textDrafts: Record<string, string> = {};
  private loadSeq: number = 0;

  aboutToAppear(): void {
    this.expandedPluginId = this.pluginId;
    void this.load();
  }

  private async load(): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailure = null;
    try {
      await this.store.refreshHostPlugins(this.hostId, this.pluginId.length > 0);
    } catch (err) {
      if (seq === this.loadSeq) {
        this.loadFailure = classifyHostLoadFailure(err);
      }
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
      }
    }
  }

  private plugins(): InstalledYuyuPlugin[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const plugins = this.store.hostPluginsByHost[this.hostId] ?? [];
    return this.pluginId ? plugins.filter((plugin: InstalledYuyuPlugin): boolean => plugin.id === this.pluginId) : plugins;
  }

  /** The plugin as the computer has it now; a row keeps the one it was made with. */
  private pluginNow(plugin: InstalledYuyuPlugin): InstalledYuyuPlugin {
    return this.plugins().find((now: InstalledYuyuPlugin): boolean => now.id === plugin.id) ?? plugin;
  }

  private draftKey(pluginId: string, key: string): string {
    return `${pluginId}:${key}`;
  }

  private setDraft(target: Record<string, string>, key: string, val: string): Record<string, string> {
    const next: Record<string, string> = {};
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i++) next[keys[i]] = target[keys[i]];
    next[key] = val;
    return next;
  }

  private clearLoadFailure(): void {
    this.loadSeq++;
    this.loading = false;
    this.loadFailure = null;
  }

  private async runCheckUpdates(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.store.checkHostPluginUpdates(this.hostId);
      this.clearLoadFailure();
      showAppToast(hostAdminStrings(this.strings.language).done, '', undefined, 'check-circle');
    } catch (error) {
      showAppToast(
        formatAppActionFailure('host_check_plugin_updates', error as BotActionError, this.strings.language),
        '',
        undefined,
        'alert',
        4.5,
      );
    } finally {
      this.checking = false;
    }
  }

  private riskColor(perm: PluginPermission): string {
    if (perm.risk === 'high') return this.palette.dangerStrong;
    if (perm.risk === 'caution') return this.palette.warning;
    return this.palette.ink2;
  }

  private formatLayers(layers: ReadonlyArray<MemoryLayer>): string {
    const s = hostAdminStrings(this.strings.language);
    return formatMemoryLayerList(
      layers,
      s.memoryProviderLayerGlobal,
      s.memoryProviderLayerProject,
      s.memoryProviderLayerBot,
      this.strings.language,
    );
  }

  @Builder
  private SettingRow(plugin: InstalledYuyuPlugin, setting: PluginSetting) {
    Column({ space: 6 }) {
      if (setting.type === 'boolean') {
        Row() {
          Column({ space: 2 }) {
            Text(pluginSettingTitle(setting, this.strings.language))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
            if (pluginSettingDescription(setting, this.strings.language) !== null) {
              Text(pluginSettingDescription(setting, this.strings.language)!)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          HostSwitch({
            on: plugin.values[setting.key]?.boolValue ?? setting.defaultBool ?? false,
            palette: this.palette,
            language: this.strings.language,
            current: (): boolean =>
              this.pluginNow(plugin).values[setting.key]?.boolValue ?? setting.defaultBool ?? false,
            change: async (isOn: boolean): Promise<void> => {
              await this.store.setHostPluginSetting(this.hostId, plugin.id, setting.key, isOn);
            },
          });
        }.width('100%');
      } else if (setting.type === 'select' && setting.options !== undefined) {
        Column({ space: 6 }) {
          Text(pluginSettingTitle(setting, this.strings.language))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
          if (pluginSettingDescription(setting, this.strings.language) !== null) {
            Text(pluginSettingDescription(setting, this.strings.language)!)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }
          Scroll() {
            Row({ space: 6 }) {
              ForEach(setting.options, (opt: PluginSettingOption) => {
                Button(pluginSettingOptionTitle(opt, this.strings.language))
                  .height(28).padding({ left: 10, right: 10 }).borderRadius(14)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor((plugin.values[setting.key]?.textValue ?? setting.defaultText) === opt.value
                    ? this.palette.onFill : this.palette.ink2)
                  .backgroundColor((plugin.values[setting.key]?.textValue ?? setting.defaultText) === opt.value
                    ? this.palette.control : this.palette.subtle)
                  .onClick((): void => toastFailure(
                    this.store.setHostPluginSetting(this.hostId, plugin.id, setting.key, opt.value),
                    this.strings.language));
              }, (opt: PluginSettingOption): string => opt.value);
            }
          }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
        }.alignItems(HorizontalAlign.Start).width('100%');
      } else if (setting.type === 'secret') {
        Column({ space: 6 }) {
          Row() {
            Text(pluginSettingTitle(setting, this.strings.language))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
            if (plugin.secretsSet.includes(setting.key)) {
              Text(hostAdminStrings(this.strings.language).pluginsSecretSet)
                .fontSize(scaledFont(11, this.store.textSizeIndex)).fontColor(this.palette.success);
            }
          }.width('100%');
          if (pluginSettingDescription(setting, this.strings.language) !== null) {
            Text(pluginSettingDescription(setting, this.strings.language)!)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }
          Row({ space: 8 }) {
            TextInput({
              text: this.secretDrafts[this.draftKey(plugin.id, setting.key)] ?? '',
              placeholder: hostAdminStrings(this.strings.language).pluginsSecretPlaceholder,
            })
              .placeholderColor(this.palette.faint)
              .type(InputType.Password)
              .constraintSize({ minHeight: 38 }).padding({ left: 10, right: 10, top: 6, bottom: 6 }).borderRadius(10).backgroundColor(this.palette.subtle)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1)
              .onChange((val: string): void => {
                this.secretDrafts = this.setDraft(this.secretDrafts, this.draftKey(plugin.id, setting.key), val);
              });
            Button(hostAdminStrings(this.strings.language).save)
              .constraintSize({ minHeight: 38 }).padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .responseRegion(minTouchRegion(38)).borderRadius(10)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => {
                const v = (this.secretDrafts[this.draftKey(plugin.id, setting.key)] ?? '').trim();
                if (v.length === 0) return;
                toastFailure(this.store.setHostPluginSecret(this.hostId, plugin.id, setting.key, v).then((): void => {
                  this.secretDrafts = this.setDraft(this.secretDrafts, this.draftKey(plugin.id, setting.key), '');
                  showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
                }), this.strings.language);
              });
          }.width('100%');
        }.alignItems(HorizontalAlign.Start).width('100%');
      } else {
        Column({ space: 6 }) {
          Text(pluginSettingTitle(setting, this.strings.language))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
          if (pluginSettingDescription(setting, this.strings.language) !== null) {
            Text(pluginSettingDescription(setting, this.strings.language)!)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }
          Row({ space: 8 }) {
            TextInput({
              text: this.textDrafts[this.draftKey(plugin.id, setting.key)] ??
                plugin.values[setting.key]?.textValue ?? setting.defaultText ?? '',
            })
              .constraintSize({ minHeight: 38 }).padding({ left: 10, right: 10, top: 6, bottom: 6 }).borderRadius(10).backgroundColor(this.palette.subtle)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1)
              .onChange((val: string): void => {
                this.textDrafts = this.setDraft(this.textDrafts, this.draftKey(plugin.id, setting.key), val);
              });
            Button(hostAdminStrings(this.strings.language).save)
              .constraintSize({ minHeight: 38 }).padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .responseRegion(minTouchRegion(38)).borderRadius(10)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => {
                const v = this.textDrafts[this.draftKey(plugin.id, setting.key)] ??
                  plugin.values[setting.key]?.textValue ?? '';
                toastFailure(this.store.setHostPluginSetting(this.hostId, plugin.id, setting.key, v).then((): void => {
                  showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
                }), this.strings.language);
              });
          }.width('100%');
        }.alignItems(HorizontalAlign.Start).width('100%');
      }
    }.width('100%');
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).pluginsTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 14 }) {
          if (!this.pluginId && this.loadFailure?.kind !== 'older') {
            Button(this.checking ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).pluginsCheckUpdates)
              .width('100%').height(40)
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).borderRadius(12)
              .enabled(!this.checking)
              .onClick((): void => { void this.runCheckUpdates(); });
          }

          if (this.loadFailure !== null) {
            if (this.loadFailure.kind === 'older') {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 });
                Text(hostAdminStrings(this.strings.language).olderHostNotice)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            } else {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong });
                  Text(hostSettingsLoadFailedTitle('plugins', this.strings.language))
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.palette.dangerStrong).layoutWeight(1);
                }.width('100%');
                Text(hostLoadFailureReason(this.loadFailure, this.strings.language, undefined, this.store.hostById(this.hostId)?.name))
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
                Row() {
                  Button(hostAdminStrings(this.strings.language).retry)
                    .height(34).padding({ left: 14, right: 14 })
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink).backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .borderRadius(10)
                    .enabled(!this.loading)
                    .onClick((): void => { void this.load(); });
                }.width('100%');
              }
              .alignItems(HorizontalAlign.Start).padding(14).borderRadius(14)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder }).width('100%');
            }
          }

          if (this.loading && this.plugins().length === 0) {
            Row() {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            }.padding({ top: 32 }).justifyContent(FlexAlign.Center).width('100%');
          } else if (this.plugins().length === 0) {
            if (this.loadFailure === null) {
              Text(this.pluginId ? yuyuPluginNotInstalled(this.strings.language) :
                hostAdminStrings(this.strings.language).pluginsEmpty)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding({ top: 24 })
                .width('100%');
            }
          } else {
            ForEach(this.plugins(), (plugin: InstalledYuyuPlugin) => {
              Column({ space: 10 }) {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(pickPluginText(plugin.contents.titles, plugin.contents.title, this.strings.language))
                        .fontSize(scaledFont(15.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
                      if (plugin.contents.version !== undefined) {
                        Text(`v${plugin.contents.version}`)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                      }
                    }
                    if (plugin.contents.description.length > 0) {
                      Text(pickPluginText(plugin.contents.descriptions, plugin.contents.description, this.strings.language))
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3).maxLines(2);
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)
                  .onClick((): void => {
                    this.expandedPluginId = this.expandedPluginId === plugin.id ? '' : plugin.id;
                  });

                  HostSwitch({
                    on: plugin.enabled,
                    palette: this.palette,
                    language: this.strings.language,
                    current: (): boolean => this.pluginNow(plugin).enabled,
                    change: async (isOn: boolean): Promise<void> => {
                      await this.store.setHostPluginEnabled(this.hostId, plugin.id, isOn);
                    },
                  });
                }.width('100%');

                if (plugin.held !== undefined) {
                  Column({ space: 8 }) {
                    Text(`${hostAdminStrings(this.strings.language).pluginsUpdateHeld}${plugin.held.version ? ` (v${plugin.held.version})` : ''}`)
                      .fontSize(scaledFont(13, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.warning);
                    if (plugin.held.permissions.length > 0) {
                      ForEach(listPluginPermissions(plugin.held.permissions), (perm: PluginPermission) => {
                        Row({ space: 8 }) {
                          Text(perm.raw)
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.riskColor(perm))
                            .layoutWeight(1);
                          PluginRiskLabel({
                            risk: perm.risk, language: this.strings.language,
                            palette: this.palette, textSizeIndex: this.store.textSizeIndex,
                          });
                        }
                        .width('100%')
                        .alignItems(VerticalAlign.Center);
                      }, (perm: PluginPermission, idx: number): string => `settings-held-${perm.raw}-${idx}`);
                    }
                    if (plugin.held.allows !== undefined && plugin.held.allows.length > 0) {
                      Column({ space: 4 }) {
                        Text(yuyuPluginAllowsHeading(this.strings.language))
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink3);
                        ForEach(groupPluginAllowances(plugin.held.allows), (row: PluginAllowanceRow) => {
                          Column({ space: 2 }) {
                            Row({ space: 8 }) {
                              Text(row.kind === 'unknown' ? yuyuPluginAllowsUnknown(this.strings.language) : row.what)
                                .fontSize(scaledFont(12, this.store.textSizeIndex))
                                .fontFamily(row.kind === 'unknown' ? '' : MONO_FONT_FAMILY)
                                .fontColor(row.high ? this.palette.dangerStrong : this.palette.ink2)
                                .layoutWeight(1);
                              if (row.high) {
                                Text(yuyuPluginHighRisk(this.strings.language))
                                  .fontSize(scaledFont(11, this.store.textSizeIndex))
                                  .fontWeight(FontWeight.Medium)
                                  .fontColor(this.palette.dangerStrong)
                                  .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                                  .borderRadius(6)
                                  .backgroundColor(this.palette.dangerTint);
                              }
                            }
                            .width('100%');
                            if (row.items.length > 0) {
                              Text(yuyuPluginAllowsFrom(row.items.join(', '), this.strings.language))
                                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                                .fontColor(this.palette.ink3);
                            }
                          }
                          .width('100%')
                          .alignItems(HorizontalAlign.Start);
                        }, (row: PluginAllowanceRow, idx: number): string => `settings-held-allow-${row.kind}-${row.what}-${idx}`);
                      }
                      .width('100%')
                      .alignItems(HorizontalAlign.Start);
                    }
                    if (plugin.held.native === true) {
                      Column({ space: 2 }) {
                        Row({ space: 8 }) {
                          Text(yuyuPluginNativeHeading(this.strings.language))
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .layoutWeight(1);
                          Text(yuyuPluginHighRisk(this.strings.language))
                            .fontSize(scaledFont(11, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.dangerStrong)
                            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .borderRadius(6)
                            .backgroundColor(this.palette.dangerTint);
                        }
                        .width('100%');
                        Text(yuyuPluginNativeNote(this.strings.language))
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontColor(this.palette.dangerStrong);
                      }
                      .width('100%')
                      .alignItems(HorizontalAlign.Start);
                    }
                    if (this.confirmUninstallId === plugin.id &&
                    plugin.activeMemoryLayers !== undefined &&
                    plugin.activeMemoryLayers.length > 0) {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                      Text(hostAdminStrings(this.strings.language).memoryPluginMemoryGuard
                        .replace('{layers}', this.formatLayers(plugin.activeMemoryLayers)))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .lineHeight(18)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Top)
                    .padding(10)
                    .borderRadius(10)
                    .backgroundColor(this.palette.warningTint)
                    .border({ width: 0.5, color: this.palette.line });
                  }

                  Row({ space: 8 }) {
                      if (pluginUpdateNeedsComputer(plugin)) {
                        Text(yuyuPluginUpdateOnComputer(this.strings.language))
                          .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
                          .layoutWeight(1);
                      } else {
                        Button(hostAdminStrings(this.strings.language).pluginsApplyUpdate)
                          .height(32).padding({ left: 12, right: 12 }).borderRadius(12)
                          .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                          .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                          .onClick((): void => toastFailure(
                            this.store.applyHostPluginUpdate(this.hostId, plugin), this.strings.language));
                      }
                      Button(hostAdminStrings(this.strings.language).pluginsDeclineUpdate)
                        .height(32).padding({ left: 12, right: 12 }).borderRadius(12)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
                        .onClick((): void => toastFailure(
                          this.store.declineHostPluginUpdate(this.hostId, plugin.id), this.strings.language));
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .padding(10).borderRadius(10).backgroundColor(this.palette.warningTint).width('100%');
                }

                if (this.expandedPluginId === plugin.id) {
                  Divider().color(this.palette.lineSubtle);

                  if (plugin.contents.memoryBackend !== undefined && plugin.contents.memoryBackend !== null) {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'database', iconSize: 14, tint: this.palette.iconInk });
                      Column({ space: 2 }) {
                        Text(hostAdminStrings(this.strings.language).memoryProviderRowTitle)
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(`${pickMemoryBackendText(
                          plugin.contents.memoryBackend.title,
                          plugin.contents.memoryBackend.id,
                          this.strings.language,
                        )} · ${this.formatLayers(plugin.contents.memoryBackend.layers)}`)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                      Text(hostAdminStrings(this.strings.language).memoryPluginSettingsLink)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control);
                      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
                    }
                    .width('100%')
                    .padding(10)
                    .borderRadius(10)
                    .backgroundColor(this.palette.subtle)
                    .alignItems(VerticalAlign.Center)
                    .onClick((): void => this.onOpenHostMemory(this.hostId));
                  }

                  if (plugin.contents.settings.length > 0) {
                    Column({ space: 10 }) {
                      Text(hostAdminStrings(this.strings.language).pluginsSettingsTitle)
                        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink3);
                      ForEach(plugin.contents.settings, (setting: PluginSetting) => {
                        this.SettingRow(plugin, setting);
                      }, (setting: PluginSetting): string => setting.key);
                    }.alignItems(HorizontalAlign.Start).width('100%');
                  }

                  if (plugin.contents.permissions.length > 0) {
                    Column({ space: 4 }) {
                      Text(hostAdminStrings(this.strings.language).pluginsPermissionsTitle)
                        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink3);
                      ForEach(listPluginPermissions(plugin.contents.permissions), (perm: PluginPermission) => {
                        Row({ space: 6 }) {
                          YuyuIcon({ icon: 'shield', iconSize: 13, tint: this.riskColor(perm) });
                          Text(perm.raw).fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY).fontColor(this.riskColor(perm))
                            .layoutWeight(1);
                          PluginRiskLabel({
                            risk: perm.risk, language: this.strings.language,
                            palette: this.palette, textSizeIndex: this.store.textSizeIndex,
                          });
                        }
                        .width('100%')
                        .alignItems(VerticalAlign.Center);
                      }, (perm: PluginPermission): string => perm.raw);
                    }.alignItems(HorizontalAlign.Start).width('100%');
                  }

                  if (this.confirmUninstallId === plugin.id &&
                    plugin.activeMemoryLayers !== undefined &&
                    plugin.activeMemoryLayers.length > 0) {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                      Text(hostAdminStrings(this.strings.language).memoryPluginMemoryGuard
                        .replace('{layers}', this.formatLayers(plugin.activeMemoryLayers)))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .lineHeight(18)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Top)
                    .padding(10)
                    .borderRadius(10)
                    .backgroundColor(this.palette.warningTint)
                    .border({ width: 0.5, color: this.palette.line });
                  }

                  Row({ space: 8 }) {
                    if (plugin.previousVersion !== undefined || plugin.previousRevision !== undefined) {
                      Button(hostAdminStrings(this.strings.language).pluginsRollBack)
                        .height(34).padding({ left: 12, right: 12 }).borderRadius(10)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                        .onClick((): void => toastFailure(
                          this.store.rollBackHostPlugin(this.hostId, plugin.id), this.strings.language));
                    }
                    if (this.confirmUninstallId === plugin.id) {
                      Button(hostAdminStrings(this.strings.language).cancel)
                        .height(34).padding({ left: 10, right: 10 }).borderRadius(10)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                        .onClick((): void => { this.confirmUninstallId = ''; });
                      Button(hostAdminStrings(this.strings.language).pluginsUninstall)
                        .height(34).padding({ left: 10, right: 10 }).borderRadius(10)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                        .onClick((): void => {
                          this.confirmUninstallId = '';
                          toastFailure(this.store.uninstallHostPlugin(this.hostId, plugin.id), this.strings.language);
                        });
                    } else {
                      Button(hostAdminStrings(this.strings.language).pluginsUninstall)
                        .height(34).padding({ left: 12, right: 12 }).borderRadius(10)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                        .onClick((): void => { this.confirmUninstallId = plugin.id; });
                    }
                  }.width('100%');
                }
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }, (plugin: InstalledYuyuPlugin): string => JSON.stringify([
              this.hostId, plugin.id, plugin.updatedAt, plugin.enabled, plugin.held, plugin.contents.permissions,
              pluginUpdateNeedsComputer(plugin), plugin.secretsSet.length,
            ]));
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
