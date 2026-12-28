// Import existing agent CLI sessions into a project, ported 1:1 from Kettu for iOS ImportSessionsSheet.swift:
// 3-column agent cards, checkboxes, warm prompt cache countdown, terminal-held "Fork a copy",
// Select all/none, pagination ("Show older sessions"), and floating Liquid Glass import button.

import type { ImportableSession } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent } from '../state/LiveSessions';
import { resolveCacheExpiry } from '../state/PromptCacheModel';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

function formatCacheRemaining(expiresAtMs: number | undefined, lang: AppLanguage): string {
  if (expiresAtMs === undefined || expiresAtMs <= Date.now()) return '';
  const mins = Math.max(1, Math.ceil((expiresAtMs - Date.now()) / 60000));
  return projectStrings(lang).cacheMinLeft.replace('{min}', String(mins));
}

function formatImportDate(item: ImportableSession, lang: AppLanguage): string {
  const ts = item.updatedTime ?? (item.updatedAt !== undefined ? Date.parse(item.updatedAt) : NaN);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return lang === 'zh-CN' ? '刚刚' : 'just now';
  if (diffMin < 60) return lang === 'zh-CN' ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return lang === 'zh-CN' ? `${hrs} 小时前` : `${hrs}h ago`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

@Component
export struct ImportSessionsSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop projectName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State selectedAgentId: string = '';
  @State items: ImportableSession[] = [];
  @State nextCursor: string = '';
  @State selectedIds: string[] = [];
  @State loading: boolean = false;
  @State loadingMore: boolean = false;
  @State importing: boolean = false;
  @State errorMessage: string = '';
  onDismiss: () => void = () => {};
  onImported: (sessionId: string | null, count: number) => void = () => {};

  aboutToAppear(): void {
    const agents = this.supportedAgents();
    if (agents.length > 0) {
      this.selectedAgentId = agents[0].id;
      void this.loadPage(false);
    }
  }

  private supportedAgents(): LiveAgent[] {
    const all = this.store.hostAgentsByHost[this.hostId] ?? [];
    return all.filter((a: LiveAgent): boolean => a.capabilities?.listSessions === true);
  }

  private cacheExpiresAtMs(item: ImportableSession): number | undefined {
    const expiry = resolveCacheExpiry(this.selectedAgentId, item.cache, null, null);
    return expiry !== null && expiry.expiresAt !== null
      ? this.store.onPhoneClock(this.hostId, expiry.expiresAt) : undefined;
  }

  private selectableItems(): ImportableSession[] {
    return this.items.filter((s: ImportableSession): boolean => !s.imported);
  }

  private isSelected(id: string): boolean {
    return this.selectedIds.includes(id);
  }

  private toggleId(id: string): void {
    if (this.isSelected(id)) {
      this.selectedIds = this.selectedIds.filter((x: string): boolean => x !== id);
    } else {
      this.selectedIds = this.selectedIds.concat([id]);
    }
  }

  private selectAll(): void {
    this.selectedIds = this.selectableItems().map((s: ImportableSession): string => s.acpSessionId);
  }

  private selectNone(): void {
    this.selectedIds = [];
  }

  private async pickAgent(agentId: string): Promise<void> {
    if (this.selectedAgentId === agentId) return;
    this.selectedAgentId = agentId;
    this.items = [];
    this.nextCursor = '';
    this.selectedIds = [];
    this.errorMessage = '';
    await this.loadPage(false);
  }

  private async loadPage(append: boolean): Promise<void> {
    if (this.selectedAgentId.length === 0) return;
    if (append) this.loadingMore = true;
    else this.loading = true;
    this.errorMessage = '';
    try {
      const res = await this.store.fetchImportableSessions(
        this.hostId,
        this.selectedAgentId,
        this.projectPath,
        append && this.nextCursor.length > 0 ? this.nextCursor : undefined,
      );
      if (append) {
        const seen = new Set<string>(this.items.map((x: ImportableSession): string => x.acpSessionId));
        const extra = res.sessions.filter((x: ImportableSession): boolean => !seen.has(x.acpSessionId));
        this.items = this.items.concat(extra);
      } else {
        this.items = res.sessions;
      }
      this.nextCursor = res.nextCursor ?? '';
    } catch (error) {
      this.errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.loading = false;
      this.loadingMore = false;
    }
  }

  private async runImport(): Promise<void> {
    if (this.importing || this.selectedIds.length === 0) return;
    this.importing = true;
    this.errorMessage = '';
    let firstId: string | null = null;
    let importedCount = 0;
    const byId = new Map<string, ImportableSession>();
    for (let i = 0; i < this.items.length; i++) {
      byId.set(this.items[i].acpSessionId, this.items[i]);
    }
    try {
      for (let i = 0; i < this.selectedIds.length; i++) {
        const acpId = this.selectedIds[i];
        const row = byId.get(acpId);
        const fork = row?.held === true;
        const created = await this.store.importSession(
          this.hostId,
          this.selectedAgentId,
          this.projectPath,
          acpId,
          fork,
        );
        importedCount++;
        if (firstId === null && created !== null) firstId = created;
      }
      this.onImported(firstId, importedCount);
      this.onDismiss();
    } catch (error) {
      this.errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.importing = false;
    }
  }

  private importButtonLabel(): string {
    const ps = projectStrings(this.lang);
    const n = this.selectedIds.length;
    if (n === 1) return ps.importAction;
    return ps.importNSessions.replace('{n}', String(n));
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.importing) this.onDismiss();
        } });

      Column({ space: 0 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 10 });

        // Header
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(projectStrings(this.lang).importSessionsTitle)
              .fontSize(scaledFont(17, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.projectName)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            if (!this.importing) this.onDismiss();
          });
        }
        .width('100%')
        .padding({ left: 18, right: 16, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        if (this.supportedAgents().length === 0) {
          Column({ space: 8 }) {
            YuyuIcon({ icon: 'download', iconSize: 22, tint: this.palette.faint });
            Text(projectStrings(this.lang).noImportableAgents)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center);
          }
          .width('100%')
          .padding({ left: 24, right: 24, top: 36, bottom: 48 })
          .alignItems(HorizontalAlign.Center);
        } else {
          // 3-column Agent cards
          Grid() {
            ForEach(this.supportedAgents(), (agent: LiveAgent) => {
              GridItem() {
                Row({ space: 7 }) {
                  if (agentMarkMedia(agent.id, this.isDark) !== null) {
                    Image(agentMarkMedia(agent.id, this.isDark) as Resource)
                      .width(16)
                      .height(16)
                      .objectFit(ImageFit.Contain);
                  } else {
                    YuyuIcon({ icon: 'bot', iconSize: 15, tint: this.palette.ink2 });
                  }
                  Text(agent.name)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(this.selectedAgentId === agent.id ? FontWeight.Medium : FontWeight.Regular)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .width('100%')
                .height(38)
                .padding({ left: 10, right: 10 })
                .borderRadius(11)
                .backgroundColor(this.selectedAgentId === agent.id ? this.palette.controlTint : this.palette.subtle)
                .border({
                  width: this.selectedAgentId === agent.id ? 1.2 : 0.5,
                  color: this.selectedAgentId === agent.id ? this.palette.control : this.palette.line,
                })
                .onClick((): void => { void this.pickAgent(agent.id); });
              }
            }, (agent: LiveAgent): string => agent.id);
          }
          .columnsTemplate('1fr 1fr 1fr')
          .columnsGap(8)
          .rowsGap(8)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 10 });

          // Select all / none bar
          if (this.selectableItems().length > 0) {
            Row({ space: 10 }) {
              Text(this.selectedIds.length === this.selectableItems().length
                ? projectStrings(this.lang).selectNone
                : projectStrings(this.lang).selectAllN.replace('{n}', String(this.selectableItems().length)))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .onClick((): void => {
                  if (this.selectedIds.length === this.selectableItems().length) this.selectNone();
                  else this.selectAll();
                });
              Blank();
              if (this.selectedIds.length > 0) {
                Text(`${this.selectedIds.length}`)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .width('100%')
            .padding({ left: 18, right: 18, top: 2, bottom: 8 });
          }

          if (this.errorMessage.length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
              Text(this.errorMessage)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 18, right: 18, bottom: 8 });
          }

          // Sessions list
          Scroll() {
            Column({ space: 6 }) {
              if (this.loading) {
                Row({ space: 10 }) {
                  TurnDots({
                    phase: 'read',
                    color: this.palette.ink3,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Text(projectStrings(this.lang).readingDots)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding({ top: 32, bottom: 32 });
              } else if (this.items.length === 0) {
                Text(projectStrings(this.lang).noSessionsForFolder)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .textAlign(TextAlign.Center)
                  .padding({ top: 32, bottom: 32 });
              } else {
                ForEach(this.items, (item: ImportableSession) => {
                  Row({ space: 10 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      if (item.imported) {
                        YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.faint });
                      } else if (this.isSelected(item.acpSessionId)) {
                        YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
                      }
                    }
                    .width(22)
                    .height(22)
                    .borderRadius(7)
                    .backgroundColor(
                      item.imported
                        ? this.palette.subtle
                        : (this.isSelected(item.acpSessionId) ? this.palette.control : Color.Transparent),
                    )
                    .border({
                      width: item.imported || this.isSelected(item.acpSessionId) ? 0 : 1.5,
                      color: this.palette.lineStrong,
                    });

                    Column({ space: 3 }) {
                      Text(item.title && item.title.length > 0 ? item.title : item.acpSessionId)
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(item.imported ? this.palette.ink3 : this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });

                      Row({ space: 6 }) {
                        if (formatImportDate(item, this.lang).length > 0) {
                          Text(formatImportDate(item, this.lang))
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontColor(this.palette.ink3);
                        }
                        if (item.imported) {
                          Text(projectStrings(this.lang).importedLabel)
                            .fontSize(scaledFont(11.5, this.textSizeIndex))
                            .fontColor(this.palette.faint);
                        } else if (item.held === true) {
                          Text(projectStrings(this.lang).forkACopy)
                            .fontSize(scaledFont(11.5, this.textSizeIndex))
                            .fontColor(this.palette.warning);
                        }
                        if (formatCacheRemaining(this.cacheExpiresAtMs(item), this.lang).length > 0) {
                          Text(formatCacheRemaining(this.cacheExpiresAtMs(item), this.lang))
                            .fontSize(scaledFont(11.5, this.textSizeIndex))
                            .fontColor(this.palette.ok);
                        }
                      }
                      .alignItems(VerticalAlign.Center);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);
                  }
                  .width('100%')
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  .borderRadius(13)
                  .backgroundColor(this.palette.subtle)
                  .opacity(item.imported ? 0.55 : 1)
                  .onClick((): void => {
                    if (!item.imported) this.toggleId(item.acpSessionId);
                  });
                }, (item: ImportableSession): string => `${item.acpSessionId}:${item.imported ? 1 : 0}:${this.isSelected(item.acpSessionId) ? 1 : 0}`);

                if (this.nextCursor.length > 0) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 6 }) {
                      if (this.loadingMore) {
                        TurnDots({
                          phase: 'read',
                          color: this.palette.ink2,
                          dotGridSize: 11,
                          reduceMotion: this.store.reduceMotion,
                        });
                      }
                      Text(projectStrings(this.lang).showOlderSessions)
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontColor(this.palette.control);
                    }
                  }
                  .width('100%')
                  .height(38)
                  .borderRadius(11)
                  .backgroundColor(this.palette.subtle)
                  .enabled(!this.loadingMore)
                  .onClick((): void => { void this.loadPage(true); });
                }
              }
            }
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 14 });
          }
          .scrollBar(BarState.Off)
          .constraintSize({ maxHeight: 340 })
          .width('100%');

          // Floating Liquid Glass footer import button
          Row() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                if (this.importing) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.onFill,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(this.selectedIds.length > 0 ? this.importButtonLabel() : projectStrings(this.lang).importAction)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.onFill);
              }
            }
            .width('100%')
            .height(44)
            .borderRadius(14)
            .backgroundColor(this.palette.control)
            .enabled(!this.importing && this.selectedIds.length > 0)
            .opacity(!this.importing && this.selectedIds.length > 0 ? 1 : 0.45)
            .onClick((): void => { void this.runImport(); });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 10, bottom: 24 + this.bottomInset })
          .border({ width: { top: 0.5 }, color: this.palette.line });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: -6 });
    }
    .width('100%')
    .height('100%');
  }
}
