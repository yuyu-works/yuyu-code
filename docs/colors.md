# Colors

What each color says in the desktop app, in the iOS, Android and HarmonyOS apps and in the browser extension. A color says the same thing on every page and in every app. In short: blue is what the user operates, orange is an agent at work.

| Color  | Says                                                                                                                                | Never                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Blue   | Something to press or change, a choice that is made, the caret and selected text, "Recommended", a result the user has not seen yet | An agent at work                        |
| Orange | An agent is working, or it waits for the user's answer or approval                                                                  | A button, a choice, a tag, a new result |
| Green  | Done, a check that passed                                                                                                           | Work that still runs                    |
| Yellow | A warning: offline, interrupted, a limit almost used up                                                                             | Something that waits for the user       |
| Red    | A failure, stop, delete                                                                                                             | A plain count                           |
| Gray   | Everything else, finished steps included                                                                                            |                                         |

Marks keep their own colors: the app's icon and its fish, the menu bar icon, each agent's and each vendor's logo. A launch screen takes the fish's blue. The shadow under the app's icon is a plain dark one, since the user can choose another icon.

## Tokens

| Color  | Desktop (`styles/tokens.css`)                                                            | iOS, Android, HarmonyOS (`Palette`)                             |
| ------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Blue   | `--control-on`, `--control-on-tint`, `--switch-on`, `--primary-*`, `--status-dot-unread` | `control`, `controlTint`, `primaryBg`, `primaryInk`, `switchOn` |
| Orange | `--send`, `--attention`, `--attention-dot`, `--pane-agent`, `--status-dot-running`       | `fox`, `att`, `attDot`, `attTint`, `attRing`                    |
| Green  | `--success`, `--success-tint`, `--status-dot-done`                                       | `success`, `successTint`, `ok`                                  |
| Yellow | `--warning`, `--warning-tint`, `--limit-warn`                                            | `warning`, `warningTint`, `limitWarn`                           |
| Red    | `--danger`, `--danger-tint`, `--limit-bad`                                               | `danger`, `dangerStrong`, `dangerTint`, `limitBad`              |
| Gray   | `--text-secondary`, `--text-tertiary`, `--info`, `--thread-rail`                         | `ink2`, `ink3`, `info`, `subtle`, `threadRail`                  |

`--send` and `fox` are for graphics, such as dots and rings. Text in orange takes `--attention` or `att`, which is dark enough to read. An installed theme may choose other hues; it never moves a token to another meaning.

The browser extension cannot read the desktop's tokens. Its popup, its hint on the page and its badge (`popup.css`, `overlay-script.ts` and `tab-control.ts` in `apps/browser-extension/src`) repeat their values, so change them together with a token.

## Easy to get wrong

At work and waiting:

- The app's own work is no agent's: installing, saving, loading, checking a server or waiting for a sign-in in the browser are gray, and a progress bar is blue. A spinner inside a button takes the button's ink. On the desktop `TurnDots` is for an agent at work, `WaitDots` for the app.
- Working and waiting are both orange. Moving dots mean work, a still dot or the words "Needs you" a wait. On the phones a count of what waits is white on `attDot`, and a count of what works never is, so that the two cannot be mixed up.
- A program that runs in a terminal is orange like an agent, its new output blue, its question for a password orange.
- What waits for somebody else is gray: a version in the Marketplace's review, a pull request that needs a reviewer, checks that still run on GitHub.
- Something that is up is green: a computer online, a server connected, the relay, the account or the theme in use, an access that is granted. A computer that is being connected to is gray, one being reconnected to or reached over a backup route yellow, one that failed red.

Controls and choices:

- A button is blue, ink or red, never orange, purple or yellow, also when it stands in an orange card. Approve may be green.
- In the phone apps `primaryInk` is the ink of the light tint. Words on the filled blue, `control`, take `onFill`.
- Archive and pin say nothing about a session, so their swipe buttons are gray. A pinned state is a choice, so it is blue.
- The words a search found are marked in yellow, like a highlighter, and the match the user is at in blue.

Warnings:

- A paused Bot or Routine, a missing permission, setup or sign-in, files that are not saved, more access than usual, a pull request with a conflict or with changes requested, a version that was not approved and a deadline that passed are yellow. They ask for care, but nothing stands still for an answer.

No state, so gray:

- What kind of step it is, who does it, that steps run side by side or go back. A way back turns yellow once it was taken as often as it may be.
- An icon that only leads a row or a heading, and a tag that states a fact, such as "This device", "Default", "Pro", "Read-only" or "3 steps". In blue they look like something to press.
- A note that only informs. One that offers an update or an import is blue.
- The power a computer draws. Its memory line in a chart is violet, its CPU line blue.

Purple is no state. It stays where it comes from somewhere else: GitHub's merged pull requests, the sparkle of Auto and AI, the highest effort, a workflow's tile. Charts, heat maps, code, terminal colors, file kinds, avatars, project icons and pictures have colors of their own, and so does an interface an agent made.

## The check

`node tools/lint/color-roles.mjs`, a part of `pnpm lint`, reads the styles and the code of the four apps, the browser extension's popup and hint, and the two pages the desktop app draws in a browser: the hint while an agent uses it and the page after a sign-in. It refuses a token that left its hue, and a color whose condition, case, name or label says something else, such as `running ? colors.control : colors.ink3`. A tone counts as the color it is drawn in: `<Badge variant="success">` around "Running" is refused too, and so are `Pill("Running", tone: .ok)` in Swift, `t("Running") to "ok"` in Kotlin and `loading && <TurnDots />`. What fills a button is refused in orange, yellow or purple whatever state the button stands under; the check sees it in a stylesheet, in SwiftUI's `tint` and in ArkUI's `backgroundColor`. In a stylesheet the ring around what the keyboard is at is refused in those colors and in green. In the iOS and HarmonyOS apps it also refuses `primaryInk` on `control`. In all three phone apps it refuses hard-coded white on `control`. The check does not follow a color through a parameter or a variable, so read this page before choosing one there.

Where a place has a reason to differ, write it in a comment on the line, above it, or above the rule in a stylesheet:

```kotlin
// color-role: a server that is up, not an agent at work
ink = colors.success,
```

A comment that excuses nothing is refused too. If many places need the same reason, change this page and the check instead.
