import { activeSshVaultServers } from '@yuyu/kit';
import type { SshVaultFullSnapshot } from '@yuyu/kit';
import { HostRequestNotStarted, isUnsentHostRequest } from './HostSessions';
import { discoverSshConfig, fetchSshVault, importedSshAliases, importSshServers } from './SshVaultProtocol';
import type { SshImportCandidate, SshVaultRpcCaller } from './SshVaultProtocol';
import { isUnknownMethodError } from '../yuyu/YuyuServerCopy';

// Mirrors MAX_MANAGED_SSH_SERVERS in the host vault.
export const SSH_SERVER_LIMIT = 500;

export interface SkippedSshServer {
  alias: string;
  reason: 'existing' | 'full' | 'invalid';
}

interface ImportRequests {
  sequence: number;
}

interface ImportReceipt {
  before: string[];
  submitted: SshImportCandidate[];
  imported: string[];
  skipped: string[];
}

function aliases(snapshot: SshVaultFullSnapshot): string[] {
  return activeSshVaultServers(snapshot.servers).map(server => server.alias.toLowerCase());
}

export function configEndpoint(item: SshImportCandidate): string {
  return (item.username ? item.username + '@' : '') + item.host + ':' + item.port;
}

type Phase = 'idle' | 'loading' | 'ready' | 'failed' | 'offline' | 'checking' | 'sending' | 'refreshing' | 'refreshFailed';

@Observed
export class SshConfigImport {
  phase: Phase = 'idle';
  available: boolean = false;
  failure: string = '';
  uncertain: boolean = false;
  notSent: boolean = false;
  candidates: SshImportCandidate[] = [];
  nonAsciiHosts: string[] = [];
  selected: number[] = [];
  skipped: SkippedSshServer[] = [];
  private saved: string[] = [];
  private importUnsupported: boolean = false;
  // Keep cancellation outside the observed fields. ArkUI forbids state changes in onWillDisappear.
  private requests: ImportRequests = { sequence: 0 };
  private receipt: ImportReceipt | null = null;
  // This importer belongs to one computer. A reconnect can outlive a submission's local refusal.
  private submission: SshImportCandidate[] | null = null;
  private submissionId: number = 0;

  busy(): boolean {
    return this.phase === 'checking' || this.phase === 'sending' || this.phase === 'refreshing';
  }

  async dismiss(): Promise<void> {
    // Once submitted, keep the write and its receipt alive until the vault is refreshed.
    if (this.phase === 'sending' || this.phase === 'refreshing' || this.phase === 'refreshFailed') return;
    // Cancel a pending check immediately and clear the UI after the callback returns.
    const loading = this.phase === 'loading';
    const seq = loading ? this.requests.sequence : ++this.requests.sequence;
    await Promise.resolve();
    if (seq !== this.requests.sequence) return;
    this.skipped = [];
    if (loading) return;
    this.uncertain = false;
    this.notSent = false;
    this.selected = [];
    this.candidates = [];
    this.nonAsciiHosts = [];
    this.receipt = null;
    this.submission = null;
    this.phase = 'idle';
  }

  disconnect(): void {
    this.requests.sequence++;
    if (this.phase === 'sending') this.uncertain = true;
    this.importUnsupported = false;
    if (this.notSent && this.phase === 'ready') {
      this.submission = this.candidates.filter((item, i) => this.selected.includes(i));
    }
    this.phase = 'offline';
    this.selected = [];
  }

  async load(rpc: SshVaultRpcCaller, snapshot?: SshVaultFullSnapshot): Promise<boolean> {
    if (this.busy() || this.importUnsupported) return false;
    if (this.receipt && snapshot && this.finish(snapshot)) return true;
    const seq = ++this.requests.sequence;
    this.phase = 'loading';
    if (!snapshot) {
      this.submission = null;
      this.notSent = false;
    }
    this.failure = '';
    this.selected = [];
    try {
      const result = await discoverSshConfig(rpc);
      if (seq !== this.requests.sequence) return false;
      this.available = true;
      if (result.state === 'failed') {
        this.failure = result.reason;
        this.phase = 'failed';
      } else {
        this.candidates = result.candidates;
        this.nonAsciiHosts = result.nonAsciiHosts;
        this.saved = snapshot ? aliases(snapshot) : [];
        this.phase = 'ready';
        this.restoreSelection();
      }
    } catch (error) {
      if (seq === this.requests.sequence) {
        this.available = !isUnknownMethodError(error);
        this.phase = 'failed';
      }
    }
    return false;
  }

  private restoreSelection(): void {
    const submitted = this.submission;
    if (!this.notSent || !submitted || this.phase !== 'ready') return;
    this.candidates.forEach((item: SshImportCandidate, index: number) => {
      if (this.added(index) || this.selected.includes(index)) return;
      if (submitted.some((old: SshImportCandidate): boolean =>
        old.alias === item.alias && old.username === item.username && old.host === item.host &&
        old.port === item.port && old.jumpAlias === item.jumpAlias && old.gitOnly === item.gitOnly)) {
        this.selected = this.selected.concat(index);
      }
    });
  }

  visible(query: string): number[] {
    const search = query.trim().toLowerCase();
    const result: number[] = [];
    this.candidates.forEach((item: SshImportCandidate, index: number) => {
      const text = item.alias + ' ' + configEndpoint(item) + ' ' + (item.jumpAlias ?? '');
      if (text.toLowerCase().includes(search)) result.push(index);
    });
    return result;
  }

  added(index: number): boolean {
    const item = this.candidates[index];
    return item.alreadyAdded === true || this.saved.includes(item.alias.toLowerCase());
  }

  toggle(index: number): void {
    if (this.phase !== 'ready' || this.added(index)) return;
    this.selected = this.selected.includes(index)
      ? this.selected.filter(i => i !== index) : this.selected.concat(index);
  }

  selectable(query: string): number[] {
    return this.visible(query).filter(i => !this.added(i) && !this.candidates[i].gitOnly);
  }

  toggleAll(query: string): void {
    if (this.phase !== 'ready') return;
    const indices = this.selectable(query);
    const missing = indices.filter(i => !this.selected.includes(i));
    this.selected = missing.length > 0 ? this.selected.concat(missing) :
      this.selected.filter(i => !indices.includes(i));
  }

  async submit(rpc: SshVaultRpcCaller, update: (snapshot: SshVaultFullSnapshot) => void): Promise<boolean> {
    if (this.phase !== 'ready' || this.selected.length === 0) return false;
    const seq = ++this.requests.sequence;
    const submitted = this.candidates.filter((item, i) => this.selected.includes(i) && !this.added(i));
    this.submissionId = seq;
    this.submission = submitted;
    this.phase = 'checking';
    this.uncertain = false;
    this.notSent = false;
    this.skipped = [];
    try {
      const before = aliases(await fetchSshVault(rpc));
      if (seq !== this.requests.sequence) return false;
      this.phase = 'sending';
      const result = await importSshServers(rpc, submitted);
      if (seq !== this.requests.sequence) return false;
      this.receipt = { before, submitted, imported: importedSshAliases(result.imported), skipped: result.skipped };
    } catch (error) {
      if (this.submissionId !== seq || this.submission === null) return false;
      if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error as Error)) {
        this.notSent = true;
        this.uncertain = false;
        if (seq === this.requests.sequence) this.phase = 'ready';
        else this.restoreSelection();
        return false;
      }
      if (seq !== this.requests.sequence) return false;
      this.available = !isUnknownMethodError(error);
      this.importUnsupported = !this.available && this.phase === 'sending';
      this.uncertain = this.available && this.phase === 'sending';
      this.phase = 'failed';
      if (!this.uncertain) return false;
    }
    this.selected = [];
    return this.refresh(rpc, update);
  }

  async retry(rpc: SshVaultRpcCaller, update: (snapshot: SshVaultFullSnapshot) => void): Promise<boolean> {
    if (this.phase === 'refreshFailed') return this.refresh(rpc, update);
    return this.load(rpc);
  }

  private async refresh(rpc: SshVaultRpcCaller, update: (snapshot: SshVaultFullSnapshot) => void): Promise<boolean> {
    const seq = ++this.requests.sequence;
    this.phase = 'refreshing';
    try {
      const snapshot = await fetchSshVault(rpc);
      if (seq !== this.requests.sequence) return false;
      update(snapshot);
      if (this.receipt) return this.finish(snapshot);
      this.phase = 'idle';
      return this.load(rpc, snapshot);
    } catch {
      if (seq === this.requests.sequence) this.phase = 'refreshFailed';
      return false;
    }
  }

  private finish(snapshot: SshVaultFullSnapshot): boolean {
    const receipt = this.receipt;
    if (!receipt) return false;
    this.receipt = null;
    this.saved = aliases(snapshot);
    this.phase = 'ready';
    // The host checks the 500-server limit before duplicates, in submission order.
    const seen = new Set<string>(receipt.before);
    let count = Math.max(receipt.before.length, this.saved.length - receipt.imported.length);
    const skipped: SkippedSshServer[] = [];
    let imp = 0;
    let skip = 0;
    const recordSkip = (alias: string): void => {
      const lower = alias.toLowerCase();
      const importedLater = receipt.imported.slice(imp).some(
        (name: string): boolean => name.toLowerCase() === lower,
      );
      const existing = seen.has(lower) || (!importedLater && this.saved.includes(lower));
      skipped.push({
        alias,
        reason: count >= SSH_SERVER_LIMIT ? 'full' : existing ? 'existing' : 'invalid',
      });
    };
    for (let i = 0; i < receipt.submitted.length; i++) {
      const alias = receipt.submitted[i].alias;
      const lower = alias.toLowerCase();
      const impAlias = imp < receipt.imported.length ? receipt.imported[imp] : undefined;
      const skipAlias = skip < receipt.skipped.length ? receipt.skipped[skip] : undefined;
      const matchImp = impAlias !== undefined && (impAlias.length === 0 || impAlias.toLowerCase() === lower);
      const matchSkip = skipAlias !== undefined && skipAlias.toLowerCase() === lower;
      let takeImp = false;
      if (matchImp && !matchSkip) {
        takeImp = true;
      } else if (matchImp && matchSkip) {
        const exactImp = impAlias === alias;
        const exactSkip = skipAlias === alias;
        if (exactImp !== exactSkip) {
          takeImp = exactImp;
        } else {
          takeImp = count < SSH_SERVER_LIMIT && !seen.has(lower);
        }
      }
      if (takeImp) {
        count++;
        seen.add(lower);
        imp++;
      } else if (matchSkip && skipAlias !== undefined) {
        recordSkip(skipAlias);
        skip++;
      }
    }
    while (skip < receipt.skipped.length) {
      recordSkip(receipt.skipped[skip]);
      skip++;
    }
    this.skipped = skipped;
    return skipped.length === 0;
  }
}
