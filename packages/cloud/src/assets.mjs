import { checkDuration, fetchVerifiedCss } from "./verified-css.mjs";
import { managedCssPath, validateAssetBase } from "./wordpress.mjs";

function unavailable(status, headers) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

// Old HTML can outlive a deployment. Resolve its exact release and digest against
// the same site's mirror, without looking up the latest publication.
export function createAssetHandler({ assetBase, fetch, timeoutMs = 5000, ...mirror }) {
  const base = validateAssetBase(assetBase, mirror);
  checkDuration(timeoutMs);
  return async function asset(request) {
    if (request.method !== "GET" && request.method !== "HEAD")
      return unavailable(405, { Allow: "GET, HEAD" });
    const { pathname, search } = new URL(request.url);
    const match = /^\/crosswind-assets\/([^/]+)\/([a-f0-9]{64})\.css$/.exec(pathname);
    if (!match || search) return unavailable(404);
    const [, release, hash] = match;
    try {
      if (managedCssPath(release, hash) !== pathname) return unavailable(404);
    } catch {
      return unavailable(404);
    }

    try {
      const css = await fetchVerifiedCss(`${base}/${release}/${hash}.css`, hash, {
        fetch,
        signal: request.signal,
        timeoutMs,
      });
      return new Response(request.method === "HEAD" ? null : css, {
        headers: {
          "Content-Type": "text/css; charset=utf-8",
          "Content-Length": String(css.length),
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return unavailable(503, { "Retry-After": "5" });
    }
  };
}
