// Remote folder & external volume browser (1:1 parity with HostFolderBrowser.swift, iOS PR #35):
// - Platform-aware shortcuts bar (Home / Volumes / Root on macOS; Home / This PC + Drives on Windows; Home / Root on Linux)
// - Interactive breadcrumb trail
// - Git repository icon indicator (repoChildren from paths.complete)
// - Graceful fallback on older hosts without paths.drives

import {
  detectHostFolderPlatform,
  DRIVES_SENTINEL,
  hostFolderCrumbs,
  hostFolderJoin,
  hostFolderListing,
  hostFolderParent,
  hostFolderShortcuts,
  isDrivesSentinel,
  isMountedVolumePath,
  isValidNewFolderName,
  normalizeHostFolderForComparison,
} from '@yuyu/kit';
import type { HostFolderCrumb, HostFolderPlatform, HostFolderShortcut } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { LiveProject } from '../state/LiveSessions';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { ProjectFolderMark } from './ComposerParts';
import { Scrim } from './Scrim';

interface FsMkdirParams {
  path: string;
  parent: string;
}

@Component
export struct HostFolderBrowser {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop hostName: string;
  @Prop windows: boolean;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop textStep: number;
  @Prop pickPathOnly: boolean = false;
  @Prop actionLabel: string = '';
  @Prop noteText: string = '';
  onClose: () => void = () => {};
  onAdded: (hostId: string, project: LiveProject) => void = () => {};
  onPickPath: (path: string) => void = () => {};

  @State private path: string = '~';
  @State private home: string = '';
  @State private children: string[] = [];
  @State private repoChildren: string[] = [];
  @State private drives: string[] = [];
  @State private picked: string = '';
  @State private reading: boolean = true;
  @State private opening: boolean = false;
  @State private readable: boolean = false;
  @State private failure: string = '';
  @State private drivesSupported: boolean = true;
  @State private newFolderOpen: boolean = false;
  @State private newFolderName: string = '';
  @State private creatingFolder: boolean = false;
  @State private newFolderError: string = '';
  private generation: number = 0;

  aboutToAppear(): void {
    void this.load('~');
    if (this.windows) {
      void this.preloadDrives();
    }
  }

  aboutToDisappear(): void {
    this.generation++;
  }

  private platform(): HostFolderPlatform {
    if (this.windows) return 'windows';
    const host = this.store.hostById(this.hostId);
    const details = this.store.hostDetailsByHost[this.hostId];
    return detectHostFolderPlatform(details?.system ?? host?.platform, this.path);
  }

  private async preloadDrives(): Promise<void> {
    try {
      const roots = await this.store.listDrives(this.hostId);
      this.drives = roots;
      this.drivesSupported = true;
    } catch (error) {
      if (error instanceof HostCallError && error.code === 'unknown_method') {
        this.drivesSupported = false;
      }
    }
  }

  private async load(targetPath: string): Promise<void> {
    const token = ++this.generation;
    const previous = this.path;
    const plat = this.platform();
    this.path = targetPath;
    this.children = [];
    this.repoChildren = [];
    this.picked = '';
    this.failure = '';
    this.readable = false;
    this.reading = true;
    try {
      if (targetPath.length === 0 || isDrivesSentinel(targetPath)) {
        const roots = await this.store.listDrives(this.hostId);
        if (token === this.generation) {
          this.path = DRIVES_SENTINEL;
          this.drives = roots;
          this.children = roots;
          if (roots.length === 0) {
            this.failure = hostAdminStrings(this.strings.language).folderNoDrives;
          }
        }
      } else {
        const query = hostFolderListing(targetPath, plat);
        const listing = await this.store.listFolder(this.hostId, query);
        if (token !== this.generation) return;
        this.path = listing.folder;
        if (targetPath === '~' || targetPath === '~/' || targetPath === '~\\') {
          this.home = listing.folder;
        }
        this.readable = listing.readable;
        this.children = listing.children;
        this.repoChildren = listing.repoChildren ?? [];
        if (!listing.readable) this.failure = this.strings.nsFolderFailed;
      }
    } catch (error) {
      if (token !== this.generation) return;
      const message = (error as Error).message;
      if ((targetPath.length === 0 || isDrivesSentinel(targetPath)) &&
        error instanceof HostCallError && error.code === 'unknown_method') {
        this.drivesSupported = false;
        void this.load(previous || '~');
      } else {
        this.failure = friendlyErrorWords(error, this.strings.language, this.strings.nsFolderFailed);
      }
    } finally {
      if (token === this.generation) this.reading = false;
    }
  }

  private parent(): string | undefined {
    return hostFolderParent(this.path, this.platform(), this.drivesSupported);
  }

  private child(name: string): string {
    if (isDrivesSentinel(this.path) || this.path.length === 0) return name;
    return hostFolderJoin(this.path, name);
  }

  private shortcuts(): HostFolderShortcut[] {
    return hostFolderShortcuts(
      this.platform(),
      this.home.length > 0 ? this.home : undefined,
      this.path,
      this.drives.length > 0 ? this.drives : undefined,
      this.drivesSupported,
    );
  }

  private crumbs(): HostFolderCrumb[] {
    return hostFolderCrumbs(this.path, this.platform(), this.drivesSupported);
  }

  private shortcutLabel(sc: HostFolderShortcut): string {
    const s = hostAdminStrings(this.strings.language);
    if (sc.kind === 'home') return s.folderHome;
    if (sc.kind === 'volumes') return s.folderVolumes;
    if (sc.kind === 'root') return s.folderRoot;
    if (sc.kind === 'drives') return s.folderThisPc;
    return sc.driveLabel ?? sc.path;
  }

  private shortcutIcon(sc: HostFolderShortcut): string {
    if (sc.kind === 'volumes' || sc.kind === 'drives' || sc.kind === 'drive') return 'database';
    if (sc.kind === 'root') return 'server';
    return 'folder';
  }

  private isShortcutActive(sc: HostFolderShortcut): boolean {
    const plat = this.platform();
    return normalizeHostFolderForComparison(sc.path, plat) === normalizeHostFolderForComparison(this.path, plat);
  }

  private createFolderInk(): string {
    return isValidNewFolderName(this.newFolderName) && !this.creatingFolder ? this.palette.onFill : '#FFFFFF';
  }

  private async createFolder(): Promise<void> {
    if (this.creatingFolder || !this.readable || isDrivesSentinel(this.path)) return;
    const trimmed = this.newFolderName.trim();
    const hs = homeNewSessionStrings(this.strings.language);
    if (!isValidNewFolderName(trimmed)) {
      this.newFolderError = hs.invalidFolderName;
      return;
    }
    const createdPath = hostFolderJoin(this.path, trimmed);
    const params: FsMkdirParams = { path: createdPath, parent: this.path };
    this.creatingFolder = true;
    this.newFolderError = '';
    try {
      await this.store.requestHost(this.hostId, 'fs.mkdir', params);
      this.newFolderOpen = false;
      this.newFolderName = '';
      await this.load(this.path);
      this.picked = createdPath;
    } catch (error) {
      this.newFolderError = friendlyErrorWords(error, this.strings.language, hs.couldNotCreateFolder);
    } finally {
      this.creatingFolder = false;
    }
  }

  private async openFolder(): Promise<void> {
    if (!this.readable || this.opening) return;
    const chosen = this.picked || this.path;
    if (this.pickPathOnly) {
      this.onPickPath(chosen);
      return;
    }
    const token = this.generation;
    const host = this.hostId;
    this.opening = true;
    this.failure = '';
    try {
      const project = await this.store.addProject(host, chosen);
      if (token === this.generation) this.onAdded(host, project);
    } catch (error) {
      if (token === this.generation) this.failure = (error as Error).message;
    } finally {
      if (token === this.generation) this.opening = false;
    }
  }

  @Builder
  private FolderRow(name: string) {
    Row() {
      Row({ space: 12 }) {
        if (isDrivesSentinel(this.path)) {
          YuyuIcon({ icon: 'database', iconSize: 19, tint: this.palette.iconInk });
        } else {
          ProjectFolderMark({ markSize: 20 });
        }
        Text(name)
          .fontSize(scaledFont(15.5, this.textStep))
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        if (this.repoChildren.includes(name)) {
          YuyuIcon({ icon: 'branch', iconSize: 14, tint: this.palette.ink3 });
        }
        if (this.picked === this.child(name)) {
          YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
        }
      }
      .layoutWeight(1)
      .constraintSize({ minHeight: 46 })
      .onClick((): void => {
        if (isDrivesSentinel(this.path)) {
          void this.load(name);
        } else {
          this.picked = this.picked === this.child(name) ? '' : this.child(name);
        }
      });

      Button({ type: ButtonType.Normal }) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.iconInk });
      }
      .width(42).height(42).backgroundColor(Color.Transparent)
      .accessibilityText(this.strings.nsFolderOpen + ' ' + name)
      .onClick((): void => { void this.load(this.child(name)); });
    }
    .width('100%')
    .padding({ left: 14, right: 4 })
    .backgroundColor(this.picked === this.child(name) ? this.palette.selected : this.palette.card);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column({ space: 10 }) {
        // Top navigation bar
        Row({ space: 8 }) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'close', iconSize: 18, tint: this.palette.ink });
          }
          .width(40).height(40).backgroundColor(this.palette.card)
          .accessibilityText(this.strings.nsFolderClose)
          .onClick(this.onClose);

          Column({ space: 2 }) {
            Text(isDrivesSentinel(this.path) ? hostAdminStrings(this.strings.language).folderThisPc
              : (this.path === this.home || this.path === '~' ? this.strings.nsFolderHome
                : (this.path.split(this.windows ? '\\' : '/').pop() || this.path)))
              .fontWeight(600)
              .fontSize(scaledFont(16.5, this.textStep))
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(isDrivesSentinel(this.path) ? this.hostName : (this.path === this.home ? '~' : this.path))
              .fontSize(scaledFont(11.5, this.textStep))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (this.readable && !isDrivesSentinel(this.path)) {
            Button({ type: ButtonType.Circle }) {
              YuyuIcon({ icon: 'plus', iconSize: 18, tint: this.palette.ink });
            }
            .width(40).height(40).backgroundColor(this.palette.card)
            .enabled(!this.opening && !this.reading)
            .accessibilityText(homeNewSessionStrings(this.strings.language).newFolder)
            .onClick((): void => {
              this.newFolderName = '';
              this.newFolderError = '';
              this.newFolderOpen = true;
            });
          }

          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'chevron-up', iconSize: 18, tint: this.palette.ink });
          }
          .width(40).height(40).backgroundColor(this.palette.card)
          .enabled(this.parent() !== undefined && !this.opening)
          .accessibilityText(this.strings.nsFolderUp)
          .onClick((): void => {
            const p = this.parent();
            if (p !== undefined) void this.load(p);
          });
        }
        .width('100%');

        if (this.noteText.length > 0) {
          Text(this.noteText)
            .fontSize(scaledFont(12.5, this.textStep))
            .fontColor(this.palette.ink3)
            .width('100%');
        }

      // Platform-aware volume & root shortcut pills
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.shortcuts(), (sc: HostFolderShortcut) => {
            Row({ space: 5 }) {
              YuyuIcon({
                icon: this.shortcutIcon(sc),
                iconSize: 13,
                tint: this.isShortcutActive(sc) ? this.palette.onFill : this.palette.ink2,
              });
              Text(this.shortcutLabel(sc))
                .fontSize(scaledFont(12.5, this.textStep))
                .fontWeight(this.isShortcutActive(sc) ? 600 : FontWeight.Normal)
                .fontColor(this.isShortcutActive(sc) ? this.palette.onFill : this.palette.ink2);
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(14)
            .backgroundColor(this.isShortcutActive(sc) ? this.palette.control : this.palette.subtle)
            .onClick((): void => { void this.load(sc.path); });
          }, (sc: HostFolderShortcut): string => sc.id);
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%');

      // Interactive breadcrumb trail
      if (this.crumbs().length > 1) {
        Scroll() {
          Row({ space: 4 }) {
            ForEach(this.crumbs(), (crumb: HostFolderCrumb, idx: number) => {
              Row({ space: 4 }) {
                if (idx > 0) {
                  YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.ink3 });
                }
                Text(crumb.isDrivesPlace ? hostAdminStrings(this.strings.language).folderThisPc : crumb.name)
                  .fontSize(scaledFont(12, this.textStep))
                  .fontColor(idx === this.crumbs().length - 1 ? this.palette.ink : this.palette.control)
                  .fontWeight(idx === this.crumbs().length - 1 ? 600 : FontWeight.Normal)
                  .onClick((): void => { void this.load(crumb.path); });
              }
            }, (crumb: HostFolderCrumb): string => crumb.id);
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%');
      }

      if (isMountedVolumePath(this.path, this.platform())) {
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'info', iconSize: 13, tint: this.palette.ink3 });
          Text(hostAdminStrings(this.strings.language).folderMountedHint)
            .fontSize(scaledFont(12, this.textStep))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .width('100%');
      }

      if (this.reading) {
        Row() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
        }
        .padding({ top: 18, bottom: 18 })
        .justifyContent(FlexAlign.Center)
        .width('100%');
      } else if (this.failure.length > 0) {
        Column({ space: 8 }) {
          Text(this.failure).fontSize(scaledFont(13.5, this.textStep)).fontColor(this.palette.dangerStrong);
          if (!this.readable) {
            Button(this.strings.retry)
              .height(34).borderRadius(10).backgroundColor(this.palette.subtle).fontColor(this.palette.ink)
              .onClick((): void => { void this.load(this.path); });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%');
      }

      if (!this.reading && this.failure.length === 0) {
        Text(`${this.strings.nsFolderCount}  ${this.children.length}`)
          .fontSize(scaledFont(12.5, this.textStep))
          .fontColor(this.palette.ink3)
          .width('100%');
      }

      List() {
        ForEach(this.children, (name: string) => {
          ListItem() { this.FolderRow(name); }
        }, (name: string): string => `${this.path}:${name}`);
      }
      .width('100%')
      .layoutWeight(1)
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .divider({ strokeWidth: 0.5, color: this.palette.lineSubtle, startMargin: 46 })
      .enabled(!this.opening);

      if (this.readable) {
        Text(`${this.strings.nsFolderTarget}  ${this.picked || (this.home === this.path ? '~' : this.path)}`)
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(scaledFont(12.5, this.textStep))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink2);
      }

        Button(this.actionLabel.length > 0 ? this.actionLabel : this.strings.nsFolderOpen, { type: ButtonType.Normal })
          .width('100%')
          .height(46)
          .borderRadius(14)
          .backgroundColor(this.readable && !this.opening ? this.palette.primaryBg : this.palette.disabled)
          .fontColor(this.palette.primaryInk)
          .fontWeight(600)
          .enabled(this.readable && !this.opening)
          .onClick((): void => { void this.openFolder(); });
      }
      .width('100%')
      .height('100%')
      .padding(16)
      .backgroundColor(this.palette.desk);

      // New Folder modal dialog (`fs.mkdir`)
      if (this.newFolderOpen) {
        Stack({ alignContent: Alignment.Center }) {
          Scrim({ tint: '#55000000', onBack: (): void => {
              if (!this.creatingFolder) this.newFolderOpen = false;
            } });

          Column({ space: 12 }) {
            Text(homeNewSessionStrings(this.strings.language).newFolder)
              .fontSize(scaledFont(17, this.textStep))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .width('100%');

            Text(homeNewSessionStrings(this.strings.language).createsFolderIn.replace('{path}', this.path === this.home ? '~' : this.path))
              .fontSize(scaledFont(12.5, this.textStep))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');

            TextInput({
              text: this.newFolderName,
              placeholder: homeNewSessionStrings(this.strings.language).folderNamePlaceholder,
            })
              .fontSize(scaledFont(15, this.textStep))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(12)
              .height(42)
              .padding({ left: 12, right: 12 })
              .onChange((val: string): void => {
                this.newFolderName = val;
                this.newFolderError = '';
              })
              .onSubmit((): void => { void this.createFolder(); });

            if (this.newFolderError.length > 0) {
              Text(this.newFolderError)
                .fontSize(scaledFont(12.5, this.textStep))
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }

            Row({ space: 10 }) {
              Button(projectStrings(this.strings.language).cancel, { type: ButtonType.Normal })
                .fontSize(scaledFont(14.5, this.textStep))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .height(42)
                .layoutWeight(1)
                .enabled(!this.creatingFolder)
                .onClick((): void => { this.newFolderOpen = false; });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.creatingFolder) {
                    TurnDots({
                      phase: 'chase',
                      color: this.createFolderInk(),
                      dotGridSize: 11,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(homeNewSessionStrings(this.strings.language).createAction)
                    .fontSize(scaledFont(14.5, this.textStep))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.createFolderInk());
                }
              }
              .backgroundColor(isValidNewFolderName(this.newFolderName) && !this.creatingFolder
                ? this.palette.control : this.palette.disabled)
              .borderRadius(12)
              .height(42)
              .layoutWeight(1)
              .enabled(isValidNewFolderName(this.newFolderName) && !this.creatingFolder)
              .onClick((): void => { void this.createFolder(); });
            }
            .width('100%');
          }
          .width('86%')
          .padding(18)
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
        }
        .width('100%')
        .height('100%');
      }
    }
    .width('100%')
    .height('100%');
  }
}
