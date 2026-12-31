# Yuyu Code tools

For prerequisites, installation and desktop development, start with
[CONTRIBUTING.md](../../CONTRIBUTING.md). Run these commands from the repository root.

## Local development

Run `pnpm dev` and select **Fake agent**. Type `/` to browse scenarios or try `/basic-turn`,
`/permission` and `/artifacts`. The agent works offline without an account. The desktop app keeps
development data in `Yuyu Code Dev`.

### Daemon

To test the `yuyu` CLI without installing a system service, build it and start it in the foreground
with an isolated data folder. The examples below use a POSIX shell.

```sh
pnpm exec vite build -c vite.daemon.config.mts
export KETTU_DAEMON_DATA="$(mktemp -d)"
KETTU_FAKE_AGENT="$PWD/tools/fake-agent/main.ts" node out/daemon/main.cjs run
```

Use the same `KETTU_DAEMON_DATA` in another shell for `node out/daemon/main.cjs status`. Stop the
foreground process with Ctrl+C.

### Optional local relay

The [relay](../../services/relay/README.en.md) can pair clients with an access key. With the Go
toolchain specified in [go.mod](../../services/relay/go.mod), run:

```sh
relay_dir="$(mktemp -d)"
(cd services/relay && go build -o "$relay_dir/yuyu-relay" ./cmd/yuyu-relay)
KETTU_RELAY_DATA="$relay_dir/data" "$relay_dir/yuyu-relay" run
```

With default settings the relay listens on loopback. Paste the link it prints on first start into
**Settings → Remote access → Your own relay** on the same computer. Keep that link private.
For browser pairing through the relay, see the [deployment guide](../../services/relay/docs/deploy.md).
Use `pnpm build:web:relay` to build the client into `out/web-relay/`.

### Hosted features

Sign-in and mobile notifications are optional for local development. The account backend and
website are separate projects. This checkout does not start them. The public sign-in entry point
is [Yuyu Code](https://code.anzhiyu.com/). Keep endpoint constants in
[`brand.ts`](../../src/shared/yuyu/brand.ts) and the mobile `YuyuBrand` files. Preserve the
[relay trust checks](../../src/shared/yuyu/relays.ts) when changing addresses.

## Bot avatars

The 12 geometric monster avatars began as original images generated with AI for Yuyu Code on
2026-12-17. We selected the designs by hand and traced them into vectors without using any
third-party artwork. The avatars share the same [license](../../LICENSE) as the repository's code.

Keep the saved preset IDs unchanged. Edit the 512-unit paths in
[monsters.json](../../src/renderer/src/features/bots/yuyu/monsters.json) and the display names in
[monster-names.json](../../src/shared/yuyu/monster-names.json). Each path is one closed contour
with absolute `M`, `L`, `C` and `Z` commands. The eye center and radius also place the closed lids.
A lone thin lid reads as a missing eye, so the one-eyed figures squint instead: their eye's
`smile` is a cheek circle that cuts the open eye from below, and `pupilY` moves the pupil up when
the cheek would hide it. They do not squint at work, where a lid makes a lone eye look sleepy: the
eye stays wide open and its whole pupil looks down to the left.

The iPhone, Android and HarmonyOS apps draw what the desktop's figure components draw, in every
set. `node tools/yuyu/bot-figures.mjs` renders those components for each set, preset, state and
outfit, compiles them into one file of shapes for the three apps, and writes the names of the sets,
outfits and characters into the iPhone and Android apps' strings; `--check` verifies the results,
and CI runs it. `node tools/yuyu/bot-monsters.mjs` writes those names for the HarmonyOS app, whose
upstream string files a sync resets, and `--check` verifies them. The plush felt is a pair of gray
images per shape, which each app tints: `node tools/yuyu/bot-felt.mjs` paints them with the
desktop's own painter in Chrome. Canvas drawing differs a little between machines, so run it by hand
when the felt or a plush shape changes.

## Host messages

A host sends much of what it writes for the user twice: as text in its own language, and as a key
and params that each app words in the language it shows. `node tools/yuyu/host-messages.mjs` writes
the text of those keys for the phone apps, in English and Chinese, from the desktop's catalogs and
the roots in [message-templates.ts](../../src/shared/message-templates.ts), into a file of its own;
Android's build takes the iPhone's. Run it after that text changes, here or in a sync; `--check`
verifies the results, and CI runs it.

## Syncing with Kettu

[`upstream-bases.json`](./upstream-bases.json) records the last imported public release commit
for each source. Keep the file and the changes it describes in the same commit.

| Key         | Public repository           | Destination              | Optional remote      |
| ----------- | --------------------------- | ------------------------ | -------------------- |
| `main`      | `KettuAI/Kettu`             | repository root          | `upstream`           |
| `ios`       | `KettuAI/ios`               | `apps/ios`               | `upstream-ios`       |
| `android`   | `KettuAI/android`           | `apps/android`           | `upstream-android`   |
| `harmonyos` | `KettuAI/harmonyos`         | `apps/harmonyos`         | `upstream-harmonyos` |
| `relay`     | `KettuAI/relay`             | `services/relay`         | `upstream-relay`     |
| `extension` | `KettuAI/browser-extension` | `apps/browser-extension` | `upstream-extension` |

Start with a clean, full checkout on an up-to-date `main` with `origin/main` configured.
The script uses the named remotes if configured, falling back to the repositories above over HTTPS.
Each fetch prunes withdrawn tags from that source's dedicated tag namespace. Reserve `kettu/v*`,
`kettu-ios/v*`, `kettu-android/v*`, `kettu-harmonyos/v*`, `kettu-relay/v*` and
`kettu-extension/v*` for the script.
Only stable `vX.Y.Z` tags, optionally followed by a numeric `+build`, participate.

```sh
node tools/yuyu/sync-upstream.mjs status
node tools/yuyu/sync-upstream.mjs merge
node tools/yuyu/sync-upstream.mjs merge main relay
```

- `status` compares releases to the file on `origin/main`. It exits 0 when current, 4 when an
  update is available and 1 on error.
- `merge` creates a `sync/<date>` branch from `origin/main` or resumes the current `sync/` branch.
  It reads that branch's file and visits the sources in table order. For each source, it merges
  only the latest stable release if it is newer than the recorded base. Missing commits, no
  stable tags or a diverged release stop the sync. Check the tag source and fetch the complete
  public release history before retrying.
- A recorded base is a release commit, or a commit of the source's `dev` that a later release was
  squashed from. The script reads that `dev` commit from the release's subject and checks that its
  files are the release's. It merges only releases.
- `merge` followed by names from the first column, such as `merge ios` or `merge main relay`, visits
  only those sources, still in table order. An unknown name is an error. Give the same names when
  you repeat `merge` after a conflict.
- For each update, `rename-upstream.mjs` maps both public commits with the same rules in
  [`rename/`](./rename/) and places each tree at its destination. A three-way merge then applies
  what changed between the two as one commit and stages the updated commit ID. The public commits
  themselves stay out of this repository's history: PR Guard refuses a pull request that brings
  them in. No mirror branches or setup commits are required.
- On exit 3, resolve the reported conflicts, stage the resolutions, check the staged base file,
  run `git commit --no-edit` and repeat `merge`. To cancel the release in progress use
  `git reset --hard`. Earlier completed releases remain on the branch.
- Our names are shorter than Kettu's, so a renamed line may fit where upstream wrapped it. When
  `pnpm format:check` lists files the sync changed, run `pnpm exec prettier --write` on them and
  commit the result on the sync branch.
- Review the full diff against `origin/main` before pushing. In particular, remove unexpected
  workflows and inspect changes to triggers, runners, permissions and credentials. Keep the
  root issue forms and the Yuyu Code build and release policy intact.

### Reviewing upstream changes

- Run `node tools/yuyu/own-tools.mjs` to include new built-in tool names on desktop and mobile
  and retain the names used by older sessions.
- Check new paths and symbols with `git ls-files | grep -i kettu`. Preserve plugin IDs, saved
  data, IPC fields, protocol labels, environment variables and serialization compatibility.
- Keep Yuyu Code changes under `src/shared/yuyu/` and `tools/yuyu/`. Retain the contributor
  instructions and feedback channels in this fork. Review upstream edits to the images and
  documents marked `merge=ours` in `.gitattributes`. Carry over relevant changes, rebuild
  artwork as needed and keep the bug form fields `version`, `os` and `logs` compatible.
- The desktop onboarding images come entirely from this fork. The sync restores that directory
  from HEAD after each upstream desktop change, including additions and modify/delete conflicts.
  Check any new references in the onboarding components against the scenes below.
- The sync restores upstream mobile catalogs and regenerates them with `ios-strings.mjs`,
  `android-strings.mjs` and `harmonyos-strings.mjs`. Update the generators for new patterns, and
  put iOS Chinese of our own in `ios-strings.json`: text edited only in a catalog is lost. Run all
  three with `--check` and check Android serialization compatibility.
- Review service addresses and provider presets before accepting them. Keep upstream-only
  partner integrations out. Use CLI credentials only for authorized operations with the
  original provider, such as checking limits or a user-requested reset. Never share credentials,
  pool accounts, rotate subscriptions or bypass the official CLI for model traffic.
- Follow [the project checks](../../CONTRIBUTING.md#project-work), run `go test ./...` in
  `services/relay` and record results in the pull request. For a full output scan, start with an
  empty `out/` and run `pnpm build`, `pnpm build:web:relay` and
  `node tools/yuyu/check-leaks.mjs --out`. The scanner checks upstream service references against
  `leaks-baseline.json`, our own catalogs (`yuyu.json`, `HostMessages.json`, `HostMessageTable.ts`),
  mobile string literals, and raw tool/server/skill field reads against `raw-name-reads.json`. When
  `raw-name-reads.json` flags a new read after a sync, record the count and reason in
  `tools/yuyu/raw-name-reads.json` for both displayed and non-display reads: if the value can reach
  a user, first route it through that platform's branding helper and name that helper in the reason;
  if it is never displayed, note that it is only used for lookup, keying, or comparison. Review removals before refreshing baselines with `--update`.

## Releasing

GitHub builds a release and signs it. The signing keys are environment secrets that only `main` may
use: Apple's and Android's in `release`, and the update and node keys in `update-keys`, which a
maintainer approves. One Mac keeps them too and can do the same by hand, as step 2 says.
`package.json` stays at 0.0.0, and so does the Android app's version in its build file: the
version is written in as the builds are made, the Android app's by the Sign release workflow.

1. If the notes have a highlight with a picture, add [its four files](#pictures-for-the-highlight)
   to `main` first. Then run the Release workflow on `main`, and note the run's id and commit once it
   has passed:

   ```bash
   gh workflow run release.yml -f version=0.1.0
   gh run list --workflow release.yml --limit 1 --json databaseId,headSha,conclusion
   ```

   Its Update check installs the published release before this version on macOS, Windows and
   Linux, gives it settings, projects, a fake-agent session with several messages and a memory
   entry, puts the new build over it and compares them. It also checks the logs for migration
   errors. The run's summary has a table for each platform, and a failure fails the run before the
   build record can be made. Once both versions are published, the old app also updates itself
   from a local copy of the signed feed, as people's do. To run it by hand without publishing
   anything, choose the workflow's `workflow_dispatch` and provide versions, or run
   `gh workflow run update-check-run.yml -f from=0.1.0 -f to=0.1.1`.

   The macOS job uses the ad-hoc package from the build and a throwaway keychain only to avoid a
   credential prompt. It never loads a signing or notarization secret. A release run with unsigned
   packages tests the overlay install; the signed-feed update path runs when both versions are
   already public.

2. Sign it, on GitHub or by hand. The notes are in English, with the Chinese ones in a block of
   their own after them. Without it the app shows English to everyone, so both ways refuse them. What
   is signed cannot be changed later, so check them first with
   `node tools/yuyu/release-notes.mjs notes.md`:

   ```markdown
   <details>
   <summary>中文</summary>

   - 中文说明

   </details>
   ```

   **On GitHub:** start the Sign release workflow on `main`, with the notes as Markdown. Apple's and
   Android's are signed right away. Approve the run once, after what they signed is checked and
   before the update and node keys are used. It fills the draft Release.

   ```bash
   gh workflow run sign-release.yml --ref main -f run=<run id> -F notes=@notes.md
   ```

   Then put the release's folder together, in a checkout of the commit the Release run built. The
   `signed-extras` artifact has `release.json` and the parts of `site/` that are not in the draft:

   ```bash
   git fetch origin && git switch --detach <commit>
   pnpm install --frozen-lockfile --ignore-scripts
   out=~/yuyu-code-releases/0.1.0
   gh run download <sign run id> -n signed-extras -D "$out"
   gh run download <sign run id> -n signed-android -D "$out-android"
   gh release download v0.1.0 -D "$out/release"
   mkdir -p "$out/site/download/v0.1.0"
   cp "$out"/release/* "$out/site/download/v0.1.0/"
   ```

   **By hand:** on that Mac, in a desktop session, check out the commit the run built, then sign
   and draft. The notes are Markdown, for the Release and for the app's update window:

   ```bash
   git fetch origin && git switch --detach <commit>
   pnpm install --frozen-lockfile --ignore-scripts
   CSC_NAME=<SHA-1> APPLE_KEYCHAIN_PROFILE=<profile> node tools/yuyu/release.mjs <run id> \
     ~/yuyu-code-releases/0.1.0 --key ~/.yuyu-code-keys/release-current.pem --notes notes.md
   ```

   If it stops, also while it waits for Apple, run the same command again. If Apple refused a file,
   it prints Apple's log, and the next run sends the file again. It refuses a run with two artifacts
   of one name, left by an upload that broke halfway or by "Re-run all jobs": start a new run.

3. Open the app from `release/` in another macOS account. Try a terminal, a device, computer use,
   the camera and microphone prompts and the Dock icon after quitting.
4. Put the contents of `site/` on the download service, without making it the latest version yet.
5. Publish the draft as a prerelease, which tags the commit. GitHub's latest release stays the one
   before, so the app offers the new one only on the beta channel, through
   [a rollout](#offering-a-version-to-some-people-first):

   ```bash
   node tools/yuyu/release.mjs publish ~/yuyu-code-releases/0.1.0
   ```

   Then add the Android app, which must not be in the draft, as `publish` takes only the files it
   knows: `gh release upload v0.1.0 Yuyu-Code-0.1.0.apk`. Write the Android app's update file from it,
   for step 6:

   ```bash
   node tools/yuyu/android-latest.mjs 0.1.0 Yuyu-Code-0.1.0.apk notes.md <published at> > latest.json
   ```

6. To offer it to everyone, make it a full release and GitHub's latest, then the rollout's stable
   version, the latest version on the download service and its `android/latest.json`, in this order:
   Homebrew's cask takes a version once the rollout offers it to everyone, and only from a full
   release.

   ```bash
   node tools/yuyu/release.mjs promote ~/yuyu-code-releases/0.1.0
   ```

   The download service's large files lead to the Release on GitHub, so it needs to be public. The
   commands for the service, here and in step 4, are not in this repository.

`node tools/yuyu/release-rehearsal.mjs` goes through steps 2, 5 and 6 on any Mac, with builds that do
nothing, throwaway keys and stand-ins for GitHub and Apple. It goes through the Sign release
workflow's jobs too, and compares what both made.

In the workflow, npm packages and what was built run only where the update and node keys are not.
`release-sign.mjs`, which has them, uses Node.js alone and signs nothing unless every file has the
SHA-256 that the Release run or Apple's job recorded. `release-draft.mjs` writes the draft, in the
only job that may write to GitHub, which has no keys. This keeps the keys from a package that was
tampered with. It does not show that what such a package built is sound.

### Pictures for the highlight

The app's update window shows a picture with the notes' `### Highlight`, in the app's language and
theme. They are optional. To have them, commit all four to `tools/yuyu/highlights/<version>/`, such as
`tools/yuyu/highlights/0.1.0/`, before step 1's Release run:

- `highlight-en-light.png` and `highlight-en-dark.png`
- `highlight-zh-light.png` and `highlight-zh-dark.png`

Each is a PNG of at most 2 MiB, which is what the app takes. This repository is public, so what they
show is public once they are pushed. Check them with
`node tools/yuyu/release-files.mjs highlights <version>`, as the tests do for every version there.

Signing copies them into the release, its `SHA256SUMS` and `site/`. One that is missing stops it, and
so does any other file in the folder. Without the folder, the release has no pictures: the summary of
the Sign release run says which before you approve it. That run has the `tools/yuyu` that `main` has as
it starts, so pictures can still be added, replaced or deleted after the Release run. A release made by
hand has the ones of the commit it was built from, so changing them takes a new Release run.

Do not upload them to the draft or to the published Release yourself: `publish` refuses a draft with
other files than the folder it was made from, and the download service a Release with other files than
`site/`. The folder can be deleted after the release.

### Offering a version to some people first

The desktop app reads `D/sources.json` before each update check, hourly. While that list has a
rollout, the app takes the version it names and looks at no latest release. Without one, or with no
list, it takes the latest release, from `D` or, when `D` has nothing newer, from `G`, and on the beta
channel a prerelease too. So the prerelease of step 5 goes to the beta channel alone, and step 6
offers it to everyone. People who chose GitHub alone and the daemon never read the list: on the
stable channel they take the latest release, while on the beta channel they take the newest
prerelease as soon as it is published. The Android app never reads the list either: it takes
`D/android/latest.json`.

[`update-rollout.mjs`](./update-rollout.mjs) makes the next list from the one that is live. Without
the key it only shows what would change:

```bash
node tools/yuyu/update-rollout.mjs stable 0.3.0 --percent 20
```

| To                                                                                    | Change                                                                 |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| offer the new one on the beta channel                                                 | `beta 0.3.0`, after step 5                                             |
| offer it to some, then to all                                                         | `stable 0.3.0 --percent 20`, then `percent 100`; or `stable 0.3.0`     |
| stop it, and go on                                                                    | `pause`, `resume`; while only beta has it, `pause beta`, `resume beta` |
| stop it for good, on both channels                                                    | `block 0.3.0`, until `stable 0.3.1`                                    |
| stop a bad release that went out without a rollout                                    | `stable 0.2.0`, the last good one                                      |
| end the rollout, once everyone is offered the version and it is the latest on `D` too | `off`                                                                  |
| see what is live, its sources, what is paused, and whether it is behind `latest`      | `show`                                                                 |

Stopping a version does not take it back: who has it keeps it, and what is downloaded already is
still installed. The fix is a newer release. Pressing the update check passes over the percentage,
but not over a pause or a block.

`off` is for the end alone, as it offers everyone the latest release. It refuses while that is a
version that was paused or blocked, and where not everyone was offered it yet it wants the version
named: `off 0.3.0`.

Sign the change on GitHub, which needs no approval, or where the key is:

```bash
gh workflow run update-rollout.yml --ref main -f change=stable -f value=0.3.0 -f percent=20
gh run download <run id> -n sources

node tools/yuyu/update-rollout.mjs stable 0.3.0 --percent 20 --key <sources-current.pem> > sources.json
```

Then put `sources.json` on the download service, whose own command for it is not in this repository.
The first list of all needs `--from none`, or `-f first=true`. Each list says in `after` which serial
it was made from, so that the service can refuse one made before somebody else's change. The app
passes over it.

The workflow needs its environment first. Make it and let only `main` use it, and only then add the
key: a run before that makes an environment of that name which any branch may use.

```bash
env=repos/yuyu-works/yuyu-code/environments/update-rollout
gh api -X PUT "$env" -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api "$env/deployment-branch-policies" -f name=main -f type=branch
gh secret set SOURCES_KEY_PEM --env update-rollout < sources-current.pem
```

A mistake in the list is put right by the next one, which apps take at their next check: `pause` or
`block` what should not go out, or sign the right change. The app keeps the last list it took, so
deleting `D/sources.json` undoes nothing. It refuses a serial below the last it saw. The tool
therefore uses the time, and where even the highest serial was used, the same one again. A rollout
that a release forgot holds everyone back without a word, so end each one, and run `show` after a
release.

#### Download sources in `sources.json`

Signed lists written by `update-rollout.mjs` carry three sources in order: the download service `D`
(`kettu`), a mainland China mirror at `https://yuyu-code-download.anzhiyu.site` (`cn-mirror`), and
GitHub `G` (`github`). The mirror proxies `D` with the same paths and files; it only serves mainland
China visitors and drops other connections quickly so the app moves on to `G`.

Extra mirrors live only in `EXTRA_SOURCES` inside [`update-rollout.mjs`](./update-rollout.mjs), not
in the app's `BUILT_IN_SOURCES`, so adding or removing a mirror takes a re-signed `sources.json`
rather than a new app release. `checkPublished` and `readLatest` still check only the two built-in
sources so signing works from hosts that cannot reach a region-restricted mirror.

- **Add a mirror**: append `{ id, url }` to `EXTRA_SOURCES` (`id` matches `[a-z0-9-]{1,32}`, `url`
  is `https://` with no trailing slash, query, or fragment; the mirror must proxy `D` paths verbatim
  and allow the `t` query parameter used on latest-manifest reads), then re-sign and upload
  `sources.json`.
- **Remove a mirror**: delete the entry from `EXTRA_SOURCES` (or leave it empty), then re-sign and
  upload `sources.json`.

When `sources` differs from the live list, `update-rollout.mjs` allows re-signing even if the
rollout itself does not change—for example `percent 100` while a 100% rollout is live, or `off` when
no rollout is live—and prints the sources in both the preview and `show`, noting when they change.

### What release.mjs checks

- `CSC_NAME` is the SHA-1 of the Developer ID Application identity, as
  `security find-identity -v -p codesigning` lists it, and `APPLE_KEYCHAIN_PROFILE` the profile
  `xcrun notarytool store-credentials` saved. The update key is read from its file, and reaches only
  the command that signs.
- First of all, the key must be the one the app has built in: `release.current` in
  `src/main/update-keys.json`, which may hold none of Kettu's keys, and in the Mac apps the run
  built.
- The run must be a successful one of `release.yml` on `main`, at the commit checked out, which is
  still on `main`, for a version that is not out. Every artifact has the digest GitHub took of it,
  and every file the SHA-256 the run recorded. Jobs of a run that failed may be run again.
- The block map beside each Windows installer must be that installer's: its blocks add up to the
  installer's size, and each has its hash. With another map, the updater would download the changed
  blocks for nothing and then the whole installer. [`block-map.mjs`](./block-map.mjs) checks it, in
  the run's last job too.
- The Mac apps go through the steps of [Signed macOS builds](#signed-macos-builds). The daemon's
  Mac package and the protocol bridge's Mac builds are signed and notarized too. Node.js's own
  build lets a debugger attach, which Apple refuses, so it loses that entitlement and no other.
- A finished step stays in `work/` and is checked, not repeated. What Apple was sent is remembered
  by its submission id, so it is never sent twice.
- The draft is read back and compared, name, size and SHA-256, and again before it is published.

### What is downloaded, and from where

`D` is `https://yuyu-code-download.anzhiyu.com` and `G` is
`https://github.com/yuyu-works/yuyu-code/releases`. Both serve a release's files alike, under
`/download/v<v>/<file>` and, for the latest one, `/latest/download/<file>`; `/latest` leads to
`/tag/v<v>`. The app and the install scripts ask `D` first and then `G`, unless the user chose
GitHub alone. This table is the list in [`release-files.mjs`](./release-files.mjs), which a test
checks. `<v>` is the app's version, which the daemon and the relay share. "Update key" is
`release-current`.

| File                                                                                                     | Who downloads it                                                         | Made by                           | Signed by                                  |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------- | ------------------------------------------ |
| `latest-mac.yml`, `latest.yml`, `latest-linux{,-arm64}.yml`                                              | the app's update check                                                   | `desktop` jobs, joined on the Mac | update key, in the `.sig`                  |
| `latest-mac.yml.sig`, `latest.yml.sig`, `latest-linux{,-arm64}.yml.sig`                                  | the app, with each of them                                               | `release.mjs`                     |                                            |
| `Yuyu-Code-<v>-{arm64,x64}.dmg`                                                                          | people, from the site                                                    | `desktop` jobs, again on the Mac  | Developer ID, notarized                    |
| `Yuyu-Code-<v>-{arm64,x64}-mac.zip{,.blockmap}`                                                          | the app's updater on macOS                                               | `release.mjs`                     | Developer ID, notarized                    |
| `Yuyu-Code-<v>-{x64,arm64}-setup.exe`                                                                    | people, and the updater on Windows                                       | `desktop` jobs                    | nobody; its hash is in `latest.yml`        |
| `Yuyu-Code-<v>-{x64,arm64}-setup.exe.blockmap`                                                           | the updater on Windows, to download only what changed                    | `desktop` jobs                    | nobody; its hash is in `SHA256SUMS`        |
| `Yuyu-Code-{x86_64,arm64}.AppImage`                                                                      | people, and the updater on Linux                                         | `desktop` jobs                    | nobody; its hash is in `latest-linux*.yml` |
| `install.sh`                                                                                             | `yuyu update`, and the app for a computer over SSH                       | `tools/daemon/install.sh`         | update key, in the `.sig`                  |
| `yuyu-daemon-sha256sums.txt`                                                                             | `install.sh`, `yuyu update`, the app over SSH                            | `release.mjs`                     | update key, in the `.sig`                  |
| `install.sh.sig`, `yuyu-daemon-sha256sums.txt.sig`                                                       | the same, with each of them                                              | `release.mjs`                     |                                            |
| `yuyu-daemon-{linux-x64,linux-arm64}.tar.gz`                                                             | the same, and `tools/daemon/Dockerfile`                                  | `desktop` jobs                    | nobody; its hash is in the list above      |
| `yuyu-daemon-darwin-arm64.tar.gz`                                                                        | the same                                                                 | `desktop` jobs, again on the Mac  | Developer ID, notarized                    |
| `native-plugins-manifest.json`                                                                           | the app and the daemon, when a provider needs the bridge                 | `release.mjs`                     | update key, inside it                      |
| `yuyu-protocol-bridge-<bridge>-linux-{arm64,x64}`, `yuyu-protocol-bridge-<bridge>-win32-{arm64,x64}.exe` | the same                                                                 | `protocol-bridge` job             | update key, in the manifest                |
| `yuyu-protocol-bridge-<bridge>-darwin-{arm64,x64}`                                                       | the same                                                                 | `protocol-bridge` job             | Developer ID, notarized; and update key    |
| `yuyu-relay-<v>-{linux,darwin}-{amd64,arm64}.tar.gz`                                                     | `services/relay/install.sh`                                              | `relay` job                       | nobody; its hash is in `SHA256SUMS`        |
| `yuyu-relay-<v>-windows-{amd64,arm64}.zip`                                                               | people, by the relay's guide                                             | `relay` job                       | nobody; its hash is in `SHA256SUMS`        |
| `SHA256SUMS`                                                                                             | `services/relay/install.sh`, which reads the version from it, and people | `release.mjs`                     | nobody                                     |
| `highlight-{en,zh}-{dark,light}.png`                                                                     | the app's update window, if the release has them                         | hand, in `tools/yuyu/highlights/` | nobody; their hash is in `SHA256SUMS`      |
| `yuyu-web-relay.tar.gz`, `yuyu-web-sha256sums.txt`                                                       | a self-hosted relay, for its web client                                  | `web` job, `release.mjs`          | nobody                                     |
| `yuyu-code-browser-connector-<extension>-{chrome,edge}.zip`                                              | people, from the site                                                    | `extension` job                   | nobody                                     |

The app and the daemon keep a bridge they have until `native/bridge/version.json` names another
version. So the first change to the bridge after the commit of a release raises that version.
[`check-bridge-version.mjs`](./check-bridge-version.mjs) checks it in CI and before a release.

Two addresses of `D` lie outside the release's folder, and `site/` has them too: the relay's script
reads `D/relay/latest/download/SHA256SUMS` and `D/relay/download/v<v>/`, and the extension's
packages are in `D/extension/<extension>/`, with a `SHA256SUMS` of their own, and not on GitHub.

#### Not part of a release

The app also asks for these, which the release workflow does not make. Where one is missing, or is
signed with another key, the app logs it and keeps what it has, and nothing shows in a window. It
asks again only at its next scheduled read. None of what the app bundles is signed, so a release
has nothing in it to sign again when a key changes.

| File                                                                                   | Asked for                           | Key to sign it with | Without it                                                                    |
| -------------------------------------------------------------------------------------- | ----------------------------------- | ------------------- | ----------------------------------------------------------------------------- |
| `D/sources.json`                                                                       | at each update check, hourly        | `sources-current`   | the built-in sources, `D` and then `G`                                        |
| `D/harnesses.json`                                                                     | every 6 hours                       | `harnesses-current` | the bundled `harness-versions.json`                                           |
| `D/providers.json`                                                                     | hourly                              | `harnesses-current` | the bundled `presets.json`                                                    |
| `D/native-plugins/<id>/latest/manifest.json`, or `yuyu-works/native-plugins` on GitHub | at start, and when one is installed | `release-current`   | Dynamic Island and Remote Desktop cannot be installed, which the install says |
| `D/android/latest.json`                                                                | by the Android app                  | none                | no update is offered                                                          |
| `G`'s API, for release notes and beta versions                                         | with an update                      | none                | the notes in the update file                                                  |

`kettu-web.tar.gz`, the hosted web client upstream releases, is not made: nothing downloads it while
`HOSTED_WEB_APP` is off.

##### The list of providers

[`providers-list.mjs`](./providers-list.mjs) makes `D/providers.json` out of the presets this
checkout bundles, signs it and puts nothing online:

```sh
(
  set +x
  UPDATE_SIGNING_KEY="$(cat <harnesses-current.pem>)" \
    node tools/yuyu/providers-list.mjs <number> --letter letter.json > providers.json
)
```

An app uses whichever list has the later `updatedAt` timestamp (using the online list on a tie):
served and bundled lists maintain independent `sequence` numbers, so `sequence` does not decide
between them. `<number>` still has to be above the bundled `sequence` when generating a new file,
and the script stamps `updatedAt` with the current UTC time so a freshly generated online list
supersedes older bundled lists.

`--letter`, which may be left out, names a file with a letter for people who have no key for YUYU.API
yet. These fields of it, and no others, go into that preset's entry:

```json
{
  "id": "letter-2030",
  "amount": "7.50",
  "currency": "CNY",
  "validHours": 48,
  "startsAt": "2030-05-01T04:00:00Z",
  "endsAt": "2030-05-03T04:00:00Z"
}
```

New session's pet brings it between the two times, in UTC, to those who have no such key and show
sponsored providers. The script refuses a letter the app would not take, and versions that do not
know the field use the rest of the list as ever. The bundled `presets.json` never holds one. Before
putting such a list online:

- Whoever has a key is told by YUYU.API alone, so this has to be the same letter. Under another `id`
  nobody could take it, and another amount would change once they connect.
- Everybody can read the list from then on, also before the letter starts.
- The list does not hear that the credit has run out. To take the letter back before its end, put up
  the next list without it; apps read the list each hour.

## Test packages

Use `pnpm package` for an unpacked desktop build. For an installer, run the manual
[Package workflow](../../.github/workflows/package.yml) from **Actions**, select a branch and
choose one target. Available targets are `mac-arm64`, `mac-x64`, `win-x64`, `win-arm64`,
`linux-x64` and `linux-arm64`.

Download the artifact named for the target and commit within one day. Extract it and run
`shasum -a 256 -c SHA256SUMS` or `sha256sum -c SHA256SUMS` in the extracted directory.
These are test builds. The macOS package uses ad hoc signing and has no notarization.
The workflow does not publish releases.

## Signed macOS builds

[`mac-sign.mjs`](./mac-sign.mjs) signs the Mac's apps for a release and, on its own, a build for a
few people. The Developer ID certificate and the notarization credentials stay on one Mac, and the
machines that build never need them.

What the script does:

- `CSC_NAME` is the SHA-1 of the Developer ID Application identity, as
  `security find-identity -v -p codesigning` lists it, and `APPLE_KEYCHAIN_PROFILE` the profile
  `xcrun notarytool store-credentials` saved, so neither the team nor a password is written anywhere.
  Other notarization variables left in the environment are refused, since they would win over it.
- On its own it downloads the builds itself. It takes only what GitHub says a successful run of
  `package.yml` on `main` built from this commit, with exactly one artifact and a matching digest.
  Start a new run for each build. A rerun keeps the same run ID, so the script refuses it. A local
  dmg is accepted only for rehearsal. The build's own `build-info.json` in `app.asar` must name the
  same commit and version, not 0.0.0, and the update mode `install`. An app whose links lead out of
  it, or which lacks a part every package ships, is not signed.
- The apps are signed as `electron-builder.mac-signed.yml` signs them, through electron-builder's
  own code and the config's sign hook, then notarized and stapled. `electron-builder --prepackaged`
  makes the dmg and the zip Squirrel.Mac updates from without signing anything more.
- The new folder appears only when every check has passed, on the apps as they come out of the dmg
  and the zip too: each program's signature, the entitlements, the notarization. It holds both
  architectures' installers, the one `latest-mac.yml` that lists all four, and `SHA256SUMS`.
- What it prints leaves out certificate names, team ids, email addresses and the home folder's name.
- It needs the Command Line Tools, the network and a logged-in desktop session, since over SSH the
  keychain does not open. `pnpm install --frozen-lockfile --ignore-scripts` is enough there.

A private build, for a few people before there are updates, is built with `updates` set to `off` and
signed with `--private`, for one architecture or both. It gets no `latest-mac.yml`, so it cannot
join the updates everybody gets:

```bash
CSC_NAME=<SHA-1> APPLE_KEYCHAIN_PROFILE=<profile> \
  node tools/yuyu/mac-sign.mjs --private <run id> <new folder>
```

`CSC_NAME=- node tools/yuyu/mac-sign.mjs <run id or dmg>...` rehearses on any Mac: the same steps
and checks, signed ad hoc without looking for an identity and without notarizing. It only says what
a release would refuse of `build-info.json`. It keeps none of the files, so a rehearsal leaves
nothing to release by mistake.

## Yuyu Code's name

Upstream's text names Kettu about 2,500 times, in catalogs and in what agents read. Rather than edit
it, `src/shared/yuyu/brand-text.ts` puts Yuyu Code (鱼鱼 Code in Chinese) in its place where the text
leaves: as catalogs load (`i18nOptions` in `src/shared/locale.ts`, and the tray and overlay windows
that load theirs later), and where Kettu's MCP server hands agents its title, instructions, tool
descriptions (listed, or read through the gateway, find_tools and the guide's topics by an agent
given the short list), the artifact types' guidance, guide and skills. Only Kettu as a word of its
own changes; links, environment variables, hosts, repository paths and header names keep theirs.
This layer leaves tool results, errors and the prompts that carry the user's own text alone, since a
project or workflow may name Kettu itself, except where a result repeats the host's own tool
definitions or an artifact type's text. The app's own words there name Yuyu Code in the code instead
(`PRODUCT_NAME`), since people read them in errors, tool cards and the thread, and so do the memory
files it writes and the native helpers' messages; logs keep upstream's wording.
`tools/yuyu/check-leaks.mjs` flags a text in the code that says Kettu again, but not in the files
that define tools, where it cannot tell a result from a description, so read what a sync brings into
those. find_tools leaves the name out of what it searches, since dozens of the host's tools would
match "code". Kettu's site, contact address and repository in that text become ours (`ADDRESSES`
there); links in the code take theirs from `src/shared/yuyu/brand.ts`, the site's pages through
`siteUrl()`, which puts English under `/en`.

Links to artifacts go by who takes them: what a tool returns to an agent stays
`kettu://artifact/…`, since apps that are not updated read nothing else, while what people copy is
`yuyu://artifact/…` (`copiedArtifactLink`). Every client reads both, also where a reply holds only
the address, which shows as the artifact's title.

Our own text goes in the `yuyu` catalog namespace, which is not changed at load time. Text written
in the code uses `PRODUCT_NAME`, or `appName()` in the window for the name in the current language.
`check-leaks.mjs` also guards three additional surfaces:

1. **Own catalogs**: values in `src/shared/locales/*/yuyu.json`, `HostMessages.json`, and
   `HostMessageTable.ts` must not contain standalone `Kettu`/`kettu` (no baseline; genuine
   exceptions require a commented rule in `tools/yuyu/leak-allowlist.mjs`). `host.json` remains
   upstream text branded at load time.
2. **Mobile string literals**: `.swift`, `.kt`, `.ets`, and `.ts` files under `apps/{ios,android,harmonyos}`
   are checked for standalone `Kettu` inside string literals (outside comments, imports, logs, type
   names, demo/gallery fixtures, and iOS/Android localization keys that already carry an English
   override).
3. **Raw tool/server/skill field reads**: `tools/yuyu/raw-name-reads.json` tracks per-file counts of
   raw-name property reads (`tool.title`, `entry.title`, `.toolTitle`, `.waitingTitle`, `.serverName`,
   `grant.server`, `elicitation.server`, `tools.mcp`, `tools.skills`, `missingTools`, built-in skill
   `.name`, `step.title`, etc.) across the four clients' UI code. Reading a raw field to pass into a
   branding helper still increments the count, so record both displayed and non-display reads in
   `raw-name-reads.json`: if a sync or new view displays the value, first route it through that
   platform's helper (`toolTitle` / `displayToolTitle` / `displayWorkflowToolName` on desktop,
   `YuyuBrand.*` on iOS/Android, `YuyuBrand.ts` helpers on HarmonyOS) and record the count together
   with the helper used in the reason; if the read is never displayed, record the count and note
   that it is only used for lookup, keying, or comparison. `--update` only tightens reduced counts
   and never loosens the baseline.

Where upstream's text says more than the name, such as the fox that was Kettu's picture,
`src/shared/yuyu/strings.ts` holds what Yuyu Code says instead, by language, namespace and key. It
is set over upstream's text as the catalogs load, and a test fails when upstream no longer has one
of its keys, so a sync that renames one shows.

### The daemon's command

The daemon's command is `yuyu`, so it installs beside Kettu's `kettu` and neither takes the other's
place: the install script puts it in `~/.local/share/yuyu-code/versions` and links
`~/.local/bin/yuyu` there, the uninstall script removes only that (and, with `--data`, the folders
`src/daemon/paths.ts` names), and the app looks for `yuyu` on a machine it adds over SSH.
`src/remote-host/yuyu-beside-kettu.test.ts` installs and uninstalls ours beside Kettu's.

The daemon's own text still says `kettu pair` and "Kettu daemon". `brandCommand()` makes catalogs
say `yuyu pair`, and `src/daemon/yuyu-output.ts` does the same for what the command line writes,
except the JSON of `ssh-setup` and the stdio of `mcp connect`. The phone apps' text gets the same
rule from `ios-strings.mjs` and `android-strings.mjs`, and where their code writes the command
itself it takes it from `YuyuBrand.cli` on iOS and `YuyuBrand.CLI` on Android. The `KETTU_*` environment
variables, the account service's client ID `kettu-daemon` and the markers the app reads from the
scripts keep upstream's names. The release packages, checksums and temporary folders are
`yuyu-daemon-*` (a rule in `rename/desktop.mjs`), and the User-Agent of update and catalog requests
starts with `CLIENT_NAME`: `Yuyu-Code/<version>` from the app, `Yuyu-Code-daemon/<version>` from the
daemon. `relay kettu` and `sync backend kettu-cloud` still work beside `relay yuyu` and
`sync backend yuyu-cloud`, which the help shows.

### The relay's program

The relay people run on a server of their own is `yuyu-relay` (`RELAY_COMMAND` in `brand.ts`): its
program, commands, service, user, settings file and Docker image. Build `cmd/yuyu-relay` in
`github.com/yuyu-works/yuyu-code/services/relay`. The protocol's labels (`kettu-relay/1`,
`kettu-relay-token/1`) and the `KETTU_RELAY_*` settings stay, since computers and relays check
them. `brandCommand()` gives upstream's text that says `kettu-relay` ours, and so do
`ios-strings.mjs` and `android-strings.mjs` for the phone apps.

See the [relay guide](../../services/relay/README.en.md) for source builds and the
[protocol description](../../services/relay/PROTOCOL.md) for interoperability.

### The iOS app

`apps/ios/Packages/YuyuKit/Sources/YuyuKit/Yuyu/YuyuBrand.swift` is the iOS app's `brand.ts`:
the bundle id `com.anzhiyu.yuyucode.ios` (the extensions add `.widgets`, `.share` and
`.notifications`), the App Group, the `yuyu` scheme, the site and relay, and the OAuth clients
`yuyu-ios` and `yuyu-daemon`. Upstream's constants take their values from it; the project file,
`Info.plist`, the entitlements and `InfoPlist.xcstrings` (Yuyu Code, 鱼鱼 Code in Chinese) carry
the same ids and names written out, and so do the tests that check them and the pairing links in
`pairing-codes.json`, which `tools/channel-fixtures/generate.mjs` writes with Kettu's address if
it runs again. The relay's region list is checked against our own keys, `yr1` and `yr2`, which
`our-keys.test.ts` holds to the desktop's.

The app's text says Kettu in about 580 strings. `node tools/yuyu/ios-strings.mjs` writes Yuyu
Code into the string catalogs they come from, by the rules `brand-text.ts` applies to the
desktop's language packs: Kettu as a word of its own becomes Yuyu Code (鱼鱼 Code in Chinese) and
Kettu's site, contact address and repository become ours, while links, joined names, paths and
header names keep theirs. Where an English key says Kettu, English gets a value of its own.
Changing the text as the app looks it up, as the desktop does, would miss what the system looks
up by itself (widgets, controls, Siri, Shortcuts) and what `String(localized:)` and
`LocalizedStringResource` look up, which never calls `Bundle`'s public methods. So the catalogs
are upstream's with the tool run over them, written again on every sync (see Syncing with Kettu);
`--check` exits 1 while one says Kettu or lacks our Chinese, or while two keys we wrote into a table
ourselves would get the same symbol in Xcode, which stops the build: those with the same words and
placeholders, whatever their case and punctuation. Around it:

- Chinese we word otherwise than upstream, or translate where upstream has not, goes in
  `ios-strings.json` by catalog and key, and the tool writes it over upstream's. To change such a
  text, edit it there and run the tool.
- Our own text goes in `YuyuCode/Resources/Yuyu.xcstrings` (the `Yuyu` table), which the tool and
  syncs leave alone, such as the About page's line on what we changed since when.
- Text written out in code (`Text(verbatim:)`, a name joined into a string) uses
  `YuyuBrand.shownName`, `YuyuBrand.host` or `YuyuBrand.repository`.
- `FoxMark` and the Live Activity's mark draw the fish from `YuyuFish.swift`.

### The Android app

`apps/android/yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/yuyu/YuyuBrand.kt` is the Android app's
`brand.ts`: the application id `com.anzhiyu.yuyucode.android`, the `yuyu` scheme, the site, web
app, relay, push gateway and downloads, the repository, and the OAuth clients `yuyu-android` and
`yuyu-daemon`. Upstream's constants take their values from it; `app/build.gradle.kts`, the
manifest's link hosts and schemes and the macrobenchmark's package carry the same ids written
out, and so do the tests that check them and the pairing links in `pairing-codes.json`; the app's
name comes with its text, below. The app namespace matches the application id. The shared `yuyu-kit`
module uses `com.anzhiyu.yuyucode.kit`. Intent actions and the file provider's authority still
follow the id. Navigation routes retain their old polymorphic tags. The region list's keys are ours
too, as on iOS, and so is the app's version in `app/build.gradle.kts`, which a sync keeps and a
release build is given.

Links from outside the app arrive as `yuyu://…`, which `AppModel.handleIncomingUri` reads as
upstream's `kettu://…`, the scheme the app's own links between its screens keep. The update check
reads `https://yuyu-code-download.anzhiyu.com/android/latest.json`; while the download service has
no such file, a check finds no update, and one the app runs by itself says nothing when it fails.
`check-leaks.mjs` reads the app's and the kit's sources too, so an address of Kettu's that a sync
brings into them shows there.

The app's text says Kettu in about 1,500 strings. `node tools/yuyu/android-strings.mjs` writes
Yuyu Code into them by the rules of `ios-strings.mjs`, in `YuyuStrings.kt` and in the resources'
`strings.xml`. Upstream generates `YuyuStrings.kt` with `tools/l10n/generate.mjs` from the iOS
app's catalogs and Android's own JSON files, then adds to it by hand, so those sources no longer
give the file it ships; the tool reads the tables out of upstream's file, writes Yuyu Code into
them and has upstream's generator write them again. They are written again on every sync (see
Syncing with Kettu); `--check` exits 1 while one still says Kettu. Around it:

- Text written out in Kotlin, outside the table, says Yuyu Code (鱼鱼 Code in Chinese) where
  upstream's said Kettu, and a name on its own uses `YuyuBrand.shownName(...)`. The tool doesn't
  see such text, so read what a sync brings in. The demo workspace's made-up projects stay.
- Our own text stays out of the table.
- About doesn't say what the app is based on, and its copyright line names our app, as on iOS.
  Upstream's own notice, with what we modified and since when, is in `LICENSE-EXCEPTION`, which the
  desktop packages ship. The phones' Acknowledgements link to it, and the iOS and Android builds put
  its full text first in their third-party notices (AGPL section 5). `check-leaks.mjs` reports a
  copyright line that names Kettu.

### The HarmonyOS app

`apps/harmonyos/yuyu_kit/src/main/ets/yuyu/YuyuBrand.ts` is the HarmonyOS app's `brand.ts`: the
bundle name `com.anzhiyu.yuyucode.harmonyos`, the `@yuyu/kit` HAR package, the `yuyu` scheme, the
site, relay, push gateway and downloads, the repository, and the OAuth clients `yuyu-harmonyos` and
`yuyu-daemon`. Upstream's constants take their values from it; `AppScope/app.json5`,
`entry/src/main/module.json5` and `oh-package.json5` carry the same IDs written out. The region
list's keys are `yr1` and `yr2`, matching the desktop, iOS and Android apps (`our-keys.test.ts`).

`node tools/yuyu/harmonyos-strings.mjs` writes Yuyu Code into the upstream bilingual string tables
under `entry/src/main/ets/theme/*Strings.ets` and the four upstream `element/string.json` resource
files using the rules of `ios-strings.mjs`, and `sync-upstream.mjs` re-runs it on every sync while
refreshing `tools/yuyu/harmonyos-strings-baseline.json`. `--check` rejects Kettu wording, extra or
missing keys, undeclared value edits, non-string edits in upstream tables, and non-upstream
`*Strings.ets` files under `entry/src/main/ets/theme/` — Yuyu-only copy belongs under
`entry/src/main/ets/yuyu/`. `check-leaks.mjs` scans `apps/harmonyos/AppScope/resources`,
`apps/harmonyos/entry/src/main` and `apps/harmonyos/yuyu_kit/src/main`.

The license dialog opens the third-party notices in `rawfile/licenses`. They begin with
`LICENSE-EXCEPTION`, a copy of the one at the root, which `third-party-notices.test.mjs` compares
with it byte for byte.

## Icons and pictures

`tools/yuyu/brand/build.mjs` makes Yuyu Code's icons and pictures from the artwork in
`tools/yuyu/brand` and writes them over the files upstream builds
with `tools/brand`: the macOS, Windows and Linux icons, the selectable app icons (each the fish,
and Settings shows no picker), the tray's images and the fish Settings draws for it
(`src/shared/yuyu/tray-fish.ts`), the renderer's icon and mark, the web app's and the browser
extension's icons, the onboarding's pictures and the disk image's backgrounds, on iOS the app
icon, its alternates (each the fish, with no picker either), their previews and the onboarding's
pictures, and on Android the launcher icon's layers, the older launcher icon and the notification
icon at each density, the alternates and their previews (the fish again, with no picker), the
store icon and the onboarding's pictures.

For desktop onboarding, keep the 2400 x 1600 day and night originals in `tools/yuyu/brand/sea/`.
The `--only=onboarding` build makes 1800 x 1200 WebP images for the welcome (`arrive`), empty
agent list (`fleet`) and illustrated steps (`calm`). It crops `harbor` and `light` into 1490 x 408
strips for the account and self-hosted choices.

```sh
pnpm exec electron tools/yuyu/brand/build.mjs                # all of them
pnpm exec electron tools/yuyu/brand/build.mjs --only=tray    # or icons, onboarding, dmg, ios, widgets, android, harmonyos
```

`.gitattributes` marks these files `merge=ours`, so a sync keeps ours, and `sync-upstream.mjs
merge` lists those a release changes or adds. Run the build again when upstream changed what one
shows, added one, or changed `tools/brand`.

## Hosted web app

Until the web client launches, `HOSTED_WEB_APP` in `src/shared/yuyu/features.ts` keeps the
desktop pairing dialog on app pairing only and omits the web client from onboarding. Link
parsing and the domain associations on mobile stay in place.

## Marketplace publishing

The account service grants publishing with a top-level `marketplace.publishing` boolean in
`GET /api/v1/me`. Only an explicit `true` for the current sign-in enables it. A missing field,
a failed read or a restart leaves it off until a successful check. Never persist the grant.
The host reports it in `market.account` and `market.published` for the desktop and paired
phones. A change refreshes the publishing tools and the host's Marketplace views.

Main and the daemon enforce the grant in `src/main/yuyu/market.ts` for every caller, including
agents and phones. Keep new publishing operations behind that gate when syncing upstream.
While publishing is off, personal listings are empty and public browsing still works.

## The nodes' install key

`services/relay/install-node.sh` runs as root on other people's servers. It takes the relay only when
`SHA256SUMS` verifies under the ECDSA P-256 key written in it, before it unpacks or runs anything.
Make the key once, on the Mac that signs releases:

```sh
node tools/yuyu/node-key.mjs
```

The private key goes to `~/.yuyu-code-node-key/node-install.pem`, and the public half into the script
of the checkout and `services/relay/internal/launch/key.pem`: commit both files. Back the folder up
encrypted, as [the update keys](#update-keys). From then on
`release.mjs` needs `--node-key ~/.yuyu-code-node-key/node-install.pem` and puts `SHA256SUMS.sig`
beside both copies of `SHA256SUMS` in `site/relay/`. To release the relay alone:

```sh
tools/yuyu/package-relay.sh <v> relay
(cd relay && shasum -a 256 yuyu-relay-* > SHA256SUMS)
node tools/yuyu/node-key.mjs sign relay/SHA256SUMS
```

Then the archives and both `SHA256SUMS` files go to `D/relay/download/v<v>/`, and the two `SHA256SUMS`
files to `D/relay/latest/download/` after them.

Every node the script installs holds the key too: its launcher starts no version without a signature
of it, and nothing but running `upgrade` there again gives it another key. So a lost key ends the
updates of all nodes. When it leaks, move its folder away, put `no key yet` back in the script, make
a new one, sign `SHA256SUMS` again and ask the owners of nodes to run `upgrade`. Until they do, their
nodes take what the old key signed, though only a version that the account service names and the
download service has.

## Update keys

The app takes an update file, a list of download sources or a harness manifest only with an
Ed25519 signature under a key in `src/main/update-keys.json`. `release` signs each release's
update files, the daemon's install script and checksums, and the native plugins with their
manifests; `sources` signs `sources.json`, and `harnesses` signs `harnesses.json` and
`providers.json`, on the download host. Each has a `current` key and a `next` one. The app takes
either, while a release is signed with `current` alone.

The `sources` key is worth less than the `release` one. Whoever has it, and can also put a file on
the download service, cannot give anyone an update: each needs a signature of the `release` key, and
the app never goes back to an older version. They can keep people on the version they have, offer
them one of our own that is not the newest, send the download elsewhere, which shows that server who
asks, or choose the picture above the release notes, the one thing there without a signature. A new
list ends all of these. That is why `sources-current` may be a secret of the
`update-rollout` environment, which needs no approval, and the others may not.

Make the keys once, on the Mac that signs releases:

```sh
node tools/yuyu/update-keys.mjs
```

It writes six private keys to `~/.yuyu-code-keys/`, a PEM file each that only you can open. It
prints the public keys alone, and keeps them there in `update-keys.json`, as the app's file of that
name holds them. The folder appears only when it is complete, and no key is ever overwritten. Time
Machine leaves the folder out, as it would copy the keys in plain text, and it is outside Desktop
and Documents, which iCloud may sync. A folder named instead may not lie behind a link, where
others can write, or where new folders inherit an access control list. Should a run be killed,
delete the `.yuyu-code-keys.partial-` folder it may leave.

- Before the public keys go into the app's `update-keys.json`, back the folder up encrypted, to a
  drive that is not always connected:

  ```sh
  hdiutil create -srcfolder ~/.yuyu-code-keys -encryption AES-256 /Volumes/<drive>/yuyu-code-keys.dmg
  ```

  It asks for a password: keep that in a password manager, not in the keychain.

- Open the backup once to check it. Then delete every PEM but `release-current.pem` from the Mac,
  since a release needs no other.
- Install the public keys in the checkout and rebuild the client before signing for the first
  time. The signer checks the current release key in this file, and the client uses the keys
  it was built with.

  ```sh
  cp ~/.yuyu-code-keys/update-keys.json src/main/update-keys.json && pnpm build
  ```

  Commit only the public table and use that commit to produce the release files you sign below.

- A release takes the key's file from `release.mjs --key` (see [Releasing](#releasing)). To sign
  files by hand, give the key to the one command that signs:

  ```sh
  (
    set +x
    UPDATE_SIGNING_KEY="$(cat ~/.yuyu-code-keys/release-current.pem)" \
      node tools/workflow/sign-update-files.mjs release/latest*.yml release/install.sh \
      release/yuyu-daemon-sha256sums.txt
  )
  ```

  A shell that traces its commands (`set -x`) prints the key as it passes it on, so `set +x` stays
  with the command. Never put a key in the repository, an `.env` file or a command's arguments. The
  script writes only a `.sig` file beside each file and prints the names it signed.

### Replacing a key

When `release-current` is lost or leaked, `release-next` takes over:

1. Copy `release-next.pem` from the backup into `~/.yuyu-code-keys/`, and replace the key:

   ```sh
   node tools/yuyu/update-keys.mjs --replace release-current
   ```

   The next key becomes `release-current.pem`, and a new `release-next.pem` is made. The folder as
   it was stays beside it, named `.yuyu-code-keys.until-` followed by the time and a unique suffix.
   If installing the new folder fails, the tool restores the old one or prints its exact path and
   a recovery command. The other families' keys do not change, and those kept in the backup alone
   stay there.

2. Put the public keys into the app, commit them, and build the release from that commit:

   ```sh
   cp ~/.yuyu-code-keys/update-keys.json src/main/update-keys.json
   ```

3. Sign the release as above. The order matters: `sign-update-files.mjs` refuses a key that is not
   `release.current` in its checkout. Installed apps take the release, since they know the key as
   their `next`.
4. Back up the new folder beside the old backup, which still has the other families' keys. Then
   delete the `.until-` folder, and again every PEM but `release-current.pem`.

The same goes for the other keys, each by its name:

- `sources-current` and `harnesses-current`: the download host can sign with the old `next` key at
  once, as installed apps take it already. The next release brings them the new pair.
- A `next` key: `--replace release-next` makes a new one alone, and the next release, signed with
  `current` as ever, brings it.

An app that skips the release with a replaced key still takes the one after it, until the `release`
key is replaced again: then it no longer knows either key. So leave time between the two.

When both keys of a family are lost, replace its `next` key and then its `current` one, so that both
are new, in the app's next release:

- `release`: installed apps take no more updates, and people have to download that release from the
  site.
- `sources`: until people update, installed apps keep the list they have, or the built-in one.
- `harnesses`: until people update, installed apps keep the versions and providers they have.

A leaked key stays good in every installed app and daemon that knows it until that one updates, so
release the replacement at once. When both `release` keys have leaked, updates can no longer be
trusted: ask people to download from the site.
