const SHA256_HEX = /^[a-f0-9]{64}$/;

const nonempty = (value) => typeof value === "string" && value.length > 0;

function parseCssUrl(value, base) {
  if (!nonempty(value)) return undefined;
  try {
    const url = base ? new URL(value, base) : new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

/**
 * Verify a committed Crosswind stylesheet manifest before a DVA receiver flips a revision live.
 * Works with `@dva-sdk/publish` `Publications` in both `"snapshot"` and `"route"` pointer modes.
 * @param {(event: import("./dva.d.ts").PublicationIdentity) => Promise<import("./dva.d.ts").CrosswindManifest>} read
 * @param {(manifest: import("./dva.d.ts").CrosswindManifest) => Promise<boolean>} verify
 */
function verifiedStylesheet(read, verify) {
  if (typeof read !== "function") {
    throw new TypeError("crosswindAssets requires a manifest reader function.");
  }
  if (typeof verify !== "function") {
    throw new TypeError("crosswindAssets requires a manifest verifier function.");
  }
  return async (event) => {
    if (
      !event ||
      !nonempty(event.site) ||
      !nonempty(event.release) ||
      !nonempty(event.revision)
    ) {
      throw new Error(
        "Crosswind stylesheet is not ready for this publication.",
      );
    }
    // A reader may reuse and update its cached manifest while verification awaits I/O.
    const manifest = Object.freeze({ ...(await read(event)) });
    const url = parseCssUrl(manifest?.cssUrl);
    if (
      !url ||
      !nonempty(manifest.hash) ||
      !SHA256_HEX.test(manifest.hash) ||
      manifest.version !== 1 ||
      manifest.site !== event.site ||
      manifest.release !== event.release ||
      manifest.contentRevision !== event.revision ||
      !(await verify(manifest))
    ) {
      throw new Error(
        "Crosswind stylesheet is not ready for this publication.",
      );
    }
    return {
      manifest,
      assets: Object.freeze({
        css: Object.freeze({ url: manifest.cssUrl, hash: manifest.hash }),
      }),
    };
  };
}

export function crosswindAssets(read, verify) {
  const prepare = verifiedStylesheet(read, verify);
  return async (event) => (await prepare(event)).assets;
}

/**
 * Fetch a Crosswind stylesheet and confirm its SHA-256 content hash matches the manifest.
 * @param {import("./dva.d.ts").VerifyCrosswindStylesheetOptions} [options]
 */
export function verifyCrosswindStylesheet(options = {}) {
  const allowed = options.allowedOrigins
    ? new Set(
        Array.from(options.allowedOrigins, (origin) => new URL(origin).origin),
      )
    : undefined;
  const http = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  return async (manifest) => {
    const url = parseCssUrl(manifest?.cssUrl, options.baseUrl);
    if (!url || !nonempty(manifest.hash) || !SHA256_HEX.test(manifest.hash))
      return false;
    if (allowed && !allowed.has(url.origin)) return false;

    const response = await http(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      ...(options.headers ? { headers: options.headers } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await response.arrayBuffer(),
    );
    const hex = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return hex === manifest.hash;
  };
}

/**
 * Build a `Publications` `prepare(event)` adapter that verifies Crosswind CSS assets via
 * `crosswindAssets()` before committing either a whole-site snapshot or sparse per-route pointers.
 * @template T
 * @template [R=T]
 * @param {import("./dva.d.ts").PrepareCrosswindPublicationOptions<T, R>} options
 */
export function prepareCrosswindPublication(options) {
  const mode = options.mode ?? "snapshot";
  const verify =
    options.verify ??
    verifyCrosswindStylesheet({
      allowedOrigins: options.allowedOrigins,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
    });
  const prepareStylesheet = verifiedStylesheet(options.readManifest, verify);

  return async (event) => {
    if (
      mode === "route" &&
      (event.action === "unpublish" || event.action === "delete")
    ) {
      const tombstones = Object.create(null);
      for (const path of event.paths) tombstones[path] = null;
      return {
        site: event.site,
        release: event.release,
        revision: event.revision,
        data: undefined,
        routes: tombstones,
      };
    }

    const { assets, manifest } = await prepareStylesheet(event);
    const payload = await options.prepareData(event, assets, manifest);

    // Snapshot commits can include route updates too.
    const routes = payload.routes ? Object.create(null) : undefined;
    if (payload.routes) {
      for (const [path, entry] of Object.entries(payload.routes)) {
        if (entry === null) {
          routes[path] = null;
        } else {
          const css = entry.assets?.css;
          if (css && (css.url !== assets.css.url || css.hash !== assets.css.hash)) {
            throw new Error("Route CSS differs from the verified stylesheet.");
          }
          routes[path] = {
            ...entry,
            revision: entry.revision ?? event.revision,
            assets: { ...entry.assets, ...assets },
          };
        }
      }
    }

    return {
      site: event.site,
      release: event.release,
      revision: event.revision,
      data: payload.data,
      assets,
      ...(routes ? { routes } : {}),
    };
  };
}
