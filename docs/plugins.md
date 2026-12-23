# Kettu Plugin Developer Guide

This reference documents Kettu's plugin architecture, package format, manifest contract, permission model, QuickJS sandbox quotas, declarative UI primitives, pluggable backends, and Tier 3 native plugin boundaries.

- TypeScript definitions for plugin scripts and manifests live in [`packages/plugin-api/index.d.ts`](../packages/plugin-api/index.d.ts) (MIT-licensed so plugin repositories may copy it directly).
- A minimal working example lives in [`packages/plugin-api/sample/`](../packages/plugin-api/sample/).
- Theme tokens and DOM selectors for bundled themes are documented in [`docs/themes.md`](./themes.md).

## 1. Plugin Tiers

Kettu organizes extensions into three runtime tiers with strict isolation boundaries:

| Tier   | Runtime                     | Distribution                         | Capabilities                                                                                           |
| ------ | --------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Tier 1 | Declarative (no script)     | Marketplace, GitHub, or local folder | Skills, MCP servers (`mcp.json`), commands, roles, Workflows, themes, and artifact templates           |
| Tier 2 | QuickJS WebAssembly sandbox | Marketplace, GitHub, or local folder | Everything in Tier 1 plus a single JS script with explicit opt-in permissions and `kettu.*` API        |
| Tier 3 | Signed native helper binary | Official signed release channel      | OS-native integrations (e.g., macOS Dynamic Island, Remote Desktop) over stdio JSON + local stream bus |

Every Tier 1 and Tier 2 plugin uses the [Agent Plugins](https://agent-plugins.org/) package layout, with Kettu-specific declarations under `extensions["sh.kettu"]` and assets under `sh.kettu/`. Portable `hooks.json` / `hooks/` files from other tools are detected and ignored (never executed).

## 2. Package Layout

A plugin package is a directory or archive of at most **2,000 files** and **50 MiB** total. Symbolic links, paths escaping the package root, Windows-reserved filenames, and case-colliding paths are refused.

```text
my-plugin/
├── plugin.json                  # Required manifest (<= 256 KiB)
├── mcp.json                     # Optional portable MCP servers (<= 256 KiB)
├── assets/
│   └── icon.png                 # Optional icon (PNG, JPEG, or WebP, <= 512 KiB; SVG is ignored)
├── skills/
│   └── <skill-name>/
│       └── SKILL.md             # Agent skill installed alongside the plugin
└── sh.kettu/
    ├── main.js                  # Optional Tier 2 bundled QuickJS script (<= 8 MiB)
    ├── commands/                # Slash commands (.md or <name>/command.md)
    ├── roles/                   # Agent roles (.md or <name>/role.md)
    ├── workflows/               # Workflow definitions (.yaml/.yml or <name>/workflow.yaml)
    ├── themes/                  # Theme JSON files (.json or <name>/theme.json)
    └── templates/               # Artifact templates (file or <name>/template.json + starters)
```

### Portable `mcp.json`

`mcp.json` must match the schema version declared in `plugin.json` (`1.0.0` or `1.1.0`) and declare explicit server transports (`stdio`, `streamable-http`, or `sse`, up to 50 servers):

- `stdio`: bare executable name on `PATH` or bundled path starting with `./` (must exist in the package; executable bit preserved). Supports `args` (up to 100), `env` (up to 60; `PLUGIN_ROOT` and `PLUGIN_DATA` are reserved and injected by Kettu), and `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` placeholder expansion.
- `streamable-http` / `sse`: requires `https://` (or `http://` on loopback `localhost` / `127.x.x.x` / `[::1]`) without embedded credentials or URL fragments, plus optional `headers`.

## 3. Manifest Reference (`plugin.json`)

### Top-Level Fields

| Field         | Type                        | Notes                                                                                                     |
| ------------- | --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `$schema`     | `string` (required)         | `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json` or `1.1.0`                                   |
| `name`        | `string` (required)         | Lowercase identifier matching `/^(?!.*(?:--\|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/`               |
| `displayName` | `string`                    | Human-readable title (supported in schema `1.1.0`)                                                        |
| `version`     | `string`                    | Package version string                                                                                    |
| `description` | `string`                    | Single-line summary (up to 2,000 characters)                                                              |
| `author`      | `{ name?, email?, url? }`   | Author metadata                                                                                           |
| `homepage`    | `string`                    | Project homepage URL                                                                                      |
| `repository`  | `string`                    | Source repository URL                                                                                     |
| `license`     | `string`                    | SPDX license identifier                                                                                   |
| `keywords`    | `string[]`                  | Discovery keywords                                                                                        |
| `category`    | `string`                    | Optional catalog category (`bots`, `notifications`, `devtools`, `productivity`, `integration`, `desktop`) |
| `locales`     | `Record<lang, LocaleEntry>` | Optional BCP-47 localized metadata (`name`, `title`, `description`, `summary`, `about`; up to 12 locales) |
| `i18n`        | `Record<lang, LocaleEntry>` | Alias for `locales` (merged with `locales` and `extensions["sh.kettu"].locales`)                          |
| `extensions`  | `{ "sh.kettu"?: ... }`      | Client-specific extensions                                                                                |

### `extensions["sh.kettu"]` (Format 1)

| Field           | Requires `script` | Permission Needed | Description                                                                                                                                                |
| --------------- | ----------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`        | No                | None              | Required; must be `1`                                                                                                                                      |
| `kettu`         | No                | None              | Semver range of the Kettu releases the plugin works with (e.g., `>=0.1.80`), compared with the release the app is built on, not with the app's own version |
| `category`      | No                | None              | Overrides top-level `category`                                                                                                                             |
| `tags`          | No                | None              | Up to 12 discovery tags, at most 32 characters each                                                                                                        |
| `locales`       | No                | None              | Localized metadata overrides by BCP-47 tag                                                                                                                 |
| `title`         | No                | None              | Localized title string or `Record<lang, string>`                                                                                                           |
| `description`   | No                | None              | Localized description string or `Record<lang, string>`                                                                                                     |
| `script`        | —                 | None              | Package-relative `./...` path to the single bundled JS file                                                                                                |
| `api`           | Yes               | None              | Required when `script` is set; currently `1`                                                                                                               |
| `permissions`   | No                | —                 | Explicit allowlist of permissions requested by the script                                                                                                  |
| `events`        | No                | Per event         | The `session.*`, `task.*` and `autofix.*` events that wake the script (see [Events](#11-events)); any other name is skipped with a warning                 |
| `settings`      | No                | None              | Declarative settings (`boolean`, `string`, `select`, `secret`, `url`); supports localized `title`, `description`, and `options[].title`                    |
| `tools`         | Yes               | `tools`           | Up to 16 MCP tools exposed to agents as `<plugin>__<tool>`                                                                                                 |
| `views`         | Yes               | None              | Declarative UI views (`list`, `detail`, `form`, `actions`), optionally `pane: true` or `page: true`                                                        |
| `actions`       | Yes               | None              | Search / command palette actions (`action.run`)                                                                                                            |
| `mentions`      | Yes               | `prompt.attach`   | Composer `@` mention sources (`mention.search`, `mention.content`)                                                                                         |
| `links`         | Yes               | `network:<host>`  | Hover link reference patterns (`link.card`) restricted to granted network hosts                                                                            |
| `channels`      | Yes               | None              | One-way notification channels (`channel.notice`)                                                                                                           |
| `botChannels`   | Yes               | `bots.bridge`     | Bidirectional Bot chat channels (`botChannel.*`)                                                                                                           |
| `syncBackend`   | Yes               | None              | Pluggable E2EE cloud sync storage backend (`sync.*`)                                                                                                       |
| `memoryBackend` | Yes               | None              | Pluggable memory storage backend (`memory.*`)                                                                                                              |
| `quotaSource`   | Yes               | None              | Read-only plan quota cards supplied by the `quota.read` hook                                                                                               |
| `native`        | No                | —                 | Tier 3 native integration declaration (boolean or descriptor object)                                                                                       |

### `extensions["com.anzhiyu.yuyucode"]`

What Yuyu Code has and upstream Kettu does not. An app before 0.2.2 passes over the whole entry.

| Field | Description                                                                    |
| ----- | ------------------------------------------------------------------------------ |
| `app` | Semver range of the Yuyu Code versions the plugin works with (e.g., `>=0.2.2`) |

#### Platform 2 manifest trial

Platform `1` remains the default for packages with only the original fields. To opt in to
platform `2`, use [the trial types](../packages/plugin-api/v2.d.ts) and keep the script's
`format` and `api` at `1`. The capability `yuyu.manifest@1` covers negotiation, review
and permission requests, and `yuyu.pages@1` covers declarative pages. Desktop hosts also
offer `yuyu.profiles@1` for local settings, `yuyu.jobs@1` for managed jobs, and
`yuyu.files@1` and `yuyu.media@1` for images the user chooses. The manifest arrived in 0.2.5,
profiles in 0.2.6, and pages and jobs in 0.2.7. No release has the two for images yet.

This example targets a development host with no release version. The deliberately high `app`
minimum keeps version-aware released hosts from installing it. Before publishing, set the
minimum to the first release that provides every required capability.

```json
{
  "app": ">=999.0.0",
  "platform": 2,
  "requires": ["yuyu.manifest@1"],
  "optional": ["yuyu.media@1"],
  "optionalPermissions": ["usage.read"]
}
```

- `app`, `platform` and `requires` are mandatory. Each capability includes a major version.
  An unknown requirement prevents installation. A missing `optional` capability disables only
  its feature. Declaring a capability never grants permission.
- Keep required script permissions in `sh.kettu`. List required platform `permissions` here.
  Put permissions the plugin can do without in `optionalPermissions`. The sets must be disjoint.
  Unknown optional entries stay unavailable. The first supported call that needs optional
  access asks the user. Refusal leaves the permission out of `granted`, and a call that needs
  it fails with `permission_denied` without asking again until the user next presses something
  of the plugin or an agent calls one of its tools. An approval lasts until the plugin is
  disabled, reloaded or updated.
- A host may recognize a declaration for review before it implements its feature. Today
  `yuyu.library`, `yuyu.media.export` and `yuyu.sessions.attach` describe access in the
  preview. Each required permission must also name its capability in `requires`, as listed in
  the [contract](../packages/plugin-api/contract.json). Requiring one of those three
  permissions blocks installation.

The installer checks the following declarations even when the capability is optional.
Keep them inside the Yuyu extension so a host that understands only API 1 cannot register them.
Declared `tools` create no runtime tools in this trial, and only managed jobs send the
`operations` of a profile.

- `pages` declare an `id`, `title` and optional `icon`. Each `sidebar` entry links its `id` to
  a declared `page` and can specify a `title` and `icon`. Name `yuyu.pages@1` in the capability
  lists. The limits are eight pages and one sidebar entry.
- Static `settings` and the `secret` field of each profile declare `key`,
  `type` (`secret`), `title`, `required`, `access` and `sync`. By default a static secret is
  optional, readable (`read`) and eligible for encrypted sync. `inject` always requires an
  explicit `"sync": false`. The installer rejects an implicit or true value on both install
  and update. The legacy `settings.secret` cannot read these fields. The contract records
  these policies as `yuyu.settings` and `yuyu.profiles.secret`.
- `profiles` declare `id`, `kind` (`endpoint`), `auth`, an inline `secret` or a reference
  (`secretKey`) to a static injected secret, exact `downloadDomains` and `operations`.
  Inline secrets require explicit `inject` access. An operation declares `id`, `method`,
  relative `path`, `body`, `parameters`, `result` (supporting optional `skipIf` on JSON items),
  and optional `poll` (`method: "GET"`, relative `{jobId}` path, `idField`, `statusField`,
  `doneValues`, `failedValues`) for asynchronous providers. Name `yuyu.profiles@1`. The limits are
  eight templates and eight operations per template.
- `tools` declare `name`, `description`, `input` and optional `intent` and `page`. Name
  `yuyu.tools@1` and request the original `tools` permission. Both tool lists share the
  16-tool limit.

### Local profiles and secrets

Request `yuyu.profiles.use` in the Yuyu extension to list profiles or request edits. Wait until
the script is active. A host without a local profile manager omits `yuyu.profiles@1`.

- `yuyu.profiles.list` accepts `{ template? }` and returns up to 32 rows for this installation.
  Each row has `id`, `label`, `kind`, `model`, `enabled`, `isDefault`, `revision` and
  `secretState` (`missing`, `set`, `reenter` or `locked`). Service addresses remain private.
- `yuyu.profiles.manage` accepts `{ template, action, id? }`. Omit `id` for `add` and supply
  it for `edit`, `copy`, `disable`, `delete` or `setDefault`. The `{ pending }` handle
  acknowledges a request. Only the local user can save a change in the protected dialog.
  Scripts cannot supply an address or credential. Saving makes no network request.
- `yuyu.settings.secret` needs no additional permission. Pass `{ key }` for a static
  `read` setting declared in the Yuyu extension. The result is a string of at most 8,192
  bytes or `null` if missing. Locked storage fails with `unavailable`. A script with network
  permission can transmit a readable value.

Each inline credential belongs to one profile and its approved destination. A template that
references a static `inject` field via `secretKey` allows only one instance. Copies and
changed destinations need fresh credentials. Neither secret reader can read injected values.
Changing a declaration to `read` invalidates the injected value. Restoring sync eligibility
requires separate consent and a new value. On Windows and Linux, programs running with full
access as the same system user may still be able to decrypt local data.

### Managed background jobs (`yuyu.jobs@1`, permission `yuyu.jobs.submit`)

Desktop hosts that provide `yuyu.profiles@1` also provide `yuyu.jobs@1` for billed or
long-running remote operations backed by a profile's injected credential.

- **Permissions and scope**: calling `yuyu.jobs.submit` requires `yuyu.jobs.submit` and
  `yuyu.profiles.use`, plus `yuyu.library` whenever `collection` is specified. Submissions are
  accepted only during a live originating user action (`yuyu.page.action` or a trusted tool
  invocation); timers, `yuyu.page.data`, and background events are rejected.
- **Per-request cost confirmation**: `yuyu.jobs.submit` freezes the validated request, pins any
  referenced media items, reserves storage quota, and enters `awaitingConsent`. The host shows
  a dedicated local cost confirmation dialog (never shared with session permissions, never
  supporting Always Allow, and never answerable by plugins, Bots, routines, or paired devices)
  before decrypting credentials or sending any network traffic. The dialog shows every value the
  request will send, including those fixed in the manifest, and reads the number of images from
  the request's own `n` field. A request may ask for at most 4 images and send at most 40 values
  besides the prompt, the model and `n`; one that exceeds either is rejected. Without an `n` the
  dialog says that the service decides the number. The prompt and each reference image appear once
  on their own; any further place they are sent in is listed like the other values.
- **Direct public HTTPS and isolated workers**: the host injects credentials in a short-lived
  worker, connects directly to public HTTPS destinations without proxies or redirects, streams
  responses up to 96 MiB through an isolated zero-secret parser worker, downloads result URLs
  without credentials only from exact declared `downloadDomains`, and decodes output images
  sequentially in a sandbox before returning handles.
- **Lifecycle calls and events**:
  - `yuyu.jobs.submit` (`{ profile, revision, operation, request, refs?, collection? }`) -> `{ job, state }`
  - `yuyu.jobs.get` (`{ job }`) -> `PluginJobSnapshot`
  - `yuyu.jobs.list` (`{ cursor?, limit? }`) -> `{ jobs, next? }`
  - `yuyu.jobs.cancel` (`{ job }`) -> `{ job, state, mayHaveBeenCharged? }`
  - `yuyu.jobs.retryDownload` (`{ job, index }`) -> `{ job, state }` (re-downloads only the failed
    item from its cached URL without re-submitting the upstream POST)
  - Event `yuyu.job.changed` (`{ job, state, sequence }`) notifies the script whenever one of its
    jobs advances state.
- **Restart recovery**: jobs interrupted before receiving a server job ID become `unknown` on
  restart rather than auto-retrying a potentially billed POST. Pollable operations with a saved
  `poll` descriptor and server job ID resume polling; pending item downloads resume while their
  cached URLs remain valid. A status check that fails also leaves a job `unknown`, since the
  service may still finish it, and the user can check again from its card.
- **Temporary results**: without a `collection`, results are kept for 15 minutes after the job
  finishes. Their items then become `missing`.

### Images the user chooses (`yuyu.files@1` and `yuyu.media@1`, permission `yuyu.files.pick`)

On a desktop host a page can ask its user for images, such as references for the one to make. The
script gets references to them. It never gets a path, a file name or the image itself.

```js
const images = new Map()

kettu.on('yuyu.page.action', async ({ action }) => {
  if (action === 'add') await kettu.call('yuyu.files.pick', { multiple: true, maxItems: 4 })
})

kettu.on('yuyu.page.result', (result) => {
  if (result.outcome === 'accepted') images.set(result.instance, result.value.items)
})
```

- **Asking**: `yuyu.files.pick` (`{ accept?, multiple?, maxItems?, source? }`) opens the system's
  file picker over the page, once for each `yuyu.page.action` and only while that action runs. In a
  timer, another event or a tool it fails with `permission_denied` before the user is asked for the
  permission. It fails with the same code once the page has closed, even if its action still runs.
  `accept` lists the types to offer: `image/png`, `image/jpeg` and `image/webp`, all three if left
  out. The user chooses one image, or with `multiple` up to `maxItems`. `source` can only be `system`
  for now.
- **Answer**: the call returns `{ pending }` as soon as the picker is open. The page hears how it ended
  in `yuyu.page.result` (`{ instance, pending, outcome, value?, failureCode? }`). `accepted` brings
  `value.items`. `declined` means the user closed the picker, which is no error, and `expired` that 15
  minutes went by. `failed` means none of the images was taken: the app tells the user why, and
  `failureCode` tells the script (`unsupported_type`, `too_large`, `busy`, `unavailable` or `failed`).
  Images chosen before stay. The app reads the page again when the listener is done, or after 30
  seconds, unless the picker was closed. A page that closed meanwhile is told nothing.
- **References**: an item has `ref`, `mime`, `width`, `height`, `bytes` and `expiresAt`. The type and
  size are what the file really holds, whatever its name says, and an animated image is refused. Put
  `ref` in a component that shows images, such as `mediaPicker`, or in the `refs` of
  `yuyu.jobs.submit`. It works for this plugin alone, on the page it was chosen on. It ends after 15
  minutes, when the page closes or the user takes the image off it, and when the plugin is turned off,
  reloaded or updated. A job keeps the images it was submitted with.
- **Looking up and letting go**: `yuyu.media.describe` (`{ refs }`) returns `{ items }` with those of
  the images the plugin still holds, so ask it before drawing them again. `yuyu.media.release`
  (`{ refs }`) lets go of images and returns how many as `{ released }`. A reference that ended or
  belongs to someone else is passed over by both.
- **Limits**: a plugin holds up to 14 images at a time, each a still image of at most 20 MiB, 8,192
  pixels a side and 32 million pixels, and 64 MiB together. With 14 held, `yuyu.files.pick` fails with
  `busy` until some are released.
- **Other hosts**: one without a window of its own, such as a server, has neither capability. List them
  under `optional` and check `capabilities` in [`yuyu.api.info`](#what-the-app-has) to do without.

### Localized Settings Example

`settings` entries accept either a plain string or a BCP-47 language map for `title`, `description`, and `select` option `title` fields:

```json
{
  "settings": [
    {
      "key": "endpoint",
      "type": "url",
      "title": { "en": "Server URL", "zh-CN": "服务器地址" },
      "description": { "en": "Base endpoint URL.", "zh-CN": "基础接口地址。" },
      "required": true
    },
    {
      "key": "mode",
      "type": "select",
      "title": { "en": "Sync mode", "zh-CN": "同步模式" },
      "default": "auto",
      "options": [
        { "value": "auto", "title": { "en": "Automatic", "zh-CN": "自动" } },
        { "value": "manual", "title": { "en": "Manual", "zh-CN": "手动" } }
      ]
    },
    {
      "key": "apiToken",
      "type": "secret",
      "title": { "en": "API token", "zh-CN": "API 令牌" },
      "required": true
    }
  ]
}
```

Secrets never accept a `default`. The host protects them in storage (max 8,192 bytes), never
shows a saved secret again and omits it from ordinary settings snapshots. If **Keys and
tokens** is on in cloud sync (off by default), eligible secrets sync between your own devices
through the end-to-end encrypted credential vault. The server cannot read them. Profiles and
secrets marked `"sync": false` stay out of that vault. Marking a legacy `string`, `url` or
`secret` setting `"required": true` puts the plugin in `needsSetup` state until filled.

## 4. Permissions and Update Security

The installing host shows the package source, version, minimum host version, required
capabilities, required and optional access, full tool descriptions, service destinations,
download domains, possible charges and access to history. For a plugin with pages and network
access, review each domain that can receive text entered on a page.

On a host that needs upgrading, the user can upgrade or cancel. Installation checks the
reviewed package and host again. A client that cannot display the full platform 2 review
cannot approve it. API 1 scripts keep their existing permissions. Platform 2 also supports
first-use approval for optional access.

### Marketplace review (trial)

Builds without a built-in Marketplace public key retain API 1 installs, updates, sync restore
and manual rollback. They reject platform 2 packages, even if a response includes a review.
Both generations can declare script API 1. The normalized platform declaration distinguishes them.

The first build with the key activates `marketplace.review` for every Marketplace plugin
version, including API 1, official packages, compatibility candidates and sync restores. A
missing or invalid signed review blocks installation or update and leaves the installed version
in place. Runtime settings and downloaded data cannot turn verification off. Ship the key with
the signed index and per-version review service. Platform 2 submissions remain blocked until
then. The separate Tier 3 native channel keeps its existing checks.

The version response supplies `pluginReview` alongside `files`. Its fields are `indexVersion`
(a positive safe integer shared across the index), `current` (the current version of this listing),
`status` (only `approved` installs), `packageSha256`, `manifestSha256` and `signature`. The
signature uses Ed25519 and padded standard Base64. Sign the UTF-8 bytes of this compact JSON
array, with the listing's version list sorted by UTF-16 code unit.

```js
JSON.stringify([
  'yuyu.market.plugin.v1',
  indexVersion,
  listing.id,
  listing.handle,
  listing.slug,
  listing.official,
  current,
  [...listing.versions].sort(),
  selectedVersion,
  packageSha256,
  manifestSha256,
  status,
])
```

- Digests use lowercase SHA-256 hex. Hash the compact JSON array of all
  `[path, byteLength, fileSha256]` rows sorted by path in the same order. Use package-relative
  paths with forward slashes. The host derives file modes from the bytes.
- Hash the installing parser's normalized manifest without top-level `warnings`. Use UTF-8,
  JSON string and number encoding, recursively sorted object keys in the same order, no
  whitespace and unchanged array order. Omit undefined properties. The offline kit produces
  both digests. The installer recomputes them from the download.
- With the key built in, the host remembers the highest authenticated index and current version.
  It pins the source and installed version's bytes across restarts and removal. It rejects
  rollback, including manual rollback of a Marketplace plugin. A fresh install may select a
  compatible older release from the same signed index if it meets the saved minimum.

For each version, submit replayable examples for first use, populated data, loading, failure,
denied access and full storage. Review tool descriptions for instructions to the model. Check
operations against the provider documentation, every download domain against observed traffic,
charges and data removal against the disclosure, and pages for imitation of system UI. Exercise
light, dark and custom themes, narrow and wide windows, English and Chinese, keyboard and screen
reader access, contrast, disabled controls and reduced motion. Switching themes must keep input
and send no requests. Apply the same checks to official packages.

### Complete Permission Table

| Permission                          | Risk    | Grants                                                                                                                                                                                                                                 |
| ----------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(none)_                            | —       | `yuyu.api.info`, `api.version`, `app.locale`, `app.colorMode`, `settings.*`, `yuyu.settings.secret`, `storage.*`, `status.set`, `random.bytes`, `crypto.sha256`, `crypto.hmacSha256`, `encoding.base64Encode`, `encoding.base64Decode` |
| `yuyu.profiles.use`                 | high    | `yuyu.profiles.list` and `yuyu.profiles.manage` for the current plugin (desktop, platform 2)                                                                                                                                           |
| `yuyu.jobs.submit`                  | high    | `yuyu.jobs.submit`, `yuyu.jobs.get`, `yuyu.jobs.list`, `yuyu.jobs.cancel`, `yuyu.jobs.retryDownload`, and `yuyu.job.changed` (desktop, platform 2; requires per-request local cost confirmation)                                       |
| `yuyu.files.pick`                   | caution | `yuyu.files.pick`, and `yuyu.media.describe` and `yuyu.media.release` for the images it brought (desktop, platform 2; the user picks each image in the system's file picker)                                                           |
| `network:<domain>`, `network:*.<d>` | normal  | `network.fetch`, `network.download`, and `network.ws.*` to that domain or its subdomains (default-port HTTPS/WSS, public IPs only, no redirects)                                                                                       |
| `network.custom`                    | high    | Extends `network.*` to origins explicitly saved by the user in `url` settings or Bot channel connection URL fields (may use `http://`, custom ports, or private/loopback addresses; still no redirects)                                |
| `sessions.summary`                  | normal  | `sessions.list` and read-only session, workflow step, and AutoFix summary events (no message text)                                                                                                                                     |
| `sessions.content`                  | high    | `sessions.read`, user prompt text in `session.beforeSend`, tool titles in `session.toolFinished`, and session text in channel notices                                                                                                  |
| `sessions.start`                    | high    | `sessions.start` (capped at Auto mode, max 3 working at once, max 10 starts per rolling 24 hours) and `sessions.send` to plugin-started sessions                                                                                       |
| `tools`                             | normal  | Registers declared `tools` on Kettu's MCP service for agents to invoke                                                                                                                                                                 |
| `prompt.attach`                     | caution | `session.beforeSend` hook (attach context; never mutates user prompt) and composer `@` `mentions`                                                                                                                                      |
| `requests.check`                    | caution | `session.permissionRequested` hook (may return `{ deny }`, never allow; skipped in Full access)                                                                                                                                        |
| `requests.answer`                   | high    | `requests.answer` (`allow_once` or `deny` only) and pending command/path details in `channel.notice`                                                                                                                                   |
| `bots.bridge`                       | high    | `bots.list`, `bots.inbound`, `bots.channelStatus`, `bots.credentials`, and `botChannels` hooks                                                                                                                                         |
| `kettu.connector`                   | high    | `connector.session` (Kettu Cloud Connector endpoint, host ID, and account bearer token)                                                                                                                                                |
| `remote.hosts`                      | normal  | `remote.hosts.list` (sanitized paired host list; never exposes IPs, ports, keys, or tokens)                                                                                                                                            |
| `remote.stream`                     | high    | `remote.inbox.status`, `remote.inbox.send`, `remote.stream.send`, `remote.message` events, and Tier 3 local stream bus                                                                                                                 |
| `remote.forward`                    | high    | `remote.forward.listPorts`, `remote.forward.open`, `remote.forward.close`, `remote.forward.list` (loopback-only tunnels)                                                                                                               |
| `desktop.control`                   | high    | Desktop input injection and control mode for native remote-desktop plugins (checked at runtime on the host)                                                                                                                            |
| `usage.read`                        | normal  | `usage.limits.list` (cached per-account subscription quota snapshots using opaque non-PII keys; triggers no provider requests)                                                                                                         |
| `providers.read`                    | normal  | `providers.list` returns read-only provider summaries without API keys, key suffixes or custom headers                                                                                                                                 |
| `projects.add`                      | caution | `projects.add` (asks the user in a confirmation card to add a local folder as a Kettu sidebar project; blocks unsafe paths and never adds without explicit confirmation)                                                               |

### Update Approval Gate

Background safe auto-updates (`updates.autoUpdateSafeExtensions`) only install revisions whose privileged surface has not expanded or mutated. An update is **always held** for explicit user review when it:

- Comes from GitHub or requests high-risk access in either version, even for a script-only update.
- Changes any normalized platform 2 declaration, including labels, tool descriptions, parameter or result mappings, authentication, domains and secret policies.
- Introduces a `script` where none was installed before;
- Requests any permission not granted to the installed version;
- Adds any `mcp.json` server, or modifies an existing server's transport, `command`, `args`, `env`, `cwd`, `url`, `headers`, or referenced bundled executable/script file contents;
- Introduces or modifies a `native` declaration (`extensions["sh.kettu"].native`, `native.json`, `sh.kettu/native.json`, or bundled native binaries).

When the user approves a held update, Kettu re-verifies the fetched package's permissions, server digests, and native digest before applying (TOCTOU guard) and refuses the install if the upstream revision changed since review.

## 5. QuickJS Sandbox Runtime and Quotas

Every Tier 2 script runs in an isolated QuickJS WebAssembly runtime inside the dedicated `plugin-host` utility process (Node heap capped at **256 MiB** on both Desktop and Daemon). Scripts see only `kettu`, `console`, `setTimeout`, `clearTimeout`, `module`, and `exports`; no Node globals, filesystem access, child processes, or host objects are exposed. Every value crossing the boundary is serialized as JSON.

### Runtime Limits

| Resource / Limit                      | Value                                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QuickJS runtime memory                | 64 MiB per plugin                                                                                                                                                                                             |
| QuickJS call stack                    | 256 KiB per plugin                                                                                                                                                                                            |
| Script bundle size                    | 8 MiB                                                                                                                                                                                                         |
| Single sync turn / callback deadline  | 2,000 ms (`500 ms` for `session.beforeSend` & `session.permissionRequested`)                                                                                                                                  |
| Overall async call answer timeout     | 30,000 ms (`60,000 ms` default for `network.download`, `100,000 ms` for `projects.add` with a 90 s user confirmation card, `115,000 ms` for `view.action`/`action.run`, `120,000 ms` for `remote.inbox.send`) |
| JSON value crossing bridge            | 1 MiB (`3 MiB` for `sync.*` hooks and `syncBackend` plugins' `network.fetch` calls carrying 2 MiB ciphertext Base64)                                                                                          |
| Pending timers & in-flight host calls | 256 each per plugin; one more timer throws, and one more call fails with `busy`                                                                                                                               |
| Arguments of in-flight host calls     | 4 Mi characters of JSON per plugin, all together; a call past it fails with `busy`                                                                                                                            |
| Answers waiting for the plugin's turn | 16 Mi characters of JSON per plugin, all together; past it, a host call fails with `busy` and what the script answers is refused                                                                              |
| Host function name                    | 256 characters; a longer one stops the script                                                                                                                                                                 |
| Console log lines                     | 8 KiB each (truncated); 600 a minute per plugin                                                                                                                                                               |
| Crash circuit breaker                 | 3 crashes within 60 seconds disable the script: a passed deadline, memory or function name limit, or a throw while loading. Re-enabling (`plugins.setEnabled`) or reloading (`plugins.reload`) resets it      |
| Hang in a slow built-in               | The deadline cannot stop it, so the whole plugin host restarts, up to 25 s later, and every script loads again on use. 3 of these within an hour disable the script, until it is reset as above               |
| Plugin storage (`storage.*`)          | 256 KiB total JSON, 1,000 keys, 128 chars/key                                                                                                                                                                 |
| Status line (`status.set`)            | 120 characters, single line                                                                                                                                                                                   |
| Random bytes (`random.bytes`)         | 1..256 bytes per call (returned as lowercase hex)                                                                                                                                                             |
| Crypto & Base64 primitives            | 1 MiB raw byte ceiling per call                                                                                                                                                                               |
| `network.fetch`                       | 256 KiB request body & 256 KiB UTF-8 response body (`2,560 KiB` for `syncBackend` plugins); 1 s..60 s timeout (default 20 s)                                                                                  |
| `network.download`                    | 10 MiB per file; max 10 files / 64 MiB held per plugin; 5 min TTL, single-use handle                                                                                                                          |
| `network.ws.*`                        | Max 4 open WebSockets per plugin                                                                                                                                                                              |
| `sessions.start`                      | Max 3 concurrently working sessions and max 10 starts per rolling 24 hours per plugin                                                                                                                         |
| `remote.stream.send`                  | 256 KiB JSON payload per message                                                                                                                                                                              |

### Lifecycle and Lazy Activation

Scripts are **never** loaded at startup; they wake lazily when a declared trigger occurs (`events`, `views`, `actions`, `mentions`, `links`, `tools`, `channels`, `botChannels`, `syncBackend`, `memoryBackend`, `quotaSource`, or `remote.stream`). Once loaded, the sandbox stays alive until the plugin is disabled, removed, updated, rolled back, reloaded, tripped by the crash breaker, or the host restarts. Persist durable state in `storage.*` rather than relying on in-memory variables or timers across reloads.

## 6. Host API (`kettu.call` and `kettu.on`)

Scripts interact with Kettu exclusively through `kettu.call(name, ...args)` and `kettu.on(name, listener)`. [Events](#11-events) lists every event a script may listen to.

### Zero-Permission Primitives

- **The app**: `yuyu.api.info` (see [What the app has](#what-the-app-has))
- **Metadata & Settings**: `api.version`, `app.locale`, `app.colorMode`, `settings.get(key)`, `settings.secret(key)`, `yuyu.settings.secret({ key })`, `status.set(text | null)`
- **Storage**: `storage.get(key)`, `storage.set(key, value)`, `storage.delete(key)`, `storage.keys()`
- **Cryptography & Encoding** (Node built-in `crypto` & `Buffer`, 1 MiB cap per call):
  - `kettu.call('random.bytes', length)` -> lowercase hex string (`1..256` bytes)
  - `kettu.call('crypto.sha256', { data, encoding?: 'utf8' | 'base64' })` -> `{ hex, base64 }`
  - `kettu.call('crypto.hmacSha256', { key, keyEncoding?: 'utf8' | 'base64' | 'hex', data, dataEncoding?: 'utf8' | 'base64' })` -> `{ hex, base64 }`
  - `kettu.call('encoding.base64Encode', { data, urlSafe? } | { bytes, urlSafe? })` -> `{ base64, byteLength }`
  - `kettu.call('encoding.base64Decode', { data, output?: 'utf8' | 'bytes' })` -> `{ text?, bytes?, byteLength }`

```js
// Example: verifying an HMAC-SHA256 webhook signature inside a QuickJS plugin
const secret = await kettu.call('settings.secret', 'webhookSecret')
const { hex } = await kettu.call('crypto.hmacSha256', {
  key: secret,
  data: rawPayload,
})
```

### Errors

A failed `kettu.call` rejects with an `Error` whose `code` says why. `message` is for people and may change. An app before 0.2.2, and upstream Kettu, gives no `code`; treat that, and a code you do not know, as `failed`.

| `error.code`        | Meaning                                                              | What to do                  |
| ------------------- | -------------------------------------------------------------------- | --------------------------- |
| `unknown_function`  | This app has no call of that name                                    | Do without it; do not retry |
| `permission_denied` | The manifest does not name the permission, or the domain, it needs   | Change the manifest         |
| `invalid_params`    | The arguments do not fit                                             | Change the script           |
| `not_found`         | The session, computer, file or request they name is not there        | Read the list again         |
| `busy`              | Too much at once, or too often                                       | Try again later             |
| `timeout`           | No answer in time                                                    | Try again                   |
| `too_large`         | A value is past a limit                                              | Send less                   |
| `network_error`     | The address could not be reached                                     | Try again                   |
| `restricted`        | No plugin may do this, such as reach an address in a private network | Do not retry                |
| `host_offline`      | The other computer is not connected                                  | Wait for it                 |
| `unavailable`       | This or the other computer does not have or allow it, or not now     | Hide what needs it          |
| `failed`            | Anything else                                                        | Tell the user               |

A user who says no is not an error: `projects.add` answers with `outcome: 'declined'`, or `'expired'` when nobody answered.

### What the app has

```js
const info = await kettu.call('yuyu.api.info').catch(() => null)
// null: not told, as by an app older than 0.2.2 and by upstream Kettu. Use only what 0.2.1 has.
// { app, appVersion, kettuVersion, api, apiVersions, calls, events, granted, platforms, capabilities, limits }
if (info?.calls.includes('some.newCall')) {
  // ...
}
```

For a platform 2 script, check `platforms` and `capabilities` before starting work. A host
with `appVersion` set to `null` still checks capabilities. The host reports manifest quotas
in `limits`. The fields `api` and `apiVersions` still refer to script versions.

```js
const info = await kettu.call('yuyu.api.info').catch(() => null)
if (!info?.platforms?.includes(2) || !info.capabilities?.includes('yuyu.manifest@1')) {
  throw new Error('Upgrade Yuyu Code')
}
```

This check also covers older sideloads. Upstream Kettu and Yuyu Code through 0.2.1 can
ignore the entire Yuyu extension. Later hosts may support `app` and omit `platforms`.
Stop initialization in both cases. A legacy permission cannot replace a missing capability.

### Exporting Agent Tools (`tools` permission)

Declare each tool in `extensions["sh.kettu"].tools` with a closed JSON Schema (`additionalProperties: false`) and export a matching function:

```js
exports.lookup = async ({ query }) => {
  return `Result for ${query}`
}
```

Kettu validates arguments against the declared schema, exposes the tool to agents as `<plugin>__<tool>`, and returns thrown errors or timeouts safely to the agent.

## 7. Declarative Views, Search Actions, Mentions, and Link Cards

Plugins never render arbitrary HTML or CSS in the Kettu shell. Instead, scripts return typed JSON payloads that Kettu renders natively across desktop and web using its own components and theme tokens.

### Declarative Views (`views`)

Declare views with `id`, `kind`, localized `title`, optional `description`, `icon`, and either `pane: true` (session side panel tab) or `page: true` (inline section on the plugin's Marketplace page; mutually exclusive with `pane`):

| Kind      | Data Shape                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| `list`    | `rows` (up to 200) with `title`, `subtitle`, `mono`, `icon`, `badges`, `end`, `actions`, plus `empty`         |
| `detail`  | `title`, `subtitle`, `icon`, `badges`, `fields` (up to 50), Markdown `body` (up to 20,000 chars, no raw HTML) |
| `form`    | `fields` (up to 30: `switch`, `choice`, `text`) and a `submit` action                                         |
| `actions` | Optional `text` (up to 500 chars) and 1..12 action buttons                                                    |

Handle `view.data` (30 s deadline) to supply data and `view.action` to handle clicks, optionally returning `{ notice?, error?, open?: { view, params? } }`.

### Search Actions (`actions`)

Declare entries under `actions` and handle `action.run`. Actions appear in Search under the plugin's group and as buttons on the plugin page. Returning `{ open: { view } }` opens a declared `pane` view in the active session.

### `@` Mentions (`mentions`, requires `prompt.attach`)

Handle `mention.search` (3 s deadline, up to 20 items) and `mention.content` (5 s deadline, up to 16,000 chars per item / 48,000 chars per message) to inject external items into prompts as clearly attributed attachments without altering user text.

### Link Reference Cards (`links`)

Declare `https://host/path` patterns (literals, `*`, `{param}`, trailing `**`) restricted to hosts covered by the plugin's `network:` permissions. Handle `link.card` (3 s deadline) to return a structured hover card using one of five layout templates: `summary` (default), `grid`, `media-row`, `media-banner`, or `reference`. Card images (`media.src`, `footer.image`) may be PNG/JPEG/WebP `data:` URLs (up to 512 KiB) or `https://` URLs on permitted domains, which the host fetches and validates before display.

### Platform 2 Pages (`yuyu.pages@1`, permission `yuyu.pages`)

A platform 2 plugin can declare full-window pages under `extensions["com.anzhiyu.yuyucode"].pages` and at most one left-sidebar entry under `sidebar`, with `requires: ["yuyu.pages@1"]` and `permissions: ["yuyu.pages"]`.

- **Window isolation**: each open page instance is bound to the desktop window port that opened it. Another window or a paired device cannot read it, invoke its actions, fetch its media previews or close it. Closing a window or disabling/updating the plugin closes its instances and delivers `yuyu.page.closed`.
- **Hooks and calls**: handle `yuyu.page.data` (30 s deadline) to return `{ body, aside?, actions?, next? }`, and `yuyu.page.action` to handle enabled actions drawn in the current revision, optionally returning `{ refresh?, open?: { page, params? }, notice? }`. Call `yuyu.pages.invalidate` (`{ page }`) to request a refresh of open windows showing that page, coalesced to at most 2 refreshes per second per page.
- **Action values**: a form submit, dialog action or composer submit receives only its own fields in `values`. Nested forms, dialogs and composers are separate. A tab action receives just the newly selected tab. Other actions receive an empty object. Give each field-bearing action a distinct ID, including across the header and body. Closing a dialog without submitting discards its edits.
- **Pagination**: when a media grid's `next` action triggers a refresh, the next `yuyu.page.data` request includes the page's `next` string as `cursor`. Other refreshes omit it.
- **Images from the user**: the `add` action of a `mediaPicker`, or of the `media` in an `imageComposer`, is where to call [`yuyu.files.pick`](#images-the-user-chooses-yuyufiles1-and-yuyumedia1-permission-yuyufilespick). What the user chose arrives with `yuyu.page.result`. Until then the app shows a place for each new image, and the page's actions wait. An image the user removes ends at once, and the page is read again. In a list the user has put in order, new images go to the end.
- **Host components**: pages compose only the host's declarative components: `text`, `icon`, `badge`, `button`, `empty`, `error`, `skeleton`, `section`, `stack`, `toolbar`, `tabs`, `form`, `fieldRow`, `list`, `detail`, `menu`, `dialog`, `textInput`, `textArea`, `numberField`, `select`, `switch`, `segmented`, `mediaPicker`, `optionsPopover`, `profilePicker`, `submitSummary`, `imageComposer`, `ideaCards`, `mediaGrid`, `mediaViewer`, `batchRow`, and `progress`.
- **Responsive layout**: `widthClass` (`wide` or `narrow`) lets wide views display `aside` beside `body` and narrow views stack `aside` above `body` without clearing typed inputs or losing focus.
- **Provenance and boundaries**: the host always displays the plugin's name and source badge on sidebar entries, page headers and ordinary plugin dialogs, refuses system-impersonating names or icons (`settings`, `user`, `lock`, `check`), disallows password input fields, warns locally on text that looks like an API key, and rejects raw CSS, HTML, SVG, inline styles, coordinates or external image URLs. Plugin display names, page titles and sidebar labels in every language are limited to 40 characters and must not contain repeated spaces or invisible padding. Each answer is bounded to 256 KiB UTF-8, 300 nodes, depth 8, 30 form fields, 50 thumbnails and 8,000 prompt characters.

## 8. Pluggable Backends and Bridges

### Cloud Sync Backend (`syncBackend`)

A plugin declaring `syncBackend: { id, title, description? }` can be selected in **Settings > Cloud sync** as an end-to-end encrypted storage backend. Kettu encrypts and decrypts everything on the host before calling the plugin—scripts only ever see opaque Base64 ciphertext (`<= 2 MiB` per object) and metadata.

Handle six hooks (activated via `syncBackend:<id>`):

- `sync.getStatus` -> `{ generation, nextRevision, itemCount, usedBytes, quotaBytes }`
- `sync.listItems` (`{ sinceRevision, limit? }`) -> `{ generation, latestRevision, hasMore, items }`
- `sync.getItem` (`{ domain, itemId }`) -> `SyncBackendItem | null`
- `sync.putItem` (`{ domain, itemId, generation, expectedEtag, schemaVersion, ciphertextBase64, deviceId? }`) -> `{ ok: true, revision, etag, sizeBytes, updatedAt }` or `{ ok: false, conflict: true, currentEtag, currentRevision }`
- `sync.deleteItem` (`{ domain, itemId, generation, expectedEtag, deviceId? }`) -> `{ ok: true, revision, etag, tombstoneExpiresAt }` or conflict
- `sync.resetVault` -> `{ generation, nextRevision, updatedAt }`

### Memory Backend (`memoryBackend`)

A plugin declaring `memoryBackend: { id, title, description?, layers, capabilities }` can back any subset of `global`, `project`, and `bot` memory layers in **Settings > Memory**. Project scopes carry portable `projectKey` + `projectName` identifiers (never local paths).

Handle seven hooks (activated via `memoryBackend:<id>`):

- `memory.getStatus` (5,000 ms deadline) -> `{ healthy, summary?, counts?, quota? }`
- `memory.getSessionContext` (1,500 ms **hard fail-open** deadline) -> `{ kind: 'entries', entries, total? }` or `{ kind: 'text', text, total? }`
- `memory.list` (`{ scope, query?, offset, limit }`) -> `{ items, hasMore, total?, mode? }`
- `memory.get` (`{ scope, id }`) -> `MemoryBackendEntry | null`
- `memory.create` / `memory.update` -> `{ ok: true, entry }` or `{ ok: false, code, message }`
- `memory.delete` -> `{ ok: true, deleted }` or `{ ok: false, code, message }`

### Bidirectional Bot Channels (`botChannels`, requires `bots.bridge`)

Declare one or more chat integrations under `botChannels` with capabilities (`direct`, `group`, `pairing`, `replyModes`, `scopes`, `sharedApp`, `proactiveSend`) and optional per-Bot `connection` credential schemas (`fields`, `ownerIdentity: 'platform' | 'connection'`).

- Handle `botChannel.start`, `botChannel.stop`, `botChannel.reply`, `botChannel.send` (optional hook returning `{ ok, messageId?, error?, code? }` for host-initiated proactive outbound push to paired targets), and `botChannel.test`.
- Call `bots.inbound` to deliver normalized external messages (including optional `network.download` file handles), `bots.list` to inspect routed Bots, `bots.channelStatus` to report connection status, and `bots.credentials` to fetch a Bot connection's keychain credentials.
- A private message (`isDirect: true`) may carry `chatTitle`, such as the sender's name: Kettu cleans it and uses it as the title of the chat it opens, instead of the default one. It never renames an open chat, and changes neither pairing nor permissions.
- `bots.inbound` uses Kettu's Bot router and guardrails independently of `sessions.start`'s daily rate limit.

### External Quota Sources (`quotaSource`)

A Tier 2 plugin can supply read-only plan quota cards to **Usage › Plan quota**, the sidebar plan ring, and Model Provider session composer limit notices by declaring `extensions["sh.kettu"].quotaSource` in `plugin.json`:

```json
{
  "extensions": {
    "sh.kettu": {
      "api": 1,
      "script": "sh.kettu/main.js",
      "permissions": ["network.custom", "providers.read"],
      "settings": [
        { "key": "baseUrl", "type": "url", "title": { "en": "Gateway URL" } },
        { "key": "token", "type": "secret", "title": { "en": "Read-only token" } }
      ],
      "quotaSource": {
        "id": "my-gateway",
        "title": { "en": "My Gateway" },
        "minRefreshSeconds": 60
      }
    }
  }
}
```

- Handle `quota.read` with `kettu.on('quota.read', async ({ reason, force, now }) => ({ version: 1, cards: [] }))`. Return your cards within 10 seconds. The host activates the script on demand and validates each card.
- Only plugins that declare `quotaSource` can request a refresh with `kettu.call('quota.invalidate')`. The call returns `{ accepted: boolean }`. The host accepts at most one request per plugin every five seconds.
- With `providers.read`, call `kettu.call('providers.list')` to get provider summaries (`id`, `name`, `kind`, `presetId`, `isLocal`, `endpoints`, `models`). Set `card.route = { providerId, active }` so Yuyu Code can show quota notices for sessions using that provider.
- For a single account, set `accountIdentityHash` to the lowercase hex SHA-256 digest of `"kettu:quota-account:v1\0" + canonicalBrand + "\0" + email.trim().toLowerCase()` using `kettu.call('crypto.sha256', ...)`. Yuyu Code keeps the newest reading for matching accounts across subscriptions and external sources. Omit the hash for pooled accounts.
- These cards show plan limits and balances without changing the usage statistics database. For providers that serve the same v1 payload at `GET /v1/kettu/quotas`, configure the source directly in **Settings › Model providers**.

## 9. Tier 3 Native Plugins

Tier 3 native plugins execute OS-native helper binaries outside QuickJS (for example, hardware-accelerated screen capture/input or macOS notch overlays). Because native binaries run outside the WASM sandbox, **Tier 3 native plugins are currently distributed exclusively through Kettu's official signed release channel** rather than arbitrary third-party installs:

- Release channel manifests are verified with Kettu's Ed25519 release signing keys, and every downloaded binary is verified by SHA-256 before activation.
- Helper processes spawn with a minimal sanitized environment (no user shell env, agent credentials, or cloud tokens), communicate control frames over bounded `<= 1 MiB` stdio JSON lines, and use per-launch `0600` Unix domain sockets / Windows named pipes authenticated by a 32-byte one-time token for binary streaming.
- Native capabilities such as `desktop.control` are enforced at runtime by the host before granting control mode or forwarding input events.
- Native helpers share a 3-crashes-per-minute circuit breaker so a helper crash never destabilizes Kettu.

## 10. Local Development and Verification

1. Create a folder with `plugin.json` (and `sh.kettu/main.js` for Tier 2).
2. Copy [`packages/plugin-api/index.d.ts`](../packages/plugin-api/index.d.ts) into your project or reference it via `/// <reference path="..." />` for full TypeScript checking of `kettu.call`, `kettu.on`, and manifest shapes.
3. In Kettu, open **Marketplace > Installed** and add the local plugin folder. Local plugins are marked as **Dev**.
4. After editing files in the folder, click **Reload** on the plugin's page (which re-reads the manifest/script and resets any crash circuit breaker) and inspect plugin logs in Kettu's logs under `plugin:<pluginId>`.

Those logs, and the errors a script throws, show `<redacted>` in place of each secret the script has
read, and of common shapes of keys, tokens and passwords. A secret under 8 characters is masked only
by such a shape, and a Base64, hashed or shortened form of one is not recognized, so do not log them.

### Offline development kit (trial)

From a client checkout with dependencies installed, run `pnpm plugin:kit`. Copy the entire
`out/plugin-kit` directory to use the matching compiler, types, schema, test host and template
offline. With Node.js on the path, run these commands from the copied directory.

```sh
node plugin.cjs create my-studio --template image-studio --lang ts
node plugin.cjs check my-studio
node plugin.cjs test my-studio
node plugin.cjs test my-studio --host
node plugin.cjs dev my-studio --watch
# Stop the watcher before packing.
node plugin.cjs pack my-studio
```

The `development.reload` policy requires review and reinstallation when a local folder adds a
script, requests more access or changes a privileged server or native component. The watcher
accepts only unchanged declarations and uses disposable storage, fake services and QuickJS.
The kit plays the desktop app: pages, services, paid jobs and file pickers run against fixtures. No
picker opens, no image is read and no request leaves the computer.
Review changes with `check --against` and restart the watcher. Optional grants expire with each
script instance. See the [kit guide](../packages/plugin-api/kit.md) for the replay format and
the limits of this trial. Packing creates a local bundle and inventory and never publishes it.

## 11. Events

`Declared by` is the part of the manifest that wakes the script for the event. The ones with `—` only reach a script that already runs. A listener of an event that asks for an answer returns it, or a promise of it; what any other listener returns is ignored.

| Event                         | Declared by     | Permission         | When                                                    | Stability |
| ----------------------------- | --------------- | ------------------ | ------------------------------------------------------- | --------- |
| `app.locale`                  | —               | —                  | The interface language changed                          | Stable    |
| `app.colorMode`               | —               | —                  | The window went light or dark                           | Stable    |
| `settings.changed`            | —               | —                  | A setting of the plugin was set                         | Stable    |
| `session.started`             | `events`        | `sessions.summary` | A session came into the sidebar                         | Stable    |
| `session.beforeSend`          | `events`        | `prompt.attach`    | The user is sending a message; may return `{ attach }`  | Stable    |
| `session.permissionRequested` | `events`        | `requests.check`   | An agent asks to use a tool; may return `{ deny }`      | Stable    |
| `session.toolFinished`        | `events`        | `sessions.summary` | A tool call completed or failed                         | Stable    |
| `session.turnEnded`           | `events`        | `sessions.summary` | A turn ended, or failed                                 | Stable    |
| `session.needsUser`           | `events`        | `sessions.summary` | A request or an error waits for the user                | Stable    |
| `session.pullRequestChanged`  | `events`        | `sessions.summary` | A pull request of a session opened or changed           | Trial     |
| `task.stepStarted`            | `events`        | `sessions.summary` | A step of a workflow task started                       | Trial     |
| `task.stepEnded`              | `events`        | `sessions.summary` | A step of a workflow task ended                         | Trial     |
| `autofix.changed`             | `events`        | `sessions.summary` | An AutoFix watch changed                                | Trial     |
| `channel.notice`              | `channels`      | —                  | The user sent a notice to one of the `channels`         | Stable    |
| `view.data`                   | `views`         | —                  | A view opened; returns what it shows                    | Stable    |
| `view.action`                 | `views`         | —                  | A button of a view was pressed; may return what to show | Stable    |
| `yuyu.page.data`              | `pages`         | `yuyu.pages`       | A platform 2 page opened or refreshed; returns its tree | Trial     |
| `yuyu.page.action`            | `pages`         | `yuyu.pages`       | An enabled action drawn by a platform 2 page ran        | Trial     |
| `yuyu.page.closed`            | `pages`         | `yuyu.pages`       | A window closed or left a platform 2 page instance      | Trial     |
| `yuyu.page.result`            | —               | `yuyu.pages`       | What a platform 2 page asked its user for came or ended | Trial     |
| `yuyu.job.changed`            | —               | `yuyu.jobs.submit` | A managed job of this plugin changed state              | Trial     |
| `action.run`                  | `actions`       | —                  | A Search action ran; may return what to show            | Stable    |
| `mention.search`              | `mentions`      | `prompt.attach`    | The user typed after `@`; returns the items             | Stable    |
| `mention.content`             | `mentions`      | `prompt.attach`    | A mentioned item is being sent; returns its text        | Stable    |
| `link.card`                   | `links`         | `network:<host>`   | A reply holds a declared link; returns its card         | Stable    |
| `botChannel.start`            | `botChannels`   | `bots.bridge`      | A Bot channel should connect                            | Stable    |
| `botChannel.stop`             | `botChannels`   | `bots.bridge`      | A Bot channel should disconnect                         | Stable    |
| `botChannel.reply`            | `botChannels`   | `bots.bridge`      | A Bot's reply should be delivered                       | Stable    |
| `botChannel.send`             | `botChannels`   | `bots.bridge`      | The host sends a message to a paired target             | Trial     |
| `botChannel.test`             | `botChannels`   | `bots.bridge`      | The user checks a connection; returns `{ ok }`          | Stable    |
| `network.ws.open`             | —               | `network:<host>`   | A WebSocket opened                                      | Stable    |
| `network.ws.message`          | —               | `network:<host>`   | A WebSocket got a frame                                 | Stable    |
| `network.ws.close`            | —               | `network:<host>`   | A WebSocket closed                                      | Stable    |
| `network.ws.error`            | —               | `network:<host>`   | A WebSocket failed                                      | Stable    |
| `remote.message`              | `remote.stream` | `remote.stream`    | The same plugin on a paired host sent a message         | Trial     |
| `quota.read`                  | `quotaSource`   | —                  | The host requests plan quota cards                      | Trial     |
| `sync.getStatus`              | `syncBackend`   | —                  | Returns the vault's state                               | Stable    |
| `sync.listItems`              | `syncBackend`   | —                  | Returns the items changed since a revision              | Stable    |
| `sync.getItem`                | `syncBackend`   | —                  | Returns one item                                        | Stable    |
| `sync.putItem`                | `syncBackend`   | —                  | Writes one item                                         | Stable    |
| `sync.deleteItem`             | `syncBackend`   | —                  | Deletes one item                                        | Stable    |
| `sync.resetVault`             | `syncBackend`   | —                  | Empties the vault                                       | Stable    |
| `memory.getStatus`            | `memoryBackend` | —                  | Returns the backend's health                            | Trial     |
| `memory.getSessionContext`    | `memoryBackend` | —                  | Returns what a new session is told                      | Trial     |
| `memory.list`                 | `memoryBackend` | —                  | Returns entries, or searches them                       | Trial     |
| `memory.get`                  | `memoryBackend` | —                  | Returns one entry                                       | Trial     |
| `memory.create`               | `memoryBackend` | —                  | Creates an entry                                        | Trial     |
| `memory.update`               | `memoryBackend` | —                  | Changes an entry                                        | Trial     |
| `memory.delete`               | `memoryBackend` | —                  | Deletes an entry                                        | Trial     |

Payloads and answers are in [`index.d.ts`](../packages/plugin-api/index.d.ts) under `KettuEvents` and `KettuHookResults`.

## 12. Versions and Compatibility

[`packages/plugin-api/contract.json`](../packages/plugin-api/contract.json) lists every permission, call, event, manifest field, accepted value and limit, with `since`, the Yuyu Code version it arrived in, and `stability`.

The platform 2 declarations above are on trial. The `unreleased` marker belongs only to
trial entries. Replace it with the first shipping version when the feature ships.
The `policies` table records conditional approval and defaults. A stable policy, permission
risk, type or default must stay compatible.

| Stability | What it promises                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------- |
| Stable    | Within API version 1 it is never removed, and an installed plugin keeps getting the same result from it |
| Trial     | It may change. A change is announced at least one release ahead                                         |

- **On trial**: the permissions `sessions.start`, `kettu.connector`, `remote.hosts`, `remote.stream`, `remote.forward`, `desktop.control`, `usage.read`, `providers.read`, `projects.add`, `yuyu.pages`, `yuyu.profiles.use`, `yuyu.jobs.submit`, `yuyu.files.pick`; the calls `yuyu.api.info`, `yuyu.pages.invalidate`, `yuyu.profiles.list`, `yuyu.profiles.manage`, `yuyu.settings.secret`, `yuyu.jobs.submit`, `yuyu.jobs.get`, `yuyu.jobs.list`, `yuyu.jobs.cancel`, `yuyu.jobs.retryDownload`, `yuyu.files.pick`, `yuyu.media.describe`, `yuyu.media.release`, `sessions.read`, `sessions.start`, `sessions.send`, `connector.session`, `remote.hosts.list`, `remote.forward.listPorts`, `remote.forward.open`, `remote.forward.close`, `remote.forward.list`, `remote.inbox.status`, `remote.inbox.send`, `remote.stream.send`, `usage.limits.list`, `providers.list`, `quota.invalidate`, `projects.add`; the manifest fields `memoryBackend`, `quotaSource`, `native` and `app`; and the events marked so above.
- **Limits** of stable parts may only loosen.
- **Two exceptions**: a security problem may be closed at once, and a service of someone else's may end.
- **A new API version** is opened only for what cannot be added under a new name. The version before it keeps working for at least 12 months, and for as long as a maintained plugin of the Marketplace uses it.

### Writing a plugin that lasts

- Expect more than the types name. A result or a payload may get new fields, and `SessionState`, `SessionPhase`, `ToolKind`, `StopReason` and `NoticeKind` may get new values. Treat one you do not know as the plainest case you handle.
- Read `code` of an error, never its text.
- What an older app does not know:

| Unknown                                        | What happens                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------ |
| Manifest field, or name under `events`         | Skipped, with a warning when the plugin is installed                     |
| Entry of `extensions` other than these two     | Skipped                                                                  |
| Permission                                     | The plugin is refused, since the user could not be told what it asks for |
| Kind of view, type of setting or tool argument | The plugin is refused                                                    |
| Call                                           | That call fails; the script goes on                                      |
| Field in a view, card or mention               | Left out; the rest is shown                                              |

- When it needs something newer, name the Yuyu Code versions it works with under `app` in `extensions["com.anzhiyu.yuyucode"]`, or the Kettu releases under `kettu`. An app that is too old then says that it has to be updated, and keeps the version of the plugin it has. For something it can do without, ask [`yuyu.api.info`](#what-the-app-has) instead.
- A plugin whose `api` the app no longer has stays installed with its data and is not run. Its page says why, and who has to update: the author, or after going back to an older app, the user.

### Changing the API

- Add, do not change. New behavior gets a new name; an option added to a call is listed in the contract as `call.name#option`.
- What upstream Kettu does not have starts with `yuyu.`, and its manifest fields live under `extensions["com.anzhiyu.yuyucode"]`.
- A call that asks the user on the spot answers with an `outcome`, such as `declined` or `expired`. It does not fail because the user said no.
- A new entry goes into the contract on trial and into this guide. It becomes stable once a plugin of the Marketplace uses it and two releases have gone by without a change to it; its types then go into [`stable/v1.d.ts`](../packages/plugin-api/stable/v1.d.ts).
- CI compares the contract with the code and with the base branch, the types with the frozen ones, and runs the plugins in [`compat/`](../packages/plugin-api/compat/) and the Marketplace's. To take something away on purpose, name it under `breaking` in the contract with the reason:

```json
{ "entry": "calls/example.call", "reason": "It let a plugin read other plugins' settings." }
```
