# Bundle the WordPress stylesheet with a deployment

Run `prepareFallback` on the build server after Cloud activates your release and before the frontend collects its public files. The helper asks WordPress to mirror the matching publication, checks the CSS bytes, and saves an immutable copy in your deployment. The public file can serve the HTML generated at build time even when the WordPress mirror is unavailable.

## Set the scope

Register the WordPress catalog and `Crosswind\WordPress\ManagedDelivery` on the intended blog first. Use the same organization, site, environment, release, asset origin and notification secret as the frontend receiver. The release must identify this build. Give the Cloud client a scoped read token.

```js
// scripts/prepare-crosswind.mjs
import { CloudClient } from "@crosswindcss/cloud";
import { createWordPressDelivery } from "@crosswindcss/cloud/delivery";
import { prepareFallback } from "@crosswindcss/cloud/fallback";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} for this deployment.`);
  return value;
}

const scope = { org: "agency", site: "example", environment: "staging" };
const release = required("CROSSWIND_RELEASE");
const assetOrigin = required("CROSSWIND_ASSET_ORIGIN");

const client = new CloudClient({
  scope,
  apiUrl: required("CROSSWIND_API_URL"),
  token: required("CROSSWIND_READ_TOKEN"),
});
const delivery = createWordPressDelivery({
  scope,
  release,
  assetOrigin,
  cmsUrl: required("CROSSWIND_CMS_URL"),
  notificationSecret: required("CROSSWIND_NOTIFICATION_SECRET"),
});

const fallback = await prepareFallback({
  root: process.cwd(),
  delivery,
  readManifest: () => client.manifest(release, assetOrigin),
});
console.log("Bundled", fallback.href);
```

Run `node scripts/prepare-crosswind.mjs` from the frontend directory. Give each concurrent build its own directory. Keep tokens and the notification secret on the server. The client derives the WordPress delivery token from the secret and sends it only to the configured CMS endpoint.

- `cmsUrl` is the site's HTTPS home URL, including its subdirectory when applicable. The delivery endpoint appends `/wp-json/crosswind/catalog/delivery/<release>`.
- `assetOrigin` is the HTTPS origin serving Cloud CSS. The expected path is `/<org>/<site>/<environment>/<release>/<sha256>.css`.
- WordPress can serve its mirror from `/wp-content/uploads` or `/app/uploads`, at the origin root or under the enrolled site's subdirectory. Both support an optional `/sites/<id>` before `/crosswind-managed`. For multisite, pass the numeric `siteId` to check that suffix. You can also pin the entire directory with `assetBase`.
- Local tests can explicitly set `allowLocalHttp: true` for HTTP on `127.0.0.1`. Remote sites need HTTPS. Credentials in URLs and redirects are rejected.

## Deploy both outputs

| Output                                           | Purpose                                                                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `public/crosswind-assets/<release>/<sha256>.css` | Verified static stylesheet. Serve it at the exact `href` in the deployment file.                                                                                         |
| `.crosswind/fallback.json`                       | Server-only JSON with `version`, `scope`, `release`, WordPress `revision`, mirror `assetBase`, Cloud `manifest` and same-origin `href`. Include it in the server bundle. |

For Next.js, pass the JSON as `fallback` to `createWordPressCrosswind` from `@crosswindcss/next/delivery`. Other server integrations can call `validateFallback(json, { scope, release, assetOrigin, cmsUrl, siteId })` from `@crosswindcss/cloud/delivery` to check that file against the deployment configuration.

Serve static files first. For other hash URLs, mount `createAssetHandler` from `@crosswindcss/cloud/delivery` using the verified `assetBase` and the same CMS settings. The handler retrieves the exact file from the mirror and checks its digest. Keep older CSS on the mirror and in deployment storage for at least the longest cached page lifetime and rollback window. The helper leaves earlier files in place.

The build copy covers one release and style revision. Use the [page loader](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/PAGES.md) to pair live page data with its own stylesheet. A build copy cannot establish that a newly edited page is safe to render.

## When a build cannot verify the stylesheet

The helper polls every 2.5 seconds for a first publication or a pending revision, with a three-minute total budget. Override `pollMs` and `timeoutMs` as needed. A custom manifest reader receives `{ signal }` for cancellation.

A failed or superseded acknowledgement, invalid CSS, changed mirror or mid-download save stops the build. The helper requires HTTP 200, `text/css`, the expected byte count up to 1 MiB and the expected SHA-256 digest. It reads WordPress again before atomically replacing the deployment JSON. A failed build leaves the previous JSON in place. WordPress may already have stored the new publication.

Check the site binding, current WordPress revision and Cloud publication, then rerun the build. Keep the previous deployment serving while the new build waits.
