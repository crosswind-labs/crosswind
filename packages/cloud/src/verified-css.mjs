import { createHash } from "node:crypto";
import { boundedBody, CloudError, serviceUrl } from "./index.mjs";

// Match WordPress ManagedDelivery's MIME check, including quoted charsets.
const cssType = /^[ \t]*text\/css(?:[ \t]*;[ \t]*charset=(?:[\w.-]+|"[\w.-]+"))?[ \t]*$/i;

export function checkDuration(ms) {
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647)
    throw new CloudError("INVALID_DELIVERY_DURATION");
}

// Bound custom transports too. An injected fetch or manifest reader may ignore its signal.
export async function withDeadline(ms, signal, code, task) {
  checkDuration(ms);
  signal?.throwIfAborted();
  const controller = new AbortController();
  const deadline = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new CloudError(code, 504)), ms);
  let onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([stopped, task(deadline)]);
  } finally {
    clearTimeout(timer);
    deadline.removeEventListener("abort", onAbort);
  }
}

// The caller pins the exact upstream or mirror URL to its enrolled site.
export async function fetchVerifiedCss(
  url,
  hash,
  { fetch: fetcher = globalThis.fetch, signal, bytes, timeoutMs = 15000 } = {},
) {
  const maxBytes = 1024 * 1024;
  if (
    typeof hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    (bytes !== undefined && (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxBytes))
  )
    throw new CloudError("INVALID_CSS_ASSET");
  let href;
  try {
    href = serviceUrl(url);
  } catch {
    throw new CloudError("INVALID_CSS_URL");
  }
  return withDeadline(timeoutMs, signal, "CSS_DOWNLOAD_TIMEOUT", async (signal) => {
    try {
      const response = await fetcher(href, {
        signal,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      });
      if (
        response.status !== 200 ||
        response.redirected ||
        (response.url && response.url !== href) ||
        !cssType.test(response.headers.get("content-type") ?? "")
      ) {
        await response.body?.cancel();
        throw new CloudError("INVALID_CSS_RESPONSE", 502);
      }
      const css = await boundedBody(response, bytes ?? maxBytes);
      if (
        !css.length ||
        (bytes !== undefined && css.length !== bytes) ||
        createHash("sha256").update(css).digest("hex") !== hash
      )
        throw new CloudError("CSS_INTEGRITY_MISMATCH", 502);
      return css;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CloudError) throw error;
      throw new CloudError("CSS_DOWNLOAD_FAILED", 502);
    }
  });
}
