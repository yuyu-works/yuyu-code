// Session top navigation bar ported 1:1 from Kettu for iOS (SessionBar.swift, SessionScreen.swift, FindBar.swift):
// liquid-glass back and panel buttons, centered title with chevron badge and inline rename input,
// branch / pull request / viewer count subtitle, and liquid-glass find-in-session bar.

import type {
  HostSignal, HostSummary, ProjectIcon, PullRequestRef, SessionSummary, TaskSummary,
} from '@yuyu/kit';
import { pullRequestIcon, subagentDisplayTitle } from '@yuyu/kit';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { BarSize } from '../theme/Metrics';
import { scaledFont } from '../theme/Typography';
import { workflowRingStates, workflowTabSpoken, workflowTabText } from '../yuyu/YuyuWorkflowWords';
import { YuyuIcon } from './YuyuIcon';
import { ConnectionMark, signalColor } from './ConnectionMark';
import { ProjectIconMark } from './ProjectIconMark';
import { prStateColor } from './SessionBarMenus';
import { SlowConnectionBanner } from './SlowConnectionBanner';
import { SwarmHeaderChip } from './SwarmMarks';
import { WorkflowTabs } from './WorkflowTabs';

function headerGlassOptions(isDark: boolean, fallback: string): BackgroundBlurStyleOptions {
  return {
    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
    inactiveColor: fallback,
    colorMode: isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
    adaptiveColor: AdaptiveColor.DEFAULT,
  };
}

@Component
export struct SessionFindBar {
  @Prop findQuery: string = '';
  @Prop findIndex: number = 0;
  @Prop findTotal: number = 0;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  onFindQueryChange: (val: string) => void = () => {};
  onFindStep: (delta: number) => void = () => {};
  onCloseFind: () => void = () => {};

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#3A000000' : '#16000000', offsetY: 2 };
  }

  private findCounterText(): string {
    if (this.findTotal <= 0) return '0';
    const shown = Math.max(1, this.findTotal - Math.min(this.findIndex, this.findTotal - 1));
    return `${shown} / ${this.findTotal}`;
  }

  build() {
    Row({ space: 6 }) {
      YuyuIcon({ icon: 'search', iconSize: 16, tint: this.palette.ink3 });
      TextInput({ text: this.findQuery, placeholder: sessionStrings(this.strings.language).findInSession })
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(Color.Transparent)
        .padding({ left: 2, right: 2, top: 6, bottom: 6 })
        .layoutWeight(1)
        .constraintSize({ minHeight: 38 })
        .enterKeyType(EnterKeyType.Search)
        .defaultFocus(true)
        .onChange((val: string): void => this.onFindQueryChange(val))
        .onSubmit((): void => this.onFindStep(1));
      if (this.findQuery.trim().length >= 2) {
        Text(this.findCounterText())
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
      }
      Row() {
        YuyuIcon({ icon: 'chevron-up', iconSize: 17, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .justifyContent(FlexAlign.Center)
      .borderRadius(18)
      .responseRegion({ x: -3, y: -6, width: 42, height: 48 })
      .opacity(this.findTotal === 0 || this.findIndex >= this.findTotal - 1 ? 0.35 : 1)
      .accessibilityText(sessionStrings(this.strings.language).earlierMatch)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => {
        if (this.findTotal > 0 && this.findIndex < this.findTotal - 1) this.onFindStep(1);
      });
      Row() {
        YuyuIcon({ icon: 'chevron-down', iconSize: 17, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .justifyContent(FlexAlign.Center)
      .borderRadius(18)
      .responseRegion({ x: -3, y: -6, width: 42, height: 48 })
      .opacity(this.findTotal === 0 || this.findIndex <= 0 ? 0.35 : 1)
      .accessibilityText(sessionStrings(this.strings.language).laterMatch)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => {
        if (this.findTotal > 0 && this.findIndex > 0) this.onFindStep(-1);
      });
      Row() {
        YuyuIcon({ icon: 'close', iconSize: 17, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .justifyContent(FlexAlign.Center)
      .borderRadius(18)
      .responseRegion({ x: -3, y: -6, width: 42, height: 48 })
      .accessibilityText(sessionStrings(this.strings.language).closeLabel)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => this.onCloseFind());
    }
    .constraintSize({ minHeight: 40 })
    .padding({ left: 12, right: 6, top: 2, bottom: 2 })
    .margin({ left: 16, right: 16, bottom: 4 })
    .borderRadius(20)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, headerGlassOptions(this.isDark, this.palette.raised))
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow(this.glassShadow());
  }
}

@Component
export struct SessionHeader {
  /** The workflow that goes with this conversation, a switch away in the title's place. */
  @Prop workflow: TaskSummary | undefined = undefined;
  /** Their computer is out of reach, so nothing is known to be at work. */
  @Prop away: boolean = false;
  /** The bar in the composer's place says that the computer is away. */
  @Prop awayBelow: boolean = false;
  onWorkflow: () => void = () => {};
  @Prop session: SessionSummary | undefined = undefined;
  @Prop @Watch('syncRestored') host: HostSummary | undefined = undefined;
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
  @Prop hideViewersInSubtitle: boolean = false;
  @Prop waitingElsewhere: number = 0;
  @Prop projectIcon: ProjectIcon | undefined = undefined;
  @Prop projectRepo: boolean = false;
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
  @State restored: boolean = false;
  @State private headerWidthVp: number = 390;
  private restoreTimer: number = -1;
  onBack: () => void = () => {};
  onRetry: () => void = () => {};
  onToggleSessionMenu: () => void = () => {};
  onTogglePanelMenu: () => void = () => {};
  onOpenLastPanel: () => void = () => {};
  onOpenSwarm: () => void = () => {};
  onToggleViewersMenu: () => void = () => {};
  onRenameChange: (value: string) => void = () => {};
  onFinishRename: () => void = () => {};
  onFindQueryChange: (value: string) => void = () => {};
  onFindStep: (delta: number) => void = () => {};
  onCloseFind: () => void = () => {};
  onBarHeightChange: (height: number) => void = () => {};

  aboutToAppear(): void { this.syncRestored(); }
  aboutToDisappear(): void { clearTimeout(this.restoreTimer); }

  syncRestored(): void {
    clearTimeout(this.restoreTimer);
    const remaining = (this.host?.restoredAt ?? 0) + 2500 - Date.now();
    this.restored = this.signal() === 'connected' && remaining > 0;
    if (this.restored) this.restoreTimer = setTimeout((): void => { this.restored = false; }, remaining);
  }

  private signal(): HostSignal {
    return this.host?.signal ?? (this.host !== undefined && this.host.connection !== 'offline' ? 'connected' : 'offline');
  }

  private resolvedTitle(): string {
    const copy = sessionStrings(this.strings.language);
    if (this.isSubAgent) {
      return subagentDisplayTitle(this.session, copy.subagent, copy.session);
    }
    if (this.displayTitle.length > 0) return this.displayTitle;
    return this.session?.title ?? copy.session;
  }

  private isConnectingOrRestored(): boolean {
    const sig = this.signal();
    return sig === 'connecting' || sig === 'reconnecting' || this.restored;
  }

  private connectionSubtitle(): string {
    const copy = sessionStrings(this.strings.language);
    if (this.signal() === 'connecting' || this.signal() === 'reconnecting') {
      return `${this.signal() === 'connecting' ? copy.connecting : copy.reconnecting} ${this.session?.hostName ?? ''}`;
    }
    return copy.restored;
  }

  private unavailable(): string {
    const copy = sessionStrings(this.strings.language);
    switch (this.host?.connectionReason) {
      case 'removed':
      case 'rejected': return copy.removed;
      case 'update_client': return copy.updateClient;
      case 'update_host': return copy.updateHost;
      case 'other_account': return copy.otherAccount;
      default: return this.signal() === 'unreachable' ? `${copy.unreachable} ${this.session?.hostName ?? ''}` :
        `${this.session?.hostName ?? ''} ${copy.disconnected}`;
    }
  }

  /** Another try would not help, so it says what would. */
  private needsMoreThanRetry(): boolean {
    const reason = this.host?.connectionReason;
    return reason === 'removed' || reason === 'rejected' || reason === 'update_client' || reason === 'update_host' ||
      reason === 'other_account';
  }

  private branchText(): string {
    return this.session?.branch ?? '';
  }

  /** As wide as on the workflow's page, so the switch stays where it is between the two. */
  private buttonSide(): number {
    return this.workflow === undefined ? 40 : BarSize.button;
  }

  private prRef(): PullRequestRef | undefined {
    return this.session?.pr;
  }

  private fallbackProject(): string {
    if (this.session === undefined || this.session.scratch === true) return '';
    return this.session.projectName.trim();
  }

  private fallbackHost(): string {
    return this.session?.hostName ?? this.host?.name ?? '';
  }

  private waitingBadgeText(): string {
    return this.waitingElsewhere > 99 ? '99+' : String(this.waitingElsewhere);
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#3A000000' : '#16000000', offsetY: 2 };
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: this.workflow === undefined ? 6 : 10 }) {
        if (this.showBack) {
          Stack({ alignContent: Alignment.TopEnd }) {
            Stack({ alignContent: Alignment.Center }) {
              Column()
                .width('100%')
                .height('100%')
                .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, headerGlassOptions(this.isDark, this.palette.subtle));
              if (this.isDark) {
                Column().width('100%').height('100%').backgroundColor('#14FFFFFF');
              }
              YuyuIcon({ icon: 'back', iconSize: 22, tint: this.palette.ink });
            }
            .width(this.buttonSide())
            .height(this.buttonSide())
            .borderRadius(this.buttonSide() / 2)
            .clip(true)
            .border({ width: 0.5, color: this.glassBorder() });

            if (this.waitingElsewhere > 0) {
              Text(this.waitingBadgeText())
                .fontSize(10.5)
                .maxFontScale(1)
                .fontWeight(FontWeight.Bold)
                .fontColor('#FFFFFF')
                .textAlign(TextAlign.Center)
                .height(18)
                .constraintSize({ minWidth: 18 })
                .padding({ left: 5, right: 5 })
                .borderRadius(9)
                .backgroundColor(this.palette.attDot)
                .border({ width: 2, color: this.palette.app })
                .offset({ x: 7, y: -5 });
            }
          }
          .width(this.buttonSide())
          .height(this.buttonSide())
          .accessibilityText(this.strings.back)
          .onClick((): void => this.onBack());
        } else {
          Blank().width(this.buttonSide());
        }
        Column({ space: 2 }) {
          if (this.renaming) {
            TextInput({ text: this.renameDraft, placeholder: sessionStrings(this.strings.language).titlePlaceholder })
              .fontSize(scaledFont(16, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .textAlign(TextAlign.Center)
              .backgroundColor(Color.Transparent)
              .padding({ left: 6, right: 6, top: 6, bottom: 6 })
              .width('100%')
              .constraintSize({ minHeight: 38 })
              .enterKeyType(EnterKeyType.Done)
              .defaultFocus(true)
              .onChange((val: string): void => this.onRenameChange(val))
              .onSubmit((): void => this.onFinishRename())
              .onBlur((): void => this.onFinishRename());
          } else if (this.workflow !== undefined) {
            WorkflowTabs({
              at: 'source',
              name: this.resolvedTitle(),
              agentId: this.session?.agentId ?? '',
              icon: this.session?.archivedAt !== undefined ? 'archive' : this.away ? 'wifi-off' : '',
              states: workflowRingStates(this.workflow!, this.away),
              label: workflowTabText(this.workflow!, this.strings.language),
              spoken: workflowTabSpoken(this.workflow!, this.away, this.strings.language),
              palette: this.palette,
              language: this.strings.language,
              isDark: this.isDark,
              textSizeIndex: this.textSizeIndex,
              reduceMotion: this.reduceMotion,
              onGo: (): void => this.onWorkflow(),
              onMenu: (): void => this.onToggleSessionMenu(),
            });
          } else {
            Row({ space: 5 }) {
              Text(this.resolvedTitle())
                .fontSize(scaledFont(15.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1);
              if (!this.isSubAgent) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 });
                }
                .width(17)
                .height(17)
                .borderRadius(9)
                .backgroundColor(this.palette.selected);
              }
            }
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .constraintSize({ maxWidth: '100%' })
            .onClick((): void => {
              if (!this.isSubAgent) this.onToggleSessionMenu();
            });

            if (this.isConnectingOrRestored()) {
              Row({ space: 5 }) {
                ConnectionMark({ signal: this.signal(), palette: this.palette, dotSize: 6 });
                Text(this.connectionSubtitle())
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .justifyContent(FlexAlign.Center)
              .constraintSize({ maxWidth: '100%' })
              .onClick((): void => {
                if (!this.isSubAgent) this.onToggleSessionMenu();
              });
            } else if (this.signal() === 'connected' && this.slowNotice.length > 0) {
              Row({ space: 5 }) {
                ConnectionMark({ signal: 'reconnecting', palette: this.palette, dotSize: 6 });
                Text(this.slowNotice)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .justifyContent(FlexAlign.Center)
              .constraintSize({ maxWidth: '100%' })
              .onClick((): void => {
                if (!this.isSubAgent) this.onToggleSessionMenu();
              });
            } else if (this.isSubAgent) {
              Text(sessionStrings(this.strings.language).subagentOf.replace('{parent}',
                this.parentTitle.length > 0 ? this.parentTitle : sessionStrings(this.strings.language).itsSession))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '100%' });
            } else if (this.parentTitle.length > 0) {
              Text(sessionStrings(this.strings.language).subSessionOf.replace('{parent}', this.parentTitle))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '100%' })
                .onClick((): void => this.onToggleSessionMenu());
            } else if (this.branchText().length > 0 || this.prRef() !== undefined) {
              Row({ space: 5 }) {
                if (this.branchText().length > 0) {
                  Row({ space: 4 }) {
                    YuyuIcon({ icon: 'branch', iconSize: 12, tint: this.palette.ink3 });
                    Text(this.branchText())
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .flexShrink(1);
                  }
                  .alignItems(VerticalAlign.Center)
                  .flexShrink(1)
                  .onClick((): void => this.onToggleSessionMenu());
                }
                if (this.branchText().length > 0 && this.prRef() !== undefined) {
                  Text('·')
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .opacity(0.5);
                }
                if (this.prRef() !== undefined) {
                  Row({ space: 3 }) {
                    YuyuIcon({
                      icon: pullRequestIcon(this.prRef()!.state),
                      iconSize: 13,
                      tint: prStateColor(this.prRef()!.state, this.isDark),
                    });
                    Text(`#${this.prRef()!.number}`)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(prStateColor(this.prRef()!.state, this.isDark));
                  }
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => this.onToggleSessionMenu());
                }
                if (this.openOn > 1 && !this.hideViewersInSubtitle) {
                  Text('·')
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .opacity(0.5);
                  Row({ space: 3 }) {
                    YuyuIcon({ icon: 'eye', iconSize: 12, tint: this.palette.ink3 });
                    Text(`${this.openOn}`)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(VerticalAlign.Center)
                  .padding({ left: 3, right: 3, top: 2, bottom: 2 })
                  .onClick((): void => this.onToggleViewersMenu());
                }
              }
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .constraintSize({ maxWidth: '100%' });
            } else if (this.fallbackProject().length > 0 || this.fallbackHost().length > 0 || (this.openOn > 1 && !this.hideViewersInSubtitle)) {
              Row({ space: 5 }) {
                if (this.fallbackProject().length > 0 || this.fallbackHost().length > 0) {
                  Row({ space: 4 }) {
                    if (this.fallbackProject().length > 0) {
                      ProjectIconMark({
                        icon: this.projectIcon,
                        markSize: 12,
                        fallbackKind: 'line',
                        repo: this.projectRepo,
                        defaultIconTint: this.palette.ink3,
                        palette: this.palette,
                      });
                    } else {
                      YuyuIcon({
                        icon: 'computer',
                        iconSize: 12,
                        tint: this.palette.ink3,
                      });
                    }
                    Text(this.fallbackProject().length > 0 && this.fallbackHost().length > 0
                      ? `${this.fallbackProject()} · ${this.fallbackHost()}`
                      : (this.fallbackProject().length > 0 ? this.fallbackProject() : this.fallbackHost()))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .flexShrink(1);
                  }
                  .alignItems(VerticalAlign.Center)
                  .flexShrink(1)
                  .onClick((): void => this.onToggleSessionMenu());
                }
                if (this.openOn > 1 && !this.hideViewersInSubtitle) {
                  if (this.fallbackProject().length > 0 || this.fallbackHost().length > 0) {
                    Text('·')
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .opacity(0.5);
                  }
                  Row({ space: 3 }) {
                    YuyuIcon({ icon: 'eye', iconSize: 12, tint: this.palette.ink3 });
                    Text(`${this.openOn}`)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(VerticalAlign.Center)
                  .padding({ left: 3, right: 3, top: 2, bottom: 2 })
                  .onClick((): void => this.onToggleViewersMenu());
                }
              }
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .constraintSize({ maxWidth: '100%' });
            }
          }
        }
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .height(47)
        .layoutWeight(1)
        .accessibilityDescription(this.isSubAgent
          ? sessionStrings(this.strings.language).subagent
          : sessionStrings(this.strings.language).session);

        if (this.hasSwarm && this.headerWidthVp >= 600) {
          SwarmHeaderChip({
            workingCount: this.swarmWorkingCount,
            needsYouCount: this.swarmNeedsYouCount,
            isOpen: this.swarmPanelOpen,
            palette: this.palette,
            language: this.strings.language,
            isDark: this.isDark,
            onTap: (): void => this.onOpenSwarm(),
          });
        }

        if (this.showPanelButton) {
          Stack({ alignContent: Alignment.Center }) {
            Column()
              .width('100%')
              .height('100%')
              .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, headerGlassOptions(this.isDark, this.palette.subtle));
            if (this.isDark) {
              Column().width('100%').height('100%').backgroundColor('#14FFFFFF');
            }
            YuyuIcon({ icon: 'panel', iconSize: 19, tint: this.palette.ink });
            if (this.panelHasNew) {
              Circle()
                .width(7)
                .height(7)
                .fill(this.palette.control)
                .offset({ x: 9, y: -9 });
            }
          }
          .width(this.buttonSide())
          .height(this.buttonSide())
          .borderRadius(this.buttonSide() / 2)
          .clip(true)
          .border({ width: 0.5, color: this.glassBorder() })
          .accessibilityText(sessionStrings(this.strings.language).sidePanel)
          .onClick((): void => this.onTogglePanelMenu())
          .gesture(LongPressGesture({ duration: 500 }).onAction((): void => this.onOpenLastPanel()));
        } else {
          Blank().width(this.buttonSide());
        }
      }
      .height(52)
      .width('100%')
      .padding({ left: this.workflow === undefined ? 12 : BarSize.edge, right: this.workflow === undefined ? 12 : BarSize.edge })
      .onAreaChange((_old: Area, next: Area): void => {
        const w = Number(next.width);
        if (w > 0 && Math.abs(w - this.headerWidthVp) > 1) this.headerWidthVp = w;
        const h = Number(next.height);
        if (h > 0) this.onBarHeightChange(h);
      });

      if (this.hasSwarm && this.headerWidthVp < 600) {
        Row() {
          SwarmHeaderChip({
            workingCount: this.swarmWorkingCount,
            needsYouCount: this.swarmNeedsYouCount,
            isOpen: this.swarmPanelOpen,
            palette: this.palette,
            language: this.strings.language,
            isDark: this.isDark,
            onTap: (): void => this.onOpenSwarm(),
          });
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding({ left: 16, right: 16, top: 2, bottom: 2 });
      }

      if (this.finding) {
        SessionFindBar({
          findQuery: this.findQuery,
          findIndex: this.findIndex,
          findTotal: this.findTotal,
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.textSizeIndex,
          isDark: this.isDark,
          onFindQueryChange: (val: string): void => this.onFindQueryChange(val),
          onFindStep: (delta: number): void => this.onFindStep(delta),
          onCloseFind: (): void => this.onCloseFind(),
        });
      }

      if (this.signal() === 'connected' && this.slowNotice.length > 0) {
        Column() {
          SlowConnectionBanner({
            notice: this.slowNotice,
            palette: this.palette,
            textSizeIndex: this.textSizeIndex,
            reduceMotion: this.reduceMotion,
          });
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 4 });
      }

      if ((this.signal() === 'unreachable' || this.signal() === 'offline') &&
        (!this.awayBelow || this.needsMoreThanRetry())) {
        Row({ space: 8 }) {
          ConnectionMark({ signal: this.signal(), palette: this.palette });
          Text(this.unavailable())
            .fontColor(signalColor(this.signal(), this.palette))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .maxLines(2)
            .layoutWeight(1);
          Button(this.strings.retry)
            .height(30)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.control)
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onRetry());
        }
        .width('100%')
        .padding({ left: 12, right: 6 })
        .margin({ left: 16, right: 16, bottom: 4 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(16)
        .constraintSize({ minHeight: 36 });
      }
    }
    .width('100%')
    .padding({ bottom: 3 });
  }
}
