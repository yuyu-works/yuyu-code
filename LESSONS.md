# Lessons

Mistakes made in this repository, and what to do instead. Read them before you change code or review a change.

A review of each day's merges keeps this file current, and other changes leave it alone. A mistake gets in once two changes show it, or after one that lost data, leaked a secret or broke a release. Seen on three days, it becomes a lint rule, a test or a line in [AGENTS.md](./AGENTS.md), and leaves once that is in. It also leaves when nobody has seen it for 60 days. There are at most 30.

Reviewed through `37d2e5af3`.

## Fix a mistake everywhere it was made

The desktop app, the web client, iOS, Android and the daemon often do the same thing in code of their own, and so do the files next to the one you are in. Search all of them for the same mistake before you call it fixed. Fix those too, or name them in the pull request.

Seen 2026-12-17 (#33), 2026-12-18 (#55, #103, #114).

## Read a failed check before you run it again

A test that fails now and then blocks one pull request after another, and a second run hides which test it was. When a test fails that the change cannot have touched, name it in the pull request, so that it gets fixed, and only then run the check again. Do not assume the test is at fault: it may have caught a race in the app.

Seen 2026-12-17 (#5, #19, #26, #28, #30), 2026-12-18 (#69, #71, #88, #103, #122, #136).

## Try a new check on work that is right

A check that refuses correct work gets worked around or switched off. Before one goes in, run it on the repository as it is, or on the last 20 merged pull requests, and look at everything it refuses.

Seen 2026-12-18 (#50, #51, #74).

## Try what only a release runs before a release

Some things first run when a version is already going out: the signing, packaging and image workflows, and a version number kept in a second place. After a change to one of them, or to the actions this repository allows, rehearse it, or start it by hand if that publishes nothing. After publishing, check that every run the release started has passed.

Seen 2026-12-18 (#44, #105, #136).

## Wait for what a test checks

A test that counts on a short real delay, or reads something before it is finished, passes on a quiet machine and fails on a busy runner. Wait for the event itself or use fake timers, and keep real limits long unless the limit is what is tested.

Seen 2026-12-18 (#89, #118, #127).

## Work out again what sync does not send

Sync sends only part of a stored provider, so the fields it leaves out stayed stale beside the new values, and a later start put the old addresses back. When synced values arrive, derive or reset every local field that describes them.

Seen 2026-12-18 (#107, #109).

## Send a key only to hosts its user chose

A preset and a balance reader bring the vendor's address along, so the key for a user's own relay went to the vendor. Before a request carries a key, check that its host is one the user picked or typed.

Seen 2026-12-18 (#107).

## Write content to disk before recording it as synced

Sync saved its state while files it had read or written were still only in memory, or could not be written, so a kill right after a sync lost them. Flush, and check that the write succeeded, before any record says the content is here.

Seen 2026-12-18 (#101).
