// Workflow Task document reader with Markdown rendering, version compare diff
// (vN vs vN-1 via diffPlanLines), artifact comment threads, and liquid-glass
// Send back / Approve review bar.
// Ported 1:1 from Kettu for iOS TaskDocumentScreen.swift.

import {
  diffPlanLines,
  parseMarkdown,
  planDiffStats,
} from '@yuyu/kit';
import type {
  ArtifactCommentItem,
  ArtifactCommentThread,
  PlanDiffLine,
  PlanDiffStats,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatRelativeTimestamp,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarkdownText } from '../components/MarkdownText';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';

@Component
export struct TaskDocumentScreen {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop artifactId: string = '';
  @Prop version: number = 1;
  @Prop docTitle: string = '';
  @Prop reviewRoundId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop textSizeIndex: number = 2;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onReviewed?: () => void;
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State markdown: string = '';
  @State prevMarkdown: string | null = null;
  @State loading: boolean = true;
  @State showDiff: boolean = false;
  @State comments: ArtifactCommentThread[] = [];
  @State showComments: boolean = false;
  @State reviewNote: string = '';
  @State submitting: boolean = false;
  @State errorText: string = '';

  aboutToAppear(): void {
    void this.loadAll();
  }

  private async loadAll(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      const text = await this.store.readArtifactDocumentMarkdown(this.hostId, this.artifactId, this.version);
      this.markdown = text ?? '';
      if (this.version > 1) {
        this.prevMarkdown = await this.store.readArtifactDocumentMarkdown(this.hostId, this.artifactId, this.version - 1);
      }
      this.comments = await this.store.fetchArtifactComments(this.hostId, this.artifactId);
    } catch (e) {
      this.errorText = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  private diffLines(): PlanDiffLine[] {
    if (this.prevMarkdown === null) return [];
    return diffPlanLines(this.prevMarkdown, this.markdown);
  }

  private diffStats(): PlanDiffStats {
    return planDiffStats(this.diffLines());
  }

  private openCommentCount(): number {
    let n = 0;
    for (let i = 0; i < this.comments.length; i++) {
      if (!this.comments[i].resolved) n++;
    }
    return n;
  }

  private async submitReview(approve: boolean): Promise<void> {
    if (this.submitting || this.reviewRoundId.length === 0 || this.taskId.length === 0) return;
    this.submitting = true;
    this.errorText = '';
    try {
      const note = this.reviewNote.trim().length > 0 ? this.reviewNote.trim() : undefined;
      await this.store.reviewTaskRound(this.hostId, this.taskId, this.reviewRoundId, approve, note);
      if (this.onReviewed !== undefined) this.onReviewed();
      this.onBack();
    } catch (e) {
      this.errorText = (e as Error).message;
      this.submitting = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Header bar
        Row({ space: 8 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onBack());

          Column({ space: 1 }) {
            Text(this.docTitle.length > 0 ? this.docTitle : this.artifactId)
              .fontSize(15.5)
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${workflowCopy(this.lang).documentVersionLabel}${this.version}`)
              .fontSize(11.5)
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.version > 1 && this.prevMarkdown !== null) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'git-compare', iconSize: 14, tint: this.showDiff ? '#FFFFFF' : this.palette.ink2 });
              Text(workflowCopy(this.lang).documentCompare)
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.showDiff ? '#FFFFFF' : this.palette.ink2);
            }
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.showDiff ? this.palette.control : this.palette.subtle)
            .onClick((): void => { this.showDiff = !this.showDiff; });
          }

          if (this.comments.length > 0) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.showComments ? '#FFFFFF' : this.palette.ink2 });
              Text(String(this.openCommentCount() > 0 ? this.openCommentCount() : this.comments.length))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.showComments ? '#FFFFFF' : this.palette.ink2);
            }
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.showComments ? this.palette.control : this.palette.subtle)
            .onClick((): void => { this.showComments = !this.showComments; });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        if (this.loading) {
          Column({ space: 10 }) {
            TurnDots({ phase: 'read', color: this.palette.fox, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          Scroll() {
            Column({ space: 14 }) {
              if (this.errorText.length > 0) {
                Text(this.errorText)
                  .fontSize(12.5)
                  .fontColor(this.palette.danger)
                  .padding(10)
                  .width('100%')
                  .borderRadius(10)
                  .backgroundColor(this.palette.dangerTint);
              }

              if (this.showComments) {
                this.CommentsSection();
              } else if (this.showDiff && this.prevMarkdown !== null) {
                this.DiffSection();
              } else {
                Column() {
                  MarkdownText({
                    blocks: parseMarkdown(this.markdown),
                    palette: this.palette,
                    language: this.lang,
                    textSizeIndex: this.textSizeIndex,
                    isDark: this.isDark,
                    onOpenArtifactLink: this.onOpenArtifactLink,
                  });
                }
                .width('100%')
                .padding(16)
                .borderRadius(14)
                .backgroundColor(this.palette.planPaper)
                .border({ width: 0.75, color: this.palette.lineSubtle })
                .alignItems(HorizontalAlign.Start);
              }
            }
            .width('100%')
            .padding({
              left: 16,
              right: 16,
              top: 14,
              bottom: this.reviewRoundId.length > 0 ? this.bottomInset + 146 : this.bottomInset + 32,
            })
            .alignItems(HorizontalAlign.Start);
          }
          .align(Alignment.Top)
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      // Liquid-glass bottom review bar when opened from a review gate
      if (this.reviewRoundId.length > 0 && this.taskId.length > 0) {
        this.ReviewBar();
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private DiffSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(`v${this.version - 1} → v${this.version}`)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Text(`+${this.diffStats().added}`)
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.palette.added);
        Text(`-${this.diffStats().removed}`)
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.palette.removed);
      }
      .width('100%');

      if (this.diffStats().added === 0 && this.diffStats().removed === 0) {
        Text(workflowCopy(this.lang).documentNoChanges)
          .fontSize(13)
          .fontColor(this.palette.ink3)
          .padding(14)
          .width('100%')
          .borderRadius(12)
          .backgroundColor(this.palette.card);
      } else {
        Column({ space: 0 }) {
          ForEach(
            this.diffLines(),
            (line: PlanDiffLine, idx: number) => {
              Row({ space: 6 }) {
                Text(line.kind === 'added' ? '+' : (line.kind === 'removed' ? '-' : ' '))
                  .fontSize(12)
                  .fontFamily('monospace')
                  .fontColor(line.kind === 'added'
                    ? this.palette.added
                    : (line.kind === 'removed' ? this.palette.removed : this.palette.faint))
                  .width(12);
                Text(line.text.length > 0 ? line.text : ' ')
                  .fontSize(12)
                  .lineHeight(17)
                  .fontFamily('monospace')
                  .fontColor(line.kind === 'added'
                    ? this.palette.added
                    : (line.kind === 'removed' ? this.palette.removed : this.palette.prose))
                  .layoutWeight(1);
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 2, bottom: 2 })
              .backgroundColor(line.kind === 'added'
                ? this.palette.diffAdd
                : (line.kind === 'removed' ? this.palette.diffDel : Color.Transparent))
              .alignItems(VerticalAlign.Top);
            },
            (line: PlanDiffLine, idx: number): string => `${idx}:${line.kind}:${line.text.slice(0, 20)}`,
          );
        }
        .width('100%')
        .padding({ top: 8, bottom: 8 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private CommentsSection() {
    Column({ space: 10 }) {
      Text(workflowCopy(this.lang).documentCommentsTitle)
        .fontSize(13)
        .fontWeight(600)
        .fontColor(this.palette.ink3);

      ForEach(
        this.comments,
        (thr: ArtifactCommentThread) => {
          Column({ space: 8 }) {
            Row({ space: 6 }) {
              Text(thr.resolved ? workflowCopy(this.lang).documentResolved : workflowCopy(this.lang).documentOpenComments)
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(thr.resolved ? this.palette.ok : this.palette.fox)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(thr.resolved ? this.palette.successTint : this.palette.attTint);
            }

            if (thr.anchorText.length > 0) {
              Text(`“${thr.anchorText}”`)
                .fontSize(12.5)
                .fontStyle(FontStyle.Italic)
                .fontColor(this.palette.ink2)
                .width('100%')
                .padding({ left: 9, right: 9, top: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);
            }

            ForEach(
              thr.comments,
              (cm: ArtifactCommentItem) => {
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(cm.byAgent ? 'Agent' : (this.lang === 'zh-CN' ? '你' : 'You'))
                      .fontSize(12)
                      .fontWeight(600)
                      .fontColor(this.palette.ink);
                    if (cm.createdAt > 0) {
                      Text(formatRelativeTimestamp(cm.createdAt, this.lang))
                        .fontSize(11)
                        .fontColor(this.palette.faint);
                    }
                  }
                  Text(cm.body)
                    .fontSize(13)
                    .lineHeight(18)
                    .fontColor(this.palette.prose);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              },
              (cm: ArtifactCommentItem): string => cm.id,
            );
          }
          .width('100%')
          .padding(13)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .alignItems(HorizontalAlign.Start);
        },
        (thr: ArtifactCommentThread): string => thr.id,
      );

      // Hide "Send to" footer while the document is actively under review (`reviewRoundId` non-empty).
      if (this.reviewRoundId.length === 0 && this.openCommentCount() > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'send-up', iconSize: 14, tint: this.palette.control });
          Text(this.openCommentCount() === 1
            ? workflowCopy(this.lang).commentsSendOne
            : workflowCopy(this.lang).commentsSendMany.replace('{n}', String(this.openCommentCount())))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .borderRadius(11)
        .backgroundColor(this.palette.controlTint)
        .alignItems(VerticalAlign.Center);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private ReviewBar() {
    Column() {
      Column({ space: 8 }) {
        TextInput({ text: this.reviewNote, placeholder: workflowCopy(this.lang).reviewNotePlaceholder })
          .fontSize(13.5)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onChange((val: string): void => { this.reviewNote = val; });

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).reviewSendBack)
              .fontSize(13.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .enabled(!this.submitting)
          .onClick((): void => { void this.submitReview(false); });

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.submitting) {
                TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 12 });
              }
              Text(workflowCopy(this.lang).reviewApprove)
                .fontSize(13.5)
                .fontWeight(600)
                .fontColor('#FFFFFF');
            }
          }
          .height(38)
          .layoutWeight(1.3)
          .borderRadius(11)
          .backgroundColor(this.palette.control)
          .enabled(!this.submitting)
          .onClick((): void => { void this.submitReview(true); });
        }
        .width('100%');
      }
      .width('100%')
      .padding(12)
      .borderRadius(18)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.card,
      })
      .border({ width: 0.75, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#18000000', offsetY: 4 })
      .clip(true);
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 });
  }
}
