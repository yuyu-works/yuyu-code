# Lessons

Mistakes made in this repository, and what to do instead. Read them before you change code or review a change.

A review of each day's merges keeps this file current, and other changes leave it alone. A mistake gets in once two changes show it, or after one that lost data, leaked a secret or broke a release. Seen on three days, it becomes a lint rule, a test or a line in [AGENTS.md](./AGENTS.md), and leaves once that is in. It also leaves when nobody has seen it for 60 days. There are at most 30.

Reviewed through `f0b66ee0f`.

## Read a failed check before you run it again

A rerun can bury a failure that also blocks other pull requests. Read the first attempt before retrying and record the failing test or step and its cause, where known, in the pull request or a linked issue. If the rerun summary is missing or incomplete, check the first attempt's jobs and logs directly.

Seen 2026-12-17 (#5, #19, #26, #28, #30), 2026-12-18 (#69, #71, #88, #103, #122, #136), 2026-12-19 (#155, #204, #236), 2026-12-20 (#281, #290, #308), 2026-12-21 (#450).

## Try a new check on work that is right

A check that refuses correct work gets worked around or switched off. Before one goes in, run it on the repository as it is, or on the last 20 merged pull requests, and look at everything it refuses.

Seen 2026-12-18 (#50, #51, #74), 2026-12-19 (#204, #208).

## Try what only a release runs before a release

Some things first run when a version is already going out: the signing, packaging and image workflows, and a version number kept in a second place. After a change to one of them, or to the actions this repository allows, rehearse it, or start it by hand if that publishes nothing. After publishing, check that every run the release started has passed.

Seen 2026-12-18 (#44, #105, #136), 2026-12-19 (#178, #198, #199, #207).

## Wait for what a test checks

Real delays and fixtures still being written make tests depend on scheduling. Wait for the specific readiness event or queue, or advance only the timer the assertion depends on. Stop or drain background writers before cleanup and snapshot only completed writes when the test needs a live host.

Seen 2026-12-18 (#89, #118, #127), 2026-12-19 (#239), 2026-12-20 (#308, #316, #320, #322, #393), 2026-12-21 (#429).

## Work out again what sync does not send

Sync sends only part of a stored provider, so the fields it leaves out stayed stale beside the new values, and a later start put the old addresses back. When synced values arrive, derive or reset every local field that describes them.

Seen 2026-12-18 (#107, #109), 2026-12-19 (#218, #276, #278).

## Send a key only to hosts its user chose

Bind every form of credential to destinations the user has approved. Apply the same decision to manual and synced edits, and recheck the destination before sending or restoring stored credentials. Test with synthetic values and an injected transport.

Seen 2026-12-18 (#107), 2026-12-19 (#165, #236, #276, #278), 2026-12-20 (#345, #362).

## Check every output that carries user-supplied text for secrets

User-supplied labels, replies and errors can all contain credentials. Apply the same redaction policy to every outward representation and assert that synthetic secrets stay out of those outputs.

Seen 2026-12-19 (#238, #269).

## Preserve independent edits when restoring older data

An older copy or interrupted reset can leave local and remote state out of step. Preserve independently saved changes and verify the outcome before resuming writes. Require an atomic generation check for a destructive reset so it applies to the state the user confirmed.

Seen 2026-12-19 (#241, #274), 2026-12-20 (#327, #338, #350).

## Read older and current host payloads in every client

A host may omit a field that an older client required or send values that a newer client needs to retain. Check affected decoders against representative payloads from both versions, including missing optional fields and all entries in a collection.

Seen 2026-12-19 (#177, #226), 2026-12-20 (#297, #305).

## Preserve credentials when secure storage is unavailable

A credential store may be temporarily unavailable or report a backend that cannot protect a new write. Keep saved credentials intact and verify that secure storage can protect a replacement before rotating it.

Seen 2026-12-20 (#330, #344).

## Reconcile a missing receipt before retrying a write

A timeout can arrive after a write has already succeeded. Keep the pending change, then check authoritative state or reuse the original request identity before retrying.

Seen 2026-12-21 (#432, #443).

## Count incoming progress when checking connection liveness

An active transfer can delay a heartbeat reply. Count incoming frames as progress and measure round-trip time only from the heartbeat reply.

Seen 2026-12-21 (#442, #452).
