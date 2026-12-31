# @crosswindcss/protocol

Check the data that crosses a Crosswind package boundary. The parsers run in browsers and on Node.js 22 or newer. They have no runtime dependencies.

```sh
npm install @crosswindcss/protocol
```

For a custom server-side Host receiver, import `verifyWebhook` from
`@crosswindcss/protocol/webhook`. This Node-only entry point authenticates
a raw string or byte array, timestamp and signature without installing a
storage client. Check the site, release and authoritative manifest separately.
The [frontend transport](https://github.com/crosswind-labs/crosswind/blob/main/packages/cloud/README.md#choose-a-receiver)
handles those steps and the response.

## Check a selection before compiling

```js
import {
  parseCatalog,
  parseInventory,
  parseSelection,
} from "@crosswindcss/protocol";

export async function choose(catalogJson, inventoryJson, select) {
  const catalog = parseCatalog(catalogJson);
  const inventory = parseInventory(inventoryJson);
  if (!inventory.publishing) throw new Error("Choose a published inventory.");
  return parseSelection(await select(inventory), catalog);
}
```

Each parser returns the original record, including extension fields. Invalid input throws a `TypeError` with the field path. For example, a block object in a normalized inventory fails at `inventory.documents[0].blocks[0]`.

- `parseCatalog` requires `schema_version: 1` and a candidate list for each entry. A compact catalog can omit source paths, diagnostics and source hashes. Supply a fingerprint and analyzer capabilities when available.
- `parseInventory` checks a positive `sourceSequence` and unique documents by type, ID and locale. Each document supplies block names and explicit CSS candidates. Optional `variants` map each block name on that document to its observed variant keys. `contentRevision` identifies the required styles. A separate `pageRevision` can change even when the stylesheet stays the same. The receiving store must compare the sequence with the last one it accepted.
- `parseSnapshot` checks the envelope for a custom selector and leaves the documents in their original form. Legacy snapshots may omit the sequence. Convert stock WordPress blocks with `inventoryFromWordPress` from `@crosswindcss/cms/wordpress` before using a normalized selector.
- `parseContentEvent` checks the v1 CMS change notice. Fetch the complete snapshot after receiving the notice.
- `parseSelection` checks entries, candidates, coverage and diagnostics. Pass the catalog to check every entry name, including the entries in coverage rows. A custom selector can list block types in `handled` and `ignored`. The caller sets the policy for unknown blocks.

## Check a compiler artifact

`parseCompilerInput` reads a `crosswind-compiler` authoring package. Its catalog can omit `schema_version` for compatibility. Mappings, base entries and comparison sizes are optional. `isCompilerFormat` still recognizes only this authoring format.

`parsePreparedRelease` reads a `crosswind-managed-release` with a portable executable, lockfile digest and optional base64 files under `assets/`. Both formats accept Tailwind CSS 3.4.4 and 4.3.5. The v4 authoring input can carry a `compiler.stylesheets` map and a `compiler.plugins` list for bundled imports. The prepared executable targets Node.js 24. Use `parseCompilerArtifact` for a reader that supports both formats. It dispatches on the exact `format` field.

An optional `styleInputs` value of `blocks-and-candidates-v1` means the selector uses only normalized blocks and candidates. Omit it when any other content influences the result.

Validation checks structure. Run compiler code only from a trusted source.

## Read a stylesheet pointer

```js
import { parseLocalManifest } from "@crosswindcss/protocol";

const manifest = parseLocalManifest(await response.json(), {
  site: "example",
  release: "r1",
});
```

`LocalManifest` is also available as `Manifest` for older integrations. Some local records lack `contentRevision`, `mode` or `builtAt`. Check for a revision before using a pointer as proof of a specific content build.

`parseManagedManifest` also requires the content revision, generation, publication number and publication time. Managed compression sizes are optional. Use the Cloud client for its additional asset origin and size checks. Neither parser downloads the stylesheet or verifies the returned CSS bytes.

## Check delivery evidence

These new evidence records are for integrations that collect delivery results. The existing Host notification and Cloud webhook each have their own format and still need their own verifier.

Pass the expected target to `parseReceipt` or `parseRouteObservation`. A receipt must match its site, environment, release, generation and receiver. A route observation must match its route, content revision, optional page revision and stylesheet hash as well as the deployment. Use a full route URL when multiple deployments serve the same path. A changed target invalidates earlier evidence.

```js
import { parseReceipt } from "@crosswindcss/protocol";

const receipt = parseReceipt(record, {
  site: "example",
  environment: "production",
  release: "r1",
  generation: 12,
  receiver: "web",
});
if (receipt.result === "failed") console.error(receipt.code);
```

Both readers preserve failed results and require an error code for each failure. `observedAt` records the observation time in milliseconds since the Unix epoch. Set an age limit in the caller if your delivery policy requires one.

Apache-2.0. See [LICENSE](LICENSE).
