// Agents & Providers hub page (1:1 port of Kettu/Hosts/AgentsPages.swift):
// - Lists all builtin & custom agents with status, account email, update badges, and quick enable toggle
// - Add custom agent modal (AddCustomAgentSheet)
// - Check agents & check updates actions
// - Navigates into HostAgentDetailPage & HostHarnessesPage

import type { RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { AddCustomAgentSheet } from '../components/AgentKeySheet';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct HostAgentsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onOpenAgent: (agentId: string) => void = () => {};
  onOpenHarnesses: () => void = () => {};

  @State checking: boolean = false;
  @State showAddSheet: boolean = false;

  aboutToAppear(): void {
    void this.store.refreshHostAgents(this.hostId);
  }

  private agents(): RichAgentStatus[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostRichAgentsByHost[this.hostId] ?? [];
  }

  private async runCheckUpdates(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.store.checkHostAgentUpdates(this.hostId);
    } catch {
      // Ignore error.
    } finally {
      this.checking = false;
    }
  }

  @Builder
  private AddCustomModal() {
    AddCustomAgentSheet({
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAdd: async (name: string, command: string, args: string[], color: string): Promise<void> => {
        await this.store.addHostCustomAgent(this.hostId, name, command, args, color);
      },
      onClose: (): void => { this.showAddSheet = false; },
    });
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).agentsTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 14 }) {
          Row({ space: 10 }) {
            Button(this.checking ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).agentCheckUpdates)
              .height(38).borderRadius(12).layoutWeight(1)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .enabled(!this.checking)
              .onClick((): void => { void this.runCheckUpdates(); });

            Button(`+ ${hostAdminStrings(this.strings.language).agentAddCustom}`)
              .height(38).padding({ left: 14, right: 14 }).borderRadius(12)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600)
              .fontColor('#FFFFFF').backgroundColor(this.palette.control)
              .onClick((): void => { this.showAddSheet = true; });
          }
          .width('100%');

          // Harnesses & Environment shortcut row
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'wrench', iconSize: 18, tint: this.palette.control });
            Text(hostAdminStrings(this.strings.language).harnessesTitle)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
          }
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .width('100%')
          .onClick((): void => this.onOpenHarnesses());

          Column() {
            if (this.agents().length === 0) {
              Text(hostAdminStrings(this.strings.language).hostNoAgents)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding(16);
            } else {
              ForEach(this.agents(), (agent: RichAgentStatus, idx: number) => {
                Column() {
                  if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                  Row({ space: 10 }) {
                    Column()
                      .width(10).height(10).borderRadius(5)
                      .backgroundColor(agent.color ?? (agent.available ? this.palette.success : this.palette.ink3));
                    Column({ space: 2 }) {
                      Row({ space: 6 }) {
                        Text(agent.name)
                          .fontSize(scaledFont(15, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                          .maxLines(1);
                        if (agent.updateAvailable) {
                          Text(hostAdminStrings(this.strings.language).agentUpdateBadge)
                            .fontSize(scaledFont(10.5, this.store.textSizeIndex)).fontWeight(600)
                            .fontColor(this.palette.control).padding({ left: 6, right: 6, top: 1, bottom: 1 })
                            .borderRadius(8).backgroundColor(this.palette.controlTint);
                        }
                      }
                      Text(agent.available
                        ? (agent.account?.email ?? agent.cli?.version ?? hostAdminStrings(this.strings.language).agentInstalledBadge)
                        : hostAdminStrings(this.strings.language).agentMissingBadge)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)
                    .onClick((): void => this.onOpenAgent(agent.id));

                    if (agent.task?.status === 'running') {
                      TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 15 });
                    } else {
                      Toggle({ type: ToggleType.Switch, isOn: agent.enabled })
                        .selectedColor(this.palette.switchOn)
                        .onChange((isOn: boolean): void => {
                          if (isOn !== agent.enabled) {
                            void this.store.setHostAgentEnabled(this.hostId, agent.id, isOn);
                          }
                        });
                    }
                    YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 })
                      .onClick((): void => this.onOpenAgent(agent.id));
                  }
                  .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                  .width('100%');
                }
              }, (agent: RichAgentStatus): string => `${agent.id}:${agent.enabled}:${agent.available}:${agent.updateAvailable}:${agent.task?.status ?? ''}`);
            }
          }
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .width('100%');
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.showAddSheet, this.AddCustomModal, {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      backgroundColor: this.palette.desk,
    });
  }
}
