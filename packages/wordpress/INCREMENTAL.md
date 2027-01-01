# Incremental WordPress catalogs

Use incremental reads when your block parser can project each post
independently. WordPress sends its usual save notification. Host or Cloud
can then request the posts that changed since its previous snapshot.

## Self-hosted publishing

With the Composer autoloader enabled, configure the catalog in your
WordPress bootstrap. Use the environment's event URL and shared token.

```php
$catalog = Crosswind\WordPress\Catalog::make()
  ->site('example')
  ->inventory()
  ->workerUrl(getenv('CROSSWIND_HOST_EVENT_URL'))
  ->token(getenv('CROSSWIND_CATALOG_SECRET'))
  ->publishing()
  ->incremental('theme-1')
  ->register();
```

Set `"wordpressInventory": true` on the matching environment in Host.
Keep the existing document format if your selector expects raw blocks.
In that case, omit `inventory()` and keep your parser. Host reconstructs
the complete snapshot in memory before calling the selector. The first
read after a restart is a full read. Both the response and the reconstructed
inventory must fit in 4 MiB.

## Managed publishing

Add `->incremental('theme-1')` after `managed(...)` and before `register()`.
Keep the catalog read secret separate from the scoped content credential.

## Choosing a schema

With `inventory()`, the full response and each
patch share the same projection of block names, classes and variants.
Posts keep their string IDs. Sites with a legacy parser keep numeric IDs
and raw blocks. Both formats use numeric IDs in the list of removals.
Changing the projection or allowed fields starts a fresh full read.

The string identifies the parser and its inputs. Change it and trigger a
resync whenever a deployment changes the meaning of existing documents.
Keep full reads for parsers that depend on other ordinary posts or global
data without reliable invalidation. Call `$catalog->resync($minimumSequence)` after
a database restore, an import that bypassed save hooks or a global change.
Choose a sequence greater than the last accepted sequence.

## How updates work

- The adapter stores up to 64 non-autoloaded options per journal on each blog.
  Host and managed catalogs use separate journals. Each entry
  records the scope, source sequence and affected post ID. This log contains
  no post text or credentials.
- A full pull establishes a starting point. With a matching cursor WordPress
  reads and parses each changed post once. A deleted, protected or unpublished
  post produces a removal. The legacy parser also removes block-free posts.
  The normalized projection keeps empty documents. Every response includes
  the current metadata. Only published posts without passwords are eligible in this mode.
- A reusable block, template, attachment, post type conversion, missing entry,
  changed schema or older cursor causes a full read. A concurrent save during
  collection invalidates the result. Retry the read with the current sequence.
- The existing authenticated GET still returns a full snapshot unless the API
  explicitly requests `wordpress-v1`. Ordinary clients and the PHP `snapshot()`
  method always receive complete inventories. Exclude the catalog route from
  shared caches.

## Smaller style inventories

Use `styleInventory()` with a custom block parser that emits `name`, `attrs`,
`data` and `innerBlocks`. The normalized `inventory()` representation already
omits prose. Choose one projection for each catalog. Combining them fails
when you configure the second projection.

For a selector that ignores prose, compare the original parsed blocks with
the output of `StyleInventory::project($blocks)`. Check the ordered candidates
and compile both sets with the same release. Include blocks with inline
classes, nested lists and custom fields. Keep the full projection if a
selector reads the omitted text or depends on the formatting of line breaks.

After those checks, add `->styleInventory()` after `->incremental('theme-1')`.
The adapter clears class-free text from the content attribute of core
headings, paragraphs and list items. It normalizes bare `<br/>` tags in block
data labels to `<br />`. The changes apply only to the compiler's copy.
WordPress keeps the original posts and the frontend keeps its usual parser.

This opt-in changes the cursor scope. If you use a release index, rebuild it
from the new projection. Resync to a higher sequence. A negotiated response
includes `X-Crosswind-Documents: styles-v1`. The reader can then reuse unchanged documents. The initial response and the complete projected
inventory must each fit in 4 MiB.

To reverse this change, remove `->styleInventory()`, rebuild the release
against the original projection and resync. Verify a full pull before rolling
back any service that reads stored document references.

## Verify and roll back

Run `php packages/wordpress/test/incremental.php` and
`php packages/wordpress/test/managed.php` from the repository root.
In staging, compare the assembled inventory against a fresh full read of
the same sequence. Test a changed class, a draft, a restore and a shared
block. Verify the published stylesheet after each edit. The full inventory
must still fit the managed service's snapshot limit.

Remove `styleInventory()` if present and the `incremental()` call to return to full pulls. Check the site's
visibility requirements first. The legacy adapter can include password-protected
published posts. To retain the published-only filter, leave the WordPress
option enabled. Set `wordpressInventory` to `false` in Host or disable
negotiation in the Cloud API.
