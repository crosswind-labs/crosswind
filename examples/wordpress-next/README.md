# Field Notes

Add a Hero to a WordPress page, choose its desktop spacing and reload a
production Next.js build. Watch the stylesheet change while the frontend
build ID stays the same.

This example uses Tailpack, Tailwind CSS 3.4.4, WordPress and the self-hosted
Crosswind worker. Everything runs on loopback. It creates a temporary database,
generates credentials and uses three fictional trail notes. No account, cloud
service or separate application checkout is needed.

## Install

Use macOS or glibc Linux on arm64 or x64, Node 24.15.0 or later in the 24.x line with npm, Composer 2 and PHP
8.2 or newer with mysqli, curl and the usual WordPress extensions. Start Docker
for the database. The first run downloads a pinned MariaDB image.

**From a bundle** choose the archive for your system. Extract it into an empty
directory. It contains the example, lockfiles, scanner and Crosswind packages.
Continue with the two install commands below.

**From the Crosswind repository** also install pnpm 12.16.1, tar and unzip.
The package script downloads the pinned Tailpack launcher and native binary
from npm and checks their SHA-256 digests. Start at the repository root.

```sh
pnpm install --frozen-lockfile
cd examples/wordpress-next
node scripts/pack.mjs
```

Both paths install the same locked dependencies from the example directory.

```sh
npm ci --ignore-scripts
composer install --no-interaction --prefer-dist --no-plugins --no-scripts
```

The pack step extracts the npm and Composer archives into `.packages/`.
npm copies the local packages and Composer mirrors the PHP library. Repack
and reinstall after changing a package. Use a fresh directory when testing
a different package version. The two service packages, Host and Compiler,
carry their own BUSL-1.1 licenses. The example code uses Apache-2.0.

## Make the first edit

```sh
npm run demo
```

1. Open the printed `/coast` address. In the page source, find `data-build`
   and the stylesheet link under `/crosswind-assets/`.
2. Open the printed WordPress admin URL. Sign in as `editor` with the password
   in the temporary file shown in your terminal. This user administers only
   the disposable site.
3. Edit **Low tide at Otter Point** under Pages. Insert **Hero** above the
   Field note, enter “Walk the coast” and choose **Open** for Desktop spacing.
   Save, then reload the frontend. The first reload may still show the last
   matching page while publication finishes.
4. Look for 40 px vertical padding at 390 px and 96 px at 1280 px. Both the
   page revision and stylesheet URL should change. Change only the title
   and save again. This time the stylesheet URL should stay put.

Use Ctrl+C to stop the processes and remove the database, site and credentials.
Edits are temporary. The runner leaves the generated builds and evidence in
ignored directories. Run one demo or test at a time per directory.

## Follow a save

- [Block registration](wordpress/field-notes.php) and the
  [editor](wordpress/editor.js) define Hero, Field note and Margin note.
  The WordPress catalog exports the published inventory of block names and
  candidate classes. WordPress checks visibility and the revision before
  returning the page and its verified stylesheet in one request. The source
  build and older transports can still use the separate public page route.
- Add a block once in the [renderer registry](components/registry.mjs). The
  build derives the Tailpack entries and [selector](runtime.cjs) mapping
  from those imports. The selector always includes
  the shell. The only editor spacing utility allowed here is `lg:py-24`.
  An unknown block fails publication with the affected page ID.
- [The worker](scripts/host.mjs) pulls the inventory, builds CSS, writes an
  immutable file and verifies it over HTTP before committing the catalog
  manifest. A signed notification reaches the receiver for that release.
- [The server](lib/site.mjs) reads the authoritative manifest, asks WordPress
  to verify its own public copy, then revalidates Next.js. The
  [page](app/[slug]/page.jsx) receives content and CSS together. A prior
  public pair may survive for 90 seconds in one server process if access
  still matches. A cold request waits up to 900 ms for a pair, then redirects
  to `/updating`, which responds with HTTP 503, `Retry-After` and `no-store`.
  A private or password-protected page returns 404.
- The [asset route](app/crosswind-assets/[release]/[file]/route.js) reads the
  exact requested release and digest. Previously rendered HTML keeps working
  when the manifest changes.

This is a single-site example with blog ID 1, standard WordPress uploads,
root URLs and the three top-level blocks above. Extend both the page renderer
and the selector before introducing new blocks or editable utilities.

Run `npm run benchmark` in an installed copy to
[measure reads and edits](RELEASE.md#profile-page-reads-and-saves).

## Reproduce a failure

To debug selection without WordPress, Docker or a running worker, install the
npm dependencies and run the file fixture. The second form accepts your own
inventory in the [same format](fixtures/inventory.json).

```sh
npm run fixture
npm run fixture -- fixtures/inventory.json
```

The output lists the selected entries, candidate count and SHA-256 of
`.crosswind/fixture.css`. To run the release test from this directory, install
Playwright's Chromium shell, then run the suite. On Linux, add `--with-deps`
to the install command if the browser libraries are missing.

```sh
node node_modules/playwright/cli.js install --only-shell chromium
npm test
```

The first edit runs through the registered WordPress block editor. Later
saves use the WordPress post API. The suite deliberately stops the worker,
changes CSS responses and interrupts a mirror read. Expect two failed worker
notifications and a mirror error during these checks. A passing run restores
the initial pages and CSS and checks every current queue. Read
`test-results/proof.json` for the observed revisions and hashes.

See [the release checklist](RELEASE.md) for the clean install, the hosting
contract, the staging procedure and the checks that must pass before routing
traffic.
