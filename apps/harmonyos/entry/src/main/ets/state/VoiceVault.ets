import { asset } from '@kit.AssetStoreKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { AccountReading, AccountViewState, newSessionDraftKey, normalizeVoiceCredentials, utf8Decode, utf8Encode,
  VoiceCredentials, VoicePolish } from '@yuyu/kit';

export const VOLCENGINE_SELECTED = 'voice.volcengine';
export const VOICE_OWNER_REVISION = 'voice.ownerRevision';
const REMOVAL_MARKER = 'pending-removal';

export interface VoiceGrant {
  auth: VoiceCredentials;
  polish: VoicePolish;
  consent: boolean;
}

export interface VoiceRecord extends VoiceGrant {
  owner: string;
  selected: boolean;
}

// Keep the grant, credentials and selection in a single device-only record. No plaintext cache.
class VoiceVault {
  private owner: string = '';
  private pendingRemoval: boolean = false;
  private scope?: string;
  private draftOwner: string = '';
  private checking?: AccountReading;
  private checked?: () => void;
  private readonly suspended = new Set<(owner: string) => void>();
  private readonly recordings = new Set<(owner: string) => void>();
  private observers: Set<() => void> = new Set();
  revision: number = 0;

  get recordingOwner(): string { return this.draftOwner; }

  get needsRemoval(): boolean { return this.pendingRemoval; }

  watch(cancel: () => void): () => void {
    this.observers.add(cancel);
    return (): void => { this.observers.delete(cancel); };
  }

  /** Account changes must reach both engines before cloud credential invalidation cancels capture. */
  watchAccount(stop: (owner: string) => void): () => void {
    this.recordings.add(stop);
    return (): void => { this.recordings.delete(stop); };
  }

  /** Keep only the words and their original destination while the foreground profile is pending. */
  suspend(restore: (owner: string) => void): void {
    const owner = this.draftOwner;
    if (owner) this.suspended.add((): void => restore(owner));
  }

  afterForegroundCheck(): () => void {
    // Foreground and settings can share one request. Joining it must not move
    // its cutoff past a newer interruption.
    if (this.checked) return this.checked;
    const pending = Array.from(this.suspended);
    return (): void => {
      for (const restore of pending) this.suspended.delete(restore);
    };
  }

  private invalidate(): void {
    this.revision++;
    this.observers.forEach((cancel: () => void): void => cancel());
    AppStorage.setOrCreate<boolean>(VOLCENGINE_SELECTED, false);
  }

  willBind(scope: string, state: AccountViewState): void {
    const switched = this.scope !== undefined && scope !== this.scope;
    if (state.status === 'loading' && !switched) return;
    const account = state.status === 'signedIn' ? state.reading?.account.id ?? '' : '';
    // With server selection off the account binding is empty, but drafts still use the official scope.
    const draftScope = scope || 'official';
    const next = newSessionDraftKey(draftScope, account);
    if (next === this.draftOwner) {
      // Settings and account pages also check the profile. Offline answers keep
      // the original reading, and a slow answer only settles its own snapshot.
      if (state.busy && state.reading) {
        if (!this.checking) {
          this.checking = state.reading;
          this.checked = this.afterForegroundCheck();
        }
      } else {
        if (state.reading && state.reading !== this.checking) this.checked?.();
        this.checking = undefined;
        this.checked = undefined;
      }
      return;
    }
    this.checking = undefined;
    this.checked = undefined;
    const pending = Array.from(this.suspended);
    this.suspended.clear();
    // A switch can publish a loading state before the new sign-in is known. A refresh on the same
    // server, on the other hand, must not interrupt dictation until it actually changes accounts.
    if (this.draftOwner && (switched || scope.startsWith('inst_') || this.draftOwner !== newSessionDraftKey(draftScope))) {
      for (const restore of pending) {
        try { restore(this.draftOwner); } catch { /* The original editor may have closed. */ }
      }
      this.recordings.forEach((stop: (owner: string) => void): void => {
        try { stop(this.draftOwner); } catch { /* A closed editor must not block publication of the new account. */ }
      });
    }
    this.draftOwner = next;
  }

  bind(scope: string, state: AccountViewState): void {
    this.willBind(scope, state);
    if (state.status === 'loading') return;
    const switched = this.scope !== undefined && scope !== this.scope;
    const owner = state.error === 'storage' && !state.reading ? '' :
      JSON.stringify([scope, state.reading?.account.id ?? '']);
    this.scope = scope;
    if (owner === this.owner && !this.pendingRemoval && !switched) return;
    const changed = this.owner !== '' && owner !== this.owner;
    this.owner = owner;
    if (this.pendingRemoval || switched || (changed && owner !== '')) {
      this.clear();
      return;
    }
    this.invalidate();
    try {
      if (owner !== '') this.load();
    } finally {
      AppStorage.setOrCreate<number>(VOICE_OWNER_REVISION, this.revision);
    }
  }

  private query(): asset.AssetMap {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, utf8Encode('yuyu-voice-v1'));
    return query;
  }

  load(): VoiceRecord | null {
    if (!this.owner) throw new Error('storage');
    if (this.pendingRemoval) return null;
    const query = this.query();
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = asset.querySync(query);
      const value = utf8Decode(rows[0].get(asset.Tag.SECRET) as Uint8Array);
      if (value === REMOVAL_MARKER) {
        this.pendingRemoval = true;
        this.removeMarked();
        return null;
      }
      const record = JSON.parse(value) as VoiceRecord;
      if (typeof record.owner !== 'string') throw new Error('storage');
      if (record.owner !== this.owner) {
        this.clear();
        return null;
      }
      const p = record.polish;
      if (record.consent !== true || typeof record.selected !== 'boolean' ||
        typeof p.numbers !== 'boolean' || typeof p.refine !== 'boolean' ||
        typeof p.punctuation !== 'boolean' || typeof p.fillers !== 'boolean') throw new Error('storage');
      record.auth = normalizeVoiceCredentials(record.auth);
      AppStorage.setOrCreate<boolean>(VOLCENGINE_SELECTED, record.selected);
      return record;
    } catch (error) {
      if ((error as BusinessError).code === asset.ErrorCode.NOT_FOUND) return null;
      throw new Error('storage');
    }
  }

  save(grant: VoiceGrant, selected: boolean): void {
    if (!grant.consent) throw new Error('consent');
    if (!this.owner || (this.pendingRemoval && !selected)) throw new Error('storage');
    const record: VoiceRecord = {
      owner: this.owner, auth: normalizeVoiceCredentials(grant.auth), polish: grant.polish, selected, consent: grant.consent,
    };
    this.write(JSON.stringify(record));
    this.pendingRemoval = false;
    if (selected) AppStorage.setOrCreate<boolean>(VOLCENGINE_SELECTED, true);
    else this.invalidate();
  }

  private write(value: string): void {
    const row = this.query();
    row.set(asset.Tag.SECRET, utf8Encode(value));
    row.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED);
    row.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    row.set(asset.Tag.WRAP_TYPE, asset.WrapType.NEVER);
    row.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      asset.addSync(row);
    } catch {
      throw new Error('storage');
    }
  }

  clear(): void {
    this.pendingRemoval = true;
    this.invalidate();
    try {
      // Replace the entire grant first. A restart can only find the marker or a fresh grant.
      this.write(REMOVAL_MARKER);
      this.removeMarked();
    } finally {
      // An open settings page can reload synchronously from this notification.
      AppStorage.setOrCreate<number>(VOICE_OWNER_REVISION, this.revision);
    }
  }

  private removeMarked(): void {
    try {
      asset.removeSync(this.query());
    } catch (error) {
      if ((error as BusinessError).code !== asset.ErrorCode.NOT_FOUND) throw new Error('storage');
    }
    this.pendingRemoval = false;
  }
}

export const voiceVault = new VoiceVault();
