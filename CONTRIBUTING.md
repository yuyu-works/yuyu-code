# Contributing to Yuyu Code

Thanks for helping shape Yuyu Code.

## How to contribute

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
Yuyu Code takes issues from outside, not code: fixes and features are written by the project, and pull requests are opened by collaborators only and are not accepted from outside for now. Issues are welcome. The code is under the [AGPL-3.0](./LICENSE) with the [additional permission](./LICENSE-EXCEPTION) for affectUI, and a contribution comes under the same terms.
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
Bug reports and feature ideas are welcome now, and accepted ones are credited in the release notes. This repository does not take outside pull requests yet: GitHub lets only collaborators open them. If you already have a fix, open an issue that says what is wrong and how to see it. What follows about pull requests applies once they open, planned for v0.2; every one will be reviewed and approved by the maintainer (`@Amigoer`) before merge.
=======
Bug reports, feature ideas and, since v0.2, pull requests are welcome, and accepted ones are credited in the release notes. [How pull requests are reviewed](#how-pull-requests-are-reviewed) says what each one needs to merge.
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

- **Bugs and ideas**: open an issue through the [issue forms](https://github.com/yuyu-works/yuyu-code/issues/new/choose), in any language. A screenshot helps.
- **Security problems**: follow [SECURITY.md](./SECURITY.md); never post them in a public issue.

<<<<<<< dbf21d0609b40b7fdc377518cc3e7867d69340f4
Yuyu Code is based on [Kettu](https://github.com/KettuAI/Kettu). See the [Yuyu Code tools guide](./tools/yuyu/README.md) for the local relay, upstream sync and test packages.
||||||| d0b9fd1aa0d4444c797b943baf02bc9dc1d1b4dc
### What pull requests are welcome

- **Bug fixes, cross-platform fixes (Windows / Linux / macOS), and documentation improvements**: welcome directly, linked to an issue when one exists.
- **Features, UI changes, architecture changes, or new dependencies**: **open or join an issue first** (or claim an issue labeled `good first issue` / `help wanted`) and wait for maintainer confirmation before writing code. Large unaligned pull requests or broad unsolicited refactors may be closed without merge.

### Pull request workflow

1. Fork this repository and branch from **`dev`** (never from `main`).
2. Keep changes focused on one issue and follow the engineering, UI stack, and security rules in [AGENTS.md](./AGENTS.md).
3. Run the local checks before marking the PR ready for review:

   ```bash
   pnpm format:check
   pnpm lint
   pnpm typecheck
   pnpm test
   ```

   For UI changes, verify both light and dark themes and attach screenshots in the PR description.

4. Open a pull request targeting **`dev`** (never `main`; `main` only receives release promotions from `dev`). Use an English Conventional Commits 1.0.0 PR title (e.g. `fix(sidebar): keep pinned group collapsed on restart`) because squash merge turns it into the commit message.
5. **Sign the CLA**: first-time contributors will receive a comment linking to the [KettuAI Contributor License Agreement (CLA)](https://github.com/KettuAI/.github/blob/main/CLA.md). Reply with the exact confirmation sentence shown in the comment to complete electronic signing once per repository.
6. **Maintainer review**: external fork CI runs after maintainer approval, and every pull request requires approval from `@Amigoer` plus green required checks before squash merge into `dev`. Pushing new commits after approval dismisses the previous approval for re-review.

### Review requirements (mandatory for community PRs)

All community and third-party pull requests must be reviewed and approved by `@Amigoer` before merging into `dev` or `main`. To make end-to-end review fast and actionable, every pull request must include:

1. **UI changes — Before & After comparison required**: attach clear **Before and After screenshots** (or a short screen recording), covering both light and dark themes where applicable. Pull requests that change UI without Before/After visual comparison cannot be reviewed.
2. **Logic or behavior changes — explain how it works**: clearly describe the root cause or goal, **how the change is implemented**, key edge cases, and **how you verified the end-to-end result**.

### AI-assisted contributions

You are welcome to use Kettu or any coding assistant while working on a contribution, provided that:

- You personally read, understand, and test every line of your diff before opening a pull request.
- Unverified, noisy, or bulk-generated pull requests that ignore repository conventions will be closed.
- Keep commit messages, PR descriptions, and code comments concise, factual, and free of tool-generated attribution trailers.

### Licensing, dependencies, and trademarks

- **License & CLA**: this repository is licensed under [AGPL-3.0](./LICENSE) with the [additional permission](./LICENSE-EXCEPTION) for affectUI (`packages/plugin-api` is under [MIT](./packages/plugin-api/LICENSE)). Contributors retain copyright to their work and grant the rights described in the [KettuAI CLA](https://github.com/KettuAI/.github/blob/main/CLA.md).
- **Third-party code & dependencies**: never add a third-party dependency without maintainer approval in an issue first. Only permissive commercial-compatible licenses (MIT, Apache-2.0, BSD, ISC) are accepted for new dependencies or adapted code; never copy GPL/AGPL or unlicensed code from external projects. Do not modify files under `src/renderer/src/components/affect/` without checking `LICENSE-EXCEPTION`.
- **Trademarks**: the Kettu name, logo, and official brand assets belong to KettuAI. Redistributed or modified builds must not impersonate official Kettu releases.
=======
### What pull requests are welcome

- **Small fixes (up to 50 changed lines) and documentation**: welcome directly, linked to an issue when one exists.
- **Anything larger, and every new feature, UI change, architecture change, or new dependency**: **open or join an issue first** and write the code once the issue is labeled `ready`, `good first issue`, or `help wanted`. Pull requests without an approved issue do not pass the checks, and unsolicited refactors may be closed.

### Pull request workflow

1. Fork this repository and branch from **`dev`** (never from `main`).
2. Keep changes focused on one issue and follow the engineering, UI stack, and security rules in [AGENTS.md](./AGENTS.md).
3. Run the local checks before marking the PR ready for review:

   ```bash
   pnpm format:check
   pnpm lint
   pnpm typecheck
   pnpm test
   ```

   For UI changes, verify both light and dark themes and attach screenshots in the PR description.

4. Open a pull request targeting **`dev`** (never `main`; `main` only receives release promotions from `dev`). Use an English Conventional Commits 1.0.0 PR title (e.g. `fix(sidebar): keep pinned group collapsed on restart`) because squash merge turns it into the commit message.
5. **Sign the CLA**: every author of the pull request must sign the [KettuAI Contributor License Agreement (CLA)](https://github.com/KettuAI/.github/blob/main/CLA.md) before it can merge. Read it, then post this exact sentence as a comment on your pull request: `I have read the CLA Document and I hereby sign the CLA`. Once per repository is enough until a new version of the CLA is published.
6. **Review and merge**: CI runs from forks start once the maintainer allows them. After the review described [below](#how-pull-requests-are-reviewed), the pull request is squash-merged into `dev`. New commits are reviewed again.

### Review requirements (mandatory for community PRs)

To make end-to-end review fast and actionable, every pull request must include:

1. **UI changes — Before & After comparison required**: attach clear **Before and After screenshots** (or a short screen recording), covering both light and dark themes where applicable. PR Guard checks for two pictures or a recording. If you touched interface code and nothing users see changes, write a line `No visual change: <why>` instead; the reviewer checks it.
2. **Logic or behavior changes — explain how it works**: clearly describe the root cause or goal, **how the change is implemented**, key edge cases, and **how you verified the end-to-end result**.

### How pull requests are reviewed

1. **Automatic checks**: the CLA, the target branch and title, the description, the linked issue, the Before and After pictures, and CI.
2. **Two reviews that agree**: each one reads the whole change, and one approval is never enough. For now both are automated reviews run by the project; reviewers from the community take this over as they join. Fix or answer each comment.
3. **Who decides**:
   - **Interface changes** are also looked at by the maintainer (`@Amigoer`), from the Before and After pictures.
   - **Workflows, dependencies, signing and updates, permissions, remote access, and licenses** are also approved by the maintainer.
   - **Everything else**, such as a bug fix or an approved feature that changes nothing users see, merges once both reviews agree and CI is green.

A pull request merges only when the CLA is signed, every check is green, and every review conversation is resolved. Pull requests merge into `dev`; only the maintainer merges into `main` and releases.

- **At most 5 open pull requests per person** in this repository. Finish or close one before opening the next.
- **14 days without an answer** to a review closes the pull request. You can reopen it when you are ready to go on.
- **Becoming a reviewer**: after about 10 good merged pull requests the maintainer may invite you. A reviewer's approval counts as one of the two reviews, except on their own pull requests, and a new commit needs new approvals.

### AI-assisted contributions

You are welcome to use Kettu or any coding assistant while working on a contribution, provided that:

- You personally read, understand, and test every line of your diff before opening a pull request.
- Unverified, noisy, or bulk-generated pull requests that ignore repository conventions will be closed.
- Keep commit messages, PR descriptions, and code comments concise, factual, and free of tool-generated attribution trailers.

### Licensing, dependencies, and trademarks

- **License & CLA**: this repository is licensed under [AGPL-3.0](./LICENSE) with the [additional permission](./LICENSE-EXCEPTION) for affectUI (`packages/plugin-api` is under [MIT](./packages/plugin-api/LICENSE)). Contributors retain copyright to their work and grant the rights described in the [KettuAI CLA](https://github.com/KettuAI/.github/blob/main/CLA.md).
- **Third-party code & dependencies**: never add a third-party dependency without maintainer approval in an issue first. Only permissive commercial-compatible licenses (MIT, Apache-2.0, BSD, ISC) are accepted for new dependencies or adapted code; never copy GPL/AGPL or unlicensed code from external projects. Do not modify files under `src/renderer/src/components/affect/` without checking `LICENSE-EXCEPTION`.
- **Trademarks**: the Kettu name, logo, and official brand assets belong to KettuAI. Redistributed or modified builds must not impersonate official Kettu releases.
>>>>>>> 723e3ff8b3e7193bbecfc734eb25f473f836c8a9

## Run from source

Use Node.js 22.13 or later and pnpm 10 (see `packageManager` in `package.json`). Run these commands at the repository root. Allow install scripts so Electron and the native terminal module are ready.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Development sessions live in `Yuyu Code Dev`, separate from an installed copy. For concurrent worktrees, give each run a distinct data directory and debugging port, for example `KETTU_USER_DATA=/tmp/yuyu-feature REMOTE_DEBUGGING_PORT=9223 pnpm dev` in a POSIX shell. The `KETTU_*` variable names are retained for compatibility.

For debugging use `KETTU_DEBUG=1 pnpm dev` or set `KETTU_DEBUG` to a port. The app lists local inspector ports in Settings → Advanced and in `debug-ports.json` in the logs folder.

Development builds also list a **Fake agent**, which needs no account or network and plays scripted scenarios such as a long answer, a burst of tool calls or three approvals at once. Type `/` in its composer to see them; they are written in [`tools/fake-agent/scenarios.ts`](./tools/fake-agent/scenarios.ts).

Computer use runs Cua Driver's `cua-driver` program, which is not an npm package: `pnpm fetch:cua-driver` downloads the pinned release for your platform into `resources/cua-driver/` and checks its SHA-256. Without it, Settings › Computer use says the build has no driver. The Fake agent's `/computer` scenario calls the `computer_*` tools, for trying the checks, cards and label without a model: calls separated by `;` run in turn, and `wait <ms>` holds the turn between them, such as `/computer computer_get_window_state {"pid": 123, "window_id": 4} ; wait 20000`. Turn computer use off in Settings to see the setup card.

Remote Desktop captures the screen and sends input with a program of its own, `yuyu-remote-desktop`: `pnpm fetch:remote-desktop` downloads the pinned release into `resources/remote-desktop/` and checks its SHA-256. There is one for macOS and one for Windows on x64; without it, Settings › Remote control says the build cannot share the screen, and other computers can still be viewed. `KETTU_REMOTE_DESKTOP_BIN` runs another build of it. On macOS the program counts as the app that started it, so its permissions are that app's.

| Command                                               | What it does                                         |
| ----------------------------------------------------- | ---------------------------------------------------- |
| `pnpm dev`                                            | Start the app in development mode with hot reload    |
| `pnpm dev:web`                                        | Serve the web client with hot reload                 |
| `pnpm test`                                           | Run the core tests                                   |
| `pnpm lint` / `pnpm typecheck` / `pnpm format`        | Lint, type-check and format the code                 |
| `pnpm build`                                          | Type-check and build the app into `out/`             |
| `pnpm package`                                        | Build an unpacked app into `dist/` for local testing |
| `pnpm dist:mac` / `pnpm dist:win` / `pnpm dist:linux` | Build installers for each platform                   |

Packaging on macOS also needs Xcode 26 or later, whose `actool` compiles the app icon.

### Private Mac builds

For a private Mac test build, choose **updates** → `off` in Package or pass `MAIN_VITE_UPDATE_MODE=off` to the process compiling the app. The setting applies to every user of that build. It stops only this app's own release checks, downloads and installation, including requests from paired clients and pending updates after a move. Other computers, settings sync, session recovery, plugins, CLI tools and pairing keep their usual behavior. Older controllers may show inaccurate guidance.

Package defaults to leaving the variable unset. Only Mac targets accept the other choices, `off` and `install`. Local builds also accept `link`. Spelling must be exact. Any mention of `MAIN_VITE_UPDATE_MODE` in a project-root `.env*` file fails the build. Set the variable again for every rebuild. Signing and verification requirements are unchanged.

Run on macOS with the locked dependencies installed. These commands stop at compiled output.

```sh
pnpm test src/main/yuyu/build-policy.test.ts src/main/remote-update-flow.test.ts
MAIN_VITE_UPDATE_MODE=off pnpm build
cat out/main/build-info.json
```

Check `version` against `package.json`, `commit` against `git rev-parse HEAD` (or `null` outside Git) and `updateMode` against `off`. Repeat with `install` and with the variable unset (Mac default `link`). Check the same metadata in the final app's `Contents/Resources/app.asar` before signing.

### Daemon and web client

`pnpm build` also writes the `yuyu` CLI to `out/daemon/main.cjs` and the direct web client to `out/web/`. Follow the [foreground daemon example](./tools/yuyu/README.md#daemon) to test in a temporary data directory. Avoid `yuyu service install` during development because it registers a persistent background service.

With remote access enabled, use Settings → Remote access → Add device → Browser or `yuyu pair` for a pairing link. For hot reload, set `KETTU_WEB_HOST` to your own host's direct HTTP origin when running `pnpm dev:web`.

### Accounts and notifications

Use **Fake agent** for local sessions without an account. Settings → Account and `yuyu login` use Yuyu Code sign-in. The hosted web client and push notifications for paired iOS devices depend on hosted services. Building the desktop app does not provision those services. For relay testing without an account, use the [local relay](./tools/yuyu/README.md#optional-local-relay). To run the real 0.2.2 relay node compatibility test locally (Linux x64 or Apple Silicon macOS), fetch the pinned binary and run Vitest with `YUYU_OLD_RELAY_BIN`:

```sh
node tools/install/old-relay.mjs
YUYU_OLD_RELAY_BIN=out/old-relay/0.2.2/yuyu-relay pnpm exec vitest run src/remote-host/old-node.test.ts
```

## Project work

For the project's collaborators and their coding agents. Every change goes through an issue and a pull request, named and described as the Git conventions in [AGENTS.md](./AGENTS.md#conventions) say. Before a pull request leaves draft, make sure these pass:

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
```

Run `pnpm build` after changing configuration, the main process or preload. Finish with `node tools/yuyu/check-leaks.mjs`. Target the original contribution PR at `dev`. If an in-progress release is missing a required fix already merged into `dev`, create an in-repository branch from `main` and run `git cherry-pick -x <commit>` for its original `dev` commit. PR Guard accepts the backport only when the source is in `dev` and came in through a merged PR, the backport is a single-parent commit with an `-x` trailer identifying the source, and its changes exactly match the source. Include the checks you ran in the pull request.

## UI stack

Each concern has exactly one library. Build with these instead of adding an alternative; if one of them really does not fit, open an issue first.

| Concern                     | Library                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Components and visual style | [shadcn/ui](https://ui.shadcn.com), `base-nova` style on Base UI                                                      |
| Icons                       | [Hugeicons](https://hugeicons.com) (`@hugeicons/react` with `@hugeicons/core-free-icons`)                             |
| Animation                   | [Motion](https://motion.dev) (`motion/react`)                                                                         |
| Resizable layout            | [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels), through the shadcn `Resizable` component |
| Drag and drop               | [dnd-kit](https://dndkit.com) (`@dnd-kit/react`)                                                                      |
| Node graphs                 | [React Flow](https://reactflow.dev) (`@xyflow/react`)                                                                 |
| State management            | [Zustand](https://zustand.docs.pmnd.rs)                                                                               |
| Markdown                    | [Streamdown](https://streamdown.ai) and its code, CJK and Mermaid plugins; KaTeX for maths                            |
| Syntax highlighting         | [Shiki](https://shiki.style)                                                                                          |
| Diffs                       | [Diffs](https://diffs.com) (`@pierre/diffs`)                                                                          |
| Code editing                | [CodeMirror 6](https://codemirror.net) (`codemirror`), in the Files pane and the composer                             |
| Terminal                    | [xterm.js](https://xtermjs.org) (`@xterm/xterm`) in the renderer, `node-pty` in the terminal host                     |
| Localization                | [i18next](https://www.i18next.com) with [react-i18next](https://react.i18next.com)                                    |

- **Components**: add shadcn components with `pnpm shadcn add <component>` rather than writing them by hand; they land in `src/renderer/src/components/ui`. Reach for their variants before custom classes, and style with semantic tokens such as `bg-background` and `text-muted-foreground`, never raw colors, so the light and dark themes stay consistent. Radii, sizes and timings come from the theme tokens as well; see [the theme token and selector reference](./docs/themes.md) for the complete catalog and stable DOM attributes. Class names are merged by `cn`, which must know the theme's own tokens (`text-ui`, `shadow-card`) to tell a size from a color: its tables in `lib/cn-tables.ts` are compiled from the `@theme` in `globals.css`, and the build points the `cn` import the shadcn CLI writes at `lib/utils`. `pnpm dev` and `pnpm build` regenerate the tables; commit the file when it changes.
- **Icons**: draw Hugeicons' free icons with `HugeiconsIcon`, e.g. `<HugeiconsIcon icon={Search01Icon} strokeWidth={1.9} />` with `Search01Icon` from `@hugeicons/core-free-icons`. Do not mix in other icon sets or inline SVGs for UI icons, and never draw an icon by hand; `ForkIcon` is the one exception, since Hugeicons has no glyph like it. Every icon takes the 1.9 stroke affectUI draws with, at any size. File and folder types and the system logos on devices and hosts are the exceptions to Hugeicons: file types use `FileTypeIcon`, from Material Icon Theme, and `SystemLogo` draws the Apple, Windows and Linux logos from Simple Icons.
- **Animation**: hover, press, focus, color and opacity changes, enter-only effects and looping indicators are CSS; they run on the compositor and cost no JavaScript per frame. Use what the stack already provides, timed with the motion tokens: tw-animate-css's `animate-in` utilities, shadcn's `shimmer` and `scroll-fade` utilities, `Collapsible`, `Skeleton` and `Spinner`. Write a keyframe of your own only where none of them fits. Use Motion for springs, layout and shared-element animations, gestures, and elements leaving the tree (`AnimatePresence`). The enter and exit transitions that ship with shadcn components (tw-animate-css) are kept, timed like the rest of the interface: `duration-(--duration-fast)` on `ease-standard`. Reduce-motion is honored by the root `<MotionConfig reducedMotion="user">` and by the `prefers-reduced-motion` block in `globals.css`; do not bypass either.
- **Layout**: build split and resizable layouts from `ResizablePanelGroup`, `ResizablePanel` and `ResizableHandle` in `components/ui/resizable.tsx`.
- **Drag and drop**: use `@dnd-kit/react`, the current dnd-kit API, not the legacy `@dnd-kit/core` and `@dnd-kit/sortable` packages. It is still on 0.x, so read its changelog before bumping the minor version.
- **Markdown**: render agent text with Streamdown, in `streaming` mode while it streams and `static` mode afterwards, with `skipHtml` on. Never render agent output with `dangerouslySetInnerHTML`. Formulas are drawn by KaTeX's own DOM builder into an element React leaves alone, and Mermaid diagrams show as an image of the SVG it returns; both load with dynamic `import()` the first time a reply needs them.
- **Code and diffs**: highlight only with Shiki, through the shadcn `code-block` component, Streamdown's code plugin and `@pierre/diffs`. Render diffs with `@pierre/diffs` and its worker pool. Code is colored only by the theme's six syntax tokens (`--syntax-*` in `tokens.css`), through the built-in light and dark Shiki themes in `features/session/markdown/code-themes.ts`; a theme file may name a bundled Shiki theme instead. The one exception is the Files pane's editor, CodeMirror 6, which highlights with its own Lezer grammars in the same colors, the code theme's rules turned into a CodeMirror highlight style, and loads with dynamic `import()` the first time a file opens. Code, diffs and the terminal sit on the code block's surface (`--bg-code-block`), in the Files pane too; tool-call previews use the diff library's bar indicators and row styling, while the Files pane lays the `--diff-*` tints over its rows and marks changes in `--code-success` and `--code-danger`. The composer's text box is a CodeMirror 6 editor too, with no highlighting: it draws the Markdown being typed, parsed with `@lezer/markdown`, and loads with the app, since the composer shows at launch.
- **Terminal**: render terminals with xterm.js and its fit, webgl and web-links addons, imported with dynamic `import()` the first time a terminal opens. Pseudo-terminals live only in the terminal host, through `node-pty`; main and the renderer never spawn a shell.
- **Text**: every word the interface shows goes through i18next, in English and Simplified Chinese, with keys in `src/shared/locales/<locale>/<namespace>.json`, with the same keys in both languages. Write whole sentences with placeholders, and call `useTranslation()` in each component that shows text.
- **State**: keep state in React when only one component or a small subtree needs it. State shared across the app lives in Zustand stores under `src/renderer/src/stores`, one store per domain. Read it through selectors such as `useSessionStore((s) => s.activeId)` so components re-render only when the values they use change.

## Dependencies

Libraries used only by the renderer go in `devDependencies`: Vite bundles them, while everything in `dependencies` is copied into the packaged app. Only modules a process loads at runtime instead of from the bundle belong in `dependencies`, such as `node-pty`, a native module the terminal host loads, and `electron-updater`, which main loads. `pnpm shadcn add` installs into `dependencies`, so move what it adds.
