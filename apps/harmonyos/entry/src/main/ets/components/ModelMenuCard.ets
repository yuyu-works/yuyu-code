// The model menu, the desktop's model picker as a card, ported from Kettu for iOS ModelMenu.swift:
// the agent's models with where they come from and their speed, quality and cost bars, More models
// under a heading for each source, the effort, the agent's switches, Switch agent, and a line at
// the foot about the chosen model. More models and Switch agent are levels inside the card;
// choosing a model or an agent closes it.

import { LengthMetrics } from '@kit.ArkUI';
import type {
  BoundModelProvider,
  ConfigChoice,
  HostModelProvider,
  ModelOrigin,
  ModelPickerNoModelsNotice,
  ModelRating,
  ProviderModel,
  ProviderProtocol,
  ReadModel,
  SessionConfig,
  SessionProviderView,
} from '@yuyu/kit';
import {
  classifyProviderSwitch,
  effortDial,
  encodeProviderModelChoice,
  filterOfficialModelChoices,
  formatProviderBalance,
  isBooleanOn,
  isBooleanOption,
  matchesHarnessSearch,
  modelConfigSelects,
  modelRating,
  modelRatingOf,
  modelVendorMark,
  offeredProviderModels,
  originText,
  readOwnModels,
  readProviderModels,
  resolveModelOrigins,
  resolveModelPickerNoModelsNotice,
  shouldUseGroupedModelMenu,
  switchesOf,
  ultracodeOption,
} from '@yuyu/kit';
import type { EffortStop } from '@yuyu/kit';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { YuyuSegmented } from './ComposerParts';
import {
  modelMenuNoModelsText,
  modelMenuOfflineText,
  modelMenuSignedOutText,
} from '../yuyu/YuyuModelMenuText';

const BAR_WIDTH: number = 32;
const BAR_GAP: number = 10;
const MAIN_ROWS: number = 4;

/** A model's speed, quality and cost as three meters of five segments. */
@Component
struct RatingBars {
  @Prop speed: number = 0;
  @Prop quality: number = 0;
  @Prop cost: number = 0;
  @Prop lit: boolean = false;
  @Prop isDark: boolean = false;
  @Prop control: string = '#0060E2';

  private onColor(): string {
    if (this.lit) return this.control;
    return this.isDark ? '#42FFFFFF' : '#33000000';
  }

  private offColor(): string {
    return this.isDark ? '#17FFFFFF' : '#12000000';
  }

  private litOpacity(): number {
    return this.lit ? 0.78 : 1;
  }

  build() {
    Row({ space: BAR_GAP }) {
      this.BarColumn(this.speed);
      this.BarColumn(this.quality);
      this.BarColumn(this.cost);
    }
    .opacity(this.litOpacity());
  }

  @Builder
  private BarColumn(level: number) {
    Row({ space: 2 }) {
      ForEach([0, 1, 2, 3, 4], (step: number) => {
        Row()
          .width((BAR_WIDTH - 8) / 5)
          .height(4)
          .borderRadius(1)
          .backgroundColor(step < level ? this.onColor() : this.offColor());
      }, (step: number): string => step.toString());
    }
    .width(BAR_WIDTH);
  }
}

/** A model or agent row's vendor mark, falling back to the harness's first letter. */
@Component
struct VendorMark {
  @Prop agentId: string = '';
  @Prop markSize: number = 18;
  @Prop isDark: boolean = false;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (agentMarkMedia(this.agentId, this.isDark) !== null) {
        Image(agentMarkMedia(this.agentId, this.isDark) as Resource)
          .width(this.markSize)
          .height(this.markSize)
          .objectFit(ImageFit.Contain);
      } else {
        Text((this.agentId.split('~')[0] || '?').substring(0, 1).toUpperCase())
          .fontSize(this.markSize * 0.52)
          .fontWeight(FontWeight.Medium)
          .fontColor('#8A8A8E');
      }
    }
    .width(this.markSize)
    .height(this.markSize);
  }
}

/** A level's search field, on the card's wash with a hairline. */
@Component
struct MenuSearchBox {
  @Prop query: string = '';
  @Prop promptText: string = '';
  @Prop clearLabel: string = '';
  @Prop palette: ThemePalette;
  onQuery: (text: string) => void = () => {};

  build() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.faint });
      TextInput({ placeholder: this.promptText, text: this.query })
        .layoutWeight(1)
        .constraintSize({ minHeight: 38 })
        .fontSize(15)
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(Color.Transparent)
        .padding(0)
        .onChange((value: string) => this.onQuery(value));
      if (this.query.length > 0) {
        Row() {
          YuyuIcon({ icon: 'x-circle', iconSize: 15, tint: this.palette.faint })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(28)
        .height(28)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.clearLabel)
        .onClick(() => this.onQuery(''));
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 40 })
    .padding({ left: 10, right: 10 })
    .borderRadius(10)
    .backgroundColor(this.palette.hover)
    .border({ width: 0.5, color: this.palette.line })
    .margin({ left: 6, right: 6, bottom: 4 });
  }
}

type MenuLevel = 'main' | 'more' | 'agents';

interface ModelEntry {
  id: string;
  title: string;
  /** The name with what qualifies it, for a row that has no line under it. */
  fullName: string;
  /** Under the name in the main list: the source, the upstream and the context length. */
  line: string;
  /** At the row's end under a source's heading: the upstream. */
  end: string;
  /** The whole row for the screen reader. */
  spoken: string;
  providerView: SessionProviderView | null;
  ownChoice?: ConfigChoice;
  markId: string;
  rating: ModelRating | null;
  foot: string;
  searchText: string;
  disabled: boolean;
}

interface ModelSection {
  id: string;
  title: string;
  detail: string;
  warn: boolean;
  entries: ModelEntry[];
}

/** A model with the row it becomes, before its origin among the others is known. */
interface ModelDraft {
  model: ReadModel;
  id: string;
  providerView: SessionProviderView | null;
  ownChoice?: ConfigChoice;
  provider?: HostModelProvider;
}

const GROUPED_MAIN_LIMIT: number = 6;

function words(parts: string[]): string {
  return parts.filter((part: string): boolean => part.length > 0).join(' · ');
}

@Component
export struct ModelMenuCard {
  @Prop @Watch('readSections') options: SessionConfig[] = [];
  @Prop @Watch('readSections') running: boolean = false;
  @Prop @Watch('readSections') liveModelValue: string = '';
  @Prop @Watch('readSections') agents: LiveAgent[] = [];
  @Prop @Watch('readSections') agentId: string = '';
  @Prop refreshError: string = '';
  @Prop hostName: string = '';
  @Prop hostVersion: string = '';
  @Prop online: boolean = true;
  @Prop loading: boolean = false;
  @Prop signedOut: boolean = false;
  @Prop @Watch('readSections') boundProviders: BoundModelProvider[] = [];
  @Prop @Watch('readSections') hostProviders: HostModelProvider[] = [];
  @Prop @Watch('readSections') activeProvider: SessionProviderView | null = null;
  @Prop @Watch('readSections') baseProvider: SessionProviderView | null = null;
  @Prop @Watch('readSections') officialDisabled: boolean = false;
  @Prop @Watch('readSections') hasTurns: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop cardMaxHeight: number = 520;
  @Prop @Watch('readSections') strings: MenuStrings;
  onPick: (id: string, value: string | boolean) => void = () => {};
  onPickProvider?: (provider: SessionProviderView | null, officialModelId?: string) => void;
  onSwitchAgent: (agentId: string) => void = () => {};
  onClose: () => void = () => {};
  @State level: MenuLevel = 'main';
  @State query: string = '';
  @State mainHeight: number = 0;
  /** Every model under its source, the agent's own first. */
  @State sections: ModelSection[] = [];

  aboutToAppear(): void {
    this.readSections();
  }

  private modelOption(): SessionConfig | undefined {
    return this.options.find((option: SessionConfig): boolean => option.category === 'model' && !isBooleanOption(option));
  }

  private effortOption(): SessionConfig | undefined {
    return this.options.find((option: SessionConfig): boolean => option.category === 'thought_level' && !isBooleanOption(option));
  }

  private betweenTurnsText(): string {
    return this.strings.betweenTurns ?? 'Can change between turns';
  }

  private isOptionHeld(option: SessionConfig | undefined): boolean {
    return this.running && option?.idleOnly === true;
  }

  private cancelValueOf(option: SessionConfig | undefined): string {
    if (option === undefined || option.pending === undefined || option.pending.wait === 'restarting') return '';
    if (option.category === 'model' && !isBooleanOption(option)) {
      if (this.liveModelValue.length > 0 && this.liveModelValue !== option.pending.value) return this.liveModelValue;
      return typeof option.value === 'string' && option.value !== option.pending.value ? option.value : '';
    }
    return typeof option.value === 'string' && option.value !== option.pending.value ? option.value : '';
  }

  private isModelRowHeld(draft: ModelDraft): boolean {
    if (draft.provider !== undefined) return false;
    const option = this.modelOption();
    if (!this.isOptionHeld(option)) return false;
    const cancel = this.cancelValueOf(option);
    return cancel.length === 0 || draft.id !== cancel;
  }

  private hasHeldSettings(): boolean {
    if (this.isOptionHeld(this.effortOption())) return true;
    const selects = modelConfigSelects(this.options);
    for (let i = 0; i < selects.length; i++) {
      if (this.isOptionHeld(selects[i])) return true;
    }
    const switches = switchesOf(this.options);
    for (let i = 0; i < switches.length; i++) {
      if (this.isOptionHeld(switches[i])) return true;
    }
    return false;
  }

  private currentAgentName(): string {
    return this.agents.find((agent: LiveAgent): boolean => agent.id === this.agentId)?.name ?? this.agentId;
  }

  private effectiveBaseProvider(): SessionProviderView | null {
    return this.baseProvider ?? this.activeProvider;
  }

  private useGroupedMenu(): boolean {
    if (this.onPickProvider === undefined) return false;
    return shouldUseGroupedModelMenu(
      this.agentId,
      this.boundProviders.length,
      this.activeProvider ?? this.baseProvider,
      this.officialDisabled,
    );
  }

  private selectedId(): string {
    if (this.activeProvider !== null && this.useGroupedMenu()) {
      return encodeProviderModelChoice(this.activeProvider.providerId, this.activeProvider.model);
    }
    const val = this.modelOption()?.value;
    return typeof val === 'string' ? val : '';
  }

  private ownChoices(): ConfigChoice[] {
    const option = this.modelOption();
    const choices = option?.choices ?? [];
    if (!this.useGroupedMenu()) return choices;
    return filterOfficialModelChoices(
      choices,
      this.officialDisabled,
      this.activeProvider ?? this.baseProvider,
      this.hasTurns,
      typeof option?.value === 'string' ? option.value : '',
    );
  }

  private ownDrafts(): ModelDraft[] {
    const choices = this.ownChoices();
    const account = this.agents.find((agent: LiveAgent): boolean => agent.id === this.agentId)?.account;
    const models = readOwnModels(choices, account, this.strings.officialGroup);
    return models.map((model: ReadModel, index: number): ModelDraft =>
      ({ model, id: model.key, providerView: null, ownChoice: choices[index] }));
  }

  private providerDrafts(
    provider: HostModelProvider,
    protocol: ProviderProtocol | undefined,
    models: ProviderModel[],
  ): ModelDraft[] {
    const own = this.modelOption()?.choices ?? [];
    return readProviderModels(provider, models, own, this.agentId).map((model: ReadModel): ModelDraft => {
      const view: SessionProviderView = protocol !== undefined
        ? { providerId: provider.id, model: model.modelId, protocol }
        : { providerId: provider.id, model: model.modelId };
      return { model, id: encodeProviderModelChoice(provider.id, model.modelId), providerView: view, provider };
    });
  }

  /** The models of the providers the agent uses, and of one it no longer has when that is chosen. */
  private allProviderDrafts(): ModelDraft[] {
    if (!this.useGroupedMenu()) return [];
    let drafts: ModelDraft[] = [];
    const active = this.activeProvider;
    for (const bound of this.boundProviders) {
      const models = offeredProviderModels(bound.provider);
      if (active !== null && active.providerId === bound.provider.id && active.model.length > 0 &&
        !models.some((m: ProviderModel): boolean => m.id === active.model)) {
        models.unshift({ id: active.model, enabled: true });
      }
      if (models.length === 0 && bound.provider.models.length === 0 && bound.provider.modelsPicked !== true &&
        bound.mainModel.length > 0) {
        models.push({ id: bound.mainModel, enabled: true });
      }
      drafts = drafts.concat(this.providerDrafts(bound.provider, bound.protocol, models));
    }
    if (active !== null &&
      !this.boundProviders.some((b: BoundModelProvider): boolean => b.provider.id === active.providerId)) {
      const known = this.hostProviders.find((p: HostModelProvider): boolean => p.id === active.providerId);
      const model: ProviderModel = known?.models.find((m: ProviderModel): boolean => m.id === active.model) ??
        { id: active.model, enabled: true };
      const provider: HostModelProvider = known ?? {
        id: active.providerId,
        name: active.providerId,
        category: 'custom',
        enabled: true,
        hasKey: true,
        endpoints: {},
        models: [model],
      };
      drafts = this.providerDrafts(provider, active.protocol, [model]).concat(drafts);
    }
    return drafts;
  }

  /** Why none of a provider's models can be used, or an empty string. */
  private reasonOf(provider: HostModelProvider | undefined): string {
    if (provider?.status?.state === 'unreachable') return this.strings.providerNotRunning;
    if (provider?.status?.state === 'auth_error') return this.strings.providerAuthError;
    return '';
  }

  /** The foot for a chosen model: when the choice takes effect, or else its ID or the agent's word on it. */
  private footOf(draft: ModelDraft, origin: string): string {
    const kind = classifyProviderSwitch(this.agentId, this.hasTurns, this.effectiveBaseProvider(), draft.providerView);
    if (this.useGroupedMenu() && kind === 'handoff') return words([this.strings.switchHandoff, origin]);
    if (this.useGroupedMenu() && kind === 'same-protocol') return words([this.strings.switchNextTurn, origin]);
    return draft.model.about.length > 0 ? draft.model.about : draft.model.modelId;
  }

  private entryOf(draft: ModelDraft, origin: ModelOrigin, several: boolean): ModelEntry {
    const model = draft.model;
    const reason = this.reasonOf(draft.provider);
    const named = several || origin.upstream.length > 0;
    // The agent's Default stands for no one model, so it keeps what the agent says of it.
    const line = model.isDefault && model.about.length > 0
      ? model.about
      : words([named ? originText(origin) : '', reason.length > 0 ? reason : model.size]);
    const choice: ConfigChoice = draft.ownChoice ?? { value: model.modelId, name: model.title };
    return {
      id: draft.id,
      title: model.title,
      fullName: model.displayName,
      line,
      end: words([origin.upstream, several ? '' : reason]),
      spoken: [model.title, line].filter((part: string): boolean => part.length > 0).join(', '),
      providerView: draft.providerView,
      ownChoice: draft.ownChoice,
      markId: modelVendorMark(choice, this.agentId),
      rating: draft.ownChoice !== undefined ? modelRating(draft.ownChoice) : modelRatingOf(model.modelId, model.title),
      foot: this.footOf(draft, originText(origin)),
      searchText: `${model.displayName} ${model.modelId} ${originText(origin)}`.toLowerCase(),
      disabled: reason.length > 0 || this.isModelRowHeld(draft),
    };
  }

  private readSections(): void {
    const drafts = this.ownDrafts().concat(this.allProviderDrafts());
    const origins = resolveModelOrigins(drafts.map((draft: ModelDraft): ReadModel => draft.model));
    const several = new Set(drafts.map((draft: ModelDraft): string => draft.model.sourceId)).size > 1;
    const sections = new Map<string, ModelSection>();
    for (const draft of drafts) {
      const origin: ModelOrigin = origins.get(draft.model.key) ?? { source: draft.model.sourceName, upstream: '' };
      let section = sections.get(draft.model.sourceId);
      if (section === undefined) {
        const reason = this.reasonOf(draft.provider);
        section = {
          id: draft.model.sourceId,
          title: origin.source,
          detail: reason.length > 0 ? reason : formatProviderBalance(draft.provider?.balance),
          warn: reason.length > 0,
          entries: [],
        };
        sections.set(draft.model.sourceId, section);
      }
      section.entries.push(this.entryOf(draft, origin, several));
    }
    this.sections = Array.from(sections.values());
  }

  private allEntries(): ModelEntry[] {
    let entries: ModelEntry[] = [];
    for (const section of this.sections) entries = entries.concat(section.entries);
    return entries;
  }

  /**
   * The main list. With providers it holds the chosen model and at least one of each source; else
   * the first four, and the chosen one in the fourth row when it is not among them.
   */
  private mainEntries(): ModelEntry[] {
    const all = this.allEntries();
    const chosen = all.find((entry: ModelEntry): boolean => entry.id === this.selectedId());
    if (!this.useGroupedMenu()) {
      const first = all.slice(0, MAIN_ROWS);
      return chosen === undefined || first.includes(chosen) ? first : first.slice(0, MAIN_ROWS - 1).concat([chosen]);
    }
    if (all.length <= GROUPED_MAIN_LIMIT) return all;
    const picked = new Set<string>();
    if (chosen !== undefined) picked.add(chosen.id);
    // The providers' models fill the list before the agent's own.
    const ofProviders = (section: ModelSection): boolean => section.entries[0].providerView !== null;
    const order = this.sections.filter(ofProviders)
      .concat(this.sections.filter((section: ModelSection): boolean => !ofProviders(section)));
    for (const section of order) {
      if (picked.size < GROUPED_MAIN_LIMIT) picked.add(section.entries[0].id);
    }
    for (const section of order) {
      for (const entry of section.entries) {
        if (picked.size < GROUPED_MAIN_LIMIT) picked.add(entry.id);
      }
    }
    return all.filter((entry: ModelEntry): boolean => picked.has(entry.id));
  }

  /** What More models lists: everything with providers, else what the main list leaves out. */
  private moreSections(): ModelSection[] {
    if (this.useGroupedMenu()) return this.sections;
    const main = this.mainEntries().map((entry: ModelEntry): string => entry.id);
    return this.kept(this.sections, (entry: ModelEntry): boolean => !main.includes(entry.id));
  }

  private kept(sections: ModelSection[], keep: (entry: ModelEntry) => boolean): ModelSection[] {
    const out: ModelSection[] = [];
    for (const section of sections) {
      const entries = section.entries.filter(keep);
      if (entries.length === 0) continue;
      out.push({ id: section.id, title: section.title, detail: section.detail, warn: section.warn, entries });
    }
    return out;
  }

  private filteredMore(): ModelSection[] {
    const needle = this.query.trim().toLowerCase();
    const sections = this.moreSections();
    if (needle.length === 0) return sections;
    return this.kept(sections, (entry: ModelEntry): boolean => entry.searchText.includes(needle));
  }

  private countOf(sections: ModelSection[]): number {
    let count = 0;
    for (const section of sections) count += section.entries.length;
    return count;
  }

  private hiddenCount(): number {
    return this.allEntries().length - this.mainEntries().length;
  }

  private moreCountText(): string {
    const total = this.countOf(this.moreSections());
    return this.query.length === 0 ? total.toString() : `${this.countOf(this.filteredMore())} / ${total}`;
  }

  private hasSeveralSources(): boolean {
    return this.sections.length > 1;
  }

  /** All that a row draws, since a row whose key stays is not drawn again. */
  private rowKey(entry: ModelEntry): string {
    return [entry.id, entry.fullName, entry.line, entry.end, entry.disabled ? '1' : '0',
      this.selectedId() === entry.id ? '1' : '0'].join('\n');
  }

  private pickEntry(entry: ModelEntry): void {
    if (entry.disabled) return;
    if (entry.id === this.selectedId() && this.modelOption()?.pending !== undefined) {
      this.onClose();
      return;
    }
    if (this.useGroupedMenu() && this.onPickProvider !== undefined) {
      if (entry.providerView !== null) {
        this.onPickProvider(entry.providerView);
      } else {
        this.onPickProvider(null, entry.id);
      }
    } else {
      const option = this.modelOption();
      if (option !== undefined) this.onPick(option.id, entry.id);
    }
    this.onClose();
  }

  private isEmptySourcesState(): boolean {
    return this.useGroupedMenu() && this.sections.length === 0;
  }

  private showRefreshError(): boolean {
    if (this.refreshError.length === 0) return false;
    if (this.mainEntries().length > 0) return true;
    return this.online && !this.signedOut && !this.loading && !this.isEmptySourcesState();
  }

  private noModelsNotice(): ModelPickerNoModelsNotice {
    if (this.agentId.trim().length === 0) return 'none';
    const agent = this.agents.find((item: LiveAgent): boolean => item.id === this.agentId);
    return resolveModelPickerNoModelsNotice({
      hasModels: this.allEntries().length > 0,
      loading: this.loading,
      online: this.online,
      signedOut: this.signedOut,
      officialDisabled: this.isEmptySourcesState(),
      loadFailed: this.refreshError.length > 0,
      agentId: this.agentId,
      harnessId: agent?.harnessId,
      hostVersion: this.hostVersion,
    });
  }

  private noModelsNoticeText(notice: ModelPickerNoModelsNotice): string {
    if (notice === 'update_host') {
      return this.strings.noModelsUpdateHost ?? modelMenuNoModelsText('en', 'update_host');
    }
    if (notice === 'agent_managed') {
      return this.strings.noModelsAgentManaged ?? modelMenuNoModelsText('en', 'agent_managed');
    }
    return '';
  }

  private filteredAgents(): LiveAgent[] {
    const text = this.query.trim();
    if (text.length === 0) return this.agents;
    return this.agents.filter((agent: LiveAgent): boolean => matchesHarnessSearch(agent.id, agent.name, text));
  }

  /** The height a second level keeps, so the card does not jump. */
  private levelHeight(): number {
    return Math.min(this.cardMaxHeight, Math.max(this.mainHeight, 360));
  }

  private goBack(): void {
    this.query = '';
    this.level = 'main';
  }

  build() {
    Column() {
      if (this.showRefreshError()) {
        Text(this.refreshError).fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.danger).padding(8);
      }
      if (this.level === 'main') {
        this.MainLevel();
      } else if (this.level === 'more') {
        this.MoreLevel();
      } else {
        this.AgentsLevel();
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(6);
  }

  // MARK: The main level

  @Builder
  private MainLevel() {
    Column() {
      Scroll() {
        Column() {
          if (this.isEmptySourcesState()) {
            this.NoModelSourcesNotice();
          } else if (this.mainEntries().length > 0) {
            this.ModelsHead();
            ForEach(this.mainEntries(), (entry: ModelEntry) => {
              this.ModelRow(entry);
            }, (entry: ModelEntry): string => this.rowKey(entry));
            if (this.hiddenCount() > 0) {
              this.MoreModelsRow(this.hiddenCount());
            }
            if (this.isOptionHeld(this.modelOption())) {
              this.BetweenTurnsNote();
            }
          } else if (this.signedOut) {
            this.QuietModelNotice(this.strings.signedOutModels ?? modelMenuSignedOutText('en'));
          } else if (this.loading && this.online) {
            this.QuietModelNotice(this.strings.loadingModels ?? 'Loading…');
          } else if (!this.online) {
            this.QuietModelNotice(this.strings.offlineNotice ?? modelMenuOfflineText('en'));
          } else if (this.refreshError.length === 0 && this.noModelsNotice() !== 'none') {
            this.QuietModelNotice(this.noModelsNoticeText(this.noModelsNotice()));
          }
          this.SettingsRows();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .onAreaChange((_old: Area, next: Area): void => {
          this.mainHeight = Number(next.height);
        });
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: Math.max(120, this.cardMaxHeight - 30) })
      .width('100%');
      this.FootLine(this.footText());
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  private footText(): string {
    const chosen = this.allEntries().find((entry: ModelEntry): boolean => entry.id === this.selectedId());
    if (chosen !== undefined) return chosen.foot;
    return this.useGroupedMenu() ? this.strings.footFrom.replace('{agent}', this.currentAgentName()) : ' ';
  }

  @Builder
  private QuietModelNotice(text: string) {
    Text(text)
      .fontSize(scaledFont(12.5, this.textSizeIndex))
      .fontColor(this.palette.ink3)
      .lineHeight(scaledFont(18, this.textSizeIndex))
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 });
  }

  @Builder
  private NoModelSourcesNotice() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.warning });
        Text(this.strings.noModelSourcesTitle.replace('{agent}', this.currentAgentName()))
          .fontSize(scaledFont(14, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.strings.noModelSourcesDesc)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .lineHeight(scaledFont(18, this.textSizeIndex))
        .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 12, bottom: 12 })
    .borderRadius(12)
    .backgroundColor(this.palette.subtle)
    .margin({ top: 4, bottom: 4 });
  }

  @Builder
  private ModelsHead() {
    Row({ space: 12 }) {
      Text(this.strings.model)
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.faint)
        .maxLines(1)
        .layoutWeight(1);
      if (this.hasRatings()) {
        Row() {
          Text(this.strings.speed).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.faint)
            .width(BAR_WIDTH + BAR_GAP).maxLines(1).textOverflow({ overflow: TextOverflow.Clip });
          Text(this.strings.quality).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.faint)
            .width(BAR_WIDTH + BAR_GAP).maxLines(1).textOverflow({ overflow: TextOverflow.Clip });
          Text(this.strings.cost).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.faint)
            .width(BAR_WIDTH).maxLines(1).textOverflow({ overflow: TextOverflow.Clip });
        }
      }
    }
    .width('100%')
    .height(26)
    .padding({ left: 12, right: 12, top: 2 })
    .alignItems(VerticalAlign.Center);
  }

  private hasRatings(): boolean {
    return this.mainEntries().some((entry: ModelEntry): boolean => entry.rating !== null);
  }

  @Builder
  private RowRating(entry: ModelEntry) {
    if (entry.rating !== null) {
      RatingBars({
        speed: entry.rating.speed,
        quality: entry.rating.quality,
        cost: entry.rating.cost,
        lit: this.selectedId() === entry.id,
        isDark: this.isDark,
        control: this.palette.control,
      });
    } else if (entry.ownChoice !== undefined && this.hasRatings()) {
      Text(this.strings.varies)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.faint)
        .width(BAR_WIDTH * 3 + BAR_GAP * 2);
    }
  }

  @Builder
  private ModelRow(entry: ModelEntry) {
    Row({ space: 10 }) {
      VendorMark({ agentId: entry.markId, markSize: 18, isDark: this.isDark })
        .width(20);
      Column({ space: 1 }) {
        Row({ space: 10 }) {
          Flex({ alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(4) } }) {
            Text(entry.title)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(entry.disabled ? this.palette.ink3 : this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.selectedId() === entry.id) {
              YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.control }).flexShrink(0);
            }
          }
          .layoutWeight(1);
          this.RowRating(entry);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
        if (entry.line.length > 0) {
          Text(entry.line)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .borderRadius(12)
    .opacity(entry.disabled ? 0.52 : 1)
    .enabled(!entry.disabled)
    .accessibilityGroup(true)
    .accessibilityText(entry.spoken)
    .accessibilitySelected(this.selectedId() === entry.id)
    .onClick((): void => this.pickEntry(entry));
  }

  @Builder
  private BetweenTurnsNote() {
    Row({ space: 6 }) {
      YuyuIcon({ icon: 'clock', iconSize: 13, tint: this.palette.ink3 });
      Text(this.betweenTurnsText())
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: 12, right: 12, top: 4, bottom: 6 });
  }

  @Builder
  private MoreModelsRow(count: number) {
    Row({ space: 8 }) {
      Text(this.strings.moreModels)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
      Text(count.toString())
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.faint);
      YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
    }
    .width('100%')
    .constraintSize({ minHeight: 40 })
    .padding({ left: 12, right: 12 })
    .borderRadius(12)
    .onClick(() => {
      this.query = '';
      this.level = 'more';
    });
  }

  /** Effort, model-config selects, the agent's switches and Switch agent, under a hairline. */
  @Builder
  private SettingsRows() {
    if ((!this.isEmptySourcesState() && (this.effortOption() !== undefined ||
      modelConfigSelects(this.options).length > 0 || switchesOf(this.options).length > 0)) ||
      this.agents.length > 1) {
      Column() {
        Row()
          .width('100%')
          .height(0.5)
          .backgroundColor(this.palette.lineSubtle)
          .margin({ left: -6, right: -6, top: 4, bottom: 4 });
        if (!this.isEmptySourcesState()) {
          if (this.effortOption() !== undefined && effortDial(this.effortOption() as SessionConfig).stops.length > 0) {
            this.EffortRow();
          }
          ForEach(modelConfigSelects(this.options), (option: SessionConfig) => {
            this.SelectRow(option);
          }, (option: SessionConfig): string => option.id);
          ForEach(switchesOf(this.options), (option: SessionConfig) => {
            this.SwitchRow(option);
          }, (option: SessionConfig): string => option.id);
          if (this.hasHeldSettings()) {
            this.BetweenTurnsNote();
          }
        }
        if (this.agents.length > 1) {
          this.SwitchAgentRow();
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private EffortRow() {
    Column({ space: 6 }) {
      Text(this.effortOption()?.name ?? '')
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .opacity(this.isOptionHeld(this.effortOption()) && this.cancelValueOf(this.effortOption()).length === 0 ? 0.45 : 1);
      YuyuSegmented({
        options: effortDial(this.effortOption() as SessionConfig).stops.map((stop: EffortStop): string => stop.value),
        names: effortDial(this.effortOption() as SessionConfig).stops.map((stop: EffortStop): string => stop.name),
        selection: effortDial(this.effortOption() as SessionConfig).shown ?? '',
        palette: this.palette,
        dimmed: this.isOptionHeld(this.effortOption()),
        enabledValue: this.cancelValueOf(this.effortOption()),
        onPick: (value: string): void => {
          const option = this.effortOption();
          if (option !== undefined && (value !== option.value || option.pending !== undefined)) this.onPick(option.id, value);
        },
      });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 8, bottom: 6 });
  }

  @Builder
  private SelectRow(option: SessionConfig) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text(option.name)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3);
        Blank()
          .layoutWeight(1);
        if (option.choices.find((choice: ConfigChoice): boolean => choice.value === option.value)?.description !== undefined) {
          Text(option.choices.find((choice: ConfigChoice): boolean => choice.value === option.value)?.description ?? '')
            .fontSize(11.5)
            .fontColor(this.palette.faint)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .width('100%')
      .opacity(this.isOptionHeld(option) && this.cancelValueOf(option).length === 0 ? 0.45 : 1);
      YuyuSegmented({
        options: option.choices.map((choice: ConfigChoice): string => choice.value),
        names: option.choices.map((choice: ConfigChoice): string => choice.name),
        selection: typeof option.value === 'string' ? option.value : '',
        palette: this.palette,
        dimmed: this.isOptionHeld(option),
        enabledValue: this.cancelValueOf(option),
        onPick: (value: string): void => {
          if (value !== option.value || option.pending !== undefined) this.onPick(option.id, value);
        },
      });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 8, bottom: 6 });
  }

  @Builder
  private SwitchRow(option: SessionConfig) {
    Row({ space: 10 }) {
      YuyuIcon({
        icon: ultracodeOption([option]) !== undefined ? 'sparkles' :
          option.id.toLowerCase().includes('fast') ? 'bolt' : 'sliders',
        iconSize: 17,
        tint: isBooleanOn(option) ? this.palette.ink : this.palette.iconInk,
      })
        .width(20);
      Text(option.name)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(isBooleanOn(option) && ultracodeOption([option]) !== undefined ? this.palette.violet : this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      // shortcut: the native switch swallows taps inside the card's layered hit stack without
      // firing, so the row takes the tap and the toggle is display-only, force-rebuilt by the
      // value branch; upgrade if ArkUI fixes nesting.
      if (isBooleanOn(option)) {
        Toggle({ type: ToggleType.Switch, isOn: true })
          .selectedColor(this.palette.switchOn)
          .width(36)
          .height(20)
          .hitTestBehavior(HitTestMode.None);
      } else {
        Toggle({ type: ToggleType.Switch, isOn: false })
          .selectedColor(this.palette.switchOn)
          .width(36)
          .height(20)
          .hitTestBehavior(HitTestMode.None);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12 })
    .borderRadius(12)
    .opacity(this.isOptionHeld(option) ? 0.45 : 1)
    .enabled(!this.isOptionHeld(option))
    .onClick((): void => {
      if (this.isOptionHeld(option)) return;
      const now = this.options.find((item: SessionConfig): boolean => item.id === option.id);
      this.onPick(option.id, !(now !== undefined && isBooleanOn(now)));
    });
  }

  @Builder
  private SwitchAgentRow() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'relay', iconSize: 17, tint: this.palette.iconInk })
        .width(20);
      Text(this.strings.switchAgent)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12 })
    .borderRadius(12)
    .onClick(() => {
      this.query = '';
      this.level = 'agents';
    });
  }

  // MARK: The More models level

  @Builder
  private MoreLevel() {
    Column() {
      this.BackRow(this.strings.moreModels, this.moreCountText());
      MenuSearchBox({ query: this.query, promptText: this.strings.searchModels, clearLabel: this.strings.clear, palette: this.palette,
        onQuery: (text: string): void => {
          this.query = text;
        } });
      Scroll() {
        Column() {
          if (this.filteredMore().length === 0) {
            Text(this.strings.noModelsMatch)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding({ top: 24, bottom: 24 });
          }
          ForEach(this.filteredMore(), (section: ModelSection, index: number) => {
            if (this.hasSeveralSources()) {
              this.SourceHeading(section, index);
            }
            ForEach(section.entries, (entry: ModelEntry) => {
              this.MoreRow(entry);
            }, (entry: ModelEntry): string => this.rowKey(entry));
          }, (section: ModelSection): string => [section.id, section.title, section.detail,
            section.entries.map((entry: ModelEntry): string => this.rowKey(entry)).join('\n')].join('\n'));
          if (this.isOptionHeld(this.modelOption())) {
            this.BetweenTurnsNote();
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .layoutWeight(1)
      .width('100%');
      this.FootLine(this.strings.footFrom.replace('{agent}', this.currentAgentName()));
    }
    .width('100%')
    .height(this.levelHeight())
    .alignItems(HorizontalAlign.Start);
  }

  /** A source over its models, with why it cannot be used, or else what is left on its account. */
  @Builder
  private SourceHeading(section: ModelSection, index: number) {
    Row({ space: 8 }) {
      Text(section.title)
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.faint)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (section.detail.length > 0) {
        Text(section.detail)
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(section.warn ? this.palette.warning : this.palette.faint)
          .maxLines(1);
      }
    }
    .width('100%')
    .height(26)
    .padding({ left: 12, right: 12, top: index > 0 ? 6 : 2 })
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true);
  }

  @Builder
  private MoreRow(entry: ModelEntry) {
    Row({ space: 10 }) {
      VendorMark({ agentId: entry.markId, markSize: 18, isDark: this.isDark })
        .width(20);
      Text(entry.fullName)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(entry.disabled ? this.palette.ink3 : this.palette.ink)
        .layoutWeight(1);
      if (entry.end.length > 0) {
        Text(entry.end)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '45%' });
      }
      if (this.selectedId() === entry.id) {
        YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.control });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor(this.selectedId() === entry.id ? this.palette.selected : Color.Transparent)
    .opacity(entry.disabled ? 0.52 : 1)
    .enabled(!entry.disabled)
    .accessibilityGroup(true)
    .accessibilityText(entry.spoken)
    .accessibilitySelected(this.selectedId() === entry.id)
    .onClick((): void => this.pickEntry(entry));
  }

  // MARK: The agents level

  @Builder
  private AgentsLevel() {
    Column() {
      this.BackRow(this.strings.switchAgent, '');
      if (this.agents.length > 7) {
        MenuSearchBox({ query: this.query, promptText: this.strings.switchAgent, clearLabel: this.strings.clear, palette: this.palette,
          onQuery: (text: string): void => {
            this.query = text;
          } });
      }
      Scroll() {
        Column() {
          ForEach(this.filteredAgents(), (agent: LiveAgent) => {
            Row({ space: 10 }) {
              VendorMark({ agentId: agent.id, markSize: 20, isDark: this.isDark })
                .width(20);
              Text(agent.name)
                .fontSize(scaledFont(15, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              if (agent.id === this.agentId) {
                YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.control });
              }
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .padding({ left: 12, right: 12 })
            .borderRadius(12)
            .backgroundColor(agent.id === this.agentId ? this.palette.selected : Color.Transparent)
            .onClick(() => {
              this.onSwitchAgent(agent.id);
            });
          }, (agent: LiveAgent): string => agent.id);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: Math.max(120, this.cardMaxHeight - 96) })
      .width('100%');
      this.FootLine(this.strings.agentsOn.replace('{host}', this.hostName));
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  // MARK: Shared rows

  @Builder
  private BackRow(title: string, count: string) {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'back', iconSize: 16, tint: this.palette.ink3 })
        .width(20);
      Text(title)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .layoutWeight(1);
      if (count.length > 0) {
        Text(count)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.faint);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12 })
    .borderRadius(12)
    .onClick(() => this.goBack());
  }

  /** The last row: one quiet line, under a hairline from edge to edge. */
  @Builder
  private FootLine(text: string) {
    Column() {
      Row()
        .width('100%')
        .height(0.5)
        .backgroundColor(this.palette.lineSubtle)
        .margin({ left: -6, right: -6 });
      Text(text)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
        .padding({ left: 12, right: 12, top: 9, bottom: 4 });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .margin({ top: 4 });
  }
}

/** The strings the model menu shows; the agent's own names come from the host. */
export interface MenuStrings {
  model: string;
  speed: string;
  quality: string;
  cost: string;
  moreModels: string;
  searchModels: string;
  noModelsMatch: string;
  switchAgent: string;
  agentsOn: string;
  varies: string;
  footFrom: string;
  officialGroup: string;
  noModelSourcesTitle: string;
  noModelSourcesDesc: string;
  providerNotRunning: string;
  providerAuthError: string;
  switchNextTurn: string;
  switchHandoff: string;
  noModelsAgentManaged?: string;
  noModelsUpdateHost?: string;
  loadingModels?: string;
  offlineNotice?: string;
  signedOutModels?: string;
  betweenTurns?: string;
  clear: string;
}
