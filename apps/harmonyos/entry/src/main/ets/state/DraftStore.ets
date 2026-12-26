import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

import type { AttachmentRecord, ContentRefItem } from '@yuyu/kit';
import type { HeldMessage, SessionDraft, SessionSwitchPick } from './DraftTypes';
import { isDraftEmpty, serializeDraftForStorage } from './DraftTypes';
import type { SentMark } from './OptimisticSend';

import type { DraftStorage } from './ComposerDrafts';

export type { HeldMessage, SessionDraft, SessionSwitchPick } from './DraftTypes';

let storage: preferences.Preferences | undefined;
let writes: Promise<void> = Promise.resolve();

export function initializeDrafts(context: common.Context): void {
  try {
    storage = preferences.getPreferencesSync(context, { name: 'kettu-session-drafts' });
  } catch {
    storage = undefined;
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
    const encoded = storage?.getSync(id, '');
    return typeof encoded === 'string' ? encoded : '';
  }

  write(id: string, encoded: string | null): Promise<void> {
    const write = writes.then(async (): Promise<void> => {
      if (storage === undefined) throw new Error('Session draft storage is unavailable');
      if (encoded === null) storage.deleteSync(id);
      else storage.putSync(id, encoded);
      await storage.flush();
    });
    writes = write.catch((): void => {});
    return write;
  }
}
