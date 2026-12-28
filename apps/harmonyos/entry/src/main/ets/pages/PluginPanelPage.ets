// Native Plugin Panels & `Add a panel` Sheet (1:1 parity with hi-fi `g6-workbench` & iOS PR #222):
// - PluginPanelPage: fetches `plugins.list` + `plugins.viewData`, renders Format-1 views
//   (`list`, `detail`, `form`, `actions`, `needs-setup`, `error`, `unsupported`), handles `action.open`
//   drill-down stack, confirmation dialog for destructive/confirm actions, and `plugins.viewAction` execution.
// - AddPluginPanelSheet: lists installed plugins with `pane: true`, displays each plugin's own `PluginPanelMark`,
//   `Opened` / amber `Needs setup` badges, footnote, and Marketplace link row.

import { parseMarkdown } from '@yuyu/kit';
import type { MarkdownBlock } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  buildPluginViewActionParams,
  buildPluginViewDataParams,
  getOpenedPluginPanelIds,
  listPluginPanelEntries,
  markPluginPanelOpened,
  parseInstalledPluginsWithViews,
  parsePluginViewActionResult,
  parsePluginViewResult,
  pluginPanelTitle,
  pluginViewDeclDescription,
  pluginViewDeclTitle,
  pluginViewIconKey,
} from '../state/PluginPanelProtocol';
import type {
  InstalledPluginPanelMeta,
  PluginActionsContent,
  PluginDetailContent,
  PluginFormChoiceOption,
  PluginFormContent,
  PluginFormField,
  PluginFormValue,
  PluginListContent,
  PluginPanelEntry,
  PluginUnsupportedContent,
  PluginViewAction,
  PluginViewBadge,
  PluginViewContent,
  PluginViewError,
  PluginViewField,
  PluginViewRow,
  PluginViewTone,
} from '../state/PluginPanelProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY } from '../theme/Typography';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { HostMarkdownText } from '../components/ArtifactLinkHosts';
import { PluginPanelMark } from '../components/PluginPanelMark';
import { TurnDots } from '../components/TurnDots';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from '../components/BackStep';

interface PluginViewNavEntry {
  viewId: string;
  params: Record<string, string>;
  title: string;
}

interface PendingActionConfirm {
  version: number;
  action: PluginViewAction;
  rowId?: string;
}

function fmtTemplate(template: string, key: string, value: string): string {
  return template.split(`{${key}}`).join(value);
}

// MARK: - Native Plugin Panel Page

@Component
export struct PluginPanelPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onTargetChanged') hostId: string = '';
  @Prop @Watch('onTargetChanged') pluginId: string = '';
  @Prop @Watch('onTargetChanged') viewId: string = '';
  @Prop initialTitle: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;
  onOpenPluginSettings?: (pluginId: string) => void;

  @State private loading: boolean = true;
  @State private acting: boolean = false;
  @State private refreshing: boolean = false;
  @State private pluginMeta: InstalledPluginPanelMeta | null = null;
  @State private content: PluginViewContent | null = null;
  @State private loadError: PluginViewError | null = null;
  @State private navStack: PluginViewNavEntry[] = [];
  @State private updatedAtText: string = '';
  @State private formBools: Record<string, boolean> = {};
  @State private formStrings: Record<string, string> = {};
  @State private pendingConfirm: PendingActionConfirm | null = null;
  @State private confirmOpen: boolean = false;

  @State private version: number = 0;
  private target: string = '';
  private closed: boolean = false;

  aboutToAppear(): void {
    this.closed = false;
    this.resetAndLoad();
  }

  aboutToDisappear(): void {
    this.closed = true;
  }

  onTargetChanged(): void {
    if (!this.closed) this.resetAndLoad();
  }

  private viewKey(): string {
    const nav = this.activeNav();
    return JSON.stringify([this.hostId, this.pluginId, this.viewId, nav.viewId, nav.params]);
  }

  private current(version: number): boolean {
    return !this.closed && this.version === version && this.target === this.viewKey();
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'the computer');
  }

  private activeNav(): PluginViewNavEntry {
    if (this.navStack.length > 0) {
      return this.navStack[this.navStack.length - 1];
    }
    return { viewId: this.viewId, params: {}, title: this.initialTitle };
  }

  private displayTitle(): string {
    const nav = this.activeNav();
    if (nav.title.length > 0) return nav.title;
    if (this.pluginMeta !== null) {
      const decl = this.pluginMeta.views.find((v): boolean => v.id === nav.viewId);
      if (decl !== undefined) return pluginViewDeclTitle(decl, this.language);
      return pluginPanelTitle(this.pluginMeta, this.language);
    }
    return this.pluginId;
  }

  private pluginDisplayName(): string {
    if (this.pluginMeta !== null) return pluginPanelTitle(this.pluginMeta, this.language);
    return this.pluginId;
  }

  private resetAndLoad(): void {
    this.pluginMeta = null;
    this.refreshing = false;
    this.navStack = [{ viewId: this.viewId, params: {}, title: this.initialTitle }];
    void this.loadAll();
  }

  private formatClockNow(): string {
    const d = new Date();
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`;
  }

  async loadAll(includePlugin: boolean = true): Promise<void> {
    if (this.closed) return;
    // A view can be revisited with identical parameters before its previous read completes.
    const version = ++this.version;
    this.target = this.viewKey();
    const nav = this.activeNav();
    this.loading = true;
    this.acting = false;
    this.confirmOpen = false;
    this.pendingConfirm = null;
    this.content = null;
    this.loadError = null;
    this.updatedAtText = '';
    this.formBools = {};
    this.formStrings = {};
    try {
      if (!this.hostId || !this.pluginId) return;
      if (includePlugin) {
        const list = await this.store.requestHost(this.hostId, 'plugins.list', null).catch((): Object | null => null);
        if (!this.current(version)) return;
        const metas = parseInstalledPluginsWithViews(list, this.language);
        this.pluginMeta = metas.find((m: InstalledPluginPanelMeta): boolean => m.id === this.pluginId) ?? null;
        if (this.pluginMeta?.state === 'needs-setup') return;
      }
      if (!nav.viewId) return;
      const raw = await this.store.requestHost(
        this.hostId,
        'plugins.viewData',
        buildPluginViewDataParams(this.pluginId, nav.viewId, nav.params),
      );
      if (!this.current(version)) return;
      const parsed = parsePluginViewResult(raw);
      if (parsed.ok && parsed.view !== undefined) {
        this.content = parsed.view;
        this.updatedAtText = this.formatClockNow();
        if (parsed.view.kind === 'form') this.seedFormState(parsed.view as PluginFormContent);
      } else {
        this.loadError = parsed.error ?? { code: 'failed', rawCode: 'failed' };
      }
    } catch (err) {
      if (!this.current(version)) return;
      this.loadError = {
        code: 'request_failed',
        rawCode: 'request_failed',
        detail: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (this.current(version)) {
        this.loading = false;
        this.refreshing = false;
      }
    }
  }

  private seedFormState(form: PluginFormContent): void {
    const nextBools: Record<string, boolean> = {};
    const nextStrings: Record<string, string> = {};
    for (let i = 0; i < form.fields.length; i++) {
      const f = form.fields[i];
      if (f.type === 'switch') {
        nextBools[f.key] = f.boolValue;
      } else {
        nextStrings[f.key] = f.stringValue;
      }
    }
    this.formBools = nextBools;
    this.formStrings = nextStrings;
  }

  private setFormBool(key: string, val: boolean): void {
    const next: Record<string, boolean> = {};
    const keys = Object.keys(this.formBools);
    for (let i = 0; i < keys.length; i++) next[keys[i]] = this.formBools[keys[i]];
    next[key] = val;
    this.formBools = next;
  }

  private setFormString(key: string, val: string): void {
    const next: Record<string, string> = {};
    const keys = Object.keys(this.formStrings);
    for (let i = 0; i < keys.length; i++) next[keys[i]] = this.formStrings[keys[i]];
    next[key] = val;
    this.formStrings = next;
  }

  private collectFormValues(form: PluginFormContent): Record<string, PluginFormValue> {
    const out: Record<string, PluginFormValue> = {};
    for (let i = 0; i < form.fields.length; i++) {
      const f = form.fields[i];
      if (f.type === 'switch') {
        out[f.key] = { kind: 'bool', boolValue: this.formBools[f.key] === true };
      } else {
        out[f.key] = { kind: 'string', stringValue: this.formStrings[f.key] ?? '' };
      }
    }
    return out;
  }

  private pushSubView(viewId: string, params: Record<string, string>, title: string): void {
    this.navStack = this.navStack.concat([{ viewId, params, title }]);
    void this.loadAll(false);
  }

  private popSubView(): void {
    if (this.navStack.length > 1) {
      this.navStack = this.navStack.slice(0, this.navStack.length - 1);
      void this.loadAll(false);
    } else {
      this.onClose?.();
    }
  }

  private triggerAction(version: number, action: PluginViewAction, rowId?: string): void {
    if (!this.current(version) || this.loading || action.disabled || this.acting) return;
    if (action.open !== undefined) {
      this.pushSubView(action.open.view, action.open.params, action.label);
      return;
    }
    if ((action.confirm ?? '').length > 0 || action.destructive) {
      this.pendingConfirm = { version, action, rowId };
      this.confirmOpen = true;
      return;
    }
    void this.executeAction(version, action, rowId);
  }

  private async executeAction(version: number, action: PluginViewAction, rowId?: string,
    formValues?: Record<string, PluginFormValue>): Promise<void> {
    if (!this.current(version) || this.loading || action.disabled || this.acting) return;
    this.acting = true;
    const nav = this.activeNav();
    try {
      const raw = await this.store.requestHost(
        this.hostId,
        'plugins.viewAction',
        buildPluginViewActionParams(this.pluginId, nav.viewId, action.id, nav.params, rowId, formValues),
        undefined, (): boolean => this.current(version), 'noReplay',
      );
      if (!this.current(version)) return;
      const res = parsePluginViewActionResult(raw);
      if (res.ok) {
        if ((res.notice ?? '').length > 0) {
          this.store.showToast(res.notice!);
        }
        if (res.open !== undefined) {
          this.pushSubView(res.open.view, res.open.params, action.label);
        } else {
          await this.loadAll(false);
        }
      } else {
        this.store.showToast(res.error?.detail ?? this.copy().pluginActionFailed);
      }
    } catch (err) {
      if (this.current(version)) this.store.showToast(err instanceof Error ? err.message : this.copy().pluginActionFailed);
    } finally {
      if (this.current(version)) this.acting = false;
    }
  }

  private badgeBg(tone: PluginViewTone): string {
    if (tone === 'info') return this.palette.controlTint;
    if (tone === 'success') return this.palette.successTint;
    if (tone === 'warning') return this.palette.warningTint;
    if (tone === 'danger') return this.palette.dangerTint;
    return this.palette.subtle;
  }

  private badgeFg(tone: PluginViewTone): string {
    if (tone === 'info') return this.palette.control;
    if (tone === 'success') return this.palette.success;
    if (tone === 'warning') return this.palette.warning;
    if (tone === 'danger') return this.palette.danger;
    return this.palette.ink2;
  }

  private errorMessage(err: PluginViewError): string {
    const c = this.copy();
    if (err.code === 'not_found') return c.pluginViewMissing;
    if (err.code === 'crashed') return c.pluginScriptStopped;
    if (err.code === 'timeout') return c.pluginTimeout;
    if (err.code === 'unavailable' || err.code === 'disabled') {
      return fmtTemplate(c.pluginUnavailableHost, 'host', this.hostName());
    }
    return err.detail ?? c.pluginCouldNotLoad;
  }

  @Builder
  private RowActions(version: number, row: PluginViewRow) {
    Menu() {
      ForEach(row.actions, (action: PluginViewAction) => {
        MenuItem({ content: action.label })
          .enabled(!action.disabled && !this.acting)
          .onClick((): void => this.triggerAction(version, action, row.id));
      }, (action: PluginViewAction): string => action.id);
    }
  }

  @Builder
  private ScopeHeader(version: number, scope: string[], actions: PluginViewAction[]) {
    if (scope.length > 0 || actions.length > 0) {
      Row({ space: 8 }) {
        if (scope.length > 0) {
          Text(scope.join(' · '))
            .fontSize(12)
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        } else {
          Blank().layoutWeight(1);
        }
        ForEach(actions.slice(0, 2), (act: PluginViewAction) => {
          Button(act.label)
            .height(28)
            .fontSize(12)
            .fontWeight(act.primary ? 600 : FontWeight.Medium)
            .fontColor(act.primary ? this.palette.onFill : (act.destructive ? this.palette.dangerStrong : this.palette.ink))
            .backgroundColor(act.primary ? this.palette.control : (act.destructive ? this.palette.dangerTint : this.palette.subtle))
            .borderRadius(999)
            .enabled(!act.disabled && !this.acting)
            .onClick((): void => this.triggerAction(version, act));
        }, (a: PluginViewAction): string => a.id);
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 8 })
      .alignItems(VerticalAlign.Center);
    }
  }

  @Builder
  private BadgeStrip(badges: PluginViewBadge[]) {
    if (badges.length > 0) {
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(badges, (b: PluginViewBadge, idx: number) => {
          Text(b.text)
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.badgeFg(b.tone))
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .margin({ right: 5, top: 3 })
            .borderRadius(999)
            .backgroundColor(this.badgeBg(b.tone));
        }, (b: PluginViewBadge, idx: number): string => `${idx}:${b.text}:${b.tone}`);
      }.width('100%');
    }
  }

  @Builder
  private ListRow(version: number, row: PluginViewRow) {
    Row({ space: 10 }) {
      if (pluginViewIconKey(row.icon) !== null) {
        YuyuIcon({ icon: pluginViewIconKey(row.icon)!, iconSize: 16, tint: this.palette.ink2 });
      }
      Column({ space: 3 }) {
        Text(row.title)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontFamily(row.mono ? MONO_FONT_FAMILY : '')
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if ((row.subtitle ?? '').length > 0) {
          Text(row.subtitle!)
            .fontSize(12)
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        this.BadgeStrip(row.badges);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if ((row.end ?? '').length > 0) {
        Text(row.end!)
          .fontSize(11.5)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3);
      }

      if (row.actions.length === 1 && row.actions[0].open !== undefined) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
      } else if (row.actions.length > 0) {
        Text('•••')
          .fontSize(13).fontColor(this.palette.ink3).padding(6)
          .bindMenu(this.RowActions(version, row));
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      const openAct = row.actions.find((a: PluginViewAction): boolean => a.open !== undefined);
      if (openAct !== undefined) {
        this.triggerAction(version, openAct, row.id);
      } else if (row.actions.length === 1) {
        this.triggerAction(version, row.actions[0], row.id);
      }
    });
  }

  @Builder
  private ListViewBody(version: number, list: PluginListContent) {
    Column({ space: 0 }) {
      this.ScopeHeader(version, list.scope, list.actions);

      if (list.rows.length === 0) {
        Column({ space: 8 }) {
          PluginPanelMark({
            pluginId: this.pluginId,
            title: this.pluginDisplayName(),
            iconUrl: this.pluginMeta?.icon ?? '',
            markSize: 40,
            palette: this.palette,
          });
          Text(list.empty?.title ?? this.copy().pluginEmptyTitle)
            .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
          Text(list.empty?.description ?? this.copy().pluginEmptyDetail)
            .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 8 }) {
            ForEach(list.rows, (row: PluginViewRow) => {
              if (row.actions.length > 0) {
                Stack() {
                  this.ListRow(version, row);
                }
                .width('100%')
                .bindContextMenu(this.RowActions(version, row), ResponseType.LongPress);
              } else {
                this.ListRow(version, row);
              }
            }, (row: PluginViewRow): string => JSON.stringify(row));

            if (list.truncated) {
              Text(fmtTemplate(this.copy().pluginShowingFirst, 'count', `${list.rows.length}`))
                .fontSize(11.5).fontColor(this.palette.ink3).padding({ top: 4 });
            }
            this.PanelFooter();
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 6, bottom: 24 });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      }
    }
    .height('100%')
    .width('100%');
  }

  @Builder
  private DetailViewBody(version: number, detail: PluginDetailContent) {
    Stack({ alignContent: Alignment.Bottom }) {
      Scroll() {
        Column({ space: 12 }) {
          if (detail.scope.length > 0) {
            Text(detail.scope.join(' · ')).fontSize(12).fontColor(this.palette.ink3).width('100%');
          }
          if ((detail.title ?? '').length > 0) {
            Text(detail.title!).fontSize(18).fontWeight(700).fontColor(this.palette.ink).width('100%');
          }
          if ((detail.subtitle ?? '').length > 0) {
            Text(detail.subtitle!).fontSize(13).fontColor(this.palette.ink2).width('100%');
          }
          this.BadgeStrip(detail.badges);

          if (detail.fields.length > 0) {
            Column({ space: 0 }) {
              ForEach(detail.fields, (f: PluginViewField, idx: number) => {
                Column({ space: 0 }) {
                  if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 12 });
                  Row({ space: 10 }) {
                    Text(f.label).fontSize(12.5).fontColor(this.palette.ink3).layoutWeight(1);
                    Text(f.value)
                      .fontSize(13)
                      .fontFamily(f.mono ? MONO_FONT_FAMILY : '')
                      .fontColor(this.palette.ink)
                      .textAlign(TextAlign.End);
                  }
                  .width('100%')
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 });
                }
              }, (f: PluginViewField, idx: number): string => `${idx}:${f.label}:${f.value}`);
            }
            .width('100%')
            .borderRadius(12)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.lineSubtle });
          }

          if ((detail.body ?? '').length > 0) {
            HostMarkdownText({
              store: this.store,
              hostId: this.hostId,
              blocks: parseMarkdown(detail.body!) as MarkdownBlock[],
              palette: this.palette,
              language: this.language,
              textSizeIndex: this.store.textSizeIndex,
              isDark: this.isDark,
            });
          }

          this.PanelFooter();
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: detail.actions.length > 0 ? 84 : 24 })
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .width('100%')
      .height('100%');

      if (detail.actions.length > 0) {
        Row({ space: 8 }) {
          ForEach(detail.actions, (act: PluginViewAction) => {
            Button(act.label)
              .height(38)
              .layoutWeight(1)
              .fontSize(13.5)
              .fontWeight(act.primary ? 600 : FontWeight.Medium)
              .fontColor(act.primary ? this.palette.onFill : (act.destructive ? this.palette.dangerStrong : this.palette.ink))
              .backgroundColor(act.primary ? this.palette.control : (act.destructive ? this.palette.dangerTint : this.palette.subtle))
              .borderRadius(999)
              .enabled(!act.disabled && !this.acting)
              .onClick((): void => this.triggerAction(version, act));
          }, (a: PluginViewAction): string => a.id);
        }
        .width('92%')
        .padding(8)
        .margin({ bottom: 16 })
        .borderRadius(999)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.card,
        })
        .border({ width: 0.5, color: this.palette.line })
        .shadow({ radius: 14, color: '#24000000', offsetY: 4 });
      }
    }
    .height('100%')
    .width('100%');
  }

  @Builder
  private FormViewBody(version: number, form: PluginFormContent) {
    Scroll() {
      Column({ space: 14 }) {
        if (form.scope.length > 0) {
          Text(form.scope.join(' · ')).fontSize(12).fontColor(this.palette.ink3).width('100%');
        }
        ForEach(form.fields, (field: PluginFormField) => {
          Column({ space: 6 }) {
            if (field.type === 'switch') {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(field.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                  if ((field.description ?? '').length > 0) {
                    Text(field.description!).fontSize(12).fontColor(this.palette.ink3);
                  }
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: this.formBools[field.key] === true })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean): void => { if (this.current(version)) this.setFormBool(field.key, isOn); });
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .alignItems(VerticalAlign.Center);
            } else if (field.type === 'choice') {
              Text(field.label).fontSize(13).fontWeight(600).fontColor(this.palette.ink).width('100%');
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(field.options, (opt: PluginFormChoiceOption) => {
                  Text(opt.label)
                    .fontSize(12.5)
                    .fontWeight((this.formStrings[field.key] ?? '') === opt.value ? 600 : FontWeight.Normal)
                    .fontColor((this.formStrings[field.key] ?? '') === opt.value ? this.palette.onFill : this.palette.ink)
                    .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                    .margin({ right: 8, bottom: 8 })
                    .borderRadius(999)
                    .backgroundColor((this.formStrings[field.key] ?? '') === opt.value ? this.palette.control : this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .onClick((): void => { if (this.current(version)) this.setFormString(field.key, opt.value); });
                }, (opt: PluginFormChoiceOption): string => opt.value);
              }.width('100%');
            } else {
              Text(field.label).fontSize(13).fontWeight(600).fontColor(this.palette.ink).width('100%');
              TextInput({
                text: this.formStrings[field.key] ?? '',
                placeholder: field.placeholder ?? '',
              })
                .placeholderColor(this.palette.faint)
                .fontSize(14)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .padding(12)
                .onChange((v: string): void => { if (this.current(version)) this.setFormString(field.key, v); });
              if ((field.description ?? '').length > 0) {
                Text(field.description!).fontSize(11.5).fontColor(this.palette.ink3).width('100%');
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start);
        }, (field: PluginFormField): string => field.key);

        Button(form.submit.label.length > 0 ? form.submit.label : yuyuUiCopy(this.language).pluginSubmit)
          .height(42)
          .width('100%')
          .fontSize(14.5)
          .fontWeight(600)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(12)
          .enabled(!form.submit.disabled && !this.acting)
          .onClick((): void => {
            void this.executeAction(version, form.submit, undefined, this.collectFormValues(form));
          });

        this.PanelFooter();
      }
      .width('100%')
      .padding(16);
    }
    .align(Alignment.Top)
    .layoutWeight(1)
    .width('100%');
  }

  @Builder
  private ActionsViewBody(version: number, actionsView: PluginActionsContent) {
    Scroll() {
      Column({ space: 12 }) {
        if (actionsView.scope.length > 0) {
          Text(actionsView.scope.join(' · ')).fontSize(12).fontColor(this.palette.ink3).width('100%');
        }
        if ((actionsView.text ?? '').length > 0) {
          Text(actionsView.text!).fontSize(14).lineHeight(21).fontColor(this.palette.ink2).width('100%');
        }
        ForEach(actionsView.actions, (act: PluginViewAction) => {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(act.label)
                .fontSize(14.5).fontWeight(600)
                .fontColor(act.destructive ? this.palette.dangerStrong : (act.primary ? this.palette.control : this.palette.ink));
              if ((act.description ?? '').length > 0) {
                Text(act.description!).fontSize(12).fontColor(this.palette.ink3);
              }
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
          }
          .width('100%')
          .padding(14)
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: act.destructive ? this.palette.dangerBorder : this.palette.lineSubtle })
          .alignItems(VerticalAlign.Center)
          .enabled(!act.disabled && !this.acting)
          .onClick((): void => this.triggerAction(version, act));
        }, (a: PluginViewAction): string => a.id);

        this.PanelFooter();
      }
      .width('100%')
      .padding(16);
    }
    .align(Alignment.Top)
    .layoutWeight(1)
    .width('100%');
  }

  @Builder
  private PanelFooter() {
    Row({ space: 8 }) {
      Text(fmtTemplate(this.copy().pluginFromFooter, 'name', this.pluginDisplayName()))
        .fontSize(11.5).fontColor(this.palette.ink3).layoutWeight(1);
      if (this.updatedAtText.length > 0) {
        Text(fmtTemplate(this.copy().pluginUpdatedAt, 'time', this.updatedAtText))
          .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.faint);
      }
    }
    .width('100%')
    .padding({ top: 10, bottom: 6 });
  }

  @Builder
  private ConfirmActionSheet() {
    ForEach([this.version], (version: number) => {
      this.ConfirmViewAction(version);
    }, (version: number): string => String(version));
  }

  @Builder
  private ConfirmViewAction(version: number) {
    Column({ space: 14 }) {
      Text(this.pendingConfirm?.action.label ?? this.copy().pluginConfirm)
        .fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      if ((this.pendingConfirm?.action.confirm ?? '').length > 0) {
        Text(this.pendingConfirm!.action.confirm!)
          .fontSize(13.5).fontColor(this.palette.ink2).width('100%');
      }
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(42).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { if (this.current(version)) this.confirmOpen = false; });
        Button(this.copy().pluginConfirm)
          .height(42).layoutWeight(1).fontWeight(600).fontColor(this.pendingConfirm?.action.destructive ? '#FFFFFF' : this.palette.onFill)
          .backgroundColor(this.pendingConfirm?.action.destructive ? this.palette.dangerStrong : this.palette.control)
          .borderRadius(12)
          .onClick((): void => {
            const target = this.pendingConfirm;
            if (!this.confirmOpen || !this.current(version) || target?.version !== version) return;
            this.confirmOpen = false;
            this.pendingConfirm = null;
            void this.executeAction(version, target.action, target.rowId);
          });
      }.width('100%');
    }
    .padding(20)
    .width('100%')
    .backgroundColor(this.palette.card);
  }

  private async reloadPanel(): Promise<void> {
    if (this.loading || this.acting || this.confirmOpen) {
      this.refreshing = false;
      return;
    }
    const pending = this.loadAll();
    const version = this.version;
    try {
      await pending;
    } finally {
      if (this.version === version && !this.closed) this.refreshing = false;
    }
  }

  @Builder
  private PanelMenu() {
    Menu() {
      MenuItem({ content: this.copy().reload })
        .onClick((): void => { void this.reloadPanel(); });
      if (this.pluginMeta !== null && this.onOpenPluginSettings !== undefined) {
        MenuItem({ content: this.copy().pluginSettingsAction })
          .onClick((): void => this.onOpenPluginSettings?.(this.pluginId));
      }
    }
  }

  @Builder
  private MoreButton() {
    Button({ type: ButtonType.Circle }) {
      YuyuIcon({ icon: 'more', iconSize: 17, tint: this.palette.ink2 });
    }
    .width(40).height(40)
    .backgroundColor(this.palette.subtle)
    .enabled(!this.loading && !this.acting && !this.confirmOpen)
    .bindMenu(this.PanelMenu);
  }

  @Builder
  private ViewContent(version: number) {
    if (this.content !== null) {
      if (this.content.kind === 'list' || this.content.kind === 'detail') {
        Refresh({ refreshing: $$this.refreshing }) {
          if (this.content.kind === 'list') {
            this.ListViewBody(version, this.content as PluginListContent);
          } else {
            this.DetailViewBody(version, this.content as PluginDetailContent);
          }
        }
        .width('100%')
        .layoutWeight(1)
        .onRefreshing((): void => { void this.reloadPanel(); });
      } else if (this.content.kind === 'form') {
        this.FormViewBody(version, this.content as PluginFormContent);
      } else if (this.content.kind === 'actions') {
        this.ActionsViewBody(version, this.content as PluginActionsContent);
      } else {
        Column({ space: 8 }) {
          Text(this.copy().pluginUnsupportedTitle).fontSize(15).fontWeight(600).fontColor(this.palette.ink);
          Text(this.copy().pluginUnsupportedDetail.replace('{kind}', (this.content as PluginUnsupportedContent).rawKind || ''))
            .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      }
    }
  }

  build() {
    Column({ space: 0 }) {
      // Top navigation bar
      if (!this.embedded || this.navStack.length > 1) {
        Row({ space: 10 }) {
          if (this.navStack.length > 1 || this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => this.popSubView() }); }
              .width(34).height(34).borderRadius(17).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => this.popSubView());
          }
          PluginPanelMark({
            pluginId: this.pluginId,
            title: this.pluginDisplayName(),
            iconUrl: this.pluginMeta?.icon ?? '',
            markSize: 26,
            palette: this.palette,
          });
          Text(this.displayTitle())
            .fontSize(16).fontWeight(600).fontColor(this.palette.ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          if (this.acting) {
            TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 15 });
          } else {
            this.MoreButton();
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle);
      } else if (!this.loading) {
        Row({ space: 8 }) {
          Text(this.pluginDisplayName())
            .fontSize(13).fontColor(this.palette.ink2)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          this.MoreButton();
        }
        .width('100%')
        .padding({ left: 16, right: 12, top: 4 });
      }

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.pluginMeta !== null && this.pluginMeta.state === 'needs-setup') {
        Column({ space: 12 }) {
          PluginPanelMark({
            pluginId: this.pluginId,
            title: this.pluginDisplayName(),
            iconUrl: this.pluginMeta.icon ?? '',
            markSize: 48,
            palette: this.palette,
          });
          Text(fmtTemplate(this.copy().pluginSetUpTitle, 'name', this.pluginDisplayName()))
            .fontSize(17).fontWeight(600).fontColor(this.palette.ink).textAlign(TextAlign.Center);
          Text(this.pluginMeta.missingRequiredSettings.length > 0
            ? fmtTemplate(this.copy().pluginSetUpNeeds, 'fields', this.pluginMeta.missingRequiredSettings.join(', '))
            : this.copy().pluginSetUpFallback)
            .fontSize(13.5).lineHeight(20).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          if (this.onOpenPluginSettings !== undefined) {
            Button(fmtTemplate(this.copy().pluginSetUpButton, 'name', this.pluginDisplayName()))
              .height(40).fontSize(14).fontWeight(600)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
              .onClick((): void => { this.onOpenPluginSettings?.(this.pluginId); });
          }
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else if (this.loadError !== null) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'alert-circle', iconSize: 28, tint: this.palette.warning });
          Text(this.copy().pluginCouldNotLoad).fontSize(15.5).fontWeight(600).fontColor(this.palette.ink);
          Text(this.errorMessage(this.loadError)).fontSize(13).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          Button(this.copy().reload)
            .height(36).fontSize(13.5).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(10)
            .onClick((): void => { void this.loadAll(); });
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else if (this.content === null) {
        Column({ space: 8 }) {
          Text(this.copy().pluginNothingToShow).fontSize(15).fontWeight(600).fontColor(this.palette.ink);
          Text(this.copy().pluginNoContent).fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
          Button(this.copy().reload)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .enabled(!this.acting)
            .onClick((): void => { void this.reloadPanel(); });
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else {
        ForEach([this.version], (version: number) => {
          this.ViewContent(version);
        }, (version: number): string => String(version));
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.confirmOpen, this.ConfirmActionSheet, { height: SheetSize.FIT_CONTENT, showClose: false });
  }
}

// MARK: - `Add a panel` Sheet

@Component
export struct AddPluginPanelSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onSelectPanel: (entry: PluginPanelEntry) => void = () => {};
  onOpenMarketplace?: () => void;
  onClose: () => void = () => {};

  @State private loading: boolean = true;
  @State private entries: PluginPanelEntry[] = [];
  @State private openedIds: string[] = [];

  aboutToAppear(): void {
    void this.loadEntries();
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? (this.language === 'zh-CN' ? '电脑' : 'the computer');
  }

  private async loadEntries(): Promise<void> {
    this.loading = true;
    try {
      const raw = await this.store.requestHost(this.hostId, 'plugins.list', null).catch((): Object | null => null);
      const metas = parseInstalledPluginsWithViews(raw, this.language);
      const list = listPluginPanelEntries(metas);
      this.entries = list;
      this.openedIds = Array.from(getOpenedPluginPanelIds(this.hostId, list));
    } finally {
      this.loading = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.copy().addPanelTitle)
          .fontSize(17.5).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Row() { YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 }); }
          .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ left: 18, right: 16, top: 16, bottom: 12 })
      .alignItems(VerticalAlign.Center);

      Divider().color(this.palette.lineSubtle);

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 12 }) {
            Text(fmtTemplate(this.copy().addPanelFromHost, 'host', this.hostName()))
              .fontSize(12).fontWeight(600).fontColor(this.palette.ink3).width('100%');

            if (this.entries.length === 0) {
              Column({ space: 6 }) {
                YuyuIcon({ icon: 'plug', iconSize: 26, tint: this.palette.faint });
                Text(this.copy().addPanelEmptyTitle)
                  .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
                Text(fmtTemplate(this.copy().addPanelEmptyDetail, 'host', this.hostName()))
                  .fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
              }
              .width('100%').padding(24).borderRadius(14).backgroundColor(this.palette.subtle)
              .alignItems(HorizontalAlign.Center);
            } else {
              ForEach(this.entries, (entry: PluginPanelEntry) => {
                Row({ space: 12 }) {
                  PluginPanelMark({
                    pluginId: entry.pluginId,
                    title: pluginPanelTitle(entry.plugin, this.language),
                    iconUrl: entry.plugin.icon ?? '',
                    markSize: 36,
                    palette: this.palette,
                  });
                  Column({ space: 2 }) {
                    Text(pluginViewDeclTitle(entry.view, this.language))
                      .fontSize(14.5).fontWeight(600).fontColor(this.palette.ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(pluginViewDeclDescription(entry.view, this.language) ?? pluginPanelTitle(entry.plugin, this.language))
                      .fontSize(12).fontColor(this.palette.ink3)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  if (entry.needsSetup) {
                    Text(this.copy().pluginNeedsSetupBadge)
                      .fontSize(11).fontWeight(600).fontColor(this.palette.warning)
                      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                      .borderRadius(999).backgroundColor(this.palette.warningTint);
                  } else if (this.openedIds.includes(entry.id)) {
                    Text(this.copy().pluginOpenedBadge)
                      .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.control)
                      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                      .borderRadius(999).backgroundColor(this.palette.controlTint);
                  }
                }
                .width('100%')
                .padding(12)
                .borderRadius(14)
                .backgroundColor(this.palette.subtle)
                .alignItems(VerticalAlign.Center)
                .onClick((): void => {
                  markPluginPanelOpened(this.hostId, entry.id, this.entries);
                  this.onSelectPanel(entry);
                });
              }, (e: PluginPanelEntry): string => `${e.id}:${e.needsSetup ? 's' : 'r'}`);
            }

            if (this.onOpenMarketplace !== undefined) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'marketplace', iconSize: 18, tint: this.palette.control });
                Text(this.copy().findPluginsMarketplace)
                  .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.control).layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
              }
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.subtle)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                this.onClose();
                this.onOpenMarketplace?.();
              });
            }

            Text(this.copy().addPanelFootnote)
              .fontSize(12).lineHeight(18).fontColor(this.palette.ink3).width('100%');
          }
          .width('100%')
          .padding(16);
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }
}
