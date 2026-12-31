# @crosswindcss/cli

Build CSS for the components your published pages use. Run `crosswind demo`
to edit a two-page site on your computer. Remove the last Hero, check what
happened to the hover rule, then undo the edit. No account is required.

With Node 24 and npm, try the preview in an empty directory.

```sh
npm exec --yes --package=@crosswindcss/cli@0.2.0 -- crosswind demo
```

The example installs locked Tailwind v4 packages in a temporary directory. Pass
`--output my-example` to keep an editable copy.

## In an application

Use the project's own CLI, Tailpack and matching versions of `tailwindcss`
and `@tailwindcss/cli`. Start with a representative published inventory and
your renderer registry. The [local guide](https://github.com/crosswind-labs/crosswind/blob/main/packages/cli/LOCAL.md) includes a
working fixture, config examples and the checks to run before deploying.

When running outside a package script, use `npm exec --offline -- crosswind`
in place of `crosswind`. Commit the resulting lockfile.

```sh
npm install -D @crosswindcss/cli@0.2.0 @crosswindcss/tailpack@0.1.0 tailwindcss@4.3.5 @tailwindcss/cli@4.3.5
npm exec --offline -- crosswind init --css src/app.css --registry src/blocks.ts --fixture tests/home.json --dry-run
npm exec --offline -- crosswind init --css src/app.css --registry src/blocks.ts --fixture tests/home.json --apply
npm exec --offline -- crosswind dev -- next dev
```

Run these checks from a second terminal. For class attribution, use a version
of Tailpack that includes `explain`.

```sh
crosswind check --compare
crosswind explain 'hover:bg-blue-700'
crosswind explain --page home
crosswind build --output public/site.css
```

Ship the resulting CSS with the site. For a local preview, run
`crosswind preview -- <your renderer command>`. The renderer receives
the absolute file path in `CROSSWIND_CSS`. Each command accepts `--json`.

## Optional Cloud connection

Use `crosswind help cloud` for account, project and publication commands.
Browser sign-in also works with a global CLI installation on Node.js 22 or newer.

```sh
npm install -g @crosswindcss/cli
crosswind login --dashboard https://your-crosswind-console.example
crosswind connect
```

The browser asks for approval. The CLI saves a revocable 90-day sign-in in
`~/.config/crosswind/auth.json` (0600 in a 0700 directory). Project permissions are
checked on each request. Manage sessions in the dashboard or with
`crosswind sessions` / `crosswind sessions revoke <id>`. `crosswind logout` revokes
the current saved session. Use `--no-browser` to open the displayed URL yourself.
The loopback callback runs on this computer; remote/headless CI should use a scoped
credential in `CROSSWIND_TOKEN`, not an interactive browser login.

For agents and automation, use the CLI or API to create and manage projects. Browser
interaction is used for sign-in approval when needed. A signed-in organization owner
or creator can create a project before linking a folder:

```sh
crosswind project create --org agency --site example --name "Example site" \
  --environment staging --request-id example-create-request-001 --json
```

Choose a unique request ID and reuse it with the same input when retrying a timeout.
The ID must contain 16–128 letters, digits, underscores or hyphens. The same applies
to `environment create`. Environment-scoped credentials cannot create projects.
`connect` asks for a folder and an existing project/environment. To avoid prompts:

```sh
crosswind connect --directory /path/to/app --scope org/site/staging --non-interactive --json
```

In automation, set `CROSSWIND_API_URL` and supply `CROSSWIND_TOKEN` privately.
Use `--non-interactive` to prevent prompts. When you connect from a script or use
`--json`, supply both `--directory` and `--scope`. For production changes and
diagnostics in automation, pass the full production `--scope` on each command,
even in a linked folder.

The command writes only `crosswind.cloud.json`, containing public service URLs and scope.
It does not scan source code, detect frameworks, install adapters, or modify
application/build files. The binding can be committed. Deliberate rebinding needs
`--replace`. `disconnect` removes only this local file.

## Guided setup and checks

The dashboard's Setup page contains framework-neutral content instructions,
WordPress and Next.js adapter examples, settings links and live checks. Website
and revalidation URLs can be entered at creation or later in Settings. Adapter
installation, selector configuration, server secrets and deployment stay explicit.

```sh
crosswind skill --directory /path/to/app
crosswind status --directory /path/to/app --json
crosswind doctor --directory /path/to/app --check content --json
crosswind cms status --directory /path/to/app --json
crosswind doctor --directory /path/to/app --check receiver --json
```

The installable `.agents/skills/crosswind/SKILL.md` gives agents the public commands,
adapter contracts and verification procedure. Existing skills are not overwritten
unless `--replace` is supplied.

For pull integrations, the content check reads the CMS. Run `crosswind cms status`
to compare the last probe with the last inventory Cloud accepted. This read works
for push integrations too. If the state is `waiting_for_snapshot`, sync published
content from the CMS or submit a complete snapshot. The first intake starts jobs
for any active releases. A signed receiver challenge confirms connectivity
without clearing caches.

### Verify a deployment

Wait for publication before deploying a site that needs its CSS manifest.
Deploy the matching frontend at its candidate URL. Then run the following
commands in the linked staging folder.

```sh
crosswind status --release "$RELEASE"
crosswind verify --release "$RELEASE" --url "$CANDIDATE_URL" --wait --json
```

Use the final HTTPS page on the website origin or a receiver origin configured
for this release. Omit credentials, query strings and fragments. Cloud checks the
public CSS, each required receiver's delivery for the same job, and the initial
HTML and linked CSS at that URL. It verifies the MIME type, length and digest,
including for a same-origin copy. Inspect the rendered page separately.
Keep protected previews private. A blocked probe exits nonzero with
`WEBSITE_UNAVAILABLE_OR_PROTECTED`. Use an authorized browser to inspect it.

`--json` writes one result. On failure, read `error.code` and `next`.
`--wait` allows up to 300 seconds for publication, delivery and deployment
404s. Set `--timeout <seconds>` to change the deadline. A timeout includes
the last known job ID, progress and a `resume` command. Repeating verification
reuses current evidence and runs missing checks. An edit that replaces the
job fails the current run. Verify the new generation before switching traffic.

To test a real edit on staging, run `crosswind doctor --check live --release "$RELEASE"`,
save a change in the CMS and wait for delivery. Run `crosswind doctor --check
frontend --release "$RELEASE"` and inspect `crosswind status --release "$RELEASE"`.
The watch passes only for a newer generation with delivery and a fresh website check.

Owner credentials authorize diagnostics and settings. Read credentials can read
status/manifests. Release credentials publish and activate; content credentials
submit snapshots/events. Keep these separate in CI, the CMS and frontend.

Machine credentials expire after 90 days by default (at most 365), and do not
rotate themselves. On services that support it, a scoped `read`, `content`, or
`release` credential can instead be created without an expiration:

```sh
crosswind token create --permission content --label cms --never-expires --output /private/cms-token
```

It remains valid until revoked, works with any host, and needs no renewal job.
Use a separate least-privilege credential for each consumer and environment,
store it in that consumer's secret store, and revoke it if exposed or retired.
Administrator credentials must expire. Existing expiring credentials do not
change automatically; replacing one requires updating and verifying the consumer.
For supported managed-service deployments, `crosswind token monitor` enrolls
existing tokens in the operator's expiry monitor. New tokens are enrolled when
created. Verify that the service has deployed and enabled monitoring; this
command does not rotate credentials or create a notification destination.
An expired CMS credential stops content delivery, an expired release credential
stops new releases, and an expired frontend read credential prevents fresh manifest
reads. Existing published CSS remains available, but future changes may not appear.
Use an administrator session to monitor every credential page and to check for
expired or soon-expiring tokens:

```sh
crosswind token list --json
crosswind token check --days 30 --json
```

`token list` returns a page and `nextCursor`; pass it as `--before` for more.
`token check` follows all pages, skips non-expiring credentials, and exits nonzero when a non-revoked credential
is expired or expires within the window. Revoke retired expired credentials to
acknowledge them and clear them from future checks. A scheduler can alert on its exit status;
give that scheduler an appropriately secured administrator session. Create a
replacement with `token create --days 90`, update the integration's secret store,
verify the integration, then revoke the old token. Crosswind cannot automatically
update secrets held by an arbitrary CMS or hosting provider.

## Explicit builds and publishing

An application build supplies a Crosswind compiler artifact. The CLI does not infer
its catalog or content mapping. `prepare` accepts a version 1 `crosswind-compiler`
JSON artifact with `site`, immutable `release`, `catalog.entries`, `css`,
`compiler.tailwind` and a CommonJS `runtime` exporting `select(snapshot)`.
Selection returns `{entries, candidates}`. The default Tailwind 3.4.4 path
reads `runtime.config`. The opt-in [Tailwind 4.3.5 path](https://github.com/crosswind-labs/crosswind/blob/main/packages/compiler/README.md#try-tailwind-435)
uses CSS configuration. Check executor support before publishing. Use the same release
ID in the frontend build. The CLI bundles the runtime without executing it.

```sh
pnpm exec crosswind-compiler artifact --catalog dist/catalog.json --runtime crosswind-runtime.cjs --css input.css --site your-site --release your-release --output dist/compiler.json
pnpm exec crosswind-compiler prepare --file dist/compiler.json --lockfile pnpm-lock.yaml --output release.json
crosswind publish --file release.json --activate --json
crosswind snapshot --file snapshot.json --sequence 1 --json
crosswind doctor --release your-release --json
crosswind jobs --json
crosswind usage --json
crosswind job <job-id> --wait --json
crosswind attempts <job-id> --json
crosswind notify <job-id> --json
crosswind activate <release> --notification-url https://deployment.example.com/api/crosswind
crosswind rollback <release> --notification-url https://previous.example.com/api/crosswind
crosswind retire <release> --json
crosswind retirement-policy get --json
crosswind retirement-policy set --keep 1 --primary <live-release> --retain <preview-release>
crosswind cutover begin <candidate-release> --operation <stable-operation-id>
# Switch the frontend alias only after begin succeeds.
crosswind cutover complete <candidate-release> --operation <stable-operation-id>
```

For a deployment with an existing content snapshot, run
`crosswind publish --file release.json --activate --wait --json`. The command
returns the verified CSS manifest in `publication.manifest`. Publishing the same
release again can reuse the registered bytes and the current manifest. On a new
environment, submit the first snapshot and use `crosswind job <job-id> --wait`
to follow the returned job.

Waiting exits successfully on publication. A failure, superseding edit or timeout
exits nonzero. The default timeout is five minutes. Use `--timeout <seconds>` to
change it. A timeout includes the job ID when available so a later process can
resume watching. Frontend notification has a separate delivery status.

The optional release receiver URL needs an admin credential. Supply it for each
overlapping deployment that has a distinct receiver; an empty URL uses the
environment receiver. Retiring a release removes its override, so supply the URL
again when you reactivate it for rollback.

Retained previews need their own verified receiver and remain active in addition
to the policy target. A cutover serializes cooperating deployments and never
expires automatically. If interrupted, repeat complete after the new frontend
is live, or cancel after the previous frontend is confirmed live. Out-of-band
alias changes are outside this protection. Check `retirement-policy get` before
rollback. Manual mode (`keep: null`) activates the selected release exclusively.
With a numeric policy, `rollback` prepares it alongside live releases. Verify
its delivery, begin a cutover, switch the frontend and complete the cutover.
Neither mode changes frontend routing or restores CMS content.

For multiple previews on a single release, pass `--preview-receivers-file` with
a JSON object mapping release IDs to arrays of signed receiver URLs. Cloud
supports up to eight preview receivers per environment. `crosswind notify <job-id>`
retries outstanding destinations. If an older job predates individual receipts,
retry its notification to record them. Receivers should handle duplicate events.

The project-local `crosswind-compiler prepare` command bundles the compiler closure for portable Node 24 cloud execution. It
rejects external/native dependencies and limits release inputs to 32 MiB. Use
`--assets` for an explicit compiler asset directory, if needed. No customer website
build runs in the cloud. The existing deployment service still hosts the website.
Install `@crosswindcss/compiler` as a development dependency in the build project.
Its restricted license remains separate from this Apache-licensed API CLI.

Snapshot sequence 1 is an initial example. Persist a monotonic sequence in your
content source. Retry exact bytes and sequences; do not restart at 1 after each save.
The complete snapshot limit is 4 MiB. Never send a truncated inventory.

Use `--directory` for file paths relative to another linked folder, or `--api` and
`--scope` for explicit automation. Supply `CROSSWIND_TOKEN` privately in CI. A
release token should not be reused for CMS writes or a frontend read credential.
Secret settings are read by variable name:

```sh
crosswind settings --notification-secret-env CROSSWIND_NOTIFICATION_SECRET
crosswind token create --permission content --label cms --output /private/cms-token
```

Credential outputs are exclusive 0600 files. Token values are not printed. A
failed `doctor` exits nonzero. `--json` emits structured output; all interactive
choices require explicit flags when stdin is not a terminal.

## Local toolchain compatibility

`init [directory]` offers a `.ts` or `.mjs` configuration. `dev <project>`,
`release <project>` and `preview <project>` retain the original source-mode
integration and still need a workspace containing `bin/crosswind`. Managed login,
linking, publishing, diagnostics and skills do not need those scripts.

Apache-2.0. See LICENSE. Run `crosswind --help` or `crosswind capabilities --json`.
