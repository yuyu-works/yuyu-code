// Routines root tab (Tab 2 in the 4-tab phone shell: Sessions, Artifacts, Routines, Usage).
// Ported 1:1 from Kettu for iOS RoutinesView.swift:
// - Scoped to selected computer (or all computers)
// - On / Off sections sorted by attention & next run
// - Empty state with interactive example templates
// - Pull-to-refresh + host problem banner + Run Now / Toggle / Delete actions

import {
  offRoutines,
  onRoutines,
} from '@yuyu/kit';
import type {
  HostSummary,
  Project,
  Routine,
  RoutineExample,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  routineCopy,
  routineDeleteSessionsNote,
  routineDeleteTitle,
} from '../theme/RoutineStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { RoutineRow, RoutinesEmptyState } from '../components/RoutineRows';
import { routinesWords } from '../yuyu/parity/YuyuRoutinesText';
import { Scrim } from '../components/Scrim';

@Component
export struct RoutinesTabView {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop topSpace: number = 64;
  @Prop bottomSpace: number = 96;
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  onOpenRoutine: (routine: Routine) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onNewRoutine: (template?: RoutineExample) => void = () => {};

  @State refreshing: boolean = false;
  @State pendingDelete: Routine | null = null;
  @State deleting: boolean = false;
  private scroller: Scroller = new Scroller();

  private scopedRoutines(): Routine[] {
    const scope = this.store.selectedHostId;
    return this.store.routines.filter((r: Routine): boolean =>
      (!scope || r.hostId === scope) && !this.store.routinesUnsupportedByHost[r.hostId]);
  }

  private unsupportedText(): string {
    const scope = this.store.selectedHostId;
    const names = this.store.hosts.filter((h: HostSummary): boolean =>
      (!scope || scope === h.id) && this.store.routinesUnsupportedByHost[h.id] === true)
      .map((h: HostSummary): string => h.name);
    if (!names.length) return '';
    const message = routinesWords(this.lang).unsupported;
    return this.showHostBadge() ? names.join(', ') + ' · ' + message : message;
  }

  private onList(): Routine[] {
    return onRoutines(this.scopedRoutines());
  }

  private offList(): Routine[] {
    return offRoutines(this.scopedRoutines());
  }

  private hasOnlineHost(): boolean {
    const scope = this.store.selectedHostId;
    if (scope !== null && scope.length > 0) {
      return this.store.isHostConnected(scope) && !this.store.routinesUnsupportedByHost[scope];
    }
    return this.store.hosts.some((h: HostSummary): boolean =>
      this.store.isHostConnected(h.id) && !this.store.routinesUnsupportedByHost[h.id]);
  }

  private showHostBadge(): boolean {
    if (this.store.selectedHostId !== null && this.store.selectedHostId.length > 0) return false;
    return this.store.hosts.length > 1;
  }

  private hostNameOf(hostId: string): string {
    const h = this.store.hosts.find((x: HostSummary): boolean => x.id === hostId);
    return h !== undefined ? h.name : hostId;
  }

  private projectNameOf(routine: Routine): string {
    const path = routine.projectPath;
    if (path === undefined || path.length === 0) return '';
    const projects = this.store.hostProjectsByHost[routine.hostId] ?? [];
    const found = projects.find((p: Project): boolean => p.path === path);
    if (found !== undefined) return found.name;
    const trimmed = path.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts.length > 0 ? parts[parts.length - 1] : trimmed;
  }

  private activeProblemText(): string {
    const scope = this.store.selectedHostId;
    if (scope !== null && scope.length > 0) {
      return this.store.routinesErrorByHost[scope] ?? '';
    }
    for (let i = 0; i < this.store.hosts.length; i++) {
      const msg = this.store.routinesErrorByHost[this.store.hosts[i].id];
      if (msg !== undefined && msg.length > 0) return `${this.store.hosts[i].name}: ${msg}`;
    }
    return '';
  }

  private async doRefresh(): Promise<void> {
    this.refreshing = true;
    try {
      const targets = this.store.selectedHostId !== null && this.store.selectedHostId.length > 0
        ? [this.store.selectedHostId]
        : this.store.hosts.map((h: HostSummary): string => h.id);
      for (let i = 0; i < targets.length; i++) {
        await this.store.refreshRoutines(targets[i]);
      }
    } finally {
      this.refreshing = false;
    }
  }

  private async handleToggle(routine: Routine, enabled: boolean): Promise<void> {
    try {
      await this.store.updateRoutine(routine.hostId, routine.id, { enabled });
    } catch (e) {
      this.store.showToast((e as Error).message, '', undefined, 'alert');
    }
  }

  private async handleRunNow(routine: Routine): Promise<void> {
    try {
      const run = await this.store.runRoutineNow(routine.hostId, routine.id);
      if (run !== undefined && run.sessionId !== undefined && run.sessionId.length > 0) {
        const fullId = run.sessionId.includes('/') ? run.sessionId : `${routine.hostId}/${run.sessionId}`;
        this.onOpenSession(fullId);
      }
    } catch (e) {
      this.store.showToast((e as Error).message, '', undefined, 'alert');
    }
  }

  private handleOpenActiveRun(routine: Routine): void {
    const sid = routine.activeRun?.sessionId;
    if (sid !== undefined && sid.length > 0) {
      const fullId = sid.includes('/') ? sid : `${routine.hostId}/${sid}`;
      this.onOpenSession(fullId);
    }
  }

  private async handleDuplicate(routine: Routine): Promise<void> {
    try {
      await this.store.duplicateRoutine(routine.hostId, routine, routineCopy(this.lang).copySuffix);
    } catch (e) {
      this.store.showToast((e as Error).message, '', undefined, 'alert');
    }
  }

  private async confirmDeleteRoutine(): Promise<void> {
    const target = this.pendingDelete;
    if (target === null || this.deleting) return;
    this.deleting = true;
    try {
      await this.store.deleteRoutine(target.hostId, target.id);
      this.pendingDelete = null;
    } catch (e) {
      this.store.showToast((e as Error).message, '', undefined, 'alert');
    } finally {
      this.deleting = false;
    }
  }

  @Builder
  private DeleteConfirmModal() {
    if (this.pendingDelete !== null) {
      Stack({ alignContent: Alignment.Center }) {
        Scrim({ tint: this.palette.scrim, onBack: (): void => {
            if (!this.deleting) this.pendingDelete = null;
          } });

        Column({ space: 12 }) {
          Text(routineDeleteTitle(this.pendingDelete.name, this.lang))
            .fontSize(16.5)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Text(routineDeleteSessionsNote(this.pendingDelete.sessions, this.lang))
            .fontSize(13.5)
            .lineHeight(19)
            .fontColor(this.palette.ink2);
          Row({ space: 10 }) {
            Button({ type: ButtonType.Normal }) {
              Text(routineCopy(this.lang).cancel)
                .fontSize(14)
                .fontColor(this.palette.ink);
            }
            .height(38)
            .layoutWeight(1)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .enabled(!this.deleting)
            .onClick((): void => { this.pendingDelete = null; });

            Button({ type: ButtonType.Normal }) {
              Text(this.deleting ? routineCopy(this.lang).deleting : routineCopy(this.lang).delete)
                .fontSize(14)
                .fontWeight(600)
                .fontColor('#FFFFFF');
            }
            .height(38)
            .layoutWeight(1)
            .borderRadius(10)
            .backgroundColor(this.palette.danger)
            .enabled(!this.deleting)
            .onClick((): void => { void this.confirmDeleteRoutine(); });
          }
          .width('100%')
          .margin({ top: 4 });
        }
        .width('86%')
        .padding(18)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .height('100%');
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll(this.scroller) {
        Column({ space: 14 }) {
          if (this.activeProblemText().length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert-circle', iconSize: 16, tint: this.palette.danger });
              Column({ space: 2 }) {
                Text(routineCopy(this.lang).problemBannerTitle)
                  .fontSize(13)
                  .fontWeight(600)
                  .fontColor(this.palette.danger);
                Text(this.activeProblemText())
                  .fontSize(12)
                  .fontColor(this.palette.ink2);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.dangerTint)
            .border({ width: 0.75, color: this.palette.dangerBorder });
          }

          if (this.unsupportedText().length > 0) {
            Text(this.unsupportedText())
              .fontSize(14)
              .fontColor(this.palette.ink2)
              .width('100%');
          }

          if (this.scopedRoutines().length === 0 && (!this.unsupportedText() || this.hasOnlineHost())) {
            RoutinesEmptyState({
              hasOnlineHost: this.hasOnlineHost(),
              palette: this.palette,
              lang: this.lang,
              onCreateBlank: (): void => this.onNewRoutine(),
              onSelectTemplate: (tpl: RoutineExample): void => this.onNewRoutine(tpl),
            });
          } else {
            if (this.onList().length > 0) {
              Column({ space: 8 }) {
                Text(routineCopy(this.lang).sectionOn)
                  .fontSize(12.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                ForEach(
                  this.onList(),
                  (rt: Routine) => {
                    RoutineRow({
                      routine: rt,
                      hostName: this.hostNameOf(rt.hostId),
                      showHost: this.showHostBadge(),
                      hostOnline: this.store.isHostConnected(rt.hostId),
                      projectName: this.projectNameOf(rt),
                      palette: this.palette,
                      lang: this.lang,
                      reduceMotion: this.store.reduceMotion,
                      onOpen: (r: Routine): void => this.onOpenRoutine(r),
                      onToggle: (r: Routine, en: boolean): void => { void this.handleToggle(r, en); },
                      onRunNow: (r: Routine): void => { void this.handleRunNow(r); },
                      onOpenActiveRun: (r: Routine): void => this.handleOpenActiveRun(r),
                      onDuplicate: (r: Routine): void => { void this.handleDuplicate(r); },
                      onDelete: (r: Routine): void => { this.pendingDelete = r; },
                    });
                  },
                  (rt: Routine): string => `${rt.hostId}/${rt.id}:${rt.updatedAt}:${rt.state}:${rt.enabled}`,
                );
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            if (this.offList().length > 0) {
              Column({ space: 8 }) {
                Text(routineCopy(this.lang).sectionOff)
                  .fontSize(12.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                ForEach(
                  this.offList(),
                  (rt: Routine) => {
                    RoutineRow({
                      routine: rt,
                      hostName: this.hostNameOf(rt.hostId),
                      showHost: this.showHostBadge(),
                      hostOnline: this.store.isHostConnected(rt.hostId),
                      projectName: this.projectNameOf(rt),
                      palette: this.palette,
                      lang: this.lang,
                      reduceMotion: this.store.reduceMotion,
                      onOpen: (r: Routine): void => this.onOpenRoutine(r),
                      onToggle: (r: Routine, en: boolean): void => { void this.handleToggle(r, en); },
                      onRunNow: (r: Routine): void => { void this.handleRunNow(r); },
                      onOpenActiveRun: (r: Routine): void => this.handleOpenActiveRun(r),
                      onDuplicate: (r: Routine): void => { void this.handleDuplicate(r); },
                      onDelete: (r: Routine): void => { this.pendingDelete = r; },
                    });
                  },
                  (rt: Routine): string => `${rt.hostId}/${rt.id}:${rt.updatedAt}:${rt.state}:${rt.enabled}`,
                );
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topSpace, bottom: this.bottomSpace })
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .height('100%')
      .align(Alignment.TopStart)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .onDidScroll((_dx: number, dy: number): void => {
        const y = this.scroller.currentOffset().yOffset;
        this.onDockScroll(dy, y <= 8);
      });
    }
    .onRefreshing((): void => { void this.doRefresh(); })
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);

    if (this.pendingDelete !== null) {
      this.DeleteConfirmModal();
    }
    }
    .width('100%')
    .height('100%');
  }
}
