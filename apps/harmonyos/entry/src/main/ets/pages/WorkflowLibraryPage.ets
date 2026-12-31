// Preserve the order supplied by the selected computer, including during search.

import {
  visibleInlineText,
  workflowAwaitsApproval,
  workflowEntryShownDescription,
  workflowEntryShownName,
} from '@yuyu/kit';
import type {
  HostSummary,
  UnreadableWorkflow,
  WorkflowEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import {
  workflowApprovalLabel,
  workflowCopy,
} from '../theme/WorkflowStrings';
import {
  noMatchingWorkflows, workflowUsage, workflowsReadFailed, workflowLimitsText,
  workflowEndingsText, unreadableWorkflowText, workflowRetryText, workflowFromMarketplace,
} from '../yuyu/YuyuWorkflowText';
import { YuyuIcon } from '../components/YuyuIcon';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { WorkflowRunSettings } from './WorkflowRunSettings';
import { WorkflowFileProblem } from './WorkflowFileProblem';

interface LibraryRow {
  entry?: WorkflowEntry;
  unreadable?: UnreadableWorkflow;
}

@Component
export struct WorkflowLibraryPage {
  @ObjectLink store: AppStore;
  @Prop initialHostId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop allowPublicMarketplace: boolean = false;
  onBack: () => void = () => {};
  onOpenMarketplace: (hostId: string) => void = () => {};
  onOpenWorkflow: (hostId: string, workflowId: string) => void = () => {};

  @State hostId: string = '';
  @State searchText: string = '';
  @State refreshing: boolean = false;
  @State retrying: UnreadableWorkflow[] = [];
  @State showAddModal: boolean = false;
  @State addMode: 'url' | 'yaml' = 'url';
  @State addUrl: string = '';
  @State addFileName: string = 'my-workflow.yaml';
  @State addYaml: string = '';
  @State adding: boolean = false;
  @State addError: string = '';

  aboutToAppear(): void {
    const online = this.store.hosts.filter((h: HostSummary): boolean => h.signal === 'connected');
    if (this.initialHostId.length > 0) {
      this.hostId = this.initialHostId;
    } else if (this.store.selectedHostId !== null && this.store.selectedHostId.length > 0) {
      this.hostId = this.store.selectedHostId;
    } else if (online.length > 0) {
      this.hostId = online[0].id;
    } else if (this.store.hosts.length > 0) {
      this.hostId = this.store.hosts[0].id;
    }
    if (this.hostId.length > 0) {
      void this.store.refreshWorkflows(this.hostId);
    }
  }

  private workflowsForHost(): LibraryRow[] {
    const all: LibraryRow[] = this.store.workflowsForHost(this.hostId).map((entry: WorkflowEntry): LibraryRow =>
      ({ entry }));
    for (const row of this.store.unreadableWorkflows) {
      if (row.hostId === this.hostId) all.splice(row.index, 0, { unreadable: row });
    }
    const q = this.searchText.trim().toLowerCase();
    if (q.length === 0) return all;
    return all.filter((row: LibraryRow): boolean => {
      const wf = row.entry;
      if (wf === undefined) return (row.unreadable?.name ?? '').toLowerCase().includes(q);
      const name = workflowEntryShownName(wf, this.lang).toLowerCase();
      const desc = (workflowEntryShownDescription(wf, this.lang) ?? '').toLowerCase();
      return name.includes(q) || desc.includes(q) || wf.id.toLowerCase().includes(q);
    });
  }

  private usage(wf: WorkflowEntry): string {
    const uses = this.store.tasks.filter(task => task.hostId === wf.hostId && task.workflowId === wf.id).length;
    return workflowUsage(this.lang, uses, wf.enabled !== false);
  }

  private readProblem(): string {
    if (!this.store.isHostConnected(this.hostId)) return workflowCopy(this.lang).offline;
    const reason = this.store.workflowsErrorByHost[this.hostId];
    if (reason) return reason;
    return this.store.workflowsLoadedByHost[this.hostId] === false ? workflowsReadFailed(this.lang) : '';
  }

  private async doRefresh(): Promise<void> {
    if (this.hostId.length === 0) return;
    this.refreshing = true;
    try {
      await this.store.refreshWorkflows(this.hostId);
    } finally {
      this.refreshing = false;
    }
  }

  private async submitAdd(): Promise<void> {
    if (this.adding || this.hostId.length === 0) return;
    this.adding = true;
    this.addError = '';
    try {
      let created: WorkflowEntry;
      if (this.addMode === 'url') {
        created = await this.store.addWorkflowUrl(this.hostId, this.addUrl.trim());
      } else {
        const fname = this.addFileName.trim().length > 0 ? this.addFileName.trim() : 'workflow.yaml';
        created = await this.store.addWorkflowFile(this.hostId, fname, this.addYaml);
      }
      this.showAddModal = false;
      this.addUrl = '';
      this.addYaml = '';
      this.onOpenWorkflow(this.hostId, created.id);
    } catch (e) {
      this.addError = (e as Error).message;
    } finally {
      this.adding = false;
    }
  }

  private canSubmitAdd(): boolean {
    if (this.adding || !this.store.isHostConnected(this.hostId)) return false;
    if (this.addMode === 'url') return this.addUrl.trim().length > 0;
    return this.addYaml.trim().length > 0;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Header bar
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(40)
          .height(40)
          .borderRadius(20)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(stringsFor(this.lang).back)
          .onClick((): void => this.onBack());

          Text(workflowCopy(this.lang).workflowsTitle)
            .fontSize(17)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .layoutWeight(1);

          if (this.hostId.length > 0 && this.store.isHostConnected(this.hostId)) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette.ink2 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(40)
            .height(40)
            .borderRadius(20)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(workflowCopy(this.lang).workflowsAdd)
            .onClick((): void => {
              this.addError = '';
              this.showAddModal = true;
            });
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        // Host switcher strip when multiple hosts exist
        if (this.store.hosts.length > 1) {
          Scroll() {
            Row({ space: 6 }) {
              ForEach(
                this.store.hosts,
                (h: HostSummary) => {
                  Text(h.name)
                    .fontSize(12.5)
                    .fontWeight(h.id === this.hostId ? 600 : 500)
                    .fontColor(h.id === this.hostId ? this.palette.onFill : this.palette.ink2)
                    .padding({ left: 11, right: 11, top: 6, bottom: 6 })
                    .borderRadius(14)
                    .backgroundColor(h.id === this.hostId ? this.palette.control : this.palette.card)
                    .border({ width: 0.5, color: h.id === this.hostId ? this.palette.control : this.palette.lineSubtle })
                    .onClick((): void => {
                      this.hostId = h.id;
                      void this.store.refreshWorkflows(h.id);
                    });
                },
                (h: HostSummary): string => h.id,
              );
            }
            .padding({ left: 16, right: 16, top: 10, bottom: 2 });
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .width('100%');
        }

        WorkflowRunSettings({
          store: this.store, hostId: this.hostId, refreshing: this.refreshing, lang: this.lang, palette: this.palette,
        });

        // Search box
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.faint });
          TextInput({ text: this.searchText, placeholder: workflowCopy(this.lang).workflowsSearchPlaceholder })
            .fontSize(14)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .onChange((val: string): void => { this.searchText = val; });
          if (this.searchText.length > 0) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(32)
            .height(32)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(workflowCopy(this.lang).close)
            .onClick((): void => { this.searchText = ''; });
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .margin({ left: 16, right: 16, top: 10, bottom: 6 })
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        Refresh({ refreshing: $$this.refreshing }) {
          Scroll() {
            Column({ space: 16 }) {
              if (this.readProblem().length > 0) {
                Column({ space: 8 }) {
                  Text(this.readProblem())
                    .fontSize(14)
                    .fontColor(this.palette.ink2)
                    .textAlign(TextAlign.Center);
                  if (this.store.isHostConnected(this.hostId)) {
                    Button(workflowCopy(this.lang).retry)
                      .enabled(!this.refreshing)
                      .fontColor(this.palette.control)
                      .backgroundColor(this.palette.controlTint)
                      .onClick((): void => { void this.doRefresh(); });
                  }
                }
                .padding(14)
                .width('100%')
                .borderRadius(12)
                .backgroundColor(this.palette.card);
              }
              if (this.workflowsForHost().length > 0) {
                ForEach(
                  this.workflowsForHost(),
                  (row: LibraryRow) => {
                    if (row.entry !== undefined) {
                      this.WorkflowTile(row.entry);
                    } else if (row.unreadable !== undefined) {
                      this.UnreadableTile(row.unreadable);
                    }
                  },
                  (row: LibraryRow): string => JSON.stringify([row, row.entry ? this.usage(row.entry) : '', this.lang]),
                );
              } else if (this.readProblem().length === 0 && !this.store.workflowsLoadedByHost[this.hostId]) {
                TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
              } else if (this.readProblem().length === 0 && this.searchText.trim().length > 0) {
                Text(noMatchingWorkflows(this.lang)).fontSize(15).fontColor(this.palette.ink2).padding(16);
              } else if (this.readProblem().length === 0) {
                Column({ space: 8 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'flowchart', iconSize: 24, tint: this.palette.ink3 });
                  }
                  .width(50)
                  .height(50)
                  .borderRadius(25)
                  .backgroundColor(this.palette.subtle);

                  Text(workflowCopy(this.lang).workflowsEmptyTitle)
                    .fontSize(16)
                    .fontWeight(600)
                    .fontColor(this.palette.ink);

                  Text(workflowCopy(this.lang).workflowsEmptyDetail)
                    .fontSize(13)
                    .lineHeight(18.5)
                    .fontColor(this.palette.ink3)
                    .textAlign(TextAlign.Center)
                    .padding({ left: 16, right: 16 });
                }
                .width('100%')
                .padding({ top: 44 })
                .alignItems(HorizontalAlign.Center);
              }
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 8, bottom: this.bottomInset + 32 })
            .alignItems(HorizontalAlign.Start);
          }
          .align(Alignment.Top)
          .width('100%')
          .height('100%')
          .scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring);
        }
        .onRefreshing((): void => { void this.doRefresh(); })
        .width('100%')
        .layoutWeight(1);
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      if (this.showAddModal) {
        this.AddWorkflowModal();
      }
    }
    .width('100%')
    .height('100%');
  }

  private async retryRow(row: UnreadableWorkflow): Promise<void> {
    const current = this.store.unreadableWorkflows.find((w: UnreadableWorkflow): boolean =>
      w.hostId === this.hostId && w.hostId === row.hostId && w.index === row.index && w.id === row.id);
    if (current === undefined || this.retrying.includes(current)) return;
    this.retrying = this.retrying.concat([current]);
    try {
      await this.store.retryWorkflow(current);
    } catch {
      // Keep the placeholder and its retry control on a failed read.
    } finally {
      this.retrying = this.retrying.filter((w: UnreadableWorkflow): boolean => w !== current);
    }
  }

  @Builder
  private UnreadableTile(row: UnreadableWorkflow) {
    if (row.fileProblems !== undefined) {
      WorkflowFileProblem({
        store: this.store, hostId: row.hostId, rowIndex: row.index, lang: this.lang, palette: this.palette,
      });
    } else {
      this.RetryTile(row);
    }
  }

  @Builder
  private RetryTile(row: UnreadableWorkflow) {
    Row({ space: 12 }) {
      Column({ space: 3 }) {
        if (row.name.length > 0) {
          Text(visibleInlineText(row.name))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        Text(unreadableWorkflowText(this.lang)).fontSize(12.5).fontColor(this.palette.danger);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (this.retrying.includes(row)) {
        TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12 });
      } else if (this.store.isHostConnected(row.hostId)) {
        Text(workflowRetryText(this.lang, row.id === undefined))
          .fontSize(14)
          .fontColor(this.palette.control)
          .padding(10)
          .onClick((): void => { void this.retryRow(row); });
      }
    }
    .width('100%')
    .padding(13)
    .borderRadius(14)
    .backgroundColor(this.palette.card);
  }

  @Builder
  private WorkflowTile(wf: WorkflowEntry) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({
          icon: workflowAwaitsApproval(wf) ? 'alert-circle' : 'flowchart',
          iconSize: 18,
          tint: workflowAwaitsApproval(wf) ? this.palette.att : this.palette.ink2,
        });
      }
      .width(36)
      .height(36)
      .borderRadius(10)
      .backgroundColor(workflowAwaitsApproval(wf) ? this.palette.attTint : this.palette.subtle);

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(workflowEntryShownName(wf, this.lang))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (workflowAwaitsApproval(wf)) {
            Text(workflowApprovalLabel(wf.approval, this.lang))
              .fontSize(11)
              .fontWeight(600)
              .fontColor(this.palette.att)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(7)
              .backgroundColor(this.palette.attTint);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if ((workflowEntryShownDescription(wf, this.lang) ?? '').length > 0) {
          Text(workflowEntryShownDescription(wf, this.lang) ?? '')
            .fontSize(12.5)
            .lineHeight(17)
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }

        if (wf.workflow !== undefined && workflowLimitsText(wf.workflow, this.lang).length > 0) {
          Text(workflowLimitsText(wf.workflow, this.lang))
            .fontSize(12.5)
            .fontColor(this.palette.ink2);
        }
        if (wf.workflow !== undefined && workflowEndingsText(wf.workflow, this.lang).length > 0) {
          Text(workflowEndingsText(wf.workflow, this.lang))
            .fontSize(12.5)
            .fontColor(this.palette.ink2);
        }
        Text(this.wfMetaLine(wf))
          .fontSize(11.5)
          .fontColor(this.palette.faint);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
    }
    .width('100%')
    .padding(13)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({
      width: workflowAwaitsApproval(wf) ? 1 : 0.75,
      color: workflowAwaitsApproval(wf) ? this.palette.attRing : this.palette.lineSubtle,
    })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.onOpenWorkflow(wf.hostId, wf.id));
  }

  private wfMetaLine(wf: WorkflowEntry): string {
    const stepCount = wf.workflow?.steps.length ?? 0;
    const parts: string[] = [];
    if (stepCount > 0) {
      parts.push(this.lang === 'zh-CN' ? `${stepCount} 个步骤` : `${stepCount} steps`);
    }
    if (wf.problems.length > 0) {
      parts.push(this.lang === 'zh-CN' ? `${wf.problems.length} 个问题` : `${wf.problems.length} problems`);
    }
    if (!workflowAwaitsApproval(wf)) {
      const usage = this.usage(wf);
      if (usage.length > 0) parts.push(usage);
      else if (parts.length === 0) parts.push(workflowApprovalLabel(wf.approval, this.lang));
    }
    return parts.join(' · ');
  }

  @Builder
  private AddWorkflowModal() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showAddModal = false; } });

      Column({ space: 12 }) {
        Row() {
          Text(workflowCopy(this.lang).cancel)
            .fontSize(14.5)
            .fontColor(this.palette.ink2)
            .onClick((): void => { this.showAddModal = false; });
          Column().layoutWeight(1);
          Text(workflowCopy(this.lang).workflowsAddTitle)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          Row({ space: 5 }) {
            if (this.adding) {
              TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12 });
            }
            Text(workflowCopy(this.lang).workflowsAddSubmit)
              .fontSize(14.5)
              .fontWeight(600)
              .fontColor(this.canSubmitAdd() ? this.palette.control : this.palette.disabled);
          }
          .onClick((): void => { void this.submitAdd(); });
        }
        .width('100%');

        if (this.allowPublicMarketplace && this.store.isHostConnected(this.hostId)) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'marketplace', iconSize: 17, tint: this.palette.iconInk });
            Text(workflowFromMarketplace(this.lang))
              .layoutWeight(1).fontSize(14).fontWeight(500).fontColor(this.palette.ink);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
          }
          .width('100%').constraintSize({ minHeight: 44 })
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .borderRadius(12).backgroundColor(this.palette.card)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(workflowFromMarketplace(this.lang))
          .enabled(!this.adding)
          .onClick((): void => {
            if (!this.showAddModal || this.adding || !this.allowPublicMarketplace ||
              !this.store.isHostConnected(this.hostId)) return;
            this.showAddModal = false;
            this.onOpenMarketplace(this.hostId);
          });
        }

        // URL vs YAML segmented switch
        Row({ space: 4 }) {
          Text(workflowCopy(this.lang).workflowsAddUrlTab)
            .fontSize(13)
            .fontWeight(this.addMode === 'url' ? 600 : 500)
            .fontColor(this.addMode === 'url' ? this.palette.ink : this.palette.ink3)
            .textAlign(TextAlign.Center)
            .padding({ top: 7, bottom: 7 })
            .borderRadius(9)
            .backgroundColor(this.addMode === 'url' ? this.palette.card : Color.Transparent)
            .layoutWeight(1)
            .onClick((): void => { this.addMode = 'url'; });

          Text(workflowCopy(this.lang).workflowsAddYamlTab)
            .fontSize(13)
            .fontWeight(this.addMode === 'yaml' ? 600 : 500)
            .fontColor(this.addMode === 'yaml' ? this.palette.ink : this.palette.ink3)
            .textAlign(TextAlign.Center)
            .padding({ top: 7, bottom: 7 })
            .borderRadius(9)
            .backgroundColor(this.addMode === 'yaml' ? this.palette.card : Color.Transparent)
            .layoutWeight(1)
            .onClick((): void => { this.addMode = 'yaml'; });
        }
        .width('100%')
        .padding(3)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

        if (this.addError.length > 0) {
          Text(this.addError)
            .fontSize(12.5)
            .fontColor(this.palette.danger);
        }

        if (this.addMode === 'url') {
          TextInput({ text: this.addUrl, placeholder: workflowCopy(this.lang).workflowsUrlPlaceholder })
            .fontSize(14)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .onChange((val: string): void => { this.addUrl = val; });
        } else {
          TextInput({ text: this.addFileName, placeholder: workflowCopy(this.lang).workflowsFileNamePlaceholder })
            .fontSize(14)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .onChange((val: string): void => { this.addFileName = val; });

          TextArea({ text: this.addYaml, placeholder: workflowCopy(this.lang).workflowsYamlPlaceholder })
            .fontSize(12.5)
            .fontFamily('monospace')
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .height(170)
            .padding(12)
            .onChange((val: string): void => { this.addYaml = val; });
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%');
  }
}
