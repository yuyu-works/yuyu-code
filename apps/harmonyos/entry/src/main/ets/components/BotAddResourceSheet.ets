// Bot Add Resource Sheet — 1:1 port of Kettu for iOS BotAddResourceSheet in BotSettingsView.swift:
// Segmented Projects & Computers / SSH Servers picker:
// - Projects & Computers: grant level picker (read / write / commands / full with warning),
//   per-host Whole computer toggle + project list, and Extra folder path validator (store.checkBotFolder).
// - SSH Servers: Managed SSH servers loaded via store.refreshSshServers(hostId) with ssh level picker.

import { showAppAlert } from '../state/AppAlert';
import {
  BOT_SSH_GRANT_LEVELS,
  botGrantId,
  botGrantIsFullAccess,
  visibleInlineText,
  managedSshServerEndpoint,
} from '@yuyu/kit';
import type {
  BotCheckFolderDenied,
  BotGrant,
  BotGrantComputer,
  BotGrantFolder,
  BotGrantLevel,
  BotGrantProject,
  BotGrantSsh,
  BotHostProject,
  BotHostTarget,
  BotSshGrantLevel,
  ManagedSshServer,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sshSessionStrings } from '../theme/SshSessionStrings';
import {
  botV2Strings,
  grantLevelTitle,
  sshLevelTitle,
} from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotGrantLevelPicker } from './BotGrantLevelPicker';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

type ResourcePickerTab = 'local' | 'ssh';

@Component
export struct BotAddResourceSheet {
  private closed: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop existingGrants: BotGrant[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';

  @State activeTab: ResourcePickerTab = 'local';
  @State selectedLevel: BotGrantLevel = 'commands';
  @State selectedSshLevel: BotSshGrantLevel = 'read';
  @State selectedGrants: BotGrant[] = [];
  @State extraHostId: string | null = null;
  @State extraFolderPath: string = '';
  @State checkingFolder: boolean = false;
  @State folderError: string = '';
  @State loadingSsh: boolean = false;

  onDismiss: () => void = () => {};
  onAddGrants: (grants: BotGrant[]) => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  aboutToAppear(): void {
    void this.store.refreshBotTargets(this.hostId);
    void this.loadSsh();
  }

  private async loadSsh(): Promise<void> {
    this.loadingSsh = true;
    try {
      await this.store.refreshSshServers(this.hostId);
    } catch { /* ignore */ }
    this.loadingSsh = false;
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostTargets(): BotHostTarget[] {
    return this.store.botTargetsByHost[this.hostId] ?? [];
  }

  private sshServers(): ManagedSshServer[] {
    return this.store.sshServersForHost(this.hostId)
      .filter((s: ManagedSshServer): boolean => s.deletedAt === undefined);
  }

  private isAlreadyGranted(grant: BotGrant): boolean {
    const id = botGrantId(grant);
    return this.existingGrants.some((g: BotGrant): boolean => botGrantId(g) === id);
  }

  private isSelected(grant: BotGrant): boolean {
    const id = botGrantId(grant);
    return this.selectedGrants.some((g: BotGrant): boolean => botGrantId(g) === id);
  }

  private toggleGrant(grant: BotGrant): void {
    const id = botGrantId(grant);
    if (this.isSelected(grant)) {
      this.selectedGrants = this.selectedGrants.filter((g: BotGrant): boolean => botGrantId(g) !== id);
    } else {
      const next = this.selectedGrants.slice();
      next.push(grant);
      this.selectedGrants = next;
    }
  }

  private updateSelectedLevels(nextLevel: BotGrantLevel): void {
    this.selectedLevel = nextLevel;
    this.selectedGrants = this.selectedGrants.map((g: BotGrant): BotGrant => {
      if (g.kind === 'computer') {
        const c: BotGrantComputer = { kind: 'computer', hostId: g.hostId, hostName: g.hostName, level: nextLevel };
        return c;
      }
      if (g.kind === 'project') {
        const p: BotGrantProject = {
          kind: 'project',
          hostId: g.hostId,
          hostName: g.hostName,
          path: g.path,
          name: g.name,
          level: nextLevel,
        };
        return p;
      }
      if (g.kind === 'folder') {
        const f: BotGrantFolder = {
          kind: 'folder',
          hostId: g.hostId,
          hostName: g.hostName,
          path: g.path,
          name: g.name,
          level: nextLevel,
        };
        return f;
      }
      return g;
    });
  }

  private updateSelectedSshLevels(nextLevel: BotSshGrantLevel): void {
    this.selectedSshLevel = nextLevel;
    this.selectedGrants = this.selectedGrants.map((g: BotGrant): BotGrant => {
      if (g.kind === 'ssh') {
        const s: BotGrantSsh = { kind: 'ssh', serverId: g.serverId, name: g.name, level: nextLevel };
        return s;
      }
      return g;
    });
  }

  private async addExtraFolder(): Promise<void> {
    const path = this.extraFolderPath.trim();
    if (path.length === 0 || this.checkingFolder || !this.store.isHostConnected(this.hostId)) return;
    const hostId = this.hostId;
    const target = this.extraHostId;
    this.checkingFolder = true;
    this.folderError = '';
    try {
      const res = await this.store.checkBotFolder(hostId, target, path);
      if (this.closed || this.hostId !== hostId || this.extraHostId !== target ||
        this.extraFolderPath.trim() !== path || !this.store.isHostConnected(hostId)) return;
      if (res.ok) {
        const hostName = this.extraHostId !== null
          ? (this.store.hostById(this.extraHostId)?.name ?? this.extraHostId)
          : (this.store.hostById(this.hostId)?.name ?? this.hostId);
        const grant: BotGrantFolder = {
          kind: 'folder',
          hostId: this.extraHostId,
          hostName,
          path: res.path,
          name: res.name,
          level: this.selectedLevel,
        };
        if (!this.isSelected(grant)) {
          const next = this.selectedGrants.slice();
          next.push(grant);
          this.selectedGrants = next;
        }
        this.extraFolderPath = '';
      } else {
        const denied: BotCheckFolderDenied = res as BotCheckFolderDenied;
        this.folderError = denied.reason;
      }
    } catch (error) {
      this.folderError = friendlyErrorWords(error, this.lang);
    } finally {
      this.checkingFolder = false;
    }
  }

  private commitSelection(): void {
    if (this.closed || !this.store.isHostConnected(this.hostId) || this.selectedGrants.length === 0 ||
      this.selectedGrants.some((grant: BotGrant): boolean => this.isAlreadyGranted(grant))) return;
    // The parent names the Bot, home computer and exact SSH endpoint before accepting execution.
    const hasFull = this.selectedGrants.some((g: BotGrant): boolean => g.kind !== 'ssh' && botGrantIsFullAccess(g));
    if (hasFull) {
      const s = botV2Strings(this.lang);
      const hostId = this.hostId;
      const grants = this.selectedGrants.slice();
      const add = this.onAddGrants;
      showAppAlert(this.getUIContext(), {
        title: s.fullAccessConfirmTitle,
        message: s.fullAccessConfirmBody,
        primaryButton: { value: s.cancel, action: (): void => {} },
        secondaryButton: {
          value: s.grantFullAccessAction,
          fontColor: this.palette.dangerStrong,
          action: (): void => {
            add(grants);
            this.onDismiss();
          },
        },
      }, (): boolean => !this.closed && this.hostId === hostId && this.store.isHostConnected(hostId) &&
        this.selectedGrants.length === grants.length &&
        grants.every((grant: BotGrant, i: number): boolean => grant === this.selectedGrants[i] && !this.isAlreadyGranted(grant)),
        (): void => this.commitSelection());
      return;
    }
    this.onAddGrants(this.selectedGrants);
    this.onDismiss();
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row() {
          Text(botV2Strings(this.lang).addResourceTitle)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        // Segmented switch: Projects & Computers / SSH Servers
        Row({ space: 4 }) {
          Text(botV2Strings(this.lang).projectsAndComputersTab)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(this.activeTab === 'local' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.activeTab === 'local' ? this.palette.ink : this.palette.ink3)
            .padding({ top: 7, bottom: 7 })
            .backgroundColor(this.activeTab === 'local' ? this.palette.card : Color.Transparent)
            .borderRadius(9)
            .onClick((): void => { this.activeTab = 'local'; });

          Text(botV2Strings(this.lang).sshServersTab)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(this.activeTab === 'ssh' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.activeTab === 'ssh' ? this.palette.ink : this.palette.ink3)
            .padding({ top: 7, bottom: 7 })
            .backgroundColor(this.activeTab === 'ssh' ? this.palette.card : Color.Transparent)
            .borderRadius(9)
            .onClick((): void => { this.activeTab = 'ssh'; });
        }
        .width('100%')
        .padding(3)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .margin({ left: 16, right: 16 });

        Scroll() {
          Column({ space: 12 }) {
            if (this.activeTab === 'local') {
              // Permission level chips
              Column({ space: 6 }) {
                Text(botV2Strings(this.lang).permissionLevelLabel)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                BotGrantLevelPicker({
                  selected: this.selectedLevel,
                  palette: this.palette,
                  lang: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  dangerFull: true,
                  radius: 10,
                  onSelect: (lvl: BotGrantLevel): void => this.updateSelectedLevels(lvl),
                });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              // Per-host whole computer + projects
              ForEach(this.hostTargets(), (target: BotHostTarget) => {
                Column({ space: 6 }) {
                  Text(target.name)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');

                  Column({ space: 0 }) {
                    // Whole computer option
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: target.platform === 'win32' ? 'windows' : 'computer', iconSize: 16, tint: this.palette.ink2 });
                      Text(botV2Strings(this.lang).wholeComputerOption)
                        .fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .layoutWeight(1);
                      if (this.isAlreadyGranted({ kind: 'computer', hostId: target.isSelf ? null : target.hostId, hostName: target.name, level: this.selectedLevel })) {
                        Text(botV2Strings(this.lang).alreadyAddedBadge)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      } else if (this.isSelected({ kind: 'computer', hostId: target.isSelf ? null : target.hostId, hostName: target.name, level: this.selectedLevel })) {
                        YuyuIcon({ icon: 'check-circle', iconSize: 17, tint: this.palette.control });
                      }
                    }
                    .width('100%')
                    .padding({ left: 13, right: 13, top: 11, bottom: 11 })
                    .onClick((): void => {
                      const g: BotGrantComputer = {
                        kind: 'computer',
                        hostId: target.isSelf ? null : target.hostId,
                        hostName: target.name,
                        level: this.selectedLevel,
                      };
                      if (!this.isAlreadyGranted(g)) this.toggleGrant(g);
                    });

                    ForEach(target.projects, (proj: BotHostProject) => {
                      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 39 });
                      Row({ space: 10 }) {
                        YuyuIcon({ icon: 'folder', iconSize: 16, tint: this.palette.folder });
                        Column({ space: 1 }) {
                          Text(proj.name)
                            .fontSize(scaledFont(14, this.store.textSizeIndex))
                            .fontColor(this.palette.ink)
                            .maxLines(1);
                          Text(proj.path)
                            .fontSize(scaledFont(11, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.palette.ink3)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start);

                        if (this.isAlreadyGranted({ kind: 'project', hostId: target.isSelf ? null : target.hostId, hostName: target.name, path: proj.path, name: proj.name, level: this.selectedLevel })) {
                          Text(botV2Strings(this.lang).alreadyAddedBadge)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3);
                        } else if (this.isSelected({ kind: 'project', hostId: target.isSelf ? null : target.hostId, hostName: target.name, path: proj.path, name: proj.name, level: this.selectedLevel })) {
                          YuyuIcon({ icon: 'check-circle', iconSize: 17, tint: this.palette.control });
                        }
                      }
                      .width('100%')
                      .padding({ left: 13, right: 13, top: 10, bottom: 10 })
                      .onClick((): void => {
                        const g: BotGrantProject = {
                          kind: 'project',
                          hostId: target.isSelf ? null : target.hostId,
                          hostName: target.name,
                          path: proj.path,
                          name: proj.name,
                          level: this.selectedLevel,
                        };
                        if (!this.isAlreadyGranted(g)) this.toggleGrant(g);
                      });
                    }, (proj: BotHostProject): string => {
                      const g: BotGrantProject = {
                        kind: 'project',
                        hostId: target.isSelf ? null : target.hostId,
                        hostName: target.name,
                        path: proj.path,
                        name: proj.name,
                        level: this.selectedLevel,
                      };
                      return `pr-${target.hostId ?? 'self'}-${proj.path}-${this.isAlreadyGranted(g) ? 'g' : (this.isSelected(g) ? 's' : 'n')}`;
                    });
                  }
                  .width('100%')
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(14);
                }
                .width('100%');
              }, (target: BotHostTarget): string => `ht-${target.hostId ?? 'self'}`);

              // Extra folder path validator
              Column({ space: 6 }) {
                Text(botV2Strings(this.lang).extraFolderHeader)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Row({ space: 8 }) {
                  TextInput({
                    text: this.extraFolderPath,
                    placeholder: '/path/to/folder',
                  })
                    .placeholderColor(this.palette.faint)
                    .layoutWeight(1)
                    .height(40)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(11)
                    .onChange((v: string): void => {
                      this.extraFolderPath = v;
                      this.folderError = '';
                    });
                  Button(botV2Strings(this.lang).addAction, { type: ButtonType.Normal })
                    .height(40)
                    .padding({ left: 14, right: 14 })
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(11)
                    .enabled(this.store.isHostConnected(this.hostId) && this.extraFolderPath.trim().length > 0 && !this.checkingFolder)
                    .onClick((): void => { void this.addExtraFolder(); });
                }
                .width('100%');

                if (this.folderError.length > 0) {
                  Text(this.folderError)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.danger)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            } else {
              // SSH Servers tab
              Column({ space: 6 }) {
                Text(botV2Strings(this.lang).sshLevelLabel)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Row({ space: 6 }) {
                  ForEach(BOT_SSH_GRANT_LEVELS, (lvl: BotSshGrantLevel) => {
                    Text(sshLevelTitle(lvl, this.lang))
                      .layoutWeight(1)
                      .textAlign(TextAlign.Center)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(this.selectedSshLevel === lvl ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.selectedSshLevel === lvl ? this.palette.primaryInk : this.palette.ink2)
                      .padding({ top: 7, bottom: 7 })
                      .backgroundColor(this.selectedSshLevel === lvl ? this.palette.primaryBg : this.palette.subtle)
                      .borderRadius(10)
                      .onClick((): void => this.updateSelectedSshLevels(lvl));
                  }, (lvl: BotSshGrantLevel): string => lvl);
                }
                .width('100%');
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              if (this.loadingSsh && this.sshServers().length === 0) {
                Row() {
                  TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 15, reduceMotion: this.store.reduceMotion });
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding({ top: 28, bottom: 28 });
              } else if (this.sshServers().length === 0) {
                Text(botV2Strings(this.lang).noManagedSshServers.replace('{host}', this.hostName()))
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .textAlign(TextAlign.Center)
                  .padding({ top: 28, bottom: 28 });
              } else {
                Column({ space: 0 }) {
                  ForEach(this.sshServers(), (srv: ManagedSshServer, idx: number) => {
                    if (idx > 0) {
                      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 39 });
                    }
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'terminal', iconSize: 16, tint: this.palette.ink2 });
                      Column({ space: 1 }) {
                        Row({ space: 6 }) {
                          Text(visibleInlineText(srv.name?.trim() ? srv.name! : srv.alias))
                            .fontSize(scaledFont(14, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink);
                          if (srv.tier === 'production') {
                            Text(sshSessionStrings(this.lang).prodBadge)
                              .fontSize(scaledFont(9.5, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Bold)
                              .fontColor(this.palette.dangerStrong)
                              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                              .backgroundColor(this.palette.dangerTint)
                              .borderRadius(5);
                          }
                        }
                        Text(visibleInlineText(managedSshServerEndpoint(srv)))
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3);
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start);

                      if (this.isAlreadyGranted({ kind: 'ssh', serverId: srv.id, name: srv.alias, level: this.selectedSshLevel })) {
                        Text(botV2Strings(this.lang).alreadyAddedBadge)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      } else if (this.isSelected({ kind: 'ssh', serverId: srv.id, name: srv.alias, level: this.selectedSshLevel })) {
                        YuyuIcon({ icon: 'check-circle', iconSize: 17, tint: this.palette.control });
                      }
                    }
                    .width('100%')
                    .padding({ left: 13, right: 13, top: 11, bottom: 11 })
                    .onClick((): void => {
                      const g: BotGrantSsh = {
                        kind: 'ssh',
                        serverId: srv.id,
                        name: srv.alias,
                        level: this.selectedSshLevel,
                      };
                      if (!this.isAlreadyGranted(g)) this.toggleGrant(g);
                    });
                  }, (srv: ManagedSshServer): string => {
                    const g: BotGrantSsh = { kind: 'ssh', serverId: srv.id, name: srv.alias, level: this.selectedSshLevel };
                    return `ssh-${srv.id}-${srv.name ?? srv.alias}-${managedSshServerEndpoint(srv)}-${this.isAlreadyGranted(g) ? 'g' : (this.isSelected(g) ? 's' : 'n')}`;
                  });
                }
                .width('100%')
                .backgroundColor(this.palette.subtle)
                .borderRadius(14);
              }
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 12 });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 420 });

        Column() {
          Button(
            this.selectedGrants.length > 0
              ? botV2Strings(this.lang).addSelectedResources.replace('{n}', String(this.selectedGrants.length))
              : botV2Strings(this.lang).selectResourcesPrompt,
            { type: ButtonType.Normal },
          )
            .width('100%')
            .height(44)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(13)
            .enabled(this.store.isHostConnected(this.hostId) && this.selectedGrants.length > 0)
            .onClick((): void => this.commitSelection());
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}
