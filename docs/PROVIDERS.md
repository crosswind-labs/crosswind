# Check a published CMS inventory

Use a small staging collection that you control. This opt-in check calls one
real reader with a page size of one. It compares the full published inventory
with your expected IDs, types, locales, nested blocks and classes. It then
checks the Tailpack entry names and explicit CSS candidates selected in strict
mode. It makes HTTPS GET requests only, with no redirects, up to 32 requests
and a 60-second deadline. It does not sync content, compile CSS or publish.

## Prepare a fixture

Create two published pages with different nested blocks and classes. Keep a
third page unpublished. For Contentful, link the published pages to entries
of type `hero` and `faq` with the indicated `className` values in French.
Use the actual IDs and locale from your space. Save a private JSON file
outside this checkout, such as `$HOME/crosswind-checks/contentful.json`.

```json
{
  "provider": "contentful",
  "options": {
    "space": "yourSpace",
    "environment": "staging",
    "types": ["page"],
    "locale": "fr",
    "include": 2
  },
  "mapping": { "hero": "header", "faq": "questions" },
  "expected": {
    "documents": [
      { "id": "home", "type": "page", "locale": "fr", "blocks": ["hero"], "candidates": ["lg:p-4"] },
      { "id": "help", "type": "page", "locale": "fr", "blocks": ["faq"], "candidates": ["flex"] }
    ],
    "absentIds": ["unpublished"],
    "entries": ["header", "questions"],
    "candidates": ["lg:p-4", "flex"]
  }
}
```

Use one root content type or collection, at least two published documents and
one known absent ID. Choose a class unique to the requested translation.
Some readers label results with the requested locale even when a provider
returns fallback fields. Include every nested block in the mapping. Set
`options.classFields` if the project stores complete classes in custom fields.

| Reader | Options and document shape |
| --- | --- |
| [Contentful](../packages/contentful/README.md) | Use a single locale and include linked entries. Set `region` for EU delivery. |
| [Sanity](../packages/sanity/README.md) | Supply `projectId`, `dataset` and `types`. Include the root `_type` in `blocks` and omit `locale`. Use embedded objects for nested blocks. |
| [Strapi](../packages/strapi/README.md) | Supply `apiUrl` ending in `/api`, `collections`, `locale` and the `populate` settings for your dynamic zone. Use `documentId` for `id`. |
| [Payload](../packages/payload/README.md) | Supply `apiUrl` ending in `/api`, `collections`, `locale` and `depth`. Use the collection slug for `type` and string IDs. |
| [Storyblok](../packages/storyblok/README.md) | Scope with `startsWith`, `language` and `region`. Use each story's UUID and include its root component in `blocks`. |

## Run the check

From the repository root, install with `pnpm install --frozen-lockfile`.
Inspect the destination in your fixture before supplying access. Inject a
read-only delivery token as `CROSSWIND_PROVIDER_TOKEN` through your secret
manager. Payload expects the whole Authorization header value. Keep credentials
out of the file, command line and logs.

```sh
node scripts/test-provider.mjs "$HOME/crosswind-checks/contentful.json"
```

A successful check prints only the provider name and counts. A failure exits
nonzero. To verify deletion, publish a temporary page with a unique class,
add it to the expectations and rerun. Delete it in the CMS, move its ID to
`absentIds`, remove its unique classes and entries from the expectations and
rerun after the delivery API updates. Leave the collection unchanged during
each read.

Record the provider version, revision and result separately for each live
run. `node --test scripts/test-provider.test.mjs` exercises all five readers
with simulated HTTP responses. The [WordPress release test](../examples/wordpress-next/RELEASE.md)
covers the Composer adapter.
