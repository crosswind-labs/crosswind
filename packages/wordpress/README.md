# crosswind/wordpress

Build a Crosswind inventory from published WordPress posts. Use `inventory()`
to send the names of rendered blocks and the classes your editors chose.
WordPress keeps the post bodies, raw attributes and uploads configuration.

Install the Composer library where WordPress loads your autoloader. It adds
no routes or hooks until you call `register()`.

```sh
composer require crosswind/wordpress
```

Requires PHP 8.2 or newer. See the [Apache-2.0 license](LICENSE).

For bugs, [open an issue](https://github.com/crosswind-labs/crosswind-wordpress/issues).
For a suspected vulnerability, [report it privately](SECURITY.md).

## Export a fixture without connecting a service

On a fixed, offline copy of your site, use the [WP-CLI example](examples/export.php).
Pass the site identifier and a positive sequence. The `--use-include` option
lets PHP load the file with strict types. Use a new destination file.

```sh
wp eval-file vendor/crosswind/wordpress/examples/export.php example 1 --use-include > inventory.json
```

Review the file before committing it. Point `content.fixture` at it in your
Crosswind config. This example uses the same projection as the live adapter.
For a site accepting edits, register the connector so it can detect concurrent
saves and manage the sequence. A fixture's sequence comes from you.

The default class field is `attrs.className`. To include other fields, pass
paths relative to `attrs`. For example, a block named `acme/hero` can carry
its layout in `attrs.data.layout`.

```php
$catalog = Crosswind\WordPress\Catalog::make()
  ->site('example')
  ->postTypes(['page', 'post'])
  ->inventory(
    classFields: ['className', 'data.cssClasses'],
    variantFields: ['data.layout'],
  );
```

One document in the resulting inventory might look like this.

```json
{
  "id": "7",
  "type": "page",
  "blocks": ["acme/hero"],
  "candidates": ["lg:py-24"],
  "variants": { "acme/hero": ["wide"] }
}
```

Map the block names to your renderers. Custom selectors can choose entries
from the observed variant keys. Allow only fields intended for classes or
short variant identifiers. The parser visits nested blocks and resolves
published synced patterns. It rejects missing, private or cyclic references.
Drafts and password-protected posts stay out. A malformed allowed field,
a failed query or an oversized result stops collection. The limits are
4 MiB of encoded JSON and 100,000 documents. A save during a registered read
causes one fresh attempt. If that also changes, retry the whole request.

The default parser is `parse_blocks()`. A custom `blockParser()` receives
each post, including referenced patterns. In inventory mode, return a list
of parsed blocks with `blockName`, `attrs` and `innerBlocks`, or the
corresponding `name`, `attrs` and `children` shape.

Both self-hosted Host and managed sites can use
[incremental catalogs](INCREMENTAL.md) to reparse only the posts affected
by a save. Test the projection on staging first.

## Register a managed source

The cloud dashboard is CMS-neutral. Install this Composer library in your own
WordPress deployment and register it in your bootstrap:

```php
Crosswind\WordPress\Catalog::make()
  ->site('example')
  ->inventory()
  ->token(getenv('CROSSWIND_CATALOG_SECRET'))
  ->managed(
    getenv('CROSSWIND_API_URL'), 'agency', 'staging',
    getenv('CROSSWIND_CONTENT_TOKEN'), getenv('CROSSWIND_CMS_URL')
  )
  ->register();
```

Use a random catalog read secret of at least 32 characters. The content token is a
separate environment-scoped `content` credential. Store both and the exact CMS
home URL in server environment settings outside the copied WordPress database.
The expected CMS URL must match `home_url()`, including the multisite subsite path.
A changed binding disables the managed integration.

In Crosswind Settings, enroll the real `/wp-json/crosswind/catalog` URL, choose
`X-Crosswind-Token`, and supply the catalog read secret. Run
`crosswind doctor --check content` to check the complete snapshot without publishing.
Private/local endpoints cannot be pulled by the cloud. Upload a local sample via
the CLI instead; a sample is not a live CMS connection.

If a self-hosted publisher already uses this route, call `separateManagedCatalog()`
after `managed(...)` and before `register()`. Point Cloud at
`/wp-json/crosswind/managed-catalog` with its own read secret. Both publishers
use the same retry hook. Each keeps and acknowledges its own pending event.
Drain any pending events before changing routes.

For a disposable local Cloud and WordPress installation on the same machine only,
pass `true` as the sixth argument to `managed(...)` and set WordPress's environment
type to `local`. This permits HTTP exclusively for `127.0.0.1` URLs. Real Cloud
and CMS environments still require HTTPS; never enable this for a deployed site.

For pages that must update with their CSS, [register ManagedDelivery](DELIVERY.md)
alongside the managed source. It verifies and mirrors each publication before
the frontend invalidates its pages.

The managed mode adds a site-local persistent sourceSequence and stable revision,
sends scoped Bearer `/events` requests after saves, and retains the outbox until
API acceptance. It disables HTTP redirects when sending credentials. Configure a
real cron runner for retry delivery; traffic-dependent WP-Cron can stall on idle
sites. Managed mode keeps the existing on-save revalidation behavior. Enable
`publishing(true)` only at your deliberate cutover when publication-before-ISR is
required; it disables CloakWP's competing on-save revalidation.

The inventory's `publishing: true` means the input contains published
documents. The separate `publishing(true)` setting controls revalidation.

## Existing installations

Omitting `inventory()` preserves the raw block shape used by earlier selectors,
including any custom parser. Compare both shapes on staging before switching.
Update the selector and check all mappings first. For self-hosted workers use
`workerUrl()` and `token()` with your site ID. Send the read secret in
`X-Crosswind-Token`. The REST namespace is `crosswind` and publication
adds `/catalog/invalidate` and `/catalog/manifest`. Keep secrets outside
the database. Site-scoped WordPress option names start with `crosswind_`.

Use an InnoDB options table. When WordPress saves a manifest, it checks
the expected revision and previous release pointer in one database write.
An identical retry succeeds. A competing publication or save returns HTTP
409 if it superseded the write. Fetch the current inventory before retrying.

Database restores can rewind source sequences. After verifying the target binding,
call `$catalog->resync($minimumSequence)` with a value above the cloud's current
accepted sequence, then let shutdown/retry send the event. This creates a fresh
complete revision; it does not rewind cloud state. Never copy production server
credentials into a development or staging environment.

## Test the adapter

Run these from the package directory. The last check builds an inventory
just under the byte limit, reports elapsed time and peak PHP memory, then
verifies that a larger inventory fails. It uses generated posts and excludes
database and network latency.

```sh
php test/blocks.php
php test/managed.php
php test/incremental.php
php test/delivery.php
php -d memory_limit=96M test/size.php
```

To exercise the sequence SQL and real post saves, use an empty, disposable
WordPress install with database `cwtest`, home URL `https://cms.example.test`
and both `DISABLE_WP_CRON` and `WP_HTTP_BLOCK_EXTERNAL` set to `true`.
The test writes posts, options and cron data. Discard that database afterward.
It intercepts notifications and simulates one failed delivery, so expect one
worker failure in the log. Timing includes the save hooks and stub receiver.

```sh
wp --skip-plugins --skip-themes eval-file /path/to/packages/wordpress/test/site.php --use-include
```

On the same disposable installation, run four concurrent writers. Both
`sequence` and `pages` should advance by 80 and `pending` should be false.

```sh
test_file=/path/to/packages/wordpress/test/site.php
wp --skip-plugins --skip-themes eval-file "$test_file" state --use-include
for i in 1 2 3 4; do
  wp --skip-plugins --skip-themes eval-file "$test_file" write --use-include &
done
wait
wp --skip-plugins --skip-themes eval-file "$test_file" state --use-include
```
