import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { syncContent } from "@crosswindcss/cms";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "crosswind-outbox-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const uploads = new Map(),
    accepted = new Map();
  const state = { loseResponse: false };
  const options = {
    database: join(directory, "state.sqlite"),
    apiUrl: "https://api.example",
    scope: { org: "org", site: "site", environment: "production" },
    siteId: "cms",
    contentToken: "content",
    fetch: (url, init) => {
      const { hostname, pathname } = new URL(url);
      if (hostname === "uploads.example") {
        assert.equal(init.headers.authorization, undefined);
        uploads.set(pathname.slice(1), Buffer.from(init.body));
        return new Response(null);
      }
      assert.equal(init.headers.authorization, "Bearer content");
      if (pathname.endsWith("/uploads")) {
        const id = String(uploads.size + 1);
        return Response.json({ uploadId: id, url: `https://uploads.example/${id}`, headers: {} });
      }
      assert.ok(pathname.endsWith("/snapshots"));
      const { sequence, uploadId } = JSON.parse(init.body);
      const bytes = uploads.get(uploadId);
      if (accepted.has(sequence)) assert.deepEqual(bytes, accepted.get(sequence));
      else accepted.set(sequence, bytes);
      if (state.loseResponse) {
        state.loseResponse = false;
        throw new Error("connection closed after acceptance");
      }
      return Response.json({ generation: sequence });
    },
  };
  return { options, accepted, uploads, state };
}

const inventory = (cls) => [{ id: "1", type: "page", blocks: ["banner"], candidates: [cls] }];

test("restart replays exact pending bytes, then sends newer edits and removals, skipping unchanged content", async (t) => {
  const { options, state, accepted, uploads } = await fixture(t);
  let docs = inventory("p-1");
  const sync = () => syncContent({ ...options, initialSequence: 10, sources: [() => docs] });
  state.loseResponse = true;
  await assert.rejects(sync(), /connection closed/);
  docs = inventory("p-2");
  assert.deepEqual(await sync(), { status: "sent", sequence: 12 });
  assert.deepEqual([...accepted.keys()], [11, 12]);
  assert.deepEqual(uploads.get("1"), uploads.get("2"));
  assert.deepEqual(JSON.parse(accepted.get(12)).documents, docs);
  assert.deepEqual(await sync(), { status: "unchanged", sequence: 12 });
  docs = [];
  assert.deepEqual(await sync(), { status: "sent", sequence: 13 });
  assert.deepEqual(JSON.parse(accepted.get(13)).documents, []);
  docs = inventory("p-1");
  await sync();
  assert.equal(JSON.parse(accepted.get(14)).contentRevision, "cms-14");
  await assert.rejects(
    syncContent({ ...options, siteId: "copied-site", sources: [() => []] }),
    /another CMS/,
  );
  await assert.rejects(
    syncContent({
      ...options,
      sources: [
        async function* () {
          yield* docs;
          throw new Error("page 2 unavailable");
        },
      ],
    }),
    /page 2 unavailable/,
  );
  assert.equal(accepted.size, 4);
});

test("an overlapping slow collector re-reads content before it can stage a stale inventory", async (t) => {
  const { options, accepted } = await fixture(t);
  const reading = Promise.withResolvers(),
    resume = Promise.withResolvers();
  let firstRead = true;
  const slow = syncContent({
    ...options,
    sources: [
      async function* () {
        if (firstRead) {
          firstRead = false;
          reading.resolve();
          await resume.promise;
          yield* inventory("old");
        } else yield* inventory("new");
      },
    ],
  });
  await reading.promise;
  await syncContent({ ...options, sources: [() => inventory("new")] });
  resume.resolve();
  assert.deepEqual(await slow, { status: "unchanged", sequence: 1 });
  assert.equal(accepted.size, 1);
  assert.deepEqual(JSON.parse(accepted.get(1)).documents, inventory("new"));
});
