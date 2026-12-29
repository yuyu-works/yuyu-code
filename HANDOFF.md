# Remote workflow step ceilings

Work in progress on `fix/remote-step-level` for 0.2.19. The first implementation is
`97d91d50ba7d64ecadca5ec1705edd94d0d0b57d`, based on `a0013c6c27cee41de8c167ff3243addd0fb6d48f`.

## Changes by review group

1. A guarded send uses `sessions.sendStep`. The receiver checks the original starter,
   agent, native mode under plan mode, pending changes and active work. Busy turns
   return `step_busy`. The coordinator keeps the message for a separate turn.
   Codex checks the sandbox at turn start. DeepSeek requires a successful command
   from the actual process.
2. The coordinator persists the original grant and compares each follow-up with
   the effective permission for a new session. No acknowledgement authorizes a
   later send. A known session can be lowered while its launch reply is pending.
3. An agent change prevents reuse under a ceiling. Removing a task or workflow
   pin takes effect at the next send. Unranked agents keep their original route.
4. A peer without the capability bit or an explicit refusal requires a verified
   stop and an idle readback before replacement. The round stores pending messages.
5. An unanswered launch is queried by its original request ID on the original
   computer, even if the step has since been repinned. Missing or expired records
   are ambiguous. Only a recorded refusal allows redispatch.

## Further review

Check the guard at the final prompt in `src/agent-host/sessions/step-delivery.ts`
and its driver callbacks. Then review `workflow/remote-messages.ts` and
`workflow/remote-start.ts` for ordering of idle events, acknowledgements and
cancellation during handover. Keep a blocked launch attached to its original
computer until the receipt is known. Confirm a busy note drains after restart,
and that the old session cannot resume while its replacement runs.

The old peer tests simulate the older wire format. A legacy sender cannot
communicate a ceiling. The unrelated speed selection comparison is out of scope.

## Remaining work

All five groups have implementation changes and focused regression coverage.
This is a handoff at the first passing checkpoint. Full verification is pending.

Start with `src/agent-host/workflow/remote-messages.ts`, particularly
`drain` and the callers in `engine.ts`.

- Groups 1 and 2. Audit driver-specific retry paths and delayed prompt starts.
  Verify that an idle update arriving before a busy reply cannot strand the
  pending message, including when a native helper outlives its parent.
- Group 3. Check the task-level suppression of a library pin via
  `ignoredWorkflowPins` as well as explicitly removing the pin itself.
- Group 4. Offline launch retries set `host_offline`. Follow-ups retain their
  messages on the working round. Check that this also shows the intended
  waiting state and that failed stop readbacks can recover without a second
  active session. Exercise cancellation and simultaneous notes during handover.
- Group 5. Exercise lost follow-up receipts across process restarts and
  receipt expiry. A coordinator cannot distinguish an evicted receipt from an
  undelivered message. It must continue to wait in that case. Verify recovery
  when the user changes the target computer while a request is outstanding.

## Verification

The focused run against the previous implementation failed 60 tests and
passed 64. On the revised code the first run passed 123. The third-round
fixture reused a completion timestamp. After advancing the timestamp for
each simulated round, all 124 selected tests passed across four files in
108.72 seconds. The name filter excluded 255 tests. No selected test is red.

Use the same file list and filter to reproduce the focused run.

```sh
pnpm exec vitest run \
  src/agent-host/workflow/engine.test.ts \
  src/agent-host/sessions/step-messages.test.ts \
  src/agent-host/sessions/dispatch-once.test.ts \
  src/agent-host/integration/remote-step-launch.test.ts \
  -t 'remote step ceilings|remote step receipts|a paired step with a narrower ceiling|start got no answer|remote step explicit project guard'
```

`pnpm typecheck:fast:node` passed after handling an absent session summary.
`pnpm lint:rules` still fails the existing test placement rule for
`src/renderer/src/features/overview/overview-model.test.ts`. The standalone
file size check passed. Recheck with `pnpm typecheck:node` and run the related
workflow and session tests without the name filter, including
`sessions/codebuddy-permissions.test.ts` and `workflow/remote-stops.test.ts`.
The full suite, application build and live legacy clients were not run.
