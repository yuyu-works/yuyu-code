// Webhook Detail page + BotNewWebhookSheet + BotWebhookSecretSheet —
// 1:1 port of Kettu for iOS BotWebhookDetailPage / BotNewWebhookSheet / BotWebhookSecretSheet
// in BotEntriesAndWebhookPages.swift.

import { showAppAlert } from '../state/AppAlert';
import {
  BOT_EXTERNAL_GRANT_LEVELS,
  botExternalGrantLevels,
  sameBotChannelProject,
  BOT_WEBHOOK_AUTH_MODES,
  cleanBotWebhookAuthHeader,
  isValidBotWebhookAuthHeaderInput,
} from '@yuyu/kit';
import type {
  BotChannelProject,
  BotGrantLevel,
  BotHostProject,
  BotHostTarget,
  BotView,
  BotWebhook,
  BotWebhookAuthMode,
  BotWebhookDelivery,
  BotWebhookInput,
  BotWebhookSecretResult,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botActionFailedLead } from '../state/BotActionFeedback';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import {
  botV2Strings,
  relativeTimeText,
  webhookAuthModeBadge,
  webhookAuthModeLabel,
  webhookCauseText,
} from '../theme/BotV2Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotGrantLevelPicker } from '../components/BotGrantLevelPicker';
import { copyPlainText } from '../components/BotV2Parts';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { YuyuIcon } from '../components/YuyuIcon';
import { SettingSwitch } from '../components/SettingSwitch';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

// MARK: One-Time Signing Secret Sheet

@Component
export struct BotWebhookSecretSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop url: string;
  @Prop secret: string;
  @Prop authMode: BotWebhookAuthMode = 'signature';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};
  onCopied: (msg: string) => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Text(botV2Strings(this.lang).webhookSecretTitle)
          .fontSize(scaledFont(16.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%')
          .padding({ left: 18, right: 18 });

        Text(botV2Strings(this.lang).webhookSecretWarning)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.warning)
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .margin({ left: 16, right: 16 })
          .backgroundColor(this.palette.warningTint)
          .borderRadius(11);

        Column({ space: 8 }) {
          if (this.url.length > 0) {
            Column({ space: 4 }) {
              Text(botV2Strings(this.lang).endpointUrlLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
              Row({ space: 8 }) {
                Text(this.url)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(botV2Strings(this.lang).copyAction)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .onClick((): void => {
                    copyPlainText(this.url);
                    this.onCopied(botV2Strings(this.lang).copiedAction);
                  });
              }
              .width('100%')
              .padding(10)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (this.secret.length > 0) {
            Column({ space: 4 }) {
              Text(this.authMode === 'token'
                ? botV2Strings(this.lang).webhookTokenSecretLabel
                : botV2Strings(this.lang).signingSecretLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3);
              Row({ space: 8 }) {
                Text(this.secret)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Text(botV2Strings(this.lang).copyAction)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .onClick((): void => {
                    copyPlainText(this.secret);
                    this.onCopied(botV2Strings(this.lang).copiedAction);
                  });
              }
              .width('100%')
              .padding(10)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          Button(botV2Strings(this.lang).done, { type: ButtonType.Normal })
            .width('100%')
            .height(44)
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(13)
            .margin({ top: 6 })
            .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: New Webhook Sheet

@Component
export struct BotNewWebhookSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';

  @State name: string = '';
  @State instruction: string = '';
  @State maxLevel: BotGrantLevel = 'read';
  @State authMode: BotWebhookAuthMode = 'signature';
  @State authHeader: string = '';
  @State callbackUrl: string = '';
  @State saving: boolean = false;
  @State errorMsg: string = '';

  onDismiss: () => void = () => {};
  onCreated: (res: BotWebhookSecretResult) => void = () => {};

  private authHeaderValid(): boolean {
    return this.authMode !== 'token' || isValidBotWebhookAuthHeaderInput(this.authHeader);
  }

  private instructionValid(): boolean {
    return this.instruction.trim().length > 0;
  }

  private canCreate(): boolean {
    return this.store.isHostConnected(this.hostId) &&
      this.name.trim().length > 0 &&
      this.instructionValid() &&
      this.authHeaderValid() &&
      !this.saving;
  }

  private async submit(): Promise<void> {
    if (!this.canCreate()) return;
    this.saving = true;
    this.errorMsg = '';
    try {
      const cb = this.callbackUrl.trim();
      const cleanedHeader = this.authMode === 'token' ? cleanBotWebhookAuthHeader(this.authHeader) : undefined;
      const input: BotWebhookInput = {
        name: this.name.trim(),
        instruction: this.instruction.trim(),
        maxLevel: this.maxLevel === 'full' ? 'commands' : this.maxLevel,
        authMode: this.authMode,
        hasAuthHeader: this.authMode === 'token' && cleanedHeader !== undefined,
        authHeader: cleanedHeader ?? null,
        hasCallbackUrl: cb.length > 0,
        callbackUrl: cb.length > 0 ? cb : null,
        enabled: true,
      };
      const res = await this.store.createBotWebhook(this.hostId, this.botId, input);
      this.onDismiss();
      this.onCreated(res);
    } catch (error) {
      this.errorMsg = friendlyErrorWords(error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => { if (!this.saving) this.onDismiss(); } });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row() {
          Text(botV2Strings(this.lang).newWebhookTitle)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => { if (!this.saving) this.onDismiss(); });
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        Scroll() {
          Column({ space: 10 }) {
            TextInput({ text: this.name, placeholder: botV2Strings(this.lang).webhookNamePlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(42)
              .onChange((v: string): void => { this.name = v; });

            Column({ space: 4 }) {
              Row({ space: 6 }) {
                Text(botV2Strings(this.lang).instruction)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                Text(requestStrings(this.lang).requiredField)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.instructionValid() ? this.palette.ink3 : this.palette.dangerStrong);
              }
              .width('100%');

              TextArea({ text: this.instruction, placeholder: botV2Strings(this.lang).webhookInstructionPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(11)
                .constraintSize({ minHeight: 84, maxHeight: 160 })
                .onChange((v: string): void => { this.instruction = v; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            Text(botV2Strings(this.lang).webhookUntrustedPayloadNote)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');

            Column({ space: 5 }) {
              Text(botV2Strings(this.lang).permissionLevelLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              BotGrantLevelPicker({
                levels: BOT_EXTERNAL_GRANT_LEVELS,
                selected: this.maxLevel,
                palette: this.palette,
                lang: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                dangerFull: false,
                radius: 9,
                onSelect: (lvl: BotGrantLevel): void => { if (lvl !== 'full') this.maxLevel = lvl; },
              });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            Column({ space: 6 }) {
              Text(botV2Strings(this.lang).webhookAuthLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              Column({ space: 5 }) {
                ForEach(BOT_WEBHOOK_AUTH_MODES, (mode: BotWebhookAuthMode) => {
                  Row({ space: 8 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      if (this.authMode === mode) {
                        Column()
                          .width(8)
                          .height(8)
                          .borderRadius(4)
                          .backgroundColor(this.palette.control);
                      }
                    }
                    .width(16)
                    .height(16)
                    .borderRadius(8)
                    .border({
                      width: 1.2,
                      color: this.authMode === mode
                        ? this.palette.control
                        : this.palette.faint,
                    });

                    Text(webhookAuthModeLabel(mode, this.lang))
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(this.authMode === mode ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.authMode === mode ? this.palette.ink : this.palette.ink2)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                  .backgroundColor(this.authMode === mode
                    ? this.palette.subtle
                    : Color.Transparent)
                  .borderRadius(10)
                  .border({
                    width: 0.5,
                    color: this.authMode === mode
                      ? this.palette.line
                      : this.palette.lineSubtle,
                  })
                  .onClick((): void => { this.authMode = mode; });
                }, (mode: BotWebhookAuthMode): string => `nwa-${mode}`);
              }
              .width('100%');

              if (this.authMode === 'token') {
                Column({ space: 4 }) {
                  Text(botV2Strings(this.lang).webhookAuthHeaderLabel)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  TextInput({
                    text: this.authHeader,
                    placeholder: botV2Strings(this.lang).webhookAuthHeaderPlaceholder,
                  })
                    .placeholderColor(this.palette.faint)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(10)
                    .height(38)
                    .border({
                      width: !isValidBotWebhookAuthHeaderInput(this.authHeader) ? 1 : 0,
                      color: this.palette.dangerStrong,
                    })
                    .onChange((v: string): void => { this.authHeader = v; });
                  if (!isValidBotWebhookAuthHeaderInput(this.authHeader)) {
                    Text(botV2Strings(this.lang).webhookAuthHeaderInvalid)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong);
                  }
                  Text(botV2Strings(this.lang).webhookAuthTokenHelp)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding({ top: 4 });
              }

              if (this.authMode === 'none') {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                  Text(botV2Strings(this.lang).webhookAuthNoneWarning)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                .backgroundColor(this.palette.warningTint)
                .borderRadius(10)
                .alignItems(VerticalAlign.Top);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            TextInput({ text: this.callbackUrl, placeholder: botV2Strings(this.lang).webhookCallbackPlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(11)
              .height(40)
              .onChange((v: string): void => { this.callbackUrl = v; });

            if (this.errorMsg.length > 0) {
              Text(this.errorMsg)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            }

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.saving) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).createAction)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .width('100%')
            .height(44)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(13)
            .enabled(this.canCreate())
            .onClick((): void => { void this.submit(); });
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 540 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: Webhook Detail Page

@Component
export struct BotWebhookDetailPage {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop webhookId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  onBack: () => void = () => {};

  @State nameDraft: string = '';
  @State instructionDraft: string = '';
  @State callbackDraft: string = '';
  @State maxLevelDraft: BotGrantLevel = 'read';
  @State authModeDraft: BotWebhookAuthMode = 'signature';
  @State authHeaderDraft: string = '';
  @State saving: boolean = false;
  @State rotating: boolean = false;
  @State rotatedSecret: BotWebhookSecretResult | null = null;

  aboutToDisappear(): void {
    this.closed = true;
  }

  aboutToAppear(): void {
    this.syncFromWebhook();
    void this.store.refreshBotTargets(this.hostId);
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private bot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private webhook(): BotWebhook | undefined {
    return (this.bot()?.webhooks ?? []).find((w: BotWebhook): boolean => w.id === this.webhookId);
  }

  private syncFromWebhook(): void {
    const wh = this.webhook();
    if (wh === undefined) return;
    this.nameDraft = wh.name ?? '';
    this.instructionDraft = wh.instruction ?? '';
    this.callbackDraft = wh.callbackUrl ?? '';
    this.maxLevelDraft = wh.maxLevel;
    this.authModeDraft = wh.authMode;
    this.authHeaderDraft = wh.authHeader ?? '';
  }

  private authHeaderValid(): boolean {
    return this.authModeDraft !== 'token' || isValidBotWebhookAuthHeaderInput(this.authHeaderDraft);
  }

  private endpointUrl(): string {
    const base = (this.bot()?.webhookBaseUrl ?? '').replace(/\/+$/, '');
    if (base.length === 0) return '';
    return `${base}/webhooks/${this.botId}/${this.webhookId}`;
  }

  private deliveries(): BotWebhookDelivery[] {
    return (this.bot()?.webhookDeliveries ?? [])
      .filter((d: BotWebhookDelivery): boolean => d.webhookId === this.webhookId)
      .sort((a: BotWebhookDelivery, b: BotWebhookDelivery): number => b.at - a.at);
  }

  private allProjectChoices(): BotChannelProject[] {
    const out: BotChannelProject[] = [];
    const targets: BotHostTarget[] = this.store.botTargetsByHost[this.hostId] ?? [];
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      for (let j = 0; j < t.projects.length; j++) {
        const p: BotHostProject = t.projects[j];
        out.push({ hostId: t.isSelf ? null : t.hostId, path: p.path, name: `${p.name} (${t.name})` });
      }
    }
    return out;
  }

  private actionKey(suffix: string): string {
    return `bot:webhook:${this.hostId}/${this.botId}/${this.webhookId}:${suffix}`;
  }

  private instructionValid(): boolean {
    return this.instructionDraft.trim().length > 0;
  }

  private canSave(): boolean {
    return this.online() && !this.saving &&
      this.nameDraft.trim().length > 0 &&
      this.instructionValid() &&
      this.authHeaderValid();
  }

  private async saveConfig(): Promise<void> {
    if (!this.canSave()) return;
    this.saving = true;
    try {
      const cb = this.callbackDraft.trim();
      const cleanedHeader = this.authModeDraft === 'token'
        ? cleanBotWebhookAuthHeader(this.authHeaderDraft)
        : undefined;
      const input: BotWebhookInput = {
        name: this.nameDraft.trim(),
        instruction: this.instructionDraft.trim(),
        maxLevel: this.maxLevelDraft === 'full' ? undefined : this.maxLevelDraft,
        authMode: this.authModeDraft,
        hasAuthHeader: true,
        authHeader: cleanedHeader ?? null,
        hasCallbackUrl: true,
        callbackUrl: cb.length > 0 ? cb : null,
      };
      await this.store.runBotAction(
        this.actionKey('save'),
        botActionFailedLead('webhook_save', this.lang()),
        this.lang(),
        async (): Promise<void> => {
          await this.store.updateBotWebhook(this.hostId, this.botId, this.webhookId, input);
        },
        (): void => {
          this.store.showToast(botV2Strings(this.lang()).savedToast, '', undefined, 'check-circle');
        },
      );
    } finally {
      this.saving = false;
    }
  }

  private async rotateSecret(): Promise<void> {
    if (!this.online() || this.rotating) return;
    this.rotating = true;
    try {
      await this.store.runBotAction(
        this.actionKey('rotate'),
        botActionFailedLead('webhook_rotate', this.lang()),
        this.lang(),
        async (): Promise<void> => {
          this.rotatedSecret = await this.store.rotateBotWebhook(this.hostId, this.botId, this.webhookId);
        },
      );
    } finally {
      this.rotating = false;
    }
  }

  private confirmDelete(): void {
    if (!this.online() || this.store.isBotActionBusy(this.actionKey('delete'))) return;
    const s = botV2Strings(this.lang());
    const hostId = this.hostId;
    const botId = this.botId;
    const webhookId = this.webhookId;
    showAppAlert(this.getUIContext(), {
      title: s.deleteWebhookTitle,
      message: s.deleteWebhookBody,
      primaryButton: { value: s.cancel, action: (): void => {} },
      secondaryButton: {
        value: s.deletePermanently,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          if (this.hostId !== hostId || this.botId !== botId || this.webhookId !== webhookId || !this.online()) return;
          void this.store.runBotAction(
            this.actionKey('delete'),
            botActionFailedLead('webhook_delete', this.lang()),
            this.lang(),
            async (): Promise<void> => {
              await this.store.removeBotWebhook(hostId, botId, webhookId);
            },
            (): void => {
              if (this.hostId === hostId && this.botId === botId && this.webhookId === webhookId) this.onBack();
            },
          );
        },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.botId === botId &&
      this.webhook()?.id === webhookId,
      (): void => this.confirmDelete());
  }

  private setDefaultProject(project: BotChannelProject | null): void {
    if (!this.online()) return;
    void this.store.runBotAction(
      this.actionKey('project'),
      botActionFailedLead('webhook_project', this.lang()),
      this.lang(),
      async (): Promise<void> => {
        await this.store.updateBotWebhook(this.hostId, this.botId, this.webhookId, { hasProject: true, project });
      },
    );
  }

  private projectMenuItems(): ChoiceMenuItem[] {
    const activeProject = this.webhook()?.project;
    const canEdit = this.online() && !this.store.isBotActionBusy(this.actionKey('project'));
    const items: ChoiceMenuItem[] = [{
      key: 'wp-none',
      label: botV2Strings(this.lang()).noDefaultProject,
      selected: activeProject === undefined,
      enabled: canEdit,
      action: (): void => {
        this.setDefaultProject(null);
      },
    }];
    const choices = this.allProjectChoices();
    for (let i = 0; i < choices.length; i++) {
      const p = choices[i];
      items.push({
        key: `wp-${p.hostId ?? 'self'}-${p.path}`,
        label: p.name,
        selected: sameBotChannelProject(activeProject, p),
        enabled: canEdit,
        action: (): void => {
          this.setDefaultProject(p);
        },
      });
    }
    return items;
  }

  @Builder
  private ProjectMenu() {
    ChoiceMenu({ items: this.projectMenuItems(), lang: this.lang() });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        // Top bar
        Row({ space: 10 }) {
          Button() {
            BackArrow({ iconSize: 19, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .type(ButtonType.Circle)
          .width(38)
          .height(38)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick((): void => this.onBack());

          Column({ space: 1 }) {
            Text(this.webhook()?.name ?? 'Webhook')
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.bot() !== undefined) {
              Text(this.bot()!.name)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 });

        List({ space: 10 }) {
          if (this.webhook() !== undefined) {
            // Enable toggle & Endpoint URL
            ListItem() {
              Column({ space: 10 }) {
                Row() {
                  Text(botV2Strings(this.lang()).enabledLabel)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .layoutWeight(1)
                    .opacity(this.online() ? 1 : 0.45);
                  SettingSwitch({
                    on: this.webhook()!.enabled,
                    usable: this.online() && !this.store.isBotActionBusy(this.actionKey('enabled')),
                    onColor: this.palette.switchOn,
                    track: this.palette.track,
                    onSet: (val: boolean): Promise<boolean> => this.store.runBotAction(
                      this.actionKey('enabled'),
                      botActionFailedLead(val ? 'webhook_enable' : 'webhook_disable', this.lang()),
                      this.lang(),
                      async (): Promise<void> => {
                        await this.store.updateBotWebhook(this.hostId, this.botId, this.webhookId, { enabled: val });
                      },
                    ),
                  });
                }
                .width('100%');

                Row({ space: 8 }) {
                  Text(botV2Strings(this.lang()).webhookAuthLabel)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  Row() {
                    if (this.webhook()!.authMode === 'token' && (this.webhook()!.authHeader ?? '').length > 0) {
                      Text(this.webhook()!.authHeader!)
                        .fontSize(scaledFont(11, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .backgroundColor(this.palette.subtle)
                        .borderRadius(999);
                    }
                  }
                  .layoutWeight(1)
                  .justifyContent(FlexAlign.End);
                  Text(webhookAuthModeBadge(this.webhook()!.authMode, this.lang()))
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.webhook()!.authMode === 'none'
                      ? this.palette.warning
                      : this.palette.ink2)
                    .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
                    .backgroundColor(this.webhook()!.authMode === 'none'
                      ? this.palette.warningTint
                      : this.palette.subtle)
                    .borderRadius(999);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (this.endpointUrl().length > 0) {
                  Row({ space: 8 }) {
                    Text(this.endpointUrl())
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink2)
                      .maxLines(2)
                      .layoutWeight(1);
                    Text(botV2Strings(this.lang()).copyAction)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .onClick((): void => {
                        copyPlainText(this.endpointUrl());
                        this.store.showToast(botV2Strings(this.lang()).copiedAction, '', undefined, 'copy');
                      });
                  }
                  .width('100%')
                  .padding(10)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(10);
                }
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.card)
              .borderRadius(15)
              .border({ width: 0.5, color: this.palette.line });
            }

            // Config form
            ListItem() {
              Column({ space: 10 }) {
                TextInput({ text: this.nameDraft, placeholder: botV2Strings(this.lang()).webhookNamePlaceholder })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(11)
                  .height(42)
                  .onChange((v: string): void => { this.nameDraft = v; });

                Column({ space: 4 }) {
                  Row({ space: 6 }) {
                    Text(botV2Strings(this.lang()).instruction)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                    Text(requestStrings(this.lang()).requiredField)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.instructionValid() ? this.palette.ink3 : this.palette.dangerStrong);
                  }
                  .width('100%');

                  TextArea({ text: this.instructionDraft, placeholder: botV2Strings(this.lang()).webhookInstructionPlaceholder })
                    .placeholderColor(this.palette.faint)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(11)
                    .constraintSize({ minHeight: 84, maxHeight: 160 })
                    .border({
                      width: !this.instructionValid() ? 1 : 0,
                      color: this.palette.dangerStrong,
                    })
                    .onChange((v: string): void => { this.instructionDraft = v; });
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);

                Text(botV2Strings(this.lang()).webhookUntrustedPayloadNote)
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');

                BotGrantLevelPicker({
                  levels: botExternalGrantLevels(this.maxLevelDraft),
                  selected: this.maxLevelDraft,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  dangerFull: false,
                  radius: 9,
                  onSelect: (lvl: BotGrantLevel): void => { if (lvl !== 'full') this.maxLevelDraft = lvl; },
                });

                Column({ space: 6 }) {
                  Text(botV2Strings(this.lang()).webhookAuthLabel)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  Column({ space: 5 }) {
                    ForEach(BOT_WEBHOOK_AUTH_MODES, (mode: BotWebhookAuthMode) => {
                      Row({ space: 8 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          if (this.authModeDraft === mode) {
                            Column()
                              .width(8)
                              .height(8)
                              .borderRadius(4)
                              .backgroundColor(this.palette.control);
                          }
                        }
                        .width(16)
                        .height(16)
                        .borderRadius(8)
                        .border({
                          width: 1.2,
                          color: this.authModeDraft === mode
                            ? this.palette.control
                            : this.palette.faint,
                        });

                        Text(webhookAuthModeLabel(mode, this.lang()))
                          .fontSize(scaledFont(13, this.store.textSizeIndex))
                          .fontWeight(this.authModeDraft === mode ? FontWeight.Medium : FontWeight.Normal)
                          .fontColor(this.authModeDraft === mode ? this.palette.ink : this.palette.ink2)
                          .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                      .backgroundColor(this.authModeDraft === mode
                        ? this.palette.subtle
                        : Color.Transparent)
                      .borderRadius(10)
                      .border({
                        width: 0.5,
                        color: this.authModeDraft === mode
                          ? this.palette.line
                          : this.palette.lineSubtle,
                      })
                      .onClick((): void => { this.authModeDraft = mode; });
                    }, (mode: BotWebhookAuthMode): string => `wa-${mode}`);
                  }
                  .width('100%');

                  if (this.authModeDraft === 'token') {
                    Column({ space: 4 }) {
                      Text(botV2Strings(this.lang()).webhookAuthHeaderLabel)
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                      TextInput({
                        text: this.authHeaderDraft,
                        placeholder: botV2Strings(this.lang()).webhookAuthHeaderPlaceholder,
                      })
                        .placeholderColor(this.palette.faint)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink)
                        .backgroundColor(this.palette.subtle)
                        .borderRadius(10)
                        .height(38)
                        .border({
                          width: !isValidBotWebhookAuthHeaderInput(this.authHeaderDraft) ? 1 : 0,
                          color: this.palette.dangerStrong,
                        })
                        .onChange((v: string): void => { this.authHeaderDraft = v; });
                      if (!isValidBotWebhookAuthHeaderInput(this.authHeaderDraft)) {
                        Text(botV2Strings(this.lang()).webhookAuthHeaderInvalid)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.dangerStrong);
                      }
                      Text(botV2Strings(this.lang()).webhookAuthTokenHelp)
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%')
                    .alignItems(HorizontalAlign.Start)
                    .padding({ top: 4 });
                  }

                  if (this.authModeDraft === 'none') {
                    Row({ space: 7 }) {
                      YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                      Text(botV2Strings(this.lang()).webhookAuthNoneWarning)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.warning)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                    .backgroundColor(this.palette.warningTint)
                    .borderRadius(10)
                    .alignItems(VerticalAlign.Top);
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);

                TextInput({ text: this.callbackDraft, placeholder: botV2Strings(this.lang()).webhookCallbackPlaceholder })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(11)
                  .height(40)
                  .onChange((v: string): void => { this.callbackDraft = v; });

                Row({ space: 8 }) {
                  Text(botV2Strings(this.lang()).defaultProjectLabel)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink);
                  Text(this.webhook()!.project?.name ?? botV2Strings(this.lang()).noDefaultProject)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.End)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ top: 4, bottom: 4 })
                .enabled(this.online() && !this.store.isBotActionBusy(this.actionKey('project')))
                .opacity(this.online() && !this.store.isBotActionBusy(this.actionKey('project')) ? 1 : 0.45)
                .bindMenu(this.ProjectMenu);

                Button(botV2Strings(this.lang()).save, { type: ButtonType.Normal })
                  .width('100%')
                  .height(40)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.primaryBg)
                  .borderRadius(11)
                  .enabled(this.canSave())
                  .onClick((): void => { void this.saveConfig(); });
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.card)
              .borderRadius(15)
              .border({ width: 0.5, color: this.palette.line });
            }

            // Signing secret / static token rotation (hidden when authMode === 'none')
            if (this.webhook()!.authMode !== 'none') {
              ListItem() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(this.webhook()!.authMode === 'token'
                      ? botV2Strings(this.lang()).webhookTokenSecretLabel
                      : botV2Strings(this.lang()).signingSecretLabel)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(relativeTimeText(this.webhook()!.secretAt, this.lang()))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  Button(this.rotating ? '...' : botV2Strings(this.lang()).rotateSecretAction, { type: ButtonType.Normal })
                    .height(34)
                    .padding({ left: 12, right: 12 })
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(9)
                    .enabled(this.online() && !this.rotating)
                    .onClick((): void => { void this.rotateSecret(); });
                }
                .width('100%')
                .padding(14)
                .backgroundColor(this.palette.card)
                .borderRadius(15)
                .border({ width: 0.5, color: this.palette.line });
              }
            }

            // Recent deliveries
            if (this.deliveries().length > 0) {
              ListItem() {
                Column({ space: 8 }) {
                  Text(botV2Strings(this.lang()).recentDeliveriesHeader)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                  ForEach(this.deliveries().slice(0, 12), (del: BotWebhookDelivery) => {
                    Row({ space: 8 }) {
                      Column({ space: 3 }) {
                        Text(del.status === 'accepted'
                          ? (del.outcome ?? 'accepted')
                          : webhookCauseText(del.cause, del.reason, this.lang()))
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(del.status === 'accepted' ? this.palette.success : this.palette.dangerStrong)
                          .padding({ left: 7, right: 7, top: 1.5, bottom: 1.5 })
                          .backgroundColor(del.status === 'accepted' ? this.palette.successTint : this.palette.dangerTint)
                          .borderRadius(999)
                          .maxLines(1);
                        if (del.reason !== undefined && del.reason.length > 0) {
                          Text(del.reason)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .maxLines(2);
                        }
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start);
                      Text(relativeTimeText(del.at, this.lang()))
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .width('100%');
                  }, (d: BotWebhookDelivery): string => d.id);
                }
                .width('100%')
                .padding(14)
                .backgroundColor(this.palette.card)
                .borderRadius(15)
                .border({ width: 0.5, color: this.palette.line });
              }
            }

            // Delete button
            ListItem() {
              Button(botV2Strings(this.lang()).deleteWebhookAction, { type: ButtonType.Normal })
                .width('100%')
                .height(42)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.dangerStrong)
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(13)
                .enabled(this.online() && !this.store.isBotActionBusy(this.actionKey('delete')))
                .onClick((): void => this.confirmDelete());
            }
          }

          ListItem() {
            Column().height(28 + this.bottomInset);
          }
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 14, right: 14 })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%');

      if (this.rotatedSecret !== null) {
        BotWebhookSecretSheet({
          url: this.rotatedSecret.url,
          secret: this.rotatedSecret.secret,
          authMode: this.webhook()?.authMode ?? 'signature',
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.rotatedSecret = null; },
          onCopied: (msg: string): void => this.store.showToast(msg, '', undefined, 'copy'),
        });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
