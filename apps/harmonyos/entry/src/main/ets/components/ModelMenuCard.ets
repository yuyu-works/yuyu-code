// The model menu, the desktop's model picker as a card, ported from Kettu for iOS ModelMenu.swift:
// the agent's models with their speed, quality and cost bars, More models, the effort, the
// agent's switches, Switch agent, and a line at the foot about the chosen model. More models and
// Switch agent are levels inside the card; choosing a model or an agent closes it.

import type {
  BoundModelProvider,
  ConfigChoice,
  HostModelProvider,
  ModelRating,
  ProviderModel,
  ProviderProtocol,
  SessionConfig,
  SessionProviderView,
} from '@yuyu/kit';
import {
  classifyProviderSwitch,
  effortDial,
  encodeProviderModelChoice,
  filterOfficialModelChoices,
  formatProviderBalance,
  formatProviderCompactPrice,
  formatProviderContextTokens,
  groupModels,
  isBooleanOn,
  isBooleanOption,
  matchesHarnessSearch,
  modelConfigSelects,
  modelRating,
  modelRatingOf,
  modelVendorMark,
  providerModelDisplayName,
  shouldUseGroupedModelMenu,
  splitModelName,
  switchesOf,
  ultracodeOption,
} from '@yuyu/kit';
import type { EffortStop, ModelGroup } from '@yuyu/kit';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { YuyuSegmented } from './ComposerParts';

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
  @Prop palette: ThemePalette;
  onQuery: (text: string) => void = () => {};

  build() {
    Row({ space: 8 }) {
      YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.faint });
      TextInput({ placeholder: this.promptText, text: this.query })
        .layoutWeight(1)
        .height(36)
        .fontSize(15)
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(Color.Transparent)
        .padding(0)
        .onChange((value: string) => this.onQuery(value));
      if (this.query.length > 0) {
        Row() {
          YuyuIcon({ icon: 'x-circle', iconSize: 15, tint: this.palette.faint });
        }
        .onClick(() => this.onQuery(''));
      }
    }
    .width('100%')
    .height(36)
    .padding({ left: 10, right: 10 })
    .borderRadius(10)
    .backgroundColor(this.palette.hover)
    .border({ width: 0.5, color: this.palette.line })
    .margin({ left: 6, right: 6, bottom: 4 });
  }
}

type MenuLevel = 'main' | 'more' | 'agents';

interface GroupedModelEntry {
  id: string;
  title: string;
  subtitle: string;
  providerView: SessionProviderView | null;
  officialChoice?: ConfigChoice;
  markId: string;
  rating: ModelRating | null;
  footCaption: string;
  searchText: string;
  disabled: boolean;
}

interface GroupedModelSection {
  id: string;
  title: string;
  detail: string;
  warn: boolean;
  entries: GroupedModelEntry[];
}

const GROUPED_MAIN_LIMIT: number = 6;

@Component
export struct ModelMenuCard {
  @Prop options: SessionConfig[] = [];
  @Prop refreshError: string = '';
  @Prop agents: LiveAgent[] = [];
  @Prop agentId: string = '';
  @Prop hostName: string = '';
  @Prop boundProviders: BoundModelProvider[] = [];
  @Prop hostProviders: HostModelProvider[] = [];
  @Prop activeProvider: SessionProviderView | null = null;
  @Prop baseProvider: SessionProviderView | null = null;
  @Prop officialDisabled: boolean = false;
  @Prop hasTurns: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @Prop cardMaxHeight: number = 520;
  @Prop strings: MenuStrings;
  onPick: (id: string, value: string | boolean) => void = () => {};
  onPickProvider?: (provider: SessionProviderView | null, officialModelId?: string) => void;
  onSwitchAgent: (agentId: string) => void = () => {};
  onClose: () => void = () => {};
  @State level: MenuLevel = 'main';
  @State query: string = '';
  @State mainHeight: number = 0;

  private modelOption(): SessionConfig | undefined {
    return this.options.find((option: SessionConfig): boolean => option.category === 'model' && !isBooleanOption(option));
  }

  private effortOption(): SessionConfig | undefined {
    return this.options.find((option: SessionConfig): boolean => option.category === 'thought_level' && !isBooleanOption(option));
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

  private activeGroupedSelectionId(): string {
    if (this.activeProvider !== null) {
      return encodeProviderModelChoice(this.activeProvider.providerId, this.activeProvider.model);
    }
    const val = this.modelOption()?.value;
    return typeof val === 'string' ? val : '';
  }

  private hostProviderById(providerId: string): HostModelProvider | undefined {
    for (let i = 0; i < this.hostProviders.length; i++) {
      if (this.hostProviders[i].id === providerId) return this.hostProviders[i];
    }
    return undefined;
  }

  private makeProviderEntry(
    provider: HostModelProvider,
    protocol: ProviderProtocol | undefined,
    model: ProviderModel,
    isDown: boolean,
  ): GroupedModelEntry {
    const title = providerModelDisplayName(model.id, model.name);
    const metaParts: string[] = [];
    const ctx = formatProviderContextTokens(model.contextWindow);
    if (ctx.length > 0) metaParts.push(ctx);
    const price = formatProviderCompactPrice(model.pricing);
    if (price.length > 0) metaParts.push(price);
    const subtitle = metaParts.join(' · ');
    const nextView: SessionProviderView = protocol !== undefined
      ? { providerId: provider.id, model: model.id, protocol }
      : { providerId: provider.id, model: model.id };
    const switchKind = classifyProviderSwitch(this.agentId, this.hasTurns, this.effectiveBaseProvider(), nextView);
    let footCaption = subtitle.length > 0 ? `${provider.name} · ${subtitle}` : provider.name;
    if (switchKind === 'handoff') {
      footCaption = `${this.strings.switchHandoff} · ${provider.name}`;
    } else if (switchKind === 'same-protocol') {
      footCaption = `${this.strings.switchNextTurn} · ${provider.name}`;
    }
    const syntheticChoice: ConfigChoice = { value: model.id, name: title };
    return {
      id: encodeProviderModelChoice(provider.id, model.id),
      title,
      subtitle,
      providerView: nextView,
      markId: modelVendorMark(syntheticChoice, this.agentId),
      rating: modelRatingOf(model.id, title),
      footCaption,
      searchText: `${title} ${model.id} ${provider.name}`.toLowerCase(),
      disabled: isDown,
    };
  }

  private groupedSections(): GroupedModelSection[] {
    if (!this.useGroupedMenu()) return [];
    const sections: GroupedModelSection[] = [];
    const seenProviderIds = new Set<string>();

    for (let i = 0; i < this.boundProviders.length; i++) {
      const bound = this.boundProviders[i];
      const provider = bound.provider;
      seenProviderIds.add(provider.id);
      const isUnreachable = provider.status?.state === 'unreachable';
      const isAuthBad = provider.status?.state === 'auth_error';
      const isDown = isUnreachable || isAuthBad;
      const balance = formatProviderBalance(provider.balance);
      const detail = isUnreachable
        ? this.strings.providerNotRunning
        : (isAuthBad ? this.strings.providerAuthError : balance);

      const availableModels: ProviderModel[] = [];
      for (let j = 0; j < provider.models.length; j++) {
        if (provider.models[j].missingUpstream !== true) {
          availableModels.push(provider.models[j]);
        }
      }
      const enabledModels: ProviderModel[] = [];
      for (let j = 0; j < availableModels.length; j++) {
        if (availableModels[j].enabled) enabledModels.push(availableModels[j]);
      }
      const candidates: ProviderModel[] = enabledModels.length > 0
        ? enabledModels.slice()
        : (availableModels.length > 0 ? availableModels.slice() : provider.models.slice());

      if (this.activeProvider !== null && this.activeProvider.providerId === provider.id) {
        const activeId = this.activeProvider.model;
        if (activeId.length > 0 && !candidates.some((m: ProviderModel): boolean => m.id === activeId)) {
          candidates.unshift({ id: activeId, enabled: true });
        }
      }
      if (candidates.length === 0 && bound.mainModel.length > 0) {
        candidates.push({ id: bound.mainModel, enabled: true });
      }

      const entries: GroupedModelEntry[] = [];
      for (let j = 0; j < candidates.length; j++) {
        entries.push(this.makeProviderEntry(provider, bound.protocol, candidates[j], isDown));
      }
      if (entries.length > 0) {
        sections.push({
          id: provider.id,
          title: provider.name,
          detail,
          warn: isDown,
          entries,
        });
      }
    }

    if (this.activeProvider !== null && !seenProviderIds.has(this.activeProvider.providerId)) {
      const activeProv = this.activeProvider;
      const rec = this.hostProviderById(activeProv.providerId);
      const provName = rec !== undefined ? rec.name : activeProv.providerId;
      let modelMeta: ProviderModel | undefined = undefined;
      if (rec !== undefined) {
        for (let j = 0; j < rec.models.length; j++) {
          if (rec.models[j].id === activeProv.model) {
            modelMeta = rec.models[j];
            break;
          }
        }
      }
      const fallbackModel: ProviderModel = modelMeta ?? { id: activeProv.model, enabled: true };
      const fallbackProvider: HostModelProvider = rec ?? {
        id: activeProv.providerId,
        name: provName,
        category: 'custom',
        enabled: true,
        hasKey: true,
        endpoints: {},
        models: [fallbackModel],
      };
      const isDown = fallbackProvider.status?.state === 'unreachable' ||
        fallbackProvider.status?.state === 'auth_error';
      const entry = this.makeProviderEntry(fallbackProvider, activeProv.protocol, fallbackModel, isDown);
      sections.unshift({
        id: activeProv.providerId,
        title: provName,
        detail: '',
        warn: isDown,
        entries: [entry],
      });
    }

    const modelOpt = this.modelOption();
    const currentOfficialValue = typeof modelOpt?.value === 'string' ? modelOpt.value : '';
    const officialChoices = filterOfficialModelChoices(
      modelOpt?.choices ?? [],
      this.officialDisabled,
      this.activeProvider ?? this.baseProvider,
      this.hasTurns,
      currentOfficialValue,
    );
    if (officialChoices.length > 0) {
      const switchKind = classifyProviderSwitch(this.agentId, this.hasTurns, this.effectiveBaseProvider(), null);
      const entries: GroupedModelEntry[] = [];
      for (let i = 0; i < officialChoices.length; i++) {
        const choice = officialChoices[i];
        const split = splitModelName(choice);
        let footCaption = split.line ?? choice.name;
        if (switchKind === 'handoff') {
          footCaption = `${this.strings.switchHandoff} · ${this.strings.officialGroup}`;
        } else if (switchKind === 'same-protocol') {
          footCaption = `${this.strings.switchNextTurn} · ${this.strings.officialGroup}`;
        }
        entries.push({
          id: choice.value,
          title: split.name,
          subtitle: split.line ?? '',
          providerView: null,
          officialChoice: choice,
          markId: modelVendorMark(choice, this.agentId),
          rating: modelRating(choice),
          footCaption,
          searchText: `${split.name} ${choice.name} ${choice.value} ${this.strings.officialGroup}`.toLowerCase(),
          disabled: false,
        });
      }
      sections.push({
        id: '__official__',
        title: this.strings.officialGroup,
        detail: '',
        warn: false,
        entries,
      });
    }

    return sections;
  }

  private groupedMainSections(): GroupedModelSection[] {
    const all = this.groupedSections();
    const activeId = this.activeGroupedSelectionId();
    let totalCount = 0;
    for (let i = 0; i < all.length; i++) totalCount += all[i].entries.length;
    if (totalCount <= GROUPED_MAIN_LIMIT) return all;

    const pickedIds = new Set<string>();
    // Always include the currently active entry first.
    if (activeId.length > 0) {
      for (let i = 0; i < all.length; i++) {
        for (let j = 0; j < all[i].entries.length; j++) {
          if (all[i].entries[j].id === activeId) {
            pickedIds.add(activeId);
            break;
          }
        }
      }
    }
    // Guarantee at least one entry per section when possible, then fill remaining slots in order.
    for (let i = 0; i < all.length && pickedIds.size < GROUPED_MAIN_LIMIT; i++) {
      if (all[i].entries.length > 0) {
        pickedIds.add(all[i].entries[0].id);
      }
    }
    for (let i = 0; i < all.length && pickedIds.size < GROUPED_MAIN_LIMIT; i++) {
      for (let j = 0; j < all[i].entries.length && pickedIds.size < GROUPED_MAIN_LIMIT; j++) {
        pickedIds.add(all[i].entries[j].id);
      }
    }

    const out: GroupedModelSection[] = [];
    for (let i = 0; i < all.length; i++) {
      const sec = all[i];
      const kept = sec.entries.filter((e: GroupedModelEntry): boolean => pickedIds.has(e.id));
      if (kept.length > 0) {
        out.push({
          id: sec.id,
          title: sec.title,
          detail: sec.detail,
          warn: sec.warn,
          entries: kept,
        });
      }
    }
    return out;
  }

  private groupedMoreCount(): number {
    const all = this.groupedSections();
    const main = this.groupedMainSections();
    let total = 0;
    let shown = 0;
    for (let i = 0; i < all.length; i++) total += all[i].entries.length;
    for (let i = 0; i < main.length; i++) shown += main[i].entries.length;
    return Math.max(0, total - shown);
  }

  private groupedTotalCount(): number {
    const all = this.groupedSections();
    let total = 0;
    for (let i = 0; i < all.length; i++) total += all[i].entries.length;
    return total;
  }

  private filteredGroupedSections(): GroupedModelSection[] {
    const needle = this.query.trim().toLowerCase();
    const all = this.groupedSections();
    if (needle.length === 0) return all;
    const out: GroupedModelSection[] = [];
    for (let i = 0; i < all.length; i++) {
      const sec = all[i];
      const matched = sec.entries.filter((e: GroupedModelEntry): boolean => e.searchText.includes(needle));
      if (matched.length > 0) {
        out.push({
          id: sec.id,
          title: sec.title,
          detail: sec.detail,
          warn: sec.warn,
          entries: matched,
        });
      }
    }
    return out;
  }

  private filteredGroupedEntryCount(): number {
    const list = this.filteredGroupedSections();
    let count = 0;
    for (let i = 0; i < list.length; i++) count += list[i].entries.length;
    return count;
  }

  private pickGroupedEntry(entry: GroupedModelEntry): void {
    if (entry.disabled) return;
    if (entry.providerView !== null) {
      if (this.onPickProvider !== undefined) {
        this.onPickProvider(entry.providerView);
      }
      this.onClose();
      return;
    }
    if (entry.officialChoice !== undefined) {
      if (this.onPickProvider !== undefined) {
        this.onPickProvider(null, entry.officialChoice.value);
      } else {
        const option = this.modelOption();
        if (option !== undefined) {
          this.onPick(option.id, entry.officialChoice.value);
        }
      }
    }
    this.onClose();
  }

  private isEmptySourcesState(): boolean {
    return this.useGroupedMenu() && this.groupedSections().length === 0;
  }

  /** The first four models, and the chosen one in the fourth row when it is not among them. */
  private shownModels(): ConfigChoice[] {
    const choices = this.modelOption()?.choices ?? [];
    const first = choices.slice(0, MAIN_ROWS);
    const chosen = choices.find((choice: ConfigChoice): boolean => choice.value === this.modelOption()?.value);
    if (chosen === undefined || first.some((choice: ConfigChoice): boolean => choice.value === chosen.value)) {
      return first;
    }
    return first.slice(0, MAIN_ROWS - 1).concat([chosen]);
  }

  private moreModels(): ConfigChoice[] {
    const shown = this.shownModels().map((choice: ConfigChoice): string => choice.value);
    return (this.modelOption()?.choices ?? []).filter((choice: ConfigChoice): boolean => !shown.includes(choice.value));
  }

  private filteredMore(): ConfigChoice[] {
    const text = this.query.trim().toLowerCase();
    const all = this.moreModels();
    if (text.length === 0) return all;
    return all.filter((choice: ConfigChoice): boolean => choice.name.toLowerCase().includes(text));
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
      if (this.refreshError.length > 0) {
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
          if (this.useGroupedMenu()) {
            if (this.groupedSections().length === 0) {
              this.NoModelSourcesNotice();
            } else {
              ForEach(this.groupedMainSections(), (section: GroupedModelSection, secIdx: number) => {
                this.GroupedSectionHeader(section, secIdx);
                ForEach(section.entries, (entry: GroupedModelEntry) => {
                  this.GroupedEntryRow(entry);
                }, (entry: GroupedModelEntry): string => `${section.id}:${entry.id}:${this.activeGroupedSelectionId() === entry.id ? 1 : 0}`);
              }, (section: GroupedModelSection): string => `${section.id}:${section.entries.length}:${section.detail}`);
              if (this.groupedMoreCount() > 0) {
                this.MoreModelsRow(this.groupedMoreCount());
              }
            }
          } else if (this.modelOption() !== undefined && this.shownModels().length > 0) {
            this.ModelsHead();
            ForEach(this.shownModels(), (choice: ConfigChoice) => {
              this.ModelRow(choice);
            }, (choice: ConfigChoice): string => choice.value);
            if (this.moreModels().length > 0) {
              this.MoreModelsRow(this.moreModels().length);
            }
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

  /** What the foot says: the chosen model's line, or its name. */
  private footText(): string {
    if (this.useGroupedMenu()) {
      const sections = this.groupedSections();
      if (sections.length === 0) {
        return this.strings.footFrom.replace('{agent}', this.currentAgentName());
      }
      const activeId = this.activeGroupedSelectionId();
      for (let i = 0; i < sections.length; i++) {
        for (let j = 0; j < sections[i].entries.length; j++) {
          if (sections[i].entries[j].id === activeId) {
            return sections[i].entries[j].footCaption;
          }
        }
      }
      return this.strings.footFrom.replace('{agent}', this.currentAgentName());
    }
    const chosen = this.shownModels().find((choice: ConfigChoice): boolean => choice.value === this.modelOption()?.value);
    if (chosen === undefined) return ' ';
    return splitModelName(chosen).line ?? chosen.name;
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
  private GroupedSectionHeader(section: GroupedModelSection, index: number) {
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
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private GroupedEntryRow(entry: GroupedModelEntry) {
    Row({ space: 10 }) {
      VendorMark({ agentId: entry.markId, markSize: 18, isDark: this.isDark })
        .width(20);
      Column({ space: 1 }) {
        Row({ space: 4 }) {
          Text(entry.title)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(entry.disabled ? this.palette.ink3 : this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.activeGroupedSelectionId() === entry.id) {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.control });
          }
        }
        .alignItems(VerticalAlign.Center);
        if (entry.subtitle.length > 0) {
          Text(entry.subtitle)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (entry.rating !== null) {
        RatingBars({
          speed: entry.rating.speed,
          quality: entry.rating.quality,
          cost: entry.rating.cost,
          lit: this.activeGroupedSelectionId() === entry.id,
          isDark: this.isDark,
          control: this.palette.control,
        });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 46 })
    .padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .borderRadius(12)
    .backgroundColor(this.activeGroupedSelectionId() === entry.id ? this.palette.selected : Color.Transparent)
    .opacity(entry.disabled ? 0.52 : 1)
    .onClick((): void => {
      this.pickGroupedEntry(entry);
    });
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
      if (this.shownModels().some((choice: ConfigChoice): boolean => modelRating(choice) !== null)) {
        Row({ space: BAR_GAP }) {
          Text(this.strings.speed).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.faint)
            .width(BAR_WIDTH).maxLines(1).textOverflow({ overflow: TextOverflow.Clip });
          Text(this.strings.quality).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.palette.faint)
            .width(BAR_WIDTH).maxLines(1).textOverflow({ overflow: TextOverflow.Clip });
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

  @Builder
  private ModelRow(choice: ConfigChoice) {
    Row({ space: 10 }) {
      VendorMark({ agentId: modelVendorMark(choice, this.agentId), markSize: 18, isDark: this.isDark })
        .width(20);
      Column({ space: 1 }) {
        Row({ space: 4 }) {
          Text(splitModelName(choice).name)
            .fontSize(scaledFont(15, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.modelOption()?.value === choice.value) {
            YuyuIcon({ icon: 'check', iconSize: 12, tint: this.palette.control });
          }
        }
        .alignItems(VerticalAlign.Center);
        if (splitModelName(choice).line !== null) {
          Text(splitModelName(choice).line ?? '')
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (modelRating(choice) !== null) {
        RatingBars({
          speed: modelRating(choice)?.speed ?? 0,
          quality: modelRating(choice)?.quality ?? 0,
          cost: modelRating(choice)?.cost ?? 0,
          lit: this.modelOption()?.value === choice.value,
          isDark: this.isDark,
          control: this.palette.control,
        });
      } else if (this.shownModels().some((row: ConfigChoice): boolean => modelRating(row) !== null)) {
        Text(this.strings.varies)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontColor(this.palette.faint)
          .width(BAR_WIDTH * 3 + BAR_GAP * 2);
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 12, right: 12, top: 6, bottom: 6 })
    .borderRadius(12)
    .onClick(() => {
      const option = this.modelOption();
      if (option !== undefined) {
        this.onPick(option.id, choice.value);
      }
      this.onClose();
    });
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
        .fontColor(this.palette.ink3);
      YuyuSegmented({
        options: effortDial(this.effortOption() as SessionConfig).stops.map((stop: EffortStop): string => stop.value),
        names: effortDial(this.effortOption() as SessionConfig).stops.map((stop: EffortStop): string => stop.name),
        selection: effortDial(this.effortOption() as SessionConfig).shown ?? '',
        palette: this.palette,
        onPick: (value: string): void => {
          const option = this.effortOption();
          if (option !== undefined && value !== option.value) this.onPick(option.id, value);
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
      .width('100%');
      YuyuSegmented({
        options: option.choices.map((choice: ConfigChoice): string => choice.value),
        names: option.choices.map((choice: ConfigChoice): string => choice.name),
        selection: typeof option.value === 'string' ? option.value : '',
        palette: this.palette,
        onPick: (value: string): void => {
          if (value !== option.value) this.onPick(option.id, value);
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
    .onClick((): void => {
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
      this.BackRow(
        this.strings.moreModels,
        this.useGroupedMenu()
          ? (this.query.length === 0
            ? this.groupedTotalCount().toString()
            : `${this.filteredGroupedEntryCount()} / ${this.groupedTotalCount()}`)
          : (this.query.length === 0
            ? this.moreModels().length.toString()
            : `${this.filteredMore().length} / ${this.moreModels().length}`),
      );
      MenuSearchBox({ query: this.query, promptText: this.strings.searchModels, palette: this.palette,
        onQuery: (text: string): void => {
          this.query = text;
        } });
      Scroll() {
        Column() {
          if (this.useGroupedMenu()) {
            if (this.filteredGroupedSections().length === 0) {
              Text(this.strings.noModelsMatch)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 24, bottom: 24 });
            }
            ForEach(this.filteredGroupedSections(), (section: GroupedModelSection, secIdx: number) => {
              this.GroupedSectionHeader(section, secIdx);
              ForEach(section.entries, (entry: GroupedModelEntry) => {
                this.GroupedEntryRow(entry);
              }, (entry: GroupedModelEntry): string => `more:${section.id}:${entry.id}:${this.activeGroupedSelectionId() === entry.id ? 1 : 0}`);
            }, (section: GroupedModelSection): string => `more-sec:${section.id}:${section.entries.length}`);
          } else {
            if (this.filteredMore().length === 0) {
              Text(this.strings.noModelsMatch)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 24, bottom: 24 });
            }
            ForEach(groupModels(this.filteredMore()), (group: ModelGroup) => {
              if (groupModels(this.filteredMore()).length > 1 && group.name.length > 0) {
                Text(group.name)
                  .fontSize(11)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.faint)
                  .padding({ left: 12, right: 12, top: 10, bottom: 4 })
                  .width('100%');
              }
              ForEach(group.items, (choice: ConfigChoice) => {
                this.MoreRow(choice);
              }, (choice: ConfigChoice): string => choice.value);
            }, (group: ModelGroup): string => group.name);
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

  @Builder
  private MoreRow(choice: ConfigChoice) {
    Row({ space: 10 }) {
      VendorMark({ agentId: modelVendorMark(choice, this.agentId), markSize: 18, isDark: this.isDark })
        .width(20);
      Text(choice.name)
        .fontSize(scaledFont(15, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      if (this.modelOption()?.value === choice.value) {
        YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.control });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 42 })
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(12)
    .backgroundColor(this.modelOption()?.value === choice.value ? this.palette.selected : Color.Transparent)
    .onClick(() => {
      const option = this.modelOption();
      if (option !== undefined) {
        this.onPick(option.id, choice.value);
      }
      this.onClose();
    });
  }

  // MARK: The agents level

  @Builder
  private AgentsLevel() {
    Column() {
      this.BackRow(this.strings.switchAgent, '');
      if (this.agents.length > 7) {
        MenuSearchBox({ query: this.query, promptText: this.strings.switchAgent, palette: this.palette,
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
}
