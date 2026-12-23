## Offline script kit

Use the kit from one client tag. With Node.js 22.13 or later, run these in the kit directory.

```sh
node plugin.cjs create my-studio --template image-studio --lang ts
node plugin.cjs check my-studio
node plugin.cjs dev my-studio --watch --theme dark --locale en
# Stop the watcher with Ctrl+C before continuing.
node plugin.cjs test my-studio
node plugin.cjs test my-studio --host
node plugin.cjs pack my-studio --out my-package
```

The template also accepts `--lang js`. Use a new directory whose name is a valid plugin name.
The generated README records the bundled contract digest. The form uses the existing API 1 view.
Its fake provider saves a two-by-two grayscale image in plugin storage. It needs no account, network
or credential. The seven cases exercise first use, a saved image, loading, failure, denial, full
storage and an older host. [Pages and paid jobs](#pages-and-paid-jobs) shows a case for a page, and
[Images the user chooses](#images-the-user-chooses) one for its file picker.

### Editing and migration

Keep `plugin.json`, `LICENSE` and one `main.ts` or `main.js` at the project root. The compiler reads
only that source and the kit's declarations. Write a single script without imports. Project build
scripts, package dependencies and compiler configuration are ignored. Use `check --against old-dir`
to compare permissions with a previous project, and `--app <version>` to check a specific host version.
The default development host has no release version. Required capabilities are always checked.

The kit's `api/` folder includes editor hints in `plugin.schema.json`, the script globals and
component properties in `index.d.ts`, trial platform declarations in `v2.d.ts`, and the
capabilities, limits and error codes in `contract.json`. Use `list`, `detail`, `form` or `actions`.
Badge `tone` accepts `neutral`, `info`, `success`, `warning` and `danger`. Avoid inline styles.
A call can return `unknown_function`, `permission_denied`, `invalid_params`, `not_found`, `busy`,
`timeout`, `too_large`, `network_error`, `restricted`, `host_offline`, `unavailable` or `failed` in
`error.code`. Check capabilities and handle denial before retrying a failed action. The
reserved semantic theme names are `surface`, `text`, `muted`, `border`, `focus` and `danger`.
The kit does not ship a renderer: install the packed bundle in the app to see a page drawn.

Existing API 1 projects can keep their current layout and local installation path. To try the kit,
copy just the single entry to the project root and point the manifest script at
`./sh.kettu/main.js`. Keep API and format 1. Add platform 2 in the Yuyu extension only, check
`yuyu.api.info` before initialization and stop if the platform or a required capability is missing.
The sample uses `>=999.0.0` until there is a compatible release. Replace that range with the actual
minimum before publication. Do not put real service details into fixtures.

### What runs

`dev` installs a checked copy through the local installer in a temporary profile. It prints view
IDs and kinds, page IDs, capabilities and aggregate counters. Use `--theme light` or `--theme dark`, and
`--legacy` to simulate a missing information call. A save stages the next script and its views
against a copy of temporary storage. Failed checks retain the last active instance. Changed
declarations and high-risk reloads require stopping, reviewing and restarting. No previous approval
carries over. No project test data is consulted in watch mode.

`test` takes a list of cases in `tests.json` following `api/testing.d.ts`. Both modes use QuickJS,
isolated storage and fake services. `--host` adds the client's view, page and action parsers. Each
step checks the visible keys and selected field values. Counts cover matched requests for that case.
A step names an `event`, or a `tool` of the script to call as an agent does. A tool's text answer is
checked as `text`.
Only matching fake responses are available. A custom network target needs a declared URL setting
and an explicit fixture value. Fake clock values never relax the runtime deadlines.

`pack` writes a fresh directory. Inspect `bundle/` and its sibling `inventory.json` with per-file,
package and normalized manifest digests and permission details. Only the manifest, compiled script
and license enter the bundle. Packaging does not publish or approve the result.

### Pages and paid jobs

The kit plays the desktop app, so a plugin may require `yuyu.pages@1`, `yuyu.profiles@1`,
`yuyu.jobs@1`, `yuyu.files@1` and `yuyu.media@1`. `check`, `dev` and `pack` ask each declared page for
its first view. A case tests the rest: its `profiles` are the services the user set up, and its `jobs`
say what becomes of each job the script submits, in order.

```json
[
  {
    "fixtures": {
      "profiles": [{ "id": "mine", "label": "My service", "model": "image-1" }],
      "jobs": [{ "consent": "confirm", "images": 2 }]
    },
    "steps": [
      {
        "event": "yuyu.page.action",
        "payload": { "page": "studio", "action": "generate", "values": { "prompt": "A cat" } },
        "keys": ["refresh"],
        "expect": { "refresh": true }
      }
    ],
    "posts": 1,
    "requests": 1
  }
]
```

The app's own job code checks the request against the manifest and keeps the limits, so a wrong field
fails here as it does in the app. After a step the kit answers the cost card and lets the job end,
with `yuyu.job.changed` delivered, before the next step. A job without an entry in `jobs`, or with
no `consent`, waits at its cost card, and nothing is sent. `posts` counts the confirmed requests: use
it to prove that nothing is paid for twice. `"restart": true` on a step starts the script again first
and keeps its storage and jobs. `"desktop": false` in the fixtures plays a computer without the
desktop app.

### Images the user chooses

The `picks` of a case say what the user does at each file picker the script opens, in order. The kit
opens none and reads no file.

```json
[
  {
    "fixtures": {
      "picks": [{ "images": [{ "width": 1200, "height": 800 }, { "mime": "image/webp" }] }]
    },
    "steps": [
      {
        "event": "yuyu.page.action",
        "payload": { "page": "studio", "action": "add" },
        "permission": { "name": "yuyu.files.pick", "allow": true },
        "keys": [],
        "expect": {}
      },
      {
        "event": "yuyu.page.action",
        "payload": {
          "page": "studio",
          "action": "use",
          "values": { "images": ["pm_offline-2", "pm_offline-1"] }
        },
        "keys": ["notice"],
        "expect": { "notice": "2 images" }
      }
    ],
    "posts": 0,
    "requests": 0
  }
]
```

The app's own code checks the call and what the entry says of each image, so too many images, a type
the call did not accept or a page past its limits fail here as they do in the app. The images it takes
are `pm_offline-1`, `pm_offline-2` and so on, and the script hears of them in `yuyu.page.result` before
the next step. `"close": "cancel"` has the user close the picker, `"close": "expire"` leaves it until its
time is over, and `failure` names a reason the images themselves do not show, such as `unavailable`. A
picker without an entry in `picks` stays open. A `yuyu.page.closed` step with `{ "instance": "test" }`
closes the page and ends its images, and no picker opens until a `yuyu.page.data` step opens the page
again. `permission` is needed only while `yuyu.files.pick` is optional and the script does not hold it
yet.
