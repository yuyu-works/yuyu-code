# Development

How to build, test, benchmark, and sign Yuyu Code for Android. What the app does is in the [README](../README.en.md). Run these commands from `apps/android`.

## Modules

- `:yuyu-kit`: Pure Kotlin JVM core library implementing Noise_IK / IKpsk1 encryption (`BouncyCastle`), direct TCP (2-byte length header) + WebSocket relay + self-hosted pinned relay (`OkHttp`), multi-region RTT discovery, pairing codes (`v1`–`v3`), same-account discovery, end-to-end push decryption, incremental `ThreadState` patches, read-ahead of likely-to-open sessions over `sessions.snapshot`, full RPC clients (`HostClient`, `TerminalClient`, `MobileDeviceClient`), offline `DeviceCache`, and 18-language syntax highlighting. Verified against all shared protocol test vectors.
- `:app`: Native Jetpack Compose + Material 3 UI (`com.anzhiyu.yuyucode.android`, `minSdk = 26`, `targetSdk = 36`) covering Welcome onboarding, Home session tree & Needs You inline approvals, streaming Session view with desktop-style Model Picker & request cards, Bots tab & workbench, Workflow Tasks (Timeline + interactive Flowchart canvas), Files / Changes / VT100 Terminal / Remote Devices / Board / Sub-sessions / Model Requests panels, sandboxed Artifacts gallery & viewer (`page-runtime.js`), in-session GenUI renderer, Routines, Usage & Plan Limits charts/heatmap, Computers / Live Load / CameraX+ZXing QR pairing, Marketplace, You & Settings (6 app icons, instant EN/ZH switching, 7 text sizes, biometric lock), Share target, Notifications + Live Updates, and Jetpack Glance widgets.
- `:macrobenchmark`: Macrobenchmarks of startup and of a long session, and the generator of the app's Baseline Profile and Startup Profile ([docs/performance.md](./performance.md)).

`DeviceCache` keeps each host's lists and latest threads on the device so the app draws them until the host answers, and `ThreadReadAhead` fills it ahead of a tap: while the app is in the foreground on a known network with Data Saver off and the user waits for nothing, it caches the 30 highest-ranked eligible sessions on unmetered networks or 10 on metered networks using only `sessions.snapshot`, which starts no agent and marks nothing as seen.

## Building & Testing

With JDK 17 (`JAVA_HOME`) and the Android SDK (`ANDROID_HOME`):

```sh
./gradlew :yuyu-kit:test :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

Launch with the built-in offline demo host (Debug builds only):

```sh
adb shell am start -n com.anzhiyu.yuyucode.android/com.anzhiyu.yuyucode.android.launcher.DefaultIcon --ez kettu_demo true
```

### Offline sharing drawer

On a fresh offline emulator, launch a Debug or benchmark build with any of the 34
`id` values from [the sharing cases](../yuyu-kit/src/test/resources/share-page-cases.json).
The drawer uses synthetic data. Copy, Send, Open and Settings never touch the
clipboard, other apps or a computer. Tap the background after dismissing to reopen it.

```sh
adb shell am start -S -n com.anzhiyu.yuyucode.android/.launcher.DefaultIcon --es yuyu_share_case code-watch
adb shell am start -S -n com.anzhiyu.yuyucode.android/.launcher.DefaultIcon --es yuyu_share_case private-auto --es yuyu_share_tap c
```

The optional tap runs once after a second. Use `p` for Private, `c` for Access code,
or `g` for Public. Live examples simulate a 400 ms reply. From `public-auto-watch`,
drag across Access code to Private and hold, then release. Drag back and cancel
the confirmation. Check `code-watch` in dark mode and `new-two` and `changing`
in both languages with large text, landscape and a tablet. Scroll to the last action
and use Back to dismiss. Release builds ignore both extras.

```sh
./gradlew :yuyu-kit:test --tests '*SharePageTest*' --tests '*ShareRequestTest*'
```

### Pairing lifecycle tests

Use a fresh, disposable Android emulator with outbound networking blocked and loopback
available. Set `PAIRING_EMULATOR` to its adb serial. The suite opts in explicitly, requires
an empty host store and signed-out app, and changes the test app's preferences.

```sh
./gradlew :app:assembleDebug :app:assembleDebugAndroidTest
adb -s "${PAIRING_EMULATOR:?}" install -r app/build/outputs/apk/debug/app-debug.apk
adb -s "$PAIRING_EMULATOR" install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s "$PAIRING_EMULATOR" shell am instrument -w -e isolatedPairing true \
  com.anzhiyu.yuyucode.android.test/androidx.test.runner.AndroidJUnitRunner
adb -s "$PAIRING_EMULATOR" logcat -d -s PairingRace:I
```

To check process death, run only
`PairingLifecycleTest#cancelWhileIssuingCannotLeaveAHostOrUseLateCredentials`
with `-e pauseAtWelcome true`. Force-stop the test app when it pauses and relaunch it.
Only the unrelated fixture should remain in `files/known_hosts.json`. Discard the
emulator after the interrupted test.

### Company sign-ins

A sign-in to a company server is renewed without the browser where the server offers it (`session` in
`GET /api/v1/instance`, read again before each sign-in). `CompanySession` in `yuyu-kit` does the
renewals: the app has one for each server's encrypted store, however many parts of it use that server.
`SessionKey` signs the requests with a key made for that one sign-in. A company server has to say that its
`mode` is `self-hosted`. Any other answer counts as one that cannot be read, and nothing of it is saved.

Every sign-in checks which server answered: `iss` in the callback has to be the address the sign-in began
at, which is kept with its `state`. Only the app's own account service may leave it out. A callback with
another `state` is the answer to another sign-in: it is passed over, and this one goes on waiting.

`CompanySessionTest` runs the kit against `FakeCompanyServer`, which keeps the real server's rules and
answers. `SessionKeyTest` compares the signatures with `session-proof.json`, the vectors the server and
the other apps check theirs against. Company servers are off in released builds
(`YuyuBrand.TEAM_INSTANCES`).

### Teams

`kit/teams` in `yuyu-kit` reads the teams of a server, and the pages in `app/ui/teams` only show the
`TeamView` it makes. `InstanceManager` has one `ServerTeams` for each server, which goes with whoever is
signed in there. It asks over that server's own sign-in, so the rules for company servers hold here too.

`TeamSync` reads a team. Nothing is shown or kept before `kit/teamcrypto` has checked it. What does not match
stops the team, or only the project it is about, until `TeamDirectory.resync` finds that all of it does. The team
also stops when one of its own records names another last record for a project than this phone has. A server
that has fewer of the same records than the phone is only behind, and changes nothing. What could not be read is
told apart from what is not there: a view says so with `isRepositoryRead`, `areResourcesRead` and `lacksTexts`.

One reading of all teams makes at most 100 requests, as a sign-in has 120 in a minute for the whole app. The
next one goes on from there, and begins with the teams that had no turn. A server that was asked enough for
now does not show as out of reach.

What was checked stays in `TeamStore`, encrypted, so that a team can be read without its server. The keys are
in a store of their own for each server. Neither is part of a backup (`CredentialBackupTest`). Both are cleared
when the checked records say that this phone is out of the team, and when the server has no such team for this
account. A team record read that returns HTTP 409 with `restore_replay_mode` keeps that team's data intact.
For older servers, a missing team still triggers the server-wide restore probe. The phone keeps the last
restore date until the team's records catch up. Signed removals take effect immediately. For a missing
member, the phone waits a week from the last restore reply. After a restart it corrects any future date
and requires two checks at least ten minutes apart before acting on a continued absence.

The week and the ten minutes between automatic retries use elapsed time, including sleep. Other teams
keep their usual schedule. Automatic reads pause in the background or offline and resume immediately
in the foreground with a connection. Manual refreshes and changes bypass the retry delay.

What the user does in a team also begins at `TeamDirectory`: joining it, asking for this phone to be let in,
comparing digits, letting in or revoking a device, changing a key. A call ends with null, or with the
`TeamTrouble` that stood in its way, and pages then show what the records say rather than what was asked for.
Nothing is signed or handed over while the server is behind this phone, is being put back or does not list the
team. The phone's own request (`OwnRequest`) is kept with the keys before the server hears of it, and it compares
digits with one other device only. After one that was turned down or did not pass, or once this phone was out of
the team, the next ones have no code to scan and go by digits. A phone hands over the keys it still owes to
devices it let in before it takes itself out. `TeamWork` keeps what was begun while pages come and go, and goes
on once the server answers, the user has signed in or the team has its new keys. A page that waits for somebody
asks one thing at a time (`TeamDirectory.lookAtRequest` and `lookAtWaiting`), and the team is only read once
there is news.

Whoever lets in somebody new also gives them what the records name already: what the team and its projects are
called, their repositories, and which skills and prompts are in use or withdrawn. The older texts of these are
not among it. When somebody or some device is out, any phone in the team can sign that with a new key
(`TeamKeyChanges`), for the team first and then for its projects. What the server does not take from this phone
is left to other devices for ten minutes. Until a device is out by the records too, it shows as on its way.

In the app, `AppTeams` holds what the user is about to do as a `TeamErrand`, and `TeamErrandPages` shows it over
everything else. Joining has a route of its own (`JoinPages`), as an invitation can also be opened before
there is an account. `OpenInvitation` keeps that invitation in memory alone. A link to one that is opened during
an errand waits for the end of it. The code of a device that asks to be let in is taken from any camera in the
app (`AppModel.openApprovalCode`), and never from pasted text.

The tests run all of it against `TeamWorld`, a server with made-up people and devices that signs and seals
its content like the real one. Teams are off where company servers are.

## Regenerating Shared Assets

Install desktop dependencies at the repository root before generating shared assets.
The string tool reads the checked-in Kotlin table and applies the same rules as an upstream sync.

```sh
node tools/icons/generate.mjs ../..
node tools/agent-marks/generate.mjs ../..
node ../../tools/yuyu/android-strings.mjs
node tools/page-runtime/generate.mjs ../..
node ../../tools/yuyu/bot-figures.mjs
node ../../tools/yuyu/bot-felt.mjs
node ../../tools/yuyu/host-messages.mjs
```

`bot-figures.mjs` compiles the desktop's Bot avatar figures into `app/src/main/assets/bot-figures.json`
and writes their names into `ui/bots/BotFigureText.kt`. `bot-felt.mjs` paints the plush felt into
`app/src/main/assets/bot-felt/` in Chrome; run it when the felt or a plush shape changes.
`host-messages.mjs` writes the words for what a computer sends into the iPhone kit, from where the
build of `yuyu-kit` copies them.

The Android sync uses the checked-in Kotlin table, including Yuyu Code's translations.
Use `node ../../tools/yuyu/android-strings.mjs --check` to check branding and
`node tools/l10n/check-zh.mjs` to find missing Chinese keys. The upstream generator
accepts a local iOS source directory and `--check` to compare unbranded output.

## Texts with a Count

Pass the count to `YuyuStrings.tf`, and give a text that reads differently for one its form in `app/src/main/kotlin/com/anzhiyu/yuyucode/android/app/CountForms.kt`. Check for missing forms and manually interpolated counts with the following command.

```sh
node tools/l10n/check-counts.mjs
```

## A Computer's Times

The times a computer sends are its own clock's, which may be minutes off the phone's. `HostUiState.clockOffsetMs` is the difference, read from session snapshots. Read such a time with `phoneTime()` before it is compared with now, or compare it with `hostNow()`. A request to confirm a device says how long it has left instead (`DiscoveryConfirm.endsAt`).

## Terminals

[terminals.md](./terminals.md) has the rule for joining a terminal's replay with the output that follows it.

## Release & Signing

The nested upstream workflow does not publish Yuyu Code. For a local signed build, `tools/sign.sh`
produces `YuyuCode.apk` and `YuyuCode.aab`. Keep signing data outside the checkout.
