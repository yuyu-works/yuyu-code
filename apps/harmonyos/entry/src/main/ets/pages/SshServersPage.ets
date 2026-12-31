// Managed SSH Vault management page (`g11-computers`) — 1:1 parity with mobile hi-fi & iOS PR #222.
// Covers servers, SHA256 host-key fingerprint verification & mismatch replacement guard,
// credentials (key/password/agent), active leases, active SSH port forwards, and searchable audit log.

import { LengthMetrics } from '@kit.ArkUI';
import { pasteboard } from '@kit.BasicServicesKit';
import type {
  HostSummary,
  SshAccessLease,
  SshAgentProvider,
  SshAuditRecord,
  SshAuthType,
  SshCredentialMeta,
  SshCredentialUpsertInput,
  SshPortForward,
  SshProbeResult,
  SshProbeStatus,
  SshServerTier,
  SshServerUpsertInput,
  SshTrustHostKeyEntry,
  SshVaultFullSnapshot,
  SshVaultServer,
} from '@yuyu/kit';
import {
  activeSshVaultCredentials,
  activeSshVaultServers,
  canTrustSshProbes,
  visibleInlineText,
  sshPortFrom,
  sshServerEndpoint,
  trustableSshHostKeyEntries,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { showAppAlert } from '../state/AppAlert';
import { credentialSaveCheck, serverSaveCheck, sshSaveProblem } from '../state/SshVaultEdits';
import type { SshSaveCheck, SshSaveProblem } from '../state/SshVaultEdits';
import { securityLock } from '../state/SecurityLockStore';
import { friendlyServiceErrorWords } from '../state/ErrorWords';
import {
  deleteSshCredential,
  deleteSshServers,
  exportSshAuditJsonl,
  fetchSshVault,
  listSshForwards,
  listSshLeases,
  probeSshServers,
  querySshAudit,
  revokeAllSshLeases,
  revokeSshLease,
  setSshVaultEnabled,
  SshVaultRpcCaller,
  stopSshForward,
  trustSshHostKeys,
  upsertSshCredential,
  upsertSshServer,
} from '../state/SshVaultProtocol';
import type { ThemePalette } from '../theme/Palette';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { classifyHostLoadFailure, hostLoadFailureReason, hostSettingsLoadFailedTitle } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import {
  sshDeleteCredentialMessage,
  sshDeleteCredentialTitle,
  sshEditOnComputer,
  sshImportText,
  sshProbeErrorBadgeText,
  sshProbeFailedDetailText,
  sshProbeGitOnlyBadgeText,
  sshProbeGitOnlyDetailText,
  sshProbeStatusIcon,
  sshProbeUnreachableBadgeText,
  sshSavedRefreshFailed,
  sshSaveNotice,
} from '../yuyu/YuyuSshText';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { SshConfigImportSheet } from '../components/SshConfigImportSheet';
import { SshConfigImport } from '../state/SshConfigImport';
import { Scrim } from '../components/Scrim';

type SshTierFilter = 'all' | 'standard' | 'production';
const SSH_TIER_FILTERS: SshTierFilter[] = ['all', 'standard', 'production'];
const SSH_AUTH_TYPES: SshAuthType[] = ['key', 'password', 'agent'];
type SshAuditFilter =
  'all' | 'exec' | 'read_file' | 'grant' | 'revoke' | 'list_ports' | 'port_forward' | 'blocked';
const SSH_AUDIT_FILTERS: SshAuditFilter[] =
  ['all', 'exec', 'read_file', 'grant', 'revoke', 'list_ports', 'port_forward', 'blocked'];

@Component
export struct SshServersPage {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  @ObjectLink @Watch('syncOnline') store: AppStore;
  @Prop @Watch('changeHost') hostId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onBack: () => void = () => {};

  @State viewMode: 'main' | 'server' | 'credentials' | 'audit' = 'main';
  @State loading: boolean = false;
  @State loadFailure: HostLoadFailure | null = null;
  @State savedRefreshFailed: boolean = false;
  private loadSeq: number = 0;
  private connectionSeq: number = 0;
  private wasOnline: boolean = false;
  private alive: boolean = false;
  private unsubConn: (() => void) | null = null;
  @State vault: SshVaultFullSnapshot | null = null;
  @State leases: SshAccessLease[] = [];
  @State forwards: SshPortForward[] = [];
  @State tierFilter: SshTierFilter = 'all';

  @State importer: SshConfigImport = new SshConfigImport();
  @State importOpen: boolean = false;

  private editorSeq: number = 0;
  private saveCheck: SshSaveCheck | undefined = undefined;
  @State saveProblem: SshSaveProblem = 'none';

  // Server editor state
  @State editingServerId: string = '';
  @State srvAlias: string = '';
  @State srvName: string = '';
  @State srvGroup: string = '';
  @State srvNote: string = '';
  @State srvHost: string = '';
  @State srvPort: string = '22';
  @State srvUsername: string = 'root';
  @State srvTier: SshServerTier = 'standard';
  @State srvCredentialId: string = '';
  @State srvBySshConfig: boolean = false;
  @State savingServer: boolean = false;
  @State deleteServerConfirmOpen: boolean = false;

  // Probe & SHA256 fingerprint verification sheet
  @State probing: boolean = false;
  @State probeResults: SshProbeResult[] = [];
  @State confirmedMismatchIds: string[] = [];
  @State verifySheetOpen: boolean = false;
  @State trustingKeys: boolean = false;

  // Credentials editor sheet
  @State credSheetOpen: boolean = false;
  @State editingCredId: string = '';
  @State credLabel: string = '';
  @State credAuthType: SshAuthType = 'key';
  @State credSecret: string = '';
  @State credPassphrase: string = '';
  @State credAgentProvider: SshAgentProvider = 'system';
  private editingAgent: SshCredentialMeta | undefined = undefined;
  @State savingCred: boolean = false;
  @State deletingCred: boolean = false;

  // Audit log state
  private auditSeq: number = 0;
  @State auditLoading: boolean = false;
  @State auditRecords: SshAuditRecord[] = [];
  @State auditSearch: string = '';
  @State auditActionFilter: SshAuditFilter = 'all';

  aboutToAppear(): void {
    this.alive = true;
    this.unsubConn = this.store.onHostConnectionChange((changedHostId: string): void => {
      if (changedHostId.length === 0 || changedHostId === this.hostId) {
        this.syncOnline();
      }
    });
    this.syncOnline();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.resetEditor();
    this.credSheetOpen = false;
    this.disconnect();
    if (this.unsubConn !== null) {
      this.unsubConn();
      this.unsubConn = null;
    }
  }

  private host(): HostSummary | undefined {
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.hostId) return this.store.hosts[i];
    }
    return undefined;
  }

  private isOnline(): boolean {
    const _rev = this.store.hostConnectionRev;
    void _rev;
    return this.store.isHostConnected(this.hostId);
  }

  private disconnect(): void {
    this.wasOnline = false;
    this.connectionSeq++;
    this.loadSeq++;
    this.loading = false;
    if (this.savingServer || this.savingCred) this.saveProblem = 'uncertain';
    this.savingServer = false;
    this.savingCred = false;
    this.deletingCred = false;
    this.trustingKeys = false;
    this.probing = false;
    this.verifySheetOpen = false;
    this.probeResults = [];
    this.confirmedMismatchIds = [];
    this.auditSeq++;
    this.auditLoading = false;
    this.auditRecords = [];
    this.importer.disconnect();
  }

  private changeHost(): void {
    this.disconnect();
    this.resetEditor();
    this.importer = new SshConfigImport();
    this.importOpen = false;
    this.viewMode = 'main';
    this.credSheetOpen = false;
    this.deleteServerConfirmOpen = false;
    this.auditSearch = '';
    this.auditActionFilter = 'all';
    this.leases = [];
    this.forwards = [];
    this.loadFailure = null;
    this.savedRefreshFailed = false;
    this.vault = null;
    this.syncOnline();
  }

  syncOnline(): void {
    if (!this.alive) return;
    const online = this.isOnline();
    if (online && !this.wasOnline) {
      this.wasOnline = true;
      void this.reloadAll();
      if (this.viewMode === 'audit') void this.loadAudit();
    } else if (!online && this.wasOnline) {
      this.disconnect();
    }
  }

  private rpc(): SshVaultRpcCaller {
    const hostId = this.hostId;
    return (method: string, params: Object | null): Promise<Object | null> =>
      this.store.requestHost(hostId, method, params);
  }

  private activeServers(): SshVaultServer[] {
    if (this.vault === null) return [];
    const all = activeSshVaultServers(this.vault.servers);
    if (this.tierFilter === 'all') return all;
    const out: SshVaultServer[] = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].tier === this.tierFilter) out.push(all[i]);
    }
    return out;
  }

  private activeCredentials(): SshCredentialMeta[] {
    return this.vault === null ? [] : activeSshVaultCredentials(this.vault.credentials);
  }

  private editingServer(): SshVaultServer | undefined {
    if (this.vault === null || this.editingServerId.length === 0) return undefined;
    for (let i = 0; i < this.vault.servers.length; i++) {
      if (this.vault.servers[i].id === this.editingServerId) return this.vault.servers[i];
    }
    return undefined;
  }

  private editingCredential(): SshCredentialMeta | undefined {
    return this.vault?.credentials.find((c: SshCredentialMeta): boolean => c.id === this.editingCredId);
  }

  private serverHasLease(serverId: string): boolean {
    for (let i = 0; i < this.leases.length; i++) {
      if (this.leases[i].serverIds.includes(serverId)) return true;
    }
    return false;
  }

  private serverHasMismatch(serverId: string): boolean {
    return this.vault !== null && this.vault.mismatchServerIds.includes(serverId);
  }

  private serverName(serverId: string, fallback: string): string {
    const server = this.vault?.servers.find((row: SshVaultServer): boolean => row.id === serverId);
    if (server !== undefined) return visibleInlineText(server.name?.trim() || server.alias);
    return visibleInlineText(fallback);
  }

  private authLabel(type: SshAuthType | 'key_file'): string {
    const strings = providersThemesStrings(this.lang);
    switch (type) {
      case 'password': return strings.sshCredPassword;
      case 'key_file': return strings.sshCredKeyFile;
      case 'agent': return strings.sshCredAgent;
      case 'key': return strings.sshCredKey;
      default: return sshEditOnComputer(this.lang);
    }
  }

  private agentLabel(provider: SshAgentProvider): string {
    if (provider === 'bitwarden') return 'Bitwarden';
    if (provider === '1password') return '1Password';
    const strings = providersThemesStrings(this.lang);
    return provider === 'custom' ? strings.sshAgentCustom : strings.sshAgentSystem;
  }

  private credentialLine(c: SshCredentialMeta): string {
    const label = this.authLabel(c.authType);
    return c.agentProvider === undefined ? label : `${label} · ${this.agentLabel(c.agentProvider)}`;
  }

  private auditLabel(action: string): string {
    const strings = providersThemesStrings(this.lang);
    switch (action) {
      case 'all': return strings.sshAuditFilterAll;
      case 'grant': return strings.sshAuditGrant;
      case 'revoke': return strings.sshAuditRevoke;
      case 'read_file': return strings.sshAuditReadFile;
      case 'exec': return strings.sshAuditExec;
      case 'list_ports': return strings.sshAuditListPorts;
      case 'port_forward': return strings.sshAuditPortForward;
      case 'blocked': return strings.sshAuditBlocked;
      default: return action;
    }
  }

  private applyVault(snapshot: SshVaultFullSnapshot): void {
    // An earlier refresh may still be waiting for leases or forwards.
    this.loadSeq++;
    this.loading = false;
    this.loadFailure = null;
    this.savedRefreshFailed = false;
    this.vault = snapshot;
  }

  private async applyMutation(request: Promise<SshVaultFullSnapshot>): Promise<boolean> {
    const connection = this.connectionSeq;
    try {
      const snapshot = await request;
      if (connection !== this.connectionSeq) return false;
      this.applyVault(snapshot);
      return true;
    } catch (err) {
      if (connection === this.connectionSeq) this.failed(err as Error);
      return false;
    }
  }

  private async reloadAll(afterSave: boolean = false): Promise<void> {
    if (!this.alive || !this.isOnline()) return;
    const seq = ++this.loadSeq;
    // A read already in flight when the write failed cannot settle its outcome.
    const check = !afterSave && this.saveProblem === 'uncertain' ? this.saveCheck : undefined;
    this.loading = true;
    this.loadFailure = null;
    this.savedRefreshFailed = false;
    try {
      const r = this.rpc();
      const snap = await fetchSshVault(r);
      if (seq !== this.loadSeq) return;
      if (afterSave) {
        this.applyVault(snap);
        return;
      }
      const ls = await listSshLeases(r).catch((): SshAccessLease[] => []);
      if (seq !== this.loadSeq) return;
      const fwds = await listSshForwards(r).catch((): SshPortForward[] => []);
      if (seq === this.loadSeq) {
        this.applyVault(snap);
        if (check && check === this.saveCheck) {
          const ids = check.matches(snap);
          if (ids.length === 1) {
            if (check.kind === 'server') this.editingServerId = ids[0];
            else this.editingCredId = ids[0];
          }
          this.saveProblem = ids.length > 1 ? 'ambiguous' : ids.length === 1 ? 'matched' : 'none';
          this.saveCheck = undefined;
        }
        this.leases = ls;
        this.forwards = fwds;
        const applied = this.loadSeq;
        void this.importer.load(r, snap).then((done: boolean) => {
          if (applied === this.loadSeq && done) this.importOpen = false;
        });
      }
    } catch (err) {
      if (seq === this.loadSeq) {
        this.loading = false;
        this.loadFailure = classifyHostLoadFailure(err);
        this.savedRefreshFailed = afterSave;
        if (!afterSave && this.importOpen) this.importer.phase = 'refreshFailed';
      }
    }
  }

  @Builder
  private ImportSheet() {
    SshConfigImportSheet({
      model: this.importer, rpc: this.rpc(), palette: this.palette,
      lang: this.lang, textScaleIndex: this.textScaleIndex,
      onVault: (snapshot: SshVaultFullSnapshot): void => {
        this.applyVault(snapshot);
        this.tierFilter = 'all';
      },
      onClose: (): void => { this.importOpen = false; },
    })
  }

  private resetEditor(): void {
    this.editorSeq++;
    this.savingServer = false;
    this.savingCred = false;
    this.saveProblem = 'none';
    this.saveCheck = undefined;
    this.credSecret = '';
    this.credPassphrase = '';
    this.editingAgent = undefined;
  }

  private canSave(): boolean {
    return this.alive && this.isOnline() && !this.savingServer && !this.savingCred &&
      this.saveProblem !== 'uncertain' && this.saveProblem !== 'ambiguous';
  }

  private async saveEntry(check: SshSaveCheck, send: () => Promise<Object>): Promise<void> {
    const connection = this.connectionSeq;
    const editor = this.editorSeq;
    this.saveCheck = check;
    this.saveProblem = 'none';
    this.savingServer = check.kind === 'server';
    this.savingCred = check.kind === 'credential';
    try {
      await send();
    } catch (error) {
      if (connection === this.connectionSeq && editor === this.editorSeq) {
        this.saveProblem = sshSaveProblem(error as Error);
        this.store.showToast(sshSaveNotice(this.saveProblem, this.lang), '', undefined, 'alert');
      }
      return;
    } finally {
      if (connection === this.connectionSeq && editor === this.editorSeq) {
        this.savingServer = false;
        this.savingCred = false;
      }
    }
    if (connection !== this.connectionSeq) return;
    if (editor === this.editorSeq) {
      this.resetEditor();
      if (check.kind === 'server') this.viewMode = 'main';
      else this.credSheetOpen = false;
    }
    await this.reloadAll(true);
  }

  private openAddServer(): void {
    this.resetEditor();
    this.editingServerId = '';
    this.srvAlias = '';
    this.srvName = '';
    this.srvGroup = '';
    this.srvNote = '';
    this.srvHost = '';
    this.srvPort = '22';
    this.srvUsername = 'root';
    this.srvTier = 'standard';
    this.srvCredentialId = '';
    this.srvBySshConfig = false;
    this.viewMode = 'server';
  }

  private openServerDetail(s: SshVaultServer): void {
    this.resetEditor();
    this.editingServerId = s.id;
    this.srvAlias = s.alias;
    this.srvName = s.name ?? '';
    this.srvHost = s.host;
    this.srvPort = `${s.port}`;
    this.srvUsername = s.username;
    this.srvTier = s.tier;
    this.srvCredentialId = s.credentialId ?? '';
    this.srvGroup = s.groups[0] ?? '';
    this.srvNote = s.note ?? '';
    this.srvBySshConfig = s.signsInBySshConfig === true;
    this.viewMode = 'server';
  }

  private async saveServer(): Promise<void> {
    if (!this.canSave() || !this.vault || this.viewMode !== 'server' || !this.srvHost.trim()) return;
    const port = sshPortFrom(this.srvPort);
    if (port === undefined) {
      this.store.showToast(providersThemesStrings(this.lang).sshPortInvalid, '', undefined, 'alert');
      return;
    }
    const current = this.editingServer();
    if (this.editingServerId && (!current || current.deletedAt !== undefined)) return;
    if (this.srvBySshConfig && !current?.fromSshConfig) return;
    const groups = current?.groups.slice(1) ?? [];
    if (this.srvGroup.trim()) groups.unshift(this.srvGroup.trim());
    const input: SshServerUpsertInput = {
      id: this.editingServerId || undefined,
      alias: current?.alias ?? (this.srvAlias.trim() || undefined),
      name: this.srvName.trim(),
      host: current?.fromSshConfig ? current.host : this.srvHost.trim(),
      port: current?.fromSshConfig ? current.port : port,
      username: current?.fromSshConfig ? current.username : this.srvUsername.trim(),
      tier: this.srvTier,
      credentialId: this.srvBySshConfig ? undefined : this.srvCredentialId || undefined,
      signsInBySshConfig: this.srvBySshConfig,
      groups,
      note: this.srvNote.trim(),
    };
    const check = serverSaveCheck(input, this.vault);
    if (!input.id && !input.alias) {
      // The computer generates an alias for a new address. A lost reply must not create it twice.
      const known = new Set(this.vault.servers.map((row: SshVaultServer): string => row.id));
      check.matches = (snapshot: SshVaultFullSnapshot): string[] => snapshot.servers.filter(
        (row: SshVaultServer): boolean => !row.deletedAt && !known.has(row.id) &&
          row.host === input.host && row.port === input.port && row.username === input.username &&
          (row.name ?? '') === input.name,
      ).map((row: SshVaultServer): string => row.id);
    }
    await this.saveEntry(check, () => upsertSshServer(this.rpc(), input));
  }

  private async confirmDeleteServer(): Promise<void> {
    if (this.editingServerId.length === 0) return;
    const editor = this.editorSeq;
    this.deleteServerConfirmOpen = false;
    if (await this.applyMutation(deleteSshServers(this.rpc(), [this.editingServerId])) && editor === this.editorSeq) {
      this.resetEditor();
      this.editingServerId = '';
      this.viewMode = 'main';
    }
  }

  private async probeIds(ids: string[]): Promise<void> {
    if (this.probing || this.trustingKeys || !this.isOnline() || ids.length === 0) return;
    const connection = this.connectionSeq;
    this.probing = true;
    this.confirmedMismatchIds = [];
    try {
      const probes = await probeSshServers(this.rpc(), ids);
      if (connection !== this.connectionSeq) return;
      this.probeResults = probes;
      if (this.probeResults.length > 0) {
        this.verifySheetOpen = true;
      } else {
        this.store.showToast(providersThemesStrings(this.lang).sshCheckEmpty, '', undefined, 'alert');
      }
      void this.reloadAll();
    } catch (err) {
      if (connection === this.connectionSeq) this.failed(err as Error);
    } finally {
      if (connection === this.connectionSeq) this.probing = false;
    }
  }

  private toggleMismatchConfirm(serverId: string, on: boolean): void {
    const next = this.confirmedMismatchIds.filter((id: string) => id !== serverId);
    if (on) next.push(serverId);
    this.confirmedMismatchIds = next;
  }

  private async commitTrustKeys(): Promise<void> {
    if (this.trustingKeys || this.probing || !this.isOnline()) return;
    const entries: SshTrustHostKeyEntry[] = trustableSshHostKeyEntries(
      this.probeResults,
      this.confirmedMismatchIds,
    );
    if (entries.length === 0) return;
    const connection = this.connectionSeq;
    this.trustingKeys = true;
    if (await this.applyMutation(trustSshHostKeys(this.rpc(), entries))) {
      this.verifySheetOpen = false;
      this.probeResults = [];
      this.confirmedMismatchIds = [];
    }
    if (connection === this.connectionSeq) this.trustingKeys = false;
  }

  private openAddCredential(): void {
    this.resetEditor();
    this.editingCredId = '';
    this.credLabel = '';
    this.credAuthType = 'key';
    this.credAgentProvider = 'system';
    this.credSheetOpen = true;
  }

  private openEditCredential(c: SshCredentialMeta): void {
    if (c.authType === 'key_file' || c.agentProvider === 'bitwarden') {
      this.store.showToast(sshEditOnComputer(this.lang), '', undefined, 'info');
      return;
    }
    this.resetEditor();
    this.editingAgent = c.authType === 'agent' ? c : undefined;
    this.editingCredId = c.id;
    this.credLabel = c.label;
    this.credAuthType = c.authType;
    this.credAgentProvider = c.agentProvider ?? 'system';
    this.credSheetOpen = true;
  }

  private async saveCredential(): Promise<void> {
    if (!this.canSave() || !this.vault || !this.credSheetOpen || !this.credLabel.trim()) return;
    const input: SshCredentialUpsertInput = {
      id: this.editingCredId || undefined,
      label: this.credLabel.trim(),
      authType: this.credAuthType,
      secret: this.credAuthType === 'agent' ? undefined : this.credSecret || undefined,
      passphrase: this.credAuthType === 'key' && this.credSecret.trim() ? this.credPassphrase || undefined : undefined,
      agentProvider: this.credAuthType === 'agent' ? this.credAgentProvider : undefined,
      customAgentSocket: this.credAuthType === 'agent' && this.editingAgent?.agentProvider === this.credAgentProvider
        ? this.editingAgent?.customAgentSocket : undefined,
      agentPublicKey: this.credAuthType === 'agent' && this.editingAgent?.agentProvider === this.credAgentProvider
        ? this.editingAgent?.agentPublicKey : undefined,
    };
    await this.saveEntry(credentialSaveCheck(input, this.vault), () => upsertSshCredential(this.rpc(), input));
  }

  private credentialDismissal(): () => void {
    const editor = this.editorSeq;
    return (): void => {
      if (editor !== this.editorSeq) return;
      // Invalidate callbacks now. ArkUI disallows state changes inside onWillDisappear.
      const closed = ++this.editorSeq;
      void Promise.resolve().then(() => {
        if (closed === this.editorSeq) this.resetEditor();
      });
    };
  }

  private failed(err: Error): void {
    this.store.showToast(friendlyServiceErrorWords(err, this.lang, 'ssh'), '', undefined, 'alert');
  }

  private async refreshAfterChange(request: Promise<void>): Promise<void> {
    const connection = this.connectionSeq;
    try {
      await request;
    } catch (err) {
      if (connection === this.connectionSeq) this.failed(err as Error);
    }
    if (connection === this.connectionSeq) await this.reloadAll();
  }

  private async revokeAllLeases(): Promise<void> {
    if (this.isOnline()) await this.refreshAfterChange(revokeAllSshLeases(this.rpc()));
  }

  private async revokeLease(id: string): Promise<void> {
    if (this.isOnline()) await this.refreshAfterChange(revokeSshLease(this.rpc(), id));
  }

  private async stopForward(id: string): Promise<void> {
    if (this.isOnline()) await this.refreshAfterChange(stopSshForward(this.rpc(), id));
  }

  private askRemoveCredential(item: SshCredentialMeta): void {
    const connection = this.connectionSeq;
    const hostId = this.hostId;
    const current = (): boolean => this.alive && this.hostId === hostId && connection === this.connectionSeq &&
      this.viewMode === 'credentials' && !this.credSheetOpen && !this.deletingCred && this.isOnline() &&
      this.activeCredentials().some((c: SshCredentialMeta) =>
        c.id === item.id && c.updatedAt === item.updatedAt && c.label === item.label);
    if (!current()) return;
    const words = providersThemesStrings(this.lang);
    showAppAlert(this.getUIContext(), {
      title: sshDeleteCredentialTitle(item.label, this.lang),
      message: sshDeleteCredentialMessage(this.lang),
      primaryButton: { value: words.cancel, action: (): void => {} },
      secondaryButton: {
        value: words.deleteLabel,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.removeCredential(item.id); },
      },
    }, current, (): void => this.askRemoveCredential(item));
  }

  private async removeCredential(id: string): Promise<void> {
    if (this.deletingCred) return;
    const connection = this.connectionSeq;
    this.deletingCred = true;
    try {
      await this.applyMutation(deleteSshCredential(this.rpc(), id));
    } finally {
      if (connection === this.connectionSeq) this.deletingCred = false;
    }
  }

  private async loadAudit(): Promise<void> {
    if (!this.isOnline()) return;
    const seq = ++this.auditSeq;
    this.auditLoading = true;
    try {
      const records = await querySshAudit(this.rpc(), {
        query: this.auditSearch,
        action: this.auditActionFilter === 'all' ? undefined : this.auditActionFilter,
        limit: 100,
      });
      if (seq === this.auditSeq) this.auditRecords = records;
    } catch (err) {
      if (seq === this.auditSeq) this.failed(err as Error);
    } finally {
      if (seq === this.auditSeq) this.auditLoading = false;
    }
  }

  private async exportAudit(): Promise<void> {
    if (!this.isOnline() || securityLock.isLocked || !this.store.inForeground) return;
    const locks = securityLock.lockCount;
    const connection = this.connectionSeq;
    try {
      const jsonl = await exportSshAuditJsonl(this.rpc());
      if (connection !== this.connectionSeq || securityLock.isLocked || locks !== securityLock.lockCount ||
        !this.store.inForeground || !this.isOnline() || this.viewMode !== 'audit') return;
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, jsonl);
      await pasteboard.getSystemPasteboard().setData(data);
      if (connection !== this.connectionSeq) return;
      this.store.showToast(providersThemesStrings(this.lang).sshAuditExported, '', undefined, 'copy');
    } catch (err) {
      if (connection === this.connectionSeq) this.failed(err as Error);
    }
  }

  private copyText(text: string): void {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard.getSystemPasteboard().setData(data);
      this.store.showToast(providersThemesStrings(this.lang).copied, '', undefined, 'copy');
    } catch {
      // Ignore clipboard failures.
    }
  }

  private formatTimestamp(ms: number): string {
    if (ms <= 0) return '';
    const d = new Date(ms);
    const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  private probeStatusBadge(status: SshProbeStatus): string {
    if (status === 'matched') return providersThemesStrings(this.lang).sshVerifiedBadge;
    if (status === 'auth_failed') return providersThemesStrings(this.lang).sshCheckSignInFailed;
    if (status === 'mismatch') return providersThemesStrings(this.lang).sshMismatchBadge;
    if (status === 'unverified') return providersThemesStrings(this.lang).sshUnverifiedBadge;
    if (status === 'git_only') return sshProbeGitOnlyBadgeText(this.lang);
    if (status === 'unreachable') return sshProbeUnreachableBadgeText(this.lang);
    return sshProbeErrorBadgeText(this.lang);
  }

  private probeStatusColor(status: SshProbeStatus): string {
    if (status === 'matched') return this.palette.success;
    if (status === 'auth_failed' || status === 'mismatch' || status === 'unreachable' || status === 'error') {
      return this.palette.danger;
    }
    if (status === 'git_only') return this.palette.info;
    return this.palette.warning;
  }

  private probeStatusTint(status: SshProbeStatus): string {
    if (status === 'matched') return this.palette.successTint;
    if (status === 'auth_failed' || status === 'mismatch' || status === 'unreachable' || status === 'error') {
      return this.palette.dangerTint;
    }
    if (status === 'git_only') return this.palette.infoTint;
    return this.palette.warningTint;
  }

  @Builder
  private VerifyHostKeysSheet() {
    Column({ space: 14 }) {
      Text(providersThemesStrings(this.lang).sshVerifySheetTitle)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      Scroll() {
        Column({ space: 12 }) {
          ForEach(this.probeResults, (pr: SshProbeResult) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Text(this.serverName(pr.serverId, pr.alias))
                  .fontSize(scaledFont(15, this.textScaleIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1)
                Row({ space: 4 }) {
                  YuyuIcon({
                    icon: sshProbeStatusIcon(pr.status),
                    iconSize: 12,
                    tint: this.probeStatusColor(pr.status),
                  })
                  Text(this.probeStatusBadge(pr.status))
                    .fontSize(scaledFont(11.5, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.probeStatusColor(pr.status))
                }
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(999)
                .backgroundColor(this.probeStatusTint(pr.status))
              }
              .width('100%')

              if (pr.status === 'matched') {
                Text(providersThemesStrings(this.lang).sshVerifyMatched)
                  .fontSize(scaledFont(13, this.textScaleIndex))
                  .fontColor(this.palette.success)
                  .width('100%')
              }

              if (pr.status === 'git_only') {
                Row({ space: 6 }) {
                  YuyuIcon({
                    icon: sshProbeStatusIcon(pr.status),
                    iconSize: 15,
                    tint: this.palette.info,
                  })
                  Text(pr.error !== undefined ? friendlyServiceErrorWords(pr.error, this.lang, 'ssh') : sshProbeGitOnlyDetailText(this.lang))
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                    .layoutWeight(1)
                }
                .width('100%')
                .alignItems(VerticalAlign.Top)
              }

              if (pr.status !== 'git_only' && pr.expectedFingerprint !== undefined) {
                Column({ space: 3 }) {
                  Text(providersThemesStrings(this.lang).sshVerifyExpected)
                    .fontSize(scaledFont(11.5, this.textScaleIndex))
                    .fontColor(this.palette.ink3)
                  Text(`${pr.expectedAlgorithm ?? ''} ${pr.expectedFingerprint}`.trim())
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .width('100%')
                    .padding(8)
                    .borderRadius(8)
                    .backgroundColor(this.palette.subtle)
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
              }

              if (pr.status !== 'git_only' && pr.receivedFingerprint !== undefined) {
                Column({ space: 3 }) {
                  Text(providersThemesStrings(this.lang).sshVerifyReceived)
                    .fontSize(scaledFont(11.5, this.textScaleIndex))
                    .fontColor(this.palette.ink3)
                  Text(`${pr.receivedAlgorithm ?? ''} ${pr.receivedFingerprint}`.trim())
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(pr.status === 'mismatch' ? this.palette.danger : this.palette.ink)
                    .width('100%')
                    .padding(8)
                    .borderRadius(8)
                    .backgroundColor(pr.status === 'mismatch' ? this.palette.dangerTint : this.palette.subtle)
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
              }

              if (pr.status === 'mismatch') {
                Column({ space: 8 }) {
                  Text(providersThemesStrings(this.lang).sshVerifyMismatchWarn)
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontColor(this.palette.danger)
                    .width('100%')
                  Row({ space: 10 }) {
                    Text(providersThemesStrings(this.lang).sshVerifyReplaceToggle)
                      .fontSize(scaledFont(13, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1)
                    Toggle({
                      type: ToggleType.Switch,
                      isOn: this.confirmedMismatchIds.includes(pr.serverId),
                    })
                      .selectedColor(this.palette.switchOn)
                      .onChange((isOn: boolean) => this.toggleMismatchConfirm(pr.serverId, isOn))
                  }
                  .width('100%')
                }
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.palette.dangerTint)
                .border({ width: 0.5, color: this.palette.dangerBorder })
              }

              if (pr.status === 'unreachable' || pr.status === 'error') {
                Text(pr.error !== undefined ? friendlyServiceErrorWords(pr.error, this.lang, 'ssh') : sshProbeFailedDetailText(this.lang))
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.danger)
                  .width('100%')
              } else if (pr.status !== 'git_only' && pr.error !== undefined) {
                Text(friendlyServiceErrorWords(pr.error, this.lang, 'ssh'))
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.danger)
                  .width('100%')
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.desk)
          }, (pr: SshProbeResult) => pr.serverId)
        }
        .width('100%')
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.TopStart)

      Row({ space: 10 }) {
        Button(providersThemesStrings(this.lang).close)
          .layoutWeight(1)
          .height(42)
          .borderRadius(12)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onClick(() => { this.verifySheetOpen = false; })

        Button() {
          if (this.trustingKeys) {
            TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
          } else {
            Text(providersThemesStrings(this.lang).sshVerifyTrustBtn)
              .fontSize(scaledFont(14.5, this.textScaleIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
          }
        }
        .layoutWeight(1)
        .height(42)
        .borderRadius(12)
        .backgroundColor(this.palette.control)
        .enabled(canTrustSshProbes(this.probeResults, this.confirmedMismatchIds) && !this.trustingKeys)
        .onClick(() => { void this.commitTrustKeys(); })
      }
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  private agentProviders(): SshAgentProvider[] {
    // The editor can preserve a custom socket, but cannot configure a new one.
    return this.editingAgent?.agentProvider === 'custom' ? ['system', '1password', 'custom'] : ['system', '1password'];
  }

  @Builder
  private SaveFeedback() {
    if (this.saveProblem !== 'none') {
      Row({ space: 8 }) {
        Text(sshSaveNotice(this.saveProblem, this.lang))
          .fontSize(scaledFont(13, this.textScaleIndex)).fontColor(this.palette.ink2).layoutWeight(1)
        if (this.saveProblem === 'uncertain') {
          Button(hostAdminStrings(this.lang).refresh)
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .enabled(!this.loading && this.isOnline()).onClick(() => { void this.reloadAll(); })
        }
      }.width('100%')
    }
  }

  @Builder
  private PassphraseField() {
    TextInput({
      text: this.credPassphrase,
      placeholder: providersThemesStrings(this.lang).sshCredPassphrasePlaceholder,
    })
      .type(InputType.Password)
      .height(40)
      .fontSize(scaledFont(14, this.textScaleIndex))
      .fontColor(this.palette.ink)
      .placeholderColor(this.palette.faint)
      .backgroundColor(this.palette.subtle)
      .borderRadius(10)
      .enabled(!this.savingCred)
      .onChange((v: string) => { if (!this.savingCred) this.credPassphrase = v; })
  }

  @Builder
  private CredentialEditorSheet() {
    Column({ space: 12 }) {
      Text(this.editingCredId.length > 0
        ? providersThemesStrings(this.lang).sshEditCredential
        : providersThemesStrings(this.lang).sshAddCredential)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      TextInput({
        text: this.credLabel,
        placeholder: providersThemesStrings(this.lang).sshCredLabel,
      })
        .height(42)
        .fontSize(scaledFont(14.5, this.textScaleIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .enabled(!this.savingCred)
        .onChange((v: string) => { if (!this.savingCred) this.credLabel = v; })

      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(SSH_AUTH_TYPES, (t: SshAuthType) => {
          Button(this.authLabel(t))
            .height(34)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .margin({ right: 8, bottom: 6 })
            .fontSize(scaledFont(13, this.textScaleIndex))
            .fontColor(this.credAuthType === t ? this.palette.onFill : this.palette.ink)
            .backgroundColor(this.credAuthType === t ? this.palette.control : this.palette.subtle)
            .onClick(() => {
              if (!this.savingCred && this.credAuthType !== t) {
                this.credSecret = '';
                this.credPassphrase = '';
                this.credAuthType = t;
              }
            })
        }, (t: SshAuthType) => `${t}:${this.lang}`)
      }
      .width('100%')

      if (this.credAuthType === 'agent') {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.agentProviders(), (p: SshAgentProvider) => {
            Button(this.agentLabel(p))
              .height(32)
              .padding({ left: 12, right: 12 })
              .borderRadius(999)
              .margin({ right: 8, bottom: 6 })
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontColor(this.credAgentProvider === p ? this.palette.onFill : this.palette.ink)
              .backgroundColor(this.credAgentProvider === p ? this.palette.control : this.palette.subtle)
              .onClick(() => { if (!this.savingCred) this.credAgentProvider = p; })
          }, (p: SshAgentProvider) => `${p}:${this.lang}`)
        }
        .width('100%')
      } else {
        if (this.credAuthType === 'key') {
          TextArea({
            text: this.credSecret,
            placeholder: providersThemesStrings(this.lang).sshCredSecretPlaceholder,
          })
            .height(100)
            .fontSize(scaledFont(12.5, this.textScaleIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.savingCred)
            .onChange((v: string) => {
              if (this.savingCred) return;
              this.credSecret = v;
              if (!v.trim()) this.credPassphrase = '';
            })

          if (this.credSecret.trim().length > 0) {
            this.PassphraseField()
          }
        } else {
          TextInput({
            text: this.credSecret,
            placeholder: providersThemesStrings(this.lang).sshCredPasswordPlaceholder,
          })
            .type(InputType.Password)
            .height(42)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.savingCred)
            .onChange((v: string) => { if (!this.savingCred) this.credSecret = v; })
        }

        if (this.editingCredential()?.authType === this.credAuthType) {
          Text(providersThemesStrings(this.lang).sshCredRotateHint)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
        }
      }

      this.SaveFeedback()
      Button() {
        if (this.savingCred) {
          TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
        } else {
          Text(providersThemesStrings(this.lang).save)
            .fontSize(scaledFont(15, this.textScaleIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
        }
      }
      .width('100%')
      .height(44)
      .borderRadius(12)
      .backgroundColor(this.palette.control)
      .enabled(this.credLabel.trim().length > 0 && this.canSave())
      .onClick(() => { void this.saveCredential(); })
    }
    .enabled(!this.savingCred)
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private LoadFailureCard() {
    if (this.loadFailure !== null) {
      if (!this.savedRefreshFailed && this.loadFailure.kind === 'older') {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 })
          Text(hostAdminStrings(this.lang).olderHostNotice)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1)
        }
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
      } else {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong })
            Text(this.savedRefreshFailed ? sshSavedRefreshFailed(this.lang) : hostSettingsLoadFailedTitle('sshServers', this.lang))
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.dangerStrong)
              .layoutWeight(1)
          }
          .width('100%')
          if (!this.savedRefreshFailed) {
            Text(hostLoadFailureReason(this.loadFailure, this.lang, undefined, this.store.hostById(this.hostId)?.name))
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontColor(this.palette.ink2)
              .width('100%')
          }
          Row() {
            Button(hostAdminStrings(this.lang).retry)
              .height(34)
              .padding({ left: 14, right: 14 })
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(10)
              .enabled(!this.loading)
              .onClick((): void => { void this.reloadAll(); })
          }
          .width('100%')
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.dangerTint)
        .border({ width: 0.5, color: this.palette.dangerBorder })
      }
    }
  }

  @Builder
  private MainBody() {
    Scroll() {
      Column({ space: 14 }) {
        if (!this.isOnline()) {
          Text(providersThemesStrings(this.lang).offlineHint)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink2)
            .width('100%')
            .padding(16)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
        } else {
          Column({ space: 14 }) {
            this.LoadFailureCard()

            if (this.vault === null) {
              if (this.loadFailure === null) {
                Row({ space: 10 }) {
                  TurnDots({ phase: 'fetch', color: this.palette.ink3, dotGridSize: 14 })
                  Text(providersThemesStrings(this.lang).loading)
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding(24)
              }
            } else {
              // Master toggle
              Row({ space: 12 }) {
                Column({ space: 3 }) {
                  Text(providersThemesStrings(this.lang).sshEnableTitle)
                    .fontSize(scaledFont(15.5, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                  Text(providersThemesStrings(this.lang).sshEnableSub)
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontColor(this.palette.ink3)
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1)

                Toggle({ type: ToggleType.Switch, isOn: this.vault!.enabled })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean) => {
                    void this.applyMutation(setSshVaultEnabled(this.rpc(), isOn));
                  })
              }
              .width('100%')
              .padding(16)
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })

              // Red host-key mismatch alert banner
              if (this.vault!.mismatchServerIds.length > 0) {
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 18, tint: this.palette.danger })
                  Column({ space: 2 }) {
                    Text(providersThemesStrings(this.lang).sshMismatchBannerTitle)
                      .fontSize(scaledFont(14, this.textScaleIndex))
                      .fontWeight(600)
                      .fontColor(this.palette.danger)
                    Text(providersThemesStrings(this.lang).sshMismatchBannerBody
                      .replace('{n}', `${this.vault!.mismatchServerIds.length}`))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.ink2)
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)

                  Button(providersThemesStrings(this.lang).sshProbeVerify)
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontColor('#FFFFFF')
                    .backgroundColor(this.palette.danger)
                    .borderRadius(999)
                    .height(30)
                    .padding({ left: 10, right: 10 })
                    .onClick(() => { void this.probeIds(this.vault!.mismatchServerIds); })
                }
                .width('100%')
                .padding(14)
                .borderRadius(14)
                .backgroundColor(this.palette.dangerTint)
                .border({ width: 0.5, color: this.palette.dangerBorder })
              }

              // Allow a whole filter to wrap when the labels no longer fit side by side.
              Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
                ForEach(SSH_TIER_FILTERS,
                  (f: SshTierFilter) => {
                    Button(f === 'all'
                      ? providersThemesStrings(this.lang).sshTierAll
                      : f === 'standard'
                        ? providersThemesStrings(this.lang).sshTierStandard
                        : providersThemesStrings(this.lang).sshTierProduction)
                      .constraintSize({ minHeight: 32 })
                      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                      .fontSize(scaledFont(13, this.textScaleIndex))
                      .fontColor(this.tierFilter === f ? this.palette.onFill : this.palette.ink2)
                      .backgroundColor(this.tierFilter === f ? this.palette.control : this.palette.card)
                      .border({ width: 0.5, color: this.tierFilter === f ? this.palette.control : this.palette.line })
                      .borderRadius(999)
                      .onClick(() => { this.tierFilter = f; })
                  }, (f: string) => f)
              }
              .width('100%')

              if (this.importer.available && this.loadFailure?.kind !== 'older') {
                Button(sshImportText(this.lang).title)
                  .width('100%').height(40).borderRadius(12)
                  .fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.primaryBg).enabled(!this.loading)
                  .onClick(() => {
                    this.importOpen = true;
                    const phase = this.importer.phase;
                    if (phase === 'idle' || phase === 'ready' || phase === 'failed') {
                      void this.importer.load(this.rpc());
                    }
                  })
              }

              // Servers list
              Column({ space: 6 }) {
                Text(providersThemesStrings(this.lang).sshServersSection)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 })

                if (this.activeServers().length === 0) {
              Column({ space: 10 }) {
                Text(providersThemesStrings(this.lang).sshEmptyServers)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
                Button(providersThemesStrings(this.lang).sshAddServer)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontColor(this.palette.onFill)
                  .backgroundColor(this.palette.control)
                  .borderRadius(10)
                  .height(38)
                  .padding({ left: 16, right: 16 })
                  .onClick(() => this.openAddServer())
              }
              .width('100%')
              .padding(20)
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            } else if (this.activeServers().length > 0) {
              Column() {
                ForEach(this.activeServers(), (srv: SshVaultServer, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row({ space: 10 }) {
                    Column({ space: 4 }) {
                      Row({ space: 6 }) {
                        Text(visibleInlineText(srv.name?.trim() ? srv.name! : srv.alias))
                          .fontSize(scaledFont(15.5, this.textScaleIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                        if (srv.tier === 'production') {
                          Text(providersThemesStrings(this.lang).sshTierProduction)
                            .fontSize(scaledFont(11, this.textScaleIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.danger)
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(999)
                            .backgroundColor(this.palette.dangerTint)
                        }
                        if (this.serverHasLease(srv.id)) {
                          Text(providersThemesStrings(this.lang).sshLeasedBadge)
                            .fontSize(scaledFont(11, this.textScaleIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.success)
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(999)
                            .backgroundColor(this.palette.successTint)
                        }
                      }

                      Row({ space: 6 }) {
                        Text(visibleInlineText(sshServerEndpoint(srv)))
                          .fontSize(scaledFont(12.5, this.textScaleIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .constraintSize({ maxWidth: 200 })

                        Text(this.serverHasMismatch(srv.id)
                          ? providersThemesStrings(this.lang).sshMismatchBadge
                          : srv.hostKey !== undefined
                            ? providersThemesStrings(this.lang).sshVerifiedBadge
                            : providersThemesStrings(this.lang).sshUnverifiedBadge)
                          .fontSize(scaledFont(11, this.textScaleIndex))
                          .fontColor(this.serverHasMismatch(srv.id)
                            ? this.palette.danger
                            : srv.hostKey !== undefined
                              ? this.palette.success
                              : this.palette.warning)
                      }
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
                  }
                  .width('100%')
                  .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                  .onClick(() => this.openServerDetail(srv))
                }, (srv: SshVaultServer) => `${srv.id}:${srv.updatedAt}:${this.serverHasMismatch(srv.id)}:${srv.name ?? srv.alias}:${sshServerEndpoint(srv)}`)
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)

          // Active Leases
          if (this.leases.length > 0) {
            Column({ space: 6 }) {
              Row() {
                Text(providersThemesStrings(this.lang).sshActiveLeasesSection)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1)
                Button(providersThemesStrings(this.lang).sshRevokeAll)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontColor(this.palette.danger)
                  .backgroundColor(Color.Transparent)
                  .onClick(() => {
                    void this.revokeAllLeases();
                  })
              }
              .width('100%')
              .padding({ left: 4 })

              Column() {
                ForEach(this.leases, (l: SshAccessLease, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text(`${l.agentName} · ${l.serverAliases.join(', ')}`)
                        .fontSize(scaledFont(14, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      Text(`${l.level.toUpperCase()} · ${l.approvedByDevice}`)
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontColor(this.palette.ink3)
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Button(providersThemesStrings(this.lang).sshRevoke)
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.danger)
                      .backgroundColor(this.palette.dangerTint)
                      .borderRadius(999)
                      .height(30)
                      .padding({ left: 12, right: 12 })
                      .onClick(() => {
                        void this.revokeLease(l.id);
                      })
                  }
                  .width('100%')
                  .padding({ left: 16, right: 14, top: 12, bottom: 12 })
                }, (l: SshAccessLease) => l.id)
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            }
            .width('100%')
          }

          // Active SSH Port Forwards
          if (this.forwards.length > 0) {
            Column({ space: 6 }) {
              Text(providersThemesStrings(this.lang).sshActiveForwardsSection)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 })

              Column() {
                ForEach(this.forwards, (f: SshPortForward, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text(f.serverAlias)
                        .fontSize(scaledFont(14.5, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                      Text(`${f.localHost}:${f.localPort} → ${f.remoteHost}:${f.remotePort}`)
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Button(providersThemesStrings(this.lang).sshDisconnectForward)
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontColor(this.palette.danger)
                      .backgroundColor(this.palette.dangerTint)
                      .borderRadius(999)
                      .height(30)
                      .padding({ left: 12, right: 12 })
                      .onClick(() => {
                        void this.stopForward(f.id);
                      })
                  }
                  .width('100%')
                  .padding({ left: 16, right: 14, top: 12, bottom: 12 })
                }, (f: SshPortForward) => f.id)
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }

          // Credentials & Audit navigation card
          Column() {
            Row({ space: 12 }) {
              YuyuIcon({ icon: 'key', iconSize: 18, tint: this.palette.ink2 })
              Text(providersThemesStrings(this.lang).sshCredentialsRow)
                .fontSize(scaledFont(15, this.textScaleIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1)
              Text(`${this.activeCredentials().length}`)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.ink3)
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 14, bottom: 14 })
            .onClick(() => { this.viewMode = 'credentials'; })

            Divider().color(this.palette.lineSubtle).margin({ left: 46 })

            Row({ space: 12 }) {
              YuyuIcon({ icon: 'history', iconSize: 18, tint: this.palette.ink2 })
              Text(providersThemesStrings(this.lang).sshAuditRow)
                .fontSize(scaledFont(15, this.textScaleIndex))
                .fontColor(this.palette.ink)
                .layoutWeight(1)
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 14, bottom: 14 })
            .onClick(() => {
              this.viewMode = 'audit';
              void this.loadAudit();
            })
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
            }
          }
          .width('100%')
        }
      }
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  private ServerDetailBody() {
    Scroll() {
      Column({ space: 14 }) {
        Column({ space: 10 }) {
          Text(providersThemesStrings(this.lang).sshNameLabel)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          TextInput({ text: this.srvName, placeholder: this.srvAlias || this.srvHost })
            .placeholderColor(this.palette.faint)
            .height(40)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.savingServer)
            .onChange((v: string) => { if (!this.savingServer) this.srvName = v; })

          Row({ space: 8 }) {
            Column({ space: 4 }) {
              Text(providersThemesStrings(this.lang).sshHostLabel)
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.palette.ink3)
              TextInput({ text: this.srvHost, placeholder: '10.0.1.20' })
                .placeholderColor(this.palette.faint)
                .height(40)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(!this.savingServer && this.editingServer()?.fromSshConfig !== true)
                .onChange((v: string) => { if (!this.savingServer && this.editingServer()?.fromSshConfig !== true) this.srvHost = v; })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(3)

            Column({ space: 4 }) {
              Text(providersThemesStrings(this.lang).sshPortLabel)
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.palette.ink3)
              TextInput({ text: this.srvPort, placeholder: '22' })
                .placeholderColor(this.palette.faint)
                .type(InputType.Number)
                .height(40)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(!this.savingServer && this.editingServer()?.fromSshConfig !== true)
                .onChange((v: string) => { if (!this.savingServer && this.editingServer()?.fromSshConfig !== true) this.srvPort = v; })
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
          }
          .width('100%')

          Text(providersThemesStrings(this.lang).sshUsernameLabel)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          TextInput({ text: this.srvUsername, placeholder: 'ubuntu' })
            .placeholderColor(this.palette.faint)
            .height(40)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.savingServer && this.editingServer()?.fromSshConfig !== true)
            .onChange((v: string) => { if (!this.savingServer && this.editingServer()?.fromSshConfig !== true) this.srvUsername = v; })

          TextInput({ text: this.srvGroup, placeholder: providersThemesStrings(this.lang).sshGroupLabel })
            .placeholderColor(this.palette.faint)
            .height(40).fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle).borderRadius(10)
            .enabled(!this.savingServer)
            .onChange((v: string) => { if (!this.savingServer) this.srvGroup = v; })
          TextInput({ text: this.srvNote, placeholder: providersThemesStrings(this.lang).sshNoteLabel })
            .placeholderColor(this.palette.faint)
            .height(40).fontSize(scaledFont(14, this.textScaleIndex)).fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle).borderRadius(10)
            .enabled(!this.savingServer)
            .onChange((v: string) => { if (!this.savingServer) this.srvNote = v; })

          Text(providersThemesStrings(this.lang).sshTierLabel)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          Row({ space: 8 }) {
            Button(providersThemesStrings(this.lang).sshTierStandard)
              .layoutWeight(1)
              .height(36)
              .borderRadius(10)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontColor(this.srvTier === 'standard' ? this.palette.onFill : this.palette.ink)
              .backgroundColor(this.srvTier === 'standard' ? this.palette.control : this.palette.subtle)
              .onClick(() => { if (!this.savingServer) this.srvTier = 'standard'; })
            Button(providersThemesStrings(this.lang).sshTierProduction)
              .layoutWeight(1)
              .height(36)
              .borderRadius(10)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontColor(this.srvTier === 'production' ? '#FFFFFF' : this.palette.danger)
              .backgroundColor(this.srvTier === 'production' ? this.palette.danger : this.palette.dangerTint)
              .onClick(() => { if (!this.savingServer) this.srvTier = 'production'; })
          }
          .width('100%')

          Text(providersThemesStrings(this.lang).sshCredentialLabel)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          Flex({ wrap: FlexWrap.Wrap }) {
            if (this.editingServer()?.fromSshConfig === true) {
              Button(providersThemesStrings(this.lang).sshConfigSignIn)
                .height(32)
                .padding({ left: 12, right: 12 })
                .borderRadius(999)
                .margin({ right: 8, bottom: 6 })
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontColor(this.srvBySshConfig ? this.palette.onFill : this.palette.ink)
                .backgroundColor(this.srvBySshConfig ? this.palette.control : this.palette.subtle)
                .onClick(() => {
                  if (this.savingServer) return;
                  this.srvCredentialId = '';
                  this.srvBySshConfig = true;
                })
            }

            Button(providersThemesStrings(this.lang).sshNoCredential)
              .height(32)
              .padding({ left: 12, right: 12 })
              .borderRadius(999)
              .margin({ right: 8, bottom: 6 })
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontColor(this.srvCredentialId.length === 0 && !this.srvBySshConfig ? this.palette.onFill : this.palette.ink)
              .backgroundColor(this.srvCredentialId.length === 0 && !this.srvBySshConfig ? this.palette.control : this.palette.subtle)
              .onClick(() => {
                if (this.savingServer) return;
                this.srvCredentialId = '';
                this.srvBySshConfig = false;
              })

            ForEach(this.activeCredentials(), (c: SshCredentialMeta) => {
              Button(c.label)
                .height(32)
                .padding({ left: 12, right: 12 })
                .borderRadius(999)
                .margin({ right: 8, bottom: 6 })
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontColor(this.srvCredentialId === c.id ? this.palette.onFill : this.palette.ink)
                .backgroundColor(this.srvCredentialId === c.id ? this.palette.control : this.palette.subtle)
                .onClick(() => {
                  if (this.savingServer) return;
                  this.srvCredentialId = c.id;
                  this.srvBySshConfig = false;
                })
            }, (c: SshCredentialMeta) => `${c.id}:${c.updatedAt}:${c.label}`)
          }
          .width('100%')

          this.SaveFeedback()
          Button() {
            if (this.savingServer) {
              TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
            } else {
              Text(providersThemesStrings(this.lang).save)
                .fontSize(scaledFont(15, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill)
            }
          }
          .width('100%')
          .height(44)
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .enabled(this.srvHost.trim().length > 0 && this.canSave())
          .onClick(() => { void this.saveServer(); })
        }
        .width('100%')
        .padding(16)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Pinned host key section (existing servers)
        if (this.editingServer() !== undefined) {
          Column({ space: 10 }) {
            Text(providersThemesStrings(this.lang).sshHostKeySection)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .width('100%')

            if ((this.editingServer() as SshVaultServer).hostKey !== undefined) {
              Column({ space: 4 }) {
                Text(providersThemesStrings(this.lang).sshHostKeyPinned)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.success)
                Row({ space: 8 }) {
                  Text(`${(this.editingServer() as SshVaultServer).hostKey?.algorithm ?? ''} ${(this.editingServer() as SshVaultServer).hostKey?.fingerprint ?? ''}`.trim())
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .layoutWeight(1)
                  Button({ type: ButtonType.Circle }) {
                    YuyuIcon({ icon: 'copy', iconSize: 14, tint: this.palette.ink2 })
                      .accessibilityLevel('no-hide-descendants')
                  }
                  .width(32)
                  .height(32)
                  .backgroundColor(this.palette.card)
                  .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
                  .accessibilityRole(AccessibilityRoleType.BUTTON)
                  .accessibilityText(this.lang === 'zh-CN' ? '复制' : 'Copy')
                  .onClick(() => {
                    const fp = (this.editingServer() as SshVaultServer).hostKey?.fingerprint ?? '';
                    if (fp.length > 0) this.copyText(fp);
                  })
                }
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.palette.subtle)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
            } else {
              Text(providersThemesStrings(this.lang).sshHostKeyUnpinned)
                .fontSize(scaledFont(13, this.textScaleIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
            }

            Button() {
              if (this.probing) {
                TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 14 })
              } else {
                Text(providersThemesStrings(this.lang).sshProbeVerify)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
              }
            }
            .width('100%')
            .height(40)
            .borderRadius(10)
            .backgroundColor(this.palette.primaryBg)
            .onClick(() => { void this.probeIds([this.editingServerId]); })
          }
          .width('100%')
          .padding(16)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })

          Button(providersThemesStrings(this.lang).deleteLabel)
            .width('100%')
            .height(44)
            .borderRadius(14)
            .fontSize(scaledFont(15, this.textScaleIndex))
            .fontColor(this.palette.danger)
            .backgroundColor(this.palette.dangerTint)
            .onClick(() => { if (!this.savingServer) this.deleteServerConfirmOpen = true; })
        }
      }
      .enabled(!this.savingServer)
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  private CredentialsBody() {
    Scroll() {
      Column({ space: 12 }) {
        this.LoadFailureCard()
        Column() {
          ForEach(this.activeCredentials(), (c: SshCredentialMeta, idx: number) => {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 16 })
            }
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(c.label)
                  .fontSize(scaledFont(15, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                Text(this.credentialLine(c))
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)

              Button(providersThemesStrings(this.lang).deleteLabel)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontColor(this.palette.danger)
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(999)
                .height(30)
                .padding({ left: 10, right: 10 })
                .enabled(!this.deletingCred && this.isOnline())
                .onClick(() => this.askRemoveCredential(c))
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 13, bottom: 13 })
            .enabled(!this.deletingCred)
            .onClick(() => this.openEditCredential(c))
          }, (c: SshCredentialMeta) => `${c.id}:${c.updatedAt}:${c.label}:${c.authType}`)
        }
        .width('100%')
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
      }
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  private AuditBody() {
    Column({ space: 10 }) {
      // Search + action filters
      Column() {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 })
          TextInput({
            text: this.auditSearch,
            placeholder: providersThemesStrings(this.lang).sshAuditSearchPlaceholder,
          })
            .layoutWeight(1)
            .backgroundColor(Color.Transparent)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .padding(0)
            .onChange((v: string) => { this.auditSearch = v; })
            .onSubmit(() => { void this.loadAudit(); })
        }
        .width('100%')
        .height(40)
        .padding({ left: 12, right: 12 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
      }
      .width('100%')
      .padding({ left: 16, right: 16 })

      Scroll() {
        Row({ space: 6 }) {
          ForEach(SSH_AUDIT_FILTERS,
            (act: SshAuditFilter) => {
              Button(this.auditLabel(act))
                .height(30)
                .padding({ left: 12, right: 12 })
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.auditActionFilter === act ? this.palette.onFill : this.palette.ink2)
                .backgroundColor(this.auditActionFilter === act ? this.palette.control : this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(999)
                .onClick(() => {
                  this.auditActionFilter = act;
                  void this.loadAudit();
                })
            }, (act: SshAuditFilter) => `${act}:${this.lang}`)
        }
        .padding({ left: 16, right: 16 })
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%')

      Scroll() {
        Column({ space: 8 }) {
          if (this.auditLoading) {
            Row({ space: 10 }) {
              TurnDots({ phase: 'fetch', color: this.palette.ink3, dotGridSize: 14 })
              Text(providersThemesStrings(this.lang).loading)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.ink2)
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding(24)
          } else if (this.auditRecords.length === 0) {
            Text(providersThemesStrings(this.lang).sshAuditEmpty)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding(28)
          } else {
            ForEach(this.auditRecords, (rec: SshAuditRecord) => {
              Column({ space: 4 }) {
                Row() {
                  Text(this.auditLabel(rec.action))
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontWeight(600)
                    .fontColor(rec.action === 'blocked' || rec.ok === false ? this.palette.danger : this.palette.ink2)
                  if (rec.servers.length > 0) {
                    Text(` · ${visibleInlineText(rec.servers.join(', '))}`)
                      .fontSize(scaledFont(13, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  } else {
                    Blank()
                  }
                  Text(this.formatTimestamp(rec.timestamp))
                    .fontSize(scaledFont(11, this.textScaleIndex))
                    .fontColor(this.palette.ink3)
                }
                .width('100%')

                if (rec.command !== undefined && rec.command.length > 0) {
                  Text(visibleInlineText(rec.command))
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .width('100%')
                    .padding(6)
                    .borderRadius(6)
                    .backgroundColor(this.palette.subtle)
                } else if (rec.path !== undefined && rec.path.length > 0) {
                  Text(visibleInlineText(rec.path))
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink2)
                    .width('100%')
                } else if (rec.summary.length > 0) {
                  Text(visibleInlineText(rec.summary))
                    .fontSize(scaledFont(12.5, this.textScaleIndex))
                    .fontColor(this.palette.ink2)
                    .width('100%')
                }
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            }, (rec: SshAuditRecord) => rec.id)
          }
        }
        .padding({ left: 16, right: 16, top: 4, bottom: Math.max(28, this.bottomInset + 20) })
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .layoutWeight(1)
  }

  private goBack(): void {
    if (this.viewMode === 'server') this.resetEditor();
    if (this.viewMode === 'main') this.onBack();
    else this.viewMode = 'main';
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        Row({ space: 10 }) {
          Button({ type: ButtonType.Circle }) {
            BackArrow({ icon: 'chevron-left', iconSize: 18, tint: this.palette.ink, onBack: (): void => this.goBack() })
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '返回' : 'Back')
          .onClick((): void => this.goBack())

          Column({ space: 2 }) {
            Text(this.viewMode === 'credentials'
              ? providersThemesStrings(this.lang).sshCredentialsTitle
              : this.viewMode === 'audit'
                ? providersThemesStrings(this.lang).sshAuditTitle
                : this.viewMode === 'server'
                  ? providersThemesStrings(this.lang).sshServerDetailTitle
                  : providersThemesStrings(this.lang).sshTitle)
              .fontSize(scaledFont(17, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
            if (this.host() !== undefined) {
              Row({ space: 5 }) {
                HostIcon({ platform: (this.host() as HostSummary).platform, iconSize: 12, tint: this.palette.ink3 })
                Text((this.host() as HostSummary).name)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
              }
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)

          if (this.viewMode === 'main' && this.isOnline()) {
            Button({ type: ButtonType.Circle }) {
              if (this.loading) {
                TurnDots({ phase: 'fetch', color: this.palette.ink2, dotGridSize: 13 })
              } else {
                YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
                  .accessibilityLevel('no-hide-descendants')
              }
            }
            .width(36)
            .height(36)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.lang === 'zh-CN' ? '刷新' : 'Refresh')
            .enabled(!this.loading)
            .onClick(() => { void this.reloadAll(); })

            if (this.vault !== null && this.loadFailure?.kind !== 'older') {
              Button() {
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 14, tint: this.palette.onFill })
                  Text(providersThemesStrings(this.lang).add)
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill)
                }
              }
              .height(34)
              .padding({ left: 12, right: 12 })
              .borderRadius(17)
              .backgroundColor(this.palette.control)
              .onClick(() => this.openAddServer())
            }
          } else if (this.viewMode === 'credentials') {
            Button(providersThemesStrings(this.lang).add)
              .height(34)
              .padding({ left: 14, right: 14 })
              .borderRadius(17)
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .onClick(() => this.openAddCredential())
          } else if (this.viewMode === 'audit') {
            Button(providersThemesStrings(this.lang).sshAuditExport)
              .height(34)
              .padding({ left: 12, right: 12 })
              .borderRadius(17)
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.primaryBg)
              .onClick(() => { void this.exportAudit(); })
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 10 })

        if (this.viewMode === 'main') {
          this.MainBody()
        } else if (this.viewMode === 'server') {
          this.ServerDetailBody()
        } else if (this.viewMode === 'credentials') {
          this.CredentialsBody()
        } else {
          this.AuditBody()
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk)

      Column().width(0).height(0).bindSheet($$this.importOpen, this.ImportSheet, {
        height: SheetSize.LARGE,
        dragBar: true,
        backgroundColor: this.palette.card,
        onWillDisappear: (): void => { void this.importer.dismiss(); },
        showClose: false,
      })
      Column().width(0).height(0).bindSheet($$this.verifySheetOpen, this.VerifyHostKeysSheet, {
        height: SheetSize.LARGE,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })
      Column().width(0).height(0).bindSheet($$this.credSheetOpen, this.CredentialEditorSheet, {
        height: SheetSize.LARGE,
        onWillDisappear: this.credentialDismissal(),
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })

      if (this.deleteServerConfirmOpen) {
        Scrim({ tint: this.palette.scrim, onBack: () => { this.deleteServerConfirmOpen = false; } });

        Column({ space: 14 }) {
          Text(providersThemesStrings(this.lang).sshDeleteServerConfirm.replace('{name}', visibleInlineText(this.srvName || this.srvAlias || this.srvHost)))
            .fontSize(scaledFont(15.5, this.textScaleIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
          Row({ space: 10 }) {
            Button(providersThemesStrings(this.lang).cancel)
              .layoutWeight(1)
              .height(40)
              .borderRadius(10)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .onClick(() => { this.deleteServerConfirmOpen = false; })
            Button(providersThemesStrings(this.lang).deleteLabel)
              .layoutWeight(1)
              .height(40)
              .borderRadius(10)
              .fontColor('#FFFFFF')
              .backgroundColor(this.palette.danger)
              .onClick(() => { void this.confirmDeleteServer(); })
          }
          .width('100%')
        }
        .width('86%')
        .padding(20)
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
      }
    }
    .width('100%')
    .height('100%')
  }
}
