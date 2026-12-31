// Edit Project sheet — 1:1 port of Kettu for iOS EditProjectSheet.swift (PR #222):
// - Edit display name (blank resets to folder name)
// - Tap 62vp project icon tile to open ProjectIconPickerSheet in draft mode
// - Multi-repo & folder management: primary root, discovered child repos (Ignore/Restore),
//   added folders (Add via HostFolderBrowser with New Folder, Remove), Rescan (`projects.rescan`)
// - Atomic Save via `projects.update` + `store.refreshHostProjects(hostId)`
// - Remove project destructive footer action

import {
  encodeProjectIcon,
  projectIconsEqual,
} from '@yuyu/kit';
import type {
  Project,
  ProjectIcon,
  ProjectIconWireObject,
  ProjectRepository,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { accountSession } from '../state/AccountState';
import { securityLock } from '../state/SecurityLockStore';
import { discoveredRepositories, projectChangedText, projectCheckText, repositoryKey } from '../yuyu/parity/YuyuProjectModel';
import type { ProjectEditStart } from '../yuyu/parity/YuyuProjectModel';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { HostFolderBrowser } from './HostFolderBrowser';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconPickerSheet } from './ProjectIconPickerSheet';
import { ProjectTile } from './ProjectIconMark';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

interface ProjectRescanParams {
  path: string;
}

interface ProjectUpdateParams {
  path: string;
  name?: string | null;
  folders?: string[];
  icon?: ProjectIconWireObject | null;
  ignoreRepositories?: string[];
}

interface RawRepoEntry {
  path?: string;
  name?: string;
  source?: string;
  git?: boolean;
  missing?: boolean;
}

interface RawProjectPayload {
  repositories?: RawRepoEntry[];
  ignoreRepositories?: string[];
}

interface RawRescanResponse {
  project?: RawProjectPayload;
  repositories?: RawRepoEntry[];
  ignoreRepositories?: string[];
}

function pathBasename(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** What was added and removed here, applied to what the computer has now. */
function withEdits(opened: string[], draft: string[], current: string[]): string[] {
  const out = current.filter((p: string): boolean => draft.includes(p) || !opened.includes(p));
  for (let i = 0; i < draft.length; i++) {
    if (!opened.includes(draft[i]) && !out.includes(draft[i])) out.push(draft[i]);
  }
  return out;
}

/** The folders beside the project's own, which a computer lists first once there are others. */
function extraFolders(project: Project): string[] {
  return (project.folders ?? []).filter((p: string): boolean => p !== project.path);
}

@Component
export struct EditProjectSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop hostId: string = '';
  @Prop project: Project;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  onDismiss: () => void = () => {};
  onSaved: () => void = () => {};
  onRequestRemove: () => void = () => {};
  canSubmit?: () => boolean;
  takeStart?: () => ProjectEditStart | undefined;

  @State private nameDraft: string = '';
  @State private iconDraft: ProjectIcon | undefined = undefined;
  @State private foldersDraft: string[] = [];
  @State private ignoredDraft: string[] = [];
  // What the sheet opened with, since the project itself changes when its list is read again.
  @State private openedName: string = '';
  @State private openedFolders: string[] = [];
  @State private openedIgnored: string[] = [];
  @State private iconEdited: boolean = false;
  @State private discoveredRepos: ProjectRepository[] = [];
  @State private saving: boolean = false;
  @State private rescanning: boolean = false;
  @State private errorMessage: string = '';
  @State private iconPickerOpen: boolean = false;
  @State private folderBrowserOpen: boolean = false;
  private openedArchivedAt: number | undefined = undefined;
  private openedPairingKey: string = '';
  private openedOwner: string = '';
  private openedAccountGeneration: number = 0;
  private seenGeneration: number = 0;
  private seenProjectsRef: Project[] | undefined = undefined;
  private projectListReady: boolean = false;
  private seenOnline: boolean = false;
  private errorTransient: boolean = false;
  private errorExpired: boolean = false;

  aboutToAppear(): void {
    this.openedArchivedAt = this.project.archivedAt;
    this.openedPairingKey = this.store.hostPairingKey(this.hostId);
    this.openedOwner = this.store.workflowOwner();
    this.openedAccountGeneration = accountSession.sessionGeneration;
    this.seenGeneration = this.store.hostConnectionGeneration(this.hostId);
    this.seenProjectsRef = this.store.hostProjectsByHost[this.hostId];
    this.seenOnline = this.hostOnline();
    this.projectListReady = this.store.projectsLoadedHosts[this.hostId] === true ||
      this.store.projectFor(this.hostId, this.project.path) !== undefined;
    this.openedName = this.project.customName === true ? this.project.name : '';
    this.nameDraft = this.openedName;
    this.iconDraft = this.project.icon;
    this.openedFolders = extraFolders(this.project);
    this.foldersDraft = this.openedFolders.slice();
    this.discoveredRepos = (this.project.repositories ?? []).slice();
    this.openedIgnored = (this.project.ignoreRepositories ?? []).slice();
    this.ignoredDraft = this.openedIgnored.slice();
    const start = this.takeStart?.();
    if (!start || securityLock.snapshot().locked) return;
    if (start.action === 'rescan') void this.rescan();
    if (start.action === 'add' && this.canSubmitNow()) this.folderBrowserOpen = true;
    if (start.action === 'ignore' && start.repository &&
      this.visibleDiscoveredRepos().some(repo => repo.path === start.repository)) this.ignoreRepo(start.repository);
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private hostIsWindows(): boolean {
    return this.store.hostById(this.hostId)?.platform === 'win32';
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private folderFallbackName(): string {
    const base = pathBasename(this.project.path);
    return base.length > 0 ? base : this.project.name;
  }

  private isRepo(): boolean {
    return this.project.isRepository === true || this.discoveredRepos.length > 0;
  }

  private isDirty(): boolean {
    return this.nameEdited() || this.iconEdited || this.foldersEdited() || this.ignoredEdited();
  }

  private nameEdited(): boolean {
    return this.nameDraft.trim() !== this.openedName.trim();
  }

  private foldersEdited(): boolean {
    return !stringArraysEqual(this.foldersDraft, this.openedFolders);
  }

  private ignoredEdited(): boolean {
    return !stringArraysEqual(this.ignoredDraft, this.openedIgnored);
  }

  private pickIcon(icon: ProjectIcon | undefined): void {
    if (!projectIconsEqual(icon, this.iconDraft)) this.iconEdited = true;
    this.iconDraft = icon;
  }

  private visibleDiscoveredRepos(): ProjectRepository[] {
    return discoveredRepositories(this.project, this.discoveredRepos, this.foldersDraft, this.ignoredDraft);
  }

  private onStoreChanged(): void {
    this.syncProjectListState();
    if (this.errorExpired && this.errorMessage.length > 0) {
      this.errorMessage = '';
      this.errorTransient = false;
      this.errorExpired = false;
    }
  }

  private clearError(): void {
    this.errorMessage = '';
    this.errorTransient = false;
    this.errorExpired = false;
  }

  private syncProjectListState(): void {
    const online = this.hostOnline();
    const reconnected = online && !this.seenOnline;
    this.seenOnline = online;
    const gen = this.store.hostConnectionGeneration(this.hostId);
    const listRef = this.store.hostProjectsByHost[this.hostId];
    if (gen !== this.seenGeneration) {
      this.seenGeneration = gen;
      if (this.errorTransient) this.errorExpired = true;
      if (listRef !== this.seenProjectsRef) {
        this.seenProjectsRef = listRef;
        this.projectListReady = listRef !== undefined;
      } else {
        this.projectListReady = false;
      }
      return;
    }
    if (reconnected && this.errorTransient) {
      this.errorExpired = true;
    }
    if (listRef !== this.seenProjectsRef) {
      this.seenProjectsRef = listRef;
      if (!this.projectListReady) {
        this.projectListReady = listRef !== undefined;
        if (this.projectListReady && this.errorTransient) this.errorExpired = true;
      }
    }
  }

  private projectListArrived(): boolean {
    this.syncProjectListState();
    return this.projectListReady && this.store.homeListReads[this.hostId + '/projects'] !== 'reading';
  }

  private projectUnavailable(): boolean {
    this.syncProjectListState();
    if (!this.store.cardForeground() || securityLock.snapshot().locked) {
      return false;
    }
    if (this.store.hostPairingKey(this.hostId) !== this.openedPairingKey ||
      this.store.workflowOwner() !== this.openedOwner ||
      accountSession.sessionGeneration !== this.openedAccountGeneration) {
      return true;
    }
    if (!this.hostOnline()) {
      return false;
    }
    if (!this.projectListReady || this.store.homeListReads[this.hostId + '/projects'] === 'reading') {
      return false;
    }
    const live = this.store.projectFor(this.hostId, this.project.path);
    if (live === undefined || live.archivedAt !== this.openedArchivedAt) {
      return true;
    }
    return this.canSubmit !== undefined && !this.canSubmit();
  }

  private canSubmitNow(): boolean {
    if (!this.hostOnline() || securityLock.snapshot().locked) return false;
    if (!this.projectListArrived()) return false;
    if (this.store.workflowOwner() !== this.openedOwner ||
      accountSession.sessionGeneration !== this.openedAccountGeneration ||
      this.store.hostPairingKey(this.hostId) !== this.openedPairingKey) {
      return false;
    }
    const live = this.store.projectFor(this.hostId, this.project.path);
    if (live === undefined || live.archivedAt !== this.openedArchivedAt) {
      return false;
    }
    return this.canSubmit === undefined || this.canSubmit();
  }

  private removalHint(): string {
    if (this.projectUnavailable()) return projectChangedText(this.lang() === 'zh-CN');
    if (!this.hostOnline()) return projectStrings(this.lang()).computerOffline;
    return this.projectListArrived() ? '' : projectCheckText(this.lang() === 'zh-CN');
  }

  private canSave(): boolean {
    return this.isDirty() && !this.saving && this.canSubmitNow();
  }

  private shownErrorMessage(): string {
    if (this.projectUnavailable()) return projectChangedText(this.lang() === 'zh-CN');
    if (!this.hostOnline() || this.errorExpired) return '';
    return this.errorMessage;
  }

  private rejectBlocked(): boolean {
    if (this.canSubmitNow()) return false;
    if (this.projectUnavailable() || (this.hostOnline() && this.projectListArrived() && !securityLock.snapshot().locked)) {
      this.errorMessage = projectChangedText(this.lang() === 'zh-CN');
      this.errorTransient = false;
      this.errorExpired = false;
    }
    return true;
  }

  private async rescan(): Promise<void> {
    if (this.rescanning || !this.hostOnline()) return;
    if (this.rejectBlocked()) return;
    this.rescanning = true;
    this.clearError();
    const hostId = this.hostId;
    const generation = this.store.hostConnectionGeneration(hostId);
    const locks = securityLock.lockCount;
    const current = (): boolean => this.canSubmitNow() && this.hostId === hostId &&
      this.store.hostConnectionGeneration(hostId) === generation &&
      securityLock.lockCount === locks;
    const params: ProjectRescanParams = { path: this.project.path };
    try {
      const raw = await this.store.requestHost(this.hostId, 'projects.rescan', params, undefined, current,
        this.canSubmit ? 'noReplay' : undefined);
      if (!current()) return;
      if (raw !== null && typeof raw === 'object') {
        const res = raw as RawRescanResponse;
        const proj = res.project;
        const reposRaw = proj?.repositories ?? res.repositories;
        if (Array.isArray(reposRaw)) {
          const parsed: ProjectRepository[] = [];
          for (let i = 0; i < reposRaw.length; i++) {
            const r = reposRaw[i];
            if (typeof r.path === 'string' && r.path.length > 0) {
              parsed.push({
                path: r.path,
                name: typeof r.name === 'string' && r.name.length > 0 ? r.name : pathBasename(r.path),
                source: typeof r.source === 'string' ? r.source : 'discovered',
                git: r.git === true,
                missing: r.missing === true,
              });
            }
          }
          this.discoveredRepos = parsed;
        }
        const ignRaw = proj?.ignoreRepositories ?? res.ignoreRepositories;
        if (Array.isArray(ignRaw)) {
          const ign: string[] = [];
          for (let i = 0; i < ignRaw.length; i++) {
            if (typeof ignRaw[i] === 'string' && ignRaw[i].length > 0) ign.push(ignRaw[i]);
          }
          this.ignoredDraft = withEdits(this.openedIgnored, this.ignoredDraft, ign);
          this.openedIgnored = ign;
        }
      }
      await this.store.refreshHostProjects(this.hostId);
    } catch (error) {
      if (!this.hostOnline() || this.store.hostConnectionGeneration(hostId) !== generation) {
        this.clearError();
      } else {
        this.errorMessage = rpcFailureWords(error, this.lang(), homeNewSessionStrings(this.lang()).couldNotRescanProject);
        this.errorTransient = true;
        this.errorExpired = false;
      }
    } finally {
      this.rescanning = false;
    }
  }

  private ignoreRepo(repoPath: string): void {
    const key = repositoryKey(this.project.path, repoPath);
    if (!this.ignoredDraft.includes(key)) {
      this.ignoredDraft = this.ignoredDraft.concat([key]);
    }
  }

  private restoreIgnoredRepo(repoPath: string): void {
    this.ignoredDraft = this.ignoredDraft.filter((p: string): boolean => p !== repoPath);
  }

  private addExtraFolder(folderPath: string): void {
    if (folderPath.length === 0 || folderPath === this.project.path) return;
    if (!this.foldersDraft.includes(folderPath)) {
      this.foldersDraft = this.foldersDraft.concat([folderPath]);
    }
    this.restoreIgnoredRepo(repositoryKey(this.project.path, folderPath));
  }

  private removeExtraFolder(folderPath: string): void {
    this.foldersDraft = this.foldersDraft.filter((p: string): boolean => p !== folderPath);
  }

  private async save(): Promise<void> {
    if (this.saving || !this.hostOnline()) return;
    if (this.rejectBlocked()) return;
    this.saving = true;
    this.clearError();
    // Only what was changed here goes out, so the rest stays as it is on the computer.
    const hostId = this.hostId;
    const generation = this.store.hostConnectionGeneration(hostId);
    const locks = securityLock.lockCount;
    const params: ProjectUpdateParams = { path: this.project.path };
    let base: Project | undefined;
    const current = (): boolean => this.canSubmitNow() && this.hostId === hostId && this.project.path === params.path &&
      this.store.hostConnectionGeneration(hostId) === generation &&
      securityLock.lockCount === locks &&
      (base === undefined || this.store.projectFor(hostId, params.path) === base);
    if (this.nameEdited()) {
      const trimmedName = this.nameDraft.trim();
      params.name = trimmedName.length > 0 ? trimmedName : null;
    }
    if (this.iconEdited) {
      params.icon = this.iconDraft !== undefined ? encodeProjectIcon(this.iconDraft) : null;
    }
    try {
      if (this.foldersEdited() || this.ignoredEdited()) {
        // These replace the whole list, so what was added elsewhere meanwhile is read first.
        base = await this.store.readHostProject(hostId, params.path);
        if (this.foldersEdited()) {
          params.folders = [this.project.path]
            .concat(withEdits(this.openedFolders, this.foldersDraft, extraFolders(base)));
        }
        if (this.ignoredEdited()) {
          params.ignoreRepositories =
            withEdits(this.openedIgnored, this.ignoredDraft, base.ignoreRepositories ?? []);
        }
      }
      if (!this.hostOnline()) {
        this.clearError();
        return;
      }
      if (this.rejectBlocked()) return;
      if (!current()) return;
      await this.store.requestHost(hostId, 'projects.update', params, undefined, current, 'noReplay');
      await this.store.refreshHostProjects(hostId);
      if (!this.canSubmitNow()) return;
      this.onSaved();
      this.onDismiss();
    } catch (error) {
      if (!this.hostOnline() || this.store.hostConnectionGeneration(hostId) !== generation) {
        this.clearError();
      } else {
        this.errorMessage = rpcFailureWords(error, this.lang(), homeNewSessionStrings(this.lang()).couldNotSaveProject);
        this.errorTransient = true;
        this.errorExpired = false;
      }
    } finally {
      this.saving = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.saving) this.onDismiss();
        } });

      Column({ space: 0 }) {
        // Grab handle
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 10 });

        // Header: Cancel | Edit project | Save
        Row() {
          Text(projectStrings(this.lang()).cancel)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .padding({ top: 4, bottom: 4, right: 8 })
            .onClick((): void => {
              if (!this.saving) this.onDismiss();
            });

          Text(homeNewSessionStrings(this.lang()).editProjectTitle)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center)
            .layoutWeight(1);

          Row({ space: 6 }) {
            if (this.saving) {
              TurnDots({
                phase: 'chase',
                color: this.palette.control,
                dotGridSize: 11,
                reduceMotion: this.store.reduceMotion,
              });
            }
            Text(projectStrings(this.lang()).save)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.canSave() ? this.palette.control : this.palette.disabled);
          }
          .padding({ top: 4, bottom: 4, left: 8 })
          .onClick((): void => {
            if (this.canSave()) {
              void this.save();
            }
          });
        }
        .width('100%')
        .padding({ left: 18, right: 18, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        Scroll() {
          Column({ space: 18 }) {
            if (!this.hostOnline() && !this.projectUnavailable()) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
                Text(projectStrings(this.lang()).computerOffline)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(10)
              .borderRadius(12)
              .backgroundColor(this.palette.subtle);
            }

            if (this.shownErrorMessage().length > 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
                Text(this.shownErrorMessage())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(10)
              .borderRadius(12)
              .backgroundColor(this.palette.dangerTint);
            }

            // Icon + Display Name section
            Column({ space: 10 }) {
              Row({ space: 14 }) {
                Stack({ alignContent: Alignment.BottomEnd }) {
                  ProjectTile({
                    icon: this.iconDraft,
                    isNoProject: false,
                    repo: this.isRepo(),
                    tileSize: 62,
                    groundColor: this.palette.card,
                    palette: this.palette,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'edit', iconSize: 11, tint: this.palette.onFill });
                  }
                  .width(22)
                  .height(22)
                  .borderRadius(11)
                  .backgroundColor(this.palette.control)
                  .border({ width: 2, color: this.palette.card })
                  .offset({ x: 3, y: 3 });
                }
                .width(62)
                .height(62)
                .onClick((): void => { this.iconPickerOpen = true; });

                Column({ space: 6 }) {
                  Text(homeNewSessionStrings(this.lang()).displayNameLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);

                  TextInput({
                    text: this.nameDraft,
                    placeholder: this.folderFallbackName(),
                  })
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(11)
                    .height(40)
                    .padding({ left: 12, right: 12 })
                    .onChange((val: string): void => { this.nameDraft = val; });
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              Text(homeNewSessionStrings(this.lang()).displayNameHint)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
            }
            .width('100%')
            .padding(14)
            .borderRadius(16)
            .backgroundColor(this.palette.raised)
            .border({ width: 0.5, color: this.palette.lineSubtle });

            // Repositories & folders section
            Column({ space: 8 }) {
              Row() {
                Text(homeNewSessionStrings(this.lang()).repositoriesAndFolders)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);

                Row({ space: 5 }) {
                  if (this.rescanning) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.control,
                      dotGridSize: 10,
                      reduceMotion: this.store.reduceMotion,
                    });
                  } else {
                    YuyuIcon({ icon: 'refresh', iconSize: 13, tint: this.canSubmitNow() ? this.palette.control : this.palette.faint });
                  }
                  Text(this.rescanning ? homeNewSessionStrings(this.lang()).rescanning : homeNewSessionStrings(this.lang()).rescan)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.canSubmitNow() ? this.palette.control : this.palette.faint);
                }
                .enabled(this.canSubmitNow() && !this.rescanning)
                .onClick((): void => {
                  if (this.canSubmitNow()) void this.rescan();
                });
              }
              .width('100%')
              .padding({ left: 4, right: 4 });

              Column({ space: 0 }) {
                // Primary root
                Row({ space: 10 }) {
                  YuyuIcon({ icon: this.project.isRepository ? 'branch' : 'folder', iconSize: 16, tint: this.palette.iconInk });
                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(this.folderFallbackName())
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .flexShrink(1);
                      Text(homeNewSessionStrings(this.lang()).primaryRoot)
                        .fontSize(scaledFont(11, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(6)
                        .backgroundColor(this.palette.subtle);
                    }
                    Text(this.project.path)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 10, bottom: 10 });

                // Discovered child repos
                ForEach(this.visibleDiscoveredRepos(), (repo: ProjectRepository) => {
                  Column() {
                    Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: repo.git ? 'branch' : 'folder', iconSize: 15, tint: this.palette.ink2 });
                      Column({ space: 2 }) {
                        Row({ space: 6 }) {
                          Text(repo.name)
                            .fontSize(scaledFont(14, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .flexShrink(1);
                          Text(homeNewSessionStrings(this.lang()).discoveredRepo)
                            .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                            .borderRadius(5)
                            .backgroundColor(this.palette.subtle);
                        }
                        Text(repo.path)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start);

                      Text(homeNewSessionStrings(this.lang()).ignoreAction)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .padding({ left: 8, right: 6, top: 4, bottom: 4 })
                        .onClick((): void => this.ignoreRepo(repo.path));
                    }
                    .width('100%')
                    .padding({ left: 12, right: 10, top: 10, bottom: 10 });
                  }
                  .width('100%');
                }, (repo: ProjectRepository): string => `disc:${repo.path}`);

                // Added extra folders
                ForEach(this.foldersDraft, (folderPath: string) => {
                  Column() {
                    Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                    Row({ space: 10 }) {
                      YuyuIcon({ icon: 'folder', iconSize: 15, tint: this.palette.ink2 });
                      Column({ space: 2 }) {
                        Row({ space: 6 }) {
                          Text(pathBasename(folderPath))
                            .fontSize(scaledFont(14, this.store.textSizeIndex))
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .flexShrink(1);
                          Text(homeNewSessionStrings(this.lang()).addedFolder)
                            .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                            .borderRadius(5)
                            .backgroundColor(this.palette.subtle);
                        }
                        Text(folderPath)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontFamily(MONO_FONT_FAMILY)
                          .fontColor(this.palette.ink3)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis });
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start);

                      Stack({ alignContent: Alignment.Center }) {
                        YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
                      }
                      .width(28)
                      .height(28)
                      .borderRadius(14)
                      .backgroundColor(this.palette.subtle)
                      .accessibilityText(homeNewSessionStrings(this.lang()).removeFolderAction)
                      .onClick((): void => this.removeExtraFolder(folderPath));
                    }
                    .width('100%')
                    .padding({ left: 12, right: 10, top: 10, bottom: 10 });
                  }
                  .width('100%');
                }, (folderPath: string): string => `add:${folderPath}`);

                // Add folder... action row
                Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.canSubmitNow() ? this.palette.control : this.palette.faint });
                  Text(homeNewSessionStrings(this.lang()).addFolderEllipsis)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.canSubmitNow() ? this.palette.control : this.palette.faint)
                    .layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 12, bottom: 12 })
                .enabled(this.canSubmitNow())
                .onClick((): void => {
                  if (this.canSubmitNow()) this.folderBrowserOpen = true;
                });
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.raised)
              .border({ width: 0.5, color: this.palette.lineSubtle })
              .clip(true);
            }
            .width('100%');

            // Ignored repositories section
            if (this.ignoredDraft.length > 0) {
              Column({ space: 8 }) {
                Text(homeNewSessionStrings(this.lang()).ignoredRepositories)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                Column({ space: 0 }) {
                  ForEach(this.ignoredDraft, (repoPath: string, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 12 });
                      Row({ space: 10 }) {
                        Column({ space: 2 }) {
                          Text(pathBasename(repoPath))
                            .fontSize(scaledFont(14, this.store.textSizeIndex))
                            .fontColor(this.palette.ink3)
                            .maxLines(1);
                          Text(repoPath)
                            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                            .fontFamily(MONO_FONT_FAMILY)
                            .fontColor(this.palette.faint)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start);

                        Text(homeNewSessionStrings(this.lang()).restoreAction)
                          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control)
                          .padding({ left: 8, right: 6, top: 4, bottom: 4 })
                          .onClick((): void => this.restoreIgnoredRepo(repoPath));
                      }
                      .width('100%')
                      .padding({ left: 12, right: 10, top: 10, bottom: 10 });
                    }
                    .width('100%');
                  }, (repoPath: string): string => `ign:${repoPath}`);
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.palette.raised)
                .border({ width: 0.5, color: this.palette.lineSubtle })
                .clip(true);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);
            }

            // Remove project footer action
            Button(projectStrings(this.lang()).removeProjectEllipsis, { type: ButtonType.Normal })
              .width('100%')
              .height(44)
              .borderRadius(14)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .enabled(this.canSubmitNow())
              .fontColor(this.canSubmitNow() ? this.palette.dangerStrong : this.palette.faint)
              .backgroundColor(this.canSubmitNow() ? this.palette.dangerTint : this.palette.subtle)
              .accessibilityDescription(this.removalHint())
              .onClick((): void => {
                if (!this.hostOnline()) return;
                if (this.rejectBlocked()) return;
                this.onDismiss();
                this.onRequestRemove();
              });
            if (this.hostOnline() && !this.projectUnavailable() && !this.projectListArrived()) {
              Text(this.removalHint())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 540 })
        .width('100%');
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: -6 })
      .onClick((): void => {});

      // Nested ProjectIconPickerSheet (draft mode)
      if (this.iconPickerOpen) {
        ProjectIconPickerSheet({
          store: this.store,
          hostId: this.hostId,
          projectPath: this.project.path,
          projectName: this.nameDraft.trim().length > 0 ? this.nameDraft.trim() : this.folderFallbackName(),
          initialIcon: this.iconDraft,
          isRepo: this.isRepo(),
          palette: this.palette,
          lang: this.lang(),
          textSizeIndex: this.store.textSizeIndex,
          draftOnly: true,
          onDismiss: (): void => { this.iconPickerOpen = false; },
          onSaved: (nextIcon: ProjectIcon | undefined): void => this.pickIcon(nextIcon),
        });
      }

      // Nested HostFolderBrowser (Add folder)
      if (this.folderBrowserOpen) {
        Column() {
          HostFolderBrowser({
            store: this.store,
            hostId: this.hostId,
            hostName: this.hostName(),
            windows: this.hostIsWindows(),
            palette: this.palette,
            strings: this.strings,
            textStep: this.store.textSizeIndex,
            pickPathOnly: true,
            actionLabel: homeNewSessionStrings(this.lang()).addFolderVerb,
            noteText: homeNewSessionStrings(this.lang()).addFolderNote,
            onClose: (): void => { this.folderBrowserOpen = false; },
            onPickPath: (pickedPath: string): void => {
              this.addExtraFolder(pickedPath);
              this.folderBrowserOpen = false;
            },
          });
        }
        .width('100%')
        .height('88%')
        .borderRadius({ topLeft: 22, topRight: 22 })
        .clip(true);
      }
    }
    .width('100%')
    .height('100%');
  }
}
