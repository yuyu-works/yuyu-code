// MCP Import, Paste-to-Add, Server Keys, and OAuth Connect sheets
// (1:1 port of Kettu for iOS McpImport.swift & McpLibrary.swift sheets).

import {
  extractDomainLabel,
  formatMcpCommandLine,
  isNotFoundRpcError,
  isUnknownMethodError,
  isValidMcpServerName,
} from '@yuyu/kit';
import type {
  McpConnectStart,
  McpDiscoveryRowFull,
  McpDiscoverySourceFull,
  McpImportChoice,
  McpLibraryServer,
  McpSpecHeaderOrEnv,
} from '@yuyu/kit';
import { pasteboard } from '@kit.BasicServicesKit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import { parseMarketWireEvent } from '../state/McpProtocol';
import { mcpStrings, McpStrings } from '../theme/McpStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { chooseMcpKeySource } from '../yuyu/YuyuMarketText';

function copyClipboardText(text: string): void {
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
    pasteboard.getSystemPasteboard().setDataSync(data);
  } catch {
    // Best-effort clipboard copy.
  }
}

interface ImportSourceOption {
  id: string;
  label: string;
  enabled: boolean;
}

function importSourceOwner(source: McpDiscoverySourceFull): string {
  return source.app?.trim() || source.agentId?.trim() || source.name?.trim() || '';
}

function needsImportSource(row: McpDiscoveryRowFull): boolean {
  if (row.differentKeys?.length) return true;
  const owners = new Set<string>();
  for (const source of row.sources) {
    const owner = importSourceOwner(source);
    if (owners.has(owner)) return true;
    owners.add(owner);
  }
  return false;
}

function importSourceOptions(row: McpDiscoveryRowFull): ImportSourceOption[] {
  const ids = new Map<string, number>();
  const labels = new Map<string, number>();
  const options: ImportSourceOption[] = [];
  for (const source of row.sources) {
    const owner = importSourceOwner(source);
    const project = source.project?.trim() ?? '';
    // A shared config file can contain several projects with the same folder name.
    const label = owner && project ? `${owner} · ${project}` : owner || project;
    const safe = !/(:\/\/|[?=\u0000-\u001f\u007f])/.test(label);
    const id = source.id ?? '';
    ids.set(id, (ids.get(id) ?? 0) + 1);
    labels.set(label, (labels.get(label) ?? 0) + 1);
    options.push({ id, label: safe ? label : '', enabled: false });
  }
  for (const option of options) {
    option.enabled = option.id.trim().length > 0 && option.label.length > 0 &&
      ids.get(option.id) === 1 && labels.get(option.label) === 1;
  }
  return options;
}

function importEndpoint(row: McpDiscoveryRowFull): string {
  // Arguments and URL paths, queries or userinfo can contain credentials.
  if (row.spec.type === 'stdio') {
    const command = row.spec.command ?? '';
    if (!/^[a-zA-Z0-9_./\\-]+$/.test(command)) return 'stdio';
    return command.split(/[\\/]/).pop() || 'stdio';
  }
  const origin = /^(https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d+)?)(?:[/?#]|$)/i.exec(row.spec.url ?? '');
  return origin?.[1] ?? row.spec.type;
}

interface EditableImportDraft {
  id: string;
  selected: boolean;
  name: string;
  source?: ImportSourceOption;
  another: boolean;
}

// MARK: - 1. McpImportSheet (Import discovered servers from other tools)

@Component
export struct McpImportSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop rows: McpDiscoveryRowFull[] = [];
  @Prop initialSelectedIds: string[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private drafts: EditableImportDraft[] = [];
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  onImported: () => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    const next: EditableImportDraft[] = [];
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const first = row.sources.findIndex((s: McpDiscoverySourceFull): boolean => !s.imported);
      const source = needsImportSource(row) ? undefined : importSourceOptions(row)[Math.max(0, first)];
      next.push({
        id: row.id,
        selected: this.initialSelectedIds.includes(row.id),
        name: row.name,
        source: source?.enabled ? source : undefined,
        another: row.nameConflict,
      });
    }
    this.drafts = next;
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private draftAt(index: number): EditableImportDraft | undefined {
    return index >= 0 && index < this.drafts.length ? this.drafts[index] : undefined;
  }

  private updateDraft(index: number, nextItem: EditableImportDraft): void {
    const copy = this.drafts.slice();
    copy[index] = nextItem;
    this.drafts = copy;
  }

  private selectedCount(): number {
    let count = 0;
    for (let i = 0; i < this.drafts.length; i++) {
      if (this.drafts[i].selected) count++;
    }
    return count;
  }

  private sourceSelected(index: number, option: ImportSourceOption): boolean {
    const chosen = this.draftAt(index)?.source;
    return option.enabled && chosen?.id === option.id && chosen?.label === option.label;
  }

  private hasSource(index: number): boolean {
    return importSourceOptions(this.rows[index]).some((option: ImportSourceOption): boolean =>
      this.sourceSelected(index, option));
  }

  private sourceHint(row: McpDiscoveryRowFull): string {
    if (!importSourceOptions(row).some((option: ImportSourceOption): boolean => option.enabled)) {
      return this.lang === 'zh-CN' ? '无法区分来源，请在电脑上核对配置。' :
        'Cannot identify the source. Check the configuration on your computer.';
    }
    if (row.differentKeys?.length) return chooseMcpKeySource(this.lang);
    return this.lang === 'zh-CN' ? '请选择来源。' : 'Choose a source.';
  }

  private importChoices(): McpImportChoice[] {
    if (this.submitting) return [];
    const choices: McpImportChoice[] = [];
    for (let i = 0; i < this.drafts.length; i++) {
      const draft = this.drafts[i];
      if (!draft.selected) continue;
      const row = this.rows[i];
      if (!row || row.id !== draft.id || !isValidMcpServerName(draft.name.trim())) return [];
      if (!draft.source || !this.hasSource(i)) return [];
      choices.push({
        id: draft.id,
        sourceId: draft.source.id,
        name: draft.name.trim(),
        agents: 'all',
        another: draft.another ? true : undefined,
      });
    }
    return choices;
  }

  private async submitImport(): Promise<void> {
    const choices = this.importChoices();
    if (choices.length === 0) return;
    this.submitting = true;
    this.errorText = '';
    try {
      await this.store.importMcp(this.hostId, choices);
      this.onImported();
      this.onClose();
    } catch {
      this.errorText = yuyuUiCopy(this.lang).importFailed;
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Column({ space: 4 }) {
        Text(this.ms().importTitle)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(this.ms().importSubtitle)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2);
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ left: 18, right: 18, top: 16, bottom: 12 });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 8 });
      }

      List({ space: 10 }) {
        ForEach(this.rows, (row: McpDiscoveryRowFull, idx: number) => {
          ListItem() {
            Column({ space: 8 }) {
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  if (this.draftAt(idx)?.selected === true) {
                    YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.primaryInk });
                  }
                }
                .width(20)
                .height(20)
                .borderRadius(6)
                .backgroundColor(this.draftAt(idx)?.selected === true ? this.palette.primaryBg : Color.Transparent)
                .border({
                  width: 1,
                  color: this.draftAt(idx)?.selected === true ? this.palette.primaryBg : this.palette.lineStrong,
                })
                .onClick((): void => {
                  const cur = this.draftAt(idx);
                  if (cur === undefined) return;
                  this.updateDraft(idx, {
                    id: cur.id,
                    selected: !cur.selected,
                    name: cur.name,
                    source: cur.source,
                    another: cur.another,
                  });
                });

                Column({ space: 2 }) {
                  Text(row.name)
                    .fontSize(scaledFont(14.5, this.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink);
                  Text(importEndpoint(row))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);

              if (!this.hasSource(idx)) {
                Text(this.sourceHint(row))
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.warning);
              }
              if (row.sources.length > 0) {
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(importSourceOptions(row), (src: ImportSourceOption) => {
                    Text(src.label || this.ms().sourceLabel)
                      .fontSize(scaledFont(11, this.textSizeIndex))
                      .fontWeight(this.sourceSelected(idx, src) ? FontWeight.Medium : FontWeight.Normal)
                      .fontColor(this.sourceSelected(idx, src) ? this.palette.control : this.palette.ink2)
                      .padding({ left: 7, right: 7, top: 3, bottom: 3 })
                      .margin({ right: 6, bottom: 4 })
                      .borderRadius(7)
                      .backgroundColor(this.sourceSelected(idx, src) ? this.palette.controlTint : this.palette.subtle)
                      .enabled(src.enabled && !this.submitting)
                      .onClick((): void => {
                        const cur = this.draftAt(idx);
                        if (!src.enabled || cur === undefined || cur.id !== row.id) return;
                        this.updateDraft(idx, {
                          id: cur.id,
                          selected: cur.selected || needsImportSource(row),
                          name: cur.name,
                          source: src,
                          another: cur.another,
                        });
                      });
                  }, (src: ImportSourceOption, index: number): string => `${index}:${src.id}`);
                }
                .width('100%');
              }

              if (this.draftAt(idx)?.selected === true) {
                TextInput({ text: this.draftAt(idx)?.name ?? row.name, placeholder: 'server-name' })
                  .placeholderColor(this.palette.faint)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .backgroundColor(this.palette.subtle)
                  .borderRadius(9)
                  .height(36)
                  .onChange((v: string): void => {
                    const cur = this.draftAt(idx);
                    if (cur === undefined) return;
                    this.updateDraft(idx, {
                      id: cur.id,
                      selected: cur.selected,
                      name: v,
                      source: cur.source,
                      another: cur.another,
                    });
                  });

                if (row.nameConflict || row.existing.length > 0) {
                  Row({ space: 8 }) {
                    Text(row.nameConflict ? this.ms().importNameConflict : this.ms().importAlreadyAdded)
                      .fontSize(scaledFont(12, this.textSizeIndex))
                      .fontColor(this.palette.warning)
                      .layoutWeight(1);
                    Toggle({ type: ToggleType.Switch, isOn: this.draftAt(idx)?.another === true })
                      .selectedColor(this.palette.switchOn)
                      .onChange((isOn: boolean): void => {
                        const cur = this.draftAt(idx);
                        if (cur === undefined) return;
                        this.updateDraft(idx, {
                          id: cur.id,
                          selected: cur.selected,
                          name: cur.name,
                          source: cur.source,
                          another: isOn,
                        });
                      });
                  }
                  .width('100%');
                }
              }
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });
          }
        }, (row: McpDiscoveryRowFull, idx: number): string =>
          `${row.id}:${idx}:${this.draftAt(idx)?.selected}:${this.draftAt(idx)?.source?.id}:${JSON.stringify(importSourceOptions(row))}`);
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 16, right: 16, bottom: 14 });

      Divider().color(this.palette.line).strokeWidth(0.5);
      Row({ space: 10 }) {
        Button(this.ms().cancel)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => this.onClose());
        Button(this.submitting ? this.ms().importing : `${this.ms().importAction} (${this.selectedCount()})`)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(12)
          .enabled(this.importChoices().length > 0)
          .onClick((): void => { void this.submitImport(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}

// MARK: - 2. McpAddSheet (Paste command / URL / JSON config with 200ms debounced preview)

@Component
export struct McpAddSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private inputText: string = '';
  @State private previewing: boolean = false;
  @State private previewRows: McpDiscoveryRowFull[] = [];
  @State private customNames: string[] = [];
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  private debounceTimer: number = -1;
  private previewGen: number = 0;
  onAdded: () => void = () => {};
  onClose: () => void = () => {};

  aboutToDisappear(): void {
    if (this.debounceTimer >= 0) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = -1;
    }
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private schedulePreview(text: string): void {
    if (this.debounceTimer >= 0) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = -1;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      this.previewRows = [];
      this.customNames = [];
      this.errorText = '';
      this.previewing = false;
      return;
    }
    const gen = ++this.previewGen;
    this.debounceTimer = setTimeout((): void => {
      void this.runPreview(trimmed, gen);
    }, 200);
  }

  private async runPreview(trimmed: string, gen: number): Promise<void> {
    this.previewing = true;
    this.errorText = '';
    try {
      const rows = await this.store.previewMcp(this.hostId, trimmed);
      if (gen !== this.previewGen) return;
      this.previewRows = rows;
      this.customNames = rows.map((r: McpDiscoveryRowFull): string => r.name);
    } catch (err) {
      if (gen !== this.previewGen) return;
      this.previewRows = [];
      this.customNames = [];
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      if (gen === this.previewGen) this.previewing = false;
    }
  }

  private canAdd(): boolean {
    if (this.submitting || this.previewRows.length === 0) return false;
    for (let i = 0; i < this.customNames.length; i++) {
      if (!isValidMcpServerName(this.customNames[i].trim())) return false;
    }
    return true;
  }

  private async submitAdd(): Promise<void> {
    if (!this.canAdd()) return;
    this.submitting = true;
    this.errorText = '';
    try {
      const choices: McpImportChoice[] = [];
      for (let i = 0; i < this.previewRows.length; i++) {
        choices.push({
          id: this.previewRows[i].id,
          name: (this.customNames[i] ?? this.previewRows[i].name).trim(),
          agents: 'all',
        });
      }
      await this.store.addMcp(this.hostId, choices);
      this.onAdded();
      this.onClose();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Column({ space: 4 }) {
        Text(this.ms().addServerTitle)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(this.ms().addServerHint)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2);
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ left: 18, right: 18, top: 16, bottom: 12 });

      Scroll() {
        Column({ space: 12 }) {
          TextArea({ text: this.inputText, placeholder: this.ms().addServerPlaceholder })
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .borderRadius(12)
            .constraintSize({ minHeight: 110, maxHeight: 200 })
            .width('100%')
            .onChange((val: string): void => {
              this.inputText = val;
              this.schedulePreview(val);
            });

          if (this.previewing) {
            Row({ space: 8 }) {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 14 });
              Text(this.ms().checking)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%');
          }

          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .width('100%');
          }

          ForEach(this.previewRows, (row: McpDiscoveryRowFull, idx: number) => {
            Column({ space: 6 }) {
              TextInput({ text: this.customNames[idx] ?? row.name, placeholder: 'server-name' })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .height(38)
                .onChange((v: string): void => {
                  const next = this.customNames.slice();
                  next[idx] = v;
                  this.customNames = next;
                });
              Text(row.spec.type === 'stdio'
                ? formatMcpCommandLine(row.spec.command ?? '', row.spec.args)
                : (row.spec.url ?? ''))
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .width('100%');
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });
          }, (row: McpDiscoveryRowFull, idx: number): string => `${row.id}:${idx}`);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 16 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');

      Divider().color(this.palette.line).strokeWidth(0.5);
      Row({ space: 10 }) {
        Button(this.ms().cancel)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => this.onClose());
        Button(this.submitting ? this.ms().adding : this.ms().addAction)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(12)
          .enabled(this.canAdd())
          .onClick((): void => { void this.submitAdd(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}

// MARK: - 3. McpKeysSheet (Configure secret headers/env in computer keychain)

interface KeyFieldItem {
  name: string;
  description: string;
  isSet: boolean;
  /** Saved for another address or command, and not confirmed on the computer yet. */
  isHeld: boolean;
  value: string;
}

@Component
export struct McpKeysSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop server: McpLibraryServer;
  @Prop configuredKeys: string[] = [];
  @Prop heldKeys: string[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private fields: KeyFieldItem[] = [];
  @State private saving: boolean = false;
  @State private errorText: string = '';
  onSaved: () => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    const items: KeyFieldItem[] = [];
    const seen = new Set<string>();
    const addSpecs = (list: McpSpecHeaderOrEnv[]): void => {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!s.input && s.secret !== true) continue;
        if (seen.has(s.name)) continue;
        seen.add(s.name);
        const isHeld = this.heldKeys.indexOf(s.name) >= 0;
        items.push({
          name: s.name,
          description: s.description ?? '',
          isSet: isHeld || this.configuredKeys.indexOf(s.name) >= 0,
          isHeld,
          value: '',
        });
      }
    };
    addSpecs(this.server.spec.headers);
    addSpecs(this.server.spec.env);
    for (let i = 0; i < this.configuredKeys.length; i++) {
      const k = this.configuredKeys[i];
      if (!seen.has(k)) {
        seen.add(k);
        items.push({ name: k, description: '', isSet: true, isHeld: false, value: '' });
      }
    }
    this.fields = items;
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private async saveKeys(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.errorText = '';
    try {
      const values: Record<string, string | null> = {};
      let hasChange = false;
      for (let i = 0; i < this.fields.length; i++) {
        const f = this.fields[i];
        if (f.value.length > 0) {
          values[f.name] = f.value;
          hasChange = true;
        }
      }
      if (hasChange) {
        await this.store.setMcpKeys(this.hostId, this.server.id, values);
      }
      this.onSaved();
      this.onClose();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.saving = false;
    }
  }

  private async clearKey(name: string): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.errorText = '';
    try {
      const values: Record<string, string | null> = {};
      values[name] = null;
      await this.store.setMcpKeys(this.hostId, this.server.id, values);
      const next = this.fields.map((f: KeyFieldItem): KeyFieldItem => ({
        name: f.name,
        description: f.description,
        isSet: f.name === name ? false : f.isSet,
        isHeld: f.name === name ? false : f.isHeld,
        value: f.name === name ? '' : f.value,
      }));
      this.fields = next;
      this.onSaved();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Column({ space: 4 }) {
        Text(`${this.ms().keysTitle} · ${this.server.title}`)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(this.ms().keysSubtitle)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink2);
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ left: 18, right: 18, top: 16, bottom: 12 });

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .padding({ left: 18, right: 18, bottom: 8 })
          .width('100%');
      }

      Scroll() {
        Column({ space: 10 }) {
          ForEach(this.fields, (field: KeyFieldItem, idx: number) => {
            Column({ space: 6 }) {
              Row({ space: 8 }) {
                Text(field.name)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                if (field.isHeld) {
                  Text(yuyuUiCopy(this.lang).mcpKeyHeld)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                if (field.isSet) {
                  Text(this.ms().clearSelection)
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.palette.danger)
                    .onClick((): void => { void this.clearKey(field.name); });
                }
              }
              .width('100%');

              if (field.description.length > 0) {
                Text(field.description)
                  .fontSize(scaledFont(12, this.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }

              TextInput({
                text: field.value,
                placeholder: field.isSet ? '••••••••••••' : 'Paste secret value',
              })
                .placeholderColor(this.palette.faint)
                .type(InputType.Password)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .height(38)
                .onChange((v: string): void => {
                  const next = this.fields.slice();
                  next[idx] = {
                    name: field.name,
                    description: field.description,
                    isSet: field.isSet,
                    isHeld: field.isHeld,
                    value: v,
                  };
                  this.fields = next;
                });
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });
          }, (field: KeyFieldItem): string => `${field.name}:${field.isSet}:${field.isHeld}`);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 16 });
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');

      Divider().color(this.palette.line).strokeWidth(0.5);
      Row({ space: 10 }) {
        Button(this.ms().cancel)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .onClick((): void => this.onClose());
        Button(this.saving ? this.ms().saving : this.ms().save)
          .layoutWeight(1)
          .height(42)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(12)
          .enabled(!this.saving)
          .onClick((): void => { void this.saveKeys(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}

// MARK: - 4. McpConnectSheet (OAuth browser / device-code flow)

@Component
export struct McpConnectSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop serverId: string = '';
  @Prop serverName: string = '';
  @Prop serverUrl: string = '';
  @Prop oauthFlow: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State private loading: boolean = false;
  @State private reopening: boolean = false;
  @State private hostOpenUnavailable: boolean = false;
  @State private start: McpConnectStart | null = null;
  @State private connected: boolean = false;
  @State private errorText: string = '';
  private unsubEvents: HostEventUnsubscribe | null = null;
  onConnected: () => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.unsubEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      const parsed = parseMarketWireEvent(ev.type, ev.raw);
      if (parsed !== null && parsed.kind === 'market.connectionChanged' && parsed.serverId === this.serverId) {
        if (parsed.connection?.state === 'connected') {
          this.connected = true;
          this.onConnected();
        } else if (parsed.error !== undefined && parsed.error.length > 0) {
          this.errorText = parsed.error;
        }
      }
    });
    if (this.oauthFlow === 'device') {
      void this.beginConnect();
    }
  }

  aboutToDisappear(): void {
    if (this.unsubEvents !== null) {
      this.unsubEvents();
      this.unsubEvents = null;
    }
    if (!this.connected && this.start !== null && this.start.loginId.length > 0) {
      void this.store.cancelConnectMcp(this.hostId, this.start.loginId);
    }
  }

  private ms(): McpStrings {
    return mcpStrings(this.lang);
  }

  private hostName(): string {
    const host = this.store.hostById(this.hostId);
    if (host !== undefined && host.name.length > 0) return host.name;
    return this.lang === 'zh-CN' ? '电脑' : 'computer';
  }

  private domainLabel(): string {
    const candidates: Array<string | undefined> = [
      this.start?.url,
      this.serverUrl,
      this.start?.verificationUri,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const domain = extractDomainLabel(candidates[i]);
      if (domain.length > 0 && domain !== 'localhost' && domain !== '127.0.0.1' && domain !== '[::1]') {
        return domain;
      }
    }
    return this.serverName.length > 0 ? this.serverName : this.serverId;
  }

  private isOpenedOnHost(): boolean {
    return this.start?.openedOnHost === true && !this.hostOpenUnavailable;
  }

  private copySignInLink(): void {
    const url = this.start?.url ?? '';
    if (url.length === 0) return;
    copyClipboardText(url);
    this.store.showToast(this.ms().copied);
  }

  private fallbackCopySignInLink(): void {
    this.hostOpenUnavailable = true;
    const url = this.start?.url ?? '';
    if (url.length > 0) {
      copyClipboardText(url);
      this.store.showToast(this.ms().connectFallbackCopiedToast.replace('{host}', this.hostName()));
    }
  }

  private async beginConnect(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.errorText = '';
    this.hostOpenUnavailable = false;
    try {
      const openOnHost = this.oauthFlow !== 'device';
      const res = await this.store.marketConnect(this.hostId, this.serverId, openOnHost);
      this.start = res;
      if (res !== null && res.kind === 'open') {
        this.connected = true;
        this.onConnected();
      }
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  private async reopenOnHost(): Promise<void> {
    if (this.reopening) return;
    const loginId = this.start?.loginId ?? '';
    if (loginId.length === 0) {
      this.fallbackCopySignInLink();
      return;
    }
    this.reopening = true;
    this.errorText = '';
    try {
      const res = await this.store.marketOpenConnect(this.hostId, loginId);
      if (res.opened) {
        this.store.showToast(
          this.ms().connectReopenedToast
            .replace('{domain}', this.domainLabel())
            .replace('{host}', this.hostName()),
        );
      } else {
        this.fallbackCopySignInLink();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUnknownMethodError(msg)) {
        this.fallbackCopySignInLink();
      } else if (isNotFoundRpcError(msg)) {
        await this.beginConnect();
      } else {
        this.errorText = msg;
      }
    } finally {
      this.reopening = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Text(this.start !== null && this.start.kind === 'browser' && !this.connected
        ? this.ms().connectWaitingTitle.replace('{host}', this.hostName())
        : this.ms().connectTitle.replace('{name}', this.serverName))
        .fontSize(scaledFont(18, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .width('100%');

      if (this.connected) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 22, tint: this.palette.success });
          Text(this.ms().signInComplete)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.success);
        }
        .width('100%')
        .padding({ top: 12, bottom: 12 });
      } else if (this.loading) {
        Row({ space: 10 }) {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 18 });
          Text(this.ms().waitingForSignIn)
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
        .width('100%')
        .padding({ top: 12, bottom: 12 });
      } else if (this.start === null) {
        Text(this.ms().connectBrowserPromptBody.replace('{host}', this.hostName()))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .lineHeight(20)
          .width('100%');
      } else if (this.start.kind === 'device') {
        Text(this.ms().connectDeviceBody)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');

        if (this.start.userCode !== undefined && this.start.userCode.length > 0) {
          Column({ space: 8 }) {
            Text(this.start.userCode)
              .fontSize(scaledFont(24, this.textSizeIndex))
              .fontWeight(700)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .letterSpacing(3);
            Button(this.ms().copyCode)
              .height(36)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint)
              .borderRadius(10)
              .onClick((): void => {
                if (this.start?.userCode !== undefined) {
                  copyClipboardText(this.start.userCode);
                  this.store.showToast(this.ms().copied);
                }
              });
          }
          .width('100%')
          .padding(16)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line });
        }

        if ((this.start.verificationUri ?? '').length > 0) {
          Button(this.ms().openSignInPage)
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              const targetUrl = this.start?.verificationUri ?? '';
              if (targetUrl.length > 0) this.store.requestOpenExternalLink(targetUrl);
            });
        }

        Row({ space: 8 }) {
          TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 14 });
          Text(this.ms().waitingForSignIn)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%');
      } else {
        Text((this.isOpenedOnHost()
          ? this.ms().connectWaitingOpenedBody
          : this.ms().connectWaitingManualBody)
          .replace('{domain}', this.domainLabel())
          .replace('{host}', this.hostName()))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontColor(this.palette.ink2)
          .lineHeight(20)
          .width('100%');

        Row({ space: 8 }) {
          TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 14 });
          Text(this.ms().waitingForSignIn)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%');
      }

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      Blank();

      Column({ space: 10 }) {
        if (!this.connected && !this.loading && this.start === null) {
          Button(this.ms().connectContinueOnHost.replace('{host}', this.hostName()))
            .type(ButtonType.Capsule)
            .width('100%')
            .height(40)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.control)
            .onClick((): void => {
              void this.beginConnect();
            });
        } else if (!this.connected && !this.loading && this.start !== null && this.start.kind === 'browser') {
          if (this.isOpenedOnHost()) {
            Button(this.ms().connectOpenAgain.replace('{domain}', this.domainLabel()))
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .backgroundColor(this.palette.control)
              .enabled(!this.reopening)
              .onClick((): void => {
                void this.reopenOnHost();
              });
            if ((this.start.url ?? '').length > 0) {
              Button(this.ms().connectCopySignInLink)
                .type(ButtonType.Capsule)
                .width('100%')
                .height(40)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.subtle)
                .onClick((): void => {
                  this.copySignInLink();
                });
            }
          } else if ((this.start.url ?? '').length > 0) {
            Button(this.ms().connectCopySignInLink)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .backgroundColor(this.palette.control)
              .onClick((): void => {
                this.copySignInLink();
              });
          }
        }

        Button(this.connected ? this.ms().done : this.ms().cancel)
          .type(ButtonType.Capsule)
          .width('100%')
          .height(40)
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.connected ? '#FFFFFF' : this.palette.ink)
          .backgroundColor(this.connected ? this.palette.control : this.palette.subtle)
          .onClick((): void => this.onClose());
      }
      .width('100%');
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: 24 })
    .backgroundColor(this.palette.desk);
  }
}
