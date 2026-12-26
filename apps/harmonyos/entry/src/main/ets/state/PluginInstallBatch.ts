import type { HostSummary, InstalledYuyuPlugin, InspectedPluginPlan } from '../../../../../yuyu_kit/src/main/ets/index';
import { HostResponseError } from '../../../../../yuyu_kit/src/main/ets/index';
import { marketControls } from '../yuyu/YuyuMarketText';
import { marketHostGuard } from './MarketTargets';
import { HostCallError } from './HostSessions';

type RemoteSource = 'github' | 'kettu';

interface PluginComputers {
  hosts: HostSummary[];
  hostWriteGuard(id: string): () => boolean;
  refreshHostPlugins(hostId: string, requireFresh?: boolean): Promise<InstalledYuyuPlugin[]>;
  inspectPluginSource(hostId: string, kind: RemoteSource, value: string): Promise<InspectedPluginPlan | null>;
  verifyPluginBatch(hostIds: string[]): Promise<((hostId: string) => boolean) | undefined>;
  installInspectedPlugin(hostId: string, token: string, current: () => boolean,
    verified?: (hostId: string) => boolean): Promise<void>;
  discardInspectedPlugin(hostId: string, token: string): Promise<void>;
}

export interface PluginTarget {
  id: string;
  name: string;
  selected: boolean;
  status: string;
  installedVersion?: string;
}

export async function replacementVersion(store: PluginComputers, host: string, id: string | null): Promise<string> {
  if (!id) return '';
  try {
    const list = await store.refreshHostPlugins(host, true);
    return list.find((p: InstalledYuyuPlugin): boolean => p.id === id)?.contents.version?.trim() ?? '';
  } catch {
    return '';
  }
}

export function pendingTargets(targets: PluginTarget[]): boolean {
  return targets[0]?.selected === true && targets.some((t: PluginTarget): boolean =>
    t.selected && t.status !== 'done' && t.status !== 'unconfirmed');
}

export function needsInstallCheck(targets: PluginTarget[]): boolean {
  return targets.some((t: PluginTarget): boolean => t.status === 'unconfirmed');
}

export function pluginInstallLabel(targets: PluginTarget[], language: string, install: string, installed: string): string {
  const copy = marketControls(language);
  if (needsInstallCheck(targets)) return copy.installCheck;
  if (!targets.length) return install;
  if (!targets[0].selected) return copy.selectComputer;
  if (targets[0].status === 'done' && !pendingTargets(targets)) return installed;
  return targets.some((t: PluginTarget): boolean => t.selected && t.status.length > 0) ? copy.installRetry : install;
}

/** A single consent, scoped to the computer whose inspection the person saw. */
export class PluginInstallBatch {
  targets: PluginTarget[] = [];
  private guards: Map<string, () => boolean> = new Map();
  private primaryPlan: InspectedPluginPlan | null = null;
  private unused: string = '';
  private previous: InstalledYuyuPlugin | undefined;
  private cancelled: boolean = false;
  private busy: boolean = false;
  private store: PluginComputers;
  private primary: string;
  private kind: RemoteSource;
  private value: string;

  constructor(store: PluginComputers, primary: string, kind: RemoteSource, value: string) {
    this.store = store;
    this.primary = primary;
    this.kind = kind;
    this.value = value;
  }

  private online(id: string): boolean {
    return this.guards.get(id)?.() === true;
  }

  private matches(plan: InspectedPluginPlan): boolean {
    return plan.sourceKind === this.kind && plan.sourceValue === this.value;
  }

  private async installed(id: string): Promise<boolean> {
    const list = await this.store.refreshHostPlugins(id);
    return list.some((plugin: InstalledYuyuPlugin): boolean => plugin.source.kind === this.kind &&
      (this.kind === 'github' ? plugin.source.url : plugin.source.id) === this.value);
  }

  async prepare(): Promise<InspectedPluginPlan | null> {
    for (const host of this.store.hosts) this.guards.set(host.id, marketHostGuard(this.store, host.id));
    if (!this.online(this.primary)) return null;
    const plan = await this.store.inspectPluginSource(this.primary, this.kind, this.value);
    if (!plan) return null;
    if (this.cancelled || !this.online(this.primary) || (plan.sourceKind && !this.matches(plan))) {
      this.release(this.primary, plan.token);
      return null;
    }
    this.primaryPlan = plan;
    this.unused = plan.token;
    const origin = this.store.hosts.find((h: HostSummary): boolean => h.id === this.primary);
    const version = await replacementVersion(this.store, this.primary, plan.replaces);
    if (this.cancelled) return null;
    this.targets = [{ id: this.primary, name: origin?.name ?? this.primary, selected: !plan.replaces,
      status: '', installedVersion: version }];
    if (plan.consent && !plan.blocked && this.matches(plan)) {
      const others = this.store.hosts.filter((h: HostSummary): boolean => h.id !== this.primary && this.online(h.id));
      const eligible = await Promise.all(others.map(async (h: HostSummary): Promise<boolean> =>
        !await this.installed(h.id).catch((): boolean => true)));
      if (this.cancelled) return null;
      others.forEach((h: HostSummary, index: number): void => {
        if (eligible[index] && this.online(h.id)) {
          this.targets.push({ id: h.id, name: h.name, selected: false, status: '' });
        }
      });
    }
    return plan;
  }

  toggle(id: string): void {
    if (this.busy || this.cancelled || !this.online(id) || (id === this.primary && !this.primaryPlan?.replaces)) return;
    const target = this.targets.find((t: PluginTarget): boolean => t.id === id);
    if (target && target.status !== 'done' && target.status !== 'unconfirmed') target.selected = !target.selected;
  }

  private release(id: string, token: string): void {
    if (!this.online(id)) return;
    void this.store.discardInspectedPlugin(id, token).catch((): void => {});
  }

  cancel(): void {
    this.cancelled = true;
    if (this.unused) this.release(this.primary, this.unused);
    this.unused = '';
  }

  async submit(accepted: InspectedPluginPlan, changed: () => void = () => {}): Promise<void> {
    if (this.cancelled || this.busy || !this.primaryPlan || !this.targets[0]?.selected ||
      this.primaryPlan.blocked || this.primaryPlan.token !== accepted.token ||
      this.primaryPlan.consent !== accepted.consent || this.primaryPlan.replaces !== accepted.replaces) return;
    this.busy = true;
    // A status check is read-only. Even a confirmed absence needs a second, explicit retry.
    const checking = needsInstallCheck(this.targets);
    const targets = this.targets.filter((t: PluginTarget): boolean =>
      checking ? t.status === 'unconfirmed' : t.selected && t.status !== 'done');
    try {
      const ready = targets.filter((target: PluginTarget): boolean => {
        if (this.online(target.id)) return true;
        if (!checking) target.status = 'offline';
        changed();
        return false;
      });
      const token = accepted.token;
      const consent = accepted.consent;
      const replaces = accepted.replaces;
      const current = (): boolean => !this.cancelled && this.primaryPlan?.token === token &&
        !this.primaryPlan.blocked && this.primaryPlan.consent === consent && this.primaryPlan.replaces === replaces;
      const verified = checking || !ready.length ? undefined : await this.store.verifyPluginBatch(ready.map(target => target.id));
      for (const target of ready) {
        if (!current() || (verified && !verified(target.id))) break;
        if (!this.online(target.id)) {
          if (!checking) target.status = 'offline';
          changed();
          break;
        }
        target.status = 'checking';
        changed();
        let result = checking ? 'unconfirmed' : await this.installOne(target, accepted, current, verified);
        if (result === 'unconfirmed' && !this.cancelled) {
          target.status = result;
          changed();
          result = await this.checkInstallation(target.id, accepted);
        }
        if (!this.cancelled) {
          target.status = result;
          changed();
        }
        if (!this.online(target.id)) break;
      }
    } finally {
      this.busy = false;
    }
  }

  private async checkInstallation(id: string, accepted: InspectedPluginPlan): Promise<string> {
    if (!this.online(id)) return 'unconfirmed';
    try {
      const list = await this.store.refreshHostPlugins(id, true);
      const replaced = id === this.primary ? accepted.replaces : null;
      const plugin = list.find((p: InstalledYuyuPlugin): boolean => p.source.kind === this.kind &&
        (this.kind === 'github' ? p.source.url : p.source.id) === this.value);
      if (!plugin) {
        return list.some((p: InstalledYuyuPlugin): boolean => p.id === replaced) ? 'unconfirmed' : 'failed';
      }
      if (accepted.version !== null && plugin.contents.version !== accepted.version) return 'unconfirmed';
      // A replacement keeps its id and can even have the same version as the old copy.
      if (replaced && (plugin.id !== replaced || (this.previous !== undefined &&
        plugin.updatedAt <= this.previous.updatedAt && plugin.revision === this.previous.revision))) return 'unconfirmed';
      return 'done';
    } catch {
      return 'unconfirmed';
    }
  }

  private async installOne(target: PluginTarget, accepted: InspectedPluginPlan, current: () => boolean,
    verified?: (hostId: string) => boolean): Promise<string> {
    const id = target.id;
    const primary = id === this.primary;
    let token = primary ? this.unused : '';
    if (primary) this.unused = '';
    let submitted = false;
    try {
      if (!this.online(id)) return 'offline';
      if (!token) {
        if (!primary && await this.installed(id)) return 'replaces';
        if (this.cancelled || !target.selected || !this.online(id)) return 'offline';
        const own = await this.store.inspectPluginSource(id, this.kind, this.value);
        if (!own) return 'failed';
        token = own.token;
        if (own.blocked) return 'blocked';
        if (own.replaces !== (primary ? accepted.replaces : null)) return 'replaces';
        if (!accepted.consent || own.consent !== accepted.consent || !this.matches(own)) return 'changed';
      }
      if (this.cancelled || !target.selected || !this.online(id)) return 'offline';
      if (primary && accepted.replaces) {
        const list = await this.store.refreshHostPlugins(id, true);
        this.previous = list.find((p: InstalledYuyuPlugin): boolean => p.id === accepted.replaces);
        if (this.cancelled || !target.selected || !this.online(id)) return 'offline';
      }
      if (!current() || (verified && !verified(id))) return 'changed';
      submitted = true;
      // The store refreshes this computer's plugins after a successful install.
      await this.store.installInspectedPlugin(id, token,
        (): boolean => current() && target.selected && this.online(id), verified);
      token = '';
      return 'done';
    } catch (err) {
      if (submitted && !(err instanceof HostCallError) && (err instanceof HostResponseError ||
        !this.online(id) ||
        (err instanceof Error && ['Request cancelled', 'Request timed out', 'host_restarted', 'offline'].includes(err.message)))) {
        return 'unconfirmed';
      }
      if (!this.online(id) || (err instanceof Error && err.message === 'offline')) return 'offline';
      return err instanceof HostCallError && err.code === 'forbidden' ? 'denied' : 'failed';
    } finally {
      if (token && (!verified || verified(id))) this.release(id, token);
    }
  }
}
