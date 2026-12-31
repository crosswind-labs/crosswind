# @crosswindcss/cloak

Use this adapter if your WordPress site uses Cloak block registries. It maps
saved blocks and variants to the catalog entries your renderer needs. For
a standard WordPress site, start with the [WordPress integration](https://github.com/crosswind-labs/crosswind/tree/main/packages/wordpress)
and the [CMS selector](https://github.com/crosswind-labs/crosswind/tree/main/packages/cms).
Neither requires Cloak or a hosted account.

Import `selectCloakRelease` from `@crosswindcss/cloak/select` in your compiler
package. Pass your block mappings and the same selectors your renderer uses.
Host calls `select(snapshot)` when the inventory changes.

```js
import { selectCloakRelease } from "@crosswindcss/cloak/select";

export function createSelector(artifact, selectors, styleBuilder) {
  return (snapshot) =>
    selectCloakRelease(artifact, { selectors, styleBuilder }, snapshot);
}
```

The result contains `entries` for the catalog and `candidates` for classes
found in saved content or returned by `styleBuilder`.

Unmapped ACF blocks stop selection with `CW_UNMAPPED_BLOCK`. A missing selector or a variant that the renderer cannot resolve stops selection with `CW_UNMAPPED_VARIANT`. Errors include the document ID when available. Set `runtime.mappingFile` to point developers to the registry that needs the fix. Without it the error points to `artifact.mappings`.

An exact variant takes precedence. Otherwise the selector keeps the base or group entries and any registered features the renderer uses. A `core/group` wrapper can have no catalog entry. Its children still need their own mappings.

## Existing compiler imports

The package root keeps two earlier names for the [Host compilers](https://github.com/crosswind-labs/crosswind/blob/main/packages/host/README.md#install-a-compiler-release).
`CloakCompiler` is `TrustedNodeCompiler` and `CloakThreadCompiler` is
`ThreadCompiler`. Both names refer to the same implementations in Host.
There is no separate Cloak service to deploy.

Use Node.js 24.15.0 or newer in the 24.x line, or Node.js 26 or newer.
This package uses BUSL-1.1 with the Crosswind Additional Use Grant. Each
version becomes Apache-2.0 two years after first public distribution.
See [LICENSE](LICENSE).
