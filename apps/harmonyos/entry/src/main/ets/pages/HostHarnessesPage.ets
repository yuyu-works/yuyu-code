// Harnesses & Host Environment page (1:1 port of HarnessPages.swift):
// - Host shell / Node / npm / git environment info + Reload shell PATH
// - Per-harness CLI & package versions, Install / Reinstall / Update CLI / Update Package / Task Log

import type { AgentInstallMethod, HostEnvironmentInfo, RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HarnessLogSheet } from '../components/AgentKeySheet';
import { HostIcon } from '../components/HostIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct HostHarnessesPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State reloadingEnv: boolean = false;
  @State logAgentId: string = '';

  aboutToAppear(): void {
    void this.store.refreshHostEnvironment(this.hostId).catch((): void => {});
    void this.store.refreshHostAgents(this.hostId);
  }

  private env(): HostEnvironmentInfo | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostEnvironmentByHost[this.hostId];
  }

  private agents(): RichAgentStatus[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostRichAgentsByHost[this.hostId] ?? [];
  }

  private logAgent(): RichAgentStatus | undefined {
    const list = this.agents();
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === this.logAgentId) return list[i];
    }
    return undefined;
  }

  private async reloadEnv(): Promise<void> {
    if (this.reloadingEnv) return;
    this.reloadingEnv = true;
    try {
      await this.store.reloadHostEnvironment(this.hostId);
      await this.store.checkHostAgents(this.hostId);
      showAppToast(hostAdminStrings(this.strings.language).done, '', undefined, 'check-circle');
    } catch {
      // Ignore error.
    } finally {
      this.reloadingEnv = false;
    }
  }

  @Builder
  private LogSheetModal() {
    if (this.logAgent()?.task !== undefined) {
      HarnessLogSheet({
        agentName: this.logAgent()!.name,
        task: this.logAgent()!.task!,
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onCancelTask: (): void => {
          void this.store.cancelHostAgentTask(this.hostId, this.logAgentId);
        },
        onRetry: (): void => {
          const ag = this.logAgent();
          if (ag !== undefined) {
            if (!ag.available) void this.store.installHostAgentMethod(this.hostId, ag.id);
            else void this.store.updateHostAgent(this.hostId, ag.id);
          }
        },
        onClose: (): void => { this.logAgentId = ''; },
      });
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).harnessesTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          // Host Environment Card
          Column({ space: 10 }) {
            if (this.store.hostById(this.hostId) !== undefined) {
              Row({ space: 6 }) {
                HostIcon({ platform: this.store.hostById(this.hostId)!.platform, iconSize: 14, tint: this.palette.ink3 });
                Text(this.store.hostById(this.hostId)!.name)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }.width('100%');
            }
            Row() {
              Text(hostAdminStrings(this.strings.language).agentEnvironmentTitle)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
              Blank();
              Button(this.reloadingEnv ? hostAdminStrings(this.strings.language).loading : hostAdminStrings(this.strings.language).agentReloadEnvironment)
                .height(30).padding({ left: 10, right: 10 }).borderRadius(15)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .enabled(!this.reloadingEnv)
                .onClick((): void => { void this.reloadEnv(); });
            }.width('100%');

            if (this.env() !== undefined) {
              Column({ space: 4 }) {
                if (this.env()!.detectedShell !== undefined) {
                  Text(`Shell: ${this.env()!.detectedShell}`).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
                }
                if (this.env()!.nodeVersion !== undefined) {
                  Text(`Node: ${this.env()!.nodeVersion}`).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
                }
                if (this.env()!.gitVersion !== undefined) {
                  Text(`Git: ${this.env()!.gitVersion}`).fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2);
                }
              }.alignItems(HorizontalAlign.Start).width('100%');
            }
          }
          .padding(14).borderRadius(14).backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line }).width('100%');

          // Harnesses list
          ForEach(this.agents(), (agent: RichAgentStatus) => {
            Column({ space: 8 }) {
              if (!agent.available && agent.installMethods.length > 1) {
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(agent.installMethods, (method: AgentInstallMethod) => {
                    Button(method.label)
                      .height(28).padding({ left: 10, right: 10 }).borderRadius(12)
                      .margin({ right: 6, bottom: 4 })
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(method.recommended === true ? this.palette.control : this.palette.ink2)
                      .backgroundColor(method.recommended === true ? this.palette.controlTint : this.palette.subtle)
                      .onClick((): void => {
                        void this.store.installHostAgentMethod(this.hostId, agent.id, method.id);
                      });
                  }, (method: AgentInstallMethod): string => method.id);
                }.width('100%');
              }

              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Text(agent.name).fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink);
                  Text([
                    agent.cli?.version ? `CLI ${agent.cli.version}` : '',
                    agent.pkg?.version ? `Pkg ${agent.pkg.version}` : '',
                    agent.latestVersion ? `→ ${agent.latestVersion}` : '',
                  ].filter((p: string): boolean => p.length > 0).join(' · ') ||
                    (agent.available ? hostAdminStrings(this.strings.language).agentInstalledBadge : hostAdminStrings(this.strings.language).agentMissingBadge))
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                if (agent.task?.status === 'running') {
                  TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 16 });
                }
              }.width('100%');

              if (!agent.available && agent.installMethods.length > 1) {
                Flex({ wrap: FlexWrap.Wrap }) {
                  ForEach(agent.installMethods, (method: AgentInstallMethod) => {
                    Button(method.label)
                      .height(28).padding({ left: 10, right: 10 }).borderRadius(12)
                      .margin({ right: 6, bottom: 4 })
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(method.recommended === true ? this.palette.control : this.palette.ink2)
                      .backgroundColor(method.recommended === true ? this.palette.controlTint : this.palette.subtle)
                      .onClick((): void => {
                        void this.store.installHostAgentMethod(this.hostId, agent.id, method.id);
                      });
                  }, (method: AgentInstallMethod): string => method.id);
                }.width('100%');
              }

              Row({ space: 8 }) {
                if (!agent.available) {
                  Button(hostAdminStrings(this.strings.language).agentInstallAction)
                    .height(32).padding({ left: 12, right: 12 }).borderRadius(12)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                    .onClick((): void => { void this.store.installHostAgentMethod(this.hostId, agent.id); });
                } else {
                  if (agent.updateAvailable) {
                    Button(hostAdminStrings(this.strings.language).agentUpdateAction)
                      .height(32).padding({ left: 12, right: 12 }).borderRadius(12)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                      .fontColor('#FFFFFF').backgroundColor(this.palette.control)
                      .onClick((): void => { void this.store.updateHostAgent(this.hostId, agent.id); });
                  }
                  if (agent.cli?.found) {
                    Button(hostAdminStrings(this.strings.language).agentUpdateCliAction)
                      .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                      .onClick((): void => { void this.store.updateHostAgentCli(this.hostId, agent.id); });
                  }
                  Button(hostAdminStrings(this.strings.language).agentReinstallAction)
                    .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
                    .onClick((): void => { void this.store.reinstallHostAgent(this.hostId, agent.id); });
                }
                if (agent.task !== undefined) {
                  Button(hostAdminStrings(this.strings.language).agentViewTaskLog)
                    .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                    .onClick((): void => { this.logAgentId = agent.id; });
                }
              }.width('100%');
            }
            .padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line }).width('100%');
          }, (agent: RichAgentStatus): string => `${agent.id}:${agent.available}:${agent.updateAvailable}:${agent.task?.status ?? ''}`);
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
    .bindSheet(this.logAgentId.length > 0 && this.logAgent()?.task !== undefined, this.LogSheetModal, {
      height: SheetSize.LARGE,
      dragBar: true,
      backgroundColor: this.palette.desk,
      onDisappear: (): void => { this.logAgentId = ''; },
    });
  }
}
