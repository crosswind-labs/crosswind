import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyProvider } from "./test-provider.mjs";

const token = randomUUID();
const rest = { apiUrl: "https://cms.example/api", collections: ["page"], locale: "fr" };
const options = {
  contentful: { space: "demo", types: ["page"], locale: "fr" },
  sanity: { projectId: "demo", dataset: "acceptance", types: ["page"] },
  strapi: rest,
  payload: rest,
  storyblok: { language: "fr", startsWith: "checks/" },
};
function fixture(provider) {
  const root = ["sanity", "storyblok"].includes(provider) ? ["page"] : [];
  const doc = (id, block, candidate) => ({
    id,
    type: "page",
    ...(provider === "sanity" ? {} : { locale: "fr" }),
    blocks: [block, ...root],
    candidates: [candidate],
  });
  return {
    provider,
    options: { ...options[provider] },
    mapping: { hero: "header", faq: "questions" },
    expected: {
      documents: [doc("a", "hero", "lg:p-4"), doc("b", "faq", "flex")],
      absentIds: ["removed"],
      entries: ["header", "questions"],
      candidates: ["lg:p-4", "flex"],
    },
  };
}

async function save(t, data) {
  const dir = await mkdtemp(join(tmpdir(), "provider-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "fixture.json");
  await writeFile(file, JSON.stringify(data));
  return file;
}

// Contentful follows an included reference. Payload's second page holds a draft.
function response(provider, params) {
  const page = Number(params.get("pagination[page]") ?? params.get("page"));
  const index =
    provider === "contentful"
      ? Number(params.get("skip"))
      : provider === "sanity"
        ? ["", "a", "b"].indexOf(JSON.parse(params.get("$lastId")))
        : provider === "payload" && page === 3
          ? 1
          : page - 1;
  const id = ["a", "b"][index];
  const block = index ? "faq" : "hero";
  const className = index ? "flex" : "lg:p-4";
  const contentType = (id) => ({ sys: { id } });
  switch (provider) {
    case "contentful":
      return Response.json({
        total: 2,
        skip: index,
        items: [
          {
            sys: { id, contentType: contentType("page") },
            fields: {
              section: { sys: { type: "Link", linkType: "Entry", id: "nested" } },
            },
          },
        ],
        includes: {
          Entry: [
            { sys: { id: "nested", contentType: contentType(block) }, fields: { className } },
          ],
        },
      });
    case "sanity":
      return Response.json({
        result: id ? [{ _id: id, _type: "page", body: [{ _type: block, className }] }] : [],
      });
    case "strapi":
      return Response.json({
        data: [{ documentId: id, locale: "fr", body: [{ __component: block, className }] }],
        meta: { pagination: { page, total: 2 } },
      });
    case "payload":
      return Response.json({
        page,
        totalDocs: 3,
        docs: [
          page === 2
            ? { id: "removed", _status: "draft" }
            : { id, body: [{ blockType: block, className }] },
        ],
      });
    case "storyblok":
      return Response.json(
        {
          cv: 1,
          stories: [
            { uuid: id, content: { component: "page", body: [{ component: block, className }] } },
          ],
        },
        { headers: { total: "2" } },
      );
  }
}

for (const provider of Object.keys(options)) {
  test(provider + " reads one item per page and checks the exact selection", async (t) => {
    const calls = [];
    const file = await save(t, fixture(provider));
    const result = await verifyProvider(file, {
      token,
      fetch(url, init) {
        calls.push({ url, init });
        return response(provider, url.searchParams);
      },
    });
    const requests = ["sanity", "payload"].includes(provider) ? 3 : 2;
    assert.deepEqual(result, {
      provider,
      requests,
      documents: 2,
      absent: 1,
      entries: 2,
      candidates: 2,
    });
    for (const { url, init } of calls) {
      const params = url.searchParams;
      assert.equal(init.method ?? "GET", "GET");
      assert.equal(init.redirect, "error");
      if (provider === "storyblok") assert.equal(params.get("token"), token);
      else
        assert.equal(
          init.headers.authorization,
          provider === "payload" ? token : "Bearer " + token,
        );
      if (provider === "sanity") assert.match(params.get("query"), /\[0\.\.\.1\]$/);
      else {
        assert.equal(
          params.get("per_page") ?? params.get("pagination[pageSize]") ?? params.get("limit"),
          "1",
        );
        assert.equal(params.get("locale") ?? params.get("language"), "fr");
      }
    }
  });
}

test("bad expectations and sensitive upstream errors never print the token or document IDs", async (t) => {
  const check = async (change, error, fetch = (url) => response("storyblok", url.searchParams)) => {
    const data = fixture("storyblok");
    change(data);
    const file = await save(t, data);
    await assert.rejects(verifyProvider(file, { token, fetch }), (cause) => {
      assert.match(cause.message, error);
      assert.ok(!cause.message.includes(token));
      return true;
    });
  };
  await check((x) => (x.expected.absentIds = ["a"]), /fixture keys/);
  await check((x) => (x.expected.documents[0].locale = "de"), /locales/);
  await check((x) => (x.expected.entries = ["incorrect"]), /selected/);
  await check((x) => (x.expected.candidates = ["missing"]), /selected/);
  await check((x) => {
    x.expected.documents[0].id = token;
    x.expected.absentIds = ["a"];
  }, /still visible/);
  await check((x) => (x.options.accessToken = token), /fixture keys/);
  await check(
    () => {},
    /Provider read failed/,
    (url) => {
      throw new Error(url.toString());
    },
  );
  await assert.rejects(verifyProvider(import.meta.filename, { token }), /outside this repository/);
});
