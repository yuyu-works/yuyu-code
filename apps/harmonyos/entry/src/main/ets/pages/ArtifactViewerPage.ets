// Full-screen Artifact Viewer matching Kettu for iOS ArtifactViewer.swift:
// - Unified viewer for Page (ArkWeb + page-runtime.js bridge via WebMessagePort),
//   Document (ArtifactDocumentViewer), Slides (ArtifactSlidesViewer), and Canvas (ArtifactCanvasViewer)
// - Live artifacts.watch / artifacts.unwatch + artifacts.version / activity / comments / runtime / consent events
// - Comments & Replies sheet, Version History & Restore sheet, Export (DOCX/MD/PPTX/PDF), Share sheet
// - Consent alert dialog for `files` / `sample` capabilities + `readBeyond` CDN lockdown
// - Recently Deleted restore banner & Desktop view toggle.

import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { util } from '@kit.ArkTS';
import {
  ARTIFACT_TITLE_MAX_CHARS,
  artifactDaysLeftInTrash,
  buildArtifactCsp,
  buildArtifactFrameUrl,
  isCanvasArtifactContent,
  isHostOfflineErrorCode,
  isSheetArtifactContent,
  isTextArtifactMime,
  normalizeArtifactMimeType,
  parseArtifactPlace,
  prepareArtifactHtml,
  resolveArtifactServedPath,
  resolvePageInitialFile,
  toExactArrayBuffer,
  utf8Decode,
} from '@yuyu/kit';
import type {
  ArtifactCommentThreadFull,
  ArtifactConsentAsk,
  ArtifactExportFormat,
  ArtifactSummary,
  BotDeliverableArtifact,
  PublishedArtifact,
} from '@yuyu/kit';
import { resolveRevisionTarget, RevisionTarget } from '../state/ArtifactRevision';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { friendlyErrorWords } from '../state/ErrorWords';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { sessionStrings } from '../theme/SessionStrings';
import { ToastOverlay } from '../components/ToastOverlay';
import {
  parseArtifactConsentAsk,
  parseArtifactConsentSettledEvent,
  parseArtifactRuntimeEvent,
  parseArtifactVersionEvent,
} from '../state/ArtifactsProtocol';
import type { ArtifactContent, ArtifactFile, HostWireEvent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  artifactCopy,
  artifactMovedToTrashMessage,
} from '../theme/ArtifactStrings';
import { scaledFont } from '../theme/Typography';
import {
  cachedPublishedArtifact,
  copyPublishedArtifactLink,
  exportArtifactToDevice,
  openPublishedArtifactInBrowser,
  resolvePublishedArtifact,
} from '../components/ArtifactExportHelper';
import {
  ArtifactCanvasViewer,
  ArtifactDocumentViewer,
  ArtifactSheetViewer,
  ArtifactSlidesViewer,
} from '../components/ArtifactNativeViewers';
import {
  ArtifactCommentsSheet,
  ArtifactVersionsSheet,
} from '../components/ArtifactSheets';
import { ChoiceMenu } from '../components/ChoiceMenu';
import type { ChoiceMenuItem } from '../components/ChoiceMenu';
import { ShareSheetHost } from '../yuyu/share/ShareSheet';
import { YuyuIcon } from '../components/YuyuIcon';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import { BotJobSheet } from '../components/PersonalAgentSheets';
import type { SendBackContent } from '../components/PersonalAgentSheets';
import { TurnDots } from '../components/TurnDots';
import { botActionErrorWords } from '../yuyu/YuyuBotRefusalText';
import { personalAgentCopy, revisionPrompt, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { minTouchRegion } from '../theme/TouchRegion';

const NO_PEERS_SCRIPT: string =
  "for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceCandidate'," +
  "'RTCSessionDescription','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver'])" +
  "{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false});}" +
  "window.addEventListener('message',function(e){if(e.data==='__kettu_port__'&&e.ports&&e.ports[0]){" +
  "window.postMessage({v:1,kind:'transport'},'*',[e.ports[0]]);}});";

interface RuntimeMessageHeader {
  v?: number;
  id?: string;
  kind?: string;
  cap?: string;
}

interface RuntimeErrorDetail {
  code: string;
  message: string;
}

interface RuntimeErrorPayload {
  v: number;
  id: string;
  ok: boolean;
  error: RuntimeErrorDetail;
}

@Component
export struct ArtifactViewerPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onArtifactTargetChanged') art: ArtifactSummary;
  @Prop inTrash: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop ownToasts: boolean = true;
  @Prop initialSheet: string = '';
  @Prop associatedBotId: string = '';
  @Prop resultSessionId: string = '';
  @Prop @Watch('onArtifactTargetChanged') initialPlace: string = '';
  @Prop openLatest: boolean = false;
  @State private loading: boolean = true;
  @State private errorText: string = '';
  @State private sourceOffline: boolean = false;
  @State private headVersion: number = 1;
  @State private shownVersion: number = 1;
  @State private content: ArtifactContent | null = null;
  @State private pagePath: string = 'index.html';
  @State private preparedHtml: string = '';
  @State private desktopView: boolean = false;
  @State private showDocumentSource: boolean = false;
  @State private localTitle: string = '';
  @State private publishedEntry: PublishedArtifact | undefined = undefined;
  @State private renaming: boolean = false;
  @State private renameInput: string = '';
  @State private allowCdns: boolean = true;
  @State private blockedUrl: string = '';
  @State private openCommentsCount: number = 0;
  @State private commentsOpen: boolean = false;
  @State private versionsOpen: boolean = false;
  @State private shareOpen: boolean = false;
  @State private sendBackOpen: boolean = false;
  @State private consentQueue: ArtifactConsentAsk[] = [];
  @State private consentBusy: boolean = false;
  @State private exporting: boolean = false;
  @State private reloadTick: number = 0;
  private controller: webview.WebviewController = new webview.WebviewController();
  private originPrefix: string = util.generateRandomUUID().replace(/-/g, '').slice(0, 8);
  private rootUrl: string = 'https://' + util.generateRandomUUID() + '.artifact.invalid/';
  private homeUrl: string = '';
  private framePath: string = '';
  private hostPort: webview.WebMessagePort | null = null;
  private unsubEvents: HostEventUnsubscribe | null = null;
  private runtimeSource: string = '';
  private loadGen: number = 0;
  private initialLoadDone: boolean = false;
  private watchedHostId: string = '';
  private watchedArtifactId: string = '';
  private watchedPlace: string = '';
  private watchingArtifact: boolean = false;
  onClose: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onRevise?: (target: RevisionTarget, prompt: string) => void;
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToAppear(): void {
    this.watchedHostId = this.art.hostId;
    this.watchedArtifactId = this.art.id;
    this.watchedPlace = this.initialPlace;
    this.headVersion = this.art.version;
    this.shownVersion = this.art.version;
    this.localTitle = this.art.title;
    this.publishedEntry = cachedPublishedArtifact(this.store, this.art.hostId, this.art.id);
    this.homeUrl = `${this.rootUrl}_kettu/v/${this.shownVersion}/index.html`;
    this.loadRuntimeSource();
    if (!this.inTrash) {
      if (this.initialSheet === 'share') this.shareOpen = true;
      else if (this.initialSheet === 'versions') this.versionsOpen = true;
      else if (this.initialSheet === 'comments') this.commentsOpen = true;
    }
    if (!this.isRemoteProxiedDeliverable()) {
      this.watchingArtifact = true;
      void this.store.watchArtifact(this.art.hostId, this.art.id);
    }
    this.unsubEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.art.hostId) return;
      this.handleHostEvent(ev);
    });
    void this.loadContent();
    if (!this.isRemoteProxiedDeliverable()) {
      void this.refreshCommentCount();
      void this.refreshPublished();
    }
  }

  onArtifactTargetChanged(): void {
    if (this.art.hostId === this.watchedHostId &&
      this.art.id === this.watchedArtifactId &&
      this.initialPlace === this.watchedPlace) {
      return;
    }
    const prevHostId = this.watchedHostId;
    const prevArtId = this.watchedArtifactId;
    const switchedArtifact = prevHostId !== this.art.hostId || prevArtId !== this.art.id;
    if (switchedArtifact && prevHostId.length > 0 && prevArtId.length > 0) {
      if (this.watchingArtifact) {
        this.watchingArtifact = false;
        void this.store.unwatchArtifact(prevHostId, prevArtId);
      }
      if (this.framePath.length > 0) {
        const oldFrame = this.framePath;
        this.framePath = '';
        void this.store.closeArtifactFrame(prevHostId, oldFrame);
      }
    }
    this.watchedHostId = this.art.hostId;
    this.watchedArtifactId = this.art.id;
    this.watchedPlace = this.initialPlace;
    this.headVersion = this.art.version;
    this.shownVersion = this.art.version;
    this.localTitle = this.art.title;
    this.content = null;
    this.pagePath = 'index.html';
    this.preparedHtml = '';
    this.initialLoadDone = false;
    this.publishedEntry = cachedPublishedArtifact(this.store, this.art.hostId, this.art.id);
    this.openCommentsCount = 0;
    this.consentQueue = [];
    if (switchedArtifact && !this.isRemoteProxiedDeliverable()) {
      this.watchingArtifact = true;
      void this.store.watchArtifact(this.art.hostId, this.art.id);
    }
    void this.loadContent();
    if (!this.isRemoteProxiedDeliverable()) {
      void this.refreshCommentCount();
      void this.refreshPublished();
    }
  }

  aboutToDisappear(): void {
    this.loadGen++;
    if (this.unsubEvents !== null) {
      this.unsubEvents();
      this.unsubEvents = null;
    }
    const unwatchHost = this.watchedHostId.length > 0 ? this.watchedHostId : this.art.hostId;
    const unwatchId = this.watchedArtifactId.length > 0 ? this.watchedArtifactId : this.art.id;
    if (this.watchingArtifact) {
      this.watchingArtifact = false;
      void this.store.unwatchArtifact(unwatchHost, unwatchId);
    }
    if (this.framePath.length > 0) {
      const p = this.framePath;
      this.framePath = '';
      void this.store.closeArtifactFrame(unwatchHost, p);
    }
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private paCopy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.language);
  }

  private revisionTarget(): RevisionTarget | undefined {
    if (!this.onRevise || !this.showPersonalAgentActionBar() ||
      this.art.deletedAt !== undefined || this.shownVersion <= 0) return undefined;
    const art = this.art;
    const host = art.deliverableSourceHostId ?? art.hostId;
    if (!this.store.isHostConnected(art.hostId) ||
      this.store.deletedArtifacts.some(a => a.hostId === host && a.id === art.id)) return undefined;
    if (this.resultSessionId) {
      if (!art.deliverableSessionId || this.resultSessionId !== art.hostId + '/' + art.deliverableSessionId) {
        return undefined;
      }
      return resolveRevisionTarget(this.store, art.hostId, art.deliverableSessionId, true);
    }
    // A proxied deliverable's parent is for access to the file, not proof of authorship.
    const live = this.store.artifacts.find(a => a.hostId === host && a.id === art.id);
    const proxy = art.deliverableSourceHostId !== undefined || art.deliverableSessionId !== undefined;
    if (live?.deletedAt !== undefined || (!proxy && art.sessionId && live && live.sessionId !== art.sessionId)) {
      return undefined;
    }
    return resolveRevisionTarget(this.store, host, live?.sessionId ?? (proxy ? '' : art.sessionId));
  }

  private revise(): void {
    const target = this.revisionTarget();
    if (target && this.onRevise) this.onRevise(target, revisionPrompt(this.displayTitle(), this.language));
  }

  private forwardBotId(): string {
    if (this.associatedBotId.length > 0 &&
      this.store.botById(this.art.hostId, this.associatedBotId) !== undefined) {
      return this.associatedBotId;
    }
    const personalId = this.store.personalBotIdForHost(this.art.hostId);
    if (personalId !== null && this.store.botById(this.art.hostId, personalId) !== undefined) {
      return personalId;
    }
    return '';
  }

  private isRemoteProxiedDeliverable(): boolean {
    return this.art.deliverableSourceHostId !== undefined &&
      this.art.deliverableSourceHostId !== null &&
      this.art.deliverableSourceHostId.length > 0 &&
      this.art.deliverableSourceHostId !== this.art.hostId;
  }

  private sourceHostLabel(): string {
    // The Bot's own computer stands between when it is the one that is away.
    const source = this.isRemoteProxiedDeliverable() && this.store.isHostConnected(this.art.hostId)
      ? this.art.deliverableSourceHostId! : this.art.hostId;
    return this.store.hostById(source)?.name ?? this.art.hostName;
  }

  private knownArtifactKindLabel(): string {
    const c = this.paCopy();
    if (this.art.kind === 'sheet') return c.resultFileKindSheet;
    if (this.art.kind === 'document') return c.resultFileKindDoc;
    if (this.art.kind === 'slides') return c.resultFileKindSlides;
    if (this.art.kind === 'canvas') return c.resultFileKindCanvas;
    return c.resultFileKindPage;
  }

  private showPersonalAgentActionBar(): boolean {
    return !this.loading &&
      !this.sourceOffline &&
      this.errorText.length === 0 &&
      !this.inTrash &&
      this.store.hostSupportsPersonalAgent(this.art.hostId);
  }

  private showSharePill(): boolean {
    return !this.loading && this.errorText.length === 0 && !this.inTrash &&
      this.store.isHostCloudEnabled(this.art.hostId) &&
      (this.resolvedKind() === 'page' || this.resolvedKind() === 'document');
  }

  /** What the floating buttons take at the bottom, with the gap over them. A document leaves its own. */
  private floatingRoom(): number {
    if (this.showPersonalAgentActionBar()) return 66;
    return this.showSharePill() ? 62 : 0;
  }

  private sendBackContent(): SendBackContent {
    const shown: BotDeliverableArtifact = {
      kind: 'artifact',
      artifactId: this.art.id,
      version: this.shownVersion,
      title: this.displayTitle(),
      artifactType: this.resolvedKind(),
      hostId: this.art.deliverableSourceHostId ?? null,
      projectPath: this.art.project,
    };
    return {
      hostId: this.art.hostId,
      botId: this.forwardBotId(),
      title: '',
      summary: '',
      deliverables: [shown],
      parentSessionId: this.art.deliverableSessionId ?? '',
    };
  }

  @Builder
  private SendBackSheetBuilder() {
    BotJobSheet({
      store: this.store,
      request: { kind: 'send_back', content: this.sendBackContent() },
      palette: this.palette,
      lang: this.language,
      isDark: this.isDark,
      onClose: (): void => { this.sendBackOpen = false; },
    });
  }

  private loadRuntimeSource(): void {
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (ctx !== undefined) {
        const bytes = ctx.resourceManager.getRawFileContentSync('page-runtime.js');
        this.runtimeSource = utf8Decode(bytes);
      }
    } catch {
      this.runtimeSource = '';
    }
  }

  private handleHostEvent(ev: HostWireEvent): void {
    if (ev.type === 'artifacts.version') {
      const v = parseArtifactVersionEvent(ev.raw);
      if (v !== null && v.id === this.art.id) {
        const wasOnHead = this.shownVersion === this.headVersion;
        if (v.version > this.headVersion) this.headVersion = v.version;
        if (wasOnHead) {
          this.shownVersion = this.headVersion;
          void this.loadContent();
        }
        void this.refreshCommentCount();
      }
    } else if (ev.type === 'artifacts.comments') {
      void this.refreshCommentCount();
    } else if (ev.type === 'artifacts.runtime') {
      const rt = parseArtifactRuntimeEvent(ev.raw);
      if (rt !== null && this.hostPort !== null && rt.stream.startsWith(this.originPrefix + ':')) {
        try { this.hostPort.postMessageEvent(JSON.stringify(rt.answer)); } catch { /* ignore */ }
      }
    } else if (ev.type === 'artifacts.consentAsked') {
      const rawObj = ev.raw as Record<string, Object>;
      const ask = parseArtifactConsentAsk(rawObj['ask'] ?? ev.raw);
      if (ask !== null && ask.artifactId === this.art.id &&
        !this.consentQueue.some((c: ArtifactConsentAsk): boolean => c.requestId === ask.requestId)) {
        this.consentQueue = this.consentQueue.concat([ask]);
      }
    } else if (ev.type === 'artifacts.consentSettled') {
      const settled = parseArtifactConsentSettledEvent(ev.raw);
      if (settled !== null) {
        this.consentQueue = this.consentQueue.filter((c: ArtifactConsentAsk): boolean => c.requestId !== settled.requestId);
        if (settled.artifactId === this.art.id && settled.reload) {
          void this.loadContent();
        }
      }
    } else if (ev.type === 'sharing.changed') {
      void this.refreshPublished();
    } else if (ev.type === 'artifacts.changed') {
      void this.refreshTitle();
    }
  }

  /** The event does not say what changed, so the list is read again first. */
  private async refreshTitle(): Promise<void> {
    await this.store.refreshArtifacts(this.art.hostId);
    const updated = this.store.artifacts.find((a: ArtifactSummary): boolean => a.hostId === this.art.hostId && a.id === this.art.id);
    if (updated !== undefined && updated.title.length > 0) {
      this.localTitle = updated.title;
    }
  }

  private async refreshPublished(): Promise<void> {
    if (this.inTrash) return;
    if (!this.store.isHostCloudEnabled(this.art.hostId)) {
      this.publishedEntry = undefined;
      return;
    }
    this.publishedEntry = await resolvePublishedArtifact(this.store, this.art.hostId, this.art.id);
  }

  private displayTitle(): string {
    if (this.localTitle.length > 0) return this.localTitle;
    return this.content?.title ?? this.art.title;
  }

  private accessLabel(access: string): string {
    if (access === 'private') return this.copy().accessPrivate;
    if (access === 'code') return this.copy().accessCode;
    return this.copy().accessPublic;
  }

  private accessIcon(access: string): string {
    if (access === 'private') return 'lock';
    if (access === 'code') return 'key';
    return 'globe';
  }

  private hasOwnerSession(): boolean {
    if (this.art.sessionId.length === 0) return false;
    return this.store.findSession(`${this.art.hostId}/${this.art.sessionId}`) !== undefined;
  }

  private async submitRename(): Promise<void> {
    const trimmed = this.renameInput.trim();
    if (trimmed.length === 0 || trimmed.length > ARTIFACT_TITLE_MAX_CHARS) {
      this.store.showToast(this.copy().titleRangeError);
      return;
    }
    this.renaming = false;
    try {
      await this.store.changeArtifact(this.art, 'rename', trimmed);
      this.localTitle = trimmed;
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : this.copy().couldNotCompleteChange);
    }
  }

  private async refreshCommentCount(): Promise<void> {
    if (this.inTrash) return;
    try {
      const list = await this.store.readArtifactCommentsFull(this.art.hostId, this.art.id);
      this.openCommentsCount = list.filter((t: ArtifactCommentThreadFull): boolean => t.resolvedAt === null).length;
    } catch { /* ignore */ }
  }

  private isCanvasArtifact(): boolean {
    return isCanvasArtifactContent(this.art.kind, this.content?.files ?? []);
  }

  private isSheetArtifact(): boolean {
    return isSheetArtifactContent(this.art.kind, this.content?.files ?? []);
  }

  private resolvedKind(): 'page' | 'document' | 'slides' | 'sheet' | 'canvas' {
    const typeName = this.content?.typeName ?? '';
    if (typeName === 'document' || this.art.kind === 'document') return 'document';
    if (typeName === 'slides' || this.art.kind === 'slides') return 'slides';
    if (typeName === 'sheet' || this.isSheetArtifact()) return 'sheet';
    if (this.isCanvasArtifact()) return 'canvas';
    const files = this.content?.files ?? [];
    for (let i = 0; i < files.length; i++) {
      if (files[i].path === 'document.md') return 'document';
      if (files[i].path === 'slides.json') return 'slides';
    }
    return 'page';
  }

  private async loadContent(): Promise<void> {
    const gen = ++this.loadGen;
    this.loading = true;
    this.errorText = '';
    this.sourceOffline = false;
    try {
      const requestVersion = (!this.initialLoadDone && (this.openLatest || this.shownVersion <= 0))
        ? 0
        : this.shownVersion;
      const targetArt: ArtifactSummary = {
        id: this.art.id,
        title: this.art.title,
        hostId: this.art.hostId,
        hostName: this.art.hostName,
        kind: this.art.kind,
        version: requestVersion,
        project: this.art.project,
        sessionId: this.art.sessionId,
        writing: this.art.writing,
        updatedAt: this.art.updatedAt,
        deliverableSourceHostId: this.art.deliverableSourceHostId,
        deliverableSessionId: this.art.deliverableSessionId,
      };
      const loaded = await this.store.readArtifact(targetArt);
      if (gen !== this.loadGen) return;
      this.initialLoadDone = true;
      this.content = loaded;
      if (loaded.title !== undefined && loaded.title.length > 0) {
        this.localTitle = loaded.title;
      }
      if (loaded.version !== undefined && loaded.version >= 1) {
        if (requestVersion === 0) {
          this.shownVersion = loaded.version;
        }
        if (loaded.version > this.headVersion) {
          this.headVersion = loaded.version;
        }
      }
      const nextPagePath = resolvePageInitialFile(loaded.files, parseArtifactPlace(this.initialPlace));
      this.pagePath = nextPagePath;
      this.homeUrl = buildArtifactFrameUrl(this.rootUrl, this.shownVersion, this.pagePath);
      if (this.resolvedKind() === 'page') {
        let htmlSource = loaded.html;
        if (this.pagePath !== 'index.html') {
          try {
            const pageArt: ArtifactSummary = {
              id: this.art.id,
              title: this.art.title,
              hostId: this.art.hostId,
              hostName: this.art.hostName,
              kind: this.art.kind,
              version: this.shownVersion,
              project: this.art.project,
              sessionId: this.art.sessionId,
              writing: this.art.writing,
              updatedAt: this.art.updatedAt,
              deliverableSourceHostId: this.art.deliverableSourceHostId,
              deliverableSessionId: this.art.deliverableSessionId,
            };
            const bytes = await this.store.readArtifactFile(pageArt, this.pagePath);
            if (gen !== this.loadGen) return;
            htmlSource = utf8Decode(bytes);
          } catch {
            this.pagePath = 'index.html';
            this.homeUrl = buildArtifactFrameUrl(this.rootUrl, this.shownVersion, 'index.html');
          }
        }
        const mark = util.generateRandomUUID().replace(/-/g, '').slice(0, 8);
        this.preparedHtml = prepareArtifactHtml(
          htmlSource,
          this.runtimeSource,
          this.pagePath,
          mark,
          this.allowCdns,
          this.desktopView,
        );
        this.reloadTick++;
      }
    } catch (err) {
      if (gen === this.loadGen) {
        const handedBack = this.art.deliverableSourceHostId !== undefined;
        if ((err instanceof HostCallError && isHostOfflineErrorCode(err.code)) ||
          (handedBack && !this.store.isHostConnected(this.art.hostId))) {
          this.sourceOffline = true;
          this.errorText = '';
        } else {
          this.sourceOffline = false;
          this.errorText = friendlyErrorWords(err, this.language);
          if (handedBack) {
            this.errorText = botActionErrorWords(
              err instanceof Error ? err : new Error(''), '', this.paCopy().resultFileOpenFailed, this.language,
              this.store.hostById(this.art.hostId)?.name);
          }
        }
      }
    } finally {
      if (gen === this.loadGen) this.loading = false;
    }
  }

  private attachRuntimePort(): void {
    try {
      const ports = this.controller.createWebMessagePorts();
      this.hostPort = ports[0];
      ports[0].onMessageEvent((msg: webview.WebMessage): void => {
        if (typeof msg === 'string') {
          void this.handlePageRuntimeMessage(msg);
        }
      });
      this.controller.postMessage('__kettu_port__', [ports[1]], '*');
    } catch {
      // Non-fatal if ArkWeb message port unavailable.
    }
  }

  private async ensureOpenFrame(): Promise<string> {
    if (this.framePath.length > 0) return this.framePath;
    const opened = await this.store.openArtifactFrame(this.art.hostId, this.art.id);
    if (opened !== null) this.framePath = opened;
    return this.framePath;
  }

  private async handlePageRuntimeMessage(rawJson: string): Promise<void> {
    let header: RuntimeMessageHeader = {};
    let parsedObj: Object | null = null;
    try {
      parsedObj = JSON.parse(rawJson) as Object;
      header = parsedObj as RuntimeMessageHeader;
    } catch {
      return;
    }
    if (parsedObj === null) return;
    const id = header.id ?? '';
    const v = header.v ?? 1;
    // Security downgrade (`readBeyond`): once a page touches `files` or `sample`, strip CDN allowlist.
    if (header.cap === 'files' || header.cap === 'sample') {
      this.allowCdns = false;
    }
    try {
      const path = await this.ensureOpenFrame();
      if (path.length === 0) throw new Error('Frame unavailable');
      const stream = header.kind === 'stream' || header.kind === 'cancel'
        ? `${this.originPrefix}:${id}`
        : undefined;
      const answer = await this.store.callArtifactFrameRuntime(this.art.hostId, path, parsedObj, stream);
      if (this.hostPort !== null && answer !== null) {
        this.hostPort.postMessageEvent(JSON.stringify(answer));
      }
    } catch (err) {
      if (this.hostPort !== null) {
        const msg = err instanceof Error ? err.message : String(err);
        const errPayload: RuntimeErrorPayload = {
          v,
          id,
          ok: false,
          error: { code: 'failed', message: msg },
        };
        this.hostPort.postMessageEvent(JSON.stringify(errPayload));
      }
    }
  }

  private fileForUrl(url: string): ArtifactFile | undefined {
    if (this.content === null) return undefined;
    const rel = resolveArtifactServedPath(url, this.rootUrl, this.shownVersion);
    if (rel === null) return undefined;
    return this.content.files.find((f: ArtifactFile): boolean => f.path === rel);
  }

  private interceptPageRequest(url: string): WebResourceResponse {
    const response = new WebResourceResponse();
    response.setResponseHeader([
      { headerKey: 'Content-Security-Policy', headerValue: buildArtifactCsp(this.allowCdns) },
      { headerKey: 'Referrer-Policy', headerValue: 'no-referrer' },
      { headerKey: 'Cache-Control', headerValue: 'no-store' },
      { headerKey: 'X-Content-Type-Options', headerValue: 'nosniff' },
    ]);
    if (!url.startsWith(this.rootUrl)) {
      response.setResponseCode(this.allowCdns ? 404 : 403);
      response.setReasonMessage(this.allowCdns ? 'Not found' : 'Forbidden');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === `${this.rootUrl}favicon.ico`) {
      response.setResponseCode(204);
      response.setReasonMessage('No Content');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    if (url === this.homeUrl) {
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseMimeType('text/html');
      response.setResponseEncoding('utf-8');
      response.setResponseData(this.preparedHtml);
      return response;
    }
    const file = this.fileForUrl(url);
    if (file === undefined) {
      response.setResponseCode(404);
      response.setReasonMessage('Not found');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
      return response;
    }
    const mime = normalizeArtifactMimeType(file.type, file.path);
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseMimeType(mime);
    if (isTextArtifactMime(mime)) {
      response.setResponseEncoding('utf-8');
    }
    response.setResponseIsReady(false);
    const targetArt: ArtifactSummary = {
      id: this.art.id,
      title: this.art.title,
      hostId: this.art.hostId,
      hostName: this.art.hostName,
      kind: this.art.kind,
      version: this.shownVersion,
      project: this.art.project,
      sessionId: this.art.sessionId,
      writing: this.art.writing,
      updatedAt: this.art.updatedAt,
      deliverableSourceHostId: this.art.deliverableSourceHostId,
      deliverableSessionId: this.art.deliverableSessionId,
    };
    void this.store.readArtifactFile(targetArt, file.path).then((data: Uint8Array): void => {
      response.setResponseData(toExactArrayBuffer(data));
    }).catch((): void => {
      response.setResponseCode(404);
      response.setReasonMessage('Unavailable');
      response.setResponseMimeType('text/plain');
      response.setResponseEncoding('utf-8');
      response.setResponseData('');
    }).finally((): void => response.setResponseIsReady(true));
    return response;
  }

  private async handleExport(format: ArtifactExportFormat | 'pdf'): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      const targetArt: ArtifactSummary = {
        id: this.art.id,
        title: this.displayTitle(),
        hostId: this.art.hostId,
        hostName: this.art.hostName,
        kind: this.art.kind,
        version: this.shownVersion,
        project: this.art.project,
        sessionId: this.art.sessionId,
        writing: this.art.writing,
        updatedAt: this.art.updatedAt,
        deliverableSourceHostId: this.art.deliverableSourceHostId,
        deliverableSessionId: this.art.deliverableSessionId,
      };
      await exportArtifactToDevice(this.store, ctx, targetArt, this.shownVersion, format, this.language);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : this.copy().exportFailed);
    } finally {
      this.exporting = false;
    }
  }

  private async answerConsent(ask: ArtifactConsentAsk, allow: boolean): Promise<void> {
    if (this.consentBusy) return;
    this.consentBusy = true;
    try {
      await this.store.answerArtifactConsent(this.art.hostId, ask.requestId, allow,
        (): boolean => this.consentQueue.some((item: ArtifactConsentAsk): boolean => item.requestId === ask.requestId));
      this.consentQueue = this.consentQueue.filter((c: ArtifactConsentAsk): boolean => c.requestId !== ask.requestId);
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.consentBusy = false;
    }
  }

  private async restoreArtifactFromViewer(): Promise<void> {
    const store = this.store;
    const art = this.art;
    const lang = this.language;
    const copy = this.copy();
    try {
      await store.changeArtifact(art, 'undelete');
      store.showToast(copy.artifactRestored);
      this.onClose();
    } catch (error) {
      store.showToast(
        formatAppActionFailure('artifact_restore', error as BotActionError, lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    }
  }

  private async trashArtifactFromViewer(): Promise<void> {
    const store = this.store;
    const art = this.art;
    const lang = this.language;
    const copy = this.copy();
    const title = this.displayTitle();
    const retryRestore = async (): Promise<void> => {
      try {
        await store.changeArtifact(art, 'undelete');
      } catch (error) {
        store.showToast(
          formatAppActionFailure('artifact_restore', error as BotActionError, lang),
          sessionStrings(lang).retryAction,
          (): void => { void retryRestore(); },
          'alert',
          5,
        );
      }
    };
    try {
      await store.changeArtifact(art, 'delete');
      store.showToast(
        artifactMovedToTrashMessage(title, lang),
        copy.undo,
        (): void => { void retryRestore(); },
      );
      this.onClose();
    } catch (error) {
      store.showToast(
        formatAppActionFailure('artifact_delete', error as BotActionError, lang),
        '',
        undefined,
        'alert',
        4.5,
      );
    }
  }

  private moreMenuItems(): ChoiceMenuItem[] {
    const items: ChoiceMenuItem[] = [];
    const copy = this.copy();
    if (this.inTrash) {
      items.push({
        key: 'restore',
        label: copy.restore,
        action: (): void => { void this.restoreArtifactFromViewer(); },
      });
      return items;
    }
    const kind = this.resolvedKind();
    if (kind === 'page') {
      items.push({
        key: 'desktop-view',
        label: copy.desktopView,
        selected: this.desktopView,
        action: (): void => {
          this.desktopView = !this.desktopView;
          void this.loadContent();
        },
      });
    }
    if (kind === 'document') {
      items.push({
        key: 'show-source',
        label: copy.showSource,
        selected: this.showDocumentSource,
        action: (): void => {
          this.showDocumentSource = !this.showDocumentSource;
        },
      });
    }
    if (this.publishedEntry !== undefined) {
      const pub = this.publishedEntry;
      items.push({
        key: 'open-browser',
        label: copy.openInBrowser,
        action: (): void => { void openPublishedArtifactInBrowser(this.store, this.art, pub); },
      });
      items.push({
        key: 'copy-link',
        label: copy.copyLink,
        action: (): void => { void copyPublishedArtifactLink(this.store, this.art, this.language, pub); },
      });
    }
    const remoteProxy = this.isRemoteProxiedDeliverable();
    const exportsPdf = this.store.hostSupportsPersonalAgent(this.art.hostId);
    if (!remoteProxy && this.store.isHostCloudEnabled(this.art.hostId)) {
      items.push({ key: 'share', label: copy.shareEllipsis, action: (): void => { this.shareOpen = true; } });
    }
    items.push({ key: 'versions', label: copy.versionHistory, action: (): void => { this.versionsOpen = true; } });
    if (kind === 'document') {
      items.push({ key: 'export-docx', label: copy.exportWord, action: (): void => { void this.handleExport('docx'); } });
      items.push({ key: 'export-md', label: copy.exportMarkdown, action: (): void => { void this.handleExport('md'); } });
      if (exportsPdf) items.push({ key: 'export-pdf', label: copy.exportPdf, action: (): void => { void this.handleExport('pdf'); } });
    } else if (kind === 'slides') {
      items.push({ key: 'export-pptx', label: copy.exportPowerPoint, action: (): void => { void this.handleExport('pptx'); } });
      if (exportsPdf) items.push({ key: 'export-pdf', label: copy.exportPdf, action: (): void => { void this.handleExport('pdf'); } });
    } else if (kind === 'sheet') {
      items.push({ key: 'export-xlsx', label: copy.exportExcel, action: (): void => { void this.handleExport('xlsx'); } });
      items.push({ key: 'export-csv', label: copy.exportCsv, action: (): void => { void this.handleExport('csv'); } });
      items.push({ key: 'export-pdf', label: copy.exportPdf, action: (): void => { void this.handleExport('pdf'); } });
    } else if (!remoteProxy) {
      items.push({ key: 'export-pdf', label: copy.exportPdf, action: (): void => { void this.handleExport('pdf'); } });
    }
    if (!remoteProxy) {
      items.push({
        key: 'rename', label: copy.rename,
        action: (): void => {
          this.renameInput = this.displayTitle();
          this.renaming = true;
        },
      });
    }
    if (!remoteProxy && this.hasOwnerSession()) {
      items.push({
        key: 'open-session',
        label: copy.openItsSession,
        action: (): void => {
          const fullSid = `${this.art.hostId}/${this.art.sessionId}`;
          this.onClose();
          this.onOpenSession(fullSid);
        },
      });
    }
    items.push({
      key: 'reload',
      label: copy.reload,
      action: (): void => {
        void this.loadContent();
      },
    });
    if (!remoteProxy) {
      items.push({
        key: 'trash',
        label: copy.moveToTrash,
        action: (): void => { void this.trashArtifactFromViewer(); },
      });
    }
    return items;
  }

  @Builder
  private MoreMenu() {
    ChoiceMenu({ items: this.moreMenuItems(), lang: this.language });
  }

  @Builder
  private CommentsSheetBuilder() {
    ArtifactCommentsSheet({
      store: this.store,
      art: this.art,
      headVersion: this.headVersion,
      currentPath: this.pagePath,
      palette: this.palette,
      language: this.language,
      onClose: (): void => { this.commentsOpen = false; },
      onCommentsUpdated: (count: number): void => { this.openCommentsCount = count; },
    });
  }

  @Builder
  private VersionsSheetBuilder() {
    ArtifactVersionsSheet({
      store: this.store,
      art: this.art,
      shownVersion: this.shownVersion,
      headVersion: this.headVersion,
      inTrash: this.inTrash,
      palette: this.palette,
      language: this.language,
      onSelectVersion: (v: number): void => {
        this.shownVersion = v;
        void this.loadContent();
      },
      onRestored: (nextVer: number): void => {
        this.headVersion = nextVer;
        this.shownVersion = nextVer;
        this.versionsOpen = false;
        void this.loadContent();
      },
      onClose: (): void => { this.versionsOpen = false; },
    });
  }

  @Builder
  private RenameModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.renaming = false; } });

      Column({ space: 14 }) {
        Text(this.copy().renameArtifact)
          .fontSize(16.5).fontWeight(600).fontColor(this.palette.ink);
        TextInput({ text: this.renameInput, placeholder: this.copy().renamePlaceholder })
          .fontSize(15).fontColor(this.palette.ink).placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle).borderRadius(10)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .onChange((val: string): void => { this.renameInput = val; });
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(this.copy().cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 44 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(44)).layoutWeight(1).borderRadius(10).backgroundColor(this.palette.subtle)
          .onClick((): void => { this.renaming = false; });

          Button({ type: ButtonType.Normal }) {
            Text(this.copy().save).fontSize(14).fontWeight(600).fontColor(this.renameInput.trim().length > 0 ? this.palette.onFill : '#FFFFFF');
          }
          .constraintSize({ minHeight: 44 }).padding({ top: 8, bottom: 8 }).responseRegion(minTouchRegion(44)).layoutWeight(1).borderRadius(10)
          .backgroundColor(this.renameInput.trim().length > 0 ? this.palette.control : this.palette.disabled)
          .enabled(this.renameInput.trim().length > 0)
          .onClick((): void => { void this.submitRename(); });
        }.width('100%');
      }
      .width('86%').padding(18).borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%').height('100%');
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column({ space: 0 }) {
        // Top navigation bar with Liquid Glass chrome buttons
        Row({ space: 10 }) {
          Row() { BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onClose() }); }
            .width(36).height(36).borderRadius(18)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.subtle,
            })
            .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
            .clip(true)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.language).closeLabel)
            .onClick((): void => this.onClose());

          Column({ space: 2 }) {
            Row({ space: 5 }) {
              Text(this.displayTitle())
                .fontSize(scaledFont(16, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink2 });
              }.width(18).height(18).borderRadius(9).backgroundColor(this.palette.subtle);
            }
            Text(this.shownVersion < this.headVersion
              ? `v${this.shownVersion} / v${this.headVersion} · ${this.art.hostName}`
              : `v${this.shownVersion} · ${this.art.hostName}`)
              .fontSize(11.5).fontColor(this.palette.ink3).maxLines(1);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          .onClick((): void => { this.versionsOpen = true; });

          if (!this.inTrash && !this.isRemoteProxiedDeliverable()) {
            Stack({ alignContent: Alignment.TopEnd }) {
              Row() { YuyuIcon({ icon: 'chat', iconSize: 17, tint: this.palette.ink }); }
                .width(36).height(36).borderRadius(18)
                .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
                  policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                  colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                  inactiveColor: this.palette.subtle,
                })
                .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
                .clip(true)
                .justifyContent(FlexAlign.Center);
              if (this.openCommentsCount > 0) {
                Text(`${this.openCommentsCount}`)
                  .fontSize(10).fontWeight(600).fontColor(this.palette.onFill)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(999).backgroundColor(this.palette.control);
              }
            }
            .onClick((): void => { this.commentsOpen = true; });
          }

          Row() { YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink }).accessibilityLevel('no-hide-descendants'); }
            .width(36).height(36).borderRadius(18)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.subtle,
            })
            .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
            .clip(true)
            .justifyContent(FlexAlign.Center)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.language).more)
            .bindMenu(this.MoreMenu);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 10 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle);

        // Trash floating Liquid Glass capsule banner
        if (this.inTrash) {
          Row() {
            Row({ space: 10 }) {
              Text(`${this.copy().deletedNotice} · ${artifactDaysLeftInTrash(this.art.deletedAt, this.store.hostClockNow(this.art.hostId))} ${this.zh() ? '天后清除' : 'days left'}`)
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink).maxLines(1);
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'undo', iconSize: 13, tint: this.palette.ink });
                  Text(this.copy().restore).fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                }
              }
              .height(30).padding({ left: 10, right: 12 }).borderRadius(15)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => { void this.restoreArtifactFromViewer(); });
            }
            .padding({ left: 14, right: 6, top: 5, bottom: 5 })
            .borderRadius(999)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.card,
            })
            .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
            .clip(true);
          }
          .width('100%').justifyContent(FlexAlign.Center)
          .padding({ left: 14, right: 14, top: 8, bottom: 8 });
        }

      // Blocked navigation banner
      if (this.blockedUrl.length > 0) {
        Row({ space: 8 }) {
          Text(this.zh() ? `页面尝试打开 ${this.blockedUrl}` : `Page tried to open ${this.blockedUrl}`)
            .fontSize(12.5).fontColor(this.palette.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          Button(this.copy().openInBrowser)
            .height(28).fontSize(12).fontColor(this.palette.control).backgroundColor(this.palette.controlTint).borderRadius(8)
            .onClick((): void => {
              const target = this.blockedUrl;
              this.blockedUrl = '';
              askLinkConfirmation(target);
            });
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32).height(32)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(sessionStrings(this.language).closeLabel)
          .onClick((): void => { this.blockedUrl = ''; });
        }
        .width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 }).backgroundColor(this.palette.subtle);
      }

      // Active Consent Ask banner (page requesting `files` or `sample` capability)
      if (this.consentQueue.length > 0) {
        Column({ space: 8 }) {
          Text(this.consentQueue[0].capability === 'sample'
            ? (this.zh()
              ? `允许“${this.consentQueue[0].title}”向 ${this.consentQueue[0].agent ?? '智能体'} 提问？`
              : `Let “${this.consentQueue[0].title}” ask ${this.consentQueue[0].agent ?? 'your agent'}?`)
            : (this.zh()
              ? `允许“${this.consentQueue[0].title}”读取项目文件？`
              : `Let “${this.consentQueue[0].title}” read project files?`))
            .fontSize(14).fontWeight(600).fontColor(this.palette.ink).width('100%');
          Row({ space: 8 }) {
            Button(this.copy().dontAllow)
              .height(32).layoutWeight(1).fontSize(13).fontColor(this.palette.ink).backgroundColor(this.palette.card).borderRadius(10)
              .enabled(!this.consentBusy)
              .onClick((): void => { void this.answerConsent(this.consentQueue[0], false); });
            Button(this.copy().allow)
              .height(32).layoutWeight(1).fontSize(13).fontWeight(600).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
              .enabled(!this.consentBusy)
              .onClick((): void => { void this.answerConsent(this.consentQueue[0], true); });
          }.width('100%');
        }
        .width('100%').padding(12).backgroundColor(this.palette.attTint)
        .border({ width: { bottom: 0.5 }, color: this.palette.line });
      }

      // Main viewer body
      Stack({ alignContent: Alignment.Bottom }) {
        if (this.loading) {
          Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22, reduceMotion: this.store.reduceMotion }); }
            .width('100%').height('100%').justifyContent(FlexAlign.Center);
        } else if (this.sourceOffline) {
          Column({ space: 14 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'wifi-off', iconSize: 28, tint: this.palette.warning });
            }
            .width(56)
            .height(56)
            .borderRadius(28)
            .backgroundColor(this.palette.warningTint);

            Text(this.paCopy().artifactOfflineTitle)
              .fontSize(scaledFont(17, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .textAlign(TextAlign.Center);

            Column({ space: 6 }) {
              Text(this.displayTitle())
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(`${this.knownArtifactKindLabel()} · v${this.shownVersion}`)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              if (this.sourceHostLabel().length > 0) {
                Text(`${this.paCopy().artifactOfflineSourceLabel}${this.zh() ? '：' : ': '}${this.sourceHostLabel()}`)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
            }
            .width('100%')
            .constraintSize({ maxWidth: 320 })
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .alignItems(HorizontalAlign.Start);

            Text(this.paCopy().artifactOfflineBody)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .textAlign(TextAlign.Center)
              .constraintSize({ maxWidth: 320 });

            Button(this.paCopy().artifactOfflineRetry, { type: ButtonType.Normal })
              .height(40)
              .padding({ left: 22, right: 22 })
              .borderRadius(20)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk)
              .backgroundColor(this.palette.primaryBg)
              .accessibilityText(this.paCopy().artifactOfflineRetry)
              .onClick((): void => { void this.loadContent(); });
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .padding(24);
        } else if (this.errorText.length > 0 || this.content === null) {
          Column({ space: 10 }) {
            Text(this.errorText || (this.zh() ? '无法打开此产物' : 'Could not open this artifact'))
              .fontSize(14).fontColor(this.palette.danger);
            Button(this.zh() ? '重试' : 'Retry').height(34).onClick((): void => { void this.loadContent(); });
          }.width('100%').height('100%').justifyContent(FlexAlign.Center).padding(24);
        } else if (this.resolvedKind() === 'document') {
          ArtifactDocumentViewer({
            store: this.store,
            art: this.art,
            version: this.shownVersion,
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            showSource: this.showDocumentSource,
            initialPlace: this.initialPlace,
            onOpenArtifactLink: this.onOpenArtifactLink,
            onSourceOffline: (): void => { this.sourceOffline = true; },
          });
        } else if (this.resolvedKind() === 'slides') {
          ArtifactSlidesViewer({
            store: this.store,
            art: this.art,
            version: this.shownVersion,
            palette: this.palette,
            language: this.language,
            initialPlace: this.initialPlace,
            onSourceOffline: (): void => { this.sourceOffline = true; },
          })
            .width('100%').height('100%')
            .padding({ bottom: this.floatingRoom() })
            .backgroundColor(this.palette.desk);
        } else if (this.resolvedKind() === 'sheet') {
          ArtifactSheetViewer({
            store: this.store,
            art: this.art,
            version: this.shownVersion,
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            initialPlace: this.initialPlace,
            onSourceOffline: (): void => { this.sourceOffline = true; },
          })
            .width('100%').height('100%')
            .padding({ bottom: this.floatingRoom() })
            .backgroundColor(this.palette.desk);
        } else if (this.resolvedKind() === 'canvas') {
          ArtifactCanvasViewer({
            store: this.store,
            art: this.art,
            version: this.shownVersion,
            content: this.content,
            palette: this.palette,
            language: this.language,
            isDark: this.isDark,
            initialPlace: this.initialPlace,
            onSourceOffline: (): void => { this.sourceOffline = true; },
          })
            .width('100%').height('100%')
            .padding({ bottom: this.floatingRoom() })
            .backgroundColor(this.palette.desk);
        } else {
          Column() {
            Web({ src: `${this.homeUrl}?r=${this.reloadTick}`, controller: this.controller, incognitoMode: true })
              .width('100%').height('100%')
              .javaScriptAccess(true)
              .javaScriptOnDocumentStart([{ script: NO_PEERS_SCRIPT, scriptRules: ['*'] }])
              .fileAccess(false)
              .geolocationAccess(false)
              .databaseAccess(false)
              .domStorageAccess(false)
              .multiWindowAccess(false)
              .blockNetwork(!this.allowCdns)
              .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
                const reqUrl = event.data.getRequestUrl();
                if (reqUrl.split('?')[0] === this.homeUrl || this.fileForUrl(reqUrl) !== undefined) return false;
                if (event.data.isMainFrame() && /^https?:\/\//i.test(reqUrl)) {
                  this.blockedUrl = reqUrl;
                  return true;
                }
                return event.data.isMainFrame();
              })
              .onInterceptRequest((event: OnInterceptRequestEvent): WebResourceResponse => this.interceptPageRequest(event.request.getRequestUrl().split('?')[0]))
              .onPageEnd((event: OnPageEndEvent): void => {
                if (event.url.split('?')[0] === this.homeUrl && !this.isRemoteProxiedDeliverable()) {
                  this.attachRuntimePort();
                }
              });
          }
          .width('100%').height('100%')
          .padding({ bottom: this.floatingRoom() });
        }

        // With a personal assistant these take the pill's place, and publishing stays in the menu.
        if (this.showPersonalAgentActionBar()) {
          Row({ space: 8 }) {
            if (this.revisionTarget() !== undefined) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'bot', iconSize: 14, tint: this.palette.ink });
                Text(this.paCopy().resultAskToRevise)
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1);
              }
              .height(38)
              .padding({ left: 13, right: 13 })
              .borderRadius(19)
              .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                inactiveColor: this.palette.card,
              })
              .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
              .clip(true)
              .accessibilityText(this.paCopy().resultAskToRevise)
              .onClick((): void => this.revise());
            }

            Row({ space: 6 }) {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.control });
              Text(this.paCopy().artifactForwardOrExport)
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .maxLines(1);
            }
            .height(38)
            .padding({ left: 15, right: 15 })
            .borderRadius(19)
            .backgroundColor(this.palette.controlTint)
            .border({ width: 0.8, color: this.palette.control })
            .clip(true)
            .accessibilityText(this.paCopy().artifactForwardOrExport)
            .onClick((): void => { this.sendBackOpen = true; });
          }
          .margin({ bottom: 14, left: 12, right: 12 })
          .justifyContent(FlexAlign.Center);
        } else if (this.showSharePill()) {
          Row({ space: 6 }) {
            if (this.publishedEntry !== undefined) {
              YuyuIcon({ icon: this.accessIcon(this.publishedEntry.access), iconSize: 14, tint: this.palette.ink });
              Text(this.copy().published).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
              Text(`· ${this.accessLabel(this.publishedEntry.access)}`).fontSize(13).fontColor(this.palette.ink3);
            } else {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.ink });
              Text(this.copy().share).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
            }
          }
          .height(34).padding({ left: 14, right: 14 }).borderRadius(17)
          .margin({ bottom: 14 })
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          })
          .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
          .clip(true)
          .onClick((): void => { this.shareOpen = true; });
        }
      }
      .layoutWeight(1)
      .width('100%');
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);

      if (this.renaming) {
        this.RenameModal();
      }
      if (this.ownToasts) {
        Column() {
          ToastOverlay({
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            bottomOffset: 24,
            language: this.language,
          });
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.End)
        .alignItems(HorizontalAlign.Center)
        .hitTestBehavior(HitTestMode.None);
      }
      Column().width(0).height(0).bindSheet($$this.commentsOpen, this.CommentsSheetBuilder, { height: SheetSize.MEDIUM, showClose: false });
      Column().width(0).height(0).bindSheet($$this.versionsOpen, this.VersionsSheetBuilder, { height: SheetSize.MEDIUM, showClose: false });
      ShareSheetHost({ store: this.store, visible: $shareOpen, art: this.art, headVersion: this.headVersion,
        shownVersion: this.shownVersion, palette: this.palette, dark: this.isDark, language: this.language,
        onClosed: (): void => { void this.refreshPublished(); } });
      Column().width(0).height(0).bindSheet($$this.sendBackOpen, this.SendBackSheetBuilder, {
        detents: [SheetSize.MEDIUM, SheetSize.LARGE],
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
    }
    .width('100%')
    .height('100%');
  }
}
