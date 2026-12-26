<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/hero-dark.webp">
    <img src="./assets/readme/hero-light.webp" alt="Yuyu Code. One workbench for agents on every machine. The same session on an iPad, an iPhone, a Mac, and an iPhone Duo, with its approval request on an Apple Watch." width="100%">
  </picture>
  <h1>Yuyu Code</h1>
  <p>A desktop workbench for coding agents. Run sessions side by side, review changes line by line, and approve requests from your phone.</p>
  <p><a href="https://code.anzhiyu.com/en/download/">Download</a> · <a href="https://code.anzhiyu.com/en/">Website</a> · <a href="https://code.anzhiyu.com/en/#community">QQ group</a> · <a href="./LICENSE">AGPL-3.0</a> · <a href="./README.md">简体中文</a></p>
</div>

_One session on every screen. The iPhone and iPad app is in public beta on [TestFlight](https://testflight.apple.com/join/pRDaYPyp) and is not on the App Store yet. HarmonyOS is a community preview. Apple Watch shows notifications from your iPhone and has no app of its own._

<a href="https://code.anzhiyu.com/en/">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/cover-dark.webp">
  <img src="./assets/readme/cover-light.webp" alt="Watch the 45-second Yuyu Code tour. Run agents side by side on your desktop and approve changes from your phone." width="100%">
</picture>
</a>

_The walkthrough and screenshots use a sample project and simulated sessions._

## Install

On a Mac with [Homebrew](https://brew.sh/), run this command. The app updates itself afterwards.

```sh
brew install --cask yuyu-works/tap/yuyu-code
```

Installers for macOS, Windows, Linux and Android are on the [download page](https://code.anzhiyu.com/en/download/). On iPhone and iPad, install the app through the TestFlight link on that page.

The [HarmonyOS community preview](./apps/harmonyos/README.en.md) requires HarmonyOS NEXT 6.1.0 (API 23) or later. Use developer mode and sign the HAP for your own device. It is distributed outside AppGallery. Remote Desktop is included as a preview while physical-device verification continues; Huawei Push Kit and App Linking are unavailable.

## Inside the workbench

### Run multiple sessions in one window

Run different agents side by side in up to nine panes, depending on the size of your window. The sidebar shows which sessions need your attention. Give each session its own Git worktree when you want to work on separate branches.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/workbench-dark.webp">
  <img src="./assets/readme/workbench-light.webp" alt="Split view with three sessions. An orange dot in the sidebar marks the session waiting for approval." width="100%">
</picture>

### Review edits before you approve them

When an edit request includes a diff, expand it to see the file and each line being added or removed. Review the change, then allow or deny the edit. Options vary by agent and permission settings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/approval-dark.webp">
  <img src="./assets/readme/approval-light.webp" alt="Edit approval panel with a line-by-line diff and the options Deny and Allow once." width="100%">
</picture>

### Continue from a phone or browser

Pair a phone or browser with your computer to follow progress, reply, and handle approval requests in the same session. Keep the computer online. Your code still runs there.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/remote-dark.webp">
  <img src="./assets/readme/remote-light.webp" alt="Remote access to the same session. A phone shows a pending edit and a browser shows the session after approval." width="100%">
</picture>

## Workflows, extensions, and bots

### Run workflows across computers

Assign each automated step to an agent and a computer. Run a review on one machine and tests on another paired machine. Each computer uses its own project directory, so make sure the version you want to test is on the second machine. Turn on review for a step to pause the workflow until you approve the result or send it back.

Send your assistant a list of assignments to pin agents, models and reasoning effort across workflows or return steps to Auto. When confirmation is needed, one card shows the old and new choices for each step. You can undo the batch in the conversation. The choices stay in your library and also apply to steps that have yet to start in running tasks.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/workflow-dark.webp">
  <img src="./assets/readme/workflow-light.webp" alt="Workflow across two computers. The flowchart highlights the step awaiting review, with Send back and Approve in the side panel." width="100%">
</picture>

### Install extensions from the Marketplace

Install skills, plugins, MCP servers, and workflows from the official catalog. Open **Installed** to manage them. This version does not accept uploads or new listings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/market-dark.webp">
  <img src="./assets/readme/market-light.webp" alt="Skill management in the Marketplace. The Installed tab shows one skill enabled and one disabled." width="100%">
</picture>

### Set a role and project permissions for each bot

Create a persistent bot, choose its agent, and describe its responsibilities in `ROLE.md`. Select the projects it can access and the permissions it needs for each one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/bot-dark.webp">
  <img src="./assets/readme/bot-light.webp" alt="Bot configuration with a role description and read-only access to a single project." width="100%">
</picture>

## Supported agents

Yuyu Code works with over 40 coding agents, including **Claude Code, Codex, OpenCode, Gemini CLI, Pi, and Cline**. Pick one when you start a session and follow its installation or sign-in requirements.

To use Doubao, choose **Doubao CLI** (`@bytedance/doubao-cli`) or **TRAE CLI** — ByteDance’s official coding CLI, which on TRAE CN works with Doubao accounts and Doubao (Seed) models — or select **Volcengine Ark** or **Ark Coding Plan** under **Settings › Model providers** in any compatible agent.

To hand off a session, let the current turn finish. Choose another agent for your next message and carry over the conversation context.

## Run from source

Install **Node.js 22.13 or later** and **pnpm 10**. Clone this repository, then run these commands from its root.

```sh
pnpm install
pnpm dev
```

The setup wizard hides `Fake agent`. Finish setup or choose **Skip for now** if offered. To try an offline session in the development build, open a project, start a new session, select `Fake agent`, and send `/basic-turn`.

To build and preview the desktop client, use the commands for your platform. The renderer type check can exceed the default Node.js heap limit, so these commands raise it to 8 GiB.

**macOS and Linux**

```sh
NODE_OPTIONS=--max-old-space-size=8192 pnpm build
pnpm preview
```

**Windows (PowerShell)**

```powershell
$env:NODE_OPTIONS="--max-old-space-size=8192"
pnpm build
pnpm preview
```

## Community and feedback

- **Questions and tips** — Join the QQ group from the [community section](https://code.anzhiyu.com/en/#community).
- **Something went wrong?** Use **Report a Problem…** in the app or **Report an issue** in the [website footer](https://code.anzhiyu.com/en/). Remove sensitive details from the report and attachments before sending.
- **Bugs and feature requests** — Use the [GitHub issue forms](https://github.com/yuyu-works/yuyu-code/issues/new/choose). Pull requests are not accepted from outside at present; issues are welcome, and collaborators' pull requests target `dev`. See [Contributing](./CONTRIBUTING.md).
- **Security issues** — Email the address in [SECURITY.md](./SECURITY.md) privately with the version, what happened, and steps to reproduce it. Keep details out of public issues, pull requests, and discussions.

## Contributors

<!-- contributors:start -->

Thank you to everyone helping shape Yuyu Code, whether through merged changes, accepted bug reports, ideas, or feedback.

<p>
  <a href="https://github.com/anzhiyu-c" title="@anzhiyu-c"><img src="https://avatars.githubusercontent.com/u/73864136?v=4&amp;s=96" width="48" height="48" alt="@anzhiyu-c"></a>
  <a href="https://github.com/shi-gu" title="@shi-gu"><img src="https://avatars.githubusercontent.com/u/208223621?v=4&amp;s=96" width="48" height="48" alt="@shi-gu"></a>
  <a href="https://github.com/MoForgt" title="@MoForgt"><img src="https://avatars.githubusercontent.com/u/115863677?v=4&amp;s=96" width="48" height="48" alt="@MoForgt"></a>
  <a href="https://github.com/472190362" title="@472190362"><img src="https://avatars.githubusercontent.com/u/142491978?v=4&amp;s=96" width="48" height="48" alt="@472190362"></a>
  <a href="https://github.com/stulinjj-crypto" title="@stulinjj-crypto"><img src="https://avatars.githubusercontent.com/u/270819212?v=4&amp;s=96" width="48" height="48" alt="@stulinjj-crypto"></a>
  <a href="https://github.com/Kilic-Moretti" title="@Kilic-Moretti"><img src="https://avatars.githubusercontent.com/u/211611563?v=4&amp;s=96" width="48" height="48" alt="@Kilic-Moretti"></a>
  <a href="https://github.com/niansi-z" title="@niansi-z"><img src="https://avatars.githubusercontent.com/u/44578302?v=4&amp;s=96" width="48" height="48" alt="@niansi-z"></a>
  <a href="https://github.com/Yuan-lai-ru-ci" title="@Yuan-lai-ru-ci"><img src="https://avatars.githubusercontent.com/u/204353127?v=4&amp;s=96" width="48" height="48" alt="@Yuan-lai-ru-ci"></a>
</p>

<!-- contributors:end -->
