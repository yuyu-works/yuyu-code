import { inputDevice } from '@kit.InputKit';

interface Port {
  removed?: boolean;
  virtual?: boolean;
}

// Each foreground visit gets its own subscription. An add or remove takes
// precedence over an older device list, even if the OS reuses the same ID.
export class DesktopMouseDevices {
  private readonly changed: (connected: boolean, removed: boolean) => void;
  private readonly ports = new Map<number, Port>();
  private readonly pointers = new Set<number>();
  private last?: number;
  private active = false;
  private visit = 0;
  private listener?: (event: inputDevice.DeviceListener) => void;

  constructor(changed: (connected: boolean, removed: boolean) => void) {
    this.changed = changed;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    const visit = ++this.visit;
    if (!canIUse('SystemCapability.MultimodalInput.Input.InputDevice')) return;
    const listener = (event: inputDevice.DeviceListener): void => {
      if (!this.active || visit !== this.visit) return;
      if (event.type === 'remove') this.remove(event.deviceId);
      else if (event.type === 'add') void this.inspect(event.deviceId);
    };
    try {
      inputDevice.on('change', listener);
      this.listener = listener;
    } catch { /* Enumeration may still be available. */ }
    void this.scan(visit);
  }

  private async scan(visit: number): Promise<void> {
    try {
      const ids = await inputDevice.getDeviceList();
      if (!this.active || visit !== this.visit) return;
      for (const id of ids) {
        if (!this.ports.has(id)) void this.inspect(id);
      }
    } catch { /* Keep listening for hot-plug and canvas events. */ }
  }

  private async inspect(id: number): Promise<void> {
    const port: Port = {};
    this.ports.set(id, port);
    try {
      const device = await inputDevice.getDeviceInfo(id);
      if (this.ports.get(id) !== port) return;
      port.virtual = device.isVirtual;
      if (port.virtual) {
        // An event may have arrived before the device was identified.
        if (this.pointers.delete(id) && !this.pointers.size) this.changed(false, false);
      } else if (device.sources.includes('mouse') || device.sources.includes('touchpad')) {
        this.add(id);
      }
    } catch { /* One unsupported device must not hide the others. */ }
  }

  private add(id: number): void {
    const first = !this.pointers.size;
    if (id >= 0) this.pointers.delete(-1);
    this.pointers.add(id);
    if (first) this.changed(true, false);
  }

  // A real mouse event can precede enumeration or be the only evidence on a
  // restricted device. An anonymous event never counts as a second mouse.
  detected(id: number): void {
    const port = this.ports.get(id);
    if (!this.active || port?.removed) return;
    this.last = id >= 0 ? id : undefined;
    if (port?.virtual) return;
    if (this.last !== undefined) this.add(id);
    else if (!this.pointers.size) this.add(-1);
  }

  private remove(id: number): void {
    this.ports.set(id, { removed: true });
    if (!this.pointers.delete(id) && !this.pointers.delete(-1) && this.last !== id) return;
    // Unplugging a spare device must not interrupt a drag with the other one.
    if (this.pointers.size && this.last !== undefined && this.last !== id) return;
    this.last = undefined;
    this.changed(this.pointers.size !== 0, true);
  }

  stop(): void {
    this.active = false;
    if (this.listener) {
      try { inputDevice.off('change', this.listener); } catch { /* Already detached. */ }
      this.listener = undefined;
    }
    this.ports.clear();
    this.last = undefined;
    if (this.pointers.size) {
      this.pointers.clear();
      this.changed(false, false);
    }
  }
}
