// Shared per-card GenUI state draft, debounced serialized persistence, offline retry, and
// remote-echo reconciliation controller. One card (sessionId + entryId) holds one draft across
// every mounted view (thread, RequestSheet, OverviewDetailPage).

import type { GenUiStateMap, GenUiStateScalar, GenUiStatus } from './ThreadRequestModels';

export const GENUI_STATE_SAVE_DEBOUNCE_MS: number = 350;
export const GENUI_HTML_STATE_SAVE_DEBOUNCE_MS: number = 300;
export const GENUI_MAX_TRACKED_CARDS: number = 64;
const MAX_UNACKED_SAVES: number = 32;

export type GenUiSaveHandler = (state: GenUiStateMap) => Promise<boolean | void> | boolean | void;
export type GenUiDraftListener = (draft: GenUiStateMap) => void;
export type GenUiCanSaveCheck = () => boolean;

export interface GenUiStateSessionOptions {
  key: string;
  initialState: GenUiStateMap;
  status: GenUiStatus;
  delayMs?: number;
  online?: boolean;
  save?: GenUiSaveHandler;
  canSave?: GenUiCanSaveCheck;
  onChange?: GenUiDraftListener;
}

export interface GenUiStateSession {
  currentDraft(): GenUiStateMap;
  setSave(save?: GenUiSaveHandler): void;
  setOnline(online: boolean, flushOwed?: boolean): void;
  editField(key: string, value: GenUiStateScalar): GenUiStateMap | null;
  replaceState(nextState: GenUiStateMap, delayMs?: number): GenUiStateMap | null;
  resetState(initialState: GenUiStateMap): GenUiStateMap | null;
  syncRemote(remoteState: GenUiStateMap, status: GenUiStatus): GenUiStateMap | null;
  flushIfScheduled(): Promise<void>;
  flushIfOwed(): Promise<void>;
  flushPendingOrOwed(): Promise<void>;
  commitState<T>(action: (state: GenUiStateMap) => Promise<T> | T): Promise<T>;
  beginTerminalAction(): void;
  endTerminalAction(succeeded: boolean): void;
  isTerminalSettled(): boolean;
  isCleared(): boolean;
  attach(): void;
  dispose(flush?: boolean): void;
}

export interface GenUiStateCoordinator {
  open(options: GenUiStateSessionOptions): GenUiStateSession;
  hasPendingOrInFlight(key: string): boolean;
  hasOwedSave(key: string): boolean;
  trackedCount(): number;
  clearSession(sessionId: string): void;
  clearHost(hostId: string): void;
  clearAll(): void;
}

interface PendingSave {
  state: GenUiStateMap;
  generation: number;
}

interface InFlightSave {
  id: number;
  generation: number;
  state: GenUiStateMap;
  json: string;
}

interface UnackedSave {
  generation: number;
  state: GenUiStateMap;
  json: string;
}

interface SessionHandle {
  id: number;
  delayMs: number;
  getSave: () => GenUiSaveHandler | undefined;
  isOnline: () => boolean;
  canSave: () => boolean;
}

interface CardRecord {
  key: string;
  draftState: GenUiStateMap;
  draftJson: string;
  lastRemoteState: GenUiStateMap;
  lastRemoteJson: string;
  status: GenUiStatus;
  localGeneration: number;
  dirtyKeys: Set<string>;
  pendingSave: PendingSave | null;
  owedSave: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  queue: Promise<void>;
  inFlightSaves: InFlightSave[];
  unackedSaves: UnackedSave[];
  inTerminalAction: boolean;
  terminalSettled: boolean;
  cleared: boolean;
  epoch: number;
  attachedCount: number;
  listeners: Map<number, GenUiDraftListener>;
  handles: Map<number, SessionHandle>;
}

function isTerminalStatus(status: GenUiStatus): boolean {
  return status !== 'active' && status !== 'waiting';
}

function cloneGenUiValue(value: GenUiStateScalar): GenUiStateScalar {
  return Array.isArray(value) ? value.slice() : value;
}

function cloneGenUiState(state: GenUiStateMap): GenUiStateMap {
  const out: GenUiStateMap = {};
  const keys = Object.keys(state);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    const value = state[key];
    if (value !== undefined) {
      out[key] = cloneGenUiValue(value);
    }
  }
  return out;
}

function stableValueJson(value: GenUiStateScalar | undefined): string {
  return value === undefined ? '__undefined__' : JSON.stringify(value);
}

export function genUiDraftKey(sessionId: string, entryId: string): string {
  return `${sessionId}\n${entryId}`;
}

export function stableGenUiStateJson(state: GenUiStateMap): string {
  return stableStateJson(state);
}

function stableStateJson(state: GenUiStateMap): string {
  const keys = Object.keys(state).sort();
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = state[key];
    if (value !== undefined) {
      parts.push(`${JSON.stringify(key)}:${JSON.stringify(value)}`);
    }
  }
  return `{${parts.join(',')}}`;
}

function diffDirtyKeys(prev: GenUiStateMap, next: GenUiStateMap, target: Set<string>): void {
  const prevKeys = Object.keys(prev);
  for (let i = 0; i < prevKeys.length; i++) {
    const key = prevKeys[i];
    if (stableValueJson(prev[key]) !== stableValueJson(next[key])) {
      target.add(key);
    }
  }
  const nextKeys = Object.keys(next);
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i];
    if (stableValueJson(prev[key]) !== stableValueJson(next[key])) {
      target.add(key);
    }
  }
}

export function createGenUiStateCoordinator(): GenUiStateCoordinator {
  const cards: Map<string, CardRecord> = new Map<string, CardRecord>();
  let nextTaskId: number = 0;
  let nextHandleId: number = 0;

  function clearTimer(record: CardRecord): void {
    if (record.timer !== undefined) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
  }

  function clearRecord(record: CardRecord): void {
    record.cleared = true;
    record.epoch++;
    clearTimer(record);
    record.pendingSave = null;
    record.owedSave = false;
    record.dirtyKeys.clear();
    record.unackedSaves.length = 0;
    record.listeners.clear();
    record.handles.clear();
    record.attachedCount = 0;
    cards.delete(record.key);
  }

  function isRecordClean(record: CardRecord): boolean {
    return record.pendingSave === null &&
      record.inFlightSaves.length === 0 &&
      record.unackedSaves.length === 0 &&
      !record.owedSave &&
      record.dirtyKeys.size === 0 &&
      record.draftJson === record.lastRemoteJson;
  }

  function touchRecord(record: CardRecord): void {
    if (cards.has(record.key)) {
      cards.delete(record.key);
      cards.set(record.key, record);
    }
  }

  function evictOverflow(): void {
    if (cards.size <= GENUI_MAX_TRACKED_CARDS) return;
    // Pass 1: evict oldest detached card that does not owe a save.
    const ids = Array.from(cards.keys());
    for (let i = 0; i < ids.length && cards.size > GENUI_MAX_TRACKED_CARDS; i++) {
      const id = ids[i];
      const rec = cards.get(id);
      if (rec !== undefined && rec.attachedCount === 0 && !rec.owedSave &&
        rec.pendingSave === null && rec.inFlightSaves.length === 0) {
        clearTimer(rec);
        cards.delete(id);
      }
    }
    if (cards.size <= GENUI_MAX_TRACKED_CARDS) return;
    // Pass 2: if every detached card owes a save, still cap total detached entries at 64.
    const remaining = Array.from(cards.keys());
    for (let i = 0; i < remaining.length && cards.size > GENUI_MAX_TRACKED_CARDS; i++) {
      const id = remaining[i];
      const rec = cards.get(id);
      if (rec !== undefined && rec.attachedCount === 0) {
        clearTimer(rec);
        cards.delete(id);
      }
    }
  }

  function notifyListeners(record: CardRecord): void {
    record.listeners.forEach((listener: GenUiDraftListener): void => {
      listener(cloneGenUiState(record.draftState));
    });
  }

  function removeInFlight(record: CardRecord, taskId: number): void {
    const idx = record.inFlightSaves.findIndex((item: InFlightSave): boolean => item.id === taskId);
    if (idx >= 0) record.inFlightSaves.splice(idx, 1);
  }

  function removeUnackedByGeneration(record: CardRecord, generation: number): void {
    const idx = record.unackedSaves.findIndex((item: UnackedSave): boolean => item.generation === generation);
    if (idx >= 0) record.unackedSaves.splice(idx, 1);
  }

  function hasInFlightCoveringLatest(record: CardRecord): boolean {
    for (let i = 0; i < record.inFlightSaves.length; i++) {
      if (record.inFlightSaves[i].generation >= record.localGeneration) return true;
    }
    return false;
  }

  function pickHandle(record: CardRecord, preferred?: SessionHandle): SessionHandle | undefined {
    if (preferred !== undefined && record.handles.has(preferred.id) && preferred.getSave() !== undefined) {
      return preferred;
    }
    const list = Array.from(record.handles.values());
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].getSave() !== undefined) return list[i];
    }
    if (preferred !== undefined && preferred.getSave() !== undefined) return preferred;
    return list.length > 0 ? list[list.length - 1] : preferred;
  }

  function anyOnline(record: CardRecord, preferred?: SessionHandle): boolean {
    const handle = pickHandle(record, preferred);
    return handle !== undefined && handle.isOnline();
  }

  function canFlushNow(record: CardRecord, preferred?: SessionHandle): boolean {
    const handle = pickHandle(record, preferred);
    if (handle === undefined) return false;
    if (!handle.isOnline()) return false;
    return handle.canSave();
  }

  function armTimer(record: CardRecord, delayMs: number, preferred?: SessionHandle): void {
    clearTimer(record);
    record.timer = setTimeout((): void => {
      record.timer = undefined;
      void dispatchFlush(record, false, preferred);
    }, delayMs);
  }

  function dispatchFlush(
    record: CardRecord,
    allowOwedWithoutPending: boolean,
    preferred?: SessionHandle,
  ): Promise<void> {
    clearTimer(record);
    if (record.cleared || record.inTerminalAction || record.terminalSettled || isTerminalStatus(record.status)) {
      return Promise.resolve();
    }
    const handle = pickHandle(record, preferred);
    const handler = handle?.getSave();
    const hadPending = record.pendingSave !== null;
    const owedUncovered = allowOwedWithoutPending && record.owedSave && !hasInFlightCoveringLatest(record);
    const shouldTry = hadPending || owedUncovered;
    if (!shouldTry) {
      return record.inFlightSaves.length > 0 ? record.queue : Promise.resolve();
    }
    if (handler === undefined || handle === undefined) {
      record.pendingSave = null;
      return record.inFlightSaves.length > 0 ? record.queue : Promise.resolve();
    }
    if (!handle.isOnline() || !handle.canSave()) {
      record.pendingSave = null;
      // Preserve owedSave when offline or temporarily blocked; if canSave synced a remote
      // override that cleared owedSave, respect that cleared state.
      return record.inFlightSaves.length > 0 ? record.queue : Promise.resolve();
    }
    if (record.cleared || record.inTerminalAction || record.terminalSettled || isTerminalStatus(record.status)) {
      return Promise.resolve();
    }
    const stillNeeded = (hadPending && record.pendingSave !== null) ||
      (allowOwedWithoutPending && record.owedSave && !hasInFlightCoveringLatest(record));
    if (!stillNeeded) {
      return record.inFlightSaves.length > 0 ? record.queue : Promise.resolve();
    }

    const sendState = cloneGenUiState(record.pendingSave !== null ? record.pendingSave.state : record.draftState);
    const sendGen = record.pendingSave !== null ? record.pendingSave.generation : record.localGeneration;
    const sendJson = stableStateJson(sendState);
    const taskEpoch = record.epoch;
    const taskId = ++nextTaskId;
    const waitPrior = record.inFlightSaves.length > 0;
    record.pendingSave = null;

    // Record synchronously so immediate remounts or remote updates see this in-flight save.
    const inFlight: InFlightSave = { id: taskId, generation: sendGen, state: sendState, json: sendJson };
    const unacked: UnackedSave = { generation: sendGen, state: sendState, json: sendJson };
    record.inFlightSaves.push(inFlight);
    record.unackedSaves.push(unacked);
    if (record.unackedSaves.length > MAX_UNACKED_SAVES) {
      record.unackedSaves.splice(0, record.unackedSaves.length - MAX_UNACKED_SAVES);
    }
    touchRecord(record);
    evictOverflow();

    const execute = async (): Promise<void> => {
      if (
        record.cleared ||
        taskEpoch !== record.epoch ||
        record.inTerminalAction ||
        record.terminalSettled ||
        isTerminalStatus(record.status)
      ) {
        removeInFlight(record, taskId);
        removeUnackedByGeneration(record, sendGen);
        return;
      }
      if (!handle.isOnline()) {
        removeInFlight(record, taskId);
        removeUnackedByGeneration(record, sendGen);
        record.owedSave = true;
        return;
      }
      let savedOk = false;
      try {
        const result = await Promise.resolve(handler(cloneGenUiState(sendState)));
        savedOk = result !== false;
      } catch {
        savedOk = false;
      } finally {
        removeInFlight(record, taskId);
      }
      if (record.cleared) return;
      if (savedOk) {
        if (record.localGeneration === sendGen && record.pendingSave === null) {
          record.owedSave = false;
        }
      } else {
        removeUnackedByGeneration(record, sendGen);
        if (!record.inTerminalAction && !record.terminalSettled && !isTerminalStatus(record.status)) {
          record.owedSave = true;
        }
      }
    };

    const run = waitPrior ? record.queue.then(execute) : execute();
    record.queue = run.catch((): void => {});
    return run;
  }

  function hasPendingOrInFlight(key: string): boolean {
    const rec = cards.get(key);
    if (rec === undefined) return false;
    return rec.pendingSave !== null || rec.inFlightSaves.length > 0;
  }

  function hasOwedSave(key: string): boolean {
    const rec = cards.get(key);
    return rec !== undefined && rec.owedSave;
  }

  function trackedCount(): number {
    return cards.size;
  }

  function clearSession(sessionId: string): void {
    if (sessionId.length === 0) return;
    const prefix = `${sessionId}\n`;
    const list = Array.from(cards.values());
    for (let i = 0; i < list.length; i++) {
      if (list[i].key.startsWith(prefix)) {
        clearRecord(list[i]);
      }
    }
  }

  function clearHost(hostId: string): void {
    if (hostId.length === 0) return;
    const prefix = `${hostId}/`;
    const list = Array.from(cards.values());
    for (let i = 0; i < list.length; i++) {
      if (list[i].key.startsWith(prefix)) {
        clearRecord(list[i]);
      }
    }
  }

  function clearAll(): void {
    const list = Array.from(cards.values());
    for (let i = 0; i < list.length; i++) {
      clearRecord(list[i]);
    }
  }

  function open(options: GenUiStateSessionOptions): GenUiStateSession {
    const defaultDelayMs = options.delayMs ?? GENUI_STATE_SAVE_DEBOUNCE_MS;
    const handleId = ++nextHandleId;
    let saveFn: GenUiSaveHandler | undefined = options.save;
    let online: boolean = options.online !== false;
    const canSaveFn: GenUiCanSaveCheck = options.canSave ?? ((): boolean => true);
    const changeListener: GenUiDraftListener | undefined = options.onChange;
    let attached: boolean = false;

    const handle: SessionHandle = {
      id: handleId,
      delayMs: defaultDelayMs,
      getSave: (): GenUiSaveHandler | undefined => saveFn,
      isOnline: (): boolean => online,
      canSave: (): boolean => canSaveFn(),
    };

    let existing = cards.get(options.key);
    const isExisting = existing !== undefined;
    if (existing === undefined) {
      const cloned = cloneGenUiState(options.initialState);
      const json = stableStateJson(cloned);
      const terminal = isTerminalStatus(options.status);
      existing = {
        key: options.key,
        draftState: cloned,
        draftJson: json,
        lastRemoteState: cloneGenUiState(cloned),
        lastRemoteJson: json,
        status: options.status,
        localGeneration: 0,
        dirtyKeys: new Set<string>(),
        pendingSave: null,
        owedSave: false,
        timer: undefined,
        queue: Promise.resolve(),
        inFlightSaves: [],
        unackedSaves: [],
        inTerminalAction: false,
        terminalSettled: terminal,
        cleared: false,
        epoch: 0,
        attachedCount: 0,
        listeners: new Map<number, GenUiDraftListener>(),
        handles: new Map<number, SessionHandle>(),
      };
      cards.set(options.key, existing);
    }

    const record: CardRecord = existing;

    function syncRemote(remoteState: GenUiStateMap, status: GenUiStatus): GenUiStateMap | null {
      if (record.cleared) return null;
      // Never allow a late pre-submit or non-terminal packet to reopen or revert a settled card.
      if (record.terminalSettled && !isTerminalStatus(status)) {
        return null;
      }

      record.status = status;
      if (isTerminalStatus(status)) {
        record.terminalSettled = true;
        record.epoch++;
        clearTimer(record);
        record.pendingSave = null;
        record.owedSave = false;
        record.dirtyKeys.clear();
        record.unackedSaves.length = 0;
      }
      const nextRemoteState = cloneGenUiState(remoteState);
      const remoteJson = stableStateJson(nextRemoteState);

      if (record.terminalSettled) {
        const prevDraftJson = record.draftJson;
        record.lastRemoteState = nextRemoteState;
        record.lastRemoteJson = remoteJson;
        if (remoteJson === prevDraftJson) return null;
        record.draftState = cloneGenUiState(nextRemoteState);
        record.draftJson = remoteJson;
        notifyListeners(record);
        return cloneGenUiState(record.draftState);
      }

      if (remoteJson === record.lastRemoteJson) {
        return null;
      }

      const prevRemoteState = record.lastRemoteState;
      const prevDraftJson = record.draftJson;
      record.lastRemoteState = nextRemoteState;
      record.lastRemoteJson = remoteJson;

      // 1. Absorb FIFO echoes of our own earlier local saves without clobbering newer edits.
      const echoIndex = record.unackedSaves.findIndex((item: UnackedSave): boolean => item.json === remoteJson);
      if (echoIndex >= 0) {
        const matched = record.unackedSaves[echoIndex];
        record.unackedSaves.splice(0, echoIndex + 1);
        if (matched.generation >= record.localGeneration && record.pendingSave === null && !record.owedSave) {
          record.dirtyKeys.clear();
        }
        return null;
      }

      // 2. Genuine external update (another device or agent patchState).
      const hasUnsyncedLocal =
        record.pendingSave !== null ||
        record.inFlightSaves.length > 0 ||
        record.owedSave ||
        (record.dirtyKeys.size > 0 && record.unackedSaves.length > 0);

      if (!hasUnsyncedLocal) {
        record.dirtyKeys.clear();
        record.unackedSaves.length = 0;
        record.owedSave = false;
        record.draftState = cloneGenUiState(nextRemoteState);
        record.draftJson = remoteJson;
        if (remoteJson === prevDraftJson) return null;
        notifyListeners(record);
        return cloneGenUiState(record.draftState);
      }

      // Merge remote update with local dirty fields: keep fields whose remote value still
      // matches our prior baseline or one of our own unacked saves, and accept remote changes
      // on untouched or independently overwritten fields.
      const merged = cloneGenUiState(nextRemoteState);
      let preservedLocalKey = false;
      const dirtyList = Array.from(record.dirtyKeys);
      for (let i = 0; i < dirtyList.length; i++) {
        const key = dirtyList[i];
        const remoteValJson = stableValueJson(nextRemoteState[key]);
        const sameAsPrevRemote = remoteValJson === stableValueJson(prevRemoteState[key]);
        const sameAsOwnSave = record.unackedSaves.some(
          (saved: UnackedSave): boolean => stableValueJson(saved.state[key]) === remoteValJson,
        );
        if (sameAsPrevRemote || sameAsOwnSave) {
          if (record.draftState[key] !== undefined) {
            merged[key] = cloneGenUiValue(record.draftState[key]);
          } else {
            delete merged[key];
          }
          if (stableValueJson(merged[key]) !== remoteValJson) {
            preservedLocalKey = true;
          } else {
            record.dirtyKeys.delete(key);
          }
        } else {
          record.dirtyKeys.delete(key);
        }
      }

      const mergedJson = stableStateJson(merged);
      record.draftState = merged;
      record.draftJson = mergedJson;

      if (!preservedLocalKey && mergedJson === remoteJson) {
        clearTimer(record);
        record.pendingSave = null;
        record.owedSave = false;
        if (record.inFlightSaves.length === 0) {
          record.unackedSaves.length = 0;
        }
      } else if (record.pendingSave !== null) {
        record.pendingSave = {
          state: cloneGenUiState(merged),
          generation: record.pendingSave.generation,
        };
      } else if (preservedLocalKey) {
        record.localGeneration++;
        record.owedSave = true;
        if (anyOnline(record, handle) && pickHandle(record, handle)?.getSave() !== undefined) {
          record.pendingSave = {
            state: cloneGenUiState(merged),
            generation: record.localGeneration,
          };
          armTimer(record, defaultDelayMs, handle);
        }
      } else if (record.inFlightSaves.length === 0 && record.dirtyKeys.size === 0) {
        record.unackedSaves.length = 0;
        record.owedSave = false;
      }

      if (mergedJson === prevDraftJson) return null;
      notifyListeners(record);
      return cloneGenUiState(merged);
    }

    if (isExisting) {
      syncRemote(options.initialState, options.status);
    }

    function commitLocalEdit(
      nextState: GenUiStateMap,
      changedKeys: string[] | null,
      delayMs: number,
      immediate: boolean,
    ): GenUiStateMap | null {
      if (record.cleared || record.inTerminalAction || record.terminalSettled || isTerminalStatus(record.status)) {
        return null;
      }
      const cleanNext = cloneGenUiState(nextState);
      const nextJson = stableStateJson(cleanNext);
      if (nextJson === record.draftJson) {
        if (immediate && record.owedSave && canFlushNow(record, handle)) {
          void dispatchFlush(record, true, handle);
        }
        return null;
      }

      if (changedKeys !== null) {
        for (let i = 0; i < changedKeys.length; i++) {
          record.dirtyKeys.add(changedKeys[i]);
        }
      } else {
        diffDirtyKeys(record.draftState, cleanNext, record.dirtyKeys);
      }

      record.localGeneration++;
      record.draftState = cleanNext;
      record.draftJson = nextJson;
      record.owedSave = true;
      touchRecord(record);
      evictOverflow();
      notifyListeners(record);

      if (immediate) {
        clearTimer(record);
        record.pendingSave = null;
        if (anyOnline(record, handle) && pickHandle(record, handle)?.getSave() !== undefined) {
          void dispatchFlush(record, true, handle);
        }
      } else if (pickHandle(record, handle)?.getSave() !== undefined) {
        record.pendingSave = {
          state: cloneGenUiState(cleanNext),
          generation: record.localGeneration,
        };
        if (anyOnline(record, handle)) {
          armTimer(record, delayMs, handle);
        }
      }
      return cloneGenUiState(cleanNext);
    }

    function editField(key: string, value: GenUiStateScalar): GenUiStateMap | null {
      const next = cloneGenUiState(record.draftState);
      next[key] = cloneGenUiValue(value);
      return commitLocalEdit(next, [key], defaultDelayMs, false);
    }

    function replaceState(nextState: GenUiStateMap, delayMs?: number): GenUiStateMap | null {
      return commitLocalEdit(nextState, null, delayMs ?? defaultDelayMs, false);
    }

    function resetState(initialState: GenUiStateMap): GenUiStateMap | null {
      return commitLocalEdit(initialState, null, defaultDelayMs, true);
    }

    function flushIfScheduled(): Promise<void> {
      return dispatchFlush(record, false, handle);
    }

    function flushIfOwed(): Promise<void> {
      if (record.timer !== undefined || record.inFlightSaves.length > 0) {
        return record.inFlightSaves.length > 0 ? record.queue : Promise.resolve();
      }
      return dispatchFlush(record, true, handle);
    }

    function flushPendingOrOwed(): Promise<void> {
      return dispatchFlush(record, true, handle);
    }

    function setOnline(nextOnline: boolean, flushOwed: boolean = true): void {
      online = nextOnline;
      if (
        flushOwed &&
        !record.cleared &&
        !record.inTerminalAction &&
        nextOnline &&
        attached &&
        record.owedSave &&
        record.timer === undefined &&
        record.inFlightSaves.length === 0
      ) {
        void dispatchFlush(record, true, handle);
      }
    }

    function commitState<T>(action: (state: GenUiStateMap) => Promise<T> | T): Promise<T> {
      clearTimer(record);
      const hadPendingBefore = record.pendingSave !== null;
      record.pendingSave = null;
      record.epoch++;

      const taskId = ++nextTaskId;
      const waitPrior = record.inFlightSaves.length > 0;
      const initialSnapshot = cloneGenUiState(record.draftState);
      const inFlightEntry: InFlightSave = {
        id: taskId,
        generation: record.localGeneration,
        state: initialSnapshot,
        json: stableStateJson(initialSnapshot),
      };
      record.inFlightSaves.push(inFlightEntry);

      const executeCommit = async (): Promise<T> => {
        clearTimer(record);
        const hadPendingDuring = record.pendingSave !== null;
        record.pendingSave = null;
        const commitGeneration = record.localGeneration;
        const snapshot = cloneGenUiState(record.draftState);
        const snapshotJson = stableStateJson(snapshot);
        inFlightEntry.generation = commitGeneration;
        inFlightEntry.state = snapshot;
        inFlightEntry.json = snapshotJson;

        const needsSync =
          !record.inTerminalAction &&
          !record.terminalSettled &&
          !isTerminalStatus(record.status) &&
          (hadPendingBefore || hadPendingDuring || record.owedSave || snapshotJson !== record.lastRemoteJson);

        if (needsSync) {
          record.unackedSaves.push({
            generation: commitGeneration,
            state: snapshot,
            json: snapshotJson,
          });
          if (record.unackedSaves.length > MAX_UNACKED_SAVES) {
            record.unackedSaves.splice(0, record.unackedSaves.length - MAX_UNACKED_SAVES);
          }
        }
        try {
          const result = await action(cloneGenUiState(snapshot));
          if (needsSync && record.localGeneration === commitGeneration && record.pendingSave === null) {
            record.owedSave = false;
          }
          return result;
        } catch (err) {
          if (needsSync) {
            removeUnackedByGeneration(record, commitGeneration);
            if (
              !record.cleared &&
              record.localGeneration === commitGeneration &&
              record.pendingSave === null &&
              !record.inTerminalAction &&
              !record.terminalSettled &&
              !isTerminalStatus(record.status)
            ) {
              record.owedSave = true;
              if (anyOnline(record, handle) && pickHandle(record, handle)?.getSave() !== undefined) {
                record.pendingSave = {
                  state: cloneGenUiState(snapshot),
                  generation: commitGeneration,
                };
                armTimer(record, defaultDelayMs, handle);
              }
            }
          }
          throw err as Error;
        } finally {
          removeInFlight(record, taskId);
        }
      };

      const run: Promise<T> = waitPrior ? record.queue.then(executeCommit) : executeCommit();
      record.queue = run.then(
        (): void => {},
        (): void => {},
      );
      return run;
    }

    function beginTerminalAction(): void {
      if (record.cleared) return;
      record.epoch++;
      clearTimer(record);
      record.pendingSave = null;
      record.inTerminalAction = true;
    }

    function endTerminalAction(succeeded: boolean): void {
      if (record.cleared) return;
      record.inTerminalAction = false;
      if (succeeded) {
        record.terminalSettled = true;
        record.epoch++;
        clearTimer(record);
        record.pendingSave = null;
        record.owedSave = false;
        record.dirtyKeys.clear();
        record.unackedSaves.length = 0;
        if (record.attachedCount === 0) {
          cards.delete(record.key);
        }
        return;
      }
      if (record.terminalSettled || isTerminalStatus(record.status)) {
        if (record.attachedCount === 0) {
          cards.delete(record.key);
        }
        return;
      }
      if (record.draftJson !== record.lastRemoteJson && !hasInFlightCoveringLatest(record)) {
        record.owedSave = true;
        if (record.timer === undefined && anyOnline(record, handle) && pickHandle(record, handle)?.getSave() !== undefined) {
          void dispatchFlush(record, true, handle);
        }
      } else if (record.attachedCount === 0 && isRecordClean(record)) {
        cards.delete(record.key);
      }
    }

    function attach(): void {
      if (attached || record.cleared) return;
      attached = true;
      if (!cards.has(record.key)) {
        cards.set(record.key, record);
      }
      record.attachedCount++;
      record.handles.set(handleId, handle);
      if (changeListener !== undefined) {
        record.listeners.set(handleId, changeListener);
      }
      if (online && record.owedSave && record.timer === undefined && record.inFlightSaves.length === 0) {
        void dispatchFlush(record, true, handle);
      }
    }

    function dispose(flush: boolean = true): void {
      if (attached) {
        attached = false;
        record.attachedCount = Math.max(0, record.attachedCount - 1);
        record.handles.delete(handleId);
        record.listeners.delete(handleId);
      }
      if (record.cleared) return;
      if (record.attachedCount === 0) {
        if (flush) {
          void dispatchFlush(record, true, handle);
        } else {
          clearTimer(record);
          record.pendingSave = null;
        }
        if (record.terminalSettled || isRecordClean(record)) {
          cards.delete(record.key);
        } else {
          evictOverflow();
        }
      }
    }

    return {
      currentDraft: (): GenUiStateMap => cloneGenUiState(record.draftState),
      setSave: (nextSave?: GenUiSaveHandler): void => {
        saveFn = nextSave;
      },
      setOnline,
      editField,
      replaceState,
      resetState,
      syncRemote,
      flushIfScheduled,
      flushIfOwed,
      flushPendingOrOwed,
      commitState,
      beginTerminalAction,
      endTerminalAction,
      isTerminalSettled: (): boolean => record.terminalSettled,
      isCleared: (): boolean => record.cleared,
      attach,
      dispose,
    };
  }

  return { open, hasPendingOrInFlight, hasOwedSave, trackedCount, clearSession, clearHost, clearAll };
}

export const sharedGenUiStateCoordinator: GenUiStateCoordinator = createGenUiStateCoordinator();

export function clearGenUiDraftsForSession(sessionId: string): void {
  sharedGenUiStateCoordinator.clearSession(sessionId);
}

export function clearGenUiDraftsForHost(hostId: string): void {
  sharedGenUiStateCoordinator.clearHost(hostId);
}

export function clearAllGenUiDrafts(): void {
  sharedGenUiStateCoordinator.clearAll();
}
