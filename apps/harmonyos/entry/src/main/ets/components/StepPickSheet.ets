// Interactive step agent/model/effort picker modal, ported 1:1 from Kettu for iOS
// StepPickSheet.swift. Supports Auto mode, per-agent model selection, effort chips
// respecting AgentStartOptions.noLevels, reviewOf conflict warning, and optional
// workflow-wide "Use for every task" pin toggle.

import { modelLine, originText, showingConfigOptions } from '@yuyu/kit';
import type {
  ConfigChoice,
  NamedModelChoice,
  SessionConfig,
  StepPick,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { AgentStartOptions } from '../state/BotProtocol';
import type { LiveAgent } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { Scrim } from './Scrim';

@Component
export struct StepPickSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop stepTitle: string = '';
  @Prop currentPick: StepPick | undefined = undefined;
  @Prop avoidAgentId: string = '';
  @Prop allowPinEveryTask: boolean = false;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onClose: () => void = () => {};
  onConfirm: (pick: StepPick | null, pinForEveryTask: boolean) => void = () => {};

  @State selectedAgentId: string = '';
  @State selectedModel: string = '';
  @State selectedEffort: string = '';
  @State pinEveryTask: boolean = false;

  aboutToAppear(): void {
    if (this.currentPick !== undefined) {
      this.selectedAgentId = this.currentPick.agentId;
      this.selectedModel = this.currentPick.model ?? '';
      this.selectedEffort = this.currentPick.effort ?? '';
    }
  }

  private agents(): LiveAgent[] {
    return this.store.hostAgentsByHost[this.hostId] ?? [];
  }

  private startOptionsFor(agentId: string): AgentStartOptions | undefined {
    const list = this.store.agentOptionsByHost[this.hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].agentId === agentId) return list[i];
    }
    return undefined;
  }

  private configsFor(agentId: string, model: string): SessionConfig[] {
    const entry = this.startOptionsFor(agentId);
    if (entry === undefined) return [];
    const picks = new Map<string, string | boolean>();
    if (model.length > 0) {
      const mCfg = entry.config.find((c: SessionConfig): boolean => c.category === 'model');
      if (mCfg !== undefined) picks.set(mCfg.id, model);
    }
    return showingConfigOptions(entry.config, picks, entry.levels ?? {}, entry.noLevels ?? []);
  }

  private effortChoicesFor(agentId: string, model: string): ConfigChoice[] {
    const cfgs = this.configsFor(agentId, model);
    const eCfg = cfgs.find((c: SessionConfig): boolean => c.category === 'thought_level');
    return eCfg !== undefined ? eCfg.choices : [];
  }

  private pickAgent(agentId: string, model: string): void {
    this.selectedAgentId = agentId;
    this.selectedModel = model;
    const efforts = this.effortChoicesFor(agentId, model);
    if (this.selectedEffort.length > 0 && !efforts.some((c: ConfigChoice): boolean => c.value === this.selectedEffort)) {
      this.selectedEffort = '';
    }
  }

  private commit(): void {
    if (this.selectedAgentId.length === 0) {
      this.onConfirm(null, this.pinEveryTask);
      return;
    }
    const pick: StepPick = {
      agentId: this.selectedAgentId,
      model: this.selectedModel.length > 0 ? this.selectedModel : null,
      effort: this.selectedEffort.length > 0 ? this.selectedEffort : null,
    };
    this.onConfirm(pick, this.pinEveryTask);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onClose() });

      Column({ space: 12 }) {
        // Header
        Row({ space: 8 }) {
          Text(workflowCopy(this.lang).cancel)
            .fontSize(14.5)
            .fontColor(this.palette.ink2)
            .onClick((): void => this.onClose());
          Column().layoutWeight(1);
          Column({ space: 1 }) {
            Text(workflowCopy(this.lang).pickStepTitle)
              .fontSize(15.5)
              .fontWeight(600)
              .fontColor(this.palette.ink);
            if (this.stepTitle.length > 0) {
              Text(this.stepTitle)
                .fontSize(12)
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .alignItems(HorizontalAlign.Center);
          Column().layoutWeight(1);
          Text(workflowCopy(this.lang).done)
            .fontSize(14.5)
            .fontWeight(600)
            .fontColor(this.palette.control)
            .onClick((): void => this.commit());
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 12 }) {
            // Auto option
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'sparkles', iconSize: 16, tint: this.palette.control });
              Column({ space: 2 }) {
                Text(workflowCopy(this.lang).pickAuto)
                  .fontSize(14.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink);
                Text(workflowCopy(this.lang).pickAutoDetail)
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (this.selectedAgentId.length === 0) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding(13)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({
              width: this.selectedAgentId.length === 0 ? 1 : 0.75,
              color: this.selectedAgentId.length === 0 ? this.palette.control : this.palette.lineSubtle,
            })
            .onClick((): void => {
              this.selectedAgentId = '';
              this.selectedModel = '';
              this.selectedEffort = '';
            });

            // Agents & models
            ForEach(
              this.agents(),
              (ag: LiveAgent) => {
                Column({ space: 8 }) {
                  Row({ space: 8 }) {
                    Text(ag.name)
                      .fontSize(14.5)
                      .fontWeight(600)
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);

                    if (this.avoidAgentId.length > 0 && this.avoidAgentId === ag.id) {
                      Text(workflowCopy(this.lang).pickConflictReviewer)
                        .fontSize(11)
                        .fontColor(this.palette.warning)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(6)
                        .backgroundColor(this.palette.warningTint);
                    }

                    if (this.selectedAgentId === ag.id && this.selectedModel.length === 0) {
                      YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => this.pickAgent(ag.id, ''));

                  if (this.store.startModelWords(this.hostId, ag.id).length > 0) {
                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(
                        this.store.startModelWords(this.hostId, ag.id),
                        (mc: NamedModelChoice) => {
                          Text() {
                            if (originText(mc.words).length > 0) {
                              Span(`${originText(mc.words)}  `)
                                .fontWeight(FontWeight.Regular)
                                .fontColor(this.selectedAgentId === ag.id && this.selectedModel === mc.value
                                  ? withAlpha(this.palette.onFill, 0.8) : this.palette.ink3);
                            }
                            Span(mc.words.name);
                          }
                            .fontSize(12.5)
                            .fontWeight(this.selectedAgentId === ag.id && this.selectedModel === mc.value
                              ? 600 : 500)
                            .fontColor(this.selectedAgentId === ag.id && this.selectedModel === mc.value
                              ? this.palette.onFill
                              : this.palette.ink2)
                            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                            .margin({ right: 6, bottom: 6 })
                            .borderRadius(9)
                            .backgroundColor(this.selectedAgentId === ag.id && this.selectedModel === mc.value
                              ? this.palette.control
                              : this.palette.subtle)
                            .onClick((): void => this.pickAgent(ag.id, mc.value));
                        },
                        (mc: NamedModelChoice): string => `${ag.id}:${mc.value}:${modelLine(mc.words)}`,
                      );
                    }
                    .width('100%');
                  }

                  // Effort pills for the currently selected agent/model (respects noLevels!)
                  if (this.selectedAgentId === ag.id && this.effortChoicesFor(ag.id, this.selectedModel).length > 0) {
                    Column({ space: 6 }) {
                      Text(workflowCopy(this.lang).pickEffort)
                        .fontSize(11.5)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink3);

                      Flex({ wrap: FlexWrap.Wrap }) {
                        Text(workflowCopy(this.lang).pickDefault)
                          .fontSize(12)
                          .fontWeight(this.selectedEffort.length === 0 ? 600 : 500)
                          .fontColor(this.selectedEffort.length === 0 ? this.palette.control : this.palette.ink2)
                          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
                          .margin({ right: 6, bottom: 6 })
                          .borderRadius(8)
                          .backgroundColor(this.selectedEffort.length === 0 ? this.palette.controlTint : this.palette.subtle)
                          .onClick((): void => { this.selectedEffort = ''; });

                        ForEach(
                          this.effortChoicesFor(ag.id, this.selectedModel),
                          (ec: ConfigChoice) => {
                            Text(ec.name)
                              .fontSize(12)
                              .fontWeight(this.selectedEffort === ec.value ? 600 : 500)
                              .fontColor(this.selectedEffort === ec.value ? this.palette.control : this.palette.ink2)
                              .padding({ left: 9, right: 9, top: 5, bottom: 5 })
                              .margin({ right: 6, bottom: 6 })
                              .borderRadius(8)
                              .backgroundColor(this.selectedEffort === ec.value ? this.palette.controlTint : this.palette.subtle)
                              .onClick((): void => { this.selectedEffort = ec.value; });
                          },
                          (ec: ConfigChoice): string => `${ag.id}:eff:${ec.value}`,
                        );
                      }
                      .width('100%');
                    }
                    .width('100%')
                    .padding({ top: 4 })
                    .alignItems(HorizontalAlign.Start);
                  }
                }
                .width('100%')
                .padding(13)
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({
                  width: this.selectedAgentId === ag.id ? 1 : 0.75,
                  color: this.selectedAgentId === ag.id ? this.palette.control : this.palette.lineSubtle,
                })
                .alignItems(HorizontalAlign.Start);
              },
              (ag: LiveAgent): string => ag.id,
            );

            if (this.allowPinEveryTask) {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(workflowCopy(this.lang).pickPinEveryTask)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(workflowCopy(this.lang).pickPinEveryTaskHint)
                    .fontSize(12)
                    .fontColor(this.palette.ink3);
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                Toggle({ type: ToggleType.Switch, isOn: this.pinEveryTask })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean): void => { this.pinEveryTask = isOn; });
              }
              .width('100%')
              .padding(13)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineSubtle });
            }
          }
          .width('100%');
        }
        .constraintSize({ maxHeight: 460 })
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%');
  }
}
