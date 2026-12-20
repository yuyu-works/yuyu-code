// Inline `@` mention popup for project files, browser tabs (@page:<shortId>),
// session terminals/devices, and plugin mention sources (1:1 with iOS MentionList.swift).

import {
  browserTabDisplayName,
  browserTabMatches,
  browserTabMention,
  browserTabMentionToken,
  browserTabSubtitle,
} from '@yuyu/kit';
import type { ContentRefItem, SessionBrowserTab } from '@yuyu/kit';
import type { HostMobileDevice, HostTerminalInfo, PluginMentionItem, PluginRefSource } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

export interface PluginMentionGroupResult {
  pluginId: string;
  pluginTitle: string;
  sourceName: string;
  sourceTitle: string;
  items: PluginMentionItem[];
}

export interface MentionPickPayload {
  replacement: string;
  ref?: ContentRefItem;
  projectFilePath?: string;
}

@Component
export struct MentionList {
  @Prop query: string = '';
  @Prop files: string[] = [];
  @Prop browserTabs: SessionBrowserTab[] = [];
  @Prop terminals: HostTerminalInfo[] = [];
  @Prop devices: HostMobileDevice[] = [];
  @Prop pluginGroups: PluginMentionGroupResult[] = [];
  @Prop searching: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onPick: (payload: MentionPickPayload) => void = () => {};

  private matchedTabs(): SessionBrowserTab[] {
    return this.browserTabs.filter((tab: SessionBrowserTab): boolean => browserTabMatches(tab, this.query)).slice(0, 8);
  }

  private matchedTerminals(): HostTerminalInfo[] {
    const q = this.query.trim().toLowerCase();
    return this.terminals.filter((term: HostTerminalInfo): boolean => {
      if (q.length === 0) return true;
      const label = (term.givenName || term.title || term.shell).toLowerCase();
      return label.includes(q) || 'terminal'.includes(q);
    }).slice(0, 6);
  }

  private matchedDevices(): HostMobileDevice[] {
    const q = this.query.trim().toLowerCase();
    return this.devices.filter((dev: HostMobileDevice): boolean => {
      if (q.length === 0) return true;
      return dev.name.toLowerCase().includes(q) || dev.platform.toLowerCase().includes(q) || 'device'.includes(q);
    }).slice(0, 6);
  }

  private matchedFiles(): string[] {
    const q = this.query.trim().toLowerCase();
    const out: string[] = [];
    for (let i = 0; i < this.files.length && out.length < 18; i++) {
      const f = this.files[i];
      if (q.length === 0 || f.toLowerCase().includes(q)) {
        out.push(f);
      }
    }
    return out;
  }

  private hasAnyResults(): boolean {
    if (this.matchedTabs().length > 0) return true;
    if (this.matchedTerminals().length > 0) return true;
    if (this.matchedDevices().length > 0) return true;
    if (this.matchedFiles().length > 0) return true;
    for (let i = 0; i < this.pluginGroups.length; i++) {
      if (this.pluginGroups[i].items.length > 0) return true;
    }
    return false;
  }

  private fileBaseName(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash >= 0 ? path.slice(slash + 1) : path;
  }

  private fileFolder(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash >= 0 ? path.slice(0, slash) : '';
  }

  private sanitizeWord(raw: string): string {
    const cleaned = raw.trim().replace(/\s+/g, '-');
    return cleaned.length > 0 ? cleaned : 'item';
  }

  @Builder
  private SectionTitle(title: string) {
    Text(title)
      .fontSize(scaledFont(11.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink3)
      .width('100%')
      .padding({ left: 10, right: 10, top: 8, bottom: 4 });
  }

  build() {
    Column({ space: 0 }) {
      if (!this.hasAnyResults() && !this.searching) {
        Text(sessionStrings(this.language).mentionEmpty)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
          .textAlign(TextAlign.Center)
          .padding(14);
      } else {
        Scroll() {
          Column({ space: 2 }) {
            if (this.matchedTabs().length > 0) {
              this.SectionTitle(sessionStrings(this.language).mentionBrowserTabsHeader);
              ForEach(this.matchedTabs(), (tab: SessionBrowserTab) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'browser', iconSize: 16, tint: tab.active ? this.palette.control : this.palette.ink2 });
                  Column({ space: 1 }) {
                    Text(browserTabDisplayName(tab))
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if ((browserTabSubtitle(tab) ?? '').length > 0) {
                      Text(browserTabSubtitle(tab) ?? '')
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                  Text(browserTabMentionToken(tab))
                    .fontSize(scaledFont(11, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.faint);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .borderRadius(10)
                .onClick((): void => {
                  this.onPick({
                    replacement: browserTabMention(tab),
                    ref: {
                      kind: 'page',
                      id: tab.id,
                      name: browserTabDisplayName(tab),
                      token: browserTabMentionToken(tab),
                    },
                  });
                });
              }, (tab: SessionBrowserTab): string => tab.id);
            }

            if (this.matchedTerminals().length > 0 || this.matchedDevices().length > 0) {
              this.SectionTitle(sessionStrings(this.language).mentionInSessionHeader);
              ForEach(this.matchedTerminals(), (term: HostTerminalInfo) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'terminal', iconSize: 16, tint: term.busy ? this.palette.fox : this.palette.ink2 });
                  Text(term.givenName || term.title || term.shell)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .borderRadius(10)
                .onClick((): void => {
                  const name = term.givenName || term.title || term.shell;
                  const word = this.sanitizeWord(name);
                  this.onPick({
                    replacement: word,
                    ref: { kind: 'terminal', id: term.id, name, token: `@${word}` },
                  });
                });
              }, (term: HostTerminalInfo): string => term.id);

              ForEach(this.matchedDevices(), (dev: HostMobileDevice) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'phone', iconSize: 16, tint: this.palette.ink2 });
                  Column({ space: 1 }) {
                    Text(dev.name)
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(1);
                    Text(dev.platform)
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .borderRadius(10)
                .onClick((): void => {
                  const word = this.sanitizeWord(dev.name);
                  this.onPick({
                    replacement: word,
                    ref: { kind: 'device', id: dev.id, name: dev.name, token: `@${word}` },
                  });
                });
              }, (dev: HostMobileDevice): string => dev.id);
            }

            if (this.matchedFiles().length > 0) {
              this.SectionTitle(sessionStrings(this.language).mentionFilesHeader);
              ForEach(this.matchedFiles(), (filePath: string) => {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'file', iconSize: 15, tint: this.palette.ink3 });
                  Column({ space: 1 }) {
                    Text(this.fileBaseName(filePath))
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (this.fileFolder(filePath).length > 0) {
                      Text(this.fileFolder(filePath))
                        .fontSize(scaledFont(11, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.faint)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                .borderRadius(10)
                .onClick((): void => {
                  this.onPick({
                    replacement: filePath,
                    projectFilePath: filePath,
                  });
                });
              }, (filePath: string): string => filePath);
            }

            ForEach(this.pluginGroups, (group: PluginMentionGroupResult) => {
              if (group.items.length > 0) {
                this.SectionTitle(`${group.pluginTitle} · ${group.sourceTitle}`);
                ForEach(group.items, (item: PluginMentionItem) => {
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'plug', iconSize: 15, tint: this.palette.control });
                    Column({ space: 1 }) {
                      Text(item.title)
                        .fontSize(scaledFont(13.5, this.textSizeIndex))
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                      if (item.subtitle !== undefined && item.subtitle.length > 0) {
                        Text(item.subtitle)
                          .fontSize(scaledFont(11.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);
                    if (item.end !== undefined && item.end.length > 0) {
                      Text(item.end)
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                  }
                  .width('100%')
                  .padding({ left: 10, right: 10, top: 7, bottom: 7 })
                  .borderRadius(10)
                  .onClick((): void => {
                    const word = this.sanitizeWord(item.word || item.id || item.title);
                    this.onPick({
                      replacement: word,
                      ref: {
                        kind: 'plugin',
                        id: item.id,
                        name: item.title,
                        token: `@${word}`,
                        pluginId: group.pluginId,
                        source: group.sourceName,
                        word,
                      },
                    });
                  });
                }, (item: PluginMentionItem): string => `${group.pluginId}:${group.sourceName}:${item.id}`);
              }
            }, (group: PluginMentionGroupResult): string => `${group.pluginId}:${group.sourceName}:${group.items.length}`);

            if (this.searching) {
              Row({ space: 8 }) {
                TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 14 });
                Text(sessionStrings(this.language).mentionSearching)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding({ top: 6, bottom: 8 });
            }
          }
          .width('100%')
          .padding({ left: 4, right: 4, top: 4, bottom: 6 });
        }
        .width('100%')
        .constraintSize({ maxHeight: 224 })
        .scrollBar(BarState.Off);
      }
    }
    .width('100%')
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 14, color: '#20000000', offsetY: -3 })
    .clip(true);
  }
}

export function flattenPluginSources(sources: PluginRefSource[]): PluginRefSource[] {
  return sources.filter((src: PluginRefSource): boolean => src.mentions.length > 0);
}
