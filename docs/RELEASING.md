# Preparing a Crosswind release

Use Node.js 24.15.0 or later in the 24.x line, pnpm 12.16.1, npm, tar and Git
with `git archive --mtime` support. Pick a clean, reviewed commit with passing
CI. Verify version changes, distribution rights, notices and
[first-publication dates](LICENSING-MAINTENANCE.md). Keep an independent
record of the full commit ID and manifest digest.

[Tailpack](https://github.com/crosswind-labs/tailpack/blob/main/RELEASING.md)
ships independently. The example pins the published scanner and checks the
launcher and platform archive digests. A Crosswind release leaves those
packages untouched.

## Review the archives

Run these commands from the repository root. Use a new output directory
outside the checkout.

```sh
revision=$(git rev-parse HEAD)
output=$(mktemp -d)/crosswind
pnpm install --frozen-lockfile
pnpm license:check
pnpm test
pnpm test:release
node scripts/test-compiler-package.mjs --audit
pnpm release:prepare --revision "$revision" --output "$output"
pnpm release:verify --revision "$revision" --output "$output"
shasum -a 256 "$output/release-manifest.json"
```

The version 4 manifest identifies the `crosswind` release and lists the
archives in dependency order under `npmPublishOrder`. Verification checks
the complete file list, hashes and packed metadata. It compares `source.tar`
with a fresh Git export and checks the extracted files. Git exports the
WordPress archive from the committed subtree with the revision’s timestamp.
Its files must match both `wordpress/` and `source/packages/wordpress/`.

Inspect the packed files. Run the [WordPress and Next.js archive test](../examples/wordpress-next/RELEASE.md)
and save its report. Repeat verification against the recorded revision and
digest immediately before publication.

## Publish and verify

1. Check access to the npm organization and each proposed version. Run
   `npm publish --dry-run --ignore-scripts --access public ./archive.tgz`
   on each reviewed file. Use the exact path from `npmPublishOrder`.
2. Publish those same files in dependency order. For staged publishing,
   download and compare each staged file with the recorded digest before
   accepting it. Check the public version, dist-tag and integrity of every
   archive. If an upload is interrupted, inspect existing versions before
   continuing. Never replace a published version.
3. Compare the root of the [WordPress repository](https://github.com/crosswind-labs/crosswind-wordpress)
   with the reviewed `wordpress/` tree. Tag the matching release commit there.
   Install that exact version into an empty Composer project from Packagist
   and verify its source reference and contents.
4. In fresh directories, install the released npm packages and run the
   [CLI demo](../packages/cli/LOCAL.md). From this checkout run
   `node scripts/test-reference.mjs --registry`. Save its report separately
   from the archive test. Check the consumer lockfiles and live CSS edits.
5. Publish the GitHub release at the reviewed commit. Include version pins,
   the manifest, checksums, migration notes, service package conversion dates
   and a link to the WordPress release.

The example covers self-hosting. Qualify managed hosting independently
with a staging deployment, a real save, recovery checks and a rollback.
