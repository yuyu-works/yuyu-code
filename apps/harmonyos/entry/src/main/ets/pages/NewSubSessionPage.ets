import { securityLock } from '../state/SecurityLockStore';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { common } from '@kit.AbilityKit';
import { isBooleanOption, picksFullAccess, rawSessionIdOf, startConfigOptions, startValues } from '@yuyu/kit';
import type { AttachmentRecord, BoundModelProvider, HostSummary, ModelWords, SessionConfig, SessionProviderView, SessionSummary } from '@yuyu/kit';
import { AgentBubble } from '../components/AgentMark';
import { formatClockTime } from '../components/HomeTreeRows';
import { YuyuIcon } from '../components/YuyuIcon';
import { ComposerMenuLayer, NewSessionComposer } from '../components/NewSessionComposer';
import type { ComposerCardKind, ComposerGeometry } from '../components/NewSessionComposer';
import { PageTitleBar } from '../components/PageTitleBar';
import type { AppStore } from '../state/AppStore';
import { ATTACHMENT_COUNT, AttachmentDraft, attachmentsReady } from '../state/AttachmentDraft';
import type { DraftTile } from '../state/AttachmentDraft';
import type { AttachmentSource } from '../state/AttachmentPicker';
import type { LiveAgent, LiveAgentStatus } from '../state/LiveSessions';
import { subSessionDraftId, subSessionFromDraftOptions, subSessionToDraftOptions } from '../state/SubSessionDraft';
import type { VoiceDraft } from '../state/VoiceInputController';
import type { ThemePalette } from '../theme/Palette';
import { sessionStrings } from '../theme/SessionStrings';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';

// A fresh identity for each send, even when retrying with the same upload queue.
export interface SubSessionSubmission {
  draft: AttachmentDraft;
}

// A route can outlive several ArkUI components. Keep the actual upload queue with it
// so a file that finishes while covered is attached to the returning composer.
export class SubSessionForm {
  draft?: AttachmentDraft;
  visit?: number;
  submission?: SubSessionSubmission;
  starting: boolean = false;
  failure: string = '';
  discarded: boolean = false;
  changed?: () => void;

  discard(): void {
    this.discarded = true;
    this.changed = undefined;
  }
}

@Component
export struct NewSubSessionPage {
  @ObjectLink store: AppStore;
  @Prop parentId: string;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  onBack: () => void = () => {};
  onVisit?: () => number;
  formForRoute?: (initial: SubSessionForm) => SubSessionForm;
  private form: SubSessionForm = new SubSessionForm();
  onCreated: (id: string, visit?: number, submission?: SubSessionSubmission) => void = () => {};
  private visit?: number;
  @State private prompt: string = '';
  @State private selectedAgent: string = '';
  @State private picks: Map<string, string | boolean> = new Map();
  @State private draftProviderSet: boolean = false;
  @State private draftProvider: SessionProviderView | null = null;
  @State private items: DraftTile[] = [];
  @State private starting: boolean = false;
  @State private failure: string = '';
  @State private card: ComposerCardKind = 'none';
  @State private geometry: ComposerGeometry = { controlsY: 0, trayItemY: 0, composerY: 0 };
  @State private optionsLoading: boolean = false;
  @State private optionsFailed: boolean = false;
  private optionsLoadSeq: number = 0;
  private draftId: string = '';
  private draft?: AttachmentDraft;
  private visible: boolean = false;
  private readonly tilesChanged: (recoveredText?: string) => void = (recoveredText?: string): void => {
    if (!this.visible || this.draft === undefined) return;
    if (recoveredText !== undefined) this.prompt = recoveredText;
    this.items = this.draft.items.slice();
  };

  private parent(): SessionSummary | undefined { return this.store.findSession(this.parentId); }
  private hostId(): string { return this.parentId.split('/')[0]; }
  private host(): HostSummary | undefined { return this.store.hostById(this.hostId()); }
  private agents(): LiveAgent[] { return this.store.hostAgentsByHost[this.hostId()] ?? []; }

  private agentId(): string {
    const agents = this.agents();
    const wanted = this.selectedAgent || this.parent()?.agentId;
    return agents.find((agent: LiveAgent): boolean => agent.id === wanted)?.id ?? agents[0]?.id ?? '';
  }

  private config(): SessionConfig[] {
    const id = this.agentId();
    const options = this.store.agentOptionsByHost[this.hostId()]?.find(option => option.agentId === id);
    return options ? startConfigOptions(options.config, this.picks, options.levels, options.noLevels,
      options.remembered, options.startMode) : [];
  }

  private boundProviders(): BoundModelProvider[] {
    const _rev = this.store.providersRevision;
    void _rev;
    const hId = this.hostId();
    const aId = this.agentId();
    if (hId.length === 0 || aId.length === 0) return [];
    return this.store.boundProviders(hId, aId);
  }

  private isOfficialDisabled(): boolean {
    const _rev = this.store.providersRevision;
    void _rev;
    const hId = this.hostId();
    const aId = this.agentId();
    if (hId.length === 0 || aId.length === 0) return false;
    return this.store.isOfficialDisabled(hId, aId);
  }

  private effectiveProvider(): SessionProviderView | null {
    const _rev = this.store.providersRevision;
    void _rev;
    const hId = this.hostId();
    const aId = this.agentId();
    if (hId.length === 0 || aId.length === 0) return null;
    const officialDisabled = this.store.isOfficialDisabled(hId, aId);
    if (this.draftProviderSet) {
      if (officialDisabled && this.draftProvider === null) {
        return this.store.defaultProviderView(hId, aId);
      }
      return this.draftProvider;
    }
    return this.store.defaultProviderView(hId, aId);
  }

  private providerArgForStart(): SessionProviderView | null | undefined {
    const hId = this.hostId();
    const aId = this.agentId();
    if (hId.length === 0 || aId.length === 0) return undefined;
    const officialDisabled = this.store.isOfficialDisabled(hId, aId);
    if (this.draftProviderSet) {
      if (officialDisabled && this.draftProvider === null) {
        const fb = this.store.defaultProviderView(hId, aId);
        return fb !== null ? fb : undefined;
      }
      return this.draftProvider;
    }
    const def = this.store.defaultProviderView(hId, aId);
    return def !== null ? def : undefined;
  }

  private hasNoModelSources(): boolean {
    return this.isOfficialDisabled() && this.effectiveProvider() === null && this.boundProviders().length === 0;
  }

  private chosenModelWords(): ModelWords | null {
    return this.store.chosenModelWords(this.hostId(), this.agentId(), this.effectiveProvider(), this.config());
  }

  private async pick(key: string, value: string | boolean): Promise<void> {
    const option = this.config().find((item: SessionConfig): boolean => item.id === key);
    const agent = this.agentId();
    if (picksFullAccess(option, value, option?.value, agent)) {
      const parent = this.parentId;
      const picks = this.picks;
      if (!await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.strings.language)) ||
        !this.visible || this.starting || this.parentId !== parent || this.agentId() !== agent || this.picks !== picks) return;
    }
    this.picks = new Map(this.picks).set(key, value);
    this.keepOptions();
  }

  private keepOptions(): void {
    if (this.draftId.length === 0) return;
    this.store.setDraftOptions(this.draftId, subSessionToDraftOptions(this.hostId(), {
      agentId: this.selectedAgent,
      picks: this.picks,
      providerSet: this.draftProviderSet,
      provider: this.draftProvider,
    }));
  }

  private editPrompt(text: string): void {
    this.prompt = text;
    if (this.draftId.length === 0) return;
    this.store.setDraft(this.draftId, text);
    this.keepOptions();
  }

  private chooseAgent(id: string): void {
    this.selectedAgent = id;
    this.picks = new Map();
    this.draftProviderSet = false;
    this.draftProvider = null;
    this.card = 'none';
    this.keepOptions();
  }

  private keepInterruptedVoice(original: VoiceDraft, text: string): void {
    this.store.keepVoice(original, text);
  }

  private handlePickProvider(provider: SessionProviderView | null, officialModelId?: string): void {
    if (provider === null) {
      if (this.isOfficialDisabled()) return;
      this.draftProviderSet = true;
      this.draftProvider = null;
      if (officialModelId !== undefined && officialModelId.length > 0) {
        const modelOpt = this.config().find((item: SessionConfig): boolean => item.category === 'model' && !isBooleanOption(item));
        if (modelOpt !== undefined) {
          this.picks = new Map(this.picks).set(modelOpt.id, officialModelId);
        }
      }
      this.keepOptions();
      return;
    }
    this.draftProviderSet = true;
    this.draftProvider = provider;
    this.keepOptions();
  }

  private async loadAgentOptions(hostId: string): Promise<void> {
    const seq = ++this.optionsLoadSeq;
    this.optionsFailed = false;
    if (this.store.agentOptionsByHost[hostId] === undefined && this.store.hostOnline(hostId)) {
      this.optionsLoading = true;
    }
    let ok = false;
    try {
      ok = await this.store.refreshAgentOptions(hostId);
    } finally {
      if (this.optionsLoadSeq === seq) {
        this.optionsLoading = false;
        this.optionsFailed = !ok &&
          this.store.agentOptionsByHost[hostId] === undefined &&
          this.store.hostOnline(hostId);
      }
    }
  }

  private subSessionModelOnline(): boolean {
    return this.store.hostOnline(this.hostId());
  }

  private subSessionModelLoading(): boolean {
    return this.optionsLoading && this.store.agentOptionsByHost[this.hostId()] === undefined;
  }

  private subSessionModelRefreshFailed(): boolean {
    return this.optionsFailed &&
      this.store.agentOptionsByHost[this.hostId()] === undefined &&
      this.subSessionModelOnline();
  }

  aboutToAppear(): void {
    this.visit = this.onVisit?.();
    this.visible = true;
    const hostId = this.hostId();
    const draftId = subSessionDraftId(hostId, rawSessionIdOf(this.parentId), this.store.workflowOwner());
    this.draftId = draftId;
    const form = this.formForRoute?.(this.form) ?? this.form;
    this.form = form;
    form.visit = this.visit;
    const box = this.store.openDraftBox(draftId, hostId, this.tilesChanged);
    this.draft = box;
    form.draft = box;
    this.prompt = this.store.draftText(draftId);
    const restored = subSessionFromDraftOptions(hostId, this.store.draftOptions(draftId));
    this.selectedAgent = restored.agentId;
    this.picks = restored.picks;
    this.draftProviderSet = restored.providerSet;
    this.draftProvider = restored.provider;
    this.failure = form.failure;
    this.starting = form.starting;
    this.items = box.items.slice();
    form.changed = (): void => {
      if (!this.visible) return;
      this.items = this.draft?.items.slice() ?? [];
      if (this.starting && !form.starting) {
        this.starting = false;
        this.failure = form.failure;
        this.prompt = this.store.draftText(this.draftId);
        const next = subSessionFromDraftOptions(hostId, this.store.draftOptions(this.draftId));
        this.selectedAgent = next.agentId;
        this.picks = next.picks;
        this.draftProviderSet = next.providerSet;
        this.draftProvider = next.provider;
      }
    };
    void this.store.refreshHostAgents(hostId);
    void this.loadAgentOptions(hostId);
    void this.store.refreshHostModelProviders(hostId);
  }

  aboutToDisappear(): void {
    this.visible = false;
    if (this.draftId.length > 0) this.store.closeDraftBox(this.draftId, this.tilesChanged);
    const form = this.form;
    if (form.discarded || this.visit !== form.visit) return;
    form.changed = undefined;
    form.failure = this.failure;
    if (!this.formForRoute) form.discard();
  }

  private subSessionStartAsked(agent: string, attachments: AttachmentRecord[]): string[] {
    const attachmentIds: string[] = [];
    for (let i = 0; i < attachments.length; i++) {
      attachmentIds.push(attachments[i].id);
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
    return [
      this.parentId,
      agent,
      this.prompt.trim(),
      JSON.stringify(attachmentIds),
      JSON.stringify(pickEntries),
      providerKey,
    ];
  }

  private canStart(): boolean {
    return !this.starting && this.parent() !== undefined && this.store.hostSignal(this.host()) === 'connected' &&
      this.agentId().length > 0 && !this.hasNoModelSources() && attachmentsReady(this.items) &&
      (this.prompt.trim().length > 0 || this.items.length > 0);
  }

  private canAttach(): boolean {
    return !this.starting && this.items.length < ATTACHMENT_COUNT && this.store.canUpload(this.hostId());
  }

  private async pickFiles(source: AttachmentSource): Promise<void> {
    if (!this.draft || !this.canAttach()) return;
    this.card = 'none';
    try {
      await this.store.pickDraftFiles(this.draft, source, this.getUIContext().getHostContext() as common.UIAbilityContext,
        this.strings.language, (): boolean => this.visible && !this.starting);
    } catch (error) {
      this.failure = (error as Error).message;
    }
  }

  private async send(): Promise<void> {
    const draft = this.draft;
    const draftId = this.draftId;
    if (!this.canStart() || !draft || draftId.length === 0) return;
    const form = this.form;
    if (form.discarded || form.starting || (this.onVisit && this.visit !== form.visit)) return;
    if (!this.store.prepareDraftSend(draftId)) return;
    if (this.store.draftText(draftId) !== this.prompt) {
      this.store.setDraft(draftId, this.prompt);
      this.keepOptions();
    }
    const unchanged = this.store.draftGuard(draftId);
    const submission: SubSessionSubmission = { draft };
    form.submission = submission;
    form.draft = draft;
    form.starting = true;
    form.failure = '';
    this.starting = true;
    this.failure = '';
    this.card = 'none';
    const hostId = this.hostId();
    const agent = this.agentId();
    const options = startValues(this.config(), this.picks);
    const attachments = draft.records();
    const sentIds = new Set<string>(attachments.map((record: AttachmentRecord): string => record.id));
    const provider = this.providerArgForStart();
    const prompt = this.prompt;
    const created = this.onCreated;
    const visit = this.visit;
    try {
      const id = await this.store.sendOnce(
        hostId,
        'new-sub-session',
        'sessions.create',
        this.subSessionStartAsked(agent, attachments),
        (requestId: string): Promise<string> => this.store.createSubSession(
          this.parentId,
          agent,
          options,
          prompt,
          attachments,
          provider,
          requestId,
        ),
      );
      // Check unchanged() before touching the attachment box because take() mutates the draft.
      const keepEdits = !unchanged();
      const taken = draft.take();
      if (!keepEdits) {
        draft.releaseTiles(taken);
        this.store.setDraft(draftId, '');
        this.store.setDraftOptions(draftId, undefined);
      } else {
        const sentTiles: DraftTile[] = [];
        const unsentTiles: DraftTile[] = [];
        for (let i = 0; i < taken.length; i++) {
          const tile = taken[i];
          const recId = tile.record?.id;
          if (recId !== undefined && sentIds.has(recId)) sentTiles.push(tile);
          else unsentTiles.push(tile);
        }
        draft.releaseTiles(sentTiles);
        if (unsentTiles.length > 0) draft.putBack(unsentTiles);
      }
      if (form.discarded || form.submission !== submission || form.draft !== draft) return;
      // The original route can still be underneath another page.
      created(id, visit, submission);
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Host request failed');
      form.failure = this.store.sendFailureWords(hostId, err, this.strings.language) || this.strings.nsStartFailed;
    } finally {
      form.starting = false;
      if (form.discarded) form.discard();
      else form.changed?.();
      if (this.visible) {
        this.starting = false;
        this.failure = form.failure;
        this.items = this.draft?.items.slice() ?? [];
      }
    }
  }

  private children(): SessionSummary[] {
    return this.store.subSessionsOf(this.parentId).filter((s: SessionSummary): boolean => s.origin !== 'subagent');
  }

  @Builder
  private SessionRow(summary: SessionSummary) {
    Row({ space: 12 }) {
      AgentBubble({ agentId: summary.agentId, agentName: summary.agentName, isDark: this.isDark,
        ink: this.palette.ink, bubbleColor: this.palette.subtle, bubbleSize: 30 });
      Column({ space: 4 }) {
        Row({ space: 8 }) {
          Text(summary.title || sessionStrings(this.strings.language).newSessionFallback)
            .fontSize(scaledFont(16, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          Text(formatClockTime(summary.updatedAt, this.strings))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink3);
        }
        Row({ space: 4 }) {
          YuyuIcon({ icon: 'folder', iconSize: 13, tint: this.palette.ink3 });
          Text(summary.scratch ? this.strings.nsNoProject : summary.projectName)
            .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '65%' });
          if (summary.branch) {
            YuyuIcon({ icon: 'branch', iconSize: 13, tint: this.palette.ink3 });
            Text(summary.branch).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3)
              .maxLines(1).wordBreak(WordBreak.BREAK_ALL).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          }
        }.width('100%');
      }.layoutWeight(1).alignItems(HorizontalAlign.Start);
    }.width('100%').alignItems(VerticalAlign.Top);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        PageTitleBar({
          title: sessionStrings(this.strings.language).newSubSession,
          subtitle: this.parent() ? (this.strings.language === 'zh-CN' ? '属于 ' : 'of ') + this.parent()!.title : '',
          backLabel: this.strings.back, palette: this.palette, isDark: this.isDark,
          textStep: this.store.textSizeIndex, onBack: this.onBack,
        });
        Scroll() {
          Column({ space: 12 }) {
            if (this.parent()) {
              Text(this.strings.language === 'zh-CN' ? '父会话' : 'Sub-session of')
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              this.SessionRow(this.parent()!);
              Text(this.strings.language === 'zh-CN'
                ? '和父会话用同一台电脑、同一个项目和分支，可以用 ' + this.parent()!.hostName + ' 上的任一智能体。发出第一条消息时才会创建。'
                : 'Same computer, project and branch as its parent, with any agent on ' + this.parent()!.hostName +
                  '. It is created when you send the first message.')
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3)
                .padding({ left: 42 });
            }
            if (this.children().length > 0) {
              Text((this.strings.language === 'zh-CN' ? '已有子会话' : 'Already under it') + '  ' + this.children().length)
                .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink3).margin({ top: 12 });
              ForEach(this.children(), (child: SessionSummary) => { this.SessionRow(child); },
                (child: SessionSummary): string => child.id + ':' + child.updatedAt);
            }
            if (this.failure) {
              Text(this.failure).fontSize(14).fontColor(this.palette.danger);
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 20, right: 20, top: 14, bottom: 24 });
        }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off);
        NewSessionComposer({
          currentHost: (): string => this.hostId(),
          currentPrompt: (): string => this.prompt,
          keepAccountVoice: this.store.keepAccountVoice, voiceRevision: this.store.voiceRevision,
          keepVoice: (original: VoiceDraft, text: string): void => this.keepInterruptedVoice(original, text),
          parent: this.parent(), text: this.prompt, items: this.items, canAttach: this.canAttach(),
          draftHost: this.hostId(), draftOwner: this.draftId,
          readUnsupported: this.store.draftImageUnsupported[this.hostId()] === true,
          readDraftImage: (host: string, id: string, open: () => boolean): Promise<string | undefined> =>
            this.store.readDraftImage(this.draftId, host, id, (): boolean => this.visible && open()),
          returnToSend: this.store.returnToSend,
          enabledState: this.canStart(), starting: this.starting, host: this.host(),
          project: this.store.projectFor(this.hostId(), this.parent()?.projectPath ?? ''),
          agents: this.agents(), agentId: this.agentId(), config: this.config(),
          activeProvider: this.effectiveProvider(),
          modelWords: this.chosenModelWords(),
          officialDisabled: this.isOfficialDisabled(),
          hasUsableProvider: this.boundProviders().length > 0,
          openCard: this.card,
          palette: this.palette, strings: this.strings, textSizeIndex: this.store.textSizeIndex, isDark: this.isDark,
          onText: (s: string): void => { this.editPrompt(s); },
          onRemoveAttachment: (key: string): void => { this.draft?.remove(key); },
          onCardToggle: (kind: ComposerCardKind): void => {
            if (kind === 'model') {
              this.getUIContext().getFocusController().clearFocus();
              if (this.card !== 'model' && this.store.agentOptionsByHost[this.hostId()] === undefined &&
                !this.optionsLoading && this.store.hostOnline(this.hostId())) {
                void this.loadAgentOptions(this.hostId());
              }
            }
            this.card = this.card === kind ? 'none' : kind;
          },
          onGeometry: (g: ComposerGeometry): void => { this.geometry = g; },
          onSend: (): void => { void this.send(); },
        }).padding({ left: 8, right: 8 }).enabled(!this.starting);
      }.width('100%').height('100%').backgroundColor(this.palette.app);
      ComposerMenuLayer({
        card: this.card, geometry: this.geometry, topBarHeight: this.topInset + 56, host: this.host(),
        agents: this.agents(), agentId: this.agentId(), config: this.config(),
        boundProviders: this.boundProviders(),
        hostProviders: this.store.providersForHost(this.hostId()),
        activeProvider: this.effectiveProvider(),
        baseProvider: this.effectiveProvider(),
        officialDisabled: this.isOfficialDisabled(),
        hasTurns: false,
        modelRefreshFailed: this.subSessionModelRefreshFailed(),
        modelOnline: this.subSessionModelOnline(),
        modelLoading: this.subSessionModelLoading(),
        modelSignedOut: !this.isOfficialDisabled() && this.boundProviders().length === 0 &&
          (this.store.allAgentsByHost[this.hostId()] ?? [])
            .find((a: LiveAgentStatus): boolean => a.id === this.agentId())?.signIn === 'required',
        canAttach: this.canAttach(),
        palette: this.palette, strings: this.strings, textSizeIndex: this.store.textSizeIndex, isDark: this.isDark,
        onPickAttachment: (source: AttachmentSource): void => { void this.pickFiles(source); },
        onPick: (key: string, value: string | boolean): void => { void this.pick(key, value); },
        onPickProvider: (provider: SessionProviderView | null, officialModelId?: string): void => {
          this.handlePickProvider(provider, officialModelId);
        },
        onChooseAgent: (id: string): void => { this.chooseAgent(id); },
        onClose: (): void => { this.card = 'none'; },
      });
    }.width('100%').height('100%');
  }
}
