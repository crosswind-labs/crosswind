# @crosswindcss/compiler

Prepare a Tailwind compiler and the code that selects classes from CMS content.
Install this package in the project that owns the stylesheet and lockfile.
Use Node.js 24.15.0 or a later 24.x release to build and run the portable compiler.

Tailwind 3.4.4 remains the default. The opt-in Tailwind 4.3.5 compiler has
package tests on Host and Cloak. Verify your managed executor and a staging
site before enabling that path in production.

```sh
npm install -D @crosswindcss/compiler
```

## Build a Tailwind 3 release

Start with a Tailpack catalog, an input stylesheet and a CommonJS runtime.
The runtime exports a Tailwind configuration and a selector. For a catalog
with `shell` and `hero` entries and a normalized CMS inventory, try this
`crosswind-runtime.cjs` file.

```js
exports.config = require("./tailwind.config.cjs");
exports.select = async (snapshot) => {
  const entries = new Set(["shell"]);
  const candidates = new Set();
  for (const document of snapshot.documents) {
    if (document.blocks.includes("hero")) entries.add("hero");
    for (const candidate of document.candidates) candidates.add(candidate);
  }
  return { entries: [...entries], candidates: [...candidates] };
};
```

For a larger block registry, use the
[CMS selector](https://github.com/crosswind-labs/crosswind/blob/main/packages/cms/README.md#map-blocks-to-tailpack-entries). Selectors can
return a result or a promise. Every selected entry must exist in the catalog.

```sh
npx crosswind-compiler artifact --catalog dist/catalog.json --runtime crosswind-runtime.cjs --css input.css --site my-site --release r1 --output dist/compiler.json
npx crosswind-compiler prepare --file dist/compiler.json --lockfile package-lock.json --output dist/release.json
```

Keep the default `:` variant separator. For example, use
`hover:bg-rose-300`. Tailpack cannot reliably select variants written with a
custom separator. The compiler checks literal settings while packaging the
runtime and checks the resolved setting again when it runs.

## Try Tailwind 4.3.5

Keep `exports.select` from the example and remove `exports.config`. Configure
the theme and plugins in the stylesheet. For example, `input.css` can contain

```css
@import "tailwindcss" source(none);

@theme {
  --spacing-hero: 37px;
}
```

Use `p-hero` in the component, rebuild its catalog and select the exact
Tailwind version when creating the artifact.

```sh
npx crosswind-compiler artifact --tailwind 4.3.5 --catalog dist/catalog.json --runtime crosswind-runtime.cjs --css input.css --site my-site --release r4 --output dist/compiler.json
npx crosswind-compiler prepare --file dist/compiler.json --lockfile package-lock.json --output dist/release.json
```

The compiler follows quoted CSS imports, `@reference` and `@plugin` paths
from the file that declares them. The release includes the pinned Tailwind
stylesheets and the referenced JavaScript plugin code. Use portable plugins
with literal imports. File-based `@source` and legacy `@config` directives
cannot travel with the release. Supply classes through the catalog and
selector. Use public URLs or data URIs in CSS. Relative asset URLs would
resolve against the published stylesheet's location. The CSS graph can have
up to 256 imported files, 32 nested stylesheets and 8 MiB of source CSS.

Each selection starts a new Tailwind builder, so removing the last Hero
removes its utilities. A later undo should produce the original bytes. The
v4 compiler emits the CSS from Tailwind's JavaScript API. A separately
minified CLI build can have different bytes.

## Distribute a release

The commands create missing output directories. Use `--replace` to overwrite a
file. Each output has a 32 MiB limit.

| File | Contents | Where to use it |
| --- | --- | --- |
| `dist/compiler.json` | Version 1 `crosswind-compiler` with the catalog, CSS, compiler version and bundled runtime | Inspect the authoring input or run it with a matching Host installation. |
| `dist/release.json` | Version 1 `crosswind-managed-release` with the executable compiler, lockfile digest and optional assets | Deploy this file to [Host](https://github.com/crosswind-labs/crosswind/blob/main/packages/host/README.md) or [Cloud](https://github.com/crosswind-labs/crosswind/blob/main/packages/cli/README.md). |

The artifact command follows literal imports from the runtime's own directory.
For example, `./tailwind.config.cjs` can sit beside the runtime even when
`--output` points into `dist/`. Keep credentials out of modules the runtime
imports. Those modules travel with the compiler. The commands bundle code
without running the selector or any JavaScript plugins. Test the finished
release with a real snapshot before deploying it.

If selection depends entirely on the normalized blocks and explicit candidates,
`--style-inputs blocks-and-candidates-v1` lets Host reuse CSS across text edits.
Leave this option out if titles, metadata, page IDs or other inputs influence
which classes appear.

For an older compiler input whose dependencies still live in the source tree,
pass `--resolve-dir path/to/runtime-directory` to `prepare`. The default for
these inputs is the directory containing the input JSON. Use `--assets DIR`
to include up to 256 regular files totaling 20 MiB. Prepared code can read
them from `assets/` relative to `__dirname`. Symlinks are rejected.

## JavaScript API

- `unionCandidates(artifact, selection)` validates the selected entries and
  sorts their combined candidates, including explicit classes from the content.
- `compileCandidates({ config, css, candidates, tailwindVersion })` returns
  `{ css, buildMs }`. The default v3 path runs Tailwind, Autoprefixer and
  cssnano. For 4.3.5, omit `config` and use the built-in Tailwind CSS imports.
  Use the artifact command for project-relative imports and plugins.
- `compileRuntime(input, runtime, snapshot)` awaits the selector and adds
  compilation metadata. Baseline sizes are optional.

Import `prepare(input, lockfileBytes, source?, assets?, resolveDir?)` and
`readAssets(directory)` from `@crosswindcss/compiler/managed`. A prepared
release already contains executable code. Only run releases you trust.

Run `node --test test/*.test.mjs` from this package. From the repository
root, `node scripts/test-compiler-package.mjs` tests the installed CLI,
TypeScript declarations, Host and Cloak after deleting the original project.

Fair Source under BUSL-1.1 with the Crosswind Additional Use Grant. Each
version becomes Apache-2.0 two years after first public distribution. See
[LICENSE](LICENSE). Generated CSS is separate from the bundled compiler code.

### Indexed executor builds

`bundleStyleLibrary()` from `@crosswindcss/compiler/managed` emits a v3 CommonJS
executor for the indexed worker. Its isolated runner supplies
`assets/crosswind/site.css` and `assets/crosswind/selector.cjs` beside the
executable. The selector must return an empty `entries` array and the complete
`candidates` list. Pin the library digest when preparing the index. For ordinary
portable releases, use `prepare()`.
