commit cb31fca9202898b0771cdf2bc352ab9d2e8da4e6
Author: anzhiyu <73864136+anzhiyu-c@users.noreply.github.com>
Date:   Fri Dec 18 23:09:09 2026 +0800

    fix(providers): end a silent wait after a limit
    
    Codex waits for as long as a provider asks after a rate limit and does not
    say how long, so a turn could sit there for hours with no word.

diff --git a/src/agent-host/sessions.test.ts b/src/agent-host/sessions.test.ts
index 2c18f6c44..452a75b19 100644
--- a/src/agent-host/sessions.test.ts
+++ b/src/agent-host/sessions.test.ts
@@ -42592,6 +42592,7 @@ describe('retries over a model provider', () => {
     const { sessions } = manager(
       {},
       {
+        timings: { limitSilenceMs: 50 },
         agents: {
           name: () => 'Codex',
           signedIn: () => {},
@@ -42634,6 +42635,9 @@ describe('retries over a model provider', () => {
     await ends({ attempt: 6, status: 500, error: 'Broken.' }, 'Broken.')
     await sessions.prompt(id, [{ type: 'text', text: 'again' }])
     await ends({ attempt: 1, status: 429, nextRetryAt: Date.now() + 600_000 }, '10 min')
+    // Codex does not say how long the provider has it wait.
+    await sessions.prompt(id, [{ type: 'text', text: 'again' }])
+    await ends({ attempt: 1, status: 429, error: 'Limited.' }, 'nothing came back')
 
     // The user's own stop stays a stop, and only the half of a cut reply leaves.
     await sessions.prompt(id, [{ type: 'text', text: 'again' }])
@@ -42650,7 +42654,7 @@ describe('retries over a model provider', () => {
     expect(replies.map((entry) => entry.id)).toEqual(['whole'])
     await sessions.cancel(id)
     await vi.waitFor(() => expect(sessions.summary(id).status).toBe('ready'))
-    expect(await notices()).toHaveLength(3)
+    expect(await notices()).toHaveLength(4)
     sessions.shutdown()
   })
 })
diff --git a/src/agent-host/sessions.ts b/src/agent-host/sessions.ts
index 575251a20..75aa8c1e9 100644
--- a/src/agent-host/sessions.ts
+++ b/src/agent-host/sessions.ts
@@ -589,7 +589,7 @@ import type { McpTransports } from './marketplace/servers'
 import type { SessionSkill } from './marketplace/skill-tools'
 import { questionsResult } from './question-answers'
 import { HostError, invalidParams, notFound } from './errors'
-import { listOf, t, type HostKey } from './i18n'
+import { listOf, t, tYuyu, type HostKey } from './i18n'
 import type { CommandNeeds } from './commands/format'
 import type { CommandExpansion } from './commands/service'
 import { roleBlock } from './roles/format'
@@ -957,6 +957,8 @@ export interface SessionTimings {
    * running turn surfaces `modelWait` ("Waiting for model response"); 0 disables the silence timer.
    */
   modelWaitMs: number
+  /** yuyu: How long a turn stays silent after a rate limit whose wait its agent does not tell. */
+  limitSilenceMs: number
   /** Undo grace window before a decision answer is dispatched to the session. */
   decisionUndoGraceMs: number
   /** Bounded backoff delays (ms) for retrying a native Antigravity turn after evicting a poisoned process. */
@@ -1035,6 +1037,8 @@ export const SESSION_TIMINGS: SessionTimings = {
   runningHeartbeatMs: 30_000,
   botReportSilentStallMs: 300_000,
   modelWaitMs: 30_000,
+  // The longest wait between two tries, and as long again for the reply to start.
+  limitSilenceMs: 2 * MAX_RETRY_WAIT_MS,
   decisionUndoGraceMs: DECISION_UNDO_GRACE_MS,
   agyPoisonRetryBackoffMs: [2_000, 5_000],
 }
@@ -31689,6 +31693,27 @@ export class SessionManager {
     }
     this.disarmModelWait(turn)
     this.setModelWait(live, next)
+    // yuyu: Codex waits for as long as a provider asks, which can be hours, and does not say so.
+    if (live.record.provider && effect.status === 429 && nextRetryAt === undefined) {
+      const waitMs = this.timings.limitSilenceMs
+      const since = turn.lastActivityAt
+      const timer = setTimeout(() => {
+        if (turn.modelWaitTimer !== timer) return
+        turn.modelWaitTimer = null
+        turn.modelWaitDueAt = 0
+        if (this.stopped || turn.ended || live.turn !== turn || turn.cancelRequested) return
+        if (turn.lastActivityAt !== since) return this.armModelWait(live, turn)
+        const minutes = Math.round(waitMs / 60_000)
+        this.giveUpRetrying(
+          live,
+          turn,
+          `${cleanedError} · ${tYuyu('turnRetry.silent', { minutes })}`,
+        )
+      }, waitMs)
+      timer.unref?.()
+      turn.modelWaitTimer = timer
+      turn.modelWaitDueAt = this.now() + waitMs
+    }
   }
 
   /**
@@ -31721,17 +31746,22 @@ export class SessionManager {
     ) {
       return false
     }
-    turn.gaveUp = new AgentRequestError(
-      'agent_error',
+    this.giveUpRetrying(
+      live,
+      turn,
       tooLong ? waitTooLong(error, wait) : error.message || retryReason(error),
     )
+    return true
+  }
+
+  private giveUpRetrying(live: Live, turn: Turn, message: string): void {
+    turn.gaveUp = new AgentRequestError('agent_error', message)
     void this.cancel(live.id).catch((failure: unknown) => {
       this.deps.diagnostics.log(
         'warn',
         `Could not stop ${live.id} from retrying: ${(failure as Error).message}`,
       )
     })
-    return true
   }
 
   /** 记录当前回合已产生真实流式输出、工具调用或交互审批活动，并立即解除静默超时监控。 */
diff --git a/src/shared/locales/en/yuyu.json b/src/shared/locales/en/yuyu.json
index 35e913e5c..b00b704dc 100644
--- a/src/shared/locales/en/yuyu.json
+++ b/src/shared/locales/en/yuyu.json
@@ -17,6 +17,7 @@
     "cut": "The reply was cut off",
     "rateLimited": "Too many requests",
     "server": "Provider error",
+    "silent": "nothing came back after {{minutes}} min",
     "wait": "the provider asks to wait at least {{minutes}} min"
   },
   "turnFailure": {
diff --git a/src/shared/locales/zh-CN/yuyu.json b/src/shared/locales/zh-CN/yuyu.json
index 4529878cd..10d1d239a 100644
--- a/src/shared/locales/zh-CN/yuyu.json
+++ b/src/shared/locales/zh-CN/yuyu.json
@@ -17,6 +17,7 @@
     "cut": "回复中断了",
     "rateLimited": "请求太频繁",
     "server": "服务商出错",
+    "silent": "等了 {{minutes}} 分钟还没有回应",
     "wait": "服务商让至少等 {{minutes}} 分钟再试"
   },
   "turnFailure": {
