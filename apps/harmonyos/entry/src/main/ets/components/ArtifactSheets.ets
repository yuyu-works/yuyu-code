// Artifacts Collaboration Sheets matching Kettu for iOS ArtifactSheets.swift & ShareSheet.swift:
// - ArtifactCommentsSheet (open/resolved threads, replies, resolve/reopen, add comment, Send-to-Agent footer)
// - ArtifactVersionsSheet (version history list, preview older version, Restore version)
// - ArtifactShareSheet (Kettu/Cloudflare publish, access level cards, access code, update, unpublish)

import { pasteboard } from '@kit.BasicServicesKit';
import {
  buildArtifactCommentsPrompt,
  rankArtifactCommentSendTargets,
  rawSessionIdOf,
} from '@yuyu/kit';
import type {
  ArtifactCommentAnchor,
  ArtifactCommentMessage,
  ArtifactCommentThreadFull,
  ArtifactSummary,
  ArtifactVersionSummary,
  PublishedArtifact,
  SessionSummary,
  SharingStatus,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../state/InstanceStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { artifactCopy } from '../theme/ArtifactStrings';
import { sharingErrorWords } from '../yuyu/YuyuServerCopy';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { TurnDots } from './TurnDots';

// MARK: - 1. Comments & Replies Sheet

@Component
export struct ArtifactCommentsSheet {
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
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
  onClose: () => void = () => {};
  onCommentsUpdated?: (openCount: number) => void;

  aboutToAppear(): void {
    const targets = this.sendTargets();
    if (targets.length > 0) this.selectedSessionId = targets[0].id;
    void this.reload();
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
    );
  }

  async reload(): Promise<void> {
    this.loading = true;
    try {
      this.threads = await this.store.readArtifactCommentsFull(this.art.hostId, this.art.id);
      this.onCommentsUpdated?.(this.openThreads().length);
    } catch {
      this.threads = [];
    } finally {
      this.loading = false;
    }
  }

  private async submitComment(): Promise<void> {
    const body = this.newBody.trim();
    if (body.length === 0 || this.busy) return;
    this.busy = true;
    try {
      const anchor: ArtifactCommentAnchor = {
        version: this.headVersion,
        path: this.currentPath,
        page: null,
        offset: null,
        tag: null,
        text: '',
        missing: false,
      };
      await this.store.createArtifactComment(this.art.hostId, this.art.id, anchor, body);
      this.newBody = '';
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy = false;
    }
  }

  private async submitReply(threadId: string): Promise<void> {
    const body = this.replyBody.trim();
    if (body.length === 0 || this.busy) return;
    this.busy = true;
    try {
      await this.store.replyArtifactComment(this.art.hostId, this.art.id, threadId, body);
      this.replyingThreadId = '';
      this.replyBody = '';
      await this.reload();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err));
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
    const targetFullId = this.selectedSessionId || (this.sendTargets()[0]?.id ?? '');
    if (pending.length === 0 || targetFullId.length === 0 || this.busy) return;
    this.busy = true;
    try {
      const hex = Date.now().toString(16).padStart(16, '0').slice(-16);
      const prompt = buildArtifactCommentsPrompt(this.art.id, this.art.title, this.headVersion, pending, hex);
      const rawSid = rawSessionIdOf(targetFullId);
      await this.store.sendArtifactCommentsToSession(
        this.art.hostId,
        this.art.id,
        rawSid,
        pending.map((t: ArtifactCommentThreadFull): string => t.id),
        prompt,
        buildArtifactCommentsPrompt(this.art.id, this.art.title, this.headVersion, pending, ''),
        (): void => { void this.reload(); },
      );
      this.store.showToast(this.zh() ? '已将批注发送给智能体' : 'Sent comments to agent');
      await this.reload();
    } catch (err) {
      this.store.showToast(this.store.sendFailureWords(this.art.hostId, err as Error, this.zh() ? 'zh-CN' : 'en'));
    } finally {
      this.busy = false;
    }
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

        Row() { YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 }); }
          .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center).onClick((): void => this.onClose());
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
                    Text(`${idx + 1}`).fontSize(11).fontWeight(600).fontColor('#FFFFFF');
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
                        this.replyBody = '';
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
                      .onChange((v: string): void => { this.replyBody = v; });
                    Button(this.copy().send)
                      .height(34).fontSize(12.5).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
                      .enabled(!this.busy && this.replyBody.trim().length > 0)
                      .onClick((): void => { void this.submitReply(thread.id); });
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
                .onChange((v: string): void => { this.newBody = v; });
              Row() { YuyuIcon({ icon: 'send-up', iconSize: 16, tint: this.palette.onFill }); }
                .width(36).height(36).borderRadius(18)
                .backgroundColor(this.newBody.trim().length > 0 ? this.palette.control : this.palette.disabled)
                .justifyContent(FlexAlign.Center)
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
              Text(this.sendTargets().find((s: SessionSummary): boolean => s.id === this.selectedSessionId)?.title ?? this.sendTargets()[0].title)
                .fontSize(13.5).fontWeight(600).fontColor(this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(HorizontalAlign.Start).layoutWeight(1)
            .bindMenu(this.sendTargets().slice(0, 8).map((s: SessionSummary): MenuElement => ({
              value: (s.id === this.selectedSessionId ? '✓ ' : '') + s.title,
              action: (): void => { this.selectedSessionId = s.id; },
            })));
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
        Row() { YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 }); }
          .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center).onClick((): void => this.onClose());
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
                        .fontColor(this.palette.control)
                        .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                        .borderRadius(6).backgroundColor(this.palette.controlTint);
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

// MARK: - 3. Share Sheet (Kettu / Cloudflare Publish, Access Level, Code, Update, Unpublish)

@Component
export struct ArtifactShareSheet {
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @ObjectLink store: AppStore;
  @Prop art: ArtifactSummary;
  @Prop headVersion: number = 1;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private status: SharingStatus | null = null;
  @State private target: 'kettu' | 'cloudflare' = 'kettu';
  @State private access: 'private' | 'code' | 'public' = 'code';
  @State private busy: boolean = false;
  @State private errorText: string = '';
  onClose: () => void = () => {};

  aboutToAppear(): void {
    void this.reload();
  }

  private copy() {
    return artifactCopy(this.language);
  }

  private publishedEntry(): PublishedArtifact | undefined {
    return this.status?.published.find((p: PublishedArtifact): boolean => p.id === this.art.id);
  }

  async reload(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      this.status = await this.store.fetchSharingStatus(this.art.hostId);
      const existing = this.publishedEntry();
      if (existing !== undefined) {
        this.access = existing.access;
        if (existing.target === 'cloudflare') this.target = 'cloudflare';
      }
    } catch (err) {
      this.errorText = sharingErrorWords(err, this.language, undefined, this.art.hostName);
    } finally {
      this.loading = false;
    }
  }

  private async runAction(task: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.errorText = '';
    try {
      await task();
      await this.reload();
    } catch (err) {
      this.errorText = sharingErrorWords(err, this.language, undefined, this.art.hostName);
    } finally {
      this.busy = false;
    }
  }

  private copyShareLink(pub: PublishedArtifact): void {
    const text = pub.access === 'code' && pub.code !== undefined
      ? `${pub.url}\n${this.copy().accessCode}: ${pub.code}`
      : pub.url;
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    void pasteboard.getSystemPasteboard().setData(data);
    this.store.showToast(this.language === 'zh-CN' ? '已复制分享链接' : 'Link copied');
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.copy().share).fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Row() { YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 }); }
          .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center).onClick((): void => this.onClose());
      }.width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 14 }) {
            if (this.errorText.length > 0) {
              Text(this.errorText).fontSize(13).fontColor(this.palette.danger).width('100%');
            }

            if (!this.instanceState.policy.allowPublicSharing) {
              Text(yuyuInstanceCopy(this.language).managedSharingOff)
                .fontSize(13).lineHeight(19).fontColor(this.palette.ink2).width('100%');
            }

            if (this.publishedEntry() !== undefined) {
              Column({ space: 12 }) {
                Text(this.publishedEntry()!.url)
                  .fontSize(13).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.control)
                  .padding(12).width('100%').borderRadius(12).backgroundColor(this.palette.subtle);

                Row({ space: 10 }) {
                  Button(this.copy().copyLink)
                    .height(38).layoutWeight(1).fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                    .onClick((): void => this.copyShareLink(this.publishedEntry()!));
                  Button(this.copy().openInBrowser)
                    .height(38).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
                    .onClick((): void => { askLinkConfirmation(this.publishedEntry()!.url); });
                }.width('100%');

                if (this.publishedEntry()!.code !== undefined) {
                  Row({ space: 10 }) {
                    Text(`${this.copy().accessCode}: ${this.publishedEntry()!.code}`)
                      .fontSize(14).fontFamily(MONO_FONT_FAMILY).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
                    Button(this.copy().newCode)
                      .height(30).fontSize(12).fontColor(this.palette.control).backgroundColor(this.palette.controlTint).borderRadius(10)
                      .enabled(!this.busy)
                      .onClick((): void => {
                        void this.runAction(async (): Promise<void> => {
                          await this.store.sharingNewCode(this.art.hostId, this.art.id);
                        });
                      });
                  }.width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.subtle);
                }

                if (this.instanceState.policy.allowPublicSharing && this.publishedEntry()!.target !== 'cloudflare') {
                  Row({ space: 8 }) {
                    ForEach(['private', 'code', 'public'], (mode: string) => {
                      Text(mode === 'private' ? this.copy().accessPrivate : mode === 'code' ? this.copy().accessCode : this.copy().accessPublic)
                        .fontSize(12.5).fontWeight(FontWeight.Medium)
                        .fontColor(this.publishedEntry()!.access === mode ? this.palette.onFill : this.palette.ink2)
                        .padding({ left: 10, right: 10, top: 7, bottom: 7 }).borderRadius(10)
                        .backgroundColor(this.publishedEntry()!.access === mode ? this.palette.control : this.palette.subtle)
                        .layoutWeight(1).textAlign(TextAlign.Center)
                        .onClick((): void => {
                          void this.runAction(async (): Promise<void> => {
                            await this.store.sharingSetAccess(this.art.hostId, this.art.id, mode as 'private' | 'code' | 'public');
                          });
                        });
                    }, (m: string): string => m);
                  }.width('100%');
                }

                if (this.instanceState.policy.allowPublicSharing && this.publishedEntry()!.version < this.headVersion) {
                  Button(`${this.copy().updatePublished} (v${this.headVersion})`)
                    .height(40).width('100%').fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                    .enabled(!this.busy)
                    .onClick((): void => {
                      void this.runAction(async (): Promise<void> => {
                        await this.store.sharingUpdateVersion(this.art.hostId, this.art.id, this.headVersion);
                      });
                    });
                }

                Button(this.copy().unpublish)
                  .height(40).width('100%').fontColor(this.palette.danger).backgroundColor(this.palette.dangerTint).borderRadius(12)
                  .enabled(!this.busy)
                  .onClick((): void => {
                    void this.runAction(async (): Promise<void> => {
                      await this.store.unpublishArtifact(this.art.hostId, this.art.id);
                    });
                  });
              }.width('100%');
            } else if (this.instanceState.policy.allowPublicSharing) {
              Column({ space: 12 }) {
                Row({ space: 8 }) {
                  ForEach(['private', 'code', 'public'], (mode: string) => {
                    Text(mode === 'private' ? this.copy().accessPrivate : mode === 'code' ? this.copy().accessCode : this.copy().accessPublic)
                      .fontSize(12.5).fontWeight(FontWeight.Medium)
                      .fontColor(this.access === mode ? this.palette.onFill : this.palette.ink2)
                      .padding({ left: 10, right: 10, top: 7, bottom: 7 }).borderRadius(10)
                      .backgroundColor(this.access === mode ? this.palette.control : this.palette.subtle)
                      .layoutWeight(1).textAlign(TextAlign.Center)
                      .onClick((): void => { this.access = mode as 'private' | 'code' | 'public'; });
                  }, (m: string): string => m);
                }.width('100%');

                Button(this.copy().publish)
                  .height(42).width('100%').fontSize(15).fontWeight(600)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
                  .enabled(!this.busy)
                  .onClick((): void => {
                    void this.runAction(async (): Promise<void> => {
                      await this.store.sharingPublishArtifact(this.art.hostId, this.art.id, this.headVersion, this.target, this.access);
                    });
                  });
              }.width('100%');
            }
          }.padding(16);
        }.align(Alignment.Top).layoutWeight(1).width('100%');
      }
    }
    .width('100%').height('100%').backgroundColor(this.palette.card);
  }
}
