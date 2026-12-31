# Integrating Crosswind

Crosswind's catalog, content adapter, selector and stylesheet delivery are independent
contracts. An agent can inspect the application's existing components, CMS and build
process, then implement the mapping explicitly. Crosswind does not guess the stack or
rewrite application configuration. Keep the integration in the application's own
repository and test its real block types, variants and dynamically assembled classes.

Each supported framework and CMS has its own adapter package. The adapter directory links to the installation, server routes and CMS configuration for each. [Choose framework and CMS packages](ADAPTERS.md)

## Release and content flow

1. Define Tailpack entries for the component registry and shared layout. Add explicit
   candidates for classes static analysis cannot determine. Build the catalog with
   Tailpack and treat analyzer diagnostics as reviewable coverage information.
2. Implement a selector that maps the CMS's complete published-content snapshot to
   catalog entries and extra class candidates. Include shared layout entries. Test
   nested, reusable and custom blocks with the actual CMS parser and frontend registry.
3. Package the catalog, selector runtime, CSS and exact Tailwind configuration with
   an immutable release ID. For managed or portable executors, use the compiler's
   `artifact` and `prepare` commands. The same compiler can also be used by a
   self-hosted Crosswind host; it does not require the Cloud client.
4. Publish an initial snapshot and compile the new release before deploying a frontend
   that requires it. Render a stylesheet link from the authoritative manifest for the
   frontend's own release ID. Preserve older assets while old HTML can reference them.
5. On content changes, persist a monotonic sequence and retry failed delivery durably.
   Publish and verify CSS before invalidating HTML. Exercise an actual CMS save and a
   browser render, including removed classes and the existing frontend cache strategy.
6. During deployment overlap, keep both releases usable and route notifications to the
   matching receivers. Verify rollback and rotate scoped credentials independently.

For Cloud, the installable [agent skill](../packages/cli/skills/crosswind/SKILL.md)
has concrete API, CLI, WordPress and Next instructions. For self-hosting, see the
[host](../packages/host/README.md) and [publisher](../packages/publisher/README.md).
The [WordPress adapter](../packages/wordpress/README.md) needs a real cron runner
for reliable retries and a custom block parser when the default inventory does not
match the application's selector. Never copy credentials with a CMS database.

Crosswind does not require any particular frontend hosting platform. Its optional
Vercel workload identity supports Vercel deployments; other hosts can use scoped
credentials or a server-side credential provider supported by their service. When
Cloud supports non-expiring scoped machine credentials, those work on any host
until revoked, without a rotation service. Scope and store each secret separately.

## Compatibility

Use Node.js 24.15.0 or later in the 24.x line for the portable compiler. Tailwind **3.4.4** is the default.
Keep the standard `:` variant separator. A custom separator can cause the
scanner to miss a class that a direct Tailwind build accepts.

To try **4.3.5**, [prepare a v4 release](../packages/compiler/README.md#try-tailwind-435)
with a CSS theme. Use the catalog and selector for candidates. File-based
`@source`, legacy `@config` and relative asset URLs cannot travel with this
release. Verify the executor and a real staging site before switching a
managed project. See the [test matrix](SUPPORT.md) for the limits of each check.

Tailpack follows JS/TS imports and scans whole Astro, Vue and Svelte
template files. Include template children and shared scripts in the entry's
`sources`. Supply complete candidates for interpolated class names.
