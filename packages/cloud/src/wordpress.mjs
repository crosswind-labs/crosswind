import { createHmac } from "node:crypto";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { CloudError, boundedBody, scopePath, validateManifest } from "./index.mjs";
import { checkDuration, withDeadline } from "./verified-css.mjs";

const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const digest = /^[a-f0-9]{64}$/;
const uploads = /^\/(?:app|wp-content)\/uploads(?:\/sites\/([1-9][0-9]*))?\/crosswind-managed$/;
const maxResponseBytes = 8192;
const maxPublicPageBytes = 4 * 1024 * 1024;

export function managedSequence(value) {
  if (typeof value !== "string" || !/^managed-[1-9][0-9]{0,15}$/.test(value)) return;
  const sequence = Number(value.slice(8));
  if (Number.isSafeInteger(sequence)) return sequence;
}

function checkRelease(release) {
  if (typeof release !== "string" || !identifier.test(release))
    throw new CloudError("INVALID_RELEASE");
}

export function managedCssPath(release, hash) {
  checkRelease(release);
  if (typeof hash !== "string" || !digest.test(hash)) throw new CloudError("INVALID_CSS_HASH");
  return `/crosswind-assets/${release}/${hash}.css`;
}

// Check input before URL normalization can conceal a traversal, escape or alternate host.
function endpoint(value, allowLocalHttp, code) {
  if (
    typeof value !== "string" ||
    !/^https?:\/\/[^/]+(?:\/|$)/.test(value) ||
    /[\s\\@%?#]/.test(value) ||
    /\/(?:\.{1,2})(?:\/|$)/.test(value)
  )
    throw new CloudError(code);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new CloudError(code);
  }
  if (
    (url.protocol !== "https:" &&
      !(allowLocalHttp === true && /^http:\/\/127\.0\.0\.1(?::[0-9]+)?(?:\/|$)/.test(value))) ||
    !/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]*$/.test(url.pathname)
  )
    throw new CloudError(code);
  return url.href.replace(/\/$/, "");
}

export function validateAssetBase(value, { cmsUrl, siteId, allowLocalHttp }) {
  const cms = endpoint(cmsUrl, allowLocalHttp, "INVALID_WORDPRESS_URL");
  const mirror = endpoint(value, allowLocalHttp, "INVALID_WORDPRESS_ASSET_BASE");
  const origin = new URL(cms).origin;
  const match = [cms, origin]
    .map((prefix) => mirror.startsWith(prefix + "/") && uploads.exec(mirror.slice(prefix.length)))
    .find(Boolean);
  if (
    !match ||
    value !== mirror ||
    (siteId !== undefined && (!Number.isSafeInteger(siteId) || siteId < 1)) ||
    (match[1] &&
      (!Number.isSafeInteger(Number(match[1])) ||
        (siteId !== undefined && Number(match[1]) !== siteId)))
  )
    throw new CloudError("INVALID_WORDPRESS_ASSET_BASE");
  return mirror;
}

// Only these fields may travel to the CMS or the build output. Cloud responses
// can carry additional diagnostics, credentials or other private metadata.
export function publication(value, { scope, release, assetOrigin, allowLocalHttp }) {
  scopePath(scope);
  checkRelease(release);
  const origin = endpoint(assetOrigin, allowLocalHttp, "INVALID_ASSET_ORIGIN");
  if (new URL(origin).origin !== origin) throw new CloudError("INVALID_ASSET_ORIGIN");
  validateManifest(value, { site: scope.site, release, assetOrigin: origin });
  const { org, site, environment } = scope;
  const { hash, bytes, contentRevision, generation, publishedAt, cssUrl } = value;
  if (
    !managedSequence(contentRevision) ||
    typeof hash !== "string" ||
    bytes < 1 ||
    publishedAt < 0 ||
    cssUrl !== `${origin}/${org}/${site}/${environment}/${release}/${hash}.css`
  )
    throw new CloudError("INVALID_WORDPRESS_MANIFEST", 502);
  const clean = {
    version: 1,
    site,
    release,
    generation,
    publication: value.publication,
    publishedAt,
    contentRevision,
    bytes,
    hash,
    cssUrl,
  };
  for (const field of ["gzipBytes", "brotliBytes"]) {
    if (value[field] === undefined) continue;
    if (!Number.isSafeInteger(value[field]) || value[field] < 0)
      throw new CloudError("INVALID_WORDPRESS_MANIFEST", 502);
    clean[field] = value[field];
  }
  return clean;
}

export function confirmPublication(state, manifest) {
  if (
    state.revision !== manifest.contentRevision ||
    state.manifest?.publication > manifest.publication ||
    state.manifest?.generation > manifest.generation
  )
    throw new CloudError("WORDPRESS_PUBLICATION_SUPERSEDED", 409);
  if (!state.manifest || Object.keys(manifest).some((key) => manifest[key] !== state.manifest[key]))
    throw new CloudError("WORDPRESS_PUBLICATION_MISMATCH", 502);
  return state;
}

export function parseState(value, binding) {
  if (
    !managedSequence(value?.revision) ||
    value.ok === false ||
    value.error ||
    value.manifest === undefined
  )
    throw new CloudError("INVALID_WORDPRESS_DELIVERY", 502);
  const assetBase = validateAssetBase(value.assetBase, binding);
  if (binding.assetBase !== undefined && assetBase !== binding.assetBase)
    throw new CloudError("WORDPRESS_MIRROR_CHANGED", 409);
  return {
    revision: value.revision,
    manifest: value.manifest === null ? null : publication(value.manifest, binding),
    assetBase,
  };
}

// Deployment metadata can be stale or copied from a different environment.
// Revalidate every pointer before the server uses it to route asset requests.
export function validateFallback(value, options) {
  const { scope, release } = options;
  scopePath(scope);
  checkRelease(release);
  const { org, site, environment } = scope;
  if (
    value?.version !== 1 ||
    value.release !== release ||
    value.scope?.org !== org ||
    value.scope.site !== site ||
    value.scope.environment !== environment
  )
    throw new CloudError("INVALID_FALLBACK_SCOPE");
  const { revision, manifest, assetBase } = parseState(value, options);
  if (
    !manifest ||
    revision !== manifest.contentRevision ||
    value.href !== managedCssPath(release, manifest.hash)
  )
    throw new CloudError("INVALID_FALLBACK_MANIFEST");
  return {
    version: 1,
    scope: { org, site, environment },
    release,
    revision,
    assetBase,
    manifest,
    href: value.href,
  };
}

// Go directly to WordPress without changing a framework's page caching policy.
// Node's HTTP clients do not follow redirects.
function directRequest(url, { method, headers, body, signal }) {
  const request = url.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers, signal }, (res) =>
      resolve({ status: res.statusCode, body: res }),
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function createWordPressDelivery({
  scope,
  release,
  cmsUrl,
  assetOrigin,
  notificationSecret,
  siteId,
  assetBase,
  allowLocalHttp = false,
  fetch: fetcher = directRequest,
  readTimeoutMs = 4000,
  publishTimeoutMs = 13000,
}) {
  scopePath(scope);
  checkRelease(release);
  checkDuration(readTimeoutMs);
  checkDuration(publishTimeoutMs);
  if (typeof notificationSecret !== "string" || notificationSecret.length < 32)
    throw new CloudError("INVALID_NOTIFICATION_SECRET");
  if (siteId !== undefined && (!Number.isSafeInteger(siteId) || siteId < 1))
    throw new CloudError("INVALID_WORDPRESS_SITE_ID");
  const cms = endpoint(cmsUrl, allowLocalHttp, "INVALID_WORDPRESS_URL");
  const origin = endpoint(assetOrigin, allowLocalHttp, "INVALID_ASSET_ORIGIN");
  if (new URL(origin).origin !== origin) throw new CloudError("INVALID_ASSET_ORIGIN");
  const { org, site, environment } = scope;
  const binding = {
    scope: Object.freeze({ org, site, environment }),
    release,
    cmsUrl: cms,
    siteId,
    allowLocalHttp,
    assetOrigin: origin,
  };
  if (assetBase !== undefined) binding.assetBase = validateAssetBase(assetBase, binding);
  const token = createHmac("sha256", notificationSecret)
    .update("crosswind-wordpress-delivery-v1")
    .digest("hex");
  const url = `${cms}/wp-json/crosswind/catalog/delivery/${release}`;

  async function send({ manifest, page, signal }) {
    const target = page ? url + "/page" : url;
    const body = (manifest || page) && JSON.stringify(manifest ?? page);
    if (manifest && Buffer.byteLength(body) > 4096)
      throw new CloudError("WORDPRESS_PUBLICATION_TOO_LARGE");
    if (page && Buffer.byteLength(body) > 8192) throw new CloudError("WORDPRESS_PAGE_REQUEST_TOO_LARGE");
    const timeout = manifest ? publishTimeoutMs : readTimeoutMs;
    return withDeadline(timeout, signal, "WORDPRESS_DELIVERY_TIMEOUT", async (signal) => {
      let value;
      try {
        const response = await fetcher(target, {
          method: body ? "POST" : "GET",
          signal,
          body,
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          headers: {
            "X-Crosswind-Token": token,
            ...(body && {
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(body)),
            }),
          },
        });
        if (
          (response.status !== 200 && !(page && response.status === 404)) ||
          response.redirected ||
          (response.url && response.url !== target)
        ) {
          response.body?.destroy?.();
          await response.body?.cancel?.();
          throw new CloudError(
            "WORDPRESS_DELIVERY_FAILED",
            response.status === 200 ? 502 : response.status,
          );
        }
        const limit = page && response.status === 200 ? maxPublicPageBytes : maxResponseBytes;
        value = JSON.parse((await boundedBody(response, limit)).toString("utf8"));
        if (response.status === 404) {
          // Only an older WordPress installation may fall back to separate reads.
          // A missing page is an access decision, even on a warm cache hit.
          return value?.code === "rest_no_route" ? undefined : null;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof CloudError) throw error;
        throw new CloudError("WORDPRESS_DELIVERY_FAILED", 502);
      }
      if (page) {
        const delivery = parseState(value?.delivery, binding);
        if (
          value.ok === false ||
          value.error ||
          value.page?.visibility !== "public" ||
          "redirect" in value.page ||
          "notFound" in value.page ||
          value.page.styleRevision !== delivery.revision ||
          value.page.data == null ||
          typeof value.page.pageRevision !== "string" ||
          !value.page.pageRevision.trim()
        )
          throw new CloudError("INVALID_WORDPRESS_PAGE", 502);
        return { page: value.page, delivery };
      }
      return parseState(value, binding);
    });
  }

  return Object.freeze({
    ...binding,
    read: ({ signal } = {}) => send({ signal }),
    readPage: ({ route, locale, variants, signal }) => send({ page: { route, locale, variants }, signal }),
    async publish(value, { signal } = {}) {
      const manifest = publication(value, binding);
      return confirmPublication(await send({ manifest, signal }), manifest);
    },
  });
}
