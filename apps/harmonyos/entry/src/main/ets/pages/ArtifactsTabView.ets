// Artifacts root tab aligned 1:1 with mobile hi-fi (`g9-pages`) and iOS ArtifactsView.swift:
// - Kind chips, Agent/Project filter menu, Sort & Layout menu (Recently opened / Recently updated / Name + Flat / By project)
// - Full card long-press menu (Open in browser, Copy link, Share…, Version history, Comments, Export, Select, Rename…, Open its session, Move to Recently deleted)
// - Multi-select mode with group selection, Liquid Glass bottom bar, published-link-aware batch delete confirmation & Undo toast
// - Bottom Recently deleted row launching RecentlyDeletedArtifactsPage.

import BuildProfile from 'BuildProfile';
import { ShareGallery } from '../yuyu/share/ShareGallery';
import { common } from '@kit.AbilityKit';
import { ARTIFACT_TITLE_MAX_CHARS } from '@yuyu/kit';
import type { ArtifactExportFormat, ArtifactSummary, HostSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  artifactDeleteBatchLeads,
  artifactRestoreBatchLeads,
  formatAppActionFailure,
  runArtifactBatch,
} from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { sessionStrings } from '../theme/SessionStrings';
import type { PublishedArtifactMark } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import {
  artifactCopy,
  artifactDeleteSelectedPublishedBody,
  artifactDeleteSelectedTitle,
  artifactMovedManyToTrashMessage,
  artifactMovedToTrashMessage,
  artifactSelectedCountLabel,
} from '../theme/ArtifactStrings';
import { scaledFont } from '../theme/Typography';
import {
  cachedPublishedArtifact,
  copyPublishedArtifactLink,
  exportArtifactToDevice,
  isArtifactPublished,
  openPublishedArtifactInBrowser,
} from '../components/ArtifactExportHelper';
import { ArtifactPreview } from '../components/ArtifactPreview';
import { EmbeddedArtifactViewer } from '../components/ArtifactLinkHosts';
import { RecentlyDeletedArtifactsPage } from './RecentlyDeletedArtifactsPage';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { YuyuIcon } from '../components/YuyuIcon';
import { ProjectIconMark } from '../components/ProjectIconMark';
import { TurnDots } from '../components/TurnDots';
import { agentMarkMedia } from '../components/AgentMark';
import { Scrim } from '../components/Scrim';
import { minTouchRegion } from '../theme/TouchRegion';

const KINDS: string[] = ['all', 'document', 'slides', 'sheet', 'page', 'canvas'];
const ZH_KINDS: string[] = ['全部', '文档', '幻灯片', '表格', '页面', '画布'];
const EN_KINDS: string[] = ['All', 'Docs', 'Slides', 'Sheets', 'Pages', 'Canvases'];
PersistentStorage.persistProp('artifacts.sort', 'recent');
PersistentStorage.persistProp('artifacts.grouped', false);
PersistentStorage.persistProp('artifacts.opened', '{}');

interface Group {
  key: string;
  items: ArtifactSummary[];
}

@Component
export struct ArtifactsTabView {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop dark: boolean = false;
  @Prop bottomSpace: number = 96;
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  onOpenArtifact?: (art: ArtifactSummary, initialSheet?: string) => void;
  onOpenSession: (sessionId: string) => void = () => {};
  private scroller: Scroller = new Scroller();
  @State private kind: string = 'all';
  @State private agents: string[] = [];
  @State private projects: string[] = [];
  @StorageLink('artifacts.sort') sortOrder: string = 'recent';
  @StorageLink('artifacts.grouped') savedGrouped: boolean = false;
  @Prop grouped: boolean | undefined = undefined;
  // An omitted scope follows Home. Library passes null when the user chose all computers.
  @Prop scopeHostId: string | null = '';
  @Prop scopeProject: string | undefined = undefined;
  @StorageLink('artifacts.opened') openTimes: string = '{}';
  @State private opened: Record<string, number> = {};
  @State private recentlyDeletedOpen: boolean = false;
  @State private titleQuery: string = '';
  @State private viewing: boolean = false;
  @State private selected: ArtifactSummary | undefined = undefined;
  @State private openingSheet: string = '';
  @State private renaming: boolean = false;
  @State private newTitle: string = '';
  // Multi-select batch deletion state (matching iOS ArtifactsView.swift)
  @State private selecting: boolean = false;
  @State private selectedKeys: string[] = [];
  @State private confirmingBatchDelete: boolean = false;
  @State private deletingBatch: boolean = false;
  @State private exportingKey: string = '';

  aboutToAppear(): void {
    try { this.opened = JSON.parse(this.openTimes) as Record<string, number>; } catch { this.opened = {}; }
    this.ensureSharingStatus();
  }

  private ensureSharingStatus(): void {
    for (let i = 0; i < this.store.hosts.length; i++) {
      const h = this.store.hosts[i];
      if (this.scopeHostId && h.id !== this.scopeHostId) continue;
      if (h.connection !== 'offline' && this.store.isHostCloudEnabled(h.id) && this.store.hostSharingByHost[h.id] === undefined) {
        void this.store.fetchSharingStatus(h.id).catch((): void => {});
      }
    }
  }

  private copy() {
    return artifactCopy(this.strings.language);
  }

  private word(zh: string, en: string): string { return this.strings.language === 'zh-CN' ? zh : en; }
  private label(kind: string): string { return (this.strings.language === 'zh-CN' ? ZH_KINDS : EN_KINDS)[KINDS.indexOf(kind)]; }
  private artifactKey(a: ArtifactSummary): string { return a.hostId + '/' + a.id; }
  private project(a: ArtifactSummary): string { return a.hostId + '\n' + (a.scratch === true ? '' : a.project); }
  private projectName(a: ArtifactSummary): string {
    if (a.scratch === true || a.project.length === 0) return this.strings.homeNoProject;
    return a.project.split(/[/\\]/).pop() || this.strings.homeNoProject;
  }
  private agent(a: ArtifactSummary): string { return this.store.findSession(a.hostId + '/' + a.sessionId)?.agentId ?? ''; }
  private online(a: ArtifactSummary): boolean {
    return this.store.hosts.some((h: HostSummary): boolean => h.id === a.hostId && h.connection !== 'offline');
  }
  private isGrouped(): boolean { return this.grouped ?? this.savedGrouped; }

  private setGrouped(value: boolean): void {
    if (this.grouped !== undefined || this.scopeHostId !== '') this.grouped = value;
    else this.savedGrouped = value;
  }

  private inScope(hostId: string): boolean {
    const scope = this.scopeHostId === '' ? this.store.selectedHostId : this.scopeHostId;
    return scope === null || scope === hostId;
  }

  private includesArtifact(a: ArtifactSummary): boolean {
    return this.inScope(a.hostId) && (this.scopeProject === undefined || (!a.scratch && a.project === this.scopeProject));
  }

  private scope(): ArtifactSummary[] {
    return this.store.artifacts.filter((a: ArtifactSummary): boolean => this.includesArtifact(a));
  }
  private recent(a: ArtifactSummary): number { return Math.max(a.updatedAt, this.opened[this.artifactKey(a)] ?? 0); }

  private visibleItems(): ArtifactSummary[] {
    const q = this.titleQuery.trim().toLowerCase();
    const items = this.scope().filter((a: ArtifactSummary): boolean => (this.kind === 'all' || this.kind === a.kind) &&
      (q.length === 0 || a.title.toLowerCase().includes(q)) &&
      (!this.agents.length || this.agents.includes(this.agent(a))) &&
      (!this.projects.length || this.projects.includes(this.project(a))));
    items.sort((a: ArtifactSummary, b: ArtifactSummary): number =>
      this.sortOrder === 'name' ? a.title.localeCompare(b.title) :
        this.sortOrder === 'updated' ? b.updatedAt - a.updatedAt : this.recent(b) - this.recent(a));
    return items;
  }

  private groupedItems(): Group[] {
    const items = this.visibleItems();
    const groups: Group[] = [];
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      const key = this.isGrouped() ? this.project(a) : '';
      const last = groups.find((g: Group): boolean => g.key === key);
      if (last !== undefined) last.items.push(a);
      else groups.push({ key, items: [a] });
    }
    return groups;
  }

  private selectableItems(): ArtifactSummary[] {
    return this.visibleItems().filter((a: ArtifactSummary): boolean => this.online(a));
  }

  private activeSelectedItems(): ArtifactSummary[] {
    if (this.selectedKeys.length === 0) return [];
    const set = new Set<string>(this.selectedKeys);
    return this.selectableItems().filter((a: ArtifactSummary): boolean => set.has(this.artifactKey(a)));
  }

  private isCardSelected(a: ArtifactSummary): boolean {
    return this.selecting && this.online(a) && this.selectedKeys.includes(this.artifactKey(a));
  }

  private enterSelection(preselectKey?: string): void {
    this.selectedKeys = preselectKey !== undefined ? [preselectKey] : [];
    this.selecting = true;
  }

  private exitSelection(): void {
    this.selecting = false;
    this.selectedKeys = [];
    this.confirmingBatchDelete = false;
  }

  private toggleSelection(key: string): void {
    if (this.selectedKeys.includes(key)) {
      this.selectedKeys = this.selectedKeys.filter((k: string): boolean => k !== key);
    } else {
      this.selectedKeys = this.selectedKeys.concat([key]);
    }
  }

  private toggleSelectAll(): void {
    const selectable = this.selectableItems();
    const allKeys = selectable.map((a: ArtifactSummary): string => this.artifactKey(a));
    const allChosen = allKeys.length > 0 && allKeys.every((k: string): boolean => this.selectedKeys.includes(k));
    this.selectedKeys = allChosen ? [] : allKeys;
  }

  private isGroupAllSelected(group: Group): boolean {
    const keys = group.items.filter((a: ArtifactSummary): boolean => this.online(a))
      .map((a: ArtifactSummary): string => this.artifactKey(a));
    return keys.length > 0 && keys.every((k: string): boolean => this.selectedKeys.includes(k));
  }

  private toggleGroupSelection(group: Group): void {
    const keys = group.items.filter((a: ArtifactSummary): boolean => this.online(a))
      .map((a: ArtifactSummary): string => this.artifactKey(a));
    if (keys.length === 0) return;
    if (this.isGroupAllSelected(group)) {
      const drop = new Set<string>(keys);
      this.selectedKeys = this.selectedKeys.filter((k: string): boolean => !drop.has(k));
    } else {
      const merged = new Set<string>(this.selectedKeys);
      for (let i = 0; i < keys.length; i++) merged.add(keys[i]);
      this.selectedKeys = Array.from(merged);
    }
  }

  private publishedCountInSelection(): number {
    const picked = this.activeSelectedItems();
    let count = 0;
    for (let i = 0; i < picked.length; i++) {
      if (isArtifactPublished(this.store, picked[i])) count++;
    }
    return count;
  }

  private async deleteSelectedBatch(): Promise<void> {
    const targets = this.activeSelectedItems();
    if (targets.length === 0 || this.deletingBatch) return;
    this.deletingBatch = true;
    this.confirmingBatchDelete = false;
    const lang = this.strings.language;
    const undoLabel = this.copy().undo;
    const store = this.store;
    try {
      const outcome = await runArtifactBatch<ArtifactSummary>(
        targets,
        async (item: ArtifactSummary): Promise<void> => {
          await store.changeArtifact(item, 'delete');
        },
        artifactDeleteBatchLeads(lang),
        lang,
      );
      if (outcome.succeeded.length > 0) {
        this.exitSelection();
      }
      if (outcome.failed.length > 0) {
        const toRestore = outcome.succeeded.slice();
        store.showToast(
          outcome.failureMessage,
          toRestore.length > 0 ? undoLabel : '',
          toRestore.length > 0 ? (): void => { void this.restoreBatch(toRestore); } : undefined,
          'alert',
          4.5,
        );
      } else if (outcome.succeeded.length > 0) {
        const msg = outcome.succeeded.length === 1
          ? artifactMovedToTrashMessage(outcome.succeeded[0].title, lang)
          : artifactMovedManyToTrashMessage(outcome.succeeded.length, lang);
        const toRestore = outcome.succeeded.slice();
        store.showToast(msg, undoLabel, (): void => {
          void this.restoreBatch(toRestore);
        });
      }
    } finally {
      this.deletingBatch = false;
    }
  }

  private async restoreBatch(items: ArtifactSummary[]): Promise<void> {
    const lang = this.strings.language;
    const retryLabel = sessionStrings(lang).retryAction;
    const store = this.store;
    const runRestore = async (pending: ArtifactSummary[]): Promise<void> => {
      const outcome = await runArtifactBatch<ArtifactSummary>(
        pending,
        async (item: ArtifactSummary): Promise<void> => {
          await store.changeArtifact(item, 'undelete');
        },
        artifactRestoreBatchLeads(lang),
        lang,
      );
      if (outcome.failed.length > 0) {
        const remaining = outcome.failed.slice();
        store.showToast(
          outcome.failureMessage,
          retryLabel,
          (): void => { void runRestore(remaining); },
          'alert',
          5,
        );
      }
    };
    await runRestore(items);
  }

  private sharedIcon(a: ArtifactSummary): string {
    if (!this.store.isHostCloudEnabled(a.hostId) || !this.online(a)) return '';
    const pub = cachedPublishedArtifact(this.store, a.hostId, a.id);
    if (pub !== undefined) {
      if (pub.access === 'code') return 'key';
      if (pub.access === 'private') return 'lock';
      if (pub.access === 'public') return 'globe';
      return '';
    }
    const mark = this.store.publishedArtifacts.get(a.hostId)?.find((m: PublishedArtifactMark): boolean => m.id === a.id);
    return mark !== undefined ? (mark.access === 'code' ? 'key' : 'globe') : '';
  }

  private time(a: ArtifactSummary): string {
    const date = new Date(this.sortOrder === 'updated' ? a.updatedAt : this.recent(a));
    const now = new Date();
    if (now.getTime() - date.getTime() < 60000) return this.word('刚刚', 'now');
    if (now.toDateString() === date.toDateString()) return date.getHours().toString().padStart(2, '0') + ':' + date.getMinutes().toString().padStart(2, '0');
    now.setDate(now.getDate() - 1);
    if (now.toDateString() === date.toDateString()) return this.word('昨天', 'yesterday');
    return Date.now() - date.getTime() < 6 * 86400000 ? date.toLocaleDateString(this.strings.language, { weekday: 'short' }) :
      date.toLocaleDateString(this.strings.language, { month: 'short', day: 'numeric' });
  }

  private filterMenuItems(): ChoiceMenuItem[] {
    const c = this.copy();
    const items: ChoiceMenuItem[] = [{
      key: 'clear',
      label: c.clearFilters,
      action: (): void => {
        this.agents = [];
        this.projects = [];
        this.kind = 'all';
      },
    }];
    const scope = this.scope();
    const agentIds = Array.from(new Set(scope.map((a: ArtifactSummary): string => this.agent(a)))).filter((id: string): boolean => id.length > 0);
    for (let i = 0; i < agentIds.length; i++) {
      const id = agentIds[i];
      items.push({
        key: `ag-${id}`,
        label: id,
        selected: this.agents.includes(id),
        action: (): void => {
          this.agents = this.agents.includes(id)
            ? this.agents.filter((v: string): boolean => v !== id)
            : this.agents.concat([id]);
        },
      });
    }
    const seen = new Set<string>();
    for (let i = 0; i < scope.length; i++) {
      const a = scope[i];
      const key = this.project(a);
      if (seen.has(key)) continue;
      seen.add(key);
      const label = this.store.hosts.length > 1
        ? `${this.projectName(a)} · ${a.hostName}`
        : this.projectName(a);
      items.push({
        key: `pr-${key}`,
        label,
        selected: this.projects.includes(key),
        action: (): void => {
          this.projects = this.projects.includes(key)
            ? this.projects.filter((v: string): boolean => v !== key)
            : this.projects.concat([key]);
        },
      });
    }
    return items;
  }

  @Builder
  private FilterMenu() {
    ChoiceMenu({ items: this.filterMenuItems(), lang: this.strings.language });
  }

  private sortMenuItems(): ChoiceMenuItem[] {
    const c = this.copy();
    const orders: string[] = ['recent', 'updated', 'name'];
    const labels: string[] = [c.sortRecentlyOpened, c.sortRecentlyUpdated, c.sortName];
    const items: ChoiceMenuItem[] = [];
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i];
      items.push({
        key: `ord-${order}`,
        label: labels[i],
        selected: order === this.sortOrder,
        action: (): void => { this.sortOrder = order; },
      });
    }
    items.push({
      key: 'layout-flat',
      label: c.layoutFlat,
      selected: !this.isGrouped(),
      action: (): void => { this.setGrouped(false); },
    });
    items.push({
      key: 'layout-project',
      label: c.layoutByProject,
      selected: this.isGrouped(),
      action: (): void => { this.setGrouped(true); },
    });
    return items;
  }

  @Builder
  private SortMenu() {
    ChoiceMenu({ items: this.sortMenuItems(), lang: this.strings.language });
  }

  private open(a: ArtifactSummary, sheet: string = ''): void {
    const times: Record<string, number> = {};
    const existingKeys = Object.keys(this.opened);
    for (let i = 0; i < existingKeys.length; i++) {
      times[existingKeys[i]] = this.opened[existingKeys[i]];
    }
    times[this.artifactKey(a)] = Date.now();
    this.opened = times;
    this.openTimes = JSON.stringify(times);
    if (this.onOpenArtifact !== undefined) {
      this.onOpenArtifact(a, sheet.length > 0 ? sheet : undefined);
      return;
    }
    this.selected = a;
    this.openingSheet = sheet;
    this.viewing = true;
  }

  private async change(a: ArtifactSummary, method: 'rename' | 'delete' | 'undelete', title?: string): Promise<void> {
    const lang = this.strings.language;
    const store = this.store;
    try {
      await store.changeArtifact(a, method, title);
      if (method === 'delete') {
        store.showToast(
          artifactMovedToTrashMessage(a.title, lang),
          this.copy().undo,
          (): void => { void this.change(a, 'undelete'); },
        );
      }
    } catch (error) {
      const kind = method === 'delete'
        ? 'artifact_delete'
        : (method === 'rename' ? 'artifact_rename' : 'artifact_restore');
      const msg = formatAppActionFailure(kind, error as BotActionError, lang);
      if (method === 'undelete') {
        store.showToast(
          msg,
          sessionStrings(lang).retryAction,
          (): void => { void this.change(a, 'undelete'); },
          'alert',
          5,
        );
      } else {
        store.showToast(msg, '', undefined, 'alert', 4.5);
      }
    }
  }

  private async handleExport(a: ArtifactSummary, format: ArtifactExportFormat | 'pdf'): Promise<void> {
    const key = this.artifactKey(a);
    if (this.exportingKey.length > 0) return;
    this.exportingKey = key;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      await exportArtifactToDevice(this.store, ctx, a, a.version, format, this.strings.language);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : this.copy().exportFailed);
    } finally {
      this.exportingKey = '';
    }
  }

  private async submitRename(): Promise<void> {
    const trimmed = this.newTitle.trim();
    if (trimmed.length === 0 || trimmed.length > ARTIFACT_TITLE_MAX_CHARS) {
      this.store.showToast(this.copy().titleRangeError);
      return;
    }
    const target = this.selected;
    this.renaming = false;
    if (target !== undefined) {
      await this.change(target, 'rename', trimmed);
    }
  }

  @Builder
  private Actions(a: ArtifactSummary) {
    Menu() {
      if (isArtifactPublished(this.store, a)) {
        MenuItem({ content: this.copy().openInBrowser }).onClick((): void => {
          void openPublishedArtifactInBrowser(this.store, a);
        });
        MenuItem({ content: this.copy().copyLink }).onClick((): void => {
          void copyPublishedArtifactLink(this.store, a, this.strings.language);
        });
      }
      if (this.store.isHostCloudEnabled(a.hostId) || this.online(a)) {
        MenuItem({ content: this.copy().shareEllipsis }).onClick((): void => {
          this.open(a, 'share');
        });
      }
      MenuItem({ content: this.copy().versionHistory }).onClick((): void => {
        this.open(a, 'versions');
      });
      MenuItem({ content: this.copy().comments }).onClick((): void => {
        this.open(a, 'comments');
      });
      if (a.kind === 'document') {
        MenuItem({ content: this.copy().exportWord }).onClick((): void => {
          void this.handleExport(a, 'docx');
        });
        MenuItem({ content: this.copy().exportMarkdown }).onClick((): void => {
          void this.handleExport(a, 'md');
        });
      } else if (a.kind === 'slides') {
        MenuItem({ content: this.copy().exportPowerPoint }).onClick((): void => {
          void this.handleExport(a, 'pptx');
        });
      } else if (a.kind === 'sheet') {
        MenuItem({ content: this.copy().exportExcel }).onClick((): void => {
          void this.handleExport(a, 'xlsx');
        });
        MenuItem({ content: this.copy().exportCsv }).onClick((): void => {
          void this.handleExport(a, 'csv');
        });
        MenuItem({ content: this.copy().exportPdf }).onClick((): void => {
          void this.handleExport(a, 'pdf');
        });
      } else {
        MenuItem({ content: this.copy().exportPdf }).onClick((): void => {
          void this.handleExport(a, 'pdf');
        });
      }
      MenuItem({ content: this.copy().select }).onClick((): void => {
        this.enterSelection(this.artifactKey(a));
      });
      MenuItem({ content: this.copy().rename }).onClick((): void => {
        this.selected = a;
        this.newTitle = a.title;
        this.renaming = true;
      });
      if (a.sessionId.length > 0 && this.store.findSession(a.hostId + '/' + a.sessionId) !== undefined) {
        MenuItem({ content: this.copy().openItsSession }).onClick((): void => {
          this.onOpenSession(a.hostId + '/' + a.sessionId);
        });
      }
      MenuItem({ content: this.copy().moveToTrash })
        .contentFontColor(this.palette.danger)
        .onClick((): void => { void this.change(a, 'delete'); });
    }
  }

  @Builder
  private Card(a: ArtifactSummary) {
    if (!this.selecting && !this.deletingBatch && this.online(a)) {
      Stack() {
        this.CardContent(a);
      }
      .width('100%')
      .bindContextMenu(this.Actions(a), ResponseType.LongPress);
    } else {
      this.CardContent(a);
    }
  }

  @Builder
  private CardContent(a: ArtifactSummary) {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column() {
        Text(a.title).fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ right: this.selecting && this.online(a) ? 26 : 0 });
        Row({ space: 4 }) {
          if (agentMarkMedia(this.agent(a), this.dark)) {
            Image(agentMarkMedia(this.agent(a), this.dark) as Resource).width(13).height(13).objectFit(ImageFit.Contain);
          }
          Text(this.label(a.kind) + ' · v' + a.version + ' · ' + this.time(a) +
            ((this.scopeHostId === null || (this.scopeHostId === '' && this.store.selectedHostId === null)) &&
              this.store.hosts.length > 1 ? ' · ' + a.hostName : ''))
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          if (this.sharedIcon(a).length > 0) {
            YuyuIcon({ icon: this.sharedIcon(a), iconSize: 13, tint: this.palette.ink3 });
          }
        }.width('100%').margin({ top: 2, bottom: 9 });
        Stack({ alignContent: Alignment.TopStart }) {
          ArtifactPreview({
            store: this.store,
            art: a,
            palette: this.palette,
            dark: this.dark,
            offline: !this.online(a),
            zh: this.strings.language === 'zh-CN',
          }).hitTestBehavior(HitTestMode.None);
          if (a.writing) {
            Row({ space: 5 }) {
              TurnDots({ phase: 'write', color: this.palette.fox, dotGridSize: 9, reduceMotion: this.store.reduceMotion });
              Text(this.copy().writing)
                .fontSize(scaledFont(11, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.fox)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1);
            }
            .constraintSize({ minHeight: 20, maxWidth: '92%' }).padding({ left: 6, right: 8, top: 2, bottom: 2 }).borderRadius(10)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .margin(6);
          }
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start).padding(11)
      .backgroundColor(this.palette.card).borderRadius(16)
      .border({
        width: this.isCardSelected(a) ? 2 : 0.6,
        color: this.isCardSelected(a) ? this.palette.control : this.palette.line,
      });

      if (this.selecting && this.online(a)) {
        Stack({ alignContent: Alignment.Center }) {
          if (this.isCardSelected(a)) {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.onFill });
          }
        }
        .width(22).height(22).borderRadius(11)
        .backgroundColor(this.isCardSelected(a) ? this.palette.control : this.palette.card)
        .border({ width: this.isCardSelected(a) ? 0 : 1.5, color: this.palette.line })
        .margin(9);
      }
    }
    .width('100%')
    .opacity(this.online(a) ? 1 : 0.55)
    .enabled(this.online(a) && !this.deletingBatch)
    .accessibilityGroup(true)
    .accessibilityText(a.title + ', ' + this.label(a.kind) + ', v' + a.version)
    .onClick((): void => {
      if (this.selecting) {
        this.toggleSelection(this.artifactKey(a));
      } else {
        this.open(a);
      }
    });
  }

  @Builder
  private KindFade() {
    Column()
      .width(22)
      .height('100%')
      .linearGradient({
        angle: 90,
        colors: [[this.palette.app ? '#00' + this.palette.app.slice(-6) : Color.Transparent, 0], [this.palette.app, 1]],
      })
      .hitTestBehavior(HitTestMode.None);
  }

  @Builder
  private Tools() {
    Row({ space: 7 }) {
      Scroll() {
        Row({ space: 6 }) {
          ForEach(KINDS, (kind: string) => {
            Text(this.label(kind)).fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.kind === kind ? this.palette.onFill : this.palette.ink2)
              .constraintSize({ minWidth: 48, minHeight: 32 }).textAlign(TextAlign.Center)
              .padding({ left: 10, right: 10, top: 6, bottom: 6 }).borderRadius(20)
              .backgroundColor(this.kind === kind ? this.palette.inkFill : this.palette.subtle)
              .responseRegion(minTouchRegion(32))
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => { this.kind = kind; });
          }, (k: string): string => k)
        }.padding({ right: 20, top: 8, bottom: 8 });
      }
      .layoutWeight(1)
      .scrollable(ScrollDirection.Horizontal)
      .align(Alignment.Start)
      .scrollBar(BarState.Off)
      .overlay(this.KindFade(), { align: Alignment.End });

      Row({ space: 8 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: 'filter',
            iconSize: 16,
            tint: (this.agents.length > 0 || this.projects.length > 0) ? this.palette.onFill : this.palette.ink2,
          }).accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16)
        .backgroundColor((this.agents.length > 0 || this.projects.length > 0) ? this.palette.inkFill : this.palette.subtle)
        .responseRegion({ x: -12, y: -8, width: 48, height: 48 })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.word('筛选', 'Filter'))
        .bindMenu(this.FilterMenu);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: 'up-down',
            iconSize: 16,
            tint: (this.isGrouped() || this.sortOrder !== 'recent') ? this.palette.onFill : this.palette.ink2,
          }).accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16)
        .backgroundColor((this.isGrouped() || this.sortOrder !== 'recent') ? this.palette.inkFill : this.palette.subtle)
        .responseRegion({ x: -4, y: -8, width: 48, height: 48 })
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.word('排序和布局', 'Sort and layout'))
        .bindMenu(this.SortMenu);
      }
    }.width('100%').padding({ left: 4 }).margin({ top: -8, bottom: 6 }).alignItems(VerticalAlign.Center);
  }

  @Builder
  private Detail() {
    if (this.selected !== undefined) {
      EmbeddedArtifactViewer({
        store: this.store,
        art: this.selected,
        inTrash: false,
        palette: this.palette,
        language: this.strings.language,
        isDark: this.dark,
        initialSheet: this.openingSheet,
        onClose: (): void => {
          this.viewing = false;
          this.openingSheet = '';
        },
        onOpenSession: (sid: string): void => {
          this.viewing = false;
          this.openingSheet = '';
          this.onOpenSession(sid);
        },
      });
    }
  }

  @Builder
  private RecentlyDeletedSheet() {
    RecentlyDeletedArtifactsPage({
      scopeHostId: this.scopeHostId,
      scopeProject: this.scopeProject,
      store: this.store,
      palette: this.palette,
      language: this.strings.language,
      isDark: this.dark,
      onBack: (): void => { this.recentlyDeletedOpen = false; },
    });
  }

  @Builder
  private RenameModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.renaming = false; } });

      Column({ space: 14 }) {
        Text(this.copy().renameArtifact)
          .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink);
        TextInput({ text: this.newTitle, placeholder: this.copy().renamePlaceholder })
          .fontSize(15).fontColor(this.palette.ink).placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle).borderRadius(10)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .onChange((value: string): void => { this.newTitle = value; });
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 38 }).padding({ top: 7, bottom: 7 }).responseRegion(minTouchRegion(38)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle)
          .onClick((): void => { this.renaming = false; });

          Button({ type: ButtonType.Normal }) {
            Text(this.copy().save).fontSize(14).fontWeight(600).fontColor(this.newTitle.trim().length > 0 ? this.palette.onFill : '#FFFFFF');
          }
          .constraintSize({ minHeight: 38 }).padding({ top: 7, bottom: 7 }).responseRegion(minTouchRegion(38)).layoutWeight(1).borderRadius(10)
          .backgroundColor(this.newTitle.trim().length > 0 ? this.palette.control : this.palette.disabled)
          .enabled(this.newTitle.trim().length > 0)
          .onClick((): void => { void this.submitRename(); });
        }.width('100%');
      }
      .width('86%').padding(18).borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%').height('100%');
  }

  @Builder
  private BatchDeleteConfirmModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.confirmingBatchDelete = false; } });

      Column({ space: 12 }) {
        Text(artifactDeleteSelectedTitle(this.activeSelectedItems().length, this.strings.language))
          .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink);
        Text(this.publishedCountInSelection() > 0
          ? artifactDeleteSelectedPublishedBody(this.publishedCountInSelection(), this.strings.language)
          : this.copy().deleteSelectedBody)
          .fontSize(13.5).lineHeight(19).fontColor(this.palette.ink2);
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 38 }).padding({ top: 7, bottom: 7 }).responseRegion(minTouchRegion(38)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle)
          .onClick((): void => { this.confirmingBatchDelete = false; });

          Button({ type: ButtonType.Normal }) {
            Text(this.copy().deleteAction).fontSize(14).fontWeight(600).fontColor('#FFFFFF');
          }
          .constraintSize({ minHeight: 38 }).padding({ top: 7, bottom: 7 }).responseRegion(minTouchRegion(38)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.danger)
          .enabled(!this.deletingBatch)
          .onClick((): void => { void this.deleteSelectedBatch(); });
        }.width('100%').margin({ top: 4 });
      }
      .width('86%').padding(18).borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%').height('100%');
  }

  @Builder
  private SelectionBottomBar() {
    Row({ space: 10 }) {
      Text(artifactSelectedCountLabel(this.activeSelectedItems().length, this.strings.language))
        .fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
        .maxLines(1);
      Column().layoutWeight(1);
      Text(this.selectableItems().length > 0 && this.activeSelectedItems().length === this.selectableItems().length
        ? this.copy().deselectAll
        : this.copy().selectAll)
        .fontSize(13.5).fontWeight(FontWeight.Medium).fontColor(this.palette.control)
        .padding({ left: 8, right: 8, top: 6, bottom: 6 })
        .onClick((): void => this.toggleSelectAll());

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.deletingBatch) {
            TurnDots({ phase: 'chase', color: '#FFFFFF', dotGridSize: 12, reduceMotion: this.store.reduceMotion });
          }
          Text(this.copy().deleteAction).fontSize(13.5).fontWeight(600).fontColor('#FFFFFF');
        }
      }
      .constraintSize({ minHeight: 34 }).padding({ left: 14, right: 14, top: 6, bottom: 6 }).borderRadius(17)
      .responseRegion(minTouchRegion(34))
      .backgroundColor(this.activeSelectedItems().length > 0 ? this.palette.danger : this.palette.disabled)
      .enabled(this.activeSelectedItems().length > 0 && !this.deletingBatch)
      .onClick((): void => { this.confirmingBatchDelete = true; });
    }
    .width('92%')
    .padding({ left: 16, right: 8, top: 7, bottom: 7 })
    .borderRadius(999)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.dark ? '#28FFFFFF' : this.palette.line })
    .clip(true)
    .alignItems(VerticalAlign.Center)
    .margin({ bottom: Math.max(16, this.bottomSpace) });
  }

  private deletedCount(): number {
    return this.store.deletedArtifacts.filter((a: ArtifactSummary): boolean => this.includesArtifact(a)).length;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scroll(this.scroller) {
        Column() {
          Row({ space: 10 }) {
            Text(this.heading())
              .fontSize(scaledFont(26, this.store.textSizeIndex)).fontWeight(FontWeight.Bold).fontColor(this.palette.ink)
              .layoutWeight(1);
            if (this.selecting) {
              Text(this.copy().done)
                .fontSize(14).fontWeight(600).fontColor(this.palette.control)
                .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                .borderRadius(16)
                .backgroundColor(this.palette.controlTint)
                .onClick((): void => this.exitSelection());
            }
          }
          .width('100%').padding({ left: 4, right: 4 }).margin({ top: 12, bottom: 16 })
          .alignItems(VerticalAlign.Center);

          this.Tools();

          TextInput({ text: this.titleQuery, placeholder: this.copy().searchByTitle })
            .placeholderColor(this.palette.faint)
            .fontSize(13.5).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .borderRadius(12).padding({ left: 12, right: 12, top: 8, bottom: 8 })
            .margin({ bottom: 12 })
            .onChange((val: string): void => { this.titleQuery = val; });

          ForEach(this.groupedItems(), (group: Group) => {
            if (this.isGrouped()) {
              Row({ space: 6 }) {
                ProjectIconMark({
                  icon: this.store.projectIconFor(group.items[0].hostId, group.items[0].project),
                  markSize: 15,
                  fallbackKind: (group.items[0].scratch === true || group.items[0].project.length === 0) ? 'dashed' : 'folder',
                  repo: this.store.projectIsRepo(group.items[0].hostId, group.items[0].project),
                  defaultIconTint: this.palette.ink2,
                  palette: this.palette,
                });
                Text(this.projectName(group.items[0]))
                  .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette.ink2)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(`${group.items.length}`)
                  .fontSize(13.5).fontColor(this.palette.faint);
                Column().layoutWeight(1);
                if (this.selecting) {
                  Text(this.isGroupAllSelected(group) ? this.copy().deselectGroup : this.copy().selectGroup)
                    .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.control)
                    .onClick((): void => this.toggleGroupSelection(group));
                } else {
                  Text(group.items[0].hostName)
                    .fontSize(12.5).fontColor(this.palette.ink3).maxLines(1);
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center)
              .margin({ top: 10, bottom: 8 });
            }
            GridRow({ columns: 2, gutter: { x: 10, y: 10 } }) {
              ForEach(group.items, (a: ArtifactSummary) => {
                GridCol() { this.Card(a); }
              }, (a: ArtifactSummary): string => `${this.artifactKey(a)}:${a.version}:${a.title}:${a.writing ? 1 : 0}:${this.online(a) ? 1 : 0}:${this.dark ? 1 : 0}:${this.selecting ? 1 : 0}:${this.isCardSelected(a) ? 1 : 0}:${this.sharedIcon(a)}`);
            }.width('100%');
          }, (group: Group): string => `${group.key}|${group.items.map((a: ArtifactSummary): string => `${this.artifactKey(a)}:${a.title}:${a.version}:${a.writing ? 1 : 0}:${this.online(a) ? 1 : 0}:${this.dark ? 1 : 0}:${this.agent(a)}:${this.time(a)}:${this.sharedIcon(a)}:${this.selecting ? 1 : 0}:${this.isCardSelected(a) ? 1 : 0}`).join(',')}`);

          if (!this.groupedItems().length) {
            if (this.store.artifactLoading.some((id: string): boolean => this.inScope(id)) && !this.scope().length) {
              Column() {
                TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.store.reduceMotion });
              }.alignSelf(ItemAlign.Center).margin(36);
            } else {
              Text(this.store.hosts.length === 0 ? this.strings.noOnlineHost : this.scope().length > 0 ?
                this.copy().noMatchingArtifacts : this.copy().noArtifactsYet)
                .fontColor(this.palette.ink3).alignSelf(ItemAlign.Center).margin(36);
            }
          }

          ForEach(
            this.store.hosts.filter((h: HostSummary): boolean => this.inScope(h.id) && this.store.artifactFailures.includes(h.id)),
            (h: HostSummary) => {
              Text(h.name + ' · ' + this.copy().couldNotLoadRetry).fontColor(this.palette.control)
                .padding(10).onClick((): void => { void this.store.refreshArtifacts(h.id); });
            },
            (h: HostSummary): string => h.id,
          );

          if (!this.selecting && this.store.hosts.some((h: HostSummary): boolean => this.inScope(h.id) && h.connection !== 'offline')) {
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'trash', iconSize: 16, tint: this.palette.ink2 });
              }
              .width(32).height(32).borderRadius(9).backgroundColor(this.palette.subtle);
              Text(this.copy().recentlyDeleted)
                .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
                .layoutWeight(1);
              Text(`${this.deletedCount()}`)
                .fontSize(13.5).fontColor(this.palette.ink3);
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 6, right: 6, top: 10, bottom: 10 })
            .margin({ top: 16 })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => {
              this.recentlyDeletedOpen = true;
            });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .padding({ left: 16, right: 16, bottom: this.selecting ? this.bottomSpace + 68 : this.bottomSpace });
      }
      .width('100%').height('100%').align(Alignment.Top).backgroundColor(this.palette.app)
      .onDidScroll((_x: number, y: number): void => this.onDockScroll(y, this.scroller.currentOffset().yOffset <= 1));

      if (this.selecting) {
        this.SelectionBottomBar();
      }

      if (this.renaming) {
        this.RenameModal();
      }

      if (this.confirmingBatchDelete) {
        this.BatchDeleteConfirmModal();
      }
      if (BuildProfile.DEBUG) {
        ShareGallery({ palette: this.palette, dark: this.dark, zh: this.strings.language === 'zh-CN',
          step: this.store.textSizeIndex, still: this.store.reduceMotion });
      }
      Column().width(0).height(0).bindSheet($$this.viewing, this.Detail, { height: SheetSize.LARGE, showClose: false });
      Column().width(0).height(0).bindSheet($$this.recentlyDeletedOpen, this.RecentlyDeletedSheet, { height: SheetSize.LARGE, showClose: false });
    }
    .width('100%').height('100%');
  }

  private heading(): string {
    const total = this.scope().filter((a: ArtifactSummary): boolean => this.kind === 'all' || this.kind === a.kind).length;
    if (!total && this.store.artifactLoading.some((id: string): boolean => this.inScope(id))) return this.strings.tabArtifacts;
    return total + this.word(' 个产物', total === 1 ? ' artifact' : ' artifacts');
  }
}
