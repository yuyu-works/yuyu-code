import { i18n } from '@kit.LocalizationKit';
import { routineOwedWait, routineRunTime, schedulesEqual } from '@yuyu/kit';
import type { ArtifactSummary, PermissionScope, Routine, RoutineOption, RoutineRun, RoutineSchedule, RoutineUpdatePatch } from '@yuyu/kit';
import { previewSchedule, routineZone, untilNext } from '../../../../../../yuyu_kit/src/main/ets/model/RoutineZone';
import { BackArrow } from '../../components/BackStep';
import { RoutineWhereRows } from '../../components/RoutineForm';
import type { RoutineWhereSelection } from '../../components/RoutineForm';
import { YuyuIcon } from '../../components/YuyuIcon';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import { showAppAlert } from '../../state/AppAlert';
import type { AppStore, HostEventUnsubscribe } from '../../state/AppStore';
import type { HostWireEvent } from '../../state/LiveSessions';
import {
  canGrantRoutineAccess, executeRoutineFullAccessGrant, hasRoutineFullAccess, matchesRoutineGrantContext,
  matchesRoutineGrantTarget, matchesRoutineScopeContext, matchesRoutineScopeTarget, shouldShowRoutineFullAccess,
  standaloneRoutinePermissionMode, supportsRoutineFullAccess,
} from '../../state/RoutineProtocol';
import type { RoutineFullAccessGrantOutcome } from '../../state/RoutineProtocol';
import { securityLock } from '../../state/SecurityLockStore';
import { withAlpha } from '../../theme/PullColors';
import type { ThemePalette } from '../../theme/Palette';
import { routineCopy, routineDeleteSessionsNote, routineDeleteTitle } from '../../theme/RoutineStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { yuyuRoutineText } from '../YuyuRoutineText';
import { performRoutineAction, routineChanged, routineRepairDraftOptions, routineRevision } from './YuyuRoutineActions';
import { RoutineCardAvatar, routineAgentLabel, routineLargeText } from './YuyuRoutineCardParts';
import { RoutineCardSize, routineCardWords, routineWaitTitle } from './YuyuRoutineCards';
import { routineElapsed, routineUnread } from './YuyuRoutineCardsModel';
import { YuyuRoutineLevelSheet } from './YuyuRoutineLevelSheet';
import type { RoutineLevel } from './YuyuRoutineLevelSheet';
import { YuyuRoutineResults } from './YuyuRoutineResults';
import { DetailSwitch, projectTitle, resolvedRoutineRunAgent, YuyuRoutineSettings } from './YuyuRoutineSettings';
import { RoutineSheetHeader, scheduleLine, YuyuRoutineTimeSheet, zoneClock, zoneDay, zoneOffset } from './YuyuRoutineTimeSheet';
import { minTouchRegion } from '../../theme/TouchRegion';

const CLOCK_RUN = /(?:(?:上午|下午|凌晨|中午|傍晚|晚上)[ \u00A0]*)?\d{1,2}:\d{2}(?:[ \u00A0]*(?:AM|PM|am|pm))?/g;

export function keepClock(text: string): string {
  return text.replace(CLOCK_RUN, (part: string): string => {
    let out = '';
    for (let i = 0; i < part.length; i++) {
      const ch = part[i];
      const isSpace = ch === ' ' || ch === '\u00A0';
      if (i > 0 && !isSpace && part[i - 1] !== ' ' && part[i - 1] !== '\u00A0') out += '\u2060';
      out += isSpace ? '\u00A0' : ch;
    }
    return out;
  });
}

function sameSchedule(a: RoutineSchedule, b: RoutineSchedule): boolean {
  return schedulesEqual(a, b) && routineZone(a) === routineZone(b);
}

interface SavingPrompt {
  text: string;
  result: Promise<boolean>;
}

interface RoutineEdits {
  saving?: SavingPrompt;
  base?: Routine;
  prompt?: string;
  promptError?: string;
  nameBase?: string;
  name?: string;
}

// The compact shell unmounts a covered page. Keep only unsaved edits, scoped to the signed-in owner.
const edits = new Map<string, RoutineEdits>();
let editOwner = '';

@Component
export struct YuyuRoutineCardPage {
  @ObjectLink @Watch('routineListChanged') store: AppStore;
  @Prop hostId: string = '';
  @Prop routineId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onRepair: (hostId: string, projectPath: string | null) => void = () => {};
  onDuplicate: (routine: Routine) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenArtifact: (art: ArtifactSummary) => void = () => {};

  @State private editingPrompt: string = '';
  @State private promptError: string = '';
  @State private grantRevision: number = 0;
  @State private savingScope: boolean = false;
  @State private errorText: string = '';
  @State private editor: string = '';
  @State private name: string = '';
  @State private settings: boolean = false;
  @State private compact: boolean = false;
  @State private now: number = Date.now();
  @State private hour24: boolean = true;
  @State private hostZone: string = '';
  @State private fresh: number = 0;
  @State private historyRevision: number = 0;
  @State private switchVersion: number = 0;
  @State private refreshing: boolean = false;
  @State private writing: boolean = false;
  @State private stopping: boolean = false;
  @State private showTime: boolean = false;
  @State private showLevel: boolean = false;
  @State private sheetTarget: Routine | undefined = undefined;
  @State private sheetZone: string = '';
  @State private sheetRevision: number = 0;
  private promptBase: Routine | undefined = undefined;
  @State private promptEdited: boolean = false;
  private promptSave: Promise<boolean> | undefined = undefined;
  private promptRevision: number = 0;
  private routineRows: Routine[] = [];
  private unsubEvents: HostEventUnsubscribe | null = null;
  private offConnection: (() => void) | undefined = undefined;
  private timer: number = -1;
  private draftOwner: string = '';
  private draftId: string = '';
  private draft: RoutineEdits = {};
  @State private queuedWeb: boolean | undefined = undefined;
  private scopeRevision: number = -1;
  private lastUnread: number | undefined = undefined;
  private scroll: Scroller = new Scroller();

  aboutToAppear(): void {
    const owner = JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, this.store.workflowOwner()]);
    if (owner !== editOwner) {
      edits.clear();
      editOwner = owner;
    }
    this.draftOwner = owner;
    this.syncPrompt();
    this.hour24 = i18n.System.is24HourClock();
    this.timer = setInterval((): void => { this.now = Date.now(); }, 30000);
    this.unsubEvents = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id !== this.hostId) return;
      if (event.type === 'routine.changed') this.syncPrompt();
    });
    this.offConnection = this.store.onHostConnectionChange((id: string): void => {
      if (id !== this.hostId) return;
      this.grantRevision++;
      this.historyRevision++;
      if (this.hostOnline()) void this.reloadAll();
    });
    if (this.hostOnline()) {
      void this.store.refreshArtifacts(this.hostId);
      if (!this.routine() || !this.hostZone) void this.reloadAll();
    }
  }

  aboutToDisappear(): void {
    this.rememberEdits();
    if (this.promptEdited && !this.promptError && !securityLock.snapshot().locked) void this.flushPromptIfNeeded();
    this.unsubEvents?.();
    this.unsubEvents = null;
    this.offConnection?.();
    clearInterval(this.timer);
  }

  private routine(): Routine | undefined {
    return this.store.routineFor(this.hostId, this.routineId);
  }

  private routineListChanged(): void {
    if (this.routineRows !== this.store.routines) this.syncPrompt();
  }

  // On a cold deep link the first routine list may arrive after the page.
  private bindDraft(rt: Routine): void {
    if (this.draftId || !this.draftOwner || this.draftOwner !== editOwner) return;
    this.draftId = JSON.stringify([this.draftOwner, this.hostId, this.routineId, rt.createdAt]);
    const pending = edits.get(this.draftId);
    if (pending) {
      if (this.draft.name === undefined) {
        this.draft.nameBase = pending.nameBase;
        this.draft.name = pending.name;
        if (this.editor === 'name') this.name = pending.name ?? rt.name;
      }
      if (!this.promptEdited && pending.prompt !== undefined) {
        this.promptBase = pending.base;
        this.editingPrompt = pending.prompt;
        this.promptEdited = true;
        this.promptError = pending.promptError ?? '';
        if (pending.saving) {
          this.draft.saving = pending.saving;
          this.promptSave = this.followPromptSave(pending.saving);
        }
      }
      edits.set(this.draftId, this.draft);
    }
    this.rememberEdits();
  }

  private rememberEdits(): void {
    if (!this.draftId || this.draftOwner !== editOwner ||
      (this.unsubEvents === null && edits.get(this.draftId) !== this.draft)) return;
    this.draft.prompt = this.promptEdited ? this.editingPrompt : undefined;
    this.draft.promptError = this.promptEdited ? this.promptError : undefined;
    this.draft.base = this.promptEdited ? this.promptBase : undefined;
    if (this.promptEdited || this.draft.name !== undefined) edits.set(this.draftId, this.draft);
    else edits.delete(this.draftId);
  }

  // Mirror RoutinePage.setPromptBase and syncPrompt. A refresh must not replace an edited prompt.
  private setPromptBase(rt: Routine | undefined): void {
    if (this.promptBase !== rt && (!this.promptBase || !matchesRoutineScopeTarget(this.promptBase, rt))) {
      this.grantRevision++;
    }
    this.promptBase = rt;
  }

  private setHostZone(zone: string): void {
    this.hostZone = zone;
    if (this.showTime) this.sheetZone = zone;
  }

  private syncPrompt(): void {
    this.routineRows = this.store.routines;
    const rt = this.routine();
    if (rt) {
      this.bindDraft(rt);
      if (rt.hostTimeZone) this.setHostZone(rt.hostTimeZone);
      // The run event can arrive before its unread count. A mark-seen update must not trigger another read.
      const unread = routineUnread(rt);
      if (this.lastUnread === undefined) this.fresh = unread;
      else if (unread > this.lastUnread) this.historyRevision++;
      this.lastUnread = unread;
      if (this.editor === 'name' && this.draft.name === undefined) {
        this.name = rt.name;
        this.sheetTarget = rt;
      }
    }
    if (this.promptEdited) {
      const saving = this.draft.saving;
      if (rt && this.promptBase && rt.createdAt === this.promptBase.createdAt &&
        (rt.prompt === saving?.text ||
          (rt.prompt === this.editingPrompt && (!saving || rt.prompt !== this.promptBase.prompt)))) {
        this.setPromptBase(rt);
        this.promptEdited = this.editingPrompt !== rt.prompt;
        this.promptError = '';
        this.rememberEdits();
      } else if (!this.promptSave && rt && rt.prompt !== this.promptBase?.prompt) {
        this.promptError = yuyuRoutineText(this.lang).promptConflict;
      }
      return;
    }
    this.setPromptBase(rt);
    this.editingPrompt = rt?.prompt ?? '';
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private async reloadAll(): Promise<void> {
    if (this.refreshing || !this.hostOnline()) return;
    this.refreshing = true;
    try {
      await this.store.refreshRoutines(this.hostId);
      this.syncPrompt();
      this.errorText = this.store.routinesErrorByHost[this.hostId] ?? '';
      if (!this.errorText && this.routine()) this.setHostZone(this.routine()!.hostTimeZone ?? '');
      this.historyRevision++;
    } finally {
      this.refreshing = false;
    }
  }

  // Same checks and order as RoutinePage.requestFullAccess, changeScope and saveScope.
  private supportsFullAccess(rt: Routine): boolean {
    return this.hostOnline() && supportsRoutineFullAccess(rt, this.store.hostWelcomeFeatures(this.hostId));
  }

  private showFullAccess(rt: Routine): boolean {
    return shouldShowRoutineFullAccess(rt, this.hostOnline(), this.store.hostWelcomeFeatures(this.hostId));
  }

  private reviewChanges(): void {
    this.switchVersion++;
    this.syncPrompt();
    const message = this.promptError || yuyuRoutineText(this.lang).routineChangedReconfirm;
    this.errorText = message;
    this.store.showToast(message, '', undefined, 'alert');
  }

  private async requestFullAccess(revision: number): Promise<void> {
    if (this.unsubEvents === null || this.savingScope) return;
    if (revision !== this.grantRevision) {
      this.reviewChanges();
      return;
    }
    const shown = this.promptBase;
    if (!shown || shown.botFullAccess === true ||
      shown.scope.level !== 'commands' || !this.supportsFullAccess(shown)) return;
    const hostId = this.hostId;
    const generation = this.store.hostConnectionGeneration(hostId);
    if (this.promptError) {
      this.store.showToast(this.promptError, '', undefined, 'alert');
      return;
    }
    if (this.promptEdited || this.promptSave) {
      const prompt = this.editingPrompt;
      this.savingScope = true;
      try {
        if (!await this.flushPromptIfNeeded() || this.unsubEvents === null || this.hostId !== hostId ||
          this.store.hostConnectionGeneration(hostId) !== generation) return;
      } finally {
        this.savingScope = false;
      }
      const saved = this.promptBase;
      if (!saved || saved.prompt !== prompt || !matchesRoutineGrantContext(shown, saved)) {
        this.reviewChanges();
        return;
      }
    }
    const rt = this.routine();
    if (rt === undefined || rt.botFullAccess === true || !this.supportsFullAccess(rt) ||
      rt.scope.level !== 'commands') return;
    if (this.promptEdited || !this.promptBase || this.editingPrompt !== rt.prompt ||
      !matchesRoutineGrantTarget(this.promptBase, rt)) {
      this.reviewChanges();
      return;
    }
    const copy = routineCopy(this.lang);
    const fullCopy = yuyuRoutineText(this.lang);
    const confirmedRevision = this.grantRevision;
    showAppAlert(this.getUIContext(), {
      title: fullCopy.fullAccessQuestion,
      message: fullCopy.fullAccessConfirmMessage,
      primaryButton: { value: copy.cancel, action: (): void => {} },
      secondaryButton: {
        value: fullCopy.allowFullAccess,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.saveScope(rt, rt.scope, true, generation); },
      },
    }, (): boolean => this.unsubEvents !== null && this.hostId === hostId && this.routine()?.id === rt.id,
      (): void => { void this.requestFullAccess(confirmedRevision); });
  }

  private changeScope(revision: number, scope: PermissionScope, revoke?: boolean, clearPreset?: boolean): void {
    if (this.unsubEvents === null || this.savingScope) return;
    const shown = this.promptBase;
    if (revision !== this.grantRevision || !shown) {
      this.reviewChanges();
      return;
    }
    void this.saveScope(
      shown, scope, revoke ? false : undefined, this.store.hostConnectionGeneration(shown.hostId), clearPreset === true,
    );
  }

  private async saveScope(
    target: Routine, scope: PermissionScope, full: boolean | undefined, generation: number, clearPreset: boolean = false,
  ): Promise<void> {
    if (this.savingScope || !this.hostOnline() || this.unsubEvents === null) return;
    const revision = this.grantRevision;
    const ready = (): boolean => this.unsubEvents !== null && !this.promptEdited && this.hostOnline() &&
      this.hostId === target.hostId && this.routineId === target.id &&
      this.store.hostConnectionGeneration(this.hostId) === generation;
    const scopeCurrent = (): boolean => ready() && revision === this.grantRevision && !this.promptSave &&
      !this.promptError && this.editingPrompt === target.prompt && matchesRoutineScopeTarget(target, this.routine());
    let receipt: Routine | undefined = undefined;
    this.scopeRevision = full === true ? -1 : revision;
    if (scope.web !== target.scope.web) this.queuedWeb = scope.web;
    this.savingScope = true;
    try {
      if (full === true) {
        const fullCopy = yuyuRoutineText(this.lang);
        const current = (): boolean => ready() && this.editingPrompt === target.prompt &&
          canGrantRoutineAccess(target, this.routine(), this.store.hostWelcomeFeatures(this.hostId));
        let cancelled = false;
        const outcome: RoutineFullAccessGrantOutcome = await executeRoutineFullAccessGrant(target, {
          isReady: ready,
          currentRoutine: (): Routine | undefined => this.routine(),
          features: (): string[] => this.store.hostWelcomeFeatures(this.hostId),
          verify: async (): Promise<boolean> => {
            const confirmed = await securityLock.confirmRoutineFullAccess(fullCopy.allowFullAccess);
            cancelled = !confirmed;
            return confirmed;
          },
          fetchFresh: (): Promise<Routine | undefined> => this.store.fetchFreshRoutine(target.hostId, target.id, ready),
          submit: async (patch: RoutineUpdatePatch): Promise<void> => {
            this.errorText = '';
            const saved = await this.store.updateRoutine(target.hostId, target.id, patch, current);
            if (saved.hostId !== target.hostId || saved.id !== target.id || !hasRoutineFullAccess(saved) ||
              !matchesRoutineScopeTarget(saved, this.routine())) this.reviewChanges();
          },
        });
        if (outcome === 'target_changed') this.reviewChanges();
        if (outcome === 'aborted' && !cancelled && this.unsubEvents !== null) this.fail(fullCopy.routineChangedReconfirm);
        return;
      }
      const fresh = scopeCurrent() ? await this.store.fetchFreshRoutine(target.hostId, target.id, scopeCurrent) : undefined;
      if (this.unsubEvents === null) return;
      if (!scopeCurrent() || !matchesRoutineScopeTarget(target, fresh)) {
        this.reviewChanges();
        return;
      }
      const patch: RoutineUpdatePatch = { scope };
      if (full !== undefined && this.supportsFullAccess(target)) patch.botFullAccess = full;
      if (clearPreset && standaloneRoutinePermissionMode(target) !== undefined) patch.clearPermissionMode = true;
      this.errorText = '';
      const saved = await this.store.updateRoutine(target.hostId, target.id, patch, scopeCurrent);
      if (saved.hostId !== target.hostId || saved.id !== target.id || !matchesRoutineScopeTarget(saved, this.routine()) ||
        saved.scope.level !== scope.level || saved.scope.web !== scope.web ||
        (patch.botFullAccess === false && saved.botFullAccess === true) ||
        (patch.clearPermissionMode === true && standaloneRoutinePermissionMode(saved) !== undefined)) {
        this.reviewChanges();
        return;
      }
      receipt = saved;
    } catch (e) {
      if (full !== true && this.unsubEvents !== null && !scopeCurrent()) this.reviewChanges();
      else this.fail((e as Error).message);
    } finally {
      const web = this.queuedWeb;
      this.queuedWeb = undefined;
      this.scopeRevision = -1;
      this.savingScope = false;
      this.switchVersion++;
      if (web !== undefined && receipt && ready() && receipt.prompt === target.prompt &&
        receipt.botId === target.botId && receipt.projectPath === target.projectPath && receipt.agentId === target.agentId &&
        matchesRoutineScopeTarget(receipt, this.routine())) {
        this.syncPrompt();
        if (web !== receipt.scope.web) this.changeWeb(this.grantRevision, web);
      } else if (web !== undefined && !this.errorText) this.reviewChanges();
    }
  }

  // A new page may own the draft before the previous page receives its write receipt.
  private async followPromptSave(saving: SavingPrompt): Promise<boolean> {
    try {
      const saved = await saving.result;
      this.promptSave = undefined;
      this.syncPrompt();
      if (!saved && this.promptEdited && !this.promptError) this.promptError = yuyuRoutineText(this.lang).promptNotSaved;
      return saved;
    } finally {
      this.draft.saving = undefined;
      this.promptSave = undefined;
      this.rememberEdits();
    }
  }

  // Only an explicit check can follow an earlier write with one more save.
  private async confirmPrompt(): Promise<boolean> {
    const saving = this.draft.saving;
    const pending = this.promptSave;
    if (!pending || !saving || saving.text === this.editingPrompt) return this.flushPromptIfNeeded();
    const original = this.promptBase;
    const revision = this.promptRevision;
    const prompt = this.editingPrompt;
    const generation = this.store.hostConnectionGeneration(this.hostId);
    const current = (): boolean => this.unsubEvents !== null && this.editor === 'prompt' &&
      this.draftOwner === editOwner && this.promptRevision === revision && this.editingPrompt === prompt &&
      this.store.hostConnectionGeneration(this.hostId) === generation;
    if (!await pending || !current() || this.promptError) return false;
    const base = this.promptBase;
    if (!original || !base || base.prompt !== saving.text || base.createdAt !== original.createdAt ||
      !matchesRoutineScopeContext(original, base) || !matchesRoutineScopeTarget(base, this.routine())) {
      this.promptError = yuyuRoutineText(this.lang).routineChangedReconfirm;
      this.rememberEdits();
      return false;
    }
    return this.flushPromptIfNeeded(current);
  }

  // The receipt confirms one text. A caller leaving the editor also needs all later edits saved.
  private async flushPromptIfNeeded(checked?: () => boolean): Promise<boolean> {
    if (this.promptSave) return await this.promptSave && !this.promptEdited;
    if (!this.promptEdited) return true;
    // A previous empty list may have evicted the row. The draft can identify it for a retry, never authorize a write.
    const rt = this.routine() ?? this.promptBase;
    if (!rt || !this.hostOnline()) {
      this.promptError = routineCopy(this.lang).offlineNote;
      return false;
    }
    if (!this.promptBase || rt.createdAt !== this.promptBase.createdAt || rt.prompt !== this.promptBase.prompt) {
      this.promptError = yuyuRoutineText(this.lang).promptConflict;
      return false;
    }
    if (!this.editingPrompt.trim()) {
      this.promptError = yuyuRoutineText(this.lang).promptRequired;
      return false;
    }
    this.promptError = '';
    this.promptSave = this.savePrompt(rt, this.editingPrompt, checked);
    this.draft.saving = { text: this.editingPrompt, result: this.promptSave };
    this.rememberEdits();
    try {
      return await this.promptSave && !this.promptEdited;
    } finally {
      this.draft.saving = undefined;
      this.promptSave = undefined;
      this.rememberEdits();
    }
  }

  private async savePrompt(base: Routine, prompt: string, checked?: () => boolean): Promise<boolean> {
    const generation = this.store.hostConnectionGeneration(base.hostId);
    let target = this.routine();
    const current = (): boolean => {
      if ((checked && !checked()) || this.hostId !== base.hostId || this.routineId !== base.id || !this.hostOnline() ||
        this.store.hostConnectionGeneration(base.hostId) !== generation) return false;
      const rt = this.routine();
      if (!target) return !rt;
      return !!rt && rt.createdAt === base.createdAt && rt.prompt === target.prompt && rt.updatedAt === target.updatedAt;
    };
    // Reconnecting can leave a cached list in place. Only the host can confirm the draft's original text.
    let fresh: Routine | undefined = undefined;
    let timer = -1;
    let expired = false;
    let cancel: (() => void) | undefined;
    try {
      const read = this.store.fetchFreshRoutine(base.hostId, base.id, (): boolean => !expired && current(),
        (stop: () => void): void => { cancel = stop; });
      const deadline = new Promise<Routine | undefined>(resolve => {
        timer = setTimeout((): void => {
          // Invalidate the list before cancellation, even if the transport never settles the call.
          expired = true;
          resolve(undefined);
        }, 15000);
      });
      fresh = await Promise.race([read, deadline]);
      if (expired) cancel?.();
    } catch {
      this.promptError = yuyuRoutineText(this.lang).promptNotSaved;
      return false;
    } finally {
      clearTimeout(timer);
    }
    if (expired || !fresh || !this.hostOnline() || this.store.hostConnectionGeneration(base.hostId) !== generation) {
      this.promptError = yuyuRoutineText(this.lang).promptNotSaved;
      return false;
    }
    target = fresh;
    if (fresh.hostId !== base.hostId || fresh.id !== base.id || fresh.createdAt !== base.createdAt ||
      !current() || (checked && !matchesRoutineScopeContext(base, fresh)) ||
      (fresh.prompt !== base.prompt && fresh.prompt !== prompt)) {
      this.promptError = yuyuRoutineText(this.lang).promptConflict;
      return false;
    }
    try {
      const saved = fresh.prompt === prompt ? fresh :
        await this.store.updateRoutine(fresh.hostId, fresh.id, { prompt }, current);
      const latest = this.routine();
      if (!latest || saved.hostId !== base.hostId || saved.id !== base.id || saved.prompt !== prompt ||
        saved.createdAt !== base.createdAt || latest.createdAt !== base.createdAt ||
        latest.prompt !== prompt || latest.updatedAt !== saved.updatedAt ||
        this.store.hostConnectionGeneration(base.hostId) !== generation) {
        this.promptError = yuyuRoutineText(this.lang).promptConflict;
        return false;
      }
      this.setPromptBase(saved);
      this.promptEdited = this.editingPrompt !== prompt;
      return true;
    } catch (e) {
      this.promptError = (e as Error).message || yuyuRoutineText(this.lang).promptNotSaved;
      return false;
    }
  }

  private changeWeb(revision: number, web: boolean): void {
    const shown = this.promptBase;
    if (!shown || shown.unknownScope || !this.hostOnline() || this.unsubEvents === null) return;
    if (this.savingScope && this.scopeRevision === revision && revision === this.grantRevision &&
      !this.promptEdited && !this.promptError && !this.promptSave && matchesRoutineScopeTarget(shown, this.routine())) {
      // Only queue the intent. Merge it into the acknowledged level, then recheck on the host.
      this.queuedWeb = web;
      return;
    }
    if (this.savingScope) {
      this.reviewChanges();
      return;
    }
    this.changeScope(revision, { level: shown.scope.level, web });
  }

  private applyLevel(value: RoutineLevel): void {
    if (!this.showLevel || this.savingScope || !this.hostOnline()) return;
    const target = this.sheetTarget;
    this.showLevel = false;
    if (value === 'preset') {
      return;
    }
    if (!target || this.sheetRevision !== this.grantRevision || !matchesRoutineScopeTarget(target, this.routine())) {
      this.reviewChanges();
      return;
    }
    if (value === 'full') {
      if (!hasRoutineFullAccess(target)) void this.requestFullAccess(this.sheetRevision);
    } else {
      const hasPreset = standaloneRoutinePermissionMode(target) !== undefined;
      if (target.unknownScope || value !== target.scope.level || hasRoutineFullAccess(target) || hasPreset) {
        this.changeScope(
          this.sheetRevision,
          { level: value, web: target.scope.web },
          this.showFullAccess(target),
          hasPreset,
        );
      }
    }
  }

  private fail(reason: string): void {
    this.errorText = reason || (this.lang === 'zh-CN' ? '未能保存，请重试。' : 'Couldn’t save. Try again.');
    this.store.showToast(this.errorText, '', undefined, 'alert');
  }

  private async patch(target: Routine, patch: RoutineUpdatePatch): Promise<boolean> {
    if (this.writing || this.savingScope || !this.hostOnline()) {
      this.fail(!this.hostOnline() ? routineCopy(this.lang).offlineNote : routineChanged(this.lang));
      return false;
    }
    const generation = this.store.hostConnectionGeneration(target.hostId);
    const checkedZone = this.sheetZone;
    const current = (): boolean => {
      const rt = this.routine();
      return this.unsubEvents !== null && this.hostOnline() &&
        generation === this.store.hostConnectionGeneration(target.hostId) && matchesRoutineScopeTarget(target, rt) &&
        (!patch.schedule || (!!rt && sameSchedule(target.trigger.schedule, rt.trigger.schedule) &&
          routineZone(patch.schedule, checkedZone) === routineZone(patch.schedule, this.sheetZone)));
    };
    this.writing = true;
    this.errorText = '';
    try {
      if (!current()) {
        this.reviewChanges();
        return false;
      }
      const fresh = await this.store.fetchFreshRoutine(target.hostId, target.id, current);
      if (patch.schedule && fresh && matchesRoutineScopeTarget(target, fresh)) this.setHostZone(fresh.hostTimeZone ?? '');
      if (!current() || !matchesRoutineScopeTarget(target, fresh) || !fresh || fresh.name !== target.name ||
        (patch.schedule && !sameSchedule(target.trigger.schedule, fresh.trigger.schedule))) {
        this.reviewChanges();
        return false;
      }
      const saved = await this.store.updateRoutine(target.hostId, target.id, patch, current);
      if (saved.id !== target.id || saved.hostId !== target.hostId ||
        generation !== this.store.hostConnectionGeneration(target.hostId) || saved.updatedAt !== this.routine()?.updatedAt ||
        (patch.name !== undefined && saved.name !== patch.name) ||
        (patch.agentId !== undefined && saved.agentId !== patch.agentId) ||
        (patch.projectPathSet && (saved.projectPath ?? null) !== patch.projectPath) ||
        (patch.options && (patch.options.length !== saved.options.length ||
          patch.options.some(wanted => !saved.options.some(got => got.id === wanted.id && got.value === wanted.value)))) ||
        (patch.schedule && !sameSchedule(saved.trigger.schedule, patch.schedule)) ||
        (patch.timeLimitMinutes !== undefined && saved.timeLimitMinutes !== patch.timeLimitMinutes)) {
        this.reviewChanges();
        return false;
      }
      this.syncPrompt();
      return true;
    } catch (e) {
      this.fail((e as Error).message);
      return false;
    } finally {
      this.writing = false;
      this.switchVersion++;
    }
  }

  private async applyTime(schedule: RoutineSchedule): Promise<void> {
    const target = this.sheetTarget;
    if (!this.showTime || !target || this.writing) return;
    const result = previewSchedule(schedule, Date.now(), zoneOffset(routineZone(schedule, this.sheetZone)));
    if (result.problem) return;
    if (sameSchedule(target.trigger.schedule, schedule) || await this.patch(target, { schedule })) {
      this.showTime = false;
    }
  }

  private async saveName(): Promise<void> {
    const target = this.routine();
    const name = this.name.trim();
    if (!target || !name || this.writing) return;
    if (this.draft.name === undefined || name === target.name) {
      this.discardName();
      return;
    }
    if (this.draft.nameBase !== target.name) {
      this.reviewChanges();
      return;
    }
    if (await this.patch(target, { name }) && this.name.trim() === name) this.discardName();
  }

  private discardName(): void {
    this.draft.name = undefined;
    this.draft.nameBase = undefined;
    this.rememberEdits();
    this.editor = '';
  }

  private typePrompt(value: string): void {
    this.promptRevision++;
    this.editingPrompt = value;
    this.promptEdited = this.promptSave !== undefined || value !== this.promptBase?.prompt;
    if (this.promptError || !this.promptEdited) {
      this.promptError = '';
      this.syncPrompt();
    }
    this.rememberEdits();
  }

  private async closeEditor(retry: boolean = false): Promise<void> {
    if (this.editor === 'prompt' && this.promptEdited) {
      if (retry) {
        if (!await this.confirmPrompt() || this.promptEdited || this.unsubEvents === null || this.editor !== 'prompt') return;
      } else if (!this.promptError) {
        // Back may leave immediately. Keep the draft until the host confirms this exact text.
        void this.flushPromptIfNeeded();
      }
    }
    this.rememberEdits();
    this.editor = '';
  }

  private async goBack(): Promise<void> {
    if (this.editor) {
      await this.closeEditor();
      return;
    }
    this.rememberEdits();
    if (this.unsubEvents !== null) this.onBack();
  }

  private edit(key: string, revision: number): void {
    const rt = this.routine();
    if (!rt || this.writing || this.savingScope || !this.hostOnline()) return;
    this.errorText = '';
    if (revision !== this.grantRevision) {
      this.reviewChanges();
      return;
    }
    if (key === 'bot' && rt.botId) {
      this.onOpenBot(this.hostId, rt.botId);
      return;
    }
    this.sheetZone = this.hostZone;
    this.sheetTarget = rt;
    this.sheetRevision = revision;
    if (key === 'level') this.showLevel = true;
    else if (key === 'time') this.showTime = true;
    else {
      if (key === 'name') this.name = this.draft.name ?? rt.name;
      if (key === 'prompt') this.promptRevision++;
      this.editor = key;
    }
  }

  private ownRunner(rt: Routine): boolean {
    const run = resolvedRoutineRunAgent(this.store, rt);
    return run !== undefined && !run.followsBot;
  }

  private whereOptions(rt: Routine): RoutineOption[] {
    const run = resolvedRoutineRunAgent(this.store, rt);
    return run !== undefined && !run.followsBot ? run.options : rt.options;
  }

  private async chooseWhere(sel: RoutineWhereSelection): Promise<void> {
    const rt = this.sheetTarget;
    if (!rt || sel.hostId !== rt.hostId || !this.hostOnline() || this.writing) return;
    const patch: RoutineUpdatePatch = {};
    if (sel.projectPath !== (rt.projectPath ?? null)) {
      patch.projectPathSet = true;
      patch.projectPath = sel.projectPath;
    } else if (!rt.botId || this.ownRunner(rt)) {
      if (sel.agentId !== rt.agentId) patch.agentId = sel.agentId;
      patch.options = sel.options;
    } else return;
    if (await this.patch(rt, patch)) this.editor = '';
  }

  private fix(run: RoutineRun): void {
    const rt = this.routine();
    if (!rt || !this.hostOnline() || rt.id !== run.routineId) return;
    const draft = this.store.newSessionDraftId;
    const words = routineCardWords(this.lang);
    const why = [run.error?.message || run.output || (run.status === 'timed_out' ?
      routineCopy(this.lang).runTimedOutReason : words.failed), run.error?.detail].filter(line => !!line).join('\n');
    const prompt = words.repairPrompt.replace(/\{(name|prompt|why)\}/g, (token: string): string =>
      token === '{name}' ? rt.name : token === '{prompt}' ? rt.prompt : why);
    if (!this.store.prepareDraftSend(draft) || this.store.draftIsUnsure(draft) || this.store.newSessionDraftHost(true) ||
      (this.store.draftText(draft) && this.store.draftText(draft) !== prompt)) {
      this.fail(words.draftBusy);
      return;
    }
    this.store.setDraftOptions(draft, routineRepairDraftOptions(this.store, rt));
    this.store.setDraft(draft, prompt);
    this.onRepair(rt.hostId, rt.projectPath || null);
  }

  private async act(action: 'run' | 'delete' | 'toggle', rt: Routine, enabled: boolean = false): Promise<void> {
    if (this.writing || this.savingScope || !this.hostOnline()) return;
    const generation = this.store.hostConnectionGeneration(this.hostId);
    const connected = (): boolean => this.unsubEvents !== null && this.hostOnline() &&
      this.store.hostConnectionGeneration(this.hostId) === generation && this.routineId === rt.id;
    this.writing = true;
    this.errorText = '';
    try {
      await performRoutineAction(this.store, action, rt, enabled, this.lang, connected,
        (host: string, id: string): void => { if (host === this.hostId && connected()) this.onOpenSession(id); });
      if (action === 'delete' && connected() && !this.routine()) {
        edits.delete(this.draftId);
        this.draft = {};
        this.promptEdited = false;
        this.onBack();
      } else if (action === 'run' && connected()) this.historyRevision++;
    } catch (e) {
      this.fail((e as Error).message);
    } finally {
      this.writing = false;
      this.switchVersion++;
    }
  }

  private confirmDelete(): void {
    const rt = this.routine();
    if (!rt || !this.hostOnline()) return;
    const generation = this.store.hostConnectionGeneration(rt.hostId);
    const current = (): boolean => this.unsubEvents !== null && !!this.routine() && this.hostOnline() &&
      routineRevision(rt) === routineRevision(this.routine()!) && this.store.hostConnectionGeneration(rt.hostId) === generation;
    showAppAlert(this.getUIContext(), {
      title: routineDeleteTitle(rt.name, this.lang),
      message: routineDeleteSessionsNote(rt.sessions, this.lang),
      primaryButton: { value: routineCopy(this.lang).cancel, action: (): void => {} },
      secondaryButton: { value: routineCopy(this.lang).delete, fontColor: this.palette.dangerStrong,
        action: (): void => { if (current()) void this.act('delete', rt); } },
    }, current, (): void => this.confirmDelete());
  }

  private hostName(): string {
    return this.store.hosts.find(host => host.id === this.hostId)?.name || this.hostId;
  }

  private byline(): string {
    const r = this.routine()!;
    const name = r.botId ? this.store.botById(this.hostId, r.botId)?.name || 'Bot' :
      routineAgentLabel(this.store, r, this.lang);
    return [name, projectTitle(r, this.store), this.hostName()].filter(s => s.length > 0).join(' · ');
  }

  private font(n: number): number {
    return scaledFont(n, this.store.textSizeIndex);
  }

  private wall(at: number): number {
    return at + zoneOffset(routineZone(this.routine()!.trigger.schedule, this.hostZone))(at);
  }

  private when(at: number, today: boolean): string {
    const wall = this.wall(at);
    const day = zoneDay(wall, this.wall(this.now), this.lang, today);
    return (day ? day + ' ' : '') + zoneClock(wall, this.lang, this.hour24);
  }

  private next(): number {
    const r = this.routine()!;
    if (routineOwedWait(r) !== undefined || !r.enabled || r.state !== 'on' || !r.nextRunAt) return 0;
    return r.nextRunAt;
  }

  private title(): string {
    const rt = this.routine()!;
    const wait = routineOwedWait(rt);
    if (wait !== undefined) return routineWaitTitle(wait, this.lang);
    const c = routineCopy(this.lang);
    if (rt.state === 'done') return c.done;
    if (rt.state === 'paused') return this.lang === 'zh-CN' ? '先停着' : 'On hold';
    if (rt.state === 'off' || !rt.enabled) return routineCardWords(this.lang).off;
    if (rt.state !== 'on') return this.lang === 'zh-CN' ? '未知状态' : 'Unknown status';
    return c.schedNoUpcoming;
  }

  private subtitle(): string {
    const rt = this.routine()!;
    const zh = this.lang === 'zh-CN';
    const words = routineCardWords(this.lang);
    const owed = routineOwedWait(rt);
    if (owed !== undefined) {
      if (owed === 'overlap') return words.waitOverlapNote;
      if (owed === 'bot_slots') return words.waitBotSlotsNote;
      if (owed === 'bot_daily') return words.waitBotDailyNote;
      const percent = rt.pause?.usedPercent;
      const reset = rt.pause?.resetsAt;
      if (percent !== undefined) {
        const used = zh ? '额度用了 ' + Math.round(percent) + '%' : Math.round(percent) + '% used';
        if (reset !== undefined) return used + ' · ' + words.waitPlanAfter.replace('{time}', this.when(reset, false));
        return used + (zh ? '，恢复后补跑一次' : ', runs once when it resets');
      }
      if (reset !== undefined) return words.waitPlanAfter.replace('{time}', this.when(reset, false));
      return words.waitPlanRoom;
    }
    const cadence = scheduleLine(rt.trigger.schedule, this.lang, this.hour24, this.hostZone);
    if (rt.state === 'done') {
      const at = rt.lastRun ? routineRunTime(rt.lastRun) ?? rt.lastRun.endedAt : undefined;
      if (!at) return words.once;
      return zh ? '只一次，' + this.when(at, true) + ' 跑过了' : 'Once, ran ' + this.when(at, true);
    }
    if (rt.state === 'paused') {
      const percent = rt.pause?.usedPercent;
      const reset = rt.pause?.resetsAt;
      const used = percent === undefined ? (zh ? '额度快用完了' : 'Near the plan limit') :
        (zh ? '额度用了 ' + Math.round(percent) + '%' : Math.round(percent) + '% used');
      return reset ? used + (zh ? '，' + this.when(reset, false) + ' 恢复' : ', resumes ' + this.when(reset, false)) : used;
    }
    if (rt.state === 'off' || !rt.enabled) return zh ? '打开以后，' + cadence + ' 跑' : 'Once on, runs ' + cadence;
    if (!this.next()) return cadence;
    const wait = this.next() - this.now;
    const elapsed = routineElapsed(wait, this.lang);
    const remaining = untilNext(wait) === 0 && wait <= 0 ? (zh ? '即将运行' : 'Starting soon') :
      (zh ? elapsed + '后' : 'In ' + elapsed);
    return remaining + ' · ' + cadence;
  }

  private firstRun(): string {
    if (!this.next()) return '';
    return this.lang === 'zh-CN' ? '第一次在' + this.when(this.next(), true) + '。点「现在跑」可以先试一次。' :
      'First run ' + this.when(this.next(), true) + '. Tap “Run now” to try it.';
  }

  private async stop(run: RoutineRun): Promise<void> {
    if (!this.hostOnline() || this.stopping || this.unsubEvents === null || run.routineId !== this.routineId) return;
    this.stopping = true;
    try {
      await this.store.cancelRoutineRun(this.hostId, run.id);
      this.historyRevision++;
    } catch (e) {
      this.fail((e as Error).message);
    } finally {
      this.stopping = false;
    }
  }

  @Builder
  private More(run?: RoutineRun) {
    Menu() {
      MenuItem({ content: routineCopy(this.lang).renameEllipsis })
        .onClick((): void => this.edit('name', this.grantRevision));
      MenuItem({ content: routineCopy(this.lang).duplicate })
        .onClick((): void => { if (this.hostOnline() && this.routine()) this.onDuplicate(this.routine()!); });
      MenuItem({ content: routineCopy(this.lang).reload }).onClick((): void => { void this.reloadAll(); });
      if (run && (run.status === 'running' || run.status === 'waiting')) {
        MenuItem({ content: routineCopy(this.lang).stopRun }).contentFontColor(this.palette.danger)
          .enabled(!this.stopping).onClick((): void => {
            if (this.routine()?.activeRun?.id === run.id) void this.stop(run);
          });
      }
      MenuItem({ content: routineCopy(this.lang).deleteEllipsis }).contentFontColor(this.palette.danger)
        .onClick((): void => this.confirmDelete());
    }
  }

  @Builder
  private Bar() {
    Row({ space: 10 }) {
      Stack() {
        BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => { void this.goBack(); } });
      }.height(44).width(44).backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
      .borderRadius(22).responseRegion({ x: -2, y: -2, width: 48, height: 48 }).accessibilityText(stringsFor(this.lang).back).onClick((): void => { void this.goBack(); });
      Text(this.compact ? this.routine()?.name ?? '' : '').fontSize(this.font(17)).fontWeight(600)
        .fontColor(this.palette.ink).textAlign(TextAlign.Center).layoutWeight(1).maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
      Stack() {
        YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
      }.height(44).width(44).backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
      .borderRadius(22).responseRegion({ x: -2, y: -2, width: 48, height: 48 }).enabled(this.hostOnline() && !!this.routine() && !this.writing && !this.savingScope)
      .accessibilityText(this.lang === 'zh-CN' ? '更多' : 'More').bindMenu(this.More(this.routine()?.activeRun));
    }.width('100%').padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 });
  }

  @Builder
  private Head() {
    Row({ space: 12 }) {
      RoutineCardAvatar({ store: this.store, palette: this.palette, hostId: this.hostId,
        agentId: this.routine()!.agentId, botId: this.routine()!.botId ?? '', faceSize: 56,
        isDark: this.isDark, reduceMotion: this.store.reduceMotion });
      Column({ space: 2 }) {
        Text(this.routine()!.name || this.routine()!.id).fontWeight(700).fontSize(this.font(26))
          .fontColor(this.palette.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.byline()).fontColor(this.palette.ink2).fontSize(this.font(14));
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
    }.width('100%').padding({ left: 8, right: 8, top: 6, bottom: 18 }).accessibilityGroup(true);
    Row({ space: 8 }) {
      Column({ space: 3 }) {
        if (this.next()) {
          Text(this.lang === 'zh-CN' ? '下一次' : 'Next').fontColor(this.palette.ink3).fontSize(this.font(13));
          Text() {
            Span(zoneDay(this.wall(this.next()), this.wall(this.now), this.lang, false) +
              (zoneDay(this.wall(this.next()), this.wall(this.now), this.lang, false) ? ' ' : ''))
              .fontSize(this.font(18));
            Span(keepClock(zoneClock(this.wall(this.next()), this.lang, this.hour24))).fontSize(this.font(30));
          }.fontColor(this.palette.ink).fontWeight(600).fontFeature("'tnum' 1")
          .accessibilityText(this.when(this.next(), false));
        } else {
          Text(this.title()).fontSize(this.font(30)).fontWeight(600).fontColor(this.palette.ink);
        }
        Text(keepClock(this.subtitle())).fontSize(this.font(14.5)).fontColor(this.palette.ink2)
          .accessibilityText(this.subtitle());
      }.layoutWeight(1).alignItems(HorizontalAlign.Start).accessibilityGroup(true)
      .onClick((): void => this.edit('time', this.grantRevision));
      if (this.routine()!.state !== 'done') {
        DetailSwitch({ palette: this.palette, label: this.routine()!.name, value: this.routine()!.enabled,
          usable: this.hostOnline() && !this.writing && !this.savingScope, version: this.switchVersion,
          onToggle: (value: boolean): void => { if (this.routine()) void this.act('toggle', this.routine()!, value); } });
      }
    }.width('100%').padding({ top: 16, bottom: 16, left: 18, right: 16 }).backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.lineSubtle }).borderRadius(24);
    Row() {
      ForEach([false, true], (settings: boolean) => {
        Row({ space: 6 }) {
          Text(settings ? stringsFor(this.lang).navSettings : (this.lang === 'zh-CN' ? '结果' : 'Results'))
            .fontSize(this.font(15)).fontColor(this.settings === settings ? this.palette.ink : this.palette.ink2)
            .fontWeight(this.settings === settings ? 600 : 400);
          if (!settings && this.fresh) {
            Text(String(this.fresh)).fontSize(this.font(13)).fontColor(this.palette.control);
          }
        }.justifyContent(FlexAlign.Center).layoutWeight(1).constraintSize({ minHeight: 34 })
        .backgroundColor(this.settings === settings ? (this.isDark ? this.palette.selected : this.palette.card) : Color.Transparent)
        .borderRadius(20)
        .accessibilityGroup(true).accessibilitySelected(this.settings === settings)
        .responseRegion(minTouchRegion(34))
        .onClick((): void => { this.settings = settings; });
      });
    }.width('100%').padding(3).margin({ top: 18 }).borderRadius(20).backgroundColor(this.palette.selected);
  }

  @Builder
  private Time() {
    YuyuRoutineTimeSheet({ initial: this.sheetTarget!.trigger.schedule, hostName: this.hostName(), hostZone: this.sheetZone,
      palette: this.palette, isDark: this.isDark, lang: this.lang, sizeIndex: this.store.textSizeIndex, hour24: this.hour24,
      usable: this.hostOnline() && !this.writing, error: this.hostOnline() ? this.errorText : routineCopy(this.lang).offlineNote,
      onCancel: (): void => { this.showTime = false; },
      onSave: (schedule: RoutineSchedule): void => { void this.applyTime(schedule); } });
  }

  @Builder
  private Level() {
    YuyuRoutineLevelSheet({ initial: this.sheetTarget!, palette: this.palette, lang: this.lang,
      sizeIndex: this.store.textSizeIndex, usable: this.hostOnline() && !this.savingScope,
      showFull: this.showFullAccess(this.sheetTarget!), error: this.hostOnline() ? this.errorText : routineCopy(this.lang).offlineNote,
      onCancel: (): void => { this.showLevel = false; }, onSave: (level: RoutineLevel): void => this.applyLevel(level) });
  }

  @Builder
  private Body() {
    Scroll(this.scroll) {
      Column() {
        if (!this.hostOnline() || this.errorText || this.promptError) {
          Text(!this.hostOnline() ? routineCopy(this.lang).offlineNote : this.promptError || this.errorText)
            .fontSize(this.font(14)).fontColor(this.hostOnline() ? this.palette.danger : this.palette.warning)
            .width('100%').padding(12);
        }
        if (this.routine()) {
          this.Head();
          YuyuRoutineResults({ store: this.store, rt: this.routine()!, palette: this.palette, lang: this.lang, isDark: this.isDark,
            hour24: this.hour24, now: this.now, firstRun: this.firstRun(), revision: this.historyRevision,
            onOpenSession: this.onOpenSession, onOpenArtifact: this.onOpenArtifact,
            onRunChanged: (): void => { this.historyRevision++; },
            stopping: this.stopping, onStop: (run: RoutineRun): void => { void this.stop(run); },
            onRun: (): void => { if (this.routine()) void this.act('run', this.routine()!); },
            onFix: (run: RoutineRun): void => this.fix(run) })
            .visibility(this.settings ? Visibility.None : Visibility.Visible);
          if (this.settings) {
            ForEach([this.grantRevision], (revision: number) => {
              YuyuRoutineSettings({ store: this.store, rt: this.routine()!, palette: this.palette, lang: this.lang,
                isDark: this.isDark, hour24: this.hour24, hostName: this.hostName(), online: this.hostOnline(),
                webValue: this.queuedWeb ?? this.routine()!.scope.web,
                promptPending: this.promptEdited, prompt: this.editingPrompt, busy: this.writing, switchVersion: this.switchVersion,
                onEdit: (key: string): void => this.edit(key, revision),
                onWeb: (web: boolean): void => this.changeWeb(revision, web),
                onLimit: (minutes: number): void => {
                  const rt = this.routine();
                  if (rt && rt.timeLimitMinutes !== minutes) void this.patch(rt, { timeLimitMinutes: minutes });
                } });
            }, (revision: number): string => String(revision));
          }
        } else if (!this.refreshing && !this.errorText && this.hostOnline()) {
          Text(routineCopy(this.lang).rcSettledDeleted).fontSize(this.font(17)).fontColor(this.palette.ink2).padding(24);
          Button(routineCopy(this.lang).reload).enabled(this.hostOnline()).onClick((): void => { void this.reloadAll(); });
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 12, right: 12, bottom: this.settings ? this.bottomInset + 40 : Math.max(34, this.bottomInset + 12) + 96 });
    }.width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
    .onDidScroll((): void => { this.compact = this.scroll.currentOffset().yOffset > 60; });
  }

  private runButtonBackdropHeight(): number {
    return Math.max(34, this.bottomInset + 12) + 80;
  }

  private runButtonSolidStop(): number {
    return 24 / this.runButtonBackdropHeight();
  }

  @Builder
  private RunButton() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column().height(this.runButtonBackdropHeight()).width('100%')
        .linearGradient({
          angle: 180,
          colors: [
            [withAlpha(this.palette.desk, 0), 0],
            [this.palette.desk, this.runButtonSolidStop()],
            [this.palette.desk, 1],
          ],
        })
        .hitTestBehavior(HitTestMode.None);
      Button({ type: ButtonType.Capsule }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'play', iconSize: 18, tint: this.palette.control });
          Text(routineCopy(this.lang).runNow).fontSize(this.font(16)).fontWeight(600).fontColor(this.palette.control);
        }
      }.padding({ left: 20, right: 20 }).constraintSize({ minHeight: 50 }).backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line }).borderRadius(25)
      .enabled(!this.writing && !this.savingScope && this.hostOnline())
      .onClick((): void => { if (this.routine()) void this.act('run', this.routine()!); })
      .margin({ bottom: Math.max(34, this.bottomInset + 12) });
    }.width('100%').hitTestBehavior(HitTestMode.Transparent);
  }

  @Builder
  private Editor() {
    Column({ space: 12 }) {
      if (this.editor === 'prompt' || this.editor === 'name') {
        RoutineSheetHeader({ palette: this.palette, lang: this.lang, sizeIndex: this.store.textSizeIndex,
          title: this.editor === 'prompt' ? routineCopy(this.lang).sectionPrompt : routineCopy(this.lang).rename,
          usable: this.hostOnline() && !this.writing && (this.editor === 'prompt' || !!this.name.trim()),
          onCancel: (): void => { void this.closeEditor(); },
          onSave: (): void => {
            if (this.editor === 'name') void this.saveName();
            else void this.closeEditor(true);
          } });
      } else {
        RoutineSheetHeader({ palette: this.palette, lang: this.lang, sizeIndex: this.store.textSizeIndex,
          title: this.editor === 'agent' ? routineCopy(this.lang).fieldAgent :
            this.editor === 'model' ? routineCopy(this.lang).fieldModel : routineCopy(this.lang).fieldProject,
          showSave: false, onCancel: (): void => { void this.closeEditor(); } });
      }
      if (!this.hostOnline() || this.errorText || this.promptError) {
        Text(!this.hostOnline() ? routineCopy(this.lang).offlineNote : this.promptError || this.errorText)
          .fontSize(this.font(14)).fontColor(this.palette.danger);
      }
      if (this.editor === 'prompt') {
        TextArea({ text: this.editingPrompt, placeholder: routineCopy(this.lang).fieldPromptPlaceholder })
          .placeholderColor(this.palette.faint).fontColor(this.palette.ink).fontSize(this.font(16))
          .backgroundColor(this.palette.card).layoutWeight(1).width('100%').padding(16)
          .enabled(this.hostOnline()).onChange((value: string): void => this.typePrompt(value))
          .onBlur((): void => { if (!this.promptError && this.editor === 'prompt') void this.flushPromptIfNeeded(); });
        if (this.promptError) {
          Button(yuyuRoutineText(this.lang).discardPrompt).fontColor(this.palette.danger)
            .backgroundColor(this.palette.dangerTint).onClick((): void => {
              this.promptEdited = false;
              this.promptError = '';
              this.syncPrompt();
              this.rememberEdits();
            });
        }
      } else if (this.editor === 'name') {
        TextInput({ text: this.name, placeholder: routineCopy(this.lang).fieldNamePlaceholder })
          .placeholderColor(this.palette.faint).fontColor(this.palette.ink).fontSize(this.font(16))
          .backgroundColor(this.palette.card).enabled(this.hostOnline() && !this.writing)
          .onChange((value: string): void => {
            this.name = value;
            if (this.draft.name === undefined) this.draft.nameBase = this.sheetTarget?.name;
            this.draft.name = value === this.draft.nameBase ? undefined : value;
            this.rememberEdits();
          });
        if (this.errorText) {
          Button(yuyuRoutineText(this.lang).discardPrompt).onClick((): void => this.discardName());
        }
      } else if (this.sheetTarget) {
        Scroll() {
          RoutineWhereRows({ store: this.store, hostId: this.hostId, allowHostChange: false, expandedPicker: this.editor,
            projectPath: this.sheetTarget.projectPath ?? null, agentId: this.sheetTarget.agentId, options: this.whereOptions(this.sheetTarget),
            palette: this.palette, lang: this.lang, disabled: !this.hostOnline() || this.writing,
            onChange: (selection: RoutineWhereSelection): void => { void this.chooseWhere(selection); } });
        }.align(Alignment.Top).layoutWeight(1).width('100%');
      }
    }.width('100%').height('100%').backgroundColor(this.palette.desk)
    .padding({ left: 12, right: 12, top: this.topInset + 12, bottom: this.bottomInset + 12 });
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Stack({ alignContent: Alignment.Bottom }) {
        Column() {
          this.Bar();
          Refresh({ refreshing: $$this.refreshing }) {
            this.Body();
          }.layoutWeight(1).width('100%').onRefreshing((): void => { void this.reloadAll(); });
        }.width('100%').height('100%').visibility(this.editor ? Visibility.Hidden : Visibility.Visible);
        if (!this.settings && !this.editor && this.routine() && !this.routine()!.activeRun && this.hostOnline()) {
          this.RunButton();
        }
        if (this.editor) {
          this.Editor();
        }
        Column().width(0).height(0).bindSheet($$this.showTime, this.Time, {
          height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false,
          radius: { topLeft: 34, topRight: 34 }, backgroundColor: this.palette.desk,
        });
        Column().width(0).height(0).bindSheet($$this.showLevel, this.Level, {
          height: SheetSize.FIT_CONTENT, dragBar: true, showClose: false,
          radius: { topLeft: 34, topRight: 34 }, backgroundColor: this.palette.desk,
        });
      }.width('100%').constraintSize({ maxWidth: RoutineCardSize.width }).height('100%');
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
