// The agents a model provider is on for: a switch each on the provider's own page, and chips while
// one is added.

import type { AgentProviderBindingConfig, AgentProvidersConfig, HostModelProvider, RichAgentStatus } from '@yuyu/kit';
import { isProviderOnFor, resolveProviderRoute, supportedProtocolsForHarness, supportsModelProviders } from '@yuyu/kit';
import { prepareProtocolConverter, ProvidersRpcCaller, setProviderForAgents } from '../state/ProvidersProtocol';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { AgentBubble } from './AgentMark';
import { TurnDots } from './TurnDots';

/** The agents a model provider can be on for. */
export function agentsTakingProviders(agents: RichAgentStatus[]): RichAgentStatus[] {
  return agents.filter((a: RichAgentStatus): boolean => a.available && a.enabled && supportsModelProviders(a.id));
}

/** Whether the agent can reach the provider once it is on. */
export function reachesProvider(provider: HostModelProvider, agent: RichAgentStatus): boolean {
  return resolveProviderRoute(agent.id, provider).kind !== 'unavailable';
}

/** What the agents use after a change, and a line that names the ones it did not work for. */
export interface ProviderSwitchResult {
  configs: Record<string, AgentProvidersConfig>;
  failure: string;
}

/** Turns a provider on or off for agents; throws when nothing could be written. */
export async function switchProviderForAgents(
  rpc: ProvidersRpcCaller,
  provider: HostModelProvider,
  on: boolean,
  agents: RichAgentStatus[],
  lang: AppLanguage,
): Promise<ProviderSwitchResult> {
  const change = await setProviderForAgents(rpc, provider.id, on, agents.map((a: RichAgentStatus): string => a.id));
  const failed = agents.filter((a: RichAgentStatus): boolean => change.failures[a.id] !== undefined);
  let converts = false;
  for (let i = 0; i < agents.length; i++) {
    const config = change.configs[agents[i].id];
    if (config === undefined || !isProviderOnFor(agents[i].id, provider, config)) continue;
    const binding = config.bindings.find((b: AgentProviderBindingConfig): boolean => b.providerId === provider.id);
    if (resolveProviderRoute(agents[i].id, provider, binding).kind === 'convert') converts = true;
  }
  if (converts) void prepareProtocolConverter(rpc);
  let failure = '';
  if (failed.length > 0) {
    const t = providersThemesStrings(lang);
    failure = (on ? t.providersTurnOnFailed : t.providersTurnOffFailed)
      .replace('{agents}', failed.map((a: RichAgentStatus): string => a.name).join(lang === 'zh-CN' ? '、' : ', '))
      .replace('{error}', change.failures[failed[0].id]);
  }
  const result: ProviderSwitchResult = { configs: change.configs, failure };
  return result;
}

/** The agents on a provider's own page, a switch each and one button for all of them. */
@Component
export struct ProviderAgentsSection {
  @Prop provider: HostModelProvider;
  @Prop agents: RichAgentStatus[] = [];
  /** What each agent uses; `configsRead` is false until it is known. */
  @Prop configs: Record<string, AgentProvidersConfig> = {};
  @Prop configsRead: boolean = false;
  /** The agents whose switch is being saved. */
  @Prop changing: string[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onUse: (agents: RichAgentStatus[], on: boolean) => void = () => {};
  onRead: () => void = () => {};

  private bound(agent: RichAgentStatus): boolean {
    const bindings = this.configs[agent.id]?.bindings ?? [];
    return bindings.some((b: AgentProviderBindingConfig): boolean => b.providerId === this.provider.id);
  }

  /** One the agent has but can no longer reach stays on, so that it can be turned off. */
  private isOn(agent: RichAgentStatus): boolean {
    return isProviderOnFor(agent.id, this.provider, this.configs[agent.id]) ||
      (!reachesProvider(this.provider, agent) && this.bound(agent));
  }

  private able(): RichAgentStatus[] {
    return this.agents.filter((a: RichAgentStatus): boolean => reachesProvider(this.provider, a));
  }

  private off(): RichAgentStatus[] {
    return this.able().filter((a: RichAgentStatus): boolean => !this.isOn(a));
  }

  private title(): string {
    const title = providersThemesStrings(this.lang).providersUsedInSection;
    if (!this.configsRead) return title;
    return `${title}  ${this.agents.filter((a: RichAgentStatus): boolean => this.isOn(a)).length}`;
  }

  private needs(agent: RichAgentStatus): string {
    const first = supportedProtocolsForHarness(agent.id)[0];
    const name = first === 'anthropic' ? 'Anthropic' : first === 'gemini' ? 'Gemini'
      : first === 'responses' ? 'OpenAI Responses' : 'OpenAI Chat';
    return providersThemesStrings(this.lang).providersNeedsAddress.replace('{protocol}', name);
  }

  private rowKey(agent: RichAgentStatus): string {
    return `${agent.id}:${this.isOn(agent)}:${this.changing.includes(agent.id)}:${reachesProvider(this.provider, agent)}`;
  }

  build() {
    Column({ space: 6 }) {
      Row() {
        Text(this.title())
          .fontSize(scaledFont(12.5, this.textScaleIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .layoutWeight(1)
        if (this.changing.length > 1) {
          TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
        } else if (this.configsRead && this.able().length > 1) {
          Text(this.off().length === 0
            ? providersThemesStrings(this.lang).providersTurnOffAll
            : providersThemesStrings(this.lang).providersTurnOnAll)
            .fontSize(scaledFont(12.5, this.textScaleIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 12, top: 6, bottom: 6 })
            .onClick(() => {
              if (this.changing.length > 0) return;
              const off = this.off();
              this.onUse(off.length === 0 ? this.able() : off, off.length > 0);
            })
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 28 })
      .padding({ left: 4, right: 4 })

      Column() {
        if (!this.configsRead) {
          Row({ space: 10 }) {
            Text(providersThemesStrings(this.lang).providersAgentsUnread)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.palette.ink3)
              .layoutWeight(1)
            Text(providersThemesStrings(this.lang).providersTryAgain)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .onClick(() => this.onRead())
          }
          .width('100%')
          .padding(14)
        } else {
          ForEach(this.agents, (agent: RichAgentStatus, idx: number) => {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 48 })
            }
            Row({ space: 10 }) {
              AgentBubble({
                agentId: agent.id, agentName: agent.name, isDark: this.isDark, ink: this.palette.ink,
                bubbleColor: '#00000000', bubbleSize: 24,
              })
              Column({ space: 2 }) {
                Text(agent.name)
                  .fontSize(scaledFont(15, this.textScaleIndex))
                  .fontColor(this.palette.ink)
                if (!reachesProvider(this.provider, agent)) {
                  Text(this.needs(agent))
                    .fontSize(scaledFont(12, this.textScaleIndex))
                    .fontColor(this.palette.ink3)
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.isOn(agent) })
                .selectedColor(this.palette.switchOn)
                .enabled((reachesProvider(this.provider, agent) || this.isOn(agent)) && !this.changing.includes(agent.id))
                .onChange((isOn: boolean) => {
                  if (isOn !== this.isOn(agent)) this.onUse([agent], isOn);
                })
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 9, bottom: 9 })
          }, (agent: RichAgentStatus): string => this.rowKey(agent))
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })

      Text(providersThemesStrings(this.lang).providersUsedInFooter)
        .fontSize(scaledFont(12, this.textScaleIndex))
        .fontColor(this.palette.ink3)
        .padding({ left: 4 })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}

/**
 * The agents a provider will be on for, picked while it is added: small enough to leave the
 * provider's models in sight however many agents there are.
 */
@Component
export struct ProviderAgentPicks {
  @Prop agents: RichAgentStatus[] = [];
  @Prop picked: string[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onPicked: (ids: string[]) => void = () => {};

  private all(): boolean {
    return this.agents.every((a: RichAgentStatus): boolean => this.picked.includes(a.id));
  }

  build() {
    Column({ space: 6 }) {
      Row() {
        Text(`${providersThemesStrings(this.lang).providersUsedInSection}  ${this.picked.length}`)
          .fontSize(scaledFont(12.5, this.textScaleIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .layoutWeight(1)
        if (this.agents.length > 1) {
          Text(this.all()
            ? providersThemesStrings(this.lang).providersSelectNone
            : providersThemesStrings(this.lang).providersSelectAll)
            .fontSize(scaledFont(12.5, this.textScaleIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 12, top: 6, bottom: 6 })
            .onClick(() => this.onPicked(this.all() ? [] : this.agents.map((a: RichAgentStatus): string => a.id)))
        }
      }
      .width('100%')
      .padding({ left: 4, right: 4 })

      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.agents, (agent: RichAgentStatus) => {
          Row({ space: 4 }) {
            AgentBubble({
              agentId: agent.id, agentName: agent.name, isDark: this.isDark, ink: this.palette.ink,
              bubbleColor: '#00000000', bubbleSize: 26,
            })
            Text(agent.name)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.picked.includes(agent.id) ? this.palette.control : this.palette.ink)
              .maxLines(1)
          }
          .height(38)
          .padding({ left: 8, right: 13 })
          .margin({ right: 8, bottom: 8 })
          .borderRadius(19)
          .backgroundColor(this.picked.includes(agent.id) ? this.palette.primaryBg : this.palette.card)
          .border({ width: 1, color: this.picked.includes(agent.id) ? this.palette.control : this.palette.line })
          .onClick(() => this.onPicked(this.picked.includes(agent.id)
            ? this.picked.filter((id: string): boolean => id !== agent.id)
            : this.picked.concat([agent.id])))
        }, (agent: RichAgentStatus): string => `${agent.id}:${this.picked.includes(agent.id)}`)
      }
      .width('100%')

      Text(providersThemesStrings(this.lang).providersPicksFooter)
        .fontSize(scaledFont(12, this.textScaleIndex))
        .fontColor(this.palette.ink3)
        .padding({ left: 4 })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
