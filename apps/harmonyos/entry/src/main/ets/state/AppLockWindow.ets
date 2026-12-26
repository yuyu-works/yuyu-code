// The main window keeps its pages and editors mounted. Cover it synchronously while the
// window manager creates the modal child and whenever the app leaves the foreground.
import { ComponentContent, LevelOrder, window } from '@kit.ArkUI';
import type { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { lockBackdrop } from '../components/LockBackdrop';

export class AppLockWindow {
  private readonly main: window.Window;
  private readonly stage: window.WindowStage;
  private backdrop?: ComponentContent<Object>;
  private child?: window.Window;
  private locked: boolean = false;
  private opening: boolean = false;
  private retry: number = -1;
  private retryDelay: number = 250;
  private generation: number = 0;
  private savedInput: boolean = false;
  private touchable: boolean = true;
  private focusable: boolean = true;

  constructor(main: window.Window, stage: window.WindowStage) {
    this.main = main;
    this.stage = stage;
  }

  update(locked: boolean, inactive: boolean): void {
    this.cover(locked || inactive);
    if (locked !== this.locked) {
      this.locked = locked;
      this.generation++;
      if (locked) this.prepareMainWindow();
      void this.setInput(true);
      void this.setInput(false);
    }
    if (locked) {
      void this.open();
    } else {
      clearTimeout(this.retry);
      this.retry = -1;
      this.retryDelay = 250;
      const child = this.child;
      this.child = undefined;
      if (child !== undefined) void this.close(child);
    }
  }

  private cover(needed: boolean): void {
    if (needed === (this.backdrop !== undefined)) return;
    try {
      const context = this.main.getUIContext();
      const manager = context.getOverlayManager();
      if (needed) {
        const content = new ComponentContent<Object>(context, wrapBuilder(lockBackdrop));
        manager.addComponentContentWithOrder(content, LevelOrder.clamp(100000));
        this.backdrop = content;
      } else if (this.backdrop !== undefined) {
        manager.removeComponentContent(this.backdrop);
        this.backdrop.dispose();
        this.backdrop = undefined;
      }
    } catch {
      // The page may still be loading. Try again when it is ready.
      hilog.warn(0, 'YuyuSecurity', 'App lock backdrop unavailable');
    }
  }

  private prepareMainWindow(): void {
    try {
      this.main.getUIContext().getContextMenuController().close();
    } catch {
      // The UI context may still be loading.
    }
    if (this.savedInput) return;
    this.savedInput = true;
    try {
      const props = this.main.getWindowProperties();
      this.touchable = props.touchable;
      this.focusable = props.focusable;
    } catch {
      // A new main window accepts both by default.
    }
  }

  private async setInput(touch: boolean): Promise<void> {
    const generation = this.generation;
    try {
      if (touch) {
        await this.main.setWindowTouchable(!this.locked && this.touchable);
      } else {
        await this.main.setWindowFocusable(!this.locked && this.focusable);
      }
    } catch {
      hilog.warn(0, 'YuyuSecurity', 'Could not change main window input');
    }
    // The window service may finish a previous transition last.
    if (generation !== this.generation) void this.setInput(touch);
  }

  private async open(): Promise<void> {
    if (this.opening || this.child !== undefined || this.retry !== -1) return;
    const generation = this.generation;
    this.opening = true;
    let child: window.Window | undefined;
    try {
      const options: window.SubWindowOptions = {
        title: 'Yuyu Code', decorEnabled: false, isModal: true,
        modalityType: window.ModalityType.APPLICATION_MODALITY,
      };
      try {
        child = await this.stage.createSubWindowWithOptions('YuyuAppLock', options);
      } catch (err) {
        // Application modality is only available in freeform mode.
        if ((err as BusinessError).code !== 801 || generation !== this.generation) throw err as BusinessError;
        options.modalityType = window.ModalityType.WINDOW_MODALITY;
        child = await this.stage.createSubWindowWithOptions('YuyuAppLock', options);
      }
      if (generation !== this.generation) return;
      await child.setFollowParentWindowLayoutEnabled(true);
      await child.setWindowLayoutFullScreen(true);
      await child.setUIContent('pages/AppLock');
      if (generation !== this.generation) return;
      const current = child;
      let destroyed = false;
      current.on('windowEvent', (event: window.WindowEventType): void => {
        if (event !== window.WindowEventType.WINDOW_DESTROYED) return;
        destroyed = true;
        if (this.child !== current) return;
        this.child = undefined;
        if (this.locked) void this.open();
      });
      await child.showWindow();
      if (destroyed || generation !== this.generation) return;
      this.child = child;
      this.retryDelay = 250;
    } catch {
      // Keep the main window covered and its input disabled during recovery.
      hilog.warn(0, 'YuyuSecurity', 'Retrying app lock window');
    } finally {
      if (child !== undefined && child !== this.child) await this.close(child);
      this.opening = false;
      if (this.locked && this.child === undefined) {
        this.retry = setTimeout((): void => {
          this.retry = -1;
          if (this.locked) void this.open();
        }, this.retryDelay);
        this.retryDelay = Math.min(4000, this.retryDelay * 2);
      }
    }
  }

  private async close(child: window.Window): Promise<void> {
    try {
      await child.destroyWindow();
    } catch {
      // The stage may already have disposed of its children.
    }
  }
}
