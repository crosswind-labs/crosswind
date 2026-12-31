import { createHash } from "node:crypto";

// The public URL is a separate delivery path from the disk's write endpoint.
export async function verifyPublicCss(manifest, storage, fetcher, signal) {
  const url = new URL(manifest.cssUrl);
  if (
    !storage?.url ||
    url.origin !== new URL(storage.url).origin ||
    url.username ||
    url.password ||
    !["https:", "http:"].includes(url.protocol)
  ) {
    throw new TypeError(
      "The stylesheet URL does not match the configured storage origin.",
    );
  }
  const response = await fetcher(manifest.cssUrl, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    // A new immutable object may take a moment to reach the public edge.
    throw Object.assign(
      new Error(`Published CSS returned HTTP ${response.status}.`),
      {
        retryable:
          response.status >= 500 ||
          [404, 408, 425, 429].includes(response.status),
      },
    );
  }
  if (
    response.redirected ||
    (response.url && response.url !== url.href) ||
    !/^text\/css(?:\s*;|$)/i.test(
      response.headers.get("content-type")?.trim() ?? "",
    )
  ) {
    await response.body?.cancel();
    throw new TypeError(
      "The CSS delivery URL did not return a CSS content type.",
    );
  }
  const hash = createHash("sha256");
  let received = 0;
  for await (const chunk of response.body ?? []) {
    received += chunk.byteLength;
    if (received > manifest.bytes) break;
    hash.update(chunk);
  }
  if (received !== manifest.bytes || hash.digest("hex") !== manifest.hash)
    throw new Error("Delivered CSS does not match the published manifest.");
}
