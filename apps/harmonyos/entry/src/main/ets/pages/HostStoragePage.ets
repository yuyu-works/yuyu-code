import { formatDiskBytes, IOS_PARITY_UI } from '@yuyu/kit';
import { YuyuStorageArchive } from '../yuyu/parity/YuyuArchiveBar';
import { PageTitleBar } from '../components/PageTitleBar';
import { YuyuIcon } from '../components/YuyuIcon';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { StorageCategory, StorageCleanItem } from '../state/HostStorageProtocol';
import { canClean, HostStorageState } from '../state/HostStorageState';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { categoryCopy, hostStorageStrings, HostStorageStrings } from '../yuyu/HostStorageStrings';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';

@Component
export struct HostStoragePage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('sync') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onImport: () => void = () => {};
  @Prop projectPath: string | null = null;
  onOpenArchived: (hostId: string, projectPath: string | null) => void = () => {};

  @State revision: number = 0;
  private unsubscribe?: () => void;
  private model: HostStorageState = new HostStorageState({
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
    void this.model.sync(this.hostId, this.store.hostOnline(this.hostId), this.store.hostConnectionGeneration(this.hostId));
  }

  private data(): HostStorageState {
    void this.revision;
    return this.model;
  }

  private copy(): HostStorageStrings {
    return hostStorageStrings(this.strings.language);
  }

  private canImport(): boolean {
    void this.store.hostAdminRevision;
    return this.store.hostDetails(this.hostId)?.sessionImportV2 === true;
  }

  private tint(id: string): string {
    switch (id) {
      case 'threads': return this.palette.control;
      case 'caches': return this.palette.violet;
      case 'searchIndex': return this.palette.success;
      case 'staleUpdates': return this.palette.warning;
      case 'rotatedLogs': return this.palette.fox;
      default: return this.palette.ink3;
    }
  }

  private confirm(): void {
    this.model.prepare();
    const plan = this.model.confirmation;
    if (!plan.length) return;
    const language = this.strings.language;
    const lines = plan.map((row: StorageCategory): string => {
      const item = categoryCopy(row.id, language);
      return (row.rebuilds ? this.copy().rebuild : this.copy().remove) + ' ' + item.name + '\n' + item.description;
    });
    lines.push(categoryCopy('threads', language).description);
    const cancel = (): void => {
      if (this.model.confirmation === plan) this.model.cancel();
    };
    this.getUIContext().showAlertDialog({
      title: this.copy().confirm,
      message: lines.join('\n\n'),
      cancel,
      primaryButton: { value: hostAdminStrings(language).cancel, action: cancel },
      secondaryButton: {
        value: this.copy().clean,
        action: (): void => {
          if (this.model.confirmation === plan) void this.model.clean();
        },
      },
    });
  }

  @Builder
  private Breakdown() {
    Column({ space: 10 }) {
      Row() {
        Text(this.copy().used).fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink2).layoutWeight(1);
        Text(formatDiskBytes(this.data().scan?.totalBytes ?? 0))
          .fontSize(scaledFont(23, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
      }.width('100%');
      if ((this.data().scan?.totalBytes ?? 0) > 0) {
        Row() {
          ForEach(this.data().scan?.categories ?? [], (row: StorageCategory) => {
            if (row.bytes > 0) {
              Column().height(9).layoutWeight(row.bytes / (this.data().scan?.totalBytes ?? 1))
                .backgroundColor(this.tint(row.id));
            }
          }, (row: StorageCategory): string => row.id + '/' + row.bytes);
        }.width('100%').borderRadius(3).clip(true);
      }
      Text(this.copy().cleanable + ' · ' + formatDiskBytes(this.data().scan?.cleanableBytes ?? 0))
        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2).width('100%');
    }.width('100%').padding(16).backgroundColor(this.palette.card).borderRadius(14);

    Column({ space: 4 }) {
      ForEach(this.data().scan?.categories ?? [], (row: StorageCategory) => {
        Row({ space: 10 }) {
          Column().width(10).height(10).backgroundColor(this.tint(row.id));
          Column({ space: 4 }) {
            Text(categoryCopy(row.id, this.strings.language).name)
              .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
            if (row.id === 'threads') {
              Text(categoryCopy(row.id, this.strings.language).description)
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2);
            } else if (canClean(row) && row.rebuilds) {
              Text(this.copy().rebuild).fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.control);
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Text(formatDiskBytes(row.bytes)).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink2);
          if (this.data().selected.has(row.id)) {
            YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
          }
        }
        .width('100%').padding(14).borderRadius(12)
        .backgroundColor(this.data().selected.has(row.id) ? this.palette.controlTint : this.palette.card)
        .enabled(this.data().ready() && canClean(row))
        .onClick((): void => this.model.toggle(row.id));
      }, (row: StorageCategory): string => JSON.stringify(row));
    }.width('100%');

    Button(this.data().cleaning ? this.copy().cleaning : this.copy().clean)
      .width('100%').height(46).backgroundColor(this.palette.inkFill).fontColor(this.palette.onFill)
      .enabled(this.data().ready() && this.data().selected.size > 0)
      .onClick((): void => this.confirm());
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.copy().storage,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette, isDark: this.isDark, textStep: this.store.textSizeIndex, onBack: this.onBack,
      });
      Scroll() {
        Column({ space: 14 }) {
          if (IOS_PARITY_UI === true) {
            YuyuStorageArchive({ palette: this.palette, strings: this.strings, textSizeIndex: this.store.textSizeIndex,
              onOpen: () => this.onOpenArchived(this.hostId, this.projectPath) });
          }
          if (this.canImport()) {
            Row({ space: 12 }) {
              YuyuIcon({ icon: 'download', iconSize: 18, tint: this.palette.ink2 });
              Text(this.copy().imports).fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink).layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
            }.width('100%').padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .onClick((): void => this.onImport());
          }
          if (!this.data().online) {
            Text(hostAdminStrings(this.strings.language).offline).fontColor(this.palette.ink2);
          } else if (this.data().loading) {
            Text(this.copy().scanning).fontColor(this.palette.ink2);
          } else {
            if (this.data().loadFailed) {
              Text(this.copy().scanFailed).fontColor(this.palette.warning).width('100%');
            }
            if (this.data().cleanNotSent) {
              Text(this.copy().cleanNotSent).fontColor(this.palette.warning).width('100%');
            } else if (this.data().cleanFailed) {
              Text(this.copy().unconfirmed).fontColor(this.palette.warning).width('100%');
            }
            if (this.data().result !== undefined) {
              Text(this.copy().freed.replace('{size}', formatDiskBytes(this.data().result?.freedBytes ?? 0)))
                .fontColor(this.palette.ink).width('100%');
              ForEach(this.data().failures(), (item: StorageCleanItem) => {
                Text(categoryCopy(item.id, this.strings.language).name + ' · ' + (item.error || this.copy().itemFailed))
                  .fontColor(this.palette.dangerStrong).width('100%');
              }, (item: StorageCleanItem): string => JSON.stringify(item));
            }
            if (this.data().scan !== undefined) {
              this.Breakdown();
            }
            Button(hostAdminStrings(this.strings.language).refresh)
              .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
              .enabled(!this.data().cleaning).onClick((): void => { void this.model.refresh(); });
          }
        }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset });
      }.align(Alignment.Top).layoutWeight(1).scrollBar(BarState.Off);
    }.width('100%').height('100%').backgroundColor(this.palette.desk);
  }
}
