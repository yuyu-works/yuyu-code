import type { ConfigChoice, EditableRole, RoleDraft, SessionConfig } from '@yuyu/kit';
import { effortOptionForModel, isBooleanOption } from '@yuyu/kit';
import { PageTitleBar } from '../components/PageTitleBar';
import { YuyuIcon } from '../components/YuyuIcon';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { AgentStartOptions, HostWireEvent, LiveAgent } from '../state/LiveSessions';
import { RoleEditor, roleDraft, roleTooLarge, sameRole } from '../state/RoleEditor';
import { RolesProtocol, rolesUnsupported } from '../state/RolesProtocol';
import { roleAgent } from '../state/SessionRoles';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { roleText, RoleText } from '../yuyu/YuyuRoleText';

type Hint = 'agent' | 'model' | 'effort';
type Question = '' | 'delete' | 'discard' | 'overwrite' | 'changed';

@Component
export struct HostRolesPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('refresh') foreground: boolean = true;
  @Prop @Watch('refresh') roleConnection: number = -1;
  onBack: () => void = () => {};

  @State roles: EditableRole[] = [];
  @State status: 'loading' | 'ready' | 'failed' | 'unsupported' = 'loading';
  @State editing: boolean = false;
  @State source: EditableRole | null = null;
  @State draft: RoleDraft = roleDraft();
  @State question: Question = '';
  @State busy: boolean = false;
  @State failure: '' | 'save' | 'delete' = '';
  private editor: RoleEditor | null = null;
  private unsubscribe: HostEventUnsubscribe | null = null;
  private revision: number = 0;
  private listVersion: number = 0;

  aboutToAppear(): void {
    this.unsubscribe = this.store.onHostEvent((id: string, ev: HostWireEvent): void => {
      if (id === this.hostId && ev.type === 'plugins.changed') this.refresh();
    });
    this.refresh();
  }

  aboutToDisappear(): void {
    this.revision++;
    this.editor?.close();
    this.unsubscribe?.();
  }

  refresh(): void {
    if (this.foreground) void this.load();
  }

  private async load(): Promise<void> {
    const revision = ++this.revision;
    this.status = 'loading';
    try {
      const list = await new RolesProtocol(this.store, this.hostId).editable();
      if (revision !== this.revision) return;
      this.listVersion = revision;
      this.roles = list.roles;
      this.status = 'ready';
    } catch (error) {
      if (revision !== this.revision) return;
      this.status = rolesUnsupported(error as Error) ? 'unsupported' : 'failed';
    }
  }

  private words(): RoleText {
    return roleText(this.strings.language);
  }

  private readOnly(): boolean {
    return this.source?.origin.kind === 'plugin';
  }

  private open(role?: EditableRole, copy: boolean = false): void {
    this.editor?.close();
    this.source = copy ? null : role ?? null;
    this.editor = new RoleEditor(new RolesProtocol(this.store, this.hostId), this.source ?? undefined);
    this.draft = roleDraft(role);
    if (copy) this.draft.title = this.words().copyTitle.replace('{title}', this.draft.title);
    this.editing = true;
    this.question = '';
    this.failure = '';
    if (!this.readOnly()) {
      void this.store.refreshAgentOptions(this.hostId);
      void this.store.availableAgents(this.hostId).catch((): void => {});
    }
  }

  private closeEditor(): void {
    this.editor?.close();
    this.editor = null;
    this.source = null;
    this.editing = false;
    this.question = '';
    this.refresh();
  }

  private back(): void {
    if (this.busy) return;
    if (this.question !== '') this.question = '';
    else if (!this.editing) this.onBack();
    else if (!sameRole(this.draft, this.source ?? roleDraft())) this.question = 'discard';
    else this.closeEditor();
  }

  private async save(overwrite: boolean = false): Promise<void> {
    const editor = this.editor;
    if (editor === null || this.busy || this.readOnly()) return;
    this.busy = true;
    this.failure = '';
    this.question = '';
    const sent = roleDraft(this.draft);
    try {
      const saved = await editor.save(sent, overwrite);
      if (editor !== this.editor) return;
      if (saved === null) this.question = 'overwrite';
      else if (sameRole(sent, this.draft)) this.closeEditor();
      else {
        this.source = saved;
        this.editor = new RoleEditor(new RolesProtocol(this.store, this.hostId), saved);
      }
    } catch {
      this.failure = 'save';
    } finally {
      this.busy = false;
    }
  }

  private async remove(): Promise<void> {
    if (this.question !== 'delete' || this.busy || this.editor === null || this.readOnly()) return;
    this.busy = true;
    this.question = '';
    this.failure = '';
    try {
      if (await this.editor.remove()) this.closeEditor();
      else this.question = 'changed';
    } catch {
      this.failure = 'delete';
    } finally {
      this.busy = false;
    }
  }

  private hintValue(hint: Hint): string {
    const s = this.draft.suggests;
    return (hint === 'agent' ? s.agent : hint === 'model' ? s.model : s.effort) ?? '';
  }

  private setHint(hint: Hint, value: string): void {
    const draft = roleDraft(this.draft);
    if (hint === 'agent') draft.suggests.agent = value;
    else if (hint === 'model') draft.suggests.model = value;
    else draft.suggests.effort = value;
    this.draft = draft;
  }

  private choices(hint: Hint): MenuElement[] {
    const agents = this.store.hostAgentsByHost[this.hostId] ?? [];
    const items: MenuElement[] = [];
    if (hint === 'agent') {
      for (const agent of agents) {
        items.push({ value: agent.name, action: (): void => this.setHint(hint, agent.id) });
      }
      return items;
    }
    const id = roleAgent(this.draft.suggests.agent, agents.map((a: LiveAgent): string => a.id));
    const known = (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((a: AgentStartOptions): boolean => a.agentId === id);
    if (known === undefined) return items;
    const model = known.config.find((c: SessionConfig): boolean => c.category === 'model' && !isBooleanOption(c));
    const selected = this.draft.suggests.model || String(model?.value ?? '');
    const option = hint === 'model' ? model : effortOptionForModel(known.config, known.levels, known.noLevels, selected);
    option?.choices.forEach((choice: ConfigChoice): void => {
      items.push({ value: choice.name, action: (): void => this.setHint(hint, choice.value) });
    });
    return items;
  }

  @Builder
  private HintField(hint: Hint) {
    Row({ space: 8 }) {
      Text(hint === 'agent' ? this.words().agent : hint === 'model' ? this.words().model : this.words().effort)
        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).constraintSize({ maxWidth: '45%' });
      TextInput({ text: this.hintValue(hint) })
        .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).layoutWeight(1)
        .onChange((v: string): void => this.setHint(hint, v));
      if (this.choices(hint).length > 0) {
        Stack() {
          YuyuIcon({ icon: 'chevron-down', iconSize: 15, tint: this.palette.control });
        }.width(36).height(40).bindMenu(this.choices(hint));
      }
    }.width('100%');
  }

  @Builder
  private Requirements() {
    if (this.draft.needs.skills.length > 0) {
      Text(this.words().skills + '  ' + this.draft.needs.skills.join(', ')).fontColor(this.palette.ink2);
    }
    if (this.draft.needs.mcp.length > 0) {
      Text('MCP  ' + this.draft.needs.mcp.join(', ')).fontColor(this.palette.ink2);
    }
  }

  @Builder
  private Form() {
    Column({ space: 12 }) {
      if (this.readOnly()) {
        Text(this.draft.title).fontColor(this.palette.ink).fontWeight(FontWeight.Medium);
        Text(this.source?.origin.title ?? this.words().plugins).fontColor(this.palette.ink3);
        if (this.draft.description) {
          Text(this.draft.description).fontColor(this.palette.ink2);
        }
        Text(this.draft.body).fontColor(this.palette.ink).copyOption(CopyOptions.LocalDevice);
        ForEach(this.pluginHints(), (value: string) => {
          Text(value).fontColor(this.palette.ink2);
        });
        this.Requirements();
        Button(this.words().copy).backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
          .onClick((): void => this.open(this.source ?? undefined, true));
      } else {
        TextInput({ text: this.draft.title, placeholder: this.words().title })
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
          .onChange((v: string): void => { this.draft.title = v; });
        TextInput({ text: this.draft.description, placeholder: this.words().description })
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
          .onChange((v: string): void => { this.draft.description = v; });
        TextArea({ text: this.draft.body, placeholder: this.words().instructions })
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).height(196)
          .onChange((v: string): void => { this.draft.body = v; });
        if (roleTooLarge(this.draft.body)) {
          Text(this.words().tooLong).fontColor(this.palette.dangerStrong);
        }
        Text(this.words().suggests).fontColor(this.palette.ink2).fontWeight(FontWeight.Medium);
        this.HintField('agent');
        this.HintField('model');
        this.HintField('effort');
        this.Requirements();
        if (this.source !== null) {
          Button(this.words().remove).backgroundColor(this.palette.subtle).fontColor(this.palette.dangerStrong)
            .onClick((): void => { this.question = 'delete'; });
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(14).borderRadius(14).backgroundColor(this.palette.card);
  }

  private pluginHints(): string[] {
    const text = this.words();
    const s = this.draft.suggests;
    const lines: string[] = [];
    if (s.agent) lines.push(text.agent + '  ' + s.agent);
    if (s.model) lines.push(text.model + '  ' + s.model);
    if (s.effort) lines.push(text.effort + '  ' + s.effort);
    return lines;
  }

  private questionText(): string {
    if (this.question === 'delete') return this.words().removeQuestion.replace('{title}', this.source?.title ?? '');
    if (this.question === 'discard') return this.words().discardQuestion;
    return this.editor?.latest === null ? this.words().missing : this.words().changed;
  }

  @Builder
  private Confirm() {
    Column({ space: 10 }) {
      Text(this.questionText()).fontColor(this.palette.ink);
      if (this.question === 'delete' || this.question === 'discard') {
        Button(this.question === 'delete' ? this.words().remove : this.words().discard)
          .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.subtle)
          .onClick((): void => {
            if (this.question === 'delete') void this.remove();
            else this.closeEditor();
          });
      } else {
        if (this.question === 'overwrite') {
          Button(this.editor?.latest === null ? this.words().add : this.words().overwrite)
            .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.subtle)
            .onClick((): void => { void this.save(true); });
        }
        if (this.editor?.latest !== null) {
          Button(this.words().latest).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => this.open(this.editor?.latest ?? undefined));
        }
      }
      Button(this.words().cancel).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
        .onClick((): void => { this.question = ''; });
    }.width('100%').padding(16).backgroundColor(this.palette.card);
  }

  @Builder
  private RoleGroup(plugin: boolean) {
    if (this.group(plugin).length > 0) {
      Text(plugin ? this.words().plugins : this.words().mine)
        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3);
      Column() {
        ForEach(this.group(plugin), (role: EditableRole) => {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'user', iconSize: 18, tint: this.palette.ink2 });
            Column({ space: 4 }) {
              Text(role.title).fontColor(this.palette.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
              if (plugin || role.description.length > 0) {
                Text(plugin ? role.origin.title ?? role.origin.name ?? role.ref : role.description)
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }.width('100%').padding(14).onClick((): void => this.open(role));
        }, (role: EditableRole): string => this.listVersion + '/' + role.ref);
      }.width('100%').borderRadius(14).backgroundColor(this.palette.card);
    }
  }

  private group(plugin: boolean): EditableRole[] {
    return this.roles.filter((role: EditableRole): boolean => (role.origin.kind === 'plugin') === plugin);
  }

  build() {
    Column() {
      PageTitleBar({
        title: !this.editing || this.readOnly() ? this.words().roles : this.source === null ? this.words().add : this.words().edit,
        backLabel: this.strings.back, palette: this.palette, isDark: this.isDark, textStep: this.store.textSizeIndex,
        onBack: (): void => this.back(),
      });
      if (this.question !== '') {
        this.Confirm();
      }
      Scroll() {
        Column({ space: 12 }) {
          if (this.editing) {
            this.Form();
          } else if (this.status === 'unsupported') {
            Text(this.words().unsupported).fontColor(this.palette.ink2);
          } else {
            if (this.status === 'loading') {
              Text(this.words().loading).fontColor(this.palette.ink3);
            } else if (this.status === 'failed') {
              Text(this.words().loadError).fontColor(this.palette.dangerStrong);
              Button(this.strings.retry).fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => this.refresh());
            } else if (this.roles.length === 0) {
              Text(this.words().empty).fontColor(this.palette.ink2);
            }
            Button(this.words().add).backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
              .onClick((): void => this.open());
            this.RoleGroup(false);
            this.RoleGroup(true);
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding(16);
      }.layoutWeight(1).align(Alignment.Top).enabled(!this.busy && this.question === '');
      if (this.editing && !this.readOnly() && this.question === '') {
        if (this.failure !== '') {
          Text(this.failure === 'save' ? this.words().saveError : this.words().deleteError)
            .fontColor(this.palette.dangerStrong).padding(12);
        }
        Button(this.busy ? this.words().saving : this.words().save)
          .backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
          .enabled(!this.busy && this.draft.title.trim().length > 0 && this.draft.body.trim().length > 0 &&
            !roleTooLarge(this.draft.body))
          .onClick((): void => { void this.save(); });
      }
    }.width('100%').height('100%').padding({ bottom: this.bottomInset + 12 }).backgroundColor(this.palette.desk);
  }
}
