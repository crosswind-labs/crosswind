# Choose a Crosswind adapter

Choose the package for the framework rendering the site and the package for the CMS supplying its content. They can run on different hosts and use separate credentials. Each package guide includes its server configuration.

[Check the versions and level of testing](SUPPORT.md) before choosing a delivery path.

## Frontends

| Framework                                          | npm package                  | Integration                                            |
| -------------------------------------------------- | ---------------------------- | ------------------------------------------------------ |
| [Next.js](../packages/next/README.md)              | `@crosswindcss/next`         | App Router stylesheet component and cache revalidation |
| [Astro](../packages/astro/README.md)               | `@crosswindcss/astro`        | Layout component and POST endpoint                     |
| [SvelteKit](../packages/sveltekit/README.md)       | `@crosswindcss/sveltekit`    | Server layout load and request handler                 |
| [Nuxt](../packages/nuxt/README.md)                 | `@crosswindcss/nuxt`         | Head data and Nitro notification routes with H3 1.x    |
| [TanStack Start](../packages/tanstack-start/README.md) | `@crosswindcss/tanstack-start` | Server-function stylesheet read and signed POST route |
| [React Router](../packages/react-router/README.md) | `@crosswindcss/react-router` | Framework-mode root loader and resource route action   |
| [Remix v2](../packages/remix/README.md)            | `@crosswindcss/remix`        | Root loader and file-based resource route action       |

## Content management systems

| CMS                                            | Package                    | Published content                                 |
| ---------------------------------------------- | -------------------------- | ------------------------------------------------- |
| [WordPress](../packages/wordpress/README.md)   | `crosswind/wordpress`      | WordPress block parser and save events            |
| [Cloak blocks](../packages/cloak/README.md) | `@crosswindcss/cloak` | Optional selection for Cloak WordPress block registries |
| [Sanity](../packages/sanity/README.md)         | `@crosswindcss/sanity`     | Document and nested object `_type`                |
| [Contentful](../packages/contentful/README.md) | `@crosswindcss/contentful` | Content type IDs on root and linked entries       |
| [Strapi 5](../packages/strapi/README.md)       | `@crosswindcss/strapi`     | Collection API IDs and dynamic zone `__component` |
| [Payload 3](../packages/payload/README.md)     | `@crosswindcss/payload`    | Collection slugs and nested `blockType`           |
| [Storyblok](../packages/storyblok/README.md)   | `@crosswindcss/storyblok`  | Story and nested blok `component`                 |

The WordPress adapter uses Composer. The other CMS adapters use npm and share the inventory and synchronization code in `@crosswindcss/cms`. The CMS job sends block usage and classes after publication. In the compiler project, map those block names to the Tailpack entries for the components that render them. [Configure the selector](../packages/cms/README.md#map-blocks-to-tailpack-entries)

## Writing another adapter

A framework that serves HTTP requests can use `createFrontend(options)` from `@crosswindcss/cloud/frontend`. It returns `stylesheet()` for the render path and `receive(request)` for the signed POST route. The receiver checks the signing secret, scope and release, then reads the current manifest before invoking `revalidate`. Frameworks with their own render cache can use a separate cached read for the layout, as Next.js does. `createPageHandlers(options)` adapts the same operations to routes that expose a Web `Request` on a context object.

A CMS reader returns a `ContentSource` that yields published `InventoryDocument` records. `@crosswindcss/cms/source` provides bounded requests, pagination checks and block traversal. Pass the source to `readSnapshot` for duplicate detection and the 4 MiB inventory limit, or to `syncContent` for durable sequencing and retries. [CMS inventory and synchronization](../packages/cms/README.md)

## Try a checkout

To test local changes, pack your chosen integration and its dependencies from the Crosswind repository. For example, an Astro frontend uses the Astro and Cloud archives. A Sanity sync job uses the Sanity, CMS and Cloud archives.

```sh
mkdir -p /tmp/crosswind-packages
pnpm --filter '@crosswindcss/astro...' pack --pack-destination /tmp/crosswind-packages
pnpm --filter '@crosswindcss/sanity...' pack --pack-destination /tmp/crosswind-packages
```

In the frontend project, install Astro, Cloud and Protocol together. In the CMS job project, include Protocol with Sanity, CMS and Cloud. Use a fresh archive directory when changing package versions.

```sh
# Astro frontend
npm install /tmp/crosswind-packages/crosswindcss-protocol-*.tgz /tmp/crosswind-packages/crosswindcss-cloud-*.tgz /tmp/crosswind-packages/crosswindcss-astro-*.tgz

# Sanity sync job
npm install /tmp/crosswind-packages/crosswindcss-protocol-*.tgz /tmp/crosswind-packages/crosswindcss-cloud-*.tgz /tmp/crosswind-packages/crosswindcss-cms-*.tgz /tmp/crosswind-packages/crosswindcss-sanity-*.tgz
```
