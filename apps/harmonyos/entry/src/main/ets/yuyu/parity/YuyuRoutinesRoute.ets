import BuildProfile from 'BuildProfile';
import { routineCardsEnabled } from './YuyuRoutineCards';
import { YuyuRoutineCardsPage } from './YuyuRoutineCardsPage';
import { AccountViewState, initialAccountState, SECOND_TAP_MS } from '@yuyu/kit';
import type { RoutineExample, RoutineRun } from '@yuyu/kit';
import { Scrim } from '../../components/Scrim';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import { buildRoutineRunsParams, parseRoutineRun, parseRoutineRunPage } from '../../state/RoutineProtocol';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import type { ThemePalette } from '../../theme/Palette';
import { projectStrings } from '../../theme/ProjectStrings';
import { routineCopy, routineDeleteSessionsNote, routineDeleteTitle } from '../../theme/RoutineStrings';
import type { AppLanguage } from '../../theme/Strings';
import { openRoutineRequest, performRoutineAction, routineAt, routineChanged, routineRevision } from './YuyuRoutineActions';
import { canCopyRoutine } from './YuyuRoutinesModel';
import type { RoutineAction } from './YuyuRoutinesModel';
import { RoutineReading, YuyuRoutinesPage } from './YuyuRoutinesPage';
import { minTouchRegion } from '../../theme/TouchRegion';

type HistoryRead = 'requested' | 'failed';

interface RoutineCall {
  hostId: string;
  routineId: string;
  generation: number;
  cancel?: () => void;
  live?: RoutineRun[];
}

interface RoutineDeletion {
  locks: number;
  hostId: string;
  id: string;
  name: string;
  sessions: number;
  revision: string;
  connection: string;
  token: number;
}

function missingMethod(error: Error): boolean {
  if (error instanceof HostCallError) return error.code === 'unknown_method' || error.code === 'method_not_found';
  return error.message.includes('unknown_method') || error.message.includes('method_not_found');
}

@Component
export struct YuyuRoutinesRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('lockChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @Prop @Watch('sync') scopeHostId: string = '';
  @Prop @Watch('visibilityChanged') pageVisible: boolean = true;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop root: boolean = false;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  onLeave: () => void = () => {};
  onNewRoutine: (hostId: string, example?: RoutineExample) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onRepair: (hostId: string, projectPath: string | null) => void = () => {};
  onRunSession?: (hostId: string, sessionId: string) => void;

  @State private actionGeneration: number = 0;
  private locks: number = securityLock.lockCount;
  @State private pendingDelete: RoutineDeletion | null = null;
  @State private deleting: boolean = false;
  private busy: Set<string> = new Set();
  private lastOpen: string = '';
  private openedAt: number = 0;
  @State private support: RoutineReading[] = [];
  private connections: Map<string, string> = new Map();
  private reads: Map<string, RoutineCall> = new Map();
  private generation: number = 0;
  private visible: Map<string, Map<string, HistoryRead>> = new Map();
  private selected: string = '';
  private offConnection?: () => void;
  private offEvent?: () => void;

  aboutToAppear(): void {
    this.visibilityChanged();
  }

  private lockChanged(): void {
    if (this.security.locked || this.locks !== securityLock.lockCount) {
      this.locks = securityLock.lockCount;
      this.pendingDelete = null;
      this.actionGeneration++;
    }
  }

  private visibilityChanged(): void {
    if (!this.pageVisible) {
      this.pause();
      return;
    }
    if (this.offConnection) return;
    this.offConnection = this.store.onHostConnectionChange(() => this.sync());
    this.offEvent = this.store.onHostEvent((id, event) => {
      if (event.type !== 'routine.run' || !this.store.isHostConnected(id)) return;
      const run = parseRoutineRun((event.raw as Record<string, Object>)['run']);
      if (!run) return;
      const call = this.reads.get(JSON.stringify([id, run.routineId]));
      if (call) call.live = [run].concat((call.live ?? []).filter(r => r.id !== run.id));
      const row = this.support.find(r => r.hostId === id);
      const history = row?.history?.find(h => h.routineId === run.routineId);
      if (history) {
        history.runs = [run].concat(history.runs.filter(r => r.id !== run.id));
        this.support = this.support.slice();
      }
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.pause();
    this.visible.clear();
    this.selected = '';
  }

  private pause(): void {
    this.offConnection?.();
    this.offEvent?.();
    this.offConnection = undefined;
    this.offEvent = undefined;
    this.actionGeneration++;
    this.pendingDelete = null;
    for (const key of Array.from(this.reads.keys())) this.cancel(key);
    this.connections.clear();
    this.support = [];
  }

  private owner(id: string): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.store.hostPairingKey(id)]);
  }

  private stamp(id: string): string {
    return JSON.stringify([this.owner(id), this.store.hostConnectionGeneration(id), this.store.isHostConnected(id)]);
  }

  private cancel(key: string): void {
    const call = this.reads.get(key);
    this.reads.delete(key);
    call?.cancel?.();
  }

  private sync(): void {
    if (!this.offConnection) return;
    const store = this.store;
    const hosts = this.scopeHostId ? store.hosts.filter(h => h.id === this.scopeHostId) : store.hosts;
    const hostIds = new Set(hosts.map(h => h.id));
    const routineKeys = new Set(store.routines.map(r => JSON.stringify([r.hostId, r.id])));
    for (const id of Array.from(this.connections.keys())) {
      if (hostIds.has(id) && this.stamp(id) === this.connections.get(id)) continue;
      this.connections.delete(id);
      this.actionGeneration++;
      if (this.pendingDelete?.hostId === id) this.pendingDelete = null;
      this.support = this.support.filter(r => r.hostId !== id);
    }
    this.reads.forEach((call, key) => {
      if (!this.connections.has(call.hostId) || (call.routineId && !routineKeys.has(key))) this.cancel(key);
    });
    this.visible.forEach((items, hostId) => {
      items.forEach((_, id) => {
        if (!routineKeys.has(JSON.stringify([hostId, id]))) items.delete(id);
      });
    });
    for (const h of hosts) {
      const id = h.id;
      if (this.connections.has(id)) continue;
      this.connections.set(id, this.stamp(id));
      const entry: RoutineReading = { hostId: id, missing: [] };
      this.support = this.support.concat(entry);
      // The store refreshes the full list on welcome and applies routine changes and removals.
      if (!store.isHostConnected(id) || store.routinesUnsupportedByHost?.[id]) continue;
      this.visible.get(id)?.forEach((_, routineId) => { void this.read(id, routineId); });
      if (store.routinesLoadedByHost[id] || store.routinesErrorByHost[id]) continue;
      void this.read(id);
    }
  }

  private select(id: string): void {
    this.selected = id;
    this.visible.forEach((ids, host) => { if (id && host !== id) ids.clear(); });
    this.reads.forEach((call, key) => {
      if (call.routineId && id && call.hostId !== id) this.cancel(key);
    });
  }

  private refresh(id: string): void {
    if (!this.offConnection) return;
    if (this.store.hostsUnread || this.store.unreadableHostIds.length) void this.store.restoreHosts();
    const hosts = this.support.filter(r => (!id || id === r.hostId) && this.store.isHostConnected(r.hostId));
    const failed = hosts.filter(r => r.phase === 'failed' || (!r.phase && this.store.routinesErrorByHost[r.hostId]));
    for (const row of failed.length ? failed : hosts) void this.read(row.hostId);
    for (const row of hosts) {
      this.visible.get(row.hostId)?.forEach((state, routineId) => {
        if (state === 'failed') void this.read(row.hostId, routineId);
      });
    }
  }

  private async read(id: string, routineId: string = ''): Promise<void> {
    if (!this.offConnection) return;
    const row = this.support.find(r => r.hostId === id);
    if (!row || !this.store.isHostConnected(id) || this.store.routinesUnsupportedByHost?.[id]) return;
    const key = JSON.stringify([id, routineId]);
    if (this.reads.has(key)) return;
    if (routineId) {
      if (this.selected && this.selected !== id) return;
      if (!this.visible.has(id)) this.visible.set(id, new Map<string, HistoryRead>());
      this.visible.get(id)?.set(routineId, 'requested');
      if (row.missing.includes('routines.runs') ||
        row.history?.some(h => h.routineId === routineId) || this.store.routineRunsByKey[id + '/' + routineId]) return;
    } else {
      row.phase = 'reading';
      this.support = this.support.slice();
    }
    const call: RoutineCall = { hostId: id, routineId, generation: ++this.generation };
    this.reads.set(key, call);
    const current = (): boolean => this.reads.get(key)?.generation === call.generation &&
      this.connections.get(id) === this.stamp(id);
    const onStart = (cancel: () => void): void => { call.cancel = cancel; };
    let failure: Error | undefined = undefined;
    let result: Record<string, Object> | null = null;
    try {
      if (routineId) {
        result = await this.store.requestHost(id, 'routines.runs', buildRoutineRunsParams(routineId),
          onStart, current) as Record<string, Object> | null;
      } else {
        await this.store.refreshRoutines(id, onStart, current);
      }
    } catch (error) {
      failure = error as Error;
    }
    if (!current()) return;
    this.reads.delete(key);
    const target = this.support.find(r => r.hostId === id);
    if (!target) return;
    if (!routineId) {
      // Let the store report the outcome, including reads superseded by a newer refresh.
      target.phase = failure ? 'failed' : undefined;
    } else if (failure && missingMethod(failure)) {
      target.missing = target.missing.concat('routines.runs');
    } else if (Array.isArray(result?.['runs'])) {
      const live = call.live ?? [];
      const runs = live.concat(parseRoutineRunPage(result).runs.filter(run =>
        run.routineId === routineId && !live.some(newer => newer.id === run.id)));
      target.history = (target.history ?? []).concat({ routineId, runs });
    } else {
      this.visible.get(id)?.set(routineId, 'failed');
    }
    this.support = this.support.slice();
  }

  private online(hostId: string): boolean {
    return !!this.offConnection && this.store.isHostConnected(hostId) &&
      this.connections.get(hostId) === this.stamp(hostId);
  }

  private open(hostId: string = '', requestId: string = ''): void {
    if (!this.offConnection) return;
    const key = JSON.stringify([hostId, requestId]);
    if (this.lastOpen === key && Date.now() - this.openedAt < SECOND_TAP_MS) return;
    this.lastOpen = key;
    this.openedAt = Date.now();
    if (!hostId) {
      if (!this.store.hosts.length && !this.store.hostsUnread && !this.store.unreadableHostIds.length &&
        !this.store.pairing?.active) this.store.openPairingSheet();
    } else if (this.online(hostId)) {
      openRoutineRequest(this.store, hostId, requestId);
    } else {
      this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
    }
  }

  private async act(
    action: RoutineAction, hostId: string, id: string, enabled: boolean = false, confirm?: RoutineDeletion,
  ): Promise<void> {
    const owner = this.owner(hostId);
    const key = JSON.stringify([owner, hostId, id]);
    if (!this.offConnection || this.busy.has(key) || this.security.locked || securityLock.isLocked) return;
    const locks = securityLock.lockCount;
    if (confirm && (this.pendingDelete?.token !== confirm.token || confirm.connection !== this.stamp(hostId) ||
      confirm.locks !== locks)) {
      if (this.pendingDelete?.token === confirm.token) this.pendingDelete = null;
      return;
    }
    if (!this.online(hostId)) {
      this.store.showToast(projectStrings(this.language).computerOffline, '', undefined, 'alert');
      return;
    }
    const row = routineAt(this.store, hostId, id);
    if (!row || (confirm && confirm.revision !== routineRevision(row))) {
      if (confirm) this.pendingDelete = null;
      this.store.showToast(routineChanged(this.language), '', undefined, 'alert');
      return;
    }
    const support = this.support.find(r => r.hostId === hostId);
    if (action === 'duplicate') {
      const ready = support?.phase ? support.phase === 'ready' :
        this.store.routinesLoadedByHost[hostId] === true && !this.store.routinesErrorByHost[hostId];
      if (!support || !canCopyRoutine(ready, support.missing)) return;
    }
    const connection = this.stamp(hostId);
    if (action === 'delete' && !confirm) {
      if (!this.pendingDelete) this.pendingDelete = {
        hostId, id, locks, connection, name: row.name, sessions: row.sessions, revision: routineRevision(row), token: ++this.generation,
      };
      return;
    }
    const visit = this.offConnection;
    const connected = (): boolean => !securityLock.isLocked && !this.security.locked && locks === securityLock.lockCount &&
      this.offConnection === visit && this.online(hostId) && connection === this.stamp(hostId);
    this.busy.add(key);
    if (confirm) this.deleting = true;
    try {
      await performRoutineAction(this.store, action, row, enabled, this.language, connected,
        this.onRunSession ?? this.onOpenSession);
      if (confirm && this.pendingDelete?.token === confirm.token) this.pendingDelete = null;
    } catch (e) {
      if (connected() && support && (action === 'duplicate' || action === 'toggle') && missingMethod(e as Error)) {
        support.missing = support.missing.concat(action === 'toggle' ? 'routines.update' : 'routines.create');
        this.support = this.support.slice();
      }
      if (connected()) this.store.showToast((e as Error).message, '', undefined, 'alert');
    } finally {
      if (confirm) this.deleting = false;
      this.busy.delete(key);
    }
  }

  @Builder
  private DeleteConfirmModal(target: RoutineDeletion) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => {
        if (!this.deleting && this.pendingDelete?.token === target.token) this.pendingDelete = null;
      } });
      Column({ space: 12 }) {
        Text(routineDeleteTitle(target.name, this.language)).fontSize(16.5).fontWeight(600).fontColor(this.palette.ink);
        Text(routineDeleteSessionsNote(target.sessions, this.language)).fontSize(13.5).lineHeight(19).fontColor(this.palette.ink2);
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(routineCopy(this.language).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 44 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(44)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle).enabled(!this.deleting)
          .onClick((): void => {
            if (!this.deleting && this.pendingDelete?.token === target.token) this.pendingDelete = null;
          });
          Button({ type: ButtonType.Normal }) {
            Text(this.deleting ? routineCopy(this.language).deleting : routineCopy(this.language).delete)
              .fontSize(14).fontWeight(600).fontColor('#FFFFFF');
          }
          .constraintSize({ minHeight: 44 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(44)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.danger).enabled(!this.deleting)
          .onClick((): void => { void this.act('delete', target.hostId, target.id, false, target); });
        }
        .width('100%').margin({ top: 4 });
      }
      .width('86%').padding(18).borderRadius(16).backgroundColor(this.palette.card).alignItems(HorizontalAlign.Start);
    }
    .width('100%').height('100%');
  }

  build() {
    Stack() {
      if (routineCardsEnabled(BuildProfile.DEBUG ? AppStorage.get<string>('kettu_demo_launch') : '')) {
        YuyuRoutineCardsPage({
          root: this.root, onlyHostId: this.scopeHostId,
          store: this.store, support: this.support, palette: this.palette, language: this.language, isDark: this.isDark,
          textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, topInset: this.topInset, bottomInset: this.bottomInset,
          onRefresh: (id: string) => this.refresh(id), onScopeChange: (id: string) => this.select(id),
          onReadHistory: (id: string, routineId: string) => { void this.read(id, routineId); },
          actionGeneration: this.actionGeneration, onLeave: this.onLeave, onAddComputer: () => this.open(), onNewRoutine: this.onNewRoutine,
          onOpenRoutine: this.onOpenRoutine, onOpenSession: this.onOpenSession, onRepair: this.onRepair, onOpenRequest: (id, key) => this.open(id, key),
          onRunNow: (host, id) => { void this.act('run', host, id); },
          onToggle: (host, id, enabled) => { void this.act('toggle', host, id, enabled); },
          onDuplicate: (host, id) => { void this.act('duplicate', host, id); },
          onConfirmDelete: (host, id) => { void this.act('delete', host, id); },
        });
      } else {
        YuyuRoutinesPage({
          root: this.root, scopeHostId: this.scopeHostId,
          store: this.store, support: this.support, palette: this.palette, language: this.language, isDark: this.isDark,
          textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, topInset: this.topInset, bottomInset: this.bottomInset,
          onRefresh: (id: string) => this.refresh(id), onScopeChange: (id: string) => this.select(id),
          onReadHistory: (id: string, routineId: string) => { void this.read(id, routineId); },
          actionGeneration: this.actionGeneration, onLeave: this.onLeave, onAddComputer: () => this.open(), onNewRoutine: this.onNewRoutine,
          onOpenRoutine: this.onOpenRoutine, onOpenSession: this.onOpenSession, onOpenRequest: (id, key) => this.open(id, key),
          onRunNow: (host, id) => { void this.act('run', host, id); },
          onToggle: (host, id, enabled) => { void this.act('toggle', host, id, enabled); },
          onDuplicate: (host, id) => { void this.act('duplicate', host, id); },
          onConfirmDelete: (host, id) => { void this.act('delete', host, id); },
        });
      }
      if (this.pendingDelete !== null) {
        this.DeleteConfirmModal(this.pendingDelete);
      }
    }
    .width('100%').height('100%');
  }
}
