// The main window keeps its pages and editors mounted. Cover it synchronously while the
// window manager creates the modal child and whenever the app leaves the foreground.
import { ComponentContent, LevelOrder, window } from '@kit.ArkUI';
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
      this.setInput(locked);
    }
    if (locked) {
      this.open();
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

  private setInput(block: boolean): void {
    if (block) {
      const props = this.main.getWindowProperties();
      this.touchable = props.touchable;
      this.focusable = props.focusable;
    }
    void this.main.setWindowTouchable(!block && this.touchable).catch((): void => {
      hilog.warn(0, 'YuyuSecurity', 'Could not change main window touch input');
    });
    void this.main.setWindowFocusable(!block && this.focusable).catch((): void => {
      hilog.warn(0, 'YuyuSecurity', 'Could not change main window focus');
    });
  }

  private async open(): Promise<void> {
    if (this.opening || this.child !== undefined || this.retry !== -1) return;
    const generation = this.generation;
    this.opening = true;
    let child: window.Window | undefined;
    try {
      child = await this.stage.createSubWindowWithOptions('YuyuAppLock', {
        title: 'Yuyu Code', decorEnabled: false, isModal: true,
      });
      if (generation !== this.generation) return;
      await child.setFollowParentWindowLayoutEnabled(true);
      await child.setWindowLayoutFullScreen(true);
      await child.setUIContent('pages/AppLock');
      if (generation !== this.generation) return;
      await child.showWindow();
      if (generation !== this.generation) return;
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
