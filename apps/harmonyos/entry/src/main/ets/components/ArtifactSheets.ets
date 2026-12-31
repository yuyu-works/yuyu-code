// Artifacts Collaboration Sheets matching Kettu for iOS ArtifactSheets.swift:
// - ArtifactCommentsSheet (open/resolved threads, replies, resolve/reopen, add comment, Send-to-Agent footer)
// - ArtifactVersionsSheet (version history list, preview older version, Restore version)

import {
  artifactCommentTargetTitle,
  rankArtifactCommentSendTargets,
  rawSessionIdOf,
} from '@yuyu/kit';
import type {
  ArtifactCommentAnchor,
  ArtifactCommentMessage,
  ArtifactCommentThreadFull,
  ArtifactSummary,
  ArtifactVersionSummary,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botV2Strings } from '../theme/BotV2Strings';
import { artifactCopy } from '../theme/ArtifactStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { documentFailure, documentHead, readDocumentHead, taskDocumentOwner, writeDocumentThreads } from '../yuyu/YuyuDocumentComments';
import type { DocumentWrite } from '../yuyu/YuyuDocumentComments';
import { documentWords } from '../yuyu/YuyuDocumentText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

// MARK: - 1. Comments & Replies Sheet

interface CommentEdit {
  text: string;
}

@Component
export struct ArtifactCommentsSheet {
  @ObjectLink store: AppStore;
  @Prop @Watch('selectDocument') art: ArtifactSummary;
  @Prop headVersion: number = 1;
  @Prop currentPath: string = 'index.html';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private threads: ArtifactCommentThreadFull[] = [];
  @State private showResolved: boolean = false;
  @State private newBody: string = '';
  @State private replyingThreadId: string = '';
  @State private replyBody: string = '';
  @State private selectedSessionId: string = '';
  @State private busy: boolean = false;
  private document: string = '';
  private drafts: Map<string, CommentEdit> = new Map();
  onClose: () => void = () => {};
  onCommentsUpdated?: (openCount: number) => void;

  aboutToAppear(): void {
    this.selectDocument();
  }

  private documentKey(): string {
    return JSON.stringify([taskDocumentOwner(this.store, this.art.hostId), this.art.hostId, this.art.id]);
  }

  private selectDocument(): void {
    const key = this.documentKey();
    if (key === this.document) return;
    this.document = key;
    this.threads = [];
    this.loading = true;
    this.selectedSessionId = this.sendTargets()[0]?.id ?? '';
    this.newBody = this.drafts.get(key)?.text ?? '';
    this.replyingThreadId = '';
    this.replyBody = '';
    void this.reload();
  }

  private edit(threadId: string, text: string): void {
    if (this.document !== this.documentKey() || (threadId && threadId !== this.replyingThreadId)) return;
    const key = this.document + threadId;
    // Each edit has its own identity, even when the user types the same words again.
    if (text) this.drafts.set(key, { text });
    else this.drafts.delete(key);
    if (threadId) this.replyBody = text;
    else this.newBody = text;
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private openThreads(): ArtifactCommentThreadFull[] {
    return this.threads.filter((t: ArtifactCommentThreadFull): boolean => t.resolvedAt === null);
  }

  private pendingUnsentThreads(): ArtifactCommentThreadFull[] {
    return this.threads.filter((t: ArtifactCommentThreadFull): boolean => t.resolvedAt === null && t.sentAt === null);
  }

  private visibleThreads(): ArtifactCommentThreadFull[] {
    return this.showResolved ? this.threads : this.openThreads();
  }

  private sendTargets(): SessionSummary[] {
    return rankArtifactCommentSendTargets(
      this.store.sessions,
      this.art.hostId,
      this.art.project,
      this.art.sessionId,
      this.art.editing ?? [],
      this.store.bots,
    );
  }

  private sendTarget(): SessionSummary | undefined {
    const targets = this.sendTargets();
    return targets.find((s: SessionSummary): boolean => s.id === this.selectedSessionId) ?? targets[0];
  }

  private targetTitle(session: SessionSummary | undefined): string {
    if (session === undefined) return '';
    return artifactCommentTargetTitle(session, this.store.bots, botV2Strings(this.language).newChat);
  }

  async reload(): Promise<void> {
    const document = this.document;
    try {
      const rows = await this.store.readArtifactCommentsFull(this.art.hostId, this.art.id);
      if (document !== this.document) return;
      this.threads = rows;
      this.onCommentsUpdated?.(this.openThreads().length);
    } catch {
      // Keep the last successful read for a retry. Changing documents clears the list.
    } finally {
      if (document === this.document) this.loading = false;
    }
  }

  private async submitComment(threadId: string = ''): Promise<void> {
    const document = this.document;
    if (document !== this.documentKey() || (threadId && threadId !== this.replyingThreadId)) return;
    const key = document + threadId;
    const submitted = this.drafts.get(key);
    if (this.busy || !submitted || !submitted.text.trim()) return;
    const body = submitted.text.trim();
    this.busy = true;
    try {
      if (threadId) {
        await this.store.replyArtifactComment(this.art.hostId, this.art.id, threadId, body);
      } else {
        const anchor: ArtifactCommentAnchor = { version: this.headVersion, path: this.currentPath,
          page: null, offset: null, tag: null, text: '', missing: false };
        await this.store.createArtifactComment(this.art.hostId, this.art.id, anchor, body);
      }
      if (this.drafts.get(key) === submitted) {
        this.drafts.delete(key);
        if (document === this.document && !threadId) this.newBody = '';
        if (document === this.document && threadId && this.replyingThreadId === threadId) {
          this.replyingThreadId = '';
          this.replyBody = '';
        }
      }
      if (document === this.document) await this.reload();
    } catch (err) {
      if (document === this.document) this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private async toggleResolve(thread: ArtifactCommentThreadFull): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.store.resolveArtifactComment(this.art.hostId, this.art.id, thread.id, thread.resolvedAt === null);
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private async sendPendingToAgent(): Promise<void> {
    const pending = this.pendingUnsentThreads();
    const targetFullId = this.sendTarget()?.id ?? '';
    if (pending.length === 0 || targetFullId.length === 0 || this.busy) return;
    const hostId = this.art.hostId;
    const id = this.art.id;
    const version = this.headVersion;
    const owner = taskDocumentOwner(this.store, hostId);
    const words = documentWords(this.language);
    this.busy = true;
    try {
      const allowed = this.store.hostWriteGuard(hostId);
      const current = (): boolean => allowed() && this.art.hostId === hostId && this.art.id === id &&
        this.headVersion === version && taskDocumentOwner(this.store, hostId) === owner &&
        this.sendTargets().some(s => s.id === targetFullId);
      // writeDocumentThreads rechecks the live document after reading the comments.
      // Scratch summaries omit the original project path needed for the receipt key.
      const head = this.art.scratch ? await readDocumentHead(this.store, hostId, id) :
        await documentHead(owner, hostId, { id, version, project: this.art.project,
          sessionId: this.art.sessionId, title: this.art.title });
      if (!head || head.version !== version) throw new Error(words.version);
      if (head.sessionId !== this.art.sessionId || (!this.art.scratch && head.project !== this.art.project)) {
        throw new Error(words.session);
      }
      const write: DocumentWrite = { hostId, head, language: this.language, current,
        targetSessionId: rawSessionIdOf(targetFullId), onBackgroundMarked: (): void => { if (current()) void this.reload(); } };
      const warning = await writeDocumentThreads(this.store, write, pending, 'send', '', (): void => {});
      if (!current()) return;
      await this.reload();
      if (!current()) return;
      const sent = new Set<string>(pending.map(t => t.id));
      const more = this.pendingUnsentThreads().some(t => sent.has(t.id));
      this.store.showToast(warning || (more ? words.sentWithPendingReplies : words.sent));
    } catch (err) {
      if (this.art.hostId === hostId && this.art.id === id && taskDocumentOwner(this.store, hostId) === owner) {
        this.store.showToast(documentFailure(err as Error, this.language, true));
        await this.reload();
      }
    } finally {
      this.busy = false;
    }
  }

  private sendTargetMenuItems(): ChoiceMenuItem[] {
    const selected = this.sendTarget()?.id;
    return this.sendTargets().slice(0, 8).map((s: SessionSummary): ChoiceMenuItem => ({
      key: `st-${s.id}`,
      label: this.targetTitle(s),
      selected: s.id === selected,
      action: (): void => { this.selectedSessionId = s.id; },
    }));
  }

  @Builder
  private SendTargetMenu() {
    ChoiceMenu({ items: this.sendTargetMenuItems(), lang: this.language });
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.copy().comments)
            .fontSize(scaledFont(17, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
          Row({ space: 8 }) {
            Text(this.zh() ? `${this.openThreads().length} 条未解决` : `${this.openThreads().length} open`)
              .fontSize(12).fontColor(this.palette.ink3);
            if (this.threads.length > this.openThreads().length) {
              Text(this.showResolved ? this.copy().hideResolved : `${this.copy().showResolved} (${this.threads.length - this.openThreads().length})`)
                .fontSize(12).fontColor(this.palette.control)
                .onClick((): void => { this.showResolved = !this.showResolved; });
            }
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);

        Row() { YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 }).accessibilityLevel('no-hide-descendants'); }
          .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 10 }) {
            if (this.visibleThreads().length === 0) {
              Text(this.copy().noComments).fontSize(13.5).fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center).padding(24).width('100%');
            }
            ForEach(this.visibleThreads(), (thread: ArtifactCommentThreadFull, idx: number) => {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    Text(`${idx + 1}`).fontSize(11).fontWeight(600).fontColor(thread.resolvedAt !== null ? '#FFFFFF' : this.palette.onFill);
                  }
                  .width(22).height(22).borderRadius(11)
                  .backgroundColor(thread.resolvedAt !== null ? this.palette.faint : this.palette.control);

                  Text(thread.anchor.text.length > 0 ? thread.anchor.text : thread.anchor.path)
                    .fontSize(12).fontColor(this.palette.ink3)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);

                  if (thread.sentAt !== null && thread.resolvedAt === null) {
                    Text(this.copy().sentToAgent).fontSize(11).fontColor(this.palette.ok);
                  }
                }.width('100%');

                ForEach(thread.comments, (msg: ArtifactCommentMessage, mi: number) => {
                  Column({ space: 2 }) {
                    Text(msg.authorSession !== null ? (this.zh() ? '智能体' : 'Agent') : this.copy().youLabel)
                      .fontSize(11.5).fontWeight(600).fontColor(this.palette.ink2);
                    Text(msg.body)
                      .fontSize(13.5).fontColor(this.palette.ink).copyOption(CopyOptions.LocalDevice);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding({ left: mi > 0 ? 12 : 0 })
                  .border(mi > 0 ? { width: { left: 2 }, color: this.palette.line } : { width: 0 });
                }, (_m: ArtifactCommentMessage, mi: number): string => `${thread.id}:${mi}`);

                Row({ space: 12 }) {
                  if (thread.resolvedAt === null) {
                    Text(this.copy().reply).fontSize(12.5).fontColor(this.palette.control)
                      .onClick((): void => {
                        this.replyingThreadId = this.replyingThreadId === thread.id ? '' : thread.id;
                        this.replyBody = this.replyingThreadId ? this.drafts.get(this.document + thread.id)?.text ?? '' : '';
                      });
                  }
                  Text(thread.resolvedAt === null ? this.copy().markResolved : this.copy().reopen)
                    .fontSize(12.5).fontColor(this.palette.ink3)
                    .onClick((): void => { void this.toggleResolve(thread); });
                }

                if (this.replyingThreadId === thread.id) {
                  Row({ space: 8 }) {
                    TextInput({ text: this.replyBody, placeholder: this.copy().replyPlaceholder })
                      .placeholderColor(this.palette.faint)
                      .fontSize(13.5).fontColor(this.palette.ink).backgroundColor(this.palette.card)
                      .borderRadius(10).padding(8).layoutWeight(1)
                      .onChange((v: string): void => this.edit(thread.id, v));
                    Button(this.copy().send)
                      .height(34).fontSize(12.5).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
                      .enabled(!this.busy && this.replyBody.trim().length > 0)
                      .onClick((): void => { void this.submitComment(thread.id); });
                  }.width('100%');
                }
              }
              .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.subtle)
              .opacity(thread.resolvedAt !== null ? 0.6 : 1)
              .alignItems(HorizontalAlign.Start);
            }, (t: ArtifactCommentThreadFull): string => `${t.id}:${t.comments.length}:${t.resolvedAt ?? 0}:${t.sentAt ?? 0}`);

            // Add new comment row
            Row({ space: 8 }) {
              TextInput({ text: this.newBody, placeholder: this.copy().addCommentPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(14).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                .borderRadius(12).padding(10).layoutWeight(1)
                .onChange((v: string): void => this.edit('', v));
              Row() { YuyuIcon({ icon: 'send-up', iconSize: 16, tint: this.palette.onFill }).accessibilityLevel('no-hide-descendants'); }
                .width(36).height(36).borderRadius(18)
                .backgroundColor(this.newBody.trim().length > 0 ? this.palette.control : this.palette.disabled)
                .justifyContent(FlexAlign.Center)
                .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
                .accessibilityRole(AccessibilityRoleType.BUTTON)
                .accessibilityText(this.language === 'zh-CN' ? '发送' : 'Send')
                .enabled(!this.busy && this.newBody.trim().length > 0)
                .onClick((): void => { void this.submitComment(); });
            }.width('100%').margin({ top: 6 });
          }.padding(16);
        }.align(Alignment.Top).layoutWeight(1).width('100%');

        if (this.pendingUnsentThreads().length > 0 && this.sendTargets().length > 0) {
          Divider().color(this.palette.lineSubtle);
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(this.copy().sendOpenTo).fontSize(11.5).fontColor(this.palette.ink3);
              Text(this.targetTitle(this.sendTarget()))
                .fontSize(13.5).fontWeight(600).fontColor(this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start).layoutWeight(1)
            .bindMenu(this.SendTargetMenu);
            Button(`${this.copy().send} (${this.pendingUnsentThreads().length})`)
              .height(36).fontSize(13.5).fontWeight(600)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
              .enabled(!this.busy)
              .onClick((): void => { void this.sendPendingToAgent(); });
          }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 18 }).alignItems(VerticalAlign.Center);
        }
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.card);
  }
}

// MARK: - 2. Version History & Restore Sheet

@Component
export struct ArtifactVersionsSheet {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop shownVersion: number = 1;
  @Prop headVersion: number = 1;
  @Prop inTrash: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private versions: ArtifactVersionSummary[] = [];
  @State private restoring: boolean = false;
  onSelectVersion: (v: number) => void = () => {};
  onRestored: (newVersion: number) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    void this.loadVersions();
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private async loadVersions(): Promise<void> {
    this.loading = true;
    try {
      this.versions = await this.store.listArtifactVersions(
        this.art.hostId,
        this.art.id,
        this.store.proxyScopeForArtifact(this.art),
      );
    } catch {
      this.versions = [];
    } finally {
      this.loading = false;
    }
  }

  private isRemoteProxiedDeliverable(): boolean {
    return this.art.deliverableSourceHostId !== undefined &&
      this.art.deliverableSourceHostId !== null &&
      this.art.deliverableSourceHostId.length > 0 &&
      this.art.deliverableSourceHostId !== this.art.hostId;
  }

  private async handleRestore(): Promise<void> {
    if (this.restoring || this.shownVersion >= this.headVersion || this.isRemoteProxiedDeliverable()) return;
    this.restoring = true;
    try {
      const next = await this.store.restoreArtifactVersion(this.art.hostId, this.art.id, this.shownVersion, this.headVersion);
      this.store.showToast(this.language === 'zh-CN' ? `已恢复为 v${next}` : `Restored as v${next}`);
      this.onRestored(next);
    } catch (err) {
      if (err instanceof HostCallError && err.code === 'conflict') {
        this.store.showToast(this.copy().conflictRestore);
      } else {
        this.store.showToast(err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.restoring = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.copy().versionHistory)
            .fontSize(scaledFont(17, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
          Text(this.language === 'zh-CN'
            ? `共 ${this.versions.length || this.headVersion} 个版本 · 新的在上`
            : `${this.versions.length || this.headVersion} versions · newest first`)
            .fontSize(12).fontColor(this.palette.ink3);
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        Row() { YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 }).accessibilityLevel('no-hide-descendants'); }
          .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
          .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 6 }) {
            ForEach(this.versions, (v: ArtifactVersionSummary) => {
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  Text(`v${v.version}`).fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontWeight(600)
                    .fontColor(v.version === this.shownVersion ? this.palette.onFill : this.palette.ink);
                }
                .width(34).height(34).borderRadius(17)
                .backgroundColor(v.version === this.shownVersion ? this.palette.control : this.palette.card);

                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(v.note ?? yuyuUiCopy(this.language).versionNumber.replace('{n}', String(v.version)))
                      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (v.version === this.headVersion) {
                      Text(this.copy().latestTag).fontSize(10.5).fontWeight(600)
                        .fontColor(this.palette.ink2)
                        .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                        .borderRadius(6).backgroundColor(this.palette.subtle);
                    }
                  }
                  Text(v.author !== undefined
                    ? (this.store.findSession(`${this.art.hostId}/${v.author}`)?.title ?? v.author)
                    : this.copy().youLabel)
                    .fontSize(12).fontColor(this.palette.ink3)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                if (v.version === this.shownVersion) {
                  YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control });
                }
              }
              .width('100%').padding(10).borderRadius(12)
              .backgroundColor(v.version === this.shownVersion ? this.palette.controlTint : this.palette.subtle)
              .onClick((): void => this.onSelectVersion(v.version));
            }, (v: ArtifactVersionSummary): string => `ver-${v.version}`);
          }.padding(14);
        }.align(Alignment.Top).layoutWeight(1).width('100%');

        Divider().color(this.palette.lineSubtle);
        Column({ space: 8 }) {
          if (this.shownVersion < this.headVersion && !this.inTrash && !this.isRemoteProxiedDeliverable()) {
            Text(this.copy().restoreVersionNote).fontSize(12).fontColor(this.palette.ink3).width('100%');
            Button(this.copy().restoreVersion)
              .height(42).width('100%').fontSize(14.5).fontWeight(600)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
              .enabled(!this.restoring)
              .onClick((): void => { void this.handleRestore(); });
          } else {
            Text(this.copy().tapVersionHint).fontSize(12.5).fontColor(this.palette.ink3)
              .textAlign(TextAlign.Center).width('100%');
          }
        }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 18 });
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.card);
  }
}
