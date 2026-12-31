# Crosswind

**Change a page in the CMS. Ship the CSS it needs without rebuilding the frontend.**

Add a Hero to a WordPress page and give it `lg:py-24`. Reload the page on a
wide screen. The spacing changes and the Next.js build ID stays the same.
Remove the last Hero on the site and its unique rules disappear. Undo the
edit and the original stylesheet comes back, byte for byte.

[Make that edit in Field Notes](examples/wordpress-next/README.md) or
[try the two-page demo](#try-a-content-edit-locally) without a CMS.

## Try a content edit locally

With Node.js 24 and npm, run the demo in an empty directory.

```sh
npm exec --yes --package=@crosswindcss/cli@0.2.0 -- crosswind demo
```

Open the printed URL. Add Hero to About and remove it from Home. Button’s
hover rule stays in the stylesheet while either page needs it. Replace the
last Hero with FAQ, check the rule again, then undo the edit. The demo uses
a bundled catalog and installs a pinned Tailwind v4 CLI. No account is required.

To build from your own components, install the tools in your project.

```sh
npm install -D @crosswindcss/cli@0.2.0 @crosswindcss/tailpack@0.1.0
```

[Connect a registry, compare CSS and ship a static stylesheet](packages/cli/LOCAL.md).

## Connect a CMS

Try [Field Notes](examples/wordpress-next/README.md) to save a real WordPress
page against a production Next.js build. Its self-hosted worker can recover
from an outage and roll back an incompatible block.

Check the [tested versions](docs/SUPPORT.md) and [adapter guides](docs/ADAPTERS.md)
for Next.js, Astro, SvelteKit, Nuxt, TanStack Start, React Router and Remix,
plus WordPress, Sanity, Contentful, Strapi, Payload and Storyblok.

## Try Tailpack on its own

[Tailpack](https://github.com/crosswind-labs/tailpack) can select Button and skip
Dialog’s unique styles even if both components share a file. Use the resulting
class list with your own Tailwind build.

```sh
npm exec --yes --package=@crosswindcss/tailpack@0.1.0 -- tailpack demo --output sample
```

The [standalone guide](https://github.com/crosswind-labs/tailpack#readme) covers
native installs, tracing a rule and shipping a catalog with a library.
Crosswind’s portable compiler defaults to Tailwind 3.4.4 and
[offers 4.3.5 as an opt-in](docs/INTEGRATION.md#compatibility).

## Why Crosswind?

Tailwind scans source code, but source code alone doesn't tell you which components a site's content uses. Your registry might offer 100 CMS blocks while one site uses only 15. Scanning the whole registry can ship CSS for the other 85, too. Crosswind selects the components used across that site's content and leaves unused components out of the CSS build.

The reverse problem happens when classes live in the CMS. An editor adds `lg:py-24` to a content block, but the deployed stylesheet has never seen it. Crosswind includes those classes in the same build, giving content its own CSS publication cycle.

- **Keep conditional styles.** Include shared layouts and the interactive states of selected components.
- **Publish styling with content.** New utility classes can reach the site without a frontend deploy. Editors and content-writing agents can introduce classes without maintaining a broad safelist of everything they might need.
- **Keep using Tailwind.** Your theme, plugins, and source CSS remain the basis of the stylesheet.
- **Keep the development loop familiar.** Local development feeds CMS classes to the normal Tailwind watcher (skipping the need for a full Tailwind build on each content save).

## How it works

Think of Crosswind as a CSS build service beside your frontend.

```mermaid
flowchart TD
    subgraph release[When your code changes]
        Source[Full component registry + theme] --> Bundle[Build-time className catalog + Tailwind setup]
    end

    subgraph content[When your content changes]
        CMS[Current CMS content] --> Crosswind[Crosswind selects classes and builds CSS]
        Crosswind --> CSS[CSS for used components + content classes]
        CSS --> Frontend[Your frontend loads the stylesheet]
    end

    Bundle --> Crosswind
```

1. **Prepare once per code release.** **Tailpack**, our Rust generator, scans your components into a **build-time className catalog**: an index of the classes each component can emit. Package it with your Tailwind setup.
2. **Build when content changes.** A CMS adapter identifies the components and classes the site uses. Crosswind selects those build-time catalog entries, adds content classes and shared layout classes, and compiles one site-wide stylesheet. Unused components stay out of the selection.
3. **Publish, then notify.** Crosswind makes the CSS available, updates the pointer to it, and notifies the frontend so it can use the new stylesheet.

Tailpack usually runs in **under 100 ms** (in our own testing on real websites with large block/component registries: **78 ms median, 98 ms p95** for 102 entries and 1,040 tracked input files on an Apple M4 Pro with warm filesystem caches). This measures catalog generation, excluding Tailwind compilation and CMS requests; timing depends on the project and machine.

Content changes reuse the existing build-time className catalog. Component, theme, or plugin changes get a new code release. Your normal content delivery and page revalidation still handle the HTML; Crosswind handles the CSS.

## Where it fits

Crosswind's core does not depend on a particular CMS or frontend framework. Your integration translates content into component selections and class candidates; your frontend consumes a published stylesheet URL. The worker handles compilation and publication between them.

The adapters handle published-content pagination, stylesheet delivery and signed notifications. Your project supplies:

- **Source analysis:** component entry points, source resolution, shared layout entries, and your Tailwind theme and plugins.
- **Content selection:** the site's content types, explicit class fields and the mapping from CMS block names to build-time catalog entries.
- **Delivery:** running the worker, configuring storage and manifests, and connecting frontend stylesheet loading and cache invalidation.

Tailpack follows JavaScript and TypeScript imports and scans selected Astro, Vue and Svelte templates for complete class names. List child components used inside templates in the entry's `sources`. [Source analysis and configuration](https://github.com/crosswind-labs/tailpack#readme)

Run the worker on your own infrastructure and publish CSS to local storage, Cloudflare R2 (recommended), or S3. The frontend reads the published stylesheet URL at runtime.

## Start exploring

- [Changes and upgrade steps](CHANGELOG.md) cover the preview packages.
- [Support and verification](docs/SUPPORT.md) lists what each test demonstrates.
- [Report a sensitive issue privately](SECURITY.md).
- **For teams with Cloud access**, use the Crosswind CLI or REST API to manage projects.
  Use a browser only when a person needs to approve sign-in. Install the portable
  [Crosswind skill](packages/cli/skills/crosswind/SKILL.md) before linking a project
  with `crosswind skill --directory /path/to/project` (or use your agent's normal
  global skill directory). It documents authentication, integrations and checks.
- [Tailpack: build-time className catalog generator](https://github.com/crosswind-labs/tailpack#readme) explains source analysis and entry configuration.
- [Integration guide](docs/INTEGRATION.md) describes the contracts and an end-to-end verification path.
- [Protocol](packages/protocol/README.md) defines the records integrations share.
- [Framework and CMS adapters](docs/ADAPTERS.md) includes installation, CMS sync jobs, compiler mappings and framework-specific routes and layouts.
- [Next.js integration](packages/next/README.md) and [WordPress integration](packages/wordpress/README.md) cover App Router caching and WordPress save events.
- [Coordinated delivery](packages/next/DELIVERY.md) pairs each WordPress page with its stylesheet and keeps old links working across deployments.
- [Cloud client](packages/cloud/README.md) connects content and frontend adapters to Crosswind Cloud.
- [CLI](packages/cli/README.md) provides global browser sign-in, project linking, publishing, checks, and an installable agent skill. Legacy `dev`, `release`, and `preview` commands still require reference workspace scripts.
- [Worker](packages/host/README.md) and [publisher](packages/publisher/README.md) cover running jobs and delivering CSS.
- [Releasing](docs/RELEASING.md) covers reviewed source and package distributions.

## Develop this repository

Use Node.js 24.15.0 or later in the 24.x line and pnpm 12.16.1.

```sh
pnpm install --frozen-lockfile
pnpm license:check
pnpm test
pnpm test:release
```

<details>
<summary><strong>Deep dive: build-time catalogs, publication, and releases</strong></summary>

### The records behind the diagram

- **Build-time catalog:** classes from selected components and templates, collected by the Rust analyzer at release time. Called `Catalog` in the protocol.
- **Snapshot:** current CMS content and its `contentRevision`.
- **Compiler package:** the build-time catalog, compilation inputs, and a `select(snapshot)` function that returns the entries and extra class candidates to use.
- **Manifest:** the current stylesheet URL and metadata for a site and release. The frontend uses this pointer rather than baking a CSS URL into its build.

The host calls the selector, unions the selected candidates, and runs Tailwind. CMS-specific selection lives in your integration; the host itself does not interpret your CMS's content model. Tailwind is the reference compiler, while the protocol records remain independent of it.

Selection happens at the component level, not by observing a rendered page. Selected components retain classes for conditional branches and interactive states. A class shared with an unused component can still appear because a selected component needs it. The source code analyzer is static: dynamically assembled class names need explicit candidates. See the [build-time catalog documentation](https://github.com/crosswind-labs/tailpack#readme) for supported inputs and analysis limits.

### Publication order

The worker uploads CSS, verifies the public URL returns the expected bytes, stores the manifest, then sends a signed webhook. Upload or verification failures leave the previous manifest in place. A failed notification can be retried after publication; the CSS and manifest remain valid.

CSS objects have content-hashed URLs. Keep old objects available because cached HTML can still reference them. The [publisher documentation](packages/publisher/README.md) covers storage drivers and delivery guarantees.

### Release cutover

Publish CSS for the incoming code release while the live frontend still uses the outgoing release. Deploy the frontend with the new release id, then configure the CMS to wait for CSS publication before invalidating pages. The frontend checks that webhook notifications match its release.

### Monorepo internals

- [`tailpack`](https://github.com/crosswind-labs/tailpack#readme): Rust build-time catalog generator.
- [`@crosswindcss/protocol`](packages/protocol/README.md): shared record formats.
- [`@crosswindcss/compiler`](packages/compiler/README.md): Tailwind compilation from config, source CSS, and candidate strings.
- [`@crosswindcss/publisher`](packages/publisher/README.md): storage, manifests, and signed notifications.
- [`@crosswindcss/host`](packages/host/README.md): release management and worker jobs.

</details>

## License

Crosswind Labs maintains Crosswind. Tailpack, the CLI, the frontend integrations
and the general CMS adapters use Apache-2.0.

Three packages use BUSL-1.1 with the Crosswind Additional Use Grant. The
[compiler](packages/compiler/README.md) builds CSS and [Host](packages/host/README.md)
runs compiler jobs. The optional [Cloak adapter](packages/cloak/README.md)
maps Cloak WordPress blocks to catalog entries and re-exports Host’s compilers.
Standard WordPress projects can skip it. Each of these three packages becomes
Apache-2.0 two years after its version first becomes publicly available.

See the complete [LICENSE](LICENSE), [licensing FAQ](docs/LICENSING.md), and [contribution terms](CONTRIBUTING.md).
