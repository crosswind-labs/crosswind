import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readSnapshot } from "../packages/cms/src/index.mjs";
import { createSelector } from "../packages/cms/src/selector.cjs";
import { contentful } from "../packages/contentful/src/index.mjs";
import { payload } from "../packages/payload/src/index.mjs";
import { sanity } from "../packages/sanity/src/index.mjs";
import { storyblok } from "../packages/storyblok/src/index.mjs";
import { strapi } from "../packages/strapi/src/index.mjs";

// Only non-secret adapter options may come from the external fixture.
const providers = new Map([
  [
    "contentful",
    [contentful, "accessToken", ["space", "environment", "types", "locale", "include", "region"]],
  ],
  ["payload", [payload, "authorization", ["apiUrl", "collections", "locale", "depth"]]],
  ["sanity", [sanity, "token", ["projectId", "dataset", "types"]]],
  ["storyblok", [storyblok, "accessToken", ["region", "startsWith", "language"]]],
  ["strapi", [strapi, "token", ["apiUrl", "collections", "locale", "populate"]]],
]);

const names = (values) =>
  Array.isArray(values) &&
  values.length > 0 &&
  new Set(values).size === values.length &&
  values.every((value) => typeof value === "string" && value.trim());
const only = (object, keys) =>
  object &&
  typeof object === "object" &&
  !Array.isArray(object) &&
  Object.keys(object).every((key) => keys.includes(key));

export async function verifyProvider(
  file,
  { token = process.env.CROSSWIND_PROVIDER_TOKEN, fetch = globalThis.fetch } = {},
) {
  let problem =
    "Supply a private JSON fixture outside this repository and CROSSWIND_PROVIDER_TOKEN.";
  try {
    const path = await realpath(file);
    const location = relative(resolve(import.meta.dirname, ".."), path);
    const info = await stat(path);
    if (
      (!location.startsWith(".." + sep) && !isAbsolute(location)) ||
      !info.isFile() ||
      info.size > 64 * 1024 ||
      !token?.trim()
    )
      throw new Error();

    problem =
      "Check the fixture keys, provider options and explicit expectations in docs/PROVIDERS.md.";
    const fixture = JSON.parse(await readFile(path, "utf8"));
    const { provider, options, mapping, expected } = fixture;
    const [adapter, credential, allowed] = providers.get(provider) ?? [];
    if (
      !adapter ||
      !only(fixture, ["provider", "options", "mapping", "expected"]) ||
      !only(options, [...allowed, "classFields"]) ||
      !only(expected, ["documents", "absentIds", "entries", "candidates"]) ||
      !Array.isArray(expected.documents) ||
      expected.documents.length < 2 ||
      !names(expected.absentIds) ||
      !names(expected.entries) ||
      !names(expected.candidates)
    )
      throw new Error();
    const scope = options.types ?? options.collections;
    if (provider !== "storyblok" && (!names(scope) || scope.length !== 1)) throw new Error();

    const locale = provider === "storyblok" ? options.language : options.locale;
    if (provider !== "sanity" && (!names([locale]) || locale === "*")) throw new Error();

    const collect = async (source) => {
      const snapshot = await readSnapshot({
        site: "provider-test",
        siteId: provider,
        sourceSequence: 1,
        sources: [source],
      });
      return snapshot.documents;
    };
    const wanted = await collect(() => expected.documents);
    if (
      !wanted.some((doc) => doc.blocks.some((block) => block !== doc.type)) ||
      wanted.some((doc) => expected.absentIds.includes(doc.id)) ||
      (provider !== "sanity" && wanted.some((doc) => !doc.locale))
    )
      throw new Error();
    const select = createSelector({ entries: mapping, coverage: "strict" });

    problem =
      "Provider read failed. Check read access, scope and pagination. Use a small isolated fixture.";
    let requests = 0;
    const timeout = AbortSignal.timeout(60_000);
    const get = (url, init) => {
      if (
        ++requests > 32 ||
        url.protocol !== "https:" ||
        (init.method ?? "GET") !== "GET" ||
        init.body
      )
        throw new Error();
      return fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([init.signal, timeout]),
      });
    };
    const source = adapter({ ...options, [credential]: token, pageSize: 1, fetch: get });
    const documents = await collect(source);
    if (requests < 2) throw new Error();
    problem = "A document expected to be absent is still visible.";
    if (documents.some((doc) => expected.absentIds.includes(doc.id))) throw new Error();
    problem =
      "Published documents differ. Check IDs, types, locales, nested blocks and class fields.";
    if (!isDeepStrictEqual(documents, wanted)) throw new Error();
    problem = "The selected Tailpack entries or CSS candidates differ.";
    const selected = select({ documents });
    if (
      !isDeepStrictEqual(selected.entries, expected.entries.toSorted()) ||
      !isDeepStrictEqual(selected.candidates, expected.candidates.toSorted())
    )
      throw new Error();
    return {
      provider,
      requests,
      documents: documents.length,
      absent: expected.absentIds.length,
      entries: selected.entries.length,
      candidates: selected.candidates.length,
    };
  } catch {
    // Reader exceptions may contain document IDs, URLs, response bodies or credentials.
    throw new Error(problem);
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Usage: node scripts/test-provider.mjs /path/to/fixture.json");
    console.log(JSON.stringify(await verifyProvider(process.argv[2])));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
