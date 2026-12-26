import type { WorkflowSettings, WorkflowSettingsAgent } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError, HostSessions } from '../state/HostSessions';
import type { LiveSessionRequest, LiveSessionUpdate } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { YuyuIcon } from '../components/YuyuIcon';

interface WorkflowChange {
  suggest?: boolean;
  limit?: number;
  picks?: Record<string, boolean | null>;
}

const STEP_LIMITS: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

@Component
export struct WorkflowRunSettings {
  @ObjectLink @Watch('syncHost') store: AppStore;
  @Prop @Watch('syncHost') hostId: string;
  @Prop @Watch('refreshed') refreshing: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private settings: WorkflowSettings | undefined = undefined;
  @State private limit: number | undefined = undefined;
  @State private expanded: boolean = false;
  @State private busy: boolean = false;
  @State private reading: boolean = false;
  @State private notice: string = '';
  @State private revision: number = 0;
  private active?: () => boolean;
  private settingsReadOnly?: () => boolean;
  private limitReadOnly?: () => boolean;
  private closed: boolean = false;

  aboutToAppear(): void {
    this.closed = false;
    this.syncHost();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.active = undefined;
    this.revision++;
  }

  refreshed(): void {
    if (!this.refreshing && !this.busy) {
      this.active = undefined;
      this.syncHost();
    }
  }

  syncHost(): void {
    if (this.closed || this.active?.()) return;
    const interrupted = this.busy;
    this.revision++;
    this.busy = false;
    this.reading = false;
    this.expanded = false;
    this.settings = undefined;
    this.limit = undefined;
    this.active = undefined;
    if (interrupted) this.notice = this.failureText();
    const host = this.hostId;
    if (!host || !this.store.isHostConnected(host)) return;
    const pairing = this.store.hostPairingKey(host);
    let guard: () => boolean;
    try {
      guard = this.store.hostWriteGuard(host);
    } catch {
      return;
    }
    const current = (): boolean => !this.closed && this.hostId === host && guard() &&
      this.store.hostPairingKey(host) === pairing;
    if (!current()) return;
    if (!interrupted) this.notice = '';
    this.active = current;
    void this.read(this.revision);
  }

  private failureText(): string {
    if (!this.store.isHostConnected(this.hostId)) {
      return this.lang === 'zh-CN' ? '电脑已离线，重连后将重新核对设置。' :
        'Computer offline. Settings will be checked after reconnection.';
    }
    return this.lang === 'zh-CN' ? '未能确认更改，请核对电脑上的设置。' :
      'Change not confirmed. Check the settings on the computer.';
  }

  private current(revision: number): boolean {
    return revision === this.revision && this.active?.() === true;
  }

  private async call(client: HostSessions, request: LiveSessionRequest, revision: number): Promise<LiveSessionUpdate> {
    const timer = setTimeout((): void => client.cancelRequest(request.id, 'Request timed out'), 15000);
    try {
      return await client.call(request, undefined, (): boolean => this.current(revision), 'noReplay');
    } finally {
      clearTimeout(timer);
    }
  }

  // Computers can support either setting independently. Only show values they supplied.
  private async read(revision: number): Promise<void> {
    if (!this.current(revision)) return;
    this.reading = true;
    const client = this.store.requireHostClient(this.hostId);
    const prefs = this.call(client, client.wire.getWorkflowSettings(), revision)
      .then((reply: LiveSessionUpdate): void => {
        if (this.current(revision) && !this.settingsReadOnly?.()) this.settings = reply.workflowSettings;
      }).catch((): void => {});
    const steps = this.call(client, client.wire.getHostSettings(), revision)
      .then((reply: LiveSessionUpdate): void => {
        if (this.current(revision) && !this.limitReadOnly?.()) this.limit = reply.hostSettings?.workflow?.maxWorkingSteps;
      }).catch((): void => {});
    await Promise.all([prefs, steps]);
    if (revision === this.revision) this.reading = false;
  }

  private async change(revision: number, patch: WorkflowChange): Promise<void> {
    if (this.busy || this.reading || revision !== this.revision) return;
    if (!this.current(revision)) {
      this.syncHost();
      this.notice = this.failureText();
      return;
    }
    this.notice = '';
    this.busy = true;
    const next = ++this.revision;
    try {
      const client = this.store.requireHostClient(this.hostId);
      const request = patch.limit !== undefined ?
        client.wire.updateHostSettings({ workflow: { maxWorkingSteps: patch.limit } }) :
        client.wire.setWorkflowSettings(patch.suggest, patch.picks);
      const reply = await this.call(client, request, next);
      if (!this.current(next)) return;
      if (patch.limit !== undefined) {
        if (reply.hostSettings?.workflow?.maxWorkingSteps !== patch.limit) throw new Error('Unconfirmed limit');
        this.limit = patch.limit;
      } else {
        const saved = reply.workflowSettings;
        if (!saved || (patch.suggest !== undefined && saved.suggest !== patch.suggest)) throw new Error('Unconfirmed setting');
        if (patch.picks) {
          for (const id of Object.keys(patch.picks)) {
            const agent = saved.agents.find((a: WorkflowSettingsAgent): boolean => a.agentId === id);
            if (!agent || agent.allowed !== (patch.picks[id] ?? agent.byDefault)) throw new Error('Unconfirmed choice');
          }
        }
        this.settings = saved;
      }
    } catch (error) {
      if (this.current(next)) {
        if (error instanceof HostCallError && ['unknown_method', 'method_not_found'].includes(error.code)) {
          if (patch.limit !== undefined) {
            this.limitReadOnly = this.active;
            this.limit = undefined;
          } else {
            this.settingsReadOnly = this.active;
            this.settings = undefined;
          }
          this.notice = this.lang === 'zh-CN' ? '这台电脑不支持更改此设置。' :
            'This computer does not support changing this setting.';
          return;
        }
        this.notice = error instanceof HostCallError ?
          (this.lang === 'zh-CN' ? '电脑拒绝了这次更改。' : 'The computer declined the change.') : this.failureText();
        await this.read(next);
      }
    } finally {
      if (next === this.revision) {
        if (!this.current(next)) this.syncHost();
        else {
          this.busy = false;
          this.revision++;
        }
      }
    }
  }

  private pick(revision: number, agent?: WorkflowSettingsAgent): void {
    const picks: Record<string, boolean | null> = {};
    if (agent) picks[agent.agentId] = !agent.allowed;
    else {
      for (const a of this.settings?.agents ?? []) {
        if (a.allowed !== a.byDefault) picks[a.agentId] = null;
      }
    }
    if (Object.keys(picks).length) void this.change(revision, { picks });
  }

  private allowedNames(): string {
    const allowed = this.settings?.agents.filter((a: WorkflowSettingsAgent): boolean => a.allowed) ?? [];
    if (!allowed.length) return this.lang === 'zh-CN' ? '无' : 'None';
    const names = allowed.slice(0, 2).map((a: WorkflowSettingsAgent): string =>
      this.store.agentDisplayName(this.hostId, a.agentId)).join(this.lang === 'zh-CN' ? '、' : ', ');
    return allowed.length > 2 ? names + ' +' + (allowed.length - 2).toString() : names;
  }

  @Builder
  private SwitchRow(label: string, checked: boolean, hint: string, change: () => void) {
    Row({ space: 12 }) {
      Column({ space: 3 }) {
        Text(label).fontSize(15).fontColor(this.palette.ink);
        if (hint) {
          Text(hint).fontSize(12).fontColor(this.palette.ink3);
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      Toggle({ type: ToggleType.Switch, isOn: checked }).selectedColor(this.palette.control)
        .hitTestBehavior(HitTestMode.None);
    }
    .width('100%').constraintSize({ minHeight: 46 })
    .accessibilityGroup(true)
    .accessibilityText(label + (this.lang === 'zh-CN' ? (checked ? '，已开启' : '，已关闭') : (checked ? ', on' : ', off')))
    .onClick(change);
  }

  @Builder
  private Actions(revision: number) {
    Column({ space: 4 }) {
      if (this.settings) {
        this.SwitchRow(this.lang === 'zh-CN' ? '允许智能体建议流程' : 'Agents can suggest a workflow',
          this.settings.suggest, '', (): void => { void this.change(revision, { suggest: !this.settings?.suggest }); });
      }
      if (this.limit !== undefined) {
        Row() {
          Text(this.lang === 'zh-CN' ? '同时运行的步骤上限' : 'Steps working at once')
            .fontSize(15).fontColor(this.palette.ink).layoutWeight(1);
          Text(this.limit.toString()).fontSize(15).fontColor(this.palette.control).margin({ right: 8 });
          YuyuIcon({ icon: 'chevron-down', iconSize: 15, tint: this.palette.ink3 });
        }
        .width('100%').height(46)
        .bindMenu(STEP_LIMITS.map((count: number): MenuElement => ({
          value: count.toString(), action: (): void => { void this.change(revision, { limit: count }); },
        })));
      }
      if (this.settings && this.settings.agents.length > 0) {
        Row({ space: 8 }) {
          Text(this.lang === 'zh-CN' ? '自动选择的智能体范围' : 'Agents Auto can pick')
            .fontSize(15).fontColor(this.palette.ink).layoutWeight(1);
          Text(this.allowedNames()).fontSize(13).fontColor(this.palette.ink3).constraintSize({ maxWidth: '42%' })
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          YuyuIcon({ icon: this.expanded ? 'chevron-up' : 'chevron-down', iconSize: 15, tint: this.palette.ink3 });
        }.width('100%').height(46).onClick((): void => { this.expanded = !this.expanded; });
        if (this.expanded) {
          ForEach(this.settings.agents, (agent: WorkflowSettingsAgent) => {
            this.SwitchRow(this.store.agentDisplayName(this.hostId, agent.agentId), agent.allowed,
              agent.byDefault ? '' : (this.lang === 'zh-CN' ? '按用量付费，默认关闭' : 'Pay per token. Off by default.'),
              (): void => this.pick(revision, agent));
          }, (agent: WorkflowSettingsAgent): string => agent.agentId + ':' + agent.allowed + ':' + agent.byDefault);
          if (this.settings.agents.some((a: WorkflowSettingsAgent): boolean => a.allowed !== a.byDefault)) {
            Text(this.lang === 'zh-CN' ? '恢复默认' : 'Use the defaults').fontSize(15)
              .fontColor(this.palette.control).height(44).onClick((): void => this.pick(revision));
          }
        }
      }
    }
    .width('100%').enabled(!this.busy && !this.reading).opacity(this.busy || this.reading ? 0.6 : 1);
  }

  build() {
    if (this.settings || this.limit !== undefined || this.notice) {
      Scroll() {
        Column({ space: 6 }) {
          ForEach([this.revision], (revision: number) => {
            this.Actions(revision);
          }, (revision: number): string => revision.toString());
          if (this.notice) {
            Text(this.notice).fontColor(this.palette.danger).fontSize(13).width('100%');
          }
        }.width('100%').padding({ left: 14, right: 14, top: 6, bottom: 6 })
          .backgroundColor(this.palette.card).borderRadius(14);
      }
      .width('100%').constraintSize({ maxHeight: '38%' })
      .padding({ left: 16, right: 16, top: 8 });
    }
  }
}
