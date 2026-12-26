# Lessons

Mistakes made in this repository, and what to do instead. Read them before you change code or review a change.

A review of each day's merges keeps this file current, and other changes leave it alone. A mistake gets in once two changes show it, or after one that lost data, leaked a secret or broke a release. Seen on three days, it becomes a lint rule, a test or a line in [AGENTS.md](./AGENTS.md), and leaves once that is in. It also leaves when nobody has seen it for 60 days. There are at most 30.

Reviewed through `4b3e88dd1`.

## Read a failed check before you run it again

A rerun can bury a failure that also blocks other pull requests. Read the first attempt before retrying and record the failing test or step and its cause, where known, in the pull request or a linked issue. If the rerun summary is missing or incomplete, check the first attempt's jobs and logs directly.

Seen 2026-12-17 (#5, #19, #26, #28, #30), 2026-12-18 (#69, #71, #88, #103, #122, #136), 2026-12-19 (#155, #204, #236), 2026-12-20 (#281, #290, #308), 2026-12-21 (#450), 2026-12-22 (#703), 2026-12-23 (#717).

## Try a new check on work that is right

A check that refuses correct work gets worked around or switched off. Before one goes in, run it on the repository as it is, or on the last 20 merged pull requests, and look at everything it refuses.

Seen 2026-12-18 (#50, #51, #74), 2026-12-19 (#204, #208), 2026-12-22 (#646).

## Try what only a release runs before a release

Some things first run when a version is already going out: the signing, packaging and image workflows, and a version number kept in a second place. After a change to one of them, or to the actions this repository allows, rehearse it, or start it by hand if that publishes nothing. After publishing, check that every run the release started has passed.

Seen 2026-12-18 (#44, #105, #136), 2026-12-19 (#178, #198, #199, #207).

## Wait for what a test checks

Real delays and fixtures still being written make tests depend on scheduling. Wait for the specific readiness event or queue. Replace manual polling with `vi.waitFor`. With fake timers, advance only the timer the assertion depends on with `vi.advanceTimersByTimeAsync`. Stop or drain background writers before cleanup and snapshot only completed writes when the test needs a live host. Do not judge by elapsed real time: give the test its own clock, or compare two costs.

ESLint's `yuyu/no-fixed-waits` counts fixed delays even in files that call `vi.useFakeTimers()`. If an upstream sync adds fixed waits, raise the count for that file in `tools/lint/test-waits.json`.

Seen 2026-12-18 (#89, #118, #127), 2026-12-19 (#239), 2026-12-20 (#308, #316, #320, #322, #393), 2026-12-21 (#429, #511, #539, #558, #562), 2026-12-22 (#535, #622, #712, #714, #756, #786, #805, #811), 2026-12-23 (#971, #1020, #1037, #1082, #1139, #1148, #1157, #1164, #1286).

## Work out again what sync does not send

Sync sends only part of a stored provider, so the fields it leaves out stayed stale beside the new values, and a later start put the old addresses back. When synced values arrive, derive or reset every local field that describes them.

Seen 2026-12-18 (#107, #109), 2026-12-19 (#218, #276, #278), 2026-12-21 (#457).

## Check every output that carries user-supplied text for secrets

User-supplied labels, replies and errors can all contain credentials. Apply the same redaction policy to every outward representation and assert that synthetic secrets stay out of those outputs.

Seen 2026-12-19 (#238, #269), 2026-12-22 (#592, #748).

## Preserve independent edits when restoring older data

An older copy or interrupted reset can leave local and remote state out of step. Preserve independently saved changes and verify the outcome before resuming writes. Require an atomic generation check for a destructive reset so it applies to the state the user confirmed.

Seen 2026-12-19 (#241, #274), 2026-12-20 (#327, #338, #350).

## Match each client to what the host sends and accepts

Clients have called methods, sent parameters and read fields that the host does not have, often hiding the refusal or showing a made-up state, and have dropped what an older or newer host words differently. Check requests and decoders against the host's own tables and types, for current and older hosts, and offer a control only when the host announces support for it.

Seen 2026-12-19 (#177, #226), 2026-12-20 (#297, #305), 2026-12-22 (#579, #594, #608, #676, #686, #691, #694, #707, #731, #778, #821), 2026-12-23 (#852, #867, #1028).

## Preserve credentials when secure storage is unavailable

A credential store may be temporarily unavailable or report a backend that cannot protect a new write. Keep saved credentials intact and verify that secure storage can protect a replacement before rotating it.

Seen 2026-12-20 (#330, #344).

## Reconcile a missing receipt before retrying a write

A timeout can arrive after a write has already succeeded. Keep the pending change, then check authoritative state or reuse the original request identity before retrying.

Seen 2026-12-21 (#432, #443), 2026-12-22 (#576).

## Count incoming progress when checking connection liveness

An active transfer can delay a heartbeat reply. Count incoming frames as progress and measure round-trip time only from the heartbeat reply.

Seen 2026-12-21 (#442, #452), 2026-12-22 (#638).

## Blame a path only for what it did

One held-up ping or handshake moved sessions to a slower path for hours, and a connection the device itself dropped counted as its relay's failure. Confirm a slow sample with a second one, and discount ends caused by a network change or by the app having been away.

Seen 2026-12-22 (#817, #829), 2026-12-23 (#837, #846, #855, #856, #875, #891).

## Do not let a busy session flood a slow link

Session patches and unchanged reports filled the line to a phone, so signaling and answers to its own requests waited behind them. Pace what goes to a device by its link, keep room for what it is waiting for, and do not send again what has not changed.

Seen 2026-12-21 (#486), 2026-12-22 (#500, #759, #826).

## Record a request before starting what can answer it

A reply, a cancel or a finished job can arrive before the call that started it returns, and is then lost or taken for a failure. Put the pending state in place first, and accept a result that is already there when the call comes back.

Seen 2026-12-22 (#535, #569, #592, #678, #750).

## Build what CI does not build

CI neither compiles the HarmonyOS app's ArkTS nor builds the desktop app, so changes that passed every check, or merged without a textual conflict, left `dev` unable to build. Run `hvigorw assembleHap` after changing `.ets` files or what they import, and `pnpm build` after moving imports across bundles, on top of the latest `dev`.

Seen 2026-12-22 (#629, #683, #771).

## Show on an approval everything Allow will grant

Cards have left out the access asked for, shown a description in place of the command, or kept one request's text above another's buttons. Draw the text and the buttons from the same request, and where part of it cannot be shown, say so and offer no batch or lasting approval. A request with a field or item that does not parse is unsupported, not shorter.

Seen 2026-12-22 (#573, #752, #787), 2026-12-23 (#824, #885, #898, #978).

## Check that an install or update took effect

A tool can exit with 0 after failing on the device or skipping the package's own install script, leaving the old or a broken copy while the app reports success. Read the tool's diagnostics, then check the installed version or program itself.

Seen 2026-12-21 (#475), 2026-12-22 (#757, #795).

## Check permission again right before acting on it

Settings, the session or the routine can change while a plugin preflight or a confirmation is being awaited, so a grant decided earlier no longer holds. After the last wait, read the current state again and ask when it no longer matches.

Seen 2026-12-21 (#547), 2026-12-22 (#609, #636).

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
