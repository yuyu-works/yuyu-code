// On-demand system alert strip for Overview v2: stays completely unmounted (0vp) when healthy,
// surfacing only actionable alerts (plan limit >= 85% / reached, expired agent sign-in, offline
// paired computer with waiting/active work, or downloaded app / host update ready).

import { isRunActive, isSessionAtWork } from '@yuyu/kit';
import type { HarmonyUpdateSnapshot, HostSummary, RichAgentStatus } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { APP_UPDATE_STATE_KEY } from '../state/AppUpdateStore';
import { usageLimitsClosest } from '../state/UsageLimitsModel';
import { usageLimitsPoolSubject, usageLimitsUsedUpText } from '../state/UsageLimitsFormat';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { fmtShortCountdown, overviewStrings } from '../theme/OverviewStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';

const QUOTA_ALERT_PERCENT: number = 85;

interface OverviewAlertItem {
  id: string;
  tone: 'warning' | 'danger';
  text: string;
  actionLabel: string;
  actionKind: 'usage' | 'agents' | 'reconnect' | 'update';
  targetHostId: string;
  targetHostIds: string[];
}

@Component
export struct OverviewAlertStrip {
  @ObjectLink store: AppStore;
  @StorageProp(APP_UPDATE_STATE_KEY) appUpdate: HarmonyUpdateSnapshot | undefined = undefined;
  @Prop hostScope: string | null = null;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onOpenUsage: () => void = () => {};
  onOpenHostAgents: (hostId: string) => void = () => {};
  onOpenUpdates: () => void = () => {};
  onReconnectHosts: (hostIds: string[]) => void = () => {};

  @State reconnecting: boolean = false;

  private collectAlerts(): OverviewAlertItem[] {
    // Subscribe to reactive revisions on store.
    const _adminRev = this.store.hostAdminRevision;
    const _updRev = this.store.hostUpdatesRevision;
    const _dismissed = this.store.overviewDismissedAlerts;
    void _adminRev;
    void _updRev;
    void _dismissed;

    const s = overviewStrings(this.lang);
    const now = Date.now();
    const list: OverviewAlertItem[] = [];

    // 1. Expired agent sign-in across online scoped hosts
    const signInNames: string[] = [];
    const signInHostIds: string[] = [];
    const seenSignIn = new Set<string>();
    for (let i = 0; i < this.store.hosts.length; i++) {
      const h: HostSummary = this.store.hosts[i];
      if (this.hostScope !== null && h.id !== this.hostScope) continue;
      if (!this.store.hostOnline(h.id)) continue;
      const agents: RichAgentStatus[] = this.store.hostRichAgentsByHost[h.id] ?? [];
      for (let j = 0; j < agents.length; j++) {
        const ag = agents[j];
        if (!ag.available || !ag.enabled || ag.signIn !== 'required') continue;
        if (ag.officialDisabled === true || ag.hasUsableProvider === true) continue;
        const k = `${h.id}:${ag.id}`;
        if (seenSignIn.has(k)) continue;
        seenSignIn.add(k);
        signInNames.push(ag.name.length > 0 ? ag.name : ag.id);
        if (!signInHostIds.includes(h.id)) signInHostIds.push(h.id);
      }
    }
    for (let i = 0; i < this.store.sessions.length; i++) {
      const sess = this.store.sessions[i];
      if (sess.archivedAt !== undefined) continue;
      if (this.hostScope !== null && sess.hostId !== this.hostScope) continue;
      if (sess.status !== 'auth_required' && sess.needsYouReason !== 'auth_required') continue;
      const k = `${sess.hostId}:${sess.agentId}`;
      if (seenSignIn.has(k)) continue;
      seenSignIn.add(k);
      signInNames.push(sess.agentName.length > 0 ? sess.agentName : sess.agentId);
      if (!signInHostIds.includes(sess.hostId)) signInHostIds.push(sess.hostId);
    }
    if (signInNames.length > 0) {
      const id = `sign-in:${signInHostIds.join(',')}:${signInNames.length}`;
      list.push({
        id,
        tone: 'warning',
        text: signInNames.length === 1
          ? s.alertSignInOne.replace('{name}', signInNames[0])
          : s.alertSignInMany.replace('{n}', `${signInNames.length}`),
        actionLabel: s.alertSignInAction,
        actionKind: 'agents',
        targetHostId: signInHostIds[0] ?? '',
        targetHostIds: signInHostIds,
      });
    }

    // 2. Offline hosts that have waiting/running sessions, running tasks, or active routines
    const busyHostIds = new Set<string>();
    const allSessions = this.store.sessions.concat(this.store.botSessions);
    for (let i = 0; i < allSessions.length; i++) {
      const sess = allSessions[i];
      if (sess.archivedAt !== undefined) continue;
      if (sess.phase === 'needs_you' || sess.pendingRequestCount > 0 || isSessionAtWork(sess) ||
        sess.lastTurnReason === 'interrupted' || sess.lastTurn?.reason === 'interrupted') {
        busyHostIds.add(sess.hostId);
      }
    }
    for (let i = 0; i < this.store.tasks.length; i++) {
      const t = this.store.tasks[i];
      if (t.archivedAt === undefined && t.status === 'running') {
        busyHostIds.add(t.hostId);
      }
    }
    for (let i = 0; i < this.store.routines.length; i++) {
      const r = this.store.routines[i];
      if (r.activeRun !== undefined && isRunActive(r.activeRun.status)) {
        busyHostIds.add(r.hostId);
      }
    }
    const offlineBusy: HostSummary[] = [];
    for (let i = 0; i < this.store.hosts.length; i++) {
      const h = this.store.hosts[i];
      if (this.hostScope !== null && h.id !== this.hostScope) continue;
      if (!this.store.hostOnline(h.id) && busyHostIds.has(h.id)) {
        offlineBusy.push(h);
      }
    }
    if (offlineBusy.length > 0) {
      const offlineIds = offlineBusy.map((h: HostSummary): string => h.id);
      list.push({
        id: `host-offline:${offlineIds.join(',')}`,
        tone: 'warning',
        text: offlineBusy.length === 1
          ? s.alertHostOfflineOne.replace('{name}', offlineBusy[0].name)
          : s.alertHostOfflineMany.replace('{n}', `${offlineBusy.length}`),
        actionLabel: s.alertHostReconnect,
        actionKind: 'reconnect',
        targetHostId: offlineIds[0],
        targetHostIds: offlineIds,
      });
    }

    // 3. Plan quota >= 85% or reached across scoped cards
    const scopedCards = this.hostScope === null
      ? this.store.usageLimits.cards
      : this.store.usageLimits.cards.filter((c): boolean => c.hostId === this.hostScope);
    const closest = usageLimitsClosest(scopedCards, now);
    if (closest !== null) {
      const lead = closest.summary.pools[0];
      const quota = lead.window;
      const subject = usageLimitsPoolSubject(closest.title, lead);
      const pct = Math.min(100, Math.max(0, Math.round(quota.percent)));
      if (quota.reached || pct >= QUOTA_ALERT_PERCENT) {
        const resetsAt = quota.limit.resetsAt;
        const resetText = resetsAt !== undefined && resetsAt !== null && resetsAt > now
          ? fmtShortCountdown(resetsAt, now, this.lang)
          : '';
        const text = quota.reached
          ? usageLimitsUsedUpText(closest, this.lang)
          : (resetText.length > 0
            ? s.alertQuotaHighReset
              .replace('{name}', subject)
              .replace('{pct}', `${pct}`)
              .replace('{reset}', resetText)
            : s.alertQuotaHigh
              .replace('{name}', subject)
              .replace('{pct}', `${pct}`));
        const bucket = quota.reached || pct >= 100 ? 'max' : `${Math.floor(pct / 5)}`;
        // A dismissed alert about one pool must not hide the one about the whole plan.
        const scope = closest.summary.usedUp ? '' : ':pool';
        list.push({
          id: `quota:${closest.card.key}:${quota.limit.window}:${bucket}${scope}`,
          tone: quota.reached || pct >= 95 ? 'danger' : 'warning',
          text,
          actionLabel: s.alertQuotaAction,
          actionKind: 'usage',
          targetHostId: closest.card.hostId,
          targetHostIds: [],
        });
      }
    }

    // 4. App update or host update available/ready
    if (this.appUpdate !== undefined && this.appUpdate.status === 'available' && this.appUpdate.release !== null) {
      const ver = this.appUpdate.release.version;
      list.push({
        id: `app-update:${ver}`,
        tone: 'warning',
        text: s.alertUpdateReady.replace('{version}', ver),
        actionLabel: s.alertUpdateAction,
        actionKind: 'update',
        targetHostId: '',
        targetHostIds: [],
      });
    } else {
      for (let i = 0; i < this.store.hosts.length; i++) {
        const h = this.store.hosts[i];
        if (this.hostScope !== null && h.id !== this.hostScope) continue;
        const tracker = this.store.hostUpdateTrackersByHost[h.id];
        const status = tracker?.status;
        if (status !== undefined && (status.stateKind === 'ready' || status.stateKind === 'available')) {
          const ver: string = status.readyVersion ?? status.availableVersion ?? '';
          list.push({
            id: `host-update:${h.id}:${ver}`,
            tone: 'warning',
            text: s.alertUpdateReady.replace('{version}', ver.length > 0 ? ver : h.name),
            actionLabel: s.alertUpdateAction,
            actionKind: 'update',
            targetHostId: h.id,
            targetHostIds: [],
          });
          break;
        }
      }
    }

    return list.filter((item: OverviewAlertItem): boolean => !this.store.isOverviewAlertDismissed(item.id));
  }

  private triggerAction(item: OverviewAlertItem): void {
    if (item.actionKind === 'usage') {
      this.onOpenUsage();
    } else if (item.actionKind === 'agents') {
      if (item.targetHostId.length > 0) this.onOpenHostAgents(item.targetHostId);
    } else if (item.actionKind === 'update') {
      this.onOpenUpdates();
    } else if (item.actionKind === 'reconnect') {
      if (this.reconnecting) return;
      this.reconnecting = true;
      this.onReconnectHosts(item.targetHostIds);
      setTimeout((): void => { this.reconnecting = false; }, 1200);
    }
  }

  build() {
    Column() {
      // A builder keeps what it was first given, so each alert gets a banner of its own.
      ForEach(this.collectAlerts().slice(0, 1), (alert: OverviewAlertItem) => {
        this.AlertBanner(alert);
      }, (alert: OverviewAlertItem): string => JSON.stringify(alert));
    }
  }

  @Builder
  private AlertBanner(alert: OverviewAlertItem) {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: 'alert',
        iconSize: 15,
        tint: alert.tone === 'danger' ? this.palette.dangerStrong : this.palette.warning,
      });

      Text(alert.text)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(alert.tone === 'danger' ? this.palette.dangerStrong : this.palette.ink)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);

      if (alert.actionLabel.length > 0) {
        Text(alert.actionLabel)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(alert.tone === 'danger' ? this.palette.dangerStrong : this.palette.control)
          .padding({ left: 9, right: 9, top: 4, bottom: 4 })
          .borderRadius(999)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: alert.tone === 'danger' ? this.palette.dangerBorder : this.palette.line })
          .opacity(this.reconnecting && alert.actionKind === 'reconnect' ? 0.5 : 1)
          .onClick((): void => this.triggerAction(alert));
      }

      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 });
      }
      .width(24)
      .height(24)
      .borderRadius(12)
      .onClick((): void => this.store.dismissOverviewAlert(alert.id));
    }
    .width('100%')
    .padding({ left: 14, right: 10, top: 8, bottom: 8 })
    .backgroundColor(alert.tone === 'danger' ? this.palette.dangerTint : this.palette.warningTint)
    .border({
      width: { top: 0.5, bottom: 0.5 },
      color: alert.tone === 'danger' ? this.palette.dangerBorder : this.palette.lineSubtle,
    })
    .alignItems(VerticalAlign.Center);
  }
}
