// Project Worktree Settings editor page, ported 1:1 from Kettu for iOS WorktreeSettingsPage.swift:
// terminal-permission lock banner, branch template, files to copy, setup command,
// wait-for-setup toggle, cleanup note, and Save with TurnDots + error feedback.

import { DEFAULT_WORKTREE_BRANCH_TEMPLATE } from '@yuyu/kit';
import type { ProjectWorktreeSettings } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

@Component
export struct WorktreeSettingsPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop projectName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @State loading: boolean = true;
  @State saving: boolean = false;
  @State branchTemplate: string = DEFAULT_WORKTREE_BRANCH_TEMPLATE;
  @State copyFilesText: string = '';
  @State setupCommand: string = '';
  @State waitForSetup: boolean = true;
  @State originalJson: string = '';
  @State errorMessage: string = '';
  onBack: () => void = () => {};

  aboutToAppear(): void {
    void this.load();
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private terminalAllowed(): boolean {
    const host = this.store.hostById(this.hostId);
    return host?.terminalAllowed !== false;
  }

  private buildSettings(): ProjectWorktreeSettings {
    const copyLines = this.copyFilesText
      .split(/\r?\n/)
      .map((l: string): string => l.trim())
      .filter((l: string): boolean => l.length > 0);
    const trimmedSetup = this.setupCommand.trim();
    return {
      branchTemplate: this.branchTemplate.trim() || DEFAULT_WORKTREE_BRANCH_TEMPLATE,
      copy: copyLines,
      setup: trimmedSetup.length > 0 ? trimmedSetup : null,
      waitForSetup: this.waitForSetup,
    };
  }

  private isDirty(): boolean {
    if (this.loading) return false;
    return JSON.stringify(this.buildSettings()) !== this.originalJson;
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    try {
      const settings = await this.store.fetchWorktreeSettings(this.hostId, this.projectPath);
      this.branchTemplate = settings.branchTemplate || DEFAULT_WORKTREE_BRANCH_TEMPLATE;
      this.copyFilesText = settings.copy.join('\n');
      this.setupCommand = settings.setup ?? '';
      this.waitForSetup = settings.waitForSetup;
      this.originalJson = JSON.stringify(this.buildSettings());
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.loading = false;
    }
  }

  private async save(): Promise<void> {
    if (this.saving || !this.hostOnline() || !this.terminalAllowed()) return;
    const ps = projectStrings(this.lang);
    const next = this.buildSettings();
    if (!next.branchTemplate.includes('{slug}') && !next.branchTemplate.includes('{name}')) {
      this.errorMessage = ps.branchNameHint;
      return;
    }
    this.saving = true;
    this.errorMessage = '';
    try {
      const saved = await this.store.saveWorktreeSettings(this.hostId, this.projectPath, next);
      this.branchTemplate = saved.branchTemplate;
      this.copyFilesText = saved.copy.join('\n');
      this.setupCommand = saved.setup ?? '';
      this.waitForSetup = saved.waitForSetup;
      this.originalJson = JSON.stringify(this.buildSettings());
      this.store.showToast(ps.worktreeSaved, '', undefined, 'check');
    } catch (error) {
      this.errorMessage = friendlyErrorWords(error, this.lang);
    } finally {
      this.saving = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      PageTitleBar({
        title: projectStrings(this.lang).worktreeSettingsTitle,
        backLabel: this.lang === 'zh-CN' ? '返回' : 'Back',
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      if (this.loading) {
        Column({ space: 10 }) {
          TurnDots({
            phase: 'read',
            color: this.palette.ink3,
            dotGridSize: 16,
            reduceMotion: this.store.reduceMotion,
          });
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center);
      } else {
        Scroll() {
          Column({ space: 16 }) {
            if (!this.terminalAllowed()) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'lock', iconSize: 15, tint: this.palette.warning });
                Text(projectStrings(this.lang).terminalPermissionRequired)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.subtle);
            }

            if (this.errorMessage.length > 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
                Text(this.errorMessage)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.dangerTint);
            }

            // Branch template
            Column({ space: 6 }) {
              Text(projectStrings(this.lang).branchNameHeading)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
              TextInput({ text: this.branchTemplate, placeholder: DEFAULT_WORKTREE_BRANCH_TEMPLATE })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .height(42)
                .padding({ left: 12, right: 12 })
                .enabled(this.terminalAllowed() && this.hostOnline())
                .onChange((val: string): void => {
                  this.branchTemplate = val;
                  this.errorMessage = '';
                });
              Text(projectStrings(this.lang).branchNameHint)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            // Files to copy
            Column({ space: 6 }) {
              Text(projectStrings(this.lang).filesToCopyHeading)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
              TextArea({ text: this.copyFilesText, placeholder: projectStrings(this.lang).worktreeCopyPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .constraintSize({ minHeight: 84 })
                .padding(12)
                .enabled(this.terminalAllowed() && this.hostOnline())
                .onChange((val: string): void => {
                  this.copyFilesText = val;
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            // Setup command
            Column({ space: 6 }) {
              Text(projectStrings(this.lang).setupCommandHeading)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
              TextArea({ text: this.setupCommand, placeholder: projectStrings(this.lang).worktreeSetupPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(12)
                .constraintSize({ minHeight: 72 })
                .padding(12)
                .enabled(this.terminalAllowed() && this.hostOnline())
                .onChange((val: string): void => {
                  this.setupCommand = val;
                });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            // Wait for setup toggle
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(projectStrings(this.lang).firstMessageWaits)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(projectStrings(this.lang).firstMessageWaitsHint)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              Toggle({ type: ToggleType.Switch, isOn: this.waitForSetup })
                .selectedColor(this.palette.switchOn)
                .enabled(this.terminalAllowed() && this.hostOnline())
                .onChange((on: boolean): void => {
                  this.waitForSetup = on;
                });
            }
            .width('100%')
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line });

            // Cleanup info note
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'info', iconSize: 15, tint: this.palette.ink3 });
              Text(projectStrings(this.lang).cleanupHint)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 4, right: 4 });

            // Save button
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                if (this.saving) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.onFill,
                    dotGridSize: 12,
                    reduceMotion: this.store.reduceMotion,
                  });
                }
                Text(projectStrings(this.lang).save)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.onFill);
              }
            }
            .width('100%')
            .height(46)
            .borderRadius(14)
            .backgroundColor(this.palette.control)
            .enabled(!this.saving && this.hostOnline() && this.terminalAllowed() && this.isDirty())
            .opacity(!this.saving && this.hostOnline() && this.terminalAllowed() && this.isDirty() ? 1 : 0.45)
            .onClick((): void => { void this.save(); });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset });
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .padding({ top: this.topInset })
    .backgroundColor(this.palette.app);
  }
}
