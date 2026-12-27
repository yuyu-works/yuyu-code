import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

import { legacyNewSessionDraftKey, NEW_SESSION_DRAFT_PREFIX } from '@yuyu/kit';
import type { AccountViewState, AttachmentRecord, ContentRefItem } from '@yuyu/kit';
import type { HeldMessage, SessionDraft, SessionSwitchPick } from './DraftTypes';
import { isDraftEmpty, serializeDraftForStorage } from './DraftTypes';
import type { SentMark } from './OptimisticSend';

import type { DraftOptions, DraftStorage } from './ComposerDrafts';
import { decodeDraft, recoverDraft } from './ComposerDrafts';

export type { HeldMessage, SessionDraft, SessionSwitchPick };

let storage: preferences.Preferences | undefined;
let writes: Promise<void> = Promise.resolve();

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
    storage = preferences.getPreferencesSync(context, { name: 'kettu-session-drafts' });
  } catch {
    storage = undefined;
    return;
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
  const encoded = storage?.getSync(id, '');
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
  const clean = serializeDraftForStorage(draft);
  const encoded = JSON.stringify(clean);
  const empty = isDraftEmpty(clean);
  const write = writes.then(async (): Promise<void> => {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    if (empty) storage.deleteSync(id);
    else storage.putSync(id, encoded);
    await storage.flush();
  });
  writes = write.catch((): void => {});
  return write;
}

export class PreferencesDraftStorage implements DraftStorage {
  private record(key: string): string {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    const encoded = storage.getSync(key, '');
    if (typeof encoded !== 'string' || (!encoded && storage.hasSync(key))) throw new Error('Invalid session draft');
    return encoded;
  }

  read(id: string): string {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    if (!id.startsWith(NEW_SESSION_DRAFT_PREFIX)) return this.record(id);
    if (legacyKey === undefined) legacyKey = bindLegacyDraft(storage);
    if (id !== legacyKey) return this.record(id);
    const original = this.record(LEGACY_DRAFT);
    // A previous version could write a second record after a failed ownership lookup.
    const scoped = this.record(id);
    if (!original || !scoped) return original || scoped;
    return JSON.stringify(recoverDraft(decodeDraft(original), decodeDraft(scoped)));
  }

  removePrefix(prefix: string): Promise<void> {
    const write = writes.then(async (): Promise<void> => {
      if (storage === undefined) throw new Error('Session draft storage is unavailable');
      for (const key of Object.keys(storage.getAllSync())) {
        if (key.startsWith(prefix)) storage.deleteSync(key);
      }
      await storage.flush();
    });
    writes = write.catch((): void => {});
    return write;
  }

  write(id: string, encoded: string | null): Promise<void> {
    if (id.startsWith(NEW_SESSION_DRAFT_PREFIX) && legacyKey === undefined) {
      return Promise.reject(new Error('Session draft owner is unavailable'));
    }
    const key = id === legacyKey ? LEGACY_DRAFT : id;
    const write = writes.then(async (): Promise<void> => {
      if (storage === undefined) throw new Error('Session draft storage is unavailable');
      if (encoded === null) storage.deleteSync(key);
      else storage.putSync(key, encoded);
      if (id === legacyKey && storage.hasSync(id)) storage.deleteSync(id);
      await storage.flush();
    });
    writes = write.catch((): void => {});
    return write;
  }
}
