import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createPageLoader, PagePendingError, pageRetryResponse } from "../src/pages.mjs";

const scope = { org: "agency", site: "sample", environment: "production" };
const retain = { maxAgeMs: 60_000 };
const hash = "a".repeat(64);
const held = () => new Promise(() => {});
const access = { identity: "post:7", accessRevision: "public-1" };

function state(n = 1, fields = {}) {
  return {
    revision: `managed-${n}`,
    assetBase: "https://cms.example/app/uploads/crosswind-managed",
    manifest: {
      version: 1,
      site: scope.site,
      release: "app",
      hash,
      cssUrl: `https://assets.example/agency/sample/production/app/${hash}.css`,
      publication: n,
      generation: 1,
      publishedAt: 100,
      contentRevision: `managed-${n}`,
      bytes: 120,
      gzipBytes: 80,
      ...fields,
    },
  };
}

function page(n = 1, fields = {}) {
  return {
    data: { title: `Title ${n}` },
    pageRevision: `page-${n}`,
    styleRevision: `managed-${n}`,
    visibility: "public",
    cache: access,
    ...fields,
  };
}

const request = (value, options) => ({ route: "/about", load: () => value, ...options });
const reader = (read) => ({ scope, release: "app", read });
const loader = (read, options) => createPageLoader({ delivery: reader(read), ...options });

test("fresh reads surround page loading and preserve title changes with the same asset", async () => {
  const source = state();
  const calls = [];
  const loadPage = loader(
    ({ signal }) => {
      assert.ok(signal instanceof AbortSignal);
      calls.push("delivery");
      return source;
    },
    { retain },
  );
  const first = await loadPage({
    route: "/about",
    load({ signal }) {
      assert.ok(signal instanceof AbortSignal);
      calls.push("page");
      return page();
    },
  });
  assert.deepEqual(calls, ["delivery", "page", "delivery"]);
  assert.equal(first.href, `/crosswind-assets/app/${hash}.css`);
  assert.equal(first.manifest.cssUrl, first.href);
  assert.match(source.manifest.cssUrl, /^https:/);
  const changed = await loadPage(request(page(2, { styleRevision: "managed-1" })));
  assert.equal(changed.data.title, "Title 2");
  assert.equal(changed.pageRevision, "page-2");
  assert.equal(changed.href, first.href);
  assert.equal(changed.retained, false);
  Object.assign(source, state(3));
  const sameBytes = await loadPage(request(page(3)));
  assert.equal(sameBytes.href, first.href);
  assert.equal(sameBytes.manifest.contentRevision, "managed-3");
});

test("cold reads wait only for the pinned revision and never combine different snapshots", async () => {
  const pending = { ...state(2), manifest: state(1).manifest };
  let calls = 0;
  const loadPage = loader(() => (++calls < 3 ? pending : state(2)), { pollMs: 1 });
  const pair = await loadPage(request(page(2)));
  assert.equal(calls, 3);
  assert.equal(pair.styleRevision, "managed-2");
  assert.equal(pair.manifest.publication, 2);

  for (const after of [
    state(3),
    state(2, { release: "other" }),
    state(2, { site: "other" }),
    state(2, { hash: "b".repeat(64), publication: 3 }),
    state(2, { publication: 1 }),
    state(2, { generation: 0 }),
    { ...state(2), assetBase: "https://other.example" },
  ]) {
    const reads = [state(2), after];
    await assert.rejects(loader(() => reads.shift())(request(page(2))), PagePendingError);
  }
  await assert.rejects(loader(() => state(2))(request(page(1))), PagePendingError);
});

test("the publication and page deadline bounds readers that ignore their signal", async () => {
  for (const stuck of ["initial", "load", "after", "poll"]) {
    let reads = 0,
      loaded = false;
    const read = () => {
      reads++;
      if (stuck === "initial" || (stuck === "after" && reads > 1)) return held();
      return stuck === "poll" ? { ...state(), manifest: null } : state();
    };
    const loadPage = loader(read, { waitMs: 80, pollMs: 5 });
    const start = performance.now();
    await assert.rejects(
      loadPage({
        route: "/",
        load() {
          loaded = true;
          return stuck === "load" ? held() : page();
        },
      }),
      { code: "CW_PAGE_PENDING", status: 503 },
    );
    assert.equal(loaded, true);
    assert.ok(performance.now() - start < 1_000);
  }
});

test("external cancellation aborts pending delivery or page work without a retained response", async () => {
  for (const stage of ["delivery", "load"]) {
    const started = Promise.withResolvers();
    const ac = new AbortController();
    let warm = false;
    function stalled({ signal }) {
      started.resolve(signal);
      return held();
    }
    const loadPage = loader((ctx) => (warm && stage === "delivery" ? stalled(ctx) : state()), {
      retain,
    });
    await loadPage(request(page()));
    warm = true;
    const pending = loadPage(request(page(), { signal: ac.signal, load: stalled }));
    const childSignal = await started.promise;
    const reason = new Error("request closed");
    ac.abort(reason);
    await assert.rejects(pending, (error) => error === reason);
    assert.equal(childSignal.aborted, true);
  }
});

test("retention needs both opt-ins, preserves old HTML and URL together, and isolates request objects", async () => {
  let current = state();
  const loadPage = loader(() => current, { retain });
  const first = await loadPage(request(page()));
  first.data.title = "mutated";
  first.manifest.hash = "corrupted";
  current = { ...state(3), manifest: state(1).manifest };
  const retained = await loadPage(request(page(3)));
  assert.equal(retained.retained, true);
  assert.equal(retained.data.title, "Title 1");
  assert.equal(retained.pageRevision, "page-1");
  assert.equal(retained.styleRevision, retained.manifest.contentRevision);
  assert.equal(retained.manifest.hash, hash);
  assert.equal(retained.href, first.href);
  assert.ok(retained.ageMs >= 0);
  retained.data.title = "mutated again";
  assert.equal((await loadPage(request(page(3)))).data.title, "Title 1");

  current = state(3, { hash: "b".repeat(64) });
  const next = await loadPage(request(page(3)));
  assert.equal(next.retained, false);
  assert.notEqual(next.href, retained.href);
  current = state(2);
  const late = await loadPage(request(page(3)));
  assert.equal(late.retained, true);
  assert.equal(late.href, next.href);

  for (const [options, sample] of [
    [{}, page()],
    [{ retain }, page(1, { cache: undefined })],
  ]) {
    let down = false;
    const cold = loader(() => (down ? Promise.reject(new Error("offline")) : state()), options);
    await cold(request(sample));
    down = true;
    await assert.rejects(cold(request(page(2))), PagePendingError);
  }
});

test("current visibility is mandatory even when the delivery reader is unavailable", async () => {
  const redirect = { redirect: { destination: "/elsewhere", permanent: false } };
  const signal = new Error("framework redirect");
  for (const result of [
    null,
    { notFound: true },
    redirect,
    signal,
    undefined,
    {},
    { data: null },
    page(2, { visibility: "private" }),
    page(2, { visibility: "restricted" }),
    page(2, { cache: undefined }),
    page(2, { cache: { ...access, accessRevision: "changed" } }),
    page(2, { cache: { ...access, identity: "replacement" } }),
  ]) {
    let down = false;
    const loadPage = loader(
      () => {
        if (down) throw new Error("private delivery details");
        return state();
      },
      { retain },
    );
    await loadPage(request(page()));
    await loadPage(request(page(), { route: "/alias" }));
    down = true;
    if (result === signal) {
      await assert.rejects(
        loadPage({
          route: "/about",
          load() {
            throw signal;
          },
        }),
        (error) => error === signal,
      );
    } else if (result === null || result?.notFound || result?.redirect) {
      assert.equal(await loadPage(request(result)), result);
    } else {
      await assert.rejects(
        loadPage(request(result)),
        result?.pageRevision ? PagePendingError : TypeError,
      );
    }
    await assert.rejects(loadPage(request(page())), PagePendingError);
    await assert.rejects(loadPage(request(page(), { route: "/alias" })), PagePendingError);
  }
});

test("an edit during a warm page read requires another access decision", async () => {
  let value = state();
  const loadPage = loader(() => value, { retain });
  await loadPage(request(page()));
  await assert.rejects(
    loadPage({
      route: "/about",
      load() {
        value = { ...state(2), manifest: null };
        return page();
      },
    }),
    PagePendingError,
  );
  assert.equal(await loadPage(request(null)), null);
  value = null;
  await assert.rejects(loadPage(request(page(2))), PagePendingError);
});

test("scope, release, locale, query and render variants keep independent pairs", async () => {
  let down = false;
  const delivery = reader(() => {
    if (down) throw new Error("unavailable");
    return state();
  });
  const loadPage = createPageLoader({ delivery, retain });
  const key = { route: "/about?a=1", locale: "fr", variants: { audience: "all", theme: "dark" } };
  await loadPage(request(page(), key));
  down = true;
  const same = await loadPage(
    request(page(2), { ...key, variants: { theme: "dark", audience: "all" } }),
  );
  assert.equal(same.retained, true);
  for (const override of [
    { route: "/about?a=2" },
    { route: "/other?a=1" },
    { locale: "en" },
    { variants: { theme: "light", audience: "all" } },
    { variants: {} },
  ])
    await assert.rejects(loadPage(request(page(2), { ...key, ...override })), PagePendingError);
  for (const other of [{ release: "other" }, { scope: { ...scope, environment: "preview" } }]) {
    const isolated = createPageLoader({ delivery: { ...delivery, ...other }, retain });
    await assert.rejects(isolated(request(page(2), key)), PagePendingError);
  }
});

test("expired, oversized and evicted pairs cannot be reused during an outage", async () => {
  for (const policy of [
    { maxAgeMs: 1 },
    { ...retain, maxBytes: 1 },
    { ...retain, maxEntries: 1 },
  ]) {
    let down = false;
    const loadPage = loader(() => (down ? null : state()), { retain: policy });
    await loadPage(request(page()));
    if (policy.maxEntries) await loadPage(request(page(), { route: "/different" }));
    if (policy.maxAgeMs === 1) await delay(10);
    down = true;
    await assert.rejects(loadPage(request(page(2))), PagePendingError);
  }
});

test("simultaneous identical requests succeed, while a late writer cannot restore an older title", async () => {
  let down = false;
  const loadPage = loader(() => (down ? null : state()), { retain });
  const results = await Promise.all(Array.from({ length: 16 }, () => loadPage(request(page()))));
  assert.ok(results.every((pair) => !pair.retained && pair.data.title === "Title 1"));
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const slow = loadPage({
    route: "/about",
    load() {
      started.resolve();
      return finish.promise;
    },
  });
  await started.promise;
  await loadPage(request(page(2, { styleRevision: "managed-1" })));
  finish.resolve(page());
  await assert.rejects(slow, PagePendingError);
  down = true;
  const retained = await loadPage(request(page(3)));
  assert.equal(retained.data.title, "Title 2");
});

test("a late manifest read cannot restore a public page after access was revoked", async () => {
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let reads = 0;
  const loadPage = loader(
    () => {
      if (++reads === 4) {
        started.resolve();
        return finish.promise;
      }
      return reads > 4 ? null : state();
    },
    { retain },
  );
  await loadPage(request(page()));
  const late = loadPage(request(page()));
  await started.promise;
  await assert.rejects(loadPage(request(page(2, { visibility: "private" }))), PagePendingError);
  finish.resolve(state());
  await assert.rejects(late, PagePendingError);
  await assert.rejects(loadPage(request(page(3))), PagePendingError);
});

test("the retry response is a self-contained, non-cacheable 503", async () => {
  const response = pageRetryResponse();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "5");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("content-type"), /^text\/html/);
  const text = await response.text();
  assert.match(text, /<style>/);
  assert.doesNotMatch(text, /<script|https?:|token|manifest/i);
});

test("one WordPress request reads both the current public page and its verified stylesheet", async () => {
  const calls = [];
  const context = { route: "/about", locale: "fr", variants: { theme: "night" } };
  const delivery = {
    ...reader(() => calls.push("extra delivery read")),
    readPage({ signal, ...input }) {
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(input, context);
      calls.push("paired");
      return { page: page(), delivery: state() };
    },
  };
  const loadPage = createPageLoader({ delivery, retain });
  const result = await loadPage({ ...context, wordpress: true, load: () => calls.push("extra page read") });
  assert.deepEqual(calls, ["paired"]);
  assert.equal(result.retained, false);
  assert.equal(result.styleRevision, "managed-1");
  assert.equal(result.href, "/crosswind-assets/app/" + hash + ".css");
});

test("an older WordPress adapter still checks delivery on both sides of the page read", async () => {
  const calls = [];
  const loadPage = createPageLoader({
    delivery: {
      ...reader(() => {
        calls.push("delivery");
        return state();
      }),
      readPage() {
        calls.push("unsupported");
        return undefined;
      },
    },
  });
  const result = await loadPage({
    route: "/about",
    wordpress: true,
    load() {
      calls.push("page");
      return page();
    },
  });
  assert.deepEqual(calls, ["unsupported", "delivery", "page", "delivery"]);
  assert.equal(result.retained, false);
});

test("combined page reads poll for missing CSS and invalidate retention after denied access", async () => {
  let result = { page: page(), delivery: { ...state(), manifest: null } };
  let polls = 0;
  const loadPage = createPageLoader({
    delivery: {
      ...reader(() => {
        polls++;
        return state();
      }),
      readPage: () => result,
    },
    retain,
    pollMs: 1,
  });
  let fallback = 0;
  const load = () =>
    loadPage({ route: "/about", wordpress: true, load: () => ++fallback });
  assert.equal((await load()).retained, false);
  assert.equal(polls, 1);
  const pending = { page: page(2), delivery: { ...state(2), manifest: state().manifest } };
  result = pending;
  assert.equal((await load()).retained, true);
  assert.equal(polls, 1);
  result = null;
  assert.equal(await load(), null);
  result = pending;
  await assert.rejects(load(), PagePendingError);
  assert.equal(fallback, 0);
});

test("invalid or regressing combined responses never authorize a retained page", async () => {
  for (const bad of [
    { page: page(2), delivery: state() },
    { page: page(), delivery: state() },
    { page: page(2, { visibility: "private" }), delivery: state(2) },
    { page: page(2), delivery: state(2, { release: "other" }) },
    new Error("reader unavailable"),
  ]) {
    let result = { page: page(2), delivery: state(2) };
    const loadPage = createPageLoader({
      delivery: {
        ...reader(() => state(2)),
        readPage() {
          if (result instanceof Error) throw result;
          return result;
        },
      },
      retain,
    });
    const load = () => loadPage(request(page(2), { wordpress: true }));
    assert.equal((await load()).retained, false);
    result = bad;
    await assert.rejects(load(), PagePendingError);
  }
});

test("the public page fallback cannot expose a private older projection", async () => {
  const delivery = { ...reader(() => state()), readPage: () => undefined };
  const loadPage = createPageLoader({ delivery, retain });
  const current = await loadPage(request(page(), { wordpress: true }));
  assert.equal(current.retained, false);
  for (const visibility of ["private", "restricted"]) {
    const data = page(1, { visibility, data: { title: "Private" } });
    assert.equal(await loadPage(request(data, { wordpress: true })), null);
    // The separate loader can still render private data authorized by the application.
    assert.equal((await loadPage(request(data))).data.title, "Private");
  }
});
