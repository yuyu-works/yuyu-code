// Swarm Member Direct Message View (1:1 parity with iOS PR #222 `SwarmMemberDMView.swift`):
// - Coordinator's brief card, member's board posts (`MarkdownText`), sent direct messages via `sessions.send`,
//   live `TurnDots` working indicator, Liquid Glass `Direct message · @member` banner (`Request model switch`),
//   lightweight composer with fixed model chip, and read-only `Removed` footer for killed members.

import { LengthMetrics } from '@kit.ArkUI';
import { modelNameOnly, parseMarkdown } from '@yuyu/kit';
import type { MarkdownBlock, RanModel } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  buildSwarmDirectMessageParams,
  swarmRemoveMemberPrompt,
  swarmSwitchModelPrompt,
} from '../state/SwarmProtocol';
import type { SwarmMember, SwarmPost } from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { ModelNameLine } from '../components/ComposerParts';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarkdownText } from '../components/MarkdownText';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';

interface SentDmEntry {
  id: string;
  text: string;
  time: string;
}

function fmtDmCopy(template: string, pairs: [string, string][]): string {
  let out = template;
  for (let i = 0; i < pairs.length; i++) {
    out = out.split(`{${pairs[i][0]}}`).join(pairs[i][1]);
  }
  return out;
}

@Component
export struct SwarmMemberDMPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop coordinatorFullSessionId: string = '';
  @Prop member: SwarmMember;
  @Prop posts: SwarmPost[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenMemberSession?: (fullSessionId: string) => void;
  onPrefillCoordinator?: (prompt: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State private draft: string = '';
  @State private sending: boolean = false;
  @State private sentMessages: SentDmEntry[] = [];

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  /** The member's model as the coordinator's menus name it. */
  private memberModel(): RanModel {
    const id = this.member.model ?? '';
    return id.length > 0 ? this.store.ranModelOf(this.coordinatorFullSessionId, id)
      : { words: modelNameOnly('default'), effort: '' };
  }

  private roleLabel(): string {
    const c = this.copy();
    if (this.member.role === 'coordinator') return c.swarmRoleCoordinator;
    if (this.member.role === 'verifier') return c.swarmRoleVerifier;
    if (this.member.role === 'monitor') return c.swarmRoleMonitor;
    return c.swarmRoleWorker;
  }

  private workspaceLabel(): string {
    const c = this.copy();
    if (this.member.workspaceMode === 'share') return c.swarmWorkspaceShortShare;
    if (this.member.workspaceMode === 'branch') return c.swarmWorkspaceShortBranch;
    return c.swarmWorkspaceShortInherit;
  }

  private briefPost(): SwarmPost | null {
    const target = this.member.name.toLowerCase();
    for (let i = 0; i < this.posts.length; i++) {
      const p = this.posts[i];
      if (p.kind === 'brief' && p.mentions.some((m: string): boolean => m.toLowerCase() === target)) {
        return p;
      }
    }
    return null;
  }

  private memberPosts(): SwarmPost[] {
    const target = this.member.name.toLowerCase();
    return this.posts.filter((p: SwarmPost): boolean => p.agent.toLowerCase() === target);
  }

  private isRemoved(): boolean {
    return this.member.state === 'killed';
  }

  private prefillCoordinatorPrompt(prompt: string): void {
    if (this.onPrefillCoordinator !== undefined) {
      this.onPrefillCoordinator(prompt);
    } else if (this.coordinatorFullSessionId.length > 0) {
      this.store.setDraft(this.coordinatorFullSessionId, prompt);
    }
    this.store.showToast(this.copy().swarmDraftedForCoordinator);
  }

  private async sendDirectMessage(): Promise<void> {
    const text = this.draft.trim();
    if (text.length === 0 || this.sending || this.isRemoved()) return;
    const rawMemberSid = this.member.sessionId ?? '';
    if (rawMemberSid.length === 0) {
      this.store.showToast(this.copy().swarmDmNoSessionYet);
      return;
    }
    this.sending = true;
    this.draft = '';
    try {
      await this.store.sendOnce(this.hostId, 'direct', rawMemberSid, [text], async (requestId: string): Promise<void> => {
        await this.store.requestHost(
          this.hostId, 'sessions.prompt', buildSwarmDirectMessageParams(rawMemberSid, text, requestId));
      }, (): void => {
        this.showSent(text);
        if (this.draft === text) this.draft = '';
      });
      this.showSent(text);
    } catch (err) {
      this.draft = text;
      this.store.showToast(this.store.sendFailureWords(this.hostId, err as Error, this.language));
    } finally {
      this.sending = false;
    }
  }

  private showSent(text: string): void {
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    this.sentMessages = this.sentMessages.concat([{
      id: `${Date.now()}:${this.sentMessages.length}`,
      text,
      time: `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`,
    }]);
  }

  private memberMenu(): MenuElement[] {
    const items: MenuElement[] = [];
    if ((this.member.sessionId ?? '').length > 0 && this.onOpenMemberSession !== undefined) {
      items.push({
        value: this.copy().swarmActionOpenSession,
        action: (): void => {
          this.onOpenMemberSession?.(`${this.hostId}/${this.member.sessionId!}`);
        },
      });
    }
    if (!this.isRemoved()) {
      items.push({
        value: this.copy().swarmActionSwitchModel,
        action: (): void => this.prefillCoordinatorPrompt(swarmSwitchModelPrompt(this.member.name, this.language)),
      });
      items.push({
        value: this.copy().swarmActionRemove,
        action: (): void => this.prefillCoordinatorPrompt(swarmRemoveMemberPrompt(this.member.name, this.language)),
      });
    }
    return items;
  }

  build() {
    Column({ space: 0 }) {
      // Top navigation bar
      Row({ space: 10 }) {
        Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => this.onBack() }); }
          .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => this.onBack());

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(`@${this.member.name}`)
              .fontSize(15.5).fontWeight(600).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.member.state === 'working') {
              TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
            } else if (this.isRemoved()) {
              Text(this.copy().swarmSectionRemoved)
                .fontSize(10.5).fontWeight(600).fontColor(this.palette.ink3)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .borderRadius(999).backgroundColor(this.palette.subtle);
            }
          }.alignItems(VerticalAlign.Center);

          Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(4) } }) {
            Text(`${this.roleLabel()} ·`)
              .fontSize(11.5).fontColor(this.palette.ink3).maxLines(1).flexShrink(0);
            ModelNameLine({
              words: this.memberModel().words,
              note: this.memberModel().effort,
              textSize: 11.5,
              nameColor: this.palette.ink2,
              originColor: this.palette.ink3,
            }).flexShrink(1);
            Text(`· ${this.workspaceLabel()}`)
              .fontSize(11.5).fontColor(this.palette.ink3).maxLines(1).flexShrink(0);
          }
          .width('auto');
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        if (this.memberMenu().length > 0) {
          Row() { Text('•••').fontSize(14).fontWeight(600).fontColor(this.palette.ink); }
            .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .bindMenu(this.memberMenu());
        }
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .backgroundColor(this.palette.app)
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      // Conversation body
      Scroll() {
        Column({ space: 12 }) {
          // Coordinator's brief card
          if (this.briefPost() !== null || (this.member.summary ?? '').length > 0) {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'doc', iconSize: 13, tint: this.palette.iconInk });
                Text(this.copy().swarmDmBriefHeader)
                  .fontSize(12).fontWeight(600).fontColor(this.palette.ink2);
                if (this.briefPost() !== null) {
                  Text(`#${this.briefPost()!.seq}`)
                    .fontSize(11).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                }
              }.alignItems(VerticalAlign.Center);

              MarkdownText({
                blocks: parseMarkdown(this.briefPost() !== null ? this.briefPost()!.text : (this.member.summary ?? '')) as MarkdownBlock[],
                palette: this.palette,
                language: this.language,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onOpenArtifactLink: this.onOpenArtifactLink,
              });
            }
            .width('100%')
            .padding(13)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.controlTint })
            .alignItems(HorizontalAlign.Start);
          }

          // Member's board posts
          ForEach(this.memberPosts(), (post: SwarmPost) => {
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(`#${post.seq}`)
                  .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontWeight(600).fontColor(this.palette.ink3);
                Text(`@${post.agent}`)
                  .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontWeight(600).fontColor(this.palette.ink);
                if (post.kind === 'done') {
                  Text(this.copy().swarmDone)
                    .fontSize(10.5).fontWeight(600).fontColor(this.palette.success)
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                    .borderRadius(999).backgroundColor(this.palette.successTint);
                } else if (post.kind === 'stall') {
                  Text(this.copy().swarmStall)
                    .fontSize(10.5).fontWeight(600).fontColor(this.palette.warning)
                    .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                    .borderRadius(999).backgroundColor(this.palette.warningTint);
                }
                Blank().layoutWeight(1);
                if (post.time.length > 0) {
                  Text(post.time).fontSize(11).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.faint);
                }
              }.width('100%').alignItems(VerticalAlign.Center);

              MarkdownText({
                blocks: parseMarkdown(post.text) as MarkdownBlock[],
                palette: this.palette,
                language: this.language,
                textSizeIndex: this.store.textSizeIndex,
                isDark: this.isDark,
                onOpenArtifactLink: this.onOpenArtifactLink,
              });
            }
            .width('100%')
            .padding(13)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.lineSubtle })
            .alignItems(HorizontalAlign.Start);
          }, (p: SwarmPost): string => `mp:${p.seq}`);

          // Sent direct messages in this view
          ForEach(this.sentMessages, (msg: SentDmEntry) => {
            Row() {
              Blank().layoutWeight(1);
              Column({ space: 3 }) {
                Text(msg.text).fontSize(14).fontColor(this.palette.onFill);
                Text(msg.time).fontSize(10.5).fontFamily(MONO_FONT_FAMILY).fontColor(withAlpha(this.palette.onFill, 0.8));
              }
              .constraintSize({ maxWidth: '82%' })
              .padding({ left: 12, right: 12, top: 9, bottom: 9 })
              .borderRadius(14)
              .backgroundColor(this.palette.control)
              .alignItems(HorizontalAlign.End);
            }.width('100%');
          }, (m: SentDmEntry): string => m.id);

          // Live working indicator
          if (this.member.state === 'working') {
            Row({ space: 8 }) {
              TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 13 });
              Text(fmtDmCopy(this.copy().swarmDmWorking, [['name', this.member.name]]))
                .fontSize(12.5).fontColor(this.palette.att);
            }
            .width('100%')
            .padding({ left: 6, top: 4, bottom: 8 })
            .alignItems(VerticalAlign.Center);
          }
        }
        .width('100%')
        .padding(14);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
      .backgroundColor(this.palette.desk);

      // Footer: either read-only Removed card OR Liquid Glass DM banner + lightweight composer
      if (this.isRemoved()) {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.ink3 });
            Text(fmtDmCopy(this.copy().swarmRemovedNotice, [['name', this.member.name]]))
              .fontSize(13).lineHeight(19).fontColor(this.palette.ink2).layoutWeight(1);
          }.width('100%').alignItems(VerticalAlign.Top);

          Button(this.copy().swarmBackToCoordinator)
            .height(40).width('100%').fontSize(14).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
            .onClick((): void => this.onBack());
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 18 })
        .backgroundColor(this.palette.card)
        .border({ width: { top: 0.5 }, color: this.palette.line });
      } else {
        Column({ space: 8 }) {
          // Liquid Glass Direct Message banner
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(fmtDmCopy(this.copy().swarmDmBanner, [['name', this.member.name]]))
                .fontSize(12.5).fontWeight(600).fontColor(this.palette.ink);
              Text(this.copy().swarmDmPrivateHint)
                .fontSize(11).fontColor(this.palette.ink3);
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);

            Text(this.copy().swarmDmRequestSwitch)
              .fontSize(11.5).fontWeight(600).fontColor(this.palette.control)
              .padding({ left: 9, right: 9, top: 5, bottom: 5 })
              .borderRadius(999).backgroundColor(this.palette.controlTint)
              .onClick((): void => this.prefillCoordinatorPrompt(swarmSwitchModelPrompt(this.member.name, this.language)));
          }
          .width('100%')
          .padding({ left: 12, right: 10, top: 8, bottom: 8 })
          .borderRadius(14)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.palette.line });

          // Lightweight DM composer with fixed model pill + send
          Row({ space: 8 }) {
            TextInput({
              text: this.draft,
              placeholder: fmtDmCopy(this.copy().swarmDmPlaceholder, [['name', this.member.name]]),
            })
              .placeholderColor(this.palette.faint)
              .fontSize(14).fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle).borderRadius(12)
              .padding({ left: 12, right: 12, top: 9, bottom: 9 })
              .layoutWeight(1)
              .onChange((val: string): void => { this.draft = val; })
              .onSubmit((): void => { void this.sendDirectMessage(); });

            Row() {
              if (this.sending) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 13 });
              } else {
                YuyuIcon({ icon: 'send-up', iconSize: 16, tint: this.draft.trim().length > 0 ? this.palette.onFill : this.palette.disabled });
              }
            }
            .width(38).height(38).borderRadius(19)
            .backgroundColor(this.draft.trim().length > 0 ? this.palette.control : this.palette.subtle)
            .justifyContent(FlexAlign.Center)
            .enabled(this.draft.trim().length > 0 && !this.sending)
            .onClick((): void => { void this.sendDirectMessage(); });
          }.width('100%').alignItems(VerticalAlign.Center);

          Row({ space: 8 }) {
            if ((this.member.model ?? '').length > 0) {
              ModelNameLine({
                words: this.memberModel().words,
                note: this.memberModel().effort,
                textSize: 11,
                nameColor: this.palette.ink2,
                originColor: this.palette.ink3,
              })
                .constraintSize({ maxWidth: '60%' })
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(999).backgroundColor(this.palette.subtle);
            }
            Text(fmtDmCopy(this.copy().swarmDmOnlySeesIt, [['name', this.member.name]]))
              .fontSize(11).fontColor(this.palette.ink3)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          }.width('100%').alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 16 })
        .backgroundColor(this.palette.card)
        .border({ width: { top: 0.5 }, color: this.palette.lineSubtle });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
