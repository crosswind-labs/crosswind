import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/crosswind.mjs", import.meta.url));
const prefix = "/v1/orgs/org/sites/demo/environments/staging";
const manifest = {
  version: 1,
  site: "demo",
  release: "v1",
  contentRevision: "save",
  generation: 3,
  hash: "a".repeat(64),
  cssUrl: "https://css.example/verified.css",
};
const record = { id: "job-1", release: "v1", revision: "save", generation: 3 };

async function workspace(t, respond, { json = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "crosswind-wait-"));
  const calls = [];
  const server = createServer(async (req, res) => {
    const path = req.url.slice(prefix.length);
    assert.ok(req.url.startsWith(prefix));
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = chunks.length
      ? JSON.parse(Buffer.concat(chunks).toString())
      : undefined;
    calls.push([req.method, path]);
    const reply = respond(path, body);
    if (!reply) return; // Hold the request open for the deadline case.
    res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.value));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const run = (...args) =>
    execute(
      process.execPath,
      [
        cli,
        ...args,
        "--api",
        `http://127.0.0.1:${server.address().port}`,
        "--scope",
        "org/demo/staging",
        ...(json ? ["--json"] : []),
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          CROSSWIND_CONFIG_DIR: dir,
          CROSSWIND_TOKEN: "fixture-token",
        },
        timeout: 8000,
      },
    );
  return { run, calls, dir };
}

test("publish --activate --wait submits once and returns the verified publication in a single JSON result", async (t) => {
  const statuses = ["queued", "running", "published"];
  const { run, calls, dir } = await workspace(t, (path, body) => {
    if (path === "/uploads")
      return {
        value: {
          registered: true,
          release: body.release,
          sha256: body.sha256,
          bytes: body.bytes,
        },
      };
    if (path === "/releases/v1/activate")
      return { value: { jobs: [record.id] } };
    assert.equal(path, "/jobs/job-1");
    const status = statuses.shift();
    return {
      value: {
        ...record,
        status,
        ...(status === "published" ? { manifest } : { phase: "compiling" }),
      },
    };
  });
  await writeFile(
    join(dir, "release.json"),
    JSON.stringify({
      version: 1,
      format: "crosswind-managed-release",
      site: "demo",
      release: "v1",
      architecture: "portable",
      executable: "exports.compile = () => 'a{}'",
      compiler: { tailwind: "3.4.4", node: 24 },
      provenance: { lockfileSha256: "a".repeat(64) },
    }),
  );
  const { stdout, stderr } = await run(
    "publish",
    "--file",
    "release.json",
    "--activate",
    "--wait",
  );
  assert.deepEqual(JSON.parse(stdout).publication, {
    jobId: record.id,
    status: "published",
    manifest,
  });
  assert.equal(stderr, "");
  assert.deepEqual(calls, [
    ["POST", "/uploads"],
    ["POST", "/releases/v1/activate"],
    ...Array(3).fill(["GET", "/jobs/job-1"]),
  ]);
});

test("an already-active release needs a verified manifest for the current content", async (t) => {
  let revision = "save";
  let current = manifest;
  const { run } = await workspace(t, (path) => {
    if (path.endsWith("/activate")) return { value: { jobs: [] } };
    if (!path) return { value: { revision, generation: 3 } };
    assert.equal(path, "/manifests/v1");
    return { value: current };
  });
  assert.deepEqual(
    JSON.parse((await run("activate", "v1", "--wait")).stdout).publication,
    { status: "published", manifest },
  );
  current = { ...manifest, hash: undefined };
  await assert.rejects(
    run("activate", "v1", "--wait"),
    (error) =>
      JSON.parse(error.stdout).error.code === "CURRENT_PUBLICATION_REQUIRED",
  );
  current = manifest;
  revision = "newer";
  await assert.rejects(
    run("activate", "v1", "--wait"),
    (error) =>
      JSON.parse(error.stdout).error.code === "CURRENT_PUBLICATION_REQUIRED",
  );
  revision = undefined;
  await assert.rejects(
    run("activate", "v1", "--wait"),
    (error) =>
      JSON.parse(error.stdout).error.code === "PUBLICATION_REQUIRES_SNAPSHOT",
  );
});

test("interactive waiting reports each observed phase once and prints the completed job", async (t) => {
  const phases = ["compiling", "compiling", "publishing", "published"];
  const { run } = await workspace(
    t,
    () => {
      const phase = phases.shift();
      return {
        value:
          phase === "published"
            ? { ...record, status: "published", manifest }
            : { ...record, status: "running", phase },
      };
    },
    { json: false },
  );
  const { stdout, stderr } = await run("job", record.id, "--wait");
  assert.equal(JSON.parse(stdout).manifest.hash, manifest.hash);
  assert.deepEqual(stderr.trim().split(/\r?\n/), [
    "job-1 · Compiling CSS",
    "job-1 · Publishing and verifying CSS",
  ]);
});

test("job --wait reports terminal failures, retries a read outage and cancels a stalled read at the wait deadline", async (t) => {
  let status = "failed",
    reads = 0;
  const { run, calls } = await workspace(t, (path) => {
    assert.equal(path, "/jobs/job-1");
    if (++reads === 1)
      return { status: 503, value: { error: { code: "CLOUD_UNAVAILABLE" } } };
    if (status === "stalled") return;
    return {
      value: {
        ...record,
        status,
        error: status === "failed" ? "INVALID_COMPILER_CSS" : undefined,
      },
    };
  });
  for (status of ["failed", "superseded"])
    await assert.rejects(
      run("job", record.id, "--wait"),
      (error) => error.code === 1 && JSON.parse(error.stdout).status === status,
    );
  assert.equal(reads, 3);
  status = "stalled";
  await assert.rejects(
    run("job", record.id, "--wait", "--timeout", "1"),
    (error) => {
      assert.equal(error.code, 1);
      assert.deepEqual(JSON.parse(error.stdout).error, {
        code: "PUBLICATION_WAIT_TIMED_OUT",
        jobId: record.id,
      });
      return true;
    },
  );
  await assert.rejects(
    run("publish", "--wait"),
    (error) =>
      JSON.parse(error.stdout).error.code === "WAIT_REQUIRES_JOB_OR_ACTIVATION",
  );
  assert.ok(calls.every(([method]) => method === "GET"));
});
