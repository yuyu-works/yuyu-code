// Setup guide card shown in NewSessionPage when the selected computer has no
// ready agents yet. Ported 1:1 from Kettu for iOS AgentGuide.swift.
// Lists installable coding agent CLIs (Claude Code, Codex, OpenCode, Pi, etc.),
// invokes agents.install, and supports Re-detect via agents.detectedPrograms.

import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { LiveAgentStatus } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct AgentGuide {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onChanged: () => void = () => {};

  @State installingId: string = '';
  @State redetecting: boolean = false;
  @State errorText: string = '';

  private candidates(): LiveAgentStatus[] {
    const all = this.store.allAgentsByHost[this.hostId] ?? [];
    if (all.length > 0) return all;
    return [
      { id: 'claude-code', name: 'Claude Code', state: 'uninstalled', registered: true, uninstalled: true, cliInstalled: false, hasInstallMethods: true },
      { id: 'codex', name: 'Codex', state: 'uninstalled', registered: true, uninstalled: true, cliInstalled: false, hasInstallMethods: true },
      { id: 'opencode', name: 'OpenCode', state: 'uninstalled', registered: true, uninstalled: true, cliInstalled: false, hasInstallMethods: true },
    ];
  }

  private async install(agent: LiveAgentStatus): Promise<void> {
    if (this.installingId.length > 0 || !this.store.isHostConnected(this.hostId)) return;
    this.installingId = agent.id;
    this.errorText = '';
    try {
      await this.store.installHostAgent(this.hostId, agent.id);
      this.onChanged();
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.installingId = '';
    }
  }

  private async redetect(): Promise<void> {
    if (this.redetecting || !this.store.isHostConnected(this.hostId)) return;
    this.redetecting = true;
    this.errorText = '';
    try {
      await this.store.redetectHostAgents(this.hostId);
      this.onChanged();
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.redetecting = false;
    }
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'sparkles', iconSize: 18, tint: this.palette.ink2 });
        }
        .width(36)
        .height(36)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle);

        Column({ space: 2 }) {
          Text(workflowCopy(this.lang).agentGuideTitle)
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Text(workflowCopy(this.lang).agentGuideDetail)
            .fontSize(12.5)
            .lineHeight(18)
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .fontSize(12)
          .fontColor(this.palette.danger);
      }

      Column({ space: 0 }) {
        ForEach(
          this.candidates(),
          (ag: LiveAgentStatus, idx: number) => {
            Column() {
              if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(ag.name)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  if (ag.taskError !== undefined && ag.taskError.length > 0) {
                    Text(ag.taskError)
                      .fontSize(11.5)
                      .fontColor(this.palette.danger)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (ag.cliInstalled && !ag.uninstalled) {
                  Text(workflowCopy(this.lang).agentGuideInstalled)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ok);
                } else if (ag.hasInstallMethods) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.installingId === ag.id || ag.taskState === 'running') {
                        TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 11 });
                      }
                      Text(this.installingId === ag.id || ag.taskState === 'running'
                        ? workflowCopy(this.lang).agentGuideInstalling
                        : workflowCopy(this.lang).agentGuideInstall)
                        .fontSize(12.5)
                        .fontWeight(600)
                        .fontColor(this.palette.onFill);
                    }
                  }
                  .height(30)
                  .padding({ left: 12, right: 12 })
                  .borderRadius(9)
                  .backgroundColor(this.palette.control)
                  .enabled(this.installingId.length === 0 && this.store.isHostConnected(this.hostId))
                  .onClick((): void => { void this.install(ag); });
                }
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .alignItems(VerticalAlign.Center);
            }
            .width('100%');
          },
          (ag: LiveAgentStatus): string => `${ag.id}:${ag.state}:${ag.taskState ?? ''}`,
        );
      }
      .width('100%')
      .borderRadius(12)
      .backgroundColor(this.palette.subtle)
      .clip(true);

      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.redetecting) {
            TurnDots({ phase: 'search', color: this.palette.control, dotGridSize: 12 });
          } else {
            YuyuIcon({ icon: 'refresh', iconSize: 14, tint: this.palette.control });
          }
          Text(this.redetecting ? workflowCopy(this.lang).agentGuideRedetecting : workflowCopy(this.lang).agentGuideRedetect)
            .fontSize(13.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
      }
      .height(36)
      .width('100%')
      .borderRadius(10)
      .backgroundColor(this.palette.controlTint)
      .enabled(!this.redetecting && this.store.isHostConnected(this.hostId))
      .onClick((): void => { void this.redetect(); });
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start);
  }
}
