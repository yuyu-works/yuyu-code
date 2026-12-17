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

The session benches run with `CompilationMode.Partial` and the Baseline Profile.

## Trace sections

Every build marks sections that system traces show, in Perfetto or Android Studio's profiler, and the benches measure them (`app/src/main/kotlin/com/anzhiyu/yuyucode/android/system/Traces.kt`): **Start app**, the app's model made as the process starts; **Start activity**, the main activity's start before its content; **Open session**, from asking the computer for a session to its thread being read; **Apply patches**, each batch of patches applied to an open thread; **Build rows**, the thread's entries made into rows.

## Baseline Profile

The app ships a Baseline Profile and a Startup Profile (`app/src/main/generated/baselineProfiles/`), which `androidx.profileinstaller` installs for an APK from outside Google Play, and which the release build uses to lay out its code for startup. `BaselineProfileGenerator` writes both, covering startup, Home and a session: opening it, scrolling its thread and a turn streaming in. Regenerate them after a change to those paths, on a phone or emulator with Android 13 or later:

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
