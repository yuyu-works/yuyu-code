// MCP Server Elicitation cards (Form & URL Link) and collapsed ElicitationLine —
// ported from Kettu for iOS ElicitationCards.swift.

import {
  buildElicitationValues,
  canDrawElicitationForm,
  canSubmitElicitationForm,
  createElicitationDraft,
  displayYuyuServerName,
  permissionAllows,
  permissionOpenKey,
  permissionTitle,
  SIGHT_STEPS,
  TargetSight,
  validateElicitationField,
} from '@yuyu/kit';
import type {
  AnsweredField,
  ElicitationDraftState,
  ElicitationFormField,
  ElicitationFormValue,
  FormChoice,
  PermissionOption,
  PermissionRequest,
} from '@yuyu/kit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import type { AnswerOutcome, AppStore } from '../state/AppStore';
import type { AnswerCheck } from '@yuyu/kit';
import { evaluateAnswerOutcome } from '../state/RequestAnswerFeedback';
import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { showAppToast } from './ToastOverlay';
import { RequestAgentHeading, RequestChoiceMark, RequestDoneLine, RequestWaitingFooter } from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

function cloneTexts(source: Record<string, string>, key: string, value: string): Record<string, string> {
  const next: Record<string, string> = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) next[keys[i]] = source[keys[i]];
  next[key] = value;
  return next;
}

function cloneBooleans(source: Record<string, boolean>, key: string, value: boolean): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) next[keys[i]] = source[keys[i]];
  next[key] = value;
  return next;
}

function cloneLists(source: Record<string, string[]>, key: string, value: string[]): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) next[keys[i]] = source[keys[i]];
  next[key] = value;
  return next;
}

export interface LinkApproval {
  store: AppStore;
  sessionId: string;
  check: AnswerCheck;
  pendingRead?: () => Promise<boolean> | undefined;
  visible: () => boolean;
  current: () => boolean;
  finish?: () => void;
}

@Component
export struct ElicitationCard {
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('linkChanged') hostForeground: boolean = true;
  private linkRevision: number = 0;
  linkApproval?: () => LinkApproval;
  @Prop @Watch('syncSight') request: PermissionRequest;
  @Prop hostName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop online: boolean = true;
  @Prop isDark: boolean = false;
  @Prop answersInDock: boolean = false;
  @Prop fieldAnchorPrefix: string = '';
  @State draft: ElicitationDraftState = { texts: {}, booleans: {}, lists: {}, touched: {} };
  @State expandedSettled: boolean = false;
  @State private pendingRev: number = 0;
  private sight: TargetSight = new TargetSight();
  private pending: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingRev++;
  });
  onSubmitForm: (requestId: string, values: Record<string, ElicitationFormValue>) => Promise<void> = async () => {};
  onRespondOption: (requestId: string, optionId: string) => Promise<void> = async () => {};
  onFieldFocus: (fieldId: string) => void = () => {};
  onFieldBlur: (fieldId: string) => void = () => {};

  private inputFieldId(key: string): string {
    return this.fieldAnchorPrefix.length > 0 ? `${this.fieldAnchorPrefix}:elicit:${key}` : '';
  }

  aboutToAppear(): void {
    const fields = this.request.elicitation?.fields;
    if (fields !== undefined && fields.length > 0) {
      this.draft = createElicitationDraft(fields);
    }
  }

  aboutToDisappear(): void {
    this.pending.dispose();
    this.sight.forget();
  }

  linkChanged(): void {
    this.linkRevision++;
  }

  syncSight(): void {
    this.linkChanged();
    if (this.request.resolvedOptionId !== undefined) this.sight.forget();
    else this.sight.sync(permissionOpenKey(this.request), true);
  }

  private isBusy(): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isGroupPending('elicitation');
  }

  private isKeySpinning(key: string): boolean {
    const _rev = this.pendingRev;
    void _rev;
    return this.pending.isShowingSpinner(key);
  }

  private serverName(): string {
    const server = this.request.elicitation?.server ?? this.request.askedElicitation?.server;
    if (server !== undefined) return displayYuyuServerName(server, this.lang === 'zh-CN');
    return permissionTitle(this.request, this.lang);
  }

  private fields(): ElicitationFormField[] {
    return this.request.elicitation?.fields ?? [];
  }

  private unsupportedFieldSummary(): string {
    const names: string[] = [];
    const list = this.fields();
    for (let i = 0; i < list.length; i++) {
      if (list[i].kind === 'unsupported') {
        names.push(list[i].title.length > 0 ? list[i].title : list[i].key);
      }
    }
    return names.length > 0 ? names.join(', ') : 'unsupported';
  }

  private declineOption(): PermissionOption | undefined {
    return this.request.options.find((o: PermissionOption): boolean => !permissionAllows(o.kind));
  }

  private allowOption(): PermissionOption | undefined {
    return this.request.options.find((o: PermissionOption): boolean => permissionAllows(o.kind));
  }

  private setText(key: string, value: string): void {
    this.draft = {
      texts: cloneTexts(this.draft.texts, key, value),
      booleans: this.draft.booleans,
      lists: this.draft.lists,
      touched: cloneBooleans(this.draft.touched, key, true),
    };
  }

  private setBool(key: string, value: boolean): void {
    this.draft = {
      texts: this.draft.texts,
      booleans: cloneBooleans(this.draft.booleans, key, value),
      lists: this.draft.lists,
      touched: cloneBooleans(this.draft.touched, key, true),
    };
  }

  private toggleMulti(key: string, value: string): void {
    const current = this.draft.lists[key] ?? [];
    const next = current.includes(value)
      ? current.filter((v: string): boolean => v !== value)
      : current.concat([value]);
    this.draft = {
      texts: this.draft.texts,
      booleans: this.draft.booleans,
      lists: cloneLists(this.draft.lists, key, next),
      touched: cloneBooleans(this.draft.touched, key, true),
    };
  }

  private fieldError(field: ElicitationFormField): string {
    if (this.draft.touched[field.key] !== true) return '';
    const err = validateElicitationField(field, this.draft);
    if (err === undefined) return '';
    const s = requestStrings(this.lang);
    switch (err) {
      case 'required': return s.requiredField;
      case 'min_length': return s.minLengthError.replace('{n}', String(field.minLength ?? 0));
      case 'max_length': return s.maxLengthError.replace('{n}', String(field.maxLength ?? 0));
      case 'invalid_email': return s.invalidEmail;
      case 'invalid_uri': return s.invalidUrl;
      case 'invalid_number': return s.invalidNumber;
      case 'invalid_integer': return s.invalidInteger;
      case 'below_min':
      case 'above_max': return s.rangeError;
      case 'too_few_items':
      case 'too_many_items': return s.selectionCountError;
      default: return s.invalidValue;
    }
  }

  private openExternalUrl(url: string): void {
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      openGuardedExternalLink(ctx, url, this.lang, { appLinkingOnly: false });
    } catch { /* ignore */ }
  }

  private submitForm(): void {
    if (!this.online || this.isBusy() || !canSubmitElicitationForm(this.fields(), this.draft)) return;
    const values = buildElicitationValues(this.fields(), this.draft);
    void this.pending.run(
      'submit',
      async (): Promise<void> => {
        await this.onSubmitForm(this.request.requestId, values);
      },
      {
        groupKey: 'elicitation',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private decline(): void {
    const opt = this.declineOption();
    if (!this.online || this.isBusy() || opt === undefined) return;
    void this.pending.run(
      'decline',
      async (): Promise<void> => {
        await this.onRespondOption(this.request.requestId, opt.optionId);
      },
      {
        groupKey: 'elicitation',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert', 3.0);
        },
      },
    );
  }

  private async openUrlAndAllow(): Promise<void> {
    const url = this.request.elicitation?.url;
    const opt = this.allowOption();
    if (!url || !this.hostForeground || !this.online || this.isBusy() || !opt) return;
    const approval = this.linkApproval?.();
    if (!approval || !approval.current()) return;
    const requestId = this.request.requestId;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const revision = this.linkRevision;
    const current = (): boolean => this.linkRevision === revision && this.hostForeground && this.online &&
      this.request.requestId === requestId && this.request.elicitation?.url === url && approval.current();
    let outcome: AnswerOutcome | undefined;
    const result = await this.pending.run('open', async (): Promise<void> => {
      const reading = approval.pendingRead?.();
      if (reading && (!await reading || !current())) return;
      outcome = await approval.store.resolveLink(approval.sessionId, requestId, opt.optionId, url, approval.check,
        { context, visible: approval.visible });
    }, {
      groupKey: 'elicitation', timeoutMs: 15000,
      onError: (err: Error, timedOut: boolean): void => {
        if (current()) showAppToast(pendingErrorMessage(err, timedOut, this.lang), '', undefined, 'alert', 3.0);
      },
    });
    if (result.status !== 'completed' || !current() || outcome === undefined) return;
    const decision = evaluateAnswerOutcome(outcome, this.lang);
    if (decision.leaveRequest) approval.finish?.();
    else showAppToast(decision.message, '', undefined, 'alert', 3.0);
  }

  private settledLineText(): string {
    const s = requestStrings(this.lang);
    const server = this.serverName();
    if (this.request.resultKind === 'cancelled') return s.cancelled;
    if (this.request.resultKind === 'withdrawn') return s.withdrawn;
    const allowed = permissionAllows(this.request.resultKind);
    if (!allowed) return s.declinedForm.replace('{server}', server);
    const isUrl = this.request.askedElicitation?.kind === 'url' || this.request.elicitation?.kind === 'url';
    return isUrl ? s.allowed : s.submittedForm.replace('{server}', server);
  }

  build() {
    if (this.request.resolvedOptionId !== undefined) {
      Column({ space: 6 }) {
        RequestDoneLine({
          icon: permissionAllows(this.request.resultKind) ? 'check-circle' : 'x-circle',
          tone: permissionAllows(this.request.resultKind) ? 'ok' : 'muted',
          text: this.settledLineText(),
          deviceName: this.request.answeredDevice?.name ?? '',
          trailingLabel: (this.request.answeredFields?.length ?? 0) > 0
            ? (this.expandedSettled ? requestStrings(this.lang).hideValues : requestStrings(this.lang).showValues)
            : (this.request.askedElicitation?.url !== undefined ? requestStrings(this.lang).openAgain : ''),
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          onTrailingClick: (): void => {
            if ((this.request.answeredFields?.length ?? 0) > 0) {
              this.expandedSettled = !this.expandedSettled;
            } else if (this.request.askedElicitation?.url !== undefined) {
              this.openExternalUrl(this.request.askedElicitation.url);
            }
          },
        });

        if (this.expandedSettled && (this.request.answeredFields?.length ?? 0) > 0) {
          Column({ space: 6 }) {
            ForEach(this.request.answeredFields ?? [], (item: AnsweredField, idx: number) => {
              Row({ space: 8 }) {
                Text(item.title)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width(96)
                  .maxLines(2);
                Text(item.value)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            }, (_f: AnsweredField, idx: number): string => `af-${idx}`);
          }
          .width('100%')
          .padding(11)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else if (this.request.elicitation?.kind === 'url') {
      Column({ space: 0 }) {
        Column({ space: 9 }) {
          RequestAgentHeading({
            icon: 'mcp',
            title: requestStrings(this.lang).asksForInput.replace('{server}', this.serverName()),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if ((this.request.elicitation.message?.length ?? 0) > 0) {
            Text(this.request.elicitation.message)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          }
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.control });
            Text(this.request.elicitation.url ?? '')
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.control)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .onClick((): void => {
            if ((this.request.elicitation?.url?.length ?? 0) > 0) {
              this.openExternalUrl(this.request.elicitation!.url!);
            }
          });
        }
        .width('100%')
        .padding(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.line).strokeWidth(0.5);
          Row({ space: 8 }) {
            if (this.declineOption() !== undefined) {
              Button() {
                Row({ space: 5 }) {
                  if (this.isKeySpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                  }
                  Text(requestStrings(this.lang).decline)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
              }
                .layoutWeight(1)
                .height(38)
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .opacity(this.online && (!this.isBusy() || this.isKeySpinning('decline')) ? 1 : 0.55)
                .onClick((): void => this.decline());
            }
            Button() {
              Row({ space: 6 }) {
                if (this.isKeySpinning('open')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).openPage)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .opacity(this.online && (!this.isBusy() || this.isKeySpinning('open')) ? 1 : 0.55)
              .onClick((): void => { void this.openUrlAndAllow(); });
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          RequestWaitingFooter({ palette: this.palette, lang: this.lang, textSizeIndex: this.textSizeIndex });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(permissionOpenKey(this.request), part, true);
      });
    } else {
      // Form elicitation card (editable inline, submitted via card or dock)
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          RequestAgentHeading({
            icon: 'mcp',
            title: requestStrings(this.lang).asksForInput.replace('{server}', this.serverName()),
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            isDark: this.isDark,
          });
          if ((this.request.elicitation?.message?.length ?? 0) > 0) {
            Text(this.request.elicitation?.message ?? '')
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
          }

          if (canDrawElicitationForm(this.fields())) {
            ForEach(this.fields(), (field: ElicitationFormField) => {
              Column({ space: 5 }) {
                Row({ space: 4 }) {
                  Text(field.title)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (field.required) {
                    Text('*')
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontColor(this.palette.dangerStrong);
                  }
                }
                if (field.description !== undefined && field.description.length > 0) {
                  Text(field.description)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }

                if (field.kind === 'text' || field.kind === 'number') {
                  TextInput({
                    text: this.draft.texts[field.key] ?? '',
                    placeholder: field.format ?? field.title,
                  })
                    .id(this.inputFieldId(field.key))
                    .type(field.kind === 'number'
                      ? InputType.NUMBER_DECIMAL
                      : (field.format === 'email' ? InputType.Email : InputType.Normal))
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(10)
                    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                    .enabled(this.online && !this.isBusy())
                    .onFocus((): void => {
                      const id = this.inputFieldId(field.key);
                      if (id.length > 0) this.onFieldFocus(id);
                    })
                    .onBlur((): void => {
                      const id = this.inputFieldId(field.key);
                      if (id.length > 0) this.onFieldBlur(id);
                    })
                    .onDisAppear((): void => {
                      const id = this.inputFieldId(field.key);
                      if (id.length > 0) this.onFieldBlur(id);
                    })
                    .onChange((val: string): void => this.setText(field.key, val));
                } else if (field.kind === 'boolean') {
                  Row() {
                    Toggle({ type: ToggleType.Switch, isOn: this.draft.booleans[field.key] === true })
                      .selectedColor(this.palette.switchOn)
                      .enabled(this.online && !this.isBusy())
                      .onChange((isOn: boolean): void => this.setBool(field.key, isOn));
                  }
                  .width('100%');
                } else if (field.kind === 'choice') {
                  Column({ space: 4 }) {
                    ForEach(field.choices ?? [], (opt: FormChoice) => {
                      Row({ space: 8 }) {
                        RequestChoiceMark({
                          multi: false,
                          checked: (this.draft.texts[field.key] ?? '') === opt.value,
                          palette: this.palette,
                        });
                        Text(opt.label)
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontColor(this.palette.ink)
                          .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 8, right: 8, top: 7, bottom: 7 })
                      .borderRadius(9)
                      .backgroundColor((this.draft.texts[field.key] ?? '') === opt.value
                        ? this.palette.controlTint : Color.Transparent)
                      .onClick((): void => {
                        if (this.online && !this.isBusy()) this.setText(field.key, opt.value);
                      });
                    }, (opt: FormChoice): string => `${field.key}-${opt.value}`);
                  }
                  .width('100%');
                } else if (field.kind === 'choices') {
                  Column({ space: 4 }) {
                    ForEach(field.choices ?? [], (opt: FormChoice) => {
                      Row({ space: 8 }) {
                        RequestChoiceMark({
                          multi: true,
                          checked: (this.draft.lists[field.key] ?? []).includes(opt.value),
                          palette: this.palette,
                        });
                        Text(opt.label)
                          .fontSize(scaledFont(13.5, this.textSizeIndex))
                          .fontColor(this.palette.ink)
                          .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 8, right: 8, top: 7, bottom: 7 })
                      .borderRadius(9)
                      .backgroundColor((this.draft.lists[field.key] ?? []).includes(opt.value)
                        ? this.palette.controlTint : Color.Transparent)
                      .onClick((): void => {
                        if (this.online && !this.isBusy()) this.toggleMulti(field.key, opt.value);
                      });
                    }, (opt: FormChoice): string => `${field.key}-${opt.value}`);
                  }
                  .width('100%');
                }

                if (this.fieldError(field).length > 0) {
                  Text(this.fieldError(field))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }, (field: ElicitationFormField): string => field.key);
          } else {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'info', iconSize: 15, tint: this.palette.ink3 });
              Text(requestStrings(this.lang).elicitationUnsupportedNotice
                .replace('{types}', this.unsupportedFieldSummary())
                .replace('{host}', this.hostName.length > 0 ? this.hostName : (this.lang === 'zh-CN' ? '电脑' : 'your computer')))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .lineHeight(scaledFont(18.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .padding(10)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .alignItems(VerticalAlign.Top);
          }
        }
        .width('100%')
        .padding(12);

        Divider().color(this.palette.line).strokeWidth(0.5);

        Row({ space: 8 }) {
          if (this.declineOption() !== undefined) {
            Button() {
              Row({ space: 5 }) {
                if (this.isKeySpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).decline)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.danger);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy())
              .opacity(this.online && (!this.isBusy() || this.isKeySpinning('decline')) ? 1 : 0.55)
              .onClick((): void => this.decline());
          }
          if (canDrawElicitationForm(this.fields())) {
            Button() {
              Row({ space: 6 }) {
                if (this.isKeySpinning('submit')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(requestStrings(this.lang).submit)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(38)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(this.online && !this.isBusy() && canSubmitElicitationForm(this.fields(), this.draft))
              .opacity(this.online && canSubmitElicitationForm(this.fields(), this.draft) && (!this.isBusy() || this.isKeySpinning('submit')) ? 1 : 0.55)
              .onClick((): void => this.submitForm());
          }
        }
        .width('100%')
        .padding(10);
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(permissionOpenKey(this.request), part, true);
      });
    }
  }
}
