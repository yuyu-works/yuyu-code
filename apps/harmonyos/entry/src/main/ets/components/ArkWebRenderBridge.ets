// Shared WebMessagePort RPC bridge for sandboxed ArkWeb renderers (`render/render.html`).
// HarmonyOS `WebviewController.runJavaScript` does not await JS Promises and serializes pending
// Promises as `"null"`. This bridge establishes a dedicated `WebMessagePort` pair on `onPageEnd`
// and correlates async KaTeX, Mermaid, SVG, and paint-sync completions by request ID.

import { webview } from '@kit.ArkWeb';
import { decodeRenderBridgeOutcome } from '@yuyu/kit';
import type { RenderBridgeOutcome } from '@yuyu/kit';

const RENDER_PORT_HANDSHAKE = '__kettu_render_port__';
const PORT_READY_TIMEOUT_MS = 3000;
const DEFAULT_CALL_TIMEOUT_MS = 5000;

interface RenderPortRequest {
  id: number;
  cmd: string;
  tex?: string;
  display?: boolean;
  color?: string;
  fontSize?: number;
  sentinel?: string;
  code?: string;
  variables?: Record<string, string>;
  minWidth?: number;
  minHeight?: number;
}

interface PendingPortCall {
  resolve: (outcome: RenderBridgeOutcome) => void;
  timer: number;
}

interface ReadyWaiter {
  resolve: (ready: boolean) => void;
  timer: number;
}

export class ArkWebRenderBridge {
  private hostPort: webview.WebMessagePort | null = null;
  private portReady: boolean = false;
  private disposed: boolean = false;
  private nextId: number = 1;
  private pending: Map<number, PendingPortCall> = new Map<number, PendingPortCall>();
  private readyWaiters: ReadyWaiter[] = [];

  attach(controller: webview.WebviewController): void {
    this.disposed = false;
    this.closeCurrentPort('Renderer page reloaded');
    try {
      const ports = controller.createWebMessagePorts();
      if (ports.length < 2) {
        return;
      }
      const host = ports[0];
      this.hostPort = host;
      host.onMessageEvent((msg: webview.WebMessage): void => {
        if (typeof msg === 'string') {
          this.handleMessage(msg);
        }
      });
      controller.postMessage(RENDER_PORT_HANDSHAKE, [ports[1]], '*');
    } catch {
      this.closeCurrentPort('Failed to create ArkWeb message ports');
    }
  }

  dispose(): void {
    this.disposed = true;
    this.closeCurrentPort('Renderer disposed');
  }

  async renderMath(tex: string, display: boolean, color: string, fontSize: number): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'math',
      tex,
      display,
      color,
      fontSize,
    };
    return this.sendRequest(req, DEFAULT_CALL_TIMEOUT_MS);
  }

  async renderInlineMath(
    tex: string,
    color: string,
    fontSize: number,
    sentinel?: string,
  ): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'inlineMath',
      tex,
      color,
      fontSize,
      sentinel,
    };
    return this.sendRequest(req, DEFAULT_CALL_TIMEOUT_MS);
  }

  async renderDisplayMath(
    tex: string,
    color: string,
    fontSize: number,
    sentinel?: string,
  ): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'displayMath',
      tex,
      color,
      fontSize,
      sentinel,
    };
    return this.sendRequest(req, DEFAULT_CALL_TIMEOUT_MS);
  }

  async renderMermaid(code: string, variables: Record<string, string>): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'mermaid',
      code,
      variables,
    };
    return this.sendRequest(req, 8000);
  }

  async renderSvg(code: string): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'svg',
      code,
    };
    return this.sendRequest(req, DEFAULT_CALL_TIMEOUT_MS);
  }

  async waitForPaint(minWidth: number, minHeight: number): Promise<RenderBridgeOutcome> {
    const req: RenderPortRequest = {
      id: this.allocateId(),
      cmd: 'waitForPaint',
      minWidth,
      minHeight,
    };
    return this.sendRequest(req, 1500);
  }

  private allocateId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  private waitUntilReady(): Promise<boolean> {
    if (this.disposed) {
      return Promise.resolve(false);
    }
    if (this.portReady && this.hostPort !== null) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve: (ready: boolean) => void): void => {
      const waiter: ReadyWaiter = {
        resolve,
        timer: -1,
      };
      waiter.timer = setTimeout((): void => {
        const idx = this.readyWaiters.indexOf(waiter);
        if (idx >= 0) {
          this.readyWaiters.splice(idx, 1);
        }
        resolve(false);
      }, PORT_READY_TIMEOUT_MS);
      this.readyWaiters.push(waiter);
    });
  }

  private async sendRequest(req: RenderPortRequest, timeoutMs: number): Promise<RenderBridgeOutcome> {
    const ready = await this.waitUntilReady();
    if (!ready || this.disposed || this.hostPort === null) {
      return { ok: false, message: 'Renderer message port not ready', start: -1 };
    }
    const port = this.hostPort;
    return new Promise<RenderBridgeOutcome>((resolve: (outcome: RenderBridgeOutcome) => void): void => {
      const timer = setTimeout((): void => {
        if (this.pending.delete(req.id)) {
          resolve({ ok: false, message: 'Renderer timed out', start: -1 });
        }
      }, timeoutMs);
      this.pending.set(req.id, { resolve, timer });
      try {
        port.postMessageEvent(JSON.stringify(req));
      } catch (err) {
        if (this.pending.delete(req.id)) {
          clearTimeout(timer);
          const msg = err instanceof Error ? err.message : String(err);
          resolve({ ok: false, message: msg, start: -1 });
        }
      }
    });
  }

  private handleMessage(rawJson: string): void {
    let parsed: Object;
    try {
      parsed = JSON.parse(rawJson) as Object;
    } catch {
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }
    const envelope = parsed as Record<string, Object>;
    const msgType = typeof envelope['type'] === 'string' ? (envelope['type'] as string) : '';
    if (msgType === 'port_ready') {
      this.portReady = true;
      const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
      for (let i = 0; i < waiters.length; i++) {
        clearTimeout(waiters[i].timer);
        waiters[i].resolve(true);
      }
      return;
    }
    if (msgType === 'rpc_result' && typeof envelope['id'] === 'number') {
      const id = envelope['id'] as number;
      const entry = this.pending.get(id);
      if (entry === undefined) {
        return;
      }
      this.pending.delete(id);
      clearTimeout(entry.timer);
      const rawResult = envelope['result'];
      const serialized = rawResult !== undefined ? JSON.stringify(rawResult) : '';
      entry.resolve(decodeRenderBridgeOutcome(serialized));
    }
  }

  private closeCurrentPort(reason: string): void {
    this.portReady = false;
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (let i = 0; i < waiters.length; i++) {
      clearTimeout(waiters[i].timer);
      waiters[i].resolve(false);
    }
    const pendingEntries = Array.from(this.pending.values());
    this.pending.clear();
    for (let i = 0; i < pendingEntries.length; i++) {
      clearTimeout(pendingEntries[i].timer);
      pendingEntries[i].resolve({ ok: false, message: reason, start: -1 });
    }
    if (this.hostPort !== null) {
      try {
        this.hostPort.close();
      } catch {
        // Ignore already-closed WebMessagePort errors.
      }
      this.hostPort = null;
    }
  }
}
