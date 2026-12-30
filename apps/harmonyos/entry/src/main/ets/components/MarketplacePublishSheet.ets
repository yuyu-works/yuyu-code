// 3-step Marketplace publishing wizard (matching m-hos-publish.png):
// Step 1 Choose (pick folder on host via HostFolderBrowser or enter path)
// -> Step 2 Check (market.checkFolder: problems / convert harness plugin / summary / notes / visibility / handle)
// -> Step 3 Done (market.publishFolder confirmation).

import {
  formatItemKindFull,
} from '@yuyu/kit';
import type {
  MarketplaceAddsGroup,
  ParsedPublishPlan,
  ParsedPublishProblem,
} from '@yuyu/kit';
import { HostFolderBrowser } from './HostFolderBrowser';
import { YuyuIcon } from './YuyuIcon';
import { MarketRadioDot } from './MarketplaceTiles';
import { TurnDots } from './TurnDots';
import type { AppStore } from '../state/AppStore';
import { MarketplaceStrings, marketplaceStrings } from '../theme/MarketplaceStrings';
import { DARK_PALETTE, ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { formatFileCount } from '../yuyu/YuyuUiCopy';

type PublishStep = 1 | 2 | 3;

function convertedFolderPath(raw: Object | null | undefined, source: string): string | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, Object>;
  const pathVal: Object | undefined = rec['path'];
  if (typeof pathVal !== 'string') return null;
  const trimmed = pathVal.trim();
  if (trimmed.length === 0 || trimmed === source || /[\r\n\0]/.test(trimmed)) return null;
  return trimmed;
}

@Component
export struct MarketplacePublishSheet {
  @ObjectLink store: AppStore;
  revision: number = 0;
  verifyPublisher: (revision: number) => Promise<boolean> = async () => false;
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop windows: boolean = false;
  @Prop initialPath: string = '';
  @Prop initialDraftId: string = '';
  @Prop existingHandle: string = '';
  @Prop palette: ThemePalette = DARK_PALETTE;
  @Prop strings: YuyuStrings;
  @Prop textSizeIndex: number = 2;
  onPublished: () => void = () => {};
  onClose: () => void = () => {};

  @State private step: PublishStep = 1;
  @State private folderPath: string = '';
  @State private browsing: boolean = false;
  @State private checking: boolean = false;
  @State private converting: boolean = false;
  @State private publishing: boolean = false;
  @State private errorText: string = '';
  @State private plan: ParsedPublishPlan | null = null;
  @State private notes: string = '';
  @State private publishVisibility: 'public' | 'private' = 'private';
  @State private handleDraft: string = '';

  aboutToAppear(): void {
    this.folderPath = this.initialPath;
    this.handleDraft = this.existingHandle;
    if (this.initialPath.trim().length > 0) {
      void this.runCheckFolder(this.initialPath.trim());
    }
  }

  private ms(): MarketplaceStrings {
    return marketplaceStrings(this.strings.language);
  }

  private async runCheckFolder(targetPath: string): Promise<void> {
    const trimmed = targetPath.trim();
    if (trimmed.length === 0 || this.checking) return;
    this.checking = true;
    this.errorText = '';
    try {
      const draftId = this.initialDraftId.length > 0 ? this.initialDraftId : undefined;
      const result = await this.store.checkFolderForPublish(this.hostId, trimmed, draftId);
      if (result === null) {
        throw new Error(this.strings.language === 'zh-CN' ? '未能检查该文件夹。' : 'Could not check this folder.');
      }
      this.plan = result;
      this.notes = result.notes;
      this.publishVisibility = result.visibility === 'public' ? 'public' : 'private';
      if (this.handleDraft.trim().length === 0 && result.suggestedHandle !== null) {
        this.handleDraft = result.suggestedHandle;
      }
      this.step = 2;
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.checking = false;
    }
  }

  private async handleConvert(): Promise<void> {
    const source = this.folderPath.trim();
    if (this.converting || this.checking || source.length === 0) return;
    this.converting = true;
    this.errorText = '';
    try {
      if (!await this.verifyPublisher(this.revision)) return;
      const converted = await this.store.convertFolderToPlugin(this.hostId, source);
      const nextPath = convertedFolderPath(converted, source);
      if (nextPath === null) {
        this.errorText = this.strings.language === 'zh-CN'
          ? '未能读取转换后的插件文件夹。'
          : 'Could not read the converted plugin folder.';
        return;
      }
      this.folderPath = nextPath;
      this.store.showToast(this.ms().publishConvertDone);
      await this.runCheckFolder(nextPath);
      if (this.errorText.length > 0) {
        this.plan = null;
        this.step = 1;
      }
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.converting = false;
    }
  }

  private isStep2Busy(): boolean {
    return this.converting || this.checking || this.publishing;
  }

  private canPublish(): boolean {
    if (this.publishing || this.plan === null || !this.plan.hasAsk) return false;
    if (this.plan.problems.length > 0) return false;
    if (this.existingHandle.trim().length === 0 && this.handleDraft.trim().length < 3) return false;
    return true;
  }

  private async handlePublish(): Promise<void> {
    if (!this.canPublish() || this.plan === null) return;
    this.publishing = true;
    this.errorText = '';
    try {
      if (!await this.verifyPublisher(this.revision)) return;
      const targetPath = this.plan.folder.length > 0 ? this.plan.folder : this.folderPath.trim();
      const handleArg = this.existingHandle.trim().length === 0 ? this.handleDraft.trim() : undefined;
      const draftArg = this.initialDraftId.length > 0 ? this.initialDraftId : undefined;
      await this.store.publishFolderToMarket(
        this.hostId,
        targetPath,
        this.publishVisibility === 'public' ? 'public' : 'private',
        this.notes.trim().length > 0 ? this.notes.trim() : undefined,
        handleArg,
        draftArg,
      );
      this.step = 3;
      this.onPublished();
    } catch (err) {
      this.errorText = err instanceof Error ? err.message : String(err);
    } finally {
      this.publishing = false;
    }
  }

  @Builder
  private StepBar() {
    Row({ space: 6 }) {
      this.StepChip(1, this.ms().publishStepChoose);
      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      this.StepChip(2, this.ms().publishStepCheck);
      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      this.StepChip(3, this.ms().publishStepDone);
    }
    .width('100%')
    .padding({ left: 20, right: 20, bottom: 12 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private StepChip(num: PublishStep, label: string) {
    Row({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        Text(String(num))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.step >= num ? this.palette.onFill : this.palette.ink3);
      }
      .width(18)
      .height(18)
      .borderRadius(9)
      .backgroundColor(this.step >= num ? this.palette.control : this.palette.subtle);

      Text(label)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(this.step === num ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.step === num ? this.palette.ink : this.palette.ink3);
    }
    .alignItems(VerticalAlign.Center);
  }

  build() {
    if (this.browsing) {
      HostFolderBrowser({
        store: this.store,
        hostId: this.hostId,
        hostName: this.hostName,
        windows: this.windows,
        palette: this.palette,
        strings: this.strings,
        textStep: this.textSizeIndex,
        pickPathOnly: true,
        actionLabel: this.ms().addFolderChooseButton,
        onClose: (): void => {
          this.browsing = false;
        },
        onPickPath: (picked: string): void => {
          this.folderPath = picked;
          this.browsing = false;
        },
      });
    } else {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Text(this.ms().youPublishAction)
            .fontSize(scaledFont(20, this.textSizeIndex))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.onClose());
        }
        .width('100%')
        .padding({ left: 20, right: 16, top: 16, bottom: 8 });

        this.StepBar();

        if (this.errorText.length > 0) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.danger });
            Text(this.errorText)
              .fontSize(scaledFont(13, this.textSizeIndex))
              .fontColor(this.palette.danger)
              .layoutWeight(1);
          }
          .width('100%')
          .padding(12)
          .borderRadius(14)
          .backgroundColor(this.palette.dangerTint)
          .margin({ left: 16, right: 16, bottom: 8 });
        }

        if (this.step === 1) {
          // Step 1: Choose folder
          Scroll() {
            Column({ space: 14 }) {
              Column({ space: 10 }) {
                Text(this.ms().publishChoosePrompt.replace('{host}', this.hostName))
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .lineHeight(20);

                TextInput({ text: this.folderPath, placeholder: this.ms().addFolderPathPlaceholder })
                  .height(44)
                  .borderRadius(14)
                  .backgroundColor(this.palette.subtle)
                  .fontSize(scaledFont(13.5, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .padding({ left: 12, right: 12 })
                  .onChange((val: string): void => {
                    this.folderPath = val;
                  });

                Button(this.ms().publishBrowseFolder.replace('{host}', this.hostName))
                  .type(ButtonType.Capsule)
                  .width('100%')
                  .height(38)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint)
                  .onClick((): void => {
                    this.browsing = true;
                  });
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(16)
              .borderRadius(20)
              .backgroundColor(this.palette.card);

              if (this.checking) {
                Row() {
                  TurnDots({ color: this.palette.ink3 });
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding(12);
              }
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 4, bottom: 16 });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .scrollBar(BarState.Off);

          Column({ space: 10 }) {
            Button(this.checking ? this.ms().publishChecking : this.ms().publishCheckCta)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(!this.checking && this.folderPath.trim().length > 0 ? this.palette.onFill : '#FFFFFF')
              .backgroundColor(!this.checking && this.folderPath.trim().length > 0 ? this.palette.control : this.palette.disabled)
              .enabled(!this.checking && this.folderPath.trim().length > 0)
              .onClick((): void => {
                void this.runCheckFolder(this.folderPath);
              });
            Button(this.ms().actionCancel)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => this.onClose());
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 8, bottom: 24 });
        } else if (this.step === 2 && this.plan !== null) {
          // Step 2: Check & configure
          Scroll() {
            Column({ space: 14 }) {
              if (this.plan.problems.length > 0) {
                Column({ space: 8 }) {
                  Row({ space: 6 }) {
                    YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger });
                    Text(this.ms().publishProblemsTitle)
                      .fontSize(scaledFont(14.5, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.danger);
                  }
                  ForEach(this.plan.problems, (prob: ParsedPublishProblem, idx: number) => {
                    Text(prob.path !== null ? `${prob.path}: ${prob.message}` : prob.message)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontColor(this.palette.danger);
                  }, (prob: ParsedPublishProblem, idx: number): string => `prob-${idx}`);

                  if (this.plan.convertible !== null) {
                    Button(this.converting ? this.ms().publishChecking : this.ms().publishConvertCta)
                      .type(ButtonType.Capsule)
                      .width('100%')
                      .height(36)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.onFill)
                      .backgroundColor(this.palette.control)
                      .enabled(!this.converting && !this.checking)
                      .onClick((): void => {
                        void this.handleConvert();
                      });
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding(16)
                .borderRadius(20)
                .backgroundColor(this.palette.dangerTint);
              }

              if (this.plan.hasAsk) {
                // Summary card
                Column({ space: 8 }) {
                  Text(this.plan.name || this.plan.slug)
                    .fontSize(scaledFont(18, this.textSizeIndex))
                    .fontWeight(FontWeight.Bold)
                    .fontColor(this.palette.ink);
                  Text(`${formatItemKindFull(this.plan.kind, this.strings.language)}${this.plan.version !== null ? ` · v${this.plan.version}` : ''} · ${formatFileCount(this.plan.fileCount, this.strings.language)}`)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  if (this.plan.description.length > 0) {
                    Text(this.plan.description)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontColor(this.palette.ink2)
                      .lineHeight(20);
                  }
                  if (this.plan.addsGroups.length > 0) {
                    ForEach(this.plan.addsGroups, (g: MarketplaceAddsGroup) => {
                      Text(`${g.label}: ${g.items.join(', ')}`)
                        .fontSize(scaledFont(12.5, this.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }, (g: MarketplaceAddsGroup): string => g.label);
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding(16)
                .borderRadius(20)
                .backgroundColor(this.palette.card);

                // First-publish handle input
                if (this.existingHandle.trim().length === 0) {
                  Column({ space: 6 }) {
                    Text(this.ms().publishHandleLabel)
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink3)
                      .padding({ left: 4 });
                    TextInput({ text: this.handleDraft, placeholder: this.ms().youEditHandlePlaceholder })
                      .placeholderColor(this.palette.faint)
                      .height(42)
                      .borderRadius(16)
                      .backgroundColor(this.palette.card)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .padding({ left: 14, right: 14 })
                      .onChange((val: string): void => {
                        this.handleDraft = val;
                      });
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }

                // Release notes
                Column({ space: 6 }) {
                  Text(this.ms().publishNotesLabel)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                  TextArea({ text: this.notes, placeholder: this.ms().publishNotesPlaceholder })
                    .height(84)
                    .borderRadius(16)
                    .backgroundColor(this.palette.card)
                    .fontSize(scaledFont(14, this.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .padding(12)
                    .onChange((val: string): void => {
                      this.notes = val;
                    });
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);

                // Visibility card (Everyone / Only you with trailing HarmonyOS radio)
                Column({ space: 6 }) {
                  Text(this.ms().publishVisibilityLabel)
                    .fontSize(scaledFont(13, this.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                  Column({ space: 0 }) {
                    Row({ space: 12 }) {
                      Column({ space: 2 }) {
                        Text(this.ms().publishEveryone)
                          .fontSize(scaledFont(15, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(this.ms().publishEveryoneSub)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                      MarketRadioDot({ selected: this.publishVisibility === 'public', palette: this.palette });
                    }
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
                    .onClick((): void => {
                      this.publishVisibility = 'public';
                    });

                    Column().width('100%').height(0.5).backgroundColor(this.palette.lineSubtle).margin({ left: 16 });

                    Row({ space: 12 }) {
                      Column({ space: 2 }) {
                        Text(this.ms().publishOnlyYou)
                          .fontSize(scaledFont(15, this.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(this.ms().publishOnlyYouSub)
                          .fontSize(scaledFont(12.5, this.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1);
                      MarketRadioDot({ selected: this.publishVisibility === 'private', palette: this.palette });
                    }
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 13, bottom: 13 })
                    .onClick((): void => {
                      this.publishVisibility = 'private';
                    });

                  }
                  .width('100%')
                  .borderRadius(20)
                  .backgroundColor(this.palette.card)
                  .clip(true);
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              }
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 4, bottom: 16 });
          }
          .align(Alignment.Top)
          .layoutWeight(1)
          .scrollBar(BarState.Off);

          Column({ space: 10 }) {
            Button(this.publishing ? this.ms().publishPublishing : this.ms().publishSubmitCta)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.canPublish() ? this.palette.onFill : '#FFFFFF')
              .backgroundColor(this.canPublish() ? this.palette.control : this.palette.disabled)
              .enabled(this.canPublish())
              .onClick((): void => {
                void this.handlePublish();
              });
            Button(this.ms().publishBack)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.isStep2Busy() ? this.palette.ink3 : this.palette.control)
              .backgroundColor(this.palette.subtle)
              .opacity(this.isStep2Busy() ? 0.5 : 1)
              .enabled(!this.isStep2Busy())
              .onClick((): void => {
                if (this.isStep2Busy()) return;
                this.step = 1;
              });
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 8, bottom: 24 });
        } else {
          // Step 3: Done
          Column({ space: 14 }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'check', iconSize: 32, tint: '#FFFFFF' });
            }
            .width(64)
            .height(64)
            .borderRadius(32)
            .backgroundColor(this.palette.ok);

            Text(this.ms().publishDoneTitle)
              .fontSize(scaledFont(20, this.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .textAlign(TextAlign.Center);

            Text(this.publishVisibility === 'private'
              ? this.ms().publishDoneBodyPrivate
              : this.ms().publishDoneBodyPublic)
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontColor(this.palette.ink2)
              .textAlign(TextAlign.Center)
              .lineHeight(20);
          }
          .width('100%')
          .padding({ left: 24, right: 24, top: 32, bottom: 24 })
          .alignItems(HorizontalAlign.Center)
          .layoutWeight(1);

          Column({ space: 10 }) {
            Button(this.ms().actionDone)
              .type(ButtonType.Capsule)
              .width('100%')
              .height(40)
              .fontSize(scaledFont(15, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .onClick((): void => this.onClose());
          }
          .width('100%')
          .padding({ left: 20, right: 20, top: 8, bottom: 24 });
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);
    }
  }
}
