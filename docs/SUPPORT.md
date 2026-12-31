# Preview support and verification

Use the current preview revision and the [pinned example](../examples/wordpress-next/versions.json)
to reproduce a problem. While the packages are in preview, fixes target the
latest candidate. Test each upgrade against a copy of your inventory before
cutover. Keep the previous working release available. Older releases have
no scheduled backport window.

## What has been exercised

| Path | Versions and scope | Reproduction |
| --- | --- | --- |
| Tailpack | Rust 1.89 and stable. Named JS/TS exports and explicit sources for Astro, Vue and Svelte templates. Supply child templates and complete dynamic classes yourself. | [Catalog fixtures](https://github.com/crosswind-labs/tailpack/blob/v0.1.0/tests/catalog.rs) and [browser comparison](https://github.com/crosswind-labs/tailpack/blob/v0.1.0/scripts/test-css.mjs) |
| Local CLI | Node 24, Tailwind CLI 4.3.5. Demo, registry, diagnosis and static CSS from a packed install. | [Local workflow](../packages/cli/LOCAL.md) and [consumer test](../scripts/test-local-package.mjs) |
| Prepared compiler | Tailwind 3.4.4 by default, 4.3.5 by opt-in. Host runs prepared artifacts without the original project, including through the Cloak adapter’s compatibility exports. Managed staging qualification remains open. | [Packed executors](../scripts/test-compiler-package.mjs) and [v4 limits](../packages/compiler/README.md#try-tailwind-435) |
| WordPress and Next.js | WordPress 7.1.5, PHP 8.2+, adapter 0.2.0, Next 16.4.6, React 19, Tailwind 3.4.4, self-hosted worker. Editor save, paired public page, browser styles, removal, undo, retries, privacy, rollback and exit. | [Field Notes release test](../examples/wordpress-next/RELEASE.md) |
| Other CMS sources | Sanity, Contentful, Strapi 5, Payload 3 and Storyblok. Packed readers use controlled HTTP responses. Confirm real provider behavior before rollout. | [Reader fixtures](../scripts/test-cms-packages.mjs) and [provider checks](PROVIDERS.md) |
| Host | Node 24.15.0 or later in the 24.x line, SQLite and PostgreSQL 17. Job leases, disabled environments, current publications, timeouts, retries and acknowledgement. | [Host tests](../packages/host/test) and [database setup](../packages/host/README.md) |

### Framework receivers

The [consumer test](../scripts/test-framework-package.mjs) installs package
archives, builds the framework for production and serves HTML. It checks the
stylesheet in the head, accepts a correctly signed POST and rejects a
conflicting release. It uses local HTTP fixtures for each transport.

| Framework | Tested version | Test argument |
| --- | --- | --- |
| Next.js | 16.4.6 | `next` |
| Astro | 6.4.8 | `astro` |
| SvelteKit | 2.70.4 | `sveltekit` |
| Nuxt | 4.7.0 | `nuxt` |
| TanStack Start | 1.170.0 | `tanstack-start` |
| React Router | 7.18.7 | `react-router` |
| Remix | 2.17.5 | `remix` |

From a frozen checkout, repeat both commands for the chosen framework.

```sh
node scripts/test-framework-package.mjs astro
node scripts/test-framework-package.mjs astro --host
```

Most adapters serve a stylesheet link. HTML can update independently.
For coordinated delivery follow [WordPress and Next.js](../packages/next/DELIVERY.md).
A successful receiver test alone leaves the CMS, live hosting, browser
rendering and end-to-end timing unverified.

## Before widening access

- Follow the [release checklist](RELEASING.md) on a single revision. Check
  the [standalone Tailpack release](https://github.com/crosswind-labs/tailpack/releases) for native test results. Test npm and Composer
  from an empty directory once the exact pins are available. Verify
  [private reporting](../SECURITY.md) from an outside account.
- For each hosted target, name the person responsible for rollback. Alert
  on the oldest queued job, missing receiver receipts and a published
  revision lagging the latest accepted save. Exercise restore, credential
  rotation, outage recovery, deployment overlap and access revocation.
  Record the revision, CSS digest, timing and browser result. Complete an
  independent review before accepting third-party compiler code.
- Ask three developers outside the team to try the published packages
  unaided. Time installation separately. Aim for a first Tailpack result
  within a minute, a trace in their own project within ten minutes and an
  add/remove cycle in the local demo within five. Break one mapping. Record
  whether they can diagnose it, recover, identify the live revision and
  safely turn publishing off.

[Report a reproducible problem](../.github/ISSUE_TEMPLATE/bug_report.md)
or [send a sensitive report privately](../SECURITY.md).
