import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

import { legacyNewSessionDraftKey } from '@yuyu/kit';
import type { AccountViewState, AttachmentRecord, ContentRefItem } from '@yuyu/kit';
import type { HeldMessage, SessionDraft, SessionSwitchPick } from './DraftTypes';
import { isDraftEmpty, serializeDraftForStorage } from './DraftTypes';
import type { SentMark } from './OptimisticSend';

import type { DraftOptions, DraftStorage } from './ComposerDrafts';

export type { HeldMessage, SessionDraft, SessionSwitchPick };

let storage: preferences.Preferences | undefined;
let writes: Promise<void> = Promise.resolve();

const LEGACY_DRAFT = 'new-session';
const LEGACY_OWNER = 'new-session.owner';
let legacyKey: string = '';

interface LegacyDraft {
  options?: DraftOptions;
}

// Bind the existing record once, before a sign-in callback can change the restored account.
// Keeping it in place also keeps its attachments and any fields this version cannot decode.
export function initializeDrafts(context: common.Context, scope: string, state: AccountViewState): void {
  legacyKey = '';
  try {
    storage = preferences.getPreferencesSync(context, { name: 'kettu-session-drafts' });
  } catch {
    storage = undefined;
    return;
  }
  try {
    if (!storage.hasSync(LEGACY_DRAFT)) return;
    const owner = storage.getSync(LEGACY_OWNER, '');
    if (typeof owner !== 'string') return;
    if (owner.length > 0) {
      legacyKey = owner;
      return;
    }
    const raw = storage.getSync(LEGACY_DRAFT, '');
    if (typeof raw !== 'string' || !raw) return;
    const draft = JSON.parse(raw) as LegacyDraft;
    const account = state.status === 'signedIn' && state.error !== 'storage' ? state.reading?.account.id ?? '' : '';
    const key = legacyNewSessionDraftKey(scope, account, draft?.options?.workflowOwner);
    if (storage.hasSync(key)) return;
    storage.putSync(LEGACY_OWNER, key);
    legacyKey = key;
    writes = storage.flush().catch((): void => {});
  } catch {
    // Leave unreadable records in place. Never guess an owner on a later sign-in.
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
  read(id: string): string {
    if (storage === undefined) throw new Error('Session draft storage is unavailable');
    const key = legacyKey && id === legacyKey ? LEGACY_DRAFT : id;
    const encoded = storage.getSync(key, '');
    if (typeof encoded !== 'string' || (!encoded && storage.hasSync(key))) throw new Error('Invalid session draft');
    return encoded;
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
    const key = legacyKey && id === legacyKey ? LEGACY_DRAFT : id;
    const write = writes.then(async (): Promise<void> => {
      if (storage === undefined) throw new Error('Session draft storage is unavailable');
      if (encoded === null) storage.deleteSync(key);
      else storage.putSync(key, encoded);
      await storage.flush();
    });
    writes = write.catch((): void => {});
    return write;
  }
}
