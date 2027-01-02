// Sheets launched from Installed space:
// 1. MarketplaceImportAllSheet: unified external MCP + external Skills importer
// 2. MarketplaceAddGitHubSheet: add a Skill, Plugin (with inspect consent), or Workflow from a GitHub URL
// 3. MarketplaceAddFolderSheet: pick a folder on the host via HostFolderBrowser to add a skill, plugin, workflow or .mcpb bundle
// 4. MarketplaceBuiltInSheet: view Kettu's built-in MCP server & toggle kettu-* built-in skills

import { PluginRiskLabel } from './PluginRiskLabel';
import { marketControls } from '../yuyu/YuyuMarketText';
import {
  displayBuiltinSkillName,
  formatMemoryLayerList,
  groupPluginAllowances,
  hostFolderJoin,
  hostFolderListing,
  isHostVersionKnownOlderThan,
  listPluginPermissions,
  orderedContents,
  pickMemoryBackendText,
} from '@yuyu/kit';
import type {
  BundleInputField,
  InspectedPluginNamedItem,
  InspectedPluginPlan,
  McpDiscoveryRowFull,
  McpImportChoice,
  McpLibraryServer,
  ParsedBuiltinSkillInfo,
  ParsedBundlePlan,
  ParsedExternalSkill,
  PluginAllowanceRow,
  PluginPermission,
} from '@yuyu/kit';
import { McpImportSheet, mcpImportChoices, mcpImportDrafts, mcpImportHint } from './McpImportSheet';
import type { ImportSourceOption, McpImportDraft } from './McpImportSheet';
import { HostFolderBrowser } from './HostFolderBrowser';
import { YuyuIcon } from './YuyuIcon';
import { MarketItemTile, MarketRadioDot } from './MarketplaceTiles';
import { TurnDots } from './TurnDots';
import type { AppStore } from '../state/AppStore';
import { showAppAlert } from '../state/AppAlert';
import { HostCallError } from '../state/HostSessions';
import { mcpInstallServers } from '../state/McpProtocol';
import type { McpInstallChange } from '../state/McpProtocol';
import { formatRpcFailure } from '../yuyu/YuyuServerCopy';
import { PluginInstallBatch, PluginTarget, needsInstallCheck, pendingTargets, pluginInstallLabel, replacementVersion } from '../state/PluginInstallBatch';
import { PluginInstallTargets } from './PluginInstallTargets';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import {
  customizeMcpImport,
  yuyuPluginAllowsFrom,
  yuyuPluginAllowsHeading,
  yuyuPluginAllowsUnknown,
  yuyuPluginHighRisk,
  yuyuPluginNativeHeading,
  yuyuPluginNativeNote,
} from '../yuyu/YuyuMarketText';

type AddGitHubKind = 'skill' | 'plugin' | 'workflow';
type AddFolderKind = 'skill' | 'plugin' | 'bundle' | 'workflow';

interface FolderEntry {
  name: string;
  kind: string;
}

interface FolderContents {
  folder: string;
  entries: FolderEntry[];
  error?: string;
}

interface WorkflowSourceFile {
  path: string;
  name: string;
}

interface WorkflowContents {
  kind: string;
  path: string;
  text?: string;
}

interface FolderQuery {
  path: string;
  asText?: boolean;
}

interface FolderListDirQuery {
  path: string;
  includeHidden: boolean;
  limit: number;
}

interface FolderListDirEntry {
  name?: string;
  path?: string;
  kind?: string;
  targetKind?: string;
}

interface FolderListDirContents {
  path?: string;
  entries?: FolderListDirEntry[];
  truncated?: boolean;
}

interface WorkflowFolderScan {
  files: WorkflowSourceFile[];
  truncated: boolean;
}

const WORKFLOW_LIST_DIR_LIMIT = 5000;

function isUnsupportedListDir(error: Error): boolean {
  return error instanceof HostCallError && (error.code === 'unknown_method' || error.code === 'method_not_found');
}

type SkillImportChoice = 'skip' | 'replace' | 'rename';

interface SkillImportReply {
  status: string;
  existing?: SkillImportExisting;
}

interface SkillImportExisting {
  name: string;
}

interface SkillImportDraftRow {
  id: string;
  name: string;
  path: string;
  agentId: string;
  description: string;
  selected: boolean;
}

function setMapString(src: Record<string, string>, key: string, value: string): Record<string, string> {
  const next: Record<string, string> = {};
  const keys = Object.keys(src);
  for (let i = 0; i < keys.length; i++) {
    next[keys[i]] = src[keys[i]];
  }
  next[key] = value;
  return next;
}

// ============================================================================
// 1. Unified Import Sheet (external MCP servers + external Skills)
// ============================================================================

@Component
export struct MarketplaceImportAllSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop @Watch('refreshMcpRows') mcpRows: McpDiscoveryRowFull[] = [];
  @Prop externalSkills: ParsedExternalSkill[] = [];
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onImported: () => void = () => {};
  onClose: () => void = () => {};

  @State private customizeHost: string = '';
  @State private mcpDrafts: McpImportDraft[] = [];
  @State private skillDrafts: SkillImportDraftRow[] = [];
  @State private submitting: boolean = false;
  @State private errorText: string = '';

  @State private conflictName: string = '';
  @State private conflictPath: string = '';
  @State private choice: SkillImportChoice = 'skip';
  private resolveChoice?: (choice: SkillImportChoice) => void;
  private closed: boolean = false;

  aboutToAppear(): void {
    this.closed = false;
    this.mcpDrafts = mcpImportDrafts(this.mcpRows);

    const nextSkills: SkillImportDraftRow[] = [];
    for (let i = 0; i < this.externalSkills.length; i++) {
      const sk = this.externalSkills[i];
      nextSkills.push({
        id: sk.id,
        name: sk.name,
        path: sk.path,
        agentId: sk.agentId,
        description: sk.description,
        selected: true,
      });
    }
    this.skillDrafts = nextSkills;
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.answerConflict();
  }

  private closeImport(): void {
    if (this.closed) return;
    this.closed = true;
    this.answerConflict();
    this.onClose();
  }

  private chooseConflict(name: string, path: string): Promise<SkillImportChoice> {
    this.choice = 'skip';
    this.conflictName = name;
    this.conflictPath = path;
    return new Promise<SkillImportChoice>((resolve): void => {
      this.resolveChoice = resolve;
    });
  }

  private answerConflict(): void {
    const resolve = this.resolveChoice;
    if (resolve === undefined) return;
    this.resolveChoice = undefined;
    this.conflictName = '';
    resolve(this.closed ? 'skip' : this.choice);
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private totalSelected(): number {
    let n = 0;
    for (let i = 0; i < this.mcpDrafts.length; i++) {
      if (this.mcpDrafts[i].selected) n++;
    }
    for (let i = 0; i < this.skillDrafts.length; i++) {
      if (this.skillDrafts[i].selected) n++;
    }
    return n;
  }

  private refreshMcpRows(): void {
    this.mcpDrafts = mcpImportDrafts(this.mcpRows, this.mcpDrafts);
  }

  private quickChoices(): McpImportChoice[] | undefined {
    if (this.closed || this.submitting || this.totalSelected() === 0) return undefined;
    return mcpImportChoices(this.mcpRows, this.mcpDrafts, true);
  }

  private canSubmit(): boolean {
    return this.quickChoices() !== undefined;
  }

  private toggleMcp(index: number, id: string): void {
    const cur = this.mcpDrafts[index];
    if (!cur || cur.row.id !== id) return;
    const next = this.mcpDrafts.slice();
    next[index] = {
      row: cur.row,
      selected: !cur.selected,
      name: cur.name,
      source: cur.source ?? cur.row.preferred,
      another: cur.another,
    };
    this.mcpDrafts = next;
  }

  private sourceLabels(item: McpImportDraft): string {
    return item.row.options.map((option: ImportSourceOption): string => option.label).join(' · ');
  }

  private toggleSkill(index: number): void {
    if (index < 0 || index >= this.skillDrafts.length) return;
    const cur = this.skillDrafts[index];
    const next = this.skillDrafts.slice();
    next[index] = {
      id: cur.id,
      name: cur.name,
      path: cur.path,
      agentId: cur.agentId,
      description: cur.description,
      selected: !cur.selected,
    };
    this.skillDrafts = next;
  }

  private async submitImportAll(): Promise<void> {
    const mcpChoices = this.quickChoices();
    if (mcpChoices === undefined) return;
    this.submitting = true;
    this.errorText = '';
    let importedCount = 0;
    const hostId = this.hostId;
    try {
      const valid = this.store.hostWriteGuard(hostId);
      const current = (): boolean => !this.closed && hostId === this.hostId && valid();
      if (mcpChoices.length > 0 && current()) {
        await this.store.importMcp(hostId, mcpChoices);
        importedCount += mcpChoices.length;
        for (let i = 0; i < this.mcpDrafts.length; i++) {
          const draft = this.mcpDrafts[i];
          if (draft.selected && mcpChoices.some((choice: McpImportChoice): boolean => choice.id === draft.row.id)) {
            this.toggleMcp(i, draft.row.id);
          }
        }
      }
      for (let i = 0; i < this.skillDrafts.length && current(); i++) {
        const sk = this.skillDrafts[i];
        if (!sk.selected) continue;
        // A check also imports a skill when the name is free.
        let reply = await this.store.importExternalSkill(hostId, sk.path, 'all', 'check') as SkillImportReply | null;
        if (reply?.status === 'conflict') {
          if (!current()) break;
          const choice = await this.chooseConflict(reply.existing?.name || sk.name || sk.path, sk.path);
          if (!current()) break;
          if (choice === 'skip') {
            this.toggleSkill(i);
            continue;
          }
          reply = await this.store.importExternalSkill(hostId, sk.path, 'all', choice) as SkillImportReply | null;
        }
        if (reply?.status !== 'imported') {
          this.errorText = this.strings.language === 'zh-CN'
            ? '电脑没有确认导入，请先查看已安装的技能。'
            : 'The computer did not confirm the import. Check your installed skills first.';
          break;
        }
        importedCount++;
        this.toggleSkill(i);
      }
    } catch {
      this.errorText = yuyuUiCopy(this.strings.language).importFailed;
    } finally {
      this.submitting = false;
      if (importedCount > 0) this.onImported();
      if (importedCount > 0 || this.closed || !this.errorText) {
        this.store.showToast(this.ms().importAllDoneToast.replace('{n}', String(importedCount)));
      }
      if (!this.errorText) this.closeImport();
    }
  }

  @Builder
  private ConflictChoice(value: SkillImportChoice, label: string) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(value === 'replace' ? this.palette.danger : this.palette.ink)
        .layoutWeight(1);
      MarketRadioDot({ selected: this.choice === value, palette: this.palette });
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .onClick((): void => { this.choice = value; });
  }

  @Builder
  private SkillConflict() {
    Scroll() {
      Column({ space: 8 }) {
        Text(this.strings.language === 'zh-CN'
          ? `已有同名技能「${this.conflictName}」。替换会覆盖已有的修改。`
          : `A skill named “${this.conflictName}” already exists. Replacing it overwrites your changes.`)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink);
        Text(this.conflictPath)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        this.ConflictChoice('skip', this.strings.language === 'zh-CN' ? '跳过' : 'Skip');
        this.ConflictChoice('rename', this.strings.language === 'zh-CN' ? '两份都留' : 'Keep both');
        this.ConflictChoice('replace', this.ms().themeConflictReplace);
      }
      .alignItems(HorizontalAlign.Start)
      .padding(20)
      .width('100%');
    }
    .layoutWeight(1);
  }

  build() {
    if (this.customizeHost.length > 0 && this.customizeHost === this.hostId) {
      McpImportSheet({
        store: this.store,
        hostId: this.hostId,
        rows: this.mcpRows,
        initialDrafts: this.mcpDrafts,
        palette: this.palette,
        lang: this.strings.language,
        textSizeIndex: this.textSizeIndex,
        onImported: (): void => this.onImported(),
        onClose: (): void => this.onClose(),
      });
    } else {
      this.ImportChoices();
    }
  }

  @Builder
  private ImportChoices() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.ms().importAllTitle)
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink);
          Text(this.ms().importAllSubtitle.replace('{host}', this.hostName))
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.closeImport());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 })
      .alignItems(VerticalAlign.Top);

      if (this.errorText.length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.danger });
          Text(this.errorText)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.danger)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(12)
        .borderRadius(14)
        .backgroundColor(this.palette.dangerTint)
        .margin({ left: 16, right: 16, bottom: 8 });
      }

      if (this.conflictName.length > 0) {
        this.SkillConflict();
      } else if (this.mcpDrafts.length === 0 && this.skillDrafts.length === 0) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 28, tint: this.palette.success });
          Text(this.ms().importAllEmpty.replace('{host}', this.hostName))
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.Center);
        }
        .width('100%')
        .padding({ left: 24, right: 24, top: 56 })
        .alignItems(HorizontalAlign.Center)
        .layoutWeight(1);
      } else {
        Scroll() {
          Column({ space: 16 }) {
            if (this.mcpDrafts.length > 0) {
              Column({ space: 6 }) {
                Text(`${this.ms().importAllMcpGroup} (${this.mcpDrafts.length})`)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Button(customizeMcpImport(this.strings.language))
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .enabled(!this.submitting)
                  .onClick((): void => { this.customizeHost = this.hostId; });

                Column({ space: 0 }) {
                  ForEach(this.mcpDrafts, (item: McpImportDraft, idx: number) => {
                    if (idx > 0) {
                      Column()
                        .width('100%')
                        .height(0.5)
                        .backgroundColor(this.palette.lineSubtle)
                        .margin({ left: 52 });
                    }
                    Row({ space: 12 }) {
                      Stack({ alignContent: Alignment.Center }) {
                        if (item.selected) {
                          YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
                        }
                      }
                      .width(20)
                      .height(20)
                      .borderRadius(6)
                      .backgroundColor(item.selected ? this.palette.control : Color.Transparent)
                      .border({
                        width: item.selected ? 0 : 1.5,
                        color: this.palette.lineStrong,
                      });

                      Column({ space: 2 }) {
                        Text(item.row.name)
                          .fontSize(scaledFont(14.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(item.row.endpoint)
                          .fontSize(scaledFont(11.5, this.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                        if (!item.row.preferred) {
                          Text(this.sourceLabels(item))
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontColor(this.palette.ink2);
                          Text(mcpImportHint(item.row, this.strings.language))
                            .fontSize(scaledFont(12, this.textSizeIndex))
                            .fontColor(this.palette.warning);
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                    }
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                    .enabled(!this.submitting)
                    .onClick((): void => {
                      if (!item.row.preferred) this.customizeHost = this.hostId;
                      else this.toggleMcp(idx, item.row.id);
                    });
                  }, (item: McpImportDraft, idx: number): string =>
                    `${idx}:${item.selected}:${JSON.stringify(item.row)}`);
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            if (this.skillDrafts.length > 0) {
              Column({ space: 6 }) {
                Text(`${this.ms().importAllSkillsGroup} (${this.skillDrafts.length})`)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 0 }) {
                  ForEach(this.skillDrafts, (sk: SkillImportDraftRow, idx: number) => {
                    if (idx > 0) {
                      Column()
                        .width('100%')
                        .height(0.5)
                        .backgroundColor(this.palette.lineSubtle)
                        .margin({ left: 52 });
                    }
                    Row({ space: 12 }) {
                      Stack({ alignContent: Alignment.Center }) {
                        if (sk.selected) {
                          YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill });
                        }
                      }
                      .width(20)
                      .height(20)
                      .borderRadius(6)
                      .backgroundColor(sk.selected ? this.palette.control : Color.Transparent)
                      .border({
                        width: sk.selected ? 0 : 1.5,
                        color: this.palette.lineStrong,
                      });

                      Column({ space: 2 }) {
                        Text(sk.name)
                          .fontSize(scaledFont(14.5, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(sk.agentId.length > 0 ? `${sk.agentId} · ${sk.path}` : sk.path)
                          .fontSize(scaledFont(11.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                    }
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                    .enabled(!this.submitting)
                    .onClick((): void => this.toggleSkill(idx));
                  }, (sk: SkillImportDraftRow): string => sk.id + String(sk.selected));
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 16 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);
      }

      Column({ space: 10 }) {
        if (this.mcpDrafts.length > 0 || this.skillDrafts.length > 0) {
          Button(this.submitting
            ? (this.conflictName ? this.ms().addGitHubSubmit : this.ms().actionInstalling)
            : this.ms().importAllSubmit.replace('{n}', String(this.totalSelected())))
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.conflictName.length > 0 || this.canSubmit() ? this.palette.onFill : '#FFFFFF')
            .backgroundColor(this.conflictName.length > 0 || this.canSubmit() ? this.palette.control : this.palette.disabled)
            .enabled(this.conflictName.length > 0 || this.canSubmit())
            .onClick((): void => {
              if (this.conflictName) this.answerConflict();
              else void this.submitImportAll();
            });
        }
        Button(this.ms().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.closeImport());
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 8, bottom: 24 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}

// ============================================================================
// 2. Add from GitHub Sheet (Skill / Plugin with consent / Workflow)
// ============================================================================

@Component
export struct MarketplaceAddGitHubSheet {
  @ObjectLink store: AppStore;
  @Prop @Watch('cancelPlugin') hostId: string = '';
  @Prop hostName: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onAdded: () => void = () => {};
  onClose: () => void = () => {};

  @State private kind: AddGitHubKind = 'skill';
  @State private url: string = '';
  @State private busy: boolean = false;
  @State private errorText: string = '';
  private batch: PluginInstallBatch | null = null;
  @State private pluginTargets: PluginTarget[] = [];
  @State private pluginPlan: InspectedPluginPlan | null = null;

  aboutToDisappear(): void {
    this.cancelPlugin();
  }

  private cancelPlugin(): void {
    this.batch?.cancel();
    this.batch = null;
    this.pluginPlan = null;
    this.pluginTargets = [];
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private async handleContinue(): Promise<void> {
    const trimmed = this.url.trim();
    if (trimmed.length === 0 || this.busy) return;
    this.busy = true;
    this.errorText = '';
    try {
      if (this.kind === 'skill') {
        await this.store.installMarketSkill(this.hostId, 'github', trimmed, 'all');
        this.onAdded();
        this.store.showToast(this.ms().addGitHubAddedToast.replace('{host}', this.hostName));
        this.onClose();
      } else if (this.kind === 'workflow') {
        await this.store.addWorkflowUrl(this.hostId, trimmed);
        this.onAdded();
        this.store.showToast(this.ms().addGitHubAddedToast.replace('{host}', this.hostName));
        this.onClose();
      } else {
        this.cancelPlugin();
        const batch = new PluginInstallBatch(this.store, this.hostId, 'github', trimmed);
        this.batch = batch;
        const plan = await batch.prepare();
        if (this.batch !== batch) return;
        this.pluginTargets = batch.targets.slice();
        if (plan === null) {
          throw new Error(this.strings.language === 'zh-CN' ? '未能读取插件仓库内容。' : 'Could not inspect this plugin repository.');
        }
        this.pluginPlan = plan;
      }
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  private async confirmPluginInstall(): Promise<void> {
    if (this.pluginPlan === null || this.pluginPlan.blocked !== null || this.busy) return;
    this.busy = true;
    this.errorText = '';
    try {
      const batch = this.batch;
      if (batch === null) return;
      if (!this.pluginPlan.consent && this.pluginTargets[0]?.status && !needsInstallCheck(this.pluginTargets)) {
        this.busy = false;
        await this.handleContinue();
        return;
      }
      await batch.submit(this.pluginPlan, (): void => {
        if (this.batch === batch) this.pluginTargets = batch.targets.slice();
      });
      if (this.batch !== batch || batch.targets[0].status !== 'done') return;
      this.onAdded();
      if (batch.targets.some((t: PluginTarget): boolean => t.id !== this.hostId && t.selected)) return;
      this.pluginPlan = null;
      this.store.showToast(this.ms().addGitHubAddedToast.replace('{host}', this.hostName));
      this.onClose();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.ms().addGitHubTitle)
          .fontSize(scaledFont(20, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => { this.cancelPlugin(); this.onClose(); });
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      Scroll() {
        Column({ space: 14 }) {
          if (this.errorText.length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.danger });
              Text(this.errorText)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.danger)
                .layoutWeight(1);
            }
            .width('100%')
            .padding(12)
            .borderRadius(14)
            .backgroundColor(this.palette.dangerTint);
          }

          if (this.pluginPlan !== null) {
            Column({ space: 10 }) {
              Text(this.pluginPlan.title || this.pluginPlan.name)
                .fontSize(scaledFont(17, this.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink);
              if (this.pluginPlan.description.length > 0) {
                Text(this.pluginPlan.description)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
              if (this.pluginPlan.memoryBackend !== undefined && this.pluginPlan.memoryBackend !== null) {
                Column({ space: 2 }) {
                  Text(this.ms().pluginMemoryBackendRow.replace(
                    '{title}',
                    pickMemoryBackendText(
                      this.pluginPlan.memoryBackend.title,
                      this.pluginPlan.memoryBackend.id,
                      this.strings.language,
                    ),
                  ))
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(this.ms().pluginMemoryBackendNote.replace(
                    '{layers}',
                    formatMemoryLayerList(
                      this.pluginPlan.memoryBackend.layers,
                      this.ms().memoryLayerGlobal,
                      this.ms().memoryLayerProject,
                      this.ms().memoryLayerBot,
                      this.strings.language,
                    ),
                  ))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }
              PluginInstallTargets({
                servers: this.pluginPlan.serverTargets,
                incompleteServers: this.pluginPlan.incompleteServers,
                targets: this.pluginTargets,
                replaces: this.pluginPlan.replaces ?? '',
                busy: this.busy,
                language: this.strings.language,
                textSizeIndex: this.textSizeIndex,
                palette: this.palette,
                onToggle: (id: string): void => {
                  if (this.batch !== null) {
                    this.batch.toggle(id);
                    this.pluginTargets = this.batch.targets.slice();
                  }
                },
              });
              if (this.pluginPlan.blocked !== null) {
                Text(`${this.ms().installSheetPluginBlocked}: ${this.pluginPlan.blocked}`)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.danger);
              }
              if (this.pluginPlan.permissions.length > 0) {
                Column({ space: 6 }) {
                  Text(this.ms().installSheetPluginPermissions)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  ForEach(listPluginPermissions(this.pluginPlan.permissions), (perm: PluginPermission) => {
                    Row({ space: 8 }) {
                      Text(perm.raw)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(perm.risk === 'high' ? this.palette.dangerStrong : (perm.risk === 'caution' ? this.palette.warning : this.palette.ink2))
                        .layoutWeight(1);
                      PluginRiskLabel({
                        risk: perm.risk, language: this.strings.language,
                        palette: this.palette, textSizeIndex: this.textSizeIndex,
                      });
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center);
                  }, (perm: PluginPermission, idx: number): string => `gh-${perm.raw}-${idx}`);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              } else if (!this.pluginPlan.hasScript && !this.pluginPlan.native &&
                !this.pluginPlan.incompleteServers && this.pluginPlan.serverTargets.length === 0) {
                Text(this.ms().installSheetPluginNoScript)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              if (this.pluginPlan.allows.length > 0) {
                Column({ space: 4 }) {
                  Text(yuyuPluginAllowsHeading(this.strings.language))
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  ForEach(groupPluginAllowances(this.pluginPlan.allows), (row: PluginAllowanceRow) => {
                    Column({ space: 2 }) {
                      Row({ space: 8 }) {
                        Text(row.kind === 'unknown' ? yuyuPluginAllowsUnknown(this.strings.language) : row.what)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontFamily(row.kind === 'unknown' ? '' : MONO_FONT_FAMILY)
                          .fontColor(row.high ? this.palette.dangerStrong : this.palette.ink2)
                          .layoutWeight(1);
                        if (row.high) {
                          Text(yuyuPluginHighRisk(this.strings.language))
                            .fontSize(scaledFont(11, this.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.dangerStrong)
                            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                            .borderRadius(6)
                            .backgroundColor(this.palette.dangerTint);
                        }
                      }
                      .width('100%');
                      if (row.items.length > 0) {
                        Text(yuyuPluginAllowsFrom(row.items.join(', '), this.strings.language))
                          .fontSize(scaledFont(11.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                    }
                    .width('100%')
                    .alignItems(HorizontalAlign.Start);
                  }, (row: PluginAllowanceRow, idx: number): string => `gh-allow-${row.kind}-${row.what}-${idx}`);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }
              if (this.pluginPlan.native || this.pluginPlan.nativePrograms.length > 0) {
                Column({ space: 4 }) {
                  Row({ space: 8 }) {
                    Text(yuyuPluginNativeHeading(this.strings.language))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                    Text(yuyuPluginHighRisk(this.strings.language))
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.dangerStrong)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(6)
                      .backgroundColor(this.palette.dangerTint);
                  }
                  .width('100%');
                  Text(yuyuPluginNativeNote(this.strings.language))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.dangerStrong);
                  ForEach(this.pluginPlan.nativePrograms, (prog: string) => {
                    Text(prog)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink2);
                  }, (prog: string, idx: number): string => `gh-prog-${prog}-${idx}`);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding(16)
            .borderRadius(20)
            .backgroundColor(this.palette.card);
          } else {
            Column({ space: 6 }) {
              Text(this.ms().addGitHubKindLabel)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column({ space: 0 }) {
                this.KindRadioRow('skill', this.ms().catSkills);
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                this.KindRadioRow('plugin', this.ms().catPlugins);
                Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                this.KindRadioRow('workflow', this.ms().catWorkflows);
              }
              .width('100%')
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .clip(true);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            Column({ space: 6 }) {
              Text(yuyuUiCopy(this.strings.language).addGitHubUrlLabel)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });
              TextInput({ text: this.url, placeholder: this.ms().addGitHubUrlPlaceholder })
                .height(44)
                .borderRadius(16)
                .backgroundColor(this.palette.card)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .padding({ left: 14, right: 14 })
                .onChange((val: string): void => {
                  this.url = val;
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 16 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      Column({ space: 10 }) {
        if (this.pluginPlan !== null) {
          Button(this.busy ? this.ms().actionInstalling :
            pluginInstallLabel(this.pluginTargets, this.strings.language, this.ms().installSheetPluginInstallCta,
              this.ms().actionInstalled))
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(!this.busy && this.pluginPlan.blocked === null && (needsInstallCheck(this.pluginTargets) || pendingTargets(this.pluginTargets)) ? this.palette.onFill : '#FFFFFF')
            .backgroundColor(!this.busy && this.pluginPlan.blocked === null && (needsInstallCheck(this.pluginTargets) || pendingTargets(this.pluginTargets)) ? this.palette.control : this.palette.disabled)
            .enabled(!this.busy && this.pluginPlan.blocked === null && (needsInstallCheck(this.pluginTargets) || pendingTargets(this.pluginTargets)))
            .onClick((): void => {
              void this.confirmPluginInstall();
            });
        } else {
          Button(this.busy ? this.ms().actionInstalling : this.ms().addGitHubSubmit)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(!this.busy && this.url.trim().length > 0 ? this.palette.onFill : '#FFFFFF')
            .backgroundColor(!this.busy && this.url.trim().length > 0 ? this.palette.control : this.palette.disabled)
            .enabled(!this.busy && this.url.trim().length > 0)
            .onClick((): void => {
              void this.handleContinue();
            });
        }
        Button(this.pluginTargets.some((t: PluginTarget): boolean => t.status === 'done')
          ? this.ms().actionDone : this.ms().actionCancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.cancelPlugin(); this.onClose(); });
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 8, bottom: 24 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private KindRadioRow(value: AddGitHubKind, label: string) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      MarketRadioDot({ selected: this.kind === value, palette: this.palette });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
    .onClick((): void => {
      this.kind = value;
    });
  }
}

// ============================================================================
// 3. Add from a Folder on <computer> Sheet (Skill / Plugin / .mcpb bundle)
// ============================================================================

interface LocalBundleServer {
  id: string;
  title: string;
  version: string;
  spec: Object;
}

@Component
export struct MarketplaceAddFolderSheet {
  @ObjectLink store: AppStore;
  @Prop @Watch('folderHostChanged') hostId: string = '';
  @Prop hostName: string = '';
  @Prop windows: boolean = false;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onAdded: () => void = () => {};
  onClose: () => void = () => {};

  @State private kind: AddFolderKind = 'skill';
  @State private workflowFiles: WorkflowSourceFile[] = [];
  @State private workflowPath: string = '';
  @State private workflowTruncated: boolean = false;
  private workflowCurrent?: () => boolean;
  @State private folderPath: string = '';
  @State private browsing: boolean = false;
  @State private busy: boolean = false;
  @State private errorText: string = '';
  @State private pluginPlan: InspectedPluginPlan | null = null;
  @State private bundlePlan: ParsedBundlePlan | null = null;
  @State private bundleValues: Record<string, string> = {};
  @State private committedBundle: LocalBundleServer | null = null;
  private bundleChange: McpInstallChange | null = null;
  private reviewedBundle: string = '';
  private bundleGuard: () => boolean = (): boolean => false;

  aboutToDisappear(): void {
    this.cleanupPlans();
  }

  private folderGeneration: number = 0;
  private planHost: string = '';
  @State private replaceAccepted: boolean = false;
  @State private installedVersion: string = '';

  private folderHostChanged(): void {
    this.folderPath = '';
    this.browsing = false;
    this.cleanupPlans();
    this.onClose();
  }

  private cleanupPlans(): void {
    this.resetWorkflow();
    this.folderGeneration++;
    if (this.pluginPlan !== null) {
      const tok = this.pluginPlan.token;
      this.pluginPlan = null;
      void this.store.discardInspectedPlugin(this.planHost, tok).catch((): void => {});
    }
    if (this.bundlePlan?.token && !this.committedBundle) {
      void this.store.cancelBundle(this.planHost, this.bundlePlan.token).catch((): void => {});
    }
    this.bundlePlan = null;
    this.bundleValues = {};
    this.committedBundle = null;
    this.reviewedBundle = '';
    if (!this.busy) void this.releaseBundleChange();
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private async handleContinue(): Promise<void> {
    const trimmed = this.folderPath.trim();
    if (trimmed.length === 0 || this.busy) return;
    const host = this.hostId;
    this.planHost = host;
    const generation = ++this.folderGeneration;
    this.busy = true;
    this.errorText = '';
    try {
      if (this.kind === 'workflow') {
        await this.continueWorkflow(host, trimmed, generation);
      } else if (this.kind === 'skill') {
        await this.store.installMarketSkill(this.hostId, 'local', trimmed, 'all');
        this.onAdded();
        this.store.showToast(this.ms().addGitHubAddedToast.replace('{host}', this.hostName));
        this.onClose();
      } else if (this.kind === 'plugin') {
        const plan = await this.store.inspectPluginSource(host, 'local', trimmed);
        const version = await replacementVersion(this.store, host, plan?.replaces ?? null);
        if (host !== this.hostId || generation !== this.folderGeneration) {
          if (plan !== null) void this.store.discardInspectedPlugin(host, plan.token).catch((): void => {});
          return;
        }
        this.replaceAccepted = false;
        this.installedVersion = version;
        if (plan === null) {
          throw new Error(this.strings.language === 'zh-CN' ? '未能识别此插件文件夹。' : 'Could not inspect this plugin folder.');
        }
        this.pluginPlan = plan;
      } else {
        const version = this.store.hostById(host)?.version;
        if (isHostVersionKnownOlderThan(version, '0.2.20')) {
          throw new Error(formatRpcFailure('unknown_method', undefined, undefined, this.strings.language, undefined, this.hostName));
        }
        this.bundleGuard = this.store.hostWriteGuard(host);
        const plan = await this.store.prepareLocalBundle(host, trimmed);
        if (host !== this.hostId || generation !== this.folderGeneration) {
          if (plan?.token) void this.store.cancelBundle(host, plan.token).catch((): void => {});
          return;
        }
        if (plan === null) {
          throw new Error(this.strings.language === 'zh-CN' ? '未能读取 .mcpb 扩展包。' : 'Could not prepare this MCP bundle.');
        }
        if (plan.token && !plan.serverId?.startsWith('local-mcpb:')) {
          void this.store.cancelBundle(host, plan.token).catch((): void => {});
          throw new Error(formatRpcFailure('unknown_method', undefined, undefined, this.strings.language, undefined, this.hostName));
        }
        let vals: Record<string, string> = {};
        for (let i = 0; i < plan.inputs.length; i++) {
          const inp = plan.inputs[i];
          const previous = inp.args && !inp.secret ? plan.previous[inp.key] : undefined;
          const initial = typeof previous === 'string' ? previous : inp.defaultValue;
          if (initial.length > 0) vals = setMapString(vals, inp.key, initial);
        }
        this.bundleValues = vals;
        this.bundlePlan = plan;
      }
    } catch (err) {
      if (generation !== this.folderGeneration || host !== this.hostId) return;
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  private resetWorkflow(): void {
    this.workflowFiles = [];
    this.workflowPath = '';
    this.workflowTruncated = false;
    this.workflowCurrent = undefined;
  }

  private workflowTooManyFilesText(): string {
    return this.strings.language === 'zh-CN'
      ? '文件夹里的文件太多，没有全部列出来；可以直接填文件的完整路径'
      : 'This folder has too many files to list them all. Enter the full path of the file instead.';
  }

  private pickWorkflowFiles(files: WorkflowSourceFile[], truncated: boolean): WorkflowFolderScan {
    const preferred = files.find((file: WorkflowSourceFile): boolean => file.name === 'workflow.yaml') ??
      files.find((file: WorkflowSourceFile): boolean => file.name.toLowerCase() === 'workflow.yaml');
    if (preferred) return { files: [preferred], truncated: false };
    return {
      files: files.sort((a: WorkflowSourceFile, b: WorkflowSourceFile): number => a.name.localeCompare(b.name)),
      truncated,
    };
  }

  private async findWorkflowsViaComplete(host: string, path: string, current: () => boolean): Promise<WorkflowFolderScan> {
    const query: FolderQuery = { path: hostFolderListing(path, this.windows ? 'windows' : 'linux') };
    const listing = await this.store.requestHost(host, 'paths.complete', query, undefined, current) as FolderContents | null;
    if (!listing || listing.error || !Array.isArray(listing.entries)) {
      throw new Error(this.strings.language === 'zh-CN' ? '无法读取文件夹' : "Couldn't read folder");
    }
    const files: WorkflowSourceFile[] = [];
    for (const entry of listing.entries) {
      if (entry?.kind !== 'file' || typeof entry.name !== 'string' || !/^[^/\\\0]+\.ya?ml$/i.test(entry.name)) continue;
      files.push({ name: entry.name, path: hostFolderJoin(listing.folder || path, entry.name) });
    }
    return this.pickWorkflowFiles(files, false);
  }

  private async findWorkflows(host: string, path: string, current: () => boolean): Promise<WorkflowFolderScan> {
    if (/\.ya?ml$/i.test(path)) {
      return {
        files: [{ name: path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1), path }],
        truncated: false,
      };
    }
    const listPath = this.windows && /^[A-Za-z]:$/.test(path) ? `${path}\\` : path;
    const query: FolderListDirQuery = { path: listPath, includeHidden: false, limit: WORKFLOW_LIST_DIR_LIMIT };
    try {
      const listing = await this.store.requestHost(host, 'fs.listDir', query, undefined, current) as FolderListDirContents | null;
      if (!listing || !Array.isArray(listing.entries)) {
        throw new Error(this.strings.language === 'zh-CN' ? '无法读取文件夹' : "Couldn't read folder");
      }
      const folder = typeof listing.path === 'string' && listing.path.length > 0 ? listing.path : listPath;
      const files: WorkflowSourceFile[] = [];
      for (const entry of listing.entries) {
        if (!entry || (entry.kind !== 'file' && entry.targetKind !== 'file') ||
          typeof entry.name !== 'string' || !/^[^/\\\0]+\.ya?ml$/i.test(entry.name)) continue;
        files.push({ name: entry.name, path: hostFolderJoin(folder, entry.name) });
      }
      return this.pickWorkflowFiles(files, listing.truncated === true);
    } catch (error) {
      if (error instanceof Error && isUnsupportedListDir(error)) {
        if (!current()) return { files: [], truncated: false };
        return this.findWorkflowsViaComplete(host, path, current);
      }
      throw error as Error;
    }
  }

  private async continueWorkflow(host: string, path: string, generation: number): Promise<void> {
    const zh = this.strings.language === 'zh-CN';
    const allowed = this.store.hostWriteGuard(host);
    const current = (): boolean => this.folderGeneration === generation && this.hostId === host &&
      this.kind === 'workflow' && this.folderPath.trim() === path && allowed();
    if (!current()) return;
    if (this.workflowFiles.length === 0 || !this.workflowCurrent?.()) {
      this.resetWorkflow();
      const scan = await this.findWorkflows(host, path, current);
      if (!current()) return;
      if (scan.files.length === 0) {
        throw new Error(scan.truncated ? this.workflowTooManyFilesText() :
          (zh ? '没有找到工作流文件' : 'No workflow files found'));
      }
      this.workflowCurrent = allowed;
      this.workflowFiles = scan.files;
      this.workflowPath = scan.files[0].path;
      this.workflowTruncated = scan.truncated;
      return;
    }
    const file = this.workflowFiles.find(item => item.path === this.workflowPath);
    if (!file) return;
    const selected = (): boolean => current() && this.workflowPath === file.path;
    const query: FolderQuery = { path: file.path, asText: true };
    const content = await this.store.requestHost(host, 'fs.read', query, undefined, selected) as WorkflowContents | null;
    if (!selected()) return;
    if (content?.kind === 'too-large') throw new Error(zh ? '文件过大' : 'File is too large');
    if (content?.kind !== 'text' || typeof content.text !== 'string') {
      throw new Error(zh ? '无法读取文件' : "Couldn't read file");
    }
    const receivedName = content.path?.slice(Math.max(content.path.lastIndexOf('/'), content.path.lastIndexOf('\\')) + 1);
    if (receivedName !== file.name) throw new Error(zh ? '无法读取文件' : "Couldn't read file");
    const added = await this.store.addWorkflowFile(host, file.name, content.text, selected);
    if (!selected()) return;
    this.onAdded();
    this.store.showToast(zh ? '已添加 ' + added.name + '。在「已安装」中批准后即可开始任务。' :
      'Added ' + added.name + '. Approve it in Installed to start tasks.');
    this.onClose();
  }

  private folderPlanBlocked(): boolean {
    if (this.planHost !== this.hostId) return true;
    if (this.pluginPlan !== null && (this.pluginPlan.blocked !== null ||
      (this.pluginPlan.replaces !== null && !this.replaceAccepted))) return true;
    if (this.bundlePlan !== null && (this.bundlePlan.blocked !== null || this.bundlePlan.token === null)) return true;
    return false;
  }

  private async releaseBundleChange(): Promise<void> {
    const change = this.bundleChange;
    this.bundleChange = null;
    if (!change) return;
    try {
      await this.store.rollbackDiscoverMcpServer(change);
    } catch {
      this.store.showToast(marketControls(this.strings.language).restoreFailed, '', undefined, 'alert');
    }
  }

  private confirmBundleReplacement(server: McpLibraryServer, title: string, current: () => boolean): Promise<boolean> {
    const copy = marketControls(this.strings.language);
    return new Promise<boolean>((resolve): void => {
      showAppAlert(this.getUIContext(), {
        title: copy.replace,
        message: copy.replaceServer.replace('{host}', this.hostName).replace('{name}', server.title).replace('{new}', title),
        primaryButton: { value: this.ms().actionCancel, action: (): void => resolve(false) },
        secondaryButton: { value: copy.replace, action: (): void => resolve(true) },
      }, current, (): void => resolve(false));
    });
  }

  private async installLocalBundle(plan: ParsedBundlePlan, token: string): Promise<boolean> {
    const host = this.planHost;
    const generation = this.folderGeneration;
    const current = (): boolean => generation === this.folderGeneration && host === this.hostId && this.bundleGuard();
    const copy = marketControls(this.strings.language);
    if (!current()) throw new Error(copy.serverChanged);
    const args: Record<string, string> = {};
    const env: Record<string, string> = {};
    for (const field of plan.inputs) {
      const value = (this.bundleValues[field.key] ?? '').trim();
      if (field.required && !value) throw new Error(field.title + ' · ' + this.ms().installSheetRequiredHint);
      if (field.args && !field.secret) args[field.key] = value;
      if (field.env && value) env[field.env] = value;
    }

    // Commit consumes the token. A failed registration or key write can retry on this computer.
    if (!this.committedBundle) {
      const existing = mcpInstallServers(await this.store.requestHost(host, 'settings.get'));
      if (!current()) return false;
      if (!existing || !plan.serverId) throw new Error(copy.serverChanged);
      const same = existing.find((item: McpLibraryServer): boolean => item.id === plan.serverId);
      if ((same?.title ?? null) !== (plan.replaces ?? null)) throw new Error(copy.serverChanged);
      const reviewed = orderedContents(same?.raw ?? null);
      if (same) {
        if (!await this.confirmBundleReplacement(same, plan.name, current) || !current()) return false;
        const latest = mcpInstallServers(await this.store.requestHost(host, 'settings.get'));
        if (!current()) return false;
        const found = latest?.find((item: McpLibraryServer): boolean => item.id === plan.serverId);
        if (!found || orderedContents(found.raw ?? null) !== reviewed) throw new Error(copy.serverChanged);
      }
      const made = await this.store.commitBundle(host, token, args, current) as LocalBundleServer | null;
      if (!current()) return false;
      if (!made?.spec || made.id !== plan.serverId) throw new Error(copy.serverChanged);
      this.reviewedBundle = reviewed;
      this.committedBundle = made;
    }
    const server = this.committedBundle;
    let change = this.bundleChange;
    if (!change) {
      try {
        change = await this.store.installDiscoverMcpServer(host, server.id, server.title, 'manual', server.version,
          server.spec, 'all', (): Promise<boolean> => Promise.resolve(false), current,
          (writing: McpInstallChange): void => { this.bundleChange = writing; }, this.reviewedBundle);
      } catch (err) {
        await this.releaseBundleChange();
        if (err instanceof HostCallError && err.hostText.includes('must be manual: and a UUID')) {
          throw new Error(formatRpcFailure('unknown_method', undefined, undefined, this.strings.language, undefined, this.hostName));
        }
        throw err as Error;
      }
    }
    if (!change || !current()) return false;
    try {
      await this.store.saveDiscoverMcpInputs(change, env, current);
    } catch {
      // Never display a key echoed by a failed request.
      throw new Error(yuyuUiCopy(this.strings.language).saveKeyFailed);
    }
    if (!current() || !this.store.hasMcpInstall(change)) return false;
    this.store.finishMcpInstall(change);
    this.bundleChange = null;
    return true;
  }

  private async confirmInstall(): Promise<void> {
    if (this.busy || this.folderPlanBlocked()) return;
    this.busy = true;
    this.errorText = '';
    try {
      if (this.pluginPlan !== null) {
        const host = this.planHost;
        const generation = this.folderGeneration;
        const tok = this.pluginPlan.token;
        const verified = await this.store.verifyPluginBatch([host]);
        const current = (): boolean => generation === this.folderGeneration && this.hostId === host &&
          (!verified || verified(host));
        if (!current() || this.pluginPlan?.token !== tok || this.folderPlanBlocked()) return;
        this.pluginPlan = null;
        try {
          await this.store.installInspectedPlugin(host, tok, current, verified);
        } catch (err) {
          if (current()) void this.store.discardInspectedPlugin(host, tok).catch((): void => {});
          throw err instanceof Error ? err : new Error(String(err));
        }
      } else if (this.bundlePlan !== null && this.bundlePlan.token !== null) {
        if (!await this.installLocalBundle(this.bundlePlan, this.bundlePlan.token)) return;
        this.bundlePlan = null;
      } else {
        return;
      }
      this.onAdded();
      this.store.showToast(this.ms().addGitHubAddedToast.replace('{host}', this.hostName));
      this.onClose();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      if (!this.bundlePlan && this.bundleChange) await this.releaseBundleChange();
      this.busy = false;
    }
  }

  build() {
    if (this.browsing) {
      HostFolderBrowser({
        store: this.store,
        hostId: this.hostId,
        hostName: this.hostName,
        windows: this.windows,
        palette: this.palette,
        strings: this.strings,
        textStep: this.textSizeIndex,
        pickPathOnly: true,
        actionLabel: this.ms().addFolderChooseButton,
        onClose: (): void => {
          this.browsing = false;
        },
        onPickPath: (picked: string): void => {
          this.folderPath = picked;
          this.browsing = false;
          this.resetWorkflow();
        },
      });
    } else {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Text(this.ms().addFolderTitle.replace('{host}', this.hostName))
            .fontSize(scaledFont(19, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.cleanupPlans(); this.onClose(); });
        }
        .width('100%')
        .padding({ left: 20, right: 16, top: 16, bottom: 12 });

        Scroll() {
          Column({ space: 14 }) {
            if (this.errorText.length > 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.danger });
                Text(this.errorText)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontColor(this.palette.danger)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .borderRadius(14)
              .backgroundColor(this.palette.dangerTint);
            }

            if (this.pluginPlan !== null) {
              Column({ space: 8 }) {
                Text(this.pluginPlan.title || this.pluginPlan.name)
                  .fontSize(scaledFont(17, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                if (this.pluginPlan.commands.length > 0) {
                  Text(`${yuyuUiCopy(this.strings.language).pluginCommandsPrefix}${this.pluginPlan.commands.map((c: InspectedPluginNamedItem): string => `/${c.name}`).join(', ')}`)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                if (this.pluginPlan.roles.length > 0) {
                  Text(`${yuyuUiCopy(this.strings.language).pluginRolesPrefix}${this.pluginPlan.roles.map((r: InspectedPluginNamedItem): string => r.title).join(', ')}`)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                if (this.pluginPlan.memoryBackend !== undefined && this.pluginPlan.memoryBackend !== null) {
                  Column({ space: 2 }) {
                    Text(this.ms().pluginMemoryBackendRow.replace(
                      '{title}',
                      pickMemoryBackendText(
                        this.pluginPlan.memoryBackend.title,
                        this.pluginPlan.memoryBackend.id,
                        this.strings.language,
                      ),
                    ))
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(this.ms().pluginMemoryBackendNote.replace(
                      '{layers}',
                      formatMemoryLayerList(
                        this.pluginPlan.memoryBackend.layers,
                        this.ms().memoryLayerGlobal,
                        this.ms().memoryLayerProject,
                        this.ms().memoryLayerBot,
                        this.strings.language,
                      ),
                    ))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.pluginPlan.replaces !== null) {
                  Row({ space: 10 }) {
                    Text(this.installedVersion ? this.ms().installSheetPluginReplaces.replace('{version}', this.installedVersion)
                      : marketControls(this.strings.language).replacePlugin)
                      .fontColor(this.palette.warning).layoutWeight(1);
                    Checkbox().select(this.replaceAccepted)
                      .onChange((checked: boolean): void => { this.replaceAccepted = checked; });
                  }.width('100%');
                }
                if (this.pluginPlan.blocked !== null) {
                  Text(`${this.ms().installSheetPluginBlocked}: ${this.pluginPlan.blocked}`)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.danger);
                }
                if (this.pluginPlan.permissions.length > 0) {
                  Column({ space: 6 }) {
                    Text(this.ms().installSheetPluginPermissions)
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink3);
                    ForEach(listPluginPermissions(this.pluginPlan.permissions), (perm: PluginPermission) => {
                      Row({ space: 8 }) {
                        Text(perm.raw)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(perm.risk === 'high' ? this.palette.dangerStrong : (perm.risk === 'caution' ? this.palette.warning : this.palette.ink2))
                          .layoutWeight(1);
                        PluginRiskLabel({
                          risk: perm.risk, language: this.strings.language,
                          palette: this.palette, textSizeIndex: this.textSizeIndex,
                        });
                      }
                      .width('100%')
                      .alignItems(VerticalAlign.Center);
                    }, (perm: PluginPermission, idx: number): string => `folder-${perm.raw}-${idx}`);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.pluginPlan.allows.length > 0) {
                  Column({ space: 4 }) {
                    Text(yuyuPluginAllowsHeading(this.strings.language))
                      .fontSize(scaledFont(12.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink3);
                    ForEach(groupPluginAllowances(this.pluginPlan.allows), (row: PluginAllowanceRow) => {
                      Column({ space: 2 }) {
                        Row({ space: 8 }) {
                          Text(row.kind === 'unknown' ? yuyuPluginAllowsUnknown(this.strings.language) : row.what)
                            .fontSize(scaledFont(12.5, this.textSizeIndex))
                            .fontFamily(row.kind === 'unknown' ? '' : MONO_FONT_FAMILY)
                            .fontColor(row.high ? this.palette.dangerStrong : this.palette.ink2)
                            .layoutWeight(1);
                          if (row.high) {
                            Text(yuyuPluginHighRisk(this.strings.language))
                              .fontSize(scaledFont(11, this.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.dangerStrong)
                              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                              .borderRadius(6)
                              .backgroundColor(this.palette.dangerTint);
                          }
                        }
                        .width('100%');
                        if (row.items.length > 0) {
                          Text(yuyuPluginAllowsFrom(row.items.join(', '), this.strings.language))
                            .fontSize(scaledFont(11.5, this.textSizeIndex))
                            .fontColor(this.palette.ink3);
                        }
                      }
                      .width('100%')
                      .alignItems(HorizontalAlign.Start);
                    }, (row: PluginAllowanceRow, idx: number): string => `folder-allow-${row.kind}-${row.what}-${idx}`);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
                if (this.pluginPlan.native || this.pluginPlan.nativePrograms.length > 0) {
                  Column({ space: 4 }) {
                    Row({ space: 8 }) {
                      Text(yuyuPluginNativeHeading(this.strings.language))
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .layoutWeight(1);
                      Text(yuyuPluginHighRisk(this.strings.language))
                        .fontSize(scaledFont(11, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.dangerStrong)
                        .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                        .borderRadius(6)
                        .backgroundColor(this.palette.dangerTint);
                    }
                    .width('100%');
                    Text(yuyuPluginNativeNote(this.strings.language))
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.dangerStrong);
                    ForEach(this.pluginPlan.nativePrograms, (prog: string) => {
                      Text(prog)
                        .fontSize(scaledFont(12, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink2);
                    }, (prog: string, idx: number): string => `folder-prog-${prog}-${idx}`);
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(16)
              .borderRadius(20)
              .backgroundColor(this.palette.card);
            } else if (this.bundlePlan !== null) {
              Column({ space: 10 }) {
                Text(this.bundlePlan.name)
                  .fontSize(scaledFont(17, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.ink);
                if (this.bundlePlan.runs.length > 0) {
                  Text(this.bundlePlan.runs)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
                ForEach(this.bundlePlan.inputs, (inp: BundleInputField) => {
                  Column({ space: 4 }) {
                    Text(inp.title)
                      .fontSize(scaledFont(13.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    TextInput({
                      text: this.bundleValues[inp.key] ?? '',
                      placeholder: inp.defaultValue.length > 0 ? inp.defaultValue : inp.key,
                    })
                      .placeholderColor(this.palette.faint)
                      .type(inp.secret ? InputType.Password : InputType.Normal)
                      .enabled(!this.busy && (!this.committedBundle || (!inp.args && inp.env !== null)))
                      .height(40)
                      .borderRadius(12)
                      .backgroundColor(this.palette.subtle)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .padding({ left: 12, right: 12 })
                      .onChange((v: string): void => {
                        this.bundleValues = setMapString(this.bundleValues, inp.key, v);
                      });
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }, (inp: BundleInputField): string => inp.key);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(16)
              .borderRadius(20)
              .backgroundColor(this.palette.card);
            } else {
              Column({ space: 6 }) {
                Text(this.ms().addGitHubKindLabel)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });
                Column({ space: 0 }) {
                  this.FolderKindRow('skill', this.ms().catSkills);
                  Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                  this.FolderKindRow('plugin', this.ms().catPlugins);
                  Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                  this.FolderKindRow('bundle', 'MCP bundle (.mcpb)');
                  Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });
                  this.FolderKindRow('workflow', this.ms().catWorkflows);
                }
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card)
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  TextInput({ text: this.folderPath, placeholder: this.kind === 'workflow'
                    ? '/path/to/workflow.yaml' : this.ms().addFolderPathPlaceholder }).enabled(!this.busy)
                    .height(44)
                    .borderRadius(16)
                    .backgroundColor(this.palette.card)
                    .fontSize(scaledFont(13.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .padding({ left: 14, right: 14 })
                    .layoutWeight(1)
                    .onChange((val: string): void => {
                      if (this.folderPath !== val) this.resetWorkflow();
                      this.folderPath = val;
                    });
                  Button(this.ms().addFolderPickCta).enabled(!this.busy)
                    .type(ButtonType.Capsule)
                    .height(40)
                    .padding({ left: 14, right: 14 })
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.controlTint)
                    .onClick((): void => {
                      this.browsing = true;
                    });
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
                if (this.kind === 'workflow' && this.workflowFiles.length > 0) {
                  if (this.workflowTruncated) {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
                      Text(this.workflowTooManyFilesText())
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontColor(this.palette.warning)
                        .layoutWeight(1);
                    }
                    .width('100%')
                    .padding(12)
                    .borderRadius(14)
                    .backgroundColor(this.palette.warningTint);
                  }
                  if (this.workflowFiles.length > 1) {
                    Text(this.strings.language === 'zh-CN' ? '选择工作流' : 'Choose a workflow')
                      .fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink3);
                  }
                  ForEach(this.workflowFiles, (file: WorkflowSourceFile) => {
                    Row({ space: 10 }) {
                      Text(file.name).layoutWeight(1).fontSize(scaledFont(15, this.textSizeIndex))
                        .fontColor(this.palette.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                      if (this.workflowPath === file.path) {
                        YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                      }
                    }.width('100%').padding(14).backgroundColor(this.palette.card).borderRadius(16)
                    .enabled(!this.busy).onClick((): void => {
                      if (this.busy) return;
                      this.workflowPath = file.path;
                      this.errorText = '';
                    });
                  }, (file: WorkflowSourceFile): string => file.path);
                }
              }
              .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: 16 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);

        Column({ space: 10 }) {
          if (this.pluginPlan !== null || this.bundlePlan !== null) {
            Button(this.busy ? this.ms().actionInstalling : this.ms().addFolderInstallCta.replace('{host}', this.hostName))
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(!this.busy && !this.folderPlanBlocked() ? this.palette.onFill : '#FFFFFF')
              .backgroundColor(!this.busy && !this.folderPlanBlocked() ? this.palette.control : this.palette.disabled)
              .enabled(!this.busy && !this.folderPlanBlocked())
              .onClick((): void => {
                void this.confirmInstall();
              });
          } else {
            Button(this.busy ? this.ms().actionInstalling : this.workflowFiles.length > 0 ?
              (this.strings.language === 'zh-CN' ? '添加工作流' : 'Add workflow') : this.ms().addGitHubSubmit)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(!this.busy && this.folderPath.trim().length > 0 ? this.palette.onFill : '#FFFFFF')
              .backgroundColor(!this.busy && this.folderPath.trim().length > 0 ? this.palette.control : this.palette.disabled)
              .enabled(!this.busy && this.folderPath.trim().length > 0)
              .onClick((): void => {
                void this.handleContinue();
              });
          }
          Button(this.ms().actionCancel)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { this.cleanupPlans(); this.onClose(); });
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 24 });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }

  @Builder
  private FolderKindRow(value: AddFolderKind, label: string) {
    Row({ space: 10 }) {
      Text(label)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      MarketRadioDot({ selected: this.kind === value, palette: this.palette });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
    .onClick((): void => {
      if (this.busy || this.kind === value) return;
      this.resetWorkflow();
      this.errorText = '';
      this.kind = value;
    });
  }
}

// ============================================================================
// 4. Built into Kettu Sheet (Built-in MCP server + kettu-* Built-in Skills)
// ============================================================================

@Component
export struct MarketplaceBuiltInSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop builtInMcpToolCount: number = 0;
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onChanged: () => void = () => {};
  onClose: () => void = () => {};

  @State private loading: boolean = true;
  @State private builtinSkills: ParsedBuiltinSkillInfo[] = [];
  @State private savingName: string = '';

  aboutToAppear(): void {
    void this.loadBuiltins();
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private async loadBuiltins(): Promise<void> {
    this.loading = true;
    try {
      this.builtinSkills = await this.store.fetchBuiltinSkills(this.hostId);
    } catch {
      this.builtinSkills = [];
    } finally {
      this.loading = false;
    }
  }

  private async toggleBuiltinSkill(skill: ParsedBuiltinSkillInfo, isOn: boolean): Promise<void> {
    if (skill.disabledByGroup || this.savingName.length > 0) return;
    this.savingName = skill.name;
    try {
      const nextDisabled: string[] = [];
      for (let i = 0; i < this.builtinSkills.length; i++) {
        const s = this.builtinSkills[i];
        const nextOn = s.name === skill.name ? isOn : s.enabled;
        if (!nextOn && !s.disabledByGroup) {
          nextDisabled.push(s.name);
        }
      }
      await this.store.setDisabledBuiltinSkills(this.hostId, nextDisabled);
      await this.loadBuiltins();
      this.onChanged();
    } catch (err) {
      this.store.showToast(err instanceof Error ? err.message : String(err), '', undefined, 'alert');
    } finally {
      this.savingName = '';
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.ms().builtInSheetTitle)
          .fontSize(scaledFont(20, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button({ type: ButtonType.Circle }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(36)
        .height(36)
        .backgroundColor(this.palette.subtle)
        .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 20, right: 16, top: 16, bottom: 12 });

      Scroll() {
        Column({ space: 16 }) {
          // Built-in MCP server summary
          Column({ space: 6 }) {
            Text(this.ms().builtInMcpSection)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });
            Row({ space: 12 }) {
              MarketItemTile({
                kind: 'mcp',
                builtIn: true,
                title: providersThemesStrings(this.strings.language).themeBuiltinName,
                tileSize: 40,
                palette: this.palette,
              });
              Column({ space: 2 }) {
                Text(yuyuUiCopy(this.strings.language).builtInMcpServerTitle)
                  .fontSize(scaledFont(15, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.builtInMcpToolCount > 0
                  ? `${this.builtInMcpToolCount} ${this.ms().installedToolsSuffix} · ${this.ms().builtInMcpRowSub.replace('{host}', this.hostName)}`
                  : this.ms().builtInMcpRowSub.replace('{host}', this.hostName))
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%')
            .padding(14)
            .borderRadius(20)
            .backgroundColor(this.palette.card);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Built-in kettu-* skills list
          Column({ space: 6 }) {
            Text(this.ms().builtInSkillsSection)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            if (this.loading) {
              Row() {
                TurnDots({ color: this.palette.ink3 });
              }
              .width('100%')
              .justifyContent(FlexAlign.Center)
              .padding(24);
            } else if (this.builtinSkills.length === 0) {
              Text(this.ms().builtInSkillsEmpty.replace('{host}', this.hostName))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding(16)
                .width('100%')
                .borderRadius(20)
                .backgroundColor(this.palette.card);
            } else {
              Column({ space: 0 }) {
                ForEach(this.builtinSkills, (sk: ParsedBuiltinSkillInfo, idx: number) => {
                  if (idx > 0) {
                    Column()
                      .width('100%')
                      .height(0.5)
                      .backgroundColor(this.palette.lineSubtle)
                      .margin({ left: 16 });
                  }
                  Row({ space: 12 }) {
                    Column({ space: 2 }) {
                      Text(displayBuiltinSkillName(sk.name))
                        .fontSize(scaledFont(14.5, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(sk.disabledByGroup ? this.palette.ink3 : this.palette.ink);
                      Text(sk.disabledByGroup ? this.ms().builtInDisabledByGroup : sk.description)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);

                    Toggle({ type: ToggleType.Switch, isOn: sk.enabled && !sk.disabledByGroup })
                      .selectedColor(this.palette.switchOn)
                      .enabled(!sk.disabledByGroup && this.savingName.length === 0)
                      .onChange((isOn: boolean): void => {
                        if (isOn !== sk.enabled) {
                          void this.toggleBuiltinSkill(sk, isOn);
                        }
                      });
                  }
                  .width('100%')
                  .padding({ left: 16, right: 16, top: 12, bottom: 12 })
                  .alignItems(VerticalAlign.Center);
                }, (sk: ParsedBuiltinSkillInfo): string => sk.name);
              }
              .width('100%')
              .borderRadius(20)
              .backgroundColor(this.palette.card)
              .clip(true);
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 28 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
