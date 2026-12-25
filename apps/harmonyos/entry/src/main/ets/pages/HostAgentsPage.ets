// Agents & Providers hub page (1:1 port of Kettu/Hosts/AgentsPages.swift):
// - Lists all default & added agents with status, account email, update badges, and quick enable toggle
// - Add agent sheet (AddAgentSheet)
// - Check agents & check updates actions
// - Navigates into HostAgentDetailPage & HostHarnessesPage

import type { RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { AddAgentSheet, AgentSwitch } from '../components/AgentSettingsControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuAgentText } from '../yuyu/YuyuAgentText';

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

  /** An update nobody skipped, of Kettu's own install or of the user's program. */
  private offersUpdate(agent: RichAgentStatus): boolean {
    return agent.installed && !agent.updateSkipped && (agent.updateAvailable || agent.cli?.latest !== undefined);
  }

  private summary(agent: RichAgentStatus): string {
    if (!agent.installed) return hostAdminStrings(this.strings.language).agentMissingBadge;
    return agent.account?.email ?? agent.cli?.version ?? hostAdminStrings(this.strings.language).agentInstalledBadge;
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
  private AddAgentModal() {
    AddAgentSheet({
      agents: this.agents(),
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onAdd: async (harnessId: string, name: string, folder?: string): Promise<void> => {
        await this.store.addHostAgent(this.hostId, harnessId, name, folder);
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
              .height(38).layoutWeight(1)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).borderRadius(12)
              .enabled(!this.checking)
              .onClick((): void => { void this.runCheckUpdates(); });

            Button(`+ ${yuyuAgentText(this.strings.language).addAgent}`)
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
                        if (this.offersUpdate(agent)) {
                          Text(hostAdminStrings(this.strings.language).agentUpdateBadge)
                            .fontSize(scaledFont(10.5, this.store.textSizeIndex)).fontWeight(600)
                            .fontColor(this.palette.control).padding({ left: 6, right: 6, top: 1, bottom: 1 })
                            .borderRadius(8).backgroundColor(this.palette.controlTint);
                        }
                      }
                      Text(this.summary(agent))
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
                      AgentSwitch({
                        store: this.store, hostId: this.hostId, agentId: agent.id, agentName: agent.name,
                        on: agent.enabled, palette: this.palette, language: this.strings.language,
                      });
                    }
                    YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 })
                      .onClick((): void => this.onOpenAgent(agent.id));
                  }
                  .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                  .width('100%');
                }
              }, (agent: RichAgentStatus): string =>
                `${agent.id}:${agent.enabled}:${agent.available}:${this.summary(agent)}:${this.offersUpdate(agent)}:${agent.task?.status ?? ''}`);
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
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .bindSheet($$this.showAddSheet, this.AddAgentModal, {
      height: SheetSize.FIT_CONTENT,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.desk,
    });
  }
}
