import "server-only";
import { revalidatePath, revalidateTag } from "next/cache.js";
import { createHash } from "node:crypto";
import { createTransport } from "@crosswindcss/cloud/frontend";

/** Explicit server configuration. This adapter never reads or changes application files. */
export function createCrosswind({
  manifestTimeoutMs,
  beforeRevalidate,
  paths = [{ path: "/", type: "layout" }],
  ...config
}) {
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.some(
      (p) =>
        !p ||
        typeof p.path !== "string" ||
        !p.path.startsWith("/") ||
        !["page", "layout"].includes(p.type),
    )
  )
    throw new Error("Invalid Crosswind revalidation paths.");
  const { apiUrl, cmsUrl, catalogUrl, scope, release } = config;
  const tag = `crosswind:${createHash("sha256")
    .update(JSON.stringify([apiUrl ?? cmsUrl ?? catalogUrl, scope, release]))
    .digest("hex")}`;
  const { readManifest } = createTransport({
    ...config,
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        ...(manifestTimeoutMs === undefined
          ? {}
          : {
              signal: AbortSignal.any([
                options.signal,
                AbortSignal.timeout(manifestTimeoutMs),
              ]),
            }),
        cache: "force-cache",
        next: { revalidate: 300, tags: [tag] },
      }),
  });
  // The receiver must confirm the publication independently of the rendering cache.
  const { receive: POST } = createTransport({
    ...config,
    revalidate: async (manifest) => {
      await beforeRevalidate?.(manifest);
      revalidateTag(tag, { expire: 0 });
      for (const item of paths) revalidatePath(item.path, item.type);
    },
  });
  return { readManifest, POST };
}
