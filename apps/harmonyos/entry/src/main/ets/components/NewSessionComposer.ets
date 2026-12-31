// New session's composer, part for part as Kettu for iOS's NewSessionView draws it: the field's
// card in a tray — the task box, +, the mode chip, the model chip and the send face — and under
// it the tray's row, naming the computer, the project and where the session works.
// ComposerMenuLayer is the matching overlay the page draws over everything: the mode, model,
// computer and project menus in cards right at their buttons, as on iOS.

import { VoiceButton, VoiceRecordingBar } from './VoiceRecordingBar';
import { supportsVoiceInput } from '../state/SystemVoiceInput';
import { VOLCENGINE_SELECTED } from '../state/VoiceVault';
import type { KeepAccountVoice, KeepVoice, VoiceDraft } from '../state/VoiceInputController';
import { modelRefreshFailedText, noSentMessagesText, sentMessagesText, workflowAttachmentHint } from '../yuyu/YuyuSessionText';
import type { SentText } from '../state/ComposerInput';
import { camera } from '@kit.CameraKit';
import type {
  BotGrantLevel,
  BoundModelProvider,
  ConfigChoice,
  HostModelProvider,
  HostSummary,
  MentionQuery,
  ModelWords,
  SessionCommand,
  SessionConfig,
  SessionProviderView,
  SessionSummary,
} from '@yuyu/kit';
import {
  activeChoice,
  activeSpeed,
  filterSlashCommands,
  isBooleanOption,
  mentionQueryAt,
  modeMenuPickAction,
  modelLine,
  modelNameOnly,
  replaceMentionQuery,
  shownEffortName,
  ultracodeOn,
  wordedText,
} from '@yuyu/kit';
import type { LiveAgent, LiveProject } from '../state/LiveSessions';
import type { DraftTile } from '../state/AttachmentDraft';
import type { CarriedDocument } from '../state/SessionRoles';
import type { AttachmentSource } from '../state/AttachmentPicker';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { HostIcon } from './HostIcon';
import { ConnectionMark } from './ConnectionMark';
import { MentionList } from './MentionList';
import type { MentionPickPayload, PluginMentionGroupResult } from './MentionList';
import { TurnDots } from './TurnDots';
import { DashedFolder, ModelNameLine, OnlineMark, TrayItem } from './ComposerParts';
import { ProjectIconMark } from './ProjectIconMark';
import { isFullAccessMode, ModeMenuCard, modeIconOf } from './ModeMenuCard';
import { ModelMenuCard } from './ModelMenuCard';
import {
  modelMenuNoModelsText,
  modelMenuOfflineText,
  modelMenuSignedOutText,
} from '../yuyu/YuyuModelMenuText';
import type { MenuStrings } from './ModelMenuCard';
import type { DraftImageReader } from '../state/AttachmentPreview';
import { AttachmentTray } from './AttachmentTray';
import { CarriedDocuments } from './CarriedDocuments';
import { attachmentsReady } from '../state/AttachmentDraft';
import { BOTTOM_INSET_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { BackStep } from './BackStep';
import { minTouchRegion } from '../theme/TouchRegion';

/** The icons of the tray's row and the gaps around them. */
const TRAY_MARKS = 99;
const CONTROLS_ROW_PADDING_VP: number = 16;
const CONTROLS_ROW_GAP_VP: number = 4;
const ATTACH_BUTTON_VP: number = 34;
const MODE_CHIP_CHROME_VP: number = 30;
const WORKFLOW_BUTTON_VP: number = 30;
const MODEL_SLOT_MIN_VP: number = 86;
const VOICE_BUTTON_VP: number = 34;
const SEND_BUTTON_VP: number = 34;
const MODE_LABEL_MAX_VP: number = 180;

export type ComposerCardKind = 'none' | 'mode' | 'model' | 'computer' | 'project' | 'commands' | 'history';

/** Where the rows the menus anchor to are, in window coordinates, in vp. */
export interface ComposerGeometry {
  controlsY: number;
  trayItemY: number;
  composerY: number;
}

/** The composer's send button: gray while there is nothing to send, the blue tint once there is. */
@Component
struct SendFace {
  @Prop ready: boolean = false;
  @Prop starting: boolean = false;
  @Prop palette: ThemePalette;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.starting) {
        TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16 });
      } else {
        YuyuIcon({ icon: 'send-up', iconSize: 17, tint: this.ready ? this.palette.primaryInk : this.palette.threadFaint });
      }
    }
    .width(34)
    .height(34)
    .borderRadius(17)
    .backgroundColor(this.ready ? this.palette.primaryBg : this.palette.selected);
  }
}

@Component
export struct NewSessionComposer {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @StorageProp(VOLCENGINE_SELECTED) voiceCloud: boolean = false;
  @State private voice: VoiceDraft | null = null;
  @State private controlsWide: number = 0;
  /** What the tray's row has between its paddings. */
  @State private trayWide: number = 0;
  @State private modelSlotWide: number = 0;
  editor: TextAreaController = new TextAreaController();
  @Prop text: string = '';
  currentHost: () => string = (): string => this.host?.id ?? '';
  currentPrompt: () => string = (): string => this.text;
  @Prop parent: SessionSummary | undefined = undefined;
  @Prop returnToSend: boolean = false;
  @Prop items: DraftTile[] = [];
  /** What a workflow made, to go along with the first message. */
  @Prop documents: CarriedDocument[] = [];
  /** A word on the draft at the end of the tray, in place of the worktree. */
  @Prop note: string = '';
  onRemoveDocument: (link: string) => void = () => {};
  @Prop draftHost: string = '';
  @Prop draftOwner: string = '';
  keepVoice?: KeepVoice;
  keepAccountVoice?: KeepAccountVoice;
  voiceRevision?: (id: string) => number;
  @Prop readUnsupported: boolean = false;
  readDraftImage?: DraftImageReader;
  @Prop canAttach: boolean = false;
  @Prop enabledState: boolean = false;
  @Prop blockedLabel: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop host: HostSummary | undefined = undefined;
  @Prop project: LiveProject | undefined = undefined;
  @Prop noProject: boolean = false;
  @Prop hostsCount: number = 0;
  @Prop agents: LiveAgent[] = [];
  @Prop agentId: string = '';
  @Prop config: SessionConfig[] = [];
  @Prop activeProvider: SessionProviderView | null = null;
  /** The words for the chosen model; null while it is not known. */
  @Prop modelWords: ModelWords | null = null;
  @Prop officialDisabled: boolean = false;
  @Prop hasUsableProvider: boolean = false;
  @Prop starting: boolean = false;
  @Prop openCard: ComposerCardKind = 'none';
  @Prop worktreeLabel: string = '';
  @Prop worktreeActive: boolean = false;
  @Prop canPickWorktree: boolean = false;
  @Prop workflowMode: boolean = false;
  @Prop workflowName: string = '';
  @Prop hasWorkflows: boolean = false;
  /** When true (v21 block layout), hides the bottom Computer/Project/Local tray row. */
  @Prop hideLocationRow: boolean = false;
  @Prop commands: SessionCommand[] = [];
  @Prop mentionFiles: string[] = [];
  @Prop mentionPluginGroups: PluginMentionGroupResult[] = [];
  @Prop mentionSearching: boolean = false;
  onText: (text: string) => void = () => {};
  onRemoveAttachment: (key: string) => void = () => {};
  onSend: () => void = () => {};
  onCardToggle: (kind: ComposerCardKind) => void = () => {};
  onTapWorktree: () => void = () => {};
  onTapWorkflow: () => void = () => {};
  onMentionQuery: (query: string | null) => void = () => {};
  onPickMention: (payload: MentionPickPayload) => void = () => {};
  onGeometry: (geometry: ComposerGeometry) => void = () => {};
  @State private caret: number = 0;
  @State private activeMention: MentionQuery | null = null;
  private controlsY: number = 0;
  private trayItemY: number = 0;
  private composerY: number = 0;

  private voiceDraft(): VoiceDraft {
    return { id: this.draftOwner, target: this.currentHost(), text: this.currentPrompt(), caret: this.caret };
  }

  private updateMentionDetection(value: string, caretPos: number): void {
    const found = mentionQueryAt(value, caretPos);
    const prevQuery = this.activeMention?.query ?? null;
    const nextQuery = found !== null ? found.query : null;
    this.activeMention = found;
    if (prevQuery !== nextQuery) {
      this.onMentionQuery(nextQuery);
    }
  }

  private matchingSlashCommands(): SessionCommand[] {
    if (this.activeMention !== null || this.commands.length === 0) return [];
    return filterSlashCommands(this.text, this.commands).slice(0, 8);
  }

  private handleMentionPick(payload: MentionPickPayload): void {
    const active = this.activeMention;
    if (active === null) return;
    const replaced = replaceMentionQuery(this.text, active, payload.replacement);
    this.activeMention = null;
    this.onMentionQuery(null);
    this.onText(replaced.text);
    this.caret = replaced.caret;
    this.onPickMention(payload);
    setTimeout((): void => this.editor.caretPosition(replaced.caret), 0);
  }

  @Builder
  private SlashPopup() {
    Column({ space: 2 }) {
      ForEach(this.matchingSlashCommands(), (cmd: SessionCommand) => {
        Row({ space: 8 }) {
          Text(cmd.inputHint ? `/${cmd.name} ${cmd.inputHint}` : `/${cmd.name}`)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '75%' })
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink);
          if (cmd.description.length > 0) {
            Text(cmd.description)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(10)
        .onClick((): void => {
          const filled = `/${cmd.name} `;
          this.onText(filled);
          this.caret = filled.length;
          setTimeout((): void => this.editor.caretPosition(filled.length), 0);
        });
      }, (cmd: SessionCommand): string => JSON.stringify([cmd.name, cmd.description, cmd.inputHint]));
    }
    .width('100%')
    .padding(4)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 14, color: '#20000000', offsetY: -3 });
  }

  private modeOption(): SessionConfig | undefined {
    return this.config.find((option: SessionConfig): boolean => option.category === 'mode' && !isBooleanOption(option));
  }

  private canStart(): boolean {
    return this.enabledState && !this.starting && attachmentsReady(this.items);
  }

  private measure(): void {
    this.onGeometry({ controlsY: this.controlsY, trayItemY: this.trayItemY, composerY: this.composerY });
  }

  build() {
    Column({ space: 0 }) {
      // Inline `@` mention autocomplete popup
      if (this.activeMention !== null) {
        Column() {
          MentionList({
            query: this.activeMention.query,
            files: this.mentionFiles,
            browserTabs: [],
            terminals: [],
            devices: [],
            pluginGroups: this.mentionPluginGroups,
            searching: this.mentionSearching,
            palette: this.palette,
            language: this.strings.language,
            textSizeIndex: this.textSizeIndex,
            onPick: (payload: MentionPickPayload): void => this.handleMentionPick(payload),
          });
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      } else if (this.matchingSlashCommands().length > 0) {
        Column() {
          this.SlashPopup();
        }
        .width('100%')
        .padding({ left: 10, right: 10, bottom: 6 });
      }

      Column() {
        Column({ space: 0 }) {
          if (this.documents.length > 0) {
            CarriedDocuments({
              documents: this.documents, palette: this.palette, language: this.strings.language,
              textSizeIndex: this.textSizeIndex, onRemove: (link: string): void => this.onRemoveDocument(link),
            });
          }
          if (this.items.length > 0) {
            if (this.workflowMode) {
              Text(workflowAttachmentHint(this.strings.language))
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .padding({ left: 12, right: 12, top: 8 });
            }
            AttachmentTray({
              draftHost: this.draftHost, draftOwner: this.draftOwner, readUnsupported: this.readUnsupported,
              readDraftImage: this.readDraftImage,
              items: this.items, palette: this.palette, strings: this.strings, textSizeIndex: this.textSizeIndex,
              onRemoveAttachment: (key: string): void => this.onRemoveAttachment(key),
            });
          }
          TextArea({ placeholder: this.parent === undefined ? this.strings.nsDescribeTask :
            (this.strings.language === 'zh-CN' ? '要它做什么？' : 'What should it do?'), text: this.text, controller: this.editor })
            .enabled(this.voice === null)
            .fontSize(scaledFont(16, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .enterKeyType(this.returnToSend ? EnterKeyType.Send : EnterKeyType.NEW_LINE)
            .constraintSize({ minHeight: 53, maxHeight: 160 })
            .width('100%')
            .padding({ left: 14, right: 14, bottom: 2 })
            .onTouch((event: TouchEvent): void => event.stopPropagation())
            .onTextSelectionChange((_start: number, end: number): void => {
              this.caret = end;
              this.updateMentionDetection(this.text, end);
            })
            .onSubmit((): void => { if (this.returnToSend && this.canStart()) this.onSend(); })
            .onChange((value: string): void => {
              this.onText(value);
              const nextCaret = value.length;
              this.caret = nextCaret;
              this.updateMentionDetection(value, nextCaret);
            });
        if (this.voice !== null) {
          VoiceRecordingBar({
            original: this.voice, target: this.host?.id ?? '',
            palette: this.palette, language: this.strings.language, editor: this.editor,
            draft: (): VoiceDraft => this.voiceDraft(),
            keepAccountVoice: this.keepAccountVoice, voiceRevision: this.voiceRevision,
            keepVoice: this.keepVoice, connected: this.host !== undefined,
            insert: (text: string, caret: number): void => {
              this.caret = caret;
              this.onText(text);
              this.updateMentionDetection(text, caret);
            },
            onClose: (): void => { this.voice = null; },
          });
        }
        Row({ space: 4 }) {
          if (!this.workflowMode) {
            this.AttachButton();
          }
          if (this.workflowName.length > 0) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'flowchart', iconSize: 13, tint: this.palette.control });
              Text(this.workflowName)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: 130 });
              YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.control });
            }
            .constraintSize({ minHeight: 30 })
            .padding({ left: 9, right: 8, top: 4, bottom: 4 })
            .borderRadius(15)
            .backgroundColor(this.palette.controlTint)
            .alignItems(VerticalAlign.Center)
            .responseRegion(minTouchRegion(30))
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => this.onTapWorkflow());
          } else {
            this.ModeChip();
            if (this.hasWorkflows) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'flowchart', iconSize: 15, tint: this.palette.threadMuted })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(30)
              .height(30)
              .borderRadius(15)
              .backgroundColor(this.palette.subtle)
              .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(workflowCopy(this.strings.language).workflowsTitle)
              .onClick((): void => this.onTapWorkflow());
            }
          }
          Row() {
            if (this.workflowName.length === 0) {
              this.ModelChip();
            }
          }
          .layoutWeight(1)
          .justifyContent(FlexAlign.End)
          .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
            if (typeof next.width === 'number' && next.width > 0) this.modelSlotWide = next.width;
          });
          if (!this.starting && this.parent === undefined) {
            VoiceButton({
              palette: this.palette, language: this.strings.language,
              onStart: (): void => { this.voice = this.voiceDraft(); },
            });
          }
          Row() {
            if (this.blockedLabel) {
              Text(this.blockedLabel)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .padding({ left: 8, right: 8 })
                .constraintSize({ minHeight: 34 })
                .borderRadius(17).backgroundColor(this.palette.selected);
            } else {
              SendFace({ ready: this.enabledState && !this.starting && attachmentsReady(this.items), starting: this.starting, palette: this.palette });
            }
          }
          .onClick(() => {
            if (this.canStart()) this.onSend();
          })
          .enabled(this.enabledState && !this.starting && attachmentsReady(this.items))
          .accessibilityText(this.blockedLabel || this.strings.nsStartSession);
        }
        .visibility(this.voice === null ? Visibility.Visible : Visibility.None)
        .width('100%')
        .padding({ left: 8, right: 8, bottom: 8 })
        .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
          if (typeof next.width === 'number' && next.width > 0) this.controlsWide = next.width;
        })
        .onAreaChange((_old: Area, next: Area): void => {
          this.controlsY = Number(next.globalPosition.y);
          this.measure();
        });
      }
      .width('100%')
      .padding({ top: 7 })
      .backgroundColor(this.palette.card)
      .borderRadius(25)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 6, color: '#12000000', offsetY: 2 })
      .clip(true);

      // The tray's row: hidden in v21 block layout; preserved for NewSubSessionPage and legacy mode.
      if (this.parent !== undefined) {
        Row({ space: 5 }) {
          Stack({ alignContent: Alignment.TopEnd }) {
            HostIcon({ platform: this.host?.platform ?? '', iconSize: 14, tint: this.palette.ink3 });
            ConnectionMark({ signal: this.host?.signal ?? (this.host && this.host.connection !== 'offline' ? 'connected' : 'offline'),
              palette: this.palette, dotSize: 5 }).offset({ x: 3, y: -3 });
          }.margin({ right: 3 });
          Text(this.host?.name ?? this.parent.hostName)
            .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '28%' });
          Text('/').fontSize(13).fontColor(this.palette.faint);
          ProjectIconMark({ icon: this.project?.icon, markSize: 15, fallbackKind: this.parent.scratch ? 'dashed' : 'folder',
            defaultIconTint: this.palette.iconInk, palette: this.palette });
          Text(this.parent.scratch ? this.strings.nsNoProject : this.parent.projectName)
            .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink2)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '25%' });
          if (this.parent.branch) {
            YuyuIcon({ icon: 'branch', iconSize: 13, tint: this.palette.ink3 });
            Text(this.parent.branch)
              .fontSize(scaledFont(12.5, this.textSizeIndex)).fontColor(this.palette.ink2)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).ellipsisMode(EllipsisMode.CENTER)
              .layoutWeight(1).textAlign(TextAlign.End);
          }
        }
        .width('100%').constraintSize({ minHeight: 34 }).padding({ left: 16, right: 16 });
      } else if (!this.hideLocationRow) {
        this.LocationPickerRow();
        if (this.noteBelow()) {
          Row() {
            this.DraftNote();
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 10 });
        }
      }
      }
      .width('100%')
      .padding({ left: 8, right: 8, bottom: this.hideLocationRow ? 6 : 2 })
      .margin({ bottom: this.bottomInset })
      .borderRadius(30)
      .backgroundColor(this.palette.tray)
      .onAreaChange((_old: Area, next: Area): void => {
        this.composerY = Number(next.globalPosition.y);
        this.measure();
      });
    }
    .width('100%');
  }

  // MARK: The controls

  private projectName(): string {
    return this.noProject || this.project === undefined ? this.strings.nsNoProject : this.project.name;
  }

  private trayWidthOf(words: string): number {
    const ui = this.getUIContext();
    return ui.px2vp(Number(ui.getMeasureUtils().measureTextSize({
      textContent: words, fontSize: `${scaledFont(12.5, this.textSizeIndex)}fp`, fontWeight: FontWeight.Medium, maxLines: 1,
    }).width));
  }

  /** Whether the note would leave less than a few letters of the project's name in the tray's row. */
  private noteBelow(): boolean {
    if (this.note.length === 0 || this.trayWide <= 0) return false;
    const left = this.trayWide - TRAY_MARKS - this.trayWidthOf(this.note) -
      this.trayWidthOf(this.host?.name ?? this.strings.nsNoComputer);
    return left < Math.min(44, this.trayWidthOf(this.projectName()));
  }

  @Builder
  private DraftNote() {
    Text(this.note)
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink)
      .maxLines(1)
      .flexShrink(0);
  }

  @Builder
  private LocationPickerRow() {
    Row({ space: 14 }) {
      Row() {
        TrayItem({
          title: this.host?.name ?? this.strings.nsNoComputer,
          icon: this.host?.platform === 'win32' ? 'windows' : 'computer',
          picks: true,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          enabledState: this.hostsCount > 0,
          onTap: (): void => this.onCardToggle('computer'),
        });
      }
      .onAreaChange((_old: Area, next: Area): void => {
        this.trayItemY = Number(next.globalPosition.y);
        this.measure();
      });
      Row({ space: 6 }) {
        ProjectIconMark({
          icon: this.noProject || this.project === undefined ? undefined : this.project.icon,
          markSize: 15,
          fallbackKind: this.noProject || this.project === undefined ? 'dashed' : 'folder',
          repo: this.project !== undefined && (this.project.isRepository === true ||
            (this.project.repositories !== undefined && this.project.repositories.length > 0)),
          defaultIconTint: this.palette.ink3,
          palette: this.palette,
        });
        Text(this.projectName())
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
        YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.faint });
      }
      .layoutWeight(1)
      .opacity(this.host === undefined ? 0.45 : 1)
      .onClick((): void => {
        if (this.host !== undefined) this.onCardToggle('project');
      });
      if (this.note.length > 0) {
        if (!this.noteBelow()) this.DraftNote();
      } else {
        Row({ space: 5 }) {
          YuyuIcon({
            icon: 'branch',
            iconSize: 13,
            tint: this.worktreeActive ? this.palette.control : this.palette.ink3,
          });
          Text(this.worktreeLabel.length > 0 ? this.worktreeLabel : this.strings.nsLocal)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.worktreeActive ? this.palette.control : this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 108 });
          if (this.canPickWorktree) {
            YuyuIcon({
              icon: 'chevron-down',
              iconSize: 11,
              tint: this.worktreeActive ? this.palette.control : this.palette.faint,
            });
          }
        }
        .opacity(this.canPickWorktree ? 1 : 0.65)
        .onClick((): void => {
          if (this.canPickWorktree) this.onTapWorktree();
        });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 34 })
    .padding({ left: 18, right: 18 })
    .alignItems(VerticalAlign.Center)
    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
      if (typeof next.width === 'number' && next.width > 36) this.trayWide = next.width - 36;
    });
  }

  @Builder
  private AttachButton() {
    Row() {
      YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.threadMuted });
    }
    .width(34)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .borderRadius(10)
    .backgroundColor(this.openCard === 'commands' ? this.palette.subtle : Color.Transparent)
    .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick(() => this.onCardToggle('commands'))
    .accessibilityText(sessionStrings(this.strings.language).addAttachment);
  }

  private showsVoiceButton(): boolean {
    return !this.starting && this.parent === undefined && (this.voiceCloud || supportsVoiceInput() === true);
  }

  private estimatedRowWidth(): number {
    const width = this.windowWidthVp > 0 ? this.windowWidthVp : 390;
    return Math.min(width, 760) - 16 - (this.parent !== undefined ? 16 : 0);
  }

  /** Remaining controls-row width for the mode label after reserving model and trailing buttons. */
  private modeTextMaxWidth(): number {
    const rowWide = this.controlsWide > 0 ? this.controlsWide
      : (this.trayWide > 0 ? this.trayWide + 36 : this.estimatedRowWidth());
    let reserved = CONTROLS_ROW_PADDING_VP + MODE_CHIP_CHROME_VP +
      (this.agentId.length > 0 ? MODEL_SLOT_MIN_VP : 0) + SEND_BUTTON_VP + CONTROLS_ROW_GAP_VP * 2;
    if (!this.workflowMode) reserved += ATTACH_BUTTON_VP + CONTROLS_ROW_GAP_VP;
    if (this.hasWorkflows) reserved += WORKFLOW_BUTTON_VP + CONTROLS_ROW_GAP_VP;
    if (this.showsVoiceButton()) reserved += VOICE_BUTTON_VP + CONTROLS_ROW_GAP_VP;
    return Math.max(0, Math.min(MODE_LABEL_MAX_VP, rowWide - reserved));
  }

  /** Full mode button label for screen readers even when the visible text ellipsizes. */
  private modeChipSpoken(): string {
    const title = this.strings.nsPermissionMode;
    const label = this.modeChipLabel();
    return label.length > 0 ? `${title}: ${label}` : title;
  }

  @Builder
  private ModeChip() {
    if (this.modeOption() !== undefined) {
      Row({ space: 4 }) {
        YuyuIcon({
          icon: modeIconOf(this.modeChipValue(), this.modeChipName(), this.agentId),
          iconSize: 18,
          tint: isFullAccessMode(this.modeChipValue(), this.modeChipName(), this.agentId)
            ? this.palette.dangerStrong : this.palette.ink,
        })
          .accessibilityLevel('no-hide-descendants');
        Text(this.modeChipLabel())
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(isFullAccessMode(this.modeChipValue(), this.modeChipName(), this.agentId)
            ? this.palette.dangerStrong : this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: this.modeTextMaxWidth() });
      }
      .constraintSize({ minHeight: 34 })
      .padding({ left: 4, right: 4 })
      .borderRadius(10)
      .backgroundColor(this.openCard === 'mode' ? this.palette.subtle : Color.Transparent)
      .responseRegion(minTouchRegion(34))
      .accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick(() => this.onCardToggle('mode'))
      .accessibilityText(this.modeChipSpoken());
    }
  }

  private modeChipValue(): string {
    const option = this.modeOption();
    return typeof option?.value === 'string' ? option.value : '';
  }

  private modeChipName(): string {
    const option = this.modeOption();
    if (option === undefined) return '';
    const choice = option.choices.find((item: ConfigChoice): boolean => item.value === option.value);
    return choice?.name ?? String(option.value);
  }

  /** The name as shown; the icon and full access go by the computer's own. */
  private modeChipLabel(): string {
    const option = this.modeOption();
    const message = option === undefined ? undefined : activeChoice(option)?.nameMessage;
    return wordedText(message, this.modeChipName(), this.strings.language);
  }

  private modelLineMaxWidth(): number {
    if (this.modelSlotWide <= 0) return 220;
    return Math.max(40, this.modelSlotWide - 46 - (this.speedBadge() !== null ? 58 : 0));
  }

  @Builder
  private ModelChip() {
    if (this.agentId.length > 0) {
      Row({ space: 4 }) {
        OnlineMark({
          agentId: this.agentId,
          agentName: this.agents.find((agent: LiveAgent): boolean => agent.id === this.agentId)?.name ?? this.agentId,
          markSize: 16,
          online: this.host !== undefined,
          isDark: this.isDark,
          cardColor: this.palette.card,
        });
        ModelNameLine({
          words: this.modelChipWords(),
          note: this.shownEffort(),
          nameWeight: FontWeight.Medium,
          nameColor: this.noModelSources() ? this.palette.warning : this.palette.ink,
          originColor: this.palette.threadMuted,
        }).constraintSize({ maxWidth: this.modelLineMaxWidth() });
        if (this.speedBadge() !== null) {
          Row({ space: 2.5 }) {
            YuyuIcon({ icon: 'bolt', iconSize: 11, tint: this.speedBadge() === 'ultrafast' ? this.palette.warning : this.palette.control });
            Text(this.speedLabel())
              .fontSize(11)
              .maxFontScale(1)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.speedBadge() === 'ultrafast' ? this.palette.warning : this.palette.control);
          }
          .padding({ left: 5, right: 5, top: 2, bottom: 2 })
          .constraintSize({ minHeight: 18 })
          .borderRadius(5)
          .backgroundColor(this.speedBadge() === 'ultrafast' ? this.palette.warningTint : this.palette.controlTint);
        }
        YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.threadFaint });
      }
      .constraintSize({ minHeight: 34, maxWidth: '100%' })
      .padding({ left: 4, right: 4 })
      .borderRadius(10)
      .clip(true)
      .backgroundColor(this.openCard === 'model' ? this.palette.subtle : Color.Transparent)
      .onClick(() => this.onCardToggle('model'))
      .accessibilityGroup(true)
      .accessibilityText(this.modelChipSpoken());
    }
  }

  private noModelSources(): boolean {
    return this.officialDisabled && this.activeProvider === null && !this.hasUsableProvider;
  }

  private modelChipWords(): ModelWords {
    if (this.noModelSources()) {
      return modelNameOnly(providersThemesStrings(this.strings.language).providersNoModelSourcesBadge);
    }
    if (this.modelWords !== null) return this.modelWords;
    const agentName = this.agents.find((agent: LiveAgent): boolean => agent.id === this.agentId)?.name;
    return modelNameOnly(agentName ?? this.agentId);
  }

  /** The whole button for the screen reader, however much of it the space cuts. */
  private modelChipSpoken(): string {
    return [`${this.strings.nsModel}: ${modelLine(this.modelChipWords())}`, this.speedLabel(), this.effortName()]
      .filter((part: string): boolean => part.length > 0).join(', ');
  }

  /** The effort on the button, where neither a speed nor Ultracode stands in its place. */
  private shownEffort(): string {
    return this.speedBadge() === null && !ultracodeOn(this.config) ? this.effortName() : '';
  }

  private speedBadge(): string | null {
    const speed = activeSpeed(this.config);
    if (speed === null) return null;
    return speed.ultrafast ? 'ultrafast' : 'fast';
  }

  private speedLabel(): string {
    return activeSpeed(this.config)?.label ?? '';
  }

  private effortName(): string {
    const effort = this.config.find((option: SessionConfig): boolean => option.category === 'thought_level' && !isBooleanOption(option));
    if (effort === undefined) return '';
    return shownEffortName(effort) ?? '';
  }
}

/**
 * The floating menu cards over the page, right at their buttons: a tap outside closes them, and
 * the light shade covers the page while the model menu is open. Rendered by the page as a sibling
 * over the composer, since the cards reach over everything the page shows.
 */
@Component
export struct ComposerMenuLayer {
  @State cameraAvailable: boolean = false;
  @Prop @Watch('checkCamera') card: ComposerCardKind = 'none';
  @Prop geometry: ComposerGeometry;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop topBarHeight: number = 108;
  @Prop host: HostSummary | undefined = undefined;
  @Prop onlineHosts: HostSummary[] = [];
  @Prop project: LiveProject | undefined = undefined;
  @Prop allowNoProject: boolean = true;
  @Prop noProject: boolean = false;
  @Prop projectsList: LiveProject[] = [];
  @Prop agents: LiveAgent[] = [];
  @Prop agentId: string = '';
  @Prop config: SessionConfig[] = [];
  @Prop running: boolean = false;
  @Prop liveModelValue: string = '';
  @Prop boundProviders: BoundModelProvider[] = [];
  @Prop hostProviders: HostModelProvider[] = [];
  @Prop activeProvider: SessionProviderView | null = null;
  @Prop baseProvider: SessionProviderView | null = null;
  @Prop officialDisabled: boolean = false;
  @Prop hasTurns: boolean = false;
  @Prop modelRefreshFailed: boolean = false;
  @Prop modelLoadError: string = '';
  @Prop modelOnline: boolean = true;
  @Prop modelLoading: boolean = false;
  @Prop modelSignedOut: boolean = false;
  @Prop historyRows: SentText[] = [];
  @Prop hasOlder: boolean = false;
  @Prop loadingOlder: boolean = false;
  @Prop showSideChat: boolean = false;
  onOpenSideChat: () => void = () => {};
  onHistory?: () => void;
  onOlder: () => void = () => {};
  onRecall: (item: SentText) => void = () => {};
  @Prop commands: SessionCommand[] = [];
  @Prop canAttach: boolean = false;
  @Prop botChatCeiling: BotGrantLevel | '' = '';
  @Prop hostVersion: string = '';
  @Prop modeFooterNote: string = '';
  @Prop modeFooterActionTitle: string = '';
  onModeFooterAction: () => void = () => {};
  onPick: (id: string, value: string | boolean) => void = () => {};
  onPickProvider?: (provider: SessionProviderView | null, officialModelId?: string) => void;
  onChooseHost: (hostId: string) => void = () => {};
  @Prop canBrowse: boolean = false;
  onBrowseFolder: () => void = () => {};
  onChooseProject: (path: string | null) => void = () => {};
  onChooseAgent: (agentId: string) => void = () => {};
  onPickCommand: (command: SessionCommand) => void = () => {};
  onPickAttachment: (source: AttachmentSource) => void = () => {};
  onInsertMention?: () => void;
  onInsertSlash?: () => void;
  onClose: () => void = () => {};
  @State overlayGlobalY: number = 0;
  @State overlayHeight: number = 0;
  @State overlayWidth: number = 0;

  private modeOption(): SessionConfig | undefined {
    return this.config.find((option: SessionConfig): boolean => option.category === 'mode' && !isBooleanOption(option));
  }

  private modeOptionHeld(): boolean {
    return this.running && this.modeOption()?.idleOnly === true;
  }

  /** Room above the card's bottom edge before the page's top bar. */
  private menuRoom(anchorMargin: number): number {
    if (this.overlayHeight <= 0) return 320;
    const anchorY = this.overlayGlobalY + this.overlayHeight - anchorMargin;
    return Math.max(160, anchorY - (this.overlayGlobalY + this.topBarHeight + 8));
  }

  private modeBottomMargin(): number {
    if (this.overlayHeight <= 0 || this.geometry.controlsY <= 0) return 90;
    return Math.max(16, this.overlayGlobalY + this.overlayHeight - this.geometry.controlsY + 7);
  }

  private trayBottomMargin(): number {
    if (this.overlayHeight <= 0 || this.geometry.trayItemY <= 0) return 60;
    return Math.max(16, this.overlayGlobalY + this.overlayHeight - this.geometry.trayItemY + 4);
  }

  build() {
    if (this.card !== 'none') {
      Stack({ alignContent: Alignment.Bottom }) {
        // The light shade over the page while the model menu is open, stopping at the composer.
        if (this.card === 'model') {
          Column()
            .width('100%')
            .height(Math.max(0, this.geometry.composerY - this.overlayGlobalY))
            .position({ x: 0, y: 0 })
            .backgroundColor(this.isDark ? '#61000000' : '#1A000000')
            .hitTestBehavior(HitTestMode.Transparent);
        }
        BackStep({ over: false, onBack: (): void => this.onClose() });
        // A tap anywhere outside the card closes it without passing the tap on.
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor('#01000000')
          .onClick(() => this.onClose());
        if (this.card === 'mode') {
          this.ModeCardLayer();
        } else if (this.card === 'model') {
          this.ModelCardLayer();
        } else if (this.card === 'computer') {
          this.ComputerCardLayer();
        } else if (this.card === 'commands' || this.card === 'history') {
          this.CommandsCardLayer();
        } else {
          this.ProjectCardLayer();
        }
      }
      .width('100%')
      .height('100%')
      .transition(TransitionEffect.OPACITY)
      .onClick(() => this.onClose())
      .onAreaChange((_old: Area, next: Area): void => {
        this.overlayGlobalY = Number(next.globalPosition.y);
        this.overlayHeight = Number(next.height);
        this.overlayWidth = Number(next.width);
      });
    }
  }

  // MARK: The cards

  @Builder
  private ModeCardLayer() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        if (this.modeOption() !== undefined) {
          ModeMenuCard({
            option: this.modeOption() as SessionConfig,
            palette: this.palette,
            lang: this.strings.language,
            textSizeIndex: this.textSizeIndex,
            cardMaxHeight: this.menuRoom(this.modeBottomMargin()) - 12,
            heading: this.strings.nsPermissionMode,
            locked: this.modeOptionHeld(),
            lockedNote: this.modeOptionHeld() ? sessionStrings(this.strings.language).betweenTurns : '',
            botAgentId: this.agentId,
            botChatCeiling: this.botChatCeiling,
            hostVersion: this.hostVersion.length > 0 ? this.hostVersion : (this.host?.version ?? ''),
            footerNote: this.modeFooterNote,
            footerActionTitle: this.modeFooterActionTitle,
            onFooterAction: (): void => {
              this.onClose();
              this.onModeFooterAction();
            },
            onPick: (value: string): void => {
              const option = this.modeOption();
              if (option !== undefined && modeMenuPickAction(option, value) === 'pick') {
                this.onPick(option.id, value);
              }
              this.onClose();
            },
          });
        }
      }
      .width(Math.max(200, Math.min(330, this.overlayWidth - 24)))
      .borderRadius(20)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: 16 })
      .clip(true)
      .constraintSize({ maxHeight: this.menuRoom(this.modeBottomMargin()) });
    }
    .width('100%')
    .height('100%')
    .padding({ left: 44, right: 12, bottom: this.modeBottomMargin() });
  }

  @Builder
  private ModelCardLayer() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      Column() {
        ModelMenuCard({
          refreshError: this.modelLoadError.length > 0
            ? this.modelLoadError
            : (this.modelRefreshFailed ? modelRefreshFailedText(this.strings.language) : ''),
          options: this.config,
          running: this.running,
          liveModelValue: this.liveModelValue,
          agents: this.agents,
          agentId: this.agentId,
          hostName: this.host?.name ?? '',
          hostVersion: this.host?.version ?? '',
          online: this.modelOnline && (this.host === undefined || this.host.connection !== 'offline'),
          loading: this.modelLoading,
          signedOut: this.modelSignedOut,
          boundProviders: this.boundProviders,
          hostProviders: this.hostProviders,
          activeProvider: this.activeProvider,
          baseProvider: this.baseProvider,
          officialDisabled: this.officialDisabled,
          hasTurns: this.hasTurns,
          palette: this.palette,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          cardMaxHeight: this.menuRoom(this.modeBottomMargin()) - 12,
          strings: this.menuStrings(),
          onPick: (id: string, value: string | boolean): void => {
            this.onPick(id, value);
          },
          onPickProvider: this.onPickProvider,
          onSwitchAgent: (picked: string): void => {
            this.onClose();
            this.onChooseAgent(picked);
          },
          onClose: (): void => this.onClose(),
        });
      }
      .width(Math.max(200, Math.min(440, this.overlayWidth - 24)))
      .borderRadius(20)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: 16 })
      .clip(true)
      .constraintSize({ maxHeight: this.menuRoom(this.modeBottomMargin()) });
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, bottom: this.modeBottomMargin() });
  }

  @Builder
  private HistoryRows() {
    Text(sentMessagesText(this.strings.language))
      .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink2).padding(12);
    if (this.historyRows.length === 0) {
      Text(noSentMessagesText(this.strings.language))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.ink3).padding(12);
    }
    ForEach(this.historyRows, (item: SentText) => {
      Text(item.text).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%').constraintSize({ minHeight: 44 }).padding(12)
        .onClick((): void => this.onRecall(item));
    }, (item: SentText): string => item.id);
    if (this.hasOlder) {
      Text(this.loadingOlder ? sessionStrings(this.strings.language).loading : sessionStrings(this.strings.language).history)
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control)
        .width('100%').padding(12).enabled(!this.loadingOlder).onClick((): void => this.onOlder());
    }
  }

  /** Attachments and slash commands share the card at the + button. */
  @Builder
  private CommandsCardLayer() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        Scroll() {
          Column() {
            if (this.card === 'history') {
              this.HistoryRows();
            } else {
              this.AttachmentRow('photos', sessionStrings(this.strings.language).photos, 'artifacts');
              this.AttachmentRow('camera', sessionStrings(this.strings.language).camera, 'camera');
              this.AttachmentRow('files', sessionStrings(this.strings.language).files, 'folder');
              if (this.showSideChat) {
                Row({ space: 11 }) {
                  YuyuIcon({ icon: 'side-chat', iconSize: 18, tint: this.palette.iconInk });
                  Text(sessionStrings(this.strings.language).sideChat)
                    .fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                }
                .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12 })
                .onClick((): void => this.onOpenSideChat());
              }
              if (this.onHistory !== undefined) {
                Row({ space: 11 }) {
                  YuyuIcon({ icon: 'clock', iconSize: 18, tint: this.palette.iconInk });
                  Text(sentMessagesText(this.strings.language))
                    .fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
                }
                .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12 })
                .onClick((): void => this.onHistory?.());
              }
              if (this.onInsertMention !== undefined || this.onInsertSlash !== undefined) {
                Divider().color(this.palette.line).margin({ top: 6, bottom: 6 });
                if (this.onInsertMention !== undefined) {
                  Row({ space: 11 }) {
                    YuyuIcon({ icon: 'at', iconSize: 18, tint: this.palette.iconInk });
                    Text(homeNewSessionStrings(this.strings.language).mentionAction)
                      .fontSize(scaledFont(16, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .constraintSize({ minHeight: 44 })
                  .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                  .borderRadius(12)
                  .onClick((): void => {
                    this.onClose();
                    if (this.onInsertMention !== undefined) this.onInsertMention();
                  });
                }
                if (this.onInsertSlash !== undefined) {
                  Row({ space: 11 }) {
                    YuyuIcon({ icon: 'terminal', iconSize: 18, tint: this.palette.iconInk });
                    Text(homeNewSessionStrings(this.strings.language).slashCommandsAction)
                      .fontSize(scaledFont(16, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .constraintSize({ minHeight: 44 })
                  .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                  .borderRadius(12)
                  .onClick((): void => {
                    this.onClose();
                    if (this.onInsertSlash !== undefined) this.onInsertSlash();
                  });
                }
              }
              Divider().color(this.palette.line).margin({ top: 6, bottom: 6 });
              if (this.commands.length === 0) {
                Text(sessionStrings(this.strings.language).noCommands)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
                  .textAlign(TextAlign.Center)
                  .padding({ top: 18, bottom: 18 });
              }
              ForEach(this.commands, (command: SessionCommand) => {
                this.CommandRow(command);
              }, (command: SessionCommand): string => JSON.stringify([command.name, command.description, command.inputHint]));
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: this.menuRoom(this.modeBottomMargin()) - 12 })
        .width('100%');
      }
      .width(Math.max(220, Math.min(330, this.overlayWidth - 24)))
      .padding(6)
      .borderRadius(20)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: 16 })
      .clip(true)
      .constraintSize({ maxHeight: this.menuRoom(this.modeBottomMargin()) });
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, bottom: this.modeBottomMargin() });
  }

  checkCamera(): void {
    if (this.card !== 'commands') return;
    const context = this.getUIContext().getHostContext();
    try {
      this.cameraAvailable = context !== undefined && canIUse('SystemCapability.Multimedia.Camera.Core') &&
        camera.getCameraManager(context).getSupportedCameras().length > 0;
    } catch {
      this.cameraAvailable = false;
    }
  }

  @Builder
  private AttachmentRow(source: AttachmentSource, label: string, icon: string) {
    Row({ space: 11 }) {
      YuyuIcon({ icon: icon, iconSize: 18, tint: this.palette.iconInk });
      Text(label)
        .fontSize(scaledFont(16, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(12)
    .opacity(this.canAttach && (source !== 'camera' || this.cameraAvailable) ? 1 : 0.45)
    .enabled(this.canAttach && (source !== 'camera' || this.cameraAvailable))
    .accessibilityText(label)
    .accessibilityDescription(this.canAttach ? '' : sessionStrings(this.strings.language).attachmentsUnavailable)
    .onClick((): void => {
      if (!this.canAttach) return;
      this.onClose();
      this.onPickAttachment(source);
    });
  }

  @Builder
  private CommandRow(command: SessionCommand) {
    Column({ space: 2 }) {
      Text(`/${command.name}`)
        .fontSize(scaledFont(16, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%');
      if (command.inputHint) {
        Text(command.inputHint)
          .fontSize(scaledFont(12.5, this.textSizeIndex)).fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3).width('100%');
      }
      if (command.description.length > 0) {
        Text(command.description)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(12)
    .onClick(() => {
      this.onClose();
      this.onPickCommand(command);
    });
  }

  private menuStrings(): MenuStrings {
    const ps = providersThemesStrings(this.strings.language);
    return {
      model: this.strings.nsModel,
      speed: this.strings.nsSpeed,
      quality: this.strings.nsQuality,
      cost: this.strings.nsCost,
      moreModels: this.strings.nsMoreModels,
      searchModels: this.strings.nsSearchModels,
      noModelsMatch: this.strings.nsNoModelsMatch,
      switchAgent: this.strings.nsSwitchAgent,
      agentsOn: this.strings.nsAgentsOn,
      varies: this.strings.nsVaries,
      footFrom: this.strings.nsFrom,
      officialGroup: ps.providersOfficialGroup,
      noModelSourcesTitle: ps.providersNoModelSourcesTitle,
      noModelSourcesDesc: ps.providersNoModelSourcesDesc,
      providerNotRunning: ps.providersStatusNotRunning,
      providerAuthError: ps.providersStatusAuthError,
      switchNextTurn: ps.providersSwitchNextTurn,
      switchHandoff: ps.providersSwitchHandoff,
      noModelsAgentManaged: modelMenuNoModelsText(this.strings.language, 'agent_managed'),
      noModelsUpdateHost: modelMenuNoModelsText(this.strings.language, 'update_host'),
      loadingModels: sessionStrings(this.strings.language).loading,
      offlineNotice: modelMenuOfflineText(this.strings.language),
      signedOutModels: modelMenuSignedOutText(this.strings.language),
      betweenTurns: sessionStrings(this.strings.language).betweenTurns,
      clear: this.strings.storageClear,
    };
  }

  @Builder
  private ComputerCardLayer() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        Scroll() {
          Column() {
            ForEach(this.onlineHosts, (host: HostSummary) => {
              Row({ space: 11 }) {
                YuyuIcon({ icon: host.platform === 'win32' ? 'windows' : 'computer', iconSize: 18, tint: this.palette.iconInk })
                  .width(20);
                Text(host.name)
                  .fontSize(scaledFont(16, this.textSizeIndex))
                  .fontWeight(this.host?.id === host.id ? FontWeight.Medium : FontWeight.Regular)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                if (this.host?.id === host.id) {
                  YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                }
              }
              .width('100%')
              .constraintSize({ minHeight: 48 })
              .padding({ left: 12, right: 12 })
              .borderRadius(12)
              .backgroundColor(this.host?.id === host.id ? this.palette.hover : Color.Transparent)
              .onClick(() => {
                this.onClose();
                this.onChooseHost(host.id);
              });
            }, (host: HostSummary): string => host.id);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: this.menuRoom(this.trayBottomMargin()) - 12 })
        .width('100%');
      }
      .width(Math.max(200, Math.min(420, this.overlayWidth - 24)))
      .padding(6)
      .borderRadius(20)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: 16 })
      .clip(true)
      .constraintSize({ maxHeight: this.menuRoom(this.trayBottomMargin()) });
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, bottom: this.trayBottomMargin() });
  }

  @Builder
  private ProjectCardLayer() {
    Stack({ alignContent: Alignment.BottomStart }) {
      Column() {
        Scroll() {
          Column() {
            if (this.allowNoProject) {
              this.ProjectRow(null);
            }
            ForEach(this.projectsList, (project: LiveProject) => {
              this.ProjectRow(project);
            }, (project: LiveProject): string => project.path);
            Divider().color(this.palette.line);
            Row({ space: 11 }) {
              YuyuIcon({ icon: 'folder-open', iconSize: 18, tint: this.palette.iconInk });
              Text(this.strings.nsBrowseFolder.replace('{host}', this.host?.name ?? ''))
                .fontSize(scaledFont(16, this.textSizeIndex)).fontColor(this.palette.ink)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
            }
            .width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12 })
            .enabled(this.canBrowse).opacity(this.canBrowse ? 1 : 0.5)
            .onClick(() => { this.onClose(); this.onBrowseFolder(); });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: this.menuRoom(this.trayBottomMargin()) - 12 })
        .width('100%');
      }
      .width(Math.max(200, Math.min(300, this.overlayWidth - 24)))
      .padding(6)
      .borderRadius(20)
      .backgroundColor(this.palette.raised)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: 16 })
      .clip(true)
      .constraintSize({ maxHeight: this.menuRoom(this.trayBottomMargin()) });
    }
    .width('100%')
    .height('100%')
    .padding({ left: 12, right: 12, bottom: this.trayBottomMargin() });
  }

  @Builder
  private ProjectRow(project: LiveProject | null) {
    Row({ space: 11 }) {
      if (project === null) {
        DashedFolder({ markSize: 18, tint: this.palette.iconInk })
          .width(20);
      } else {
        Stack({ alignContent: Alignment.Center }) {
          ProjectIconMark({
            icon: project.icon,
            markSize: 18,
            fallbackKind: 'folder',
            repo: project.isRepository === true || (project.repositories !== undefined && project.repositories.length > 0),
            defaultIconTint: this.palette.control,
            palette: this.palette,
          });
        }
        .width(20);
      }
      Text(project === null ? this.strings.nsNoProject : project.name)
        .fontSize(scaledFont(16, this.textSizeIndex))
        .fontWeight(this.isProjectSelected(project) ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (this.isProjectSelected(project)) {
        YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12 })
    .borderRadius(12)
    .backgroundColor(this.isProjectSelected(project) ? this.palette.hover : Color.Transparent)
    .onClick(() => {
      this.onClose();
      this.onChooseProject(project === null ? null : project.path);
    });
  }

  private isProjectSelected(project: LiveProject | null): boolean {
    if (project === null) return this.noProject || this.project === undefined;
    return this.project?.path === project.path;
  }
}
