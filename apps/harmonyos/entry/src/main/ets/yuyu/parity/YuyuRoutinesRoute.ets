import { AccountViewState, initialAccountState } from '@yuyu/kit';
import type { RoutineExample, RoutineRun } from '@yuyu/kit';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { HostCallError } from '../../state/HostSessions';
import { buildRoutineRunsParams, parseRoutineRun, parseRoutineRunPage } from '../../state/RoutineProtocol';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { RoutineReading, YuyuRoutinesPage } from './YuyuRoutinesPage';

interface RoutineCall {
  hostId: string;
  routineId: string;
  generation: number;
  cancel?: () => void;
  live?: RoutineRun[];
}

function missingMethod(error: Error): boolean {
  if (error instanceof HostCallError) return error.code === 'unknown_method' || error.code === 'method_not_found';
  return error.message.includes('unknown_method') || error.message.includes('method_not_found');
}

@Component
export struct YuyuRoutinesRoute {
  @ObjectLink @Watch('sync') store: AppStore;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('sync') account: AccountViewState = initialAccountState();
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop reduceMotion: boolean = false;
  onLeave: () => void = () => {};
  onAddComputer: () => void = () => {};
  onNewRoutine: (hostId: string, example?: RoutineExample) => void = () => {};
  onOpenRoutine: (hostId: string, routineId: string) => void = () => {};
  onOpenSession: (hostId: string, sessionId: string) => void = () => {};
  onOpenRequest: (hostId: string, requestId: string) => void = () => {};
  onRunNow: (hostId: string, routineId: string) => void = () => {};
  onToggle: (hostId: string, routineId: string, enabled: boolean) => void = () => {};
  onDuplicate: (hostId: string, routineId: string) => void = () => {};
  onConfirmDelete: (hostId: string, routineId: string) => void = () => {};

  @State private support: RoutineReading[] = [];
  private connections: Map<string, string> = new Map();
  private reads: Map<string, RoutineCall> = new Map();
  private generation: number = 0;
  private visible: Map<string, Set<string>> = new Map();
  private selected: string = '';
  private offConnection?: () => void;
  private offEvent?: () => void;

  aboutToAppear(): void {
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
    this.offConnection?.();
    this.offEvent?.();
    this.offConnection = undefined;
    this.offEvent = undefined;
    for (const key of Array.from(this.reads.keys())) this.cancel(key);
    this.connections.clear();
    this.visible.clear();
    this.support = [];
    this.selected = '';
  }

  private stamp(id: string): string {
    return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner(),
      this.store.hostConnectionGeneration(id), this.store.isHostConnected(id)]);
  }

  private cancel(key: string): void {
    const call = this.reads.get(key);
    this.reads.delete(key);
    call?.cancel?.();
  }

  private sync(): void {
    if (!this.offConnection) return;
    const store = this.store;
    for (const id of Array.from(this.connections.keys())) {
      if (store.hosts.some(h => h.id === id) && this.stamp(id) === this.connections.get(id)) continue;
      this.connections.delete(id);
      this.support = this.support.filter(r => r.hostId !== id);
    }
    this.reads.forEach((call, key) => {
      if (!this.connections.has(call.hostId) || (call.routineId && !store.routines.some(r =>
        r.hostId === call.hostId && r.id === call.routineId))) this.cancel(key);
    });
    this.visible.forEach((ids, hostId) => {
      ids.forEach(id => {
        if (!store.routines.some(r => r.hostId === hostId && r.id === id)) ids.delete(id);
      });
    });
    for (const h of store.hosts) {
      const id = h.id;
      if (this.connections.has(id)) continue;
      this.connections.set(id, this.stamp(id));
      const entry: RoutineReading = { hostId: id, missing: [] };
      this.support = this.support.concat(entry);
      // The store refreshes the full list on welcome and applies routine changes and removals.
      if (!store.isHostConnected(id)) continue;
      this.visible.get(id)?.forEach(routineId => { void this.read(id, routineId); });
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
    if (this.store.hostsUnread || this.store.unreadableHostIds.length) void this.store.restoreHosts();
    const hosts = this.support.filter(r => (!id || id === r.hostId) && this.store.isHostConnected(r.hostId));
    const failed = hosts.filter(r => r.phase === 'failed' || (!r.phase && this.store.routinesErrorByHost[r.hostId]));
    for (const row of failed.length ? failed : hosts) void this.read(row.hostId);
  }

  private async read(id: string, routineId: string = ''): Promise<void> {
    const row = this.support.find(r => r.hostId === id);
    if (!row || !this.store.isHostConnected(id) || row.missing.includes('routines.list')) return;
    const key = JSON.stringify([id, routineId]);
    if (this.reads.has(key)) return;
    if (routineId) {
      if (this.selected && this.selected !== id) return;
      if (!this.visible.has(id)) this.visible.set(id, new Set<string>());
      this.visible.get(id)?.add(routineId);
      if (row.missing.includes('routines.runs') ||
        row.history?.some(h => h.routineId === routineId) || this.store.routineRunsByKey[id + '/' + routineId]) return;
    } else {
      row.phase = 'reading';
      this.support = this.support.slice();
    }
    const method = routineId ? 'routines.runs' : 'routines.list';
    const call: RoutineCall = { hostId: id, routineId, generation: ++this.generation };
    this.reads.set(key, call);
    const current = (): boolean => this.reads.get(key)?.generation === call.generation &&
      this.connections.get(id) === this.stamp(id);
    let missing = false;
    let result: Record<string, Object> | null = null;
    try {
      result = await this.store.requestHost(id, method, routineId ? buildRoutineRunsParams(routineId) : null,
        cancel => { call.cancel = cancel; }, current) as Record<string, Object> | null;
    } catch (error) {
      missing = missingMethod(error as Error);
    }
    if (!current()) return;
    this.reads.delete(key);
    const target = this.support.find(r => r.hostId === id);
    if (!target) return;
    if (missing) target.missing = target.missing.concat(method);
    else if (!routineId) {
      // LiveSessions has already installed the routines in AppStore.
      target.phase = Array.isArray(result?.['routines']) && !result?.['problem'] ? 'ready' : 'failed';
    } else if (Array.isArray(result?.['runs'])) {
      const live = call.live ?? [];
      const runs = live.concat(parseRoutineRunPage(result).runs.filter(run =>
        run.routineId === routineId && !live.some(newer => newer.id === run.id)));
      target.history = (target.history ?? []).concat({ routineId, runs });
    }
    this.support = this.support.slice();
  }

  build() {
    YuyuRoutinesPage({
      store: this.store, support: this.support, palette: this.palette, language: this.language, isDark: this.isDark,
      textSizeIndex: this.textSizeIndex, reduceMotion: this.reduceMotion, topInset: this.topInset, bottomInset: this.bottomInset,
      onRefresh: (id: string) => this.refresh(id), onScopeChange: (id: string) => this.select(id),
      onReadHistory: (id: string, routineId: string) => { void this.read(id, routineId); },
      onLeave: this.onLeave, onAddComputer: this.onAddComputer, onNewRoutine: this.onNewRoutine,
      onOpenRoutine: this.onOpenRoutine, onOpenSession: this.onOpenSession, onOpenRequest: this.onOpenRequest,
      onRunNow: this.onRunNow, onToggle: this.onToggle, onDuplicate: this.onDuplicate, onConfirmDelete: this.onConfirmDelete,
    });
  }
}
