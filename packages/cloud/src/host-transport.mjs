import { parseLocalManifest } from "@crosswindcss/protocol";
import { verifyWebhook } from "@crosswindcss/protocol/webhook";
import { boundedBody, CloudError, serviceUrl } from "./index.mjs";
import { managedSequence, publication } from "./wordpress.mjs";
import { withDeadline } from "./verified-css.mjs";

// A catalog manifest can include every selected entry. Give it the same
// response budget as the managed API while keeping signed notices small.
const manifestLimit = 2 * 1024 * 1024;
const eventLimit = 2_048;

function reply(status, error) {
  return new Response(JSON.stringify(error ? { ok: false, error } : { ok: true }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function endpoint(value, allowLocalHttp) {
  const url = serviceUrl(value);
  if (!url.startsWith("https://") && allowLocalHttp !== true)
    throw new CloudError("HTTPS_SERVICE_URL_REQUIRED");
  return url;
}

// The paired WordPress adapter needs ordering fields. A Host manifest carries
// the sequence in its revision and the publication timestamp in builtAt.
function pairedManifest(manifest, options) {
  const generation = managedSequence(manifest.contentRevision);
  const publishedAt = Date.parse(manifest.builtAt);
  if (!generation || !Number.isSafeInteger(publishedAt) || publishedAt < 1)
    throw new CloudError("INVALID_HOST_PUBLICATION", 502);
  return publication({ ...manifest, generation, publishedAt, publication: publishedAt }, options);
}

export function hostTransport(options) {
  const {
    scope,
    release,
    cmsUrl,
    catalogUrl,
    catalogToken,
    assetOrigin,
    allowLocalHttp,
    fetch: fetcher = globalThis.fetch,
    revalidate = () => {},
  } = options;
  if (
    options.apiUrl !== undefined ||
    options.readToken !== undefined ||
    options.previousNotificationSecret !== undefined ||
    Boolean(cmsUrl) === Boolean(catalogUrl) ||
    typeof catalogToken !== "string" ||
    catalogToken.length < 32 ||
    /[\r\n]/.test(catalogToken)
  )
    throw new TypeError(
      "Host needs one cmsUrl or catalogUrl and its own catalogToken. Remove Cloud credentials.",
    );
  const origin = new URL(endpoint(assetOrigin, allowLocalHttp)).origin;
  const base = cmsUrl
    ? endpoint(cmsUrl, allowLocalHttp) + "/wp-json/crosswind/catalog"
    : endpoint(catalogUrl, allowLocalHttp);
  const url = base + "/manifest?release=" + encodeURIComponent(release);

  async function readManifest({ signal } = {}) {
    return withDeadline(4000, signal, "HOST_MANIFEST_TIMEOUT", async (signal) => {
      const response = await fetcher(url, {
        signal,
        cache: "no-store",
        redirect: "error",
        credentials: "omit",
        headers: { "X-Crosswind-Token": catalogToken },
      });
      if (
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== url)
      ) {
        await response.body?.cancel();
        throw new CloudError(
          "HOST_MANIFEST_UNAVAILABLE",
          response.status === 200 ? 502 : response.status,
        );
      }
      const body = await boundedBody(response, manifestLimit);
      let manifest;
      try {
        manifest = parseLocalManifest(JSON.parse(body.toString("utf8")), {
          site: scope.site,
          release,
        });
      } catch {
        throw new CloudError("INVALID_HOST_MANIFEST", 502);
      }
      if (manifest.bytes > 1024 * 1024 || new URL(manifest.cssUrl).origin !== origin)
        throw new CloudError("INVALID_HOST_MANIFEST", 502);
      return cmsUrl ? pairedManifest(manifest, options) : manifest;
    });
  }

  async function receive(request) {
    if (request.method !== "POST")
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    if (Number(request.headers.get("content-length")) > eventLimit)
      return reply(413, "Payload too large");
    let body;
    try {
      body = await boundedBody(request, eventLimit);
    } catch {
      return reply(413, "Payload too large");
    }
    if (
      !verifyWebhook({
        body,
        secret: catalogToken,
        timestamp: request.headers.get("x-class-catalog-timestamp"),
        signature: request.headers.get("x-class-catalog-signature"),
      })
    )
      return reply(401, "Invalid Host signature");
    let event;
    try {
      event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      return reply(400, "Invalid Host notification");
    }
    if (
      event?.version !== 1 ||
      typeof event.hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(event.hash) ||
      event.event !== undefined ||
      event.scope !== undefined ||
      event.manifest !== undefined
    )
      return reply(400, "Invalid Host notification");
    if (event.site !== scope.site) return reply(409, "CSS site mismatch");
    if (event.release !== release) return reply(409, "CSS release mismatch");
    try {
      const current = await readManifest({ signal: request.signal });
      if (
        current.hash !== event.hash ||
        (event.contentRevision !== undefined && current.contentRevision !== event.contentRevision)
      )
        return reply(409, "CSS publication mismatch");
      await revalidate(current);
      return reply(200);
    } catch {
      return reply(503, "Host manifest or revalidation unavailable");
    }
  }
  return { readManifest, receive };
}
