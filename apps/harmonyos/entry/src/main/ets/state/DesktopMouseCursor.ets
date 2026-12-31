import type { UIContext } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { pointer } from '@kit.InputKit';

// setPointerVisible affects every window in this process. Only change the
// desktop window's style, using the synchronous APIs to keep enter/leave ordered.
interface HiddenCursor {
  id: number;
  previous: pointer.PointerStyle;
}

const hidden = new Map<number, HiddenCursor>();
let clearPixel: image.PixelMap | undefined;

function transparentCursor(): image.PixelMap | undefined {
  if (!clearPixel) {
    clearPixel = image.createPixelMapSync(new ArrayBuffer(4), {
      size: { width: 1, height: 1 },
      pixelFormat: image.PixelMapFormat.RGBA_8888,
      alphaType: image.AlphaType.PREMUL,
    });
  }
  return clearPixel;
}

export class DesktopMouseCursor {
  private held?: HiddenCursor;

  // Layout and hot zone changes can reset custom cursor styles. Recheck
  // after these changes, without querying the input service on every move.
  update(context: UIContext, hide: boolean, force: boolean = false): boolean {
    let id: number | undefined = undefined;
    if (hide) {
      try { id = context.getWindowId(); } catch { /* The window detached. */ }
    }
    if (this.held && this.held.id !== id) this.restore();
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0) return false;
    const owner = hidden.get(id);
    if (!force && owner && this.held === owner) return true;
    try {
      let previous = pointer.getPointerStyleSync(id);
      if (previous === pointer.PointerStyle.DEVELOPER_DEFINED_ICON) {
        // The SDK cannot recover a third party's custom image.
        if (!owner) return false;
        previous = owner.previous;
      } else {
        hidden.delete(id);
        this.held = undefined;
        // Stylus laser styles cannot be set by the app.
        if (!Number.isInteger(previous) || previous === pointer.PointerStyle.LASER_CURSOR ||
          previous === pointer.PointerStyle.LASER_CURSOR_DOT || previous === pointer.PointerStyle.LASER_CURSOR_DOT_RED) {
          return false;
        }
        const pixel = transparentCursor();
        if (!pixel) return false;
        pointer.setCustomCursorSync(id, pixel, 0, 0);
      }
      // A replacement canvas may become active before the old one disappears.
      const next: HiddenCursor = { id, previous };
      hidden.set(id, next);
      this.held = next;
      return true;
    } catch {
      this.restore();
      return false;
    }
  }

  restore(): void {
    const held = this.held;
    this.held = undefined;
    if (!held || hidden.get(held.id) !== held) return;
    hidden.delete(held.id);
    try {
      // Do not overwrite a newer style chosen by a toolbar or text field.
      if (pointer.getPointerStyleSync(held.id) !== pointer.PointerStyle.DEVELOPER_DEFINED_ICON) return;
    } catch { /* Still attempt to restore the recorded style. */ }
    try {
      pointer.setPointerStyleSync(held.id, held.previous);
    } catch {
      try { pointer.setPointerStyleSync(held.id, pointer.PointerStyle.DEFAULT); } catch { /* Window closed. */ }
    }
  }
}
