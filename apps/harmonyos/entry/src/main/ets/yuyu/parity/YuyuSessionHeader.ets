import { pullRequestIcon, subagentDisplayTitle } from '@yuyu/kit';
import type { HostSignal, HostSummary, ProjectIcon, SessionSummary, TaskSummary } from '@yuyu/kit';
import { GlassButton, glassEdge, glassOptions, glassShadow } from '../../components/GlassParts';
import { ProjectIconMark } from '../../components/ProjectIconMark';
import { prStateColor } from '../../components/SessionBarMenus';
import { SessionFindBar } from '../../components/SessionHeader';
import { SlowConnectionBanner } from '../../components/SlowConnectionBanner';
import { SwarmHeaderChip } from '../../components/SwarmMarks';
import { WorkflowTabs } from '../../components/WorkflowTabs';
import { YuyuIcon } from '../../components/YuyuIcon';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import { sessionStrings } from '../../theme/SessionStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { workflowRingStates, workflowTabSpoken, workflowTabText } from '../YuyuWorkflowWords';

/** The page owns the menus, search and editor. The shell owns both the tools drawer and the docked workbench. */
@Component
export struct YuyuSessionHeader {
  /** The workflow that goes with this conversation, a switch away in the title's place. */
  @Prop workflow: TaskSummary | undefined = undefined;
  /** Their computer is out of reach, so nothing is known to be at work. */
  @Prop away: boolean = false;
  /** The bar in the composer's place says that the computer is away. */
  @Prop awayBelow: boolean = false;
  onWorkflow: () => void = () => {};
  @Prop session: SessionSummary | undefined = undefined;
  @Prop @Watch('syncRestored') host: HostSummary | undefined = undefined;
  @Prop projectIcon: ProjectIcon | undefined = undefined;
  @Prop projectRepo: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop showBack: boolean = true;
  @Prop showPanelButton: boolean = true;
  @Prop displayTitle: string = '';
  @Prop isSubAgent: boolean = false;
  @Prop parentTitle: string = '';
  @Prop openOn: number = 1;
  @Prop waitingElsewhere: number = 0;
  @Prop panelHasNew: boolean = false;
  @Prop renaming: boolean = false;
  @Prop renameDraft: string = '';
  @Prop finding: boolean = false;
  @Prop findQuery: string = '';
  @Prop findIndex: number = 0;
  @Prop findTotal: number = 0;
  @Prop hasSwarm: boolean = false;
  @Prop swarmWorkingCount: number = 0;
  @Prop swarmNeedsYouCount: number = 0;
  @Prop swarmPanelOpen: boolean = false;
  @Prop slowNotice: string = '';
  @Prop reduceMotion: boolean = false;
  onBack: () => void = () => {};
  onRetry: () => void = () => {};
  onTitle: () => void = () => {};
  onTools: () => void = () => {};
  onOpenLastPanel: () => void = () => {};
  onOpenSwarm: () => void = () => {};
  onViewers: () => void = () => {};
  onRenameChange: (value: string) => void = () => {};
  onFinishRename: () => void = () => {};
  onFindQueryChange: (value: string) => void = () => {};
  onFindStep: (delta: number) => void = () => {};
  onCloseFind: () => void = () => {};
  onBarHeightChange: (height: number) => void = () => {};
  @State private restored: boolean = false;
  private restoreTimer: number = -1;

  aboutToAppear(): void { this.syncRestored(); }
  aboutToDisappear(): void { clearTimeout(this.restoreTimer); }

  syncRestored(): void {
    clearTimeout(this.restoreTimer);
    const time = (this.host?.restoredAt ?? 0) + 2500 - Date.now();
    this.restored = this.signal() === 'connected' && time > 0;
    if (this.restored) this.restoreTimer = setTimeout((): void => { this.restored = false; }, time);
  }

  private signal(): HostSignal {
    return this.host?.signal ?? (this.host && this.host.connection !== 'offline' ? 'connected' : 'offline');
  }

  private title(): string {
    const copy = sessionStrings(this.strings.language);
    if (this.isSubAgent) return subagentDisplayTitle(this.session, copy.subagent, copy.session);
    return this.displayTitle || copy.session;
  }

  private subtitle(): string {
    const copy = sessionStrings(this.strings.language);
    const signal = this.signal();
    const name = this.session?.hostName || this.host?.name || '';
    if (signal === 'connecting' || signal === 'reconnecting') {
      return (signal === 'connecting' ? copy.connecting : copy.reconnecting) + ' ' + name;
    }
    if (this.restored) return copy.restored;
    if (this.isSubAgent) return copy.subagentOf.replace('{parent}', this.parentTitle || copy.itsSession);
    if (this.parentTitle) return copy.subSessionOf.replace('{parent}', this.parentTitle);
    if (this.git()) return this.session?.branch ?? '';
    const project = this.project();
    return project && name ? project + ' · ' + name : project || name;
  }

  private project(): string {
    return this.session?.scratch ? '' : (this.session?.projectName ?? '').trim();
  }

  private git(): boolean {
    return (this.session?.branch ?? '').length > 0 || this.session?.pr !== undefined;
  }

  private showProject(): boolean {
    return !this.restored && this.signal() !== 'connecting' && this.signal() !== 'reconnecting' &&
      !this.isSubAgent && !this.parentTitle;
  }

  private unavailable(): string {
    const copy = sessionStrings(this.strings.language);
    const name = this.session?.hostName || this.host?.name || '';
    switch (this.host?.connectionReason) {
      case 'removed':
      case 'rejected': return copy.removed;
      case 'update_client': return copy.updateClient;
      case 'update_host': return copy.updateHost;
      case 'other_account': return copy.otherAccount;
      default: return this.signal() === 'unreachable' ? copy.unreachable + ' ' + name : name + ' ' + copy.disconnected;
    }
  }

  /** Another try would not help, so it says what would. */
  private needsMoreThanRetry(): boolean {
    const reason = this.host?.connectionReason;
    return reason === 'removed' || reason === 'rejected' || reason === 'update_client' || reason === 'update_host' ||
      reason === 'other_account';
  }

  @Builder
  private Subtitle() {
    Row({ space: 4 }) {
      if (this.showProject() && !this.git() && this.project()) {
        ProjectIconMark({
          icon: this.projectIcon, markSize: 12, fallbackKind: 'line', repo: this.projectRepo,
          defaultIconTint: this.palette.ink3, palette: this.palette,
        });
      } else if (this.showProject() && this.session?.branch) {
        YuyuIcon({ icon: 'branch', iconSize: 12, tint: this.palette.ink3 })
          .accessibilityLevel('no-hide-descendants');
      }
      if (this.subtitle()) {
        Text(this.subtitle())
          .fontSize(scaledFont(TypeSize.small, this.textSizeIndex)).fontColor(this.palette.ink3)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
      }
      if (this.showProject() && this.session?.pr !== undefined) {
        YuyuIcon({
          icon: pullRequestIcon(this.session.pr.state), iconSize: 13,
          tint: prStateColor(this.session.pr.state, this.isDark),
        })
          .accessibilityLevel('no-hide-descendants');
        Text('#' + this.session.pr.number)
          .fontSize(scaledFont(TypeSize.small, this.textSizeIndex))
          .fontColor(prStateColor(this.session.pr.state, this.isDark));
      }
    }
    .constraintSize({ maxWidth: '100%' });
  }

  @Builder
  private Title() {
    Row({ space: 4 }) {
      if (this.renaming) {
        TextInput({ text: this.renameDraft, placeholder: sessionStrings(this.strings.language).titlePlaceholder })
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex)).fontColor(this.palette.ink)
          .placeholderColor(this.palette.ink3).backgroundColor(Color.Transparent).textAlign(TextAlign.Center)
          .width('100%').constraintSize({ minHeight: BarSize.button })
          .accessibilityText(sessionStrings(this.strings.language).titlePlaceholder)
          .enterKeyType(EnterKeyType.Done).defaultFocus(true)
          .onChange((value: string): void => this.onRenameChange(value))
          .onSubmit((): void => this.onFinishRename()).onBlur((): void => this.onFinishRename());
      } else {
        Column({ space: 1 }) {
          Row({ space: 5 }) {
            Text(this.title())
              .maxFontSize(scaledFont(TypeSize.row, this.textSizeIndex)).minFontSize(Math.min(13, scaledFont(TypeSize.row, this.textSizeIndex)))
              .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).flexShrink(1);
            if (!this.isSubAgent && this.session !== undefined) {
              YuyuIcon({ icon: 'chevron-down', iconSize: 12, tint: this.palette.ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
          }.constraintSize({ maxWidth: '100%' });
          this.Subtitle();
        }
        .flexShrink(1)
        .constraintSize({ minHeight: BarSize.button })
        .justifyContent(FlexAlign.Center)
        .accessibilityGroup(true)
        .accessibilityRole(!this.isSubAgent && this.session !== undefined ? AccessibilityRoleType.BUTTON :
          AccessibilityRoleType.TEXT)
        .accessibilityText([this.title(), this.subtitle(), this.session?.pr ? '#' + this.session!.pr!.number : '']
          .join(' ').trim())
        .onClick((): void => {
          if (!this.isSubAgent && this.session !== undefined) this.onTitle();
        });
        if (this.openOn > 1) {
          Row({ space: 3 }) {
            YuyuIcon({ icon: 'eye', iconSize: 13, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
            Text(String(this.openOn)).fontSize(scaledFont(TypeSize.small, this.textSizeIndex)).fontColor(this.palette.ink2);
          }
          .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button }).padding({ left: 5, right: 5 })
          .justifyContent(FlexAlign.Center).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(sessionStrings(this.strings.language).openOnDevices.replace('{count}', String(this.openOn)))
          .onClick((): void => this.onViewers());
        }
      }
    }
    .constraintSize({ maxWidth: '100%', minHeight: BarSize.button })
    .padding({ left: 14, right: 14, top: 2, bottom: 2 })
    .borderRadius(BarSize.button).clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, glassOptions(this.palette, this.isDark))
    .border(glassEdge(this.palette, this.isDark)).shadow(glassShadow(this.isDark, this.palette));
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: BarSize.gap }) {
        if (this.showBack) {
          Stack({ alignContent: Alignment.TopEnd }) {
            GlassButton({
              icon: 'back', label: this.strings.back + (this.waitingElsewhere > 0 ? ', ' +
                sessionStrings(this.strings.language).needsYouCount.replace('{count}', String(this.waitingElsewhere)) : ''),
              buttonSize: BarSize.button, palette: this.palette,
              isDark: this.isDark, onTap: (): void => this.onBack(),
            });
            if (this.waitingElsewhere > 0) {
              Text(this.waitingElsewhere > 99 ? '99+' : String(this.waitingElsewhere))
                .fontSize(TypeSize.small).fontWeight(FontWeight.Bold).fontColor(this.palette.att)
                .padding({ left: 5, right: 5, top: 1, bottom: 1 }).backgroundColor(this.palette.attTint)
                .borderRadius(12).offset({ x: 4, y: -3 }).hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
            }
          }
        } else {
          Blank().width(BarSize.button);
        }
        Row() {
          if (this.workflow !== undefined && !this.renaming) {
            WorkflowTabs({
              at: 'source', name: this.title(), agentId: this.session?.agentId ?? '',
              icon: this.session?.archivedAt !== undefined ? 'archive' : this.away ? 'wifi-off' : '',
              states: workflowRingStates(this.workflow!, this.away),
              label: workflowTabText(this.workflow!, this.strings.language),
              spoken: workflowTabSpoken(this.workflow!, this.away, this.strings.language),
              palette: this.palette, language: this.strings.language, isDark: this.isDark,
              textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
              onGo: (): void => this.onWorkflow(), onMenu: (): void => this.onTitle(),
            });
          } else {
            this.Title();
          }
        }.layoutWeight(1).justifyContent(FlexAlign.Center);
        if (this.showPanelButton) {
          GlassButton({
            icon: 'panel', label: sessionStrings(this.strings.language).sidePanel +
              (this.panelHasNew ? (this.strings.language === 'zh-CN' ? '，有新内容' : ', new activity') : ''),
            buttonSize: BarSize.button,
            tint: this.panelHasNew ? this.palette.control : this.palette.ink,
            palette: this.palette, isDark: this.isDark, onTap: (): void => this.onTools(),
          })
          .gesture(LongPressGesture({ duration: 500 }).onAction((): void => this.onOpenLastPanel()));
        } else {
          Blank().width(BarSize.button);
        }
      }
      .width('100%').constraintSize({ minHeight: BarSize.top })
      .padding({ left: BarSize.edge, right: BarSize.edge })
      .onAreaChange((_old: Area, next: Area): void => {
        if (Number(next.height) > 0) this.onBarHeightChange(Number(next.height));
      });
      if (this.hasSwarm) {
        SwarmHeaderChip({
          workingCount: this.swarmWorkingCount, needsYouCount: this.swarmNeedsYouCount, isOpen: this.swarmPanelOpen,
          palette: this.palette, language: this.strings.language, isDark: this.isDark,
          onTap: (): void => this.onOpenSwarm(),
        });
      }
      if (this.finding) {
        SessionFindBar({
          findQuery: this.findQuery, findIndex: this.findIndex, findTotal: this.findTotal, palette: this.palette,
          strings: this.strings, textSizeIndex: this.textSizeIndex, isDark: this.isDark,
          onFindQueryChange: this.onFindQueryChange, onFindStep: this.onFindStep, onCloseFind: this.onCloseFind,
        });
      }
      if (this.signal() === 'connected' && this.slowNotice.length > 0) {
        SlowConnectionBanner({
          notice: this.slowNotice, palette: this.palette, textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion,
        });
      }
      if ((this.signal() === 'unreachable' || this.signal() === 'offline') &&
        (!this.awayBelow || this.needsMoreThanRetry())) {
        Row({ space: 8 }) {
          Text(this.unavailable()).fontColor(this.palette.warning)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).layoutWeight(1);
          Button(this.strings.retry)
            .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex)).fontColor(this.palette.control)
            .constraintSize({ minHeight: BarSize.button, minWidth: BarSize.button, maxWidth: '45%' })
            .backgroundColor(Color.Transparent).onClick((): void => this.onRetry());
        }
        .padding({ left: 12, right: 6 }).margin({ left: BarSize.edge, right: BarSize.edge })
        .backgroundColor(this.palette.subtle).borderRadius(16);
      }
    }
    .width('100%').padding({ bottom: 3 });
  }
}
