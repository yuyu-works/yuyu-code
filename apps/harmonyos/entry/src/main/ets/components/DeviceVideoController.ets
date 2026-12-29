// Each XComponent owns its surface. A replacement cannot inherit the previous decoder.
export class DeviceVideoController extends XComponentController {
  surfaceId: string = '';
  changed?: () => void;

  onSurfaceCreated(surfaceId: string): void {
    this.surfaceId = surfaceId;
    this.changed?.();
  }

  onSurfaceDestroyed(surfaceId: string): void {
    if (surfaceId !== this.surfaceId) return;
    this.surfaceId = '';
    this.changed?.();
  }
}
