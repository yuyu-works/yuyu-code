import { PageTitleBar } from '../components/PageTitleBar';
import { YuyuIcon } from '../components/YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { HostImportState } from '../state/HostImportState';
import type { FoundSession } from '../state/HostStorageProtocol';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { hostStorageStrings, HostStorageStrings, importFailure } from '../yuyu/HostStorageStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';

@Component
export struct HostImportSessionsPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('sync') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  @State revision: number = 0;
  @State query: string = '';
  @State shown: number = 100;
  private unsubscribe?: () => void;
  private model: HostImportState = new HostImportState({
    requestHost: (id: string, method: string, params: Object | null): Promise<Object | null> =>
      this.store.requestHost(id, method, params),
  }, (): void => { this.revision++; });

  aboutToAppear(): void {
    this.unsubscribe = this.store.onHostConnectionChange((id: string): void => {
      if (!id || id === this.hostId) this.sync();
    });
    this.sync();
  }

  aboutToDisappear(): void {
    this.unsubscribe?.();
    void this.model.sync('', false);
  }

  private sync(): void {
    void this.model.sync(this.hostId, this.store.hostOnline(this.hostId),
      this.store.hostConnectionGeneration(this.hostId), this.store.importCopiesByHost);
  }

  private data(): HostImportState {
    void this.revision;
    return this.model;
  }

  private copy(): HostStorageStrings {
    return hostStorageStrings(this.strings.language);
  }

  private async start(retry: boolean): Promise<void> {
    const id = this.hostId;
    this.query = '';
    this.shown = 100;
    await this.model.run(retry);
    if (id === this.hostId && this.model.imported > 0) void this.store.refreshHostProjects(id);
  }

  private visibleRows(): FoundSession[] {
    const state = this.data();
    const rows = state.visible(this.query);
    if (state.errors.size === 0 && state.uncertain.size === 0) return rows.slice(0, this.shown);
    const first: FoundSession[] = [];
    const rest: FoundSession[] = [];
    for (const row of rows) {
      if (state.errors.has(row.dedupeKey) || state.uncertain.has(row.dedupeKey)) first.push(row);
      else rest.push(row);
    }
    return first.concat(rest).slice(0, this.shown);
  }

  @Builder
  private Sessions() {
    TextInput({ text: this.query, placeholder: this.copy().search })
      .width('100%').height(42).fontColor(this.palette.ink).placeholderColor(this.palette.ink3)
      .backgroundColor(this.palette.card).borderRadius(12)
      .onChange((value: string): void => {
        this.query = value;
        this.shown = 100;
      });
    Row({ space: 10 }) {
      Button(this.data().allSelected(this.query) ? this.copy().clear : this.copy().selectAll)
        .backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
        .enabled(this.data().ready() && this.data().selectable(this.query).length > 0)
        .onClick((): void => this.model.selectAll(this.query));
      Blank();
      Button(hostAdminStrings(this.strings.language).refresh)
        .backgroundColor(this.palette.card).fontColor(this.palette.control)
        .enabled(this.data().ready()).onClick((): void => { void this.model.refresh(); });
    }.width('100%');
    if (this.data().incomplete && this.data().rows.length === 0) {
      Blank();
    } else if (this.visibleRows().length === 0) {
      Text(this.data().rows.length ? this.copy().noMatch : this.copy().none)
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2).layoutWeight(1);
    } else {
      List({ space: 8 }) {
        ForEach(this.visibleRows(), (row: FoundSession) => {
          ListItem() {
            Row({ space: 10 }) {
              Column({ space: 5 }) {
                Text(row.title || row.firstPrompt || row.acpSessionId)
                  .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                Text((row.agentId || row.harnessId) + ' · ' + (row.attributedProjectPath || row.cwd || row.acpSessionId))
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2)
                  .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
                if (row.earlierVersion) {
                  Text(this.copy().earlier).fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                }
                if (row.tooLarge || row.held) {
                  Text(row.tooLarge ? this.copy().large : this.copy().copy)
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
                }
                if (this.data().uncertain.has(row.dedupeKey)) {
                  Text(this.copy().uncertain).fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.warning);
                }
                if (this.data().errors.has(row.dedupeKey)) {
                  Text(importFailure(this.data().errors.get(row.dedupeKey) ?? 'internal', this.strings.language))
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start);
              if (this.data().selected.has(row.dedupeKey)) {
                YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.control });
              }
            }.padding(14).width('100%').borderRadius(14)
            .backgroundColor(this.data().selected.has(row.dedupeKey) ? this.palette.controlTint : this.palette.card)
            .enabled(this.data().ready() && !row.tooLarge)
            .onClick((): void => this.model.toggle(row.dedupeKey));
          }
        }, (row: FoundSession): string => JSON.stringify(row));
      }.layoutWeight(1).width('100%').onReachEnd((): void => {
        if (this.shown < this.model.visible(this.query).length) this.shown += 100;
      });
    }
  }

  @Builder
  private Actions() {
    if (this.data().total > 0) {
      Text(this.copy().progress.replace('{done}', String(this.data().imported)).replace('{total}', String(this.data().total)))
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
    }
    if (this.data().sending) {
      Button(this.data().stopping ? this.copy().stopping : this.copy().stop)
        .width('100%').height(44).backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
        .enabled(!this.data().stopping).onClick((): void => this.model.stop());
    } else {
      if (this.data().errors.size > 0) {
        Button(this.copy().retry.replace('{count}', String(this.data().errors.size)))
          .width('100%').height(42).backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
          .onClick((): void => { void this.start(true); });
      }
      if (this.data().rows.length > 0) {
        Button(this.copy().importSelected.replace('{count}', String(this.data().selected.size)))
          .width('100%').height(46).backgroundColor(this.palette.inkFill).fontColor(this.palette.onFill)
          .enabled(this.data().selected.size > 0).onClick((): void => { void this.start(false); });
      }
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.copy().imports,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette, isDark: this.isDark, textStep: this.store.textSizeIndex, onBack: this.onBack,
      });
      Column({ space: 10 }) {
        if (!this.data().online) {
          Text(hostAdminStrings(this.strings.language).offline).fontColor(this.palette.ink2);
        } else if (this.data().loading) {
          Text(this.copy().finding).fontColor(this.palette.ink2);
        } else if (this.data().loadFailed) {
          Text(this.copy().failed).fontColor(this.palette.warning);
          Button(hostAdminStrings(this.strings.language).refresh)
            .backgroundColor(this.palette.controlTint).fontColor(this.palette.control)
            .onClick((): void => { void this.model.refresh(); });
        } else {
          Text(this.data().notSent ? this.copy().notSent :
            (this.data().interrupted ? this.copy().interrupted : this.copy().note))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.data().notSent || this.data().interrupted ? this.palette.warning : this.palette.ink2).width('100%');
          if (this.data().incomplete) {
            Text(this.copy().incomplete).fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.warning).width('100%');
          }
          this.Sessions();
          this.Actions();
        }
      }.width('100%').layoutWeight(1).padding({ left: 16, right: 16, top: 12, bottom: 16 + this.bottomInset });
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
