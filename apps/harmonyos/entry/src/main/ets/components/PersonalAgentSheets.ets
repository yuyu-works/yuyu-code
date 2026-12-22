// The bottom sheets for a Bot's job (#408): who should do it instead, which computer should run it,
// and sending what came back on to other apps.

import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import {
  BOT_REASSIGN_PROMPT_CHARS,
  botJobFellThrough,
  classifyReassignResult,
  defaultArtifactExportFormat,
  markdownPlainText,
  otherSourceHostId,
  previewableDeliverables,
  reassignCandidates,
  shouldUseArtifactExportRpcForPdf,
  undoReassignParams,
} from '@yuyu/kit';
import type {
  BotDeliverable,
  BotDeliverableArtifact,
  BotHostTarget,
  BotJob,
  BotReassignParams,
  BotReassignResult,
  BotReassignTarget,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { artifactCopy } from '../theme/ArtifactStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { botActionErrorWords, readBotRefusal } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import {
  copyArtifactText,
  DeliverableExport,
  LocalDeliverable,
  prepareDeliverables,
  saveLocalDeliverables,
  shareLocalDeliverables,
} from './ArtifactExportHelper';
import { BotAvatarView } from './BotAvatarView';
import { artifactOfDeliverable, deliverableReachable } from './BotDeliverableList';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

/** What there is to send on of a job's result. */
export interface SendBackContent {
  hostId: string;
  /** The Bot whose workspace the files are in. */
  botId: string;
  title: string;
  /** In Markdown. */
  summary: string;
  /** The words to paste after the files, which the summary leaves out. */
  reply?: string;
  deliverables: BotDeliverable[];
  parentSessionId: string;
}

/**
 * What a card asks its page to open. The page holds the sheet, as a card is built again when its
 * entry changes, which would close a sheet of its own.
 */
export interface BotJobSheetRequest {
  kind: 'reassign' | 'switch_computer' | 'send_back';
  job?: BotJob;
  content?: SendBackContent;
}

@Component
export struct BotJobSheet {
  @ObjectLink store: AppStore;
  @Prop request: BotJobSheetRequest;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onClose: () => void = () => {};

  build() {
    Column() {
      if (this.request.kind === 'send_back' && this.request.content !== undefined) {
        DeliverableSendBackSheet({
          store: this.store,
          content: this.request.content,
          palette: this.palette,
          lang: this.lang,
          onClose: (): void => this.onClose(),
        });
      } else if (this.request.kind === 'switch_computer' && this.request.job !== undefined) {
        BotSwitchComputerSheet({
          store: this.store,
          job: this.request.job,
          palette: this.palette,
          lang: this.lang,
          onClose: (): void => this.onClose(),
        });
      } else if (this.request.kind === 'reassign' && this.request.job !== undefined) {
        BotReassignSheet({
          store: this.store,
          job: this.request.job,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onClose: (): void => this.onClose(),
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}

// MARK: - Parts

@Component
struct JobSheetHeader {
  @Prop title: string;
  @Prop closeText: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onClose: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      Text(this.title)
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Button({ type: ButtonType.Circle }) {
        YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
      }
      .width(32)
      .height(32)
      .backgroundColor(this.palette.subtle)
      .accessibilityText(this.closeText)
      .onClick((): void => this.onClose());
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: 20, right: 16, top: 14, bottom: 12 });
  }
}

@Component
struct JobSheetNotice {
  @Prop text: string;
  @Prop bad: boolean = false;
  @Prop icon: string = 'wifi-off';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: this.icon,
        iconSize: 14,
        tint: this.bad ? this.palette.danger : this.palette.warning,
      })
        .margin({ top: 2 });
      Text(this.text)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.bad ? this.palette.danger : this.palette.warning)
        .layoutWeight(1);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 9, bottom: 9 })
    .borderRadius(12)
    .backgroundColor(this.bad ? this.palette.dangerTint : this.palette.warningTint)
    .alignItems(VerticalAlign.Top);
  }
}

function errorOf(error: Object): Error {
  return error instanceof Error ? error : new Error('');
}

// MARK: - Reassign

/** Who the assistant itself is picked as; every other choice is a Bot's id. */
const SELF: string = 'self';

/** Gives the job back to who had it, and says how that went. */
async function undoReassignment(
  store: AppStore,
  job: BotJob,
  done: BotReassignResult,
  previous: BotReassignTarget,
  lang: AppLanguage,
): Promise<void> {
  const c = personalAgentCopy(lang);
  try {
    if (await store.undoBotReassign(job.hostId, done, previous, job.originBotId)) {
      store.showToast(c.reassignUndoneToast, '', undefined, 'check-circle');
      return;
    }
    store.showToast(c.reassignUndoFailedToast, '', undefined, 'alert-circle');
  } catch (error) {
    store.showToast(botActionErrorWords(
      errorOf(error as Object), job.botName, c.reassignUndoFailedToast, lang, store.hostById(job.hostId)?.name),
      '', undefined, 'alert-circle');
  }
}

/** Says where the job went, with a way back. The sheet is gone by then, so nothing here is its own. */
function announceReassigned(
  store: AppStore,
  job: BotJob,
  done: BotReassignResult,
  name: string,
  lang: AppLanguage,
): void {
  const c = personalAgentCopy(lang);
  const message = (done.rememberedMemoryId === null ? c.reassignSuccessToast : c.reassignRememberedToast)
    .replace('{name}', name);
  let previous: BotReassignTarget = { kind: 'bot', botId: job.botId };
  if (!job.handedOff) {
    previous = {
      kind: 'self',
      hostId: job.workspace || job.targetHostId.length === 0 ? null : job.targetHostId,
      projectPath: job.workspace || job.projectPath.length === 0 ? null : job.projectPath,
    };
  }
  if (undoReassignParams(done, previous) === undefined) {
    store.showToast(message, '', undefined, 'check-circle');
    return;
  }
  store.showToast(message, c.reassignUndoAction, (): void => {
    void undoReassignment(store, job, done, previous, lang);
  }, 'check-circle', 6);
}

@Component
struct BotReassignSheet {
  @ObjectLink store: AppStore;
  @Prop job: BotJob;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private picked: string = '';
  @State private remember: boolean = false;
  /** The computer asked for new instructions, though the job did not say they were lost. */
  @State private askedForPrompt: boolean = false;
  @State private prompt: string = '';
  @State private submitting: boolean = false;
  @State private failure: string = '';

  onClose: () => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private hostName(): string {
    return this.store.hostById(this.job.hostId)?.name ?? '';
  }

  private assistant(): BotView | undefined {
    const personal = this.store.personalBotIdForHost(this.job.hostId) ?? '';
    return this.store.botById(this.job.hostId, this.job.originBotId.length > 0 ? this.job.originBotId : personal);
  }

  private assistantName(): string {
    return this.assistant()?.name ?? this.copy().assistantDefaultName;
  }

  private candidates(): BotView[] {
    return reassignCandidates(this.store.botsInHomeOrder(), this.job.hostId, this.job.originBotId,
      this.job.handedOff ? this.job.botId : '');
  }

  private isCurrent(choice: string): boolean {
    return choice === (this.job.handedOff ? this.job.botId : SELF);
  }

  private botOf(choice: string): BotView | undefined {
    return choice === SELF ? this.assistant() : this.store.botById(this.job.hostId, choice);
  }

  private canPick(choice: string): boolean {
    const bot = this.botOf(choice);
    return bot !== undefined && !bot.paused && !this.isCurrent(choice) && !this.submitting &&
      this.store.isHostConnected(this.job.hostId);
  }

  private needsPrompt(): boolean {
    return this.job.needsPrompt || this.askedForPrompt;
  }

  private canSubmit(): boolean {
    return this.picked.length > 0 && this.canPick(this.picked) &&
      (!this.needsPrompt() || this.prompt.trim().length > 0);
  }

  private intro(): string {
    const ended = this.job.status === 'delivered' || botJobFellThrough(this.job.status);
    return (ended ? this.copy().reassignIntro : this.copy().reassignIntroActive)
      .split('{title}').join(this.job.title);
  }

  private nameOf(choice: string): string {
    return choice === SELF
      ? this.copy().reassignSelfTitle.replace('{name}', this.assistantName())
      : (this.botOf(choice)?.name ?? '');
  }

  private subtitleOf(choice: string): string {
    if (choice === SELF) return this.copy().reassignSelfSubtitle;
    const bot = this.botOf(choice);
    const specialties = bot?.routing?.specialties ?? [];
    return specialties.length > 0 ? specialties.slice(0, 3).join(' · ') : (bot?.description ?? '');
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    const self = this.picked === SELF;
    const name = self ? this.assistantName() : this.nameOf(this.picked);
    let target: BotReassignTarget = { kind: 'bot', botId: this.picked };
    if (self) target = { kind: 'self' };
    const params: BotReassignParams = { target, rememberRule: this.remember };
    if (this.job.handoffId.length > 0) params.handoffId = this.job.handoffId;
    else params.requestId = this.job.requestId;
    if (this.needsPrompt()) params.prompt = this.prompt.trim();
    this.submitting = true;
    this.failure = '';
    try {
      const done = await this.store.reassignBotJob(this.job.hostId, params);
      const outcome = classifyReassignResult(done);
      if (outcome === 'succeeded') {
        announceReassigned(this.store, this.job, done, name, this.lang);
        this.onClose();
      } else if (outcome === 'needs_prompt') {
        this.askedForPrompt = true;
      } else {
        this.failure = this.copy().reassignFailedFallback;
      }
    } catch (error) {
      const failed = errorOf(error as Object);
      if (failed instanceof HostCallError &&
        readBotRefusal(failed.code, failed.reason, failed.hostText)?.kind === 'already_reassigned') {
        void this.store.refreshBots(this.job.hostId);
        this.store.showToast(this.copy().reassignElsewhereToast);
        this.onClose();
        return;
      }
      this.failure = botActionErrorWords(
        failed, name, this.copy().reassignFailedFallback, this.lang, this.hostName());
    } finally {
      this.submitting = false;
    }
  }

  @Builder
  private Tag(text: string, warns: boolean) {
    Text(text)
      .fontSize(scaledFont(11, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(warns ? this.palette.warning : this.palette.ink3)
      .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
      .borderRadius(999)
      .backgroundColor(warns ? this.palette.warningTint : this.palette.subtle);
  }

  @Builder
  private Choice(choice: string) {
    Row({ space: 11 }) {
      if (this.botOf(choice) !== undefined) {
        BotAvatarView({
          avatar: this.botOf(choice)!.avatar,
          avatarSize: 34,
          fallbackName: this.botOf(choice)!.name,
          botHostId: this.job.hostId,
          botId: this.botOf(choice)!.id,
          botUpdatedAt: this.botOf(choice)!.updatedAt,
          customImageUrl: this.store.botAvatars[`${this.job.hostId}/${this.botOf(choice)!.id}`] ?? '',
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'bot', iconSize: 18, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle);
      }
      Column({ space: 2 }) {
        Flex({
          wrap: FlexWrap.Wrap,
          alignItems: ItemAlign.Center,
          space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(2) },
        }) {
          Text(this.nameOf(choice))
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.isCurrent(choice)) {
            this.Tag(this.copy().reassignCurrentLabel, false);
          }
          if (this.botOf(choice)?.paused === true) {
            this.Tag(this.copy().reassignPausedBadge, true);
          }
        }
        .width('100%');
        if (this.subtitleOf(choice).length > 0) {
          Text(this.subtitleOf(choice))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%');
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
      if (this.picked === choice) {
        YuyuIcon({ icon: 'check', iconSize: 17, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .opacity(this.canPick(choice) ? 1 : 0.5)
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilitySelected(this.picked === choice)
    .onClick((): void => {
      if (this.canPick(choice)) this.picked = choice;
    });
  }

  build() {
    Column() {
      JobSheetHeader({
        title: this.copy().reassignSheetTitle,
        closeText: this.copy().closeAction,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onClose: (): void => this.onClose(),
      });

      Scroll() {
        Column({ space: 12 }) {
          Text(this.intro())
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ left: 4, right: 4 })
            .width('100%');

          if (!this.store.isHostConnected(this.job.hostId)) {
            JobSheetNotice({
              text: this.copy().reassignHostOffline.replace('{host}', this.hostName()),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          } else if (this.failure.length > 0) {
            JobSheetNotice({
              text: this.failure,
              bad: true,
              icon: 'alert-circle',
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }

          if (this.needsPrompt()) {
            Column({ space: 6 }) {
              Text(this.copy().reassignPromptTitle)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
              TextArea({ text: this.prompt, placeholder: this.copy().reassignPromptPlaceholder })
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.ink3)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .constraintSize({ minHeight: 76, maxHeight: 160 })
                .maxLength(BOT_REASSIGN_PROMPT_CHARS)
                .enabled(!this.submitting)
                .width('100%')
                .onChange((value: string): void => { this.prompt = value; });
              Text(this.copy().reassignPromptRequiredHint)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          Column() {
            if (this.candidates().length === 0) {
              Column({ space: 3 }) {
                Text(this.copy().reassignNoTargetsTitle)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.copy().reassignNoTargetsBody)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .width('100%')
              .padding(14)
              .alignItems(HorizontalAlign.Start);
            }
            ForEach(this.candidates(), (bot: BotView) => {
              this.Choice(bot.id);
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 57 });
            }, (bot: BotView): string => `${bot.id}:${bot.name}:${bot.paused}`);
            this.Choice(SELF);
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });

          Row({ space: 12 }) {
            Text(this.copy().reassignRememberTitle)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.remember })
              .selectedColor(this.palette.switchOn)
              .enabled(!this.submitting)
              .accessibilityText(this.copy().reassignRememberTitle)
              .onChange((on: boolean): void => { this.remember = on; });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .alignItems(VerticalAlign.Center);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 12 });
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Column() {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            if (this.submitting) {
              TurnDots({
                phase: 'chase',
                color: this.palette.onFill,
                dotGridSize: 14,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(this.submitting ? this.copy().reassignSubmitting : this.copy().reassignConfirm)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill);
          }
        }
        .width('100%')
        .height(44)
        .borderRadius(12)
        .backgroundColor(this.canSubmit() || this.submitting ? this.palette.control : this.palette.disabled)
        .enabled(this.canSubmit())
        .onClick((): void => { void this.submit(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 6, bottom: 16 });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: - Another computer

@Component
struct BotSwitchComputerSheet {
  @ObjectLink store: AppStore;
  @Prop job: BotJob;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private loading: boolean = false;
  @State private movingTo: string = '';
  @State private failure: string = '';

  onClose: () => void = () => {};

  aboutToAppear(): void {
    if ((this.store.botTargetsByHost[this.job.hostId] ?? []).length > 0) return;
    this.loading = true;
    this.store.refreshBotTargets(this.job.hostId)
      .catch((): void => {})
      .finally((): void => { this.loading = false; });
  }

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  /** The computers that are online, without the one the job waits for. */
  private targets(): BotHostTarget[] {
    const waitsFor = otherSourceHostId(this.job.targetHostId, this.job.hostId);
    return (this.store.botTargetsByHost[this.job.hostId] ?? []).filter((target: BotHostTarget): boolean =>
      target.online && otherSourceHostId(target.hostId, this.job.hostId) !== waitsFor);
  }

  private keyOf(target: BotHostTarget): string {
    return target.hostId ?? this.job.hostId;
  }

  private async move(target: BotHostTarget): Promise<void> {
    if (this.movingTo.length > 0) return;
    this.movingTo = this.keyOf(target);
    this.failure = '';
    try {
      await this.store.moveBotRequest(this.job.hostId, this.job.requestId, target.hostId);
      this.onClose();
    } catch (error) {
      this.failure = botActionErrorWords(
        errorOf(error as Object), this.job.botName, this.copy().jobActionFailed, this.lang, target.name);
    } finally {
      this.movingTo = '';
    }
  }

  build() {
    Column() {
      JobSheetHeader({
        title: this.copy().switchComputerTitle,
        closeText: this.copy().closeAction,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onClose: (): void => this.onClose(),
      });

      Scroll() {
        Column({ space: 12 }) {
          if (this.failure.length > 0) {
            JobSheetNotice({
              text: this.failure,
              bad: true,
              icon: 'alert-circle',
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Column() {
            if (this.loading) {
              Row() {
                TurnDots({
                  phase: 'read',
                  color: this.palette.ink3,
                  dotGridSize: 18,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .width('100%')
              .padding(16)
              .justifyContent(FlexAlign.Center);
            } else if (this.targets().length === 0) {
              Text(this.copy().switchComputerNone)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding(16);
            }
            ForEach(this.targets(), (target: BotHostTarget, index: number) => {
              if (index > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 44 });
              }
              Row({ space: 12 }) {
                YuyuIcon({ icon: 'computer', iconSize: 18, tint: this.palette.ink2 });
                Text(target.name)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (this.movingTo === this.keyOf(target)) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.control,
                    dotGridSize: 14,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .opacity(this.movingTo.length === 0 || this.movingTo === this.keyOf(target) ? 1 : 0.5)
              .alignItems(VerticalAlign.Center)
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => { void this.move(target); });
            }, (target: BotHostTarget): string => `${target.hostId ?? ''}:${target.name}`);
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 20 });
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: - Send back

type SendBackChoice = 'share' | 'pdf' | 'save';

@Component
struct DeliverableSendBackSheet {
  @ObjectLink store: AppStore;
  @Prop content: SendBackContent;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private busy: string = '';
  @State private failure: string = '';
  private closed: boolean = false;

  onClose: () => void = () => {};

  aboutToDisappear(): void {
    this.closed = true;
  }

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private hostName(): string {
    return this.store.hostById(this.content.hostId)?.name ?? '';
  }

  /** What can be sent as a file, wherever it is. */
  private files(): BotDeliverable[] {
    return previewableDeliverables(this.content.deliverables);
  }

  /** Only a page's own computer can print it, and this device asks the Bot's alone. */
  private printsElsewhere(item: BotDeliverable): boolean {
    return item.kind === 'artifact' && !shouldUseArtifactExportRpcForPdf(item.artifactType) &&
      otherSourceHostId(item.hostId, this.content.hostId) !== null;
  }

  private reachable(item: BotDeliverable): boolean {
    return deliverableReachable(this.store, this.content.hostId, item);
  }

  private sendable(): BotDeliverable[] {
    return this.files().filter((item: BotDeliverable): boolean => this.reachable(item) && !this.printsElsewhere(item));
  }

  /** The first artifact to send as a PDF, unless that is just what sharing the files sends. */
  private pdf(): BotDeliverableArtifact | undefined {
    const ready = this.sendable();
    for (let i = 0; i < ready.length; i++) {
      const item = ready[i];
      if (item.kind !== 'artifact') continue;
      if (defaultArtifactExportFormat(item.artifactType) !== 'pdf' || ready.length > 1) return item;
    }
    return undefined;
  }

  private exportOf(item: BotDeliverable, asPdf: boolean): DeliverableExport {
    if (item.kind === 'artifact') {
      return {
        artifact: artifactOfDeliverable(this.store, this.content.hostId, item, this.content.parentSessionId),
        format: asPdf ? 'pdf' : defaultArtifactExportFormat(item.artifactType),
      };
    }
    return item.kind === 'file' ? { file: item } : {};
  }

  private fileNames(): string {
    const ready = this.sendable();
    return (ready.length > 0 ? ready : this.files()).map((item: BotDeliverable): string => {
      if (item.kind === 'file') return item.name;
      if (item.kind !== 'artifact') return '';
      const title = item.title.length > 0 ? item.title : item.artifactId;
      return `${title}.${defaultArtifactExportFormat(item.artifactType)}`;
    }).join(this.lang === 'zh-CN' ? '、' : ', ');
  }

  private summary(): string {
    return markdownPlainText(this.content.summary);
  }

  /** What cannot be sent now, and why. */
  private notice(): string {
    const files = this.files();
    if (files.length === 0) return '';
    if (!this.store.isHostConnected(this.content.hostId)) {
      return this.copy().sendBackHostOffline.replace('{host}', this.hostName());
    }
    if (files.some((item: BotDeliverable): boolean => !this.reachable(item))) {
      return this.copy().sendBackSomeUnreachable;
    }
    return files.some((item: BotDeliverable): boolean => this.printsElsewhere(item))
      ? this.copy().artifactPdfRemoteUnsupported : '';
  }

  private async send(choice: SendBackChoice, items: DeliverableExport[]): Promise<void> {
    if (this.busy.length > 0 || items.length === 0) return;
    this.busy = choice;
    this.failure = '';
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    try {
      const ready = await prepareDeliverables(
        this.store, context, this.content.hostId, this.content.botId, items, this.lang);
      if (this.closed) return;
      if (choice !== 'save' && await shareLocalDeliverables(context, ready)) return;
      if (choice !== 'save') this.store.showToast(this.copy().sendBackShareUnavailable);
      if (await saveLocalDeliverables(context, ready)) {
        const names = ready.map((file: LocalDeliverable): string => file.name).join(', ');
        this.store.showToast(`${artifactCopy(this.lang).exportSaved}: ${names}`, '', undefined, 'check-circle');
        this.onClose();
      }
    } catch (error) {
      this.failure = botActionErrorWords(
        errorOf(error as Object), '', this.copy().sendBackExportFailed, this.lang, this.hostName());
    } finally {
      this.busy = '';
    }
  }

  private sendFiles(choice: SendBackChoice): void {
    void this.send(choice, this.sendable().map((item: BotDeliverable): DeliverableExport => this.exportOf(item, false)));
  }

  private sendPdf(): void {
    const artifact = this.pdf();
    if (artifact !== undefined) void this.send('pdf', [this.exportOf(artifact, true)]);
  }

  private reply(): string {
    return this.content.reply ?? '';
  }

  private copyWords(text: string, done: string): void {
    if (!copyArtifactText(text)) return;
    this.store.showToast(done, '', undefined, 'check-circle');
    this.onClose();
  }

  private available(choice: string): boolean {
    return choice === 'reply' || choice === 'copy' || (this.busy.length === 0 && this.sendable().length > 0);
  }

  private detailOf(choice: string): string {
    if (this.busy === choice) return this.copy().sendBackExporting;
    if (choice === 'reply') return this.copy().sendBackCopyReplySub;
    if (choice === 'copy') return this.files().length > 0 ? this.copy().sendBackCopySummarySub : this.summary();
    return choice === 'pdf' ? this.copy().sendBackSharePdfSub : this.fileNames();
  }

  @Builder
  private Choice(choice: string, icon: string, title: string, onTap: () => void) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.busy === choice) {
          TurnDots({
            phase: 'chase',
            color: this.palette.control,
            dotGridSize: 15,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({ icon, iconSize: 18, tint: choice === 'share' ? this.palette.control : this.palette.ink });
        }
      }
      .width(36)
      .height(36)
      .borderRadius(11)
      .backgroundColor(choice === 'share' ? this.palette.controlTint : this.palette.subtle);

      Column({ space: 2 }) {
        Text(title)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        if (this.detailOf(choice).length > 0) {
          Text(this.detailOf(choice))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 11, bottom: 11 })
    .opacity(this.available(choice) || this.busy === choice ? 1 : 0.45)
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => {
      if (this.available(choice)) onTap();
    });
  }

  build() {
    Column() {
      JobSheetHeader({
        title: this.copy().sendBackSheetTitle,
        closeText: this.copy().closeAction,
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onClose: (): void => this.onClose(),
      });

      Scroll() {
        Column({ space: 12 }) {
          if (this.content.title.length > 0) {
            Text(this.content.title)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .padding({ left: 4, right: 4 })
              .width('100%');
          }
          if (this.failure.length > 0) {
            JobSheetNotice({
              text: this.failure,
              bad: true,
              icon: 'alert-circle',
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          } else if (this.notice().length > 0) {
            JobSheetNotice({
              text: this.notice(),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }

          Column() {
            if (this.files().length > 0) {
              this.Choice('share', 'external', this.copy().sendBackShareFiles,
                (): void => this.sendFiles('share'));
            }
            if (this.reply().length > 0) {
              this.Choice('reply', 'copy', this.copy().resultCopyReply,
                (): void => this.copyWords(this.reply(), this.copy().resultCopiedReplyToast));
            } else if (this.summary().length > 0) {
              this.Choice('copy', 'copy', this.copy().resultCopySummary,
                (): void => this.copyWords(this.summary(), this.copy().resultCopiedSummaryToast));
            }
            if (this.pdf() !== undefined) {
              this.Choice('pdf', 'doc', this.copy().sendBackSharePdf, (): void => this.sendPdf());
            }
            if (this.files().length > 0) {
              this.Choice('save', 'folder', this.copy().sendBackSaveToFiles,
                (): void => this.sendFiles('save'));
            }
            if (this.files().length === 0 && this.summary().length === 0) {
              Text(this.copy().sendBackNothing)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding(16);
            }
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 20 });
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.Top)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%');
  }
}
