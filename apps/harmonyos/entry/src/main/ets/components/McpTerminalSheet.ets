// MCP Terminal & Desktop Apps Sync sheet (1:1 port of Kettu for iOS McpTerminal.swift).
// Supports Turn On (plan + file diff preview), Turn Off (restore plan), Drift Resolution, and Backups Restore.

import { pasteboard } from '@kit.BasicServicesKit';
import {
  areMcpDriftsDecided,
  firstMcpDriftChoices,
  isMcpDriftReadable,
  mcpSpecCommandLine,
  mcpTerminalSwitchDisabled,
  terminalTargetDisplayName,
} from '@yuyu/kit';
import type {
  McpDriftChoice,
  McpLibraryServer,
  McpTerminalBackup,
  McpTerminalDrift,
  McpTerminalFileChange,
  McpTerminalOffPlan,
  McpTerminalPlan,
  McpTerminalPlanEntry,
  McpTerminalPlanImport,
  McpTerminalRow,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyServiceErrorWords } from '../state/ErrorWords';
import { mcpStrings, McpStrings } from '../theme/McpStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { MarketRadioDot } from './MarketplaceTiles';
import { TurnDots } from './TurnDots';
import { mcpBackupSummaryText } from '../yuyu/YuyuServerCopy';

export type McpTerminalSheetMode = 'manage' | 'on' | 'off' | 'drift' | 'restore';

function copyTerminalPath(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Best-effort clipboard write.
  }
}

@Component
export struct McpTerminalSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop target: string = '';
  @Prop mode: McpTerminalSheetMode = 'manage';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private activeMode: McpTerminalSheetMode = 'manage';
  @State private activeTarget: string = '';
  @State private loading: boolean = true;
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  @State private rows: McpTerminalRow[] = [];
  @State private onPlan: McpTerminalPlan | null = null;
  @State private offPlan: McpTerminalOffPlan | null = null;
  @State private drifts: McpTerminalDrift[] = [];
  @State private driftChoices: McpDriftChoice[] = [];
  /** The file the entries are in, and Kettu's side of each; both only shown. */
  @State private driftFile: string = '';
  @State private kettuServers: McpLibraryServer[] = [];
  @State private backups: McpTerminalBackup[] = [];
  onChanged: () => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.activeMode = this.mode;
    this.activeTarget = this.target;
    void this.load();
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private isSubViewFromManage(): boolean {
    return this.mode === 'manage' && this.activeMode !== 'manage';
  }

  private titleText(): string {
    if (this.activeMode === 'manage') return this.ms().terminalSyncTitle;
    const name = terminalTargetDisplayName(this.activeTarget);
    if (this.activeMode === 'off') return this.ms().terminalOffTitle.replace('{name}', name);
    if (this.activeMode === 'drift') return this.ms().terminalDriftTitle.replace('{name}', name);
    if (this.activeMode === 'restore') return this.ms().terminalRestoreTitle.replace('{name}', name);
    return this.ms().terminalOnTitle.replace('{name}', name);
  }

  private openTargetMode(target: string, nextMode: 'on' | 'off' | 'drift' | 'restore'): void {
    this.activeTarget = target;
    this.activeMode = nextMode;
    this.onPlan = null;
    this.offPlan = null;
    this.drifts = [];
    this.driftChoices = [];
    this.backups = [];
    void this.load();
  }

  private backToManage(): void {
    this.activeMode = 'manage';
    this.activeTarget = '';
    this.errorText = '';
    void this.load();
  }

  private finishSubAction(): void {
    this.onChanged();
    if (this.mode === 'manage') {
      this.backToManage();
    } else {
      this.onClose();
    }
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      if (this.activeMode === 'manage') {
        this.rows = await this.store.fetchMcpTerminalRows(this.hostId);
      } else if (this.activeMode === 'on') {
        this.onPlan = await this.store.fetchMcpTerminalPlan(this.hostId, this.activeTarget);
      } else if (this.activeMode === 'off') {
        this.offPlan = await this.store.fetchMcpTerminalOffPlan(this.hostId, this.activeTarget);
      } else if (this.activeMode === 'drift') {
        const list = await this.store.fetchMcpTerminalDrift(this.hostId, this.activeTarget);
        try {
          const rows = await this.store.fetchMcpTerminalRows(this.hostId);
          this.driftFile = rows.find((row: McpTerminalRow): boolean => row.target === this.activeTarget)?.file ?? '';
          this.kettuServers = await this.store.fetchMcpLibraryServers(this.hostId);
        } catch {
          // The choice is there without them.
        }
        this.driftChoices = firstMcpDriftChoices(list);
        this.drifts = list;
      } else {
        this.backups = await this.store.fetchMcpTerminalBackups(this.hostId, this.activeTarget);
      }
    } catch (err) {
      this.errorText = friendlyServiceErrorWords(err, this.lang, 'mcp');
    } finally {
      this.loading = false;
    }
  }

  /** Undefined while nothing is picked, for an entry that cannot be read. */
  private choiceFor(name: string): 'file' | 'kettu' | undefined {
    return this.driftChoices.find((c: McpDriftChoice): boolean => c.name === name)?.choice;
  }

  private setChoice(name: string, choice: 'file' | 'kettu'): void {
    const picked: McpDriftChoice = { name, choice };
    this.driftChoices = this.driftChoices.filter((c: McpDriftChoice): boolean => c.name !== name).concat([picked]);
  }

  private fileSide(d: McpTerminalDrift): string {
    const name = terminalTargetDisplayName(this.activeTarget);
    if (d.kind === 'removed') {
      const gone = this.activeTarget.startsWith('app:') ? this.ms().terminalDriftAppGone : this.ms().terminalDriftTerminalGone;
      return gone.replace('{name}', name);
    }
    if (!isMcpDriftReadable(d)) return this.ms().terminalDriftUnreadable;
    const command = d.keys ? `${d.command} · ${this.ms().terminalDriftHasKey}` : `${d.command}`;
    return `${command}\n${this.ms().terminalDriftFileRuns.replace('{name}', name)}`;
  }

  private kettuSide(d: McpTerminalDrift): string {
    const server = this.kettuServers.find((s: McpLibraryServer): boolean => s.name === d.name);
    const command = server === undefined ? '' : mcpSpecCommandLine(server.spec);
    const words = this.ms().terminalDriftThroughKettu.replace('{name}', terminalTargetDisplayName(this.activeTarget));
    return command.length > 0 ? `${command}\n${words}` : words;
  }

  private async applyOn(): Promise<void> {
    if (this.submitting || this.onPlan === null) return;
    this.submitting = true;
    this.errorText = '';
    try {
      await this.store.mcpTerminalOn(this.hostId, this.activeTarget, this.onPlan.id);
      this.finishSubAction();
    } catch (err) {
      this.errorText = friendlyServiceErrorWords(err, this.lang, 'mcp');
    } finally {
      this.submitting = false;
    }
  }

  private async applyOff(): Promise<void> {
    if (this.submitting) return;
    this.submitting = true;
    this.errorText = '';
    try {
      await this.store.mcpTerminalOff(this.hostId, this.activeTarget);
      this.finishSubAction();
    } catch (err) {
      this.errorText = friendlyServiceErrorWords(err, this.lang, 'mcp');
    } finally {
      this.submitting = false;
    }
  }

  private async applyDrift(): Promise<void> {
    if (this.submitting || !areMcpDriftsDecided(this.drifts, this.driftChoices)) return;
    this.submitting = true;
    this.errorText = '';
    try {
      const choices: Record<string, 'file' | 'kettu'> = {};
      for (let i = 0; i < this.driftChoices.length; i++) {
        choices[this.driftChoices[i].name] = this.driftChoices[i].choice;
      }
      await this.store.resolveMcpTerminalDrift(this.hostId, this.activeTarget, choices);
      this.finishSubAction();
    } catch (err) {
      this.errorText = friendlyServiceErrorWords(err, this.lang, 'mcp');
    } finally {
      this.submitting = false;
    }
  }

  private async restoreBackup(backupId: string): Promise<void> {
    if (this.submitting) return;
    this.submitting = true;
    this.errorText = '';
    try {
      await this.store.restoreMcpTerminalBackup(this.hostId, this.activeTarget, backupId);
      this.finishSubAction();
    } catch (err) {
      this.errorText = friendlyServiceErrorWords(err, this.lang, 'mcp');
    } finally {
      this.submitting = false;
    }
  }

  private rowMetaText(row: McpTerminalRow): string {
    if (row.unsupported !== undefined && row.unsupported.length > 0) return row.unsupported;
    if (row.error !== undefined && row.error.length > 0) return row.error;
    const parts: string[] = [];
    if (row.own > 0) parts.push(this.ms().terminalOwnCount.replace('{n}', String(row.own)));
    if (row.shared.length > 0) parts.push(this.ms().terminalSharedCount.replace('{n}', String(row.shared.length)));
    if (row.file.length > 0) parts.push(row.file);
    return parts.join(' · ');
  }

  private activeTerminalCount(): number {
    let count = 0;
    for (let i = 0; i < this.rows.length; i++) {
      if (this.rows[i].on) count++;
    }
    return count;
  }

  /** What the file has now and what Kettu would put back, one of them picked. */
  @Builder
  private DriftCard(d: McpTerminalDrift) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(d.name)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Text(d.kind === 'removed' ? this.ms().terminalDriftRemoved : this.ms().terminalDriftChanged)
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontColor(this.palette.warning)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(6)
          .backgroundColor(this.palette.warningTint);
      }
      .width('100%');
      this.DriftSide(d, 'file', d.kind === 'removed' ? this.ms().terminalDriftLeaveOut : this.ms().terminalDriftKeepFile,
        this.fileSide(d));
      this.DriftSide(d, 'kettu', this.ms().terminalDriftUseKettu, this.kettuSide(d));
    }
    .width('100%')
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private DriftSide(d: McpTerminalDrift, choice: 'file' | 'kettu', title: string, about: string) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(title)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(about)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .wordBreak(WordBreak.BREAK_WORD);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      MarketRadioDot({ selected: this.choiceFor(d.name) === choice, palette: this.palette });
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ top: 6, bottom: 6 })
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.RADIO)
    .accessibilitySelected(this.choiceFor(d.name) === choice)
    .onClick((): void => this.setChoice(d.name, choice));
  }

  @Builder
  private ManageBody() {
    Column({ space: 10 }) {
      Text(this.ms().terminalSyncSubtitle)
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .width('100%')
        .padding({ bottom: 2 });

      if (this.rows.length > 0) {
        Text(this.ms().terminalSummaryCount
          .replace('{active}', String(this.activeTerminalCount()))
          .replace('{total}', String(this.rows.length)))
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .width('100%')
          .padding({ left: 2, bottom: 2 });
      }

      if (this.rows.length === 0) {
        Text(this.ms().terminalManageEmpty)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ top: 24, bottom: 24 })
          .width('100%')
          .textAlign(TextAlign.Center);
      } else {
        ForEach(this.rows, (row: McpTerminalRow) => {
          Column({ space: 8 }) {
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(terminalTargetDisplayName(row.target))
                  .fontSize(scaledFont(14.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                if (this.rowMetaText(row).length > 0) {
                  Text(this.rowMetaText(row))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(row.error !== undefined && row.error.length > 0 ? this.palette.danger : this.palette.ink3)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                if (row.backedUpAt !== undefined && row.backedUpAt > 0) {
                  Text(this.ms().terminalBackedUpAt.replace('{time}', this.formatTimestamp(row.backedUpAt)))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                if (row.changed > 0) {
                  Text(this.ms().terminalDriftCount.replace('{n}', String(row.changed)))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              Toggle({ type: ToggleType.Switch, isOn: row.on })
                .selectedColor(this.palette.switchOn)
                .enabled(!mcpTerminalSwitchDisabled(row))
                .onChange((isOn: boolean): void => {
                  if (isOn !== row.on) {
                    this.openTargetMode(row.target, isOn ? 'on' : 'off');
                  }
                });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            if (row.changed > 0 || row.backedUpAt !== undefined || row.on || row.file.length > 0) {
              Row({ space: 8 }) {
                if (row.changed > 0) {
                  Button(this.ms().terminalResolveAction)
                    .type(ButtonType.Capsule)
                    .height(30)
                    .padding({ left: 12, right: 12 })
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.controlTint)
                    .onClick((): void => {
                      this.openTargetMode(row.target, 'drift');
                    });
                }
                if (row.backedUpAt !== undefined || row.on) {
                  Button(this.ms().terminalBackupsAction)
                    .type(ButtonType.Capsule)
                    .height(30)
                    .padding({ left: 12, right: 12 })
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .backgroundColor(this.palette.subtle)
                    .onClick((): void => {
                      this.openTargetMode(row.target, 'restore');
                    });
                }
                if (row.file.length > 0) {
                  Button(this.ms().terminalCopyPath)
                    .type(ButtonType.Capsule)
                    .height(30)
                    .padding({ left: 12, right: 12 })
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink2)
                    .backgroundColor(this.palette.subtle)
                    .onClick((): void => {
                      copyTerminalPath(row.file);
                      this.store.showToast(this.ms().copied);
                    });
                }
              }
              .width('100%');
            }
          }
          .width('100%')
          .padding(12)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });
        }, (row: McpTerminalRow): string => `${row.target}:${row.on}:${row.changed}:${row.backedUpAt ?? 0}`);
      }
    }
    .width('100%');
  }

  private formatTimestamp(ms: number): string {
    const d = new Date(ms);
    const pad = (n: number): string => (n < 10 ? `0${n}` : String(n));
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  @Builder
  private OnBody(plan: McpTerminalPlan) {
    Column({ space: 12 }) {
      if (plan.imports.length > 0) {
        Column({ space: 6 }) {
          Text(this.ms().terminalImportsHeading)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink3);
          ForEach(plan.imports, (item: McpTerminalPlanImport) => {
            Column({ space: 2 }) {
              Text(item.name)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(item.command)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink3)
                .maxLines(2);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(10)
            .borderRadius(10)
            .backgroundColor(this.palette.card);
          }, (item: McpTerminalPlanImport): string => `${item.name}:${item.command}`);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      if (plan.entries.length > 0) {
        Column({ space: 6 }) {
          Text(this.ms().terminalEntriesHeading)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink3);
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(plan.entries, (e: McpTerminalPlanEntry) => {
              Text(e.name)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);
            }, (e: McpTerminalPlanEntry): string => `${e.name}:${e.replaces}`);
          }
          .width('100%');
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      ForEach(plan.files, (file: McpTerminalFileChange) => {
        Column({ space: 6 }) {
          Text(file.path)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          if (file.before.length > 0) {
            Text(`${this.ms().terminalDiffBefore}\n${file.before}`)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.danger)
              .padding(8)
              .borderRadius(8)
              .backgroundColor(this.palette.dangerTint)
              .width('100%')
              .maxLines(10);
          }
          if (file.after.length > 0) {
            Text(`${this.ms().terminalDiffAfter}\n${file.after}`)
              .fontSize(scaledFont(11, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.success)
              .padding(8)
              .borderRadius(8)
              .backgroundColor(this.palette.successTint)
              .width('100%')
              .maxLines(10);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });
      }, (file: McpTerminalFileChange): string => file.path);
    }
    .width('100%');
  }

  @Builder
  private OffBody(plan: McpTerminalOffPlan) {
    Column({ space: 12 }) {
      if (plan.back.length > 0) {
        Column({ space: 6 }) {
          Text(this.ms().terminalBackHeading)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink3);
          ForEach(plan.back, (item: McpTerminalPlanImport) => {
            Text(`${item.name} · ${item.command}`)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .padding(10)
              .borderRadius(10)
              .backgroundColor(this.palette.card)
              .width('100%');
          }, (item: McpTerminalPlanImport): string => `${item.name}:${item.command}`);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }

      if (plan.removed.length > 0) {
        Column({ space: 6 }) {
          Text(this.ms().terminalRemovedHeading)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink3);
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(plan.removed, (name: string) => {
              Text(name)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.danger)
                .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.dangerTint);
            }, (name: string): string => name);
          }
          .width('100%');
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%');
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        if (this.isSubViewFromManage()) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'back', iconSize: 16, tint: this.palette.ink });
          }
          .width(34)
          .height(34)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.backToManage());
        }
        Text(this.titleText())
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 16, bottom: 12 })
      .alignItems(VerticalAlign.Center);

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 8 });
      }

      if (this.loading) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 10 }) {
            if (this.activeMode === 'manage') {
              this.ManageBody();
            } else if (this.activeMode === 'on' && this.onPlan !== null) {
              this.OnBody(this.onPlan);
            } else if (this.activeMode === 'off' && this.offPlan !== null) {
              this.OffBody(this.offPlan);
            } else if (this.activeMode === 'drift') {
              if (this.driftFile.length > 0 && this.drifts.length > 0) {
                Text(this.ms().terminalDriftIntro.replace('{file}', this.driftFile))
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .width('100%');
              }
              ForEach(this.drifts, (d: McpTerminalDrift) => {
                this.DriftCard(d);
              }, (d: McpTerminalDrift): string => `${d.name}:${this.choiceFor(d.name)}`);
              if (this.drifts.length > 0) {
                Text(this.ms().terminalDriftBackup)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }
            } else if (this.activeMode === 'restore') {
              if (this.backups.length === 0) {
                Text(this.ms().terminalNoBackups)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .padding({ top: 24 })
                  .width('100%')
                  .textAlign(TextAlign.Center);
              } else {
                ForEach(this.backups, (b: McpTerminalBackup) => {
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text(this.formatTimestamp(b.at))
                        .fontSize(scaledFont(14, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(mcpBackupSummaryText(b.reason, b.servers, this.lang))
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    Button(this.ms().terminalRestoreAction)
                      .height(34)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontColor(this.palette.primaryInk)
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(9)
                      .enabled(!this.submitting)
                      .onClick((): void => { void this.restoreBackup(b.id); });
                  }
                  .width('100%')
                  .padding(12)
                  .borderRadius(12)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line });
                }, (b: McpTerminalBackup): string => b.id);
              }
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 16 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      }

      Divider().color(this.palette.line).strokeWidth(0.5);
      Row({ space: 10 }) {
        Button(this.isSubViewFromManage() ? this.ms().terminalManageBack : this.ms().close)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => {
            if (this.isSubViewFromManage()) {
              this.backToManage();
            } else {
              this.onClose();
            }
          });

        if (this.activeMode === 'on') {
          Button(this.ms().terminalOnAction)
            .layoutWeight(1)
            .height(42)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(12)
            .enabled(!this.loading && !this.submitting && this.onPlan !== null)
            .onClick((): void => { void this.applyOn(); });
        } else if (this.activeMode === 'off') {
          Button(this.ms().terminalOffAction)
            .layoutWeight(1)
            .height(42)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .backgroundColor(this.palette.dangerTint)
            .borderRadius(12)
            .enabled(!this.loading && !this.submitting)
            .onClick((): void => { void this.applyOff(); });
        } else if (this.activeMode === 'drift') {
          Button(this.ms().terminalDriftApply)
            .layoutWeight(1)
            .height(42)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(12)
            .enabled(!this.loading && !this.submitting && areMcpDriftsDecided(this.drifts, this.driftChoices))
            .onClick((): void => { void this.applyDrift(); });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
