# Performance

A change made for speed posts the same bench's numbers before and after it, on the same device, in its pull request.

## The session benches

```sh
tools/bench.sh [simulator id] [all|scroll|stream|memory|idle|code|open|home|usage|hand|live|busy|launch]
```

builds the Debug app, installs it on the simulator (the booted one by default) and launches it with `-KettuBench`, which opens the panel gallery's computer on a generated thread with no real data (`YuyuCode/Bench/BenchThread.swift`): about 2,250 entries over 100 turns, most of them tool calls, each turn ending on a reply long with code, a table and maths of its own (a formula on lines of its own and six within the text, all naming the turn), the last turn still running. Each turn also has the cards of a sub-agent and of a session its agent started, every other turn a workflow step's report card, and every fourth turn opens on Kettu's report that a started session's turn ended, the one two turns on from it on a message from another session, rather than on the user's message; these rows read the summaries of the gallery's other sessions. Once the thread is drawn, and until both benches end, two of those sessions send their summaries in turn every 500 ms, as the host does while they work, and:

- **scroll** moves the thread's list 40,000 pt up from its end and back down at 30 pt a frame, from a display link, which the session screen takes for a finger's drag;
- **stream** plays the rest of the running turn into it as the host would send it, the cards of the sessions it starts and steps that start and end, each followed by the session's summary as the host sends one (20 in all), and replies 16 characters every 50 ms, while the thread follows its end. It also counts the bytes the device cache writes from the turn's start to 3 s after its end (`streamCacheBytes`; in these benches the computer has a cache of its own, in a new folder each launch, as a paired one has) and the code blocks' parses started meanwhile (`streamCodeParses`; the turn's reply has one code block).

`memory` runs on its own: it reads the app's footprint (`phys_footprint`, what iOS counts against the app's memory limit) at Home, with a session of six full-size screenshots on screen as thumbnails, back at Home, with a session whose replies name six full-size screenshots on screen as pictures, back at Home, then back at Home after each of 20 sessions of 25 turns opened from Home in turn until its live thread is drawn, and a few seconds after the last. The computer's side makes each session when it is opened, so it keeps none of what the app reads.

`idle` runs on its own too: it opens a session whose turn is over, with Ultracode on so its name's light runs in the composer, and once it settled takes the main thread's CPU time over 30 s.

`code` runs on its own as well: in a session at work it streams a reply that prints a long module, about 20 KB in one code block, 600 characters every 250 ms, as an agent prints a file, and counts the block's Tree-sitter parses started and the most that ran at once, with the main thread's and the whole app's CPU time from the reply's start to 3 s after its end. The computer has no device cache in it.

`open` saves seven sessions of 30 turns on the device, more than it keeps of one, then opens six of them from Home in turn, as a tap does, and again once their threads were let go, while the computer takes 150 ms to answer each call or batch of calls. For each tap it reports the main thread's time in the tap itself (`tapMs`), the longest frame and the frames over 33 ms in the second after it, the main thread's time drawing the saved thread (`savedThreadMs`, and of it `savedReadMs` reading its file), and the Open session and First frame intervals. It then opens the seventh, whose computer takes 3 s to answer, with the entries drawn at the tap and 2 s on (`slowOpen`), and drops and makes the connection again three times with a session open, timing each until the session is live again (`reopenMs`).

`home` shows Home with 350 made-up sessions on the computer in six projects: 240 conversations, 20 of them at work with a sub-agent each and 4 waiting for a permission, 30 sub-sessions and 60 archived ones. Home lists the projects, one row each, so their rows change as the sessions in them do. It keeps Home still for 10 s while a summary comes every 100 ms, every tenth of a waiting session, and reports the main thread's time and the calls Home made of the computer meanwhile (`homeStill`), then scrolls the list to its end and back at 30 pt a frame, when it is longer than the screen.

`usage` opens Usage's statistics on the Usage gallery's three computers and leaves them still for 10 s (`usageStill`), then scrolls them to the end and back three times, while a computer that reads its agents' logs says how far it is every 100 ms and that its usage changed every 2 s.

Each writes to `Documents/bench/latest.json` in the app's container, which the script prints: the main thread's CPU time, hitches as the time frames came late per second (a frame late by less than half a frame is not counted), the frames longer than 33 and 50 ms, the 95th percentile frame, the frames the main thread worked longer for than a 120 Hz and a 60 Hz screen give it (`workOver8ms`, `workOver16ms`) with the longest such work, and the views in rows laid out wider than the list while it scrolled (`wideViews`, empty when none were). Late frames also count what else the computer was doing; the main thread's work does not, so compare that first when the machine is not idle. On a device, launch a Debug build with `-KettuBench all` from Xcode and read the file from the app's container. `-KettuPanelThread bench` with `-KettuGallery panel` shows the same thread to scroll by hand.

`busy` scrolls the same thread 15,000 pt up and back, as `scroll` does, on a computer that also has the `home` bench's sessions, one of which sends its summary every 100 ms: what a conversation costs to scroll while many others work.

`hand` opens the same thread as `scroll` and times it for 20 s while you scroll it with a finger, or a UI test does. The computer sends this thread in pages, as a real one does, and takes 250 ms for each, where the other benches have all of it at hand. A list moved in code is also never dragged nor slowing down, so use this one to say how a change feels, on a phone when you can. It adds how the thread moved (`handMoves`): how far, the time it stood at the top of what was drawn while there was more above, the times it stopped dead with no finger on it, and the times a row jumped. `live` is the same while the running turn is written, as `stream` writes it.

`launch` measures cold startup across 3 computers holding 350 sessions, 6 projects, and 200 inbox items (built with the same mix as `home`). It first seeds each computer's cached lists to disk (`-KettuBench launch-seed`), then cold-launches the app 10 times (`-KettuBench launch`, configurable via `LAUNCH_RUNS`, and with `BENCH_OPT=1` for `-O` builds). Each run records five milestones from process start (`kp_proc.p_starttime`) and their adjacent segments: process start to app init, to first frame, to cached Home rows, to host connection, and to fresh Home lists replacing the cache, along with main-thread CPU time. The script reports the median and maximum of each stage.

## What keeps the app smooth

- **Marks that repeat run in the render server.** The working dots, the shimmer, a running step's arc, the light over a drawing and a connection's pulse are Core Animation loops on layers (`YuyuCode/Common/LoopLayers.swift`), so they take no main thread time and keep moving while a row is made. A `TimelineView` or a `Canvas` drawn again for each frame takes that time from every scroll. The widgets draw the same marks still (`YuyuWidgets/StillMarks.swift`).
- **Home's list is made at most every 400 ms**, and not while it scrolls or another page covers it (`YuyuCode/Home/HomeBoard.swift`). What the user changes, such as a filter or a removed row, shows at once.
- **A conversation draws a window of its rows and keeps it ahead of the finger.** It opens on the last 20 rows. Within five screens of the top, `SessionScreen` adds 60 rows or asks the computer for a page of 240 entries. It checks the direction again before inserting a page. Another page needs more movement toward earlier messages, including a fling, unless the thread still fits on screen. Following resumes at rest if the user reached the end with the last row visible, even if new output moved it away during deceleration. After a manual return the list compensates for measured growth as the row resizes. It waits until the turn stops to trim back to 40 rows, so removing history does not interrupt the measurement of a streaming reply.
- **Rows put in above what is on screen go in with `insertingAbove`** (`YuyuCode/Common/InsertingAbove.swift`). Without an animation, SwiftUI's list makes every row on screen again and loses its place; inside one that takes no time, it inserts them, keeps the place to the point and lets the scroll go on.
- **Each child of a long list's `ForEach` is one row.** A child that is a conditional has no fixed number of rows, so the list makes them all to count them; a stack around it settles that.
- **What scrolling changes is read only by what it changes.** The jump button, the bar's edge and the earlier page's spinner read `ScrollTracking` themselves, and the composer reads the session, not the thread, so neither a scroll nor a written word draws the whole screen again.
- **Patches are applied to the thread in place.** A copy of it to compare with, or a property written with the value it has, costs each written word a copy of the thread's tables or another draw. While the user scrolls, patches are applied every 300 ms.
- **An open thread is never a view modifier's value.** SwiftUI compares those field by field, which for a long thread takes longer than a frame; pass the model, or what is needed of the thread.
- **A closure in the environment is wrapped in a value that can be compared**, as `ForkFromReply` is, or every view that reads it draws again with the view that sets it.
- **Formulas and diagrams off screen are not drawn.** A fling asks for all it passes, and they are drawn one at a time, so what has gone by leaves the queue (`YuyuCode/Session/BlockRenderer.swift`).
- **A table is one view with a text for each cell**, and a text that fits on its lines is laid out once.
- **Progress is kept apart from figures.** Usage draws its charts again when the figures change, not each time a computer says how far it is.

## Signposts

Every build marks intervals that Instruments shows under Points of Interest (`YuyuCode/Common/Signposts.swift`): **Cold launch**, **First frame**, **Cached home**, **Connect host**, and **Fresh home** for cold startup (no extra disk I/O or polling in Release builds); **Open session**, from asking the host for a session to its thread being read; **First frame**, from a tap on a session to the first frame that draws its live thread; **Apply patches**, each batch of patches applied to an open thread; **Build rows**, the thread's entries made into rows.

## MetricKit

Builds from TestFlight and the App Store keep what iOS measures for 30 days (`YuyuCode/Report/MetricReports.swift`): each day's launch times, hang time and exits, memory exits included, and the hangs and slow launches it caught. A problem report from the phone carries them as `metrics-*.json` and `hangs-*.json` while its performance reports switch is on. Xcode's Debug › Simulate MetricKit Payloads makes a payload in a development build.

## Baseline

| Device | Run | Bench | Main thread | Hitches | Frames over 33 / 50 ms | p95 frame |
| --- | --- | --- | --- | --- | --- | --- |
| iPhone 17 Pro simulator, iOS 26.5, 60 Hz | 1, load 20.7 → 12.8 | scroll: 50.2 s, 2,722 frames | 12.0 s | 90.6 ms/s | 174 / 19 | 33.3 ms |
| | | stream: 17.2 s, 877 frames | 5.5 s | 151.6 ms/s | 92 / 19 | 39.2 ms |
| | 2, load 20.8 → 22.7 | scroll: 51.6 s, 2,728 frames | 13.2 s | 116.7 ms/s | 235 / 24 | 35.4 ms |
| | | stream: 17.2 s, 868 frames | 5.7 s | 161.1 ms/s | 99 / 16 | 38.6 ms |
| | 3, load 22.7 → 14.2 | scroll: 52.4 s, 2,845 frames | 12.4 s | 90.0 ms/s | 174 / 16 | 33.3 ms |
| | | stream: 17.3 s, 892 frames | 5.4 s | 141.0 ms/s | 88 / 13 | 36.8 ms |
| iPhone Air | | | | | | |

The simulator's numbers are from 2026-11-26, three runs one after another of a Debug build with the bench as it is now, on a 14-inch MacBook Pro (M1 Pro, 8 cores, 16 GB, macOS 27.0.1, Xcode 27.2) that was not idle: the load average (1 min) before and after each run is beside it, and another simulator was booted throughout. Compare only with a run under like conditions. No view in a row was laid out wider than the list. The iPhone Air row waits for one to be at hand.

On 2026-12-22, before and after the conversation kept a window of rows ready above the finger and what else is under [What keeps the app smooth](#what-keeps-the-app-smooth), an iPhone 18 Pro simulator (iOS 27.3, 60 Hz) on an Apple M6 with 12 cores measured this, one run each of a Debug build made with `-O`. A UI test moved the finger for `hand` and `live`: 12 flicks up at 2,600 pt/s.

| Bench | | Main thread | Held at the top | Hitches | Frames over 33 / 50 ms | Work over 8 / 16 ms |
| --- | --- | --- | --- | --- | --- | --- |
| hand, 20 s | before | 3.0 s | 917 ms | 32.9 ms/s | 18 / 8 | 44 / 18 |
| | after | 2.6 s | 0 ms | 21.3 ms/s | 14 / 7 | 45 / 12 |
| live, 20 s | before | 4.8 s | 917 ms | 36.9 ms/s | 27 / 4 | 221 / 30 |
| | after | 3.6 s | 0 ms | 34.4 ms/s | 18 / 8 | 77 / 19 |
| scroll | before | 11.6 s | | 62.1 ms/s | 105 / 18 | 359 / 87 |
| | after | 8.9 s | | 48.9 ms/s | 71 / 6 | 322 / 58 |
| stream | before | 4.2 s | | 65.5 ms/s | 40 / 10 | 208 / 30 |
| | after | 3.3 s | | 32.2 ms/s | 21 / 3 | 163 / 31 |
| home, still for 10 s | before | 3.0 s | | | | |
| | after | 1.3 s | | | | |
| home, scrolled | before | 0.5 s | | 101.9 ms/s | 8 / 0 | 16 / 12 |
| | after | 0.3 s | | 0 ms/s | 0 / 0 | 9 / 0 |
| usage, still for 10 s | before | 3.0 s | | | | |
| | after | 0.4 s | | | | |
| usage, scrolled | before | 2.3 s | | 256.8 ms/s | 58 / 1 | 78 / 58 |
| | after | 1.5 s | | 98.8 ms/s | 18 / 3 | 57 / 13 |

On 2027-01-02, before and after moving cached list hydration off the main thread, deferring non-first-frame startup services, removing ICU calendar grouping from Home rows, and splitting Home-critical host reload from secondary RPCs, a dedicated iPhone 17 Pro simulator (iOS 26.2) measured `launch` (3 computers, 6 projects, 350 sessions, 200 inbox items) over 10 alternating ABBA runs each with `-O` (`SWIFT_OPTIMIZATION_LEVEL=-O GCC_OPTIMIZATION_LEVEL=s`):

| Launch stage | Before median / max | After median / max | Median delta |
| --- | --- | --- | --- |
| Process start → app init | 477.4 / 513.7 ms | 472.5 / 508.8 ms | -4.9 ms (-1.0%) |
| Process start → first frame | 1644.5 / 1815.1 ms | 1488.7 / 1653.1 ms | -155.8 ms (-9.5%) |
| First frame → cached Home | 0.0 / 0.0 ms | 15.2 / 16.6 ms | +15.2 ms (moved off pre-first-frame) |
| Process start → cached Home | 1644.5 / 1815.1 ms | 1504.9 / 1668.9 ms | -139.6 ms (-8.5%) |
| Process start → connected | 1735.5 / 1940.8 ms | 1618.0 / 1908.7 ms | -117.5 ms (-6.8%) |
| Connected → fresh Home | 453.2 / 636.9 ms | 380.3 / 572.8 ms | -72.9 ms (-16.1%) |
| Process start → fresh Home | 2175.7 / 2422.8 ms | 1984.3 / 2337.9 ms | -191.4 ms (-8.8%) |
| Main thread CPU (to cached Home) | 1607.4 / 1748.9 ms | 1465.9 / 1620.0 ms | -141.5 ms (-8.8%) |
| Main thread CPU (to fresh Home) | 2027.9 / 2224.1 ms | 1947.9 / 2268.9 ms | -80.0 ms (-3.9%) |
