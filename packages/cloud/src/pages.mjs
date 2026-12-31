import { setTimeout as sleep } from "node:timers/promises";
import { deserialize, serialize } from "node:v8";
import { scopePath } from "./index.mjs";
import { checkDuration, withDeadline } from "./verified-css.mjs";
import { managedCssPath, managedSequence as sequence } from "./wordpress.mjs";

export class PagePendingError extends Error {
  constructor() {
    super("A matching page and stylesheet are not available yet.");
    this.name = "PagePendingError";
    this.code = "CW_PAGE_PENDING";
    this.status = 503;
  }
}

export function pageRetryResponse() {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page temporarily unavailable</title>
<style>body{margin:16vh auto;padding:0 1.5rem;max-width:34rem;color:#192d2b;background:#f8faf9;font:1.125rem/1.5 system-ui}h1{font-size:1.65rem}a{color:#135655}</style>
<main><h1>This page is updating</h1><p>Please try again in a few seconds.</p><a href="">Reload this page</a></main></html>`,
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Retry-After": "5",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const positive = (value) => Number.isSafeInteger(value) && value > 0;

function pageKey(scope, release, { route, locale, variants = {} }) {
  if (
    !nonempty(route) ||
    !route.startsWith("/") ||
    /^\/\/|[#\\\r\n]/.test(route) ||
    (locale !== undefined && !nonempty(locale)) ||
    !variants ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(variants))
  )
    throw new TypeError("Provide a route path, optional locale and string variants.");
  const fields = Object.keys(variants)
    .sort()
    .map((name) => {
      const value = variants[name];
      if (!nonempty(name) || typeof value !== "string")
        throw new TypeError("Invalid page variant.");
      return [name, value];
    });
  return JSON.stringify([scope, release, route, locale, fields]);
}

function control(value) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || "data" in value) return false;
  if (value.notFound === true && !("redirect" in value)) return true;
  return (
    !("notFound" in value) && (nonempty(value.redirect) || nonempty(value.redirect?.destination))
  );
}

function checkPage(page) {
  if (
    !page ||
    page.data == null ||
    !nonempty(page.pageRevision) ||
    !sequence(page.styleRevision) ||
    !["public", "private", "restricted"].includes(page.visibility) ||
    "notFound" in page ||
    "redirect" in page ||
    (page.cache !== undefined &&
      (!nonempty(page.cache?.identity) || !nonempty(page.cache?.accessRevision)))
  )
    throw new TypeError(
      "Return page data, visibility, pageRevision and the required managed styleRevision.",
    );
}

// No application objects are shared across requests. Bound both the number of
// retained pages and the total size of their serialized data and cache keys.
function retention({ maxAgeMs, maxEntries = 64, maxBytes = 4 * 1024 * 1024 }, active) {
  if (![maxAgeMs, maxEntries, maxBytes].every(positive))
    throw new TypeError("Page retention needs positive maxAgeMs, maxEntries and maxBytes.");
  const pairs = new Map();
  let total = 0;
  function remove(key) {
    const old = pairs.get(key);
    if (old) {
      total -= old.size;
      pairs.delete(key);
    }
  }
  function revoke(key, other) {
    remove(other);
    if (other !== key) {
      const slot = active.get(other);
      if (slot) slot.revoked = slot.started;
    }
  }
  return {
    invalidate(key, identity) {
      const previous = pairs.get(key)?.identity;
      for (const [other, item] of pairs)
        if (other === key || item.identity === previous || item.identity === identity)
          revoke(key, other);
    },
    eligible(key, page) {
      if (page.visibility !== "public" || !page.cache) {
        this.invalidate(key, page.cache?.identity);
        return false;
      }
      const { identity, accessRevision } = page.cache;
      if (pairs.has(key) && pairs.get(key).identity !== identity) this.invalidate(key);
      for (const [other, item] of pairs)
        if (item.identity === identity && item.accessRevision !== accessRevision)
          revoke(key, other);
      return true;
    },
    save(key, { identity, accessRevision }, pair) {
      remove(key);
      let bytes;
      try {
        bytes = serialize(pair);
      } catch {
        // A fresh response can still render data that cannot be copied safely.
        return;
      }
      const size =
        bytes.length +
        Buffer.byteLength(key) +
        Buffer.byteLength(identity) +
        Buffer.byteLength(accessRevision);
      if (size > maxBytes) return;
      while (pairs.size >= maxEntries || total + size > maxBytes) remove(pairs.keys().next().value);
      pairs.set(key, { identity, accessRevision, at: performance.now(), size, bytes });
      total += size;
    },
    get(key, { identity, accessRevision }) {
      const item = pairs.get(key);
      if (!item || item.identity !== identity || item.accessRevision !== accessRevision) return;
      const ageMs = Math.floor(performance.now() - item.at);
      if (ageMs >= maxAgeMs) return remove(key);
      return { ...deserialize(item.bytes), retained: true, ageMs };
    },
  };
}

export function createPageLoader({ delivery, waitMs = 1000, pollMs = 50, retain }) {
  const { release, scope } = delivery;
  const binding = scopePath(scope);
  const site = scope.site;
  if (
    typeof delivery.read !== "function" ||
    typeof release !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(release)
  )
    throw new TypeError("Provide a release-scoped WordPress delivery reader.");
  checkDuration(waitMs);
  checkDuration(pollMs);
  const active = new Map();
  const cache = retain === undefined ? undefined : retention(retain, active);
  let latestSequence = 0;
  let latestManifest;

  // The transport verifies the mirror and manifest. Reject regressing reads
  // across concurrent requests, even when an older publication has valid bytes.
  function observe({ revision, manifest, assetBase }) {
    const number = sequence(revision);
    if (!number || number < latestSequence || !nonempty(assetBase)) return;
    if (manifest !== null) {
      if (
        manifest?.site !== site ||
        manifest.release !== release ||
        !positive(manifest.publication) ||
        !positive(manifest.generation) ||
        !sequence(manifest.contentRevision) ||
        sequence(manifest.contentRevision) > number
      )
        return;
      managedCssPath(release, manifest.hash);
      const last = latestManifest;
      if (
        last &&
        (manifest.publication < last.publication ||
          manifest.generation < last.generation ||
          (manifest.publication === last.publication &&
            (manifest.hash !== last.hash ||
              manifest.contentRevision !== last.contentRevision ||
              manifest.generation !== last.generation)))
      )
        return;
      latestManifest = { ...manifest };
    }
    latestSequence = number;
    return { revision, manifest: manifest && { ...manifest }, assetBase };
  }

  return async function loadPage(request) {
    const { load, signal } = request;
    signal?.throwIfAborted();
    if (scopePath(delivery.scope) !== binding || delivery.release !== release)
      throw new TypeError("Create a new page loader when the delivery scope or release changes.");
    const key = pageKey(binding, release, request);
    const end = performance.now() + waitMs;
    const remaining = () => Math.ceil(end - performance.now());
    // A page revision is opaque. A slower request must not overwrite a later
    // access decision or a newer title that happens to use the same CSS.
    const slot = active.get(key) ?? { started: 0, pending: 0, observed: 0, revoked: 0 };
    const turn = ++slot.started;
    slot.pending++;
    active.set(key, slot);

    function invalidate() {
      if (turn >= slot.observed) {
        slot.observed = turn;
        slot.stamp = undefined;
      }
      cache?.invalidate(key);
    }

    async function read(ms) {
      if (ms < 1) return;
      try {
        const value = await withDeadline(ms, signal, "CW_PAGE_TIMEOUT", (signal) =>
          delivery.read({ signal }),
        );
        signal?.throwIfAborted();
        if (remaining() > 0) return observe(value);
      } catch {
        signal?.throwIfAborted();
      }
    }

    try {
      let before, page, loading, paired;
      try {
        if (request.wordpress === true && typeof delivery.readPage === "function") {
          const { route, locale, variants } = request;
          const budget = remaining();
          if (budget <= 0) throw new PagePendingError();
          try {
            paired = await withDeadline(budget, signal, "CW_PAGE_TIMEOUT", (signal) =>
              delivery.readPage({ route, locale, variants, signal }),
            );
          } catch {
            signal?.throwIfAborted();
            throw new PagePendingError();
          }
          if (paired === null) {
            invalidate();
            return null;
          }
        }
        if (paired !== undefined) {
          // WordPress has already checked the sequence on both sides of its
          // public page read. Only poll again when a cold page needs newer CSS.
          page = paired.page;
          before = observe(paired.delivery);
          if (!before || page?.visibility !== "public" || before.revision !== page.styleRevision)
            throw new PagePendingError();
        } else {
          // Reserve time for a new access decision even on an older adapter.
          before = await read(Math.ceil(remaining() / 2));
          const budget = remaining();
          if (budget <= 0) throw new PagePendingError();
          page = await withDeadline(budget, signal, "CW_PAGE_TIMEOUT", (activeSignal) => {
            loading = activeSignal;
            return load({ signal: activeSignal });
          });
        }
        signal?.throwIfAborted();
        if (control(page)) {
          invalidate();
          return page;
        }
        checkPage(page);
        if (request.wordpress === true && page.visibility !== "public") {
          // The compatibility reader must enforce the public route's access
          // contract even if an older adapter can load authorized private data.
          invalidate();
          return null;
        }
      } catch (error) {
        invalidate();
        signal?.throwIfAborted();
        if (loading?.aborted) throw new PagePendingError();
        throw error;
      }
      const stamp = JSON.stringify([
        page.pageRevision,
        page.styleRevision,
        page.visibility,
        page.cache?.identity,
        page.cache?.accessRevision,
      ]);
      const current = () => turn > slot.revoked && slot.stamp === stamp;
      if (turn <= slot.revoked || (turn < slot.observed && !current()))
        throw new PagePendingError();
      slot.observed = Math.max(turn, slot.observed);
      slot.stamp = stamp;
      const eligible = cache?.eligible(key, page);
      const retained = () => eligible && current() && cache.get(key, page.cache);
      if (before?.revision === page.styleRevision) {
        let first = paired ? before : undefined;
        while (remaining() > 0) {
          const state = first ?? (await read(remaining()));
          first = undefined;
          signal?.throwIfAborted();
          if (!state) break;
          // A save during this read may have revoked access. Only a new page
          // read can authorize reuse against that changed CMS snapshot.
          if (state.revision !== before.revision || state.assetBase !== before.assetBase)
            throw new PagePendingError();
          const manifest = state.manifest;
          if (manifest?.contentRevision === page.styleRevision) {
            if (
              before.manifest?.contentRevision === before.revision &&
              before.manifest.hash !== manifest.hash
            )
              break;
            if (!current()) throw new PagePendingError();
            const href = managedCssPath(release, manifest.hash);
            const pair = {
              data: page.data,
              manifest: { ...manifest, cssUrl: href },
              href,
              pageRevision: page.pageRevision,
              styleRevision: page.styleRevision,
              retained: false,
              ageMs: 0,
            };
            if (eligible && turn === slot.observed) cache.save(key, page.cache, pair);
            return pair;
          }
          const prior = retained();
          if (prior) return prior;
          if (remaining() <= pollMs) break;
          await sleep(pollMs, undefined, { signal });
        }
      }
      signal?.throwIfAborted();
      const prior = retained();
      if (prior) return prior;
      throw new PagePendingError();
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      if (!--slot.pending) active.delete(key);
    }
  };
}
