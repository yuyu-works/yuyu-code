// Session title-menu sheets and rate-limit card matching Kettu for iOS PR #222 & mobile-full-hifi (g3-session):
// - SessionOutlineSheet (searchable numbered prompt outline, tap to jump, long-press to copy)
// - SessionBranchesSheet (native conversation branches via sessions.branches / sessions.switchBranch)
// - SessionExportSheet (Markdown & JSON export with preview card, Copy & Save file)
// - SessionDelegateSheet (Continue on another computer / same-host delegate via sessions.delegate & sessions.recordRemoteDelegation)
// - ForkChoiceSheet (Fork in a new worktree vs Fork in the same worktree via sessions.fork)
// - RateLimitCard (red ring, window + account + reset, auto-continue cancel, Use a reset…, Switch agent, View usage)

import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import {
  buildConversationExportJson,
  buildConversationExportMarkdown,
  buildDelegateCarriedContext,
  buildLocalOutlineEntries,
  normalizeProjectPathKey,
  rawSessionIdOf,
  sanitizeDetailedOutlineEntries,
} from '@yuyu/kit';
import type {
  BotOutlineContext,
  BotSessionRef,
  ConversationExportPayload,
  DelegateTargetAgent,
  DetailedOutlineEntry,
  ForkWorktreeMode,
  HostSummary,
  NewWorktree,
  RemoteDelegationRecord,
  RetryTarget,
  SessionBranchNode,
  SessionOrigin,
  SessionSummary,
  SessionThread,
  ThreadEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { LiveAgent, LiveProject } from '../state/LiveSessions';
import type { SessionTrial } from '../state/SessionRoles';
import {
  encodeCancelContinueParams,
  encodeDelegateSessionParams,
  encodeForkSessionParams,
  encodeRemoteDelegationParams,
  encodeSessionIdParams,
  encodeSwitchBranchParams,
  extractSessionIdFromResult,
  parseDelegateAgentsResult,
  parseDetailedOutlineEntries,
  parseSessionBranchesResult,
} from '../state/RequestProtocol';
import type { LimitBackupAccount } from '../state/LimitBackupAccount';
import { usageLimitsResetTime, usageLimitsText } from '../state/UsageLimitsFormat';
import { usageLimitsForAgent } from '../state/UsageLimitsModel';
import type { UsageLimitsCredit, UsageLimitsHost, UsageLimitsWindow } from '../state/UsageLimitsModel';
import type { ThemePalette } from '../theme/Palette';
import { formatRequestBytes } from '../theme/RequestStrings';
import { sessionStrings } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import {
  limitCardNoteText,
  noticeRetryWithBackupText,
  noticeSwitchAgentText,
  noticeViewUsageText,
  rateLimitWindowNameText,
} from '../yuyu/YuyuSessionRecoveryText';
import { HostIcon } from './HostIcon';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { Scrim } from './Scrim';

function formatClockTime(epochMs: number): string {
  const dt = new Date(epochMs);
  const h = dt.getHours();
  const m = dt.getMinutes();
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
}

function copyText(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    void pasteboard.getSystemPasteboard().setData(data);
  } catch { /* Ignore clipboard errors. */ }
}

function firstLine(text: string): string {
  const idx = text.indexOf('\n');
  return (idx >= 0 ? text.substring(0, idx) : text).trim();
}

// ============================================================================
// 1. SessionOutlineSheet
// ============================================================================

@Component
export struct SessionOutlineSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop entries: ThreadEntry[] = [];
  @Prop origin: SessionOrigin | undefined = undefined;
  @Prop bot: BotSessionRef | undefined = undefined;
  @Prop hasOlder: boolean = false;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onJumpToEntry: (entryId: string) => void = () => {};
  onDismiss: () => void = () => {};

  @State private items: DetailedOutlineEntry[] = [];
  @State private loading: boolean = false;
  @State private query: string = '';

  aboutToAppear(): void {
    this.items = this.localFallbackItems();
    if (this.online) {
      void this.loadFromHost();
    }
  }

  private outlineContext(): BotOutlineContext {
    return {
      origin: this.origin,
      bot: this.bot,
      hasOlder: this.hasOlder,
    };
  }

  private localFallbackItems(): DetailedOutlineEntry[] {
    return buildLocalOutlineEntries(this.entries, this.outlineContext());
  }

  private async loadFromHost(): Promise<void> {
    this.loading = true;
    try {
      const rawId = rawSessionIdOf(this.fullSessionId, this.hostId);
      const res = await this.store.requestHost(this.hostId, 'sessions.outline', encodeSessionIdParams(rawId) as Object);
      const parsed = sanitizeDetailedOutlineEntries(
        parseDetailedOutlineEntries(res),
        this.entries.length > 0 ? this.entries[0] : undefined,
        this.outlineContext(),
      );
      if (parsed.length > 0) {
        this.items = parsed;
      }
    } catch {
      // Keep local fallback entries.
    } finally {
      this.loading = false;
    }
  }

  private filtered(): DetailedOutlineEntry[] {
    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return this.items;
    return this.items.filter((item: DetailedOutlineEntry): boolean => {
      const hay = `${item.title ?? ''} ${item.text} ${item.body ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 8 });

        Row({ space: 8 }) {
          Text(sessionStrings(this.lang).outlineTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (this.loading) {
            TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 13 });
          }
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
          .accessibilityText(sessionStrings(this.lang).closeLabel)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
          TextInput({
            text: this.query,
            placeholder: sessionStrings(this.lang).outlineSearchPlaceholder,
          })
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .onChange((v: string): void => { this.query = v; });
          if (this.query.length > 0) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(28)
            .height(28)
            .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(sessionStrings(this.lang).closeLabel)
            .onClick((): void => { this.query = ''; });
          }
        }
        .width('100%')
        .padding({ left: 11, right: 11, top: 6, bottom: 6 })
        .borderRadius(11)
        .backgroundColor(this.palette.subtle)
        .alignItems(VerticalAlign.Center);

        if (this.filtered().length === 0) {
          Column({ space: 6 }) {
            Text(sessionStrings(this.lang).outlineEmpty)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .padding({ top: 32, bottom: 36 })
          .alignItems(HorizontalAlign.Center);
        } else {
          Scroll() {
            Column({ space: 6 }) {
              ForEach(this.filtered(), (item: DetailedOutlineEntry, idx: number) => {
                Row({ space: 10 }) {
                  Text(`${idx + 1}`)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .width(24)
                    .textAlign(TextAlign.End);

                  Column({ space: 3 }) {
                    Text(item.title !== undefined && item.title.length > 0 ? item.title : item.text)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (item.title !== undefined && item.title.length > 0 && item.text.length > 0 && item.text !== item.title) {
                      Text(item.text)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  if (item.at !== undefined && item.at > 0) {
                    Text(formatClockTime(item.at))
                      .fontSize(scaledFont(11.5, this.textSizeIndex))
                      .fontColor(this.palette.faint);
                  }
                }
                .width('100%')
                .padding({ left: 10, right: 12, top: 10, bottom: 10 })
                .borderRadius(12)
                .backgroundColor(this.palette.subtle)
                .alignItems(VerticalAlign.Top)
                .onClick((): void => {
                  this.onDismiss();
                  this.onJumpToEntry(item.entryId);
                })
                .gesture(
                  LongPressGesture({ repeat: false })
                    .onAction((): void => {
                      const copyBody = item.body ?? item.text;
                      copyText(copyBody);
                      showAppToast(sessionStrings(this.lang).outlineCopied, '', undefined, 'check', 1.8);
                    }),
                );
              }, (item: DetailedOutlineEntry): string => `${item.entryId}:${item.pos}`);
            }
            .width('100%');
          }
          .constraintSize({ maxHeight: 420 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 20 + this.bottomInset })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.card)
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// ============================================================================
// 2. SessionBranchesSheet (`sessions.branches` / `sessions.switchBranch`)
// ============================================================================

@Component
export struct SessionBranchesSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop running: boolean = false;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSwitched: () => void = () => {};
  onDismiss: () => void = () => {};

  @State private nodes: SessionBranchNode[] = [];
  @State private loading: boolean = true;
  @State private switchingId: string = '';
  @State private errorText: string = '';

  aboutToAppear(): void {
    void this.loadBranches();
  }

  private async loadBranches(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      const rawId = rawSessionIdOf(this.fullSessionId, this.hostId);
      const raw = await this.store.requestHost(this.hostId, 'sessions.branches', encodeSessionIdParams(rawId) as Object);
      const res = parseSessionBranchesResult(raw);
      this.nodes = res.nodes;
    } catch (error) {
      this.errorText = (error as Error).message;
    } finally {
      this.loading = false;
    }
  }

  private async switchTo(node: SessionBranchNode): Promise<void> {
    if (this.running || !this.online || this.switchingId.length > 0 || node.isCurrent) return;
    this.switchingId = node.id;
    this.errorText = '';
    try {
      const rawId = rawSessionIdOf(this.fullSessionId, this.hostId);
      const params = encodeSwitchBranchParams(rawId, node.id);
      const raw = await this.store.requestHost(this.hostId, 'sessions.switchBranch', params as Object);
      const res = parseSessionBranchesResult(raw);
      if (res.nodes.length > 0) this.nodes = res.nodes;
      this.onSwitched();
      this.onDismiss();
    } catch (error) {
      this.errorText = (error as Error).message || sessionStrings(this.lang).branchesSwitchFailed;
    } finally {
      this.switchingId = '';
    }
  }

  private turnLabel(count: number): string {
    const s = sessionStrings(this.lang);
    return count === 1 ? s.branchesTurnOne : s.branchesTurnMany.replace('{count}', String(count));
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 8 });

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'branch', iconSize: 17, tint: this.palette.ink });
          Text(sessionStrings(this.lang).branchesTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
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
          .accessibilityText(sessionStrings(this.lang).closeLabel)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.running) {
          Row({ space: 8 }) {
            TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12 });
            Text(sessionStrings(this.lang).branchesRunningDisabled)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);
        }

        if (this.errorText.length > 0) {
          Text(this.errorText)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        if (this.loading) {
          Row({ space: 8 }) {
            TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 16 });
            Text(sessionStrings(this.lang).loading)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 28, bottom: 32 });
        } else if (this.nodes.length === 0) {
          Text(sessionStrings(this.lang).branchesEmpty)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
            .textAlign(TextAlign.Center)
            .padding({ top: 28, bottom: 32 });
        } else {
          Scroll() {
            Column({ space: 6 }) {
              ForEach(this.nodes, (node: SessionBranchNode) => {
                Row({ space: 9 }) {
                  Column()
                    .width(8)
                    .height(8)
                    .borderRadius(4)
                    .backgroundColor(node.isCurrent
                      ? this.palette.control
                      : (node.onActivePath ? this.palette.ok : this.palette.faint));

                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(node.label !== undefined && node.label.length > 0 ? node.label : (node.preview || node.id))
                        .fontSize(scaledFont(14, this.textSizeIndex))
                        .fontWeight(node.isCurrent ? FontWeight.Medium : FontWeight.Normal)
                        .fontColor(this.palette.ink)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .layoutWeight(1);

                      if (node.isCurrent) {
                        Text(sessionStrings(this.lang).branchesCurrent)
                          .fontSize(scaledFont(11, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.controlTint);
                      } else if (this.switchingId === node.id) {
                        TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12 });
                      }
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center);

                    Row({ space: 6 }) {
                      Text(this.turnLabel(node.turnCount))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                      if (node.timestamp !== undefined && node.timestamp > 0) {
                        Text('·').fontSize(scaledFont(12, this.textSizeIndex)).fontColor(this.palette.faint);
                        Text(formatClockTime(node.timestamp))
                          .fontSize(scaledFont(12, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .padding({
                  left: 10 + Math.min(4, node.depth) * 14,
                  right: 12,
                  top: 10,
                  bottom: 10,
                })
                .borderRadius(12)
                .backgroundColor(node.isCurrent ? this.palette.controlTint : this.palette.subtle)
                .border({
                  width: node.isCurrent ? 1 : 0.5,
                  color: node.isCurrent ? this.palette.control : this.palette.lineSubtle,
                })
                .opacity(this.running && !node.isCurrent ? 0.5 : 1)
                .onClick((): void => { void this.switchTo(node); });
              }, (node: SessionBranchNode): string => `${node.id}:${node.isCurrent}`);
            }
            .width('100%');
          }
          .constraintSize({ maxHeight: 420 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 20 + this.bottomInset })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.card)
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// ============================================================================
// 3. SessionExportSheet (Markdown / JSON preview, Copy & Save file)
// ============================================================================

@Component
export struct SessionExportSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @Prop fullSessionId: string = '';
  @Prop title: string = '';
  @Prop agentName: string = '';
  @Prop hostName: string = '';
  @Prop projectName: string = '';
  @Prop entries: ThreadEntry[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDismiss: () => void = () => {};

  @State private format: 'markdown' | 'json' = 'markdown';
  @State private saving: boolean = false;

  private payload(): ConversationExportPayload {
    if (this.format === 'json') {
      return buildConversationExportJson(
        this.fullSessionId,
        this.title,
        this.agentName,
        this.hostName,
        this.projectName,
        this.entries,
      );
    }
    return buildConversationExportMarkdown(
      this.title,
      this.agentName,
      this.hostName,
      this.projectName,
      this.entries,
      this.lang,
    );
  }

  private handleCopy(): void {
    const p = this.payload();
    copyText(p.content);
    showAppToast(sessionStrings(this.lang).exportCopiedToast, '', undefined, 'check', 2.0);
    this.onDismiss();
  }

  private async handleSaveFile(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    const p = this.payload();
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      if (ctx !== undefined) {
        const opts = new picker.DocumentSaveOptions();
        opts.newFileNames = [p.filename];
        const uris = await new picker.DocumentViewPicker(ctx).save(opts);
        if (uris.length > 0) {
          const file = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC | fileIo.OpenMode.CREATE);
          try {
            await fileIo.write(file.fd, p.content);
          } finally {
            await fileIo.close(file);
          }
          showAppToast(sessionStrings(this.lang).exportSavedToast.replace('{path}', p.filename), '', undefined, 'check', 2.4);
          this.onDismiss();
          return;
        }
      }
    } catch {
      // Fallback: copy to clipboard so the user still gets the export cleanly.
      copyText(p.content);
      showAppToast(sessionStrings(this.lang).exportCopiedToast, '', undefined, 'check', 2.0);
      this.onDismiss();
    } finally {
      this.saving = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 14 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 8 });

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'upload', iconSize: 17, tint: this.palette.ink });
          Text(sessionStrings(this.lang).exportTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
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
          .accessibilityText(sessionStrings(this.lang).closeLabel)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        // Format selector
        Row({ space: 4 }) {
          Text(sessionStrings(this.lang).exportMarkdown)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(this.format === 'markdown' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.format === 'markdown' ? this.palette.ink : this.palette.ink3)
            .padding({ top: 7, bottom: 7 })
            .borderRadius(9)
            .backgroundColor(this.format === 'markdown' ? this.palette.card : Color.Transparent)
            .onClick((): void => { this.format = 'markdown'; });

          Text(sessionStrings(this.lang).exportJson)
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(this.format === 'json' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.format === 'json' ? this.palette.ink : this.palette.ink3)
            .padding({ top: 7, bottom: 7 })
            .borderRadius(9)
            .backgroundColor(this.format === 'json' ? this.palette.card : Color.Transparent)
            .onClick((): void => { this.format = 'json'; });
        }
        .width('100%')
        .padding(3)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

        // File card preview
        Row({ space: 11 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'doc', iconSize: 19, tint: this.palette.iconInk });
          }
          .width(38)
          .height(38)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);

          Column({ space: 2 }) {
            Text(this.payload().filename)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(`${sessionStrings(this.lang).exportMessagesCount.replace('{count}', String(this.payload().messageCount))} · ${formatRequestBytes(this.payload().byteLength)}`)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding(12)
        .borderRadius(13)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.lineSubtle });

        Text(sessionStrings(this.lang).exportExcludedNote)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');

        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.ink });
              Text(sessionStrings(this.lang).exportCopyAction)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .layoutWeight(1)
          .height(44)
          .borderRadius(13)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.handleCopy());

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.saving) {
                TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
              } else {
                YuyuIcon({ icon: 'upload', iconSize: 15, tint: this.palette.primaryInk });
              }
              Text(sessionStrings(this.lang).exportSaveAction)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk);
            }
          }
          .layoutWeight(1.2)
          .height(44)
          .borderRadius(13)
          .backgroundColor(this.palette.primaryBg)
          .enabled(!this.saving)
          .onClick((): void => { void this.handleSaveFile(); });
        }
        .width('100%');
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 20 + this.bottomInset })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.card)
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// ============================================================================
// 4. SessionDelegateSheet ("Continue on another computer…")
// ============================================================================

@Component
export struct SessionDelegateSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop originHostId: string = '';
  @Prop originFullSessionId: string = '';
  @Prop summary: SessionSummary | undefined = undefined;
  @Prop thread: SessionThread = { sessionId: '', entries: [], queuedMessages: [] };
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onDelegated: (newFullSessionId: string) => void = () => {};
  onDismiss: () => void = () => {};

  @State private selectedHostId: string = '';
  @State private selectedProjectPath: string = '';
  @State private selectedAgentId: string = '';
  @State private useWorktree: boolean = false;
  @State private contextText: string = '';
  @State private sameHostAgents: DelegateTargetAgent[] = [];
  @State private loadingAgents: boolean = false;
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  private delegateAgentsSeq: number = 0;

  aboutToAppear(): void {
    this.contextText = buildDelegateCarriedContext(this.thread.entries, 8);
    const hosts = this.store.hosts;
    // Prefer another online host; fall back to origin host.
    const otherOnline = hosts.find((h: HostSummary): boolean => h.id !== this.originHostId && this.store.isHostConnected(h.id));
    if (otherOnline !== undefined) {
      this.selectHost(otherOnline.id);
    } else if (this.originHostId.length > 0) {
      this.selectHost(this.originHostId);
    } else if (hosts.length > 0) {
      this.selectHost(hosts[0].id);
    }
  }

  private sameProjectPath(a: string, b: string): boolean {
    return normalizeProjectPathKey(a) === normalizeProjectPathKey(b);
  }

  private isOriginScratchPath(): boolean {
    const originPath = this.summary?.projectPath ?? '';
    return this.selectedHostId === this.originHostId &&
      this.summary?.scratch === true &&
      originPath.length > 0 &&
      this.sameProjectPath(this.selectedProjectPath, originPath);
  }

  private canUseWorktree(): boolean {
    return this.selectedProjectPath.length > 0 && !this.isOriginScratchPath();
  }

  private selectHost(hostId: string): void {
    const seq = ++this.delegateAgentsSeq;
    this.selectedHostId = hostId;
    this.errorText = '';
    const projects = this.store.hostProjectsByHost[hostId] ?? [];
    if (hostId === this.originHostId && this.summary?.projectPath !== undefined) {
      this.selectedProjectPath = this.summary.projectPath;
    } else {
      const sameName = this.summary?.projectName
        ? projects.find((p: LiveProject): boolean => p.name === this.summary!.projectName)
        : undefined;
      this.selectedProjectPath = sameName?.path ?? (projects.length > 0 ? projects[0].path : '');
    }
    if (!this.canUseWorktree()) {
      this.useWorktree = false;
    }
    const agents = this.store.hostAgentsByHost[hostId] ?? [];
    this.selectedAgentId = agents.length > 0 ? agents[0].id : '';
    if (hostId === this.originHostId && this.store.isHostConnected(hostId)) {
      void this.loadSameHostDelegateAgents(seq);
    } else {
      this.loadingAgents = false;
      this.sameHostAgents = [];
    }
  }

  private async loadSameHostDelegateAgents(seq: number): Promise<void> {
    this.loadingAgents = true;
    try {
      const rawId = rawSessionIdOf(this.originFullSessionId, this.originHostId);
      const res = await this.store.requestHost(this.originHostId, 'sessions.delegateAgents', encodeSessionIdParams(rawId) as Object);
      if (this.delegateAgentsSeq !== seq || this.selectedHostId !== this.originHostId) return;
      const parsed = parseDelegateAgentsResult(res);
      this.sameHostAgents = parsed.agents;
      if (parsed.agents.length > 0) {
        const preferred = parsed.agents.find((a: DelegateTargetAgent): boolean => !a.isCurrent) ?? parsed.agents[0];
        this.selectedAgentId = preferred.id;
      }
    } catch {
      if (this.delegateAgentsSeq !== seq || this.selectedHostId !== this.originHostId) return;
      this.sameHostAgents = [];
    } finally {
      if (this.delegateAgentsSeq === seq) {
        this.loadingAgents = false;
      }
    }
  }

  private hostOnline(hostId: string): boolean {
    return this.store.isHostConnected(hostId);
  }

  private projectsForSelectedHost(): LiveProject[] {
    return this.store.hostProjectsByHost[this.selectedHostId] ?? [];
  }

  private agentsForSelectedHost(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.selectedHostId] ?? [];
  }

  private canSubmit(): boolean {
    return !this.submitting &&
      !this.loadingAgents &&
      this.selectedHostId.length > 0 &&
      this.hostOnline(this.selectedHostId) &&
      this.selectedAgentId.length > 0 &&
      this.contextText.trim().length > 0;
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.submitting = true;
    this.errorText = '';
    const prompt = this.contextText.trim();
    const targetHost = this.store.hosts.find((h: HostSummary): boolean => h.id === this.selectedHostId);
    const targetHostName = targetHost?.name ?? this.selectedHostId;
    const title = this.summary?.title ?? '';
    const canWorktree = this.canUseWorktree();
    const wantWorktree = this.useWorktree && canWorktree;
    try {
      if (
        this.selectedHostId === this.originHostId &&
        this.sameHostAgents.length > 0 &&
        this.sameProjectPath(this.selectedProjectPath, this.summary?.projectPath ?? '') &&
        !wantWorktree
      ) {
        const rawId = rawSessionIdOf(this.originFullSessionId, this.originHostId);
        const res = await this.store.sendOnce(this.originHostId, 'delegate', rawId, [this.selectedAgentId, title, prompt],
          (requestId: string): Promise<Object | null> => {
            const params = encodeDelegateSessionParams(rawId, this.selectedAgentId, prompt, undefined, title || undefined,
              this.lang, requestId);
            return this.store.requestHost(this.originHostId, 'sessions.delegate', params as Object);
          });
        const newRawId = extractSessionIdFromResult(res);
        if (newRawId.length > 0) {
          showAppToast(sessionStrings(this.lang).delegateStartedToast.replace('{host}', targetHostName), '', undefined, 'check', 2.2);
          this.onDismiss();
          this.onDelegated(`${this.originHostId}/${newRawId}`);
          return;
        }
      }
      const createProjectPath: string | null = canWorktree ? this.selectedProjectPath : null;
      const worktree: NewWorktree | undefined = wantWorktree ? { base: 'HEAD' } : undefined;
      const trial: SessionTrial = {
        id: 0,
        text: prompt,
        box: this.store.makeAttachmentDraft(this.selectedHostId, [], (): void => {}),
      };
      const newFullId = await this.store.sendOnce(
        this.selectedHostId,
        'delegate',
        'sessions.create',
        [this.originFullSessionId, this.selectedAgentId, createProjectPath ?? '', worktree?.base ?? '', prompt],
        (requestId: string): Promise<string> => this.store.createSession(
          this.selectedHostId,
          this.selectedAgentId,
          createProjectPath,
          {},
          prompt,
          undefined,
          worktree,
          undefined,
          undefined,
          '',
          trial,
          undefined,
          requestId,
        ),
      );
      // Record the delegation in the origin session when the origin host is online.
      if (this.store.isHostConnected(this.originHostId)) {
        const targetRawId = rawSessionIdOf(newFullId, this.selectedHostId);
        const originRawId = rawSessionIdOf(this.originFullSessionId, this.originHostId);
        const proj = createProjectPath
          ? this.projectsForSelectedHost().find((p: LiveProject): boolean => this.sameProjectPath(p.path, createProjectPath))
          : undefined;
        const agent = this.agentsForSelectedHost().find((a: LiveAgent): boolean => a.id === this.selectedAgentId);
        const rec: RemoteDelegationRecord = {
          sessionId: originRawId,
          delegationId: `del-${Date.now()}`,
          phase: 'started',
          targetHostId: this.selectedHostId,
          targetHostName,
          targetHostPlatform: targetHost?.platform,
          targetSessionId: targetRawId,
          targetProjectPath: createProjectPath ?? undefined,
          targetProjectName: proj?.name,
          targetAgentId: this.selectedAgentId,
          targetAgentName: agent?.name ?? this.selectedAgentId,
          targetTitle: title || targetHostName,
          promptPreview: firstLine(prompt).substring(0, 140),
          at: Date.now(),
        };
        try {
          await this.store.requestHost(
            this.originHostId,
            'sessions.recordRemoteDelegation',
            encodeRemoteDelegationParams(rec) as Object,
          );
        } catch { /* Non-fatal if origin host does not support recordRemoteDelegation yet. */ }
      }
      showAppToast(sessionStrings(this.lang).delegateStartedToast.replace('{host}', targetHostName), '', undefined, 'check', 2.2);
      this.onDismiss();
      this.onDelegated(newFullId);
    } catch (error) {
      this.errorText = this.store.sendFailureWords(this.selectedHostId, error as Error, this.lang);
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onDismiss() });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 8 });

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'computer', iconSize: 17, tint: this.palette.ink });
          Text(sessionStrings(this.lang).delegateTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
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
          .accessibilityText(sessionStrings(this.lang).closeLabel)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 12 }) {
            // 1. Computer list
            Column({ space: 6 }) {
              Text(sessionStrings(this.lang).delegateComputerLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);

              if (this.store.hosts.length === 0) {
                Text(sessionStrings(this.lang).delegateNoOtherHost)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              } else {
                ForEach(this.store.hosts, (host: HostSummary) => {
                  Row({ space: 9 }) {
                    HostIcon({ platform: host.platform, iconSize: 16, tint: this.palette.ink2 });
                    Text(host.name)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontWeight(this.selectedHostId === host.id ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (!this.hostOnline(host.id)) {
                      Text(sessionStrings(this.lang).delegateOfflineHost)
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    } else if (this.selectedHostId === host.id) {
                      YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control });
                    }
                  }
                  .width('100%')
                  .padding({ left: 11, right: 11, top: 9, bottom: 9 })
                  .borderRadius(11)
                  .backgroundColor(this.selectedHostId === host.id ? this.palette.controlTint : this.palette.subtle)
                  .border({
                    width: this.selectedHostId === host.id ? 1 : 0.5,
                    color: this.selectedHostId === host.id ? this.palette.control : this.palette.lineSubtle,
                  })
                  .opacity(this.hostOnline(host.id) ? 1 : 0.45)
                  .onClick((): void => {
                    if (this.hostOnline(host.id)) this.selectHost(host.id);
                  });
                }, (host: HostSummary): string => host.id);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            // 2. Project picker
            if (this.projectsForSelectedHost().length > 0) {
              Column({ space: 6 }) {
                Text(sessionStrings(this.lang).delegateProjectLabel)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);

                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(this.projectsForSelectedHost().slice(0, 10), (proj: LiveProject) => {
                    Text(proj.name)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(this.sameProjectPath(this.selectedProjectPath, proj.path) ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.sameProjectPath(this.selectedProjectPath, proj.path) ? this.palette.onFill : this.palette.ink2)
                      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                      .margin({ right: 6, bottom: 6 })
                      .borderRadius(9)
                      .backgroundColor(this.sameProjectPath(this.selectedProjectPath, proj.path) ? this.palette.control : this.palette.subtle)
                      .onClick((): void => { this.selectedProjectPath = proj.path; });
                  }, (proj: LiveProject): string => proj.path);
                }
                .width('100%');
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            // 3. Agent picker
            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text(sessionStrings(this.lang).delegateAgentLabel)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                if (this.loadingAgents) {
                  TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 11 });
                }
              }

              if (this.agentsForSelectedHost().length === 0) {
                Text(sessionStrings(this.lang).delegateNoAgents)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              } else {
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(this.agentsForSelectedHost(), (ag: LiveAgent) => {
                    Text(ag.name)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(this.selectedAgentId === ag.id ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.selectedAgentId === ag.id ? this.palette.onFill : this.palette.ink2)
                      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                      .margin({ right: 6, bottom: 6 })
                      .borderRadius(9)
                      .backgroundColor(this.selectedAgentId === ag.id ? this.palette.control : this.palette.subtle)
                      .onClick((): void => { this.selectedAgentId = ag.id; });
                  }, (ag: LiveAgent): string => ag.id);
                }
                .width('100%');
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            // 4. Separate Git worktree toggle (Kettu blue)
            if (this.canUseWorktree()) {
              Row({ space: 10 }) {
                Text(sessionStrings(this.lang).delegateWorktreeLabel)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: this.useWorktree })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean): void => { this.useWorktree = isOn; });
              }
              .width('100%')
              .padding({ left: 11, right: 11, top: 8, bottom: 8 })
              .borderRadius(11)
              .backgroundColor(this.palette.subtle);
            }

            // 5. Carried context editor
            Column({ space: 6 }) {
              Text(sessionStrings(this.lang).delegateContextLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);

              TextArea({
                text: this.contextText,
                placeholder: sessionStrings(this.lang).delegateContextPlaceholder,
              })
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(11)
                .padding(10)
                .constraintSize({ minHeight: 88, maxHeight: 160 })
                .width('100%')
                .onChange((v: string): void => { this.contextText = v; });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            if (this.errorText.length > 0) {
              Text(this.errorText)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            }
          }
          .width('100%');
        }
        .constraintSize({ maxHeight: 420 })
        .scrollBar(BarState.Off);

        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            if (this.submitting) {
              TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13 });
            } else {
              YuyuIcon({ icon: 'arrow-right', iconSize: 15, tint: this.palette.primaryInk });
            }
            Text(sessionStrings(this.lang).delegateSendAction)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.primaryInk);
          }
        }
        .width('100%')
        .height(44)
        .borderRadius(13)
        .backgroundColor(this.palette.primaryBg)
        .enabled(this.canSubmit())
        .opacity(this.canSubmit() ? 1 : 0.45)
        .onClick((): void => { void this.submit(); });
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 20 + this.bottomInset })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.card)
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// ============================================================================
// 5. ForkChoiceSheet (Fork in a new worktree vs Fork in the same worktree)
// ============================================================================

@Component
export struct ForkChoiceSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop entryId: string = '';
  @Prop hasGitProject: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onForked: (newFullSessionId: string) => void = () => {};
  onDismiss: () => void = () => {};

  @State private busy: boolean = false;
  @State private errorText: string = '';

  private async runFork(mode: ForkWorktreeMode): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.errorText = '';
    try {
      const rawId = rawSessionIdOf(this.fullSessionId, this.hostId);
      const params = encodeForkSessionParams(
        rawId,
        this.entryId.length > 0 ? this.entryId : undefined,
        this.hasGitProject ? mode : undefined,
      );
      const res = await this.store.requestHost(this.hostId, 'sessions.fork', params as Object);
      const forkedRaw = extractSessionIdFromResult(res);
      if (forkedRaw.length > 0) {
        this.onDismiss();
        this.onForked(`${this.hostId}/${forkedRaw}`);
      } else {
        this.errorText = sessionStrings(this.lang).actionFailed;
      }
    } catch (error) {
      this.errorText = this.store.sendFailureWords(this.hostId, error as Error, this.lang);
    } finally {
      this.busy = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { if (!this.busy) this.onDismiss(); } });

      Column({ space: 12 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 8 });

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'git-fork', iconSize: 17, tint: this.palette.ink });
          Text(sessionStrings(this.lang).forkTitle)
            .fontSize(scaledFont(17, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (this.busy) {
            TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 14 });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.hasGitProject) {
          Row({ space: 11 }) {
            YuyuIcon({ icon: 'branch', iconSize: 18, tint: this.palette.iconInk });
            Column({ space: 2 }) {
              Text(sessionStrings(this.lang).forkInNewWorktree)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(sessionStrings(this.lang).forkNewWorktreeDesc)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
          }
          .width('100%')
          .padding(13)
          .borderRadius(13)
          .backgroundColor(this.palette.subtle)
          .opacity(this.busy ? 0.5 : 1)
          .onClick((): void => { void this.runFork('new'); });
        }

        Row({ space: 11 }) {
          YuyuIcon({ icon: 'folder', iconSize: 18, tint: this.palette.ink2 });
          Column({ space: 2 }) {
            Text(sessionStrings(this.lang).forkInSameWorktree)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(sessionStrings(this.lang).forkSameWorktreeDesc)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
        }
        .width('100%')
        .padding(13)
        .borderRadius(13)
        .backgroundColor(this.palette.subtle)
        .opacity(this.busy ? 0.5 : 1)
        .onClick((): void => { void this.runFork('same'); });

        if (this.errorText.length > 0) {
          Text(this.errorText)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        Button(sessionStrings(this.lang).cancelButton)
          .width('100%')
          .height(44)
          .borderRadius(13)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .enabled(!this.busy)
          .onClick((): void => this.onDismiss());
      }
      .width('100%')
      .padding({ left: 18, right: 18, bottom: 20 + this.bottomInset })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.card)
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// ============================================================================
// 6. RateLimitCard (above composer: red ring + auto-continue + Use a reset…)
// ============================================================================

@Component
export struct RateLimitCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop fullSessionId: string = '';
  @Prop agentId: string = '';
  @Prop agentName: string = '';
  @Prop accountLabel: string = '';
  @Prop limit: UsageLimitsWindow;
  @Prop continuesAt: number = 0;
  @Prop canSwitchAgent: boolean = true;
  @Prop backup: LimitBackupAccount | null = null;
  @Prop failure: RetryTarget | undefined = undefined;
  @Prop retrying: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSwitchAgent: () => void = () => {};
  onRetryWithBackup: (backup: LimitBackupAccount, failure?: RetryTarget) => void = () => {};
  onViewUsage: () => void = () => {};
  onContinueCancelled: () => void = () => {};

  @State private cancellingContinue: boolean = false;
  @State private confirmResetOpen: boolean = false;
  @State private spendingReset: boolean = false;
  private resetRequestIds: Map<string, string> = new Map();

  private resetRequestIdFor(creditId: string): string {
    const key = `${this.hostId}\n${this.agentId}\n${creditId}`;
    const existing = this.resetRequestIds.get(key);
    if (existing !== undefined) return existing;
    const id = util.generateRandomUUID().toLowerCase();
    this.resetRequestIds.set(key, id);
    return id;
  }

  private windowName(): string {
    return rateLimitWindowNameText(this.lang, this.limit.window, this.limit.label);
  }

  private detailText(): string {
    const now = Date.now();
    const parts: string[] = [this.accountLabel.length > 0 ? this.accountLabel : this.agentName];
    if (this.limit.resetsAt !== undefined && this.limit.resetsAt !== null && this.limit.resetsAt > now) {
      const reset = usageLimitsResetTime(this.limit.resetsAt, now, this.lang);
      parts.push(usageLimitsText(this.lang, `resets ${reset}`, `${reset} 重置`));
    }
    return parts.filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private availableResetCredit(): UsageLimitsCredit | undefined {
    const hosts: UsageLimitsHost[] = this.store.usageLimitHosts;
    const reading = usageLimitsForAgent(hosts, this.hostId, this.agentId);
    const resets = reading.agent?.resets;
    if (resets === undefined || resets === null || resets.count <= 0) return undefined;
    const now = Date.now();
    const list = resets.each ?? [];
    for (let i = 0; i < list.length; i++) {
      if ((list[i].until ?? Number.POSITIVE_INFINITY) > now) return list[i];
    }
    return undefined;
  }

  /** One button of the card stands out: the reset when the account holds one, else the retry. */
  private retryInk(): string {
    return this.availableResetCredit() === undefined ? this.palette.primaryInk : this.palette.ink;
  }

  private async cancelContinue(): Promise<void> {
    if (this.cancellingContinue) return;
    this.cancellingContinue = true;
    try {
      const rawId = rawSessionIdOf(this.fullSessionId, this.hostId);
      await this.store.requestHost(this.hostId, 'sessions.cancelContinue', encodeCancelContinueParams(rawId) as Object);
      this.onContinueCancelled();
    } catch (error) {
      showAppToast((error as Error).message, '', undefined, 'alert-circle', 2.8);
    } finally {
      this.cancellingContinue = false;
    }
  }

  private async spendReset(): Promise<void> {
    const credit = this.availableResetCredit();
    if (credit === undefined || this.spendingReset) return;
    this.spendingReset = true;
    try {
      const reqId = this.resetRequestIdFor(credit.id);
      const code = await this.store.spendUsageReset(this.hostId, this.agentId, credit.id, reqId);
      if (code === 'reset' || code === 'already_redeemed' || code === 'no_credit' || code === 'nothing_to_reset') {
        this.resetRequestIds.delete(`${this.hostId}\n${this.agentId}\n${credit.id}`);
      }
      this.confirmResetOpen = false;
      if (code === 'reset') {
        showAppToast(sessionStrings(this.lang).rateLimitResetApplied, '', undefined, 'check', 2.4);
        void this.store.refreshUsageLimit(this.hostId, this.agentId);
      } else {
        showAppToast(sessionStrings(this.lang).actionFailed, '', undefined, 'alert-circle', 2.8);
      }
    } catch (error) {
      showAppToast((error as Error).message, '', undefined, 'alert-circle', 2.8);
    } finally {
      this.spendingReset = false;
    }
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 11 }) {
        Column()
          .width(26)
          .height(26)
          .borderRadius(13)
          .border({ width: 3.5, color: this.palette.limitBad });

        Column({ space: 2 }) {
          Text(usageLimitsText(
            this.lang,
            `${this.windowName()} limit reached`,
            `${this.windowName()} 额度已用完`,
          ))
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.threadInk);
          if (this.detailText().length > 0) {
            Text(this.detailText())
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.threadMuted);
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.continuesAt > Date.now()) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'clock', iconSize: 13, tint: this.palette.ink3 });
          Text(sessionStrings(this.lang).rateLimitContinuesAt.replace('{time}', formatClockTime(this.continuesAt)))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
          Text(sessionStrings(this.lang).rateLimitDontContinue)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .opacity(this.cancellingContinue ? 0.45 : 1)
            .onClick((): void => { void this.cancelContinue(); });
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .borderRadius(10)
        .backgroundColor(this.palette.subtle);
      }

      if (this.confirmResetOpen) {
        Column({ space: 8 }) {
          Text(sessionStrings(this.lang).rateLimitUseResetConfirmTitle)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(sessionStrings(this.lang).rateLimitUseResetConfirmBody.replace('{agent}', this.agentName))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink2);
          Row({ space: 8 }) {
            Button(sessionStrings(this.lang).cancelButton)
              .layoutWeight(1)
              .height(34)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .borderRadius(9)
              .enabled(!this.spendingReset)
              .onClick((): void => { this.confirmResetOpen = false; });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.spendingReset) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12 });
                }
                Text(sessionStrings(this.lang).rateLimitUseResetConfirmAction)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .layoutWeight(1)
            .height(34)
            .borderRadius(9)
            .backgroundColor(this.palette.primaryBg)
            .enabled(!this.spendingReset)
            .onClick((): void => { void this.spendReset(); });
          }
          .width('100%');
        }
        .width('100%')
        .padding(10)
        .borderRadius(11)
        .backgroundColor(this.palette.subtle);
      } else {
        Text(limitCardNoteText(
          this.lang,
          this.canSwitchAgent,
          this.backup?.name ?? '',
          this.backup?.remainingPercent ?? null,
        ))
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.availableResetCredit() !== undefined) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.palette.primaryInk });
                Text(sessionStrings(this.lang).rateLimitUseReset)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
            .height(32)
            .padding({ left: 10, right: 10 })
            .margin({ right: 6, bottom: 4 })
            .borderRadius(9)
            .backgroundColor(this.palette.primaryBg)
            .onClick((): void => { this.confirmResetOpen = true; });
          }

          if (this.backup !== null) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.retryInk() });
                Text(noticeRetryWithBackupText(this.lang, this.backup?.name ?? ''))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.retryInk());
              }
            }
            .height(32)
            .padding({ left: 10, right: 10 })
            .margin({ right: 6, bottom: 4 })
            .borderRadius(9)
            .backgroundColor(this.availableResetCredit() === undefined ? this.palette.primaryBg : this.palette.subtle)
            .enabled(!this.retrying)
            .opacity(this.retrying ? 0.55 : 1)
            .onClick((): void => { if (this.backup !== null) this.onRetryWithBackup(this.backup, this.failure); });
          }

          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'swap', iconSize: 13, tint: this.palette.ink });
              Text(noticeSwitchAgentText(this.lang))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .height(32)
          .padding({ left: 10, right: 10 })
          .margin({ right: 6, bottom: 4 })
          .borderRadius(9)
          .backgroundColor(this.palette.subtle)
          .enabled(this.canSwitchAgent && !this.retrying)
          .opacity(this.canSwitchAgent && !this.retrying ? 1 : 0.45)
          .onClick((): void => this.onSwitchAgent());

          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'usage', iconSize: 13, tint: this.palette.ink });
              Text(noticeViewUsageText(this.lang))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
          }
          .height(32)
          .padding({ left: 10, right: 10 })
          .margin({ bottom: 4 })
          .borderRadius(9)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onViewUsage());
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 1, color: this.palette.dangerBorder })
    .alignItems(HorizontalAlign.Start);
  }
}
