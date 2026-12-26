// Native half-screen `bindSheet` context preview for OverviewDetailPage:
// 3 switchable tabs — Changes Diff (`diff`), Artifacts (`artifact`), and Recent Thread (`thread`) —
// allowing reviewers to inspect supporting evidence without leaving the decision desk.

import type {
  AgentInboxArtifact,
  DiffFile,
  GitChangedFileItem,
  ThreadEntry,
} from '@yuyu/kit';
import { containsArtifactLink, parseMarkdown, summarizeSessionReply } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { overviewStrings } from '../theme/OverviewStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { DiffBlock } from './DiffBlock';
import { MarkdownText } from './MarkdownText';
import { YuyuIcon } from './YuyuIcon';

export type OverviewContextTab = 'diff' | 'artifact' | 'thread';

interface ThreadPreviewBubble {
  id: string;
  isUser: boolean;
  text: string;
}

@Component
export struct OverviewContextSheet {
  @ObjectLink store: AppStore;
  @Prop initialTab: OverviewContextTab = 'diff';
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop inlineDiff: DiffFile | undefined = undefined;
  @Prop artifacts: AgentInboxArtifact[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};
  onOpenArtifact: (hostId: string, artifactId: string, title: string, version: number) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;
  onOpenSession: (sessionId: string) => void = () => {};

  @State activeTab: OverviewContextTab = 'diff';
  @State loadingDiff: boolean = false;
  @State gitFiles: GitChangedFileItem[] = [];
  @State diffLoadedForKey: string = '';

  aboutToAppear(): void {
    this.activeTab = this.initialTab;
    this.ensureDiffLoaded();
  }

  private ensureDiffLoaded(): void {
    if (this.inlineDiff !== undefined) return;
    if (this.hostId.length === 0 || this.projectPath.length === 0) return;
    const key = `${this.hostId}:${this.projectPath}`;
    if (this.diffLoadedForKey === key || this.loadingDiff) return;
    if (!this.store.hostOnline(this.hostId)) return;
    this.loadingDiff = true;
    void this.store.gitChangesDetailed(this.hostId, this.projectPath)
      .then((files: GitChangedFileItem[]): void => {
        this.gitFiles = files;
        this.diffLoadedForKey = key;
      })
      .catch((): void => {
        this.gitFiles = [];
        this.diffLoadedForKey = key;
      })
      .finally((): void => {
        this.loadingDiff = false;
      });
  }

  private recentMessages(): ThreadPreviewBubble[] {
    if (this.sessionId.length === 0) return [];
    const thread = this.store.threads[this.sessionId];
    const out: ThreadPreviewBubble[] = [];
    if (thread !== undefined && thread.entries.length > 0) {
      for (let i = Math.max(0, thread.entries.length - 20); i < thread.entries.length; i++) {
        const entry: ThreadEntry = thread.entries[i];
        if (entry.kind !== 'user' && entry.kind !== 'assistant') continue;
        const rawText = (entry.text ?? '').trim();
        if (rawText.length === 0) continue;
        const cleaned = entry.kind === 'assistant' ? summarizeSessionReply(rawText) : rawText;
        out.push({
          id: entry.id,
          isUser: entry.kind === 'user',
          text: cleaned.length > 0 ? cleaned : rawText,
        });
      }
    }
    if (out.length === 0 && this.hostId.length > 0) {
      const outputs = this.store.sessionOutputsFor(this.hostId, this.sessionId);
      if (outputs?.reply !== undefined && outputs.reply.trim().length > 0) {
        out.push({
          id: 'output-reply',
          isUser: false,
          text: summarizeSessionReply(outputs.reply) || outputs.reply.trim(),
        });
      }
    }
    return out.length > 8 ? out.slice(out.length - 8) : out;
  }

  private statusTint(status: string): string {
    const s = status.toLowerCase();
    if (s === 'added' || s === 'untracked' || s === 'a' || s === '?') return this.palette.ok;
    if (s === 'deleted' || s === 'd') return this.palette.danger;
    return this.palette.warning;
  }

  build() {
    Column({ space: 0 }) {
      // Sheet header
      Row({ space: 10 }) {
        Text(overviewStrings(this.lang).sheetTitle)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(30)
        .height(30)
        .borderRadius(15)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 18, right: 16, top: 14, bottom: 10 })
      .alignItems(VerticalAlign.Center);

      // Segmented tab bar
      Row({ space: 4 }) {
        this.TabChip('diff', overviewStrings(this.lang).sheetTabDiff);
        this.TabChip('artifact', overviewStrings(this.lang).sheetTabArtifact);
        this.TabChip('thread', overviewStrings(this.lang).sheetTabThread);
      }
      .width('100%')
      .padding({ left: 16, right: 16, bottom: 10 });

      Divider().color(this.palette.lineSubtle);

      // Content
      Scroll() {
        Column({ space: 10 }) {
          if (this.activeTab === 'diff') {
            this.DiffTabBody();
          } else if (this.activeTab === 'artifact') {
            this.ArtifactTabBody();
          } else {
            this.ThreadTabBody();
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 28 })
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private TabChip(tab: OverviewContextTab, label: string) {
    Row() {
      Text(label)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(this.activeTab === tab ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.activeTab === tab ? this.palette.ink : this.palette.ink3)
        .maxLines(1);
    }
    .layoutWeight(1)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .borderRadius(10)
    .backgroundColor(this.activeTab === tab ? this.palette.subtle : 'transparent')
    .border({
      width: this.activeTab === tab ? 0.5 : 0,
      color: this.palette.line,
    })
    .onClick((): void => {
      this.activeTab = tab;
      if (tab === 'diff') this.ensureDiffLoaded();
    });
  }

  @Builder
  private DiffTabBody() {
    if (this.inlineDiff !== undefined) {
      DiffBlock({
        diff: this.inlineDiff,
        palette: this.palette,
        textSizeIndex: this.textSizeIndex,
        language: this.lang,
      });
    } else if (this.loadingDiff) {
      Row({ space: 8 }) {
        Text(overviewStrings(this.lang).sheetLoadingDiff)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      .width('100%')
      .padding({ top: 28, bottom: 28 })
      .justifyContent(FlexAlign.Center);
    } else if (this.gitFiles.length > 0) {
      Column({ space: 8 }) {
        ForEach(
          this.gitFiles,
          (file: GitChangedFileItem) => {
            Row({ space: 10 }) {
              Text(file.status.slice(0, 1).toUpperCase())
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.statusTint(file.status))
                .width(18)
                .textAlign(TextAlign.Center);

              Text(file.path)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);

              Row({ space: 5 }) {
                if (file.insertions > 0) {
                  Text(`+${file.insertions}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ok);
                }
                if (file.deletions > 0) {
                  Text(`−${file.deletions}`)
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.danger);
                }
              }
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.lineSubtle })
            .alignItems(VerticalAlign.Center);
          },
          (file: GitChangedFileItem): string => `${file.status}:${file.path}`,
        );
      }
      .width('100%');
    } else {
      Column({ space: 8 }) {
        YuyuIcon({ icon: 'git-compare', iconSize: 22, tint: this.palette.faint });
        Text(overviewStrings(this.lang).sheetNoDiff)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
      }
      .width('100%')
      .padding({ top: 36, bottom: 36 })
      .alignItems(HorizontalAlign.Center);
    }
  }

  @Builder
  private ArtifactTabBody() {
    if (this.artifacts.length === 0) {
      Column({ space: 8 }) {
        YuyuIcon({ icon: 'doc', iconSize: 22, tint: this.palette.faint });
        Text(overviewStrings(this.lang).sheetNoArtifact)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
      }
      .width('100%')
      .padding({ top: 36, bottom: 36 })
      .alignItems(HorizontalAlign.Center);
    } else {
      Column({ space: 8 }) {
        ForEach(
          this.artifacts,
          (art: AgentInboxArtifact) => {
            Row({ space: 10 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'doc', iconSize: 16, tint: this.palette.control });
              }
              .width(34)
              .height(34)
              .borderRadius(10)
              .backgroundColor(this.palette.controlTint);

              Column({ space: 2 }) {
                Text(art.title)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(art.kind !== undefined && art.kind.length > 0 ? art.kind : overviewStrings(this.lang).sheetOpenFullViewer)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.lineSubtle })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => {
              this.onClose();
              this.onOpenArtifact(this.hostId, art.id, art.title, art.version ?? 1);
            });
          },
          (art: AgentInboxArtifact): string => art.id,
        );
      }
      .width('100%');
    }
  }

  @Builder
  private ThreadTabBody() {
    this.ThreadMessagesList(this.recentMessages());
  }

  @Builder
  private ThreadMessagesList(messages: ThreadPreviewBubble[]) {
    if (messages.length === 0) {
      Column({ space: 10 }) {
        YuyuIcon({ icon: 'chat', iconSize: 22, tint: this.palette.faint });
        Text(overviewStrings(this.lang).sheetNoThread)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .textAlign(TextAlign.Center);
        if (this.sessionId.length > 0) {
          Text(overviewStrings(this.lang).detailOpenSession)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 14, right: 14, top: 7, bottom: 7 })
            .borderRadius(999)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              this.onClose();
              this.onOpenSession(this.sessionId);
            });
        }
      }
      .width('100%')
      .padding({ top: 36, bottom: 36 })
      .alignItems(HorizontalAlign.Center);
    } else {
      Column({ space: 8 }) {
        ForEach(
          messages,
          (msg: ThreadPreviewBubble) => {
            Column({ space: 4 }) {
              Text(msg.isUser ? overviewStrings(this.lang).sheetYou : overviewStrings(this.lang).sheetAgent)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(msg.isUser ? this.palette.control : this.palette.ink3);
              if (containsArtifactLink(msg.text)) {
                MarkdownText({
                  blocks: parseMarkdown(msg.text),
                  palette: this.palette,
                  language: this.lang,
                  textSizeIndex: this.textSizeIndex,
                  isDark: this.isDark,
                  onOpenArtifactLink: (rawUrl: string): void => {
                    this.onClose();
                    if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl);
                  },
                });
              } else {
                Text(msg.text)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .lineHeight(scaledFont(19.5, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .maxLines(8)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .borderRadius(12)
            .backgroundColor(msg.isUser ? this.palette.controlTint : this.palette.subtle)
            .border({ width: 0.5, color: this.palette.lineSubtle })
            .alignItems(HorizontalAlign.Start);
          },
          (msg: ThreadPreviewBubble): string => msg.id,
        );
      }
      .width('100%');
    }
  }
}
