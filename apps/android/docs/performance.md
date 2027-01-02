# Performance

A change made for speed posts the same bench's numbers before and after it, on the same device, in its pull request.

## The benches

The `:macrobenchmark` module drives a release-like build of the app (`benchmarkRelease`: minified and not debuggable, signed with the debug key) on a connected phone or emulator:

```sh
./gradlew :macrobenchmark:connectedBenchmarkReleaseAndroidTest
```

On an emulator, start it with the host's GPU (`emulator -avd <name> -gpu host`): with a software renderer frames take several times longer, and a long run can bring the emulator down.

One bench runs with `-Pandroid.testInstrumentationRunnerArguments.class=com.anzhiyu.yuyucode.android.macrobenchmark.SessionBenchmark#scrollSession`. Each test prints its numbers and writes them to `macrobenchmark/build/outputs/connected_android_test_additional_output/benchmarkRelease/connected/<device>/com.anzhiyu.yuyucode.android.macrobenchmark-benchmarkData.json`, with a Perfetto trace of every iteration beside it.

The benches start the app with the `kettu_demo` and `kettu_bench` extras, which put the demo computer in place of real ones, with a generated session that holds no real data (`yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/client/BenchThread.kt`, the same thread as the iPhone app's bench): about 2,000 entries over 100 turns, most of them tool calls, each turn ending on a reply long with code, a table and maths, the last turn still running. Only Debug builds and the build types of the benches read these extras.

- **StartupBenchmark** times a cold start to Home listing the demo computer's sessions, which the app reports as fully drawn, with `CompilationMode.None` and with `CompilationMode.Partial`, the Baseline Profile in place.
- **SessionBenchmark.openSession** taps the bench session on Home and times the frames until its thread is drawn and has settled for 2 s.
- **SessionBenchmark.scrollSession** moves the thread 40,000 dp up from its end and back down, 30 dp every 16 ms or, when the app falls behind, once it took the last move, as the iPhone bench moves 30 points a frame. The finger rests before it lifts, so the list never flings; its strokes are injected as touch events, since UiAutomator's own scroll waits after every swipe.
- **SessionBenchmark.streamTurn** plays the rest of the running turn into the open thread as the computer would send it (`kettu_bench_stream`): steps that start and end, and replies written 16 characters every 50 ms, until the turn's end shows.
- **HomeInboxBenchmark.startupHeavy** times a cold start to Home with `kettu_bench_lists` (`yuyu-kit/src/main/kotlin/com/anzhiyu/yuyucode/kit/client/BenchLists.kt`: 20 projects x 15 sessions = 300 sessions on Home and 200 items in Inbox) using `CompilationMode.Partial` and the Baseline Profile.
- **HomeInboxBenchmark.scrollHome** scrolls the 300-session / 20-project Home list 12,000 dp down and back up at 30 dp every 16 ms without fling (3 iterations).
- **HomeInboxBenchmark.scrollInbox** opens Inbox with 200 distinct-sender items (30 `hand_off`, 70 unread, 100 read) and scrolls 15,000 dp down and back up at 30 dp every 16 ms without fling (3 iterations).

`kettu_bench_lists` and `kettu_bench_bots` (used by `BaselineProfileGenerator` to exercise Bot chat) are also ignored outside Debug and bench build types. The session, Home, and Inbox benches run with `CompilationMode.Partial` and the Baseline Profile.

## Trace sections

Every build marks sections that system traces show, in Perfetto or Android Studio's profiler, and the benches measure them (`app/src/main/kotlin/com/anzhiyu/yuyucode/android/system/Traces.kt`): **Start app**, the app's model made as the process starts; **Start activity**, the main activity's start before its content; **Open session**, from asking the computer for a session to its thread being read; **Apply patches**, each batch of patches applied to an open thread; **Build rows**, the thread's entries made into rows.

## Baseline Profile

The app ships a Baseline Profile and a Startup Profile (`app/src/main/generated/baselineProfiles/`), which `androidx.profileinstaller` installs for an APK from outside Google Play, and which the release build uses to lay out its code for startup. `BaselineProfileGenerator` writes both, covering startup, Home (including 300-session scrolling), Inbox (200-item scrolling), Bot chat, and a session: opening it, scrolling its thread and a turn streaming in. Regenerate them after a change to those paths, on a phone or emulator with Android 13 or later:

```sh
./gradlew :app:generateBaselineProfile
```

## Baseline

Startup, the median of 10 cold starts:

| Device | Compilation | Time to initial display | Time to full display | Start app | Start activity | Load average (1 min) |
| --- | --- | --- | --- | --- | --- | --- |
| Emulator | None | 1,302.5 ms | 1,335.3 ms | 52.2 ms | 231.4 ms | 262 to 303 |
| | Partial, Baseline Profile | 1,336.9 ms | 1,373.4 ms | 39.5 ms | 185.3 ms | 229 to 290 |
| Phone | None | | | | | |
| | Partial, Baseline Profile | | | | | |

The session, with the Baseline Profile; frames over every run, sections the median of a run's sums:

| Device | Bench | Frames a run | CPU time a frame, P50 / P90 / P99 | Frame overrun, P50 / P90 / P99 | Sections | Load average (1 min) |
| --- | --- | --- | --- | --- | --- | --- |
| Emulator | openSession, 10 runs | 145 | 21.9 / 36.3 / 237.2 ms | 7.9 / 26.6 / 401.8 ms | Open session 79.6 ms, Build rows 1.2 ms | 211 to 247 |
| | scrollSession, 3 runs | 4,378 | 32.5 / 54.6 / 150.7 ms | 20.2 / 63.3 / 202.7 ms | Build rows none | 42 to 173 |
| | streamTurn, 5 runs | 557 | 30.7 / 60.9 / 250.4 ms | 20.0 / 77.5 / 397.1 ms | Apply patches 1,158.5 ms over 172 batches, Build rows 115.4 ms over 129 | 198 to 259 |
| Phone | openSession | | | | | |
| | scrollSession | | | | | |
| | streamTurn | | | | | |

A frame's overrun is how late it was for its deadline, negative when early; frames go on while the bench session's last turn runs, since its status animates. The emulator's numbers are from 2026-11-26: `kettu-build-2`, Android 16 (API 36, the Google Play arm64 image), 4 cores, 2 GB, 1080 x 2400 at 420 dpi and 60 Hz, headless with the host's GPU, on a 14-inch MacBook Pro (M1 Pro, 8 cores, 16 GB, macOS 27.0.1) that was far from idle: other apps, a simulator and builds kept its load average (1 min) between 42 and 303, given beside each bench. Numbers from an emulator compare only with runs on the same machine under like load; the benches run there with `androidx.benchmark.suppressErrors=EMULATOR`. Under that load the Baseline Profile's gain at startup is lost in the noise. The phone rows wait for one to be at hand.
### GitHub Actions emulator (API 35, `-gpu guest`, median of 3 rounds)

Measured on 2027-01-02 with the updated Baseline Profile on GitHub Actions `ubuntu-24.04` (KVM), Android 15 (API 35, `system-images;android-35;google_apis;x86_64`), Pixel 7 profile (`1080 x 2400` at `420 dpi` and `60 Hz`, 4 vCPU, 4 GB RAM) using `-gpu guest`. Values are the median across 3 symmetric interleaved rounds on the same emulator (`CompilationMode.None` is the uncompiled baseline from the same 3-round run). Software GPU rasterization (`-gpu guest`) adds ~90–180 ms of RenderThread wait per frame, so compare these numbers only against runs on the same emulator setup.

Startup:

| Bench | Compilation | Time to initial display | Time to full display | Start app | Start activity | Load average (1 min) |
| --- | --- | --- | --- | --- | --- | --- |
| `StartupBenchmark` (10 runs) | None | 1,825.6 ms | 1,965.7 ms | 111.7 ms | 428.6 ms | 5.65 to 8.11 |
| `StartupBenchmark` (10 runs) | Partial, Baseline Profile | 1,586.9 ms | 1,726.9 ms | 84.9 ms | 225.5 ms | 5.65 to 8.11 |
| `HomeInboxBenchmark.startupHeavy` (5 runs, 300/20) | Partial, Baseline Profile | 1,845.2 ms | 2,168.4 ms | 87.2 ms | 273.6 ms | 2.44 to 7.98 |

Session, Home, and Inbox (`CompilationMode.Partial` with the Baseline Profile):

| Bench | CPU time a frame, P50 / P90 / P99 | Frame overrun, P50 / P90 / P99 | Sections | Load average (1 min) |
| --- | --- | --- | --- | --- |
| `openSession`, 10 runs | 194.2 / 264.0 / 313.2 ms | 217.7 / 286.0 / 361.3 ms | Open session 31.9 ms, Build rows 1.3 ms | 5.65 to 8.11 |
| `scrollSession`, 3 runs | 272.7 / 347.7 / 415.7 ms | 320.8 / 447.7 / 537.7 ms | Build rows none | 6.53 to 8.07 |
| `streamTurn`, 5 runs | 223.7 / 270.1 / 322.1 ms | 287.6 / 375.6 / 412.7 ms | Apply patches 88.3 ms, Build rows 16.9 ms | 5.65 to 8.11 |
| `scrollHome`, 3 runs (300/20) | 387.6 / 501.5 / 637.2 ms | 499.0 / 810.2 / 929.8 ms | — | 2.44 to 7.98 |
| `scrollInbox`, 3 runs (200 items) | 156.4 / 233.1 / 285.4 ms | 195.0 / 354.8 / 408.9 ms | — | 2.44 to 7.98 |
