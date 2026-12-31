import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

import { legacyNewSessionDraftKey, NEW_SESSION_DRAFT_PREFIX, newSessionDraftKey } from '@yuyu/kit';
import type { AccountViewState, AttachmentRecord, ContentRefItem } from '@yuyu/kit';
import type { HeldMessage, SessionDraft, SessionSwitchPick } from './DraftTypes';
import { isDraftEmpty, serializeDraftForStorage } from './DraftTypes';
import type { SentMark } from './OptimisticSend';

import type { DraftOptions, DraftStorage } from './ComposerDrafts';
import { decodeDraft, draftOwnerOnServer, recoverDraft, withoutServerDraft } from './ComposerDrafts';

export type { HeldMessage, SessionDraft, SessionSwitchPick };

let storage: preferences.Preferences | undefined;
let discardCache: boolean = false;
// A separate preferences file holds only generation decisions the draft file could not flush.
let recovery: preferences.Preferences | undefined;
let writes: Promise<void> = Promise.resolve();
let clearEditors: ((scope: string, shareIds: string[]) => void) | null = null;

// The original pairing uses host/session. While old records remain, /host/
// selects /host/generation/session, including its unreadable backup.
interface DraftGeneration {
  current: number;
  pending: boolean;
  // A rollback is a newer decision even though it selects an older generation.
  revision?: number;
}

interface DraftCleanup {
  step: 'rotate' | 'confirm' | 'collect';
}

const cleanups = new Map<string, DraftCleanup>();
// Block new saves from the request onward. Reads stay on the original generation until commit.
const removals = new Map<string, DraftGeneration | undefined>();

function hostPrefix(id: string): string {
  if (id.startsWith(NEW_SESSION_DRAFT_PREFIX)) return '';
  return id.slice(0, id.indexOf('/') + 1);
}

function readGeneration(prefs: preferences.Preferences, key: string): DraftGeneration {
  const raw = prefs.getSync(key, '');
  if (typeof raw !== 'string') throw new Error('Invalid draft generation');
  const value = JSON.parse(raw) as DraftGeneration;
  if (!Number.isSafeInteger(value?.current) || value.current < 0 || (value.current === 0 && value.pending) ||
    (value.revision !== undefined && (!Number.isSafeInteger(value.revision) || value.revision < 0)) ||
    typeof value.pending !== 'boolean') {
    throw new Error('Invalid draft generation');
  }
  return value;
}

function generation(prefs: preferences.Preferences, prefix: string): DraftGeneration {
  if (recovery === undefined) throw new Error('Draft recovery unavailable');
  const key = '/' + prefix;
  const main: DraftGeneration = prefs.hasSync(key) ? readGeneration(prefs, key) : { current: 0, pending: false };
  if (!recovery.hasSync(prefix)) return main;
  const saved = readGeneration(recovery, prefix);
  // Unversioned records used to give the recovery file precedence.
  return (main.revision ?? 0) > (saved.revision ?? 0) ? main : saved;
}

function draftKey(prefs: preferences.Preferences, id: string): string {
  const prefix = hostPrefix(id);
  if (!prefix) return id;
  if (cleanups.get(prefix)?.step === 'rotate') throw new Error('Draft generation unavailable');
  const state = removals.get(prefix) ?? generation(prefs, prefix);
  // Resume cleanup after a restart without scanning every draft at startup.
  if ((state.pending || recovery?.hasSync(prefix)) && !cleanups.has(prefix)) cleanups.set(prefix, { step: 'collect' });
  return state.current === 0 ? id : '/' + prefix + state.current + '/' + id.slice(prefix.length);
}

async function writeGeneration(prefs: preferences.Preferences, key: string, state: DraftGeneration): Promise<void> {
  prefs.putSync(key, JSON.stringify(state));
  await prefs.flush();
}

async function writeGenerationWithRetry(prefs: preferences.Preferences, key: string, state: DraftGeneration): Promise<void> {
  try {
    await writeGeneration(prefs, key, state);
  } catch {
    // The value visible through getSync is not evidence of a successful flush.
    await writeGeneration(prefs, key, state);
  }
}

// Either file can persist the next decision, even while the other holds an older one.
async function recordDecision(prefs: preferences.Preferences, prefix: string, state: DraftGeneration): Promise<void> {
  const journal = recovery;
  if (journal === undefined) throw new Error('Draft recovery unavailable');
  try {
    await writeGenerationWithRetry(prefs, '/' + prefix, state);
  } catch {
    await writeGenerationWithRetry(journal, prefix, state);
  }
}

async function restoreDecision(prefs: preferences.Preferences, prefix: string, state: DraftGeneration): Promise<void> {
  const journal = recovery;
  if (!journal?.hasSync(prefix)) return;
  await writeGeneration(prefs, '/' + prefix, state);
  journal.deleteSync(prefix);
  try {
    await journal.flush();
  } catch (error) {
    // A later rotation must still supersede the record that may be on disk.
    journal.putSync(prefix, JSON.stringify(state));
    throw error as Error;
  }
}

function collectDrafts(prefix: string, cleanup: DraftCleanup): Promise<void> {
  const write = writes.then(async (): Promise<void> => {
    if (cleanups.get(prefix) !== cleanup) return;
    const prefs = storage;
    if (prefs === undefined) throw new Error('Session draft storage is unavailable');
    const root = '/' + prefix;
    let state = generation(prefs, prefix);
    if (cleanup.step !== 'collect') {
      // Local removal already advanced the generation before forgetting the host.
      state = {
        current: state.current + (cleanup.step === 'rotate' ? 1 : 0),
        pending: true,
        revision: (state.revision ?? 0) + 1,
      };
      await recordDecision(prefs, prefix, state);
      cleanup.step = 'collect';
      // Reconcile the two files on the next background flush, before deleting any drafts.
      if (recovery?.hasSync(prefix)) return;
    }
    await restoreDecision(prefs, prefix, state);
    if (state.pending) {
      const active = root + state.current + '/';
      let inUse = false;
      for (const key of Object.keys(prefs.getAllSync())) {
        if (key.startsWith(active)) inUse = true;
        else if (key.startsWith(prefix) || (key.startsWith(root) && key !== root)) prefs.deleteSync(key);
      }
      if (inUse) {
        state.pending = false;
        prefs.putSync(root, JSON.stringify(state));
      } else {
        prefs.deleteSync(root);
      }
    }
    await prefs.flush();
    if (cleanups.get(prefix) === cleanup) cleanups.delete(prefix);
  });
  writes = write.catch((): void => {});
  return write;
}

const LEGACY_DRAFT = 'new-session';
const LEGACY_OWNER = 'new-session.owner';
let legacyKey: string | undefined;
let startupScope = '';
let startupAccount = '';

interface LegacyDraft {
  options?: DraftOptions;
}

function bindLegacyDraft(prefs: preferences.Preferences): string {
  if (!prefs.hasSync(LEGACY_DRAFT)) return '';
  const owner = prefs.getSync(LEGACY_OWNER, '');
  if (typeof owner !== 'string') throw new Error('Invalid draft owner');
  if (owner.length > 0) return owner;
  const raw = prefs.getSync(LEGACY_DRAFT, '');
  if (typeof raw !== 'string' || !raw) throw new Error('Invalid session draft');
  const draft = JSON.parse(raw) as LegacyDraft;
  const key = legacyNewSessionDraftKey(startupScope, startupAccount, draft?.options?.workflowOwner);
  prefs.putSync(LEGACY_OWNER, key);
  writes = prefs.flush().catch((): void => {});
  return key;
}

// A retry after sign-in must still bind the original record to the account restored at startup.
export function initializeDrafts(context: common.Context, scope: string, state: AccountViewState): void {
  legacyKey = undefined;
  startupScope = scope;
  startupAccount = state.status === 'signedIn' && state.error !== 'storage' ? state.reading?.account.id ?? '' : '';
  try {
    if (discardCache) {
      preferences.removePreferencesFromCacheSync(context, 'kettu-session-drafts');
      discardCache = false;
    }
    storage = preferences.getPreferencesSync(context, { name: 'kettu-session-drafts' });
  } catch {
    storage = undefined;
    return;
  }
  try {
    recovery = preferences.getPreferencesSync(context, { name: 'yuyu-draft-recovery' });
  } catch {
    // Paired drafts must wait for their generation. New-session drafts do not use it.
    recovery = undefined;
  }
  try {
    legacyKey = bindLegacyDraft(storage);
  } catch {
    // An ordinary draft read will retry. Until then its storage key is unknown.
  }
}

function validRecords(records?: AttachmentRecord[]): boolean {
  return records === undefined || (Array.isArray(records) && records.every((record: AttachmentRecord): boolean =>
    record !== null && typeof record === 'object' && typeof record.id === 'string' && record.id.length > 0 &&
    typeof record.name === 'string' && typeof record.type === 'string'));
}

function validRefs(refs?: ContentRefItem[]): boolean {
  return refs === undefined || (Array.isArray(refs) && refs.every((ref: ContentRefItem): boolean =>
    ref !== null && typeof ref === 'object' && typeof ref.kind === 'string' &&
    typeof ref.id === 'string' && typeof ref.name === 'string'));
}

function validSwitch(switchTo?: SessionSwitchPick): boolean {
  return switchTo === undefined || (switchTo !== null && typeof switchTo === 'object' &&
    typeof switchTo.agentId === 'string' && switchTo.agentId.length > 0 &&
    (switchTo.summarize === undefined || typeof switchTo.summarize === 'boolean'));
}

function validSentMark(mark?: SentMark): boolean {
  return mark === undefined || (mark !== null && typeof mark === 'object' &&
    typeof mark.at === 'number' &&
    (mark.after === undefined || typeof mark.after === 'string') &&
    (mark.wasEmpty === undefined || typeof mark.wasEmpty === 'boolean'));
}

export function readDraft(id: string): SessionDraft {
  if (storage === undefined || cleanups.get(hostPrefix(id))?.step === 'rotate') return { text: '', held: [] };
  const encoded = storage.getSync(draftKey(storage, id), '');
  if (typeof encoded !== 'string' || encoded.length === 0) return { text: '', held: [] };
  const value = JSON.parse(encoded) as SessionDraft;
  if (typeof value.text !== 'string' || !Array.isArray(value.held) || !validRecords(value.attachments) ||
    !validSwitch(value.switchTo) ||
    (value.attachmentHost !== undefined && typeof value.attachmentHost !== 'string') ||
    value.held.some((message: HeldMessage): boolean => message === null || typeof message !== 'object' ||
      !validRecords(message.attachments) || !validRefs(message.refs) || !validSwitch(message.switchTo) ||
      !validSentMark(message.sent) || typeof message.id !== 'string' || typeof message.text !== 'string' ||
      (message.sending !== undefined && typeof message.sending !== 'boolean'))) {
    throw new Error('Invalid session draft');
  }
  return value;
}

export function writeDraft(id: string, draft: SessionDraft): Promise<void> {
  if (removals.has(hostPrefix(id))) return Promise.reject(new Error('Pairing removal in progress'));
  const clean = serializeDraftForStorage(draft);
  const encoded = JSON.stringify(clean);
  const empty = isDraftEmpty(clean);
  const write = writes.then(async (): Promise<void> => {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    const key = draftKey(storage, id);
    if (empty) storage.deleteSync(key);
    else storage.putSync(key, encoded);
    await storage.flush();
  });
  writes = write.catch((): void => {});
  return write;
}

/** A removed server can own a draft in any pairing generation. The generations themselves remain shared. */
export async function purgeInstanceDrafts(scope: string, shareIds: string[] = []): Promise<void> {
  if (!/^inst_[0-9a-f]{24}$/.test(scope)) throw new Error('Invalid draft scope');
  clearEditors?.(scope, shareIds);
  const write = writes.then(async (): Promise<void> => {
    const prefs = storage;
    if (prefs === undefined) throw new Error('Session draft storage is unavailable');
    const keys = Object.keys(prefs.getAllSync());
    const legacy = prefs.getSync(LEGACY_OWNER, '');
    // A guest binding can be the fallback applied at startup to an old record of unknown origin.
    if (typeof legacy === 'string' && legacy !== newSessionDraftKey(scope) && draftOwnerOnServer(legacy, scope)) {
      prefs.deleteSync(LEGACY_DRAFT);
      prefs.deleteSync(LEGACY_OWNER);
      legacyKey = '';
    }
    for (const key of keys) {
      if (key === LEGACY_DRAFT || key === LEGACY_OWNER) continue;
      const encoded = prefs.getSync(key, '');
      const next = withoutServerDraft(key, typeof encoded === 'string' ? encoded : '', scope, shareIds);
      if (next === null) {
        if (/^new-session:share-[a-z0-9-]+$/i.test(key)) prefs.deleteSync(key + '.unreadable');
        prefs.deleteSync(key);
      } else if (typeof encoded === 'string' && next !== encoded) prefs.putSync(key, next);
    }
    // An earlier attempt can have changed the in-memory preferences and failed its flush.
    await prefs.flush();
  });
  writes = write.catch((): void => {});
  await write;
}

export class PreferencesDraftStorage implements DraftStorage {
  watchRemoval(clear: ((scope: string, shareIds: string[]) => void) | null): void {
    clearEditors = clear;
  }

  private record(key: string): string {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    const encoded = storage.getSync(key, '');
    if (typeof encoded !== 'string' || (!encoded && storage.hasSync(key))) throw new Error('Invalid session draft');
    return encoded;
  }

  read(id: string): string {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    if (cleanups.get(hostPrefix(id))?.step === 'rotate') return '';
    if (!id.startsWith(NEW_SESSION_DRAFT_PREFIX)) return this.record(draftKey(storage, id));
    if (legacyKey === undefined) legacyKey = bindLegacyDraft(storage);
    if (id !== legacyKey) return this.record(id);
    const original = this.record(LEGACY_DRAFT);
    // A previous version could write a second record after a failed ownership lookup.
    const scoped = this.record(id);
    if (!original || !scoped) return original || scoped;
    return JSON.stringify(recoverDraft(decodeDraft(original), decodeDraft(scoped)));
  }

  listPrefix(prefix: string): string[] {
    if (storage === undefined) return [];
    return Object.keys(storage.getAllSync()).filter((key: string): boolean => key.startsWith(prefix));
  }

  removePrefix(prefix: string): Promise<void> {
    const cleanup: DraftCleanup = { step: 'rotate' };
    cleanups.set(prefix, cleanup);
    return collectDrafts(prefix, cleanup);
  }

  forgetPairing(prefix: string, forget: () => Promise<boolean>): Promise<boolean> {
    if (removals.has(prefix)) return Promise.resolve(false);
    removals.set(prefix, undefined);
    const write = writes.then(async (): Promise<boolean> => {
      const prefs = storage;
      if (prefs === undefined) throw new Error('Session draft storage is unavailable');
      const previous = generation(prefs, prefix);
      removals.set(prefix, previous);
      await restoreDecision(prefs, prefix, previous);
      const revision = (previous.revision ?? 0) + 1;
      let committed = false;
      try {
        // Isolate first, but never authorize cleanup until the host is actually gone.
        await writeGeneration(prefs, '/' + prefix, { current: previous.current + 1, pending: false, revision });
        committed = await forget();
      } finally {
        if (!committed) {
          await recordDecision(prefs, prefix, {
            current: previous.current, pending: previous.pending, revision: revision + 1,
          });
        }
      }
      if (committed && cleanups.get(prefix)?.step !== 'rotate') {
        const cleanup: DraftCleanup = { step: 'confirm' };
        cleanups.set(prefix, cleanup);
        void collectDrafts(prefix, cleanup).catch((): void => {});
      }
      return committed;
    }).finally((): void => { removals.delete(prefix); });
    writes = write.then((): void => {}, (): void => {});
    return write;
  }

  retryCleanup(failed: (prefix: string) => void): void {
    cleanups.forEach((cleanup: DraftCleanup, prefix: string): void => {
      void collectDrafts(prefix, cleanup).catch((): void => failed(prefix));
    });
  }

  write(id: string, encoded: string | null, interrupted: boolean = false): Promise<void> {
    if (removals.has(hostPrefix(id))) return Promise.reject(new Error('Pairing removal in progress'));
    if (id.startsWith(NEW_SESSION_DRAFT_PREFIX) && legacyKey === undefined) {
      return Promise.reject(new Error('Session draft owner is unavailable'));
    }
    const write = writes.then(async (): Promise<void> => {
      const prefs = storage;
      if (prefs === undefined) throw new Error('Session draft storage is unavailable');
      const legacy = id === legacyKey;
      const key = legacy ? LEGACY_DRAFT : draftKey(prefs, id);
      const previous = interrupted ? this.record(key) : '';
      const shadow = interrupted && legacy ? this.record(id) : '';
      try {
        if (encoded === null) prefs.deleteSync(key);
        else prefs.putSync(key, encoded);
        if (legacy && prefs.hasSync(id)) prefs.deleteSync(id);
        await prefs.flush();
      } catch (error) {
        // A later flush can write every cached key. Roll back inside this slot of the writer.
        if (interrupted) {
          try {
            if (previous) prefs.putSync(key, previous);
            else prefs.deleteSync(key);
            if (shadow) prefs.putSync(id, shadow);
          } catch {
            // Do not let another draft flush a cache we could not restore.
            storage = undefined;
            discardCache = true;
          }
        }
        throw error as Error;
      }
    });
    writes = write.catch((): void => {});
    return write;
  }
}
