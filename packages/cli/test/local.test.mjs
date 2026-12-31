import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { destination, readJson } from "../lib/files.mjs";
import { projectFor, selectInventory } from "../lib/inventory.mjs";
import { build, check, develop, explain } from "../lib/local.mjs";

// Copy only the application inputs. Development must run without a compiler,
// a Tailpack installation, installed project dependencies or a network.
async function project(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "crosswind local ")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = join(base, "site");
  const file = (name) => join(directory, name);
  for (const name of ["src", "content.json", "crosswind.config.mjs"])
    await cp(new URL(`../demo/${name}`, import.meta.url), file(name), { recursive: true });
  const snapshot = await readJson(file("content.json"));
  const save = () => writeFile(file("content.json"), JSON.stringify(snapshot));
  const feed = file(".crosswind/dev.txt");
  const live = async (body) => {
    await writeFile(
      file("live.mjs"),
      `
      import config from "./crosswind.config.mjs";
      const snapshot = ${JSON.stringify(snapshot)};
      let call = 0;
      export default { ...config, content: {
        ...config.content, intervalMs: 5,
        async read({ signal }) {
          signal.throwIfAborted();
          call++;
          ${body}
        },
      } };
    `,
    );
    return { directory, config: "live.mjs" };
  };
  return { directory, file, feed, snapshot, save, live };
}

test("a title-only edit keeps the feed mtime and a utility edit replaces the sorted set", async (t) => {
  const { directory, feed, snapshot, save, file } = await project(t);
  const run = () => develop({ directory, once: true });
  snapshot.documents[0].candidates = ["p-4", "grid", "p-4"];
  await save();
  assert.equal((await run()).changed, true);
  assert.equal(await readFile(feed, "utf8"), "grid\np-4\n");
  // Backdate it so a fast rewrite cannot accidentally pass on a coarse clock.
  await utimes(feed, 1_000_000, 1_000_000);
  const before = await stat(feed);
  snapshot.documents[0].title = "Renamed page";
  snapshot.contentRevision = "edit-2";
  snapshot.sourceSequence++;
  await save();
  const same = await run();
  assert.equal(same.sourceSequence, 2);
  assert.equal(same.changed, false);
  assert.equal((await stat(feed)).mtimeMs, before.mtimeMs);
  snapshot.documents[0].candidates = ["sm:p-8"];
  snapshot.sourceSequence++;
  await save();
  assert.equal((await run()).changed, true);
  assert.equal(await readFile(feed, "utf8"), "sm:p-8\n");
  snapshot.documents[0].candidates = [];
  snapshot.sourceSequence++;
  await save();
  assert.equal((await run()).count, 0);
  assert.equal(await readFile(feed, "utf8"), "");
  assert.deepEqual(await readdir(file(".crosswind")), ["dev.txt"]);
});

test("an unavailable live source cannot start a watcher or silently fall back to the fixture", async (t) => {
  const { file, feed, live } = await project(t);
  const options = await live(`
    throw Object.assign(new Error("Bearer PRIVATE_TOKEN"), { code: "private error details" });
  `);
  const command = [process.execPath, "-e", 'require("node:fs").writeFileSync("started", "1")'];
  await assert.rejects(develop({ ...options, command }), (error) => {
    assert.equal(error.code, "CW_INVENTORY_UNAVAILABLE");
    assert.match(error.message, /content.read/);
    assert.doesNotMatch(String(error), /PRIVATE_TOKEN|private error details/);
    return true;
  });
  await assert.rejects(stat(file("started")), { code: "ENOENT" });
  await assert.rejects(stat(feed), { code: "ENOENT" });
  const explicit = await develop({ ...options, once: true, fixture: "content.json" });
  assert.equal(explicit.source, "content.json");
  assert.equal(explicit.ok, true);
});

test("stale and out-of-order reads keep the last good feed until a successful refresh", async (t) => {
  const { live, feed } = await project(t);
  const options = await live(`
    if (call === 2 || call === 3)
      throw Object.assign(new Error("PRIVATE_BODY"), { code: "PROVIDER_OFFLINE" });
    snapshot.sourceSequence = [0, 8, 0, 0, 7, 9, 10][call];
    snapshot.documents[0].candidates = [call === 4 ? "obsolete" : call === 6 ? "p-8" : "p-4"];
    return snapshot;
  `);
  const stop = new AbortController();
  const events = [];
  const result = await develop({
    ...options,
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5_000)]),
    onRefresh(event) {
      events.push({ ...event, feed: readFileSync(feed, "utf8") });
      if (event.sourceSequence === 10) stop.abort();
    },
  });
  assert.equal(stop.signal.aborted, true);
  assert.deepEqual(
    events.map(({ ok, sourceSequence, changed, feed }) => [ok, sourceSequence, changed, feed]),
    [
      [true, 8, true, "p-4\n"],
      [false, 8, false, "p-4\n"],
      [false, 8, false, "p-4\n"],
      [true, 9, false, "p-4\n"],
      [true, 10, true, "p-8\n"],
    ],
  );
  assert.equal(events[1].refreshedAt, events[0].refreshedAt);
  assert.equal(events[1].stale, true);
  assert.match(events[1].reason, /PROVIDER_OFFLINE/);
  assert.match(events[2].reason, /older sequence/);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_BODY/);
  assert.equal(result.source, "live");
  assert.equal(result.exitCode, 0);
  assert.equal(result.ok, true);
});

test("a different CMS or a reused sequence cannot overwrite the last valid feed", async (t) => {
  const { live, feed } = await project(t);
  const options = await live(`
    snapshot.siteId = call === 2 ? 42 : 1;
    snapshot.sourceSequence = call === 2 ? 2 : 1;
    snapshot.documents[0].candidates = [call === 1 ? "p-4" : "p-12"];
    return snapshot;
  `);
  const stop = new AbortController();
  const reasons = [];
  await develop({
    ...options,
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    onRefresh(event) {
      if (event.stale) reasons.push(event.reason);
      if (reasons.length === 2) stop.abort();
    },
  });
  assert.match(reasons[0], /site or CMS installation/);
  assert.match(reasons[1], /reused a sequence/);
  assert.equal(await readFile(feed, "utf8"), "p-4\n");
});

test("a stalled first read keeps the CLI alive until cancellation and clears its deadline", async () => {
  // No other handles may keep this process alive. Without a referenced deadline,
  // Node exits with an unsettled top-level await before the cancellation arrives.
  const script = `
    import { readInventory } from ${JSON.stringify(new URL("../lib/inventory.mjs", import.meta.url).href)};
    const stop = new AbortController();
    const read = () => new Promise(() => {});
    const pending = readInventory({ config: { content: { read } } }, { signal: stop.signal });
    setTimeout(() => stop.abort(), 75).unref();
    try {
      await pending;
      throw new Error("Unexpected inventory");
    } catch (error) {
      if (error.name !== "AbortError") throw error;
    }
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    timeout: 5_000,
  });
});

test(
  "the child sees the first feed and its exit stops a stalled refresh",
  { timeout: 10_000 },
  async (t) => {
    const { file, live } = await project(t);
    const options = await live(`
    if (call === 1) {
      snapshot.documents[1].candidates = ["text-lg"];
      return snapshot;
    }
    const { writeFileSync } = await import("node:fs");
    writeFileSync(new URL("reading", import.meta.url), "");
    return new Promise(() => {});
  `);
    const script = `
    const fs = require("node:fs");
    const feed = fs.readFileSync(".crosswind/dev.txt", "utf8");
    fs.writeFileSync("child.json", JSON.stringify([feed, ...process.argv.slice(1)]));
    const timer = setInterval(() => {
      if (fs.existsSync("reading")) {
        clearInterval(timer);
        process.exitCode = 23;
      }
    }, 10);
  `;
    const result = await develop({
      ...options,
      signal: AbortSignal.timeout(5_000),
      command: [process.execPath, "-e", script, "--", "--port", "value with spaces"],
    });
    assert.equal(result.exitCode, 23);
    assert.deepEqual(await readJson(file("child.json")), [
      "text-lg\n",
      "--port",
      "value with spaces",
    ]);
  },
);

test("drafts require opt-in for development and remain excluded from checks and builds", async (t) => {
  const { directory, snapshot, save, feed } = await project(t);
  snapshot.publishing = false;
  snapshot.documents[0].candidates = ["gap-6"];
  await save();
  const unpublished = { code: "CW_UNPUBLISHED_INVENTORY" };
  await assert.rejects(develop({ directory, once: true }), unpublished);
  await assert.rejects(check({ directory, drafts: true }), unpublished);
  await assert.rejects(build({ directory, drafts: true }), unpublished);
  await develop({ directory, drafts: true, once: true });
  assert.equal(await readFile(feed, "utf8"), "gap-6\n");
});

test("async selection runs once, keeps mapped children of ignored wrappers and omits page metadata", async (t) => {
  const { directory, snapshot } = await project(t);
  const projectConfig = await projectFor({ directory });
  snapshot.documents[0].blocks = ["wrapper", "hero", "custom", "decorative"];
  snapshot.documents[0].candidates = ["grid"];
  projectConfig.config.content.ignore = ["wrapper"];
  let calls = 0;
  projectConfig.config.select = async (input) => {
    calls++;
    assert.equal(input, snapshot);
    return {
      entries: ["faq"],
      candidates: ["text-lg"],
      handled: ["custom"],
      ignored: ["decorative"],
    };
  };
  const result = await selectInventory(projectConfig, snapshot);
  assert.equal(calls, 1);
  assert.deepEqual(result.entries, ["faq", "hero", "shell"]);
  assert.deepEqual(result.candidates, ["grid", "text-lg"]);
  assert.deepEqual(
    result.coverage.ignored.map((hit) => hit.block),
    ["wrapper", "decorative"],
  );
  assert.deepEqual(
    result.coverage.mapped.map((hit) => hit.block),
    ["hero", "custom", "faq"],
  );
  assert.deepEqual(result.pages[0].blocks[0], { block: "hero", entries: ["hero"] });
});

test("custom variant coverage stays scoped to a document locale and can reject a known block", async (t) => {
  const { directory, snapshot } = await project(t);
  const config = await projectFor({ directory });
  snapshot.documents[0].locale = "en";
  snapshot.documents[1] = { ...snapshot.documents[0], locale: "fr" };
  const hit = { documentType: "page", documentId: "home", locale: "fr", block: "hero" };
  config.config.select = async () => ({
    entries: ["faq"],
    coverage: { mapped: [{ ...hit, entries: ["faq"] }], ignored: [], unknown: [] },
  });
  const result = await selectInventory(config, snapshot);
  assert.deepEqual(
    result.pages.map((page) => page.blocks[0].entries),
    [["hero"], ["faq"]],
  );
  config.config.select = async () => ({
    entries: [],
    coverage: { mapped: [], ignored: [], unknown: [hit] },
  });
  await assert.rejects(selectInventory(config, snapshot), (error) => {
    assert.equal(error.code, "CW_UNMAPPED_BLOCK");
    assert.deepEqual(error.details.unknown, [hit]);
    return true;
  });
});

test("a nested block named after the document type still needs a mapping", async (t) => {
  const { directory, snapshot } = await project(t);
  const config = await projectFor({ directory });
  snapshot.documents[0].blocks.push("page");
  await assert.rejects(selectInventory(config, snapshot), (error) => {
    assert.equal(error.code, "CW_UNMAPPED_BLOCK");
    assert.deepEqual(
      error.details.unknown.map((hit) => [hit.block, hit.documentId]),
      [["page", "home"]],
    );
    return true;
  });
});

test("a failing asynchronous selector cannot leak document bodies or credentials", async (t) => {
  const { directory, snapshot } = await project(t);
  const config = await projectFor({ directory });
  snapshot.documents[0].body = "PRIVATE_BODY";
  config.config.select = async (input) => {
    throw new Error(`Bearer PRIVATE_TOKEN ${input.documents[0].body}`);
  };
  await assert.rejects(selectInventory(config, snapshot), (error) => {
    assert.equal(error.code, "CW_SELECTION_FAILED");
    assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE_BODY|PRIVATE_TOKEN/);
    return true;
  });
});

test("an unmapped block stops every local build path before compilation and preserves the feed", async (t) => {
  const { directory, feed, snapshot, save } = await project(t);
  await develop({ directory, once: true });
  snapshot.documents[0].blocks = ["heroFeature"];
  snapshot.documents[0].candidates = ["p-16"];
  snapshot.documents[0].body = "PRIVATE_BODY";
  await save();
  const options = { directory, once: true };
  for (const run of [develop, check, build, (opts) => explain({ ...opts, page: "home" })]) {
    await assert.rejects(run(options), (error) => {
      assert.equal(error.code, "CW_UNMAPPED_BLOCK");
      assert.match(error.message, /home.*heroFeature.*src\/blocks.js.*hero/);
      assert.doesNotMatch(JSON.stringify(error), /PRIVATE_BODY/);
      assert.equal(error.details.unknown[0].documentId, "home");
      return true;
    });
  }
  assert.equal(await readFile(feed, "utf8"), "");
  await assert.rejects(explain({ directory, page: "home", candidate: "grid" }), {
    code: "CW_EXPLAIN_QUERY",
  });
});

test("a missing dev source points to the named CSS repair without creating a feed", async (t) => {
  const { directory, file, feed } = await project(t);
  await writeFile(file("src/app.css"), '@import "tailwindcss";');
  await assert.rejects(develop({ directory, once: true }), {
    code: "CW_DEV_SOURCE",
    message: /--css src\/app.css/,
  });
  await assert.rejects(stat(feed), { code: "ENOENT" });
});

test("output paths stay inside the project and malformed input errors omit raw content", async (t) => {
  const { directory, file } = await project(t);
  await assert.rejects(destination(directory, "../new-folder/site.css"), {
    code: "CW_OUTPUT_PATH",
  });
  if (process.platform !== "win32") {
    await symlink("content.json", file("existing.css"));
    await assert.rejects(destination(directory, "existing.css"), { code: "CW_OUTPUT_PATH" });
    await symlink("..", file("outside"));
    await assert.rejects(destination(directory, "outside/new-folder/site.css"), {
      code: "CW_OUTPUT_PATH",
    });
    await assert.rejects(stat(file("../new-folder")), { code: "ENOENT" });
  }
  const input = file("content.json");
  await writeFile(input, '{"body":"PRIVATE_BODY"');
  await assert.rejects(readJson(input, 1), { code: "CW_INVALID_INPUT" });
  await assert.rejects(readJson(input), (error) => {
    assert.equal(error.code, "CW_INVALID_JSON");
    assert.doesNotMatch(error.message, /PRIVATE_BODY/);
    return true;
  });
});
