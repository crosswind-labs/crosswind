# Mirror managed CSS in WordPress

Use this adapter when your frontend needs a WordPress copy of each published
stylesheet. WordPress verifies the Cloud file, writes it to uploads, then downloads
the public copy and checks it again. Each release has its own manifest. Cached
pages keep their original stylesheet URL when another edit or deployment ships.

For a self-hosted worker, see [Field Notes](https://github.com/crosswind-labs/crosswind/blob/main/examples/wordpress-next/README.md).
Use `->inventory()->workerUrl($url)->publishing(paired: true)` on the catalog
and register `ManagedDelivery` separately. The opt-in shares the mirror's
`managed-` revision between the inventory, page snapshot and Host manifest.
The worker still receives the self-hosted content event. Plain `publishing()`
continues to use the independent inventory sequence. A managed connection
shares the mirror sequence automatically.

## Register the enrolled site

Install `crosswind/wordpress` with Composer and load its autoloader. Register both
adapters in the site's plugin bootstrap, before `rest_api_init`. This example
enrolls blog 7 at `https://cms.example.org/news`. Set the expected URL and blog
ID in server configuration outside the WordPress database so a database copy
cannot silently enroll another site.

```php
use Crosswind\WordPress\Catalog;
use Crosswind\WordPress\ManagedDelivery;

$blogId = 7;
if (get_current_blog_id() !== $blogId) {
    return;
}

$org = 'agency';
$site = 'example';
$environment = 'staging';
$home = (string) getenv('CROSSWIND_CMS_URL');
$assetOrigin = (string) getenv('CROSSWIND_ASSET_ORIGIN');
$notificationSecret = (string) getenv('CROSSWIND_NOTIFICATION_SECRET');
if (strlen($notificationSecret) < 32) {
    throw new LogicException('Configure the receiver notification secret.');
}

Catalog::make()
    ->site($site)
    ->token(getenv('CROSSWIND_CATALOG_SECRET'))
    ->managed(
        getenv('CROSSWIND_API_URL'), $org, $environment,
        getenv('CROSSWIND_CONTENT_TOKEN'), $home
    )
    ->register();

$delivery = new ManagedDelivery(
    site: $site,
    assetBase: "{$assetOrigin}/{$org}/{$site}/{$environment}",
    secret: hash_hmac('sha256', 'crosswind-wordpress-delivery-v1', $notificationSecret),
    expectedHomeUrl: $home,
    expectedBlogId: $blogId,
);
$delivery->register();
```

Set `CROSSWIND_CMS_URL` to the exact `home_url()`, including the subsite path.
Set `CROSSWIND_ASSET_ORIGIN` to the HTTPS origin serving Cloud CSS, without
a trailing slash. Use these same settings in the frontend.
The three-argument constructor still works. It binds to the current home URL
and blog ID when constructed. Passing both explicitly also detects a mismatch
during startup. After `switch_to_blog()`, requests for another blog fail.

Keep the catalog read secret, environment-scoped content token and receiver
notification secret separate. Use a random value of at least 32 characters
for each secret. The content token comes from Cloud. The delivery endpoint
expects the lowercase hex HMAC in `X-Crosswind-Token`. The receiver can derive
it using the same notification secret. Keep all credentials on the server.
CSS downloads carry no delivery credentials.

For a disposable local setup only, set `WP_ENVIRONMENT_TYPE` to `local` and
pass `allowLocalHttp: true` to both `managed()` and `ManagedDelivery`. HTTP
then works exclusively on `127.0.0.1`. Deployed sites require HTTPS.

## Check uploads and delivery

The public uploads base must share the CMS scheme, hostname and port. Supported
paths start at the origin or the exact home path. For this example, valid bases
include `/wp-content/uploads`, `/news/app/uploads` and
`/news/wp-content/uploads/sites/7`. The optional `/sites/<id>` must identify the
active blog. The local uploads directory must end in the same uploads path,
including the site suffix where present.

Use persistent local storage with an absolute Unix path. PHP must be able to
write and rename files there. Serve the same files through every web node.
Offloaded uploads, alternate public hosts, redirects and symlinks within the
uploads tree are unsupported. Verify that WordPress can fetch its public CSS
URLs and that the server returns `200` with `text/css` and the original bytes.
Use an InnoDB options table for the guarded publication write.

Send authenticated requests to
`<home>/wp-json/crosswind/catalog/delivery/<release>`. Each successful response
has `Cache-Control: no-store` and includes three values.

| Field | Meaning |
| --- | --- |
| `revision` | Current WordPress source revision, such as `managed-42`. |
| `manifest` | Last verified Cloud v1 manifest for that release, or `null` before its first publication. |
| `assetBase` | Public CMS uploads URL ending in `/crosswind-managed`. |

`GET` reads the current state. `POST` accepts a Cloud v1 manifest of at most
4 KiB. Its `cssUrl` must be exactly `<Cloud asset base>/<release>/<sha256>.css`.
WordPress verifies 1 byte to 1 MiB of CSS against the byte count and SHA-256
at both the origin and `<assetBase>/<release>/<sha256>.css`. It checks the
current revision again when writing the pointer.

An exact replay verifies the files again and leaves the pointer alone. A newer
publication in the same generation must keep the same revision and CSS. A new
revision needs a newer generation and publication. A title edit can therefore
reuse the same CSS file.

## Read a public page in one request

Register a public page callback instead of calling `$delivery->register()`
without arguments. WordPress reads its current sequence, calls your function,
then reads the sequence and the release pointer together. If a save changed
the sequence, the route returns 409. The frontend can retry the entire read.

```php
$delivery->register(publicPage: static function (string $route, ?string $locale, array $variants): ?array {
    if ($locale !== 'en' || $variants || !preg_match('~^/([a-z0-9-]{1,96})$~D', $route, $match)) return null;
    $post = get_page_by_path($match[1], OBJECT, 'page');
    if (!$post || $post->post_type !== 'page' || !is_post_publicly_viewable($post)
        || $post->post_password !== '') return null;

    $data = ['title' => $post->post_title, 'slug' => $post->post_name];
    return [
        'data' => $data,
        'pageRevision' => hash('sha256', wp_json_encode($data)),
        'visibility' => 'public',
    ];
});
```

Use the same projection and access rules as your existing public endpoint.
The delivery token authorizes the server to call the route. Check whether
every visitor can see the page before returning its data. The route returns
404 for a missing, private or restricted page. Keep previews and
visitor-specific responses on the application endpoint.

On the frontend, pass `wordpress: true` to
[`loadPage`](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/PAGES.md#one-request-for-a-public-wordpress-page).
The server posts the route, locale and variants to
`<home>/wp-json/crosswind/catalog/delivery/<release>/page`. Requests are
limited to 8 KiB. The client accepts responses up to 4 MiB. The route
never changes publication state. Exclude it from shared caches.

## Serve the matching page

Wrap the application's own page read in `pageSnapshot`. It reads the WordPress
sequence on both sides of your callback and adds `styleRevision` to the result.
If the sequence changes, the helper returns a `WP_Error` with status 409.
Retry the entire read within the request budget or return the retry page.

```php
// Inside the application's page endpoint, after checking the visitor's access.
return $delivery->pageSnapshot(function () use ($postId) {
    $post = get_post($postId);
    if (!$post || $post->post_type !== 'page' || !is_post_publicly_viewable($post)
        || $post->post_password !== '') {
        return null;
    }
    $data = ['title' => $post->post_title];
    return [
        'data' => $data,
        'pageRevision' => hash('sha256', $post->ID . ':' . $post->post_title),
        'visibility' => 'public',
    ];
});
```

This example renders only a title. Include every rendering input in your
page revision. Read fresh data and enforce your own membership, language and
preview rules inside the callback. Return `null` or a `WP_Error` to withhold
the page. The helper never grants permission. Keep page responses private
and uncached. Leave out `cache` unless your application can track all changes
to access and identify the same content across aliases.

Connect the frontend server with [`createWordPressDelivery`](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/FALLBACK.md).
A save can advance `revision` before the matching manifest arrives. Use
[`createPageLoader`](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/PAGES.md) to pair the page with its stylesheet
and [`createAssetHandler`](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md) to serve that release and hash
on the frontend origin. Build a verified fallback manifest with `prepareFallback`.
The [Next.js guide](https://github.com/crosswind-labs/crosswind/blob/main/packages/next/DELIVERY.md) shows how to connect the routes.

Keep old stylesheet URLs independent of the latest manifest. If a page has
been removed or its visibility has changed, enforce the current access
decision before using a cached page.

## Recover a failed publication

| Result | What to check |
| --- | --- |
| `400` or `413` | Check the v1 fields, release, exact Cloud URL and request size. |
| `401` or `403` | Check the derived secret, enrolled home URL and current blog. |
| `409` | Read the latest revision and publication. Retry only with a matching current manifest. |
| `503` | Check the error code for the source revision, upstream CSS, uploads mirror or options table. Verify the public file's MIME type, size and digest before retrying. |

A failed mirror check can leave an unused file on disk. WordPress keeps the
previous pointer. Restore a damaged immutable file from verified bytes before
retrying. An existing file with the wrong digest blocks publication.

The adapter never prunes CSS. Keep every referenced file for at least the full
page and CDN cache lifetime, including stale responses, plus the rollback
window. Account for open tabs and old deployments before removing any files.
Back up the uploads tree with the database.

Run `php test/delivery.php` from this package for the standalone checks.
