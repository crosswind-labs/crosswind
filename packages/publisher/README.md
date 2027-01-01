# @crosswindcss/publisher

This package stores a compiled stylesheet and records the manifest.
It has no WordPress, Next.js, or Tailwind dependency.
Nothing starts when you import it.
Node.js 22 or newer is required.

```js
import { Storage, StylePublisher } from "@crosswindcss/publisher";

const storage = Storage.make().configure("assets", {
  driver: "local",
  root: "/srv/public/assets",
  url: "https://assets.example.com",
});

const publisher = StylePublisher.make()
  .disk(storage.disk("assets"))
  .scope({ site: "example", release: "build-a12b34" })
  .prefix("styles")
  .manifests({
    async write(manifest) {
      /* Store the current pointer. */
    },
  })
  .afterPublish(async (manifest) => {
    /* Tell the frontend to drop its cached manifest. */
  });

await publisher.publish(compiledCss, { contentRevision: "revision-123" });
```

Each publication writes `styles/<site>/<release>/<sha256>.css`.
Then it stores the manifest.
Then it notifies the frontend.
A content change makes a new CSS hash inside the same release.
A source, theme, compiler, or plugin change needs a new release.
Keep old objects. Cached HTML can still point at them.
This library does not delete objects. This library does not purge a CDN.

One publisher instance runs one publication at a time.
A failed upload does not change the manifest.
A failed manifest write does not send the notification.
When the notification fails, the object and the manifest stay valid.
Retry the publication.
The host must also run one compile at a time for each site and release.

## Drivers

Use `driver: "r2"` with `accountId`, `accessKeyId`, `secretAccessKey`, `bucket`, and `url`.
`url` is the public custom-domain URL of the bucket.
The R2 S3 endpoint and the `auto` region are set for you.
Set `endpoint` when you need a jurisdiction endpoint.
The upload does not send an ACL header.

Use `driver: "s3"` with `bucket`, `url`, and `clientConfig`.
`clientConfig` accepts the AWS SDK `S3ClientConfig`.
Both drivers also accept a `client` with `send(command)`.
Use that client in tests.
The driver uploads the object. Then it fetches the public URL and checks the hash.
The manifest is stored only after that check succeeds.
The check retries four times. Set `verifyAttempts` or `fetch` to change that.
A CDN 404 must not become the active stylesheet.

The `local` driver writes a temporary file and renames it.
Serve the file as `text/css` with `Cache-Control: public, max-age=31536000, immutable`.
The local driver cannot set web-server headers.
The local driver checks that the file can be read.

## Contracts

A disk implements:

```ts
put(key, bytes, { contentType, cacheControl }): Promise<{ key, url }>;
```

Resolve the promise when the object can be read at the delivery boundary.
The publisher makes the keys. The disk must reject a path that leaves the root.

A manifest store implements `write(manifest): Promise<void>`.
The write must be atomic. Throw when the write fails.
A database, a local JSON file, or an HTTP API can implement the store.
`HttpManifestStore.make({ url, headers, fetch })` is included.
The API must return `{ "ok": true }` for a successful POST.

For a frontend that only reads pointers, install `@crosswindcss/protocol` and
call `parseLocalManifest(value, { site, release })`. The publisher still exports
the same reader as `validateManifest` at its root and in `@crosswindcss/publisher/manifest`.
Older records can lack a content revision. Pass `{ contentRevision }` as the
second argument to `publish` when readers need to match a specific revision.

Register another disk without a change to the publisher:

```js
storage
  .extend("custom", (options) => new CustomDisk(options))
  .configure("another-site", { driver: "custom" });
```

`RevalidationWebhook` signs a notification with HMAC. The signature is valid
for five minutes. New notices include the content revision when available.
On the frontend, use the [Host receiver](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md#choose-a-receiver)
or import `verifyWebhook` directly from `@crosswindcss/protocol/webhook`.
This keeps storage clients out of the receiver's dependencies. A custom
receiver must check the site, release, hash and any supplied revision against
the authoritative manifest before dropping a cache. Keep secrets on the server.

You supply CSS that is already compiled.
Use absolute URLs for images that the frontend hosts.
A cross-origin stylesheet resolves a relative `url(...)` against the CSS URL.
Fonts and component CSS can stay on the frontend.

```sh
node --test test/*.test.mjs
```

The tests sign a PUT with the AWS SDK against an HTTP fixture.
The tests do not need cloud credentials.

Apache-2.0. See [LICENSE](LICENSE).

## DVA publication

Use `prepareCrosswindPublication` from `@crosswindcss/publisher/dva` with a revision-specific manifest reader. Its `prepareData(event, assets, manifest)` callback receives a read-only copy of the verified manifest and read-only CSS pointers for that event. Keep the manifest in the returned payload if a page needs it. A shared variable can mix up concurrent revisions.

In both pointer modes, each route update inherits the verified CSS alongside any other assets it supplies. A conflicting CSS pointer rejects preparation. In route mode, deletions and unpublishes need no stylesheet.
