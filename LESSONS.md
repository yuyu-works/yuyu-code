# Lessons

Mistakes made in this repository, and what to do instead. Read them before you change code or review a change.

A review of each day's merges keeps this file current, and other changes leave it alone. A mistake gets in once two changes show it, or after one that lost data, leaked a secret or broke a release. Seen on three days, it becomes a lint rule, a test or a line in [AGENTS.md](./AGENTS.md), and leaves once that is in. It also leaves when nobody has seen it for 60 days. There are at most 30.

Reviewed through `2774c6ce6`.

## Fix a mistake everywhere it was made

The desktop app, the web client, iOS, Android and the daemon often do the same thing in code of their own, and so do the files next to the one you are in. Search all of them for the same mistake before you call it fixed. Fix those too, or name them in the pull request.

Seen 2026-12-17 (#33), 2026-12-18 (#55, #103, #114), 2026-12-19 (#177, #226, #234), 2026-12-20 (#305).

## Read a failed check before you run it again

A rerun can bury a failure that also blocks other pull requests. Before retrying, read the first attempt and record the failing test or step and its cause, where known, in the pull request or a linked issue. A passing retry still leaves the first failure to investigate.

Seen 2026-12-17 (#5, #19, #26, #28, #30), 2026-12-18 (#69, #71, #88, #103, #122, #136), 2026-12-19 (#155, #204, #236), 2026-12-20 (#281, #290, #308).

## Try a new check on work that is right

A check that refuses correct work gets worked around or switched off. Before one goes in, run it on the repository as it is, or on the last 20 merged pull requests, and look at everything it refuses.

Seen 2026-12-18 (#50, #51, #74), 2026-12-19 (#204, #208).

## Try what only a release runs before a release

Some things first run when a version is already going out: the signing, packaging and image workflows, and a version number kept in a second place. After a change to one of them, or to the actions this repository allows, rehearse it, or start it by hand if that publishes nothing. After publishing, check that every run the release started has passed.

Seen 2026-12-18 (#44, #105, #136), 2026-12-19 (#178, #198, #199, #207).

## Wait for what a test checks

Real delays and fixtures still being written make tests depend on scheduling. Wait for the event or use fake timers, stop or drain background writers before cleanup, and snapshot only completed writes when the test needs a live host. Give incidental timeouts enough room for a busy runner.

Seen 2026-12-18 (#89, #118, #127), 2026-12-19 (#239), 2026-12-20 (#308).

## Work out again what sync does not send

Sync sends only part of a stored provider, so the fields it leaves out stayed stale beside the new values, and a later start put the old addresses back. When synced values arrive, derive or reset every local field that describes them.

Seen 2026-12-18 (#107, #109), 2026-12-19 (#218, #276, #278).

## Send a key only to hosts its user chose

Bind credentials to destinations the user has approved. Recheck the destination before sending or restoring a credential, and use synthetic credentials in tests that assert where requests go.

Seen 2026-12-18 (#107), 2026-12-19 (#165, #236, #276, #278).

## Check every output that carries user-supplied text for secrets

User-supplied labels, replies and errors can all contain credentials. Apply the same redaction policy to every outward representation and assert that synthetic secrets stay out of those outputs.

Seen 2026-12-19 (#238, #269).

## Preserve independent edits when restoring older data

A restored copy can be older than the records that describe it. Validate what can be recovered, preserve independently saved changes, and delay destructive sync decisions until recovery is complete.

Seen 2026-12-19 (#241, #274).

## Read older and current host payloads in every client

A host may omit a field that an older client required or send values that a newer client needs to retain. Check affected decoders against representative payloads from both versions, including missing optional fields and all entries in a collection.

Seen 2026-12-19 (#177, #226), 2026-12-20 (#297, #305).
