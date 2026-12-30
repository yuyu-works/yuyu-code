// Managed projects picker sheet — 1:1 port of Kettu for iOS BotProjectsSheet.swift.

import {
  botTargetDisplayName,
  compactBotPath,
  isBotRequestWorking,
  normalizeBotHostId,
} from '@yuyu/kit';
import type {
  BotAuthorizedHost,
  BotAuthorizedProject,
  BotChanges,
  BotHostProject,
  BotHostTarget,
  BotRequest,
  BotTargetRef,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botPlural, botStrings } from '../theme/BotStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotMiniTag } from './BotBadges';
import { YuyuButton } from './YuyuControls';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark } from './ProjectIconMark';

interface ComputerSection {
  id: string;
  hostId: string | null;
  name: string;
  online: boolean;
  isSelf: boolean;
  projects: BotHostProject[];
}

function targetKey(hostId: string | null, projectPath: string): string {
  return `${hostId ?? '__self__'}::${projectPath}`;
}

@Component
export struct BotProjectsSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView | undefined = undefined;
  @Prop draftSelected: BotTargetRef[] = [];
  @Prop allowMention: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State anyProject: boolean = true;
  @State selectedKeys: string[] = [];
  @State hydratedAll: boolean = false;
  @State saving: boolean = false;
  @State errorMessage: string = '';
  onClose: () => void = () => {};
  onApplyDraft: (targets: BotTargetRef[]) => void = () => {};
  onMentionProject: (projectName: string) => void = () => {};

  aboutToAppear(): void {
    const live = this.liveBot();
    if (live !== undefined) {
      if (live.authorizedHosts !== undefined) {
        const keys: string[] = [];
        for (const entry of live.authorizedHosts) {
          if (entry.projectMode !== 'selected_projects') continue;
          const normHost = normalizeBotHostId(entry.hostId, this.hostId);
          for (const p of entry.projects) {
            const k = targetKey(normHost, p.path);
            if (!keys.includes(k)) keys.push(k);
          }
        }
        this.anyProject = false;
        this.selectedKeys = keys;
      } else {
        this.anyProject = live.targets.length === 0 && live.targetMode !== 'selected';
        this.selectedKeys = live.targets.map((ref: BotTargetRef): string =>
          targetKey(normalizeBotHostId(ref.hostId, this.hostId), ref.projectPath));
      }
    } else {
      this.anyProject = this.draftSelected.length === 0;
      this.selectedKeys = this.draftSelected.map((ref: BotTargetRef): string =>
        targetKey(normalizeBotHostId(ref.hostId, this.hostId), ref.projectPath));
    }
    void this.loadTargets();
  }

  private async loadTargets(): Promise<void> {
    if (this.store.isHostConnected(this.hostId)) {
      await this.store.refreshBotTargets(this.hostId);
    }
    this.hydrateAllProjectsIfNeeded();
  }

  private liveBot(): BotView | undefined {
    if (this.bot === undefined) return undefined;
    return this.store.botById(this.hostId, this.bot.id) ?? this.bot;
  }

  private sections(): ComputerSection[] {
    const host = this.store.hostById(this.hostId);
    const discovered: BotHostTarget[] = host !== undefined ? this.store.discoveredTargetsForHost(host) : [];
    const result: ComputerSection[] = [];
    for (const target of discovered) {
      const normalizedHostId = target.isSelf ? null : normalizeBotHostId(target.hostId, this.hostId);
      const id = normalizedHostId ?? '__self__';
      result.push({
        id,
        hostId: normalizedHostId,
        name: target.name.length > 0 ? target.name : (host?.name ?? this.hostId),
        online: target.online,
        isSelf: normalizedHostId === null,
        projects: target.projects.slice(),
      });
    }
    const initialRefs: BotTargetRef[] = this.liveBot()?.targets ?? this.draftSelected;
    for (const ref of initialRefs) {
      const normHost = normalizeBotHostId(ref.hostId, this.hostId);
      const secId = normHost ?? '__self__';
      const idx = result.findIndex((s: ComputerSection): boolean => s.id === secId);
      if (idx >= 0 && !result[idx].projects.some((p: BotHostProject): boolean => p.path === ref.projectPath)) {
        result[idx].projects.push({ path: ref.projectPath, name: botTargetDisplayName(ref) });
      }
    }
    return result;
  }

  private hydrateAllProjectsIfNeeded(): void {
    const live = this.liveBot();
    if (this.hydratedAll || live === undefined || live.authorizedHosts === undefined) return;
    this.hydratedAll = true;
    const allIds = new Set<string>();
    for (const entry of live.authorizedHosts) {
      if (entry.projectMode === 'all_projects') {
        allIds.add(normalizeBotHostId(entry.hostId, this.hostId) ?? '__self__');
      }
    }
    if (allIds.size === 0) return;
    const secs = this.sections();
    if (secs.length > 0 && secs.every((s: ComputerSection): boolean => allIds.has(s.id))) {
      this.anyProject = true;
      return;
    }
    const next = this.selectedKeys.slice();
    for (const sec of secs) {
      if (!allIds.has(sec.id)) continue;
      for (const proj of sec.projects) {
        const k = targetKey(sec.hostId, proj.path);
        if (!next.includes(k)) next.push(k);
      }
    }
    this.selectedKeys = next;
  }

  private headerSubtitle(): string {
    const secs = this.sections();
    const hostsText = botPlural(secs.length, 'computer', 'computers', this.lang, '台电脑');
    if (this.anyProject) {
      return `${botStrings(this.lang).anyProjectOnDemand} · ${hostsText}`;
    }
    const countLabel = this.lang === 'zh-CN' ? `已选 ${this.selectedKeys.length} 项` : `${this.selectedKeys.length} selected`;
    return `${countLabel} · ${hostsText}`;
  }

  private saveButtonTitle(): string {
    const s = botStrings(this.lang);
    const live = this.bot !== undefined;
    if (this.anyProject) return live ? s.saveScopeAny : s.useAnyProject;
    const projects = botPlural(this.selectedKeys.length, 'project', 'projects', this.lang, '个项目');
    if (live) {
      return this.lang === 'zh-CN' ? `保存范围（${projects}）` : `Save scope (${projects})`;
    }
    return this.lang === 'zh-CN' ? `完成（${projects}）` : `Done (${projects})`;
  }

  private activeProjectCount(hostId: string | null, projectPath: string): number {
    const live = this.liveBot();
    if (live === undefined) return 0;
    let count = 0;
    for (const req of this.store.requestsForBot(this.hostId, live.id)) {
      if (req.archivedAt !== undefined || !isBotRequestWorking(req.status) || req.projectPath !== projectPath) continue;
      const isHome = hostId === null && (req.targetHostId === null || req.targetHostId === undefined || req.targetHostId === this.hostId);
      const isPeer = hostId !== null && req.targetHostId === hostId;
      if (isHome || isPeer) count += 1;
    }
    return count;
  }

  private toggleProject(key: string): void {
    if (this.anyProject) {
      this.anyProject = false;
      this.selectedKeys = [key];
      return;
    }
    if (this.selectedKeys.includes(key)) {
      this.selectedKeys = this.selectedKeys.filter((k: string): boolean => k !== key);
    } else {
      this.selectedKeys = this.selectedKeys.concat([key]);
    }
  }

  private toggleAll(section: ComputerSection, selectAll: boolean): void {
    const keys = section.projects.map((p: BotHostProject): string => targetKey(section.hostId, p.path));
    if (selectAll) {
      this.anyProject = false;
      const set = new Set<string>(this.selectedKeys);
      for (const k of keys) set.add(k);
      this.selectedKeys = Array.from(set);
    } else {
      const remove = new Set<string>(keys);
      this.selectedKeys = this.selectedKeys.filter((k: string): boolean => !remove.has(k));
    }
  }

  private resolvedTargets(): BotTargetRef[] {
    if (this.anyProject) return [];
    const nameMap = new Map<string, string>();
    const hostMap = new Map<string, string | null>();
    const pathMap = new Map<string, string>();
    for (const sec of this.sections()) {
      for (const p of sec.projects) {
        const k = targetKey(sec.hostId, p.path);
        nameMap.set(k, p.name);
        hostMap.set(k, sec.hostId);
        pathMap.set(k, p.path);
      }
    }
    return this.selectedKeys.slice().sort().map((k: string): BotTargetRef => {
      const idx = k.indexOf('::');
      const rawHost = idx >= 0 ? k.substring(0, idx) : '__self__';
      const path = pathMap.get(k) ?? (idx >= 0 ? k.substring(idx + 2) : k);
      const hostId = hostMap.has(k) ? hostMap.get(k) : (rawHost === '__self__' ? null : rawHost);
      return { hostId, projectPath: path, projectName: nameMap.get(k) };
    });
  }

  private resolvedAuthorizedHosts(): BotAuthorizedHost[] {
    const secs = this.sections();
    if (this.anyProject) {
      return secs.map((sec: ComputerSection): BotAuthorizedHost => ({
        hostId: sec.hostId,
        hostName: sec.name,
        projectMode: 'all_projects',
        projects: [],
      }));
    }
    const result: BotAuthorizedHost[] = [];
    for (const sec of secs) {
      const picked = sec.projects.filter((p: BotHostProject): boolean =>
        this.selectedKeys.includes(targetKey(sec.hostId, p.path)));
      if (picked.length === 0) continue;
      const allSelected = sec.projects.length > 0 && picked.length === sec.projects.length;
      result.push({
        hostId: sec.hostId,
        hostName: sec.name,
        projectMode: allSelected ? 'all_projects' : 'selected_projects',
        projects: allSelected ? [] : picked.map((p: BotHostProject): BotAuthorizedProject => ({ path: p.path, name: p.name })),
      });
    }
    return result;
  }

  private async save(): Promise<void> {
    const targets = this.resolvedTargets();
    const live = this.liveBot();
    if (live === undefined) {
      this.onApplyDraft(targets);
      this.onClose();
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    const changes: BotChanges = live.authorizedHosts !== undefined
      ? { authorizedHosts: this.resolvedAuthorizedHosts() }
      : { targets };
    try {
      await this.store.updateBot(this.hostId, live.id, changes);
      this.onClose();
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      // Header
      Row({ space: 11 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'folder', iconSize: 18, tint: this.palette.folder });
        }
        .width(38)
        .height(38)
        .borderRadius(11)
        .backgroundColor(this.palette.subtle);

        Column({ space: 1.5 }) {
          Text(botStrings(this.lang).managedProjects)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.headerSubtitle())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(32)
        .height(32)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.lang === 'zh-CN' ? '关闭' : 'Close')
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      Scroll() {
        Column({ space: 0 }) {
          // Any project on demand card
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(botStrings(this.lang).anyProjectOnDemand)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(botStrings(this.lang).anyProjectOnDemandBody)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            Toggle({ type: ToggleType.Switch, isOn: this.anyProject })
              .selectedColor(this.palette.switchOn)
              .onChange((isOn: boolean): void => {
                this.anyProject = isOn;
              });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .backgroundColor(this.palette.card)
          .borderRadius(18)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16, top: 2 });

          ForEach(this.sections(), (section: ComputerSection) => {
            Column({ space: 0 }) {
              // Section header
              Row({ space: 6 }) {
                Text(section.name)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${section.online ? botStrings(this.lang).online : botStrings(this.lang).offline} · ${section.projects.filter((p: BotHostProject): boolean => !this.anyProject && this.selectedKeys.includes(targetKey(section.hostId, p.path))).length}/${section.projects.length}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
                Blank();
                if (section.projects.length > 0) {
                  Text(section.projects.every((p: BotHostProject): boolean => !this.anyProject && this.selectedKeys.includes(targetKey(section.hostId, p.path)))
                    ? botStrings(this.lang).clear : botStrings(this.lang).selectAll)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk)
                    .onClick((): void => {
                      const allSel = !this.anyProject && section.projects.every((p: BotHostProject): boolean =>
                        this.selectedKeys.includes(targetKey(section.hostId, p.path)));
                      this.toggleAll(section, !allSel);
                    });
                }
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 16, bottom: 6 });

              if (section.projects.length === 0) {
                Text(botStrings(this.lang).noProjectsOnComputer)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 14, bottom: 14 })
                  .backgroundColor(this.palette.card)
                  .borderRadius(18)
                  .border({ width: 0.5, color: this.palette.line })
                  .margin({ left: 16, right: 16 });
              } else {
                Column({ space: 0 }) {
                  ForEach(section.projects, (project: BotHostProject, idx: number) => {
                    if (idx > 0) {
                      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 47 });
                    }
                    Row({ space: 11 }) {
                      Row({ space: 11 }) {
                        // Checkbox
                        Stack({ alignContent: Alignment.Center }) {
                          if (!this.anyProject && this.selectedKeys.includes(targetKey(section.hostId, project.path))) {
                            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
                          }
                        }
                        .width(22)
                        .height(22)
                        .borderRadius(7)
                        .backgroundColor(!this.anyProject && this.selectedKeys.includes(targetKey(section.hostId, project.path))
                          ? this.palette.control : Color.Transparent)
                        .border(!this.anyProject && this.selectedKeys.includes(targetKey(section.hostId, project.path))
                          ? { width: 0 } : { width: 1.5, color: this.palette.lineStrong });

                        Column({ space: 2 }) {
                          Row({ space: 6 }) {
                            ProjectIconMark({
                              icon: this.store.projectIconFor(section.hostId ?? this.hostId, project.path),
                              markSize: 14,
                              fallbackKind: 'folder',
                              repo: this.store.projectIsRepo(section.hostId ?? this.hostId, project.path),
                              defaultIconTint: this.palette.folder,
                              palette: this.palette,
                            });
                            Text(project.name)
                              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .flexShrink(1);
                            if (this.activeProjectCount(section.hostId, project.path) > 0) {
                              BotMiniTag({
                                text: this.lang === 'zh-CN'
                                  ? `${this.activeProjectCount(section.hostId, project.path)} 进行中`
                                  : `${this.activeProjectCount(section.hostId, project.path)} active`,
                                palette: this.palette,
                                textSizeIndex: this.store.textSizeIndex,
                              });
                            }
                          }
                          Text(compactBotPath(project.path))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start);
                      }
                      .layoutWeight(1)
                      .onClick((): void => this.toggleProject(targetKey(section.hostId, project.path)));

                      if (this.allowMention) {
                        Stack({ alignContent: Alignment.Center }) {
                          YuyuIcon({ icon: 'at', iconSize: 13, tint: this.palette.ink2 });
                        }
                        .width(30)
                        .height(30)
                        .borderRadius(9)
                        .backgroundColor(this.palette.subtle)
                        .onClick((): void => {
                          this.onMentionProject(project.name);
                          this.onClose();
                        });
                      }
                    }
                    .width('100%')
                    .constraintSize({ minHeight: 56 })
                    .padding({ left: 14, right: 14, top: 10, bottom: 10 });
                  }, (p: BotHostProject): string => `${section.id}::${p.path}`);
                }
                .backgroundColor(this.palette.card)
                .borderRadius(18)
                .border({ width: 0.5, color: this.palette.line })
                .margin({ left: 16, right: 16 });
              }
            }
            .width('100%');
          }, (s: ComputerSection): string => s.id);

          if (this.errorMessage.length > 0) {
            Text(this.errorMessage)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .padding({ left: 20, right: 20, top: 12 })
              .width('100%');
          }
        }
        .padding({ bottom: 24 });
      }
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Divider().color(this.palette.line).strokeWidth(0.5);
      Column() {
        YuyuButton({
          text: this.saving ? '...' : this.saveButtonTitle(),
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          enabledState: !this.saving && (this.bot === undefined || this.store.isHostConnected(this.hostId)),
          onTap: (): void => { void this.save(); },
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
