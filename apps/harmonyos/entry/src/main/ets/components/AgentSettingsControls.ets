// The parts of an agent's settings that several pages show, or that ask before they act:
// - AgentSwitch: turns an agent on or off
// - AgentCompactCard: when its harness compacts a conversation, in the harness's own unit
// - AddAgentSheet: adds an agent to a harness that takes several

import { showAppAlert } from '../state/AppAlert';
import { isAgentNameTooLong, normalizedAgentName } from '@yuyu/kit';
import type { RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  ADDABLE_HARNESSES, compactLabel, compactRows, compactSteps, parseCompactInput,
} from '../state/AgentSettingsModel';
import type { AutoCompactRow, AutoCompactSettings } from '../state/SessionInfoModel';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { compactTitle, yuyuAgentText } from '../yuyu/YuyuAgentText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { showAppToast } from './ToastOverlay';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct AgentSwitch {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop @Watch('reset') on: boolean = true;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  // What the switch shows: `on` until the user moves it, and `on` again when the host refuses.
  @State shown: boolean = true;
  @State saving: boolean = false;

  aboutToDisappear(): void {
    this.closed = true;
  }

  aboutToAppear(): void {
    this.closed = false;
    this.reset();
  }

  private reset(): void {
    this.shown = this.on;
  }

  private label(): string {
    const account = this.store.hostRichAgentsByHost[this.hostId]?.find((a: RichAgentStatus): boolean => a.id === this.agentId);
    return [this.agentName, account?.account?.email ?? '', this.agentId].filter((s: string): boolean => !!s).join(' · ');
  }

  private choose(on: boolean): void {
    this.reset();
    if (on === this.on || this.saving || !this.usable) return;
    const hostId = this.hostId;
    const agentId = this.agentId;
    const current = this.store.hostAccountGuard(hostId, agentId, (): boolean =>
      !this.closed && this.hostId === hostId && this.agentId === agentId && this.on !== on);
    if (!current()) return;
    if (on) {
      void this.save(true, current);
      return;
    }
    const copy = yuyuAgentText(this.language);
    showAppAlert(this.getUIContext(), {
      title: copy.turnOffTitle.replace('{name}', this.label()),
      message: copy.turnOffMessage.replace('{host}', this.store.hostById(hostId)?.name ?? hostId),
      cancel: (): void => this.reset(),
      primaryButton: { value: hostAdminStrings(this.language).cancel, action: (): void => this.reset() },
      secondaryButton: {
        value: copy.turnOff,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.save(false, current); },
      },
    }, current, (): void => this.reset());
  }

  private async save(on: boolean, current: () => boolean): Promise<void> {
    if (!current() || this.saving) return;
    this.saving = true;
    try {
      await this.store.setHostAgentEnabled(this.hostId, this.agentId, on, current);
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.language, yuyuAgentText(this.language).changeFailed));
    } finally {
      this.saving = false;
      this.reset();
    }
  }

  build() {
    Toggle({ type: ToggleType.Switch, isOn: $$this.shown })
      .selectedColor(this.palette.switchOn)
      .accessibilityText(hostAdminStrings(this.language).agentEnabledLabel + ' ' + this.label())
      .enabled(this.usable && !this.saving && this.store.hostSettingsByHost[this.hostId]?.disabledAgents !== undefined &&
        this.store.hostRichAgentsByHost[this.hostId]?.some((a: RichAgentStatus): boolean =>
          a.id === this.agentId && a.registered !== false) === true)
      .onChange((on: boolean): void => this.choose(on));
  }
}

@Component
export struct AgentCompactCard {
  @Prop settings: AutoCompactSettings;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop usable: boolean = true;
  /** An undefined model means every model, and an undefined value the harness's own choice. */
  onSave: (model?: string, value?: number) => Promise<void> = async () => {};

  /** The row being changed: a model, '' for every model, or undefined for none. */
  @State editing: string | undefined = undefined;
  @State draft: string = '';
  @State saving: boolean = false;

  private valueText(row: AutoCompactRow): string {
    if (row.value !== undefined) return compactLabel(this.settings.unit, row.value);
    return row.other ?? yuyuAgentText(this.language).auto;
  }

  private toggle(row: AutoCompactRow): void {
    this.editing = this.editing === row.model ? undefined : row.model;
    this.draft = row.value !== undefined ? compactLabel(this.settings.unit, row.value) : '';
  }

  private async save(model: string, value?: number): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      await this.onSave(model.length > 0 ? model : undefined, value);
      this.editing = undefined;
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.language, yuyuAgentText(this.language).changeFailed));
    } finally {
      this.saving = false;
    }
  }

  private commitDraft(model: string): void {
    const value = parseCompactInput(this.settings, this.draft);
    if (value !== undefined) void this.save(model, value);
  }

  @Builder
  private Choice(label: string, chosen: boolean, model: string, value?: number) {
    Button(label)
      .height(30).padding({ left: 11, right: 11 }).borderRadius(15).margin({ right: 6, bottom: 6 })
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontColor(chosen ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(chosen ? this.palette.control : this.palette.subtle)
      .enabled(this.usable && !this.saving)
      .onClick((): void => { void this.save(model, value); });
  }

  @Builder
  private Editor(row: AutoCompactRow) {
    Column({ space: 8 }) {
      Flex({ wrap: FlexWrap.Wrap }) {
        this.Choice(yuyuAgentText(this.language).auto, row.value === undefined && row.other === undefined, row.model);
        ForEach(compactSteps(this.settings), (step: number) => {
          this.Choice(compactLabel(this.settings.unit, step), row.value === step, row.model, step);
        }, (step: number): string => `${step}:${row.value === step}:${this.saving}`);
      }.width('100%');
      Row({ space: 8 }) {
        TextInput({ text: $$this.draft, placeholder: yuyuAgentText(this.language).compactInput })
          .placeholderColor(this.palette.faint)
          .height(38).borderRadius(10).layoutWeight(1).backgroundColor(this.palette.subtle)
          .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink)
          .onSubmit((): void => this.commitDraft(row.model));
        Button(this.saving ? hostAdminStrings(this.language).loading : hostAdminStrings(this.language).save)
          .height(38).padding({ left: 14, right: 14 }).borderRadius(10)
          .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.onFill).backgroundColor(this.palette.control)
          .enabled(this.usable && !this.saving && parseCompactInput(this.settings, this.draft) !== undefined)
          .onClick((): void => this.commitDraft(row.model));
      }.width('100%');
      Text(yuyuAgentText(this.language).compactRange
        .replace('{min}', compactLabel(this.settings.unit, this.settings.min))
        .replace('{max}', compactLabel(this.settings.unit, this.settings.max)))
        .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
    }
    .alignItems(HorizontalAlign.Start).padding({ top: 4, bottom: 10 }).width('100%');
  }

  build() {
    Column({ space: 4 }) {
      Text(compactTitle(this.settings.unit, this.language))
        .fontSize(scaledFont(12.5, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink3);
      ForEach(compactRows(this.settings), (row: AutoCompactRow) => {
        Column() {
          Row({ space: 8 }) {
            Text(row.model.length === 0 ? yuyuAgentText(this.language).allModels : row.name ?? row.model)
              .fontSize(scaledFont(14.5, this.textSizeIndex)).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
            Text(this.valueText(row))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(row.value === undefined && row.other === undefined ? this.palette.ink3 : this.palette.ink2);
            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink3 });
          }
          .padding({ top: 10, bottom: 10 }).width('100%')
          .onClick((): void => this.toggle(row));
          if (this.editing === row.model) {
            this.Editor(row);
          }
        }.width('100%');
      }, (row: AutoCompactRow): string => `${row.model}:${row.value ?? ''}:${row.other ?? ''}`);
      Text(yuyuAgentText(this.language).nextSession)
        .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3);
    }
    .alignItems(HorizontalAlign.Start).width('100%');
  }
}

@Component
export struct AddAgentSheet {
  /** The computer's agents; those whose harness takes another one are offered. */
  @Prop agents: RichAgentStatus[] = [];
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** An undefined folder means a new one. */
  onAdd: (harnessId: string, name: string, folder?: string) => Promise<void> = async () => {};
  onClose: () => void = () => {};

  @State harnessId: string = '';
  @State name: string = '';
  @State folder: string = '';
  @State saving: boolean = false;
  @State errorText: string = '';

  aboutToAppear(): void {
    const offered = this.offered();
    if (offered.length > 0) this.harnessId = offered[0].id;
  }

  private offered(): RichAgentStatus[] {
    return this.agents.filter((agent: RichAgentStatus): boolean =>
      !agent.custom && agent.available && ADDABLE_HARNESSES.includes(agent.id));
  }

  private ready(): boolean {
    return !this.saving && normalizedAgentName(this.name) !== null &&
      this.offered().some((agent: RichAgentStatus): boolean => agent.id === this.harnessId);
  }

  private async submit(): Promise<void> {
    const name = normalizedAgentName(this.name);
    if (name === null || !this.ready()) return;
    this.saving = true;
    this.errorText = '';
    try {
      const folder = this.folder.trim();
      await this.onAdd(this.harnessId, name, folder.length > 0 ? folder : undefined);
      this.onClose();
    } catch (err) {
      this.errorText = rpcFailureWords(err, this.language, yuyuUiCopy(this.language).addAgentFailed);
    } finally {
      this.saving = false;
    }
  }

  @Builder
  private Label(text: string) {
    Text(text).fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.ink3).width('100%');
  }

  build() {
    Column({ space: 10 }) {
      Row() {
        Text(yuyuAgentText(this.language).addAgent)
          .fontSize(scaledFont(17, this.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
        Blank();
        Button(hostAdminStrings(this.language).cancel)
          .height(32).padding({ left: 12, right: 12 }).borderRadius(16)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
          .onClick((): void => this.onClose());
      }.width('100%');

      if (this.offered().length === 0) {
        Text(yuyuAgentText(this.language).noHarness)
          .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).width('100%');
      } else {
        this.Label(yuyuAgentText(this.language).harness);
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.offered(), (agent: RichAgentStatus) => {
            Button(agent.harnessName ?? agent.name)
              .height(32).padding({ left: 12, right: 12 }).borderRadius(16).margin({ right: 6, bottom: 6 })
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.harnessId === agent.id ? this.palette.onFill : this.palette.ink2)
              .backgroundColor(this.harnessId === agent.id ? this.palette.control : this.palette.card)
              .onClick((): void => { this.harnessId = agent.id; });
          }, (agent: RichAgentStatus): string => agent.id);
        }.width('100%');

        this.Label(yuyuAgentText(this.language).name);
        TextInput({ text: $$this.name })
          .height(44).borderRadius(12).backgroundColor(this.palette.card)
          .fontColor(this.palette.ink).fontSize(scaledFont(14.5, this.textSizeIndex));

        if (isAgentNameTooLong(this.name)) {
          Text(hostAdminStrings(this.language).agentNameTooLong)
            .fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.dangerStrong).width('100%');
        }

        this.Label(yuyuAgentText(this.language).folder);
        TextInput({ text: $$this.folder })
          .height(44).borderRadius(12).backgroundColor(this.palette.card)
          .fontColor(this.palette.ink).fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(14, this.textSizeIndex));
        this.Label(yuyuAgentText(this.language).folderHint);

        if (this.errorText.length > 0) {
          Text(this.errorText)
            .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.dangerStrong).width('100%');
        }

        Button(this.saving ? hostAdminStrings(this.language).loading : hostAdminStrings(this.language).add)
          .width('100%').height(44).borderRadius(14)
          .fontSize(scaledFont(15, this.textSizeIndex)).fontWeight(600).fontColor(this.ready() ? this.palette.onFill : '#FFFFFF')
          .backgroundColor(this.ready() ? this.palette.control : this.palette.disabled)
          .enabled(this.ready())
          .onClick((): void => { void this.submit(); });
      }
    }
    .padding(16).backgroundColor(this.palette.desk).width('100%');
  }
}
