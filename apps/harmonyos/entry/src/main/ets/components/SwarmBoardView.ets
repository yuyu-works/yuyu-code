// Shared message board view for the unified Swarm panel:
// - Filter bar ("Everyone", "You", member chips with shared marks, and trailing "• Live" dot).
// - Shares focus state with `SwarmLanesView`: selecting a member filters messages and dims other lanes.
// - Message cards with sender mark, conditional amber "Needs you" tag (only while approval is pending),
//   recipient + reply-quote pill box, body text, and tap-to-inspect post metadata facts.

import { LengthMetrics } from '@kit.ArkUI';
import { DEFAULT_SWARM_CHANNEL, modelLine } from '@yuyu/kit';
import type {
  RanModel,
  SwarmBoardMessage,
  SwarmLaneAgent,
  SwarmMemberColorKey,
} from '@yuyu/kit';
import {
  stripSwarmPostTitle,
  swarmBoardMessageMatchesFocus,
  swarmMemberColorOf,
} from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { ModelNameLine } from './ComposerParts';
import { SwarmMemberMark, SwarmYouMark } from './SwarmMarks';

interface BoardFactItem {
  label: string;
  value: string;
  model?: RanModel;
}

@Component
export struct SwarmBoardView {
  @Prop agents: SwarmLaneAgent[] = [];
  /** The members' models by their IDs. */
  @Prop models: Record<string, RanModel> = {};
  @Prop messages: SwarmBoardMessage[] = [];
  @Prop focusAgent: string | null = null;
  @Prop live: boolean = false;
  @Prop wide: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onFocusAgent: (agentId: string | null) => void = () => {};

  @State private selectedMessageId: string | null = null;
  @State private flashedMessageId: string = '';
  private scroller: Scroller = new Scroller();
  private flashTimer: number = -1;

  aboutToDisappear(): void {
    clearTimeout(this.flashTimer);
    this.flashTimer = -1;
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  private colorMap(): Record<string, SwarmMemberColorKey> {
    const map: Record<string, SwarmMemberColorKey> = {};
    for (let i = 0; i < this.agents.length; i++) {
      map[this.agents[i].id.trim().toLowerCase()] = this.agents[i].colorKey;
    }
    return map;
  }

  private modelFor(agentId: string): RanModel | undefined {
    const key = agentId.trim().toLowerCase();
    const id = this.agents.find((agent: SwarmLaneAgent): boolean => agent.id.trim().toLowerCase() === key)?.model;
    return id !== undefined ? this.models[id] : undefined;
  }

  private colorOf(name: string): SwarmMemberColorKey {
    return swarmMemberColorOf(this.colorMap(), name);
  }

  private displayName(id: string): string {
    if (id === 'you') return this.copy().swarmBoardYou;
    if (id === 'all') return this.copy().swarmBoardEveryoneLower;
    return id;
  }

  private filteredMessages(): SwarmBoardMessage[] {
    const out: SwarmBoardMessage[] = [];
    for (let i = 0; i < this.messages.length; i++) {
      if (swarmBoardMessageMatchesFocus(this.messages[i], this.focusAgent)) {
        out.push(this.messages[i]);
      }
    }
    return out;
  }

  private recipientsOf(msg: SwarmBoardMessage): string[] {
    if (Array.isArray(msg.to)) return msg.to;
    if (msg.to === 'all' || msg.to.length === 0) return [];
    return [msg.to];
  }

  private quotedPreview(replyToId: string | undefined): string {
    if (replyToId === undefined || replyToId.length === 0) return '';
    for (let i = 0; i < this.messages.length; i++) {
      if (this.messages[i].id === replyToId) {
        const cleaned = stripSwarmPostTitle(this.messages[i].text);
        return cleaned.length > 0 ? cleaned : this.messages[i].text.trim();
      }
    }
    return '';
  }

  private factsFor(msg: SwarmBoardMessage): BoardFactItem[] {
    const c = this.copy();
    const out: BoardFactItem[] = [
      { label: c.swarmBoardFactPost, value: `#${msg.seq}` },
    ];
    if (msg.channel.length > 0 && msg.channel !== DEFAULT_SWARM_CHANNEL) {
      out.push({ label: c.swarmBoardFactChannel, value: `#${msg.channel}` });
    }
    const model = this.modelFor(msg.from);
    if (model !== undefined) {
      out.push({ label: c.swarmBoardFactModel, value: `${modelLine(model.words)} ${model.effort}`, model });
    }
    return out;
  }

  private jumpToMessage(targetId: string): void {
    // Clear focus if the quoted target is hidden by the active member filter.
    const visible = this.filteredMessages();
    let idx = -1;
    for (let i = 0; i < visible.length; i++) {
      if (visible[i].id === targetId) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      this.onFocusAgent(null);
      for (let i = 0; i < this.messages.length; i++) {
        if (this.messages[i].id === targetId) {
          idx = i;
          break;
        }
      }
    }
    this.flashedMessageId = targetId;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout((): void => {
      this.flashedMessageId = '';
    }, 1400);
    if (idx >= 0) {
      this.scroller.scrollToIndex(idx, true, ScrollAlign.CENTER);
    }
  }

  private needsYouBg(): string {
    return this.isDark ? '#2DFB6A00' : '#FEF1DC';
  }

  private needsYouFg(): string {
    return this.isDark ? '#FFB35C' : '#B45309';
  }

  @Builder
  private MessageCard(msg: SwarmBoardMessage) {
    Row({ space: 10 }) {
      // Leading 16 vp sender mark
      Column() {
        if (msg.from === 'you') {
          SwarmYouMark({ markSize: 16, palette: this.palette });
        } else {
          SwarmMemberMark({
            name: msg.from,
            colorKey: this.colorOf(msg.from),
            markSize: 16,
            isDark: this.isDark,
          });
        }
      }
      .padding({ top: 10 });

      // Message bubble card (no left colored stripe)
      Column({ space: 6 }) {
        // Sender header: name + optional amber "Needs you" tag + clock time
        Row({ space: 6 }) {
          Text(this.displayName(msg.from))
            .fontSize(13)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1);

          if (msg.kind === 'question') {
            Text(this.copy().swarmBoardNeedsYou)
              .fontSize(10.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.needsYouFg())
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.needsYouBg())
              .maxLines(1);
          } else if (msg.kind === 'handoff') {
            Text(this.copy().swarmBoardHandoff)
              .fontSize(10.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.palette.subtle)
              .maxLines(1);
          }

          Blank().layoutWeight(1);

          if (msg.at !== undefined && msg.at.length > 0) {
            Text(msg.at)
              .fontSize(11.5)
              .fontColor(this.palette.faint)
              .maxLines(1);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Recipient + optional reply quote well
        Column({ space: 4 }) {
          if (this.recipientsOf(msg).length === 0) {
            Text(this.copy().swarmBoardToEveryone)
              .fontSize(11.5)
              .fontColor(this.palette.ink3);
          } else {
            Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
              Text(this.copy().swarmBoardTo)
                .fontSize(11.5)
                .fontColor(this.palette.ink3)
                .margin({ right: 6 });

              ForEach(this.recipientsOf(msg), (recipient: string) => {
                Row({ space: 4 }) {
                  if (recipient === 'you') {
                    SwarmYouMark({ markSize: 14, palette: this.palette });
                  } else {
                    SwarmMemberMark({
                      name: recipient,
                      colorKey: this.colorOf(recipient),
                      markSize: 14,
                      isDark: this.isDark,
                    });
                  }
                  Text(this.displayName(recipient))
                    .fontSize(11.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .maxLines(1);
                }
                .alignItems(VerticalAlign.Center)
                .margin({ right: 8, top: 1, bottom: 1 });
              }, (r: string): string => `${msg.id}:to:${r}`);
            }
            .width('100%');
          }

          if (this.quotedPreview(msg.replyTo).length > 0) {
            Text(this.quotedPreview(msg.replyTo))
              .fontSize(11.5)
              .lineHeight(16)
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
              .onClick((): void => {
                if (msg.replyTo !== undefined) this.jumpToMessage(msg.replyTo);
              });
          }
        }
        .padding({ left: 8, right: 8, top: 5, bottom: 5 })
        .borderRadius(8)
        .backgroundColor(this.palette.subtle)
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ maxWidth: '100%' });

        // Message body
        Text(msg.text)
          .fontSize(13.5)
          .lineHeight(19.5)
          .fontColor(this.palette.ink)
          .width('100%');

        // Tap-expanded metadata facts (Post #, Channel, Model)
        if (this.selectedMessageId === msg.id) {
          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(12), cross: LengthMetrics.vp(3) } }) {
            ForEach(this.factsFor(msg), (fact: BoardFactItem) => {
              Row({ space: 4 }) {
                Text(fact.label)
                  .fontSize(11)
                  .fontColor(this.palette.faint);
                if (fact.model !== undefined) {
                  ModelNameLine({
                    words: fact.model.words,
                    note: fact.model.effort,
                    textSize: 11,
                    nameColor: this.palette.ink2,
                    originColor: this.palette.ink3,
                  });
                } else {
                  Text(fact.value)
                    .fontSize(11)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink2);
                }
              }
              .alignItems(VerticalAlign.Center);
            }, (fact: BoardFactItem): string => `${msg.id}:f:${fact.label}:${fact.value}`);
          }
          .width('100%')
          .padding({ top: 4 })
          .border({ width: { top: 0.5 }, color: this.palette.lineSubtle });
        }
      }
      .layoutWeight(1)
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .borderRadius(12)
      .backgroundColor(this.palette.card)
      .border({
        width: this.flashedMessageId === msg.id ? 1.25 : 0.5,
        color: this.flashedMessageId === msg.id ? this.palette.control : this.palette.line,
      })
      .alignItems(HorizontalAlign.Start)
      .onClick((): void => {
        this.selectedMessageId = this.selectedMessageId === msg.id ? null : msg.id;
      });
    }
    .id(`swarm-board-msg-${msg.id}`)
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Column({ space: 0 }) {
      Column({ space: 8 }) {
        // Filter strip: Everyone | You | member chips ... • Live
        Row({ space: 8 }) {
          Scroll() {
            Row({ space: 4 }) {
              // Everyone chip
              Text(this.copy().swarmBoardEveryone)
                .id('swarm-board-filter-everyone')
                .fontSize(12.5)
                .fontWeight(this.focusAgent === null ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.focusAgent === null ? this.palette.ink : this.palette.ink3)
                .height(30)
                .padding({ left: 10, right: 10 })
                .textAlign(TextAlign.Center)
                .borderRadius(8)
                .backgroundColor(this.focusAgent === null ? this.palette.card : Color.Transparent)
                .border({
                  width: this.focusAgent === null ? 0.5 : 0,
                  color: this.focusAgent === null ? this.palette.line : Color.Transparent,
                })
                .onClick((): void => {
                  this.selectedMessageId = null;
                  this.onFocusAgent(null);
                });

              // You chip
              Row({ space: 5 }) {
                SwarmYouMark({ markSize: 16, palette: this.palette });
                Text(this.copy().swarmBoardYou)
                  .fontSize(12.5)
                  .fontWeight(this.focusAgent === 'you' ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(this.focusAgent === 'you' ? this.palette.ink : this.palette.ink3)
                  .maxLines(1);
              }
              .id('swarm-board-filter-you')
              .height(30)
              .padding({ left: 8, right: 9 })
              .borderRadius(8)
              .backgroundColor(this.focusAgent === 'you' ? this.palette.card : Color.Transparent)
              .border({
                width: this.focusAgent === 'you' ? 0.5 : 0,
                color: this.focusAgent === 'you' ? this.palette.line : Color.Transparent,
              })
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                this.selectedMessageId = null;
                this.onFocusAgent(this.focusAgent === 'you' ? null : 'you');
              });

              // Member chips
              ForEach(this.agents, (agent: SwarmLaneAgent) => {
                Row({ space: 5 }) {
                  SwarmMemberMark({
                    name: agent.name,
                    colorKey: agent.colorKey,
                    markSize: 16,
                    isDark: this.isDark,
                  });
                  Text(agent.name)
                    .fontSize(12.5)
                    .fontWeight(this.focusAgent === agent.id ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.focusAgent === agent.id ? this.palette.ink : this.palette.ink3)
                    .maxLines(1);
                }
                .id(`swarm-board-filter-${agent.id}`)
                .height(30)
                .padding({ left: 8, right: 9 })
                .borderRadius(8)
                .backgroundColor(this.focusAgent === agent.id ? this.palette.card : Color.Transparent)
                .border({
                  width: this.focusAgent === agent.id ? 0.5 : 0,
                  color: this.focusAgent === agent.id ? this.palette.line : Color.Transparent,
                })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => {
                  this.selectedMessageId = null;
                  this.onFocusAgent(this.focusAgent === agent.id ? null : agent.id);
                });
              }, (a: SwarmLaneAgent): string => `chip:${a.id}:${a.colorKey}:${this.focusAgent === a.id ? 1 : 0}`);
            }
            .alignItems(VerticalAlign.Center);
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .layoutWeight(1);

          if (this.live) {
            Text(this.copy().swarmBoardLive)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .maxLines(1)
              .padding({ left: 6 })
              .flexShrink(0);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Message List
        if (this.filteredMessages().length === 0) {
          Column() {
            Text(this.live ? this.copy().swarmBoardEmptyLive : this.copy().swarmBoardEmptyIdle)
              .fontSize(12.5)
              .fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center)
              .padding({ top: 24, bottom: 24, left: 16, right: 16 });
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Start)
          .alignItems(HorizontalAlign.Center);
        } else {
          List({ space: 10, scroller: this.scroller }) {
            ForEach(this.filteredMessages(), (msg: SwarmBoardMessage) => {
              ListItem() {
                this.MessageCard(msg);
              }
            }, (m: SwarmBoardMessage): string =>
              `${m.id}:${m.kind}:${this.selectedMessageId === m.id ? 1 : 0}:${this.flashedMessageId === m.id ? 1 : 0}:${this.focusAgent ?? ''}`);

            ListItem() {
              Column().width('100%').height(16);
            }
          }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Auto)
          .edgeEffect(EdgeEffect.Spring);
        }
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: this.wide ? 880 : 99999 });
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center);
  }
}
