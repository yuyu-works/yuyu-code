// Installed Skill management page:
// Hero, Turned on switch, Who can use it (All / Only some agents),
// Also in the terminal (per-agent symlink sync via market.skillTerminal / setSkillTerminal),
// Instructions (SKILL.md) + Files preview via market.skillFiles, Reload, and Uninstall.

import type {
  KeptMarketSkill,
  ParsedSkillFileEntry,
  ParsedSkillFiles,
  ParsedSkillTerminalRow,
} from '@yuyu/kit';
import { AgentBubble } from '../components/AgentMark';
import { YuyuIcon } from '../components/YuyuIcon';
import {
  MarketItemTile,
  MarketRadioDot,
  MarketStatusPill,
  StackedAgentMarks,
} from '../components/MarketplaceTiles';
import { TurnDots } from '../components/TurnDots';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';

const COMMUNITY_LISTING_ID_RE = /^[a-z2-7]{10}$/;

function communitySkillListingId(skillId: string): string | null {
  if (!skillId.startsWith('kettu:')) return null;
  const id = skillId.substring('kettu:'.length);
  return COMMUNITY_LISTING_ID_RE.test(id) ? id : null;
}

@Component
export struct MarketplaceSkillPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop skillId: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onBack: () => void = () => {};
  onChanged: () => void = () => {};

  @State private loading: boolean = true;
  @State private skill: KeptMarketSkill | null = null;
  @State private files: ParsedSkillFiles | null = null;
  @State private terminalRows: ParsedSkillTerminalRow[] = [];
  @State private mdExpanded: boolean = false;
  @State private saving: boolean = false;
  @State private checkingUpdates: boolean = false;
  @State private availableUpdateVersion: string = '';
  @State private confirmUninstall: boolean = false;

  aboutToAppear(): void {
    void this.loadAll();
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private isDark(): boolean {
    return this.palette.app === DARK_PALETTE.app;
  }

  private hostAgents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.hostId] ?? [];
  }

  private hostAgentIds(): string[] {
    const list = this.hostAgents();
    const out: string[] = [];
    for (let i = 0; i < list.length; i++) out.push(list[i].id);
    return out;
  }

  private async loadAll(): Promise<void> {
    this.loading = true;
    try {
      const results = await Promise.all([
        this.store.fetchKeptMarketSkills(this.hostId).catch((): KeptMarketSkill[] => []),
        this.store.fetchSkillFiles(this.hostId, this.skillId, 'installed').catch((): ParsedSkillFiles | null => null),
        this.store.fetchParsedSkillTerminalRows(this.hostId).catch((): ParsedSkillTerminalRow[] => []),
      ]);
      const skills = results[0];
      this.skill = skills.find((s: KeptMarketSkill): boolean => s.id === this.skillId) ?? null;
      this.files = results[1];
      this.terminalRows = results[2];
    } finally {
      this.loading = false;
    }
  }

  private async saveSkillUpdate(next: KeptMarketSkill, field: 'on' | 'agents' = 'on'): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.store.putKeptMarketSkills(this.hostId, [next], field);
      this.skill = next;
      this.onChanged();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private setAgentsScope(agents: 'all' | string[]): void {
    if (this.skill === null) return;
    const s = this.skill;
    void this.saveSkillUpdate({
      id: s.id,
      name: s.name,
      description: s.description,
      source: s.source,
      origin: s.origin,
      version: s.version,
      agents,
      on: s.on,
      raw: s.raw,
    }, 'agents');
  }

  private toggleAgentAllowed(agentId: string): void {
    if (this.skill === null) return;
    const allIds = this.hostAgentIds();
    const currentList = this.skill.agents === 'all' ? allIds.slice() : this.skill.agents.slice();
    const idx = currentList.indexOf(agentId);
    if (idx >= 0) currentList.splice(idx, 1);
    else currentList.push(agentId);
    if (currentList.length === 0) return;
    this.setAgentsScope(currentList);
  }

  private isAgentSelected(agentId: string): boolean {
    if (this.skill === null) return false;
    if (this.skill.agents === 'all') return true;
    return this.skill.agents.indexOf(agentId) >= 0;
  }

  private async handleToggleTerminal(row: ParsedSkillTerminalRow, nextOn: boolean): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      const updated = await this.store.toggleSkillTerminalSync(this.hostId, row.agentId, nextOn);
      this.terminalRows = updated;
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private async handleCheckUpdates(): Promise<void> {
    if (this.checkingUpdates || this.skill === null) return;
    this.checkingUpdates = true;
    try {
      const updates = await this.store.checkMarketSkillUpdates(this.hostId);
      const hit = updates[this.skill.id];
      if (hit !== undefined) {
        const hitError: string | null | undefined = hit.error;
        if (hitError !== null && hitError !== undefined && hitError.length > 0) {
          this.store.showToast(this.ms().installedUpdateCheckFailedToast, '', undefined, 'alert');
          return;
        }
        if (hit.hasUpdate) {
          const latest = hit.latest ?? '';
          this.availableUpdateVersion = latest;
          this.store.showToast(
            latest.length > 0
              ? this.ms().installedUpdateFoundToast.replace('{version}', latest)
              : this.ms().installedStatusUpdateAvailable,
            '',
            undefined,
            'sparkles',
          );
          return;
        }
        this.availableUpdateVersion = '';
        this.store.showToast(this.ms().installedUpToDateToast, '', undefined, 'check');
        return;
      }
      if (this.skill.source === 'kettu') {
        const listingId = communitySkillListingId(this.skill.id);
        if (listingId !== null) {
          const detail = await this.store.fetchCommunityListing(this.hostId, listingId);
          if (detail === null) {
            this.store.showToast(this.ms().installedUpdateCheckFailedToast, '', undefined, 'alert');
            return;
          }
          const latest = detail.version ?? '';
          if (latest.length > 0 && latest !== this.skill.version) {
            this.availableUpdateVersion = latest;
            this.store.showToast(
              this.ms().installedUpdateFoundToast.replace('{version}', latest),
              '',
              undefined,
              'sparkles',
            );
            return;
          }
        }
      }
      this.availableUpdateVersion = '';
      this.store.showToast(this.ms().installedUpToDateToast, '', undefined, 'check');
    } catch {
      this.store.showToast(this.ms().installedUpdateCheckFailedToast, '', undefined, 'alert');
    } finally {
      this.checkingUpdates = false;
    }
  }

  private async handleReload(): Promise<void> {
    if (this.saving || this.skill === null) return;
    this.saving = true;
    try {
      const reloaded = await this.store.reloadKeptSkill(this.hostId, this.skill.id);
      if (reloaded !== null) this.skill = reloaded;
      this.files = await this.store.fetchSkillFiles(this.hostId, this.skillId, 'installed').catch(
        (): ParsedSkillFiles | null => this.files,
      );
      this.onChanged();
      this.store.showToast(this.ms().actionDone);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  private async handleUninstall(): Promise<void> {
    if (this.saving || this.skill === null) return;
    this.saving = true;
    try {
      await this.store.removeKeptMarketSkill(this.hostId, this.skill.id);
      this.confirmUninstall = false;
      this.onChanged();
      this.onBack();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      MenuItem({ content: this.checkingUpdates ? this.ms().installedCheckingUpdates : this.ms().installedCheckUpdates })
        .onClick((): void => {
          void this.handleCheckUpdates();
        });
      MenuItem({ content: this.ms().skillReload })
        .onClick((): void => {
          void this.handleReload();
        });
    }
  }

  @Builder
  private UninstallConfirmSheet() {
    Column({ space: 14 }) {
      Text(this.ms().installedUninstallConfirmTitle.replace('{name}', this.skill?.name ?? ''))
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink);
      Text(this.ms().installedUninstallConfirmBody
        .replace('{name}', this.skill?.name ?? '')
        .replace('{host}', this.hostName))
        .fontSize(scaledFont(14, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .lineHeight(20);
      Column({ space: 10 }) {
        Button(this.ms().installedUninstall)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
          .backgroundColor(this.palette.danger)
          .enabled(!this.saving)
          .onClick((): void => {
            void this.handleUninstall();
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

      if (this.loading && this.skill === null) {
        Column() {
          TurnDots({ color: this.palette.ink3 });
        }
        .width('100%')
        .padding({ top: 72 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else if (this.skill !== null) {
        Scroll() {
          Column({ space: 16 }) {
            this.SkillBody(this.skill);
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
  private SkillBody(s: KeptMarketSkill) {
    // 1. Hero
    Column({ space: 12 }) {
      Row({ space: 14 }) {
        MarketItemTile({
          kind: 'skill',
          title: s.name,
          tileSize: 64,
          palette: this.palette,
        });
        Column({ space: 5 }) {
          Text(s.name)
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .maxLines(2);
          Row({ space: 8 }) {
            MarketStatusPill({
              label: s.on ? this.ms().installedStatusReady : this.ms().installedStatusOff,
              fgColor: s.on ? this.palette.success : this.palette.ink3,
              bgColor: s.on ? this.palette.successTint : this.palette.subtle,
              textSizeIndex: this.textSizeIndex,
            });
            if (s.version !== null && s.version.length > 0) {
              Text(`v${s.version}`)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%');

      if (s.description.length > 0) {
        Text(s.description)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .lineHeight(20);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(16)
    .borderRadius(20)
    .backgroundColor(this.palette.card);

    // 2. Who can use it
    Column({ space: 6 }) {
      Text(this.ms().installSheetWhoCanUse)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      Column({ space: 0 }) {
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.ms().installSheetAllAgents)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.ms().installSheetAllAgentsSub.replace('{host}', this.hostName))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.hostAgentIds().length > 0) {
            StackedAgentMarks({
              agentIds: this.hostAgentIds(),
              isDark: this.isDark(),
              palette: this.palette,
              markSize: 22,
              maxShown: 3,
            });
          }
          MarketRadioDot({ selected: s.agents === 'all', palette: this.palette });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 13 })
        .onClick((): void => {
          if (s.agents !== 'all') this.setAgentsScope('all');
        });

        Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });

        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.ms().installSheetOnlySomeAgents)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.ms().installSheetOnlySomeAgentsSub)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          MarketRadioDot({ selected: s.agents !== 'all', palette: this.palette });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 13 })
        .onClick((): void => {
          if (s.agents === 'all') {
            const ids = this.hostAgentIds();
            if (ids.length > 0) this.setAgentsScope(ids);
          }
        });

        if (s.agents !== 'all') {
          ForEach(this.hostAgents(), (ag: LiveAgent) => {
            Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 54 });
            Row({ space: 10 }) {
              AgentBubble({
                agentId: ag.id,
                agentName: ag.name,
                isDark: this.isDark(),
                bubbleColor: this.palette.subtle,
                ink: this.palette.ink,
                bubbleSize: 28,
              });
              Text(ag.name)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              Stack({ alignContent: Alignment.Center }) {
                if (this.isAgentSelected(ag.id)) {
                  YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
                }
              }
              .width(20)
              .height(20)
              .borderRadius(6)
              .backgroundColor(this.isAgentSelected(ag.id) ? this.palette.control : Color.Transparent)
              .border({
                width: this.isAgentSelected(ag.id) ? 0 : 1.5,
                color: this.palette.lineStrong,
              });
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 10, bottom: 10 })
            .onClick((): void => this.toggleAgentAllowed(ag.id));
          }, (ag: LiveAgent): string => ag.id);
        }
      }
      .width('100%')
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .clip(true);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);

    // 3. Also in the terminal (managed symlink sync per CLI agent)
    Column({ space: 6 }) {
      Text(this.ms().skillTerminalSection)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink3)
        .padding({ left: 4 });

      if (this.terminalRows.length === 0) {
        Text(this.ms().skillTerminalEmpty.replace('{host}', this.hostName))
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding(16)
          .width('100%')
          .borderRadius(20)
          .backgroundColor(this.palette.card);
      } else {
        Column({ space: 0 }) {
          ForEach(this.terminalRows, (row: ParsedSkillTerminalRow, idx: number) => {
            if (idx > 0) {
              Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
            }
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(row.agentId)
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(row.on
                  ? `${this.ms().skillTerminalSyncedCount.replace('{n}', String(row.syncedCount))} · ${row.dir}`
                  : row.dir)
                  .fontSize(scaledFont(11.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                if (row.conflicts.length > 0) {
                  Text(this.ms().skillTerminalConflicts.replace('{names}', row.conflicts.join(', ')))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                if (row.error !== null && row.error.length > 0) {
                  Text(row.error)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              Toggle({ type: ToggleType.Switch, isOn: row.on })
                .selectedColor(this.palette.switchOn)
                .enabled(!this.saving)
                .onChange((isOn: boolean): void => {
                  if (isOn !== row.on) void this.handleToggleTerminal(row, isOn);
                });
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 12, bottom: 12 })
            .alignItems(VerticalAlign.Center);
          }, (row: ParsedSkillTerminalRow): string => row.agentId);
        }
        .width('100%')
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .clip(true);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);

    // 4. Instructions (SKILL.md) & files
    if (this.files !== null && this.files.skillMd.length > 0) {
      Column({ space: 6 }) {
        Text(this.ms().itemSkillInstructions)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Column({ space: 10 }) {
          Text(this.mdExpanded ? this.files.skillMd : this.files.skillMd.substring(0, 600))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink2)
            .lineHeight(18)
            .width('100%');
          if (this.files.skillMd.length > 600) {
            Text(this.mdExpanded ? this.ms().skillCollapseMd : this.ms().skillExpandMd)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick((): void => {
                this.mdExpanded = !this.mdExpanded;
              });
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

    if (this.files !== null && this.files.files.length > 0) {
      Column({ space: 6 }) {
        Text(`${this.ms().itemSkillFiles} (${this.files.files.length})`)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });
        Column({ space: 6 }) {
          ForEach(this.files.files, (f: ParsedSkillFileEntry) => {
            Row() {
              Text(f.path)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .layoutWeight(1)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(`${f.size} B`)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%');
          }, (f: ParsedSkillFileEntry): string => f.path);
        }
        .width('100%')
        .padding(16)
        .borderRadius(20)
        .backgroundColor(this.palette.card);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }

    // 5. Details & Turned on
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
          Toggle({ type: ToggleType.Switch, isOn: s.on })
            .selectedColor(this.palette.switchOn)
            .enabled(!this.saving)
            .onChange((isOn: boolean): void => {
              if (isOn !== s.on) {
                void this.saveSkillUpdate({
                  id: s.id,
                  name: s.name,
                  description: s.description,
                  source: s.source,
                  origin: s.origin,
                  version: s.version,
                  agents: s.agents,
                  on: isOn,
                  raw: s.raw,
                });
              }
            });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 12 });

        if (s.origin.length > 0) {
          Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
          Row() {
            Text(this.ms().itemFactSource)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink2);
            Text(s.origin)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .layoutWeight(1)
              .textAlign(TextAlign.End)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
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

    // 6. Uninstall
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
