// New Session v21 Block Layout, aligned 1:1 with mobile hi-fi (g2-new) and Kettu for iOS PR #222:
// - Top bar: Liquid Glass back button + Session | Workflow segmented toggle
// - Block 0: Compact inline fox + moment greeting
// - Block 1: Pick up where you left off (latest 3 user sessions) + Latest artifacts row
// - Block 2: Computer capsules (hidden when <= 1 computer) + All Computers sheet (search, CPU/Mem,
//   unified Local network / Official relay wording, "Update Kettu on this computer to connect")
// - Block 3: Project two-line card (Project + Working directory / Worktree) + Project sheet (search,
//   No project, Recent + N more, Open folder with New folder, Import sessions...) + Worktree sheet with
//   Worktree settings... entry
// - Block 4: Agent grid card + smart cross-computer preservation + full Agent sheet listing ready,
//   turned-off, outdated (Update), and not-installed (Install) agents + Sign in + Manage agents...
// - Streamlined composer with enabled `@` mentions (project files + plugins), `/` slash commands,
//   and camera/photo/file attachments.

import { yuyuAgentText } from '../yuyu/YuyuAgentText';
import { securityLock } from '../state/SecurityLockStore';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { common } from '@kit.AbilityKit';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type {
  ArtifactSummary,
  BoundModelProvider,
  CheckoutStatus,
  HostSummary,
  ModelWords,
  NewWorktree,
  SessionCommand,
  SessionConfig,
  SessionProviderView,
  SessionSummary,
  StepPick,
  TaskStartInput,
  UnreadableWorkflow,
  WorkflowEntry,
  WorkflowStep,
  YuyuRole,
} from '@yuyu/kit';
import {
  IOS_PARITY_UI,
  insertMentionSign,
  keepsWorkspacePick,
  newSessionWorkspace,
  newWorktreeBase,
  orderPinnedProjects,
  optionTakes,
  phoneStepPick,
  picksFullAccess,
  isBooleanOption,
  resolveDraftSessionConfig,
  sanitizeDraftPicks,
  smartSwitchComputerSelection,
  startConfigOptions,
  startValues,
  workflowEntryShownName,
  workflowStartOptions,
  workflowStepDisplayName,
} from '@yuyu/kit';
import type { AttachmentSource } from '../state/AttachmentPicker';
import type { PendingSystemShare } from '@yuyu/kit';
import type { AttachmentDraft, DraftTile } from '../state/AttachmentDraft';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { HostCallError } from '../state/HostSessions';
import { ATTACHMENT_COUNT, attachmentsReady } from '../state/AttachmentDraft';
import { buildGitProjectPathParams } from '../state/GitFilesProtocol';
import { newSessionCommands } from '../state/ComposerInput';
import { keepProjectWorkspace, projectWorkspace } from '../state/ProjectWorkspaces';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { DraftOptions } from '../state/ComposerDrafts';
import type { VoiceDraft } from '../state/VoiceInputController';
import { RolesProtocol, rolesUnsupported } from '../state/RolesProtocol';
import {
  CarriedDocument, CarriedWork, chooseSessionRole, currentSessionRole, roleAgent, roleConfig, SessionRole,
  SessionRoleDraft, sessionRoleRef, withManualOption,
} from '../state/SessionRoles';
import { roleText } from '../yuyu/YuyuRoleText';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import type {
  AgentStartOptions,
  HostWireEvent,
  LiveAgent,
  LiveAgentStatus,
  LiveProject,
  PluginRefSource,
} from '../state/LiveSessions';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { AgentGuide } from '../components/AgentGuide';
import { ArtifactPreview } from '../components/ArtifactPreview';
import { YuyuSegmented } from '../components/ComposerParts';
import { HostFolderBrowser } from '../components/HostFolderBrowser';
import { ImportSessionsSheet } from '../components/ImportSessionsSheet';
import { YuyuIcon } from '../components/YuyuIcon';
import type { MentionPickPayload, PluginMentionGroupResult } from '../components/MentionList';
import {
  NewSessionAgentBlock,
  NewSessionAgentSheet,
  NewSessionCompactHero,
  NewSessionComputerBlock,
  NewSessionComputerSheet,
  NewSessionLatestArtifactsBlock,
  NewSessionPickUpBlock,
  NewSessionProjectBlock,
  NewSessionProjectSheet,
  NewSessionWorktreeBlockSheet,
  buildAgentDisplayRows,
} from '../components/NewSessionBlocks';
import type { AgentDisplayRow } from '../components/NewSessionBlocks';
import { ComposerMenuLayer, NewSessionComposer } from '../components/NewSessionComposer';
import type { ComposerCardKind, ComposerGeometry } from '../components/NewSessionComposer';
import { StepPickSheet } from '../components/StepPickSheet';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { TaskStepsCard, WorkflowSheet } from '../components/WorkflowSheet';
import { resolveNewWorktree, resolveTaskWorktree } from '../components/WorktreeSheet';
import type { WorktreeDraftChoice } from '../components/WorktreeSheet';
import { WorktreeSettingsPage } from './WorktreeSettingsPage';
import { BackArrow, PanelCover } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { YuyuNewSessionPage } from '../yuyu/parity/YuyuNewSessionPage';
import type { YuyuNewSessionPosition } from '../yuyu/parity/YuyuNewSessionPosition';

type NewSessionModeTab = 'session' | 'workflow';

interface RawGitStatusChanges {
  staged?: number;
  unstaged?: number;
  untracked?: number;
  conflicted?: number;
  /** Each changed file once; absent on older computers. */
  changed?: number;
}

const GIT_STATUS_WAIT_MS = 5000;

interface RawGitStatusPayload extends CheckoutStatus {
  changes?: RawGitStatusChanges;
}

@Component
export struct NewSessionPage {
  private editor: TextAreaController = new TextAreaController();
  @ObjectLink @Watch('workflowListChanged') store: AppStore;
  @Prop @Watch('hostsChanged') hosts: HostSummary[] = [];
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop initialHostId: string = '';
  initialCommands: boolean = false;
  onInitialConsumed?: () => void;
  @Prop initialProjectPath: string = '';
  @Prop initialNoProject: boolean = false;
  @Prop initialWorkflowId: string = '';
  @Prop shareId: string = '';
  onShareAgentChange: (agentId: string) => boolean = () => false;
  @Prop inbox: PendingSystemShare[] = [];
  onResumeShare: (id: string, hostId?: string, path?: string) => void = () => {};
  @State sharedTiles: DraftTile[] = [];
  private shareBox?: AttachmentDraft;
  @State retryableFiles: DraftTile[] = [];
  @State reuploading: boolean = false;
  private tilesChanged: (recoveredText?: string) => void = (recoveredText?: string): void => {
    if (recoveredText !== undefined && this.visible && this.shareCurrent()) {
      this.prompt = recoveredText;
      const owner = this.shareId ? undefined : this.store.newSessionDraftHost();
      if (owner && owner !== this.hostId) void this.chooseHost(owner, false);
      else if (owner && this.restoreDraftAccount(owner) && this.optionsReady) {
        // Do not save the placeholder selection while replacing it, or reuse its preparation.
        this.optionsReady = false;
        this.needsAccountChoice = false;
        this.selectedRole = null;
        this.draftProviderSet = false;
        this.draftProvider = null;
        this.restoreOptions();
        this.optionsReady = true;
        void this.prepare();
      }
    }
    if (!this.shareId) return;
    this.sharedTiles = this.shareBox?.items ?? [];
    this.retryableFiles = this.sharedTiles.filter((tile: DraftTile): boolean =>
      !!tile.expired && this.store.canReuploadShare(this.shareId, tile.key));
  };
  onBack: () => void = () => {};
  onCreated: (id: string) => void = () => {};
  onCreatedTask?: (hostId: string, taskId: string) => void;
  onOpenWorkflowLibrary?: (hostId: string) => void;
  /** Optional integration hooks for Index.ets; inline fallbacks are provided when omitted. */
  onOpenSession?: (sessionId: string, imported?: boolean) => void;
  onOpenWorktreeSettings?: (hostId: string, projectPath: string, projectName: string) => void;
  onOpenManageAgents?: (hostId: string, agentId?: string) => void;
  onOpenArtifact?: (artifact: ArtifactSummary) => void;
  onOpenArtifactsTab?: () => void;
  onAddComputer?: () => void;

  @State @Watch('keepOptions') modeTab: NewSessionModeTab = 'session';
  @State browsingFolders: boolean = false;
  @State showComputerSheet: boolean = false;
  @State showProjectSheet: boolean = false;
  @State showAgentSheet: boolean = false;
  @State roles: YuyuRole[] = [];
  roleDraft?: SessionRoleDraft;
  private sessionPosition?: YuyuNewSessionPosition;
  @State @Watch('keepOptions') selectedRole: SessionRole | null = null;
  @State rolePending: boolean = false;
  @State roleFailed: boolean = false;
  private roleRequest: number = 0;
  private roleEvents: HostEventUnsubscribe | null = null;
  @State showImportSheet: boolean = false;
  @State showWorktreeSheet: boolean = false;
  @State worktreeSettingsOpen: boolean = false;
  @State @Watch('keepOptions') worktreeChoice: WorktreeDraftChoice | undefined = undefined;
  @State @Watch('keepOptions') taskWorktreeChoice: WorktreeDraftChoice | undefined = undefined;
  @State showWorkflowSheet: boolean = false;
  @State @Watch('keepOptions') selectedWorkflowId: string = '';
  @State @Watch('keepOptions') taskPins: Record<string, StepPick> = {};
  @State pickingStep: WorkflowStep | undefined = undefined;
  @State previewArtifact: ArtifactSummary | null = null;
  @State prompt: string = '';
  @State hostId: string = '';
  @State agents: LiveAgent[] = [];
  @State @Watch('keepOptions') agentId: string = '';
  @State projects: LiveProject[] = [];
  @State @Watch('keepOptions') projectPath: string | null = null;
  @State @Watch('keepOptions') noProject: boolean = false;
  @State projectMissingOnSwitch: boolean = false;
  @State projectSwitchNote: string = '';
  @State agentSwitchNote: string = '';
  @State gitBranch: string = '';
  @State gitChangeCount: number = 0;
  @State checkout: CheckoutStatus | undefined = undefined;
  @State @Watch('keepOptions') picks: Map<string, string | boolean> = new Map();
  @State preparedId: string = '';
  @State @Watch('keepOptions') private draftEffortId: string = '';
  private opening?: Promise<void>;
  private pendingOptions: Map<string, Promise<boolean>> = new Map();
  @State @Watch('keepOptions') draftProviderSet: boolean = false;
  @State @Watch('keepOptions') draftProvider: SessionProviderView | null = null;
  @State loading: boolean = false;
  @State starting: boolean = false;
  @State failed: boolean = false;
  @State shareUnconfirmed: boolean = false;
  @State private startFailure: string = '';
  @State private shareFailure: string = '';
  @State card: ComposerCardKind = 'none';
  @State geometry: ComposerGeometry = { controlsY: 0, trayItemY: 0, composerY: 0 };

  // `@` mention state
  @State mentionFiles: string[] = [];
  @State mentionPluginGroups: PluginMentionGroupResult[] = [];
  @State mentionSearching: boolean = false;
  private cachedProjectFilePaths: string[] = [];
  private cachedProjectFileKey: string = '';
  private mentionGen: number = 0;

  private visible: boolean = false;
  @State private explicitAgent: boolean = false;
  @State private accountId: string = '';
  private pickedAccount?: () => boolean;
  private pickedConnection: number = -1;
  @State private needsAccountChoice: boolean = false;
  private preparedCurrent?: () => boolean;
  // A pane can be recreated under the lock screen. Ignore input until its own draft is back.
  @State private draftPending: boolean = false;
  /** What a workflow made, to go along with the first message. */
  @State private documents: CarriedDocument[] = [];
  @State private room: number = 0;
  // The account prompt first renders before the list arrives. Observe readiness so it can
  // start tracking the chosen account once loading finishes.
  @State private optionsReady: boolean = false;
  @State private agentOptionsLoading: boolean = false;
  @State private agentOptionsFailed: boolean = false;
  private agentOptionsSeq: number = 0;
  private initialWorkflowApplied: boolean = false;
  private workflowOwner: string = '';
  private hostOnline: boolean = false;
  private generation: number = 0;

  private ownerDraftId?: string;
  private ownerRevision?: number;

  private draftId(): string {
    const trial = this.roleDraft?.trial;
    if (trial) return this.hostId + '/trial/' + trial.id.toString();
    return this.shareId ? this.store.newDraftKey(this.shareId) : this.ownerDraftId ?? this.store.newSessionDraftId;
  }

  private tiles(): DraftTile[] {
    return this.shareId || this.roleDraft?.trial ? this.sharedTiles : this.store.newTiles;
  }

  private trialChanged: () => void = (): void => {
    const trial = this.roleDraft?.trial;
    if (!trial || !this.visible || !this.shareCurrent()) return;
    this.prompt = trial.text;
    this.starting = trial.starting === true;
    this.sharedTiles = trial.box?.items ?? [];
  };

  private shareCurrent(): boolean {
    return !this.draftPending && this.routeCurrent();
  }

  private routeCurrent(): boolean {
    const draft = this.roleDraft;
    if (draft?.trial?.closed || (draft?.revision !== undefined &&
      !this.store.newSessionRouteCurrent(draft.owner, draft.revision))) return false;
    if (this.shareId) return !!this.store.shareTarget(this.shareId, this.initialHostId, this.initialProjectPath);
    return this.ownerRevision === undefined || (this.ownerRevision === this.store.newDraftRevision &&
      this.ownerDraftId === this.store.newSessionDraftId);
  }

  aboutToAppear(): void {
    this.visible = true;
    this.restoreDraft();
    if (this.initialCommands) {
      this.initialCommands = false;
      this.onInitialConsumed?.();
      if (this.hostId === this.initialHostId && this.hostId && this.store.pageEntryGuard()()) this.card = 'commands';
    }
  }

  // A retry can finish with the editor open or when the same route is rebuilt.
  private restoreDraftAccount(hostId: string): boolean {
    const saved = this.store.draftOptions(this.draftId());
    if (!saved?.agentId || saved.hostId !== hostId) return false;
    const route = this.currentRoleDraft();
    if (route) {
      if (JSON.stringify(route.options) === JSON.stringify(saved)) return false;
      route.options = saved;
      route.selected = undefined;
      route.needsProject = false;
    }
    return true;
  }

  private restoreDraft(): void {
    const current = this.routeCurrent();
    if (current && this.shareId) this.store.prepareDraftSend(this.draftId());
    this.draftPending = !current || (!!this.shareId && !this.store.hasSharedDraft(this.shareId));
    if (this.draftPending) return;
    if (this.shareId) {
      this.prompt = this.store.draftText(this.draftId());
      this.shareUnconfirmed = this.store.sharedSendUnconfirmed(this.shareId);
      this.projectPath = this.initialProjectPath;
      this.shareBox = this.store.openDraftBox(this.draftId(), this.initialHostId, this.tilesChanged);
      this.tilesChanged();
      void this.chooseHost(this.initialHostId, false);
      return;
    }
    const route = this.currentRoleDraft();
    let saved = route?.options;
    if (route?.trial) {
      this.prompt = route.trial.text;
      this.documents = route.trial.carried?.documents ?? [];
    } else {
      this.ownerDraftId = this.store.newSessionDraftId;
      this.ownerRevision = this.store.newDraftRevision;
      this.prompt = this.store.newSessionText(this.tilesChanged);
      if (saved?.hostId && this.restoreDraftAccount(saved.hostId)) saved = route?.options;
      // Resolve a fresh route before applying another computer's project or workflow.
      const target = saved?.hostId ?? route?.selected?.hostId ?? (this.initialHostId || this.store.selectedHostId);
      const upload = target && this.ownerDraftId ? this.store.blockingNewDraftUpload(target) : undefined;
      if (upload) {
        saved = upload;
        if (route) {
          route.options = upload;
          route.selected = undefined;
          route.needsProject = false;
        }
      }
    }
    if (saved) {
      this.noProject = saved.noProject === true;
      this.projectPath = saved.projectPath ?? null;
      this.initialWorkflowApplied = true;
    } else if (this.initialNoProject) {
      this.noProject = true;
      this.projectPath = null;
    } else if (this.initialProjectPath.length > 0) {
      this.noProject = false;
      this.projectPath = this.initialProjectPath;
    }
    if (!saved && this.initialWorkflowId.length > 0) {
      this.selectedWorkflowId = this.initialWorkflowId;
      this.modeTab = 'workflow';
    }
    // A route can still name the default computer chosen before its files could be read.
    const draftHost = route?.trial ? undefined : this.store.newSessionDraftHost(!!saved);
    const owner = this.hosts.some((h: HostSummary): boolean => h.id === draftHost) ? draftHost : undefined;
    // chooseHost selects this computer's draft before restoring its account and files.
    const selected = (saved ? draftHost ?? saved.hostId : undefined) ?? route?.selected?.hostId
      ?? (this.initialHostId.length > 0 ? this.initialHostId : undefined)
      ?? owner ?? this.store.selectedHostId ?? this.onlineHosts()[0]?.id ?? this.hosts[0]?.id;
    if (selected !== undefined) void this.chooseHost(selected, false);
  }

  hostsChanged(): void {
    if (!this.visible) return;
    const id = this.hostId || this.onlineHosts()[0]?.id;
    if (!id) return;
    const online = this.onlineHosts().some((host: HostSummary): boolean => host.id === id);
    if (online !== this.hostOnline) void this.chooseHost(id, false);
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.roleRequest++;
    this.roleEvents?.();
    this.roleEvents = null;
    if (this.optionsReady) this.keepOptions();
    else this.keepUploadProject();
    this.optionsReady = false;
    const trial = this.roleDraft?.trial;
    if (trial) {
      if (trial.changed === this.trialChanged) trial.changed = undefined;
    } else if (this.shareId && this.shareBox) {
      this.store.closeDraftBox(this.draftId(), this.tilesChanged);
    } else if (this.ownerDraftId !== undefined) {
      this.store.closeDraftBox(this.ownerDraftId, this.tilesChanged);
    }
    this.generation++;
    this.mentionGen++;
    this.discardCurrentPrepared(this.hostId);
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private currentRoleDraft(): SessionRoleDraft | undefined {
    return this.roleDraft !== undefined && this.roleDraft.owner === this.store.workflowOwner() ? this.roleDraft : undefined;
  }

  // An upload can outlive the page before agents load. Only the route's explicit project
  // is known then. Keep the agent's choices, but not another project's worktree or workflow.
  private keepUploadProject(): void {
    const id = this.ownerDraftId;
    if (!id || !this.shareCurrent() || this.currentRoleDraft()?.options || this.hostId !== this.initialHostId ||
      (!this.initialProjectPath && !this.initialNoProject) || this.tiles().length === 0) return;
    const options: DraftOptions = {
      hostId: this.hostId, projectPath: this.projectPath ?? undefined, noProject: this.noProject,
    };
    const saved = this.store.draftOptions(id);
    if (saved && saved.hostId === this.hostId) {
      if (saved.projectPath === options.projectPath && !!saved.noProject === this.noProject) return;
      options.agentId = saved.agentId;
      options.accountId = saved.accountId;
      options.automaticAgent = saved.automaticAgent;
      options.picks = saved.picks;
      options.provider = saved.provider;
    }
    this.store.setDraftOptions(id, options);
  }

  keepOptions(): void {
    if (!this.optionsReady || this.needsAccountChoice || !this.shareCurrent()) return;
    const picks: Record<string, string | boolean> = {};
    this.picks.forEach((value: string | boolean, key: string): void => { picks[key] = value; });
    const draft = this.currentRoleDraft();
    const agent = this.explicitAgent || this.accountId || this.selectedRole !== null ? this.agentId : undefined;
    const options: DraftOptions = {
      hostId: this.hostId,
      agentId: agent,
      automaticAgent: agent && !this.explicitAgent && this.selectedRole === null ? true : undefined,
      accountId: this.explicitAgent ? this.accountId || undefined :
        this.accountId || (agent ? this.store.sessionLoginId(this.hostId, agent) : undefined),
      projectPath: this.projectPath ?? undefined,
      noProject: this.noProject,
      picks,
      provider: this.draftProviderSet ? this.draftProvider : undefined,
      worktree: this.worktreeChoice !== undefined ? {
        mode: this.worktreeChoice.mode,
        base: this.worktreeChoice.base,
        branch: this.worktreeChoice.branch,
        picked: true,
      } : undefined,
      taskWorktree: this.taskWorktreeChoice !== undefined ? {
        mode: this.taskWorktreeChoice.mode, base: this.taskWorktreeChoice.base, branch: this.taskWorktreeChoice.branch,
      } : undefined,
      workflowOwner: this.workflowOwner,
      workflowId: this.modeTab === 'workflow' ? this.selectedWorkflowId : undefined,
      pins: this.taskPins,
    };
    if (draft) {
      draft.selected = this.selectedRole ?? undefined;
      draft.options = options;
      draft.draftEffortId = this.draftEffortId || undefined;
      draft.needsProject = this.projectMissingOnSwitch;
    }
    if (!draft?.trial) this.store.setDraftOptions(this.draftId(), options);
  }

  private savedOptions(): DraftOptions | undefined {
    const route = this.currentRoleDraft();
    if (!this.shareId && (route?.options || route?.trial)) return route.options;
    return this.store.draftOptions(this.draftId());
  }

  /** Puts back what was chosen for the draft, as far as this computer still offers it. */
  private restoreOptions(shareAgentId?: string): void {
    const saved = this.savedOptions();
    if (saved === undefined || saved.hostId !== this.hostId) return;
    const route = this.currentRoleDraft();
    if (!this.shareId && route?.options) {
      this.noProject = saved.noProject === true;
      this.projectPath = saved.projectPath ?? null;
      this.projectMissingOnSwitch = route.needsProject === true || (!this.noProject && saved.projectPath !== undefined &&
        !this.projects.some((p: LiveProject): boolean => p.path === saved.projectPath));
    } else if (!this.initialNoProject && this.initialProjectPath.length === 0) {
      if (saved.noProject === true) {
        this.noProject = true;
        this.projectPath = null;
      } else if (this.projects.some((p: LiveProject): boolean => p.path === saved.projectPath)) {
        this.noProject = false;
        this.projectPath = saved.projectPath ?? null;
      }
    }
    if (saved.projectPath !== undefined && saved.projectPath === this.project()?.path) {
      if (saved.worktree !== undefined && (saved.worktree.picked === true || saved.worktree.mode === 'worktree')) {
        this.worktreeChoice = { mode: saved.worktree.mode, base: saved.worktree.base, branch: saved.worktree.branch };
      }
      if (saved.taskWorktree !== undefined) {
        this.taskWorktreeChoice = {
          mode: saved.taskWorktree.mode, base: saved.taskWorktree.base, branch: saved.taskWorktree.branch,
        };
      } else if (saved.workflowId !== undefined && saved.workflowId.length > 0 && saved.worktree?.mode === 'worktree') {
        this.taskWorktreeChoice = {
          mode: saved.worktree.mode, base: saved.worktree.base, branch: saved.worktree.branch,
        };
      } else {
        this.taskWorktreeChoice = undefined;
      }
    }
    // A new choice on the share sheet supersedes the previous agent and its provider and options.
    if (this.shareId && !(saved.automaticAgent && !shareAgentId) &&
      (saved.agentId !== shareAgentId || (saved.accountId ?? '') !== this.accountId)) return;
    if (!saved.agentId || (saved.automaticAgent && saved.agentId !== this.defaultAgentIdFor(this.hostId))) return;
    this.explicitAgent = !saved.automaticAgent;
    this.pickedAccount = undefined;
    this.accountId = saved.accountId ?? '';
    this.agentId = saved.agentId;
    this.picks = new Map<string, string | boolean>(Object.entries(saved.picks ?? {}));
    this.draftEffortId = route?.draftEffortId ?? '';
    const provider = saved.provider;
    // Do not erase a blocked draft's provider while the computer's list is still missing.
    if (provider === null || (provider !== undefined &&
      (this.store.providerForHost(this.hostId, provider.providerId) !== undefined ||
        (this.store.hostProvidersByHost?.[this.hostId] === undefined && this.accountUnavailable())))) {
      this.draftProviderSet = true;
      this.draftProvider = provider;
    }
  }

  private onlineHosts(): HostSummary[] {
    return this.hosts.filter((h: HostSummary): boolean => h.connection !== 'offline');
  }

  private host(): HostSummary | undefined {
    return this.onlineHosts().find((h: HostSummary): boolean => h.id === this.hostId);
  }

  private selectedHostSummary(): HostSummary | undefined {
    return this.hosts.find((h: HostSummary): boolean => h.id === this.hostId);
  }

  private project(): LiveProject | undefined {
    if (this.noProject || this.projectMissingOnSwitch) return undefined;
    const found = this.projects.find((p: LiveProject): boolean => p.path === this.projectPath);
    return this.shareId ? found : found ?? this.projects[0];
  }

  private pickUpSessions(): SessionSummary[] {
    const out: SessionSummary[] = [];
    for (let i = 0; i < this.store.sessions.length; i++) {
      const s = this.store.sessions[i];
      if (s.archivedAt !== undefined) continue;
      if (s.parentId !== undefined) continue;
      if (s.origin !== undefined && s.origin !== 'user') continue;
      out.push(s);
    }
    out.sort((a: SessionSummary, b: SessionSummary): number => b.updatedAt - a.updatedAt);
    return out.slice(0, 3);
  }

  private latestArtifacts(): ArtifactSummary[] {
    const list = this.store.artifacts.slice();
    list.sort((a: ArtifactSummary, b: ArtifactSummary): number => b.updatedAt - a.updatedAt);
    return list.slice(0, 4);
  }

  private defaultAgentIdFor(hostId: string): string {
    return this.store.newSessionStartAgent(hostId)?.id ?? '';
  }

  private syncAgentsFromStore(): void {
    if (!this.optionsReady || this.starting) return;
    const latest = this.store.hostAgentsByHost[this.hostId];
    if (latest === undefined) return;
    this.agents = latest;
    if (this.accountUnavailable() || (this.preparedCurrent && !this.preparedCurrent())) {
      this.discardCurrentPrepared(this.hostId);
    }
    if (this.needsAccountChoice || this.explicitAgent || this.selectedRole !== null) return;
    const preferred = this.defaultAgentIdFor(this.hostId);
    if (preferred === this.agentId) return;
    this.discardCurrentPrepared(this.hostId);
    this.accountId = '';
    this.pickedAccount = undefined;
    this.agentId = preferred;
    if (this.shareId && preferred) this.selectAccount(preferred, false);
    this.resetPicksKeepingReadOnly();
    this.draftProviderSet = false;
    this.draftProvider = null;
    void this.prepare();
  }

  private removalRevision(): number {
    return this.store.removalRevision?.[this.hostId] ?? 0;
  }

  private selectAccount(agentId: string, explicit: boolean = true): void {
    this.pickedAccount = this.store.hostAccountGuard(this.hostId, agentId, (): boolean => true);
    this.pickedConnection = this.store.hostConnectionGeneration(this.hostId);
    this.accountId = this.store.sessionLoginId(this.hostId, agentId) ?? '';
    this.explicitAgent = explicit;
  }

  private accountUnavailable(): boolean {
    if (this.needsAccountChoice) return true;
    if (!this.agentId) return false;
    if (!this.explicitAgent && this.store.needsSessionAccountPick(this.hostId)) return true;
    if (this.explicitAgent || this.accountId) {
      if (this.pickedAccount && this.pickedConnection === this.store.hostConnectionGeneration(this.hostId)) {
        if (!this.pickedAccount()) return true;
      } else if (this.accountId) {
        if (this.store.sessionLoginId(this.hostId, this.agentId) !== this.accountId) return true;
      } else {
        // Legacy drafts have no login to compare. Recheck on every use instead of saving a name as proof.
        if (this.shareId || this.pickedAccount) return true;
        const only = this.store.soleSessionAgent(this.hostId);
        if (!only?.accountFree || only.id !== this.agentId) return true;
      }
    }
    const live = this.store.hostAgentsByHost[this.hostId];
    return (live !== undefined && !live.some((a: LiveAgent): boolean => a.id === this.agentId)) ||
      (this.explicitAgent && !this.agents.some((a: LiveAgent): boolean => a.id === this.agentId)) ||
      this.store.sessionAgentUnavailable(this.hostId, this.agentId);
  }

  private selectionCurrent(hostId: string, agentId: string): boolean {
    return this.visible && this.hostId === hostId && this.agentId === agentId &&
      this.shareCurrent() && !this.accountUnavailable() && this.store.sessionAgentCurrent(hostId, agentId,
        this.explicitAgent || this.selectedRole !== null);
  }

  private pickerProjects(): LiveProject[] {
    const pinned = this.projects.filter((p: LiveProject): boolean => p.pinnedAt !== undefined);
    const recent = this.projects.filter((p: LiveProject): boolean => p.pinnedAt === undefined);
    recent.sort((a: LiveProject, b: LiveProject): number => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
    return orderPinnedProjects(pinned, this.store.noProjectByHost[this.hostId]?.pinnedProjectOrder).concat(recent);
  }

  private pickerAgents<T>(agents: T[], id: (agent: T) => string): T[] {
    const order = this.store.hostSettingsByHost[this.hostId]?.agentOrder;
    if (order === undefined || order.length === 0) return agents;
    const rank = new Map<string, number>();
    for (let i = 0; i < order.length; i++) {
      if (!rank.has(order[i])) rank.set(order[i], i);
    }
    return agents.slice().sort((a: T, b: T): number =>
      (rank.get(id(a)) ?? order.length) - (rank.get(id(b)) ?? order.length));
  }

  private agentDisplayRows(): AgentDisplayRow[] {
    const _rev = this.store.providersRevision;
    const _adminRev = this.store.hostAdminRevision;
    void _rev;
    void _adminRev;
    const rows = buildAgentDisplayRows(
      this.agents,
      this.store.hostRichAgentsByHost[this.hostId] ?? [],
      this.store.allAgentsByHost[this.hostId] ?? [],
      this.store.configuredStartAgentId(this.hostId),
      this.lang(),
      this.store.providersForHost(this.hostId),
      this.store.agentProvidersByHost[this.hostId] ?? {},
    );
    return this.pickerAgents(rows, (row: AgentDisplayRow): string => row.id);
  }

  private boundProviders(): BoundModelProvider[] {
    const _rev = this.store.providersRevision;
    void _rev;
    if (this.hostId.length === 0 || this.agentId.length === 0) return [];
    return this.store.boundProviders(this.hostId, this.agentId);
  }

  private isOfficialDisabled(): boolean {
    const _rev = this.store.providersRevision;
    void _rev;
    if (this.hostId.length === 0 || this.agentId.length === 0) return false;
    return this.store.isOfficialDisabled(this.hostId, this.agentId);
  }

  private effectiveProvider(): SessionProviderView | null {
    const _rev = this.store.providersRevision;
    void _rev;
    if (this.hostId.length === 0 || this.agentId.length === 0) return null;
    const officialDisabled = this.store.isOfficialDisabled(this.hostId, this.agentId);
    if (this.draftProviderSet) {
      if (officialDisabled && this.draftProvider === null) {
        return this.store.defaultProviderView(this.hostId, this.agentId);
      }
      return this.draftProvider;
    }
    return this.store.defaultProviderView(this.hostId, this.agentId);
  }

  private providerArgForStart(): SessionProviderView | null | undefined {
    if (this.hostId.length === 0 || this.agentId.length === 0) return undefined;
    const officialDisabled = this.store.isOfficialDisabled(this.hostId, this.agentId);
    if (this.draftProviderSet) {
      if (officialDisabled && this.draftProvider === null) {
        const fb = this.store.defaultProviderView(this.hostId, this.agentId);
        return fb !== null ? fb : undefined;
      }
      return this.draftProvider;
    }
    const def = this.store.defaultProviderView(this.hostId, this.agentId);
    return def !== null ? def : undefined;
  }

  private hasNoModelSources(): boolean {
    return this.isOfficialDisabled() && this.effectiveProvider() === null && this.boundProviders().length === 0;
  }

  private chosenModelWords(): ModelWords | null {
    return this.store.chosenModelWords(this.hostId, this.agentId, this.effectiveProvider(), this.effectiveConfig());
  }

  private handlePickProvider(provider: SessionProviderView | null, officialModelId?: string): void {
    if (this.starting) return;
    if (provider === null && this.store.isOfficialDisabled(this.hostId, this.agentId)) return;
    if (this.accountUnavailable()) return;
    if (!this.explicitAgent) this.selectAccount(this.agentId);
    if (provider !== null && this.draftEffortId) {
      const picks = new Map(this.picks);
      picks.delete(this.draftEffortId);
      this.picks = picks;
      this.draftEffortId = '';
    }
    if (this.selectedRole !== null) this.selectedRole = withManualOption(this.selectedRole, 'model');
    if (provider === null) {
      const switchingSource = this.effectiveProvider() !== null;
      this.draftProviderSet = true;
      this.draftProvider = null;
      if (officialModelId !== undefined && officialModelId.length > 0) {
        const modelOpt = this.effectiveConfig().find((item: SessionConfig): boolean => item.category === 'model' && !isBooleanOption(item));
        if (modelOpt !== undefined) {
          void this.pick(modelOpt.id, officialModelId, switchingSource);
        }
        void this.store.setAgentDefaultProvider(this.hostId, this.agentId, { kind: 'official', model: officialModelId });
      } else {
        void this.prepare();
      }
      return;
    }
    const model = this.effectiveConfig().find((item: SessionConfig): boolean => item.category === 'model');
    if (model !== undefined) this.picks.delete(model.id);
    this.draftProviderSet = true;
    this.draftProvider = provider;
    void this.store.setAgentDefaultProvider(this.hostId, this.agentId, {
      kind: 'provider',
      providerId: provider.providerId,
      model: provider.model,
    });
    void this.prepare();
  }

  private availableSlashCommands(): SessionCommand[] {
    const defaults: SessionCommand[] = [
      { name: 'compact', description: this.lang() === 'zh-CN' ? '压缩当前会话上下文' : 'Compact conversation context' },
      { name: 'plan', description: this.lang() === 'zh-CN' ? '先制定执行计划再动手' : 'Create a plan before making edits' },
      { name: 'review', description: this.lang() === 'zh-CN' ? '审查当前改动' : 'Review current changes' },
    ];
    return newSessionCommands(this.store.threads, this.hostId, this.agentId, defaults,
      this.store.commandsByHost[this.hostId] ?? []);
  }

  private async loadHostAgentOptions(hostId: string): Promise<void> {
    const seq = ++this.agentOptionsSeq;
    this.agentOptionsFailed = false;
    if (this.store.agentOptionsByHost[hostId] === undefined && this.store.hostOnline(hostId)) {
      this.agentOptionsLoading = true;
    }
    let ok = false;
    try {
      ok = await this.store.refreshAgentOptions(hostId);
    } finally {
      if (this.agentOptionsSeq === seq && this.hostId === hostId) {
        this.agentOptionsLoading = false;
        this.agentOptionsFailed = !ok &&
          this.store.agentOptionsByHost[hostId] === undefined &&
          this.store.hostOnline(hostId);
      }
    }
  }

  private newSessionModelLoading(): boolean {
    if (this.loading || (!this.optionsReady && !this.failed)) return true;
    return this.agentOptionsLoading && this.store.agentOptionsByHost[this.hostId] === undefined;
  }

  private newSessionModelRefreshFailed(): boolean {
    return this.agentOptionsFailed &&
      this.store.agentOptionsByHost[this.hostId] === undefined &&
      this.host() !== undefined;
  }

  private toggleCard(kind: ComposerCardKind): void {
    if (this.card !== kind && kind === 'model') {
      this.getUIContext().getFocusController().clearFocus();
      if (this.hostId.length > 0 && this.store.agentOptionsByHost[this.hostId] === undefined &&
        !this.agentOptionsLoading && this.host() !== undefined) {
        void this.loadHostAgentOptions(this.hostId);
      }
    }
    animateTo({ duration: this.store.reduceMotion ? 0 : 150, curve: Curve.EaseOut }, () => {
      this.card = this.card === kind ? 'none' : kind;
    });
  }

  private closeCard(): void {
    animateTo({ duration: this.store.reduceMotion ? 0 : 150, curve: Curve.EaseOut }, () => {
      this.card = 'none';
    });
  }

  private canAttach(): boolean {
    return this.shareCurrent() && this.modeTab !== 'workflow' && !this.starting && this.host() !== undefined &&
      this.tiles().length < ATTACHMENT_COUNT && this.store.canUpload(this.hostId);
  }

  private async reuploadSharedFile(key: string): Promise<void> {
    if (this.reuploading || !this.visible || !this.shareCurrent() || !this.shareId) return;
    this.reuploading = true;
    try {
      await this.store.reuploadSharedFile(this.shareId, this.initialHostId, this.initialProjectPath, key);
    } catch (error) {
      if (!this.visible || !this.shareCurrent()) return;
      const message = (error as Error).message;
      const copy = personalAgentCopy(this.lang());
      this.store.showToast(message === 'share_upload_unconfirmed' ? copy.shareUploadUnconfirmed :
        message === 'share_draft_write' ? copy.shareNotStored : copy.shareReuploadFailed);
      this.tilesChanged();
    } finally {
      this.reuploading = false;
    }
  }

  private async pickAttachment(source: AttachmentSource): Promise<void> {
    if (!this.canAttach()) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const trial = this.roleDraft?.trial;
      if (trial) {
        const box = trial.box;
        if (box && this.shareCurrent()) await this.store.pickDraftFiles(box, source, context, this.strings.language,
          (): boolean => this.shareCurrent() && trial.box === box);
      } else {
        await this.store.pickFiles(this.draftId(), this.hostId, source, context, this.strings.language);
      }
    } catch (error) {
      this.getUIContext().getPromptAction().showToast({ message: (error as Error).message });
    }
  }

  private removeFile(key: string): void {
    if (!this.shareCurrent()) return;
    if (this.roleDraft?.trial) this.roleDraft.trial.box?.remove(key);
    else this.store.removeAttachment(this.draftId(), key);
  }

  private clearAttachmentsOnHostSwitch(): void {
    const tiles = this.tiles().slice();
    for (let i = 0; i < tiles.length; i++) {
      this.removeFile(tiles[i].key);
    }
  }

  /** Switches target computer with smart cross-computer preservation of project and agent. */
  private async chooseHost(id: string, userInitiated: boolean): Promise<void> {
    if (!this.shareCurrent()) return;
    if (this.shareId && this.initialHostId !== id) {
      if (userInitiated && !this.starting) this.onResumeShare(this.shareId, id, '');
      return;
    }
    const previousHost = this.hostId;
    // Snapshot the editor before switching drafts or reloading this computer. Recovery may
    // already have replaced the draft with another computer's files and options.
    if (this.ownerDraftId && previousHost && (userInitiated || previousHost === id)) this.keepOptions();
    const restored = !!this.ownerDraftId && this.store.selectNewDraftHost(id, userInitiated, !previousHost);
    if (restored === undefined) return;
    if (restored) this.prompt = this.store.draftText(this.draftId());
    const returning = this.needsAccountChoice && this.savedOptions()?.hostId === id;
    const isRealSwitch = !restored && !returning && userInitiated && previousHost.length > 0 && previousHost !== id;
    const prevProjectPath = this.noProject ? null : (this.project()?.path ?? this.projectPath);
    const prevProjectName = this.project()?.name ?? '';
    const prevAgentId = this.agentId;
    const wasExplicit = this.explicitAgent;
    // Do not carry an unavailable draft to the other computer's default account.
    this.needsAccountChoice = !restored && !returning && (this.needsAccountChoice ||
      (isRealSwitch && (wasExplicit ? this.accountUnavailable() : !this.optionsReady && !!this.savedOptions()?.agentId)));
    this.explicitAgent = false;
    this.accountId = '';
    this.pickedAccount = undefined;
    const prevAgentName = this.agents.find((a: LiveAgent): boolean => a.id === prevAgentId)?.name ?? prevAgentId;

    this.generation++;
    const generation = this.generation;
    this.optionsReady = false;
    this.browsingFolders = false;
    this.roleRequest++;
    if (previousHost !== id) {
      this.roles = [];
      const saved = !previousHost ? this.currentRoleDraft()?.selected : undefined;
      this.selectedRole = saved?.hostId === id ? saved : null;
      this.rolePending = this.selectedRole !== null;
      this.roleFailed = false;
      this.showAgentSheet = false;
    }
    this.hostId = id;
    this.agentOptionsSeq++;
    this.agentOptionsLoading = false;
    this.agentOptionsFailed = false;
    this.hostOnline = this.host() !== undefined;
    if (isRealSwitch) {
      this.clearAttachmentsOnHostSwitch();
      this.selectedWorkflowId = '';
      this.taskPins = {};
    }
    const route = this.currentRoleDraft();
    if (route && this.ownerDraftId && (restored || (!userInitiated && route.options && route.options.hostId !== id))) {
      // A fresh route still owns its explicit project selection.
      if (previousHost || route.options) {
        route.options = this.store.draftOptions(this.ownerDraftId) ?? { hostId: id };
      }
      route.selected = undefined;
      route.needsProject = false;
    } else if (isRealSwitch && route) {
      route.options = { hostId: id, projectPath: prevProjectPath ?? undefined, noProject: this.noProject };
      route.selected = undefined;
      route.needsProject = false;
    }
    const trial = route?.trial;
    if (trial) {
      if (trial.box?.hostId !== id) trial.box = this.store.makeAttachmentDraft(id, [], (): void => trial.changed?.());
      trial.changed = this.trialChanged;
      this.trialChanged();
    } else if (!this.shareId) {
      this.store.restoreAttachments(this.draftId(), id);
    }
    this.agents = [];
    this.agentId = '';
    this.projects = [];
    this.draftProviderSet = false;
    this.draftProvider = null;
    this.projectMissingOnSwitch = false;
    this.projectSwitchNote = '';
    this.agentSwitchNote = '';
    this.gitBranch = '';
    this.gitChangeCount = 0;
    this.checkout = undefined;
    this.cachedProjectFilePaths = [];
    this.cachedProjectFileKey = '';
    this.discardCurrentPrepared(previousHost);
    this.draftEffortId = '';
    this.picks = new Map();
    this.worktreeChoice = undefined;
    this.taskWorktreeChoice = undefined;
    // A connection change can arrive just after the send failed.
    if (userInitiated && previousHost !== id) this.clearStartFailure();
    else if (!this.shareFailure && !this.startFailure) this.failed = false;
    this.loading = this.hostOnline;
    if (!this.hostOnline) return;

    if (this.roleEvents === null) {
      this.roleEvents = this.store.onHostEvent((hostId: string, event: HostWireEvent): void => {
        if (hostId === this.hostId && event.type === 'plugins.changed') void this.loadRoles();
      });
    }
    void this.loadRoles();
    void this.store.refreshWorkflows(id);
    void this.store.refreshPluginRefs(id);
    const providersLoad = this.store.refreshHostModelProviders(id);
    try {
      const settings = this.store.hostSettingsByHost[id] === undefined
        ? this.store.refreshHostSettings(id) : undefined;
      const agents = await this.store.availableAgents(id);
      void this.loadHostAgentOptions(id);
      let projects: LiveProject[] = [];
      try {
        projects = await this.store.listProjects(id);
      } catch {
        projects = [];
      }
      await providersLoad;
      await settings;
      if (!this.visible || generation !== this.generation || this.hostId !== id || !this.shareCurrent()) return;
      const activeProjects = projects.filter((p: LiveProject): boolean => !p.missing && p.archivedAt === undefined);
      this.agents = agents;
      this.projects = activeProjects;

      if (this.shareId) {
        if (!this.shareCurrent()) return;
        if (!this.project()) {
          this.onResumeShare(this.shareId, id, this.initialProjectPath);
          return;
        }
        const share = this.store.shareTarget(this.shareId, id, this.initialProjectPath);
        const picked = share?.agentId;
        this.explicitAgent = !!picked;
        this.accountId = picked ? share?.agentAccountId ?? '' : '';
        const preferred = this.defaultAgentIdFor(id);
        this.agentId = picked || agents.find((a: LiveAgent): boolean => a.id === preferred)?.id || agents[0]?.id || '';
        if (picked && !agents.some((a: LiveAgent): boolean => a.id === picked)) {
          this.agentSwitchNote = homeNewSessionStrings(this.lang()).agentNotOnHostNone
            .replace('{prev}', picked).replace('{host}', this.host()?.name ?? id);
        }
        this.restoreOptions(picked);
        // Keep the login for a retry without turning a computer default into a manual pick.
        if (!picked && this.agentId && !this.accountId) this.selectAccount(this.agentId, false);
        this.finishHostLoad();
        return;
      }

      const targetHostName = this.host()?.name ?? id;
      const hs = homeNewSessionStrings(this.lang());
      const defaultAgentId = this.defaultAgentIdFor(id);

      if (isRealSwitch) {
        const preserved = smartSwitchComputerSelection({
          previousProjectPath: prevProjectPath,
          previousProjectName: prevProjectName,
          previousAgentId: prevAgentId,
          targetProjects: activeProjects,
          targetAgents: agents,
          defaultAgentId,
        });
        this.projectPath = preserved.projectPath;
        this.noProject = !preserved.projectMissing && preserved.projectPath === null;
        this.projectMissingOnSwitch = preserved.projectMissing;
        if (preserved.projectMissing && prevProjectName.length > 0) {
          this.projectSwitchNote = hs.projectNotOnHost
            .replace('{name}', prevProjectName)
            .replace('{host}', targetHostName);
        }
        if (wasExplicit && preserved.agentId === prevAgentId && !this.needsAccountChoice) {
          this.selectAccount(preserved.agentId);
        }
        this.agentId = this.explicitAgent ? preserved.agentId : (this.store.startingAgentId(id) || preserved.agentId);
        if (this.needsAccountChoice) {
          this.agentId = '';
          this.explicitAgent = false;
        } else if (preserved.agentMissing && prevAgentName.length > 0) {
          const nextName = agents.find((a: LiveAgent): boolean => a.id === preserved.agentId)?.name ?? preserved.agentId;
          this.agentSwitchNote = nextName.length > 0
            ? hs.agentNotOnHostSwitched
              .replace('{prev}', prevAgentName)
              .replace('{host}', targetHostName)
              .replace('{next}', nextName)
            : hs.agentNotOnHostNone.replace('{prev}', prevAgentName).replace('{host}', targetHostName);
        }
      } else if (!this.needsAccountChoice) {
        const preferredAgent = defaultAgentId.length > 0 && agents.some((a: LiveAgent): boolean => a.id === defaultAgentId)
          ? defaultAgentId
          : (agents[0]?.id ?? '');
        this.agentId = preferredAgent;
        if (!this.noProject && this.projectPath === null && activeProjects.length > 0) {
          this.projectPath = activeProjects[0].path;
        }
        this.restoreOptions();
      }

      const saved = !isRealSwitch ? this.savedOptions() : undefined;
      this.syncWorkflowOwner();
      const sameProject = saved !== undefined && saved.hostId === id && saved.projectPath === this.project()?.path;
      if (!this.initialWorkflowApplied && this.initialWorkflowId.length > 0 && !isRealSwitch) {
        this.applyWorkflow(this.initialWorkflowId);
      } else if (saved !== undefined && (sameProject || route?.options === saved) &&
        saved.workflowOwner === this.workflowOwner) {
        this.applyWorkflow(saved.workflowId ?? '');
        if (route?.options && saved.workflowId === '') this.modeTab = 'workflow';
        this.taskPins = saved.pins ?? {};
      } else {
        this.restoreWorkflow();
      }
      this.initialWorkflowApplied = true;
      this.finishHostLoad();
    } catch {
      if (this.hostId === id) {
        this.failed = true;
        this.loading = false;
      }
    }
  }

  private finishHostLoad(): void {
    this.loading = false;
    this.optionsReady = true;
    this.workflowListChanged();
    this.keepOptions();
    void this.prepare();
    void this.refreshGitSummary();
  }

  private async readGitStatus(hostId: string, projectPath: string): Promise<RawGitStatusPayload | undefined> {
    const raw = await this.store.requestHost(hostId, 'git.status', buildGitProjectPathParams(projectPath));
    return raw !== null && typeof raw === 'object' ? raw as RawGitStatusPayload : undefined;
  }

  private async refreshGitSummary(): Promise<void> {
    this.gitBranch = '';
    this.gitChangeCount = 0;
    this.checkout = undefined;
    const proj = this.project();
    if (this.host() === undefined || proj === undefined || !this.canPickWorktree()) return;
    const currentHost = this.hostId;
    const currentPath = proj.path;
    try {
      const data = await this.readGitStatus(currentHost, currentPath);
      if (!this.visible || this.hostId !== currentHost || this.project()?.path !== currentPath) return;
      if (data !== undefined) {
        this.checkout = data;
        this.gitBranch = data.head?.branch ?? '';
        if (data.changes !== undefined) {
          const c = data.changes;
          this.gitChangeCount = c.changed ?? (c.staged ?? 0) + (c.unstaged ?? 0) + (c.untracked ?? 0) + (c.conflicted ?? 0);
        }
      }
    } catch {
      // Optional enrichment; ignore on older hosts or non-git folders.
    }
  }

  private discardCurrentPrepared(hostId: string): void {
    this.preparedCurrent = undefined;
    this.opening = undefined;
    this.pendingOptions.clear();
    if (this.preparedId.length > 0) {
      void this.store.discardSession(hostId, this.preparedId);
      this.preparedId = '';
    }
  }

  private currentPreparedConfig(): SessionConfig[] | undefined {
    if (this.preparedCurrent && !this.preparedCurrent()) return undefined;
    return this.preparedId.length > 0 ? this.store.preparedConfigsByKey[this.hostId + '/' + this.preparedId] : undefined;
  }

  private liveAgentOptions(): AgentStartOptions | undefined {
    const list = this.store.agentOptionsByHost[this.hostId] ?? [];
    return list.find((o: AgentStartOptions): boolean => o.agentId === this.agentId);
  }

  private knownAgentOptions(): AgentStartOptions | undefined {
    return this.picks.get('mode') === 'read-only'
      ? this.store.listedAgentOptions(this.hostId, this.agentId) : this.liveAgentOptions();
  }

  private async loadRoles(): Promise<void> {
    const hostId = this.hostId;
    const request = ++this.roleRequest;
    try {
      const roles = await new RolesProtocol(this.store, hostId).list();
      if (!this.visible || request !== this.roleRequest || hostId !== this.hostId) return;
      this.roles = roles;
      this.roleFailed = false;
      this.selectedRole = currentSessionRole(this.selectedRole, hostId, roles);
      this.rolePending = false;
    } catch (error) {
      if (!this.visible || request !== this.roleRequest || hostId !== this.hostId) return;
      this.roleFailed = !rolesUnsupported(error as Error);
      if (!this.roleFailed) {
        this.rolePending = false;
        this.roles = [];
        this.selectedRole = null;
      }
    }
  }

  private roleLabel(): string {
    if (this.roleFailed) return roleText(this.lang()).retry;
    if (this.selectedRole !== null) return this.selectedRole.role.title;
    return this.roles.length > 0 ? roleText(this.lang()).choose : '';
  }

  private suggestedAgent(role: YuyuRole): string | undefined {
    const wanted = role.suggests.agent;
    if (!wanted) return undefined;
    const statuses = this.store.allAgentsByHost?.[this.hostId] ?? [];
    const ids = this.agents.filter((a: LiveAgent): boolean =>
      !statuses.some((s: LiveAgentStatus): boolean => s.id === a.id && s.cliTooOld === true))
      .map((a: LiveAgent): string => a.id).sort();
    return roleAgent(wanted, this.pickerAgents(ids, (id: string): string => id));
  }

  private chooseRole(role: YuyuRole | null): void {
    if (this.starting || this.loading) return;
    this.showAgentSheet = false;
    if (role === null) {
      this.selectedRole = null;
      return;
    }
    if (this.accountUnavailable()) return;
    const agent = this.suggestedAgent(role);
    if (agent !== undefined && !this.chooseAgent(agent)) return;
    this.selectedRole = chooseSessionRole(this.hostId, role);
  }

  private effectiveConfig(withRole: boolean = true, cachedLevels?: Set<string>): SessionConfig[] {
    const known = this.knownAgentOptions();
    const resolve = (picks: Map<string, string | boolean>): SessionConfig[] =>
      resolveDraftSessionConfig(this.currentPreparedConfig() ?? [], known?.config ?? [],
        picks, known?.levels, known?.noLevels, known?.remembered, known?.startMode);
    if (!withRole || this.selectedRole === null || this.modeTab !== 'session') return resolve(this.picks);
    const role = this.selectedRole.role;
    if (role.suggests.agent && this.suggestedAgent(role) !== this.agentId) return resolve(this.picks);
    return roleConfig(this.selectedRole, this.picks, resolve,
      !this.isOfficialDisabled() && this.effectiveProvider() === null, cachedLevels);
  }

  private preparedPicks(): Record<string, string | boolean> {
    const config = this.effectiveConfig(false);
    if (this.draftEffortId) {
      return sanitizeDraftPicks(config.filter((o: SessionConfig): boolean => o.id !== this.draftEffortId), this.picks);
    }
    if (!this.selectedRole?.hints.model) return sanitizeDraftPicks(config, this.picks);
    // A level selected for the role's model belongs to creation, including while prepare is opening.
    const model = config.find((o: SessionConfig): boolean => o.category === 'model');
    const shown = this.effectiveConfig().find((o: SessionConfig): boolean => o.category === 'model');
    const localModel = shown?.value !== model?.value;
    const offered = localModel ? config.filter((o: SessionConfig): boolean => o.category !== 'thought_level') : config;
    return sanitizeDraftPicks(offered, this.picks);
  }

  private setPrepared(id: string, value: string | boolean): void {
    const request = this.store.setPreparedConfig(this.hostId, this.preparedId, id, value);
    this.pendingOptions.set(id, request);
    request.then((accepted: boolean): void => {
      if (this.pendingOptions.get(id) !== request) return;
      this.pendingOptions.delete(id);
      if (!accepted && this.picks.get(id) === value) this.retractPick(id);
    });
  }

  private retractPick(id: string): void {
    // A refusal must not replace a draft's read-only restriction with the host's broader mode.
    if (id === 'mode' && this.picks.get(id) === 'read-only') return;
    const next = new Map(this.picks);
    next.delete(id);
    this.picks = next;
    if (this.draftEffortId === id) this.draftEffortId = '';
  }

  // Keep the restriction even when a new account or model has not listed its options yet.
  private resetPicksKeepingReadOnly(options: Record<string, string | boolean> = {}): void {
    const next = new Map<string, string | boolean>(Object.entries(options));
    if (this.picks.get('mode') === 'read-only') next.set('mode', 'read-only');
    this.picks = next;
  }

  private readOnlyMode(config: SessionConfig[]): SessionConfig | undefined {
    const modes = config.filter((item: SessionConfig): boolean =>
      item.category === 'mode' || item.id === 'mode');
    return modes.length === 1 && modes[0].category === 'mode' && modes[0].id === 'mode' &&
      optionTakes(modes[0], 'read-only') ? modes[0] : undefined;
  }

  // A missing mode would let the computer start this draft with its own, possibly broader, default.
  private draftModeReady(config?: SessionConfig[]): boolean {
    if (this.picks.get('mode') !== 'read-only') return true;
    // A live update can withdraw a choice. Neither it nor a preparation can grant one missing from the list.
    return this.readOnlyMode(this.knownAgentOptions()?.config ?? []) !== undefined &&
      this.readOnlyMode(this.liveAgentOptions()?.config ?? []) !== undefined &&
      this.readOnlyMode(config ?? this.effectiveConfig()) !== undefined;
  }

  // An explicit preparation keeps its live mode. The menu overlays picks, even before they take effect.
  private preparedReadOnly(id: string): boolean {
    if (this.preparedId !== id) return false;
    if (!id) return true;
    const mode = this.readOnlyMode(this.currentPreparedConfig() ?? []);
    return mode?.value === 'read-only' && (mode.pending === undefined || mode.pending.value === 'read-only');
  }

  private draftWriteCurrent(options: Record<string, string | boolean>): boolean {
    return this.picks.get('mode') !== 'read-only' || (options['mode'] === 'read-only' && this.draftModeReady());
  }

  private async prepare(): Promise<void> {
    const opening = this.openPrepared();
    this.opening = opening;
    await opening;
    if (this.opening === opening) this.opening = undefined;
  }

  private async openPrepared(): Promise<void> {
    const generation = ++this.generation;
    const host = this.host();
    const agent = this.agentId;
    const config = this.effectiveConfig();
    const sent = this.preparedPicks();
    this.discardCurrentPrepared(this.hostId);
    if (host === undefined || agent.length === 0 || this.hasNoModelSources() || !this.draftModeReady(config)) return;
    const revision = this.removalRevision();
    if (!this.selectionCurrent(host.id, agent)) return;
    const path = this.noProject || this.projectMissingOnSwitch ? null : (this.project()?.path ?? null);
    try {
      const current = this.store.hostAccountGuard(host.id, agent, (): boolean =>
        this.generation === generation && revision === this.removalRevision() && this.selectionCurrent(host.id, agent));
      const prepared = await this.store.prepareSession(host.id, agent, path, sent, this.providerArgForStart(),
        (): boolean => current() && this.draftWriteCurrent(sent));
      if (prepared === null) return;
      if (!current()) {
        void this.store.discardSession(host.id, prepared.id);
        return;
      }
      this.preparedCurrent = current;
      this.preparedId = prepared.id;
      for (const option of prepared.config) {
        if (option.category === 'mode' && sent[option.id] !== undefined && sent[option.id] !== option.value &&
          this.picks.get(option.id) === sent[option.id]) this.retractPick(option.id);
      }
      // Apply choices made while the host was opening the session.
      const latest = this.preparedPicks();
      for (const key of Object.keys(latest)) {
        if (latest[key] !== sent[key]) this.setPrepared(key, latest[key]);
      }
    } catch {
      // Preparation is optional. The host's agents.options still drives the menu and first send.
    }
  }

  private async pick(id: string, value: string | boolean, switchingSource: boolean = false): Promise<void> {
    if (this.starting) return;
    const config = this.effectiveConfig();
    if (id === 'mode' && !this.draftModeReady(config)) return;
    const option = config.find((item: SessionConfig): boolean => item.id === id);
    if (picksFullAccess(option, value, option?.value, this.agentId)) {
      const generation = this.generation;
      const picks = this.picks;
      if (!await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.lang())) ||
        !this.visible || this.starting || this.generation !== generation || this.picks !== picks) return;
    }
    if (this.selectedRole !== null && option !== undefined) {
      this.selectedRole = withManualOption(this.selectedRole, option.category);
    }
    this.picks = new Map(this.picks).set(id, value);
    if (!this.explicitAgent && (option?.category === 'model' || option?.category === 'mode')) {
      this.selectAccount(this.agentId);
    }
    if (option?.category === 'thought_level') {
      this.draftEffortId = '';
      if (this.selectedRole?.hints.model && this.preparedPicks()[id] !== value) this.draftEffortId = id;
    }
    if (option?.category === 'model') {
      this.resetPicksKeepingReadOnly(sanitizeDraftPicks(this.effectiveConfig(), this.picks));
    }
    if (switchingSource) {
      void this.prepare();
    } else if (this.currentPreparedConfig() !== undefined &&
      (option?.category !== 'thought_level' || !this.selectedRole || this.preparedPicks()[id] === value)) {
      this.setPrepared(id, value);
    }
  }

  private chooseAgent(agentId: string): boolean {
    if (this.starting) return false;
    if (!agentId) return false;
    const sameAgent = agentId === this.agentId;
    if (sameAgent && !this.accountUnavailable() && !this.shareId) {
      this.selectAccount(agentId);
      this.keepOptions();
      if (!this.draftModeReady()) void this.loadHostAgentOptions(this.hostId);
      return true;
    }
    if (this.shareId) {
      if (!this.visible || !this.shareCurrent() ||
        !this.agents.some((a: LiveAgent): boolean => a.id === agentId)) return false;
      if (!this.onShareAgentChange(agentId)) {
        this.failed = true;
        this.shareFailure = personalAgentCopy(this.lang()).shareNotStored;
        return false;
      }
      this.clearStartFailure();
    }
    this.needsAccountChoice = false;
    this.selectAccount(agentId);
    this.selectedRole = null;
    this.discardCurrentPrepared(this.hostId);
    this.agentId = agentId;
    this.agentSwitchNote = '';
    if (!sameAgent) {
      this.draftEffortId = '';
      this.resetPicksKeepingReadOnly();
    }
    if (!sameAgent || (this.draftProvider !== null &&
      this.store.providerForHost(this.hostId, this.draftProvider.providerId) === undefined)) {
      this.draftProviderSet = false;
      this.draftProvider = null;
    }
    this.keepOptions();
    if (this.picks.get('mode') === 'read-only' && !this.knownAgentOptions()) {
      void this.loadHostAgentOptions(this.hostId);
    }
    void this.prepare();
    return true;
  }

  private async chooseProject(path: string | null): Promise<void> {
    if (this.shareId) {
      if (!this.starting && path && path !== this.projectPath) this.onResumeShare(this.shareId, this.hostId, path);
      return;
    }
    this.projectPath = path;
    this.noProject = path === null;
    this.projectMissingOnSwitch = false;
    this.projectSwitchNote = '';
    this.restoreWorkflow();
    this.checkout = undefined;
    this.worktreeChoice = undefined;
    this.taskWorktreeChoice = undefined;
    this.cachedProjectFilePaths = [];
    this.cachedProjectFileKey = '';
    void this.prepare();
    void this.refreshGitSummary();
  }

  private canPickWorktree(): boolean {
    if (this.host() === undefined || this.noProject || this.projectMissingOnSwitch) return false;
    const proj = this.project();
    if (proj === undefined) return false;
    return proj.isRepository === true || (proj.repositories !== undefined && proj.repositories.length > 0);
  }

  private canPickWhere(): boolean {
    if (!this.canPickWorktree()) return false;
    return this.modeTab !== 'workflow' || this.project()?.isRepository === true;
  }

  private startsInWorktree(): boolean {
    const proj = this.project();
    if (proj === undefined || !this.canPickWorktree()) return false;
    const computer = this.store.hostSettingsByHost[this.hostId]?.git?.newSessionWorkspace;
    const remembered = computer === 'remember'
      ? projectWorkspace(this.store.workflowOwner(), this.hostId, proj.path)
      : undefined;
    return newSessionWorkspace(undefined, proj.worktreeDefault, computer, remembered) === 'worktree';
  }

  private openWorktreeSheet(): void {
    // A session being started keeps the place it was sent with.
    if (!this.starting) this.showWorktreeSheet = true;
  }

  private where(): WorktreeDraftChoice {
    if (this.modeTab !== 'workflow') {
      if (this.worktreeChoice !== undefined) return this.worktreeChoice;
      if (this.startsInWorktree() && newWorktreeBase(this.checkout) !== undefined) {
        return { mode: 'worktree', base: this.gitBranch, branch: '' };
      }
      return { mode: 'local', base: '', branch: '' };
    }
    return this.taskWorktreeChoice ?? { mode: 'worktree', base: '', branch: '' };
  }

  private applyWorkflow(id: string): void {
    this.selectedWorkflowId = id;
    this.taskPins = {};
    this.modeTab = id.length > 0 ? 'workflow' : 'session';
  }

  private workflowPath(): string {
    const path = this.project()?.path ?? '';
    // A missing selection can temporarily display the first project. It does not own this choice.
    if (IOS_PARITY_UI && (this.shareId || path !== this.projectPath)) return '';
    return path;
  }

  private restoreWorkflow(): void {
    const path = this.workflowPath();
    this.applyWorkflow(this.store.projectWorkflow(this.hostId, path));
    this.reconcileWorkflowChoice();
  }

  private syncWorkflowOwner(): boolean {
    const owner = this.store.workflowOwner();
    if (owner === this.workflowOwner) return false;
    this.workflowOwner = owner;
    return true;
  }

  workflowListChanged(): void {
    if (this.draftPending) {
      if (this.visible) this.restoreDraft();
      return;
    }
    if (!this.optionsReady || !this.shareCurrent()) return;
    if (this.visible) this.syncAgentsFromStore();
    if (this.shareId) return;
    if (this.syncWorkflowOwner()) {
      this.restoreWorkflow();
      this.keepOptions();
      return;
    }
    this.reconcileWorkflowChoice();
  }

  private reconcileWorkflowChoice(): void {
    if (!this.selectedWorkflowId || !this.store.workflowsLoadedByHost[this.hostId] ||
      this.store.workflowsErrorByHost[this.hostId] || this.selectedWorkflow() !== undefined) return;
    if (this.store.unreadableWorkflows.some((row: UnreadableWorkflow): boolean =>
      row.hostId === this.hostId && (row.id === undefined || row.id === this.selectedWorkflowId))) return;
    const path = this.workflowPath();
    if (this.store.projectWorkflow(this.hostId, path) === this.selectedWorkflowId) {
      this.store.projectWorkflow(this.hostId, path, '');
    }
    if (this.currentRoleDraft()?.options && this.modeTab === 'workflow') {
      this.selectedWorkflowId = '';
      this.taskPins = {};
    } else {
      this.applyWorkflow('');
    }
  }

  private chooseWorkflow(id: string): boolean {
    const path = this.workflowPath();
    if (IOS_PARITY_UI && (!this.visible || !this.optionsReady || this.workflowOwner !== this.store.workflowOwner())) {
      return false;
    }
    if (IOS_PARITY_UI && !path) {
      if (id || this.shareId || this.modeTab !== 'workflow' || !this.shareCurrent()) return false;
      // Leave the missing project's preference alone. The first project in the list is not a selection.
      this.projectMissingOnSwitch = !this.noProject;
      this.pickingStep = undefined;
      this.applyWorkflow('');
      return true;
    }
    if (id && !this.store.startableWorkflows(this.hostId).some((wf: WorkflowEntry): boolean => wf.id === id)) return false;
    this.store.projectWorkflow(this.hostId, path, id);
    if (!IOS_PARITY_UI || !id || id !== this.selectedWorkflowId) this.applyWorkflow(id);
    return true;
  }

  private selectedWorkflow(): WorkflowEntry | undefined {
    if (this.workflowOwner.length > 0 && this.workflowOwner !== this.store.workflowOwner()) return undefined;
    if (!this.selectedWorkflowId || (IOS_PARITY_UI && !this.workflowPath())) return undefined;
    return this.store.startableWorkflows(this.hostId).find((wf: WorkflowEntry): boolean => wf.id === this.selectedWorkflowId);
  }

  private setStepPin(stepId: string, pick: StepPick | null): void {
    const next: Record<string, StepPick> = {};
    const keys = Object.keys(this.taskPins);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== stepId) next[keys[i]] = this.taskPins[keys[i]];
    }
    if (pick !== null) next[stepId] = pick;
    this.taskPins = next;
  }

  // MARK: - `@` Mentions lookup

  private handleMentionQuery(query: string | null): void {
    const token = ++this.mentionGen;
    if (query === null || this.host() === undefined) {
      this.mentionFiles = [];
      this.mentionPluginGroups = [];
      this.mentionSearching = false;
      return;
    }
    void this.runMentionSearch(query, token);
  }

  private async runMentionSearch(query: string, token: number): Promise<void> {
    const hostId = this.hostId;
    const projPath = this.project()?.path ?? '';
    const needle = query.trim().toLowerCase();
    this.mentionSearching = true;
    try {
      // 1. Project files
      if (projPath.length > 0) {
        const cacheKey = `${hostId}::${projPath}`;
        if (this.cachedProjectFileKey !== cacheKey) {
          try {
            const list = await this.store.listProjectFiles(hostId, projPath);
            if (token !== this.mentionGen) return;
            this.cachedProjectFilePaths = list.paths;
            this.cachedProjectFileKey = cacheKey;
          } catch {
            this.cachedProjectFilePaths = [];
          }
        }
        const matchedFiles: string[] = [];
        for (let i = 0; i < this.cachedProjectFilePaths.length && matchedFiles.length < 10; i++) {
          const fp = this.cachedProjectFilePaths[i];
          if (needle.length === 0 || fp.toLowerCase().includes(needle)) {
            matchedFiles.push(fp);
          }
        }
        if (token === this.mentionGen) this.mentionFiles = matchedFiles;
      } else {
        this.mentionFiles = [];
      }

      // 2. Plugin mention sources
      const sources: PluginRefSource[] = this.store.pluginRefsByHost[hostId] ?? [];
      const groups: PluginMentionGroupResult[] = [];
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        for (let j = 0; j < src.mentions.length; j++) {
          const decl = src.mentions[j];
          const res = await this.store.searchPluginMentions(hostId, src.pluginId, decl.name, query);
          if (token !== this.mentionGen) return;
          if (res !== null && res.ok && res.items.length > 0) {
            groups.push({
              pluginId: src.pluginId,
              pluginTitle: src.title,
              sourceName: decl.name,
              sourceTitle: decl.title,
              items: res.items.slice(0, 6),
            });
          }
        }
      }
      if (token === this.mentionGen) this.mentionPluginGroups = groups;
    } finally {
      if (token === this.mentionGen) this.mentionSearching = false;
    }
  }

  private keepInterruptedVoice(original: VoiceDraft, text: string): void {
    // A trial has only an in-memory editor. Its text must never become an ordinary new session.
    const trial = this.roleDraft?.trial;
    if (trial && original.id === this.draftId()) {
      if (trial.closed || trial.starting || trial.text !== original.text) return;
      trial.text = text;
      trial.changed?.();
      return;
    }
    this.store.keepVoice(original, text);
  }

  private editPrompt(text: string): void {
    if (!this.visible || !this.shareCurrent() || (this.shareId && this.starting)) return;
    this.clearStartFailure();
    this.prompt = text;
    const trial = this.roleDraft?.trial;
    if (trial) trial.text = text;
    else this.store.setDraft(this.draftId(), text);
    if (this.shareId) this.shareUnconfirmed = this.store.sharedSendUnconfirmed(this.shareId);
  }

  private insertMentionTrigger(): void {
    const next = insertMentionSign(this.prompt, this.prompt.length);
    this.editPrompt(next.text);
    this.handleMentionQuery('');
    setTimeout((): void => this.editor.caretPosition(next.caret), 0);
  }

  private insertSlashTrigger(): void {
    const next = this.prompt.startsWith('/') ? this.prompt : `/${this.prompt}`;
    this.editPrompt(next);
    setTimeout((): void => this.editor.caretPosition(1), 0);
  }

  /** Set while this goes on with what a workflow made. */
  private carried(): CarriedWork | undefined {
    return this.roleDraft?.trial?.carried;
  }

  /** Another computer does not have what the workflow made. */
  private carriedDocuments(): CarriedDocument[] {
    return this.carried()?.hostId === this.hostId ? this.documents : [];
  }

  private dropDocument(link: string): void {
    const carried = this.carried();
    if (carried === undefined || this.starting) return;
    carried.documents = carried.documents.filter((document: CarriedDocument): boolean => document.link !== link);
    this.documents = carried.documents;
  }

  // MARK: - Start Session / Workflow Task

  private canStartSession(): boolean {
    return !this.projectMissingOnSwitch && (this.selectedRole === null || !this.rolePending) &&
      !this.hasNoModelSources() && this.draftModeReady() &&
      (this.picks.get('mode') !== 'read-only' || this.preparedReadOnly(this.preparedId));
  }

  private canStartWorkflow(): boolean {
    const project = this.project();
    return project !== undefined && project.path.trim().length > 0 && project.path === this.projectPath &&
      this.tiles().length === 0 && this.prompt.trim().length > 0 && this.selectedWorkflow() !== undefined &&
      this.draftModeReady();
  }

  private clearStartFailure(): void {
    this.failed = false;
    this.startFailure = '';
    this.shareFailure = '';
  }

  private failureWords(): string {
    return this.failed ? this.shareFailure || this.startFailure || this.strings.nsStartFailed : '';
  }

  /** Only what the user explicitly picked; excludes preparedId and auto defaults that can drift after reconnect. */
  private sessionStartAsked(
    hostId: string,
    agent: string,
    projectPath: string | null,
    text: string,
    role: string | undefined,
    worktree: NewWorktree | undefined,
    carried?: CarriedWork,
    defaultWorktree: boolean = false,
  ): string[] {
    const attachmentIds: string[] = [];
    const tiles = this.tiles();
    for (let i = 0; i < tiles.length; i++) {
      const id = tiles[i].record?.id;
      if (id !== undefined && id.length > 0) attachmentIds.push(id);
    }
    const docLinks: string[] = [];
    if (carried !== undefined && carried.hostId === hostId) {
      for (let i = 0; i < carried.documents.length; i++) {
        docLinks.push(carried.documents[i].link);
      }
    }
    const pickEntries: string[] = [];
    const pickKeys = Array.from(this.picks.keys()).sort();
    for (let i = 0; i < pickKeys.length; i++) {
      const k = pickKeys[i];
      const v = this.picks.get(k);
      if (v !== undefined) pickEntries.push(`${k}=${JSON.stringify(v)}`);
    }
    const pickedProvider = this.draftProvider;
    const providerKey = this.draftProviderSet
      ? (pickedProvider === null
          ? 'official'
          : JSON.stringify([pickedProvider.providerId, pickedProvider.model, pickedProvider.protocol ?? '']))
      : '';
    const worktreeKey = worktree !== undefined
      ? JSON.stringify(defaultWorktree ? ['', ''] : [worktree.base, worktree.branch ?? ''])
      : '';
    return [
      agent,
      projectPath === null ? '' : 'p:' + projectPath,
      text,
      JSON.stringify(attachmentIds),
      JSON.stringify(docLinks),
      role ?? '',
      JSON.stringify(pickEntries),
      providerKey,
      worktreeKey,
    ];
  }

  private shareFailureText(error: Error): string {
    const copy = personalAgentCopy(this.lang());
    if (error.message === 'share_draft_write') return copy.shareDraftNotSent;
    let reason = this.strings.nsStartFailed;
    if (error instanceof HostCallError) {
      reason = rpcFailureWords(error, this.lang(), copy.shareSendRejected);
    } else if (error.message === 'offline' || error.message === 'Host is offline' || !this.store.hostOnline(this.hostId)) {
      reason = copy.shareHostOffline;
    }
    return copy.shareNotSent.replace('{reason}', reason);
  }

  private async start(): Promise<void> {
    if (!this.shareCurrent() || this.starting || (this.roleDraft && !this.optionsReady)) return;
    if (this.ownerDraftId && !this.store.prepareDraftSend(this.ownerDraftId)) return;
    if (this.shareId && (!this.visible || !this.optionsReady || !this.project() ||
      this.modeTab !== 'session' || this.hostId !== this.initialHostId || this.projectPath !== this.initialProjectPath)) return;
    if (!this.optionsReady || !attachmentsReady(this.tiles()) ||
      (!this.prompt.trim() && this.tiles().length === 0)) return;
    if (this.shareId) {
      // A disconnect also invalidates the account guard. Explain this attempt without clearing an earlier warning.
      try {
        this.store.requireHostClient(this.hostId);
      } catch (error) {
        this.failed = true;
        this.shareFailure = this.shareFailureText(error as Error);
        return;
      }
    }
    const beforeAgent = this.agentId;
    this.syncAgentsFromStore();
    const host = this.host();
    const agent = this.agentId;
    if (host === undefined || agent.length === 0 || agent !== beforeAgent || this.accountUnavailable()) return;
    if (this.modeTab === 'workflow' ? !this.canStartWorkflow() : !this.canStartSession()) return;
    const trial = this.roleDraft?.trial;
    if (trial) trial.starting = true;
    this.starting = true;
    this.clearStartFailure();
    const text = this.prompt.trim();
    const generation = this.generation;
    const projectPath = this.noProject || this.projectMissingOnSwitch ? null : (this.project()?.path ?? null);
    const pickedWorktree = this.worktreeChoice;
    const canPick = this.canPickWorktree();
    const wf = this.modeTab === 'workflow' ? this.selectedWorkflow() : undefined;
    const defaultWorktree = wf === undefined && pickedWorktree === undefined && projectPath !== null &&
      canPick && this.startsInWorktree();
    let worktree: NewWorktree | undefined = canPick && pickedWorktree !== undefined
      ? resolveNewWorktree(pickedWorktree) : undefined;
    const knownCheckout = this.checkout;
    const taskWorktree = wf !== undefined && this.canPickWhere()
      ? resolveTaskWorktree(this.taskWorktreeChoice) : undefined;
    const readOnlySession = wf === undefined && this.picks.get('mode') === 'read-only';
    const revision = this.removalRevision();
    // Automatic choices follow the default between attempts, but each queued write owns one login.
    const accountCurrent = this.store.hostAccountGuard(host.id, agent, (): boolean =>
      revision === this.removalRevision() && this.selectionCurrent(host.id, agent));
    try {
      if (wf === undefined && this.picks.size > 0) {
        if (this.opening) await this.opening;
        if (this.pendingOptions.size > 0) await Promise.all(Array.from(this.pendingOptions.values()));
        if (generation !== this.generation || host.id !== this.hostId || !this.shareCurrent()) return;
      }
      const cached = new Set<string>();
      const config = this.effectiveConfig(true, cached);
      const usedConfig = config.filter((o: SessionConfig): boolean => !cached.has(o.id));
      const baseOptions = startValues(usedConfig, this.picks);
      const known = this.knownAgentOptions();
      const givenConfig = known !== undefined
        ? startConfigOptions(known.config, new Map(), known.levels, known.noLevels, known.remembered, known.startMode)
        : [];
      const options = wf !== undefined
        ? workflowStartOptions(baseOptions, this.picks, givenConfig, agent, host.version, usedConfig)
        : baseOptions;
      const preparedId = this.currentPreparedConfig() !== undefined ? this.preparedId : '';
      const current = (): boolean => accountCurrent() && this.draftWriteCurrent(options) &&
        (!readOnlySession || this.preparedReadOnly(preparedId));
      if (wf !== undefined && text.length > 0) {
        // Keep the first attempt's login for retries and draft saves, even for an automatic choice.
        if (!this.explicitAgent) {
          this.selectAccount(agent, false);
          this.keepOptions();
        }
        const taskPins: Record<string, StepPick> = {};
        const ovKeys = Object.keys(this.taskPins);
        for (let i = 0; i < ovKeys.length; i++) taskPins[ovKeys[i]] = this.taskPins[ovKeys[i]];
        const input: TaskStartInput = {
          projectPath: projectPath ?? '',
          workflowId: wf.id,
          text,
          agentId: agent,
          options,
          pins: ovKeys.length > 0 ? taskPins : undefined,
          worktree: taskWorktree,
        };
        const started = await this.store.startTask(host.id, input, trial ? undefined : this.draftId(), current);
        if (trial && trial.text.trim() === text) trial.text = '';
        if (this.visible) {
          if (this.onCreatedTask !== undefined) {
            this.onCreatedTask(host.id, started.summary.id);
          } else {
            this.onBack();
          }
        }
        return;
      }
      const role = this.modeTab === 'session' && this.selectedRole?.hostId === host.id ? sessionRoleRef(this.selectedRole.role) : undefined;
      if (defaultWorktree && projectPath !== null) {
        let status: CheckoutStatus | undefined = knownCheckout;
        if (status === undefined) {
          let timer: number = -1;
          try {
            const read = this.readGitStatus(host.id, projectPath).catch((): undefined => undefined);
            const limit = new Promise<undefined>((resolve): void => {
              timer = setTimeout((): void => resolve(undefined), GIT_STATUS_WAIT_MS);
            });
            status = await Promise.race([read, limit]);
          } catch {
            status = undefined;
          } finally {
            if (timer !== -1) clearTimeout(timer);
          }
          if (generation !== this.generation || host.id !== this.hostId || !this.shareCurrent()) return;
        }
        const defaultBase = newWorktreeBase(status);
        if (defaultBase !== undefined) {
          worktree = { base: defaultBase };
        }
      }
      // When the role goes away the host adopts the prepared session as-is, ignoring create options.
      const effort = this.draftEffortId;
      const picked = this.picks.get(effort);
      if (!role && preparedId && effort && picked !== undefined && options[effort] === picked) {
        const live = this.currentPreparedConfig() ?? [];
        if (!current() || preparedId !== this.preparedId || host.id !== this.hostId ||
          sanitizeDraftPicks(live, this.picks)[effort] !== picked) throw new Error('Effort unavailable');
        if (!await this.store.setPreparedConfig(host.id, preparedId, effort, picked)) throw new Error('Effort change failed');
        if (preparedId !== this.preparedId || host.id !== this.hostId) return;
      }
      const provider = this.providerArgForStart();
      const promptText = text.length > 0 ? text : undefined;
      const prepId = preparedId.length > 0 ? preparedId : undefined;
      const id = this.shareId
        ? await this.store.createSession(host.id, agent, projectPath, options,
            promptText, prepId, worktree, provider, role, this.shareId, trial, current)
        : await this.store.sendOnce(host.id, 'new-session', 'sessions.create',
            this.sessionStartAsked(host.id, agent, projectPath, text, role, worktree, trial?.carried, defaultWorktree),
            (requestId: string): Promise<string> => this.store.createSession(host.id, agent, projectPath, options,
              promptText, prepId, worktree, provider, role, '', trial, current, requestId));
      if (trial && trial.text.trim() === text) trial.text = '';
      // The host borrows options from a preparation but cannot adopt it when a role adds tools.
      if (role !== undefined && preparedId.length > 0) void this.store.discardSession(host.id, preparedId);
      if (this.hostId === host.id && this.preparedId === preparedId) {
        this.preparedCurrent = undefined;
        this.preparedId = '';
      }
      if (this.visible) {
        this.onCreated(id);
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Host request failed');
      const uncertain = !!this.shareId && err.message === 'share_unconfirmed';
      this.failed = !uncertain;
      if (this.shareId) {
        this.shareUnconfirmed = uncertain || this.store.sharedSendUnconfirmed(this.shareId);
        if (!uncertain) this.shareFailure = this.shareFailureText(err);
      } else {
        this.startFailure = this.store.sendFailureWords(host.id, err, this.lang()) || this.strings.nsStartFailed;
      }
    } finally {
      this.starting = false;
      if (trial) {
        trial.starting = false;
        trial.changed?.();
      }
    }
  }

  private async handleStarLineTap(): Promise<void> {
    if (this.store.starBusy) return;
    const hostStarred = await this.store.starViaHost();
    if (hostStarred) {
      showAppToast(this.strings.starThanks, 'star-filled');
      return;
    }
    this.store.markStarOpened();
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      openGuardedExternalLink(ctx, 'https://github.com/yuyu-works/yuyu-code', this.strings.language);
    } catch {
      // Ignore browser open failure.
    }
  }

  private openExistingSession(sessionId: string, imported: boolean = false): void {
    if (this.onOpenSession !== undefined) {
      this.onOpenSession(sessionId, imported);
    } else {
      this.onCreated(sessionId);
    }
  }

  private openArtifactItem(artifact: ArtifactSummary): void {
    if (this.onOpenArtifact !== undefined) {
      this.onOpenArtifact(artifact);
    } else {
      this.previewArtifact = artifact;
    }
  }

  private openManageAgents(agentId?: string): void {
    if (this.onOpenManageAgents !== undefined) {
      this.onOpenManageAgents(this.hostId, agentId);
    } else {
      void this.store.refreshHostAgents(this.hostId);
    }
  }

  private openWorktreeSettings(): void {
    const proj = this.project();
    if (proj === undefined) return;
    if (this.onOpenWorktreeSettings !== undefined) {
      this.onOpenWorktreeSettings(this.hostId, proj.path, proj.name);
    } else {
      this.worktreeSettingsOpen = true;
    }
  }

  private greeting(): string {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return this.strings.nsGreetMorning;
    if (hour >= 12 && hour < 18) return this.strings.nsGreetAfternoon;
    if (hour >= 18 && hour < 23) return this.strings.nsGreetEvening;
    return this.strings.nsGreetLate;
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  @Builder
  private FolderSheet() {
    if (this.host() !== undefined) {
      HostFolderBrowser({
        hostId: this.hostId,
        hostName: this.host()?.name ?? '',
        windows: this.host()?.platform === 'win32',
        store: this.store,
        palette: this.palette,
        strings: this.strings,
        textStep: this.store.textSizeIndex,
        onClose: (): void => { this.browsingFolders = false; },
        onAdded: (hostId: string, project: LiveProject): void => {
          if (!this.visible || !this.browsingFolders || hostId !== this.hostId) return;
          this.browsingFolders = false;
          if (!this.projects.some((item: LiveProject): boolean => item.path === project.path)) {
            this.projects = this.projects.concat([project]);
          }
          void this.chooseProject(project.path);
        },
      });
    }
  }

  @Builder
  private TopHeaderBar() {
    Row({ space: 10 }) {
      // Liquid Glass round back button
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width(38)
          .height(38)
          .borderRadius(19)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });
        BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
      }
      .width(38)
      .height(38)
      .borderRadius(19)
      .border({ width: 0.5, color: this.glassBorder() })
      .shadow({ radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
      .accessibilityText(this.strings.back)
      .onClick((): void => this.onBack());

      if (!this.shareId && this.carried() === undefined && this.host() !== undefined) {
        Column() {
          YuyuSegmented({
            options: ['session', 'workflow'],
            names: [homeNewSessionStrings(this.lang()).sessionTab, homeNewSessionStrings(this.lang()).workflowTab],
            selection: this.modeTab,
            palette: this.palette,
            onPick: (val: string): void => {
              if (val === 'workflow') this.modeTab = 'workflow';
              else this.chooseWorkflow('');
              if (this.modeTab === 'workflow' && this.selectedWorkflow() === undefined) {
                this.showWorkflowSheet = true;
              }
            },
          });
        }
        .layoutWeight(1)
        .constraintSize({ maxWidth: 220 });
      } else {
        Text(this.strings.newSession)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .textAlign(TextAlign.Center)
          .layoutWeight(1);
      }

      Column().width(38).height(38);
    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceBetween)
    .alignItems(VerticalAlign.Center)
    .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 8 });
  }

  private coversVoiceInput(): boolean {
    return this.browsingFolders || this.showProjectSheet || this.worktreeSettingsOpen || this.previewArtifact !== null;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      PanelCover({ covered: this.coversVoiceInput(), current: (): boolean => this.coversVoiceInput() });
      Column() {
        if (IOS_PARITY_UI && this.carried() === undefined) {
          YuyuNewSessionPage({
            route: this.roleDraft,
            onPosition: (value: YuyuNewSessionPosition): void => { this.sessionPosition = value; },
            ready: !this.loading && this.shareCurrent() && (this.optionsReady || !this.host()),
            current: (): boolean => this.visible && this.shareCurrent(),
            projectPath: this.project()?.path ?? '', stepId: this.pickingStep?.id ?? '',
            panel: this.showComputerSheet ? 'computer' : this.showProjectSheet ? 'folder' :
              this.showWorktreeSheet ? 'branch' : this.showAgentSheet ? 'agent' :
              this.showWorkflowSheet ? 'flowchart' : this.pickingStep ? 'step' :
              this.browsingFolders ? 'browse' : this.showImportSheet ? 'import' :
              this.worktreeSettingsOpen ? 'settings' :
              this.card === 'mode' || this.card === 'model' || this.card === 'commands' ? this.card : 'none',
            onBrowse: (): void => { this.browsingFolders = true; },
            onImport: (): void => { this.showImportSheet = true; },
            onSettings: (): void => { this.worktreeSettingsOpen = true; },
            onMenu: (kind: ComposerCardKind): void => { this.card = kind; },
            store: this.store, strings: this.strings, palette: this.palette, isDark: this.isDark, topInset: this.topInset,
            greeting: this.greeting(), empty: this.prompt.trim().length === 0,
            sessions: this.pickUpSessions(), artifacts: this.latestArtifacts(),
            connected: this.host() !== undefined, computerCount: this.hosts.length,
            hostId: this.hostId, hostName: this.selectedHostSummary()?.name ?? '',
            projectName: this.project()?.name ?? '', noProject: this.noProject, projectNote: this.projectSwitchNote,
            canPickWorktree: this.canPickWhere(), worktree: this.where(),
            branch: this.gitBranch, changes: this.gitChangeCount,
            loading: this.loading, hasAgents: this.agents.length > 0,
            agentId: this.accountUnavailable() ? '' : this.agentId,
            agentName: this.accountUnavailable() ? '' : this.agents.find((agent: LiveAgent): boolean => agent.id === this.agentId)?.name ?? '',
            roleLabel: this.roleLabel(), agentNote: this.agentSwitchNote,
            workflowMode: this.modeTab === 'workflow', hasWorkflowProject: !!this.workflowPath(), workflow: this.selectedWorkflow(),
            pins: this.taskPins,
            sharing: !!this.shareId, inbox: this.inbox, retryableFiles: this.retryableFiles,
            canRetry: this.retryableFiles.length > 0 && !this.reuploading && this.store.canUpload(this.initialHostId),
            failure: this.failureWords(),
            shareUnconfirmed: this.shareUnconfirmed,
            onBack: (): void => this.onBack(),
            onResumeShare: (id: string): void => this.onResumeShare(id),
            onRetry: (key: string): void => { void this.reuploadSharedFile(key); },
            onSession: (id: string): void => this.openExistingSession(id),
            onArtifact: (item: ArtifactSummary): void => this.openArtifactItem(item),
            onViewAll: this.onOpenArtifactsTab, onAddComputer: this.onAddComputer,
            onComputer: (): void => { this.showComputerSheet = true; },
            onProject: (): void => { this.showProjectSheet = true; },
            onWorktree: (): void => this.openWorktreeSheet(),
            onAgent: (): void => { this.showAgentSheet = true; },
            onAgentsChanged: (): void => this.syncAgentsFromStore(),
            onWorkflow: (): void => { this.showWorkflowSheet = true; },
            onStep: (step: WorkflowStep): void => { this.pickingStep = step; },
            onClearWorkflow: (): void => { this.chooseWorkflow(''); },
            onStar: (): void => { void this.handleStarLineTap(); },
          }).layoutWeight(1);
        } else {
          this.TopHeaderBar();

          // Scrollable v21 block layout
          Scroll() {
            Column({ space: 16 }) {
              if (!this.shareId && this.inbox.length > 0) {
                ForEach(this.inbox, (item: PendingSystemShare) => {
                  Text(personalAgentCopy(this.lang()).shareResume + ' · ' + (item.note || item.payload.items[0]?.title || ''))
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.control)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                    .padding(12)
                    .backgroundColor(this.palette.controlTint)
                    .borderRadius(12)
                    .onClick((): void => this.onResumeShare(item.payload.id));
                }, (item: PendingSystemShare): string => JSON.stringify([item.payload.id, item.note]));
              }
              if (this.carried() === undefined) {
                NewSessionCompactHero({
                  greeting: this.greeting(),
                  palette: this.palette,
                });
              }

              if (this.carried() !== undefined && this.host() !== undefined && (this.loading || this.agents.length > 0)) {
                Text(returnCopy(this.lang()).carryTitle)
                  .fontSize(scaledFont(24, this.store.textSizeIndex))
                  .lineHeight(scaledFont(32, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .textAlign(TextAlign.Center)
                  .lineBreakStrategy(LineBreakStrategy.BALANCED)
                  .width('100%')
                  .margin({ top: Math.max(24, this.room * 0.39) });
              } else if (this.host() === undefined) {
                // No computer connected state
                Column({ space: 8 }) {
                  YuyuIcon({ icon: 'wifi-off', iconSize: 22, tint: this.palette.warning });
                  Text(homeNewSessionStrings(this.lang()).noComputerConnectedTitle)
                    .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(homeNewSessionStrings(this.lang()).noComputerConnectedBody)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center);
                }
                .width('100%')
                .padding(20)
                .borderRadius(16)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.lineSubtle })
                .alignItems(HorizontalAlign.Center);

                // Still let the user inspect paired computers (and Update Kettu warnings)
                NewSessionComputerBlock({
                  hosts: this.hosts,
                  selectedHostId: this.hostId,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  onSelectHost: (id: string): void => { void this.chooseHost(id, true); },
                  onOpenAllSheet: (): void => { this.showComputerSheet = true; },
                });

                NewSessionPickUpBlock({
                  sessions: this.pickUpSessions(),
                  multiHost: this.hosts.length > 1,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                  reduceMotion: this.store.reduceMotion,
                  onPickSession: (sid: string): void => this.openExistingSession(sid),
                });
              } else if (this.modeTab === 'workflow') {
                // Workflow mode
                NewSessionComputerBlock({
                  hosts: this.hosts,
                  selectedHostId: this.hostId,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  onSelectHost: (id: string): void => { void this.chooseHost(id, true); },
                  onOpenAllSheet: (): void => { this.showComputerSheet = true; },
                });

                NewSessionProjectBlock({
                  project: this.project(),
                  noProject: this.noProject,
                  projectMissing: this.projectMissingOnSwitch,
                  hostName: this.host()?.name ?? '',
                  hostOnline: true,
                  canPickWorktree: this.canPickWhere(),
                  worktreeChoice: this.where(),
                  gitBranch: this.gitBranch,
                  gitChangeCount: this.gitChangeCount,
                  switchNote: this.projectSwitchNote,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  reduceMotion: this.store.reduceMotion,
                  onTapProject: (): void => { this.showProjectSheet = true; },
                  onTapWorktree: (): void => this.openWorktreeSheet(),
                });

                if (this.selectedWorkflow() !== undefined) {
                  TaskStepsCard({
                    store: this.store,
                    hostId: this.hostId,
                    workflow: this.selectedWorkflow()!,
                    pins: this.taskPins,
                    palette: this.palette,
                    lang: this.strings.language,
                    onTapStep: (step: WorkflowStep): void => { this.pickingStep = step; },
                    onClearWorkflow: (): void => {
                      this.chooseWorkflow('');
                    },
                  });
                } else {
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'flowchart', iconSize: 18, tint: this.palette.iconInk });
                    Text(homeNewSessionStrings(this.lang()).chooseWorkflow)
                      .fontSize(scaledFont(15, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
                  }
                  .width('100%')
                  .padding(14)
                  .borderRadius(16)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.lineSubtle })
                  .onClick((): void => { this.showWorkflowSheet = true; });
                }
              } else {
                // Session mode v21 blocks
                NewSessionPickUpBlock({
                  sessions: this.pickUpSessions(),
                  multiHost: this.hosts.length > 1,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  isDark: this.isDark,
                  reduceMotion: this.store.reduceMotion,
                  onPickSession: (sid: string): void => this.openExistingSession(sid),
                });

                NewSessionLatestArtifactsBlock({
                  artifacts: this.latestArtifacts(),
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  showViewAll: this.onOpenArtifactsTab !== undefined,
                  onOpenArtifact: (art: ArtifactSummary): void => this.openArtifactItem(art),
                  onViewAll: (): void => {
                    if (this.onOpenArtifactsTab !== undefined) this.onOpenArtifactsTab();
                  },
                });

                NewSessionComputerBlock({
                  hosts: this.hosts,
                  selectedHostId: this.hostId,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  onSelectHost: (id: string): void => { void this.chooseHost(id, true); },
                  onOpenAllSheet: (): void => { this.showComputerSheet = true; },
                });

                NewSessionProjectBlock({
                  project: this.project(),
                  noProject: this.noProject,
                  projectMissing: this.projectMissingOnSwitch,
                  hostName: this.host()?.name ?? '',
                  hostOnline: true,
                  canPickWorktree: this.canPickWhere(),
                  worktreeChoice: this.where(),
                  gitBranch: this.gitBranch,
                  gitChangeCount: this.gitChangeCount,
                  switchNote: this.projectSwitchNote,
                  palette: this.palette,
                  lang: this.lang(),
                  textSizeIndex: this.store.textSizeIndex,
                  reduceMotion: this.store.reduceMotion,
                  onTapProject: (): void => { this.showProjectSheet = true; },
                  onTapWorktree: (): void => this.openWorktreeSheet(),
                });

                if (this.loading) {
                  Row({ space: 8 }) {
                    TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16, reduceMotion: this.store.reduceMotion });
                  }
                  .width('100%')
                  .justifyContent(FlexAlign.Center)
                  .padding({ top: 12, bottom: 12 });
                } else if (this.agents.length === 0) {
                  AgentGuide({
                    store: this.store,
                    hostId: this.hostId,
                    palette: this.palette,
                    lang: this.strings.language,
                    onChanged: (): void => this.syncAgentsFromStore(),
                  });
                } else {
                  NewSessionAgentBlock({
                    rows: this.agentDisplayRows(),
                    selectedAgentId: this.accountUnavailable() ? '' : this.agentId,
                    switchNote: this.agentSwitchNote,
                    roleLabel: this.roleLabel(),
                    palette: this.palette,
                    lang: this.lang(),
                    textSizeIndex: this.store.textSizeIndex,
                    isDark: this.isDark,
                    onSelectAgent: (id: string): void => { void this.chooseAgent(id); },
                    onOpenAllSheet: (): void => { this.showAgentSheet = true; },
                  });
                }
              }

              ForEach(this.retryableFiles, (tile: DraftTile) => {
                Button(personalAgentCopy(this.lang()).shareReupload.replace('{name}', tile.name))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(!this.reuploading && this.store.canUpload(this.initialHostId))
                  .onClick((): void => { void this.reuploadSharedFile(tile.key); });
              }, (tile: DraftTile): string => tile.key);

              if (this.failed) {
                Text(this.failureWords())
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .textAlign(TextAlign.Center)
                  .width('100%');
              }
              if (this.shareUnconfirmed) {
                Text(personalAgentCopy(this.lang()).shareSendUnconfirmed)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .textAlign(TextAlign.Center)
                  .width('100%');
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 6, bottom: 20 });
          }
          .layoutWeight(1)
          .width('100%')
          .align(Alignment.Top)
          .scrollBar(BarState.Off)
          .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
            if (typeof next.height === 'number') this.room = next.height;
          });

          // Quiet GitHub star line when prompt empty
          if (this.store.shouldShowStarPrompt() && this.prompt.trim().length === 0) {
            Row({ space: 8 }) {
              if (this.store.starBusy) {
                TurnDots({ color: this.palette.ink3, dotGridSize: 14, phase: 'fetch', reduceMotion: this.store.reduceMotion });
              } else {
                YuyuIcon({ icon: 'star-filled', iconSize: 14, tint: this.palette.fox });
              }
              Text(this.store.starBusy ? this.strings.starStarring : this.strings.starQuietPrompt)
                .fontSize(13)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
                .onClick((): void => { void this.handleStarLineTap(); });
              Stack() {
                YuyuIcon({ icon: 'close', iconSize: 12, tint: this.palette.ink3 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.strings.nsClose)
              .onClick((): void => this.store.dismissStarPrompt());
            }
            .width('100%')
            .padding({ left: 16, right: 12, top: 4, bottom: 4 });
          }
        }

        if (this.optionsReady && this.accountUnavailable()) {
          Button(yuyuAgentText(this.strings.language).reselect)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => { this.showAgentSheet = true; });
        }

        // Streamlined v21 Composer with enabled `@` mentions & `/` slash commands
        Column() {
        NewSessionComposer({
          currentHost: (): string => this.hostId,
          currentPrompt: (): string => this.prompt,
          keepAccountVoice: this.store.keepAccountVoice, voiceRevision: this.store.voiceRevision,
          keepVoice: (original: VoiceDraft, text: string): void => this.keepInterruptedVoice(original, text),
          editor: this.editor,
          text: this.prompt,
          enabledState: this.shareCurrent() && this.optionsReady && (!this.shareId || !!this.project()) &&
            this.host() !== undefined && this.agentId.length > 0 && !this.accountUnavailable() &&
            (this.modeTab === 'workflow' ? this.canStartWorkflow()
              : this.canStartSession()) &&
            (this.prompt.trim().length > 0 || this.tiles().length > 0),
          items: this.tiles(),
          documents: this.carriedDocuments(),
          note: this.carried() !== undefined && this.prompt === this.carried()!.offered
            ? returnCopy(this.lang()).written : '',
          onRemoveDocument: (link: string): void => this.dropDocument(link),
          draftHost: this.hostId, draftOwner: this.draftId(),
          readUnsupported: this.store.draftImageUnsupported[this.hostId] === true,
          readDraftImage: (host: string, id: string, open: () => boolean): Promise<string | undefined> =>
            this.store.readDraftImage(this.draftId(), host, id, open, this.roleDraft?.trial?.box),
          workflowMode: this.modeTab === 'workflow',
          canAttach: this.canAttach(),
          onRemoveAttachment: (key: string): void => {
            this.clearStartFailure();
            this.removeFile(key);
          },
          palette: this.palette,
          strings: this.strings,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          host: this.host(),
          project: this.project(),
          noProject: this.noProject,
          hostsCount: this.onlineHosts().length,
          agents: this.agents,
          agentId: this.agentId,
          config: this.effectiveConfig(),
          activeProvider: this.effectiveProvider(),
          modelWords: this.chosenModelWords(),
          officialDisabled: this.isOfficialDisabled(),
          hasUsableProvider: this.boundProviders().length > 0,
          starting: this.starting,
          openCard: this.card,
          hideLocationRow: this.carried() === undefined,
          commands: this.availableSlashCommands(),
          mentionFiles: this.mentionFiles,
          mentionPluginGroups: this.mentionPluginGroups,
          mentionSearching: this.mentionSearching,
          workflowName: this.modeTab === 'workflow' && this.selectedWorkflow() !== undefined
            ? workflowEntryShownName(this.selectedWorkflow()!, this.strings.language)
            : '',
          hasWorkflows: !this.shareId && (!IOS_PARITY_UI || !!this.workflowPath()) && this.store.startableWorkflows(this.hostId).length > 0,
          onText: (text: string): void => this.editPrompt(text),
          onMentionQuery: (q: string | null): void => this.handleMentionQuery(q),
          onPickMention: (_payload: MentionPickPayload): void => {},
          onSend: (): void => { void this.start(); },
          onCardToggle: (kind: ComposerCardKind): void => this.toggleCard(kind),
          onTapWorktree: (): void => {
            this.getUIContext().getFocusController().clearFocus();
            this.closeCard();
            this.openWorktreeSheet();
          },
          onTapWorkflow: (): void => {
            if (this.shareId || (IOS_PARITY_UI && !this.workflowPath())) return;
            this.getUIContext().getFocusController().clearFocus();
            this.closeCard();
            if (!IOS_PARITY_UI) this.modeTab = 'workflow';
            this.showWorkflowSheet = true;
          },
          onGeometry: (geometry: ComposerGeometry): void => { this.geometry = geometry; },
        }).enabled(!this.draftPending);
        }
        .width('100%')
        .constraintSize({ maxWidth: 760 });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app)
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Up) this.editor.stopEditing();
      });

      // Floating composer menu cards (+ attachments/mentions/commands, permission mode, model)
      ComposerMenuLayer({
        canAttach: this.canAttach(),
        onPickAttachment: (source: AttachmentSource): void => { void this.pickAttachment(source); },
        onInsertMention: (): void => this.insertMentionTrigger(),
        onInsertSlash: (): void => this.insertSlashTrigger(),
        card: this.modeTab === 'workflow' && this.card === 'commands' ? 'none' : this.card,
        geometry: this.geometry,
        palette: this.palette,
        strings: this.strings,
        textSizeIndex: this.store.textSizeIndex,
        isDark: this.isDark,
        topBarHeight: this.topInset + 52,
        host: this.host(),
        onlineHosts: this.onlineHosts(),
        project: this.project(),
        allowNoProject: !this.shareId,
        noProject: this.noProject,
        projectsList: this.pickerProjects(),
        agents: this.pickerAgents(this.agents, (agent: LiveAgent): string => agent.id),
        agentId: this.agentId,
        config: this.effectiveConfig(),
        boundProviders: this.boundProviders(),
        hostProviders: this.store.providersForHost(this.hostId),
        activeProvider: this.effectiveProvider(),
        baseProvider: this.effectiveProvider(),
        officialDisabled: this.isOfficialDisabled(),
        hasTurns: false,
        modelRefreshFailed: this.newSessionModelRefreshFailed(),
        modelOnline: this.host() !== undefined,
        modelLoading: this.newSessionModelLoading(),
        modelSignedOut: !this.isOfficialDisabled() && this.boundProviders().length === 0 &&
          (this.store.allAgentsByHost[this.hostId] ?? [])
            .find((a: LiveAgentStatus): boolean => a.id === this.agentId)?.signIn === 'required',
        commands: this.availableSlashCommands(),
        onPick: (id: string, value: string | boolean): void => { void this.pick(id, value); },
        onPickProvider: (provider: SessionProviderView | null, officialModelId?: string): void => {
          this.handlePickProvider(provider, officialModelId);
        },
        onChooseHost: (hostId: string): void => { void this.chooseHost(hostId, true); },
        canBrowse: !this.loading && !this.starting && this.host() !== undefined,
        onBrowseFolder: (): void => {
          this.getUIContext().getFocusController().clearFocus();
          this.browsingFolders = true;
        },
        onChooseProject: (path: string | null): void => { void this.chooseProject(path); },
        onChooseAgent: (agentId: string): void => { void this.chooseAgent(agentId); },
        onPickCommand: (cmd: SessionCommand): void => {
          const filled = `/${cmd.name} `;
          this.editPrompt(filled);
          setTimeout((): void => this.editor.caretPosition(filled.length), 0);
        },
        onClose: (): void => this.closeCard(),
      });

      // Modal sheets for v21 blocks
      if (this.showComputerSheet) {
        NewSessionComputerSheet({
          pickerPosition: this.sessionPosition?.computer,
          store: this.store,
          hosts: this.hosts,
          selectedHostId: this.hostId,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onDismiss: (): void => { this.showComputerSheet = false; },
          onSelectHost: (id: string): void => { void this.chooseHost(id, true); },
        });
      }

      if (this.showProjectSheet && this.host() !== undefined) {
        NewSessionProjectSheet({
          pickerPosition: this.sessionPosition?.picker(this.hostId, 'project'),
          projects: this.pickerProjects(),
          selectedPath: this.project()?.path ?? this.projectPath,
          allowNoProject: !this.shareId,
          noProject: this.noProject,
          hostName: this.host()?.name ?? '',
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          reduceMotion: this.store.reduceMotion,
          onDismiss: (): void => { this.showProjectSheet = false; },
          onChooseProject: (path: string | null): void => { void this.chooseProject(path); },
          onBrowseFolder: (): void => {
            this.getUIContext().getFocusController().clearFocus();
            this.browsingFolders = true;
          },
          onImportSessions: (): void => { this.showImportSheet = true; },
        });
      }

      if (this.showWorktreeSheet && this.project() !== undefined) {
        NewSessionWorktreeBlockSheet({
          store: this.store,
          hostId: this.hostId,
          projectPath: this.project()!.path,
          projectName: this.project()!.name,
          initialChoice: this.where(),
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          onClose: (): void => { this.showWorktreeSheet = false; },
          onConfirm: (choice: WorktreeDraftChoice): void => {
            if (this.modeTab === 'workflow') {
              this.taskWorktreeChoice = choice;
            } else {
              this.worktreeChoice = choice;
              const proj = this.project();
              const computer = this.store.hostSettingsByHost[this.hostId]?.git?.newSessionWorkspace;
              if (proj !== undefined && keepsWorkspacePick(proj.worktreeDefault, computer)) {
                keepProjectWorkspace(this.store.workflowOwner(), this.hostId, proj.path, choice.mode);
              }
            }
            this.showWorktreeSheet = false;
          },
          onOpenWorktreeSettings: (): void => this.openWorktreeSettings(),
        });
      }

      if (this.showAgentSheet && this.host() !== undefined) {
        NewSessionAgentSheet({
          pickerPosition: this.sessionPosition?.picker(this.hostId, 'agent'),
          store: this.store,
          hostId: this.hostId,
          rows: this.agentDisplayRows(),
          selectedAgentId: this.accountUnavailable() ? '' : this.agentId,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          roles: this.roles,
          roleRef: this.selectedRole?.role.ref ?? '',
          roleFailed: this.roleFailed,
          onRole: (role: YuyuRole | null): void => this.chooseRole(role),
          onRetryRoles: (): void => { void this.loadRoles(); },
          onDismiss: (): void => { this.showAgentSheet = false; },
          onSelectAgent: (id: string): void => { void this.chooseAgent(id); },
          onSignInAgent: (id: string): void => this.openManageAgents(id),
          onInstallAgent: (id: string): void => toastFailure(
            this.store.installHostAgent(this.hostId, id).then((): void => this.syncAgentsFromStore()),
            this.lang()),
          onUpdateAgent: (id: string): void => toastFailure(
            this.store.updateHostAgentCli(this.hostId, id).then((): Promise<void> => this.store.refreshHostAgents(this.hostId)),
            this.lang()),
          onOpenAgent: (id: string): void => this.openManageAgents(id),
          onManageAgents: (): void => this.openManageAgents(),
        });
      }

      if (this.showImportSheet && this.project() !== undefined) {
        ImportSessionsSheet({
          store: this.store,
          hostId: this.hostId,
          projectPath: this.project()!.path,
          projectName: this.project()!.name,
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          onDismiss: (): void => { this.showImportSheet = false; },
          onImported: (sessionId: string | null, count: number): void => {
            if (count === 1 && sessionId !== null) this.openExistingSession(sessionId, true);
          },
        });
      }

      if (this.worktreeSettingsOpen && this.project() !== undefined) {
        WorktreeSettingsPage({
          store: this.store,
          hostId: this.hostId,
          projectPath: this.project()!.path,
          projectName: this.project()!.name,
          palette: this.palette,
          lang: this.lang(),
          isDark: this.isDark,
          topInset: this.topInset,
          onBack: (): void => { this.worktreeSettingsOpen = false; },
        });
      }

      if (this.showWorkflowSheet) {
        WorkflowSheet({
          store: this.store,
          hostId: this.hostId,
          selectedWorkflowId: this.selectedWorkflowId,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.strings.language,
          onClose: (): void => { this.showWorkflowSheet = false; },
          onPickChat: (): void => {
            this.chooseWorkflow('');
          },
          onPickWorkflow: (wf: WorkflowEntry): boolean => wf.hostId === this.hostId && this.chooseWorkflow(wf.id),
          onOpenLibrary: this.onOpenWorkflowLibrary !== undefined
            ? (): void => {
              if (this.onOpenWorkflowLibrary !== undefined) this.onOpenWorkflowLibrary(this.hostId);
            }
            : undefined,
        });
      }

      if (this.pickingStep !== undefined) {
        StepPickSheet({
          store: this.store,
          hostId: this.hostId,
          stepTitle: this.selectedWorkflow()?.workflow !== undefined
            ? workflowStepDisplayName(this.selectedWorkflow()!.workflow!, this.pickingStep.id, this.strings.language)
            : this.pickingStep.name,
          currentPick: this.taskPins[this.pickingStep.id] ?? this.selectedWorkflow()?.pins[this.pickingStep.id],
          avoidAgentId: this.pickingStep.reviewOf.length > 0
            ? (this.taskPins[this.pickingStep.reviewOf[0]]?.agentId ??
              this.selectedWorkflow()?.pins[this.pickingStep.reviewOf[0]]?.agentId ?? '')
            : '',
          allowPinEveryTask: this.selectedWorkflow() !== undefined,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.strings.language,
          onClose: (): void => { this.pickingStep = undefined; },
          onConfirm: (pick: StepPick | null, pinForEveryTask: boolean): void => {
            const target = this.pickingStep;
            const wf = this.selectedWorkflow();
            this.pickingStep = undefined;
            if (target === undefined) return;
            const wfPin = wf?.pins[target.id];
            this.setStepPin(target.id, phoneStepPick(pick, null, wfPin));
            if (pinForEveryTask && wf !== undefined) {
              void this.store.pinWorkflowStep(this.hostId, wf.id, target.id, phoneStepPick(pick, wfPin));
            }
          },
        });
      }

      // Inline Artifact preview overlay when parent does not wire onOpenArtifact
      if (this.previewArtifact !== null) {
        Stack({ alignContent: Alignment.Bottom }) {
          Scrim({ tint: '#55000000', onBack: (): void => { this.previewArtifact = null; } });
          Column({ space: 10 }) {
            Row() {
              Text(this.previewArtifact.title)
                .fontSize(scaledFont(17, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(32)
              .height(32)
              .borderRadius(16)
              .backgroundColor(this.palette.subtle)
              .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(this.strings.nsClose)
              .onClick((): void => { this.previewArtifact = null; });
            }
            .width('100%');
            ArtifactPreview({
              store: this.store,
              art: this.previewArtifact,
              palette: this.palette,
              dark: this.isDark,
              offline: !this.store.isHostConnected(this.previewArtifact.hostId),
              zh: this.lang() === 'zh-CN',
              detail: true,
            })
              .layoutWeight(1)
              .width('100%');
          }
          .width('100%')
          .height('82%')
          .padding({ left: 16, right: 16, top: 14, bottom: 20 + this.bottomInset })
          .borderRadius({ topLeft: 24, topRight: 24 })
          .backgroundColor(this.palette.card)
          .onClick((): void => {});
        }
        .width('100%')
        .height('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app)
    .bindSheet($$this.browsingFolders, this.FolderSheet, {
      height: SheetSize.LARGE,
      dragBar: false,
      showClose: false,
      backgroundColor: this.palette.app,
    });
  }
}
