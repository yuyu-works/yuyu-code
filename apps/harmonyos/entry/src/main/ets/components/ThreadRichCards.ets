// Rich thread entry cards completing 1:1 iOS parity for Pillar 1:
// - ThreadArtifactCard (`artifact` entry: live/deleted/erased standing, stacked update preview, Open/Restore)
// - ThreadGitLine (`git` entry: branch, commit with 7-char OID copy pill, push, pull_request)
// - ThreadSessionMessageCard (`session_message` / `FromSession`: SubagentInstructions, ReportLine, QuotedMessage)
// - ThreadCarriedRefsView (`ref` / carried `audio`, `video`, `link` with SiteIconBadge, `image`, surface pills)

import { pasteboard } from '@kit.BasicServicesKit';
import {
  canonicalMediaFileKey,
  mediaCarriedSourceKey,
  mediaDisplayName,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  ArtifactThreadEntry,
  CarriedContentRef,
  GitEntryCommit,
  GitThreadEntry,
  MarkdownBlock,
  MediaItem,
  ThreadEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThreadRefDirectory } from '../state/ThreadRefDirectory';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { MarkdownText } from './MarkdownText';
import { AudioClipView } from './MediaViewerSheet';
import { SiteIconBadge } from './SiteIconBadge';
import { InlineVideoCard } from './ThreadMediaCards';
import { showAppToast } from './ToastOverlay';

function daysLeftInTrash(deletedAt: number | undefined): number {
  if (deletedAt === undefined || deletedAt <= 0) return 30;
  const elapsed = Math.max(0, Date.now() - deletedAt);
  const thirtyDays = 30 * 86_400_000;
  return Math.max(1, Math.ceil((thirtyDays - elapsed) / 86_400_000));
}

function artifactAccentColor(kind: string, dark: boolean): string {
  if (kind === 'document') return dark ? '#7FA9F2' : '#2F6BD1';
  if (kind === 'slides') return dark ? '#F2A066' : '#C65A14';
  if (kind === 'sheet') return dark ? '#52B788' : '#2F855A';
  if (kind === 'canvas') return dark ? '#A88BEB' : '#7653C9';
  return dark ? '#6CC0D2' : '#2D6E7E';
}

// MARK: - ThreadArtifactCard (`artifact` entry)

@Component
export struct ThreadArtifactCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop entry: ArtifactThreadEntry;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State private restoring: boolean = false;
  onOpenArtifact: (artifact: ArtifactSummary) => void = () => {};

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private liveArtifact(): ArtifactSummary | undefined {
    return this.store.artifacts.find((a: ArtifactSummary): boolean =>
      a.hostId === this.hostId && a.id === this.entry.artifactId);
  }

  private deletedArtifact(): ArtifactSummary | undefined {
    return this.store.deletedArtifacts.find((a: ArtifactSummary): boolean =>
      a.hostId === this.hostId && a.id === this.entry.artifactId);
  }

  private standing(): 'live' | 'deleted' | 'erased' {
    if (this.liveArtifact() !== undefined) return 'live';
    if (this.deletedArtifact() !== undefined) return 'deleted';
    return 'erased';
  }

  private subtitle(): string {
    const st = this.standing();
    if (st === 'erased') {
      return this.zh() ? '已永久删除' : 'Deleted permanently';
    }
    if (st === 'deleted') {
      const days = daysLeftInTrash(this.deletedArtifact()?.deletedAt);
      return this.zh() ? `已删除 · 剩余 ${days} 天` : `Deleted · ${days} days left`;
    }
    const art = this.liveArtifact();
    const parts: string[] = [];
    if (this.entry.action === 'create' && art !== undefined) {
      const kindWord = art.kind === 'document'
        ? (this.zh() ? '文档' : 'Document')
        : art.kind === 'slides'
          ? (this.zh() ? '幻灯片' : 'Slides')
          : art.kind === 'sheet'
            ? (this.zh() ? '表格' : 'Sheet')
            : art.kind === 'canvas'
              ? (this.zh() ? '画布' : 'Canvas')
              : (this.zh() ? '页面' : 'Page');
      parts.push(kindWord);
    }
    if (this.entry.action === 'create') parts.push(this.zh() ? '已创建' : 'Created');
    else if (this.entry.action === 'restore') parts.push(this.zh() ? '已恢复' : 'Restored');
    else if (this.entry.action === 'delete') parts.push(this.zh() ? '已删除' : 'Deleted');
    else parts.push(this.zh() ? '已更新' : 'Updated');

    const ver = this.entry.version ?? art?.version;
    if (ver !== undefined && ver > 0) {
      if (this.entry.action === 'update' && this.entry.writes >= 1 && ver - this.entry.writes >= 1) {
        parts.push(`v${ver - this.entry.writes} → v${ver}`);
      } else {
        parts.push(`v${ver}`);
      }
    }
    return parts.join(' · ');
  }

  private async handleRestore(): Promise<void> {
    const del = this.deletedArtifact();
    if (del === undefined || this.restoring) return;
    this.restoring = true;
    try {
      await this.store.changeArtifact(del, 'undelete');
      showAppToast(this.zh() ? '已恢复产物' : 'Artifact restored');
    } catch {
      showAppToast(this.zh() ? '恢复失败' : 'Could not restore');
    } finally {
      this.restoring = false;
    }
  }

  private synthSummary(): ArtifactSummary {
    const live = this.liveArtifact();
    if (live !== undefined) return live;
    const del = this.deletedArtifact();
    if (del !== undefined) return del;
    return {
      id: this.entry.artifactId,
      title: this.entry.title,
      hostId: this.hostId,
      hostName: this.store.hosts.find((h): boolean => h.id === this.hostId)?.name ?? '',
      kind: 'page',
      version: this.entry.version ?? 1,
      project: '',
      sessionId: '',
      writing: false,
      updatedAt: Date.now(),
    };
  }

  private isWritingNow(): boolean {
    return this.liveArtifact()?.writing === true;
  }

  private artifactKind(): string {
    return this.liveArtifact()?.kind ?? this.deletedArtifact()?.kind ?? 'page';
  }

  private artifactKindBadge(): string {
    const k = this.artifactKind();
    if (k === 'document') return this.zh() ? '文档' : 'Document';
    if (k === 'slides') return this.zh() ? '幻灯片' : 'Slides';
    if (k === 'canvas') return this.zh() ? '画布' : 'Canvas';
    return this.zh() ? '页面' : 'Page';
  }

  @Builder
  private ArtifactContextMenu() {
    Menu() {
      if (this.standing() === 'live') {
        MenuItem({ content: this.zh() ? '打开' : 'Open' })
          .onClick((): void => this.onOpenArtifact(this.synthSummary()));
        MenuItem({ content: sessionStrings(this.language).artifactShare })
          .onClick((): void => {
            const title = this.liveArtifact()?.title ?? this.entry.title;
            const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, title);
            void pasteboard.getSystemPasteboard().setData(data);
            showAppToast(this.zh() ? '已复制产物标题' : 'Copied artifact title');
          });
      } else if (this.standing() === 'deleted') {
        MenuItem({ content: sessionStrings(this.language).artifactRestore })
          .onClick((): void => { void this.handleRestore(); });
      }
    }
  }

  build() {
    Row({ space: 12 }) {
      // 74 x 54 miniature artifact preview tile (typed geometry for page / canvas / document / slides)
      Stack({ alignContent: Alignment.Center }) {
        if (this.entry.action === 'update' || this.entry.action === 'restore') {
          Column()
            .width(56)
            .height(40)
            .borderRadius(6)
            .backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.line })
            .rotate({ angle: -5 });
        }
        if (this.artifactKind() === 'canvas') {
          Row({ space: 4 }) {
            Column()
              .width(22)
              .height(26)
              .borderRadius(4)
              .backgroundColor(this.palette.card)
              .border({ width: 0.6, color: artifactAccentColor('canvas', this.isDark) });
            Column({ space: 3 }) {
              Column().width(22).height(11).borderRadius(3).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
              Column().width(22).height(11).borderRadius(3).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line });
            }
          }
          .width(58)
          .height(42)
          .padding(4)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .borderRadius(6)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.6, color: this.palette.line });
        } else if (this.artifactKind() === 'slides') {
          Column({ space: 4 }) {
            Row()
              .width('70%')
              .height(6)
              .borderRadius(3)
              .backgroundColor(artifactAccentColor('slides', this.isDark));
            Row({ space: 4 }) {
              Column().width(20).height(14).borderRadius(3).backgroundColor(this.palette.subtle);
              Column({ space: 3 }) {
                Row().width(18).height(3).borderRadius(1.5).backgroundColor(this.palette.lineStrong);
                Row().width(14).height(3).borderRadius(1.5).backgroundColor(this.palette.line);
              }.alignItems(HorizontalAlign.Start);
            }
          }
          .width(58)
          .height(42)
          .padding(6)
          .alignItems(HorizontalAlign.Start)
          .justifyContent(FlexAlign.Center)
          .borderRadius(6)
          .backgroundColor(this.palette.card)
          .border({ width: 0.6, color: this.palette.line });
        } else {
          Column({ space: 4 }) {
            Row()
              .width(this.artifactKind() === 'document' ? '68%' : '55%')
              .height(5)
              .borderRadius(3)
              .backgroundColor(artifactAccentColor(this.artifactKind(), this.isDark));
            Row().width('90%').height(3.5).borderRadius(2).backgroundColor(this.palette.lineStrong);
            Row().width(this.artifactKind() === 'document' ? '82%' : '70%').height(3.5).borderRadius(2).backgroundColor(this.palette.line);
          }
          .width(58)
          .height(42)
          .padding(7)
          .alignItems(HorizontalAlign.Start)
          .justifyContent(FlexAlign.Center)
          .borderRadius(6)
          .backgroundColor(this.palette.card)
          .border({ width: 0.6, color: this.palette.line });
        }
      }
      .width(74)
      .height(54)
      .borderRadius(8)
      .backgroundColor(this.palette.subtle)
      .opacity(this.standing() === 'live' ? 1 : 0.55);

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(this.liveArtifact()?.title ?? this.deletedArtifact()?.title ?? this.entry.title)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.standing() === 'live' ? this.palette.ink : this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          Text(this.artifactKindBadge())
            .fontSize(scaledFont(10.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(artifactAccentColor(this.artifactKind(), this.isDark))
            .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
            .borderRadius(999)
            .backgroundColor(this.palette.subtle);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.isWritingNow()) {
          Row({ space: 6 }) {
            // The turn's own line under the thread is the one that moves.
            YuyuIcon({ icon: 'edit', iconSize: 12, tint: this.palette.control });
            Text(sessionStrings(this.language).artifactWriting)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .alignItems(VerticalAlign.Center);
        } else {
          Text(this.subtitle())
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.standing() === 'live') {
        Button(this.zh() ? '打开' : 'Open')
          .height(30)
          .fontSize(12.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint)
          .borderRadius(10)
          .onClick((): void => this.onOpenArtifact(this.synthSummary()));
      } else if (this.standing() === 'deleted') {
        Button(this.zh() ? '恢复' : 'Restore')
          .height(30)
          .fontSize(12.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .enabled(!this.restoring)
          .onClick((): void => { void this.handleRestore(); });
      }
    }
    .width('100%')
    .padding(10)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({
      width: this.isWritingNow() ? 1.2 : 0.6,
      color: this.isWritingNow() ? this.palette.control : this.palette.line,
    })
    .alignItems(VerticalAlign.Center)
    .bindContextMenu(this.ArtifactContextMenu(), ResponseType.LongPress)
    .onClick((): void => {
      if (this.standing() !== 'erased') {
        this.onOpenArtifact(this.synthSummary());
      }
    });
  }
}

// MARK: - ThreadGitLine (`git` entry)

@Component
export struct ThreadGitLine {
  @Prop entry: GitThreadEntry;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenPullRequestUrl?: (url: string) => void;

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private copyOid(oid: string): void {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, oid);
    void pasteboard.getSystemPasteboard().setData(data);
    showAppToast(this.zh() ? '已复制提交 ID' : 'Commit ID copied', 'copy');
  }

  private prNumberFromUrl(url: string): string {
    const match = /\/pull\/(\d+)/.exec(url);
    return match !== null ? `#${match[1]}` : url;
  }

  build() {
    Column({ space: 4 }) {
      if (this.entry.event === 'branch') {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'branch', iconSize: 13, tint: this.palette.ink3 });
          Text(this.zh() ? '已切换到' : 'Switched to')
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.threadMuted);
          Text(this.entry.branch ?? '')
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(6)
            .backgroundColor(this.palette.subtle);
        }
        .alignItems(VerticalAlign.Center);
      } else if (this.entry.event === 'commit') {
        ForEach(this.entry.commits ?? [], (commit: GitEntryCommit, idx: number) => {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'branch', iconSize: 13, tint: this.palette.ink3 });
            Text(this.zh() ? '已提交' : 'Committed')
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
            Text(commit.oid.slice(0, 7))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.control)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => this.copyOid(commit.oid));
            Text(commit.subject)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.threadText)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }, (c: GitEntryCommit, idx: number): string => `${idx}:${c.oid}`);
        if ((this.entry.more ?? 0) > 0) {
          Text(this.zh() ? `以及另外 ${this.entry.more} 个提交` : `and ${this.entry.more} more commits`)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .padding({ left: 20 });
        }
      } else if (this.entry.event === 'push') {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'upload', iconSize: 13, tint: this.palette.ink3 });
          Text(this.zh()
            ? `已推送 ${this.entry.count ?? 1} 个提交到`
            : `Pushed ${this.entry.count ?? 1} ${(this.entry.count ?? 1) === 1 ? 'commit' : 'commits'} to`)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.threadMuted);
          Text(this.entry.upstream ?? 'origin')
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(6)
            .backgroundColor(this.palette.subtle);
        }
        .alignItems(VerticalAlign.Center);
      } else if (this.entry.event === 'pull_request') {
        Column({ space: 4 }) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'pr', iconSize: 13, tint: this.palette.success });
            Text(this.zh() ? '已创建 Pull Request' : 'Opened pull request')
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
          }
          .alignItems(VerticalAlign.Center);
          if ((this.entry.url ?? '').length > 0) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'pr', iconSize: 14, tint: this.palette.success });
              Text(this.prNumberFromUrl(this.entry.url ?? ''))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.control)
                .decoration({ type: TextDecorationType.Underline, color: this.palette.control });
              Text(this.entry.url ?? '')
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .padding({ left: 18, top: 4, bottom: 4, right: 10 })
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => {
              const targetUrl = this.entry.url ?? '';
              if (this.onOpenPullRequestUrl !== undefined) {
                this.onOpenPullRequestUrl(targetUrl);
              } else if (targetUrl.length > 0) {
                askLinkConfirmation(targetUrl);
              }
            });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ top: 2, bottom: 2 });
  }
}

// MARK: - ThreadSessionMessageCard (`session_message` / `FromSession`: ReportLine & QuotedMessage)

@Component
export struct ThreadSessionMessageCard {
  @Prop entry: ThreadEntry;
  @Prop markdown: MarkdownBlock[] = [];
  @Prop botPromptTitle: string = '';
  @Prop isSubagentSession: boolean = false;
  @Prop parentAgentName: string = '';
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onOpenSession?: (fullSessionId: string) => void;
  onOpenLocalLink?: (rawTarget: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;
  threadRefs?: ThreadRefDirectory;

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private fullSenderId(): string {
    const raw = this.entry.fromSessionId ?? '';
    if (raw.length === 0 || raw === 'external') return '';
    return raw.includes('/') ? raw : (this.hostId.length > 0 ? `${this.hostId}/${raw}` : raw);
  }

  private headerTitle(): string {
    if (this.botPromptTitle.length > 0) return this.botPromptTitle;
    if (this.isSubagentSession) {
      return this.zh()
        ? `来自 ${this.parentAgentName || '父会话'} 的指令`
        : `Instructions from ${this.parentAgentName || 'parent session'}`;
    }
    if (this.entry.kettu === true) return this.zh() ? '鱼鱼 Code' : 'Yuyu Code';
    return this.entry.fromSessionTitle || this.entry.fromSessionId || (this.zh() ? '其他会话' : 'Another session');
  }

  private reportEndPhrase(): string {
    const ended = this.entry.fromSessionEnded;
    if (ended === undefined) return '';
    const reason = ended.stopReason;
    const verb = reason === 'end_turn' || reason === 'completed'
      ? (this.zh() ? '已完成' : 'finished')
      : reason === 'cancelled'
        ? (this.zh() ? '已停止' : 'was stopped')
        : reason === undefined || reason === 'error'
          ? (this.zh() ? '失败' : 'failed')
          : (this.zh() ? '已停止' : 'stopped');
    const title = this.entry.fromSessionTitle ? ` · ${this.entry.fromSessionTitle}` : '';
    return `${ended.agent} ${verb}${title}`;
  }

  build() {
    if (this.entry.fromSessionEnded !== undefined) {
      Row({ space: 6 }) {
        YuyuIcon({
          icon: this.entry.fromSessionEnded.stopReason === 'end_turn' || this.entry.fromSessionEnded.stopReason === 'completed'
            ? 'check-circle'
            : (this.entry.fromSessionEnded.stopReason === undefined || this.entry.fromSessionEnded.stopReason === 'error'
              ? 'alert'
              : 'stop-circle'),
          iconSize: 14,
          tint: this.entry.fromSessionEnded.stopReason === 'end_turn' || this.entry.fromSessionEnded.stopReason === 'completed'
            ? this.palette.ok
            : (this.entry.fromSessionEnded.stopReason === undefined || this.entry.fromSessionEnded.stopReason === 'error'
              ? this.palette.danger
              : this.palette.faint),
        });
        Text(this.reportEndPhrase())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.threadMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 4, bottom: 4 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        const target = this.fullSenderId();
        if (target.length > 0 && this.onOpenSession !== undefined) {
          this.onOpenSession(target);
        }
      });
    } else if (this.isSubagentSession) {
      Column({ space: 6 }) {
        Row({ space: 6 }) {
          YuyuIcon({
            icon: this.entry.kettu === true ? 'sparkles' : 'reply',
            iconSize: 13,
            tint: this.palette.ink3,
          });
          Text(this.headerTitle())
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        MarkdownText({
          blocks: this.markdown,
          palette: this.palette,
          language: this.language,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onOpenLocalLink: this.onOpenLocalLink,
          onOpenArtifactLink: this.onOpenArtifactLink,
          threadRefs: this.threadRefs,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .borderRadius(14)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(HorizontalAlign.Start);
    } else {
      Column() {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            YuyuIcon({
              icon: this.botPromptTitle.length > 0 || this.entry.fromBot !== undefined
                ? 'bot'
                : (this.entry.kettu === true ? 'sparkles' : 'reply'),
              iconSize: 13,
              tint: this.palette.ink3,
            });
            Text(this.headerTitle())
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            if (this.fullSenderId().length > 0 && this.entry.kettu !== true) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            const target = this.fullSenderId();
            if (target.length > 0 && this.entry.kettu !== true && this.onOpenSession !== undefined) {
              this.onOpenSession(target);
            }
          });

          MarkdownText({
            blocks: this.markdown,
            palette: this.palette,
            language: this.language,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
            onOpenLocalLink: this.onOpenLocalLink,
            onOpenArtifactLink: this.onOpenArtifactLink,
            threadRefs: this.threadRefs,
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(14)
        .backgroundColor(this.palette.subtle)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .padding({ left: 59 })
      .alignItems(HorizontalAlign.End);
    }
  }
}

// MARK: - ThreadCarriedRefsView (`ref` & carried audio/video/link/image chips)

@Component
export struct ThreadCarriedRefsView {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop sessionId: string = '';
  @Prop projectPath: string = '';
  @Prop refs: CarriedContentRef[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenMedia: (item: MediaItem) => void = () => {};

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private hostOfLink(uri: string): string {
    const m = /^https?:\/\/([^/?#]+)/i.exec(uri);
    return m !== null ? m[1] : uri;
  }

  private resolvedImageSource(ref: CarriedContentRef): string {
    const _rev = this.store.sessionBlobsRevision;
    void _rev;
    if (ref.data !== undefined && ref.data.length > 0) {
      const mime = ref.mimeType ?? 'image/png';
      return ref.data.startsWith('data:') ? ref.data : `data:${mime};base64,${ref.data}`;
    }
    if (ref.blob !== undefined && ref.blob.length > 0 && this.sessionId.length > 0) {
      return this.store.sessionBlobUrl(this.sessionId, ref.blob) ?? '';
    }
    return '';
  }

  private buildCarriedMediaItem(ref: CarriedContentRef): MediaItem {
    const name = ref.name ?? (ref.kind === 'video' ? 'video.mp4' : 'image.png');
    const mime = ref.mimeType ?? (ref.kind === 'video' ? 'video/mp4' : 'image/png');
    const dataUrl = ref.data !== undefined ? `data:${mime};base64,${ref.data}` : undefined;
    return {
      sourceKey: mediaCarriedSourceKey(ref.key),
      canonicalKey: canonicalMediaFileKey(ref.key, this.projectPath),
      sourceKind: ref.blob !== undefined ? 'blob' : 'carried',
      mediaKind: ref.kind === 'video' ? 'video' : 'image',
      name: mediaDisplayName(name),
      sessionId: this.sessionId,
      blobHash: ref.blob,
      mimeType: mime,
      dataUrl,
      carriedKey: ref.key,
      size: ref.size,
    };
  }

  build() {
    Column({ space: 6 }) {
      ForEach(this.refs, (ref: CarriedContentRef) => {
        if (ref.kind === 'link' && ref.uri !== undefined) {
          Row({ space: 8 }) {
            SiteIconBadge({ url: ref.uri, iconSize: 15, tint: this.palette.ink3 });
            Column({ space: 1 }) {
              Text(ref.name ?? ref.uri)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(this.hostOfLink(ref.uri))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            if (ref.uri !== undefined) askLinkConfirmation(ref.uri);
          });
        } else if (ref.kind === 'audio' && ref.data !== undefined) {
          AudioClipView({
            store: this.store,
            hostId: this.hostId,
            projectPath: this.projectPath,
            sessionId: this.sessionId,
            carriedBase64: ref.data,
            mimeType: ref.mimeType ?? 'audio/mpeg',
            displayName: ref.name ?? (this.zh() ? '语音片段' : 'Audio clip'),
            palette: this.palette,
            zh: this.zh(),
          });
        } else if (ref.kind === 'video') {
          InlineVideoCard({
            store: this.store,
            hostId: this.hostId,
            sessionId: this.sessionId,
            projectPath: this.projectPath,
            cacheKey: ref.key,
            displayName: ref.name ?? (this.zh() ? '视频' : 'Video'),
            mimeType: ref.mimeType ?? 'video/mp4',
            inlineData: ref.data ?? '',
            fileSize: ref.size ?? 0,
            palette: this.palette,
            lang: this.language,
            textSizeIndex: this.textSizeIndex,
            onOpenFullscreen: (): void => this.onOpenMedia(this.buildCarriedMediaItem(ref)),
          });
        } else if (ref.kind === 'image') {
          if (this.resolvedImageSource(ref).length > 0) {
            Image(this.resolvedImageSource(ref))
              .constraintSize({ maxHeight: 240 })
              .objectFit(ImageFit.Contain)
              .borderRadius(10)
              .onClick((): void => this.onOpenMedia(this.buildCarriedMediaItem(ref)));
          } else if (ref.blob !== undefined && ref.blob.length > 0) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'camera', iconSize: 13, tint: this.palette.ink3 });
              Text(ref.name ?? (this.zh() ? '正在加载图片…' : 'Loading image…'))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.threadMuted);
            }
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .onAppear((): void => {
              if (ref.blob !== undefined && this.sessionId.length > 0) {
                this.store.ensureSessionBlob(this.sessionId, ref.blob);
              }
            });
          }
        } else if (ref.kind === 'terminal' || ref.kind === 'device' || ref.kind === 'page' || ref.kind === 'plugin') {
          Row({ space: 6 }) {
            YuyuIcon({
              icon: ref.kind === 'terminal' ? 'terminal' : ref.kind === 'device' ? 'phone' : ref.kind === 'page' ? 'globe' : 'plug',
              iconSize: 13,
              tint: this.palette.ink2,
            });
            Text(ref.name ?? ref.id ?? ref.kind)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);
        } else if (ref.kind === 'unsupported') {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'info', iconSize: 13, tint: this.palette.ink3 });
            Text(ref.label ?? ref.name ?? (this.zh() ? '附件' : 'Attachment'))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);
        }
      }, (ref: CarriedContentRef): string => ref.key);
    }
    .alignItems(HorizontalAlign.Start);
  }
}
