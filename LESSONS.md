# Lessons

Mistakes made in this repository, and what to do instead. Read them before you change code or review a change.

A review of each day's merges keeps this file current, and other changes leave it alone. A mistake gets in once two changes show it, or after one that lost data, leaked a secret or broke a release. Seen on three days, it becomes a lint rule, a test or a line in [AGENTS.md](./AGENTS.md), and leaves once that is in. It also leaves when nobody has seen it for 60 days. There are at most 30.

Reviewed through `bbd805c1c`.

## Try what only a release runs before a release

Some things first run when a version is already going out: the signing, packaging and image workflows, and a version number kept in a second place. After a change to one of them, or to the actions this repository allows, rehearse it, or start it by hand if that publishes nothing. After publishing, check that every run the release started has passed.

Seen 2026-12-18 (#44, #105, #136), 2026-12-19 (#178, #198, #199, #207).

## Wait for what a test checks

A test read the account email as soon as a model probe started, while the email was still loading. Wait for every value the assertion reads, using `vi.waitFor` in Vitest, and drain background writes before taking a snapshot or cleaning up. With fake timers, advance only the timers needed for progress, including zero-delay callbacks that yield between chunks.

Seen 2026-12-18 (#89, #118, #127), 2026-12-19 (#239), 2026-12-20 (#308, #316, #320, #322, #393), 2026-12-21 (#429, #511, #539, #558, #562), 2026-12-22 (#535, #620, #622, #645, #712, #714, #756, #786, #805, #811), 2026-12-23 (#971, #1020, #1037, #1082, #1139, #1148, #1157, #1164, #1286).

## Check every output for secrets

Credentials can surface in labels, replies, exceptions and the text a data class generates by default. Give sensitive objects a safe string representation and apply the same masking to errors and ordinary logs. Test with a synthetic secret that straddles the point where a log line is cut, and check that even its prefix stays hidden.

Seen 2026-12-19 (#238, #269), 2026-12-22 (#592, #618, #649, #748).

## Preserve independent edits when restoring older data

An older copy or interrupted reset can leave local and remote state out of step. Preserve independently saved changes and verify the outcome before resuming writes. Require an atomic generation check for a destructive reset so it applies to the state the user confirmed.

Seen 2026-12-19 (#241, #274), 2026-12-20 (#327, #338, #350).

## Match each client to what the host sends and accepts

Clients sent the wrong parameters, read a branch from the wrong level of a reply and brought back results the host had cleared. Check requests against the host's method tables and decode sample replies from current and older hosts, including nested fields, omitted values and explicit empty lists. Offer a control only when the host announces support for it and show any refusal.

Seen 2026-12-19 (#177, #226), 2026-12-20 (#297, #305), 2026-12-22 (#579, #594, #608, #642, #676, #686, #691, #694, #707, #731, #778, #821), 2026-12-23 (#852, #867, #1028).

## Keep the owning computer's ID with a deliverable

A Bot can announce a result stored on another computer. Carry the owner's ID through the notification, preview and export so each opens the same result. Test both a remote result and one on the Bot's own computer, where sending the request back through a proxy can fail.

Seen 2026-12-22 (#611, #642, #680).

## Preserve credentials when secure storage is unavailable

A locked keyring and a damaged record can both cause a read to fail. Keep saved credentials intact and check that the backend can protect a replacement before rotating it. On Linux, try encrypting a harmless value before telling the user the keyring is locked.

Seen 2026-12-20 (#330, #344), 2026-12-22 (#688).

## Reconcile a missing receipt before retrying a write

A timeout or a restart can hide a successful write. Record when dispatch begins and keep the pending change until its outcome is known. Check the destination or reuse the original request ID for an idempotent retry, and leave an uncertain send for review when neither is possible.

Seen 2026-12-21 (#432, #443), 2026-12-22 (#576, #642).

## Count incoming progress when checking connection liveness

A busy send queue can use up the entire reply window before a ping leaves. Bound the write separately and start the reply timer once the ping is written. Count incoming frames as progress and measure round-trip time only from the matching reply.

Seen 2026-12-21 (#442, #452), 2026-12-22 (#638).

## Blame a path only for what it did

One held-up ping or handshake moved sessions to a slower path for hours, and a connection the device itself dropped counted as its relay's failure. Confirm a slow sample with a second one, and discount ends caused by a network change or by the app having been away.

Seen 2026-12-22 (#817, #829), 2026-12-23 (#837, #846, #855, #856, #875, #891).

## Do not let a busy session flood a slow link

Session patches and unchanged reports filled the line to a phone, so signaling and answers to its own requests waited behind them. Pace what goes to a device by its link, keep room for what it is waiting for, and do not send again what has not changed.

Seen 2026-12-21 (#486), 2026-12-22 (#500, #759, #826).

## Record a request before starting what can answer it

A reply, a cancellation or a finished job can arrive before the call that started it returns. Put the pending state in place first and accept a result that is already there when the call comes back. If a child thread can finish before its parent is known, buffer a bounded number of events by thread ID and deliver them once the link arrives.

Seen 2026-12-22 (#535, #569, #592, #644, #678, #750).

## Build what CI does not build

The HarmonyOS kit tests passed while the app's ArkTS failed to compile, and desktop builds run only for selected changes in CI. On top of the latest `dev`, run `hvigorw assembleHap` after changing `.ets` files or what they import. When moving imports across bundles, check that CI built the desktop app or run `pnpm build`.

Seen 2026-12-22 (#629, #683, #771).

## Show on an approval everything Allow will grant

Cards have left out the access asked for, shown a description in place of the command, or kept one request's text above another's buttons. Draw the text and the buttons from the same request, and where part of it cannot be shown, say so and offer no batch or lasting approval. A request with a field or item that does not parse is unsupported, not shorter.

Seen 2026-12-22 (#573, #752, #787), 2026-12-23 (#824, #885, #898, #978).

## Check that an install or update took effect

A tool can exit with 0 after failing on the device or skipping the package's own install script, leaving the old or a broken copy while the app reports success. Read the tool's diagnostics, then check the installed version or program itself.

Seen 2026-12-21 (#475), 2026-12-22 (#757, #795).

## Check permission again right before acting on it

Settings, sessions and routines can change during a preflight, confirmation or device check. After the last wait, compare the current target and scope with what the user confirmed. For a routine, reload it from the host, stop if the read fails and ask again if its contents or permissions changed.

Seen 2026-12-21 (#547), 2026-12-22 (#609, #615, #625, #636).

## Verify the user before disabling an app lock or approval check

The app asked for authentication before granting Full access but let anyone turn off that check in Settings. Require authentication before saving any change that disables a protection, and leave the setting on if authentication fails or the user cancels.

Seen 2026-12-22 (#656, #666).

## Send a code and translate where the text is shown

Hosts and stores kept or sent finished sentences, so clients showed English in every language, or the old language after a switch. Store and send a code with its parameters, and translate it when it is drawn.

Seen 2026-12-21 (#505, #516, #517, #543), 2026-12-22 (#559, #700).

## Clear an in-progress mark however the work ends

Cancelled jobs and probes left their slot or their measuring mark behind, so the next attempt was refused or skipped. Release it in a finally block or in the cancel path, without letting a cancelled round clear a newer one.

Seen 2026-12-21 (#498, #545), 2026-12-22 (#568).

## Draw what changes from state inside ArkUI builders

A HarmonyOS builder keeps the arguments it was first given by value, so a page showed one request while its button answered another. Read changing values from state inside the builder, and test a second value on the same page.

Seen 2026-12-23 (#898, #1000).

## Keep a loaded picture across view rebuilds

Avatars flashed their placeholder each time a view was built again, because it started empty and loaded once more. Cache the decoded picture, draw it on the first pass, and show the placeholder only when there is nothing to show.

Seen 2026-12-21 (#564), 2026-12-22 (#537, #538).

## Follow the language chosen in the app

Phone apps kept showing English or the system's language after the user chose another in the app, because some strings were looked up elsewhere or were not rebuilt on a switch. Look up every shown string in the app's language, and switch it while the screen is open in a test.

Seen 2026-12-22 (#546, #548).

## Drop what was kept for an account or server when it goes

Signing out, switching and removing a server left its cached files and data behind, and a switch left its token live on the server. When an account, host or server goes, clear what was kept for it in memory and on disk, and revoke what was granted to it.

Seen 2026-12-22 (#537, #603).

## Keep a cancelled load apart from a failed one

A catch-all took a cancellation for a failure, so an abandoned preview read the fallback anyway, and a cancelled avatar load could mark its picture as failed. Pass cancellation on before any fallback, retry mark or error state.

Seen 2026-12-22 (#537, #587).
