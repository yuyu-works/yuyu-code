// Archived Sessions screen ported 1:1 from Kettu for iOS ArchivedSessionsView.swift:
// Search bar with highlighted matches, Project & Agent facet filter chips, date-bucketed groups,
// quiet Restore / Delete row buttons, tap to open read-only with ArchivedBar, Undo toast on restore,
// Dust-Dissolve deletion, and Select batch mode with floating Liquid Glass bar.

import {
  IOS_PARITY_UI,
  activeProjectOwnerByPath,
  archivedAgentFacets,
  archivedFilterAll,
  archivedFilterNoProject,
  archivedFilterProject,
  archivedHighlightSpans,
  archivedProjectFacets,
  archivedProjectFiltersEqual,
  archivedQueryWords,
  filterArchivedSessions,
  groupArchivedByDate,
  matchesArchivedBot,
} from '@yuyu/kit';
import type {
  ArchivedAgentFacet,
  ArchivedBotFilter,
  ArchivedDateGroup,
  ArchivedProjectFacet,
  ArchivedProjectFilter,
  BotHomeHostSnapshot,
  BotSessionRef,
  HighlightSpan,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { formatMonthHeading, projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { AgentBubble, agentMarkMedia } from '../components/AgentMark';
import { YuyuIcon } from '../components/YuyuIcon';
import { ProjectIconMark } from '../components/ProjectIconMark';
import { rowDustCoordinator } from '../components/RowDustOverlay';
import type { DustDissolvePiece } from '../components/RowDustOverlay';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { YuyuArchiveBar } from '../yuyu/parity/YuyuArchiveBar';
import { Scrim } from '../components/Scrim';
import { minTouchRegion } from '../theme/TouchRegion';

interface DeleteConfirmTarget {
  sessions: SessionSummary[];
}

function formatArchivedClock(ts: number | undefined, lang: AppLanguage): string {
  if (ts === undefined || ts <= 0) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
    const h = d.getHours() < 10 ? `0${d.getHours()}` : `${d.getHours()}`;
    const m = d.getMinutes() < 10 ? `0${d.getMinutes()}` : `${d.getMinutes()}`;
    return `${h}:${m}`;
  }
  return lang === 'zh-CN' ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getMonth() + 1}/${d.getDate()}`;
}

@Component
export struct ArchivedSessionsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop initialHostId: string | null = null;
  @Prop initialProjectPath: string | null = null;
  @Prop initialBot: ArchivedBotFilter | null = null;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};

  @State query: string = '';
  @State projectFilter: ArchivedProjectFilter = archivedFilterAll();
  @State botFilter: ArchivedBotFilter | null = null;
  @State agentFilter: string | undefined = undefined;
  @State selecting: boolean = false;
  @State selectedIds: string[] = [];
  @State deleteTarget: DeleteConfirmTarget | null = null;

  aboutToAppear(): void {
    if (this.initialProjectPath !== null) {
      this.projectFilter = this.initialProjectPath.length > 0
        ? archivedFilterProject(this.initialProjectPath)
        : archivedFilterNoProject();
    }
    if (this.initialBot !== null) {
      this.botFilter = this.initialBot;
    }
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private resolveProjectName(path: string): string {
    if (path.length === 0) return projectStrings(this.lang()).noProject;
    if (this.initialHostId !== null) {
      const p = this.store.projectFor(this.initialHostId, path);
      if (p !== undefined) return p.name;
    }
    return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  }

  private resolveAgentName(agentId: string): string {
    if (this.initialHostId !== null) {
      return this.store.agentNameForHost(this.initialHostId, agentId);
    }
    const found = this.store.archivedSessions.find((s: SessionSummary): boolean => s.agentId === agentId);
    return found?.agentName ?? agentId;
  }

  private scopedAll(): SessionSummary[] {
    const dustHidden = new Set<string>(this.store.dustHiddenSessionIds);
    return this.store.archivedSessions.filter((s: SessionSummary): boolean => {
      if (dustHidden.has(s.id)) return false;
      if (this.initialHostId !== null && s.hostId !== this.initialHostId) return false;
      return true;
    });
  }

  private projectOwners(): Map<string, string> | undefined {
    if (this.initialHostId === null) return undefined;
    return activeProjectOwnerByPath(this.store.projectsForHost(this.initialHostId));
  }

  private resolveBotOwner(): ((sessionHostId: string, botRef: BotSessionRef | undefined) => string) | undefined {
    if (this.botFilter === null) return undefined;
    let snapshots: BotHomeHostSnapshot[] | undefined = undefined;
    return (sessionHostId: string, botRef: BotSessionRef | undefined): string => {
      if (botRef?.homeHostId && !snapshots) snapshots = this.store.botHomeHostSnapshots();
      return this.store.resolveBotHomeHost(sessionHostId, botRef, snapshots);
    };
  }

  private filtered(projectOnly: boolean = false): SessionSummary[] {
    return filterArchivedSessions(
      this.scopedAll(),
      this.projectFilter,
      projectOnly ? undefined : this.agentFilter,
      projectOnly ? '' : this.query,
      (p: string): string => this.resolveProjectName(p),
      (a: string): string => this.resolveAgentName(a),
      this.projectOwners(),
      this.botFilter,
      this.resolveBotOwner(),
    );
  }

  private groups(): ArchivedDateGroup[] {
    return groupArchivedByDate(this.filtered(), Date.now());
  }

  private projectFacetSessions(): SessionSummary[] {
    if (this.botFilter === null) return this.scopedAll();
    return filterArchivedSessions(
      this.scopedAll(),
      archivedFilterAll(),
      undefined,
      '',
      (p: string): string => this.resolveProjectName(p),
      (a: string): string => this.resolveAgentName(a),
      this.projectOwners(),
      this.botFilter,
      this.resolveBotOwner(),
    );
  }

  private projectFacets(): ArchivedProjectFacet[] {
    return archivedProjectFacets(
      this.projectFacetSessions(),
      (p: string): string => this.resolveProjectName(p),
      projectStrings(this.lang()).noProject,
      this.projectOwners(),
    );
  }

  private agentFacets(): ArchivedAgentFacet[] {
    return archivedAgentFacets(
      IOS_PARITY_UI ? this.filtered(true) : this.scopedAll(),
      (a: string): string => this.resolveAgentName(a),
    );
  }

  private canChange(list: SessionSummary[]): boolean {
    return list.length > 0 && (!IOS_PARITY_UI || list.every(row => this.store.isHostConnected(row.hostId)));
  }

  private canChangeSelection(): boolean {
    return IOS_PARITY_UI ? this.canChange(this.selectedSessionObjects()) : this.selectedIds.length > 0;
  }

  private hasActiveFilters(): boolean {
    return this.query.trim().length > 0 || this.projectFilter.kind !== 'all' ||
      this.botFilter !== null || this.agentFilter !== undefined;
  }

  private clearFilters(): void {
    this.query = '';
    this.projectFilter = archivedFilterAll();
    this.botFilter = null;
    this.agentFilter = undefined;
  }

  private isSelected(id: string): boolean {
    return this.selectedIds.includes(id);
  }

  private toggleSelected(id: string): void {
    if (this.isSelected(id)) {
      this.selectedIds = this.selectedIds.filter((x: string): boolean => x !== id);
    } else {
      this.selectedIds = this.selectedIds.concat([id]);
    }
  }

  private selectAllVisible(): void {
    this.selectedIds = this.filtered().map((s: SessionSummary): string => s.id);
  }

  private selectNone(): void {
    this.selectedIds = [];
  }

  private groupAllSelected(group: ArchivedDateGroup): boolean {
    if (group.sessions.length === 0) return false;
    for (let i = 0; i < group.sessions.length; i++) {
      if (!this.isSelected(group.sessions[i].id)) return false;
    }
    return true;
  }

  private toggleGroupSelected(group: ArchivedDateGroup): void {
    if (this.groupAllSelected(group)) {
      const drop = new Set<string>(group.sessions.map((s: SessionSummary): string => s.id));
      this.selectedIds = this.selectedIds.filter((id: string): boolean => !drop.has(id));
    } else {
      const next = this.selectedIds.slice();
      for (let i = 0; i < group.sessions.length; i++) {
        const id = group.sessions[i].id;
        if (!next.includes(id)) next.push(id);
      }
      this.selectedIds = next;
    }
  }

  private groupHeading(group: ArchivedDateGroup): string {
    const ps = projectStrings(this.lang());
    switch (group.kind) {
      case 'today': return ps.today;
      case 'yesterday': return ps.yesterday;
      case 'this_week': return ps.earlierThisWeek;
      default: return formatMonthHeading(group.monthYear ?? new Date().getFullYear(), group.monthIndex ?? 0, this.lang());
    }
  }

  private activeProjectChipLabel(): string {
    const ps = projectStrings(this.lang());
    if (this.projectFilter.kind === 'all') return ps.projectFilter;
    if (this.projectFilter.kind === 'no_project') return ps.noProject;
    return this.resolveProjectName(this.projectFilter.path ?? '');
  }

  private activeBotChipLabel(): string {
    if (this.botFilter === null) return '';
    const live = this.store.botById(this.botFilter.hostId, this.botFilter.botId);
    if (live !== undefined && live.name.length > 0) return live.name;
    const owner = this.resolveBotOwner();
    const match = this.scopedAll().find((s: SessionSummary): boolean =>
      matchesArchivedBot(s, this.botFilter!, owner) && (s.bot?.botName?.length ?? 0) > 0);
    return match?.bot?.botName ?? this.botFilter.botId;
  }

  private activeAgentChipLabel(): string {
    const ps = projectStrings(this.lang());
    if (this.agentFilter === undefined) return ps.agentFilter;
    const match = this.agentFacets().find((f: ArchivedAgentFacet): boolean => f.agentId === this.agentFilter);
    return match !== undefined ? match.name : this.agentFilter;
  }

  private parentTitleFor(s: SessionSummary): string {
    if (s.parentId === undefined || s.parentId.length === 0) return '';
    return this.store.findSession(s.parentId)?.title ?? '';
  }

  private async restoreSessions(list: SessionSummary[]): Promise<void> {
    if (!this.canChange(list)) return;
    const ps = projectStrings(this.lang());
    const ids = list.map((s: SessionSummary): string => s.id);
    const results = await Promise.all(ids.map((id: string): Promise<boolean> => this.store.unarchiveSession(id)));
    const restoredIds: string[] = [];
    for (let i = 0; i < results.length; i++) {
      if (results[i]) restoredIds.push(ids[i]);
    }
    if (restoredIds.length === 0) return;
    const drop = new Set<string>(restoredIds);
    this.selectedIds = this.selectedIds.filter((id: string): boolean => !drop.has(id));
    if (this.selecting && this.selectedIds.length === 0) this.selecting = false;

    const msg = restoredIds.length === 1
      ? ps.restoredOneToast.replace('{title}', list[0].title || ps.untitledSession)
      : ps.restoredManyToast.replace('{n}', String(restoredIds.length));
    this.store.showToast(msg, ps.undo, (): void => {
      for (let i = 0; i < restoredIds.length; i++) {
        void this.store.archiveSession(restoredIds[i]);
      }
    }, 'undo');
  }

  private confirmDeleteTarget(): void {
    const target = this.deleteTarget;
    if (target === null) return;
    this.deleteTarget = null;
    if (!this.canChange(target.sessions)) return;
    const pieces: DustDissolvePiece[] = target.sessions.map((s: SessionSummary): DustDissolvePiece => ({
      componentId: `arch-row-${s.id}`,
      onHold: (): void => this.store.holdDeleteSession(s.id),
      onCommit: (): void => this.store.commitDeleteSession(s.id),
      onRollback: (): void => this.store.rollbackDeleteSession(s.id),
      performDelete: (): Promise<boolean> => this.store.deleteSession(s.id),
    }));
    const removedSet = new Set<string>(target.sessions.map((s: SessionSummary): string => s.id));
    this.selectedIds = this.selectedIds.filter((id: string): boolean => !removedSet.has(id));
    if (this.selecting && this.selectedIds.length === 0) this.selecting = false;
    void rowDustCoordinator.dissolve(this.getUIContext(), pieces, this.palette.app, this.store.reduceMotion);
  }

  private selectedSessionObjects(): SessionSummary[] {
    const set = new Set<string>(this.selectedIds);
    return this.filtered().filter((s: SessionSummary): boolean => set.has(s.id));
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  @Builder
  private ProjectChipLabel(clear: boolean) {
    ProjectIconMark({
      icon: this.projectFilter.kind === 'project' && this.projectFilter.path !== undefined && this.initialHostId !== null
        ? this.store.projectIconFor(this.initialHostId, this.projectFilter.path) : undefined,
      markSize: 13,
      fallbackKind: this.projectFilter.kind === 'no_project' ? 'dashed' : 'line',
      defaultIconTint: this.projectFilter.kind !== 'all' ? this.palette.control : this.palette.ink2,
      palette: this.palette,
    });
    Text(this.activeProjectChipLabel())
      .fontSize(scaledFont(13, this.store.textSizeIndex))
      .fontWeight(this.projectFilter.kind !== 'all' ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.projectFilter.kind !== 'all' ? this.palette.control : this.palette.ink2)
      .maxLines(1);
    YuyuIcon({ icon: clear ? 'close' : 'chevron-down', iconSize: clear ? 12 : 10, tint: this.palette.ink3 });
  }

  @Builder
  private ProjectFilterMenu() {
    Menu() {
      MenuItem({
        content: projectStrings(this.lang()).allProjectsCount.replace('{n}', String(this.projectFacetSessions().length)),
        labelInfo: this.projectFilter.kind === 'all' ? '✓' : '',
      })
        .onClick((): void => { this.projectFilter = archivedFilterAll(); });

      ForEach(this.projectFacets(), (facet: ArchivedProjectFacet) => {
        MenuItem({
          content: facet.name,
          labelInfo: `${archivedProjectFiltersEqual(this.projectFilter, facet.filter) ? '✓ ' : ''}${facet.count}`,
        })
          .onClick((): void => { this.projectFilter = facet.filter; });
      }, (facet: ArchivedProjectFacet): string => facet.key);
    }
  }

  @Builder
  private AgentFilterMenu() {
    Menu() {
      MenuItem({
        content: projectStrings(this.lang()).allAgentsCount.replace('{n}', String(
          IOS_PARITY_UI ? this.filtered(true).length : this.scopedAll().length)),
        labelInfo: this.agentFilter === undefined ? '✓' : '',
      })
        .onClick((): void => { this.agentFilter = undefined; });

      ForEach(this.agentFacets(), (facet: ArchivedAgentFacet) => {
        MenuItem({
          content: facet.name,
          labelInfo: `${this.agentFilter === facet.agentId ? '✓ ' : ''}${facet.count}`,
        })
          .onClick((): void => { this.agentFilter = facet.agentId; });
      }, (facet: ArchivedAgentFacet): string => facet.agentId);
    }
  }

  @Builder
  private RowContextMenu(session: SessionSummary) {
    if (!IOS_PARITY_UI || !this.selecting) {
      Menu() {
        MenuItem({ content: projectStrings(this.lang()).openReadOnly })
          .onClick((): void => this.onOpenSession(session.id));
        MenuItem({ content: projectStrings(this.lang()).restore })
          .enabled(this.canChange([session]))
          .onClick((): void => { void this.restoreSessions([session]); });
        MenuItem({ content: projectStrings(this.lang()).deleteEllipsis })
          .enabled(this.canChange([session]))
          .onClick((): void => { if (this.canChange([session])) this.deleteTarget = { sessions: [session] }; });
      }
    }
  }

  @Builder
  private RowSwipeEnd(session: SessionSummary) {
    Row() {
      Button(projectStrings(this.lang()).deleteAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.dangerStrong)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 14, right: 14 })
        .enabled(this.canChange([session]))
        .onClick((): void => { if (this.canChange([session])) this.deleteTarget = { sessions: [session] }; });
    }
    .padding({ left: 8 })
    .height('100%');
  }

  @Builder
  private HighlightedTitle(title: string) {
    Text() {
      ForEach(archivedHighlightSpans(title, archivedQueryWords(this.query)), (span: HighlightSpan, idx: number) => {
        Span(span.text)
          .fontColor(this.palette.ink)
          .fontWeight(span.matched ? FontWeight.Bold : FontWeight.Medium)
          .textBackgroundStyle({ color: span.matched ? this.palette.searchMark : Color.Transparent });
      }, (span: HighlightSpan, idx: number): string => `${idx}:${span.text}:${span.matched ? 1 : 0}`);
    }
    .fontSize(scaledFont(15, this.store.textSizeIndex))
    .maxLines(1)
    .textOverflow({ overflow: TextOverflow.Ellipsis });
  }

  @Builder
  private DeleteConfirmModal(target: DeleteConfirmTarget) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => { this.deleteTarget = null; } });

      Column({ space: 12 }) {
        Text(target.sessions.length === 1
          ? projectStrings(this.lang()).deleteSessionTitle.replace('{title}', target.sessions[0].title || projectStrings(this.lang()).untitledSession)
          : projectStrings(this.lang()).deleteBatchTitle.replace('{n}', String(target.sessions.length)))
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');

        Text((target.sessions.length === 1
          ? projectStrings(this.lang()).deleteSessionBody
          : projectStrings(this.lang()).deleteBatchBody)
          .replace('{host}', target.sessions[0]?.hostName ?? ''))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        Row({ space: 10 }) {
          Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .onClick((): void => { this.deleteTarget = null; });

          Button(projectStrings(this.lang()).deleteAction, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.dangerStrong)
            .borderRadius(13)
            .height(42)
            .layoutWeight(1)
            .enabled(this.canChange(target.sessions))
            .onClick((): void => this.confirmDeleteTarget());
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
    }
    .width('100%')
    .height('100%');
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column({ space: 0 }) {
        if (IOS_PARITY_UI) {
          YuyuArchiveBar({
            palette: this.palette, strings: this.strings, topInset: this.topInset, isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex, selecting: this.selecting,
            visible: this.filtered().length, selected: this.selectedSessionObjects().length,
            scope: [
              this.projectFilter.kind === 'all' ? '' : this.activeProjectChipLabel(),
              this.botFilter === null ? '' : this.activeBotChipLabel(),
            ].filter((part: string): boolean => part.length > 0).join(' · '),
            filtered: this.hasActiveFilters(),
            hostName: this.initialHostId === null ? projectStrings(this.lang()).allComputers :
              this.store.hostById(this.initialHostId)?.name ?? this.initialHostId,
            onBack: this.onBack,
            onSelect: (active: boolean) => { this.selecting = active; this.selectNone(); },
            onToggleAll: (select: boolean) => {
              if (select) this.selectAllVisible();
              else this.selectNone();
            },
          });
        } else {
          // Header bar
          Row({ space: 10 }) {
            if (this.selecting) {
              Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.subtle)
                .borderRadius(999)
                .constraintSize({ minHeight: 34, minWidth: 48 })
                .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                .responseRegion(minTouchRegion(34))
                .onClick((): void => {
                  this.selecting = false;
                  this.selectedIds = [];
                });
            } else {
              Stack({ alignContent: Alignment.Center }) {
                Column()
                  .width(36)
                  .height(36)
                  .borderRadius(18)
                  .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                    colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                    inactiveColor: this.palette.card,
                  });
                BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => this.onBack() });
              }
              .width(36)
              .height(36)
              .borderRadius(18)
              .border({ width: 0.5, color: this.glassBorder() })
              .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.strings.back)
              .onClick((): void => this.onBack());
            }

            Text(this.selecting
              ? (this.selectedIds.length > 0
                ? projectStrings(this.lang()).nSelected.replace('{n}', String(this.selectedIds.length))
                : projectStrings(this.lang()).selectSessions)
              : projectStrings(this.lang()).archivedSessions)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (this.selecting) {
              Button(this.selectedIds.length === this.filtered().length && this.filtered().length > 0
                ? projectStrings(this.lang()).noneSelect
                : projectStrings(this.lang()).all, { type: ButtonType.Normal })
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.subtle)
                .borderRadius(999)
                .constraintSize({ minHeight: 32, minWidth: 48 })
                .padding({ left: 12, right: 12, top: 5, bottom: 5 })
                .responseRegion(minTouchRegion(32))
                .onClick((): void => {
                  if (this.selectedIds.length === this.filtered().length) this.selectNone();
                  else this.selectAllVisible();
                });
            } else if (this.filtered().length > 0) {
              Button(projectStrings(this.lang()).selectAction, { type: ButtonType.Normal })
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(999)
                .constraintSize({ minHeight: 32, minWidth: 48 })
                .padding({ left: 12, right: 12, top: 5, bottom: 5 })
                .responseRegion(minTouchRegion(32))
                .onClick((): void => {
                  this.selecting = true;
                  this.selectedIds = [];
                });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
          .alignItems(VerticalAlign.Center);
        }

        // Search input
        if (this.scopedAll().length > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
            TextInput({
              text: this.query,
              placeholder: projectStrings(this.lang()).searchArchivedPrompt.replace('{n}', String(this.scopedAll().length)),
            })
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .layoutWeight(1)
              .constraintSize({ minHeight: 36 })
              .padding({ top: 6, bottom: 6 })
              .onChange((val: string): void => { this.query = val; });
            if (this.query.length > 0) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(24)
              .height(24)
              .responseRegion({ x: -12, y: -12, width: 48, height: 48 })
              .accessibilityGroup(true)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.strings.storageClear)
              .onClick((): void => { this.query = ''; });
            }
          }
          .constraintSize({ minHeight: 38 })
          .padding({ left: 12, right: 10 })
          .margin({ left: 16, right: 16, bottom: 8 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle);

          if (!IOS_PARITY_UI || !this.selecting) {
            // Horizontal Project & Agent filter chips
            Scroll() {
              Row({ space: 8 }) {
                if (IOS_PARITY_UI && this.projectFilter.kind !== 'all') {
                  Row({ space: 6 }) {
                    this.ProjectChipLabel(true);
                  }
                  .constraintSize({ minHeight: 30 }).padding({ left: 10, right: 9, top: 5, bottom: 5 })
                  .borderRadius(999).backgroundColor(this.palette.controlTint)
                  .responseRegion(minTouchRegion(30))
                  .accessibilityRole(AccessibilityRoleType.BUTTON)
                  .onClick((): void => { this.projectFilter = archivedFilterAll(); });
                } else if (this.projectFacets().length > 1) {
                  Row({ space: 6 }) {
                    this.ProjectChipLabel(false);
                  }
                  .constraintSize({ minHeight: 30 })
                  .padding({ left: 10, right: 9, top: 5, bottom: 5 })
                  .borderRadius(999)
                  .backgroundColor(this.projectFilter.kind !== 'all' ? this.palette.controlTint : this.palette.subtle)
                  .responseRegion(minTouchRegion(30))
                  .bindMenu(this.ProjectFilterMenu);
                }

                if (this.botFilter !== null) {
                  Row({ space: 6 }) {
                    YuyuIcon({ icon: 'bot', iconSize: 13, tint: this.palette.control });
                    Text(this.activeBotChipLabel())
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.control)
                      .maxLines(1);
                    YuyuIcon({ icon: 'close', iconSize: 12, tint: this.palette.ink3 });
                  }
                  .constraintSize({ minHeight: 30 }).padding({ left: 10, right: 9, top: 5, bottom: 5 })
                  .borderRadius(999).backgroundColor(this.palette.controlTint)
                  .responseRegion(minTouchRegion(30))
                  .accessibilityRole(AccessibilityRoleType.BUTTON)
                  .onClick((): void => { this.botFilter = null; });
                }

                if (this.agentFacets().length > 1 || (IOS_PARITY_UI && this.agentFilter !== undefined)) {
                  Row({ space: 6 }) {
                    if (this.agentFilter !== undefined && agentMarkMedia(this.agentFilter, this.isDark) !== null) {
                      Image(agentMarkMedia(this.agentFilter, this.isDark) as Resource)
                        .width(13)
                        .height(13)
                        .objectFit(ImageFit.Contain);
                    } else {
                      YuyuIcon({ icon: 'bot', iconSize: 13, tint: this.agentFilter !== undefined ? this.palette.control : this.palette.ink2 });
                    }
                    Text(this.activeAgentChipLabel())
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontWeight(this.agentFilter !== undefined ? FontWeight.Medium : FontWeight.Regular)
                      .fontColor(this.agentFilter !== undefined ? this.palette.control : this.palette.ink2)
                      .maxLines(1);
                    YuyuIcon({ icon: 'chevron-down', iconSize: 10, tint: this.palette.ink3 });
                  }
                  .constraintSize({ minHeight: 30 })
                  .padding({ left: 10, right: 9, top: 5, bottom: 5 })
                  .borderRadius(999)
                  .backgroundColor(this.agentFilter !== undefined ? this.palette.controlTint : this.palette.subtle)
                  .responseRegion(minTouchRegion(30))
                  .bindMenu(this.AgentFilterMenu);
                }

                if (this.hasActiveFilters()) {
                  Text(projectStrings(this.lang()).clearFilters)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.control)
                    .constraintSize({ minHeight: 30 })
                    .padding({ left: 6, right: 6, top: 5, bottom: 5 })
                    .responseRegion(minTouchRegion(30))
                    .onClick((): void => this.clearFilters());
                }
              }
              .padding({ left: 16, right: 16, top: 9, bottom: 9 });
            }
            .margin({ top: -8, bottom: -1 })
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }
        }

        // Archived sessions list
        List({ space: 6 }) {
          if (this.groups().length === 0) {
            ListItem() {
              Column({ space: 10 }) {
                YuyuIcon({ icon: 'archive', iconSize: 28, tint: this.palette.faint });
                Text(this.hasActiveFilters()
                  ? projectStrings(this.lang()).noMatchingArchived
                  : projectStrings(this.lang()).noArchivedSessions)
                  .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                if (this.hasActiveFilters()) {
                  Text(projectStrings(this.lang()).clearFiltersHint)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center)
                    .width('78%');
                  Button(projectStrings(this.lang()).clearFilters, { type: ButtonType.Normal })
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(999)
                    .constraintSize({ minHeight: 34 })
                    .padding({ left: 14, right: 14, top: 6, bottom: 6 })
                    .responseRegion(minTouchRegion(34))
                    .onClick((): void => this.clearFilters());
                }
              }
              .width('100%')
              .padding({ top: 56, bottom: 56 })
              .alignItems(HorizontalAlign.Center);
            }
          } else {
            ForEach(this.groups(), (group: ArchivedDateGroup) => {
              ListItem() {
                Row({ space: 8 }) {
                  Text(this.groupHeading(group))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  Text(String(group.sessions.length))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.faint);
                  Blank();
                  if (this.selecting) {
                    Text(this.groupAllSelected(group)
                      ? projectStrings(this.lang()).deselectGroup
                      : projectStrings(this.lang()).selectGroup)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.control)
                      .onClick((): void => this.toggleGroupSelected(group));
                  }
                }
                .width('100%')
                .padding({ left: 18, right: 18, top: 8, bottom: 2 })
                .alignItems(VerticalAlign.Center);
              }

              ForEach(group.sessions, (session: SessionSummary) => {
                ListItem() {
                  Row({ space: 10 }) {
                    if (this.selecting) {
                      Stack({ alignContent: Alignment.Center }) {
                        if (this.isSelected(session.id)) {
                          YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
                        }
                      }
                      .width(22)
                      .height(22)
                      .borderRadius(11)
                      .backgroundColor(this.isSelected(session.id) ? this.palette.control : Color.Transparent)
                      .border({
                        width: this.isSelected(session.id) ? 0 : 1.5,
                        color: this.palette.lineStrong,
                      });
                    } else {
                      AgentBubble({
                        agentId: session.agentId,
                        agentName: session.agentName,
                        isDark: this.isDark,
                        bubbleColor: this.palette.subtle,
                        ink: this.palette.ink,
                        bubbleSize: 32,
                      });
                    }

                    Column({ space: 3 }) {
                      this.HighlightedTitle(session.title || projectStrings(this.lang()).untitledSession);

                      Row({ space: 6 }) {
                        ProjectIconMark({
                          icon: session.scratch === true ? undefined : this.store.projectIconFor(session.hostId, session.projectPath),
                          markSize: 12,
                          fallbackKind: session.scratch === true || session.projectPath.length === 0 ? 'dashed' : 'line',
                          repo: this.store.projectIsRepo(session.hostId, session.projectPath),
                          defaultIconTint: this.palette.ink3,
                          palette: this.palette,
                        });
                        Text(session.projectName.length > 0 && session.scratch !== true
                          ? session.projectName : projectStrings(this.lang()).noProject)
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .flexShrink(1);

                        if (session.bot?.botName !== undefined && session.bot.botName.length > 0) {
                          Text(session.bot.botName)
                            .fontSize(scaledFont(11, this.store.textSizeIndex))
                            .fontColor(this.palette.ink2)
                            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                            .borderRadius(6)
                            .backgroundColor(this.palette.subtle);
                        }

                        Text(`· ${formatArchivedClock(session.archivedAt ?? session.updatedAt, this.lang())}`)
                          .fontSize(scaledFont(12, this.store.textSizeIndex))
                          .fontColor(this.palette.faint)
                          .maxLines(1);
                      }
                      .alignItems(VerticalAlign.Center);

                      if (this.parentTitleFor(session).length > 0) {
                        Text(projectStrings(this.lang()).subSessionOf.replace('{parent}', this.parentTitleFor(session)))
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.faint)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    // Quiet Restore & Delete buttons
                    if (!this.selecting) {
                      Row({ space: 8 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          YuyuIcon({ icon: 'undo', iconSize: 15, tint: this.palette.ink2 })
                            .accessibilityLevel('no-hide-descendants');
                        }
                        .width(32)
                        .height(32)
                        .borderRadius(10)
                        .backgroundColor(this.palette.subtle)
                        .responseRegion({ x: -12, y: -8, width: 48, height: 48 })
                        .enabled(this.canChange([session]))
                        .accessibilityGroup(true)
                        .accessibilityRole(AccessibilityRoleType.BUTTON)
                        .accessibilityText(projectStrings(this.lang()).restore)
                        .onClick((): void => { void this.restoreSessions([session]); });

                        Stack({ alignContent: Alignment.Center }) {
                          YuyuIcon({ icon: 'trash', iconSize: 15, tint: this.palette.dangerStrong })
                            .accessibilityLevel('no-hide-descendants');
                        }
                        .width(32)
                        .height(32)
                        .borderRadius(10)
                        .backgroundColor(this.palette.dangerTint)
                        .responseRegion({ x: -4, y: -8, width: 48, height: 48 })
                        .enabled(this.canChange([session]))
                        .accessibilityGroup(true)
                        .accessibilityRole(AccessibilityRoleType.BUTTON)
                        .accessibilityText(projectStrings(this.lang()).deleteAction)
                        .onClick((): void => {
                          if (this.canChange([session])) this.deleteTarget = { sessions: [session] };
                        });
                      }
                    }
                  }
                  .width('100%')
                  .padding({ left: 14, right: 12, top: 10, bottom: 10 })
                  .borderRadius(15)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .margin({ left: 16, right: 16 })
                  .id(`arch-row-${session.id}`)
                  .onClick((): void => {
                    if (this.selecting) {
                      this.toggleSelected(session.id);
                    } else {
                      this.onOpenSession(session.id);
                    }
                  })
                  .bindContextMenu(this.RowContextMenu(session), ResponseType.LongPress);
                }
                .swipeAction({
                  end: !this.selecting && this.canChange([session]) ? { builder: (): void => this.RowSwipeEnd(session) } : undefined,
                });
              }, (session: SessionSummary): string =>
                `${session.id}:${session.title}:${this.query}:${this.selecting ? 1 : 0}:${this.isSelected(session.id) ? 1 : 0}`);
            }, (group: ArchivedDateGroup): string => IOS_PARITY_UI
              ? JSON.stringify([group.key, group.sessions.map(row => [row.id, row.title, row.updatedAt, row.archivedAt])])
              : `${group.key}:${group.sessions.length}`);
          }

          ListItem() {
            Column().width('100%').height((this.selecting ? 96 : 32) + this.bottomInset);
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: 760 })
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Center)
      .backgroundColor(this.palette.desk);

      // Floating Liquid Glass bottom batch action bar in Select mode
      if (this.selecting) {
        Row() {
          Row({ space: 10 }) {
            if (IOS_PARITY_UI) {
              Text(projectStrings(this.lang()).nSelected.replace('{n}', String(this.selectedSessionObjects().length)))
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).flexShrink(1);
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'undo', iconSize: 15, tint: this.palette.ink });
                Text(projectStrings(this.lang()).restore)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
            }
            .layoutWeight(1)
            .height(40)
            .borderRadius(13)
            .backgroundColor(this.palette.subtle)
            .enabled(this.canChangeSelection())
            .opacity(this.canChangeSelection() ? 1 : 0.45)
            .onClick((): void => { void this.restoreSessions(this.selectedSessionObjects()); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'trash', iconSize: 15, tint: '#FFFFFF' });
                Text(projectStrings(this.lang()).deleteAction)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor('#FFFFFF');
              }
            }
            .layoutWeight(1)
            .height(40)
            .borderRadius(13)
            .backgroundColor(this.palette.dangerStrong)
            .enabled(this.canChangeSelection())
            .opacity(this.canChangeSelection() ? 1 : 0.45)
            .onClick((): void => {
              const list = this.selectedSessionObjects();
              if (this.canChange(list)) this.deleteTarget = { sessions: list };
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .borderRadius(22)
          .clip(true)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.glassBorder() })
          .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#1A000000', offsetY: 5 });
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: 16 + this.bottomInset });
      }

      if (this.deleteTarget !== null) {
        this.DeleteConfirmModal(this.deleteTarget);
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
