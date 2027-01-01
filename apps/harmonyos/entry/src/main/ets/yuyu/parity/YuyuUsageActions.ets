import { usageLogAlias } from './UsageNames';
import { common } from '@kit.AbilityKit';
import { showAppToast } from '../../components/ToastOverlay';
import type { UsageFile } from '../../components/UsageExport';
import { shareUsage } from '../../components/UsageShare';
import type { AppStore } from '../../state/AppStore';
import { HostCallError, HostRequestNotStarted, isUnsentHostRequest } from '../../state/HostSessions';
import type { UsageFeed } from '../../state/UsageFeed';
import { reportedPlans } from '../../state/UsageLimitsFeed';
import type { UsageLimitsFeed } from '../../state/UsageLimitsFeed';
import { usageLimitsSpendable } from '../../state/UsageLimitsModel';
import type { UsageLimitsCard, UsageLimitsCards, UsageLimitsHost } from '../../state/UsageLimitsModel';
import { parseUsageStatus } from '../../state/UsageProtocol';
import type { UsageHostState, UsageLogStatus, UsageStatus } from '../../state/UsageTypes';
import type { ThemePalette } from '../../theme/Palette';
import { scaledFont } from '../../theme/Typography';
import { isUnknownMethodError } from '../YuyuServerCopy';
import type { UsageInput } from './YuyuUsageModel';
import { usageWords } from './YuyuUsageText';
import type { UsageWords } from './YuyuUsageText';

// Keep the identity behind the confirmation. Read the rows again when the user confirms.
export interface UsageTarget {
  id: number;
  hostId: string;
  hostName: string;
  canWrite: () => boolean;
  kind: 'reset' | 'logs' | 'clear';
  account: string;
  agentId: string;
  since: number | null;
}

export function resetCard(target: UsageTarget, limits: UsageLimitsCards, credit?: string): UsageLimitsCard | undefined {
  return limits.cards.find(card => {
    const resets = card.resets;
    return card.key === target.account && resets?.hostId === target.hostId && resets.agentId === target.agentId &&
      resets.connected && usageLimitsSpendable(resets) && (credit === undefined ||
        resets.each?.some(item => item.id === credit && (item.until ?? Infinity) > Date.now()) === true);
  });
}

export interface UsageLogChoice {
  agentId: string;
  name: string;
  identity: string;
}

function logIdentity(log: UsageLogStatus): string {
  // A rescan can update syncedAt without changing the history selected for replacement.
  return JSON.stringify([log.agentId, log.locations.slice().sort(), log.first, log.last, log.rows]);
}

function logAvailable(status: UsageStatus | null | undefined, identity: string): boolean {
  return !!status && status.fromComputer && !status.unavailable && status.scanning === null &&
    status.logs.some(log => !!log.agentId && log.found === true && logIdentity(log) === identity);
}

export function recordAvailable(target: UsageTarget, status: UsageStatus | null, identity?: string): boolean {
  if (!status || status.unavailable) return false;
  if (target.kind === 'clear') return status.recordSince !== null && target.since === status.recordSince;
  // A previously discovered log can still be listed when the computer no longer reads it.
  if (identity === undefined) return status.fromComputer && status.logs.length > 0;
  return logAvailable(status, identity);
}

export function recordHost(target: UsageTarget, input: UsageInput | null): UsageHostState | undefined {
  return input?.usage?.hosts.find(host => host.id === target.hostId && host.online && !host.error &&
    !input.unsupported?.includes(host.id) && recordAvailable(target, host.status));
}

// A silent link must release the confirmation. Cancel through HostSessions so an expired
// request also leaves the transport queue and a late reply cannot complete a second attempt.
export async function usageRequest(store: AppStore, hostId: string, method: string, params: Object | null,
  valid: () => boolean, onStart?: (cancel: () => void) => void, mode?: 'noReplay'): Promise<Object | null> {
  let timer: number | undefined;
  try {
    return await store.requestHost(hostId, method, params, (cancel: () => void): void => {
      onStart?.(cancel);
      if (mode === 'noReplay' || method === 'agents.list' || method === 'agents.refreshLimits' || method === 'usage.status') {
        const ms = method === 'usage.reimport' ? 300000 : method === 'usage.status' ? 30000 : 120000;
        timer = setTimeout(cancel, ms);
      }
    }, valid, mode);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function spendConfirmedReset(store: AppStore, feed: UsageLimitsFeed, target: UsageTarget,
  credit: string, request: string, valid: () => boolean): Promise<string> {
  if (!valid()) return 'no_credit';
  const id = target.hostId;
  let plans: UsageLimitsCards;
  try {
    plans = reportedPlans(id, await usageRequest(store, id, 'agents.list', null, valid));
  } catch (error) {
    return isUnknownMethodError(error) ? 'unsupported' : 'not_sent';
  }
  const current = resetCard(target, plans, credit);
  if (!valid() || !current) return 'no_credit';
  // A failed reading can carry the last known credits alongside the error.
  if (current.resets?.error) return 'not_sent';
  return store.spendUsageReset(id, target.agentId, credit, request, feed);
}

export async function checkUsageRecord(store: AppStore, feed: UsageFeed, target: UsageTarget, identity: string,
  valid: () => boolean, onStart?: (cancel: () => void) => void): Promise<boolean> {
  if (!valid()) return false;
  const status = parseUsageStatus(await usageRequest(store, target.hostId, 'usage.status', null, valid, onStart));
  if (!valid()) return false;
  if (target.kind === 'logs' && !status.fromComputer) feed.statusChanged(target.hostId, status);
  return recordAvailable(target, status, identity);
}

export function usageDidNotRun(error: Error): boolean {
  if (error instanceof HostRequestNotStarted || isUnsentHostRequest(error)) return true;
  // A scan can report an internal error after it has already replaced part of the history.
  return error instanceof HostCallError && ['busy', 'forbidden', 'restricted', 'invalid_params', 'permission_denied'].includes(error.code);
}

export function recordFailure(words: UsageWords, clear: boolean, sent: boolean, error: Error): string {
  if (isUnknownMethodError(error)) return words.unsupported;
  const uncertain = sent && !usageDidNotRun(error);
  if (clear) return uncertain ? words.clearUnknown : words.clearFailed;
  return uncertain ? words.importUnknown : words.importFailed;
}

export async function exportUsageFile(context: common.UIAbilityContext, file: UsageFile, words: UsageWords,
  current: () => boolean): Promise<void> {
  try {
    if (!await shareUsage(context, file) && current()) showAppToast(words.notShared);
  } catch {
    if (current()) showAppToast(words.exportFailed);
  }
}

@Component
export struct UsageRecordsSheet {
  @Prop host: UsageHostState | null = null;
  @Prop hostName: string;
  @Prop limitHosts: UsageLimitsHost[];
  @Prop clear: boolean;
  @Prop language: string;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;
  @Prop busy: boolean;
  @Prop logRevision: number = 0;
  @State private choice: UsageLogChoice | null = null;
  onConfirm: (choice: UsageLogChoice | null, revision: number) => void = () => {};
  onClose: () => void = () => {};

  private words(): UsageWords { return usageWords(this.language); }

  @StorageProp('usageHideAccountNames') hidden: boolean = false;

  private name(id: string): string {
    if (this.hidden) return usageLogAlias(this.host?.id ?? '', id);
    return this.limitHosts.find(item => item.id === this.host?.id)?.agents.find(item => item.id === id)?.name ?? id;
  }

  private detail(log: UsageLogStatus): string {
    if (log.error !== null) return log.error;
    if (log.found === null) return this.words().notRead;
    return log.found ? this.words().requests(log.rows) : this.words().noLogs;
  }

  private choose(log: UsageLogStatus): void {
    const identity = logIdentity(log);
    if (this.busy || this.choice || !logAvailable(this.host?.status, identity)) return;
    this.choice = { agentId: log.agentId, name: this.name(log.agentId), identity };
  }

  private canConfirm(): boolean {
    return this.clear || (this.choice !== null && logAvailable(this.host?.status, this.choice.identity));
  }

  private confirmationTap(confirm: boolean): () => void {
    // A queued tap belongs to the choice and the reading that rendered the button.
    const choice = this.choice;
    const revision = this.logRevision;
    return (): void => {
      if (this.busy || this.choice !== choice) return;
      if (confirm) {
        if (this.canConfirm()) this.onConfirm(choice, revision);
      } else if (this.clear) this.onClose();
      else this.choice = null;
    };
  }

  @Builder
  private Confirmation() {
    Column({ space: 12 }) {
      Text(this.clear ? this.words().confirmClear(this.hostName) :
        this.words().confirmImport(this.choice ? this.name(this.choice.agentId) : '', this.hostName))
        .fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.clear ? this.palette.danger : this.palette.ink2);
      if (!this.busy && !this.canConfirm()) {
        Text(this.words().changed).fontSize(scaledFont(13, this.textSizeIndex)).fontColor(this.palette.ink2);
      }
      Row({ space: 10 }) {
        Button(this.words().cancel).fontSize(scaledFont(14, this.textSizeIndex))
          .backgroundColor(this.palette.subtle).fontColor(this.palette.ink).layoutWeight(1).enabled(!this.busy)
          .onClick(this.confirmationTap(false));
        Button(this.clear ? this.words().clear : this.words().reimport).fontSize(scaledFont(14, this.textSizeIndex))
          .backgroundColor(this.clear ? this.palette.dangerStrong : this.palette.control)
          .fontColor(this.clear ? '#FFFFFF' : this.palette.onFill)
          .layoutWeight(1).enabled(!this.busy && this.canConfirm()).onClick(this.confirmationTap(true));
      }.width('100%');
    }.padding(14).backgroundColor(this.clear ? this.palette.dangerTint : this.palette.card).borderRadius(14);
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Text(this.words().logs).fontSize(scaledFont(18, this.textSizeIndex)).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink).layoutWeight(1);
        Button(this.words().close).fontSize(scaledFont(14, this.textSizeIndex)).fontColor(this.palette.control)
          .backgroundColor(this.palette.subtle).enabled(!this.busy).onClick(this.onClose);
      }.width('100%');
      Text(this.hostName).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink2);
      Scroll() {
        Column({ space: 12 }) {
          if (this.clear || this.choice) {
            this.Confirmation();
          } else if (!this.host) {
            Text(this.words().changed).fontColor(this.palette.ink2);
          } else {
            ForEach(this.host?.status?.logs ?? [], (log: UsageLogStatus) => {
              Row({ space: 10 }) {
                Column({ space: 4 }) {
                  Text(this.name(log.agentId)).fontSize(scaledFont(15, this.textSizeIndex)).fontColor(this.palette.ink);
                  Text(this.detail(log)).fontSize(scaledFont(13, this.textSizeIndex))
                    .fontColor(log.error !== null ? this.palette.danger : this.palette.ink3);
                }.layoutWeight(1).alignItems(HorizontalAlign.Start);
                if (this.host?.status?.fromComputer && log.found === true) {
                  Button(this.words().reimport + '…').fontSize(scaledFont(14, this.textSizeIndex))
                    .backgroundColor(this.palette.subtle).fontColor(this.palette.control)
                    .enabled(!this.busy && this.host?.status?.scanning === null)
                    .onClick((): void => this.choose(log));
                }
              }.width('100%').padding(12).backgroundColor(this.palette.card).borderRadius(14);
            });
          }
        }.width('100%');
      }.layoutWeight(1).width('100%').align(Alignment.Top);
    }.height('100%').width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor(this.palette.desk);
  }
}
