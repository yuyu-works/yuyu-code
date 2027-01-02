# Development

How to build, test and ship the app: `YuyuCode.xcodeproj`, the app in `YuyuCode`, its extensions `YuyuWidgets`, `YuyuShare` and `YuyuNotifications`, and `Packages/YuyuKit`. What the app does is in the [README](../README.en.md). Run these commands from `apps/ios`.

## Building

Xcode 26 or later, for iOS 18 or later (with native Liquid Glass on iOS 26+ and frosted fallbacks on iOS 18).

- Open `YuyuCode.xcodeproj` and run the `YuyuCode` scheme on an iPhone or iPad simulator; a host is added by pairing (below).
- `swift test --package-path Packages/YuyuKit` runs the core tests, and only the core gets tests: the Noise handshakes against the hosts' test vectors, the channel and pairing codes against what the hosts' own code wrote, the relay's ids, messages and refusals against the hosts' relay vectors, the notifications' envelopes, signatures and contents against the hosts' push vectors, `RemoteChannel`, pairing included, the host's signing key kept from its notifications state, its moves to a clearly faster path and the relay standby that takes the session over, against a host in the same process, directly and through relays in the same process, the ways to a remote desktop side by side, on a clock the test moves, through a sponsor's node and peers in the same process, with the node hearing nothing before the user agreed to it, and its picture that stays open while the session resumes and is opened again after its own connection went, unless somebody at the computer ended it, however little of that this device heard, the ranking of a host's paths by their round trips and recent failures, the Yuyu Code account's sign-in, PKCE, token refresh, keychain item, list of signed-in clients and relay token against an account service in the same process, the sign-in to a company server, the check of which server answered it, and its renewals against such a server in the same process, on a clock the test moves, the teams there against the hosts' team vectors and a server in the same process that keeps the record and the keys of a few, with what stays of them when it does not answer or answers something wrong, and with the ways a device gets in, lets others in and leaves, the relay's signed region list, certificate pins, the socket to a pinned node against one on loopback, the ranking of a host's regions by the whole path and the daily round trip report against the hosts' relay vectors, the owner's host-level requests and their results in the shapes the hosts read and write them, the known hosts, the hosts' lists when one of them, or one of its items, cannot be read, the thread state, and the mobile devices' events and flow control, with their H.264 and HEVC records and frames as VideoToolbox's own encoders write them.
- `tools/bench.sh` runs the session benches on a simulator; [Performance](performance.md) says what they measure, with the signposts, the MetricKit reports and the baseline.
- `swift format -i -r YuyuCode YuyuWidgets YuyuShare YuyuNotifications Packages/YuyuKit` formats the code; run it before a commit, since CI does not check formatting. Run core tests and a simulator build locally.
- `node tools/check-counts.mjs` refuses an English text that is wrong for a count of one, such as "1 servers", and any localized format string in `.xcstrings` that mixes positional (`%1$@`, `%#@n@`, substitution `%arg`) and unpositioned (`%@`) specifiers. Give the text a plural variation of its English in the string catalog; callers pass the count and nothing else.
- The app embeds three extensions: `YuyuWidgets`, the widgets for Bots, projects, sessions, plan limits and usage on the Home Screen and the Lock Screen, the controls, the Live Activity of the requests that wait and the one of what you follow, `YuyuShare`, the share extension, and `YuyuNotifications`, the notification service extension that opens what hosts send. They share the App Group `group.com.anzhiyu.yuyucode.ios` with the app, and the widgets and the notification extension share its keychain group, `$(AppIdentifierPrefix)com.anzhiyu.yuyucode.ios`, where they read the device key the app made; the app has the Push Notifications capability too, and Associated Domains for `applinks:code.anzhiyu.com` (below). A signed build needs a team that can register all of these; automatic signing does, adding Associated Domains to the App ID the first time, with the team given on the command line (`DEVELOPMENT_TEAM=…`) or in Xcode, never committed. A few files in `YuyuCode/Theme` and everything in `YuyuCode/Surfaces/Cards`, which draws the widgets and the Live Activities, are members of the widgets too.

Xcode compiles the package sources in place. The app embeds one extension-safe `YuyuKit.framework` in its Frameworks directory and all three extensions link it through their parent app runpath. The framework contains `YuyuKit_YuyuKit.bundle`. `Framework/Bundle.swift` locates it for the app build, while SwiftPM supplies its own accessor for package tests. Add new resource types to the framework target's exclusions so they ship only in the resource bundle.

The app alone links the static `YuyuP2P` target against that framework. Keep the libdatachannel version in the Xcode project in sync with `Packages/YuyuKit/Package.swift`. Linking the package's YuyuP2P product into the app would pull a second copy of YuyuKit into the executable.

The app is SwiftUI. `Packages/YuyuKit` holds what does not draw: the session model and its patches, the typed host client over the `HostChannel` interface, the owner's host-level calls among it (settings, remote access and devices, updates, problem reports), `RemoteChannel`, which pairs with a host from its code and reaches it over its direct addresses and through the Yuyu Code relay with the hosts' encrypted channel (`Remote/`), and keeps the remote desktops that are open for as long as the host keeps the device session, whatever connection that is on, the rule of which way to a computer its remote desktop takes and when the others are tried (`RDViewerRace`, which `RDViewerDial` carries out), the rule by which one whose own connection went is opened again, for as long as somebody watches (`RemoteDesktopReconnect`), what it asks the computer for then and which picture it says it takes the place of (`RemoteDesktopControlClaim`), the Yuyu Code account, which signs in through the website, keeps its refresh token in the keychain and lists and signs out the account's clients, and the sign-in to a company server, which `CompanySession` alone holds and renews for the whole app, each time signed with a key made for that sign-in; both kinds of sign-in check that the server they began at is the one that answered (`Account/`), the teams of whoever is signed in there, which `TeamSync` keeps in step with the server: it checks a team's record, keys and texts (`TeamCrypto/`) before anything of them is shown or kept, holds this device's keys in the keychain, on this device only, and the rest encrypted in files, and shows what it has while the server does not answer. It also takes an invite, asks for this device to be let in and lets others in, by the code that a device shows or by digits that two people compare, takes the user's own devices out again, and makes a team's new keys (`Teams/`), the notifications hosts seal to this device and the Live Activity's attributes (`Push/`), and what the app and its extensions pass through the App Group's container (`AppGroup/`): the widgets' snapshots of sessions, projects, Bots, plan limits and usage, the Bots' faces as pictures the app draws once for every expression, what you follow, the Bots muted for an hour, the share extension's choices, the shares waiting for a draft or to be sent to a Bot, and the hosts' signing keys, which the extensions check notifications with. The app writes all but the shares as its hosts change, and the extensions never reach a host.

`DeviceCache` keeps each host's lists and latest threads on the device, which the app draws until the host answers. `ThreadReadAhead` fills it ahead of a tap: while the user waits for nothing, it reads the sessions they are likely to open next, only over `sessions.snapshot`, which starts no agent and marks nothing as seen.

Every opening of a remote desktop, and every punch, leaves a line in the device's log, under the category `remote`: how each way to the computer went and how long its steps took, how many addresses of which kind each side had, which side it failed on and why, and whether the device was on Wi-Fi, on cellular or behind a VPN. `TraceLine` takes only words written in the app, numbers and the names of an enum's cases, so no address, name or account gets into it, since the user may send the log in with a problem report.

How a terminal's screen joins the host's replay with live output, the same on every client, is in [Terminals](terminals.md).

## Shared parts

Every screen draws with the same parts, which take the desktop's values; a screen keeps no colors, sizes or controls of its own.

- `YuyuCode/Theme`: `Palette`, the color tokens for light and dark, named as the desktop names them (`app`, `desk`, `card`, `subtle`, `ink`, `ink2`, `ink3`, `faint`, `line`, `control`, `primaryBg`, `fox`, `att`, `success`, `warning`, `danger`, the limit, chart and GitHub colors and the rest); `Typography`, the type scale, all of it following Dynamic Type; `Shadows`, the hairline rings and lifts of cards, controls and popovers; the icon catalogs, the icons, always drawn with `Image(icon:)` from `IconImage.swift` (below).
- `YuyuCode/Common/Controls.swift`: `YuyuButtonStyle` with its kinds (`.primary` the blue tint, `.secondary`, `.danger`, `.ghost`, `.quiet`, and `.ink` only for Stop and the first run's Continue) and sizes, `GlassButton`, `AccountAvatar`, `SendButton`. `SoftSwitch.swift` is the switch, the default toggle style. `DotsProgressStyle.swift` is the spinner, the default progress style: a `ProgressView()` without a value draws the nine-dot matrix, as large as its `controlSize`. It cannot read a `tint`, so on a fill or a dark ground give it a color with `loadingInk(_:)`. A sheet or cover that the window itself presents, such as `MainView`'s, does not inherit it and sets it again, as `yuyuSheet()` does.
- `YuyuCode/Common/KitParts.swift`: `Pill`, `KindTag`, `FilterChip`, `Tile`, `Segmented`, `Banner`, `kitCard`, `TabHello`, `SearchField`.
- `YuyuCode/Common/StatusMarks.swift`, also a member of the widgets: one drawing per state, `ProgressRing`, `LimitRing` and `PlanRings`, `PlanProgressRing`, `ContextPie`, `WaitDot`, `DoneCheck`, `CountBadge`, `UnreadDot`; the nine-dot matrix is `DotMatrix`, the Workflow ring `TaskRing`, a computer's connection `ConnectionMark`.
- `YuyuCode/Common/ListParts.swift` and `FormParts.swift`: rows, section titles, the white card with its hairline and the form pages; `RowLink` is the row that opens a page and draws its own end, since iOS 18 adds its chevron to a `NavigationLink` in a list even with `navigationLinkIndicatorVisibility(.hidden)`; `Compat.swift` iOS 26 / iOS 18 compatibility wrappers for Liquid Glass, navigation subtitles, toolbar spacers and safe-area bars; `MenuCard.swift` the menus on glass; `SheetParts.swift` sheet headers, footers and the answer dock; `ToastView.swift` the toast.
- `YuyuCode/Main/TabTopBar.swift`: the four tabs' top bar, with the account, the computer scope and the tab's actions; `ComputerPicker.swift` is the scope's sheet, opened by a tap, and its system menu, opened by a long press.

A Debug build launched with `-KettuGallery YES` (`xcrun simctl launch <simulator> com.anzhiyu.yuyucode.ios -KettuGallery YES`) opens a page of every part instead of the app, to compare with the design; it is not in a Release build. `-KettuGallery you -KettuGalleryPage <name>` opens one page of You (`YuyuCode/Settings/YouGallery.swift`), of a made-up company server (`YuyuCode/CompanyServer/CompanyGallery.swift`) or of its teams (`YuyuCode/Teams/TeamGallery.swift`, and `TeamFlowGallery.swift` for the pages that cover the screen while a device comes to a team), such as `add-check`, `company-down`, `teams-home` or `teams-let-new-fill`; the company ones need `YuyuBrand.TEAM_INSTANCES` on, which stays off in commits.

To open the sharing drawer on offline data, launch a Debug build with `-KettuGallery share -KettuShare code`. Replace `code` with any iOS case ID in `Packages/YuyuKit/Tests/YuyuKitTests/Resources/cases.json` (skip entries with `only`). For example, `new-two` offers both publishing destinations and `update-failed` shows a retry. Add `-KettuShareTap c`, `-KettuShareTap p` or `-KettuShareTap g` to select Access code, Private or Public once after the drawer opens. The gallery simulates the computer's reply and accepts an automatic switch to Public locally.

On a fresh simulator, `-KettuGallery you-signedout -KettuGalleryPage interrupted` opens You without computers and restores a synthetic interrupted artifact preview from a temporary directory. Follow the notice or open Report a problem, leave the optional field empty and tap Review. Export to Files and check that `description.txt` matches the preview and only `device.json` accompanies it. Cancel and reopen the form to check that the summary is still available. This fixture disables submission.

For two independent events, use `interrupted-older` or `interrupted-newer` as the page. Add a note to the interruption and leave the form. Open the new notice for a synthetic iOS crash report, add different details and leave again. From You, open Report a problem and select each unsent report. Each export should contain only its own summary and note. Only the iOS event offers the synthetic diagnostic, initially unchecked. Switching events clears the attachment selection. Neither fixture has computers or allows submission.

On a fresh simulator, `-KettuGallery you-signedout -KettuGalleryPage interrupted` opens You without computers and restores a synthetic interrupted artifact preview from a temporary directory. Follow the notice or open Report a problem, leave the optional field empty and tap Review. Export to Files and check that `description.txt` matches the preview and only `device.json` accompanies it. Cancel and reopen the form to check that the summary is still available. This fixture disables submission.

For two independent events, use `interrupted-older` or `interrupted-newer` as the page. Add a note to the interruption and leave the form. Open the new notice for a synthetic iOS crash report, add different details and leave again. From You, open Report a problem and select each unsent report. Each export should contain only its own summary and note. Only the iOS event offers the synthetic diagnostic, initially unchecked. Switching events clears the attachment selection. Neither fixture has computers or allows submission.

With `-KettuGallery remote-desktop` it opens Remote Desktop on a painted computer, so that its controls can be tried without a paired one, and `-KettuRemoteLog <file>` writes down what each gesture would have sent. `RemoteDesktopGallery.swift` lists the other states it can show.

`-KettuGallery cards -KettuCards <page>` draws the widgets, Live Activities, islands and Siri's snippets from the same views and samples as the extension, since a simulator's Home Screen is slow to set up: `bot`, `project`, `sessions`, `limits`, `overview`, `lock`, `live`, `live-background`, `follow`, `island`, `siri` and the rest in `YuyuCode/Surfaces/CardGallery.swift`, with `-KettuCardLook tinted` or `clear` for the Home Screen's other looks. `-KettuGallery system` writes the samples where the real widgets and the share sheet read them, and `-KettuLive request,follow-bot` starts real Live Activities.

`-KettuGallery panel` opens one computer whose main session has every tool in use; `-KettuPanelThread done`, `running`, `queue`, `stopped`, `failed`, `mentions` or `asks` gives it that thread (`YuyuCode/Session/SessionGallery.swift`). `-KettuGallery subagents` has sub-agents in every state, and `-KettuSubagents` names the page to open (`YuyuCode/Session/SubagentGallery.swift`).

`-KettuGallery refs` opens a thread on made-up computers that names sessions and Bot requests, with every status mark; `-KettuRefPage edges`, `sent`, `long`, `live` or `bot` opens the other cases (`YuyuCode/Session/ReferenceGallery.swift`). On a new simulator add `-localNetworkNoteShown YES`, or the computers wait for the first launch's note.

`-KettuGallery flow` opens Home on a conversation that suggests a workflow; `-KettuFlowTask quick`, `active`, `stopped`, `past` or `done` starts it, and `-KettuFlowOpen source` or `timeline` goes straight to the conversation or to the workflow (`YuyuCode/Workflows/FlowTaskGallery.swift` lists the other states).

`-KettuGallery home-gaps` opens Home on two connected computers of which one sends sessions that cannot be read until Retry, and the other agents that cannot until Retry and a project that never can (`YuyuCode/Home/HomeGallery.swift`). `-KettuGallery home-offline` opens it on two computers that cannot be reached and whose lists this device never had; a try takes two seconds.

## Icons

The icons are the desktop's set, Hugeicons, drawn at the desktop's 1.8 stroke and kept as custom SF Symbols in the asset catalogs under `YuyuCode/Theme`, so they take a color, follow the text size and work in the extensions too. Draw one with `Image(icon: .name)` (`YuyuCode/Theme/IconImage.swift`), never `Image(.name)`: it is hidden from VoiceOver, which would otherwise read the asset's name, so a button whose label is only an icon needs `.accessibilityLabel`, and an icon that means something on its own takes `Image(icon: .name, label: Text("…"))`. In a `Label` with a title, `Label("…", image: .name)` is fine; in a system menu, which tints template images with the accent, `Image(icon: .name, tint:)` and `Image(host:tint:)` draw in one fixed color; only what belongs to the system, such as Face ID or the status bar, stays an SF Symbol. To add one, put `"name": "HugeiconsExportName"` in `tools/icons/icons.json` (or `{ "icon": "…", "fill": true }` for a filled one) and write the catalog again from the Yuyu Code repository with desktop dependencies installed:

```sh
node tools/icons/generate.mjs ../..
```

It writes every symbol at the small, medium and large scales, the name tables in each target’s `IconNames.swift`, and the gallery's list of icons, `YuyuCode/Common/KitGalleryIcons.swift`.

The app includes all four icon catalogs. For an icon used in an extension, list it in `tools/icons/extensions.mjs` under `widgets`, `share` or `shared` (including icons for shared views), then regenerate. Xcode checks typed references against each extension’s own catalogs. Run `node tools/icons/check.mjs` to check the runtime mappings and files.

## Moving pictures in the island

The global Live Activity takes its working count from the unfiltered Overview widget. Notification preferences still decide which session it shows. When a single computer takes over updates in the background, the extension uses the saved Overview total if it is positive, covers that computer and is less than 30 minutes old. Otherwise it keeps the pushed count. Activities for a Bot, project or session the user follows keep their own counts.

Whether a session works, waits on background tasks or has ended is `SessionSummary.work` in YuyuKit, from its status and the `stillRunning` its host sends. A session that replied and left commands, sub-agents, monitors or workflows running is neither running nor done: its Live Activity says how many tasks remain until the last one ends. Scheduled wake-ups do not count, and a host that sends no `stillRunning` leaves only the status. While the app is closed the computer pushes the same state, but only to an app that registers with Live Activity version 3 or later (`PushTarget.liveActivityVersion`); an older computer takes the higher number as it takes 2. One reply alerts once.

The times a host sends are its own clock's, which may be minutes off this device's. `HostClock` in YuyuKit reads the difference from each snapshot's `hostNow`, one for each host; anything that counts from such a time to now goes through `host.clock`, with `local(_:)` for the start or `hostTime(_:)` for now. What counts down to such a time does too, with `secondsLeft(until:at:)`; a request to confirm a device says how long it has left instead (`DiscoveryConfirm.endsAt(arrived:)`). The App Group's files hold this device's times, except in a Live Activity a host sealed, which the extension corrects with the offset kept in `push-hosts.json`.

The system freezes SwiftUI's animations in a Live Activity, but a timer's text goes on by itself. `YuyuCode/Surfaces/Cards/Flipbook.swift` uses that: `YuyuWidgets/Fonts/YuyuBeat.ttf` writes a timer as a square that is there in even seconds and gone in odd ones, and such timers, each begun a little later, are the masks that turn the pages of a Bot's face and of the running dots in the closed island. The island stays still by default so animation timers do not keep redrawing a Live Activity mirrored in the Mac menu bar. How many pages a second is the user's choice in Settings › Notifications (`IslandMotion`); the opened island, the Lock Screen, a dimmed screen and Reduce Motion hold still. The font is written by

```sh
python3 -m venv .venv && .venv/bin/pip install fonttools
.venv/bin/python tools/island-beat/make-font.py
```

The system keeps a Live Activity as an archive of its views and ends an activity whose archive is too large: the limit is about 2 MB. Each page costs up to two timers of about 5 KB for every appearance the system draws, so measure after adding pages, or places that move. On a simulator, `-KettuGallery system -KettuLive follow-bot -KettuIslandMotion smoothest` starts the largest one; the archives are in the widget extension's container under `SystemData/com.apple.chrono/activities`, and a refused one is logged by `chronod` as `archiveTooLarge`. To see the island move, record it with `xcrun simctl io <simulator> recordVideo`; `screenshot` leaves the island out on some simulators.

## Agent marks

`AgentMark` draws each harness's mark as the desktop does, from `YuyuCode/Theme/AgentMarkArt.swift`: every mark of the desktop's set, in full color and in one color, as layers of SVG path data with their transforms, colors, gradients, strokes, blur and clip, each with the source and license of its artwork. A harness the desktop has no mark for shows its initial on a tile. After the desktop adds or changes a mark, write the file again from the Yuyu Code repository with desktop dependencies installed:

```sh
node tools/agent-marks/generate.mjs ../..
```

It renders each mark's component, takes the brand colors from the desktop's tokens in light and dark, turns any text into outlines with the Mac's fonts (`tools/agent-marks/text.swift`) and formats the file. The gallery (`-KettuGallery YES`) shows every mark.

## Bot avatars

`BotFigureView` draws a preset Bot as the desktop does, in its set: the geometric monsters, which can wear an outfit, or the plush blobs. The shapes are in `YuyuCode/Bots/BotFigures.json`, compiled from the desktop's figure components for every set, preset, state and outfit at the two sizes the desktop draws; up to 30 points it draws only the face. A color names the part of the palette it takes, so one figure serves every palette. The plush felt is a pair of gray images per shape in `Resources/Assets.xcassets/BotFelt`: a mask the body color shows through, and the light and shade over it. After the desktop changes a figure, write them again from the Yuyu Code repository with desktop dependencies installed:

```sh
node ../../tools/yuyu/bot-figures.mjs
node ../../tools/yuyu/bot-felt.mjs
```

The first also writes the names of the sets, outfits and characters into `Resources/Yuyu.xcstrings`, and CI checks its output. The second paints the felt in Chrome, whose canvas drawing differs a little between machines, so it runs by hand when the felt or a plush shape changes.

### Check Bot avatars during navigation

Launch a Debug build on an iPhone with `-KettuGallery bots -KettuBotsLong YES`.

1. In All, expand Dev's chats and open **Widget ideas**. Swipe back from the left edge and hold a third of the way across. Each avatar should stay with its own page, with no extra avatar over the messages.
2. Drag back to the left to cancel. Check that the header avatar stays in place and tapping it opens About. Return to the chat and finish a back swipe. Check that the row still shows Dev's avatar and expression.
3. Open Dev's main chat and drag the messages up to collapse the header. Repeat the partial swipe and cancel, then drag the messages down to expand the header and use the back button. Repeat with Reduce Motion on.

## Host messages

A host sends most of the text it writes for the user, such as a failure's notice, a notification or what an always-allow remembers, with the key and params of that text beside it. `HostMessage` words it in the language the app shows, when it is shown, so it follows a switch of language; a key the app does not know, or one that lacks a param, leaves the host's own words. The text is in `Packages/YuyuKit/Sources/YuyuKit/Resources/HostMessages.json`, written from the desktop's catalogs. After that text changes, write it again from the Yuyu Code repository with desktop dependencies installed; CI checks it:

```sh
node ../../tools/yuyu/host-messages.mjs
```

## Notifications

From protocol 4 a host whose welcome offers `push` takes this device's APNs token, its Live Activity tokens and its choices over the channel, with `notifications.get` and `notifications.set`, and posts each notification to the project's push gateway sealed to the device's key and signed with its own. The app sends its token with each host's choices on every connection, the sandbox's for a build signed for development and production's for one signed for distribution, as the embedded provisioning profile says; `YuyuNotifications` opens each envelope with the device key and shows the host's title and body, or the fallback text the push names (`push.fallback.title`, `push.fallback.body`, and for a Live Activity `push.activity.title`, `push.activity.body`, all in the app's string catalog). Answers from a notification run in the app in the background, on a connection of its own. An answer typed under a question that no longer waits, or that did not reach the host, stays in a notification of its own (`PushNotice.typed`), which neither a withdrawal nor the app's tidying takes away; opening it puts the text into the session's composer when that is empty, and leaves the notification there when it is not.

The simulator gets a real sandbox token, but Apple delivers to it only pushes signed with the project's key, so test with simulated pushes, built as the gateway builds them from a host's request, and `xcrun simctl push <simulator> com.anzhiyu.yuyucode.ios <payload.json>`. Simulated pushes skip the notification service extension, so a notification shows the fallback text unless its payload is what the extension would have shown, and `simctl` refuses Live Activity pushes, whose views show only once the app starts an activity itself.

## Pairing links

A pairing link, `https://code.anzhiyu.com/pair#…`, opens the app on an iPhone that has it, as a universal link: the app is associated with `code.anzhiyu.com`, and the website serves `/.well-known/apple-app-site-association` there naming the app's team and bundle id and the `/pair` path. From the welcome page or the tabs, the app opens the same review for universal links and `yuyu://pairing#…`, after Face ID when locked. A full code is decoded locally. A short code requires **Look up online** first. In both cases the user must review the addresses and tap **Pair** before any connection. Cancelling or replacing the link discards that decision. Scanning and pasting are still direct actions. Apple reads the website's file through its CDN when the app is installed, so a build signed by a team other than the one the file names opens the links in Safari, which goes on to the hosted web client's pairing page. The simulator does the same without a live association, so it pairs by pasting the link.

An invite to a team opens the app as `yuyu://team/invite/…`, which the invite's page on the web offers, once `YuyuBrand.TEAM_INSTANCES` is on. The app asks only the server in use what the invite is for, and takes it after **Join team** and not before. A link of a server that this device does not know leads to adding that server first. The web link and the bare code are for pasting, from the computer picker or the home of a company server without teams.

## Pairing a simulator with a host

The simulator has no camera, so it pairs from the code's link:

1. On the host, turn on remote access: in the desktop app, **Settings › Remote access**, then **Add device**, and **Copy** the link; with the daemon, `yuyu pair --link` prints it.
2. Put the link on the simulator's clipboard: `xcrun simctl pbcopy booted <<< 'https://code.anzhiyu.com/pair#…'`.
3. In the app, tap **Connect on this network only** on the welcome page, or **Add a computer** in Settings, then **Paste**, and confirm on the host.

Or hand the app the code itself: `xcrun simctl openurl booted 'yuyu://pairing#…'`, with what follows `#` in the link; iOS asks before it opens the app.

The simulator shares the Mac's network, so a host on the same Mac is reached at the addresses its code carries. A system proxy on the Mac takes the app's connections too, so a host it cannot reach needs to be among the proxy's exceptions.

Build it signed, as a run from Xcode is (signed to run locally), or on the command line with `CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM=`: a build with `CODE_SIGNING_ALLOWED=NO` has none of the app's entitlements, so it has no App Group container and no shared keychain group.

A host's answer that cannot be read, or a request that fails, is a line in the log under `com.anzhiyu.yuyucode.ios`, category `remote`: the method, the stage it failed at (`receive`, `inflate`, `parse` or `decode`), the error code and the time since the request, such as `sessions.list failed at parse: 3840, after 412 ms`. It never holds what the host sent.

## Signing in and the relay against local services

A Debug build reaches the account service and the relay named by a launch argument or the environment instead of the project's: `-KettuAccountURL http://localhost:<port>` (or `KETTU_ACCOUNT_URL`), the origin that serves `/signin/app/` and `/api/`, and `-KettuRelayURL http://localhost:<port>` (or `KETTU_RELAY_URL`), the main relay. A local relay signs its region list with a key of its own, which the app takes from `-KettuRegionKeys <id>=<base64url public key>` (or `KETTU_REGION_KEYS`), only when the relay is not the project's. Start your local services (such as a local [`KettuAI/relay`](https://github.com/KettuAI/relay) instance), then launch with `xcrun simctl launch <simulator> com.anzhiyu.yuyucode.ios -KettuAccountURL … -KettuRelayURL … -KettuRegionKeys …`. A Release build always uses the project's services.

## The example

The welcome page offers an example until a computer has been paired. It is a second `AppModel`, made with `sample: true`, whose computers answer from `Packages/YuyuKit/Sources/YuyuKit/Sample`, so it makes no request, and `SampleDefaults` puts back every setting it changed, at exit or at the next launch. A new page or request is refused in it until `AppRoute.sampleAnswer` or `SampleChannel` allows it. A new file, notification or network call outside them has to check `isSample` itself.

## Channel fixtures

`Packages/YuyuKit/Tests/YuyuKitTests/Resources/channel-fixtures.json` holds frames and the IK and IKpsk1 handshakes written by the hosts' own code, `pairing-codes.json` the pairing codes their `encodePairing` writes, with and without relays, and texts their `decodePairing` refuses, `discovery-vectors.json` the handshake, commitment and confirmation codes of the hosts' pairing within one account, `relay-vectors.json` and `push-vectors.json` are copies of the hosts' relay and push vectors, `session-proof.json` the vectors every client of a company server checks its signed token requests with, and `noise-vectors.json` is the hosts' copy of cacophony's test vectors. After the hosts' channel, pairing codes, pairing within one account, relay or push vectors change, write the fixtures again from a checkout of the public repository, with Node.js 24 or later:

```sh
node --experimental-transform-types --import ./tools/channel-fixtures/register.mjs \
  tools/channel-fixtures/generate.mjs ../..
```

## Page runtime

`YuyuCode/Resources/page-runtime.js` is the hosts' artifact page runtime, which gives a page `kettu.use`, bundled into one script that the app puts first in each HTML file of an artifact it serves. Its first line names the commit it was built from. After the hosts' runtime changes, build it again from the Yuyu Code repository with desktop dependencies installed:

```sh
node tools/page-runtime/generate.mjs ../..
```

## Uploading to TestFlight

A build goes to TestFlight only when the maintainer says so. It needs the app's record in App Store Connect for `com.anzhiyu.yuyucode.ios`, and Xcode signed in with an account of the team that may upload builds (App Manager or Admin).

```sh
xcodebuild -project YuyuCode.xcodeproj -scheme YuyuCode -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/YuyuCode.xcarchive \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> archive
xcodebuild -exportArchive -archivePath build/YuyuCode.xcarchive -exportPath build/export \
  -exportOptionsPlist tools/ExportOptions.plist -allowProvisioningUpdates
```

- The export signs the archive for distribution, creating the Apple Distribution certificate and the App Store profiles the first time, and uploads it.
- The version and the build number belong to the project, so the app and its extensions share them, and the export leaves them alone (`manageAppVersionAndBuildNumber` is off). `CURRENT_PROJECT_VERSION` is one integer: raise it by one for every upload, since App Store Connect refuses a build that is not numbered above the version's last one. It goes on from 2544, after the last three-part number, 2543.0.36. `MARKETING_VERSION` stays the same from upload to upload and changes only when the maintainer says so. In the same commit that raises the build number, add that build's entry to the top of `Packages/YuyuKit/Sources/YuyuKit/Resources/ReleaseNotes.json`; `node tools/release-notes.mjs` (also run in CI) fails otherwise.
- The app target sets `INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO`, so App Store Connect does not ask about export compliance for each build: the channel's encryption is CryptoKit's alone (Curve25519, AES-GCM and SHA-256), which needs no documentation. Revisit it if the app ever carries cryptography of its own.
- App Store Connect refuses a build whose binaries use a required-reason API (user defaults, file timestamps, system boot time, disk space, active keyboards) that their bundle's `PrivacyInfo.xcprivacy` leaves out. The app, its extensions and the shared framework each carry one in their own bundle. When code starts using one of these APIs, declare it in the manifest of every bundle whose binary uses it, YuyuKit's code included. Run `node tools/check-privacy.mjs` to verify every target's manifest against its compiled and linked Swift sources.

Then send the build to the public group, which waits until App Store Connect has processed it, sets its What to Test, adds it to the group and submits it for Beta App Review:

```sh
node tools/testflight.mjs --notes en-US=<file> --notes zh-Hans=<file>
```

- It signs in with an App Store Connect API key, the newest key file in `~/.appstoreconnect/private_keys`. An individual key (Generate API Key on your profile in App Store Connect, saved as `ApiKey_<key id>.p8`) needs nothing else; a team key (`AuthKey_<key id>.p8`) also needs `ASC_ISSUER_ID`.
- It takes the newest build of the project's `MARKETING_VERSION` that the group does not have yet; `--build`, `--version` and `--group` pick another, and `--dry-run` only reports what it would change.
- Before anything else it checks the notes: at most 4000 characters, and none App Store Connect refuses (`<`, `>`, `⟨`, `⟩` and control characters; line breaks are fine). It names each character and its lines. `tools/testflight-notes.mjs` holds the list, for this and for the workflow; add to `REFUSED` when App Store Connect refuses another.
- `--distribute-only --build <number>` gives out a build that is already uploaded and processed. When App Store Connect does not have it or has not processed it, the command says so and stops; it never waits or takes another build.
- A build of a version Beta App Review approved reaches testers within minutes; the first build of a new version waits for the review.

Test both scripts, without App Store Connect or a key, with:

```sh
node --test tools/testflight.test.mjs tools/check-privacy.test.mjs
```
