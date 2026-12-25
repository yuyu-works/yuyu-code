// Side chat sheet ported 1:1 from Kettu for iOS (SideChatSheet.swift):
// asks questions beside the session without entering its main conversation.

import { pasteboard } from '@kit.BasicServicesKit';
import type { SideChatAgent, SideChatEntry, SideChatView } from '@yuyu/kit';
import { parseMarkdown } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { MarkdownText } from './MarkdownText';
import { showAppToast } from './ToastOverlay';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

@Component
export struct SideChatSheet {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @State private draft: string = '';
  @State private agents: SideChatAgent[] = [];
  @State private pickedAgentId: string = '';
  @State private choseAgent: boolean = false;
  @State private cleared: boolean = false;
  @State private copiedId: string = '';
  @State private pendingRev: number = 0;
  private scroller: Scroller = new Scroller();
  private clearTimer: number = -1;
  private copyTimer: number = -1;
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onClose: () => void = () => {};
  onQuoteToComposer: (text: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToAppear(): void {
    void this.loadSideAgents();
  }

  aboutToDisappear(): void {
    clearTimeout(this.clearTimer);
    clearTimeout(this.copyTimer);
    this.pending.dispose();
  }

  private isActionPending(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isPending(key);
  }

  private isActionSpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private async loadSideAgents(): Promise<void> {
    if (this.chat()?.route !== 'none') return;
    const list = await this.store.sideAgents(this.sessionId);
    this.agents = list;
    if (this.pickedAgentId.length === 0 && list.length > 0) {
      this.pickedAgentId = list[0].agentId;
    }
  }

  private chat(): SideChatView | undefined {
    return this.store.activeThread.sessionId === this.sessionId ? this.store.activeThread.sideChat : undefined;
  }

  private entries(): SideChatEntry[] {
    return this.chat()?.entries ?? [];
  }

  private isAnswering(): boolean {
    const list = this.entries();
    return list.length > 0 && list[list.length - 1].status === 'answering';
  }

  private isOtherRoute(): boolean {
    return this.chat()?.route === 'none';
  }

  private effectiveAgentId(): string {
    if (this.isOtherRoute()) {
      return this.pickedAgentId || this.chat()?.answerAgent || '';
    }
    return this.store.activeThread.agentId || this.store.activeSummary?.agentId || '';
  }

  private agentName(id: string): string {
    const hostId = this.store.activeSummary?.hostId ?? this.sessionId.split('/')[0];
    const fromSide = this.agents.find((a: SideChatAgent): boolean => a.agentId === id);
    if (fromSide !== undefined && fromSide.name.length > 0) return fromSide.name;
    return this.store.agentNameForHost(hostId, id);
  }

  private needsAgentPick(): boolean {
    const c = this.chat();
    return this.isOtherRoute() && !this.choseAgent && this.entries().length === 0 &&
      (c?.answerAgent === undefined || c.answerAgent.length === 0);
  }

  private sendQuestion(): void {
    const question = this.draft.trim();
    if (question.length === 0 || this.isAnswering() || this.isActionPending('ask')) return;
    const agentArg = this.isOtherRoute() ? (this.pickedAgentId || this.chat()?.answerAgent) : undefined;
    const prevDraft = this.draft;
    this.draft = '';
    this.cleared = false;
    void this.pending.run(
      'ask',
      async (): Promise<void> => {
        const ok = await this.store.sideAsk(this.sessionId, question, undefined, agentArg);
        if (!ok) throw new Error('action_failed');
        setTimeout((): void => this.scroller.scrollEdge(Edge.Bottom), 60);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          if (this.draft.trim().length === 0) {
            this.draft = prevDraft;
          }
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private handleStopSide(): void {
    if (this.isActionPending('stop')) return;
    void this.pending.run(
      'stop',
      async (): Promise<void> => {
        const ok = await this.store.sideStop(this.sessionId);
        if (!ok) throw new Error('action_failed');
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private handleClear(): void {
    if (this.isAnswering() || this.isActionPending('clear')) return;
    void this.pending.run(
      'clear',
      async (): Promise<void> => {
        const ok = await this.store.sideClear(this.sessionId, false);
        if (!ok) throw new Error('action_failed');
        this.cleared = true;
        clearTimeout(this.clearTimer);
        this.clearTimer = setTimeout((): void => { this.cleared = false; }, 6000);
      },
      {
        groupKey: 'clear',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private handleUndoClear(): void {
    if (this.isActionPending('undoClear')) return;
    clearTimeout(this.clearTimer);
    void this.pending.run(
      'undoClear',
      async (): Promise<void> => {
        const ok = await this.store.sideClear(this.sessionId, true);
        if (!ok) throw new Error('action_failed');
        this.cleared = false;
      },
      {
        groupKey: 'clear',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.strings.language), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private copyAnswer(entry: SideChatEntry): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, entry.answer);
      void pasteboard.getSystemPasteboard().setData(data);
      this.copiedId = entry.id;
      clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout((): void => { this.copiedId = ''; }, 1600);
    } catch { /* ignore */ }
  }

  build() {
    Column({ space: 0 }) {
      // Header
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'side-chat', iconSize: 20, tint: this.palette.control });
        Column({ space: 1 }) {
          Text(sessionStrings(this.strings.language).sideChat)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(this.isOtherRoute()
            ? sessionStrings(this.strings.language).sideChatOtherSub
            : sessionStrings(this.strings.language).sideChatSub)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.cleared) {
          Button() {
            Row({ space: 5 }) {
              if (this.isActionSpinning('undoClear')) {
                TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(sessionStrings(this.strings.language).sideChatUndo)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink);
            }
          }
          .height(30)
          .backgroundColor(this.palette.subtle)
          .borderRadius(15)
          .padding({ left: 12, right: 12 })
          .enabled(!this.isActionPending('undoClear'))
          .opacity(this.isActionPending('undoClear') && !this.isActionSpinning('undoClear') ? 0.55 : 1)
          .onClick((): void => this.handleUndoClear());
        } else if (this.entries().length > 0) {
          Button() {
            Row({ space: 5 }) {
              if (this.isActionSpinning('clear')) {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(sessionStrings(this.strings.language).sideChatClear)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
          .height(30)
          .backgroundColor(this.palette.subtle)
          .borderRadius(15)
          .padding({ left: 12, right: 12 })
          .enabled(!this.isAnswering() && !this.isActionPending('clear'))
          .opacity(this.isAnswering() || (this.isActionPending('clear') && !this.isActionSpinning('clear')) ? 0.45 : 1)
          .onClick((): void => this.handleClear());
        }

        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 });
        }
        .width(32)
        .height(32)
        .justifyContent(FlexAlign.Center)
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .accessibilityText(sessionStrings(this.strings.language).closeLabel)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 18, right: 14, top: 18, bottom: 12 })
      .alignItems(VerticalAlign.Center);

      if (this.needsAgentPick()) {
        this.AgentPickerBody();
      } else {
        Scroll(this.scroller) {
          Column({ space: 12 }) {
            if (this.entries().length === 0) {
              this.IntroBody();
            } else {
              ForEach(this.entries(), (entry: SideChatEntry) => {
                this.SideEntryView(entry);
              }, (entry: SideChatEntry): string => `${entry.id}:${entry.status}:${entry.answer.length}`);
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 18, right: 18, top: 4, bottom: 14 });
        }
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .layoutWeight(1)
        .width('100%');

        // Bottom input bar
        Row({ space: 8 }) {
          TextInput({
            text: this.draft,
            placeholder: this.entries().length === 0
              ? sessionStrings(this.strings.language).sideChatAskPlaceholder
              : sessionStrings(this.strings.language).sideChatFollowUpPlaceholder,
          })
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .height(38)
            .enterKeyType(EnterKeyType.Send)
            .onChange((val: string): void => { this.draft = val; })
            .onSubmit((): void => { void this.sendQuestion(); });

          if (this.isAnswering()) {
            Row() {
              if (this.isActionSpinning('stop')) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 14, reduceMotion: this.store.reduceMotion });
              } else {
                YuyuIcon({ icon: 'stop', iconSize: 16, tint: this.palette.onFill });
              }
            }
            .width(32)
            .height(32)
            .justifyContent(FlexAlign.Center)
            .borderRadius(16)
            .backgroundColor(this.palette.inkFill)
            .opacity(this.isActionPending('stop') && !this.isActionSpinning('stop') ? 0.6 : 1)
            .onClick((): void => this.handleStopSide());
          } else {
            Row() {
              if (this.isActionSpinning('ask')) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 14, reduceMotion: this.store.reduceMotion });
              } else {
                YuyuIcon({ icon: 'send-up', iconSize: 16, tint: this.draft.trim().length > 0 ? this.palette.onFill : this.palette.faint });
              }
            }
            .width(32)
            .height(32)
            .justifyContent(FlexAlign.Center)
            .borderRadius(16)
            .backgroundColor(this.draft.trim().length > 0 || this.isActionPending('ask') ? this.palette.inkFill : this.palette.selected)
            .onClick((): void => this.sendQuestion());
          }
        }
        .width('100%')
        .padding({ left: 14, right: 8, top: 5, bottom: 5 })
        .margin({ left: 14, right: 14, top: 6, bottom: 16 })
        .borderRadius(22)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }

  @Builder
  private IntroBody() {
    Column({ space: 10 }) {
      Text(sessionStrings(this.strings.language).sideChatIntroTitle.replace(
        '{agent}', this.agentName(this.effectiveAgentId())))
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      this.BulletRow('eye', sessionStrings(this.strings.language).sideChatBullet1);
      this.BulletRow('pause', sessionStrings(this.strings.language).sideChatBullet2);
      this.BulletRow('wrench', sessionStrings(this.strings.language).sideChatBullet3);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ top: 4 });
  }

  @Builder
  private BulletRow(icon: string, copy: string) {
    Row({ space: 10 }) {
      YuyuIcon({ icon, iconSize: 15, tint: this.palette.ink3 }).margin({ top: 2 });
      Text(copy)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  @Builder
  private AgentPickerBody() {
    Column({ space: 12 }) {
      Text(sessionStrings(this.strings.language).sideChatUnsupportedTitle.replace(
        '{agent}', this.agentName(this.store.activeSummary?.agentId ?? '')))
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      Text(sessionStrings(this.strings.language).sideChatUnsupportedBody.replace(
        '{host}', this.store.activeHost?.name ?? this.store.activeSummary?.hostName ?? ''))
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2);
      if (this.agents.length === 0) {
        Text(sessionStrings(this.strings.language).sideChatNoOtherAgent)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      } else {
        Column({ space: 6 }) {
          Text(sessionStrings(this.strings.language).sideChatAnswerWith)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
          ForEach(this.agents, (agent: SideChatAgent) => {
            Row({ space: 10 }) {
              if (agentMarkMedia(agent.agentId, this.isDark) !== null) {
                Image(agentMarkMedia(agent.agentId, this.isDark) as Resource)
                  .width(18)
                  .height(18)
                  .objectFit(ImageFit.Contain);
              }
              Text(agent.name)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              if (this.pickedAgentId === agent.agentId) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 12, right: 12 })
            .borderRadius(12)
            .backgroundColor(this.pickedAgentId === agent.agentId ? this.palette.selected : this.palette.subtle)
            .onClick((): void => { this.pickedAgentId = agent.agentId; });
          }, (agent: SideChatAgent): string => agent.agentId);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);

        Blank();
        Button(sessionStrings(this.strings.language).sideChatAskWith.replace(
          '{agent}', this.agentName(this.pickedAgentId || this.agents[0].agentId)))
          .width('100%')
          .height(44)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.inkFill)
          .borderRadius(14)
          .onClick((): void => {
            if (this.pickedAgentId.length === 0 && this.agents.length > 0) {
              this.pickedAgentId = this.agents[0].agentId;
            }
            this.choseAgent = true;
          });
      }
    }
    .width('100%')
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 18, right: 18, top: 4, bottom: 20 });
  }

  @Builder
  private SideEntryView(entry: SideChatEntry) {
    Column({ space: 8 }) {
      // User question bubble (right aligned)
      Row() {
        Blank();
        Column({ space: 4 }) {
          if (entry.quote !== undefined && entry.quote.length > 0) {
            Text(entry.quote)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .padding({ left: 7 })
              .border({ width: { left: 2 }, color: this.palette.lineStrong });
          }
          Text(entry.question)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink);
        }
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(16)
        .backgroundColor(this.palette.subtle)
        .constraintSize({ maxWidth: '86%' });
      }
      .width('100%');

      // Answer body
      if (entry.answer.length > 0) {
        MarkdownText({
          blocks: parseMarkdown(entry.answer),
          palette: this.palette,
          language: this.strings.language,
          textSizeIndex: this.store.textSizeIndex,
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
      }

      if (entry.status === 'answering') {
        Row({ space: 8 }) {
          TurnDots({ phase: 'think', color: this.palette.ink3, dotGridSize: 16 });
          Text(sessionStrings(this.strings.language).sideChatAnswering)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(VerticalAlign.Center);
      } else if (entry.status === 'failed') {
        Text(entry.error || sessionStrings(this.strings.language).sideChatAnswerFailed)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong);
      } else if (entry.status === 'stopped') {
        Text(sessionStrings(this.strings.language).stopped)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      }

      if (entry.status !== 'answering' && entry.answer.trim().length > 0) {
        Row({ space: 14 }) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'quote', iconSize: 14, tint: this.palette.ink3 });
            Text(sessionStrings(this.strings.language).sideChatQuoteInComposer)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .padding({ top: 4, bottom: 4 })
          .onClick((): void => {
            this.onQuoteToComposer(entry.answer.trim());
            this.onClose();
          });

          Row({ space: 5 }) {
            YuyuIcon({ icon: this.copiedId === entry.id ? 'check' : 'copy', iconSize: 14, tint: this.palette.ink3 });
            Text(this.copiedId === entry.id
              ? sessionStrings(this.strings.language).sideChatCopied
              : sessionStrings(this.strings.language).sideChatCopy)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .padding({ top: 4, bottom: 4 })
          .onClick((): void => this.copyAnswer(entry));
        }
        .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}
